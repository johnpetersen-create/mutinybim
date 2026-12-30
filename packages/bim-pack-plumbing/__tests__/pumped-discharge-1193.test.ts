/**
 * @jest-environment node
 *
 * #1193: fixtures and appliances with pumping-action discharge (clothes washer,
 * dishwasher, sump/ejector/condensate pump, or lifted `flow.pumped` runs) must
 * not discharge into a short-pattern double sanitary tee (IPC 706.3).
 */
import {
  BUILTIN_LIBRARY_VERSION,
  commandSchema,
  executeCommand,
  readSetStillValid,
  validateModel,
  withUpgradePolicy,
  type Command,
  type PartInstance,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { installFirstPartyPacks } from "@permitzip/bim-kernel/packs";
import { PackSet, runPackLint } from "@permitzip/bim-pack";
import {
  DEFAULT_PLUMBING_CODE_RULES,
  PLUMBING_GAS_PACK,
  PUMPED_DISCHARGE_PARAM,
  analyzeVentLayout,
  checkVentLayout,
  isPumpedDischargePart,
  plumbingSettingsEntrySchema,
  plumbingStarterTypes,
  resolvePlumbingCodeRulesFromEntry,
} from "../src";
import { fixtureProducts } from "../src/library/fixture-products";
import { FT, IN, PVC, SAN, VENT, VentBuilding, fixtureType } from "./issue-1128-fixtures";

const LAV = fixtureType("Lavatory", { dfu: 1, wasteIn: 1.25 });
const SINK = fixtureType("Utility Sink", { dfu: 2, wasteIn: 1.5 });
const WASHER: PartTypeDefinition = {
  ...fixtureType("Clothes Washer", { dfu: 2, wasteIn: 2 }),
  typeParams: [
    ...fixtureType("Clothes Washer", { dfu: 2, wasteIn: 2 }).typeParams,
    { name: "pumped_discharge", label: "Pumped discharge", kind: "boolean" },
  ],
  typeValues: {
    ...fixtureType("Clothes Washer", { dfu: 2, wasteIn: 2 }).typeValues,
    pumped_discharge: true,
  },
};
const ARM_Z = -1 * FT;

function stack(b: VentBuilding, sizeIn: number, vented = true): void {
  b.ok({
    type: "route_run",
    idPrefix: "stack",
    levelId: "lvl-1",
    domain: "pipe",
    size: PVC(sizeIn),
    system: SAN,
    elevationMm: -4 * FT,
    points: [
      { x: 0, y: 0, elevationMm: -4 * FT },
      { x: 0, y: 0, elevationMm: 2 * FT },
    ],
  });
  if (vented) {
    b.ok({
      type: "route_run",
      idPrefix: "vtr",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(sizeIn),
      system: VENT,
      elevationMm: 2 * FT,
      points: [
        { x: 0, y: 0, elevationMm: 2 * FT },
        { x: 0, y: 0, elevationMm: 9 * FT },
      ],
    });
  }
}

function branchToFixture(
  b: VentBuilding,
  id: string,
  typeId: string,
  type: PartTypeDefinition,
  armFt: number,
  sizeIn: number,
  connectorId = "waste",
  extra: Partial<Extract<Command, { type: "route_run" }>> = {},
  preRoute?: () => void,
): void {
  b.place(id, typeId, type, { x: armFt * FT, y: 0 }, 0);
  preRoute?.();
  b.ok({
    type: "route_run",
    idPrefix: `${id}-d`,
    levelId: "lvl-1",
    domain: "pipe",
    size: PVC(sizeIn),
    system: SAN,
    elevationMm: ARM_Z + Math.abs(armFt) * 0.25 * IN,
    from: { kind: "run_branch", segmentId: "stack-s1" },
    points: [
      { x: 0, y: 0 },
      { x: armFt * FT, y: 0 },
    ],
    to: { kind: "part", partId: id, connectorId },
    ...extra,
  } as Command);
}

describe("#1193 pumped discharge on double sanitary tees (IPC 706.3)", () => {
  beforeAll(() => installFirstPartyPacks([PLUMBING_GAS_PACK]));

  it("flags known pumped starters (dishwasher, Hobart AM16, sump, ejector, condensate pump) by default and leaves gravity fixtures false", () => {
    const starters = plumbingStarterTypes(BUILTIN_LIBRARY_VERSION);
    const products = fixtureProducts(starters);
    const byId = new Map([...starters, ...products].map((e) => [e.id, e]));
    const checkStarter = (id: string, expected: boolean, connectorId?: string) => {
      const entry = byId.get(id);
      if (!entry) throw new Error(`Missing starter ${id}`);
      const b = new VentBuilding();
      b.place("p1", entry.id, entry.definition, { x: 0, y: 0 }, 0);
      const part = b.head.elements["p1"] as PartInstance;
      expect(isPumpedDischargePart(b.head.elements, part, connectorId)).toBe(expected);
    };

    checkStarter("builtin:plumbing-dishwasher@1", true, "w");
    checkStarter("builtin:plumbing-sump-pump@1", true, "out");
    checkStarter("builtin:plumbing-sump-pump@1", false, "v");
    checkStarter("builtin:plumbing-sump-pump@1", false, "power");
    checkStarter("builtin:plumbing-dishwasher@1", false, "unknown");
    checkStarter("builtin:plumbing-sewage-ejector@1", true);
    // Gravity inlet into sewage ejector basin is an explicit "in" port, never a pumped discharge.
    checkStarter("builtin:plumbing-sewage-ejector@1", false, "in");
    checkStarter("builtin:plumbing-condensate-pump@1", true, "out");
    checkStarter("builtin:plumbing-condensate-pump@1", false, "in");
    checkStarter("builtin:plumbing-lavatory@1", false, "w");
    checkStarter("builtin:plumbing-sink-1@1", false, "w");
    checkStarter("builtin:plumbing-wc-flush-tank@1", false, "w");

    const hobart = products.find((e) => e.definition.typeName.includes("AM16") || e.definition.familyName.includes("Hobart"));
    expect(hobart).toBeDefined();
    if (hobart) checkStarter(hobart.id, true, "w");
  });

  it("picks dwv.double_fixture_fitting by default when either branch ends on a pumped fixture, regardless of routing order", () => {
    for (const pumpedFirst of [true, false]) {
      const b = new VentBuilding();
      stack(b, 2);
      if (pumpedFirst) {
        branchToFixture(b, "cw-1", "pt-cw", WASHER, 2, 2);
        branchToFixture(b, "lav-1", "pt-lav", LAV, -2, 1.25);
      } else {
        branchToFixture(b, "lav-1", "pt-lav", LAV, -2, 1.25);
        branchToFixture(b, "cw-1", "pt-cw", WASHER, 2, 2);
      }
      const firstId = pumpedFirst ? "cw-1-d-f2" : "lav-1-d-f2";
      const fitting = b.head.elements[firstId];
      expect(fitting?.kind === "run_fitting" && fitting.family).toBe("dwv.double_fixture_fitting");
      expect(checkVentLayout(b.head).filter((f) => f.rule === "common-vent")).toEqual([]);
      expect(validateModel(b.head)).toEqual([]);
    }
  });

  it("picks dwv.double_fixture_fitting by default for starter dishwasher and for any part marked via plumbing_gas.pumped_discharge", () => {
    const dwStarter = plumbingStarterTypes(BUILTIN_LIBRARY_VERSION).find((e) => e.id === "builtin:plumbing-dishwasher@1")!;
    const b1 = new VentBuilding();
    stack(b1, 2);
    branchToFixture(b1, "dw-1", dwStarter.id, dwStarter.definition, 2, 1.5, "w");
    branchToFixture(b1, "lav-1", "pt-lav", LAV, -2, 1.25, "waste");
    expect(b1.head.elements["dw-1-d-f2"]).toMatchObject({ family: "dwv.double_fixture_fitting" });

    // A generic sink marked pumped via the pack parameter plumbing_gas.pumped_discharge: true.
    const b2 = new VentBuilding();
    stack(b2, 2);
    branchToFixture(b2, "sk-1", "pt-sk", SINK, 2, 1.5, "waste", {}, () => {
      b2.ok({ type: "set_element_values", elementIds: ["sk-1"], values: { [PUMPED_DISCHARGE_PARAM]: true } });
    });
    branchToFixture(b2, "lav-1", "pt-lav", LAV, -2, 1.25, "waste");
    expect(b2.head.elements["sk-1-d-f2"]).toMatchObject({ family: "dwv.double_fixture_fitting" });

    // Explicitly overriding a pumped starter dishwasher to false restores default double sanitary tee.
    const b3 = new VentBuilding();
    stack(b3, 2);
    branchToFixture(b3, "dw-1", dwStarter.id, dwStarter.definition, 2, 1.5, "w", {}, () => {
      b3.ok({ type: "set_element_values", elementIds: ["dw-1"], values: { [PUMPED_DISCHARGE_PARAM]: false } });
    });
    branchToFixture(b3, "lav-1", "pt-lav", LAV, -2, 1.25, "waste");
    expect(b3.head.elements["dw-1-d-f2"]).toMatchObject({ family: "dwv.double_sanitary_tee" });
    expect(checkVentLayout(b3.head).filter((f) => f.rule === "common-vent")).toEqual([]);
  });

  it("reuses lifted flow.pumped runs in both doubleFor and analyzeVentLayout, even without a fixture part at the end", () => {
    // 1. Default routing picks double fixture fitting when either branch is pumped: true.
    const auto = new VentBuilding();
    stack(auto, 2);
    auto.ok({
      type: "route_run",
      idPrefix: "force-e",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      system: SAN,
      pumped: true,
      elevationMm: ARM_Z,
      from: { kind: "run_branch", segmentId: "stack-s1" },
      points: [{ x: 0, y: 0 }, { x: 2 * FT, y: 0 }],
      capEnd: true,
    } as Command);
    auto.ok({
      type: "route_run",
      idPrefix: "grav-w",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(1.5),
      system: SAN,
      elevationMm: ARM_Z + 0.5 * IN,
      slopeInPerFt: 0.25,
      from: { kind: "run_branch", segmentId: "stack-s1" },
      points: [{ x: 0, y: 0 }, { x: -2 * FT, y: 0 }],
      capEnd: true,
    } as Command);
    expect(auto.head.elements["force-e-f1"]).toMatchObject({ family: "dwv.double_fixture_fitting" });

    // 2. Forcing a short-pattern double sanitary tee on a lifted branch triggers the IPC 706.3 finding.
    const forced = new VentBuilding();
    stack(forced, 2);
    forced.ok({
      type: "route_run",
      idPrefix: "force-e",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      system: SAN,
      pumped: true,
      elevationMm: ARM_Z,
      from: { kind: "run_branch", segmentId: "stack-s1" },
      points: [{ x: 0, y: 0 }, { x: 2 * FT, y: 0 }],
      capEnd: true,
    } as Command);
    forced.ok({
      type: "route_run",
      idPrefix: "grav-w",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(1.5),
      system: SAN,
      elevationMm: ARM_Z + 0.5 * IN,
      slopeInPerFt: 0.25,
      from: { kind: "run_branch", segmentId: "stack-s1" },
      points: [{ x: 0, y: 0 }, { x: -2 * FT, y: 0 }],
      capEnd: true,
      fittings: { drain_branch_hv: { family: "dwv.double_sanitary_tee" } },
    } as Command);
    const findings = checkVentLayout(forced.head).filter((f) => f.rule === "common-vent");
    expect(findings.map((f) => f.code)).toEqual(["double_sanitary_tee_pumped_discharge"]);
    expect(findings[0]?.message).toMatch(/\(IPC 706\.3\)$/);
    expect(findings[0]?.fixHint).toContain("double fixture fitting");
    expect(findings[0]?.fixHint).toContain("double wye");
    expect(findings[0]?.fixHint).toContain("separate connections");
  });

  it("reports a forced short-pattern double sanitary tee receiving a pumped fixture under common-vent (IPC 706.3), and respects doubleSanitaryTeeProhibitPumped: false", () => {
    const santee = { fittings: { drain_branch_hv: { family: "dwv.double_sanitary_tee" } } } as const;
    const b = new VentBuilding();
    stack(b, 2);
    branchToFixture(b, "cw-1", "pt-cw", WASHER, 2, 2);
    branchToFixture(b, "lav-1", "pt-lav", LAV, -2, 1.25, "waste", santee);

    const lint = runPackLint(b.head, PackSet.create([PLUMBING_GAS_PACK]));
    expect(lint.find((f) => f.rule === "common-vent")).toMatchObject({ subject: "double_sanitary_tee_pumped_discharge" });

    const found = analyzeVentLayout(b.head).findings.filter((f) => f.rule === "common-vent");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      rule: "common-vent",
      code: "double_sanitary_tee_pumped_discharge",
      severity: "error",
      anchorId: "cw-1-d-f2",
      cite: "IPC 2021 / IPC 706.3",
      fixHint: "use a double fixture fitting, a double wye, or separate connections",
    });
    expect(found[0]?.elementIds).toEqual(expect.arrayContaining(["cw-1-d-f2", "cw-1"]));
    expect(found[0]?.message).toMatch(/CW-1.*double sanitary tee.*\(IPC 706\.3\)$/);

    const local = analyzeVentLayout(b.head, { ...DEFAULT_PLUMBING_CODE_RULES, codeBasis: "UPC 2021" })
      .findings.find((f) => f.code === "double_sanitary_tee_pumped_discharge");
    expect(local?.cite).toBe("UPC 2021 / project double-fitting rule");
    expect(local?.message).not.toContain("IPC 706.3");

    // Turning off doubleSanitaryTeeProhibitPumped in plumbing_settings suppresses the finding.
    b.ok(
      commandSchema.parse({
        type: "save_catalog_entry",
        entry: {
          type: "plumbing_settings",
          name: "Project",
          sizingMode: "check",
          codeRules: { codeBasis: "Local Amendment", venting: { doubleSanitaryTeeProhibitPumped: false } },
        },
      }) as Command,
    );
    expect(checkVentLayout(b.head).filter((f) => f.rule === "common-vent")).toEqual([]);
  });

  it("allows pumped fixtures on a double wye with zero common-vent findings", () => {
    const b = new VentBuilding();
    b.ok({
      type: "route_run",
      idPrefix: "drain",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(4),
      system: SAN,
      elevationMm: -2 * FT,
      slopeInPerFt: 0.25,
      flow: "with_points",
      points: [
        { x: -2 * FT, y: 0 },
        { x: 10 * FT, y: 0 },
      ],
    });
    b.place("cw-1", "pt-cw", WASHER, { x: 1 * FT, y: 3 * FT }, 0);
    b.place("lav-1", "pt-lav", LAV, { x: 1 * FT, y: -3 * FT }, 0);
    b.ok({
      type: "route_run",
      idPrefix: "lat-n",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      system: SAN,
      from: { kind: "run_branch", segmentId: "drain-s1", angleDeg: 45 },
      points: [{ x: 4 * FT, y: 0 }, { x: 1 * FT, y: 3 * FT }],
      to: { kind: "part", partId: "cw-1", connectorId: "waste" },
    } as Command);
    b.ok({
      type: "route_run",
      idPrefix: "lat-s",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(1.5),
      system: SAN,
      from: { kind: "run_branch", segmentId: "drain-s1", angleDeg: 45 },
      points: [{ x: 4 * FT, y: 0 }, { x: 1 * FT, y: -3 * FT }],
      to: { kind: "part", partId: "lav-1", connectorId: "waste" },
    } as Command);
    expect(b.head.elements["lat-n-f2"]).toMatchObject({ family: "dwv.double_wye" });
    expect(checkVentLayout(b.head).filter((f) => f.rule === "common-vent")).toEqual([]);
  });

  it("tracks readSet dependencies for pumped double-fitting choice", () => {
    const b = new VentBuilding();
    stack(b, 2);
    branchToFixture(b, "cw-1", "pt-cw", WASHER, 2, 2);
    b.place("lav-1", "pt-lav", LAV, { x: -2 * FT, y: 0 }, 0);
    const join: Command = {
      type: "route_run",
      idPrefix: "lav-1-d",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(1.25),
      system: SAN,
      elevationMm: ARM_Z + 2 * 0.25 * IN,
      from: { kind: "run_branch", segmentId: "stack-s1" },
      points: [{ x: 0, y: 0 }, { x: -2 * FT, y: 0 }],
      to: { kind: "part", partId: "lav-1", connectorId: "waste" },
    };
    const before = b.head;
    const preview = withUpgradePolicy(() => true, () => executeCommand(before, join));
    if (!preview.ok) throw new Error(preview.error.message);
    expect(preview.model.elements["cw-1-d-f2"]).toMatchObject({ family: "dwv.double_fixture_fitting" });
    expect(readSetStillValid(before, preview.readSet)).toBe(true);
    for (const id of ["cw-1-d-f2", "cw-1-d-s1", "cw-1", "pt-cw", "lav-1", "pt-lav"]) {
      const el = before.elements[id];
      if (!el) throw new Error(`missing dependency ${id}`);
      const changed = { ...before, elements: { ...before.elements, [id]: { ...el, version: el.version + 1 } } };
      expect(readSetStillValid(changed, preview.readSet)).toBe(false);
    }
  });

  it("validates and resolves doubleSanitaryTeeProhibitPumped in plumbing_settings", () => {
    expect(DEFAULT_PLUMBING_CODE_RULES.venting.doubleSanitaryTeeProhibitPumped).toBe(true);
    const off = plumbingSettingsEntrySchema.parse({
      type: "plumbing_settings",
      name: "Project",
      sizingMode: "check",
      codeRules: { venting: { doubleSanitaryTeeProhibitPumped: false } },
    });
    expect(resolvePlumbingCodeRulesFromEntry(off).venting.doubleSanitaryTeeProhibitPumped).toBe(false);
    expect(resolvePlumbingCodeRulesFromEntry(null).venting.doubleSanitaryTeeProhibitPumped).toBe(true);
    expect(
      plumbingSettingsEntrySchema.safeParse({
        type: "plumbing_settings",
        name: "Project",
        sizingMode: "check",
        codeRules: { venting: { doubleSanitaryTeeProhibitPumped: "no" } },
      }).success,
    ).toBe(false);
  });
});
