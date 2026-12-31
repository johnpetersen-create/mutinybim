// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  draftElements,
  finish,
  guard,
  isLiveElement,
  lengthText,
  refuse,
  shortestStraightMm,
  sizeLabel,
  TrackedReader,
  underlayHostLevelId,
  unitSystemOf,
  type CadUnit,
  type ModelState,
  type ParamValue,
  type RunPoint,
  type RunSegment,
  type RunSize,
} from "@permitzip/bim-kernel";
import {
  END_INVERT_KEY,
  OUTER_DIAMETER_KEY,
  START_INVERT_KEY,
  type PackCommandDef,
  type PackReadDef,
} from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import {
  readDrawing,
  readSingleSurveyLine,
  type CadLineHeight,
  type CadRevisionDrawing,
} from "./cad-utility-revision";
import { CIVIL_PARAM, CIVIL_STORM_SERVICE } from "./ids";
import { UTILITY_PARAM, UTILITY_SERVICE } from "./utility-catalog";
import { sitePipeOuterDiameter } from "./utility-ground-profile";

/** System kinds accepted for surveyed site water, sanitary, and storm pipes. */
export const CAD_SURVEY_PIPE_SYSTEM_KINDS: ReadonlySet<string> = new Set([
  UTILITY_SERVICE.water,
  UTILITY_SERVICE.fireWater,
  UTILITY_SERVICE.sanitary,
  CIVIL_STORM_SERVICE,
  "domestic_cold_water",
  "domestic_hot_water",
  "domestic_hot_water_return",
  "sanitary",
  "storm",
]);

const id = z.string().min(1).max(200);
const offsetSchema = z.strictObject({
  xMm: z.number().finite().default(0),
  yMm: z.number().finite().default(0),
  zMm: z.number().finite().default(0),
});

const planInputSchema = z.strictObject({
  underlayId: id,
  unit: z.enum(["mm", "cm", "m", "in", "ft"]),
  layer: z.string().trim().min(1).max(255),
  z: z.enum(["invert", "centerline", "crown"]),
  templateSegmentId: id,
  offset: offsetSchema.optional(),
  segmentId: id.optional(),
});

const addCommandSchema = z.strictObject({
  type: z.literal("civil.add_cad_survey_pipe"),
  segmentId: id,
  underlayId: id,
  unit: z.enum(["mm", "cm", "m", "in", "ft"]),
  layer: z.string().trim().min(1).max(255),
  z: z.enum(["invert", "centerline", "crown"]),
  templateSegmentId: id,
  offset: offsetSchema.optional(),
});

/** Why a surveyed CAD pipe cannot be added. Nothing is changed. */
export type CadSurveyNewPipeRefusal =
  | "not_found"
  | "not_a_straight_pipe"
  | "no_system"
  | "not_a_site_pipe"
  | "no_level"
  | "outer_diameter_unknown"
  | "no_line"
  | "several_lines"
  | "flat_line"
  | "zero_length"
  | "too_short"
  | "already_exists";

export interface CadSurveyOffsetMm {
  readonly xMm: number;
  readonly yMm: number;
  readonly zMm: number;
}

interface Common {
  readonly underlay: CadRevisionDrawing;
  readonly unit: CadUnit;
  readonly layer: string;
  readonly z: CadLineHeight;
  readonly templateSegmentId: string;
  readonly offsetMm: CadSurveyOffsetMm;
}

export interface CadSurveyNewPipeTemplate {
  readonly segmentId: string;
  readonly systemId: string;
  readonly systemKind: string;
  readonly systemName: string;
  readonly levelId: string;
  readonly size: Extract<RunSize, { readonly shape: "pipe" }>;
  readonly outerDiameterMm: number;
  readonly diameterBasis: "recorded_outer_diameter" | "pipe_table";
}

/** What adding one new surveyed pipe from a CAD revision would place. Both ends are left unconnected. */
export type CadSurveyNewPipePlan =
  | (Common & { readonly state: "refused"; readonly reason: CadSurveyNewPipeRefusal; readonly message: string })
  | (Common & {
      readonly state: "add";
      readonly segmentId?: string;
      readonly template: CadSurveyNewPipeTemplate;
      /** Level-relative centerline endpoints in mm on the template pipe's level. */
      readonly startMm: RunPoint;
      readonly endMm: RunPoint;
      /** Surveyed start and end invert elevations (model elevation, mm), recorded on the new pipe. */
      readonly invertsMm: readonly [number, number];
      readonly planLengthMm: number;
      /** Rise over run from start to end. Negative falls towards the end. */
      readonly slope: number;
      readonly connected: false;
      readonly message: string;
    });

const r3 = (v: number) => Math.round(v * 1000) / 1000 || 0;
const roundSlope = (s: number) => Math.round(s * 1e6) / 1e6 || 0;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Values copied from the template pipe (hydraulic/pipe-class/OD metadata, never its own inverts or name). */
const COPIED_TEMPLATE_VALUE_KEYS: readonly string[] = [
  OUTER_DIAMETER_KEY,
  CIVIL_PARAM.manningN,
  UTILITY_PARAM.hazenWilliamsC,
  UTILITY_PARAM.minCover,
  UTILITY_PARAM.pipeClass,
  UTILITY_PARAM.jointRestraint,
];

function liveElement(model: ModelState, key: string) {
  const el = Object.hasOwn(model.elements, key) ? model.elements[key] : undefined;
  return isLiveElement(el) ? el : undefined;
}

/**
 * Plans placing one new straight site pipe from a single 3D line on a named layer in a linked CAD drawing
 * (`civil.cad_survey_new_pipe`). Copies size, material, service/system, level, and OD from a named existing
 * water, sanitary, or storm pipe. Leaves both ends unconnected. A read; nothing is changed.
 */
export function planCadSurveyNewPipe(model: ModelState, input: unknown): CadSurveyNewPipePlan {
  if (input !== null && typeof input === "object" && !("unit" in input)) {
    throw new Error("State the drawing's unit (mm, cm, m, in or ft). A survey's heights are never read without one.");
  }
  const parsed = planInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error("Give one linked drawing id (underlayId), its unit (mm, cm, m, in or ft), a layer with one 3D line, what its height marks (invert, centerline or crown), and a templateSegmentId (an existing water, sanitary, or storm pipe).");
  }
  const spec = parsed.data;
  const units = unitSystemOf(model);
  const len = (mm: number) => lengthText(mm, units);
  const drawing = readDrawing(model, spec.underlayId, spec.unit);
  const offsetMm: CadSurveyOffsetMm = {
    xMm: spec.offset?.xMm ?? 0,
    yMm: spec.offset?.yMm ?? 0,
    zMm: spec.offset?.zMm ?? 0,
  };
  const common: Common = {
    underlay: drawing.basis,
    unit: spec.unit,
    layer: spec.layer,
    z: spec.z,
    templateSegmentId: spec.templateSegmentId,
    offsetMm,
  };
  const refusePlan = (reason: CadSurveyNewPipeRefusal, message: string): CadSurveyNewPipePlan => ({
    ...common,
    state: "refused",
    reason,
    message,
  });

  if (spec.segmentId !== undefined && liveElement(model, spec.segmentId) !== undefined) {
    return refusePlan("already_exists", `An element with id ${spec.segmentId} already exists in the model.`);
  }

  const template = liveElement(model, spec.templateSegmentId);
  if (template?.kind !== "run_segment") {
    return refusePlan("not_found", `No run segment with id ${spec.templateSegmentId} in what the script reads. Include run_segment in reads.kinds.`);
  }
  if (template.domain !== "pipe" || template.size.shape !== "pipe" || template.flex) {
    return refusePlan("not_a_straight_pipe", `${spec.templateSegmentId} is not a straight pipe. Choose an existing straight water, sanitary, or storm pipe as the template.`);
  }
  const system = liveElement(model, template.systemId);
  if (system?.kind !== "mep_system") {
    return refusePlan("no_system", `${spec.templateSegmentId}'s system (${template.systemId}) is not in what the script reads. Include mep_system in reads.kinds.`);
  }
  if (!CAD_SURVEY_PIPE_SYSTEM_KINDS.has(system.systemKind)) {
    return refusePlan(
      "not_a_site_pipe",
      `${spec.templateSegmentId} is on ${system.name} (${system.systemKind}). Only water, sanitary, or storm pipes may be used as a template.`,
    );
  }
  const level = liveElement(model, template.levelId);
  if (level?.kind !== "level" || !finite(level.elevationMm)) {
    return refusePlan("no_level", `${spec.templateSegmentId}'s level is not in what the script reads, so its height is unknown. Include levels in reads.`);
  }
  const od = sitePipeOuterDiameter(template);
  if (!od) {
    return refusePlan("outer_diameter_unknown", `The outside diameter of ${spec.templateSegmentId} is not recorded and the pipe table does not list this size.`);
  }

  const line = readSingleSurveyLine(drawing, spec.layer);
  if (line.state === "not_read") return refusePlan(line.reason, line.message);

  const [rawA, rawB] = line.ends;
  const pA: RunPoint = { x: rawA.x + offsetMm.xMm, y: rawA.y + offsetMm.yMm, z: rawA.z + offsetMm.zMm };
  const pB: RunPoint = { x: rawB.x + offsetMm.xMm, y: rawB.y + offsetMm.yMm, z: rawB.z + offsetMm.zMm };
  if (![pA.x, pA.y, pA.z, pB.x, pB.y, pB.z].every(finite)) {
    return refusePlan("zero_length", `The surveyed line on ${spec.layer} in ${drawing.basis.name} has non-finite coordinates.`);
  }

  const dx = pB.x - pA.x;
  const dy = pB.y - pA.y;
  const dz = pB.z - pA.z;
  const length3dMm = Math.hypot(dx, dy, dz);
  const planLengthMm = Math.hypot(dx, dy);
  if (!(length3dMm > 1e-6)) {
    return refusePlan("zero_length", `The surveyed line on ${spec.layer} in ${drawing.basis.name} has zero length.`);
  }
  if (!(planLengthMm > 1e-6)) {
    return refusePlan("zero_length", `The surveyed line on ${spec.layer} in ${drawing.basis.name} has no length in plan (it is vertical).`);
  }
  const shortest = shortestStraightMm(model.settings, template.size);
  if (length3dMm < shortest - 1e-3) {
    return refusePlan(
      "too_short",
      `The surveyed line on ${spec.layer} is ${len(length3dMm)} long, shorter than the ${len(shortest)} minimum straight pipe length.`,
    );
  }

  const belowInvert = spec.z === "invert" ? 0 : spec.z === "centerline" ? od.mm / 2 : od.mm;
  const toCenter = spec.z === "invert" ? od.mm / 2 : spec.z === "centerline" ? 0 : -od.mm / 2;
  const startInvertMm = r3(pA.z - belowInvert);
  const endInvertMm = r3(pB.z - belowInvert);
  const startMm: RunPoint = { x: r3(pA.x), y: r3(pA.y), z: r3(pA.z + toCenter - level.elevationMm) };
  const endMm: RunPoint = { x: r3(pB.x), y: r3(pB.y), z: r3(pB.z + toCenter - level.elevationMm) };
  const slope = roundSlope((endInvertMm - startInvertMm) / planLengthMm);

  return {
    ...common,
    state: "add",
    ...(spec.segmentId !== undefined ? { segmentId: spec.segmentId } : {}),
    template: {
      segmentId: template.id,
      systemId: system.id,
      systemKind: system.systemKind,
      systemName: system.name,
      levelId: level.id,
      size: template.size,
      outerDiameterMm: r3(od.mm),
      diameterBasis: od.basis,
    },
    startMm,
    endMm,
    invertsMm: [startInvertMm, endInvertMm],
    planLengthMm: r3(planLengthMm),
    slope,
    connected: false,
    message: `Add unconnected ${sizeLabel(template.size)} pipe on ${system.name} from layer ${spec.layer} (${len(planLengthMm)} in plan; inverts ${len(startInvertMm)} to ${len(endInvertMm)}).`,
  };
}

export const CIVIL_CAD_SURVEY_NEW_PIPE_READ: PackReadDef = {
  id: "civil.cad_survey_new_pipe",
  label: "Plan adding one new straight site pipe from a 3D line in a linked CAD survey, copying an existing pipe's size, material, service and OD, left unconnected",
  run: planCadSurveyNewPipe,
};

/** Pack command that places one unconnected straight site pipe from a linked 3D CAD survey line (`civil.add_cad_survey_pipe`). */
export const ADD_CAD_SURVEY_PIPE_COMMAND: PackCommandDef = {
  type: "civil.add_cad_survey_pipe",
  schema: addCommandSchema,
  execute(model, command) {
    return guard(() => {
      const parsed = addCommandSchema.safeParse(command);
      if (!parsed.success) refuse("invalid_value", "Give segmentId, underlayId, unit, layer, z (invert, centerline or crown), templateSegmentId, and optional offset.");
      const cmd = parsed.data;
      let plan: CadSurveyNewPipePlan;
      try {
        plan = planCadSurveyNewPipe(model, {
          underlayId: cmd.underlayId,
          unit: cmd.unit,
          layer: cmd.layer,
          z: cmd.z,
          templateSegmentId: cmd.templateSegmentId,
          ...(cmd.offset !== undefined ? { offset: cmd.offset } : {}),
          segmentId: cmd.segmentId,
        });
      } catch (err) {
        refuse("invalid_value", err instanceof Error ? err.message : String(err));
      }
      if (plan.state === "refused") {
        const code = plan.reason === "already_exists" ? "already_exists" : plan.reason === "not_found" || plan.reason === "no_level" || plan.reason === "no_system" ? "element_not_found" : plan.reason === "too_short" ? "min_straight_length" : "invalid_value";
        refuse(code, plan.message, [asElementId(cmd.templateSegmentId)]);
      }

      const reader = new TrackedReader(model);
      const underlayEl = reader.get(asElementId(cmd.underlayId));
      if (underlayEl.kind === "drawing_underlay") {
        const hostLevel = underlayHostLevelId(underlayEl);
        if (hostLevel) reader.find(asElementId(hostLevel));
      }
      const templateEl = reader.get(asElementId(cmd.templateSegmentId));
      if (templateEl.kind !== "run_segment" || templateEl.size.shape !== "pipe") {
        refuse("wrong_kind", `${cmd.templateSegmentId} is not a straight pipe.`, [asElementId(cmd.templateSegmentId)]);
      }
      reader.get(templateEl.levelId);
      reader.get(templateEl.systemId);
      const segId = asElementId(cmd.segmentId);
      reader.find(segId);

      const values: Record<string, ParamValue> = {};
      if (templateEl.values) {
        for (const key of COPIED_TEMPLATE_VALUE_KEYS) {
          if (Object.hasOwn(templateEl.values, key)) {
            const val = templateEl.values[key];
            if (val !== undefined) values[key] = val;
          }
        }
      }
      values[START_INVERT_KEY] = plan.invertsMm[0];
      values[END_INVERT_KEY] = plan.invertsMm[1];

      const newSeg: RunSegment = {
        id: segId,
        kind: "run_segment",
        version: 0,
        authoredRev: {},
        ...(templateEl.partition ? { partition: templateEl.partition } : {}),
        domain: "pipe",
        systemId: templateEl.systemId,
        levelId: templateEl.levelId,
        start: plan.startMm,
        end: plan.endMm,
        size: { ...templateEl.size },
        ...(templateEl.insulation ? { insulation: templateEl.insulation } : {}),
        links: {},
        branches: [],
        flow: 0,
        values,
      };
      const working = draftElements(model.elements);
      working[segId] = newSeg;
      return finish(reader, working, [segId], [], () => [], { summary: [plan.message] });
    });
  },
};
