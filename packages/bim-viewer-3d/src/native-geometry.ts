/**
 * Kernel model -> renderable solids. Pure and deterministic (no three.js), so
 * the shapes can be unit-tested and diffed by element id + version.
 *
 * Every element stands on its own level's elevation (`floorOf`). ElevationRules
 * give the heights the kernel doesn't carry (an older duct's centreline above
 * its floor), and a floor only for a model with no level records.
 */
import {
  beamDimensions,
  beamSectionMesh,
  columnSectionHolePlan,
  columnSectionPlan,
  uprightSectionMesh,
  componentBaseMm,
  componentHeightMm,
  rectangularBeamPrism,
  rolledBeamMesh,
  colourNumber,
  columnVerticalSpan,
  slabTop,
  FITTING_FAMILY_POINT,
  faceOpeningMesh,
  isFaceConnection,
  cutsStraightEnd,
  drawsLibraryBody,
  fittingBody,
  fittingMesh,
  openSectionTubes,
  flexRings,
  insulationEnvelope,
  nextStoryLevel,
  partGeometryReady,
  partModelReady,
  importedBodiesEpoch,
  fileShapesLoaded,
  partMaterialMeshes,
  partDrawnMeshes,
  partDrawnSkins,
  partSkinSteps,
  partModelHasSkins,
  type PartDrawnSkin,
  type Steps,
  partFeatureMeshes,
  partMesh,
  lyingMesh,
  mountedPositions,
  partToWorld,
  placedGeometry,
  placedIntakePrimitives,
  routeJoinFace,
  segmentRings,
  straightPiece,
  styleOfSystemId,
  drawnWidth,
  sizeHeight,
  sizeWidth,
  type BimElement,
  type ElementId,
  type FittingFamilyRow,
  type FittingMesh,
  type MaterialDef,
  type ModelState,
  type PartInstance,
  type PhaseStanding,
  type PartTypeDefinition,
  type PartTypeElement,
  type PartDrawnMesh,
  type PartVisualAsset,
  type Partition,
  type Profile,
  type ResolvedPrimitive,
  type Ring,
  type RouteJoin,
  type RunFitting,
  type RunPoint,
  type RunSegment,
  elementEntries, elementsOfKind,
  levelOf as kernelLevelOf,
  asCeiling,
  ceilingBody,
  hostElevation,
  hostSolidBlocks,
  wallBodyProfile,
  hostVoidsOf,
  kindRowOf,
  activeClassRegistry,
  classSolidsOf,
  hasClassSolids,
  asElementId,
  fittingsShowingFinishOf,
  instanceMaterial,
  materialOf,
  partMaterial,
  partOwnMaterial,
  MATERIAL_ID_KEY,
  GROUND_BODY,
  resolveElementFaceMaterials,
  resolveElementSurfaceMaterial,
  tessellateSweptDisk,
  type ClassSolidPart,
  type KindSolidShape,
  type Level,
  type Vec2,
  wholePlates,
} from "@permitzip/bim-kernel";
import { activePackSet, withModelPacks } from "@permitzip/bim-kernel/packs";
import { kernelToScene, MM, planAngleToSceneYaw, type Vec3Tuple } from "./coords";
import { buildProfileRunSolids } from "./cable-tray-geometry";
import { PART_GROUP } from "./group-style";
import type { PaintSurface } from "./paint-uvs";
import { clipHalfPlane2d, prismsSolid, type PrismBlock, type TravelRange } from "./prism-mesh";
import { wallPlateSolid } from "./wall-plate";

export type SolidShape = "box" | "cylinder" | "mesh";

/** Render groups: one material per group, so the scene draws a handful of instanced batches. */
export type RenderGroup =
  | "duct"
  | "duct_fitting"
  | "terminal"
  | "equipment"
  | "pipe"
  | "electrical"
  | "sprinkler"
  | "wall"
  | "slab"
  | "structure"
  /** Ground: a kind that answers `surfaceQuery` (graded terrain). What is built flush with it shows. */
  | "ground"
  | "riser"
  | "furnishing"
  /** The outside face of wrapped duct, drawn see-through over the metal. */
  | "insulation"
  /** A mounting plane: see-through, and a surface parts are placed on. */
  | "mounting_plane"
  /** What fills a host's void by its class body (frames, sills, louvre blades). */
  | "filler"
  /** What moves to close an opening: a leaf that swings, slides or folds, a section or curtain that lifts. */
  | "closure"
  /** A class body's `glazing` parts: see-through. */
  | "glazing"
  /** A class body's `translucent` parts: semi-transparent envelope over embedded solids. */
  | "translucent";

export interface Solid {
  readonly elementId: ElementId;
  readonly version: number;
  readonly group: RenderGroup;
  readonly shape: SolidShape;
  /** Scene metres. */
  readonly center: Vec3Tuple;
  /** Box: length along local X, height (scene Y), depth (local Z). Cylinder: length along local X, diameter. */
  readonly size: Vec3Tuple;
  /** Rotation about the scene up axis, radians. Cylinders along X when `vertical` is false. */
  readonly yaw: number;
  readonly vertical?: boolean;
  /** Boxes and lying cylinders: rise along local X, radians (a drain's fall is negative). */
  readonly pitch?: number;
  /** Shape "mesh": the plan rectangle of a thin body (a sloped beam), about `center`, so the plan pick finds it between pick rays. Half sizes in scene metres; `yaw` as on a box. */
  readonly planFootprint?: { readonly halfLength: number; readonly halfWidth: number; readonly yaw: number };
  /** Shape "mesh": triangles in scene metres, relative to `center` (sheet-metal fittings, terrain TINs). */
  readonly mesh?: {
    readonly positions: Float32Array;
    readonly indices: Uint32Array;
    readonly uvs?: Float32Array;
    /** Exclusive index limits of closed prisms. Arbitrary meshes (terrain, sheet metal) may be open. */
    readonly prismEnds?: readonly number[];
    readonly travel?: readonly TravelRange[];
  };
  /** 0xRRGGBB: the run's system colour, over the group's (pipe and duct runs on a system). */
  readonly tint?: number;
  /** Registered `kernel.material` id for PBR color, roughness, metalness and procedural texture. */
  readonly materialId?: string;
  /** The material itself, when a part type brings its own: no registry or model holds it. */
  readonly finish?: MaterialDef;
  /** Shape "mesh": the bodies it joins, each as drawn, in the part's frame (`PartMaterialMesh.drawn`), so what is painted on one stays put as its joints move. */
  readonly drawn?: readonly PaintSurface[];
  /** The plan turn of the part it belongs to, radians, when its sides are to be named in that part's frame rather than its own. */
  readonly partYaw?: number;
  /** Optional high-fidelity visual glTF/GLB asset mounted in 3D shaded/realistic modes instead of the fallback solid. */
  readonly visualAsset?: PartVisualAsset;
  /** Anchor position (scene metres) & plan yaw (radians) for mounting `visualAsset` at the part's true insertion point. */
  readonly visualAnchor?: { readonly position: Vec3Tuple; readonly yaw: number };
}

export interface ElevationRules {
  /** Elevation of a level's floor (mm), for an element whose model has no record of its level. */
  readonly levelElevationMm: (level: string) => number;
  /** Duct centreline above its level's floor (mm). */
  readonly ductCenterAboveFloorMm: number;
  /** Ceiling (diffuser face) above floor (mm). */
  readonly ceilingAboveFloorMm: number;
  /** Equipment body height (mm). */
  readonly equipmentHeightMm: number;
  /** Floor-to-floor height, for walls and risers (mm). */
  readonly floorToFloorMm: number;
}

const LEVEL_NUMBER = /(\d+)/;

export const DEFAULT_ELEVATIONS: ElevationRules = {
  levelElevationMm: (level) => {
    const n = Number(LEVEL_NUMBER.exec(level)?.[1] ?? "1");
    return Math.max(0, n - 1) * 4200;
  },
  ductCenterAboveFloorMm: 3200,
  ceilingAboveFloorMm: 2743,
  equipmentHeightMm: 1100,
  floorToFloorMm: 4200,
};

const TERMINAL_FACE_MM = 600;
const TERMINAL_DEPTH_MM = 60;

function levelOf(partition: Partition | undefined): string {
  return partition?.level ?? "L1";
}

/** The floor (mm) an element stands on: its level's real elevation (the kernel's `levelOf`); the rules' guess only when the model has no record of that level. */
function floorOf(el: BimElement, rules: ElevationRules, model: ModelState | undefined): number {
  const level = model ? kernelLevelOf(model.elements, el) : null;
  return level ? level.elevationMm : rules.levelElevationMm(levelOf(el.partition));
}

function profileSize(profile: Profile): { width: number; height: number; round: boolean } {
  return profile.shape === "rect"
    ? { width: profile.width, height: profile.height, round: false }
    : { width: profile.diameter, height: profile.diameter, round: true };
}

function networkGroup(el: { readonly service?: string }, fallback: RenderGroup): RenderGroup {
  switch (el.service) {
    case "water":
      return "pipe";
    case "power":
      return "electrical";
    case "sprinkler":
      return "sprinkler";
    default:
      return fallback;
  }
}

/**
 * A placed part's solids from its type's primitives: boxes and cylinders as
 * they are, extrusions as their outline pushed up (a mesh). Heights are the
 * level's elevation plus the part's offset.
 */
export function partSolids(part: PartInstance, type: PartTypeElement, levelElevationMm: number): Solid[] {
  const group = PART_GROUP[type.definition.category];
  // Keep unnamed pieces unpainted so elementSolids can apply the type's finish.
  const base = { elementId: part.id, version: part.version, group };
  // Until the geometry engine has loaded, a modeled part draws as its features' bounding boxes (below); the session says so and redraws once it is ready.
  // A part that takes a shape from a file this host hasn't loaded draws nothing (the session says which), never a box.
  if (partModelReady(type.definition) && !fileShapesLoaded(type.definition.model?.features)) return [];
  const out =
    type.definition.model && partModelReady(type.definition)
      ? [...modeledPartSolids(part, type, levelElevationMm, base), ...primitiveSolids(part, type.definition, placedIntakePrimitives(type, part), levelElevationMm, base)]
      : primitiveSolids(part, type.definition, placedGeometry(type, part), levelElevationMm, base);
  const visualAsset = type.definition.visualAsset;
  if (visualAsset && out.length > 0 && out[0]) {
    const visualAnchor = {
      position: kernelToScene(part.position.x, part.position.y, levelElevationMm + part.offsetMm),
      yaw: (part.rotationDeg * Math.PI) / 180,
    };
    out[0] = { ...out[0], visualAsset, visualAnchor };
  }
  return out;
}

/** Whether a modeled part's own solids can be drawn now: the engine and the files it takes its shapes from have loaded. */
const drawsNow = (def: PartTypeDefinition) => partModelReady(def) && fileShapesLoaded(def.model?.features);

/** What every solid of a part starts from; its finish is the body's, when that names one. */
interface PartSolidBase {
  readonly elementId: ElementId;
  readonly version: number;
  readonly group: RenderGroup;
  readonly materialId?: string;
  readonly finish?: MaterialDef;
  readonly partYaw?: number;
}

/** The material a body names, as a solid carries it. */
function bodyFinish(definition: PartTypeDefinition, ref: string | undefined): { readonly materialId?: string; readonly finish?: MaterialDef } {
  if (!ref) return {};
  const own = partOwnMaterial(definition, ref);
  return own ? { materialId: own.id, finish: own } : { materialId: partMaterial(definition, ref)?.id ?? ref };
}

/** Boxes, cylinders and extrusions as they are, placed with the part. */
function primitiveSolids(part: PartInstance, definition: PartTypeDefinition, prims: readonly ResolvedPrimitive[], levelElevationMm: number, base: PartSolidBase): Solid[] {
  const yaw = (part.rotationDeg * Math.PI) / 180;
  const at = (lx: number, ly: number, lz: number) => {
    const w = partToWorld(part, { x: lx, y: ly });
    return kernelToScene(w.x, w.y, levelElevationMm + part.offsetMm + lz);
  };
  const out: Solid[] = [];
  for (const prim of prims) {
    const finish = bodyFinish(definition, prim.material);
    const solidBase = { ...base, ...finish, partYaw: yaw };
    if (prim.kind === "box") {
      const [sx, sy, sz] = prim.size;
      if (sx <= 0 || sy <= 0 || sz <= 0) continue;
      out.push({ ...solidBase, shape: "box", center: at(prim.center[0], prim.center[1], prim.center[2]), size: [sx * MM, sz * MM, sy * MM], yaw });
    } else if (prim.kind === "cylinder") {
      if (prim.radius <= 0 || prim.height <= 0) continue;
      const d = prim.radius * 2 * MM;
      const center = at(prim.center[0], prim.center[1], prim.center[2]);
      if (prim.axis === "z") out.push({ ...solidBase, shape: "cylinder", center, size: [prim.height * MM, d, d], yaw, vertical: true });
      else out.push({ ...solidBase, shape: "cylinder", center, size: [prim.height * MM, d, d], yaw: prim.axis === "x" ? yaw : yaw + Math.PI / 2 });
    } else if (prim.kind === "lying_extrusion") {
      // Stood on its side: its cross-section pushed along the part's x, notches and all (its box if it can't be meshed).
      const shape = lyingMesh(prim);
      if (shape.indices.length) out.push(partFrameMeshSolid(shape, part, levelElevationMm, solidBase));
    } else {
      // Its outline pushed up, notches and all, as walls are drawn.
      if (prim.profile.length < 3 || prim.height <= 0) continue;
      const z0 = levelElevationMm + part.offsetMm + prim.z;
      const solid = prismsSolid(base.elementId, base.version, base.group, [{ outline: prim.profile.map((q) => partToWorld(part, q)), z0, z1: z0 + prim.height }]);
      if (solid) out.push({ ...solid, ...(base.materialId ? { materialId: base.materialId } : {}), ...finish, partYaw: yaw });
    }
  }
  return out;
}

/** A mesh in the part's own frame (mm, already mounted), placed with the part like a modeled part's mesh. */
function partFrameMeshSolid(
  local: { readonly positions: ArrayLike<number>; readonly indices: Uint32Array },
  part: PartInstance,
  levelElevationMm: number,
  base: PartSolidBase,
): Solid {
  const positions = new Float32Array(local.positions.length);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < local.positions.length; i += 3) {
    const x = local.positions[i] ?? 0;
    const y = local.positions[i + 1] ?? 0;
    const z = local.positions[i + 2] ?? 0;
    positions[i] = x * MM;
    positions[i + 1] = z * MM;
    positions[i + 2] = -y * MM;
    [x, y, z].forEach((v, k) => {
      lo[k] = Math.min(lo[k] ?? v, v);
      hi[k] = Math.max(hi[k] ?? v, v);
    });
  }
  const span = (k: number) => (Number.isFinite(lo[k]) ? (hi[k] ?? 0) - (lo[k] ?? 0) : 0);
  return {
    ...base,
    shape: "mesh",
    center: kernelToScene(part.position.x, part.position.y, levelElevationMm + part.offsetMm),
    size: [span(0) * MM, span(2) * MM, span(1) * MM],
    yaw: (part.rotationDeg * Math.PI) / 180,
    mesh: { positions, indices: local.indices },
  };
}

interface SceneMesh {
  positions: Float32Array;
  indices: Uint32Array;
  size: Vec3Tuple;
}

/** Scene-metre buffers per kernel mesh and mount: every placed copy of one size, mounted the same way, shares them. */
const sceneMeshes = new WeakMap<object, Map<string, SceneMesh>>();

function localMeshToSceneSolid(
  local: { readonly positions: Float32Array; readonly indices: Uint32Array },
  part: PartInstance,
  levelElevationMm: number,
  base: PartSolidBase,
  drawn?: readonly PaintSurface[],
): Solid {
  const key = part.mount ?? "as_drawn";
  let byMount = sceneMeshes.get(local);
  if (!byMount) {
    byMount = new Map();
    sceneMeshes.set(local, byMount);
  }
  let scene = byMount.get(key);
  if (!scene) {
    const mounted = mountedPositions(local.positions, part.mount);
    const positions = new Float32Array(mounted.length);
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < mounted.length; i += 3) {
      const x = mounted[i] ?? 0;
      const y = mounted[i + 1] ?? 0;
      const z = mounted[i + 2] ?? 0;
      positions[i] = x * MM;
      positions[i + 1] = z * MM;
      positions[i + 2] = -y * MM;
      [x, y, z].forEach((v, k) => {
        lo[k] = Math.min(lo[k] ?? v, v);
        hi[k] = Math.max(hi[k] ?? v, v);
      });
    }
    const span = (k: number) => (Number.isFinite(lo[k]) ? (hi[k] ?? 0) - (lo[k] ?? 0) : 0);
    scene = { positions, indices: local.indices, size: [span(0) * MM, span(2) * MM, span(1) * MM] };
    byMount.set(key, scene);
  }
  return {
    ...base,
    shape: "mesh",
    center: kernelToScene(part.position.x, part.position.y, levelElevationMm + part.offsetMm),
    size: scene.size,
    yaw: (part.rotationDeg * Math.PI) / 180,
    mesh: { positions: scene.positions, indices: scene.indices },
    ...(drawn ? { drawn } : {}),
  };
}

/**
 * A modeled part as one mesh solid per distinct feature material. Vertices stay
 * in the part's own frame (mounted, then rotated by `yaw` when drawn), so the
 * buffers are shared by every part of the same size and mount.
 */
function modeledPartSolids(part: PartInstance, type: PartTypeElement, levelElevationMm: number, base: PartSolidBase): Solid[] {
  const buckets = partMaterialMeshes(type.definition, part.values, "fine");
  if (buckets.length <= 1) {
    const single = buckets[0];
    const local = single ? single.mesh : partMesh(type.definition, part.values, "fine");
    return [localMeshToSceneSolid(local, part, levelElevationMm, { ...base, ...bodyFinish(type.definition, single?.material) }, single?.drawn)];
  }
  return buckets.map((bucket) => localMeshToSceneSolid(bucket.mesh, part, levelElevationMm, { ...base, ...bodyFinish(type.definition, bucket.material) }, bucket.drawn));
}

/** One body of a placed part in one finish, drawn as its joints leave it at 0. */
export interface PartBodySolid {
  readonly bodyId: string;
  /** The one drawn feature this is, when it was asked for feature by feature. */
  readonly feature?: string;
  readonly solid: Solid;
}

/**
 * A placed part that moves, body by body, in the finishes `elementSolids`
 * gives it. Its buffers are shared by every part of the same size and mount.
 * Empty for a part with no bodies and joints, or before the geometry engine
 * has loaded.
 */
export function partBodySolids(part: PartInstance, rules: ElevationRules, model: ModelState): PartBodySolid[] {
  const type = model.elements[part.typeId];
  if (part.planned !== undefined || type?.kind !== "part_type" || !type.definition.model || !drawsNow(type.definition)) return [];
  const floor = floorOf(part, rules, model);
  const base = { elementId: part.id, version: part.version, group: PART_GROUP[type.definition.category] };
  return withModelPacks(model.modelId, () => partDrawnMeshes(type.definition, part.values, "fine").flatMap(({ bodyId, material, mesh, drawn }) => {
    const solid = localMeshToSceneSolid(mesh, part, floor, { ...base, ...bodyFinish(type.definition, material) }, drawn);
    return finishedSolids(part, [solid], model).map((finished) => ({ bodyId, solid: finished }));
  }));
}

/** A placed part to carry about, whatever its type: body by body when it moves, else in one piece by finish. */
export function partCarriedSolids(part: PartInstance, rules: ElevationRules, model: ModelState): PartBodySolid[] {
  const bodies = partBodySolids(part, rules, model);
  return bodies.length > 0 ? bodies : elementSolids(part, rules, model).map((solid) => ({ bodyId: GROUND_BODY, solid }));
}

/** Where a placed part's own axes stand: a solid with nothing in it. */
export function partPlace(part: PartInstance, rules: ElevationRules, model: ModelState): Solid {
  const nothing = { positions: new Float32Array(), indices: new Uint32Array(), triangleCount: 0, bounds: { min: [0, 0, 0], max: [0, 0, 0] } } as const;
  return localMeshToSceneSolid(nothing, part, floorOf(part, rules, model), { elementId: part.id, version: part.version, group: "equipment" });
}

/** A placed part feature by feature, so solids that touch can move apart. Empty for a part no solid model draws. */
export function partFeatureSolids(part: PartInstance, rules: ElevationRules, model: ModelState): PartBodySolid[] {
  const type = model.elements[part.typeId];
  if (part.planned !== undefined || type?.kind !== "part_type" || !type.definition.model || !drawsNow(type.definition)) return [];
  const floor = floorOf(part, rules, model);
  const base = { elementId: part.id, version: part.version, group: PART_GROUP[type.definition.category] };
  return withModelPacks(model.modelId, () => partFeatureMeshes(type.definition, part.values, "fine").flatMap(({ bodyId, feature, material, mesh, drawn }) => {
    const solid = localMeshToSceneSolid(mesh, part, floor, { ...base, ...bodyFinish(type.definition, material) }, drawn);
    return finishedSolids(part, [solid], model).map((finished) => ({ bodyId, feature, solid: finished }));
  }));
}

/** One body of a part type in one finish, in the part's own frame (millimetres, Z up), drawn as its joints leave it at 0. */
export interface PartTypeMesh {
  readonly bodyId: string;
  readonly group: RenderGroup;
  readonly materialId?: string;
  /** As on `Solid`. */
  readonly finish?: MaterialDef;
  readonly mesh: PartDrawnMesh["mesh"];
}

/** A part type's solids body by body, for a host that draws it where no part stands (its skins: `partTypeSkins`). Empty before the geometry engine or a body's file has loaded. */
export function partTypeMeshes(definition: PartTypeDefinition, modelId: ModelState["modelId"]): PartTypeMesh[] {
  if (!definition.model || !drawsNow(definition)) return [];
  const group = PART_GROUP[definition.category];
  const own = definition.typeValues[MATERIAL_ID_KEY] ?? definition.typeValues.material_id;
  return withModelPacks(modelId, () => {
    const drawn = partDrawnMeshes(definition);
    const still = drawn.length > 0 || partModelHasSkins(definition.model) ? [] : partMaterialMeshes(definition).map((m) => ({ ...m, bodyId: GROUND_BODY }));
    return [...drawn, ...still].map(({ bodyId, material, mesh }) => {
      const finish = material ?? (typeof own === "string" && own ? own : undefined);
      return { bodyId, group, mesh, ...bodyFinish(definition, finish) };
    });
  });
}

/** One skin of a part type (a smooth surface that follows several bodies), in the part's own frame (millimetres, Z up), every joint at 0. */
export interface PartTypeSkin {
  readonly group: RenderGroup;
  /** What its vertices' body numbers count in. */
  readonly bodies: readonly string[];
  /** The box of the points that follow each body. */
  readonly boxes: PartDrawnSkin["boxes"];
  /** Fine, medium, coarse: the same surface with fewer points. */
  readonly levels: readonly (Omit<PartDrawnSkin["surface"], "parts"> & { readonly parts: readonly { readonly materialId?: string; /** As on `Solid`. */ readonly finish?: MaterialDef; readonly indices: Uint32Array }[] })[];
}

/** A part type's skins, for a host that moves them. Solids are in `partTypeMeshes`. */
export function partTypeSkins(definition: PartTypeDefinition, modelId: ModelState["modelId"], values: PartInstance["values"] = {}): PartTypeSkin[] {
  if (!partModelHasSkins(definition.model) || !drawsNow(definition)) return [];
  const group = PART_GROUP[definition.category];
  const own = definition.typeValues[MATERIAL_ID_KEY] ?? definition.typeValues.material_id;
  return withModelPacks(modelId, () => {
    const levels = SKIN_LEVELS.map((detail) => partDrawnSkins(definition, values, detail));
    // One shown only at some levels keeps the finest it has at the rest.
    const byId = new Map(levels.flat().map((s) => [s.id, s]).reverse() as [string, PartDrawnSkin][]);
    return Array.from(byId.values(), ({ id, bodies, boxes }) => ({
      group, bodies, boxes,
      levels: levels.flatMap((skins) => skins.find((s) => s.id === id) ?? []).map(({ surface }) => ({
        ...surface,
        parts: surface.parts.map(({ material, indices }) => {
          const finish = material ?? (typeof own === "string" && own ? own : undefined);
          return { indices, ...bodyFinish(definition, finish) };
        }),
      })),
    }));
  });
}

/** What `partTypeSkins` builds, in small steps: after the last, it finds them built. */
export function* partTypeSkinSteps(definition: PartTypeDefinition, modelId: ModelState["modelId"], values: PartInstance["values"] = {}): Steps<void> {
  if (!partModelHasSkins(definition.model) || !drawsNow(definition)) return;
  const steps = partSkinSteps(definition, values, SKIN_LEVELS);
  while (!withModelPacks(modelId, () => steps.next()).done) yield;
}
const SKIN_LEVELS = ["fine", "medium", "coarse"] as const;

/** A library fitting as sheet metal: its body triangulated, in scene metres around its insertion point. */
function fittingMeshSolid(el: RunFitting, elements: ModelState["elements"], levelElevationMm: number, group: RenderGroup): Solid | null {
  return meshSolid(el, fittingMesh(fittingBody(elements, el)), el.position, levelElevationMm, group);
}

/** Triangles in model millimetres as a solid in scene metres around `origin`. */
function meshSolid(el: RunSegment | RunFitting, mesh: FittingMesh, origin: RunPoint, levelElevationMm: number, group: RenderGroup): Solid | null {
  if (mesh.indices.length === 0) return null;
  const center = kernelToScene(origin.x, origin.y, levelElevationMm + origin.z);
  const positions = new Float32Array(mesh.positions.length);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const p = kernelToScene(mesh.positions[i] ?? 0, mesh.positions[i + 1] ?? 0, levelElevationMm + (mesh.positions[i + 2] ?? 0));
    for (let k = 0; k < 3; k++) {
      const v = (p[k] ?? 0) - (center[k] ?? 0);
      positions[i + k] = v;
      lo[k] = Math.min(lo[k] ?? v, v);
      hi[k] = Math.max(hi[k] ?? v, v);
    }
  }
  const size: Vec3Tuple = [(hi[0] ?? 0) - (lo[0] ?? 0), (hi[1] ?? 0) - (lo[1] ?? 0), (hi[2] ?? 0) - (lo[2] ?? 0)];
  return { elementId: el.id, version: el.version, group, shape: "mesh", center, size, yaw: 0, mesh: { positions, indices: Uint32Array.from(mesh.indices) } };
}

const JOIN_COLLAR_MM = 40;
const JOIN_GROW = 1.08;

/**
 * The face a route being drawn would join, as a short collar just proud of it
 * (an open end to continue, or where a branch tap would be cut). Drawn over
 * the model while routing; never picked.
 */
export function routeJoinSolids(model: ModelState, join: RouteJoin, levelElevationMm: number): Solid[] {
  const face = routeJoinFace(model.elements, join);
  if (!face) return [];
  const grown = (center: RunPoint): Ring => ({ ...face.ring, center, a: scaleBy(face.ring.a, JOIN_GROW), b: scaleBy(face.ring.b, JOIN_GROW) });
  const c = face.ring.center;
  const out = { x: c.x + face.normal.x * JOIN_COLLAR_MM, y: c.y + face.normal.y * JOIN_COLLAR_MM, z: c.z + face.normal.z * JOIN_COLLAR_MM };
  const mesh = fittingMesh({ family: null, tubes: [{ rings: [grown(c), grown(out)], faceted: true }], plates: [{ kind: "disc", ring: grown(out) }], faces: {}, takeoffs: {} });
  const id = join.kind === "run_end" ? join.elementId : join.segmentId;
  const el = model.elements[id];
  if (el?.kind !== "run_segment" && el?.kind !== "run_fitting") return [];
  const solid = meshSolid(el, mesh, c, levelElevationMm, el.domain === "duct" ? "duct_fitting" : "pipe");
  return solid ? [solid] : [];
}

function scaleBy(v: RunPoint, k: number): RunPoint {
  return { x: v.x * k, y: v.y * k, z: v.z * k };
}

/**
 * A routed segment or fitting: real heights (level floor + its own z), any direction including straight up and down.
 * With the model, library fittings draw as sheet metal and segments draw only the straight duct between them.
 */
export function runSolids(el: RunSegment | RunFitting, levelElevationMm: number, model?: ModelState): Solid[] {
  const base = { elementId: el.id, version: el.version };
  const group: RenderGroup = el.domain === "duct" ? (el.kind === "run_segment" ? "duct" : "duct_fitting") : el.domain === "conduit" || el.domain === "profile" ? "electrical" : "pipe";
  if (model && el.kind === "run_fitting" && isFaceConnection(model.elements, el)) return [];
  if (model && el.kind === "run_segment" && el.branches.length) {
    const cut = faceOpeningMesh(model.elements, el, { splitCreases: true });
    if (cut) {
      const solid = meshSolid(el, cut, el.start, levelElevationMm, group);
      return solid ? [solid] : [];
    }
  }
  // Includes the source-depth plates and takeoffs on imported runs.
  if (el.kind === "run_fitting" && model && drawsLibraryBody(el)) {
    const solid = fittingMeshSolid(el, model.elements, levelElevationMm, group);
    if (solid) return [solid];
  }
  if (el.kind === "run_segment" && el.flex) {
    const solid = meshSolid(el, fittingMesh({ family: null, tubes: [{ rings: flexRings(el), faceted: false }], plates: [], faces: {}, takeoffs: {} }), el.start, levelElevationMm, group);
    return solid ? [solid] : [];
  }
  if (el.kind === "run_segment") {
    const libraryEnds = model !== undefined && [el.links.start, el.links.end].some((l) => {
      const f = l ? model.elements[l.elementId] : undefined;
      return f?.kind === "run_fitting" && cutsStraightEnd(f);
    });
    const piece = libraryEnds && model ? straightPiece(model.elements, el) : null;
    if (piece && piece.lengthMm <= 0) return [];
    const from = piece?.start ?? el.start;
    const to = piece?.end ?? el.end;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dz = to.z - from.z;
    const planLen = Math.hypot(dx, dy);
    const len = Math.hypot(planLen, dz);
    if (len === 0) return [];
    if (el.domain === "profile" && el.size.shape === "rect") {
      const profileSolids = buildProfileRunSolids(el, from, to, levelElevationMm, group, defaultRunMaterialId(el));
      if (profileSolids.length > 0) return profileSolids;
      if (el.size.openWallMm !== undefined) {
        const rings = segmentRings(model?.elements ?? {}, el);
        const tubes = openSectionTubes([{ rings: [rings.start, rings.end], faceted: true }], el.size);
        const solid = meshSolid(el, fittingMesh({ family: null, tubes, plates: [], faces: {}, takeoffs: {} }), el.start, levelElevationMm, group);
        return solid ? [solid] : [];
      }
    }
    const width = drawnWidth(el.size);
    const round = el.size.shape !== "rect";
    const height = round ? width : sizeHeight(el.size);
    const center = kernelToScene((from.x + to.x) / 2, (from.y + to.y) / 2, levelElevationMm + (from.z + to.z) / 2);
    // Rectangular risers and steep slopes: the straight piece between its fittings' faces, turned and tilted as they are.
    // Round runs are cylinders tilted to their own fall, so a drain at 1/8" per ft meets its fittings at both ends.
    const steep = Math.abs(dz) > 0.5 && Math.abs(dz) > 0.1 * planLen;
    if (model && steep && !round) {
      const rings = segmentRings(model.elements, el);
      const solid = meshSolid(el, fittingMesh({ family: null, tubes: [{ rings: [rings.start, rings.end], faceted: true }], plates: [], faces: {}, takeoffs: {} }), el.start, levelElevationMm, group);
      if (solid) return [solid];
    }
    if (planLen < 0.01) {
      return [round ? { ...base, group, shape: "cylinder", center, size: [len * MM, width * MM, width * MM], yaw: 0, vertical: true } : { ...base, group, shape: "box", center, size: [width * MM, len * MM, height * MM], yaw: 0 }];
    }
    const pitch = Math.abs(dz) > 1e-6 ? Math.atan2(dz, planLen) : 0;
    return [{ ...base, group, shape: round ? "cylinder" : "box", center, size: [len * MM, height * MM, width * MM], yaw: planAngleToSceneYaw(dx, dy), ...(pitch !== 0 ? { pitch } : {}) }];
  }
  const size = el.ports[0]?.size;
  if (!size) return [];
  const s = Math.max(sizeWidth(size), sizeHeight(size)) * (el.fittingType === "cap" ? 1.02 : 1.12);
  const round = size.shape !== "rect";
  return [{ ...base, group, shape: round ? "cylinder" : "box", center: kernelToScene(el.position.x, el.position.y, levelElevationMm + el.position.z), size: [s * MM, s * MM, s * MM], yaw: 0, ...(round ? { vertical: true } : {}) }];
}

/** Wrapped duct's outside face as one see-through mesh (a liner is inside the metal and doesn't show). */
export function insulationSolids(el: RunSegment | RunFitting, levelElevationMm: number, model: ModelState): Solid[] {
  if (el.insulation?.kind !== "wrap") return [];
  const tubes = insulationEnvelope(model, el);
  if (tubes.length === 0) return [];
  const cut = el.kind === "run_segment" && el.branches.length && tubes[0]?.rings[0]
    ? faceOpeningMesh(model.elements, el, { splitCreases: true, profile: tubes[0].rings[0] }) : null;
  const solid = meshSolid(el, cut ?? fittingMesh({ family: null, tubes, plates: [], faces: {}, takeoffs: {} }), el.kind === "run_segment" ? el.start : el.position, levelElevationMm, "insulation");
  return solid ? [solid] : [];
}

/** An element's solids, read with its model's add-ons in force (`withModelPacks`) when the model is given. */
export function elementSolids(el: BimElement, rules: ElevationRules = DEFAULT_ELEVATIONS, model?: ModelState, standing?: PhaseStanding): Solid[] {
  if (!model) return rawElementSolids(el, rules);
  return withModelPacks(model.modelId, () => finishedSolids(el, rawElementSolids(el, rules, model, standing), model));
}

/** The element's own surface finish on solids that name none, or on all of them when a person set it on the element. */
function finishedSolids(el: BimElement, raw: Solid[], model: ModelState): Solid[] {
  if (raw.length === 0) return raw;
  // Its primary material, else (a roof or another add-on body carrying an assembly) its layer set's outer layer.
  const mat = resolveElementSurfaceMaterial(model, el);
  if (!mat) return raw;
  // Distinguish an explicit instance-level `el.values["material.id"]` override
  // from default/type materials: when the user explicitly overrides a part, run,
  // roof, stair, railing, or other element's material on the instance, that
  // override must take precedence over default feature/run/class materials
  // (preserving glazing, translucent, insulation, and wall/slab per-face splits).
  const hasInstanceOverride = el.kind !== "wall" && el.kind !== "slab" && instanceMaterial(model, el) !== null;
  return raw.map((s) => {
    if (s.group === "glazing" || s.group === "translucent" || s.group === "insulation") return s;
    if (hasInstanceOverride) {
      const { tint: _dropSystemTint, finish: _dropTypeFinish, ...rest } = s;
      return { ...rest, materialId: mat.id };
    }
    return s.materialId ? s : { ...s, materialId: mat.id };
  });
}

function defaultRunMaterialId(el: RunSegment | RunFitting): string | undefined {
  let candidate: string | undefined;
  const vals = "values" in el ? el.values : undefined;
  if (el.domain === "profile") {
    const size = el.kind === "run_segment" ? el.size : el.ports[0]?.size;
    candidate = size?.shape === "rect" && size.openWallMm !== undefined
      ? "electrical.cable_tray_aluminum"
      : "electrical.switchgear_ansi61";
  } else if (el.domain === "conduit") {
    const size = el.kind === "run_segment" ? el.size : el.ports[0]?.size;
    const spec = String(vals?.["conduitType"] ?? vals?.["racewayType"] ?? (size?.shape === "conduit" ? size.conduitType : "")).toLowerCase();
    candidate = spec.includes("pvc")
      ? "electrical.pvc_conduit"
      : spec.includes("rmc") || spec.includes("imc") || spec.includes("rigid")
        ? "electrical.rmc_conduit"
        : "electrical.emt_conduit";
  } else if (el.domain === "duct") {
    const size = el.kind === "run_segment" ? el.size : el.ports[0]?.size;
    candidate = size?.shape === "round" ? "mechanical.spiral_duct" : "mechanical.galvanized_duct";
  } else if (el.domain === "pipe") {
    const matHint = String(vals?.["pipeMaterial"] ?? vals?.["material"] ?? "").toLowerCase();
    if (matHint.includes("cast") || matHint.includes("ci")) candidate = "plumbing_gas.cast_iron_dwv";
    else if (matHint.includes("pvc") || matHint.includes("cpvc")) candidate = "plumbing_gas.pvc_white";
    else if (matHint.includes("pex")) candidate = matHint.includes("hot") || matHint.includes("red") ? "plumbing_gas.pex_red" : "plumbing_gas.pex_blue";
    else if (matHint.includes("steel") || matHint.includes("gas") || matHint.includes("black")) candidate = "plumbing_gas.black_steel";
    else candidate = "plumbing_gas.copper_type_l";
  }
  return candidate && materialOf(candidate) ? candidate : undefined;
}

function rawElementSolids(el: BimElement, rules: ElevationRules = DEFAULT_ELEVATIONS, model?: ModelState, standing?: PhaseStanding): Solid[] {
  const floor = floorOf(el, rules, model);
  if (el.kind === "run_segment" || el.kind === "run_fitting") {
    const style = model && el.domain !== "conduit" ? styleOfSystemId(model.elements, el.systemId) : null;
    const tint = style ? colourNumber(style.colour) : undefined;
    const runMatId = defaultRunMaterialId(el);
    const solids = runSolids(el, floor, model).map((s) => ({
      ...s,
      ...(tint !== undefined ? { tint } : {}),
      ...(runMatId && !s.materialId ? { materialId: runMatId } : {}),
    }));
    if (model && el.insulation) {
      const insMatId = el.domain === "duct"
        ? (materialOf("mechanical.duct_insulation_fsk") ? "mechanical.duct_insulation_fsk" : undefined)
        : (materialOf("mechanical.pipe_insulation_elastomeric") ? "mechanical.pipe_insulation_elastomeric" : undefined);
      const ins = insulationSolids(el, floor, model).map((s) => (insMatId && !s.materialId ? { ...s, materialId: insMatId } : s));
      return [...solids, ...ins];
    }
    return solids;
  }
  if (el.kind === "part") {
    // Not placed yet: it exists (schedules, one-line) but has no location to draw at.
    if (el.planned !== undefined) return [];
    const type = model?.elements[el.typeId];
    if (type?.kind !== "part_type") return [];
    return partSolids(el, type, floor);
  }
  // A class with a body (an add-on's filler for the kernel's hosted void, a louvre) draws it, whatever the kind.
  const byClass = model && hasClassSolids() ? classSolidsOf(el, { elements: model.elements, floorMm: floor, ...(standing ? { standing } : {}) }, activeClassRegistry()) : null;
  if (byClass) return classBodySolids(el, byClass);
  const base = { elementId: el.id, version: el.version };
  switch (el.kind) {
    case "duct_segment": {
      const dx = el.end.x - el.start.x;
      const dy = el.end.y - el.start.y;
      const len = Math.hypot(dx, dy);
      if (len === 0) return [];
      const p = profileSize(el.profile);
      const elev = floor + rules.ductCenterAboveFloorMm;
      return [
        {
          ...base,
          group: networkGroup(el, "duct"),
          shape: p.round ? "cylinder" : "box",
          center: kernelToScene((el.start.x + el.end.x) / 2, (el.start.y + el.end.y) / 2, elev),
          size: [len * MM, p.height * MM, p.width * MM],
          yaw: planAngleToSceneYaw(dx, dy),
        },
      ];
    }
    case "elbow":
    case "tap": {
      const p = profileSize(el.profile);
      const s = Math.max(p.width, p.height) * 1.08;
      return [
        {
          ...base,
          group: networkGroup(el, "duct_fitting"),
          shape: p.round ? "cylinder" : "box",
          center: kernelToScene(el.position.x, el.position.y, floor + rules.ductCenterAboveFloorMm),
          size: [s * MM, p.height * 1.08 * MM, s * MM],
          yaw: 0,
        },
      ];
    }
    case "terminal": {
      const face = floor + rules.ceilingAboveFloorMm;
      const duct = floor + rules.ductCenterAboveFloorMm;
      const neck = Math.max(0, duct - face);
      const solids: Solid[] = [
        {
          ...base,
          group: networkGroup(el, "terminal"),
          shape: "box",
          center: kernelToScene(el.position.x, el.position.y, face + TERMINAL_DEPTH_MM / 2),
          size: [TERMINAL_FACE_MM * MM, TERMINAL_DEPTH_MM * MM, TERMINAL_FACE_MM * MM],
          yaw: 0,
        },
      ];
      if (neck > 0) {
        solids.push({
          ...base,
          group: networkGroup(el, "duct"),
          shape: "cylinder",
          center: kernelToScene(el.position.x, el.position.y, face + neck / 2),
          size: [neck * MM, 200 * MM, 200 * MM],
          yaw: 0,
          vertical: true,
        });
      }
      return solids;
    }
    case "equipment": {
      const h = rules.equipmentHeightMm;
      return [
        {
          ...base,
          group: "equipment",
          shape: "box",
          center: kernelToScene(el.position.x, el.position.y, floor + rules.ductCenterAboveFloorMm),
          size: [el.size.x * MM, h * MM, el.size.y * MM],
          yaw: 0,
        },
      ];
    }
    case "wall": {
      const dx = el.end.x - el.start.x;
      const dy = el.end.y - el.start.y;
      const len = Math.hypot(dx, dy);
      if (len === 0) return [];
      // A wall something joins or is hosted in is the kernel's body, the one sections draw: its ends joined
      // (clean corners, no overlap) and cut round its doors and windows. The viewer batches those per level.
      // A wall nothing joins or cuts stays an instanced box, so a large model draws in few batches.
      // Interior walls whose top meets an overhead level slab stop cleanly at the slab underside (so they never z-fight finished floors above).
      const profile = wallBodyProfile(el);
      let effectiveHeight = el.height;
      if (model && (!profile || profile.length < 2)) {
        const nextZ = nextLevelAboveMm(model, floor, rules);
        if (nextZ !== null && Math.abs(floor + el.height - nextZ) <= 25) {
          const inset = Math.max(el.thickness / 2 + 5, 50);
          const mx = (el.start.x + el.end.x) / 2;
          const my = (el.start.y + el.end.y) / 2;
          const allSlabs = getInteriorFootprintIndex(model, rules).allSlabs;
          for (let si = 0; si < allSlabs.length; si++) {
            const slab = allSlabs[si]!;
            if (Math.abs(slab.floor - nextZ) > 50) continue;
            // Strictly interior wall (both endpoints & midpoint inset inside slab footprint) stops at slab underside.
            if (mx > slab.minX + inset && mx < slab.maxX - inset && my > slab.minY + inset && my < slab.maxY - inset) {
              effectiveHeight = Math.max(300, el.height - slab.thickness);
              break;
            }
          }
        }
      }
      const faces = model ? resolveElementFaceMaterials(model, el) : null;
      const splitWallFaces = Boolean(faces?.exterior && faces?.interior && faces.exterior.id !== faces.interior.id);
      const singleWallMatId = faces?.exterior?.id ?? faces?.interior?.id ?? faces?.primary?.id;
      // A cut wall is one body with holes in it. Its blocks would leave their sides inside the wall where they touch.
      // One whose top or base follows a surface is drawn from its body profile (sloped under a pitched roof).
      const elevation = model ? hostElevation(model.elements, el, effectiveHeight, profile, standing) : null;
      if (model && elevation) {
        const half = elevation.joins.widthMm / 2;
        const plate = (d0: number, d1: number) => wallPlateSolid(el.id, el.version, elevation, floor, d0, d1);
        if (splitWallFaces && faces?.exterior && faces?.interior) {
          const right = plate(-half, 0), left = plate(0, half);
          const [exterior, interior] = wallExteriorSideSign(model, el, floor, rules) === 1 ? [left, right] : [right, left];
          if (exterior && interior) return [
            { ...exterior, materialId: faces.exterior.id },
            { ...interior, materialId: faces.interior.id },
          ];
        } else {
          const whole = plate(-half, half);
          if (whole) return [{ ...whole, ...(singleWallMatId ? { materialId: singleWallMatId } : {}) }];
        }
      }
      const blocks = model ? hostSolidBlocks(model.elements, el, effectiveHeight, profile, standing) : null;
      if (blocks) {
        const prismBlocks: PrismBlock[] = blocks.map((b) => ({
          outline: b.outline,
          z0: floor + b.z0,
          z1: floor + b.z1,
          ...(b.tilt0 ? { tilt0: b.tilt0 } : {}),
          ...(b.tilt1 ? { tilt1: b.tilt1 } : {}),
        }));
        if (splitWallFaces && faces?.exterior && faces?.interior && model) {
          const extSign = wallExteriorSideSign(model, el, floor, rules);
          const ux = dx / len;
          const uy = dy / len;
          // Left normal is (-uy, ux); `extSign = +1` means left side is exterior, `-1` means right side is exterior.
          const nx = -uy * extSign;
          const ny = ux * extSign;
          const extBlocks: PrismBlock[] = [];
          const intBlocks: PrismBlock[] = [];
          const distance = (p: Vec2) => (p.x - el.start.x) * nx + (p.y - el.start.y) * ny;
          for (const blk of prismBlocks) {
            const extPoly = clipHalfPlane2d(blk.outline, distance);
            const intPoly = clipHalfPlane2d(blk.outline, (p) => -distance(p));
            if (extPoly.length >= 3 && polyArea2(extPoly) > 10) extBlocks.push({ ...blk, outline: extPoly });
            if (intPoly.length >= 3 && polyArea2(intPoly) > 10) intBlocks.push({ ...blk, outline: intPoly });
          }
          const out: Solid[] = [];
          const extSolid = extBlocks.length > 0 ? prismsSolid(el.id, el.version, "wall", extBlocks) : null;
          const intSolid = intBlocks.length > 0 ? prismsSolid(el.id, el.version, "wall", intBlocks) : null;
          if (extSolid) out.push({ ...extSolid, materialId: faces.exterior.id });
          if (intSolid) out.push({ ...intSolid, materialId: faces.interior.id });
          if (out.length > 0) return out;
        }
        const solid = prismsSolid(el.id, el.version, "wall", prismBlocks);
        return solid ? [{ ...solid, ...(singleWallMatId ? { materialId: singleWallMatId } : {}) }] : [];
      }
      if (splitWallFaces && faces?.exterior && faces?.interior && model) {
        const extSign = wallExteriorSideSign(model, el, floor, rules);
        const ux = dx / len;
        const uy = dy / len;
        const nx = -uy * extSign;
        const ny = ux * extSign;
        const halfT = el.thickness / 2;
        const quarterT = el.thickness / 4;
        const mx = (el.start.x + el.end.x) / 2;
        const my = (el.start.y + el.end.y) / 2;
        const yaw = planAngleToSceneYaw(dx, dy);
        return [
          {
            ...base,
            group: "wall",
            shape: "box",
            center: kernelToScene(mx + nx * quarterT, my + ny * quarterT, floor + effectiveHeight / 2),
            size: [len * MM, effectiveHeight * MM, halfT * MM],
            yaw,
            materialId: faces.exterior.id,
          },
          {
            ...base,
            group: "wall",
            shape: "box",
            center: kernelToScene(mx - nx * quarterT, my - ny * quarterT, floor + effectiveHeight / 2),
            size: [len * MM, effectiveHeight * MM, halfT * MM],
            yaw,
            materialId: faces.interior.id,
          },
        ];
      }
      return [
        {
          ...base,
          group: "wall",
          shape: "box",
          center: kernelToScene((el.start.x + el.end.x) / 2, (el.start.y + el.end.y) / 2, floor + effectiveHeight / 2),
          size: [len * MM, effectiveHeight * MM, el.thickness * MM],
          yaw: planAngleToSceneYaw(dx, dy),
          ...(singleWallMatId ? { materialId: singleWallMatId } : {}),
        },
      ];
    }
    case "slab": {
      const xs = el.outline.map((p) => p.x);
      const ys = el.outline.map((p) => p.y);
      if (xs.length === 0) return [];
      const plane = slabTop(el);
      const slabTopZ = floor + plane.topMm;
      const slabBot = slabTopZ - el.thickness;
      const faces = model ? resolveElementFaceMaterials(model, el) : null;
      const splitSlabFaces = Boolean(faces?.top && faces?.bottom && faces.top.id !== faces.bottom.id && el.thickness > 10);
      const topLayerThick = Math.min(el.thickness * 0.4, 45);
      const slabMid = slabTopZ - topLayerThick;
      const singleSlabMatId = faces?.top?.id ?? faces?.bottom?.id ?? faces?.primary?.id;
      const holes = el.placement?.kind === "area" && el.placement.holes ? el.placement.holes.filter((h) => h.length >= 3) : [];
      // A sloped floor (a ramp): the kernel's one plane, its top and underside tilted alike so its thickness stays plumb.
      if (plane.tilt) {
        const tilt = plane.tilt;
        const tilted = (z0: number, z1: number) => [{ outline: el.outline, ...(holes.length > 0 ? { holes } : {}), z0, z1, tilt0: tilt, tilt1: tilt }];
        if (splitSlabFaces && faces?.top && faces?.bottom) {
          const out: Solid[] = [];
          const topSolid = prismsSolid(el.id, el.version, "slab", tilted(slabMid, slabTopZ));
          const botSolid = prismsSolid(el.id, el.version, "slab", tilted(slabBot, slabMid));
          if (topSolid) out.push({ ...topSolid, materialId: faces.top.id });
          if (botSolid) out.push({ ...botSolid, materialId: faces.bottom.id });
          return out;
        }
        const solid = prismsSolid(el.id, el.version, "slab", tilted(slabBot, slabTopZ));
        return solid ? [{ ...solid, ...(singleSlabMatId ? { materialId: singleSlabMatId } : {}) }] : [];
      }
      if (holes.length > 0) {
        if (splitSlabFaces && faces?.top && faces?.bottom) {
          const out: Solid[] = [];
          const topSolid = prismsSolid(el.id, el.version, "slab", [{ outline: el.outline, holes, z0: slabMid, z1: slabTopZ }]);
          const botSolid = prismsSolid(el.id, el.version, "slab", [{ outline: el.outline, holes, z0: slabBot, z1: slabMid }]);
          if (topSolid) out.push({ ...topSolid, materialId: faces.top.id });
          if (botSolid) out.push({ ...botSolid, materialId: faces.bottom.id });
          return out;
        }
        const solid = prismsSolid(
          el.id,
          el.version,
          "slab",
          [{ outline: el.outline, holes, z0: slabBot, z1: slabTopZ }],
        );
        return solid ? [{ ...solid, ...(singleSlabMatId ? { materialId: singleSlabMatId } : {}) }] : [];
      }
      // Any outline but a plain rectangle is drawn as drawn (an L, a skewed corner), not as its bounding box.
      if (!isAxisRectangle(el.outline)) {
        if (splitSlabFaces && faces?.top && faces?.bottom) {
          const out: Solid[] = [];
          const topSolid = prismsSolid(el.id, el.version, "slab", [{ outline: el.outline, z0: slabMid, z1: slabTopZ }]);
          const botSolid = prismsSolid(el.id, el.version, "slab", [{ outline: el.outline, z0: slabBot, z1: slabMid }]);
          if (topSolid) out.push({ ...topSolid, materialId: faces.top.id });
          if (botSolid) out.push({ ...botSolid, materialId: faces.bottom.id });
          return out;
        }
        const solid = prismsSolid(el.id, el.version, "slab", [{ outline: el.outline, z0: slabBot, z1: slabTopZ }]);
        return solid ? [{ ...solid, ...(singleSlabMatId ? { materialId: singleSlabMatId } : {}) }] : [];
      }
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      if (splitSlabFaces && faces?.top && faces?.bottom) {
        const botThick = el.thickness - topLayerThick;
        return [
          {
            ...base,
            group: "slab",
            shape: "box",
            center: kernelToScene((minX + maxX) / 2, (minY + maxY) / 2, slabTopZ - topLayerThick / 2),
            size: [(maxX - minX) * MM, topLayerThick * MM, (maxY - minY) * MM],
            yaw: 0,
            materialId: faces.top.id,
          },
          {
            ...base,
            group: "slab",
            shape: "box",
            center: kernelToScene((minX + maxX) / 2, (minY + maxY) / 2, slabBot + botThick / 2),
            size: [(maxX - minX) * MM, botThick * MM, (maxY - minY) * MM],
            yaw: 0,
            materialId: faces.bottom.id,
          },
        ];
      }
      return [
        {
          ...base,
          group: "slab",
          shape: "box",
          center: kernelToScene((minX + maxX) / 2, (minY + maxY) / 2, slabTopZ - el.thickness / 2),
          size: [(maxX - minX) * MM, el.thickness * MM, (maxY - minY) * MM],
          yaw: 0,
          ...(singleSlabMatId ? { materialId: singleSlabMatId } : {}),
        },
      ];
    }
    case "column": {
      const span = model ? columnVerticalSpan(model.elements, el, floor, rules.floorToFloorMm) : null;
      const baseZ = span ? span.baseZMm : floor + (el.placement?.kind === "point" ? el.placement.offsetMm : 0);
      let colH = span ? span.heightMm : (typeof el.height === "number" && el.height > 0 ? el.height : rules.floorToFloorMm);
      const hasExplicitTopOffset = (el.placement?.kind === "point" || el.placement?.kind === "line") && el.placement.topOffsetMm !== undefined && el.placement.topOffsetMm !== 0;
      const isLevelTiedOrInferred = span !== null && span.topLevelId !== null;
      const topZ = baseZ + colH;
      // Stop cleanly at the underside of an overhead slab at the column's top level when level-tied/inferred and no explicit top offset already accounts for it.
      if (model && isLevelTiedOrInferred && !hasExplicitTopOffset) {
        for (const slab of elementsOfKind(model.elements, "slab")) {
          if (Math.abs(floorOf(slab, rules, model) - topZ) > 50) continue;
          const xs = slab.outline.map((q) => q.x);
          const ys = slab.outline.map((q) => q.y);
          if (xs.length >= 3 && el.position.x >= Math.min(...xs) && el.position.x <= Math.max(...xs) && el.position.y >= Math.min(...ys) && el.position.y <= Math.max(...ys)) {
            colH = Math.max(300, colH - slab.thickness);
            break;
          }
        }
      }
      const rotDeg = el.placement?.kind === "point" ? el.placement.rotationDeg : 0;
      // A column with its own section (an imported I or H) is that outline over the same span; picked by its box.
      const ownPlan = columnSectionPlan(el);
      const ownMesh = ownPlan && uprightSectionMesh(ownPlan, baseZ, baseZ + colH, columnSectionHolePlan(el));
      const ownSolid = ownMesh && kindShapeSolids(el, { form: "mesh", ...ownMesh, category: "structure", role: "architecture" }, "structure")[0];
      if (ownSolid) return [{ ...ownSolid, planFootprint: { halfLength: (el.size.x / 2) * MM, halfWidth: (el.size.y / 2) * MM, yaw: ((rotDeg ?? 0) * Math.PI) / 180 } }];
      return [
        {
          ...base,
          group: "structure",
          shape: "box",
          center: kernelToScene(el.position.x, el.position.y, baseZ + colH / 2),
          size: [el.size.x * MM, colH * MM, el.size.y * MM],
          yaw: (rotDeg * Math.PI) / 180,
        },
      ];
    }
    case "beam": {
      const dx = el.end.x - el.start.x;
      const dy = el.end.y - el.start.y;
      const planLen = Math.hypot(dx, dy);
      if (planLen === 0) return [];
      const { widthMm: width, depthMm: depth } = beamDimensions(model?.elements ?? {}, el);
      const p = el.placement?.kind === "line" ? el.placement : null;
      const yaw = planAngleToSceneYaw(dx, dy);
      // A beam with its own section (an imported I, L or angle) is that outline swept along its line; picked by its box.
      const ownMesh = beamSectionMesh(el, floor);
      const ownSolid = ownMesh && kindShapeSolids(el, { form: "mesh", ...ownMesh, category: "structure", role: "architecture" }, "structure")[0];
      if (ownSolid) return [{ ...ownSolid, planFootprint: { halfLength: (planLen / 2) * MM, halfWidth: (width / 2) * MM, yaw } }];
      const rolled = rolledBeamMesh(el, { elements: model?.elements ?? {}, floorMm: floor });
      if (rolled) {
        const solid = kindMeshSolid(el, rolled, "structure");
        if (!solid) return [];
        // Pick around the mesh centre. A sloping axis can move the corners
        // beyond the nominal ends as well as beyond the original width.
        const ring = rolled.convex[0].r0;
        const span = (x: number, y: number) => {
          const offsets = ring.map(q => ((q.x - el.start.x) * x + (q.y - el.start.y) * y) / planLen);
          return Math.max(...offsets) - Math.min(...offsets);
        };
        return [{ ...solid, planFootprint: { halfLength: (planLen + span(dx, dy)) * MM / 2, halfWidth: span(-dy, dx) * MM / 2, yaw } }];
      }
      if (p && Math.abs(p.endOffsetMm - p.startOffsetMm) > 1e-6) {
        // Pitching a box would rotate the end faces and change the vertical depth.
        const block = rectangularBeamPrism(el, { elements: model?.elements ?? {}, floorMm: floor });
        const solid = block && prismsSolid(el.id, el.version, "structure", [block]);
        // A mesh has no footprint in the plan pick. State the beam's, so it is found like a level beam's box.
        return solid ? [{ ...solid, planFootprint: { halfLength: (planLen / 2) * MM, halfWidth: (width / 2) * MM, yaw } }] : [];
      }
      const hasExplicitSize = el.widthMm !== undefined || el.depthMm !== undefined;
      const h = p || hasExplicitSize ? depth : 600;
      const w = p || hasExplicitSize ? width : 300;
      const centerZ = p
        ? floor + (p.startOffsetMm + p.endOffsetMm) / 2 + (p.vertical === "bottom" ? h / 2 : p.vertical === "center" ? 0 : -h / 2)
        : floor + rules.floorToFloorMm - h / 2;
      return [
        {
          ...base,
          group: "structure",
          shape: "box",
          center: kernelToScene((el.start.x + el.end.x) / 2, (el.start.y + el.end.y) / 2, centerZ),
          size: [planLen * MM, h * MM, w * MM],
          yaw,
        },
      ];
    }
    case "riser_segment": {
      const p = profileSize(el.profile);
      return [
        {
          ...base,
          group: "riser",
          shape: p.round ? "cylinder" : "box",
          center: kernelToScene(el.position.x, el.position.y, floor + rules.floorToFloorMm / 2),
          size: [rules.floorToFloorMm * MM, p.height * MM, p.width * MM],
          yaw: 0,
          vertical: true,
        },
      ];
    }
    case "component": {
      const height = componentHeightMm(el);
      if (height === null) return [];
      const z = el.category === "ceiling" ? rules.ceilingAboveFloorMm : el.category === "floor_finish" ? 0 : componentBaseMm(el) + height / 2;
      return [
        {
          ...base,
          group: "furnishing",
          shape: "box",
          center: kernelToScene(el.position.x, el.position.y, floor + z),
          size: [el.size.x * MM, height * MM, el.size.y * MM],
          yaw: (-el.rotationDeg * Math.PI) / 180,
        },
      ];
    }
    case "mounting_plane": {
      const z = floor + el.heightMm - MOUNTING_PLANE_THICKNESS_MM / 2;
      return [
        {
          ...base,
          group: "mounting_plane",
          shape: "box",
          center: kernelToScene((el.min.x + el.max.x) / 2, (el.min.y + el.max.y) / 2, z),
          size: [(el.max.x - el.min.x) * MM, MOUNTING_PLANE_THICKNESS_MM * MM, (el.max.y - el.min.y) * MM],
          yaw: 0,
        },
      ];
    }
    case "ceiling": {
      const c = asCeiling(el);
      const level = c ? model?.elements[c.levelId] : undefined;
      const baseZ = level?.kind === "level" ? level.elevationMm : floor;
      // The kernel's one body, as sections and the mesh export have it: up from its underside, along its slope, less its holes.
      const body = c ? ceilingBody(c, baseZ) : null;
      if (!c || !body) return [];
      const tilt = body.tilt;
      const blocks: PrismBlock[] = [{ outline: body.outline, holes: body.holes, z0: body.z0, z1: body.z1, ...(tilt ? { tilt0: tilt, tilt1: tilt } : {}) }];
      // Architectural soffit ceiling (`form: "soffit"`): close the drop edge vertically up to the underside of structure above.
      if (c.form === "soffit") {
        const nextLevelZ = nextLevelAboveMm(model, baseZ) ?? baseZ + rules.floorToFloorMm;
        const cx = c.outline.reduce((s, p) => s + p.x, 0) / c.outline.length;
        const cy = c.outline.reduce((s, p) => s + p.y, 0) / c.outline.length;
        const undersideZ = overheadSlabUndersideMm(model, rules, cx, cy, nextLevelZ);
        const skirtTop = Math.max(body.z1, undersideZ);
        const skirtThick = 75;
        for (let i = 0; i < c.outline.length; i++) {
          const a = c.outline[i]!;
          const b = c.outline[(i + 1) % c.outline.length]!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy);
          if (len < 10) continue;
          const nx = (-dy / len) * (skirtThick / 2);
          const ny = (dx / len) * (skirtThick / 2);
          blocks.push({
            outline: [
              { x: a.x + nx, y: a.y + ny },
              { x: b.x + nx, y: b.y + ny },
              { x: b.x - nx, y: b.y - ny },
              { x: a.x - nx, y: a.y - ny },
            ],
            z0: body.z0,
            z1: skirtTop,
            ...(tilt ? { tilt0: tilt } : {}),
          });
        }
      }
      const solid = prismsSolid(el.id, el.version, "slab", blocks);
      return solid ? [solid] : [];
    }
    default: {
      // An add-on kind with a body (a stair, a roof, another firm's kind) draws the body its row gives.
      const kind = model ? kindRowOf(el.kind) : undefined;
      const ctx = model ? { elements: model.elements, floorMm: floor, ...(standing ? { standing } : {}) } : null;
      const shape = ctx ? kind?.solid?.(el, ctx) : null;
      if (!shape) return [];
      if (kind?.surfaceQuery) return kindShapeSolids(el, shape, "ground");
      if (!ctx || String(el.kind) !== "architecture.stair" || shape.form !== "prisms") return kindShapeSolids(el, shape);
      const supplement = kind?.displaySupplement?.(el, ctx);
      if (supplement?.form !== "prisms") return kindShapeSolids(el, shape);

      // Use the same accessory prisms as Moves. The pack identifies which
      // pieces share the stair finish without changing the interchange body.
      const body = [...shape.blocks];
      const guards: PrismBlock[] = [];
      for (const block of supplement.blocks) {
        if (block.finishRole === "body") body.push(block);
        else guards.push(block);
      }
      const solids = kindShapeSolids(el, { ...shape, blocks: body });
      const rails = prismsSolid(el.id, el.version, "filler", guards);
      if (solids.length && rails) solids.push({ ...rails, materialId: "architecture.bronze_mullion" });
      return solids;
    }
  }
}

/** Find the elevation of the lowest building story strictly above `zMm` (skipping non-story datums like ceiling levels unless no story exists above), or null. */
function nextLevelAboveMm(model: ModelState | undefined, zMm: number, rules: ElevationRules = DEFAULT_ELEVATIONS): number | null {
  if (!model) return null;
  const levels = getInteriorFootprintIndex(model, rules).levels;
  return nextStoryLevel(levels, zMm)?.elevationMm ?? null;
}

/** Underside elevation of any overhead slab on `topLevelZ` covering `(x, y)` (so columns & soffits stop flush below finished floors). */
function overheadSlabUndersideMm(model: ModelState | undefined, rules: ElevationRules, x: number, y: number, topLevelZ: number): number {
  if (!model) return topLevelZ;
  let underside = topLevelZ;
  const allSlabs = getInteriorFootprintIndex(model, rules).allSlabs;
  for (let i = 0; i < allSlabs.length; i++) {
    const slab = allSlabs[i]!;
    if (Math.abs(slab.floor - topLevelZ) > 50) continue;
    if (x >= slab.minX && x <= slab.maxX && y >= slab.minY && y <= slab.maxY) {
      underside = Math.min(underside, topLevelZ - slab.thickness);
    }
  }
  return underside;
}

/** Ray-casting 2D point-in-polygon check. */
function pointInPolygon2d(x: number, y: number, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i]!.x;
    const yi = poly[i]!.y;
    const xj = poly[j]!.x;
    const yj = poly[j]!.y;
    const hit = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

/**
 * Determine which side of a wall is exterior: `+1` = left normal `(-uy, ux)`, `-1` = right normal `(uy, -ux)`.
 * Honors explicit `material.exterior_side` (`"left"` / `"right"`), otherwise tests points 300 mm off
 * either side against same-level rooms, spaces, and building slabs so exterior cladding always faces out
 * regardless of wall draw direction.
 */
interface IndexedFootprint {
  readonly floor: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly outline: readonly Vec2[];
}

interface IndexedSlab {
  readonly floor: number;
  readonly thickness: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface InteriorFootprintIndex {
  readonly rules: ElevationRules;
  readonly levels: readonly Level[];
  readonly allSlabs: readonly IndexedSlab[];
  readonly rooms: Map<string, IndexedFootprint[]>;
  readonly spaces: Map<string, IndexedFootprint[]>;
  readonly slabs: Map<string, IndexedFootprint[]>;
}

const FOOTPRINT_CELL_MM = 8000;
const interiorIndexCache = new WeakMap<ModelState["elements"], InteriorFootprintIndex>();

function footprintCellKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

function insertFootprint(grid: Map<string, IndexedFootprint[]>, floor: number, outline: readonly Vec2[]): IndexedFootprint | null {
  if (outline.length < 3) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i]!;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return null;
  const entry: IndexedFootprint = { floor, minX, maxX, minY, maxY, outline };
  const cx0 = Math.floor(minX / FOOTPRINT_CELL_MM);
  const cx1 = Math.floor(maxX / FOOTPRINT_CELL_MM);
  const cy0 = Math.floor(minY / FOOTPRINT_CELL_MM);
  const cy1 = Math.floor(maxY / FOOTPRINT_CELL_MM);
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cy = cy0; cy <= cy1; cy++) {
      const k = footprintCellKey(cx, cy);
      let bucket = grid.get(k);
      if (!bucket) {
        bucket = [];
        grid.set(k, bucket);
      }
      bucket.push(entry);
    }
  }
  return entry;
}

function getInteriorFootprintIndex(model: ModelState, rules: ElevationRules): InteriorFootprintIndex {
  const cached = interiorIndexCache.get(model.elements);
  if (cached && cached.rules === rules) return cached;
  const levels: Level[] = [];
  for (const el of elementsOfKind(model.elements, "level")) {
    levels.push(el);
  }
  const allSlabs: IndexedSlab[] = [];
  const rooms = new Map<string, IndexedFootprint[]>();
  const spaces = new Map<string, IndexedFootprint[]>();
  const slabs = new Map<string, IndexedFootprint[]>();
  for (const el of elementsOfKind(model.elements, "room")) {
    if (el.outline.length >= 3) insertFootprint(rooms, floorOf(el, rules, model), el.outline);
  }
  for (const el of elementsOfKind(model.elements, "space")) {
    const outline = el.bounds.kind === "outline" || el.bounds.kind === "bounded" ? el.bounds.outline : null;
    if (outline && outline.length >= 3) insertFootprint(spaces, floorOf(el, rules, model), outline);
  }
  for (const el of elementsOfKind(model.elements, "slab")) {
    if (el.outline.length >= 3) {
      const floor = floorOf(el, rules, model);
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < el.outline.length; i++) {
        const p = el.outline[i]!;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      if (Number.isFinite(minX)) {
        allSlabs.push({ floor, thickness: el.thickness, minX, maxX, minY, maxY });
      }
      if (el.partition?.discipline !== "civil") {
        insertFootprint(slabs, floor, el.outline);
      }
    }
  }
  const index: InteriorFootprintIndex = { rules, levels, allSlabs, rooms, spaces, slabs };
  interiorIndexCache.set(model.elements, index);
  return index;
}

function pointInsideIndexed(
  grid: Map<string, IndexedFootprint[]>,
  px: number,
  py: number,
  floor: number,
  floorTol: number,
): boolean {
  const bucket = grid.get(footprintCellKey(Math.floor(px / FOOTPRINT_CELL_MM), Math.floor(py / FOOTPRINT_CELL_MM)));
  if (!bucket) return false;
  for (let i = 0; i < bucket.length; i++) {
    const f = bucket[i]!;
    if (Math.abs(f.floor - floor) > floorTol) continue;
    if (px < f.minX || px > f.maxX || py < f.minY || py > f.maxY) continue;
    if (pointInPolygon2d(px, py, f.outline)) return true;
  }
  return false;
}

function wallExteriorSideSign(
  model: ModelState,
  el: Extract<BimElement, { readonly kind: "wall" }>,
  floor: number,
  rules: ElevationRules,
): 1 | -1 {
  const explicit = el.values?.["material.exterior_side"];
  if (explicit === "left") return 1;
  if (explicit === "right") return -1;
  const dx = el.end.x - el.start.x;
  const dy = el.end.y - el.start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) return -1;
  const nx = -dy / len;
  const ny = dx / len;
  const mx = (el.start.x + el.end.x) / 2;
  const my = (el.start.y + el.end.y) / 2;
  const probe = Math.max(el.thickness * 0.75, 300);
  const lx = mx + nx * probe;
  const ly = my + ny * probe;
  const rx = mx - nx * probe;
  const ry = my - ny * probe;

  const index = getInteriorFootprintIndex(model, rules);
  const checks: ReadonlyArray<readonly [Map<string, IndexedFootprint[]>, number]> = [
    [index.rooms, 150],
    [index.spaces, 150],
    [index.slabs, 200],
  ];
  for (let i = 0; i < checks.length; i++) {
    const [grid, tol] = checks[i]!;
    const leftInside = pointInsideIndexed(grid, lx, ly, floor, tol);
    const rightInside = pointInsideIndexed(grid, rx, ry, floor, tol);
    if (leftInside !== rightInside) return leftInside ? -1 : 1;
  }
  return -1;
}

function polyArea2(poly: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** A ceiling's board, drawn up from its height. */

function isAxisRectangle(outline: readonly Vec2[]): boolean {
  if (outline.length !== 4) return false;
  const xs = new Set(outline.map((p) => p.x));
  const ys = new Set(outline.map((p) => p.y));
  return xs.size === 2 && ys.size === 2;
}

function groupOfKindShape(shape: KindSolidShape): RenderGroup {
  if (shape.category === "walls") return "wall";
  if (shape.role === "architecture") return "structure";
  return shape.role === "equipment" ? "equipment" : "pipe";
}

function groupOfClassPart(part: ClassSolidPart): RenderGroup {
  if (part.look === "glazing" || part.look === "closure" || part.look === "translucent") return part.look;
  // A part of a wall with its own finish is a frame in it (a storefront's bars), not the wall's face.
  if (part.shape.role === "architecture") return part.shape.category === "walls" && !part.materialId ? "wall" : "filler";
  return part.shape.role === "equipment" ? "equipment" : "pipe";
}

/** A class body as solids: its prisms merged into one mesh per look, role and finish (a frame, its leaf, its glass), runs with their section along their own direction, meshes and swept disks directly. */
export function classBodySolids(el: BimElement, parts: readonly ClassSolidPart[]): Solid[] {
  const merged = new Map<string, { readonly group: RenderGroup; readonly materialId?: string; readonly blocks: PrismBlock[] }>();
  const out: Solid[] = [];
  for (const part of parts) {
    const group = groupOfClassPart(part);
    const finish = part.materialId ? { materialId: part.materialId } : {};
    const shape = part.shape;
    if (shape.form === "run" || shape.form === "mesh" || shape.form === "swept_disk") {
      out.push(...kindShapeSolids(el, shape, group).map((s) => (s.materialId ? s : { ...s, ...finish })));
      continue;
    }
    const key = `${group}|${part.materialId ?? ""}`;
    const into = merged.get(key) ?? { group, ...finish, blocks: [] };
    merged.set(key, into);
    const list = into.blocks;
    if (shape.form === "prism") list.push({ outline: shape.outline, z0: shape.z0, z1: shape.z1, motion: part.openMotion });
    else if (part.openMotion) for (const block of shape.blocks) list.push({ ...block, motion: part.openMotion });
    else list.push(...shape.blocks);
  }
  for (const { group, materialId, blocks } of merged.values()) {
    const solid = prismsSolid(el.id, el.version, group, blocks);
    if (solid) out.push(materialId ? { ...solid, materialId } : solid);
  }
  return out;
}

/** A `KindSolidShape` of form `"mesh"` (world mm) as one mesh solid in scene metres around its centre. */
function kindMeshSolid(
  el: BimElement,
  shape: {
    readonly positionsMm: ArrayLike<number>;
    readonly indices: ArrayLike<number>;
    readonly uvs?: readonly number[];
    readonly materialId?: string;
  },
  group: RenderGroup,
): Solid | null {
  const vertexCount = Math.floor(shape.positionsMm.length / 3);
  const indexCount = Math.floor(shape.indices.length / 3) * 3;
  if (vertexCount < 3 || indexCount < 3) return null;
  const posLen = vertexCount * 3;
  let loX = Infinity;
  let loY = Infinity;
  let loZ = Infinity;
  let hiX = -Infinity;
  let hiY = -Infinity;
  let hiZ = -Infinity;
  for (let i = 0; i < posLen; i += 3) {
    const sx = (shape.positionsMm[i] ?? 0) * MM;
    const sy = (shape.positionsMm[i + 2] ?? 0) * MM;
    const sz = -(shape.positionsMm[i + 1] ?? 0) * MM;
    if (sx < loX) loX = sx;
    if (sx > hiX) hiX = sx;
    if (sy < loY) loY = sy;
    if (sy > hiY) hiY = sy;
    if (sz < loZ) loZ = sz;
    if (sz > hiZ) hiZ = sz;
  }
  if (!Number.isFinite(loX) || !Number.isFinite(loY) || !Number.isFinite(loZ)) return null;
  const center: Vec3Tuple = [(loX + hiX) / 2, (loY + hiY) / 2, (loZ + hiZ) / 2];
  const [cx, cy, cz] = center;
  const positions = new Float32Array(posLen);
  for (let i = 0; i < posLen; i += 3) {
    positions[i] = (shape.positionsMm[i] ?? 0) * MM - cx;
    positions[i + 1] = (shape.positionsMm[i + 2] ?? 0) * MM - cy;
    positions[i + 2] = -(shape.positionsMm[i + 1] ?? 0) * MM - cz;
  }
  const indices = new Uint32Array(indexCount);
  for (let i = 0; i < indexCount; i++) indices[i] = shape.indices[i] ?? 0;
  const uvs =
    shape.uvs && shape.uvs.length >= vertexCount * 2
      ? Float32Array.from(shape.uvs.slice(0, vertexCount * 2))
      : undefined;
  const size: Vec3Tuple = [hiX - loX, hiY - loY, hiZ - loZ];
  return {
    elementId: el.id,
    version: el.version,
    group,
    shape: "mesh",
    center,
    size,
    yaw: 0,
    mesh: uvs ? { positions, indices, uvs } : { positions, indices },
    ...(shape.materialId ? { materialId: shape.materialId } : {}),
  };
}

/**
 * A straight run of one cross-section from `a` to `b`, drawn the way IFC export sweeps it and the way a
 * `run_segment` draws: along its own direction, rise included, with its section (a round run as a
 * cylinder, a rectangular one its width by its height). A sloped track, an upright one and a round shaft
 * keep their shape in 3D.
 */
function runShapeSolids(el: BimElement, shape: Extract<KindSolidShape, { readonly form: "run" }>, group: RenderGroup): Solid[] {
  const dx = shape.b.x - shape.a.x;
  const dy = shape.b.y - shape.a.y;
  const dz = shape.b.z - shape.a.z;
  const planLen = Math.hypot(dx, dy);
  const len = Math.hypot(planLen, dz);
  if (len === 0) return [];
  const width = drawnWidth(shape.size);
  const round = shape.size.shape !== "rect";
  const height = round ? width : sizeHeight(shape.size);
  const base = { elementId: el.id, version: el.version, group };
  const center = kernelToScene((shape.a.x + shape.b.x) / 2, (shape.a.y + shape.b.y) / 2, (shape.a.z + shape.b.z) / 2);
  if (planLen < 0.01) {
    return [round ? { ...base, shape: "cylinder", center, size: [len * MM, width * MM, width * MM], yaw: 0, vertical: true } : { ...base, shape: "box", center, size: [width * MM, len * MM, height * MM], yaw: 0 }];
  }
  const pitch = Math.abs(dz) > 1e-6 ? Math.atan2(dz, planLen) : 0;
  return [{ ...base, shape: round ? "cylinder" : "box", center, size: [len * MM, height * MM, width * MM], yaw: planAngleToSceneYaw(dx, dy), ...(pitch !== 0 ? { pitch } : {}) }];
}

function kindShapeSolids(el: BimElement, shape: KindSolidShape, group: RenderGroup = groupOfKindShape(shape)): Solid[] {
  if (shape.form === "run") return runShapeSolids(el, shape, group);
  if (shape.form === "mesh") {
    const solid = kindMeshSolid(el, shape, group);
    return solid ? [solid] : [];
  }
  if (shape.form === "swept_disk") {
    const built = tessellateSweptDisk(shape.paths, { radialSegments: shape.radialSegments ?? 8 });
    const solid = kindMeshSolid(el, built, group);
    return solid ? [solid] : [];
  }
  // A body divided round its openings (a roof) is its whole plates again, so no edge draws where two blocks meet.
  const blocks = shape.form === "prism" ? [{ outline: shape.outline, z0: shape.z0, z1: shape.z1 }] : shape.divided ? wholePlates(shape.blocks) : shape.blocks;
  const solid = prismsSolid(el.id, el.version, group, blocks);
  return solid ? [solid] : [];
}

/** Thin enough to read as a plane, thick enough to pick; its top is at the plane's height. */
const MOUNTING_PLANE_THICKNESS_MM = 10;

export interface SolidsDiff {
  readonly added: Solid[];
  readonly removed: ElementId[];
}

interface SolidMemo {
  readonly rules: ElevationRules;
  readonly floor: number;
  readonly matId: string | undefined;
  readonly classRegistry: unknown;
  readonly dep1: unknown;
  readonly dep2: unknown;
  readonly dep3: unknown;
  /** A slide changes the hosted port even when the run record stays identical. */
  readonly branches?: readonly (BimElement | undefined)[];
  readonly solids: readonly Solid[];
}

/**
 * Element records are never mutated in place, so an unchanged element's solids
 * are reused across previews while every dependency it reads (rules, level
 * elevation, material id, part type + geometry readiness, system colour, and
 * connected fittings' memoised bodies) matches by identity.
 */
const elementSolidsMemo = new WeakMap<BimElement, SolidMemo>();

function fastFloorOf(
  el: BimElement,
  rules: ElevationRules,
  model: ModelState | undefined,
  levelElevByKey?: Map<string, number>,
  hasLevels?: boolean,
): number {
  if (!model) return rules.levelElevationMm(levelOf(el.partition));
  if (levelElevByKey) {
    if (el.kind === "level") return rules.levelElevationMm(levelOf(el.partition));
    if (el.kind === "part" && el.planned !== undefined) return floorOf(el, rules, model);
    const ownId =
      "levelId" in el && typeof el.levelId === "string"
        ? el.levelId
        : "placement" in el &&
            el.placement &&
            typeof el.placement === "object" &&
            "levelId" in el.placement &&
            typeof el.placement.levelId === "string" &&
            el.placement.levelId !== ""
          ? el.placement.levelId
          : null;
    if (ownId) {
      const hit = levelElevByKey.get(ownId);
      if (hit !== undefined) return hit;
    } else if (el.kind !== "load_point" && el.kind !== "opening") {
      const named = el.partition?.level ?? "L1";
      const hit = levelElevByKey.get(named);
      if (hit !== undefined) return hit;
      const computed = hasLevels ? floorOf(el, rules, model) : rules.levelElevationMm(named);
      levelElevByKey.set(named, computed);
      return computed;
    }
  }
  return floorOf(el, rules, model);
}

function fastMaterialId(model: ModelState, el: BimElement): string | undefined {
  // Fast skip for the common MEP / geometry records that carry neither direct
  // material values nor a type reference; avoids scanning the active pack set.
  const hasValues = "values" in el && el.values !== undefined;
  const hasType = "typeId" in el && el.typeId !== undefined;
  // A run fitting with neither still takes the finish of the runs it joins.
  if (!hasValues && !hasType && el.kind !== "ceiling" && el.kind !== "column" && el.kind !== "run_fitting") {
    return undefined;
  }
  if (el.kind === "slab" || el.kind === "wall") {
    const f = resolveElementFaceMaterials(model, el);
    return `${f.primary?.id ?? ""}|${f.exterior?.id ?? ""}|${f.interior?.id ?? ""}|${f.top?.id ?? ""}|${f.bottom?.id ?? ""}`;
  }
  return resolveElementSurfaceMaterial(model, el)?.id;
}

function cachedElementSolids(
  el: BimElement,
  rules: ElevationRules,
  model: ModelState,
  levelElevByKey: Map<string, number> | undefined,
  hasLevels: boolean,
  classRegistry: unknown,
  fittingFamilies: readonly FittingFamilyRow[],
  standing: PhaseStanding | undefined,
): readonly Solid[] {
  const kind = el.kind;

  // 1. Routed segments & fittings (no wrap insulation)
  if ((kind === "run_segment" || kind === "run_fitting") && !el.insulation) {
    const floor = fastFloorOf(el, rules, model, levelElevByKey, hasLevels);
    const matId = fastMaterialId(model, el);
    // Even a straight conduit with no linked fittings reads its diameter from the default family.
    const dep1 = el.domain === "conduit" ? fittingFamilies : model.elements[el.systemId];
    let dep2: unknown;
    let dep3: unknown;
    if (kind === "run_fitting") {
      dep2 = drawsLibraryBody(el) ? fittingBody(model.elements, el) : undefined;
    } else {
      const startF = el.links.start ? model.elements[el.links.start.elementId] : undefined;
      const endF = el.links.end ? model.elements[el.links.end.elementId] : undefined;
      dep2 = startF?.kind === "run_fitting" && cutsStraightEnd(startF) ? fittingBody(model.elements, startF) : startF;
      dep3 = endF?.kind === "run_fitting" && cutsStraightEnd(endF) ? fittingBody(model.elements, endF) : endF;
    }
    const hit = elementSolidsMemo.get(el);
    if (
      hit &&
      hit.rules === rules &&
      hit.floor === floor &&
      hit.matId === matId &&
      hit.dep1 === dep1 &&
      hit.dep2 === dep2 &&
      hit.dep3 === dep3 &&
      (kind !== "run_segment" || el.branches.every((id, i) => hit.branches?.[i] === model.elements[id]))
    ) {
      return hit.solids;
    }
    const solids = elementSolids(el, rules, model);
    elementSolidsMemo.set(el, {
      rules,
      floor,
      matId,
      classRegistry: null,
      dep1,
      dep2,
      dep3,
      ...(kind === "run_segment" && el.branches.length ? { branches: el.branches.map(id => model.elements[id]) } : {}),
      solids,
    });
    return solids;
  }

  // 2. Placed part instances
  if (kind === "part") {
    if (el.planned !== undefined) return [];
    const typeEl = model.elements[el.typeId];
    if (typeEl?.kind !== "part_type") return [];
    const floor = fastFloorOf(el, rules, model, levelElevByKey, hasLevels);
    const matId = fastMaterialId(model, el);
    const ready = `${partGeometryReady()}:${importedBodiesEpoch()}`;
    const hit = elementSolidsMemo.get(el);
    if (
      hit &&
      hit.rules === rules &&
      hit.floor === floor &&
      hit.matId === matId &&
      hit.dep1 === typeEl &&
      hit.dep2 === ready
    ) {
      return hit.solids;
    }
    const solids = elementSolids(el, rules, model);
    elementSolidsMemo.set(el, {
      rules,
      floor,
      matId,
      classRegistry: null,
      dep1: typeEl,
      dep2: ready,
      dep3: undefined,
      solids,
    });
    return solids;
  }

  // 3. Self-contained geometry kinds (no neighbor-element dependencies unless an
  //    add-on registers a class body for them, which is checked before caching).
  if (
    kind === "duct_segment" ||
    kind === "elbow" ||
    kind === "tap" ||
    kind === "terminal" ||
    kind === "equipment" ||
    kind === "slab" ||
    kind === "beam" ||
    kind === "riser_segment" ||
    kind === "component" ||
    kind === "mounting_plane"
  ) {
    const floor = fastFloorOf(el, rules, model, levelElevByKey, hasLevels);
    const matId = fastMaterialId(model, el);
    const typeEl = "typeId" in el && typeof el.typeId === "string" ? model.elements[el.typeId] : undefined;
    const hit = elementSolidsMemo.get(el);
    if (
      hit &&
      hit.rules === rules &&
      hit.floor === floor &&
      hit.matId === matId &&
      hit.classRegistry === classRegistry &&
      hit.dep1 === typeEl
    ) {
      return hit.solids;
    }
    const hasClassBody =
      classRegistry !== null &&
      classSolidsOf(el, { elements: model.elements, floorMm: floor }, activeClassRegistry()) !== null;
    const solids = elementSolids(el, rules, model);
    if (!hasClassBody) {
      elementSolidsMemo.set(el, {
        rules,
        floor,
        matId,
        classRegistry,
        dep1: typeEl,
        dep2: undefined,
        dep3: undefined,
        solids,
      });
    }
    return solids;
  }

  // 4. Non-geometric metadata & 2D annotation records skip elementSolids entirely.
  if (
    kind === "tag" ||
    kind === "dimension" ||
    kind === "viewport" ||
    kind === "drawing_item" ||
    kind === "level" ||
    kind === "part_type" ||
    kind === "mep_system" ||
    kind === "room" ||
    kind === "space" ||
    kind === "zone" ||
    kind === "grid" ||
    kind === "view" ||
    kind === "sheet" ||
    kind === "load_point" ||
    kind === "element_type" ||
    kind === "organization" ||
    kind === "site" ||
    kind === "service_link" ||
    kind === "reference_plane"
  ) {
    if (classRegistry === null && !kindRowOf(kind)?.solid) return [];
  }

  // 5. Host/neighbor-dependent kinds (wall, column, ceiling, opening, add-on kinds)
  return elementSolids(el, rules, model, standing);
}

interface ModelSolidsSnapshot {
  readonly elements: ModelState["elements"];
  readonly elementCount: number;
  readonly rules: ElevationRules;
  readonly levels: ReadonlySet<string> | undefined;
  readonly classRegistry: unknown;
  readonly fittingFamilies: readonly FittingFamilyRow[];
  readonly hasClass: boolean;
  readonly partReady: string;
  /** `PhaseStanding.key` of the phase its walls were joined and cut in. */
  readonly standing: string | undefined;
  readonly byId: Map<string, readonly Solid[]>;
}

let lastModelSolids: ModelSolidsSnapshot | null = null;

// A room or space can change which side of a wall faces outside. Like slab
// edits, those edits invalidate the footprint index and dependent walls.
const LOCAL_ONLY_KINDS = new Set<string>([
  "duct_segment",
  "elbow",
  "tap",
  "terminal",
  "equipment",
  "part",
  "run_segment",
  "run_fitting",
  "beam",
  "riser_segment",
  "component",
  "mounting_plane",
  "tag",
  "dimension",
  "viewport",
  "drawing_item",
  "zone",
  "grid",
  "view",
  "sheet",
  "load_point",
  "organization",
  "site",
  "service_link",
  "reference_plane",
]);

function sameLevelSet(a: ReadonlySet<string> | undefined, b: ReadonlySet<string> | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

function collectRunLinkIds(el: BimElement, into: Set<string>): void {
  if (el.kind === "run_segment") {
    if (el.links.start) into.add(el.links.start.elementId);
    if (el.links.end) into.add(el.links.end.elementId);
  } else if (el.kind === "run_fitting") {
    if (el.host) into.add(el.host.segmentId);
    for (const port of el.ports) {
      if (port.link) into.add(port.link.elementId);
    }
  }
}

/** The fittings that look different because a run piece they join was painted, joined or taken away, past the links `modelSolids` already follows (a tap on a painted trunk). */
function repaintedFittings(changed: Iterable<string>, before: ModelState["elements"], now: ModelState["elements"]): Set<string> {
  const out = new Set<string>();
  const checked = new Set<string>();
  for (const id of changed) {
    for (const elements of [before, now]) {
      const el = elements[id];
      if (el?.kind !== "run_segment" && el?.kind !== "run_fitting") continue;
      for (const fittingId of fittingsShowingFinishOf(elements, el.id)) {
        if (checked.has(fittingId)) continue;
        checked.add(fittingId);
        const was = before[fittingId];
        const is = now[fittingId];
        if (was && is && resolveElementSurfaceMaterial({ elements: before }, was)?.id !== resolveElementSurfaceMaterial({ elements: now }, is)?.id) out.add(fittingId);
      }
    }
  }
  return out;
}

/**
 * Solids for every element, optionally only for elements in `levels`.
 *
 * Element records are immutable, so when consecutive calls share rules, level
 * filter, active packs and geometry readiness and only local-dependency records
 * changed (typical interactive MEP/part preview edits), only the changed
 * records and their immediate routed-link neighbours are rebuilt.
 *
 * Read with the model's add-ons in force (`withModelPacks`): a class body an
 * add-on the model pins contributes (a louvre, a door's hardware) draws like a
 * built-in one, and the packs it was read with are part of the reuse check.
 *
 * With `standing`, walls are joined and cut only by what stands in that phase.
 * It still returns every element: the display hides what the phase doesn't show.
 */
export function modelSolids(model: ModelState, rules: ElevationRules = DEFAULT_ELEVATIONS, levels?: ReadonlySet<string>, standing?: PhaseStanding): Solid[] {
  return withModelPacks(model.modelId, () => modelSolidsInScope(model, rules, levels, standing));
}

function modelSolidsInScope(model: ModelState, rules: ElevationRules, levels: ReadonlySet<string> | undefined, standing: PhaseStanding | undefined): Solid[] {
  const hasClass = hasClassSolids();
  const classRegistry = activeClassRegistry();
  // Fitting-only add-ons can share a class registry. PackSet caches these rows until the base changes.
  const fittingFamilies = activePackSet().packItems(FITTING_FAMILY_POINT);
  const partReady = `${partGeometryReady()}:${importedBodiesEpoch()}`;
  const elements = model.elements;

  const snap = lastModelSolids;
  if (
    snap &&
    snap.rules === rules &&
    snap.classRegistry === classRegistry &&
    snap.fittingFamilies === fittingFamilies &&
    snap.hasClass === hasClass &&
    snap.partReady === partReady &&
    snap.standing === standing?.key &&
    sameLevelSet(snap.levels, levels)
  ) {
    if (snap.elements === elements) {
      const out: Solid[] = [];
      for (const list of snap.byId.values()) {
        if (list.length === 1) out.push(list[0]!);
        else if (list.length > 1) out.push(...list);
      }
      return out;
    }

    const prevElements = snap.elements;
    const dirtyIds = new Set<string>();
    const removedIds: string[] = [];
    let existingInNow = 0;
    let totalNow = 0;
    let allLocal = true;

    for (const id in elements) {
      if (!Object.prototype.hasOwnProperty.call(elements, id)) continue;
      totalNow++;
      const el = elements[id]!;
      const prev = prevElements[id];
      if (prev !== undefined) existingInNow++;
      if (prev === el) continue;
      if (!LOCAL_ONLY_KINDS.has(el.kind) || (prev !== undefined && !LOCAL_ONLY_KINDS.has(prev.kind))) {
        allLocal = false;
        break;
      }
      dirtyIds.add(id);
    }

    if (allLocal && existingInNow < snap.elementCount) {
      for (const id in prevElements) {
        if (!Object.prototype.hasOwnProperty.call(prevElements, id)) continue;
        if (id in elements) continue;
        const prev = prevElements[id]!;
        if (!LOCAL_ONLY_KINDS.has(prev.kind)) {
          allLocal = false;
          break;
        }
        removedIds.push(id);
      }
    }

    // Only take the incremental path when a small fraction changed (saves copying the map on whole-model swaps).
    if (allLocal && dirtyIds.size + removedIds.length <= Math.max(64, totalNow >> 3)) {
      const repainted = repaintedFittings([...dirtyIds, ...removedIds], prevElements, elements);
      // Expand routed-link neighbours by 2 hops so fittingBody, segmentCutback
      // and insulationEnvelope always reflect neighbouring segment/fitting edits.
      const frontier = new Set<string>();
      for (const id of dirtyIds) {
        const el = elements[id];
        if (el) collectRunLinkIds(el, frontier);
        const prev = prevElements[id];
        if (prev) collectRunLinkIds(prev, frontier);
      }
      for (const id of removedIds) {
        const prev = prevElements[id];
        if (prev) collectRunLinkIds(prev, frontier);
      }
      const hop2 = new Set<string>();
      for (const id of frontier) {
        dirtyIds.add(id);
        const el = elements[id];
        if (el) collectRunLinkIds(el, hop2);
      }
      for (const id of hop2) {
        if (id in elements) dirtyIds.add(id);
      }
      for (const id of repainted) dirtyIds.add(id);

      // A new elements container with identical records needs no Map copy.
      const nextById = dirtyIds.size || removedIds.length ? new Map(snap.byId) : snap.byId;
      for (const id of removedIds) nextById.delete(id);
      for (const id of dirtyIds) {
        const el = elements[id];
        if (!el || (levels && !levels.has(levelOf(el.partition)))) {
          nextById.delete(id);
          continue;
        }
        const solids = elementSolids(el, rules, model, standing);
        if (solids.length > 0) nextById.set(id, solids);
        else nextById.delete(id);
      }

      lastModelSolids = {
        elements,
        elementCount: totalNow,
        rules,
        levels,
        classRegistry,
        fittingFamilies,
        hasClass,
        partReady,
        standing: standing?.key,
        byId: nextById,
      };
      const out: Solid[] = [];
      for (const list of nextById.values()) {
        if (list.length === 1) out.push(list[0]!);
        else if (list.length > 1) out.push(...list);
      }
      return out;
    }
  }

  // Full pass (cold model, level/wall/type/system edit, or whole-model swap).
  const out: Solid[] = [];
  const byId = new Map<string, readonly Solid[]>();
  const levelElevByKey = new Map<string, number>();
  let hasLevels = false;
  for (const lvl of elementsOfKind(elements, "level")) {
    hasLevels = true;
    levelElevByKey.set(lvl.id, lvl.elevationMm);
    levelElevByKey.set(lvl.name, lvl.elevationMm);
  }
  const fullClassReg = hasClass ? classRegistry : null;
  let elementCount = 0;
  for (const id in elements) {
    if (!Object.prototype.hasOwnProperty.call(elements, id)) continue;
    elementCount++;
    const el = elements[id]!;
    if (levels && !levels.has(levelOf(el.partition))) continue;
    const solids = cachedElementSolids(el, rules, model, levelElevByKey, hasLevels, fullClassReg, fittingFamilies, standing);
    if (solids.length > 0) {
      byId.set(id, solids);
      if (solids.length === 1) out.push(solids[0]!);
      else out.push(...solids);
    }
  }
  lastModelSolids = {
    elements,
    elementCount,
    rules,
    levels,
    classRegistry,
    fittingFamilies,
    hasClass,
    partReady,
    standing: standing?.key,
    byId,
  };
  return out;
}

/** Element ids whose shape must be rebuilt going from `before` to `after` (id + version identity). */
export function changedElements(before: ModelState | null, after: ModelState): { changed: ElementId[]; removed: ElementId[] } {
  const changed: ElementId[] = [];
  const removed: ElementId[] = [];
  // A type's values shape every part of that type.
  const changedTypes = new Set<string>();
  // A system's look colours every run on it.
  const changedSystems = new Set<string>();
  for (const [id, el] of elementEntries(after.elements)) {
    if (el.kind === "part_type" && before?.elements[id] !== el) changedTypes.add(id);
    if (el.kind === "mep_system" && before && before.elements[id] !== el) changedSystems.add(id);
  }
  for (const [id, el] of elementEntries(after.elements)) {
    const prev = before?.elements[id];
    if (!prev || prev.version !== el.version || prev !== el || (el.kind === "part" && changedTypes.has(el.typeId)) || ((el.kind === "run_segment" || el.kind === "run_fitting") && changedSystems.has(el.systemId))) changed.push(el.id);
  }
  // A hosted record's body is sized from its host (a frame as deep as its wall): a changed host rebuilds what it hosts.
  // Read through the kernel's carried hosted index, so an edit never scans the model.
  if (before) {
    const changedSet = new Set(changed);
    for (const id of [...changed]) {
      for (const v of hostVoidsOf(after.elements, id)) {
        if (changedSet.has(v.elementId)) continue;
        changed.push(v.elementId);
        changedSet.add(v.elementId);
      }
    }
  }
  if (before) for (const [id, el] of elementEntries(before.elements)) if (!(id in after.elements)) removed.push(el.id);
  // A fitting without a finish of its own takes the one its runs share.
  if (before) {
    const listed = new Set(changed);
    for (const id of repaintedFittings([...changed, ...removed], before.elements, after.elements)) if (!listed.has(asElementId(id))) changed.push(asElementId(id));
  }
  return { changed, removed };
}
