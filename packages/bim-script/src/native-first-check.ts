// SPDX-License-Identifier: Apache-2.0
import type { ScriptOutput } from "./output";

/**
 * Pure, trade-neutral advisory checks that steer scripts toward native live
 * MutinyBIM objects (diagrams, schedules, live legends, and 5D takeoff/pricing)
 * instead of hand-drawn detail schematics or static line/text grids.
 *
 * Advisory only: never hard-blocks genuine custom 2D drafting details.
 */

export type NativeFirstWarningCode =
  | "hand_drawn_schematic"
  | "hand_drawn_schedule_or_table";

export interface NativeFirstWarning {
  readonly line: number;
  readonly rule: "native_first";
  readonly code: NativeFirstWarningCode;
  readonly message: string;
}

const SCHEMATIC_KEYWORD_RE =
  /\b(one[\s_-]?line|single[\s_-]?line|riser\s*diagram|schematic|wiring\s*diagram|flow\s*diagram|control\s*diagram|isometric\s*diagram|p&id)\b/i;

const TABLE_KEYWORD_RE =
  /\b(schedule|legend|takeoff|qto|bill\s+of\s+materials|bom|equipment\s+table|panel\s+table|symbol\s+key|material\s+list)\b/i;

const ELEC_DETAIL_COMPONENT_RE = /["'`]elec_[a-z0-9_]+["'`]/i;

const DETAIL_VIEW_SOURCE_RE =
  /\bdrafting\.detailView\s*\(|viewType\s*:\s*["']detail["']/;

const DRAFTING_PRIMITIVE_SOURCE_RE =
  /\bdrafting\.(?:line|rect|circle|arc|polyline|chain|component|text|note)\s*\(|type\s*:\s*["'](?:add_drawing_item|create_text_note|draw_detail)["']/;

const NATIVE_DIAGRAM_SOURCE_RE =
  /\bdocuments\.(?:diagram|oneLine)\s*\(|viewType\s*:\s*["']diagram["']/;

const NATIVE_SCHEDULE_SOURCE_RE =
  /\bdocuments\.(?:schedule|formSchedule|staticTable|placeSpecSheet|placeLegend)\s*\(|\bcost\.(?:takeoff|price)\s*\(|type\s*:\s*["']add_field_block["']|viewType\s*:\s*["']schedule["']/;

const LOOP_SOURCE_RE = /\b(?:for|while)\s*\(|\.(?:forEach|map)\s*\(/;

const HAND_DRAWN_SCHEMATIC_MSG =
  'Detected a hand-drawn schematic/diagram in a detail view. Prefer native live diagrams via documents.diagram(ctx, { kind: "one_line" | "air_schematic" | "hydronic_schematic" | "plumbing_riser" | "plumbing_isometric" | "lighting_controls", ... }) so diagrams stay synced with model edits and calculations (advisory — ignore for genuine custom 2D details).';

const HAND_DRAWN_TABLE_MSG =
  "Detected a hand-drafted schedule, legend, or takeoff grid built from raw lines/text. Prefer native live objects via documents.schedule, documents.formSchedule, documents.staticTable, documents.placeSpecSheet, documents.placeLegend, or cost.takeoff / cost.price so schedules, legends, and QTO stay live with the model (advisory — ignore for genuine custom 2D details).";

function firstMatchingLine(lines: readonly string[], re: RegExp): number {
  const idx = lines.findIndex((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && re.test(l));
  return idx >= 0 ? idx + 1 : 1;
}

/** Static source-level native-first advisory warnings (runs nothing). */
export function nativeFirstSourceWarnings(source: string): NativeFirstWarning[] {
  const out: NativeFirstWarning[] = [];
  const lines = source.split("\n");
  const codeOnly = lines.filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

  const hasElecComponent = ELEC_DETAIL_COMPONENT_RE.test(codeOnly);
  const hasDetailSchematic =
    !NATIVE_DIAGRAM_SOURCE_RE.test(codeOnly) &&
    DETAIL_VIEW_SOURCE_RE.test(codeOnly) &&
    SCHEMATIC_KEYWORD_RE.test(codeOnly) &&
    DRAFTING_PRIMITIVE_SOURCE_RE.test(codeOnly);

  if (hasElecComponent || hasDetailSchematic) {
    const line = hasElecComponent
      ? firstMatchingLine(lines, ELEC_DETAIL_COMPONENT_RE)
      : firstMatchingLine(lines, DETAIL_VIEW_SOURCE_RE);
    out.push({
      line,
      rule: "native_first",
      code: "hand_drawn_schematic",
      message: `Line ${line}: ${HAND_DRAWN_SCHEMATIC_MSG}`,
    });
  }

  if (!NATIVE_SCHEDULE_SOURCE_RE.test(codeOnly) && TABLE_KEYWORD_RE.test(codeOnly)) {
    const primitiveMatches = codeOnly.match(
      /\bdrafting\.(?:line|rect|polyline|chain|text|note)\s*\(|\bdocuments\.note\s*\(|type\s*:\s*["'](?:add_drawing_item|create_text_note)["']/g,
    );
    const primitiveCount = primitiveMatches?.length ?? 0;
    if ((primitiveCount >= 1 && LOOP_SOURCE_RE.test(codeOnly)) || primitiveCount >= 4) {
      const line = firstMatchingLine(
        lines,
        /\bdrafting\.(?:line|rect|polyline|chain|text|note)\s*\(|\bdocuments\.note\s*\(|type\s*:\s*["'](?:add_drawing_item|create_text_note)["']/,
      );
      out.push({
        line,
        rule: "native_first",
        code: "hand_drawn_schedule_or_table",
        message: `Line ${line}: ${HAND_DRAWN_TABLE_MSG}`,
      });
    }
  }

  return out;
}

interface Point2 {
  readonly x: number;
  readonly y: number;
}

interface OwnerDrawingStats {
  primitiveCount: number;
  gridLineOrRectCount: number;
  textPositions: Point2[];
  hasElecComponent: boolean;
}

function isAxisAlignedSegment(points: readonly Point2[]): boolean {
  if (points.length < 2) return false;
  let alignedSegments = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const dx = Math.abs(b.x - a.x);
    const dy = Math.abs(b.y - a.y);
    if ((dx <= 1e-3 && dy > 1e-3) || (dy <= 1e-3 && dx > 1e-3)) {
      alignedSegments += 1;
    }
  }
  return alignedSegments > 0;
}

function countAlignedTextCells(positions: readonly Point2[]): number {
  if (positions.length < 4) return 0;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of positions) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1);
  const tol = Math.max(2, Math.min(25, span * 0.005));

  let aligned = 0;
  for (let i = 0; i < positions.length; i += 1) {
    const p = positions[i];
    if (!p) continue;
    let sameCol = 0;
    let sameRow = 0;
    for (let j = 0; j < positions.length; j += 1) {
      if (i === j) continue;
      const q = positions[j];
      if (!q) continue;
      if (Math.abs(p.x - q.x) <= tol) sameCol += 1;
      if (Math.abs(p.y - q.y) <= tol) sameRow += 1;
    }
    if (sameCol >= 1 && sameRow >= 1) aligned += 1;
  }
  return aligned;
}

function readPoint(raw: unknown): Point2 | null {
  if (typeof raw !== "object" || raw === null) return null;
  const rec = raw as { x?: unknown; y?: unknown };
  if (typeof rec.x === "number" && Number.isFinite(rec.x) && typeof rec.y === "number" && Number.isFinite(rec.y)) {
    return { x: rec.x, y: rec.y };
  }
  return null;
}

/** Deterministic output-level native-first advisory warnings over emitted edit batches. */
export function nativeFirstOutputWarnings(output: ScriptOutput): NativeFirstWarning[] {
  if (output.kind !== "edits") return [];
  const detailViewNames = new Map<string, string>();
  const statsByOwner = new Map<string, OwnerDrawingStats>();
  let hasNativeDiagram = false;
  let hasNativeScheduleOrBlock = false;

  const statsFor = (ownerId: string): OwnerDrawingStats => {
    let entry = statsByOwner.get(ownerId);
    if (!entry) {
      entry = { primitiveCount: 0, gridLineOrRectCount: 0, textPositions: [], hasElecComponent: false };
      statsByOwner.set(ownerId, entry);
    }
    return entry;
  };

  for (const batch of output.batches) {
    for (const step of batch.commands) {
      const rec = step as Record<string, unknown>;
      if (rec.type === "create_view") {
        const viewType = rec.viewType;
        if (viewType === "diagram") hasNativeDiagram = true;
        else if (viewType === "schedule") hasNativeScheduleOrBlock = true;
        else if (viewType === "detail" && typeof rec.viewId === "string" && typeof rec.name === "string") {
          detailViewNames.set(rec.viewId, rec.name);
        }
      } else if (rec.type === "add_field_block") {
        hasNativeScheduleOrBlock = true;
      } else if (rec.type === "add_drawing_item" && typeof rec.ownerId === "string") {
        const owner = statsFor(rec.ownerId);
        const shape = rec.shape;
        const rawPoints = Array.isArray(rec.points) ? rec.points : [];
        const points = rawPoints.map(readPoint).filter((p): p is Point2 => p !== null);
        if (shape === "text") {
          if (points[0]) owner.textPositions.push(points[0]);
        } else if (shape === "line" || shape === "polyline") {
          owner.primitiveCount += 1;
          if (isAxisAlignedSegment(points)) owner.gridLineOrRectCount += 1;
        } else if (shape === "rect") {
          owner.primitiveCount += 1;
          owner.gridLineOrRectCount += 1;
        } else if (shape === "component") {
          owner.primitiveCount += 1;
          const comp = rec.component as { symbol?: unknown } | undefined;
          if (typeof comp?.symbol === "string" && comp.symbol.toLowerCase().startsWith("elec_")) {
            owner.hasElecComponent = true;
          }
        } else if (shape === "circle" || shape === "arc" || shape === "spline" || shape === "region") {
          owner.primitiveCount += 1;
        }
      } else if (rec.type === "create_text_note" && typeof rec.ownerId === "string") {
        const owner = statsFor(rec.ownerId);
        const pt = readPoint(rec.at);
        if (pt) owner.textPositions.push(pt);
      }
    }
  }

  const out: NativeFirstWarning[] = [];
  let warnedSchematic = false;
  let warnedTable = false;

  for (const [ownerId, stats] of statsByOwner) {
    if (!warnedSchematic) {
      const detailName = detailViewNames.get(ownerId);
      const isNamedSchematicDetail =
        detailName !== undefined &&
        SCHEMATIC_KEYWORD_RE.test(detailName) &&
        stats.primitiveCount > 0 &&
        !hasNativeDiagram;
      if (stats.hasElecComponent || isNamedSchematicDetail) {
        warnedSchematic = true;
        out.push({
          line: 0,
          rule: "native_first",
          code: "hand_drawn_schematic",
          message: HAND_DRAWN_SCHEMATIC_MSG,
        });
      }
    }

    if (!warnedTable && !hasNativeScheduleOrBlock) {
      const hasGridTable = stats.gridLineOrRectCount >= 6 && stats.textPositions.length >= 6;
      const hasAlignedCells = countAlignedTextCells(stats.textPositions) >= 12;
      if (hasGridTable || hasAlignedCells) {
        warnedTable = true;
        out.push({
          line: 0,
          rule: "native_first",
          code: "hand_drawn_schedule_or_table",
          message: HAND_DRAWN_TABLE_MSG,
        });
      }
    }
  }

  return out;
}
