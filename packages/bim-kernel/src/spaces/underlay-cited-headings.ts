// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind } from "../store";
import type { ElementId, ModelState } from "../types";
import type { DrawingUnderlay, UnderlayVectorData, UnderlayVectorText } from "./types";
import { resolveUnderlayVectors, underlayTruncationOf } from "./underlay-vectors";

/**
 * Propose schedule column headings and legend entries from a linked vector PDF
 * page (`drawing_underlay`), with exact source citations and page coordinates.
 *
 * Read-only and deterministic: mutates nothing, never guesses from raster or
 * text-less PDFs, and fails closed with a plain-language reason whenever vector
 * text is absent, the underlay is not a PDF, or regions/options are invalid.
 */

export const MAX_CITED_SCHEDULE_COLUMNS = 60;
export const MAX_CITED_HEADING_CHARS = 120;
export const MAX_CITED_COLUMN_KEY_CHARS = 80;
export const MAX_CITED_LEGEND_CODE_CHARS = 24;

/** A rectangular region on a PDF page in page points (PDF y up). */
export interface CitedPdfRegion {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface CitedScheduleProposalSpec {
  /** Id or unique source name of a linked vector PDF `drawing_underlay`. */
  readonly underlayId: string;
  /** Optional bounding box (PDF points, y up) scoping schedule heading extraction. */
  readonly scheduleRegion?: CitedPdfRegion;
  /** Optional bounding box (PDF points, y up) scoping legend entry extraction. */
  readonly legendRegion?: CitedPdfRegion;
  /** Optional layer name filter (case-insensitive). Default: every layer. */
  readonly layers?: readonly string[];
  /** Vertical grouping tolerance for items on the same horizontal line (PDF points). */
  readonly rowTolerancePt?: number;
  /** Minimum horizontal gap splitting adjacent column cells on one line (PDF points). */
  readonly columnGapPt?: number;
}

export interface CitedPdfSource {
  readonly underlayId: ElementId;
  readonly sourceName: string;
  readonly sourceRef: string;
  readonly page: number;
  readonly sourceDigest?: string;
  readonly sourceFileDigest?: string;
  readonly vectorsDigest?: string;
  readonly sourceUnit: "pdf-point";
}

export interface CitedPdfItemCitation {
  readonly underlayId: ElementId;
  readonly sourceName: string;
  readonly sourceRef: string;
  readonly page: number;
  readonly sourceDigest?: string;
  readonly sourceFileDigest?: string;
  readonly bounds: CitedPdfRegion;
}

export type CitedProposalConfidence = "high" | "medium" | "low";

export type CitedProposalWarningCode =
  | "truncated_vectors"
  | "rotated_text_skipped"
  | "duplicate_heading"
  | "short_heading"
  | "merged_heading"
  | "clamped_heading"
  | "column_limit_exceeded"
  | "no_schedule_detected"
  | "duplicate_legend_code"
  | "orphan_legend_code"
  | "unparsed_legend_line"
  | "no_legend_detected";

export interface CitedPdfProposalWarning {
  readonly code: CitedProposalWarningCode;
  readonly message: string;
  readonly bounds?: CitedPdfRegion;
}

export interface ProposedScheduleHeading {
  /** Deterministic unique static-table column key (`[a-z0-9_]`, 1..80 chars). */
  readonly key: string;
  /** Proposed column heading text as read from the PDF vector text. */
  readonly label: string;
  /** 0-based left-to-right column index. */
  readonly index: number;
  /** Tight bounding box of the heading text in PDF points. */
  readonly bounds: CitedPdfRegion;
  /** Indexes into `vectors.texts` that formed this heading. */
  readonly textIndices: readonly number[];
  readonly layer: string;
  readonly confidence: CitedProposalConfidence;
  readonly warnings: readonly string[];
  readonly citation: CitedPdfItemCitation;
}

export interface ProposedLegendEntry {
  /** Short code, symbol key, or abbreviation read from the left side of the row. */
  readonly code: string;
  /** Description read from the right side of the row. */
  readonly description: string;
  /** 0-based top-to-bottom row index. */
  readonly rowIndex: number;
  /** Tight bounding box of the legend row in PDF points. */
  readonly bounds: CitedPdfRegion;
  /** Indexes into `vectors.texts` that formed this entry. */
  readonly textIndices: readonly number[];
  readonly layer: string;
  readonly confidence: CitedProposalConfidence;
  readonly warnings: readonly string[];
  readonly citation: CitedPdfItemCitation;
}

export interface ProposedScheduleSection {
  readonly detected: boolean;
  readonly region?: CitedPdfRegion;
  readonly headings: readonly ProposedScheduleHeading[];
  readonly warnings: readonly CitedPdfProposalWarning[];
  readonly citationLine: string;
}

export interface ProposedLegendSection {
  readonly detected: boolean;
  readonly region?: CitedPdfRegion;
  readonly entries: readonly ProposedLegendEntry[];
  readonly warnings: readonly CitedPdfProposalWarning[];
  readonly citationLine: string;
}

export type CitedPdfUnavailableCode =
  | "missing_underlay"
  | "not_pdf"
  | "missing_vectors"
  | "no_vectors"
  | "no_text"
  | "invalid_region"
  | "invalid_layers"
  | "invalid_options"
  | "empty_region"
  | "nothing_detected";

export interface CitedPdfHeadingsProposed {
  readonly status: "proposed";
  readonly citation: CitedPdfSource;
  readonly schedule: ProposedScheduleSection;
  readonly legend: ProposedLegendSection;
  readonly warnings: readonly CitedPdfProposalWarning[];
  readonly summary: string;
}

export interface CitedPdfHeadingsUnavailable {
  readonly status: "unavailable";
  readonly code: CitedPdfUnavailableCode;
  readonly reason: string;
}

export type CitedPdfHeadingsProposal = CitedPdfHeadingsProposed | CitedPdfHeadingsUnavailable;

interface ScopedText {
  readonly index: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly layerIndex: number;
  readonly layer: string;
}

interface TextLine {
  readonly y: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly items: readonly ScopedText[];
}

const CHAR_WIDTH_FACTOR = 0.58;
const HORIZONTAL_RULE_EPS = 0.5;
const VERTICAL_RULE_EPS = 0.5;
const LEGEND_BANNER_RE = /^\s*(?:[A-Z0-9][A-Z0-9\s/&.-]{0,36}\b)?(?:LEGEND|ABBREVIATIONS?|SYMBOL\s+KEY)\s*:?\s*$/i;
const LEGEND_HEADER_LEFT_RE = /^(?:CODE|SYM(?:BOL)?|MARK|KEY|ABBR(?:EVIATION)?|ITEM|TAG|ID)$/i;
const LEGEND_HEADER_RIGHT_RE = /^(?:DESCRIPTION|MEANING|DEFINITION|NOTES?|REMARKS?|TITLE|NAME)$/i;
const INLINE_LEGEND_RE = /^([A-Za-z0-9][A-Za-z0-9./_+#-]{0,23})\s*(?:[—–=]|\s-\s|:\s+)\s*(.+)$/;
const ORPHAN_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9./_+#-]{0,15}$/;
const SCHEDULE_TITLE_RE = /\b(?:SCHEDULE|TABLE|LIST|SUMMARY|MATRIX)\b/i;

function roundPt(v: number): number {
  return Math.round(v * 1000) / 1000 + 0;
}

function unavailable(code: CitedPdfUnavailableCode, reason: string): CitedPdfHeadingsUnavailable {
  return { status: "unavailable", code, reason };
}

function validateRegion(region: CitedPdfRegion | undefined, label: string): string | null {
  if (region === undefined) return null;
  if (typeof region !== "object" || region === null) {
    return `${label} must be an object with minX, minY, maxX and maxY in PDF points.`;
  }
  const vals = [region.minX, region.minY, region.maxX, region.maxY];
  if (!vals.every((n) => typeof n === "number" && Number.isFinite(n))) {
    return `${label} needs finite minX, minY, maxX and maxY in PDF points.`;
  }
  if (!(region.maxX > region.minX && region.maxY > region.minY)) {
    return `${label} is empty: maxX and maxY must be greater than minX and minY.`;
  }
  return null;
}

function pointInRegion(x: number, y: number, r: CitedPdfRegion): boolean {
  return x >= r.minX && x <= r.maxX && y >= r.minY && y <= r.maxY;
}

function unionBounds(items: readonly { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }[]): CitedPdfRegion {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of items) {
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX: roundPt(minX), minY: roundPt(minY), maxX: roundPt(maxX), maxY: roundPt(maxY) };
}

function isHorizontalRotation(deg: number | undefined): boolean {
  if (deg === undefined || !Number.isFinite(deg)) return true;
  const norm = ((deg % 360) + 360) % 360;
  return norm <= 15 || norm >= 345;
}

function median(values: readonly number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? fallback;
  return ((sorted[mid - 1] ?? fallback) + (sorted[mid] ?? fallback)) / 2;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function shortDigest(digest: string): string {
  const idx = digest.indexOf(":");
  if (idx >= 0) {
    const prefix = digest.slice(0, idx + 1);
    const body = digest.slice(idx + 1);
    return body.length > 16 ? `${prefix}${body.slice(0, 16)}...` : digest;
  }
  return digest.length > 16 ? `${digest.slice(0, 16)}...` : digest;
}

/** Format a deterministic, human-readable citation string for table footers and notes. */
export function formatCitedPdfLine(source: CitedPdfSource, region?: CitedPdfRegion): string {
  const parts: string[] = [`p. ${source.page}`];
  if (source.sourceRef && source.sourceRef !== source.sourceName) {
    parts.push(`ref ${source.sourceRef}`);
  }
  const digest = source.sourceDigest ?? source.sourceFileDigest ?? source.vectorsDigest;
  if (digest) {
    parts.push(`digest ${shortDigest(digest)}`);
  }
  if (region) {
    parts.push(
      `region x=${roundPt(region.minX)}..${roundPt(region.maxX)} y=${roundPt(region.minY)}..${roundPt(region.maxY)} pt`,
    );
  }
  return `Source: ${source.sourceName} (${parts.join(", ")})`;
}

function itemCitation(source: CitedPdfSource, bounds: CitedPdfRegion): CitedPdfItemCitation {
  return {
    underlayId: source.underlayId,
    sourceName: source.sourceName,
    sourceRef: source.sourceRef,
    page: source.page,
    ...(source.sourceDigest !== undefined ? { sourceDigest: source.sourceDigest } : {}),
    ...(source.sourceFileDigest !== undefined ? { sourceFileDigest: source.sourceFileDigest } : {}),
    bounds,
  };
}

function resolveUnderlay(
  model: Pick<ModelState, "elements">,
  ref: string,
): { readonly ok: true; readonly underlay: DrawingUnderlay } | { readonly ok: false; readonly reason: string } {
  const trimmed = ref.trim();
  if (!trimmed) {
    return { ok: false, reason: "Give the underlayId (or exact name) of a linked vector PDF page." };
  }
  const direct = model.elements[ref];
  if (direct && direct.kind === "drawing_underlay") {
    return { ok: true, underlay: direct };
  }
  const want = trimmed.toLowerCase();
  const matches = elementsOfKind(model.elements, "drawing_underlay").filter(
    (u) => u.source.name.trim().toLowerCase() === want,
  );
  if (matches.length === 1 && matches[0]) {
    return { ok: true, underlay: matches[0] };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      reason: `More than one linked drawing is named "${ref}" (${matches.map((u) => u.id).join(", ")}). Pass the underlayId instead.`,
    };
  }
  return {
    ok: false,
    reason: `No linked drawing "${ref}" is in the model slice. Include "drawing_underlay" in reads.kinds and pass an id from documents.underlays.`,
  };
}

function groupIntoLines(items: readonly ScopedText[], rowTolerancePt: number): TextLine[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x || a.index - b.index);
  const lines: TextLine[] = [];
  let current: ScopedText[] = [];
  let anchorY = sorted[0]?.y ?? 0;

  const flush = () => {
    if (current.length === 0) return;
    const ordered = [...current].sort((a, b) => a.x - b.x || b.y - a.y || a.index - b.index);
    const bounds = unionBounds(ordered);
    lines.push({
      y: roundPt(median(ordered.map((t) => t.y), anchorY)),
      minX: bounds.minX,
      maxX: bounds.maxX,
      minY: bounds.minY,
      maxY: bounds.maxY,
      items: ordered,
    });
  };

  for (const item of sorted) {
    if (current.length === 0) {
      current = [item];
      anchorY = item.y;
    } else if (Math.abs(anchorY - item.y) <= rowTolerancePt) {
      current.push(item);
    } else {
      flush();
      current = [item];
      anchorY = item.y;
    }
  }
  flush();
  return lines;
}

interface HorizontalChunk {
  readonly items: readonly ScopedText[];
  readonly text: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

function lineChunks(line: TextLine, columnGapPt: number): HorizontalChunk[] {
  const chunks: ScopedText[][] = [];
  for (const item of line.items) {
    const prev = chunks[chunks.length - 1];
    if (!prev) {
      chunks.push([item]);
      continue;
    }
    const prevMaxX = prev.reduce((acc, t) => Math.max(acc, t.maxX), -Infinity);
    if (item.minX - prevMaxX < columnGapPt) {
      prev.push(item);
    } else {
      chunks.push([item]);
    }
  }
  return chunks.map((group) => {
    const bounds = unionBounds(group);
    return {
      items: group,
      text: group.map((t) => t.text).join(" ").replace(/\s+/g, " ").trim(),
      ...bounds,
    };
  });
}

function horizontalRuleYs(
  vectors: UnderlayVectorData,
  region: CitedPdfRegion,
  minSpanWidth: number,
  allowedLayers: ReadonlySet<number> | null,
): number[] {
  const ys: number[] = [];
  for (const [x1, y1, x2, y2, layerIndex] of vectors.segments) {
    if (allowedLayers !== null && !allowedLayers.has(layerIndex)) continue;
    if (Math.abs(y1 - y2) > HORIZONTAL_RULE_EPS) continue;
    const y = (y1 + y2) / 2;
    if (y < region.minY - 2 || y > region.maxY + 2) continue;
    const lo = Math.max(Math.min(x1, x2), region.minX - 2);
    const hi = Math.min(Math.max(x1, x2), region.maxX + 2);
    if (hi - lo >= minSpanWidth) ys.push(y);
  }
  ys.sort((a, b) => b - a);
  const deduped: number[] = [];
  for (const y of ys) {
    const prev = deduped[deduped.length - 1];
    if (prev === undefined || Math.abs(prev - y) > 1.0) deduped.push(y);
  }
  return deduped;
}

function verticalDividerXs(
  vectors: UnderlayVectorData,
  band: CitedPdfRegion,
  allowedLayers: ReadonlySet<number> | null,
): number[] {
  const bandHeight = Math.max(1, band.maxY - band.minY);
  const minSpan = bandHeight * 0.55;
  const xs: number[] = [];
  for (const [x1, y1, x2, y2, layerIndex] of vectors.segments) {
    if (allowedLayers !== null && !allowedLayers.has(layerIndex)) continue;
    if (Math.abs(x1 - x2) > VERTICAL_RULE_EPS) continue;
    const x = (x1 + x2) / 2;
    if (x <= band.minX + 1 || x >= band.maxX - 1) continue;
    const lo = Math.max(Math.min(y1, y2), band.minY - 4);
    const hi = Math.min(Math.max(y1, y2), band.maxY + 4);
    if (hi - lo >= minSpan) xs.push(x);
  }
  xs.sort((a, b) => a - b);
  const deduped: number[] = [];
  for (const x of xs) {
    const prev = deduped[deduped.length - 1];
    if (prev === undefined || Math.abs(prev - x) > 1.0) deduped.push(x);
  }
  return deduped;
}

function toColumnKey(label: string, index: number, used: Set<string>): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_CITED_COLUMN_KEY_CHARS - 6);
  const stem = base.length > 0 ? base : `col_${index + 1}`;
  if (!used.has(stem)) {
    used.add(stem);
    return stem;
  }
  let suffix = 2;
  while (used.has(`${stem}_${suffix}`)) suffix += 1;
  const candidate = `${stem}_${suffix}`.slice(0, MAX_CITED_COLUMN_KEY_CHARS);
  used.add(candidate);
  return candidate;
}

function selectHeaderLines(
  lines: readonly TextLine[],
  vectors: UnderlayVectorData,
  region: CitedPdfRegion,
  columnGapPt: number,
  medianHeight: number,
  allowedLayers: ReadonlySet<number> | null,
): TextLine[] {
  if (lines.length === 0) return [];
  let start = 0;
  // Skip a single-cell title banner sitting above a multi-column header band
  // (even when the top stacked header line itself has only one wrapped chunk).
  const firstLine = lines[0];
  if (firstLine && lines.length >= 2) {
    const c0 = lineChunks(firstLine, columnGapPt);
    const hasMultiColBelow = lines.slice(1).some((l) => lineChunks(l, columnGapPt).length >= 2);
    const firstAvgH = firstLine.items.reduce((s, t) => s + t.height, 0) / firstLine.items.length;
    const belowHeights = lines.slice(1).flatMap((l) => l.items.map((t) => t.height));
    const belowMedianH = median(belowHeights, medianHeight);
    if (
      c0.length === 1 &&
      hasMultiColBelow &&
      (firstAvgH >= belowMedianH * 1.08 || SCHEDULE_TITLE_RE.test(c0[0]?.text ?? ""))
    ) {
      start = 1;
    }
  }
  const rest = lines.slice(start);
  const topLine = rest[0];
  const secondLine = rest[1];
  if (!topLine || !secondLine) return [...rest];

  const restBounds = unionBounds(rest);
  const minSpan = Math.max(20, (restBounds.maxX - restBounds.minX) * 0.5);
  const rules = horizontalRuleYs(vectors, region, minSpan, allowedLayers);

  // If a horizontal rule sits below the header band and separates it from rows below,
  // capture every stacked header line above that rule (up to 6 text y-levels).
  const dividerBelowTop = rules.find((y) => y < topLine.y && rest.some((l) => l.y < y));
  if (dividerBelowTop !== undefined) {
    const above = rest.filter((l) => l.y > dividerBelowTop);
    if (above.length >= 1 && above.length <= 6) {
      return above;
    }
  }

  // Without horizontal rule linework, keep the top header line and include a second stacked
  // line only when it is tighter than normal row pitch (or the region holds just two stacked lines).
  const thirdLine = rest[2];
  if (!thirdLine) {
    const gap = topLine.y - secondLine.y;
    const nextChunks = lineChunks(secondLine, columnGapPt);
    const looksLikeStackedHeader = gap <= Math.max(medianHeight * 2.0, 18) && nextChunks.length >= 1;
    return looksLikeStackedHeader ? [topLine, secondLine] : [topLine];
  }

  const gap01 = topLine.y - secondLine.y;
  const gap12 = secondLine.y - thirdLine.y;
  if (gap01 <= Math.max(medianHeight * 1.65, 14) && gap12 > gap01 * 1.28) {
    return [topLine, secondLine];
  }
  return [topLine];
}

function buildHeadingsFromBand(
  headerLines: readonly TextLine[],
  vectors: UnderlayVectorData,
  source: CitedPdfSource,
  columnGapPt: number,
  medianHeight: number,
  allowedLayers: ReadonlySet<number> | null,
  truncated: boolean,
): { readonly headings: ProposedScheduleHeading[]; readonly warnings: CitedPdfProposalWarning[]; readonly bandRegion: CitedPdfRegion } {
  const allItems = headerLines.flatMap((l) => l.items);
  const bandRegion = unionBounds(allItems);
  const dividers = verticalDividerXs(vectors, bandRegion, allowedLayers);

  type RawColumn = { items: ScopedText[]; minX: number; maxX: number; gridBounded: boolean };
  const rawCols: RawColumn[] = [];

  if (dividers.length > 0) {
    const edges = [-Infinity, ...dividers, Infinity];
    const buckets = new Map<number, ScopedText[]>();
    for (const item of allItems) {
      const midX = (item.minX + item.maxX) / 2;
      let idx = edges.findIndex((edge) => edge > midX) - 1;
      if (idx < 0) idx = 0;
      const list = buckets.get(idx) ?? [];
      list.push(item);
      buckets.set(idx, list);
    }
    const keys = [...buckets.keys()].sort((a, b) => a - b);
    for (const k of keys) {
      const list = buckets.get(k);
      if (!list || list.length === 0) continue;
      const b = unionBounds(list);
      rawCols.push({ items: list, minX: b.minX, maxX: b.maxX, gridBounded: true });
    }
  } else {
    // Cluster horizontally across the header lines (merging stacked multi-line headers).
    const sorted = [...allItems].sort((a, b) => a.minX - b.minX || b.y - a.y || a.index - b.index);
    const stackedAlignTol = Math.max(columnGapPt * 0.55, medianHeight * 1.1);
    for (const item of sorted) {
      let bestCol: RawColumn | undefined;
      for (const col of rawCols) {
        const sameLine = col.items.some((other) => Math.abs(other.y - item.y) <= Math.max(1.5, medianHeight * 0.65));
        if (sameLine) {
          if (item.minX - col.maxX < columnGapPt) {
            bestCol = col;
            break;
          }
        } else {
          const overlapsX = item.minX <= col.maxX + stackedAlignTol * 0.25 && item.maxX >= col.minX - stackedAlignTol * 0.25;
          const alignedStart = Math.abs(item.minX - col.minX) <= stackedAlignTol;
          if (overlapsX || alignedStart) {
            bestCol = col;
            break;
          }
        }
      }
      if (bestCol) {
        bestCol.items.push(item);
        bestCol.minX = Math.min(bestCol.minX, item.minX);
        bestCol.maxX = Math.max(bestCol.maxX, item.maxX);
      } else {
        rawCols.push({ items: [item], minX: item.minX, maxX: item.maxX, gridBounded: false });
      }
    }
    rawCols.sort((a, b) => a.minX - b.minX || (a.items[0]?.index ?? 0) - (b.items[0]?.index ?? 0));
  }

  const warnings: CitedPdfProposalWarning[] = [];
  let colsToEmit = rawCols;
  if (rawCols.length > MAX_CITED_SCHEDULE_COLUMNS) {
    warnings.push({
      code: "column_limit_exceeded",
      message: `Detected ${rawCols.length} heading columns; capped at the static table limit of ${MAX_CITED_SCHEDULE_COLUMNS}. Narrow scheduleRegion to read one table at a time.`,
      bounds: bandRegion,
    });
    colsToEmit = rawCols.slice(0, MAX_CITED_SCHEDULE_COLUMNS);
  }

  const usedKeys = new Set<string>();
  const seenLabels = new Map<string, number>();
  const draft = colsToEmit.map((col, idx) => {
    const orderedLines = groupIntoLines(col.items, Math.max(1.5, medianHeight * 0.65));
    const orderedItems = orderedLines.flatMap((l) => l.items);
    const rawLabel = orderedLines
      .map((l) => l.items.map((t) => t.text).join(" "))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    const clamped = rawLabel.length > MAX_CITED_HEADING_CHARS;
    const label = clamped ? rawLabel.slice(0, MAX_CITED_HEADING_CHARS).trim() : rawLabel;
    const bounds = unionBounds(orderedItems);
    const itemWarnings: string[] = [];
    if (clamped) {
      itemWarnings.push(`Heading exceeded ${MAX_CITED_HEADING_CHARS} characters and was trimmed.`);
      warnings.push({
        code: "clamped_heading",
        message: `Column ${idx + 1} heading was trimmed to ${MAX_CITED_HEADING_CHARS} characters.`,
        bounds,
      });
    }
    if (label.length <= 1) {
      itemWarnings.push(`Single-character heading "${label}" should be verified.`);
      warnings.push({
        code: "short_heading",
        message: `Column ${idx + 1} heading "${label}" is only 1 character.`,
        bounds,
      });
    }
    if (orderedItems.length > 1) {
      itemWarnings.push(`Merged from ${orderedItems.length} vector text items.`);
      warnings.push({
        code: "merged_heading",
        message: `Column ${idx + 1} ("${label}") was merged from ${orderedItems.length} vector text items.`,
        bounds,
      });
    }
    const norm = label.toLowerCase();
    seenLabels.set(norm, (seenLabels.get(norm) ?? 0) + 1);
    return {
      key: toColumnKey(label, idx, usedKeys),
      label,
      norm,
      index: idx,
      bounds,
      textIndices: orderedItems.map((t) => t.index),
      layer: orderedItems[0]?.layer ?? "0",
      gridBounded: col.gridBounded,
      chunkCount: orderedItems.length,
      clamped,
      itemWarnings,
    };
  });

  const duplicateNames = new Set<string>();
  for (const [norm, count] of seenLabels) {
    if (count > 1) duplicateNames.add(norm);
  }

  const headings: ProposedScheduleHeading[] = draft.map((d) => {
    const itemWarnings = [...d.itemWarnings];
    const isDuplicate = duplicateNames.has(d.norm);
    if (isDuplicate) {
      itemWarnings.push(`Duplicate heading "${d.label}" appears more than once in this header band.`);
      warnings.push({
        code: "duplicate_heading",
        message: `Duplicate heading "${d.label}" at column ${d.index + 1}.`,
        bounds: d.bounds,
      });
    }
    let confidence: CitedProposalConfidence = "high";
    if (isDuplicate || d.clamped || truncated) {
      confidence = "low";
    } else if (d.label.length <= 1 || (d.chunkCount > 1 && !d.gridBounded)) {
      confidence = "medium";
    }
    return {
      key: d.key,
      label: d.label,
      index: d.index,
      bounds: d.bounds,
      textIndices: d.textIndices,
      layer: d.layer,
      confidence,
      warnings: itemWarnings,
      citation: itemCitation(source, d.bounds),
    };
  });

  return { headings, warnings, bandRegion };
}

function parseLegendLines(
  lines: readonly TextLine[],
  source: CitedPdfSource,
  columnGapPt: number,
  truncated: boolean,
): { readonly entries: ProposedLegendEntry[]; readonly warnings: CitedPdfProposalWarning[]; readonly region?: CitedPdfRegion } {
  const warnings: CitedPdfProposalWarning[] = [];
  if (lines.length === 0) return { entries: [], warnings };

  let start = 0;
  // Skip optional legend banner line ("LEGEND", "ABBREVIATIONS", "SYMBOL KEY").
  const bannerCandidate = lines[start];
  if (bannerCandidate) {
    const c = lineChunks(bannerCandidate, columnGapPt);
    if (c.length === 1 && LEGEND_BANNER_RE.test(c[0]?.text ?? "")) {
      start += 1;
    }
  }
  // Skip optional 2-column legend header line ("CODE" | "DESCRIPTION").
  const headerCandidate = lines[start];
  if (headerCandidate) {
    const c = lineChunks(headerCandidate, columnGapPt);
    if (
      c.length === 2 &&
      LEGEND_HEADER_LEFT_RE.test(c[0]?.text ?? "") &&
      LEGEND_HEADER_RIGHT_RE.test(c[1]?.text ?? "")
    ) {
      start += 1;
    }
  }

  const bodyLines = lines.slice(start);
  const rawEntries: {
    code: string;
    description: string;
    bounds: CitedPdfRegion;
    textIndices: readonly number[];
    layer: string;
  }[] = [];

  for (const line of bodyLines) {
    const chunks = lineChunks(line, columnGapPt);
    const firstChunk = chunks[0];
    if (!firstChunk) continue;
    const bounds: CitedPdfRegion = {
      minX: line.minX,
      minY: line.minY,
      maxX: line.maxX,
      maxY: line.maxY,
    };
    if (chunks.length === 1) {
      const text = firstChunk.text;
      const match = INLINE_LEGEND_RE.exec(text);
      if (match && match[1] && match[2]) {
        const code = match[1].trim();
        const description = match[2].trim();
        if (code.length > 0 && code.length <= MAX_CITED_LEGEND_CODE_CHARS && description.length > 0) {
          rawEntries.push({
            code,
            description,
            bounds,
            textIndices: line.items.map((t) => t.index),
            layer: line.items[0]?.layer ?? "0",
          });
          continue;
        }
      }
      if (ORPHAN_CODE_RE.test(text)) {
        warnings.push({
          code: "orphan_legend_code",
          message: `Legend line "${text}" has a code with no description; skipped rather than guessed.`,
          bounds,
        });
      } else {
        warnings.push({
          code: "unparsed_legend_line",
          message: `Could not split legend line "${text}" into a code and description.`,
          bounds,
        });
      }
      continue;
    }

    // Two or more chunks horizontally: leftmost chunk is the code, remainder is the description.
    const rawLeft = firstChunk.text.replace(/[:=—–-]+$/, "").trim();
    let restChunks = chunks.slice(1).map((c) => c.text);
    if (restChunks[0] && /^[:=—–-]+$/.test(restChunks[0])) {
      restChunks = restChunks.slice(1);
    }
    const description = restChunks.join(" ").replace(/^[:=—–-]\s*/, "").replace(/\s+/g, " ").trim();
    if (
      rawLeft.length > 0 &&
      rawLeft.length <= MAX_CITED_LEGEND_CODE_CHARS &&
      rawLeft.split(/\s+/).length <= 3 &&
      description.length > 0
    ) {
      rawEntries.push({
        code: rawLeft,
        description,
        bounds,
        textIndices: line.items.map((t) => t.index),
        layer: line.items[0]?.layer ?? "0",
      });
    } else if (rawLeft.length > 0 && description.length === 0) {
      warnings.push({
        code: "orphan_legend_code",
        message: `Legend line "${rawLeft}" has a code with no description; skipped rather than guessed.`,
        bounds,
      });
    } else {
      warnings.push({
        code: "unparsed_legend_line",
        message: `Could not split legend line "${chunks.map((c) => c.text).join(" ")}" into a code and description.`,
        bounds,
      });
    }
  }

  const codeCounts = new Map<string, number>();
  for (const e of rawEntries) {
    const k = e.code.toLowerCase();
    codeCounts.set(k, (codeCounts.get(k) ?? 0) + 1);
  }

  const entries: ProposedLegendEntry[] = rawEntries.map((e, rowIndex) => {
    const itemWarnings: string[] = [];
    const isDuplicate = (codeCounts.get(e.code.toLowerCase()) ?? 0) > 1;
    if (isDuplicate) {
      itemWarnings.push(`Duplicate legend code "${e.code}" appears more than once.`);
      warnings.push({
        code: "duplicate_legend_code",
        message: `Duplicate legend code "${e.code}" at row ${rowIndex + 1}.`,
        bounds: e.bounds,
      });
    }
    const confidence: CitedProposalConfidence = isDuplicate || truncated ? "low" : "high";
    return {
      code: e.code,
      description: e.description,
      rowIndex,
      bounds: e.bounds,
      textIndices: e.textIndices,
      layer: e.layer,
      confidence,
      warnings: itemWarnings,
      citation: itemCitation(source, e.bounds),
    };
  });

  const region = entries.length > 0 ? unionBounds(entries.map((e) => e.bounds)) : undefined;
  return { entries, warnings, ...(region ? { region } : {}) };
}

function autoDetectLegendLines(
  lines: readonly TextLine[],
  columnGapPt: number,
  medianHeight: number,
  excludeRegion?: CitedPdfRegion,
): { readonly legendLines: TextLine[]; readonly usedIndices: Set<number> } {
  const inExcluded = (line: TextLine) =>
    excludeRegion !== undefined &&
    line.items.every((t) => pointInRegion(t.x, t.y, excludeRegion));

  // Strategy 1: explicit legend banner followed by rows below it.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || inExcluded(line)) continue;
    const chunks = lineChunks(line, columnGapPt);
    if (chunks.length === 1 && LEGEND_BANNER_RE.test(chunks[0]?.text ?? "")) {
      const collected: TextLine[] = [line];
      const used = new Set<number>([i]);
      let prevY = line.y;
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j];
        if (!next || inExcluded(next)) break;
        const dy = prevY - next.y;
        const nextChunks = lineChunks(next, columnGapPt);
        // Stop if a large vertical gap leads into a 3+ column schedule block or another title banner.
        if (dy > Math.max(medianHeight * 6, 48) && (nextChunks.length >= 3 || SCHEDULE_TITLE_RE.test(nextChunks[0]?.text ?? ""))) {
          break;
        }
        if (nextChunks.length >= 3) break;
        collected.push(next);
        used.add(j);
        prevY = next.y;
      }
      if (collected.length >= 2) {
        return { legendLines: collected, usedIndices: used };
      }
    }
  }

  // Strategy 2: contiguous run of >= 2 inline-delimited legend rows outside excluded region.
  let bestRun: number[] = [];
  let curRun: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || inExcluded(line)) {
      if (curRun.length > bestRun.length) bestRun = curRun;
      curRun = [];
      continue;
    }
    const chunks = lineChunks(line, columnGapPt);
    const isInlineLegend = chunks.length === 1 && INLINE_LEGEND_RE.test(chunks[0]?.text ?? "");
    if (isInlineLegend) {
      curRun.push(i);
    } else {
      if (curRun.length > bestRun.length) bestRun = curRun;
      curRun = [];
    }
  }
  if (curRun.length > bestRun.length) bestRun = curRun;
  if (bestRun.length >= 2) {
    const runLines: TextLine[] = [];
    for (const idx of bestRun) {
      const l = lines[idx];
      if (l) runLines.push(l);
    }
    return {
      legendLines: runLines,
      usedIndices: new Set(bestRun),
    };
  }
  return { legendLines: [], usedIndices: new Set() };
}

/**
 * Propose schedule column headings and legend entries from a cited linked vector PDF page.
 * Read-only, deterministic, and fail-closed on raster/non-PDF/empty/invalid inputs.
 */
export function proposeCitedScheduleAndLegend(
  model: Pick<ModelState, "elements">,
  spec: CitedScheduleProposalSpec,
): CitedPdfHeadingsProposal {
  const found = resolveUnderlay(model, spec.underlayId);
  if (!found.ok) return unavailable("missing_underlay", found.reason);
  const underlay = found.underlay;

  if (underlay.source.format !== "pdf") {
    return unavailable(
      "not_pdf",
      `"${underlay.source.name}" is a ${underlay.source.format.toUpperCase()} underlay, not a PDF page. Link a vector PDF page to propose cited schedule headings and legend entries.`,
    );
  }

  const schedRegionErr = validateRegion(spec.scheduleRegion, "scheduleRegion");
  if (schedRegionErr) return unavailable("invalid_region", schedRegionErr);
  const legRegionErr = validateRegion(spec.legendRegion, "legendRegion");
  if (legRegionErr) return unavailable("invalid_region", legRegionErr);

  if (spec.rowTolerancePt !== undefined && (!Number.isFinite(spec.rowTolerancePt) || spec.rowTolerancePt < 0)) {
    return unavailable("invalid_options", "rowTolerancePt must be a finite nonnegative number in PDF points.");
  }
  if (spec.columnGapPt !== undefined && (!Number.isFinite(spec.columnGapPt) || spec.columnGapPt <= 0)) {
    return unavailable("invalid_options", "columnGapPt must be a finite positive number in PDF points.");
  }

  const resolved = resolveUnderlayVectors(model.elements, underlay);
  if (resolved.status === "missing") {
    return unavailable("missing_vectors", resolved.reason);
  }
  if (resolved.status === "none") {
    return unavailable(
      "no_vectors",
      `"${underlay.source.name}" is a raster PDF page with no stored vector text. Link a vector PDF page instead; raster pages are never guessed.`,
    );
  }

  const vectors = resolved.vectors;
  const layerNames = vectors.layers.map((l) => l.name);
  let allowedLayers: ReadonlySet<number> | null = null;
  if (spec.layers && spec.layers.length > 0) {
    const idx = new Set<number>();
    for (const wanted of spec.layers) {
      const key = wanted.trim().toLowerCase();
      const hits = layerNames.flatMap((n, i) => (n.trim().toLowerCase() === key ? [i] : []));
      if (hits.length === 0) {
        return unavailable(
          "invalid_layers",
          `"${underlay.source.name}" has no layer "${wanted}". Available layers: ${layerNames.map((n) => `"${n}"`).join(", ") || "none"}.`,
        );
      }
      for (const h of hits) idx.add(h);
    }
    allowedLayers = idx;
  }

  const rawTexts: readonly UnderlayVectorText[] = vectors.texts ?? [];
  const allScoped: ScopedText[] = [];
  let skippedRotated = 0;

  rawTexts.forEach((t, index) => {
    if (allowedLayers !== null && !allowedLayers.has(t.layerIndex)) return;
    const trimmed = t.text.replace(/\s+/g, " ").trim();
    if (!trimmed) return;
    if (!isHorizontalRotation(t.rotationDeg)) {
      skippedRotated += 1;
      return;
    }
    const h = Number.isFinite(t.height) && t.height > 0 ? t.height : 8;
    const estW = Math.max(h * 0.6, trimmed.length * h * CHAR_WIDTH_FACTOR);
    allScoped.push({
      index,
      text: trimmed,
      x: t.x,
      y: t.y,
      height: h,
      minX: roundPt(t.x),
      minY: roundPt(t.y),
      maxX: roundPt(t.x + estW),
      maxY: roundPt(t.y + h),
      layerIndex: t.layerIndex,
      layer: layerNames[t.layerIndex] ?? String(t.layerIndex),
    });
  });

  if (allScoped.length === 0) {
    return unavailable(
      "no_text",
      `"${underlay.source.name}" (p. ${underlay.source.page ?? 1}) has no readable horizontal vector text${spec.layers ? " on the requested layers" : ""}. Raster or outlined-glyph PDFs are never guessed.`,
    );
  }

  const page = underlay.source.page ?? 1;
  const source: CitedPdfSource = {
    underlayId: underlay.id,
    sourceName: underlay.source.name,
    sourceRef: underlay.source.ref,
    page,
    ...(underlay.source.sourceDigest !== undefined ? { sourceDigest: underlay.source.sourceDigest } : {}),
    ...(underlay.source.sourceFileDigest !== undefined ? { sourceFileDigest: underlay.source.sourceFileDigest } : {}),
    ...(resolved.digest !== undefined ? { vectorsDigest: resolved.digest } : {}),
    sourceUnit: "pdf-point",
  };

  const topWarnings: CitedPdfProposalWarning[] = [];
  const truncation = underlayTruncationOf(vectors);
  if (truncation.truncated && truncation.note) {
    topWarnings.push({ code: "truncated_vectors", message: truncation.note });
  }
  if (skippedRotated > 0) {
    topWarnings.push({
      code: "rotated_text_skipped",
      message: `Skipped ${skippedRotated} rotated text item${skippedRotated === 1 ? "" : "s"} outside horizontal alignment.`,
    });
  }

  const medianHeight = median(allScoped.map((t) => t.height), 8);
  const rowTolerancePt = spec.rowTolerancePt ?? clamp(medianHeight * 0.65, 1.5, 18);
  const columnGapPt = spec.columnGapPt ?? clamp(medianHeight * 1.2, 4, 40);

  const pageLines = groupIntoLines(allScoped, rowTolerancePt);

  // 1. Legend extraction (explicit legendRegion or auto-detect)
  let legendLines: TextLine[] = [];
  let legendUsedPageLineIndices = new Set<number>();
  let explicitLegendEmpty = false;

  const explicitLegendRegion = spec.legendRegion;
  if (explicitLegendRegion) {
    const inLeg = allScoped.filter((t) => pointInRegion(t.x, t.y, explicitLegendRegion));
    if (inLeg.length === 0) {
      explicitLegendEmpty = true;
    } else {
      legendLines = groupIntoLines(inLeg, rowTolerancePt);
    }
  } else {
    const auto = autoDetectLegendLines(pageLines, columnGapPt, medianHeight, spec.scheduleRegion);
    legendLines = auto.legendLines;
    legendUsedPageLineIndices = auto.usedIndices;
  }

  const parsedLegend = parseLegendLines(legendLines, source, columnGapPt, truncation.truncated);
  const legendRegionOut = explicitLegendRegion ?? parsedLegend.region;
  const legendDetected = parsedLegend.entries.length > 0;
  const legendWarnings: CitedPdfProposalWarning[] = [...parsedLegend.warnings];
  if (!legendDetected) {
    legendWarnings.push({
      code: "no_legend_detected",
      message: explicitLegendRegion
        ? "No legend entries were parsed inside legendRegion."
        : "No legend block was detected on this page; pass legendRegion to scope a specific area.",
      ...(explicitLegendRegion ? { bounds: explicitLegendRegion } : {}),
    });
  }

  // 2. Schedule heading extraction (explicit scheduleRegion or auto-detect)
  let headerLines: TextLine[] = [];
  let explicitScheduleEmpty = false;
  const explicitScheduleRegion = spec.scheduleRegion;
  let scheduleBoundsForRules: CitedPdfRegion = explicitScheduleRegion ?? {
    minX: vectors.bounds.minX,
    minY: vectors.bounds.minY,
    maxX: vectors.bounds.maxX,
    maxY: vectors.bounds.maxY,
  };

  if (explicitScheduleRegion) {
    const inSched = allScoped.filter((t) => pointInRegion(t.x, t.y, explicitScheduleRegion));
    if (inSched.length === 0) {
      explicitScheduleEmpty = true;
    } else {
      const schedLines = groupIntoLines(inSched, rowTolerancePt);
      headerLines = selectHeaderLines(schedLines, vectors, explicitScheduleRegion, columnGapPt, medianHeight, allowedLayers);
    }
  } else {
    const candidateLines = pageLines.filter((line, idx) => {
      if (legendUsedPageLineIndices.has(idx)) return false;
      if (explicitLegendRegion && line.items.every((t) => pointInRegion(t.x, t.y, explicitLegendRegion))) return false;
      return true;
    });
    // Find the first multi-column candidate line (>= 2 chunks that is not an inline legend line).
    const firstMultiIdx = candidateLines.findIndex((line) => {
      const chunks = lineChunks(line, columnGapPt);
      if (chunks.length >= 2) return true;
      return false;
    });
    if (firstMultiIdx >= 0) {
      const fromMulti = candidateLines.slice(firstMultiIdx);
      scheduleBoundsForRules = unionBounds(fromMulti);
      headerLines = selectHeaderLines(fromMulti, vectors, scheduleBoundsForRules, columnGapPt, medianHeight, allowedLayers);
    }
  }

  let scheduleHeadings: ProposedScheduleHeading[] = [];
  const scheduleWarnings: CitedPdfProposalWarning[] = [];
  let scheduleRegionOut: CitedPdfRegion | undefined = spec.scheduleRegion;

  if (headerLines.length > 0) {
    const built = buildHeadingsFromBand(
      headerLines,
      vectors,
      source,
      columnGapPt,
      medianHeight,
      allowedLayers,
      truncation.truncated,
    );
    // In auto-detect mode, require at least 2 headings so a single stray line is never proposed as a schedule.
    if (spec.scheduleRegion || built.headings.length >= 2) {
      scheduleHeadings = built.headings;
      scheduleWarnings.push(...built.warnings);
      scheduleRegionOut = spec.scheduleRegion ?? built.bandRegion;
    }
  }

  const scheduleDetected = scheduleHeadings.length > 0;
  if (!scheduleDetected) {
    scheduleWarnings.push({
      code: "no_schedule_detected",
      message: spec.scheduleRegion
        ? "No schedule headings were found inside scheduleRegion."
        : "No multi-column schedule header band was detected on this page; pass scheduleRegion to scope a specific area.",
      ...(spec.scheduleRegion ? { bounds: spec.scheduleRegion } : {}),
    });
  }

  if (!scheduleDetected && !legendDetected) {
    const explicitRegions = (spec.scheduleRegion ? 1 : 0) + (spec.legendRegion ? 1 : 0);
    const emptyRegions = (explicitScheduleEmpty ? 1 : 0) + (explicitLegendEmpty ? 1 : 0);
    if (explicitRegions > 0 && emptyRegions === explicitRegions) {
      return unavailable(
        "empty_region",
        `No vector text was found inside the requested PDF region on "${source.sourceName}" (p. ${source.page}). Check the region coordinates in PDF points (y up).`,
      );
    }
    return unavailable(
      "nothing_detected",
      `Could not detect a schedule header band or legend rows on "${source.sourceName}" (p. ${source.page}). Pass scheduleRegion and/or legendRegion in PDF points (y up), or check the layers filter.`,
    );
  }

  const allWarnings: CitedPdfProposalWarning[] = [
    ...topWarnings,
    ...(scheduleDetected ? scheduleWarnings : scheduleWarnings.filter((w) => w.code !== "no_schedule_detected" || spec.scheduleRegion !== undefined)),
    ...(legendDetected ? legendWarnings : legendWarnings.filter((w) => w.code !== "no_legend_detected" || spec.legendRegion !== undefined)),
  ];

  const summaryParts: string[] = [];
  if (scheduleDetected) {
    summaryParts.push(`${scheduleHeadings.length} schedule heading${scheduleHeadings.length === 1 ? "" : "s"}`);
  }
  if (legendDetected) {
    summaryParts.push(`${parsedLegend.entries.length} legend ${parsedLegend.entries.length === 1 ? "entry" : "entries"}`);
  }
  const summary = `Proposed ${summaryParts.join(" and ")} from ${source.sourceName} (p. ${source.page}).`;

  return {
    status: "proposed",
    citation: source,
    schedule: {
      detected: scheduleDetected,
      ...(scheduleRegionOut ? { region: scheduleRegionOut } : {}),
      headings: scheduleHeadings,
      warnings: scheduleWarnings,
      citationLine: formatCitedPdfLine(source, scheduleRegionOut),
    },
    legend: {
      detected: legendDetected,
      ...(legendRegionOut ? { region: legendRegionOut } : {}),
      entries: parsedLegend.entries,
      warnings: legendWarnings,
      citationLine: formatCitedPdfLine(source, legendRegionOut),
    },
    warnings: allWarnings,
    summary,
  };
}
