/**
 * One rating classifier for doors and walls, on the "fire_resistance" rating kind (the Architecture
 * add-on registers it). Five states: the kind is missing, rated, unrated, text that doesn't read as a
 * time, and a value that reads but is beyond the kind's top level ("90" read as 90 hours).
 *
 * Unrated keeps recognized annotations such as NR and 0 separate from a blank or absent value.
 * The check still treats both as unrated; a handover report can show the difference without inferring a rating.
 */
import { elementTypeValue, elementValueSource, type BimElement } from "@permitzip/bim-kernel";
import { ratingKindRow, ratingOf, type RatingKindRow } from "@permitzip/bim-kernel/rated-routes";
import { readDurationText } from "@permitzip/bim-units";
import { FIRE_RESISTANCE_KIND } from "./ids";

export type RatingState =
  | { readonly s: "missing" }
  | { readonly s: "rated"; readonly hours: number }
  | { readonly s: "unrated"; readonly marked?: { readonly key: string; readonly raw: string } }
  | { readonly s: "unreadable"; readonly key: string; readonly raw: string }
  | { readonly s: "implausible"; readonly key: string; readonly raw: string; readonly hours: number };

type Elements = Readonly<Record<string, BimElement>>;

const UNRATED_WORDS = new Set(["", "nr", "n/a", "na", "none", "non-rated", "unrated", "-"]);
const ZERO_TIME = /^0+(?:\.0+)?\s*(?:min|minutes?|h|hr|hrs|hours?)?$/;

/** Values that mean "no rating" rather than a rating that doesn't read. */
export function isUnratedLike(v: unknown): boolean {
  if (v === undefined || v === null || v === false) return true;
  // Zero is "no rating"; a negative number is a value that doesn't read, not a sentinel (no upstream reader uses one).
  if (typeof v === "number") return v === 0;
  if (typeof v === "string") {
    const t = v.trim().toLowerCase();
    return UNRATED_WORDS.has(t) || ZERO_TIME.test(t);
  }
  return false;
}

/** A value someone wrote: not absent, and not blank text. */
function isWritten(v: unknown): boolean {
  if (v === undefined || v === null || typeof v === "boolean") return false;
  return typeof v !== "string" || v.trim() !== "";
}

/** The rating kind row in force, or null. Call inside a rule run, never at module load. */
export function fireResistanceRow(): RatingKindRow | null {
  return ratingKindRow(FIRE_RESISTANCE_KIND);
}

/**
 * The parameter that supplied `hours`: the first key whose value, read alone by the kind, gives the same hours.
 * The kind may read several keys in its own order (Architecture tries a number, then rating text), so the first
 * non-empty key isn't always the one that counted.
 */
function sourceOf(elements: Elements, el: BimElement, keys: readonly string[], hours: number): { readonly key: string; readonly raw: string } | null {
  for (const key of keys) {
    const v = elementTypeValue(elements, el, key);
    if (v === undefined || isUnratedLike(v)) continue;
    const alone = { ...el, typeId: undefined, values: { [key]: v } } as BimElement;
    const h = ratingOf(elements, alone, FIRE_RESISTANCE_KIND);
    if (h !== null && Math.abs(h - hours) <= 1e-9) return { key, raw: String(v) };
  }
  return null;
}

export function ratingState(elements: Elements, el: BimElement): RatingState {
  const row = fireResistanceRow();
  if (!row) return { s: "missing" };
  const hours = ratingOf(elements, el, FIRE_RESISTANCE_KIND);
  if (hours !== null) {
    const levels = row.levels ?? [];
    if (levels.length > 0 && hours > Math.max(...levels) + 1e-9) {
      const from = sourceOf(elements, el, row.parameterKeys, hours);
      return { s: "implausible", key: from?.key ?? row.parameterKeys[0] ?? "", raw: from?.raw ?? String(hours), hours };
    }
    return { s: "rated", hours };
  }
  // Preserve the diagnostic and its exact source even though an ambiguous bare
  // number no longer supplies a usable duration to the model or its schedules.
  const levels = row.levels ?? [];
  if (levels.length) {
    const top = Math.max(...levels);
    for (const key of row.parameterKeys) {
      const raw = elementTypeValue(elements, el, key);
      if (typeof raw !== "string") continue;
      const parsed = readDurationText(raw);
      if (parsed.s === "no_unit" && parsed.number > top + 1e-9) return { s: "implausible", key, raw, hours: parsed.number };
    }
  }
  let marked: { readonly key: string; readonly raw: string } | undefined;
  for (const key of row.parameterKeys) {
    const v = elementTypeValue(elements, el, key);
    if (!isUnratedLike(v)) return { s: "unreadable", key, raw: String(v) };
    if (marked === undefined && isWritten(v)) marked = { key, raw: String(v).trim() };
  }
  return marked ? { s: "unrated", marked } : { s: "unrated" };
}

/** Handover provenance for the parameter used by the existing rating classifier. */
export function ratingAnnotationSource(elements: Elements, el: BimElement, state: RatingState) {
  const keys = fireResistanceRow()?.parameterKeys ?? [];
  const annotation = state.s === "rated" ? sourceOf(elements, el, keys, state.hours)
    : state.s === "unrated" ? state.marked : state.s === "missing" ? null : state;
  if (!annotation?.key) return null;
  const from = elementValueSource(elements, el, annotation.key).from;
  return from ? { key: annotation.key, raw: annotation.raw, from } : null;
}
