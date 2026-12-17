/**
 * @jest-environment node
 *
 * `boxFromEvidence` reads a box's turn from the shape itself, for a product whose placement can't seat it. It only
 * proposes a box: `matchesPartBox` still has to accept every face. A box out of level is "tilted"; a solid whose
 * edges aren't square proposes nothing. Fails on the old code: there was no turn but the file's placement.
 */
import { boxFromEvidence, matchesPartBox } from "../src/import/box-evidence";
import type { ImportExtrusion, ImportGeometry, ImportPoint } from "../src/import/types";

const P = (x: number, y: number, z: number): ImportPoint => ({ x, y, z });

function extrusion(base: readonly ImportPoint[], along: ImportPoint): ImportGeometry {
  const solid: ImportExtrusion = { base, along };
  return { extrusions: [solid], bounds: null, unread: null, boxEvidence: "extrusion" };
}

/** The six sides of the box `size` at `origin` turned `deg`, as faces; the top split into two triangles. */
function faces(origin: ImportPoint, deg: number, size: ImportPoint): ImportGeometry {
  const a = (deg * Math.PI) / 180;
  const at = (u: number, v: number, w: number) => P(origin.x + u * Math.cos(a) - v * Math.sin(a), origin.y + u * Math.sin(a) + v * Math.cos(a), origin.z + w);
  const c = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => at((i & 1 ? 0.5 : -0.5) * size.x, (i & 2 ? 0.5 : -0.5) * size.y, i & 4 ? size.z : 0));
  const quad = (...i: number[]) => i.map((k) => c[k]!);
  return {
    extrusions: [],
    bounds: null,
    unread: "a mesh",
    boxEvidence: { faces: [quad(0, 2, 3, 1), quad(4, 5, 7), quad(4, 7, 6), quad(0, 1, 5, 4), quad(1, 3, 7, 5), quad(3, 2, 6, 7), quad(2, 0, 4, 6)] },
  };
}

describe("boxFromEvidence", () => {
  it("reads a box lying along its length, its rectangle standing up", () => {
    // A 50 x 150 section standing in the plane x = 0, pushed 1400 mm along -y.
    const g = extrusion([P(0, 0, 2950), P(0, 0, 3000), P(150, 0, 3000), P(150, 0, 2950)], P(0, -1400, 0));
    const box = boxFromEvidence(g, 0);
    if (!box || box === "tilted") throw new Error("expected a box");
    expect(box.rotationDeg).toBe(0);
    expect(box.origin).toEqual({ x: 75, y: -700, z: 2950 });
    expect(box.size).toEqual({ x: 150, y: 1400, z: 50 });
    expect(matchesPartBox(g, box.origin, box.rotationDeg, box.size)).toBe(true);
  });

  it.each([0, 30, 89, 135, 200])("picks the quarter turn nearest the file's own (%d degrees)", (hint) => {
    const g = faces(P(1e7, -3e6, 12), 30, P(600, 400, 900));
    const box = boxFromEvidence(g, hint);
    if (!box || box === "tilted") throw new Error("expected a box");
    const diff = (((box.rotationDeg - hint) % 360) + 540) % 360 - 180;
    expect(Math.abs(diff)).toBeLessThanOrEqual(45 + 1e-9);
    expect(((box.rotationDeg % 90) + 90) % 90).toBeCloseTo(30, 9);
    expect(matchesPartBox(g, box.origin, box.rotationDeg, box.size)).toBe(true);
  });

  it("breaks an exact tie the same way, whichever way the edge runs and wherever the box is", () => {
    // A 1000 x 50 plan rectangle along 45 degrees, exactly halfway between two quarter turns from a hint of 0.
    const turns = new Set<number>();
    for (const [i, flip] of [[0, false], [1, true], [2, false], [3, true], [4, false], [5, true]] as const) {
      const o = P(123456.789 * (i + 1), 98765.4321 * i, 0);
      const s = Math.SQRT1_2;
      const at = (u: number, v: number) => P(o.x + (u - v) * s, o.y + (u + v) * s, 0);
      const base = [at(-500, -25), at(500, -25), at(500, 25), at(-500, 25)];
      const g = extrusion(flip ? [...base].reverse() : base, P(0, 0, 600));
      const box = boxFromEvidence(g, 0);
      if (!box || box === "tilted") throw new Error("expected a box");
      turns.add(Math.round(box.rotationDeg * 1e6) / 1e6);
      expect(Math.round(box.size.x * 1e6) / 1e6).toBe(1000);
      expect(matchesPartBox(g, box.origin, box.rotationDeg, box.size)).toBe(true);
    }
    expect([...turns]).toEqual([45]);
  });

  it("isn't misled by a level diagonal across a top split into triangles", () => {
    // The diagonal of a 600 x 400 top is longer than either side, at 33.7 degrees.
    const box = boxFromEvidence(faces(P(0, 0, 0), 0, P(600, 400, 900)), 0);
    expect(box !== "tilted" && box?.rotationDeg).toBe(0);
  });

  it.each([500_000_000, 4_000_000_000])("keeps thin bars exact across a quarter turn at northing %d mm", (northing) => {
    const origin = P(500_000_000, northing, 0);
    const size = P(4000, 50, 100);
    for (let deg = 0.5; deg < 90; deg += 0.5) {
      const { boxEvidence } = faces(origin, deg, size);
      if (!boxEvidence || typeof boxEvidence === "string") throw new Error("expected faces");
      const base = boxEvidence.faces[0]!;
      const g = extrusion(base, P(0, 0, size.z));
      expect(matchesPartBox(g, origin, deg, size)).toBe(true);
      const box = boxFromEvidence(g, deg);
      if (!box || box === "tilted") throw new Error(`lost the box at ${deg} degrees`);
      expect(matchesPartBox(g, box.origin, box.rotationDeg, size)).toBe(true);
      const rounded = (n: number) => Math.round(n * 1e6) / 1e6;
      const stored = P(rounded(box.size.x), rounded(box.size.y), rounded(box.size.z));
      expect(matchesPartBox(g, box.origin, box.rotationDeg, stored)).toBe(true);
      const skew = base.map((p, i) => i === 3 ? P(p.x + 0.00001, p.y, p.z) : p);
      expect(matchesPartBox(extrusion(skew, P(0, 0, size.z)), box.origin, box.rotationDeg, stored)).toBe(false);
    }
  });

  it("calls a square box out of level tilted", () => {
    const s = Math.SQRT1_2;
    const g = extrusion([P(0, 0, 0), P(100 * s, 0, 100 * s), P(100 * s, 100, 100 * s), P(0, 100, 0)], P(-3000 * s, 0, 3000 * s));
    expect(boxFromEvidence(g)).toBe("tilted");
  });

  it.each<[string, ImportGeometry]>([
    ["a tilted profile with an open loop", extrusion([P(0, 0, 0), P(100, 0, 100), P(100, 100, 100), P(0, 100, 0), P(0, 10, 0)], P(-3000, 0, 3000))],
    ["a skewed push", extrusion([P(0, 0, 0), P(100, 0, 0), P(100, 100, 0), P(0, 100, 0)], P(10, 0, 3000))],
    ["a parallelogram", extrusion([P(0, 0, 0), P(100, 0, 0), P(110, 100, 0), P(10, 100, 0)], P(0, 0, 3000))],
    ["a flat outline", extrusion([P(0, 0, 0), P(100, 0, 0), P(100, 100, 0), P(0, 100, 0)], P(0, 0, 0))],
    ["no evidence", { extrusions: [], bounds: null, unread: "a mesh" }],
  ])("proposes nothing for %s", (_what, g) => {
    expect(boxFromEvidence(g)).toBeNull();
  });

  it("proposes a box for faces that aren't one, and the face check refuses it", () => {
    const g = faces(P(0, 0, 0), 0, P(600, 400, 900));
    const evidence = g.boxEvidence;
    if (!evidence || typeof evidence === "string") throw new Error("expected faces");
    // One top corner raised 10 mm: still level edges on the sides, but no longer a box.
    const raised = { ...g, boxEvidence: { faces: evidence.faces.map((f) => f.map((p) => (p.x > 0 && p.y > 0 && p.z > 0 ? { ...p, z: p.z + 10 } : p))) } };
    const box = boxFromEvidence(raised, 0);
    if (!box || box === "tilted") throw new Error("expected a proposal");
    expect(matchesPartBox(raised, box.origin, box.rotationDeg, box.size)).toBe(false);
  });
});
