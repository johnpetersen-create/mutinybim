import { listDisciplines } from "../disciplines/registry";
import { resolveViewProps } from "../documents";
import { canonicalViewLevel } from "../levels";
import { activePackSet } from "../packs/scope";
import type { ModelState, Sheet, ViewElement } from "../types";

/** Discipline designators in the order a set binds them (National CAD Standard order), unknown prefixes last. */
const DISCIPLINE_ORDER = ["G", "H", "V", "B", "C", "L", "S", "A", "I", "Q", "F", "FP", "P", "D", "M", "E", "T", "R", "X", "Z", "O"];

function designator(number: string): string {
  return /^[A-Za-z]+/.exec(number)?.[0]?.toUpperCase() ?? "";
}

/** One collator, built once: a comparer per comparison was most of a 30k-row sort. Digit runs compare by value, so S-9 comes before S-10. */
const NATURAL = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Resolve aliases once per active set. A registered secondary designator binds with its first standard prefix. */
function sheetPrefixes() {
  const set = activePackSet();
  return set.memo("kernel.sheet#prefixes", () => {
    const ranks = new Map(DISCIPLINE_ORDER.map((prefix, i) => [prefix, i]));
    const owners = new Map<string, string>();
    let longest = 0;
    for (const row of listDisciplines(set)) {
      const prefixes = (row.sheetPrefixes ?? []).map((raw) => raw.trim().toUpperCase()).filter(Boolean);
      const primary = prefixes.find((prefix) => DISCIPLINE_ORDER.includes(prefix));
      const rank = primary === undefined ? undefined : ranks.get(primary);
      for (const prefix of prefixes) {
        if (owners.has(prefix)) continue;
        owners.set(prefix, row.id);
        longest = Math.max(longest, prefix.length);
        if (typeof rank === "number" && !ranks.has(prefix)) ranks.set(prefix, rank);
      }
    }
    return { ranks, owners, longest };
  });
}

/** Use the longest registered prefix for the browser heading and new sheet suggestions. */
export function suggestSheetDiscipline(number: string): string | null {
  const letters = designator(number.trim());
  const { owners, longest } = sheetPrefixes();
  for (let size = Math.min(letters.length, longest); size > 0; size--) {
    const owner = owners.get(letters.slice(0, size));
    if (owner !== undefined) return owner;
  }
  return null;
}

type SheetFields = Readonly<Record<string, string>>;
/** A stored sheet keeps its fields under `props`; a script's sheet summary has them beside its number. */
type Ordered = {
  readonly number: string;
  readonly id?: string;
  readonly sheetId?: string;
  readonly numberingScope?: string | null;
  readonly fields?: SheetFields;
  readonly props?: { readonly fields?: SheetFields; readonly numberingScope?: string };
};
type ReportSheet = Ordered & { readonly sortOrder: number | null };

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The sheet field that holds a page number, for a set bound in its own order. */
export const SHEET_PAGE_ORDER_FIELD = "page_order";

/** The page a sheet asks for, or null. Only a whole number counts, so a typing mistake falls back to the sheet number. */
export function sheetPageOrder(sheet: Pick<Ordered, "fields" | "props">): number | null {
  const text = (sheet.props?.fields ?? sheet.fields)?.[SHEET_PAGE_ORDER_FIELD];
  return typeof text === "string" && /^\s*[0-9]{1,6}\s*$/.test(text) ? Number(text) : null;
}

/**
 * The one order sheets are listed in, unless a person sorts the sheet browser another way: discipline designator in binding order
 * (G, C, S, A, ... unknown prefixes last, then alphabetically), then the number's digit runs by value (S-001, S-9, S-10,
 * S-100, S-101, S-101A, S-102), then the number as typed so `S-1` and `S-001` keep a fixed order, then the id so equal
 * numbers (an imported duplicate) never swap between renders. A sheet with no number sorts after every numbered one.
 * A sheet whose `page_order` field holds a page number comes first, by that page; a set without the field keeps the
 * order above. It never renumbers, and it ignores `props.sortOrder`, which ranks sheets in reports.
 */
export function compareSheetNumbers(a: Ordered, b: Ordered): number {
  const pa = sheetPageOrder(a);
  const pb = sheetPageOrder(b);
  if (pa !== pb) return pa === null ? 1 : pb === null ? -1 : pa - pb;
  const an = a.number.trim();
  const bn = b.number.trim();
  if ((an === "") !== (bn === "")) return an === "" ? 1 : -1;
  const da = designator(an);
  const db = designator(bn);
  if (da !== db) {
    const { ranks } = sheetPrefixes();
    return (ranks.get(da) ?? DISCIPLINE_ORDER.length) - (ranks.get(db) ?? DISCIPLINE_ORDER.length) || compareText(da, db);
  }
  const sa = (a.props?.numberingScope ?? a.numberingScope ?? "").trim();
  const sb = (b.props?.numberingScope ?? b.numberingScope ?? "").trim();
  return (
    NATURAL.compare(an, bn) ||
    compareText(an, bn) ||
    Number(sa !== "") - Number(sb !== "") ||
    NATURAL.compare(sa, sb) ||
    compareText(sa, sb) ||
    compareText(a.id ?? a.sheetId ?? "", b.id ?? b.sheetId ?? "")
  );
}

/** Reports honor an explicit rank first, even above 9999. Ties and unranked rows follow the printed set. */
export function compareSheetReportOrder(a: ReportSheet, b: ReportSheet): number {
  if (a.sortOrder === null && b.sortOrder !== null) return 1;
  if (a.sortOrder !== null && b.sortOrder === null) return -1;
  return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || compareSheetNumbers(a, b);
}

/** Sheets in page order, then natural number order (a new array). The printer, Previous / Next, every sheet picker and the sheet browser's Print order share it. */
export function sheetsByNumber<T extends Ordered>(sheets: readonly T[]): T[] {
  return [...sheets].sort(compareSheetNumbers);
}

/** Sheets in binding order: by the `page_order` field, then discipline designator, then sheet number (numerically). */
export function setOrder<T extends Pick<Sheet, "number"> & { readonly id?: string }>(sheets: readonly T[]): T[] {
  return sheetsByNumber(sheets);
}

const VIEW_TEXT = new Intl.Collator(undefined, { numeric: true });

/** Views by level, then by name (digits by value). A detail shows no level. */
export function compareViewsByLevel(model: Pick<ModelState, "elements">): (a: ViewElement, b: ViewElement) => number {
  const level = (view: ViewElement) => (view.viewType === "detail" ? "" : canonicalViewLevel(model, view.props?.level) ?? "");
  return (a, b) => VIEW_TEXT.compare(level(a), level(b)) || VIEW_TEXT.compare(a.name, b.name);
}

/** Views in the order the editor lists them: their stored order first, then by level and name. */
export function compareViews(model: Pick<ModelState, "elements">): (a: ViewElement, b: ViewElement) => number {
  const rank = (view: ViewElement) => resolveViewProps(model.elements, view).props.sortOrder ?? Number.MAX_SAFE_INTEGER;
  const byLevel = compareViewsByLevel(model);
  return (a, b) => rank(a) - rank(b) || byLevel(a, b);
}
