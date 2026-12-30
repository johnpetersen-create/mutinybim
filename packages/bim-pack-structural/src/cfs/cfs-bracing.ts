// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CheckList, type CfsCheck, type CfsMethod } from "./cfs-check";
import { cfsFramingEditionSchema, cfsEditionOf, underEdition } from "./cfs-edition";
import { cfsMemberSchema, shapeOf } from "./cfs-member";
import { cfsGross, type CfsShape } from "./cfs-section";

/**
 * What a brace has to hold, and what it takes for a drawn piece of steel to be
 * one. A brace between studs, joists or rafters shortens the length that
 * buckles only where its force, its connection, its stiffness and the place
 * its force leaves the building are all enough. A wall works its own bridging
 * out with the same rules (cfs-wall-design.ts).
 */

/** S100 C2.2.1(a): a brace takes this much more than its share of a uniform load's twist. */
const UNIFORM = 1.5;
/** S100 C2.2.1(b): a load nearer a brace than this part of the space between braces is all that brace's. */
const NEAR = 0.3;
/** The same for a load farther off, falling to nothing at the next brace. */
const FAR = 1.4;

/** S100 Eq. C2.2.1-3: the force at each flange that keeps a uniformly loaded C-section from twisting. `armIn`: from its shear center to the load. */
export const uniformBraceForce = (armIn: number, depthIn: number, plf: number, reachFt: number): number => UNIFORM * (armIn / depthIn) * plf * reachFt;
/** The part of a load at one place that a brace answers for, `apart` from it, with braces `spacing` apart on that side. */
export const pointShare = (apart: number, spacing: number): number =>
  apart <= NEAR * spacing + 8 * Number.EPSILON * Math.max(1, spacing) ? 1 : apart < spacing ? FAR * (1 - apart / spacing) : 0;

/** S100 C2.3: the stiffness, lb per in, that makes `n` points along a compressed member braces, `spacingIn` apart. */
export const braceStiffness = (axialLb: number, n: number, spacingIn: number, method: CfsMethod): number =>
  ((2 * (4 - 2 / n)) / spacingIn) * (method === "ASD" ? 2 * axialLb : axialLb / 0.75);
/** Part of its compression a braced member pushes sideways with: S240 B3.4.1.2 for walls, and S100 Eq. C2.3-1. */
export const [WALL_BRACE_SHARE, COLUMN_BRACE_SHARE] = [0.02, 0.01] as const;

/** With only the spacing known the critical brace can fall between point loads.
 * Sweep the four breakpoints of each C2.2.1(b) share. Between them the sum
 * is linear. At 0.3 spacings the full share applies on BOTH sides, even when
 * one load enters its full-share interval exactly where another leaves it.
 * Sorting once avoids comparing every load with every other load. */
function peakPointLoad(points: readonly { readonly atFt: number; readonly lb: number }[], spacing: number): number {
  if (points.length < 2) return Math.max(0, points[0]?.lb ?? 0);
  const near = NEAR * spacing;
  const events: { at: number; slope: number; enter: number; leave: number }[] = [];
  for (const { atFt, lb } of points) {
    const rate = FAR * lb / spacing;
    const jump = lb * (1 - FAR * (1 - NEAR));
    events.push(
      { at: atFt - spacing, slope: rate, enter: 0, leave: 0 },
      { at: atFt - near, slope: -rate, enter: jump, leave: 0 },
      { at: atFt + near, slope: -rate, enter: 0, leave: jump },
      { at: atFt + spacing, slope: rate, enter: 0, leave: 0 },
    );
  }
  events.sort((a, b) => a.at - b.at);
  let last = 0, value = 0, slope = 0, peak = 0;
  let i = 0;
  let turn = events[i];
  while (turn) {
    const at: number = turn.at;
    value += slope * (at - last);
    last = at;
    // Coincident breakpoints can differ by a few ulps after subtracting distances.
    const epsilon = 8 * Number.EPSILON * Math.max(1, Math.abs(at), spacing);
    let enter = 0, leave = 0;
    while (turn && turn.at - at <= epsilon) {
      slope += turn.slope;
      enter += turn.enter;
      leave += turn.leave;
      turn = events[++i];
    }
    peak = Math.max(peak, value, value + enter, value + enter - leave);
    value += enter - leave;
  }
  // Roundoff in the slope sweep must not put a full-share group a fraction
  // above a connection rated for exactly its entire downward load.
  return Math.min(peak, points.reduce((sum, p) => sum + Math.max(0, p.lb), 0));
}

/** The largest brace force for any location at the stated spacing. */
export function worstBraceForce(s: CfsShape, plf: number, points: readonly { readonly atFt: number; readonly lb: number }[], spacingIn: number): number {
  const arm = cfsGross(s).mIn;
  const a = spacingIn / 12;
  const gathered = peakPointLoad(points, a);
  return uniformBraceForce(arm, s.depthIn, plf, a) + (arm / s.depthIn) * gathered;
}

const plus = z.number().finite().positive();
const words = z.string().trim().min(3).max(300);
const member = cfsMemberSchema.shape;

export const cfsBracingSchema = z.strictObject({
  edition: cfsFramingEditionSchema.optional(),
  designation: member.designation, dimensions: member.dimensions, method: member.method,
  combination: words, loadSource: words,
  /** Which rule says what the braces are for. "both_flanges": neither flange is held by deck or sheathing, S100 C2.2.1. "far_flange": deck holds the compressed flange all along and these hold the other, S240 B2.6 and B4.5. "wall": S240 B3.4.1. */
  rule: z.enum(["both_flanges", "far_flange", "wall"]),
  lengthFt: plus.max(60),
  /** Where the braces are, from the left end. Both ends are held as well, by what the member frames into. */
  bracesFt: z.array(plus.max(60)).min(1).max(40),
  uniformPlf: z.number().finite().nonnegative().default(0),
  points: z.array(z.strictObject({ atFt: z.number().finite().nonnegative(), loadLb: plus })).max(20).default([]),
  /** From the middle of the web to where the load lands, toward the lips. It adds to the distance the load twists the member with. */
  offsetIn: z.number().finite().min(-6).max(6).default(0),
  /** Load across the flanges, pushing on the top one, such as the part of a roof load that runs down the slope. */
  acrossPlf: z.number().finite().nonnegative().default(0),
  axialLb: z.number().finite().nonnegative().default(0),
  /** What the bracing is built to hold. Anything left out is left open: a piece that is only drawn braces nothing. */
  brace: z.strictObject({
    kind: words,
    /** Available strength at each flange of one member, of the piece and of what fastens it. */
    strengthLb: plus.optional(), connectionLb: plus.optional(),
    stiffnessLbPerIn: plus.optional(),
    /** How many members one line gathers before it is anchored, and the available strength there. */
    membersPerAnchor: z.number().int().min(1).max(200).optional(), anchorLb: plus.optional(),
    /** Angle from square across the member. */
    angleDeg: z.number().finite().min(0).max(75).default(0),
    /** It holds both flanges against moving sideways, or for "far_flange" the one that deck does not. */
    holds: z.boolean().optional(),
    source: words,
  }),
  /** For "far_flange": the deck is one S240 B2.6(b) counts, and how far apart the members stand, which S240-20 limits. */
  deck: z.strictObject({ detail: words, meets: z.literal(true), memberSpacingIn: plus.optional() }).optional(),
});
export type CfsBracingInput = z.input<typeof cfsBracingSchema>;

export interface CfsBraceForce {
  readonly atFt: number;
  /** Across the member at each flange, lb, before any angle. */
  readonly topLb: number;
  readonly bottomLb: number;
}
export interface CfsBracingResult {
  readonly shape: CfsShape;
  readonly checks: readonly CfsCheck[];
  readonly passes: boolean;
  readonly complete: boolean;
  readonly worst: number | null;
  readonly braces: readonly CfsBraceForce[];
  /** The most one brace holds at a flange, along the brace, and what a line gathers. */
  readonly forceLb: number;
  readonly gatheredLb: number | null;
  readonly stiffnessLbPerIn: number;
}

/** S240 B2.6(b) and B4.5: a deck-braced joist or rafter over this long has its other flange held at least this often. */
const DECKED_FT = 8;
const DECKED_MEMBERS_IN = 24;

export function checkCfsBracing(i: z.output<typeof cfsBracingSchema>): CfsBracingResult | { refused: string } {
  const p = shapeOf(i);
  if (!p.ok) return { refused: p.reason };
  const s = p.shape;
  if (s.kind !== "stud") return { refused: `${s.designation} has no lips. This covers lipped C-sections. A Z-section pushes both its flanges the same way, which is another rule.` };
  if (!(i.uniformPlf > 0 || i.points.length || i.acrossPlf > 0 || i.axialLb > 0)) return { refused: "There is no load to brace against." };
  const at = [...new Set(i.bracesFt)].sort((a, b) => a - b);
  if (at.some((x) => x >= i.lengthFt - 1e-6)) return { refused: "A brace is at or past the member's end. The ends are held already." };
  if (i.points.some((x) => x.atFt > i.lengthFt + 1e-6)) return { refused: "A load is past the member's end." };
  if (i.rule === "far_flange" && i.axialLb > 0) return { refused: "The rule for a deck-braced joist or rafter is for bending. State an axial load under both_flanges." };
  if (i.rule === "far_flange" && i.acrossPlf > 0) return { refused: "The deck takes the load along it. Leave acrossPlf out for a deck-braced member, and check the deck for it." };
  const edition = cfsEditionOf(i);
  const arm = Math.abs(cfsGross(s).mIn + i.offsetIn);
  const list = new CheckList(i.method);
  const wall = i.rule === "wall", decked = i.rule === "far_flange";
  const clause = wall ? "S240-15 B3.4.1, S100 C2.2.1" : decked ? "S240-15 B2.6(b), B4.5" : i.axialLb > 0 ? "C2.2.1, C2.3" : "C2.2.1";

  const marks = [0, ...at, i.lengthFt];
  const along = i.axialLb * (wall ? WALL_BRACE_SHARE : COLUMN_BRACE_SHARE);
  const braces = at.map((x, k): CfsBraceForce => {
    const [before, after] = [x - (marks[k] ?? 0), (marks[k + 2] ?? i.lengthFt) - x];
    const reach = (before + after) / 2;
    const twist = uniformBraceForce(arm, s.depthIn, i.uniformPlf, reach) +
      (arm / s.depthIn) * i.points.reduce((sum, q) => sum + q.loadLb * pointShare(Math.abs(q.atFt - x), q.atFt < x ? before : after), 0);
    // A push on the top flange is all the top brace's: half as a push and half as twist. The two are added whichever way they act.
    return { atFt: x, topLb: decked ? 0 : twist + UNIFORM * i.acrossPlf * reach + along, bottomLb: twist + along };
  });
  const across = Math.max(...braces.flatMap((b) => [b.topLb, b.bottomLb]));
  const tilt = Math.cos((i.brace.angleDeg * Math.PI) / 180);
  const force = across / tilt;
  // C2.3 is written for braces evenly spaced. Where they are not, the shortest space asks for the most.
  const gaps = marks.slice(1).map((x, k) => (x - (marks[k] ?? 0)) * 12);
  const stiffness = i.axialLb > 0 ? braceStiffness(i.axialLb, at.length, Math.min(...gaps), i.method) / tilt ** 2 : 0;
  const b = i.brace;
  const by = `as stated by ${b.source}`;
  const leaning = b.angleDeg > 0 ? `, ${b.angleDeg} degrees from square` : "";
  const need = (key: string, label: string, demand: number, have: number | undefined, unit: CfsCheck["unit"], at_: string, say: string) => {
    if (have === undefined) list.open(key, label, say, at_, demand, unit);
    else list.sum(key, label, demand, have, at_, by, unit);
  };

  if (!b.holds) list.open("holds", decked ? "The other flange is held" : "Both flanges are held", decked ? "Say whether the piece holds the flange the deck does not (brace.holds)." : "Say whether the piece holds both flanges at each brace and at the ends (brace.holds). One that holds only one of them leaves the member free to twist.", decked ? "S240-15 B2.6(b)" : "C2.2.1", null, "1");
  need("strength", `Brace force at a flange${leaning}`, force, b.strengthLb, "lbf", clause, "State the piece's available strength (brace.strengthLb).");
  need("connection", `Brace force through its connection${leaning}`, force, b.connectionLb, "lbf", clause, "State the available strength of what fastens it to the member (brace.connectionLb).");
  if (stiffness > 0) need("stiffness", "Brace stiffness, lb per in", stiffness, b.stiffnessLbPerIn, "lbf/in", "C2.3", "State its stiffness at the member (brace.stiffnessLbPerIn).");
  const run = b.membersPerAnchor === undefined ? null : force * b.membersPerAnchor;
  if (run === null) list.open("anchor", "Force gathered at the anchorage", "State how many members a line gathers before it is anchored, and the available strength there (brace.membersPerAnchor, brace.anchorLb). The forces add up along the line.", clause);
  else need("anchor", `Force gathered from ${b.membersPerAnchor} member${b.membersPerAnchor === 1 ? "" : "s"} at the anchorage`, run, b.anchorLb, "lbf", clause, "State the available strength where the line is anchored (brace.anchorLb).");
  if (decked) {
    const longest = Math.max(...gaps) / 12;
    if (i.lengthFt > DECKED_FT) list.sum("spacing", "Distance between braces", longest * 12, DECKED_FT * 12, "S240-15 B2.6(b), B4.5", "the most a flange that deck does not hold may go", "in");
    if (!i.deck) list.open("deck", "The deck that holds the compressed flange", "State the deck and its fasteners, and that they meet S240 B2.6(b) or B4.5 (deck). Otherwise use rule both_flanges.", "S240-15 B2.6(b), B4.5", null, "1");
    else if (edition === "2020") {
      // New in 2020. S240-15 sets no spacing.
      if (i.deck.memberSpacingIn === undefined) list.open("member_spacing", "Distance between members", "State it (deck.memberSpacingIn): S240-20 counts deck on members up to 24 in apart.", "S240-20 B2.6(b), B4.5", null, "in");
      else list.sum("member_spacing", "Distance between members", i.deck.memberSpacingIn, DECKED_MEMBERS_IN, "S240-20 B2.6(b), B4.5", "the farthest apart the deck counts as a brace", "in");
    }
  }
  const checks = underEdition(list.checks, edition);
  const complete = checks.every((c) => c.status === "ok" || c.status === "over");
  return { shape: s, checks, complete, passes: complete && checks.every((c) => c.status === "ok"), worst: list.worst, braces, forceLb: force, gatheredLb: run, stiffnessLbPerIn: stiffness };
}
