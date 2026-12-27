// SPDX-License-Identifier: Apache-2.0
/**
 * What the 2021 IRC lets you cut out of a wood framing member (R602.6,
 * R602.6.1, R502.8.1, R502.8.2, R802.7.1, R802.7.2 and P2603.2.1; read on
 * codes.iccsafe.org, 2026-12-26). Pure: a cut's size and place on a member
 * in, a verdict and its clause out. Lengths in inches.
 *
 * The limits read actual depths. A stud whose wall isn't stated as bearing or
 * not is held to the bearing limits, and says so when only they fail. Limits
 * on notches and holes are prescriptive: passing them says nothing about the
 * member's strength, and a designed member can need more.
 */
export type CutMemberKind = "stud" | "top_plate" | "bottom_plate" | "joist" | "engineered" | "other";
/** `bore`: wood left on both sides. `notch`: open at one edge. `severed`: nothing left. */
export interface MemberCut {
  readonly shape: "bore" | "notch" | "severed";
  /** Across the member's depth: from its lower (or first) edge, inches. */
  readonly from: number;
  readonly to: number;
  /** Along the member: from its start, inches. */
  readonly alongFrom: number;
  readonly alongTo: number;
  /** False for a duct or an oval: the code gives a diameter for holes only. */
  readonly round: boolean;
  /** For a joist: which edge a notch is open at. */
  readonly edge?: "bottom" | "top";
}
export interface CutMember {
  readonly kind: CutMemberKind;
  readonly depthIn: number;
  readonly thicknessIn: number;
  readonly lengthIn: number;
  /** Studs and top plates: the wall's stated classification, or null. */
  readonly bearing: "bearing" | "non_bearing" | null;
}
/** `ok`: within the limits. `review`: allowed only with something the model doesn't show. `over`: past a limit. `not_covered`: the code gives this member no limit. */
export type CutStatus = "ok" | "review" | "over" | "not_covered";
export interface CutVerdict {
  readonly status: CutStatus;
  readonly clause: string;
  readonly why: string;
  /** The largest round hole the clause allows, and the band its centre must stay in, inches from the same edge as `from`. */
  readonly allowed?: { readonly diameterIn: number; readonly from: number; readonly to: number };
}
const EPS = 0.01;
/** How a length in inches prints; the model's own units when the reader passes them. */
export type SayLength = (inches: number) => string;
const SAY_INCHES: SayLength = (v) => `${(Math.round(v * 100) / 100).toString()} in`;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const STUD_EDGE_IN = 5 / 8;
const JOIST_EDGE_IN = 2;
/** P2603.2.1: piping nearer an edge than this gets a steel shield plate. */
export const SHIELD_EDGE_IN = 1.25;

const hole = (depth: number, share: number, edge: number, want: number) => {
  const diameterIn = Math.min(depth * share, depth - 2 * edge);
  const r = Math.min(want, diameterIn) / 2;
  return { diameterIn, from: edge + r, to: depth - edge - r };
};

function stud(m: CutMember, c: MemberCut, say: SayLength): CutVerdict {
  const clause = "R602.6";
  const size = c.to - c.from;
  const share = size / m.depthIn;
  if (c.shape === "notch") {
    if (share <= 0.25 + EPS / m.depthIn) return { status: "ok", clause, why: `notch ${say(size)}, ${pct(share)} of the stud's depth (25% allowed)` };
    if (share <= 0.4 + EPS / m.depthIn && m.bearing !== "bearing") return { status: "review", clause, why: `notch ${pct(share)} of the stud's depth: allowed (to 40%) only in an interior nonbearing wall${m.bearing ? "" : ", and this wall's bearing isn't stated"}` };
    return { status: "over", clause, why: `notch ${say(size)}, ${pct(share)} of the stud's depth: over ${m.bearing === "non_bearing" ? "40%" : "25%"}` };
  }
  const allowed = hole(m.depthIn, m.bearing === "non_bearing" ? 0.6 : 0.4, STUD_EDGE_IN, size);
  if (!c.round) return { status: "review", clause, why: `a ${say(size)} deep hole that isn't round: the clause gives a diameter only`, allowed };
  const edge = Math.min(c.from, m.depthIn - c.to);
  if (share > 0.6 + EPS / m.depthIn) return { status: "over", clause, why: `hole ${say(size)}, ${pct(share)} of the stud's depth: over 60%`, allowed };
  if (edge < STUD_EDGE_IN - EPS) return { status: "over", clause, why: `hole ${say(edge)} from the stud's edge: ${say(STUD_EDGE_IN)} is the least`, allowed };
  if (share > 0.4 + EPS / m.depthIn && m.bearing !== "non_bearing") return { status: "review", clause, why: `hole ${pct(share)} of the stud's depth: over 40% in a bearing or exterior wall, each stud bored is doubled and no more than two doubled studs in a row are bored${m.bearing ? "" : " (this wall's bearing isn't stated)"}`, allowed };
  return { status: "ok", clause, why: `hole ${say(size)}, ${pct(share)} of the stud's depth, ${say(edge)} from its edge`, allowed };
}

function plate(m: CutMember, c: MemberCut): CutVerdict {
  const share = (c.to - c.from) / m.depthIn;
  if (m.kind === "bottom_plate") return { status: "not_covered", clause: "R602.6", why: `${pct(share)} of the bottom plate's width is cut: the clause gives bottom plates no limit` };
  if (share <= 0.5 + EPS / m.depthIn) return { status: "ok", clause: "R602.6.1", why: `${pct(share)} of the top plate's width is cut (50% before a tie is needed)` };
  if (m.bearing === "non_bearing") return { status: "review", clause: "R602.6.1", why: `${pct(share)} of the top plate's width is cut: a tie is needed if the wall is exterior` };
  return { status: "review", clause: "R602.6.1", why: `${pct(share)} of the top plate's width is cut: over 50%, it needs a 0.054 in (16 ga) x 1-1/2 in tie across the cut, or wood structural panels over that whole side` };
}

function joist(m: CutMember, c: MemberCut, say: SayLength): CutVerdict {
  const clause = "R502.8.1";
  const size = c.to - c.from;
  if (c.shape === "notch") {
    const long = c.alongTo - c.alongFrom;
    const atEnd = c.alongFrom <= EPS || c.alongTo >= m.lengthIn - EPS;
    const most = atEnd ? m.depthIn / 4 : m.depthIn / 6;
    if (size > most + EPS) return { status: "over", clause, why: `notch ${say(size)} deep: ${say(most)} (1/${atEnd ? 4 : 6} of the depth) is the most ${atEnd ? "at an end" : "along the member"}` };
    if (atEnd) return { status: "ok", clause, why: `end notch ${say(size)} deep (${say(most)} allowed)` };
    if (long > m.depthIn / 3 + EPS) return { status: "over", clause, why: `notch ${say(long)} long: ${say(m.depthIn / 3)} (1/3 of the depth) is the most` };
    if (c.alongTo > m.lengthIn / 3 && c.alongFrom < (2 * m.lengthIn) / 3) return { status: "over", clause, why: "a notch in the middle third of the span isn't allowed" };
    if (c.edge === "bottom" && m.thicknessIn >= 3.5 - EPS) return { status: "over", clause, why: "a member 4 in or more thick (nominal) isn't notched on its tension side, except at its ends" };
    return { status: "ok", clause, why: `notch ${say(size)} deep (${say(most)} allowed), outside the middle third` };
  }
  const allowed = hole(m.depthIn, 1 / 3, JOIST_EDGE_IN, size);
  const fits = allowed.diameterIn > 0 ? { allowed } : {};
  if (size > m.depthIn / 3 + EPS) return { status: "over", clause, why: `hole ${say(size)}: ${say(m.depthIn / 3)} (1/3 of the depth) is the most`, ...fits };
  const edge = Math.min(c.from, m.depthIn - c.to);
  if (edge < JOIST_EDGE_IN - EPS) return { status: "over", clause, why: `hole ${say(edge)} from the ${c.from < m.depthIn - c.to ? "bottom" : "top"}: ${say(JOIST_EDGE_IN)} is the least`, ...fits };
  if (!c.round) return { status: "review", clause, why: "a hole that isn't round: the clause gives a diameter only", ...fits };
  return { status: "ok", clause, why: `hole ${say(size)} (${say(m.depthIn / 3)} allowed), ${say(edge)} from the edge`, ...fits };
}

export function judgeCut(m: CutMember, c: MemberCut, say: SayLength = SAY_INCHES): CutVerdict {
  if (c.shape === "severed" && m.kind !== "top_plate" && m.kind !== "bottom_plate") return { status: "over", clause: m.kind === "stud" ? "R602.6" : m.kind === "engineered" ? "R502.8.2" : "R502.8.1", why: "it cuts the member right through" };
  switch (m.kind) {
    case "stud": return stud(m, c, say);
    case "top_plate": case "bottom_plate": return plate(m, c);
    case "joist": return joist(m, c, say);
    case "engineered": return { status: "review", clause: "R502.8.2", why: "engineered wood isn't cut, notched or bored except as its manufacturer allows, or as its design considers" };
    default: return { status: "not_covered", clause: "", why: "the code gives this member no limit" };
  }
}

/** Two cuts in one member: a stud's hole isn't at a notch's section (R602.6); a joist's hole is 2 in from any other hole or notch (R502.8.1). */
export function cutsTooClose(kind: CutMemberKind, a: MemberCut, b: MemberCut, say: SayLength = SAY_INCHES): string | null {
  const gap = Math.max(a.alongFrom, b.alongFrom) - Math.min(a.alongTo, b.alongTo);
  if (kind === "stud") return a.shape !== b.shape && gap < -EPS ? "a hole at the same section as a notch (R602.6)" : null;
  if (kind !== "joist" || (a.shape === "notch" && b.shape === "notch")) return null;
  const across = Math.max(a.from, b.from) - Math.min(a.to, b.to);
  const apart = Math.hypot(Math.max(0, gap), Math.max(0, across));
  return apart < JOIST_EDGE_IN - EPS ? `a hole ${say(apart)} from another hole or notch: ${say(JOIST_EDGE_IN)} is the least (R502.8.1)` : null;
}
