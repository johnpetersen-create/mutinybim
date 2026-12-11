/** @jest-environment node */
import { asElementId, canonicalJson, wallEndAttachmentContact, type ModelState } from "../src";
import { endCleanupsOf } from "../src/joins/point";
import { element, twoLevels } from "./a13a-fixtures";

// The receiving wall is 200 mm thick unless a case says otherwise, so its north face is y = 100 mm.
function walls(partitionX: number, partitionStartY: number, receivingThicknessMm = 200) {
  const m = twoLevels();
  m.ok({ type: "create_element", kind: "wall", elementId: "receiving", levelId: "L1",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { thicknessMm: receivingThicknessMm } });
  m.ok({ type: "create_element", kind: "wall", elementId: "partition", levelId: "L1",
    placement: { kind: "line", start: { x: partitionX, y: partitionStartY }, end: { x: partitionX, y: 3000 } },
    size: { thicknessMm: 200 } });
  return m;
}

// Rebuild the derived join index from a fresh copy of the serialized model.
function savedStart(model: ModelState) {
  const result = endCleanupsOf(JSON.parse(JSON.stringify(model)), asElementId("partition"));
  if ("refused" in result) throw new Error(result.refused);
  return result.find(cleanup => cleanup.end === "start");
}

describe("wall-to-wall junction intent in a saved model (#416)", () => {
  it.each([
    { joint: "corner", x: 0, joinedY: 0, style: "miter" },
    { joint: "tee", x: 2000, joinedY: 100, style: "tee" },
  ])("a separated $joint and a designed gap can have the same saved state", ({ x, joinedY, style }) => {
    const formerlyJoined = walls(x, joinedY);
    const designedGap = walls(x, 160);
    expect(savedStart(formerlyJoined.head)).toMatchObject({ style, with: ["receiving"] });
    expect(savedStart(designedGap.head)).toMatchObject({ style: "free", with: [] });

    // Open the joint on one model. Narrow an existing 60 mm gap on the other.
    // Both edits put the partition end 30 mm from the receiving wall's face.
    for (const m of [formerlyJoined, designedGap]) {
      m.ok({ type: "set_element_placement", elementId: "partition", placement: {
        kind: "line", levelId: "L1", start: { x, y: 130 }, end: { x, y: 3000 },
        startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom",
      } });
      expect(savedStart(m.head)).toMatchObject({ style: "free", with: [] });
    }
    expect(canonicalJson(formerlyJoined.head)).toBe(canonicalJson(designedGap.head));
  });

  it("preserves an explicit disallow-join setting even at a touching tee", () => {
    const m = walls(2000, 100);
    expect(savedStart(m.head)).toMatchObject({ style: "tee", with: ["receiving"] });
    m.ok({ type: "set_element_values", elementIds: ["partition"], values: { "join.disallow_start": true } });
    expect(savedStart(m.head)).toMatchObject({ style: "free", with: [] });
  });
});

describe("a tee lost through an edit to the receiving wall (#416)", () => {
  it("thinning the receiving wall opens the tee, and the result equals a designed gap", () => {
    const formerlyJoined = walls(2000, 100);
    // A 100 mm receiving wall has its face at y = 50 mm, so this partition starts 50 mm clear of it.
    const designedGap = walls(2000, 100, 100);
    expect(savedStart(formerlyJoined.head)).toMatchObject({ style: "tee", with: ["receiving"] });
    expect(savedStart(designedGap.head)).toMatchObject({ style: "free", with: [] });
    const partition = canonicalJson(element(formerlyJoined.head, "partition"));

    // At 140 mm the face is y = 70 mm: 30 mm short of the partition, which no command touched.
    for (const m of [formerlyJoined, designedGap]) {
      m.ok({ type: "set_element_thickness", elementIds: ["receiving"], thicknessMm: 140 });
      expect(savedStart(m.head)).toMatchObject({ style: "free", with: [] });
    }
    expect(canonicalJson(element(formerlyJoined.head, "partition"))).toBe(partition);
    expect(canonicalJson(formerlyJoined.head)).toBe(canonicalJson(designedGap.head));
  });

  it("moving the receiving wall carries the tee unless the move says disjoin", () => {
    const carried = walls(2000, 100);
    carried.ok({ type: "move_wall", wallId: "receiving", delta: { x: 0, y: -30 } });
    expect(savedStart(carried.head)).toMatchObject({ style: "tee", with: ["receiving"] });
    expect(element(carried.head, "partition")).toMatchObject({ start: { x: 2000, y: 70 } });

    const disjoined = walls(2000, 100);
    disjoined.ok({ type: "move_wall", wallId: "receiving", delta: { x: 0, y: -30 }, disjoin: true });
    expect(savedStart(disjoined.head)).toMatchObject({ style: "free", with: [] });
  });

  it("placing the receiving wall 30 mm away leaves the partition behind", () => {
    const m = walls(2000, 100);
    m.ok({ type: "set_element_placement", elementId: "receiving", placement: {
      kind: "line", levelId: "L1", start: { x: 0, y: -30 }, end: { x: 4000, y: -30 },
      startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom",
    } });
    expect(savedStart(m.head)).toMatchObject({ style: "free", with: [] });
    expect(element(m.head, "partition")).toMatchObject({ start: { x: 2000, y: 100 } });
  });
});

describe("the contact a named wall end reports (#416)", () => {
  function contact(model: ModelState, part: string) {
    const partition = element(model, "partition");
    if (partition.kind !== "wall") throw new Error("The partition is not a wall");
    return wallEndAttachmentContact(model.elements, partition, "start", { wallId: asElementId("receiving"), part });
  }

  it("meets the named part of a joined tee and skips a part it does not know", () => {
    const m = walls(2000, 100);
    expect(contact(m.head, "face")).toEqual({ met: true });
    expect(contact(m.head, "future-face")).toBeNull();
  });

  it("measures the gap to the named face or end point", () => {
    // 30 mm clear of the north face, 2 m along the receiving wall.
    const m = walls(2000, 130);
    expect(contact(m.head, "face")).toEqual({ met: false, why: "apart", gapMm: 30 });
    expect(contact(m.head, "start")).toEqual({ met: false, why: "apart", gapMm: Math.hypot(2000, 130) });
  });

  it.each([
    [4500, 130, 500, 30],   // Beyond the end, above the north face.
    [-200, -250, 200, 150], // Before the start, below the south face.
    [4300, 40, 300, 60],    // Beyond the end, between the two side faces.
  ])("measures from (%i, %i) to the nearest side-face corner", (x, y, dx, dy) => {
    expect(contact(walls(x, y).head, "face")).toEqual({ met: false, why: "apart", gapMm: Math.hypot(dx, dy) });
  });
});
