// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CheckList, type CfsCheck } from "./cfs-check";
import { checkCfsMember, shapeOf } from "./cfs-member";
import { cfsEditionOf, cfsFramingEditionSchema, editionRefusal, sheathedWallExpected, type CfsFramingEdition, type SheathedWallExpected } from "./cfs-edition";
import { cfsGross } from "./cfs-section";
import { chordsFromAbove, STORIES, cfsStrapWallSchema } from "./cfs-strap-wall";
import { swayCheck, swayFactor, swayRefusal, type CfsSway } from "./cfs-sway";
import { CFS_E, CFS_G } from "./cfs-strength";

/**
 * One storey of a sheathed cold-formed steel shear wall: AISI S400-15 (S1-16) or
 * S400-20 E1, E2 and E6 where it resists earthquakes with those systems'
 * detailing, AISI S240-15 or S240-20 B5.2 for wind and other systems.
 *
 * The two editions part in one place: what the sheathing can deliver, which the
 * chords, hold-downs, anchors and collector have to hold. S400-15 is read here as
 * 1.8 times nominal. S400-20 works it out from the finish, up to the same 1.8.
 *
 * The nominal strength per foot is not here. It is read from the standard's
 * table by the engineer and typed in with the table and row, and the limits
 * those rows carry are checked against the framing.
 *
 * Type I has a hold-down at each end of a fully sheathed length. Type II has
 * openings and hold-downs only at its two ends; its adjustment factor is worked
 * out from the equation behind the standard's table (S400-15 C-E1.3.1.2-1).
 */

const n = z.number().finite();
const plus = n.positive();
const words = z.string().trim().min(3).max(300);
const strap = cfsStrapWallSchema.shape;

export const cfsShearWallSchema = z.strictObject({
  /** The edition of S240 and S400 to work it out under. Left out: 2015. */
  edition: cfsFramingEditionSchema.optional(),
  basis: z.enum(["seismic", "other"]),
  method: z.enum(["ASD", "LRFD"]),
  type: z.enum(["I", "II"]).default("I"),
  heightFt: plus.max(40),
  /** Type I: the sheathed length between its hold-downs' chords. Type II: the whole length with its openings. */
  lengthFt: plus.max(200),
  /** Type II: full-height sheathed lengths, in order, the first and last at the wall's ends, and the tallest opening between them. */
  segmentsFt: z.array(plus).min(2).max(20).optional(),
  openingHeightFt: plus.optional(),
  shearLb: plus, combination: words, loadSource: words,
  sheathing: z.strictObject({
    material: z.enum(["wood", "steel", "gypsum", "fiberboard"]),
    /** Faces with the same material and fastening. A second face of something else is not counted. */
    faces: z.union([z.literal(1), z.literal(2)]).default(1),
    /** Nominal strength of one face, lb per ft, exactly as the table gives it: before any reduction for shape or blocking. */
    nominalPlf: plus.max(6000),
    table: z.strictObject({ document: words, table: words, row: words, /** Tallest shape the row allows, height over length. */ maxAspect: plus.max(4), /** Thinnest framing the row allows, mils. */ minMils: z.number().int().min(18).max(118) }),
    blocked: z.boolean(),
    edgeScrewIn: plus.max(12),
    /** For movement: thickness and shear modulus, which plywood or OSB, or the sheet's yield strength. */
    stiffness: z.strictObject({ thicknessIn: plus.max(2), panel: z.enum(["plywood", "osb", "steel"]), gKsi: plus.optional(), fyKsi: plus.max(80).optional(), source: words }).optional(),
    /** Where panels, screws, edge distances, blocking and grades are drawn as the table's section requires. */
    detail: words,
  }),
  framing: z.strictObject({ stud: strap.chord.shape.designation, studDimensions: strap.chord.shape.dimensions, track: strap.chord.shape.designation, trackDimensions: strap.chord.shape.dimensions, fyKsi: plus.max(80), spacingIn: plus.max(48) }),
  chord: strap.chord,
  holdDown: strap.holdDown,
  /** Along the bottom track over the sheathed length. */
  shearAnchorage: strap.shearAnchorage,
  /** Type II: uplift the track's anchors hold along the sheathed lengths between the ends, lb per ft. */
  anchorageUplift: z.strictObject({ availablePlf: plus, source: words }).optional(),
  /** What brings the load to the wall: the most of the wall's shear that arrives at one end of it. */
  collector: z.strictObject({ share: plus.max(1), availableLb: plus, source: words }).optional(),
  overstrength: strap.overstrength,
  /** Seismic wood or steel sheet, S400-20 only: how strong everything else fastened to the wall's faces is, finish and any other board, or that there is none. */
  finish: strap.finish,
  /** Whether the shear has the building's lean in it, or the B2 that adds it. Under 2020 the wall is not complete until it is said. */
  sway: strap.sway,
  drift: strap.drift,
  above: strap.above,
  /**
   * How far a wall like this moved in a test or an analysis, for the walls the standards give no equation for: gypsum
   * or fiberboard, unblocked sheathing and Type II. It is used as stated, never scaled, for a shear up to `shearLb`.
   */
  measured: z.strictObject({
    deflectionIn: plus, shearLb: plus, heightFt: plus, lengthFt: plus,
    /** Whether the movement includes the hold-down's stretch. If not, the stretch is added. */
    withHoldDown: z.boolean(), source: words,
  }).optional(),
});
export type CfsShearWallInput = z.input<typeof cfsShearWallSchema>;

export interface CfsShearWallResult {
  /** The edition of S240 and S400 it was worked out under. */ readonly edition: CfsFramingEdition;
  readonly checks: readonly CfsCheck[]; readonly passes: boolean; readonly complete: boolean;
  readonly nominalLb: number; readonly expectedLb: number | null; /** Shear the chords, hold-downs and collector are designed for. */ readonly designShearLb: number;
  /** What overturning puts on each chord, here and from above, before gravity. The story below takes it as `above`. */ readonly overturningLb: number; readonly chordCompressionLb: number; readonly upliftLb: number; readonly unitShearPlf: number; readonly openingFactor: number;
  /** S400-20, wood or steel sheet: how much stronger than nominal the wall is taken to be, by its finish. */ readonly expected: SheathedWallExpected | null;
  /** What was said of the building's lean, and the shear before and after its B2. Null: nothing was said. */ readonly sway: { readonly kind: CfsSway["kind"]; readonly b2: number | null; readonly firstOrderShearLb: number; readonly shearLb: number } | null;
  readonly deflectionIn: number | null; readonly external: readonly string[];
}

/** Ca for a Type II wall: F of equation C-E1.3.1.2-1 over the share of full-height sheathing, no more than one. */
export function cfsOpeningFactor(sheathedShare: number, openingShare: number): number {
  const r = 1 / (1 + (openingShare * (1 - sheathedShare)) / sheathedShare);
  return Math.min(1, r / (3 - 2 * r) / sheathedShare);
}

export function checkCfsShearWall(stated: z.output<typeof cfsShearWallSchema>): CfsShearWallResult | { refused: string } {
  // B2 goes in here, once. Everything below reads the shear that has it.
  const i = { ...stated, shearLb: stated.shearLb * swayFactor(stated.sway) };
  const edition = cfsEditionOf(i);
  const year = edition.slice(2);
  const seismic = i.basis === "seismic";
  const { sheathing: b, heightFt: h, framing: f } = i;
  const board = b.material === "gypsum" || b.material === "fiberboard";
  const clause = seismic ? `S400-${year} ${b.material === "wood" ? "E1" : b.material === "steel" ? "E2" : "E6"}` : `S240-${year} B5.2`;
  const chapter = (seismicPart: string, other: string) => (seismic ? `${clause}.${seismicPart}` : `S240-${year} ${other}`);
  const refused = editionRefusal(i, { clause: !seismic ? "B5.2" : `${clause.slice(-2)}.3.3`, finish: !board }) ?? swayRefusal(i.sway, i);
  if (refused) return { refused };
  if (seismic && i.method !== "LRFD") return { refused: "The seismic check compares strengths at strength level. State LRFD loads." };
  if (i.type === "II" && board) return { refused: "A Type II wall is sheathed with wood structural panels or steel sheet." };
  if (i.type === "II" && (!i.segmentsFt || i.openingHeightFt === undefined)) return { refused: "A Type II wall needs its full-height lengths (segmentsFt) and its tallest opening (openingHeightFt)." };
  if (!b.blocked && b.material !== "steel" && b.material !== "gypsum") return { refused: `The standards give no strength for unblocked ${b.material === "wood" ? "wood panels" : "fiberboard"}.` };
  const [stud, track, chord] = [shapeOf({ designation: f.stud, dimensions: f.studDimensions }), shapeOf({ designation: f.track, dimensions: f.trackDimensions }), shapeOf(i.chord)];
  for (const x of [stud, track, chord]) if (!x.ok) return { refused: x.reason };
  if (!stud.ok || !track.ok || !chord.ok) return { refused: "The framing can't be read." };
  if (stud.shape.kind !== "stud" || track.shape.kind !== "track") return { refused: "The framing is a stud and a track." };
  if (i.chord.leastGravityLb > i.chord.gravityLb) return { refused: "The least gravity load on the chord is more than the most." };

  const two = i.type === "II";
  const segments = two ? i.segmentsFt ?? [] : [i.lengthFt];
  const sheathed = segments.reduce((a, v) => a + v, 0);
  if (two && sheathed >= i.lengthFt) return { refused: "The full-height lengths add up to the whole wall or more, so there is no opening." };
  if (two && (i.openingHeightFt ?? 0) > h) return { refused: "The opening is taller than the wall." };
  const list = new CheckList(i.method);
  const atMost = (key: string, label: string, v: number, limit: number, unit: CfsCheck["unit"], at: string, how: string) => list.sum(key, label, v, limit, at, how, unit);
  const atLeast = (key: string, label: string, v: number, limit: number, at: string, how: string) => list.checks.push({ key, label, status: v >= limit - 1e-6 ? "ok" : "over", demand: v, capacity: limit, unit: "in", ratio: limit / v, clause: at, how });

  // What the table's rows were tested with.
  const shape = Math.max(...segments.map((w) => h / w));
  const ceiling = Math.min(b.table.maxAspect, b.material === "gypsum" ? 2 : b.material === "fiberboard" ? 1 : 4);
  atMost("aspect", two ? "Tallest full-height length, height over length" : "Height over length", shape, ceiling, "1", chapter("3.1", "B5.2.1"), `the limit of ${b.table.table}, ${b.table.row}`);
  atLeast("length", "Shortest sheathed length", Math.min(...segments) * 12, 24, chapter("3.1", "B5.2.1.1"), "24 in at least");
  const limits = chapter("4.1.1", "B5.2.2.3.1");
  atLeast("stud_web", "Stud web", stud.shape.depthIn, 3.5, limits, "3-1/2 in at least");
  atLeast("stud_flange", "Stud flange", stud.shape.flangeIn, 1.625, limits, "1-5/8 in at least");
  atLeast("stud_lip", "Stud lip", stud.shape.lipIn, 0.375, limits, "3/8 in at least");
  atLeast("track_flange", "Track flange", track.shape.flangeIn, 1.25, limits, "1-1/4 in at least");
  const thin = Math.min(stud.shape.mils, track.shape.mils);
  list.checks.push({ key: "framing_mils", label: "Framing thickness, mils", status: thin >= b.table.minMils ? "ok" : "over", demand: thin, capacity: b.table.minMils, unit: "1", ratio: b.table.minMils / thin, clause: limits, how: `what ${b.table.row} calls for` });
  // Grade 33 to 43 mils and Grade 50 from 54: other steel was not tested.
  const grade = thin >= 54 ? 50 : 33;
  list.checks.push({ key: "framing_grade", label: "Framing yield strength", status: f.fyKsi >= grade ? "ok" : "over", demand: f.fyKsi, capacity: grade, unit: "1", ratio: grade / f.fyKsi, clause: limits, how: `Grade ${grade} Type H for ${thin} mil steel` });
  atMost("stud_spacing", "Stud spacing", f.spacingIn, 24, "in", limits, "24 in at most");
  if (two) {
    atLeast("screw_spacing", "Edge screw spacing the strength is read at", b.edgeScrewIn, 4, chapter("4.2.1", "B5.2.1.2"), "a Type II wall uses the strength at 4 in or more");
    atMost("type_two_height", "Height of a Type II wall", h * 12, 240, "in", chapter("4.2.1", "B5.2.1.2"), "20 ft at most");
  }

  const slim = (w: number) => (h / w > 2 ? (2 * w) / h : 1);
  const unblocked = b.blocked ? 1 : b.material === "steel" ? 0.7 : 0.35;
  const ca = two ? cfsOpeningFactor(sheathed / i.lengthFt, (i.openingHeightFt ?? 0) / h) : 1;
  const perFoot = b.nominalPlf * b.faces * unblocked;
  const nominal = ca * perFoot * segments.reduce((a, w) => a + w * slim(w), 0);
  const [omega, phi] = seismic ? [2.5, 0.6] : [2, 0.65];
  const parts = [`${b.nominalPlf} lb/ft from ${b.table.document}, ${b.table.table}, ${b.table.row}`, b.faces === 2 ? "both faces" : "", unblocked < 1 ? `times ${unblocked} unblocked` : "", segments.some((w) => slim(w) < 1) ? "less for shapes over 2 to 1" : "", two ? `opening factor ${ca.toFixed(3)}` : ""].filter(Boolean);
  list.sum("wall_shear", "Wall shear", i.shearLb, i.method === "ASD" ? nominal / omega : nominal * phi, chapter("3.2", "B5.2.3"), `${parts.join(", ")}, ${i.method === "ASD" ? `omega ${omega}` : `phi ${phi}`}`, "lbf");

  // Everything but the sheathing holds what the sheathing can deliver.
  const counted = seismic && !board && i.finish ? sheathedWallExpected(b.nominalPlf, b.nominalPlf * unblocked * ca * Math.min(...segments.map(slim)), i.finish) : null;
  const expected = seismic ? nominal * (board ? 1.5 : counted?.factor ?? 1.8) : null;
  const V = expected === null ? i.shearLb : i.overstrength ? Math.min(expected, i.shearLb * i.overstrength.factor) : expected;
  const why = expected === null ? "from the stated shear" : V < expected ? `the load times ${i.overstrength?.factor ?? 1} (${i.overstrength?.source ?? ""})` : counted ? `the wall's expected strength, ${counted.factor.toFixed(3)} times nominal with its finish` : "the wall's expected strength";
  const rest = chapter(two ? "4.2.2" : "4.1.2", "B5.2.4");
  const unit = V / (ca * sheathed);
  const lift = unit * h;
  const turning = lift + (i.above?.overturningLb ?? 0);
  const compression = turning + i.chord.gravityLb;
  const uplift = Math.max(0, turning - i.chord.leastGravityLb);
  const c = checkCfsMember({
    ...(edition === "2020" ? { edition } : {}), designation: i.chord.designation, ...(i.chord.dimensions ? { dimensions: i.chord.dimensions } : {}), count: i.chord.count, fyKsi: i.chord.fyKsi, fuKsi: i.chord.fuKsi, materialSource: i.chord.materialSource, method: i.method, lengthFt: h, lyIn: i.chord.lyIn, ltIn: i.chord.ltIn,
    bracingSource: i.chord.bracingSource, flangeBraced: false, axialLb: compression, uniformPlf: 0, momentLbFt: 0, combination: i.combination, loadSource: i.loadSource, ...(i.chord.hole ? { hole: i.chord.hole } : {}), ...(i.chord.end ? { end: i.chord.end } : {}),
  });
  if ("refused" in c) return { refused: `Chord: ${c.refused}` };
  for (const x of c.checks) list.checks.push({ ...x, key: `chord_${x.key}`, label: `Chord: ${x.label.toLowerCase()}` });
  if (uplift > 0) {
    if (i.holdDown) list.sum("hold_down", "Hold-down and its anchor", uplift, i.holdDown.availableLb, rest, `as stated by ${i.holdDown.source}, for ${why}`, "lbf");
    else list.open("hold_down", "Hold-down and its anchor", "State the hold-down's strength and stretch.", rest, uplift);
  }
  const along = two ? unit * sheathed : V;
  if (i.shearAnchorage) list.sum("shear_anchorage", "Track shear anchorage", along, i.shearAnchorage.availableLb, rest, `as stated by ${i.shearAnchorage.source}, for ${why}`, "lbf");
  else list.open("shear_anchorage", "Track shear anchorage", "State the strength of the track's anchorage.", rest, along);
  if (i.collector) list.sum("collector", "Collector at one end", along * i.collector.share, i.collector.availableLb, rest, `${Math.round(i.collector.share * 100)}% of the wall's shear, as stated by ${i.collector.source}, for ${why}`, "lbf");
  else list.open("collector", "Collector", "State how much of the wall's shear arrives at one end, and the collector's strength.", rest);
  if (two) {
    if (i.anchorageUplift) list.sum("anchorage_uplift", "Uplift along the track, lb per ft", unit, i.anchorageUplift.availablePlf, chapter("4.2.2.3", "B5.2.4.3"), `as stated by ${i.anchorageUplift.source}, for ${why}`);
    else list.open("anchorage_uplift", "Uplift along the track between the ends", `State what the track's anchors hold: ${Math.round(unit)} lb per ft is needed.`, chapter("4.2.2.3", "B5.2.4.3"));
  }

  let deflection: number | null = null;
  const st = b.stiffness;
  const at = chapter("4.1.4", "B5.2.5");
  const no = two ? "The standards give no way to work out how far a Type II wall moves." : board ? "The standards give no equation for this sheathing. State its movement from a test or an analysis." : !b.blocked ? "The standards' equation is for blocked walls." : !st ? "State the sheathing's thickness and shear modulus." : (b.material === "steel") !== (st.panel === "steel") ? "The stiffness is stated for another material." : st.panel !== "steel" && !st.gKsi ? "State the panel's shear modulus." : st.panel === "steel" && !st.fyKsi ? "State the sheet's yield strength." : uplift > 0 && !i.holdDown ? "State the hold-down's stretch." : null;
  const seen = i.measured;
  if (seen && no && (two || board || !b.blocked)) {
    // A taller or shorter wall, or more shear, was not what was tested. A lighter load can only move it less.
    const off = Math.abs(seen.heightFt - h) > 0.01 || Math.abs(seen.lengthFt - i.lengthFt) > 0.01 ? `The movement stated is for a wall ${seen.heightFt} ft by ${seen.lengthFt} ft, and this one is ${h} ft by ${i.lengthFt} ft.`
      : seen.shearLb < i.shearLb ? `The movement stated is at ${Math.round(seen.shearLb)} lb, and the wall carries ${Math.round(i.shearLb)} lb.`
        : i.above ? "The movement stated is for a wall of one story, and another stands on this one."
        : !seen.withHoldDown && uplift > 0 && !i.holdDown ? "The movement stated leaves out the hold-down. State the hold-down's stretch." : null;
    if (off) list.open("drift", "Drift", `${off} ${no}`, "-", null, "in");
    else {
      deflection = seen.deflectionIn + (!seen.withHoldDown && uplift > 0 ? (h / i.lengthFt) * (i.holdDown?.stretchIn ?? 0) : 0);
      if (i.drift) list.sum("drift", "Drift", deflection * i.drift.amplify, i.drift.limitIn, "-", `not worked out: ${seen.source} gives ${seen.deflectionIn} in at ${Math.round(seen.shearLb)} lb${seen.withHoldDown ? ", hold-down included" : ", with the hold-down's stretch added"}, times ${i.drift.amplify}, against ${i.drift.source}`, "in");
      else list.open("drift", "Drift", "State the drift limit and its amplification.", "-", deflection, "in");
    }
  } else if (no || !st) list.open("drift", "Drift", no ?? "State the sheathing's stiffness.", at, null, "in", two || board ? "unsupported" : "not_checked");
  else {
    const [H, B] = [h * 12, i.lengthFt * 12];
    const v = i.shearLb / B;
    const face = v / b.faces;
    const t = st.thicknessIn;
    const metal = st.panel === "steel";
    const beta = metal ? 29.12 * (t / 0.018) : st.panel === "osb" ? 55 : 67.5;
    const rho = metal ? 0.075 * (t / 0.018) : st.panel === "osb" ? 1.05 : 1.85;
    const [w1, w2, w3, w4] = [b.edgeScrewIn / 6, 0.033 / (stud.shape.mils / 1000), Math.sqrt(H / B / 2), metal ? Math.sqrt(33 / (st.fyKsi ?? 33)) : 1];
    const area = cfsGross(chord.shape).areaIn2 * i.chord.count;
    deflection = (2 * v * H ** 3) / (3 * CFS_E * 1000 * area * B) + (w1 * w2 * face * H) / (rho * (metal ? CFS_G : st.gKsi ?? 0) * 1000 * t) + w1 ** 1.25 * w2 * w3 * w4 * (face / beta) ** 2 + chordsFromAbove(i.above?.overturningLb, H, area, B) + (H / B) * (uplift > 0 ? i.holdDown?.stretchIn ?? 0 : 0);
    if (i.drift) list.sum("drift", "Drift", deflection * i.drift.amplify, i.drift.limitIn, at, `chords, sheathing, its screws and the hold-down, times ${i.drift.amplify}, against ${i.drift.source}`, "in");
    else list.open("drift", "Drift", "State the drift limit and its amplification.", at, deflection, "in");
  }
  if (i.sway || edition === "2020") list.checks.push(swayCheck(i.sway, { firstOrderLb: stated.shearLb, shearLb: i.shearLb, left: 1, over: false }));
  const external = [
    "The table's own strength, and that its row is the wall that is built. Compare both with the standard.",
    "The diaphragm, and the foundation under the hold-downs and the track.",
    STORIES,
    ...(seismic ? ["The system's R, Cd, overstrength factor, height limit and drift limit, from the building code.", ...(b.material === "steel" ? [`Stud blocking at the quarter points (S400-${year} E2.4.1.1(r)).`] : [])] : []),
    ...(segments.length === 1 ? ["Any opening inside this Type I length: force transfer around it is not worked out."] : []),
    ...(i.sway || edition === "2020" ? [] : ["What gravity adds to the shear as the building leans (P-Delta, S100 C1.2.1.1). It reaches the chords, hold-downs and anchors too. State a shear that has it, or its B2 (sway)."]),
    ...(i.sway?.kind === "factor" ? ["How the B2 was worked out: the whole story's gravity load, S100 C1.1.1.3's reduced stiffness, and this line of walls' own drift where the floor is flexible."] : []),
    ...(edition === "2020" ? ["A ledger, track or beam fastened to a chord so that it bends as the wall leans. The moment it brings is not in the chord's check."] : []),
    ...(counted && counted.factor > counted.asPrinted + 1e-9 ? [`How ${clause}.3.3 counts the finish on a wall weaker per foot than its table. As printed the factor is ${counted.asPrinted.toFixed(3)}. The finish is divided by this wall's own strength here, which gives ${counted.factor.toFixed(3)}.`] : []),
    ...(counted && two ? [`A note in ${clause}.4.2.2.1 says a Type II wall's expected strength is the load with overstrength, which ${clause}.3.3 no longer says. The lesser of the two is used, as the clause itself allows.`] : []),
    ...c.external,
  ];
  const elsewhere = new Set(c.checks.filter((x) => x.status === "not_checked" && i.chord.end?.kind === "connector").map((x) => `chord_${x.key}`));
  const complete = list.checks.every((x) => x.status === "ok" || x.status === "over" || elsewhere.has(x.key));
  return { edition, expected: counted, sway: i.sway ? { kind: i.sway.kind, b2: i.sway.kind === "not_required" ? null : i.sway.b2 ?? null, firstOrderShearLb: stated.shearLb, shearLb: i.shearLb } : null, checks: list.checks, complete, passes: complete && list.checks.every((x) => x.status !== "over"), nominalLb: nominal, expectedLb: expected, designShearLb: V, overturningLb: turning, chordCompressionLb: compression, upliftLb: uplift, unitShearPlf: unit, openingFactor: ca, deflectionIn: deflection, external };
}
