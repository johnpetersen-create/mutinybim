import { defineExtensionPoint } from "../packs/contract";
import type { AllocationPolicy, DensityRate } from "../requirements/types";
import type { RunPoint } from "../routing/types";
import type { AuthoredRevisions, ElementId, Partition, ValuedCore, Vec2 } from "../types";

/**
 * Spaces, zones and drawing underlays (KERNEL-REQUIREMENTS-MODEL §3.2, ROADMAP
 * F3; product decision, Oct 27, decision 3).
 *
 * The architect's `room` stays as-is. A `space` is the engineers' own: one room,
 * part of one, or a whole apartment, carrying use, occupants, heights and the
 * loads anchored to it. A `zone` groups spaces for a purpose and may name the
 * equipment that serves it (RTU-2 serves Zone 2 Kitchen).
 *
 * Most jobs have no linked BIM model, only a PDF or CAD file. So a space is
 * usually traced over a `drawing_underlay`: a calibrated, scaled page placed on
 * a level. `origin` records how each outline was made, so automatic detection
 * from drawings later is one more origin, not a new shape.
 */

interface SpatialElementBase {
  readonly id: ElementId;
  readonly version: number;
  readonly authoredRev: AuthoredRevisions;
  readonly partition?: Partition;
  readonly groupId?: string;
  readonly phaseCreated?: string;
  readonly phaseDemolished?: string;
}

/** Area always comes from geometry (outline, or the rooms' areas), never typed. */
export type SpaceBounds =
  | { readonly kind: "outline"; readonly outline: readonly Vec2[] }
  | { readonly kind: "rooms"; readonly roomIds: readonly ElementId[] }
  /** Typed into a table first; no area until drawn. */
  | { readonly kind: "none" }
  /**
   * Contract 1.11.0 (`spaces:bounded`): found from the bounding elements
   * around `seed` (where the person clicked). `outline` and `boundary` are
   * derived and stored, so a bare or older reader still shows the area.
   */
  | { readonly kind: "bounded"; readonly levelId: ElementId; readonly seed: Vec2; readonly outline: readonly Vec2[]; readonly boundary: readonly BoundaryRef[]; readonly open?: BoundedOpen };

/**
 * Set when an edit left the seed in no closed region, or inside a wall: the
 * space keeps its last outline, and this says where it opened. Cleared when
 * the walls close around the seed again.
 */
export interface BoundedOpen {
  /** Model mm: the loose end nearest the seed, else the middle of the element that changed; the seed itself when a wall covers it. */
  readonly near: Vec2;
  /** The bounding element that changed, left the gap or covers the seed. */
  readonly elementId?: ElementId;
}

/** One edge of a bounded space: the element that bounds it there and the segment's ends (model mm). */
export interface BoundaryRef {
  readonly elementId: ElementId;
  readonly start: Vec2;
  readonly end: Vec2;
}

/** How the outline was made. */
export type SpaceOrigin =
  | { readonly kind: "typed" }
  | { readonly kind: "drawn" }
  | { readonly kind: "traced"; readonly underlayId: ElementId }
  | { readonly kind: "from_room"; readonly roomId: ElementId }
  /** A room in a linked model: the link's id and the room's stable id inside it. */
  | { readonly kind: "from_linked_room"; readonly linkId: string; readonly roomRef: string }
  /** Proposed by a detector (later); the engineer accepts it. */
  | { readonly kind: "detected"; readonly detector: string; readonly confidence: number; readonly underlayId?: ElementId; readonly accepted: boolean };

/**
 * A space use from the library (bim-library): one row with rates for several
 * codes, extended by the firm. Setting the use pins the row's name, default
 * density and canonical rates here (space-use.ts), so the model keeps what it
 * was designed with when the library changes. Records written before Oct 2026
 * carry the bare reference.
 */
export interface SpaceUseRef {
  readonly libraryId: string;
  readonly useId: string;
  readonly name?: string;
  readonly revision?: number;
  /** The built-in use this one stands for, when it comes from another library. */
  readonly builtinUseId?: string;
  /** Default occupants per m² of floor. */
  readonly occupantsPerM2?: number;
  /** Quantity-bag unit per m² or per occupant. */
  readonly rates?: readonly DensityRate[];
}

/** Why a typed number of people stands in place of the use's table count (occupancy-basis.ts reads and checks it). */
export interface OccupantsBasis {
  readonly source: "owner_count" | "statistical_data" | "fixed_seats" | "code_official" | "engineer";
  readonly justification: string;
  readonly reference?: string | undefined;
  readonly approval?: {
    readonly status: "not_required" | "required" | "requested" | "approved";
    readonly by?: string | undefined;
    readonly date?: string | undefined;
    /** The table count an approval was recorded against. The command that records the approval fills it in; a value sent with one is ignored. */
    readonly tablePeople?: number | undefined;
  } | undefined;
}

export interface Space extends SpatialElementBase, ValuedCore {
  readonly kind: "space";
  readonly number: string;
  readonly name: string;
  /** Absent: typed into a table, not on a level yet. */
  readonly levelId?: ElementId;
  readonly bounds: SpaceBounds;
  readonly origin: SpaceOrigin;
  readonly use?: SpaceUseRef;
  /** Absent: from the use's default density. */
  readonly occupants?: number;
  /** Why the typed `occupants` differs from the use's table count (`spaces:occupants_basis`). Read through `occupancyOf`; ignored without a typed count. */
  readonly occupantsBasis?: OccupantsBasis;
  /** mm. */
  readonly ceilingHeightMm?: number;
  readonly slabToSlabMm?: number;
  /** One space per dwelling unit (block load) or room by room. Absent: per the firm default. */
  readonly block?: boolean;
  readonly note?: string;
  /**
   * How the estimates on this space count once devices are placed in it
   * (requirements/policy.ts `scopePolicyOf`). Absent: the model's policy
   * (default: the estimate until the devices exceed it).
   */
  readonly estimateCounting?: AllocationPolicy;
  /**
   * Contract 1.11.0 (`spaces:nested`): the space this one sits inside (a
   * sub-room of an open office, a room of a suite or apartment). Read
   * through `spaces/nesting.ts`; absent: a top-level space.
   */
  readonly parentId?: ElementId;
}

export type ZonePurpose =
  | KnownZonePurpose
  | `firm:${string}`
  /** A pack's purpose (`struct.tributary_area`), a row of `ZONE_PURPOSE_POINT`. */
  | `${string}.${string}`;

/**
 * The kernel's own purposes, in picker order. The same list as
 * `KNOWN_ZONE_PURPOSES` (zone-bounds.ts, which readers check against);
 * `c5p-extension-points` holds them equal.
 */
export const BUILTIN_ZONE_PURPOSES = ["thermal", "ventilation", "electrical_load_region", "fire_area", "smoke", "lighting_control", "sprinkler_hazard", "structural_load_area", "drainage_catchment", "code_clearance"] as const;
export type KnownZonePurpose = (typeof BUILTIN_ZONE_PURPOSES)[number];

/** A zone purpose a person picks from. */
export interface ZonePurposeDef {
  readonly id: string;
  readonly label: string;
  /** How zones of this purpose export to IFC 4.3 (the exporter reads it; absent: its built-in mapping, else IfcZone). */
  readonly ifc?: { readonly entity: "IfcZone" | "IfcSpatialZone"; readonly predefinedType?: string; readonly objectType?: string };
}

/** Zone purposes (v1). A pack's are `<pack>.<name>`; readers already show an id they don't know in words. */
export const ZONE_PURPOSE_POINT = defineExtensionPoint<ZonePurposeDef>({
  id: "kernel.zone_purpose",
  version: 1,
  label: "Zone purposes",
  idOf: (p) => p.id,
  builtins: () => BUILTIN_ZONE_PURPOSES.map((id) => ({ id, label: id.charAt(0).toUpperCase() + id.slice(1).replace(/_/g, " ") })),
});

/**
 * What a zone covers (KERNEL-FOUNDATION §3.4). `spaces` is the only v1 shape;
 * `outline` (a region drawn on a level that is not a room: a fire area across
 * a corridor, a catchment) and `derived` (computed from an element by a rule:
 * the NEC 110.26(E) space above a panel) are `zone@2` (zone-bounds.ts). A
 * derived zone stores only its host and rule, never geometry.
 */
export type ZoneBounds =
  | { readonly kind: "spaces"; readonly spaceIds: readonly ElementId[] }
  | {
      readonly kind: "outline";
      readonly levelId: ElementId;
      readonly outline: readonly Vec2[];
      /** mm above the level's floor. Absent: the level's height. */
      readonly top?: number;
      /** mm above the level's floor. Absent: the floor. */
      readonly bottom?: number;
    }
  | { readonly kind: "derived"; readonly hostId: ElementId; readonly rule: string };

export interface Zone extends SpatialElementBase, ValuedCore {
  readonly kind: "zone";
  readonly name: string;
  readonly purpose: ZonePurpose;
  /**
   * The member spaces. Kept beside `bounds` through the expand window so v1
   * readers keep working: equal to `bounds.spaceIds` for a spaces zone,
   * empty for an outlined or derived one. Read through `zoneSpaceIds`.
   */
  readonly spaceIds: readonly ElementId[];
  /** Absent: a v1 zone, read as `{ kind: "spaces", spaceIds }` (`zoneBoundsOf`). */
  readonly bounds?: ZoneBounds;
  /** The equipment that serves it (planned or placed). */
  readonly servedBy?: ElementId;
  /** Contract 1.11.0 (`spaces:nested`): the zone this one sits inside. Read through `spaces/nesting.ts`. */
  readonly parentId?: ElementId;
}

/**
 * A PDF page, image or CAD file placed on a level to trace over. The kernel
 * never reads the file: `source` is an opaque reference the host resolves
 * (in a host app, a project workspace file). Calibration maps the source's own
 * units (PDF points, pixels, CAD drawing units) to model millimetres.
 */
export interface UnderlaySource {
  readonly format: "pdf" | "image" | "dxf" | "dwg";
  readonly provider: string;
  readonly ref: string;
  /** PDF: 1-based page. */
  readonly page?: number;
  readonly name: string;
  /** Content digest of the PDF, or of the exact rendered page when the host only serves a preview. */
  readonly sourceDigest?: string;
  /** SHA-256 of exact original file bytes at intake, not a rendered PDF page or extracted vectors. */
  readonly sourceFileDigest?: string;
  /** Drawing series identifier shared across revisions of the same drawing (`underlays:revision_metadata`). */
  readonly drawingKey?: string;
  /** Revision label on this issued drawing (e.g. `"A"`, `"B"`, `"1"`, `"2"`, `"Rev 2"`, `"2026-03-15"`). */
  readonly revision?: string;
  /** ISO calendar date (`YYYY-MM-DD`) when this revision was issued. */
  readonly revisionDate?: string;
  /** Prior `drawing_underlay` element id directly superseded by this revision. */
  readonly supersedes?: ElementId;
}

export type ReferenceMeasurementKind = "count" | "length" | "area";
export type ReferenceMeasurementReview = "pending" | "accepted" | "omitted";

/** Identifies one reference measurement on one linked drawing underlay. */
export interface ReferenceMeasurementRef {
  readonly underlayId: ElementId;
  readonly measurementId: string;
}

/** Explicit human choice for two overlapping reference measurements across different registered sheets. */
export type ReferenceDuplicateChoice = "count_primary" | "exclude_duplicate" | "keep_both";

/**
 * Recorded human decision for an overlapping cross-sheet pair (`spaces:reference-duplicates`).
 * Stored on the canonically first underlay (`a.underlayId`). Becomes stale when either sheet's
 * source, registration, host plane, or measurement geometry changes from `basisDigest`.
 */
export interface ReferenceDuplicateDecision {
  /** Canonical pair endpoints, sorted by `(underlayId, measurementId)`. */
  readonly a: ReferenceMeasurementRef;
  readonly b: ReferenceMeasurementRef;
  readonly decision: ReferenceDuplicateChoice;
  /** Measurement kept active when `decision` is `"count_primary"` or `"exclude_duplicate"`. */
  readonly primary?: ReferenceMeasurementRef;
  /** Measurement excluded from active handoff totals when `decision` is `"count_primary"` or `"exclude_duplicate"`. */
  readonly excluded?: ReferenceMeasurementRef;
  readonly reason: string;
  /** Caller-supplied reviewer label (not a host-verified signature). */
  readonly decidedBy?: string;
  /** Optional reference or citation note. */
  readonly citation?: string;
  /** Deterministic sha256 fingerprint of both sheets' registration/frames/sources and both measurements' geometry. */
  readonly basisDigest: string;
}

/** Separate evidence, not native model quantities. Page coordinates are points with y up. */
export interface ReferenceMeasurement {
  readonly id: string;
  readonly label: string;
  readonly source: UnderlaySource & { readonly format: "pdf"; readonly page: number; readonly sourceDigest: string };
  readonly calibration: UnderlayCalibration;
  readonly pageSize: Vec2;
  readonly kind: ReferenceMeasurementKind;
  /** The points picked; for an area of several pieces, its first outline. */
  readonly points: readonly Vec2[];
  /** Area only: the outlines after the first, when the area comes in several pieces. */
  readonly otherOutlines?: readonly (readonly Vec2[])[];
  /** Area only: holes cut out of the outlines (a shaft, a courtyard). */
  readonly deductions?: readonly (readonly Vec2[])[];
  /** Area only, with deductions: the outlines' area and the area cut out. `quantity` is the first less the second. */
  readonly gross?: import("@permitzip/bim-units").Measure;
  readonly deducted?: import("@permitzip/bim-units").Measure;
  readonly quantity: import("@permitzip/bim-units").Measure;
  readonly review: ReferenceMeasurementReview;
  readonly reviewNote?: string;
  /** Set when every point sat inside a named region of the page: the region and the scale it was measured at. */
  readonly region?: ReferenceRegionPin;
}

/** A rectangle on a page, in page units with y up. */
export interface PageRect {
  readonly min: Vec2;
  readonly max: Vec2;
}

/**
 * A named part of a reference PDF page drawn at its own scale, such as a 1:20 detail on a 1:100 plan
 * (`spaces:reference-regions`). A measurement wholly inside it uses its scale, not the page's.
 */
export interface ReferenceRegion {
  readonly id: string;
  readonly name: string;
  readonly rect: PageRect;
  /** Model mm per page unit along X (and along Y when `mmPerUnitY` is absent). */
  readonly mmPerUnit: number;
  /** Optional model mm per page unit along Y for stretched scans (`spaces:reference-stretched-scale`). Absent means equal to `mmPerUnit`. */
  readonly mmPerUnitY?: number;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly distanceMm: number;
  /** Optional Y-axis calibration picks for a stretched region (`spaces:reference-stretched-scale`). */
  readonly calibrationY?: { readonly a: Vec2; readonly b: Vec2; readonly distanceMm: number };
}

/** What a measurement keeps of the region it was taken in, to tell when the region changed. */
export interface ReferenceRegionPin {
  readonly id: string;
  readonly name: string;
  readonly rect: PageRect;
  readonly mmPerUnit: number;
  readonly mmPerUnitY?: number;
}

export interface UnderlayCalibration {
  /** A point in source units and where it lands in the model (mm). */
  readonly sourceOrigin: Vec2;
  readonly modelOrigin: Vec2;
  /** Model mm per source unit along X (and along Y when `mmPerUnitY` is absent). */
  readonly mmPerUnit: number;
  /** Optional model mm per source unit along Y for stretched scans (`spaces:reference-stretched-scale`). Absent means equal to `mmPerUnit`. */
  readonly mmPerUnitY?: number;
  readonly rotationDeg: number;
  /** How it was set, for the properties panel ("1/8" = 1'-0"", "two points, 24'-0""). */
  readonly method: "two_points" | "stated_scale" | "cad_units";
}

export type UnderlayDisplayMode = "background" | "foreground";
export type UnderlayColorMode = "preserve" | "halftone" | "monochrome";

/**
 * Where a linked CAD/PDF underlay sits in 3D model space (`underlays:cad_3d_placement`).
 * Absent on legacy records: horizontal on `DrawingUnderlay.levelId`.
 */
export type UnderlayPlacement =
  | { readonly kind: "level"; readonly levelId: ElementId; readonly elevationOffsetMm?: number }
  | {
      readonly kind: "reference_plane";
      readonly referencePlaneId: ElementId;
      /** Elevation (mm) of the underlay's local v = 0 baseline. Absent: the reference plane's level elevation. */
      readonly baseElevationMm?: number;
      /** Signed offset (mm) along the reference plane's normal. */
      readonly offsetMm?: number;
      /** Flip horizontal u-axis and normal to face the opposite side of the reference plane. */
      readonly flipNormal?: boolean;
    }
  | {
      readonly kind: "view_plane";
      /** A section or elevation `view` whose cut plane defines the vertical 3D plane. */
      readonly viewId: ElementId;
      /** Signed offset (mm) along the view's look direction from the cut plane. */
      readonly offsetMm?: number;
    }
  | {
      readonly kind: "plane";
      /** Plane origin in model millimetres. */
      readonly origin: RunPoint;
      /** Unit direction of source +X (horizontal in the drawing). */
      readonly uAxis: RunPoint;
      /** Unit direction of source +Y (vertical in the drawing). */
      readonly vAxis: RunPoint;
    };

export interface UnderlayLayer {
  readonly name: string;
  /** Optional hex colour `#rrggbb` from the CAD layer table. */
  readonly color?: string;
  /** Initial layer visibility from the CAD file; absent means visible. */
  readonly visible?: boolean;
}

/** 2D vector segment in source units: `[x1, y1, x2, y2, layerIndex]`. */
export type UnderlayVectorSegment = readonly [number, number, number, number, number];
/** 3D vector segment in source units: `[x1, y1, z1, x2, y2, z2, layerIndex]`. */
export type UnderlayVectorSegment3d = readonly [number, number, number, number, number, number, number];

export interface UnderlayVectorText {
  readonly x: number;
  readonly y: number;
  readonly z?: number;
  readonly text: string;
  /** Text height in source units. */
  readonly height: number;
  readonly rotationDeg?: number;
  readonly layerIndex: number;
}

/**
 * Compact, self-contained vector geometry extracted from a DWG, DXF, or vector PDF
 * in the file's own source units (CAD units or PDF points). Enables 1:1 scaled drawing
 * in 2D plans/sections/PDFs, batched 3D viewport rendering, layer toggling, snapping,
 * and model-vs-drawing alignment checks without requiring an external image server.
 */
export interface UnderlayVectorData {
  readonly layers: readonly UnderlayLayer[];
  readonly segments: readonly UnderlayVectorSegment[];
  readonly segments3d?: readonly UnderlayVectorSegment3d[];
  readonly texts?: readonly UnderlayVectorText[];
  readonly bounds: {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly minZ?: number;
    readonly maxZ?: number;
  };
  /** Drawing unit detected from the CAD header (`$INSUNITS`), when present. */
  readonly cadUnit?: "mm" | "cm" | "m" | "in" | "ft";
  /** Source format version (e.g. `"AC1032"`, `"AC1018"`, `"PDF 1.7"`). */
  readonly sourceVersion?: string;
  /** Count of external drawing declarations in the primary CAD block table. No referenced files were opened. */
  readonly externalDrawingCount?: number;
  /** Count of valid vector segments omitted because the reader reached the segment cap. Omitted when 0. */
  readonly droppedSegments?: number;
  /** Count of valid text annotations omitted because the reader reached the text cap. Omitted when 0. */
  readonly droppedTexts?: number;
}

export interface DrawingUnderlay extends SpatialElementBase {
  readonly kind: "drawing_underlay";
  readonly levelId: ElementId;
  readonly source: UnderlaySource;
  /** Absent: placed but not calibrated yet; tracing tools refuse it and say why. */
  readonly calibration?: UnderlayCalibration;
  /** 0–100, drawn beneath the model. Absent: 50. */
  readonly opacityPct?: number;
  readonly locked?: boolean;
  readonly hidden?: boolean;
  /** Preserved across a source or calibration change to show what was measured before. */
  readonly referenceMeasurements?: readonly ReferenceMeasurement[];
  /** Named parts of the page drawn at their own scale (`spaces:reference-regions`). They never overlap or touch. */
  readonly referenceRegions?: readonly ReferenceRegion[];
  /** Reviewed cross-sheet duplicate decisions whose canonically first underlay is this underlay (`spaces:reference-duplicates`). */
  readonly referenceDuplicateDecisions?: readonly ReferenceDuplicateDecision[];
  /**
   * 3D plane host (`underlays:cad_3d_placement`): horizontal level, vertical reference
   * plane, section/elevation view plane, or explicit 3D plane. Absent: horizontal on `levelId`.
   */
  readonly placement?: UnderlayPlacement;
  /** When set, shown only in this view (Revit "Current view only"). Absent: shown in 3D and all coplanar views. */
  readonly viewOnlyId?: ElementId;
  /** Draw behind native model geometry (`"background"`, default) or in front (`"foreground"`). */
  readonly displayMode?: UnderlayDisplayMode;
  /** Layer colours: `"halftone"` (default), `"preserve"`, or `"monochrome"`. */
  readonly colorMode?: UnderlayColorMode;
  /** CAD layer names switched off on this linked underlay. */
  readonly hiddenLayers?: readonly string[];
  /**
   * Content digest of an `underlay_vectors` record holding this drawing's
   * immutable vector linework (`underlays:vector_records`). Read through
   * `resolveUnderlayVectors` / `underlayVectorsOf`.
   */
  readonly vectorsDigest?: string;
  /** Legacy inline extracted vector linework and text in source units. Read through `resolveUnderlayVectors`. */
  readonly vectors?: UnderlayVectorData;
}

/**
 * Contract 1.11.0 (`spaces:separators`): an imaginary line on a level that
 * always bounds spaces and is never built (splits an open office into
 * sub-rooms). Drawn dashed; exported as `IfcVirtualElement`.
 */
export interface SpaceSeparator extends SpatialElementBase {
  readonly kind: "space_separator";
  readonly levelId: ElementId;
  readonly start: Vec2;
  readonly end: Vec2;
  readonly name?: string;
  /** The space this line splits into sub-rooms (`split_space`). A trace of that space, or of anything above it, ignores the line. */
  readonly splits?: ElementId;
}
