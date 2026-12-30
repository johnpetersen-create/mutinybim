// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { isPlannedDate } from "../construction/stage-dates";
import { isLiveElement } from "../store";
import type { BimElement } from "../types";

/**
 * A programme read from a PDF Gantt chart by dates a person confirms on the page (#2357).
 *
 * The person writes a small layout: one row per band, with an id, a label, a start and an exclusive end. Each
 * endpoint is either confirmed (a region on the page and the date the person read there) or pending (the region
 * only). This module checks that layout against the linked PDF it cites. It reads no pixels, opens no file and
 * guesses no dates: every date in the answer is one a person typed.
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
