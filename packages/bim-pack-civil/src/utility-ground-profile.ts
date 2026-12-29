// SPDX-License-Identifier: Apache-2.0
import { isLiveElement, pipeDims, pipeSpec, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { END_INVERT_KEY, evaluateRunCoverDepth, OUTER_DIAMETER_KEY, START_INVERT_KEY, surfaceProfileAlong, type PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { GRADING_SURFACE_KIND, gradingSurfaceQuery } from "./surfaces";

/** The most pipes one call reads. */
export const GROUND_PROFILE_MAX_SEGMENTS = 16;
/** The most stations one call returns, over every pipe it reads. */
export const GROUND_PROFILE_MAX_STATIONS = 512;

const id = z.string().min(1).max(200);
const inputSchema = z.strictObject({
  surfaceId: id,
  segmentIds: z.array(id).min(1).max(GROUND_PROFILE_MAX_SEGMENTS),
  spacingMm: z.number().finite().min(50).max(100_000),
  verticalUncertaintyMm: z.number().finite().nonnegative().max(10_000).optional(),
});

export type UtilityGroundProfileInput = z.infer<typeof inputSchema>;

/** Why a pipe was listed but not read. The read never guesses a missing value. */
export type GroundProfileSkip =
  | "not_found"
  | "not_a_straight_pipe"
  | "no_level"
  | "outer_diameter_unknown"
  | "half_recorded_inverts"
  | "no_plan_length";

export interface GroundProfileStation {
  /** Start a new ground line here when the interval crosses missing or conflicting terrain. */
  readonly breakBefore?: true;
  /** Horizontal distance from the pipe's start, in mm. */
  readonly stationMm: number;
  /** Plan point of the station, in mm. */
  readonly pointMm: { readonly x: number; readonly y: number };
  /** Ground elevation from the chosen surface, in mm, or null where it has no face. */
  readonly groundMm: number | null;
  /** Top of the outside wall, in mm. */
  readonly crownMm: number;
  /** Bottom of the flow, in mm. */
  readonly invertMm: number;
  /** Ground minus crown, in mm, or null without ground. A sample, not a minimum. */
  readonly coverMm: number | null;
  /** Cover with the stated vertical uncertainty either side, or null when no uncertainty was given or there is no ground. */
  readonly coverRangeMm: { readonly low: number; readonly high: number } | null;
}

export type GroundProfileSegment =
  | { readonly id: string; readonly state: "not_read"; readonly reason: GroundProfileSkip; readonly message: string }
  | {
      readonly id: string;
      readonly state: "read";
      readonly lengthMm: number;
      readonly outerDiameterMm: number;
      readonly diameterBasis: "recorded_outer_diameter" | "pipe_table";
      readonly invertBasis: "recorded_inverts" | "pipe_geometry";
      readonly samples: readonly GroundProfileStation[];
      readonly coverage: { readonly requested: number; readonly known: number; readonly missingStationsMm: readonly number[] };
    };

export interface UtilityGroundProfile {
  readonly surfaceId: string;
  readonly spacingMm: number;
  readonly verticalUncertaintyMm: number | null;
  readonly segments: readonly GroundProfileSegment[];
  readonly note: string;
}

const NOTE =
  "Stations are evenly spaced samples of one surface, at most the spacing apart, both ends included. " +
  "They are not continuous ground and not a minimum-cover decision; the cover checks decide cover.";

const MESSAGES: Readonly<Record<GroundProfileSkip, string>> = {
  not_found: "No run segment with this id in what the script reads. Include run_segment in reads.kinds.",
  not_a_straight_pipe: "Only straight pipes are read. Ducts, conduits and flex pipes are not.",
  no_level: "The pipe's level is not in what the script reads, so its height is unknown. Include levels in reads.",
  outer_diameter_unknown: "The outside diameter is not recorded and the pipe table does not list this size.",
  half_recorded_inverts: "Only one end has a recorded invert. Record both, or neither to use the pipe's geometry.",
  no_plan_length: "The pipe has no length in plan (it is vertical or its ends are not numbers).",
};

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** A pipe's outside diameter: recorded, else listed in the pipe table for its named product. Null when neither is known. */
export function sitePipeOuterDiameter(segment: RunSegment): { mm: number; basis: "recorded_outer_diameter" | "pipe_table" } | null {
  const values = segment.values ?? {};
  if (Object.hasOwn(values, OUTER_DIAMETER_KEY)) {
    const recorded = values[OUTER_DIAMETER_KEY];
    return finite(recorded) && recorded > 0 ? { mm: recorded, basis: "recorded_outer_diameter" } : null;
  }
  if (segment.size.shape !== "pipe") return null;
  // A built-in fallback can draw the pipe, but cannot establish the named product's crown.
  const { materialId, material, spec } = segment.size;
  if (!pipeSpec(materialId ?? material, spec)) return null;
  const dims = pipeDims(segment.size);
  return dims.listed && finite(dims.odMm) && dims.odMm > 0 ? { mm: dims.odMm, basis: "pipe_table" } : null;
}

const round = (mm: number) => Math.round(mm * 10) / 10;

/**
 * Samples one grading surface above each chosen straight pipe: ground, crown and invert at even stations.
 * Recorded inverts (both ends) win over the pipe's geometry. A pipe this can't read honestly is listed with the reason.
 */
export function utilityGroundProfile(model: ModelState, input: unknown): UtilityGroundProfile {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Give one surface id, 1 to ${GROUND_PROFILE_MAX_SEGMENTS} pipe ids and a spacing between 50 mm and 100 m.`);
  }
  const spec = parsed.data;
  if (new Set(spec.segmentIds).size !== spec.segmentIds.length) throw new Error("Each pipe id may appear only once.");
  const get = (key: string) => {
    const el = Object.hasOwn(model.elements, key) ? model.elements[key] : undefined;
    return isLiveElement(el) ? el : undefined;
  };
  const surface = get(spec.surfaceId);
  const ground = surface && String(surface.kind) === GRADING_SURFACE_KIND ? gradingSurfaceQuery(surface) : null;
  if (!ground) {
    throw new Error(`${spec.surfaceId} is not a grading surface with triangles in what the script reads. Include civil.grading_surface in reads.kinds.`);
  }

  const planned = spec.segmentIds.map((segmentId) => {
    const skip = (reason: GroundProfileSkip) => ({ id: segmentId, reason, plan: null });
    const segment = get(segmentId);
    if (segment?.kind !== "run_segment") return skip("not_found");
    if (segment.domain !== "pipe" || segment.size.shape !== "pipe" || segment.flex) return skip("not_a_straight_pipe");
    const level = get(segment.levelId);
    if (level?.kind !== "level" || !finite(level.elevationMm)) return skip("no_level");
    const od = sitePipeOuterDiameter(segment);
    if (!od) return skip("outer_diameter_unknown");
    const ends = [segment.start.x, segment.start.y, segment.start.z, segment.end.x, segment.end.y, segment.end.z];
    const lengthMm = Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y);
    if (!ends.every(finite) || !(lengthMm > 1e-6)) return skip("no_plan_length");
    const values = segment.values ?? {};
    const hasStart = Object.hasOwn(values, START_INVERT_KEY);
    const hasEnd = Object.hasOwn(values, END_INVERT_KEY);
    const recorded = hasStart || hasEnd;
    if (recorded && !(finite(values[START_INVERT_KEY]) && finite(values[END_INVERT_KEY]))) return skip("half_recorded_inverts");
    const stations = Math.ceil(lengthMm / spec.spacingMm) + 1;
    return { id: segmentId, reason: null, plan: { segment, levelElevationMm: level.elevationMm, od, recorded, stations } };
  });

  const total = planned.reduce((sum, row) => sum + (row.plan?.stations ?? 0), 0);
  if (total > GROUND_PROFILE_MAX_STATIONS) {
    throw new Error(`This asks for ${total} stations; the most is ${GROUND_PROFILE_MAX_STATIONS}. Choose fewer pipes or a wider spacing.`);
  }

  const uncertainty = spec.verticalUncertaintyMm ?? null;
  const segments = planned.map(({ id: segmentId, reason, plan }): GroundProfileSegment => {
    if (!plan) return { id: segmentId, state: "not_read", reason: reason ?? "not_found", message: MESSAGES[reason ?? "not_found"] };
    const { segment, levelElevationMm, od, recorded } = plan;
    // Even steps only (no surface profile), so every station sits at a predictable distance.
    const evaluated = evaluateRunCoverDepth(segment, ground.elevationAt, {
      sampleStepMm: spec.spacingMm,
      levelElevationMm,
      outerDiameterMm: od.mm,
    });
    // The point samples can both be on ground even when the line between them crosses a void.
    // Walk the kernel's ordered, disjoint spans once. Keep station count and chainage unchanged.
    const spans = surfaceProfileAlong([ground], segment.start, segment.end, "first") ?? [];
    let cursor = 0;
    function continuous(index: number, to: number): boolean {
      if (index === 0) return true;
      const previous = evaluated.samples[index - 1];
      if (!previous) return false;
      let from = previous.stationMm;
      const epsilonMm = 1e-6; // same seam tolerance as the terrain profile
      while (from < to - epsilonMm) {
        const span = spans[cursor];
        if (!span || span.fromMm > from + epsilonMm) return false;
        if (span.toMm <= from + epsilonMm) { cursor++; continue; }
        if (span.conflicting) return false;
        from = span.toMm;
      }
      return true;
    }
    const samples = evaluated.samples.map((row, i): GroundProfileStation => ({
      stationMm: round(row.stationMm),
      ...(!continuous(i, row.stationMm) ? { breakBefore: true as const } : {}),
      pointMm: { x: round(row.pointMm.x), y: round(row.pointMm.y) },
      groundMm: row.surfaceElevationMm === null ? null : round(row.surfaceElevationMm),
      crownMm: round(row.crownElevationMm),
      invertMm: round(row.invertElevationMm),
      coverMm: row.coverMm === null ? null : round(row.coverMm),
      coverRangeMm: row.coverMm === null || uncertainty === null ? null : { low: round(row.coverMm - uncertainty), high: round(row.coverMm + uncertainty) },
    }));
    const missingStationsMm = samples.filter((s) => s.groundMm === null).map((s) => s.stationMm);
    return {
      id: segmentId,
      state: "read",
      lengthMm: round(evaluated.lengthMm),
      outerDiameterMm: round(od.mm),
      diameterBasis: od.basis,
      invertBasis: recorded ? "recorded_inverts" : "pipe_geometry",
      samples,
      coverage: { requested: samples.length, known: samples.length - missingStationsMm.length, missingStationsMm },
    };
  });
  return { surfaceId: spec.surfaceId, spacingMm: spec.spacingMm, verticalUncertaintyMm: uncertainty, segments, note: NOTE };
}

export const CIVIL_UTILITY_GROUND_PROFILE_READ: PackReadDef = {
  id: "civil.utility_ground_profile",
  label: "Ground, crown and invert at even stations along chosen straight pipes, from one grading surface",
  run: utilityGroundProfile,
};
