// SPDX-License-Identifier: Apache-2.0
import {
  dot3,
  heightFrameOf,
  isLiveElement,
  len3,
  lengthText,
  portInfoIn,
  sameSize,
  sizeLabel,
  sub3,
  unitSystemOf,
  type ModelState,
  type RunSize,
} from "@permitzip/bim-kernel";
import { activePackSet, FITTING_FAMILY_POINT, type PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CAD_SURVEY_PIPE_SYSTEM_KINDS } from "./cad-survey-new-pipe";

const id = z.string().min(1).max(200);
const endSchema = z.enum(["start", "end"]);

const inputSchema = z.strictObject({
  fromSegmentId: id,
  fromEnd: endSchema,
  toSegmentId: id,
  toEnd: endSchema,
  toleranceMm: z.number().finite().min(0).optional(),
});

export type CadSurveyPipeEnd = "start" | "end";

/** Why two named pipe ends cannot be joined directly. Nothing is changed. */
export type CadSurveyJoinRefusal =
  | "same_segment"
  | "not_found"
  | "not_a_straight_pipe"
  | "no_level"
  | "no_system"
  | "not_a_site_pipe"
  | "already_connected"
  | "service_mismatch"
  | "system_mismatch"
  | "size_mismatch"
  | "tolerance_exceeded"
  | "invalid_geometry"
  | "ends_do_not_meet"
  | "ends_do_not_face";

export interface CadSurveyJoinEndpoint {
  readonly segmentId: string;
  readonly end: CadSurveyPipeEnd;
}

interface Common {
  readonly from: CadSurveyJoinEndpoint;
  readonly to: CadSurveyJoinEndpoint;
  readonly toleranceMm: number;
}

/** What joining a surveyed pipe end to one named open end of an existing site pipe would do. */
export type CadSurveyJoinPlan =
  | (Common & { readonly state: "refused"; readonly reason: CadSurveyJoinRefusal; readonly message: string })
  | (Common & {
      readonly state: "join";
      readonly systemId: string;
      readonly systemKind: string;
      readonly systemName: string;
      readonly size: Extract<RunSize, { readonly shape: "pipe" }>;
      readonly gapMm: number;
      readonly angleOffDeg: number;
      readonly message: string;
    });

const r3 = (v: number) => Math.round(v * 1000) / 1000 || 0;
const r2 = (v: number) => Math.round(v * 100) / 100 || 0;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function liveElement(model: ModelState, key: string) {
  const el = Object.hasOwn(model.elements, key) ? model.elements[key] : undefined;
  return isLiveElement(el) ? el : undefined;
}

/** Matches `connect_runs`'s collinearity threshold for pipes. */
function pipeStraightJoinDot(): number {
  const limited = activePackSet()
    .items(FITTING_FAMILY_POINT)
    .some((row) => row.runTurnLimit && row.family.domain === "pipe");
  return limited ? Math.cos((0.5 * Math.PI) / 180) : 0.999;
}

/**
 * Plans joining one named open end of a surveyed site pipe to one named open end of an existing site pipe
 * (`civil.cad_survey_join`). Succeeds only when both ends are open, on the same compatible service/system
 * and matching pipe size, already meet within tolerance, and face each other. No auto-routing or silent
 * jumps. A read; nothing is changed.
 */
export function planCadSurveyJoin(model: ModelState, input: unknown): CadSurveyJoinPlan {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error('Give two named pipe ends (fromSegmentId, fromEnd, toSegmentId, toEnd — each end "start" or "end") and an optional nonnegative toleranceMm.');
  }
  const spec = parsed.data;
  const units = unitSystemOf(model);
  const len = (mm: number) => lengthText(mm, units);
  const modelTol = model.settings.connectorToleranceMm;
  const toleranceMm = spec.toleranceMm ?? modelTol;
  const common: Common = {
    from: { segmentId: spec.fromSegmentId, end: spec.fromEnd },
    to: { segmentId: spec.toSegmentId, end: spec.toEnd },
    toleranceMm,
  };
  const refusePlan = (reason: CadSurveyJoinRefusal, message: string): CadSurveyJoinPlan => ({
    ...common,
    state: "refused",
    reason,
    message,
  });

  if (spec.fromSegmentId === spec.toSegmentId) {
    return refusePlan("same_segment", `Cannot join ${spec.fromSegmentId} to itself. Pick two different site pipes.`);
  }
  if (spec.toleranceMm !== undefined && spec.toleranceMm > modelTol) {
    return refusePlan(
      "tolerance_exceeded",
      `Requested tolerance (${len(spec.toleranceMm)}) exceeds the model's connector tolerance (${len(modelTol)}). Direct joins cannot bridge a wider gap than the model allows.`,
    );
  }

  const readPipe = (segmentId: string) => {
    const el = liveElement(model, segmentId);
    if (el?.kind !== "run_segment") {
      return { ok: false as const, refusal: refusePlan("not_found", `No run segment with id ${segmentId} in what the script reads. Include run_segment in reads.kinds.`) };
    }
    if (el.domain !== "pipe" || el.size.shape !== "pipe" || el.flex) {
      return { ok: false as const, refusal: refusePlan("not_a_straight_pipe", `${segmentId} is not a straight pipe. Only straight site pipes can be joined here.`) };
    }
    const level = liveElement(model, el.levelId);
    if (level?.kind !== "level" || !finite(level.elevationMm)) {
      return { ok: false as const, refusal: refusePlan("no_level", `${segmentId}'s level is not in what the script reads, so its end elevation is unknown. Include levels in reads.`) };
    }
    const system = liveElement(model, el.systemId);
    if (system?.kind !== "mep_system") {
      return { ok: false as const, refusal: refusePlan("no_system", `${segmentId}'s system (${el.systemId}) is not in what the script reads. Include mep_system in reads.kinds.`) };
    }
    if (!CAD_SURVEY_PIPE_SYSTEM_KINDS.has(system.systemKind)) {
      return {
        ok: false as const,
        refusal: refusePlan("not_a_site_pipe", `${segmentId} is on ${system.name} (${system.systemKind}). Only water, sanitary, or storm site pipes may be joined here.`),
      };
    }
    return { ok: true as const, seg: el, size: el.size, system };
  };

  const a = readPipe(spec.fromSegmentId);
  if (!a.ok) return a.refusal;
  const b = readPipe(spec.toSegmentId);
  if (!b.ok) return b.refusal;

  if (a.seg.links[spec.fromEnd]) {
    return refusePlan("already_connected", `${spec.fromSegmentId}'s ${spec.fromEnd} is already connected. Disconnect it first before joining.`);
  }
  if (b.seg.links[spec.toEnd]) {
    return refusePlan("already_connected", `${spec.toSegmentId}'s ${spec.toEnd} is already connected. Disconnect it first before joining.`);
  }

  if (a.system.systemKind !== b.system.systemKind) {
    return refusePlan(
      "service_mismatch",
      `Cannot join ${spec.fromSegmentId} (${a.system.name}, ${a.system.systemKind}) to ${spec.toSegmentId} (${b.system.name}, ${b.system.systemKind}): different services.`,
    );
  }
  if (a.seg.systemId !== b.seg.systemId) {
    return refusePlan(
      "system_mismatch",
      `Cannot join ${spec.fromSegmentId} (${a.system.name}, ${a.seg.systemId}) to ${spec.toSegmentId} (${b.system.name}, ${b.seg.systemId}): different systems.`,
    );
  }
  if (!sameSize(a.size, b.size) || (a.size.materialId ?? null) !== (b.size.materialId ?? null)) {
    return refusePlan(
      "size_mismatch",
      `Cannot join ${spec.fromSegmentId} (${sizeLabel(a.size)}) to ${spec.toSegmentId} (${sizeLabel(b.size)}): size or material does not match.`,
    );
  }

  const frame = heightFrameOf(a.seg);
  const ia = portInfoIn(model.elements, { elementId: a.seg.id, port: spec.fromEnd }, frame);
  const ib = portInfoIn(model.elements, { elementId: b.seg.id, port: spec.toEnd }, frame);
  if (!ia || !ib) {
    return refusePlan("invalid_geometry", `Could not resolve the open end geometry of ${spec.fromSegmentId} or ${spec.toSegmentId}.`);
  }

  const gapMm = len3(sub3(ia.position, ib.position));
  if (gapMm > toleranceMm) {
    return refusePlan(
      "ends_do_not_meet",
      `${spec.fromSegmentId}'s ${spec.fromEnd} and ${spec.toSegmentId}'s ${spec.toEnd} are ${len(gapMm)} apart, more than the ${len(toleranceMm)} tolerance. Ends must already meet; no auto-routing or jump is performed.`,
    );
  }

  const dot = dot3(ia.direction, ib.direction);
  const angleOffDeg = r2((Math.acos(Math.max(-1, Math.min(1, -dot))) * 180) / Math.PI);
  const straightDot = pipeStraightJoinDot();
  if (dot > -straightDot) {
    return refusePlan(
      "ends_do_not_face",
      `${spec.fromSegmentId}'s ${spec.fromEnd} and ${spec.toSegmentId}'s ${spec.toEnd} do not face each other (${angleOffDeg.toFixed(1)}° off collinear). Route a fitting or bend between them instead.`,
    );
  }

  return {
    ...common,
    state: "join",
    systemId: a.seg.systemId,
    systemKind: a.system.systemKind,
    systemName: a.system.name,
    size: a.size,
    gapMm: r3(gapMm),
    angleOffDeg,
    message: `Join ${spec.fromSegmentId}'s ${spec.fromEnd} to ${spec.toSegmentId}'s ${spec.toEnd} on ${a.system.name} (${sizeLabel(a.size)}; gap ${len(gapMm)}).`,
  };
}

export const CIVIL_CAD_SURVEY_JOIN_READ: PackReadDef = {
  id: "civil.cad_survey_join",
  label: "Plan joining a surveyed site pipe end to one named open end of an existing site pipe when both ends are open, compatible, meet within tolerance, and face each other",
  run: planCadSurveyJoin,
};
