// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { cfsEndSchema, cfsHoleSchema, cfsMemberSchema, checkCfsMember, shapeOf, type CfsCheck } from "./cfs-member";
import { cfsEditionOf, cfsFinishSchema, cfsFramingEditionSchema, editionRefusal, STRAP_RY_MOST, strapWallExpected, type CfsFramingEdition, type StrapWallExpected } from "./cfs-edition";
import { cfsSwaySchema, growthLeft, swayCheck, swayFactor, swayRefusal, type CfsSway } from "./cfs-sway";
import { CFS_E } from "./cfs-strength";
import { backToBack } from "./cfs-built-up";
import { cfsGross } from "./cfs-section";
import { solveFrame } from "./plane-frame";

/**
 * One storey of a strap-braced wall: flat tension straps corner to corner, a
 * chord stud at each end and a hold-down under each chord.
 *
 * Two uses, kept apart. `seismic` follows AISI S400-15 E3 (with S1-16), or
 * S400-20 E3 where that edition is stated: the strap yields first, and
 * everything else must hold the expected strength or, if less, the load with
 * overstrength. Under S400-15 one force serves every part, the strap's. Under
 * S400-20 the finish adds to it, so there are two: the strap's own, which is all
 * its ends can be pulled by, and the whole wall's, for the chords, hold-downs
 * and track. docs/review/cfs-verification/S400-20-WALLS.md goes part by part.
 * `seismic` is LRFD only, because that comparison is written at strength level.
 * `other` follows AISI S240-15 or S240-20 B5.3 for wind and for seismic systems
 * with no special detailing.
 *
 * Only a tension strap counts. Past 1.9 times as tall as long (past 2 for
 * `other`, and at 2 under S240-20) the chords also bend as a frame, so such a
 * wall needs `frame`: chords and
 * top member joined rigidly at every corner and at the base, as S400 E3.4.1
 * requires. The chords are then checked for that moment about their weak axis,
 * just above the hold-down. The frame's help is never counted in the wall's
 * strength or its drift.
 */

const n = z.number().finite();
const plus = n.positive();
const words = z.string().trim().min(3).max(200);

export const cfsStrapWallSchema = z.strictObject({
  /** The edition of S240 and S400 to work it out under. Left out: 2015. */
  edition: cfsFramingEditionSchema.optional(),
  basis: z.enum(["seismic", "other"]),
  method: z.enum(["ASD", "LRFD"]),
  heightFt: plus.max(40),
  /** Between the chord studs' centers. */
  lengthFt: plus.max(100),
  /** Required shear in this wall at this storey, for the method's combination. `sway` says whether the building's lean is in it. */
  shearLb: plus,
  combination: words,
  loadSource: words,
  strap: z.strictObject({
    widthIn: plus.max(24), thicknessIn: plus.max(0.25), fyKsi: plus.max(80), fuKsi: plus.max(100), faces: z.union([z.literal(1), z.literal(2)]),
    /** Expected over specified yield and tensile strength for this grade, from S400 Table A3.2-1. */
    ry: plus.min(1).max(3).optional(), rt: plus.min(1).max(3).optional(), source: words,
  }),
  /** How the strap's own end is shown to let it yield, S400 E3.4.1. */
  strapEnd: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("welded"), availableLb: plus, source: words }),
    z.strictObject({ kind: z.literal("screwed"), netAreaIn2: plus, availableLb: plus, source: words }),
    z.strictObject({ kind: z.literal("tested"), source: words }),
  ]).optional(),
  chord: z.strictObject({
    designation: z.string().trim().min(6).max(20), dimensions: cfsMemberSchema.shape.dimensions, count: z.union([z.literal(1), z.literal(2)]), fyKsi: plus.max(80), fuKsi: plus.max(100), materialSource: words,
    /** Compression and least compression from gravity in the same combination, on the whole chord. */
    gravityLb: n.nonnegative(), leastGravityLb: n.nonnegative(), lyIn: plus, ltIn: plus, bracingSource: words, hole: cfsHoleSchema.optional(), end: cfsEndSchema.optional(),
  }),
  /** Available strength of the hold-down with its anchor, and how far it lets the chord lift at that load. */
  holdDown: z.strictObject({ availableLb: plus, stretchIn: n.nonnegative(), source: words }).optional(),
  /** Available strength of the track's shear anchorage along this wall. */
  shearAnchorage: z.strictObject({ availableLb: plus, source: words }).optional(),
  /** Seismic: the overstrength factor from the building code, if that lower load is to be used. */
  overstrength: z.strictObject({ factor: plus.min(1).max(4), source: words }).optional(),
  /** Required past 1.9 times as tall as long (past 2 for `other`, and at 2 under S240-20). */
  frame: z.strictObject({
    /** What joins the chords' tops: its inertia for bending in the wall's own plane, and area. A track lying flat bends about its weak axis. */
    topInertiaIn4: plus, topAreaIn2: plus,
    /** The chord is checked from here up: the top of the hold-down that stiffens it. Zero checks the base. */
    holdDownHeightIn: n.nonnegative().max(60).default(0),
    source: words,
  }).optional(),
  /**
   * The wall of the story above, stacked on this one with its chords over these: what its overturning pushes and pulls
   * them by, before gravity (its result's `overturningLb`). Its gravity load goes in `chord`, with this story's.
   */
  above: z.strictObject({ overturningLb: n.nonnegative(), source: words, /** The edition that story was worked out under. Left out: 2015. */ edition: cfsFramingEditionSchema.optional() }).optional(),
  /** Seismic, S400-20 only: how strong the wall's finish is, all of it on both faces, or that there is none. It has to be said. */
  finish: cfsFinishSchema.optional(),
  /** Whether the shear has the building's lean in it, or the B2 that adds it. A seismic wall is not complete until it is said, nor is any wall under 2020. */
  sway: cfsSwaySchema.optional(),
  /** Drift under the shear times `amplify`, against the limit. */
  drift: z.strictObject({ amplify: plus.max(10), limitIn: plus, source: words }).optional(),
});
export type CfsStrapWallInput = z.input<typeof cfsStrapWallSchema>;

export interface CfsStrapWallResult {
  /** The edition of S240 and S400 it was worked out under. */
  readonly edition: CfsFramingEdition;
  readonly checks: readonly CfsCheck[];
  readonly passes: boolean;
  readonly complete: boolean;
  /** Strap tension the rest of the wall is designed for, all faces, lb. Under S400-20 the strap's own, for its ends: `expected` has the wall's. */
  readonly designTensionLb: number;
  /** What overturning puts on each chord, here and from above, before gravity. The story below takes it as `above`. */
  readonly overturningLb: number;
  readonly chordCompressionLb: number;
  readonly upliftLb: number;
  readonly deflectionIn: number;
  /** The rigid frame's part, where one was worked out: its share of the shear, and the chord's moments at the base and above the hold-down. */
  readonly frame: { readonly shearLb: number; readonly baseMomentLbFt: number; readonly chordMomentLbFt: number } | null;
  /**
   * Under S400-20 only. `wallShearLb` is what the chords, hold-downs, track and collectors are to hold, across the wall:
   * the factor times the nominal strength, or the load with overstrength if less. `strapEndAsWallLb` is what the strap's
   * ends would carry if that whole force came along the strap, all faces. `offCenterIn` is how far off the chord's center
   * the wall's pull is taken, half its depth with straps on one face, and `offCenterLbFt` the moment that makes.
   */
  readonly expected: (StrapWallExpected & { readonly wallShearLb: number; readonly byOverstrength: boolean; readonly strapEndAsWallLb: number; readonly offCenterIn: number; readonly offCenterLbFt: number }) | null;
  /** What was said of the building's lean, and the shear before and after its B2. Null: nothing was said. */
  readonly sway: { readonly kind: CfsSway["kind"]; readonly b2: number | null; readonly firstOrderShearLb: number; readonly shearLb: number } | null;
  /** What this wall still needs that is not worked out here. */
  readonly external: readonly string[];
}

/** How far the top moves as the chords stretch and shorten under the moment the story above brings, inches: M h^2 / 2EI, with I the chords' own A w^2 / 2. */
export const chordsFromAbove = (overturningLb: number | undefined, hIn: number, chordAreaIn2: number, wIn: number): number => ((overturningLb ?? 0) / 1000 * hIn ** 2) / (CFS_E * chordAreaIn2 * wIn);
/** One story is checked at a time. What the rest of the building does to it. */
export const STORIES = "The other stories: each wall's shear, `above` for the story over this one, the lean that stretching chords below add to its drift, and the diaphragms between. The building's own lateral analysis sets them.";

export function checkCfsStrapWall(stated: z.output<typeof cfsStrapWallSchema>): CfsStrapWallResult | { refused: string } {
  // B2 goes in here, once. Everything below reads the shear that has it.
  const i = { ...stated, shearLb: stated.shearLb * swayFactor(stated.sway) };
  const seismic = i.basis === "seismic";
  const edition = cfsEditionOf(i);
  const [S400, S240] = edition === "2020" ? ["S400-20", "S240-20"] : ["S400-15", "S240-15"];
  const refused = editionRefusal(i, { clause: seismic ? "E3.3.3" : "B5.3", finish: true });
  if (refused) return { refused };
  if (seismic && i.method !== "LRFD") return { refused: "The seismic check compares strengths at strength level. State LRFD loads." };
  const swayRefused = swayRefusal(i.sway, i);
  if (swayRefused) return { refused: swayRefused };
  const ratio = i.heightFt / i.lengthFt;
  // S240-15 asks for the frame past 2 to 1. S240-20 asks at exactly 2 to 1 as well. S400 asks past 1.9 in both.
  const atTwo = !seismic && edition === "2020";
  const slim = atTwo ? ratio >= 2 - 1e-9 : ratio > (seismic ? 1.9 : 2) + 1e-9;
  if (slim && !i.frame) return { refused: `The wall is ${ratio.toFixed(2)} times as tall as it is long. ${atTwo ? "From 2" : `Past ${seismic ? "1.9" : "2"}`} the chords bend as a frame (${S400} E3.4.1, ${S240} ${atTwo ? "B5.3.1" : "B5.3"}). State the top member and the hold-down's height (frame) so that can be worked out.` };
  if (i.strap.fuKsi < i.strap.fyKsi) return { refused: "The strap's Fu is less than its Fy." };
  if (seismic && (i.strap.ry === undefined || i.strap.rt === undefined)) return { refused: `State the strap's ry and rt from ${S400} Table A3.2-1 for its grade.` };
  if (edition === "2020" && (i.strap.ry ?? 1) > STRAP_RY_MOST + 1e-9) return { refused: `Check the strap's ry against S400-20 Table A3.2-1, which stops at 1.5. Over ${STRAP_RY_MOST} the most E3.3.3 allows is less than the strap with its least finish.` };
  const section = shapeOf(i.chord);
  if (!section.ok) return { refused: section.reason };
  if (i.chord.leastGravityLb > i.chord.gravityLb) return { refused: "The least gravity load on the chord is more than the most." };

  const [h, w] = [i.heightFt * 12, i.lengthFt * 12];
  const diagonal = Math.hypot(h, w);
  const area = i.strap.widthIn * i.strap.thicknessIn * i.strap.faces;
  const yields = area * i.strap.fyKsi * 1000;
  const clause = seismic ? `${S400} E3.3` : `${S240} B5.3`;
  const checks: CfsCheck[] = [];
  const check = (key: string, label: string, demand: number, capacity: number, unit: CfsCheck["unit"], at: string, how: string) =>
    checks.push({ key, label, status: demand <= capacity ? "ok" : "over", demand, capacity, unit, ratio: demand / capacity, clause: at, how });
  const open = (key: string, label: string, demand: number | null, at: string, how: string) => checks.push({ key, label, status: "not_checked", demand, capacity: null, unit: "lbf", ratio: null, clause: at, how });

  const nominalShear = (yields * w) / diagonal;
  // S400 E3.3 with E1.3's factors for the wall; plain yielding of a tension member (S100 D2) is the same pair.
  check("wall_shear", "Wall shear, straps yielding", i.shearLb, i.method === "ASD" ? nominalShear / 1.67 : nominalShear * 0.9, "lbf", clause, `${i.strap.faces} strap${i.strap.faces === 2 ? "s" : ""}, tension only`);

  const loadTension = (i.shearLb * diagonal) / w;
  const expected = yields * (i.strap.ry ?? 1);
  const T = !seismic ? loadTension : i.overstrength ? Math.min(expected, loadTension * i.overstrength.factor) : expected;
  const why = !seismic ? "from the stated shear" : T < expected ? `the load times ${i.overstrength?.factor ?? 1} (${i.overstrength?.source ?? ""})` : "the straps' expected yield strength";
  const at = seismic ? `${S400} E3.4.2` : `${S240} B5.3`;
  // S400-20 adds the finish. It is fastened to the studs and track along their length and pushes on them, never through the strap.
  const push = (T * w) / diagonal;
  const counted = edition === "2020" && i.finish ? strapWallExpected(i.strap.ry ?? 1, nominalShear / i.lengthFt, i.finish) : null;
  const byOverstrength = !!counted && !!i.overstrength && i.shearLb * i.overstrength.factor < counted.factor * nominalShear;
  const wallShear = counted ? (byOverstrength ? i.shearLb * (i.overstrength?.factor ?? 1) : counted.factor * nominalShear) : push;
  const whyWall = !counted ? why : byOverstrength ? `the load times ${i.overstrength?.factor ?? 1} (${i.overstrength?.source ?? ""})` : `the wall's expected strength, ${counted.factor.toFixed(3)} times nominal with its finish`;
  const atWall = counted ? "S400-20 B3, E3.4.2" : at;
  const asWall = (wallShear * diagonal) / w;

  if (!i.strapEnd) open("strap_end", "Strap connection", T, at, "State how the strap's ends are connected, and their strength.");
  else if (i.strapEnd.kind === "tested") {
    if (seismic) checks.push({ key: "strap_end", label: "Strap connection", status: "ok", demand: T, capacity: null, unit: "lbf", ratio: null, clause: `${S400} E3.4.1`, how: `shown by test: ${i.strapEnd.source}` });
    else open("strap_end", "Strap connection", T, at, "State the connection's strength.");
  } else {
    check("strap_end", "Strap connection", T, i.strapEnd.availableLb, "lbf", at, `as stated by ${i.strapEnd.source}${counted ? `, for ${why}` : ""}`);
    const last = checks.at(-1);
    if (last && counted && T <= i.strapEnd.availableLb && i.strapEnd.availableLb < asWall) last.caution = `Checked for the ${Math.round(T)} lb the strap itself can pull with. S400-20 E3.4.2 lists strap connections with the parts that hold the whole wall's expected strength, finish included, which would be ${Math.round(asWall)} lb. The 2026 edition clarifies that the finish doesn't count there. Settle which reading applies before relying on a strength between the two.`;
    if (i.strapEnd.kind === "screwed") {
      const an = i.strapEnd.netAreaIn2;
      if (an >= area) return { refused: "The strap's net area is not less than its gross area." };
      if (seismic) {
        const [ry, rt] = [i.strap.ry ?? 1, i.strap.rt ?? 1];
        check("strap_grade", "Strap's expected Fu over Fy", 1.2, (rt * i.strap.fuKsi) / (ry * i.strap.fyKsi), "1", `${S400} E3.4.1`, "at least 1.2, so the strap stretches before it breaks");
        check("strap_net", "Strap's net section against its yielding", ry * yields, rt * an * i.strap.fuKsi * 1000, "lbf", `${S400} E3.4.1`, "expected rupture stays over expected yield");
      } else check("strap_net", "Strap rupture at its holes", T, an * i.strap.fuKsi * 1000 * (i.method === "ASD" ? 1 / 2 : 0.75), "lbf", "D3", "net section");
    }
  }

  const lift = counted ? (wallShear * h) / w : (T * h) / diagonal;
  const turning = lift + (i.above?.overturningLb ?? 0);
  const compression = turning + i.chord.gravityLb;
  const uplift = Math.max(0, turning - i.chord.leastGravityLb);
  const frame = i.frame ? strapFrame(i, area, wallShear / 1000) : null;
  if (i.frame && !frame) return { refused: "The frame can move freely as described." };
  const offCenterIn = i.strap.faces === 1 ? section.shape.depthIn / 2 : 0;
  const offCenterLbFt = (lift * offCenterIn) / 12;
  // Everything the frame puts on the chord, on two C-sections as two: neither leans on the other.
  const chordAt = (grown: number) => checkCfsMember({
    ...(edition === "2020" ? { edition } : {}), designation: i.chord.designation, ...(i.chord.dimensions ? { dimensions: i.chord.dimensions } : {}), count: i.chord.count, fyKsi: i.chord.fyKsi, fuKsi: i.chord.fuKsi, materialSource: i.chord.materialSource, method: i.method, lengthFt: i.heightFt, lyIn: i.chord.lyIn, ltIn: i.chord.ltIn,
    bracingSource: i.chord.bracingSource, flangeBraced: false, axialLb: compression, uniformPlf: 0, combination: i.combination, loadSource: i.loadSource,
    // Straps on one face pull the chord half its depth off center. Finish pushes at a face as well, and which one isn't
    // stated. With all of it on the straps' face the two add, and no other share between the faces bends the chord more.
    momentLbFt: offCenterLbFt * grown, ...(i.chord.hole ? { hole: i.chord.hole } : {}), ...(i.chord.end ? { end: i.chord.end } : {}),
    // The wall sways both ways, so either edge of a chord can be the compressed one. The lips are the weaker.
    ...(frame ? { weakAxis: { uniformPlf: 0, momentLbFt: frame.chordMomentLbFt * grown, spanIn: h, compresses: "lips" as const, source: i.frame?.source ?? "frame" } } : {}),
  });
  const chord = chordAt(1);
  if ("refused" in chord) return { refused: `Chord: ${chord.refused}` };
  for (const c of chord.checks) checks.push({ ...c, key: `chord_${c.key}`, label: `Chord: ${c.label.toLowerCase()}` });

  if (uplift > 0) {
    if (i.holdDown) check("hold_down", "Hold-down and its anchor", uplift, i.holdDown.availableLb, "lbf", atWall, `as stated by ${i.holdDown.source}, for ${whyWall}`);
    else open("hold_down", "Hold-down and its anchor", uplift, atWall, "State the hold-down's strength and stretch.");
  }
  if (i.shearAnchorage) check("shear_anchorage", "Track shear anchorage", wallShear, i.shearAnchorage.availableLb, "lbf", atWall, `as stated by ${i.shearAnchorage.source}, for ${whyWall}`);
  else open("shear_anchorage", "Track shear anchorage", wallShear, atWall, "State the strength of the track's anchorage.");

  // Strap and chord stretching and the hold-down's, S400 commentary C-E3.4.1 with no frame action.
  const V = i.shearLb / 1000;
  const chordArea = cfsGross(section.shape).areaIn2 * i.chord.count;
  const stretch = i.holdDown ? i.holdDown.stretchIn * (h / w) : 0;
  const deflectionIn = (V * diagonal ** 3) / (CFS_E * area * w ** 2) + (2 * V * h ** 3) / (CFS_E * chordArea * w ** 2) + chordsFromAbove(i.above?.overturningLb, h, chordArea, w) + stretch;
  if (i.drift && (i.holdDown || uplift === 0)) check("drift", "Drift", deflectionIn * i.drift.amplify, i.drift.limitIn, "in", seismic ? `${S400} E3.4.1 commentary` : `${S240} B5.3`, `strap, chord and hold-down, times ${i.drift.amplify}, against ${i.drift.source}`);
  else checks.push({ key: "drift", label: "Drift", status: "not_checked", demand: deflectionIn, capacity: null, unit: "in", ratio: null, clause: "-", how: "State the drift limit, its amplification and the hold-down's stretch." });
  if (frame) checks.push({ key: "frame", label: "Chord moment from frame action", status: "ok", demand: frame.chordMomentLbFt, capacity: null, unit: "lbf.ft", ratio: null, clause: seismic ? `${S400} E3.4.1` : `${S240} B5.3`, how: `${Math.round(frame.shearLb)} lb of the shear goes into the rigid frame, ${Math.round(frame.baseMomentLbFt)} lb-ft at the base. It is in the chord's weak-axis checks` });

  // Every seismic wall says how the lean gets into its shear, and every wall under 2020, whose commentary puts it on the
  // chords, hold-downs and anchorage. A 2015 wind wall says it where its chords bend, or where it wants to.
  const bends = offCenterIn > 0 || !!frame;
  const asked = seismic || edition === "2020" || bends || !!i.sway;
  if (asked) {
    // The force the wall yields at doesn't move with the shear. What B2 did raise is the force with it over the force without.
    const most = counted ? counted.factor * nominalShear : (expected * w) / diagonal;
    const forceAt = (V: number) => (seismic ? Math.min(most, i.overstrength ? V * i.overstrength.factor : most) : V);
    const left = i.sway && bends ? growthLeft(i.sway, seismic && forceAt(i.shearLb) === most, forceAt(i.shearLb) / forceAt(stated.shearLb)) : 1;
    const larger = left > 1 ? chordAt(left) : null;
    const isOver = (c: CfsCheck) => c.status === "over";
    checks.push(swayCheck(i.sway, { firstOrderLb: stated.shearLb, shearLb: i.shearLb, left, over: !!larger && ("refused" in larger || (larger.checks.some(isOver) && !chord.checks.some(isOver))) }));
  }

  const external = [
    "The diaphragm, the collectors and the top track that bring the load to this wall.",
    "The foundation under the hold-down and the track.",
    STORIES,
    ...(asked ? [] : ["What gravity adds to the shear as the building leans (P-Delta). State a shear that has it, or its B2 (sway)."]),
    ...(i.sway?.kind === "factor" ? ["How the B2 was worked out: the whole story's gravity load, S100 C1.1.1.3's reduced stiffness, and this line of walls' own drift where the floor is flexible."] : []),
    ...(i.sway && i.above ? ["The story above's overturning, with that story's own B2. This one's doesn't multiply it."] : []),
    "Taut straps: loose ones let the wall move before it resists. Detail how they are tightened.",
    ...(seismic ? ["The system's R, Cd, overstrength factor, height limit and drift limit, from the building code.", "Fastening the strap to studs between its ends, kept clear of the length that yields."] : []),
    ...(counted ? [
      `The collector and the top track, for ${Math.round(wallShear)} lb (S400-20 B3, F2.3).`,
      "The gusset or corner plate at each end of the strap.",
      "A device tying the strap straight to the foundation, where the track can't take the shear (S400-20 E3.4.1(d)).",
      "Which face the finish is on. Straps on both faces are taken as balanced, though finish on one face alone still pushes off center.",
      "The drift limit where masonry or concrete walls share the load (S400-20 E3.2.3).",
    ] : []),
    ...chord.external,
  ];
  const elsewhere = new Set(chord.checks.filter((c) => c.status === "not_checked" && i.chord.end?.kind === "connector").map((c) => `chord_${c.key}`));
  const complete = checks.every((c) => c.status === "ok" || c.status === "over" || elsewhere.has(c.key));
  return { edition, expected: counted && { ...counted, wallShearLb: wallShear, byOverstrength, strapEndAsWallLb: asWall, offCenterIn, offCenterLbFt }, checks, complete, passes: complete && checks.every((c) => c.status !== "over"), designTensionLb: T, overturningLb: turning, chordCompressionLb: compression, upliftLb: uplift, deflectionIn, frame, sway: i.sway ? { kind: i.sway.kind, b2: i.sway.kind === "not_required" ? null : i.sway.b2 ?? null, firstOrderShearLb: stated.shearLb, shearLb: i.shearLb } : null, external };
}

/** The strap with the chords and top member as a rigid frame on a fixed base, under `V` kips at the top. */
function strapFrame(i: z.output<typeof cfsStrapWallSchema>, strapArea: number, V: number): CfsStrapWallResult["frame"] {
  const section = shapeOf(i.chord);
  if (!section.ok || !i.frame) return null;
  const [h, b] = [i.heightFt * 12, i.lengthFt * 12];
  const g = cfsGross(section.shape);
  // Two C-sections back to back are at their stiffest acting as one, and a stiffer chord draws more moment.
  const inertia = i.chord.count === 2 ? backToBack(section.shape).iyIn4 : g.iyIn4;
  const chord = { ea: CFS_E * g.areaIn2 * i.chord.count, ei: CFS_E * inertia };
  const r = solveFrame(
    [{ x: 0, y: 0, fixed: [true, true, true] }, { x: b, y: 0, fixed: [true, true, true] }, { x: 0, y: h }, { x: b, y: h }],
    [{ from: 0, to: 2, ...chord }, { from: 1, to: 3, ...chord }, { from: 2, to: 3, ea: CFS_E * i.frame.topAreaIn2, ei: CFS_E * i.frame.topInertiaIn4 }, { from: 0, to: 3, ea: CFS_E * strapArea, ei: 0, pinFrom: true, pinTo: true }],
    [{ node: 2, fx: V / 2 }, { node: 3, fx: V / 2 }],
  );
  if (!r) return null;
  let [base, above, shear] = [0, 0, 0];
  for (const e of [r.ends[0], r.ends[1]]) {
    if (!e) continue;
    shear += Math.abs(e.v1);
    const at = (x: number) => Math.abs(-e.m1 + e.v1 * x);
    base = Math.max(base, at(0));
    // Straight-line moment, so the worst is just over the hold-down or at the top corner.
    above = Math.max(above, at(Math.min(i.frame.holdDownHeightIn, h)), at(h));
  }
  return { shearLb: shear * 1000, baseMomentLbFt: (base * 1000) / 12, chordMomentLbFt: (above * 1000) / 12 };
}
