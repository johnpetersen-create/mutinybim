// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { isPlannedDate } from "../construction/stage-dates";
import type { DrawingUnderlay, UnderlayVectorText } from "../spaces/types";
import { resolveUnderlayVectors, underlayTruncationOf } from "../spaces/underlay-vectors";
import { isLiveElement } from "../store";
import type { BimElement } from "../types";

/**
 * A programme read from a PDF Gantt chart by dates a person confirms on the page (#2357).
 *
 * The person writes a small layout: one row per band, with an id, a label, a start and an exclusive end. Each
 * endpoint is either confirmed (a region on the page and the date the person read there) or pending (the region
 * only). `reviewPdfGantt` checks that layout against the linked PDF it cites, and `suggestPdfGanttBands` reads
 * vector bar geometry on the linked PDF page to propose candidate band regions whose endpoints stay strictly
 * pending until a person confirms every calendar date on the page. Neither function reads pixels, opens a file
 * or guesses any date.
 */

/** A rectangle on one PDF page, as fractions of the page with the origin at top left. */
export interface PdfGanttPageRegion {
  readonly kind: "pdf_page";
  readonly page: number;
  readonly region: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
}

export type PdfGanttEndpoint =
  | { readonly state: "confirmed"; readonly locator: PdfGanttPageRegion; readonly date: string }
  | { readonly state: "pending"; readonly locator: PdfGanttPageRegion };

/** The linked PDF the layout cites, as the model holds it. A linked PDF underlay is one page of its file. */
export interface PdfGanttSource {
  readonly underlayId: string;
  readonly name: string;
  readonly page: number;
  /** The digest stored on the underlay at intake, or null when the link has none. */
  readonly sourceDigest: string | null;
}

/** Identify the live page the person read, using the file information stored by the host. */
export function pdfGanttSourceOf(page: BimElement | undefined): PdfGanttSource | null {
  if (!isLiveElement(page) || page.kind !== "drawing_underlay" || page.source.format !== "pdf") return null;
  return { underlayId: page.id, name: page.source.name, page: page.source.page ?? 1, sourceDigest: page.source.sourceDigest ?? null };
}

export type PdfGanttRowStatus = "confirmed" | "pending" | "invalid";

export interface PdfGanttRowReview {
  /** The row's position in the layout, from 1, so an invalid row with no usable id can still be found. */
  readonly index: number;
  readonly id: string | null;
  readonly label: string | null;
  readonly status: PdfGanttRowStatus;
  /** Both dates as the person confirmed them, only when the row is confirmed. */
  readonly start?: string;
  readonly endExclusive?: string;
  /** For a pending row: which endpoints still need a date. */
  readonly pending?: readonly ("start" | "endExclusive")[];
  /** For an invalid row: what to fix, in words. */
  readonly reason?: string;
  /** Where on the page each endpoint was read, as the layout gave it. */
  readonly startAt?: PdfGanttPageRegion;
  readonly endExclusiveAt?: PdfGanttPageRegion;
}

export interface PdfGanttReview {
  readonly source: PdfGanttSource;
  readonly confirmedCount: number;
  readonly pendingCount: number;
  readonly invalidCount: number;
  readonly rows: readonly PdfGanttRowReview[];
  readonly summary: string;
  /** Only the dates a person confirmed: no pixels read, no dates guessed, nothing written. */
  readonly scope: "person_confirmed_dates_only";
}

const MAX_ROWS = 1000;

const layoutSchema = z.looseObject({ rows: z.array(z.unknown()) });
const fraction = z.number().min(0).max(1);
const regionSchema = z.looseObject({
  kind: z.literal("pdf_page"),
  page: z.number().int().min(1),
  region: z.looseObject({ left: fraction, top: fraction, right: fraction, bottom: fraction }),
});
const endpointSchema = z.looseObject({ state: z.string(), locator: z.unknown(), date: z.unknown().optional() });
const rowSchema = z.looseObject({ id: z.unknown(), label: z.unknown(), start: z.unknown(), endExclusive: z.unknown() });

type Endpoint = { readonly ok: true; readonly value: PdfGanttEndpoint } | { readonly ok: false; readonly reason: string };

function readEndpoint(raw: unknown, name: "start" | "end", source: PdfGanttSource): Endpoint {
  const parsed = endpointSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: `Give the ${name} as { state, locator } and a date when it is confirmed.` };
  const { state, locator, date } = parsed.data;
  const at = regionSchema.safeParse(locator);
  if (!at.success) return { ok: false, reason: `The ${name} needs a page from 1 and a region of fractions from 0 to 1.` };
  const { page, region } = at.data;
  if (region.left >= region.right || region.top >= region.bottom) {
    return { ok: false, reason: `The ${name} region is empty: left must be less than right and top less than bottom.` };
  }
  if (page !== source.page) {
    return { ok: false, reason: `The ${name} is on page ${page}, but ${source.name} links page ${source.page}. Cite a region on the linked page.` };
  }
  const locatorOut: PdfGanttPageRegion = { kind: "pdf_page", page, region: { left: region.left, top: region.top, right: region.right, bottom: region.bottom } };
  if (state === "pending") {
    if (date !== undefined) return { ok: false, reason: `The ${name} is pending but has a date. Mark it confirmed, or leave the date out.` };
    return { ok: true, value: { state: "pending", locator: locatorOut } };
  }
  if (state !== "confirmed") return { ok: false, reason: `The ${name} state must be "confirmed" or "pending".` };
  if (typeof date !== "string" || !isPlannedDate(date)) {
    return { ok: false, reason: `The ${name} is confirmed but its date is not a real day written as YYYY-MM-DD.` };
  }
  return { ok: true, value: { state: "confirmed", locator: locatorOut, date } };
}

const text = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.trim() !== "" && value.length <= max && !/\p{Cc}/u.test(value) ? value.trim() : null;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Check a hand-written layout of PDF Gantt bands against the linked page it cites. Each row comes back confirmed
 * (both dates confirmed, end after start), pending (an endpoint still needs a date) or invalid (with the reason).
 * Repeated labels stay separate bands; a repeated id makes the later row invalid. Throws only when the layout is
 * not a list of rows at all.
 */
export function reviewPdfGantt(layout: unknown, source: PdfGanttSource): PdfGanttReview {
  const parsed = layoutSchema.safeParse(layout);
  if (!parsed.success) throw new Error("A PDF Gantt layout is { rows: [...] }: one row per band, each with an id, a label, a start and an exclusive end.");
  const raw = parsed.data.rows;
  if (raw.length === 0 || raw.length > MAX_ROWS) throw new Error(`Give between 1 and ${MAX_ROWS} rows.`);
  const seen = new Set<string>();
  const rows = raw.map((input, i): PdfGanttRowReview => {
    const index = i + 1;
    const row = rowSchema.safeParse(input);
    if (!row.success) return { index, id: null, label: null, status: "invalid", reason: "Each row is an object with an id, a label, a start and an exclusive end." };
    const id = typeof row.data.id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(row.data.id) ? row.data.id : null;
    const label = text(row.data.label, 240);
    const invalid = (reason: string): PdfGanttRowReview => ({ index, id, label, status: "invalid", reason });
    if (!id) return invalid("Give the row an id of letters, digits, dot, dash or underscore (up to 96), starting with a letter or digit.");
    if (seen.has(id)) return invalid(`Row id "${id}" is used by an earlier row. Give each band its own id; labels may repeat.`);
    seen.add(id);
    if (!label) return invalid("Give the row a label: the band's name as printed.");
    const start = readEndpoint(row.data.start, "start", source);
    if (!start.ok) return invalid(start.reason);
    const end = readEndpoint(row.data.endExclusive, "end", source);
    if (!end.ok) return invalid(end.reason);
    const at = { startAt: start.value.locator, endExclusiveAt: end.value.locator };
    if (start.value.state === "confirmed" && end.value.state === "confirmed") {
      if (end.value.date <= start.value.date) {
        return { ...invalid(`The end (${end.value.date}, exclusive) is not after the start (${start.value.date}). Check both dates on the page.`), ...at };
      }
      return { index, id, label, status: "confirmed", start: start.value.date, endExclusive: end.value.date, ...at };
    }
    const pending = [start.value.state === "pending" ? "start" as const : null, end.value.state === "pending" ? "endExclusive" as const : null]
      .filter((name): name is "start" | "endExclusive" => name !== null);
    return { index, id, label, status: "pending", pending, ...at };
  });
  const count = (status: PdfGanttRowStatus) => rows.filter((row) => row.status === status).length;
  const confirmedCount = count("confirmed"), pendingCount = count("pending"), invalidCount = count("invalid");
  const summary = [
    `${plural(confirmedCount, "band")} confirmed, ${plural(pendingCount, "band")} waiting for a date, ${plural(invalidCount, "row")} to fix, on page ${source.page} of ${source.name}.`,
    source.sourceDigest ? "" : "The linked PDF has no stored digest, so the layout cannot be tied to its exact file.",
  ].filter(Boolean).join(" ");
  return { source, confirmedCount, pendingCount, invalidCount, rows, summary, scope: "person_confirmed_dates_only" };
}

/** Options for read-only vector bar suggestion on a linked PDF page. */
export interface SuggestPdfGanttBandsOptions {
  /** Optional vector layer names to inspect for bar geometry (case-insensitive exact match). Omit to inspect all visible layers. */
  readonly layers?: readonly string[];
  /** Maximum candidate bands to return (1 to 1000, default 200). */
  readonly maxBands?: number;
}

/** One candidate Gantt bar detected from PDF vector linework. Both endpoints are always pending (no guessed dates). */
export interface PdfGanttSuggestedBand {
  /** 1-based position in page reading order (top to bottom, left to right). */
  readonly index: number;
  /** Unique candidate row id derived from the matched label (or `band-<n>`), valid for `reviewPdfGantt`. */
  readonly id: string;
  /** Matched left-column row label text near this bar's vertical band, or null when no label sits to its left. */
  readonly label: string | null;
  /** Full detected bar rectangle in normalized `0..1` page fractions from top-left. */
  readonly bar: PdfGanttPageRegion;
  /** Start endpoint around the bar's left edge: always `state: "pending"` with no date. */
  readonly start: { readonly state: "pending"; readonly locator: PdfGanttPageRegion };
  /** Exclusive end endpoint around the bar's right edge: always `state: "pending"` with no date. */
  readonly endExclusive: { readonly state: "pending"; readonly locator: PdfGanttPageRegion };
  /** Detected bar geometry shape: closed 4-edge rectangle or paired parallel horizontal edges. */
  readonly geometry: "rectangle" | "parallel_edges";
  /** 1-based horizontal row band index (bars sharing a row share the same `rowBand`). */
  readonly rowBand: number;
  /** Vector layer name carrying the bar geometry, when named on the page. */
  readonly layer?: string;
}

/** Read-only vector bar suggestion result. Fails closed (`status: "unavailable"`) when vector geometry is absent. */
export type PdfGanttBandSuggestion =
  | {
      readonly status: "ready";
      readonly source: PdfGanttSource;
      readonly pageBounds: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
      readonly bands: readonly PdfGanttSuggestedBand[];
      readonly truncated: boolean;
      readonly truncationNote: string | null;
      readonly summary: string;
      /** Unconfirmed vector geometry only: every endpoint is pending and no calendar date is guessed. */
      readonly scope: "unconfirmed_bar_geometry_only";
    }
  | {
      readonly status: "unavailable";
      readonly source: PdfGanttSource | null;
      readonly reason: string;
      readonly bands: readonly [];
      readonly summary: string;
      readonly scope: "unconfirmed_bar_geometry_only";
    };

const DEFAULT_MAX_SUGGESTED_BANDS = 200;
const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;
const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

interface HorizontalSeg { readonly x0: number; readonly x1: number; readonly y: number; readonly layer: number }
interface VerticalSeg { readonly x: number; readonly y0: number; readonly y1: number; readonly layer: number }
interface RawBarCandidate {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly layer: number;
  readonly geometry: "rectangle" | "parallel_edges";
}

function isHorizontalText(item: UnderlayVectorText): boolean {
  if (item.rotationDeg === undefined || !Number.isFinite(item.rotationDeg)) return true;
  const mod = ((item.rotationDeg % 180) + 180) % 180;
  return mod < 15 || mod > 165;
}

function slugifyBandId(label: string | null, index: number, used: Set<string>): string {
  const raw = label ? label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) : "";
  const base = raw && /^[a-z0-9]/.test(raw) ? raw : `band-${index}`;
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) suffix += 1;
  const unique = `${base}-${suffix}`.slice(0, 96);
  used.add(unique);
  return unique;
}

function endpointLocator(page: number, edgeX: number, barWidth: number, top: number, bottom: number, side: "start" | "end"): PdfGanttPageRegion {
  const minWidth = 0.002;
  const padX = Math.max(minWidth, Math.min(0.015, round4(barWidth / 4)));
  let left: number;
  let right: number;
  if (side === "start") {
    left = round4(clamp01(edgeX - padX));
    right = round4(clamp01(Math.max(left + minWidth, edgeX + padX)));
    if (left >= right) left = round4(clamp01(right - minWidth));
  } else {
    right = round4(clamp01(edgeX + padX));
    left = round4(clamp01(Math.min(right - minWidth, edgeX - padX)));
    if (left >= right) right = round4(clamp01(left + minWidth));
  }
  return { kind: "pdf_page", page, region: { left, top, right, bottom } };
}

function unavailableSuggestion(source: PdfGanttSource | null, reason: string): PdfGanttBandSuggestion {
  return {
    status: "unavailable",
    source,
    reason,
    bands: [],
    summary: reason,
    scope: "unconfirmed_bar_geometry_only",
  };
}

/**
 * Inspect vector linework on a linked PDF page to suggest candidate Gantt bar regions and matched left-column
 * row labels. Every suggested endpoint is explicitly `state: "pending"` with no date: a person still confirms
 * every date on the page before running `reviewPdfGantt`. Fails closed (`status: "unavailable"`) on non-PDF
 * underlays, raster or vectorless PDFs, missing vector records or missing page bounds.
 */
export function suggestPdfGanttBands(
  elements: Readonly<Record<string, BimElement>> | undefined,
  page: BimElement | undefined,
  options?: SuggestPdfGanttBandsOptions,
): PdfGanttBandSuggestion {
  const maxBands = options?.maxBands ?? DEFAULT_MAX_SUGGESTED_BANDS;
  if (!Number.isInteger(maxBands) || maxBands < 1 || maxBands > MAX_ROWS) {
    throw new Error(`maxBands must be an integer between 1 and ${MAX_ROWS}.`);
  }
  const layerFilter = options?.layers !== undefined
    ? new Set(options.layers.map((name) => name.trim().toLowerCase()).filter(Boolean))
    : null;
  if (options?.layers !== undefined && layerFilter !== null && layerFilter.size === 0) {
    throw new Error("layers must contain at least one non-empty layer name when specified.");
  }

  const source = pdfGanttSourceOf(page);
  if (!source) {
    if (isLiveElement(page) && page.kind === "drawing_underlay") {
      return unavailableSuggestion(null, `${page.source.name} is a ${page.source.format.toUpperCase()} file. Link the programme as a vector PDF.`);
    }
    return unavailableSuggestion(null, "The element is not a live linked PDF drawing.");
  }
  const underlay = page as DrawingUnderlay;
  const resolved = resolveUnderlayVectors(elements, underlay);
  if (resolved.status === "missing") return unavailableSuggestion(source, resolved.reason);
  if (resolved.status === "none" || resolved.vectors.segments.length === 0) {
    return unavailableSuggestion(
      source,
      `${source.name} (page ${source.page}) has no extracted vector linework (raster or empty page). Confirm bar regions directly on the page.`,
    );
  }

  const { vectors } = resolved;
  const { bounds } = vectors;
  if (
    !bounds
    || !Number.isFinite(bounds.minX) || !Number.isFinite(bounds.minY)
    || !Number.isFinite(bounds.maxX) || !Number.isFinite(bounds.maxY)
    || bounds.maxX <= bounds.minX || bounds.maxY <= bounds.minY
  ) {
    return unavailableSuggestion(source, `${source.name} (page ${source.page}) is missing valid page bounds.`);
  }

  const pageWidth = bounds.maxX - bounds.minX;
  const pageHeight = bounds.maxY - bounds.minY;
  const tol = Math.max(1e-3, Math.min(pageWidth, pageHeight) * 0.002);
  const minWidth = pageWidth * 0.01;
  const maxWidth = pageWidth * 0.92;
  const minHeight = pageHeight * 0.004;
  const maxRectHeight = pageHeight * 0.25;
  const maxPairedHeight = pageHeight * 0.15;

  const hiddenNames = new Set((underlay.hiddenLayers ?? []).map((name) => name.trim().toLowerCase()));
  const layerVisible = (layerIdx: number): boolean => {
    const def = vectors.layers[layerIdx];
    if (!def) return true;
    if (def.visible === false) return false;
    return !hiddenNames.has(def.name.trim().toLowerCase());
  };
  const barLayerAllowed = (layerIdx: number): boolean => {
    if (!layerVisible(layerIdx)) return false;
    if (!layerFilter) return true;
    const name = vectors.layers[layerIdx]?.name.trim().toLowerCase();
    return name !== undefined && layerFilter.has(name);
  };

  const horizontalsByLayer = new Map<number, HorizontalSeg[]>();
  const verticalsByLayer = new Map<number, VerticalSeg[]>();

  for (const seg of vectors.segments) {
    const [ax, ay, bx, by, layer] = seg;
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by)) continue;
    if (!barLayerAllowed(layer)) continue;
    const sMinX = Math.min(ax, bx), sMaxX = Math.max(ax, bx);
    const sMinY = Math.min(ay, by), sMaxY = Math.max(ay, by);
    if (sMaxX < bounds.minX - tol || sMinX > bounds.maxX + tol || sMaxY < bounds.minY - tol || sMinY > bounds.maxY + tol) continue;
    if (Math.abs(by - ay) <= tol && sMaxX - sMinX > tol) {
      const list = horizontalsByLayer.get(layer) ?? [];
      list.push({ x0: sMinX, x1: sMaxX, y: (ay + by) / 2, layer });
      horizontalsByLayer.set(layer, list);
    } else if (Math.abs(bx - ax) <= tol && sMaxY - sMinY > tol) {
      const list = verticalsByLayer.get(layer) ?? [];
      list.push({ x: (ax + bx) / 2, y0: sMinY, y1: sMaxY, layer });
      verticalsByLayer.set(layer, list);
    }
  }

  const bucketSize = Math.max(tol * 2, 1e-3);
  const rawCandidates: RawBarCandidate[] = [];

  for (const [layer, horizontals] of horizontalsByLayer) {
    horizontals.sort((a, b) => a.x0 - b.x0 || a.x1 - b.x1 || a.y - b.y);
    const verticals = verticalsByLayer.get(layer) ?? [];
    const vertBuckets = new Map<number, VerticalSeg[]>();
    for (const v of verticals) {
      const key = Math.floor(v.x / bucketSize);
      const bucket = vertBuckets.get(key) ?? [];
      bucket.push(v);
      vertBuckets.set(key, bucket);
    }
    const hasVerticalCap = (x: number, y0: number, y1: number): boolean => {
      const key = Math.floor(x / bucketSize);
      for (let b = key - 1; b <= key + 1; b += 1) {
        const list = vertBuckets.get(b);
        if (!list) continue;
        for (const v of list) {
          if (Math.abs(v.x - x) <= tol && Math.abs(v.y0 - y0) <= tol && Math.abs(v.y1 - y1) <= tol) return true;
        }
      }
      return false;
    };

    const consumed = new Uint8Array(horizontals.length);

    // 1. Closed horizontal rectangles (4-edge bars) with aspect ratio > 1.
    for (let i = 0; i < horizontals.length; i += 1) {
      if (consumed[i]) continue;
      const bot = horizontals[i];
      if (!bot) continue;
      const width = bot.x1 - bot.x0;
      if (width < minWidth || width >= maxWidth) continue;
      for (let j = i + 1; j < horizontals.length; j += 1) {
        const top = horizontals[j];
        if (!top) continue;
        if (top.x0 - bot.x0 > tol) break;
        if (consumed[j] || Math.abs(top.x1 - bot.x1) > tol) continue;
        const dy = top.y - bot.y;
        if (dy < minHeight || dy > maxRectHeight) continue;
        if (width <= dy * 1.001) continue;
        const x0 = (bot.x0 + top.x0) / 2;
        const x1 = (bot.x1 + top.x1) / 2;
        if (hasVerticalCap(x0, bot.y, top.y) && hasVerticalCap(x1, bot.y, top.y)) {
          consumed[i] = 1;
          consumed[j] = 1;
          rawCandidates.push({ x0, y0: bot.y, x1, y1: top.y, layer, geometry: "rectangle" });
          break;
        }
      }
    }

    // 2. Paired parallel horizontal edges or tightly stacked horizontal strokes (without vertical caps).
    const unconsumed = horizontals.filter((seg, idx) => {
      if (consumed[idx]) return false;
      const width = seg.x1 - seg.x0;
      return width >= minWidth && width < maxWidth;
    });
    const clustered = new Uint8Array(unconsumed.length);
    for (let i = 0; i < unconsumed.length; i += 1) {
      if (clustered[i]) continue;
      const anchor = unconsumed[i];
      if (!anchor) continue;
      const group: HorizontalSeg[] = [anchor];
      clustered[i] = 1;
      for (let j = i + 1; j < unconsumed.length; j += 1) {
        const next = unconsumed[j];
        if (!next) continue;
        if (next.x0 - anchor.x0 > tol) break;
        if (!clustered[j] && Math.abs(next.x1 - anchor.x1) <= tol) {
          clustered[j] = 1;
          group.push(next);
        }
      }
      if (group.length < 2) continue;
      group.sort((a, b) => a.y - b.y);
      const ys: number[] = [];
      for (const seg of group) {
        const prevY = ys[ys.length - 1];
        if (prevY === undefined || seg.y - prevY > tol) ys.push(seg.y);
      }
      if (ys.length < 2) continue;
      const x0 = group.reduce((s, g) => s + g.x0, 0) / group.length;
      const x1 = group.reduce((s, g) => s + g.x1, 0) / group.length;
      const width = x1 - x0;
      const firstY = ys[0];
      const lastY = ys[ys.length - 1];
      if (firstY === undefined || lastY === undefined) continue;
      if (ys.length === 2) {
        const dy = lastY - firstY;
        if (dy >= minHeight && dy <= maxPairedHeight && width > dy * 1.001) {
          rawCandidates.push({ x0, y0: firstY, x1, y1: lastY, layer, geometry: "parallel_edges" });
        }
        continue;
      }
      const gaps: number[] = [];
      for (let k = 0; k < ys.length - 1; k += 1) {
        const a = ys[k], b = ys[k + 1];
        if (a !== undefined && b !== undefined) gaps.push(b - a);
      }
      const totalSpan = lastY - firstY;
      if (Math.max(...gaps) <= pageHeight * 0.02 && totalSpan >= minHeight && totalSpan <= maxPairedHeight && width > totalSpan * 1.001) {
        rawCandidates.push({ x0, y0: firstY, x1, y1: lastY, layer, geometry: "parallel_edges" });
        continue;
      }
      if (ys.length % 2 === 0) {
        let validPairs = true;
        for (let k = 0; k < ys.length; k += 2) {
          const yLow = ys[k], yHigh = ys[k + 1];
          if (yLow === undefined || yHigh === undefined) { validPairs = false; break; }
          const dy = yHigh - yLow;
          if (dy < minHeight || dy > maxPairedHeight || width <= dy * 1.001) { validPairs = false; break; }
          if (k + 2 < ys.length) {
            const nextLow = ys[k + 2], nextHigh = ys[k + 3];
            if (nextLow === undefined || nextHigh === undefined) { validPairs = false; break; }
            const between = nextLow - yHigh;
            const nextDy = nextHigh - nextLow;
            if (between <= Math.max(dy, nextDy) * 1.25) { validPairs = false; break; }
          }
        }
        if (validPairs) {
          for (let k = 0; k < ys.length; k += 2) {
            const yLow = ys[k], yHigh = ys[k + 1];
            if (yLow !== undefined && yHigh !== undefined) {
              rawCandidates.push({ x0, y0: yLow, x1, y1: yHigh, layer, geometry: "parallel_edges" });
            }
          }
        }
      }
    }
  }

  // 3. Deduplicate overlapping outlines, preferring closed rectangles over parallel-edge pairs.
  rawCandidates.sort((a, b) =>
    (a.geometry === b.geometry ? 0 : a.geometry === "rectangle" ? -1 : 1)
    || (b.y0 + b.y1) - (a.y0 + a.y1)
    || a.x0 - b.x0,
  );
  const dedupeTol = tol * 4;
  const uniqueBars: RawBarCandidate[] = [];
  for (const cand of rawCandidates) {
    const dup = uniqueBars.some((kept) =>
      Math.abs(kept.x0 - cand.x0) <= dedupeTol && Math.abs(kept.x1 - cand.x1) <= dedupeTol
      && Math.abs(kept.y0 - cand.y0) <= dedupeTol && Math.abs(kept.y1 - cand.y1) <= dedupeTol,
    );
    if (!dup) uniqueBars.push(cand);
  }

  // 4. Group into horizontal row Y bands (top to bottom on page; PDF Y descends from top to bottom).
  uniqueBars.sort((a, b) => ((b.y0 + b.y1) / 2) - ((a.y0 + a.y1) / 2) || a.x0 - b.x0);
  interface RowBandGroup {
    bars: RawBarCandidate[];
    centerY: number;
    maxHeight: number;
    minX: number;
  }
  const rowBands: RowBandGroup[] = [];
  for (const bar of uniqueBars) {
    const bCenter = (bar.y0 + bar.y1) / 2;
    const bHeight = bar.y1 - bar.y0;
    const prev = rowBands[rowBands.length - 1];
    if (prev) {
      const sameRow = Math.abs(bCenter - prev.centerY) <= Math.max(bHeight, prev.maxHeight) * 0.6;
      if (sameRow) {
        prev.bars.push(bar);
        prev.centerY = prev.bars.reduce((s, item) => s + (item.y0 + item.y1) / 2, 0) / prev.bars.length;
        prev.maxHeight = Math.max(prev.maxHeight, bHeight);
        prev.minX = Math.min(prev.minX, bar.x0);
        continue;
      }
    }
    rowBands.push({ bars: [bar], centerY: bCenter, maxHeight: bHeight, minX: bar.x0 });
  }
  for (const group of rowBands) group.bars.sort((a, b) => a.x0 - b.x0 || b.y1 - a.y1);

  // 5. Match left-column row label text to its nearest row band.
  const visibleTexts = (vectors.texts ?? []).filter((item) =>
    item.text.trim() !== ""
    && Number.isFinite(item.x) && Number.isFinite(item.y)
    && layerVisible(item.layerIndex)
    && isHorizontalText(item),
  );
  const labelByRow = new Map<number, string | null>();
  const textsByRow = new Map<number, UnderlayVectorText[]>();
  for (const item of visibleTexts) {
    const tHeight = Number.isFinite(item.height) && item.height > 0 ? item.height : 1;
    const tCenterY = item.y + tHeight * 0.5;
    let bestRow = -1;
    let bestDist = Infinity;
    for (let r = 0; r < rowBands.length; r += 1) {
      const band = rowBands[r];
      if (!band || item.x >= band.minX - tol) continue;
      const maxDist = Math.max(band.maxHeight * 0.85, tHeight * 0.9);
      const dist = Math.abs(tCenterY - band.centerY);
      if (dist <= maxDist && dist < bestDist) {
        bestDist = dist;
        bestRow = r;
      }
    }
    if (bestRow >= 0) {
      const list = textsByRow.get(bestRow) ?? [];
      list.push(item);
      textsByRow.set(bestRow, list);
    }
  }
  for (let r = 0; r < rowBands.length; r += 1) {
    const items = textsByRow.get(r);
    if (!items || items.length === 0) {
      labelByRow.set(r, null);
      continue;
    }
    items.sort((a, b) => a.x - b.x);
    const joined = items.map((t) => t.text.trim()).filter(Boolean).join(" ").replace(/\p{Cc}/gu, " ").trim().slice(0, 240);
    labelByRow.set(r, joined || null);
  }

  // 6. Emit normalized bands with strictly pending endpoints (never guesses calendar dates).
  const usedIds = new Set<string>();
  const bands: PdfGanttSuggestedBand[] = [];
  let totalNormalized = 0;

  for (let r = 0; r < rowBands.length; r += 1) {
    const group = rowBands[r];
    if (!group) continue;
    const label = labelByRow.get(r) ?? null;
    for (const raw of group.bars) {
      const left = round4(clamp01((raw.x0 - bounds.minX) / pageWidth));
      const right = round4(clamp01((raw.x1 - bounds.minX) / pageWidth));
      const top = round4(clamp01(1 - (raw.y1 - bounds.minY) / pageHeight));
      const bottom = round4(clamp01(1 - (raw.y0 - bounds.minY) / pageHeight));
      if (left >= right || top >= bottom) continue;
      totalNormalized += 1;
      if (bands.length >= maxBands) continue;
      const index = bands.length + 1;
      const id = slugifyBandId(label, index, usedIds);
      const bar: PdfGanttPageRegion = { kind: "pdf_page", page: source.page, region: { left, top, right, bottom } };
      const barWidth = right - left;
      const layerName = vectors.layers[raw.layer]?.name;
      bands.push({
        index,
        id,
        label,
        bar,
        start: { state: "pending", locator: endpointLocator(source.page, left, barWidth, top, bottom, "start") },
        endExclusive: { state: "pending", locator: endpointLocator(source.page, right, barWidth, top, bottom, "end") },
        geometry: raw.geometry,
        rowBand: r + 1,
        ...(layerName ? { layer: layerName } : {}),
      });
    }
  }

  const vecTrunc = underlayTruncationOf(vectors);
  const capped = totalNormalized > maxBands;
  const truncated = capped || vecTrunc.truncated;
  const truncationParts = [
    capped ? `Showing the first ${maxBands} of ${totalNormalized} detected bars.` : "",
    vecTrunc.note ?? "",
  ].filter(Boolean);
  const truncationNote = truncationParts.length > 0 ? truncationParts.join(" ") : null;
  const summary = [
    `${plural(bands.length, "candidate band")} suggested from vector linework on page ${source.page} of ${source.name}. Every endpoint is pending until a person confirms its date on the page.`,
    truncationNote ?? "",
    source.sourceDigest ? "" : "The linked PDF has no stored digest, so the bands cannot be tied to its exact file.",
  ].filter(Boolean).join(" ");

  return {
    status: "ready",
    source,
    pageBounds: { minX: bounds.minX, minY: bounds.minY, maxX: bounds.maxX, maxY: bounds.maxY },
    bands,
    truncated,
    truncationNote,
    summary,
    scope: "unconfirmed_bar_geometry_only",
  };
}
