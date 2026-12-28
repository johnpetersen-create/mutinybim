import { PathGeometryError, circlePolygon, filletPath, endTurn, pathLength, pointsAlong, rectCorners, cornerTails, atWidth, type Seg, type V2 } from "../src/path-geometry";

const near = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(tol);
const nearPt = (p: V2, x: number, y: number) => { near(p.x, x); near(p.y, y); };
const lines = (s: readonly Seg[]) => s.filter((x) => x.kind === "line");
const arcs = (s: readonly Seg[]) => s.filter((x): x is Extract<Seg, { kind: "arc" }> => x.kind === "arc");
const endOf = (s: Seg): V2 => (s.kind === "line" ? s.b : s.end);
const startOf = (s: Seg): V2 => (s.kind === "line" ? s.a : s.start);

describe("bent bars", () => {
  it("an L bar with a stated radius: two legs shortened by the tangent length and one quarter arc", () => {
    const segs = filletPath([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 600 }], [50]);
    expect(segs.map((s) => s.kind)).toEqual(["line", "arc", "line"]);
    nearPt(endOf(segs[0] as Seg), 950, 0);
    const arc = arcs(segs)[0] as Extract<Seg, { kind: "arc" }>;
    nearPt(arc.center, 950, 50);
    nearPt(arc.start, 950, 0);
    nearPt(arc.end, 1000, 50);
    expect(arc.ccw).toBe(true);
    near(arc.radius, 50);
    nearPt(startOf(segs[2] as Seg), 1000, 50);
    nearPt(endOf(segs[2] as Seg), 1000, 600);
  });
  it("a right turn is clockwise", () => {
    const arc = arcs(filletPath([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: -600 }], [50]))[0] as Extract<Seg, { kind: "arc" }>;
    expect(arc.ccw).toBe(false);
    nearPt(arc.center, 950, -50);
  });
  it("a U bar has two bends and keeps every segment continuous", () => {
    const segs = filletPath([{ x: 0, y: 600 }, { x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 600 }], [40, 40]);
    expect(arcs(segs)).toHaveLength(2);
    for (let i = 1; i < segs.length; i++) { const a = endOf(segs[i - 1] as Seg); const b = startOf(segs[i] as Seg); near(a.x, b.x); near(a.y, b.y); }
  });
  it("radius 0 is a sharp corner, only when stated", () => {
    expect(filletPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], [0]).map((s) => s.kind)).toEqual(["line", "line"]);
  });
  it("refuses a missing radius, a negative one, and one too large for its leg, in words", () => {
    expect(() => filletPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], [])).toThrow(/1 bend radius needed/);
    expect(() => filletPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], [-1])).toThrow(PathGeometryError);
    expect(() => filletPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], [150])).toThrow(/too large for the leg/);
    expect(() => filletPath([{ x: 0, y: 0 }], [])).toThrow(/at least two points/);
  });
  it("two bends sharing one short leg may not overlap", () => {
    expect(() => filletPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 200, y: 60 }], [50, 50])).toThrow(/too large for the leg/);
  });
});

describe("hooks", () => {
  it("a 90° hook turning left at the end of a bar along +x: arc about (end + r up), tail along +y", () => {
    const segs = endTurn({ x: 1000, y: 0 }, { x: 1, y: 0 }, "left", 90, 40, 120);
    const arc = arcs(segs)[0] as Extract<Seg, { kind: "arc" }>;
    nearPt(arc.center, 1000, 40);
    nearPt(arc.end, 1040, 40);
    const tail = lines(segs)[0] as Extract<Seg, { kind: "line" }>;
    nearPt(tail.a, 1040, 40);
    nearPt(tail.b, 1040, 160);
  });
  it("a 180° hook returns along the bar, on its stated side, with its tail", () => {
    const segs = endTurn({ x: 0, y: 0 }, { x: 1, y: 0 }, "right", 180, 25, 100);
    const arc = arcs(segs)[0] as Extract<Seg, { kind: "arc" }>;
    nearPt(arc.center, 0, -25);
    nearPt(arc.end, -0, -50);
    expect(arc.ccw).toBe(false);
    const tail = lines(segs)[0] as Extract<Seg, { kind: "line" }>;
    nearPt(tail.b, -100, -50);
  });
  it("a 135° hook leaves its tail 135° round from the bar", () => {
    const tail = lines(endTurn({ x: 0, y: 0 }, { x: 1, y: 0 }, "left", 135, 30, 80))[0] as Extract<Seg, { kind: "line" }>;
    near((tail.b.x - tail.a.x) / 80, Math.cos((135 * Math.PI) / 180));
    near((tail.b.y - tail.a.y) / 80, Math.sin((135 * Math.PI) / 180));
  });
  it("refuses an angle, radius or tail it can't draw", () => {
    expect(() => endTurn({ x: 0, y: 0 }, { x: 1, y: 0 }, "left", 0, 30, 80)).toThrow(/angle/);
    expect(() => endTurn({ x: 0, y: 0 }, { x: 1, y: 0 }, "left", 90, 0, 80)).toThrow(/radius/);
    expect(() => endTurn({ x: 0, y: 0 }, { x: 1, y: 0 }, "left", 90, 30, -1)).toThrow(/tail/);
  });
});

describe("true width", () => {
  it("draws both edges of a straight bar and caps its ends", () => {
    const edges = atWidth(filletPath([{ x: 0, y: 0 }, { x: 1000, y: 0 }], []), 16, false);
    expect(edges).toHaveLength(4);
    const ys = lines(edges).map((l) => (l as Extract<Seg, { kind: "line" }>).a.y).sort((a, b) => a - b);
    near(ys[0] as number, -8); near(ys[ys.length - 1] as number, 8);
  });
  const line = (s: Seg | undefined) => s as Extract<Seg, { kind: "line" }>;
  /** Every end meets exactly one other: a closed outline with nothing left hanging. */
  const closes = (edges: readonly Seg[]) => {
    const ends = edges.flatMap((s) => [startOf(s), endOf(s)]);
    for (const p of ends) expect(ends.filter((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-6)).toHaveLength(2);
  };
  it("meets both edges at a sharp corner, 20 wide through three points, turning either way", () => {
    for (const side of [1, -1]) {
      const edges = atWidth(filletPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: side * 100 }], [0]), 20, false);
      expect(edges).toHaveLength(6);
      closes(edges);
      const corners = edges.flatMap((s) => [startOf(s), endOf(s)]);
      for (const [x, y] of [[110, -10 * side], [90, 10 * side]] as const) expect(corners.filter((c) => Math.hypot(c.x - x, c.y - y) < 1e-6)).toHaveLength(2);
    }
  });
  it("meets them on a closed path, at corners that aren't square, and beside a rounded one", () => {
    const tie = atWidth(filletPath(rectCorners({ x: 0, y: 0 }, 300, 200), [0, 0, 0, 0], true), 20, true);
    expect(tie).toHaveLength(8);
    closes(tie);
    closes(atWidth(filletPath([{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 300, y: 60 }, { x: 320, y: 300 }], [0, 30]), 20, false));
  });
  it("cuts a very sharp corner square instead of running out to a spike", () => {
    const edges = atWidth(filletPath([{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 0, y: 60 }], [0]), 10, false);
    closes(edges);
    expect(Math.max(...edges.map((s) => Math.max(line(s).a.x, line(s).b.x)))).toBeLessThan(510);
  });
  it("says so when a corner can't be joined: a leg shorter than the width, or a path back on itself", () => {
    expect(() => atWidth(filletPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 5 }, { x: 200, y: 5 }], [0, 0]), 20, false)).not.toThrow();
    expect(() => atWidth(filletPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 5 }, { x: 0, y: 5 }], [0, 0]), 20, false)).toThrow(/too short for the width/);
    expect(() => atWidth(filletPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 0 }], [0]), 20, false)).toThrow(/doubles back/);
    expect(() => atWidth(filletPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 200, y: 50 }], [0, 50]), 20, false)).toThrow(/right against a rounded bend/);
  });
  it("offsets a bend concentrically, and refuses a radius no larger than half the bar", () => {
    const segs = filletPath([{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 500 }], [40]);
    const edges = atWidth(segs, 20, false);
    const radii = arcs(edges).map((a) => a.radius).sort((a, b) => a - b);
    near(radii[0] as number, 30); near(radii[1] as number, 50);
    expect(() => atWidth(filletPath([{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 500 }], [10]), 20, false)).toThrow(/half the width/);
    expect(() => atWidth(segs, 0, false)).toThrow(/diameter|width/);
  });
});

describe("closed ties", () => {
  const corners = rectCorners({ x: 0, y: 0 }, 300, 500);
  it("a rounded rectangle is four lines and four arcs that close", () => {
    const segs = filletPath(corners, [20, 20, 20, 20], true);
    expect(lines(segs)).toHaveLength(4);
    expect(arcs(segs)).toHaveLength(4);
    nearPt(endOf(segs[segs.length - 1] as Seg), (startOf(segs[0] as Seg)).x, (startOf(segs[0] as Seg)).y);
    near(pathLength([{ x: 0, y: 0 }, { x: 300, y: 0 }]), 300);
  });
  it("the tails of a hook at the lower-left corner point into the core", () => {
    const tails = cornerTails(corners, 0, 135, 75, 10);
    expect(tails).toHaveLength(2);
    for (const t of tails as Array<Extract<Seg, { kind: "line" }>>) { expect(t.b.x - t.a.x).toBeGreaterThan(0); expect(t.b.y - t.a.y).toBeGreaterThan(0); near(Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y), 75); }
    expect(() => cornerTails(corners, 0, 135, 0, 10)).toThrow(/tail/);
    expect(() => cornerTails(corners, 0, 190, 10, 10)).toThrow(/angle/);
  });
});

describe("arrays", () => {
  const path = [{ x: 0, y: 0 }, { x: 1000, y: 0 }];
  it("by spacing from the start, with the leftover reported", () => {
    const r = pointsAlong(path, { spacing: 300 });
    expect(r.points.map((p) => p.x)).toEqual([0, 300, 600, 900]);
    near(r.leftover, 100);
  });
  it("by count, end to end; centred spacing", () => {
    expect(pointsAlong(path, { count: 5 }).points.map((p) => p.x)).toEqual([0, 250, 500, 750, 1000]);
    expect(pointsAlong(path, { spacing: 300, align: "center" }).points.map((p) => Math.round(p.x))).toEqual([50, 350, 650, 950]);
    expect(pointsAlong(path, { count: 1, align: "center" }).points[0]).toEqual({ x: 500, y: 0 });
  });
  it("follows a bent path by arc length", () => {
    const r = pointsAlong([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], { count: 3 });
    nearPt(r.points[1] as V2, 100, 0);
    nearPt(r.points[2] as V2, 100, 100);
  });
  it("refuses neither or both of count and spacing, and bad values", () => {
    expect(() => pointsAlong(path, {})).toThrow(/either a count or a spacing/);
    expect(() => pointsAlong(path, { count: 3, spacing: 10 })).toThrow(/either a count or a spacing/);
    expect(() => pointsAlong(path, { count: 0 })).toThrow(/count/);
    expect(() => pointsAlong(path, { spacing: 0 })).toThrow(/spacing/);
    expect(() => pointsAlong([{ x: 0, y: 0 }], { count: 2 })).toThrow(/two points/);
  });
});

describe("bar sections", () => {
  it("a circle polygon has its corners on the circle", () => {
    const pts = circlePolygon({ x: 10, y: 20 }, 8, 24);
    expect(pts).toHaveLength(24);
    for (const p of pts) near(Math.hypot(p.x - 10, p.y - 20), 8);
    expect(() => circlePolygon({ x: 0, y: 0 }, 0, 24)).toThrow(/diameter|width/);
    expect(() => circlePolygon({ x: 0, y: 0 }, 8, 4)).toThrow(/8 sides/);
  });
});
