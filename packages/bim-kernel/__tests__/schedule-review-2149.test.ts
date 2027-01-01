/**
 * @jest-environment node
 *
 * #2149: each printed schedule cell held against the value its element stores. The doors and the rating column are the
 * Architecture add-on's own, so the cells are the ones a sheet prints. A value worked out from geometry is never
 * counted as agreeing, and a value the review can't read back is never called wrong.
 */
import { DEFAULT_SETTINGS, commandSchema, executeCommand, reviewSchedule, reviewSchedules, withUpgradePolicy, type ModelState, type ScheduleDefinitionV2 } from "../src";

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`);
  return r.model;
}

const field = (path: string, heading: string) => ({ id: path, kind: "field" as const, path, heading });
const DOORS: ScheduleDefinitionV2 = {
  name: "Doors", source: { kind: "classes", classes: ["arch.door"], includeSubclasses: true },
  columns: [field("mark", "MARK"), field("width", "WIDTH"), field("fire_rating", "RATING"), { id: "twice", kind: "formula", heading: "TWICE", expression: "2 * {width}" }],
  filters: [], sort: [{ path: "mark", direction: "asc" }], groups: [], grandTotals: false, itemize: true, presentation: { kind: "list" }, display: { textSizeMm: 2.5, emptyText: "NONE" },
};

/** Doors D1, D2 … in one wall, each with the values given. */
function doors(values: readonly (Record<string, unknown> | null)[]): ModelState {
  let m = { modelId: "schedule-review", revision: 0, elements: {}, connections: [], settings: DEFAULT_SETTINGS } as unknown as ModelState;
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 20_000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 150 } });
  values.forEach((v, i) => {
    m = run(m, { type: "create_hosted", elementId: `d${i + 1}`, kind: "opening", openingType: "door", hostId: "wall", s: 1500 + 2000 * i, side: 1, mark: `D${i + 1}`, size: { widthMm: 914.4, heightMm: 2133.6 }, ...(v ? { values: v } : {}) });
  });
  return run(m, { type: "create_view", viewId: "sched", name: "Doors", viewType: "schedule", props: { scheduleV2: DOORS } });
}
const review = (m: ModelState) => {
  const r = reviewSchedule(m, "sched");
  if (!r) throw new Error("no review");
  expect(r.checked + r.unchecked + r.blank).toBe(r.rows * 4); // every cell is counted once
  return r;
};
const found = (m: ModelState) => review(m).findings.map((f) => [f.kind, f.column, f.elementIds, f.printed, f.stored]);

describe("a printed schedule held against the model", () => {
  it("counts cells that say what is stored, and never counts a worked-out column as agreeing", () => {
    // The mark and width of each door, and the two ratings however they are written.
    expect(review(doors([{ "arch.fire_rating": "45 min" }, { "arch.fire_rating": "1-1/2 hr" }]))).toMatchObject({ rows: 2, checked: 6, agree: 6, unchecked: 2, blank: 0, findings: [] });
  });

  it("tells a stored value the schedule doesn't print from one nobody stored", () => {
    // The rating column prefers a number of hours to typed text, so D2's 90 minutes never reach the sheet.
    const m = doors([{ "arch.fire_rating": "45 min" }, { "arch.fire_rating": "90 min", "arch.fire_resistance": 0.75 }, null, null]);
    expect(found(m)).toEqual([["not_printed", "RATING", ["d2"], "45-minute", "90 min"], ["not_stored", "RATING", ["d3", "d4"], "", ""]]);
    expect(review(m).findings.map((f) => f.message)).toEqual([
      "Doors, RATING: D2 stores arch.fire_rating = 90 min, but the schedule prints 45-minute.",
      'Doors, RATING: blank for D3, D4. Nothing stores "fire_rating" there.',
    ]);
  });

  it("reports a column nobody filled once, not once per door", () => {
    expect(found(doors([null, null, null]))).toEqual([["empty_column", "RATING", [], "", ""]]);
  });

  it("asks which governs when a door's own value differs from its type's, and not when it only repeats it", () => {
    let m = doors([{ "arch.fire_rating": "90 min" }, { "arch.fire_rating": "45-minute" }, null]);
    m = run(m, { type: "create_element_type", typeId: "t45", name: "45-minute door", forKinds: ["opening"], values: { "arch.fire_rating": "45 min" } });
    m = run(m, { type: "set_element_type", elementIds: ["d1", "d2", "d3"], typeId: "t45" });
    const r = review(m);
    expect(r.findings.map((f) => [f.kind, f.elementIds, f.stored])).toEqual([["differs_from_type", ["d1"], "90 min"]]);
    expect(r).toMatchObject({ checked: 9, agree: 9 }); // D3 prints its type's rating
  });

  it("lets a blank cell stand for a door stored as not rated, and reads a value printed with a note", () => {
    expect(found(doors([{ "arch.fire_rating": "45 min" }, { "arch.fire_rating": "NR" }, { "arch.fire_rating": "B-label" }]))).toEqual([]);
  });

  it("does not call a cell wrong when it can't tell which stored value the column reads", () => {
    // `width` is the door's own size. A pack value that happens to end in the same word is not that column's.
    expect(found(doors([{ "arch.fire_rating": "45 min", "vendor.width": 700 }]))).toEqual([]);
  });

  it("ignores another pack's key that ends in the same word, whatever it stores", () => {
    const rating = (...values: Record<string, unknown>[]) => found(doors(values)).filter(([, column]) => column === "RATING");
    // The rating column doesn't read vendor.fire_rating, so its blank cells are right.
    expect(rating({ "vendor.fire_rating": "90 min" })).toEqual([]);
    expect(review(doors([{ "vendor.fire_rating": "90 min" }]))).toMatchObject({ checked: 2, agree: 2, unchecked: 2, blank: 0 });
    // One row where both say the same proves nothing about the next, whichever key comes first.
    expect(rating({ "vendor.fire_rating": "45 min", "arch.fire_rating": "45 min" }, { "vendor.fire_rating": "90 min", "arch.fire_rating": "45 min" })).toEqual([]);
    expect(rating({ "vendor.fire_rating": "45 min", "arch.fire_rating": "45 min" }, { "vendor.fire_rating": "45 min" })).toEqual([]);
    // The one the column does read is still held against the cell.
    expect(rating({ "arch.fire_rating": "45 min" }, { "vendor.fire_rating": "45 min", "arch.fire_rating": "90 min", "arch.fire_resistance": 0.75 })).toEqual([["not_printed", "RATING", ["d2"], "45-minute", "90 min"]]);
  });

  it("doesn't ask about a difference from the type in a key the column doesn't read", () => {
    let m = doors([{ "arch.fire_rating": "45 min", "vendor.fire_rating": "90 min" }]);
    m = run(m, { type: "create_element_type", typeId: "t", name: "Door", forKinds: ["opening"], values: { "vendor.fire_rating": "20 min" } });
    m = run(m, { type: "set_element_type", elementIds: ["d1"], typeId: "t" });
    expect(found(m)).toEqual([]);
  });

  it("reviews the schedules on the sheets named, and skips views that print no list", () => {
    let m = doors([null]);
    m = run(m, { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1" } });
    m = run(m, { type: "create_sheet", sheetId: "s1", number: "A-601", name: "Schedules" });
    expect(reviewSchedule(m, "plan")).toBeNull();
    expect(reviewSchedules(m).map((r) => r.scheduleId)).toEqual(["sched"]);
    expect(reviewSchedules(m, { sheetIds: ["s1"] })).toEqual([]);
    m = run(m, { type: "place_viewport", viewportId: "vp", sheetId: "s1", viewId: "sched", center: { x: 200, y: 200 } });
    expect(reviewSchedules(m, { sheetIds: ["s1"] }).map((r) => r.scheduleId)).toEqual(["sched"]);
  });
});
