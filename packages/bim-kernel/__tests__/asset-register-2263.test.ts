/**
 * @jest-environment node
 *
 * #2263: the asset register for handover. One row per placed part the filter
 * takes; each value says where it came from (type, instance, inferred or
 * missing); missing values are counted per field and summed up at the top;
 * stored values that can't be read are reported, never dropped; the live
 * schedule template prints the same rows.
 */
import {
  DEFAULT_SETTINGS,
  EXPECTED_LIFE_YEARS_PARAM,
  MAINTENANCE_TASKS_PARAM,
  WARRANTY_START_PARAM,
  WARRANTY_YEARS_PARAM,
  assetCareProblem,
  assetRegister,
  assetRegisterScheduleDefinition,
  parseMaintenanceTasks,
  partTypeIssues,
  warrantyEndDate,
  withAssetCare,
  type BimElement,
  type PartTypeDefinition,
  type Revision,
} from "../src";
import { openScheduleWithFallback } from "../src/schedules/engine";

const typeOf = (familyName: string, category: PartTypeDefinition["category"], typeValues: PartTypeDefinition["typeValues"] = {}): PartTypeDefinition => ({
  familyName,
  typeName: "Test",
  category,
  typeParams: Object.keys(typeValues).map((name) => ({ name, label: name, kind: typeof typeValues[name] === "number" ? "number" : "text" })),
  typeValues,
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});

const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const typeEl = (id: string, definition: PartTypeDefinition) => el({ id, kind: "part_type", definition });
const partEl = (id: string, typeId: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}) =>
  el({ id, kind: "part", typeId, levelId: "L1", position: at, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values: {}, ...extra });
const square = (x0: number, y0: number, size: number) => [{ x: x0, y: y0 }, { x: x0 + size, y: y0 }, { x: x0 + size, y: y0 + size }, { x: x0, y: y0 + size }];

const AHU = withAssetCare(typeOf("Air handler", "mechanical_equipment", { manufacturer: "Example Air", model_number: "AH-10" }), {
  warrantyStart: "2027-03-01",
  warrantyYears: 2,
  expectedLifeYears: 20,
  maintenance: [{ task: "Replace filters", intervalMonths: 3, reference: "O&M 4.2" }, { task: "Check belts", intervalMonths: 12 }],
});
const PUMP = withAssetCare(typeOf("Pump", "mechanical_equipment", { manufacturer: "Example Pumps" }), { warrantyYears: 1.5, warrantyStartPerUnit: true });
const PANEL = typeOf("Panel", "electrical_equipment", { manufacturer: "Example Electric", model_number: "P-1" });
const DESK = typeOf("Desk", "generic", {});

function model(extra: BimElement[] = []): Record<string, BimElement> {
  const els: BimElement[] = [
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "sp-plant", kind: "space", number: "101", name: "Plant", levelId: "L1", bounds: { kind: "outline", outline: square(0, 0, 10_000) }, origin: { kind: "drawn" } }),
    el({ id: "sys-chw", kind: "mep_system", name: "Chilled water supply", systemKind: "chilled_water_supply", domain: "pipe" }),
    el({ id: "run-1", kind: "run_segment", systemId: "sys-chw", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } }),
    typeEl("t.ahu", AHU),
    typeEl("t.pump", PUMP),
    typeEl("t.panel", PANEL),
    typeEl("t.desk", DESK),
    partEl("ahu-1", "t.ahu", { x: 2000, y: 2000 }),
    // The pump's warranty starts on its own day: an instance value. It is joined to the chilled water run.
    partEl("p-1", "t.pump", { x: 4000, y: 2000 }, { values: { [WARRANTY_START_PARAM]: "2027-01-31" }, links: { inlet: { elementId: "run-1", port: "start" } } }),
    // Outside every space: its space is missing.
    partEl("lp-1", "t.panel", { x: 50_000, y: 50_000 }),
    partEl("desk-1", "t.desk", { x: 3000, y: 3000 }),
    // Not placed yet: not a row, but listed.
    partEl("ahu-2", "t.ahu", { x: 0, y: 0 }, { planned: { by: "test" } }),
    ...extra,
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

const MECH_ELEC = { categories: ["mechanical_equipment", "electrical_equipment"] } as const;

describe("assetRegister (#2263)", () => {
  it("reads type values with their basis, works out the warranty end and the maintenance tasks", () => {
    const reg = assetRegister(model(), MECH_ELEC);
    const ahu = reg.rows.find((r) => r.assetId === "ahu-1")!;
    expect(ahu).toMatchObject({
      elementId: "ahu-1",
      mark: "AHU-1",
      type: { id: "t.ahu", family: "Air handler", category: "mechanical_equipment" },
      level: { value: { id: "L1", name: "Level 1" }, basis: "instance" },
      space: { value: { id: "sp-plant", kind: "space", number: "101", name: "Plant" }, basis: "inferred" },
      manufacturer: { value: "Example Air", basis: "type" },
      model: { value: "AH-10", basis: "type" },
      warrantyStart: { value: "2027-03-01", basis: "type" },
      warrantyEnd: { value: "2029-03-01", basis: "type" },
      expectedLifeYears: { value: 20, basis: "type" },
      maintenance: { value: [{ task: "Replace filters", intervalMonths: 3, reference: "O&M 4.2" }, { task: "Check belts", intervalMonths: 12, reference: null }], basis: "type" },
    });
    // The space cites what it was worked out from.
    expect(ahu.space.from).toMatch(/outline holds the part's plan point/);
    expect(ahu.missing).toEqual(["system"]);
  });

  it("reads a per-unit warranty start as an instance value and the system from a joined run", () => {
    const pump = assetRegister(model(), MECH_ELEC).rows.find((r) => r.assetId === "p-1")!;
    expect(pump.warrantyStart).toEqual({ value: "2027-01-31", basis: "instance" });
    expect(pump.warrantyYears).toEqual({ value: 1.5, basis: "type" });
    // 18 months from Jan 31 ends on the last day of July.
    expect(pump.warrantyEnd).toEqual({ value: "2028-07-31", basis: "instance" });
    expect(pump.system).toMatchObject({ value: [{ id: "sys-chw", name: "Chilled water supply", connectors: ["inlet"] }], basis: "inferred" });
    expect(pump.model).toEqual({ value: null, basis: "missing" });
  });

  it("counts every missing field, says the share at the top and never leaves a silent blank", () => {
    const reg = assetRegister(model(), MECH_ELEC);
    // A part in no space sorts first, as the schedule prints it.
    expect(reg.rows.map((r) => r.assetId)).toEqual(["lp-1", "ahu-1", "p-1"]);
    const panel = reg.rows.find((r) => r.assetId === "lp-1")!;
    expect(panel.space).toEqual({ value: null, basis: "missing" });
    expect(panel.missing).toEqual(["space", "system", "warrantyEnd", "expectedLifeYears", "maintenance"]);
    expect(reg.missing).toEqual({ level: 0, space: 1, system: 2, manufacturer: 0, model: 1, warrantyEnd: 1, expectedLifeYears: 2, maintenance: 2 });
    expect(reg.summary).toEqual([
      "1 of 3 assets (33 %) have no space.",
      "2 of 3 assets (67 %) have no system.",
      "1 of 3 assets (33 %) have no model.",
      "1 of 3 assets (33 %) have no warranty end.",
      "2 of 3 assets (67 %) have no expected life.",
      "2 of 3 assets (67 %) have no maintenance tasks.",
    ]);
    expect(reg.notPlaced).toEqual(["ahu-2"]);
    expect(reg.problems).toEqual([]);
  });

  it("filters by category, family and space: omitted takes all, an empty list takes none", () => {
    expect(assetRegister(model()).rows.map((r) => r.assetId)).toEqual(["lp-1", "ahu-1", "desk-1", "p-1"]);
    expect(assetRegister(model(), { categories: [] }).rows).toEqual([]);
    expect(assetRegister(model(), { categories: [] }).summary).toEqual(["No placed part matches the register's filter."]);
    expect(assetRegister(model(), { families: ["PUMP"] }).rows.map((r) => r.assetId)).toEqual(["p-1"]);
    expect(assetRegister(model(), { families: [] }).rows).toEqual([]);
    // A space filter leaves out a part in no space.
    expect(assetRegister(model(), { ...MECH_ELEC, spaces: ["sp-plant"] }).rows.map((r) => r.assetId)).toEqual(["ahu-1", "p-1"]);
    expect(assetRegister(model(), { spaces: [] }).rows).toEqual([]);
    expect(() => assetRegister(model(), { categories: ["boilers" as never] })).toThrow(/"boilers" isn't a part category/);
    expect(() => assetRegister(model(), { families: "Pump" as never })).toThrow(/families must be a list/);
  });

  it("reports stored values it can't read and a part whose type is gone, never dropping them", () => {
    const bad = { ...typeOf("Fan", "mechanical_equipment", {
      manufacturer: "Example Fans", model_number: "F-2",
      [WARRANTY_START_PARAM]: "2027-02-30", [WARRANTY_YEARS_PARAM]: 2, [EXPECTED_LIFE_YEARS_PARAM]: -5,
      [MAINTENANCE_TASKS_PARAM]: "Grease bearings | 6 | O&M 3.1\nlook at it sometime\nClean coil | zero",
    }) };
    const reg = assetRegister(model([typeEl("t.fan", bad), partEl("ef-1", "t.fan", { x: 1000, y: 1000 }), partEl("ghost-1", "t.missing", { x: 1000, y: 1000 })]), MECH_ELEC);
    const fan = reg.rows.find((r) => r.assetId === "ef-1")!;
    expect(fan.warrantyStart).toMatchObject({ value: null, basis: "missing", problem: expect.stringMatching(/isn't a date on the calendar/) });
    expect(fan.warrantyEnd.basis).toBe("missing");
    expect(fan.expectedLifeYears).toMatchObject({ value: null, basis: "missing", problem: expect.stringMatching(/more than 0 years/) });
    // The good line is kept; both bad lines are reported.
    expect(fan.maintenance.value).toEqual([{ task: "Grease bearings", intervalMonths: 6, reference: "O&M 3.1" }]);
    expect(reg.problems.filter((p) => p.elementId === "ef-1").map((p) => p.message)).toEqual([
      expect.stringMatching(/^EF-1: expected_life_years/),
      expect.stringMatching(/^EF-1: maintenance line 2 \("look at it sometime"\)/),
      expect.stringMatching(/^EF-1: maintenance line 3: "Clean coil" needs an interval/),
      expect.stringMatching(/^EF-1: warranty_start: "2027-02-30" isn't a date on the calendar/),
    ]);
    expect(reg.problems).toContainEqual({ elementId: "ghost-1", message: expect.stringMatching(/part type t.missing isn't in the model/) });
    expect(reg.rows.some((r) => r.assetId === "ghost-1")).toBe(false);
  });

  it("counts a warranty in calendar months, at the exact limits", () => {
    expect(warrantyEndDate("2024-02-29", 1)).toBe("2025-02-28");
    expect(warrantyEndDate("2026-01-31", 1 / 12)).toBe("2026-02-28");
    expect(warrantyEndDate("2026-12-15", 0.5)).toBe("2027-06-15");
    expect(warrantyEndDate("2027-01-01", 50)).toBe("2077-01-01");
    expect(warrantyEndDate("2027-01-01", 50 + 1 / 12)).toEqual({ problem: expect.stringMatching(/at most 50 years/) });
    expect(warrantyEndDate("2027-01-01", 0)).toEqual({ problem: expect.stringMatching(/more than 0/) });
    expect(warrantyEndDate("2027-01-01", 0.1)).toEqual({ problem: expect.stringMatching(/whole months/) });
    expect(warrantyEndDate("2027-1-1", 1)).toEqual({ problem: expect.stringMatching(/YYYY-MM-DD/) });
  });

  it("parses stored maintenance lines strictly", () => {
    expect(parseMaintenanceTasks("A | 1\n\nB | 600 | Ref")).toEqual({ tasks: [{ task: "A", intervalMonths: 1, reference: null }, { task: "B", intervalMonths: 600, reference: "Ref" }], problems: [] });
    expect(parseMaintenanceTasks("A | 601").problems[0]).toMatch(/1 to 600 whole months/);
    expect(parseMaintenanceTasks("A | 1.5").problems[0]).toMatch(/whole months/);
    expect(parseMaintenanceTasks("A | 1 | b | c").problems[0]).toMatch(/isn't "task \| months \| reference"/);
  });
});

describe("withAssetCare (#2263)", () => {
  it("adds only the type parameters it needs and keeps everything else", () => {
    const def = withAssetCare(PANEL, { expectedLifeYears: 30 });
    expect(def.typeParams.map((p) => p.name)).toEqual(["manufacturer", "model_number", EXPECTED_LIFE_YEARS_PARAM]);
    expect(def.typeValues).toEqual({ ...PANEL.typeValues, [EXPECTED_LIFE_YEARS_PARAM]: 30 });
    expect(def.geometry).toEqual(PANEL.geometry);
    // The fixture has no plan symbol; asset care adds no other issue.
    const base = partTypeIssues(PANEL);
    expect(partTypeIssues(def)).toEqual(base);
    expect(partTypeIssues(AHU)).toEqual(base);
    expect(partTypeIssues(PUMP)).toEqual(base);
  });

  it("moves the warranty start onto each unit when asked, and then refuses a type-wide start", () => {
    expect(PUMP.instanceParams.map((p) => p.name)).toEqual([WARRANTY_START_PARAM]);
    expect(PUMP.typeParams.some((p) => p.name === WARRANTY_START_PARAM)).toBe(false);
    expect(assetCareProblem(PUMP, { warrantyStart: "2027-01-01" })).toMatch(/per unit/);
    expect(assetCareProblem(PANEL, { warrantyStartPerUnit: false as never })).toMatch(/can only be true/);
  });

  it("clears the tasks with an empty list and refuses what it can't store", () => {
    expect(withAssetCare(AHU, { maintenance: [] }).typeValues[MAINTENANCE_TASKS_PARAM]).toBeUndefined();
    expect(() => withAssetCare(PANEL, {})).toThrow(/at least one/);
    expect(() => withAssetCare(PANEL, { warranty: 2 } as never)).toThrow(/warranty isn't asset care/);
    expect(() => withAssetCare(PANEL, { warrantyStart: "next spring" })).toThrow(/YYYY-MM-DD/);
    expect(() => withAssetCare(PANEL, { expectedLifeYears: 101 })).toThrow(/at most 100/);
    expect(() => withAssetCare(PANEL, { maintenance: [{ task: "Check | twice", intervalMonths: 1 }] })).toThrow(/can't hold "\|"/);
    expect(() => withAssetCare(PANEL, { maintenance: [{ task: "Check", intervalMonths: 0 }] })).toThrow(/1 to 600 whole months/);
  });
});

describe("asset register schedule (#2263)", () => {
  const state = (elements: Record<string, BimElement>) => ({ elements, connections: [], modelId: "assets", revision: 1 as Revision, settings: DEFAULT_SETTINGS });

  it("prints the register's rows live, MISSING for each value it doesn't hold, and totals the gaps", () => {
    const elements = model();
    const def = assetRegisterScheduleDefinition({ categories: ["mechanical_equipment", "electrical_equipment"] });
    const grid = openScheduleWithFallback(state(elements), def, { viewId: "v", revision: 1 as Revision }).rows();
    const reg = assetRegister(elements, MECH_ELEC);
    expect(grid.rowCount).toBe(reg.rows.length);
    // Sorted by level, space and mark: the same order as the read.
    expect(grid.elementIds).toEqual(reg.rows.map((r) => r.elementId));
    const text = (id: string) => {
      const col = grid.values.get(id);
      return col?.type === "text" ? [...col.values] : null;
    };
    const order = grid.elementIds;
    const at = (id: string, row: string) => text(id)?.[order.indexOf(row)];
    expect(at("space", "lp-1")).toBe("MISSING");
    expect(at("model", "p-1")).toBe("MISSING");
    expect(at("warranty_end", "p-1")).toBe("2028-07-31");
    expect(at("manufacturer", "ahu-1")).toBe("Example Air");
    expect(at("life", "ahu-1")).toBe("20");
    expect(at("maintenance", "ahu-1")).toBe("Replace filters every 3 mo; Check belts every 12 mo");
    expect(at("maintenance", "lp-1")).toBe("MISSING");
    expect(at("missing", "lp-1")).toBe("space, system, warranty end, expected life, maintenance tasks");
    const total = Object.values(reg.missing).reduce((a, b) => a + b, 0);
    expect(grid.totals?.get("missing_count")).toMatchObject({ value: total });
  });

  it("takes nothing for an empty list and refuses an unknown category", () => {
    const def = assetRegisterScheduleDefinition({ spaces: [] });
    expect(openScheduleWithFallback(state(model()), def, { viewId: "v", revision: 1 as Revision }).rows().rowCount).toBe(0);
    expect(assetRegisterScheduleDefinition({ spaces: ["sp-plant"] }).filters).toContainEqual({ path: "asset_space_id", op: "in", value: ["sp-plant"] });
    expect(() => assetRegisterScheduleDefinition({ categories: ["boilers" as never] })).toThrow(/isn't a part category/);
  });
});
