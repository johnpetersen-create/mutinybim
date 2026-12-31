import type { Measure, Quantity, UnitFor } from "@permitzip/bim-units";
import type { Alignment3dSpec } from "../math/alignment-3d";
import type { BimElement, ElementId, IfcKeptSet, ParamValue, RunSize, Vec2 } from "../types";
import type { SweptDiskPath } from "../math/swept-disk";
import type { PartExportClass } from "../parts";
import type { LateralJustification, VerticalJustification } from "../placement/geometric";
import type { PipeDesign } from "../routing/pipe/design";
import type { ImportMaterial } from "./material-look";

/**
 * A linked model's products as the importer reads them, before anything
 * decides what they become (round 9 I9). Neutral: an IFC reader fills it
 * (`@permitzip/bim-ifc`), and so could any other open format. Lengths are
 * millimetres in the host model's plan frame (x east, y north, z up), the
 * linked model's placement already applied.
 */
export interface ImportPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A plane profile pushed along a vector: the one solid the importer reads exactly. */
export interface ImportExtrusion {
  /** The profile's outline in world space, in order (a circle is sampled; `radius` says it was one). */
  readonly base: readonly ImportPoint[];
  /** Where the profile moves to: `base[i] + along` is the far face. */
  readonly along: ImportPoint;
  /** Set when the profile is a circle: its centre and radius. */
  readonly circle?: { readonly centre: ImportPoint; readonly radius: number };
  /**
   * A beam's or column's: the world point its solid is placed at, the origin of the profile's plane. Its section is
   * drawn around it, maybe off-centre, so it is the member's line (a beam's) or point (a column's) in the file.
   */
  readonly origin?: ImportPoint;
  /** Set when the profile is a rectangle: its two side lengths (first along the profile's own x). */
  readonly rectangle?: { readonly x: number; readonly y: number };
  /** A transformed rectangle lost its right angles. Keep its polygon and skip approximate rectangle inference. */
  readonly skewedRectangle?: true;
  /** Both boundaries of this swept section were read without approximating any curves. */
  readonly polygonalVoid?: true;
  /** Holes cut through the profile, each an outline in world space on the profile's plane. Set only when every hole was read. */
  readonly holes?: readonly (readonly ImportPoint[])[];
  /** Set when the profile has a hole that couldn't be read (a curve, or a line that isn't closed), so `base` alone overstates it. */
  readonly holesUnread?: true;
  /**
   * Set when `base` is only the profile's outer bound, not its true outline: a hollow section's outside edge, a
   * rounded rectangle with its corners squared, or a rolled shape (I, L, T, U, C, Z) as the box around it. Only suitable
   * for rules that need outside dimensions alone. A solid member would overstate the material volume.
   */
  readonly outerBound?: true;
  /** Planes cutting the top off, set with `TOP_CUTS` (see `ImportTopCut`). Set only when every cut was read. */
  readonly topCuts?: readonly ImportTopCut[];
  /**
   * Planes cutting the foot off, set with `FOOT_CUTS` (or with `TOP_CUTS` when its top is cut too): as `topCuts`
   * upside down, each normal pointing down into the part that is cut off (its z below zero). Set only when every cut
   * was read.
   */
  readonly footCuts?: readonly ImportTopCut[];
  /** Pieces cut out from the side, set with `SIDE_CUTS` (see `ImportSideCut`). Set only when every cut was read. */
  readonly sideCuts?: readonly ImportSideCut[];
  /**
   * Set when the file gives the extrusion a negative depth. IFC doesn't allow one (`Depth` is a positive length), so
   * `along` runs against the file's extrusion direction: the body as drawn, for a rule that wants to say so.
   */
  readonly negativeDepth?: true;
}

/**
 * A plane that cuts the top off an upright extrusion: what lies above it, over the plan polygon `within` (or the
 * whole footprint when absent), isn't part of the solid. A half-space clipping a wall (Revit), or one top face of a
 * brep wall (ArchiCAD) over the part of the footprint it covers.
 */
export interface ImportTopCut {
  /** A point on the plane, world space. */
  readonly point: ImportPoint;
  /** The plane's unit normal, pointing up into the part that is cut off (its z above zero). */
  readonly normal: ImportPoint;
  /** The plan polygon the cut is bounded to, world space. */
  readonly within?: readonly Vec2[];
}

/**
 * A piece a file cuts out of an upright extrusion from the side: `base`, an outline on an upright plane, pushed along
 * `along`, square to that plane, to where the solid ends. It may reach past the solid any other way.
 */
export interface ImportSideCut {
  /** The outline's corners in order, world space. */
  readonly base: readonly ImportPoint[];
  readonly along: ImportPoint;
}

/**
 * `ImportGeometry.unread` for a shape that was read exactly except that planes cut its top off. A reader gives this
 * reason only when those cuts are the one thing unread, and then puts them on the extrusion (`topCuts`), so a rule
 * that can keep a top that isn't level (a wall's body profile) may take them; every other rule refuses the shape.
 */
export const TOP_CUTS = "cut along its top";

/**
 * `ImportGeometry.unread` for a shape that was read exactly except that planes cut its foot off (a wall standing on
 * a stair or a ramp, or raised off its floor), and its top isn't cut: as `TOP_CUTS`, the cuts kept on the extrusion
 * (`footCuts`) for a rule that can keep a base that isn't level (a wall's body profile).
 */
export const FOOT_CUTS = "cut along its foot";

/**
 * `ImportGeometry.unread` for one upright solid that was read exactly except that pieces are cut out of it from the
 * side, and neither its top nor its foot is cut: as `TOP_CUTS`, the pieces kept on the extrusion (`sideCuts`) for a
 * rule that can keep them (a wall's recesses).
 */
export const SIDE_CUTS = "cut into from the side";

/**
 * `ImportGeometry.unread` for a shape that was read exactly except that its outline has holes. A reader gives this
 * reason only when the holes are the one thing unread, and then puts them on the extrusion (`holes`), so a rule
 * for a kind that can have holes may take them; every other rule refuses the shape as before.
 */
export const OUTLINE_WITH_HOLES = "an outline with holes";

/**
 * `ImportGeometry.unread` for a shape read as an exact triangulated mesh (`meshes`). Building rules that require
 * parametric extrusions continue to decline it, while mesh-capable infrastructure/bridge rules consume `meshes`.
 */
export const MESH_GEOMETRY = "a mesh";

/** One triangulated mesh read from IfcTriangulatedFaceSet, IfcTriangulatedIrregularNetwork, IfcPolygonalFaceSet, or IfcFacetedBrep (world mm). */
export interface ImportIndexedMesh {
  /** Flat world-millimetre vertex coordinates `[x0, y0, z0, ...]`. */
  readonly positionsMm: ArrayLike<number>;
  /** Triangle index triples `[i0, i1, i2, ...]` (0-based into `positionsMm`). */
  readonly indices: ArrayLike<number>;
  /** True when the source IFC representation is a closed solid shell. */
  readonly closed?: boolean;
}

/** One circular-section 3D swept path in world millimetres, including its bore if present. */
export type ImportSweptDisk = SweptDiskPath;

/** The option an import choice carries when its product came to its class because no class is homed on it (`ObjectClassIfc.takesUnclassed`). */
export const UNCLASSED_OPTION = "unclassed";

/** A round section swept along one arc of a circle, world mm. */
export interface ImportRoundArc {
  /** Both ends of the arc: where, and the way the body faces there (a unit vector out of it). */
  readonly ends: readonly [ImportRoundArcEnd, ImportRoundArcEnd];
  /** How far the arc turns, degrees: over 180 when it goes the long way round. */
  readonly sweepDeg: number;
  /** The arc's own radius, and the section's outer one. */
  readonly bendRadiusMm: number;
  readonly radiusMm: number;
}

export interface ImportRoundArcEnd {
  readonly at: ImportPoint;
  readonly out: ImportPoint;
}

/** What the reader understood of a product's shape. */
export interface ImportGeometry {
  readonly extrusions: readonly ImportExtrusion[];
  /** Circular-section 3D swept paths (IfcSweptDiskSolid / IfcSweptDiskSolidPolygonal), in world millimetres. */
  readonly sweptDisks?: readonly ImportSweptDisk[];
  /** Triangulated meshes read from IfcTriangulatedFaceSet / IfcTriangulatedIrregularNetwork / IfcPolygonalFaceSet / IfcFacetedBrep (world mm). */
  readonly meshes?: readonly ImportIndexedMesh[];
  /** Explicit product Axis curve in the host frame, never inferred from tessellation. */
  readonly axis?: readonly ImportPoint[];
  /** The file gives a flexible run an Axis that isn't a line of points in space, so `axis` is absent. */
  readonly axisUnread?: true;
  /** World box of everything it read (extrusions, swept disks, boxes, mapped shapes). Null: no shape it could read. */
  readonly bounds: { readonly min: ImportPoint; readonly max: ImportPoint } | null;
  /**
   * The body when it is one round section swept along one arc, drawn in a way whose surface isn't read (so `unread` is
   * set and it has no `bounds`). One arc has no branches, so such a fitting has two openings and no more.
   */
  readonly roundArc?: ImportRoundArc;
  /** Why the shape couldn't be read exactly ("a curved surface", "a boolean cut"), when it couldn't. */
  readonly unread: string | null;
  /**
   * The reader traced the whole uncut product to one exact extrusion or a single mesh of simple
   * faces (world coordinates, ordered outwards). "extrusion": an outline of straight edges, given as
   * `extrusions[0].base` (a `circle` there is the reader's reading of many short edges, not proof of
   * one). "circle": a solid circle profile, given as `extrusions[0].circle`. The kernel still has to
   * match it to the box, prism or cylinder it would store.
   */
  readonly boxEvidence?: "extrusion" | "circle" | {
    readonly faces: readonly (readonly ImportPoint[])[];
    /**
     * The precision the file states for its model (mm), when it states one. The kernel uses it only to tell which
     * corners are on a shape's bottom or top level, capped (`MAX_LEVEL_TOLERANCE_MM`); never for sizes or places.
     */
    readonly precisionMm?: number;
  };
  /**
   * Set when the reader traced the uncut product to several separate solids (a railing's posts, rails and balusters),
   * each read on its own as `boxEvidence` reads one: its extrusion (`extrusions[0]`) or its faces, in world
   * coordinates. A piece the reader couldn't trace that way says why in `unread`. The kernel still has to match every
   * piece to a solid it stores; one that doesn't match leaves the whole product linked.
   */
  readonly pieces?: readonly ImportPiece[];
  /**
   * The product's body as triangles, when it is one free-form mesh (a triangulated or polygonal face set, a faceted
   * brep or a closed surface model, alone or through one mapped item): set only when `unread` says it is a mesh.
   * In the frame of the product's own placement (`ImportProduct.placement`), millimetres, as the file's numbers give
   * them, so the same mesh placed twice is the same triangles. The kernel keeps it as a mesh file when no exact simple
   * solid fits (`mesh-file.ts`), after checking it is one closed solid.
   */
  readonly mesh?: ImportMesh;
}

/** A product's body as triangles (`ImportGeometry.mesh`). */
export type ImportMesh =
  | {
    /** Nine numbers per triangle (three corners, x y z), mm, wound as the file winds its faces. */
    readonly triangles: readonly number[];
  }
  | {
    /** Why its faces couldn't be read as triangles ("a face that couldn't be read"): the product stays linked with it. */
    readonly unread: string;
  };

/** One solid of several in a product's shape (`ImportGeometry.pieces`). */
export interface ImportPiece {
  readonly extrusions: readonly ImportExtrusion[];
  readonly boxEvidence?: ImportGeometry["boxEvidence"];
  /** Why this piece couldn't be traced to one exact extrusion or mesh of simple faces, when it couldn't. */
  readonly unread: string | null;
}

/** An opening without a usable fill, a recess or a projection the file gives a product (`ImportProduct.features`). */
export interface ImportFeature {
  /** `empty`: an opening with no fill; `unplaced`: the fill has no readable position; `recess`: one that stops inside its host; `projection`: added to it. */
  readonly kind: "empty" | "unplaced" | "recess" | "projection";
  /** Its body's corners, in world coordinates (mm). Empty: it has no body the reader could read. */
  readonly points: readonly ImportPoint[];
  /** Its body's volume when that is one closed solid the reader measured, mm³. */
  readonly volume?: number;
  /** The file's stable id for the opening, recess or projection element (an IFC GlobalId), when it has one. */
  readonly sourceId?: string;
  /** Its Tag and ObjectType, as the file writes them. Absent: none. */
  readonly tag?: string;
  readonly objectType?: string;
  /**
   * Its body as the reader traced it, in world coordinates, when it could read every solid of it (`unread` null):
   * a rule that brings in a hole of its own (a native opening in a wall, a hole in a slab) checks it is exactly that.
   * Absent: it couldn't.
   */
  readonly extrusions?: readonly ImportExtrusion[];
}

/**
 * Where the file puts a product: its own origin and axes in the host frame,
 * and its shape's box measured along them. A part is placed by a point and a
 * turn, so a rule that writes one reads them here instead of guessing them
 * from the world box.
 */
export interface ImportPlacement {
  readonly origin: ImportPoint;
  /** Unit vectors along its own x and z axes (its y is z cross x). */
  readonly xAxis: ImportPoint;
  readonly zAxis: ImportPoint;
  /** The box of everything read of its shape, from `origin` along its own axes. Null: no shape it could read. */
  readonly bounds: { readonly min: ImportPoint; readonly max: ImportPoint } | null;
}

/** A connection point on a product (an IFC port), for the report and for joins. */
export interface ImportPort {
  readonly id: string;
  readonly name: string | null;
  readonly position: ImportPoint | null;
  /** SOURCE, SINK, SOURCEANDSINK as the file says; null when it doesn't. */
  readonly flow: string | null;
  /** Ports it is joined to in the file (their ids). */
  readonly connectedTo: readonly string[];
  /** The way it faces, out of the product: a unit vector in the host frame. Absent or null: the file doesn't say. */
  readonly direction?: ImportPoint | null;
  /** For an opening with a width: a unit vector along that width, in the host frame. Absent or null: the file doesn't say. */
  readonly across?: ImportPoint | null;
  /** What it connects to: a connector id of the service registry, as the reader maps the file's word. Absent or null: the file doesn't say. */
  readonly domain?: string | null;
  /** What it carries, in the file's own words (an IFC distribution system type), matched to a service row's IFC home. Absent or null: the file doesn't say. */
  readonly systemType?: string | null;
  /** Explicit service id within that classification. Absent if unstated, null if malformed or conflicting. */
  readonly systemKind?: string | null;
  /** The size of its opening, mm. Absent or null: the file doesn't say, or it has none. */
  readonly size?: ImportPortSize | null;
  /**
   * Numbers the file gives for a connector's own optional fields, by the connector field's name and in that field's
   * unit (the reader converts). A rule keeps the ones the connector schema takes. Absent or null: the file gives none.
   */
  readonly rated?: Readonly<Record<string, number>> | null;
  /**
   * True when `rated.flow` at a pipe port is a volume rate the file gives (gallons per minute), not a load in the unit
   * its system counts. A system whose flow counts in a non-volumetric unit can't take it as its flow, so a rule leaves
   * it off rather than misread a volume rate in another unit (#1315).
   */
  readonly flowIsRate?: boolean;
  /** Public connector inputs mapped by the reader, keyed exactly as in the connector schema. */
  readonly values?: Readonly<Record<string, ParamValue>>;
  /** The connector ID and service explicitly named by a native part export, not inferred from its display name. */
  readonly statedConnector?: { readonly id: string; readonly systemKind: string };
}

/** A port's opening: a rectangle (its width and height) or a circle (its diameter), mm. */
export type ImportPortSize = { readonly shape: "rect"; readonly width: number; readonly height: number } | { readonly shape: "round"; readonly diameter: number };

/** The far side of a join the file states: a connection point and the product it is on. */
export interface ImportJoin {
  readonly product: ImportProduct;
  readonly port: ImportPort;
  /**
   * Set when that product has become a part: the id of the part's connector that sits at this point, or null when
   * none does (the point wasn't brought in as a connector). Absent: the product isn't a part, or hasn't converted.
   */
  readonly connector?: string | null;
}

/**
 * The parameter a value in the file is a value of, as far as the reader could tell: from a key the file writes
 * beside the value, or from the reader's own list of the standard places a parameter is written to.
 */
export interface ImportValueParameter {
  /** The parameter's stored name (`flow_rate`). */
  readonly name: string;
  /** The kind of parameter, in the words a part parameter uses (`number`, `length`, `text`, `choice`…). Open: a rule keeps the kinds it knows. */
  readonly kind: string;
  /** The unit the parameter stores a number in, as its definition names it. Absent: it names none. */
  readonly unit?: string;
  /** What a person calls it. Absent: the file doesn't say, and the property's own name stands in. */
  readonly label?: string;
}

/** One value the file names a parameter for, from a property or quantity set. */
export interface ImportValue {
  /** The set and the property it is in, as the file names them. */
  readonly set: string;
  readonly property: string;
  readonly value: ParamValue;
  /**
   * For a number: the unit `value` is in, a `@permitzip/bim-units` unit code, taken from the property's own unit,
   * else from the file's unit for that kind of measure. Absent: the file doesn't settle one, so the number is not
   * to be taken for one in any unit.
   */
  readonly unit?: string;
  readonly parameter: ImportValueParameter;
}

/** What the reader could tell of the values in one object's property and quantity sets: a product's own, or its type's. */
export interface ImportValueSets {
  /** The values the file names a parameter for, in the file's order. */
  readonly values: readonly ImportValue[];
  /** How many more property values those sets hold that the file names no parameter for (they are in `properties`, as plain values). */
  readonly unnamed: number;
}

/** A classification code the file ties to an object (#2145), as the file writes it. */
export interface ImportClassificationRef {
  /** The name of the `IfcClassification` (code list) it belongs to, as written. Null: the file names no list for it. */
  readonly system: string | null;
  /** The code: the reference's Identification (IFC2X3 ItemReference), else its Name. */
  readonly code: string;
}

/** Identity of an unambiguous non-spatial whole that aggregates a product via `IfcRelAggregates`. */
export interface ImportWholeRef {
  readonly sourceId: string;
  readonly entity: string;
  readonly name: string | null;
}

export interface ImportProduct {
  /** The file's stable id for it (an IFC GlobalId). */
  readonly sourceId: string;
  /** The schema's entity name (`IfcWall`). */
  readonly entity: string;
  /**
   * The more general entities it also is, nearest first, as far as the reader knows them. A class whose home is one
   * of them takes the product when no class names its own entity. Absent: none.
   */
  readonly generalEntities?: readonly string[];
  /**
   * The reader says its entity is a physical element (an `IfcElement` of the building, not a space, grid, port,
   * opening or annotation). With no class homed on its entity, such a product comes in through the class that takes
   * the unclassed (`ObjectClassIfc.takesUnclassed`), when its solid matches a box. Absent: not known to be one.
   */
  readonly physical?: boolean;
  /** Present only when a generic part can be written back under its original entity and classifications. */
  readonly partExportClass?: PartExportClass;
  readonly predefinedType: string | null;
  /** The assigned type is ambiguous or contradicts the occurrence's explicit classification. */
  readonly ambiguousPredefinedType?: true;
  readonly objectType: string | null;
  readonly name: string | null;
  readonly longName: string | null;
  readonly tag: string | null;
  /** The storey it sits in (its `sourceId`). */
  readonly storeyId: string | null;
  /** The storey its top is tied to, when the file states a tie separately from its base storey. */
  readonly topStoreyId?: string;
  /** Its type object (`sourceId`) and that type's name. */
  readonly typeId: string | null;
  readonly typeName: string | null;
  /** Family carried separately from the size or variant name (IfcElementType.ElementType). */
  readonly typeFamily?: string;
  /** The element whose opening it fills (doors, windows). */
  readonly hostId: string | null;
  /** Non-spatial parent element that aggregates this product via IfcRelAggregates (e.g. an assembly or host structural element). */
  readonly aggregateParentId?: string;
  /**
   * Unambiguous non-spatial whole this product is aggregated into (`IfcRelAggregates`): its GlobalId, entity and
   * trimmed name. Absent when the product has no non-spatial parent, conflicting parents, a cycle, or an ambiguous
   * whole GlobalId. `drawnByWhole` names the nearest ancestor whole (often this whole itself) that already carries
   * a body of its own, so the planner follows it instead of duplicating its geometry.
   */
  readonly partOf?: ImportWholeRef & {
    readonly drawnByWhole?: ImportWholeRef;
  };
  /**
   * The opening it fills, as the file draws it: its body's corners in world coordinates (mm). Set only when it fills
   * exactly one opening, the file places that opening, and the reader could read its body. A door or window can be
   * smaller than the hole it sits in (a frame, a fitting gap): the hole is this. Absent: the file draws no such hole.
   */
  readonly filledOpening?: { readonly points: readonly ImportPoint[] };
  /** The curtain wall the file makes it part of (`IfcRelAggregates`), by `sourceId`: a door or window in it. Absent: none. */
  readonly curtainWallId?: string;
  /** Object evidence only. A single explicit IFC fill-to-void-to-host chain, independently of the importer's host choice. */
  readonly verifiedOpeningHostId?: string;
  /** Object evidence only. The reader resolved the opening's local placement chain without substituting a frame. */
  readonly measuredOpeningPlacement?: true;
  /** Object evidence only. The reader verified a single direct rectangle extrusion, including its body and profile frames. */
  readonly measuredOpeningBody?: true;
  /** Receipt only. The occurrence as written, when the conversion uses a base entity or a more specific type. */
  readonly writtenEntity?: string;
  /** Object evidence only. A slab whose world placement and one direct, upright, straight-edged prism the reader read without fallback. */
  readonly measuredSlabBody?: true;
  /** Object evidence only. The storey (GlobalId) of one explicit, unambiguous containment relationship. Absent: none, several or indirect. */
  readonly verifiedStoreyId?: string;
  /** Object evidence only. The one distribution system (GlobalId) the file assigns it to directly. Absent: none, several or unresolved. */
  readonly verifiedSystemId?: string;
  /** How many openings the file cuts through it as separate elements (not as holes in its own outline). Absent: none. */
  readonly openings?: number;
  /**
   * What the file cuts from it or adds to it that a placed door or window cannot fill: openings, recesses and
   * projections, as separate elements. Absent: none. A model element here only holds a hole a door or window fills,
   * so these say how its body differs from the file's.
   */
  readonly features?: readonly ImportFeature[];
  /** Unplaced features described by their owner's representation and native parameters.
   * Null marks ambiguous ownership or an unsupported feature on an opted-in host. */
  readonly hostedFeatures?: readonly {
    readonly sourceId: string;
    readonly entity: "IfcVoidingFeature" | "IfcSurfaceFeature";
    readonly objectType: string | null;
    readonly predefinedType: string | null;
    readonly parameters: Readonly<Record<string, ParamValue>>;
  }[] | null;
  /** Groups it is assigned to (distribution systems), by `sourceId`. */
  readonly groupIds: readonly string[];
  /** Conflicting system properties cannot be resolved from neighboring products. */
  readonly conflictingSystemLabels?: boolean;
  /** The system its properties name when it is in no system group and the file doesn't say that system's kind. Not a product in no system. */
  readonly unresolvedSystemName?: string;
  readonly geometry: ImportGeometry;
  /** Semantic 3D alignment definition read from IFC 4.3 `IfcAlignment` (horizontal, vertical, cant). */
  readonly alignment?: Alignment3dSpec;
  /** Source GlobalId of the unique positioning alignment, when stated by IfcRelPositions. */
  readonly positioningAlignmentId?: string;
  /** Station and offsets in mm, only when the linear placement references
   * the axis representation of that unique positioning alignment. */
  readonly positioningStation?: {
    readonly distanceAlongMm: number;
    readonly offsetLateralMm: number;
    readonly offsetVerticalMm: number;
  };
  /** Its own placement. Absent if not supplied. Null if unreadable, so even its world bounds can't be trusted. */
  readonly placement?: ImportPlacement | null;
  /**
   * Which face of its section a member's line is (top, centre or bottom), when the file says so (a file this
   * exporter wrote says it for a beam). Absent: the file doesn't say.
   */
  readonly lineFace?: VerticalJustification;
  /** Authored rotation about the line of a rectangle. Null means an invalid declaration. Verify against the body. */
  readonly lineRoll?: { readonly degrees: number; readonly lateral: LateralJustification } | null;
  /** The depth a beam's file states as square to it, mm: its body's plumb ends are deeper on a slope. Null means an invalid declaration. Verify against the body. */
  readonly squareDepthMm?: number | null;
  /** The file says a door's or window's own origin is its place across its wall (`opening.fill_offset_mm`), and not just the wall's middle. */
  readonly standsAcross?: boolean;
  /** The file says a door's or window's own origin is the middle of its stated width, which its body can reach unevenly past. */
  readonly originAtCentre?: boolean;
  /** The sender used a nominal profile. Verify the actual corners before restoring a catalogue member. */
  readonly catalogueProfile?: boolean;
  /** A verified reference line, with no solid and at most one stated section dimension. Null if claimed but unverified. */
  readonly memberAxis?: { readonly ends: readonly [ImportPoint, ImportPoint]; readonly widthMm?: number; readonly depthMm?: number } | null;
  /** A beam's stated section, distinct from its instance name or tag. */
  readonly sectionName?: string;
  /**
   * The class the file says it is, in this model's own words (a file this exporter wrote says it for an element
   * that names its class). Absent: the file doesn't say.
   */
  readonly statedClassId?: string;
  /** Scoped native part exchange facts, separate from the IFC entity's standard name and type. */
  readonly statedPart?: { readonly classId: string; readonly category: string; readonly connectorCount: number };
  /** Property and quantity sets, by set name then property name. */
  readonly properties: Readonly<Record<string, Readonly<Record<string, ParamValue>>>>;
  /**
   * Every property set and quantity set the file gives it, its type's first, with lists, ranges, choices, tables
   * and quantities as the file writes them. A converted element keeps them (`provenance.ifcSets`); a set several
   * converted elements carry alike is stored once. Absent: the file gives none.
   */
  readonly keptSets?: readonly IfcKeptSet[];
  /**
   * Classification codes the file ties to it (`own`) and to its type object (`type`), each in the file's order. A
   * converted element stores them (`classification`), its own first, then its type's for every list it doesn't code
   * itself. Absent: the file ties none.
   */
  readonly classifications?: { readonly own: readonly ImportClassificationRef[]; readonly type: readonly ImportClassificationRef[] };
  /** Effective IFC enum attributes, separate from property sets. The reader resolves precedence between an occurrence and its type. */
  readonly enumAttributes?: Readonly<Record<string, { readonly value: string; readonly userDefined?: string }>>;
  /**
   * For a product the file has opening toward its own +y axis (an IFC door), `enumAttributes` as seen from its other
   * side: left and right change places. Absent: the way the product faces says nothing about it.
   */
  readonly turnedEnumAttributes?: ImportProduct["enumAttributes"];
  /** The file says it stands facing the way it opens (this exporter does, for a door). Absent: it doesn't say, as in files from before. */
  readonly opensTowardY?: boolean;
  /** Measured occurrence attributes, by schema name and in canonical SI. Separate from property sets. */
  readonly measuredAttributes?: Readonly<Record<string, Measure>>;
  /** Other complete readings of the same source attributes, also in canonical SI. Compare each as a unit. */
  readonly measuredAttributeAlternatives?: readonly Readonly<Record<string, Measure>>[];
  /** Length properties whose units the reader settled, by set and property name. */
  readonly lengths?: Readonly<Record<string, Readonly<Record<string, Quantity<"length">>>>>;
  /** Unitless ratios the reader could establish, by set and property name. */
  readonly ratios?: Readonly<Record<string, Readonly<Record<string, Quantity<"dimensionless">>>>>;
  /** Measured properties in canonical SI, separate from raw values. Null marks a stated measure whose unit or kind could not be resolved. */
  readonly measuredProperties?: Readonly<Record<string, Readonly<Record<string, Measure | null>>>>;
  /**
   * The values on its type object that the file names a parameter for, kept apart from its own (`properties` merges
   * the two). Every product of one type carries the same. Absent or null: it has no type, or the type has no sets.
   */
  readonly typeValues?: ImportValueSets | null;
  /** The values on the product itself that the file names a parameter for. Absent or null: it has no sets of its own. */
  readonly ownValues?: ImportValueSets | null;
  /** Overall width and height the file states (doors and windows carry them). */
  readonly overall: { readonly width: number | null; readonly height: number | null };
  readonly material: string | null;
  /** The file's stored material key, distinct from the label of an IFC material. */
  readonly materialId?: string;
  /** Sizing stated separately from the geometry of a run. The diameter is nominal, in model millimetres. */
  readonly runSizing?: {
    readonly nominalMm?: number;
    /** Validated trade type and size of a round run whose body ends at the physical faces of bends. */
    readonly tradeSize?: Extract<RunSize, { tradeSizeMm: number }>;
    readonly material?: string;
    readonly materialId?: string;
    readonly spec?: string;
    /**
     * The file's own words for the material, when the reader took `material` from them (a word another tool uses for
     * one of this model's materials) rather than from the file naming that material: for the report. Absent: the file
     * names it.
     */
    readonly materialWords?: string;
    /**
     * `nominalMm` was read from a size label another tool writes, not from a nominal diameter the file states: it is
     * kept only when it is a size listed for the material that fits the body as drawn (`importedPipeSize`).
     */
    readonly nominalFromLabel?: boolean;
    /** Incompatible label sizes must not silently fall back to the outside diameter. */
    readonly conflictingNominalLabels?: boolean;
    /** The same nominal diameter property supplied two different measured lengths. */
    readonly conflictingNominalDiameters?: boolean;
    /** A shared outside diameter cannot distinguish conflicting material names. */
    readonly conflictingMaterialLabels?: boolean;
    /** Lifted / pressurized segment on a gravity system (`flow.pumped: true`). */
    readonly pumped?: boolean;
  };
  /**
   * The sizes the file writes on a straight run, or on a bend with an arc (`ImportGeometry.roundArc`), mm as written:
   * tools write a nominal size, its metric name or an outside diameter here, so they are only compared with each other
   * and with a size already known. Absent: it writes none that could be read.
   */
  readonly writtenSizesMm?: readonly number[];
  /**
   * The length the file states for a straight run piece, mm, apart from its shape (a base quantity, or another
   * tool's own length property): it settles which way a piece drawn as a box runs. Absent: the file doesn't say.
   */
  readonly runLength?: number;
  /**
   * The file calls this run flexible in words, and its predefined type says nothing. The shape can't show that (a bent
   * rigid tube looks the same), so a rule needs these words as well as a shape it can prove. Absent: the file doesn't
   * say, or its predefined type settles it.
   */
  readonly calledFlexible?: true;
  /** The diameter the file states for a flexible run, mm, apart from its shape. Null: it states several. Absent: none. */
  readonly statedDiameter?: number | null;
  readonly ports: readonly ImportPort[];
  /**
   * The products the file makes it of (`IfcRelAggregates`), by `sourceId`, in the file's order: a roof's slabs, a
   * stair's flights and landings. Set only on a roof or a stair that has no shape of its own. Absent: none.
   */
  readonly parts?: readonly string[];
  /**
   * A fitting's make as the file names it (the library family's id) and the values of its settings, each with the
   * setting it is of (`parameter.name` is the family's key, `parameter.unit` the unit it stores a number in). Absent:
   * the file names no make.
   */
  readonly fittingMake?: { readonly family: string; readonly values: readonly ImportValue[] };
  /**
   * The material layer build-up the file gives it (`IfcMaterialLayerSetUsage` or `IfcMaterialLayerSet`), its own or
   * its type's. Absent: the file gives it none (or another kind of material).
   */
  readonly materialLayers?: ImportMaterialLayers;
  /**
   * The one plain material the file makes all of it of (an `IfcMaterial`, or a profile set of one), its own or its
   * type's. Absent: it has layers, a list of materials, or none.
   */
  readonly oneMaterial?: ImportMaterial;
}

/** One layer of a build-up as the file gives it. */
export interface ImportMaterialLayer extends ImportMaterial {
  readonly thicknessMm: number;
  /** The file says the layer is ventilated (an air gap). */
  readonly ventilated?: true;
  /** The layer's category as the file writes it (IFC4 `Category`: `LoadBearing`, `Insulation`, `Finish`, …). */
  readonly category?: string;
}

/**
 * A build-up as the file gives it: its layers in the file's order and, when the file places them (a usage), the
 * way they run and where they start. Lengths in mm; directions in the plan frame.
 */
export interface ImportMaterialLayers {
  /** The layer set's own name (`LayerSetName`). Null: the file names none. */
  readonly name: string | null;
  /** Whose association it came from: the product's own, or its type's. */
  readonly from: "occurrence" | "type";
  readonly layers: readonly ImportMaterialLayer[];
  /**
   * Where the layers lie (`IfcMaterialLayerSetUsage`). Null: the file gives the layers without saying which way
   * they run, so which face the first is on is unknown.
   */
  readonly usage: {
    /** The axis of the product's own placement the layers run across (`AXIS2` for a wall, `AXIS3` for a slab). */
    readonly direction: string;
    /** 1: the layers are built up along the axis; -1: against it. */
    readonly sense: 1 | -1;
    /** The file's offset of the first layer's face from the product's reference line or plane. */
    readonly offsetMm: number;
    /** The way the layers are built up, a unit vector in the plan frame (the axis, turned by the sense). */
    readonly towards: ImportPoint;
    /** The first layer's outer face, as a distance along `towards`. */
    readonly startMm: number;
    /** How far the product's body reaches along `towards`, nearest and furthest. Null: it has no body to measure. */
    readonly body: { readonly lo: number; readonly hi: number } | null;
  } | null;
  /** Why the build-up can't be read as layers (a layer whose thickness isn't a number). Absent: it can. */
  readonly unread?: string;
}

export interface ImportStorey {
  readonly sourceId: string;
  readonly name: string;
  /** Floor elevation in the host frame, mm. */
  readonly elevationMm: number;
  /** Set when synthesized from an IFC 4.3 infrastructure facility container (e.g. `IFCBRIDGEPART`, `IFCRAILWAYPART`). */
  readonly facilityKind?: string;
  /**
   * The height the file states for the floor (`Elevation`), mm, and how far above it (below: negative) the file's own
   * placement puts the floor, before the linked model is moved. Absent: the file states none that can be read.
   */
  readonly stated?: { readonly elevationMm: number; readonly offsetMm: number };
}

/**
 * What the file says of a group that is a served-from link: one of its members feeds the others. A reader fills it
 * from wherever its format keeps these; a value the file doesn't give is null (or empty).
 */
export interface ImportGroupLink {
  /** The network it belongs to, as the file names it (a network adapter's id). */
  readonly adapter: string | null;
  /** What kind of link the file calls it (a link role). */
  readonly role: string | null;
  /** The member that feeds the others, by `sourceId`. Null: the file doesn't say which one does. */
  readonly sourceId: string | null;
  /** The output of that member the link leaves from, in the member's own words. */
  readonly sourcePort: string | null;
  /** The numbered positions it takes on that member. Empty: none, or the file doesn't say. */
  readonly positions: readonly number[];
  /**
   * Which connector of each member it serves, by the member's `sourceId`, in the source model's own words (a
   * connector id). Absent: the file doesn't say; a member with one connector of the link's kind needs none.
   */
  readonly memberConnectors?: Readonly<Record<string, string>>;
  /** The same, as the id of the member's port in the file (`ImportPort.id`): preferred, since a port's connector id is made on import. Absent: the file doesn't say. */
  readonly memberPorts?: Readonly<Record<string, string>>;
}

/** A group in the file (an IFC distribution system, a zone): what it is, in the file's own words, and what it holds. */
export interface ImportGroup {
  readonly sourceId: string;
  readonly entity: string;
  readonly name: string | null;
  readonly predefinedType: string | null;
  readonly objectType: string | null;
  /** Its own property sets, by set name then property name, as a product's are. Absent: none. */
  readonly properties?: Readonly<Record<string, Readonly<Record<string, ParamValue>>>>;
  /**
   * The numbers among `properties` whose unit the reader could work out from the file, in SI base units (a current
   * in amperes, a length in metres), by set name then property name. A rule converts one to the unit of the field
   * it fills. Absent: none.
   */
  readonly quantities?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** What the file assigns to it, by `sourceId`, in the file's order (products, and whatever else the file groups). Absent: the reader doesn't say. */
  readonly memberIds?: readonly string[];
  /** Set when the file says the group is a served-from link. */
  readonly link?: ImportGroupLink;
  /** What the file says the group is in this model's own words (a MutinyBIM export writes them). Absent: it doesn't say. */
  readonly stated?: ImportGroupStated;
  /**
   * Set when the file has no object for this group and the reader made it from what its members say of it (the system
   * name each piece carries in its own property sets): those words, for the import report. Absent: the file has it.
   */
  readonly madeFrom?: string;
}

/** A group's kind as the file names it in this model's own words, each null when the file doesn't say. */
export interface ImportGroupStated {
  /** The registered system kind it is (a service row's id). */
  readonly systemKind: string | null;
  /** The class it is, with the values the class's fields take from its property sets. */
  readonly classId: string | null;
  /** Source-declared size bands. The planner withholds them unless this exact group was reviewed. */
  readonly pipeSlopeBands?: NonNullable<PipeDesign["slopes"]>;
  /** Exact native group metadata, independent of geometry and slope-review choices. */
  readonly pipePlanHeadings?: "any" | null;
}

/** One predecessor link between imported work-schedule tasks. */
export interface ImportTaskSequence {
  /** Predecessor task's `sourceId` (GlobalId). */
  readonly predecessorId: string;
  /** Standard sequence relation (`FS`, `SS`, `FF`, `SF`); null when the file wrote another or none. */
  readonly type: "FS" | "SS" | "FF" | "SF" | null;
  /** Raw sequence type word when `type` is null, for reporting. */
  readonly rawType?: string;
  /** Calendar-day lag (negative for lead); null when the file gave an unreadable or non-day lag. */
  readonly lagDays: number | null;
}

/** One task in an imported work schedule, with its optional dates, completion, links, nested children, and assigned products. */
export interface ImportWorkTask {
  /** The file's stable id for it (an IFC GlobalId). */
  readonly sourceId: string;
  /** Task identification (the stage id on round-trip); null when absent. */
  readonly identification: string | null;
  /** Task name; null when absent. */
  readonly name: string | null;
  readonly isMilestone: boolean;
  /** Predefined task type (`CONSTRUCTION`, `SAFETY`, ...), upper case; null when absent. */
  readonly predefinedType: string | null;
  /** Calendar start date (YYYY-MM-DD); null when absent or unreadable. */
  readonly start: string | null;
  /** Calendar finish date (YYYY-MM-DD); null when absent or unreadable. */
  readonly finish: string | null;
  /** Recorded completion ratio in `[0, 1]`; null when absent or unreadable. */
  readonly completion: number | null;
  /** Raw completion number when present in the file but outside `[0, 1]`, for reporting. */
  readonly invalidCompletion?: number;
  /** Direct nested child tasks (ordered). */
  readonly nestedTasks: readonly ImportWorkTask[];
  /** Predecessor links ending on this task. */
  readonly predecessors: readonly ImportTaskSequence[];
  /** Products assigned to this task, by product `sourceId` (GlobalId), in file order. */
  readonly assignedProductIds: readonly string[];
}

/** One work schedule read from an imported file. */
export interface ImportWorkSchedule {
  /** The file's stable id for it (an IFC GlobalId). */
  readonly sourceId: string;
  readonly name: string | null;
  readonly purpose: string | null;
  /** Predefined schedule type (`PLANNED`, `ACTUAL`, `BASELINE`, ...), upper case; null when absent. */
  readonly predefinedType: string | null;
  /** Top-level tasks controlled by this schedule, in file order. */
  readonly tasks: readonly ImportWorkTask[];
}

export interface ImportSource {
  /** What the elements remember they came from (`provenance.source`): the linked model version. */
  readonly id: string;
  /** The model's name and disciplines, for the report's words ("Main St – Acme"). */
  readonly label: string;
  readonly disciplines: readonly string[];
  readonly storeys: readonly ImportStorey[];
  readonly groups: readonly ImportGroup[];
  readonly products: readonly ImportProduct[];
  /** Work schedules read from the file, when present (#2306). */
  readonly workSchedules?: readonly ImportWorkSchedule[];
  /** Products the reader could not read. A class hint puts a skipped occurrence on its usual report line. */
  readonly unreadable: readonly {
    readonly entity: string;
    readonly count: number;
    readonly reason: string;
    readonly classHint?: Pick<ImportProduct, "predefinedType" | "objectType" | "generalEntities">;
  }[];
  /** Bounded product details from readers that opt in to an object receipt, even when none were unreadable. */
  readonly unreadableObjects?: readonly ImportUnreadableObject[];
  /** Duplicate ids across all product occurrences, including ones omitted from the bounded receipt. */
  readonly duplicateSourceIds?: readonly string[];
}

interface ImportObjectIdentity {
  readonly sourceId: string;
  readonly entity: string;
  readonly name: string | null;
}

export interface ImportUnreadableObject extends ImportObjectIdentity {
  readonly outcome: "unreadable";
  readonly reason: string;
}

export type ImportFieldValue =
  | { readonly kind: "length"; readonly value: number; readonly unit: Extract<UnitFor<"length">, "mm"> }
  | { readonly kind: "angle"; readonly value: number; readonly unit: Extract<UnitFor<"angle">, "deg"> }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "global-id"; readonly value: string }
  | { readonly kind: "ifc-entity"; readonly value: string }
  | { readonly kind: "storey-name"; readonly value: string };
export interface ImportFieldCheck {
  readonly label: string;
  readonly sourceField: string;
  readonly outcome: "preserved" | "changed" | "unread" | "not-carried";
  readonly sourceValue: ImportFieldValue | null;
  readonly branchValue: ImportFieldValue | null;
}

export type ImportFieldProbe = Pick<ImportFieldCheck, "label" | "sourceField" | "sourceValue">
  & (
    | { readonly kind: "wall-thickness" }
    | { readonly kind: "flag"; readonly key: string }
    | { readonly kind: "opening-host" }
    | { readonly kind: "opening-centre"; readonly axis: "x" | "y" }
    | { readonly kind: "opening-bottom" }
    | { readonly kind: "opening-width-axis" }
    | ImportObjectCheckProbe
  );

/** Identity and slab checks for any converted object (#2339): its IFC class, storey, distribution system, and a plain slab's bottom and thickness. */
export type ImportObjectCheckField = "class" | "storey" | "system" | "slab_bottom" | "slab_thickness";
export type ImportObjectCheckProbe = {
  readonly kind: "object-check";
  readonly field: ImportObjectCheckField;
  readonly referenceId: string;
  readonly sourceVersion: string;
  /** Exact building-storey name -> unique IFC GlobalId (`null` when multiple storeys share the name or the entry is not a building storey). */
  readonly storeyIdsByName?: Readonly<Record<string, string | null>>;
  /** Unique name of the explicit building storey when supplied alongside or instead of a storey GlobalId. */
  readonly sourceStoreyName?: string | null;
};

export type ImportObjectEvidenceRow = ImportUnreadableObject | (ImportObjectIdentity & (
  | {
    readonly outcome: "converted";
    readonly elementId: ElementId;
    readonly classLabel: string;
    readonly ambiguousSource?: true;
    readonly fieldChecks?: readonly ImportFieldCheck[];
    /** Separate from the original field checks so older report consumers may ignore angle values. */
    readonly openingGeometryChecks?: readonly ImportFieldCheck[];
    /** Class, storey, system and slab checks (#2339). Separate, so older report consumers may ignore the new value kind. */
    readonly objectChecks?: readonly (ImportFieldCheck & { readonly field: ImportObjectCheckField })[];
  }
  | { readonly outcome: "linked"; readonly reason: string }
));

export interface ImportObjectEvidence {
  /** Number of product occurrences in scope, including the ones not shown. Not a count of created records. */
  readonly total: number;
  readonly rows: readonly ImportObjectEvidenceRow[];
  /** Exact authority branch head produced by the import, not a browsing permission. */
  readonly landing?: { readonly modelId: string; readonly revision: number };
}

/** One class's line in the report. */
export interface ImportClassLine {
  readonly classId: string | null;
  /** What a person calls them ("Walls"; the file's entity name when no class knows it). */
  readonly label: string;
  readonly converted: number;
  /** Stayed on the linked model, by reason in plain words. */
  readonly linked: readonly { readonly reason: string; readonly count: number }[];
}

export interface ImportPipeSizeGroup {
  /** A selection key for this catalog revision and size, never an element id. */
  readonly id: string;
  readonly product: string;
  readonly nominalMm: number;
  readonly outsideMm: number;
  readonly minDrawnMm: number;
  readonly maxDrawnMm: number;
  readonly count: number;
  /** Products planned for conversion. A proposal can still be rejected at landing. */
  readonly planned: number;
  readonly reviewed: boolean;
  readonly examples: readonly string[];
}

/** One product a person can choose for the pipes of one unknown material. */
export interface ImportPipeMaterialProduct {
  /** A selection key for this material and product, never an element id. */
  readonly id: string;
  readonly productId: string;
  readonly product: string;
  /** Pipes of this material this product fits: drawn at the outside diameter of a size it lists. */
  readonly count: number;
  /** Pipes planned for conversion as this product. A proposal can still be rejected at landing. */
  readonly planned: number;
  readonly chosen: boolean;
}

/** Pipes whose material this model doesn't know, by the name the file gives it, and every product that fits any of them. */
export interface ImportPipeMaterialGroup {
  /** `pipeMaterialWordKey` of the name: what makes two pipes one material. Empty for pipes that name none. */
  readonly key: string;
  /** Every way the file writes the name that shares the key ("Plastic", "PLASTIC"), bounded; none for pipes that name no material. */
  readonly wordings: readonly string[];
  /** Wordings past the bound. */
  readonly moreWordings: number;
  /** Every pipe of this material that needs a choice, whether a product fits it or not. */
  readonly count: number;
  readonly examples: readonly string[];
  /** Never cut short: every product the choice has. */
  readonly products: readonly ImportPipeMaterialProduct[];
}

export interface IfcImportReport {
  readonly source: { readonly id: string; readonly label: string; readonly disciplines: readonly string[] };
  readonly converted: number;
  readonly stayLinked: number;
  /** New levels made for storeys no level matched. */
  readonly levelsAdded: readonly string[];
  /** The floor plans made with it, by name. Absent: none were asked for. */
  readonly floorPlans?: readonly string[];
  /** The branch and the first revision a finished proposal saved: an `undo` of it with `wholeImport` takes the import back in one step. Older reports have none. */
  readonly firstSave?: { readonly modelId: string; readonly revision: number };
  readonly classes: readonly ImportClassLine[];
  /** Joins between converted parts the file had and the model couldn't make, and other things to look at. */
  readonly notes: readonly string[];
  /** One sentence: "Converted 412 walls, 96 doors, 38 rooms. Left 4 roofs, 6 stairs as the linked model." */
  readonly summary: string;
  /** A bounded receipt for a finished proposal. Older reports do not have one. */
  readonly objectEvidence?: ImportObjectEvidence;
  /** Schematic bodies eligible for an explicit second proposal. Bounded independently of file size. */
  readonly pipeSizeReview?: { readonly total: number; readonly groups: readonly ImportPipeSizeGroup[] };
  /**
   * Materials this model doesn't know, each with the products a person can choose for its pipes. Bounded by material,
   * independently of file size; `leftOut` names those that couldn't be offered, and their pipes stay linked.
   */
  readonly pipeMaterialReview?: {
    readonly materials: readonly ImportPipeMaterialGroup[];
    readonly leftOut?: { readonly total: number; readonly names: readonly string[] };
  };
  /** Source-declared slope criteria. A planned criterion is not a landed record or engineering approval. */
  readonly pipeSlopeReview?: {
    readonly total: number;
    readonly groups: readonly ImportPipeSlopeReviewRow[];
  };
  /** Classification codes the file ties to its objects, and what became of them (#2145). Absent: the file ties none. */
  readonly classification?: ImportClassificationReport;
  /** Work schedules and tasks read from the file as construction stages (#2306). Absent: the file holds none. */
  readonly workSchedule?: ImportWorkScheduleReport;
}

/** One product assigned to an imported task that could not be matched to a converted element. */
export interface ImportWorkScheduleUnmatchedProduct {
  readonly taskId: string;
  readonly productId: string;
  readonly reason: string;
}

/** One task sequence link that could not be stored as a stage dependency. */
export interface ImportWorkScheduleLeftOutLink {
  readonly taskId: string;
  readonly predecessorId: string;
  readonly reason: string;
}

/** What an import did with the work schedules and tasks in its file (#2306). */
export interface ImportWorkScheduleReport {
  /** Primary work schedules read (planned / actual). */
  readonly schedules: number;
  /** Baseline work schedules paired with primary tasks. */
  readonly baselineSchedules: number;
  /** Construction stages created. */
  readonly stages: number;
  /** Milestones among the created stages. */
  readonly milestones: number;
  /** Split work segments restored from nested child tasks. */
  readonly segments: number;
  /** Stages that received baseline dates from a baseline schedule. */
  readonly baselineDates: number;
  /** Stages that received a recorded completion percentage. */
  readonly completions: number;
  /** Stage dependency links restored. */
  readonly sequences: number;
  /** Converted elements assigned to an imported stage. */
  readonly assignments: number;
  /** Assigned products in the file that could not be matched to a converted element. */
  readonly unmatchedProducts: number;
  /** First unmatched products, each with the reason (bounded). */
  readonly unmatchedProductDetails: readonly ImportWorkScheduleUnmatchedProduct[];
  /** Sequence links left out, each with the reason (bounded in `linksLeftOutDetails`). */
  readonly linksLeftOut: number;
  readonly linksLeftOutDetails: readonly ImportWorkScheduleLeftOutLink[];
}

/** One code an import didn't store, and why. */
export interface ImportClassificationLeftOut {
  /** The object's GlobalId in the file. */
  readonly sourceId: string;
  /** The code list's name as the file writes it; null when it names none. */
  readonly list: string | null;
  readonly code: string;
  readonly reason: string;
}

/** What an import did with the classification codes its file ties to objects (#2145). */
export interface ImportClassificationReport {
  /** Codes stored on converted elements. */
  readonly stored: number;
  /** Converted elements that store at least one code. */
  readonly elements: number;
  /** Each code list codes were stored under: its name in the file and the list id it was stored as, with its code count. */
  readonly lists: readonly { readonly name: string; readonly system: string; readonly codes: number }[];
  /** Codes the file has that weren't stored. They stay in the linked file. */
  readonly leftOut: number;
  /** The first of them, each with the reason (at most `IMPORT_CLASSIFICATION_LEFT_OUT_NAMED`). */
  readonly leftOutCodes: readonly ImportClassificationLeftOut[];
}

export interface ImportPipeSlopeReviewRow {
  readonly sourceGroupId: string;
  readonly name: string;
  readonly bands: NonNullable<PipeDesign["slopes"]>;
  readonly status: "not_reviewed" | "planned" | "not_planned";
}

/** What an import writes: every record new, each carrying `provenance`. */
export interface IfcImportPlan {
  readonly records: readonly BimElement[];
  /** Source ids that converted, by the element id they became. */
  readonly converted: ReadonlyMap<string, ElementId>;
  /** One destination per counted source, in report.classes order. Kept only for branch landing. */
  readonly convertedByClass?: readonly (readonly ElementId[])[];
  /** The level each storey of the file stands for, by the storey's source id: the model's own, or one this import adds. */
  readonly storeyLevels?: ReadonlyMap<string, ElementId>;
  /** Source ids that stayed linked, by the first reason the planner gave. Only when collectLinkedReasons is requested. */
  readonly linked?: ReadonlyMap<string, string>;
  readonly report: IfcImportReport;
  /** Candidate receipt for the lander. A converted candidate is not yet a landed object. */
  readonly objectEvidence?: ImportObjectEvidence;
  /** Source measurements to compare against the landed candidate, only for receipt rows that support them. */
  readonly fieldProbes?: ReadonlyMap<ElementId, readonly ImportFieldProbe[]>;
  /**
   * The mesh files the records name, by digest (`sha384:<hex>`): the caller stores every one before the records
   * land, so no part names a file that isn't kept. Only with `PlanImportOptions.meshFiles`.
   */
  readonly meshFiles?: ReadonlyMap<string, Uint8Array>;
}

/** What a rule writes for one product. */
export type ImportRuleResult =
  | {
      readonly ok: true;
      readonly records: readonly BimElement[];
      /** Its parts (`ImportProduct.parts`) these records are made of: they come in with it, not on their own. */
      readonly madeOf?: readonly string[];
      /**
       * Records hosted in its own record (the last of `records`) that the file draws as elements of their own with no
       * class here (a wall's openings nothing fills): planned right after it, each with its own provenance. Absent: none.
       */
      readonly hosted?: readonly BimElement[];
    }
  | { readonly ok: false; readonly reason: string };

/** A 2D outline helper's answer. */
export type PlanOutline = readonly Vec2[];
