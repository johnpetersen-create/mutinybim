import { isReadonlyArray } from "./is-readonly-array";
import type { DetailSource } from "./annotation/detail-source";
import type { LengthLabel } from "./length-label";
import type { DimSpec, TagSpec } from "./annotation/annotations";
import { DRAFTING_CATEGORIES, type BattSpec, type ComponentPlacement, type DraftingCategory, type LineStyle, type RegionFill } from "./annotation/detailing";
import type { SheetFigureSpec } from "./annotation/figures";
import type { SheetMarkupSpec } from "./annotation/markups";
import type { RichTextNote } from "./annotation/rich-text";
import type { ChartDefinition } from "./charts/definition";
import type { DiagramDefinition } from "./diagrams/definition";
import type { FieldBlockSpec } from "./blocks/types";
import type { Discipline, ElementId, ModelElementBase, Partition, Vec2, ViewElement, BimElement } from "./types";
import type { CropBox3d, View3dCamera, WalkCourse, WalkPhoto } from "./view3d";
import type { WalkProfile } from "./walk/body";
import type { WalkGame } from "./walk/game";
import type { ViewAtmosphere } from "./view-atmosphere";
import type { Flythrough } from "./flythrough";
import type { FormScheduleDefinition } from "./schedules/forms/types";
import type { ScheduleDefinition, ScheduleDefinitionV2 } from "./schedules/definition";
import type { CategoryOverrides } from "./categories/types";
import type { ViewGraphicsHints } from "./layout/view-graphics-point";
import type { ViewInstallStatusFilter } from "./construction/install-status-filter";
import type { GridHeadSettings } from "./annotation/grid-heads";
import type { TitleBlockRow } from "./drawing/title-block-definition";

/**
 * Views, sheets and the drawing-only content placed on them. These are model
 * elements like any other (stable ids, versions, authored revisions), so they
 * sync, conflict and undo through the same changesets as the network.
 *
 * Coordinates: views and detail-view drafting are in model millimetres (plan
 * x east, y north). Sheet content (viewport centres and sizes, sheet notes)
 * is in paper millimetres, origin top-left, y down.
 */

export type ViewType = "floor_plan" | "ceiling_plan" | "section" | "elevation" | "three_d" | "schedule" | "detail" | "profile" | "chart";

/**
 * Whether a view of each type may be on several sheets at once. A drawing that
 * callouts and section marks refer to may not: its number and sheet would no
 * longer be one answer. Before a type is turned on, check what reads
 * `viewPlacement` for it.
 */
export const MAY_BE_ON_SEVERAL_SHEETS: Readonly<Record<ViewType, boolean>> = {
  floor_plan: false,
  ceiling_plan: false,
  section: false,
  elevation: false,
  three_d: false,
  detail: false,
  profile: false,
  schedule: false,
  chart: true,
};

/** Peers that keep a view's placement on each of several sheets. */
export const VIEW_PLACEMENTS_FEATURE = "views:placements";

/** Peers that store and render station-elevation profile views with differential horizontal/vertical scales. */
export const VIEW_PROFILE_FEATURE = "views:profile";
/** Older profile readers require text in every band cell. */
export const PROFILE_BAND_ELEVATION_FEATURE = "views:profile-band-elevation";

/** A polyline series plotted on a profile view (existing grade, proposed grade, or overlay curve). */
export interface ProfileSeries {
  readonly id: string;
  readonly label: string;
  readonly points: readonly { readonly stationMm: number; readonly elevationMm: number }[];
  readonly style?: "solid" | "dashed" | "halftone";
  readonly pen?: LineWeight;
}

/** A vertical shaft or node marker plotted at a station on a profile view. */
export interface ProfileStructureMarker {
  readonly id: string;
  readonly label: string;
  readonly stationMm: number;
  readonly topMm: number;
  readonly bottomMm: number;
  readonly widthMm?: number;
  readonly inverts?: readonly { readonly label: string; readonly elevationMm: number }[];
}

/** A sloped run segment plotted between two stations on a profile view (drawn with crown and invert lines). */
export interface ProfileRunSegment {
  readonly id: string;
  readonly label?: string;
  readonly startStationMm: number;
  readonly startInvertMm: number;
  readonly endStationMm: number;
  readonly endInvertMm: number;
  readonly diameterMm: number;
  readonly slopeLabel?: string;
}

/** A transverse crossing run shown as a vertically exaggerated ellipse on a profile view. */
export interface ProfileCrossingMarker {
  readonly id: string;
  readonly label: string;
  readonly stationMm: number;
  readonly elevationMm: number;
  readonly diameterMm: number;
}

/** One horizontal tabular data band printed beneath a profile view's station axis. */
export interface ProfileBandRow {
  readonly label: string;
  /** Use an elevation for a measured ordinate so changing project units also updates the band. */
  readonly values: readonly (
    | { readonly stationMm: number; readonly text: string; readonly elevationMm?: never }
    | { readonly stationMm: number; readonly elevationMm: number; readonly text?: never }
  )[];
}

/** Configuration and plotted data for a station-elevation profile view with differential H:V scaling. */
export interface ProfileViewSpec {
  readonly horizontalScale: number;
  readonly verticalScale: number;
  readonly startStationMm: number;
  readonly endStationMm: number;
  readonly minElevationMm: number;
  readonly maxElevationMm: number;
  readonly stationMajorStepMm?: number;
  readonly elevationMajorStepMm?: number;
  /** Stationing and elevation units. On a model the model's units decide: a style from the other system reads as its pair (`profileStationStyle`). */
  readonly stationStyle?: "us_feet" | "metric";
  readonly alignmentId?: string;
  readonly series?: readonly ProfileSeries[];
  readonly structures?: readonly ProfileStructureMarker[];
  readonly runs?: readonly ProfileRunSegment[];
  readonly crossings?: readonly ProfileCrossingMarker[];
  readonly bands?: readonly ProfileBandRow[];
}

/** Vertical orthographic views (sections and elevations share the same projection plane and far clip). */
export function isVerticalView(viewType: ViewType): boolean {
  return viewType === "section" || viewType === "elevation";
}

/** Categories a view can switch off. Linked models are switched per reference in `references`. */
export const VIEW_CATEGORIES = ["duct", "duct_fitting", "pipe", "air_terminal", "equipment", "walls", "doors_windows", "rooms", "grids", "structure", "tags", "dimensions", "electrical_devices", "lighting_fixtures", "electrical_equipment", "insulation", "opening_tags", "run_labels", "part_marks", "space_labels", "explicit_tags", "load_point"] as const;
export type ViewCategory = (typeof VIEW_CATEGORIES)[number];

/**
 * Granular view-level annotation and run-graphics visibility toggles accepted by `hideDrafting`.
 * Each maps directly onto one canonical `ViewCategory` in `view.props.hiddenCategories` so scripts,
 * view templates, and the editor's Visibility / Graphics dialog always share one source of truth:
 * - `"run_labels"` (alias `"pipe_labels"`) -> `"run_labels"`
 * - `"run_insulation"` -> `"insulation"` (hides run/fitting insulation graphics while keeping insulation in model & schedules)
 * - `"part_marks"` -> `"part_marks"`
 * - `"space_labels"` (alias `"room_labels"`) -> `"space_labels"`
 * - `"explicit_tags"` -> `"explicit_tags"` (hides explicit placed tags except room/space name tags)
 */
export const GRANULAR_HIDE_DRAFTING = ["run_labels", "run_insulation", "part_marks", "space_labels", "explicit_tags"] as const;
export type GranularHideDrafting = (typeof GRANULAR_HIDE_DRAFTING)[number];

/** Canonical `ViewCategory` backing each granular `hideDrafting` toggle. */
export const GRANULAR_HIDE_DRAFTING_CATEGORY: Readonly<Record<GranularHideDrafting, ViewCategory>> = {
  run_labels: "run_labels",
  run_insulation: "insulation",
  part_marks: "part_marks",
  space_labels: "space_labels",
  explicit_tags: "explicit_tags",
};

/** Set of the canonical `ViewCategory` ids managed by granular `hideDrafting` toggles. */
export const GRANULAR_HIDE_DRAFTING_CATEGORIES: ReadonlySet<ViewCategory> = new Set(Object.values(GRANULAR_HIDE_DRAFTING_CATEGORY));

/** Aliases accepted in `hideDrafting` lists and normalized onto canonical `GRANULAR_HIDE_DRAFTING` tokens. */
export const HIDE_DRAFTING_ALIASES: Readonly<Record<"pipe_labels" | "room_labels", GranularHideDrafting>> = {
  pipe_labels: "run_labels",
  room_labels: "space_labels",
};

/** Every token accepted by `hideDrafting` on views and view templates: classic `DRAFTING_CATEGORIES` plus granular tokens and aliases. */
export const HIDE_DRAFTING = [
  ...DRAFTING_CATEGORIES,
  ...GRANULAR_HIDE_DRAFTING,
  "pipe_labels",
  "room_labels",
] as const;
export type HideDrafting = (typeof HIDE_DRAFTING)[number];

const DRAFTING_CATEGORY_SET: ReadonlySet<string> = new Set(DRAFTING_CATEGORIES);
const GRANULAR_HIDE_DRAFTING_SET: ReadonlySet<string> = new Set(GRANULAR_HIDE_DRAFTING);

/** Partition a mixed `HideDrafting` list into canonical `DraftingCategory` items and granular `GranularHideDrafting` toggles. */
export function partitionHideDrafting(tokens: readonly HideDrafting[]): {
  readonly drafting: DraftingCategory[];
  readonly granular: GranularHideDrafting[];
  readonly categories: ViewCategory[];
} {
  const drafting: DraftingCategory[] = [];
  const granular: GranularHideDrafting[] = [];
  const categories: ViewCategory[] = [];
  for (const token of tokens) {
    if (DRAFTING_CATEGORY_SET.has(token)) {
      const d = token as DraftingCategory;
      if (!drafting.includes(d)) drafting.push(d);
    } else {
      const g = token in HIDE_DRAFTING_ALIASES ? HIDE_DRAFTING_ALIASES[token as keyof typeof HIDE_DRAFTING_ALIASES] : GRANULAR_HIDE_DRAFTING_SET.has(token) ? (token as GranularHideDrafting) : null;
      if (g && !granular.includes(g)) {
        granular.push(g);
        categories.push(GRANULAR_HIDE_DRAFTING_CATEGORY[g]);
      }
    }
  }
  return { drafting, granular, categories };
}

/** True when a view hides the canonical category backing a granular `hideDrafting` toggle (via `hiddenCategories` or `categoryOverrides`). */
export function hasHiddenDrafting(view: Pick<ViewElement, "props">, token: GranularHideDrafting): boolean {
  const cat = GRANULAR_HIDE_DRAFTING_CATEGORY[token];
  const ov = view.props?.categoryOverrides?.[cat];
  if (ov?.visible !== undefined) return ov.visible === false;
  return view.props?.hiddenCategories?.includes(cat) === true;
}

export type DetailLevel = "coarse" | "medium" | "fine";

/**
 * How a view draws model geometry. Wireframe: every edge, nothing hides
 * anything. Hidden line: edges behind nearer elements are removed (or dashed,
 * with hidden lines shown). Shaded: surfaces filled grey, nearer over farther,
 * no edges. Shaded with edges: both. Realistic: physically based materials,
 * ambient occlusion, sky lighting, and shadows in 3D (filled surfaces in 2D).
 */
export const VISUAL_STYLES = ["wireframe", "hidden_line", "shaded", "shaded_edges", "realistic"] as const;
export type VisualStyle = (typeof VISUAL_STYLES)[number];

/** A style that fills the surfaces it shows, rather than only drawing their edges. */
export const fillsFaces = (style: VisualStyle): boolean => style === "shaded" || style === "shaded_edges" || style === "realistic";

/** How a cut duct or pipe is filled in a section: an X across the shape, solid, or 45° hatch. */
export const CUT_PATTERNS = ["cross", "solid", "hatch"] as const;
export type CutPattern = (typeof CUT_PATTERNS)[number];

/** Sections and elevations: how cut walls, slabs and roofs are filled. `material`: each layer by its own material. */
export const CUT_FILLS = ["solid", "material"] as const;
export type CutFill = (typeof CUT_FILLS)[number];

/** Pen names, thinnest first (the sheet scene's pens). */
export const LINE_WEIGHTS = ["thin", "medium", "wide", "heavy"] as const;
export type LineWeight = (typeof LINE_WEIGHTS)[number];

/** A category's pens where it is cut and where it is seen beyond the cut. */
export interface CategoryLineWeights {
  readonly cut?: LineWeight;
  readonly projection?: LineWeight;
}

/** How one IFC category of a linked model shows in one view; absent fields follow the model's setting. */
export interface ReferenceCategoryDisplay {
  readonly visible?: boolean;
  readonly halftone?: boolean;
}

/** How one linked model shows in one view (`reference-display.ts` resolves the defaults). */
export interface ReferenceDisplay {
  readonly visible: boolean;
  readonly halftone: boolean;
  /** 3D: how see-through it draws, 0–90 %. Absent: 30 % for halftone architecture, else 0. */
  readonly transparencyPct?: number;
  /** Draw beneath the view's own work, greyed: screened linework on paper, faint in 3D. Absent: off. */
  readonly underlay?: boolean;
  /** Per IFC category ("IFCWALL", "IFCDOOR"…). It covers the classes that name the same thing (`ifc-display-class.ts`); one of those set on its own is an exception. Absent categories follow the model. */
  readonly categories?: Readonly<Record<string, ReferenceCategoryDisplay>>;
  /** Drawings: the pen for what the cut passes through (walls). Absent: wide. */
  readonly cutPen?: LineWeight;
  /** Drawings: the pen for what is seen below or beyond the cut (furniture, slab edges). Absent: thin. */
  readonly beyondPen?: LineWeight;
  /** Linked elements hidden in this view one by one, by IFC GlobalId (the rest of their category still draws). Stored only when peers advertise `views:linked_hidden_elements`. Absent: none. */
  readonly hiddenElements?: readonly string[];
}

/** A vertical cut: the line it cuts along, which side it looks at, and how far. */
export interface SectionCut {
  readonly start: Vec2;
  readonly end: Vec2;
  /**
   * +1 looks to the left of start→end, so `start` is at the drawing's left. -1 looks to the right, so `end` is.
   * The crop and the view's own notes measure from that left end (`seenCut`).
   */
  readonly direction: 1 | -1;
  /** How far beyond the cut line the section sees, in model mm. */
  readonly depthMm: number;
  /** Extra annotative extension of the section head past `start` along -axis (model mm; independent of cut range). */
  readonly headExtMm?: number;
  /** Extra annotative extension of the section tail past `end` along +axis (model mm; independent of cut range). */
  readonly tailExtMm?: number;
  /** Revit split/broken section line: hides the middle dash across the interior of the plan while keeping head & tail stubs. */
  readonly splitGap?: boolean;
  /** Optional explicit source plan view id this section/elevation references back to (overrides automatic sheet lookup). */
  readonly referencingViewId?: string;
  /** Show the mark only on its named source plan. Other visibility rules still apply. */
  readonly markOnSourceOnly?: boolean;
  /** Optional discipline ids of plans on which this section/elevation mark should appear, a parent covering its children (absent or `"all"`: all matching-level plans; empty: none). */
  readonly showInDisciplines?: readonly string[];
}

/** How a plan's upper view-range plane (`viewTopMm`) is anchored: relative to this level, relative to the next level above (Revit default for MEP plans), or unlimited. */
export const VIEW_TOP_REFS = ["associated_level", "level_above", "unlimited"] as const;
export type ViewTopRef = (typeof VIEW_TOP_REFS)[number];

/** Peers that store and evaluate level-relative view range (`viewTopRef`) and Project Browser view grouping/sorting (`browserGroup`, `sortOrder`). */
export const VIEW_RANGE_AND_BROWSER_FEATURE = "views:range_and_browser";

/** Peers that store and render reflected ceiling plan floor underlays (`ViewProps.showFloorUnderlay`). */
export const VIEW_FLOOR_UNDERLAY_FEATURE = "views:floor_underlay";

/** Peers that store and draw a floor plan's own equipment below its bottom (`ViewProps.equipmentBelowBottom`). */
export const VIEW_EQUIPMENT_BELOW_FEATURE = "views:equipment_below_bottom";

/** Peers that store and draw which other disciplines' members keep their automatic labels (`ViewProps.referenceLabels`). */
export const VIEW_REFERENCE_LABELS_FEATURE = "views:reference_labels";

/** Peers that store and draw a plan's site aerial/ortho imagery underlay (`ViewProps.siteImagery`). */
export const VIEW_SITE_IMAGERY_FEATURE = "views:site_imagery";

/** Sections and elevations can limit the plan marker independently of the geometry they show. */
export const VIEW_MARKER_LEVEL_FEATURE = "views:marker_level";

/** Peers that store and draw a plan's grid head settings (`ViewProps.gridHeads`: automatic jogs and hand-placed heads). */
export const VIEW_GRID_HEADS_FEATURE = "views:grid_heads";

/** Peers that store and draw cut walls, slabs and roofs by material (`ViewProps.cutFill`). */
export const VIEW_CUT_FILL_FEATURE = "views:cut_fill";

/** Peers that store a plan's part mark filter and leave the other parts unmarked (`ViewProps.partMarkFilter`). */
export const VIEW_PART_MARK_FILTER_FEATURE = "views:part_mark_filter";
/** How a plan prints a room's or space's own label: the number under the name, both on one line, or one of the two. */
export const ROOM_LABEL_FORMATS = ["two_lines", "one_line", "name_only", "number_only"] as const;
export type RoomLabelFormat = (typeof ROOM_LABEL_FORMATS)[number];
/** Peers that store how a plan prints its rooms' and spaces' names and numbers (`ViewProps.roomLabelFormat`). */
export const VIEW_ROOM_LABEL_FORMAT_FEATURE = "views:room_label_format";
/** Peers that store whether a plan prints a type mark on a part with no mark of its own (`ViewProps.typeMarkFallback`). */
export const VIEW_TYPE_MARK_FALLBACK_FEATURE = "views:type_mark_fallback";
/** Peers that store whether a plan hides section and elevation marks of views not placed on any sheet (`ViewProps.hideUnplacedMarks`). */
export const VIEW_HIDE_UNPLACED_MARKS_FEATURE = "views:hide_unplaced_marks";
/** Peers that store and draw what runs on past a section's cut inside the bodies it cuts (`ViewProps.embeddedBeyond`). */
export const VIEW_EMBEDDED_BEYOND_FEATURE = "views:embedded_beyond";
/** Peers that store a view's Show only and leave out the rest (`ViewProps.showOnlyDisciplines`). */
export const VIEW_SHOW_ONLY_FEATURE = "views:show_only_disciplines";

/** Peers that also store and draw a run's code off its pipe (`RunLabelMove.aside`). */
export const VIEW_RUN_LABEL_ASIDE_FEATURE = "views:run_label_aside";
/** Peers that store and draw a run's own labels where a person moved them in one view (`ViewProps.runLabelMoves`). */
export const VIEW_RUN_LABEL_MOVES_FEATURE = "views:run_label_moves";
/** Peers that store and draw one door's or window's own mark moved or hidden in one view (`ViewProps.openingMarks`). */
export const VIEW_OPENING_MARKS_FEATURE = "views:opening_marks";

/** Peers whose plans store and draw furniture and casework footprints (`ViewProps.componentFootprints`, an add-on's record). */
export const VIEW_COMPONENT_FOOTPRINTS_FEATURE = "views:component_footprints";

/**
 * Peers that store a locked saved 3D view (`ViewProps.locked`) and the notes,
 * tags and dimensions it owns, whose anchors are model points
 * (`annotation/view3d-anchors.ts`). An older peer's strict schema refuses the
 * fields, and it would print the view without them.
 */
export const VIEW_3D_ANNOTATIONS_FEATURE = "views:annotated_3d";

/** Peers that store and draw a shaded view's choice of color or gray surfaces (`ViewProps.surfaceColors`). */
export const VIEW_SURFACE_COLORS_FEATURE = "views:surface_colors";

/** What a shaded, shaded with edges or realistic view fills surfaces with: their own materials' colors, or grays as light as those colors. */
export const SURFACE_COLORS = ["material", "gray"] as const;
export type SurfaceColors = (typeof SURFACE_COLORS)[number];

/** How a floor plan shows the site's aerial imagery (`ViewProps.siteImagery`). */
export interface ViewSiteImagery {
  /** Draw it in this view and on the sheets it is placed on. */
  readonly show: boolean;
  /** 10–100. Absent: 60 (a screened background the linework reads over). */
  readonly opacityPct?: number;
  /** Grey the picture (a halftone background, the way site plans print it). Absent: off (colour). */
  readonly halftone?: boolean;
}

/** Peers that store and resolve reusable first-class view templates (`view_template` elements & `ViewProps.viewTemplateId`). */
export const VIEW_TEMPLATES_FEATURE = "views:templates";

/** Peers that store and synchronize native named, ordered sheet sets (`sheet_set` elements and `create_sheet_set` / `update_sheet_set` / `delete_sheet_set`). */
export const DOCUMENTS_SHEET_SETS_FEATURE = "documents:sheet_sets";

/** Which parts a plan marks on its own (`ViewProps.partMarkFilter`). A list left out doesn't filter; given both, a part must be on each. */
export interface PartMarkFilter {
  /** Disciplines marked. A parent takes in its children (Fire protection its fire alarm), as the view's own discipline does. An imported object filed under no discipline (`general`) counts under its IFC class's disciplines too, until it is given one: then only that one counts. One its file never identified counts only under `general`. */
  readonly disciplines?: readonly Discipline[];
  /** Categories marked: a view category (`equipment`, `air_terminal`) or an object class by its id. */
  readonly categories?: readonly string[];
}

/**
 * Property groups a `view_template` can control and lock across all bound views.
 * - `view_range`: `cutHeightMm`, `viewTopMm`, `viewTopRef`, `viewBottomMm`, `viewDepthMm`, `showFloorUnderlay`, `equipmentBelowBottom`
 * - `category_overrides`: `categoryOverrides`, `hiddenCategories`, `hiddenDraftingCategories`, `lineWeights`
 * - `detail_level`: `detailLevel`, `scale`, `symbolScale`, `showLineCodes`, `offsetStackedRuns`, `stackedRunSpacingMm`, `stackedRunCallout`, `cutPattern`, `cutFill`, `embeddedBeyond`, `graphicStyleSetId`, `graphicsProfile`
 * - `visual_style`: `visualStyle`, `surfaceColors`, `showHiddenLines`, `hiddenLineCategories`, `atmosphere`, `siteImagery`
 * - `discipline`: `discipline`, `browserGroup`, `showReferenceDisciplines`, `referenceLabels`, `showOnlyDisciplines`, `showOnlyUnidentified`
 * - `annotations`: `hideDeviceMarks`, `partMarkFilter`, `typeMarkFallback`, `roomLabelFormat`, `hideUnplacedMarks`, `showClearanceOutlines`, `showClearanceLabels`
 * - `pack_props`: any add-on `ViewGraphicsHints` records stored on the template
 */
export const VIEW_TEMPLATE_LOCK_KEYS = [
  "view_range",
  "category_overrides",
  "detail_level",
  "visual_style",
  "discipline",
  "annotations",
  "pack_props",
] as const;
export type ViewTemplateLockKey = (typeof VIEW_TEMPLATE_LOCK_KEYS)[number];

/** Canonical mapping from every `ViewTemplateLockKey` to the kernel `ViewProps` keys it owns (add-on `pack_props` own all keys outside `KNOWN_VIEW_TEMPLATE_KERNEL_KEYS`). */
export const VIEW_TEMPLATE_LOCK_GROUP_KEYS: Readonly<Record<ViewTemplateLockKey, readonly (keyof ViewProps)[]>> = {
  view_range: ["cutHeightMm", "viewTopMm", "viewTopRef", "viewBottomMm", "viewDepthMm", "showFloorUnderlay", "equipmentBelowBottom"],
  category_overrides: ["categoryOverrides", "hiddenCategories", "hiddenDraftingCategories", "lineWeights"],
  detail_level: ["detailLevel", "scale", "symbolScale", "showLineCodes", "offsetStackedRuns", "stackedRunSpacingMm", "stackedRunCallout", "cutPattern", "cutFill", "embeddedBeyond", "graphicStyleSetId", "graphicsProfile"],
  visual_style: ["visualStyle", "surfaceColors", "showHiddenLines", "hiddenLineCategories", "atmosphere", "siteImagery"],
  discipline: ["discipline", "browserGroup", "showReferenceDisciplines", "referenceLabels", "showOnlyDisciplines", "showOnlyUnidentified"],
  annotations: ["hideDeviceMarks", "partMarkFilter", "typeMarkFallback", "roomLabelFormat", "hideUnplacedMarks", "showClearanceOutlines", "showClearanceLabels", "gridHeads", "gridHeadOffsetsMm"],
  pack_props: [],
};

/** Reusable view settings stored on a `view_template` (including any pack-registered `ViewGraphicsHints`). */
export type ViewTemplateProps = Omit<
  ViewProps,
  "level" | "markerLevelId" | "levelElevationMm" | "section" | "profile" | "chart" | "cropView" | "cropPolygon" | "showCropBox" | "camera3d" | "cropBox3d" | "walkProfile" | "walkCourse" | "walkPhoto" | "walkGame" | "flythrough" | "workingFor" | "locked" | "schedule" | "formSchedule" | "scheduleV2" | "diagram" | "viewTemplateId" | "linkedElementIds" | "linkedSystemIds" | "lastReviewedRevision" | "detailSource"
>;

/** A saved, reusable view template bound live to any number of views via `ViewProps.viewTemplateId`. */
export interface ViewTemplateElement extends ModelElementBase {
  readonly kind: "view_template";
  readonly name: string;
  readonly description?: string;
  /** View types this template applies to (absent or empty: any view type). */
  readonly viewTypes?: readonly ViewType[];
  /** Property groups controlled and locked by this template. */
  readonly locks: readonly ViewTemplateLockKey[];
  /** View settings applied to bound views for each locked group. */
  readonly props: ViewTemplateProps;
  /** Optional library item id this template came from (firm or add-on library). */
  readonly sourceLibraryId?: string;
  readonly deleted?: boolean;
}

/** One run's labels moved in one view, paper mm. Each follows its run when the run, scale or crop changes. */
export interface RunLabelMove {
  /**
   * The system code printed in the line ("CW"), along the line toward the run's end. By its place counted from the
   * run's start ("0" is the first), or "all". It stays in the line, so it goes no further than the end of the
   * straight piece it is in.
   */
  readonly code?: Readonly<Record<string, number>>;
  /**
   * That code off its pipe, by the same places: this far square to the pipe, positive toward the top of the lettering
   * as it reads. The line is then drawn whole, and `code` slides it along the pipe with no stop at the pipe's end.
   */
  readonly aside?: Readonly<Record<string, number>>;
  /** The size label, right and up on the page from the middle of the run's side where it prints first. */
  readonly size?: Vec2;
}

/** One door's or window's own mark in one plan: moved, hidden, or both. The door and its stored mark don't change. */
export interface OpeningMarkPlacement {
  /** Leave the mark off this view. A placed tag still prints. */
  readonly hidden?: true;
  /** Right and up on the page from where the plan prints it by itself, paper mm. */
  readonly move?: Vec2;
}

/** Resolved effective view properties after overlaying any bound `view_template`. */
export interface ResolvedViewProps {
  readonly props: ViewProps;
  readonly template: ViewTemplateElement | null;
  readonly lockedGroups: ReadonlySet<ViewTemplateLockKey>;
}

const KERNEL_VIEW_KEYS = [
  "viewTemplateId",
  "level",
  "markerLevelId",
  "levelElevationMm",
  "scale",
  "cutHeightMm",
  "viewDepthMm",
  "viewBottomMm",
  "viewTopMm",
  "viewTopRef",
  "showFloorUnderlay",
  "equipmentBelowBottom",
  "siteImagery",
  "surfaceColors",
  "browserGroup",
  "sortOrder",
  "discipline",
  "hiddenCategories",
  "hiddenElementIds",
  "halftoneElementIds",
  "fullInkElementIds",
  "hatchedElementIds",
  "installStatusFilter",
  "detailSource",
  "showClearanceOutlines",
  "showClearanceLabels",
  "hideDeviceMarks",
  "partMarkFilter",
  "typeMarkFallback",
  "roomLabelFormat",
  "hideUnplacedMarks",
  "gridHeads",
  "hiddenDraftingCategories",
  "references",
  "linkedHiddenLines",
  "linkedMinObjectMm",
  "levelLeftExtMm",
  "levelRightExtMm",
  "detailLevel",
  "showLineCodes",
  "offsetStackedRuns",
  "stackedRunSpacingMm",
  "stackedRunCallout",
  "showReferenceDisciplines",
  "referenceLabels",
  "showOnlyDisciplines",
  "showOnlyUnidentified",
  "gridHeadOffsetsMm",
  "runLabelMoves",
  "openingMarks",
  "symbolScale",
  "visualStyle",
  "showHiddenLines",
  "hiddenLineCategories",
  "lineWeights",
  "categoryOverrides",
  "cutPattern",
  "cutFill",
  "embeddedBeyond",
  "graphicStyleSetId",
  "graphicsProfile",
  "section",
  "profile",
  "chart",
  "cropView",
  "cropPolygon",
  "showCropBox",
  "annotationCrop",
  "annotationCropOffsetMm",
  "phaseId",
  "phaseFilterId",
  "groupDisplay",
  "orientation",
  "workingAngleDeg",
  "projection",
  "schedule",
  "formSchedule",
  "scheduleV2",
  "diagram",
  "linkedElementIds",
  "linkedSystemIds",
  "lastReviewedRevision",
  "camera3d",
  "cropBox3d",
  "walkProfile",
  "walkCourse",
  "walkPhoto",
  "walkGame",
  "atmosphere",
  "flythrough",
  "workingFor",
  "locked",
] as const satisfies readonly (keyof ViewProps)[];

type MissingViewKey = Exclude<keyof ViewProps, keyof ViewGraphicsHints | (typeof KERNEL_VIEW_KEYS)[number]>;
/** Fails to compile when `ViewProps` gains a kernel key this list lacks. Add-ons declare theirs on `ViewGraphicsHints`. */
const exhaustive: MissingViewKey extends never ? true : MissingViewKey = true;
void exhaustive;

/** All kernel-owned `ViewProps` keys (templateable and view-instance-only); any other key is treated as add-on `pack_props`. */
export const KNOWN_VIEW_TEMPLATE_KERNEL_KEYS: ReadonlySet<string> = new Set(KERNEL_VIEW_KEYS);

function isPlainTemplateRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneTemplateValue<T>(value: T): T {
  if (isReadonlyArray(value)) return value.map(cloneTemplateValue) as T;
  if (isPlainTemplateRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = cloneTemplateValue(v);
    return out as T;
  }
  return value;
}

/**
 * Resolve a view's effective `ViewProps` by applying its bound `view_template` (if any).
 * Single canonical kernel resolver used by 2D/3D renderers, Inspector UI, and scripts.
 */
export function resolveViewProps(
  elements: Readonly<Record<string, BimElement>>,
  view: Pick<ViewElement, "props">,
): ResolvedViewProps {
  const base: ViewProps = view.props ?? {};
  const tid = base.viewTemplateId;
  const tpl = tid ? elements[tid] : undefined;
  if (!tpl || tpl.kind !== "view_template" || tpl.deleted) {
    return { props: base, template: null, lockedGroups: new Set<ViewTemplateLockKey>() };
  }
  const locked = new Set<ViewTemplateLockKey>(tpl.locks);
  const next: Record<string, unknown> = { ...base };
  const tp = tpl.props as Readonly<Record<string, unknown>>;
  const copyIfDefined = (keys: readonly (keyof ViewProps)[]) => {
    for (const k of keys) {
      if (tp[k] !== undefined) next[k] = tp[k];
    }
  };
  if (locked.has("view_range")) {
    // Replace the entire view-range tuple cleanly so stale view-level overrides don't leak past a template.
    for (const k of VIEW_TEMPLATE_LOCK_GROUP_KEYS.view_range) delete next[k];
    copyIfDefined(VIEW_TEMPLATE_LOCK_GROUP_KEYS.view_range);
  }
  for (const group of VIEW_TEMPLATE_LOCK_KEYS) {
    if (group === "view_range" || group === "pack_props" || !locked.has(group)) continue;
    copyIfDefined(VIEW_TEMPLATE_LOCK_GROUP_KEYS[group]);
  }
  if (locked.has("pack_props")) {
    for (const [k, v] of Object.entries(tp)) {
      if (!KNOWN_VIEW_TEMPLATE_KERNEL_KEYS.has(k) && v !== undefined) {
        const cur = next[k];
        if (isPlainTemplateRecord(cur) && isPlainTemplateRecord(v)) {
          // Template keys override the view's style settings while preserving view-local drafting hints.
          const { hints: _tplHints, ...tplRest } = v;
          next[k] = { ...cur, ...tplRest };
        } else if (isPlainTemplateRecord(v)) {
          const { hints: _tplHints, ...tplRest } = v;
          if (Object.keys(tplRest).length > 0) next[k] = tplRest;
        } else {
          next[k] = v;
        }
      }
    }
  }
  return { props: next as ViewProps, template: tpl, lockedGroups: locked };
}

/** Where a view setting's effective value came from: the bound template, the view's own props, or nowhere (the built-in default). */
export type ViewPropSource = "template" | "view" | "default";

/**
 * Says whether a setting was authored, and by whom. `resolveViewProps` returns merged values, so a stored
 * `cutPattern: "cross"` and a missing one look the same afterward; this keeps them apart. A locked template group
 * wins only for keys the template actually sets, exactly as `resolveViewProps` copies them.
 */
export function viewPropSource(
  elements: Readonly<Record<string, BimElement>>,
  view: Pick<ViewElement, "props">,
  key: keyof ViewProps,
): ViewPropSource {
  const { template, lockedGroups } = resolveViewProps(elements, view);
  if (template) {
    const tp = template.props as Readonly<Record<string, unknown>>;
    for (const group of lockedGroups) {
      if (group === "pack_props") continue;
      if (VIEW_TEMPLATE_LOCK_GROUP_KEYS[group].includes(key) && tp[key] !== undefined) return "template";
    }
  }
  return (view.props as Readonly<Record<string, unknown>> | undefined)?.[key] !== undefined ? "view" : "default";
}

/**
 * Extract reusable template properties from a view's resolved props for the chosen lock groups.
 * Excludes view-instance-only fields and strips per-view drafting `hints` inside add-on `pack_props`.
 */
export function extractTemplateProps(
  resolvedProps: ViewProps,
  locks: readonly ViewTemplateLockKey[],
): ViewTemplateProps {
  const lockSet = new Set<ViewTemplateLockKey>(locks);
  const raw = resolvedProps as Readonly<Record<string, unknown>>;
  const out: Record<string, unknown> = {};

  for (const group of VIEW_TEMPLATE_LOCK_KEYS) {
    if (group === "pack_props" || !lockSet.has(group)) continue;
    for (const key of VIEW_TEMPLATE_LOCK_GROUP_KEYS[group]) {
      const value = raw[key];
      if (value !== undefined) out[key] = cloneTemplateValue(value);
    }
  }

  if (lockSet.has("pack_props")) {
    for (const [key, value] of Object.entries(raw)) {
      if (KNOWN_VIEW_TEMPLATE_KERNEL_KEYS.has(key) || value === undefined) continue;
      if (isPlainTemplateRecord(value)) {
        const cleaned: Record<string, unknown> = {};
        for (const [subKey, subVal] of Object.entries(value)) {
          if (subKey === "hints" || subVal === undefined) continue;
          cleaned[subKey] = cloneTemplateValue(subVal);
        }
        if (Object.keys(cleaned).length > 0) out[key] = cleaned;
      } else {
        out[key] = cloneTemplateValue(value);
      }
    }
  }

  return out as ViewTemplateProps;
}

/**
 * Bake a view's resolved template properties directly into its own `ViewProps` and omit `viewTemplateId`.
 * Filters baked keys to those legal for `view.viewType` and merges add-on `pack_props` without overwriting
 * view-local `hints`. When no live template is bound, returns `view.props` with `viewTemplateId` omitted.
 */
export function bakeResolvedTemplateProps(
  elements: Readonly<Record<string, BimElement>>,
  view: Pick<ViewElement, "viewType" | "props">,
): ViewProps {
  const base: ViewProps = view.props ?? {};
  const resolved = resolveViewProps(elements, view);
  if (!resolved.template) {
    const { viewTemplateId: _dropped, ...rest } = base;
    return cloneTemplateValue(rest);
  }
  const { viewTemplateId: _dropped, ...merged } = resolved.props;
  const out = cloneTemplateValue(merged) as Record<string, unknown>;
  const isPlan = view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
  if (view.viewType !== "ceiling_plan") {
    delete out.showFloorUnderlay;
  }
  if (view.viewType !== "floor_plan") {
    delete out.equipmentBelowBottom;
  }
  if (!isPlan) {
    delete out.cutHeightMm;
    delete out.viewTopMm;
    delete out.viewTopRef;
    delete out.viewBottomMm;
    delete out.viewDepthMm;
  }
  if (view.viewType !== "three_d") {
    delete out.atmosphere;
  }
  if (view.viewType !== "floor_plan") {
    delete out.siteImagery;
  }
  if ((view.viewType === "schedule" || Boolean(base.diagram)) && out.scale !== undefined && out.scale !== 1) {
    if (base.scale !== undefined) out.scale = base.scale;
    else delete out.scale;
  }
  return out as ViewProps;
}

/** Return a copy of `view` with its `props` resolved through any bound `view_template` (returns `view` untouched when unbound). */
export function resolveViewElement(
  elements: Readonly<Record<string, BimElement>>,
  view: ViewElement,
): ViewElement {
  if (!view.props?.viewTemplateId) return view;
  const resolved = resolveViewProps(elements, view);
  if (!resolved.template) return view;
  return { ...view, props: resolved.props };
}

/** Everything about a view a person can set; absent fields take the view type's default. */
export interface ViewProps extends ViewGraphicsHints {
  /** Optional bound `view_template` element id; locked template groups override this view's local values live. */
  readonly viewTemplateId?: ElementId;
  /** Level whose plans show this section or elevation marker. Defaults to the view's level or all floors. */
  readonly markerLevelId?: string;
  /** Level of elements to draw (matches element partitions). */
  readonly level?: string;
  /** Level elevation above project zero, mm. */
  readonly levelElevationMm?: number;
  /** Model units per paper unit (48 = 1/4" = 1'-0"). */
  readonly scale?: number;
  /** Plan cut plane above the level, mm. */
  readonly cutHeightMm?: number;
  /** Plans: how far below the bottom of the view it still sees, mm. Counts once `viewBottomMm` is set. */
  readonly viewDepthMm?: number;
  /** Plans: the bottom of what the view shows, mm above the level (negative is below it). Absent: no lower limit. */
  readonly viewBottomMm?: number;
  /** Plans: the top of what the view shows, mm above its reference plane (`viewTopRef`: associated level or level above). Absent: automatic to next level. */
  readonly viewTopMm?: number;
  /** Plans: reference datum for `viewTopMm` (`"associated_level"`, `"level_above"`, or `"unlimited"`). Absent: associated level when `viewTopMm` is set, else automatic to next level. */
  readonly viewTopRef?: ViewTopRef;
  /** Ceiling plans: draw floor-level doors, swings, devices, and casework below the cut plane as a screened coordination underlay. Absent: off. */
  readonly showFloorUnderlay?: boolean;
  /**
   * Floor plans: equipment filed on this plan's own level draws even where it stands wholly below `viewBottomMm` and its
   * depth (a sump under the slab). Other levels' work and everything else still stop at the bottom. Absent: off.
   */
  readonly equipmentBelowBottom?: boolean;
  /** Floor plans: draw the site's aerial/ortho imagery (`site.visualContext.imageryDrape`) under the linework, and print it. Absent: off. */
  readonly siteImagery?: ViewSiteImagery;
  /** Optional Project Browser folder/group label for organizing views alongside sheets. */
  readonly browserGroup?: string;
  /** Optional numeric sort key for ordering views in the Project Browser. */
  readonly sortOrder?: number;
  /** Elements of this discipline print in ink; underlay disciplines (the building) halftone; plans leave other disciplines' runs out (`leftOutOfDisciplineView`). Absent: all in ink. */
  readonly discipline?: Discipline;
  readonly hiddenCategories?: readonly ViewCategory[];
  /** Individual element ids hidden in this view only; cleared by removing them from the list. Stored only when peers advertise `views:hidden_elements`. */
  readonly hiddenElementIds?: readonly string[];
  /** Individual element ids drawn halftone (greyed) in this view only, whatever their category or discipline says; a hidden one stays hidden. Stored only when peers advertise `views:halftone_elements`. */
  readonly halftoneElementIds?: readonly string[];
  /** Individual element ids drawn in full ink in this view only, whatever would grey them (category, discipline, group, phase, or the view's halftone list); a hidden one stays hidden, and colours and pens stay. An id is never in this list and `halftoneElementIds` at once: the later edit wins. Take an id off to go back to the view's own rules. Stored only when peers advertise `views:full_ink_elements`. */
  readonly fullInkElementIds?: readonly string[];
  /** Individual element ids whose seen faces this view hatches (diagonal lines, as drafting regions draw them) in 3D views, sections and elevations, so they read in black and white print; a hidden one stays hidden. Stored only when peers advertise `views:hatched_elements`. */
  readonly hatchedElementIds?: readonly string[];
  /** Saved installed-status filter and printed monochrome status hatches on this view (#2291). Stored only when peers advertise `views:install_status_filter`. */
  readonly installStatusFilter?: ViewInstallStatusFilter;
  /** Detail views: the library item and revision this drawing was placed from (`annotation/detail-source`). */
  readonly detailSource?: DetailSource;
  /** Plans and sections: show part clearance outlines. Off also hides their labels. Clearance checks are independent. Absent: on. */
  readonly showClearanceOutlines?: boolean;
  /** Show text inside visible part clearance zones. Absent: on. */
  readonly showClearanceLabels?: boolean;
  /** Plans: hide automatic per-instance marks on repetitive devices (outlets, switches, luminaires) while keeping equipment & manual tags visible. Absent: off. */
  readonly hideDeviceMarks?: boolean;
  /** Plans: which parts print an automatic mark, by discipline, category or both. The parts still draw, and placed tags stay. Absent: every part. */
  readonly partMarkFilter?: PartMarkFilter;
  /** Plans: false leaves a part with no mark of its own unmarked. Absent or true: it prints its type mark. Marks of its own and placed tags print either way. */
  readonly typeMarkFallback?: boolean;
  /** Plans: how rooms and spaces print the name and number they label themselves with. Placed tags keep their own format. Absent: two lines. */
  readonly roomLabelFormat?: RoomLabelFormat;
  /**
   * Plans: how grid heads (the bubbles) print in this view. The grid lines never move: heads that would overlap are jogged
   * sideways on their own (`auto` is enabled on new plans only), and `manual` keeps a head where a person put it, in paper mm from its line.
   */
  readonly gridHeads?: GridHeadSettings;
  /** Drafting categories this view hides (detail lines, hatching, components, insulation…); the model's categories are `hiddenCategories`. */
  readonly hiddenDraftingCategories?: readonly DraftingCategory[];
  /** Per linked model id. Absent: visible, halftone. */
  readonly references?: Readonly<Record<string, ReferenceDisplay>>;
  /** Drawings: linked models' lines hidden under nearer elements are removed (a chair under a table). Absent: on. */
  readonly linkedHiddenLines?: boolean;
  /** Drawings: linked furniture, fixtures and other small things narrower than this, mm, are left out. Absent: 0 (all drawn). */
  readonly linkedMinObjectMm?: number;
  /** Sections/elevations: annotative extension of level datum lines past the left crop edge (paper mm, default 8 mm). */
  readonly levelLeftExtMm?: number;
  /** Sections/elevations: annotative extension of level datum lines past the right crop edge (paper mm, default 8 mm). */
  readonly levelRightExtMm?: number;
  /** Coarse: all runs single-line with schematic fitting & rise/drop symbols. Medium: air runs double-line with fittings; other runs single-line schematic with fitting & rise/drop symbols. Fine: all runs double-line with fitting bodies and turning vanes, and at 1:50 or larger the joints between a cut wall's material layers. Absent: medium. */
  readonly detailLevel?: DetailLevel;
  /** Plans: print repeating inline service codes (CW, SAN, G…) inside single-line runs when the service or system defines one. Absent: on. */
  readonly showLineCodes?: boolean;
  /** Plans: visually offset horizontally stacked single-line runs at different elevations so coincident lines stay readable without moving 3D geometry. Absent: on for floor plans, off for ceiling plans (pass `true` to opt in on ceiling plans). */
  readonly offsetStackedRuns?: boolean;
  /** Plans: paper-space spacing between visually offset stacked single-line runs (paper mm, 0.6–6.0). Absent: 1.6. */
  readonly stackedRunSpacingMm?: number;
  /** Plans: emit a combined multi-line callout tag (service code, nominal size, and elevation) for each stacked single-line run group, suppressing redundant per-segment labels on grouped runs. Absent: off. */
  readonly stackedRunCallout?: boolean;
  /**
   * Plans: limit which section/elevation view disciplines show reference marks on this plan, a parent covering its children
   * (absent or `"all"`: all allowed by each vertical view; empty: none).
   * In a plan drawn for one discipline, a discipline named here also prints its members' automatic labels (beams, columns, walls,
   * slabs, footings) unless `referenceLabels` says otherwise; `"all"` brings in the reference and no labels.
   * A floor plan also shows a listed discipline's framing above its cut, which it otherwise leaves out (`planCutLeavesOut`).
   */
  readonly showReferenceDisciplines?: readonly string[];
  /**
   * Plans drawn for one discipline: the other disciplines whose members print their automatic labels, a parent covering its children
   * (`"all"`: every one; empty: none). It changes labels only, never what shows. Absent: those named in `showReferenceDisciplines`.
   */
  readonly referenceLabels?: readonly string[];
  /**
   * Show only the objects of these disciplines, a parent covering its children, and leave out the rest (absent, or with `"all"`:
   * everything). An object several disciplines share shows for any of them, and one nothing says whose it is shows for all of them (`showOnlyUnidentified`).
   * Levels, grids and notes stay. A plan also shows a listed discipline's work that its own `discipline` would leave out.
   */
  readonly showOnlyDisciplines?: readonly string[];
  /** Beside `showOnlyDisciplines`: whether an object nothing says whose it is shows too. Absent: true, so none goes missing unnoticed. Without a Show only it does nothing. */
  readonly showOnlyUnidentified?: boolean;
  /** Plans: hide section and elevation reference marks whose views are not placed on any sheet. Absent: false (show all eligible marks). */
  readonly hideUnplacedMarks?: boolean;
  /** Per-plan paper offsets keyed by grid ID. Positive is right looking from start to end. */
  readonly gridHeadOffsetsMm?: Readonly<Record<string, number>>;
  /** Plans: where a run's own labels print in this view when not where the drawing puts them, by run ID. The run stays put. */
  readonly runLabelMoves?: Readonly<Record<string, RunLabelMove>>;
  /** Plans: doors' and windows' own marks moved or hidden one by one in this view, by opening ID. The `opening_tags` category still switches all of them. */
  readonly openingMarks?: Readonly<Record<string, OpeningMarkPlacement>>;
  /** Plans: multiplier for annotative paper-space symbols and `minPaperMm` floors in this view (0.5–3.0). Absent: 1. */
  readonly symbolScale?: number;
  /** Absent: hidden line. */
  readonly visualStyle?: VisualStyle;
  /** Shaded styles: surfaces in their materials' colors, or gray. Absent: `material`. */
  readonly surfaceColors?: SurfaceColors;
  /** Draw edges hidden behind nearer elements dashed, for every category. Absent: off (hidden edges are removed). */
  readonly showHiddenLines?: boolean;
  /** Categories whose hidden edges draw dashed even with `showHiddenLines` off. */
  readonly hiddenLineCategories?: readonly ViewCategory[];
  /** Per-category pens, cut and projection. Absent: the drawing defaults. */
  readonly lineWeights?: Readonly<Partial<Record<ViewCategory, CategoryLineWeights>>>;
  /**
   * Visibility/Graphics: per category id (view category, class, `service:<id>`,
   * `drafting:<id>`, firm class) show, halftone, pens, pattern, colour and plan
   * symbol. Wins over `hiddenCategories` / `lineWeights` for the categories it
   * names; `categories/resolve.ts` is the one reader. Absent: those older
   * fields alone, as before. Stored only when the model server advertises
   * `graphics:category_overrides`.
   */
  readonly categoryOverrides?: CategoryOverrides;
  /** Sections: how cut duct and pipe are filled. Absent: cross. */
  readonly cutPattern?: CutPattern;
  /** Sections and elevations: how cut walls, slabs and roofs are filled, at fine detail and 1:50 or larger (`drawing/cut-materials.ts`). Absent: solid. */
  readonly cutFill?: CutFill;
  /**
   * Sections: outline what is set inside the bodies the cut goes through (`ObjectClass.embedded`) where it runs on past the
   * cut, as far as the view looks, at medium or fine detail and 1:32 or larger. What the cut itself goes through draws either way. Absent: off.
   */
  readonly embeddedBeyond?: boolean;
  /**
   * Opt in to a graphic style set (`graphic_style_set` organization id). Only elements the set's bindings name by
   * identity are restyled; everything else draws as it always did. Absent: no styles, the existing drawing path.
   * Carried by view templates in the `detail_level` group, like `cutPattern`.
   */
  readonly graphicStyleSetId?: string;
  /** A graphics profile (`<add-on>.<name>`) whose paper line widths a detail view draws with (`drawing/graphics-profile.ts`). Absent: as always. */
  readonly graphicsProfile?: string;
  readonly section?: SectionCut;
  /** Profile views only: station-elevation plot definition and differential H:V scales. */
  readonly profile?: ProfileViewSpec;
  /** Chart views only: where the numbers come from and how they are drawn (`charts/definition.ts`). */
  readonly chart?: ChartDefinition;
  /** Crop view: only what is inside the crop box (or `cropPolygon` when set) draws and prints. Absent: on. Off: the view shows all its content. */
  readonly cropView?: boolean;
  /** Optional closed polygonal crop boundary (model mm, >= 3 vertices) for custom L-shape / P-line enlarged plan crops; falls back to rectangular `cropMin`/`cropMax` when absent. */
  readonly cropPolygon?: readonly Vec2[];
  /** Show the crop box boundary while editing (never printed). Absent: on. */
  readonly showCropBox?: boolean;
  /** Let notes, tags and dimensions reach past the crop box by `annotationCropOffsetMm` of paper. Absent: off. */
  readonly annotationCrop?: boolean;
  /** Paper mm notes may reach past the crop box when annotation crop is on. Absent: 6. */
  readonly annotationCropOffsetMm?: number;
  /** The phase the view shows the model as of. Absent: the model's active phase. */
  readonly phaseId?: string;
  /** How new, existing, demolished and temporary elements draw. Absent: Show all. */
  readonly phaseFilterId?: string;
  /** Per group id: show, halftone or hide in this view. Absent groups use the group's default. */
  readonly groupDisplay?: Readonly<Record<string, "show" | "halftone" | "hide">>;
  /** Plans only: draw with plan north up, turned so true north is up, or turned square to the working angle. Absent: plan north. */
  readonly orientation?: PlanOrientation;
  /** This view's own working angle (`work-frame.ts`), in (−45, 45]. Absent: the model's. */
  readonly workingAngleDeg?: number;
  /** 3D views only: how the live view draws depth. Absent: perspective. Sheets print 3D views orthographic (isometric) either way. */
  readonly projection?: ViewProjection;
  /** Schedule views only: what the table lists and how (`schedules/schedule.ts`). */
  readonly schedule?: ScheduleDefinition;
  /** Schedule views only, instead of `schedule`: a form schedule (panel, switchboard, feeder…; `schedules/forms`). */
  readonly formSchedule?: FormScheduleDefinition;
  /** Schedule views only, instead of `schedule` / `formSchedule`: a v2 schedule (classes, typed columns, list or form; `schedules/paper.ts`). */
  readonly scheduleV2?: ScheduleDefinitionV2;
  /** Detail views only: a live diagram drawn from the model's connection graph at every evaluation (`diagrams/`). */
  readonly diagram?: DiagramDefinition;
  /** Model element ids this view (typically a drafting/detail view) depicts or depends on; modifying or deleting them raises staleness alerts. */
  readonly linkedElementIds?: readonly ElementId[];
  /** Service/system ids this view (typically a drafting/detail view) depicts or depends on; modifying or deleting elements in those systems raises staleness alerts. */
  readonly linkedSystemIds?: readonly ElementId[];
  /** Model revision at which this view's linked details were last reviewed; newer edits to linked elements or systems flag the view as stale. */
  readonly lastReviewedRevision?: number;
  /** 3D views only: where the view looks from (`view3d.ts`). */
  readonly camera3d?: View3dCamera;
  /** Foot-relative collision probes for first-person navigation. */
  readonly walkProfile?: WalkProfile;
  /** 3D views only. Checkpoint locations and optional guide for a first-person walk. */
  readonly walkCourse?: WalkCourse;
  /** Project picture with the original walk position, outside personal camera memory. */
  readonly walkPhoto?: WalkPhoto;
  /** 3D views only: a game to play while walking (`walk/game.ts`). Stored only when peers advertise `views:walk-game_2`. */
  readonly walkGame?: WalkGame;
  /** 3D views only: the 3D crop box; it crops while `cropView` is on and shows while `showCropBox` is on. */
  readonly cropBox3d?: CropBox3d;
  /** 3D views only: saved lighting, solar time, HDRI environment, exposure, emitter override, and site-context visibility (`view-atmosphere.ts`). */
  readonly atmosphere?: ViewAtmosphere;
  /** 3D views only: a saved presentation flythrough (shots, captions, title cards, soundtrack; `flythrough.ts`). Stored only when peers advertise `views:flythrough`. */
  readonly flythrough?: Flythrough;
  /** 3D views only: the user id whose working 3D view this is. */
  readonly workingFor?: string;
  /**
   * Saved 3D views only: the camera, projection and 3D crop box are frozen, so
   * the view can own notes, tags and dimensions (`annotation/view3d-anchors.ts`).
   * Its scale stays free: the annotations are paper-sized at any scale.
   * Stored only when peers advertise `views:annotated_3d`.
   */
  readonly locked?: boolean;
}

/** Peers that store and draw a view's hash-mark choice (an older peer's strict schema refuses the field). */
export const VIEW_HASH_MARKS_FEATURE = "views:hash_marks";
/** Peers that store a view's "label repeated typicals once" switch (round 13; an older peer's strict schema refuses the field). */
export const VIEW_TYP_LABELS_FEATURE = "views:typ_labels";
/** Peers that store and draw pack-contributed spatial analysis overlays on plan views. */
export const VIEW_ANALYSIS_OVERLAY_FEATURE = "views:analysis_overlay";
/** Peers that store per-viewport north-arrow sheet offsets and accept offset-only `set_viewport_north_arrow` commands. */
export const VIEWPORT_NORTH_ARROW_OFFSET_FEATURE = "documents:viewport_north_arrow_offset";
/** Peers that store a viewport's title type (`Viewport.title`). */
export const VIEWPORT_TITLE_FEATURE = "documents:viewport_title";
/** Peers that store independent sheet numbering scopes (`SheetProps.numberingScope`) and allow matching printed numbers across distinct scopes. */
export const DOCUMENTS_SHEET_NUMBERING_SCOPE_FEATURE = "documents:sheet_numbering_scope";

/**
 * The title under a view on a sheet. A few whole titles, the way a Revit
 * viewport type is chosen, rather than separate on/off switches.
 *
 * - `with_line` — detail number, view name, scale, and the underline. Printed when `title` is absent.
 * - `no_scale` — detail number, view name, and the underline.
 * - `no_line` — detail number, view name, and scale, with no underline.
 * - `number_only` — the detail number and the underline.
 * - `none` — no title.
 */
export const VIEWPORT_TITLES = ["with_line", "no_scale", "no_line", "number_only", "none"] as const;
export type ViewportTitle = (typeof VIEWPORT_TITLES)[number];

/** What one viewport title type prints. Absent means `with_line`. */
export function viewportTitleShows(title: ViewportTitle | undefined): { readonly number: boolean; readonly name: boolean; readonly scale: boolean; readonly rule: boolean } {
  switch (title ?? "with_line") {
    case "with_line":
      return { number: true, name: true, scale: true, rule: true };
    case "no_scale":
      return { number: true, name: true, scale: false, rule: true };
    case "no_line":
      return { number: true, name: true, scale: true, rule: false };
    case "number_only":
      return { number: true, name: false, scale: false, rule: true };
    case "none":
      return { number: false, name: false, scale: false, rule: false };
  }
}

/** True when a viewport title type prints anything under the view (false for `none`). */
export function viewportHasTitle(title: ViewportTitle | undefined): boolean {
  const shown = viewportTitleShows(title);
  return shown.number || shown.name || shown.scale || shown.rule;
}
/** Peers that store per-view hidden element lists (`ViewProps.hiddenElementIds`). */
export const VIEW_HIDDEN_ELEMENTS_FEATURE = "views:hidden_elements";
export const MAX_VIEW_HIDDEN_ELEMENTS = 5000;
/** Peers that store per-view halftone element lists (`ViewProps.halftoneElementIds`). */
export const VIEW_HALFTONE_ELEMENTS_FEATURE = "views:halftone_elements";
/** Peers that store per-view full ink element lists (`ViewProps.fullInkElementIds`). */
export const VIEW_FULL_INK_ELEMENTS_FEATURE = "views:full_ink_elements";
/** Peers that store per-view hatched element lists (`ViewProps.hatchedElementIds`). */
export const VIEW_HATCHED_ELEMENTS_FEATURE = "views:hatched_elements";
/** Peers that store per-view installed-status filters and printed status hatches (`ViewProps.installStatusFilter`). */
export const VIEW_INSTALL_STATUS_FILTER_FEATURE = "views:install_status_filter";

/** A callout: a box or custom closed polygon around part of a plan, bound to the view that shows it enlarged; its head reads that view's number and sheet, live. */
export interface CalloutSpec {
  readonly viewId: string;
  /** Replaces the view's detail number in the head (e.g. "EEP"). */
  readonly label?: string;
  /** Optional custom closed polygon boundary (owner model mm, >= 3 vertices) for L-shape or P-line callouts. When absent, `points[0..1]` define a rectangle. */
  readonly boundary?: readonly Vec2[];
  /** Whether to print the referenced view's name beside the callout bubble (default true). */
  readonly showLabel?: boolean;
}

/** Schedule definitions live with the schedule engine; re-exported here so existing imports keep working. */
export { SCHEDULE_CATEGORIES, SCHEDULE_FILTER_OPS } from "./schedules/definition";
export type { ScheduleCategory, ScheduleColumn, ScheduleDefinition, ScheduleFilterOp } from "./schedules/definition";

/** One line of a sheet's revision (issue) table. */
export interface SheetRevision {
  readonly number: string;
  /** As it prints, e.g. 2026-10-20. */
  readonly date: string;
  readonly description: string;
}

/** Perspective (things farther away look smaller) or orthographic (parallel: true elevations and isometrics). */
export const VIEW_PROJECTIONS = ["perspective", "orthographic"] as const;
export type ViewProjection = (typeof VIEW_PROJECTIONS)[number];

/** plan_north: model +Y up. true_north: true north up. working_angle: turned so the working axes (the building's walls) run square to the paper. */
export const PLAN_ORIENTATIONS = ["plan_north", "true_north", "working_angle"] as const;
export type PlanOrientation = (typeof PLAN_ORIENTATIONS)[number];

export const DEFAULT_ANNOTATION_CROP_OFFSET_MM = 6;

export const TITLE_BLOCK_TYPES = [
  "arch_d_mutinybim", "ansi_b_mutinybim",
  "iso_a0_mutinybim", "iso_a1_mutinybim", "iso_a2_mutinybim", "iso_a3_mutinybim", "iso_a4_mutinybim",
] as const;
export type TitleBlockType = (typeof TITLE_BLOCK_TYPES)[number];

/** Editable title block text. Free-form keys beyond these print in order. */
export interface SheetProps {
  readonly titleBlock?: TitleBlockType;
  /**
   * A library title block (a firm's), copied when it was chosen: it sets the
   * paper and draws the border and strip in place of `titleBlock`. Absent: the
   * built-in `titleBlock`, drawn exactly as before.
   */
  readonly titleBlockRow?: TitleBlockRow;
  readonly showAlignmentGuides?: boolean;
  readonly fields?: Readonly<Record<string, string>>;
  /** The revision table, oldest first. Prints in the title block above the sheet number. */
  readonly revisions?: readonly SheetRevision[];
  /** Optional discipline id for organizing sheets in the browser and print set (e.g. `"general"`, `"coordination"`). */
  readonly discipline?: string;
  /** Optional custom folder/group label for browser grouping (e.g. `"General"`, `"Life Safety"`). */
  readonly group?: string;
  /**
   * Optional independent numbering namespace (e.g. a package or sub-project identifier).
   * Sheets in different numbering scopes may share a printed `number` while keeping unique internal IDs.
   * Absent: the default legacy unscoped namespace. Independent of display `group`.
   */
  readonly numberingScope?: string;
  /** Optional explicit order for reports and scripts. The browser and printed set always use sheet numbers. */
  readonly sortOrder?: number;
}

/** Peers that keep one schedule's linked sections (`Viewport.scheduleSection`). An older one would print the whole schedule in every section. */
export const SCHEDULE_SECTIONS_FEATURE = "documents:schedule_sections";

/** The least height a schedule's section may be given, paper mm (1 in). */
export const SCHEDULE_SECTION_MIN_HEIGHT_MM = 25.4;
export const SCHEDULE_SECTION_MAX_HEIGHT_MM = 3000;

/**
 * One part of a schedule split across columns or sheets. It holds only where this part comes and how tall it may
 * be. Which rows it prints is worked out from the live schedule each time it is drawn (`schedules/sections.ts`),
 * so adding a row never edits a viewport.
 */
export interface ScheduleSectionPlacement {
  /** Its place in the reading order: lowest first. Any numbers, not necessarily whole or in a run. */
  readonly order: number;
  /** The tallest it may print, paper mm. Absent: down to the bottom of the sheet's drawing area. */
  readonly maxHeightMm?: number;
}

/** A schedule's viewports in reading order. One placed before the schedule was split has no order of its own and comes first. */
export function inSectionOrder<T extends Pick<Viewport, "id" | "scheduleSection">>(placements: readonly T[]): readonly T[] {
  if (placements.length < 2) return placements;
  return [...placements].sort((a, b) => (a.scheduleSection?.order ?? 0) - (b.scheduleSection?.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * A view placed on a sheet at a scale: at most once on a sheet, and on one sheet unless its type says otherwise
 * (`MAY_BE_ON_SEVERAL_SHEETS`). A split schedule has one viewport for each of its sections, on any sheets.
 */
export interface Viewport {
  readonly id: ElementId;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly partition?: Partition;
  /** Shared element fields; sheet content has no group or phase. */
  readonly groupId?: string;
  readonly phaseCreated?: string;
  readonly phaseDemolished?: string;
  readonly kind: "viewport";
  readonly sheetId: ElementId;
  readonly viewId: ElementId;
  /** Paper mm, centre of the viewport frame. */
  readonly center: Vec2;
  /** Paper mm, frame size (the window onto the view). */
  readonly size: Vec2;
  /** Model units per paper unit. */
  readonly scale: number;
  /** Print a north arrow beside the view title, turned to true north. Absent: on for plans, off for other views. */
  readonly northArrow?: boolean;
  /** Optional paper-mm offset of the viewport's north arrow from its default anchor beside the view title. */
  readonly northArrowOffsetMm?: Vec2;
  /** Optional paper-mm offset of the viewport title block (bubble, rule, title, scale, north arrow) from its default anchor below the viewport. */
  readonly titleOffsetMm?: Vec2;
  /** Optional explicit paper-mm length of the viewport title horizontal rule line (Revit draggable title bar end). */
  readonly titleRuleMm?: number;
  /** Which title prints under this view. Absent: `with_line`. `none` prints no title. */
  readonly title?: ViewportTitle;
  /** One section of a split schedule. Absent: the viewport shows the whole view. */
  readonly scheduleSection?: ScheduleSectionPlacement;
  /** Removed (kept so undo can bring it back). */
  readonly deleted?: boolean;
}

/** Maximum number of elements a single text note may list in `aboutElementIds`. */
export const MAX_NOTE_ABOUT_ELEMENTS = 50;

export type DrawingShape = "text" | "line" | "rect" | "cloud" | "dimension" | "tag" | "arc" | "circle" | "polyline" | "spline" | "region" | "component" | "repeat" | "batt" | "callout" | "figure" | "field_block" | "markup";

/**
 * Drawing-only content: a note, line, rectangle or revision cloud on a sheet,
 * or linework, text and dimensions in a detail view. Not model-linked.
 */
export interface DrawingItem {
  readonly id: ElementId;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly partition?: Partition;
  /** Shared element fields; drawing-only content has no group or phase. */
  readonly groupId?: string;
  readonly phaseCreated?: string;
  readonly phaseDemolished?: string;
  readonly kind: "drawing_item";
  /** The sheet (paper mm) or detail view (model mm) it is drawn in. */
  readonly ownerId: ElementId;
  readonly shape: DrawingShape;
  /** text / tag: [at]; line: [a, b]; cloud: [corner, opposite corner]; dimension: its witness points (see `dim`). `rect` is a stored shape from before drafting schema 2: it reads and prints as before and becomes four joined lines when first edited (`annotation/drafting-migrations`). */
  readonly points: readonly Vec2[];
  /** Dimensions: kind, references the points follow, offset, overrides and style (`annotation/annotations.ts`). Absent on a plain two-point dimension. */
  readonly dim?: DimSpec;
  /** Tags: the element it labels and what it says; the point is the tag head. */
  readonly tag?: TagSpec;
  /** Callouts: the view it refers to (points: box corner, opposite corner, head). */
  readonly callout?: CalloutSpec;
  /** Linework weight and pattern (lines, rectangles, arcs, circles, polylines, splines, region outlines). */
  readonly lineStyle?: LineStyle;
  /** Polylines and splines: join the last point to the first. */
  readonly closed?: boolean;
  /** Arcs: points are [centre, start, end]; the arc runs counter-clockwise from start to end unless false. */
  readonly ccw?: boolean;
  /** Regions: a hatch or solid fill, or a masking region. */
  readonly fill?: RegionFill;
  /** Organization id of a `graphic_style` this item draws with. Its own fields above still win. Absent: no style. */
  readonly styleRef?: string;
  /** Detail components (point: insertion) and repeating details (points: start, end). */
  readonly component?: ComponentPlacement;
  /** Insulation batts: thickness (points: start, end). */
  readonly batt?: BattSpec;
  /** Shown and hidden by this category; absent: what the shape implies. */
  readonly category?: DraftingCategory;
  /** Items in one detail group select, move and copy together. */
  readonly detailGroup?: string;
  /** Explicit view-scoped alignment group for separately editable text notes (shape `"text"` only). Preserves independent selection, editing, width and leaders while aligning wrapped continuation lines to the widest marker in the group. */
  readonly alignGroup?: string;
  /** Pinned: Move, Rotate, trims, splits and Delete refuse it until it is unpinned. */
  readonly pinned?: boolean;
  readonly text?: string;
  /** For a generated caption, text (or a detail spot’s textOverride) is the editable fallback for older readers. */
  readonly lengthLabel?: LengthLabel;
  /** Cap height, paper mm (a rich note's default run size). */
  readonly textSize?: number;
  /** Rich text: a wrapping box of styled paragraphs (`annotation/rich-text`). Its point is the box's top-left. */
  readonly note?: RichTextNote;
  /** Elements a text note speaks for (shape `"text"` only, up to `MAX_NOTE_ABOUT_ELEMENTS`). Draws nothing; lint warns if any is deleted. */
  readonly aboutElementIds?: readonly string[];
  /** Figures (a live chart or a picture) on a sheet: points are the frame's top-left and bottom-right, paper mm. */
  readonly figure?: SheetFigureSpec;
  /** Field blocks on a sheet (`blocks/`): live text read from the model; the point is the box's top-left, paper mm. `textSize` and `note.box.width` style it. */
  readonly block?: FieldBlockSpec;
  /** Sheet review markups (`annotation/markups.ts`): non-printing felt-tip marker & highlighter ink on sheets (paper mm). */
  readonly markup?: SheetMarkupSpec;
  readonly deleted?: boolean;
}

export const PAPER_SIZES: Record<TitleBlockType, Vec2> = {
  arch_d_mutinybim: { x: 36 * 25.4, y: 24 * 25.4 },
  ansi_b_mutinybim: { x: 17 * 25.4, y: 11 * 25.4 },
  // ISO 216 trimmed sheet sizes in millimetres, in landscape orientation.
  iso_a0_mutinybim: { x: 1189, y: 841 },
  iso_a1_mutinybim: { x: 841, y: 594 },
  iso_a2_mutinybim: { x: 594, y: 420 },
  iso_a3_mutinybim: { x: 420, y: 297 },
  iso_a4_mutinybim: { x: 297, y: 210 },
};

/** A sheet's paper: its library title block's, else its built-in title block's. */
export function sheetPaperSize(sheet: { readonly props?: Pick<SheetProps, "titleBlock" | "titleBlockRow"> }): Vec2 {
  return sheet.props?.titleBlockRow?.definition.paperMm ?? PAPER_SIZES[sheet.props?.titleBlock ?? "arch_d_mutinybim"];
}

/**
 * The title block a sheet prints with. A library or custom title block
 * (`titleBlockRow`) draws in place of the built-in `titleBlock` the sheet
 * still stores (every sheet keeps one, ARCH D by default), so the row wins,
 * as it does for the paper and the drawing.
 */
export type SheetTitleBlockInUse =
  | { readonly source: "library"; readonly name: string; readonly rowId: string; readonly revision: number; readonly paperMm: Vec2 }
  | { readonly source: "built_in"; readonly name: TitleBlockType; readonly paperMm: Vec2 };

export function sheetTitleBlock(sheet: { readonly props?: Pick<SheetProps, "titleBlock" | "titleBlockRow"> }): SheetTitleBlockInUse {
  const row = sheet.props?.titleBlockRow;
  if (row) return { source: "library", name: row.name, rowId: row.id, revision: row.revision, paperMm: row.definition.paperMm };
  const name = sheet.props?.titleBlock ?? "arch_d_mutinybim";
  return { source: "built_in", name, paperMm: PAPER_SIZES[name] };
}

/** One title block and the sheets that print with it, as `create_sheet` takes it. */
export interface TitleBlockUse {
  readonly titleBlock: TitleBlockType;
  /** Absent: the built-in `titleBlock`. */
  readonly titleBlockRow?: TitleBlockRow;
  readonly sheetNumbers: readonly string[];
}

/**
 * The title blocks these sheets print with, most used first, then in sheet
 * order. The first is what the next sheet of the set should start with. A
 * library title block saved at two revisions is one entry, at the newer.
 */
export function titleBlocksInUse(sheets: Iterable<{ readonly number: string; readonly props?: Pick<SheetProps, "titleBlock" | "titleBlockRow">; readonly deleted?: boolean }>): readonly TitleBlockUse[] {
  const uses = new Map<string, { titleBlock: TitleBlockType; titleBlockRow?: TitleBlockRow; sheetNumbers: string[] }>();
  for (const { number, props, deleted } of sheets) {
    if (deleted) continue;
    const row = props?.titleBlockRow;
    const titleBlock = props?.titleBlock ?? "arch_d_mutinybim";
    const key = row ? `row:${row.id}` : `built_in:${titleBlock}`;
    const use = uses.get(key);
    if (!use) {
      uses.set(key, { titleBlock, ...(row ? { titleBlockRow: row } : {}), sheetNumbers: [number] });
      continue;
    }
    use.sheetNumbers.push(number);
    if (row && use.titleBlockRow && row.revision > use.titleBlockRow.revision) use.titleBlockRow = row;
  }
  return [...uses.values()].sort((a, b) => b.sheetNumbers.length - a.sheetNumbers.length);
}

export const DEFAULT_PLAN_SCALE = 48;
export const DEFAULT_DETAIL_SCALE = 8;
export const DEFAULT_CUT_HEIGHT_MM = 1219.2;
/** The default RCP projection looks up at the ceiling, with standard plan openings for context. */
export const DEFAULT_RCP_CUT_HEIGHT_MM = 2743.2;

/**
 * Common architectural scales offered in pickers, as model units per paper unit,
 * smallest drawing (largest number) first. `scaleLabel` prints these on imperial
 * sheets and `fitScale` (`layout/sheet-layout.ts`) walks them when shrinking a view.
 *
 * Full size (scale 1) is deliberately absent: on a detail view, scale 1 means
 * "not to scale" and prints SCALE: NONE (`drawing/views.ts`, `sheetScaleText`),
 * and schedules and diagrams store scale 1 as "no drawing scale".
 */
export const STANDARD_SCALES: ReadonlyArray<{ readonly scale: number; readonly label: string }> = [
  { scale: 384, label: '1/32" = 1\'-0"' },
  { scale: 192, label: '1/16" = 1\'-0"' },
  { scale: 128, label: '3/32" = 1\'-0"' },
  { scale: 96, label: '1/8" = 1\'-0"' },
  { scale: 64, label: '3/16" = 1\'-0"' },
  { scale: 48, label: '1/4" = 1\'-0"' },
  { scale: 32, label: '3/8" = 1\'-0"' },
  { scale: 24, label: '1/2" = 1\'-0"' },
  { scale: 16, label: '3/4" = 1\'-0"' },
  { scale: 12, label: '1" = 1\'-0"' },
  { scale: 8, label: '1 1/2" = 1\'-0"' },
  { scale: 4, label: '3" = 1\'-0"' },
  { scale: 2, label: '6" = 1\'-0"' },
];

/** Common engineering scales offered in pickers, as model units per paper unit. */
export const ENGINEERING_SCALES: ReadonlyArray<{ readonly scale: number; readonly label: string }> = [
  { scale: 120, label: '1" = 10\'' },
  { scale: 240, label: '1" = 20\'' },
  { scale: 360, label: '1" = 30\'' },
  { scale: 480, label: '1" = 40\'' },
  { scale: 600, label: '1" = 50\'' },
  { scale: 720, label: '1" = 60\'' },
  { scale: 1200, label: '1" = 100\'' },
  { scale: 2400, label: '1" = 200\'' },
  { scale: 6000, label: '1" = 500\'' },
  { scale: 24000, label: '1" = 2000\'' },
];

/** Format a single scale using engineering notation (`1" = 50'`, `1" = 5'`) or metric ratio (`1:500`). */
export function engineeringScaleLabel(scale: number, unitSystem?: "imperial" | "metric"): string {
  if (unitSystem === "metric") return `1:${Number(scale.toFixed(2))}`;
  const match = ENGINEERING_SCALES.find((s) => Math.abs(s.scale - scale) < 1e-9);
  if (match) return match.label;
  const feetPerInch = scale / 12;
  if (feetPerInch >= 1 && Math.abs(feetPerInch - Math.round(feetPerInch)) < 1e-6) {
    return `1" = ${Math.round(feetPerInch)}'`;
  }
  return `1:${Number(scale.toFixed(2))}`;
}

/**
 * The stationing a profile prints on a model in `units`: US feet on an
 * imperial model, metric on a metric one. A saved `stationStyle` is the
 * other system's pair when it disagrees, as a schedule column's pinned unit
 * is, so switching a model to metric switches its profiles too.
 */
export function profileStationStyle(units: "imperial" | "metric"): "us_feet" | "metric" {
  return units === "metric" ? "metric" : "us_feet";
}

/** Format differential horizontal and vertical scales (e.g. `1" = 50' H, 1" = 5' V`). */
export function dualScaleLabel(hScale: number, vScale: number, unitSystem?: "imperial" | "metric"): string {
  return `${engineeringScaleLabel(hScale, unitSystem)} H, ${engineeringScaleLabel(vScale, unitSystem)} V`;
}

/**
 * A drawing scale as a sheet prints it: an architect's scale (`1/4" = 1'-0"`) or
 * engineer's scale (`1" = 20'`) on an imperial set, else a ratio (`1:100`). A metric
 * set always prints the ratio, so 1:48 never reads as `1/4" = 1'-0"`.
 */
export function scaleLabel(scale: number, unitSystem?: "imperial" | "metric"): string {
  if (unitSystem === "metric") return `1:${Number(scale.toFixed(2))}`;
  return (
    STANDARD_SCALES.find((s) => Math.abs(s.scale - scale) < 1e-9)?.label ??
    ENGINEERING_SCALES.find((s) => Math.abs(s.scale - scale) < 1e-9)?.label ??
    `1:${Number(scale.toFixed(2))}`
  );
}
