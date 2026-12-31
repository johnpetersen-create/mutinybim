/**
 * @jest-environment node
 *
 * #2303 Later Steps 1 & 2: live submittal coverage schedule template and
 * linkage with stored bill-of-materials lead times (#2285).
 */
import {
  DEFAULT_SETTINGS,
  LEAD_TIME_WEEKS_PARAM,
  billOfMaterials,
  commandSchema,
  executeCommand,
  scheduleV2Paper,
  submittalCoverage,
  submittalCoverageScheduleDefinition,
  withLeadTime,
  withUpgradePolicy,
  type Actor,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
} from "../src";
import { openScheduleWithFallback } from "../src/schedules/engine";
import { floor } from "./g7-fixtures";

const GC: Actor = { id: "user-gc", name: "Contractor PM", kind: "human" };
const REVIEWER: Actor = { id: "user-rev", name: "K. Reviewer", kind: "human" };

function run(m: ModelState, command: Record<string, unknown>, actor: Actor = GC): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command as Command), { actorId: actor.id, actor, at: "2026-12-28T12:00:00.000Z" }));
  if (!r.ok) throw new Error(`${String(command.type)}: ${r.error.message}`);
  return r.model;
}

const makeDef = (familyName: string, typeName: string, category: PartTypeDefinition["category"] = "mechanical_equipment", typeValues: PartTypeDefinition["typeValues"] = {}): PartTypeDefinition => ({
  familyName,
  typeName,
  category,
  typeParams: Object.keys(typeValues).map((name) => ({ name, label: name, kind: typeof typeValues[name] === "number" ? "number" : "text" })),
  typeValues,
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [1000, 600] }],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});

function fixtureModel(): ModelState {
  let m = floor("cov-bom-sched");
  const crah = withLeadTime(makeDef("Air handler", "300 kW", "mechanical_equipment"), { weeks: 26, source: "Quote Q-1", basis: "selected" });
  const cdu = withLeadTime(makeDef("Cooling distribution unit", "600 kW", "mechanical_equipment"), { weeks: 20, source: "Quote Q-2" });
  const chiller = withLeadTime(makeDef("Air-cooled chiller", "1200 kW", "mechanical_equipment"), { weeks: 32, source: "Quote Q-3" });
  const pump = withLeadTime(makeDef("Circulating pump", "Inline", "mechanical_equipment"), { weeks: 8, source: "Quote Q-4" });
  // Unsourced lead time must never be used (same refusal rule as billOfMaterials).
  const unsourced = makeDef("Exhaust fan", "Roof", "mechanical_equipment", { [LEAD_TIME_WEEKS_PARAM]: 40 });

  m = run(m, {
    type: "save_part_types",
    types: [
      { typeId: "t.crah", definition: crah },
      { typeId: "t.cdu", definition: cdu },
      { typeId: "t.chiller", definition: chiller },
      { typeId: "t.pump", definition: pump },
      { typeId: "t.fan", definition: unsourced },
    ],
  });
  m = run(m, { type: "place_part", partId: "p-crah-1", typeId: "t.crah", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "CRAH-1", values: {} });
  m = run(m, { type: "place_part", partId: "p-crah-2", typeId: "t.crah", levelId: "L1", position: { x: 2000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "CRAH-2", values: {} });
  m = run(m, { type: "place_part", partId: "p-cdu-1", typeId: "t.cdu", levelId: "L1", position: { x: 4000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "CDU-1", values: {} });
  m = run(m, { type: "place_part", partId: "p-ch-1", typeId: "t.chiller", levelId: "L1", position: { x: 6000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "CH-1", values: {} });
  m = run(m, { type: "place_part", partId: "p-pump-1", typeId: "t.pump", levelId: "L1", position: { x: 8000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "P-1", values: {} });
  m = run(m, { type: "place_part", partId: "p-fan-1", typeId: "t.fan", levelId: "L1", position: { x: 10000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "EF-1", values: {} });

  // CRAH: approved submittal; Chiller: pending submittal; CDU, Pump, Fan: no submittal.
  m = run(m, {
    type: "add_submittal",
    submittalId: "SUB-01",
    title: "SUB-01 — Air handlers",
    revision: "Rev 0",
    offeredFor: { typeIds: ["t.crah"] },
    items: [{ id: "i1", label: "CRAH units", offeredFor: { typeIds: ["t.crah"] } }],
  });
  m = run(m, { type: "review_submittal", submittalId: "SUB-01", itemId: "i1", state: "approved" }, REVIEWER);
  m = run(m, {
    type: "add_submittal",
    submittalId: "SUB-02",
    title: "SUB-02 — Chillers",
    revision: "Rev 1",
    offeredFor: { typeIds: ["t.chiller"] },
    items: [{ id: "i1", label: "Chiller CH-1", offeredFor: { elementIds: ["p-ch-1"] } }],
  });
  return m;
}

function readGridRows(m: ModelState, def: ReturnType<typeof submittalCoverageScheduleDefinition>) {
  const state = { elements: m.elements, settings: DEFAULT_SETTINGS, revision: 1 as Revision };
  const rows = openScheduleWithFallback(state, def, { viewId: "v-cov", revision: 1 as Revision }).rows();
  const col = (id: string) => {
    const v = rows.values.get(id);
    if (!v) return [];
    if (v.type === "text") return v.values;
    return Array.from(v.values);
  };
  return Array.from({ length: rows.rowCount }, (_, i) => ({
    family: col("family")[i],
    type: col("type_name")[i],
    count: col("count")[i],
    status: col("submittal_status")[i],
    refs: col("submittal_refs")[i],
    leadWeeks: col("sourced_lead_weeks")[i],
    longLead: col("long_lead_status")[i],
  }));
}

describe("submittal coverage BOM long-lead linkage (#2303 step 2)", () => {
  it("flags long-lead uncovered and open entries identically to billOfMaterials", () => {
    const m = fixtureModel();
    const typeIds = ["t.crah", "t.cdu", "t.chiller", "t.pump", "t.fan"];
    const cov = submittalCoverage(m.elements, { typeIds }, { longLeadOverWeeks: 12 });
    const bom = billOfMaterials(m.elements, { longLeadOverWeeks: 12 });

    expect(cov.longLeadOverWeeks).toBe(12);
    // Every type's leadTime & longLead flag matches billOfMaterials exactly.
    for (const row of bom.rows) {
      const entry = cov.entries.find((e) => "typeId" in e.ref && e.ref.typeId === row.typeId)!;
      expect(entry.leadTime).toEqual(row.leadTime);
      expect(entry.longLead).toBe(row.longLead);
    }
    // CDU (20 wk) has no submittal; Fan has unsourced lead time so it is NOT long-lead; Pump (8 wk) is under threshold.
    expect(cov.longLeadWithoutSubmittal.map((e) => e.ref)).toEqual([{ typeId: "t.cdu" }]);
    // Chiller (32 wk) has a pending submittal -> longLeadOpen; CRAH (26 wk) is approved -> clear!
    expect(cov.longLeadOpen.map((e) => e.ref)).toEqual([{ typeId: "t.chiller" }]);
    expect(cov.entries.find((e) => "typeId" in e.ref && e.ref.typeId === "t.crah")?.longLead).toBe(true);
    expect(cov.entries.find((e) => "typeId" in e.ref && e.ref.typeId === "t.fan")?.leadTime).toBeNull();
  });

  it("applies no long-lead flags when longLeadOverWeeks is omitted, while still reporting stored leadTime", () => {
    const m = fixtureModel();
    const cov = submittalCoverage(m.elements, { typeIds: ["t.crah", "t.cdu"] });
    expect(cov.longLeadOverWeeks).toBeNull();
    expect(cov.longLeadWithoutSubmittal).toEqual([]);
    expect(cov.longLeadOpen).toEqual([]);
    expect(cov.entries.every((e) => e.longLead === false)).toBe(true);
    expect(cov.entries[0]?.leadTime?.weeks).toBe(26);
    expect(cov.entries[1]?.leadTime?.weeks).toBe(20);
  });

  it("clears longLeadWithoutSubmittal once an approved substitution (divergence) covers the type", () => {
    let m = fixtureModel();
    m = run(m, {
      type: "record_divergence",
      divergenceId: "DIV-CDU",
      designBasis: { typeIds: ["t.cdu"] },
      approvedProduct: { label: "Alternate 600 kW CDU" },
      notes: "Approved equal.",
    }, REVIEWER);
    const cov = submittalCoverage(m.elements, { typeIds: ["t.cdu"] }, { longLeadOverWeeks: 12 });
    expect(cov.longLeadWithoutSubmittal).toEqual([]);
    expect(cov.longLeadOpen).toEqual([]);
    expect(cov.entries[0]).toMatchObject({ covered: "divergence", approved: true, longLead: true });
  });

  it("refuses a negative or non-finite longLeadOverWeeks threshold", () => {
    const m = fixtureModel();
    expect(() => submittalCoverage(m.elements, { typeIds: ["t.cdu"] }, { longLeadOverWeeks: -1 })).toThrow(/0 or more/);
    expect(() => submittalCoverage(m.elements, { typeIds: ["t.cdu"] }, { longLeadOverWeeks: Number.NaN })).toThrow(/0 or more/);
  });
});

describe("live submittal coverage schedule template (#2303 step 1)", () => {
  it("renders live rows matching submittalCoverage, including long-lead urgency flags", () => {
    const m = fixtureModel();
    const def = submittalCoverageScheduleDefinition({
      typeIds: ["t.crah", "t.cdu", "t.chiller", "t.pump"],
      longLeadOverWeeks: 12,
    });
    const rows = readGridRows(m, def);
    expect(rows).toEqual([
      {
        family: "Air handler",
        type: "300 kW",
        count: 2,
        status: "SUBMITTED, APPROVED",
        refs: "SUB-01 Rev 0: Approved",
        leadWeeks: 26,
        longLead: "LONG LEAD",
      },
      {
        family: "Air-cooled chiller",
        type: "1200 kW",
        count: 1,
        status: "SUBMITTED, OPEN",
        refs: "SUB-02 Rev 1: Waiting for review",
        leadWeeks: 32,
        longLead: "LONG LEAD — OPEN",
      },
      {
        family: "Circulating pump",
        type: "Inline",
        count: 1,
        status: "NOT SUBMITTED",
        refs: null,
        leadWeeks: 8,
        longLead: "",
      },
      {
        family: "Cooling distribution unit",
        type: "600 kW",
        count: 1,
        status: "NOT SUBMITTED",
        refs: null,
        leadWeeks: 20,
        longLead: "LONG LEAD — NO SUBMITTAL",
      },
    ]);
    // Paper table lays out cleanly with every column.
    const paper = scheduleV2Paper(m, def);
    expect(paper.kind).toBe("list");
    expect(paper.table.size.x).toBeGreaterThan(200);
  });

  it("updates live when a submittal is added and then approved", () => {
    const def = submittalCoverageScheduleDefinition({ typeIds: ["t.cdu"], longLeadOverWeeks: 12 });
    let m = fixtureModel();
    expect(readGridRows(m, def)[0]).toMatchObject({ status: "NOT SUBMITTED", longLead: "LONG LEAD — NO SUBMITTAL" });

    m = run(m, {
      type: "add_submittal",
      submittalId: "SUB-03",
      title: "SUB-03 — CDU",
      revision: "Rev 0",
      offeredFor: { typeIds: ["t.cdu"] },
      items: [{ id: "cdu", label: "CDU-1", offeredFor: { typeIds: ["t.cdu"] } }],
    });
    expect(readGridRows(m, def)[0]).toMatchObject({ status: "SUBMITTED, OPEN", refs: "SUB-03 Rev 0: Waiting for review", longLead: "LONG LEAD — OPEN" });

    m = run(m, { type: "review_submittal", submittalId: "SUB-03", itemId: "cdu", state: "approved_as_noted" }, REVIEWER);
    expect(readGridRows(m, def)[0]).toMatchObject({ status: "SUBMITTED, APPROVED", refs: "SUB-03 Rev 0: Approved as noted", longLead: "LONG LEAD" });
  });

  it("omits lead-time columns when longLeadOverWeeks is not given and validates options", () => {
    const def = submittalCoverageScheduleDefinition({ categories: ["mechanical_equipment"] });
    expect(def.columns.map((c) => c.id)).toEqual(["family", "type_name", "count", "submittal_status", "submittal_refs"]);
    expect(readGridRows(fixtureModel(), submittalCoverageScheduleDefinition({ typeIds: [] }))).toEqual([]);
    expect(() => submittalCoverageScheduleDefinition({ longLeadOverWeeks: -2 })).toThrow(/0 or more/);
    expect(() => submittalCoverageScheduleDefinition({ categories: ["boilers" as never] })).toThrow(/isn't a part category/);
  });
});
