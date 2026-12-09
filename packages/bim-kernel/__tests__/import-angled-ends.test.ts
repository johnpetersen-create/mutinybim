/**
 * @jest-environment node
 *
 * A wall's footprint read as one straight piece of one thickness whose ends
 * may be cut at an angle (a mitred corner): points on a straight edge are
 * dropped, each measured against the outline as given, then a four-corner
 * footprint with two parallel long sides and ends no sharper than 30 degrees
 * gives a centre line between the middles of its end edges. The answer is
 * the same from every starting corner; a curve, a taper, a step or an L is
 * not one.
 *
 * Fails on the old code: there was no reading of a footprint with angled
 * ends, and no dropping of points on an edge.
 */
import { angledEndsAxis, straightPieceAxis, withoutPointsOnEdges, type Vec2 } from "../src";

const P = (x: number, y: number): Vec2 => ({ x, y });

function everyStart(outline: readonly Vec2[]): Vec2[][] {
  const out: Vec2[][] = [];
  for (const way of [outline, [...outline].reverse()]) for (let i = 0; i < way.length; i++) out.push([...way.slice(i), ...way.slice(0, i)]);
  return out;
}

const r1 = (n: number) => Math.round(n * 10) / 10 + 0;
const line = (a: { start: Vec2; end: Vec2 }) => [`${r1(a.start.x)},${r1(a.start.y)}`, `${r1(a.end.x)},${r1(a.end.y)}`].sort();

/** A wall 200 thick along +x, outer face y = 0 from 0 to 8000, both ends mitred at 45 degrees, with a point on its inner face where another wall touches it. */
const mitred = [P(0, 0), P(8000, 0), P(7800, 200), P(4125, 200), P(200, 200)];

describe("points on a straight edge", () => {
  it("are dropped, and nothing else", () => {
    expect(withoutPointsOnEdges(mitred)).toEqual([P(0, 0), P(8000, 0), P(7800, 200), P(200, 200)]);
    expect(withoutPointsOnEdges([P(0, 0), P(3000, 0), P(6000, 0.3), P(6000, 200), P(0, 200)])).toHaveLength(4);
  });

  it("are measured against the outline as given, so a finely faceted curve keeps its facets", () => {
    // An arc of radius 600 m faceted every 100 mm bows 7.5 mm over 6 m; each facet is within 0.5 mm of the next.
    const R = 600_000;
    const bow = (x: number) => Math.sqrt(R * R - x * x) - Math.sqrt(R * R - 3000 * 3000);
    const xs: number[] = [];
    for (let x = -3000; x <= 3000; x += 100) xs.push(x);
    const arc = [...xs.map((x) => P(x, bow(x))), ...[...xs].reverse().map((x) => P(x, bow(x) + 200))];
    const kept = withoutPointsOnEdges(arc);
    expect(kept.length).toBeGreaterThan(4);
    // Every point of the arc is within 0.5 mm of the outline that is kept.
    const near = (p: Vec2) => Math.min(...kept.map((a, i) => {
      const b = kept[(i + 1) % kept.length] as Vec2;
      const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2));
      return Math.hypot(p.x - (a.x + t * (b.x - a.x)), p.y - (a.y + t * (b.y - a.y)));
    }));
    expect(Math.max(...arc.map(near))).toBeLessThanOrEqual(0.5);
    expect(straightPieceAxis(arc)).toBeNull();
  });
});

describe("a footprint with angled ends", () => {
  it("reads the same centre line, thickness and end angles from every starting corner, both ways round", () => {
    const readings = everyStart(withoutPointsOnEdges(mitred)).map((o) => {
      const a = angledEndsAxis(o);
      return a ? { line: line(a), thickness: r1(a.thickness), angles: [...a.endAnglesDeg].map((d) => Math.round(d)).sort() } : null;
    });
    for (const x of readings) expect(x).toEqual({ line: ["100,100", "7900,100"], thickness: 200, angles: [45, 45] });
  });

  it("reads one end cut at 45 degrees and one square, and a 30-degree end", () => {
    expect(straightPieceAxis([P(0, 0), P(6000, 0), P(5800, 200), P(0, 200)])).toMatchObject({ angled: true, axis: { start: { x: 0, y: 100 }, end: { x: 5900, y: 100 }, thickness: 200 } });
    const steep = 200 / Math.tan((30 * Math.PI) / 180);
    expect(straightPieceAxis([P(0, 0), P(6000, 0), P(6000 - steep, 200), P(0, 200)])?.angled).toBe(true);
  });

  it.each([
    ["an end cut at 20 degrees", [P(0, 0), P(6000, 0), P(6000 - 200 / Math.tan((20 * Math.PI) / 180), 200), P(0, 200)]],
    ["a taper, 200 to 300 thick", [P(0, 0), P(6000, 0), P(6000, 300), P(0, 200)]],
    ["a 50 mm step in one face", [P(0, 0), P(6000, 0), P(6000, 200), P(3000, 200), P(3000, 250), P(0, 250)]],
    ["an L", [P(0, 0), P(3000, 0), P(3000, 200), P(200, 200), P(200, 3000), P(0, 3000)]],
    ["a piece thicker than it is long", [P(0, 0), P(300, 0), P(500, 1000), P(-200, 1000)]],
  ])("%s is not one straight piece from any corner", (_name, outline) => {
    for (const start of everyStart(outline)) expect(straightPieceAxis(start)).toBeNull();
  });

  it("a rectangle with a point on a face is still read as a rectangle, not as angled", () => {
    expect(straightPieceAxis([P(0, 0), P(3000, 0), P(6000, 0), P(6000, 200), P(0, 200)])).toMatchObject({ angled: false, axis: { thickness: 200 } });
  });
});
