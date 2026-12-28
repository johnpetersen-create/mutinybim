// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, type UnitSystem } from "@permitzip/bim-kernel";
import { isComplete, type FramingFinding, type FramingOpeningInput } from "../wood-framing/wall-framing-members";
import { baseUnder, LEAST_CUT_HIGH_IN, lowest, meanTop, overHeight, topBeamRuns, topOver, topSlopes, topSteps, type MasonryShape } from "./masonry-profile";
import { common, courseLines, courseWithTop, cutOut, EPS, inside, LEAST_PIECE_IN, meets, splitRun, type HalfHighCourses, type Span } from "./masonry-coursing";
import { tieBars, type JunctionStatement, type MasonryJunction, type TeeTie } from "./masonry-junctions";
import { layJointReinforcement, type JointReinforcementBed, type JointReinforcementSpec } from "./masonry-joint-reinforcement";
import { placeMovementJoints, type JointObstacle, type MovementJointSpec, type PlacedJoint } from "./masonry-movement-joints";
import { CELL_IN, cellSize, COURSE_IN, HALF_COURSE_IN, hookLengthIn, rebarOf, type MasonryUnit, type MasonryUnitKind } from "./masonry-units";

/**
 * Lays one straight masonry wall in running bond, in the wall's own frame:
 * u along it from its start point, v across it from its centre, z up from its
 * base. Units, bars, grout and anchors, each with a key that stays with its
 * place in the wall. Nothing is chosen here: a lintel, a bond beam or a bar
 * the engineer did not state is left out and said.
 *
 * Cells stand on one 8 in grid from the wall's first face, so they line up
 * from course to course. An opening off the grid gets cut units, never a
 * shifted bond. Lengths in and out are mm; the work is in inches.
 */

const IN = 25.4;

export interface MasonryBars { readonly size: number; readonly count: number }
export type MasonryLintel =
  | { readonly type?: "masonry" | undefined; readonly courses: number; readonly bearingIn: number; readonly bars: MasonryBars; /** From the lintel's top to its bars. */ readonly barDepthIn?: number | undefined; readonly hooked?: boolean | undefined; readonly stirrups?: { readonly size: number; readonly spacingIn: number; readonly topBars: MasonryBars } | undefined }
  | { readonly type: "precast"; readonly courses: number; readonly bearingIn: number; readonly product: string; readonly source: string; readonly capacityPlf?: number | undefined; readonly weightPlf?: number | undefined };
export interface MasonryLayout {
  readonly unit: MasonryUnit;
  readonly jointIn: number;
  readonly grout: "solid" | "partial";
  readonly vertical?: { readonly size: number; readonly spacingIn: number; readonly coverIn: number } | undefined;
  /** Grouted cells with a bar beside each opening. */
  readonly jambCells: number;
  readonly bondBeams: readonly { readonly at: "top" | number; readonly bars: MasonryBars }[];
  readonly lintel?: MasonryLintel | undefined;
  readonly openings: Readonly<Record<string, { readonly lintel?: MasonryLintel | undefined; /** What the drawings call it: L1. */ readonly lintelMark?: string | undefined; readonly skip?: boolean | undefined }>>;
  readonly cornerBars?: { readonly legIn: number } | undefined;
  readonly dowels?: { readonly size: number; readonly embedIn: number; readonly projectIn: number; readonly hooked?: boolean | undefined } | undefined;
  readonly anchors?: { readonly diameterIn: number; readonly spacingIn: number; readonly embedIn: number; readonly projectIn: number; readonly endIn: number } | undefined;
  /** The lap stated, inches. */
  readonly lapIn?: number | undefined;
  readonly movementJoints?: MovementJointSpec | undefined;
  /** "stack": every course starts alike, so the head joints line up. */
  readonly bond?: "running" | "stack" | undefined;
  readonly jointReinforcement?: JointReinforcementSpec | undefined;
  /** Courses laid in 4 in units, to reach a height or an opening's head between 8 in lines. */
  readonly halfHigh?: HalfHighCourses | undefined;
}

export type MasonryEnd =
  | { readonly kind: "free" }
  /** Another masonry wall at a right-angled corner. Each course, one of the two runs through; `leads`: this one does on the first course and owns the shared cell. */
  | { readonly kind: "corner"; readonly otherId: string; readonly otherThicknessIn: number; readonly leads: boolean; /** Courses the other wall has. Over them this wall runs to the corner on every course. */ readonly otherCourses?: number;
      /** Which face of this wall the other one runs away from, and the courses its bond beams are in: what bent bars there have to reach. */
      readonly side?: 1 | -1; readonly otherBeams?: readonly number[]; /** The owner states bent bars there. */ readonly bent?: boolean; /** Only where the other wall's standing bars are larger than this one's. */ readonly otherBarIn?: number;
      /** Kept apart by an open joint this wide: the wall that leads runs to the corner on every course and the other stops short of it. */ readonly apartIn?: number;
      /** Both walls in stack bond: they meet at a head joint and no unit laps the corner. */ readonly butt?: true }
  /** Runs on over the end of a wall that isn't masonry, to its far face. */
  | { readonly kind: "over"; readonly otherId: string; readonly extendIn: number }
  /** Stops at the face of a wall that runs past, with a joint when that wall is masonry. */
  | { readonly kind: "stop"; readonly otherId: string; readonly trimIn: number; readonly joint: boolean; /** The open joint left there in place of mortar. */ readonly gapIn?: number; readonly tie?: TeeTie; /** In line with the other one, which lays the open joint between the two. */ readonly inLine?: true }
  | { readonly kind: "unsupported"; readonly reason: string };

export interface MasonryBox { readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number; readonly z0: number; readonly z1: number }
export interface MasonryPiece extends MasonryBox {
  readonly key: string;
  readonly kind: MasonryUnitKind;
  /** What a cut piece is cut from. */
  readonly cutFrom?: "half" | "stretcher";
  readonly course: number;
  readonly lengthIn: number;
  /** Only on a unit that isn't 8 in high with its joint. */
  readonly nominalHighIn?: number;
  /** The line of a top cut to the wall's slope or step, mm along the wall and over its base, and a mark that says its size. */
  readonly rake?: readonly (readonly [number, number])[];
  readonly cutMark?: string;
  /** Its webs are cut down for a bond beam or lintel, so its core is one grouted trough. */
  readonly trough: boolean;
}
export type MasonryBarRole = "vertical" | "jamb" | "end" | "corner" | "bond_beam" | "corner_bar" | "tie_bar" | "lintel" | "stirrup" | "dowel" | "anchor";
export interface MasonryBar extends MasonryBox { readonly key: string; readonly role: MasonryBarRole; readonly size: number | null; readonly lengthIn: number; readonly openingId?: string; /** The rest of a bent bar, past the box above. */ readonly legs?: readonly MasonryBox[] }
export interface MasonryGrout extends MasonryBox { readonly key: string; readonly kind: "cell" | "course"; readonly ft3: number }
export interface MasonryLintelPlace {
  /** `mark` is the opening's; `lintelMark` the lintel's own, there once stated. */
  readonly openingId: string; readonly mark: string; readonly lintelMark?: string; readonly u0: number; readonly u1: number; readonly z0: number; readonly z1: number;
  readonly clearIn: number; readonly depthIn: number; readonly barDepthIn: number; readonly bearingIn: readonly [number, number]; /** Of that bearing, how much stands on grouted cells. */ readonly groutedIn: readonly [number, number];
  /** Null for a precast lintel: its bars are its maker's. */
  readonly bars: MasonryBars | null; readonly inBondBeam: boolean; readonly made: MasonryLintel;
}
export interface MasonryBondBeamPlace { readonly key: string; readonly course: number; readonly bars: MasonryBars; /** Lengths of masonry its bars are bonded in. A movement joint ends one, even where the bars run through it. */ readonly runs: readonly (readonly [number, number])[]; readonly continuous: boolean; /** Broken by an opening or a precast lintel, apart from movement joints. */ readonly broken: boolean }
/** A joint left open the height of the wall. */
export interface MasonryJoint extends MasonryBox { readonly key: string; /** "isolation": between this wall's end and the wall it is kept apart from. */ readonly kind: "movement" | "isolation"; readonly otherId?: string; readonly widthIn: number; readonly beamBars: "cut" | "through" }
/** Something laid in the wall that is not a unit, grout or a bar. */
export interface MasonryPart extends MasonryBox { readonly key: string; readonly kind: "sleeve" | "joint_reinforcement"; readonly lengthIn: number }
export interface MasonryWallInputs {
  readonly lengthMm: number; readonly heightMm: number; readonly thicknessMm: number;
  readonly openings: readonly FramingOpeningInput[];
  readonly start: MasonryEnd; readonly end: MasonryEnd;
  readonly tees: readonly { readonly otherId: string; readonly atMm: number; readonly masonry: boolean; readonly thicknessMm?: number; /** The wall that ends here lays bent bars into this one. */ readonly tied?: boolean; /** It is kept apart from this one by a joint laid with it: how, in the engineer's words. */ readonly isolated?: string }[];
  /** Lengths of the base that something established carries, mm. A dowel is laid only there. Left out: the whole base. */
  readonly baseRuns?: readonly (readonly [number, number])[];
  /** Lengths of the top with a plate on them, mm. Left out: the whole top. */
  readonly plateRuns?: readonly (readonly [number, number])[];
  /** How each junction is made, by the other wall's id. One left out is reported as open. */
  readonly junctions?: Readonly<Record<string, JunctionStatement>>;
  /** A stepped base, or a stepped or sloped top. The height is then from the lowest base to the highest top. */
  readonly shape?: MasonryShape | undefined;
  readonly layout: MasonryLayout;
  readonly unitSystem?: UnitSystem;
}
export interface MasonryWallResult {
  readonly units: readonly MasonryPiece[];
  readonly bars: readonly MasonryBar[];
  readonly grout: readonly MasonryGrout[];
  readonly lintels: readonly MasonryLintelPlace[];
  readonly bondBeams: readonly MasonryBondBeamPlace[];
  readonly joints: readonly MasonryJoint[];
  readonly junctions: readonly MasonryJunction[];
  readonly parts: readonly MasonryPart[];
  readonly jointReinforcement: readonly JointReinforcementBed[];
  /** Bed and head joints on the face shells, net. */
  readonly mortarFt3: number;
  readonly courses: number;
  /** Every bed line over the base, inches: one more than there are courses. */
  readonly courseLinesIn: readonly number[];
  /** Its base steps, or its top steps or slopes. */
  readonly shaped: boolean;
  /** That shape, inches from the wall's start point and over its lowest base. */
  readonly shape?: MasonryShape;
  readonly findings: readonly FramingFinding[];
  readonly complete: boolean;
  /** Both faces' ends, from the wall's start point. */
  readonly startMm: number; readonly endMm: number;
}

/** Clear of a horizontal bar's end to the masonry's end. */
export const BAR_END_COVER_IN = 1.5;

/** How far past its end point a wall runs, on a course where it leads and one where it doesn't. */
export function endReach(e: MasonryEnd, J: number): { readonly lead: number; readonly follow: number } {
  if (e.kind === "corner") {
    const half = e.otherThicknessIn / 2;
    if (e.apartIn !== undefined) { const out = e.leads ? half : -half - e.apartIn; return { lead: out, follow: out }; }
    if (e.butt) { const out = e.leads ? half : -half - J; return { lead: out, follow: out }; }
    return { lead: half, follow: -half - J };
  }
  const out = e.kind === "over" ? e.extendIn : e.kind === "stop" ? -e.trimIn - (e.gapIn ?? (e.joint ? J : 0)) : 0;
  return { lead: out, follow: out };
}

export function layMasonryWall(input: MasonryWallInputs): MasonryWallResult {
  const { layout: l } = input;
  const say = (inches: number) => fineLengthText(inches * IN, input.unitSystem ?? "imperial");
  const findings: FramingFinding[] = [];
  const J = l.jointIn;
  const t = l.unit.nominalThicknessIn - 0.375;
  const shell = l.unit.faceShellIn;
  const cell = cellSize(l.unit, J);
  const none = (code: string, message: string): MasonryWallResult => ({ units: [], bars: [], grout: [], lintels: [], bondBeams: [], joints: [], junctions: [], parts: [], jointReinforcement: [], mortarFt3: 0, courses: 0, courseLinesIn: [], shaped: false, findings: [...findings, { code, severity: "error", message }], complete: false, startMm: 0, endMm: 0 });

  const thick = input.thicknessMm / IN;
  if (thick < t - 0.05) return none("too-thin", `The wall is ${say(thick)} thick and a ${l.unit.nominalThicknessIn} in unit is ${say(t)}. Not laid.`);
  if (thick > t + 0.05) findings.push({ code: "thickness", severity: "warning", message: `The wall is ${say(thick)} thick and its units are ${say(t)}. They are laid on its centre line: check which face they should follow.` });

  // The faces the wall runs between, on a course where it leads and one where it doesn't.
  const endOf = (which: "start" | "end"): { lead: number; follow: number } => {
    const e = input[which];
    if (e.kind === "unsupported") findings.push({ code: `end-${which}`, severity: "warning", incomplete: true, subject: which, message: `The wall's ${which} is laid to its end point only: ${e.reason}.` });
    return endReach(e, J);
  };
  const [so, eo] = [endOf("start"), endOf("end")];
  const len = input.lengthMm / IN;
  const [first, last] = [-so.lead, len + eo.lead];
  if (last - first < 16) return none("too-short", `The wall is ${say(last - first)} long over its faces: at least one whole unit is needed. Not laid.`);

  const height = input.heightMm / IN;
  const { lines: whole, unplaced: noHalf } = courseLines(height, l.halfHigh);
  // Its top carried on level past each end, and one more course where the highest part takes a cut one.
  const shape = input.shape, FAR = 1e5;
  const top: readonly Span[] | null = shape ? [[-FAR, shape.top[0]?.[1] ?? 0], ...shape.top, [FAR, shape.top[shape.top.length - 1]?.[1] ?? 0]] : null;
  const over = height - (whole[whole.length - 1] ?? 0);
  const lines = top && over >= J + LEAST_CUT_HIGH_IN - EPS ? [...whole, (whole[whole.length - 1] ?? 0) + COURSE_IN] : whole;
  const courses = lines.length - 1;
  /** The bed line under course k, carried on in whole courses over the top. */
  const Z = (k: number): number => lines[k] ?? (lines[courses] ?? 0) + (k - courses) * COURSE_IN;
  const halfHigh = (k: number) => Z(k + 1) - Z(k) < COURSE_IN - EPS;
  if (courses < 1) return none("too-low", `The wall is ${say(height)} high: not one course. Not laid.`);
  for (const at of noHalf) findings.push({ code: "half-high-place", severity: "error", subject: `half:${at}`, message: at === "top" ? `No half-high course fits under the wall's top at ${say(height)}: whole courses reach ${say(Z(courses))}.` : `A half-high course with its top at ${say(at)} does not stand on a bed line of the courses under it.` });
  const left = height - Z(courses);
  if (!shape && left > 0.05) findings.push({ code: "off-course", severity: "warning", incomplete: true, message: `The wall is ${say(height)} high: ${courses} courses leave ${say(left)} at the top with nothing laid. Change the height or detail it.${left > HALF_COURSE_IN - 0.05 ? " A half-high course would take 4 in of it." : ""}` });
  const off = (last - first + J) % CELL_IN;
  if (Math.min(off, CELL_IN - off) > 0.13) findings.push({ code: "off-module", severity: "info", message: `The wall is ${say(last - first)} long over its faces, off the 8 in module: units are cut at its end.` });

  // Where the wall steps: what is footing or ground in a course, and where the top leaves room for it.
  const bases = (shape?.base ?? []).map((b) => ({ ...b, k: lines.findIndex((z) => Math.abs(z - b.zIn) < 0.1) }));
  const offLine = bases.find((b) => b.k < 0);
  if (offLine) return none("step-course", `The base steps to ${say(offLine.zIn)} over its lowest part, which is not a course line. Step it by whole courses. Not laid.`);
  const ground = (k: number): Span[] => bases.filter((b) => b.k > k).map((b): Span => [b.from - J, b.to + J]);
  const roomIn = (k: number): readonly Span[] => (top ? overHeight(top, Z(k) + J + LEAST_CUT_HIGH_IN) : [[-FAR, FAR]]);
  /** The lowest the top comes over a length, no more than the wall's own height. */
  const lowOver = (span: Span): number => (top ? lowest(topOver(top, span, height)) : height);
  const flatTop = !top || top.every(([, z]) => Math.abs(z - height) < 0.05);
  for (const b of bases) if (Number.isFinite(b.from)) {
    const at = (((b.from - first) % CELL_IN) + CELL_IN) % CELL_IN;
    if (Math.min(at, CELL_IN - at) > 0.13) findings.push({ code: "step-off-module", severity: "warning", subject: `step:${Math.round(b.from)}`, message: `The base steps ${say(b.from - first)} from the wall's first face, off the 8 in module: units are cut there and a cell stands over the step's face.` });
  }
  if (top) {
    const wedges = Array.from({ length: courses }, (_, k) => overHeight(top, Z(k) + 0.05).reduce((n, [a, b]) => n + cutOut([[Math.max(a, first), Math.min(b, last)]], roomIn(k)).filter(([x, y]) => y - x > 0.1).length, 0)).reduce((a, b) => a + b, 0);
    if (wedges) findings.push({ code: "top-wedge", severity: "warning", message: `${wedges} place${wedges > 1 ? "s" : ""} along the top ${wedges > 1 ? "are" : "is"} less than ${say(LEAST_CUT_HIGH_IN)} high over a joint, too thin for a cut unit. Nothing is laid there: say how the top is made up.` });
  }

  // Openings, and what each states.
  const openings: { o: FramingOpeningInput; span: Span; z: Span }[] = [];
  for (const o of input.openings) {
    const span: Span = [(o.centerMm - o.widthMm / 2) / IN, (o.centerMm + o.widthMm / 2) / IN];
    const z: Span = [o.sillMm / IN, (o.sillMm + o.heightMm) / IN];
    if (span[0] < first + LEAST_PIECE_IN || span[1] > last - LEAST_PIECE_IN || z[1] > lowOver(span) + 0.05) {
      findings.push({ code: "opening-outside", severity: "error", openingId: o.id, message: `Opening ${o.mark || o.id} reaches past the wall: no masonry is left beside or over it.` });
    }
    if (ground(Math.max(0, lines.findIndex((x) => x > z[0] + J + 0.05) - 1)).some((g) => meets(g, span, J + EPS))) findings.push({ code: "opening-ground", severity: "error", openingId: o.id, message: `Opening ${o.mark || o.id} starts under the step in the wall's base.` });
    if (o.sillDefaulted && o.type !== "door") findings.push({ code: "sill-default", severity: "info", openingId: o.id, message: `Opening ${o.mark || o.id} states no sill: the model's default is used.` });
    openings.push({ o, span, z });
  }
  for (const [i, a] of openings.entries()) for (const b of openings.slice(i + 1)) {
    if (a.span[0] < b.span[1] - EPS && b.span[0] < a.span[1] - EPS && a.z[0] < b.z[1] - EPS && b.z[0] < a.z[1] - EPS) findings.push({ code: "openings-overlap", severity: "error", openingId: b.o.id, message: `Openings ${a.o.mark || a.o.id} and ${b.o.mark || b.o.id} overlap.` });
  }
  const zOf = (k: number): Span => [Z(k), Z(k + 1)];
  /** The openings a course's units meet. A sill or head within a joint of the course line is on it. */
  const inCourse = (k: number) => openings.filter(({ z }) => z[0] < zOf(k)[1] - J - 0.05 && z[1] > zOf(k)[0] + J + 0.05);

  // Lintels first: which courses they take over each opening.
  const lintels: MasonryLintelPlace[] = [];
  const beamCourse = (at: "top" | number) => (at === "top" ? courses - 1 : courseWithTop(lines, at));
  const beamAt = new Map<number, MasonryBars>();
  /** Where a beam at an uneven top runs, by course. A course not in it has its beam wherever the course stands whole. */
  const beamOver = new Map<number, Span[]>();
  for (const b of l.bondBeams) {
    if (b.at === "top" && top && !flatTop) {
      const steps = topBeamRuns({ top, lines, first, last, jointIn: J, lapIn: l.lapIn });
      for (const s of steps.runs) {
        if (halfHigh(s.k) || beamAt.has(s.k) && !beamOver.has(s.k)) { findings.push({ code: "beam-twice", severity: "error", subject: String(s.k), message: `The bond beam along the top falls in course ${s.k + 1}, which ${halfHigh(s.k) ? "is half-high" : "has a bond beam of its own"}.` }); continue; }
        beamAt.set(s.k, b.bars);
        beamOver.set(s.k, [...(beamOver.get(s.k) ?? []), s.on]);
      }
      if (steps.lapped) findings.push({ code: "beam-steps", severity: "info", message: `The bond beam at the top steps with it in ${steps.runs.length} lengths. Where it steps by one course the lower bars run on ${say(l.lapIn ?? 0)} under the higher ones, 8 in apart. A lap that doesn't touch has limits of its own: check them.` });
      if (steps.untied) findings.push({ code: "beam-untied", severity: "warning", incomplete: true, message: `The bond beam at the top steps at ${steps.untied} place${steps.untied > 1 ? "s" : ""} with nothing tying its lengths: ${l.lapIn === undefined ? "no lapIn is stated for its lower bars to run on by" : "the step is more than one course, or the length past it is shorter than the lap"}. Show how the bars carry on there.` });
      continue;
    }
    const k = beamCourse(b.at);
    if (typeof b.at === "number" && k < 0) { findings.push({ code: "beam-height", severity: "error", subject: String(b.at), message: `A bond beam with its top at ${say(b.at)} is not a course of this wall.` }); continue; }
    if (halfHigh(k)) { findings.push({ code: "beam-half-high", severity: "error", subject: String(k), message: `A bond beam is stated in course ${k + 1}, which is half-high. State it in a full course.` }); continue; }
    if (beamAt.has(k)) { findings.push({ code: "beam-twice", severity: "error", subject: String(k), message: `Two bond beams are stated in course ${k + 1}.` }); continue; }
    beamAt.set(k, b.bars);
  }
  const lintelAt = new Map<number, Span[]>();
  /** Precast pieces: whole, so no unit, grout or cell passes through them. */
  const precastAt = new Map<number, Span[]>();
  for (const { o, span, z } of openings) {
    const own = l.openings[o.id];
    const name = o.mark || o.id;
    if (own?.skip || z[1] >= lowOver(span) - 0.05) {
      if (z[1] >= lowOver(span) - 0.05) findings.push({ code: "opening-to-top", severity: "warning", incomplete: true, openingId: o.id, message: `Opening ${name} runs to the top of the masonry: what carries over it belongs to the wall above. Verify that detail.` });
      else findings.push({ code: "lintel-skipped", severity: "warning", incomplete: true, openingId: o.id, message: `Opening ${name} has no lintel, as stated. What carries the masonry over it is not in this wall.` });
      continue;
    }
    const s = own?.lintel ?? l.lintel;
    if (!s) { findings.push({ code: "no-lintel", severity: "warning", incomplete: true, openingId: o.id, message: `Opening ${name} has masonry over it and no lintel is stated.` }); continue; }
    let k0 = 0;
    while (Z(k0) < z[1] - J - 0.05) k0++;
    const gap = Z(k0) - z[1];
    if (gap > J + 0.05) findings.push({ code: "head-off-course", severity: "warning", incomplete: true, openingId: o.id, message: `Opening ${name}'s head is ${say(gap)} under a course line. The lintel is laid on the next course and the gap is left open.${Math.abs(gap - HALF_COURSE_IN) < J + 0.05 ? " A half-high course under the head would close it." : ""}` });
    const u0 = Math.max(first, span[0] - s.bearingIn), u1 = Math.min(last, span[1] + s.bearingIn);
    if (k0 + s.courses > courses) { findings.push({ code: "lintel-high", severity: "error", openingId: o.id, message: `The lintel over ${name} needs ${s.courses} courses and ${courses - k0} are left under the top of the wall.` }); continue; }
    if (lowOver([u0, u1]) < Z(k0 + s.courses) - 0.05) { findings.push({ code: "lintel-high", severity: "error", openingId: o.id, message: `The top of the wall comes down into the lintel over ${name} or its bearing.` }); continue; }
    if (ground(k0).some((g) => meets(g, [u0, u1], J + EPS))) { findings.push({ code: "lintel-step", severity: "error", openingId: o.id, message: `The lintel over ${name} bears where the base steps up over it.` }); continue; }
    if (u0 > span[0] - s.bearingIn + EPS || u1 < span[1] + s.bearingIn - EPS) findings.push({ code: "lintel-bearing", severity: "error", openingId: o.id, message: `The lintel over ${name} has only ${say(Math.min(span[0] - u0, u1 - span[1]))} of wall to bear on; ${say(s.bearingIn)} is stated.` });
    for (const other of openings) if (other.o.id !== o.id && other.span[0] < u1 - EPS && other.span[1] > u0 + EPS && other.z[0] < Z(k0 + s.courses) - EPS && other.z[1] > Z(k0) - COURSE_IN + EPS) {
      findings.push({ code: "lintel-meets-opening", severity: "error", openingId: o.id, message: `The lintel over ${name} bears where opening ${other.o.mark || other.o.id} is.` });
    }
    const clash = lintels.find((p) => p.z0 / IN < Z(k0 + s.courses) && p.z1 / IN > Z(k0) + J && p.u0 / IN < u1 - EPS && p.u1 / IN > u0 + EPS);
    if (clash) findings.push({ code: "lintels-overlap", severity: "error", openingId: o.id, message: `The lintels over ${clash.mark} and ${name} need the same bearing: the pier between them is ${say(Math.max(0, span[0] > clash.u1 / IN - clash.bearingIn[1] ? span[0] - (clash.u1 / IN - clash.bearingIn[1]) : clash.u0 / IN + clash.bearingIn[0] - span[1]))} wide. Run one lintel over both, or widen it.` });
    if (Array.from({ length: s.courses }, (_, i) => k0 + i).some(halfHigh)) { findings.push({ code: "lintel-half-high", severity: "error", openingId: o.id, message: `The lintel over ${name} would take a half-high course. Put that course under the opening's head, or over the lintel.` }); continue; }
    const depth = Z(k0 + s.courses) - Z(k0) - J;
    lintels.push({
      openingId: o.id, mark: name, ...(own?.lintelMark ? { lintelMark: own.lintelMark } : {}), u0: u0 * IN, u1: u1 * IN, z0: (Z(k0) + J) * IN, z1: Z(k0 + s.courses) * IN, clearIn: span[1] - span[0], depthIn: depth, barDepthIn: s.type === "precast" ? 0 : s.barDepthIn ?? depth - 2.5,
      bearingIn: [span[0] - u0, u1 - span[1]], groutedIn: [0, 0], bars: s.type === "precast" ? null : s.bars, made: s, inBondBeam: Array.from({ length: s.courses }, (_, i) => k0 + i).some((k) => beamAt.has(k)),
    });
    for (let k = k0; k < k0 + s.courses; k++) { const into = s.type === "precast" ? precastAt : lintelAt; into.set(k, [...(into.get(k) ?? []), [u0, u1]]); }
  }

  if (lintels.some((p) => p.lintelMark)) for (const p of lintels) if (!p.lintelMark) findings.push({ code: "lintel-unmarked", severity: "info", openingId: p.openingId, message: `The lintel over ${p.mark} has no mark, and others in this wall do.` });

  // Movement joints, clear of what they must not cut.
  const spec = l.movementJoints;
  const obstacles: JointObstacle[] = spec ? [
    ...openings.map(({ o, span }) => ({ span, what: `opening ${o.mark || o.id}` })), ...lintels.map((p) => ({ span: [p.u0 / IN, p.u1 / IN] as const, what: `the lintel over ${p.mark} or its bearing` })),
    ...input.tees.map((x) => ({ span: [x.atMm / IN - (x.thicknessMm ?? 2 * CELL_IN * IN) / 2 / IN - J, x.atMm / IN + (x.thicknessMm ?? 2 * CELL_IN * IN) / 2 / IN + J] as const, what: `the junction with wall ${x.otherId}` })),
  ] : [];
  const placed: readonly PlacedJoint[] = spec ? placeMovementJoints({ spec, face: [first, last], heightIn: shape ? Math.min(...shape.base.flatMap((b) => { const on: Span = [Math.max(b.from, first), Math.min(b.to, last)]; return on[1] > on[0] ? [lowOver(on) - b.zIn] : []; })) : height, jointIn: J, obstacles, say, findings }) : [];
  const jointSpans = placed.map((p) => p.span);

  // Units, course by course.
  const units: MasonryPiece[] = [];
  let mortarIn3 = 0;
  const courseRuns: Span[][] = [];
  /** Where a course stands whole, for a bond beam. */
  const wholeRuns: Span[][] = [];
  /** Turn about with the other wall, course by course. */
  const interlocks = (e: MasonryEnd) => e.kind === "corner" && e.apartIn === undefined && !e.butt;
  const leads = (e: MasonryEnd, k: number) => e.kind !== "corner" || !interlocks(e) || k >= (e.otherCourses ?? Infinity) || (k % 2 === 0) === e.leads;
  const vHalf = t / 2;
  const beamHere = (k: number, u: number) => beamAt.has(k) && (beamOver.get(k)?.some((sp) => inside(u, sp)) ?? true);
  for (let k = 0; k < courses; k++) {
    const from = leads(input.start, k) ? -so.lead : -so.follow;
    const to = leads(input.end, k) ? len + eo.lead : len + eo.follow;
    const cuts = inCourse(k);
    const cut = cutOut([[from, to]], [...cuts.map((c) => c.span), ...(precastAt.get(k) ?? []).map(([a, b]): Span => [a - J, b + J]), ...jointSpans, ...ground(k)]);
    const runs = top ? common(cut, roomIn(k)).filter(([a, b]) => b - a >= LEAST_PIECE_IN) : cut;
    courseRuns.push(runs);
    const standing: [number, number][] = [];
    // A unit ends at a step in the top.
    const jumps = top ? topSteps(top).map((x) => (x.upAfter ? x.at : x.at + J)) : [];
    // A free end starts odd courses with a half; at a corner the other wall's unit does the same.
    const shift = input.start.kind === "corner" && interlocks(input.start) ? (input.start.leads ? k % 2 : (k + 1) % 2) : l.bond === "stack" ? 0 : k % 2;
    const u0k = first - (shift ? CELL_IN : 0);
    const spans = lintelAt.get(k) ?? [];
    for (const [s, e] of runs) {
      // Nominal pieces: each ends one joint past its unit.
      const pts = splitRun([s, e], { from: u0k, jointIn: J, each: spans, edges: new Set([...spans.flatMap(([a, b]) => [a, b + J]), ...jumps]) });
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1] ?? 0, b = (pts[i] ?? 0) - J;
        const long = b - a;
        if (long < 0.1) continue;
        if (long < LEAST_PIECE_IN - EPS) findings.push({ code: "sliver", severity: "warning", subject: `${k + 1}:${i}`, message: `Course ${k + 1} is left with a piece ${say(long)} long beside a lintel or an opening. Move the opening, or change the bearing.` });
        const mid = (a + b) / 2;
        const line = top ? topOver(top, [a, b], Z(k + 1)) : null;
        const raked = line !== null && lowest(line) < Z(k + 1) - 0.05;
        if (!raked) { const tail = standing[standing.length - 1]; if (tail && a - tail[1] < J + EPS && a > s + EPS) tail[1] = b; else standing.push([a, b]); }
        const inLintel = spans.some((sp) => inside(mid, sp));
        const whole = Math.abs(long - (16 - J)) < 0.05, half = Math.abs(long - (8 - J)) < 0.05;
        const exposed = Math.abs(a - s) < EPS || Math.abs(b - e) < EPS;
        const kind: MasonryUnitKind = raked ? "cut" : inLintel ? (whole || half ? "lintel" : "cut") : beamHere(k, mid) ? (whole || half ? "bond_beam" : "cut") : halfHigh(k) ? (whole || half ? "half_high" : "cut") : whole ? (exposed ? "corner" : "stretcher") : half ? "half" : "cut";
        units.push({
          // Named by its cell on the grid, so moving one opening renames only the units it touches.
          key: `u${k + 1}:${Math.round(((a - first) / CELL_IN) * 100) / 100}`, kind, ...(kind === "cut" ? { cutFrom: long < 8 - J ? "half" as const : "stretcher" as const } : {}), course: k + 1, lengthIn: long, ...(halfHigh(k) ? { nominalHighIn: HALF_COURSE_IN } : {}), trough: !raked && (inLintel || beamHere(k, mid)), ...(raked && line ? { rake: line.map(([u, z]) => [u * IN, z * IN] as const), cutMark: rakeMark(line, Z(k) + J) } : {}),
          u0: a * IN, u1: b * IN, v0: -vHalf * IN, v1: vHalf * IN, z0: (Z(k) + J) * IN, z1: (raked && line ? Math.max(...line.map(([, z]) => z)) : Z(k + 1)) * IN,
        });
        // The bed under it, and one head joint unless it ends at an opening or the wall's end.
        mortarIn3 += 2 * shell * J * (long + J) + (i < pts.length - 1 ? 2 * shell * J * ((raked && line ? line[line.length - 1]?.[1] ?? 0 : Z(k + 1)) - Z(k) - J) : 0);
      }
    }
    // A beam ends on a cell where the slope ends it, so a cell is grouted with the beam or by itself.
    const cellAt = (x: number, round: (n: number) => number) => first + round((x - first) / CELL_IN) * CELL_IN;
    wholeRuns.push(top ? standing.map(([a, b]): Span => [runs.some(([s]) => Math.abs(s - a) < EPS) ? a : cellAt(a - EPS, Math.ceil), runs.some(([, e]) => Math.abs(e - b) < EPS) ? b : cellAt(b + J + EPS, Math.floor) - J]).filter(([a, b]) => b - a > CELL_IN - J - EPS) : runs);
    const only = beamOver.get(k);
    if (only) wholeRuns[k] = common(wholeRuns[k] ?? [], only);
  }

  /** The course a lintel stands in, from 0. */
  const courseOf = (p: MasonryLintelPlace) => lines.findIndex((z) => Math.abs(z + J - p.z0 / IN) < 0.01);
  for (const p of lintels) {
    if (p.made.type !== "precast") continue;
    const [a, b, k0] = [p.u0 / IN, p.u1 / IN, courseOf(p)];
    units.push({ key: `pl:${p.openingId}`, kind: "precast_lintel", course: k0 + 1, lengthIn: b - a, trough: false, u0: p.u0, u1: p.u1, v0: -vHalf * IN, v1: vHalf * IN, z0: p.z0, z1: p.z1 });
    // Its bed at each end, and the head joints beside it.
    mortarIn3 += 2 * shell * J * (p.bearingIn[0] + p.bearingIn[1]) + 2 * (2 * shell * J * p.depthIn);
  }

  // Cells with bars. A cell counts where the whole 8 in of it stands in the wall.
  const nCells = Math.floor((last - first + J) / CELL_IN + 1e-3);
  const centre = (c: number) => first + c * CELL_IN + CELL_IN / 2 - J / 2;
  const cellSpan = (c: number): Span => [first + c * CELL_IN, first + (c + 1) * CELL_IN - J];
  // A joint wider than the mortar takes a little of the webs beside it. More than half a web opens the cell.
  const jointCuts = (c: number) => jointSpans.some((sp) => meets(cellSpan(c), sp, l.unit.webIn / 2));
  const cellOpen = (c: number, k: number) => {
    const [a, b] = cellSpan(c);
    return inCourse(k).some(({ span }) => span[0] < b - EPS && span[1] > a + EPS) || (precastAt.get(k) ?? []).some(([s, e]) => s < b - EPS && e > a + EPS) || jointCuts(c) || (shape !== undefined && (ground(k).some((g) => meets(g, [a, b])) || !roomIn(k).some(([s, e]) => s < a + EPS && e > b - EPS)));
  };
  /** The course a cell starts on, over its own footing. */
  const firstCourse = (c: number) => { let k = 0; while (k < courses && ground(k).some((g) => meets(g, cellSpan(c)))) k++; return k; };
  const cellTop = (c: number, k1: number): number => (top ? Math.min(Z(k1), lowest(topOver(top, cellSpan(c), height))) : Z(k1));
  // The other wall's cell at a corner it leads.
  const notMine = (c: number) => (input.start.kind === "corner" && interlocks(input.start) && !input.start.leads && c === 0) || (input.end.kind === "corner" && interlocks(input.end) && !input.end.leads && c >= nCells - 1);
  const wanted = new Map<number, MasonryBarRole>();
  const v = l.vertical;
  // The cell a wall ending here turns its bent bars in.
  const junctionCells = input.tees.filter((x) => x.tied).map((x) => Math.floor((x.atMm / IN - first + J / 2) / CELL_IN)).filter((c) => c >= 0 && c < nCells);
  const bar = v ? rebarOf(v.size) : null;
  if (v && !bar) return none("bar", `No. ${v.size} is not a bar size.`);
  if (v && bar) {
    const step = Math.round(v.spacingIn / CELL_IN);
    if (Math.abs(step * CELL_IN - v.spacingIn) > 0.01) return none("bar-spacing", `Vertical bars at ${say(v.spacingIn)} don't fall in cells: use a multiple of 8 in.`);
    for (let c = 0; c < nCells; c += step) wanted.set(c, "vertical");
    for (const c of junctionCells) wanted.set(c, "vertical");
    for (const { span } of openings) for (let j = 0; j < l.jambCells; j++) {
      const before = Math.floor((span[0] + J - first) / CELL_IN + 1e-3) - 1 - j;
      const after = Math.ceil((span[1] - first) / CELL_IN - 0.02) + j;
      for (const c of [before, after]) if (c >= 0 && c < nCells) wanted.set(c, "jamb");
    }
    for (const { x } of placed) for (let j = 0; j < (spec?.cells ?? 0); j++) {
      const before = Math.floor((x - first) / CELL_IN + 0.05) - 1 - j, after = Math.ceil((x - first) / CELL_IN - 0.05) + j;
      for (const c of [before, after]) if (c >= 0 && c < nCells) wanted.set(c, "jamb");
    }
    wanted.set(0, input.start.kind === "corner" ? "corner" : "end");
    wanted.set(nCells - 1, input.end.kind === "corner" ? "corner" : "end");
    for (const c of [...wanted.keys()]) if (notMine(c)) wanted.delete(c);
    for (const c of [...wanted.keys()].filter(jointCuts)) {
      findings.push({ code: "joint-cell", severity: "warning", subject: `v${c}`, message: `A bar is due ${say(centre(c) - first)} from the wall's first face, in a cell a movement joint cuts. It is left out: move the joint to a cell line, or the bars.` });
      wanted.delete(c);
    }
    if (l.jambCells === 0 && openings.length) findings.push({ code: "no-jamb-bars", severity: "info", message: "No bars are stated beside the openings." });
  } else findings.push({ code: "no-vertical", severity: "info", message: "No vertical bars are stated." });

  const bars: MasonryBar[] = [];
  const grout: MasonryGrout[] = [];
  const parts: MasonryPart[] = [];
  const fullCourse = (c: number, k: number) => (beamAt.has(k) && (!shape || (wholeRuns[k] ?? []).some((sp) => inside(centre(c), sp)))) || (lintelAt.get(k) ?? []).some((sp) => inside(centre(c), sp));
  const box = (u: number, half: number, vm: number, z0: number, z1: number): MasonryBox => ({ u0: (u - half) * IN, u1: (u + half) * IN, v0: (vm - half) * IN, v1: (vm + half) * IN, z0: z0 * IN, z1: z1 * IN });
  const alongBox = (a: number, b: number, vm: number, zm: number, half: number): MasonryBox => ({ u0: a * IN, u1: b * IN, v0: (vm - half) * IN, v1: (vm + half) * IN, z0: (zm - half) * IN, z1: (zm + half) * IN });
  const stretches = (open: (k: number) => boolean): Span[] => {
    const out: [number, number][] = [];
    for (let k = 0; k < courses; k++) {
      if (open(k)) continue;
      const tail = out[out.length - 1];
      if (tail && Math.abs(tail[1] - k) < EPS) tail[1] = k + 1; else out.push([k, k + 1]);
    }
    return out;
  };
  const stands = (u: number) => !input.baseRuns || input.baseRuns.some(([a, b]) => u * IN >= a - 0.5 && u * IN <= b + 0.5);
  let unplaced = 0;
  const [overStep, low, noHook]: [number[], number[], number[]] = [[], [], []];
  for (const [c, role] of [...wanted].sort((a, b) => a[0] - b[0])) {
    if (!v || !bar) continue;
    for (const [k0, k1] of stretches((k) => cellOpen(c, k))) {
      // From the footing or the sill's course line up; the cover is kept at the top and at a sill or lintel.
      const base = firstCourse(c), z0 = k0 === base ? Z(k0) : Z(k0) + v.coverIn, z1 = cellTop(c, k1) - v.coverIn;
      if (z1 - z0 < 4) continue;
      const wide = box(centre(c), bar.diameterIn / 2, 0, z0, z1);
      bars.push({ key: `v${c}:${k0}`, role: k0 === base && (k1 === courses || (shape !== undefined && !cellOpen(c, k1 - 1) && lowOver(cellSpan(c)) < Z(k1 + 1) - EPS)) ? role : "vertical", size: v.size, lengthIn: z1 - z0, ...wide });
      if (k0 !== base || !l.dowels) continue;
      if (shape && baseUnder(shape, cellSpan(c)) === null) overStep.push(c);
      else if (!stands(centre(c))) unplaced++;
      else {
        const dowel = rebarOf(l.dowels.size);
        const half = (dowel?.diameterIn ?? 0) / 2;
        if ((shape || k1 < courses) && l.dowels.projectIn > z1 - z0) low.push(c);
        // The hook lies in its own length of footing: turned back where the base drops just past it.
        const near = centre(c) + bar.diameterIn / 2, long = 16 * (dowel?.diameterIn ?? 0);
        const drops = (s: Span) => bases.some((b) => b.zIn < z0 - EPS && meets([b.from, b.to], s));
        const back = l.dowels.hooked === true && drops([near, near + long]);
        if (back && drops([near + 2 * half - long, near])) noHook.push(c);
        // Beside the wall bar, touching it: a contact lap.
        bars.push({ key: `d${c}`, role: "dowel", size: l.dowels.size, lengthIn: l.dowels.embedIn + l.dowels.projectIn + (l.dowels.hooked && dowel ? hookLengthIn(dowel, 90) : 0), ...box(centre(c) + bar.diameterIn / 2 + half, half, 0, z0 - l.dowels.embedIn, z0 + l.dowels.projectIn),
          ...(l.dowels.hooked && dowel ? { legs: [back ? alongBox(near + 2 * half - long, near + 2 * half, 0, z0 - l.dowels.embedIn + half, half) : alongBox(near, near + long, 0, z0 - l.dowels.embedIn + half, half)] } : {}) });
      }
    }
  }
  if (unplaced) findings.push({ code: "dowel-unsupported", severity: "error", message: `${unplaced} bars stand where nothing established carries the wall, so no dowel is laid for them.` });
  if (overStep.length) findings.push({ code: "dowel-step", severity: "error", message: `${overStep.length} bar${overStep.length > 1 ? "s stand" : " stands"} in a cell over the face of a step in the base, so no dowel is laid there. Put the step on a cell line.` });
  if (noHook.length) findings.push({ code: "dowel-hook-step", severity: "error", message: `${noHook.length} hooked dowel${noHook.length > 1 ? "s" : ""} would come out of the footing at a step, turned either way. Lengthen that step, or use straight dowels.` });
  if (low.length) findings.push({ code: "dowel-high", severity: "error", message: `${low.length} dowel${low.length > 1 ? "s stand" : " stands"} higher than the wall bar beside it, where the wall is low or an opening is over it. Hook the dowels, run them full height, or use smaller bars.` });
  if (!shape && l.dowels && l.dowels.projectIn > Z(courses) - (v?.coverIn ?? 2)) findings.push({ code: "dowel-high", severity: "error", message: `The dowels stand ${say(l.dowels.projectIn)} over the base and the wall is ${say(Z(courses))} high. A wall this low can't take that lap: hook the dowels, run them full height, or use smaller bars.` });
  const cutBars = lintels.filter((p) => p.made.type === "precast" && [...wanted.keys()].some((c) => cellSpan(c)[0] < p.u1 / IN && cellSpan(c)[1] > p.u0 / IN && (centre(c) * IN < p.u0 + p.bearingIn[0] * IN || centre(c) * IN > p.u1 - p.bearingIn[1] * IN)));
  for (const p of cutBars) findings.push({ code: "precast-over-bars", severity: "warning", openingId: p.openingId, message: `The precast lintel over ${p.mark} bears on cells with bars, so those bars stop under it. Move the bars past its bearing, or use a lintel notched for them.` });
  if (bar && !l.dowels) findings.push({ code: "no-dowels", severity: "info", message: "No dowels into the foundation are stated: the vertical bars start at the base with nothing to lap." });

  // Grout: whole courses first, then the cells between them, so none is counted twice.
  const cellFt3 = (cell.alongIn * cell.acrossIn * COURSE_IN) / 1728;
  const highOf = (k0: number, k1: number) => (Z(k1) - Z(k0)) / COURSE_IN;
  for (let k = 0; k < courses; k++) {
    for (const [i, [s, e]] of (courseRuns[k] ?? []).entries()) {
      const spans = common([...(beamAt.has(k) ? wholeRuns[k] ?? [] : []), ...(lintelAt.get(k) ?? [])], [[s, e]]);
      const merged = [...spans].sort((a, b) => a[0] - b[0]).reduce<[number, number][]>((out, [a, b]) => { const tail = out[out.length - 1]; if (tail && a <= tail[1] + EPS) tail[1] = Math.max(tail[1], b); else out.push([a, b]); return out; }, []);
      for (const [j, [a, b]] of merged.entries()) {
        // The trough between the shells, less webs cut to half height and the shell at each end.
        const long = b - a;
        const ft3 = (cell.acrossIn * (long * COURSE_IN - ((long / 16) * 3 * l.unit.webIn * (COURSE_IN - J)) / 2)) / 1728;
        grout.push({ key: `gc${k + 1}:${i}.${j}`, kind: "course", ft3, u0: (a + shell) * IN, u1: (b - shell) * IN, v0: -(vHalf - shell) * IN, v1: (vHalf - shell) * IN, z0: Z(k) * IN, z1: Z(k + 1) * IN });
      }
    }
  }
  for (let c = 0; c < nCells; c++) {
    if (notMine(c) || (l.grout === "partial" && !wanted.has(c) && !junctionCells.includes(c))) continue;
    const u = centre(c);
    // Drawn as wide as the webs of both courses leave clear; its volume is the whole cell's.
    const half = (CELL_IN - J) / 2 - l.unit.webIn;
    // Off the module a lintel can end inside a cell: only the rest of that cell is its own.
    const cutBy = (k: number) => (fullCourse(c, k) ? undefined : (lintelAt.get(k) ?? []).find(([x, y]) => x < cellSpan(c)[1] - EPS && y > cellSpan(c)[0] + EPS));
    for (let k = 0; k < courses; k++) {
      const by = cellOpen(c, k) ? undefined : cutBy(k);
      if (!by) continue;
      const left = by[0] > u;
      const [from, to] = left ? [u - half, Math.min(u + half, by[0])] : [Math.max(u - half, by[1]), u + half];
      const part = (left ? by[0] - cellSpan(c)[0] : cellSpan(c)[1] - by[1]) / (CELL_IN - J);
      if (to - from > EPS) grout.push({ key: `g${c}:${k}p`, kind: "cell", ft3: cellFt3 * part * highOf(k, k + 1), u0: from * IN, u1: to * IN, v0: (-cell.acrossIn / 2) * IN, v1: (cell.acrossIn / 2) * IN, z0: Z(k) * IN, z1: Z(k + 1) * IN });
    }
    for (const [k0, k1] of stretches((k) => cellOpen(c, k) || fullCourse(c, k) || cutBy(k) !== undefined)) {
      // Under a slope it is drawn to the lowest side, and its volume is the whole cell's.
      const cap = top && cellTop(c, k1) < Z(k1) - EPS ? topOver(top, cellSpan(c), Z(k1)) : null;
      grout.push({ key: `g${c}:${k0}`, kind: "cell", ft3: cap ? (cellFt3 * (meanTop(cap) - Z(k0))) / COURSE_IN : cellFt3 * highOf(k0, k1), u0: (u - half) * IN, u1: (u + half) * IN, v0: (-cell.acrossIn / 2) * IN, v1: (cell.acrossIn / 2) * IN, z0: Z(k0) * IN, z1: cellTop(c, k1) * IN });
    }
  }

  // What each lintel's bearing stands on.
  for (const [i, p] of lintels.entries()) {
    const under = courseOf(p) - 1;
    const on = (a: number, b: number) => (l.grout === "solid" || (beamAt.has(under) && (!shape || (wholeRuns[under] ?? []).some(([s, e]) => s < a + EPS && e > b - EPS))) ? b - a : Math.min(b - a, [...wanted.keys()].filter((c) => !cellOpen(c, under)).reduce((n, c) => { const [s, e] = cellSpan(c); return n + Math.max(0, Math.min(b, e) - Math.max(a, s)); }, 0)));
    lintels[i] = { ...p, groutedIn: [on(p.u0 / IN, p.u0 / IN + p.bearingIn[0]), on(p.u1 / IN - p.bearingIn[1], p.u1 / IN)] };
  }

  // Bars along the wall.
  const across = (n: number, i: number, d: number) => (n === 1 ? (bar ? bar.diameterIn / 2 + d / 2 : 0) : (i - (n - 1) / 2) * Math.max(0, cell.acrossIn - 2 * 0.5 - d) / (n - 1));
  const bondBeams: MasonryBondBeamPlace[] = [];
  for (const [k, b] of [...beamAt].sort((x, y) => x[0] - y[0])) {
    const r = rebarOf(b.size);
    if (!r) { findings.push({ code: "beam-bar", severity: "error", subject: String(k), message: `No. ${b.size} is not a bar size.` }); continue; }
    const runs = (wholeRuns[k] ?? []).map(([s, e]): Span => [s + BAR_END_COVER_IN, e - BAR_END_COVER_IN]).filter(([s, e]) => e - s > 8);
    // What only a movement joint parts is one length of beam: one length of bar too, where the bars run through.
    const lengths = runs.reduce<Span[][]>((out, run) => {
      const tail = out[out.length - 1], from = tail?.[tail.length - 1]?.[1];
      if (tail && from !== undefined && jointSpans.some(([a, b]) => Math.abs(a - BAR_END_COVER_IN - from) < 0.01 && Math.abs(b + BAR_END_COVER_IN - run[0]) < 0.01)) tail.push(run); else out.push([run]);
      return out;
    }, []);
    const barRuns = spec?.beamBars === "through" ? lengths.map((x): Span => [x[0]?.[0] ?? 0, x[x.length - 1]?.[1] ?? 0]) : runs;
    const key = `bb${k + 1}`;
    const vAt = (n: number) => across(b.count, n, r.diameterIn), zAt = (Z(k) + Z(k + 1)) / 2;
    for (const [i, [s, e]] of barRuns.entries()) for (let n = 0; n < b.count; n++) bars.push({ key: `${key}:${i}.${n}`, role: "bond_beam", size: b.size, lengthIn: e - s, ...alongBox(s, e, vAt(n), zAt, r.diameterIn / 2) });
    if (spec?.beamBars === "through") for (const { x, span } of placed) for (let n = 0; n < b.count; n++) {
      if (!barRuns.some(([s, e]) => s < x && e > x)) continue;
      const long = spec.sleeveIn ?? 0;
      // From the joint's first face on: the bar is bonded before it and slides past it.
      parts.push({ key: `sl${k + 1}:${Math.round((x - first) * 100) / 100}.${n}`, kind: "sleeve", lengthIn: long, ...alongBox(span[0], span[0] + long, vAt(n), zAt, r.diameterIn / 2 + 0.125) });
      if (!barRuns.some(([, e]) => span[0] + long < e)) findings.push({ code: "sleeve-long", severity: "error", subject: `${key}:${Math.round(x)}`, message: `The sleeve on the bond beam bars at the joint ${say(x - first)} along runs past the bars' end. Shorten it, or cut the bars there.` });
    }
    bondBeams.push({ key, course: k + 1, bars: b, runs: runs.map(([s, e]): Span => [s * IN, e * IN]), continuous: runs.length === 1 && flatTop, broken: lengths.length > (beamOver.get(k)?.length ?? 1) });
    if (lengths.length > (beamOver.get(k)?.length ?? 1)) findings.push({ code: "beam-broken", severity: "warning", subject: key, message: `The bond beam in course ${k + 1} is broken by an opening${shape ? ", a step or the slope" : ""}${precastAt.has(k) ? " or a precast lintel" : ""} into ${lengths.length} lengths.` });
  }
  /** The largest bar standing in the cells. */
  const thickest = Math.max(bar?.diameterIn ?? 0, l.dowels ? rebarOf(l.dowels.size)?.diameterIn ?? 0 : 0);
  // Bent bars round each corner this wall owns, one for each bond beam bar both walls have there.
  for (const which of ["start", "end"] as const) {
    const e = input[which];
    if (e.kind !== "corner" || e.apartIn !== undefined || !l.cornerBars || !e.leads || !e.side) continue;
    const leg = l.cornerBars.legIn;
    // From the corner's own middle: the shared cell.
    const middle = which === "start" ? 0 : len, along = which === "start" ? 1 : -1;
    for (const [k, b] of beamAt) {
      const r = rebarOf(b.size);
      if (!r || !(e.otherBeams ?? []).includes(k) || (beamOver.has(k) && !beamHere(k, which === "start" ? first + 1 : last - 1))) continue;
      const half = r.diameterIn / 2;
      // On the inside of both walls' vertical bars, so neither leg runs through one.
      const off = Math.max(thickest, e.otherBarIn ?? 0) / 2 + half, at = middle + along * off, vOff = e.side * off;
      for (let n = 0; n < b.count; n++) {
        // Beside the straight bars, one over the other.
        const z = (Z(k) + Z(k + 1)) / 2 + r.diameterIn * (1 + n * 1.5);
        const [ua, ub] = [at, middle + along * leg].sort((x, y) => x - y) as [number, number];
        const [va, vb] = [vOff, e.side * leg].sort((x, y) => x - y) as [number, number];
        bars.push({
          key: `cb${which}${k + 1}.${n}`, role: "corner_bar", size: b.size, lengthIn: 2 * leg, ...alongBox(ua, ub, vOff, z, half),
          legs: [{ u0: (at - half) * IN, u1: (at + half) * IN, v0: va * IN, v1: vb * IN, z0: (z - half) * IN, z1: (z + half) * IN }],
        });
      }
    }
  }
  for (const p of lintels) {
    if (!p.bars || p.made.type === "precast") continue;
    const hook = p.made.hooked;
    const r = rebarOf(p.bars.size);
    if (!r) { findings.push({ code: "lintel-bar", severity: "error", openingId: p.openingId, message: `No. ${p.bars.size} is not a bar size.` }); continue; }
    const [a, b] = [p.u0 / IN + BAR_END_COVER_IN, p.u1 / IN - BAR_END_COVER_IN];
    const z = p.z1 / IN - p.barDepthIn;
    // In a bond beam's course both sets of bars are laid; a lintel bar at the same height goes beside it.
    for (let n = 0; n < p.bars.count; n++) bars.push({ key: `l:${p.openingId}:${n}`, role: "lintel", openingId: p.openingId, size: p.bars.size, lengthIn: b - a + (hook ? 2 * hookLengthIn(r, 180) : 0), ...alongBox(a, b, across(p.bars.count, n, r.diameterIn), z, r.diameterIn / 2) });
    const st = p.made.stirrups;
    if (st) bars.push(...stirrupsOf(p, st, cell.acrossIn, findings));
  }

  // Anchor bolts for the plate of the wall above, on each level length of the top.
  if (l.anchors) {
    const an = l.anchors;
    const flats = !top || flatTop ? [{ on: [-FAR, FAR] as Span, k: courses }] : top.slice(1).flatMap(([b, zb], i) => { const [a, za] = top[i] ?? [b, zb]; return b - a > EPS && Math.abs(zb - za) < 0.02 ? [{ on: [a, b] as Span, k: lines.findIndex((z) => Math.abs(z - za) < 0.1) }] : []; })
      .reduce<{ on: Span; k: number }[]>((out, x) => { const tail = out[out.length - 1]; if (tail && tail.k === x.k && Math.abs(tail.on[1] - x.on[0]) < EPS) tail.on = [tail.on[0], x.on[1]]; else out.push({ ...x }); return out; }, []);
    if (top && !flatTop && topSlopes(top)) findings.push({ code: "anchor-slope", severity: "warning", incomplete: true, message: "Anchor bolts are stated and part of the top slopes. None are laid there: show that plate and its bolts on their own detail." });
    if (flats.some((f) => f.k < 1)) findings.push({ code: "anchor-off-course", severity: "warning", incomplete: true, message: "A level length of the top is off a course line, so no bolts are laid in it." });
    let plate = 0;
    for (const f of flats.filter((x) => x.k >= 1)) {
      const crown = Z(f.k);
      /** Whether a course is grouted solid under this length. */
      const solid = (k: number) => l.grout === "solid" || (beamAt.has(k) && (!shape || (wholeRuns[k] ?? []).some((r) => meets(r, f.on))));
      if (!beamAt.has(f.k - 1) || !solid(f.k - 1)) findings.push({ code: "anchor-no-beam", severity: "error", ...(flatTop ? {} : { subject: `course ${f.k}` }), message: `Anchor bolts are stated in ${flatTop ? "the top course" : `the top of course ${f.k}`}, and no bond beam grouts it.` });
      let grouted = 0;
      while (grouted < f.k && solid(f.k - 1 - grouted)) grouted++;
      if (grouted > 0 && an.embedIn > crown - Z(f.k - grouted)) findings.push({ code: "anchor-deep", severity: "warning", ...(flatTop ? {} : { subject: `course ${f.k}` }), message: `The bolts go ${say(an.embedIn)} down and the grouted beam is ${say(crown - Z(f.k - grouted))} deep: their ends hang in a cell that isn't grouted.` });
      const plates = common(courseRuns[f.k - 1] ?? [], [f.on]).flatMap(([s, e]) => (input.plateRuns ?? [[s * IN, e * IN] as Span]).map(([a, b]): Span => [Math.max(s, a / IN), Math.min(e, b / IN)]).filter(([a, b]) => b - a > EPS));
      for (const [s, e] of plates) {
        const i = plate++;
        const [a, b] = [s + an.endIn, e - an.endIn];
        if (b < a) { findings.push({ code: "anchor-short", severity: "warning", incomplete: true, subject: String(i), message: `A ${say(e - s)} length at the top of the wall is too short for two anchor bolts ${say(an.endIn)} from its ends.` }); continue; }
        const n = Math.max(1, Math.ceil((b - a) / an.spacingIn - 1e-6));
        // Beside the wall's bars: a bolt that lands on one moves along by the two half widths.
        for (let j = 0; j <= n; j++) {
          let u = a + ((b - a) * j) / n;
          const clear = (an.diameterIn + (bar?.diameterIn ?? 0)) / 2 + 0.5;
          const hit = [...wanted.keys()].map(centre).find((x) => Math.abs(x - u) < clear);
          if (hit !== undefined) u = hit + (u >= hit && j < n ? clear : -clear);
          bars.push({ key: `a${i}.${j}`, role: "anchor", size: null, lengthIn: an.embedIn + an.projectIn, ...box(u, an.diameterIn / 2, 0, crown - an.embedIn, crown + an.projectIn) });
        }
      }
    }
  }
  // What joins this wall to each one it meets.
  const junctions: MasonryJunction[] = [];
  const bottomAt = (s: Span) => (shape ? Math.min(...bases.filter((b) => meets([b.from, b.to], s)).map((b) => b.zIn)) : 0);
  const headAt = (s: Span) => (shape ? lowOver(s) : Z(courses));
  const joints: MasonryJoint[] = placed.map((p) => ({ key: `mj${Math.round((p.x - first) * 100) / 100}`, kind: "movement", widthIn: spec?.widthIn ?? 0, beamBars: spec?.beamBars ?? "cut", u0: p.span[0] * IN, u1: p.span[1] * IN, v0: -vHalf * IN, v1: vHalf * IN, z0: bottomAt(p.span) * IN, z1: headAt(p.span) * IN }));
  /** The masonry's height at each end. */
  const endSpan = (which: "start" | "end"): Span => (which === "start" ? [first, first + LEAST_PIECE_IN] : [last - LEAST_PIECE_IN, last]);
  const highAt = (which: "start" | "end") => headAt(endSpan(which)) - bottomAt(endSpan(which));
  const nothing = { countedOn: null, bars: 0, barFt: 0, mortarFt3: 0, jointFt: 0 };
  const apart = (which: "start" | "end", otherId: string, wide: number, detail: string) => {
    const [a, b] = which === "start" ? [first - wide, first] : [last, last + wide];
    joints.push({ key: `ij${which}`, kind: "isolation", otherId, widthIn: wide, beamBars: "cut", u0: a * IN, u1: b * IN, v0: -vHalf * IN, v1: vHalf * IN, z0: bottomAt(endSpan(which)) * IN, z1: headAt(endSpan(which)) * IN });
    junctions.push({ ...nothing, otherId, where: which, how: "isolated", laid: true, jointFt: highAt(which) / 12, detail });
    findings.push({ code: "junction", severity: "info", subject: `tee:${otherId}`, message: `Wall ${otherId} is kept apart by a joint ${say(wide)} wide: ${detail}.` });
  };
  const says = (id: string, where: MasonryJunction["where"], masonry: boolean, how: string) => {
    const j = input.junctions?.[id];
    junctions.push({ ...nothing, otherId: id, where, how: j?.how ?? "undecided", laid: false, detail: j?.detail ?? "" });
    findings.push(j ? { code: "junction", severity: "info", subject: `tee:${id}`, message: `Wall ${id} ${how}${masonry ? " in masonry" : ""}, ${j.how === "tied" ? "tied to it" : "kept apart from it"}: ${j.detail}. The parts are not laid out or counted.` }
      : { code: "tee", severity: "warning", subject: `tee:${id}`, message: `Wall ${id} ${how}${masonry ? " in masonry" : ""}, and nobody states whether the two are tied or kept apart. State it in junctions.` });
  };
  for (const t of input.tees) {
    if (t.tied) {
      const x = t.atMm / IN, c = Math.floor((x - first + J / 2) / CELL_IN), off = Math.abs(x - centre(c));
      if (off > cell.alongIn / 2 - 1) findings.push({ code: "tie-cell", severity: "warning", subject: `tee:${t.otherId}`, message: `Wall ${t.otherId} is centred ${say(off)} from the middle of a cell here, so its bent bars turn at a web. Move it onto a cell, or show how the web is cut.` });
      junctions.push({ ...nothing, otherId: t.otherId, where: "face", how: "tied", laid: true, countedOn: t.otherId, detail: "bent bars from that wall's bond beams" });
      findings.push({ code: "junction", severity: "info", subject: `tee:${t.otherId}`, message: `Wall ${t.otherId} meets this one's face and is tied by bent bars, laid and counted with ${t.otherId}. The cell they turn in is grouted here.` });
    } else if (t.isolated !== undefined) junctions.push({ ...nothing, otherId: t.otherId, where: "face", how: "isolated", laid: true, countedOn: t.otherId, detail: t.isolated });
    else says(t.otherId, "face", t.masonry, "meets this one's face");
  }
  let junctionMortar = 0;
  /** The head joint at this wall's end against the other one, on both shells. */
  const buttMortar = (which: "start" | "end") => (2 * shell * J * highAt(which)) / 1728;
  for (const which of ["start", "end"] as const) {
    const e = input[which];
    const stated = "otherId" in e ? input.junctions?.[e.otherId] : undefined;
    if (e.kind === "corner") {
      if (e.butt && !e.leads) junctionMortar += buttMortar(which);
      if (e.apartIn === undefined) { const mine = bars.filter((b) => b.role === "corner_bar" && b.key.startsWith(`cb${which}`)); junctions.push({ ...nothing, otherId: e.otherId, where: which, how: e.butt ? "butted" : "interlocked", laid: true, mortarFt3: e.butt && !e.leads ? buttMortar(which) : 0, countedOn: e.bent && !e.leads ? e.otherId : null, bars: mine.length, barFt: mine.reduce((n, b) => n + b.lengthIn / 12, 0), detail: stated?.detail ?? "" }); }
      else if (e.leads) junctions.push({ ...nothing, otherId: e.otherId, where: which, how: "isolated", laid: true, countedOn: e.otherId, detail: stated?.detail ?? "" });
      else apart(which, e.otherId, e.apartIn, stated?.detail ?? "as stated on that wall");
    } else if (e.kind === "over") says(e.otherId, which, false, "ends under this one's corner");
    else if (e.kind === "stop") {
      if (e.inLine) junctions.push({ ...nothing, otherId: e.otherId, where: which, how: "isolated", laid: true, countedOn: e.otherId, detail: stated?.detail ?? "as stated on that wall" });
      else if (e.gapIn !== undefined) apart(which, e.otherId, e.gapIn, stated?.detail ?? "");
      else if (!e.tie) says(e.otherId, which, e.joint, "runs past this one's end");
      else {
        const face = which === "start" ? first : last;
        const reach = (k: number) => { const run = (wholeRuns[k] ?? []).find(([s, x]) => Math.abs((which === "start" ? s : x) - face) < 0.01); return run ? run[1] - run[0] : 0; };
        const laid = tieBars({
          tie: e.tie, which, otherId: e.otherId, faceIn: face, middleIn: which === "start" ? face - J - e.tie.halfIn : face + J + e.tie.halfIn, verticalIn: thickest, halfCoreIn: cell.acrossIn / 2, coverIn: BAR_END_COVER_IN, say, findings,
          beams: [...beamAt].sort((a, b) => a[0] - b[0]).map(([k, b]) => ({ topIn: Z(k + 1), midIn: (Z(k) + Z(k + 1)) / 2, key: String(k + 1), bars: b, longIn: reach(k) })),
        });
        bars.push(...laid);
        junctionMortar += buttMortar(which);
        junctions.push({ ...nothing, otherId: e.otherId, where: which, how: "tied", laid: laid.length > 0, bars: laid.length, barFt: laid.reduce((n, b) => n + b.lengthIn / 12, 0), mortarFt3: buttMortar(which), detail: stated?.detail ?? "" });
        if (laid.length) findings.push({ code: "junction", severity: "info", subject: `tee:${e.otherId}`, message: `This wall ends on wall ${e.otherId} and is tied to it by ${laid.length} bent bars: ${stated?.detail ?? ""}. That wall's face shell is opened where they pass.` });
      }
    }
  }
  const jr = l.jointReinforcement;
  const jointReinforcement = jr ? layJointReinforcement({ spec: jr, courseRuns, lines, thicknessIn: t, jointIn: J, endCoverIn: BAR_END_COVER_IN, corners: input.start.kind === "corner" || input.end.kind === "corner", say, findings }) : [];
  // Its two side wires.
  if (jr) for (const b of jointReinforcement) for (const [i, [s, e]] of b.runs.entries()) for (const side of [-1, 1]) parts.push({ key: `jr${b.onCourse}:${i}.${side < 0 ? 0 : 1}`, kind: "joint_reinforcement", lengthIn: e - s, ...alongBox(s, e, (side * (jr.widthIn - jr.wireIn)) / 2, b.zIn, jr.wireIn / 2) });
  if (spec && placed.length && v && !spec.cells) findings.push({ code: "joint-bars", severity: "info", message: "No bars are stated beside the movement joints." });
  if (l.bond === "stack") findings.push({ code: "stack-bond", severity: "info", message: "Laid in stack bond: no unit laps a head joint, so only grout and horizontal steel tie the units along the wall. What of its strength is checked is in the checks." });
  return { units, bars, grout, lintels, bondBeams, joints, junctions, parts, jointReinforcement, mortarFt3: mortarIn3 / 1728 + junctionMortar, courses, courseLinesIn: lines, shaped: shape !== undefined && (!flatTop || bases.length > 1), ...(shape && (!flatTop || bases.length > 1) ? { shape } : {}), findings, complete: isComplete(findings), startMm: first * IN, endMm: last * IN };
}

/** What a cut unit is, by its own sizes, so one that is cut alike has the same mark: its length, then its height at each end and break. */
function rakeMark(line: readonly Span[], fromZ: number): string {
  const sixteenth = (n: number) => String(Math.round(n * 16) / 16);
  const start = line[0]?.[0] ?? 0, end = line[line.length - 1]?.[0] ?? 0;
  return `${sixteenth(end - start)} long, ${line.map(([u, z], i) => `${sixteenth(z - fromZ)}${i > 0 && i < line.length - 1 ? ` at ${sixteenth(u - start)}` : ""}`).join(" to ")} high`;
}

/** From a lintel's top to the bars its stirrups hang from. */
export const STIRRUP_TOP_IN = 2.5;
/** Where a lintel's stirrups stand along its clear opening, from its start: half a spacing in from each support, and no further apart than stated. */
export function stirrupPlaces(clearIn: number, spacingIn: number): readonly number[] {
  if (clearIn <= spacingIn) return [clearIn / 2];
  const n = Math.ceil((clearIn - spacingIn) / spacingIn - 1e-6);
  return Array.from({ length: n + 1 }, (_, k) => spacingIn / 2 + ((clearIn - spacingIn) * k) / n);
}
/** A lintel's stirrups, each one leg with a hook at both ends, and the bars at its top that they hang from. */
function stirrupsOf(p: MasonryLintelPlace, st: { readonly size: number; readonly spacingIn: number; readonly topBars: MasonryBars }, acrossIn: number, findings: FramingFinding[]): MasonryBar[] {
  const [leg, top, low] = [rebarOf(st.size), rebarOf(st.topBars.size), rebarOf(p.bars?.size ?? 0)];
  if (!leg || !top || !low) { findings.push({ code: "lintel-bar", severity: "error", subject: "stirrups", openingId: p.openingId, message: `The stirrups over ${p.mark} name a bar size there is none of.` }); return []; }
  const box = (u0: number, u1: number, v0: number, v1: number, z0: number, z1: number): MasonryBox => ({ u0: u0 * IN, u1: u1 * IN, v0: v0 * IN, v1: v1 * IN, z0: z0 * IN, z1: z1 * IN });
  const [start, end, lid] = [p.u0 / IN, p.u1 / IN, p.z1 / IN], ds = leg.diameterIn;
  const out: MasonryBar[] = [];
  const zTop = lid - STIRRUP_TOP_IN, n = st.topBars.count, room = Math.max(0, acrossIn - 1 - top.diameterIn);
  for (let k = 0; k < n; k++) { const v = n === 1 ? 0 : (k - 0.5) * room; out.push({ key: `lt:${p.openingId}:${k}`, role: "lintel", openingId: p.openingId, size: st.topBars.size, lengthIn: end - start - 2 * BAR_END_COVER_IN, ...box(start + BAR_END_COVER_IN, end - BAR_END_COVER_IN, v - top.diameterIn / 2, v + top.diameterIn / 2, zTop - top.diameterIn / 2, zTop + top.diameterIn / 2) }); }
  // Outside of the hooks: over the top bars and under the bottom ones.
  const z1 = zTop + top.diameterIn / 2 + ds, z0 = lid - p.barDepthIn - low.diameterIn / 2 - ds;
  if (z0 < p.z0 / IN + 0.5) findings.push({ code: "stirrup-fit", severity: "error", openingId: p.openingId, message: `The stirrups over ${p.mark} hook under bars that leave them less than 1/2 in to the lintel's bottom. Raise the bars.` });
  if (z1 - z0 < 8 * ds) { findings.push({ code: "stirrup-fit", severity: "error", openingId: p.openingId, message: `The lintel over ${p.mark} is too shallow for a stirrup with a hook at both ends.` }); return out; }
  // Straight between the bends, which take 4 diameters of the height at each end, and then the hooks.
  const lengthIn = z1 - z0 - 8 * ds + 2 * hookLengthIn(leg, 180);
  const from = start + p.bearingIn[0];
  for (const [k, u] of stirrupPlaces(p.clearIn, st.spacingIn).entries()) {
    const at = from + u, tail = Math.max(4 * ds, 2.5) + 4 * ds, v = 3.5 * ds;
    // The leg on one side, the two hooks' tails on the other.
    out.push({ key: `st:${p.openingId}:${k}`, role: "stirrup", openingId: p.openingId, size: st.size, lengthIn, ...box(at - ds / 2, at + ds / 2, -v - ds / 2, -v + ds / 2, z0, z1), legs: [
      box(at - ds / 2, at + ds / 2, -v - ds / 2, v + ds / 2, z0, z0 + ds), box(at - ds / 2, at + ds / 2, -v - ds / 2, v + ds / 2, z1 - ds, z1),
      box(at - ds / 2, at + ds / 2, v - ds / 2, v + ds / 2, z0, Math.min(z1, z0 + tail)), box(at - ds / 2, at + ds / 2, v - ds / 2, v + ds / 2, Math.max(z0, z1 - tail), z1),
    ] });
  }
  return out;
}

/** Lengths of a run that a stock bar can't make, and the laps they need: the engineer states the longest bar and the lap. */
export function barLaps(lengthIn: number, longestIn: number, lapIn: number): number {
  return lengthIn <= longestIn + EPS ? 0 : Math.ceil((lengthIn - lapIn) / (longestIn - lapIn) - 1e-6) - 1;
}
