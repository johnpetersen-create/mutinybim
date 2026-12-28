/**
 * @jest-environment node
 *
 * The foundation layout where a rectangle and a square corner aren't enough:
 * angled and curved walls, steps at corners, pads on every side of a ring and
 * pads under two columns. Volumes by hand in cubic inches, and random houses
 * sampled point by point: no concrete held twice, none missing under a wall.
 */
import { planFoundation, type FoundationPlanInputs } from "@permitzip/bim-pack-structural";
import { pointInPolygon } from "@permitzip/bim-kernel";

const IN = 25.4;
const IN3 = IN ** 3;
type W = FoundationPlanInputs["walls"][number];
type C = FoundationPlanInputs["columns"][number];
type Pt = [number, number];
const p = (x: number, y: number) => ({ x: x * IN, y: y * IN });
const wall = (id: string, a: Pt, b: Pt, o: { top?: number; width?: number; thick?: number; leg?: number; end?: number; stem?: number } = {}): W => ({
  wall: { id, label: id, start: p(...a), end: p(...b), thicknessMm: 5.5 * IN, baseMm: 0 },
  strip: { widthMm: (o.width ?? 16) * IN, thicknessMm: (o.thick ?? 8) * IN, topMm: (o.top ?? -24) * IN, ...(o.end === undefined ? {} : { endMm: o.end * IN }), ...(o.leg ? { legMm: o.leg * IN } : {}) },
  stem: { thicknessMm: (o.stem ?? 8) * IN },
});
/** An arc about `c`, from `a0` degrees, turning `sweep` degrees. */
const curve = (id: string, c: Pt, r: number, a0: number, sweep: number): W => {
  const at = (deg: number) => p(c[0] + r * Math.cos((deg * Math.PI) / 180), c[1] + r * Math.sin((deg * Math.PI) / 180));
  const w = wall(id, [0, 0], [1, 0]);
  return { ...w, wall: { ...w.wall, start: at(a0), end: at(a0 + sweep), arc: { center: p(...c), radiusMm: r * IN, a0: (a0 * Math.PI) / 180, sweep: (sweep * Math.PI) / 180 } } };
};
const column = (id: string, x: number, y: number, pad: number, turn = 0): C => ({
  column: { id, label: id, at: p(x, y), rotationDeg: turn, baseMm: 0 }, pad: { widthMm: pad * IN, depthMm: pad * IN, thicknessMm: 12 * IN, topMm: -24 * IN }, pedestal: { widthMm: 12 * IN, depthMm: 12 * IN },
});
type Plan = ReturnType<typeof planFoundation>;
const errors = (r: Plan) => r.findings.filter((f) => f.severity === "error").map((f) => `${f.code}: ${f.message}`);

/** Who holds the concrete at a point: a footing holds what is in its outline and in none it butts to. */
function holders(r: Plan, at: { x: number; y: number }, z: number): string[] {
  const all = [...r.strips.map((s) => ({ ...s, id: s.hostId })), ...r.pads.map((s) => ({ ...s, id: s.hostId, buttsTo: [] as string[] })), ...r.legs.map((s) => ({ ...s, id: `${s.kind}:${s.hostId}`, buttsTo: [] as string[] }))];
  const holds = (s: (typeof all)[number]) => z < s.topMm && z > s.topMm - s.thicknessMm && pointInPolygon(at, s.outline);
  return all.filter((s) => holds(s) && !all.some((o) => s.buttsTo.includes(o.id) && holds(o))).map((s) => s.id);
}
/** Seeded, so a failure repeats. */
const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
/** No point held twice, and the strips' concrete as sampled agrees with the volume stated. */
function sound(r: Plan, zMm: number, step = 2 * IN) {
  const pts = [...r.strips, ...r.pads, ...r.legs].flatMap((s) => s.outline);
  const [x0, x1, y0, y1] = [Math.min(...pts.map((q) => q.x)), Math.max(...pts.map((q) => q.x)), Math.min(...pts.map((q) => q.y)), Math.max(...pts.map((q) => q.y))];
  const twice: string[] = [];
  let held = 0;
  for (let x = x0 + 0.37 * step; x < x1; x += step) for (let y = y0 + 0.61 * step; y < y1; y += step) {
    const who = holders(r, { x, y }, zMm);
    if (who.length > 1) twice.push(who.join("+"));
    if (who.length) held += step * step;
  }
  expect([...new Set(twice)]).toEqual([]);
  return held;
}

describe("angled walls", () => {
  it("lays a 45 degree corner with one strip through, and counts it once", () => {
    const r = planFoundation({ walls: [wall("A", [0, 0], [200, 0], { end: 0 }), wall("B", [200, 0], [270, 70], { end: 0 })], columns: [] });
    expect(errors(r)).toEqual([]);
    // A runs 8/sin45 + 8/tan45 = 19.31 in past the corner. B keeps what is outside A: its 98.99 in, less the 8/sin45 = 11.31 in from A's center line to its edge.
    const a = (200 + 8 * Math.SQRT2 + 8) * 16, b = (70 * Math.SQRT2 - 8 * Math.SQRT2) * 16;
    expect(r.concreteMm3.strips / IN3).toBeCloseTo((a + b) * 8, 2);
    sound(r, -26 * IN);
  });

  it("tees an angled wall into a straight one, and takes less from its stem than from its strip", () => {
    const r = planFoundation({ walls: [wall("A", [0, 0], [300, 0], { end: 0 }), wall("B", [150, 0], [200, 50 * Math.sqrt(3)], { end: 0 })], columns: [] });
    expect(errors(r)).toEqual([]);
    const sin = Math.sin(Math.PI / 3);
    expect(r.concreteMm3.strips / IN3).toBeCloseTo((300 + 100 - 8 / sin) * 16 * 8, 2);
    expect(r.concreteMm3.stems / IN3).toBeCloseTo((300 + 100 - 4 / sin) * 8 * 24, 2);
  });

  it("carries a wide strip into a narrow one by ending it at the edge", () => {
    const r = planFoundation({ walls: [wall("A", [0, 0], [300, 0], { end: 0, width: 12 }), wall("B", [150, 0], [250, 80], { end: 0, width: 30 })], columns: [] });
    expect(errors(r)).toEqual([]);
    sound(r, -26 * IN);
  });

  it("ends two strips inside the third where three meet, and leaves no stub of either past it", () => {
    // A runs along the top; B comes up to its end from below; C leaves the same corner at 34 degrees.
    const r = planFoundation({ walls: [wall("A", [0, 288], [432, 288]), wall("B", [432, 0], [432, 288]), wall("C", [432, 288], [504, 336])], columns: [] });
    expect(errors(r)).toEqual([]);
    const strip = (id: string) => r.strips.find((s) => s.hostId === id)!;
    expect([strip("B").buttsTo, strip("C").buttsTo, strip("B").shaped, strip("C").shaped]).toEqual([["A"], ["A"], false, false]);
    // B's concrete is its 288 in and the 5.25 in past its free end, less the 8 in under A.
    expect(strip("B").volumeMm3 / IN3).toBeCloseTo((288 + 5.25 - 8) * 16 * 8, 2);
    sound(r, -26 * IN);
  });

  it("lays an eight-sided bay as one closed ring", () => {
    const at = (i: number): Pt => [120 * Math.cos((i * Math.PI) / 4), 120 * Math.sin((i * Math.PI) / 4)];
    const r = planFoundation({ walls: Array.from({ length: 8 }, (_, i) => wall(`W${i}`, at(i), at((i + 1) % 8))), columns: [] });
    expect(errors(r)).toEqual([]);
    sound(r, -26 * IN);
  });
});

describe("curved walls", () => {
  it("carries a quarter circle between two straight runs without a gap or an overlap", () => {
    const r = planFoundation({ walls: [wall("A", [-100, -80], [0, -80], { end: 0 }), curve("C", [0, 0], 80, -90, 90), wall("B", [80, 0], [80, 100], { end: 0 })], columns: [] });
    expect(errors(r)).toEqual([]);
    expect(r.joints.map((j) => j.kind)).toEqual(["in_line", "in_line"]);
    const arc = r.strips.find((s) => s.hostId === "C")!;
    // The middle of the strip is a quarter of an 80 in circle: 125.66 in long. The straight pieces lose under 0.1%.
    expect(Math.abs(arc.volumeMm3 / IN3 / ((Math.PI / 2) * 80 * 16 * 8) - 1)).toBeLessThan(0.001);
    expect(r.stems.find((s) => s.hostId === "C")!.volumeMm3 / IN3).toBeCloseTo((Math.PI / 2) * 80 * 8 * 24, 3);
    sound(r, -26 * IN);
  });

  it("ends a curved wall at the walls it meets, and a straight wall at the curve", () => {
    const r = planFoundation({ walls: [wall("A", [-150, 0], [150, 0], { end: 0 }), curve("C", [0, 0], 100, 0, 180), wall("S", [0, 0], [0, 100], { end: 0 })], columns: [] });
    expect(errors(r)).toEqual([]);
    const s = r.strips.find((x) => x.hostId === "S")!;
    expect(s.shaped).toBe(true);
    // From A's far side of the joint to the curve's inside edge: about 92 in from the center, less A's 8 in.
    expect(s.volumeMm3 / IN3).toBeGreaterThan(83.5 * 16 * 8);
    expect(s.volumeMm3 / IN3).toBeLessThan(84 * 16 * 8);
    const held = sound(r, -26 * IN, IN), net = r.concreteMm3.strips / (8 * IN);
    expect(held / net).toBeCloseTo(1, 2);
  });

  it("refuses a curve tighter than its strip, and a pad on a curve", () => {
    expect(errors(planFoundation({ walls: [curve("C", [0, 0], 7, 0, 90)], columns: [] })).join()).toContain("curve-tight");
    expect(errors(planFoundation({ walls: [curve("C", [0, 0], 100, 0, 90)], columns: [column("P", 70.7, 70.7, 36)] })).join()).toContain("pad-on-curve");
  });
});

describe("steps", () => {
  it("makes an in-line step with a leg from the low bottom to the high bottom", () => {
    const r = planFoundation({ walls: [wall("A", [0, 0], [100, 0], { end: 0 }), wall("B", [100, 0], [200, 0], { end: 0, top: -48, leg: 8 })], columns: [] });
    expect(errors(r)).toEqual([]);
    expect(r.findings).toEqual([]);
    // 24 in apart: an 8 x 16 in leg, 24 in high, under the higher strip's last 8 in.
    expect(r.legs).toHaveLength(1);
    expect(r.legs[0]).toMatchObject({ hostId: "A", lowerId: "B", kind: "leg", thicknessMm: 609.6, topMm: -812.8 });
    expect(r.concreteMm3.legs / IN3).toBeCloseTo(8 * 16 * 24, 3);
    for (const z of [-30, -40, -52]) sound(r, z * IN);
  });

  it("steps at a corner: the higher strip lands on the lower wall, over a leg", () => {
    const r = planFoundation({ walls: [wall("A", [0, 0], [100, 0], { end: 0, top: -40 }), wall("B", [100, 0], [100, 120], { end: 0, leg: 8 })], columns: [] });
    expect(errors(r)).toEqual([]);
    expect(r.joints[0]).toMatchObject({ kind: "step", through: "A" });
    const [low, high] = [r.strips.find((s) => s.hostId === "A")!, r.strips.find((s) => s.hostId === "B")!];
    expect([low.lengthMm / IN, high.lengthMm / IN]).toEqual([expect.closeTo(108, 6), expect.closeTo(112, 6)]);
    // The infill fills 16 in over the 4 in the lower strip projects past its 8 in wall. The leg is 16 in deep.
    expect(r.concreteMm3.legs / IN3).toBeCloseTo(4 * 16 * 16 + 8 * 16 * 16, 3);
    expect(r.stems.find((s) => s.hostId === "B")!.start.y / IN).toBeCloseTo(4, 6);
    expect(r.stems.find((s) => s.hostId === "A")!.end.x / IN).toBeCloseTo(104, 6);
    for (const z of [-26, -36, -44]) sound(r, z * IN);
  });

  it("won't step a corner with no leg stated, or where the higher strip runs through", () => {
    const low = (o: object) => planFoundation({ walls: [wall("A", [0, 0], [100, 0], { top: -28 }), wall("B", [100, 0], [100, 120], o)], columns: [] });
    expect(errors(low({})).join()).toMatch(/top-differs.*step leg/);
    const tee = planFoundation({ walls: [wall("A", [0, 0], [200, 0], { leg: 8 }), wall("B", [100, 0], [100, 120], { top: -28 })], columns: [] });
    expect(errors(tee).join()).toMatch(/top-differs.*step the strip under B up/);
  });
});

describe("pads", () => {
  it("lays pads on adjoining sides of a closed ring", () => {
    const ring = [wall("S", [0, 0], [240, 0]), wall("E", [240, 0], [240, 144]), wall("N", [240, 144], [0, 144]), wall("W", [0, 144], [0, 0])];
    const r = planFoundation({ walls: ring, columns: [column("P", 120, 0, 36), column("Q", 240, 72, 36), column("R", 120, 144, 36), column("T", 0, 72, 36)] });
    expect(errors(r)).toEqual([]);
    // The ring is 768 in of strip at the center lines. Each pad takes 36 in of it.
    expect(r.concreteMm3.strips / IN3).toBeCloseTo((768 - 4 * 36) * 16 * 8, 3);
    sound(r, -26 * IN);
  });

  it("puts two columns on one pad, turned to their line and moved along it", () => {
    const col = (id: string, x: number, y: number) => ({ column: { id, label: id, at: p(x, y), rotationDeg: 0, baseMm: 0 }, pedestal: { widthMm: 12 * IN, depthMm: 12 * IN } });
    const pad = { widthMm: 150 * IN, depthMm: 48 * IN, thicknessMm: 18 * IN, topMm: -24 * IN };
    const r = planFoundation({ walls: [], columns: [], combined: [{ columns: [col("P", 0, 0), col("Q", 60, 60)], pad, shiftMm: 6 * IN }] });
    expect(errors(r)).toEqual([]);
    expect(r.pads[0]).toMatchObject({ hostId: "P", carries: ["P", "Q"], rotationDeg: 45 });
    expect(r.pads[0]!.at.x / IN).toBeCloseTo(30 + 6 * Math.SQRT1_2, 3);
    expect(r.pedestals).toHaveLength(2);
    expect(errors(planFoundation({ walls: [], columns: [], combined: [{ columns: [col("P", 0, 0), col("Q", 60, 0), col("R", 30, 5)], pad }] })).join()).toContain("combined-line");
    expect(errors(planFoundation({ walls: [], columns: [], combined: [{ columns: [col("P", 0, 0), col("Q", 60, 0)], pad: { ...pad, widthMm: 60 * IN } }] })).join()).toContain("pedestal-wide");
  });
});

it("never holds concrete twice, or leaves a wall without a footing, in 60 random houses", () => {
  const next = random(7);
  let laid = 0;
  for (let n = 0; n < 60; n++) {
    // A ring of 4 to 7 corners at uneven angles, one inside wall, and pads on some sides.
    const count = 4 + Math.floor(next() * 4), turns = Array.from({ length: count }, (_, i) => ((i + 0.55 * next()) * 2 * Math.PI) / count);
    const at = (i: number): Pt => { const a = turns[i % count]!; return [260 * Math.cos(a), 200 * Math.sin(a)]; };
    const width = () => 14 + 2 * Math.floor(next() * 5);
    const walls = turns.map((_, i) => wall(`W${i}`, at(i), at(i + 1), { width: width(), thick: 8 }));
    const mid = (i: number, f: number): Pt => { const [a, b] = [at(i), at(i + 1)]; return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]; };
    walls.push(wall("M", mid(0, 0.5), mid(Math.floor(count / 2), 0.5), { width: width() }));
    const columns = turns.flatMap((_, i) => (next() < 0.4 ? [column(`P${i}`, ...mid(i, 0.25), 30, next() * 90)] : []));
    const r = planFoundation({ walls, columns });
    if (!r.complete) { expect(errors(r).every((e) => /too-sharp|pads-overlap|overlap|no-through|no-butt/.test(e))).toBe(true); continue; }
    laid++;
    const held = sound(r, -26 * IN, 4 * IN), net = (r.concreteMm3.strips + r.pads.reduce((s, q) => s + (q.volumeMm3 * 8) / 12, 0)) / (8 * IN);
    expect(Math.abs(held / net - 1)).toBeLessThan(0.02);
    for (const { wall: w } of walls) for (let f = 0.01; f < 1; f += 0.02) {
      expect(holders(r, { x: w.start.x + (w.end.x - w.start.x) * f, y: w.start.y + (w.end.y - w.start.y) * f }, -26 * IN).length).toBe(1);
    }
  }
  expect(laid).toBeGreaterThan(40);
});
