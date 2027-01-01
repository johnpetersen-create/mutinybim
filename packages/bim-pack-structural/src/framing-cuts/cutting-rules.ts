// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, type UnitSystem } from "@permitzip/bim-kernel";
/**
 * What the 2021 IRC lets you cut out of a wood framing member (R602.6,
 * R602.6.1, R502.8.1, R502.8.2, R802.7.1, R802.7.2 and P2603.2.1; read on
 * codes.iccsafe.org, 2026-12-26). Pure: a cut's size and place on a member
 * in, a verdict and its clause out. Lengths in inches.
 *
 * The limits read actual depths. A stud gets the higher limits only in a wall
 * stated as both nonbearing and interior. Where either isn't stated it is held
 * to the lower ones, and says so when only they fail. Limits
 * on notches and holes are prescriptive: passing them says nothing about the
 * member's strength, and a designed member can need more.
 */
export type CutMemberKind = "stud" | "top_plate" | "bottom_plate" | "joist" | "engineered" | "steel" | "other";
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
  /** True face of a straight round penetration. A skew crossing leaves an ellipse. */
  readonly bore?: { readonly diameterIn: number; readonly faceSpanIn: number };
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
  /** Studs and top plates: whether the wall is exterior, or null when nothing says. The higher limits are for an interior nonbearing wall only. */
  readonly exterior: boolean | null;
  /** A rafter, ridge or other roof member: the same limits, under R802.7. */
  readonly roof?: true;
  /** Where its span runs between its supports, inches along it, when it reaches past one; "several" when it runs over a support between its ends. Left out: from end to end. */
  readonly span?: readonly [number, number] | "several";
}
/** `ok`: within the limits. `review`: allowed only with something the model doesn't show. `over`: past a limit. `insufficient`: something it takes to judge isn't stated. `not_covered`: the code gives this member no limit. */
export type CutStatus = "ok" | "review" | "over" | "insufficient" | "not_covered";
export interface CutVerdict {
  readonly status: CutStatus;
  readonly clause: string;
  readonly why: string;
  /** The largest round hole the clause allows, and the band its centre must stay in, inches from the same edge as `from`. */
  readonly allowed?: { readonly diameterIn: number; readonly from: number; readonly to: number };
}
/** Roundoff from projected coordinates, with no construction allowance added to the limits. */
export const CUT_EPS_IN = 1e-7;
const EPS = CUT_EPS_IN;
/** How a length in inches prints; the model's own units when the reader passes them. */
export type SayLength = (inches: number) => string;
const SAY_INCHES: SayLength = (v) => `${(Math.round(v * 100) / 100).toString()} in`;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const STUD_EDGE_IN = 5 / 8;
const JOIST_EDGE_IN = 2;
/** P2603.2.1: piping nearer an edge than this gets a steel shield plate. */
export const SHIELD_EDGE_IN = 1.25;
export const shieldEdgeWords = (units: UnitSystem): string => (units === "imperial" ? "1-1/4 in" : fineLengthText(SHIELD_EDGE_IN * 25.4, units));

const hole = (depth: number, share: number, edge: number, want: number) => {
  const diameterIn = Math.min(depth * share, depth - 2 * edge);
  const r = Math.min(want, diameterIn) / 2;
  return { diameterIn, from: edge + r, to: depth - edge - r };
};

/** Whether R602.6 holds a wall to its lower limits: yes, no, or not until something is stated. */
const lowerLimits = (m: CutMember): boolean | null => (m.bearing === "bearing" || m.exterior === true ? true : m.bearing === "non_bearing" && m.exterior === false ? false : null);
const unstated = (m: CutMember): string => {
  const what = [...(m.bearing ? [] : ["bearing"]), ...(m.exterior === null ? ["exterior or interior"] : [])];
  return what.length ? `, and whether this wall is ${what.join(" and whether it is ")} isn't stated` : "";
};

function stud(m: CutMember, c: MemberCut, say: SayLength): CutVerdict {
  const clause = "R602.6";
  const size = c.to - c.from;
  const share = size / m.depthIn;
  const lower = lowerLimits(m);
  if (c.shape === "notch") {
    if (share <= 0.25 + EPS / m.depthIn) return { status: "ok", clause, why: `notch ${say(size)}, ${pct(share)} of the stud's depth (25% allowed)` };
    if (share <= 0.4 + EPS / m.depthIn && lower !== true) return lower === false
      ? { status: "ok", clause, why: `notch ${say(size)}, ${pct(share)} of the stud's depth (40% allowed in an interior nonbearing wall)` }
      : { status: "review", clause, why: `notch ${pct(share)} of the stud's depth: allowed (to 40%) only in an interior nonbearing wall${unstated(m)}` };
    return { status: "over", clause, why: `notch ${say(size)}, ${pct(share)} of the stud's depth: over ${lower === false ? "40%" : "25%"}${m.bearing === "non_bearing" && m.exterior ? ", the most in an exterior wall" : ""}` };
  }
  const allowed = hole(m.depthIn, lower === false ? 0.6 : 0.4, STUD_EDGE_IN, size);
  const edge = Math.min(c.from, m.depthIn - c.to);
  if (share > 0.6 + EPS / m.depthIn) return { status: "over", clause, why: `hole ${say(size)}, ${pct(share)} of the stud's depth: over 60%`, allowed };
  if (edge < STUD_EDGE_IN - EPS) return { status: "over", clause, why: `hole ${say(edge)} from the stud's edge: ${say(STUD_EDGE_IN)} is the least`, allowed };
  if (!c.round) return { status: "review", clause, why: `a ${say(size)} deep hole that isn't round: the clause gives a diameter only`, allowed };
  if (share > 0.4 + EPS / m.depthIn && lower !== false) return { status: "review", clause, why: `hole ${pct(share)} of the stud's depth: over 40% in a bearing or exterior wall, each stud bored is doubled and no more than two doubled studs in a row are bored${lower === null ? unstated(m) : ""}`, allowed };
  return { status: "ok", clause, why: `hole ${say(size)}, ${pct(share)} of the stud's depth, ${say(edge)} from its edge`, allowed };
}

function plate(m: CutMember, c: MemberCut): CutVerdict {
  const share = (c.to - c.from) / m.depthIn;
  if (m.kind === "bottom_plate") return { status: "not_covered", clause: "R602.6", why: `${pct(share)} of the bottom plate's width is cut: the clause gives bottom plates no limit` };
  if (share <= 0.5 + EPS / m.depthIn) return { status: "ok", clause: "R602.6.1", why: `${pct(share)} of the top plate's width is cut (50% before a tie is needed)` };
  if (lowerLimits(m) === false) return { status: "not_covered", clause: "R602.6.1", why: `${pct(share)} of the top plate's width is cut: the clause asks for a tie only in exterior and bearing walls` };
  if (m.bearing === "non_bearing" && m.exterior === null) return { status: "review", clause: "R602.6.1", why: `${pct(share)} of the top plate's width is cut: a tie is needed if the wall is exterior, and that isn't stated` };
  return { status: "review", clause: "R602.6.1", why: `${pct(share)} of the top plate's width is cut: over 50%, it needs a 0.054 in (16 ga) x 1-1/2 in tie across the cut, or wood structural panels over that whole side` };
}

function joist(m: CutMember, c: MemberCut, say: SayLength): CutVerdict {
  const clause = cutClause("joist", m.roof);
  const size = c.to - c.from;
  if (c.shape === "notch") {
    const long = c.alongTo - c.alongFrom;
    const atEnd = c.alongFrom <= EPS || c.alongTo >= m.lengthIn - EPS;
    const most = atEnd ? m.depthIn / 4 : m.depthIn / 6;
    if (size > most + EPS) return { status: "over", clause, why: `notch ${say(size)} deep: ${say(most)} (1/${atEnd ? 4 : 6} of the depth) is the most ${atEnd ? "at an end" : "along the member"}` };
    if (atEnd) return { status: "ok", clause, why: `end notch ${say(size)} deep (${say(most)} allowed)` };
    if (long > m.depthIn / 3 + EPS) return { status: "over", clause, why: `notch ${say(long)} long: ${say(m.depthIn / 3)} (1/3 of the depth) is the most` };
    if (m.span === "several") return { status: "review", clause, why: "it runs over a support between its ends: keep the notch out of the middle third of each span" };
    const [s0, s1] = m.span ?? [0, m.lengthIn];
    if (m.span && (c.alongFrom < s0 || c.alongTo > s1)) return { status: "review", clause, why: "it is over a support or in the part past it: the clause places notches by the span" };
    const third = (s1 - s0) / 3;
    if (c.alongTo > s0 + third && c.alongFrom < s1 - third) return { status: "over", clause, why: "a notch in the middle third of the span isn't allowed" };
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

/** The clause a cut right through or along a member breaks. Cold-formed steel isn't under the wood framing clauses. */
export const cutClause = (kind: CutMemberKind, roof = false): string => kind === "stud" ? "R602.6" : kind === "steel" ? "" : `${roof ? "R802.7" : "R502.8"}.${kind === "engineered" ? 2 : 1}`;

export function judgeCut(m: CutMember, c: MemberCut, say: SayLength = SAY_INCHES): CutVerdict {
  if (c.shape === "severed" && m.kind !== "top_plate" && m.kind !== "bottom_plate") return { status: "over", clause: cutClause(m.kind, m.roof), why: "it cuts the member right through" };
  switch (m.kind) {
    case "stud": return stud(m, c, say);
    case "top_plate": case "bottom_plate": return plate(m, c);
    case "joist": return joist(m, c, say);
    case "engineered": return { status: "insufficient", clause: cutClause("engineered", m.roof), why: "engineered wood isn't cut, notched or bored except as its manufacturer allows, or as its design considers" };
    case "steel": return { status: "insufficient", clause: "", why: "it is cold-formed steel: the limits for wood don't apply, so the hole is checked with the steel design" };
    default: return { status: "not_covered", clause: "", why: "the code gives this member no limit" };
  }
}

/** Clear wood between two normal round bores, including vertical staggering.
 * Other shapes keep their conservative projected envelopes. */
export function cutClearanceIn(a: MemberCut, b: MemberCut): number {
  if (a.bore && b.bore && a.bore.diameterIn === a.bore.faceSpanIn && b.bore.diameterIn === b.bore.faceSpanIn) {
    const along = (a.alongFrom + a.alongTo - b.alongFrom - b.alongTo) / 2;
    const across = (a.from + a.to - b.from - b.to) / 2;
    return Math.max(0, Math.hypot(along, across) - (a.bore.diameterIn + b.bore.diameterIn) / 2);
  }
  const along = Math.max(a.alongFrom, b.alongFrom) - Math.min(a.alongTo, b.alongTo);
  const across = Math.max(a.from, b.from) - Math.min(a.to, b.to);
  return Math.hypot(Math.max(0, along), Math.max(0, across));
}

/** Two cuts in one member: a stud's hole isn't at a notch's section (R602.6); a joist's hole is 2 in from any other hole or notch (R502.8.1). */
export function cutsTooClose(kind: CutMemberKind, a: MemberCut, b: MemberCut, say: SayLength = SAY_INCHES, roof = false): string | null {
  const gap = Math.max(a.alongFrom, b.alongFrom) - Math.min(a.alongTo, b.alongTo);
  if (kind === "stud") return a.shape !== b.shape && gap < -EPS ? "a hole at the same section as a notch (R602.6)" : null;
  if (kind !== "joist" || (a.shape === "notch" && b.shape === "notch")) return null;
  const apart = cutClearanceIn(a, b);
  return apart < JOIST_EDGE_IN - EPS ? `a hole ${say(apart)} from another hole or notch: ${say(JOIST_EDGE_IN)} is the least (${cutClause("joist", roof)})` : null;
}
