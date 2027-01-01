/** @jest-environment node */
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack/runtime";
import {
  CALC_POINT,
  installedFirstPartyPacks,
  LINT_RULE_POINT,
  PACK_READ_POINT,
  PackSet,
  PARAMETER_SET_POINT,
  PROVISION_SET_POINT,
  withPackSet,
  runPackCalc,
  runPackConformance,
} from "@permitzip/bim-pack";
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  type BimElement,
  type Component,
  type Level,
  type ModelState,
  type Opening,
  type Room,
  type Slab,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import {
  addOnPack,
  computeMasterTakeoff,
  computeModelInteriorTakeoff,
  computeRemodelScope,
  computeDeckTakeoff,
  ARCH_ROOF_KIND,
  ARCH_STAIR_KIND,
  DECK_PARAM,
  ENERGY_REMODEL_PARAM,
  INTERIOR_PARAM,
  MASTER_TAKEOFF_READ_ID,
  MODELING_SCOPE_ADVISOR_CALC_ID,
  PROJECT_STARTERS_READ_ID,
  PROJECT_TYPES,
  RESIDENTIAL_PACK,
  RESIDENTIAL_PARAM,
  ROOF_FOUNDATION_PARAM,
  type MasterTakeoffResult,
  PROJECT_STARTERS,
  type ProjectStarter,
} from "../src";
import { IRC_2021_PARAMETERS } from "../src/provisions/irc-2021";
import pkg from "../package.json";

const FT = 304.8;
const IN = 25.4;

const EMPTY_MODEL: ModelState = {
  modelId: "empty-starters",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function rect(x0Ft: number, y0Ft: number, x1Ft: number, y1Ft: number): readonly Vec2[] {
  return [
    { x: x0Ft * FT, y: y0Ft * FT },
    { x: x1Ft * FT, y: y0Ft * FT },
    { x: x1Ft * FT, y: y1Ft * FT },
    { x: x0Ft * FT, y: y1Ft * FT },
  ];
}

function modelOf(list: readonly BimElement[]): ModelState {
  const elements: Record<string, BimElement> = {};
  for (const el of list) elements[el.id] = el;
  return {
    modelId: "res-master-takeoff-e2e",
    revision: asRevision(1),
    elements,
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function makeWall(
  id: string,
  x0Ft: number,
  y0Ft: number,
  x1Ft: number,
  y1Ft: number,
  level: Level,
  opts: {
    readonly heightFt?: number;
    readonly thicknessIn?: number;
    readonly phaseCreated?: string;
    readonly phaseDemolished?: string;
    readonly values?: Readonly<Record<string, string | number | boolean>>;
  } = {},
): Wall {
  return {
    id: asElementId(id),
    kind: "wall",
    classId: "arch.wall",
    version: 1,
    authoredRev: {},
    start: { x: x0Ft * FT, y: y0Ft * FT },
    end: { x: x1Ft * FT, y: y1Ft * FT },
    thickness: (opts.thicknessIn ?? 6) * IN,
    height: (opts.heightFt ?? 9) * FT,
    wallType: "Exterior 2x6",
    placement: {
      kind: "line",
      levelId: level.id,
      start: { x: x0Ft * FT, y: y0Ft * FT },
      end: { x: x1Ft * FT, y: y1Ft * FT },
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

function makeOpening(
  id: string,
  host: Wall,
  openingType: "window" | "door",
  offsetFt: number,
  widthIn: number,
  heightIn: number,
  sillIn: number,
  opts: {
    readonly phaseCreated?: string;
    readonly phaseDemolished?: string;
    readonly values?: Readonly<Record<string, string | number | boolean>>;
  } = {},
): Opening {
  const dx = host.end.x - host.start.x;
  const dy = host.end.y - host.start.y;
  const len = Math.hypot(dx, dy) || 1;
  return {
    id: asElementId(id),
    kind: "opening",
    classId: openingType === "door" ? "arch.door" : "arch.window",
    version: 1,
    authoredRev: {},
    openingType,
    mark: id,
    hostId: host.id,
    offset: offsetFt * FT,
    width: widthIn * IN,
    height: heightIn * IN,
    position: {
      x: host.start.x + (dx / len) * offsetFt * FT,
      y: host.start.y + (dy / len) * offsetFt * FT,
    },
    ...(opts.phaseCreated ? { phaseCreated: opts.phaseCreated } : {}),
    ...(opts.phaseDemolished ? { phaseDemolished: opts.phaseDemolished } : {}),
    values: { "opening.sill_mm": sillIn * IN, ...(opts.values ?? {}) },
  };
}

function makeSlab(
  id: string,
  level: Level,
  outlineFt: readonly [number, number, number, number],
  thicknessIn: number,
  values: Readonly<Record<string, string | number | boolean>>,
  opts: { readonly phaseCreated?: string; readonly phaseDemolished?: string } = {},
): Slab {
  const outline = rect(outlineFt[0], outlineFt[1], outlineFt[2], outlineFt[3]);
  return {
    id: asElementId(id),
    kind: "slab",
    classId: "arch.slab",
    version: 1,
    authoredRev: {},
    outline,
    thickness: thicknessIn * IN,
    placement: { kind: "area", levelId: level.id, outline, offsetMm: 0, vertical: "bottom" },
    ...(opts.phaseCreated ? { phaseCreated: opts.phaseCreated } : {}),
    ...(opts.phaseDemolished ? { phaseDemolished: opts.phaseDemolished } : {}),
    values,
  };
}

function makeRoom(
  id: string,
  name: string,
  level: Level,
  boxFt: readonly [number, number, number, number],
  values: Readonly<Record<string, string | number | boolean>>,
): Room {
  const outline = rect(boxFt[0], boxFt[1], boxFt[2], boxFt[3]);
  return {
    id: asElementId(id),
    kind: "room",
    classId: "arch.room",
    version: 1,
    authoredRev: {},
    name,
    number: id,
    outline,
    areaSqM: ((boxFt[2] - boxFt[0]) * (boxFt[3] - boxFt[1]) * FT * FT) / 1e6,
    placement: { kind: "area", levelId: level.id, outline, offsetMm: 0, vertical: "bottom" },
    values,
  };
}

function makeComponent(
  id: string,
  level: Level,
  xFt: number,
  yFt: number,
  wFt: number,
  dFt: number,
  hFt: number,
  values: Readonly<Record<string, string | number | boolean>>,
): Component {
  return {
    id: asElementId(id),
    kind: "component",
    classId: "arch.component",
    version: 1,
    authoredRev: {},
    category: "casework",
    typeName: id,
    position: { x: xFt * FT, y: yFt * FT },
    size: { x: wFt * FT, y: dFt * FT },
    height: hFt * FT,
    rotationDeg: 0,
    placement: { kind: "point", levelId: level.id, position: { x: xFt * FT, y: yFt * FT }, offsetMm: 0, rotationDeg: 0 },
    values,
  };
}

describe("bim-pack-residential Slice 6 (integrated pack, starters, scope advisor & master takeoff)", () => {
  const packSet = PackSet.create([...installedFirstPartyPacks(), RESIDENTIAL_PACK]);

  it("passes runPackConformance on the full integrated RESIDENTIAL_PACK with zero ID collisions", () => {
    const conformance = runPackConformance(RESIDENTIAL_PACK);
    expect(conformance.problems).toEqual([]);
    expect(conformance.ok).toBe(true);
    expect(addOnPack).toBe(RESIDENTIAL_PACK);
    expect(pkg.version).toBe(RESIDENTIAL_PACK.manifest.version);

    const paramSets = packSet.items(PARAMETER_SET_POINT).filter((p) => p.id.startsWith("residential."));
    const provisions = packSet
      .items(PROVISION_SET_POINT)
      .filter((p) => p.vocabulary.startsWith("residential."));
    const reads = packSet.items(PACK_READ_POINT).filter((r) => r.id.startsWith("residential."));
    const calcs = packSet.items(CALC_POINT).filter((c) => c.info.id.startsWith("residential."));
    const rules = packSet.items(LINT_RULE_POINT).filter((r) => r.id.startsWith("residential."));

    const uniqueIds = (ids: readonly string[]) => new Set(ids).size === ids.length;
    expect(uniqueIds(paramSets.map((p) => p.id))).toBe(true);
    expect(uniqueIds(provisions.map((p) => p.set.id))).toBe(true);
    expect(uniqueIds(reads.map((r) => r.id))).toBe(true);
    expect(uniqueIds(calcs.map((c) => c.info.id))).toBe(true);
    expect(uniqueIds(rules.map((r) => r.id))).toBe(true);

    expect(paramSets).toHaveLength(10);
    expect(provisions).toHaveLength(2);
    expect(reads).toHaveLength(9);
    expect(calcs).toHaveLength(7);
    expect(rules).toHaveLength(18);

    // Every parameter key contributed across all 10 parameter sets is unique.
    const allParamKeys = paramSets.flatMap((ps) => ps.parameters.map((p) => p.key));
    expect(uniqueIds(allParamKeys)).toBe(true);
  });

  it("returns traced rule-table starters for all 11 residential project types", () => {
    const read = packSet.items(PACK_READ_POINT).find((r) => r.id === PROJECT_STARTERS_READ_ID);
    expect(read).toBeDefined();

    const bad = read?.run(EMPTY_MODEL, { project_type: "skyscraper" });
    expect(bad).toMatchObject({ refused: expect.stringContaining("project_type") });

    const all = read?.run(EMPTY_MODEL, undefined) as {
      format: string;
      starters: readonly ProjectStarter[];
    };
    expect(all.format).toBe("residential.project-starters/v1");
    expect(all.starters.map((s) => s.projectType).sort()).toEqual([...PROJECT_TYPES].sort());
    expect(all.starters).toHaveLength(11);

    for (const starter of all.starters) {
      expect(starter.activeSlices.length).toBeGreaterThan(0);
      expect(starter.recommendedSheets.length).toBeGreaterThan(0);
      expect(starter.rules.length).toBeGreaterThan(0);
      for (const rule of starter.rules) {
        expect(["length", "number", "text"]).toContain(rule.kind);
        expect(["firm", "code", "rule_of_thumb"]).toContain(rule.source);
        if (rule.source === "code") {
          expect(rule.cite).toBeTruthy();
        }
      }
    }

    const deck = read?.run(EMPTY_MODEL, { project_type: "deck_porch" }) as { starter: ProjectStarter };
    expect(deck.starter.activeSlices).toContain("decks");
    const garage = read?.run(EMPTY_MODEL, { project_type: "garage_shop" }) as { starter: ProjectStarter };
    expect(garage.starter.rules.some((r) => r.id.includes("portal_bracing"))).toBe(true);
    const addition = read?.run(EMPTY_MODEL, { project_type: "addition" }) as { starter: ProjectStarter };
    expect(addition.starter.activeSlices).toEqual(expect.arrayContaining(["phase-existing", "energy-remodel"]));
  });

  it("advises schedule_and_checklist_only, targeted_bim_model, and full_bim_model accurately", () => {
    const advise = (inputs: Record<string, unknown>) =>
      runPackCalc(packSet, { calc: MODELING_SCOPE_ADVISOR_CALC_ID, inputs });

    const swap12Windows = advise({
      project_type: "window_door_remodel",
      changes_rough_openings: false,
      moves_walls_or_rooflines: false,
      needs_permit_drawings: false,
      needs_client_3d_options: false,
    });
    expect(swap12Windows.ok).toBe(true);
    if (swap12Windows.ok) {
      expect(swap12Windows.run.detail).toMatchObject({
        recommendation: "schedule_and_checklist_only",
        schedule_checks: expect.arrayContaining([
          "residential.egress_window",
          "residential.safety_glazing",
        ]),
      });
    }

    const shingleSwap = advise({
      project_type: "exterior_envelope",
      changes_rough_openings: false,
      moves_walls_or_rooflines: false,
      needs_permit_drawings: false,
      needs_client_3d_options: false,
    });
    expect(shingleSwap.ok).toBe(true);
    if (shingleSwap.ok) {
      expect(shingleSwap.run.detail).toMatchObject({ recommendation: "schedule_and_checklist_only" });
    }

    const sliderCutIn = advise({
      project_type: "window_door_remodel",
      changes_rough_openings: true,
      moves_walls_or_rooflines: false,
      needs_permit_drawings: true,
      needs_client_3d_options: false,
    });
    expect(sliderCutIn.ok).toBe(true);
    if (sliderCutIn.ok) {
      expect(sliderCutIn.run.detail).toMatchObject({ recommendation: "targeted_bim_model" });
    }

    const kitchenMoveWall = advise({
      project_type: "kitchen_remodel",
      changes_rough_openings: false,
      moves_walls_or_rooflines: true,
    });
    expect(kitchenMoveWall.ok).toBe(true);
    if (kitchenMoveWall.ok) {
      expect(kitchenMoveWall.run.detail).toMatchObject({ recommendation: "targeted_bim_model" });
    }

    for (const projectType of [
      "house",
      "adu",
      "garage_shop",
      "addition",
      "whole_house_remodel",
      "garage_conversion",
      "deck_porch",
    ]) {
      const full = advise({ project_type: projectType });
      expect(full.ok).toBe(true);
      if (full.ok) {
        expect(full.run.detail).toMatchObject({ recommendation: "full_bim_model" });
      }
    }
  });

  it("produces one deterministic, zero-overlap master takeoff manifest across all 5 active slices", () => {
    const lv1: Level = { id: asElementId("lv1"), kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 };
    const lvRoof: Level = { id: asElementId("lv_roof"), kind: "level", version: 1, authoredRev: {}, name: "Roof", elevationMm: 9 * FT };

    // Existing pre-1978 wall + demolished partition + demolished opening.
    const wExisting = makeWall("w_exist_north", 0, 16, 20, 16, lv1, {
      phaseCreated: "phase-existing",
      values: {
        "architecture.is_external": true,
        "architecture.load_bearing": true,
        [ENERGY_REMODEL_PARAM.existingYearBuilt]: 1968,
        [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
      },
    });
    const wDemo = makeWall("w_demo_part", 8, 0, 8, 12, lv1, {
      phaseCreated: "phase-existing",
      phaseDemolished: "phase-new",
      thicknessIn: 5,
    });
    const dDemo = makeOpening("d_demo", wExisting, "window", 5, 36, 48, 36, {
      phaseCreated: "phase-existing",
      phaseDemolished: "phase-new",
    });
    // Later-phase slider cut-in on existing load-bearing wall.
    const dCutIn = makeOpening("d_cutin_slider", wExisting, "door", 14, 72, 80, 0, {
      phaseCreated: "phase-new",
      values: {
        [ENERGY_REMODEL_PARAM.shoringAndHeaderPlanned]: true,
        [RESIDENTIAL_PARAM.headFlashingSpecified]: true,
      },
    });

    // New clad exterior walls with lap siding, WRB, corners, window & door + foundation hardware.
    const cladVals = {
      "architecture.is_external": true,
      [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding",
      [RESIDENTIAL_PARAM.claddingExposureMm]: 7 * IN,
      [RESIDENTIAL_PARAM.claddingStockLengthMm]: 12 * FT,
      [RESIDENTIAL_PARAM.claddingWastePct]: 10,
      [RESIDENTIAL_PARAM.wrbRollWidthMm]: 9 * FT,
      [RESIDENTIAL_PARAM.wrbRollLengthMm]: 100 * FT,
      [RESIDENTIAL_PARAM.casingStockLengthMm]: 12 * FT,
      [RESIDENTIAL_PARAM.cornerBoardWidthMm]: 3.5 * IN,
      [RESIDENTIAL_PARAM.cornerBoardStockLengthMm]: 10 * FT,
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
    };
    const wSouth = makeWall("w_new_south", 0, 0, 20, 0, lv1, { phaseCreated: "phase-new", values: cladVals });
    const wEast = makeWall("w_new_east", 20, 0, 20, 16, lv1, { phaseCreated: "phase-new", values: cladVals });
    const wWest = makeWall("w_new_west", 0, 0, 0, 16, lv1, { phaseCreated: "phase-new", values: cladVals });
    const winSouth = makeOpening("win_s1", wSouth, "window", 7, 36, 48, 36, {
      phaseCreated: "phase-new",
      values: { [RESIDENTIAL_PARAM.headFlashingSpecified]: true },
    });
    const doorSouth = makeOpening("door_s1", wSouth, "door", 14, 36, 80, 0, {
      phaseCreated: "phase-new",
      values: { [RESIDENTIAL_PARAM.headFlashingSpecified]: true },
    });

    // Gable roof contributing fascia/frieze/soffit (envelope) AND shingles/underlayment/drip edge (roofing-foundation).
    const roof: BimElement = {
      id: asElementId("roof_main"),
      kind: ARCH_ROOF_KIND,
      classId: "arch.roof",
      version: 1,
      authoredRev: {},
      levelId: lvRoof.id,
      outline: rect(0, 0, 20, 16),
      thicknessMm: 250,
      baseOffsetMm: 0,
      form: "gable",
      slope: { directionDeg: 0, rise: 6 },
      placement: { kind: "area", levelId: lvRoof.id, outline: rect(0, 0, 20, 16), offsetMm: 0, vertical: "bottom" },
      phaseCreated: "phase-new",
      values: {
        [RESIDENTIAL_PARAM.soffitDepthMm]: 18 * IN,
        [RESIDENTIAL_PARAM.fasciaHeightMm]: 7.25 * IN,
        [RESIDENTIAL_PARAM.friezeHeightMm]: 5.5 * IN,
        [ROOF_FOUNDATION_PARAM.roofingKind]: "architectural_shingle",
        [ROOF_FOUNDATION_PARAM.roofingWastePct]: 10,
      },
    } as BimElement;

    // Crawlspace slab + real flatwork patio slab + wood deck slab (deliberately also given flatwork tag to prove guard!).
    const crawlSlab = makeSlab("slab_crawl", lv1, [0, 0, 20, 16], 4, {
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
    });
    const patioFlatwork = makeSlab("slab_patio", lv1, [20, 0, 30, 10], 4, {
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "flatwork",
    });
    const deckSlab = makeSlab("slab_deck", lv1, [0, -10, 16, 0], 6, {
      [DECK_PARAM.isWoodDeck]: true,
      [DECK_PARAM.deckAttachment]: "ledger",
      [DECK_PARAM.deckHeightAboveGradeMm]: 36 * IN,
      [DECK_PARAM.deckingMaterial]: "wood",
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "flatwork", // MUST be ignored by roofing-foundation!
    });
    const deckStair: BimElement = {
      id: asElementId("stair_deck"),
      kind: ARCH_STAIR_KIND,
      classId: "arch.stair",
      version: 1,
      authoredRev: {},
      levelId: lv1.id,
      arrivalSlabId: deckSlab.id,
      start: { x: 8 * FT, y: -10 * FT },
      end: { x: 8 * FT, y: -15 * FT },
      widthMm: 42 * IN,
      values: {
        [DECK_PARAM.isWoodDeck]: true,
        [DECK_PARAM.deckHeightAboveGradeMm]: 36 * IN,
      },
    } as BimElement;

    // Interior rooms: kitchen/living (LVP + vaulted T&G) + bath (tub wet-wall backer).
    const rmLiving = makeRoom("rm_living", "Living & Kitchen", lv1, [0, 0, 14, 16], {
      [INTERIOR_PARAM.flooringKind]: "lvp",
      [INTERIOR_PARAM.flooringCartonAreaFt2]: 20,
      [INTERIOR_PARAM.flooringWastePct]: 10,
      [INTERIOR_PARAM.ceilingFinish]: "tongue_and_groove",
      [INTERIOR_PARAM.ceilingSlopeFactor]: 1.12,
    });
    const rmBath = makeRoom("rm_bath", "Bath", lv1, [14, 0, 20, 16], {
      [INTERIOR_PARAM.flooringKind]: "tile",
      [INTERIOR_PARAM.ceilingFinish]: "drywall",
    });
    const baseCab = makeComponent("cab_base_1", lv1, 4, 1, 6, 2, 3, {
      [INTERIOR_PARAM.cabinetKind]: "base",
      [INTERIOR_PARAM.doorCount]: 4,
      [INTERIOR_PARAM.drawerCount]: 2,
    });
    const tub = makeComponent("fix_tub_1", lv1, 17, 1.5, 5, 2.5, 2, {
      [INTERIOR_PARAM.fixtureKind]: "tub",
    });

    const model = modelOf([
      lv1,
      lvRoof,
      wExisting,
      wDemo,
      dDemo,
      dCutIn,
      wSouth,
      wEast,
      wWest,
      winSouth,
      doorSouth,
      roof,
      crawlSlab,
      patioFlatwork,
      deckSlab,
      deckStair,
      rmLiving,
      rmBath,
      baseCab,
      tub,
    ]);

    const read = packSet.items(PACK_READ_POINT).find((r) => r.id === MASTER_TAKEOFF_READ_ID);
    expect(read).toBeDefined();

    const bad = read?.run(model, { unknown_option: true }, WHOLE_MODEL_READ_SCOPE);
    expect(bad).toMatchObject({ refused: expect.stringContaining("unknown_option") });

    const r1 = read?.run(model, undefined, WHOLE_MODEL_READ_SCOPE) as MasterTakeoffResult;
    const r2 = read?.run(model, undefined, WHOLE_MODEL_READ_SCOPE) as MasterTakeoffResult;
    expect(r1).toEqual(r2);
    expect(r1.format).toBe("residential.master-takeoff/v1");

    // Unique assemblyKeys and positive quantities.
    const keys = r1.rows.map((r) => r.assemblyKey);
    expect(new Set(keys).size).toBe(keys.length);
    for (const row of r1.rows) {
      expect(row.netQty > 0 || row.orderQty > 0).toBe(true);
    }

    // Deterministic sort order: demo < tie_in < new, then trade, then assemblyKey.
    const scopeRank = { demo: 0, tie_in: 1, new: 2 } as const;
    for (let i = 1; i < r1.rows.length; i++) {
      const prev = r1.rows[i - 1]!;
      const curr = r1.rows[i]!;
      const cmp =
        scopeRank[prev.scopeKind] - scopeRank[curr.scopeKind] ||
        prev.trade.localeCompare(curr.trade) ||
        prev.assemblyKey.localeCompare(curr.assemblyKey);
      expect(cmp).toBeLessThanOrEqual(0);
    }

    const byKey = new Map(r1.rows.map((r) => [r.assemblyKey, r]));

    // Envelope
    expect(byKey.get("envelope:lap_siding")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("envelope:flashing_tape")?.netQty).toBeGreaterThan(0);
    expect(byKey.get("envelope:head_flashing")?.netQty).toBeGreaterThan(0);
    expect(byKey.get("envelope:roof_fascia")?.netQty).toBeGreaterThan(0);
    expect(byKey.get("envelope:roof_soffit")?.netQty).toBeGreaterThan(0);

    // Roofing & foundation
    expect(byKey.get("roofing:shingle_bundles")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("roofing:underlayment_rolls")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("roofing:drip_edge_sticks")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("foundation:vapor_barrier_rolls")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("foundation:crawlspace_vents")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("foundation:anchor_bolts")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("foundation:continuous_rebar_sticks")?.orderQty).toBeGreaterThan(0);

    // Zero overlap: wood deck slab MUST NOT appear in flatwork:concrete even though tagged flatwork!
    expect(byKey.get("flatwork:concrete")?.elementIds).toEqual(["slab_patio"]);
    expect(byKey.get("flatwork:concrete")?.elementIds).not.toContain("slab_deck");

    // Decks
    expect(byKey.get("decks:joists_and_rim_sticks")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("decks:decking_boards")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("decks:pier_footing_concrete")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("decks:pier_footing_bags_80lb")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("decks:stair_stringers")?.orderQty).toBeGreaterThan(0);

    // Interiors (net LVP deducted below gross 14*16 = 224 ft² because of 6*2 = 12 ft² base cabinet!)
    expect(byKey.get("interiors:flooring:lvp")?.netQty).toBeCloseTo(212, 1);
    expect(byKey.get("interiors:flooring_cartons:lvp")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("interiors:casework_lf:base")?.netQty).toBeCloseTo(6, 1);
    expect(byKey.get("interiors:cabinet_pulls_knobs")?.netQty).toBe(6);
    expect(byKey.get("interiors:drywall_sheets")?.orderQty).toBeGreaterThan(0);
    expect(byKey.get("interiors:ceiling_tongue_and_groove")?.netQty).toBeGreaterThan(0);
    expect(byKey.get("interiors:wet_wall_cement_backer")?.netQty).toBeGreaterThan(0);
    expect(byKey.get("interiors:paint_wall_finish")?.orderQty).toBeGreaterThan(0);

    // Demo & tie-ins + hazmat
    expect(byKey.get("demo:walls")?.scopeKind).toBe("demo");
    expect(byKey.get("demo:openings")?.scopeKind).toBe("demo");
    expect(byKey.get("demo:debris_haul")?.orderQty).toBeGreaterThan(byKey.get("demo:debris_haul")?.netQty ?? 0);
    expect(byKey.get("tie_in:cut_in_load_bearing")?.elementIds).toEqual(["d_cutin_slider", "w_exist_north"]);
    expect(byKey.get("tie_in:wall_abutments")?.netQty).toBeGreaterThan(0);
    expect(byKey.get("tie_in:roof_tie_ins")?.netQty).toBeGreaterThan(0);
    expect(r1.hazmatNotices.length).toBeGreaterThanOrEqual(2);
    expect(r1.notes.some((n) => n.includes("bim-pack-structural"))).toBe(true);
  });
});

describe("master order ownership", () => {
  const level: Level = { id: asElementId("level"), kind: "level", name: "Floor", elevationMm: 0, version: 1, authoredRev: {} };
  const set = PackSet.create([...installedFirstPartyPacks(), RESIDENTIAL_PACK]);
  const deck = makeSlab("deck", level, [0, 0, 16, 12], 4, {
    [DECK_PARAM.isWoodDeck]: true, [DECK_PARAM.ledgerFlashingSpecified]: true, [DECK_PARAM.deckingMaterial]: "composite", [DECK_PARAM.deckingPictureFrame]: true,
  });
  const orders = (model: ModelState) => withPackSet(set, () => computeMasterTakeoff(model).rows);

  it("leaves framing to Structural while retaining clips, boards and piers", () => {
    const framing = { ...makeComponent("frame", level, 0, 0, 1, 1, 1, {
      "struct.floor_framing_floor_id": deck.id, "struct.floor_joist_spacing_mm": 24 * IN,
    }), category: "floor_framing", classId: "struct.floor_framing" };
    const model = modelOf([level, deck, framing]);
    const result = computeDeckTakeoff(model.elements);
    expect(result.decks[0]).toMatchObject({ framingOwnedByStructural: true, joistSpacingMm: 609.6,
      joists: { stickCount: 0 }, rimAndLedger: { stickCount: 0 }, pictureFrameBlocking: null });
    expect(result.totals.orderJoistStickCount).toBe(0);
    const keys = orders(model).map((r) => r.assemblyKey);
    expect(keys).toEqual(expect.arrayContaining(["decks:decking_boards", "decks:hidden_clips", "decks:pier_footing_concrete"]));
    expect(keys).not.toContain("decks:joists_and_rim_sticks");
    expect(keys).toContain("decks:ledger_flashing");
    expect(keys).not.toContain("decks:beam_sticks");
    expect(keys).not.toContain("decks:posts");
    const removed = modelOf([level, deck, { ...framing, phaseDemolished: "phase-new" }]);
    expect(orders(removed).some((r) => r.assemblyKey === "decks:joists_and_rim_sticks")).toBe(true);
  });

  it("keeps demolished work out of new orders and wood out of concrete volume", () => {
    const demo = { phaseCreated: "phase-existing", phaseDemolished: "phase-new" };
    const wall = makeWall("wall", 0, 0, 10, 0, level, { ...demo, values: {
      [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding", [RESIDENTIAL_PARAM.claddingExposureMm]: 150,
      [RESIDENTIAL_PARAM.claddingStockLengthMm]: 4000, [ROOF_FOUNDATION_PARAM.continuousRebarRuns]: 3,
    } });
    const room = makeRoom("room", "Bedroom", level, [0, 0, 10, 10], {});
    const wood = makeSlab("old", level, [0, 0, 10, 10], 4, { [DECK_PARAM.isWoodDeck]: true }, demo);
    const roof: BimElement = { ...demo, id: asElementId("roof"), kind: ARCH_ROOF_KIND, classId: "arch.roof",
      version: 1, authoredRev: {}, levelId: level.id, outline: rect(0, 0, 10, 10), form: "flat", thicknessMm: 150, baseOffsetMm: 0 };
    const model = modelOf([level, wood, wall, roof, { ...room, ...demo },
      makeOpening("win", wall, "window", 5, 36, 48, 36, demo),
      { ...makeComponent("cab", level, 4, 4, 2, 2, 3, { [INTERIOR_PARAM.cabinetKind]: "base" }), ...demo }]);
    expect(orders(model).filter((r) => r.scopeKind === "new")).toEqual([]);
    expect(withPackSet(set, () => computeRemodelScope(model)).demolition).toMatchObject({ slabCount: 1, slabConcreteCy: 0 });
  });

  it("keeps both carton sizes and exact decimal WRB widths in the manifest", () => {
    const room = (id: string, x: number, carton: number) => makeRoom(id, id, level, [x, 0, x + 10, 10], {
      [INTERIOR_PARAM.flooringKind]: "lvp", [INTERIOR_PARAM.flooringCartonAreaFt2]: carton,
    });
    const wall = (id: string, x: number, width: number) => makeWall(id, x, 0, x + 10, 0, level, { values: {
      [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding", [RESIDENTIAL_PARAM.claddingExposureMm]: 150,
      [RESIDENTIAL_PARAM.claddingStockLengthMm]: 4000, [RESIDENTIAL_PARAM.wrbRollWidthMm]: width,
      [RESIDENTIAL_PARAM.wrbRollLengthMm]: 30480,
    } });
    const model = modelOf([level, room("a", 0, 20), room("b", 12, 25), wall("wa", 0, 2743), wall("wb", 12, 2743.2)]);
    const rows = orders(model);
    expect(computeModelInteriorTakeoff(model.elements).totals.cartonCount).toBe(9);
    expect(rows.filter((r) => r.assemblyKey.startsWith("interiors:flooring_cartons:")).map((r) => r.orderQty)).toEqual([5, 4]);
    expect(rows.map((r) => r.assemblyKey)).toEqual(expect.arrayContaining(["envelope:wrb_rolls:2743x30480", "envelope:wrb_rolls:2743.2x30480"]));
    expect(new Set(rows.map((r) => r.assemblyKey)).size).toBe(rows.length);
  });
});

it("cites each starter egress limit at the section the provision set gives it", () => {
  const egress = PROJECT_STARTERS.flatMap((s) => s.rules).filter((r) => r.id.startsWith("egress_"));
  expect([...new Set(egress.map((r) => r.id))].sort()).toEqual(["egress_min_area", "egress_min_height", "egress_min_width"]);
  for (const rule of egress) {
    // A starter's id and unit together name its provision parameter.
    const limit = IRC_2021_PARAMETERS.find((p) => p.name === `${rule.id}_${rule.unit}`);
    expect([rule.id, rule.cite, rule.value]).toEqual([rule.id, `IRC 2021 ${limit?.section}`, limit?.value]);
  }
});
