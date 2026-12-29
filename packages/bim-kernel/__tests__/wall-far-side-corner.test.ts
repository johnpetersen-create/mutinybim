/**
 * @jest-environment node
 *
 * Two walls that each run to the other's far side make a full corner. Each used to stop at the other's near side, so
 * the corner was empty from floor to top. This is how a room drawn to its outside dimensions comes out.
 */
import { convexIntersectionArea, hostSolidBlocks, lineJoinsOf, lineMeetingsOf, pointInPolygon, signedPolygonArea, type BimElement, type Vec2 } from "../src";
import { withPackSet } from "../src/packs";
import { roomAt } from "../src/spaces/boundaries/room-at";
import { twoLevels, type Log } from "./a13a-fixtures";
import { BUILTINS, L1, modelWith, wall as record } from "./a13b-fixtures";

const v = (x: number, y: number): Vec2 => ({ x, y });
function wall(m: Log, elementId: string, start: Vec2, end: Vec2, thicknessMm = 200, values?: Record<string, unknown>): void {
  m.ok({ type: "create_element", elementId, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm, heightMm: 3000 }, ...(values ? { values } : {}) });
}
const outline = (m: Log, id: string): readonly Vec2[] => lineJoinsOf(m.head.elements, id)?.outline ?? [];
const styles = (m: Log, id: string) => lineJoinsOf(m.head.elements, id)?.cleanups.map((c) => c.style);
const area = (ring: readonly Vec2[]) => Math.abs(signedPolygonArea([...ring]));

/** Wall `a` along x and wall `b` at an angle to it, their centre lines crossing at (4000, 0). Each runs `past` beyond that. */
function crossing(past: { a: number; b: number }, { deg = 90, ta = 200, tb = 200, flipA = false, flipB = false, valuesB }: { deg?: number; ta?: number; tb?: number; flipA?: boolean; flipB?: boolean; valuesB?: Record<string, unknown> } = {}): Log {
  const m = twoLevels();
  const u = v(Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180));
  const a = [v(0, 0), v(4000 + past.a, 0)] as const, b = [v(4000 - u.x * past.b, -u.y * past.b), v(4000 + u.x * 4000, u.y * 4000)] as const;
  wall(m, "a", flipA ? a[1] : a[0], flipA ? a[0] : a[1], ta);
  wall(m, "b", flipB ? b[1] : b[0], flipB ? b[0] : b[1], tb, valuesB);
  return m;
}
/** The same two walls with their ends on the crossing: the corner everyone draws. */
const usual = (o: Parameters<typeof crossing>[1]) => crossing({ a: 0, b: 0 }, o);

describe("two walls that each run to the other's far side", () => {
  it.each([
    ["square", {}], ["start and end swapped on one", { flipA: true }], ["and on the other", { flipB: true }],
    ["unequal thickness", { ta: 300, tb: 150 }], ["60 degrees", { deg: 60 }], ["120 degrees", { deg: 120 }], ["45 degrees", { deg: 45 }],
  ] as const)("%s: the same corner as walls drawn to the crossing", (_, o) => {
    const ta = "ta" in o ? o.ta : 200, tb = "tb" in o ? o.tb : 200;
    const m = crossing({ a: tb / 2, b: ta / 2 }, o), want = usual(o);
    for (const id of ["a", "b"]) {
      const now = outline(m, id);
      outline(want, id).forEach((p, i) => expect(Math.hypot((now[i]?.x ?? NaN) - p.x, (now[i]?.y ?? NaN) - p.y)).toBeLessThan(0.1));
    }
    expect(convexIntersectionArea([...outline(m, "a")], [...outline(m, "b")])).toBeLessThan(1);
  });

  it("the corner is filled in 3D, once", () => {
    const m = crossing({ a: 100, b: 100 });
    for (const p of [v(3950, -20), v(4050, 20), v(4080, -70), v(3920, 70)]) {
      const holds = ["a", "b"].filter((id) => hostSolidBlocks(m.head.elements, m.head.elements[id] as BimElement, 3000)?.some((b) => b.z0 === 0 && b.z1 === 3000 && pointInPolygon(p, b.outline, 0)));
      expect([p, holds.length]).toEqual([p, 1]);
    }
  });

  it.each([[90, 90], [100, 20], [20, 100], [104, 104]])("also when they stop %d and %d mm past the crossing", (a, b) => {
    const m = crossing({ a, b });
    expect(area(outline(m, "a")) + area(outline(m, "b"))).toBeCloseTo(area(outline(usual({}), "a")) + area(outline(usual({}), "b")), 0);
  });

  it("leaves walls that run on past each other alone", () => {
    const m = crossing({ a: 300, b: 300 });
    expect([styles(m, "a"), styles(m, "b")]).toEqual([["free", "free"], ["free", "free"]]);
  });

  it("\"Disallow join\" at one of the ends wins", () => {
    const m = crossing({ a: 100, b: 100 }, { valuesB: { "join.disallow_start": true } });
    expect([styles(m, "a"), styles(m, "b")]).toEqual([["free", "tee"], ["free", "free"]]);
    // That wall runs on whole, so the corner is filled by it.
    expect(outline(m, "b")[0]?.y).toBeCloseTo(-100, 6);
  });

  it("with a third wall in the corner, all three are drawn as before", () => {
    const m = crossing({ a: 100, b: 100 });
    wall(m, "c", v(4100, 0), v(8000, 0));
    expect(styles(m, "b")).toEqual(["tee", "free"]);
    expect(convexIntersectionArea([...outline(m, "a")], [...outline(m, "b")])).toBeLessThan(1);
    expect(convexIntersectionArea([...outline(m, "b")], [...outline(m, "c")])).toBeLessThan(1);
    // Taking it away again gives the corner back.
    m.ok({ type: "delete_elements", ids: ["c"], policy: "disconnect" });
    expect(styles(m, "b")).toEqual(["miter", "free"]);
  });

  // Not wanted, only recorded: a change to it should be noticed.
  it("a third wall in the corner that neither end meets isn't seen, and overlaps the filled part", () => {
    const m = twoLevels();
    wall(m, "a", v(200, 0), v(-3800, 0), 250);
    wall(m, "b", v(0, -125), v(0, 937), 400);
    wall(m, "c", v(-90, 125), v(-90, -3875), 140);
    expect(["a", "b", "c"].map((id) => styles(m, id)?.[0])).toEqual(["miter", "miter", "butt"]);
    const overlap = (p: string, q: string) => convexIntersectionArea([...outline(m, p)], [...outline(m, q)]);
    expect(overlap("a", "b")).toBeLessThan(1);
    // Together, the 140 by 250 mm of it that stands in the corner.
    expect(overlap("a", "c") + overlap("b", "c")).toBeCloseTo(140 * 250, 3);
  });

  it("moving and framing still see each wall end on the other's side", () => {
    const m = crossing({ a: 100, b: 100 });
    expect(lineMeetingsOf(m.head.elements, "a")).toEqual({ atEnds: [{ end: "end", otherId: "b", otherEnd: null }], onFace: [{ otherId: "b", otherEnd: "start" }] });
    expect(lineMeetingsOf(m.head.elements, "b")).toEqual({ atEnds: [{ end: "start", otherId: "a", otherEnd: null }], onFace: [{ otherId: "a", otherEnd: "end" }] });
  });

  it("the room inside is the same as with walls drawn to the crossings", () => withPackSet(BUILTINS, () => {
    const walls = (p: number) => [
      record("s", v(-p, 0), v(6000 + p, 0)), record("e", v(6000, -p), v(6000, 4000 + p)),
      record("n", v(6000 + p, 4000), v(-p, 4000)), record("w", v(0, 4000 + p), v(0, -p)),
    ];
    const room = (p: number) => {
      const found = roomAt(modelWith(walls(p)).elements, L1, v(1000, 1000));
      if (!found.ok) throw new Error("no room");
      return { area: area(found.outline), walls: found.boundary.map((r) => r.elementId).sort() };
    };
    expect(room(100)).toEqual(room(0));
    expect(room(100).area).toBeCloseTo(5800 * 3800, 3);
  }));
});
