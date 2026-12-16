/**
 * @jest-environment node
 *
 * A resized imported wall used to keep the last profile station at its old
 * length. Its quantities then stayed the same even after cutting it in half.
 */
import { asElementId, measuredValue, type Wall } from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

function wall(m: Log): Wall {
  const row = element(m.head, "w");
  if (row.kind !== "wall") throw new Error("Expected a wall");
  return row;
}

function imported() {
  const m = twoLevels("imported-profile");
  const start = { x: 0, y: 0 };
  const end = { x: 6000, y: 0 };
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm: 200, heightMm: 3000 } });
  // As stored on import from a 6 m wall clipped from below.
  const profile: Wall = {
    ...wall(m),
    placement: { kind: "line", start, end, levelId: asElementId("L1"), startOffsetMm: 0, endOffsetMm: 600, lateral: "center", vertical: "bottom" },
    bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 6000, baseMm: 600, topMm: 3000 }],
  };
  m.head = { ...m.head, elements: { ...m.head.elements, w: profile } };
  return m;
}

const volume = (m: Log) => measuredValue(m.head.elements, wall(m).id, "qto.volume");

describe("a profiled wall after moving an endpoint", () => {
  it.each([3000, 9000])("refuses a drag to %i mm without losing the profile or changing volume", (x) => {
    const m = imported();
    const before = m.head;
    expect(m.refused({ type: "move_line_end", elementId: "w", end: "end", to: { x, y: 0 } })).toMatch(/profile/);
    expect(m.head).toBe(before);
    expect(volume(m)).toBeCloseTo(3.24);
  });

  it("refuses the whole move if a joined wall would resize the profile", () => {
    const m = imported();
    m.ok({ type: "create_element", elementId: "side", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 6000, y: 0 }, end: { x: 6000, y: 4000 } } });
    const before = m.head;
    expect(m.refused({ type: "move_wall", wallId: "side", delta: { x: -1000, y: 0 } })).toMatch(/profile/);
    expect(m.head).toBe(before);
    expect(volume(m)).toBeCloseTo(3.24);
    m.ok({ type: "move_wall", wallId: "side", delta: { x: -1000, y: 0 }, disjoin: true });
    expect(wall(m).end).toEqual({ x: 6000, y: 0 });
  });

  it("still accepts an explicit placement and height, and undo restores the profile", () => {
    const m = imported();
    const original = wall(m).bodyProfile;
    const placement = wall(m).placement;
    if (placement?.kind !== "line") throw new Error("Expected a line");
    const edit = m.ok({ type: "set_element_placement", elementId: "w", placement: { ...placement, end: { x: 3000, y: 0 } }, heightMm: 3000 });
    expect(wall(m).bodyProfile).toBeUndefined();
    expect(volume(m)).toBeCloseTo(1.8);
    m.ok({ type: "undo", revision: edit.revision });
    expect(wall(m).bodyProfile).toEqual(original);
    expect(volume(m)).toBeCloseTo(3.24);
  });

  it("keeps a rigid translation's profile", () => {
    const m = imported();
    const original = wall(m).bodyProfile;
    m.ok({ type: "move_wall", wallId: "w", delta: { x: 250, y: -500 } });
    expect(wall(m).bodyProfile).toEqual(original);
    expect(volume(m)).toBeCloseTo(3.24);
  });

  it("recomputes the profile from a bound surface when a wall end moves", () => {
    const m = twoLevels("surface-bound-profile");
    const outline = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 8000 }, { x: 0, y: 8000 }];
    m.ok({ type: "create_element", elementId: "r", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline }, values: { "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 90 } });
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 1000, y: 1000 }, end: { x: 1000, y: 7000 } }, topSurface: { to: "roof" } });
    m.ok({ type: "move_line_end", elementId: "w", end: "end", to: { x: 1000, y: 4000 } });
    expect(wall(m).bodyProfile).toEqual([{ atMm: 0, baseMm: 0, topMm: 4250 }, { atMm: 3000, baseMm: 0, topMm: 5000 }]);
  });
});
