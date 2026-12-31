/**
 * @jest-environment node
 *
 * Trade-neutral integer spreading over construction stages' planned calendar months.
 */
import {
  DEFAULT_SETTINGS,
  addCalendarMonths,
  apportionInteger,
  calendarMonthFromIndex,
  calendarMonthIndex,
  calendarMonthOf,
  calendarMonthsBetween,
  executeCommand,
  isCalendarMonth,
  spreadIntegerEvenly,
  spreadOverStageDates,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "../src";

function stageModel(): ModelState {
  let m: ModelState = { modelId: "stage-spread-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (c: Record<string, unknown>) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c as unknown as Command));
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
  };
  run({ type: "add_construction_stage", stageId: "st-1", name: "Stage 1", order: 1, plannedStart: "2027-01-01", plannedFinish: "2027-03-31" });
  run({ type: "add_construction_stage", stageId: "st-2", name: "Stage 2", order: 2, plannedStart: "2027-05-01", plannedFinish: "2027-06-30" });
  run({ type: "add_construction_stage", stageId: "st-undated", name: "Stage Undated", order: 3 });
  return m;
}

describe("calendar month helpers and integer apportionment", () => {
  it("validates, indexes, shifts and enumerates calendar months", () => {
    expect(isCalendarMonth("2027-01")).toBe(true);
    expect(isCalendarMonth("2027-12")).toBe(true);
    expect(isCalendarMonth("2027-00")).toBe(false);
    expect(isCalendarMonth("2027-13")).toBe(false);
    expect(isCalendarMonth("2027-01-01")).toBe(false);

    expect(calendarMonthOf("2027-03-15")).toBe("2027-03");
    expect(() => calendarMonthOf("2027-02-30")).toThrow(/not a valid calendar date/);

    const idx = calendarMonthIndex("2027-12");
    expect(calendarMonthFromIndex(idx)).toBe("2027-12");
    expect(addCalendarMonths("2027-12", 1)).toBe("2028-01");
    expect(addCalendarMonths("2027-01", -1)).toBe("2026-12");
    expect(calendarMonthsBetween("2027-01-01", "2027-12-31")).toHaveLength(12);
    expect(calendarMonthsBetween("2027-01-01", "2028-12-31")).toHaveLength(24);
    expect(calendarMonthsBetween("2027-06-15", "2027-06-15")).toEqual(["2027-06"]);
    expect(() => calendarMonthsBetween("2027-05-01", "2027-04-30")).toThrow(/cannot be after/);
  });

  it("spreads integers evenly and by weight with exact conservation", () => {
    expect(spreadIntegerEvenly(100, 3)).toEqual([34, 33, 33]);
    expect(spreadIntegerEvenly(-100, 3)).toEqual([-34, -33, -33]);
    expect(spreadIntegerEvenly(0, 4)).toEqual([0, 0, 0, 0]);
    expect(spreadIntegerEvenly(100, 6)).toEqual([17, 17, 17, 17, 16, 16]);

    // Odd prime totals over 7 and 13 slots always reconcile to the exact total.
    for (const total of [1, 7, 100_000_001, -999_999_997, 0]) {
      for (const n of [1, 3, 7, 12, 13, 24]) {
        const parts = spreadIntegerEvenly(total, n);
        expect(parts).toHaveLength(n);
        expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      }
    }

    const weighted = apportionInteger(100, [1, 1, 1]);
    expect(weighted).toEqual([34, 33, 33]);
    const skewed = apportionInteger(1000, [1, 2, 5]);
    expect(skewed).toEqual([125, 250, 625]);
    expect(apportionInteger(10, [0, 0, 0])).toEqual([4, 3, 3]);
    expect(() => apportionInteger(10.5, [1, 1])).toThrow(/safe integer/);
    expect(() => apportionInteger(10, [-1, 2])).toThrow(/non-negative/);
  });
});

describe("spreadOverStageDates", () => {
  const model = stageModel();

  it("spreads stage totals across planned months with contiguous gap months and exact sums", () => {
    const res = spreadOverStageDates(model.elements, [
      { stageId: "st-1", total: 100 },
      { stageId: "st-2", total: 51 },
    ]);
    expect(res.unscheduled).toEqual([]);
    expect(res.months).toEqual(["2027-01", "2027-02", "2027-03", "2027-04", "2027-05", "2027-06"]);
    expect(res.totalsByMonth).toEqual([
      { month: "2027-01", value: 34 },
      { month: "2027-02", value: 33 },
      { month: "2027-03", value: 33 },
      { month: "2027-04", value: 0 },
      { month: "2027-05", value: 26 },
      { month: "2027-06", value: 25 },
    ]);
    expect(res.totalsByMonth.reduce((s, r) => s + r.value, 0)).toBe(151);
    expect(res.byStage.every((s) => s.dateSource === "model")).toBe(true);
  });

  it("reports undated stages with non-zero totals without guessing, ignores zero-total undated stages, and accepts overrides", () => {
    const missing = spreadOverStageDates(model.elements, [
      { stageId: "st-1", total: 300 },
      { stageId: "st-undated", total: 500 },
      { stageId: "unstaged", total: 200 },
      { stageId: "ghost-stage", total: 100 },
      { stageId: "zero-undated", total: 0 },
    ]);
    expect(missing.unscheduled).toEqual([
      { stageId: "st-undated", stageName: "Stage Undated", total: 500, reason: "missing_planned_dates" },
      { stageId: "unstaged", stageName: "Unstaged", total: 200, reason: "unstaged" },
      { stageId: "ghost-stage", stageName: "ghost-stage", total: 100, reason: "missing_stage_record" },
    ]);

    const overridden = spreadOverStageDates(
      model.elements,
      [
        { stageId: "st-undated", total: 500 },
        { stageId: "unstaged", total: 200 },
      ],
      {
        "st-undated": { start: "2027-02-01", finish: "2027-03-31" },
        unstaged: { start: "2027-03-01", finish: "2027-03-31" },
      },
    );
    expect(overridden.unscheduled).toEqual([]);
    expect(overridden.byStage.every((s) => s.dateSource === "override")).toBe(true);
    expect(overridden.totalsByMonth).toEqual([
      { month: "2027-02", value: 250 },
      { month: "2027-03", value: 450 },
    ]);
  });

  it("refuses malformed date overrides and duplicate stage items", () => {
    expect(() =>
      spreadOverStageDates(model.elements, [{ stageId: "st-1", total: 10 }], {
        "st-1": { start: "2027-04-01", finish: "2027-03-01" },
      }),
    ).toThrow(/start.*after finish/);
    expect(() =>
      spreadOverStageDates(model.elements, [
        { stageId: "st-1", total: 10 },
        { stageId: "st-1", total: 20 },
      ]),
    ).toThrow(/Duplicate stage/);
  });
});
