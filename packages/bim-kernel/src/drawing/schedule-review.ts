// SPDX-License-Identifier: Apache-2.0
/**
 * Schedule review: does a printed schedule cell say what the model stores (#2149, #1762)?
 *
 * Each cell of a list schedule is read as the sheet prints it, then the value is looked up a second way: on the row's
 * element, then on its type, under the column's path or a namespaced key ending in it (`finish` is found at
 * `catalog.finish`). Keys that only end in the same word aren't the column's, so a namespaced key counts as the source
 * only when the column reads it: with that key left out, some row of the column prints something else. A cell with nothing
 * stored to hold it against, such as an area worked out from geometry, counts as unchecked and never as agreeing. Read-only.
 */
import { resolveViewElement } from "../documents";
import { scheduleV1ToV2 } from "../schedules/engine/v1";
import { scheduleSectionPlan } from "../schedules/sections";
import { scheduleV2Paper } from "../schedules/paper";
import { elementsOfKind } from "../store";
import type { BimElement, ModelState } from "../types";
import { sheetViewIds } from "./sheets-showing";

/**
 * - `not_printed`: the model stores a value, and the cell is blank or prints something else.
 * - `differs_from_type`: the element's own value differs from its type's. The schedule prints the element's; a person decides.
 * - `not_stored`: one per column. Cells print blank because nothing is stored for them, though other rows have a value.
 * - `empty_column`: every row of the column prints blank and nothing is stored.
 */
export type ScheduleReviewKind = "not_printed" | "differs_from_type" | "not_stored" | "empty_column";

export interface ScheduleReviewFinding {
  readonly kind: ScheduleReviewKind;
  readonly scheduleId: string;
  readonly scheduleName: string;
  readonly column: string;
  readonly path: string;
  readonly elementIds: readonly string[];
  /** What the cell prints; "" when blank. */
  readonly printed: string;
  /** What the model stores; "" for nothing. */
  readonly stored: string;
  readonly message: string;
}

export interface ScheduleReview {
  readonly scheduleId: string;
  readonly scheduleName: string;
  readonly rows: number;
  /** Cells with a stored value to hold them against, and how many of those say it. */
  readonly checked: number;
  readonly agree: number;
  /** Cells that print something the review can't hold against a stored value. */
  readonly unchecked: number;
  /** Cells that print blank with nothing stored. */
  readonly blank: number;
  readonly findings: readonly ScheduleReviewFinding[];
}

export interface ScheduleReviewOptions {
  /** Schedule views to review. Absent: every list schedule in the model. */
  readonly scheduleIds?: readonly string[];
  /** Only schedules placed on these sheets. */
  readonly sheetIds?: readonly string[];
}

interface Stored {
  readonly key: string;
  readonly own: unknown;
  readonly type: unknown;
}

type Verdict = "agree" | "differ" | "unknown";

const isBlank = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && v.trim() === "");
const show = (v: unknown): string => (typeof v === "number" ? String(Math.round(v * 1000) / 1000) : typeof v === "string" ? v.trim() : typeof v === "boolean" ? (v ? "yes" : "no") : "");

/** The element's own value, else its type's. */
const governing = ({ own, type }: Stored): unknown => (isBlank(own) ? type : own);
/** Stored to say there is none, so a blank cell is a fair way to print it. */
const saysNothing = (v: unknown): boolean => v === false || v === 0 || (typeof v === "string" && /^(?:-+|n\/?a|n\/?r|none|no|not rated|unrated|non-rated)$/i.test(v.trim()));

function valuesOf(el: BimElement | undefined): Readonly<Record<string, unknown>> {
  if (el?.kind === "part_type") return el.definition.typeValues ?? {};
  const values: unknown = el && Reflect.get(el, "values");
  return typeof values === "object" && values !== null ? (values as Readonly<Record<string, unknown>>) : {};
}

/** Where the model may hold `path` for this element: the column's own path, or else every namespaced key that ends in it. */
function storedAt(model: ModelState, el: BimElement, path: string): readonly Stored[] {
  const typeId: unknown = Reflect.get(el, "typeId");
  const own = valuesOf(el), type = valuesOf(typeof typeId === "string" ? model.elements[typeId] : undefined);
  if (!isBlank(own[path]) || !isBlank(type[path])) return [{ key: path, own: own[path], type: type[path] }];
  if (path.includes(".")) return [];
  const top: unknown = Reflect.get(el, path);
  if (!isBlank(top) && typeof top !== "object") return [{ key: path, own: top, type: undefined }];
  const keys = new Set([...Object.keys(own), ...Object.keys(type)].filter((k) => k.endsWith(`.${path}`) && (!isBlank(own[k]) || !isBlank(type[k]))));
  return [...keys].map((key) => ({ key, own: own[key], type: type[key] }));
}

/** The same model with one key left out of these elements' values and their types'. */
function without(model: ModelState, els: readonly BimElement[], key: string): ModelState {
  const elements: Record<string, BimElement> = { ...model.elements };
  const drop = (values: Readonly<Record<string, unknown>>) => Object.fromEntries(Object.entries(values).filter(([k]) => k !== key));
  for (const el of els) {
    const typeId: unknown = Reflect.get(el, "typeId");
    for (const one of [el, typeof typeId === "string" ? model.elements[typeId] : undefined]) {
      if (!one || !(key in valuesOf(one))) continue;
      elements[one.id] = one.kind === "part_type"
        ? { ...one, definition: { ...one.definition, typeValues: drop(valuesOf(one)) as typeof one.definition.typeValues } }
        : { ...one, values: drop(valuesOf(one)) } as BimElement;
    }
  }
  return { ...model, elements };
}

/** A printed length in mm: 6'-0", 2'-11 7/16", 3/4", 914 mm, 0.914 m. Null for anything else. */
function lengthMm(text: string): number | null {
  const t = text.trim().replace(/′/g, "'").replace(/″/g, '"');
  const metric = /^(-?\d+(?:\.\d+)?)\s*(mm|cm|m)$/.exec(t);
  if (metric) return Number(metric[1]) * (metric[2] === "mm" ? 1 : metric[2] === "cm" ? 10 : 1000);
  const m = /^(-)?(?:(\d+(?:\.\d+)?)'(?:\s*-?\s*|$))?(?:(\d+(?:\.\d+)?)(?!\/))?(?:\s*(\d+)\/(\d+))?\s*"?$/.exec(t);
  if (!m || !/['"]/.test(t)) return null;
  const inches = Number(m[2] ?? 0) * 12 + Number(m[3] ?? 0) + (m[4] ? Number(m[4]) / Number(m[5]) : 0);
  return (m[1] ? -1 : 1) * inches * 25.4;
}

/** A rating or duration in minutes: "45 min", "45-minute", "1-1/2 hr", "2-hour". Null without a unit. */
function minutes(text: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(?:[-\s](\d+)\/(\d+))?[-\s]*(min(?:ute)?s?|h(?:ou)?rs?|h)\.?$/i.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
  return /^min/i.test(m[4] ?? "") ? n : n * 60;
}

/** Whole words, lower case. A link reads as its label, and codes such as `DOUBLE_DOOR` as words. */
const words = (text: string): string[] =>
  text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase().split(/[^\p{L}\p{N}./"'%°-]+/u).map((w) => w.replace(/^[.,-]+|[.,-]+$/g, "")).filter(Boolean);

/** Does the printed cell say the stored value? "unknown" when its unit or wording can't be read back. */
function says(printed: string, stored: unknown): Verdict {
  if (typeof stored === "boolean") {
    const w = printed.trim().toLowerCase();
    return ["yes", "true"].includes(w) ? (stored ? "agree" : "differ") : ["no", "false"].includes(w) ? (stored ? "differ" : "agree") : "unknown";
  }
  if (typeof stored === "number") {
    const near = (a: number, b: number, slack: number) => Math.abs(a - b) <= Math.max(slack, Math.abs(b) * 0.002);
    const mm = lengthMm(printed);
    // Lengths are stored in mm, but a pack's own key may hold metres, feet or inches. To 1/16 in, as printed.
    if (mm !== null) return [1, 1000, 304.8, 25.4].some((unit) => near(mm, stored * unit, 1.6)) ? "agree" : "differ";
    const time = minutes(printed);
    if (time !== null) return near(time, stored * 60, 0.5) || near(time, stored, 0.5) ? "agree" : "differ";
    const plain = /^-?[\d,]*\.?\d+$/.exec(printed.trim());
    // A different bare number may be the same value in the column's unit.
    return plain && near(Number(plain[0].replace(/,/g, "")), stored, 0.5 * 10 ** -(plain[0].split(".")[1] ?? "").length) ? "agree" : "unknown";
  }
  if (typeof stored !== "string") return "unknown";
  const a = minutes(printed), b = minutes(stored);
  if (a !== null && b !== null) return a === b ? "agree" : "differ";
  const p = words(printed), s = words(stored);
  if (s.every((w) => p.includes(w))) return "agree";
  // A stored code is often printed as other words ("SINGLE_SWING_LEFT", "vav"). Free text prints as written.
  return /\s/.test(stored.trim()) ? "differ" : "unknown";
}

/** Two stored values under one key, so in one unit: "45 min" and "45-minute" are the same, 1.8 and 1.6 are not. */
function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return a === b || (typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 1e-9 * Math.abs(a));
  const m = minutes(a);
  return (m !== null && m === minutes(b)) || words(a).join(" ") === words(b).join(" ");
}

function nameOf(model: ModelState, id: string): string {
  const el = model.elements[id];
  const text = el && ["mark", "number", "name"].map((k): unknown => Reflect.get(el, k)).find((v) => typeof v === "string" && v.trim() !== "");
  return typeof text === "string" ? text : id;
}
const names = (model: ModelState, ids: readonly string[]): string => `${ids.slice(0, 3).map((id) => nameOf(model, id)).join(", ")}${ids.length > 3 ? ` and ${ids.length - 3} more` : ""}`;

/** Review one list schedule. Null for a view that doesn't print one: a form, a plan, a removed view. */
export function reviewSchedule(model: ModelState, scheduleId: string, sheets?: ReadonlySet<string>): ScheduleReview | null {
  const raw = model.elements[scheduleId];
  if (raw?.kind !== "view" || raw.deleted) return null;
  const props = resolveViewElement(model.elements, raw).props;
  const def = props?.scheduleV2 ?? (props?.schedule && scheduleV1ToV2(props.schedule));
  if (!def) return null;
  const paper = scheduleV2Paper(model, def);
  if (paper.kind !== "list") return null;
  const itemsOf = ({ table: { evaluated: { rows, rowStyles, elementIds } } }: typeof paper) => rows.flatMap((cells, i) => {
    const els = (elementIds[i] ?? []).flatMap((id) => model.elements[id] ?? []);
    return (rowStyles?.[i] ?? "item") === "item" && els.length > 0 ? [{ index: i, cells, els }] : [];
  });
  // Section ranges index the original paper rows. Repeated group headings are
  // outside those ranges, so selecting both sheets still counts each item once.
  const sections = sheets && scheduleSectionPlan(model, raw)?.sections;
  const selected = sections?.filter(({ viewport, rows }) => sheets?.has(viewport.sheetId) && rows.prints);
  if (selected?.length === 0) return null;
  const { headings } = paper.table.evaluated;
  const items = selected
    ? itemsOf(paper).filter(({ index }) => selected.some(({ rows }) => index >= rows.from && index < rows.to))
    : itemsOf(paper);
  const rowKey = (els: readonly BimElement[]) => els.map((el) => el.id).join("\n");
  /** The columns, by id, that print something else on some row once `key` is left out. One reading serves every column. */
  const readers = new Map<string, ReadonlySet<string>>();
  const readBy = (key: string): ReadonlySet<string> => {
    const known = readers.get(key);
    if (known) return known;
    const again = scheduleV2Paper(without(model, items.flatMap((r) => r.els), key), def);
    const now = new Map(again.kind === "list" ? itemsOf(again).map((r) => [rowKey(r.els), r.cells]) : []);
    const at = new Map(again.kind === "list" ? again.columnIds?.map((id, i) => [id, i]) : []);
    const columns = new Set((paper.columnIds ?? []).flatMap((id, col) => {
      const then = at.get(id);
      // A row or column that is gone says nothing about what it read.
      if (id === null || then === undefined) return [];
      return items.some((r) => { const cells = now.get(rowKey(r.els)); return cells !== undefined && (cells[then] ?? "").trim() !== (r.cells[col] ?? "").trim(); }) ? [id] : [];
    }));
    readers.set(key, columns);
    return columns;
  };
  const scheduleName = raw.name;
  const findings: ScheduleReviewFinding[] = [];
  let checked = 0, agree = 0, unchecked = 0, blank = 0;

  headings.forEach((heading, col) => {
    const column = def.columns.find((c) => c.id === paper.columnIds?.[col]);
    const path = column?.kind === "field" || column?.kind === "parameter" ? column.path : null;
    const label = heading || path || `column ${col + 1}`;
    const report = (kind: ScheduleReviewKind, ids: readonly string[], printed: string, stored: string, message: string) =>
      findings.push({ kind, scheduleId, scheduleName, column: label, path: path ?? "", elementIds: ids, printed, stored, message: `${scheduleName}, ${label}: ${message}` });
    const notStored: string[] = [];
    let filled = 0;
    const read = items.map(({ cells, els }) => ({
      els, printed: (cells[col] ?? "").trim(), found: path === null ? [] : els.map((el) => ({ id: String(el.id), stored: storedAt(model, el, path) })),
    }));
    for (const { els, printed, found } of read) {
      if (printed !== "") filled++;
      if (path !== null && printed === "" && found.every((f) => f.stored.length === 0)) {
        blank++;
        notStored.push(...found.map((f) => f.id));
        continue;
      }
      const wrong: { id: string; key: string; value: unknown }[] = [];
      let agrees = 0;
      for (const { id, stored: held } of found) {
        const stored = held.find((s) => s.key === path || (column && readBy(s.key).has(column.id)));
        if (!stored) continue;
        const { key, own, type } = stored;
        if (!isBlank(own) && !isBlank(type) && !sameValue(own, type)) {
          report("differs_from_type", [id], printed, show(own), `${nameOf(model, id)} stores ${show(own)}, but its type says ${show(type)}. Which one governs?`);
        }
        const value = governing(stored);
        const verdict = printed !== "" ? says(printed, value) : saysNothing(value) ? "unknown" : "differ";
        if (verdict === "agree") agrees++;
        // A row that stands for several elements may print their sum.
        else if (verdict === "differ" && (printed === "" || els.length === 1)) wrong.push({ id, key, value });
      }
      if (wrong.length > 0) {
        checked++;
        const [first] = wrong;
        report("not_printed", wrong.map((w) => w.id), printed, show(first?.value),
          `${names(model, wrong.map((w) => w.id))} store${wrong.length === 1 ? "s" : ""} ${first?.key} = ${show(first?.value)}, but the schedule prints ${printed === "" ? "blank" : printed}.`);
      } else if (agrees === els.length) {
        checked++;
        agree++;
      } else unchecked++;
    }
    if (notStored.length === 0) return;
    if (filled === 0 && notStored.length >= items.length) report("empty_column", [], "", "", `blank on all ${items.length} rows. Nothing stores "${path}".`);
    else report("not_stored", notStored, "", "", `blank for ${names(model, notStored)}. Nothing stores "${path}" there.`);
  });
  return { scheduleId, scheduleName, rows: items.length, checked, agree, unchecked, blank, findings };
}

/** Review the schedules named, those placed on `sheetIds`, or every list schedule in the model. */
export function reviewSchedules(model: ModelState, opts: ScheduleReviewOptions = {}): readonly ScheduleReview[] {
  const sheets = opts.sheetIds && new Set(opts.sheetIds);
  const placed = sheets && new Set(elementsOfKind(model.elements, "sheet").flatMap((s) => (sheets.has(String(s.id)) ? sheetViewIds(model, s) : [])));
  const ids = opts.scheduleIds ?? elementsOfKind(model.elements, "view").filter((v) => v.viewType === "schedule").map((v) => String(v.id));
  return [...new Set(ids)].flatMap((id) => (placed && !placed.has(id) ? [] : (reviewSchedule(model, id, sheets) ?? [])));
}
