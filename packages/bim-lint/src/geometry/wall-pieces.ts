import { wallPointTopMm, wallProfileAt, wallProfileHasCrossSlope, type WallBodyPoint } from "@permitzip/bim-kernel";
import { loftConvex, p3, type Convex, type P3 } from "./convex";
import type { WallCorner } from "./recessed-wall";

/** A stretch of a wall's elevation between two stations, straight along its base and its top. */
interface Stretch {
  readonly a: number;
  readonly b: number;
  readonly base: Line;
  readonly top: Line;
  readonly leftTop: Line;
  readonly rightTop: Line;
}

/** A height along the wall: `at` a station, rising `slope` per mm. */
interface Line {
  readonly s: number;
  readonly z: number;
  readonly slope: number;
}

const EPS_MM = 1e-3;
const heightOf = (line: Line, s: number) => line.z + (s - line.s) * line.slope;

/** The profile's straight stretches from 0 to `length`. A step is two points at one station. */
function stretchesOf(profile: readonly WallBodyPoint[], length: number): Stretch[] {
  const stations = [0, ...profile.map((p) => p.atMm).filter((s) => s > 0 && s < length), length].sort((x, y) => x - y);
  const out: Stretch[] = [];
  let a = 0;
  for (const b of stations) {
    if (b - a <= EPS_MM) continue;
    // Read inside the stretch, so a step at either end is read from this side of it.
    const s0 = a + (b - a) / 3, s1 = b - (b - a) / 3;
    const p = wallProfileAt(profile, s0), q = wallProfileAt(profile, s1);
    const line = (z0: number, z1: number): Line => ({ s: s0, z: z0, slope: (z1 - z0) / (s1 - s0) });
    out.push({
      a, b,
      base: line(p.baseMm, q.baseMm),
      top: line(p.topMm, q.topMm),
      leftTop: line(wallPointTopMm(p, "left"), wallPointTopMm(q, "left")),
      rightTop: line(wallPointTopMm(p, "right"), wallPointTopMm(q, "right")),
    });
    a = b;
  }
  return out;
}

/** How far from `from` toward `to` the band between two lines stays inside a stretch and keeps some height. */
function reachInto(stretch: Stretch, base: Line, top: Line, from: number, to: number): number {
  let reach = 1;
  const rooms = [
    (s: number) => heightOf(stretch.top, s) - heightOf(top, s) + EPS_MM,
    (s: number) => heightOf(base, s) - heightOf(stretch.base, s) + EPS_MM,
    (s: number) => heightOf(top, s) - heightOf(base, s),
  ];
  for (const room of rooms) {
    const r0 = room(from), r1 = room(to);
    if (r0 < 0) return from;
    if (r1 < 0) reach = Math.min(reach, r0 / (r0 - r1));
  }
  return from + (to - from) * reach;
}

/** The station the band between two lines reaches from `from`, through the stretches from `i` on, one way along the wall. */
function grow(stretches: readonly Stretch[], i: number, way: 1 | -1, base: Line, top: Line, from: number): number {
  let at = from;
  for (let k = i; ; k += way) {
    const stretch = stretches[k];
    if (!stretch) return at;
    const end = way === 1 ? stretch.b : stretch.a;
    at = reachInto(stretch, base, top, at, end);
    if (Math.abs(at - end) > EPS_MM) return at;
  }
}

/** An outline in the wall's elevation without repeated or in-line corners. */
function corners(ring: readonly { readonly s: number; readonly z: number }[]) {
  const apart = ring.filter((p, i) => {
    const q = ring[(i + 1) % ring.length];
    return !q || Math.hypot(p.s - q.s, p.z - q.z) > EPS_MM;
  });
  return apart.filter((p, i) => {
    const q = apart[(i + apart.length - 1) % apart.length], r = apart[(i + 1) % apart.length];
    if (!q || !r) return true;
    const ux = p.s - q.s, uz = p.z - q.z, vx = r.s - p.s, vz = r.z - p.z;
    return Math.abs(ux * vz - uz * vx) > 1e-9 * Math.hypot(ux, uz) * Math.hypot(vx, vz);
  });
}

/**
 * The convex solids of a wall whose top or base slopes or steps along it (or whose top slopes across its thickness).
 * `at` gives the plan point at a station, on one face (-1, right) or the other (1, left);
 * the profile's heights are above `floorMm`.
 *
 * The solids overlap on purpose. A cut at each step or change of slope would
 * leave a seam, and a pipe through the wall at a seam would measure only the
 * part of it on one side: a real clash could pass as a touch. So stretches
 * that meet in a ridge are one solid, and each solid runs on past a step or a
 * valley as far as it stays inside the wall.
 */
export function profiledWallPieces(profile: readonly WallBodyPoint[], length: number, floorMm: number, at: (station: number, side: -1 | 1) => { readonly x: number; readonly y: number }): Convex[] {
  if (wallProfileHasCrossSlope(profile)) {
    const stretches = stretchesOf(profile, length);
    const pieces: Convex[] = [];
    const faceAt = (side: -1 | 1, ring: readonly { readonly s: number; readonly z: number }[]): P3[] =>
      ring.map(({ s, z }) => {
        const q = at(s, side);
        return p3(q.x, q.y, floorMm + z);
      });
    for (let first = 0; first < stretches.length;) {
      let last = first;
      for (; ; last++) {
        const here = stretches[last], next = stretches[last + 1];
        if (!here || !next) break;
        const meets = (x: Line, y: Line) => Math.abs(heightOf(x, here.b) - heightOf(y, here.b)) <= EPS_MM;
        const sameCross = Math.abs((heightOf(here.leftTop, here.b) - heightOf(here.rightTop, here.b)) - (heightOf(next.leftTop, here.b) - heightOf(next.rightTop, here.b))) <= EPS_MM;
        if (sameCross && meets(here.leftTop, next.leftTop) && meets(here.rightTop, next.rightTop) && meets(here.base, next.base) &&
          next.leftTop.slope <= here.leftTop.slope + 1e-9 && next.rightTop.slope <= here.rightTop.slope + 1e-9 && next.base.slope >= here.base.slope - 1e-9) continue;
        break;
      }
      const run = stretches.slice(first, last + 1);
      const a = run[0], b = run[run.length - 1];
      if (!a || !b) break;
      const inner = run.slice(0, -1);
      const ringFor = (topOf: (st: Stretch) => Line) => [
        { s: a.a, z: heightOf(a.base, a.a) },
        ...inner.map((r) => ({ s: r.b, z: heightOf(r.base, r.b) })),
        { s: b.b, z: heightOf(b.base, b.b) },
        { s: b.b, z: heightOf(topOf(b), b.b) },
        ...inner.map((r) => ({ s: r.b, z: heightOf(topOf(r), r.b) })).reverse(),
        { s: a.a, z: heightOf(topOf(a), a.a) },
      ];
      pieces.push(loftConvex(faceAt(-1, ringFor((r) => r.rightTop)), faceAt(1, ringFor((r) => r.leftTop))));
      first = last + 1;
    }
    return pieces;
  }
  return profiledWallOutlines(profile, length).map((outline) => {
    const face = (side: -1 | 1): P3[] => outline.map(({ s, z }) => {
      const q = at(s, side);
      return p3(q.x, q.y, floorMm + z);
    });
    return loftConvex(face(-1), face(1));
  });
}

/** The same solids as outlines in the wall's elevation, heights above its level. */
export function profiledWallOutlines(profile: readonly WallBodyPoint[], length: number): (readonly WallCorner[])[] {
  const stretches = stretchesOf(profile, length);
  const outlines: (readonly WallCorner[])[] = [];
  const add = (ring: readonly { readonly s: number; readonly z: number }[]) => {
    const outline = corners(ring);
    if (outline.length >= 3) outlines.push(outline);
  };
  for (let first = 0; first < stretches.length;) {
    let last = first;
    // On through every ridge in the top (and dip in the base): the solid stays convex there.
    for (; ; last++) {
      const here = stretches[last], next = stretches[last + 1];
      if (!here || !next) break;
      const meets = (x: Line, y: Line) => Math.abs(heightOf(x, here.b) - heightOf(y, here.b)) <= EPS_MM;
      if (meets(here.top, next.top) && meets(here.base, next.base) && next.top.slope <= here.top.slope + 1e-9 && next.base.slope >= here.base.slope - 1e-9) continue;
      // At a step in both, the lower top over the higher base spans the seam where neither side's own solid does.
      const drop = heightOf(here.top, here.b) - heightOf(next.top, here.b), lift = heightOf(here.base, here.b) - heightOf(next.base, here.b);
      const top = drop <= 0 ? here.top : next.top, base = lift >= 0 ? here.base : next.base;
      const ownBand = (drop <= EPS_MM && lift >= -EPS_MM) || (drop >= -EPS_MM && lift <= EPS_MM);
      if (!ownBand && heightOf(top, here.b) - heightOf(base, here.b) > EPS_MM) {
        const s0 = grow(stretches, last, -1, base, top, here.b), s1 = grow(stretches, last + 1, 1, base, top, here.b);
        add([{ s: s0, z: heightOf(base, s0) }, { s: s1, z: heightOf(base, s1) }, { s: s1, z: heightOf(top, s1) }, { s: s0, z: heightOf(top, s0) }]);
      }
      break;
    }
    const run = stretches.slice(first, last + 1);
    const a = run[0], b = run[run.length - 1];
    if (!a || !b) break;
    const s0 = grow(stretches, first - 1, -1, a.base, a.top, a.a), s1 = grow(stretches, last + 1, 1, b.base, b.top, b.b);
    const inner = run.slice(0, -1);
    add([
      { s: s0, z: heightOf(a.base, s0) },
      ...inner.map((r) => ({ s: r.b, z: heightOf(r.base, r.b) })),
      { s: s1, z: heightOf(b.base, s1) },
      { s: s1, z: heightOf(b.top, s1) },
      ...inner.map((r) => ({ s: r.b, z: heightOf(r.top, r.b) })).reverse(),
      { s: s0, z: heightOf(a.top, s0) },
    ]);
    first = last + 1;
  }
  return outlines;
}
