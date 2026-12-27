// SPDX-License-Identifier: Apache-2.0
import type { FramingFinding } from "../wood-framing/wall-framing-members";
import { cutOut, EPS, inside, LEAST_PIECE_IN, splitRun, type Span } from "./masonry-coursing";

/**
 * Anchored veneer over a cavity, on one side of a masonry wall. It is laid from
 * its backing's openings and ends and kept apart from it: its units, mortar and
 * weight are its own, and no strength check reads it or counts it. What carries
 * it and what its ties can take are the engineer's.
 */
export interface VeneerSpec {
  /** Which side, looking from the wall's start to its end. */
  readonly side: "left" | "right";
  /** The unit as made. */
  readonly unit: { readonly thicknessIn: number; readonly highIn: number; readonly lengthIn: number; readonly weightPsf?: number | undefined; readonly source: string };
  readonly jointIn: number;
  readonly cavityIn: number;
  readonly ties: { readonly product: string; readonly acrossIn: number; readonly upIn: number; /** Built into the backing's bed joints, or fixed to its face at the veneer's own. */ readonly attachment: "bed_joint" | "fastened"; /** How far up or down a two-piece tie can move between the two beds. */ readonly adjustIn?: number | undefined; readonly source: string };
  /** What carries it at its base, and over each opening. */
  readonly support: string;
  readonly overOpenings?: string | undefined;
  readonly flashing?: { readonly detail: string; readonly weepIn: number } | undefined;
  /** Its own movement joints: their middles from the wall's first face. */
  readonly jointsAt?: readonly number[] | undefined;
  readonly jointWidthIn?: number | undefined;
  /** How far it runs past the backing at each end, as round an outside corner. */
  readonly pastStartIn?: number | undefined;
  readonly pastEndIn?: number | undefined;
}
interface Box { readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number; readonly z0: number; readonly z1: number }
/** All boxes are mm in the backing wall's frame. */
export interface VeneerRead {
  readonly units: readonly (Box & { readonly key: string; readonly course: number; readonly kind: "whole" | "half" | "cut"; readonly lengthIn: number })[];
  readonly ties: readonly (Box & { readonly key: string })[];
  readonly joints: readonly (Box & { readonly key: string })[];
  readonly courses: number;
  readonly quantities: VeneerQuantities;
}
export interface VeneerQuantities { readonly whole: number; readonly half: number; readonly cut: number; readonly toOrder: number; readonly areaFt2: number; readonly mortarFt3: number; readonly ties: number; readonly flashingFt: number; readonly weeps: number; readonly jointFt: number; /** Null while the unit's weight isn't stated. Not in the wall's own weight. */ readonly weightLb: number | null }
const IN = 25.4;

export function layVeneer(o: {
  readonly spec: VeneerSpec; /** The backing's faces and thickness. */ readonly face: Span; readonly thicknessIn: number; readonly heightIn: number;
  readonly openings: readonly { readonly id: string; readonly mark: string; readonly span: Span; readonly z: Span }[];
  readonly beds: readonly number[]; readonly backingJointIn: number; readonly backingJoints: readonly Span[]; readonly corner: { readonly start: boolean; readonly end: boolean }; readonly wasteUnitsPct: number;
  readonly say: (inches: number) => string; readonly findings: FramingFinding[];
}): VeneerRead | null {
  const { spec: s, say, findings } = o;
  const add = (code: string, severity: FramingFinding["severity"], message: string, more: { openingId?: string; incomplete?: true } = {}) => { findings.push({ code, severity, message, ...more }); };
  const [T, H, W, J] = [s.unit.thicknessIn, s.unit.highIn, s.unit.lengthIn, s.jointIn];
  const pitch = H + J, module = W + J;
  const courses = Math.floor((o.heightIn + 0.05) / pitch + 1e-6);
  if (courses < 1) { add("veneer-low", "error", "The wall is lower than one course of its veneer. No veneer is laid."); return null; }
  const left = o.heightIn - courses * pitch;
  if (left > J + 0.05) add("veneer-top", "warning", `${courses} courses of veneer leave ${say(left)} under the top of the wall with nothing laid.`, { incomplete: true });
  if (o.corner.start && s.pastStartIn === undefined || o.corner.end && s.pastEndIn === undefined) add("veneer-corner", "warning", "The veneer stops at its backing's end at a corner. State pastStartIn or pastEndIn, so the veneers of the two walls close the corner.", { incomplete: true });
  const [first, last] = [o.face[0] - (s.pastStartIn ?? 0), o.face[1] + (s.pastEndIn ?? 0)];
  const side = s.side === "left" ? 1 : -1;
  const v = [o.thicknessIn / 2 + s.cavityIn, o.thicknessIn / 2 + s.cavityIn + T].map((x) => side * x).sort((a, b) => a - b) as [number, number];
  const wide = s.jointWidthIn ?? J;
  const joints = (s.jointsAt ?? []).map((x): Span => [o.face[0] + x - wide / 2, o.face[0] + x + wide / 2]);
  for (const [i, j] of joints.entries()) if (j[0] < first + LEAST_PIECE_IN || j[1] > last - LEAST_PIECE_IN) add("veneer-joint", "error", `The veneer's movement joint ${say(s.jointsAt?.[i] ?? 0)} along is past its end.`);
  for (const b of o.backingJoints) if (!joints.some((j) => Math.abs((j[0] + j[1]) / 2 - (b[0] + b[1]) / 2) < 12)) add("veneer-joint-off", "warning", `The backing has a movement joint ${say((b[0] + b[1]) / 2 - o.face[0])} along and the veneer has none near it.`);
  const box = (u: Span, z: Span, across: readonly [number, number] = v): Box => ({ u0: u[0] * IN, u1: u[1] * IN, v0: across[0] * IN, v1: across[1] * IN, z0: z[0] * IN, z1: z[1] * IN });

  const units: { key: string; course: number; kind: "whole" | "half" | "cut"; lengthIn: number; u0: number; u1: number; v0: number; v1: number; z0: number; z1: number }[] = [];
  const runsOf: Span[][] = [];
  let mortarIn3 = 0;
  for (let k = 0; k < courses; k++) {
    const bed = k * pitch, top = bed + pitch;
    const cuts = o.openings.filter((x) => x.z[0] < top - J - 0.05 && x.z[1] > bed + J + 0.05).map((x) => x.span);
    const runs = cutOut([[first, last]], [...cuts, ...joints]).filter(([a, b]) => b - a >= LEAST_PIECE_IN);
    runsOf.push(runs);
    for (const [a, b] of runs) {
      const pts = splitRun([a, b], { from: first - (k % 2 ? module / 2 : 0), jointIn: J, each: [], edges: new Set(), halfIn: module / 2 });
      for (let i = 1; i < pts.length; i++) {
        const [u0, u1] = [pts[i - 1] ?? 0, (pts[i] ?? 0) - J];
        if (u1 - u0 < 0.1) continue;
        const long = u1 - u0;
        units.push({ key: `vn${k + 1}:${Math.round(((u0 - first) / module) * 100) / 100}`, course: k + 1, lengthIn: long, kind: Math.abs(long - W) < 0.05 ? "whole" : Math.abs(long - (W - J) / 2) < 0.05 ? "half" : "cut", ...box([u0, u1], [bed + J, top]) });
        // Its bed, and one head joint unless it ends at an opening or an end.
        mortarIn3 += T * J * (long + J) + (i < pts.length - 1 ? T * J * H : 0);
      }
    }
  }

  // Over each opening: a course line, and something to stand on.
  const over = o.openings.filter((x) => x.z[1] < courses * pitch - 0.05);
  for (const x of over) {
    const up = Math.ceil((x.z[1] - J - 0.05) / pitch) * pitch - x.z[1];
    if (up > J + 0.05) add("veneer-head", "warning", `The veneer's next course over opening ${x.mark || x.id} starts ${say(up)} above its head.`, { openingId: x.id });
  }
  if (over.length && !s.overOpenings) add("veneer-lintel", "warning", `The veneer runs over ${over.length} opening${over.length > 1 ? "s" : ""} and nobody states what carries it there. State overOpenings.`, { incomplete: true });

  // Ties, in rows no further apart than stated and evenly along each length.
  const rows: { z: number; inner: number }[] = [];
  const adjust = s.ties.adjustIn ?? 0;
  const topIn = courses * pitch;
  if (s.ties.attachment === "fastened") {
    const each = Math.floor(s.ties.upIn / pitch + 1e-6);
    if (each < 1) add("veneer-ties", "error", `Ties ${say(s.ties.upIn)} apart up the wall are closer than the veneer's ${say(pitch)} courses. None are laid.`);
    else for (let k = each; k < courses; k += each) rows.push({ z: k * pitch + J / 2, inner: k * pitch + J / 2 });
  } else {
    let from = 0, off = 0;
    for (;;) {
      // The highest backing bed within reach that a veneer bed comes close enough to.
      const near = o.beds.filter((b) => b > from + EPS && b <= from + s.ties.upIn + EPS && b < topIn - EPS).map((b) => { const k = Math.min(courses - 1, Math.max(1, Math.round(b / pitch))); return { bed: b, own: k * pitch, by: Math.abs(k * pitch - b) }; });
      const fit = near.filter((x) => x.by <= adjust + 0.13);
      const best = fit[fit.length - 1];
      if (!best) { if (near.length && topIn - from > s.ties.upIn) off = Math.min(...near.map((x) => x.by)); break; }
      rows.push({ z: best.own + J / 2, inner: best.bed + o.backingJointIn / 2 });
      from = best.bed;
    }
    if (off) add("veneer-ties", "error", `No bed joint of the veneer comes within ${say(adjust)} of the backing's over ${say(from)} up, for ties ${say(s.ties.upIn)} apart: the nearest is ${say(off)} off. State the tie's adjustIn, or fasten the ties to the face.`);
  }
  const ties: (Box & { key: string })[] = [];
  const reach: readonly [number, number] = [side * (o.thicknessIn / 2 - (s.ties.attachment === "bed_joint" ? 1.25 : 0)), side * (o.thicknessIn / 2 + s.cavityIn + T / 2)].sort((a, b) => a - b) as [number, number];
  for (const [r, row] of rows.entries()) {
    const k = Math.round((row.z - J / 2) / pitch);
    // Where there is veneer over and under the bed, and backing behind it.
    for (const [i, [a, b]] of (runsOf[k] ?? []).flatMap(([a, b]) => (runsOf[k - 1] ?? []).map(([x, y]): Span => [Math.max(a, x, o.face[0]), Math.min(b, y, o.face[1])])).filter(([a, b]) => b - a >= LEAST_PIECE_IN).entries()) {
      const n = Math.ceil((b - a) / s.ties.acrossIn - 1e-6);
      for (let j = 0; j < n; j++) {
        let u = a + ((j + 0.5) * (b - a)) / n;
        const gap = o.backingJoints.find((x) => inside(u, [x[0] - 0.5, x[1] + 0.5]));
        if (gap) u = gap[0] - 1;
        const z = (row.z + row.inner) / 2, half = Math.max(0.09, Math.abs(row.z - row.inner) / 2);
        ties.push({ key: `vt${r}:${i}.${j}`, ...box([u - 0.09, u + 0.09], [z - half, z + half], reach) });
      }
    }
  }
  if (ties.length && o.openings.length) add("veneer-tie-edges", "info", "The veneer's ties are laid on their stated grid. None are added beside openings or at its edges.");
  if (!s.flashing) add("veneer-flashing", "info", "No flashing or weeps are stated for the veneer.");
  const lines = [last - first, ...over.map((x) => x.span[1] - x.span[0])];
  const areaFt2 = units.reduce((n, u) => n + ((u.lengthIn + J) * pitch) / 144, 0);
  const count = (kind: string) => units.filter((u) => u.kind === kind).length;
  // Two halves from one unit. Any other cut takes a whole one.
  const need = count("whole") + Math.ceil(count("half") / 2) + count("cut");
  return {
    units, ties, courses, joints: joints.map((j, i) => ({ key: `vj${i}`, ...box(j, [0, topIn]) })),
    quantities: {
      whole: count("whole"), half: count("half"), cut: count("cut"), toOrder: Math.ceil(need * (1 + o.wasteUnitsPct / 100) - 1e-9), areaFt2, mortarFt3: mortarIn3 / 1728, ties: ties.length, jointFt: (joints.length * topIn) / 12,
      flashingFt: s.flashing ? lines.reduce((a, b) => a + b, 0) / 12 : 0, weeps: s.flashing ? lines.reduce((n, x) => n + Math.ceil(x / (s.flashing?.weepIn ?? x) - 1e-6), 0) : 0,
      weightLb: s.unit.weightPsf === undefined ? null : s.unit.weightPsf * areaFt2,
    },
  };
}
