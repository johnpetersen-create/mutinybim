// SPDX-License-Identifier: Apache-2.0
import {
  CAD_UNIT_MM,
  isCalibrated,
  isLiveElement,
  parseLengthText,
  resolveUnderlayFrame,
  resolveUnderlayVectors,
  stockSizeText,
  underlayHostLevelId,
  underlayPointToModel3d,
  unitSystemOf,
  type CadUnit,
  type DrawingUnderlay,
  type ModelState,
  type RunPoint,
  type RunSegment,
  type UnderlayVectorData,
} from "@permitzip/bim-kernel";
import { END_INVERT_KEY, evaluateRunCoverDepth, START_INVERT_KEY, type PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { GRADING_SURFACE_KIND, gradingSurfaceQuery } from "./surfaces";
import { sitePipeOuterDiameter } from "./utility-ground-profile";

/** The most pipes one call reviews. */
export const CAD_REVISION_MAX_BINDINGS = 16;

const id = z.string().min(1).max(200);
const CAD_UNITS = ["mm", "cm", "m", "in", "ft"] as const satisfies readonly CadUnit[];
const inputSchema = z.strictObject({
  beforeId: id,
  afterId: id,
  surfaceId: id,
  unit: z.enum(CAD_UNITS),
  bindings: z.array(z.strictObject({
    segmentId: id,
    layer: z.string().trim().min(1).max(255),
    z: z.enum(["invert", "centerline", "crown"]),
  })).min(1).max(CAD_REVISION_MAX_BINDINGS),
});

export type CadUtilityRevisionInput = z.infer<typeof inputSchema>;
/** What the height of a bound CAD line marks on the pipe. */
export type CadLineHeight = CadUtilityRevisionInput["bindings"][number]["z"];

/** Why a saved pipe was not reviewed. The read never guesses a missing value. */
export type CadRevisionPipeSkip =
  | "not_found"
  | "not_a_straight_pipe"
  | "no_level"
  | "outer_diameter_unknown"
  | "half_recorded_inverts"
  | "no_plan_length";

/** Why a revision's line for a pipe was not read. */
export type CadRevisionLineSkip = "no_line" | "several_lines" | "flat_line" | "cannot_orient";

type Pair = readonly [number, number];
type CoverPair = readonly [number | null, number | null];

/** One revision's line, matched to the saved pipe's start and end. Elevations are model elevations in mm. */
export type CadRevisionLine =
  | { readonly state: "not_read"; readonly reason: CadRevisionLineSkip; readonly lines: number; readonly message: string }
  | {
      readonly state: "read";
      /** True when the line was drawn from the pipe's end towards its start. */
      readonly reversed: boolean;
      /** The line's ends in plan, matched to the pipe's start and end. */
      readonly endsMm: readonly [{ readonly x: number; readonly y: number }, { readonly x: number; readonly y: number }];
      /** Invert at the pipe's start and end, from the line's height and what it marks. */
      readonly invertsMm: Pair;
      /** Rise over run from start to end. Negative falls towards the pipe's end. */
      readonly slope: number;
      /** Plan distance from each saved pipe end to the matched line end. */
      readonly planShiftMm: Pair;
      /** This line's invert minus the saved pipe's, at start and end. */
      readonly invertShiftMm: Pair;
      /** Ground minus outside crown at each line end, or null where the surface has no face. */
      readonly endCoverMm: CoverPair;
    };

export type CadRevisionRow =
  | { readonly segment: string; readonly layer: string; readonly z: CadLineHeight; readonly state: "not_read"; readonly reason: CadRevisionPipeSkip; readonly message: string }
  | {
      readonly segment: string;
      readonly layer: string;
      readonly z: CadLineHeight;
      readonly state: "read";
      readonly outerDiameterMm: number;
      readonly saved: {
        readonly invertBasis: "recorded_inverts" | "pipe_geometry";
        readonly invertsMm: Pair;
        readonly slope: number;
        readonly endCoverMm: CoverPair;
      };
      readonly before: CadRevisionLine;
      readonly after: CadRevisionLine;
      /** After minus before, at the pipe's start and end, when both revisions were read. */
      readonly revisionInvertShiftMm: Pair | null;
    };

export interface CadRevisionDrawing {
  readonly underlayId: string;
  readonly name: string;
  readonly version: number;
}

export interface CadUtilityRevisionReview {
  readonly before: CadRevisionDrawing;
  readonly after: CadRevisionDrawing;
  readonly surfaceId: string;
  readonly unit: CadUnit;
  readonly rows: readonly CadRevisionRow[];
  readonly note: string;
}

const NOTE =
  "A read: nothing is changed. Each pipe is compared with one 3D line on its named layer in each linked drawing, " +
  "placed as the drawing is placed. Cover is read at the two ends only. No connection is inferred from the drawings.";

const PIPE_MESSAGES: Readonly<Record<CadRevisionPipeSkip, string>> = {
  not_found: "No run segment with this id in what the script reads. Include run_segment in reads.kinds.",
  not_a_straight_pipe: "Only straight pipes are reviewed. Ducts, conduits and flex pipes are not.",
  no_level: "The pipe's level is not in what the script reads, so its height is unknown. Include levels in reads.",
  outer_diameter_unknown: "The outside diameter is not recorded and the pipe table does not list this size.",
  half_recorded_inverts: "Only one end has a recorded invert. Record both, or neither to use the pipe's geometry.",
  no_plan_length: "The pipe has no length in plan (it is vertical or its ends are not numbers).",
};

const round = (mm: number) => Math.round(mm * 10) / 10 || 0;
const roundSlope = (s: number) => Math.round(s * 1e6) / 1e6 || 0;
const plan = (a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function unitOf(mmPerUnit: number, model: ModelState): string {
  const named = CAD_UNITS.find((u) => Math.abs(CAD_UNIT_MM[u] - mmPerUnit) <= 1e-9 * CAD_UNIT_MM[u]);
  if (named) return named;

  // A custom calibration can be finer than a displayed length. Quote it over
  // a block of drawing units until it round-trips at the same tolerance.
  const units = unitSystemOf(model);
  let span = mmPerUnit;
  let power = 0;
  while (span < 1e6) {
    const shown = parseLengthText(stockSizeText(span, units), units);
    if (shown !== null && Math.abs(shown - span) <= 1e-9 * span) break;
    span *= 1000;
    power += 3;
  }
  const count = power > 15 ? `10^${power}` : String(10 ** power);
  return `${stockSizeText(span, units)} per ${power === 0 ? "drawing unit" : count + " drawing units"}`;
}

/** A linked CAD drawing read for survey heights. */
export interface Drawing {
  readonly basis: CadRevisionDrawing;
  readonly underlay: DrawingUnderlay & { readonly calibration: NonNullable<DrawingUnderlay["calibration"]> };
  readonly vectors: UnderlayVectorData;
  readonly frame: NonNullable<ReturnType<typeof resolveUnderlayFrame>>;
}

/** A linked CAD drawing whose heights can be read: scaled by the stated unit, lying flat and facing up. Hidden or not. */
export function readDrawing(model: ModelState, underlayId: string, unit: CadUnit): Drawing {
  const el = Object.hasOwn(model.elements, underlayId) ? model.elements[underlayId] : undefined;
  if (!isLiveElement(el) || el.kind !== "drawing_underlay") {
    throw new Error(`${underlayId} is not a linked drawing in what the script reads. Include drawing_underlay in reads.kinds.`);
  }
  if (el.source.format !== "dwg" && el.source.format !== "dxf") throw new Error(`${underlayId} is not a linked DWG or DXF. Only CAD lines carry heights.`);
  const resolved = resolveUnderlayVectors(model.elements, el);
  if (resolved.status === "missing") throw new Error(resolved.reason);
  if (resolved.status === "none") throw new Error(`${underlayId} has no stored linework. Reload it from its file.`);
  const vectors = resolved.vectors;
  if (!isCalibrated(el) || !finite(el.calibration.mmPerUnit) || el.calibration.method !== "cad_units") {
    throw new Error(`${underlayId} is not scaled by its CAD units, so its heights have no unit. Link it with the drawing's unit.`);
  }
  const linked = unitOf(el.calibration.mmPerUnit, model);
  if (linked !== unit) throw new Error(`${underlayId} is linked in ${linked}, not ${unit} as stated. Check the drawing's unit.`);
  if (vectors.cadUnit !== undefined && vectors.cadUnit !== unit) {
    throw new Error(`${underlayId}'s file header says ${vectors.cadUnit}, not ${unit} as stated. Check the drawing's unit.`);
  }
  // A missing level defaults to zero in drawing previews. Survey elevations need its actual datum.
  if (!el.placement || el.placement.kind === "level") {
    const id = underlayHostLevelId(el);
    const level = id && Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
    if (!isLiveElement(level) || level.kind !== "level" || !finite(level.elevationMm)) {
      throw new Error(`${underlayId}'s host level is missing or invalid. Include levels in reads.`);
    }
  }
  const frame = resolveUnderlayFrame(model.elements, el);
  if (!frame) throw new Error(`${underlayId}'s host is not in what the script reads. Include levels in reads.`);
  if (frame.orientation !== "horizontal" || Math.abs(frame.normal.z - 1) > 1e-9) {
    throw new Error(`${underlayId} is not placed flat and facing up, so its line heights are not elevations. Host it on a level.`);
  }
  return {
    basis: { underlayId, name: el.source.name, version: el.version },
    underlay: el as Drawing["underlay"],
    vectors,
    frame,
  };
}

/** Every line on one layer, ignoring presentation (hidden drawing, layers switched off). */
function layerLines(drawing: Drawing, layer: string): { readonly found: boolean; readonly flat: number; readonly lines: readonly (readonly [RunPoint, RunPoint])[] } {
  const { vectors } = drawing;
  const { calibration } = drawing.underlay;
  const want = layer.trim().toUpperCase();
  const indices = new Set<number>();
  vectors.layers.forEach((l, i) => { if (l.name.trim().toUpperCase() === want) indices.add(i); });
  const flat = vectors.segments.filter((s) => indices.has(s[4])).length;
  const lines = (vectors.segments3d ?? [])
    .filter((s) => indices.has(s[6]))
    .map((s) => [
      underlayPointToModel3d(drawing.frame, calibration, { x: s[0], y: s[1] }, s[2]),
      underlayPointToModel3d(drawing.frame, calibration, { x: s[3], y: s[4] }, s[5]),
    ] as const);
  return { found: indices.size > 0, flat, lines };
}

/** A saved straight site pipe with its end inverts, as the review reads it. */
export interface SavedPipe {
  readonly segment: RunSegment;
  readonly odMm: number;
  readonly invertsMm: Pair;
}

type EndSample = ReturnType<typeof evaluateRunCoverDepth>["samples"][number];

/** What `readSavedPipe` found: a reason it can't read the pipe, or the pipe with its two end samples. */
export type SavedPipeRead =
  | { readonly state: "not_read"; readonly reason: CadRevisionPipeSkip; readonly message: string }
  | {
      readonly state: "read";
      readonly saved: SavedPipe;
      readonly recorded: boolean;
      readonly od: NonNullable<ReturnType<typeof sitePipeOuterDiameter>>;
      readonly lengthMm: number;
      readonly first: EndSample;
      readonly last: EndSample;
    };

/** A saved straight site pipe's end inverts (recorded at both ends, else from its geometry) and cover at its two ends. */
export function readSavedPipe(model: ModelState, segmentId: string, elevationAt: (x: number, y: number) => number | null): SavedPipeRead {
  const skip = (reason: CadRevisionPipeSkip): SavedPipeRead => ({ state: "not_read", reason, message: PIPE_MESSAGES[reason] });
  const get = (key: string) => {
    const el = Object.hasOwn(model.elements, key) ? model.elements[key] : undefined;
    return isLiveElement(el) ? el : undefined;
  };
  const segment = get(segmentId);
  if (segment?.kind !== "run_segment") return skip("not_found");
  if (segment.domain !== "pipe" || segment.size.shape !== "pipe" || segment.flex) return skip("not_a_straight_pipe");
  const level = get(segment.levelId);
  if (level?.kind !== "level" || !finite(level.elevationMm)) return skip("no_level");
  const od = sitePipeOuterDiameter(segment);
  if (!od) return skip("outer_diameter_unknown");
  const ends = [segment.start.x, segment.start.y, segment.start.z, segment.end.x, segment.end.y, segment.end.z];
  const lengthMm = plan(segment.start, segment.end);
  if (!ends.every(finite) || !(lengthMm > 1e-6)) return skip("no_plan_length");
  const values = segment.values ?? {};
  const recorded = Object.hasOwn(values, START_INVERT_KEY) || Object.hasOwn(values, END_INVERT_KEY);
  if (recorded && !(finite(values[START_INVERT_KEY]) && finite(values[END_INVERT_KEY]))) return skip("half_recorded_inverts");
  // Two samples, one at each end: the same inverts and cover the cover checks read there.
  const evaluated = evaluateRunCoverDepth(segment, elevationAt, {
    sampleStepMm: Number.MAX_VALUE,
    levelElevationMm: level.elevationMm,
    outerDiameterMm: od.mm,
  });
  const first = evaluated.samples[0];
  const last = evaluated.samples[evaluated.samples.length - 1];
  if (!first || !last) return skip("no_plan_length");
  return {
    state: "read",
    saved: { segment, odMm: od.mm, invertsMm: [first.invertElevationMm, last.invertElevationMm] },
    recorded, od, lengthMm, first, last,
  };
}

/** Result of reading a single 3D line from one named layer of a linked CAD drawing. */
export type SingleSurveyLineRead =
  | { readonly state: "not_read"; readonly reason: Exclude<CadRevisionLineSkip, "cannot_orient">; readonly lines: number; readonly message: string }
  | { readonly state: "read"; readonly ends: readonly [RunPoint, RunPoint] };

/** Reads the sole 3D line on one named layer in a linked CAD drawing, refusing missing, multiple, or 2D lines. */
export function readSingleSurveyLine(drawing: Drawing, layer: string): SingleSurveyLineRead {
  const { found, flat, lines } = layerLines(drawing, layer);
  const total = flat + lines.length;
  const skip = (reason: Exclude<CadRevisionLineSkip, "cannot_orient">, message: string): SingleSurveyLineRead => ({
    state: "not_read",
    reason,
    lines: total,
    message,
  });
  const where = `${drawing.basis.name}`;
  if (!found) return skip("no_line", `${where} has no layer named ${layer}.`);
  if (total === 0) return skip("no_line", `Layer ${layer} in ${where} holds no line.`);
  if (total > 1) return skip("several_lines", `Layer ${layer} in ${where} holds ${total} lines. Bind each pipe to a layer with one line.`);
  const line = lines[0];
  if (!line) return skip("flat_line", `The line on ${layer} in ${where} has no height: it is 2D, or its Z is 0 at both ends.`);
  return { state: "read", ends: line };
}

/** One drawing's line on a layer, matched to the saved pipe's ends. Cover is null where `groundAt` gives none. */
export function reviewLine(
  drawing: Drawing,
  layer: string,
  height: CadLineHeight,
  saved: SavedPipe,
  groundAt: (x: number, y: number) => number | null,
): CadRevisionLine {
  const single = readSingleSurveyLine(drawing, layer);
  if (single.state === "not_read") return single;
  const where = `${drawing.basis.name}`;
  const { start, end } = saved.segment;
  const [a, b] = single.ends;
  const forward = plan(a, start) < plan(a, end) && plan(b, end) < plan(b, start);
  const backward = plan(a, end) < plan(a, start) && plan(b, start) < plan(b, end);
  if (forward === backward) {
    return {
      state: "not_read",
      reason: "cannot_orient",
      lines: 1,
      message: `Neither end of the line on ${layer} in ${where} is clearly nearer one end of ${saved.segment.id}.`,
    };
  }
  const [ps, pe] = forward ? [a, b] : [b, a];
  const lengthMm = plan(ps, pe);
  const below = height === "invert" ? 0 : height === "centerline" ? saved.odMm / 2 : saved.odMm;
  const inverts: Pair = [ps.z - below, pe.z - below];
  const cover = (p: RunPoint, invert: number): number | null => {
    const ground = groundAt(p.x, p.y);
    return ground !== null && Number.isFinite(ground) ? round(ground - (invert + saved.odMm)) : null;
  };
  return {
    state: "read",
    reversed: !forward,
    endsMm: [{ x: round(ps.x), y: round(ps.y) }, { x: round(pe.x), y: round(pe.y) }],
    invertsMm: inverts,
    slope: roundSlope((inverts[1] - inverts[0]) / lengthMm),
    planShiftMm: [plan(ps, start), plan(pe, end)],
    invertShiftMm: [round(inverts[0] - saved.invertsMm[0]), round(inverts[1] - saved.invertsMm[1])],
    endCoverMm: [cover(ps, inverts[0]), cover(pe, inverts[1])],
  };
}

/** Round only when reporting. The re-grade checks the surveyed distances and elevations. */
function reportedLine(line: CadRevisionLine): CadRevisionLine {
  if (line.state !== "read") return line;
  return {
    ...line,
    invertsMm: [round(line.invertsMm[0]), round(line.invertsMm[1])],
    planShiftMm: [round(line.planShiftMm[0]), round(line.planShiftMm[1])],
  };
}

/**
 * Compares saved straight site pipes with one 3D line each in two linked CAD revisions (`civil.cad_utility_revision`):
 * end inverts, slope, plan and invert shift, and cover at the two ends. A read; nothing is changed or connected.
 */
export function reviewCadUtilityRevision(model: ModelState, input: unknown): CadUtilityRevisionReview {
  if (input !== null && typeof input === "object" && !("unit" in input)) {
    throw new Error("State the drawings' unit (mm, cm, m, in or ft). A survey's heights are never read without one.");
  }
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Give two drawing ids, a surface id, the drawings' unit (mm, cm, m, in or ft) and 1 to ${CAD_REVISION_MAX_BINDINGS} bindings of a pipe, a layer and what the line's height marks (invert, centerline or crown).`);
  }
  const spec = parsed.data;
  if (spec.beforeId === spec.afterId) throw new Error("Choose two different drawings to compare.");
  const segments = spec.bindings.map((b) => b.segmentId);
  if (new Set(segments).size !== segments.length) throw new Error("Each pipe may be bound only once.");
  const layers = spec.bindings.map((b) => b.layer.trim().toUpperCase());
  if (new Set(layers).size !== layers.length) throw new Error("Each layer may be bound to only one pipe.");
  const before = readDrawing(model, spec.beforeId, spec.unit);
  const after = readDrawing(model, spec.afterId, spec.unit);
  const get = (key: string) => {
    const el = Object.hasOwn(model.elements, key) ? model.elements[key] : undefined;
    return isLiveElement(el) ? el : undefined;
  };
  const surface = get(spec.surfaceId);
  const ground = surface && String(surface.kind) === GRADING_SURFACE_KIND ? gradingSurfaceQuery(surface) : null;
  if (!ground) {
    throw new Error(`${spec.surfaceId} is not a grading surface with triangles in what the script reads. Include civil.grading_surface in reads.kinds.`);
  }

  const rows = spec.bindings.map(({ segmentId, layer, z: height }): CadRevisionRow => {
    const skip = (reason: CadRevisionPipeSkip): CadRevisionRow => ({ segment: segmentId, layer, z: height, state: "not_read", reason, message: PIPE_MESSAGES[reason] });
    const read = readSavedPipe(model, segmentId, ground.elevationAt);
    if (read.state === "not_read") return skip(read.reason);
    const { saved, recorded, first, last, lengthMm, od } = read;
    const groundAt = (x: number, y: number) => ground.elevationAt(x, y);
    const was = reviewLine(before, layer, height, saved, groundAt);
    const now = reviewLine(after, layer, height, saved, groundAt);
    return {
      segment: segmentId,
      layer,
      z: height,
      state: "read",
      outerDiameterMm: round(od.mm),
      saved: {
        invertBasis: recorded ? "recorded_inverts" : "pipe_geometry",
        invertsMm: [round(first.invertElevationMm), round(last.invertElevationMm)],
        slope: roundSlope((last.invertElevationMm - first.invertElevationMm) / lengthMm),
        endCoverMm: [first.coverMm === null ? null : round(first.coverMm), last.coverMm === null ? null : round(last.coverMm)],
      },
      before: reportedLine(was),
      after: reportedLine(now),
      revisionInvertShiftMm: was.state === "read" && now.state === "read"
        ? [round(now.invertsMm[0] - was.invertsMm[0]), round(now.invertsMm[1] - was.invertsMm[1])]
        : null,
    };
  });
  return { before: before.basis, after: after.basis, surfaceId: spec.surfaceId, unit: spec.unit, rows, note: NOTE };
}

export const CIVIL_CAD_UTILITY_REVISION_READ: PackReadDef = {
  id: "civil.cad_utility_revision",
  label: "Saved straight site pipes against one 3D line each in two linked CAD revisions: inverts, slope, shifts and end cover",
  run: reviewCadUtilityRevision,
};
