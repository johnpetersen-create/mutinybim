import { elementClass } from "../categories/element";
import { activeCategoryRegistry } from "../categories/registry";
import { packParameterByKey } from "../fields/pack-parameters";
import { defineExtensionPoint } from "../packs/contract";
import { draftElements } from "../store";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { elementValueSource } from "../elements/types";
import type { BimElement } from "../types";

/**
 * Assembly rating kinds (contract 1.10.0, `kernel.rating_kind` v1).
 *
 * A wall, floor, ceiling or member can carry a rating of some kind (fire
 * resistance in hours, a smoke barrier, an acoustic class). Architecture sets
 * it on the element's type; every trade reads it the same way. A row names
 * the kind, its unit and how to read one element's value (usually from its
 * type's parameters). The kernel never names a rating kind itself.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface RatingKindRow {
  /** `<pack>.<name>`; a first-party row keeps its bare id. */
  readonly id: string;
  /** What a person calls it ("Fire resistance"). */
  readonly label: string;
  /** The words after a number of it ("hour"). Empty for a yes / no rating. */
  readonly unit: string;
  /** The values a person picks from, lowest first (0.5, 1, 2, 3). Absent: any number. */
  readonly levels?: readonly number[];
  /** The element type parameter keys the value is read from, in order (documentation and pickers). */
  readonly parameterKeys: readonly string[];
  /** One element's rating of this kind, or null when it has none (not rated). */
  read(el: BimElement, elements: Elements): number | null;
  /** How a value reads ("1-hour"). Absent: the number and the unit. */
  format?(value: number): string;
  /** Exchange label, preserving the author's wording even when it cannot be scored. */
  sourceLabel?(el: BimElement, elements: Elements): string | null;
}

export const RATING_KIND_POINT = defineExtensionPoint<RatingKindRow>({
  id: "kernel.rating_kind",
  version: 1,
  label: "Assembly rating kinds",
  idOf: (row) => row.id,
});

/** Problems with rating kind rows (pack conformance), in words. */
export function ratingKindRowProblems(rows: readonly RatingKindRow[]): string[] {
  const out: string[] = [];
  for (const row of rows) {
    if (row.label.trim().length === 0) out.push(`rating kind ${row.id} has no label`);
    if (typeof row.read !== "function") out.push(`rating kind ${row.id}: read must be a function`);
    if (row.format !== undefined && typeof row.format !== "function") out.push(`rating kind ${row.id}: format must be a function`);
    if (row.sourceLabel !== undefined && typeof row.sourceLabel !== "function") out.push(`rating kind ${row.id}: sourceLabel must be a function`);
    const levels = row.levels ?? [];
    if (levels.some((v, i) => !Number.isFinite(v) || (i > 0 && v <= (levels[i - 1] ?? v)))) out.push(`rating kind ${row.id}: levels must be finite and rising`);
  }
  return out;
}

const tableOf = (set: PackSet): ReadonlyMap<string, RatingKindRow> => new Map(set.items(RATING_KIND_POINT).map((r) => [r.id, r] as const));

export function ratingKindRow(id: string): RatingKindRow | null {
  return activePackSet().memo("kernel.rating_kind#table", tableOf).get(id) ?? null;
}

/** A rating measured in hours or minutes, as fire resistance is. */
export function isDurationRating(row: RatingKindRow): boolean {
  return /^(h|hr|hrs|hours?|min|mins|minutes?)$/i.test(row.unit.trim());
}

/** Only exclude a class when all listed parameters exclude it. Derived ratings need not list any parameters. */
export function ratingMayApply(elements: Elements, el: BimElement, row: RatingKindRow): boolean {
  if (!row.parameterKeys.length) return true;
  const categories = activeCategoryRegistry();
  const cls = elementClass(elements, el, categories);
  if (!cls) return true;
  const params = packParameterByKey();
  return row.parameterKeys.some((key) => {
    const param = params.get(key);
    return !param || param.classes.some((c) => categories.classes.isA(cls, c));
  });
}

/** One element's rating of a kind in the set in force; null when the kind isn't registered or the element isn't rated. */
export function ratingOf(elements: Elements, el: BimElement, kindId: string): number | null {
  const row = ratingKindRow(kindId);
  if (!row) return null;
  const value = row.read(el, elements);
  return value !== null && Number.isFinite(value) ? value : null;
}

/** One element's rating of a kind against its type's: what is in force, what the type says, and the element's own keys that override it. */
export interface RatingSource {
  /** In force: the element's own value, else its type's (`ratingOf`). */
  readonly value: number | null;
  /** The type's rating alone; null with no type or an unrated one. */
  readonly typeValue: number | null;
  /** The row's parameter keys the element sets itself (clearing them puts the type's rating back). */
  readonly ownKeys: readonly string[];
  /** The element sets its own rating and it is not the type's. */
  readonly differsFromType: boolean;
}

/** Null when the kind isn't registered. */
export function ratingSourceOf(elements: Elements, el: BimElement, kindId: string): RatingSource | null {
  const row = ratingKindRow(kindId);
  if (!row) return null;
  const value = ratingOf(elements, el, kindId);
  const typeId = "typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined;
  const type = typeId === undefined ? undefined : elements[typeId];
  const typeValue = type ? ratingOf(elements, type, kindId) : null;
  const ownKeys = row.parameterKeys.filter((k) => elementValueSource(elements, el, k).from === "instance");
  return { value, typeValue, ownKeys, differsFromType: ownKeys.length > 0 && value !== typeValue };
}

/** A rating as it reads ("1-hour"). */
export function formatRating(row: RatingKindRow, value: number): string {
  return row.format ? row.format(value) : `${value}${row.unit ? ` ${row.unit}` : ""}`;
}

/** One rating of an element, as `elementRatings` reads it. */
export interface ElementRatingRead {
  /** The rating kind's id (`fire_resistance`, `smoke_barrier`, `acoustic`, or an add-on's). */
  readonly kind: string;
  readonly label: string;
  /** In force now (the element's own value, else its type's); null when not rated of this kind. */
  readonly value: number | null;
  /** The value in words ("1-hour", "STC 45"); null when not rated. */
  readonly text: string | null;
  /** With a swap: the rating with the other type. */
  readonly after?: number | null;
  readonly afterText?: string | null;
  /** With a swap: rated now, and not (or zero, a yes / no rating's "no") with the other type. */
  readonly lost?: boolean;
  /** With a swap: still rated with the other type, but lower. */
  readonly lowered?: boolean;
}

export interface ElementRatingsRead {
  readonly ratings: readonly ElementRatingRead[];
  /** With a swap: each rating it loses or lowers, in words. Empty when it keeps them all. */
  readonly losses: readonly string[];
  /**
   * The element names a type the elements given don't hold (a partial read
   * left it out). Its ratings through the type can't be read, so every value
   * is withheld (null) rather than read as "not rated".
   */
  readonly unreadType?: string;
}

/**
 * Every rating kind registered in `set`, read for one element (the element,
 * then its type). With `swap`, also each one as it would be with `swap.type`
 * as the element's type (null: no type); the element's own values stay, as a
 * retype keeps them. A type the element names but `elements` lacks is
 * reported in `unreadType`, never read as unrated.
 */
export function elementRatings(
  elements: Elements,
  el: BimElement,
  swap?: { readonly type: BimElement | null; readonly name?: string },
  set: PackSet = activePackSet(),
): ElementRatingsRead {
  const rows = set.items(RATING_KIND_POINT);
  const typeId = "typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined;
  const unreadType = typeId !== undefined && !elements[typeId] ? typeId : undefined;
  const read = (row: RatingKindRow, els: Elements, target: BimElement): number | null => {
    const v = row.read(target, els);
    return v !== null && Number.isFinite(v) ? v : null;
  };
  const words = (row: RatingKindRow, v: number | null): string | null => (v === null ? null : formatRating(row, v));
  if (unreadType !== undefined) {
    return { ratings: rows.map((row) => ({ kind: row.id, label: row.label, value: null, text: null })), losses: [], unreadType };
  }
  if (!swap) return { ratings: rows.map((row) => { const value = read(row, elements, el); return { kind: row.id, label: row.label, value, text: words(row, value) }; }), losses: [] };
  const type = swap.type;
  // Existing types need no overlay. A starter not yet in the model must
  // only be visible to this comparison, never written into the original.
  let swapped = elements;
  if (type && elements[type.id] !== type) {
    const overlay = draftElements(elements);
    overlay[type.id] = type;
    swapped = overlay;
  }
  const retyped = { ...el, typeId: type ? type.id : undefined } as BimElement;
  const name = type ? `"${swap.name ?? ("name" in type && typeof type.name === "string" ? type.name : type.id)}"` : "no type";
  const losses: string[] = [];
  const ratings = rows.map((row) => {
    const value = read(row, elements, el);
    const after = read(row, swapped, retyped);
    const lost = value !== null && value > 0 && (after === null || after <= 0);
    const lowered = !lost && value !== null && after !== null && after < value;
    if (lost) losses.push(`${row.label}: ${words(row, value)} now, ${after === null ? "none" : words(row, after)} with ${name}.`);
    else if (lowered) losses.push(`${row.label}: ${words(row, value)} now, ${words(row, after)} with ${name}.`);
    return { kind: row.id, label: row.label, value, text: words(row, value), after, afterText: words(row, after), lost, lowered };
  });
  return { ratings, losses };
}
