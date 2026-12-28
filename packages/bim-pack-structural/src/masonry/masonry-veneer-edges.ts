// SPDX-License-Identifier: Apache-2.0
import type { FramingFinding } from "../wood-framing/wall-framing-members";
import { common, cutOut, EPS, inside, LEAST_PIECE_IN, meets, type Span } from "./masonry-coursing";

/**
 * What a veneer needs at its edges: ties beside openings, ends and movement
 * joints, and flashing with its end dams and weeps. How near, how far apart
 * and how high are the engineer's, each with its source. Inches throughout.
 */
export interface EdgeTieRule {
  /** The farthest a tie may be from the edge it serves. */
  readonly withinIn: number;
  /** The farthest apart along the edge. */
  readonly apartIn: number;
  /** Openings no bigger than this either way need none. */
  readonly openingsOverIn?: number | undefined;
  readonly source: string;
}
export const FLASHING_PLACES = ["base", "heads", "sills", "top"] as const;
export type FlashingPlace = (typeof FLASHING_PLACES)[number];
export interface FlashingSpec {
  readonly detail: string;
  readonly weepIn: number;
  /** Where it runs. Left out: the base and the heads. */
  readonly at?: readonly FlashingPlace[] | undefined;
  /** How far it runs past an opening on each side. */
  readonly pastIn?: number | undefined;
  /** How high its ends turn up where it stops. */
  readonly damIn?: number | undefined;
  /** How far it goes up the backing. */
  readonly upIn?: number | undefined;
}
export interface TieBed { readonly k: number; readonly z: number; readonly inner: number }
export interface EdgeOpening { readonly id: string; readonly mark: string; readonly span: Span; readonly z: Span }

/** Ties to add to the grid's, so each edge has its own. */
export function edgeTies(o: {
  readonly rule: EdgeTieRule; readonly rows: readonly TieBed[]; readonly beds: readonly TieBed[]; readonly grid: readonly { readonly u: number; readonly k: number }[];
  /** Where a tie on this bed has veneer over and under it and backing to hold it. */
  readonly runsAt: (k: number) => readonly Span[];
  readonly openings: readonly EdgeOpening[]; readonly joints: readonly Span[]; readonly ends: Span; readonly topIn: number; readonly avoid: readonly Span[];
  readonly say: (inches: number) => string; readonly findings: FramingFinding[];
}): { readonly u: number; readonly bed: TieBed }[] {
  const { rule: { withinIn, apartIn } } = o;
  const all: { u: number; k: number }[] = [...o.grid];
  const out: { u: number; bed: TieBed }[] = [];
  const missed: { where: string; openingId?: string }[] = [];
  const spot = (bed: TieBed, zone: Span, want: number): number | null => {
    let best: number | null = null;
    for (const r of cutOut(o.runsAt(bed.k).map(([a, b]): Span => [a + 1, b - 1]).filter(([a, b]) => b > a), o.avoid.map(([a, b]): Span => [a - 0.5, b + 0.5]))) {
      const [a, b] = [Math.max(r[0], zone[0]), Math.min(r[1], zone[1])];
      if (b < a) continue;
      const u = Math.min(b, Math.max(a, want));
      if (best === null || Math.abs(u - want) < Math.abs(best - want)) best = u;
    }
    return best;
  };
  const put = (bed: TieBed, u: number) => { all.push({ u, k: bed.k }); out.push({ u, bed }); };

  /** Up one side of an edge at `u`: a tie in every row of the grid, and more where the rows are too far apart. */
  const upright = (u: number, into: 1 | -1, [z0, z1]: Span, where: string, openingId?: string) => {
    const zone: Span = into > 0 ? [u, u + withinIn] : [u - withinIn, u];
    const has = (bed: TieBed) => all.some((t) => t.k === bed.k && inside(t.u, zone));
    const serve = (bed: TieBed) => { if (has(bed)) return true; const at = spot(bed, zone, u + (into * withinIn) / 2); if (at === null) return false; put(bed, at); return true; };
    const within = (b: TieBed) => b.z > z0 && b.z < z1;
    const held = o.rows.filter(within).filter(serve).map((b) => b.z);
    let from = z0;
    while (z1 - from > apartIn + 0.05) {
      const next = held.filter((z) => z > from + 0.05 && z <= from + apartIn + 0.05).sort((a, b) => b - a)[0];
      if (next !== undefined) { from = next; continue; }
      const bed = o.beds.filter((b) => within(b) && b.z > from + 0.05 && b.z <= from + apartIn + 0.05).sort((a, b) => b.z - a.z).find(serve);
      if (!bed) { missed.push({ where, ...(openingId ? { openingId } : {}) }); return; }
      from = bed.z;
    }
  };
  /** Along a head or a sill: on the nearest bed that can take them. */
  const level = (z: number, up: 1 | -1, [a, b]: Span, where: string, openingId: string) => {
    const near = o.beds.filter((x) => (x.z - z) * up > 0 && (x.z - z) * up <= withinIn + 0.05).sort((x, y) => (x.z - y.z) * up);
    const n = Math.ceil((b - a) / apartIn - 1e-6), each = (b - a) / n;
    for (let i = 0; i < n; i++) {
      const zone: Span = [a + i * each, a + (i + 1) * each];
      // First cover the middle of every zone, including the two ends.
      if (near.some((x) => all.some((t) => t.k === x.k && inside(t.u, [zone[0] + each / 4, zone[1] - each / 4])))) continue;
      const mid = (zone[0] + zone[1]) / 2;
      const bed = near.find((x) => { const u = spot(x, zone, mid); if (u === null || Math.abs(u - mid) > each / 4) return false; put(x, u); return true; });
      if (!bed) { missed.push({ where, openingId }); return; }
    }
    // Neighboring zones can use grid ties near opposite edges. Measure the
    // occupied centers across every eligible bed, then bridge only real gaps.
    const eligible = new Set(near.map((bed) => bed.k));
    const centers = all.filter((t) => eligible.has(t.k) && inside(t.u, [a, b])).map((t) => t.u).sort((x, y) => x - y);
    for (let i = 1; i < centers.length; i++) {
      const left = centers[i - 1], right = centers[i];
      if (left === undefined || right === undefined || right - left <= apartIn + EPS) continue;
      const bridge: Span = [right - apartIn, left + apartIn];
      const placed = near.some((bed) => {
        const u = spot(bed, bridge, (left + right) / 2);
        if (u === null) return false;
        put(bed, u);
        return true;
      });
      if (!placed) { missed.push({ where, openingId }); return; }
    }
  };

  upright(o.ends[0], 1, [0, o.topIn], "its start");
  upright(o.ends[1], -1, [0, o.topIn], "its end");
  for (const [i, j] of o.joints.entries()) { upright(j[0], -1, [0, o.topIn], `movement joint ${i + 1}`); upright(j[1], 1, [0, o.topIn], `movement joint ${i + 1}`); }
  for (const x of o.openings) {
    const z: Span = [Math.max(0, x.z[0]), Math.min(o.topIn, x.z[1])];
    if (z[1] - z[0] < 0.1 || Math.max(x.span[1] - x.span[0], x.z[1] - x.z[0]) <= (o.rule.openingsOverIn ?? 0) + 0.01) continue;
    const name = `opening ${x.mark || x.id}`;
    // Only where there is veneer on that side: an opening at the wall's end has one jamb.
    if (x.span[0] > o.ends[0] + LEAST_PIECE_IN) upright(x.span[0], -1, z, `${name}, its first jamb`, x.id);
    if (x.span[1] < o.ends[1] - LEAST_PIECE_IN) upright(x.span[1], 1, z, `${name}, its second jamb`, x.id);
    const over: Span = [Math.max(x.span[0], o.ends[0]), Math.min(x.span[1], o.ends[1])];
    if (x.z[1] < o.topIn - 0.05) level(x.z[1], 1, over, `${name}, over its head`, x.id);
    if (x.z[0] > 0.05) level(x.z[0], -1, over, `${name}, under its sill`, x.id);
  }
  for (const m of missed) o.findings.push({ code: "veneer-edge-ties", severity: "warning", incomplete: true, subject: m.where, ...(m.openingId ? { openingId: m.openingId } : {}), message: `No bed takes ties within ${o.say(withinIn)} of the veneer's edge at ${m.where} and ${o.say(apartIn)} apart. Some are missing there.` });
  return out;
}

export interface FlashingPiece {
  readonly key: string; readonly place: FlashingPlace; readonly span: Span; readonly z: number;
  /** Where an end turns up. */
  readonly dams: readonly number[];
  readonly weeps: readonly number[];
}
/** Flashing as laid: broken by the openings that reach it, with its weeps in head joints of the course on it. */
export function layFlashing(o: {
  readonly spec: FlashingSpec; readonly ends: Span; /** The veneer goes round a corner there, and its flashing with it. */ readonly corner: { readonly start: boolean; readonly end: boolean };
  readonly openings: readonly EdgeOpening[]; readonly pitchIn: number; readonly jointIn: number; readonly courses: number;
  /** Middles of the head joints of a course, counted from 0. */
  readonly headJoints: (course: number) => readonly number[];
  readonly say: (inches: number) => string; readonly findings: FramingFinding[];
}): FlashingPiece[] {
  const { spec: s, findings, say } = o, top = o.courses * o.pitchIn, at = new Set<FlashingPlace>(s.at ?? ["base", "heads"]);
  const out: FlashingPiece[] = [];
  const onEnd = (u: number) => (Math.abs(u - o.ends[0]) < 0.05 && o.corner.start) || (Math.abs(u - o.ends[1]) < 0.05 && o.corner.end);
  const lay = (place: FlashingPlace, span: Span, z: number, course: number | null) => {
    const weeps: number[] = [];
    if (course !== null) {
      const joints = o.headJoints(course).filter((u) => u > span[0] + 0.5 && u < span[1] - 0.5);
      let from = span[0];
      while (span[1] - from > s.weepIn + 0.05) {
        const next = joints.filter((u) => u > from + 0.05 && u <= from + s.weepIn + 0.05).pop();
        if (next === undefined) { findings.push({ code: "veneer-weeps", severity: "warning", incomplete: true, subject: `${place}${out.length}`, message: `No head joint of the veneer falls within ${say(s.weepIn)} of the weep before it, ${say(from - o.ends[0])} along at the ${place}. Weeps are missing there.` }); break; }
        weeps.push(next); from = next;
      }
      if (!weeps.length && joints.length) weeps.push(joints[Math.floor(joints.length / 2)] ?? 0);
    } else if (place === "sills") {
      // The sill's own units aren't modelled, so these are spread evenly under it.
      const n = Math.ceil((span[1] - span[0]) / s.weepIn - 1e-6);
      for (let i = 0; i < n; i++) weeps.push(span[0] + ((i + 0.5) * (span[1] - span[0])) / n);
    }
    out.push({ key: `vf-${place}${out.length}`, place, span, z, weeps, dams: s.damIn === undefined ? [] : span.filter((u) => !onEnd(u)) });
  };
  const doors = o.openings.filter((x) => x.z[0] < o.pitchIn - o.jointIn - 0.05).map((x) => x.span);
  if (at.has("base")) for (const r of cutOut([o.ends], doors)) lay("base", r, 0, 0);
  const past = s.pastIn ?? 0;
  const beside = (x: EdgeOpening): Span => [Math.max(o.ends[0], x.span[0] - past), Math.min(o.ends[1], x.span[1] + past)];
  // Two openings whose flashing meets at one height share a piece.
  const shared = (list: readonly { readonly span: Span; readonly z: number }[]) => list.slice().sort((a, b) => a.z - b.z || a.span[0] - b.span[0]).reduce<{ span: Span; z: number }[]>((all, x) => {
    const tail = all[all.length - 1];
    if (tail && Math.abs(tail.z - x.z) < 0.05 && (meets(tail.span, x.span) || Math.abs(tail.span[1] - x.span[0]) < 0.05)) tail.span = [tail.span[0], Math.max(tail.span[1], x.span[1])]; else all.push({ ...x });
    return all;
  }, []);
  const over = o.openings.filter((x) => x.z[1] < top - 0.05);
  if (at.has("heads")) for (const p of shared(over.map((x) => ({ span: beside(x), z: Math.ceil((x.z[1] - o.jointIn - 0.05) / o.pitchIn) * o.pitchIn })))) lay("heads", p.span, p.z, Math.round(p.z / o.pitchIn));
  const windows = o.openings.filter((x) => x.z[0] >= o.pitchIn - o.jointIn - 0.05);
  if (at.has("sills")) for (const p of shared(windows.map((x) => ({ span: beside(x), z: x.z[0] })))) lay("sills", p.span, p.z, null);
  else if (windows.length) findings.push({ code: "veneer-sill-flashing", severity: "info", message: `No flashing is stated under ${windows.length} sill${windows.length > 1 ? "s" : ""}. Add "sills" to flashing.at.` });
  const open = o.openings.filter((x) => x.z[1] >= top - 0.05).map((x) => x.span);
  if (at.has("top")) for (const r of cutOut([o.ends], open)) lay("top", r, top, null);
  if (s.damIn === undefined && out.some((p) => p.span.some((u) => !onEnd(u)))) findings.push({ code: "veneer-end-dams", severity: "info", message: "The flashing stops at openings or ends and no end dams are stated. State flashing.damIn." });
  return out;
}

/** Runs of a bed with veneer over and under it. */
export const bedRuns = (over: readonly Span[], under: readonly Span[], face: Span): Span[] => common(common(over, under), [face]).filter(([a, b]) => b - a >= LEAST_PIECE_IN);
