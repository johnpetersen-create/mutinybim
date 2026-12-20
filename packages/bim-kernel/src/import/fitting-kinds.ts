import type { ImportPoint, ImportProduct } from "./types";
import type { StraightSweep } from "./shape";

/**
 * More fittings the file draws with length and leaves the kind of unsaid (round 9 I9, step 11), read the way
 * `fitting-meets.ts` reads bends, transitions and taps: from what their openings join and where their bodies are.
 *
 * - An end cap: a fitting with one opening, on the end of a straight piece, whose body lies wholly beyond that end
 *   and within the piece's section (Revit's "Endcap" families: a plate as wide as the duct, 25 mm thick). The piece is
 *   drawn on to the cap's far face, so the run ends where the file's cap does, and the cap sits there (a cap here
 *   is a disc at the run's end). A body reaching out past the section (an elbow with one opening written) isn't a cap.
 * - A tap off the centre of a flat face: a branch square to a level rectangular run whose line meets the run's face
 *   but not its centre line (Revit's rectangular and round takeoffs, set to one edge of the duct's side or top). The
 *   tap is placed that far across the face (`HostedOn.t`), when the branch fits within the face there.
 */

const sub = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const mul = (a: ImportPoint, k: number): ImportPoint => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const dot = (a: ImportPoint, b: ImportPoint): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: ImportPoint): number => Math.hypot(a.x, a.y, a.z);

/** How near, mm (as `fitting-meets.ts`): a point on a face, a corner at a piece's end. */
const MEET_MM = 1;
/** How far a cap's body may stand out past the piece's section, as a share of it (a pipe cap's wall is thicker than the pipe's). */
const CAP_OVERHANG = 0.25;
/** A level or square direction: its other parts at most this (about 0.06°). */
const SQUARE = 1e-3;

/** Every corner of a fitting's body the reader traced: its extrusions' corners when it read them whole, else its box's. */
function bodyCorners(fitting: ImportProduct): ImportPoint[] {
  const g = fitting.geometry;
  if (!g.unread && g.extrusions.length > 0) return g.extrusions.flatMap((x) => x.base.flatMap((p) => [p, add(p, x.along)]));
  const b = g.bounds;
  if (!b) return [];
  const out: ImportPoint[] = [];
  for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) out.push({ x, y, z });
  return out;
}

/** The largest side of a piece's section, mm. */
function sectionSpan(sweep: StraightSweep): number {
  return sweep.section.shape === "round" ? sweep.section.diameter : Math.max(sweep.section.width, sweep.section.height);
}

/** Half a piece's section, corner to corner (as `fitting-meets.ts`). */
function reachOf(sweep: StraightSweep): number {
  return (sweep.section.shape === "round" ? sweep.section.diameter : Math.hypot(sweep.section.width, sweep.section.height)) / 2;
}

/**
 * Where an end cap's far face is: the piece's end `at` drawn on along `out` (out of the piece through that end) to the
 * farthest corner of the cap's body. Null when the body isn't a cap's: a corner behind the end, out past the section,
 * or deeper than the section is wide (then it is some other fitting with one opening written).
 */
export function capFace(fitting: ImportProduct, at: ImportPoint, out: ImportPoint, sweep: StraightSweep): ImportPoint | null {
  const corners = bodyCorners(fitting);
  if (corners.length === 0) return null;
  let depth = 0;
  for (const c of corners) {
    const v = sub(c, at);
    const t = dot(v, out);
    if (t < -MEET_MM) return null;
    if (len(sub(v, mul(out, t))) > reachOf(sweep) * (1 + CAP_OVERHANG) + MEET_MM) return null;
    depth = Math.max(depth, t);
  }
  if (depth > sectionSpan(sweep)) return null;
  return add(at, mul(out, depth));
}

/**
 * Where a branch off the centre of a flat face meets that face: a level rectangular run with upright sides, the
 * branch square to it (level out of a side, or straight up or down out of the top or bottom), its line crossing the
 * face away from the run's centre line, and the branch (`branchSpan` across that face) wholly on the face there.
 * Null otherwise; a branch whose line meets the centre line is `fitting-meets.ts`'s own `faceHit`.
 */
export function offsetFaceHit(run: StraightSweep, from: ImportPoint, dir: ImportPoint, branch: StraightSweep): ImportPoint | null {
  const s = run.section;
  if (s.shape !== "rect" || !run.upright) return null;
  const length = len(sub(run.end, run.start));
  const axis = mul(sub(run.end, run.start), 1 / length);
  if (Math.abs(axis.z) > SQUARE || Math.abs(dot(dir, axis)) > SQUARE) return null;
  const plan = Math.hypot(dir.x, dir.y);
  // The face it comes in through (its outward normal is -dir), and the run's half size square to it and along it.
  const upDown = Math.abs(dir.z) >= 1 - SQUARE;
  if (!upDown && Math.abs(dir.z) > SQUARE) return null;
  if (!upDown && plan < 1 - SQUARE) return null;
  const [halfOut, halfAcross] = upDown ? [s.height / 2, s.width / 2] : [s.width / 2, s.height / 2];
  // The centre line's point level with the branch's line: where the branch's line crosses the face's plane.
  const along = dot(sub(from, run.start), axis);
  if (along <= MEET_MM || along >= length - MEET_MM) return null;
  const onAxis = add(run.start, mul(axis, along));
  const toBranch = sub(from, onAxis);
  // How far across the face the branch's line is from the centre line: along the face, square to the run and the branch.
  const across = sub(toBranch, add(mul(dir, dot(toBranch, dir)), mul(axis, dot(toBranch, axis))));
  const off = len(across);
  if (off <= MEET_MM) return null;
  // The branch stands out from the face: behind the face's plane (inside the run) it isn't a branch's start.
  if (dot(toBranch, dir) > -halfOut + MEET_MM) return null;
  const b = branch.section;
  // Its span across the face: a round branch's diameter; a level rectangular one's height out of a side; else its larger side.
  const branchHalf = (b.shape === "round" ? b.diameter : !upDown && branch.upright ? b.height : Math.max(b.width, b.height)) / 2;
  if (off + branchHalf > halfAcross + 0.5) return null;
  return add(add(onAxis, across), mul(dir, -halfOut));
}
