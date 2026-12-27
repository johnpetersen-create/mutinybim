import { z } from "zod";
import { CONTENT_DIGEST_RE } from "../authorship/canonical";
import { dimSchema } from "../part-dim";
import { SKIN_FILE_LIMITS } from "./skin-file";
import { DETAIL_LEVELS, PLANE_AXES, partTypeRowSchema, referencePlaneSchema, sketchSchema } from "./schema";
import { isRecord, storedList } from "../stored-record";

/**
 * Part model schema 2: the solid program (contract 1.13.0). One description
 * of a part's body that the screen, sheets, clash and export all read.
 *
 * - **Profiles** are closed loops of a sketch's lines and arcs (circles,
 *   polylines and rectangles count as their edges): one outer loop and any
 *   number of holes.
 * - **Body features** make solid from profiles: extrude, revolve, sweep along
 *   a path, loft between profiles, or an imported body (a vendor's model,
 *   pinned by its content hash). Each joins (adds), cuts (removes) or
 *   intersects (keeps only the overlap), in order.
 * - **Skins** are smooth surfaces through rings of points that follow several
 *   bodies at once.
 * - **Repeat features** repeat earlier features: a pattern (in a line or
 *   around an axis) or a mirror about a reference plane. Each copy keeps its
 *   feature's operation.
 * - **Symbols** are the lines drawings use instead of (or with) the cut
 *   solid, per detail level and per view direction.
 *
 * Schema 1 (no `schema` field) still reads unchanged through
 * `anyPartModelSchema` (schema-3.ts, which holds every version's union and
 * guards); nothing upgrades a stored part. Lane G15 builds the engine; peers
 * that read schema 2 advertise the feature.
 */
export const GEOMETRY_SOLID_PROGRAM_2_FEATURE = "geometry:solid_program_2";

export const PART_MODEL_SCHEMA_2 = 2;

const ID = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
const idSchema = z.string().regex(ID, "starts with a letter; letters, digits, - and _ (48 at most)");
const nameSchema = z.string().trim().min(1).max(80);

/** Edges of one sketch, end to end, closing on themselves. */
export const profileLoopSchema = z.object({ edges: z.array(idSchema).min(1).max(400) });
export type ProfileLoop = z.infer<typeof profileLoopSchema>;

export const partProfileSchema = z.object({
  id: idSchema,
  name: nameSchema,
  /** The sketch whose entities the loops name. */
  sketch: idSchema,
  outer: profileLoopSchema,
  /** Loops inside the outer one, cut through the profile. */
  holes: z.array(profileLoopSchema).max(100).optional(),
});
export type PartProfile = z.infer<typeof partProfileSchema>;

/** An open or closed chain of a sketch's edges a sweep follows. */
export const sweepPathSchema = z.object({ sketch: idSchema, edges: z.array(idSchema).min(1).max(400) });

/** File formats an imported body may be read from. Stored as written, so a newer reader's format is kept; a reader that can't open one says so. */
export const IMPORTED_BODY_FORMATS = ["gltf", "glb", "obj"] as const;

/** A body made elsewhere, pinned so the part never changes behind its back. */
export const importedBodyRefSchema = z.object({
  /** Where the host keeps the file (a firm library or project file id). */
  fileId: z.string().min(1).max(200),
  format: z.string().regex(/^[a-z0-9]{2,10}$/, "a file format such as gltf or obj"),
  /**
   * The file's content hash. A full algorithm-agile digest (`sha256:`, `sha384:` or `sha512:` and its hex, as a mesh
   * file is named) is always taken, up to sha512's 135 characters; any other text up to 100, as before.
   */
  contentHash: z.union([z.string().regex(CONTENT_DIGEST_RE, "a content digest such as sha384:<96 hex>"), z.string().min(1).max(100)]),
  /** Millimetres per file unit (25.4 for a file drawn in inches). */
  mmPerUnit: z.number().positive().max(1e6),
  /** The file's up axis; absent: z. */
  upAxis: z.enum(["y", "z"]).optional(),
});
export type ImportedBodyRef = z.infer<typeof importedBodyRefSchema>;

const point3Schema = z.object({ x: dimSchema, y: dimSchema, z: dimSchema });

const bodyBase = {
  id: idSchema,
  name: nameSchema,
  /** join: solid; cut: void (removes material); intersect: keeps only the overlap. */
  operation: z.enum(["join", "cut", "intersect"]),
  /** Detail levels it shows at; absent: all. */
  visibility: z.array(z.enum(DETAIL_LEVELS)).min(1).max(3).optional(),
  material: z.string().trim().min(1).max(80).optional(),
  /** Holds the part up (a hanger wire, rod or bracket): clearance zones are measured from the solids that don't say this. Solids (`join`) only. */
  support: z.boolean().optional(),
};

const repeatBase = {
  id: idSchema,
  name: nameSchema,
  /** Earlier features it repeats (body or repeat features). */
  features: z.array(idSchema).min(1).max(200),
};

/** A peer that advertises this stores and draws skins; an older one refuses the feature, so writers refuse first. */
export const GEOMETRY_PART_SKIN_1_FEATURE = "geometry:part_skin_1";

/** As above, for skins whose surface is in a file beside the model (`surface`). */
export const GEOMETRY_PART_SKIN_2_FEATURE = "geometry:part_skin_2";

/** The most one skin holds as written, and draws once smoothed. */
export const SKIN_LIMITS = { patches: 1000, rings: 400, around: 256, points: 24_000, regions: 200, smooth: 3, drawnVertices: 200_000 } as const;
export const DEFAULT_SKIN_SMOOTH = 2;
/** Points round a ring drawn as a circle, when its patch doesn't say. */
export const DEFAULT_SKIN_AROUND = 8;

const direction3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const shareSchema = z.number().min(0).max(1);
const skinRingBase = {
  /** The bodies this ring follows, and how much each counts: one number for the ring, or one for each of its points. Points it leaves at 0 follow the nearest, as all do when it's absent. */
  follow: z.record(idSchema, z.union([shareSchema, z.array(shareSchema).max(SKIN_LIMITS.around)])).optional(),
  /** The surface breaks here instead of curving: a hem, a brim, the rim of a cap. */
  sharp: z.boolean().optional(),
};
export const skinRingSchema = z.union([
  /** x, y, z of each point in turn, in the part's frame as drawn. */
  z.object({ points: z.array(z.number().finite()).min(6).max(SKIN_LIMITS.around * 3), ...skinRingBase }),
  /** A circle, or an ellipse with `across`, square to the way from ring to ring. */
  z.object({
    at: point3Schema,
    /** 0 for an end that closes to a point. */
    radius: dimSchema,
    /** Half its size the other way, square to `toward`. Absent: `radius`. */
    across: dimSchema.optional(),
    /** The way it faces. Absent: along the rings either side. */
    facing: direction3Schema.optional(),
    /** Where its first point is, from its middle. Absent: behind (-x), or below for one that faces along x. */
    toward: direction3Schema.optional(),
    ...skinRingBase,
  }),
]);
export type SkinRing = z.infer<typeof skinRingSchema>;

const spanSchema = z.tuple([z.number().int().min(0), z.number().int().min(0)]);
export const SKIN_ENDS = ["open", "closed", "first", "last", "joined"] as const;
export const skinPatchSchema = z.object({
  /** Every ring has as many points, joined to the same ones of the next ring. */
  rings: z.array(skinRingSchema).min(2).max(SKIN_LIMITS.rings),
  /** Points in a ring drawn as a circle. */
  around: z.number().int().min(3).max(SKIN_LIMITS.around).optional(),
  /** Each ring is a line from edge to edge, not a loop: cloth, a leaf, a flap. */
  sheet: z.boolean().optional(),
  /** Which ends get a flat lid; `joined`: the last ring meets the first. Absent: every end no other patch carries on from. For a round end, close the last ring to a point (radius 0). */
  ends: z.enum(SKIN_ENDS).optional(),
  /** Faces left out, between two rings, two points round, or both: an opening, or somewhere another patch grows from. */
  holes: z.array(z.object({ rings: spanSchema.optional(), points: spanSchema.optional() })).max(64).optional(),
  /** Absent: the skin's. */
  material: z.string().trim().min(1).max(80).optional(),
  /** Another material between two rings, two points round, or both. A later one wins. */
  materials: z.array(z.object({ material: z.string().trim().min(1).max(80), rings: spanSchema.optional(), points: spanSchema.optional() })).max(64).optional(),
});
export type SkinPatch = z.infer<typeof skinPatchSchema>;

/** A soft ball in the part's frame as drawn. What is in it follows one body, most at its middle and not at all at its edge. */
export const skinRegionSchema = z.object({
  body: idSchema,
  at: point3Schema,
  /** One radius, or one along each of the part's axes. */
  radius: z.union([dimSchema, z.tuple([dimSchema, dimSchema, dimSchema])]),
  /** How much it follows at the middle. Absent: 1, all of it. */
  strength: z.number().min(0).max(1).optional(),
});
export type SkinRegion = z.infer<typeof skinRegionSchema>;

const materialNameSchema = z.string().trim().min(1).max(80);
/** A surface drawn in another program, in a file beside the model (`skin-file.ts`). */
export const skinSurfaceSchema = z.object({
  /** The `mesh_file` record that keeps it. */
  fileId: z.string().min(1).max(200),
  contentHash: z.string().regex(CONTENT_DIGEST_RE, "a content digest such as sha384:<96 hex>"),
  /** The body each of the file's bones goes with, in the file's order. Several may go with one. */
  bones: z.array(idSchema).min(1).max(SKIN_FILE_LIMITS.bones),
  /** What each of the file's materials is here, in the file's order. Absent: the skin's own. */
  materials: z.array(materialNameSchema).min(1).max(SKIN_FILE_LIMITS.materials).optional(),
});
export type SkinSurfaceRef = z.infer<typeof skinSurfaceSchema>;

export const featureSchema2 = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("extrude"),
    ...bodyBase,
    profile: idSchema,
    /** Distances along the profile sketch plane's normal; end beyond start. */
    start: dimSchema,
    end: dimSchema,
  }),
  z.object({
    kind: z.literal("revolve"),
    ...bodyBase,
    profile: idSchema,
    /** A line in the profile's sketch (usually a construction line) to revolve about. */
    axis: idSchema,
    startAngle: dimSchema,
    endAngle: dimSchema,
  }),
  z.object({
    kind: z.literal("sweep"),
    ...bodyBase,
    profile: idSchema,
    path: sweepPathSchema,
  }),
  z.object({
    kind: z.literal("loft"),
    ...bodyBase,
    /** Two or more profiles on different planes, in order along the loft. */
    profiles: z.array(idSchema).min(2).max(20),
    /** Straight faces between profiles instead of smooth ones. */
    ruled: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("imported"),
    ...bodyBase,
    body: importedBodyRefSchema,
    /** Where the file's origin goes in the part's frame. */
    at: point3Schema,
    /** Turn about z, degrees. */
    rotationDeg: dimSchema.optional(),
  }),
  z.object({
    kind: z.literal("pattern"),
    ...repeatBase,
    arrangement: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("linear"), axis: z.enum(PLANE_AXES), count: dimSchema, spacing: dimSchema }),
      /** Around an axis parallel to `axis` through `center`; `angle` is the whole spread (360 for a full turn). */
      z.object({ kind: z.literal("circular"), axis: z.enum(PLANE_AXES), center: point3Schema, count: dimSchema, angle: dimSchema }),
    ]),
  }),
  z.object({
    kind: z.literal("mirror"),
    ...repeatBase,
    /** A reference plane (built-in or the model's own). */
    plane: idSchema,
  }),
  /**
   * One smooth surface through rings of points that follows several bodies at
   * once, so it bends where rigid solids come apart (`skin.ts`). Points in the
   * same place are one point, so patches grow out of each other. Cuts don't
   * reach it, and no body lists it: `follow` says what it goes with.
   */
  z.object({
    kind: z.literal("skin"),
    ...bodyBase,
    operation: z.literal("join"),
    /** The bodies it may follow, `ground` included. Absent: all of them. */
    follow: z.array(idSchema).min(1).max(100).optional(),
    /** Times each face is cut in four at fine detail. Coarser levels take fewer. */
    smooth: z.number().int().min(0).max(SKIN_LIMITS.smooth).optional(),
    /** Drawn from inside too. A patch that is a sheet always is. */
    bothSides: z.boolean().optional(),
    /** Empty when `surface` says where its shape is. */
    patches: z.array(skinPatchSchema).max(SKIN_LIMITS.patches),
    surface: skinSurfaceSchema.optional(),
    regions: z.array(skinRegionSchema).max(SKIN_LIMITS.regions).optional(),
  }),
]);
export type PartFeature2 = z.infer<typeof featureSchema2>;
export type SkinFeature = Extract<PartFeature2, { kind: "skin" }>;

/** What each of a skin's surfaces wears, in turn: undefined for one that wears the skin's own. */
export function skinWears({ patches, surface }: SkinFeature): (string | undefined)[] {
  const named = surface?.materials;
  return [...storedList(patches).flatMap((p) => [p.material, ...storedList(p.materials).map((m) => m.material)]), ...(surface ? (Array.isArray(named) ? named : [undefined]) : [])];
}

/**
 * The skin with what its surfaces wear changed by `to`: every patch and span that names a material, and each of its
 * file's. Reads the same places as `skinWears`.
 */
export function mapSkinWears(skin: SkinFeature, to: <M extends string | undefined>(material: M) => M | string): SkinFeature {
  const worn = <T extends { readonly material?: string | undefined }>(of: T): T => (isRecord(of) && of.material !== undefined ? { ...of, material: to(of.material) } : of);
  const { patches, surface } = skin;
  return {
    ...skin,
    ...(Array.isArray(patches) ? { patches: patches.map((p) => worn(isRecord(p) && Array.isArray(p.materials) ? { ...p, materials: p.materials.map(worn) } : p)) } : {}),
    ...(surface && Array.isArray(surface.materials) ? { surface: { ...surface, materials: surface.materials.map((m) => to(m)) } } : {}),
  };
}

/** Directions a symbol is drawn for: from above (plans), from below (reflected ceiling plans), and the four sides. */
export const PART_SYMBOL_VIEWS = ["plan", "below", "front", "back", "left", "right"] as const;
export type PartSymbolView = (typeof PART_SYMBOL_VIEWS)[number];

export const partSymbolTextSchema = z.object({
  at: z.tuple([dimSchema, dimSchema]),
  text: z.string().min(1).max(40),
  heightMm: z.number().positive().max(1000),
  anchor: z.enum(["start", "middle", "end"]).optional(),
});

export const partSymbolSchema = z.object({
  id: idSchema,
  name: nameSchema,
  view: z.enum(PART_SYMBOL_VIEWS),
  /** Detail levels it is drawn at. */
  detailLevels: z.array(z.enum(DETAIL_LEVELS)).min(1).max(3),
  /** The sketch whose lines are the symbol (on a plane square to the view). Optional when `symbolId` or `texts` supplies the symbol. */
  sketch: idSchema.optional(),
  /** Coordinate units: "model" (default) or "paper" (annotative paper mm, scaled by view scale). */
  units: z.enum(["model", "paper"]).optional(),
  /** Minimum plotted paper span (mm) when `units` is "model": draws true size when larger, clamps up uniformly around (0, 0) when zoomed out. */
  minPaperMm: z.number().positive().max(100).optional(),
  /** Line weight for the symbol's strokes. */
  pen: z.enum(["thin", "medium", "wide", "heavy"]).optional(),
  /** When true, closed shapes in this symbol fill solid black. */
  filled: z.boolean().optional(),
  /** When true, closed shapes in this symbol draw an opaque white mask behind the strokes. */
  mask: z.boolean().optional(),
  /** Optional registered symbol id from SYMBOL_POINT to draw instead of a sketch. */
  symbolId: z.string().min(1).max(120).optional(),
  /** Optional text labels inside or beside the symbol (in the symbol's units). */
  texts: z.array(partSymbolTextSchema).max(32).optional(),
});
export type PartSymbol = z.infer<typeof partSymbolSchema>;

export const partModelSchema2 = z.object({
  schema: z.literal(PART_MODEL_SCHEMA_2),
  /** Groups the sizes of one definition (each saved type's id starts with it). */
  id: idSchema,
  referencePlanes: z.array(referencePlaneSchema).max(100),
  sketches: z.array(sketchSchema).max(200),
  profiles: z.array(partProfileSchema).max(200),
  features: z.array(featureSchema2).max(400),
  symbols: z.array(partSymbolSchema).max(100),
  /** What plans draw: the solid, only the symbol lines, or both. */
  planDisplay: z.enum(["model", "symbol", "both"]),
  /** The types table: named sizes of this definition. */
  types: z.array(partTypeRowSchema).max(200),
});
export type PartModel2 = z.infer<typeof partModelSchema2>;
