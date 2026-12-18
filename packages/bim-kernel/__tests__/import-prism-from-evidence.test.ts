/**
 * @jest-environment node
 *
 * `prismFromEvidence` reads an upright prism or cylinder from one exact extrusion, or from faces, and checks every
 * face against the prism it would store. It never rounds a shape into one: a slanted push is "tilted", and an outline
 * that doubles back, crosses or touches itself, or faces that leave a gap or overlap, give nothing.
 */
import { LYING_PRISM, matchesPrismFaces, prismFromEvidence, TILTED_PRISM, TOO_MANY_CORNERS, type EvidencePrism } from "../src/import/prism-evidence";
import type { ImportExtrusion, ImportGeometry, ImportPoint } from "../src/import/types";

const P = (x: number, y: number, z: number): ImportPoint => ({ x, y, z });
type Q = readonly [number, number];

function extrusion(outline: readonly Q[], z: number, along: ImportPoint, extra: Partial<ImportExtrusion> = {}): ImportGeometry {
  const solid: ImportExtrusion = { base: outline.map(([x, y]) => P(x, y, z)), along, ...extra };
  return { extrusions: [solid], bounds: null, unread: null, boxEvidence: extra.circle ? "circle" : "extrusion" };
}

/** The faces of the upright prism of `outline` (counter-clockwise) from `z0` to `z1`, top and bottom whole, each run outward. */
function prismFaces(outline: readonly Q[], z0: number, z1: number): ImportPoint[][] {
  const bottom = [...outline].reverse().map(([x, y]) => P(x, y, z0));
  const top = outline.map(([x, y]) => P(x, y, z1));
  const sides = outline.map(([x, y], i) => {
    const [u, v] = outline[(i + 1) % outline.length]!;
    return [P(x, y, z0), P(u, v, z0), P(u, v, z1), P(x, y, z1)];
  });
  return [bottom, top, ...sides];
}

const faces = (list: readonly (readonly ImportPoint[])[]): ImportGeometry => ({ extrusions: [], bounds: null, unread: "a mesh", boxEvidence: { faces: list } });

const L: Q[] = [[0, 0], [600, 0], [600, 200], [200, 200], [200, 500], [0, 500]];

/** The world outline of a proposed prism. */
function world(prism: EvidencePrism): Q[] {
  if (prism.shape.kind !== "extrusion") throw new Error("expected an extrusion");
  const a = (prism.rotationDeg * Math.PI) / 180;
  return prism.shape.profile.map((p): Q => [prism.origin.x + p.x * Math.cos(a) - p.y * Math.sin(a), prism.origin.y + p.x * Math.sin(a) + p.y * Math.cos(a)]);
}

function expectSameRing(got: readonly Q[], want: readonly Q[], digits = 6): void {
  expect(got).toHaveLength(want.length);
  const start = got.findIndex((p) => Math.abs(p[0] - want[0]![0]) < 1e-3 && Math.abs(p[1] - want[0]![1]) < 1e-3);
  expect(start).toBeGreaterThanOrEqual(0);
  want.forEach((p, i) => {
    expect(got[(start + i) % got.length]![0]).toBeCloseTo(p[0], digits);
    expect(got[(start + i) % got.length]![1]).toBeCloseTo(p[1], digits);
  });
}

const prism = (g: ImportGeometry, hint = 0): EvidencePrism => {
  const found = prismFromEvidence(g, hint);
  if (!found || typeof found === "string") throw new Error(`expected a prism, got ${String(found)}`);
  return found;
};

describe("prismFromEvidence: from one extrusion", () => {
  it.each([0, 30, 135, 271.5])("seats an L-shaped outline far from the origin at the hint's turn %s", (hint) => {
    const far = L.map(([x, y]): Q => [x + 1e7, y - 3e6]);
    const found = prism(extrusion(far, 250, P(0, 0, 2400)), hint);
    expect(found.rotationDeg).toBeCloseTo(hint, 9);
    expect(found.origin.z).toBe(250);
    expect(found.height).toBe(2400);
    expectSameRing(world(found), far, 5);
  });

  it("reads a push downward as a prism standing on its lower face", () => {
    const found = prism(extrusion(L, 1000, P(0, 0, -1000)));
    expect(found.origin.z).toBe(0);
    expect(found.height).toBe(1000);
  });

  it("stores a clockwise outline counter-clockwise, and leaves out repeated and in-line points", () => {
    const found = prism(extrusion([[0, 0], [0, 500], [0, 500], [200, 500], [200, 200], [400, 200], [600, 200], [600, 0], [0, 0]], 0, P(0, 0, 100)));
    expectSameRing(world(found), L);
  });

  it("reads a solid circle as an upright cylinder, its point the centre of its bottom", () => {
    const found = prism(extrusion([[100, 0], [0, 100], [-100, 0], [0, -100]].map(([x, y]): Q => [x! + 5e6, y! + 5e6]), 30, P(0, 0, 900), { circle: { centre: P(5e6, 5e6, 30), radius: 100 } }));
    expect(found).toEqual({ origin: { x: 5e6, y: 5e6, z: 30 }, rotationDeg: 0, height: 900, shape: { kind: "cylinder", radius: 100 } });
  });

  it("says a prism pushed level lies on its side", () => {
    expect(prismFromEvidence(extrusion(L.map(([x]): Q => [x, 0]), 0, P(0, 0, 0), { base: L.map(([x, y]) => P(0, x, y)), along: P(800, 0, 0) }))).toBe(LYING_PRISM);
  });

  it("calls a slanted push, or an outline not level, tilted", () => {
    expect(prismFromEvidence(extrusion(L, 0, P(1, 0, 1000)))).toBe(TILTED_PRISM);
    expect(prismFromEvidence(extrusion(L.map(([x, y]): Q => [x, y]), 0, P(0, 0, 1000), { base: L.map(([x, y], i) => P(x, y, i === 2 ? 0.01 : 0)) }))).toBe(TILTED_PRISM);
  });

  it("says when an outline has more real corners than a part keeps", () => {
    const star = Array.from({ length: 66 }, (_, i): Q => [(i % 2 ? 300 : 500) * Math.cos((i * Math.PI) / 33), (i % 2 ? 300 : 500) * Math.sin((i * Math.PI) / 33)]);
    expect(prismFromEvidence(extrusion(star, 0, P(0, 0, 100)))).toBe(TOO_MANY_CORNERS);
    expect(prism(extrusion(star.slice(0, 64), 0, P(0, 0, 100))).shape).toMatchObject({ kind: "extrusion" });
  });

  it.each<[string, Q[]]>([
    ["crosses itself", [[0, 0], [600, 400], [600, 0], [0, 400]]],
    ["touches itself at a corner", [[0, 0], [300, 0], [300, 300], [600, 300], [600, 600], [300, 600], [300, 300], [0, 300]]],
    ["doubles back (a spike)", [[0, 0], [600, 0], [900, 0], [600, 0], [600, 400], [0, 400]]],
    ["runs along one side twice", [[0, 0], [600, 0], [600, 400], [300, 400], [300, 0.0000001], [300, 400], [0, 400]]],
    ["has no area", [[0, 0], [300, 0], [600, 0]]],
  ])("gives nothing for an outline that %s", (_what, outline) => {
    expect(prismFromEvidence(extrusion(outline, 0, P(0, 0, 100)))).toBeNull();
  });

  it("gives nothing for holes, an outer bound only, cut tops, or a second solid", () => {
    expect(prismFromEvidence(extrusion(L, 0, P(0, 0, 100), { holes: [[P(50, 50, 0), P(100, 50, 0), P(100, 100, 0)]] }))).toBeNull();
    expect(prismFromEvidence(extrusion(L, 0, P(0, 0, 100), { outerBound: true }))).toBeNull();
    expect(prismFromEvidence(extrusion(L, 0, P(0, 0, 100), { topCuts: [{ point: P(0, 0, 50), normal: P(0, 0, 1) }] }))).toBeNull();
    const two = extrusion(L, 0, P(0, 0, 100));
    expect(prismFromEvidence({ ...two, extrusions: [...two.extrusions, ...two.extrusions] })).toBeNull();
  });

  it("does not take a faceted outline the reader recognised as a circle for a cylinder", () => {
    const octagon = Array.from({ length: 8 }, (_, i): Q => [100 * Math.cos((i * Math.PI) / 4), 100 * Math.sin((i * Math.PI) / 4)]);
    const g = extrusion(octagon, 0, P(0, 0, 100));
    const solid = { ...g.extrusions[0]!, circle: { centre: P(0, 0, 0), radius: 100 } };
    expect(prism({ ...g, extrusions: [solid] }).shape.kind).toBe("extrusion");
  });
});

describe("prismFromEvidence: from faces, every one checked", () => {
  it("leaves a large multi-level mesh linked at the reader's face and corner limits", () => {
    const face = Array.from({ length: 64 }, (_, i) => P(Math.cos(i * Math.PI / 32), Math.sin(i * Math.PI / 32), i % 3));
    expect(prismFromEvidence(faces(Array.from({ length: 4096 }, () => face)))).toBeNull();
  });

  it("reads an L-shaped prism from whole faces far from the origin", () => {
    const far = L.map(([x, y]): Q => [x - 2e6, y + 7e6]);
    const found = prism(faces(prismFaces(far, 100, 1100)), 30);
    expectSameRing(world(found), far, 5);
    expect(found.height).toBe(1000);
  });

  it("reads it from triangles, its sides split along their diagonals", () => {
    const list = prismFaces(L, 0, 1000).flatMap((f) => (f.length === 4 ? [[f[0]!, f[1]!, f[2]!], [f[0]!, f[2]!, f[3]!]] : [f]));
    expect(prism(faces(list)).height).toBe(1000);
  });

  it.each<[string, (list: ImportPoint[][]) => ImportPoint[][]]>([
    ["the top is missing", (list) => [list[0]!, ...list.slice(2)]],
    ["a side is missing", (list) => list.slice(0, -1)],
    ["a side is turned inward", (list) => list.map((f, i) => (i === 3 ? [...f].reverse() : f))],
    ["the bottom is turned up", (list) => list.map((f, i) => (i === 0 ? [...f].reverse() : f))],
    ["a top face doubles back along an internal edge", (list) => list.map((f, i) => i === 1 ? [f[0]!, P(50, 50, 1000), ...f] : f)],
    ["a face is there twice", (list) => [...list, list[2]!]],
    ["the top is a different outline", (list) => list.map((f, i) => (i === 1 ? [P(0, 0, 1000), P(600, 0, 1000), P(600, 200, 1000), P(0, 500, 1000)] : f))],
    ["a corner is at a third height", (list) => list.map((f, i) => (i === 2 ? [P(0, 0, 0), P(600, 0, 0), P(600, 0, 600), P(0, 0, 1000)] : f))],
  ])("gives nothing when %s", (_what, change) => {
    expect(prismFromEvidence(faces(change(prismFaces(L, 0, 1000))))).toBeNull();
  });

  it("refuses a top split across the notch of the L, so one triangle reaches outside it", () => {
    // Corners 0..5 of the L. A fan from corner 1 puts the triangle 1-3-5 over the notch, outside the outline,
    // while another covers the same area twice inside: the sum is right but the cover isn't.
    const z = 1000;
    const c = L.map(([x, y]) => P(x, y, z));
    const top = [[c[1]!, c[2]!, c[3]!], [c[1]!, c[3]!, c[5]!], [c[3]!, c[4]!, c[5]!], [c[1]!, c[5]!, c[0]!]];
    const list = prismFaces(L, 0, z);
    const found = prism(faces(list));
    expect(matchesPrismFaces([list[0]!, ...top, ...list.slice(2)], found)).toBe(false);
  });

  it("gives nothing for faces with a hole through them (two outlines on the bottom)", () => {
    const outer: Q[] = [[0, 0], [600, 0], [600, 600], [0, 600]];
    const inner: Q[] = [[200, 200], [200, 400], [400, 400], [400, 200]];
    const list = [...prismFaces(outer, 0, 100), ...prismFaces(inner, 0, 100).map((f) => [...f].reverse())];
    expect(prismFromEvidence(faces(list))).toBeNull();
  });
});
