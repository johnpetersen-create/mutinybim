// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type CadUnit, type ModelState } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import {
  readDrawing,
  readSavedPipe,
  reviewLine,
  type CadLineHeight,
  type CadRevisionDrawing,
  type CadRevisionLineSkip,
  type CadRevisionPipeSkip,
} from "./cad-utility-revision";

/** Default: a surveyed end within this of the saved invert is the end the re-grade holds. */
export const CAD_REGRADE_DEFAULT_TOLERANCE_MM = 3;
/** Default: the surveyed line's ends may sit this far in plan from the saved pipe's ends. */
export const CAD_REGRADE_DEFAULT_PLAN_TOLERANCE_MM = 100;

const id = z.string().min(1).max(200);
const inputSchema = z.strictObject({
  drawingId: id,
  unit: z.enum(["mm", "cm", "m", "in", "ft"]),
  segmentId: id,
  layer: z.string().trim().min(1).max(255),
  z: z.enum(["invert", "centerline", "crown"]),
  toleranceMm: z.number().finite().min(0).max(100).optional(),
  planToleranceMm: z.number().finite().min(0).max(5_000).optional(),
});

/** Why a pipe is not re-graded to the survey. Nothing is changed. */
export type CadRegradeRefusal =
  | CadRevisionPipeSkip
  | CadRevisionLineSkip
  | "recorded_inverts"
  | "plan_shift"
  | "both_ends_moved"
  | "fall_changes";

type Pair = readonly [number, number];

interface Common {
  readonly segment: string;
  readonly layer: string;
  readonly z: CadLineHeight;
  readonly drawing: CadRevisionDrawing;
  readonly unit: CadUnit;
  readonly toleranceMm: number;
  readonly planToleranceMm: number;
}

interface Compared extends Common {
  /** Saved inverts at the pipe's start and end, from its geometry. */
  readonly savedInvertsMm: Pair;
  /** The surveyed line's inverts, matched to the pipe's start and end. */
  readonly surveyInvertsMm: Pair;
  /** Surveyed minus saved, at start and end. */
  readonly invertShiftMm: Pair;
  /** Plan distance from each saved end to the matched surveyed end. The re-grade keeps the saved plan position. */
  readonly planShiftMm: Pair;
  /** True when the surveyed line was drawn from the pipe's end towards its start. */
  readonly reversed: boolean;
  /** Rise over run from start to end, saved and surveyed. Negative falls towards the end. */
  readonly savedSlope: number;
  readonly surveySlope: number;
}

/** What the re-grade would do to one pipe. The kit makes the edit with `routes.slope`; this read changes nothing. */
export type CadSurveyRegradePlan =
  | (Common & { readonly state: "refused"; readonly reason: CadRegradeRefusal; readonly message: string })
  | (Compared & { readonly state: "matches"; readonly message: string })
  | (Compared & {
      readonly state: "regrade";
      /** The end whose surveyed invert already matches: it keeps its height. The other end moves to the survey. */
      readonly hold: "start" | "end";
      /** The end the pipe drains towards, saved and surveyed alike. */
      readonly downstream: "start" | "end";
      /** `routes.slope`'s `keep` for this hold. */
      readonly keep: "downstream" | "upstream";
      /** Fall over the saved plan length that lands the moving end on the surveyed invert. */
      readonly fallMm: number;
      readonly planLengthMm: number;
      /** Inverts after the re-grade: the held end as saved, the moving end as surveyed. */
      readonly targetInvertsMm: Pair;
      readonly message: string;
    });

const round = (mm: number) => Math.round(mm * 10) / 10 || 0;
const roundSlope = (s: number) => Math.round(s * 1e6) / 1e6 || 0;

/**
 * Plans a re-grade of one saved straight site pipe to its surveyed line in one linked CAD drawing
 * (`civil.cad_survey_regrade`): the end whose surveyed invert matches the saved one is held, and the
 * other end moves to the surveyed invert. Plan position is kept. A read; nothing is changed.
 */
export function planCadSurveyRegrade(model: ModelState, input: unknown): CadSurveyRegradePlan {
  if (input !== null && typeof input === "object" && !("unit" in input)) {
    throw new Error("State the drawing's unit (mm, cm, m, in or ft). A survey's heights are never read without one.");
  }
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error("Give one drawing id, the drawing's unit (mm, cm, m, in or ft), one pipe, its layer and what the line's height marks (invert, centerline or crown). Tolerances are 0 to 100 mm (invert) and 0 to 5000 mm (plan).");
  }
  const spec = parsed.data;
  const units = unitSystemOf(model);
  const len = (mm: number) => lengthText(mm, units);
  const drawing = readDrawing(model, spec.drawingId, spec.unit);
  const toleranceMm = spec.toleranceMm ?? CAD_REGRADE_DEFAULT_TOLERANCE_MM;
  const planToleranceMm = spec.planToleranceMm ?? CAD_REGRADE_DEFAULT_PLAN_TOLERANCE_MM;
  const common: Common = { segment: spec.segmentId, layer: spec.layer, z: spec.z, drawing: drawing.basis, unit: spec.unit, toleranceMm, planToleranceMm };
  const refuse = (reason: CadRegradeRefusal, message: string): CadSurveyRegradePlan => ({ ...common, state: "refused", reason, message });

  const pipe = readSavedPipe(model, spec.segmentId, () => null);
  if (pipe.state === "not_read") return refuse(pipe.reason, pipe.message);
  if (pipe.recorded) {
    return refuse("recorded_inverts", `${spec.segmentId} has recorded end inverts. A re-grade moves the pipe's geometry and would leave them stale, so it is not re-graded. Remove the recorded inverts first, or edit them.`);
  }
  const line = reviewLine(drawing, spec.layer, spec.z, pipe.saved, () => null);
  if (line.state === "not_read") return refuse(line.reason, line.message);

  const saved = pipe.saved.invertsMm;
  const survey = line.invertsMm;
  const lengthMm = pipe.lengthMm;
  const compared: Compared = {
    ...common,
    savedInvertsMm: [round(saved[0]), round(saved[1])],
    surveyInvertsMm: [round(survey[0]), round(survey[1])],
    invertShiftMm: line.invertShiftMm,
    planShiftMm: [round(line.planShiftMm[0]), round(line.planShiftMm[1])],
    reversed: line.reversed,
    savedSlope: roundSlope((saved[1] - saved[0]) / lengthMm),
    surveySlope: line.slope,
  };
  const off = Math.max(...line.planShiftMm);
  if (off > planToleranceMm) {
    return refuse("plan_shift", `The surveyed line on ${spec.layer} sits ${len(off)} in plan from ${spec.segmentId}'s end, more than ${len(planToleranceMm)}. A re-grade keeps the pipe's plan position, so check the binding or move the pipe first.`);
  }
  const shift = [survey[0] - saved[0], survey[1] - saved[1]] as const;
  const near = shift.map((d) => Math.abs(d) <= toleranceMm);
  if (near[0] && near[1]) {
    return { ...compared, state: "matches", message: `${spec.segmentId} is within ${len(toleranceMm)} of the survey at both ends. Nothing to re-grade.` };
  }
  if (!near[0] && !near[1]) {
    return refuse("both_ends_moved", `Both ends of ${spec.segmentId} moved in the survey (${len(shift[0])} at its start, ${len(shift[1])} at its end). A re-grade holds one end, so it would not reach the survey. Not re-graded.`);
  }
  const surveyFall = survey[0] - survey[1];
  const savedFall = saved[0] - saved[1];
  if (Math.abs(surveyFall) <= 0.1) {
    return refuse("fall_changes", `The survey shows ${spec.segmentId} level. A re-grade keeps the way a pipe drains, so a level pipe is not re-graded.`);
  }
  if (Math.abs(savedFall) > 0.1 && Math.sign(surveyFall) !== Math.sign(savedFall)) {
    return refuse("fall_changes", `The survey has ${spec.segmentId} draining the other way from the saved pipe. Not re-graded; check the binding and the survey.`);
  }
  const downstream = surveyFall > 0 ? "end" : "start";
  const hold = near[0] ? "start" : "end";
  const [held, moving] = hold === "start" ? [0, 1] as const : [1, 0] as const;
  const target: [number, number] = [saved[0], saved[1]];
  target[moving] = survey[moving];
  // The held invert can differ from its shot by the full tolerance. Using an
  // unsigned fall in that case could send the moving end away from the shot.
  const targetFall = target[0] - target[1];
  if (Math.abs(targetFall) <= 0.1 || Math.sign(targetFall) !== Math.sign(surveyFall)) {
    return refuse("fall_changes", `Holding ${spec.segmentId}'s ${hold} would leave the pipe level or draining away from the surveyed low end. Check the binding and the tolerance.`);
  }
  const fallMm = Math.abs(targetFall);
  return {
    ...compared,
    state: "regrade",
    hold,
    downstream,
    keep: hold === downstream ? "downstream" : "upstream",
    fallMm: Math.round(fallMm * 1000) / 1000,
    planLengthMm: Math.round(lengthMm * 1000) / 1000,
    targetInvertsMm: [round(target[0]), round(target[1])],
    message: `Hold ${spec.segmentId}'s ${hold} at ${len(saved[held])}; move its ${hold === "start" ? "end" : "start"} ${len(shift[moving])} to the surveyed ${len(survey[moving])}. Plan position is kept.`,
  };
}

export const CIVIL_CAD_SURVEY_REGRADE_READ: PackReadDef = {
  id: "civil.cad_survey_regrade",
  label: "How one saved straight site pipe would be re-graded to its surveyed line in a linked CAD drawing: which end is held and the new fall",
  run: planCadSurveyRegrade,
};
