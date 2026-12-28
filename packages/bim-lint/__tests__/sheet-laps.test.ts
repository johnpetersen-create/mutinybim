// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Thin sheets on each other: which edges are free, how far they lap, and
 * whether what runs down gets behind. Named for no trade: flashing, siding,
 * shingles and deck laps are the same shapes.
 */
import {
  edgeFall, edgeTouches, freeEdges, lappedEdges, leadsBehind, loftConvex, openSide, p3, panelOfBody, sheetLaps, sheetPanel, sideOfPanel, uncoveredStretches,
  type Convex, type P3, type SheetPanel,
} from "../src";

/** A sheet 1 mm thick on `ring`, thickened along `up`. */
const body = (ring: readonly P3[], up: P3): Convex => loftConvex(ring, ring.map((p) => p3(p.x + up.x, p.y + up.y, p.z + up.z)));
const panels = (...bodies: readonly Convex[]): SheetPanel[] => bodies.map((b) => {
  const panel = panelOfBody(b);
  if (!panel) throw new Error("not a sheet");
  return panel;
});
/** Turned to face `way`. */
const facing = (list: readonly SheetPanel[], way: P3) => openSide(list, [(p) => (p.normal.x * way.x + p.normal.y * way.y + p.normal.z * way.z > 0 ? 1 : -1)]).flatMap((p) => p ?? []);
/** An upright sheet facing -y, its back at y. */
const wall = (x0: number, x1: number, z0: number, z1: number, y = 0) =>
  facing(panels(body([p3(x0, y, z0), p3(x1, y, z0), p3(x1, y, z1), p3(x0, y, z1)], p3(0, -1, 0))), p3(0, -1, 0));
/** A sheet from (y0, z0) to (y1, z1), 1000 mm wide, facing up. */
const slope = (y0: number, z0: number, y1: number, z1: number) =>
  facing(panels(body([p3(0, y0, z0), p3(1000, y0, z0), p3(1000, y1, z1), p3(0, y1, z1)], p3(0, 0, 1))), p3(0, 0, 1));

const sheet = (list: readonly SheetPanel[]) => ({ panels: list, edges: freeEdges(list) });
const lapsOf = (a: readonly SheetPanel[], b: readonly SheetPanel[]) => sheetLaps(sheet(a), sheet(b), 3).map((l) => Math.round(l.lapMm));
const lap = (over: readonly SheetPanel[], under: readonly SheetPanel[]) => {
  const on = lappedEdges(freeEdges(over), under, 3);
  return { mm: lapsOf(over, under), caught: on.some((l) => leadsBehind(edgeFall(l.edge).fall, true)), drawn: on.map((l) => l.drawn) };
};

describe("one sheet over another", () => {
  it("sheds on a wall when the upper sheet is outside, and catches water when the lower one is", () => {
    const lower = wall(0, 1000, 0, 1000), upper = wall(0, 1000, 900, 2000, -1);
    expect(lap(upper, lower)).toMatchObject({ mm: [100], caught: false });
    expect(lap(upper, lower).drawn.every((d) => d === 1)).toBe(true);
    // The same two bodies the other way round: the lower sheet's top edge stands open.
    expect(lap(wall(0, 1000, 0, 1000, -1), wall(0, 1000, 900, 2000))).toMatchObject({ mm: [100], caught: true });
  });

  it("reads the real slope of a sill or a roof", () => {
    // Falls toward -y: the uphill length goes on top.
    const low = slope(0, 0, 500, 25), high = slope(400, 21, 900, 46);
    expect(lap(high, low)).toMatchObject({ mm: [100], caught: false });
    expect(lap(low, high).caught).toBe(true);
    // The same joint falling the other way by mistake: now the order is wrong.
    expect(lap(slope(400, 5, 900, -20), slope(0, 25, 500, 0)).caught).toBe(true);
    // Too flat to run: no order sheds, so nothing is caught and the bond decides.
    const flat = freeEdges(slope(0, 0, 500, 1)).map((e) => edgeFall(e).fall);
    expect(new Set(flat)).toEqual(new Set(["level"]));
  });

  it("measures a lap where the sheets lie on each other, never across a hole", () => {
    // A sheet with a hole 100 wide, and a piece in two parts: one laps the hole 100 all round, one lies further along.
    // The hole's left edge faces the further part's left edge, and most of what is between them is not both sheets.
    const field = [...wall(0, 300, 0, 1000), ...wall(300, 400, 0, 300), ...wall(300, 400, 700, 1000), ...wall(400, 1000, 0, 1000)];
    const collar = [...wall(200, 500, 200, 800, -1), ...wall(700, 900, 200, 800, -1)];
    expect(Math.min(...lapsOf(collar, field))).toBe(100);
  });

  it("doesn't call a vertical seam reversed, whichever side is over", () => {
    const left = wall(0, 500, 0, 1000), right = wall(420, 900, 0, 1000, -1);
    const seam = lappedEdges(freeEdges(right), left, 3).filter((l) => Math.abs(l.edge.out.x) > 0.9);
    expect(seam.map((l) => edgeFall(l.edge).fall)).toEqual(["side"]);
    expect(lapsOf(right, left)).toEqual([80]);
  });

  it("measures a splice in a strip along the strip, not across its width", () => {
    // 100 wide, lapped 150 end to end: 100 is not the lap. A few mm out of line changes nothing.
    for (const off of [0, 5]) expect(lapsOf(wall(off, 100 + off, 850, 2000, -1), wall(0, 100, 0, 1000))).toEqual([150]);
    // A strip over the edge of a sheet has only its own side to measure from.
    expect(lapsOf(wall(900, 1000, 0, 1000, -1), wall(0, 1000, -500, 1500))).toEqual([100]);
  });

  it("has no lap where sheets stand apart or only meet at an edge", () => {
    expect(lap(wall(0, 1000, 900, 2000, -10), wall(0, 1000, 0, 1000)).mm).toEqual([]);
    expect(lap(wall(0, 1000, 1000, 2000), wall(0, 1000, 0, 1000)).mm.every((length) => length <= 0)).toBe(true);
  });
});

describe("a bent sheet", () => {
  // A leg up the wall, and a cap that runs out from its foot and falls.
  const leg = body([p3(0, 0, 0), p3(1000, 0, 0), p3(1000, 0, 100), p3(0, 0, 100)], p3(0, -1, 0));
  const cap = body([p3(0, 0, 0), p3(1000, 0, 0), p3(1000, -40, -5), p3(0, -40, -5)], p3(0, 0, 1));
  const sheets = panels(leg, cap);

  it("carries the open side round its fold", () => {
    const [up, out] = openSide(sheets, [(p) => (Math.abs(p.normal.y) > 0.9 ? (p.normal.y < 0 ? 1 : -1) : 0)]);
    expect(up?.normal.y).toBeCloseTo(-1);
    expect(out && out.normal.z > 0).toBe(true);
  });

  it("has no free edge at the fold, and laps are measured down to it", () => {
    const edges = freeEdges(sheets);
    expect(edges.filter((e) => Math.abs(e.out.z) > 0.9 && Math.abs(e.from.z) < 2)).toEqual([]);
    const behind = wall(0, 1000, -200, 40, 2);
    expect(lapsOf(sheets, behind)).toEqual([40]);
  });

  it("takes a leaf that runs one thickness past the leaf it meets as their corner, and a real slit as open", () => {
    // A head leaf over a side leaf: the head's end stands 1.5 mm past the side's outer face.
    const head = (x0: number) => body([p3(x0, 0, 1000), p3(500, 0, 1000), p3(500, 100, 1000), p3(x0, 100, 1000)], p3(0, 0, 1.5));
    const side = body([p3(0, 0, 0), p3(0, 100, 0), p3(0, 100, 1000), p3(0, 0, 1000)], p3(1.5, 0, 0));
    const ends = (x0: number) => freeEdges(panels(head(x0), side)).filter((e) => e.out.x < -0.9 && e.from.z > 990);
    expect(ends(-1.5)).toEqual([]);
    expect(ends(-20)).toHaveLength(1);
    expect(ends(4)).toHaveLength(1);
  });

  it("doesn't carry the open side across a corner two leaves only share a point of", () => {
    // The strips on top of two walls that meet at a corner, and the second wall's leg, which touches the first strip only there.
    const first = body([p3(0, 0, 100), p3(500, 0, 100), p3(500, 100, 100), p3(0, 100, 100)], p3(0, 0, 1));
    const legAtCorner = body([p3(500, 100, 0), p3(500, 600, 0), p3(500, 600, 100), p3(500, 100, 100)], p3(1, 0, 0));
    const up = (p: SheetPanel) => (Math.abs(p.normal.z) > 0.9 ? (p.normal.z > 0 ? 1 : -1) : 0);
    expect(openSide(panels(first, legAtCorner), [up]).map((p) => p !== null)).toEqual([true, false]);
  });

  it("says nothing about a panel no side is known for", () => {
    expect(openSide(sheets, [])).toEqual([null, null]);
  });
});

it("reads a wall face in pieces round an opening as one sheet", () => {
  const face = [wall(0, 1000, 0, 500), wall(0, 300, 500, 900), wall(700, 1000, 500, 900), wall(0, 1000, 900, 1500)].flat();
  const inside = freeEdges(face).filter((e) => e.from.x > 1 && e.from.x < 999 && e.to.x > 1 && e.to.x < 999);
  expect(inside.map((e) => Math.round(e.lengthMm / 10) * 10)).toEqual([400, 400, 400, 400]);
});

it("leaves the length of an edge nothing touches", () => {
  const [bottom] = freeEdges(wall(0, 1000, 0, 1000)).filter((e) => e.out.z < -0.9);
  if (!bottom) throw new Error("no bottom edge");
  const covered = edgeTouches(bottom, wall(-50, 600, -100, 100, -1).map((p) => p.solid), 3);
  expect(uncoveredStretches([[0, 1]], covered).map(([a, b]) => Math.round((b - a) * bottom.lengthMm))).toEqual([397]);
});

it("isn't a sheet when it is nearly as thick as it is wide", () => {
  const bead = loftConvex([p3(0, 0, 0), p3(1000, 0, 0), p3(1000, 10, 0), p3(0, 10, 0)], [p3(0, 0, 8), p3(1000, 0, 8), p3(1000, 10, 8), p3(0, 10, 8)]);
  expect(panelOfBody(bead)).toBeNull();
  expect(sheetPanel([], p3(0, 0, 1), 1)).toBeNull();
});

it("says which of two sheets lies behind the other, and nothing of two that lie side by side", () => {
  const [back] = wall(0, 1000, 0, 1000), [front] = wall(200, 300, 200, 300, -20), [beside] = wall(1100, 1300, 0, 1000, -20), [flat] = slope(0, 0, 500, 0);
  if (!back || !front || !beside || !flat) throw new Error("no panel");
  expect([sideOfPanel(front, back), sideOfPanel(back, front), sideOfPanel(beside, back), sideOfPanel(flat, back), sideOfPanel(back, back)]).toEqual([1, -1, 0, 0, 0]);
});
