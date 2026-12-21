import type { ImportPoint, ImportProduct } from "./types";
import { straightSweep, type StraightSweep } from "./shape";

/**
 * More fittings the file draws with length and leaves the kind of unsaid (round 9 I9, step 11), read the way
 * `fitting-meets.ts` reads bends, transitions and taps: from what their openings join and where their bodies are.
 *
 * - An end cap: a fitting with one opening, on the end of a straight piece, whose body is a plate over that end
 *   (Revit's "Endcap" families: a plate as wide as the run, 25 mm thick): wholly beyond the end, thin along the
 *   piece, and its outline the piece's own, side by side. The plate reaches the far face. Its opening stays
 *   on the original joint so its depth never becomes straight material. A smaller nipple, a
 *   plenum or an elbow with one opening written isn't a cap.
 * - A tap off the centre of a flat face: a branch square to a level rectangular run whose line meets the run's face
 *   but not its centre line (Revit's rectangular and round takeoffs, set to one edge of the run's side or top). The
 *   tap is placed that far across the face (`HostedOn.t`), when the branch fits within the face there.
 */

const sub = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const mul = (a: ImportPoint, k: number): ImportPoint => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const dot = (a: ImportPoint, b: ImportPoint): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: ImportPoint): number => Math.hypot(a.x, a.y, a.z);
const unit = (a: ImportPoint): ImportPoint => mul(a, 1 / (len(a) || 1));
const cross = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/** How near, mm (as `fitting-meets.ts`): a point on a face, a corner at a piece's end. */
const MEET_MM = 1;
/** How deep a cap's body may be along the piece, mm (and never deeper than the piece is wide). */
const CAP_DEEP_MM = 50;
/** How far a cap's body may stand out past each side of the piece's section: this much, mm, and this share of the half side (a pipe cap's wall is thicker than the pipe's). */
const CAP_OUT_MM = 10;
const CAP_OUT = 0.25;
/** How far a cap's body may stop short of each side of the section: this much, mm, and this share of the half side (a circle drawn as a polygon). */
const CAP_SHORT = 0.05;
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

/** How far past, and how far short of, a half side a cap's body may be. */
const outOf = (half: number): number => half + Math.min(CAP_OUT_MM, half * CAP_OUT) + MEET_MM;
const shortOf = (half: number): number => half - Math.min(CAP_OUT_MM, half * CAP_SHORT) - MEET_MM;

/** Whether these points, square to the piece from its centre line, outline its round section: none well outside it, and reaching it all round. */
function coversRound(points: readonly ImportPoint[], out: ImportPoint, radius: number): boolean {
  if (points.some((p) => len(p) > outOf(radius))) return false;
  const u = unit(cross(out, Math.abs(out.z) > 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 }));
  const v = cross(out, u);
  return [0, 1, 2, 3, 4, 5, 6, 7].every((k) => {
    const d = add(mul(u, Math.cos((k * Math.PI) / 4)), mul(v, Math.sin((k * Math.PI) / 4)));
    return points.some((p) => dot(p, d) >= shortOf(radius));
  });
}

/** As `coversRound`, for a rectangular section: each side on its own, and a corner of the body at each of its corners. `run`: the piece's own corners, square to it. */
function coversRect(points: readonly ImportPoint[], run: readonly ImportPoint[]): boolean {
  // The section's sides from the piece's own corners (a riser's aren't level and upright): of the corners that
  // aren't the first or the one across from it, the first two directions found.
  const [q] = run;
  if (!q) return false;
  const beside = run.filter((p) => len(sub(p, q)) > MEET_MM && len(add(p, q)) > MEET_MM);
  const a = beside[0];
  const b = a && beside.find((p) => len(sub(p, a)) > MEET_MM);
  if (!a || !b || beside.some((p) => len(sub(p, a)) > MEET_MM && len(sub(p, b)) > MEET_MM)) return false;
  const [u, v] = [unit(sub(a, q)), unit(sub(b, q))];
  const [halfU, halfV] = [len(sub(a, q)) / 2, len(sub(b, q)) / 2];
  if (Math.abs(dot(u, v)) > 0.01) return false;
  if (points.some((p) => Math.abs(dot(p, u)) > outOf(halfU) || Math.abs(dot(p, v)) > outOf(halfV))) return false;
  return [1, -1].every((i) => [1, -1].every((j) => points.some((p) => i * dot(p, u) >= shortOf(halfU) && j * dot(p, v) >= shortOf(halfV))));
}

/**
 * Where an end cap's far face is: the end `at` of the straight piece `run` drawn on along `out` (out of the piece
 * through that end) to the farthest corner of the cap's body. Null when the body isn't a plate over that end: a corner
 * behind the end, open right through, deeper than a cap is, or an outline that isn't the piece's own (bigger, smaller
 * or another shape). Then it is some other fitting with one opening written.
 */
export function capFace(fitting: ImportProduct, run: ImportProduct, at: ImportPoint, out: ImportPoint, sweep: StraightSweep): ImportPoint | null {
  const g = fitting.geometry;
  // Corner coverage alone would close an open frame or the bounds of an unread body.
  // Require a single, fully read plate before measuring the face along the run.
  const [solid] = g.extrusions;
  if (!solid || solid.outerBound || solid.negativeDepth || solid.holes?.length || solid.footCuts?.length ||
      solid.topCuts?.length || fitting.openings || fitting.features?.length || !straightSweep(g)) return null;
  const from = bodyCorners(fitting).map((c) => sub(c, at));
  const near = Math.min(...from.map((v) => dot(v, out)));
  if (Math.abs(near) > MEET_MM) return null;
  const s = sweep.section;
  const depth = Math.max(...from.map((v) => dot(v, out)));
  if (!(depth > 0) || depth > Math.min(CAP_DEEP_MM, s.shape === "round" ? s.diameter : Math.max(s.width, s.height)) + 1e-6) return null;
  const square = (v: ImportPoint) => sub(v, mul(out, dot(v, out)));
  const points = from.map(square);
  const covers = s.shape === "round" ? coversRound(points, out, s.diameter / 2) : coversRect(points, bodyCorners(run).map((c) => square(sub(c, at))));
  return covers ? add(at, mul(out, depth)) : null;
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
  const upDown = plan <= SQUARE;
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
