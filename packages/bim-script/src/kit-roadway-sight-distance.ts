// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export const ROADWAY_SIGHT_DISTANCE_CALC_ID = "civil.roadway_sight_distance" as const;

export type RoadwayDsdManeuver = "A" | "B" | "C" | "D" | "E";
export type RoadwayVerticalCurveKind = "crest" | "sag";
export type RoadwaySightDistanceStatus = "PASS" | "FAIL";
export type RoadwayVerticalCurveRegime = "L>=S" | "L<S";
export type RoadwayVerticalControllingCriterion = "stopping_sight_distance" | "headlight_sight_distance" | "rider_comfort";

export interface RoadwayVerticalCurveSpec {
  readonly kind: RoadwayVerticalCurveKind;
  readonly g1_pct: number;
  readonly g2_pct: number;
  readonly provided_length_ft?: number;
  readonly h1_eye_ft?: number;
  readonly h2_object_ft?: number;
  readonly headlight_height_ft?: number;
  readonly headlight_angle_deg?: number;
}

export interface RoadwayHorizontalCurveSpec {
  readonly radius_ft: number;
  readonly provided_offset_ft?: number;
  readonly lane_width_ft?: number;
  readonly superelevation_pct?: number;
  readonly max_side_friction_f?: number;
}

export interface RoadwaySightDistanceSpec {
  readonly mark?: string;
  readonly design_speed_mph: number;
  readonly grade_pct?: number;
  readonly reaction_time_s?: number;
  readonly deceleration_ft_s2?: number;
  readonly vertical_curve?: RoadwayVerticalCurveSpec;
  readonly horizontal_curve?: RoadwayHorizontalCurveSpec;
  readonly dsd_maneuver?: RoadwayDsdManeuver;
  readonly include_passing_sight?: boolean;
}

export interface RoadwayVerticalCurveResult {
  readonly kind: RoadwayVerticalCurveKind;
  readonly g1Pct: number;
  readonly g2Pct: number;
  readonly algebraicDiffPct: number;
  readonly controllingSsdFt: number;
  readonly h1EyeFt: number | null;
  readonly h2ObjectFt: number | null;
  readonly headlightHeightFt: number | null;
  readonly headlightAngleDeg: number | null;
  readonly lMinLGeSFt: number;
  readonly lMinLLtSRawFt: number;
  readonly lMinLLtSFt: number;
  readonly governingRegime: RoadwayVerticalCurveRegime;
  readonly lMinSightFt: number;
  readonly lComfortFt: number | null;
  readonly controllingCriterion: RoadwayVerticalControllingCriterion;
  readonly lMinFt: number;
  readonly kMin: number;
  readonly providedLengthFt: number | null;
  readonly kProvided: number | null;
  readonly passesLength: boolean | null;
  readonly drainageAdvisory: boolean;
}

export interface RoadwayHorizontalCurveResult {
  readonly radiusFt: number;
  readonly laneWidthFt: number;
  readonly superelevationPct: number;
  readonly superelevationSource: "input" | "default_6pct";
  readonly fMax: number;
  readonly fMaxSource: "input" | "aashto_table_3_7";
  readonly controllingSsdFt: number;
  readonly rMinFt: number;
  readonly passesRadius: boolean;
  readonly hsoFt: number;
  readonly hsoHalfAngleDeg: number;
  readonly providedOffsetFt: number | null;
  readonly passesHso: boolean | null;
}

export interface RoadwaySightDistanceDetail {
  readonly mark: string | null;
  readonly status: RoadwaySightDistanceStatus;
  readonly failedChecks: readonly string[];
  readonly designSpeedMph: number;
  readonly gradePct: number;
  readonly reactionTimeS: number;
  readonly decelerationFtS2: number;
  readonly brakeReactionDistanceFt: number;
  readonly brakingDistanceLevelFt: number;
  readonly ssdLevelFt: number;
  readonly ssdLevelDesignFt: number;
  readonly brakingDistanceFt: number;
  readonly ssdFt: number;
  readonly ssdDesignFt: number;
  readonly verticalCurve: RoadwayVerticalCurveResult | null;
  readonly horizontalCurve: RoadwayHorizontalCurveResult | null;
  readonly dsdManeuver: RoadwayDsdManeuver | null;
  readonly dsdFt: number | null;
  readonly dsdBelowTableMin: boolean;
  readonly psdFt: number | null;
  readonly psdBelowTableMin: boolean;
}

export interface RoadwaySightDistanceCheckResult {
  readonly calc: "civil.roadway_sight_distance";
  readonly status: RoadwaySightDistanceStatus;
  readonly detail: RoadwaySightDistanceDetail;
  readonly calculation: RunResult;
}

export interface RoadwaySightDistanceBlockResult {
  readonly template: "civil.roadway_sight_distance";
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

const ALLOWED_OPTIONS = knownOptionKeys<RoadwaySightDistanceSpec>({
  mark: true,
  design_speed_mph: true,
  grade_pct: true,
  reaction_time_s: true,
  deceleration_ft_s2: true,
  vertical_curve: true,
  horizontal_curve: true,
  dsd_maneuver: true,
  include_passing_sight: true,
});

const VERTICAL_CURVE_OPTIONS = knownOptionKeys<RoadwayVerticalCurveSpec>({
  kind: true,
  g1_pct: true,
  g2_pct: true,
  provided_length_ft: true,
  h1_eye_ft: true,
  h2_object_ft: true,
  headlight_height_ft: true,
  headlight_angle_deg: true,
});

const HORIZONTAL_CURVE_OPTIONS = knownOptionKeys<RoadwayHorizontalCurveSpec>({
  radius_ft: true,
  provided_offset_ft: true,
  lane_width_ft: true,
  superelevation_pct: true,
  max_side_friction_f: true,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNestedOptions(spec: RoadwaySightDistanceSpec, label: string): void {
  if (isRecord(spec.vertical_curve)) {
    assertKnownOptions(spec.vertical_curve, VERTICAL_CURVE_OPTIONS, `${label} vertical_curve`);
  }
  if (isRecord(spec.horizontal_curve)) {
    assertKnownOptions(spec.horizontal_curve, HORIZONTAL_CURVE_OPTIONS, `${label} horizontal_curve`);
  }
}

/**
 * Evaluate AASHTO Green Book (7th Ed., Ch. 3) roadway Stopping Sight Distance (SSD),
 * crest and sag vertical curve minimum lengths & K-values, horizontal curve minimum
 * radius & sightline offset (HSO / M), Decision Sight Distance (Maneuvers A-E), and
 * two-lane Passing Sight Distance (`civil.roadway_sight_distance`). Read-only.
 */
function roadwaySightDistance(ctx: ScriptContext, spec: RoadwaySightDistanceSpec): RoadwaySightDistanceCheckResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "civil.roadwaySightDistance");
  assertNestedOptions(spec, "civil.roadwaySightDistance");
  const calculation = ctx.calc({ calc: ROADWAY_SIGHT_DISTANCE_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`${ROADWAY_SIGHT_DISTANCE_CALC_ID} did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as RoadwaySightDistanceDetail;
  return { calc: ROADWAY_SIGHT_DISTANCE_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `civil.roadway_sight_distance` calculation sheet block spec
 * (`{ template, options }`) to pass directly into
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
 */
function roadwaySightDistanceBlock(spec: RoadwaySightDistanceSpec): RoadwaySightDistanceBlockResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "civil.roadwaySightDistanceBlock");
  assertNestedOptions(spec, "civil.roadwaySightDistanceBlock");
  if (typeof spec.design_speed_mph !== "number" || !Number.isFinite(spec.design_speed_mph) || spec.design_speed_mph < 15 || spec.design_speed_mph > 80) {
    throw new ScriptRunError("civil.roadwaySightDistanceBlock: design_speed_mph must be a finite number between 15 and 80 mph.");
  }
  const options: Record<string, string | number | boolean> = {
    design_speed_mph: spec.design_speed_mph,
  };
  if (spec.mark !== undefined) options.mark = spec.mark;
  if (spec.grade_pct !== undefined) options.grade_pct = spec.grade_pct;
  if (spec.reaction_time_s !== undefined) options.reaction_time_s = spec.reaction_time_s;
  if (spec.deceleration_ft_s2 !== undefined) options.deceleration_ft_s2 = spec.deceleration_ft_s2;
  if (spec.vertical_curve !== undefined) {
    const vc = spec.vertical_curve;
    options.vc_kind = vc.kind;
    options.vc_g1_pct = vc.g1_pct;
    options.vc_g2_pct = vc.g2_pct;
    if (vc.provided_length_ft !== undefined) options.vc_provided_length_ft = vc.provided_length_ft;
    if (vc.h1_eye_ft !== undefined) options.vc_h1_eye_ft = vc.h1_eye_ft;
    if (vc.h2_object_ft !== undefined) options.vc_h2_object_ft = vc.h2_object_ft;
    if (vc.headlight_height_ft !== undefined) options.vc_headlight_height_ft = vc.headlight_height_ft;
    if (vc.headlight_angle_deg !== undefined) options.vc_headlight_angle_deg = vc.headlight_angle_deg;
  }
  if (spec.horizontal_curve !== undefined) {
    const hc = spec.horizontal_curve;
    options.hc_radius_ft = hc.radius_ft;
    if (hc.provided_offset_ft !== undefined) options.hc_provided_offset_ft = hc.provided_offset_ft;
    if (hc.lane_width_ft !== undefined) options.hc_lane_width_ft = hc.lane_width_ft;
    if (hc.superelevation_pct !== undefined) options.hc_superelevation_pct = hc.superelevation_pct;
    if (hc.max_side_friction_f !== undefined) options.hc_max_side_friction_f = hc.max_side_friction_f;
  }
  if (spec.dsd_maneuver !== undefined) options.dsd_maneuver = spec.dsd_maneuver;
  if (spec.include_passing_sight !== undefined) options.include_passing_sight = spec.include_passing_sight;
  return { template: ROADWAY_SIGHT_DISTANCE_CALC_ID, options };
}

export const roadwaySightDistanceKit = Object.freeze({
  roadwaySightDistance,
  roadwaySightDistanceBlock,
});
