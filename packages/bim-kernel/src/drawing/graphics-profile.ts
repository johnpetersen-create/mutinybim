// SPDX-License-Identifier: Apache-2.0
/**
 * Graphics profiles: the paper line widths a view draws with when it names one (`ViewProps.graphicsProfile`).
 * An add-on contributes a profile; the kernel holds no values and names no line role. A view without a profile
 * draws exactly as it always did: the painters only write `widthMm` when a profile is selected.
 *
 * A profile may be the default for a discipline. A new detail view of that discipline stores its id when it
 * is created (`newViewGraphicsProfile`); views that already exist are never given one. `graphicsProfile: null`
 * on the new view declines it.
 *
 * What decides a line's width on a profiled view, first match wins:
 *   1. the item's own `lineStyle.weight`, measured by the profile's `penMm`;
 *   2. the `lineRole` of the graphic style the item names, measured by `roleMm`;
 *   3. for annotation (notes, dimensions, tags, callouts, annotation components), `annotationMm`
 *      (`tickMm` for the heavier strokes of a dimension);
 *   4. otherwise the pen the painter chose, measured by `penMm`.
 * Hatch lines always take `patternMm`. Halftone changes tone only, never width.
 *
 * Only detail views draw with a profile.
 */
import { detailComponent } from "../annotation/detailing";
import type { DrawingItem, ViewProps } from "../documents";
import { resolveViewProps } from "../documents";
import { organizationOf, setPackGraphicStyleDefaults, type GraphicStyleEntry, type PackGraphicStyleDefaults } from "../organization/model";
import { elementsOfKind } from "../store";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import type { Discipline, ModelState, ViewElement } from "../types";
import type { Pen, Primitive } from "./sheet";

/** Peers that store `ViewProps.graphicsProfile` and a graphic style's `lineRole`. */
export const DRAFTING_GRAPHICS_PROFILE_FEATURE = "drafting:graphics_profile";

/** The shapes of dimension and leader ends on paper, mm. */
export interface GraphicsSymbols {
  /** A 45 degree dimension tick, end to end. */
  readonly tickLengthMm: number;
  /** A filled arrowhead: how long, and how wide at its back. */
  readonly arrowLengthMm: number;
  readonly arrowWidthMm: number;
  /** How far an extension line starts clear of its point, and runs past the dimension line. */
  readonly extensionGapMm: number;
  readonly extensionOverrunMm: number;
  /** A length under one foot prints in inches, unless the dimension names its units. */
  readonly inchesUnderOneFoot: boolean;
}

/** How the title of a placed view prints, paper mm. A project text style for view titles wins over it. */
export interface GraphicsViewTitle {
  readonly capMm: number;
  readonly scaleCapMm: number;
  readonly bold: boolean;
  readonly ruleMm: number;
  /** The circle that carries the view's number. */
  readonly circleDiameterMm: number;
}

/**
 * An elevation datum, paper mm: a level line from just off the object to a circle with opposite quarters filled, the
 * description over the line and the value under it, both ending short of the circle.
 */
export interface GraphicsElevationMark {
  readonly diameterMm: number;
  /** Cap height of the description and the value. */
  readonly textMm: number;
  /** Between the words and the circle. */
  readonly textGapMm: number;
  /** Between the line and the words over and under it. */
  readonly lineGapMm: number;
  /** How far the line starts clear of the point it marks. */
  readonly clearanceMm: number;
}

/** An earth band: groups of three strokes along the faces an earth region touches, paper mm. */
export interface GraphicsEarthBand {
  readonly groupPitchMm: number;
  readonly strokeGapMm: number;
  readonly depthMm: number;
}

/** A stipple (concrete, or sand and grout), paper mm. */
export interface GraphicsConcreteStipple {
  readonly spacingMm: number;
  readonly dotRadiusMm: number;
  /** Side of the occasional triangle, and about one mark in how many is one. Absent: dots only. */
  readonly triangleMm?: number;
  readonly triangleEvery?: number;
}

export interface GraphicsProfile {
  /** `<add-on>.<name>`, carrying its major version: a change that moves existing drawings is a new id. */
  readonly id: string;
  readonly label: string;
  /** View disciplines whose new detail views take this profile unless they say otherwise. */
  readonly defaultForDisciplines?: readonly Discipline[];
  /** What each pen measures for authored linework, paper mm. */
  readonly penMm: Readonly<Record<Pen, number>>;
  /** What each named line role measures; a graphic style picks one with `lineRole`. */
  readonly roleMm: Readonly<Record<string, number>>;
  readonly annotationMm: number;
  /** Dimension ticks: the annotation strokes a painter draws heavier than thin. */
  readonly tickMm: number;
  readonly patternMm: number;
  /** Absent: dimension and leader ends draw as they do without a profile. */
  readonly symbols?: GraphicsSymbols;
  /** Absent: view titles draw as they do without a profile, and the scale keeps its "SCALE:" wording. */
  readonly viewTitle?: GraphicsViewTitle;
  /** Absent: spot elevations and elevation markers draw as they do without a profile. */
  readonly elevationMark?: GraphicsElevationMark;
  /** How the `earth` and `concrete` region fills draw. Absent: as their all-over hatches. */
  readonly materials?: { readonly earth?: GraphicsEarthBand; readonly concrete?: GraphicsConcreteStipple; readonly sand?: GraphicsConcreteStipple };
}

export const GRAPHICS_PROFILE_POINT = defineExtensionPoint<GraphicsProfile>({
  id: "kernel.graphics_profile",
  version: 1,
  label: "Graphics profiles",
  idOf: (row) => row.id,
});

/** Problems with contributed profiles (pack conformance), in words. */
export function graphicsProfileRowProblems(rows: readonly GraphicsProfile[]): string[] {
  const out: string[] = [];
  const width = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 3;
  for (const row of rows) {
    if (row.label.trim().length === 0) out.push(`graphics profile ${row.id} has no label`);
    for (const pen of ["thin", "medium", "wide", "heavy"] as const) if (!width(row.penMm[pen])) out.push(`graphics profile ${row.id}: penMm.${pen} must be a width in mm`);
    for (const [role, mm] of Object.entries(row.roleMm)) if (!width(mm)) out.push(`graphics profile ${row.id}: roleMm.${role} must be a width in mm`);
    for (const key of ["annotationMm", "tickMm", "patternMm"] as const) if (!width(row[key])) out.push(`graphics profile ${row.id}: ${key} must be a width in mm`);
    const size = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 30;
    if (row.symbols !== undefined) {
      for (const key of ["tickLengthMm", "arrowLengthMm", "arrowWidthMm", "extensionGapMm", "extensionOverrunMm"] as const) {
        if (!size(row.symbols?.[key])) out.push(`graphics profile ${row.id}: symbols.${key} must be a size in mm`);
      }
      if (typeof row.symbols?.inchesUnderOneFoot !== "boolean") out.push(`graphics profile ${row.id}: symbols.inchesUnderOneFoot must be true or false`);
    }
    if (row.viewTitle !== undefined) {
      for (const key of ["capMm", "scaleCapMm", "circleDiameterMm"] as const) {
        if (!size(row.viewTitle?.[key])) out.push(`graphics profile ${row.id}: viewTitle.${key} must be a size in mm`);
      }
      if (!width(row.viewTitle?.ruleMm)) out.push(`graphics profile ${row.id}: viewTitle.ruleMm must be a width in mm`);
      if (typeof row.viewTitle?.bold !== "boolean") out.push(`graphics profile ${row.id}: viewTitle.bold must be true or false`);
    }
    if (row.elevationMark !== undefined) {
      for (const key of ["diameterMm", "textMm", "textGapMm", "lineGapMm", "clearanceMm"] as const) {
        if (!size(row.elevationMark?.[key])) out.push(`graphics profile ${row.id}: elevationMark.${key} must be a size in mm`);
      }
    }
    for (const [name, band] of [["earth", row.materials?.earth]] as const) {
      if (band === undefined) continue;
      for (const key of ["groupPitchMm", "strokeGapMm", "depthMm"] as const) {
        if (!size(band?.[key])) out.push(`graphics profile ${row.id}: materials.${name}.${key} must be a size in mm`);
      }
    }
    for (const [name, stipple] of [["concrete", row.materials?.concrete], ["sand", row.materials?.sand]] as const) {
      if (stipple === undefined) continue;
      for (const key of ["spacingMm", "dotRadiusMm"] as const) {
        if (!size(stipple?.[key])) out.push(`graphics profile ${row.id}: materials.${name}.${key} must be a size in mm`);
      }
      if (stipple.triangleMm !== undefined && !size(stipple.triangleMm)) out.push(`graphics profile ${row.id}: materials.${name}.triangleMm must be a size in mm`);
      if (stipple.triangleEvery !== undefined && (!Number.isInteger(stipple.triangleEvery) || stipple.triangleEvery < 1)) out.push(`graphics profile ${row.id}: materials.${name}.triangleEvery must be a positive integer`);
    }
  }
  return out;
}

/** A ready-made graphic style an add-on builds in, so nobody has to create one to say what an item is. */
export interface GraphicStylePresetRow {
  /** `<add-on>.<name>`, the style id drawing items name. */
  readonly id: string;
  readonly name: string;
  /** The line role it names. A preset says nothing else, so it changes nothing on a view without a profile. */
  readonly lineRole: string;
}

export const GRAPHIC_STYLE_PRESET_POINT = defineExtensionPoint<GraphicStylePresetRow>({
  id: "kernel.graphic_style_preset",
  version: 1,
  label: "Built-in graphic styles",
  idOf: (row) => row.id,
});

export function graphicStylePresetRowProblems(rows: readonly GraphicStylePresetRow[]): string[] {
  return rows.flatMap((row) => [
    ...(row.name.trim().length === 0 ? [`built-in graphic style ${row.id} has no name`] : []),
    ...(row.lineRole.trim().length === 0 ? [`built-in graphic style ${row.id} names no line role`] : []),
  ]);
}

export function graphicStylePresets(): readonly GraphicStylePresetRow[] {
  return activePackSet().items(GRAPHIC_STYLE_PRESET_POINT);
}

export const isBuiltInGraphicStyle = (styleId: string): boolean => graphicStylePresets().some((p) => p.id === styleId);

setPackGraphicStyleDefaults((): PackGraphicStyleDefaults => {
  const set = activePackSet();
  return set.memo("kernel.graphic_style_preset#defaults", () => ({
    key: set,
    styles: set.items(GRAPHIC_STYLE_PRESET_POINT).map((row, i): { id: string; entry: GraphicStyleEntry } => ({
      id: row.id,
      entry: { type: "graphic_style", name: row.name, lineRole: row.lineRole, order: i },
    })),
  }));
});

export function graphicsProfiles(): readonly GraphicsProfile[] {
  return activePackSet().items(GRAPHICS_PROFILE_POINT);
}

export const graphicsProfileById = (id: string): GraphicsProfile | null => graphicsProfiles().find((p) => p.id === id) ?? null;

/** Every line role a graphic style may name: the roles of the profiles in force. */
export function graphicsLineRoles(): string[] {
  return [...new Set(graphicsProfiles().flatMap((p) => Object.keys(p.roleMm)))].sort();
}

type DrawnView = Pick<ViewElement, "props" | "viewType">;

/**
 * The profile a view being created takes by default, or undefined. `resolved` is its props with any template
 * applied. A diagram is not a drawing of construction, so it takes none. The first id wins if two claim a
 * discipline, whatever order the add-ons loaded in.
 */
export function newViewGraphicsProfile(viewType: ViewElement["viewType"], resolved: ViewProps): string | undefined {
  const { discipline, diagram, graphicsProfile } = resolved;
  if (viewType !== "detail" || diagram || !discipline || graphicsProfile !== undefined) return undefined;
  return graphicsProfiles().filter((p) => p.defaultForDisciplines?.includes(discipline)).map((p) => p.id).sort()[0];
}

/** The profile a view draws with (its template's lock applied), or null. */
export function graphicsProfileOf(model: Pick<ModelState, "elements">, view: DrawnView): GraphicsProfile | null {
  if (view.viewType !== "detail") return null;
  const id = resolveViewProps(model.elements, view).props.graphicsProfile;
  return id === undefined ? null : graphicsProfileById(id);
}

/** Why a detail view can't draw as it asks, or null: it names a profile no add-on in use provides. */
export function graphicsProfileProblem(model: Pick<ModelState, "elements">, view: DrawnView & { readonly name: string }): string | null {
  if (view.viewType !== "detail") return null;
  const id = resolveViewProps(model.elements, view).props.graphicsProfile;
  if (id === undefined || graphicsProfileById(id)) return null;
  return `"${view.name}" uses the graphics profile "${id}", which no add-on in use provides`;
}

const ANNOTATION_ITEM_SHAPES: ReadonlySet<string> = new Set(["text", "dimension", "tag", "callout"]);
const isAnnotationItem = (item: DrawingItem): boolean =>
  ANNOTATION_ITEM_SHAPES.has(item.shape) || (item.component !== undefined && detailComponent(item.component.symbolId)?.category === "annotation");

/** Writes the profile's width on one item's linework, as it is drawn. Widths a painter set already (hatch) stay. */
export function profiledPrimitive(model: Pick<ModelState, "elements" | "connections">, profile: GraphicsProfile, item: DrawingItem, prim: Primitive): Primitive {
  if (prim.kind !== "line" && prim.kind !== "circle" && prim.kind !== "rect") return prim;
  if (prim.widthMm !== undefined) return prim;
  return { ...prim, widthMm: widthOf(model, profile, item, prim.pen) };
}

function widthOf(model: Pick<ModelState, "elements" | "connections">, profile: GraphicsProfile, item: DrawingItem, pen: Pen): number {
  // A pen the person put on the item wins over any style or role.
  if (item.lineStyle?.weight !== undefined) return profile.penMm[pen];
  const role = item.styleRef === undefined ? undefined : organizationOf(model).graphicStyleById.get(item.styleRef)?.entry.lineRole;
  const byRole = role === undefined ? undefined : profile.roleMm[role];
  if (byRole !== undefined) return byRole;
  if (isAnnotationItem(item)) return pen === "thin" ? profile.annotationMm : item.shape === "dimension" ? profile.tickMm : profile.annotationMm;
  return profile.penMm[pen];
}

/** What stops a sheet from being printed: one sentence for each view on it whose profile can't be drawn. Null when none. */
export function sheetGraphicsProfileProblems(model: Pick<ModelState, "elements">, sheetId: string): readonly string[] | null {
  const words = new Set<string>();
  for (const vp of elementsOfKind(model.elements, "viewport")) {
    if (vp.sheetId !== sheetId || vp.deleted) continue;
    const view = model.elements[vp.viewId];
    const problem = view?.kind === "view" && !view.deleted ? graphicsProfileProblem(model, view) : null;
    if (problem) words.add(problem);
  }
  return words.size > 0 ? [...words] : null;
}

/** Why a sheet with a view it can't draw as asked can't be printed, or null when it can. */
export function graphicsProfilePrintRefusal(problems: readonly string[] | undefined): string | null {
  if (!problems || problems.length === 0) return null;
  return `This sheet can't be printed: ${problems.join(". ")}. Turn the add-on on, or clear the view's graphics profile.`;
}

export class GraphicsProfilePrintError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GraphicsProfilePrintError";
  }
}
