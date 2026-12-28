// SPDX-License-Identifier: Apache-2.0
import { asElementId, lengthText, segmentCovered3, segmentsCross, unitSystemOf, type ElementId, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { decodeFeatureLineRecord, FEATURE_LINE_KIND, projectDaylightToSurface, readFeatureLines, resolveFeatureLinePoints, type FeatureLine } from "./feature-lines";
import { civilStationText } from "./stationing";
import { decodeGradingRecord, GRADING_SURFACE_KIND } from "./surfaces";

/**
 * Where slopes from a graded edge (a road's edge, a pad) meet a surface. The slopes are the caller's, and a spot where
 * a slope never meets the ground is listed, not drawn. Nothing here changes a surface: a daylight line is drawn only
 * when asked for, and `civil.build_grading_surface` and `civil.earthwork_balance` take it from there.
 */

export interface SlopeTieInOptions {
  readonly lineId: string;
  readonly surfaceId: string;
  /** Which side of the line, looking the way it runs. */
  readonly side: "left" | "right";
  /** Horizontal run for each unit up (cut) or down (fill). */
  readonly cutRun: number;
  readonly fillRun: number;
  /** How far out to look, mm. */
  readonly maxDistanceMm: number;
  /** Also look at points this far apart along each leg, mm. */
  readonly everyMm?: number;
}

export type SlopeTieInKind = "cut" | "fill" | "level";

export interface SlopeTieInPoint {
  readonly stationMm: number;
  readonly from: { readonly x: number; readonly y: number; readonly z: number };
  readonly kind: SlopeTieInKind;
  /** Where it meets the surface. Null when it doesn't: `why` says. */
  readonly to: { readonly x: number; readonly y: number; readonly z: number } | null;
  /** In plan. */
  readonly distanceMm: number | null;
  readonly why: "no_ground_here" | "not_reached" | null;
}

export interface SlopeTieInRun {
  readonly closed: boolean;
  readonly points: readonly { readonly x: number; readonly y: number; readonly z: number }[];
}

export type SlopeTieInProblemKind = "no_ground_here" | "not_reached" | "slopes_cross" | "line_out_of_date";

export interface SlopeTieIn {
  readonly lineId: ElementId;
  readonly lineName: string;
  readonly surfaceId: ElementId;
  readonly closed: boolean;
  readonly points: readonly SlopeTieInPoint[];
  readonly lengthMm: number;
  readonly furthestCutMm: number;
  readonly furthestFillMm: number;
  /** Every point meets the surface and no two slopes cross. */
  readonly complete: boolean;
  /** Runs of neighbouring slopes that all land, as a line through where they do. */
  readonly runs: readonly SlopeTieInRun[];
  /** Daylight lines already drawn from this line to this surface. */
  readonly drawnIds: readonly ElementId[];
  readonly problems: readonly { readonly problem: SlopeTieInProblemKind; readonly message: string; readonly stationsMm: readonly number[]; readonly ids: readonly ElementId[] }[];
}

/** A drawn daylight line this far from where the slopes land now is out of date, mm. */
const MOVED_MM = 10;
const MAX_POINTS = 2000;

const flat = (p: { readonly x: number; readonly y: number }): Vec2 => ({ x: p.x, y: p.y });

/** Stations whose slopes cross another's, or whose landing line crosses itself. A crossing pair can't both be built. */
function crossings(points: readonly SlopeTieInPoint[], closed: boolean): number[] {
  const landed = points.flatMap((p) => (p.to ? [{ stationMm: p.stationMm, from: flat(p.from), to: flat(p.to) }] : []));
  const out = new Set<number>();
  const n = landed.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = landed[i], b = landed[(i + 1) % n];
    // Neighbours are enough to find a slope folding over the next one.
    if (a && b && a !== b && segmentsCross(a.from, a.to, b.from, b.to)) { out.add(a.stationMm); out.add(b.stationMm); }
  }
  const leg = (i: number): readonly [Vec2, Vec2, number] | null => { const a = landed[i], b = landed[(i + 1) % n]; return a && b && (closed || i < n - 1) ? [a.to, b.to, a.stationMm] : null; };
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (closed && i === 0 && j === n - 1) continue;
    const a = leg(i), b = leg(j);
    if (a && b && segmentsCross(a[0], a[1], b[0], b[1])) { out.add(a[2]); out.add(b[2]); }
  }
  return [...out].sort((p, q) => p - q);
}

type Point3 = readonly [number, number, number];
type Leg = readonly [Point3, Point3];
const legsOf = (line: readonly Point3[], closed: boolean): Leg[] => line.flatMap((a, i) => {
  const b = line[i + 1] ?? (closed ? line[0] : undefined);
  return b ? [[a, b] as const] : [];
});

function offLine(path: readonly Leg[], reference: readonly Leg[]): boolean {
  return path.length === 0 || path.some(([a, b]) => !segmentCovered3(a, b, reference, MOVED_MM));
}

/** Runs of neighbouring points that all land. One closed run when every point of a closed line does. */
export function slopeTieInRuns(t: Pick<SlopeTieIn, "points" | "closed">): readonly SlopeTieInRun[] {
  const n = t.points.length;
  const gap = t.points.findIndex((p) => p.to === null);
  if (gap < 0) return n < 2 ? [] : [{ closed: t.closed && n > 2, points: t.points.flatMap((p) => (p.to ? [p.to] : [])) }];
  // Start a closed line just after a gap, so no run is split where the line begins.
  const order = t.closed ? [...t.points.slice(gap + 1), ...t.points.slice(0, gap + 1)] : t.points;
  const runs: { readonly x: number; readonly y: number; readonly z: number }[][] = [[]];
  for (const p of order) { if (p.to) runs.at(-1)?.push(p.to); else if ((runs.at(-1)?.length ?? 0) > 0) runs.push([]); }
  return runs.filter((r) => r.length > 1).map((points) => ({ closed: false, points }));
}

function lineOf(model: Pick<ModelState, "elements">, id: string): FeatureLine | null {
  const el = model.elements[id];
  if (!el || String(el.kind) !== FEATURE_LINE_KIND) return null;
  const read = decodeFeatureLineRecord(el);
  return read.ok ? read.featureLine : null;
}

export function slopeTieIn(model: ModelState, options: SlopeTieInOptions): SlopeTieIn | { readonly refused: string } {
  const line = lineOf(model, options.lineId);
  if (!line) return { refused: `${options.lineId} isn't a feature line in this model.` };
  const surface = model.elements[options.surfaceId];
  if (!surface || String(surface.kind) !== GRADING_SURFACE_KIND || !decodeGradingRecord(surface).ok) return { refused: `${options.surfaceId} isn't a grading surface in this model.` };
  if (!(options.cutRun > 0 && options.fillRun > 0)) return { refused: "Give the cut and fill slopes as a run for each unit of rise, above 0." };
  if (!(options.maxDistanceMm > 0) || (options.everyMm !== undefined && !(options.everyMm >= 100))) return { refused: "Look out more than 0, and at points at least 100 mm apart." };
  if (!input.safeParse(options).success) return { refused: "Use finite slopes up to 1000, a search up to 1,000,000 mm and a valid side and spacing." };
  const units = unitSystemOf(model);
  const vertices = resolveFeatureLinePoints(line, model.elements);
  if (vertices.length < 2) return { refused: `${line.name} needs two points.` };
  const unresolved = vertices.filter((p) => p.source === "fallback");
  if (unresolved.length > 0) return { refused: `${line.name} has no known height at ${unresolved.length} of its points. Give them elevations first.` };
  const [first, last] = [vertices[0], vertices.at(-1)];
  const lengthMm = (last?.stationMm ?? 0) + (line.closed && first && last ? Math.hypot(first.xMm - last.xMm, first.yMm - last.yMm) : 0);
  if (options.everyMm !== undefined && lengthMm / options.everyMm + vertices.length > MAX_POINTS) return { refused: `That is more than ${MAX_POINTS} points. Space them further apart.` };

  const found = projectDaylightToSurface(line, surface, {
    cutSlopeHToV: options.cutRun, fillSlopeHToV: options.fillRun, side: options.side, maxDistanceMm: options.maxDistanceMm,
    ...(options.everyMm === undefined ? {} : { stationSpacingMm: options.everyMm }),
  }, model.elements);
  const points = found.tieIns.map((t): SlopeTieInPoint => {
    // The projection marks a point off the surface as level and not met.
    const why = t.intersected ? null : t.mode === "grade" ? "no_ground_here" : "not_reached";
    return {
      stationMm: t.sourceStationMm, from: { x: t.sourceXMm, y: t.sourceYMm, z: t.sourceElevationMm }, kind: t.mode === "grade" ? "level" : t.mode,
      to: why === null ? { x: t.xMm, y: t.yMm, z: t.elevationMm } : null, distanceMm: why === null ? t.horizontalDistanceMm : null, why,
    };
  });

  const problems: SlopeTieIn["problems"][number][] = [];
  const at = (stations: readonly number[]): string => `${stations.slice(0, 3).map((s) => civilStationText(s, units)).join(", ")}${stations.length > 3 ? ` and ${stations.length - 3} more` : ""}`;
  const off = points.filter((p) => p.why === "no_ground_here").map((p) => p.stationMm);
  if (off.length > 0) problems.push({ problem: "no_ground_here", stationsMm: off, ids: [], message: `The line is off the surface at ${at(off)}.` });
  const open = points.filter((p) => p.why === "not_reached").map((p) => p.stationMm);
  if (open.length > 0) problems.push({ problem: "not_reached", stationsMm: open, ids: [], message: `The slope from ${at(open)} doesn't meet the surface within ${lengthText(options.maxDistanceMm, units)}, or runs off its edge.` });
  const over = crossings(points, line.closed);
  if (over.length > 0) problems.push({ problem: "slopes_cross", stationsMm: over, ids: [], message: `Slopes run into each other at ${at(over)}. Draw that corner by hand, or use a steeper slope.` });

  const runs = slopeTieInRuns({ points, closed: line.closed });
  const drawn = readFeatureLines(model.elements).featureLines.filter((l) => l.role === "daylight" && l.parentFeatureLineId === line.id && l.targetSurfaceId === options.surfaceId);
  const own = drawn.map((l) => {
    const resolved = resolveFeatureLinePoints(l, model.elements);
    return { line: l, unknown: resolved.some((p) => p.source === "fallback"),
      points: resolved.map((p): Point3 => [p.xMm, p.yMm, p.elevationMm]) };
  });
  const target = runs.map((r) => ({ closed: r.closed, points: r.points.map((p): Point3 => [p.x, p.y, p.z]) }));
  const landing = target.flatMap((r) => legsOf(r.points, r.closed));
  const moved = own.filter((l) => l.unknown || offLine(legsOf(l.points, l.line.closed), landing)).map((l) => l.line);
  // A partial drawing can follow the new slope while leaving a stretch out.
  const missing = drawn.length > 0 && moved.length === 0 && offLine(landing, own.flatMap((l) => legsOf(l.points, l.line.closed)));
  const stale = missing ? drawn : moved;
  if (stale.length > 0) problems.push({ problem: "line_out_of_date", stationsMm: [], ids: stale.map((l) => asElementId(l.id)), message: `${stale.map((l) => l.name).join(", ")} ${stale.length === 1 ? "doesn't" : "don't"} follow where these slopes land now. Delete and draw again.` });

  const most = (kind: SlopeTieInKind): number => points.reduce((max, p) => (p.kind === kind && p.distanceMm !== null ? Math.max(max, p.distanceMm) : max), 0);
  return {
    lineId: asElementId(line.id), lineName: line.name, surfaceId: surface.id, closed: line.closed, points, lengthMm, furthestCutMm: most("cut"), furthestFillMm: most("fill"),
    complete: off.length + open.length + over.length === 0, runs, drawnIds: drawn.map((l) => asElementId(l.id)), problems,
  };
}

const input = z.strictObject({
  lineId: z.string().trim().min(1).max(200), surfaceId: z.string().trim().min(1).max(200), side: z.enum(["left", "right"]),
  cutRun: z.number().finite().positive().max(1000), fillRun: z.number().finite().positive().max(1000), maxDistanceMm: z.number().finite().positive().max(1_000_000), everyMm: z.number().finite().min(100).optional(),
});

export const CIVIL_SLOPE_TIE_IN_READ = {
  id: "civil.slope_tie_in",
  label: "Find where slopes from a graded edge meet a surface",
  run(model: ModelState, raw: unknown): SlopeTieIn | { readonly refused: string } {
    const parsed = input.safeParse(raw);
    if (!parsed.success) return { refused: `civil.slope_tie_in: ${parsed.error.issues[0]?.path.join(".") ?? "input"} isn't valid.` };
    const { everyMm, ...rest } = parsed.data;
    return slopeTieIn(model, { ...rest, ...(everyMm === undefined ? {} : { everyMm }) });
  },
} satisfies PackReadDef;

export const SLOPE_TIE_IN_SHEET_ID = "civil.slope_tie_in";
const KEYS: readonly string[] = ["surfaceId", "side", "cutRun", "fillRun", "maxDistanceMm", "everyMm"];
/** Stations printed. The sheet says how many more there are. */
const MAX_ROWS = 24;

export function slopeTieInSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !KEYS.includes(k));
  if (unknown.length > 0) return { refused: `The slope tie-in takes ${KEYS.join(", ")}; ${unknown.join(", ")} is not an option.` };
  if (!request.subjectId) return { refused: "Place this block on the feature line the slopes start from." };
  const parsed = input.safeParse({ ...o, lineId: String(request.subjectId) });
  if (!parsed.success) return { refused: "Give surfaceId, side (left or right), cutRun, fillRun and maxDistanceMm. The slopes are never assumed." };
  const t = CIVIL_SLOPE_TIE_IN_READ.run(model, parsed.data);
  if ("refused" in t) return t;
  const units = unitSystemOf(model);
  const long = (mm: number): string => lengthText(mm, units);
  const shown = t.points.slice(0, MAX_ROWS);
  const kind = { cut: "Cut", fill: "Fill", level: "Level" } as const;
  return {
    template: SLOPE_TIE_IN_SHEET_ID,
    title: "Slope tie-in",
    inputs: [
      { key: "points", label: "Points along the edge", unit: "1", bind: { from: "typed", value: t.points.length }, basis: `${long(t.lengthMm)} of ${t.lineName}` },
      { key: "open", label: "Points that don't meet the ground", unit: "1", bind: { from: "typed", value: t.points.filter((p) => p.why !== null).length }, basis: `looked ${long(parsed.data.maxDistanceMm)} out` },
    ],
    lookups: [], steps: [], checks: [],
    citations: [{ section: "Slopes", note: `${parsed.data.cutRun}:1 in cut and ${parsed.data.fillRun}:1 in fill, as entered. Whether the soil stands at them isn't checked.` }],
    sections: [
      { title: "Reach", headers: ["What", "Value"], rows: [["Furthest in cut", t.furthestCutMm > 0 ? long(t.furthestCutMm) : "No cut"], ["Furthest in fill", t.furthestFillMm > 0 ? long(t.furthestFillMm) : "No fill"], ["Daylight line drawn", t.drawnIds.length === 0 ? "No" : "Yes"]] },
      {
        title: "Where each slope lands", headers: ["Station", "Edge", "Cut or fill", "Out", "Lands at"],
        rows: [
          ...shown.map((p) => [civilStationText(p.stationMm, units), long(p.from.z), kind[p.kind], p.distanceMm === null ? "" : long(p.distanceMm), p.to ? long(p.to.z) : p.why === "no_ground_here" ? "Off the surface" : "Doesn't meet it"]),
          ...(t.points.length > shown.length ? [[`${t.points.length - shown.length} more`, "", "", "", ""]] : []),
        ],
      },
      ...(t.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: t.problems.map((p, i) => [String(i + 1), p.message]) }] : []),
    ],
    result: { key: "open", label: "Points that don't meet the ground" },
    reads: [...new Set<ElementId>([t.lineId, t.surfaceId, ...t.drawnIds, ...(lineOf(model, t.lineId)?.vertices.flatMap((v) => (v.relativeToSurfaceId ? [asElementId(v.relativeToSurfaceId)] : [])) ?? [])])],
  };
}

export const SLOPE_TIE_IN_SHEET: CalcSheetTemplateRow = {
  id: SLOPE_TIE_IN_SHEET_ID,
  label: "Slope tie-in",
  discipline: "civil",
  build: (model, request) => slopeTieInSheetSpec(model, request),
  // A daylight line drawn later has no id to watch yet.
  additionalReads: (_model, request) => (el) => {
    if (String(el.kind) !== FEATURE_LINE_KIND) return false;
    const read = decodeFeatureLineRecord(el);
    return read.ok && read.featureLine.role === "daylight" && read.featureLine.parentFeatureLineId === String(request.subjectId);
  },
};
