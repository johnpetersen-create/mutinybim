import { organizationOf, phasesCoexist } from "../organization/model";
import { useSettingsProblem } from "../use/settings";
import { geometryAt } from "../math/geometry-index";
import { glazingMaterialProblem } from "../materials";
import { z } from "zod";
import { finish, refuse, type ExecuteResult } from "../command-core";
import { gridAxisFamily } from "../datums/rows";
import { gridArcPlacement, gridArcProblem } from "../datums/grid-curve";
import { nextGridLabel } from "../datums/grid-labels";
import type { ReferencePlane } from "../datums/reference-plane";
import { lengthText, unitSystemOf, type UnitSystem } from "../display-units";
import { roundVec } from "../geometry";
import { ELEMENT_ID_MAX_LENGTH, REGISTRY_ID_MAX_LENGTH, REGISTRY_ID_PATTERN } from "../ids";
import type { TrackedReader } from "../model";
import { openingNameOf } from "../joins/hosted-openings";
import { OPENING_SILL_KEY, hostLineOf, openingCutOf, openingCutValuesProblem, openingHoleProblem, openingArrangementProblem, openingHolesOverlap, openingHoleSpan, openingRunsPastTop, openingStationInWall, openingsCombine, openingWallFit, profileCovers, OPENING_VOID_ROW } from "../hosting/rows";
import { voidAboveWallTop } from "../hosting/voids";
import { hostedIds } from "../qto/hosted";
import { SURFACE_BIND_TARGETS, type GeometricPlacement, type LinePlacement, type PointPlacement, type SurfaceBinding } from "../placement/geometric";
import { bindingFaceRow } from "../surfaces/faces";
import { MIN_TIED_HEIGHT_MM, tiedHeightMm, topTieRow } from "../placement/top-tie";
import { areaOf, pathEnd } from "../placement/geometric-math";
import { areaHolesProblem } from "../placement/area-holes";
import { activeClassRegistry } from "../registry";
import { builtinRegistry } from "../registry/builtin";
import { kindRowOf } from "../kinds/rows";
import { kindCreateValueMax, type KindCreateInput } from "../registry/kind-row-faces";
import { currentSchemaVersion } from "../schema-version/registry";
import { outlineCrossesItself } from "../spaces/space-geometry";
import { elementsOfKind } from "../store";
import { MARK_MAX_LENGTH, asElementId, type BimElement, type Beam, type Column, type Component, type ElementId, type ElementTypeElement, type GridLine, type Level, type Opening, type ParamValue, type Partition, type SectionPoint, type Slab, type Vec2, type Wall } from "../types";
import { ELEMENTS_CREATE_FEATURE, ELEMENTS_CREATE_LONG_VALUES_FEATURE, ELEMENTS_CREATE_POLYLINE_FEATURE, GRIDS_ARC_FEATURE } from "./create-feature";
import { PARAM_TEXT_DEFAULT_MAX, PARAM_TEXT_LONG_MAX } from "../text-limits";
import { BEAMS_DEPTH_SQUARE_FEATURE, BEAM_DEPTH_MEASURES } from "./beam-depth";
import { SQUARE_DEPTH_OLDER_PEER } from "./beam-depth-gate";
import { ELEMENT_TYPES_FEATURE, isCoreElement, peerReads, type CoreElement } from "./feature";
import { completionTypeRecord, elementCompletionRows } from "./completion";
import { elementTypeSize, starterElementType, starterTypeRecord } from "./starter-types";
import { componentHeightRefusal, keepsOwnHeight, roundedComponentHeightMm } from "./component-box";
import { BEAMS_END_CUTS_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE } from "../contract-features";
import { BEAM_END_CUT_MAX_DEG, beamEndCutProblem, roundBeamEndCutDeg } from "./beam-prism";
import { upgradeToElementCore } from "./upgrade";
import { incompatibleSection } from "./member-catalogue";
import { counterClockwise, SECTION_BOX_MATCH_MM, SECTION_OUTLINE_MAX_POINTS, sectionHoleProblem, sectionOutlineBox, sectionOutlineProblem } from "./member-section";

/**
 * The create family (contract 1.11.0, feature `elements:create`): draw a
 * line-, area- or point-placed kind on a level (`create_element`), a chain of
 * line-placed elements whose ends meet (`create_elements`), or a kind hosted
 * in another element (`create_hosted`). Written only to peers advertising
 * `elements:create`; undo removes exactly what was made.
 */

const idSchema = z.string().min(1).max(ELEMENT_ID_MAX_LENGTH);
const vec2Schema = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();
const kindSchema = z.string().min(1).max(REGISTRY_ID_MAX_LENGTH).regex(REGISTRY_ID_PATTERN, "an element kind (wall, grid, reference_plane, a pack's zz.partition)");
const paramKey = z.string().max(REGISTRY_ID_MAX_LENGTH).regex(REGISTRY_ID_PATTERN, "a parameter key (zz.section, material.layer_set)");
const valuesSchema = z
  .record(paramKey, z.union([z.number().finite(), z.string().max(PARAM_TEXT_DEFAULT_MAX), z.boolean()]))
  .refine((v) => Object.keys(v).length <= 80, { message: "at most 80 values" });
const MAX_DRAW_VALUES = 80;
/**
 * A drawn element's values. Each text holds 400 characters unless the add-on kind's create face declares a longer
 * `maxLength` for it (`elements:create_long_values`), up to the ceiling here; `checkValueLengths` holds each value to
 * its own limit before the kind's make runs.
 */
const drawValuesSchema = z
  .record(paramKey, z.union([z.number().finite(), z.string().max(PARAM_TEXT_LONG_MAX), z.boolean()]))
  .refine((v) => Object.keys(v).length <= MAX_DRAW_VALUES, { message: `at most ${MAX_DRAW_VALUES} values` });
const MAX_POINTS = 500;
/** Most points a `polyline` placement carries. The kind may take fewer (a sweep: `SWEEP_PATH_MAX_POINTS`). */
export const POLYLINE_MAX_POINTS = 2000;

const PLAN_SIZE_MAX_MM = 100_000;

/** Sizes a drawn element takes, in mm. Which apply depends on the kind (a wall's thickness and height, a column's width and depth). */
const sizeSchema = z
  .object({
    thicknessMm: z.number().positive().max(10_000).optional(),
    heightMm: z.number().positive().max(100_000).optional(),
    widthMm: z.number().positive().max(PLAN_SIZE_MAX_MM).optional(),
    depthMm: z.number().positive().max(PLAN_SIZE_MAX_MM).optional(),
  })
  .strict();

/** A top or base bound to a surface: the structure above, a ceiling, a roof, or the floor under it; one element's face when `elementId` is given. */
export const surfaceBindingSchema = z
  .object({
    /** structure: the underside of the slab, deck or roof over it; ceiling: a ceiling's underside; roof: a roof's underside; floor: the top of what it stands on. */
    to: z.enum(SURFACE_BIND_TARGETS),
    /** That one slab, ceiling or roof. Absent: whatever is found over (or under) the line. */
    elementId: idSchema.optional(),
    /** With elementId: its top or underside. Absent: top for floor, else underside. */
    face: z.enum(["top", "underside"]).optional(),
    /** mm above (negative: below) the face. */
    offsetMm: z.number().finite().min(-100_000).max(100_000).optional(),
  })
  .strict();

/** A binding as stored: its element id typed, a zero offset left out. */
export function toBinding(b: z.infer<typeof surfaceBindingSchema>): SurfaceBinding {
  return { to: b.to, ...(b.elementId !== undefined ? { elementId: asElementId(b.elementId) } : {}), ...(b.face ? { face: b.face } : {}), ...(b.offsetMm ? { offsetMm: b.offsetMm } : {}) };
}

/** Refuses, in words, a top or base binding that can't be read: both a level and a surface, a face no element offers, a kind with no height. */
export function checkSurfaceBindings(reader: TrackedReader, kind: string, name: string, id: ElementId, p: { readonly topLevelId?: string; readonly topSurface?: SurfaceBinding; readonly baseSurface?: SurfaceBinding }): void {
  if (!p.topSurface && !p.baseSurface) return;
  if (!topTieRow(kind)) refuse("invalid_value", `${name} keeps no height, so its top and base can't follow a surface; leave them out`, [id]);
  if (p.topLevelId !== undefined && p.topSurface) refuse("invalid_value", `${name}'s top runs up to a level or to a surface, not both; leave one out`, [id]);
  if (p.topSurface?.to === "floor" && p.topSurface.elementId === undefined) refuse("invalid_value", `A top runs to the structure above, a ceiling or a roof; "floor" is for a base`, [id]);
  if (p.baseSurface && p.baseSurface.to !== "floor" && p.baseSurface.elementId === undefined) refuse("invalid_value", `A base stands on the floor under it ("floor"), or on one element's face; give its elementId`, [id]);
  for (const b of [p.topSurface, p.baseSurface]) {
    if (b?.elementId === undefined) continue;
    const found = reader.find(b.elementId);
    if (!found) refuse("element_not_found", `${b.elementId} isn't in this model, so ${name} can't run to it`, [id]);
    if (!bindingFaceRow(found.kind)) refuse("invalid_value", `${b.elementId} is a ${found.kind.replace(/_/g, " ")}; it has no top or underside to run to (floors, ceilings and roofs do)`, [id, found.id]);
  }
}

const drawPlacementSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("point"), position: vec2Schema, rotationDeg: z.number().finite().min(-3600).max(3600).optional() }).strict(),
  z.object({ kind: z.literal("line"), start: vec2Schema, end: vec2Schema }).strict(),
  /** A grid line drawn on a circular arc (`grids:arc`), up to a full circle: degrees counter-clockwise from east, a negative sweep running clockwise. */
  z.object({ kind: z.literal("arc"), center: vec2Schema, radiusMm: z.number().finite(), startAngleDeg: z.number().finite().min(-3600).max(3600), sweepDeg: z.number().finite() }).strict(),
  /** An add-on kind drawn along a path through every point (`elements:create_polyline`); `closed` runs back from the last to the first, which is not repeated. */
  z.object({ kind: z.literal("polyline"), points: z.array(vec2Schema).min(2).max(POLYLINE_MAX_POINTS), closed: z.boolean().optional() }).strict(),
  z
    .object({
      kind: z.literal("area"),
      outline: z.array(vec2Schema).min(3).max(2000),
      holes: z.array(z.array(vec2Schema).min(3).max(2000)).max(200).optional(),
      spanDirectionDeg: z.number().finite().min(-360).max(360).optional(),
      /** A sloped floor (a parking ramp): it rises `rise` per unit run toward `directionDeg` (counter-clockwise from east) from its low edge, where `baseOffsetMm` is measured. Floors only. */
      slope: z.object({ directionDeg: z.number().finite().min(-360).max(360), rise: z.number().finite().min(-10).max(10) }).strict().optional(),
    })
    .strict(),
]);

export const ELEMENT_LABEL_MAX_LENGTH = 120;
export const CREATE_MAX_BASE_OFFSET_MM = 100_000;

const common = {
  kind: kindSchema,
  /** Optional explicit class id (`zz.partition`). Absent: recognised from kind and values. */
  classId: z.string().max(REGISTRY_ID_MAX_LENGTH).regex(REGISTRY_ID_PATTERN, "a namespaced class id").optional(),
  typeId: idSchema.optional(),
  /** Text holds 400 characters, or the longer `maxLength` an add-on kind's create face declares for that value. */
  values: drawValuesSchema.optional(),
  size: sizeSchema.optional(),
  /** A name or label (a grid's "A", a wall's mark, a beam's section name, a component's type name). Absent: a grid takes the next label. */
  label: z.string().trim().min(1).max(ELEMENT_LABEL_MAX_LENGTH).optional(),
  /** Component category when `kind: "component"`. */
  category: z.string().trim().min(1).max(60).optional(),
  /** Material name when `kind: "column"`. */
  material: z.string().trim().min(1).max(60).optional(),
  /** Kinds with a height (walls, columns): the level the top runs up to, so the height follows both levels. Absent: `size.heightMm`. */
  topLevelId: idSchema.optional(),
  /** With `topLevelId`: how far above (negative: below) that level the top sits. */
  topOffsetMm: z.number().finite().min(-100_000).max(100_000).optional(),
  /** Line-drawn kinds with a height: the top runs to a surface over the line instead of a level (the structure above, a ceiling, a roof). The height follows it. */
  topSurface: surfaceBindingSchema.optional(),
  /** Line-drawn kinds with a height: the base stands on the floor under the line (or one element's face). */
  baseSurface: surfaceBindingSchema.optional(),
  /** Elevation offset above the element's level, mm (never beside baseSurface, which carries its own offset). A sloped beam: its start's. */
  baseOffsetMm: z.number().finite().min(-CREATE_MAX_BASE_OFFSET_MM).max(CREATE_MAX_BASE_OFFSET_MM).optional(),
  /** A sloped beam: its end's offset above the level, mm, when it differs from the start's (`baseOffsetMm`). Beams drawn one at a time only. */
  endOffsetMm: z.number().finite().min(-100_000).max(100_000).optional(),
  /**
   * Beams and columns: the member's own cross-section, one closed outer ring and an optional sectionHole, mm (`elements/member-section.ts`).
   * A beam's is across its line (x to its left, y up, top at 0); a column's is its plan around its point. Its box is the
   * member's width and depth, so `size` may be left out; one given must match it.
   */
  sectionOutline: z.array(vec2Schema).min(3).max(SECTION_OUTLINE_MAX_POINTS).optional(),
  sectionHole: z.array(vec2Schema).min(3).max(SECTION_OUTLINE_MAX_POINTS).optional(),
  /** Beams: which way the depth is measured when the beam slopes, `square` to the member (as its size is sold) or `vertical`. Absent: vertical. */
  depthMeasured: z.enum(BEAM_DEPTH_MEASURES).optional(),
  /** Beams: plan mitre angle at the start end, degrees from square ([-60, 60]; 0 or absent: square). */
  startCutDeg: z.number().finite().min(-BEAM_END_CUT_MAX_DEG).max(BEAM_END_CUT_MAX_DEG).optional(),
  /** Beams: plan mitre angle at the end, degrees from square ([-60, 60]; 0 or absent: square). */
  endCutDeg: z.number().finite().min(-BEAM_END_CUT_MAX_DEG).max(BEAM_END_CUT_MAX_DEG).optional(),
};

// Only single point components can opt into a longer span. Chain and hosted sizes keep their own schema.
const span = z.number().positive().max(1_000_000).optional();
const singleSize = sizeSchema.extend({ widthMm: span, depthMm: span });

export const createCommandSchemas = [
  z.object({
    type: z.literal("create_element"),
    /** Chosen by the sender so a retried request makes the same element. */
    elementId: idSchema,
    levelId: idSchema,
    placement: drawPlacementSchema,
    ...common,
    size: singleSize.optional(),
  }).superRefine(({ kind, placement, category, classId, size }, ctx) => {
    const width = size?.widthMm ?? 0;
    // A width without a depth makes a square component.
    const depth = size?.depthMm ?? width;
    if (Math.max(width, depth) <= PLAN_SIZE_MAX_MM) return;
    if (kind === "component" && placement.kind === "point" && category && classId &&
        Math.min(width, depth) <= PLAN_SIZE_MAX_MM && activeClassRegistry().getClass(classId)?.longAxisCategory === category) return;
    const axis = width > PLAN_SIZE_MAX_MM ? "widthMm" : "depthMm";
    ctx.addIssue({ code: "custom", path: ["size", axis], message: "Use a plan dimension of 100 m or less here. Only a class with a long axis can exceed it in one direction." });
  }),
  z.object({
    type: z.literal("create_elements"),
    /** The elements are `<idPrefix>-1`, `<idPrefix>-2`… along the chain. */
    idPrefix: idSchema,
    levelId: idSchema,
    /** Corners in order; each element runs from one to the next, so neighbours share an end. */
    points: z.array(vec2Schema).min(2).max(MAX_POINTS),
    /** Join the last corner back to the first. */
    closed: z.boolean().optional(),
    ...common,
  }),
  z.object({
    type: z.literal("create_hosted"),
    elementId: idSchema,
    kind: kindSchema,
    hostId: idSchema,
    /** Centre distance along the host from its start, mm. */
    s: z.number().finite().min(0).max(1_000_000),
    /** Which side of the host it faces: 1 left of the host's direction, -1 right. */
    side: z.union([z.literal(1), z.literal(-1)]),
    typeId: idSchema.optional(),
    /** An opening's door or window. */
    openingType: z.string().trim().min(1).max(40).optional(),
    mark: z.string().trim().max(MARK_MAX_LENGTH).optional(),
    values: valuesSchema.optional(),
    size: sizeSchema.optional(),
  }),
] as const;

type CreateElement = z.infer<(typeof createCommandSchemas)[0]>;
type CreateElements = z.infer<(typeof createCommandSchemas)[1]>;
type CreateHosted = z.infer<(typeof createCommandSchemas)[2]>;
export type CreateCommand = CreateElement | CreateElements | CreateHosted;

export const CREATE_COMMAND_TYPES: readonly string[] = createCommandSchemas.map(schema => schema.shape.type.value);

type DrawPlacement = CreateElement["placement"];
type Common = Pick<CreateElement, "kind" | "classId" | "typeId" | "values" | "size" | "label" | "category" | "material" | "topLevelId" | "topOffsetMm" | "topSurface" | "baseSurface" | "baseOffsetMm" | "endOffsetMm" | "sectionOutline" | "sectionHole" | "depthMeasured" | "startCutDeg" | "endCutDeg">;

/** How each kernel kind is drawn: on a line, an area or a point. Kinds missing here are made by their own commands. */
const DRAWN: Readonly<Record<string, "line" | "area" | "point">> = {
  wall: "line",
  beam: "line",
  grid: "line",
  reference_plane: "line",
  slab: "area",
  column: "point",
  component: "point",
};

/** Kernel kinds with their own command, so the refusal can say which. */
const OWN_COMMAND: Readonly<Record<string, string>> = {
  level: "create_level",
  space: "create_space",
  zone: "create_zone",
  ceiling: "create_ceiling",
  element_type: "create_element_type",
  view: "create_view",
  sheet: "create_sheet",
  mounting_plane: "create_mounting_plane",
  load_point: "create_load_point",
  opening: "create_hosted",
};

/** Sizes a drawn element starts with when the command names none; its type's values and the inspector change them. */
const DEFAULTS = { wallThicknessMm: 150, wallHeightMm: 3048, slabThicknessMm: 200, columnSizeMm: 300, columnMaterial: "concrete" } as const;

function words(kind: string): string {
  return kindRowOf(kind)?.label ?? kind.replace(/_/g, " ");
}

function article(word: string): string {
  return /^[aeiou]/i.test(word) ? `An ${word.toLowerCase()}` : `A ${word.toLowerCase()}`;
}

function plural(n: number, word: string): string {
  return `${n} ${word.toLowerCase()}${n === 1 ? "" : "s"}`;
}

/** The kernel kind as drawn here, or a refusal that says how it is made instead. */
function drawnAs(kind: string, as: "line" | "arc" | "polyline" | "area" | "point" | "chain"): "line" | "polyline" | "area" | "point" {
  if (as === "arc") {
    if (kind === "grid") return "line";
    const row = kindRowOf(kind);
    if (!row) refuse("invalid_value", `There is no "${kind}" kind in this model`);
    const drawn = DRAWN[kind];
    refuse("unsupported_geometry", `${article(row.label)} is ${drawn === undefined ? "not" : `drawn ${drawn === "area" ? "as an area" : `on a ${drawn}`}, not`} on an arc; only a grid line is drawn on an arc`);
  }
  let drawn: "line" | "polyline" | "area" | "point" | undefined = DRAWN[kind];
  if (drawn === undefined) {
    const row = kindRowOf(kind);
    if (!row) refuse("invalid_value", `There is no "${kind}" kind in this model; draw a wall, grid, reference plane, beam, slab or column, or add the add-on that defines ${kind}`);
    const own = OWN_COMMAND[kind];
    if (own) refuse("invalid_value", `${row.label}s aren't drawn here; make one with ${own}`);
    const face = row.create;
    if (!face) refuse("invalid_value", `${row.label}s can't be drawn yet: the add-on that defines them doesn't say how to make one`);
    const wanted = as === "chain" ? "line" : as;
    if (!face.placements.includes(wanted)) {
      const ways = face.placements.map((p) => (p === "area" ? "as an area" : `on a ${p}`)).join(" or ");
      refuse("unsupported_geometry", as === "chain" ? `${row.label}s aren't drawn as a chain; they are drawn ${ways}` : `${article(row.label)} is drawn ${ways}, not ${as === "area" ? "as an area" : `on a ${as}`}`);
    }
    drawn = wanted;
    return drawn;
  }
  if (as === "polyline") refuse("unsupported_geometry", `${article(words(kind))} is drawn ${drawn === "area" ? "as an area" : `on a ${drawn}`}, not along a polyline${drawn === "line" ? "; draw a chain (create_elements) for one per leg" : ""}`);
  if (as === "chain" && drawn !== "line") refuse("unsupported_geometry", `${words(kind)}s aren't drawn as a chain; a chain is for elements drawn on a line (walls, beams, grid lines, reference planes)`);
  if (as !== "chain" && as !== drawn) refuse("unsupported_geometry", `${article(words(kind))} is drawn ${drawn === "area" ? "as an area" : `on a ${drawn}`}, not ${as === "area" ? "as an area" : `on a ${as}`}`);
  return drawn;
}

/**
 * Refuses, in words, a text value longer than it may be: the `maxLength` the add-on kind's create face declares for
 * it, else 400 characters (every kernel kind's value, and every value a face doesn't list). A value over 400 goes only
 * to a peer advertising `elements:create_long_values`.
 */
function checkValueLengths(kind: string, values: Readonly<Record<string, unknown>> | undefined): void {
  if (!values) return;
  const useWhy = useSettingsProblem(values);
  if (useWhy) refuse("invalid_value", useWhy);
  const face = DRAWN[kind] === undefined ? kindRowOf(kind)?.create : undefined;
  for (const [key, value] of Object.entries(values)) {
    if (typeof value !== "string") continue;
    const limit = kindCreateValueMax(face, key, PARAM_TEXT_DEFAULT_MAX);
    if (value.length > limit) refuse("invalid_value", `${article(words(kind))}'s ${key} holds at most ${limit} characters, and this one has ${value.length}`);
    if (value.length > PARAM_TEXT_DEFAULT_MAX && !peerReads(ELEMENTS_CREATE_LONG_VALUES_FEATURE)) {
      refuse("invalid_value", `${article(words(kind))}'s ${key} can't take text longer than ${PARAM_TEXT_DEFAULT_MAX} characters yet: the model server this model is open on is an older version. Try again once the server is updated`);
    }
  }
}

/** Refuses glass this model doesn't have, or a material that isn't glass, where it would otherwise be saved and never drawn. */
function checkGlazing(d: Draft, values: Readonly<Record<string, unknown>> | undefined): void {
  const why = glazingMaterialProblem(d.working, values);
  if (why) refuse("invalid_value", why);
}

function gate(kind: string): void {
  if (!peerReads(ELEMENTS_CREATE_FEATURE)) refuse("invalid_value", `${article(words(kind))} can't be drawn yet: the model server this model is open on is an older version that doesn't take drawn elements. Try again once the server is updated`);
}

interface Draft {
  readonly reader: TrackedReader;
  readonly working: Record<string, BimElement>;
  readonly touched: ElementId[];
  /** Grid labels drawn earlier in this command. */
  readonly gridLabels: string[];
  /** What the command added beside what it drew (a starter type), in words. */
  readonly notes: string[];
  /** Types an add-on's completion added in this command, so the next element drawn can name them. */
  readonly completed: BimElement[];
}

function fresh(d: Draft, id: string): ElementId {
  const eid = asElementId(id);
  if (d.working[eid] ?? d.reader.find(eid)) refuse("already_exists", `${id} already exists; choose a new id`, [eid]);
  return eid;
}

function levelOf(d: Draft, levelId: string, kind: string): Level {
  const el = d.reader.find(asElementId(levelId));
  if (el?.kind !== "level") refuse("element_not_found", `${article(words(kind))} can't go on ${levelId}: it isn't a level in this model`);
  return el;
}

function typeFor(d: Draft, typeId: string | undefined, kind: string, variant?: string): ElementTypeElement | null {
  if (typeId === undefined) return null;
  if (kind === "reference_plane") refuse("invalid_value", "A reference plane takes no type; leave the type out");
  const t = d.working[asElementId(typeId)] ?? d.reader.find(asElementId(typeId)) ?? adoptStarterType(d, typeId, kind, variant);
  if (t?.kind !== "element_type") refuse(t ? "wrong_kind" : "element_not_found", t ? `${typeId} is a ${t.kind.replace(/_/g, " ")}, not an element type` : `There is no element type ${typeId}; make the type first`);
  if (t.forKinds && !t.forKinds.includes(kind)) refuse("invalid_value", `${t.name} is a type for ${t.forKinds.map((k) => `${words(k).toLowerCase()}s`).join(" and ")}, not ${words(kind).toLowerCase()}s`, [t.id]);
  return t;
}

/**
 * A starter type (`kernel.starter_element_type`) named by a drawing command
 * while the model has none by that id: added in the same edit, so the
 * element is drawn with it and one Undo takes both away. Null when no add-on
 * in force ships that id.
 */
function adoptStarterType(d: Draft, typeId: string, kind: string, variant: string | undefined): ElementTypeElement | null {
  const row = starterElementType(typeId);
  if (!row) return null;
  if (!row.forKinds.includes(kind)) refuse("invalid_value", `${row.name} is a type for ${row.forKinds.map((k) => `${words(k).toLowerCase()}s`).join(" and ")}, not ${words(kind).toLowerCase()}s`);
  if (row.variant !== undefined && variant !== undefined && row.variant !== variant) refuse("invalid_value", `${row.name} is a ${row.variant.replace(/_/g, " ")} type, not a ${variant.replace(/_/g, " ")} type`);
  if (!peerReads(ELEMENT_TYPES_FEATURE)) refuse("invalid_value", `The type ${row.name} can't be added yet: the model server this model is open on is an older version that doesn't store element types. Try again once the server is updated, or draw without a type`);
  const record = starterTypeRecord(row);
  d.working[record.id] = record;
  d.touched.push(record.id);
  d.notes.push(`Added the type ${row.name} (${row.description}) from the starter list`);
  return record;
}

/** The partition a drawn element lives in: its level, and the discipline of the class it is recognised as. None when no class recognises it. */
function partitionOf(el: CoreElement, level: Level): Partition | undefined {
  const classId = el.classId;
  if (classId === undefined) return undefined;
  const cls = activeClassRegistry().getClass(classId) ?? builtinRegistry().getClass(classId);
  return cls ? { level: level.name, zone: "Z1", discipline: cls.discipline } : undefined;
}

/** The record as written: class recognised, at the current schema version, in its partition. */
function finished<T extends CoreElement>(el: T, level: Level): T;
function finished(el: CoreElement, level: Level): CoreElement {
  const upgraded = upgradeToElementCore(el);
  const next = isCoreElement(upgraded) ? upgraded : el;
  const partition = partitionOf(next, level);
  const at = currentSchemaVersion(next.kind);
  return { ...next, ...(partition ? { partition } : {}), schemaVersion: at };
}

function linePlacement(level: Level, start: Vec2, end: Vec2, top: TopLevel | null, input: Common): LinePlacement {
  return {
    kind: "line",
    levelId: level.id,
    start,
    end,
    startOffsetMm: input.baseOffsetMm ?? 0,
    endOffsetMm: input.endOffsetMm ?? input.baseOffsetMm ?? 0,
    lateral: "center",
    vertical: input.kind === "beam" ? "top" : "bottom",
    ...(top?.stored ? { topLevelId: top.level.id, ...(top.offsetMm ? { topOffsetMm: top.offsetMm } : {}) } : {}),
    // Heights from bound surfaces are worked out when the edit finishes (`placement/surface-follow.ts`).
    ...(input.topSurface ? { topSurface: toBinding(input.topSurface) } : {}),
    ...(input.baseSurface ? { baseSurface: toBinding(input.baseSurface) } : {}),
  };
}

interface TopLevel {
  readonly level: Level;
  readonly offsetMm: number;
  /** The peer stores ties (`walls:top_constraint`); otherwise only the height it works out to is written. */
  readonly stored: boolean;
}

/** The level a drawn element's top runs up to, checked: a level of this model, above the one it stands on, on a kind that keeps a height. */
function topLevelFor(d: Draft, level: Level, input: Common): TopLevel | null {
  if (input.topLevelId === undefined) {
    if (input.topOffsetMm !== undefined) refuse("invalid_value", "A top offset needs the level the top runs up to; give topLevelId too");
    return null;
  }
  if (!topTieRow(input.kind)) refuse("invalid_value", `${article(words(input.kind))} keeps no height, so its top can't run up to a level; leave the top level out`);
  if (input.size?.heightMm !== undefined) refuse("invalid_value", `Give either a height or the level the top runs up to, not both`);
  const top = d.reader.find(asElementId(input.topLevelId));
  if (top?.kind !== "level") refuse("element_not_found", `${input.topLevelId} isn't a level in this model; pick the level the top runs up to`);
  const offsetMm = input.topOffsetMm ?? 0;
  const baseOffsetMm = input.baseOffsetMm ?? 0;
  if (top.elevationMm + offsetMm - (level.elevationMm + baseOffsetMm) < MIN_TIED_HEIGHT_MM) refuse("invalid_value", `${top.name} isn't above ${level.name}, so the ${words(input.kind).toLowerCase()} would have no height; pick a level above it`, [top.id]);
  return { level: top, offsetMm, stored: peerReads(WALLS_TOP_CONSTRAINT_FEATURE) };
}

/** Check an explicit `classId` on a drawn element against the active class registry. */
function checkClassId(classId: string, kind: string): void {
  if (classId.startsWith("firm:")) return;
  const cls = activeClassRegistry().getClass(classId);
  if (!cls) refuse("invalid_value", `"${classId}" isn't a class this model knows`);
  if (cls.abstract) refuse("invalid_value", `${cls.label} is a grouping of classes, not one to give an element; choose one of its classes`);
  const kinds = cls.recognize?.elementKinds ?? [];
  if (kinds.length > 0 && !kinds.includes(kind)) refuse("invalid_value", `${cls.label} is a class of ${kinds.map((k) => `${k.replace(/_/g, " ")}s`).join(" and ")}, not ${kind.replace(/_/g, " ")}s`);
}

/** Kinds that accept a vertical offset above their level (`baseOffsetMm`). */
const OFFSET_KINDS: ReadonlySet<string> = new Set(["wall", "column", "beam", "slab", "component"]);

/** The grid's label: the one given, or the next of its series. Lines running up the plan take numbers; lines running across, and arcs, take letters. */
function gridLabelFor(d: Draft, given: string | undefined, series: "numbers" | "letters"): string {
  const used = [...elementsOfKind(d.reader.model.elements, "grid").map((g) => g.label.trim()), ...d.gridLabels];
  const label = given ?? nextGridLabel(used, series);
  if (given !== undefined && used.includes(given)) refuse("already_exists", `There is already a grid line ${given}; give this one another label, or leave the label out to take the next one`);
  d.gridLabels.push(label);
  return label;
}

const sameVec = (a: Vec2, b: Vec2): boolean => a.x === b.x && a.y === b.y;

/** The words a ceiling's outline is refused in (`ceilings/commands.ts`), for a floor. */
export const FLOOR_CROSSES_ITSELF = "The outline crosses itself. Click the corners in order around the floor";

/** A peer that doesn't read arc grid lines would keep one as the straight line between its ends. */
export const ARC_GRID_OLDER_SERVER = "A grid line can't be drawn on an arc yet: the model server this model is open on is an older version that would keep it as a straight line. Try again once the server is updated";

/** A kind must receive the same usable plan geometry on creation and relocation. Check the coordinates it will store. */
export function checkedKindPlacement(p: DrawPlacement, id: ElementId): KindCreateInput["placement"] {
  if (p.kind === "point") return { kind: "point", position: roundVec(p.position), rotationDeg: p.rotationDeg ?? 0 };
  if (p.kind === "line") {
    const start = roundVec(p.start);
    const end = roundVec(p.end);
    if (sameVec(start, end)) refuse("invalid_value", "The run would start and end at the same point. Give two different points", [id]);
    return { kind: "line", start, end };
  }
  if (p.kind === "arc") refuse("unsupported_geometry", "Only a grid line is drawn on an arc", [id]);
  if (p.kind === "polyline") {
    const points = p.points.map(roundVec);
    const closed = p.closed === true;
    if (closed && points.length > 1 && sameVec(geometryAt(points, 0), geometryAt(points, points.length - 1))) refuse("invalid_value", "The last point is the first one again; leave it out and pass closed: true", [id]);
    const repeat = points.findIndex((q, i) => i > 0 && sameVec(q, geometryAt(points, i - 1)));
    if (repeat > 0) refuse("invalid_value", `Points ${repeat} and ${repeat + 1} are the same point; remove the repeated one`, [id]);
    if (closed && points.length < 3) refuse("invalid_value", "A closed path needs at least three corners", [id]);
    return { kind: "polyline", points, closed };
  }
  const outline = p.outline.map(roundVec);
  const holes = (p.holes ?? []).map((h) => h.map(roundVec));
  const holeProblem = areaHolesProblem(outline, holes);
  if (holeProblem) refuse("invalid_value", holeProblem, [id]);
  if (areaOf({ outline, holes }).planAreaMm2 <= 0) refuse("invalid_value", "The outline has no area. Give corners that enclose an area", [id]);
  return { kind: "area", outline, holes };
}

/** Steepest slope a drawn beam or floor takes: 45°. A beam's depth and a floor's thickness are plumb, which stops describing the member past that. */
const MAX_DRAWN_PITCH = 1;

/** Refuses, in words, a beam steeper than 45°: its ends are plumb, so a steeper member is a brace or a column. */
function checkBeamSlope(d: Draft, start: Vec2, end: Vec2, startOffsetMm: number, endOffsetMm: number): void {
  const run = Math.hypot(end.x - start.x, end.y - start.y);
  const rise = Math.abs(endOffsetMm - startOffsetMm);
  if (rise <= MAX_DRAWN_PITCH * run) return;
  const units = unitSystemOf(d.reader.model);
  refuse("invalid_value", `The beam rises ${lengthText(rise, units)} over ${lengthText(run, units)}, steeper than 45°; a beam is drawn with plumb ends, so draw a member that steep as a brace or a column`);
}

/** A floor's slope as stored, or a refusal in words: a floor steeper than 45° (1 in 1) is a wall. */
function checkedFloorSlope(slope: { readonly directionDeg: number; readonly rise: number }): { readonly directionDeg: number; readonly rise: number } {
  if (Math.abs(slope.rise) > MAX_DRAWN_PITCH) refuse("invalid_value", `A floor rising ${Math.round(Math.abs(slope.rise) * 1000) / 10}% is steeper than 45° (100%); its thickness is plumb, so draw something that steep as a wall or a roof`);
  // Stored uphill: a negative rise is the same plane rising the other way.
  const directionDeg = slope.rise < 0 ? slope.directionDeg + 180 : slope.directionDeg;
  return { directionDeg: ((directionDeg % 360) + 360) % 360, rise: Math.abs(slope.rise) };
}

/** One drawn record, built and written. `start`/`end` for line kinds, the placement otherwise. */
function draw(d: Draft, id: string, level: Level, input: Common, placement: DrawPlacement): BimElement {
  const eid = fresh(d, id);
  if (input.sectionHole !== undefined && (input.sectionOutline === undefined || (input.kind !== "beam" && input.kind !== "column"))) refuse("invalid_value", `A section void goes with a beam's or column's own section outline: give sectionOutline with it, on a beam or a column`, [eid]);
  if (input.sectionOutline !== undefined && input.kind !== "beam" && input.kind !== "column") refuse("invalid_value", `Only a beam or a column takes a section outline; leave sectionOutline out of ${article(words(input.kind)).toLowerCase()}`, [eid]);
  if (input.depthMeasured !== undefined && input.kind !== "beam") refuse("invalid_value", `Only a beam's depth can be measured square to it or vertically; leave depthMeasured out of ${article(words(input.kind)).toLowerCase()}`, [eid]);
  if (input.depthMeasured === "square" && !peerReads(BEAMS_DEPTH_SQUARE_FEATURE)) refuse("invalid_value", SQUARE_DEPTH_OLDER_PEER, [eid]);
  if ((input.startCutDeg !== undefined || input.endCutDeg !== undefined) && input.kind !== "beam") refuse("invalid_value", `Only a beam takes plan end cuts; leave startCutDeg and endCutDeg out of ${article(words(input.kind)).toLowerCase()}`, [eid]);
  const startCutDeg = roundBeamEndCutDeg(input.startCutDeg);
  const endCutDeg = roundBeamEndCutDeg(input.endCutDeg);
  if ((startCutDeg !== undefined || endCutDeg !== undefined) && !peerReads(BEAMS_END_CUTS_FEATURE)) {
    refuse("invalid_value", "Beam plan end cuts require every connected peer to support beams:end_cuts. Nothing changed.", [eid]);
  }
  const type = typeFor(d, input.typeId, input.kind);
  if (input.classId !== undefined) checkClassId(input.classId, input.kind);
  const base = { id: eid, version: 0, authoredRev: {} };
  const core = {
    ...(input.classId !== undefined ? { classId: input.classId } : {}),
    ...(type ? { typeId: type.id } : {}),
    ...(input.values && Object.keys(input.values).length > 0 ? { values: input.values as Readonly<Record<string, ParamValue>> } : {}),
  };
  // A type's drawn size (whether a custom element_type or a starter) fills what the command leaves out.
  const size = { ...elementTypeSize(type), ...input.size };
  let el: BimElement;
  const face = DRAWN[input.kind] === undefined ? kindRowOf(input.kind)?.create : undefined;
  if ((input.topSurface || input.baseSurface) && (face || placement.kind !== "line")) refuse("invalid_value", `${article(words(input.kind))} keeps no height of its own here, so its top and base can't follow a surface; leave them out`);
  if (input.baseOffsetMm !== undefined && (face || !OFFSET_KINDS.has(input.kind))) refuse("invalid_value", `${article(words(input.kind))} keeps no height, so its base can't be raised off its level; leave the base offset out`);
  if (input.endOffsetMm !== undefined && (face || input.kind !== "beam")) refuse("invalid_value", `Only a beam slopes from one end to the other; ${article(words(input.kind)).toLowerCase()} takes no end offset, so leave it out`);
  if (placement.kind === "area" && placement.slope && (face || input.kind !== "slab")) refuse("invalid_value", `Only a floor takes a slope here; ${article(words(input.kind)).toLowerCase()} is drawn level, so leave the slope out`);
  if (placement.kind === "polyline" && !peerReads(ELEMENTS_CREATE_POLYLINE_FEATURE)) refuse("invalid_value", `${article(words(input.kind))} can't be drawn along a path of points yet: the model server this model is open on is an older version. Try again once the server is updated`);
  if (face) {
    if (input.topLevelId !== undefined) refuse("invalid_value", `${article(words(input.kind))}'s top is set by the add-on that defines it, not a top level here; leave the top level out`);
    if (placement.kind === "area" && placement.spanDirectionDeg !== undefined) refuse("invalid_value", "This add-on accepts only plan geometry here. Draw its outline and omit the span direction", [eid]);
    const made = face.make(
      {
        id: eid,
        levelId: level.id,
        placement: checkedKindPlacement(placement, eid),
        ...(type ? { typeId: type.id } : {}),
        ...(input.values ? { values: input.values } : {}),
        // A kind that takes shared types draws at its type's size unless the command gives its own.
        ...(kindRowOf(input.kind)?.applyTypeSize && Object.keys(size).length > 0 ? { size } : input.size ? { size: input.size } : {}),
        ...(input.label !== undefined ? { label: input.label } : {}),
      },
      d.working,
      (id, span) => d.reader.trackPlacementRead(asElementId(id), span),
    );
    if ("refused" in made) refuse("invalid_value", made.refused);
    if (made.kind !== input.kind) refuse("invalid_value", `The add-on that defines ${words(input.kind).toLowerCase()}s made a ${made.kind.replace(/_/g, " ")} instead; nothing was drawn`);
    el = { ...made, id: eid, version: 0, authoredRev: {} };
  } else if (placement.kind === "line") {
    const start = roundVec(placement.start);
    const end = roundVec(placement.end);
    if (sameVec(start, end)) refuse("invalid_value", `${article(words(input.kind))} would start and end at the same point; click two different points`);
    checkSurfaceBindings(d.reader, input.kind, article(words(input.kind)), eid, {
      ...(input.topLevelId !== undefined ? { topLevelId: input.topLevelId } : {}),
      ...(input.topSurface ? { topSurface: toBinding(input.topSurface) } : {}),
      ...(input.baseSurface ? { baseSurface: toBinding(input.baseSurface) } : {}),
    });
    if (input.topSurface && input.size?.heightMm !== undefined) refuse("invalid_value", "Give either a height or the surface the top runs to, not both");
    if (input.baseOffsetMm !== undefined && input.baseSurface) refuse("invalid_value", "A base on the floor under it carries its own offset; give the offset there, not as a base offset");
    if (input.endOffsetMm !== undefined && input.baseSurface) refuse("invalid_value", "A base on the floor under it takes its heights from that floor; leave the end offset out");
    if (input.kind === "beam") checkBeamSlope(d, start, end, input.baseOffsetMm ?? 0, input.endOffsetMm ?? input.baseOffsetMm ?? 0);
    const top = topLevelFor(d, level, input);
    const p = linePlacement(level, start, end, top, input);
    const tiedHeight = top ? tiedHeightMm({ ...p, topLevelId: top.level.id, ...(top.offsetMm ? { topOffsetMm: top.offsetMm } : {}) }, (lid) => (lid === level.id ? level.elevationMm : lid === top.level.id ? top.level.elevationMm : null)) : null;
    switch (input.kind) {
      case "wall": {
        const wall: Wall = { ...base, ...core, kind: "wall", start, end, thickness: size.thicknessMm ?? DEFAULTS.wallThicknessMm, height: tiedHeight ?? size.heightMm ?? DEFAULTS.wallHeightMm, wallType: type?.name ?? "Wall", placement: p };
        el = finished(wall, level);
        break;
      }
      case "beam": {
        const outline = checkedSectionOutline(d, input, size, eid);
        const beam: Beam = {
          ...base,
          ...core,
          kind: "beam",
          sectionName: type?.name ?? input.label ?? "Beam",
          start,
          end,
          ...(outline ? { widthMm: outline.widthMm, depthMm: outline.depthMm, sectionOutline: outline.points, ...(outline.hole ? { sectionHole: outline.hole } : {}) } : {}),
          ...(!outline && size.widthMm !== undefined ? { widthMm: size.widthMm } : {}),
          ...(!outline && size.depthMm !== undefined ? { depthMm: size.depthMm } : {}),
          ...(input.depthMeasured === "square" ? { depthMeasured: "square" } : {}),
          ...(startCutDeg !== undefined ? { startCutDeg } : {}),
          ...(endCutDeg !== undefined ? { endCutDeg } : {}),
          placement: p,
        };
        if (startCutDeg !== undefined || endCutDeg !== undefined) {
          const cutProblem = beamEndCutProblem(beam, d.working, startCutDeg, endCutDeg);
          if (cutProblem) refuse("invalid_value", cutProblem, [eid]);
        }
        el = finished(beam, level);
        break;
      }
      case "grid": {
        const grid: GridLine = { ...base, ...core, kind: "grid", label: gridLabelFor(d, input.label, gridAxisFamily(start, end) === "U" ? "numbers" : "letters"), start, end, placement: p };
        el = finished(grid, level);
        break;
      }
      default: {
        if (input.values !== undefined) refuse("invalid_value", "A reference plane takes no values; leave them out");
        const plane: ReferencePlane = { ...base, kind: "reference_plane", levelId: level.id, start, end, ...(input.label !== undefined ? { name: input.label } : {}) };
        el = plane;
      }
    }
  } else if (placement.kind === "arc") {
    if (!peerReads(GRIDS_ARC_FEATURE)) refuse("invalid_value", ARC_GRID_OLDER_SERVER);
    const problem = gridArcProblem(placement, unitSystemOf(d.reader.model));
    if (problem) refuse("invalid_value", problem, [eid]);
    topLevelFor(d, level, input);
    const p = gridArcPlacement(level.id, placement);
    const grid: GridLine = { ...base, ...core, kind: "grid", label: gridLabelFor(d, input.label, "letters"), start: p.start, end: pathEnd(p), placement: p };
    el = finished(grid, level);
  } else if (placement.kind === "polyline") {
    refuse("unsupported_geometry", `${article(words(input.kind))} isn't drawn along a polyline`);
  } else if (placement.kind === "area") {
    topLevelFor(d, level, input);
    const outline = placement.outline.map(roundVec);
    const holes = (placement.holes ?? []).map((h) => h.map(roundVec));
    const p: GeometricPlacement = {
      kind: "area",
      levelId: level.id,
      outline,
      ...(holes.length > 0 ? { holes } : {}),
      offsetMm: input.baseOffsetMm ?? 0,
      vertical: "top",
      ...(placement.spanDirectionDeg !== undefined ? { spanDirectionDeg: placement.spanDirectionDeg } : {}),
      ...(placement.slope && placement.slope.rise !== 0 ? { slope: checkedFloorSlope(placement.slope) } : {}),
    };
    if (outlineCrossesItself(outline)) refuse("invalid_value", FLOOR_CROSSES_ITSELF, [eid]);
    if (areaOf(p).planAreaMm2 <= 0) refuse("invalid_value", `${article(words(input.kind))}'s outline, less its holes, has no area; click at least three corners that enclose something`);
    const holeProblem = areaHolesProblem(outline, holes);
    if (holeProblem) refuse("invalid_value", `${article(words(input.kind))}'s ${holeProblem}`, [eid]);
    const slab: Slab = { ...base, ...core, kind: "slab", outline, thickness: size.thicknessMm ?? DEFAULTS.slabThicknessMm, placement: p };
    el = finished(slab, level);
  } else if (input.kind === "component") {
    topLevelFor(d, level, input);
    const position = roundVec(placement.position);
    const rotationDeg = placement.rotationDeg ?? 0;
    const p: PointPlacement = { kind: "point", levelId: level.id, position, offsetMm: input.baseOffsetMm ?? 0, rotationDeg };
    const category = input.category ?? "furniture";
    const ownHeightMm = keepsOwnHeight(category) ? size.heightMm : undefined;
    const height = ownHeightMm !== undefined ? roundedComponentHeightMm(ownHeightMm) : null;
    if (ownHeightMm !== undefined && height === null) refuse("invalid_value", componentHeightRefusal(article(words(input.kind)), ownHeightMm, unitSystemOf(d.reader.model)), [eid]);
    const component: Component = {
      ...base,
      ...core,
      kind: "component",
      category,
      typeName: type?.name ?? input.label ?? "Component",
      position,
      size: { x: size.widthMm ?? DEFAULTS.columnSizeMm, y: size.depthMm ?? size.widthMm ?? DEFAULTS.columnSizeMm },
      rotationDeg,
      // Furniture and casework: its own height, or its type's; none keeps the category's height. Another category's height is not read, as before.
      ...(height !== null ? { height } : {}),
      placement: p,
    };
    el = finished(component, level);
  } else {
    const position = roundVec(placement.position);
    const top = topLevelFor(d, level, input);
    const p: PointPlacement = {
      kind: "point",
      levelId: level.id,
      position,
      offsetMm: input.baseOffsetMm ?? 0,
      rotationDeg: placement.rotationDeg ?? 0,
      ...(top?.stored ? { topLevelId: top.level.id, ...(top.offsetMm ? { topOffsetMm: top.offsetMm } : {}) } : {}),
    };
    const tiedHeight = top ? tiedHeightMm({ ...p, topLevelId: top.level.id, ...(top.offsetMm ? { topOffsetMm: top.offsetMm } : {}) }, (lid) => (lid === level.id ? level.elevationMm : lid === top.level.id ? top.level.elevationMm : null)) : null;
    const resolvedHeight = tiedHeight ?? (size.heightMm !== undefined ? Math.round(size.heightMm * 10) / 10 : undefined);
    const outline = checkedSectionOutline(d, input, size, eid);
    const column: Column = {
      ...base,
      ...core,
      kind: "column",
      material: input.material ?? DEFAULTS.columnMaterial,
      position,
      size: outline ? { x: outline.widthMm, y: outline.depthMm } : { x: size.widthMm ?? DEFAULTS.columnSizeMm, y: size.depthMm ?? size.widthMm ?? DEFAULTS.columnSizeMm },
      ...(outline ? { sectionOutline: outline.points, ...(outline.hole ? { sectionHole: outline.hole } : {}) } : {}),
      ...(resolvedHeight !== undefined ? { height: resolvedHeight } : {}),
      placement: p,
    };
    el = finished(column, level);
  }
  if ((el.kind === "beam" || el.kind === "column") && el.sectionOutline) {
    const wrong = incompatibleSection(el, d.working);
    if (wrong) refuse("invalid_value", `The section outline does not match ${wrong.name}. Use its catalogue profile or omit the section name to draw a custom shape.`, [eid]);
  }
  el = completeDrawn(d, el);
  d.working[eid] = el;
  d.touched.push(eid);
  return el;
}

/**
 * What the add-ons in force finish on a drawn element (`kernel.element_completion`): a type to name, or one to add in
 * this same edit, and values it lacks. What the drawing gave is kept. Skipped on a server that doesn't store types.
 */
function completeDrawn(d: Draft, el: BimElement): BimElement {
  let out = el;
  for (const row of elementCompletionRows()) {
    if (!row.applies(out)) continue;
    const done = row.complete({ elements: d.reader.model.elements, added: d.completed }, out);
    if (!done) continue;
    const { type, values } = done;
    if (type !== undefined && isCoreElement(out) && out.typeId === undefined && peerReads(ELEMENT_TYPES_FEATURE)) {
      // Reserve the instance id even though the draft does not contain it yet.
      // A proposed new record must never attach this instance to an unrelated record.
      const id = typeof type === "string" ? type : type.id;
      if (id === out.id) refuse("already_exists", "The type and its instance need different ids", [out.id]);
      if (typeof type !== "string") {
        fresh(d, id);
        const record = completionTypeRecord(type);
        d.working[record.id] = record;
        d.touched.push(record.id);
        d.completed.push(record);
        d.notes.push(`Added the type ${record.name} for ${out.id}`);
      }
      // Use the same kind check and tracked read as a type selected in the command.
      const assigned = typeFor(d, id, out.kind);
      if (assigned) out = { ...out, typeId: assigned.id } as BimElement;
    }
    if (values && isCoreElement(out)) {
      const own = (out as { values?: Readonly<Record<string, ParamValue>> }).values ?? {};
      const missing = Object.entries(values).filter(([key]) => !(key in own));
      if (missing.length > 0) out = { ...out, values: { ...own, ...Object.fromEntries(missing) } } as BimElement;
    }
  }
  return out;
}

// Preserve Math.round's tie toward +infinity on the section's 0.01 mm grid. At a half step
// inch conversion can place +66.675 just below the tie, shrinking a 133.35 mm bore on both sides.
function sectionCoordinate(mm: number): number {
  const scaled = mm * 100;
  return Math.round(scaled + 2 * Number.EPSILON * Math.abs(scaled)) / 100;
}

function sectionPoint(q: SectionPoint): SectionPoint {
  return { x: sectionCoordinate(q.x), y: sectionCoordinate(q.y) };
}

/**
 * A beam's or column's own section outline as it will be stored (counterclockwise, rounded to 0.01 mm) with its box,
 * or null when none is given. Refused on any other kind, when it isn't one simple outline, or when a stated width or
 * depth isn't its box.
 */
function checkedSectionOutline(d: Draft, input: Common, size: { readonly widthMm?: number; readonly depthMm?: number }, eid: ElementId): { readonly points: readonly SectionPoint[]; readonly hole?: readonly SectionPoint[]; readonly widthMm: number; readonly depthMm: number } | null {
  if (input.sectionOutline === undefined) return null;
  const points = counterClockwise(input.sectionOutline.map(sectionPoint));
  const problem = sectionOutlineProblem(points);
  if (problem) refuse("invalid_value", `${article(words(input.kind))}'s ${problem.replace(/^a /, "")}`, [eid]);
  const box = sectionOutlineBox(points);
  const widthMm = sectionCoordinate(box.width);
  const depthMm = sectionCoordinate(box.depth);
  for (const [stated, own, what] of [[size.widthMm, widthMm, "width"], [size.depthMm, depthMm, "depth"]] as const) {
    if (stated !== undefined && Math.abs(stated - own) > SECTION_BOX_MATCH_MM) refuse("invalid_value", `The section outline is ${lengthText(own, unitSystemOf(d.reader.model))} in ${what}, not the ${lengthText(stated, unitSystemOf(d.reader.model))} given; leave size out and the outline sets it`, [eid]);
  }
  if (input.sectionHole === undefined) return { points, widthMm, depthMm };
  const hole = counterClockwise(input.sectionHole.map(sectionPoint));
  const holeProblem = sectionHoleProblem(points, hole);
  if (holeProblem) refuse("invalid_value", `${article(words(input.kind))}'s section void is not valid: ${holeProblem}`, [eid]);
  return { points, hole, widthMm, depthMm };
}

/** Tags and schedules read a wall's mark. Keep its type name separate and resolve the mark once per run. */
function withWallMark(input: Common): Common {
  if (input.kind !== "wall" || input.label === undefined) return input;
  const value = input.values?.["mark"];
  const mark = typeof value === "string" ? value.trim() : value;
  if (mark !== undefined && mark !== "" && mark !== input.label) {
    refuse("invalid_value", `The wall's label is "${input.label}" and its mark is "${String(mark)}". Give just one or use the same text for both`);
  }
  if (mark === undefined && input.values && Object.keys(input.values).length >= MAX_DRAW_VALUES) {
    refuse("invalid_value", `A wall holds at most ${MAX_DRAW_VALUES} values including its mark. Leave room for the label or set the mark in values`);
  }
  return { ...input, values: { ...input.values, mark: input.label } };
}

function createOne(d: Draft, c: CreateElement): string {
  drawnAs(c.kind, c.placement.kind);
  gate(c.kind);
  checkValueLengths(c.kind, c.values);
  checkGlazing(d, c.values);
  const level = levelOf(d, c.levelId, c.kind);
  const el = draw(d, c.elementId, level, withWallMark(c), c.placement);
  return `Drew ${el.kind === "grid" ? `grid line ${el.label}` : `${words(c.kind).toLowerCase()} ${el.id}`} on ${level.name}`;
}

/**
 * A chain's ids are `<idPrefix>-1` … `<idPrefix>-<n>`. Refuse, before anything
 * is drawn, a prefix whose longest id in this batch would pass the element-id
 * limit, naming the longest prefix this batch allows. Ids are never cut short.
 */
function chainIdsFit(idPrefix: string, n: number, word: string): void {
  const suffix = `-${n}`;
  const longest = idPrefix.length + suffix.length;
  if (longest <= ELEMENT_ID_MAX_LENGTH) return;
  const whose = n === 1 ? `the ${word.toLowerCase()}` : `the last of the ${plural(n, word)}`;
  refuse(
    "invalid_value",
    `The id prefix is ${idPrefix.length} characters, so ${whose} would get an id of ${longest} characters (the prefix, then "${suffix}"); an element id holds at most ${ELEMENT_ID_MAX_LENGTH}. Use a prefix of ${ELEMENT_ID_MAX_LENGTH - suffix.length} characters or fewer`,
  );
}

function createChain(d: Draft, c: CreateElements): string {
  drawnAs(c.kind, "chain");
  gate(c.kind);
  checkValueLengths(c.kind, c.values);
  checkGlazing(d, c.values);
  const level = levelOf(d, c.levelId, c.kind);
  const corners = c.points.map(roundVec);
  const n = c.closed ? corners.length : corners.length - 1;
  if (c.closed && corners.length < 3) refuse("invalid_value", "A closed chain needs at least three corners");
  chainIdsFit(c.idPrefix, n, words(c.kind));
  if (c.closed && corners.length > 0 && sameVec(corners[0] as Vec2, corners[corners.length - 1] as Vec2)) refuse("invalid_value", "The last corner is the first one again; leave it out and close the chain instead");
  if (c.endOffsetMm !== undefined) refuse("invalid_value", "Beams in a chain share their ends, so one end offset can't slope them all; draw each sloped beam on its own");
  if (c.kind === "grid" && c.label !== undefined) refuse("invalid_value", "Grid lines in a chain take the next labels by themselves; leave the label out, or draw the grid line on its own");
  const input = withWallMark(c);
  for (let i = 0; i < n; i++) {
    const start = corners[i] as Vec2;
    const end = corners[(i + 1) % corners.length] as Vec2;
    if (sameVec(start, end)) refuse("invalid_value", `Corners ${i + 1} and ${(i + 1) % corners.length + 1} are the same point; each ${words(c.kind).toLowerCase()} needs two different points`);
    draw(d, `${c.idPrefix}-${i + 1}`, level, input, { kind: "line", start, end });
  }
  return `Drew ${plural(n, words(c.kind))} on ${level.name}${c.closed ? ", closed" : ""}`;
}

/** Openings that may overlap still each have to cut some wall of their own. */
function refuseNeedless(what: string, profile: readonly Vec2[], other: Opening, its: readonly Vec2[]): void {
  const name = other.mark ? `opening ${other.mark}` : "the opening already there";
  if (profileCovers(its, profile)) refuse("invalid_value", `The ${what} would lie wholly inside ${name}, so it would cut no wall of its own. Leave it out, or make it reach past ${name}`, [other.id]);
  if (profileCovers(profile, its)) refuse("invalid_value", `The ${what} would take in the whole of ${name}, which would then cut no wall of its own. Remove ${name} first, or make this one smaller`, [other.id]);
}

type HoleSpan = Pick<ReturnType<typeof openingHoleSpan>, "a" | "b" | "lo" | "hi">;

/**
 * Why a hole right through a wall can't go where a door or window is, and only the places it does fit: over the
 * door's head, or to one side of it. A hole as long as the wall fits on neither side, so moving it along is no answer.
 */
function openingOverDoorWords(hole: HoleSpan, door: HoleSpan, doorName: string, len: number, hostHeightMm: number | null, units: UnitSystem): string {
  const [wide, high] = [hole.b - hole.a, hole.hi - hole.lo];
  const ways = [
    ...(hostHeightMm === null || door.hi + high <= hostHeightMm + 0.5 ? [`start it at the head, ${lengthText(door.hi, units, { round: "up" })} above the wall's foot, or higher`] : []),
    ...(Math.max(door.a, len - door.b) >= wide ? ["move it along the wall"] : []),
    "cut a recess part way into one face, around the whole of it",
  ];
  return `The opening would cut away the wall that holds ${doorName}. To keep both, ${ways.join(", or ")}`;
}

function createHosted(d: Draft, c: CreateHosted): string {
  if (c.kind !== "opening") {
    const row = kindRowOf(c.kind);
    if (!row) refuse("invalid_value", `There is no "${c.kind}" kind in this model`);
    refuse("invalid_value", `${row.label}s aren't hosted in another element; draw one with create_element`);
  }
  const openingType = c.openingType;
  if (openingType === undefined) refuse("invalid_value", "Say what the opening is: a door or a window");
  const what = openingType.replace(/_/g, " ");
  gate(c.kind);
  checkGlazing(d, c.values);
  // Track an existing host even when the draft already contains it.
  const hostId = asElementId(c.hostId);
  const previous = d.reader.find(hostId);
  const host = d.working[hostId] ?? previous;
  const line = host ? hostLineOf(host, d.working) : null;
  if (!host || !line) refuse(host ? "wrong_kind" : "element_not_found", `${article(what)} needs a wall to sit in; click a wall`, host ? [host.id] : []);
  const type = typeFor(d, c.typeId, "opening", openingType);
  const typeSize = elementTypeSize(type);
  const width = c.size?.widthMm ?? typeSize?.widthMm;
  if (width === undefined) refuse("invalid_value", `Give the ${what}'s width`);
  const len = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
  const units = unitSystemOf(d.reader.model);
  const s = openingStationInWall(c.s, width, len);
  if (s === null) refuse("invalid_value", `The ${what} is ${lengthText(width, units)} wide and doesn't fit there: the wall is ${lengthText(len, units)} long. Move it along the wall or make it narrower`, [host.id]);
  const values: Record<string, ParamValue> = { ...(c.values ?? {}) };
  if (c.side === -1) values["host.side"] = -1;
  const height = c.size?.heightMm ?? typeSize?.heightMm ?? (openingType === "window" ? 1219 : 2134);
  // If it inherits a sill, include that type in the command's read set.
  if (type && values[OPENING_SILL_KEY] === undefined) d.reader.find(type.id);
  const arrangeWhy = openingArrangementProblem(what, openingType, values);
  if (arrangeWhy) refuse("invalid_value", arrangeWhy, [host.id]);
  const source = { kind: "opening", openingType, ...(type ? { typeId: type.id } : {}), values };
  const { sillMm: newLo, problem } = openingWallFit(
    source,
    d.working,
    { what, heightMm: height, hostName: `${words(host.kind).toLowerCase()} ${host.id}`, hostHeightMm: host.kind === "wall" ? host.height : null, units, rejectNonLengthSill: true },
  );
  if (problem) refuse("invalid_value", problem, [host.id]);
  // The hole around it, when the values give one: a length of 0 or more on each side, inside the wall.
  const cutWhy = openingCutValuesProblem(what, values);
  if (cutWhy) refuse("invalid_value", cutWhy, [host.id]);
  const cut = openingCutOf(source, d.working);
  const hole = { a: s - width / 2 - cut.start, b: s + width / 2 + cut.end, lo: newLo - cut.below, hi: newLo + height + cut.above };
  const holeWhy = openingHoleProblem(what, hole, len, units);
  if (holeWhy) refuse("invalid_value", holeWhy, [host.id]);
  const eid = fresh(d, c.elementId);
  const opening: Opening = {
    id: eid,
    version: 0,
    authoredRev: {},
    ...(host.partition ? { partition: host.partition } : {}),
    kind: "opening",
    openingType,
    mark: c.mark ?? "",
    hostId: host.id,
    offset: s,
    width,
    height,
    position: roundVec({ x: line.start.x + ((line.end.x - line.start.x) * s) / len, y: line.start.y + ((line.end.y - line.start.y) * s) / len }),
    ...(type ? { typeId: type.id } : {}),
    ...(Object.keys(values).length > 0 ? { values } : {}),
  };
  const combined: Opening[] = [];
  for (const id of hostedIds(d.reader.model.elements, host.id)) {
    const other = d.reader.model.elements[id];
    if (other?.kind !== "opening") continue;
    const o = openingHoleSpan(other, d.reader.model.elements);
    if (!openingHolesOverlap(hole, o)) continue;
    // New openings are stamped with the active phase after creation.
    const org = organizationOf(d.reader.model);
    if (!phasesCoexist(org, { ...opening, phaseCreated: org.activePhaseId }, other)) continue;
    if (openingType === "opening" && (other.openingType === "door" || other.openingType === "window"))
      refuse("invalid_value", openingOverDoorWords(hole, o, openingNameOf(other), len, host.kind === "wall" ? host.height : null, units), [other.id]);
    if (openingsCombine(source, other)) {
      combined.push(other);
      continue;
    }
    refuse("invalid_value", `The ${what} would overlap ${other.mark ? `${other.openingType.replace(/_/g, " ")} ${other.mark}` : `the ${other.openingType.replace(/_/g, " ")} already there`} in this wall; move it along the wall`, [other.id]);
  }
  const profile = OPENING_VOID_ROW.voidOf(opening, host, d.working)?.profile;
  for (const other of combined) {
    const its = OPENING_VOID_ROW.voidOf(other, host, d.working)?.profile;
    if (profile && its) refuseNeedless(what, profile, other, its);
  }
  // Its head past the wall's own top there, which may be sloped along its length or across its thickness.
  if (host.kind === "wall") {
    const cutVoid = OPENING_VOID_ROW.voidOf(opening, host, d.working);
    if (cutVoid && voidAboveWallTop(host, cutVoid)) {
      if (openingRunsPastTop(opening)) {
        d.notes.push(`It runs past the top of ${words(host.kind).toLowerCase()} ${host.id}, so only the wall below is cut. The wall's top edge is cut through there: check what sits on it, and its fire rating if it has one`);
      } else {
        refuse("invalid_value", `The ${what} would reach above the top of ${words(host.kind).toLowerCase()} ${host.id}; lower the sill or make the ${what} shorter`, [host.id]);
      }
    }
  }
  const upgraded = upgradeToElementCore(opening);
  d.working[eid] = { ...(upgraded.kind === "opening" ? upgraded : opening), schemaVersion: currentSchemaVersion("opening") };
  d.touched.push(eid);
  return `Put ${what} ${c.mark || eid} in ${words(host.kind).toLowerCase()} ${host.id}`;
}

export function isCreateCommand(command: { readonly type: string }): command is CreateCommand {
  return CREATE_COMMAND_TYPES.includes(command.type);
}

export function executeCreateCommand(reader: TrackedReader, working: Record<string, BimElement>, command: CreateCommand): ExecuteResult {
  const d: Draft = { reader, working, touched: [], gridLabels: [], notes: [], completed: [] };
  const summary = command.type === "create_element" ? createOne(d, command) : command.type === "create_elements" ? createChain(d, command) : createHosted(d, command);
  return finish(reader, working, d.touched, [], () => [], { summary: [summary, ...d.notes] });
}
