/**
 * @jest-environment node
 *
 * The bill of materials is what the job buys. Three equal air handlers and
 * three equal 10 m ducts, of which the job builds one each: one stays from
 * before the job, one is demolished. The bill, its live schedules, the
 * long-lead timeline and the workbook all read one air handler and 10 m.
 */
import {
  DEFAULT_SETTINGS,
  assetRegister,
  billOfMaterials,
  billOfMaterialsScheduleDefinition,
  executeCommand,
  longLeadTimeline,
  longLeadTimelineScheduleDefinition,
  runBillOfMaterialsScheduleDefinition,
  runProductValues,
  withLeadTime,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
  type ScheduleDefinitionV2,
} from "../src";
import { systemRunFields } from "../src/fields/providers/system-run-fields";
import { freezeElements } from "../src/store";
import { buildBomWorkbook } from "../src/export/bom-workbook";
import { openScheduleWithFallback } from "../src/schedules/engine";

const AIR_HANDLER = {
  familyName: "Air handler", typeName: "10 ton", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "test" },
} as unknown as PartTypeDefinition;
const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const part = (id: string, x: number, stage: string) =>
  el({ id, kind: "part", typeId: "t", levelId: "L1", position: { x, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: id, values: {}, constructionStageId: stage });
// Square ducts of 12, 18 and 24 inches, 10 m long each.
const duct = (id: string, x: number, inches: number, stage: string) =>
  el({
    id, kind: "run_segment", domain: "duct", systemId: "sys", levelId: "L1", start: { x, y: 0, z: 3000 }, end: { x: x + 10_000, y: 0, z: 3000 },
    size: { shape: "rect", width: inches * 25.4, height: inches * 25.4 }, links: {}, branches: [], flow: 0, constructionStageId: stage,
  });
const stage = (id: string, name: string, order: number, plannedStart: string) => el({ id, kind: "construction_stage", stage: { name, order, plannedStart } });

function apply(model: ModelState, command: Record<string, unknown>): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command as unknown as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

/** Everything new: what is on the drawings before anyone says what was there. */
function allNew(): ModelState {
  const els = [
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "t", kind: "part_type", definition: withLeadTime(AIR_HANDLER, { weeks: 30, source: "Quote Q-1" }) }),
    el({ id: "sys", kind: "mep_system", name: "Supply air 1", systemKind: "supply_air", domain: "duct", values: runProductValues({ manufacturer: "Example Duct Co", leadTime: { weeks: 20, source: "Quote D-1" } }) }),
    stage("early", "Early work", 1, "2027-01-04"),
    stage("fit", "Fit-out", 2, "2027-06-07"),
    part("new", 0, "fit"), part("stays", 5_000, "early"), part("goes", 10_000, "early"),
    duct("d-new", 0, 12, "fit"), duct("d-stays", 20_000, 18, "early"), duct("d-goes", 40_000, 24, "early"),
  ];
  return { modelId: "renovation", revision: 0 as Revision, elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
}

function renovation(): ModelState {
  const existing = apply(allNew(), { type: "set_element_phases", ids: ["stays", "goes", "d-stays", "d-goes"], phaseCreated: "phase-existing" });
  return apply(existing, { type: "set_element_phases", ids: ["goes", "d-goes"], phaseDemolished: "phase-new" });
}

const open = (model: ModelState, def: ScheduleDefinitionV2) => openScheduleWithFallback(model, def, { viewId: "v", revision: model.revision });
const members = (model: ModelState, def: ScheduleDefinitionV2) => open(model, def).rows().rowElementIds?.map((ids) => [...ids].sort());
const column = (model: ModelState, def: ScheduleDefinitionV2, id: string) => {
  const c = open(model, def).rows().values.get(id);
  return c && "values" in c ? [...(c.values as Iterable<unknown>)] : c;
};

describe("a bill of materials over existing work", () => {
  it("shares one measurement across rows without mixing new-work and whole-system totals", () => {
    const elements = freezeElements(renovation().elements);
    const order = systemRunFields(elements, "sys", "new");
    expect(order).toEqual({ length: 10, sizes: '12"x12"' });
    expect(systemRunFields(elements, "sys")?.length).toBe(30);
    expect(systemRunFields(elements, "sys", "new")).toBe(order);
    expect(systemRunFields(freezeElements(allNew().elements), "sys", "new")?.length).toBe(30);
  });

  it("counts only what the job builds, and names what was already there", () => {
    const bill = billOfMaterials(renovation().elements, { runs: {}, longLeadOverWeeks: 12 });
    expect(bill.rows.map((r) => [r.label, r.quantity, r.partIds, r.longLead])).toEqual([["Air handler: 10 ton", 1, ["new"], true]]);
    expect(bill.runs.map((r) => [r.label, r.quantity, r.segmentIds, r.sizes.map((s) => s.size)])).toEqual([["Supply air 1", 10, ["d-new"], ['12"x12"']]]);
    expect(bill.existing).toEqual({ partIds: ["goes", "stays"], segmentIds: ["d-goes", "d-stays"] });
  });

  it("changes nothing for a job with no existing work", () => {
    const bill = billOfMaterials(allNew().elements, { runs: {} });
    expect(bill.rows.map((r) => r.quantity)).toEqual([3]);
    expect(bill.runs.map((r) => r.quantity)).toEqual([30]);
    expect(bill.existing).toEqual({ partIds: [], segmentIds: [] });
  });

  it("lists no row for a type or a system the job builds nothing of", () => {
    const m = apply(renovation(), { type: "set_element_phases", ids: ["new", "d-new"], phaseCreated: "phase-existing" });
    const bill = billOfMaterials(m.elements, { runs: {} });
    expect([bill.rows, bill.runs, bill.notSelected]).toEqual([[], [], []]);
    expect(members(m, billOfMaterialsScheduleDefinition())).toEqual([]);
    expect(open(m, runBillOfMaterialsScheduleDefinition()).rows().rowCount).toBe(0);
    expect(members(m, longLeadTimelineScheduleDefinition({ longLeadOverWeeks: 12, runs: {} }))).toEqual([]);
  });

  it("still buys what the job builds and then takes out", () => {
    const m = apply(renovation(), { type: "set_element_phases", ids: ["new", "d-new"], phaseDemolished: "phase-new" });
    const bill = billOfMaterials(m.elements, { runs: {} });
    expect([bill.rows[0]?.partIds, bill.runs[0]?.quantity]).toEqual([["new"], 10]);
  });

  it("leaves out only what the options cover", () => {
    const bill = billOfMaterials(renovation().elements, { families: ["Chiller"], runs: { systemKinds: ["return_air"] } });
    expect(bill.existing).toEqual({ partIds: [], segmentIds: [] });
  });

  it("reads a phase of the model's own by where it stands to Existing", () => {
    let m = apply(renovation(), { type: "create_phase", phaseId: "survey", name: "Earlier survey" });
    m = apply(m, { type: "set_element_phases", ids: ["new"], phaseCreated: "survey" });
    expect(members(m, billOfMaterialsScheduleDefinition())).toEqual([["new"]]);
    const session = open(m, billOfMaterialsScheduleDefinition());
    const phase = m.elements.survey as BimElement & { entry: Record<string, unknown> };
    m = { ...m, elements: { ...m.elements, survey: { ...phase, entry: { ...phase.entry, order: -5 } } as unknown as BimElement } };
    // Only the phase record changed, and an open schedule follows it.
    session.apply({ model: m, revision: 1, changedIds: ["survey"] });
    expect(session.rows().rowElementIds).toEqual([]);
    expect(billOfMaterials(m.elements).existing.partIds).toEqual(["goes", "new", "stays"]);
    expect(members(m, billOfMaterialsScheduleDefinition())).toEqual([]);
  });

  it("sets need dates by new work only", () => {
    const timeline = longLeadTimeline(renovation().elements, { longLeadOverWeeks: 12, runs: {} });
    // Fit-out starts 2027-06-07. The existing ones sit in a stage five months earlier.
    expect(timeline.rows.map((r) => [r.kind, r.needBy, r.quantity])).toEqual([["part", "2027-06-07", 1], ["run", "2027-06-07", 10]]);
  });

  it("prints the same rows in the live schedules", () => {
    const m = renovation();
    expect(members(m, billOfMaterialsScheduleDefinition())).toEqual([["new"]]);
    const runs = runBillOfMaterialsScheduleDefinition();
    expect([column(m, runs, "system_run_length"), column(m, runs, "system_run_sizes")]).toEqual([[10], ['12"x12"']]);
    expect(members(m, runBillOfMaterialsScheduleDefinition({ bySize: true }))).toEqual([["d-new"]]);
    expect(members(m, longLeadTimelineScheduleDefinition({ longLeadOverWeeks: 12 }))).toEqual([["new"]]);
    const timeline = longLeadTimelineScheduleDefinition({ longLeadOverWeeks: 12, runs: {} });
    expect(members(m, timeline)?.flat().sort()).toEqual(["d-new", "new"]);
    expect(column(m, timeline, "type_name")).toContain('12"x12"');
  });

  it("updates open schedules when a part or run becomes existing, and back", () => {
    const before = renovation();
    const after = apply(before, { type: "set_element_phases", ids: ["stays", "d-stays"], phaseCreated: "phase-new" });
    const parts = open(before, billOfMaterialsScheduleDefinition());
    const runs = open(before, runBillOfMaterialsScheduleDefinition());
    const read = () => {
      const length = runs.rows().values.get("system_run_length");
      return [parts.rows().rowElementIds?.flat().sort(), length && "values" in length ? [...(length.values as Iterable<unknown>)] : length];
    };
    expect(read()).toEqual([["new"], [10]]);
    parts.apply({ model: after, revision: 1, changedIds: ["stays"] });
    runs.apply({ model: after, revision: 1, changedIds: ["d-stays"] });
    expect(read()).toEqual([["new", "stays"], [20]]);
    parts.apply({ model: before, revision: 2, changedIds: ["stays"] });
    runs.apply({ model: before, revision: 2, changedIds: ["d-stays"] });
    expect(read()).toEqual([["new"], [10]]);
  });

  it("says in the workbook how much was left out", () => {
    const notes = (m: ModelState) => JSON.stringify(buildBomWorkbook(m, { includeRuns: true }).sheets);
    expect(notes(renovation())).toContain("There before the job, not listed: 2 parts and 2 run segments");
    expect(notes(allNew())).not.toContain("There before the job");
  });

  it("keeps every placed asset in the asset register, as before", () => {
    expect(assetRegister(renovation().elements, { includeProcurement: true }).rows.map((r) => [r.assetId, r.procurement?.leadTimeWeeks])).toEqual([["goes", 30], ["new", 30], ["stays", 30]]);
  });
});
