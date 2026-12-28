// SPDX-License-Identifier: Apache-2.0
/**
 * One hollow metal opening: a pressed-steel frame and its leaf, worked from one
 * set of inputs. This file is the sheet-metal maths. It draws nothing: the part,
 * the shop drawings and the cut list all read what it returns, so a change to
 * the wall or the hand reaches every one of them.
 *
 * Millimeters and degrees. Every folded number is canonical: hinges at -x, x = 0
 * at mid-opening, y = 0 at the pull face, z = 0 at the floor. Whoever draws it
 * multiplies x by `h` once, at the end.
 *
 * Exact, for the steel, radius and k-factor given: the width of the three members'
 * blanks, their bend lines and where the preps go. The mitered ends are exact on the
 * flats and within about a millimeter across each bend. Typical, to check with the
 * shop: every size below. Stand-ins: the anchors and floor clips.
 */
import { fineLengthText, type UnitSystem } from "@permitzip/bim-kernel";
import { z } from "zod";

export type HollowMetalHand = "LH" | "RH" | "LHR" | "RHR";
/** Which side of the leaf the key is on: the outside, which is the pull side only on a reverse hand. */
export const hollowMetalKeySide = (hand: HollowMetalHand): "pull" | "push" => (hand === "LHR" || hand === "RHR" ? "pull" : "push");
export type Pt = readonly [number, number];
export type Span = readonly [number, number];
/** Hinge jamb, strike jamb, head. */
export type MemberId = "HJ" | "SJ" | "HD";
/** Around the profile from the pull side: return, face, rabbet, stop, soffit, stop, rabbet, face, return. */
export type FaceId = "B1" | "F1" | "R1" | "S1" | "W" | "S2" | "R2" | "F2" | "B2";

export interface HollowMetalOpening {
  readonly schema: 1;
  readonly mark: string;
  readonly hand: HollowMetalHand;
  /** `lockBevel` is a slope: 1/16 takes 1 off for every 16 of thickness. */
  readonly leaf: { readonly widthMm: number; readonly heightMm: number; readonly thicknessMm: number; readonly undercutMm: number; readonly lockBevel: number };
  readonly gapMm: number;
  readonly wall: { readonly kind: "steel_stud" | "masonry" | "existing"; readonly thicknessMm: number };
  readonly jamb: { readonly by: "wall" } | { readonly by: "depth"; readonly depthMm: number } | { readonly by: "throat"; readonly throatMm: number };
  readonly steel: { readonly thicknessMm: number; readonly insideRadiusMm: number; readonly kFactor: number };
  /** Every width is measured on the face you see. `engageMm` is how far the wall runs into the frame. */
  readonly profile: { readonly returnMm: number; readonly faceMm: number; readonly rabbetMm: number; readonly stopMm: number; readonly rabbet2Mm: number; readonly wallGapMm: number; readonly engageMm: number };
  readonly hinges: { readonly centresMm: readonly number[]; readonly heightMm: number; readonly seatMm: number; readonly leafMm: number; readonly pinProudMm: number };
  readonly lock: { readonly leverMm: number; readonly backsetMm: number; readonly boltUpMm: number };
  readonly silencersMm: readonly number[];
  readonly closer: { readonly fromHingeMm: number; readonly fromPullFaceMm: number } | null;
}

/** Made up, and typical of the trade. Check every one with the shop. */
export const HOLLOW_METAL_DEFAULT: HollowMetalOpening = {
  schema: 1,
  mark: "HM-1",
  hand: "LHR",
  leaf: { widthMm: 915, heightMm: 2134, thicknessMm: 45, undercutMm: 10, lockBevel: 1 / 16 },
  gapMm: 3,
  wall: { kind: "steel_stud", thicknessMm: 124 },
  jamb: { by: "wall" },
  steel: { thicknessMm: 1.6, insideRadiusMm: 1.6, kFactor: 0.42 },
  profile: { returnMm: 13, faceMm: 50, rabbetMm: 47, stopMm: 16, rabbet2Mm: 38, wallGapMm: 2, engageMm: 15 },
  hinges: { centresMm: [250, 1075, 1900], heightMm: 114, seatMm: 42, leafMm: 3.2, pinProudMm: 8 },
  lock: { leverMm: 1000, backsetMm: 70, boltUpMm: 92 },
  silencersMm: [250, 1250, 1900],
  closer: { fromHingeMm: 301.5, fromPullFaceMm: 82 },
};

/** One hinge for each of these up the leaf, and never fewer than two. The common rule is one for every 30 in. */
const LEAF_PER_HINGE = 762;
const LEAST_SILENCERS_APART = 100;

/**
 * The same opening with a leaf of another size. Its lowest hinge stays where it was from the floor and its highest
 * from the leaf's top, with the rest evenly between, and a taller leaf gets more. A silencer goes level with the
 * highest hinge. The lock and the lower silencers stay where they were. Typical places, to check with the shop.
 */
export function hollowMetalForLeaf(opening: HollowMetalOpening, widthMm: number, heightMm: number): HollowMetalOpening {
  const { leaf, hinges, silencersMm } = opening, sized = { ...opening, leaf: { ...leaf, widthMm, heightMm } };
  // A height nobody can make is left for the checks to refuse.
  if (heightMm === leaf.heightMm || !(heightMm > 0 && heightMm <= LONGEST)) return sized;
  const up = (z: number) => Math.round((z + heightMm - leaf.heightMm) * 1e6) / 1e6;
  const low = Math.min(...hinges.centresMm), high = up(Math.max(...hinges.centresMm));
  const spaces = Math.max(2, Math.ceil(heightMm / LEAF_PER_HINGE)) - 1;
  const top = up(Math.max(...silencersMm));
  return {
    ...sized,
    hinges: { ...hinges, centresMm: Array.from({ length: spaces + 1 }, (_, i) => (i === spaces ? high : Math.round(low + ((high - low) * i) / spaces))) },
    silencersMm: silencersMm.length ? [...silencersMm.filter((z) => z < Math.max(...silencersMm) && z < top - LEAST_SILENCERS_APART), top] : [],
  };
}

const LONGEST = 10_000;
const between = (low: number, high: number) => z.number().min(low).max(high);
const upTo = (high: number) => z.number().positive().max(high);
const length = upTo(LONGEST);
const place = between(0, LONGEST);
/** Strict: an input this file can't honor is refused, never dropped. */
export const hollowMetalOpeningSchema: z.ZodType<HollowMetalOpening> = z.strictObject({
  schema: z.literal(1),
  mark: z.string().trim().min(1).max(40),
  hand: z.enum(["LH", "RH", "LHR", "RHR"]),
  leaf: z.strictObject({ widthMm: between(300, LONGEST), heightMm: between(300, LONGEST), thicknessMm: between(35, 65), undercutMm: place, lockBevel: between(0, 0.25) }),
  gapMm: length,
  wall: z.strictObject({ kind: z.enum(["steel_stud", "masonry", "existing"]), thicknessMm: length }),
  jamb: z.discriminatedUnion("by", [
    z.strictObject({ by: z.literal("wall") }),
    z.strictObject({ by: z.literal("depth"), depthMm: length }),
    z.strictObject({ by: z.literal("throat"), throatMm: length }),
  ]),
  steel: z.strictObject({ thicknessMm: upTo(6), insideRadiusMm: upTo(20), kFactor: upTo(0.5) }),
  profile: z.strictObject({ returnMm: length, faceMm: length, rabbetMm: length, stopMm: length, rabbet2Mm: length, wallGapMm: place, engageMm: place }),
  hinges: z.strictObject({ centresMm: z.array(length).min(1).max(8), heightMm: length, seatMm: length, leafMm: length, pinProudMm: length }),
  lock: z.strictObject({ leverMm: length, backsetMm: length, boltUpMm: length }),
  silencersMm: z.array(length).max(8),
  closer: z.strictObject({ fromHingeMm: length, fromPullFaceMm: length }).nullable(),
});

/** Each input as a person says it. */
const INPUT_WORDS: Readonly<Record<string, string>> = {
  mark: "mark", hand: "hand", gapMm: "gap round the leaf", silencersMm: "silencer's height",
  "leaf.widthMm": "leaf's width", "leaf.heightMm": "leaf's height", "leaf.thicknessMm": "leaf's thickness", "leaf.undercutMm": "undercut", "leaf.lockBevel": "lock edge's bevel",
  "wall.kind": "kind of wall", "wall.thicknessMm": "wall's thickness", "jamb.depthMm": "frame's depth", "jamb.throatMm": "throat",
  "steel.thicknessMm": "steel's thickness", "steel.insideRadiusMm": "bend's inside radius", "steel.kFactor": "k-factor",
  "profile.returnMm": "return", "profile.faceMm": "frame's face", "profile.rabbetMm": "rabbet", "profile.stopMm": "stop", "profile.rabbet2Mm": "push-side rabbet", "profile.wallGapMm": "gap beside the wall", "profile.engageMm": "run of the wall into the frame",
  "hinges.centresMm": "hinge's height", "hinges.heightMm": "hinge's length", "hinges.seatMm": "hinge seat's width", "hinges.leafMm": "hinge leaf's thickness", "hinges.pinProudMm": "hinge pin's distance out",
  "lock.leverMm": "lever's height", "lock.backsetMm": "backset", "lock.boltUpMm": "bolt's height over the lever",
  "closer.fromHingeMm": "closer's distance from the hinge side", "closer.fromPullFaceMm": "closer's distance from the pull face",
};
const either = (options: readonly unknown[]): string => (options.length < 2 ? options.join("") : `${options.slice(0, -1).join(", ")} or ${String(options.at(-1))}`);

/** What is wrong with one input, in words, and what it can be. */
function inputProblem(issue: z.core.$ZodIssue, input: unknown, say: (mm: number) => string): string {
  const names = issue.path.filter((key) => typeof key === "string"), which = issue.path.find((key) => typeof key === "number"), key = names.join(".");
  const given = issue.path.reduce<unknown>((at, step) => (typeof at === "object" && at !== null ? (at as Readonly<Record<PropertyKey, unknown>>)[step] : undefined), input);
  const name = INPUT_WORDS[key] ?? key, The = name ? `The ${name}${typeof which === "number" ? `, number ${which + 1},` : ""}` : "The opening";
  const size = (n: unknown): string => (typeof n !== "number" && typeof n !== "bigint" ? String(n) : key.endsWith("Mm") ? say(Number(n)) : String(n));
  switch (issue.code) {
    case "unrecognized_keys": return `${The} has no input called ${issue.keys.map((one) => `"${one}"`).join(" or ")}. Take it out.`;
    case "invalid_value": return given === undefined ? `${The} is missing. Use ${either(issue.values)}.` : `${The} is ${JSON.stringify(given)}. Use ${either(issue.values)}.`;
    case "invalid_type": return given === undefined ? `${The} is missing.` : issue.expected === "number" ? `${The} has to be a number.` : `${The} can't be read: it has to be ${issue.expected === "string" ? "text" : `an ${issue.expected}`}.`;
    case "too_small":
      if (issue.origin === "string") return `${The} is empty. Give one, such as HM-1.`;
      if (issue.origin === "array") return `There has to be at least ${String(issue.minimum)} ${name.replace(/'s height$/, "")}.`;
      return issue.inclusive ? `${The} is ${size(given)}, and it can't be less than ${size(issue.minimum)}. Make it bigger.` : `${The} is ${size(given)}. Make it more than zero.`;
    case "too_big":
      if (issue.origin === "string") return `${The} is longer than ${String(issue.maximum)} letters. Make it shorter.`;
      if (issue.origin === "array") return `There are more than ${String(issue.maximum)} ${name.replace(/'s height$/, "")}s. Use fewer.`;
      return `${The} is ${size(given)}, and it can't be more than ${size(issue.maximum)}. Make it smaller.`;
    default: return `${The} can't be read.`;
  }
}

export interface HollowMetalSize {
  readonly depth: number;
  readonly throat: number;
  readonly soffit: number;
  /** J: mid-opening to the rabbet face of a jamb. */
  readonly halfRabbet: number;
  /** H: floor to the rabbet face of the head. */
  readonly rabbetHeight: number;
  readonly rabbetWidth: number;
  readonly frameWidth: number;
  readonly frameHeight: number;
  /** The hole in the wall. */
  readonly holeWidth: number;
  readonly holeHeight: number;
  /** The middle of the wall, back from the pull face. */
  readonly wallY: number;
}
export interface ProfileFace {
  readonly id: FaceId;
  readonly visible: number;
  /** The straight part, measured on the visible face from the edge nearer B1. */
  readonly p: Span;
  /** The same part on the flat. */
  readonly u: Span;
}
export interface ProfileBend {
  readonly id: number;
  readonly kind: "convex" | "concave";
  readonly u: Span;
  readonly centreU: number;
  /** Which way the steel goes with the visible side up. */
  readonly fold: "down" | "up";
}
export interface HollowMetalProfile {
  /** (q, y), closed, 116 points: the visible side from B1 to B2, then the hidden side back. Bends in six facets. */
  readonly outline: readonly Pt[];
  readonly faces: readonly ProfileFace[];
  readonly bends: readonly ProfileBend[];
  readonly bendAllowance: number;
  readonly blankWidth: number;
}

/** A shape to take out of a folded member or the leaf. Canonical. */
export type FoldedCut =
  | { readonly kind: "box"; readonly x: Span; readonly y: Span; readonly z: Span }
  | { readonly kind: "drill"; readonly x: number; readonly z: number; readonly r: number; readonly y: Span };
export type FlatHole =
  | { readonly kind: "rect"; readonly u: Span; readonly s: Span; readonly drawn: readonly Pt[] }
  | { readonly kind: "circle"; readonly u: number; readonly s: number; readonly r: number; readonly drawn: Pt };
export interface HollowMetalPrep {
  /** "HJ-hinge-1" lowest first, "SJ-strike", "SJ-silencer-1", "LEAF-hinge-1", "LEAF-lock-edge", "LEAF-lever", "LEAF-cylinder". */
  readonly id: string;
  readonly on: MemberId | "LEAF";
  readonly what: string;
  readonly face: FaceId | "edge" | "skin";
  readonly centreFromFloor: number;
  /** Frame: down from the head rabbet. Leaf: down from the leaf's top. */
  readonly centreFromTop: number;
  readonly fromPullFace: Span;
  readonly height: number;
  readonly cut: FoldedCut;
  /** Null on the leaf: its own blanks are a later slice. */
  readonly hole: FlatHole | null;
  /** The prep this one must meet at the same height and depth. */
  readonly mate: string | null;
}
export interface HollowMetalMember {
  readonly id: MemberId;
  /** "HM-1-HJ". */
  readonly mark: string;
  /** "Hinge jamb". */
  readonly name: string;
  readonly length: number;
  /** The whole rectangle, before cuts. */
  readonly massKg: number;
  /** Drawn, closed, mitered ends, no holes. */
  readonly blank: readonly Pt[];
  /** Drawn. */
  readonly bendLines: readonly { readonly bend: number; readonly from: Pt; readonly to: Pt }[];
  readonly preps: readonly HollowMetalPrep[];
}
/** A plate, clip or strike. `outline` and `holes` are in the two axes other than `axis`, in the order x, y, z. */
export interface HollowMetalFitting {
  readonly id: string;
  readonly on: MemberId;
  /** Its row of the cut list. Null: hardware, so nobody cuts it. */
  readonly piece: string | null;
  readonly kind: "hinge_plate" | "shim" | "strike_plate" | "closer_plate" | "stud_clip" | "floor_clip" | "strike";
  readonly axis: "x" | "y" | "z";
  readonly from: number;
  readonly to: number;
  readonly outline: readonly Pt[];
  readonly holes: readonly (readonly Pt[])[];
}
/** One row of the cut list. Sizes and mass are for each. */
export interface HollowMetalPiece {
  readonly mark: string;
  readonly name: string;
  readonly qty: number;
  readonly steelMm: number;
  readonly widthMm: number;
  readonly lengthMm: number;
  readonly massKg: number;
  /** Null: a plain rectangle, folded at `bends` if it has any. */
  readonly member: MemberId | null;
  /** Drawn. A member has its own `bendLines`. */
  readonly bends: readonly { readonly from: Pt; readonly to: Pt }[];
  /** Drawn. Plain rectangles only. */
  readonly holes: readonly (readonly Pt[])[];
}
export interface HollowMetalMechanism {
  /** Canonical. */
  readonly pin: { readonly x: number; readonly y: number };
  /** Joint value = turnSign * open_deg. It is -h. */
  readonly turnSign: 1 | -1;
  /** Canonical (x, y), bevel included. */
  readonly leafPlan: readonly Pt[];
  readonly swingRadius: number;
  readonly leastGap: number;
  readonly clearAt90: number;
  readonly latchEngaged: number;
  readonly latchDraw: number;
  readonly firstTouchDeg: number;
}
export interface HollowMetalDetail {
  readonly opening: HollowMetalOpening;
  /** +1 with the hinges on the left from the pull side (LHR, RH), -1 on the right (LH, RHR). */
  readonly h: 1 | -1;
  readonly size: HollowMetalSize;
  readonly profile: HollowMetalProfile;
  readonly members: Readonly<Record<MemberId, HollowMetalMember>>;
  readonly leafPreps: readonly HollowMetalPrep[];
  readonly fittings: readonly HollowMetalFitting[];
  /** The cut list. */
  readonly pieces: readonly HollowMetalPiece[];
  readonly mechanism: HollowMetalMechanism;
  /** Cautions, in words. */
  readonly notes: readonly string[];
}
export type HollowMetalResult = { readonly ok: true; readonly detail: HollowMetalDetail } | { readonly ok: false; readonly problems: readonly string[] };

/** The latch, canonical, with the door closed. The bolt is not drawn. It follows the leaf's thickness. */
export interface HollowMetalLatch {
  /** Out past the lock edge at rest. */
  readonly out: number;
  readonly y: Span;
  /** The slope starts here and runs toward the push side: `slope` of x for each 1 of y. */
  readonly slopeFromY: number;
  readonly slope: number;
  readonly z: Span;
}

// ---------------------------------------------------------------- typical sizes that are not inputs yet
const STEEL_KG_PER_MM3 = 7850e-9;
const FACETS = 6;
const LATCH = { out: 10, wide: 15, high: 22, up: 18, slope: 0.75, slopeIn: 3 } as const;
/** `below` is down from the lever's center, `above` is up from the bolt's. */
const LOCK_EDGE = { wide: 32.2, below: 40.1, above: 54.1, deep: 5, over: 1 } as const;
const STRIKE = { wide: 42, below: 55, above: 68, lip: 12, lipHigh: 56, holeY: [-8.5, 9.5], latchHole: 26, boltHole: 30, web: 10 } as const;
const LEVER_R = 9;
const CYLINDER_R = 13.2;
const SILENCER_R = 3;
const KNUCKLE_R = 6.5;
const HINGE_PLATE = { steel: 4.8, long: 230 } as const;
const STRIKE_PLATE = { steel: 2.7, below: 90, above: 103, y: [-17.5, 20.5] } as const;
/** Across a hinge plate, from the pull face. */
const HINGE_PLATE_Y: Span = [5, 43];
const CLOSER_PLATE = { steel: 2.7, wide: 56, long: 300 } as const;
/** Between a clip and the end of the bend it sits beside. */
const CLIP_CLEAR = 0.2;
const ANCHOR = { steel: 1.5, high: 40, perJamb: 4, clear: 25 } as const;
/** Across the jamb's hollow from the back of the soffit. It is cut to a multiple of `step`. */
const FLOOR_CLIP = { steel: 2.7, wide: 40, long: 100, step: 5 } as const;

const FACE_IDS: readonly FaceId[] = ["B1", "F1", "R1", "S1", "W", "S2", "R2", "F2", "B2"];
/** Bends 3 and 6, where the rabbet meets the stop, fold the other way. */
const CONCAVE = [false, false, true, false, false, true, false, false] as const;
const MEMBER_NAME: Readonly<Record<MemberId, string>> = { HJ: "Hinge jamb", SJ: "Strike jamb", HD: "Head" };
const ANCHOR_NAME: Readonly<Record<HollowMetalOpening["wall"]["kind"], string>> = { steel_stud: "Stud clip", masonry: "Masonry anchor", existing: "Existing-wall anchor" };
const EPS = 1e-9;

// ---------------------------------------------------------------- small helpers
const list = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${at(items, items.length - 1)}`);
const at = <T>(items: readonly T[], i: number): T => {
  const item = items[i];
  if (item === undefined) throw new Error(`hollow metal: nothing at ${i}`);
  return item;
};
const middle = ([a, b]: Span): number => (a + b) / 2;
const wide = ([a, b]: Span): number => b - a;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const signedArea = (loop: readonly Pt[]): number => loop.reduce((sum, [x, y], i) => { const [a, b] = at(loop, (i + 1) % loop.length); return sum + x * b - a * y; }, 0) / 2;
const counterclockwise = (loop: readonly Pt[]): readonly Pt[] => (signedArea(loop) < 0 ? [...loop].reverse() : loop);
const box = ([a0, a1]: Span, [b0, b1]: Span): readonly Pt[] => [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];

/** What a 90 degree bend takes of the flat. */
const allowance = (steel: number, radius: number, k: number): number => (Math.PI / 2) * (radius + k * steel);
/** A quarter turn about a center, from one unit direction to the next. */
const quarter = ([q, y]: Pt, radius: number, from: Pt, to: Pt): readonly Pt[] => Array.from({ length: FACETS + 1 }, (_, i): Pt => {
  const [c, s] = [Math.cos((Math.PI * i) / 2 / FACETS), Math.sin((Math.PI * i) / 2 / FACETS)];
  return [q + radius * (c * from[0] + s * to[0]), y + radius * (c * from[1] + s * to[1])];
});

// ---------------------------------------------------------------- the folded profile and its blank
interface Fold extends HollowMetalProfile {
  /** Flat u of a place `p` along a face. True only on the straight. */
  readonly uAt: (id: FaceId, p: number) => number;
  readonly face: (id: FaceId) => ProfileFace;
  /** (u, q) at both ends of every straight. The miter follows q. */
  readonly miter: readonly Pt[];
}

function foldProfile(o: HollowMetalOpening, depth: number, soffit: number): Fold {
  const { thicknessMm: t, insideRadiusMm: r, kFactor: k } = o.steel;
  const P = o.profile;
  const visible = [P.returnMm, P.faceMm, P.rabbetMm, P.stopMm, soffit, P.stopMm, P.rabbet2Mm, P.faceMm, P.returnMm];
  const bendAllowance = allowance(t, r, k);
  // Visible corner to the start of the bend. On a concave bend the visible side is the inside.
  const setback = (bend: number): number => (bend < 0 || bend > 7 ? 0 : CONCAVE[bend] ? r : r + t);
  let u = 0;
  const faces = visible.map((size, i): ProfileFace => {
    const p: Span = [setback(i - 1), size - setback(i)];
    const from = u;
    u += wide(p);
    const to = u;
    if (i < 8) u += bendAllowance;
    return { id: at(FACE_IDS, i), visible: size, p, u: [from, to] };
  });
  const bends = CONCAVE.map((concave, i): ProfileBend => {
    const span: Span = [at(faces, i).u[1], at(faces, i + 1).u[0]];
    return { id: i + 1, kind: concave ? "concave" : "convex", u: span, centreU: middle(span), fold: concave ? "up" : "down" };
  });

  const F = P.faceMm;
  const S = P.stopMm;
  const corners: readonly Pt[] = [
    [F, P.returnMm], [F, 0], [0, 0], [0, P.rabbetMm], [-S, P.rabbetMm],
    [-S, depth - P.rabbet2Mm], [0, depth - P.rabbet2Mm], [0, depth], [F, depth], [F, depth - P.returnMm],
  ];
  const heading = (i: number): Pt => {
    const [a, b] = [at(corners, i), at(corners, i + 1)];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
  };
  /** The profile `into` the steel from the visible side: 0 is what you see, t is the hidden side. */
  const side = (into: number): Pt[] => corners.flatMap((corner, i): Pt[] => {
    if (i === 0 || i === 9) {
      const d = heading(i === 0 ? 0 : 8);
      return [[corner[0] + d[1] * into, corner[1] - d[0] * into]];
    }
    const concave = at(CONCAVE, i - 1);
    const before = heading(i - 1);
    const after = heading(i);
    const back = concave ? r : r + t;
    // Toward the bend's center: into the steel on a convex bend, out of it on a concave one.
    const toCenter = concave ? -1 : 1;
    const a: Pt = [before[1] * toCenter, -before[0] * toCenter];
    const b: Pt = [after[1] * toCenter, -after[0] * toCenter];
    const center: Pt = [corner[0] - before[0] * back + a[0] * back, corner[1] - before[1] * back + a[1] * back];
    const radius = concave ? r + into : r + t - into;
    return Array.from({ length: FACETS + 1 }, (_, j): Pt => {
      const angle = ((Math.PI / 2) * j) / FACETS;
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      return [center[0] - radius * (c * a[0] + s * b[0]), center[1] - radius * (c * a[1] + s * b[1])];
    });
  });

  const qOf: Readonly<Record<FaceId, (p: number) => number>> = {
    B1: () => F, F1: (p) => F - p, R1: () => 0, S1: (p) => -p, W: () => -S, S2: (p) => p - S, R2: () => 0, F2: (p) => p, B2: () => F,
  };
  const face = (id: FaceId): ProfileFace => at(faces, FACE_IDS.indexOf(id));
  return {
    outline: [...side(0), ...side(t).reverse()],
    faces, bends, bendAllowance, blankWidth: u, face,
    uAt: (id, p) => face(id).u[0] + p - face(id).p[0],
    miter: faces.flatMap((f): Pt[] => [[f.u[0], qOf[f.id](f.p[0])], [f.u[1], qOf[f.id](f.p[1])]]),
  };
}

// ---------------------------------------------------------------- the worked opening
export function hollowMetalLatch(o: HollowMetalOpening): HollowMetalLatch {
  const mid = o.leaf.thicknessMm / 2;
  const z = o.lock.leverMm + LATCH.up;
  return { out: LATCH.out, y: [mid - LATCH.wide / 2, mid + LATCH.wide / 2], slopeFromY: mid - LATCH.wide / 2 + LATCH.slopeIn, slope: LATCH.slope, z: [z - LATCH.high / 2, z + LATCH.high / 2] };
}

/** Closest the lock edge comes to the strike jamb as the leaf turns. Below zero it hits. */
function leastGapAt(o: HollowMetalOpening, gap: number): number {
  const edge = gap / 2 + o.leaf.widthMm;
  const T = o.leaf.thicknessMm;
  return Math.min(gap, edge + gap - Math.sqrt((edge - o.leaf.lockBevel * T) ** 2 + T * T + 2 * o.hinges.pinProudMm * T));
}

function mechanismOf(o: HollowMetalOpening, h: 1 | -1): HollowMetalMechanism {
  const { widthMm: W, thicknessMm: T, lockBevel } = o.leaf;
  const pinProud = o.hinges.pinProudMm;
  const edge = o.gapMm / 2 + W; // pin to lock edge
  const strike = edge + o.gapMm; // pin to strike rabbet
  const latch = hollowMetalLatch(o);
  const slopeY = pinProud + latch.slopeFromY;
  const lipY = pinProud - STRIKE.lip;
  const reach = (edge + latch.out + latch.slope * slopeY) / Math.hypot(strike, lipY);
  const touch = Math.atan(latch.slope) - Math.acos(Math.min(1, reach / Math.hypot(1, latch.slope))) - Math.atan2(lipY, strike);
  return {
    pin: { x: -(W / 2 + o.gapMm / 2), y: -pinProud },
    turnSign: h === 1 ? -1 : 1,
    leafPlan: [[-W / 2, 0], [W / 2, 0], [W / 2 - lockBevel * T, T], [-W / 2, T]],
    swingRadius: Math.hypot(edge, pinProud),
    leastGap: leastGapAt(o, o.gapMm),
    clearAt90: strike - o.profile.stopMm - (pinProud + T),
    latchEngaged: latch.out - o.gapMm,
    latchDraw: edge + latch.out - Math.sqrt(strike * strike - slopeY * slopeY),
    firstTouchDeg: (touch * 180) / Math.PI,
  };
}

/** Anchor centers up a jamb: evenly spaced, then moved to the nearest clear spot. Null where none is left. */
function anchorCentres(height: number, plates: readonly Span[]): readonly (number | null)[] {
  const half = ANCHOR.high / 2;
  const away = half + ANCHOR.clear;
  const kept: Span[] = plates.map(([a, b]): Span => [a - away, b + away]);
  const clear = (z: number): boolean => z >= away && z <= height - half && kept.every(([a, b]) => z <= a + EPS || z >= b - EPS);
  return Array.from({ length: ANCHOR.perJamb }, (_, i) => {
    const target = (height * (i + 0.5)) / ANCHOR.perJamb;
    const spots = [Math.round(target), ...kept.flatMap(([a, b]) => [Math.floor(a + EPS), Math.ceil(b - EPS)])].filter(clear);
    if (!spots.length) return null;
    const best = spots.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
    kept.push([best - half - away, best + half + away]);
    return best;
  });
}

/**
 * Work the whole opening out from its inputs. Bad inputs come back as `problems`, every one of them, in
 * words that say what to change. It never throws on data. `units` is what those words are written in; the sizes
 * it returns are millimeters either way.
 */
export function hollowMetalDetail(input: unknown, units: UnitSystem = "metric"): HollowMetalResult {
  const say = (mm: number): string => fineLengthText(mm, units);
  /** Rounded up, to a tenth of a millimeter or a thousandth of an inch: what to add so that a problem is gone. */
  const step = units === "metric" ? 0.1 : 0.0254;
  const sayAtLeast = (mm: number): string => say(Math.ceil(mm / step - 1e-6) * step);
  const parsed = hollowMetalOpeningSchema.safeParse(input);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((issue) => inputProblem(issue, input, say)) };
  const o = parsed.data;
  const problems: string[] = [];
  const notes: string[] = [];
  const { thicknessMm: t, insideRadiusMm: r } = o.steel;
  const P = o.profile;
  const { widthMm: W, heightMm: leafHigh, thicknessMm: T, undercutMm } = o.leaf;
  const h = o.hand === "LHR" || o.hand === "RH" ? 1 : -1;

  // ---- sizes
  const throatNeeded = o.wall.thicknessMm + 2 * P.wallGapMm;
  const depth = o.jamb.by === "depth" ? o.jamb.depthMm : (o.jamb.by === "throat" ? o.jamb.throatMm : throatNeeded) + 2 * P.returnMm;
  const throat = depth - 2 * P.returnMm;
  const soffit = depth - P.rabbetMm - P.rabbet2Mm;
  const J = W / 2 + o.gapMm;
  const H = undercutMm + leafHigh + o.gapMm;
  const F = P.faceMm;
  const size: HollowMetalSize = {
    depth, throat, soffit, halfRabbet: J, rabbetHeight: H, rabbetWidth: 2 * J, frameWidth: 2 * (J + F), frameHeight: H + F,
    holeWidth: 2 * (J + F - P.engageMm), holeHeight: H + F - P.engageMm, wallY: depth / 2,
  };
  const short = throatNeeded - throat;
  if (throat <= EPS) problems.push(`The frame is ${say(depth)} deep, and its two returns take ${say(2 * P.returnMm)}, so there is no throat. Make it at least ${sayAtLeast(throatNeeded + 2 * P.returnMm)} deep.`);
  else if (short > EPS) problems.push(`The throat is ${say(throat)}, and a ${say(o.wall.thicknessMm)} wall needs ${say(throatNeeded)} (${say(P.wallGapMm)} clear each side). Make the frame ${sayAtLeast(short)} deeper or the wall ${sayAtLeast(short)} thinner.`);

  // ---- profile and blank
  const fold = foldProfile(o, depth, soffit);
  const { blankWidth, uAt, face, miter, bends } = fold;
  const flatOf = (id: FaceId): number => wide(face(id).p);
  for (const f of fold.faces) if (wide(f.p) <= EPS) problems.push(`Face ${f.id} has no flat steel left between its bends. Make it wider, or use thinner steel or a tighter bend.`);
  if (flatOf("B1") > EPS && flatOf("B1") < 4 * t) notes.push("The return is short for some press brakes. Check it with the shop.");
  if (T > P.rabbetMm) problems.push(`The leaf is ${say(T)} thick, and the rabbet is ${say(P.rabbetMm)} deep. Make the rabbet at least ${sayAtLeast(T - P.rabbetMm)} deeper.`);

  // Drawn: visible side up, X along the piece, Y across the blank.
  const flips = (id: MemberId): boolean => (id === "SJ") !== (h === 1);
  const drawnOn = (id: MemberId) => (u: number, s: number): Pt => [s, flips(id) ? blankWidth - u : u];

  // ---- preps, each one read by the solid, the flat and the tables
  const throughFrame = r + t; // a seat goes to where the face's straight begins
  const boltZ = o.lock.leverMm + o.lock.boltUpMm;
  const lockZ = (item: { readonly below: number; readonly above: number }): Span => [o.lock.leverMm - item.below, boltZ + item.above];
  const strikeWide = Math.min(STRIKE.wide, T - 3);
  const strikeZ = lockZ(STRIKE);
  const hingeZ = [...o.hinges.centresMm].sort((a, b) => a - b);
  const silencerZ = [...o.silencersMm].sort((a, b) => a - b);
  const leafTop = undercutMm + leafHigh;

  const seat = (id: string, on: "HJ" | "SJ", what: string, across: number, z: Span, mate: string | null): HollowMetalPrep => {
    const x: Span = on === "HJ" ? [-J - throughFrame, -J + 0.1] : [J - 0.1, J + throughFrame];
    const u: Span = [face("F1").u[1], uAt("R1", across)];
    const draw = drawnOn(on);
    return {
      id, on, what, face: "R1", centreFromFloor: middle(z), centreFromTop: H - middle(z), fromPullFace: [0, across], height: wide(z),
      cut: { kind: "box", x, y: [-0.1, across], z },
      hole: { kind: "rect", u, s: z, drawn: counterclockwise(box(u, z).map(([a, b]) => draw(a, b))) }, mate,
    };
  };
  const about = (center: number, high: number): Span => [center - high / 2, center + high / 2];
  const hingeJambPreps = hingeZ.map((z, i) => seat(`HJ-hinge-${i + 1}`, "HJ", "Hinge seat", o.hinges.seatMm, about(z, o.hinges.heightMm), `LEAF-hinge-${i + 1}`));
  const silencerP = middle(face("S1").p);
  const silencerU = uAt("S1", silencerP);
  const strikeJambPreps: readonly HollowMetalPrep[] = [
    seat("SJ-strike", "SJ", "Strike seat", strikeWide, strikeZ, null),
    ...silencerZ.map((z, i): HollowMetalPrep => ({
      id: `SJ-silencer-${i + 1}`, on: "SJ", what: "Silencer hole", face: "S1", centreFromFloor: z, centreFromTop: H - z,
      fromPullFace: [P.rabbetMm, P.rabbetMm], height: 2 * SILENCER_R,
      cut: { kind: "drill", x: J - silencerP, z, r: SILENCER_R, y: [P.rabbetMm - 1, P.rabbetMm + t + 1.4] },
      hole: { kind: "circle", u: silencerU, s: z, r: SILENCER_R, drawn: drawnOn("SJ")(silencerU, z) }, mate: null,
    })),
  ];
  const onLeaf = (id: string, what: string, where: "edge" | "skin", z: number, high: number, fromPullFace: Span, cut: FoldedCut, mate: string | null = null): HollowMetalPrep =>
    ({ id, on: "LEAF", what, face: where, centreFromFloor: z, centreFromTop: leafTop - z, fromPullFace, height: high, cut, hole: null, mate });
  const lockEdgeZ = lockZ(LOCK_EDGE);
  const lockEdgeY = about(T / 2, LOCK_EDGE.wide);
  const leverX = W / 2 - o.lock.backsetMm;
  const drill = (z: number, radius: number): FoldedCut => ({ kind: "drill", x: leverX, z, r: radius, y: [-1, T + 1] });
  const leafPreps: readonly HollowMetalPrep[] = [
    ...hingeZ.map((z, i) => onLeaf(`LEAF-hinge-${i + 1}`, "Hinge seat", "edge", z, o.hinges.heightMm, [0, o.hinges.seatMm],
      { kind: "box", x: [-W / 2 - 0.1, -W / 2 + o.hinges.leafMm], y: [-0.1, o.hinges.seatMm], z: about(z, o.hinges.heightMm) }, `HJ-hinge-${i + 1}`)),
    onLeaf("LEAF-lock-edge", "Lock edge", "edge", middle(lockEdgeZ), wide(lockEdgeZ), lockEdgeY, { kind: "box", x: [W / 2 - LOCK_EDGE.deep, W / 2 + LOCK_EDGE.over], y: lockEdgeY, z: lockEdgeZ }),
    onLeaf("LEAF-lever", "Lever hole", "skin", o.lock.leverMm, 2 * LEVER_R, [0, T], drill(o.lock.leverMm, LEVER_R)),
    onLeaf("LEAF-cylinder", "Cylinder hole", "skin", boltZ, 2 * CYLINDER_R, [0, T], drill(boltZ, CYLINDER_R)),
  ];

  // ---- everything welded in, and the strike
  const jambX = (on: MemberId, q: Span): Span => (on === "HJ" ? [-J - q[1], -J - q[0]] : [J + q[0], J + q[1]]);
  const onFace = face("R1").p; // the plates lie on the rabbet's flat, never in its bends
  const clampY = ([a, b]: Span): Span => [Math.max(a, onFace[0]), Math.min(b, onFace[1])];
  const hingePlateLong = Math.max(HINGE_PLATE.long, o.hinges.heightMm + 80);
  const hingePlateY = clampY(HINGE_PLATE_Y);
  const strikePlateY = clampY([T / 2 + STRIKE_PLATE.y[0], T / 2 + STRIKE_PLATE.y[1]]);
  const strikePlateZ = lockZ(STRIKE_PLATE);
  const strikeHoleY: Span = [T / 2 + STRIKE.holeY[0], T / 2 + STRIKE.holeY[1]];
  const latchZ = o.lock.leverMm + LATCH.up;
  const strikeHoleZ: readonly Span[] = [about(latchZ, STRIKE.latchHole), about(boltZ, STRIKE.boltHole)];
  const strikeHoles = strikeHoleZ.map((z) => box(strikeHoleY, z));
  const lipZ = about(latchZ, STRIKE.lipHigh);

  const closerWanted = o.closer?.fromPullFaceMm ?? 0;
  const soffitY: Span = [P.rabbetMm + face("W").p[0], P.rabbetMm + face("W").p[1]];
  const closerY = Math.min(Math.max(closerWanted, soffitY[0] + CLOSER_PLATE.wide / 2), soffitY[1] - CLOSER_PLATE.wide / 2);
  const closerX = -J + (o.closer?.fromHingeMm ?? 0);

  // A clip is folded from strip. Its back lies on the back of both rabbets, where it is welded, and it stops just short of the bends beside them.
  const bent = ANCHOR.steel, clipOut = r + bent, clipY = throughFrame + CLIP_CLEAR;
  const legEnd = F - Math.max(P.engageMm + 1, throughFrame); // one short of the wall, and out of the next bend
  const leg = legEnd - t, web = depth - 2 * clipY;
  const clipLow: Pt = [t + clipOut, clipY + clipOut], clipHigh: Pt = [t + clipOut, depth - clipY - clipOut];
  const clipShape: readonly Pt[] = [
    [legEnd, clipY], ...quarter(clipLow, clipOut, [0, -1], [-1, 0]), ...quarter(clipHigh, clipOut, [-1, 0], [0, 1]), [legEnd, depth - clipY],
    [legEnd, depth - clipY - bent], ...quarter(clipHigh, r, [0, 1], [-1, 0]), ...quarter(clipLow, r, [-1, 0], [0, -1]), [legEnd, clipY + bent],
  ];
  const clipBend = allowance(bent, r, o.steel.kFactor);
  const clipLong = 2 * (leg - clipOut) + web - 2 * clipOut + 2 * clipBend;
  // Clear of the bends at both ends of the soffit, or it would cut into the rabbets.
  const floorQ: Span = [t - P.stopMm, Math.min(t - P.stopMm + FLOOR_CLIP.wide, legEnd)];
  const floorLong = Math.min(FLOOR_CLIP.long, FLOOR_CLIP.step * Math.floor((soffit - 2 * t - 2 * r) / FLOOR_CLIP.step + EPS));
  const onJamb = (on: MemberId, shape: readonly Pt[]): readonly Pt[] => counterclockwise(shape.map(([q, y]): Pt => [on === "HJ" ? -J - q : J + q, y]));
  const plates: Readonly<Record<"HJ" | "SJ", readonly Span[]>> = { HJ: hingeZ.map((z) => about(z, hingePlateLong)), SJ: [strikePlateZ] };
  const anchors = { HJ: anchorCentres(H, plates.HJ), SJ: anchorCentres(H, plates.SJ) };
  const markOf = (tail: string): string => `${o.mark}-${tail}`;
  const jambClips = (on: "HJ" | "SJ"): HollowMetalFitting[] => [
    ...anchors[on].flatMap((z, i): HollowMetalFitting[] => (z === null ? [] : [{ id: `${on}-anchor-${i + 1}`, on, piece: markOf("A1"), kind: "stud_clip", axis: "z", from: z - ANCHOR.high / 2, to: z + ANCHOR.high / 2, outline: onJamb(on, clipShape), holes: [] }])),
    { id: `${on}-floor-clip`, on, piece: markOf("A2"), kind: "floor_clip", axis: "z", from: 0, to: FLOOR_CLIP.steel, outline: onJamb(on, box(floorQ, about(P.rabbetMm + soffit / 2, floorLong))), holes: [] },
  ];
  const [plateFrom, plateTo] = jambX("HJ", [throughFrame, throughFrame + HINGE_PLATE.steel]);
  // A plate stands off the rabbet's back by the bend's radius, so that hardware as thick as the seat is deep ends flush. A shim above and below the seat fills that.
  const shims = (on: "HJ" | "SJ", tail: string, name: string, y: Span, plate: Span, seatZ: Span): readonly HollowMetalFitting[] => {
    const [from, to] = jambX(on, [t, throughFrame]);
    return ([[plate[0], seatZ[0]], [seatZ[1], plate[1]]] as const).map((z, i): HollowMetalFitting => ({ id: `${name}-${i + 1}`, on, piece: markOf(tail), kind: "shim", axis: "x", from, to, outline: box(y, z), holes: [] }));
  };
  const hingeShimLong = (hingePlateLong - o.hinges.heightMm) / 2, strikeShimLong = strikeZ[0] - strikePlateZ[0];
  const headBack = H - P.stopMm + t; // the hidden side of the head's soffit
  const fittings: readonly HollowMetalFitting[] = [
    ...plates.HJ.map((z, i): HollowMetalFitting => ({ id: `HJ-hinge-plate-${i + 1}`, on: "HJ", piece: markOf("P1"), kind: "hinge_plate", axis: "x", from: plateFrom, to: plateTo, outline: box(hingePlateY, z), holes: [] })),
    ...hingeZ.flatMap((z, i) => shims("HJ", "S1", `HJ-hinge-shim-${i + 1}`, hingePlateY, about(z, hingePlateLong), about(z, o.hinges.heightMm))),
    ...jambClips("HJ"),
    ...shims("SJ", "S2", "SJ-strike-shim", strikePlateY, strikePlateZ, strikeZ),
    { id: "SJ-strike-plate", on: "SJ", piece: markOf("P2"), kind: "strike_plate", axis: "x", from: J + throughFrame, to: J + throughFrame + STRIKE_PLATE.steel, outline: box(strikePlateY, strikePlateZ), holes: strikeHoles },
    {
      id: "SJ-strike", on: "SJ", piece: null, kind: "strike", axis: "x", from: J, to: J + throughFrame, holes: strikeHoles,
      outline: [[0, strikeZ[0]], [strikeWide, strikeZ[0]], [strikeWide, strikeZ[1]], [0, strikeZ[1]], [0, lipZ[1]], [-STRIKE.lip, lipZ[1]], [-STRIKE.lip, lipZ[0]], [0, lipZ[0]]],
    },
    ...jambClips("SJ"),
    ...(o.closer ? [{ id: "HD-closer-plate", on: "HD", piece: markOf("P3"), kind: "closer_plate", axis: "z", from: headBack, to: headBack + CLOSER_PLATE.steel, outline: box(about(closerX, CLOSER_PLATE.long), about(closerY, CLOSER_PLATE.wide)), holes: [] } satisfies HollowMetalFitting] : []),
  ];

  // ---- the three members
  const kilos = (steel: number, width: number, long: number): number => steel * width * long * STEEL_KG_PER_MM3;
  const member = (id: MemberId, preps: readonly HollowMetalPrep[]): HollowMetalMember => {
    const long = id === "HD" ? size.frameWidth : size.frameHeight;
    const draw = drawnOn(id);
    // One 45 degree plane: a jamb stops at z = H + q, the head at x = J + q. A jamb's foot is square.
    const start = (q: number): number => (id === "HD" ? F - q : 0);
    const end = (q: number): number => long - F + q;
    const near = id === "HD" ? miter.map(([u, q]) => draw(u, start(q))) : [draw(0, 0), draw(blankWidth, 0)];
    const far = miter.map(([u, q]) => draw(u, end(q)));
    return {
      id, mark: `${o.mark}-${id}`, name: MEMBER_NAME[id], length: long, massKg: kilos(t, blankWidth, long), preps,
      blank: counterclockwise([...near, ...far.reverse()]),
      bendLines: bends.map((bend, i) => {
        const q = lerp(at(miter, 2 * i + 1)[1], at(miter, 2 * i + 2)[1], 0.5);
        return { bend: bend.id, from: draw(bend.centreU, start(q)), to: draw(bend.centreU, end(q)) };
      }),
    };
  };
  const members = { HJ: member("HJ", hingeJambPreps), SJ: member("SJ", strikeJambPreps), HD: member("HD", []) };

  // ---- the cut list
  const piece = (tail: string, name: string, qty: number, steelMm: number, widthMm: number, lengthMm: number, holes: readonly (readonly Pt[])[] = [], bendsAt: readonly number[] = []): HollowMetalPiece =>
    ({ mark: markOf(tail), name, qty, steelMm, widthMm, lengthMm, massKg: kilos(steelMm, widthMm, lengthMm), member: null, holes, bends: bendsAt.map((x) => ({ from: [x, 0], to: [x, widthMm] })) });
  const strikePlateHoles = strikeHoleZ.map((z): readonly Pt[] => {
    const y: Span = flips("SJ") ? [strikePlateY[1] - strikeHoleY[1], strikePlateY[1] - strikeHoleY[0]] : [strikeHoleY[0] - strikePlateY[0], strikeHoleY[1] - strikePlateY[0]];
    return box([z[0] - strikePlateZ[0], z[1] - strikePlateZ[0]], y);
  });
  const pieces: readonly HollowMetalPiece[] = [
    ...(["HJ", "SJ", "HD"] as const).map((id): HollowMetalPiece => ({ mark: members[id].mark, name: MEMBER_NAME[id], qty: 1, steelMm: t, widthMm: blankWidth, lengthMm: members[id].length, massKg: members[id].massKg, member: id, holes: [], bends: [] })),
    piece("P1", "Hinge plate", hingeZ.length, HINGE_PLATE.steel, wide(hingePlateY), hingePlateLong),
    piece("P2", "Strike plate", 1, STRIKE_PLATE.steel, wide(strikePlateY), wide(strikePlateZ), strikePlateHoles),
    ...(o.closer ? [piece("P3", "Closer plate", 1, CLOSER_PLATE.steel, CLOSER_PLATE.wide, CLOSER_PLATE.long)] : []),
    piece("S1", "Hinge plate shim", 2 * hingeZ.length, r, wide(hingePlateY), hingeShimLong),
    piece("S2", "Strike plate shim", 2, r, wide(strikePlateY), strikeShimLong),
    piece("A1", ANCHOR_NAME[o.wall.kind], 2 * ANCHOR.perJamb, bent, ANCHOR.high, clipLong, [], [leg - clipOut + clipBend / 2, clipLong - (leg - clipOut + clipBend / 2)]),
    piece("A2", "Floor clip", 2, FLOOR_CLIP.steel, wide(floorQ), floorLong),
  ];
  const mechanism = mechanismOf(o, h);

  // ---- checks on the preps
  const strikes = strikeJambPreps.slice(0, 1);
  const seats = [{ what: "hinge seat", preps: hingeJambPreps, across: o.hinges.seatMm }, { what: "strike seat", preps: strikes, across: strikeWide }];
  const named = (preps: readonly HollowMetalPrep[], one: string, many: string): string => `${list(preps.map((prep) => prep.id))} ${preps.length > 1 ? many : one}`;
  const nearBend = (preps: readonly HollowMetalPrep[], away: number): void => {
    if (away >= -EPS && away < 1.5 * t - EPS) notes.push(`${named(preps, "is", "are")} ${say(Math.max(0, away))} from bend 3. Holes that close can stretch when the steel is folded.`);
  };
  if (flatOf("R1") > EPS) {
    for (const { what, preps, across } of seats) {
      const away = face("R1").p[1] - across;
      if (away < -EPS) problems.push(`${named(preps, "lands", "land")} on bend 3. Make the ${what} at least ${sayAtLeast(-away)} narrower, or the rabbet deeper.`);
      if (across <= face("R1").p[0]) problems.push(`${named(preps, "lands", "land")} on bend 2 and never reaches the rabbet's flat. Make the ${what} wider.`);
      nearBend(preps, away);
    }
    if (strikeHoleY[0] < strikePlateY[0] + 1 || strikeHoleY[1] > strikePlateY[1] - 1) problems.push("The strike's holes run off the flat of the rabbet. Use a tighter bend or a deeper rabbet.");
  }
  const silencers = strikeJambPreps.slice(1);
  if (silencers.length && flatOf("S1") > EPS) {
    const away = flatOf("S1") / 2 - SILENCER_R;
    if (away < -EPS) problems.push(`${named(silencers, "lands", "land")} on bend 3. The hole is ${say(2 * SILENCER_R)} across and the stop has only ${say(flatOf("S1"))} of flat. Make the stop at least ${sayAtLeast(-2 * away)} deeper.`);
    nearBend(silencers, away);
  }
  silencers.forEach((prep, i) => {
    if (prep.centreFromFloor - SILENCER_R < 0 || prep.centreFromFloor + SILENCER_R > H - P.stopMm) problems.push(`Silencer ${i + 1} runs off the end of the strike jamb.`);
    if (i > 0 && prep.centreFromFloor - at(silencers, i - 1).centreFromFloor < 2 * SILENCER_R) problems.push(`Silencers ${i} and ${i + 1} overlap.`);
  });

  // ---- checks on the hardware
  const hingeHalf = o.hinges.heightMm / 2;
  const plateHalf = hingePlateLong / 2;
  hingeZ.forEach((z, i) => {
    if (z + hingeHalf > leafTop + EPS) problems.push(`Hinge ${i + 1} runs past the top of the leaf.`);
    else if (z + plateHalf > H + EPS) problems.push(`The plate behind hinge ${i + 1} runs past the top of the jamb. Set the hinge at least ${sayAtLeast(z + plateHalf - H)} lower.`);
    if (z - hingeHalf < undercutMm - EPS) problems.push(`Hinge ${i + 1} runs past the bottom of the leaf.`);
    else if (z - plateHalf < FLOOR_CLIP.steel - EPS) problems.push(`The plate behind hinge ${i + 1} runs into the floor clip. Set the hinge at least ${sayAtLeast(FLOOR_CLIP.steel - z + plateHalf)} higher.`);
    if (i === 0) return;
    const apart = z - at(hingeZ, i - 1);
    if (apart < o.hinges.heightMm - EPS) problems.push(`Hinges ${i} and ${i + 1} overlap.`);
    else if (apart < hingePlateLong - EPS) problems.push(`The plates behind hinges ${i} and ${i + 1} overlap. Set the hinges at least ${sayAtLeast(hingePlateLong)} apart.`);
  });
  if (o.hinges.seatMm > T) problems.push(`The hinge seat is ${say(o.hinges.seatMm)}, and the leaf is only ${say(T)} thick.`);
  if (o.hinges.pinProudMm < KNUCKLE_R) problems.push(`The hinge pin is ${say(o.hinges.pinProudMm)} proud, and a ${say(KNUCKLE_R)} knuckle needs at least ${say(KNUCKLE_R)}.`);
  const hingeProud = o.hinges.leafMm - throughFrame;
  if (hingeProud > o.gapMm + EPS) problems.push("The two hinge leaves overlap when shut. Use thinner hinge leaves or a deeper seat.");
  if (o.leaf.lockBevel * lockEdgeY[1] >= LOCK_EDGE.deep - EPS) problems.push("The bevel leaves no thickness for the lock faceplate. Reduce the bevel.");
  if (P.stopMm >= J) problems.push("The two stops meet across the opening. Make the stops shallower or the opening wider.");
  if (Math.abs(hingeProud) > 0.005) notes.push(`The hinge leaf is ${say(o.hinges.leafMm)} and the seat is ${say(throughFrame)} deep, so it stands ${say(Math.abs(hingeProud))} ${hingeProud > 0 ? "proud" : "low"}.`);
  if (strikePlateZ[1] > H || lockEdgeZ[1] > leafTop) problems.push("The lock runs past the top of the leaf.");
  if (strikePlateZ[0] < FLOOR_CLIP.steel || lockEdgeZ[0] < undercutMm) problems.push("The lock runs past the bottom of the leaf.");
  const boltLeast = LATCH.up + STRIKE.latchHole / 2 + STRIKE.web + STRIKE.boltHole / 2;
  if (o.lock.boltUpMm < boltLeast) problems.push(`The bolt is ${say(o.lock.boltUpMm)} above the lever, and the strike needs at least ${say(boltLeast)} to keep its two holes apart.`);
  if (o.lock.backsetMm < LOCK_EDGE.deep + CYLINDER_R || o.lock.backsetMm > W - CYLINDER_R - o.hinges.leafMm) problems.push(`A backset of ${say(o.lock.backsetMm)} puts the cylinder hole off the leaf's face.`);
  if (o.closer) {
    if (flatOf("W") > EPS && flatOf("W") < CLOSER_PLATE.wide - EPS) problems.push(`The closer plate is ${say(CLOSER_PLATE.wide)} wide, and the soffit has only ${say(flatOf("W"))} of flat. Make the frame deeper or leave the closer out.`);
    else if (Math.abs(closerY - closerWanted) > 0.005) notes.push(`The closer plate moved ${say(Math.abs(closerY - closerWanted))} to stay on the soffit's flat.`);
    if (Math.abs(closerX) + CLOSER_PLATE.long / 2 > J - P.stopMm) problems.push(`The closer plate is ${say(CLOSER_PLATE.long)} long and runs past the end of the head. Move it along the head, or leave the closer out.`);
  }
  if (leg < Math.max(10, clipOut + 5)) problems.push(`The wall runs ${say(P.engageMm)} into a ${say(F)} face, which leaves no room for the anchors. Let the wall run in less, or make the face wider.`);
  if (flatOf("W") > EPS && floorLong < 20) problems.push(`The soffit is ${say(soffit)}, which leaves no room for a floor clip. Make the frame deeper.`);
  for (const on of ["HJ", "SJ"] as const) {
    anchors[on].forEach((z, i) => { if (z === null) problems.push(`No room for anchor ${i + 1} on the ${MEMBER_NAME[on].toLowerCase()} clear of the plates.`); });
  }

  // ---- checks on the swing
  if (mechanism.latchEngaged <= 0) problems.push(`The latch comes out ${say(LATCH.out)}, and the gap is ${say(o.gapMm)}, so it never reaches the strike.`);
  if (mechanism.leastGap < 0) {
    let more = 0;
    while (leastGapAt(o, o.gapMm + more) < 0 && more < 50) more += 0.1;
    problems.push(`The leaf hits the strike jamb as it opens. It needs ${sayAtLeast(more)} more gap, or a bevelled edge.`);
  }

  if (problems.length) return { ok: false, problems };
  const loose = (throat - throatNeeded) / 2;
  if (loose > 3) notes.push(`The throat is ${say(throat)} on a ${say(o.wall.thicknessMm)} wall, which leaves ${say(loose + P.wallGapMm)} each side.`);
  if (o.wall.kind !== "steel_stud") notes.push(`${ANCHOR_NAME[o.wall.kind]}s are shown as plain clips, and any holes they need are not worked out yet.`);
  notes.push(
    "Sizes, bend radius and k-factor are typical. Check them with the shop.",
    "Seat sizes are net: add the shop's clearance.",
    `The hinge and strike plates stand ${say(r)} off the back of the rabbet on shims, so the hardware ends flush. The shop may offset the plates instead.`,
    "Anchors and floor clips are stand-ins: how they fix to the wall and floor isn't worked out.",
    o.wall.kind === "existing"
      ? "The corners are mitered and welded, and a welded frame that wraps the wall won't go into a finished hole. Knock-down corners are not worked out yet."
      : "The corners are mitered and welded, so set the frame before the wall is closed.",
  );
  const { uAt: _u, face: _f, miter: _m, ...profile } = fold;
  return { ok: true, detail: { opening: o, h, size, profile, members, leafPreps, fittings, pieces, mechanism, notes } };
}
