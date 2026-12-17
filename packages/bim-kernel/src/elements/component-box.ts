import { fineLengthText, metricStockSizeText, type UnitSystem } from "../display-units";
import type { Component, ComponentCategory, KNOWN_COMPONENT_CATEGORIES } from "../types";

/**
 * The box a component is drawn as in 3D, from its plan size and, for a piece that
 * stands on its base (furniture, casework), its own height.
 *
 * A component without a stored height is drawn as it always was: the category's
 * height from its level's floor. One with a stored height (the importer writes the
 * file's, a person types one) is the box it states: from its base offset, that tall.
 * The 3D view, the mesh export and IFC export read a stored height and base here.
 * A piece with no stored height keeps each reader's old height, as before: the 3D
 * view and IFC export use the category's height below, the mesh export 900 mm.
 */

/** Box height per known category when none is stored, mm; null is not drawn in 3D yet. */
export const COMPONENT_DEFAULT_HEIGHT_MM: Readonly<Record<(typeof KNOWN_COMPONENT_CATEGORIES)[number], number | null>> = {
  furniture: 760,
  casework: 900,
  ceiling: 20,
  floor_finish: 10,
  curtain_panel: null,
  mullion: null,
  footing: null,
};

const DEFAULTS: ReadonlyMap<string, number | null> = new Map(Object.entries(COMPONENT_DEFAULT_HEIGHT_MM));

/** The categories that stand on their base and keep their own height. */
export const STANDING_COMPONENT_CATEGORIES: ReadonlySet<string> = new Set(["furniture", "casework"]);

/** The tallest stored height a reader takes, mm: what `create_element` and `set_element_placement` accept. */
export const COMPONENT_HEIGHT_MAX_MM = 100_000;

/**
 * A typed or given height as stored, mm: rounded to 0.1 mm. Null when it rounds to
 * 0 or less, which a reader would take as no height at all; callers refuse it.
 */
export function roundedComponentHeightMm(mm: number): number | null {
  const h = Math.round(mm * 10) / 10;
  return h > 0 ? h : null;
}

/** A refused input is below storage precision. Don't round it up to a valid inch value in the message. */
export function componentHeightRefusal(name: string, mm: number, units: UnitSystem): string {
  const input = units === "metric" ? metricStockSizeText(mm) : "the entered height";
  return `${name} needs a height of at least ${fineLengthText(0.1, units)} after rounding. Here ${input} rounds to 0.`;
}

/** Whether a component of this category keeps a height of its own. */
export function keepsOwnHeight(category: ComponentCategory): boolean {
  return STANDING_COMPONENT_CATEGORIES.has(category);
}

/** A stored height a reader draws: a finite number above 0 and at most 100 m. Anything else (a newer peer's, a broken file's) is not one. */
export function storedComponentHeightMm(el: Pick<Component, "category"> & { readonly height?: unknown }): number | null {
  const h = el.height;
  return keepsOwnHeight(el.category) && typeof h === "number" && Number.isFinite(h) && h > 0 && h <= COMPONENT_HEIGHT_MAX_MM ? h : null;
}

/** The height the component is drawn at, mm: its own, else its category's; null when its category isn't drawn in 3D yet. */
export function componentHeightMm(el: Pick<Component, "category"> & { readonly height?: unknown }): number | null {
  return storedComponentHeightMm(el) ?? DEFAULTS.get(el.category) ?? null;
}

/**
 * How far above its level's floor a standing component's box starts, mm: its point
 * placement's offset when it stores a height of its own, else 0 (as it was always
 * drawn). A non-finite offset is read as 0.
 */
export function componentBaseMm(el: Pick<Component, "category" | "placement"> & { readonly height?: unknown }): number {
  if (storedComponentHeightMm(el) === null) return 0;
  const p = el.placement;
  return p?.kind === "point" && Number.isFinite(p.offsetMm) ? p.offsetMm : 0;
}
