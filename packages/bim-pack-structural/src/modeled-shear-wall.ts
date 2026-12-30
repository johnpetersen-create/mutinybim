// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, isLiveElement, levelOf, organizationOf, phaseStatusAt, wallBodyProfile, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CalcRangeError, givenCite, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";
import { deadLoadCreditReview } from "./lateral/dead-load-review";
import { LB_N, segmentDead, segmentOverturning } from "./lateral/lateral-demand";
import { alongOf, fullHeightPieces, perpOf, type LateralDirection } from "./lateral/lateral-geometry";
import { MODELED_SHEAR_WALL_CALC_ID, MODELED_SHEAR_WALL_CALC_VERSION } from "./modeled-shear-wall-id";
import { MODELED_SHEAR_WALL_REFERENCES } from "./modeled-shear-wall-references";
import { openingsOf } from "./wood-framing/wall-framing-from-model";

/**
 * `struct.shear_wall_from_model`: segmented shear wall check fed directly from
 * modeled `wall` elements and their hosted `opening` elements (#2318).
 *
 * Reads selected walls from the active model (by `wall_ids`, or by `level` +
 * `axis` + `axis_coord_ft`), or an explicit wall geometry snapshot (`walls`)
 * for standalone hand-worked verification. For each wall, extracts modeled
 * length L_i, clear height h_i, thickness, and hosted openings, then subtracts
 * hosted openings via `fullHeightPieces` to derive solid full-height shear
 * wall piers/segments automatically.
 *
 * Distributes the supplied lateral line shear proportionally to counted solid
 * segment length (uniform unit shear v = V / sum(L) along the line), checks
 * aspect ratio h/L per segment (excluding segments above `aspect_ratio_limit`
 * when supplied), computes overturning moment M_ot = V_i * h_i, resisting dead
 * load counter-moment M_r, net hold-down tension T_i and chord compression C_i
 * through the shared `segmentOverturning` statics primitive, and checks unit
 * shear utilization when `unit_shear_capacity_plf` is supplied.
 *
 * No lateral demand, dead load, dead load factor, unit shear capacity or
 * aspect ratio limit is built in: every project or code value enters as
 * `{ value, source }`. Omitting optional capacity or aspect ratio limit
 * reports null / "Not checked" with an explicit warning, never a silent zero.
 */

export { MODELED_SHEAR_WALL_CALC_ID, MODELED_SHEAR_WALL_CALC_VERSION } from "./modeled-shear-wall-id";

const MM_PER_FT = 304.8;
const MM_PER_IN = 25.4;
const KIP_N = 1000 * LB_N;
/** Within 5 degrees of the chosen axis line (matching `lateral-from-model.ts`). */
const PARALLEL_COS = Math.cos((5 * Math.PI) / 180);

const methodCite = (code: string, clause: string, detail: string): CalcCitation => ({
  source: "method",
  code,
  edition: null,
  clause,
  detail,
  text: `${code} (${clause}): ${detail}`,
});

export const SW_MODEL_GEOMETRY = methodCite(
  "Model geometry",
  "Walls and hosted openings",
  "Full-height solid shear wall piers derived from modeled wall length, height and subtracted hosted openings (segmented method)",
);
export const SW_SHEAR_DIST = methodCite(
  "Segmented shear wall statics",
  "Length-proportional distribution",
  "Line shear distributed to counted solid segments in proportion to segment length: V_i = V * (L_i / sum(L)), uniform unit shear v = V / sum(L)",
);
export const SW_ASPECT_RATIO = methodCite(
  "Segmented shear wall geometry",
  "Aspect ratio",
  "Segment aspect ratio h_i / L_i; segments exceeding a supplied aspect_ratio_limit are excluded from sum(L)",
);
export const SW_OVERTURNING = methodCite(
  "Rigid-body overturning statics",
  "Hold-down and chord forces",
  "d = L - 2e. M_ot = V h. Uniform factored uplift U and opposing factored dead load D act at d/2. T = max(0, M_ot/d + (U-D)/2). C = max(0, M_ot/d + (D-U)/2) for this same load case.",
);
export const SW_CAPACITY = methodCite(
  "Unit shear comparison",
  "Demand-to-capacity ratio",
  "Utilization = v / unit_shear_capacity_plf against caller-supplied capacity",
);

export const MODELED_SHEAR_WALL_INPUTS_NOTE =
  "Inputs taken as given: line_shear_kip, and any supplied uplift_plf, dead_load_plf, dead_load_factor, unit_shear_capacity_plf and aspect_ratio_limit come from the project's lateral analysis or code tables with their sources; none are built in. Wall lengths, heights, thicknesses and hosted openings are read from the selected model elements (or explicit wall geometry). Shear distribution assumes uniform construction along the shear line (length-proportional, equal unit shear across counted piers); check against a hand calculation.";

const explicitOpeningSchema = z
  .object({
    id: z.string().trim().min(1).max(120).optional(),
    type: z.string().trim().min(1).max(60).default("door"),
    mark: z.string().trim().max(60).default(""),
    /** Center distance along the wall from its start, ft. */
    offset_ft: z.number().finite().min(0).max(5000),
    /** Opening clear width along the wall, ft. */
    width_ft: z.number().finite().positive().max(500),
    /** Opening height, ft (optional metadata). */
    height_ft: z.number().finite().positive().max(200).optional(),
    /** Opening sill height above wall base, ft (optional metadata, 0 for doors). */
    sill_ft: z.number().finite().min(0).max(200).optional(),
  })
  .strict();

const explicitWallSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    mark: z.string().trim().max(120).optional(),
    length_ft: z.number().finite().positive().max(5000),
    height_ft: z.number().finite().positive().max(500),
    thickness_in: z.number().finite().positive().max(120).optional(),
    openings: z.array(explicitOpeningSchema).max(100).default([]),
  })
  .strict();

export const modeledShearWallInputSchema = z
  .object({
    /** Phase to review by ID. Defaults to the active phase. */
    phase_id: z.string().trim().min(1).max(120).optional(),
    /** Explicit list of modeled wall element IDs along the shear line (requires a model). */
    wall_ids: z.array(z.string().trim().min(1).max(120)).min(1).max(100).optional(),
    /** Level ID or level name for axis-line wall selection (use with `axis` and `axis_coord_ft`; requires a model). */
    level: z.string().trim().min(1).max(120).optional(),
    /** Shear line direction: "x" selects walls running along X near y = axis_coord_ft; "y" selects walls running along Y near x = axis_coord_ft. */
    axis: z.enum(["x", "y"]).optional(),
    /** Perpendicular coordinate of the shear line in feet (y for axis "x", x for axis "y"). */
    axis_coord_ft: z.number().finite().min(-1e5).max(1e5).optional(),
    /** Tolerance on either side of axis_coord_ft when selecting walls by level + axis, ft (default 1.0 ft). */
    axis_tolerance_ft: z.number().finite().positive().max(100).default(1.0),
    /** Explicit wall geometry snapshot for standalone/reference runs without a model (mutually exclusive with wall_ids and level/axis). */
    walls: z.array(explicitWallSchema).min(1).max(100).optional(),
    /** Total lateral shear force acting along the shear wall line, kip (with source). */
    line_shear_kip: sourced(z.number().finite().positive().max(1e6)),
    /** Uniform resisting dead load along the shear wall, plf (optional, with source). Omit for conservative zero dead-load resistance. */
    dead_load_plf: sourced(z.number().finite().min(0).max(1e6)).optional(),
    /** Uniform uplift on the solid piers for this combination, before deducting any dead load. */
    uplift_plf: sourced(z.number().finite().min(0).max(1e6)).optional(),
    load_basis: z.enum(["ASD", "LRFD"]).optional(),
    dead_load_justification: z.string().trim().min(8).max(200).optional(),
    /** Sourced factor for any stabilizing dead load. Use 1 for a documented already-factored load. */
    dead_load_factor: sourced(z.number().finite().min(0).max(2)).optional(),
    /** Supplied unit shear capacity of the shear wall assembly, plf (optional, with source). Omit to leave utilization unchecked. */
    unit_shear_capacity_plf: sourced(z.number().finite().positive().max(1e6)).optional(),
    /** Maximum permitted segment height-to-length aspect ratio h/L (optional, with source). Segments exceeding this limit are excluded from shear resistance. */
    aspect_ratio_limit: sourced(z.number().finite().positive().max(20)).optional(),
    /** Hold-down centroid offset inward from each segment end, inches (default 0 in). */
    hold_down_offset_in: z.number().finite().min(0).max(120).default(0),
  })
  .strict()
  .superRefine((i, ctx) => {
    const hasIds = i.wall_ids !== undefined;
    const hasAxisAny = i.level !== undefined || i.axis !== undefined || i.axis_coord_ft !== undefined;
    const hasAxisAll = i.level !== undefined && i.axis !== undefined && i.axis_coord_ft !== undefined;
    const hasWalls = i.walls !== undefined;
    const modes = [hasIds, hasAxisAny, hasWalls].filter(Boolean).length;
    if (modes === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Select walls by wall_ids, by level + axis + axis_coord_ft (from a model), or supply explicit walls geometry.",
        path: ["wall_ids"],
      });
    } else if (modes > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Choose one wall selection mode only: wall_ids, level + axis + axis_coord_ft, or explicit walls.",
        path: ["wall_ids"],
      });
    }
    if (hasAxisAny && !hasAxisAll) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Axis-line wall selection requires all three of level, axis ('x' or 'y'), and axis_coord_ft.",
        path: ["level"],
      });
    }
    if ((i.dead_load_plf?.value ?? 0) > 0 && !i.dead_load_factor) {
      ctx.addIssue({ code: "custom", message: "Supply dead_load_factor and its source before crediting dead load.", path: ["dead_load_factor"] });
    }
    if (i.dead_load_factor !== undefined && i.dead_load_plf === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "dead_load_factor requires dead_load_plf.",
        path: ["dead_load_plf"],
      });
    }
    if (i.wall_ids) {
      const seen = new Set<string>();
      for (const id of i.wall_ids) {
        if (seen.has(id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Duplicate wall_id "${id}" in wall_ids; list each wall once so its length is not double-counted.`,
            path: ["wall_ids"],
          });
          break;
        }
        seen.add(id);
      }
    }
    if (i.walls) {
      if (i.phase_id !== undefined) ctx.addIssue({ code: "custom", path: ["phase_id"], message: "phase_id applies only to modeled wall selections." });
      const seen = new Set<string>();
      for (const w of i.walls) {
        if (seen.has(w.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Duplicate wall id "${w.id}" in walls.`,
            path: ["walls"],
          });
          break;
        }
        seen.add(w.id);
      }
    }
  });

export type ModeledShearWallInput = z.input<typeof modeledShearWallInputSchema>;
export type ModeledShearWallParsed = z.output<typeof modeledShearWallInputSchema>;

export interface ExtractedOpening {
  readonly id: string;
  readonly type: string;
  readonly mark: string;
  readonly offsetFt: number;
  readonly widthFt: number;
  readonly heightFt: number | null;
  readonly sillFt: number | null;
  readonly centerMm: number;
  readonly widthMm: number;
}

export interface ExtractedWall {
  readonly id: string;
  readonly mark: string;
  readonly lengthMm: number;
  readonly heightMm: number;
  readonly minHeightMm: number;
  readonly maxHeightMm: number;
  readonly heightVaries: boolean;
  readonly thicknessMm: number | null;
  readonly openings: readonly ExtractedOpening[];
}

export interface ShearWallSegmentResult {
  readonly id: string;
  readonly wallId: string;
  readonly wallMark: string;
  readonly indexInWall: number;
  readonly s0Ft: number;
  readonly s1Ft: number;
  readonly lengthFt: number;
  readonly heightFt: number;
  readonly thicknessIn: number | null;
  readonly aspectRatio: number;
  readonly counted: boolean;
  readonly excludeReason: string | null;
  readonly share: number;
  readonly shearKip: number;
  readonly unitShearPlf: number | null;
  readonly overturningKipFt: number;
  readonly deadLoadKip: number;
  readonly upliftKip: number | null;
  readonly upliftMomentKipFt: number | null;
  readonly counterMomentKipFt: number;
  readonly leverArmFt: number | null;
  readonly holdDownTensionKip: number | null;
  readonly chordCompressionKip: number | null;
}

export interface ShearWallSummary {
  readonly id: string;
  readonly mark: string;
  readonly lengthFt: number;
  readonly heightFt: number;
  readonly minHeightFt: number;
  readonly maxHeightFt: number;
  readonly heightVaries: boolean;
  readonly thicknessIn: number | null;
  readonly openingCount: number;
  readonly openings: readonly ExtractedOpening[];
  readonly solidLengthFt: number;
  readonly countedLengthFt: number;
}

export interface ModeledShearWallResult {
  readonly selection: {
    readonly mode: "wall_ids" | "level_axis" | "explicit";
    readonly levelName: string | null;
    readonly phaseId: string | null;
    readonly phaseName: string | null;
    readonly axis: LateralDirection | null;
    readonly axisCoordFt: number | null;
    readonly wallIds: readonly string[];
  };
  readonly walls: readonly ShearWallSummary[];
  readonly segments: readonly ShearWallSegmentResult[];
  readonly totals: {
    readonly wallCount: number;
    readonly openingCount: number;
    readonly segmentCount: number;
    readonly countedSegmentCount: number;
    readonly excludedSegmentCount: number;
    readonly grossLengthFt: number;
    readonly solidLengthFt: number;
    readonly effectiveLengthFt: number;
    readonly lineShearKip: number;
    readonly unitShearPlf: number | null;
    readonly maxAspectRatio: number | null;
    readonly maxOverturningKipFt: number | null;
    readonly maxHoldDownTensionKip: number | null;
    readonly maxChordCompressionKip: number | null;
    readonly unitShearCapacityPlf: number | null;
    readonly utilization: number | null;
    readonly aspectRatioLimit: number | null;
    readonly deadLoadPlf: number | null;
    readonly upliftPlf: number | null;
    readonly deadLoadReview: string | null;
    readonly provisional: boolean;
    readonly deadLoadFactor: number;
    readonly holdDownOffsetIn: number;
  };
}

function wallLabel(wall: BimElement & { kind: "wall" }): string {
  const mark = wall.values?.["mark"];
  return typeof mark === "string" && mark.trim() ? mark.trim() : wall.id;
}

function extractWallFromModel(
  elements: Readonly<Record<string, BimElement>>,
  wall: BimElement & { kind: "wall" },
  warnings: CalcIssueRow[],
  stands: (element?: BimElement) => boolean,
): ExtractedWall {
  if (wall.placement && wall.placement.kind !== "line") {
    throw new Error(`Wall "${wall.id}" is not a straight line wall (placement kind: ${wall.placement.kind}); segmented shear wall extraction requires straight walls.`);
  }
  const lengthMm = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
  if (!(lengthMm > 1) || !Number.isFinite(lengthMm)) {
    throw new Error(`Wall "${wall.id}" has zero or invalid modeled length.`);
  }
  const profile = wallBodyProfile(wall);
  let minHeightMm: number;
  let maxHeightMm: number;
  let heightVaries = false;
  if (profile && profile.length > 0) {
    const heights = profile.map((p) => p.topMm - p.baseMm);
    minHeightMm = Math.min(...heights);
    maxHeightMm = Math.max(...heights);
    heightVaries = maxHeightMm - minHeightMm > 0.5;
  } else {
    minHeightMm = wall.height;
    maxHeightMm = wall.height;
  }
  if (!(maxHeightMm > 0) || !Number.isFinite(maxHeightMm) || !(minHeightMm > 0)) {
    throw new Error(`Wall "${wall.id}" has no valid positive modeled height; set a positive wall height instead of guessing.`);
  }
  if (heightVaries) {
    warnings.push({
      severity: "warning",
      message: `Wall ${wallLabel(wall)} (${wall.id}) has a sloped or stepped profile (${roundTo(minHeightMm / MM_PER_FT, 2)} ft to ${roundTo(maxHeightMm / MM_PER_FT, 2)} ft); governing height ${roundTo(maxHeightMm / MM_PER_FT, 2)} ft is used for aspect ratio and overturning.`,
      cite: [SW_MODEL_GEOMETRY],
      elementIds: [wall.id],
    });
  }
  const thicknessMm = typeof wall.thickness === "number" && Number.isFinite(wall.thickness) && wall.thickness > 0 ? wall.thickness : null;
  if (thicknessMm === null) {
    warnings.push({
      severity: "warning",
      message: `Wall ${wallLabel(wall)} (${wall.id}) has no valid positive thickness; thickness is reported as unknown rather than guessed.`,
      cite: [SW_MODEL_GEOMETRY],
      elementIds: [wall.id],
    });
  }
  const rawOpenings = openingsOf(elements, wall);
  const openings: ExtractedOpening[] = [];
  for (const op of rawOpenings) {
    if (!stands(elements[op.id])) continue;
    if (!(op.widthMm > 0) || !Number.isFinite(op.widthMm) || !Number.isFinite(op.centerMm)) {
      throw new Error(`Opening ${op.mark || op.id} in wall ${wallLabel(wall)} has invalid width or offset. Correct it before counting solid wall length.`);
    }
    openings.push({
      id: op.id,
      type: op.type,
      mark: op.mark,
      offsetFt: op.centerMm / MM_PER_FT,
      widthFt: op.widthMm / MM_PER_FT,
      heightFt: Number.isFinite(op.heightMm) && op.heightMm > 0 ? op.heightMm / MM_PER_FT : null,
      sillFt: Number.isFinite(op.sillMm) && op.sillMm >= 0 ? op.sillMm / MM_PER_FT : null,
      centerMm: op.centerMm,
      widthMm: op.widthMm,
    });
  }
  return {
    id: wall.id,
    mark: wallLabel(wall),
    lengthMm,
    heightMm: maxHeightMm,
    minHeightMm,
    maxHeightMm,
    heightVaries,
    thicknessMm,
    openings,
  };
}

function selectWalls(
  input: ModeledShearWallParsed,
  model: ModelState | null,
  warnings: CalcIssueRow[],
): {
  readonly selection: ModeledShearWallResult["selection"];
  readonly extracted: readonly ExtractedWall[];
} {
  if (input.walls) {
    const extracted: ExtractedWall[] = input.walls.map((w) => ({
      id: w.id,
      mark: w.mark?.trim() ? w.mark.trim() : w.id,
      lengthMm: w.length_ft * MM_PER_FT,
      heightMm: w.height_ft * MM_PER_FT,
      minHeightMm: w.height_ft * MM_PER_FT,
      maxHeightMm: w.height_ft * MM_PER_FT,
      heightVaries: false,
      thicknessMm: w.thickness_in !== undefined ? w.thickness_in * MM_PER_IN : null,
      openings: w.openings.map((op, idx) => ({
        id: op.id ?? `${w.id}-op-${idx + 1}`,
        type: op.type,
        mark: op.mark,
        offsetFt: op.offset_ft,
        widthFt: op.width_ft,
        heightFt: op.height_ft ?? null,
        sillFt: op.sill_ft ?? null,
        centerMm: op.offset_ft * MM_PER_FT,
        widthMm: op.width_ft * MM_PER_FT,
      })),
    }));
    return {
      selection: { mode: "explicit", phaseId: null, phaseName: null, levelName: null, axis: null, axisCoordFt: null, wallIds: extracted.map((w) => w.id) },
      extracted,
    };
  }

  if (!model) {
    throw new Error("struct.shear_wall_from_model requires a model when selecting walls by wall_ids or by level + axis.");
  }

  const org = organizationOf(model);
  const phaseId = input.phase_id ?? org.activePhaseId;
  const at = org.phaseIndex.get(phaseId);
  if (at === undefined) throw new Error(`No phase "${phaseId}" found in the model.`);
  const phaseName = org.phases[at]?.entry.name ?? phaseId;
  const stands = (element?: BimElement): boolean => {
    if (!isLiveElement(element)) return false;
    const status = phaseStatusAt(org, element, at);
    return status === "new" || status === "existing" || status === "temporary";
  };

  if (input.wall_ids) {
    const selected: (BimElement & { kind: "wall" })[] = [];
    for (const id of input.wall_ids) {
      const el = model.elements[id];
      if (!isLiveElement(el)) throw new Error(`Wall "${id}" is not in the model.`);
      if (el.kind !== "wall") throw new Error(`Element "${id}" is a ${el.kind}, not a wall.`);
      if (!stands(el)) throw new Error(`Wall "${id}" does not stand in phase "${phaseName}".`);
      selected.push(el);
    }
    // Check approximate parallelism across multiple named walls.
    const first = selected[0];
    if (first && selected.length > 1) {
      const fdx = first.end.x - first.start.x;
      const fdy = first.end.y - first.start.y;
      const fl = Math.hypot(fdx, fdy);
      if (fl > 1) {
        const nonParallel: string[] = [];
        for (const other of selected.slice(1)) {
          const dx = other.end.x - other.start.x;
          const dy = other.end.y - other.start.y;
          const l = Math.hypot(dx, dy);
          if (l > 1 && Math.abs((fdx * dx + fdy * dy) / (fl * l)) < PARALLEL_COS) {
            nonParallel.push(other.id);
          }
        }
        if (nonParallel.length > 0) {
          warnings.push({
            severity: "warning",
            message: `Selected walls are not all parallel (wall(s) ${nonParallel.join(", ")} deviate > 5 deg from ${first.id}); length-proportional shear distribution assumes walls act along one common shear line.`,
            cite: [SW_SHEAR_DIST],
            elementIds: selected.map((w) => w.id),
          });
        }
      }
    }
    const extracted = selected.map((w) => extractWallFromModel(model.elements, w, warnings, stands));
    return {
      selection: { mode: "wall_ids", phaseId, phaseName, levelName: null, axis: null, axisCoordFt: null, wallIds: extracted.map((w) => w.id) },
      extracted,
    };
  }

  // Axis-line selection: level + axis + axis_coord_ft
  if (input.level === undefined || input.axis === undefined || input.axis_coord_ft === undefined) {
    throw new Error("Axis-line wall selection requires level, axis, and axis_coord_ft.");
  }
  const levelQuery = input.level.trim();
  const axis = input.axis;
  const coordFt = input.axis_coord_ft;
  const coordMm = coordFt * MM_PER_FT;
  const tolMm = input.axis_tolerance_ft * MM_PER_FT;

  const levels = elementsOfKind(model.elements, "level");
  const byId = levels.find((l) => l.id === levelQuery);
  const byName = levels.filter((l) => l.name.trim().toLowerCase() === levelQuery.toLowerCase());
  if (!byId && byName.length > 1) throw new Error(`Multiple levels named "${levelQuery}". Give a unique level ID.`);
  const matchedLevel = byId ?? byName[0];
  if (!matchedLevel) {
    const available = levels.map((l) => `${l.name} (${l.id})`).join(", ");
    throw new Error(`No level "${levelQuery}" found in the model.${available ? ` Available levels: ${available}.` : ""}`);
  }

  const levelWalls = elementsOfKind(model.elements, "wall").filter((w) => stands(w) && levelOf(model.elements, w)?.id === matchedLevel.id);
  const matched: { readonly wall: BimElement & { kind: "wall" }; readonly along: number }[] = [];
  for (const w of levelWalls) {
    if (w.placement && w.placement.kind !== "line") continue;
    const dx = w.end.x - w.start.x;
    const dy = w.end.y - w.start.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 1)) continue;
    const aligned = axis === "x" ? Math.abs(dx) / len >= PARALLEL_COS : Math.abs(dy) / len >= PARALLEL_COS;
    if (!aligned) continue;
    const midPerp = (perpOf(axis, w.start) + perpOf(axis, w.end)) / 2;
    if (Math.abs(midPerp - coordMm) <= tolMm) {
      matched.push({ wall: w, along: Math.min(alongOf(axis, w.start), alongOf(axis, w.end)) });
    }
  }
  matched.sort((a, b) => a.along - b.along || a.wall.id.localeCompare(b.wall.id));
  if (matched.length === 0) {
    throw new Error(
      `No straight walls on level "${matchedLevel.name}" run along ${axis.toUpperCase()} within ${input.axis_tolerance_ft} ft of ${axis === "x" ? "y" : "x"} = ${coordFt} ft (${levelWalls.length} total wall(s) on that level).`,
    );
  }
  const extracted = matched.map((m) => extractWallFromModel(model.elements, m.wall, warnings, stands));
  return {
    selection: { mode: "level_axis", phaseId, phaseName, levelName: matchedLevel.name, axis, axisCoordFt: coordFt, wallIds: extracted.map((w) => w.id) },
    extracted,
  };
}

export function runModeledShearWall(input: ModeledShearWallParsed, model: ModelState | null): CalcOutput<ModeledShearWallResult> {
  const issues: CalcIssueRow[] = [];
  const { selection, extracted } = selectWalls(input, model, issues);

  const given = {
    shear: givenCite("V", input.line_shear_kip, "design_criteria"),
    ...(input.uplift_plf ? { uplift: givenCite("w_U", input.uplift_plf, "design_criteria") } : {}),
    ...(input.dead_load_plf ? { dead: givenCite("w_D", input.dead_load_plf, "design_criteria") } : {}),
    ...(input.dead_load_factor ? { deadFactor: givenCite("f_D", input.dead_load_factor, "code") } : {}),
    ...(input.unit_shear_capacity_plf ? { capacity: givenCite("v_cap", input.unit_shear_capacity_plf, "code") } : {}),
    ...(input.aspect_ratio_limit ? { aspectLimit: givenCite("(h/L)_max", input.aspect_ratio_limit, "code") } : {}),
  };

  const deadPlf = input.dead_load_plf?.value ?? 0;
  const deadFactor = input.dead_load_factor?.value ?? 0;
  const deadLoadReview = deadLoadCreditReview(deadFactor, deadPlf > 0, input.load_basis, input.dead_load_justification);
  const provisional = deadLoadReview !== null && !input.dead_load_justification;
  const upliftPlf = input.uplift_plf?.value ?? null;
  const aspectLimit = input.aspect_ratio_limit?.value ?? null;
  const offsetMm = input.hold_down_offset_in * MM_PER_IN;

  // Step 1: Derive full-height solid segments from each wall by subtracting hosted openings.
  interface RawSeg {
    readonly id: string;
    readonly wallId: string;
    readonly wallMark: string;
    readonly indexInWall: number;
    readonly s0Mm: number;
    readonly s1Mm: number;
    readonly lengthMm: number;
    readonly heightMm: number;
    readonly thicknessMm: number | null;
    readonly aspectRatio: number;
    readonly counted: boolean;
    readonly excludeReason: string | null;
  }

  const rawSegments: RawSeg[] = [];
  const wallSummaries: ShearWallSummary[] = [];
  let openingCount = 0;

  for (const w of extracted) {
    openingCount += w.openings.length;
    const cuts = w.openings.map((op) => ({
      u0: op.centerMm - op.widthMm / 2,
      u1: op.centerMm + op.widthMm / 2,
    }));
    const pieces = fullHeightPieces(w.lengthMm, cuts);
    let wallSolidMm = 0;
    let wallCountedMm = 0;

    for (let idx = 0; idx < pieces.length; idx++) {
      const p = pieces[idx];
      if (!p) continue;
      const segLenMm = p.s1 - p.s0;
      const aspect = w.heightMm / segLenMm;
      if (!Number.isFinite(aspect) || !(aspect > 0)) throw new CalcRangeError();
      const exceedsAspect = aspectLimit !== null && aspect > aspectLimit + 1e-9;
      const counted = !exceedsAspect;
      const excludeReason = exceedsAspect
        ? `h/L = ${roundTo(aspect, 2)} exceeds aspect_ratio_limit ${aspectLimit}`
        : null;
      const segId = pieces.length === 1 ? `${w.mark}` : `${w.mark}-P${idx + 1}`;
      wallSolidMm += segLenMm;
      if (counted) wallCountedMm += segLenMm;
      rawSegments.push({
        id: segId,
        wallId: w.id,
        wallMark: w.mark,
        indexInWall: idx + 1,
        s0Mm: p.s0,
        s1Mm: p.s1,
        lengthMm: segLenMm,
        heightMm: w.heightMm,
        thicknessMm: w.thicknessMm,
        aspectRatio: aspect,
        counted,
        excludeReason,
      });
      if (exceedsAspect) {
        issues.push({
          severity: "warning",
          message: `Segment ${segId} (wall ${w.id}, L = ${roundTo(segLenMm / MM_PER_FT, 2)} ft, h = ${roundTo(w.heightMm / MM_PER_FT, 2)} ft) has aspect ratio h/L = ${roundTo(aspect, 2)} > ${aspectLimit} and is excluded from effective shear length.`,
          cite: [SW_ASPECT_RATIO, ...(given.aspectLimit ? [given.aspectLimit] : [])],
          elementIds: [w.id],
        });
      }
    }

    if (w.openings.length > 0) {
      const opDesc = w.openings
        .map((op) => `${op.type}${op.mark ? ` ${op.mark}` : ""} (${roundTo(op.widthFt, 2)} ft wide at ${roundTo(op.offsetFt, 2)} ft)`)
        .join(", ");
      const pierDesc =
        pieces.length > 0
          ? pieces.map((p) => `${roundTo((p.s1 - p.s0) / MM_PER_FT, 2)} ft`).join(", ")
          : "no full-height solid segments remaining";
      issues.push({
        severity: pieces.length === 0 ? "warning" : "info",
        message: `Wall ${w.mark} (${roundTo(w.lengthMm / MM_PER_FT, 2)} ft): subtracted ${w.openings.length} hosted opening(s) [${opDesc}] -> ${pieces.length} full-height solid pier(s) (${pierDesc}). Partial-height piers above/below windows are excluded by the segmented method.`,
        cite: [SW_MODEL_GEOMETRY],
        elementIds: [w.id, ...w.openings.map((o) => o.id)],
      });
    }

    wallSummaries.push({
      id: w.id,
      mark: w.mark,
      lengthFt: w.lengthMm / MM_PER_FT,
      heightFt: w.heightMm / MM_PER_FT,
      minHeightFt: w.minHeightMm / MM_PER_FT,
      maxHeightFt: w.maxHeightMm / MM_PER_FT,
      heightVaries: w.heightVaries,
      thicknessIn: w.thicknessMm !== null ? w.thicknessMm / MM_PER_IN : null,
      openingCount: w.openings.length,
      openings: w.openings,
      solidLengthFt: wallSolidMm / MM_PER_FT,
      countedLengthFt: wallCountedMm / MM_PER_FT,
    });
  }

  const grossLengthFt = wallSummaries.reduce((acc, w) => acc + w.lengthFt, 0);
  const solidLengthFt = wallSummaries.reduce((acc, w) => acc + w.solidLengthFt, 0);
  const countedRaw = rawSegments.filter((s) => s.counted);
  const effectiveLengthMm = countedRaw.reduce((acc, s) => acc + s.lengthMm, 0);
  const effectiveLengthFt = effectiveLengthMm / MM_PER_FT;

  // Step 2: Distribute line shear across counted segments & solve overturning / hold-downs.
  const lineShearKip = input.line_shear_kip.value;
  const unitShearPlf = effectiveLengthFt > 0 ? (lineShearKip * 1000) / effectiveLengthFt : null;
  if (unitShearPlf !== null && !Number.isFinite(unitShearPlf)) throw new CalcRangeError();

  const segments: ShearWallSegmentResult[] = rawSegments.map((seg) => {
    const lengthFt = seg.lengthMm / MM_PER_FT;
    const heightFt = seg.heightMm / MM_PER_FT;
    const thicknessIn = seg.thicknessMm !== null ? seg.thicknessMm / MM_PER_IN : null;
    if (!seg.counted || effectiveLengthMm <= 0) {
      return {
        id: seg.id,
        wallId: seg.wallId,
        wallMark: seg.wallMark,
        indexInWall: seg.indexInWall,
        s0Ft: seg.s0Mm / MM_PER_FT,
        s1Ft: seg.s1Mm / MM_PER_FT,
        lengthFt,
        heightFt,
        thicknessIn,
        aspectRatio: seg.aspectRatio,
        counted: false,
        excludeReason: seg.excludeReason,
        share: 0,
        shearKip: 0,
        unitShearPlf: null,
        overturningKipFt: 0,
        deadLoadKip: (deadPlf * deadFactor * lengthFt) / 1000,
        upliftKip: null,
        upliftMomentKipFt: null,
        counterMomentKipFt: 0,
        leverArmFt: null,
        holdDownTensionKip: null,
        chordCompressionKip: null,
      };
    }

    const share = seg.lengthMm / effectiveLengthMm;
    const shearKip = lineShearKip * share;
    const shearN = shearKip * KIP_N;
    const segDeadN = deadPlf * lengthFt * LB_N;
    const dead = segmentDead([{ force: segDeadN, atMm: seg.lengthMm / 2 }]);
    const ot = segmentOverturning({
      shear: shearN,
      heightMm: seg.heightMm,
      lengthMm: seg.lengthMm,
      offsetMm,
      uniformUpliftN: (upliftPlf ?? 0) * lengthFt * LB_N,
      dead,
      deadFactor,
    });
    if (!ot.ok) {
      throw new Error(`Segment ${seg.id} (L = ${roundTo(lengthFt, 2)} ft): ${ot.why} (hold_down_offset_in = ${input.hold_down_offset_in} in).`);
    }
    const overturningKipFt = ot.moment / (KIP_N * MM_PER_FT);
    const counterMomentKipFt = ot.resisting / (KIP_N * MM_PER_FT);
    const leverArmFt = ot.arm / MM_PER_FT;
    const holdDownTensionKip = ot.tension / KIP_N;
    const chordCompressionKip = ot.compression / KIP_N;
    if (![shearKip, overturningKipFt, counterMomentKipFt, leverArmFt, holdDownTensionKip, chordCompressionKip].every((n) => Number.isFinite(n))) {
      throw new CalcRangeError();
    }
    return {
      id: seg.id,
      wallId: seg.wallId,
      wallMark: seg.wallMark,
      indexInWall: seg.indexInWall,
      s0Ft: seg.s0Mm / MM_PER_FT,
      s1Ft: seg.s1Mm / MM_PER_FT,
      lengthFt,
      heightFt,
      thicknessIn,
      aspectRatio: seg.aspectRatio,
      counted: true,
      excludeReason: null,
      share,
      shearKip,
      unitShearPlf,
      overturningKipFt,
      deadLoadKip: (deadPlf * deadFactor * lengthFt) / 1000,
      upliftKip: upliftPlf === null ? null : (upliftPlf * lengthFt) / 1000,
      upliftMomentKipFt: upliftPlf === null ? null : ot.upliftMoment / (KIP_N * MM_PER_FT),
      counterMomentKipFt,
      leverArmFt,
      holdDownTensionKip,
      chordCompressionKip,
    };
  });

  const countedSegments = segments.filter((s) => s.counted);
  const maxAspectRatio = countedSegments.length > 0 ? Math.max(...countedSegments.map((s) => s.aspectRatio)) : null;
  const maxOverturningKipFt = countedSegments.length > 0 ? Math.max(...countedSegments.map((s) => s.overturningKipFt)) : null;
  const maxHoldDownTensionKip = countedSegments.length > 0 ? Math.max(...countedSegments.map((s) => s.holdDownTensionKip ?? 0)) : null;
  const maxChordCompressionKip = countedSegments.length > 0 ? Math.max(...countedSegments.map((s) => s.chordCompressionKip ?? 0)) : null;

  const capacityPlf = input.unit_shear_capacity_plf?.value ?? null;
  const utilization = unitShearPlf !== null && capacityPlf !== null ? unitShearPlf / capacityPlf : null;

  // Transparent warnings and "Not checked" disclosures — never silent zeros.
  if (countedSegments.length === 0) {
    issues.push({
      severity: "warning",
      message:
        rawSegments.length === 0
          ? "No full-height solid shear wall segments remain after subtracting hosted openings; unit shear and hold-down forces cannot be resisted."
          : `No solid shear wall segment met aspect_ratio_limit = ${aspectLimit}; effective shear length is 0 ft and unit shear cannot be resisted.`,
      cite: [SW_MODEL_GEOMETRY, ...(given.aspectLimit ? [given.aspectLimit] : [])],
      elementIds: extracted.map((w) => w.id),
    });
  }
  if (aspectLimit === null) {
    issues.push(
      notChecked(
        "aspect_ratio_limit was not given, so all full-height solid segments are counted regardless of h/L. Give aspect_ratio_limit with its source to screen slender piers.",
      ),
    );
  }
  if (input.dead_load_plf === undefined) {
    issues.push({
      severity: "info",
      message: "dead_load_plf was not given: resisting dead load counter-moment is taken as 0.",
      cite: [SW_OVERTURNING],
    });
  }
  if (deadLoadReview) issues.push({
    severity: "warning",
    message: deadLoadReview,
    cite: [SW_OVERTURNING, ...(given.deadFactor ? [given.deadFactor] : [])],
  });
  if (upliftPlf === null) issues.push(notChecked("uplift_plf was not given. Roof or other vertical uplift could increase the required hold-down tension."));
  if (!offsetMm) issues.push({
    severity: "warning",
    message: "Full segment length assumed between chords. Verify the hold-down centroids or enter hold_down_offset_in from each end.",
    cite: [SW_OVERTURNING],
  });
  if (capacityPlf === null) {
    issues.push(
      notChecked(
        "unit_shear_capacity_plf was not given, so shear wall utilization is not checked. Give unit_shear_capacity_plf with its source.",
      ),
    );
  } else if (unitShearPlf !== null && utilization !== null && utilization > 1.0) {
    issues.push({
      severity: "warning",
      message: `Unit shear v = ${roundTo(unitShearPlf, 2)} plf exceeds supplied capacity ${capacityPlf} plf (utilization = ${roundTo(utilization, 4)} > 1.0).`,
      cite: [SW_CAPACITY, ...(given.capacity ? [given.capacity] : [])],
    });
  }
  issues.push({ severity: "info", message: MODELED_SHEAR_WALL_INPUTS_NOTE, cite: [] });

  const totals: ModeledShearWallResult["totals"] = {
    wallCount: wallSummaries.length,
    openingCount,
    segmentCount: segments.length,
    countedSegmentCount: countedSegments.length,
    excludedSegmentCount: segments.length - countedSegments.length,
    grossLengthFt,
    solidLengthFt,
    effectiveLengthFt,
    lineShearKip,
    unitShearPlf,
    maxAspectRatio,
    maxOverturningKipFt,
    maxHoldDownTensionKip,
    maxChordCompressionKip,
    unitShearCapacityPlf: capacityPlf,
    utilization,
    aspectRatioLimit: aspectLimit,
    deadLoadPlf: input.dead_load_plf?.value ?? null,
    deadLoadFactor: deadFactor,
    upliftPlf,
    deadLoadReview,
    provisional,
    holdDownOffsetIn: input.hold_down_offset_in,
  };

  const overturningCites: CalcCitation[] = [
    SW_OVERTURNING,
    given.shear,
    ...(given.dead ? [given.dead] : []),
    ...(given.deadFactor ? [given.deadFactor] : []),
    ...(given.uplift ? [given.uplift] : []),
  ];
  const aspectCites: CalcCitation[] = [SW_ASPECT_RATIO, ...(given.aspectLimit ? [given.aspectLimit] : [])];
  const capacityCites: CalcCitation[] = [SW_CAPACITY, ...(given.capacity ? [given.capacity] : [])];

  const values: CalcValueRow[] = [
    { key: "wall_count", label: "Modeled walls evaluated", value: totals.wallCount, unit: "ea", cite: [SW_MODEL_GEOMETRY] },
    { key: "opening_count", label: "Hosted openings subtracted", value: totals.openingCount, unit: "ea", cite: [SW_MODEL_GEOMETRY] },
    { key: "segment_count", label: "Full-height solid segments derived", value: totals.segmentCount, unit: "ea", cite: [SW_MODEL_GEOMETRY] },
    { key: "counted_segment_count", label: "Counted shear wall segments", value: totals.countedSegmentCount, unit: "ea", cite: aspectCites },
    { key: "gross_wall_length", label: "Total modeled gross wall length", value: roundTo(totals.grossLengthFt, 3), unit: "ft", cite: [SW_MODEL_GEOMETRY] },
    { key: "effective_shear_length", label: "Effective counted shear wall length sum(L)", value: roundTo(totals.effectiveLengthFt, 3), unit: "ft", cite: [SW_MODEL_GEOMETRY, ...aspectCites] },
    {
      key: "unit_shear",
      label: "Unit shear v = V / sum(L)",
      value: totals.unitShearPlf !== null ? roundTo(totals.unitShearPlf, 2) : null,
      unit: totals.unitShearPlf !== null ? "plf" : null,
      cite: [SW_SHEAR_DIST, given.shear],
    },
    {
      key: "max_aspect_ratio",
      label: "Governing counted segment aspect ratio h/L",
      value: totals.maxAspectRatio !== null ? roundTo(totals.maxAspectRatio, 3) : null,
      unit: totals.maxAspectRatio !== null ? "ratio" : null,
      cite: aspectCites,
    },
    {
      key: "max_overturning_moment",
      label: "Governing segment overturning moment M_ot",
      value: totals.maxOverturningKipFt !== null ? roundTo(totals.maxOverturningKipFt, 2) : null,
      unit: totals.maxOverturningKipFt !== null ? "kip.ft" : null,
      cite: overturningCites,
    },
    {
      key: "max_hold_down_tension",
      label: provisional ? "Provisional hold-down tension T_max (verify dead load)" : "Governing net hold-down tension T_max",
      value: totals.maxHoldDownTensionKip !== null ? roundTo(totals.maxHoldDownTensionKip, 2) : null,
      unit: totals.maxHoldDownTensionKip !== null ? "kip" : null,
      cite: overturningCites,
    },
    {
      key: "max_chord_compression",
      label: "Chord compression C_max for this same load case",
      value: totals.maxChordCompressionKip !== null ? roundTo(totals.maxChordCompressionKip, 2) : null,
      unit: totals.maxChordCompressionKip !== null ? "kip" : null,
      cite: overturningCites,
    },
    {
      key: "utilization",
      label: "Unit shear utilization v / v_cap",
      value: totals.utilization !== null ? roundTo(totals.utilization, 4) : null,
      unit: totals.utilization !== null ? "ratio" : null,
      cite: capacityCites,
    },
  ];

  const steps: CalcStepRow[] = [
    {
      label: "Model geometry extraction",
      detail: `Selected ${totals.wallCount} wall(s) (${selection.mode}${selection.phaseName ? ", phase " + selection.phaseName : ""}), gross length ${roundTo(totals.grossLengthFt, 2)} ft, subtracted ${totals.openingCount} hosted opening(s) -> ${totals.segmentCount} full-height solid pier(s), ${totals.countedSegmentCount} counted (sum(L) = ${roundTo(totals.effectiveLengthFt, 2)} ft${aspectLimit !== null ? ` within h/L <= ${aspectLimit}` : ""}).`,
      cite: [SW_MODEL_GEOMETRY, ...aspectCites],
    },
    {
      label: "Shear distribution & unit shear",
      detail:
        totals.unitShearPlf !== null
          ? `Length-proportional distribution across ${totals.countedSegmentCount} counted segment(s): v = (${lineShearKip} kip * 1000) / ${roundTo(totals.effectiveLengthFt, 3)} ft = ${roundTo(totals.unitShearPlf, 2)} plf.`
          : "No qualifying solid segments remain; unit shear cannot be computed.",
      cite: [SW_SHEAR_DIST, given.shear],
    },
    {
      label: "Overturning & hold-down tension",
      detail:
        totals.maxHoldDownTensionKip !== null && totals.maxOverturningKipFt !== null && totals.maxChordCompressionKip !== null
          ? `M_ot = V_i * h_i (max ${roundTo(totals.maxOverturningKipFt, 2)} kip-ft); resisting dead load ${deadPlf > 0 ? `${deadFactor} * ${deadPlf} plf` : "0 plf (omitted)"}; uniform uplift ${upliftPlf === null ? "omitted" : upliftPlf + " plf"}; hold-down offset ${input.hold_down_offset_in} in at each end -> ${provisional ? "PROVISIONAL " : ""}T_max = ${roundTo(totals.maxHoldDownTensionKip, 2)} kip, C_max = ${roundTo(totals.maxChordCompressionKip, 2)} kip.`
          : "No qualifying solid segments remain; overturning forces not computed.",
      cite: overturningCites,
    },
    {
      label: "Capacity check",
      detail:
        totals.utilization !== null && totals.unitShearPlf !== null
          ? `v = ${roundTo(totals.unitShearPlf, 2)} plf vs supplied v_cap = ${capacityPlf} plf -> utilization = ${roundTo(totals.utilization, 4)} (${totals.utilization <= 1.0 ? "within supplied capacity" : "EXCEEDS supplied capacity"}).`
          : capacityPlf === null
            ? "Not checked: unit_shear_capacity_plf was not given."
            : "Not checked: no qualifying solid segments remain.",
      cite: capacityCites,
    },
  ];

  return {
    values,
    steps,
    issues,
    detail: { selection, walls: wallSummaries, segments, totals },
  };
}

export const MODELED_SHEAR_WALL_EXAMPLE: ModeledShearWallInput = {
  walls: [
    {
      id: "SW-1",
      mark: "SW-1",
      length_ft: 24,
      height_ft: 10,
      thickness_in: 5.5,
      openings: [
        { id: "D-1", type: "door", mark: "D1", offset_ft: 9.5, width_ft: 3, height_ft: 7, sill_ft: 0 },
        { id: "W-1", type: "window", mark: "W1", offset_ft: 18, width_ft: 4, height_ft: 4, sill_ft: 3 },
      ],
    },
  ],
  line_shear_kip: { value: 13, source: "Synthetic lateral analysis for example (use project diaphragm reaction)" },
  dead_load_plf: { value: 200, source: "Synthetic wall and roof dead load on solid piers" },
  dead_load_factor: { value: 0.6, source: "ASCE 7-22 2.4.1 ASD wind stability example" },
  load_basis: "ASD",
  uplift_plf: { value: 100, source: "Synthetic factored roof uplift per foot of solid pier" },
  hold_down_offset_in: 6,
  unit_shear_capacity_plf: { value: 1200, source: "SDPWS 2021 Table 4.3A, wood structural panel shear wall (example value)" },
  aspect_ratio_limit: { value: 2.0, source: "SDPWS 2021 Table 4.3.4, unreduced wood structural panel shear wall (example value)" },
};

export const MODELED_SHEAR_WALL_CALC = defineCalc({
  id: MODELED_SHEAR_WALL_CALC_ID,
  version: MODELED_SHEAR_WALL_CALC_VERSION,
  domain: "struct",
  title: "Modeled shear wall check (from modeled walls)",
  summary:
    "Reads selected modeled wall elements (by wall_ids or level + axis line) and their hosted openings, subtracts openings to derive full-height solid shear wall piers, distributes line shear proportionally by counted segment length, and computes unit shear v = V / sum(L), aspect ratios h/L, overturning moments, dead-load counter-moments, factored uplift and net chord forces in the active or selected phase, and utilization against caller-supplied capacity. Also accepts explicit wall geometry for standalone hand-worked verification.",
  codeFamily: null,
  needsModel: false,
  readsGivenModel: true,
  modelKinds: ["wall", "opening", "level", "element_type", "organization"],
  input: modeledShearWallInputSchema,
  example: MODELED_SHEAR_WALL_EXAMPLE,
  references: MODELED_SHEAR_WALL_REFERENCES,
  run: (input, ctx) => runModeledShearWall(input, ctx.model),
});
