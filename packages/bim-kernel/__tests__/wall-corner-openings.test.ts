/**
 * @jest-environment node
 *
 * An opening beside a joined corner. The wall's end is cut at an angle there, and an opening that reaches into that
 * cut used to leave a wedge of wall on the wrong side of it and a triangle missing under and over the opening.
 * Every body is judged point by point against the wall's own faces and the line it meets its neighbour on, worked out
 * here from the two walls alone.
 */
import { hostSolidBlocks, type BimElement, type HostBlock, type ModelState, type Vec2, type Wall, type WallRecess } from "../src";
import { lineJoinPlanGraphics } from "../src/joins/plan";
import { tiltedZ } from "../src/geometry";
import { wallBodyProfile } from "../src/placement/wall-span";
import { twoLevels } from "./a13a-fixtures";

const LENGTH = 5000;
const HEIGHT = 3000;
const SILL = 900;
const HEAD = 2100;
const WIDTH = 900;

interface Case {
  /** From this wall to its neighbour, degrees; negative turns the other way. */
  readonly angle: number;
  /** From the joint to the opening's near edge. */
  readonly gap: number;
  readonly joint?: "corner" | "tee";
  /** The wall is drawn towards the joint, so the joint is at its end. */
  readonly reversed?: boolean;
  readonly thickness?: number;
  readonly neighbour?: number;
  readonly profile?: Wall["bodyProfile"];
  readonly door?: boolean;
  /** A recess in the face the neighbour turns to, or the other one, to `to`. Without `from` it runs to the end of the wall's line, not on into the joint. */
  readonly recess?: { readonly inside: boolean; readonly from?: number; readonly to: number; readonly bottom: number; readonly top: number; readonly depth: number };
}

const add = (a: Vec2, b: Vec2, k = 1): Vec2 => ({ x: a.x + b.x * k, y: a.y + b.y * k });
const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
const leftOf = (d: Vec2): Vec2 => ({ x: -d.y, y: d.x });
/** Where the line from `p` along `d` crosses the one from `q` along `e`. */
const meet = (p: Vec2, d: Vec2, q: Vec2, e: Vec2): Vec2 => add(p, d, cross(add(q, p, -1), e) / cross(d, e));

/** A point the wall is not drawn along an axis from. */
const JOINT: Vec2 = { x: 1234, y: 567 };
const OUT: Vec2 = { x: Math.cos(0.3), y: Math.sin(0.3) };

function build(c: Case): { readonly model: ModelState; readonly wall: Wall } {
  const { angle, gap, joint = "corner", reversed = false, thickness = 300, neighbour = thickness, door = false } = c;
  const m = twoLevels("corner-openings");
  const far = add(JOINT, OUT, LENGTH);
  const a = 0.3 + (angle * Math.PI) / 180;
  const along = { x: Math.cos(a), y: Math.sin(a) };
  const wall = (id: string, start: Vec2, end: Vec2, thicknessMm: number) =>
    m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm, heightMm: HEIGHT } });
  if (reversed) wall("w", far, JOINT, thickness);
  else wall("w", JOINT, far, thickness);
  wall("n", joint === "tee" ? add(JOINT, along, -4000) : JOINT, add(JOINT, along, 4000), neighbour);
  const middle = gap + WIDTH / 2;
  // Its ends are stored to 0.001 mm, so it is a hair longer or shorter than drawn.
  const { start, end } = m.head.elements.w as Wall;
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  m.ok({
    type: "create_hosted", elementId: "o", kind: "opening", openingType: door ? "door" : "window", mark: "O", hostId: "w", side: 1,
    s: reversed ? length - middle : middle, size: { widthMm: WIDTH, heightMm: door ? HEAD : HEAD - SILL }, ...(door ? {} : { values: { "opening.sill_mm": SILL } }),
  });
  const w = m.head.elements.w as Wall;
  const stored: Wall = { ...w, ...(c.profile ? { bodyProfile: c.profile } : {}), ...(c.recess ? { cuts: [recessOf(c, c.recess, length)] } : {}) };
  return { model: { ...m.head, elements: { ...m.head.elements, w: stored as BimElement } }, wall: stored };
}

/** The recess as it is stored: along the wall from its start, on its left or right. */
function recessOf(c: Case, { inside, from, to, bottom, top, depth }: NonNullable<Case["recess"]>, length: number): WallRecess {
  const left = (c.angle > 0) === inside;
  const ends = c.reversed ? { fromMm: length - to, ...(from === undefined ? {} : { toMm: length - from }) } : { ...(from === undefined ? {} : { fromMm: from }), toMm: to };
  return { id: "r", kind: "recess", face: left !== (c.reversed ?? false) ? "left" : "right", ...ends, bottomMm: bottom, topMm: top, depthMm: depth };
}

/** The wall's top `at` along it. The first and last slopes run on past its ends. */
function topAt({ profile }: Case, at: number): number {
  if (!profile) return HEIGHT;
  const i = Math.max(1, profile.findIndex((p, k) => k > 0 && (at <= p.atMm || k === profile.length - 1)));
  const [p, q] = [profile[i - 1], profile[i]];
  if (!p || !q) throw new Error("no such stretch");
  return p.topMm + ((q.topMm - p.topMm) * (at - p.atMm)) / (q.atMm - p.atMm);
}

/** Whether the wall stands at `s` from the joint, `t` to the left looking away from it, `z` up. */
function truth(c: Case): (s: number, t: number, z: number) => boolean {
  const { angle, gap, joint = "corner", reversed = false, thickness = 300, neighbour = thickness, door = false } = c;
  const u = { x: 1, y: 0 };
  const a = (angle * Math.PI) / 180;
  const v = { x: Math.cos(a), y: Math.sin(a) };
  const zero = { x: 0, y: 0 };
  // The side of the neighbour this wall lies on, and of this wall the neighbour lies on.
  const near = cross(v, u) > 0 ? 1 : -1;
  const facing = -near;
  const faceOfN = (side: number): Vec2 => add(zero, leftOf(v), (side * neighbour) / 2);
  const faceOfW = (side: number): Vec2 => add(zero, leftOf(u), (side * thickness) / 2);
  const inner = meet(faceOfW(facing), u, faceOfN(near), v);
  // A corner meets on the line through its inside and outside points; a tee ends on the face it meets.
  const cut = joint === "tee" ? v : add(inner, meet(faceOfW(-facing), u, faceOfN(-near), v), -1);
  const kept = Math.sign(cross(cut, add({ x: LENGTH, y: 0 }, inner, -1)));
  return (s, t, z) => {
    if (Math.abs(t) > thickness / 2 || s > LENGTH || cross(cut, add({ x: s, y: t }, inner, -1)) * kept < 0) return false;
    const at = reversed ? LENGTH - s : s;
    if (z > topAt(c, at)) return false;
    const { recess } = c;
    // `t` runs to the neighbour's side when the angle is positive.
    if (recess && s > (recess.from ?? 0) && s < recess.to && z > recess.bottom && z < recess.top &&
        t * (recess.inside ? 1 : -1) * Math.sign(angle) > thickness / 2 - recess.depth) return false;
    return !(s > gap && s < gap + WIDTH && z > (door ? 0 : SILL) && z < HEAD);
  };
}

const inside = (ring: readonly Vec2[], p: Vec2): boolean => ring.reduce((odd, a, i) => {
  const b = ring[(i + 1) % ring.length] as Vec2;
  return (a.y > p.y) !== (b.y > p.y) && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) ? !odd : odd;
}, false);

/** Points round the joint and the opening where the number of blocks isn't what stands there: 1 in the wall, 0 outside it. */
function wrong(c: Case): string[] {
  const { model, wall } = build(c);
  const blocks: readonly HostBlock[] = hostSolidBlocks(model.elements, wall, wall.height, wallBodyProfile(wall)) ?? [];
  expect(blocks.length).toBeGreaterThan(2);
  const stands = truth(c);
  const half = (c.thickness ?? 300) / 2;
  const out: string[] = [];
  for (let s = -1303.7; s < 2600; s += 23.3) for (let t = -half + 3.1; t < half; t += half / 9.7) for (const z of [450.3, 1500.3, 2300.3, 2700.3]) {
    // Clear of the edges, where either answer is right.
    const around = [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([ds = 0, dt = 0]) => stands(s + ds, Math.max(-half, Math.min(half, t + dt)), z));
    const want = stands(s, t, z);
    if (around.some((x) => x !== want)) continue;
    const p = add(add(JOINT, OUT, s), leftOf(OUT), t);
    const found = blocks.filter((b) => inside(b.outline, p) && tiltedZ(b.z0, b.tilt0, p) < z && z < tiltedZ(b.z1, b.tilt1, p)).length;
    if (found !== (want ? 1 : 0)) out.push(`${Math.round(s)} along, ${Math.round(t)} across, ${Math.round(z)} up: ${found} blocks`);
  }
  return out;
}

const ANGLES = [30, 45, 60, 90, 120, 150];
const GAPS = [0, 40, 100, 200, 400, 700];

describe("an opening beside a joined corner", () => {
  describe.each(["corner", "tee"] as const)("at a %s", (joint) => {
    it.each(ANGLES)("of %d degrees leaves exactly the wall round it, turned either way and at either end", (angle) => {
      for (const gap of GAPS) for (const turn of [angle, -angle]) for (const reversed of [false, true]) {
        const c: Case = { angle: turn, gap, joint, reversed };
        expect([c, wrong(c)]).toEqual([c, []]);
      }
    });

    it.each([[300, 100], [100, 300], [200, 450]])("of walls %d and %d thick", (thickness, neighbour) => {
      for (const angle of [-45, 90, 120]) for (const gap of [0, 100, 250]) {
        const c: Case = { angle, gap, joint, thickness, neighbour };
        expect([c, wrong(c)]).toEqual([c, []]);
      }
    });

    it.each<[string, Wall["bodyProfile"]]>([
      ["a sloped top", [{ atMm: 0, baseMm: 0, topMm: 2300 }, { atMm: LENGTH, baseMm: 0, topMm: 3000 }]],
      ["a gable", [{ atMm: 0, baseMm: 0, topMm: 2400 }, { atMm: 700, baseMm: 0, topMm: 3000 }, { atMm: LENGTH, baseMm: 0, topMm: 2300 }]],
    ])("under %s", (_, profile) => {
      for (const angle of [-45, 60, 90]) for (const gap of [0, 100, 300]) for (const reversed of [false, true]) {
        const c: Case = { angle, gap, joint, reversed, profile };
        expect([c, wrong(c)]).toEqual([c, []]);
      }
    });
  });

  it.each([true, false])("beside a recess that reaches the same corner, in the inside face: %s", (inside) => {
    for (const angle of [-60, 90, 135]) for (const gap of [0, 100, 300]) for (const reversed of [false, true]) {
      // Under the window, across its edge, and right to the joint; then one that starts within the joint.
      for (const from of [undefined, 60]) {
        const c: Case = { angle, gap, reversed, recess: { inside, from, to: 1500, bottom: 300, top: 1800, depth: 120 } };
        expect([c, wrong(c)]).toEqual([c, []]);
      }
    }
  });

  it("with a door in a recess the whole length of the wall", () => {
    for (const angle of [-60, 90]) for (const gap of [0, 100, 300]) for (const reversed of [false, true]) for (const inside of [true, false]) {
      const c: Case = { angle, gap, reversed, door: true, recess: { inside, to: LENGTH, bottom: 0, top: 2400, depth: 100 } };
      expect([c, wrong(c)]).toEqual([c, []]);
    }
  });

  it("is right for a door, which has no wall under it", () => {
    for (const angle of [45, 90]) for (const gap of [0, 100]) expect(wrong({ angle, gap, door: true })).toEqual([]);
  });

  it("draws every piece as one plain ring", () => {
    for (const angle of ANGLES) for (const gap of GAPS) {
      const { model, wall } = build({ angle, gap });
      for (const { outline } of hostSolidBlocks(model.elements, wall, HEIGHT) ?? []) {
        const turns = outline.map((p, i) => {
          const q = outline[(i + 1) % outline.length] as Vec2;
          return Math.sign(cross(add(q, p, -1), add(outline[(i + 2) % outline.length] as Vec2, q, -1)));
        });
        expect(new Set(turns)).toEqual(new Set([-1]));
      }
    }
  });

  it.each([true, false])("clips the plan fill, opening jamb and ceiling header to the mitre (door: %s)", (door) => {
    for (const angle of [90, -90]) for (const reversed of [true, false]) {
      const { model, wall } = build({ angle, reversed, door, gap: 0 });
      const local = (p: Vec2) => {
        const delta = add(p, JOINT, -1);
        return [Math.round(cross(delta, leftOf(OUT))) + 0, Math.round(cross(OUT, delta) * Math.sign(angle)) + 0] as const;
      };
      const graphics = lineJoinPlanGraphics(wall, {
        elements: model.elements, levelId: "L1", drawing: "view", detail: "medium", scale: 50, lookingUp: true,
      } as Parameters<typeof lineJoinPlanGraphics>[1]) ?? [];
      const fills = graphics.flatMap((g) => g.form === "polyline" ? [g.points.map((p) => {
        const [x, y] = local(p);
        return { x, y };
      })] : []);
      const at = (x: number, y: number) => fills.some((ring) => inside(ring, { x, y }));
      expect(at(-20, -100)).toBe(true);
      expect(at(-20, 100)).toBe(false);
      expect(at(20, -100)).toBe(false);
      expect(at(20, 100)).toBe(false);
      const lines = graphics.flatMap((g) => g.form === "line" ? [{ pen: g.pen, a: local(g.a), b: local(g.b) }] : []);
      const jambs = lines.filter(({ pen, a, b }) => pen === "cut" && a[0] === 0 && b[0] === 0);
      expect(jambs.map(({ a, b }) => [a[1], b[1]].sort((x, y) => x - y))).toEqual([[-150, 0]]);
      const headers = lines.filter(({ pen }) => pen === "thin").map(({ a, b }) => [a[1], Math.min(a[0], b[0]), Math.max(a[0], b[0])]);
      expect(headers).toEqual(expect.arrayContaining([[-150, 0, WIDTH], [150, 150, WIDTH]]));
    }
  });
});
