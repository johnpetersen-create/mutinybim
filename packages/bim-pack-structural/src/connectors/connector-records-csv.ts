// SPDX-License-Identifier: Apache-2.0
import { catalogVerificationSchema, comparedOn } from "../catalog-source";
import { csvCells, csvList, csvListItems, csvPlain, csvTable } from "@permitzip/bim-kernel";
import { productProblem, connectorProductSchema } from "./connector-settings";
import type { ConnectorRecord, ConnectorRecords } from "./connector-catalog";

/**
 * Connector records from a table (CSV) the engineer has the right to use: one
 * row for each capacity, rows of one model together or apart. A column this
 * doesn't know refuses the whole file, so nothing in it is dropped unseen. A
 * record with anything wrong in it is left out whole, with the row and the
 * reason; nothing is guessed, filled in or converted.
 */

const NUMBERS = ["capacity_lb", "duration", "time_effect", "sg", "width_min_in", "width_max_in", "depth_min_in", "depth_max_in", "onto_min_in", "onto_max_in", "skew_max_deg", "slope_max_deg"] as const;
const TEXTS = ["model", "use", "basis", "direction", "fasteners", "service", "restrictions", "interaction", "page", "compared_on"] as const;
export const CONNECTOR_CSV_COLUMNS = [...TEXTS, ...NUMBERS] as const;
type Column = (typeof CONNECTOR_CSV_COLUMNS)[number];
const NEEDED: readonly Column[] = ["model", "use", "basis", "direction", "capacity_lb", "fasteners"];
/** One row states one capacity; every other column belongs to the whole record. */
const PER_ROW: readonly Column[] = ["direction", "capacity_lb", "duration", "time_effect", "sg"];

export interface RefusedRecord { readonly model: string; readonly row: number; readonly why: string }

// The plain format splits at the last " into ". If the target contains that
// delimiter, keep the whole typed list together rather than changing the fastener.
const FASTENER_PREFIX = "json-fasteners:";
function fastenerCell(rows: ConnectorRecord["fasteners"]): string | undefined {
  if (rows.some((f) => ` ${f.into}`.includes(" into "))) return FASTENER_PREFIX + JSON.stringify(rows);
  return csvList(rows.map((f) => `${f.count} x ${f.type} into ${f.into}`));
}

/** "14 x 16d common into header; 6 x 16d common into joist", or null. */
function fastenersOf(text: string): ConnectorRecord["fasteners"] | null {
  if (text.startsWith(FASTENER_PREFIX)) {
    try {
      const rows = connectorProductSchema.shape.fasteners.safeParse(JSON.parse(text.slice(FASTENER_PREFIX.length)));
      return rows.success ? rows.data : null;
    } catch {
      return null;
    }
  }
  const items = csvListItems(text);
  if (!items) return null;
  const out = items.map((t) => {
    const x = t.indexOf(" x ");
    const into = t.lastIndexOf(" into ");
    const count = Number(t.slice(0, x));
    return x > 0 && into > x + 3 && Number.isInteger(count) && count > 0 ? { count, type: t.slice(x + 3, into).trim(), into: t.slice(into + 6).trim() } : null;
  });
  return out.some((f) => f === null) ? null : out.flatMap((f) => (f ? [f] : []));
}

export function connectorRecordsFromCsv(text: string): { readonly records: Readonly<Record<string, ConnectorRecord>>; readonly refused: readonly RefusedRecord[] } | { readonly refusedFile: string } {
  const table = csvCells(text);
  if (!Array.isArray(table)) return { refusedFile: `row ${table.row} ${table.why}.` };
  const head = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const unknown = head.filter((h) => !CONNECTOR_CSV_COLUMNS.some((c) => c === h));
  if (unknown.length) return { refusedFile: `its header has ${unknown.map((u) => (u ? `"${u}"` : "a blank column")).join(", ")}, which this doesn't read. The columns are ${CONNECTOR_CSV_COLUMNS.join(", ")}: pounds and inches.` };
  if (new Set(head).size !== head.length) return { refusedFile: "its header names a column twice." };
  const missing = NEEDED.filter((c) => !head.includes(c));
  if (missing.length) return { refusedFile: `its header has no ${missing.join(", ")} column.` };

  const groups = new Map<string, { readonly row: number; readonly at: Readonly<Record<string, string>> }[]>();
  const refused: RefusedRecord[] = [];
  for (const [i, r] of table.entries()) {
    if (i === 0 || r.every((c) => !c.trim())) continue;
    const at = Object.fromEntries(head.map((h, k) => [h, csvPlain(r[k] ?? "")]));
    const model = at.model ?? "";
    if (!model) { refused.push({ model: "", row: i + 1, why: "names no model" }); continue; }
    const row = { row: i + 1, at: r.length > head.length ? { ...at, extra: "yes" } : at };
    const existing = groups.get(model);
    if (existing) existing.push(row);
    else groups.set(model, [row]);
  }
  const records: Record<string, ConnectorRecord> = {};
  for (const [model, rows] of groups) {
    const made = recordOf(rows);
    if ("why" in made) refused.push({ model, ...made }); else records[model] = made.record;
  }
  return { records, refused: refused.sort((a, b) => a.row - b.row) };
}

function recordOf(rows: readonly { readonly row: number; readonly at: Readonly<Record<string, string>> }[]): { readonly record: ConnectorRecord } | { readonly row: number; readonly why: string } {
  const first = rows[0]?.row ?? 0;
  const whole: Record<string, string> = {};
  for (const { row, at } of rows) {
    if (at.extra) return { row, why: "has more cells than the header" };
    for (const c of NUMBERS) if (at[c] && !/^\d+(\.\d+)?$/.test(at[c] ?? "")) return { row, why: `${c} is "${at[c]}", not a plain number` };
    if (!at.capacity_lb || !at.direction) return { row, why: "states no direction or no capacity_lb" };
    // A later row may leave the record's own columns blank, never say something else.
    for (const c of CONNECTOR_CSV_COLUMNS) {
      const v = at[c];
      if (PER_ROW.includes(c) || !v) continue;
      if (whole[c] !== undefined && whole[c] !== v) return { row, why: `${c} is "${v}" here and "${whole[c]}" in an earlier row` };
      whole[c] = v;
    }
  }
  const n = (at: Readonly<Record<string, string>>, c: Column) => (at[c] ? Number(at[c]) : undefined);
  const range = (what: "width" | "depth" | "onto"): [number, number] | null | undefined => {
    const lo = n(whole, `${what}_min_in`);
    const hi = n(whole, `${what}_max_in`);
    return lo === undefined && hi === undefined ? undefined : lo === undefined || hi === undefined || lo > hi ? null : [lo, hi];
  };
  const fits = { width: range("width"), depth: range("depth"), onto: range("onto") };
  for (const [k, v] of Object.entries(fits)) if (v === null) return { row: first, why: `${k} needs both ${k}_min_in and ${k}_max_in, the lesser first` };
  const fasteners = fastenersOf(whole.fasteners ?? "");
  if (!fasteners?.length) return { row: first, why: `fasteners is "${whole.fasteners ?? ""}": write each as "14 x 16d common into header", with ; between them` };
  const use = csvListItems(whole.use ?? "");
  const service = csvListItems(whole.service ?? "");
  const restrictions = csvListItems(whole.restrictions ?? "");
  if (!use || !service || !restrictions) return { row: first, why: "malformed list in use, service or restrictions" };
  const skewDeg = n(whole, "skew_max_deg");
  const slopeDeg = n(whole, "slope_max_deg");
  const drop = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const limits = drop({ skewDeg, slopeDeg, service: whole.service ? service : undefined });
  const sizes = drop(fits);
  const parsed = connectorProductSchema.omit({ origin: true, maker: true, model: true, source: true, revision: true, from: true }).safeParse(drop({
    use, basis: (whole.basis ?? "").toLowerCase(), fasteners,
    capacities: rows.map(({ at }) => drop({ direction: (at.direction ?? "").toLowerCase(), lb: Number(at.capacity_lb), duration: n(at, "duration"), timeEffect: n(at, "time_effect"), sg: n(at, "sg") })),
    fits: Object.keys(sizes).length ? sizes : undefined, limits: Object.keys(limits).length ? limits : undefined,
    interaction: whole.interaction ? { rule: "linear", source: whole.interaction } : undefined, restrictions: whole.restrictions ? restrictions : undefined, page: whole.page,
  }));
  if (!parsed.success) return { row: first, why: parsed.error.issues.slice(0, 2).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") };
  const why = productProblem(parsed.data);
  if (why) return { row: first, why };
  const verified = catalogVerificationSchema.safeParse(whole.compared_on ? { status: "compared_with_document", on: whole.compared_on } : { status: "not_compared" });
  return verified.success ? { record: { ...parsed.data, verification: verified.data } } : { row: first, why: `compared_on ${verified.error.issues[0]?.message ?? "can't be read"}` };
}

/** Records as the table connectorRecordsFromCsv reads, a row for each capacity. leftOut names what a record holds that has no column. */
export function connectorRecordsToCsv(records: ConnectorRecords): { readonly csv: string; readonly leftOut: readonly { readonly model: string; readonly what: string }[] } {
  const leftOut: { model: string; what: string }[] = [];
  const num = (v: number | undefined) => (v === undefined ? undefined : String(v));
  const rows = Object.entries(records).sort(([a], [b]) => a.localeCompare(b)).flatMap(([model, r]) => {
    if (r.drawn) leftOut.push({ model, what: "drawn size" });
    if (r.capacities.some((c) => c.source)) leftOut.push({ model, what: "a capacity's own source" });
    if (r.verification?.status === "compared_with_document" && r.verification.note) leftOut.push({ model, what: "the note on its comparison" });
    const whole = {
      model, use: csvList(r.use), basis: r.basis, fasteners: fastenerCell(r.fasteners), service: csvList(r.limits?.service),
      restrictions: csvList(r.restrictions), interaction: r.interaction?.source, page: r.page, compared_on: comparedOn(r.verification) ?? undefined,
      ...Object.fromEntries((["width", "depth", "onto"] as const).flatMap((k) => [[`${k}_min_in`, num(r.fits?.[k]?.[0])], [`${k}_max_in`, num(r.fits?.[k]?.[1])]])),
      skew_max_deg: num(r.limits?.skewDeg), slope_max_deg: num(r.limits?.slopeDeg),
    };
    return r.capacities.map((c) => ({ ...whole, direction: c.direction, capacity_lb: num(c.lb), duration: num(c.duration), time_effect: num(c.timeEffect), sg: num(c.sg) }));
  });
  return { csv: csvTable(CONNECTOR_CSV_COLUMNS, rows), leftOut };
}
