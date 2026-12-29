// SPDX-License-Identifier: Apache-2.0
import { HATCH_PATTERNS, LINE_PATTERNS, regionFillNeedsCadStandards, type HatchPattern } from "../annotation/detailing";
import { elementsOfKind } from "../store";
import type { ModelState } from "../types";
import { organizationOf, type GraphicStyleEntry, type GraphicStyleSetEntry } from "./model";

/**
 * Rules for writing graphic styles and style sets, and for finding what refers to them.
 * Styles and sets are immutable once written: a change is a new style id, or a new set version that supersedes the old.
 */

export const GRAPHIC_PEN_NAMES = ["thin", "medium", "wide", "heavy"] as const;
export const GRAPHIC_TONES = ["ink", "halftone", "screened"] as const;
export { HATCH_PATTERNS, LINE_PATTERNS };

/** A style that says nothing would be a no-op reference; refuse it. */
export function graphicStyleIsEmpty(style: GraphicStyleEntry): boolean {
  return (["fill", "hatch", "hatchSpacingMm", "tone", "grey", "cutPen", "projectionPen", "linePattern", "lineRole"] as const).every((k) => style[k] === undefined);
}

/** Cross-field problems of a style being written (the field types are checked by the command schema). */
export function graphicStyleProblem(style: GraphicStyleEntry): string | null {
  if (graphicStyleIsEmpty(style)) return "A graphic style needs at least one setting; one that says nothing would change nothing.";
  if (style.fill !== "hatch" && (style.hatch !== undefined || style.hatchSpacingMm !== undefined)) return "A hatch pattern or spacing only goes with fill \"hatch\".";
  if (style.fill === "hatch" && style.hatch === undefined) return "Fill \"hatch\" needs a hatch pattern.";
  if (style.fill !== "solid" && style.grey !== undefined) return "A grey level only goes with fill \"solid\".";
  return null;
}

/** Whether a style uses hatch patterns or tones that need peers reading `drafting:cad_standards`. */
export function graphicStyleNeedsCadStandards(style: GraphicStyleEntry): boolean {
  return regionFillNeedsCadStandards({ pattern: (style.hatch ?? "solid") as HatchPattern, ...(style.tone !== undefined ? { tone: style.tone } : {}) });
}

/** Why a binding cannot be written, or null. A binding must name element identity, and the style it points to must exist. */
export function graphicStyleBindingProblem(binding: GraphicStyleSetEntry["bindings"][number], styleExists: (id: string) => boolean): string | null {
  const classes = binding.match.classIds?.filter((c) => c.trim() !== "").length ?? 0;
  const categories = binding.match.elementCategories?.filter((c) => c.trim() !== "").length ?? 0;
  if (classes + categories === 0) return "A binding must name at least one class id or element category; one that names none would never match.";
  if (!styleExists(binding.styleId)) return `Style "${binding.styleId}" does not exist. Create it first.`;
  return null;
}

/** What still refers to a style: the live sets that bind it and the drawing items that name it. Descriptions are for the refusal message. */
export function referencesToGraphicStyle(model: Pick<ModelState, "elements" | "connections">, styleId: string): string[] {
  const out: string[] = [];
  for (const [id, set] of organizationOf(model).graphicStyleSetById) {
    if (set.entry.bindings.some((b) => b.styleId === styleId)) out.push(`style set "${set.entry.name}" (${id})`);
  }
  // Only drawing items name a style: read them from the kind index, not the whole model.
  for (const el of elementsOfKind(model.elements, "drawing_item")) {
    if (!el.deleted && el.styleRef === styleId) out.push(`drawing item ${el.id}`);
  }
  return out;
}

/** What still refers to a style set: views and templates that name it, and a newer version that supersedes it. */
export function referencesToGraphicStyleSet(model: Pick<ModelState, "elements" | "connections">, setId: string): string[] {
  const out: string[] = [];
  // Only views and view templates name a style set: read them from the kind index, in model order.
  for (const el of elementsOfKind(model.elements, "view", "view_template")) {
    if (!el.deleted && (el.props as { graphicStyleSetId?: string } | undefined)?.graphicStyleSetId === setId) {
      out.push(`${el.kind === "view" ? "view" : "view template"} "${el.name}"`);
    }
  }
  for (const [id, set] of organizationOf(model).graphicStyleSetById) {
    if (set.entry.supersedes === setId) out.push(`newer version "${set.entry.name}" v${set.entry.version} (${id})`);
  }
  return out;
}
