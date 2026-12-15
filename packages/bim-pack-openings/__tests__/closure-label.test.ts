/** @jest-environment node */
/**
 * Idea #358: one shape for a closure's rating label and its door-schedule cells, so a rolling, sliding or hinged door
 * is read the same way, and the same rating rule checks it. The read adds no rule and saves nothing. All values are
 * made up and are not compliance guidance.
 */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { CLOSURE_SCHEDULE_COLUMNS, DOOR_SCHEDULE, OPENINGS_READS, OPENINGS_SCRIPT_ENTRIES, RULE_IDS, closureLabelOf, openings, openingsShowcaseCommands } from "../src";
import { saveTable } from "./fixtures/rating-table";
import { apply, door, emptyModel, level, openingsSet, saveSet, setValues, wall } from "./helpers/model";

const set = openingsSet();
const R = RULE_IDS;

/** One door D-1 in a 1-hour wall W-1, with a closer-and-latch set, the test-only rating table and the given values. */
function oneDoor(values: Record<string, unknown>): ModelState {
  return apply(set, emptyModel("openings-closure-label"), [
    level,
    wall("W-1", 0, { values: { "arch.fire_resistance": 1 } }),
    door("D-1", "W-1", values),
    saveSet("HW-1"),
    setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
    saveTable(),
  ]);
}

const labelOf = (m: ModelState, id = "D-1") => withPackSet(set, () => closureLabelOf(m.elements, m.elements[id] as BimElement));
const ratingFindings = (m: ModelState) => runPackLint(m, set).filter((f) => f.rule === R.doorRatingMismatch && f.elementIds.includes("D-1"));
const read = (m: ModelState, input: unknown) => withPackSet(set, () => OPENINGS_READS.find((r) => r.id === "openings.closure_label")!.run(m, input));

describe("a closure's kind comes from the door's operation", () => {
  it.each([
    [undefined, "hinged", null],
    ["SINGLE_SWING_LEFT", "hinged", "SINGLE_SWING_LEFT"],
    ["double_swing_right", "hinged", "DOUBLE_SWING_RIGHT"],
    ["ROLLINGUP", "rolling", "ROLLINGUP"],
    ["SLIDING_TO_LEFT", "sliding", "SLIDING_TO_LEFT"],
    ["DOUBLE_DOOR_SLIDING", "sliding", "DOUBLE_DOOR_SLIDING"],
    ["DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_LEFT", "hinged", "DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_LEFT"],
    ["NOT_A_SWING", "other", "NOT_A_SWING"],
    ["DOUBLE_DOOR_SLIDING_UNKNOWN", "other", "DOUBLE_DOOR_SLIDING_UNKNOWN"],
    ["REVOLVING", "other", "REVOLVING"],
  ])("%j reads as %s", (op, closure, operation) => {
    const label = labelOf(oneDoor(op === undefined ? {} : { "architecture.door_operation": op }));
    expect(label).toMatchObject({ elementId: "D-1", closure, operation, hostId: "W-1" });
  });

  // Review (#994): an operation stored as a number or a flag isn't one. The operation and exit checks leave it
  // unchecked, so the label says it can't be read instead of taking it for a default swing.
  it.each([
    [7, "7"],
    [true, "true"],
  ])("an operation stored as %j can't be read, so the closure isn't called hinged", (op, raw) => {
    const label = labelOf(oneDoor({ "architecture.door_operation": op }));
    expect(label).toMatchObject({ elementId: "D-1", closure: "unreadable", operation: null, hostId: "W-1" });
    expect(label?.schedule.swing).toBe(`unreadable (${raw})`);
  });

  it("a door with no operation stored is still a hinged door with a blank operation cell", () => {
    const label = labelOf(oneDoor({}));
    expect(label).toMatchObject({ closure: "hinged", operation: null });
    expect(label?.schedule.swing).toBe("");
  });

  it("the script read and reference distinguish unreadable operations from a missing operation", () => {
    const entry = OPENINGS_SCRIPT_ENTRIES.find((e) => e.name === "openings.closureLabel");
    expect(entry?.signature).toContain('"unreadable"');
    expect(entry?.summary).toContain("unreadable");
    expect(read(oneDoor({ "architecture.door_operation": false }), { elementId: "D-1" })).toMatchObject({
      closure: "unreadable", operation: null, schedule: { swing: "unreadable (false)" },
    });
  });
});

describe("the rating label is the rating rule's own reading", () => {
  it("a rated rolling door gives the rating kind's words, in the schedule's RATING cell", () => {
    const label = labelOf(oneDoor({ "architecture.door_operation": "ROLLINGUP", "arch.fire_rating": "45 min" }));
    expect(label?.rating).toEqual({ s: "rated", hours: 0.75, text: "45-minute" });
    expect(label?.schedule.fire_rating).toBe("45-minute");
  });

  it("keeps a door marked NR apart from one with no rating written (idea 229)", () => {
    expect(labelOf(oneDoor({ "architecture.door_operation": "ROLLINGUP", "arch.fire_rating": "NR" }))?.rating).toEqual({ s: "unrated", marked: "NR" });
    expect(labelOf(oneDoor({ "architecture.door_operation": "ROLLINGUP", "arch.fire_rating": "NR" }))?.schedule.fire_rating).toBe("NR");
    const blank = labelOf(oneDoor({ "architecture.door_operation": "ROLLINGUP" }));
    expect(blank?.rating).toEqual({ s: "unrated" });
    expect(blank?.schedule.fire_rating).toBe("");
  });

  it("an annotation that doesn't read as a rating is unreadable, never a duration", () => {
    const label = labelOf(oneDoor({ "architecture.door_operation": "ROLLINGUP", "arch.fire_rating": "not rated" }));
    expect(label?.rating).toEqual({ s: "unreadable", raw: "not rated" });
    expect(label?.schedule.fire_rating).toBe("unreadable (not rated)");
  });

  it("the same rule checks a rolling door and a hinged door in the same wall, in the same words", () => {
    for (const op of ["ROLLINGUP", "SINGLE_SWING_LEFT"]) {
      expect(ratingFindings(oneDoor({ "architecture.door_operation": op, "arch.fire_rating": "45 min" }))).toEqual([]);
      const low = ratingFindings(oneDoor({ "architecture.door_operation": op, "arch.fire_rating": "20 min" }));
      expect([op, low.map((f) => [f.severity, f.message])]).toEqual([op, [["error", "D-1: rated 20-minute, below the 36-minute that wall W-1 (1-hour) needs (Test-only rating table)."]]]);
    }
  });
});

describe("the schedule cells use the door hardware schedule's own columns", () => {
  it("every cell is a column of that schedule", () => {
    const ids = DOOR_SCHEDULE.item.definition.columns.map((c) => c.id);
    for (const col of CLOSURE_SCHEDULE_COLUMNS) expect(ids).toContain(col);
  });

  it("fills mark, operation, hardware set and exit designation as stored", () => {
    const label = labelOf(oneDoor({ "architecture.door_operation": "ROLLINGUP", "openings.egress_door": "NO" }));
    expect(label?.schedule).toEqual({ mark: "D-1", fire_rating: "", swing: "ROLLINGUP", "openings.hardware_set": "HW-1", "openings.egress_door": "NO" });
  });
});

describe("the openings.closure_label read", () => {
  const m = oneDoor({ "architecture.door_operation": "ROLLINGUP", "arch.fire_rating": "45 min" });

  it("gives the label for a door, and says why for an element that isn't one", () => {
    expect(read(m, { elementId: "D-1" })).toMatchObject({ elementId: "D-1", closure: "rolling" });
    expect(read(m, { elementId: "W-1" })).toEqual({ elementId: "W-1", label: null, why: "W-1 isn't a door" });
  });

  it("refuses an id it can't see, naming both reasons, and a bad input in words", () => {
    expect(read(m, { elementId: "D-9" })).toEqual({ refused: expect.stringContaining('Element D-9 isn\'t in what this script reads (add "opening" to reads.kinds, or the id to reads.ids)') });
    expect(read(m, {})).toEqual({ refused: expect.stringContaining("openings.closure_label input") });
  });

  it("saves nothing and returns a detached value", () => {
    const before = JSON.stringify(m);
    const label = withPackSet(set, () => openings.closureLabel(m, "D-1"));
    (label as { closure: string }).closure = "changed";
    expect(withPackSet(set, () => openings.closureLabel(m, "D-1"))?.closure).toBe("rolling");
    expect(JSON.stringify(m)).toBe(before);
  });
});

describe("the Showcase's rolling door", () => {
  it("OP-5 rolls in the 1-hour wall and passes the same rating rule as the hinged doors", () => {
    const base = apply(set, emptyModel("openings-closure-showcase"), [level]);
    const m = apply(set, base, openingsShowcaseCommands({ levelId: "L1", elements: base.elements }));
    expect(labelOf(m, "op-door-5")).toMatchObject({ closure: "rolling", hostId: "op-wall", rating: { s: "rated", hours: 0.75 } });
    // The rating passes. The only finding is that pair hardware and leaf closing aren't checked: "ROLLINGUP" doesn't
    // say how many leaves the door has.
    const found = runPackLint(m, set).filter((f) => f.elementIds.includes("op-door-5"));
    expect(found.map((f) => [f.rule, f.severity])).toEqual([[R.operationNotChecked, "info"]]);
  });
});
