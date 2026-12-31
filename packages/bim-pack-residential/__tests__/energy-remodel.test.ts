/** @jest-environment node */
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import {
  CALC_POINT,
  contribute,
  definePack,
  ELEMENT_KIND_POINT,
  HOST_VOID_POINT,
  installedFirstPartyPacks,
  LINT_RULE_POINT,
  PACK_READ_POINT,
  packFieldRegistry,
  PackSet,
  PARAMETER_SET_POINT,
  PROVISION_SET_POINT,
  runPackCalc,
  runPackConformance,
  runPackLint,
  withPackSet,
  type ProvisionSetInput,
  type ProvisionSetRow,
} from "@permitzip/bim-pack";
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  readModelSnapshot,
  SITE_ID,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type DeterminationElement,
  type InputRef,
  type Level,
  type ModelState,
  type Opening,
  type Room,
  type Slab,
  type StoredAddOnElement,
  type Wall,
} from "@permitzip/bim-kernel";
import { ARCH_ROOF_KIND } from "../src/ids";
import {
  auditRecordedUaTradeoff,
  computeEnergyEnvelopeFingerprint,
  computeRemodelScope,
  ENERGY_ENVELOPE_VOCABULARY_ID,
  ENERGY_REMODEL_CALC_ID,
  ENERGY_REMODEL_CALCS,
  ENERGY_REMODEL_LINT,
  ENERGY_REMODEL_PARAM,
  ENERGY_REMODEL_PARAMETER_SETS,
  ENERGY_REMODEL_PROVISIONS,
  ENERGY_REMODEL_READ_ID,
  ENERGY_REMODEL_READS,
  ENERGY_REMODEL_RULES,
  ENERGY_SCREENING_PROVISION_SET_ID,
  ENERGY_UA_AUDIT_READ_ID,
  ENERGY_UA_FINGERPRINT_KEY,
  ENERGY_UA_PASS_DETERMINATION_KEY,
  ENERGY_UA_PROVISION_SET_KEY,
  ENERGY_UA_TRADEOFF_EXAMPLE,
  energyUaDeterminationInputs,
  extractModelEnergyUaInput,
  resolveEnergyThresholds,
} from "../src/energy-remodel";

const FT = 304.8;
const IN = 25.4;

const testEnergyRemodelPack = definePack(
  {
    id: "residential",
    name: "Residential Building (Energy & Remodel Slice)",
    version: "0.1.0",
    kernel: "^1.45.0",
    requires: [{ id: "architecture", range: "*" }],
    description: "Test bundle for residential energy, IRC separation/stair/guard, and remodel scope.",
  },
  [
    contribute(PARAMETER_SET_POINT, ENERGY_REMODEL_PARAMETER_SETS),
    contribute(PROVISION_SET_POINT, ENERGY_REMODEL_PROVISIONS),
    contribute(PACK_READ_POINT, ENERGY_REMODEL_READS),
    contribute(CALC_POINT, ENERGY_REMODEL_CALCS),
    contribute(LINT_RULE_POINT, ENERGY_REMODEL_RULES),
  ],
);

const packSet = PackSet.create([...installedFirstPartyPacks(), testEnergyRemodelPack]);

const LV1: Level = {
  id: asElementId("lv1"),
  kind: "level",
  version: 1,
  authoredRev: {},
  name: "Level 1",
  elevationMm: 0,
};

const LV2: Level = {
  id: asElementId("lv2"),
  kind: "level",
  version: 1,
  authoredRev: {},
  name: "Level 2",
  elevationMm: 9 * FT,
};

function wall(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  opts: {
    readonly level?: Level;
    readonly heightMm?: number;
    readonly thicknessMm?: number;
    readonly phaseCreated?: string;
    readonly phaseDemolished?: string;
    readonly values?: Readonly<Record<string, string | number | boolean>>;
  } = {},
): Wall {
  const lvl = opts.level ?? LV1;
  return {
    id: asElementId(id),
    kind: "wall",
    classId: "arch.wall",
    version: 1,
    authoredRev: {},
    start: { x: x0, y: y0 },
    end: { x: x1, y: y1 },
    thickness: opts.thicknessMm ?? 150,
    height: opts.heightMm ?? 9 * FT,
    wallType: "Exterior 2x6",
    placement: {
      kind: "line",
      levelId: lvl.id,
      start: { x: x0, y: y0 },
      end: { x: x1, y: y1 },
      startOffsetMm: 0,
      endOffsetMm: 0,
      lateral: "center",
      vertical: "bottom",
    },
    ...(opts.phaseCreated ? { phaseCreated: opts.phaseCreated } : {}),
    ...(opts.phaseDemolished ? { phaseDemolished: opts.phaseDemolished } : {}),
    values: opts.values ?? {},
  };
}

function opening(
  id: string,
  host: Wall,
  openingType: "window" | "door",
  offsetMm: number,
  widthMm: number,
  heightMm: number,
  opts: {
    readonly sillMm?: number;
    readonly phaseCreated?: string;
    readonly phaseDemolished?: string;
    readonly values?: Readonly<Record<string, string | number | boolean>>;
  } = {},
): Opening {
  const len = Math.hypot(host.end.x - host.start.x, host.end.y - host.start.y);
  const tx = (host.end.x - host.start.x) / len;
  const ty = (host.end.y - host.start.y) / len;
  return {
    id: asElementId(id),
    kind: "opening",
    classId: openingType === "door" ? "arch.door" : "arch.window",
    version: 1,
    authoredRev: {},
    openingType,
    mark: id.toUpperCase(),
    hostId: host.id,
    offset: offsetMm,
    width: widthMm,
    height: heightMm,
    position: { x: host.start.x + tx * offsetMm, y: host.start.y + ty * offsetMm },
    ...(opts.phaseCreated ? { phaseCreated: opts.phaseCreated } : {}),
    ...(opts.phaseDemolished ? { phaseDemolished: opts.phaseDemolished } : {}),
    values: { "opening.sill_mm": opts.sillMm ?? 0, ...(opts.values ?? {}) },
  };
}

function room(
  id: string,
  name: string,
  x0Ft: number,
  y0Ft: number,
  x1Ft: number,
  y1Ft: number,
  opts: {
    readonly level?: Level;
    readonly values?: Readonly<Record<string, string | number | boolean>>;
  } = {},
): Room {
  const lvl = opts.level ?? LV1;
  const outline = [
    { x: x0Ft * FT, y: y0Ft * FT },
    { x: x1Ft * FT, y: y0Ft * FT },
    { x: x1Ft * FT, y: y1Ft * FT },
    { x: x0Ft * FT, y: y1Ft * FT },
  ];
  return {
    id: asElementId(id),
    kind: "room",
    classId: "arch.room",
    version: 1,
    authoredRev: {},
    number: id,
    name,
    outline,
    areaSqM: (x1Ft - x0Ft) * (y1Ft - y0Ft) * 0.09290304,
    placement: { kind: "area", levelId: lvl.id, outline, offsetMm: 0, vertical: "bottom" },
    values: opts.values ?? {},
  };
}

function slab(
  id: string,
  x0Ft: number,
  y0Ft: number,
  x1Ft: number,
  y1Ft: number,
  opts: {
    readonly thicknessMm?: number;
    readonly level?: Level;
    readonly phaseCreated?: string;
    readonly phaseDemolished?: string;
    readonly values?: Readonly<Record<string, string | number | boolean>>;
  } = {},
): Slab {
  const lvl = opts.level ?? LV1;
  const outline = [
    { x: x0Ft * FT, y: y0Ft * FT },
    { x: x1Ft * FT, y: y0Ft * FT },
    { x: x1Ft * FT, y: y1Ft * FT },
    { x: x0Ft * FT, y: y1Ft * FT },
  ];
  return {
    id: asElementId(id),
    kind: "slab",
    classId: "arch.slab",
    version: 1,
    authoredRev: {},
    outline,
    thickness: opts.thicknessMm ?? 4 * IN,
    placement: { kind: "area", levelId: lvl.id, outline, offsetMm: 0, vertical: "top" },
    ...(opts.phaseCreated ? { phaseCreated: opts.phaseCreated } : {}),
    ...(opts.phaseDemolished ? { phaseDemolished: opts.phaseDemolished } : {}),
    values: opts.values ?? {},
  };
}

function roof(
  id: string,
  x0Ft: number,
  y0Ft: number,
  x1Ft: number,
  y1Ft: number,
  opts: {
    readonly phaseCreated?: string;
    readonly thicknessMm?: number;
    readonly values?: Readonly<Record<string, string | number | boolean>>;
  } = {},
): StoredAddOnElement<{
  readonly id: string;
  readonly kind: "architecture.roof";
  readonly levelId: string;
  readonly outline: readonly { readonly x: number; readonly y: number }[];
  readonly thicknessMm: number;
  readonly baseOffsetMm: number;
}> {
  const outline = [
    { x: x0Ft * FT, y: y0Ft * FT },
    { x: x1Ft * FT, y: y0Ft * FT },
    { x: x1Ft * FT, y: y1Ft * FT },
    { x: x0Ft * FT, y: y1Ft * FT },
  ];
  return {
    id: asElementId(id),
    kind: "architecture.roof",
    classId: "arch.roof",
    version: 1,
    authoredRev: {},
    levelId: LV2.id,
    outline,
    thicknessMm: opts.thicknessMm ?? 250,
    baseOffsetMm: 0,
    ...(opts.phaseCreated ? { phaseCreated: opts.phaseCreated } : {}),
    values: opts.values ?? {},
  };
}

function stair(
  id: string,
  startFt: readonly [number, number],
  endFt: readonly [number, number],
  widthMm: number,
  risers: number,
  values: Readonly<Record<string, string | number | boolean>> = {},
): StoredAddOnElement<{
  readonly id: string;
  readonly kind: "architecture.stair";
  readonly levelId: string;
  readonly topLevelId: string;
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
  readonly widthMm: number;
  readonly risers: number;
}> {
  return {
    id: asElementId(id),
    kind: "architecture.stair",
    classId: "arch.stair",
    version: 1,
    authoredRev: {},
    levelId: LV1.id,
    topLevelId: LV2.id,
    start: { x: startFt[0] * FT, y: startFt[1] * FT },
    end: { x: endFt[0] * FT, y: endFt[1] * FT },
    widthMm,
    risers,
    values,
  };
}

function railing(
  id: string,
  heightMm: number,
  values: Readonly<Record<string, string | number | boolean>> = {},
): StoredAddOnElement<{
  readonly id: string;
  readonly kind: "architecture.railing";
  readonly levelId: string;
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
  readonly heightMm: number;
}> {
  return {
    id: asElementId(id),
    kind: "architecture.railing",
    classId: "arch.railing",
    version: 1,
    authoredRev: {},
    levelId: LV1.id,
    start: { x: 0, y: 0 },
    end: { x: 10 * FT, y: 0 },
    heightMm,
    values,
  };
}

function determination(
  id: string,
  key: string,
  value: string | number | boolean,
  edition?: string,
  inputs: readonly InputRef[] = [],
): DeterminationElement {
  return {
    id: asElementId(id),
    kind: "determination",
    version: 1,
    authoredRev: {},
    determination: {
      key,
      subject: { kind: "model" },
      value,
      inputs,
      reasoning: "Test code record",
      decidedBy: "Test Reviewer",
      confidence: "high",
      status: "recorded",
      ...(edition ? { edition } : {}),
      decidedAt: "2026-12-29T00:00:00Z",
    },
  };
}

function modelOf(elements: readonly BimElement[], id = "res-energy-remodel"): ModelState {
  return {
    modelId: id,
    revision: asRevision(1),
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("Slice 5: residential energy, IRC extra rules, and kernel-phase-native remodel scope", () => {
  it("passes runPackConformance 100%, registers parameters, and matches amended ORSC energy overrides by jurisdiction/codeOfRecord", () => {
    const conformance = runPackConformance(testEnergyRemodelPack);
    expect(conformance.problems).toEqual([]);
    expect(conformance.ok).toBe(true);

    const fields = packFieldRegistry(packSet);
    expect(fields.field("arch.wall", "architecture.thermal_transmittance")).toBeDefined();
    expect(fields.field("arch.wall", ENERGY_REMODEL_PARAM.fireSeparationDistanceMm)).toBeDefined();
    expect(fields.field("arch.wall", "architecture.load_bearing")).toBeDefined();
    expect(fields.field("arch.stair", ENERGY_REMODEL_PARAM.occupancyScope)).toBeDefined();
    expect(fields.field("arch.slab", ENERGY_REMODEL_PARAM.slabHeated)).toBeDefined();

    // Refuse malformed remodel_scope input cleanly.
    const read = packSet.items(PACK_READ_POINT).find((r) => r.id === ENERGY_REMODEL_READ_ID);
    expect(read?.run(modelOf([LV1]), { existing_year_built: 1200, extra: true })).toMatchObject({
      refused: expect.stringContaining("existing_year_built"),
    });

    // Oregon ORSC amended provision set matched by jurisdiction + code_of_record.energy.
    const orscEnergyOverride: ProvisionSetInput = {
      schema: 1,
      id: "orsc_2023_energy_screening",
      base: ENERGY_SCREENING_PROVISION_SET_ID,
      label: "ORSC 2023 Energy Screening Override",
      instrument: "ORSC",
      edition: "2023",
      jurisdiction: "US-OR",
      changes: [
        {
          change: "parameter",
          name: "ref_window_u_factor",
          value: 0.27,
          unit: "Btu/h.ft2.degF",
          reason: "Stricter ORSC window U-factor screening target",
        },
      ],
    };
    const orscPack = definePack(
      { id: "test_orsc_energy", name: "Test ORSC Energy", version: "0.1.0", kernel: "^1.45.0" },
      [contribute(PROVISION_SET_POINT, [{ vocabulary: ENERGY_ENVELOPE_VOCABULARY_ID, set: orscEnergyOverride }])],
    );
    const orscSet = PackSet.create([...installedFirstPartyPacks(), testEnergyRemodelPack, orscPack]);

    const wExt = wall("w_ext", 0, 0, 12 * FT, 0, {
      values: { "architecture.is_external": true, "architecture.thermal_transmittance": 0.2271 },
    });
    const win029 = opening("win_029", wExt, "window", 6 * FT, 36 * IN, 48 * IN, {
      values: { "architecture.thermal_transmittance": 1.647 },
    });

    const oregonModel = modelOf([
      LV1,
      determination("det_jur_or", "jurisdiction", "US-OR"),
      determination("det_code_or", "code_of_record.energy", "ORSC", "2023"),
      wExt,
      win029,
    ]);
    const washingtonModel = modelOf([
      LV1,
      determination("det_jur_wa", "jurisdiction", "US-WA"),
      determination("det_code_wa", "code_of_record.energy", "IECC", "2021"),
      wExt,
      win029,
    ]);

    const orThresholds = withPackSet(orscSet, () => resolveEnergyThresholds(oregonModel));
    expect(orThresholds.provisionSetId).toBe("orsc_2023_energy_screening");
    expect(orThresholds.windowMaxU).toBe(0.27);
    const ua = runPackCalc(orscSet, { calc: ENERGY_REMODEL_CALC_ID, model: oregonModel,
      inputs: { components: [{ id: "glass", category: "window", area_ft2: 100, u_factor: 0.29 }] } });
    if (!ua.ok) throw new Error("UA calculation failed");
    expect(ua.run.detail).toMatchObject({ status: "fail", totalUaProposed: 29, totalUaReference: 27 });

    const waThresholds = withPackSet(orscSet, () => resolveEnergyThresholds(washingtonModel));
    expect(waThresholds.provisionSetId).toBe(ENERGY_SCREENING_PROVISION_SET_ID);
    expect(waThresholds.windowMaxU).toBe(0.3);

    const orFindings = withPackSet(orscSet, () => runPackLint(oregonModel, orscSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(orFindings.some((f) => f.elementIds.includes("win_029"))).toBe(true);

    const waFindings = withPackSet(orscSet, () => runPackLint(washingtonModel, orscSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(waFindings.some((f) => f.elementIds.includes("win_029"))).toBe(false);
  });

  it("evaluates Total UA Tradeoff (IECC R402.1.5) where attic/wall insulation offsets slightly higher window U-factor, and fails when wall R-value drops", () => {
    const pass = runPackCalc(packSet, {
      calc: ENERGY_REMODEL_CALC_ID,
      inputs: ENERGY_UA_TRADEOFF_EXAMPLE,
    });
    expect(pass.ok).toBe(true);
    if (pass.ok) {
      expect(pass.run.values.find((v) => v.key === "status")?.value).toBe("pass");
      const proposed = Number(pass.run.values.find((v) => v.key === "total_ua_proposed")?.value);
      const ref = Number(pass.run.values.find((v) => v.key === "total_ua_reference")?.value);
      expect(proposed).toBeLessThanOrEqual(ref);
      expect(pass.run.detail).toMatchObject({ uaUnit: "Btu/(h·°F)" });
      expect(pass.run.values.filter((v) => v.key.startsWith("total_ua_")).map((v) => v.unit)).toEqual(["Btu/h", "Btu/h"]);
      expect(Number(pass.run.values.find((v) => v.key === "margin_pct")?.value)).toBeGreaterThan(0);
    }

    const degradedWall = runPackCalc(packSet, {
      calc: ENERGY_REMODEL_CALC_ID,
      inputs: {
        climate_zone: "4C",
        components: [
          { id: "ext-walls", category: "wall", area_ft2: 1400, r_value: 11, reference_u_factor: 0.045 },
          { id: "windows", category: "window", area_ft2: 260, u_factor: 0.34, reference_u_factor: 0.3 },
          { id: "front-door", category: "door", area_ft2: 21, u_factor: 0.18, reference_u_factor: 0.2 },
          { id: "attic-ceiling", category: "ceiling", area_ft2: 1600, r_value: 60, reference_u_factor: 0.026 },
          { id: "crawl-floor", category: "floor", area_ft2: 1600, r_value: 30, reference_u_factor: 0.033 },
        ],
        slabs: [{ id: "garage-apron", perimeter_ft: 40, heated: false, f_factor: 0.73, reference_f_factor: 0.73 }],
      },
    });
    expect(degradedWall.ok).toBe(true);
    if (degradedWall.ok) {
      expect(degradedWall.run.values.find((v) => v.key === "status")?.value).toBe("fail");
      expect(degradedWall.run.issues.some((i) => i.severity === "error")).toBe(true);
    }

    // Envelope lint check honors a current fingerprinted UA pass determination and skips commercial/garage scopes.
    const wHighU = wall("w_u", 0, 0, 12 * FT, 0, {
      values: { "architecture.is_external": true, "architecture.thermal_transmittance": 0.31 },
    });
    const rHighInsul = roof("rf_attic", 0, 0, 20, 20, {
      values: { "architecture.r_value": 10.57 },
    });
    const wComm = wall("w_comm", 20 * FT, 0, 32 * FT, 0, {
      values: { "architecture.is_external": true, [ENERGY_REMODEL_PARAM.occupancyScope]: "commercial" },
    });
    const baseEnvelopeModel = modelOf([LV1, LV2, wHighU, rHighInsul, wComm]);
    const failLint = withPackSet(packSet, () => runPackLint(baseEnvelopeModel, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(failLint.map((f) => f.elementIds)).toEqual([["w_u"]]);

    const extractedUa = withPackSet(packSet, () => extractModelEnergyUaInput(baseEnvelopeModel));
    const modelUaRun = runPackCalc(packSet, {
      calc: ENERGY_REMODEL_CALC_ID,
      model: baseEnvelopeModel,
      inputs: extractedUa,
    });
    if (!modelUaRun.ok) throw new Error("Expected model Total UA calculation to succeed");
    const uaDetail = modelUaRun.run.detail as {
      readonly passes: boolean;
      readonly envelopeFingerprint: string | null;
      readonly determinationInputs: readonly InputRef[] | null;
    };
    expect(uaDetail.passes).toBe(true);
    expect(uaDetail.envelopeFingerprint).toMatch(/^sha384:[0-9a-f]{96}$/);

    const uaPassedLint = withPackSet(packSet, () =>
      runPackLint(
        modelOf([
          LV1,
          LV2,
          wHighU,
          rHighInsul,
          wComm,
          determination("det_ua", ENERGY_REMODEL_CALC_ID, "pass", undefined, uaDetail.determinationInputs ?? []),
        ]),
        packSet,
      ),
    ).filter((f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck);
    expect(uaPassedLint).toEqual([]);
  });

  it("enforces garage-to-dwelling separation (R302.5.1/R302.6), property line separation (R302.1), and scoped IRC stair/guard checks (R311.7/R312.1)", () => {
    // 1. Garage-to-bedroom direct door fails; moving to hallway with 20-min door + 1/2" gypsum passes.
    const garage = room("rm_gar", "Garage", 0, 0, 20, 20, {
      values: { [ENERGY_REMODEL_PARAM.occupancyScope]: "accessory_garage" },
    });
    const bedroom = room("rm_bed", "Bedroom 1", 20, 0, 34, 12, {
      values: {
        [ENERGY_REMODEL_PARAM.occupancyScope]: "irc_dwelling",
        "residential.is_sleeping_room": true,
      },
    });
    const hallway = room("rm_hall", "Hallway", 20, 12, 34, 20, {
      values: { [ENERGY_REMODEL_PARAM.occupancyScope]: "irc_dwelling" },
    });
    const sepWallBad = wall("w_sep", 20 * FT, 0, 20 * FT, 20 * FT);
    const badDoor = opening("d_gar_bed", sepWallBad, "door", 6 * FT, 32 * IN, 80 * IN, {
      values: { "arch.fire_rating": "20 min" },
    });

    const badGarFindings = withPackSet(packSet, () =>
      runPackLint(modelOf([LV1, garage, bedroom, hallway, sepWallBad, badDoor]), packSet),
    ).filter((f) => f.rule === ENERGY_REMODEL_LINT.garageDwellingSeparation);
    expect(badGarFindings.some((f) => f.message.includes("sleeping room"))).toBe(true);
    expect(badGarFindings.some((f) => f.message.includes("gypsum"))).toBe(true);

    // The 4 ft shared length on a 100 ft wall ends before the first of nine old samples.
    const longWall = wall("w_long", 20 * FT, 0, 20 * FT, 100 * FT);
    const shortRoom = room("short", "Bedroom", 20, 0, 34, 4, { values: { "residential.is_sleeping_room": true } });
    const endDoor = opening("end_door", longWall, "door", 2 * FT, 32 * IN, 80 * IN, {});
    const shortFindings = findingsOf(ENERGY_REMODEL_LINT.garageDwellingSeparation, [LV1, garage, shortRoom, longWall, endDoor]);
    expect(shortFindings.some((f) => f.message.includes("sleeping room"))).toBe(true);
    expect(shortFindings.some((f) => f.message.includes("gypsum"))).toBe(true);

    const sepWallGood = wall("w_sep", 20 * FT, 0, 20 * FT, 20 * FT, {
      values: { [ENERGY_REMODEL_PARAM.garageSeparationGypsumMm]: 12.7 },
    });
    const hardware = { [ENERGY_REMODEL_PARAM.doorSelfClosing]: true, [ENERGY_REMODEL_PARAM.doorSelfLatching]: true };
    const goodDoor = opening("d_gar_hall", sepWallGood, "door", 16 * FT, 32 * IN, 80 * IN, {
      values: { ...hardware, "arch.fire_rating": "20 min" },
    });
    const goodGarFindings = withPackSet(packSet, () =>
      runPackLint(modelOf([LV1, garage, bedroom, hallway, sepWallGood, goodDoor]), packSet),
    ).filter((f) => f.rule === ENERGY_REMODEL_LINT.garageDwellingSeparation);
    expect(goodGarFindings).toEqual([]);
    const ratedType: BimElement = {
      kind: "element_type", id: asElementId("rated"), version: 1, authoredRev: {}, name: "Rated assembly",
      values: { ...hardware, "arch.fire_rating": "20-minute" },
    };
    const typedDoor = { ...goodDoor, typeId: ratedType.id, values: {} };
    const typedLint = runPackLint(modelOf([LV1, garage, hallway, sepWallGood, ratedType, typedDoor]), packSet);
    expect(typedLint.filter((f) => f.rule === ENERGY_REMODEL_LINT.garageDwellingSeparation)).toEqual([]);

    const garageFindings = (values: Record<string, string | boolean | number>) =>
      findingsOf(ENERGY_REMODEL_LINT.garageDwellingSeparation, [LV1, garage, hallway, sepWallGood, { ...goodDoor, values }]);
    for (const material of ["solid_wood", "solid_steel", "honeycomb_core_steel"]) {
      const construction = { ...hardware, [ENERGY_REMODEL_PARAM.garageDoorMaterial]: material };
      expect(garageFindings({ ...construction, [ENERGY_REMODEL_PARAM.garageDoorThicknessMm]: 1.375 * IN })).toEqual([]);
      expect(garageFindings({ ...construction, [ENERGY_REMODEL_PARAM.garageDoorThicknessMm]: 1.25 * IN })).toHaveLength(1);
    }
    expect(garageFindings({ "arch.fire_rating": "20 min" })[0]?.message).toContain("self-latching");

    // Habitable room above garage requires 5/8 in. (15.875 mm) Type X gypsum.
    const bedAbove = room("rm_bed_up", "Bonus Room", 0, 0, 16, 16, {
      level: LV2,
      values: { [ENERGY_REMODEL_PARAM.occupancyScope]: "irc_dwelling" },
    });
    const aboveFindings = withPackSet(packSet, () =>
      runPackLint(modelOf([LV1, LV2, garage, hallway, bedAbove, sepWallGood, goodDoor]), packSet),
    ).filter((f) => f.rule === ENERGY_REMODEL_LINT.garageDwellingSeparation);
    expect(aboveFindings).toHaveLength(1);
    expect(aboveFindings[0]?.message).toContain("Type X");
    expect(aboveFindings[0]?.elementIds).toEqual([garage.id]);
    const nextDoor = room("rm_next", "Bedroom", 20, 0, 34, 12, { level: LV2 });
    expect(findingsOf(ENERGY_REMODEL_LINT.garageDwellingSeparation, [LV1, LV2, garage, nextDoor])).toEqual([]);
    const protectedGarage = { ...garage, values: {
      ...garage.values, [ENERGY_REMODEL_PARAM.garageCeilingTypeX]: true, [ENERGY_REMODEL_PARAM.garageSeparationGypsumMm]: 15.875,
    } };
    expect(findingsOf(ENERGY_REMODEL_LINT.garageDwellingSeparation, [LV1, LV2, protectedGarage, hallway, bedAbove, sepWallGood, goodDoor])).toEqual([]);

    // 2. Property line separation (IRC R302.1): <5 ft needs 1-hr rating, <3 ft forbids openings.
    const wLotLine = wall("w_lot", 0, 0, 15 * FT, 0, {
      values: {
        "architecture.is_external": true,
        [ENERGY_REMODEL_PARAM.fireSeparationDistanceMm]: 2.5 * FT,
        [ENERGY_REMODEL_PARAM.eaveProjectionMm]: 1 * FT,
      },
    });
    const ratedWall = { ...wLotLine, typeId: ratedType.id, values: {
      "architecture.is_external": true, [ENERGY_REMODEL_PARAM.fireSeparationDistanceMm]: 4 * FT,
    } };
    const wallType = { ...ratedType, values: { "arch.fire_resistance": 1 } };
    expect(runPackLint(modelOf([LV1, wallType, ratedWall]), packSet)
      .filter((f) => f.rule === ENERGY_REMODEL_LINT.propertyLineSeparation)).toEqual([]);
    const lotWin = opening("win_lot", wLotLine, "window", 7 * FT, 36 * IN, 36 * IN);
    const lotFindings = withPackSet(packSet, () =>
      runPackLint(modelOf([LV1, wLotLine, lotWin]), packSet),
    ).filter((f) => f.rule === ENERGY_REMODEL_LINT.propertyLineSeparation);
    expect(lotFindings.some((f) => f.message.includes("1-hr fire-resistance"))).toBe(true);
    expect(lotFindings.some((f) => f.message.includes("eave projection"))).toBe(true);
    expect(lotFindings.some((f) => f.message.includes("openings are prohibited"))).toBe(true);

    // 3. IRC stair/guard strictly opt-in for occupancy_scope === "irc_dwelling".
    const resStairBad = stair("st_bad", [0, 0], [8, 0], 30 * IN, 12, {
      [ENERGY_REMODEL_PARAM.occupancyScope]: "irc_dwelling",
      [ENERGY_REMODEL_PARAM.stairHeadroomMm]: 74 * IN,
    });
    const commStairIgnored = stair("st_comm", [20, 0], [28, 0], 30 * IN, 12, {
      [ENERGY_REMODEL_PARAM.occupancyScope]: "commercial",
    });
    const unscopedStairIgnored = stair("st_none", [40, 0], [48, 0], 30 * IN, 12);
    const resGuardBad = railing("rl_bad", 32 * IN, {
      [ENERGY_REMODEL_PARAM.occupancyScope]: "irc_dwelling",
    });
    const resGuardOk = railing("rl_ok", 36 * IN, {
      [ENERGY_REMODEL_PARAM.occupancyScope]: "irc_dwelling",
    });
    const commGuardIgnored = railing("rl_comm", 32 * IN, {
      [ENERGY_REMODEL_PARAM.occupancyScope]: "commercial",
    });

    const stairFindings = withPackSet(packSet, () =>
      runPackLint(
        modelOf([LV1, LV2, resStairBad, commStairIgnored, unscopedStairIgnored, resGuardBad, resGuardOk, commGuardIgnored]),
        packSet,
      ),
    ).filter((f) => f.rule === ENERGY_REMODEL_LINT.ircStairAndGuard);

    expect(stairFindings.find((f) => f.elementIds.includes("st_bad"))?.message).toEqual(
      expect.stringContaining("riser"),
    );
    expect(stairFindings.find((f) => f.elementIds.includes("st_bad"))?.message).toEqual(
      expect.stringContaining("tread"),
    );
    expect(stairFindings.find((f) => f.elementIds.includes("st_bad"))?.message).toEqual(
      expect.stringContaining("width"),
    );
    expect(stairFindings.find((f) => f.elementIds.includes("st_bad"))?.message).toEqual(
      expect.stringContaining("headroom"),
    );
    expect(stairFindings.some((f) => f.elementIds.includes("st_comm"))).toBe(false);
    expect(stairFindings.some((f) => f.elementIds.includes("st_none"))).toBe(false);
    expect(stairFindings.some((f) => f.elementIds.includes("rl_bad"))).toBe(true);
    expect(stairFindings.some((f) => f.elementIds.includes("rl_ok"))).toBe(false);
    expect(stairFindings.some((f) => f.elementIds.includes("rl_comm"))).toBe(false);
  });

  it("handles a 1972 house remodel using kernel phases: demo LF/SF, tie-ins, hazmat flags, and bearing cut-in rule", () => {
    const extBearingWall = wall("w_ext_existing", 0, 0, 24 * FT, 0, {
      phaseCreated: "phase-existing",
      values: {
        "architecture.load_bearing": true,
        [ENERGY_REMODEL_PARAM.existingYearBuilt]: 1972,
      },
    });
    const demoPartition = wall("w_demo_part", 10 * FT, 0, 10 * FT, 12 * FT, {
      heightMm: 9 * FT,
      thicknessMm: 5 * IN,
      phaseCreated: "phase-existing",
      phaseDemolished: "phase-new",
    });
    const demoSlab = slab("s_demo", 0, 0, 10, 10, {
      thicknessMm: 4 * IN,
      phaseCreated: "phase-existing",
      phaseDemolished: "phase-new",
    });
    const sliderCutInUnshored = opening("d_slider", extBearingWall, "door", 14 * FT, 8 * FT, 80 * IN, {
      phaseCreated: "phase-new",
    });
    const additionWall = wall("w_add", 24 * FT, 0, 24 * FT, 14 * FT, {
      phaseCreated: "phase-new",
    });
    const additionRoof = roof("rf_add", 18, 0, 30, 14, {
      phaseCreated: "phase-new",
    });

    const modelUnshored = modelOf([
      LV1,
      LV2,
      extBearingWall,
      demoPartition,
      demoSlab,
      sliderCutInUnshored,
      additionWall,
      additionRoof,
    ]);

    const scope = computeRemodelScope(modelUnshored);
    expect(scope.demolition.code).toBe("02-100");
    expect(scope.demolition.wallCount).toBe(1);
    expect(scope.demolition.wallLf).toBeCloseTo(12, 1);
    expect(scope.demolition.wallSf).toBeCloseTo(108, 1);
    expect(scope.demolition.slabCount).toBe(1);
    expect(scope.demolition.slabSf).toBeCloseTo(100, 1);
    expect(scope.demolition.slabConcreteCy).toBeGreaterThan(1.1);
    expect(scope.demolition.estimatedDebrisCy).toBeGreaterThan(scope.demolition.solidDebrisCy);

    expect(scope.tieIns.code).toBe("02-170");
    expect(scope.tieIns.cutIns).toHaveLength(1);
    expect(scope.tieIns.cutIns[0]?.openingId).toBe("d_slider");
    expect(scope.tieIns.cutIns[0]?.isLoadBearing).toBe(true);
    expect(scope.tieIns.wallAbutments.some((a) => a.newWallId === "w_add" && a.existingWallId === "w_ext_existing")).toBe(true);
    expect(scope.tieIns.roofTieIns.some((t) => t.roofId === "rf_add" && t.existingWallId === "w_ext_existing")).toBe(true);

    expect(scope.hazmat.code).toBe("02-160");
    expect(scope.hazmat.existingYearBuilt).toBe(1972);
    expect(scope.hazmat.leadRrpFlagged).toBe(true);
    expect(scope.hazmat.asbestosSurveyFlagged).toBe(true);
    expect(scope.hazmat.notices.length).toBe(2);

    const unshoredFindings = withPackSet(packSet, () => runPackLint(modelUnshored, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.remodelBearingCutIn,
    );
    expect(unshoredFindings).toHaveLength(1);
    expect(unshoredFindings[0]?.elementIds).toContain("d_slider");
    expect(unshoredFindings[0]?.message).toContain(ENERGY_REMODEL_PARAM.shoringAndHeaderPlanned);

    const sliderPlanned = opening("d_slider", extBearingWall, "door", 14 * FT, 8 * FT, 80 * IN, {
      phaseCreated: "phase-new",
      values: { [ENERGY_REMODEL_PARAM.shoringAndHeaderPlanned]: true },
    });
    const modelPlanned = modelOf([
      LV1,
      LV2,
      extBearingWall,
      demoPartition,
      demoSlab,
      sliderPlanned,
      additionWall,
      additionRoof,
    ]);
    const plannedFindings = withPackSet(packSet, () => runPackLint(modelPlanned, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.remodelBearingCutIn,
    );
    expect(plannedFindings).toEqual([]);
  });
});

it("checks automatic risers exactly as explicit ones and detects the short tread", () => {
  const top = { ...LV2, elevationMm: 2100 };
  const explicit = stair("auto", [0, 0], [2200 / FT, 0], 1000, 12, { [ENERGY_REMODEL_PARAM.occupancyScope]: "irc_dwelling" });
  const { risers, ...automatic } = explicit;
  expect(risers).toBe(12);
  const check = (s: BimElement) => runPackLint(modelOf([LV1, top, s]), packSet)
    .filter((f) => f.rule === ENERGY_REMODEL_LINT.ircStairAndGuard).map((f) => f.message);
  expect(check(automatic)).toEqual([expect.stringContaining("tread")]);
  expect(check(automatic)).toEqual(check(explicit));
  expect(check({ ...automatic, end: { x: 3000, y: 0 } })).toEqual([]);
});

it("uses Architecture's SI assembly resistance and excludes wood decks from the slab check", () => {
  const wallR = (id: string, r: number) => wall(id, 0, 0, 12 * FT, 0, {
    values: { "architecture.is_external": true, "architecture.r_value": r },
  });
  const deck = slab("deck", 0, 0, 10, 10, { values: { "residential.is_wood_deck": true } });
  const findings = runPackLint(modelOf([LV1, deck, slab("floor", 10, 0, 20, 10), wallR("low", 1), wallR("high", 6)]), packSet);
  expect(findings.filter((f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck)
    .flatMap((f) => f.elementIds).sort()).toEqual(["floor", "low"]);
});

const demolished = <T extends BimElement>(el: T): T => ({ ...el, phaseDemolished: "phase-new" });

const findingsOf = (rule: string, elements: readonly BimElement[], set: PackSet = packSet) =>
  withPackSet(set, () => runPackLint(modelOf(elements), set)).filter((f) => f.rule === rule);

/** Each finding's elements, which lint reports sorted. */
const named = (findings: readonly { readonly elementIds: readonly string[] }[]) => findings.map((f) => f.elementIds.join(",")).sort();

const DWELLING = { [ENERGY_REMODEL_PARAM.occupancyScope]: "irc_dwelling" };
const GARAGE = { [ENERGY_REMODEL_PARAM.occupancyScope]: "accessory_garage" };

it("raises no separation finding for a demolished garage, bedroom, door, wall or window", () => {
  const garage = room("gar", "Garage", 0, 0, 20, 20, { values: GARAGE });
  const bedroom = room("bed", "Bedroom 1", 20, 0, 34, 20, { values: DWELLING });
  const sep = wall("w_sep", 20 * FT, 0, 20 * FT, 20 * FT);
  const door = opening("d_gar", sep, "door", 6 * FT, 32 * IN, 80 * IN);
  const separation = (...els: BimElement[]) => findingsOf(ENERGY_REMODEL_LINT.garageDwellingSeparation, [LV1, ...els]);

  expect(named(separation(garage, bedroom, sep, door))).toEqual(["bed,d_gar,w_sep", "bed,gar,w_sep"]);
  expect(separation(demolished(garage), bedroom, sep, door)).toEqual([]);
  expect(separation(garage, demolished(bedroom), sep, door)).toEqual([]);
  expect(named(separation(garage, bedroom, sep, demolished(door)))).toEqual(["bed,gar,w_sep"]);
  expect(separation(garage, bedroom, demolished(sep), door)).toEqual([]);

  const lot = wall("w_lot", 0, 0, 15 * FT, 0, {
    values: { [ENERGY_REMODEL_PARAM.fireSeparationDistanceMm]: 2.5 * FT, "arch.fire_resistance": 1 },
  });
  const win = opening("win_lot", lot, "window", 7 * FT, 36 * IN, 36 * IN);
  const lotLine = (...els: BimElement[]) => findingsOf(ENERGY_REMODEL_LINT.propertyLineSeparation, [LV1, ...els]);
  expect(lotLine(lot, win)).toHaveLength(1);
  expect(lotLine(lot, demolished(win))).toEqual([]);
  expect(lotLine(demolished(lot), win)).toEqual([]);
  const unrated = wall("w_lot", 0, 0, 15 * FT, 0, { values: { [ENERGY_REMODEL_PARAM.fireSeparationDistanceMm]: 2.5 * FT } });
  expect(lotLine(unrated)).toHaveLength(1);
  expect(lotLine(demolished(unrated))).toEqual([]);
});

it("raises no thermal finding for demolished envelope, or for an opening in a demolished wall", () => {
  const ext = wall("w_ext", 0, 0, 12 * FT, 0, { values: { "architecture.is_external": true } });
  const win = opening("win", ext, "window", 6 * FT, 36 * IN, 48 * IN);
  const floor = slab("floor", 0, 0, 10, 10);
  const cap = roof("rf", 0, 0, 10, 10);
  const thermal = (...els: BimElement[]) =>
    named(findingsOf(ENERGY_REMODEL_LINT.envelopeThermalCheck, [LV1, LV2, ...els]));

  expect(thermal(ext, win, floor, cap)).toEqual(["floor", "rf", "w_ext", "w_ext,win"]);
  expect(thermal(demolished(ext), demolished(floor), demolished(cap))).toEqual([]);
  expect(thermal(ext, demolished(win))).toEqual(["w_ext"]);
  expect(thermal(demolished(ext), win)).toEqual([]);
});

it("ignores a demolished slab over a stair and a demolished stair or guard", () => {
  const attic: Level = { ...LV2, id: asElementId("lv3"), name: "Level 3", elevationMm: 14 * FT };
  const flight = stair("st", [0, 0], [14, 0], 40 * IN, 16, DWELLING);
  const ceiling = slab("s_over", 0, -3, 20, 3, { level: attic });
  const narrow = stair("st_narrow", [0, 0], [14, 0], 30 * IN, 16, DWELLING);
  const low = railing("rl", 32 * IN, DWELLING);
  const stairs = (...els: BimElement[]) => findingsOf(ENERGY_REMODEL_LINT.ircStairAndGuard, [LV1, LV2, attic, ...els]);

  expect(stairs(flight, ceiling).map((f) => f.message)).toEqual([expect.stringContaining("headroom")]);
  expect(stairs(flight, demolished(ceiling))).toEqual([]);
  expect(stairs(narrow, low)).toHaveLength(2);
  expect(stairs(demolished(narrow), demolished(low))).toEqual([]);
});

it("still checks the width and stated tread of a stair with nowhere to climb to", () => {
  const stub = stair("st", [0, 0], [8, 0], 30 * IN, 12, { ...DWELLING, "architecture.tread_depth_mm": 230 });
  const { topLevelId, ...open } = stub;
  expect(topLevelId).toBe(LV2.id);
  const [finding] = findingsOf(ENERGY_REMODEL_LINT.ircStairAndGuard, [LV1, open]);
  expect(finding?.message).toContain("tread");
  expect(finding?.message).toContain("width");
  expect(finding?.message).not.toContain("riser");
});

it("skips a demolished cut-in opening but still counts it as demolition", () => {
  const bearing = wall("w_bear", 0, 0, 24 * FT, 0, { phaseCreated: "phase-existing", values: { "architecture.load_bearing": true } });
  const cut = opening("d_cut", bearing, "door", 12 * FT, 36 * IN, 80 * IN, { phaseCreated: "phase-new" });
  expect(findingsOf(ENERGY_REMODEL_LINT.remodelBearingCutIn, [LV1, bearing, cut])).toHaveLength(1);
  expect(findingsOf(ENERGY_REMODEL_LINT.remodelBearingCutIn, [LV1, bearing, demolished(cut)])).toEqual([]);
  expect(computeRemodelScope(modelOf([LV1, bearing, demolished(cut)])).demolition.openingCount).toBe(1);
});

it("does not treat a bedroom's closet as a sleeping room behind a garage door", () => {
  const garage = room("gar", "Garage", 0, 0, 20, 20, { values: GARAGE });
  const sep = wall("w_sep", 20 * FT, 0, 20 * FT, 20 * FT, { values: { [ENERGY_REMODEL_PARAM.garageSeparationGypsumMm]: 12.7 } });
  const door = opening("d_gar", sep, "door", 6 * FT, 32 * IN, 80 * IN, { values: {
    "arch.fire_rating": "20 min", [ENERGY_REMODEL_PARAM.doorSelfClosing]: true, [ENERGY_REMODEL_PARAM.doorSelfLatching]: true,
  } });
  const beyond = (name: string) =>
    findingsOf(ENERGY_REMODEL_LINT.garageDwellingSeparation, [LV1, garage, room("rm", name, 20, 0, 34, 20, { values: DWELLING }), sep, door])
      .map((f) => f.message);

  expect(beyond("Bedroom 1 Closet")).toEqual([]);
  expect(beyond("Bedroom 1")).toEqual([expect.stringContaining("sleeping room")]);
});

const energyAmendment = (id: string, windowU: number, base: string = ENERGY_SCREENING_PROVISION_SET_ID): ProvisionSetRow["set"] => ({
  schema: 1,
  id,
  base,
  label: id,
  instrument: "ORSC",
  edition: "2023",
  jurisdiction: "US-OR",
  changes: [{ change: "parameter", name: "ref_window_u_factor", value: windowU, unit: "Btu/h.ft2.degF", reason: "Test amendment" }],
});

const withEnergySets = (...sets: readonly ProvisionSetRow["set"][]): PackSet =>
  PackSet.create([
    ...installedFirstPartyPacks(),
    testEnergyRemodelPack,
    definePack({ id: "test_energy", name: "Test energy", version: "0.1.0", kernel: "^1.45.0" }, [
      contribute(PROVISION_SET_POINT, sets.map((set) => ({ vocabulary: ENERGY_ENVELOPE_VOCABULARY_ID, set }))),
    ]),
  ]);

const OREGON = determination("det_or", "jurisdiction", "US-OR");

it("applies neither of two rival energy amendments, in either load order, and says so", () => {
  const [first, second] = [energyAmendment("orsc_first", 0.27), energyAmendment("orsc_second", 0.25)];
  const host = wall("w", 0, 0, 12 * FT, 0, { values: { "architecture.is_external": true, "architecture.r_value": 6 } });
  const win = opening("win", host, "window", 6 * FT, 36 * IN, 48 * IN);
  const note = /orsc_(first|second) and orsc_(first|second) both fit this project/;

  for (const set of [withEnergySets(first, second), withEnergySets(second, first)]) {
    const thresholds = withPackSet(set, () => resolveEnergyThresholds(modelOf([LV1, OREGON])));
    expect(thresholds).toMatchObject({ provisionSetId: ENERGY_SCREENING_PROVISION_SET_ID, windowMaxU: 0.3, jurisdictionMatched: null });
    expect(thresholds.notes).toEqual([expect.stringMatching(note)]);
    expect(thresholds.notice).toMatch(note);

    const findings = findingsOf(ENERGY_REMODEL_LINT.envelopeThermalCheck, [LV1, OREGON, host, win], set);
    expect(findings.map((f) => f.message)).toEqual([expect.stringMatching(note)]);

    const ua = runPackCalc(set, { calc: ENERGY_REMODEL_CALC_ID, model: modelOf([LV1, OREGON]),
      inputs: { components: [{ id: "glass", category: "window", area_ft2: 100, u_factor: 0.29 }] } });
    if (!ua.ok) throw new Error("UA calculation failed");
    expect(ua.run.detail).toMatchObject({ notice: expect.stringMatching(note) });
  }
});

it("takes the energy amendment that extends the other, in either load order", () => {
  const state = energyAmendment("orsc", 0.27);
  const revised = energyAmendment("orsc_rev", 0.25, "orsc");
  for (const set of [withEnergySets(state, revised), withEnergySets(revised, state)]) {
    expect(withPackSet(set, () => resolveEnergyThresholds(modelOf([LV1, OREGON])))).toMatchObject({
      provisionSetId: "orsc_rev", windowMaxU: 0.25, notes: [],
    });
  }
});

it("lets the energy code of record decide the energy amendment, before the residential one", () => {
  const set = withEnergySets(energyAmendment("orsc", 0.27));
  const chosen = (...codes: readonly (readonly [discipline: string, value: string, edition: string])[]) => {
    const records = codes.map(([discipline, value, edition], i) => determination(`det_code_${i}`, `code_of_record.${discipline}`, value, edition));
    const { provisionSetId, notes } = withPackSet(set, () => resolveEnergyThresholds(modelOf([LV1, OREGON, ...records])));
    return [provisionSetId, ...notes];
  };
  const base = ENERGY_SCREENING_PROVISION_SET_ID;

  expect(chosen(["energy", "ORSC", "2023"])).toEqual(["orsc"]);
  expect(chosen(["residential", "ORSC", "2023"])).toEqual(["orsc"]);
  expect(chosen(["electrical", "NEC", "2023"])).toEqual(["orsc"]);
  expect(chosen(["energy", "IECC", "2021"], ["residential", "ORSC", "2023"])).toEqual([base]);
  expect(chosen(["energy", "IECC", "2018"], ["energy", "IECC", "2021"])).toEqual([base, expect.stringContaining("recorded more than once")]);
  expect(chosen(["energy", "OEESC", "2025"])).toEqual([base, expect.stringContaining("records OEESC 2025")]);
  // With no separate instrument, the record's own words still name the code.
  expect(chosen(["energy", "IECC 2018", "2018"])).toEqual([base, expect.stringContaining("records IECC 2018,")]);
});

it("uses the opening union on the profiled wall and distinguishes sprinkler protection at 3 to 5 feet", () => {
  const e = ENERGY_REMODEL_PARAM;
  const at = (distance: number, protectedHome: boolean, width: number) => {
    const host = wall("wall", 0, 0, 10 * FT, 0, { heightMm: 8 * FT, values: {
      [e.fireSeparationDistanceMm]: distance * FT, [e.sprinkleredDwelling]: protectedHome, "arch.fire_resistance": 1,
    } });
    const win = opening("win", host, "window", 5 * FT, width, 4 * FT);
    return findingsOf(ENERGY_REMODEL_LINT.propertyLineSeparation, [LV1, host, win, { ...win, id: asElementId("same") }]);
  };
  expect(at(3, false, 5 * FT)).toEqual([]);
  expect(at(4, false, 5 * FT + 1)[0]?.message).toContain("25%");
  expect(at(5, false, 6 * FT)).toEqual([]);
  expect(at(3, true, 6 * FT)).toEqual([]);
  expect(at(2.99, true, FT)[0]?.message).toContain("prohibited");
  const plain = wall("plain", 0, 0, 10 * FT, 0, { values: { [e.fireSeparationDistanceMm]: 3 * FT, [e.sprinkleredDwelling]: true } });
  expect(findingsOf(ENERGY_REMODEL_LINT.propertyLineSeparation, [LV1, plain])).toEqual([]);
});

it("distinguishes a flight guard, a landing guard and a guard used as a stair handrail", () => {
  const check = (role: string, h: number) => findingsOf(ENERGY_REMODEL_LINT.ircStairAndGuard, [LV1, railing("rail", h * IN, {
    [ENERGY_REMODEL_PARAM.occupancyScope]: "irc_dwelling", [ENERGY_REMODEL_PARAM.guardLocation]: role,
  })]);
  expect(check("open_stair", 34)).toEqual([]);
  expect(check("open_stair", 33)).toHaveLength(1);
  expect(check("level", 34)).toHaveLength(1);
  expect(check("open_stair_handrail", 38)).toEqual([]);
  expect(check("open_stair_handrail", 39)).toHaveLength(1);
});

describe("Total UA tradeoff determination fingerprint & edit/reopen lifecycle", () => {
  const applyCmd = (model: ModelState, cmd: Command): ModelState => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    return res.model;
  };

  // Conditioned cottage: exterior wall U ≈ 0.0528 Btu/(h·ft²·°F) (> 0.045 target) and window U ≈ 0.317 (> 0.30 target),
  // offset by R-60 attic roof (10.567 m²·K/W → U ≈ 0.0167 < 0.026 target) and R-38 floor slab (6.692 m²·K/W → U ≈ 0.0263 < 0.033).
  function buildTradeoffEnvelopeModel(): ModelState {
    const extWall = wall("w_ext", 0, 0, 20 * FT, 0, {
      values: {
        "architecture.is_external": true,
        "architecture.thermal_transmittance": 0.3, // ~0.0528 Btu/(h·ft²·°F) > 0.045 prescriptive
      },
    });
    const extWin = opening("win_ext", extWall, "window", 10 * FT, 36 * IN, 48 * IN, {
      values: {
        "architecture.thermal_transmittance": 1.8, // ~0.3170 Btu/(h·ft²·°F) > 0.30 prescriptive
      },
    });
    const attic = roof("rf_attic", 0, 0, 24, 24, {
      values: {
        "architecture.r_value": 10.567, // ~R-60
      },
    });
    const crawlFloor = slab("sl_floor", 0, 0, 24, 24, {
      values: {
        "architecture.r_value": 6.692, // ~R-38
      },
    });
    return modelOf([LV1, LV2, extWall, extWin, attic, crawlFloor]);
  }

  it("Test 1: suppresses prescriptive U/R warnings when a valid fingerprinted UA pass is recorded, and stays valid across unrelated interior edits", () => {
    const model0 = buildTradeoffEnvelopeModel();
    const beforeFindings = withPackSet(packSet, () => runPackLint(model0, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(named(beforeFindings)).toEqual(["w_ext", "w_ext,win_ext"]);

    const uaInputs = withPackSet(packSet, () => extractModelEnergyUaInput(model0, { climateZone: "4C" }));
    const calcRes = runPackCalc(packSet, {
      calc: ENERGY_REMODEL_CALC_ID,
      model: model0,
      inputs: uaInputs,
    });
    if (!calcRes.ok) throw new Error("Expected Total UA calculation to succeed");
    const detail = calcRes.run.detail as {
      readonly status: string;
      readonly passes: boolean;
      readonly totalUaProposed: number;
      readonly totalUaReference: number;
      readonly envelopeFingerprint: string | null;
      readonly determinationInputs: readonly InputRef[] | null;
    };
    expect(detail.status).toBe("pass");
    expect(detail.passes).toBe(true);
    expect(detail.totalUaProposed).toBeLessThan(detail.totalUaReference);
    expect(detail.envelopeFingerprint).toBe(withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(model0, { climateZone: "4C" })));
    expect(withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(model0, { climateZone: "2B" }))).not.toBe(detail.envelopeFingerprint);
    expect(withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(model0, { climateZone: "6B" }))).not.toBe(detail.envelopeFingerprint);

    const detInputs = withPackSet(packSet, () => energyUaDeterminationInputs(model0, detail));
    const modelRecorded = applyCmd(model0, {
      type: "record_determination",
      determinationId: "det_ua_v1",
      subject: { kind: "model" },
      key: ENERGY_REMODEL_CALC_ID,
      value: "pass",
      inputs: [...detInputs],
      reasoning: "High-R attic and floor insulation offset slightly higher wall and window U-factors.",
      decidedBy: "Energy Modeler",
      confidence: "high",
    });

    const afterRecordFindings = withPackSet(packSet, () => runPackLint(modelRecorded, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(afterRecordFindings).toEqual([]);

    // Unrelated interior partition, commercial wall, and wood deck edits do not invalidate the envelope fingerprint.
    const interiorWall = wall("w_int", 4 * FT, 2 * FT, 16 * FT, 2 * FT, {
      values: { "architecture.is_external": false },
    });
    const woodDeck = slab("sl_deck", 0, -10, 12, 0, {
      values: { "residential.is_wood_deck": true },
    });
    const modelWithInteriorEdit: ModelState = {
      ...modelRecorded,
      revision: asRevision(modelRecorded.revision + 1),
      elements: {
        ...modelRecorded.elements,
        [interiorWall.id]: interiorWall,
        [woodDeck.id]: woodDeck,
      },
    };
    expect(withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(modelWithInteriorEdit, { climateZone: "4C" }))).toBe(detail.envelopeFingerprint);
    const afterInteriorEditFindings = withPackSet(packSet, () => runPackLint(modelWithInteriorEdit, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(afterInteriorEditFindings).toEqual([]);
  });

  it("Test 2 (Envelope edit / reopen without refresh): worsening wall U or changing envelope geometry re-exposes deficiencies and flags the recorded UA study as stale until superseded", () => {
    const model0 = buildTradeoffEnvelopeModel();
    const detInputs = withPackSet(packSet, () =>
      energyUaDeterminationInputs(model0, { climateZone: "4C" }),
    );
    const modelRecorded = applyCmd(model0, {
      type: "record_determination",
      determinationId: "det_ua_v1",
      subject: { kind: "model" },
      key: ENERGY_REMODEL_CALC_ID,
      value: "pass",
      inputs: [...detInputs],
      reasoning: "Recorded Total UA pass on initial envelope.",
      decidedBy: "Energy Modeler",
      confidence: "high",
    });

    // Incremental lint engine starts clean on the valid recorded model.
    const engine = withPackSet(packSet, () => {
      const e = new LintEngine();
      e.build(modelRecorded);
      return e;
    });
    expect(
      withPackSet(packSet, () => engine.check({ config: DEFAULT_LINT_CONFIG })).filter(
        (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
      ),
    ).toEqual([]);

    // Edit & reopen without refreshing determination: worsen exterior wall U-factor, serialize, and reopen.
    const worsenedRaw = applyCmd(modelRecorded, {
      type: "set_element_values",
      elementIds: ["w_ext"],
      values: { "architecture.thermal_transmittance": 0.65 }, // ~0.1145 Btu/(h·ft²·°F)
    });
    const modelWorsenedWall = readModelSnapshot(JSON.stringify(worsenedRaw), "reopened-wall.json");

    const coldFindings = withPackSet(packSet, () => runPackLint(modelWorsenedWall, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(named(coldFindings)).toEqual(["det_ua_v1", "w_ext", "w_ext,win_ext"]);
    expect(coldFindings.find((f) => f.elementIds.includes("w_ext") && f.elementIds.length === 1)?.message).toContain(
      "exceeds screening target 0.045",
    );
    expect(coldFindings.find((f) => f.elementIds.includes("det_ua_v1"))?.message).toContain("stale");

    // True scoped incremental LintEngine advance + check({ ids: ["w_ext"] }) must re-evaluate both envelope and det_ua_v1.
    const incrementalFindings = withPackSet(packSet, () => {
      engine.advance(modelWorsenedWall, ["w_ext"]);
      return engine.check({ config: DEFAULT_LINT_CONFIG, ids: ["w_ext"] });
    }).filter((f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck);
    expect(named(incrementalFindings)).toEqual(["det_ua_v1", "w_ext", "w_ext,win_ext"]);

    // Geometry edit without refresh: restoring U but adding a second uncompensated exterior wall also invalidates fingerprint.
    const extraWall = wall("w_ext_east", 20 * FT, 0, 20 * FT, 14 * FT, {
      values: { "architecture.is_external": true, "architecture.thermal_transmittance": 0.31 },
    });
    const modelAddedWall: ModelState = {
      ...modelRecorded,
      revision: asRevision(modelRecorded.revision + 1),
      elements: { ...modelRecorded.elements, [extraWall.id]: extraWall },
    };
    const addedWallFindings = withPackSet(packSet, () => runPackLint(modelAddedWall, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(named(addedWallFindings)).toEqual(["det_ua_v1", "w_ext", "w_ext,win_ext", "w_ext_east"]);

    // Refreshing via supersede_determination with an updated passing envelope clears both component and stale warnings.
    const refreshedCalc = runPackCalc(packSet, {
      calc: ENERGY_REMODEL_CALC_ID,
      model: modelAddedWall,
      inputs: withPackSet(packSet, () => extractModelEnergyUaInput(modelAddedWall, { climateZone: "4C" })),
    });
    if (!refreshedCalc.ok) throw new Error("Expected refreshed UA calculation to succeed");
    const refreshedDetail = refreshedCalc.run.detail as {
      readonly passes: boolean;
      readonly determinationInputs: readonly InputRef[] | null;
    };
    expect(refreshedDetail.passes).toBe(true);

    const modelSuperseded = applyCmd(modelAddedWall, {
      type: "supersede_determination",
      determinationId: "det_ua_v1",
      newDeterminationId: "det_ua_v2",
      value: "pass",
      inputs: [...(refreshedDetail.determinationInputs ?? [])],
      reasoning: "Refreshed Total UA tradeoff after adding east exterior wall.",
      decidedBy: "Energy Modeler",
      confidence: "high",
    });
    const refreshedFindings = withPackSet(packSet, () => runPackLint(modelSuperseded, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(refreshedFindings).toEqual([]);
  });

  it("Test 3 (Provision-set / climate-zone switch without refresh): switching climate-zone energy provisions invalidates the recorded UA determination and unsuppresses deficiencies", () => {
    const colderCzProvisionSet: ProvisionSetInput = {
      schema: 1,
      id: "iecc_2021_cz6_cold_screening",
      base: ENERGY_SCREENING_PROVISION_SET_ID,
      label: "IECC 2021 Cold Climate Zone 6 Screening Override",
      instrument: "IECC",
      edition: "2021",
      jurisdiction: "US-MT",
      changes: [
        { change: "parameter", name: "ref_window_u_factor", value: 0.27, unit: "Btu/h.ft2.degF", reason: "Colder zone window U target" },
        { change: "parameter", name: "ref_wall_u_factor", value: 0.04, unit: "Btu/h.ft2.degF", reason: "Colder zone wall U target" },
        { change: "parameter", name: "ref_ceiling_u_factor", value: 0.021, unit: "Btu/h.ft2.degF", reason: "Colder zone ceiling U target" },
      ],
    };
    const czSet = withEnergySets(colderCzProvisionSet);

    // Initially in US-WA (uses base residential_energy_screening), record a valid passing UA tradeoff.
    const baseModel = buildTradeoffEnvelopeModel();
    const waModel = applyCmd(
      applyCmd(baseModel, {
        type: "record_determination",
        determinationId: "det_jur",
        subject: { kind: "model" },
        key: "jurisdiction",
        value: "US-WA",
        reasoning: "Initial site jurisdiction",
        decidedBy: "Project Lead",
        confidence: "high",
      }),
      {
        type: "record_determination",
        determinationId: "det_cor_energy",
        subject: { kind: "model" },
        key: "code_of_record.energy",
        value: "IECC",
        edition: "2021",
        reasoning: "Adopted energy code",
        decidedBy: "Project Lead",
        confidence: "high",
      },
    );

    const waCalc = runPackCalc(czSet, {
      calc: ENERGY_REMODEL_CALC_ID,
      model: waModel,
      inputs: withPackSet(czSet, () => extractModelEnergyUaInput(waModel, { climateZone: "4C" })),
    });
    if (!waCalc.ok) throw new Error("Expected WA UA calculation to run");
    const waDetail = waCalc.run.detail as {
      readonly passes: boolean;
      readonly provisionSetId: string;
      readonly determinationInputs: readonly InputRef[] | null;
    };
    expect(waDetail.passes).toBe(true);
    expect(waDetail.provisionSetId).toBe(ENERGY_SCREENING_PROVISION_SET_ID);

    const waRecorded = applyCmd(waModel, {
      type: "record_determination",
      determinationId: "det_ua_cz",
      subject: { kind: "model" },
      key: ENERGY_UA_PASS_DETERMINATION_KEY,
      value: true,
      inputs: [...(waDetail.determinationInputs ?? [])],
      reasoning: "Passing Total UA study under base screening provisions.",
      decidedBy: "Energy Modeler",
      confidence: "high",
    });
    expect(findingsOf(ENERGY_REMODEL_LINT.envelopeThermalCheck, Object.values(waRecorded.elements), czSet)).toEqual([]);

    // Switch jurisdiction to US-MT (activating iecc_2021_cz6_cold_screening) without refreshing det_ua_cz.
    const mtSwitched = applyCmd(waRecorded, {
      type: "supersede_determination",
      determinationId: "det_jur",
      newDeterminationId: "det_jur_mt",
      value: "US-MT",
      reasoning: "Moved project to colder climate jurisdiction US-MT.",
      decidedBy: "Project Lead",
      confidence: "high",
    });
    const mtFindings = withPackSet(czSet, () => runPackLint(mtSwitched, czSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(named(mtFindings)).toEqual(["det_ua_cz", "w_ext", "w_ext,win_ext"]);
    const staleProvisionMsg = mtFindings.find((f) => f.elementIds.includes("det_ua_cz"))?.message ?? "";
    expect(staleProvisionMsg).toContain("stale");
    expect(staleProvisionMsg).toContain(ENERGY_SCREENING_PROVISION_SET_ID);
    expect(staleProvisionMsg).toContain("iecc_2021_cz6_cold_screening");

    // Changing residential.climate_zone on the model without refreshing also marks the recorded UA study stale.
    const czParamChanged = applyCmd(waRecorded, {
      type: "set_element_values",
      elementIds: ["w_ext"],
      values: { [ENERGY_REMODEL_PARAM.climateZone]: "6B" },
    });
    const czParamFindings = withPackSet(czSet, () => runPackLint(czParamChanged, czSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(named(czParamFindings)).toEqual(["det_ua_cz", "w_ext", "w_ext,win_ext"]);
    expect(czParamFindings.find((f) => f.elementIds.includes("det_ua_cz"))?.message).toContain("climate zone");

    // Changing site.climate.climateZone via set_site_location + JSON serialize/reopen invalidates in both full and scoped lint.
    const siteInitial = applyCmd(baseModel, {
      type: "set_site_location",
      climate: { climateZone: "4C" },
    });
    const siteRecorded = applyCmd(siteInitial, {
      type: "record_determination",
      determinationId: "det_ua_site",
      subject: { kind: "model" },
      key: ENERGY_REMODEL_CALC_ID,
      value: "pass",
      inputs: [...withPackSet(czSet, () => energyUaDeterminationInputs(siteInitial))],
      reasoning: "Recorded under site climate 4C.",
      decidedBy: "Energy Modeler",
      confidence: "high",
    });
    expect(withPackSet(czSet, () => runPackLint(siteRecorded, czSet)).filter((f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck)).toEqual([]);

    const siteEdited = applyCmd(siteRecorded, {
      type: "set_site_location",
      climate: { climateZone: "6B" },
    });
    const siteReloaded = readModelSnapshot(JSON.stringify(siteEdited), "reopened-site.json");
    const siteFullFindings = withPackSet(czSet, () => runPackLint(siteReloaded, czSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    const siteScopedFindings = withPackSet(czSet, () => runPackLint(siteReloaded, czSet, { ids: [SITE_ID] })).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(named(siteFullFindings)).toEqual(["det_ua_site", "w_ext", "w_ext,win_ext"]);
    expect(named(siteScopedFindings)).toEqual(["det_ua_site", "w_ext", "w_ext,win_ext"]);

    // Switching jurisdiction between two jurisdictions sharing the same fallback base provision set still invalidates fingerprint.
    const sameFallbackSwitched = applyCmd(waRecorded, {
      type: "supersede_determination",
      determinationId: "det_jur",
      newDeterminationId: "det_jur_idaho",
      value: "US-ID",
      reasoning: "Moved site to US-ID (same fallback screening set, different governing jurisdiction record).",
      decidedBy: "Project Lead",
      confidence: "high",
    });
    const sameFallbackFindings = withPackSet(czSet, () => runPackLint(sameFallbackSwitched, czSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(named(sameFallbackFindings)).toEqual(["det_ua_cz", "w_ext", "w_ext,win_ext"]);
    expect(sameFallbackFindings.find((f) => f.elementIds.includes("det_ua_cz"))?.message).toContain("stale");
  });

  it("Test 4 (Unfingerprinted / bare determination & partial slice): rejects bare true/'pass' determinations without envelope_fingerprint and partial model slices", () => {
    const model0 = buildTradeoffEnvelopeModel();

    for (const [detKey, detVal] of [
      [ENERGY_REMODEL_CALC_ID, "pass"],
      [ENERGY_UA_PASS_DETERMINATION_KEY, true],
    ] as const) {
      const withBare = modelOf([...Object.values(model0.elements), determination("det_bare", detKey, detVal)]);
      const bareFindings = withPackSet(packSet, () => runPackLint(withBare, packSet)).filter(
        (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
      );
      expect(named(bareFindings)).toEqual(["det_bare", "w_ext", "w_ext,win_ext"]);
      expect(bareFindings.find((f) => f.elementIds.includes("det_bare"))?.message).toContain(
        `missing ${ENERGY_UA_FINGERPRINT_KEY}`,
      );
      expect(bareFindings.find((f) => f.elementIds.includes("w_ext") && f.elementIds.length === 1)?.message).toContain(
        "stale or unverified",
      );
    }

    // Partial slice audit refuses to suppress component checks even when a valid fingerprint is present.
    const validInputs = withPackSet(packSet, () => energyUaDeterminationInputs(model0));
    const withValid = modelOf([
      ...Object.values(model0.elements),
      determination("det_valid", ENERGY_REMODEL_CALC_ID, "pass", undefined, validInputs),
    ]);
    const fullAudit = withPackSet(packSet, () => auditRecordedUaTradeoff(withValid, false));
    expect(fullAudit.uaPassed).toBe(true);
    expect(fullAudit.invalidByRecordId.size).toBe(0);

    const partialAudit = withPackSet(packSet, () => auditRecordedUaTradeoff(withValid, true));
    expect(partialAudit.uaPassed).toBe(false);
    expect(partialAudit.invalidByRecordId.get("det_valid")).toContain("partial model slice");
    expect(validInputs.some((i) => i.key === ENERGY_UA_PROVISION_SET_KEY)).toBe(true);

    // Mismatched tabletop calc inputs against a failing model withhold envelope_fingerprint and determinationInputs.
    const failingOnlyWall = modelOf([
      LV1,
      wall("w_bad", 0, 0, 20 * FT, 0, {
        values: { "architecture.is_external": true, "architecture.thermal_transmittance": 0.9 },
      }),
    ]);
    const mismatchedCalc = runPackCalc(packSet, {
      calc: ENERGY_REMODEL_CALC_ID,
      model: failingOnlyWall,
      inputs: ENERGY_UA_TRADEOFF_EXAMPLE,
    });
    if (!mismatchedCalc.ok) throw new Error("Expected tabletop calc to run");
    expect(mismatchedCalc.run.detail).toMatchObject({
      status: "pass",
      envelopeFingerprint: null,
      determinationInputs: null,
    });
    expect(() => withPackSet(packSet, () => energyUaDeterminationInputs(failingOnlyWall))).toThrow(/fails Total UA/);

    // Element-scoped determination instead of model-scoped determination is rejected and reported.
    const elementScoped = applyCmd(model0, {
      type: "record_determination",
      determinationId: "det_wrong_scope",
      subject: { kind: "element", id: "w_ext" },
      key: ENERGY_REMODEL_CALC_ID,
      value: "pass",
      inputs: [...validInputs],
      reasoning: "Mis-scoped to one wall instead of model.",
      decidedBy: "Energy Modeler",
      confidence: "high",
    });
    const wrongScopeFindings = withPackSet(packSet, () => runPackLint(elementScoped, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(named(wrongScopeFindings)).toEqual(["det_wrong_scope", "w_ext", "w_ext,win_ext"]);

    // Forged pass determination injecting current fingerprint or overridden reference_u_factor on a failing model is rejected.
    const failingFp = withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(failingOnlyWall));
    const overrideRefCalc = runPackCalc(packSet, {
      calc: ENERGY_REMODEL_CALC_ID,
      model: failingOnlyWall,
      inputs: {
        components: [{ id: "w_bad", category: "wall", area_ft2: 180, u_factor: 0.1585, reference_u_factor: 0.2 }],
      },
    });
    if (!overrideRefCalc.ok) throw new Error("Expected tabletop calc with reference override to run");
    expect(overrideRefCalc.run.detail).toMatchObject({
      status: "pass",
      envelopeFingerprint: null,
      determinationInputs: null,
    });

    for (const forgedInputs of [
      [{ key: ENERGY_UA_FINGERPRINT_KEY, value: failingFp }],
      [
        { key: ENERGY_UA_FINGERPRINT_KEY, value: failingFp },
        { key: "total_ua_proposed", value: 5, unit: "Btu/h" },
        { key: "total_ua_reference", value: 10, unit: "Btu/h" },
      ],
      [{ key: ENERGY_UA_FINGERPRINT_KEY, value: `sha256:${"a".repeat(64)}` }],
    ]) {
      const withForged = modelOf([
        ...Object.values(failingOnlyWall.elements),
        determination("det_forged", ENERGY_REMODEL_CALC_ID, "pass", undefined, forgedInputs),
      ]);
      const forgedFindings = withPackSet(packSet, () => runPackLint(withForged, packSet)).filter(
        (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
      );
      expect(named(forgedFindings)).toEqual(["det_forged", "w_bad"]);
    }
  });

  it("Test 5: covers hosted void cutters (slab shaft, filled roof skylight, custom wall void), slab F-factor requirements, overlapping openings, and unrounded fingerprint precision", () => {
    const rect = (x0: number, y0: number, x1: number, y1: number) => [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ];
    const voidProbePack = definePack({ id: "probe", name: "Test envelope voids", version: "1.0.0", kernel: "^1.45.0" }, [
      contribute(ELEMENT_KIND_POINT, [
        { kind: "probe.shaft", label: "Shaft", nature: "physical" },
        { kind: "probe.skylight", label: "Skylight", nature: "physical" },
        { kind: "probe.wall_void", label: "Wall Void", nature: "physical" },
      ]),
      contribute(HOST_VOID_POINT, [
        {
          kind: "probe.shaft",
          label: "Shaft",
          hostKinds: ["slab"],
          voidOf: (el, host) => ({
            elementId: el.id,
            hostId: host.id,
            role: "open",
            profile: rect(FT, FT, (el.version === 1 ? 4 : 10) * FT, 10 * FT),
          }),
        },
        {
          kind: "probe.skylight",
          label: "Skylight",
          hostKinds: [ARCH_ROOF_KIND],
          voidOf: (el, host) => ({
            elementId: el.id,
            hostId: host.id,
            role: "fill",
            profile: rect(2 * FT, 2 * FT, (el.version === 1 ? 4 : 8) * FT, 6 * FT),
          }),
        },
        {
          kind: "probe.wall_void",
          label: "Wall Void",
          hostKinds: ["wall"],
          voidOf: (el, host) => ({
            elementId: el.id,
            hostId: host.id,
            role: "open",
            profile: rect(FT, FT, (el.version === 1 ? 3 : 6) * FT, 5 * FT),
          }),
        },
      ]),
    ]);
    const voidSet = PackSet.create([...installedFirstPartyPacks(), testEnergyRemodelPack, voidProbePack]);

    const base = buildTradeoffEnvelopeModel();
    const customCutter = (
      kind: string,
      id: string,
      hostId: string,
      version: number,
      values?: Record<string, number>,
    ): BimElement => {
      const rec = {
        kind,
        id: asElementId(id),
        version,
        authoredRev: {},
        hostId: asElementId(hostId),
        ...(values ? { values } : {}),
      };
      return rec as BimElement;
    };
    const shaft1 = customCutter("probe.shaft", "cut_shaft", "sl_floor", 1);
    const sky1 = customCutter("probe.skylight", "cut_sky", "rf_attic", 1, {
      "architecture.thermal_transmittance": 3.4, // ~0.5988 > 0.55 skylightMaxU
    });
    const wvoid1 = customCutter("probe.wall_void", "cut_wall", "w_ext", 1);

    const voidModel1 = modelOf([...Object.values(base.elements), shaft1, sky1, wvoid1]);
    const voidDetInputs = withPackSet(voidSet, () => energyUaDeterminationInputs(voidModel1));
    const voidRecorded = modelOf([
      ...Object.values(voidModel1.elements),
      determination("det_voids", ENERGY_REMODEL_CALC_ID, "pass", undefined, voidDetInputs),
    ]);
    expect(withPackSet(voidSet, () => runPackLint(voidRecorded, voidSet)).filter((f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck)).toEqual([]);

    // Resizing each hosted cutter invalidates the UA determination in BOTH full lint and scoped lint ({ ids: [cutterId] }).
    for (const [cutterId, updated] of [
      ["cut_shaft", { ...shaft1, version: 2 }],
      ["cut_sky", { ...sky1, version: 2 }],
      ["cut_wall", { ...wvoid1, version: 2 }],
    ] as const) {
      const edited: ModelState = {
        ...voidRecorded,
        revision: asRevision(voidRecorded.revision + 1),
        elements: { ...voidRecorded.elements, [cutterId]: updated },
      };
      const full = withPackSet(voidSet, () => runPackLint(edited, voidSet)).filter(
        (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
      );
      const scoped = withPackSet(voidSet, () => runPackLint(edited, voidSet, { ids: [cutterId] })).filter(
        (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
      );
      expect(named(full)).toEqual(["cut_sky,rf_attic", "det_voids", "w_ext", "w_ext,win_ext"]);
      expect(named(scoped)).toEqual(named(full));
    }

    // Slab-edge R-0 without residential.slab_f_factor refuses UA suppression; stating residential.slab_f_factor enables tradeoff.
    const r0SlabNoF = slab("sl_r0", 0, 0, 20, 20, { values: { [ENERGY_REMODEL_PARAM.slabEdgeRValue]: 0 } });
    const highAttic = roof("rf_hi", 0, 0, 24, 24, { values: { "architecture.r_value": 14 } });
    const uncheckedSlabModel = modelOf([LV1, LV2, r0SlabNoF, highAttic]);
    expect(() => withPackSet(packSet, () => energyUaDeterminationInputs(uncheckedSlabModel))).toThrow(
      new RegExp(ENERGY_REMODEL_PARAM.slabFFactor),
    );
    const r0SlabWithF = slab("sl_r0", 0, 0, 20, 20, {
      values: { [ENERGY_REMODEL_PARAM.slabEdgeRValue]: 0, [ENERGY_REMODEL_PARAM.slabFFactor]: 0.76 },
    });
    const checkedSlabModel = modelOf([LV1, LV2, r0SlabWithF, highAttic]);
    const checkedSlabInputs = withPackSet(packSet, () => energyUaDeterminationInputs(checkedSlabModel));
    const checkedSlabRecorded = modelOf([
      ...Object.values(checkedSlabModel.elements),
      determination("det_slab_f", ENERGY_REMODEL_CALC_ID, "pass", undefined, checkedSlabInputs),
    ]);
    expect(
      withPackSet(packSet, () => runPackLint(checkedSlabRecorded, packSet)).filter(
        (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
      ),
    ).toEqual([]);

    // Overlapping openings on an exterior wall are flagged and refused by UA extraction/audit.
    const hostOverlap = wall("w_ov", 0, 0, 20 * FT, 0, {
      values: { "architecture.is_external": true, "architecture.thermal_transmittance": 0.24 },
    });
    const winA = opening("win_a", hostOverlap, "window", 10 * FT, 36 * IN, 48 * IN, {
      values: { "architecture.thermal_transmittance": 1.5 },
    });
    const winB = opening("win_b", hostOverlap, "window", 10 * FT, 36 * IN, 48 * IN, {
      values: { "architecture.thermal_transmittance": 1.5 },
    });
    const overlapModel = modelOf([LV1, LV2, hostOverlap, winA, winB, highAttic]);
    expect(() => withPackSet(packSet, () => extractModelEnergyUaInput(overlapModel))).toThrow(/overlap/);
    const overlapFindings = withPackSet(packSet, () => runPackLint(overlapModel, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(overlapFindings.some((f) => f.elementIds.includes("w_ov") && f.message.includes("overlapping"))).toBe(true);

    // Sub-rounding boundary U-factor edit, window move, and typeId change all alter computeEnergyEnvelopeFingerprint.
    const boundaryWallA = wall("w_b", 0, 0, 20 * FT, 0, {
      values: { "architecture.is_external": true, "architecture.thermal_transmittance": 0.2555360360084597 },
    });
    const boundaryWallB = wall("w_b", 0, 0, 20 * FT, 0, {
      values: { "architecture.is_external": true, "architecture.thermal_transmittance": 0.2555360560084597 },
    });
    const fpA = withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(modelOf([LV1, boundaryWallA])));
    const fpB = withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(modelOf([LV1, boundaryWallB])));
    expect(fpA).not.toBe(fpB);

    const movedWin = opening("win_ext", wall("w_ext", 0, 0, 20 * FT, 0, { values: { "architecture.is_external": true, "architecture.thermal_transmittance": 0.3 } }), "window", 12 * FT, 36 * IN, 48 * IN, {
      values: { "architecture.thermal_transmittance": 1.8 },
    });
    const movedModel: ModelState = { ...base, elements: { ...base.elements, win_ext: movedWin } };
    expect(withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(movedModel))).not.toBe(
      withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(base)),
    );
  });

  it("Test 6: covers SHGC & mandatory IECC R402.5 caps, native ceilings, mass/basement/crawlspace walls, slab depth & F-factor precedence, slab-only UA extraction, per-source climate-zone superseding, full provision parameter hashing, and ENERGY_UA_AUDIT_READ partial-slice refusal", () => {
    const base = buildTradeoffEnvelopeModel();

    // 1. SHGC edit invalidates fingerprint, and mandatory IECC R402.5 window_u_cap & window_shgc_cap are NEVER waived by uaPassed.
    const validBaseInputs = withPackSet(packSet, () => energyUaDeterminationInputs(base, { climateZone: "4C" }));
    const baseWithUa = modelOf([
      ...Object.values(base.elements),
      determination("det_ua_caps", ENERGY_REMODEL_CALC_ID, "pass", undefined, validBaseInputs),
    ]);
    const shgcEdited = applyCmd(baseWithUa, {
      type: "set_element_values",
      elementIds: ["win_ext"],
      values: { "architecture.shgc": 0.35 },
    });
    expect(withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(shgcEdited))).not.toBe(
      withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(baseWithUa)),
    );
    const shgcStaleFindings = withPackSet(packSet, () => runPackLint(shgcEdited, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(shgcStaleFindings.some((f) => f.elementIds.includes("det_ua_caps"))).toBe(true);

    // Even when a compensating R-80 attic envelope meets Total UA sum,
    // a window exceeding area-weighted IECC R402.5 window_u_cap (0.48) or Table R402.1.2 SHGC cap (0.40 in 4A)
    // is rejected for passing UA determination inputs and flagged even if a forged determination is recorded.
    const capWall = wall("w_cap", 0, 0, 20 * FT, 0, {
      values: { "architecture.is_external": true, "architecture.r_value": 5.3 },
    });
    const capWin = opening("win_cap", capWall, "window", 10 * FT, 24 * IN, 24 * IN, {
      values: {
        "architecture.thermal_transmittance": 3.0, // ~0.5283 Btu/(h·ft²·°F) > 0.48 window_u_cap
        "architecture.shgc": 0.52, // > 0.40 shgc_cap_zones_4_5 in 4A
      },
    });
    const r80Roof = roof("rf_r80", 0, 0, 24, 24, { values: { "architecture.r_value": 14.1 } });
    const capModel0 = applyCmd(modelOf([LV1, LV2, capWall, capWin, r80Roof]), {
      type: "set_site_location",
      climate: { climateZone: "4A" },
    });
    expect(() => withPackSet(packSet, () => energyUaDeterminationInputs(capModel0))).toThrow(/mandatory/);
    const capModelRecorded = modelOf([
      ...Object.values(capModel0.elements),
      determination("det_cap_pass", ENERGY_REMODEL_CALC_ID, "pass", undefined, [
        { key: ENERGY_UA_FINGERPRINT_KEY, value: withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(capModel0)) },
        { key: ENERGY_UA_PROVISION_SET_KEY, value: ENERGY_SCREENING_PROVISION_SET_ID },
        { key: "climate_zone", value: "4A" },
      ]),
    ]);
    const capFindings = withPackSet(packSet, () => runPackLint(capModelRecorded, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(capFindings.some((f) => f.elementIds.includes("win_cap") && f.message.includes("mandatory Total UA cap 0.48"))).toBe(true);
    expect(capFindings.some((f) => f.elementIds.includes("win_cap") && f.message.includes("above screening cap 0.4"))).toBe(true);

    // Area-weighted R402.5: a small 4 ft² U-0.50 transom paired with 100 ft² of U-0.28 windows averages ~0.288 <= 0.48 (no false R402.5 cap warning),
    // and Zone 2A imposes no R402.5 mandatory U-factor cap while still enforcing 0.25 SHGC (with 0.30 skylight Footnote d exclusion).
    const areaWeightWall = wall("w_aw", 0, 0, 30 * FT, 0, {
      values: { "architecture.is_external": true, "architecture.r_value": 5.3 },
    });
    const smallTransom = opening("win_tr", areaWeightWall, "window", 4 * FT, 24 * IN, 24 * IN, {
      values: { "architecture.thermal_transmittance": 2.84, "architecture.shgc": 0.24 }, // ~0.50 U, 4 ft²
    });
    const largeWin = opening("win_lg", areaWeightWall, "window", 16 * FT, 10 * FT, 10 * FT, {
      values: { "architecture.thermal_transmittance": 1.59, "architecture.shgc": 0.24 }, // ~0.28 U, 100 ft²
    });
    const awModel = applyCmd(modelOf([LV1, LV2, areaWeightWall, smallTransom, largeWin, r80Roof]), {
      type: "set_site_location",
      climate: { climateZone: "4A" },
    });
    const awDetInputs = withPackSet(packSet, () => energyUaDeterminationInputs(awModel));
    const awRecorded = modelOf([
      ...Object.values(awModel.elements),
      determination("det_aw", ENERGY_REMODEL_CALC_ID, "pass", undefined, awDetInputs),
    ]);
    expect(
      withPackSet(packSet, () => runPackLint(awRecorded, packSet)).filter(
        (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
      ),
    ).toEqual([]);

    // Calc-only Zone 2B without site climate still rejects missing SHGC and withholds fingerprint;
    // amending only ref_window_u_factor does NOT relax Zone 2B's 0.25 SHGC cap!
    const calcOnly2B = runPackCalc(withEnergySets(energyAmendment("orsc_win_only", 0.27)), {
      calc: ENERGY_REMODEL_CALC_ID,
      model: modelOf([...Object.values(base.elements), OREGON]),
      inputs: { climate_zone: "2B" },
    });
    if (!calcOnly2B.ok) throw new Error("Expected calc to return failure report");
    expect(calcOnly2B.run.detail).toMatchObject({ status: "fail", envelopeFingerprint: null });

    // Glazed door (>50% glazing) vs opaque door (<=50% glazing), wall SHGC, equivalent sloped roof vs sloped ceiling,
    // coincident insulated ceiling + roof (no double counting), missing slab insulation depth, and duplicate determination inputs.
    const doorHost = wall("w_dh", 0, 0, 20 * FT, 0, {
      values: { "architecture.is_external": true, "architecture.r_value": 6, "architecture.shgc": 0.2 },
    });
    const doorHost2 = wall("w_dh", 0, 0, 20 * FT, 0, {
      values: { "architecture.is_external": true, "architecture.r_value": 6, "architecture.shgc": 0.63 },
    });
    expect(withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(modelOf([LV1, doorHost])))).not.toBe(
      withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(modelOf([LV1, doorHost2]))),
    );
    const glazedDoor = opening("d_glz", doorHost, "door", 6 * FT, 36 * IN, 80 * IN, {
      values: { "architecture.thermal_transmittance": 0.9, "architecture.glazed_leaf": true, "architecture.glazing_area_fraction": 0.85 },
    });
    const opaqueDoor = opening("d_glz", doorHost, "door", 6 * FT, 36 * IN, 80 * IN, {
      values: { "architecture.thermal_transmittance": 0.9, "architecture.glazed_leaf": false, "architecture.glazing_area_fraction": 0.1 },
    });
    expect(withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(modelOf([LV1, doorHost, glazedDoor])))).not.toBe(
      withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(modelOf([LV1, doorHost, opaqueDoor]))),
    );

    const shedRoof20 = { ...roof("attic_s", 0, 0, 20, 20, { values: { "architecture.r_value": 14 } }), form: "shed" as const, slope: { rise: 0.75, directionDeg: 0 } };
    const slopedCeil20: Extract<BimElement, { kind: "ceiling" }> = {
      id: asElementId("ceil_s"),
      kind: "ceiling",
      classId: "arch.ceiling",
      version: 1,
      authoredRev: {},
      levelId: LV1.id,
      outline: shedRoof20.outline,
      form: "sloped",
      slope: { pitch: 0.75, directionDeg: 0 },
      heightMm: 2400,
      values: { "architecture.r_value": 14 },
    };
    const shedExtracted = withPackSet(packSet, () => extractModelEnergyUaInput(modelOf([LV1, LV2, shedRoof20])));
    const ceilExtracted = withPackSet(packSet, () => extractModelEnergyUaInput(modelOf([LV1, LV2, slopedCeil20])));
    expect(shedExtracted.components?.[0]?.area_ft2).toBeCloseTo(500, 4);
    expect(ceilExtracted.components?.[0]?.area_ft2).toBeCloseTo(500, 4);
    const bothExtracted = withPackSet(packSet, () => extractModelEnergyUaInput(modelOf([LV1, LV2, shedRoof20, slopedCeil20])));
    expect(bothExtracted.components).toHaveLength(1);
    expect(bothExtracted.components?.[0]?.id).toBe("ceil_s");

    // R-10 slab without insulation depth or slab_f_factor does not silently pass.
    const slabNoDepth = slab("sl_nodepth", 0, 0, 20, 20, { values: { [ENERGY_REMODEL_PARAM.slabEdgeRValue]: 10 } });
    expect(() => withPackSet(packSet, () => extractModelEnergyUaInput(modelOf([LV1, slabNoDepth])))).toThrow(/sl_nodepth/);
    expect(
      withPackSet(packSet, () => runPackLint(modelOf([LV1, slabNoDepth]), packSet))
        .filter((f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck)
        .some((f) => f.message.includes(ENERGY_REMODEL_PARAM.slabInsulationDepthFt)),
    ).toBe(true);

    // Explicit study climate_zone matching the model's governing site climate zone produces the IDENTICAL fingerprint and passes audit.
    const site4c = applyCmd(base, { type: "set_site_location", climate: { climateZone: "4C" } });
    expect(withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(site4c, { climateZone: "4C" }))).toBe(
      withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(site4c)),
    );
    const site4cExplicitInputs = withPackSet(packSet, () => energyUaDeterminationInputs(site4c, { climateZone: "4C" }));
    const site4cAudit = withPackSet(packSet, () =>
      auditRecordedUaTradeoff(
        modelOf([...Object.values(site4c.elements), determination("det_site4c", ENERGY_REMODEL_CALC_ID, "pass", undefined, site4cExplicitInputs)]),
      ),
    );
    expect(site4cAudit.uaPassed).toBe(true);

    // An opaque door (glazing_area_fraction <= 0.5) with a vision-lite SHGC is NOT treated as glazed fenestration,
    // and ceiling holes + lower-storey ceilings do NOT subtract roof thermal area above them.
    const opaqueVisionDoor = opening("d_vis", doorHost, "door", 6 * FT, 36 * IN, 80 * IN, {
      values: { "architecture.thermal_transmittance": 0.9, "architecture.glazing_area_fraction": 0.1, "architecture.shgc": 0.55 },
    });
    const visionDoor2B = applyCmd(modelOf([LV1, { ...doorHost, values: { "architecture.is_external": true, "architecture.r_value": 6 } }, opaqueVisionDoor]), {
      type: "set_site_location",
      climate: { climateZone: "2B" },
    });
    expect(
      withPackSet(packSet, () => runPackLint(visionDoor2B, packSet)).filter((f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck),
    ).toEqual([]);

    const ceilWithHole: Extract<BimElement, { kind: "ceiling" }> = {
      ...slopedCeil20,
      form: "flat",
      holes: [
        [
          { x: 5 * FT, y: 5 * FT },
          { x: 15 * FT, y: 5 * FT },
          { x: 15 * FT, y: 15 * FT },
          { x: 5 * FT, y: 15 * FT },
        ],
      ],
    };
    const flatRoof20 = roof("attic_flat", 0, 0, 20, 20, { values: { "architecture.r_value": 14 } });
    const holeExtracted = withPackSet(packSet, () => extractModelEnergyUaInput(modelOf([LV1, LV2, flatRoof20, ceilWithHole])));
    expect(holeExtracted.components?.find((c) => c.id === "ceil_s")?.area_ft2).toBeCloseTo(300, 4);
    expect(holeExtracted.components?.find((c) => c.id === "attic_flat")?.area_ft2).toBeCloseTo(100, 4);

    // An unrelated mezzanine slab elsewhere at z=2550 mm does not defeat ceiling precedence at (0,0)-(20,20).
    const mezzLevel: Level = { ...LV2, id: asElementId("lv_mezz"), name: "Mezz", elevationMm: 2550 };
    const remoteSlab = slab("sl_remote", 40, 40, 50, 50, { level: mezzLevel, values: { "architecture.r_value": 6 } });
    const withRemoteSlab = withPackSet(packSet, () =>
      extractModelEnergyUaInput(modelOf([LV1, LV2, mezzLevel, shedRoof20, slopedCeil20, remoteSlab])),
    );
    expect(withRemoteSlab.components?.some((c) => c.id === "attic_s")).toBe(false);
    expect(withRemoteSlab.components?.find((c) => c.id === "ceil_s")?.area_ft2).toBeCloseTo(500, 4);

    // Contradictory duplicate determination inputs are rejected.
    const dupDet = determination("det_dup", ENERGY_REMODEL_CALC_ID, "pass", undefined, [
      ...validBaseInputs,
      { key: ENERGY_UA_FINGERPRINT_KEY, value: `sha384:${"b".repeat(96)}` },
    ]);
    const dupAudit = withPackSet(packSet, () => auditRecordedUaTradeoff(modelOf([...Object.values(base.elements), dupDet])));
    expect(dupAudit.uaPassed).toBe(false);
    expect(dupAudit.invalidByRecordId.get("det_dup")).toContain("contradictory");

    // Cooling Zone 2B requires architecture.shgc and enforces 0.25 SHGC cap.
    const zone2Model = applyCmd(base, { type: "set_site_location", climate: { climateZone: "2B" } });
    expect(() => withPackSet(packSet, () => extractModelEnergyUaInput(zone2Model))).toThrow(/win_ext/);
    const zone2Lint = withPackSet(packSet, () => runPackLint(zone2Model, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(zone2Lint.some((f) => f.elementIds.includes("win_ext") && f.message.includes("missing architecture.shgc in climate zone 2B"))).toBe(true);

    // 2. Native ceiling element + mass / basement / crawlspace wall categories + slab insulation depth.
    const nativeCeiling: Extract<BimElement, { kind: "ceiling" }> = {
      id: asElementId("clg_attic"),
      kind: "ceiling",
      classId: "arch.ceiling",
      version: 1,
      authoredRev: {},
      levelId: LV1.id,
      outline: [
        { x: 0, y: 0 },
        { x: 20 * FT, y: 0 },
        { x: 20 * FT, y: 20 * FT },
        { x: 0, y: 20 * FT },
      ],
      form: "flat",
      heightMm: 9 * FT,
      values: { [ENERGY_REMODEL_PARAM.occupancyScope]: "irc_dwelling", "architecture.r_value": 10.6 },
    };
    const bsmtWall = wall("w_bsmt", 0, 0, 20 * FT, 0, {
      values: { [ENERGY_REMODEL_PARAM.wallThermalType]: "basement", "architecture.thermal_transmittance": 0.31 }, // ~0.0546 > 0.050 basementMaxU
    });
    const massWall = wall("w_mass", 0, 20 * FT, 20 * FT, 20 * FT, {
      values: {
        "architecture.is_external": true,
        [ENERGY_REMODEL_PARAM.wallThermalType]: "mass",
        "architecture.thermal_transmittance": 0.44, // ~0.0775 <= 0.082 massWallMaxU
      },
    });
    const crawlWall = wall("w_crawl", 20 * FT, 0, 20 * FT, 20 * FT, {
      values: { [ENERGY_REMODEL_PARAM.wallThermalType]: "crawlspace", "architecture.thermal_transmittance": 0.28 }, // ~0.0493 <= 0.055 crawlspaceWallMaxU
    });
    const wallAndCeilingModel = modelOf([LV1, nativeCeiling, bsmtWall, massWall, crawlWall]);
    const extractedCats = withPackSet(packSet, () => extractModelEnergyUaInput(wallAndCeilingModel));
    expect(extractedCats.components?.map((c) => c.category).sort()).toEqual([
      "basement_wall",
      "ceiling",
      "crawlspace_wall",
      "mass_wall",
    ]);
    const unrecordedCatLint = withPackSet(packSet, () => runPackLint(wallAndCeilingModel, packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(named(unrecordedCatLint)).toEqual(["w_bsmt"]);

    // Slab insulation depth shallower than 2 ft (unheated) without slab_f_factor is flagged and refused.
    const shallowSlab = slab("sl_shallow", 0, 0, 20, 20, {
      values: {
        [ENERGY_REMODEL_PARAM.slabEdgeRValue]: 10,
        [ENERGY_REMODEL_PARAM.slabInsulationDepthFt]: 1,
      },
    });
    expect(() => withPackSet(packSet, () => extractModelEnergyUaInput(modelOf([LV1, shallowSlab])))).toThrow(/sl_shallow/);
    const shallowLint = withPackSet(packSet, () => runPackLint(modelOf([LV1, shallowSlab]), packSet)).filter(
      (f) => f.rule === ENERGY_REMODEL_LINT.envelopeThermalCheck,
    );
    expect(shallowLint[0]?.message).toContain("insulation depth 1 ft is below screening target 2 ft");

    // 3 & 4. Slab F-factor precedence even when assembly r_value is present + slab-only extractModelEnergyUaInput.
    const slabWithBoth = slab("sl_both", 0, 0, 20, 20, {
      values: {
        "architecture.r_value": 1.5,
        [ENERGY_REMODEL_PARAM.slabFFactor]: 0.52, // <= 0.73 unheated slabFFactor
      },
    });
    const slabOnlyModel = modelOf([LV1, slabWithBoth]);
    const slabOnlyInput = withPackSet(packSet, () => extractModelEnergyUaInput(slabOnlyModel));
    expect(slabOnlyInput.components).toEqual([]);
    expect(slabOnlyInput.slabs).toHaveLength(1);
    expect(slabOnlyInput.slabs[0]?.f_factor).toBeCloseTo(0.52, 4);
    const slabOnlyDet = withPackSet(packSet, () => energyUaDeterminationInputs(slabOnlyModel));
    expect(slabOnlyDet.some((i) => i.key === ENERGY_UA_FINGERPRINT_KEY)).toBe(true);

    // 5. Climate-zone determination superseding invalidates fingerprint even if rooms carry multiple zones,
    // and conflicting zones refuse UA suppression.
    const rmA = room("rm_a", "Zone A", 0, 0, 10, 10, { values: { [ENERGY_REMODEL_PARAM.climateZone]: "4C" } });
    const rmB = room("rm_b", "Zone B", 10, 0, 20, 10, { values: { [ENERGY_REMODEL_PARAM.climateZone]: "6B" } });
    const czDet4 = determination("det_cz_1", ENERGY_REMODEL_PARAM.climateZone, "4C");
    const czDet6 = determination("det_cz_1", ENERGY_REMODEL_PARAM.climateZone, "6B");
    const fpDet4 = withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(modelOf([...Object.values(base.elements), rmA, rmB, czDet4])));
    const fpDet6 = withPackSet(packSet, () => computeEnergyEnvelopeFingerprint(modelOf([...Object.values(base.elements), rmA, rmB, czDet6])));
    expect(fpDet4).not.toBe(fpDet6);
    expect(() =>
      withPackSet(packSet, () => extractModelEnergyUaInput(modelOf([...Object.values(base.elements), rmA, rmB, czDet4]))),
    ).toThrow(/conflicting climate zones/);

    // 6. Amending window_u_cap under the SAME provision ID and version still changes the resolved parameter hash & fingerprint.
    const capAmendA: ProvisionSetInput = {
      schema: 1,
      id: "orsc_same_ver",
      version: "1",
      base: ENERGY_SCREENING_PROVISION_SET_ID,
      label: "ORSC Cap A",
      instrument: "ORSC",
      edition: "2023",
      jurisdiction: "US-OR",
      changes: [{ change: "parameter", name: "window_u_cap", value: 0.45, unit: "Btu/h.ft2.degF", reason: "Cap 0.45" }],
    };
    const capAmendB: ProvisionSetInput = {
      ...capAmendA,
      changes: [{ change: "parameter", name: "window_u_cap", value: 0.38, unit: "Btu/h.ft2.degF", reason: "Cap 0.38" }],
    };
    const orBaseModel = modelOf([...Object.values(base.elements), OREGON]);
    const fpCapA = withPackSet(withEnergySets(capAmendA), () => computeEnergyEnvelopeFingerprint(orBaseModel));
    const fpCapB = withPackSet(withEnergySets(capAmendB), () => computeEnergyEnvelopeFingerprint(orBaseModel));
    expect(fpCapA).not.toBe(fpCapB);

    // 7. ENERGY_UA_AUDIT_READ refuses partial slices and bad input, and reports valid/stale lifecycle on complete models.
    const auditRead = packSet.items(PACK_READ_POINT).find((r) => r.id === ENERGY_UA_AUDIT_READ_ID);
    expect(auditRead).toBeDefined();
    expect(auditRead?.run(baseWithUa, { unexpected: true })).toMatchObject({
      refused: expect.stringContaining("unexpected"),
    });
    expect(auditRead?.run(baseWithUa, {}, { complete: false, holdsAll: () => false })).toMatchObject({
      refused: expect.stringContaining("Set reads: { all: true }"),
    });
    expect(withPackSet(packSet, () => auditRead?.run(baseWithUa, {}))).toMatchObject({
      format: "residential.energy-ua-audit/v1",
      uaPassed: true,
      hasInvalidPassRecord: false,
      complete: true,
      envelopePassesUa: true,
    });
  });
});
