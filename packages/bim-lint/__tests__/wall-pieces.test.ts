/**
 * The solids of a wall whose top or base slopes or steps along it: together
 * they are the wall, no more and no less, and no cut between them hides how
 * deep something runs into it.
 */
import type { WallBodyPoint } from "@permitzip/bim-kernel";
import { boxConvex, p3, penetration, verticalSpan, type Convex } from "../src/geometry/convex";
import { profiledWallPieces } from "../src/geometry/wall-pieces";

const LENGTH = 6000, HALF = 100, FLOOR = 500;
const at = (s: number, side: -1 | 1) => ({ x: s, y: side * HALF });
const solids = (rows: ReadonlyArray<readonly [number, number, number]>) => {
  const profile: WallBodyPoint[] = rows.map(([atMm, baseMm, topMm]) => ({ atMm, baseMm, topMm }));
  return profiledWallPieces(profile, LENGTH, FLOOR, at);
};
/** The lowest and highest point of the wall over a station. */
const spanAt = (pieces: readonly Convex[], s: number) => {
  const spans = pieces.flatMap((piece) => verticalSpan(piece, s, 0) ?? []);
  return [Math.min(...spans.map((q) => q.lo)) - FLOOR, Math.max(...spans.map((q) => q.hi)) - FLOOR];
};
const box = (s0: number, s1: number, z0: number, z1: number) => boxConvex({ min: p3(s0, -HALF - 200, FLOOR + z0), max: p3(s1, HALF + 200, FLOOR + z1) });
const depth = (pieces: readonly Convex[], body: Convex) => Math.max(...pieces.map((piece) => penetration(body, piece, "separation")));

const SLOPED = [[0, 0, 2000], [6000, 0, 4000]] as const;
const STEPPED = [[0, 0, 2000], [3000, 0, 2000], [3000, 0, 4000], [6000, 0, 4000]] as const;
const GABLE = [[0, 0, 2000], [3000, 0, 4000], [6000, 0, 2000]] as const;
const VALLEY = [[0, 0, 4000], [3000, 0, 2000], [6000, 0, 4000]] as const;
const SPLIT_LEVEL = [[0, 0, 2000], [3000, 0, 2000], [3000, 1000, 3000], [6000, 1000, 3000]] as const;
const TO_A_POINT = [[0, 0, 0], [6000, 0, 3000]] as const;

describe("a wall with a sloped or stepped top or base", () => {
  it.each([
    ["sloped", SLOPED, 1, [[1500, 0, 2500], [4500, 0, 3500]]],
    ["stepped", STEPPED, 2, [[1500, 0, 2000], [4500, 0, 4000]]],
    ["gable", GABLE, 1, [[1500, 0, 3000], [3000, 0, 4000], [4500, 0, 3000]]],
    ["valley", VALLEY, 2, [[1500, 0, 3000], [3000, 0, 2000], [4500, 0, 3000]]],
    ["split level", SPLIT_LEVEL, 3, [[1500, 0, 2000], [4500, 1000, 3000]]],
    ["to a point", TO_A_POINT, 1, [[1500, 0, 750], [4500, 0, 2250]]],
  ] as const)("%s: the solids are the wall", (_name, profile, count, rows) => {
    const pieces = solids(profile);
    expect(pieces).toHaveLength(count);
    for (const [s, base, top] of rows) {
      const [lo, hi] = spanAt(pieces, s);
      expect(lo).toBeCloseTo(base, 6);
      expect(hi).toBeCloseTo(top, 6);
    }
  });

  it.each([
    ["stepped", STEPPED, 1000],
    ["valley", VALLEY, 1000],
    ["split level", SPLIT_LEVEL, 1500],
  ] as const)("%s: a bar through the wall where two solids meet is measured whole", (_name, profile, z) => {
    // 100 mm wide, centred on the seam: a cut there would read 50 mm on each side.
    expect(depth(solids(profile), box(2950, 3050, z - 50, z + 50))).toBeGreaterThanOrEqual(100 - 1e-6);
  });

  it("measures over the low end as clear and in the high end as inside", () => {
    for (const profile of [SLOPED, STEPPED]) {
      const pieces = solids(profile);
      expect(depth(pieces, box(500, 600, 2300, 2500))).toBeLessThanOrEqual(0);
      expect(depth(pieces, box(5400, 5500, 2300, 2500))).toBeGreaterThan(99);
    }
  });
});
