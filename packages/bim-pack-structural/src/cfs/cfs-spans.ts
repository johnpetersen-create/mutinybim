// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CheckList, type CfsCheck } from "./cfs-check";
import { cfsHoleSchema, cfsMemberSchema, shapeOf } from "./cfs-member";
import { cfsFlats, type CfsShape } from "./cfs-section";
import { CFS_E, serviceInertia, strongAxisBending, webCrippling, webShear, type CfsMaterial } from "./cfs-strength";
import { most, solveBeam, type BeamPoint, type BeamResult } from "./plane-frame";

/**
 * A joist, girt, stud or header that runs over more than two supports, or past
 * one: moments both ways, shear, the web at every support, moment with each of
 * them, uplift, and deflection.
 *
 * Reactions and moments come from a beam of one stiffness on rigid supports.
 * A live load is placed on every combination of spans, so the worst pattern is
 * found and not assumed. Moments are never redistributed.
 */

const plus = z.number().finite().positive();
const words = z.string().trim().min(3).max(300);
const load = { steadyPlf: z.number().finite(), patternPlf: z.number().finite().nonnegative().default(0), points: z.array(z.strictObject({ atFt: z.number().finite().nonnegative(), loadLb: z.number().finite() })).max(20).default([]) };
const member = cfsMemberSchema.shape;

export const cfsSpansSchema = z.strictObject({
  designation: member.designation, dimensions: member.dimensions, count: member.count, fyKsi: member.fyKsi, fuKsi: member.fuKsi, materialSource: words, method: member.method,
  /** Each length between supports, left to right, with a length past the first or last support named as an overhang. */
  spansFt: z.array(plus.max(60)).min(1).max(6),
  leftOverhangFt: plus.max(20).optional(),
  rightOverhangFt: plus.max(20).optional(),
  /** Length of bearing at each support, in order, or one for all. */
  bearingIn: z.union([plus, z.array(plus)]),
  /** Down is positive: load that is always there, load that may sit on any spans, and loads at a place from the left end. */
  ...load,
  combination: words, loadSource: words,
  service: z.strictObject({ ...load, spanOver: z.number().finite().min(60).max(1200), source: words }).optional(),
  /** Between braces of the top flange and of the bottom one, or "held" where something holds that flange all along. */
  braces: z.strictObject({ topIn: z.union([plus, z.literal("held")]), bottomIn: z.union([plus, z.literal("held")]), source: words }),
  /** Whether the free end of an overhang is held against moving sideways and twisting. */
  freeEndHeld: z.boolean().default(false),
  kPhi: member.kPhi,
  hole: cfsHoleSchema.extend({ /** Clear from any hole to the edge of an interior bearing. */ supportClearIn: z.number().finite().nonnegative() }).optional(),
  /** What holds the member down where a support pulls on it. */
  holdDown: z.strictObject({ availableLb: plus, source: words }).optional(),
});
export type CfsSpansInput = z.input<typeof cfsSpansSchema>;

export interface CfsSpansResult {
  readonly shape: CfsShape;
  readonly checks: readonly CfsCheck[];
  readonly passes: boolean;
  readonly complete: boolean;
  readonly worst: number | null;
  /** Most down and most up at each support over every placing of the load, lb. */
  readonly reactions: readonly { readonly atFt: number; readonly mostLb: number; readonly leastLb: number }[];
  readonly momentsLbFt: { readonly sagging: number; readonly hogging: number };
  readonly deflectionIn: number | null;
  readonly patterns: number;
}

export function checkCfsSpans(i: z.output<typeof cfsSpansSchema>): CfsSpansResult | { refused: string } {
  const parsed = shapeOf(i);
  if (!parsed.ok) return { refused: parsed.reason };
  const { shape } = parsed;
  if (shape.kind !== "stud") return { refused: `${shape.designation} has no lips. This checks lipped C-sections; a track is struct.cfs_track.` };
  if (i.fuKsi < i.fyKsi) return { refused: "Fu is less than Fy." };
  const [left, right] = [i.leftOverhangFt ?? 0, i.rightOverhangFt ?? 0];
  if (i.spansFt.length < 2 && !left && !right) return { refused: "One span on two supports is struct.cfs_member. This is for more spans or an overhang." };
  const lengths = [...(left ? [left] : []), ...i.spansFt, ...(right ? [right] : [])];
  const breaks = lengths.reduce<number[]>((at, l) => [...at, (at[at.length - 1] ?? 0) + l * 12], [0]);
  const end = breaks[breaks.length - 1] ?? 0;
  const supports = breaks.slice(left ? 1 : 0, right ? -1 : undefined);
  const bearing = typeof i.bearingIn === "number" ? supports.map(() => i.bearingIn as number) : i.bearingIn;
  if (bearing.length !== supports.length) return { refused: `There are ${supports.length} supports. State a bearing length for each, or one for all.` };
  if ([...i.points, ...(i.service?.points ?? [])].some((p) => p.atFt * 12 > end + 1e-6)) return { refused: "A load is past the member's end." };
  if (!i.steadyPlf && !i.patternPlf && !i.points.length) return { refused: "There is no load to check." };

  const m: CfsMaterial = { fyKsi: i.fyKsi, fuKsi: i.fuKsi };
  const { count } = i;
  const list = new CheckList(i.method);
  const placings = (l: { steadyPlf: number; patternPlf: number; points: { atFt: number; loadLb: number }[] }, ei: number): BeamResult[] => {
    const points: BeamPoint[] = l.points.map((p) => ({ at: p.atFt * 12, load: p.loadLb / 1000 / count }));
    const all = l.patternPlf > 0 ? 2 ** lengths.length : 1;
    return Array.from({ length: all }, (_, bits) => solveBeam(breaks, supports, lengths.map((_l, n) => (l.steadyPlf + ((bits >> n) & 1 ? l.patternPlf : 0)) / 12000 / count), points, ei)).filter((r) => r !== null);
  };
  const runs = placings(i, 1);
  if (!runs.length) return { refused: "The member can move freely as described." };
  const stations = runs.flatMap((r) => r.stations);
  const sag = most(stations, (s) => s.moment);
  const hog = most(stations, (s) => -s.moment);
  const V = most(stations, (s) => Math.abs(s.shear));

  // Strength each way, by the flange that way compresses. No help is taken from the moment's shape (Cb is 1).
  const kPhi = i.kPhi?.value;
  const hole = i.hole;
  const bend = (flange: number | "held", length: number) => strongAxisBending(shape, m, flange === "held" ? { lyIn: 1, ltIn: 1 } : { lyIn: Math.min(flange, length), ltIn: Math.min(flange, length) }, { ...(hole ? { hole } : {}), ...(kPhi !== undefined ? { kPhi } : {}), braced: flange === "held" });
  const longest = Math.max(...lengths) * 12;
  if (sag > 0) list.strength("sagging", "Bending that compresses the top flange", "lbf.ft", sag, bend(i.braces.topIn, longest), count);
  if (hog > 0) list.strength("hogging", "Bending that compresses the bottom flange", "lbf.ft", hog, bend(i.braces.bottomIn, longest), count);
  // A free end that can sway and twist buckles at a longer length than its own.
  const loose = (left || right) && !i.freeEndHeld && (i.braces.bottomIn !== "held" || i.braces.topIn !== "held");
  if (loose) list.open("free_end", "Free end of the overhang", "Hold the free end against moving sideways and twisting, and say so (freeEndHeld). Without that the overhang's buckling length is longer than the braces give, and S100 gives no factor for it.", "F2", null, "1", "unsupported");
  const va = list.strength("shear", "Shear", "lbf", V, webShear(shape, m, hole), count);
  const local = strongAxisBending(shape, m, { lyIn: 1, ltIn: 1 }, { ...(hole ? { hole } : {}), kPhi: 1e6, braced: true });
  if (va !== null && local.ok) {
    const mao = i.method === "ASD" ? local.nominal / local.safety : local.nominal * local.phi;
    list.sum("bending_shear", "Bending with shear", most(stations, (s) => Math.hypot(s.moment / mao, s.shear / va)), 1, "H2", "the worst place over every placing of the load");
  }

  const flat = cfsFlats(shape).web;
  const reactions = supports.map((x, n) => {
    const each = runs.map((r) => r.reactions[n] ?? 0);
    return { atFt: x / 12, mostLb: Math.max(...each) * 1000 * count, leastLb: Math.min(...each) * 1000 * count };
  });
  supports.forEach((x, n) => {
    const N = bearing[n] ?? 0;
    const name = `support ${n + 1}`;
    const P = Math.max(0, ...runs.map((r) => r.reactions[n] ?? 0));
    if (P > 0) {
      // An end within 1.5 of the flat web counts as an end, whatever hangs past it (G5).
      const interior = Math.min(x, end - x) - N / 2 > 1.5 * flat;
      const web = webCrippling(shape, m, N, interior ? "interior-one-flange" : "end-one-flange", hole ? { hole, ...(interior ? { holeClearIn: hole.supportClearIn } : {}) } : {});
      list.strength(`support_${n + 1}`, `Reaction on the web, ${name}`, "lbf", P, web, count);
      if (web.ok && local.ok) {
        const sum = Math.max(...runs.map((r) => { const M = Math.max(0, -(r.atSupports[n]?.moment ?? 0)); return M > 0 ? (0.91 * Math.max(0, r.reactions[n] ?? 0)) / web.nominal + M / local.nominal : 0; }));
        const limit = i.method === "ASD" ? 1.33 / 1.7 : 1.33 * 0.9;
        if (sum > 0) list.sum(`support_${n + 1}_bending`, `Bending with web crippling, ${name}`, sum, limit, "H3", "the moment and reaction of the same placing of the load");
      }
    }
    const up = Math.max(0, ...runs.map((r) => -(r.reactions[n] ?? 0))) * 1000 * count;
    if (up > 0.5) {
      if (i.holdDown) list.sum(`support_${n + 1}_uplift`, `Uplift, ${name}`, up, i.holdDown.availableLb, "J4", `as stated by ${i.holdDown.source}`, "lbf");
      else list.open(`support_${n + 1}_uplift`, `Uplift, ${name}`, "The member pulls up here. State what holds it down.", "J4", up);
    }
  });

  let deflectionIn: number | null = null;
  if (i.service) {
    const s = i.service;
    const trial = placings(s, 1);
    // The least effective section anywhere serves for the whole length, which overstates the movement.
    const inertia = serviceInertia(shape, most(trial.flatMap((r) => r.stations), (p) => Math.abs(p.moment)), hole);
    const moved = placings(s, CFS_E * inertia);
    let worst = { ratio: 0, sag: 0, limit: 1 };
    lengths.forEach((l, n) => {
      const [a, b] = [breaks[n] ?? 0, breaks[n + 1] ?? 0];
      // An overhang's limit is read on twice its length, as IBC Table 1604.3 does.
      const limit = ((a < (supports[0] ?? 0) || b > (supports[supports.length - 1] ?? 0) ? 2 : 1) * l * 12) / s.spanOver;
      const moves = most(moved.flatMap((r) => r.stations.filter((p) => p.x >= a - 1e-9 && p.x <= b + 1e-9)), (p) => Math.abs(p.sag));
      if (moves / limit > worst.ratio) worst = { ratio: moves / limit, sag: moves, limit };
    });
    deflectionIn = worst.sag;
    list.sum("deflection", "Deflection", worst.sag, worst.limit, "L2", `length over ${s.spanOver}, twice the length for an overhang, with the least effective section all along`, "in");
  } else list.open("deflection", "Deflection", "State the service load and the limit.", "L2", null, "in");
  return { shape, checks: list.checks, passes: list.passes, complete: list.complete, worst: list.worst, reactions, momentsLbFt: { sagging: (sag * 1000 * count) / 12, hogging: (hog * 1000 * count) / 12 }, deflectionIn, patterns: runs.length };
}
