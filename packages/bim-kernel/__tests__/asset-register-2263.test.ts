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
  LEAD_TIME_WEEKS_PARAM,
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
  withLeadTime,
  withProductSelection,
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

  it("appends live procurement columns only when includeProcurement is enabled", () => {
    const base = assetRegisterScheduleDefinition();
    expect(base.columns.some((c) => c.id === "selection_state")).toBe(false);
    const els = model([
      el({ id: "stg-1", kind: "construction_stage", stage: { name: "MEP Rough-in", order: 1, plannedStart: "2026-09-01", plannedFinish: "2026-10-01" } }),
    ]);
    els["t.ahu"] = typeEl("t.ahu", withLeadTime(AHU, { weeks: 12, source: "Vendor quote #10" }));
    els["ahu-1"] = { ...els["ahu-1"], constructionStageId: "stg-1" } as unknown as BimElement;
    const def = assetRegisterScheduleDefinition({ ...MECH_ELEC, includeProcurement: { longLeadOverWeeks: 8 } });
    const grid = openScheduleWithFallback(state(els), def, { viewId: "v-proc", revision: 1 as Revision }).rows();
    const order = grid.elementIds;
    const text = (id: string) => {
      const col = grid.values.get(id);
      return col?.type === "text" ? [...col.values] : null;
    };
    const at = (id: string, row: string) => text(id)?.[order.indexOf(row)];
    expect(at("selection_state", "ahu-1")).toBe("selected");
    expect(at("long_lead", "ahu-1")).toBe("LONG LEAD");
    expect(at("need_stage", "ahu-1")).toBe("MEP Rough-in");
    expect(at("need_by", "ahu-1")).toBe("2026-09-01");
    expect(at("order_by", "ahu-1")).toBe("2026-06-09");
    expect(at("need_stage", "lp-1")).toBe("MISSING");
    expect(() => assetRegisterScheduleDefinition({ includeProcurement: { longLeadOverWeeks: -2 } })).toThrow(/greater than 0/);
  });
});

describe("assetRegister procurement enrichment (#2285, #2263)", () => {
  const stageEl = (id: string, name: string, plannedStart?: string) =>
    el({ id, kind: "construction_stage", stage: { name, order: 1, ...(plannedStart ? { plannedStart, plannedFinish: plannedStart } : {}) } });
  const submittalEl = (id: string, title: string, offeredFor: { typeIds?: string[]; elementIds?: string[] }) =>
    el({
      id,
      kind: "submittal",
      submittal: {
        title,
        revision: "0",
        offeredFor,
        items: [],
        review: { state: "approved" },
      },
    });

  function procurementModel(): Record<string, BimElement> {
    // 1) Selected + 12 wk lead + cut sheet + 2 submittals + stage start 2026-08-01 => orderBy 2026-05-09 (late vs 2026-06-01: -23 days)
    const tLate = withLeadTime(
      typeOf("Chiller", "mechanical_equipment", { manufacturer: "Acme Cooling", model_number: "CH-100", cut_sheet: "https://example.invalid/ch-100.pdf" }),
      { weeks: 12, source: "Quote Q-101" },
    );
    // 2) Selected + 10 wk lead (70 days) + stage start 2026-08-10 => orderBy 2026-06-01 (order_now vs 2026-06-01: 0 days)
    const tOrderNow = withLeadTime(
      typeOf("Switchgear", "electrical_equipment", { manufacturer: "VoltCorp", model_number: "SG-400" }),
      { weeks: 10, source: "Submittal S-2" },
    );
    // 3) Allowance + 9 wk lead (63 days) + stage start 2026-08-13 => orderBy 2026-06-11 (at_risk vs 2026-06-01: +10 days, within 14d window)
    const tAtRisk = withLeadTime(
      withProductSelection(typeOf("Generator", "electrical_equipment", {}), { state: "allowance" }),
      { weeks: 9, source: "Rep call" },
    );
    // 4) Selected + 4 wk lead (28 days) + stage start 2026-08-10 => orderBy 2026-07-13 (ok vs 2026-06-01: +42 days; NOT longLead over 8 wk)
    const tOk = withLeadTime(
      typeOf("Pump", "mechanical_equipment", { manufacturer: "FlowCo", model_number: "P-4", cut_sheet: "DOC-P4" }),
      { weeks: 4, source: "Catalog" },
    );
    // 5) Generic + 10 wk lead + no dated stage => no_need_date (longLead over 8 wk)
    const tNoNeed = withLeadTime(
      typeOf("Boiler", "mechanical_equipment", {}),
      { weeks: 10, source: "Quote Q-55" },
    );
    // 6) Generic + no lead time => no_lead_time
    const tNoLead = typeOf("Panel", "electrical_equipment", {});

    const els: BimElement[] = [
      el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
      el({ id: "sp-plant", kind: "space", number: "101", name: "Plant", levelId: "L1", bounds: { kind: "outline", outline: square(0, 0, 20_000) }, origin: { kind: "drawn" } }),
      stageEl("stg-aug1", "Stage A", "2026-08-01"),
      stageEl("stg-aug10", "Stage B", "2026-08-10"),
      stageEl("stg-aug13", "Stage C", "2026-08-13"),
      stageEl("stg-undated", "Stage Undated"),
      typeEl("t.late", tLate),
      typeEl("t.now", tOrderNow),
      typeEl("t.risk", tAtRisk),
      typeEl("t.ok", tOk),
      typeEl("t.noneed", tNoNeed),
      typeEl("t.nolead", tNoLead),
      partEl("eq-late", "t.late", { x: 1000, y: 1000 }, { constructionStageId: "stg-aug1" }),
      partEl("eq-now", "t.now", { x: 2000, y: 1000 }, { constructionStageId: "stg-aug10" }),
      partEl("eq-risk", "t.risk", { x: 3000, y: 1000 }, { constructionStageId: "stg-aug13" }),
      partEl("eq-ok", "t.ok", { x: 4000, y: 1000 }, { constructionStageId: "stg-aug10" }),
      partEl("eq-noneed", "t.noneed", { x: 5000, y: 1000 }, { constructionStageId: "stg-undated" }),
      partEl("eq-nolead", "t.nolead", { x: 6000, y: 1000 }),
      submittalEl("sub-1", "Chiller cut sheet", { typeIds: ["t.late"] }),
      submittalEl("sub-2", "Chiller shop drawing", { elementIds: ["eq-late"] }),
      submittalEl("sub-3", "Switchgear submittal", { typeIds: ["t.now"] }),
    ];
    return Object.fromEntries(els.map((e) => [e.id, e]));
  }

  it("leaves default assetRegister 100% unchanged when includeProcurement is omitted or false", () => {
    const els = procurementModel();
    const omitted = assetRegister(els);
    const disabled = assetRegister(els, { includeProcurement: false });
    expect("procurement" in omitted).toBe(false);
    expect("procurement" in disabled).toBe(false);
    for (const row of omitted.rows) expect("procurement" in row).toBe(false);
    expect(disabled).toEqual(omitted);
  });

  it("enriches rows and summary with includeProcurement: true without reading wall clock", () => {
    const reg = assetRegister(procurementModel(), { includeProcurement: true });
    expect(reg.procurement).toBeDefined();
    expect("statusDate" in reg.procurement!).toBe(false);
    expect(reg.procurement!.thresholdWeeks).toBeNull();
    expect(reg.procurement!.longLeadCount).toBe(0);
    expect(reg.procurement!.bySelectionState).toEqual({ selected: 3, allowance: 1, generic: 2 });
    expect(reg.procurement!.withCutSheetCount).toBe(2);
    expect(reg.procurement!.missingLeadTimeCount).toBe(1);
    expect(reg.procurement!.byUrgency).toEqual({
      late: 0,
      orderNow: 0,
      atRisk: 0,
      ok: 0,
      scheduled: 4,
      noNeedDate: 1,
      noLeadTime: 1,
    });
    const lateRow = reg.rows.find((r) => r.assetId === "eq-late")!;
    expect(lateRow.procurement).toEqual({
      selectionState: "selected",
      leadTimeWeeks: 12,
      leadTimeSource: "Quote Q-101",
      longLead: false,
      cutSheet: "https://example.invalid/ch-100.pdf",
      submittalCount: 2,
      earliestNeedStage: "Stage A",
      needDate: "2026-08-01",
      orderByDate: "2026-05-09",
      floatDays: null,
      urgency: "scheduled",
    });
  });

  it("computes exact BOM fields, urgencies, floatDays, and matching summary totals with threshold and statusDate", () => {
    const reg = assetRegister(procurementModel(), {
      includeProcurement: { longLeadOverWeeks: 8, statusDate: "2026-06-01", atRiskWindowDays: 14 },
    });
    const byId = new Map(reg.rows.map((r) => [r.assetId, r.procurement!]));

    expect(byId.get("eq-late")).toEqual({
      selectionState: "selected",
      leadTimeWeeks: 12,
      leadTimeSource: "Quote Q-101",
      longLead: true,
      cutSheet: "https://example.invalid/ch-100.pdf",
      submittalCount: 2,
      earliestNeedStage: "Stage A",
      needDate: "2026-08-01",
      orderByDate: "2026-05-09",
      floatDays: -23,
      urgency: "late",
    });
    expect(byId.get("eq-now")).toEqual({
      selectionState: "selected",
      leadTimeWeeks: 10,
      leadTimeSource: "Submittal S-2",
      longLead: true,
      cutSheet: null,
      submittalCount: 1,
      earliestNeedStage: "Stage B",
      needDate: "2026-08-10",
      orderByDate: "2026-06-01",
      floatDays: 0,
      urgency: "order_now",
    });
    expect(byId.get("eq-risk")).toEqual({
      selectionState: "allowance",
      leadTimeWeeks: 9,
      leadTimeSource: "Rep call",
      longLead: true,
      cutSheet: null,
      submittalCount: 0,
      earliestNeedStage: "Stage C",
      needDate: "2026-08-13",
      orderByDate: "2026-06-11",
      floatDays: 10,
      urgency: "at_risk",
    });
    expect(byId.get("eq-ok")).toEqual({
      selectionState: "selected",
      leadTimeWeeks: 4,
      leadTimeSource: "Catalog",
      longLead: false,
      cutSheet: "DOC-P4",
      submittalCount: 0,
      earliestNeedStage: "Stage B",
      needDate: "2026-08-10",
      orderByDate: "2026-07-13",
      floatDays: 42,
      urgency: "ok",
    });
    expect(byId.get("eq-noneed")).toEqual({
      selectionState: "generic",
      leadTimeWeeks: 10,
      leadTimeSource: "Quote Q-55",
      longLead: true,
      cutSheet: null,
      submittalCount: 0,
      earliestNeedStage: null,
      needDate: null,
      orderByDate: null,
      floatDays: null,
      urgency: "no_need_date",
    });
    expect(byId.get("eq-nolead")).toEqual({
      selectionState: "generic",
      leadTimeWeeks: null,
      leadTimeSource: null,
      longLead: false,
      cutSheet: null,
      submittalCount: 0,
      earliestNeedStage: null,
      needDate: null,
      orderByDate: null,
      floatDays: null,
      urgency: "no_lead_time",
    });

    // Summary counts must equal row-by-row totals exactly.
    const summary = reg.procurement!;
    expect(summary).toEqual({
      bySelectionState: { selected: 3, allowance: 1, generic: 2 },
      longLeadCount: 4,
      withCutSheetCount: 2,
      missingLeadTimeCount: 1,
      byUrgency: { late: 1, orderNow: 1, atRisk: 1, ok: 1, scheduled: 0, noNeedDate: 1, noLeadTime: 1 },
      thresholdWeeks: 8,
      atRiskWindowDays: 14,
      statusDate: "2026-06-01",
    });
    expect(
      summary.bySelectionState.selected + summary.bySelectionState.allowance + summary.bySelectionState.generic,
    ).toBe(reg.rows.length);
    expect(
      summary.byUrgency.late + summary.byUrgency.orderNow + summary.byUrgency.atRisk + summary.byUrgency.ok
        + summary.byUrgency.scheduled + summary.byUrgency.noNeedDate + summary.byUrgency.noLeadTime,
    ).toBe(reg.rows.length);

    // Tightening atRiskWindowDays from 14 to 7 shifts eq-risk (+10 days) from at_risk to ok.
    const tighter = assetRegister(procurementModel(), {
      includeProcurement: { longLeadOverWeeks: 8, statusDate: "2026-06-01", atRiskWindowDays: 7 },
    });
    expect(tighter.rows.find((r) => r.assetId === "eq-risk")!.procurement!.urgency).toBe("ok");
    expect(tighter.procurement!.byUrgency).toMatchObject({ atRisk: 0, ok: 2 });

    // Filtered register rolls up only filtered rows.
    const elecOnly = assetRegister(procurementModel(), {
      categories: ["electrical_equipment"],
      includeProcurement: { longLeadOverWeeks: 8, statusDate: "2026-06-01" },
    });
    expect(elecOnly.rows).toHaveLength(3);
    expect(elecOnly.procurement!.bySelectionState).toEqual({ selected: 1, allowance: 1, generic: 1 });
    expect(elecOnly.procurement!.longLeadCount).toBe(2);
  });

  it("surfaces unsourced lead-time BOM problems without fabricating leadTimeWeeks", () => {
    const els = procurementModel();
    els["t.badlead"] = typeEl("t.badlead", typeOf("Fan", "mechanical_equipment", { [LEAD_TIME_WEEKS_PARAM]: 14 }));
    els["eq-badlead"] = partEl("eq-badlead", "t.badlead", { x: 7000, y: 1000 });
    const reg = assetRegister(els, { families: ["Fan"], includeProcurement: { longLeadOverWeeks: 8 } });
    expect(reg.rows[0]!.procurement).toMatchObject({ leadTimeWeeks: null, leadTimeSource: null, longLead: false, urgency: "no_lead_time" });
    expect(reg.problems).toContainEqual({ elementId: "t.badlead", message: expect.stringMatching(/no source/) });
  });

  it("fails closed on invalid includeProcurement options", () => {
    const els = procurementModel();
    expect(() => assetRegister(els, { includeProcurement: null as never })).toThrow(/includeProcurement must be/);
    expect(() => assetRegister(els, { includeProcurement: [] as never })).toThrow(/includeProcurement must be/);
    expect(() => assetRegister(els, { includeProcurement: { threshold: 8 } as never })).toThrow(/"threshold" isn't an includeProcurement option/);
    expect(() => assetRegister(els, { includeProcurement: { longLeadOverWeeks: 0 } })).toThrow(/greater than 0/);
    expect(() => assetRegister(els, { includeProcurement: { longLeadOverWeeks: -4 } })).toThrow(/greater than 0/);
    expect(() => assetRegister(els, { includeProcurement: { longLeadOverWeeks: Number.NaN } })).toThrow(/greater than 0/);
    expect(() => assetRegister(els, { includeProcurement: { statusDate: "2026-02-30" } })).toThrow(/valid calendar date/);
    expect(() => assetRegister(els, { includeProcurement: { statusDate: "tomorrow" } })).toThrow(/valid calendar date/);
    expect(() => assetRegister(els, { includeProcurement: { atRiskWindowDays: -1 } })).toThrow(/0 or more/);
    expect(() => assetRegister(els, { includeProcurement: { atRiskWindowDays: Number.POSITIVE_INFINITY } })).toThrow(/0 or more/);
  });
});
