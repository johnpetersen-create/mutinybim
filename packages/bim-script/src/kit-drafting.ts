import { distribute, drawPath, elevationMarker, groupsOf, regionBelow, type DraftDistributeSpec, type DraftElevationMarkerSpec, type DraftGroupInfo, type DraftPathSpec, type DraftPlaced, type DraftRegionBelowSpec } from "./kit-drafting-paths";
import {
  BREAKABLE_SHAPES,
  isReadonlyArray,
  DEFAULT_NOTE_SIZE_MM,
  DETAIL_LINE_STYLES,
  DRAFTING_CAD_STANDARDS_FEATURE,
  HATCH_PATTERNS,
  LINE_PATTERNS,
  LINE_WEIGHTS_2D,
  NOTE_LEADER_ARROWS,
  REGION_TONES,
  arcStartEndRadius,
  chainLines,
  analyzeAnnotationConflicts,
  canonicalJson,
  composeViewAnnotations,
  leaderRoutes,
  leadersOf,
  type ViewComposition,
  resolveReference,
  type LeaderRouteInView,
  checkDetailView,
  componentFormOf,
  componentOptionProblems,
  unitSystemOf,
  detailComponent,
  detailComponents,
  detailContentBounds,
  angularDimensionProblem,
  dimensionChainLimitProblem,
  documentIndex,
  layoutNote,
  lengthLabelText,
  type LengthLabel,
  type NoteRun,
  lineStyleFor,
  modifyCommand,
  noteAlignGroupColumns,
  noteContentFingerprint,
  polygonLines,
  rectangleLines,
  tangentEndArc,
  type AnnotationConflictOptions,
  type AnnotationConflictReport,
  type Command,
  type ComponentOptionDef,
  type ComponentOptionValue,
  type DetailCheckReport,
  type DetailLineStyleId,
  type DraftingCategory,
  type HatchPattern,
  type LinePattern,
  type LineStyle,
  type LineWeight2D,
  type ModelState,
  type ModifyOp,
  type NoteAlign,
  type NoteLeaderArrow,
  type NoteParagraph,
  type RegionTone,
  type TextReplaceOp,
  type Vec2,
  type ViewElement,
  graphicsProfileOf,
  paperTextWidth,
  type GraphicsProfile,
} from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import {
  DECK_BARE_SYMBOL,
  DECK_COMPOSITE_SYMBOL,
  NEGATIVE_MOMENT_SYMBOL,
  bareDeckNote,
  compositeDeckNote,
  PLAN_NOTE_KEYS,
  planLengthToken,
  rawPlanNoteOf,
  negativeMomentNote,
  planNoteOf,
  planNoteOptions,
  planSymbolLinkState,
  slabToscToken,
  slabToscFigure,
  withToscFigure,
  type PlanSymbolLinkState,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { refuseExtraUnit } from "./length-option";
import { resolveDrawingOwner } from "./sheet-reference";
import { hasSliceFeature, onWorking, sliceOf } from "./working";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { isModel3dTarget, resolveModel3dTarget, view3dForAnnotation, type Model3dTarget } from "./view3d-targets";

/**
 * `drafting`: first-class CAD drafting for detail views, plans, sections, and
 * sheets. Every coordinate, size, radius, offset, and thickness uses typed
 * `Measure` lengths (`units.in`, `units.ft`, `units.mm`) and dispatches through
 * the kernel's real drafting commands (`create_view`, `add_drawing_item`,
 * `create_text_note`, `modifyCommand`, `update_view_crop`).
 */

type AddDrawingItem = Extract<Command, { type: "add_drawing_item" }>;
type DimOf = NonNullable<AddDrawingItem["dim"]>;

const IN_MM = 25.4;

export interface DraftPoint {
  readonly x: Measure;
  readonly y: Measure;
}

export interface DraftStyleSpec {
  readonly lineStyle?: DetailLineStyleId;
  readonly weight?: LineWeight2D;
  readonly pattern?: LinePattern;
  /** Line ink for background and foreground details. For regions this controls the fill only. */
  readonly tone?: RegionTone;
  /** `#rrggbb` line colour. A halftone or screened `tone` still prints grey; a black-only print prints black. */
  readonly colour?: string;
  readonly category?: DraftingCategory;
  readonly group?: string;
  /**
   * A graphic style (`drafting.graphicStyle`) this item draws with. Its own `weight`, `pattern`, `tone` and fill
   * still win. Lines, rectangles, circles, arcs, polylines, splines and regions take a style.
   */
  readonly style?: string;
}

/** A reusable appearance for detail items. Every field is optional; one you leave out is not styled. */
export interface DraftGraphicStyleSpec {
  readonly name: string;
  /** `opaque` white, `transparent` (outline only), `hatch` (white under `hatch`), or `solid` (`grey`). Regions only. */
  readonly fill?: "opaque" | "transparent" | "hatch" | "solid";
  /** A CAD hatch pattern, with `fill: "hatch"`. */
  readonly hatch?: HatchPattern;
  /** Hatch line spacing on paper. */
  readonly spacing?: Measure;
  /** Shade for `fill: "solid"`, 0 black to 1 white. */
  readonly grey?: number;
  readonly tone?: RegionTone;
  /** Pen of a region's outline (the cut). */
  readonly cutPen?: LineWeight2D;
  /** Pen of lines, rectangles, circles, arcs, polylines and splines (projection). */
  readonly projectionPen?: LineWeight2D;
  readonly linePattern?: LinePattern;
  /**
   * A line role of a graphics profile: on a view that selects the profile, items naming this style print at the role's
   * width. The structural profile's roles: `reinforcement`, `primary_member`, `cut_outline`, `finished_grade`,
   * `secondary`, `annotation`, `material`. An item's own `weight` still wins. Ignored on views without a profile.
   */
  readonly lineRole?: string;
  readonly id?: string;
}

export interface DetailViewSpec {
  readonly name: string;
  /** Drawing scale denominator (default 16 = 3/4" = 1'-0"). Common: 8 (1-1/2"), 12 (1"), 16 (3/4"), 24 (1/2"), 48 (1/4"). */
  readonly scale?: number;
  readonly discipline?: string;
  readonly crop?: { readonly from: DraftPoint; readonly to: DraftPoint };
  /** The graphics profile the view's line widths come from. Left out, a structural detail takes `struct.usgs-1`; `null` takes none. */
  readonly graphicsProfile?: string | null;
  readonly id?: string;
}

export interface FitCropSpec {
  /** Paper-space margin around the tight content bounds (default 0.35 in). */
  readonly margin?: Measure;
  /** Minimum model-space margin if preferred over paper margin. */
  readonly modelMargin?: Measure;
}

export interface DraftLineSpec extends DraftStyleSpec {
  readonly view: string;
  readonly from: DraftPoint;
  readonly to: DraftPoint;
  readonly id?: string;
}

export type DraftRectGeometry =
  | { readonly corner: DraftPoint; readonly opposite: DraftPoint; readonly at?: undefined; readonly width?: undefined; readonly height?: undefined }
  | { readonly at: DraftPoint; readonly width: Measure; readonly height: Measure; readonly corner?: undefined; readonly opposite?: undefined };

export type DraftRectSpec = DraftStyleSpec & DraftRectGeometry & {
  readonly view: string;
  readonly id?: string;
};

export interface DraftChainSpec extends DraftStyleSpec {
  readonly view: string;
  readonly points: readonly DraftPoint[];
  readonly closed?: boolean;
  readonly id?: string;
}

export interface DraftPolygonSpec extends DraftStyleSpec {
  readonly view: string;
  readonly center: DraftPoint;
  readonly radius: Measure;
  readonly sides: number;
  readonly inscribed?: boolean;
  readonly rotationDeg?: number;
  readonly id?: string;
}

export interface DraftArcSpec extends DraftStyleSpec {
  readonly view: string;
  readonly center: DraftPoint;
  readonly start: DraftPoint;
  readonly end: DraftPoint;
  readonly clockwise?: boolean;
  readonly id?: string;
}

export interface DraftArcRadiusSpec extends DraftStyleSpec {
  readonly view: string;
  readonly start: DraftPoint;
  readonly end: DraftPoint;
  readonly radius: Measure;
  /** Point on the bulge side of the arc. */
  readonly toward: DraftPoint;
  readonly id?: string;
}

export interface DraftArcTangentSpec extends DraftStyleSpec {
  readonly view: string;
  readonly start: DraftPoint;
  /** Point behind `start` along the line this arc continues tangentially from. */
  readonly from: DraftPoint;
  readonly end: DraftPoint;
  readonly id?: string;
}

export interface DraftCircleSpec extends DraftStyleSpec {
  readonly view: string;
  readonly center: DraftPoint;
  readonly radius: Measure;
  readonly id?: string;
}

export interface DraftSplineSpec extends DraftStyleSpec {
  readonly view: string;
  readonly points: readonly DraftPoint[];
  readonly closed?: boolean;
  readonly id?: string;
}

export interface DraftRegionSpec extends DraftStyleSpec {
  readonly view: string;
  /** Closed polygon boundary (>= 3 vertices). Provide either `points` or `rect`. */
  readonly points?: readonly DraftPoint[];
  /** Rectangular shorthand boundary (`{ at, width, height }` or `{ corner, opposite }`). */
  readonly rect?: DraftRectGeometry;
  /** CAD hatch pattern (default `"diagonal"`, or `"solid"` when `masking: true`). */
  readonly hatch?: HatchPattern;
  /** Ink tone for figure-ground hierarchy: `"ink"` (default black), `"halftone"` (mid-grey), or `"screened"` (light grey). */
  readonly tone?: RegionTone;
  /** `#rrggbb` hatch line or solid fill colour, independent of the outline `colour`. A halftone/screened `tone` prints grey and Black-only prints monochrome. */
  readonly fillColour?: string;
  /**
   * Shade of a solid fill (`hatch: "solid"`), 0 black to 1 white; default 0.8 (light grey). `0` is a
   * solid black fill (a black band on a cover sheet, a poché), `0.5` a mid grey. A `tone` other than
   * ink lightens it.
   */
  readonly grey?: number;
  /** Opaque white masking region hiding geometry behind it. */
  readonly masking?: boolean;
  /** Draw boundary outline around region (default true). */
  readonly boundary?: boolean;
  /** Paper-space hatch spacing (e.g. `units.in(0.08)`). */
  readonly spacing?: Measure;
  readonly id?: string;
}

export interface DraftComponentSpec extends DraftStyleSpec {
  readonly view: string;
  /** 2D detail component id from `drafting.catalog(ctx)` (e.g. `"mechanical.hooded_louver"`, `"break_line"`, `"flow_arrow"`). */
  readonly symbol: string;
  readonly at: DraftPoint;
  readonly width?: Measure;
  readonly height?: Measure;
  readonly rotationDeg?: number;
  readonly mirror?: boolean;
  /**
   * A parametric component's options, from `drafting.catalog(ctx)` (e.g. `{ bar: "#5", hook: "180" }`,
   * `{ studs: 3 }`, `{ wall: units.in(0.375) }`). A length option takes a `Measure`; a choice takes its
   * value (a number is read as its text, so `hook: 180` is `"180"`). Unset options keep their defaults.
   */
  readonly options?: Readonly<Record<string, string | number | boolean | Measure>>;
  readonly id?: string;
}

/** A note split into the symbol's options, refused in words when it is too long. */
function planNoteOptionsOrRefuse(note: string): Record<string, string> {
  try {
    return planNoteOptions(note);
  } catch (e) {
    throw new ScriptRunError(`drafting.structuralSymbol: ${(e as Error).message}`);
  }
}

/** A length typed as text (`'3"'`) or measured (`units.in(3)`, printed in the project's units). */
type SymbolText = string | Measure;

export interface StructuralSymbolSpec {
  readonly view: string;
  readonly kind: "bare_deck" | "composite_deck" | "negative_moment";
  /** The symbol's bottom-left corner in the view. */
  readonly at: DraftPoint;
  /**
   * The note, written out. When given it is used as is (manual mode) and the fields below are ignored.
   * Lines are separated by a new line.
   */
  readonly note?: string;
  /** What the engineer states; a missing field is left out of the note, never filled in. */
  readonly fields?: {
    readonly profile?: string;
    readonly gauge?: string;
    readonly deckType?: string;
    readonly reference?: string;
    readonly instructions?: string;
    readonly topping?: SymbolText;
    readonly total?: SymbolText;
    readonly wwr?: string;
    readonly tosc?: SymbolText;
    readonly barSize?: string;
    readonly barLength?: SymbolText;
    readonly spacing?: SymbolText;
    readonly cover?: SymbolText;
    readonly location?: string;
  };
  /** A deck slab whose top elevation the TOSC line should state (composite deck only). Only that line is linked. */
  readonly slab?: string;
  /** Layout and size options (printed mm lengths take a Measure); see `drafting.catalog(ctx)`. */
  readonly options?: Readonly<Record<string, string | number | boolean | Measure>>;
  readonly rotationDeg?: number;
  readonly id?: string;
}

export interface StructuralSymbolLink {
  readonly itemId: string;
  readonly slabId: string;
  readonly state: PlanSymbolLinkState;
  readonly stated: string | null;
  readonly current: string | null;
}

/** One option of a parametric detail component, as `drafting.catalog` lists it. */
export interface CatalogComponentOption {
  readonly name: string;
  readonly label: string;
  readonly kind: "choice" | "count" | "length" | "flag" | "text";
  readonly values?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly minIn?: number;
  readonly maxIn?: number;
  readonly maxLength?: number;
  readonly default: string | number | boolean;
  readonly help?: string;
}

const inches = (mmValue: number): number => Math.round((mmValue / IN_MM) * 10000) / 10000;

function catalogOptions(symbolId: string): { readonly options?: readonly CatalogComponentOption[] } {
  const form = componentFormOf(symbolId);
  if (!form || form.options.length === 0) return {};
  return {
    options: form.options.map((d): CatalogComponentOption => {
      const base = { name: d.name, label: d.label, ...(d.help ? { help: d.help } : {}) };
      switch (d.kind) {
        case "choice":
          return { ...base, kind: d.kind, values: [...d.values], default: d.default };
        case "count":
          return { ...base, kind: d.kind, min: d.min, max: d.max, default: d.default };
        case "length":
          return { ...base, kind: d.kind, minIn: inches(d.minMm), maxIn: inches(d.maxMm), default: inches(d.default) };
        case "flag":
          return { ...base, kind: d.kind, default: d.default };
        case "text":
          return { ...base, kind: d.kind, maxLength: d.maxLength, default: d.default };
      }
    }),
  };
}

export interface DraftRepeatSpec extends DraftStyleSpec {
  readonly view: string;
  readonly symbol: string;
  readonly from: DraftPoint;
  readonly to: DraftPoint;
  readonly spacing?: Measure;
  readonly width?: Measure;
  readonly height?: Measure;
  readonly id?: string;
}

export interface DraftBattSpec extends DraftStyleSpec {
  readonly view: string;
  readonly from: DraftPoint;
  readonly to: DraftPoint;
  readonly thickness: Measure;
  readonly id?: string;
}

export interface DraftBreakLineSpec extends DraftStyleSpec {
  readonly view: string;
  readonly from: DraftPoint;
  readonly to: DraftPoint;
  /** Optional masking strip on one side of the break line to cleanly hide truncated geometry (`"left"` / `"right"` relative to `from → to`, or `"none"`). */
  readonly maskSide?: "left" | "right" | "none";
  /** Depth of the masking strip when `maskSide` is `"left"` or `"right"` (default 6 in). */
  readonly maskDepth?: Measure;
  /**
   * What this break stops: ids of lines, regions and circles in the same view, or what `drafting.path` returned.
   * Those that cross the break are not drawn past it (the left of `from` to `to`, or the right with
   * `maskSide: "right"`). Nothing is masked and their geometry is kept. They, the rest of their groups and the
   * break join one detail group.
   */
  readonly cuts?: readonly (string | DraftPlaced)[];
  readonly id?: string;
}

/**
 * A leader's target on a plan, section, elevation or detail: an element or a drawn item the arrow follows, at one of
 * its named points (`start`, `end`, `mid`, `center`, `insertion`, `edge_left`, `edge_right`, and for a footing or
 * column the middle of a box side `edge_minx`, `edge_maxx`, `edge_miny`, `edge_maxy`). Made by `drafting.follow`.
 */
export interface DraftFollow {
  readonly follows: string;
  readonly anchor?: string;
  /** For a drawn item with several points: which one. */
  readonly index?: number;
}

export interface DraftLeaderSpec {
  /**
   * Where the arrow points, in the owner's coordinates. On a locked saved 3D view it can instead be a
   * place in the model, which the arrow then follows: a model point `{ x, y, z }`, or a point on an
   * element `{ element, at?: "center" | "top" | "bottom" | { x, y, z } }`. On a plan, section, elevation or detail it can
   * be `drafting.follow(target, anchor)`: the arrow then follows that element or item, and is only drawn where it last
   * pointed if the target is gone.
   */
  readonly to: DraftPoint | Model3dTarget | DraftFollow;
  /** `"auto"` (default) computes a crisp horizontal landing shoulder off the note box; pass a point for an explicit elbow or `null` for a straight leader. */
  readonly elbow?: "auto" | DraftPoint | null;
  /** Arrowhead terminator (`"filled_arrow"` default when CAD standards are active, `"arrow"` otherwise). */
  readonly arrow?: NoteLeaderArrow;
  /**
   * `"auto"`: the path is chosen when the view is drawn (straight, or with one or two bends, around the view's other
   * notes, leaders and dimensions), and chosen again whenever something moves. The tip is still `to`. Leave `elbow` out.
   * On a plan, section, elevation or detail only. Check the result with `drafting.leaderRoutes`.
   */
  readonly route?: "auto";
}

function isDraftFollow(target: unknown): target is DraftFollow {
  return typeof target === "object" && target !== null && "follows" in target && typeof target.follows === "string";
}

export interface DraftNoteSpec {
  readonly view: string;
  /**
   * Top-left corner of the note box: view coordinates in a view; on a sheet, paper millimetres from the sheet's top-left corner (y down);
   * on a locked saved 3D view, a place in its picture (`documents.pointIn3dView`).
   */
  readonly at: DraftPoint;
  /** Plain multi-line text (newlines become paragraphs). Provide either `text` or `paragraphs`. */
  readonly text?: string;
  /** Full rich-text paragraphs (bold, italic, underline, lists, alignment). */
  readonly paragraphs?: readonly NoteParagraph[];
  /** Paper-space wrapping width (default `units.in(2.4)`). */
  readonly width?: Measure;
  /** Optional fixed paper-space box height; omit or pass `null` to grow with the text. */
  readonly height?: Measure | null;
  /** Paper-space cap height (default `units.in(0.09375)` = 3/32"). */
  readonly textHeight?: Measure;
  readonly align?: NoteAlign;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  /** Opaque paper-white background mask behind the note (default true when supported). */
  readonly mask?: boolean;
  readonly textStyleId?: string;
  readonly leaders?: readonly DraftLeaderSpec[];
  /** Explicit view-scoped alignment group name so separately editable notes align wrapped lines to the group's widest marker. */
  readonly alignGroup?: string;
  /** Element IDs this note speaks for (up to 50). Draws nothing; lint warns if any named element is deleted. */
  readonly about?: readonly string[];
  readonly id?: string;
}

export interface DraftEditNoteSpec {
  /** The text note's id (what `drafting.note` returned, or its id in the model). */
  readonly note: string;
  /** New plain multi-line text (newlines become paragraphs). Mutually exclusive with `paragraphs` and patch fields. */
  readonly text?: string;
  /** New rich-text paragraphs (bold, italic, underline, lists, alignment). Mutually exclusive with patch fields. */
  readonly paragraphs?: readonly NoteParagraph[];
  /** Targeted find-and-replace ops preserving run styles (bold, italic, size, list levels) without resending the whole note. */
  readonly replace?: readonly TextReplaceOp[];
  /** Append new text (newlines become paragraphs) or rich paragraphs to the end of the note. */
  readonly append?: string | readonly NoteParagraph[];
  /** Insert text or rich paragraphs at a 0-based paragraph index without resending existing paragraphs. */
  readonly insertAt?: { readonly at: number; readonly text?: string; readonly paragraphs?: readonly NoteParagraph[] };
  /** Remove paragraphs by 0-based index. */
  readonly removeParagraphs?: readonly number[];
  /** New paper-space cap height; absent keeps the note's. */
  readonly textHeight?: Measure;
  readonly align?: NoteAlign;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  /** Turn the paper-white background mask on or off; absent keeps it. */
  readonly mask?: boolean;
  /** Assign this note to a named alignment group in its view/sheet, or pass `null` to remove it from any group. Absent keeps the current group. */
  readonly alignGroup?: string | null;
  /** Replace the element IDs this note speaks for (up to 50), or pass `[]` / `null` to clear. Absent keeps the existing list. */
  readonly about?: readonly string[] | null;
}

export interface CalloutStackEntry {
  /** A literal note, or words interleaved with sizes that follow the model display units. */
  readonly text: string | readonly (string | Measure)[];
  /** One target point or multiple target points for a multi-leader callout. */
  readonly to?: DraftPoint | readonly DraftPoint[];
  readonly arrow?: NoteLeaderArrow;
  readonly bold?: boolean;
  readonly id?: string;
}

export interface DraftCalloutStackSpec {
  readonly view: string;
  /** `"left"` places right-aligned notes to the left of `x`; `"right"` places left-aligned notes to the right of `x`. */
  readonly side: "left" | "right";
  /** Inner margin line x-coordinate (closest to the detail geometry). */
  readonly x: Measure;
  /** Top y-coordinate of the first callout note. */
  readonly topY: Measure;
  /** Paper-space width of every callout box (default `units.in(2.4)`). */
  readonly width?: Measure;
  /** Paper-space cap height (default `units.in(0.09375)` = 3/32"). */
  readonly textHeight?: Measure;
  /** Paper-space vertical gap between stacked callouts (default `units.in(0.11)`). */
  readonly gap?: Measure;
  /** Opaque paper-white background mask behind each callout (default true when supported). */
  readonly mask?: boolean;
  /** Default leader arrowhead (default `"filled_arrow"` when supported). */
  readonly arrow?: NoteLeaderArrow;
  readonly notes: readonly CalloutStackEntry[];
}

export interface DraftDetailTitleSpec {
  readonly view: string;
  /** Top-left position of the title block inside the drafting view. */
  readonly at: DraftPoint;
  readonly title: string;
  readonly subtitle?: string;
  /** Paper-space width for title wrapping & default underline length (default `units.in(5.5)`). */
  readonly width?: Measure;
  /** Explicit view-space underline length (overrides paper width). */
  readonly ruleLength?: Measure;
  /** Title cap height on paper (default `units.in(0.14)`). */
  readonly textHeight?: Measure;
  /** Draw heavy underline rule beneath title (default true). */
  readonly underline?: boolean;
  readonly id?: string;
}

/** How far a dimension's text is moved from where it prints by itself, on paper. */
export interface DimensionTextMove {
  /** Along the dimension line: right, or up for a vertical one. */
  readonly along?: Measure;
  /** Away from the dimension line, on the side the text already sits; negative crosses the line. */
  readonly off?: Measure;
}

/** What a dimension's printed text can take, whatever kind it is and whichever view it is in. */
export interface DimensionTextSpec {
  /** Moves the text by hand: one move, or for a chain one per printed measurement in the order they read (null leaves that one where it prints by itself). */
  readonly textMove?: DimensionTextMove | readonly (DimensionTextMove | null)[];
  /** An opaque background under the text, so a grid line or other linework behind it doesn't cross the words. */
  readonly mask?: boolean;
}

const DIMENSION_TEXT_MOVE_OPTIONS = knownOptionKeys<DimensionTextMove>({ along: true, off: true });

/** A dimension's stored text move and background, from a script's own measures. */
export function dimensionTextFields(spec: DimensionTextSpec, where: string): Pick<DimOf, "textMoves" | "mask"> {
  const move = spec.textMove;
  const one = (m: DimensionTextMove | null, index?: number) => {
    if (!m) return null;
    const label = index === undefined ? `${where}.textMove` : `${where}.textMove[${index}]`;
    assertKnownOptions(m, DIMENSION_TEXT_MOVE_OPTIONS, label);
    return { ...(m.along ? { along: mm(m.along, `${label}.along`) } : {}), ...(m.off ? { off: mm(m.off, `${label}.off`) } : {}) };
  };
  return {
    ...(move ? { textMoves: isReadonlyArray(move) ? move.map(one) : [one(move)] } : {}),
    ...(spec.mask !== undefined ? { mask: spec.mask } : {}),
  };
}

export interface DraftDimensionSpec extends DimensionTextSpec {
  readonly view: string;
  /** Start point (for a 2-point dimension). Provide either `from`/`to` or `points` (>= 2 points for a chain). */
  readonly from?: DraftPoint;
  readonly to?: DraftPoint;
  /** Two or more points (at most 50): three or more draw one continuous chain, a dimension between each neighbouring pair. */
  readonly points?: readonly DraftPoint[];
  /**
   * How several `points` are measured: "continuous" (default for three or
   * more: end to end) or "baseline" (each from the first, stacked). Two
   * points draw one dimension unless a chain is named.
   */
  readonly chain?: "continuous" | "baseline";
  /** Paper-space offset from measured points to the dimension line (default `units.in(0.35)`). For `angular`, the arc's radius on paper. */
  readonly offset?: Measure;
  /** `angular`: `points` is the vertex, then a point on each arm; prints the angle between the arms (at most 180°). */
  /**
   * `spot_elevation`: a native spot elevation. `from` is the point it marks and `to` where its text sits. Give the
   * elevation as `textOverride` (a drawn detail has no model height to read), or `refs` to a model element.
   */
  readonly kind?: "linear" | "aligned" | "angular" | "spot_elevation";
  readonly prefix?: string;
  readonly suffix?: string;
  readonly textOverride?: string;
  readonly direction?: DimOf["direction"];
  readonly refs?: DimOf["refs"];
  readonly style?: DimOf["style"];
  readonly id?: string;
}

export type DraftModifyOp =
  | { readonly op: "move"; readonly dx: Measure; readonly dy: Measure; readonly disjoin?: boolean }
  | { readonly op: "copy"; readonly dx: Measure; readonly dy: Measure; /** A dimension or note that follows something not copied with it refuses the copy; true copies it as fixed positions instead. */ readonly detachReferences?: boolean }
  | { readonly op: "rotate"; readonly center: DraftPoint; readonly angleDeg: number; readonly copy?: boolean }
  | { readonly op: "scale"; readonly center: DraftPoint; readonly factor: number }
  | { readonly op: "mirror"; readonly axisFrom: DraftPoint; readonly axisTo: DraftPoint; readonly copy?: boolean }
  | { readonly op: "linear_array"; readonly dx: Measure; readonly dy: Measure; readonly count: number; readonly group?: boolean }
  | { readonly op: "radial_array"; readonly center: DraftPoint; readonly angleDeg: number; readonly count: number; readonly group?: boolean }
  | { readonly op: "align"; readonly from: DraftPoint; readonly axisFrom: DraftPoint; readonly axisTo: DraftPoint }
  | { readonly op: "offset"; readonly distance: Measure; readonly side: DraftPoint; readonly copy?: boolean }
  | { readonly op: "trim_corner"; readonly keepA: DraftPoint; readonly keepB: DraftPoint }
  | { readonly op: "trim_single"; readonly boundaryId: string; readonly pick: DraftPoint }
  | { readonly op: "trim_multiple"; readonly boundaryId: string; readonly picks: readonly DraftPoint[] }
  | { readonly op: "trim"; readonly boundaryId: string; readonly keep: DraftPoint }
  | { readonly op: "extend"; readonly boundaryId: string; readonly near: DraftPoint }
  | { readonly op: "split"; readonly at: DraftPoint; readonly to?: DraftPoint }
  | { readonly op: "split_gap"; readonly at: DraftPoint; readonly gap: Measure }
  | { readonly op: "fillet"; readonly radius: Measure; readonly near1?: DraftPoint; readonly near2?: DraftPoint }
  | { readonly op: "chamfer"; readonly distanceA: Measure; readonly distanceB?: Measure; readonly near1?: DraftPoint; readonly near2?: DraftPoint }
  | { readonly op: "drag_end"; readonly end: 0 | 1 | "start" | "end"; readonly to: DraftPoint; readonly disjoin?: boolean }
  | { readonly op: "pin" | "unpin" | "delete" }
  | { readonly op: "match_type"; readonly sourceId: string };

export interface DraftModifySpec {
  readonly view: string;
  readonly items: readonly string[];
  readonly op: DraftModifyOp;
}

export interface DraftGroupSpec {
  readonly view: string;
  readonly items: readonly string[];
  readonly group: string;
}

export interface DraftAlignNotesSpec {
  /** View or sheet that owns every note in `notes`. Cross-view selection is refused. */
  readonly view: string;
  /** Text note item ids to assign to (or remove from, with `group: null`) the alignment group. */
  readonly notes: readonly string[];
  /** Named alignment group scoped to `view`, or `null` to remove the notes from any alignment group. */
  readonly group: string | null;
}

export interface DraftNoteAlignGroupInfo {
  readonly group: string;
  readonly notes: readonly string[];
  /** Shared paper-mm column where wrapped body lines align, or null when no member has a leading marker. */
  readonly columnMm: number | null;
}

interface OwnerInfo {
  readonly id: string;
  readonly scale: number;
  readonly isSheet: boolean;
  readonly view?: ViewElement;
}

function mm(m: Measure, what: string): number {
  if (m.kind !== "length") throw new ScriptRunError(`${what} is a length; got ${m.kind}.`);
  refuseExtraUnit(m, what);
  return Math.round(measureIn(m, "mm") * 1000) / 1000;
}

function ptMm(p: DraftPoint, what: string): Vec2 {
  return { x: mm(p.x, `${what}.x`), y: mm(p.y, `${what}.y`) };
}

const isMeasure = (v: unknown): v is Measure => typeof v === "object" && v !== null && "kind" in v && "value" in v;

/** A script's component options as stored: lengths in mm, choices as text; refused in words when the component doesn't take them. */
function componentOptionsOf(ctx: ScriptContext, symbol: string, given: Readonly<Record<string, string | number | boolean | Measure>>): Record<string, ComponentOptionValue> {
  return onWorking(ctx, "drafting.component", (model) => {
    const form = componentFormOf(symbol);
    const byName = new Map<string, ComponentOptionDef>((form?.options ?? []).map((d) => [d.name, d]));
    const out: Record<string, ComponentOptionValue> = {};
    for (const [name, value] of Object.entries(given)) {
      const def = byName.get(name);
      if (def?.kind === "length") {
        if (!isMeasure(value)) throw new ScriptRunError(`drafting.component: option "${name}" of "${symbol}" is a length; pass units.in(…) or units.mm(…), not ${JSON.stringify(value)}.`);
        out[name] = mm(value, `component.options.${name}`);
      } else if (isMeasure(value)) {
        throw new ScriptRunError(`drafting.component: option "${name}" of "${symbol}" is not a length; pass ${def?.kind === "count" ? "a whole number" : def?.kind === "flag" ? "true or false" : "its value as text"}.`);
      } else out[name] = def?.kind === "choice" && typeof value === "number" ? String(value) : value;
    }
    const problems = componentOptionProblems(symbol, form, out, unitSystemOf(model));
    if (problems.length > 0) throw new ScriptRunError(`drafting.component: ${problems.join(" ")} (drafting.catalog(ctx) lists each component's options.)`);
    return out;
  });
}

/** A view that takes no 2D linework: a schedule, or a 3D view (which takes notes, tags and dimensions once locked). */
function ownerView(view: ViewElement, caller: string): OwnerInfo {
  if (view.viewType === "schedule") throw new ScriptRunError(`${caller}: "${view.name}" is a schedule view and does not accept 2D drafting.`);
  if (view.viewType === "three_d") {
    if (caller !== "drafting.note") {
      throw new ScriptRunError(`${caller}: "${view.name}" is a 3D view and does not accept 2D linework. Once it is locked (documents.setView(ctx, view, { locked: true })) it takes notes (drafting.note), tags (documents.tag, documents.autoTag) and dimensions (documents.dimension); draw linework in a detail view or on the sheet.`);
    }
    view3dForAnnotation(view, caller);
    return { id: view.id, scale: view.props?.scale ?? 48, isSheet: false, view };
  }
  return { id: view.id, scale: view.props?.scale ?? 16, isSheet: false, view };
}

function resolveOwner(ctx: ScriptContext, model: ModelState, ref: string, caller: string): OwnerInfo {
  const owner = resolveDrawingOwner(ctx, model, ref, "exact");
  return owner.kind === "view" ? ownerView(owner, caller) : { id: owner.id, scale: 1, isSheet: true };
}

// A report on part of a drawing reads as a clean or empty one, so these helpers refuse a partial read.
// A detail created in this run owns only the items the script just drew. Plans and sections
// can project existing model geometry even when their view record is new.
function requireWholeDrawing(ctx: ScriptContext, view: ViewElement, helper: string): void {
  const slice = sliceOf(ctx);
  if (slice && view.viewType === "detail" && !Object.hasOwn(slice.elements, view.id)) return;
  if (slice?.areaOnly) throw new ScriptReadError(`${helper} needs the whole drawing. Run again without a level or zone.`);
  if (!slice?.complete) throw new ScriptReadError(`${helper} needs the whole drawing. Set reads: { all: true } and run again.`);
}

function ownerOf(ctx: ScriptContext, ref: string, caller: string): OwnerInfo {
  return onWorking(ctx, caller, (m) => resolveOwner(ctx, m, ref, caller));
}

/** The graphics profile the view `ref` draws with, or null (a sheet, or a view without one). */
function profileOfView(ctx: ScriptContext, ref: string, caller: string): GraphicsProfile | null {
  return onWorking(ctx, caller, (m) => {
    const owner = resolveOwner(ctx, m, ref, caller);
    return owner.view ? graphicsProfileOf(m, owner.view) : null;
  });
}

function styleProps(spec: DraftStyleSpec): {
  readonly lineStyle?: LineStyle;
  readonly category?: DraftingCategory;
  readonly detailGroup?: string;
  readonly styleRef?: string;
} {
  const named: LineStyle = spec.lineStyle ? lineStyleFor(spec.lineStyle) : {};
  const lineStyle: LineStyle = {
    ...named,
    ...(spec.weight ? { weight: spec.weight } : {}),
    ...(spec.pattern ? { pattern: spec.pattern } : {}),
    ...(spec.tone !== undefined ? { tone: spec.tone } : {}),
    ...(spec.colour !== undefined ? { colour: spec.colour } : {}),
  };
  return {
    ...(Object.keys(lineStyle).length > 0 ? { lineStyle } : {}),
    ...(spec.category ? { category: spec.category } : {}),
    ...(spec.group ? { detailGroup: spec.group } : {}),
    ...(spec.style ? { styleRef: spec.style } : {}),
  };
}

function rectCorners(geom: DraftRectGeometry, what: string): readonly [Vec2, Vec2] {
  if (geom.at !== undefined) {
    const a = ptMm(geom.at, `${what}.at`);
    const w = mm(geom.width, `${what}.width`);
    const h = mm(geom.height, `${what}.height`);
    return [a, { x: a.x + w, y: a.y + h }];
  }
  return [ptMm(geom.corner, `${what}.corner`), ptMm(geom.opposite, `${what}.opposite`)];
}

function calloutParagraphs(entry: CalloutStackEntry, align: NoteAlign, units: LengthLabel["units"]): NoteParagraph[] {
  if (typeof entry.text === "string") return paragraphsFromSpec({ text: entry.text, align, bold: entry.bold });
  const style = entry.bold ? { bold: true } : {};
  let runs: NoteRun[] = [];
  const paragraphs: NoteParagraph[] = [{ align, runs }];
  for (const part of entry.text) {
    if (typeof part === "string") {
      for (const [i, text] of part.split(/\r?\n/).entries()) {
        if (i) {
          runs = [];
          paragraphs.push({ align, runs });
        }
        if (text) runs.push({ text, ...style });
      }
    } else {
      if (!isMeasure(part)) throw new ScriptRunError("drafting.calloutStack: give text or a length for each part of the note.");
      const lengthLabel: LengthLabel = { kind: "length", format: "size", mm: mm(part, "calloutStack.text"), units, prefix: "", suffix: "" };
      runs.push({ text: lengthLabelText(lengthLabel), lengthLabel, ...style });
    }
  }
  if (!paragraphs.some((p) => p.runs.length)) throw new ScriptRunError("drafting.calloutStack requires non-empty text.");
  return paragraphs;
}

function paragraphsFromSpec(spec: Pick<DraftNoteSpec, "text" | "paragraphs" | "align" | "bold" | "italic" | "underline">, caller = "drafting.note"): NoteParagraph[] {
  if (spec.paragraphs && spec.paragraphs.length > 0) {
    return spec.paragraphs.map((p) => ({
      ...(p.align ? { align: p.align } : {}),
      ...(p.list ? { list: p.list } : {}),
      runs: p.runs.map((r) => ({ ...r })),
    }));
  }
  const raw = spec.text ?? "";
  const lines = raw.split(/\r?\n/);
  if (lines.length === 0 || (lines.length === 1 && lines[0] === "")) {
    throw new ScriptRunError(`${caller} requires non-empty \`text\` or \`paragraphs\`.`);
  }
  return lines.map((line) => ({
    ...(spec.align ? { align: spec.align } : {}),
    runs: [
      {
        text: line,
        ...(spec.bold ? { bold: true } : {}),
        ...(spec.italic ? { italic: true } : {}),
        ...(spec.underline ? { underline: true } : {}),
      },
    ],
  }));
}

/** Auto-compute a clean dead-level horizontal shoulder elbow off the left or right edge of a note box. */
function autoElbow(atMm: Vec2, widthPaperMm: number, firstLineMidPaperMm: number, scale: number, toMm: Vec2): Vec2 {
  const boxWidthModel = widthPaperMm * scale;
  const shoulderModel = 0.18 * IN_MM * scale;
  const centerX = atMm.x + boxWidthModel / 2;
  const attachY = atMm.y - firstLineMidPaperMm * scale;
  const onRight = toMm.x >= centerX;
  return {
    x: Math.round((onRight ? atMm.x + boxWidthModel + shoulderModel : atMm.x - shoulderModel) * 1000) / 1000,
    y: Math.round(attachY * 1000) / 1000,
  };
}

function convertModifyOp(op: DraftModifyOp): ModifyOp {
  switch (op.op) {
    case "move":
      return { op: "move", delta: { x: mm(op.dx, "move.dx"), y: mm(op.dy, "move.dy") }, ...(op.disjoin ? { disjoin: true } : {}) };
    case "copy":
      return { op: "copy", delta: { x: mm(op.dx, "copy.dx"), y: mm(op.dy, "copy.dy") }, ...(op.detachReferences ? { detachReferences: true } : {}) };
    case "rotate":
      return { op: "rotate", center: ptMm(op.center, "rotate.center"), angleDeg: op.angleDeg, ...(op.copy ? { copy: true } : {}) };
    case "scale":
      return { op: "scale", center: ptMm(op.center, "scale.center"), factor: op.factor };
    case "mirror":
      return { op: "mirror", a: ptMm(op.axisFrom, "mirror.axisFrom"), b: ptMm(op.axisTo, "mirror.axisTo"), ...(op.copy ? { copy: true } : {}) };
    case "linear_array":
      return { op: "array", delta: { x: mm(op.dx, "linear_array.dx"), y: mm(op.dy, "linear_array.dy") }, count: op.count, ...(op.group ? { group: true } : {}) };
    case "radial_array":
      return { op: "polar_array", center: ptMm(op.center, "radial_array.center"), angleDeg: op.angleDeg, count: op.count, ...(op.group ? { group: true } : {}) };
    case "align":
      return { op: "align", from: ptMm(op.from, "align.from"), a: ptMm(op.axisFrom, "align.axisFrom"), b: ptMm(op.axisTo, "align.axisTo") };
    case "offset":
      return { op: "offset", distance: mm(op.distance, "offset.distance"), side: ptMm(op.side, "offset.side"), ...(op.copy !== undefined ? { copy: op.copy } : {}) };
    case "trim_corner":
      return { op: "trim_extend_corner", keep1: ptMm(op.keepA, "trim_corner.keepA"), keep2: ptMm(op.keepB, "trim_corner.keepB") };
    case "trim_single":
      return { op: "trim_extend_single", boundaryId: op.boundaryId, keep: ptMm(op.pick, "trim_single.pick") };
    case "trim_multiple":
      return { op: "trim_extend_multiple", boundaryId: op.boundaryId, keeps: op.picks.map((p, i) => ptMm(p, `trim_multiple.picks[${i}]`)) };
    case "trim":
      return { op: "trim", boundaryId: op.boundaryId, keep: ptMm(op.keep, "trim.keep") };
    case "extend":
      return { op: "extend", boundaryId: op.boundaryId, near: ptMm(op.near, "extend.near") };
    case "split":
      return { op: "split", at: ptMm(op.at, "split.at"), ...(op.to ? { to: ptMm(op.to, "split.to") } : {}) };
    case "split_gap":
      return { op: "split_gap", at: ptMm(op.at, "split_gap.at"), gap: mm(op.gap, "split_gap.gap") };
    case "fillet":
      return {
        op: "fillet_arc",
        radius: mm(op.radius, "fillet.radius"),
        ...(op.near1 ? { near1: ptMm(op.near1, "fillet.near1") } : {}),
        ...(op.near2 ? { near2: ptMm(op.near2, "fillet.near2") } : {}),
      };
    case "chamfer": {
      const d1 = mm(op.distanceA, "chamfer.distanceA");
      return {
        op: "chamfer",
        d1,
        ...(op.distanceB ? { d2: mm(op.distanceB, "chamfer.distanceB") } : {}),
        ...(op.near1 ? { near1: ptMm(op.near1, "chamfer.near1") } : {}),
        ...(op.near2 ? { near2: ptMm(op.near2, "chamfer.near2") } : {}),
      };
    }
    case "drag_end":
      return {
        op: "move_end",
        end: op.end === 0 || op.end === "start" ? "start" : "end",
        to: ptMm(op.to, "drag_end.to"),
        ...(op.disjoin ? { disjoin: true } : {}),
      };
    case "pin":
    case "unpin":
    case "delete":
      return { op: op.op };
    case "match_type":
      return { op: "match_type", sourceId: op.sourceId };
  }
}

const STYLE_KEYS = knownOptionKeys<DraftGraphicStyleSpec>({
  name: true, fill: true, hatch: true, spacing: true, grey: true, tone: true, cutPen: true, projectionPen: true, linePattern: true, lineRole: true, id: true,
});
const CALLOUT_KEYS = knownOptionKeys<DraftCalloutStackSpec>({
  view: true, side: true, x: true, topY: true, width: true, textHeight: true, gap: true, mask: true, arrow: true, notes: true,
});
const ENTRY_KEYS = knownOptionKeys<CalloutStackEntry>({ text: true, to: true, arrow: true, bold: true, id: true });
const CONFLICT_KEYS = knownOptionKeys<AnnotationConflictOptions>({
  includeHatch: true, textClearanceMm: true, endToleranceMm: true, minOverlapAreaMm2: true, minSeverity: true, includeInventory: true,
  sheetId: true, extended: true, clearance: true, includePermitted: true,
});
type Clearance = NonNullable<AnnotationConflictOptions["clearance"]>;
const CLEARANCE_KEYS = knownOptionKeys<Clearance>({ defaultMm: true, rules: true });
const RULE_KEYS = knownOptionKeys<NonNullable<Clearance["rules"]>>({
  leader_leader: true, leader_text: true, text_text: true, text_linework: true, annotation_dimension: true, annotation_symbol: true, dimension_dimension: true,
});

const ITEM_STYLE = { lineStyle: true, weight: true, pattern: true, tone: true, colour: true, category: true, group: true, style: true } as const;
const VIEW_OPTIONS = knownOptionKeys<DetailViewSpec>({ name: true, scale: true, discipline: true, crop: true, graphicsProfile: true, id: true });
const PROFILE_OPTIONS = knownOptionKeys<{ view: string; profile: string | null }>({ view: true, profile: true });
const FIT_CROP_OPTIONS = knownOptionKeys<FitCropSpec>({ margin: true, modelMargin: true });
const LINE_OPTIONS = knownOptionKeys<DraftLineSpec>({ ...ITEM_STYLE, view: true, from: true, to: true, id: true });
const RECT_OPTIONS = knownOptionKeys<DraftRectSpec>({ ...ITEM_STYLE, view: true, corner: true, opposite: true, at: true, width: true, height: true, id: true });
const CHAIN_OPTIONS = knownOptionKeys<DraftChainSpec>({ ...ITEM_STYLE, view: true, points: true, closed: true, id: true });
const POLYGON_OPTIONS = knownOptionKeys<DraftPolygonSpec>({ ...ITEM_STYLE, view: true, center: true, radius: true, sides: true, inscribed: true, rotationDeg: true, id: true });
const ARC_OPTIONS = knownOptionKeys<DraftArcSpec>({ ...ITEM_STYLE, view: true, center: true, start: true, end: true, clockwise: true, id: true });
const ARC_RADIUS_OPTIONS = knownOptionKeys<DraftArcRadiusSpec>({ ...ITEM_STYLE, view: true, start: true, end: true, radius: true, toward: true, id: true });
const ARC_TANGENT_OPTIONS = knownOptionKeys<DraftArcTangentSpec>({ ...ITEM_STYLE, view: true, start: true, from: true, end: true, id: true });
const CIRCLE_OPTIONS = knownOptionKeys<DraftCircleSpec>({ ...ITEM_STYLE, view: true, center: true, radius: true, id: true });
const SPLINE_OPTIONS = knownOptionKeys<DraftSplineSpec>({ ...ITEM_STYLE, view: true, points: true, closed: true, id: true });
const REGION_OPTIONS = knownOptionKeys<DraftRegionSpec>({
  ...ITEM_STYLE, view: true, points: true, rect: true, hatch: true, fillColour: true, grey: true, masking: true, boundary: true, spacing: true, id: true,
});
const COMPONENT_OPTIONS = knownOptionKeys<DraftComponentSpec>({
  ...ITEM_STYLE, view: true, symbol: true, at: true, width: true, height: true, rotationDeg: true, mirror: true, options: true, id: true,
});
const STRUCTURAL_SYMBOL_OPTIONS = knownOptionKeys<StructuralSymbolSpec>({
  view: true, kind: true, at: true, note: true, fields: true, slab: true, options: true, rotationDeg: true, id: true,
});
const SYMBOL_FIELD_OPTIONS = knownOptionKeys<NonNullable<StructuralSymbolSpec["fields"]>>({
  profile: true, gauge: true, deckType: true, reference: true, instructions: true, topping: true, total: true, wwr: true, tosc: true,
  barSize: true, barLength: true, spacing: true, cover: true, location: true,
});
const REPEAT_OPTIONS = knownOptionKeys<DraftRepeatSpec>({
  ...ITEM_STYLE, view: true, symbol: true, from: true, to: true, spacing: true, width: true, height: true, id: true,
});
const BATT_OPTIONS = knownOptionKeys<DraftBattSpec>({ ...ITEM_STYLE, view: true, from: true, to: true, thickness: true, id: true });
/** The detail group a break and the items it stops share, and which items still have to join it. Groups listed are merged, never split. */
function breakGroup(ctx: ScriptContext, ownerId: string, spec: DraftBreakLineSpec): { readonly name: string; readonly join: readonly string[] } {
  const all = onWorking(ctx, "drafting.breakLine", (m) => Object.values(m.elements).filter((e): e is Extract<(typeof m.elements)[keyof typeof m.elements], { kind: "drawing_item" }> => e.kind === "drawing_item" && e.ownerId === ownerId));
  const byId = new Map(all.map((i) => [i.id as string, i]));
  const items = (spec.cuts ?? []).flatMap((c) => (typeof c === "string" ? [c] : c.items)).map((id) => {
    const item = byId.get(id);
    if (!item) throw new ScriptRunError(`drafting.breakLine: \`cuts\` names "${id}", which is not a drawing item in this view.`);
    if (!BREAKABLE_SHAPES.has(item.shape)) throw new ScriptRunError(`drafting.breakLine: a break can't stop the ${item.shape} "${id}". It stops lines, polylines, arcs, circles and regions.`);
    return item;
  });
  const groups = new Set(items.flatMap((i) => (i.detailGroup ? [i.detailGroup] : [])));
  const name = [...groups][0] ?? spec.id ?? ctx.id("brk-group");
  const members = [...items, ...all.filter((i) => i.detailGroup && groups.has(i.detailGroup))];
  return { name, join: [...new Set(members.filter((i) => i.detailGroup !== name).map((i) => i.id as string))] };
}

/**
 * A grout bed under a base plate or bearing: a trapezoid, because placed grout spreads past what bears on it.
 * `from` to `to` is the underside of the plate, and the bed lies to the right of that line (below it, going left to right).
 */
export interface DraftGroutBedSpec extends DraftStyleSpec {
  readonly view: string;
  readonly from: DraftPoint;
  readonly to: DraftPoint;
  readonly thickness: Measure;
  /** How far each sloped side runs out past the plate at the bottom. Default: the thickness, which draws 45 degrees. */
  readonly projection?: Measure;
  readonly id?: string;
}

const GROUT_BED_OPTIONS = knownOptionKeys<DraftGroutBedSpec>({ ...ITEM_STYLE, view: true, from: true, to: true, thickness: true, projection: true, id: true });

const BREAK_LINE_OPTIONS = knownOptionKeys<DraftBreakLineSpec>({ ...ITEM_STYLE, view: true, from: true, to: true, maskSide: true, maskDepth: true, cuts: true, id: true });
const NOTE_OPTIONS = knownOptionKeys<DraftNoteSpec>({
  view: true, at: true, text: true, paragraphs: true, width: true, height: true, textHeight: true, align: true, bold: true, italic: true, underline: true,
  mask: true, textStyleId: true, leaders: true, alignGroup: true, about: true, id: true,
});
const LEADER_OPTIONS = knownOptionKeys<DraftLeaderSpec>({ to: true, elbow: true, arrow: true, route: true });
const EDIT_NOTE_OPTIONS = knownOptionKeys<DraftEditNoteSpec>({
  note: true, text: true, paragraphs: true, replace: true, append: true, insertAt: true, removeParagraphs: true, textHeight: true,
  align: true, bold: true, italic: true, underline: true, mask: true, alignGroup: true, about: true,
});
const ALIGN_NOTES_OPTIONS = knownOptionKeys<DraftAlignNotesSpec>({ view: true, notes: true, group: true });
const DETAIL_TITLE_OPTIONS = knownOptionKeys<DraftDetailTitleSpec>({
  view: true, at: true, title: true, subtitle: true, width: true, ruleLength: true, textHeight: true, underline: true, id: true,
});
const DIMENSION_OPTIONS = knownOptionKeys<DraftDimensionSpec>({
  view: true, from: true, to: true, points: true, chain: true, offset: true, kind: true, prefix: true, suffix: true, textOverride: true,
  direction: true, refs: true, style: true, textMove: true, mask: true, id: true,
});

function checkConflictOptions(options: AnnotationConflictOptions, caller: string): void {
  assertKnownOptions(options, CONFLICT_KEYS, caller);
  if (options.clearance) assertKnownOptions(options.clearance, CLEARANCE_KEYS, `${caller}.clearance`);
  if (options.clearance?.rules) assertKnownOptions(options.clearance.rules, RULE_KEYS, `${caller}.clearance.rules`);
}

export const drafting = {
  /**
   * Stores a graphic style (an organization entry) that detail items and structural section sets can name, and
   * returns its id. A style never changes once stored: for a different look, store another. Pass the id as `style`
   * on `drafting.region`, `line`, `rect`, `polyline`, `spline`, `circle` or `arc`.
   */
  graphicStyle(ctx: ScriptContext, spec: DraftGraphicStyleSpec): string {
    assertKnownOptions(spec, STYLE_KEYS, "drafting.graphicStyle");
    const styleId = spec.id ?? ctx.id("gs");
    ctx.edit({
      type: "create_graphic_style",
      styleId,
      name: spec.name,
      ...(spec.fill ? { fill: spec.fill } : {}),
      ...(spec.hatch ? { hatch: spec.hatch } : {}),
      ...(spec.spacing ? { hatchSpacingMm: mm(spec.spacing, "graphicStyle.spacing") } : {}),
      ...(spec.grey !== undefined ? { grey: spec.grey } : {}),
      ...(spec.tone ? { tone: spec.tone } : {}),
      ...(spec.cutPen ? { cutPen: spec.cutPen } : {}),
      ...(spec.projectionPen ? { projectionPen: spec.projectionPen } : {}),
      ...(spec.linePattern ? { linePattern: spec.linePattern } : {}),
      ...(spec.lineRole ? { lineRole: spec.lineRole } : {}),
    });
    return styleId;
  },

  /**
   * Sets or clears (`profile: null`) the graphics profile of a detail view: the paper line widths its drafting and
   * annotation print at. Changes no geometry, wording or item. `struct.usgs-1` is the structural profile.
   */
  graphicsProfile(ctx: ScriptContext, spec: { readonly view: string; readonly profile: string | null }): void {
    assertKnownOptions(spec, PROFILE_OPTIONS, "drafting.graphicsProfile");
    const owner = ownerOf(ctx, spec.view, "drafting.graphicsProfile");
    if (!owner.view) throw new ScriptRunError("drafting.graphicsProfile works on a detail view, not a sheet.");
    ctx.edit({ type: "set_view_properties", viewId: owner.id, props: { graphicsProfile: spec.profile } });
  },

  /** Creates a 2D drafting detail view (default scale 16 = 3/4" = 1'-0"). */
  view(ctx: ScriptContext, spec: DetailViewSpec): string {
    assertKnownOptions(spec, VIEW_OPTIONS, "drafting.view");
    const viewId = spec.id ?? ctx.id("detail");
    const crop = spec.crop
      ? {
          min: {
            x: Math.min(mm(spec.crop.from.x, "Crop x"), mm(spec.crop.to.x, "Crop x")),
            y: Math.min(mm(spec.crop.from.y, "Crop y"), mm(spec.crop.to.y, "Crop y")),
          },
          max: {
            x: Math.max(mm(spec.crop.from.x, "Crop x"), mm(spec.crop.to.x, "Crop x")),
            y: Math.max(mm(spec.crop.from.y, "Crop y"), mm(spec.crop.to.y, "Crop y")),
          },
        }
      : undefined;
    ctx.edit({
      type: "create_view",
      viewId,
      name: spec.name,
      viewType: "detail",
      ...(crop ? { crop } : {}),
      props: {
        scale: spec.scale ?? 16,
        ...(spec.discipline ? { discipline: spec.discipline } : {}),
        ...(spec.graphicsProfile !== undefined ? { graphicsProfile: spec.graphicsProfile } : {}),
      },
    });
    return viewId;
  },

  /** Fits a drafting view's crop box tightly around all drawn items, notes, leaders, and dimensions with a clean margin. */
  fitCrop(ctx: ScriptContext, viewRef: string, opts: FitCropSpec = {}): { readonly min: Vec2; readonly max: Vec2; readonly itemCount: number } {
    assertKnownOptions(opts, FIT_CROP_OPTIONS, "drafting.fitCrop");
    const measured = onWorking(ctx, "drafting.fitCrop", (m) => {
      const owner = resolveOwner(ctx, m, viewRef, "drafting.fitCrop");
      if (!owner.view) throw new ScriptRunError("drafting.fitCrop operates on a view, not a sheet.");
      const bounds = detailContentBounds(m, owner.id);
      if (!bounds) throw new ScriptRunError(`drafting.fitCrop: view "${owner.view.name}" has no drawn items yet.`);
      const itemCount = (documentIndex(m).itemsByOwner.get(owner.id) ?? []).filter((i) => !i.deleted).length;
      const padMm = opts.modelMargin
        ? mm(opts.modelMargin, "fitCrop.modelMargin")
        : (opts.margin ? mm(opts.margin, "fitCrop.margin") : 0.35 * IN_MM) * owner.scale;
      const min = { x: Math.round((bounds.min.x - padMm) * 1000) / 1000, y: Math.round((bounds.min.y - padMm) * 1000) / 1000 };
      const max = { x: Math.round((bounds.max.x + padMm) * 1000) / 1000, y: Math.round((bounds.max.y + padMm) * 1000) / 1000 };
      return { viewId: owner.id, min, max, itemCount };
    });
    ctx.edit({ type: "set_view_crop", viewId: measured.viewId, crop: { min: measured.min, max: measured.max } });
    return { min: measured.min, max: measured.max, itemCount: measured.itemCount };
  },

  /** Draws one 2D detail line. */
  line(ctx: ScriptContext, spec: DraftLineSpec): string {
    assertKnownOptions(spec, LINE_OPTIONS, "drafting.line");
    const owner = ownerOf(ctx, spec.view, "drafting.line");
    const itemId = spec.id ?? ctx.id("dl");
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: owner.id,
      shape: "line",
      points: [ptMm(spec.from, "line.from"), ptMm(spec.to, "line.to")],
      ...styleProps(spec),
    });
    return itemId;
  },

  /** Draws a rectangle as four joined detail lines (accepts `{ corner, opposite }` or `{ at, width, height }`). */
  rect(ctx: ScriptContext, spec: DraftRectSpec): string[] {
    assertKnownOptions(spec, RECT_OPTIONS, "drafting.rect");
    const owner = ownerOf(ctx, spec.view, "drafting.rect");
    const [a, b] = rectCorners(spec, "rect");
    const segs = rectangleLines(a, b);
    if (segs.length === 0) throw new ScriptRunError("drafting.rect: rectangle has zero width or height.");
    const prefix = spec.id ?? ctx.id("rect");
    const style = styleProps(spec);
    const ids: string[] = [];
    for (const [k, [p0, p1]] of segs.entries()) {
      const itemId = `${prefix}-${k}`;
      ctx.edit({ type: "add_drawing_item", itemId, ownerId: owner.id, shape: "line", points: [p0, p1], ...style });
      ids.push(itemId);
    }
    return ids;
  },

  /** Draws a joined chain of detail lines through `points` (optionally `closed: true`). */
  chain(ctx: ScriptContext, spec: DraftChainSpec): string[] {
    assertKnownOptions(spec, CHAIN_OPTIONS, "drafting.chain");
    const owner = ownerOf(ctx, spec.view, "drafting.chain");
    const pts = spec.points.map((p, i) => ptMm(p, `chain.points[${i}]`));
    const segs = chainLines(pts, spec.closed === true);
    if (segs.length === 0) throw new ScriptRunError("drafting.chain: need at least two distinct points.");
    const prefix = spec.id ?? ctx.id("chn");
    const style = styleProps(spec);
    const ids: string[] = [];
    for (const [k, [p0, p1]] of segs.entries()) {
      const itemId = `${prefix}-${k}`;
      ctx.edit({ type: "add_drawing_item", itemId, ownerId: owner.id, shape: "line", points: [p0, p1], ...style });
      ids.push(itemId);
    }
    return ids;
  },

  /** Draws a regular inscribed or circumscribed polygon as joined detail lines. */
  polygon(ctx: ScriptContext, spec: DraftPolygonSpec): string[] {
    assertKnownOptions(spec, POLYGON_OPTIONS, "drafting.polygon");
    const owner = ownerOf(ctx, spec.view, "drafting.polygon");
    const c = ptMm(spec.center, "polygon.center");
    const r = mm(spec.radius, "polygon.radius");
    const rad = ((spec.rotationDeg ?? 0) * Math.PI) / 180;
    const segs = polygonLines(c, { x: c.x + r * Math.cos(rad), y: c.y + r * Math.sin(rad) }, spec.sides, spec.inscribed !== false);
    if (segs.length === 0) throw new ScriptRunError("drafting.polygon: invalid radius or side count.");
    const prefix = spec.id ?? ctx.id("poly");
    const style = styleProps(spec);
    const ids: string[] = [];
    for (const [k, [p0, p1]] of segs.entries()) {
      const itemId = `${prefix}-${k}`;
      ctx.edit({ type: "add_drawing_item", itemId, ownerId: owner.id, shape: "line", points: [p0, p1], ...style });
      ids.push(itemId);
    }
    return ids;
  },

  /** Draws a center-start-end circular arc. */
  arc(ctx: ScriptContext, spec: DraftArcSpec): string {
    assertKnownOptions(spec, ARC_OPTIONS, "drafting.arc");
    const owner = ownerOf(ctx, spec.view, "drafting.arc");
    const itemId = spec.id ?? ctx.id("arc");
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: owner.id,
      shape: "arc",
      points: [ptMm(spec.center, "arc.center"), ptMm(spec.start, "arc.start"), ptMm(spec.end, "arc.end")],
      ccw: !spec.clockwise,
      ...styleProps(spec),
    });
    return itemId;
  },

  /** Draws a start-end-radius circular arc bulging toward `toward`. */
  arcRadius(ctx: ScriptContext, spec: DraftArcRadiusSpec): string {
    assertKnownOptions(spec, ARC_RADIUS_OPTIONS, "drafting.arcRadius");
    const owner = ownerOf(ctx, spec.view, "drafting.arcRadius");
    const arc = arcStartEndRadius(
      ptMm(spec.start, "arcRadius.start"),
      ptMm(spec.end, "arcRadius.end"),
      mm(spec.radius, "arcRadius.radius"),
      ptMm(spec.toward, "arcRadius.toward"),
    );
    if (!arc) throw new ScriptRunError("drafting.arcRadius: radius is less than half the distance between start and end.");
    const itemId = spec.id ?? ctx.id("arc");
    ctx.edit({ type: "add_drawing_item", itemId, ownerId: owner.id, shape: "arc", points: arc.points, ccw: arc.ccw, ...styleProps(spec) });
    return itemId;
  },

  /** Draws an arc tangent to `from → start` ending at `end`. */
  arcTangent(ctx: ScriptContext, spec: DraftArcTangentSpec): string {
    assertKnownOptions(spec, ARC_TANGENT_OPTIONS, "drafting.arcTangent");
    const owner = ownerOf(ctx, spec.view, "drafting.arcTangent");
    const s = ptMm(spec.start, "arcTangent.start");
    const f = ptMm(spec.from, "arcTangent.from");
    const arc = tangentEndArc(s, { x: s.x - f.x, y: s.y - f.y }, ptMm(spec.end, "arcTangent.end"));
    if (!arc) throw new ScriptRunError("drafting.arcTangent: end is collinear with the tangent direction.");
    const itemId = spec.id ?? ctx.id("arc");
    ctx.edit({ type: "add_drawing_item", itemId, ownerId: owner.id, shape: "arc", points: arc.points, ccw: arc.ccw, ...styleProps(spec) });
    return itemId;
  },

  /** Draws a detail circle. */
  circle(ctx: ScriptContext, spec: DraftCircleSpec): string {
    assertKnownOptions(spec, CIRCLE_OPTIONS, "drafting.circle");
    const owner = ownerOf(ctx, spec.view, "drafting.circle");
    const c = ptMm(spec.center, "circle.center");
    const r = mm(spec.radius, "circle.radius");
    const itemId = spec.id ?? ctx.id("cir");
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: owner.id,
      shape: "circle",
      points: [c, { x: c.x + r, y: c.y }],
      ...styleProps(spec),
    });
    return itemId;
  },

  /** Draws a smooth Catmull-Rom spline through three or more points. */
  spline(ctx: ScriptContext, spec: DraftSplineSpec): string {
    assertKnownOptions(spec, SPLINE_OPTIONS, "drafting.spline");
    const owner = ownerOf(ctx, spec.view, "drafting.spline");
    if (spec.points.length < 3) throw new ScriptRunError("drafting.spline requires at least 3 points.");
    const itemId = spec.id ?? ctx.id("spl");
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: owner.id,
      shape: "spline",
      points: spec.points.map((p, i) => ptMm(p, `spline.points[${i}]`)),
      ...(spec.closed !== undefined ? { closed: spec.closed } : {}),
      ...styleProps(spec),
    });
    return itemId;
  },

  /** Draws a CAD hatched/filled or opaque white masking region (accepts `points` or `rect`, plus `hatch`, `tone` and, for a solid fill, `grey`: 0 black to 1 white). */
  region(ctx: ScriptContext, spec: DraftRegionSpec): string {
    assertKnownOptions(spec, REGION_OPTIONS, "drafting.region");
    const owner = ownerOf(ctx, spec.view, "drafting.region");
    let pts: Vec2[];
    if (spec.rect) {
      const [a, b] = rectCorners(spec.rect, "region.rect");
      pts = [
        { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
        { x: Math.max(a.x, b.x), y: Math.min(a.y, b.y) },
        { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
        { x: Math.min(a.x, b.x), y: Math.max(a.y, b.y) },
      ];
    } else if (spec.points && spec.points.length >= 3) {
      pts = spec.points.map((p, i) => ptMm(p, `region.points[${i}]`));
    } else {
      throw new ScriptRunError("drafting.region requires `points` (>= 3 vertices) or `rect`.");
    }
    if (spec.grey !== undefined) {
      if (typeof spec.grey !== "number" || !Number.isFinite(spec.grey) || spec.grey < 0 || spec.grey > 1) throw new ScriptRunError(`drafting.region: grey is a shade from 0 (black) to 1 (white); it is ${String(spec.grey)}.`);
      if (spec.masking) throw new ScriptRunError("drafting.region: a masking region is always white; drop grey, or drop masking for a solid fill.");
      if ((spec.hatch ?? "diagonal") !== "solid") throw new ScriptRunError(`drafting.region: grey shades a solid fill; set hatch: "solid" (the hatch is "${spec.hatch ?? "diagonal"}").`);
    }
    if (spec.fillColour !== undefined) {
      if (typeof spec.fillColour !== "string" || !/^#[0-9a-f]{6}$/i.test(spec.fillColour)) {
        throw new ScriptRunError(`drafting.region: fillColour must be a 6-digit hex colour such as "#dc2626"; got ${String(spec.fillColour)}.`);
      }
      if (spec.masking) throw new ScriptRunError("drafting.region: a masking region is always white; drop fillColour, or drop masking for a coloured fill.");
    }
    const itemId = spec.id ?? ctx.id("reg");
    const spacingMm = spec.spacing ? mm(spec.spacing, "region.spacing") : undefined;
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: owner.id,
      shape: "region",
      points: pts,
      // A styled region that states no fill of its own takes the style's: writing the default diagonal hatch here
      // would be the item's own choice, and the item's own choice wins over the style.
      ...(spec.style && !spec.masking && !spec.hatch && !spec.tone && spec.fillColour === undefined && spec.grey === undefined && spec.boundary === undefined && spacingMm === undefined
        ? {}
        : {
            fill: {
              pattern: spec.masking ? "solid" : (spec.hatch ?? "diagonal"),
              // A styled region that sets only its boundary, tone, fillColour or spacing still takes the style's fill and pattern.
              ...(spec.style && !spec.masking && !spec.hatch ? { fromStyle: true as const } : {}),
              ...(spec.masking ? { masking: true } : {}),
              ...(spec.tone ? { tone: spec.tone } : {}),
              ...(spec.fillColour !== undefined ? { colour: spec.fillColour } : {}),
              ...(spec.grey !== undefined ? { grey: spec.grey } : {}),
              ...(spec.boundary !== undefined ? { boundary: spec.boundary } : {}),
              ...(spacingMm !== undefined ? { spacingMm } : {}),
            },
          }),
      ...styleProps({ ...spec, tone: undefined }),
    });
    return itemId;
  },

  /** Places a 2D detail component from the kernel or active discipline packs (e.g. `mechanical.hooded_louver`, `break_line`, `flow_arrow`). */
  component(ctx: ScriptContext, spec: DraftComponentSpec): string {
    assertKnownOptions(spec, COMPONENT_OPTIONS, "drafting.component");
    const owner = ownerOf(ctx, spec.view, "drafting.component");
    const found = onWorking(ctx, "drafting.component", () => detailComponent(spec.symbol));
    if (!found) {
      const available = onWorking(ctx, "drafting.component", () => detailComponents().map((c) => c.id));
      throw new ScriptRunError(`drafting.component: unknown symbol "${spec.symbol}". Available: ${available.slice(0, 20).join(", ")}${available.length > 20 ? "…" : ""} (call drafting.catalog(ctx) for all).`);
    }
    const options = spec.options ? componentOptionsOf(ctx, spec.symbol, spec.options) : undefined;
    const itemId = spec.id ?? ctx.id("cmp");
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: owner.id,
      shape: "component",
      points: [ptMm(spec.at, "component.at")],
      component: {
        symbolId: spec.symbol,
        ...(spec.width ? { widthMm: mm(spec.width, "component.width") } : {}),
        ...(spec.height ? { heightMm: mm(spec.height, "component.height") } : {}),
        ...(spec.rotationDeg !== undefined ? { rotationDeg: spec.rotationDeg } : {}),
        ...(spec.mirror ? { mirror: true } : {}),
        ...(options && Object.keys(options).length > 0 ? { options } : {}),
      },
      ...styleProps(spec),
    });
    return itemId;
  },

  /**
   * Places a structural plan symbol (bare metal roof deck, concrete over metal deck, negative-moment
   * reinforcement note) from what the engineer states. The note is the engineer's words: a missing
   * field is left out, nothing is designed or filled in. With `slab`, the composite note's TOSC line
   * states that slab's own top elevation at placement and the symbol remembers the slab, so
   * `drafting.structuralSymbolLinks` can report when the elevation has moved. Without it the symbol
   * is manual. Sizes are printed sizes at the view's scale. Returns the item id.
   */
  structuralSymbol(ctx: ScriptContext, spec: StructuralSymbolSpec): string {
    assertKnownOptions(spec, STRUCTURAL_SYMBOL_OPTIONS, "drafting.structuralSymbol");
    const symbol = spec.kind === "bare_deck" ? DECK_BARE_SYMBOL : spec.kind === "composite_deck" ? DECK_COMPOSITE_SYMBOL : spec.kind === "negative_moment" ? NEGATIVE_MOMENT_SYMBOL : null;
    if (!symbol) throw new ScriptRunError(`drafting.structuralSymbol: kind must be "bare_deck", "composite_deck" or "negative_moment"; got ${JSON.stringify(spec.kind)}.`);
    const reserved = Object.keys(spec.options ?? {}).find((key) => ["linkedSlab", "viewScale", "noteUnits", ...PLAN_NOTE_KEYS].includes(key));
    if (reserved) throw new ScriptRunError(`drafting.structuralSymbol: "${reserved}" is managed by the helper. Specify the view, note, fields or slab directly.`);
    if (spec.slab !== undefined) {
      if (spec.kind !== "composite_deck") throw new ScriptRunError("drafting.structuralSymbol: only a composite deck symbol states a slab's elevation. Leave slab out.");
      if (spec.note !== undefined || spec.fields?.tosc !== undefined) throw new ScriptRunError("drafting.structuralSymbol: choose a slab or a manual elevation. Leave note and fields.tosc out when linking a slab.");
    }
    const owner = ownerOf(ctx, spec.view, "drafting.structuralSymbol");
    const { units, tosc } = onWorking(ctx, "drafting.structuralSymbol", (m) => ({
      units: unitSystemOf(m),
      tosc: spec.slab !== undefined ? slabToscToken(m.elements, spec.slab) : null,
    }));
    if (spec.slab !== undefined && tosc === null) throw new ScriptRunError(`drafting.structuralSymbol: slab "${spec.slab}" has no single readable top elevation. Read the slab and its level, check its slope or leave slab out for a manual note.`);
    const text = (v?: SymbolText) => typeof v === "string" || v === undefined ? v : planLengthToken(mm(v, "structuralSymbol field"));
    const f = spec.fields ?? {};
    assertKnownOptions(f, SYMBOL_FIELD_OPTIONS, "drafting.structuralSymbol.fields");
    if (spec.note === undefined && Object.values(f).some((v) => typeof v === "string" && /\{(?:mm|tosc):/i.test(v))) {
      throw new ScriptRunError("drafting.structuralSymbol: use a Measure for lengths or note for literal text. The structured fields reserve length tokens.");
    }
    const fields = { ...f };
    const note = spec.note ?? (spec.kind === "bare_deck" ? bareDeckNote(fields)
      : spec.kind === "composite_deck" ? compositeDeckNote({
          ...fields,
          topping: text(f.topping) ?? "",
          total: text(f.total) ?? "",
          tosc: tosc ?? text(f.tosc) ?? "",
        })
      : negativeMomentNote({
          ...fields,
          barLength: text(f.barLength) ?? "",
          spacing: text(f.spacing) ?? "",
          cover: text(f.cover) ?? "",
        }));
    const measured = spec.note === undefined && /\{(?:mm|tosc):/.test(note);
    return drafting.component(ctx, {
      view: spec.view,
      symbol,
      at: spec.at,
      ...(spec.rotationDeg !== undefined ? { rotationDeg: spec.rotationDeg } : {}),
      ...(spec.id ? { id: spec.id } : {}),
      options: {
        ...spec.options,
        viewScale: owner.scale,
        ...planNoteOptionsOrRefuse(note),
        ...(spec.slab !== undefined ? { linkedSlab: spec.slab } : {}),
        ...(measured ? { noteUnits: units } : {}),
      },
    });
  },

  /** For every structural plan symbol linked to a slab: whether its TOSC line still states that slab's elevation. Reads only. */
  structuralSymbolLinks(ctx: ScriptContext): readonly StructuralSymbolLink[] {
    const slice = sliceOf(ctx);
    if (slice && ["slab", "level", "drawing_item"].some((kind) => !sliceHoldsAll(slice, kind))) {
      throw new ScriptReadError('drafting.structuralSymbolLinks needs every drawing item, slab and level. Use reads: { levels: true, kinds: ["drawing_item", "slab"] }.');
    }
    return onWorking(ctx, "drafting.structuralSymbolLinks", (m) => {
      const units = unitSystemOf(m);
      const out: StructuralSymbolLink[] = [];
      for (const el of Object.values(m.elements)) {
        if (el.kind !== "drawing_item" || el.deleted || el.shape !== "component") continue;
        const o = el.component?.options;
        const slabId = o?.["linkedSlab"];
        if (el.component?.symbolId !== DECK_COMPOSITE_SYMBOL || typeof slabId !== "string" || slabId === "") continue;
        const r = planSymbolLinkState(m.elements, planNoteOf(o, units), slabId, units);
        out.push({ itemId: el.id, slabId, state: r.state, stated: r.stated, current: r.current });
      }
      return out;
    });
  },

  /**
   * Rewrites only the TOSC line of a slab-linked symbol to the slab's current elevation. Every other
   * word of the note is the engineer's and stays as written. Refused in words when the symbol has no
   * TOSC line, its slab is gone or has no single elevation.
   */
  refreshStructuralSymbol(ctx: ScriptContext, itemId: string): void {
    const found = onWorking(ctx, "drafting.refreshStructuralSymbol", (m) => {
      const el = m.elements[itemId];
      if (!el || el.kind !== "drawing_item" || el.deleted || el.component?.symbolId !== DECK_COMPOSITE_SYMBOL) throw new ScriptRunError(`drafting.refreshStructuralSymbol: "${itemId}" is not a composite deck symbol in this model.`);
      const slabId = el.component.options?.["linkedSlab"];
      if (typeof slabId !== "string" || slabId === "") throw new ScriptRunError(`drafting.refreshStructuralSymbol: "${itemId}" is a manual symbol with no linked slab. Edit its note instead.`);
      const units = unitSystemOf(m);
      const measured = el.component.options?.["noteUnits"] === "imperial" || el.component.options?.["noteUnits"] === "metric";
      const figure = measured ? slabToscToken(m.elements, slabId) : slabToscFigure(m.elements, slabId, units);
      if (figure === null) throw new ScriptRunError(`drafting.refreshStructuralSymbol: slab "${slabId}" is missing, deleted, sloped or has no level, so it has no single elevation to state.`);
      const note = withToscFigure(rawPlanNoteOf(el.component.options), figure);
      if (note === null) throw new ScriptRunError(`drafting.refreshStructuralSymbol: the note of "${itemId}" has no "TOSC EL = " line to refresh; it was edited by hand, so nothing was changed.`);
      const kept = { ...el.component.options };
      for (const key of PLAN_NOTE_KEYS) delete kept[key];
      return { component: { ...el.component, options: { ...kept, ...planNoteOptionsOrRefuse(note) } } };
    });
    ctx.edit({ type: "update_drawing_item", itemId, component: found.component });
  },

  /** Repeats a 2D detail component along `from → to`. */
  repeat(ctx: ScriptContext, spec: DraftRepeatSpec): string {
    assertKnownOptions(spec, REPEAT_OPTIONS, "drafting.repeat");
    const owner = ownerOf(ctx, spec.view, "drafting.repeat");
    const itemId = spec.id ?? ctx.id("rep");
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: owner.id,
      shape: "repeat",
      points: [ptMm(spec.from, "repeat.from"), ptMm(spec.to, "repeat.to")],
      component: {
        symbolId: spec.symbol,
        ...(spec.spacing ? { spacingMm: mm(spec.spacing, "repeat.spacing") } : {}),
        ...(spec.width ? { widthMm: mm(spec.width, "repeat.width") } : {}),
        ...(spec.height ? { heightMm: mm(spec.height, "repeat.height") } : {}),
      },
      ...styleProps(spec),
    });
    return itemId;
  },

  /** Draws a batt insulation zig-zag strip between `from` and `to`. */
  batt(ctx: ScriptContext, spec: DraftBattSpec): string {
    assertKnownOptions(spec, BATT_OPTIONS, "drafting.batt");
    const owner = ownerOf(ctx, spec.view, "drafting.batt");
    const itemId = spec.id ?? ctx.id("batt");
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: owner.id,
      shape: "batt",
      points: [ptMm(spec.from, "batt.from"), ptMm(spec.to, "batt.to")],
      batt: { thicknessMm: mm(spec.thickness, "batt.thickness") },
      ...styleProps(spec),
    });
    return itemId;
  },

  /** Places an architectural/mechanical break line spanning `from → to`, optionally masking cut-off geometry on one side. */
  groutBed(ctx: ScriptContext, spec: DraftGroutBedSpec): string {
    assertKnownOptions(spec, GROUT_BED_OPTIONS, "drafting.groutBed");
    const owner = ownerOf(ctx, spec.view, "drafting.groutBed");
    const a = ptMm(spec.from, "groutBed.from");
    const b = ptMm(spec.to, "groutBed.to");
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-3) throw new ScriptRunError("drafting.groutBed: `from` and `to` must be distinct points.");
    const thickness = mm(spec.thickness, "groutBed.thickness");
    const projection = spec.projection === undefined ? thickness : mm(spec.projection, "groutBed.projection");
    if (!(thickness > 0) || !(projection >= 0)) throw new ScriptRunError("drafting.groutBed: `thickness` must be more than zero, and `projection` zero or more.");
    const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    const down = { x: u.y * thickness, y: -u.x * thickness };
    const itemId = spec.id ?? ctx.id("grout");
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: owner.id,
      shape: "region",
      points: [a, b, { x: b.x + u.x * projection + down.x, y: b.y + u.y * projection + down.y }, { x: a.x - u.x * projection + down.x, y: a.y - u.y * projection + down.y }],
      fill: { pattern: "sand" },
      ...styleProps(spec),
    });
    return itemId;
  },

  breakLine(ctx: ScriptContext, spec: DraftBreakLineSpec): { readonly breakLineId: string; readonly maskId?: string } {
    assertKnownOptions(spec, BREAK_LINE_OPTIONS, "drafting.breakLine");
    const owner = ownerOf(ctx, spec.view, "drafting.breakLine");
    const a = ptMm(spec.from, "breakLine.from");
    const b = ptMm(spec.to, "breakLine.to");
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) throw new ScriptRunError("drafting.breakLine: `from` and `to` must be distinct points.");
    const ux = dx / len;
    const uy = dy / len;
    const rotationDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
    const heightMm = Math.max(40, Math.min(len * 0.22, 0.22 * IN_MM * owner.scale));
    // Place mask first (if requested) following the exact break-line zig-zag profile so
    // nothing (not even a hatch or boundary edge) peeks through inside the zig-zag teeth.
    let maskId: string | undefined;
    const group = spec.cuts?.length ? breakGroup(ctx, owner.id, spec) : undefined;
    if (!group && spec.maskSide && spec.maskSide !== "none") {
      const depth = spec.maskDepth ? mm(spec.maskDepth, "breakLine.maskDepth") : 6 * IN_MM;
      const sideSign = spec.maskSide === "left" ? 1 : -1;
      const nx = -uy * sideSign;
      const ny = ux * sideSign;
      // Normal perpendicular to from→to pointing to the symbol's +v side (left of from→to): (-uy, ux)
      const lx = -uy;
      const ly = ux;
      const zigAt = (u: number, vOffset: number): Vec2 => ({
        x: a.x + ux * (u * len) + lx * (vOffset * heightMm),
        y: a.y + uy * (u * len) + ly * (vOffset * heightMm),
      });
      const zig: Vec2[] = [
        zigAt(0, 0),
        zigAt(0.42, 0),
        zigAt(0.46, 0.45),
        zigAt(0.54, -0.45),
        zigAt(0.58, 0),
        zigAt(1, 0),
      ];
      maskId = `${spec.id ?? ctx.id("brk")}-mask`;
      ctx.edit({
        type: "add_drawing_item",
        itemId: maskId,
        ownerId: owner.id,
        shape: "region",
        points: [
          ...zig,
          { x: b.x + nx * depth, y: b.y + ny * depth },
          { x: a.x + nx * depth, y: a.y + ny * depth },
        ],
        fill: { pattern: "solid", masking: true, boundary: false },
      });
    }
    const breakLineId = spec.id ?? ctx.id("brk");
    // `break_line` has `linear: true`, so `placeSymbol` centers its spine (v = 0.5) on `points[0]` along `rotationDeg`.
    // When masking on the right side, flip direction so the symbol's built-in whiteout mask faces the cut side too.
    const flip = spec.maskSide === "right";
    ctx.edit({
      type: "add_drawing_item",
      itemId: breakLineId,
      ownerId: owner.id,
      shape: "component",
      points: [flip ? b : a],
      component: { symbolId: group ? "break_line_cut" : "break_line", widthMm: len, heightMm, rotationDeg: flip ? rotationDeg + 180 : rotationDeg },
      ...(group ? { detailGroup: group.name } : {}),
      ...styleProps(spec),
    });
    for (const itemId of group?.join ?? []) ctx.edit({ type: "update_drawing_item", itemId, detailGroup: group?.name });
    return maskId ? { breakLineId, maskId } : { breakLineId };
  },

  /**
   * Places a CAD rich-text note (`create_text_note`) with word wrap, opaque paper-white
   * background mask (on by default when supported), and auto-elbowed horizontal-shoulder leaders.
   * On a locked saved 3D view the note sits in the view's picture (`documents.pointIn3dView` gives
   * `at`) and each leader can follow a place in the model (`to: { element, at }` or `{ x, y, z }`).
   */
  note(ctx: ScriptContext, spec: DraftNoteSpec): string {
    assertKnownOptions(spec, NOTE_OPTIONS, "drafting.note");
    const owner = ownerOf(ctx, spec.view, "drafting.note");
    const at = ptMm(spec.at, "note.at");
    const widthMm = spec.width ? mm(spec.width, "note.width") : 2.4 * IN_MM;
    const heightMm = spec.height === undefined ? undefined : spec.height === null ? null : mm(spec.height, "note.height");
    const textSizeMm = spec.textHeight ? mm(spec.textHeight, "note.textHeight") : DEFAULT_NOTE_SIZE_MM;
    const alignGroup = spec.alignGroup !== undefined ? spec.alignGroup.trim() : undefined;
    if (spec.alignGroup !== undefined && !alignGroup) throw new ScriptRunError("drafting.note: alignGroup must be a non-empty group name.");
    const paragraphs = paragraphsFromSpec(spec);
    const measured = layoutNote(paragraphs, { width: widthMm, height: null, size: textSizeMm });
    const firstMidPaperMm = measured.lines[0] ? measured.lines[0].top + measured.lines[0].height / 2 : measured.height / 2;
    const cadReady = hasSliceFeature(ctx, DRAFTING_CAD_STANDARDS_FEATURE);
    const mask = spec.mask !== undefined ? spec.mask : cadReady;
    const defaultArrow: NoteLeaderArrow = cadReady ? "filled_arrow" : "arrow";
    const in3d = owner.view?.viewType === "three_d" ? owner.view : null;
    // On a profiled view a leader the author didn't bend routes itself, so composing can move the note. Elsewhere it
    // keeps the elbow drawn here, which composing treats as placed by hand.
    const routes = !in3d && owner.view !== undefined && profileOfView(ctx, spec.view, "drafting.note") !== null;
    const leaders = spec.leaders?.map((l, i) => {
      assertKnownOptions(l, LEADER_OPTIONS, `drafting.note.leaders[${i}]`);
      // On a 3D view a leader can follow a place in the model; its picture point is only where it draws now.
      const follow = isDraftFollow(l.to) ? l.to : null;
      if (follow && in3d) throw new ScriptRunError(`drafting.note: leaders[${i}].to uses drafting.follow, which a plan, section, elevation or detail takes. On a 3D view, name a place in the model ({ x, y, z } or { element }).`);
      if (follow && !owner.view) throw new ScriptRunError(`drafting.note: leaders[${i}].to uses drafting.follow, which a view takes, not a sheet. Give a point on the sheet ({ x, y }).`);
      const ref = follow ? { elementId: follow.follows, anchor: follow.anchor ?? "mid", ...(follow.index !== undefined ? { index: follow.index } : {}) } : null;
      const resolved = ref ? onWorking(ctx, "drafting.note", (m) => resolveReference(m, owner.view ?? null, ref)) : null;
      if (ref && resolved && resolved.state !== "ok") throw new ScriptRunError(`drafting.note: leaders[${i}] can't follow ${ref.elementId} (${ref.anchor}): ${resolved.state === "orphaned" ? "it doesn't exist (or was deleted)." : resolved.reason}`);
      const tied = !follow && isModel3dTarget(l.to) ? l.to : null;
      if (tied && !in3d) throw new ScriptRunError(`drafting.note: leaders[${i}].to names a place in the model ({ x, y, z } or { element }), which only a note on a locked saved 3D view can follow. Here give a point on the drawing ({ x, y }).`);
      const followed = tied && in3d ? onWorking(ctx, "drafting.note", (m) => resolveModel3dTarget(m, in3d, tied, `note.leaders[${i}].to`)) : null;
      const to = resolved?.state === "ok" ? resolved.at : followed ? followed.at : ptMm(l.to as DraftPoint, `note.leaders[${i}].to`);
      if (l.route !== undefined && l.route !== "auto") throw new ScriptRunError(`drafting.note: leaders[${i}].route takes "auto" or nothing.`);
      if (l.route && (in3d || !owner.view)) throw new ScriptRunError(`drafting.note: leaders[${i}].route "auto" works on a plan, section, elevation or detail, not ${in3d ? "a 3D view" : "a sheet"}. Place the leader by hand there.`);
      if (l.route && l.elbow !== undefined) throw new ScriptRunError(`drafting.note: leaders[${i}] has route "auto", which chooses the path; leave out elbow.`);
      const route = l.route ?? (routes && l.elbow === undefined ? ("auto" as const) : undefined);
      const elbow =
        route === "auto" || l.elbow === null
          ? undefined
          : l.elbow === undefined || l.elbow === "auto"
            ? autoElbow(at, widthMm, firstMidPaperMm, owner.scale, to)
            : ptMm(l.elbow, `note.leaders[${i}].elbow`);
      return {
        to,
        ...(elbow ? { elbow } : {}),
        arrow: l.arrow ?? defaultArrow,
        ...(followed ? { anchor: followed.anchor } : {}),
        ...(ref ? { ref } : {}),
        ...(route ? { route } : {}),
      };
    });
    const itemId = spec.id ?? ctx.id("note");
    ctx.edit({
      type: "create_text_note",
      itemId,
      ownerId: owner.id,
      at,
      width: widthMm,
      ...(heightMm !== undefined ? { height: heightMm } : {}),
      textSize: textSizeMm,
      paragraphs,
      ...(mask ? { mask: true } : {}),
      ...(spec.textStyleId ? { textStyleId: spec.textStyleId } : {}),
      ...(leaders && leaders.length > 0 ? { leaders } : {}),
      ...(alignGroup ? { alignGroup } : {}),
      ...(spec.about && spec.about.length > 0 ? { aboutElementIds: [...spec.about] } : {}),
    });
    return itemId;
  },

  /**
   * Changes a text note's words (`edit_text_note`). Reads the note's content fingerprint from the
   * script's model as it is now, so a note drafted earlier in the same run can be edited too; if
   * someone changes the note before the run is applied, the apply is refused as a conflict.
   */
  editNote(ctx: ScriptContext, spec: DraftEditNoteSpec): void {
    assertKnownOptions(spec, EDIT_NOTE_OPTIONS, "drafting.editNote");
    const expectedContent = onWorking(ctx, "drafting.editNote", (m) => {
      const el = m.elements[spec.note];
      if (!el || el.kind !== "drawing_item" || el.deleted || el.shape !== "text") {
        throw new ScriptRunError(
          `drafting.editNote: there is no text note "${spec.note}" in the script's model. Pass the id drafting.note returned, or a note's id with "drawing_item" and its sheet or view in the script's reads.`,
        );
      }
      return noteContentFingerprint(el);
    });
    const hasFullContent = spec.text !== undefined || spec.paragraphs !== undefined;
    const appendParagraphs =
      spec.append === undefined
        ? undefined
        : typeof spec.append === "string"
          ? paragraphsFromSpec({ text: spec.append, align: spec.align, bold: spec.bold, italic: spec.italic, underline: spec.underline }, "drafting.editNote.append")
          : spec.append;
    const insertParagraphs =
      spec.insertAt === undefined
        ? undefined
        : [
            {
              at: spec.insertAt.at,
              paragraphs:
                spec.insertAt.paragraphs !== undefined
                  ? spec.insertAt.paragraphs
                  : paragraphsFromSpec(
                      { text: spec.insertAt.text, align: spec.align, bold: spec.bold, italic: spec.italic, underline: spec.underline },
                      "drafting.editNote.insertAt",
                    ),
            },
          ];
    const hasPatch =
      (spec.replace !== undefined && spec.replace.length > 0) ||
      appendParagraphs !== undefined ||
      insertParagraphs !== undefined ||
      (spec.removeParagraphs !== undefined && spec.removeParagraphs.length > 0);
    if (hasFullContent && hasPatch) {
      throw new ScriptRunError("drafting.editNote: pass either full text/paragraphs or targeted patch fields (replace/append/insertAt/removeParagraphs), not both.");
    }
    ctx.edit({
      type: "edit_text_note",
      itemId: spec.note,
      expectedContent,
      ...(hasFullContent ? { paragraphs: paragraphsFromSpec(spec, "drafting.editNote") } : {}),
      ...(spec.replace ? { replace: spec.replace } : {}),
      ...(insertParagraphs ? { insertParagraphs } : {}),
      ...(spec.removeParagraphs ? { removeParagraphs: spec.removeParagraphs } : {}),
      ...(appendParagraphs ? { appendParagraphs } : {}),
      ...(spec.textHeight ? { textSize: mm(spec.textHeight, "editNote.textHeight") } : {}),
      ...(spec.mask !== undefined ? { mask: spec.mask } : {}),
      ...(spec.alignGroup !== undefined ? { alignGroup: spec.alignGroup === null ? null : spec.alignGroup.trim() } : {}),
      ...(spec.about !== undefined ? { aboutElementIds: spec.about === null ? null : [...spec.about] } : {}),
    });
  },

  /**
   * Places a vertically aligned margin column of callout notes that auto-space by
   * exact wrapped text height (zero overlap) and route horizontal-shoulder leaders
   * cleanly to each target point.
   */
  calloutStack(ctx: ScriptContext, spec: DraftCalloutStackSpec): string[] {
    assertKnownOptions(spec, CALLOUT_KEYS, "drafting.calloutStack");
    for (const [index, entry] of spec.notes.entries()) assertKnownOptions(entry, ENTRY_KEYS, `drafting.calloutStack.notes[${index}]`);
    const caller = "drafting.calloutStack";
    const { owner, system } = onWorking(ctx, caller, (m) => ({ owner: resolveOwner(ctx, m, spec.view, caller), system: unitSystemOf(m) }));
    const widthMm = spec.width ? mm(spec.width, "calloutStack.width") : 2.4 * IN_MM;
    const textSizeMm = spec.textHeight ? mm(spec.textHeight, "calloutStack.textHeight") : DEFAULT_NOTE_SIZE_MM;
    const gapPaperMm = spec.gap ? mm(spec.gap, "calloutStack.gap") : 0.11 * IN_MM;
    const marginXMm = mm(spec.x, "calloutStack.x");
    const widthModelMm = widthMm * owner.scale;
    const noteX = spec.side === "left" ? marginXMm - widthModelMm : marginXMm;
    const align: NoteAlign = spec.side === "left" ? "right" : "left";
    const cadReady = hasSliceFeature(ctx, DRAFTING_CAD_STANDARDS_FEATURE);
    const mask = spec.mask !== undefined ? spec.mask : cadReady;
    const defaultArrow: NoteLeaderArrow = spec.arrow ?? (cadReady ? "filled_arrow" : "arrow");

    let cursorY = mm(spec.topY, "calloutStack.topY");
    const ids: string[] = [];

    for (const [idx, entry] of spec.notes.entries()) {
      const paragraphs = calloutParagraphs(entry, align, system);
      const measured = layoutNote(paragraphs, { width: widthMm, height: null, size: textSizeMm });
      const firstMidPaperMm = measured.lines[0] ? measured.lines[0].top + measured.lines[0].height / 2 : measured.height / 2;
      const at: Vec2 = { x: Math.round(noteX * 1000) / 1000, y: Math.round(cursorY * 1000) / 1000 };
      const targets = entry.to === undefined ? [] : isReadonlyArray(entry.to) ? entry.to : [entry.to];
      const leaders = targets.map((t, ti) => {
        const to = ptMm(t, `calloutStack.notes[${idx}].to[${ti}]`);
        const shoulderModel = 0.18 * IN_MM * owner.scale;
        const attachY = at.y - firstMidPaperMm * owner.scale;
        const elbowX = spec.side === "left" ? marginXMm + shoulderModel : marginXMm - shoulderModel;
        return {
          to,
          elbow: { x: Math.round(elbowX * 1000) / 1000, y: Math.round(attachY * 1000) / 1000 },
          arrow: entry.arrow ?? defaultArrow,
        };
      });
      const itemId = entry.id ?? ctx.id("call");
      ctx.edit({
        type: "create_text_note",
        itemId,
        ownerId: owner.id,
        at,
        width: widthMm,
        textSize: textSizeMm,
        paragraphs,
        ...(mask ? { mask: true } : {}),
        ...(leaders.length > 0 ? { leaders } : {}),
      });
      ids.push(itemId);
      cursorY -= (measured.height + gapPaperMm) * owner.scale;
    }
    return ids;
  },

  /** Draws an NCS-standard detail subtitle heading (bold uppercase title + heavy underline rule + optional subtitle). */
  detailTitle(ctx: ScriptContext, spec: DraftDetailTitleSpec): { readonly titleId: string; readonly ruleId?: string; readonly subtitleId?: string } {
    assertKnownOptions(spec, DETAIL_TITLE_OPTIONS, "drafting.detailTitle");
    const owner = ownerOf(ctx, spec.view, "drafting.detailTitle");
    const at = ptMm(spec.at, "detailTitle.at");
    const widthMm = spec.width ? mm(spec.width, "detailTitle.width") : 5.5 * IN_MM;
    // A profiled view's title is regular weight at the profile's title height, over a rule fitted to the words.
    const form = profileOfView(ctx, spec.view, "drafting.detailTitle")?.viewTitle;
    const textSizeMm = spec.textHeight ? mm(spec.textHeight, "detailTitle.textHeight") : form?.capMm ?? 0.13 * IN_MM;
    const bold = form?.bold ?? true;
    const cadReady = hasSliceFeature(ctx, DRAFTING_CAD_STANDARDS_FEATURE);
    const titleId = spec.id ?? ctx.id("title");
    const titleParagraphs: NoteParagraph[] = [{ runs: [{ text: spec.title, ...(bold ? { bold: true } : {}) }] }];
    const titleLayout = layoutNote(titleParagraphs, { width: widthMm, height: null, size: textSizeMm });
    ctx.edit({
      type: "create_text_note",
      itemId: titleId,
      ownerId: owner.id,
      at,
      width: widthMm,
      textSize: textSizeMm,
      paragraphs: titleParagraphs,
      ...(cadReady ? { mask: true } : {}),
    });

    const ruleY = at.y - (titleLayout.height + 0.04 * IN_MM) * owner.scale;
    const fitted = form ? Math.min(widthMm, paperTextWidth(spec.title, textSizeMm, bold)) : widthMm;
    const ruleLen = spec.ruleLength ? mm(spec.ruleLength, "detailTitle.ruleLength") : fitted * owner.scale;
    let ruleId: string | undefined;
    if (spec.underline !== false) {
      ruleId = `${titleId}-rule`;
      ctx.edit({
        type: "add_drawing_item",
        itemId: ruleId,
        ownerId: owner.id,
        shape: "line",
        points: [
          { x: at.x, y: Math.round(ruleY * 1000) / 1000 },
          { x: Math.round((at.x + ruleLen) * 1000) / 1000, y: Math.round(ruleY * 1000) / 1000 },
        ],
        // A stored pen wins over a profile, so a profiled view's rule names none.
        ...(form ? {} : { lineStyle: { weight: "wide" as const, pattern: "solid" as const } }),
      });
    }

    let subtitleId: string | undefined;
    if (spec.subtitle) {
      subtitleId = `${titleId}-sub`;
      const subY = ruleY - 0.05 * IN_MM * owner.scale;
      ctx.edit({
        type: "create_text_note",
        itemId: subtitleId,
        ownerId: owner.id,
        at: { x: at.x, y: Math.round(subY * 1000) / 1000 },
        width: widthMm,
        textSize: DEFAULT_NOTE_SIZE_MM,
        paragraphs: [{ runs: [{ text: spec.subtitle }] }],
        ...(cadReady ? { mask: true } : {}),
      });
    }
    return { titleId, ...(ruleId ? { ruleId } : {}), ...(subtitleId ? { subtitleId } : {}) };
  },

  /** Draws a CAD dimension (single `from`/`to` or multi-segment chain `points`) with optional prefix, suffix, text override, and style. */
  dimension(ctx: ScriptContext, spec: DraftDimensionSpec): string {
    assertKnownOptions(spec, DIMENSION_OPTIONS, "drafting.dimension");
    const owner = ownerOf(ctx, spec.view, "drafting.dimension");
    let pts: Vec2[];
    if (spec.points && spec.points.length >= 2) {
      pts = spec.points.map((p, i) => ptMm(p, `dimension.points[${i}]`));
    } else if (spec.from && spec.to) {
      pts = [ptMm(spec.from, "dimension.from"), ptMm(spec.to, "dimension.to")];
    } else {
      throw new ScriptRunError("drafting.dimension requires `from` and `to`, or `points` (>= 2 points).");
    }
    if (spec.kind !== undefined && !["linear", "aligned", "angular", "spot_elevation"].includes(spec.kind)) throw new ScriptRunError('drafting.dimension: kind is "linear", "aligned", "angular" or "spot_elevation".');
    const spot = spec.kind === "spot_elevation";
    if (spot && (pts.length !== 2 || spec.chain !== undefined)) throw new ScriptRunError("drafting.dimension: a spot_elevation takes `from` (the point it marks) and `to` (where its text sits).");
    if (spot && !spec.textOverride && !spec.refs?.length) throw new ScriptRunError("drafting.dimension: a spot_elevation needs `textOverride` (the elevation as it reads) or `refs` to a model element. It is never read from where it sits on a drawn detail.");
    const angular = spec.kind === "angular";
    if (angular) {
      const problem = angularDimensionProblem(spec, pts);
      if (problem) throw new ScriptRunError(`drafting.dimension: ${problem}`);
    }
    const limit = dimensionChainLimitProblem(pts.length);
    if (limit) throw new ScriptRunError(`drafting.dimension: ${limit}`);
    if (spec.chain !== undefined && spec.chain !== "continuous" && spec.chain !== "baseline") throw new ScriptRunError('drafting.dimension: chain is "continuous" or "baseline".');
    const chain = angular ? undefined : spec.chain ?? (pts.length > 2 ? "continuous" : undefined);
    const itemId = spec.id ?? ctx.id("dim");
    const dim: DimOf = {
      kind: spec.kind ?? "aligned",
      ...(chain ? { chain } : {}),
      offsetMm: spec.offset ? mm(spec.offset, "dimension.offset") : spot ? 0 : 0.35 * IN_MM,
      ...(spec.direction ? { direction: spec.direction } : {}),
      ...(spec.refs ? { refs: spec.refs } : {}),
      ...(spec.prefix ? { prefix: spec.prefix } : {}),
      ...(spec.suffix ? { suffix: spec.suffix } : {}),
      ...(spec.textOverride ? { textOverride: spec.textOverride } : {}),
      ...(spec.style ? { style: spec.style } : {}),
      ...dimensionTextFields(spec, "dimension"),
    };
    ctx.edit({ type: "add_drawing_item", itemId, ownerId: owner.id, shape: "dimension", points: pts, dim });
    return itemId;
  },

  /** Runs any CAD Modify operation (move, copy, rotate, scale, mirror, arrays, align, offset, trim/extend, split, fillet, chamfer, pin, match_type, delete) on drafted items. */
  modify(ctx: ScriptContext, spec: DraftModifySpec): void {
    const command = onWorking(ctx, "drafting.modify", (m) => {
      const owner = resolveOwner(ctx, m, spec.view, "drafting.modify");
      const ownerItems = documentIndex(m).itemsByOwner.get(owner.id) ?? [];
      const op = convertModifyOp(spec.op);
      const idPrefix = ctx.id("mod");
      const out = modifyCommand(ownerItems, [...spec.items], op, owner.id, idPrefix);
      if (!out.ok) throw new ScriptRunError(`drafting.modify (${spec.op.op}): ${out.reason}`);
      return out.command;
    });
    ctx.editSteps(command);
  },

  /** Assigns drafted items to a detail group so they select, move, and copy together. */
  /** A path as native lines and arcs: through `points`, bent at a stated `bendRadius`, optionally turned at its ends, drawn at a `width`, closed, repeated. Trade-neutral; no radius, width or turn is assumed. Returns `{ group, items }`. */
  path(ctx: ScriptContext, spec: DraftPathSpec): DraftPlaced {
    return drawPath(drafting, ctx, spec);
  },

  /** Round dots along a path by `count` or `spacing`, as filled regions that take the style's fill. */
  distribute(ctx: ScriptContext, spec: DraftDistributeSpec): DraftPlaced {
    return distribute(drafting, ctx, spec);
  },

  /** A region from a line down `depth` below its lowest point: the earth under a grade, the fill under a slab. */
  regionBelow(ctx: ScriptContext, spec: DraftRegionBelowSpec): DraftPlaced {
    return regionBelow(drafting, ctx, spec);
  },

  /** An elevation marker: a glyph, an optional reference line and a note with the elevation (stated, or a named model level's). */
  elevationMarker(ctx: ScriptContext, spec: DraftElevationMarkerSpec): DraftPlaced {
    return elevationMarker(drafting, ctx, spec);
  },

  /** The detail groups in a view: item count, shapes and extent of each. Reads only. */
  groups(ctx: ScriptContext, view: string): readonly DraftGroupInfo[] {
    return groupsOf(ctx, view);
  },

  group(ctx: ScriptContext, spec: DraftGroupSpec): void {
    const owner = ownerOf(ctx, spec.view, "drafting.group");
    const name = spec.group.trim();
    if (!name) throw new ScriptRunError("drafting.group requires a non-empty group name.");
    for (const itemId of spec.items) {
      ctx.edit({ type: "update_drawing_item", itemId, detailGroup: name });
    }
    void owner;
  },

  /**
   * Explicitly assigns separately editable text notes in ONE view or sheet to a named alignment group
   * (`set_note_align_group`), or removes them with `group: null`. Every note keeps its own identity,
   * owner, width, leaders, mask and independent editability; wrapped lines align to the group's widest
   * marker. Refuses notes from another view or non-text items.
   */
  alignNotes(ctx: ScriptContext, spec: DraftAlignNotesSpec): void {
    assertKnownOptions(spec, ALIGN_NOTES_OPTIONS, "drafting.alignNotes");
    const owner = ownerOf(ctx, spec.view, "drafting.alignNotes");
    if (spec.notes.length === 0) throw new ScriptRunError("drafting.alignNotes requires at least one note id in `notes`.");
    const alignGroup = spec.group === null ? null : spec.group.trim();
    if (alignGroup !== null && alignGroup.length === 0) {
      throw new ScriptRunError("drafting.alignNotes requires a non-empty group name, or null to remove notes from their group.");
    }
    ctx.edit({
      type: "set_note_align_group",
      itemIds: [...spec.notes],
      alignGroup,
      ownerId: owner.id,
    });
  },

  /** Read-only: every explicit note alignment group in a view or sheet, its member note ids, and its resolved paper-mm column. */
  noteAlignGroups(ctx: ScriptContext, viewRef: string): readonly DraftNoteAlignGroupInfo[] {
    return onWorking(ctx, "drafting.noteAlignGroups", (m) => {
      const owner = resolveOwner(ctx, m, viewRef, "drafting.noteAlignGroups");
      const items = documentIndex(m).itemsByOwner.get(owner.id) ?? [];
      const columns = noteAlignGroupColumns(items, owner.id, unitSystemOf(m));
      const grouped = new Map<string, string[]>();
      for (const item of items) {
        if (item.deleted || item.shape !== "text" || !item.alignGroup) continue;
        let list = grouped.get(item.alignGroup);
        if (!list) {
          list = [];
          grouped.set(item.alignGroup, list);
        }
        list.push(item.id);
      }
      return [...grouped.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([group, notes]) => ({
          group,
          notes,
          columnMm: columns.get(group) ?? null,
        }));
    });
  },

  /** Lists all available 2D detail components (kernel + active discipline packs), hatch patterns, region tones, line styles, patterns, weights, and leader arrows. */
  catalog(ctx: ScriptContext): {
    readonly components: readonly {
      readonly id: string;
      readonly name: string;
      readonly category: string;
      readonly widthIn: number;
      readonly heightIn: number;
      readonly linear: boolean;
      /** A parametric component's options (pass them as `drafting.component({ options })`); length bounds and defaults in inches. */
      readonly options?: readonly CatalogComponentOption[];
    }[];
    readonly hatchPatterns: readonly HatchPattern[];
    readonly regionTones: readonly RegionTone[];
    readonly lineStyles: readonly { readonly id: DetailLineStyleId; readonly name: string }[];
    readonly linePatterns: readonly LinePattern[];
    readonly lineWeights: readonly LineWeight2D[];
    readonly leaderArrows: readonly NoteLeaderArrow[];
  } {
    const components = onWorking(ctx, "drafting.catalog", () =>
      detailComponents().map((c) => ({
        id: c.id,
        name: c.name,
        category: c.category,
        widthIn: Math.round((c.widthMm / IN_MM) * 100) / 100,
        heightIn: Math.round((c.heightMm / IN_MM) * 100) / 100,
        linear: c.linear === true,
        ...catalogOptions(c.id),
      })),
    );
    return {
      components,
      hatchPatterns: [...HATCH_PATTERNS],
      regionTones: [...REGION_TONES],
      lineStyles: DETAIL_LINE_STYLES.map((s) => ({ id: s.id, name: s.name })),
      linePatterns: [...LINE_PATTERNS],
      lineWeights: [...LINE_WEIGHTS_2D],
      leaderArrows: [...NOTE_LEADER_ARROWS],
    };
  },

  /** Audits a drafting view for CAD legibility & print quality: text-vs-text overlaps, unmasked text crossing linework, items clipped outside crop, and orphaned dimensions. */
  check(
    ctx: ScriptContext,
    viewRef: string,
    options?: { readonly annotations?: boolean | AnnotationConflictOptions },
  ): DetailCheckReport & { readonly ok: boolean; readonly dimCount: number; readonly issues: readonly string[]; readonly annotationConflicts?: AnnotationConflictReport } {
    if (options) assertKnownOptions(options, knownOptionKeys<typeof options>({ annotations: true }), "drafting.check");
    if (typeof options?.annotations === "object") checkConflictOptions(options.annotations, "drafting.check.annotations");
    return onWorking(ctx, "drafting.check", (m) => {
      const owner = resolveOwner(ctx, m, viewRef, "drafting.check");
      if (!owner.view) throw new ScriptRunError("drafting.check operates on a view, not a sheet.");
      const report = checkDetailView(m, owner.id);
      const requested = options?.annotations;
      if (requested) requireWholeDrawing(ctx, owner.view, "drafting.check with annotations");
      const annotationConflicts = requested ? analyzeAnnotationConflicts(m, owner.id, requested === true ? {} : requested) : undefined;
      const issues: string[] = [
        ...report.textOverlaps.map((o) => `Text overlap (${o.overlapAreaMm2} mm²): "${o.aText}" (${o.aId}) ↔ "${o.bText}" (${o.bId})`),
        ...report.lineCrossings.map((c) => `Unmasked text crosses ${c.crossingCount} line(s): "${c.text}" (${c.itemId})`),
        ...report.clippedItems.map((id) => `Item clipped outside crop box: ${id}`),
        ...report.orphanedDimensions.map((id) => `Dimension has orphaned element ref: ${id}`),
        ...(report.unresolvedNoteLeaders ?? []).map((id) => `Note leader follows something that is gone or that this view can't place: ${id} (the sheet can't be printed or issued until it is repaired, detached or deleted)`),
        ...(report.unresolvedLeaderRoutes ?? []).map((id) => `Routed leader can't get past other text, leaders or dimensions: ${id} (move the note or what is in the way; drafting.leaderRoutes says what it crosses)`),
      ];
      return { ...report, ok: report.clean, dimCount: report.dimensionCount, issues, ...(annotationConflicts ? { annotationConflicts } : {}) };
    });
  },

  /** A target for a note leader to follow on a plan, section, elevation or detail: `drafting.follow("wall-3", "mid")`, `drafting.follow(lineId, "end")`. */
  follow(_ctx: ScriptContext, target: string, anchor?: string, index?: number): DraftFollow {
    return { follows: target, ...(anchor ? { anchor } : {}), ...(index !== undefined ? { index } : {}) };
  },

  /**
   * Read-only: whether a reference resolves in a view, and if not why. `ok` carries where (view coordinates, mm);
   * `orphaned` means the target was deleted; `unresolved_in_view` that the view can't place it; `invalid` that the reference means nothing.
   */
  anchorState(ctx: ScriptContext, viewRef: string, target: string, anchor = "mid", index?: number): ReturnType<typeof resolveReference> {
    return onWorking(ctx, "drafting.anchorState", (m) => {
      const owner = resolveOwner(ctx, m, viewRef, "drafting.anchorState");
      if (!owner.view) throw new ScriptRunError("drafting.anchorState operates on a view, not a sheet.");
      return resolveReference(m, owner.view, { elementId: target, anchor, ...(index !== undefined ? { index } : {}) });
    });
  },

  /**
   * Lets dimensions and notes go of what they follow, on purpose. Each keeps where it points now, or where it last
   * pointed when its target is gone. This is how a note leader or dimension that `drafting.check` reports is repaired
   * without a target, and how a copy that must not follow the original is made fixed.
   */
  detachReferences(ctx: ScriptContext, spec: { readonly view: string; readonly items: readonly string[] }): void {
    assertKnownOptions(spec, knownOptionKeys<typeof spec>({ view: true, items: true }), "drafting.detachReferences");
    onWorking(ctx, "drafting.detachReferences", (m) => {
      const owner = resolveOwner(ctx, m, spec.view, "drafting.detachReferences");
      for (const id of spec.items) {
        const el = m.elements[id];
        if (el?.kind !== "drawing_item" || el.deleted || el.ownerId !== owner.id) throw new ScriptRunError(`drafting.detachReferences: ${id} is not a drawing item in ${spec.view}. Nothing was detached.`);
      }
    });
    ctx.edit({ type: "detach_drawing_item_references", itemIds: [...spec.items] });
  },

  /**
   * Turns automatic routing on or off for a note's leaders (all of them, or the ones at `leaders` positions). On: each
   * path is chosen when the view is drawn. Off: the leader goes back to a placed one, drawn straight from its note to its
   * tip (or through `elbow` if you give one). The tip, and what the leader follows, are kept either way.
   */
  leaderRouting(ctx: ScriptContext, spec: { readonly view: string; readonly note: string; readonly route: "auto" | "manual"; readonly leaders?: readonly number[]; readonly elbow?: DraftPoint }): void {
    assertKnownOptions(spec, knownOptionKeys<typeof spec>({ view: true, note: true, route: true, leaders: true, elbow: true }), "drafting.leaderRouting");
    const leaders = onWorking(ctx, "drafting.leaderRouting", (m) => {
      const owner = resolveOwner(ctx, m, spec.view, "drafting.leaderRouting");
      if (!owner.view || owner.view.viewType === "three_d") throw new ScriptRunError("drafting.leaderRouting works on a plan, section, elevation or detail.");
      const el = m.elements[spec.note];
      if (el?.kind !== "drawing_item" || el.deleted || !el.note || el.ownerId !== owner.id) throw new ScriptRunError(`drafting.leaderRouting: ${spec.note} is not a note in ${spec.view}.`);
      return leadersOf(el.note);
    });
    if (spec.route !== "auto" && spec.route !== "manual") throw new ScriptRunError('drafting.leaderRouting: route takes "auto" or "manual".');
    if (spec.route === "auto" && spec.elbow) throw new ScriptRunError('drafting.leaderRouting: route "auto" chooses the path; leave out elbow.');
    const picked = new Set(spec.leaders ?? leaders.map((_, i) => i));
    for (const i of picked) if (!Number.isInteger(i) || i < 0 || i >= leaders.length) throw new ScriptRunError(`drafting.leaderRouting: the note has ${leaders.length} leader(s); there is no leaders[${i}].`);
    const next = leaders.map((l, i) => {
      if (!picked.has(i)) return l;
      const { route: _route, elbow: _elbow, ...rest } = l;
      if (spec.route === "auto") return { ...rest, route: "auto" as const };
      return { ...rest, ...(spec.elbow ? { elbow: ptMm(spec.elbow, "leaderRouting.elbow") } : {}) };
    });
    ctx.edit({ type: "move_text_note", itemId: spec.note, leaders: next });
  },

  /**
   * Read-only: every automatically routed leader in a view, as it draws now. Each has its `path` (paper mm), `bends`,
   * `lengthMm`, `status` (`valid`; `compromised`: clear of collisions but closer than 1 mm to something, or crossing
   * linework next to its tip; `unresolved`: every path crosses text, another leader or a dimension, and the least bad one
   * is drawn), the `issues` behind that status, and `target` (the 5B-2 state of what it follows, or `none`). Needs the
   * whole drawing (`reads: { all: true }`) unless the script creates the detail in this run.
   */
  leaderRoutes(ctx: ScriptContext, viewRef: string): readonly LeaderRouteInView[] {
    return onWorking(ctx, "drafting.leaderRoutes", (m) => {
      const owner = resolveOwner(ctx, m, viewRef, "drafting.leaderRoutes");
      if (!owner.view) throw new ScriptRunError("drafting.leaderRoutes operates on a view, not a sheet.");
      requireWholeDrawing(ctx, owner.view, "drafting.leaderRoutes");
      return leaderRoutes(m, owner.id);
    });
  },

  /**
   * Read-only: a proposal for where a view's notes should sit so their words and routed leaders stay clear of each
   * other and of the view's other annotation. Changes nothing; pass the result to `drafting.applyComposition` to make
   * the moves. Only notes whose leaders all route automatically (`route: "auto"`) may move, never a note whose leader
   * was placed by hand, a note with no leader, one in `lock`, or one left out of `only`; tags, dimensions and symbols
   * never move. A note clear at the start stays where it is and stays clear; nothing else that stays put gains a definite conflict. Each note's tips and what it follows stay as they are. `status`: `composed`, `compromised` (clear but
   * tight), `unresolved` (something still collides: each such note says what) or `nothing_to_compose`. `before` and
   * `after` count the view's routes and definite annotation conflicts as the drawing shows them.
   */
  composeNotes(ctx: ScriptContext, spec: { readonly view: string; readonly lock?: readonly string[]; readonly only?: readonly string[]; readonly maxMoveMm?: number }): ViewComposition {
    assertKnownOptions(spec, knownOptionKeys<typeof spec>({ view: true, lock: true, only: true, maxMoveMm: true }), "drafting.composeNotes");
    return onWorking(ctx, "drafting.composeNotes", (m) => {
      const owner = resolveOwner(ctx, m, spec.view, "drafting.composeNotes");
      if (!owner.view || owner.view.viewType === "three_d") throw new ScriptRunError("drafting.composeNotes works on a plan, section, elevation or detail.");
      if (spec.maxMoveMm !== undefined && !(spec.maxMoveMm > 0)) throw new ScriptRunError("drafting.composeNotes: maxMoveMm must be more than 0.");
      requireWholeDrawing(ctx, owner.view, "drafting.composeNotes");
      return composeViewAnnotations(m, owner.id, { ...(spec.lock ? { lock: spec.lock } : {}), ...(spec.only ? { only: spec.only } : {}), ...(spec.maxMoveMm !== undefined ? { maxMoveMm: spec.maxMoveMm } : {}) });
    });
  },

  /**
   * Makes the moves a `drafting.composeNotes` proposal lists, as ordinary note moves (each one undoes on its own). The
   * view is composed again first; if that no longer gives the same moves (something changed since the preview), nothing
   * is moved and the call says so. Returns how many notes moved.
   */
  applyComposition(ctx: ScriptContext, proposal: ViewComposition): number {
    const again = onWorking(ctx, "drafting.applyComposition", (m) => {
      const view = m.elements[proposal.viewId];
      if (view?.kind !== "view" || view.deleted) throw new ScriptRunError(`drafting.applyComposition: view ${proposal.viewId} is gone.`);
      requireWholeDrawing(ctx, view, "drafting.applyComposition");
      return composeViewAnnotations(m, proposal.viewId, proposal.options);
    });
    if (canonicalJson(again.moves) !== canonicalJson(proposal.moves)) throw new ScriptRunError("drafting.applyComposition: the view changed since this proposal was made, so it would move notes differently. Call drafting.composeNotes again and check the new proposal.");
    for (const mv of proposal.moves) ctx.edit({ type: "move_text_note", itemId: mv.itemId, at: mv.at });
    return proposal.moves.length;
  },

  /**
   * Read-only: where a view's annotations collide (leader against leader, leader against text, text against text,
   * text against linework, annotation against a dimension). Changes nothing; see `AnnotationConflictReport`. Needs the
   * whole drawing (`reads: { all: true }`) unless the script creates the detail in this run.
   */
  annotationConflicts(ctx: ScriptContext, viewRef: string, options: AnnotationConflictOptions = {}): AnnotationConflictReport {
    checkConflictOptions(options, "drafting.annotationConflicts");
    return onWorking(ctx, "drafting.annotationConflicts", (m) => {
      const owner = resolveOwner(ctx, m, viewRef, "drafting.annotationConflicts");
      if (!owner.view) throw new ScriptRunError("drafting.annotationConflicts operates on a view, not a sheet.");
      requireWholeDrawing(ctx, owner.view, "drafting.annotationConflicts");
      return analyzeAnnotationConflicts(m, owner.id, options);
    });
  },
};
