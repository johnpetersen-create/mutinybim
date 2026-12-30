/**
 * @jest-environment node
 *
 * #287: a pocket cut in a wall that holds a door. Two kinds of pocket, two answers:
 *
 * - A recess goes part way in, so wall is left behind it. One that takes the door in whole leaves the door standing in
 *   that wall, and lands. One that crosses a jamb or the head is still refused.
 * - An opening goes right through. Where the door is it would take away the wall that holds it, and is refused with the
 *   places it does fit. Over the door's head, the full width of the wall, it lands, as before.
 *
 * Fails before this change: every recess that met a door was refused, and a full-width opening was told to "move along".
 */
import { applyChangeset, canonicalJson, commandSchema, executeCommand, hostSolidBlocks, measuredValue, recessProblems, wallCutsOf, withUpgradePolicy, type ModelState, type Wall } from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const LONG = 6000, HIGH = 2800, THICK = 200;
const DOOR = { wide: 900, high: 2100 };

function wall(withDoor = true, at = 3000): Log {
  const m = twoLevels("door-in-recess-287");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: LONG, y: 0 } }, size: { thicknessMm: THICK, heightMm: HIGH } });
  if (withDoor) m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: at, side: 1, mark: "D", size: { widthMm: DOOR.wide, heightMm: DOOR.high } });
  return m;
}
const recess = (cut: Record<string, unknown> = {}, cutId = "r") => ({ type: "set_wall_cut", wallId: "w", cutId, cut: { kind: "recess", face: "left", bottomMm: 0, topMm: 2400, depthMm: 60, ...cut } });
const pocket = (widthMm: number, heightMm: number, sill: number, s = LONG / 2) => ({
  type: "create_hosted", elementId: "p", kind: "opening", openingType: "opening", hostId: "w", s, side: 1, mark: "P", size: { widthMm, heightMm }, values: { "opening.sill_mm": sill },
});
const wallOf = (m: ModelState): Wall => element(m, "w") as Wall;
/** The command's own answer, without landing it. */
const summaryOf = (m: Log, command: Parameters<Log["ok"]>[0]): string => {
  const res = withUpgradePolicy(() => true, () => executeCommand(m.head, commandSchema.parse(command)));
  return res.ok ? (res.summary ?? []).join(" ") : res.error.message;
};
const cubicM = (m: ModelState): number => measuredValue(m.elements, "w", "qto.volume") as number;
/** The solid's volume from its blocks, m³. */
const solidM3 = (m: ModelState): number => (hostSolidBlocks(m.elements, wallOf(m), HIGH) ?? []).reduce((sum, b) => {
  const area = Math.abs(b.outline.reduce((s, p, i) => { const q = b.outline[(i + 1) % b.outline.length]!; return s + p.x * q.y - q.x * p.y; }, 0)) / 2;
  return sum + (area * (b.z1 - b.z0)) / 1e9;
}, 0);

describe("a recess the whole length of a wall with a door in it", () => {
  it("lands, and leaves the door hosted, where it was and as big as it was", () => {
    const m = wall();
    const before = element(m.head, "d");
    const summary = summaryOf(m, recess());
    m.ok(recess());
    expect(element(m.head, "d")).toEqual(before);
    expect(wallCutsOf(m.head.elements, wallOf(m.head))).toMatchObject({ recesses: [{ id: "r", a: 0, b: LONG }], unfit: [] });
    expect(recessProblems(m.head.elements, wallOf(m.head))).toEqual([]);
    expect(summary).toMatch(/It takes in door D, unchanged, in 5\.512" of wall/);
  });

  it("takes out the recess once, and nothing where the door already is", () => {
    const m = wall();
    m.ok(recess());
    const face = LONG * HIGH - DOOR.wide * DOOR.high;
    const cut = LONG * 2400 - DOOR.wide * DOOR.high;
    expect(cubicM(m.head)).toBeCloseTo((face * THICK - cut * 60) / 1e9, 9);
    expect(solidM3(m.head)).toBeCloseTo(cubicM(m.head), 6);
  });

  it("lands as well when the door comes second, and when a window stands in it with wall all round", () => {
    const m = wall(false);
    m.ok(recess());
    m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 1500, side: 1, mark: "D", size: { widthMm: DOOR.wide, heightMm: DOOR.high } });
    m.ok({ type: "create_hosted", elementId: "v", kind: "opening", openingType: "window", hostId: "w", s: 4000, side: 1, mark: "V", size: { widthMm: 900, heightMm: 900 }, values: { "opening.sill_mm": 900 } });
    expect(recessProblems(m.head.elements, wallOf(m.head))).toEqual([]);
  });

  it("may stop level with the door's jambs and head, and no shorter: the boundary", () => {
    // The door is 2550 to 3450 along and 2100 high.
    wall().ok(recess({ fromMm: 2550, toMm: 3450, topMm: 2100 }));
    wall().ok(recess({ fromMm: 2500, toMm: 3500, topMm: 2100 }));
    for (const short of [{ topMm: 2090 }, { fromMm: 2560 }, { toMm: 3440 }, { bottomMm: 10 }]) {
      expect(wall().refused(recess(short))).toBe("Recess r in Wall w and door D would overlap; keep them clear of each other, or move or resize one of them first");
    }
  });

  it("is refused when it would cross one of two doors", () => {
    const m = wall(true, 1500);
    m.ok({ type: "create_hosted", elementId: "d2", kind: "opening", openingType: "door", hostId: "w", s: 4500, side: 1, mark: "D2", size: { widthMm: DOOR.wide, heightMm: 2500 } });
    const was = canonicalJson(m.head);
    expect(m.refused(recess())).toMatch(/and door D2 would overlap/);
    expect(canonicalJson(m.head)).toBe(was);
  });

  it("holds the door in it: moving or growing the door across the recess's edge is refused, and changes nothing", () => {
    const m = wall();
    m.ok(recess({ fromMm: 2000, toMm: 4000 }));
    m.ok({ type: "move_elements", ids: ["d"], delta: { x: 300, y: 0 } });
    const was = canonicalJson(m.head);
    expect(m.refused({ type: "move_elements", ids: ["d"], delta: { x: 600, y: 0 } })).toMatch(/Recess r in Wall w and door D would overlap/);
    expect(m.refused({ type: "set_opening_size", elementIds: ["d"], heightMm: 2500 })).toMatch(/would overlap/);
    expect(canonicalJson(m.head)).toBe(was);
  });

  it("still leaves wall behind it: a recess nearly as deep as the wall is refused", () => {
    expect(wall().refused(recess({ depthMm: 198 }))).toMatch(/almost no wall behind it/);
  });

  it("replays to the same model, and undoes to the wall it was", () => {
    const m = wall();
    const was = m.head;
    const change = m.ok(recess());
    expect(canonicalJson(applyChangeset(was, change))).toBe(canonicalJson(m.head));
    m.ok({ type: "set_wall_cut", wallId: "w", cutId: "r", cut: null });
    expect(wallOf(m.head)).not.toHaveProperty("cuts");
    expect(cubicM(m.head)).toBeCloseTo(cubicM(was), 9);
  });
});

describe("an opening right through a wall with a door in it", () => {
  it("lands the full width of the wall over the door's head, as it did", () => {
    const m = wall();
    m.ok(pocket(LONG, 500, DOOR.high));
    expect(element(m.head, "d")).toMatchObject({ hostId: "w", offset: 3000 });
  });

  it("keeps a recessed door whole even when a through opening can combine and run past the wall head", () => {
    const m = wall();
    m.ok(recess());
    const was = canonicalJson(m.head);
    const cut = pocket(LONG, 1000, 2000);
    const values = { ...cut.values, "opening.past_top": true, "opening.combine": "sleeves" };
    expect(m.refused({ ...cut, values })).toMatch(/would cut away the wall that holds door D/);
    expect(canonicalJson(m.head)).toBe(was);
    m.ok({ ...cut, values: { ...values, "opening.sill_mm": 2400 } });
    expect(element(m.head, "d")).toMatchObject({ hostId: "w", offset: 3000 });
    expect(recessProblems(m.head.elements, wallOf(m.head))).toEqual([]);
  });

  it("lands the full height of the wall beside the door, as it did", () => {
    wall().ok(pocket(1000, HIGH, 0, 1000));
  });

  it("is refused over the door, and says only where it does fit", () => {
    const m = wall();
    const was = canonicalJson(m.head);
    // As long as the wall: nowhere to move along to.
    expect(m.refused(pocket(LONG, 600, 1500))).toBe(`The opening would cut away the wall that holds door D. To keep both, start it at the head, 6'-10 11/16" above the wall's foot, or higher, or cut a recess part way into one face, around the whole of it`);
    // Short and high enough to fit beside the door, too tall to fit over it.
    expect(m.refused(pocket(800, 1500, 900))).toBe("The opening would cut away the wall that holds door D. To keep both, move it along the wall, or cut a recess part way into one face, around the whole of it");
    // The whole wall.
    expect(m.refused(pocket(LONG, HIGH, 0))).toBe("The opening would cut away the wall that holds door D. To keep both, cut a recess part way into one face, around the whole of it");
    expect(canonicalJson(m.head)).toBe(was);
  });
});
