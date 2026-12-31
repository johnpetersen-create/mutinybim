import { fineLengthText, unitSystemOf } from "../display-units";
import { elementsOfKind, isLiveElement } from "../store";
import type { Level, ModelState } from "../types";
import {
  registerPlanVectors,
  type PlanControl,
  type PlanCrop,
  type PlanFrame,
  type PlanReadWall,
  type RegisteredLevelPlan,
} from "./read-plan";
import { CAD_UNIT_MM, underlayHostLevelId, type CadUnit } from "./space-geometry";
import type { DrawingUnderlay, UnderlayVectorData } from "./types";
import { resolveUnderlayVectors } from "./underlay-vectors";

/**
 * Multi-level plan set reader: reads several level-hosted vector PDF or CAD
 * (DWG/DXF) plan sheets against shared or per-level grid controls, delegating
 * each level's geometry extraction directly to `registerPlanVectors`.
 *
 * Strictly read-only: places no elements and mutates no model state.
 *
 * Reports:
 * - Each level ordered by model elevation ascending, with its exact per-level
 *   grid residual (`maxMm`, `rmsMm`, `perPointMm`, `withinLimit`, `limitMm`)
 *   and full single-level `plan` result.
 * - Cross-set summary (`readyLevelCount`, `exceededLevelIds`,
 *   `worstResidualMm`, `worstLevelId`, and total wall/door/window/room counts).
 * - Adjacent-level vertical wall alignment (`verticalAlignment`), comparing
 *   high-confidence walls (`paired` and `gap_closed`) across consecutive floors
 *   so shifted or rotated upper-level sheets surface before anything is placed.
 */

export const MAX_PLAN_SET_SHEETS = 32;
export const DEFAULT_PLAN_SET_MAX_RESIDUAL_MM = 2;
export const DEFAULT_PLAN_SET_STACK_TOLERANCE_MM = 150;

const STACK_ANGLE_LIMIT_DEG = 3;
const OFFSET_ANGLE_LIMIT_DEG = 15;
const MIN_SEARCH_RADIUS_MM = 2000;

const CAD_UNIT_BY_MM: Readonly<Record<number, CadUnit>> = Object.fromEntries(
  (Object.entries(CAD_UNIT_MM) as Array<[CadUnit, number]>).map(([unit, mmPerUnit]) => [mmPerUnit, unit]),
);

const r1 = (n: number): number => Math.round(n * 10) / 10 + 0;
const r2 = (n: number): number => Math.round(n * 100) / 100 + 0;
const r3 = (n: number): number => Math.round(n * 1000) / 1000 + 0;

/** Carry the calibrated CAD unit into the reader when a DWG/DXF underlay omitted `vectors.cadUnit`. */
export function vectorsForPlanRead(underlay: DrawingUnderlay, vectors: UnderlayVectorData): UnderlayVectorData {
  if (underlay.source.format === "pdf" || vectors.cadUnit) return vectors;
  const inferred: CadUnit =
    (underlay.calibration?.method === "cad_units" ? CAD_UNIT_BY_MM[underlay.calibration.mmPerUnit] : undefined) ?? "mm";
  return { ...vectors, cadUnit: inferred };
}

export interface PlanSetEntrySpec {
  /** Model level id or level name hosting this plan sheet. */
  readonly level: string;
  /** Linked vector PDF or CAD (DWG/DXF) underlay id hosted on `level`. */
  readonly underlayId: string;
  /** Plan crop window in sheet/CAD units; overrides top-level `crop`. */
  readonly crop?: PlanCrop;
  /** At least three grid control points (`sheet` -> `modelMm`); overrides top-level `controls`. */
  readonly controls?: readonly PlanControl[];
  /** Maximum acceptable grid control residual in mm for this level; overrides top-level `maxResidualMm`. */
  readonly maxResidualMm?: number;
  /** Layer names whose lines may be walls; overrides top-level `layers`. */
  readonly layers?: readonly string[];
  /** Optional layer names for wall-break doors; overrides top-level `doorLayers`. */
  readonly doorLayers?: readonly string[];
  /** Optional layer names for layered-break windows; overrides top-level `windowLayers`. */
  readonly windowLayers?: readonly string[];
  /** Thinnest and thickest wall to read, mm; overrides top-level `wallThicknessMm`. */
  readonly wallThicknessMm?: readonly [number, number];
  /** Narrowest and widest door leaf to read, mm; overrides top-level `doorWidthMm`. */
  readonly doorWidthMm?: readonly [number, number];
  /** Narrowest and widest window break to read, mm; overrides top-level `windowWidthMm`. */
  readonly windowWidthMm?: readonly [number, number];
  /** Longest break bridged as `gap_closed`, mm; overrides top-level `maxGapMm`. */
  readonly maxGapMm?: number;
  /** Assumed thickness for `single_face` or `layer_only` walls, mm; overrides top-level `assumedThicknessMm`. */
  readonly assumedThicknessMm?: number;
  /** Whether to include detected doors and windows on this level; overrides top-level `includeOpenings`. */
  readonly includeOpenings?: boolean;
}

export interface PlanSetSpec {
  /** Explicit per-level plan sheets to read (1 to 32 entries, each on a distinct level and distinct underlay). */
  readonly plans: readonly PlanSetEntrySpec[];
  /** Shared plan crop window in sheet/CAD units; inherited by entries that omit `crop`. */
  readonly crop?: PlanCrop;
  /** Shared grid control points (at least three); inherited by entries that omit `controls`. */
  readonly controls?: readonly PlanControl[];
  /** Maximum acceptable grid control residual in mm (default 2). Levels exceeding this are flagged in `exceededLevelIds`. */
  readonly maxResidualMm?: number;
  /** Shared wall layer names; inherited by entries that omit `layers`. */
  readonly layers?: readonly string[];
  /** Shared door layer names; inherited by entries that omit `doorLayers`. */
  readonly doorLayers?: readonly string[];
  /** Shared window layer names; inherited by entries that omit `windowLayers`. */
  readonly windowLayers?: readonly string[];
  /** Shared thinnest and thickest wall to read, mm. Default [50, 600]. */
  readonly wallThicknessMm?: readonly [number, number];
  /** Shared narrowest and widest door leaf to read, mm. Default [500, 1500]. */
  readonly doorWidthMm?: readonly [number, number];
  /** Shared narrowest and widest window break to read, mm. Default [300, 5000]. */
  readonly windowWidthMm?: readonly [number, number];
  /** Shared longest break bridged as `gap_closed`, mm. Default 300. */
  readonly maxGapMm?: number;
  /** Shared assumed thickness for `single_face` or `layer_only` walls, mm. */
  readonly assumedThicknessMm?: number;
  /** Whether to keep detected doors and windows on each level (default true). */
  readonly includeOpenings?: boolean;
  /** Maximum centreline lateral offset in mm between high-confidence walls on adjacent levels to count as vertically stacked (default 150). */
  readonly stackToleranceMm?: number;
}

export interface PlanGridResidual {
  /** Worst control point residual in mm across all controls on this level. */
  readonly maxMm: number;
  /** Root-mean-square residual in mm across all controls on this level. */
  readonly rmsMm: number;
  /** Residual in mm for each control point, in input order. */
  readonly perPointMm: readonly number[];
  /** True when every control point residual is within `limitMm`. */
  readonly withinLimit: boolean;
  /** Maximum acceptable residual in mm checked for this level. */
  readonly limitMm: number;
}

export interface PlanLevelCounts {
  readonly walls: number;
  readonly highConfidenceWalls: number;
  readonly doors: number;
  readonly windows: number;
  readonly rooms: number;
  readonly notes: number;
}

export interface PlanSetLevelRead {
  readonly levelId: string;
  readonly levelName: string;
  readonly elevationMm: number;
  readonly underlayId: string;
  readonly gridResidual: PlanGridResidual;
  readonly counts: PlanLevelCounts;
  /** Full single-level registered plan read in model mm (read-only). */
  readonly plan: RegisteredLevelPlan;
}

export interface PlanSetSummary {
  readonly levelCount: number;
  /** Count of levels whose grid residual stayed within their limit. */
  readonly readyLevelCount: number;
  /** Level ids whose grid residual exceeded their limit (never silently hidden). */
  readonly exceededLevelIds: readonly string[];
  /** Worst `gridResidual.maxMm` across all levels in the set. */
  readonly worstResidualMm: number;
  /** Level id carrying `worstResidualMm` (null only when no levels were read). */
  readonly worstLevelId: string | null;
  readonly totalWalls: number;
  readonly totalHighConfidenceWalls: number;
  readonly totalDoors: number;
  readonly totalWindows: number;
  /** Total room label candidates across all levels. */
  readonly totalRooms: number;
  readonly totalNotes: number;
}

export type PlanWallStackStatus = "stacked" | "offset" | "unmatched";

export interface PlanWallStackComparison {
  readonly upperWallId: string;
  readonly lowerWallId: string | null;
  readonly status: PlanWallStackStatus;
  /** Perpendicular centreline offset in mm from the matched lower wall; null when unmatched. */
  readonly offsetMm: number | null;
  /** Angular difference in degrees (0..90) between upper and lower walls; null when unmatched. */
  readonly angleDiffDeg: number | null;
  /** Overlapping span along the lower wall in mm (0 when unmatched). */
  readonly overlapMm: number;
}

export interface PlanAdjacentLevelAlignment {
  readonly lowerLevelId: string;
  readonly lowerLevelName: string;
  readonly upperLevelId: string;
  readonly upperLevelName: string;
  readonly lowerWallCount: number;
  readonly upperWallCount: number;
  readonly stackedCount: number;
  readonly offsetCount: number;
  readonly unmatchedCount: number;
  /** Worst perpendicular offset in mm among stacked or offset walls; null when no wall matched. */
  readonly maxOffsetMm: number | null;
  /** Worst angular difference in degrees among stacked or offset walls; null when no wall matched. */
  readonly maxAngleDiffDeg: number | null;
  readonly walls: readonly PlanWallStackComparison[];
}

export interface PlanVerticalAlignmentReport {
  readonly stackToleranceMm: number;
  readonly pairs: readonly PlanAdjacentLevelAlignment[];
  readonly totalStacked: number;
  readonly totalOffset: number;
  readonly totalUnmatched: number;
}

export interface PlanSetRead {
  /** Level reads ordered by model level elevation ascending (tie-broken by level id). */
  readonly levels: readonly PlanSetLevelRead[];
  readonly summary: PlanSetSummary;
  readonly verticalAlignment: PlanVerticalAlignmentReport;
}

function resolveLevel(model: Pick<ModelState, "elements">, allLevels: readonly Level[], ref: string): Level {
  const trimmed = typeof ref === "string" ? ref.trim() : "";
  if (!trimmed) throw new Error("Give a level id or name for every plan entry.");
  const direct = model.elements[trimmed];
  if (isLiveElement(direct) && direct.kind === "level") return direct;
  const lower = trimmed.toLowerCase();
  const matches = allLevels.filter((lv) => lv.name.trim().toLowerCase() === lower);
  if (matches.length === 1 && matches[0]) return matches[0];
  if (matches.length > 1) {
    throw new Error(`Level name "${trimmed}" matches multiple levels (${matches.map((m) => m.id).join(", ")}). Pass the level id instead.`);
  }
  throw new Error(`Level "${trimmed}" was not found. Read model levels and pass a valid level id or name.`);
}

function isHighConfidenceWall(wall: PlanReadWall): boolean {
  return wall.confidence === "paired" || wall.confidence === "gap_closed";
}

function compareAdjacentWalls(
  lower: PlanSetLevelRead,
  upper: PlanSetLevelRead,
  stackToleranceMm: number,
): PlanAdjacentLevelAlignment {
  const lowerWalls = lower.plan.walls.filter(isHighConfidenceWall);
  const upperWalls = upper.plan.walls.filter(isHighConfidenceWall);
  const searchRadiusMm = Math.max(stackToleranceMm * 10, MIN_SEARCH_RADIUS_MM);

  const walls: PlanWallStackComparison[] = [];
  let stackedCount = 0;
  let offsetCount = 0;
  let unmatchedCount = 0;
  let maxOffsetMm: number | null = null;
  let maxAngleDiffDeg: number | null = null;

  for (const uw of upperWalls) {
    const udx = uw.end.x - uw.start.x;
    const udy = uw.end.y - uw.start.y;
    const uLen = Math.hypot(udx, udy);
    if (uLen <= 1e-6) {
      unmatchedCount += 1;
      walls.push({ upperWallId: uw.id, lowerWallId: null, status: "unmatched", offsetMm: null, angleDiffDeg: null, overlapMm: 0 });
      continue;
    }
    const uux = udx / uLen;
    const uuy = udy / uLen;
    const umx = (uw.start.x + uw.end.x) / 2;
    const umy = (uw.start.y + uw.end.y) / 2;

    let best: {
      readonly lowerWallId: string;
      readonly offsetMm: number;
      readonly angleDiffDeg: number;
      readonly overlapMm: number;
      readonly score: number;
    } | null = null;

    for (const lw of lowerWalls) {
      const ldx = lw.end.x - lw.start.x;
      const ldy = lw.end.y - lw.start.y;
      const lLen = Math.hypot(ldx, ldy);
      if (lLen <= 1e-6) continue;
      const lux = ldx / lLen;
      const luy = ldy / lLen;

      const dot = Math.min(1, Math.abs(uux * lux + uuy * luy));
      const angleDiffDeg = (Math.acos(dot) * 180) / Math.PI;
      if (angleDiffDeg > OFFSET_ANGLE_LIMIT_DEG) continue;

      const projA = (uw.start.x - lw.start.x) * lux + (uw.start.y - lw.start.y) * luy;
      const projB = (uw.end.x - lw.start.x) * lux + (uw.end.y - lw.start.y) * luy;
      const lo = Math.min(projA, projB);
      const hi = Math.max(projA, projB);
      const overlapMm = Math.max(0, Math.min(hi, lLen) - Math.max(lo, 0));
      const minOverlap = Math.min(200, 0.25 * Math.min(uLen, lLen));
      if (overlapMm < minOverlap) continue;

      const offsetMm = Math.abs(-(umx - lw.start.x) * luy + (umy - lw.start.y) * lux);
      if (offsetMm > searchRadiusMm) continue;

      const score = offsetMm + angleDiffDeg * 10;
      if (!best || score < best.score || (score === best.score && lw.id < best.lowerWallId)) {
        best = { lowerWallId: lw.id, offsetMm, angleDiffDeg, overlapMm, score };
      }
    }

    if (!best) {
      unmatchedCount += 1;
      walls.push({ upperWallId: uw.id, lowerWallId: null, status: "unmatched", offsetMm: null, angleDiffDeg: null, overlapMm: 0 });
      continue;
    }

    const stacked = best.offsetMm <= stackToleranceMm && best.angleDiffDeg <= STACK_ANGLE_LIMIT_DEG;
    const status: PlanWallStackStatus = stacked ? "stacked" : "offset";
    if (stacked) stackedCount += 1;
    else offsetCount += 1;

    const offsetRounded = r1(best.offsetMm);
    const angleRounded = r2(best.angleDiffDeg);
    maxOffsetMm = maxOffsetMm === null ? offsetRounded : Math.max(maxOffsetMm, offsetRounded);
    maxAngleDiffDeg = maxAngleDiffDeg === null ? angleRounded : Math.max(maxAngleDiffDeg, angleRounded);

    walls.push({
      upperWallId: uw.id,
      lowerWallId: best.lowerWallId,
      status,
      offsetMm: offsetRounded,
      angleDiffDeg: angleRounded,
      overlapMm: r1(best.overlapMm),
    });
  }

  return {
    lowerLevelId: lower.levelId,
    lowerLevelName: lower.levelName,
    upperLevelId: upper.levelId,
    upperLevelName: upper.levelName,
    lowerWallCount: lowerWalls.length,
    upperWallCount: upperWalls.length,
    stackedCount,
    offsetCount,
    unmatchedCount,
    maxOffsetMm,
    maxAngleDiffDeg,
    walls,
  };
}

/**
 * Read multiple level-hosted vector PDF or CAD (DWG/DXF) plan sheets against
 * shared or per-level grid controls, reporting per-level grid residuals and
 * cross-level vertical wall alignment without mutating the model.
 */
export function readPlanSet(model: Pick<ModelState, "elements" | "settings">, spec: PlanSetSpec): PlanSetRead {
  if (!spec || typeof spec !== "object") {
    throw new Error("Give a plan set specification with a non-empty plans list.");
  }
  if (!Array.isArray(spec.plans as unknown) || spec.plans.length === 0) {
    throw new Error("Give at least one plan sheet in plans.");
  }
  if (spec.plans.length > MAX_PLAN_SET_SHEETS) {
    throw new Error(`Read at most ${MAX_PLAN_SET_SHEETS} plan sheets in one set.`);
  }
  const defaultMaxResidualMm = spec.maxResidualMm ?? DEFAULT_PLAN_SET_MAX_RESIDUAL_MM;
  if (!Number.isFinite(defaultMaxResidualMm) || defaultMaxResidualMm <= 0) {
    throw new Error("Give a positive finite maxResidualMm.");
  }
  const stackToleranceMm = spec.stackToleranceMm ?? DEFAULT_PLAN_SET_STACK_TOLERANCE_MM;
  if (!Number.isFinite(stackToleranceMm) || stackToleranceMm < 0) {
    throw new Error("Give a finite stackToleranceMm of 0 or more.");
  }

  const allLevels = elementsOfKind(model.elements, "level");
  const units = unitSystemOf(model);
  const seenLevelIds = new Set<string>();
  const seenUnderlayIds = new Set<string>();

  interface PreparedEntry {
    readonly level: Level;
    readonly underlay: DrawingUnderlay;
    readonly vectors: UnderlayVectorData;
    readonly frame: PlanFrame;
    readonly includeOpenings: boolean;
  }

  // Validate every entry upfront before reading any sheet (fail-closed).
  const prepared: PreparedEntry[] = [];
  for (let i = 0; i < spec.plans.length; i++) {
    const entry = spec.plans[i];
    if (!entry || typeof entry !== "object") {
      throw new Error(`Plan entry ${i + 1} must be an object with level and underlayId.`);
    }
    const level = resolveLevel(model, allLevels, entry.level);
    if (seenLevelIds.has(level.id)) {
      throw new Error(`Duplicate level "${level.name}" (${level.id}) in plans. Pass one plan sheet per level.`);
    }
    seenLevelIds.add(level.id);

    const underlayId = typeof entry.underlayId === "string" ? entry.underlayId.trim() : "";
    if (!underlayId) {
      throw new Error(`Plan entry for level "${level.name}" needs a linked drawing underlayId.`);
    }
    if (seenUnderlayIds.has(underlayId)) {
      throw new Error(`Duplicate underlay "${underlayId}" in plans. Pass each linked drawing at most once.`);
    }
    seenUnderlayIds.add(underlayId);

    const rawEl = model.elements[underlayId];
    if (!isLiveElement(rawEl) || rawEl.kind !== "drawing_underlay" || rawEl.source.format === "image") {
      throw new Error(`Underlay "${underlayId}" is not a linked vector drawing with stored linework.`);
    }
    const resolved = resolveUnderlayVectors(model.elements, rawEl);
    if (resolved.status === "missing") throw new Error(resolved.reason);
    if (resolved.status === "none") {
      throw new Error(`Underlay "${underlayId}" has no stored vectors.`);
    }
    if (rawEl.placement && rawEl.placement.kind !== "level") {
      throw new Error(`Underlay "${underlayId}" is hosted on a ${rawEl.placement.kind.replace("_", " ")}, not a level.`);
    }
    const hostLevelId = underlayHostLevelId(rawEl);
    if (hostLevelId !== level.id) {
      const hostEl = hostLevelId ? model.elements[hostLevelId] : undefined;
      const hostLabel = isLiveElement(hostEl) && hostEl.kind === "level" ? `${hostEl.name} (${hostEl.id})` : (hostLevelId ?? "none");
      throw new Error(`Underlay "${underlayId}" is hosted on level "${hostLabel}", not "${level.name}" (${level.id}). Match each sheet to its own host level.`);
    }

    const crop = entry.crop ?? spec.crop;
    if (!crop) {
      throw new Error(`Plan for level "${level.name}" needs a crop window (either on the entry or shared on the set).`);
    }
    const controls = entry.controls ?? spec.controls;
    if (!controls) {
      throw new Error(`Plan for level "${level.name}" needs at least three grid controls (either on the entry or shared on the set).`);
    }
    const limitMm = entry.maxResidualMm ?? defaultMaxResidualMm;
    if (!Number.isFinite(limitMm) || limitMm <= 0) {
      throw new Error(`Plan for level "${level.name}" needs a positive finite maxResidualMm.`);
    }

    const layers = entry.layers ?? spec.layers;
    const doorLayers = entry.doorLayers ?? spec.doorLayers;
    const windowLayers = entry.windowLayers ?? spec.windowLayers;
    const wallThicknessMm = entry.wallThicknessMm ?? spec.wallThicknessMm;
    const doorWidthMm = entry.doorWidthMm ?? spec.doorWidthMm;
    const windowWidthMm = entry.windowWidthMm ?? spec.windowWidthMm;
    const maxGapMm = entry.maxGapMm ?? spec.maxGapMm;
    const assumedThicknessMm = entry.assumedThicknessMm ?? spec.assumedThicknessMm;

    const frame: PlanFrame = {
      crop,
      controls,
      toleranceMm: limitMm,
      ...(layers ? { layers } : {}),
      ...(doorLayers ? { doorLayers } : {}),
      ...(windowLayers ? { windowLayers } : {}),
      ...(wallThicknessMm ? { wallThicknessMm } : {}),
      ...(doorWidthMm ? { doorWidthMm } : {}),
      ...(windowWidthMm ? { windowWidthMm } : {}),
      ...(maxGapMm !== undefined ? { maxGapMm } : {}),
      ...(assumedThicknessMm !== undefined ? { assumedThicknessMm } : {}),
    };

    prepared.push({
      level,
      underlay: rawEl,
      vectors: vectorsForPlanRead(rawEl, resolved.vectors),
      frame,
      includeOpenings: entry.includeOpenings ?? spec.includeOpenings ?? true,
    });
  }

  // Order deterministically by level elevation ascending (tie-broken by level id).
  prepared.sort((a, b) => a.level.elevationMm - b.level.elevationMm || (a.level.id < b.level.id ? -1 : a.level.id > b.level.id ? 1 : 0));

  const levels: PlanSetLevelRead[] = [];
  const exceededLevelIds: string[] = [];
  let readyLevelCount = 0;
  let worstResidualRaw = -1;
  let worstResidualMm = 0;
  let worstLevelId: string | null = null;
  let totalWalls = 0;
  let totalHighConfidenceWalls = 0;
  let totalDoors = 0;
  let totalWindows = 0;
  let totalRooms = 0;
  let totalNotes = 0;

  for (const item of prepared) {
    const rawRead = registerPlanVectors(item.vectors, item.frame, units, false);
    const limitMm = item.frame.toleranceMm;
    const rawResiduals = rawRead.residualsMm;
    const rawMax = rawResiduals.reduce((m, v) => Math.max(m, v), 0);
    const rms = Math.sqrt(rawResiduals.reduce((sum, v) => sum + v * v, 0) / rawResiduals.length);
    const withinLimit = rawResiduals.every((v) => v <= limitMm);

    const gridResidual: PlanGridResidual = {
      maxMm: r3(rawMax),
      rmsMm: r3(rms),
      perPointMm: rawResiduals.map(r3),
      withinLimit,
      limitMm,
    };

    const notes = withinLimit
      ? rawRead.notes
      : [
          ...rawRead.notes,
          {
            reason: `Grid control residual (${fineLengthText(rawMax, units)}) exceeds the allowed limit (${fineLengthText(limitMm, units)}) on level "${item.level.name}". Check sheet scale, origin, and orientation before placing elements.`,
            segmentIds: [],
          },
        ];

    const plan: RegisteredLevelPlan = {
      ...rawRead,
      doors: item.includeOpenings ? rawRead.doors : [],
      windows: item.includeOpenings ? rawRead.windows : [],
      notes,
      underlayId: item.underlay.id,
      levelId: item.level.id,
    };

    const highConfidenceWalls = plan.walls.filter(isHighConfidenceWall).length;
    const counts: PlanLevelCounts = {
      walls: plan.walls.length,
      highConfidenceWalls,
      doors: plan.doors.length,
      windows: plan.windows.length,
      rooms: plan.labels.length,
      notes: plan.notes.length,
    };

    if (withinLimit) readyLevelCount += 1;
    else exceededLevelIds.push(item.level.id);

    if (rawMax > worstResidualRaw) {
      worstResidualRaw = rawMax;
      worstResidualMm = gridResidual.maxMm;
      worstLevelId = item.level.id;
    }

    totalWalls += counts.walls;
    totalHighConfidenceWalls += counts.highConfidenceWalls;
    totalDoors += counts.doors;
    totalWindows += counts.windows;
    totalRooms += counts.rooms;
    totalNotes += counts.notes;

    levels.push({
      levelId: item.level.id,
      levelName: item.level.name,
      elevationMm: item.level.elevationMm,
      underlayId: item.underlay.id,
      gridResidual,
      counts,
      plan,
    });
  }

  const pairs: PlanAdjacentLevelAlignment[] = [];
  let totalStacked = 0;
  let totalOffset = 0;
  let totalUnmatched = 0;
  for (let i = 0; i + 1 < levels.length; i++) {
    const lower = levels[i];
    const upper = levels[i + 1];
    if (!lower || !upper) continue;
    const pair = compareAdjacentWalls(lower, upper, stackToleranceMm);
    pairs.push(pair);
    totalStacked += pair.stackedCount;
    totalOffset += pair.offsetCount;
    totalUnmatched += pair.unmatchedCount;
  }

  return {
    levels,
    summary: {
      levelCount: levels.length,
      readyLevelCount,
      exceededLevelIds,
      worstResidualMm,
      worstLevelId,
      totalWalls,
      totalHighConfidenceWalls,
      totalDoors,
      totalWindows,
      totalRooms,
      totalNotes,
    },
    verticalAlignment: {
      stackToleranceMm,
      pairs,
      totalStacked,
      totalOffset,
      totalUnmatched,
    },
  };
}
