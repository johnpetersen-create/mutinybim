/**
 * @jest-environment node
 *
 * #2285, second step: the long-lead timeline. Each long-lead type is set
 * against the dated 4D stage with the earliest planned start that holds one
 * of its parts; the order-by date is that start less the stored lead time.
 * A type in no stage, or only in undated stages, gets no dates and says why.
 * "Late" is only worked out against a status date the caller gives. The live
 * schedule template prints the same dates.
 */
import {
  DEFAULT_SETTINGS,
  type Revision,
  longLeadTimeline,
  longLeadTimelineScheduleDefinition,
  orderByDate,
  withLeadTime,
  LEAD_TIME_WEEKS_PARAM,
  type BimElement,
  type PartTypeDefinition,
} from "../src";
import { openScheduleWithFallback } from "../src/schedules/engine";

const typeOf = (familyName: string, typeName: string, typeValues: PartTypeDefinition["typeValues"] = {}): PartTypeDefinition => ({
  familyName,
  typeName,
  category: "electrical_equipment",
  typeParams: Object.keys(typeValues).map((name) => ({ name, label: name, kind: typeof typeValues[name] === "number" ? "number" : "text" })),
  typeValues,
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});

const typeEl = (id: string, definition: PartTypeDefinition) => ({ id, kind: "part_type", version: 0, authoredRev: {}, definition }) as unknown as BimElement;
const partEl = (id: string, typeId: string, stageId?: string) =>
  ({ id, kind: "part", version: 0, authoredRev: {}, typeId, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values: {}, ...(stageId ? { constructionStageId: stageId } : {}) }) as unknown as BimElement;
const stageEl = (id: string, name: string, order: number, plannedStart?: string, plannedFinish?: string) =>
  ({ id, kind: "construction_stage", version: 0, authoredRev: {}, stage: { name, order, ...(plannedStart ? { plannedStart } : {}), ...(plannedFinish ? { plannedFinish } : {}) } }) as unknown as BimElement;

const BOARD = withLeadTime(typeOf("Switchboard", "4000 A", { manufacturer: "Example Electric", model_number: "SB-4000" }), { weeks: 40, source: "Quote Q-1" });
const CRAH = withLeadTime(typeOf("CRAH", "30 ton"), { weeks: 26, source: "Quote Q-2" });
const UPS = withLeadTime(typeOf("UPS", "1000 kVA", { manufacturer: "Example Power" }), { weeks: 10, source: "Quote Q-3" });
const GEN = withLeadTime(typeOf("Generator", "2 MW", { manufacturer: "Example Gen" }), { weeks: 52, source: "Quote Q-4" });
const XFMR = withLeadTime(typeOf("Transformer", "2500 kVA", { manufacturer: "Example Xfmr" }), { weeks: 30, source: "Quote Q-5" });

function model(): Record<string, BimElement> {
  const els: BimElement[] = [
    stageEl("st.mep", "MEP rough-in", 2, "2027-03-01", "2027-06-30"),
    stageEl("st.early", "Early power", 1, "2027-01-04", "2027-02-26"),
    stageEl("st.future", "Future fit-out", 3),
    typeEl("t.board", BOARD),
    typeEl("t.crah", CRAH),
    typeEl("t.ups", UPS),
    typeEl("t.gen", GEN),
    typeEl("t.xfmr", XFMR),
    // Two boards in MEP, one in early power: the early stage needs it first.
    partEl("sb-1", "t.board", "st.mep"),
    partEl("sb-2", "t.board", "st.mep"),
    partEl("sb-3", "t.board", "st.early"),
    // One CRAH in MEP and one in no stage: the staged one sets the dates.
    partEl("crah-1", "t.crah", "st.mep"),
    partEl("crah-2", "t.crah"),
    // UPS is under the threshold: not on the timeline.
    partEl("ups-1", "t.ups", "st.early"),
    // Generator only in a stage with no planned start; transformer in none.
    partEl("gen-1", "t.gen", "st.future"),
    partEl("xf-1", "t.xfmr"),
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

describe("longLeadTimeline (#2285)", () => {
  it("sets each long-lead type against the first dated stage that needs it, with its order-by date", () => {
    const timeline = longLeadTimeline(model(), { longLeadOverWeeks: 12 });
    expect(timeline.rows.map((r) => [r.typeId, r.stage?.id ?? null, r.needBy, r.orderBy, r.undated])).toEqual([
      ["t.board", "st.early", "2027-01-04", "2026-03-30", null],
      ["t.crah", "st.mep", "2027-03-01", "2026-08-31", null],
      ["t.gen", null, null, null, "stage_undated"],
      ["t.xfmr", null, null, null, "no_stage"],
    ]);
    const board = timeline.rows[0]!;
    expect(board).toMatchObject({ label: "Switchboard: 4000 A", product: "Example Electric SB-4000", leadTime: { weeks: 40, source: "Quote Q-1" }, partIds: ["sb-1", "sb-2", "sb-3"], partsWithoutDate: [] });
    expect(timeline.rows[1]!.partsWithoutDate).toEqual(["crah-2"]);
    expect(timeline.rows.some((r) => r.typeId === "t.ups")).toBe(false);
    expect(timeline).toMatchObject({ longLeadOverWeeks: 12, statusDate: null, problems: [] });
    // Without a status date nothing is late: the clock is never read.
    expect(timeline.rows.every((r) => r.daysToOrder === null && r.late === false)).toBe(true);
  });

  it("works out days to order and late only against a status date the caller gives", () => {
    const timeline = longLeadTimeline(model(), { longLeadOverWeeks: 12, statusDate: "2026-06-01" });
    expect(timeline.rows.map((r) => [r.typeId, r.daysToOrder, r.late])).toEqual([
      ["t.board", -63, true],
      ["t.crah", 91, false],
      ["t.gen", null, false],
      ["t.xfmr", null, false],
    ]);
    expect(() => longLeadTimeline(model(), { longLeadOverWeeks: 12, statusDate: "June 1" })).toThrow(/YYYY-MM-DD/);
  });

  it("needs a threshold and uses only lead times stored with their source", () => {
    expect(() => longLeadTimeline(model(), {} as never)).toThrow(/0 or more/);
    const elements = model();
    elements["t.crah"] = typeEl("t.crah", { ...CRAH, typeValues: { [LEAD_TIME_WEEKS_PARAM]: 26 } });
    const timeline = longLeadTimeline(elements, { longLeadOverWeeks: 12, families: ["crah", "switchboard"] });
    expect(timeline.rows.map((r) => r.typeId)).toEqual(["t.board"]);
    expect(timeline.problems).toEqual([{ typeId: "t.crah", message: expect.stringMatching(/has no source/) }]);
  });

  it("counts order-by dates in calendar weeks", () => {
    expect(orderByDate("2027-01-04", 40)).toBe("2026-03-30");
    expect(orderByDate("2027-03-01", 1)).toBe("2027-02-22");
  });

  it("prints the same dates in a live schedule, one row per type and stage", () => {
    const elements = model();
    const state = { elements, connections: [], modelId: "timeline", revision: 1 as Revision, settings: DEFAULT_SETTINGS };
    const def = longLeadTimelineScheduleDefinition({ longLeadOverWeeks: 12 });
    expect(def.columns.map((c) => c.heading)).toEqual(["FAMILY", "TYPE", "PRODUCT", "LEAD TIME (WK)", "LEAD TIME SOURCE", "4D STAGE", "NEED BY (STAGE START)", "ORDER BY", "COUNT"]);
    const grid = openScheduleWithFallback(state, def, { viewId: "v", revision: state.revision }).rows();
    const col = (id: string) => {
      const c = grid.values.get(id);
      return c?.type === "text" ? [...c.values] : [];
    };
    const ids = grid.rowElementIds?.map((r) => [...r].sort().join(","));
    // UPS (10 weeks) is not listed. Rows with no order-by date print first, so they are not missed; then the earliest order-by date.
    expect(ids).toEqual(["crah-2", "gen-1", "xf-1", "sb-3", "sb-1,sb-2", "crah-1"]);
    expect(col("lead_order_by").slice(3)).toEqual(["2026-03-30", "2026-05-25", "2026-08-31"]);
    expect(col("stage_need_by").slice(3)).toEqual(["2027-01-04", "2027-03-01", "2027-03-01"]);
    expect(col("construction_stage_name").slice(3)).toEqual(["Early power", "MEP rough-in", "MEP rough-in"]);
    expect(col("lead_order_by").slice(0, 3).every((v) => v === "" || v === null)).toBe(true);
    expect(() => longLeadTimelineScheduleDefinition({ longLeadOverWeeks: Number.NaN })).toThrow(/0 or more/);
  });

  it("refreshes a live grid across the threshold, stage rescheduling and source removal", () => {
    const base = model();
    const state = (elements: typeof base) => ({ elements, connections: [], modelId: "timeline", revision: 1 as Revision, settings: DEFAULT_SETTINGS });
    const def = longLeadTimelineScheduleDefinition({ longLeadOverWeeks: 12, families: ["ups"] });
    const session = openScheduleWithFallback(state(base), def, { viewId: "v", revision: 1 as Revision });
    const dates = () => {
      const grid = session.rows();
      const order = grid.values.get("lead_order_by");
      return grid.rowElementIds?.map((ids, i) => [ids, order?.type === "text" ? order.values[i] : null]);
    };
    expect(dates()).toEqual([]);
    const delayed = { ...base, "t.ups": typeEl("t.ups", withLeadTime(UPS, { weeks: 30, source: "Revised quote" })) };
    session.apply({ model: state(delayed), revision: 2, changedIds: ["t.ups"] });
    expect(dates()).toEqual([[["ups-1"], "2026-06-08"]]);
    const shifted = { ...delayed, "st.early": stageEl("st.early", "Early power", 1, "2027-01-11", "2027-02-26") };
    session.apply({ model: state(shifted), revision: 3, changedIds: ["st.early"] });
    expect(dates()).toEqual([[["ups-1"], "2026-06-15"]]);
    const unquoted = { ...shifted, "t.ups": typeEl("t.ups", { ...UPS, typeValues: { [LEAD_TIME_WEEKS_PARAM]: 30 } }) };
    session.apply({ model: state(unquoted), revision: 4, changedIds: ["t.ups"] });
    expect(dates()).toEqual([]);
    session.apply({ model: state(shifted), revision: 5, changedIds: ["t.ups"] });
    expect(dates()).toEqual([[["ups-1"], "2026-06-15"]]);
    session.apply({ model: state(base), revision: 6, changedIds: ["t.ups", "st.early"] });
    expect(dates()).toEqual([]);
  });

  it("readmits an excluded row when only its stage acquires a planned start", () => {
    const base = model();
    const state = { elements: base, connections: [], modelId: "timeline", revision: 1 as Revision, settings: DEFAULT_SETTINGS };
    const def = longLeadTimelineScheduleDefinition({ longLeadOverWeeks: 12, families: ["Generator"] });
    const session = openScheduleWithFallback(state, {
      ...def, filters: [...def.filters, { path: "stage_need_by", op: "present" }],
    }, { viewId: "v", revision: 1 as Revision });
    expect(session.rows().rowElementIds).toEqual([]);
    const elements = { ...base, "st.future": stageEl("st.future", "Future fit-out", 3, "2028-02-29", "2028-03-31") };
    session.apply({ model: { ...state, elements }, revision: 2, changedIds: ["st.future"] });
    expect(session.rows().rowElementIds).toEqual([["gen-1"]]);
    const order = session.rows().values.get("lead_order_by");
    expect(order?.type === "text" && order.values[0]).toBe("2027-03-02");
  });
});
