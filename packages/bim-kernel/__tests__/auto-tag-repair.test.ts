/**
 * #718: the repair pass of an auto-tag run. A tag with no clear spot may take
 * one held by up to two tags of the same run, when each of those has another
 * clear spot of its own. Boxes here are plain paper rectangles.
 */
import { RunTags, repairRun, type RunSlot } from "../src/annotation/auto-tag";

const box = (x: number, y = 0, w = 10, h = 4) => ({ itemId: "t", min: { x, y }, max: { x: x + w, y: y + h } });

/** The first pass: each slot in order takes its first clear spot no placed tag overlaps. */
function greedy(slots: readonly RunSlot[]): { at: Map<number, number>; ours: RunTags } {
  const at = new Map<number, number>();
  const ours = new RunTags();
  for (const s of slots) {
    const i = s.boxes.findIndex((b, k) => s.clear[k] && ours.hits(b).length === 0);
    if (i < 0) continue;
    at.set(s.order, i);
    ours.add(s.order, s.boxes[i]!);
  }
  return { at, ours };
}

describe("auto-tag repair pass", () => {
  it("moves the window mark aside so the fixture mark gets the only spot it has", () => {
    const window: RunSlot = { order: 0, boxes: [box(0), box(20)], clear: [true, true] };
    const fixture: RunSlot = { order: 1, boxes: [box(5), box(40)], clear: [true, false] };
    const { at, ours } = greedy([window, fixture]);
    expect([...at]).toEqual([[0, 0]]);
    expect(repairRun([window, fixture], at, ours)).toBe(1);
    expect([...at].sort()).toEqual([[0, 1], [1, 0]]);
    expect(ours.hits(box(-100, -100, 1000, 1000))).toEqual([0, 1]);
  });

  it("leaves both where they are when the one in the way has nowhere else to go", () => {
    const window: RunSlot = { order: 0, boxes: [box(0), box(20)], clear: [true, false] };
    const fixture: RunSlot = { order: 1, boxes: [box(5)], clear: [true] };
    const { at, ours } = greedy([window, fixture]);
    expect(repairRun([window, fixture], at, ours)).toBe(0);
    expect([...at]).toEqual([[0, 0]]);
  });

  it("leaves a placed tag alone when it belongs to no slot of the run", () => {
    const mark: RunSlot = { order: 1, boxes: [box(5), box(40)], clear: [true, true] };
    const ours = new RunTags();
    ours.add(7, box(0));
    const at = new Map<number, number>();
    expect(repairRun([mark], at, ours)).toBe(1);
    expect([...at]).toEqual([[1, 1]]);
    expect(ours.hits(box(0))).toEqual([7]);
  });

  it("never moves a tag onto another placed tag, and pushes at most two aside", () => {
    // a's only other spot is where c sits: a can't move, so b stays out.
    const a: RunSlot = { order: 0, boxes: [box(0), box(30)], clear: [true, true] };
    const c: RunSlot = { order: 1, boxes: [box(30)], clear: [true] };
    const b: RunSlot = { order: 2, boxes: [box(2)], clear: [true] };
    const first = greedy([a, c, b]);
    expect(repairRun([a, c, b], first.at, first.ours)).toBe(0);
    // Three tags under the one spot d has: past the cap, nothing moves.
    const row = [0, 1, 2].map((k): RunSlot => ({ order: k, boxes: [box(k * 4, 0, 4), box(k * 4, 20, 4)], clear: [true, true] }));
    const d: RunSlot = { order: 3, boxes: [box(0, 0, 12)], clear: [true] };
    const second = greedy([...row, d]);
    expect(repairRun([...row, d], second.at, second.ours)).toBe(0);
    expect([...second.at]).toEqual([[0, 0], [1, 0], [2, 0]]);
  });

  it("moves two at once when both are in the way, the same way every time", () => {
    const left: RunSlot = { order: 0, boxes: [box(0), box(0, 20)], clear: [true, true] };
    const right: RunSlot = { order: 1, boxes: [box(12), box(12, 20)], clear: [true, true] };
    const wide: RunSlot = { order: 2, boxes: [box(4, 0, 12)], clear: [true] };
    const runOnce = () => {
      const { at, ours } = greedy([left, right, wide]);
      repairRun([left, right, wide], at, ours);
      return [...at].sort();
    };
    expect(runOnce()).toEqual([[0, 1], [1, 1], [2, 0]]);
    expect(runOnce()).toEqual(runOnce());
  });

  it("never puts a second size tag on a straight run another piece's tag already covers", () => {
    // The first pass: the mark takes the near piece's only spot, so it goes untagged and the far
    // piece (same size, end to end) is tagged. Freeing that spot must not tag the near piece too.
    const key = (x0: number) => ({ label: '10"x8"', seg: { a: { x: x0, y: 0 }, b: { x: x0 + 10, y: 0 } } });
    const mark: RunSlot = { order: 0, boxes: [box(0, 10), box(0, 30)], clear: [true, true] };
    const near: RunSlot = { order: 1, boxes: [box(2, 10)], clear: [true], sizeKey: key(0) };
    const far: RunSlot = { order: 2, boxes: [box(40, 10)], clear: [true], sizeKey: key(10) };
    const { at, ours } = greedy([mark, near, far]);
    expect([...at]).toEqual([[0, 0], [2, 0]]);
    expect(repairRun([mark, near, far], at, ours)).toBe(0);
    expect([...at]).toEqual([[0, 0], [2, 0]]);
    // A piece of another size, or off the line, is its own stretch: it is tagged.
    const other: RunSlot = { ...near, sizeKey: { ...key(0), label: '12"x8"' } };
    const second = greedy([mark, other, far]);
    expect(repairRun([mark, other, far], second.at, second.ours)).toBe(1);
  });

  it("moves a chain of two: the one in the way moves onto a spot whose tag moves on", () => {
    // fixture's only spot is under window; window's other spot is under riser; riser has a free one.
    const window: RunSlot = { order: 0, boxes: [box(0), box(20)], clear: [true, true] };
    const riser: RunSlot = { order: 1, boxes: [box(20), box(40)], clear: [true, true] };
    const fixture: RunSlot = { order: 2, boxes: [box(2)], clear: [true] };
    const { at, ours } = greedy([window, riser, fixture]);
    expect(repairRun([window, riser, fixture], at, ours)).toBe(1);
    expect([...at].sort()).toEqual([[0, 1], [1, 1], [2, 0]]);
  });

  it("takes the spots a last-resort pass offers, in its order, and lets the one pushed aside use them too", () => {
    // Nothing is fully clear for the late tag; spot 1 crosses a grid line and is offered first.
    const window: RunSlot = { order: 0, boxes: [box(0), box(20)], clear: [true, false] };
    const late: RunSlot = { order: 1, boxes: [box(60), box(2)], clear: [false, false] };
    const { at, ours } = greedy([window, late]);
    expect(repairRun([window, late], at, ours)).toBe(0);
    const placed = repairRun([window, late], at, ours, () => true, { spotsOf: () => [1], moveTo: () => [true, true] });
    expect(placed).toBe(1);
    expect([...at].sort()).toEqual([[0, 1], [1, 1]]);
  });

  it("stops when the run's limit is reached", () => {
    const window: RunSlot = { order: 0, boxes: [box(0), box(20)], clear: [true, true] };
    const fixture: RunSlot = { order: 1, boxes: [box(5)], clear: [true] };
    const { at, ours } = greedy([window, fixture]);
    expect(repairRun([window, fixture], at, ours, () => false)).toBe(0);
  });
  it.each([false, true])("checks remaining capacity after each placement (last resort: %s)", (hardOnly) => {
    const existing: RunSlot = { order: 0, boxes: [box(0)], clear: [true] };
    const a: RunSlot = { order: 1, boxes: [box(20)], clear: [!hardOnly] };
    const b: RunSlot = { order: 2, boxes: [box(40)], clear: [!hardOnly] };
    const { at, ours } = greedy([existing]);
    const opts = hardOnly ? { spotsOf: () => [0], moveTo: () => [true] } : {};
    expect(repairRun([existing, a, b], at, ours, (placedThisPass = 0) => placedThisPass < 1, opts)).toBe(1);
    expect([...at]).toEqual([[0, 0], [1, 0]]);
  });

  it("does not walk every unplaced size candidate for each blocked candidate", () => {
    const slots = Array.from({ length: 1024 }, (_, order): RunSlot => {
      const x = order * 20;
      return { order, boxes: [box(x)], clear: [false], sizeKey: { label: '10"x8"', seg: { a: { x, y: 0 }, b: { x: x + 10, y: 0 } } } };
    });
    const at = new Map<number, number>();
    const has = jest.spyOn(at, "has");
    expect(repairRun(slots, at, new RunTags())).toBe(0);
    expect(has.mock.calls.length).toBeLessThanOrEqual(slots.length * 2);
  });

  it("indexes a newly placed run across a cell edge without rounding away the touch tolerance", () => {
    const slot = (order: number, start: number, end: number, y: number): RunSlot => ({
      order,
      boxes: [box(order * 50)],
      clear: [true],
      sizeKey: { label: '10"x8"', seg: { a: { x: start, y }, b: { x: end, y } } },
    });
    const at = new Map<number, number>();
    const items = [
      slot(0, 0, 9.9, 0),
      slot(1, 10.2, 20, 0.3), // adjacent cells; 0.3 mm along and 0.3 mm off
      slot(2, 10.6, 20, 0), // beyond along-axis tolerance
      slot(3, 1, 2, 0.6), // beyond off-axis tolerance
    ];
    expect(repairRun(items, at, new RunTags())).toBe(3);
    expect([...at.keys()]).toEqual([0, 2, 3]);
  });

});
