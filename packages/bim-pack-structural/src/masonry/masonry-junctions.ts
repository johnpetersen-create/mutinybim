// SPDX-License-Identifier: Apache-2.0
import type { FramingFinding } from "../wood-framing/wall-framing-members";
import type { Span } from "./masonry-coursing";
import { rebarOf } from "./masonry-units";
import type { MasonryBar, MasonryBars, MasonryBox } from "./masonry-wall-layout";

/**
 * How two walls are joined where one ends on the other's face. The wall that
 * ends there lays what joins them: bent bars from its bond beams, turned along
 * the wall it meets, or an open joint. The other wall grouts the cell they
 * turn in. A description alone lays nothing, and is never read as steel.
 */

export interface JunctionStatement {
  readonly how: "tied" | "isolated";
  readonly detail: string;
  /** Bent bars, one for each bar of a bond beam both walls have: the leg each way from the bend. */
  readonly bars?: { readonly legIn: number } | undefined;
  /** Isolated: the open joint left between the two. */
  readonly jointIn?: number | undefined;
}

/** Bent bars from this wall's end into the wall it stops at. Lengths in inches. */
export interface TeeTie {
  readonly legIn: number;
  /** Half the thickness of the wall it stops at, and its face shell. */
  readonly halfIn: number;
  readonly shellIn: number;
  /** Largest vertical bar or dowel in that wall. The bars turn on the near side of it. */
  readonly verticalIn: number;
  /** That wall's bond beams: their tops over this wall's base, and where they are masonry, measured across this wall from its centre line. */
  readonly beams: readonly { readonly topIn: number; readonly runs: readonly Span[] }[];
  /** The lap the engineer states. */
  readonly lapIn?: number | undefined;
}

export interface MasonryJunction {
  readonly otherId: string;
  readonly where: "start" | "end" | "face";
  readonly how: "interlocked" | "butted" | "tied" | "isolated" | "undecided";
  /** What joins the two is laid here or on the other wall. False: it is only described, or not decided. */
  readonly laid: boolean;
  /** The wall whose set counts the bars, mortar or joint. Null for this one. */
  readonly countedOn: string | null;
  readonly bars: number;
  readonly barFt: number;
  readonly mortarFt3: number;
  readonly jointFt: number;
  readonly detail: string;
}

/** Bent bars at a tee, from the bond beams both walls have at one height. A bar whose leg would leave the masonry is reported and not laid. */
export function tieBars(o: {
  readonly tie: TeeTie; readonly which: "start" | "end"; readonly otherId: string;
  /** This wall's end face, the length of each of its beams from there, and the other wall's middle along this one. */
  readonly faceIn: number; readonly middleIn: number;
  readonly beams: readonly { readonly topIn: number; readonly midIn: number; readonly key: string; readonly bars: MasonryBars; readonly longIn: number }[];
  /** This wall's largest vertical bar or dowel. */
  readonly verticalIn: number; readonly halfCoreIn: number; readonly coverIn: number; readonly say: (inches: number) => string; readonly findings: FramingFinding[];
}): MasonryBar[] {
  const { tie, say, findings } = o;
  const IN = 25.4;
  const out: MasonryBar[] = [];
  const bad = (subject: string, message: string) => findings.push({ code: "tie", severity: "error", subject: `tee:${o.otherId}:${subject}`, message });
  const along = o.which === "start" ? 1 : -1;
  const met = o.beams.flatMap((b) => { const theirs = tie.beams.find((t) => Math.abs(t.topIn - b.topIn) < 0.1); return theirs ? [{ b, theirs }] : []; });
  if (!met.length) { bad("none", `Bent bars tie this wall to ${o.otherId}, and no bond beam of the two is at one height. None are laid.`); return out; }
  const alone = o.beams.filter((b) => !met.some((m) => m.b === b));
  if (alone.length) findings.push({ code: "tie-beams", severity: "warning", subject: `tee:${o.otherId}`, message: `The bond beam${alone.length > 1 ? "s" : ""} at ${alone.map((b) => say(b.topIn)).join(", ")} meet${alone.length > 1 ? "" : "s"} none in ${o.otherId}, so no bar ties ${alone.length > 1 ? "them" : "it"} there.` });
  for (const [i, { b, theirs }] of met.entries()) {
    const r = rebarOf(b.bars.size);
    if (!r) continue;
    const d = r.diameterIn;
    // Beside the vertical bars in both walls, and lying on the straight bars.
    const [offHere, offThere] = [(o.verticalIn + d) / 2, (tie.verticalIn + d) / 2];
    const bend = o.middleIn + along * offThere, z = b.midIn + d;
    if (offThere + d / 2 > tie.halfIn - tie.shellIn || offHere + d / 2 > o.halfCoreIn) { bad(b.key, `The bent bars at ${say(b.topIn)} don't fit beside the vertical bars in the core. Use smaller bars.`); continue; }
    if (z + d / 2 > b.topIn - 0.5) { bad(b.key, `The bent bars at ${say(b.topIn)} don't fit over the bond beam's bars in one course.`); continue; }
    if (Math.abs(o.faceIn - bend) + b.longIn - o.coverIn < tie.legIn) { bad(b.key, `The bond beam at ${say(b.topIn)} is only ${say(b.longIn)} long at this end, too short for a ${say(tie.legIn)} leg.`); continue; }
    for (let n = 0; n < b.bars.count; n++) {
      // Two bars turn away from each other. Single ones turn about, beam by beam.
      const side = (b.bars.count === 1 ? i : n) % 2 === 0 ? 1 : -1;
      const from = side * offHere, to = side * (offHere + tie.legIn);
      if (!theirs.runs.some(([s, e]) => Math.min(from, to, 0) > s - 0.01 && Math.max(from, to, 0) < e + 0.01)) { bad(`${b.key}.${n}`, `A bent bar at ${say(b.topIn)} would run past the end, an opening or a movement joint in ${o.otherId}. It is left out: shorten the leg or move the opening.`); continue; }
      const [ua, ub] = [bend, bend + along * tie.legIn].sort((x, y) => x - y) as [number, number];
      const [va, vb] = [from, to].sort((x, y) => x - y) as [number, number];
      const leg: MasonryBox = { u0: (bend - d / 2) * IN, u1: (bend + d / 2) * IN, v0: va * IN, v1: vb * IN, z0: (z - d / 2) * IN, z1: (z + d / 2) * IN };
      out.push({ key: `tb${o.which}${b.key}.${n}`, role: "tie_bar", size: b.bars.size, lengthIn: 2 * tie.legIn, u0: ua * IN, u1: ub * IN, v0: (from - d / 2) * IN, v1: (from + d / 2) * IN, z0: leg.z0, z1: leg.z1, legs: [leg] });
    }
    const lap = tie.legIn - (Math.abs(o.faceIn - bend) + o.coverIn);
    if (i === 0 && tie.lapIn !== undefined && lap < tie.lapIn - 0.01) findings.push({ code: "tie-lap", severity: "warning", subject: `tee:${o.otherId}`, message: `The bent bars into ${o.otherId} lap this wall's by ${say(Math.max(0, lap))}, less than the ${say(tie.lapIn)} stated. Lengthen the leg.` });
  }
  return out;
}
