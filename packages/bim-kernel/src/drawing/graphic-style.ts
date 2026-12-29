// SPDX-License-Identifier: Apache-2.0
import { resolveViewProps } from "../documents";
import { elementsOfKind, isLiveElement } from "../store";
import type { SheetGraphicStyleUse } from "./sheet";
import type { BimElement, ModelState, ViewElement } from "../types";
import {
  organizationOf,
  type GraphicStyleBinding,
  type GraphicStyleEntry,
  type GraphicStyleSetEntry,
} from "../organization/model";

/**
 * Graphic style resolution: the one place that decides which stored style, if any, a drawn element gets.
 *
 * Three rules keep it from touching drawings that do not ask for it:
 * 1. A view names a style set (`ViewProps.graphicStyleSetId`, which a view template may carry). No name, no set, no
 *    work: the answer is `null` and the caller draws exactly as before.
 * 2. A binding matches an element only by its identity, `classId` or `category`, read from the element itself.
 *    There is no way to bind by material or drawing role, because those are shared between trades.
 * 3. The set's bindings choose the style; a style never reaches an element the set does not name.
 * 4. A reference that cannot be found is reported, never replaced by some other style.
 *
 * Nothing in this file names a trade. Which class ids a set binds is data in the set.
 * Phase 1 only resolves. Nothing calls this from the painters yet, so no drawing changes.
 */

export interface ResolvedGraphicStyle {
  readonly styleId: string;
  readonly style: GraphicStyleEntry;
  /** `item`: the item named this style itself. `binding`: the view's style set chose it. */
  readonly source: "item" | "binding";
  /** Set that chose the style (`binding` only), with its version. */
  readonly setId?: string;
  readonly setVersion?: number;
  /** Index of the binding that matched (`binding` only), for explanations. */
  readonly bindingIndex?: number;
}

/**
 * What resolution concluded, kept apart so a caller can draw as before for `none` and still report `unresolved`.
 * - `none`: nothing asks for a style here (no set, no binding names this element). Draw as before.
 * - `styled`: use `ResolvedGraphicStyle`.
 * - `unresolved`: something asked for a style and it cannot be found. Draw as before, and report it; never substitute another style.
 */
export type GraphicStyleResolution =
  | { readonly status: "none" }
  | ({ readonly status: "styled" } & ResolvedGraphicStyle)
  | { readonly status: "unresolved"; readonly reason: "set_missing" | "style_missing" | "item_style_missing"; readonly setId?: string; readonly styleId: string | null };

/** How specifically a binding names this element: 2 by `classId`, 1 by `category` only, 0 not at all. */
export function bindingSpecificity(binding: GraphicStyleBinding, el: BimElement): 0 | 1 | 2 {
  const { classIds, elementCategories } = binding.match;
  const cls = (el as { readonly classId?: string }).classId;
  const cat = (el as { readonly category?: string }).category;
  if (classIds !== undefined && cls !== undefined && classIds.includes(cls)) return 2;
  if (elementCategories !== undefined && cat !== undefined && elementCategories.includes(cat)) return 1;
  return 0;
}

/** True when the binding names this element's identity. An empty match never matches. */
export function bindingMatchesElement(binding: GraphicStyleBinding, el: BimElement): boolean {
  return bindingSpecificity(binding, el) > 0;
}

/** The style set a view opts into (template precedence applied), or null when it names none that exists. */
export function graphicStyleSetOf(model: Pick<ModelState, "elements" | "connections">, view: Pick<ViewElement, "props">): { readonly id: string; readonly set: GraphicStyleSetEntry } | null {
  const id = namedSetId(view, model);
  if (id === undefined) return null;
  const set = organizationOf(model).graphicStyleSetById.get(id)?.entry;
  return set ? { id, set } : null;
}

function namedSetId(view: Pick<ViewElement, "props">, model: Pick<ModelState, "elements">): string | undefined {
  const id = resolveViewProps(model.elements, view).props.graphicStyleSetId;
  return id === undefined || id === "" ? undefined : id;
}

/**
 * Decides the style for one drawn element, in this order:
 * 1. A style the item names itself (`options.styleRef`). If that style does not exist the result is `unresolved`; the set is not consulted.
 * 2. The view's style set. Among the bindings that name the element, the most specific wins whatever the array order
 *    (`classId` over `category`); equally specific bindings are won by the earlier one. If the winner's style is
 *    missing the result is `unresolved`; a less specific binding never takes over.
 * 3. Otherwise `none`.
 * `ownerId` is the id of the element a drawn solid came from (`ElementSolid.owner`); the element is looked up here, so
 * the answer follows the element's own `classId`, not anything the solid kept.
 * Item-level field overrides are laid over the result afterwards with `layerGraphicStyle`.
 */
export function explainGraphicStyle(
  model: Pick<ModelState, "elements" | "connections">,
  view: Pick<ViewElement, "props">,
  ownerId: string,
  options: { readonly styleRef?: string } = {},
): GraphicStyleResolution {
  const org = organizationOf(model);
  if (options.styleRef !== undefined) {
    const style = org.graphicStyleById.get(options.styleRef)?.entry;
    return style ? { status: "styled", styleId: options.styleRef, style, source: "item" } : { status: "unresolved", reason: "item_style_missing", styleId: options.styleRef };
  }
  const setId = namedSetId(view, model);
  if (setId === undefined) return { status: "none" };
  const set = org.graphicStyleSetById.get(setId)?.entry;
  if (!set) return { status: "unresolved", reason: "set_missing", setId, styleId: null };
  const el = model.elements[ownerId];
  if (!el || !isLiveElement(el)) return { status: "none" };
  let best = -1;
  let bestRank = 0;
  for (let i = 0; i < set.bindings.length; i++) {
    const binding = set.bindings[i];
    const rank = binding ? bindingSpecificity(binding, el) : 0;
    if (rank > bestRank) { best = i; bestRank = rank; }
  }
  const binding = set.bindings[best];
  if (!binding) return { status: "none" };
  const style = org.graphicStyleById.get(binding.styleId)?.entry;
  if (!style) return { status: "unresolved", reason: "style_missing", setId, styleId: binding.styleId };
  return { status: "styled", styleId: binding.styleId, style, source: "binding", setId, setVersion: set.version, bindingIndex: best };
}

/** The style an element draws with in this view, or null for "no style: draw as before" (including when a reference is unresolved; use `explainGraphicStyle` or `graphicStyleProblems` to find out). */
export function resolveGraphicStyle(
  model: Pick<ModelState, "elements" | "connections">,
  view: Pick<ViewElement, "props">,
  ownerId: string,
  options: { readonly styleRef?: string } = {},
): ResolvedGraphicStyle | null {
  const r = explainGraphicStyle(model, view, ownerId, options);
  if (r.status !== "styled") return null;
  const { status: _status, ...resolved } = r;
  return resolved;
}

export interface GraphicStyleProblem {
  readonly code: "set_missing" | "style_missing" | "empty_binding";
  readonly setId: string;
  readonly bindingIndex?: number;
  readonly styleId?: string;
}

/** Dangling references in the style set a view names: the set itself, or a binding's style. Empty when the view names none. Cheap enough to run before drawing or printing. */
export function graphicStyleProblems(model: Pick<ModelState, "elements" | "connections">, view: Pick<ViewElement, "props">): readonly GraphicStyleProblem[] {
  const setId = namedSetId(view, model);
  if (setId === undefined) return [];
  const org = organizationOf(model);
  const set = org.graphicStyleSetById.get(setId)?.entry;
  if (!set) return [{ code: "set_missing", setId }];
  const out: GraphicStyleProblem[] = [];
  set.bindings.forEach((b, bindingIndex) => {
    if (!org.graphicStyleById.has(b.styleId)) out.push({ code: "style_missing", setId, bindingIndex, styleId: b.styleId });
    if ((b.match.classIds?.length ?? 0) + (b.match.elementCategories?.length ?? 0) === 0) out.push({ code: "empty_binding", setId, bindingIndex });
  });
  return out;
}

/** Where each effective field came from. */
export type GraphicStyleFieldSource = "item" | "style";

export type GraphicStyleFields = Omit<GraphicStyleEntry, "type" | "name" | "order">;

export interface LayeredGraphicStyle {
  readonly fields: GraphicStyleFields;
  readonly sources: Readonly<Partial<Record<keyof GraphicStyleFields, GraphicStyleFieldSource>>>;
}

/**
 * Lays an item's own choices over a resolved style. A field the item sets wins, including `transparent`; a field it
 * leaves undefined takes the style's; a field neither sets stays undefined (the drawing's own default applies).
 */
export function layerGraphicStyle(style: GraphicStyleEntry | null, item: GraphicStyleFields | undefined): LayeredGraphicStyle {
  const fields: Record<string, unknown> = {};
  const sources: Record<string, GraphicStyleFieldSource> = {};
  const keys: readonly (keyof GraphicStyleFields)[] = ["fill", "hatch", "hatchSpacingMm", "tone", "grey", "cutPen", "projectionPen", "linePattern"];
  for (const k of keys) {
    if (item?.[k] !== undefined) { fields[k] = item[k]; sources[k] = "item"; }
    else if (style?.[k] !== undefined) { fields[k] = style[k]; sources[k] = "style"; }
  }
  return { fields: fields as GraphicStyleFields, sources };
}

/**
 * The places a graphic style can be drawn, one string per painter that has to honor it:
 *   `view_set:<viewType>`          a view's style set, drawn by that view type's model painter
 *   `item:<viewType|sheet>:<shape>` a drawing item's own `styleRef`, drawn by the detail or sheet item painter
 * A sheet prints or issues only when every surface it uses is listed in `GRAPHIC_STYLE_DRAWN_SURFACES`. Each painter
 * that learns to read styles adds its own surface, in the change that teaches it, with its own tests. There is no
 * switch that covers them all, so one painter landing can't authorize printing what another painter ignores.
 * Read so far: the model-derived section painter, and the detail item painter for the shapes listed above.
 */
/** Detail items a style can apply to, and the style fields each kind draws. A field outside its list blocks printing. */
export const AREA_ITEM_SHAPES: readonly string[] = ["region"];
export const LINEWORK_ITEM_SHAPES: readonly string[] = ["line", "rect", "circle", "arc", "polyline", "spline"];
const AREA_ITEM_FIELDS: readonly string[] = ["fill", "hatch", "hatchSpacingMm", "grey", "cutPen", "tone", "linePattern"];
const LINEWORK_ITEM_FIELDS: readonly string[] = ["projectionPen", "tone", "linePattern"];

export const GRAPHIC_STYLE_DRAWN_SURFACES: readonly string[] = [
  "view_set:section",
  ...[...AREA_ITEM_SHAPES, ...LINEWORK_ITEM_SHAPES].map((shape) => `item:detail:${shape}`),
];

/**
 * The style fields each drawn surface honors. A style that sets any other field, in a set a drawn surface uses,
 * blocks printing: the model would say one thing and the sheet another. `order` and the name draw nothing.
 */
export const GRAPHIC_STYLE_FIELDS_DRAWN: Readonly<Record<string, readonly string[]>> = {
  "view_set:section": ["fill", "hatch", "hatchSpacingMm", "grey", "cutPen", "projectionPen"],
  ...Object.fromEntries(AREA_ITEM_SHAPES.map((shape) => [`item:detail:${shape}`, AREA_ITEM_FIELDS])),
  ...Object.fromEntries(LINEWORK_ITEM_SHAPES.map((shape) => [`item:detail:${shape}`, LINEWORK_ITEM_FIELDS])),
};

// `lineRole` draws only where a graphics profile does, which reads it from the stored style (`drawing/graphics-profile.ts`).
const NON_VISUAL_STYLE_FIELDS: ReadonlySet<string> = new Set(["type", "name", "order", "lineRole"]);

/** Fields a style sets that this surface does not draw, in the style's own order. */
export function undrawnStyleFields(style: GraphicStyleEntry, surface: string): string[] {
  if (fieldsOverride === "all") return [];
  const drawn = new Set((fieldsOverride ?? GRAPHIC_STYLE_FIELDS_DRAWN)[surface] ?? []);
  return Object.entries(style).filter(([k, v]) => v !== undefined && !NON_VISUAL_STYLE_FIELDS.has(k) && !drawn.has(k)).map(([k]) => k);
}

let surfaceOverride: ReadonlySet<string> | null = null;
let fieldsOverride: Readonly<Record<string, readonly string[]>> | "all" | null = null;

/**
 * Runs `fn` as if exactly these surfaces were drawn, each honoring `fields` (default: every field). For tests of the
 * print boundary; the override ends when `fn` (or the promise it returns) settles.
 */
export function withGraphicStyleSurfaces<T>(surfaces: readonly string[], fn: () => T, fields: Readonly<Record<string, readonly string[]>> | "all" = "all"): T {
  const before = [surfaceOverride, fieldsOverride] as const;
  const restore = () => {
    [surfaceOverride, fieldsOverride] = before;
  };
  surfaceOverride = new Set(surfaces);
  fieldsOverride = fields;
  let result: T;
  try {
    result = fn();
  } catch (error) {
    restore();
    throw error;
  }
  if (result instanceof Promise) return result.finally(restore) as T;
  restore();
  return result;
}

export function graphicStyleSurfaceDrawn(surface: string): boolean {
  return (surfaceOverride ?? new Set(GRAPHIC_STYLE_DRAWN_SURFACES)).has(surface);
}

export const viewSetSurface = (viewType: string): string => `view_set:${viewType}`;
export const itemSurface = (ownerViewType: string | "sheet", shape: string): string => `item:${ownerViewType}:${shape}`;

/** The graphic style references on a sheet: its views (template precedence applied) and the drawing items it and those views own. Null when there are none. */
export function sheetGraphicStyleUse(
  model: Pick<ModelState, "elements" | "connections">,
  sheetId: string,
  /** What the view's painter can't style even though its surface is drawn (elements it draws another way). */
  viewGaps?: (view: ViewElement) => readonly string[],
): SheetGraphicStyleUse | null {
  const owners = new Map<string, string>([[sheetId, "sheet"]]);
  let refs = 0;
  const problems: string[] = [];
  const surfaces = new Set<string>();
  const seenViews = new Set<string>();
  for (const vp of elementsOfKind(model.elements, "viewport")) {
    if (vp.sheetId !== sheetId || vp.deleted || seenViews.has(vp.viewId)) continue;
    seenViews.add(vp.viewId);
    const view = model.elements[vp.viewId];
    if (!view || view.kind !== "view" || view.deleted) continue;
    owners.set(view.id, view.viewType);
    const setId = resolveViewProps(model.elements, view).props.graphicStyleSetId;
    if (setId === undefined || setId === "") continue;
    refs++;
    surfaces.add(viewSetSurface(view.viewType));
    const org = organizationOf(model);
    const set = graphicStyleSetOf(model, view);
    for (const b of set?.set.bindings ?? []) {
      const bound = org.graphicStyleById.get(b.styleId)?.entry;
      const undrawn = bound ? undrawnStyleFields(bound, viewSetSurface(view.viewType)) : [];
      if (undrawn.length > 0 && graphicStyleSurfaceDrawn(viewSetSurface(view.viewType))) problems.push(`Style "${bound?.name}" sets ${undrawn.join(", ")}, which ${view.viewType} drawing can't draw yet.`);
    }
    for (const gap of viewGaps?.(view) ?? []) problems.push(gap);
    for (const p of graphicStyleProblems(model, view)) {
      problems.push(p.code === "set_missing" ? `View "${view.name}" names style set ${p.setId}, which does not exist.`
        : p.code === "style_missing" ? `Style set ${p.setId} binds style ${p.styleId}, which does not exist.`
        : `Style set ${p.setId} has a binding that names no class or category.`);
    }
  }
  for (const item of elementsOfKind(model.elements, "drawing_item")) {
    const ownerType = owners.get(item.ownerId);
    if (item.deleted || item.styleRef === undefined || ownerType === undefined) continue;
    refs++;
    surfaces.add(itemSurface(ownerType, item.shape));
    const itemStyle = organizationOf(model).graphicStyleById.get(item.styleRef)?.entry;
    if (!itemStyle) problems.push(`Drawing item ${item.id} names style ${item.styleRef}, which does not exist.`);
    else if (graphicStyleSurfaceDrawn(itemSurface(ownerType, item.shape))) {
      const undrawn = undrawnStyleFields(itemStyle, itemSurface(ownerType, item.shape));
      if (undrawn.length > 0) problems.push(`Style "${itemStyle.name}" sets ${undrawn.join(", ")}, which a ${item.shape} in a ${ownerType} drawing can't draw. Use a style that sets only what it draws.`);
    }
  }
  return refs === 0 && problems.length === 0 ? null : { refs, problems, surfaces: [...surfaces].sort() };
}

/** Why a scene must not be printed or issued, or null when it can. */
export function graphicStylePrintRefusal(use: SheetGraphicStyleUse | undefined): string | null {
  if (!use) return null;
  if (use.problems.length > 0) return `This sheet refers to graphic styles that can't be found, so it can't be printed or issued: ${use.problems.slice(0, 3).join(" ")}${use.problems.length > 3 ? ` (and ${use.problems.length - 3} more)` : ""}`;
  const undrawn = use.surfaces.filter((x) => !graphicStyleSurfaceDrawn(x));
  if (undrawn.length > 0) return `This sheet names graphic styles that this version stores but does not draw yet (${undrawn.join(", ")}), so the print would not match the model. Take those style references off, or print from a version that draws them.`;
  return null;
}

export class GraphicStylePrintError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GraphicStylePrintError";
  }
}

/**
 * What a model-derived section asks of each element it draws: the style its set gives that element's own identity,
 * or null. Undefined when this view isn't a section or names no set, so every other view takes the old path untouched.
 */
export function sectionStyleLookup(model: ModelState, view: ViewElement): ((ownerId: string) => ResolvedGraphicStyle | null) | undefined {
  if (view.viewType !== "section") return undefined;
  if (resolveViewProps(model.elements, view).props.graphicStyleSetId === undefined) return undefined;
  const cache = new Map<string, ResolvedGraphicStyle | null>();
  return (ownerId) => {
    if (!cache.has(ownerId)) cache.set(ownerId, resolveGraphicStyle(model, view, ownerId));
    return cache.get(ownerId) ?? null;
  };
}
