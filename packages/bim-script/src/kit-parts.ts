import {
  builtinPartType,
  elementsOfKind,
  withLeadTime,
  withProductSelection,
  type LeadTimeInput,
  type ProductSelectionInput,
  ASSET_CARE_KEYS,
  withAssetCare,
  warrantyStartProblem,
  WARRANTY_START_PARAM,
  type AssetCareInput,
  avatarOf,
  BUILTIN_SERVICES,
  BUILTIN_SYSTEM_KIND_IDS,
  CLEARANCE_FACES,
  DEFAULT_SKIN_AROUND,
  PAINT_LAYERS,
  PAINT_LIMITS,
  PART_MATERIAL_LIMITS,
  type Painting,
  skinFileInfoOf,
  skinPicture,
  type SkinFileInfo,
  FormulaError,
  SERVICE_LINE_CODE_POINT,
  activeServiceRegistry,
  builtinPartTypes,
  clearancePurposeTable,
  connectorDomainSchema,
  type ServiceConnector,
  PART_CATEGORIES,
  evaluateFormula,
  parseFormula,
  partConnectorServiceProblems,
  partConnectorWarnings,
  partDefinition,
  paramValue,
  paintPart,
  partFinishes,
  partMaterialSchema,
  partModelSchema2,
  type PaintWhere,
  type PartMaterial,
  partTypeDefinitionSchema,
  partTypeIssues,
  previewPartReloadImpact,
  previewTypeChangeImpact,
  type TypeChangeImpact,
  type TypeChangeImpactSpec,
  type PartReloadImpact,
  type ClearanceZone,
  type ConnectorDisposition,
  type ConnectorRole,
  planeFrame,
  rawServiceLabel,
  refreshBuiltinPartTypes,
  resolveGeometry,
  sizeNameCollision,
  localBounds,
  orientedExtrusionFrame,
  simplePrismRing,
  type ImportedBodyRef,
  type LibraryEntry,
  type RefreshBuiltinPartTypesOptions,
  type RefreshBuiltinPartTypesResult,
  type PartConnector,
  AVATAR_BEHAVIOR,
  DRIVE_BEHAVIOR,
  LEAN_BEHAVIOR,
  STATIONARY_DRIVE_BEHAVIOR,
  LOAD_BEHAVIOR,
  RIDES_BEHAVIOR,
  type PartBehavior,
  type ModelState,
  type PartDrive,
  type PartFeature2,
  type PartHostingMode,
  type PartModel2,
  type PartModel3,
  type DriveKey,
  type InteractionState,
  type InteractionTrigger,
  type PartGripKind,
  type PartInteraction,
  interactionGrip,
  type InteractionGrip,
  useRest,
  useValues,
  partInteractions,
  type PartRide,
  type AvatarMotionKind,
  type PartAvatar,
  type PartPosition,
  type PartProfile,
  type PartSymbol,
  type PartTypeDefinition,
  type PlaneAxis,
  type ReferencePlane,
  type Sketch,
  type SymbolPrimitive,
} from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { fpDeviceType, type FpDeviceKind } from "@permitzip/bim-library";
import {
  COOLING_TABLE_SOURCE_PARAM,
  DEHUMIDIFICATION_SETPOINT_PARAM,
  HVAC_HEATING_TYPES,
  HVAC_RATING_PARAMS,
  HVAC_RATING_PARAM_DEFS,
  SELECTION_BASIS_PARAM_DEFS,
  buildCoolingCapacityTables,
  coolingModeTables,
  coolingTableCoverage,
  coolingTableNotes,
  readCoolingCapacityTables,
  coolingStageAirflowParam,
  unitAirPath,
  type UnitAirPath,
  type UnitAirPathSpec,
  type CoolingCapacityStageSpec,
  type CoolingCapacityTableSpec,
  type CoolingTableCoverage,
  type CoolingModeTableSpec,
  type HvacHeatingType,
  ENERGY_CODE_EXCEPTION_ID,
  ENERGY_CODE_INPUT_DEFS,
  ENERGY_CODE_PARAM_DEFS,
  ENERGY_CODE_PARAMS,
  energyCodeValueIssue,
  VENTILATION_CONTROL_PARAM_DEFS,
  VENTILATION_CONTROL_PARAMS,
  type VentilationControl,
  type ECONOMIZER_RELIEFS,
  statedEconomizerType,
  type ECONOMIZER_TYPES,
  type FAN_VOLUME_CONTROLS,
  type HighLimitType,
  type HvacEquipmentClass,
  type SYSTEM_ZONINGS,
} from "@permitzip/bim-pack-thermal";
import { ScriptRunError, type ScriptContext } from "./context";
import { firstIssue, materialFields, MATERIAL_SPEC_OPTIONS, type MaterialSpec } from "./kit-material-spec";
import { previewParameterDefinitions } from "./kit-part-parameter-review";
import { partConnectorAt, partConnectorFit, partHostingRead, partPlacement, partSolids } from "./kit-part-reads";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { refuseExtraUnit } from "./length-option";
import { onWorking, onWorkingIfAny, sliceOf } from "./working";
import { figureOf } from "./skin-rig";
import { readSkinFiles, skinFileRead } from "./skin-file-read";
import { ScriptReadError, sliceHoldsAll } from "./slice";

export type { PartParameterReview, PartParameterReviewRow, PartParameterReviewSpec, PartParameterSide } from "./kit-part-parameter-review";
export type { ConnectorFitInput, ConnectorFitRead, ConnectorOnPart, ConnectorPoseRead, PartConnectorRead, PartHostingRead, PartPlacementRead, PartSolidOverlapRead, PartSolidRead, PartSolidsRead, PartSolidThicknessTotalRead, PlanPointRead } from "./kit-part-reads";

/**
 * `parts`: the kit's part helpers. A script builds one size of a part and
 * gets the kernel's own part-type definition back, checked with the kernel's
 * own rules, so a refusal is in the kernel's words.
 *
 * Every body is a feature of the part's solid program (part model schema 2):
 * profiles (rectangles with filleted or chamfered corners, circles, any
 * polygon, with holes) extruded, revolved, swept along straights and bends,
 * lofted between sections, cut, patterned and mirrored, plus imported vendor
 * bodies. The same solid is what the 3D view, the sheets, clash and IFC
 * export read, and what the part's pictures are drawn from. `box`,
 * `cylinder` and `transition` are short forms of those operations.
 *
 * Lengths are measures from the shared unit library (`units.in(24)`) or a
 * parameter's dimension (`p.param(...)`); the kit stores millimetres, as the
 * kernel does. Nothing here names a trade or a vendor.
 */

type Dim = ReferencePlane["offset"];
type ParamDef = PartTypeDefinition["typeParams"][number];
type ParamValue = PartTypeDefinition["typeValues"][string];
type DetailLevel = "coarse" | "medium" | "fine";
type Mechanism = Pick<PartModel3, "bodies" | "joints" | "closures">;
type Point = Sketch["points"][number];
type Entity = Sketch["entities"][number];
type Constraint = Sketch["constraints"][number];

/** A length: a measure (fixed) or a parameter's dimension (`p.param(...)`), which follows the parameter per size. */
export type Length = Measure | Dim;

/**
 * A 2D plan symbol primitive accepted by `PartBuilder.planSymbol` and
 * `parts.setPlanSymbol`. Extends the kernel `SymbolPrimitive` with two
 * ergonomic shorthands normalized before storage:
 * - `kind: "polyline"` may omit `closed` (defaults to `false`).
 * - `kind: "rect"` may pass `{ min: [x1, y1], max: [x2, y2] }` instead of `center` + `size`.
 */
export type PlanSymbolPrimitive =
  | Exclude<SymbolPrimitive, { kind: "rect" | "polyline" }>
  | Extract<SymbolPrimitive, { kind: "rect" }>
  | (Omit<Extract<SymbolPrimitive, { kind: "rect" }>, "center" | "size"> & {
      readonly min: readonly [number, number];
      readonly max: readonly [number, number];
      readonly center?: undefined;
      readonly size?: undefined;
    })
  | (Omit<Extract<SymbolPrimitive, { kind: "polyline" }>, "closed"> & {
      readonly closed?: boolean;
    });

export const FACES = ["top", "bottom", "front", "back", "left", "right"] as const;
export type Face = (typeof FACES)[number];

/** The drawing planes a profile is drawn on: plan (x right, y up, pushed up z), front (y right, z up, pushed along x toward the front), side (x right, z up, pushed along y to the left). */
export const VIEWS = ["plan", "front", "side"] as const;
export type View = (typeof VIEWS)[number];

const VIEW_AXIS: Readonly<Record<View, PlaneAxis>> = { plan: "z", front: "x", side: "y" };
const BUILTIN_PLANE: Readonly<Record<PlaneAxis, string>> = { x: "center_lr", y: "center_fb", z: "base" };

export class PartBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PartBuildError";
  }
}

function describeInvalidValue(v: unknown): string {
  if (v === undefined) return "undefined";
  if (v === null) return "null";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return JSON.stringify(v.length > 40 ? `${v.slice(0, 37)}...` : v);
  if (typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `array(${v.length})`;
  if (typeof v === "object") {
    const keys = Object.keys(v as Record<string, unknown>);
    return keys.length > 0 ? `{ ${keys.slice(0, 4).join(", ")} }` : "{}";
  }
  return typeof v;
}

function isMeasure(v: unknown): v is Measure {
  return typeof v === "object" && v !== null && "kind" in v && "value" in v;
}

function isParamDim(v: unknown): v is { readonly param: string; readonly scale?: number; readonly add?: number } {
  return typeof v === "object" && v !== null && "param" in v && typeof (v as { param?: unknown }).param === "string";
}

function isFormulaDim(v: unknown): v is { readonly formula: string } {
  return typeof v === "object" && v !== null && "formula" in v && typeof (v as { formula?: unknown }).formula === "string";
}

function mm(v: Length, what: string): Dim {
  if (v === undefined || v === null) {
    throw new PartBuildError(`${what} is required (got ${v === null ? "null" : "undefined"}); pass a length like units.in(12) or a parameter dimension.`);
  }
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new PartBuildError(`${what} must be a finite number (got ${String(v)}).`);
    return v;
  }
  if (isMeasure(v)) {
    if (v.kind !== "length") throw new PartBuildError(`${what} is a length; the value given is a ${v.kind}.`);
    refuseExtraUnit(v, what);
    return Math.round(measureIn(v, "mm") * 1000) / 1000;
  }
  if (isParamDim(v) || isFormulaDim(v)) return v;
  throw new PartBuildError(`${what} must be a length (e.g. units.in(12)), a number in mm, or a parameter dimension (got ${describeInvalidValue(v)}).`);
}

/** A point in a part's own frame, for `parts.pieceAlong`. */
export interface PiecePoint {
  readonly x: Length;
  readonly y: Length;
  readonly z: Length;
}

/** A solid of a part type's simple geometry (`PartTypeDefinition.geometry`), as `parts.pieceAlong` makes one. */
export type PiecePrimitive = PartTypeDefinition["geometry"][number];

/**
 * One solid of a part type pushed from `from` to `to` (points in the part's own frame): a level or sloped rail, a
 * raked baluster, a post. `section` is its outline across the push, from the line: its x level and square across the
 * push (to the left, looking along it), its y the rest of the frame (up, for a level or sloped push). Pushed
 * straight up, it is an upright `extrusion` and `section` is its plan outline from `from`; any other way, an
 * `oriented_extrusion`. Every reader (3D, sections, clash, exports) draws it where it is, and an IFC railing of
 * several solids comes in as these.
 */
function pieceAlong(from: PiecePoint, to: PiecePoint, section: readonly (readonly [Length, Length])[], opts: { readonly material?: string } = {}): PiecePrimitive {
  const a = [fixed(from.x, "from.x"), fixed(from.y, "from.y"), fixed(from.z, "from.z")] as const;
  const b = [fixed(to.x, "to.x"), fixed(to.y, "to.y"), fixed(to.z, "to.z")] as const;
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
  const length = Math.hypot(...d);
  if (!(length > 0)) throw new PartBuildError("pieceAlong: `from` and `to` are the same point; a piece needs a length.");
  if (section.length < 3 || section.length > 64) throw new PartBuildError(`pieceAlong: a section needs 3 to 64 corners (got ${section.length}).`);
  const corners = section.map(([u, v], i) => [fixed(u, `section[${i}][0]`), fixed(v, `section[${i}][1]`)] as const);
  const material = opts.material ? { material: opts.material } : {};
  const round = (n: number) => Math.round(n * 1000) / 1000 + 0;
  const height = round(length);
  if (!Number.isFinite(height) || height <= 0) throw new PartBuildError("pieceAlong: the piece needs a finite positive length after rounding to 0.001 mm.");
  // A direction to nine places: what the importer keeps, so a piece drawn here and one brought in read alike.
  const axis: [number, number, number] = [d[0], d[1], d[2]].map((n) => Math.round((n / length) * 1e9) / 1e9 + 0) as [number, number, number];
  const frame = orientedExtrusionFrame(axis);
  // Each corner from the part's point, read along the frame the stored direction gives.
  const along = (p: readonly [number, number, number], f: readonly [number, number, number]) => p[0] * f[0] + p[1] * f[1] + p[2] * f[2];
  const sectionPoints = corners.map(([u, v]) => {
    if (!frame) return { x: round(a[0] + u), y: round(a[1] + v) };
    const at = (i: 0 | 1 | 2) => a[i] + frame.y[i] * u + frame.z[i] * v;
    const p = [at(0), at(1), at(2)] as const;
    return { x: round(along(p, frame.y)), y: round(along(p, frame.z)) };
  });
  // Check the actual stored coordinates. A tiny edge can disappear when rounded to 0.001 mm.
  const ring = simplePrismRing(sectionPoints);
  if (!Array.isArray(ring)) throw new PartBuildError("pieceAlong: draw a section with positive area whose edges do not cross or touch.");
  const profile = ring.map(({ x, y }): [number, number] => [x, y]);
  if (!frame) return { kind: "extrusion", profile, z: round(a[2]), height, ...material };
  return { kind: "oriented_extrusion", profile, z: round(along(a, frame.x)), height, axis, ...material };
}

/** A fixed length in millimetres; a parameter's dimension is refused in words (paths and polygon corners are fixed per size). */
function fixed(v: Length, what: string): number {
  const d = mm(v, what);
  if (typeof d !== "number") throw new PartBuildError(`${what} must be a fixed length (units.in(…)), not a parameter: it is worked out once per size.`);
  return d;
}

function scaled(d: Dim, by: number): Dim {
  if (typeof d === "number") return Math.round(d * by * 1000) / 1000;
  if (isParamDim(d)) return { param: d.param, scale: (d.scale ?? 1) * by, ...(d.add !== undefined ? { add: d.add * by } : {}) };
  if (isFormulaDim(d)) return { formula: `(${d.formula}) * ${by}` };
  throw new PartBuildError(`Expected a numeric, parameter, or formula dimension (got ${describeInvalidValue(d)}).`);
}

function term(d: Dim): string {
  if (typeof d === "number") return String(d);
  if (isParamDim(d)) return `(${d.param} * ${d.scale ?? 1} + ${d.add ?? 0})`;
  if (isFormulaDim(d)) return `(${d.formula})`;
  throw new PartBuildError(`Expected a numeric, parameter, or formula dimension (got ${describeInvalidValue(d)}).`);
}

function sum(a: Dim, b: Dim): Dim {
  if (typeof a === "number" && typeof b === "number") return Math.round((a + b) * 1000) / 1000;
  if (typeof b === "number" && isParamDim(a)) return { ...a, add: (a.add ?? 0) + b };
  if (typeof a === "number" && isParamDim(b)) return { ...b, add: (b.add ?? 0) + a };
  return { formula: `${term(a)} + ${term(b)}` };
}

function normalizePlanSymbolPrimitive(p: PlanSymbolPrimitive): SymbolPrimitive {
  if (p.kind === "polyline") {
    return { ...p, closed: p.closed ?? false };
  }
  if (
    p.kind === "rect" &&
    "min" in p &&
    p.min !== undefined &&
    "max" in p &&
    p.max !== undefined &&
    !("center" in p && p.center !== undefined) &&
    !("size" in p && p.size !== undefined)
  ) {
    const { min, max, ...rest } = p;
    const [x1, y1] = min;
    const [x2, y2] = max;
    if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
      throw new PartBuildError("planSymbol rect min/max coordinates must be finite numbers.");
    }
    const center: [number, number] = [(x1 + x2) / 2, (y1 + y2) / 2];
    const size: [number, number] = [Math.abs(x2 - x1), Math.abs(y2 - y1)];
    return { ...rest, kind: "rect", center, size };
  }
  return p as SymbolPrimitive;
}

const neg = (d: Dim): Dim => scaled(d, -1);
const isZero = (d: Dim): boolean => typeof d === "number" && Math.abs(d) < 1e-9;

// ------------------------------------------------------------------ profiles

type Corner = { readonly kind: "fillet" | "chamfer"; readonly size: Dim };
type Shape =
  | { readonly kind: "rect"; readonly w: Dim; readonly h: Dim; readonly cx: Dim; readonly cy: Dim; readonly corner?: Corner }
  | { readonly kind: "circle"; readonly r: Dim; readonly cx: Dim; readonly cy: Dim }
  | { readonly kind: "polygon"; readonly pts: readonly (readonly [number, number])[]; readonly corner?: { readonly kind: "fillet" | "chamfer"; readonly size: number } };

/**
 * A closed 2D outline with any holes, drawn in a view's own coordinates and
 * used by any body operation. Build one with `parts.rect`, `parts.circle` or
 * `parts.polygon`; `hole` cuts another outline through it; `at` moves it.
 */
export class Profile {
  constructor(
    readonly outline: Shape,
    readonly holes: readonly Shape[] = [],
  ) {}

  /** This profile with `inner`'s outline cut through it. */
  hole(inner: Profile): Profile {
    if (inner.holes.length > 0) throw new PartBuildError("A hole can't have holes of its own; cut them as separate holes.");
    return new Profile(this.outline, [...this.holes, inner.outline]);
  }

  /** The same profile moved by (du, dv) in its view's coordinates. */
  at(du: Length, dv: Length): Profile {
    const u = mm(du, "Move");
    const v = mm(dv, "Move");
    const move = (s: Shape): Shape => {
      if (s.kind === "polygon") {
        const fu = fixed(du, "Moving a polygon");
        const fv = fixed(dv, "Moving a polygon");
        return { ...s, pts: s.pts.map(([a, b]) => [a + fu, b + fv] as const) };
      }
      return { ...s, cx: sum(s.cx, u), cy: sum(s.cy, v) };
    };
    return new Profile(move(this.outline), this.holes.map(move));
  }
}

/** Only the body options of a wider spec (a box's `at` also carries its position). */
function bodyOpts(o: BodyOptions | undefined): BodyOptions {
  return { ...(o?.cut ? { cut: true } : {}), ...(o?.show ? { show: o.show } : {}), ...(o?.material ? { material: o.material } : {}), ...(o?.id ? { id: o.id } : {}), ...(o?.support !== undefined ? { support: o.support } : {}) };
}

function centerOf(c: readonly [Length, Length] | undefined): [Dim, Dim] {
  return c ? [mm(c[0], "Centre"), mm(c[1], "Centre")] : [0, 0];
}

function rectProfile(width: Length, height: Length, opts: { readonly center?: readonly [Length, Length]; readonly fillet?: Length; readonly chamfer?: Length } = {}): Profile {
  if (opts.fillet !== undefined && opts.chamfer !== undefined) throw new PartBuildError("A rectangle's corners are filleted or chamfered, not both.");
  const [cx, cy] = centerOf(opts.center);
  const corner: Corner | undefined = opts.fillet !== undefined ? { kind: "fillet", size: mm(opts.fillet, "Fillet") } : opts.chamfer !== undefined ? { kind: "chamfer", size: mm(opts.chamfer, "Chamfer") } : undefined;
  return new Profile({ kind: "rect", w: mm(width, "Width"), h: mm(height, "Height"), cx, cy, ...(corner && !isZero(corner.size) ? { corner } : {}) });
}

function circleProfile(diameter: Length, opts: { readonly center?: readonly [Length, Length] } = {}): Profile {
  const [cx, cy] = centerOf(opts.center);
  return new Profile({ kind: "circle", r: scaled(mm(diameter, "Diameter"), 0.5), cx, cy });
}

function polygonProfile(points: readonly (readonly [Length, Length])[], opts: { readonly fillet?: Length; readonly chamfer?: Length } = {}): Profile {
  if (points.length < 3) throw new PartBuildError("A polygon needs three or more corners.");
  if (points.length > PART_LIMITS.polygonCorners) throw new PartBuildError(`A polygon has at most ${PART_LIMITS.polygonCorners} corners; this one has ${points.length}.`);
  if (opts.fillet !== undefined && opts.chamfer !== undefined) throw new PartBuildError("A polygon's corners are filleted or chamfered, not both.");
  let pts = points.map(([u, v], i) => [fixed(u, `Corner ${i + 1}`), fixed(v, `Corner ${i + 1}`)] as const);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i] as readonly [number, number];
    const b = pts[(i + 1) % pts.length] as readonly [number, number];
    area += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.abs(area) < 1e-6) throw new PartBuildError("The polygon encloses no area.");
  if (area < 0) pts = [...pts].reverse();
  const corner = opts.fillet !== undefined ? { kind: "fillet" as const, size: fixed(opts.fillet, "Fillet") } : opts.chamfer !== undefined ? { kind: "chamfer" as const, size: fixed(opts.chamfer, "Chamfer") } : undefined;
  return new Profile({ kind: "polygon", pts, ...(corner && corner.size > 0 ? { corner } : {}) });
}

// ------------------------------------------------------------------ the builder

export interface PartStart {
  /** The size's name (the type name people see: "24x12"). */
  readonly type: string;
  /** Ordered subcomponents, their internal paths, diagram and performance data. */
  readonly assembly?: Pick<PartTypeDefinition, "sections" | "sectionLinks" | "schematic" | "curves" | "scheduleKey">;
  /** A visual rendering alongside the measured solid. */
  readonly visualAsset?: PartTypeDefinition["visualAsset"];
  /** Plan representation and editable size rows on a modeled part. */
  readonly planDisplay?: PartModel2["planDisplay"];
  readonly sizes?: PartModel2["types"];
  /** Shared mark used by drawing tags and schedules. */
  readonly typeMark?: string;
  /** One of the kernel's part categories. */
  readonly category: (typeof PART_CATEGORIES)[number];
  readonly description?: string;
  /**
   * What it mounts on: `"wall_face"` snaps flush onto wall finish faces (+Y into room) and auto-rotates on hover/drag.
   * `"suspended"` hangs on rods or cables at any height; `"ceiling_space"` goes above the ceiling.
   */
  readonly hosting?: PartHostingMode;
  /** What a tag shows, in order: parameter names, or "mark" / "type_name". */
  readonly tagFields?: readonly string[];
}

export interface ConnectorOnFace {
  readonly id: string;
  readonly label: string;
  /** A connector domain the registry knows (duct, pipe, electrical, …). */
  readonly domain: Exclude<ServiceConnector, "none">;
  /** A system kind the registry knows. */
  readonly systemKind: PartConnector["systemKind"];
  /** `rect` takes width and height, `round` a diameter, `none` neither (a power point). */
  readonly shape: "rect" | "round" | "none";
  readonly width?: Length;
  readonly height?: Length;
  readonly diameter?: Length;
  /** Offset on the face from its centre: along the face's first and second axes (top/bottom: x, y; front/back: y, z from mid-height; left/right: x, z from mid-height). */
  readonly offset?: readonly [Length, Length];
  readonly flow?: number | Dim;
  readonly flowDirection?: "in" | "out" | "bidirectional";
  /** Explicit network role on this port (`"source"`, `"load"`, or `"passthrough"`). */
  readonly role?: ConnectorRole;
  /** True when this connector is intentionally open to atmosphere / space by design. */
  readonly openAsDesigned?: boolean;
  /** How the opening joins the next piece: an end type an add-on declares (`<pack>.<name>`). */
  readonly endType?: string;
  /** Local width direction for a rectangular port. Must be perpendicular to its facing. */
  readonly widthAxis?: readonly [number, number, number];
  /** Outdoor air intake protection and connector-specific registered values. */
  readonly intake?: PartConnector["intake"];
  readonly values?: PartConnector["values"];
  /** Supply volts, a parameter, or a list of nameplate ratings such as [208, 230]. */
  readonly voltage?: Dim | readonly number[];
  readonly poles?: 1 | 2 | 3;
  readonly loadClass?: string;
  readonly continuous?: boolean;
  readonly motorHp?: Dim;
}

/** Connector placement spec at an exact local point on the part. */
export type ConnectorAtSpec = Omit<ConnectorOnFace, "offset"> & {
  readonly at: readonly [Length, Length, Length];
  /** A named face or any nonzero outward vector in local XYZ coordinates. */
  readonly facing: Face | readonly [number, number, number];
};

/** Common options of every body operation. */
export interface BodyOptions {
  /** Removes material instead of adding it. */
  readonly cut?: boolean;
  /** Detail levels it shows at (absent: all). */
  readonly show?: readonly DetailLevel[];
  readonly material?: string;
  /** Its id, to pattern or mirror it later (absent: f1, f2, …). */
  readonly id?: string;
  /** Holds the part up (a hanger wire, rod or bracket): clearance zones are measured from the other bodies. Patterns and mirrors of it are supports too. */
  readonly support?: boolean;
}

/** A point of a skin in the part's own frame. A plain number is millimetres. */
export type SkinPoint = readonly [Length, Length, Length];

interface SkinRingFollow {
  /** The body this ring follows (its `mechanism` id), or several and how much each counts, for the ring or point by point. Absent, or 0 of all: the nearest. */
  readonly follow?: string | Readonly<Record<string, number | readonly number[]>>;
  /** The surface breaks here instead of curving: a hem, a brim, a rim. */
  readonly sharp?: boolean;
}
/** One ring of a skin patch: its points, or a circle (an ellipse with `across`). */
export type PartSkinRing =
  | ({ readonly points: readonly SkinPoint[] } & SkinRingFollow)
  | ({ readonly at: SkinPoint; readonly radius: Length; readonly across?: Length; readonly facing?: readonly [number, number, number]; readonly toward?: readonly [number, number, number] } & SkinRingFollow);

interface PartSkinSpan {
  readonly rings?: readonly [from: number, to: number];
  readonly points?: readonly [from: number, to: number];
}

export interface PartSkinPatch {
  /** Two or more, each with as many points: the surface runs from ring to ring. */
  readonly rings: readonly PartSkinRing[];
  /** Points round a ring given as a circle (8). */
  readonly around?: number;
  /** Each ring is a line from edge to edge instead of a loop, drawn from both sides. */
  readonly sheet?: boolean;
  /** Which ends get a flat lid; "joined": the last ring meets the first. Absent: each end no other patch carries on from. For a round end, close the last ring to a point (radius 0). */
  readonly ends?: "open" | "closed" | "first" | "last" | "joined";
  /** Faces left out, from one ring to another, one point round to another, or both: an opening, or somewhere another patch grows from. */
  readonly holes?: readonly PartSkinSpan[];
  readonly material?: string;
  /** Another material from one ring to another, from one point round to another, or both. A later one wins. */
  readonly materials?: readonly ({ readonly material: string } & PartSkinSpan)[];
}

/** A soft ball whose points follow `body`, most at the middle and not at all at its edge. */
export interface PartSkinRegion {
  readonly body: string;
  readonly at: SkinPoint;
  /** One radius, or one along each axis. */
  readonly radius: Length | SkinPoint;
  /** How much they follow at the middle, 0 to 1 (1). */
  readonly strength?: number;
}

export interface PartSkinSpec extends Omit<BodyOptions, "cut" | "support"> {
  readonly patches: readonly PartSkinPatch[];
  /** The bodies it may follow. Absent: all of them. */
  readonly follow?: readonly string[];
  readonly regions?: readonly PartSkinRegion[];
  /** Times each face is cut in four, 0 (flat faces) to 3 (2). */
  readonly smooth?: number;
  /** Drawn from inside too. */
  readonly bothSides?: boolean;
}

/** A character or other surface that bends, drawn in another program and kept in a file beside the model (`parts.skinFiles`). Millimetres, z up, facing +x. */
export interface SkinFileRead {
  readonly fileId: string;
  readonly digest: string;
  /** Who made it and what they allow. */
  readonly source: { readonly title: string; readonly author: string; readonly license: string; readonly url?: string };
  /** What its points follow: each one's name, the one it hangs from and where it turns. */
  readonly bones: readonly { readonly name: string; readonly parent: string | null; readonly at: readonly [x: number, y: number, z: number] }[];
  /** `picture`: its colors are in a picture, which comes with it. `normal` and `shine`: so are its fine bumps, and what shines. */
  readonly materials: readonly { readonly name: string; readonly color: string; readonly roughness: number; readonly metalness: number; readonly picture: boolean; readonly normal: boolean; readonly shine: boolean }[];
  /** Its own movements, for `PartBuilder.skinFigure`: how long one time round takes, and the ground it covers (0 when it stays), millimetres. */
  readonly moves: readonly { readonly name: string; readonly seconds: number; readonly travel: number }[];
  readonly bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  readonly vertices: number;
  readonly triangles: number;
}

/** How a part wears a surface from a file (`PartBuilder.skinFile`). */
export interface PartSkinFileSpec extends Omit<BodyOptions, "cut" | "material" | "support"> {
  /** The body each bone goes with, by the bone's name. One left out goes with the nearest it hangs from that is named, so fingers can go with a hand. */
  readonly bodies: Readonly<Record<string, string>>;
  /** Another material for one of the file's, by its name there. The others come as the file has them, as materials of the part's own. */
  readonly materials?: Readonly<Record<string, string>>;
  /** Drawn from inside too. */
  readonly bothSides?: boolean;
}

/** How a part becomes a whole figure from a file (`PartBuilder.skinFigure`). */
export interface PartSkinFigureSpec extends Omit<PartSkinFileSpec, "bodies">, Omit<PartAvatarSpec, "motions" | "look" | "turn"> {
  /** Which of the file's movements it does when: `{ still: "Idle", walk: "Walk" }`. The names are in `file.moves`. */
  readonly motions?: Readonly<Partial<Record<AvatarMotionKind, string>>>;
  /** The ground one time round `walk` covers, where the file doesn't say well. */
  readonly stride?: Length;
  /** The bone of its head, which then follows where its wearer looks. */
  readonly head?: string;
  /** Bones to make bodies of though no movement turns them, for joints or things of your own. */
  readonly bones?: readonly string[];
}

export type PathSegment = { readonly straight: Length } | { readonly bend: { readonly radius: Length; readonly angle: number; readonly turn: "left" | "right" } };

export interface SweepPath {
  /** The view the path is drawn in, and how far along its axis (plan: height; front: x; side: y). */
  readonly on: View;
  readonly at?: Length;
  /** Where it starts, in the view's coordinates. */
  readonly start: readonly [Length, Length];
  /** Which way it starts, as drawn in the view. */
  readonly heading: "right" | "left" | "up" | "down";
  readonly segments: readonly PathSegment[];
}

const NORMALS: Readonly<Record<Face, readonly [number, number, number]>> = {
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [1, 0, 0],
  back: [-1, 0, 0],
  left: [0, 1, 0],
  right: [0, -1, 0],
};

/** The connector frame's width direction: across the face, square to the normal. */
const WIDTH_AXIS: Readonly<Record<Face, readonly [number, number, number]>> = {
  top: [0, 1, 0],
  bottom: [0, 1, 0],
  front: [0, 1, 0],
  back: [0, 1, 0],
  left: [1, 0, 0],
  right: [1, 0, 0],
};

type ConnectorAxis = readonly [number, number, number];

function unitAxis(vector: ConnectorAxis, field: string): ConnectorAxis {
  if (!Array.isArray(vector) || vector.length !== 3 || !vector.every(Number.isFinite)) {
    throw new PartBuildError(`${field} needs three finite XYZ components.`);
  }
  const [x, y, z] = vector;
  const length = Math.hypot(x, y, z);
  if (!(length > 0 && Number.isFinite(length))) throw new PartBuildError(`${field} needs a nonzero direction.`);
  return [x / length + 0, y / length + 0, z / length + 0];
}

/** Match the usual face conventions and keep oblique openings level unless
 * a width direction explicitly sets the roll. */
function portFrame(facing: ConnectorAtSpec["facing"], c: Omit<ConnectorOnFace, "offset">) {
  if (typeof facing === "string" && !FACES.includes(facing)) {
    throw new PartBuildError(`Connector ${c.id} needs a face (${FACES.join(", ")}) or an outward XYZ vector.`);
  }
  const direction = typeof facing === "string" ? NORMALS[facing] : unitAxis(facing, `Connector ${c.id} facing`);
  const [x, y, z] = direction;
  if (c.widthAxis !== undefined) {
    if (c.shape !== "rect") throw new PartBuildError(`Connector ${c.id} needs a rectangular opening to set widthAxis.`);
    const width = unitAxis(c.widthAxis, `Connector ${c.id} widthAxis`);
    if (Math.abs(x * width[0] + y * width[1] + z * width[2]) > 1e-6) {
      throw new PartBuildError(`Connector ${c.id} widthAxis must be perpendicular to its facing.`);
    }
    return { direction, width };
  }
  const width = typeof facing === "string" ? WIDTH_AXIS[facing]
    : x === 0 && y === 0 ? WIDTH_AXIS.top
    : unitAxis([-y, x, 0], `Connector ${c.id} widthAxis`);
  return { direction, width };
}

interface SketchDraft {
  readonly id: string;
  readonly name: string;
  readonly plane: string;
  readonly points: Point[];
  readonly entities: Entity[];
  readonly constraints: Constraint[];
}

const slug = (s: string) => {
  const out = s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  return /^[a-z]/.test(out) ? out : `p_${out}`.slice(0, 40);
};

const ASSET_CARE_OPTIONS = new Set<string>(ASSET_CARE_KEYS);
const PART_BODY_OPTIONS = knownOptionKeys<BodyOptions>({
  cut: true,
  show: true,
  material: true,
  id: true,
  support: true,
});

const SKIN_OPTIONS = knownOptionKeys<PartSkinSpec>({ patches: true, follow: true, regions: true, smooth: true, bothSides: true, show: true, material: true, id: true });
const SKIN_FIGURE_OPTIONS = knownOptionKeys<PartSkinFigureSpec>({ motions: true, stride: true, head: true, bones: true, materials: true, bothSides: true, show: true, id: true, eyeHeight: true, hands: true, holds: true, layers: true });
const SKIN_FILE_OPTIONS = knownOptionKeys<PartSkinFileSpec>({ bodies: true, materials: true, bothSides: true, show: true, id: true });
const SKIN_PATCH_OPTIONS = knownOptionKeys<PartSkinPatch>({ rings: true, around: true, sheet: true, ends: true, holes: true, material: true, materials: true });
const SKIN_RING_OPTIONS = knownOptionKeys<{ [K in "points" | "at" | "radius" | "across" | "facing" | "toward" | keyof SkinRingFollow]: unknown }>({ points: true, at: true, radius: true, across: true, facing: true, toward: true, follow: true, sharp: true });
const SKIN_REGION_OPTIONS = knownOptionKeys<PartSkinRegion>({ body: true, at: true, radius: true, strength: true });
const SKIN_RING_PLACE_OPTIONS = knownOptionKeys<SkinRingPlace>({ at: true, facing: true, toward: true, follow: true, sharp: true });
const SKIN_MIRROR_OPTIONS = knownOptionKeys<SkinMirror>({ across: true, at: true, bodies: true });

type SkinRingPlace = SkinRingFollow & { readonly at: SkinPoint; readonly facing?: readonly [number, number, number]; readonly toward?: readonly [number, number, number] };
interface SkinMirror {
  readonly across: "x" | "y" | "z";
  /** Where the mirror stands along that axis (0). */
  readonly at?: Length;
  /** The body each one becomes on the other side: { arm_left: "arm_right" }. One not named stays itself. */
  readonly bodies?: Readonly<Record<string, string>>;
}

/** To a hundredth of a millimetre, so a drawn surface stays small to store. */
const hundredth = (v: number): number => Math.round(v * 100) / 100 + 0;

const isPoint = (r: Length | SkinPoint): r is SkinPoint => Array.isArray(r);

/** Which body each bone goes with: the one named for it, or for the nearest named bone it hangs from, or else that hangs from it. */
function bodiesOfBones(bones: SkinFileInfo["bones"], named: Readonly<Record<string, string>>): string[] {
  const known = new Set(bones.map((b) => b.name));
  const wrong = Object.keys(named).filter((name) => !known.has(name));
  if (wrong.length > 0) throw new PartBuildError(`PartBuilder.skinFile: the file has no bone ${wrong.map((n) => `"${n}"`).join(", ")}. Its bones are ${[...known].join(", ")}.`);
  const out = bones.map((b) => (Object.hasOwn(named, b.name) ? named[b.name] : undefined));
  // Each bone is listed after the one it hangs from.
  bones.forEach((b, i) => { out[i] ??= out[b.parent]; });
  for (let i = bones.length - 1; i > 0; i--) {
    const above = bones[i]?.parent ?? -1;
    if (above >= 0) out[above] ??= out[i];
  }
  bones.forEach((b, i) => { out[i] ??= out[b.parent]; });
  return out.map((body, i) => {
    if (body === undefined) throw new PartBuildError(`PartBuilder.skinFile: say which body the bone "${bones[i]?.name}" goes with. Nothing it hangs from or holds is named.`);
    return body;
  });
}

type FileLayer = "picture" | "normal" | "shine";

/**
 * A painting of one of the file's pictures. A part may hold only so many
 * painted pixels, so where its pictures come to more, the largest are drawn
 * at half their size, the colors last.
 */
function filePaintings(info: SkinFileInfo, had: Iterable<Pick<PartMaterial, "textures">>, replaced: (name: string) => boolean): (layer: FileLayer, place: number | undefined, look: string) => Painting | null {
  const keyOf = (layer: FileLayer, place: number, look: string) => `${layer}|${place}|${layer === "picture" ? look : ""}`;
  const used = new Map<string, { readonly layer: FileLayer; width: number; height: number }>();
  for (const m of info.materials) for (const layer of ["picture", "normal", "shine"] as const) {
    const place = m[layer];
    const picture = place === undefined ? undefined : info.pictures[place];
    if (place === undefined || !picture || replaced(m.name)) continue;
    const fits = Math.min(1, PAINT_LIMITS.maxSide / Math.max(picture.width, picture.height, 1));
    const side = (n: number) => Math.max(PAINT_LIMITS.minSide, Math.round(n * fits));
    used.set(keyOf(layer, place, `${m.color}|${m.cutout !== undefined}`), { layer, width: side(picture.width), height: side(picture.height) });
  }
  let room: number = PART_MATERIAL_LIMITS.pixels;
  for (const { textures } of had) for (const layer of PAINT_LAYERS) room -= (textures?.paint?.[layer]?.width ?? 0) * (textures?.paint?.[layer]?.height ?? 0);
  const pixels = () => [...used.values()].reduce((sum, { width, height }) => sum + width * height, 0);
  // The largest is halved until they fit: of equal ones what shines first, then bumps, then colors, the last material's before the first's.
  const order = (["shine", "normal", "picture"] as const).flatMap((layer) => [...used.values()].reverse().filter((u) => u.layer === layer));
  while (pixels() > room) {
    const next = order.reduce<(typeof order)[number] | undefined>((most, one) => (one.width * one.height > (most ? most.width * most.height : PAINT_LIMITS.minSide ** 2) ? one : most), undefined);
    if (!next) break;
    next.width = Math.max(PAINT_LIMITS.minSide, Math.round(next.width / 2));
    next.height = Math.max(PAINT_LIMITS.minSide, Math.round(next.height / 2));
  }
  return (layer, place, look) => {
    const picture = place === undefined ? null : skinPicture(info, place);
    const size = place === undefined ? undefined : used.get(keyOf(layer, place, look));
    if (!picture || !size) return null;
    const { width, height } = size;
    return { width, height, marks: [{ kind: "picture", picture, x: 0, y: 0, width, height }] };
  };
}

/** An outline stood in a part at `at`, square to `facing`, as a ring of a skin. */
function skinRing(outline: readonly (readonly [Length, Length])[], place: SkinRingPlace): PartSkinRing {
  assertKnownOptions(place, SKIN_RING_PLACE_OPTIONS, "parts.skinRing");
  const { at, facing = [0, 0, 1], toward, follow, sharp } = place;
  const direction = (v: readonly [number, number, number], what: string): [number, number, number] => {
    const l = Math.hypot(...v);
    if (!(l > 1e-9)) throw new PartBuildError(`parts.skinRing: ${what} needs a direction, such as [0, 0, 1].`);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const n = direction(facing, "facing");
  const given = toward ?? (Math.abs(n[0]) > 0.9 ? ([0, 1, 0] as const) : ([1, 0, 0] as const));
  const k = given[0] * n[0] + given[1] * n[1] + given[2] * n[2];
  const u = direction([given[0] - n[0] * k, given[1] - n[1] * k, given[2] - n[2] * k], "toward, which can't be the way it faces,");
  const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]] as const;
  const o = [fixed(at[0], "Ring at[0]"), fixed(at[1], "Ring at[1]"), fixed(at[2], "Ring at[2]")] as const;
  const points = outline.map(([a, b], i): SkinPoint => {
    const [x, y] = [fixed(a, `Outline point ${i + 1}`), fixed(b, `Outline point ${i + 1}`)];
    return [hundredth(o[0] + u[0] * x + v[0] * y), hundredth(o[1] + u[1] * x + v[1] * y), hundredth(o[2] + u[2] * x + v[2] * y)];
  });
  return { points, ...(follow !== undefined ? { follow } : {}), ...(sharp !== undefined ? { sharp } : {}) };
}

/** The same points round a loop from the same first one, the other way. */
const otherWay = <T>([first, ...rest]: readonly T[]): T[] => (first === undefined ? [] : [first, ...rest.reverse()]);

/** The same patch, ring or region on the other side of a plane, following the bodies there. */
function mirrorSkin<T extends PartSkinPatch | PartSkinRing | PartSkinRegion>(drawn: T, mirror: SkinMirror): T;
function mirrorSkin(drawn: PartSkinPatch | PartSkinRing | PartSkinRegion, mirror: SkinMirror): PartSkinPatch | PartSkinRing | PartSkinRegion {
  assertKnownOptions(mirror, SKIN_MIRROR_OPTIONS, "parts.mirrorSkin");
  const axis = "xyz".indexOf(mirror.across);
  const twice = scaled(mm(mirror.at ?? 0, "Mirror at"), 2);
  const body = (id: string) => mirror.bodies?.[id] ?? id;
  const across = (c: Length, i: number) => (i === axis ? sum(twice, neg(mm(c, "Point"))) : c);
  const over = ([x, y, z]: SkinPoint): SkinPoint => [across(x, 0), across(y, 1), across(z, 2)];
  const turned = ([x, y, z]: readonly [number, number, number]): [number, number, number] => [axis === 0 ? -x : x, axis === 1 ? -y : y, axis === 2 ? -z : z];
  if ("body" in drawn) return { ...drawn, body: body(drawn.body), at: over(drawn.at) };
  if (!("rings" in drawn)) {
    const { follow } = drawn;
    const follows = follow === undefined ? {} : { follow: typeof follow === "string" ? body(follow) : Object.fromEntries(Object.entries(follow).map(([id, w]) => [body(id), typeof w === "number" ? w : otherWay(w)])) };
    // A mirrored loop runs the other way, as a circle's points do, so its rings still join point to point.
    if ("points" in drawn) return { ...drawn, ...follows, points: otherWay(drawn.points).map(over) };
    return { ...drawn, ...follows, at: over(drawn.at), ...(drawn.facing ? { facing: turned(drawn.facing) } : {}), ...(drawn.toward ? { toward: turned(drawn.toward) } : {}) };
  }
  const [first] = drawn.rings;
  const rings = drawn.rings.map((ring) => {
    const other: PartSkinRing = mirrorSkin(ring, mirror);
    // A sheet's lines keep their order: they have no way round.
    return drawn.sheet && "points" in other ? { ...other, points: otherWay(other.points), ...(typeof other.follow === "object" ? { follow: Object.fromEntries(Object.entries(other.follow).map(([id, w]) => [id, typeof w === "number" ? w : otherWay(w)])) } : {}) } : other;
  });
  if (drawn.sheet) return { ...drawn, rings };
  const around = first && "points" in first ? first.points.length : (drawn.around ?? DEFAULT_SKIN_AROUND);
  const turnedSpan = <S extends PartSkinSpan>(s: S): S => (s.points ? { ...s, points: [around - s.points[1], around - s.points[0]] as const } : s);
  return { ...drawn, rings, ...(drawn.materials ? { materials: drawn.materials.map(turnedSpan) } : {}), ...(drawn.holes ? { holes: drawn.holes.map(turnedSpan) } : {}) };
}

type ParameterOptions = {
  readonly label: string;
  readonly unit?: ParamDef["unit"];
  readonly min?: number;
  readonly max?: number;
  readonly choices?: readonly string[];
  readonly required?: boolean;
  readonly maxLength?: number;
};

type TypeParameter = ParameterOptions & (
  | { readonly kind?: ParamDef["kind"]; readonly value: Measure | ParamValue; readonly formula?: never }
  | { readonly kind: "number" | "length" | "angle"; readonly formula: string; readonly value?: never }
);

type InstanceParameter = ParameterOptions & {
  readonly kind: ParamDef["kind"];
  readonly default?: Measure | ParamValue;
  readonly showDefaultAsBlank?: boolean;
  readonly formula?: string;
};

const PARAMETER_OPTIONS = {
  label: true, unit: true, min: true, max: true, choices: true, required: true, maxLength: true, kind: true, formula: true,
} as const;
const PART_PARAM_OPTIONS = knownOptionKeys<TypeParameter>({ ...PARAMETER_OPTIONS, value: true });
const PART_INSTANCE_PARAM_OPTIONS = knownOptionKeys<InstanceParameter>({ ...PARAMETER_OPTIONS, default: true, showDefaultAsBlank: true });
const TERMINAL_PARAM_OPTIONS = knownOptionKeys<{ readonly airflow?: number }>({ airflow: true });

/**
 * A part's air pressure drop (`PartBuilder.airPressureDrop`): the
 * manufacturer's published value or the engineer's own entry. Give `inWc`
 * (inches of water) with the airflow it is rated at (`atCfm`; leave it out
 * when the drop is already at the part's design airflow), or a
 * `lossCoefficient` C on the velocity pressure at the part's duct connector.
 */
export interface AirPressureDrop {
  /** Pressure drop in inches of water (in. w.g.), 0 or more. */
  readonly inWc?: number;
  /** The airflow `inWc` is rated at, CFM. The duct pressure report scales the drop by the square of the flow ratio. */
  readonly atCfm?: number;
  /** Loss coefficient C, used when no `inWc` is given: loss = C x velocity pressure at the part's fan-side duct connector. */
  readonly lossCoefficient?: number;
}
const AIR_PRESSURE_DROP_OPTIONS = knownOptionKeys<AirPressureDrop>({ inWc: true, atCfm: true, lossCoefficient: true });
/** The type parameters the duct pressure report reads a part's drop from (bim-pack-mechanical routing/part-pressure.ts). */
const AIR_PRESSURE_DROP_PARAMS = { drop: "pressure_drop", ratedAirflow: "pressure_drop_airflow", lossCoefficient: "loss_coefficient" } as const;
/** No real product sits above these; a value beyond them is a typing slip (10 in. w.g. is 2.5 kPa). */
const AIR_PRESSURE_DROP_MAX_IN_WC = 10;
const AIR_LOSS_COEFFICIENT_MAX = 1000;

/**
 * A unit's manufacturer ratings for the energy model (`PartBuilder.hvacRatings`).
 * `heating` is required: the export never guesses a packaged terminal unit's or
 * an air handler's heat. Capacities are AHRI net ratings.
 */
export interface HvacRatings {
  readonly heating: HvacHeatingType;
  /** Rated (AHRI, net) cooling capacity, Btu/h. */
  readonly coolingBtuh?: number;
  /** Rated heating output, Btu/h (a heat pump at 47 °F, a furnace's output, an electric coil's output). */
  readonly heatingBtuh?: number;
  /** A heat pump's supplemental electric heat, kW. 0 says it has none. */
  readonly supplementalHeatKw?: number;
  /** Rated supply airflow, cfm. */
  readonly airflowCfm?: number;
  /** Total supply airflow on a staged heating call, cfm. Omit to use rated supply. */
  readonly heatingAirflowCfm?: number;
  /** Outdoor airflow, cfm, when the unit brings in outdoor air. */
  readonly outdoorAirCfm?: number;
  /** Outdoor airflow while heating, cfm, when it is set and balanced apart from `outdoorAirCfm`. 0 says none. Omit to use outdoorAirCfm while heating. */
  readonly heatingOutdoorAirCfm?: number;
  /** Fixed intake for fan-only and first-stage cooling or reheat on multistage units. Omit to use outdoorAirCfm. Zero closes the minimum damper. */
  readonly lowFanOutdoorAirCfm?: number;
  readonly seer2?: number;
  readonly eer2?: number;
  readonly hspf2?: number;
  /** EER (AHRI 310/380, packaged terminal units). */
  readonly eer?: number;
  /** Heating COP at 47 °F (AHRI 310/380). */
  readonly cop47?: number;
  /** AFUE or thermal efficiency, percent. */
  readonly afue?: number;
  /** Whether the unit has an air-side economizer. The energy export gives free cooling only to a unit that says so. A unit built with `parts.unitAirPath` says it there. */
  readonly economizer?: boolean;
  /** The economizer returns to minimum outdoor air above this outdoor dry bulb, °F. A limit on the outdoor air damper section wins. */
  readonly economizerHighLimitF?: number;
  /** The economizer returns to minimum outdoor air above this outdoor enthalpy, Btu/lb. */
  readonly economizerHighLimitBtuLb?: number;
}
const HVAC_RATING_KEYS: Readonly<Record<Exclude<keyof HvacRatings, "heating" | "economizer">, string>> = {
  coolingBtuh: HVAC_RATING_PARAMS.coolingCapacityBtuh,
  heatingBtuh: HVAC_RATING_PARAMS.heatingCapacityBtuh,
  supplementalHeatKw: HVAC_RATING_PARAMS.supplementalHeatKw,
  airflowCfm: HVAC_RATING_PARAMS.airflowCfm,
  heatingAirflowCfm: HVAC_RATING_PARAMS.heatingAirflowCfm,
  outdoorAirCfm: HVAC_RATING_PARAMS.outdoorAirCfm,
  heatingOutdoorAirCfm: HVAC_RATING_PARAMS.heatingOutdoorAirCfm,
  lowFanOutdoorAirCfm: HVAC_RATING_PARAMS.lowFanOutdoorAirCfm,
  seer2: HVAC_RATING_PARAMS.seer2,
  eer2: HVAC_RATING_PARAMS.eer2,
  hspf2: HVAC_RATING_PARAMS.hspf2,
  eer: HVAC_RATING_PARAMS.eer,
  cop47: HVAC_RATING_PARAMS.cop47,
  afue: HVAC_RATING_PARAMS.afue,
  economizerHighLimitF: HVAC_RATING_PARAMS.economizerHighLimitF,
  economizerHighLimitBtuLb: HVAC_RATING_PARAMS.economizerHighLimitBtuLb,
};
const HVAC_RATING_OPTIONS = knownOptionKeys<HvacRatings>({ heating: true, economizer: true, ...Object.fromEntries(Object.keys(HVAC_RATING_KEYS).map((k) => [k, true])) } as Record<keyof HvacRatings, true>);

/**
 * What an energy-code check reads from a unit beyond its ratings
 * (`PartBuilder.energyCodeData`). Give only what the submittal states: a value
 * left out is reported as not stated, never assumed.
 */
export interface EnergyCodeData {
  readonly equipmentClass?: HvacEquipmentClass;
  readonly ieer?: number;
  readonly cop17?: number;
  readonly zoning?: (typeof SYSTEM_ZONINGS)[number];
  readonly economizer?: (typeof ECONOMIZER_TYPES)[number];
  readonly economizerHighLimit?: HighLimitType;
  /** High-limit settings, °F and Btu/lb. */
  readonly economizerHighLimitF?: number;
  readonly economizerHighLimitBtuLb?: number;
  readonly economizerRelief?: (typeof ECONOMIZER_RELIEFS)[number];
  readonly economizerFaultDetection?: boolean;
  readonly modulatingOutdoorDamper?: boolean;
  readonly demandControlVentilation?: boolean;
  /** Enthalpy recovery ratio at design, percent. 0 says the unit has no energy recovery. */
  readonly energyRecoveryRatioPct?: number;
  readonly exhaustAirCfm?: number;
  readonly outdoorDamperMotorized?: boolean;
  /** Damper leakage at 1 in. w.g., cfm per ft² of damper. */
  readonly outdoorDamperLeakage?: number;
  readonly exhaustDamperMotorized?: boolean;
  readonly exhaustDamperLeakage?: number;
  /** The damper's smaller dimension, inches. */
  readonly exhaustDamperMinIn?: number;
  /** Totals for every fan in the system: supply, return, relief, exhaust, terminal. */
  readonly fanMotorHp?: number;
  readonly fanBhp?: number;
  /** The code's pressure adjustment A, brake horsepower, with credits and deductions. */
  readonly fanPressureAdjustmentHp?: number;
  readonly fanVolumeControl?: (typeof FAN_VOLUME_CONTROLS)[number];
  readonly fanLowSpeedPct?: number;
  readonly fanLowPowerPct?: number;
  readonly automaticStart?: boolean;
  readonly setbackControl?: boolean;
  readonly supplementalHeatLockout?: boolean;
  /**
   * Exceptions claimed for the unit, as the code lists them
   * (`mechanical.energyCode(ctx).code.exceptions`), such as
   * `economizer:heat_recovery`. The check reports one the code doesn't have.
   */
  readonly exceptions?: readonly string[];
}
const ENERGY_CODE_DATA_OPTIONS = knownOptionKeys<EnergyCodeData>(Object.fromEntries(Object.keys(ENERGY_CODE_PARAMS).map((k) => [k, true])) as Record<keyof EnergyCodeData, true>);

/**
 * How a unit sets its outdoor airflow, from its submittal or controls
 * (`PartBuilder.ventilationControl`). The energy model reads it when a run
 * asks for `ventilation`. Airflows in cfm.
 */
export interface VentilationControlData {
  readonly control: VentilationControl;
  /** A linear reset: indoor minus outdoor CO2 where the airflow starts to open, and where it is fully open, ppm. */
  readonly lowDifferencePpm?: number;
  readonly highDifferencePpm?: number;
  /** Two steps instead: the room or return CO2 that opens the airflow, and the one that releases it, ppm. */
  readonly setpointPpm?: number;
  readonly releasePpm?: number;
  readonly contaminantSetpointPpm?: number;
  /** Least and most outdoor airflow. Without `maximumCfm`, the unit's stated outdoor airflow is the most. */
  readonly minimumCfm?: number;
  readonly maximumCfm?: number;
  /** A different least airflow at low fan speed, or while heating, when the unit's controls have one. */
  readonly lowFanMinimumCfm?: number;
  readonly heatingMinimumCfm?: number;
}
const VENTILATION_CONTROL_OPTIONS = knownOptionKeys<VentilationControlData>({
  control: true, lowDifferencePpm: true, highDifferencePpm: true, setpointPpm: true, releasePpm: true, contaminantSetpointPpm: true,
  minimumCfm: true, maximumCfm: true, lowFanMinimumCfm: true, heatingMinimumCfm: true,
});

/** `EnergyCodeData` and `HvacRatings` keys as the stored parameter values, each checked. */
export function energyCodeValues(data: EnergyCodeData & Omit<Partial<HvacRatings>, keyof EnergyCodeData>, where: string): Record<string, ParamValue> {
  const names: Readonly<Record<string, string>> = { ...HVAC_RATING_KEYS, heating: HVAC_RATING_PARAMS.heatingType, ...ENERGY_CODE_PARAMS };
  const out: Record<string, ParamValue> = {};
  const given: readonly (readonly [string, unknown])[] = Object.entries(data);
  for (const [key, v] of given) {
    if (v === undefined) continue;
    const name = Object.hasOwn(names, key) ? names[key] : undefined;
    const def = ENERGY_CODE_INPUT_DEFS.find((d) => d.name === name);
    if (!name || !def) throw new PartBuildError(`${where}: ${key} isn't a value it takes. Use ${Object.keys(names).join(", ")}.`);
    if (key === "exceptions") {
      const list: readonly unknown[] | undefined = Array.isArray(v) ? v : undefined;
      const bad = list ? list.find((id) => typeof id !== "string" || !ENERGY_CODE_EXCEPTION_ID.test(id)) : v;
      if (!list || bad !== undefined) throw new PartBuildError(`${where}: exceptions is a list of ids written group:name, as the code lists them (mechanical.energyCode), such as "economizer:heat_recovery" (got ${describeInvalidValue(bad)}).`);
      out[name] = list.join(" ");
      continue;
    }
    const issue = energyCodeValueIssue(def, v);
    if (issue) throw new PartBuildError(`${where}: ${key} (${issue}; got ${describeInvalidValue(v)}).`);
    out[name] = v as ParamValue;
  }
  return out;
}
/** What `PartBuilder.coolingTableReport` gives: each table's cells by where they come from, and the same in words. */
export interface CoolingTableReport {
  readonly tables: readonly CoolingTableCoverage[];
  readonly notes: readonly string[];
}
const COOLING_TABLE_OPTIONS = knownOptionKeys<CoolingCapacityTableSpec>({ basis: true, source: true, stages: true });
const COOLING_STAGE_OPTIONS = knownOptionKeys<CoolingCapacityStageSpec>({ airflowCfm: true, rows: true, indoorFanW: true, extrapolateMissing: true, subcooling: true, hotGasReheat: true });
const COOLING_MODE_OPTIONS = knownOptionKeys<CoolingModeTableSpec>({ rows: true, indoorFanW: true, extrapolateMissing: true, dryBulbCorrection: true });
const DRY_BULB_CORRECTION_OPTIONS = knownOptionKeys<NonNullable<CoolingModeTableSpec["dryBulbCorrection"]>>({ tableDryBulbF: true, bypassFactors: true });
/** The built-in air terminals' instance parameter names and airflow ceiling (bim-pack-mechanical library/mechanical.ts). */
const TERMINAL_AIRFLOW = "airflow";
const TERMINAL_ROOM = "room";
const TERMINAL_MAX_CFM = 20000;

function parameterOptions(name: string, kind: ParamDef["kind"], spec: ParameterOptions): ParamDef {
  if (spec.min !== undefined && spec.max !== undefined && spec.min > spec.max) throw new PartBuildError(`${spec.label} has a minimum greater than its maximum.`);
  if (kind === "choice" && !spec.choices?.length) throw new PartBuildError(`${spec.label} is a choice: give its choices.`);
  return {
    name, label: spec.label, kind,
    ...(kind === "length" ? { unit: "mm" } : spec.unit ? { unit: spec.unit } : {}),
    ...(spec.choices ? { choices: [...spec.choices] } : {}),
    ...(spec.min !== undefined ? { min: spec.min } : {}),
    ...(spec.max !== undefined ? { max: spec.max } : {}),
    ...(spec.required !== undefined ? { required: spec.required } : {}),
    ...(spec.maxLength !== undefined ? { maxLength: spec.maxLength } : {}),
  };
}

function parameterValue(value: Measure | ParamValue, p: ParamDef): ParamValue {
  if (!isMeasure(value)) return value;
  if (p.kind !== "length") throw new PartBuildError(`${p.label} needs a length parameter for a measured value.`);
  return fixed(value, p.label);
}

const PART_EXTRUDE_OPTIONS = knownOptionKeys<{
  readonly on?: View;
  readonly at?: Length;
  readonly from?: Length;
  readonly to: Length;
} & BodyOptions>({
  on: true,
  at: true,
  from: true,
  to: true,
  cut: true,
  show: true,
  material: true,
  id: true,
  support: true,
});

const PART_CUT_OPTIONS = knownOptionKeys<{
  readonly on?: View;
  readonly at?: Length;
  readonly from?: Length;
  readonly to: Length;
} & Omit<BodyOptions, "cut" | "support">>({
  on: true,
  at: true,
  from: true,
  to: true,
  show: true,
  material: true,
  id: true,
});

const PART_REVOLVE_OPTIONS = knownOptionKeys<{
  readonly on?: View;
  readonly at?: Length;
  readonly axis: readonly [readonly [Length, Length], readonly [Length, Length]];
  readonly angle?: number;
  readonly startAngle?: number;
} & BodyOptions>({
  on: true,
  at: true,
  axis: true,
  angle: true,
  startAngle: true,
  cut: true,
  show: true,
  material: true,
  id: true,
  support: true,
});

const PART_LOFT_SECTION_OPTIONS = knownOptionKeys<{
  readonly profile: Profile;
  readonly on?: View;
  readonly at: Length;
}>({
  profile: true,
  on: true,
  at: true,
});

const PART_BOX_SIZE_OPTIONS = knownOptionKeys<{
  readonly length: Length;
  readonly width: Length;
  readonly height: Length;
}>({
  length: true,
  width: true,
  height: true,
});

const PART_BOX_AT_OPTIONS = knownOptionKeys<{
  readonly x?: Length;
  readonly y?: Length;
  readonly base?: Length;
} & BodyOptions>({
  x: true,
  y: true,
  base: true,
  cut: true,
  show: true,
  material: true,
  id: true,
  support: true,
});

const PART_CYLINDER_SPEC_OPTIONS = knownOptionKeys<{
  readonly diameter: Length;
  readonly length?: Length;
  readonly height?: Length;
  readonly axis?: "x" | "y" | "z";
}>({
  diameter: true,
  length: true,
  height: true,
  axis: true,
});

const PART_CYLINDER_AT_OPTIONS = knownOptionKeys<{
  readonly x?: Length;
  readonly y?: Length;
  readonly z?: Length;
  readonly base?: Length;
} & BodyOptions>({
  x: true,
  y: true,
  z: true,
  base: true,
  cut: true,
  show: true,
  material: true,
  id: true,
  support: true,
});

const PART_TRANSITION_OPTIONS = knownOptionKeys<{
  readonly length: Length;
  readonly fromWidth: Length;
  readonly toWidth: Length;
  readonly height?: Length;
  readonly fromHeight?: Length;
  readonly toHeight?: Length;
  readonly offset?: readonly [Length, Length];
} & BodyOptions>({
  length: true,
  fromWidth: true,
  toWidth: true,
  height: true,
  fromHeight: true,
  toHeight: true,
  offset: true,
  cut: true,
  show: true,
  material: true,
  id: true,
  support: true,
});

const PART_IMPORT_BODY_AT_OPTIONS = knownOptionKeys<{
  readonly x?: Length;
  readonly y?: Length;
  readonly z?: Length;
  readonly turn?: number;
}>({
  x: true,
  y: true,
  z: true,
  turn: true,
});

const PART_SYMBOL_DRAW_OPTIONS = knownOptionKeys<{
  readonly shapes?: readonly Profile[];
  readonly lines?: readonly (readonly [readonly [Length, Length], readonly [Length, Length]])[];
  readonly texts?: readonly { readonly at: readonly [Length, Length]; readonly text: string; readonly heightMm?: number; readonly anchor?: "start" | "middle" | "end" }[];
  readonly units?: "model" | "paper";
  readonly minPaperMm?: number;
  readonly pen?: "thin" | "medium" | "wide" | "heavy";
  readonly filled?: boolean;
  readonly mask?: boolean;
}>({
  shapes: true,
  lines: true,
  texts: true,
  units: true,
  minPaperMm: true,
  pen: true,
  filled: true,
  mask: true,
});

type ClearanceSpec = Omit<Readonly<ClearanceZone>, "depth" | "width" | "height" | "offset"> & {
  readonly depth: Length;
  readonly width?: Length;
  readonly height?: Length;
  readonly offset?: Length;
};

const PART_CLEARANCE_OPTIONS = knownOptionKeys<ClearanceSpec>({
  id: true, name: true, purpose: true, face: true, depth: true, width: true, height: true, offset: true,
  fromFloor: true, depthFromFace: true, basis: true, excludes: true, toStructure: true, endsAtSuspendedCeiling: true, cite: true,
});

const CONNECTOR_OPTIONS = {
  id: true,
  label: true,
  domain: true,
  systemKind: true,
  shape: true,
  width: true,
  height: true,
  diameter: true,
  flow: true,
  flowDirection: true,
  role: true,
  openAsDesigned: true,
  endType: true,
  widthAxis: true,
  intake: true,
  values: true,
  voltage: true,
  poles: true,
  loadClass: true,
  continuous: true,
  motorHp: true,
} as const;

const PART_CONNECTOR_ON_FACE_OPTIONS = knownOptionKeys<ConnectorOnFace>({ ...CONNECTOR_OPTIONS, offset: true });
const PART_CONNECTOR_AT_OPTIONS = knownOptionKeys<ConnectorAtSpec>({ ...CONNECTOR_OPTIONS, at: true, facing: true });

const ASSEMBLY_OPTIONS = knownOptionKeys<NonNullable<PartStart["assembly"]>>({
  sections: true, sectionLinks: true, schematic: true, curves: true, scheduleKey: true,
});

/** Connector value listing every voltage a dual-rated electrical connector is rated at (read by the electrical add-on). */
const RATED_VOLTAGES_KEY = "electrical.rated_voltages";

/** A connector's `voltage`: one number as given; a list stores its highest as `voltage` and every rating as text ("208/230"). */
function connectorVoltage(voltage: Dim | readonly number[] | undefined, label: string): Pick<PartConnector, "voltage" | "values"> {
  if (voltage === undefined) return {};
  if (typeof voltage === "number" || (typeof voltage === "object" && voltage !== null && ("param" in voltage || "formula" in voltage))) return { voltage };
  if (!Array.isArray(voltage) || voltage.length === 0) throw new Error(`${label}: voltage is a number of volts, or a list of them for a dual-rated device ([208, 230])`);
  for (const v of voltage) {
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) throw new Error(`${label}: voltage ${String(v)} isn't a number of volts above 0`);
  }
  const ratings = [...new Set(voltage)].sort((a, b) => a - b);
  const highest = ratings[ratings.length - 1] as number;
  if (ratings.length === 1) return { voltage: highest };
  return { voltage: highest, values: { [RATED_VOLTAGES_KEY]: ratings.join("/") } };
}

/**
 * The most a part built here can hold. Sketches, profiles, features, planes
 * and outline edges are the kernel's part-model schema limits
 * (`partModelSchema2`, `profileLoopSchema`); polygon corners is the
 * builder's own limit for `parts.polygon`.
 */
export const PART_LIMITS = {
  sketches: 200,
  profiles: 200,
  features: 400,
  planes: 100,
  polygonCorners: 120,
  loopEdges: 400,
} as const;

export type PartLimit = keyof typeof PART_LIMITS;

const PART_LIMIT_WORDS: Readonly<Record<PartLimit, string>> = {
  sketches: "sketches",
  profiles: "profiles",
  features: "features",
  planes: "drawing planes",
  polygonCorners: "most polygon corners",
  loopEdges: "most outline edges",
};

/** What `PartBuilder.headroom` reports: each limit's use, cap and room left. */
export interface PartHeadroom {
  readonly limits: readonly { readonly limit: PartLimit; readonly used: number; readonly cap: number; readonly left: number }[];
  /** The limit with the smallest share left. */
  readonly tightest: PartLimit;
  /** "sketches 3 of 200, …; least room: …", for a report. */
  readonly summary: string;
}

/** Where a person's hand holds what they use, in the part's own frame as it is drawn. It moves with the interaction's body. */
export interface PartGripSpec {
  /**
   * `lever`, `bar`: fingers close round it. `push`: the open palm. `knob`: pinched, and turned with. `press`: one finger,
   * straight on. `flick`: one finger beside it, pushing it over. `hook`: fingers round a free edge. `carry`: the palm on its side.
   */
  readonly kind: PartGripKind;
  /** The middle of what is held, or the point touched. On something to climb, one point of it: hands go anywhere along `along` from there. */
  readonly at: readonly [Length, Length, Length];
  /** Out of its face, toward the person: [0, 1, 0]. */
  readonly out: readonly [number, number, number];
  /** The way a bar or an edge runs, or the way a flick pushes. Absent: level. */
  readonly along?: readonly [number, number, number];
  /** Toward its free side, away from the hinge. The nearer hand takes it. `hook` needs it. */
  readonly free?: readonly [number, number, number];
  /** How thick what the fingers close round is. */
  readonly thickness?: Length;
  /** For a bar that isn't round, such as a flat rail: its measure from the face `out` looks from to its back. `thickness` is then how wide that face is. */
  readonly depth?: Length;
}

/** What a person can do with a part while walking (`PartBuilder.interaction`). */
export interface PartInteractionSpec {
  /** Draw running water while this numeric control is positive. Part-local XYZ. */
  readonly waterJet?: {
    readonly param: string;
    readonly from: readonly [Length, Length, Length];
    readonly to: readonly [Length, Length, Length];
    readonly diameter: Length;
    readonly flightSeconds: number;
  };
  readonly id: string;
  /** What the person uses, as the prompt names it: "Panel door". */
  readonly name: string;
  /** `use`: they face it and press E. `stand`: their feet come down on it. `signal`: a part with the same link value was used, or something on this part that `moves` it. `climb`: they walk into it and climb it. `carry`: they carry the part in a game, and `grip` says how a hand holds it: one for one hand, two for both. `run`: it goes round its states while the part runs. `follow`: it stands in its last state while the part runs, and in its first while it doesn't. */
  readonly trigger: InteractionTrigger;
  /** The one body this is about. Absent: any of the part. */
  readonly body?: string;
  /** Where the part goes, in order. Each use moves to the next. */
  readonly states?: InteractionState[];
  /** A value a person turns up and down, in place of states. `param` is a parameter that moves its joints, or a new name, which moves nothing. */
  readonly level?: { readonly param: string; readonly min: number; readonly max: number; readonly step: number; readonly start: number; readonly unit?: string };
  readonly seconds?: number;
  /** It goes back to the first state by itself, this long after arriving. */
  readonly returnAfterSeconds?: number;
  /** It starts to move this long after it is used. */
  readonly delaySeconds?: number;
  /** It waits to go back to its first state while a person is this close. Without it, it still stops short of touching anyone. */
  readonly clear?: Length;
  /** What moves its drawing, by an add-on's id. Absent: the part's own bodies and joints. */
  readonly mover?: string;
  /** What that mover needs to know. */
  readonly how?: PartInteraction["how"];
  /** Throws a person standing on it this high. */
  readonly bounce?: Length;
  /** The text parameter whose value links it to other parts. */
  readonly signal?: string;
  /** Other interactions of this same part that it also moves, by id: a lever and the leaf it opens. A second part of the type is left alone. */
  readonly moves?: string[];
  /** Where a hand takes hold. Absent: worked out from the shape of the body that moves. */
  readonly grip?: PartGripSpec;
  /** It moves only while the part's circuit is on (a door with a motor). Absent: it moves by hand. */
  readonly needsSupply?: boolean;
  /**
   * What it turns on and off in the model's own links: its switch leg, or on a panel the circuit at `position` (without
   * one, the main). `off` names the state that is off. Without it, a breaker or a switch is on where it starts and off
   * anywhere else, and a thermostat calls anywhere but where it starts.
   */
  readonly turns?: { readonly off?: string; readonly position?: number };
}

function gripOf({ kind, at, out, along, free, thickness, depth }: PartGripSpec): NonNullable<PartInteraction["grip"]> {
  return {
    kind, at: [mm(at[0], "A grip's x"), mm(at[1], "A grip's y"), mm(at[2], "A grip's z")], out: [...out],
    ...(along ? { along: [...along] } : {}), ...(free ? { free: [...free] } : {}),
    ...(thickness !== undefined ? { thicknessMm: mm(thickness, "A grip's thickness") } : {}),
    ...(depth !== undefined ? { depthMm: mm(depth, "A grip's depth") } : {}),
  };
}

/** Where a person stands to use a part, for `parts.grip`. */
export interface PartGripQuery {
  /** The interaction's id. */
  readonly interaction: string;
  /** The person's eyes, in the part's own frame as it is drawn. */
  readonly eye: readonly [Measure | number, Measure | number, Measure | number];
  /** The point they face. Absent: the middle of what moves. */
  readonly facing?: readonly [Measure | number, Measure | number, Measure | number];
  /** Where it is: a state by name (absent: the first), or a level's value (absent: where the part stands). */
  readonly from?: string | number;
  /** Which way a level is turned. Absent: up. At its limit it is held as though it went on. */
  readonly turn?: "up" | "down";
}

const PART_GRIP_QUERY = knownOptionKeys<PartGripQuery>({ interaction: true, eye: true, facing: true, from: true, turn: true });

/** What one of a driver's hands holds. */
export interface DriveGripSpec extends PartGripSpec {
  /** The moving body it is on, by id: the hand goes round with a wheel and over with a lever. Default: the body the seat is on. */
  readonly body?: string;
}

/** How a person drives a part while walking (`PartBuilder.drive`). */
export interface PartDriveSpec {
  /** What they get on, as the prompt names it: "Forklift". */
  readonly name: string;
  /** The top of the seat, in the part's own frame as drawn (every joint at 0). `body` is the moving body it is on, by id: the driver goes up with a platform and round with a cab. */
  readonly seat: { readonly x?: Length; readonly y?: Length; readonly z: Length; readonly body?: string };
  /** They stand to drive it, and `seat` is where their feet are. Default: they sit. */
  readonly standing?: boolean;
  /** They walk with it, as with a hand truck: their feet are on the floor at the seat's x and y, and `z` is 0. So they stand, and it goes only where their body fits too. */
  readonly onFoot?: boolean;
  /** Which way is forward, degrees counterclockwise from the part's x axis. Default 90, along its y axis. */
  readonly forwardDeg?: number;
  /** How far it goes in a second at full speed. For a stationary base set topSpeed, acceleration and turnDegPerSec to zero and supply at least one joint control. */
  readonly topSpeed: Length;
  /** Speed gained each second, as a distance: 2.5 m is 2.5 m/s². */
  readonly acceleration: Length;
  /** Degrees it turns in a second at full lock. */
  readonly turnDegPerSec: number;
  /** It turns where it stands, as tracks do. Default: it steers only while it rolls. */
  readonly turnsInPlace?: boolean;
  /** False: it only goes forward. Default: it reverses, at half its top speed. */
  readonly reverses?: boolean;
  /** The body that goes in under a load (`load`) and lifts it, by id, and the most it lifts, in kilograms: heavier ones stay put. Default: it lifts nothing. */
  readonly forks?: { readonly body: string; readonly capacityKg?: number };
  /** Joints that extra keys move, each between its parameter's own min and max. */
  readonly controls?: readonly {
    /** "Forks", "Boom". */
    readonly name: string;
    /** The instance parameter it moves. */
    readonly param: string;
    /** How far it moves in a second: a length, or a plain number of degrees for an angle. */
    readonly perSecond: Length;
    /** The key that raises it and the key that lowers it. Default: R and F, then T and G, U and J. A walk needs W, A, S, D, E, Q, C and H. */
    readonly keys?: readonly [DriveKey, DriveKey];
    /** What goes round and round as it is raised, as a handle that is pumped: `param` goes from its min to its max, where it looks the same, each time the control rises by `per` (a length, or a plain number of degrees for an angle). It finishes the stroke it is in and rests at its min. Lowering leaves it still. */
    readonly stroke?: { readonly param: string; readonly per: Length };
  }[];
  /** What each of the driver's hands holds while they drive: the sides of a wheel, a pair of levers. Fixed sizes, in the part's own frame as drawn (every joint at 0). Hands turn with a wheel when its joint follows `steered` and each grip's `body` names it. */
  readonly grips?: { readonly left?: DriveGripSpec; readonly right?: DriveGripSpec };
  /** A length parameter it sets to how far it has rolled, round and round between that parameter's min and max: make them whole turns apart, as min 0 and max 2 × π × the radius. A wheel's joint is then the formula rolled / radius * 57.2958. The driver sees exactly the ground covered; anyone watching sees an estimate, worked out from where the part was and is. */
  readonly rolled?: string;
  /** An angle parameter it sets to how far it is steered: its max at full left, 0 straight ahead, its min at full right. */
  readonly steered?: string;
}

function fixedMm(value: Length, what: string): number {
  const out = mm(value, what);
  if (typeof out !== "number") throw new PartBuildError(`${what} is a fixed value, not a parameter.`);
  return out;
}

/** A driver's grip, whose sizes can't follow a parameter. */
function heldGrip({ at: [x, y, z], thickness, depth, body, ...grip }: DriveGripSpec) {
  const { kind, out, along, free } = gripOf({ ...grip, at: [x, y, z] });
  return {
    kind, at: [fixedMm(x, "A grip's x"), fixedMm(y, "A grip's y"), fixedMm(z, "A grip's z")] satisfies [number, number, number], out,
    ...(along ? { along } : {}), ...(free ? { free } : {}), ...(thickness !== undefined ? { thicknessMm: fixedMm(thickness, "A grip's thickness") } : {}),
    ...(depth !== undefined ? { depthMm: fixedMm(depth, "A grip's depth") } : {}),
    ...(body !== undefined ? { body } : {}),
  };
}

/** A part type someone in a walk is to wear, checked: `what` begins the refusal. */
export function wornTypeId(model: Pick<ModelState, "elements">, typeId: string, what: string): string {
  const type = model.elements[typeId];
  const definition = type?.kind === "part_type" ? type.definition : builtinPartType(typeId)?.definition;
  if (!definition) throw new ScriptRunError(`${what}: no part type "${typeId}" in what this script reads. Read it, save it first (parts.define), or use a built-in one.`);
  if (!avatarOf(definition)) throw new ScriptRunError(`${what}: "${typeId}" can't be worn. Give the type an avatar (PartBuilder.avatar).`);
  return typeId;
}

/** A material a part type brings with it (`PartBuilder.material`, `parts.paint`). */
export interface PartMaterialSpec extends MaterialSpec {
  /** Lower case letters, digits or underscores: `"seat"`. Solids name it as `part.seat`, with or without the `part.` here. */
  readonly id: string;
  /** Its words from the id when left out. */
  readonly name?: string;
}

const PAINT_WHERE_OPTIONS = knownOptionKeys<PaintWhere>({ bodies: true, replaces: true });

const PART_MATERIAL_SPEC_OPTIONS = knownOptionKeys<PartMaterialSpec>({ id: true, name: true, ...MATERIAL_SPEC_OPTIONS });

function ownMaterial(spec: PartMaterialSpec, helper: string): PartMaterial {
  assertKnownOptions(spec, PART_MATERIAL_SPEC_OPTIONS, helper);
  const word = String(spec.id).replace(/^part\./, "");
  const read = partMaterialSchema.safeParse({ id: `part.${word}`, name: spec.name ?? word.replaceAll("_", " "), ...materialFields(spec, `${helper} ${word}`) });
  if (!read.success) throw new ScriptRunError(`${helper} ${word}: ${firstIssue(read.error)}.`);
  return read.data;
}

/** A part type by id, by family and type name, or by a placed part's id or mark. */
function partTypeAt(model: ModelState, ref: string) {
  const low = ref.trim().toLowerCase();
  const types = Object.values(model.elements).filter((e): e is Extract<typeof e, { kind: "part_type" }> => e.kind === "part_type");
  const type =
    types.find((t) => t.id === ref) ??
    types.find((t) => t.id.toLowerCase() === low) ??
    types.find((t) => `${t.definition.familyName} ${t.definition.typeName}`.trim().toLowerCase() === low) ??
    types.find((t) => t.definition.familyName.trim().toLowerCase() === low);
  if (type) return type;
  const placed = Object.values(model.elements).find((e): e is Extract<typeof e, { kind: "part" }> => e.kind === "part" && (e.id === ref || e.mark.trim().toLowerCase() === low));
  const of = placed && model.elements[placed.typeId];
  if (of?.kind === "part_type") return of;
  throw new Error(`Part type "${ref}" was not found in the model.`);
}

/** The stored connector a spec describes: one path for `PartBuilder` and `parts.addConnectors`. */
function connectorOf(c: Omit<ConnectorOnFace, "offset">, position: [Dim, Dim, Dim], facing: ConnectorAtSpec["facing"]): PartConnector {
  const { direction: normal, width: widthAxis } = portFrame(facing, c);
  const sized = (l: Length | undefined, what: string) => (l === undefined ? undefined : mm(l, `${c.label} ${what}`));
  const width = sized(c.width, "width");
  const height = sized(c.height, "height");
  const diameter = sized(c.diameter, "diameter");
  const rating = connectorVoltage(c.voltage, c.label);
  return {
    id: c.id,
    label: c.label,
    domain: connectorDomainSchema.parse(c.domain),
    systemKind: c.systemKind,
    position,
    direction: [...normal],
    shape: c.shape,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(diameter !== undefined ? { diameter } : {}),
    ...(c.flow !== undefined ? { flow: c.flow } : {}),
    ...rating,
    ...(c.poles !== undefined ? { poles: c.poles } : {}),
    ...(c.loadClass !== undefined ? { loadClass: c.loadClass } : {}),
    ...(c.continuous !== undefined ? { continuous: c.continuous } : {}),
    ...(c.motorHp !== undefined ? { motorHp: c.motorHp } : {}),
    ...(c.intake !== undefined ? { intake: c.intake } : {}),
    ...(c.values !== undefined ? { values: { ...c.values, ...rating.values } } : {}),
    ...(c.flowDirection ? { flowDirection: c.flowDirection } : {}),
    ...(c.role ? { role: c.role } : {}),
    ...(c.openAsDesigned !== undefined ? { openAsDesigned: c.openAsDesigned } : {}),
    ...(c.shape === "rect" ? { widthAxis: [...widthAxis] } : {}),
    ...(c.endType ? { endType: c.endType } : {}),
  };
}

/** How a part moves when a person wears it while walking (`PartBuilder.avatar`). */
export interface PartAvatarSpec {
  /** The wearer's eyes above the part's base. Absent: 1650 mm. */
  readonly eyeHeight?: Length;
  /** An angle parameter that follows the wearer's look, up positive. */
  readonly look?: string;
  /** An angle parameter that follows how far to the left of its body the wearer looks: the head turns first, and the body after it. */
  readonly turn?: string;
  /**
   * The hands the wearer sees in front of them. Colours are materials: `#ffd21f` or one the model has.
   * `finish: "skin"` is a bare hand with nails and creases, and without a `sleeve` a bare arm. Default: gloves.
   */
  readonly hands?: { readonly hand: string; readonly sleeve?: string; readonly finish?: "skin" | "glove" };
  /** What it does, by when. Each is one pose held, or several gone through in order and round again. Absent: it glides. */
  readonly motions?: readonly {
    /** `still`: always, under the others. `walk`, `crouch`, `air` (a jump or a flight), `climb`, `sit` (driving something with a seat). `use`: over them all while the wearer reaches for something, so name only the arm. */
    readonly when: AvatarMotionKind;
    readonly poses: readonly { readonly name?: string; readonly values: Readonly<Record<string, number>> }[];
    /** One time round, by the clock. */
    readonly seconds?: number;
    /** One time round, by the ground covered; for `climb`, by the height gained. */
    readonly stride?: Length;
    /** Points that stay where they landed while the wearer passes over them: a heel, the ball of a foot. The angles in `with` are altered to hold them. Needs `stride`. */
    readonly plants?: readonly {
      readonly body: string;
      /** In the part's frame, as drawn. */
      readonly at: SkinPoint;
      /** When it lands and when it leaves, as shares of the way round; past 1 is the next time round. */
      readonly from: number;
      readonly to: number;
      readonly with: readonly string[];
    }[];
  }[];
  /** Its hands, so they close round what the wearer holds, such as a wheel: `at` is the hollow of the palm and `back` a point on the back of the hand, both as drawn, `with` the angles of that arm, and `values` how the fingers close. */
  readonly holds?: readonly { readonly side: "left" | "right"; readonly body: string; readonly at: SkinPoint; readonly back?: SkinPoint; readonly with: readonly string[]; readonly values?: Readonly<Record<string, number>> }[];
  /** Small movements over whatever else it does, each adding its difference from the part's own values: a breath, a blink, a tail that sways. */
  readonly layers?: readonly {
    readonly name?: string;
    readonly poses: readonly { readonly name?: string; readonly values: Readonly<Record<string, number>> }[];
    /** One time round. */
    readonly seconds: number;
    /** Rests between, for some time from the first to the second, and starts and ends at rest by itself. Absent: it never stops. */
    readonly rest?: readonly [least: number, most: number];
  }[];
}

export class PartBuilder {
  private readonly typeParams: ParamDef[] = [];
  private readonly instanceParams: ParamDef[] = [];
  private readonly typeValues: Record<string, ParamValue> = {};
  private readonly connectors: PartConnector[] = [];
  private readonly planes: ReferencePlane[] = [];
  private readonly sketches: SketchDraft[] = [];
  private readonly profiles: PartProfile[] = [];
  private readonly features: PartFeature2[] = [];
  private readonly symbols: PartSymbol[] = [];
  private readonly planSymbols: SymbolPrimitive[] = [];
  private readonly clearances: NonNullable<PartTypeDefinition["clearances"]> = [];
  private motion: Mechanism | undefined;
  private tableCurves: PartTypeDefinition["curves"];
  private tableReport: CoolingTableReport | undefined;
  private readonly positions: PartPosition[] = [];
  private interactions: PartInteraction[] | undefined;
  private readonly behaviors = new Map<string, PartBehavior>();
  private readonly materials = new Map<string, PartMaterial>();
  private readonly rideLines: PartRide[] = [];
  private readonly datumFrames: NonNullable<PartTypeDefinition["datumFrames"]> = [];
  private envelope: { readonly length: Dim; readonly width: Dim; readonly height: Dim; readonly x: Dim; readonly y: Dim; readonly base: Dim } | null = null;
  private counter = 0;
  private lastIds: string[] = [];
  private mostCorners = 0;
  /** `terminalParams()` was called: duct connectors without a flow carry `airflow`. */
  private terminal = false;

  constructor(
    private readonly name: string,
    private readonly start: PartStart,
  ) {
    if (start.assembly) assertKnownOptions(start.assembly, ASSEMBLY_OPTIONS, "Part assembly");
  }

  /** Group drawn features into rigid bodies and define how the bodies move. */
  mechanism(spec: Mechanism): this {
    this.motion = spec;
    return this;
  }

  /** A named parked pose or a travel driven by one instance parameter. */
  position(spec: Omit<PartPosition, "envelopes"> & { envelopes?: PartPosition["envelopes"] }): this {
    this.positions.push({ ...spec, envelopes: spec.envelopes ?? [] });
    return this;
  }

  /**
   * What a person can do with the part while walking through the model: open
   * it, press it, stand on it. States move the part's joints, so give it a
   * `mechanism` first. Using a part never edits the model. A part with parked
   * positions can be used between them without this; `still` stops that.
   */
  interaction(spec: PartInteractionSpec): this {
    const { bounce, clear, grip, waterJet, ...stored } = spec;
    const outlet = ([x, y, z]: readonly [Length, Length, Length]): [number, number, number] =>
      [fixed(x, "water x"), fixed(y, "water y"), fixed(z, "water z")];
    const water = waterJet && {
      param: waterJet.param, fromMm: outlet(waterJet.from), toMm: outlet(waterJet.to),
      diameterMm: fixed(waterJet.diameter, "water diameter"), flightSeconds: waterJet.flightSeconds,
    };
    const clearMm = clear === undefined ? undefined : mm(clear, "Clear distance");
    if (clearMm !== undefined && typeof clearMm !== "number") throw new PartBuildError("A clear distance is a fixed length, not a parameter.");
    const bounceMm = bounce === undefined ? undefined : mm(bounce, "Bounce");
    if (bounceMm !== undefined && typeof bounceMm !== "number") throw new PartBuildError("A bounce is a fixed height, not a parameter.");
    (this.interactions ??= []).push({ ...stored, ...(water ? { waterJet: water } : {}), ...(bounceMm !== undefined ? { bounceMm } : {}), ...(clearMm !== undefined ? { clearMm } : {}), ...(grip ? { grip: gripOf(grip) } : {}) });
    return this;
  }

  /**
   * How the part goes along when what it is put on moves in a walk: a hinge
   * up with its door, a track not. Call it once for each body or drawn
   * feature that needs saying, and once with no `body` for all the rest.
   * What nobody says is told from where it sits.
   */
  rides(spec: PartRide): this {
    this.rideLines.push(spec);
    return this.behavior({ kind: RIDES_BEHAVIOR.kind, bodies: [...this.rideLines] });
  }

  /**
   * Forks can lift the part while people walk (`drive` with `forks`): they go
   * at least two thirds of the way under it, square to it and level, and lift.
   * It then counts as part of the truck until the forks set it down. Leave
   * room under it for them. Draw it with straight sides, or the exact check
   * can't read it and it stays put. Moving it never edits the model.
   */
  load(spec: { readonly massKg?: number } = {}): this {
    return this.behavior({ kind: LOAD_BEHAVIOR.kind, ...spec });
  }

  /**
   * People can stand the part against a wall or an edge and climb it, once
   * they carry it there as an item of a game. Draw it standing straight up on
   * its base, as long as `length`, to be climbed facing its +y. It then leans
   * by itself: `tiltDeg` from the floor (75.5, a quarter as far out as up). It
   * should reach `past` an edge (0.9 m), so there is something to hold.
   */
  leans(spec: { readonly length: Length; readonly tiltDeg?: number; readonly past?: Length }): this {
    const { length, tiltDeg, past } = spec;
    return this.behavior({
      kind: LEAN_BEHAVIOR.kind, lengthMm: fixedMm(length, "How long it leans"),
      ...(tiltDeg !== undefined ? { tiltDeg } : {}), ...(past !== undefined ? { pastMm: fixedMm(past, "How far past the edge it goes") } : {}),
    });
  }

  /**
   * A person can get on and drive the part while walking through the model:
   * E gets on and off, W A S D drives, Space brakes, and `controls` move its
   * joints with other keys. It needs a `mechanism`. Each body meets the
   * building as a box around it, so give forks or a bucket a body of its own.
   * One person at a time drives it, and others in the walk see it move.
   * Driving never edits the model; leaving the walk puts the part back.
   */
  drive(spec: PartDriveSpec): this {
    const { seat, topSpeed, acceleration, controls, grips, ...stored } = spec;
    const speeds: readonly (readonly [string, Length | null | undefined])[] = [["topSpeed", topSpeed], ["acceleration", acceleration], ["turnDegPerSec", spec.turnDegPerSec]];
    const missing = speeds.flatMap(([field, value]) => (value === undefined || value === null ? [field] : []));
    if (missing.length > 0) throw new PartBuildError(`${spec.name} doesn't say its ${missing.join(", ")}. Set all three speeds: above 0 for a part that drives, or 0 for stationary controls on a fixed base.`);
    const drive: PartDrive = {
      ...stored,
      seat: { x: fixedMm(seat.x ?? 0, "Seat x"), y: fixedMm(seat.y ?? 0, "Seat y"), z: fixedMm(seat.z, "Seat height") },
      ...(seat.body !== undefined ? { seatBody: seat.body } : {}),
      topSpeedMmPerSec: fixedMm(topSpeed, "Top speed"),
      accelerationMmPerSec2: fixedMm(acceleration, "Acceleration"),
      ...(controls ? {
        controls: controls.map(({ keys, perSecond, stroke, ...control }) => ({
          ...control, perSecond: fixedMm(perSecond, `${control.name} speed`), ...(keys ? { keys: [...keys] } : {}),
          ...(stroke ? { stroke: { param: stroke.param, per: fixedMm(stroke.per, `${control.name} for each stroke`) } } : {}),
        })),
      } : {}),
      ...(grips ? { grips: { ...(grips.left ? { left: heldGrip(grips.left) } : {}), ...(grips.right ? { right: heldGrip(grips.right) } : {}) } } : {}),
    };
    const behavior = drive.topSpeedMmPerSec === 0 ? STATIONARY_DRIVE_BEHAVIOR : DRIVE_BEHAVIOR;
    return this.behavior({ ...drive, kind: behavior.kind });
  }

  /** Nobody can use this part while walking, whatever positions it has. */
  still(): this {
    this.interactions = [];
    return this;
  }

  /**
   * Lets a person wear the part while walking with others. It faces +x and
   * stands on its base at its origin. Poses set the part's joints, so give it
   * a `mechanism` first; without motions it glides. Give features plain
   * colours (`material: "#ffd21f"`) and it looks the same in every model.
   */
  avatar(spec: PartAvatarSpec = {}): this {
    const { eyeHeight, look, turn, hands, motions, layers, holds } = spec;
    const point = ([x, y, z]: SkinPoint, what: string) => ({ x: fixed(x, `${what} x`), y: fixed(y, `${what} y`), z: fixed(z, `${what} z`) });
    const avatar: PartAvatar = {
      ...(eyeHeight !== undefined ? { eyeHeightMm: fixed(eyeHeight, "Eye height") } : {}),
      ...(look !== undefined ? { look } : {}),
      ...(turn !== undefined ? { turn } : {}),
      ...(hands ? { hands: { ...hands } } : {}),
      ...(motions ? {
        motions: motions.map(({ stride, poses, plants, ...motion }) => ({
          ...motion,
          poses: poses.map(({ values, ...pose }) => ({ ...pose, values: { ...values } })),
          ...(stride !== undefined ? { strideMm: fixed(stride, "Stride") } : {}),
          ...(plants ? { plants: plants.map(({ body, at, from, to, with: names }) => ({ body, at: point(at, "Plant"), from, to, with: [...names] })) } : {}),
        })),
      } : {}),
      ...(holds ? { holds: holds.map(({ side, body, at, back, with: names, values }) => ({ side, body, at: point(at, "Hold"), ...(back ? { back: point(back, "Hold back") } : {}), with: [...names], ...(values ? { values: { ...values } } : {}) })) } : {}),
      ...(layers ? { layers: layers.map(({ name, poses, seconds, rest }) => ({ ...(name ? { name } : {}), poses: poses.map(({ values, ...pose }) => ({ ...pose, values: { ...values } })), seconds, ...(rest ? { restSeconds: [rest[0], rest[1]] } : {}) })) } : {}),
    };
    return this.behavior({ kind: AVATAR_BEHAVIOR.kind, ...avatar });
  }

  /**
   * What an add-on's `PART_BEHAVIOR_POINT` row lets a part do, as plain data:
   * its `kind` is `<pack>.<name>`. `drive` and `avatar` are the built-in ones.
   * One of each kind; saying it again replaces it.
   */
  behavior(spec: PartBehavior): this {
    this.behaviors.set(spec.kind, spec);
    return this;
  }

  /**
   * A material of the part's own, plain or painted. It goes wherever the part
   * goes: placed, worn, saved to a library or copied to another model. Returns
   * what a solid takes as its `material`. Saying an id again changes it.
   */
  material(spec: PartMaterialSpec): string {
    const material = ownMaterial(spec, "PartBuilder.material");
    this.materials.set(material.id, material);
    return material.id;
  }

  /** An upright named datum in this part's frame, not a reference to a mesh face. */
  datumFrame(spec: { name: string; at: readonly [Length, Length, Length]; yawDeg: number }): this {
    const [x,y,z] = spec.at;
    this.datumFrames.push({ name:spec.name, originMm:[mm(x,"Frame x"),mm(y,"Frame y"),mm(z,"Frame z")], yawDeg:spec.yawDeg });
    return this;
  }

  /**
   * A type parameter, returning its dimension: pass it to a body or a
   * connector and that dimension follows the parameter on every size. A
   * measure becomes a length parameter in millimetres; a number keeps its unit.
   */
  param(name: string, spec: TypeParameter): Dim {
    assertKnownOptions(spec, PART_PARAM_OPTIONS, "PartBuilder.param");
    if (this.typeParams.some((p) => p.name === name) || this.instanceParams.some((p) => p.name === name)) throw new PartBuildError(`Parameter ${name} is declared twice.`);
    // Untyped scripts can still pass invalid combinations outside the TypeParameter union.
    const { value: v, label } = spec;
    if (spec.formula !== undefined) {
      if (v !== undefined) throw new PartBuildError(`${label} is calculated. Omit its value.`);
      if (!spec.kind) throw new PartBuildError(`${label} needs a kind for its formula.`);
      this.typeParams.push({ ...parameterOptions(name, spec.kind, spec), formula: spec.formula });
    } else {
      if (v === undefined || v === null) throw new PartBuildError(`${label} value is required (got ${describeInvalidValue(v)}).`);
      const kind = spec.kind ?? (typeof v === "object" ? "length" : typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : "text");
      const param = parameterOptions(name, kind, spec);
      this.typeValues[name] = parameterValue(v, param);
      this.typeParams.push(param);
    }
    return { param: name };
  }

  /** A value for each placement. Lengths are in millimetres, angles in degrees. */
  instanceParam(name: string, spec: InstanceParameter): this {
    assertKnownOptions(spec, PART_INSTANCE_PARAM_OPTIONS, "PartBuilder.instanceParam");
    if (this.typeParams.some((p) => p.name === name) || this.instanceParams.some((p) => p.name === name)) throw new PartBuildError(`Parameter ${name} is declared twice.`);
    const param = parameterOptions(name, spec.kind, spec);
    if (spec.formula !== undefined && spec.default !== undefined) throw new PartBuildError(`${spec.label} is calculated. Omit its default.`);
    this.instanceParams.push({
      ...param,
      ...(spec.formula !== undefined ? { formula: spec.formula } : {}),
      ...(spec.default !== undefined ? { default: parameterValue(spec.default, param) } : {}),
      ...(spec.showDefaultAsBlank !== undefined ? { showDefaultAsBlank: spec.showDefaultAsBlank } : {}),
    });
    return this;
  }

  /**
   * The air terminal parameters the built-in diffusers, registers, grilles and
   * wall caps have: `airflow` (CFM, a value per placement) and `room` (text).
   * Every duct connector that has no `flow` of its own carries `airflow`, so
   * a run connected to it carries the terminal's CFM; tags show `mark` and
   * `airflow` unless the part names its own `tagFields`. After it,
   * `equipment.place(ctx, { type, values: { airflow: 120, room: "Bath" } })`
   * works on the saved part as it does on `builtin:supply-diffuser-12@1`.
   */
  terminalParams(opts: { readonly airflow?: number } = {}): this {
    assertKnownOptions(opts, TERMINAL_PARAM_OPTIONS, "PartBuilder.terminalParams");
    const cfm = opts.airflow ?? 0;
    if (!Number.isFinite(cfm) || cfm < 0 || cfm > TERMINAL_MAX_CFM) throw new PartBuildError(`terminalParams: airflow is a default in CFM from 0 to ${TERMINAL_MAX_CFM} (got ${describeInvalidValue(cfm)}).`);
    this.instanceParam(TERMINAL_AIRFLOW, { kind: "number", label: "Airflow", unit: "cfm", min: 0, max: TERMINAL_MAX_CFM, default: cfm });
    this.instanceParam(TERMINAL_ROOM, { kind: "text", label: "Room" });
    this.terminal = true;
    return this;
  }

  /**
   * What this part takes out of the air passing through it, on its type: a
   * damper, sound attenuator, filter, coil or modeled fitting the air passes
   * through, or the diffuser, grille, register or louver a duct path ends on.
   * Declares `pressure_drop` (in. w.g.) with `pressure_drop_airflow` (CFM),
   * or `loss_coefficient`. The duct pressure report
   * (`mechanical.airBalance(ctx, { system })`) adds it to every path through
   * the part and to the fan's external static pressure; a part without one
   * adds nothing and is named in the report's warning. The value is the
   * manufacturer's or the engineer's: nothing is built in. One placement can
   * carry its own value instead (`mechanical.setPressureDrop`).
   */
  airPressureDrop(spec: AirPressureDrop): this {
    assertKnownOptions(spec, AIR_PRESSURE_DROP_OPTIONS, "PartBuilder.airPressureDrop");
    const { inWc, atCfm, lossCoefficient } = spec;
    const bad = (v: unknown, max: number, zero: boolean) => typeof v !== "number" || !Number.isFinite(v) || v < 0 || (!zero && v === 0) || v > max;
    if (inWc === undefined && lossCoefficient === undefined) throw new PartBuildError("airPressureDrop: give inWc (pressure drop in inches of water, with atCfm for the airflow it is rated at) or lossCoefficient.");
    if (inWc !== undefined && lossCoefficient !== undefined) throw new PartBuildError("airPressureDrop: give inWc or lossCoefficient, not both. The report would use the pressure drop and ignore the coefficient.");
    if (inWc !== undefined && bad(inWc, AIR_PRESSURE_DROP_MAX_IN_WC, true)) throw new PartBuildError(`airPressureDrop: inWc is the pressure drop in inches of water, from 0 to ${AIR_PRESSURE_DROP_MAX_IN_WC} (got ${describeInvalidValue(inWc)}).`);
    if (atCfm !== undefined && inWc === undefined) throw new PartBuildError("airPressureDrop: atCfm is the airflow a pressure drop is rated at; give inWc with it. A loss coefficient needs no airflow.");
    if (atCfm !== undefined && bad(atCfm, 1_000_000, false)) throw new PartBuildError(`airPressureDrop: atCfm is the airflow the drop is rated at, in CFM, above 0 (got ${describeInvalidValue(atCfm)}).`);
    if (lossCoefficient !== undefined && bad(lossCoefficient, AIR_LOSS_COEFFICIENT_MAX, true)) throw new PartBuildError(`airPressureDrop: lossCoefficient is a number from 0 to ${AIR_LOSS_COEFFICIENT_MAX} (got ${describeInvalidValue(lossCoefficient)}).`);
    if (inWc !== undefined) {
      this.param(AIR_PRESSURE_DROP_PARAMS.drop, { kind: "number", label: "Air pressure drop", unit: "in_wc", min: 0, max: AIR_PRESSURE_DROP_MAX_IN_WC, value: inWc });
      if (atCfm !== undefined) this.param(AIR_PRESSURE_DROP_PARAMS.ratedAirflow, { kind: "number", label: "Pressure drop rated at", unit: "cfm", min: 0, value: atCfm });
    } else if (lossCoefficient !== undefined) {
      this.param(AIR_PRESSURE_DROP_PARAMS.lossCoefficient, { kind: "number", label: "Loss coefficient (C)", min: 0, max: AIR_LOSS_COEFFICIENT_MAX, value: lossCoefficient });
    }
    return this;
  }

  /**
   * The unit's manufacturer ratings as typed type parameters the energy export
   * reads (`thermal.compileEpJson`): `heating_type` (heat_pump,
   * electric_resistance, gas, hot_water, none) and, where given, rated
   * capacities, airflow, SEER2 / EER2 / HSPF2 / EER / COP47 / AFUE,
   * `economizer` and its high limit (dry bulb, enthalpy or both). A rated
   * value becomes a hard-sized EnergyPlus input; one left out is autosized.
   */
  hvacRatings(ratings: HvacRatings): this {
    assertKnownOptions(ratings, HVAC_RATING_OPTIONS, "PartBuilder.hvacRatings");
    if (!(HVAC_HEATING_TYPES as readonly string[]).includes(ratings.heating)) {
      throw new PartBuildError(`hvacRatings: heating is one of ${HVAC_HEATING_TYPES.join(", ")} (got ${describeInvalidValue(ratings.heating)}).`);
    }
    const def = (name: string) => {
      const found = HVAC_RATING_PARAM_DEFS.find((d) => d.name === name);
      if (!found) throw new PartBuildError(`hvacRatings: there is no rating named ${name}.`);
      return found;
    };
    const heating = def(HVAC_RATING_PARAMS.heatingType);
    this.param(heating.name, { kind: "choice", label: heating.label, choices: heating.choices, value: ratings.heating });
    if (ratings.economizer !== undefined) {
      if (typeof ratings.economizer !== "boolean") throw new PartBuildError("hvacRatings: economizer must be true or false.");
      this.#sharedParam(HVAC_RATING_PARAMS.economizer, { kind: "boolean", label: def(HVAC_RATING_PARAMS.economizer).label, value: ratings.economizer });
    }
    for (const [key, name] of Object.entries(HVAC_RATING_KEYS) as [Exclude<keyof HvacRatings, "heating" | "economizer">, string][]) {
      const v = ratings[key];
      if (v === undefined) continue;
      const d = def(name);
      const zero = key === "supplementalHeatKw" || key === "heatingOutdoorAirCfm" || key === "lowFanOutdoorAirCfm";
      if (typeof v !== "number" || !Number.isFinite(v) || (zero ? v < 0 : v <= 0) || (d.max !== undefined && v > d.max)) {
        throw new PartBuildError(`hvacRatings: ${key} is a positive number${zero ? ", or 0 for none" : ""}${d.max !== undefined ? ` up to ${d.max}` : ""} (got ${describeInvalidValue(v)}).`);
      }
      if (key === "heatingAirflowCfm") {
        if (ratings.airflowCfm !== undefined && v > ratings.airflowCfm) {
          throw new PartBuildError("hvacRatings: heatingAirflowCfm cannot exceed airflowCfm.");
        }
        if (v < (ratings.heatingOutdoorAirCfm ?? ratings.outdoorAirCfm ?? 0)) {
          throw new PartBuildError("hvacRatings: heatingAirflowCfm must cover the outdoor airflow during heating.");
        }
      }
      if (key === "lowFanOutdoorAirCfm" && ratings.airflowCfm !== undefined && v > ratings.airflowCfm) {
        throw new PartBuildError("hvacRatings: lowFanOutdoorAirCfm cannot exceed airflowCfm.");
      }
      this.#sharedParam(name, { kind: "number", label: d.label, ...(d.unit ? { unit: d.unit } : {}), min: 0, ...(d.max !== undefined ? { max: d.max } : {}), value: v });
    }
    return this;
  }

  /** A value `hvacRatings` and `energyCodeData` can both state. The same answer twice is one parameter; two answers are refused. */
  #sharedParam(name: string, spec: TypeParameter): void {
    const at = this.typeParams.findIndex((p) => p.name === name);
    if (at < 0) return void this.param(name, spec);
    const [before, now] = [this.typeValues[name], spec.value];
    // `hvacRatings` states an air economizer as yes or no, `energyCodeData` which kind.
    const agree = typeof before !== typeof now && name === HVAC_RATING_PARAMS.economizer ? (statedEconomizerType(before) === "air") === (statedEconomizerType(now) === "air") : before === now;
    if (!agree) throw new PartBuildError(`${name} is ${describeInvalidValue(now)} here and ${describeInvalidValue(before)} in the unit's other product data. Give it once, or the same in both.`);
    if (typeof now !== "string") return;
    this.typeParams.splice(at, 1);
    this.param(name, spec);
  }

  /**
   * The unit's options, fans, dampers and controls as type parameters
   * `mechanical.energyCodeCheck` and the check rule
   * `energy-code-option-missing` read, with the ratings from
   * `hvacRatings`. Give what the submittal states; the check reports the rest
   * as not stated.
   */
  energyCodeData(data: EnergyCodeData): this {
    assertKnownOptions(data, ENERGY_CODE_DATA_OPTIONS, "PartBuilder.energyCodeData");
    const values = energyCodeValues(data, "energyCodeData");
    for (const d of ENERGY_CODE_PARAM_DEFS) {
      const value = values[d.name];
      if (value === undefined) continue;
      this.#sharedParam(d.name, { kind: d.kind, label: d.label, ...(d.unit ? { unit: d.unit } : {}), ...(d.choices ? { choices: d.choices } : {}), ...(d.max !== undefined ? { max: d.max } : {}), value });
    }
    return this;
  }

  /**
   * How the unit sets its outdoor airflow, as type parameters the energy model
   * reads (`thermal.runEnergyPlus` with `ventilation`): fixed, by the occupancy
   * schedule, from a CO2 sensor in its return air or in rooms, or by
   * EnergyPlus's indoor air quality procedure.
   */
  ventilationControl(data: VentilationControlData): this {
    assertKnownOptions(data, VENTILATION_CONTROL_OPTIONS, "PartBuilder.ventilationControl");
    const given = new Map<string, unknown>(Object.entries(data));
    for (const [key, name] of Object.entries(VENTILATION_CONTROL_PARAMS)) {
      const value = given.get(key);
      const def = VENTILATION_CONTROL_PARAM_DEFS.find((d) => d.name === name);
      if (value === undefined || !def) continue;
      const max = def.max ?? Number.MAX_VALUE;
      if (def.kind === "choice" ? !def.choices?.includes(value as string) : typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
        throw new PartBuildError(`ventilationControl: ${key} is ${def.kind === "choice" ? `one of ${(def.choices ?? []).join(", ")}` : `a number from 0 to ${max.toLocaleString("en-US")}`} (got ${describeInvalidValue(value)}).`);
      }
      this.#sharedParam(def.name, { kind: def.kind, label: def.label, ...(def.unit ? { unit: def.unit } : {}), ...(def.choices ? { choices: def.choices } : {}), ...(def.max !== undefined ? { max: def.max } : {}), value: value as string | number });
    }
    return this;
  }

  /**
   * The unit's published cooling capacity by compressor stage: total and
   * sensible Btu/h at each airflow, entering wet bulb, entering dry bulb and
   * outdoor temperature the manufacturer lists. Leave out what the maker
   * leaves blank: a wet bulb above the dry bulb can't happen and is never
   * asked for. Any other missing combination is refused, unless that table says
   * `extrapolateMissing: true`: it is then worked out from the published cells
   * and stays marked as an estimate.
   * `basis: "net"` needs the indoor fan power the table has deducted.
   * A stage's `subcooling` and `hotGasReheat` hold the tables published for
   * the unit's reheat coil, evaporator and reheat coil together; their
   * sensible may be zero or negative. One printed at a single entering dry
   * bulb takes `dryBulbCorrection`, with that dry bulb and the maker's bypass
   * factor at each airflow. Each placed unit then takes a
   * `dehumidification_setpoint_rh_pct` value: the room humidity that calls for
   * those modes. It has no default.
   * A stage that runs up to 3% outside its table's airflows reads the nearest
   * one printed, and is marked. Farther out, the unit is refused.
   * `thermal.compileEpJson` runs the unit's DX coil from the tables, one speed
   * per stage, and `mechanical.selectUnit` checks loads against them.
   * `coolingTableReport()` says what in them is not the maker's own.
   */
  coolingCapacityTables(spec: CoolingCapacityTableSpec): this {
    assertKnownOptions(spec, COOLING_TABLE_OPTIONS, "PartBuilder.coolingCapacityTables");
    spec.stages.forEach((st) => {
      assertKnownOptions(st, COOLING_STAGE_OPTIONS, "PartBuilder.coolingCapacityTables stage");
      for (const mode of [st.subcooling, st.hotGasReheat]) {
        if (mode) assertKnownOptions(mode, COOLING_MODE_OPTIONS, "PartBuilder.coolingCapacityTables mode");
        if (mode?.dryBulbCorrection) assertKnownOptions(mode.dryBulbCorrection, DRY_BULB_CORRECTION_OPTIONS, "PartBuilder.coolingCapacityTables dryBulbCorrection");
      }
    });
    const built = buildCoolingCapacityTables(spec);
    if (built.issues.length > 0) throw new PartBuildError(`coolingCapacityTables: ${built.issues.slice(0, 5).join(" ")}`);
    const def = {
      curves: built.curves, typeParams: [], instanceParams: [],
      typeValues: { [COOLING_TABLE_SOURCE_PARAM]: spec.source, ...Object.fromEntries(built.stageAirflowCfm.map((cfm, i) => [coolingStageAirflowParam(i + 1), cfm])) },
    };
    const { tables, issues } = readCoolingCapacityTables({ def });
    if (!tables) throw new PartBuildError(`coolingCapacityTables: ${issues.slice(0, 5).join(" ")}`);
    const modes = coolingModeTables(tables);
    this.tableReport = { tables: modes.map(coolingTableCoverage), notes: modes.flatMap(coolingTableNotes) };
    this.tableCurves = built.curves;
    this.param(COOLING_TABLE_SOURCE_PARAM, { kind: "text", label: "Cooling capacity source", value: spec.source.trim() });
    built.stageAirflowCfm.forEach((cfm, i) =>
      this.param(coolingStageAirflowParam(i + 1), { kind: "number", label: `Supply airflow, cooling stage ${i + 1}`, unit: "cfm", min: 0, value: cfm }),
    );
    for (const { name, ...def } of SELECTION_BASIS_PARAM_DEFS) this.instanceParam(name, def as InstanceParameter);
    if (spec.stages.some((st) => st.subcooling || st.hotGasReheat)) {
      this.instanceParam(DEHUMIDIFICATION_SETPOINT_PARAM, { kind: "number", label: "Dehumidification setpoint, room RH", unit: "%", min: 1, max: 99 });
    }
    return this;
  }

  /**
   * How much of each table given to `coolingCapacityTables` is the maker's own:
   * cells published, cells that can't exist, cells from the maker's dry bulb
   * correction, and every extrapolated cell by its conditions. `notes` says the
   * same in words, with airflows that repeat each other and a stage that runs
   * outside its table's airflows. Put it in the result:
   * `ctx.report("Capacity tables", unit.coolingTableReport().notes)`.
   */
  coolingTableReport(): CoolingTableReport {
    if (!this.tableReport) throw new PartBuildError("coolingTableReport: give the unit its tables with coolingCapacityTables first.");
    return this.tableReport;
  }

  /**
   * Copies declared `instanceParams` from an existing `PartTypeDefinition` (or
   * `part_type` element) when not already declared on this builder, so revising
   * an existing part type keeps its instance parameter declarations intact.
   */
  preserveInstanceParams(existing: Pick<PartTypeDefinition, "instanceParams"> | { readonly definition: Pick<PartTypeDefinition, "instanceParams"> }): this {
    const src = "definition" in existing ? existing.definition.instanceParams : existing.instanceParams;
    for (const p of src) {
      if (this.typeParams.some((t) => t.name === p.name) || this.instanceParams.some((i) => i.name === p.name)) continue;
      this.instanceParams.push({ ...p, ...(p.choices ? { choices: [...p.choices] } : {}) });
    }
    return this;
  }

  // -------------------------------------------------------------- internals

  /** A dimension's number at this size (drawn positions; sizes stay parametric in the stored constraints). */
  private readonly num = (d: Dim): number => {
    if (typeof d === "number") return d;
    const value = (n: string): number => {
      const v = this.typeValues[n] ?? paramValue(this.draft(), {}, n);
      if (typeof v === "number") return v;
      if (typeof v === "boolean") return v ? 1 : 0;
      throw new PartBuildError(`Parameter ${n} has no number value.`);
    };
    if (isParamDim(d)) return value(d.param) * (d.scale ?? 1) + (d.add ?? 0);
    if (isFormulaDim(d)) return evaluateFormula(parseFormula(d.formula), value);
    throw new PartBuildError(`Expected a numeric, parameter, or formula dimension (got ${describeInvalidValue(d)}).`);
  };

  /** Where a point is drawn (the solver's start). A dimension that can't be worked out yet is drawn at 0; the kernel's check names it at build. */
  private readonly drawn = (d: Dim): number => {
    try {
      return this.num(d);
    } catch (err) {
      if (err instanceof PartBuildError || err instanceof FormulaError) return 0;
      throw err;
    }
  };

  /**
   * A refused operation can leave partial sketches, planes or loft sections.
   * Restore those append-only drafts so a caller can check headroom and retry.
   * Features and symbols are committed only as the last step of each operation.
   */
  #drawGeometry(draw: () => void): this {
    const sketches = this.sketches.length;
    const profiles = this.profiles.length;
    const planes = this.planes.length;
    const { counter, mostCorners } = this;
    try {
      draw();
    } catch (error) {
      this.sketches.length = sketches;
      this.profiles.length = profiles;
      this.planes.length = planes;
      this.counter = counter;
      this.mostCorners = mostCorners;
      throw error;
    }
    return this;
  }

  private readonly nextId = (prefix: string): string => {
    this.counter++;
    return `${prefix}${this.counter}`;
  };

  private readonly plane = (axis: PlaneAxis, offset: Dim): string => {
    if (isZero(offset)) return BUILTIN_PLANE[axis];
    const key = JSON.stringify(offset);
    const found = this.planes.find((p) => p.axis === axis && JSON.stringify(p.offset) === key);
    if (found) return found.id;
    if (this.planes.length >= PART_LIMITS.planes) throw new PartBuildError(`The part already uses ${this.planes.length} drawing planes, the most it can hold (${PART_LIMITS.planes}); share positions between bodies.`);
    const id = this.nextId("pl");
    this.planes.push({ id, name: `${axis} = ${Math.round(this.drawn(offset))} mm`, axis, offset });
    return id;
  };

  private readonly sketchOn = (planeId: string, name: string): SketchDraft => {
    if (this.sketches.length >= PART_LIMITS.sketches) throw new PartBuildError(`The part already has ${this.sketches.length} sketches, the most it can hold (${PART_LIMITS.sketches}); combine profiles or use pattern.`);
    const s: SketchDraft = { id: this.nextId("sk"), name, plane: planeId, points: [], entities: [], constraints: [] };
    this.sketches.push(s);
    return s;
  };

  private readonly point = (s: SketchDraft, u: Dim, v: Dim): string => {
    const id = `${s.id}p${s.points.length + 1}`;
    s.points.push({ id, u: this.drawn(u), v: this.drawn(v) });
    s.constraints.push({ kind: "fix", point: id, u, v });
    return id;
  };

  private readonly line = (s: SketchDraft, a: string, b: string, construction = false): string => {
    const id = `${s.id}e${s.entities.length + 1}`;
    s.entities.push({ kind: "line", id, a, b, ...(construction ? { construction: true } : {}) });
    return id;
  };

  private readonly arc = (s: SketchDraft, center: string, from: string, to: string): string => {
    const id = `${s.id}e${s.entities.length + 1}`;
    s.entities.push({ kind: "arc", id, center, start: from, end: to });
    return id;
  };

  /** Writes one outline into a sketch, shifted by (du, dv); returns its edge ids, in order. */
  private readonly shape = (s: SketchDraft, shape: Shape, du: Dim, dv: Dim): string[] => {
    const P = (u: Dim, v: Dim) => this.point(s, sum(u, du), sum(v, dv));
    if (shape.kind === "circle") {
      const c = P(shape.cx, shape.cy);
      const id = `${s.id}e${s.entities.length + 1}`;
      s.entities.push({ kind: "circle", id, center: c, radius: shape.r });
      return [id];
    }
    if (shape.kind === "rect") {
      const x0 = sum(shape.cx, scaled(shape.w, -0.5));
      const x1 = sum(shape.cx, scaled(shape.w, 0.5));
      const y0 = sum(shape.cy, scaled(shape.h, -0.5));
      const y1 = sum(shape.cy, scaled(shape.h, 0.5));
      if (!shape.corner) {
        const ps = [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
        return ps.map((p, i) => this.line(s, p, ps[(i + 1) % 4] as string));
      }
      const r = shape.corner.size;
      const w = this.num(shape.w);
      const h = this.num(shape.h);
      if (!(this.num(r) * 2 < Math.min(w, h))) throw new PartBuildError(`A ${shape.corner.kind} of ${Math.round(this.num(r))} mm doesn't fit a ${Math.round(w)} x ${Math.round(h)} mm rectangle.`);
      const rn = neg(r);
      // Counter-clockwise from the bottom edge: side, corner, side, corner, ...
      const b0 = P(sum(x0, r), y0);
      const b1 = P(sum(x1, rn), y0);
      const r0 = P(x1, sum(y0, r));
      const r1 = P(x1, sum(y1, rn));
      const t0 = P(sum(x1, rn), y1);
      const t1 = P(sum(x0, r), y1);
      const l0 = P(x0, sum(y1, rn));
      const l1 = P(x0, sum(y0, r));
      const corner = (from: string, to: string, cu: Dim, cv: Dim) => (shape.corner?.kind === "fillet" ? this.arc(s, P(cu, cv), from, to) : this.line(s, from, to));
      return [
        this.line(s, b0, b1),
        corner(b1, r0, sum(x1, rn), sum(y0, r)),
        this.line(s, r0, r1),
        corner(r1, t0, sum(x1, rn), sum(y1, rn)),
        this.line(s, t0, t1),
        corner(t1, l0, sum(x0, r), sum(y1, rn)),
        this.line(s, l0, l1),
        corner(l1, b0, sum(x0, r), sum(y0, r)),
      ];
    }
    const pts = shape.pts;
    const n = pts.length;
    this.mostCorners = Math.max(this.mostCorners, n);
    if (!shape.corner) {
      const ids = pts.map(([u, v]) => P(u, v));
      return ids.map((p, i) => this.line(s, p, ids[(i + 1) % n] as string));
    }
    // Each corner trimmed back by its fillet's tangent length (or the chamfer), joined by an arc or a line.
    const size = shape.corner.size;
    const cut: Array<{ a: readonly [number, number]; b: readonly [number, number]; c?: readonly [number, number]; left: boolean }> = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i] as readonly [number, number];
      const prev = pts[(i + n - 1) % n] as readonly [number, number];
      const next = pts[(i + 1) % n] as readonly [number, number];
      const l1 = Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      const l2 = Math.hypot(next[0] - p[0], next[1] - p[1]);
      const d1 = [(p[0] - prev[0]) / l1, (p[1] - prev[1]) / l1] as const;
      const d2 = [(next[0] - p[0]) / l2, (next[1] - p[1]) / l2] as const;
      const crossZ = d1[0] * d2[1] - d1[1] * d2[0];
      const turn = Math.acos(Math.max(-1, Math.min(1, d1[0] * d2[0] + d1[1] * d2[1])));
      const t = shape.corner.kind === "fillet" ? size * Math.tan(turn / 2) : size;
      if (t > Math.min(l1, l2) / 2 + 1e-6) throw new PartBuildError(`Corner ${i + 1}'s ${shape.corner.kind} of ${size} mm doesn't fit its sides.`);
      const a = [p[0] - d1[0] * t, p[1] - d1[1] * t] as const;
      const b = [p[0] + d2[0] * t, p[1] + d2[1] * t] as const;
      const left = crossZ > 0;
      const nrm = left ? ([-d1[1], d1[0]] as const) : ([d1[1], -d1[0]] as const);
      cut.push({ a, b, ...(shape.corner.kind === "fillet" && Math.abs(crossZ) > 1e-9 ? { c: [a[0] + nrm[0] * size, a[1] + nrm[1] * size] as const } : {}), left });
    }
    const edges: string[] = [];
    const starts = cut.map((k) => P(k.a[0], k.a[1]));
    const ends = cut.map((k) => P(k.b[0], k.b[1]));
    for (let i = 0; i < n; i++) {
      const k = cut[i] as (typeof cut)[number];
      const a = starts[i] as string;
      const b = ends[i] as string;
      if (k.c) edges.push(k.left ? this.arc(s, P(k.c[0], k.c[1]), a, b) : this.arc(s, P(k.c[0], k.c[1]), b, a));
      else edges.push(this.line(s, a, b));
      edges.push(this.line(s, b, starts[(i + 1) % n] as string));
    }
    return edges;
  };

  /** A profile drawn on a plane square to `axis` at `offset`, shifted by (du, dv); returns its id. */
  private readonly profileOn = (profile: Profile, axis: PlaneAxis, offset: Dim, label: string, du: Dim = 0, dv: Dim = 0): string => {
    const s = this.sketchOn(this.plane(axis, offset), label);
    const outer = this.shape(s, profile.outline, du, dv);
    const holes = profile.holes.map((h) => ({ edges: this.shape(s, h, du, dv) }));
    const id = this.nextId("pr");
    this.profiles.push({ id, name: label, sketch: s.id, outer: { edges: outer }, ...(holes.length > 0 ? { holes } : {}) });
    return id;
  };

  private readonly body = (feature: PartFeature2): void => {
    if (this.features.some((f) => f.id === feature.id)) throw new PartBuildError(`A body named ${feature.id} already exists.`);
    if (this.features.length >= PART_LIMITS.features) throw new PartBuildError(`The part already has ${this.features.length} features, the most it can hold (${PART_LIMITS.features}); use pattern for repeats.`);
    this.features.push(feature);
    this.lastIds = [feature.id];
  };

  private readonly base = (o: BodyOptions, fallbackName: string) => {
    const id = o.id ?? this.nextId("f");
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(id)) throw new PartBuildError(`Body id ${id}: start with a letter; letters, digits, - and _.`);
    if (o.support !== undefined && typeof o.support !== "boolean") throw new PartBuildError(`Body ${id}: support is true or false (got ${describeInvalidValue(o.support)}).`);
    if (o.support && o.cut) throw new PartBuildError(`Body ${id} is a cut, so it can't be a support: mark the bodies that hold the part up.`);
    return { id, name: fallbackName, operation: o.cut ? ("cut" as const) : ("join" as const), ...(o.show ? { visibility: [...o.show] } : {}), ...(o.material ? { material: o.material } : {}), ...(o.support ? { support: true } : {}) };
  };

  private readonly setEnvelope = (e: NonNullable<PartBuilder["envelope"]>): void => {
    this.envelope ??= e;
  };

  // -------------------------------------------------------------- bodies

  /**
   * Push a profile straight out of its view: plan profiles go up, front ones
   * toward the front (+x), side ones to the left (+y). `at` is where the
   * drawing plane sits along that direction; `from` and `to` are measured from it.
   */
  extrude(profile: Profile, spec: { readonly on?: View; readonly at?: Length; readonly from?: Length; readonly to: Length } & BodyOptions): this {
    assertKnownOptions(spec, PART_EXTRUDE_OPTIONS, "PartBuilder.extrude");
    const on = spec.on ?? "plan";
    const axis = VIEW_AXIS[on];
    const at = spec.at === undefined ? 0 : mm(spec.at, "Plane position");
    const from = spec.from === undefined ? 0 : mm(spec.from, "From");
    const to = mm(spec.to, "To");
    // The side plane's normal points right (-y); "to the left" is negative along it.
    const [start, end] = on === "side" ? [neg(to), neg(from)] : [from, to];
    return this.#drawGeometry(() => {
      const base = this.base(spec, `Extrude (${on})`);
      const pr = this.profileOn(profile, axis, at, `${base.name} profile`);
      this.body({ kind: "extrude", ...base, profile: pr, start, end });
    });
  }

  /** `extrude` that removes material: openings, recesses, holes through a casing. */
  cut(profile: Profile, spec: { readonly on?: View; readonly at?: Length; readonly from?: Length; readonly to: Length } & Omit<BodyOptions, "cut" | "support">): this {
    assertKnownOptions(spec, PART_CUT_OPTIONS, "PartBuilder.cut");
    return this.extrude(profile, { ...spec, cut: true });
  }

  /** Turn a profile about a line in the same view (`axis` from one point to another): round bodies, domes, bells, nozzles. */
  revolve(profile: Profile, spec: { readonly on?: View; readonly at?: Length; readonly axis: readonly [readonly [Length, Length], readonly [Length, Length]]; readonly angle?: number; readonly startAngle?: number } & BodyOptions): this {
    assertKnownOptions(spec, PART_REVOLVE_OPTIONS, "PartBuilder.revolve");
    const on = spec.on ?? "front";
    const at = spec.at === undefined ? 0 : mm(spec.at, "Plane position");
    return this.#drawGeometry(() => {
      const base = this.base(spec, `Revolve (${on})`);
      const pr = this.profileOn(profile, VIEW_AXIS[on], at, `${base.name} profile`);
      const sketch = this.sketches[this.sketches.length - 1] as SketchDraft;
      const a = this.point(sketch, mm(spec.axis[0][0], "Axis"), mm(spec.axis[0][1], "Axis"));
      const b = this.point(sketch, mm(spec.axis[1][0], "Axis"), mm(spec.axis[1][1], "Axis"));
      const axisLine = this.line(sketch, a, b, true);
      const startAngle = spec.startAngle ?? 0;
      this.body({ kind: "revolve", ...base, profile: pr, axis: axisLine, startAngle, endAngle: startAngle + (spec.angle ?? 360) });
    });
  }

  /**
   * Carry a profile along a path of straights and bends (an elbow, an offset,
   * a coil return). The profile is drawn across the path where it starts, in
   * the coordinates of the plane square to that heading (plan +x heading: y
   * right, z up), centred on the path.
   */
  sweep(profile: Profile, path: SweepPath, opts: BodyOptions = {}): this {
    if (path.segments.length === 0) throw new PartBuildError("A sweep path needs at least one straight or bend.");
    const axis = VIEW_AXIS[path.on];
    const at = path.at === undefined ? 0 : fixed(path.at, "Path plane position");
    const frame = planeFrame(axis, at);
    return this.#drawGeometry(() => {
      const base = this.base(opts, `Sweep (${path.on})`);
      const s = this.sketchOn(this.plane(axis, at), `${base.name} path`);
      let u = fixed(path.start[0], "Path start");
      let v = fixed(path.start[1], "Path start");
      let dir: [number, number] = path.heading === "right" ? [1, 0] : path.heading === "left" ? [-1, 0] : path.heading === "up" ? [0, 1] : [0, -1];
      const startHeading = dir;
      let cur = this.point(s, u, v);
      const edges: string[] = [];
      for (const [i, seg] of path.segments.entries()) {
        if ("straight" in seg) {
          const L = fixed(seg.straight, `Path straight ${i + 1}`);
          if (!(L > 0)) throw new PartBuildError(`Path straight ${i + 1} has no length.`);
          u += dir[0] * L;
          v += dir[1] * L;
          const next = this.point(s, u, v);
          edges.push(this.line(s, cur, next));
          cur = next;
        } else {
          const r = fixed(seg.bend.radius, `Path bend ${i + 1} radius`);
          const ang = seg.bend.angle;
          if (!(r > 0) || !(ang > 0) || ang > 180) throw new PartBuildError(`Path bend ${i + 1} needs a radius and an angle between 0 and 180 degrees.`);
          const left = seg.bend.turn === "left";
          const n: [number, number] = left ? [-dir[1], dir[0]] : [dir[1], -dir[0]];
          const cu = u + n[0] * r;
          const cv = v + n[1] * r;
          const rad = ((left ? 1 : -1) * ang * Math.PI) / 180;
          const ru = u - cu;
          const rv = v - cv;
          u = cu + ru * Math.cos(rad) - rv * Math.sin(rad);
          v = cv + ru * Math.sin(rad) + rv * Math.cos(rad);
          dir = [dir[0] * Math.cos(rad) - dir[1] * Math.sin(rad), dir[0] * Math.sin(rad) + dir[1] * Math.cos(rad)];
          const next = this.point(s, u, v);
          const c = this.point(s, cu, cv);
          // Arcs run counter-clockwise from start to end as drawn; a right turn is drawn end to start.
          edges.push(left ? this.arc(s, c, cur, next) : this.arc(s, c, next, cur));
          cur = next;
        }
      }
      // The profile on the plane square to the start heading, through the start point.
      const p0 = fixedPoint(frame, fixed(path.start[0], "Path start"), fixed(path.start[1], "Path start"));
      const t = [frame.uAxis[0] * startHeading[0] + frame.vAxis[0] * startHeading[1], frame.uAxis[1] * startHeading[0] + frame.vAxis[1] * startHeading[1], frame.uAxis[2] * startHeading[0] + frame.vAxis[2] * startHeading[1]] as const;
      const profAxis: PlaneAxis = Math.abs(t[0]) > 0.5 ? "x" : Math.abs(t[1]) > 0.5 ? "y" : "z";
      const k = profAxis === "x" ? 0 : profAxis === "y" ? 1 : 2;
      const pf = planeFrame(profAxis, p0[k] ?? 0);
      const du = p0[0] * pf.uAxis[0] + p0[1] * pf.uAxis[1] + p0[2] * pf.uAxis[2];
      const dv = p0[0] * pf.vAxis[0] + p0[1] * pf.vAxis[1] + p0[2] * pf.vAxis[2];
      const pr = this.profileOn(profile, profAxis, Math.round((p0[k] ?? 0) * 1000) / 1000, `${base.name} profile`, Math.round(du * 1000) / 1000, Math.round(dv * 1000) / 1000);
      this.body({ kind: "sweep", ...base, profile: pr, path: { sketch: s.id, edges } });
    });
  }

  /**
   * A solid through two or more sections (a rectangle-to-round transition, a
   * hood, a cone): each section a profile on its own plane, in order.
   * Neighbouring sections with the same number of corners are joined corner
   * to corner, so a rectangle to a rectangle has four flat sides; others are
   * matched by distance round each outline.
   */
  loft(sections: readonly { readonly profile: Profile; readonly on?: View; readonly at: Length }[], opts: BodyOptions = {}): this {
    assertKnownOptions(opts, PART_BODY_OPTIONS, "PartBuilder.loft");
    if (sections.length < 2) throw new PartBuildError("A loft needs two or more sections.");
    return this.#drawGeometry(() => {
      const base = this.base(opts, "Loft");
      const ids = sections.map((sec, i) => {
        assertKnownOptions(sec, PART_LOFT_SECTION_OPTIONS, `PartBuilder.loft section ${i + 1}`);
        if (sec.profile.holes.length > 0) throw new PartBuildError(`Loft section ${i + 1} has holes; a section is one outline (cut the hole after).`);
        return this.profileOn(sec.profile, VIEW_AXIS[sec.on ?? "plan"], mm(sec.at, `Section ${i + 1} position`), `${base.name} section ${i + 1}`);
      });
      this.body({ kind: "loft", ...base, profiles: ids });
    });
  }

  /**
   * One smooth surface through rings of points, which follows the part's bodies
   * as they move and bends between them: a hose on an arm, a tarpaulin, an
   * animal's hide, a sleeve. Rings are drawn with every joint at 0. Each point
   * follows the nearest bodies unless its ring's `follow` or a region says
   * which. Points of two patches in the same place are one point, so a branch
   * grows out of a trunk. Give each patch, or some of its rings, a material.
   */
  skin(spec: PartSkinSpec): this {
    assertKnownOptions(spec, SKIN_OPTIONS, "PartBuilder.skin");
    const { patches, follow, regions, smooth, bothSides, ...opts } = spec;
    const point = ([x, y, z]: SkinPoint, what: string) => ({ x: mm(x, `${what} x`), y: mm(y, `${what} y`), z: mm(z, `${what} z`) });
    const followed = ({ follow: f, sharp }: SkinRingFollow) => ({ ...(f !== undefined ? { follow: typeof f === "string" ? { [f]: 1 } : Object.fromEntries(Object.entries(f).map(([id, w]) => [id, typeof w === "number" ? w : [...w]])) } : {}), ...(sharp ? { sharp } : {}) });
    const ring = (r: PartSkinRing, what: string) => {
      assertKnownOptions(r, SKIN_RING_OPTIONS, `PartBuilder.skin ${what}`);
      if ("points" in r) return { points: r.points.flatMap((p, i) => p.map((c) => hundredth(fixed(c, `${what} point ${i + 1}`)))), ...followed(r) };
      if (r.at === undefined) throw new PartBuildError(`PartBuilder.skin ${what} needs its points, or at and radius for a circle.`);
      return {
        at: point(r.at, what), radius: mm(r.radius, `${what} radius`),
        ...(r.across !== undefined ? { across: mm(r.across, `${what} across`) } : {}), ...(r.facing ? { facing: [...r.facing] as [number, number, number] } : {}), ...(r.toward ? { toward: [...r.toward] as [number, number, number] } : {}),
        ...followed(r),
      };
    };
    const span = ({ rings, points }: PartSkinSpan): { rings?: [number, number]; points?: [number, number] } => ({ ...(rings ? { rings: [rings[0], rings[1]] } : {}), ...(points ? { points: [points[0], points[1]] } : {}) });
    this.body({
      kind: "skin", ...this.base(opts, "Skin"), operation: "join",
      patches: patches.map(({ rings, materials, holes, ...patch }, p) => {
        assertKnownOptions(patch, SKIN_PATCH_OPTIONS, `PartBuilder.skin patch ${p + 1}`);
        return {
          ...patch, rings: rings.map((r, i) => ring(r, `patch ${p + 1} ring ${i + 1}`)),
          ...(materials ? { materials: materials.map((m) => ({ material: m.material, ...span(m) })) } : {}), ...(holes ? { holes: holes.map(span) } : {}),
        };
      }),
      ...(follow ? { follow: [...follow] } : {}),
      ...(regions && regions.length > 0 ? { regions: regions.map((r, i) => {
        assertKnownOptions(r, SKIN_REGION_OPTIONS, `PartBuilder.skin region ${i + 1}`);
        const what = `region ${i + 1}`;
        return { body: r.body, at: point(r.at, what), radius: isPoint(r.radius) ? [mm(r.radius[0], what), mm(r.radius[1], what), mm(r.radius[2], what)] as [Dim, Dim, Dim] : mm(r.radius, what), ...(r.strength !== undefined ? { strength: r.strength } : {}) };
      }) } : {}),
      ...(smooth !== undefined ? { smooth } : {}), ...(bothSides ? { bothSides } : {}),
    });
    return this;
  }

  /**
   * A character drawn in another program, on this part's bodies: `file` is one
   * of `parts.skinFiles`, and `bodies` says which body each of its bones goes
   * with. Draw nothing else for those bodies: give each a joint where its bone
   * turns (`file.bones`), then move them as any part moves.
   */
  skinFile(file: SkinFileRead, spec: PartSkinFileSpec): this {
    assertKnownOptions(spec, SKIN_FILE_OPTIONS, "PartBuilder.skinFile");
    const info = readSkinFiles.get(file);
    if (!info) throw new PartBuildError("PartBuilder.skinFile needs a file from parts.skinFiles(ctx), as it was read.");
    const { bodies, materials: named = {}, bothSides, ...opts } = spec;
    const wrong = Object.keys(named).filter((name) => !info.materials.some((m) => m.name === name));
    if (wrong.length > 0) throw new PartBuildError(`PartBuilder.skinFile: the file has no material ${wrong.map((n) => `"${n}"`).join(", ")}. Its materials are ${info.materials.map((m) => m.name).join(", ")}.`);
    const bones = bodiesOfBones(info.bones, bodies);
    const painted = filePaintings(info, this.materials.values(), (name) => Object.hasOwn(named, name));
    const materials = info.materials.map((m, i) => {
      if (Object.hasOwn(named, m.name)) return named[m.name] ?? "";
      const look = `${m.color}|${m.cutout !== undefined}`;
      const color = painted("picture", m.picture, look), normal = painted("normal", m.normal, look), shine = painted("shine", m.shine, look);
      const word = m.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "surface";
      return this.material({
        id: this.materials.has(`part.${word}`) ? `${word}_${i + 1}` : word, name: m.name, color: m.color, roughness: m.roughness, metalness: m.metalness,
        ...(m.opacity !== undefined ? { opacity: m.opacity } : {}),
        ...(color || normal || shine ? { fit: "wrap" as const, paint: { ...(color ? { color } : {}), ...(normal ? { normal } : {}), ...(shine ? { shine } : {}) } } : {}),
        ...(normal && m.normalScale !== undefined && m.normalScale !== 1 ? { relief: m.normalScale } : {}),
        ...(color && m.cutout !== undefined ? { cutout: m.cutout } : {}),
      });
    });
    this.body({ kind: "skin", ...this.base(opts, info.source.title), operation: "join", patches: [], surface: { fileId: file.fileId, contentHash: info.digest, bones, materials }, ...(bothSides ? { bothSides } : {}) });
    return this;
  }

  /**
   * A whole figure from a file that has its own movements: bodies, joints and
   * angles for the bones that move, dressed in its surface, with the
   * movements `motions` names as what it does while it stands, walks and so
   * on. It takes the part's one `mechanism` and its `avatar`. Name the bones
   * yourself with `skinFile` for anything else.
   */
  skinFigure(file: SkinFileRead, spec: PartSkinFigureSpec = {}): this {
    assertKnownOptions(spec, SKIN_FIGURE_OPTIONS, "PartBuilder.skinFigure");
    const info = readSkinFiles.get(file);
    if (!info) throw new PartBuildError("PartBuilder.skinFigure needs a file from parts.skinFiles(ctx), as it was read.");
    if (this.motion) throw new PartBuildError("PartBuilder.skinFigure makes the part's mechanism itself, and this part has one. Use PartBuilder.skinFile to dress it.");
    const { motions = {}, stride, head, bones = [], eyeHeight, hands, holds, layers, ...surface } = spec;
    const named = [...bones, ...(head === undefined ? [] : [head])];
    const lost = named.filter((name) => !info.bones.some((b) => b.name === name));
    if (lost.length > 0) throw new PartBuildError(`PartBuilder.skinFigure: the file has no bone ${lost.map((n) => `"${n}"`).join(", ")}. Its bones are ${info.bones.map((b) => b.name).join(", ")}.`);
    const plays = Object.entries(motions).flatMap(([when, name]) => {
      if (name === undefined) return [];
      const move = info.moves?.find((m) => m.name === name);
      if (!move) throw new PartBuildError(`PartBuilder.skinFigure: the file has no movement "${name}". ${info.moves?.length ? `Its movements are ${info.moves.map((m) => m.name).join(", ")}` : "It has none; move the part with skinFile, a mechanism and an avatar"}.`);
      return [{ when, move }];
    });
    const { joints, bodies, poses } = figureOf(info, plays.map((p) => p.move), named);
    // Set down anywhere, it stands as it does when it is still, not with its arms out as it was drawn.
    const rest = poses[Math.max(0, plays.findIndex((p) => p.when === "still"))]?.[0] ?? {};
    for (const { param, label, kind, least, most } of joints) {
      this.instanceParams.push({ name: param, label, kind: kind === "prismatic" ? "length" : "angle", default: rest[param] ?? 0, min: Math.floor(least - 45), max: Math.ceil(most + 45) });
    }
    const parts = joints.map(({ id, label }) => ({ id, name: label, features: [] as string[] }));
    const turns: Mechanism["joints"][number][] = joints.map(({ id, from, kind, at: [x, y, z], along, param }) => ({ kind, id: `${id}_joint`, name: id, parent: from, child: id, axis: { at: { x, y, z }, along }, value: { param } }));
    const headAt = info.bones.find((b) => b.name === head)?.at;
    const worn = { ...bodies };
    if (head !== undefined && headAt) {
      const [x, y, z] = headAt;
      for (const [id, name, param, most, along, by] of [["looks_aside", "Looks left and right", "look_aside", 70, "z", "look_aside"], ["looks_up", "Looks up and down", "look_up", 45, "y", "0 - look_up"]] as const) {
        this.instanceParams.push({ name: param, label: name, kind: "angle", default: 0, min: -most, max: most });
        parts.push({ id, name, features: [] });
        turns.push({ kind: "revolute", id: `${id}_joint`, name: id, parent: id === "looks_aside" ? (bodies[head] ?? "ground") : "looks_aside", child: id, axis: { at: { x, y, z }, along }, value: { formula: by } });
      }
      worn[head] = "looks_up";
    }
    this.mechanism({ bodies: parts, joints: turns, closures: [] });
    // What nothing moves stays with the part.
    for (const b of info.bones) if (b.parent < 0) worn[b.name] ??= "ground";
    this.skinFile(file, { ...surface, bodies: worn });
    const strideMm = stride === undefined ? undefined : fixed(stride, "Stride");
    this.avatar({ hands, holds, layers, ...(head === undefined ? {} : { look: "look_up", turn: "look_aside" }) });
    const eyeHeightMm = eyeHeight === undefined ? Math.min(4000, Math.max(100, Math.round(headAt ? headAt[2] + 0.55 * (info.bounds.max[2] - headAt[2]) : 0.93 * info.bounds.max[2]))) : fixed(eyeHeight, "Eye height");
    return this.behavior({
      ...this.behaviors.get(AVATAR_BEHAVIOR.kind), kind: AVATAR_BEHAVIOR.kind, eyeHeightMm,
      motions: plays.map(({ when, move }, n) => {
        const covers = when === "walk" || when === "crouch" ? (when === "walk" ? strideMm : undefined) ?? move.travelMm : 0;
        const list = poses[n] ?? [];
        // One that never changes is one position, held.
        const changes = list.some((p) => joints.some(({ param }) => Math.abs((p[param] ?? 0) - (list[0]?.[param] ?? 0)) > 0.5));
        return {
          when,
          poses: (changes ? list : list.slice(0, 1)).map((pose) => ({ values: Object.fromEntries(joints.flatMap(({ param }) => ((pose[param] ?? 0) === (rest[param] ?? 0) ? [] : [[param, pose[param] ?? 0]]))) })),
          ...(covers >= 50 ? { strideMm: covers } : { seconds: Math.min(60, Math.max(0.1, move.seconds)) }),
        };
      }),
    });
  }

  /** A box standing on the base, centred on the insertion point unless `at` (its centre on plan, and its base height) says otherwise. The first box is the part's envelope: faces for connectors are its faces. */
  box(size: { readonly length: Length; readonly width: Length; readonly height: Length }, at?: { readonly x?: Length; readonly y?: Length; readonly base?: Length } & BodyOptions): this {
    assertKnownOptions(size, PART_BOX_SIZE_OPTIONS, "PartBuilder.box");
    if (at !== undefined) assertKnownOptions(at, PART_BOX_AT_OPTIONS, "PartBuilder.box at");
    const L = mm(size.length, "Length");
    const W = mm(size.width, "Width");
    const H = mm(size.height, "Height");
    const base = at?.base === undefined ? 0 : mm(at.base, "Base");
    const x = at?.x === undefined ? 0 : mm(at.x, "x");
    const y = at?.y === undefined ? 0 : mm(at.y, "y");
    this.extrude(rectProfile(L, W, { center: [x, y] }), { ...bodyOpts(at), on: "plan", from: base, to: sum(base, H) });
    this.setEnvelope({ length: L, width: W, height: H, x, y, base });
    return this;
  }

  /** A cylinder along `axis` (default `"z"`, standing on the base). Accepts `length` or `height`, and either `base` (bottom elevation) or `z` (centre elevation). */
  cylinder(spec: { readonly diameter: Length; readonly length?: Length; readonly height?: Length; readonly axis?: "x" | "y" | "z" }, at?: { readonly x?: Length; readonly y?: Length; readonly z?: Length; readonly base?: Length } & BodyOptions): this {
    assertKnownOptions(spec, PART_CYLINDER_SPEC_OPTIONS, "PartBuilder.cylinder");
    if (at !== undefined) assertKnownOptions(at, PART_CYLINDER_AT_OPTIONS, "PartBuilder.cylinder at");
    if (at?.base !== undefined && at?.z !== undefined) {
      throw new PartBuildError("Cylinder takes either base (bottom elevation) or z (center elevation), not both.");
    }
    const axis = spec.axis ?? "z";
    if (axis !== "x" && axis !== "y" && axis !== "z") {
      throw new PartBuildError(`Cylinder axis must be "x", "y", or "z" (got ${describeInvalidValue(axis)}).`);
    }
    const rawLength = spec.length !== undefined ? spec.length : spec.height;
    if (rawLength === undefined) {
      throw new PartBuildError("Cylinder requires length (or height).");
    }
    const D = mm(spec.diameter, "Diameter");
    const L = mm(rawLength, spec.length !== undefined ? "Length" : "Height");
    const x = at?.x === undefined ? 0 : mm(at.x, "x");
    const y = at?.y === undefined ? 0 : mm(at.y, "y");
    const half = scaled(L, 0.5);
    const opts = bodyOpts(at);
    let zBase: Dim;
    if (at?.base !== undefined) {
      const baseVal = mm(at.base, "Base");
      zBase = baseVal;
      if (axis === "z") {
        this.extrude(circleProfile(D, { center: [x, y] }), { ...opts, on: "plan", from: baseVal, to: sum(baseVal, L) });
      } else {
        const zc = sum(baseVal, scaled(D, 0.5));
        if (axis === "x") this.extrude(circleProfile(D, { center: [y, zc] }), { ...opts, on: "front", from: sum(x, neg(half)), to: sum(x, half) });
        else this.extrude(circleProfile(D, { center: [x, zc] }), { ...opts, on: "side", from: sum(y, neg(half)), to: sum(y, half) });
      }
    } else {
      const zc = at?.z === undefined ? (axis === "z" ? half : scaled(D, 0.5)) : mm(at.z, "z");
      if (axis === "z") this.extrude(circleProfile(D, { center: [x, y] }), { ...opts, on: "plan", from: sum(zc, neg(half)), to: sum(zc, half) });
      else if (axis === "x") this.extrude(circleProfile(D, { center: [y, zc] }), { ...opts, on: "front", from: sum(x, neg(half)), to: sum(x, half) });
      else this.extrude(circleProfile(D, { center: [x, zc] }), { ...opts, on: "side", from: sum(y, neg(half)), to: sum(y, half) });
      zBase = sum(zc, neg(axis === "z" ? half : scaled(D, 0.5)));
    }
    this.setEnvelope(axis === "z" ? { length: D, width: D, height: L, x, y, base: zBase } : axis === "x" ? { length: L, width: D, height: D, x, y, base: zBase } : { length: D, width: L, height: D, x, y, base: zBase });
    return this;
  }

  /**
   * A taper along x between two rectangular openings (both width and height
   * change), centred on one axis unless `offset` moves the outlet (y, z): the
   * body between two openings of different sizes, its four sides flat.
   */
  transition(spec: { readonly length: Length; readonly fromWidth: Length; readonly toWidth: Length; readonly height?: Length; readonly fromHeight?: Length; readonly toHeight?: Length; readonly offset?: readonly [Length, Length] } & BodyOptions): this {
    assertKnownOptions(spec, PART_TRANSITION_OPTIONS, "PartBuilder.transition");
    const L = mm(spec.length, "Length");
    const W1 = mm(spec.fromWidth, "From width");
    const W2 = mm(spec.toWidth, "To width");
    const shared = spec.height === undefined ? undefined : mm(spec.height, "Height");
    const H1 = spec.fromHeight === undefined ? shared : mm(spec.fromHeight, "From height");
    const H2 = spec.toHeight === undefined ? shared : mm(spec.toHeight, "To height");
    if (H1 === undefined || H2 === undefined) throw new PartBuildError("A transition needs a height, or a from height and a to height.");
    const dy = spec.offset ? mm(spec.offset[0], "Outlet offset") : 0;
    const dz = spec.offset ? mm(spec.offset[1], "Outlet offset") : 0;
    const both = (a: Dim, b: Dim, f: (x: number, y: number) => number, formula: string): Dim => (typeof a === "number" && typeof b === "number" ? f(a, b) : { formula: `${formula}(${term(a)}, ${term(b)})` });
    const Hmax = both(H1, H2, Math.max, "max");
    const mid = scaled(Hmax, 0.5);
    const half = scaled(L, 0.5);
    this.loft(
      [
        { profile: rectProfile(W1, H1, { center: [0, mid] }), on: "front", at: neg(half) },
        { profile: rectProfile(W2, H2, { center: [dy, sum(mid, dz)] }), on: "front", at: half },
      ],
      bodyOpts(spec),
    );
    this.setEnvelope({ length: L, width: both(W1, W2, Math.max, "max"), height: Hmax, x: 0, y: 0, base: 0 });
    return this;
  }

  /** Repeat earlier bodies (by id, or "last") in a line or around an axis: fins, louvre blades, bolt circles, fan blades. */
  pattern(ids: readonly string[] | "last", spec: { readonly along: "x" | "y" | "z"; readonly count: number; readonly spacing: Length } | { readonly around: "x" | "y" | "z"; readonly count: number; readonly angle?: number; readonly center?: readonly [Length, Length, Length] }, opts: { readonly id?: string } = {}): this {
    const features = this.refs(ids);
    const id = opts.id ?? this.nextId("f");
    if (!Number.isInteger(spec.count) || spec.count < 1 || spec.count > 200) throw new PartBuildError("A pattern's count is a whole number from 1 to 200.");
    const arrangement: Extract<PartFeature2, { kind: "pattern" }>["arrangement"] =
      "along" in spec
        ? { kind: "linear", axis: spec.along, count: spec.count, spacing: mm(spec.spacing, "Spacing") }
        : { kind: "circular", axis: spec.around, count: spec.count, angle: spec.angle ?? 360, center: { x: spec.center ? mm(spec.center[0], "Centre") : 0, y: spec.center ? mm(spec.center[1], "Centre") : 0, z: spec.center ? mm(spec.center[2], "Centre") : 0 } };
    this.body({ kind: "pattern", id, name: "Pattern", features, arrangement });
    return this;
  }

  /** A mirrored copy of earlier bodies across the plane square to an axis (`at` along it; default the centre). */
  mirror(ids: readonly string[] | "last", spec: { readonly across: "x" | "y" | "z"; readonly at?: Length }, opts: { readonly id?: string } = {}): this {
    const features = this.refs(ids);
    return this.#drawGeometry(() => {
      const id = opts.id ?? this.nextId("f");
      this.body({ kind: "mirror", id, name: "Mirror", features, plane: this.plane(spec.across, spec.at === undefined ? 0 : mm(spec.at, "Mirror plane")) });
    });
  }

  private readonly refs = (ids: readonly string[] | "last"): string[] => {
    const list = ids === "last" ? this.lastIds : [...ids];
    if (list.length === 0) throw new PartBuildError("Name the bodies to repeat (their ids), or draw one first and say \"last\".");
    for (const r of list) if (!this.features.some((f) => f.id === r)) throw new PartBuildError(`There is no body ${r} to repeat.`);
    return list;
  };

  /**
   * A body from a vendor's glTF or OBJ file, pinned by its content hash: the
   * library file the host reads (sanitized and size-capped) and draws. `at`
   * is where the file's origin goes; `turn` turns it about z, degrees.
   */
  importBody(body: ImportedBodyRef, at: { readonly x?: Length; readonly y?: Length; readonly z?: Length; readonly turn?: number } = {}, opts: BodyOptions = {}): this {
    assertKnownOptions(at, PART_IMPORT_BODY_AT_OPTIONS, "PartBuilder.importBody at");
    assertKnownOptions(opts, PART_BODY_OPTIONS, "PartBuilder.importBody");
    const base = this.base(opts, `Imported ${body.format} body`);
    this.body({ kind: "imported", ...base, body, at: { x: at.x === undefined ? 0 : mm(at.x, "x"), y: at.y === undefined ? 0 : mm(at.y, "y"), z: at.z === undefined ? 0 : mm(at.z, "z") }, ...(at.turn !== undefined ? { rotationDeg: at.turn } : {}) });
    return this;
  }

  /**
   * Lines, shapes, fills, masks, and text drawings use instead of the solid at
   * some detail levels: a paper-scaled schematic symbol (`units: "paper"`,
   * `mask: true`), a coarse plan rectangle with an X, or a shaded emergency
   * indicator (`filled: true`). At a level with no symbol for the view,
   * drawings show the solid seen from that side.
   */
  symbol(
    levels: DetailLevel | readonly DetailLevel[],
    draw: {
      readonly shapes?: readonly Profile[];
      readonly lines?: readonly (readonly [readonly [Length, Length], readonly [Length, Length]])[];
      readonly texts?: readonly { readonly at: readonly [Length, Length]; readonly text: string; readonly heightMm?: number; readonly anchor?: "start" | "middle" | "end" }[];
      /** "model" (default) or "paper" (annotative paper mm, scaled automatically by the view's scale). */
      readonly units?: "model" | "paper";
      /** Minimum plotted paper span (mm) when `units` is "model": draws true physical size when larger, scales up uniformly around (0, 0) when zoomed out. */
      readonly minPaperMm?: number;
      readonly pen?: "thin" | "medium" | "wide" | "heavy";
      /** Solid black fill on closed shapes (e.g. half-switched or emergency indicators). */
      readonly filled?: boolean;
      /** Opaque white mask behind the symbol so background lines and wires never bleed through. */
      readonly mask?: boolean;
    },
    view: "plan" | "below" = "plan",
  ): this {
    assertKnownOptions(draw, PART_SYMBOL_DRAW_OPTIONS, "PartBuilder.symbol");
    const hasGeom = (draw.shapes?.length ?? 0) > 0 || (draw.lines?.length ?? 0) > 0;
    const hasTexts = (draw.texts?.length ?? 0) > 0;
    if (!hasGeom && !hasTexts) throw new PartBuildError("A symbol needs shapes, lines, or texts.");
    return this.#drawGeometry(() => {
      let sketchId: string | undefined;
      if (hasGeom) {
        const s = this.sketchOn("base", `${view} symbol`);
        for (const p of draw.shapes ?? []) {
          this.shape(s, p.outline, 0, 0);
          for (const h of p.holes) this.shape(s, h, 0, 0);
        }
        for (const [a, b] of draw.lines ?? []) this.line(s, this.point(s, mm(a[0], "Line"), mm(a[1], "Line")), this.point(s, mm(b[0], "Line"), mm(b[1], "Line")));
        sketchId = s.id;
      }
      const texts = draw.texts?.map((t) => ({
        at: [mm(t.at[0], "Symbol text x"), mm(t.at[1], "Symbol text y")] as [Dim, Dim],
        text: t.text,
        heightMm: t.heightMm ?? 1.8,
        ...(t.anchor !== undefined ? { anchor: t.anchor } : {}),
      }));
      this.symbols.push({
        id: this.nextId("sy"),
        name: `${view} symbol`,
        view,
        detailLevels: typeof levels === "string" ? [levels] : [...levels],
        ...(sketchId !== undefined ? { sketch: sketchId } : {}),
        ...(draw.units !== undefined ? { units: draw.units } : {}),
        ...(draw.minPaperMm !== undefined ? { minPaperMm: draw.minPaperMm } : {}),
        ...(draw.pen !== undefined ? { pen: draw.pen } : {}),
        ...(draw.filled ? { filled: true } : {}),
        ...(draw.mask ? { mask: true } : {}),
        ...(texts && texts.length > 0 ? { texts } : {}),
      });
    });
  }

  /**
   * Attach a registered symbol from `SYMBOL_POINT` (e.g. `"electrical.plan_gfci"`,
   * `"electrical.plan_switch"`, `"electrical.plan_occ_sensor"`) at the chosen
   * detail levels instead of drawing the solid.
   */
  symbolRef(levels: DetailLevel | readonly DetailLevel[], symbolId: string, view: "plan" | "below" = "plan"): this {
    if (!symbolId.trim()) throw new PartBuildError("A symbol reference needs a non-empty symbolId.");
    this.symbols.push({
      id: this.nextId("sy"),
      name: `${view} symbol (${symbolId})`,
      view,
      detailLevels: typeof levels === "string" ? [levels] : [...levels],
      symbolId,
    });
    return this;
  }

  /** Space kept clear in front of a face (service access, combustibles, working space, airflow); never solid. */
  clearance(zone: ClearanceSpec): this {
    assertKnownOptions(zone, PART_CLEARANCE_OPTIONS, "PartBuilder.clearance");
    if (!(CLEARANCE_FACES as readonly string[]).includes(zone.face)) throw new PartBuildError(`A clearance goes on a face: ${CLEARANCE_FACES.join(", ")}.`);
    let purpose = zone.purpose;
    if (purpose === "airflow") {
      const table = clearancePurposeTable();
      if (!table.has("airflow") && table.has("mechanical.airflow")) {
        purpose = "mechanical.airflow";
      }
    }
    this.clearances.push({
      id: zone.id,
      name: zone.name,
      purpose,
      face: zone.face,
      depth: mm(zone.depth, `${zone.name} depth`),
      ...(zone.width !== undefined ? { width: mm(zone.width, `${zone.name} width`) } : {}),
      ...(zone.height !== undefined ? { height: mm(zone.height, `${zone.name} height`) } : {}),
      ...(zone.offset !== undefined ? { offset: mm(zone.offset, `${zone.name} offset`) } : {}),
      ...(zone.fromFloor !== undefined ? { fromFloor: zone.fromFloor } : {}),
      ...(zone.depthFromFace !== undefined ? { depthFromFace: zone.depthFromFace } : {}),
      ...(zone.basis ? { basis: { ...zone.basis } } : {}),
      ...(zone.excludes !== undefined ? { excludes: zone.excludes } : {}),
      ...(zone.toStructure !== undefined ? { toStructure: zone.toStructure } : {}),
      ...(zone.endsAtSuspendedCeiling !== undefined ? { endsAtSuspendedCeiling: zone.endsAtSuspendedCeiling } : {}),
      ...(zone.cite !== undefined ? { cite: zone.cite } : {}),
    });
    return this;
  }

  // -------------------------------------------------------------- connectors

  /**
   * A connector on a face, pointing out of it. `of: "envelope"` (default):
   * the first box, cylinder or transition; `of: "body"`: the box around
   * everything built so far. Accepts `role` (`"source" | "load" | "passthrough"`)
   * and `openAsDesigned` (`true` for ports intentionally open to atmosphere/space).
   * Up to 96 physical ports per type. Assign a unique id and offset to each entry.
   */
  connector(face: Face, c: ConnectorOnFace, of: "envelope" | "body" = "envelope"): this {
    assertKnownOptions(c, PART_CONNECTOR_ON_FACE_OPTIONS, "PartBuilder.connector");
    const env = of === "body" ? this.bodyBox() : this.envelope;
    if (!env) throw new PartBuildError(of === "body" ? `Connector ${c.id} goes on a face of the part: draw a body first.` : `Connector ${c.id} goes on a face of the part: draw a box, cylinder or transition first.`);
    const [u, v] = c.offset ? [mm(c.offset[0], `${c.label} offset`), mm(c.offset[1], `${c.label} offset`)] : [0, 0];
    const midZ = sum(env.base, scaled(env.height, 0.5));
    const top = sum(env.base, env.height);
    const position: [Dim, Dim, Dim] =
      face === "top" ? [sum(env.x, u), sum(env.y, v), top]
      : face === "bottom" ? [sum(env.x, u), sum(env.y, v), env.base]
      : face === "front" ? [sum(env.x, scaled(env.length, 0.5)), sum(env.y, u), sum(midZ, v)]
      : face === "back" ? [sum(env.x, scaled(env.length, -0.5)), sum(env.y, u), sum(midZ, v)]
      : face === "left" ? [sum(env.x, u), sum(env.y, scaled(env.width, 0.5)), sum(midZ, v)]
      : [sum(env.x, u), sum(env.y, scaled(env.width, -0.5)), sum(midZ, v)];
    this.addConnector(c, position, face);
    return this;
  }

  /**
   * A connector at an exact point of the part (its local frame: x to the front,
   * y to the left, z up). Set `facing` to a face or outward XYZ vector. Accepts `role`
   * (`"source" | "load" | "passthrough"`) and `openAsDesigned`.
   */
  connectorAt(c: ConnectorAtSpec): this {
    assertKnownOptions(c, PART_CONNECTOR_AT_OPTIONS, "PartBuilder.connectorAt");
    this.addConnector(c, [mm(c.at[0], `${c.label} x`), mm(c.at[1], `${c.label} y`), mm(c.at[2], `${c.label} z`)], c.facing);
    return this;
  }

  private readonly addConnector = (c: Omit<ConnectorOnFace, "offset">, position: [Dim, Dim, Dim], facing: ConnectorAtSpec["facing"]): void => {
    this.connectors.push(connectorOf(c, position, facing));
  };

  /** The box around every body built so far, at this size (numbers). */
  private readonly bodyBox = (): NonNullable<PartBuilder["envelope"]> | null => {
    if (this.features.length === 0) return null;
    const b = localBounds(resolveGeometry(this.draftWith([])));
    if (!Number.isFinite(b.min[0])) return null;
    const r = (n: number) => Math.round(n * 1000) / 1000;
    return { length: r(b.max[0] - b.min[0]), width: r(b.max[1] - b.min[1]), height: r(b.max[2] - b.min[2]), x: r((b.min[0] + b.max[0]) / 2), y: r((b.min[1] + b.max[1]) / 2), base: r(b.min[2]) };
  };

  // -------------------------------------------------------------- finish

  /**
   * Adds annotative or model-space 2D plan symbol primitives directly to the
   * part type (`circle`, `rect`, `line`, `arc`, `polyline`, `text`), with full
   * support for `units: "paper"`, `minPaperMm`, `fill: "mask" | "solid"`,
   * `when` parameter conditions, `mask: true` text wipeouts, and `upright` /
   * `uprightOffset` wall-safe orientation.
   *
   * Ergonomic normalizations:
   * - `polyline` omits `closed` → defaults to `false`.
   * - `rect` with `{ min: [x1, y1], max: [x2, y2] }` → normalized to `center` + `size`.
   */
  planSymbol(primitives: readonly PlanSymbolPrimitive[]): this {
    for (const p of primitives) this.planSymbols.push(normalizePlanSymbolPrimitive(p));
    return this;
  }

  /**
   * The kernel's part-type definition, checked with the kernel's schema and
   * part rules (the words a save would refuse with). Connector placement
   * warnings come back beside it, as the part editor shows them.
   */
  build(): PartTypeDefinition {
    return this.check().definition;
  }

  /**
   * How much of each part limit this part uses so far, and what is left:
   * sketches, profiles, features and drawing planes, the most corners of
   * one polygon and the most edges of one outline. `tightest` names the
   * limit with the least room left.
   */
  headroom(): PartHeadroom {
    const loops = this.profiles.flatMap((p) => [p.outer, ...(p.holes ?? [])]);
    const used: Record<PartLimit, number> = {
      sketches: this.sketches.length,
      profiles: this.profiles.length,
      features: this.features.length,
      planes: this.planes.length,
      polygonCorners: this.mostCorners,
      loopEdges: loops.reduce((most, l) => Math.max(most, l.edges.length), 0),
    };
    const limits = (Object.keys(PART_LIMITS) as PartLimit[]).map((limit) => ({ limit, used: used[limit], cap: PART_LIMITS[limit], left: PART_LIMITS[limit] - used[limit] }));
    const tightest = limits.reduce((a, b) => (b.left / b.cap < a.left / a.cap ? b : a));
    return {
      limits,
      tightest: tightest.limit,
      summary: `${limits.map((l) => `${PART_LIMIT_WORDS[l.limit]} ${l.used} of ${l.cap}`).join(", ")}; least room: ${PART_LIMIT_WORDS[tightest.limit]} (${tightest.left} left).`,
    };
  }

  /** `build` plus the kernel's connector placement warnings (a part that has them still saves) and the part's headroom. */
  check(): { readonly definition: PartTypeDefinition; readonly warnings: readonly string[]; readonly headroom: PartHeadroom } {
    const raw = this.draft();
    const parsed = partTypeDefinitionSchema.safeParse(raw);
    if (!parsed.success) throw new PartBuildError(`${this.name} ${this.start.type}: ${formatPartZodIssues(raw, parsed.error.issues)}.`);
    const clash = parsed.data.model && sizeNameCollision(parsed.data.model.types);
    if (clash) throw new PartBuildError(clash);
    const issue = partTypeIssues(parsed.data)[0] ?? partConnectorServiceProblems(parsed.data)[0];
    if (issue) throw new PartBuildError(`${this.name} ${this.start.type}: ${issue.message}`);
    return { definition: parsed.data, warnings: partConnectorWarnings(parsed.data), headroom: this.headroom() };
  }

  /** The definition as built so far, unchecked (what `check` hands the kernel). */
  draft(): PartTypeDefinition {
    return this.draftWith(this.connectors);
  }

  private readonly draftWith = (connectors: readonly PartConnector[]): PartTypeDefinition => {
    const model: PartModel2 = {
      schema: 2,
      id: slug(this.name),
      referencePlanes: [...this.planes],
      sketches: this.sketches.map((s) => ({ id: s.id, name: s.name, plane: s.plane, points: [...s.points], entities: [...s.entities], constraints: [...s.constraints] })),
      profiles: [...this.profiles],
      features: [...this.features],
      symbols: [...this.symbols],
      planDisplay: this.start.planDisplay ?? (this.symbols.some((s) => s.view === "plan") || this.planSymbols.length > 0 ? "symbol" : "model"),
      types: this.start.sizes?.map(row => ({ ...row, values: { ...row.values } })) ?? [],
    };
    const assembly = this.start.assembly;
    return partDefinition(this.name, {
      ...(assembly?.sections ? { sections: assembly.sections } : {}),
      ...(assembly?.sectionLinks ? { sectionLinks: assembly.sectionLinks } : {}),
      ...(assembly?.schematic ? { schematic: assembly.schematic } : {}),
      ...(assembly?.curves || this.tableCurves ? { curves: { ...assembly?.curves, ...this.tableCurves } } : {}),
      ...(assembly?.scheduleKey !== undefined ? { scheduleKey: assembly.scheduleKey } : {}),
      ...(this.start.visualAsset ? { visualAsset: this.start.visualAsset } : {}),
      typeName: this.start.type,
      ...(this.start.typeMark !== undefined ? { typeMark: this.start.typeMark } : {}),
      category: this.start.category,
      ...(this.start.description ? { description: this.start.description } : {}),
      ...(this.start.hosting ? { hosting: this.start.hosting } : {}),
      typeParams: this.typeParams,
      typeValues: this.typeValues,
      instanceParams: [...this.instanceParams],
      connectors: this.terminal ? connectors.map((c) => (c.domain === "duct" && c.flow === undefined && !c.openAsDesigned ? { ...c, flow: { param: TERMINAL_AIRFLOW } } : c)) : [...connectors],
      geometry: [],
      symbol: [...this.planSymbols],
      tagFields: [...(this.start.tagFields ?? (this.terminal ? ["mark", TERMINAL_AIRFLOW] : ["mark", "type_name"]))],
      source: { kind: "script" },
      ...(this.features.length > 0 || this.motion ? { model: this.motion ? { ...model, ...this.motion, schema: 3 } : model } : {}),
      ...(this.clearances.length > 0 ? { clearances: [...this.clearances] } : {}),
      ...(this.positions.length > 0 ? { positions: [...this.positions] } : {}),
      ...(this.interactions ? { interactions: [...this.interactions] } : {}),
      ...(this.behaviors.size > 0 ? { behaviors: [...this.behaviors.values()] } : {}),
      ...(this.materials.size > 0 ? { materials: [...this.materials.values()] } : {}),
      ...(this.datumFrames.length > 0 ? { datumFrames: [...this.datumFrames] } : {}),
    });
  };
}

interface ZodLikeIssue {
  readonly code?: string;
  readonly path: readonly PropertyKey[];
  readonly message: string;
  readonly errors?: readonly (readonly ZodLikeIssue[])[];
}

function valueAtPath(root: unknown, path: readonly PropertyKey[]): { readonly found: boolean; readonly value: unknown } {
  let cur: unknown = root;
  for (const seg of path) {
    if (cur === null || cur === undefined || typeof cur !== "object") return { found: false, value: undefined };
    if (Array.isArray(cur) && typeof seg === "number") {
      if (seg < 0 || seg >= cur.length) return { found: false, value: undefined };
      cur = cur[seg];
    } else if (typeof seg === "string" || typeof seg === "number") {
      const rec = cur as Record<string, unknown>;
      const key = String(seg);
      if (!(key in rec)) return { found: false, value: undefined };
      cur = rec[key];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: cur };
}

function formatScalarGot(val: unknown): string | null {
  if (val === undefined) return "undefined";
  if (val === null) return "null";
  if (typeof val === "string") return JSON.stringify(val.length > 40 ? `${val.slice(0, 37)}...` : val);
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return null;
}

function expandZodIssue(raw: PartTypeDefinition, issue: ZodLikeIssue): readonly { readonly path: readonly PropertyKey[]; readonly message: string }[] {
  // PartBuilder emits schema 2; parse directly against partModelSchema2 so nested paths replace bare "model Invalid input".
  if (issue.path.length === 1 && issue.path[0] === "model" && raw.model && "schema" in raw.model && raw.model.schema === 2) {
    const v2 = partModelSchema2.safeParse(raw.model);
    if (!v2.success && v2.error.issues.length > 0) {
      return v2.error.issues.flatMap((nested) =>
        expandZodIssue(raw, {
          code: nested.code,
          path: ["model", ...nested.path],
          message: nested.message,
          ...("errors" in nested && Array.isArray(nested.errors) ? { errors: nested.errors as readonly (readonly ZodLikeIssue[])[] } : {}),
        }),
      );
    }
  }
  if (issue.code === "invalid_union" && Array.isArray(issue.errors) && issue.errors.length > 0) {
    const nonEmpty: readonly (readonly ZodLikeIssue[])[] = issue.errors.filter((branch: readonly ZodLikeIssue[]) => branch.length > 0);
    if (nonEmpty.length > 0) {
      const best = nonEmpty.reduce((a: readonly ZodLikeIssue[], b: readonly ZodLikeIssue[]) => {
        const maxA = Math.max(...a.map((x: ZodLikeIssue) => x.path.length));
        const maxB = Math.max(...b.map((x: ZodLikeIssue) => x.path.length));
        if (maxB !== maxA) return maxB > maxA ? b : a;
        return b.length < a.length ? b : a;
      });
      if (best.some((x: ZodLikeIssue) => x.path.length > 0)) {
        return best.map((nested: ZodLikeIssue) => ({
          path: [...issue.path, ...nested.path],
          message: nested.message,
        }));
      }
      return [{ path: issue.path, message: best[0]?.message ?? issue.message }];
    }
  }
  return [{ path: issue.path, message: issue.message }];
}

function formatPartZodIssues(raw: PartTypeDefinition, issues: readonly ZodLikeIssue[]): string {
  const expanded = issues.flatMap((i) => expandZodIssue(raw, i));
  return expanded
    .slice(0, 3)
    .map((i) => {
      const pathStr = i.path.map(String).join(".") || "(top)";
      const lookup = valueAtPath(raw, i.path);
      const got = lookup.found ? formatScalarGot(lookup.value) : null;
      return got !== null ? `${pathStr} (got ${got}): ${i.message}` : `${pathStr}: ${i.message}`;
    })
    .join("; ");
}

function fixedPoint(frame: ReturnType<typeof planeFrame>, u: number, v: number): [number, number, number] {
  return [frame.origin[0] + frame.uAxis[0] * u + frame.vAxis[0] * v, frame.origin[1] + frame.uAxis[1] * u + frame.vAxis[1] * v, frame.origin[2] + frame.uAxis[2] * u + frame.vAxis[2] * v];
}

export type { InteractionGrip } from "@permitzip/bim-kernel";
export type { TypeChangeImpact, TypeChangeImpactSpec, TypeChangeInstance, TypeChangeValue } from "@permitzip/bim-kernel";

const LEAD_TIME_OPTIONS = knownOptionKeys<LeadTimeInput>({ weeks: true, source: true, basis: true });
const PRODUCT_SELECTION_OPTIONS = knownOptionKeys<ProductSelectionInput>({ state: true });
const TYPE_CHANGE_IMPACT_OPTIONS = knownOptionKeys<TypeChangeImpactSpec>({ typeId: true, values: true });

export interface PartTypeReloadSpec {
  readonly typeId: string;
  readonly partId: string;
  readonly replacement: PartTypeDefinition;
}


export interface RegisteredSystemKind {
  /** Exact systemKind id to pass on connectors and routes (e.g. `"supply_air"`, `"domestic_cold_water"`, `"compressed_air"`, `"other"`). */
  readonly id: string;
  readonly label: string;
  /** Connector domain this service carries on (`"duct"`, `"pipe"`, `"electrical"`, …). */
  readonly domain: string;
  readonly discipline: string;
  /** Default repeating inline schematic code along single-line runs (e.g. `"CW"`, `"CA"`, `"VAC"`), or null. */
  readonly lineCode: string | null;
}

const UNIT_AIR_PATH_OPTIONS = knownOptionKeys<UnitAirPathSpec>({ fan: true, economizer: true, economizerHighLimitF: true, economizerHighLimitBtuLb: true, damperActuators: true, relief: true, filterMerv: true, coolingStages: true, reheat: true, heat: true, smokeDetectors: true, connectors: true });

/** Where a pipe joins a sprinkler head or other fire protection outlet, for `parts.addFpInlet`. */
export interface FpInletSpec {
  readonly kind: FpDeviceKind;
  /** The end of the head's thread, in the part's own frame (x front, y left, z up). */
  readonly at: readonly [Measure, Measure, Measure];
  /** The way the inlet looks, toward its pipe: `"top"` for a pendent, `"bottom"` for an upright. */
  readonly facing: ConnectorAtSpec["facing"];
  /** The inlet's nominal pipe size. */
  readonly size: Measure;
  /** Default `"fire_protection_wet"`. */
  readonly service?: "fire_protection_wet" | "fire_protection_dry";
  /** The chosen head's own ratings. Left out, they stay unknown. */
  readonly k?: Measure;
  readonly minPressure?: Measure;
}
const FP_INLET_OPTIONS = knownOptionKeys<FpInletSpec>({ kind: true, at: true, facing: true, size: true, service: true, k: true, minPressure: true });

export const parts = {
  /** Declare a single-inlet FP outlet, leaving any missing rating unknown. */
  fpDeviceType(base: PartTypeDefinition, kind: FpDeviceKind, k?: Measure, pressure?: Measure): PartTypeDefinition {
    return fpDeviceType(base, kind, k, pressure);
  },
  /**
   * Gives a sprinkler head type that has no ports its fire protection inlet, so a branch can end on it and the wet
   * reads count it. Heads already placed keep their id, mark, place and values. The type is named by id, family and
   * type name, or a placed head's id or mark. Refused: a type that has a port already, or one that isn't a pipe
   * accessory; change those heads to a library type with `equipment.changeType`.
   */
  addFpInlet(ctx: ScriptContext, partTypeRef: string, spec: FpInletSpec): { readonly typeId: string } {
    assertKnownOptions(spec, FP_INLET_OPTIONS, "parts.addFpInlet");
    const inlet = connectorOf(
      { id: "inlet", label: spec.kind === "sprinkler" ? "Sprinkler inlet" : "Inlet", domain: "pipe", systemKind: spec.service ?? "fire_protection_wet", flowDirection: "in", role: "load", shape: "round", diameter: spec.size, endType: "plumbing_gas.threaded" },
      [mm(spec.at[0], "Inlet x"), mm(spec.at[1], "Inlet y"), mm(spec.at[2], "Inlet z")], spec.facing);
    const { typeId, definition } = onWorking(ctx, "parts.addFpInlet", (model) => {
      let type;
      try {
        type = partTypeAt(model, partTypeRef);
      } catch (err) {
        throw new ScriptRunError(`parts.addFpInlet: ${err instanceof Error ? err.message : String(err)}`);
      }
      const d = type.definition;
      if (d.category !== "pipe_accessory") throw new ScriptRunError(`parts.addFpInlet: ${d.familyName} is stored as ${d.category}, and the wet reads count only pipe accessories. Change these heads to a library head with equipment.changeType.`);
      if (d.connectors.length > 0) throw new ScriptRunError(`parts.addFpInlet: ${d.familyName} already has a port (${d.connectors.map((c) => c.id).join(", ")}), and this helper never changes one. Declare its ratings with parts.fpDeviceType, or change these heads to a library head with equipment.changeType.`);
      return { typeId: type.id, definition: fpDeviceType({ ...d, connectors: [inlet] }, spec.kind, spec.k, spec.minPressure) };
    });
    ctx.edit({ type: "save_part_types", label: `Add an inlet to ${definition.familyName} ${definition.typeName}`, preserveInstanceParams: true, types: [{ typeId, definition }] });
    return { typeId };
  },
  previewParameterDefinitions,
  /**
   * How a walker's hand will take hold of a part when they use it from there:
   * the body it moves with, and the grip in the part's own frame
   * (millimetres). It is the interaction's own `grip`, or the one worked out
   * from the shape of the body that moves. Null: nothing it moves can be held.
   */
  grip(definition: PartTypeDefinition, spec: PartGripQuery): InteractionGrip | null {
    assertKnownOptions(spec, PART_GRIP_QUERY, "parts.grip");
    const all = partInteractions(definition);
    const interaction = all.find((i) => i.id === spec.interaction);
    if (!interaction) throw new ScriptRunError(`parts.grip: ${definition.typeName} has no interaction "${spec.interaction}". It has ${all.map((i) => i.id).join(", ") || "none"}.`);
    const states = interaction.states ?? [];
    const { level } = interaction;
    if (spec.turn !== undefined && !level) throw new ScriptRunError(`parts.grip: "${spec.interaction}" goes round its states, so it takes no "turn".`);
    if (level && spec.from !== undefined && !(typeof spec.from === "number" && spec.from >= level.min && spec.from <= level.max)) throw new ScriptRunError(`parts.grip: "${spec.interaction}" turns from ${level.min} to ${level.max}, so "from" is a number between them.`);
    // Where a walk finds it: a level is the part's own value before it is the level's start.
    const from = typeof spec.from === "number" && level ? spec.from : spec.from === undefined ? (level ? useRest({ definition, values: {} }, interaction) : 0) : states.findIndex((s) => s.name === spec.from);
    if (!level && from < 0) throw new ScriptRunError(`parts.grip: "${spec.interaction}" has no state "${spec.from}". It has ${states.map((s) => s.name).join(", ")}.`);
    const fixed = (v: Measure | number): number => {
      const dim = mm(v, "parts.grip: a point's x, y or z");
      if (typeof dim !== "number") throw new ScriptRunError("parts.grip: a point is three lengths, not parameters.");
      return dim;
    };
    const point = (p: PartGripQuery["eye"]) => [fixed(p[0]), fixed(p[1]), fixed(p[2])] as const;
    return interactionGrip(definition, useValues(interaction, from), interaction, { at: from, turn: spec.turn === "down" ? -1 : 1, eye: point(spec.eye), ...(spec.facing ? { facing: point(spec.facing) } : {}) });
  },
  /**
   * A packaged unit's air path for `parts.part(name, { …, assembly })`: outdoor
   * air hood and damper, return air, relief, economizer mixing box, filter, DX
   * coil, reheat coil, electric or gas heat, fan and duct smoke detectors, in
   * the order the air meets them. An `hvac_system_schematic` draws the unit's
   * cutaway from it, with the air states kept by `mechanical.selectUnit`
   * (`saveToUnit`). List only what the submitted unit has.
   */
  unitAirPath(spec: UnitAirPathSpec): UnitAirPath {
    assertKnownOptions(spec, UNIT_AIR_PATH_OPTIONS, "parts.unitAirPath");
    return unitAirPath(spec);
  },
  /**
   * The exact registered `systemKind` IDs the active model/pack set accepts on
   * connectors and routes (`"supply_air"`, `"domestic_cold_water"`,
   * `"compressed_air"`, `"vacuum"`, `"process_water"`, `"other"`, …),
   * including "mechanical.transfer_air" for room-to-room ducts,
   * optionally filtered by connector domain (`"duct"`, `"pipe"`, `"electrical"`).
   */
  systemKinds(domain?: string): readonly RegisteredSystemKind[] {
    const reg = activeServiceRegistry();
    const codes = new Map<string, string>();
    for (const row of activePackSet().items(SERVICE_LINE_CODE_POINT)) {
      if (row.lineCode.length > 0 && !codes.has(row.serviceId)) codes.set(row.serviceId, row.lineCode);
    }
    const want = domain?.trim().toLowerCase();
    if (reg.rows.length <= BUILTIN_SERVICES.length) {
      return BUILTIN_SYSTEM_KIND_IDS.map((id) => ({
        id,
        label: rawServiceLabel(id),
        domain: "pipe",
        discipline: "mechanical",
        lineCode: codes.get(id) ?? null,
      }));
    }
    return reg.systemKindIds
      .map((id) => reg.byId.get(id))
      .filter((row): row is NonNullable<typeof row> => Boolean(row))
      .filter((row) => !want || row.connector.toLowerCase() === want || row.id === "other")
      .map((row) => ({
        id: row.id,
        label: row.label,
        domain: row.connector,
        discipline: row.discipline,
        lineCode: codes.get(row.id) ?? (row.lineCode && row.lineCode.length > 0 ? row.lineCode : null),
      }));
  },
  /** Inspect one selected instance before an existing save_part_types replacement. Never stages it. */
  previewTypeReload(ctx: ScriptContext, spec: PartTypeReloadSpec): PartReloadImpact {
    return onWorking(ctx, "parts.previewTypeReload", (model) => {
      const replacement = partTypeDefinitionSchema.safeParse(spec.replacement);
      if (!replacement.success) return { scope: "selected_instance", status: "not_checked", modelId: model.modelId, revision: model.revision,
        typeId: spec.typeId, partId: spec.partId, reason: "The replacement does not read as a native part definition." };
      return previewPartReloadImpact(model, spec.typeId, spec.partId, replacement.data);
    });
  },
  /**
   * Before changing a part type's values: every placed part of the type, with the parameters and
   * connector flows, voltages and sizes each would read differently, and the parts that
   * would read the same. Stages nothing.
   */
  typeChangeImpact(ctx: ScriptContext, spec: TypeChangeImpactSpec): TypeChangeImpact {
    assertKnownOptions(spec, TYPE_CHANGE_IMPACT_OPTIONS, "parts.typeChangeImpact");
    // Every placed part of the type, or the report would understate what the change reaches.
    const slice = sliceOf(ctx);
    if (slice && !slice.complete && !sliceHoldsAll(slice, "part")) {
      throw new ScriptReadError('parts.typeChangeImpact lists every placed part of the type, but this script reads only some parts. Add "part" to reads.kinds (or set reads.all) and run it again.');
    }
    return onWorking(ctx, "parts.typeChangeImpact", (model) => previewTypeChangeImpact(model, spec, "parts.typeChangeImpact"));
  },
  /** Search the starter library across disciplines, keeping literal matches ahead of the word fallback. */
  starterTypes(ctx: ScriptContext, words?: string): readonly LibraryEntry[] {
    const key = words?.trim().toLowerCase();
    return onWorking(ctx, "parts.starterTypes", () => {
      const entries = builtinPartTypes();
      if (!key) return entries.slice();
      const label = ({ id, definition: d }: LibraryEntry) => `${id} ${d.familyName} ${d.typeName} ${d.category}`.toLowerCase();
      const literal = entries.filter((entry) => label(entry).includes(key));
      // A missing catalog id must not silently select a different version.
      if (literal.length || /[:@]/.test(key)) return literal;
      const wordsIn = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      const terms = wordsIn(key).map((word) => [word, word.length > 3 ? word.replace(/(ch|sh|ss|x|z)es$|s$/, "$1") : word] as const);
      if (!terms.length) return [];
      return entries.filter((entry) => {
        const { hosting = entry.hosting, typeValues } = entry.definition;
        const text = Object.values(typeValues).filter((v) => typeof v === "string").join(" ");
        const tokens = new Set(wordsIn(`${label(entry)} ${hosting ?? ""} ${text}`));
        return terms.every(([word, singular]) => tokens.has(word) || tokens.has(singular));
      });
    });
  },
  /**
   * Upgrade stale built-in `part_type` definitions pinned in an existing model to
   * the current library symbols and missing wall hosting (`mode: "symbols"`, default) or full definitions
   * (`mode: "full"`), as one atomic edit. Returns the refreshed types.
   */
  refreshBuiltins(ctx: ScriptContext, opts: RefreshBuiltinPartTypesOptions = {}): RefreshBuiltinPartTypesResult["updated"] {
    const res = onWorking(ctx, "parts.refreshBuiltins", (model) => refreshBuiltinPartTypes(model, opts));
    if (res.command) ctx.edit(res.command);
    return res.updated;
  },
  /**
   * Adds the ports a part type lacks: a roof drain with no storm outlet, a water heater with only power.
   * The type is named by id, family and type name, or a placed part's id or mark. Its geometry, values and
   * every port it has stay as they are, and each part already placed gets the new ports where it stands, so
   * a route can end on them. Positions are in the part's own frame, as `PartBuilder.connectorAt` takes them.
   * Refused: a port id the type already has, two alike in one call, or a port the model can't store.
   * For a library type an old model holds without its ports, `parts.refreshBuiltins(ctx, { mode: "full" })`
   * brings the library's own instead. Returns the type and its port ids.
   */
  addConnectors(ctx: ScriptContext, partTypeRef: string, connectors: readonly ConnectorAtSpec[]): { readonly typeId: string; readonly connectors: readonly string[] } {
    if (connectors.length === 0) throw new ScriptRunError("parts.addConnectors needs at least one connector.");
    const added = connectors.map((c) => {
      assertKnownOptions(c, PART_CONNECTOR_AT_OPTIONS, "parts.addConnectors");
      return connectorOf(c, [mm(c.at[0], `${c.label} x`), mm(c.at[1], `${c.label} y`), mm(c.at[2], `${c.label} z`)], c.facing);
    });
    const { typeId, definition } = onWorking(ctx, "parts.addConnectors", (model) => {
      let type;
      try {
        type = partTypeAt(model, partTypeRef);
      } catch (err) {
        throw new ScriptRunError(`parts.addConnectors: ${err instanceof Error ? err.message : String(err)}`);
      }
      const taken = new Set(type.definition.connectors.map((c) => c.id));
      for (const c of added) {
        if (taken.has(c.id)) throw new ScriptRunError(`parts.addConnectors: ${type.definition.familyName} already has a port "${c.id}" (its ports: ${[...taken].join(", ")}). Give the new port another id; this helper never changes a port.`);
        taken.add(c.id);
      }
      return { typeId: type.id, definition: { ...type.definition, connectors: [...type.definition.connectors, ...added] } };
    });
    ctx.edit({ type: "save_part_types", label: `Add ${added.length === 1 ? "a port" : `${added.length} ports`} to ${definition.familyName} ${definition.typeName}`, preserveInstanceParams: true, types: [{ typeId, definition }] });
    return { typeId, connectors: definition.connectors.map((c) => c.id) };
  },
  /**
   * Replaces the 2D plan symbol (`definition.symbol`) on an existing `part_type` in the model
   * (resolved by part-type id, family/type name, or a placed part's id/mark).
   * Preserves all 3D geometry, connectors, parameters, and placed instances, and automatically
   * updates every floor plan AND every Live Legend on every sheet.
   *
   * Three symbol-sizing modes (matching Revit/ArchiCAD conventions):
   * - True-to-scale (`units: "model"`, no `minPaperMm`): large equipment / 2×4 fixtures drawn 1:1.
   * - Annotative (`units: "paper"`): receptacles, switches, small devices plotted at constant paper mm.
   * - Hybrid floor (`units: "model"` + `minPaperMm`): mid-sized meters/valves plotted 1:1 at 1/4" and
   *   uniformly floored (geometry + embedded text together) at 1/8" or smaller scales.
   */
  /**
   * Stores a lead time on a part type already in the model: weeks from order to delivery, where the figure
   * came from, and optionally its basis rung. A lead time with no source is refused: none is guessed.
   * Geometry, connectors and every other value are kept; `schedule.billOfMaterials` and the bill of
   * materials schedule read it back. One undo step.
   */
  setLeadTime(ctx: ScriptContext, partTypeRef: string, input: LeadTimeInput): { readonly typeId: string } {
    assertKnownOptions(input, LEAD_TIME_OPTIONS, "parts.setLeadTime");
    const resolved = onWorking(ctx, "parts.setLeadTime", (model) => {
      let pt;
      try {
        pt = partTypeAt(model, partTypeRef);
      } catch (err) {
        throw new ScriptRunError(`parts.setLeadTime: ${err instanceof Error ? err.message : String(err)}`);
      }
      try {
        return { typeId: pt.id, definition: withLeadTime(pt.definition, input) };
      } catch (err) {
        throw new ScriptRunError(`parts.setLeadTime: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    ctx.edit({ type: "save_part_types", label: `Set the lead time of ${resolved.definition.familyName} ${resolved.definition.typeName}`, types: [{ typeId: resolved.typeId, definition: resolved.definition }] });
    return { typeId: resolved.typeId };
  },
  /**
   * Stores an explicit product selection state on a part type already in the model (`"allowance"` or `"generic"`).
   * Marking `"allowance"` distinguishes an allowance item from an unselected generic item in the bill of materials,
   * long-lead timeline and their live schedules without fabricating a manufacturer or model; refused when the type
   * already names a manufacturer or model. Geometry, connectors and every other value are kept. One undo step.
   */
  setProductSelection(ctx: ScriptContext, partTypeRef: string, input: ProductSelectionInput): { readonly typeId: string } {
    assertKnownOptions(input, PRODUCT_SELECTION_OPTIONS, "parts.setProductSelection");
    const resolved = onWorking(ctx, "parts.setProductSelection", (model) => {
      let pt;
      try {
        pt = partTypeAt(model, partTypeRef);
      } catch (err) {
        throw new ScriptRunError(`parts.setProductSelection: ${err instanceof Error ? err.message : String(err)}`);
      }
      try {
        return { typeId: pt.id, definition: withProductSelection(pt.definition, input) };
      } catch (err) {
        throw new ScriptRunError(`parts.setProductSelection: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    ctx.edit({ type: "save_part_types", label: `Set product selection of ${resolved.definition.familyName} ${resolved.definition.typeName}`, types: [{ typeId: resolved.typeId, definition: resolved.definition }] });
    return { typeId: resolved.typeId };
  },
  /**
   * Stores handover care on a part type already in the model (#2263): when its warranty starts
   * (`YYYY-MM-DD`), how many years it runs (whole months), its expected life in years and its maintenance
   * tasks (task, interval in months, reference). Each field left out keeps what is stored; an empty task
   * list clears the tasks. `warrantyStartPerUnit: true` keeps the start on each unit instead, set with
   * `parts.setWarrantyStart`. Plain type values: geometry, connectors and every other value are kept.
   * `schedule.assetRegister` and the asset register schedule read them back. One undo step.
   */
  setAssetCare(ctx: ScriptContext, partTypeRef: string, input: AssetCareInput): { readonly typeId: string } {
    assertKnownOptions(input, ASSET_CARE_OPTIONS, "parts.setAssetCare");
    const resolved = onWorking(ctx, "parts.setAssetCare", (model) => {
      let pt;
      try {
        pt = partTypeAt(model, partTypeRef);
      } catch (err) {
        throw new ScriptRunError(`parts.setAssetCare: ${err instanceof Error ? err.message : String(err)}`);
      }
      try {
        return { typeId: pt.id, definition: withAssetCare(pt.definition, input) };
      } catch (err) {
        throw new ScriptRunError(`parts.setAssetCare: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    ctx.edit({ type: "save_part_types", label: `Set the warranty and maintenance of ${resolved.definition.familyName} ${resolved.definition.typeName}`, preserveInstanceParams: true, types: [{ typeId: resolved.typeId, definition: resolved.definition }] });
    return { typeId: resolved.typeId };
  },
  /**
   * Sets one placed unit's own warranty start (`YYYY-MM-DD`, #2263). Its type must keep the start per unit
   * (`parts.setAssetCare(ctx, type, { warrantyStartPerUnit: true })`); the register then reads this
   * unit's start as an instance value. `null` clears it (the unit's warranty end then reads missing).
   */
  setWarrantyStart(ctx: ScriptContext, partRef: string, date: string | null): { readonly partId: string } {
    const partId = onWorking(ctx, "parts.setWarrantyStart", (model) => {
      const exact = model.elements[partRef];
      const low = partRef.trim().toLowerCase();
      const matches = exact?.kind === "part" ? [exact] : low ? elementsOfKind(model.elements, "part").filter((e) => e.mark.trim().toLowerCase() === low) : [];
      if (matches.length > 1) throw new ScriptRunError(`parts.setWarrantyStart: more than one placed part has mark "${partRef}". Pass the part ID instead.`);
      const part = matches[0];
      if (!part) throw new ScriptRunError(`parts.setWarrantyStart: no placed part "${partRef}" (by id or mark).`);
      const type = model.elements[part.typeId];
      if (type?.kind !== "part_type" || !type.definition.instanceParams.some((p) => p.name === WARRANTY_START_PARAM)) {
        throw new ScriptRunError(`parts.setWarrantyStart: ${part.mark || part.id}'s type keeps one warranty start for every unit. Call parts.setAssetCare(ctx, "${part.typeId}", { warrantyStartPerUnit: true }) first, or set the type's warrantyStart.`);
      }
      if (date !== null) {
        const problem = warrantyStartProblem(date);
        if (problem) throw new ScriptRunError(`parts.setWarrantyStart: ${problem}.`);
      }
      return part.id;
    });
    ctx.edit({ type: "set_parameters", id: partId, scope: "instance", values: { [WARRANTY_START_PARAM]: date === null ? null : date.trim() } });
    return { partId };
  },
  setPlanSymbol(
    ctx: ScriptContext,
    partTypeRef: string,
    primitives: readonly PlanSymbolPrimitive[],
    opts: { readonly planDisplay?: "symbol" | "model" | "both" } = {},
  ): { readonly typeId: string } {
    const normalized = primitives.map(normalizePlanSymbolPrimitive);
    const resolved = onWorking(ctx, "parts.setPlanSymbol", (model) => {
      const pt = partTypeAt(model, partTypeRef);
      const nextDef: PartTypeDefinition = {
        ...pt.definition,
        symbol: normalized,
        ...(opts.planDisplay && pt.definition.model
          ? { model: { ...pt.definition.model, planDisplay: opts.planDisplay } }
          : {}),
      };
      return { typeId: pt.id, definition: nextDef };
    });
    ctx.edit({
      type: "save_part_types",
      label: `Update plan symbol on ${resolved.typeId}`,
      types: [{ typeId: resolved.typeId, definition: resolved.definition }],
    });
    return { typeId: resolved.typeId };
  },
  /**
   * Gives a part type or an avatar already in the model a finish of its own:
   * a colour, a painted logo, a picture, wear. `bodies` and `replaces` choose
   * the solids (`replaces: null`: those with no material); without them all take it. Every placed part of the type and
   * everyone who wears it shows it, and it is one undo step.
   */
  paint(ctx: ScriptContext, partTypeRef: string, spec: PartMaterialSpec, where: PaintWhere = {}): { readonly typeId: string; readonly material: string } {
    assertKnownOptions(where, PAINT_WHERE_OPTIONS, "parts.paint");
    const material = ownMaterial(spec, "parts.paint");
    const { typeId, definition } = onWorking(ctx, "parts.paint", (model) => {
      const type = partTypeAt(model, partTypeRef);
      const painted = paintPart(type.definition, material, where);
      if (!painted) {
        const bodies = type.definition.model && "bodies" in type.definition.model ? type.definition.model.bodies.map((b) => b.id) : [];
        throw new Error(`No solid of ${type.id} matches. Its bodies: ${bodies.join(", ") || "none, so leave bodies out"}. Its materials: ${partFinishes(type.definition).map((f) => f ?? "null (solids with none)").join(", ")}.`);
      }
      return { typeId: type.id, definition: painted };
    });
    ctx.edit({ type: "save_part_types", label: `Paint ${typeId}`, types: [{ typeId, definition }] });
    return { typeId, material: material.id };
  },
  /**
   * Mark one connector on a placed part as intentionally open (`"open_as_designed"`, `"capped"`, `"future"`),
   * or pass `null` to clear an instance disposition so open-end checks inspect it again.
   */
  setConnectorDisposition(
    ctx: ScriptContext,
    partId: string,
    connectorId: string,
    disposition: ConnectorDisposition | null,
  ): void {
    onWorkingIfAny(ctx, (model) => {
      // A run end ("<segmentId>:end") or a run segment/fitting has no connector dispositions: say so
      // instead of writing a value no check reads.
      const colon = partId.lastIndexOf(":");
      const baseId = colon > 0 ? partId.slice(0, colon) : partId;
      const el = model.elements[partId] ?? model.elements[baseId];
      const isRun = el?.kind === "run_segment" || el?.kind === "run_fitting" || (!model.elements[partId] && /:(start|end|in|out|branch|\d+)$/i.test(partId));
      if (isRun) {
        throw new ScriptRunError(
          `parts.setConnectorDisposition: "${partId}" is a duct/pipe run${colon > 0 ? " end" : ""}, not a placed part. Run ends take no disposition: connect the end, cap it with routes.capEnd(ctx, { at: routes.atRunEnd(segmentId, end) }), or trim/extend it with routes.trimExtend. checks.openEnds lists them.`,
        );
      }
      if (el && el.kind !== "part") {
        throw new ScriptRunError(`parts.setConnectorDisposition: "${partId}" is a ${el.kind}, not a placed part. Only part connectors take a disposition.`);
      }
    });
    ctx.edit({
      type: "set_parameters",
      id: partId,
      scope: "instance",
      connectorDispositions: { [connectorId]: disposition },
    });
  },
  /**
   * One connector of a placed part in model terms: its centre (`x`, `y`, and `z` above the part's level, plus
   * `elevation` above project zero), the unit `direction` it faces with its plan `headingDeg`, its size, domain and
   * system, what it is joined to, and the part's placement. The kernel's own read (the one `route_run` uses), so
   * the part's rotation, mount and values are applied. `ahead(distance, left?)` gives a plan point out along the
   * facing, for route points square to a turned part.
   */
  connectorAt: partConnectorAt,
  /**
   * Does one named connector on a placed part land on another connector or a run end and face the right way? `facing: "opposed"` for ports
   * that meet, `"same"` for a plug's mouth and the opening it comes out through. Too close to a limit, or a part,
   * connector or level that isn't there, is `unknown` with a `reason`, never `pass`.
   */
  connectorFit: partConnectorFit,
  /** Where a placed part stands: insertion point, `base` height above its level, level elevation and rotation. */
  placement: partPlacement,
  /** Exact local-frame rectangular join solid dimensions, overlap check and thickness-grouped area totals derived from resolved geometry. */
  solids: partSolids,
  hosting: partHostingRead,
  /** Start one size of a part: `parts.part("Plenum", { type: "24x12", category: "duct_accessory" })`. */
  part: (name: string, start: PartStart): PartBuilder => new PartBuilder(name, start),
  /** A rectangle (width along the view's first axis, height along its second), centred unless `center` moves it; corners filleted or chamfered. */
  rect: rectProfile,
  /** A circle of a diameter, centred unless `center` moves it. */
  circle: circleProfile,
  /**
   * One solid of a simple part type pushed from one point to another, with its section across the push: a level or
   * sloped rail, a raked baluster, a post (`parts.pieceAlong({ x, y, z }, { x, y, z }, [[u, v], …])`). Put several in
   * one part type's `geometry` for a railing of posts, rails and balusters.
   */
  pieceAlong,
  /** Any closed polygon of fixed corners, wound either way; corners filleted or chamfered. */
  polygon: polygonProfile,

  /**
   * The characters and other surfaces that bend which were brought into the
   * model from another program, each with its bones, materials and maker.
   * Reads the model only; a script needs `reads: { kinds: ["mesh_file"] }`.
   */
  skinFiles(ctx: ScriptContext): readonly SkinFileRead[] {
    const slice = sliceOf(ctx);
    if (slice && !sliceHoldsAll(slice, "mesh_file")) throw new ScriptReadError('To list the files with parts.skinFiles, include "mesh_file" in reads.kinds or set reads.all to true.');
    return onWorking(ctx, "parts.skinFiles", (model) => Object.values(model.elements).flatMap((el): SkinFileRead[] => {
      const info = skinFileInfoOf(el);
      return info ? [skinFileRead(el.id, info)] : [];
    }));
  },

  /**
   * An outline stood in a part as one ring of `PartBuilder.skin`: at `at`,
   * square to `facing` (up). Its first number runs along `toward` (+x, or +y
   * for one that faces along x) and its second a quarter turn left of that,
   * so for a level ring they are x and y.
   */
  skinRing,

  /**
   * A skin's patch, ring or region on the other side of a plane, following the
   * bodies `bodies` names there: draw one arm, and mirror it.
   */
  mirrorSkin,
  faces: FACES,
  views: VIEWS,
};
