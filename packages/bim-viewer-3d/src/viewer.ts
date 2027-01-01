/**
 * The 3D model view: linked IFC references drawn by That Open Fragments,
 * authored MEP drawn as kernel-generated three.js solids on top, one camera
 * rig for 3D orbit and a top-down plan cut, a section box, level isolation,
 * discipline visibility and picking.
 */
import * as THREE from "three";
import { ScalarField, type ScalarFieldFrame } from "./scalar-field";
import { drawTemperatureContext } from "./temperature-context";
import { TemperatureCloud, type TemperatureSeries } from "./temperature-cloud";
import { VectorField, type VectorSymbol } from "./vector-field";
import { holdStill, isLineSegments, isMesh } from "./scene-objects";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { HighlightLook } from "./adaptive-ink";
import CameraControls from "camera-controls";
import { FragmentsModels, type FragmentsModel } from "@thatopen/fragments";
import { asElementId, cameraPoseHeightMm, carryRevision, type BimElement, DEFAULT_SITE, draftElements, elementEntries, elementsOfKind, isIdentityMaterialUvTransform, isUnseen, MATERIAL_ID_KEY, terrainRecords, partBaseMm, partClearances, partFloorMm, partSweep, placeClearance, resolveElementMaterialUvTransform, resolveElementPlanarReflection, resolveSavedOperationSteps, siteOf, type Aabb3, type CameraPath, type CropBox3d, type CropFace, type Flythrough, type DisplayContext, type ElementId, type ModelState, type ParamValue, type PartInstance, type PartTypeDefinition, type PartTypeElement, type PlacedClearance, type Point3, type RouteJoin, type SampledCameraPose, type StillRenderSpec, type View3dCamera, type ViewAtmosphere, type Wall, type WalkPhotoPose, WALK_MAX_PITCH_RAD, walkPhotoPoseSchema, findLevelByName, walkStart, normalizeLevelName, samePoint, unitSystemOf } from "@permitzip/bim-kernel";
import { atmosphereStateFromView, atmosphereWithLook, viewAtmosphereFromState } from "./view-atmosphere-sync";
import { reflectSkyLight } from "./ambient-reflection";
import { RoomLight } from "./room-light";
import { readRoomLight } from "./room-shader";
import { toneCurve } from "./tone-curve";
import { exposedBy, moodLight } from "./walk-light";
import { WalkInside, type InsideLook, type InsideSpot, type InsideView, type OpenedDrawing } from "./walk-inside";
import { CutSource, linesOf, windowFace } from "./window-cut";
import { type FrameDetail, WalkDetail } from "./walk-detail";
import { OpenSky } from "./open-sky";
import { WalkLighting, type WalkLightState } from "./walk-lighting";
import { announceCalls, IdlePace } from "./idle-pace";
import { captureViewerStill, encodeRasterCanvas, type StillCaptureProgress, type StillCaptureResult } from "./still-capture";
import { recordCameraFlythrough, type FlythroughFrame, type FlythroughHost, type FlythroughProgress, type FlythroughResult } from "./camera-path";
import { recordFlythroughStoryboard, type FlythroughStoryboardResult } from "./flythrough-storyboard";
import { hasPlanarReflectionFlag, PlanarReflectionController } from "./planar-reflections";
import { SurfaceDecalRenderer } from "./surface-decals";
import {
  DEFAULT_ATMOSPHERE_STATE,
  kelvinToHex,
  synthesizeSolarSceneConfig,
  type AtmosphereState,
  type SiteContextVisibility,
} from "./atmosphere-controller";
import { SiteContextRenderer } from "./site-context";
import {
  applyInteriorEnclosureLighting,
  detectCameraInteriorEnclosure,
  type CameraEnclosureState,
} from "./enclosed-interior";
import { liveDisplayOf, liveStandingOf, liveViewRangeExcludes, templatedView, type CategoryView } from "./live-display";
import { livePlanSymbols, symbolPositions, type LivePlanText } from "./live-plan-graphics";
import { withCrowns } from "./crowns";
import { buildVectorUnderlayBatches, mountVectorUnderlays } from "./vector-underlays";
import { buildScalarHeatmapGroup, type ScalarHeatmapOverlay } from "./scalar-heatmap";
import { SceneLightingController, SCENE_LIGHTING_PRESETS, type SceneLightEmitter, type SceneLightingPreset } from "./scene-lighting";
import { picturesSettled, wearsPictures } from "./material-pictures";
import { patternsPainted } from "./pattern-painter";
import { buildPbrMaterial, cutFromBoards } from "./pbr-textures";
import { POINT_REACH_M, gameWalkConfig, GameWalkController, resolveGroundHeight } from "./game-walk";
import { renderBackendFactory, type RenderBackend, type RenderBackendFrame, type RenderBackendProgress } from "./render-backend";
import type { RenderStyleDef } from "./render-style-point";
import { TuftField, growsTufts } from "./tufts";
import { lookSource } from "./look-source";
import { NearFiles, type FileHost, type FilePart } from "./near-files";
import type { VisualAssetDecoderConfig, VisualAssetManager, VisualFiles } from "./visual-assets";
import type { PhysicalSkyController, SunCsmController } from "./realistic-pipeline";
import { drawAtTrueDepth, roundsCoarsely, tieOffset } from "./depth-ties";
import {
  applyReversedDepthMode,
  CLOSEST_NEAR_M,
  DEFAULT_FAR_M,
  drawWithNearLimit,
  resolveDepthProfile,
  siteVisualContextRadiusM,
  supportsReversedDepthBuffer,
  type DepthProfile,
  type DepthProfileMode,
} from "./near-limit";
export type { DepthProfile, DepthProfileMode };
import { getDeviceBudgets, updateDeviceGpuProfile, type DeviceResourceBudgets } from "./device-profile";
import { PlanFootprintGrid } from "./plan-near-miss";
import { kernelToScene, MM, sceneToKernel, sceneToPoint, type Mat4Rows, type Vec3Tuple } from "./coords";
import { placeReference } from "./reference-placement";
import { robustCore } from "./framing";
import { liveView, solidsTopMm } from "./live-view";
import { castsShadow } from "./group-style";
import { SolidGrid } from "./solid-grid";
import { DEFAULT_ELEVATIONS, elementSolids, modelSolids, solidsAhead, partBodySolids, partCarriedSolids, partFeatureSolids, partPlace, partTypeMeshes, partTypeSkins, partTypeSkinSteps, routeJoinSolids, type ElevationRules, type RenderGroup, type Solid } from "./native-geometry";
import { DrawMeshes } from "./draw-meshes";
import { MeshLines } from "./mesh-lines";
import { boundsOf, sampleOf, StandIn, trianglesOf, WaitingDraws } from "./waiting-draws";
import { KeptDraws, sameDrawSolids, settled, type Draw } from "./kept-draws";
import { batchOwnerAt, groupMeshSolids, joinMeshSolids, type MeshBatch } from "./mesh-batches";
import { WalkDistance } from "./walk-distance";
import { bySquare, COPIES, drawnAlike, outlineNearest, placeOfHit, SolidBatch, type Outlined, type Piece } from "./solid-batch";
import { frameShare, within } from "./frame-time";
import { handShapeWithin } from "./walk-hand-shape";
import { buildShaders, ShadersAhead, shadersOf } from "./shaders-ahead";
import { layingKey } from "./paint-uvs";
import { paintedGeometry } from "./paint-geometry";
import { PaintTextures, type PictureReader } from "./paint-textures";
import { cleanEdgesGeometry } from "./feature-edges";
import { hideStretches, ownedStretches, readWhole, showStretches } from "./hide-triangles";
import { applyCeilingGridUVs, applyMaterialUvTransform, buildStudioEnvironment, disposeEnvironmentTexture, ensureBoxUVs, inflateAlongNormals, layBoards, layPrimitiveAtRealSize, proceduralPatternsOverLimit } from "./procedural-textures";
import { isProjectAssetRef, materialFingerprint, materialIn, surfaceGroupLook, surfaceLook, type MaterialDef, type MaterialTextureMaps, type PictureRef } from "@permitzip/bim-kernel";
import { readAuthoringTool, readReferenceItem, type ReferenceItemProperties } from "./item-properties";
import { nearestTurn, type Orientation, type PlanRectMm } from "./orientation";
import { screenBoxes, type ScreenRect } from "./box-select";
import {
  ARROW_PX,
  buildArrows,
  buildDepthAwareAxisLines,
  chooseOrbitPivot,
  gizmoHandleAt,
  gizmoScreen,
  metresPerPixel,
  planUpVector,
  pointOnScreen,
  updateDepthAwareAxisLines,
  type GizmoHandle,
  type GizmoScreen,
} from "./origin-gizmo";
import { ViewerPalette, type ViewerColors } from "./viewer-colors";
import { matchCamera, orthoZoomFor, type Projection, type ViewCamera } from "./projection";
import { makeCameraControls, pinOrbitPoint, zoomFloorFor, type PointZoomControls, type ZoomAnchorQuery } from "./navigation";
import { cameraRouteGuide } from "./camera-route-guide";
import { releaseWalkOnBlur, WALK_SPEED_SCALE_MAX, WALK_SPEED_SCALE_MIN, WALK_SPEED_WHEEL_LOG_STEP, WalkMotion } from "./walk";
import { bufferRatio, ShadowPace, walkPixelRatio } from "./walk-frame";
import { WalkEffects } from "./walk-effects";
import { metName, type DriveCheck, type DriveGuard, type JointCheck } from "./walk-guard";
import type { DrivePaint } from "./walk-paint";
import { WalkPlay, type WalkDriving, type WalkPlayHost } from "./walk-play";
import { ColliderSpatialIndex, interactionHit } from "./collider-index";
import { withModelPacks } from "@permitzip/bim-kernel/packs";
import { asksToPlay, GROUND_BODY, rideOn, staysPut, UsableIndex, hearingRange, type Heard, type Ride, type Usable, type UseEvent, type WalkCourse, type WalkGame, type WalkMark, type WalkProfile, displayContextOf, resolveViewProps, viewCropBox3d, type ViewElement } from "@permitzip/bim-kernel";
import { ClimbingHands } from "./walk-climbing";
import type { Held } from "./walk-grip";
import { WalkUse, walkTargets, type WalkTarget } from "./walk-use";
import { WallPull, type WallEditor } from "./walk-pull";
import type { WallProposal, WallTouch, WristHost } from "./walk-wrist";
import type { WalkMover, WalkMoverMotion, WalkRider } from "./walk-mover-point";
import { WalkAvatars, type AvatarChoice, type OfferedLooks } from "./walk-avatars";
import { WalkBehind, type WalkAim, type WalkSelf } from "./walk-behind";
import { SkinShapes } from "./skin-meshes";
import { WalkCourseRun } from "./walk-course";
import { WalkGameRun, type WalkGameControls, type WalkGameView } from "./walk-game";
import { walkerAccent } from "./walk-colors";
import { WalkMarks } from "./walk-marks";
import { followWalkMap, type WalkMapFrame } from "./walk-map";
import { WalkTogether, type Walker, type WalkPose } from "./walk-together";
import { WalkCompany, type FollowEnd } from "./walk-company";
import { lookKeyOf, walkKeyOf } from "./walk-keys";
import { NORMAL_REFERENCE_TONE, baseMaterials, overlayMaterial, referenceMayWinPick, sameReferenceTone, setReferencePlanFaces, toneMaterial, type ReferenceTone } from "./reference-tone";
import type { ReferenceLeavesOut } from "./reference-tone-plan";
import { NO_REPLACED, replacedGlobalIds, replacedItems, sameReplaced, type ReplacedBySource } from "./reference-replaced";
import { NO_INSETS, planFit, type FrameInsets } from "./plan-fit";
import { CropBoxOutline, cropBoxScenePlanes, faceDragOffsetMm, firstKeptHit, gripsOnScreen, keptByPlanes, type GripOnScreen } from "./crop-box";
import { CropCaps } from "./crop-caps";
import { facingRay, SurfacePicker, toSurfaceHit, type SceneSurfaceHit, type SurfaceHit, type SurfaceQuery } from "./surface-pick";
import { SeeThrough } from "./see-through";
import { ElementTints, type ElementTint } from "./element-tints";
import { solidRotation } from "./solid-pose";
import { nativeHiddenByLinked } from "./hover-occlusion";
import { uniquePlanPicks } from "./overlap-picks";

export type ViewMode = "3d" | "plan";

/**
 * Exclusive owner of 3D camera navigation (keyboard walk, floor-walk,
 * route-follow, waypoint flyover, or a host-provided mode). Claiming a new
 * mode calls `stop()` on the previous owner so two navigation modes never
 * compete for camera controls, Escape, or projection.
 */
export interface CameraModeClaim {
  readonly id: string;
  readonly stop: () => void;
}

/** A frame longer than this (seconds) counts as one this long for a walk step. */
const WALK_MAX_FRAME_SECONDS = 0.1;
/** A walk moves on the ground plane: the world's up. */
const WALK_UP = new THREE.Vector3(0, 1, 0);
/** Links of what is this near a walker are read before the rest (m). */
const READ_FIRST_M = 8;

/** A material Fragments makes reaches a mesh within a few frames of being made. */
const REFERENCE_MATERIAL_WATCH_FRAMES = 30;

type ReferenceListener = (id: string, model: FragmentsModel | null, converted: readonly number[]) => void;

interface LoadedEntry {
  readonly model: FragmentsModel;
  readonly info: LoadedReference;
  readonly hiddenIds: number[];
  /** Items the open view hides: by IFC category, one by one, or by whose work they are. */
  toneHiddenIds: number[];
  /** The items the open view's Show only leaves out, by the function that said so. A file doesn't change, so its answer stays. */
  leftOut?: { readonly by: ReferenceLeavesOut; readonly ids: readonly number[] };
  readonly categoryIds: Map<string, number[]>;
  /** Undoes the importer's recentring (the file's own base point), so a new placement can be applied without reloading. */
  readonly toIfc: THREE.Matrix4;
  /** True when tone paint/category hides were deferred while the reference was hidden. */
  dirtyTone?: boolean;
  /** Items the open model has its own converted element for, and their parts (`reference-replaced.ts`), sorted. */
  replacedIds?: number[];
  /** Every version of this link (absent: the host didn't say), so a converted element hides only in the link it came from. */
  readonly versionIds?: readonly string[];
  /** The program that wrote the file, read once on first ask (`readAuthoringTool`). */
  authoringTool?: Promise<string | null>;
}
export type ReferenceDiscipline = "architecture" | "mep";

export interface ReferenceSpec {
  readonly id: string;
  readonly label: string;
  readonly discipline: ReferenceDiscipline;
  readonly bytes: ArrayBuffer;
  /** Link -> host placement as recorded by the exporter (IFC axes, metres, row-major). */
  readonly ifcPlacement?: Mat4Rows;
  /** Every version of this link; a converted element remembers the version it came from (`reference-replaced.ts`). */
  readonly versionIds?: readonly string[];
}

export interface LoadedReference {
  readonly id: string;
  readonly label: string;
  readonly discipline: ReferenceDiscipline;
  readonly loadMs: number;
  readonly levels: readonly { readonly name: string; readonly localIds: readonly number[] }[];
}

export type Pick =
  | { readonly source: "native"; readonly elementId: ElementId; readonly point: THREE.Vector3 }
  | { readonly source: "reference"; readonly referenceId: string; readonly localId: number; readonly point: THREE.Vector3 }
  | { readonly source: "marker"; readonly referenceId: string; readonly markerId: string; readonly point: THREE.Vector3 };
type NativeHit = Extract<Pick, { source: "native" }> & { readonly distance: number };

/**
 * A symbol for an element a reference's IFC left out (a receptacle has no 3D
 * body), drawn at the location Revit records. Same screen size at any zoom.
 */
export interface MarkerSpec {
  readonly id: string;
  /** Scene metres (already through the reference's placement). */
  readonly position: Vec3Tuple;
  /** Storey name, for level isolation; null shows on every level. */
  readonly level: string | null;
}

export interface ViewerStats {
  readonly fps: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly geometries: number;
  readonly textures: number;
}

export interface ViewerOptions {
  /** A read-only walk can be offline, with no shared presence to set the guest role. */
  readonly guest?: boolean;
  /** URL of the Fragments worker (bundled with the app; never fetched from a CDN). */
  readonly workerUrl: string;
  /** Trusted decoder base URLs for compressed GLB assets, including site scatter. */
  readonly visualAssetDecoderConfig?: VisualAssetDecoderConfig;
  /** The 3D files kept with the model. Absent, a part's file is only taken from the address its type names. */
  readonly visualFiles?: VisualFiles;
  readonly elevations?: ElevationRules;
  /** Called after every rendered frame where stats changed meaningfully. */
  readonly onStats?: (stats: ViewerStats) => void;
  /** On-screen colors from the host's theme; missing slots use neutral defaults. */
  readonly colors?: Partial<ViewerColors>;
  /** Reads the picture files paintings name. Without it they show their other marks. */
  readonly pictures?: PictureReader;
  /** People the host offers to whoever walks. Without them, whoever chose nobody is drawn plain. */
  readonly walkPeople?: OfferedLooks | undefined;
  /** Told once for each picture that can't be drawn, and why. */
  readonly onPictureProblem?: (ref: PictureRef, why: string) => void;
  /** False draws every solid on its own, however many there are: the way out where a browser draws groups of them wrong. Slow in a big building. */
  readonly groupSolids?: boolean;
}

/** Plan symbols sit this far under the cut, so the cut never clips them. */
const PLAN_SYMBOL_BELOW_CUT_MM = 50;
/** Drawn after the model, so a swing over a floor reads like the printed plan. */
const PLAN_SYMBOL_RENDER_ORDER = 10;
/** A plan with no saved view draws its symbols as a 1:100 plan would. */
const DEFAULT_PLAN_SYMBOL_SCALE = 100;

const PICK_TOLERANCE_PX: readonly (readonly [number, number])[] = [[0, 0], [-4, 0], [4, 0], [0, -4], [0, 4], [-8, 0], [8, 0], [0, -8], [0, 8]];
/** In plan, a footprint this close to the pointer still picks when every ray missed (the rays' own reach). */
const PICK_NEAR_MISS_PX = 8;
/** One draw looks for the edges of this many triangles at once. The rest follow in the frames after it. */
const OUTLINED_AT_ONCE = 10_000;
/** One draw makes about this many triangles of what is new at once, nearest first. The rest follow in the frames after it. */
const MADE_AT_ONCE = 10_000;
/** While the camera stands still, parts that come later show this often, in milliseconds: a picture for each would take longer than they do. */
const SHOW_ARRIVALS_MS = 250;
/** How long that may take in a quick frame while the camera stands still, in milliseconds. In a slow one, a third of it. */
const STILL_FRAME_MS = 24;
/** Shaders that are ready are taken into use for this long in one frame. A browser that can't say which are ready may take longer over the last of them. */
const SHADERS_MS = 12;
/** How long a frame may work on a 3D file that just came. */
const FILE_MS = 4;
/** A shape and a line as a window cuts them, to build shaders for. */
const PROBE = windowFace({ at: new THREE.Vector3(), axis: new THREE.Vector3(0, 0, -1), u: new THREE.Vector3(1, 0, 0), v: new THREE.Vector3(0, 1, 0), radius: 0, depth: 0 }, 0, 0, 0);
const PROBE_LINE = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(6), 3));
/** Above this many solids, authored elements are instanced (no outlines) to keep frame time flat. */
const INSTANCE_THRESHOLD = 4000;
/** How many ways boards of one shape are cut from the wood. Neighbors in an element always differ. */
const CUTS = 4;
const boardCuts = new WeakMap<Solid, number>();
/** Marker size as a fraction of the view's height (sizeAttenuation off). */
const MARKER_SCREEN_SIZE = 0.028;
const MARKER_PICK_SLACK_M = 0.5;
/** How long `shapesAhead` works before it lets the page answer. */
const SHAPES_TURN_MS = 40;
/** A crop that starts at a floor keeps that floor: it is tested this far above. */
const CROP_FLOOR_M = 0.1;
const POINT_AGAIN_MS = 1000;

/** A device symbol: a filled circle with two short bars (the plan mark for a receptacle or box). */
function markerTexture(fill: string, outline: string): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't draw the fixture symbols (no 2D canvas).");
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 4, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = outline;
  ctx.stroke();
  ctx.lineWidth = 5;
  for (const x of [size * 0.4, size * 0.6]) {
    ctx.beginPath();
    ctx.moveTo(x, size * 0.3);
    ctx.lineTo(x, size * 0.7);
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Canvas pixels per text cap height: enough for a crisp tag at plan zoom. */
const PLAN_TEXT_PX = 48;

/** One line of plan text (a home-run tag, a mark) as a sprite texture, in `color`. */
/** A highlight over an object of this shape (see `HighlightLook`). Takes over `geometry`. */
function outlineOf(geometry: THREE.BufferGeometry, look: HighlightLook): THREE.Object3D {
  const mark = new THREE.Mesh(geometry, look.passes[0]);
  mark.renderOrder = look.orderOf(0);
  look.passes.slice(1).forEach((material, i) => {
    const pass = new THREE.Mesh(geometry, material);
    pass.renderOrder = look.orderOf(i + 1);
    mark.add(pass);
  });
  const hard = cleanEdgesGeometry(geometry, 30);
  if (hard.getAttribute("position").count > 0) {
    const edges = new LineSegments2(new LineSegmentsGeometry(), look.edges);
    edges.geometry.setPositions(hard.getAttribute("position").array as Float32Array);
    edges.renderOrder = look.orderOf(1);
    mark.add(edges);
  }
  hard.dispose();
  // A pick goes to the object, never to its highlight.
  mark.traverse((o) => { o.raycast = () => undefined; });
  return mark;
}

function planTextTexture(text: string, color: string): { texture: THREE.CanvasTexture; aspect: number } {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't draw the plan's tags (no 2D canvas).");
  const font = `${PLAN_TEXT_PX}px sans-serif`;
  ctx.font = font;
  const width = Math.max(1, Math.ceil(ctx.measureText(text).width));
  canvas.width = width;
  canvas.height = Math.ceil(PLAN_TEXT_PX * 1.3);
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.fillText(text, 0, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, aspect: canvas.width / canvas.height };
}

/** Draws sharing one finish, split where a discipline fades just some of them. */
interface WalkSurface {
  readonly entries: NativeEntry[];
  readonly first: Solid;
  readonly faded?: THREE.Material;
  readonly joined: boolean;
  readonly original: THREE.Material;
  readonly realistic: boolean;
  alternate?: THREE.Material;
  current: THREE.Material;
}

interface NativeEntry {
  /** A `StandIn` until it is made. */
  object: THREE.Object3D;
  /** A deferred draw replaces its own child in place, without a scan of the building. */
  slot?: number;
  solids: readonly Solid[];
  elementId: ElementId;
  /** One mesh for many elements (walls per level): `elementId` is only its first; picks read the triangle's owner. */
  batch?: {
    readonly owners: MeshBatch["owners"]; readonly triangleOwner: MeshBatch["triangleOwner"];
    /** Its triangles' corners, and its outline, once it has one, with whose each line is. */
    readonly index: THREE.BufferAttribute; outline?: { readonly geometry: THREE.BufferGeometry; readonly owners: Int32Array };
  };
  /** Whether it is such a mesh, or will be. */
  readonly joined?: boolean;
  /** Its lines, where they can come later. */
  lines?: Outlined;
}

/** What a solid's shape has in common with those it can be drawn together with (`drawnAlike`), as painted then. */
const alike = new WeakMap<Solid, { readonly laying: string; readonly shape: string }>();
/** The same for one without a painting. */
const PLAIN = drawnAlike(new THREE.BoxGeometry());

const listed = <K, V>(lists: Map<K, V[]>, key: K, value: V): void => {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
};

/** One solid's place among many in one draw. */
interface NativePiece {
  readonly batch: SolidBatch;
  readonly piece: number;
}

/** Solids drawn many at a time cast and take shadows in a realistic picture and in a walk. In a plain 3D view shaped ones always did, and boxes and pipes never. */
function shadeBatch(batch: SolidBatch, shaded: boolean): void {
  const [first] = batch.solids;
  batch.receiveShadow = shaded || first?.shape === "mesh";
  batch.castShadow = batch.receiveShadow && castsShadow(first?.group);
  batch.leaveOutThin = shaded;
}

/** A drawing view's visual style, as the live model shows it. */
export type ViewerVisualStyle = "wireframe" | "hidden_line" | "shaded" | "shaded_edges" | "realistic";

/** A plan camera as the viewer holds it: the point it looks at (scene metres), the view's half-height and its zoom. */
export interface PlanCameraState {
  readonly targetX: number;
  readonly targetZ: number;
  readonly halfHeight: number;
  readonly zoom: number;
}

/** Render groups drawn see-through over the model: a solid element under the pointer wins the pick over them. */
export const SEE_THROUGH_PICK_GROUPS: ReadonlySet<string> = new Set(["mounting_plane"]);

/**
 * The pick under a pointer with a few pixels of tolerance: the first solid hit
 * over the tolerance offsets, else a solid near miss (plan), else the first
 * see-through hit (a mounting plane over the work is picked only when nothing
 * solid is under the pointer).
 */
export function pickPreferringSolid<P>(
  offsets: readonly (readonly [number, number])[],
  exact: (dx: number, dy: number) => { readonly solid: P | null; readonly seeThrough: P | null } | null,
  nearSolid: () => P | null,
): P | null {
  let seeThrough: P | null = null;
  for (const [dx, dy] of offsets) {
    const hit = exact(dx, dy);
    if (hit?.solid) return hit.solid;
    seeThrough ??= hit?.seeThrough ?? null;
  }
  return nearSolid() ?? seeThrough;
}

/** From one ray's hits, nearest first: the nearest solid one, and the nearest see-through one before it. */
export function choosePickHits<P>(hits: readonly { readonly pick: P; readonly seeThrough: boolean }[]): { readonly solid: P | null; readonly seeThrough: P | null } {
  return { solid: hits.find((h) => !h.seeThrough)?.pick ?? null, seeThrough: hits.find((h) => h.seeThrough)?.pick ?? null };
}

/**
 * Probe the active WebGL GPU renderer, software-fallback status, and max texture size
 * so both the 3D viewer and 2D sheet rasterizer automatically adapt to the host machine.
 */
function probeWebGLGpu(renderer: THREE.WebGLRenderer): {
  readonly renderer: string | null;
  readonly isSoftwareGpu: boolean;
  readonly maxTextureSize: number | null;
} {
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const unmasked = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? "") : "";
    const basic = String(gl.getParameter(gl.RENDERER) ?? "");
    const combined = `${unmasked} ${basic}`.trim();
    const maxTex = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    return {
      renderer: combined || null,
      isSoftwareGpu: /swiftshader|llvmpipe|software|basic render driver|mesa offscreen/i.test(combined),
      maxTextureSize: Number.isFinite(maxTex) && maxTex > 0 ? maxTex : null,
    };
  } catch {
    return { renderer: null, isSoftwareGpu: false, maxTextureSize: null };
  }
}

/**
 * Serializes `FragmentsModels` worker teardown across viewer instances so
 * branch switches and reloads never overlap two ~400-600 MB worker heaps.
 */
let pendingFragmentsDispose: Promise<void> = Promise.resolve();

const NO_HOSTED: readonly object[] = [];

/** The doors and windows in each wall of `view`, by the wall's id. */
function hostedOpenings(view: ModelState): Map<string, object[]> {
  const out = new Map<string, object[]>();
  for (const [, el] of elementEntries(view.elements)) {
    if (el.kind !== "opening" || ("deleted" in el && el.deleted)) continue;
    const list = out.get(el.hostId);
    if (list) list.push(el);
    else out.set(el.hostId, [el]);
  }
  return out;
}

export class ModelViewer3D {
  readonly scene = new THREE.Scene();
  readonly renderer: THREE.WebGLRenderer;
  private readonly perspective: THREE.PerspectiveCamera;
  private readonly ortho: THREE.OrthographicCamera;
  /** The 3D view's parallel camera (plan keeps its own straight-down one). */
  private readonly orthoView: THREE.OrthographicCamera;
  private sunLight: THREE.DirectionalLight | null = null;
  private lightingController: SceneLightingController | null = null;
  private roomLight: RoomLight | null = null;
  private exposed = 0;
  private readonly lightEmitterRoot = new THREE.Group();
  private readonly lightFocusScratch = new THREE.Vector3();
  private shadowsEnabled = true;
  private renderQuality: "draft" | "standard" | "high" = "standard";
  private readonly deviceBudgets: DeviceResourceBudgets;
  private readonly coarseCorners: boolean;
  private depthProfile: DepthProfile = {
    mode: "standard",
    reversedDepth: false,
    floatDepthTexture: false,
    farM: DEFAULT_FAR_M,
    sceneRadiusM: 0,
  };
  private nativeExtentRadiusM = 0;
  private siteContextExtentRadiusM = 0;
  private referenceExtentRadiusM = 0;
  private studioEnv: THREE.Texture | null = null;
  /** Lazily loaded physical sky + post-process / progressive studio render backends (`realistic` style). */
  private realisticStyle: RenderStyleDef | null = null;
  private customRenderBackendId: string | null = null;
  private progressiveStudioOn = false;
  private activeBackend: RenderBackend | null = null;
  private activeBackendId: string | null = null;
  private readonly shadersAhead = new ShadersAhead();
  private physicalSky: PhysicalSkyController | null = null;
  private sunCsm: SunCsmController | null = null;
  private readonly csmSunDirScratch = new THREE.Vector3();
  private realisticModulePromise: Promise<typeof import("./realistic-pipeline")> | null = null;
  private pathTracerModulePromise: Promise<typeof import("./pathtracer-backend")> | null = null;
  private visualAssetManager: VisualAssetManager | null = null;
  private visualAssetModulePromise: Promise<typeof import("./visual-assets")> | null = null;
  private readonly visualAssetRoot = new THREE.Group();
  private readonly visualFallbackMeshes = new Map<ElementId, THREE.Object3D[]>();
  private readonly siteContextRenderer = new SiteContextRenderer({
    finishes: () => (this.visualStyle === "realistic" ? (id) => this.assetFinish("furnishing", id) : undefined),
    onNeedsRender: () => {
      this.patchSceneMaterialsForCsm();
      this.activeBackend?.resetAccumulation();
      this.renderDirty = this.tuftsDue = true;
    },
  });
  /** What covers bodies whose material is cut-out tufts, like leaves. Only a Realistic view has any. */
  private readonly tufts = new TuftField((id) => this.assetFinish("furnishing", id));
  /** The 3D files of what is drawn in groups, near the camera. */
  private readonly nearFiles = new NearFiles(this.fileHost());
  private readonly fileShaders = new ShadersAhead();
  private tuftsDue = false;
  private readonly surfaceDecalRenderer = new SurfaceDecalRenderer({
    onNeedsRender: () => {
      this.activeBackend?.resetAccumulation();
      this.renderDirty = true;
    },
  });
  private readonly planarReflectionController = new PlanarReflectionController();
  private atmosphere: AtmosphereState = { ...DEFAULT_ATMOSPHERE_STATE };
  private massingShown = DEFAULT_ATMOSPHERE_STATE.siteContext.massing;
  /** What a play lights the walk by, over `atmosphere`. Never saved. */
  private walkLook: ViewAtmosphere | null = null;
  private walkLit: { readonly of: AtmosphereState; readonly state: AtmosphereState } | null = null;
  private lastCameraEnclosure: CameraEnclosureState = { enclosed: false, windowless: false, spaceId: null, spaceName: null };
  private lastEnclosureCheckPos: [number, number, number] = [Number.NaN, Number.NaN, Number.NaN];
  private readonly atmosphereListeners = new Set<(state: AtmosphereState) => void>();
  private readonly lastRenderedCamPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly lastRenderedCamQuat = new THREE.Quaternion();
  private lastRenderedZoom = Number.NaN;
  private renderDirty = true;
  private readonly drawingListeners = new Set<(drawing: boolean) => void>();
  private lastDrawingReported = false;
  /** Something the picture shows may have changed since the last drawing (`announceCalls` below). */
  private redrawAsked = true;
  private readonly pace = new IdlePace(typeof window === "undefined" ? undefined : window);
  /** Grounded first-person walkthrough controller (gravity, stair-stepping, wall collision, pointer lock). */
  private gameWalk = new GameWalkController();
  private gameWalkOn = false;
  private readonly walkFrames = new Set<() => void>();
  private mapStep?: ReturnType<typeof followWalkMap> | undefined;
  private together: WalkTogether | null = null;
  /** What this walker's hands hold to climb. Null while they climb nothing, or their hands are busy. */
  private climbHeld: Held | null = null;
  private readonly company = new WalkCompany();
  /** Spots shown for a few seconds (walk-marks.ts). Session only. */
  private readonly marks = new WalkMarks();
  private pointed = 0;
  private pointedAt = -Infinity;
  private walkUse?: WalkUse;
  private walkShowHandsOn = true;
  private walkShowHandsListeners?: Set<(shown: boolean) => void>;
  /** What people can use in the model drawn now, kept across edits. */
  private readonly usables = new UsableIndex();
  /** What the model's circuits and controls turn on and off while walking (walk-effects.ts). */
  private readonly walkEffects = new WalkEffects({
    changed: (ids) => {
      this.walkPlay.linksChanged();
      this.walkLighting.switch(ids);
    },
    linked: (ids) => this.relinkWalk(ids),
    near: () => [...this.gameRun?.names() ?? [], ...this.roundWalker()],
    nameOf: (id) => this.markOf(id) || id,
  });
  private readonly useListeners = new Set<(event: UseEvent) => void>();
  private readonly touchListeners = new Set<(touch: WallTouch | null) => void>();
  /** The wall a thickness is being tried on, and that thickness, as the ghost shows it. */
  private wallGhost: { readonly wall: Wall; readonly thicknessMm: number } | null = null;
  private wallPull: WallPull | null = null;
  /** The model as a finger on a wall reads it: by id, each time. A game keeps the hands to itself. */
  private readonly wristHost: WristHost = {
    met: () => (this.gameRun ? null : this.walkPlay.looksAt()),
    meets: (at) => {
      const eye = this.perspective.position;
      const hit = this.gameWalk.firstHit(at.clone().sub(eye), at.distanceTo(eye) + 0.05);
      return hit ? this.hitElementId(hit) : null;
    },
    wall: (id) => {
      const el = this.lastAuthored?.view.elements[id];
      return el?.kind === "wall" ? el : null;
    },
    units: () => unitSystemOf(this.lastAuthored?.view),
    guest: () => this.walksAsGuest,
    touched: (touch) => {
      // An edit landed or they let go: the ghost is worked out from the wall as it is now.
      const wall = touch && touch.wallId === this.wallGhost?.wall.id ? this.wristHost.wall(touch.wallId) : null;
      this.ghostWall(wall && this.wallGhost ? { ...this.wallGhost, wall } : null);
      for (const listener of this.touchListeners) listener(touch);
    },
  };
  private readonly walkDoorColliders = new THREE.Group();
  private courseRun: WalkCourseRun | null = null;
  private gameRun: WalkGameRun | null = null;
  private walksAsGuest = false;
  /** The view whose game it is, when others in the walk can be in the round. */
  private gameId: string | undefined;
  private readonly roundListeners = new Set<(viewId: string) => void>();

  private pendingTeleport: { readonly eye: THREE.Vector3; readonly target: THREE.Vector3 } | null = null;
  private releaseGameWalkMode: (() => void) | null = null;
  private readonly gameFlightListeners = new Set<(active: boolean) => void>();
  private readonly gameWalkListeners = new Set<(active: boolean) => void>();
  private readonly walkNavigationPausedListeners = new Set<(paused: boolean) => void>();
  private driveGuard: DriveGuard | null = null;
  private joints: ((model: ModelState) => JointCheck) | null = null;
  private jointCache?: { model: ModelState; check: JointCheck };
  /** The part last asked about, for as long as the model stays the same. */
  private driveChecked: { readonly model: ModelState; readonly id: string; readonly check: DriveCheck | null } | null = null;
  private readonly walkPlayHost: WalkPlayHost = {
    part: (id) => {
      const elements = this.lastAuthored?.view.elements;
      const part = elements?.[id];
      const type = part?.kind === "part" ? elements?.[part.typeId] : undefined;
      return part?.kind === "part" && type?.kind === "part_type" ? { part, definition: type.definition } : null;
    },
    usesOf: (id) => this.usablesNow().usesOf(id),
    usableIds: () => this.usablesNow().ids(),
    move: (id, values) => { this.walkUse?.move(id, values); },
    near: (id, mm, eyes) => this.walkUse?.near(id, mm, eyes),
    without: (id) => this.walkEffects.without(id),
    followers: () => this.usablesNow().withTrigger("run", "follow"),
    used: (event) => { for (const listener of this.useListeners) listener(event); },
    people: () => this.together?.people() ?? [],
    bounds: (id) => {
      const box = new THREE.Box3();
      for (const { center: [x, y, z], size } of this.solidsById.get(id) ?? []) {
        const plan = Math.hypot(size[0], size[2]) / 2;
        box.union(new THREE.Box3(new THREE.Vector3(x - plan, y - size[1] / 2, z - plan), new THREE.Vector3(x + plan, y + size[1] / 2, z + plan)));
      }
      return box.isEmpty() || this.lastAuthored?.view.elements[id]?.kind === "part" ? null : box;
    },
    partIds: () => (this.lastAuthored ? elementsOfKind(this.lastAuthored.view.elements, "part").map((part) => part.id) : []),
    partIdOf: (hit) => {
      const owner = interactionHit(hit);
      return owner ? this.hitElementId(owner) : null;
    },
    riders: (id, restore) => this.usablesNow().ridersOf(id).flatMap((rider) => {
      const ride = this.rideOn(id, rider);
      return ride ? this.takeRider(asElementId(rider), ride, restore) : [];
    }),
    solids: (part) => (this.lastAuthored ? partBodySolids(part, this.elevations, this.lastAuthored.view) : []),
    whole: (part) => (this.lastAuthored ? elementSolids(part, this.elevations, this.lastAuthored.view).map((solid) => ({ bodyId: part.id, solid })) : []),
    placed: (part) => {
      if (!this.lastAuthored) return null;
      const at = new THREE.Object3D();
      placeSolid(at, partPlace(part, this.elevations, this.lastAuthored.view));
      at.updateMatrix();
      return at.matrix;
    },
    mesh: ({ solid }) => {
      const geometry = this.surface(solid);
      ensureBoxUVs(geometry);
      const mesh = new THREE.Mesh(geometry, this.material(solid.group, solid.tint, solid));
      placeSolid(mesh, solid);
      mesh.userData.elementId = solid.elementId;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.add(new THREE.LineSegments(cleanEdgesGeometry(geometry, 30), this.palette.edge));
      return mesh;
    },
    shadowsFollow: () => this.shadowsFollow(),
    skins: (part) => {
      const { view } = this.lastAuthored ?? {};
      const type = view?.elements[part.typeId];
      const skins = view && type?.kind === "part_type" ? partTypeSkins(type.definition, view.modelId, part.values) : [];
      return skins.length > 0 ? new SkinShapes(skins, (of) => this.material(of.group, undefined, of), (of) => this.finishOf(of)?.textures) : null;
    },
    file: (id) => this.nearFiles.apart(asElementId(id)),
    hide: (id) => this.hidePartForPreview(asElementId(id)),
    settled: () => {
      this.syncCropCaps();
      this.invalidateShadows();
    },
    jointCheck: () => {
      const model = this.lastAuthored?.view;
      if (!model || !this.joints) return null;
      if (this.jointCache?.model !== model) this.jointCache = { model, check: this.joints(model) };
      return this.jointCache.check;
    },
    driveCheck: (id) => {
      const model = this.lastAuthored?.view;
      if (!model || !this.driveGuard) return null;
      if (this.driveChecked?.model !== model || this.driveChecked.id !== id) this.driveChecked = { model, id, check: this.driveGuard(model, id) };
      return this.driveChecked.check;
    },
    drawnNear: (x, z, reach) => [...this.drawnNear({ x, z, reach }), ...this.batchedNear(x, z, reach)],
    nameOf: (id) => metName(this.lastAuthored?.view.elements[id]),
  };
  /** Doors, breakers, buttons and trampolines while walking (walk-play.ts). Session only: it never edits the model. */
  private readonly walkPlay = new WalkPlay(this.walkPlayHost);
  /** Round windows into what people in the walk aim at (walk-inside.ts). Session only. */
  private readonly walkInside = new WalkInside({
    scene: this.scene,
    aim: (reach) => this.aimInside(reach),
    inModel: (ask) => this.inModel(ask),
    near: (at, reach) => this.modelNear(at, reach),
    open: (id) => this.openDrawing(asElementId(id)),
    stand: (id, whole) => {
      whole.userData.walkDoorId = id;
      whole.updateMatrixWorld(true);
      this.walkDoorColliders.add(whole);
      this.syncDoorColliders();
      return () => {
        whole.removeFromParent();
        this.syncDoorColliders();
      };
    },
    material: (materialId) => this.layerMaterial(materialId),
    looks: (id) => this.looksOf(asElementId(id)),
    ready: (looks) => this.canDraw(looks),
  });
  private readonly insideShaders = new ShadersAhead();
  private insideAsked: { readonly looks: readonly InsideLook[]; readonly probes: THREE.Group } | null = null;
  private readonly walkDetail: WalkDetail;
  /** The view's own pixel ratio while a walk draws directly into a smaller buffer. */
  private beforeWalkRatio?: number;
  private readonly softwareGpu: boolean;
  private walkDistance: WalkDistance | undefined;
  private captures = 0;
  private readonly openSky = new OpenSky();
  private readonly shadowPace = new ShadowPace();
  private readonly walkLighting = new WalkLighting(this.scene, {
    mood: () => this.litBy(),
    lamps: (levels) => this.lightingController?.setLampLevels(levels),
    switched: (ids) => this.lightWalk(ids),
    relight: (look) => {
      const before = this.litBy();
      this.walkLook = look;
      this.walkLit = null;
      const now = this.litBy();
      // Flicker and the flashlight don't light the model again.
      if ((Object.keys(now) as (keyof AtmosphereState)[]).some((key) => key !== "flicker" && key !== "flashlight" && JSON.stringify(now[key]) !== JSON.stringify(before[key]))) this.relight();
    },
  });
  /** Avatars drawn from the model's own part types (walk-avatars.ts). Session only: wearing one places nothing. */
  private readonly avatars = new WalkAvatars({
    definition: (id) => {
      const type = this.lastAuthored?.view.elements[id];
      return type?.kind === "part_type" ? type.definition : null;
    },
    types: () => (this.lastAuthored ? elementsOfKind(this.lastAuthored.view.elements, "part_type").map((type) => [type.id, type.definition] as const) : []),
    meshes: (definition) => (this.lastAuthored ? partTypeMeshes(definition, this.filesOf(definition, this.lastAuthored.view)) : []),
    skins: (definition) => (this.lastAuthored ? partTypeSkins(definition, this.filesOf(definition, this.lastAuthored.view)) : []),
    skinSteps: (definition) => (this.lastAuthored ? partTypeSkinSteps(definition, this.filesOf(definition, this.lastAuthored.view)) : null),
    material: (of) => this.material(of.group, undefined, of),
    textures: (of) => this.finishOf(of)?.textures,
    floorUnder: (at, reachM) => this.gameWalk.floorUnder(at, reachM),
    offered: () => this.options.walkPeople,
  });
  private stopHearingPeople?: () => void;
  private readonly behind = new WalkBehind(this.avatars);
  /** What is painted on the model's materials. None until the first painted material is drawn. */
  private paintings?: PaintTextures;
  /** The body the page asked for (`setGameWalkProfile`). */
  private walkProfile: WalkProfile | undefined;
  private paused = false;
  private contextLost = false;
  private readonly onContextLostHandler: (e: Event) => void;
  private readonly onContextRestoredHandler: () => void;
  private readonly onVisibilityChangeHandler: () => void;
  private projection: Projection = "perspective";
  /** Where the 3D view was looking when plan took over (a projection switch in plan frames about it). */
  private readonly last3dTarget = new THREE.Vector3();
  private controls: PointZoomControls;
  /** Walking (`setWalk`): whether the mode holds, the keys held for it and the speed they have eased to. */
  private walkOn = false;
  private readonly walk = new WalkMotion();
  /** A key held when the window loses focus never comes up: nothing keeps walking. */
  private readonly stopWalkOnBlur = releaseWalkOnBlur(this.walk, window);
  private readonly walkListeners = new Set<(walking: boolean) => void>();
  private readonly walkSpeedListeners = new Set<(scale: number) => void>();
  private readonly walkStep = new THREE.Vector3();
  private readonly walkForward = new THREE.Vector3();
  private readonly walkRight = new THREE.Vector3();
  /** Exclusive owner of 3D camera navigation (walk mode, floor-walk, flyover, or host mode). */
  private activeCameraMode: CameraModeClaim | null = null;
  private readonly cameraModeListeners = new Set<(mode: string | null) => void>();
  private releaseWalkMode: (() => void) | null = null;
  /** A completed click or a wheel zoom chose the orbit point (the controls' target); false: it follows the middle of the model. */
  private orbitPointPinned = false;
  private zoomFloor = 1;
  /** The last linked-model hit along the wheel's pointer ray (Fragments casts rays asynchronously), and the ray of the last miss. */
  private linkedAnchor: THREE.Vector3 | null = null;
  private linkedMiss: THREE.Ray | null = null;
  private linkedCast: Promise<void> | null = null;
  private readonly anchorRaycaster = new THREE.Raycaster();
  private readonly fragments: FragmentsModels;
  private readonly elevations: ElevationRules;
  private readonly references = new Map<string, LoadedEntry>();
  /** Per linked model id, how the open view draws it (kept across reloads and versions). */
  private readonly referenceTones = new Map<string, ReferenceTone>();
  /** Linked models switched off in this tab only. */
  private readonly sessionHiddenReferences = new Set<string>();
  /** Linked elements the open model has converted, by the version they came from (`reference-replaced.ts`). */
  private replaced: ReplacedBySource = NO_REPLACED;
  /** Whether a converted element on a level the view leaves out has a body, by its record (those are not among the drawn solids). */
  private bodyOffLevel = new WeakMap<object, { readonly hosted: readonly object[]; readonly has: boolean }>();
  /** Hides for `replacedGlobalIds`, one after another, so a quick run of edits can't leave an older set applied. */
  private replacedQueue: Promise<void> = Promise.resolve();
  /** Frames left to look for meshes using materials Fragments just made (a tile streaming in), so toned models tone them too. */
  private referenceMaterialFrames = 0;
  private readonly nativeRoot = new THREE.Group();
  /** Placement / move preview: drawn over the model, never picked. */
  private readonly ghostRoot = new THREE.Group();
  private readonly positionPreviewRoot = new THREE.Group();
  private readonly nativePickRoots = [this.nativeRoot, this.positionPreviewRoot];
  /** Full travel bounds for the selected part, visible only in this viewer. */
  private readonly travelGhostRoot = new THREE.Group();
  private readonly savedOpRouteRoot = new THREE.Group();
  private travelGhostMaterial: THREE.MeshBasicMaterial | null = null;
  private travelGhostSelection: { readonly partId: ElementId; readonly typeId: ElementId } | null = null;
  private positionPreview: { part: PartInstance; pose: { values: Record<string, ParamValue>; positionId?: string }; restore: Array<() => void> } | null = null;
  private readonly redlineBeforeRoot = new THREE.Group();
  private readonly redlineAfterRoot = new THREE.Group();
  private readonly proposedGoesRoot = new THREE.Group();
  private readonly proposedComesRoot = new THREE.Group();
  private readonly redlineBefore: SeeThrough;
  /** "Colour by" view filters (installed status): colours laid over elements, never picked. */
  private tints: ElementTints | null = null;
  private readonly redlineAfter: SeeThrough;
  private readonly proposedGoes: SeeThrough;
  private readonly proposedComes: SeeThrough;
  /** Hover pre-highlight and group selection, over the model; never picked. */
  private readonly highlightRoot = new THREE.Group();
  private readonly xrayRoot = new THREE.Group();
  private xrayId: string | null = null;
  private groundShadowPlane: THREE.Mesh | null = null;
  /** While routing: the face the route would join (an open end, a tap location). Over the model; never picked. */
  private readonly joinRoot = new THREE.Group();
  private readonly groupRoot = new THREE.Group();
  /** A selected element drawn inside a batch, as its own body over the batch; never picked. */
  private readonly selectedRoot = new THREE.Group();
  /** The outline of the picked object in a linked model. */
  private readonly referencePickRoot = new THREE.Group();
  private selectedOverlayShown = false;
  /** Plan only: the plan symbols the printed drawing draws (a door's swing, a window's lines), over the cut; never picked. */
  private readonly planSymbolRoot = new THREE.Group();
  private readonly cadUnderlayRoot = new THREE.Group();
  /** Trade-agnostic 3D false-color scalar heatmap overlay (e.g. illuminance, coverage); never picked. */
  private readonly scalarHeatmapRoot = new THREE.Group();
  /** Plan text textures by colour and text, LRU-bounded and freed on dispose. */
  private readonly planTextTextures = new Map<string, { texture: THREE.CanvasTexture; aspect: number }>();
  private solidsById = new Map<string, Solid[]>();
  /** Plan footprints by grid cell, for the near-miss pick. A draw marks them stale; they catch up when idle, or at the next near miss. */
  private readonly planFootprints = new PlanFootprintGrid();
  private planFootprintsStale = true;
  private planFootprintsIdle: { readonly id: number; readonly idle: boolean } | null = null;
  private lastSolids: Solid[] = [];
  private highlightIds: ReadonlySet<string> | null = null;
  private groupIds: ReadonlySet<string> | null = null;
  private readonly focusSavedMaterials = new Map<THREE.Material, { readonly transparent: boolean; readonly opacity: number; readonly depthWrite: boolean }>();
  private readonly referenceRoot = new THREE.Group();
  private readonly markerRoot = new THREE.Group();
  private readonly palette: ViewerPalette;
  /** The origin marker's arrows, in the theme's axis colors. */
  private readonly origin: THREE.Group;
  /** Depth-aware 3D dashed axis lines (crisp in front of the building, softly dimmed behind it). */
  private readonly originAxes: THREE.Group;
  /** The project origin (base point), scene metres: the orbit point when none is chosen and nothing is loaded or drawn. */
  private readonly projectOrigin = new THREE.Vector3();
  private referencesBoxCache: Promise<THREE.Box3> | null = null;
  /** Degrees clockwise from plan north that points up in plan (the true north angle for a true-north plan). */
  private planUpDeg = 0;
  /** Per reference: its marker group and each marker's true position (plan view lowers them under the cut). */
  private readonly markers = new Map<string, { group: THREE.Group; items: { sprite: THREE.Sprite; spec: MarkerSpec }[] }>();
  private markerMaterials: { normal: THREE.SpriteMaterial; selected: THREE.SpriteMaterial } | null = null;
  private isolatedLevel: string | null = null;
  private authoredLevels: ReadonlySet<string> | null = null;
  private lastAuthored: { readonly accepted: ModelState; readonly view: ModelState } | null = null;
  private nativeEntries: NativeEntry[] = [];
  /** Where the batched ones stand. Null until someone drives in this drawing. */
  private batchGrid: SolidGrid | null = null;
  /** Where everything of the model stands that this view could draw, hidden or not. Null until someone looks inside something in this drawing. */
  private solidGrid: SolidGrid | null = null;
  private batchesShaded = false;
  /** What still lacks its lines. It stays without while the style shows none. */
  private bareDraws: Outlined[] = [];
  /** What still has to be made. */
  private readonly waiting = new WaitingDraws();
  private arrivalsShownMs = 0;
  private readonly coverFrom = new THREE.Vector3();
  private coverShownMs = 0;
  /** Native objects each id is drawn in, its own or a batch of many (joined walls or sloped beams per level), rebuilt with `nativeEntries` on every authored draw. */
  private readonly nativeEntriesByElement = new Map<ElementId, NativeEntry[]>();
  /** Instance matrices for one id, so private previews never walk unrelated slots. */
  private readonly piecesByElement = new Map<ElementId, NativePiece[]>();
  private readonly keptDraws = new KeptDraws<NativeEntry>();
  /** `drawnIn` is the authored draw that last used the material (`authoredDraw`). */
  private readonly materials = new Map<string, { group: RenderGroup; tint?: number; material: THREE.MeshStandardMaterial; drawnIn: number }>();
  private authoredDraw = 0;
  /** The last of them that was on screen. */
  private authoredShown = 0;
  private readonly hiddenGroups = new Set<RenderGroup>();
  /** Phase, phase filter and group settings of what is open (null: everything shows). */
  private displayContext: DisplayContext | null = null;
  /** The saved view a walk shows over the page's own (`wearView`), and what it says. */
  private worn: { readonly view: ViewElement; readonly context: DisplayContext; readonly levels: ReadonlySet<string> | null; readonly crop: CropBox3d | null; /** Null: it says nothing of light, so the page's stays. */ readonly light: AtmosphereState | null } | null = null;
  /** Where this walk began. */
  private walkBegan: ReturnType<GameWalkController["pose"]> = null;
  /** Where the walker stood when they first put a view on, to go back to if the floor goes with it. */
  private wornFrom: ReturnType<GameWalkController["pose"]> = null;
  private categoryView: CategoryView | null = null;
  /** The viewer left plan and the open view hasn't changed since. A plan taken to 3D like this (a walk, a render) shows everything there. */
  private leftPlan = false;
  /** Elements the open view's groups or phase filter hide (not drawn, not picked, not box-selected). */
  private hiddenElements: ReadonlySet<string> = new Set();
  /** Someone walks, or is about to: the model is drawn as they stand in it (`liveDisplayOf`), and it was when last drawn. */
  private drawsWalk = false;
  private drewWalk = false;
  /** Replaced on each model draw. Switching the camera keeps the same meshes and their hit owners. */
  private walkSurfaces: WalkSurface[] = [];
  private walkChangesShape = false;
  private walkFiles: readonly FilePart[] = [];
  private readonly toneMaterials = new Map<string, { group: RenderGroup; tint?: number; tone: "halftone" | "dashed"; material: THREE.MeshStandardMaterial }>();
  private dashedEdge: THREE.LineDashedMaterial | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private lastFrameMs = 0;
  private mode: ViewMode = "3d";
  private visualStyle: ViewerVisualStyle = "shaded_edges";
  /** What a walk is drawn in where nobody chose a style, null for the view's own. */
  private walkVisualStyle: ViewerVisualStyle | null = null;
  private styleBeforeWalk: ViewerVisualStyle | null = null;
  private sectionPlanes: THREE.Plane[] = [];
  private cutPlane: THREE.Plane | null = null;
  /** The open 3D view's crop box (kernel mm), its planes while cropping, and its outline (drawn unclipped, over the model). */
  private cropBox: CropBox3d | null = null;
  private cropBoxPlanes: THREE.Plane[] = [];
  private cropOn = true;
  private cropCaps: CropCaps | null = null;
  private assetCapsDirty = false;
  private cloud: TemperatureCloud | null = null;
  private field: VectorField | null = null;
  private scalarField: ScalarField | null = null;
  private readonly overlayScene = new THREE.Scene();
  private readonly cropOutline: CropBoxOutline;
  private readonly cameraListeners = new Set<() => void>();
  private readonly resizeListeners = new Set<() => void>();
  private readonly cameraSettledListeners = new Set<() => void>();
  private fovDirty = false;
  private readonly pointerClaims = new Set<symbol>();
  private selected: Pick | null = null;
  private frameCount = 0;
  private fpsWindow: number[] = [];
  private disposed = false;
  private resizeObserver: ResizeObserver;
  /** Canvas edges covered by panels drawn over it; a plan fit keeps clear of them. */
  private frameInsets: FrameInsets = NO_INSETS;
  /** The plan rectangle last framed, while nobody has panned or zoomed since: it is re-fitted when the canvas or its insets change. */
  private planFitted: { readonly box: THREE.Box3; readonly center: THREE.Vector3; readonly followInsets: boolean } | null = null;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: ViewerOptions,
  ) {
    this.walksAsGuest = options.guest ?? false;
    this.elevations = options.elevations ?? DEFAULT_ELEVATIONS;
    this.palette = new ViewerPalette(options.colors);
    const redraw = () => this.requestRedraw();
    this.redlineBefore = new SeeThrough(this.redlineBeforeRoot, this.palette.redlineBefore, this.palette.redlineBeforeFill, 20, redraw);
    this.redlineAfter = new SeeThrough(this.redlineAfterRoot, this.palette.redlineAfter, this.palette.redlineAfterFill, 21, redraw);
    this.proposedGoes = new SeeThrough(this.proposedGoesRoot, this.palette.redlineBefore, this.palette.redlineBeforeFill, 20, redraw);
    this.proposedComes = new SeeThrough(this.proposedComesRoot, this.palette.redlineAfter, this.palette.redlineAfterFill, 21, redraw);
    this.origin = buildArrows(this.palette.axes);
    this.originAxes = buildDepthAwareAxisLines(this.palette.axes);
    this.originAxes.visible = false;
    this.cropOutline = new CropBoxOutline(this.palette.css("selectionOutline"));
    this.overlayScene.add(this.cropOutline.object);
    // Standard hardware 24-bit depth buffer (logarithmicDepthBuffer writes gl_FragDepth, which disables hardware gl.polygonOffset and early-Z culling).
    // Capture Chrome's real webglcontextcreationerror message so a browser-level GPU lockout (GL_VENDOR = Disabled / BindToCurrentSequence)
    // is reported clearly without hammering Chrome's GPU process with repeated doomed retries.
    let creationErrorDetail = "";
    const makeRenderer = (attrs: THREE.WebGLRendererParameters): THREE.WebGLRenderer => {
      const canvas = document.createElement("canvas");
      const onCreationErr = (e: Event) => {
        const msg = (e as { statusMessage?: string }).statusMessage;
        if (typeof msg === "string" && msg.trim()) creationErrorDetail = msg.trim();
      };
      canvas.addEventListener("webglcontextcreationerror", onCreationErr);
      try {
        return new THREE.WebGLRenderer({ canvas, ...attrs });
      } finally {
        canvas.removeEventListener("webglcontextcreationerror", onCreationErr);
      }
    };
    const isBrowserGpuDisabled = (detail: string) =>
      /GL_VENDOR\s*=\s*Disabled|GL_RENDERER\s*=\s*Disabled|BindToCurrentSequence failed|hardware acceleration/i.test(detail);
    try {
      this.renderer = makeRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
    } catch (firstErr) {
      if (isBrowserGpuDisabled(creationErrorDetail)) {
        throw new Error(
          `Your browser has disabled GPU/WebGL for this session (${creationErrorDetail}). Fully quit and reopen Chrome (Cmd+Q), and make sure "Use graphics acceleration when available" is enabled in Chrome Settings -> System.`,
        );
      }
      try {
        this.renderer = makeRenderer({ antialias: false, alpha: false, powerPreference: "default" });
      } catch {
        if (isBrowserGpuDisabled(creationErrorDetail)) {
          throw new Error(
            `Your browser has disabled GPU/WebGL for this session (${creationErrorDetail}). Fully quit and reopen Chrome (Cmd+Q), and make sure "Use graphics acceleration when available" is enabled in Chrome Settings -> System.`,
          );
        }
        throw firstErr;
      }
    }
    // Antialiasing is fixed when WebGL creates its context. Multiple samples per pixel
    // cost too much on a CPU. Keep the first renderer if the browser cannot make another.
    let gpu = probeWebGLGpu(this.renderer);
    if (gpu.isSoftwareGpu && this.renderer.getContext().getContextAttributes?.()?.antialias) {
      const first = this.renderer;
      try {
        this.renderer = makeRenderer({ antialias: false, alpha: false, powerPreference: "high-performance" });
      } catch {
        this.renderer = first;
      }
      if (this.renderer !== first) {
        first.dispose();
        first.forceContextLoss();
        gpu = probeWebGLGpu(this.renderer);
      }
    }
    const canvasEl = this.renderer.domElement;
    this.onContextLostHandler = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
      this.syncAnimationLoop();
      this.syncDrawingState();
    };
    this.onContextRestoredHandler = () => {
      this.contextLost = false;
      if (!this.disposed) {
        this.syncDepthProfile();
        this.invalidateShadows();
        this.syncAnimationLoop();
      }
      this.syncDrawingState();
    };
    this.onVisibilityChangeHandler = () => {
      this.syncAnimationLoop();
    };
    canvasEl.addEventListener("webglcontextlost", this.onContextLostHandler);
    canvasEl.addEventListener("webglcontextrestored", this.onContextRestoredHandler);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityChangeHandler);
    }
    const softwareGpu = gpu.isSoftwareGpu;
    this.softwareGpu = softwareGpu;
    this.walkDetail = new WalkDetail((detail) => this.stepBuilt(detail), softwareGpu);
    this.coarseCorners = roundsCoarsely(gpu.renderer);
    this.deviceBudgets = updateDeviceGpuProfile(gpu);
    if (softwareGpu) {
      this.renderQuality = "draft";
    }
    this.renderer.setPixelRatio(softwareGpu ? 1 : Math.min(window.devicePixelRatio || 1, this.deviceBudgets.viewer3dMaxDpr));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = toneCurve(false);
    this.renderer.toneMappingExposure = softwareGpu ? 1.0 : 1.05;
    this.renderer.shadowMap.enabled = !softwareGpu;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Shadows only change when geometry, visibility, clipping, sun, or quality change — never on mouse hover/orbit.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = !softwareGpu;
    this.renderer.localClippingEnabled = false;
    // Counted per frame, across the model pass and the crop box outline pass.
    this.renderer.info.autoReset = false;
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.outline = "none";
    container.appendChild(this.renderer.domElement);

    reflectSkyLight();
    readRoomLight();
    this.roomLight = new RoomLight();
    // Off, but there from the start: adding it when a walk begins would build every shader again.
    this.scene.add(this.roomLight.grid);
    this.scene.background = this.palette.background;
    if (!softwareGpu) {
      const env = buildStudioEnvironment(this.renderer);
      if (env) {
        this.studioEnv = env;
        this.scene.environment = env;
        this.scene.environmentIntensity = 0.65;
      }
    }
    // Low ambient + a strong key light with soft shadows so walls, openings and floors read with real depth.
    const hemi = new THREE.HemisphereLight(0xf6f8fc, 0x7d8794, softwareGpu ? 0.95 : 0.85);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff6ea, softwareGpu ? 2.3 : 2.2);
    sun.position.set(60, 100, 35);
    sun.castShadow = !softwareGpu;
    const shadowSize = this.deviceBudgets.viewer3dShadowMapSize;
    sun.shadow.mapSize.set(shadowSize, shadowSize);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 300;
    const sc = 45;
    sun.shadow.camera.left = -sc;
    sun.shadow.camera.right = sc;
    sun.shadow.camera.top = sc;
    sun.shadow.camera.bottom = -sc;
    sun.shadow.bias = -0.0002;
    sun.shadow.normalBias = 0.04;
    this.sunLight = sun;
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xdfe8ff, 0.5);
    fill.position.set(-50, 30, -40);
    this.scene.add(fill);
    this.lightEmitterRoot.name = "light-emitter-root";
    this.lightingController = new SceneLightingController(
      this.renderer,
      this.scene,
      hemi,
      sun,
      fill,
      this.lightEmitterRoot,
      this.studioEnv,
      this.palette.background,
      (id, material) => this.glowOf(id, material),
      (id) => this.leavesOut(id),
    );
    // Drawn without the environment picture: the sky light makes up for it from the first frame.
    if (softwareGpu) this.lightingController.reapply({ is3d: true, shadowsEnabled: false, renderQuality: this.renderQuality });
    // Subtle matte architectural ground shadow catcher positioned below the lowest slab (FrontSide only, never visible from underneath).
    const groundShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(400, 400),
      new THREE.ShadowMaterial({ opacity: 0.14, side: THREE.FrontSide }),
    );
    groundShadow.rotation.x = -Math.PI / 2;
    groundShadow.position.y = -0.3;
    groundShadow.receiveShadow = true;
    groundShadow.visible = !softwareGpu;
    groundShadow.name = "architectural-ground-shadow";
    this.groundShadowPlane = groundShadow;
    this.scene.add(groundShadow);
    // The scene and the model's drawings stay where they are put, so a frame doesn't work out thousands of places again.
    this.scene.matrixAutoUpdate = this.nativeRoot.matrixAutoUpdate = false;
    this.visualAssetRoot.name = "visual-asset-root";
    this.scene.add(this.referenceRoot, this.nativeRoot, this.visualAssetRoot, this.siteContextRenderer.group, this.tufts.group, this.nearFiles.group, this.surfaceDecalRenderer.group, this.planarReflectionController.group, this.markerRoot, this.ghostRoot, this.positionPreviewRoot, this.walkPlay.root, this.avatars.group, this.marks.group, this.travelGhostRoot, this.savedOpRouteRoot, this.redlineBeforeRoot, this.redlineAfterRoot, this.proposedGoesRoot, this.proposedComesRoot, this.groupRoot, this.highlightRoot, this.xrayRoot, this.joinRoot, this.planSymbolRoot, this.cadUnderlayRoot, this.scalarHeatmapRoot, this.lightEmitterRoot, this.selectedRoot, this.referencePickRoot, this.originAxes, this.origin);

    const { width, height } = this.size();
    this.perspective = new THREE.PerspectiveCamera(45, width / height, CLOSEST_NEAR_M, DEFAULT_FAR_M);
    this.perspective.position.set(40, 30, 40);
    this.ortho = new THREE.OrthographicCamera(-50, 50, 50, -50, -1000, 1000);
    // A parallel view has no "behind the eye": the near plane sits far back so orbiting close never clips the model.
    this.orthoView = new THREE.OrthographicCamera(-50, 50, 50, -50, -5000, 5000);
    this.controls = this.makeControls(this.perspective);

    this.fragments = new FragmentsModels(options.workerUrl);
    this.fragments.settings.autoCoordinate = false;
    this.fragments.models.materials.list.onItemSet.add(({ value: material }) => {
      this.referenceMaterialFrames = REFERENCE_MATERIAL_WATCH_FRAMES;
      if (this.mode === "plan") setReferencePlanFaces(material, true);
      if (!("isLodMaterial" in material && material.isLodMaterial)) {
        material.polygonOffset = true;
        material.polygonOffsetUnits = 1;
        material.polygonOffsetFactor = 1;
      }
    });

    this.resizeObserver = new ResizeObserver(() => this.onContainerResize());
    this.resizeObserver.observe(container);
    this.syncAnimationLoop();
  }

  private size(): { width: number; height: number } {
    return { width: Math.max(1, this.container.clientWidth), height: Math.max(1, this.container.clientHeight) };
  }

  private makeControls(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera): PointZoomControls {
    const controls = makeCameraControls(camera, this.renderer.domElement);
    // Plan, 3D and projection changes make fresh controls; a walk holds across them.
    controls.walking = this.walkOn;
    controls.zoomFloor = this.zoomFloor;
    controls.zoomAnchor = this.zoomAnchorAt;
    controls.onPassThrough = () => this.emitPassThrough(true);
    controls.onZoomExtents = () => void this.frame().catch((err: unknown) => console.error("[ModelViewer3D] zoom extents failed", err));
    // The pace wheel while walking: each notch is a step in log terms (about 1.26, up or down).
    controls.onWalkSpeed = (direction) => this.setWalkSpeed(Math.pow(10, Math.log10(this.walk.speedScale) + direction * WALK_SPEED_WHEEL_LOG_STEP));
    // Fresh controls (plan / 3D / projection / plan-up) start with nothing to step back out of.
    this.emitPassThrough(false);
    controls.onZoomAnchor = () => {
      // The point zoomed into is the 3D orbit point from now on; the middle of the model no longer claims it.
      if (this.mode !== "plan") this.orbitPointPinned = true;
    };
    controls.addEventListener("update", () => {
      void this.fragments.update();
      this.syncCameraEnclosureLighting(false);
      for (const listener of this.cameraListeners) listener();
    });
    // "sleep": the first frame with no movement after moving (a zoom or orbit has eased out, or an instant move landed).
    controls.addEventListener("sleep", () => {
      this.pendingTeleport = null;
      this.syncCameraEnclosureLighting(true);
      if (this.cameraMode() === "camera-tools") return;
      for (const listener of this.cameraSettledListeners) listener();
    });
    controls.addEventListener("controlstart", () => {
      this.pendingTeleport = null;
    });
    return controls;
  }

  private camera(): ViewCamera {
    return this.mode === "plan" ? this.ortho : this.camera3d();
  }

  private camera3d(): ViewCamera {
    return this.projection === "orthographic" ? this.orthoView : this.perspective;
  }

  /** The canvas changed size: a plan nobody has moved since it was framed is framed again for the new size. */
  private onContainerResize() {
    const held = this.planFitHolds() ? this.planFitted : null;
    this.resize();
    if (held) void this.applyPlanFit(held.box, false, held.followInsets).catch((err: unknown) => console.error("[ModelViewer3D] re-framing the plan after a resize failed", err));
  }

  private resize() {
    const { width, height } = this.size();
    this.renderer.setSize(width, height, false);
    this.renderer.domElement.style.width = `${width}px`;
    this.renderer.domElement.style.height = `${height}px`;
    this.perspective.aspect = width / height;
    this.perspective.updateProjectionMatrix();
    const half = (this.ortho.top - this.ortho.bottom) / 2;
    this.ortho.left = -half * (width / height);
    this.ortho.right = half * (width / height);
    this.ortho.updateProjectionMatrix();
    const viewHalf = (this.orthoView.top - this.orthoView.bottom) / 2;
    this.orthoView.left = -viewHalf * (width / height);
    this.orthoView.right = viewHalf * (width / height);
    this.orthoView.updateProjectionMatrix();
    this.activeBackend?.resize(width, height, this.renderer.getPixelRatio());
    for (const listener of this.resizeListeners) listener();
    this.renderDirty = true;
    void this.fragments.update(true);
  }

  /**
   * Pause or resume the 3D WebGL render loop (e.g. while 2D plans, sheets, or schedules cover the canvas)
   * so background surfaces consume 0% GPU without sacrificing any 3D render quality when visible.
   */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.releaseCameraMode();
      this.walk.stop();
    }
    this.syncAnimationLoop();
    this.syncDrawingState();
  }

  private nextFrameDelta(): number {
    const now = performance.now();
    const dt = this.lastFrameMs > 0 ? Math.max(0, (now - this.lastFrameMs) / 1000) : 0;
    this.lastFrameMs = now;
    return dt;
  }

  private syncAnimationLoop(): void {
    const hidden = typeof document !== "undefined" && document.hidden;
    if (hidden) this.walk.releaseAll();
    if (this.disposed || this.paused || this.contextLost || hidden) {
      this.renderer.setAnimationLoop(null);
    } else {
      this.lastFrameMs = performance.now();
      this.pace.wake();
      this.renderer.setAnimationLoop(() => this.tick());
    }
  }

  /** Make lines that are still missing, nearest first, while there is time. Every one of them unless told otherwise. */
  private outlineDraws(more: () => boolean = () => true): void {
    if (!this.bareDraws.length || !this.palette.edge.visible) return;
    const left = outlineNearest(this.bareDraws, this.camera().getWorldPosition(new THREE.Vector3()), more);
    // Until all are in they show whenever the view is drawn next: a picture of its own for each would take far longer than the lines.
    if (!left.length) this.renderDirty = true;
    this.bareDraws = left;
  }

  /** Make what is still missing of the drawing, nearest first, while there is time. All of it unless told otherwise. */
  private makeDraws(more: () => boolean = () => true): void {
    if (!this.waiting?.size) return;
    const dirty = this.renderDirty, now = performance.now();
    this.waiting.come(this.camera().getWorldPosition(new THREE.Vector3()), more);
    const show = !this.waiting.size || now - this.arrivalsShownMs > SHOW_ARRIVALS_MS;
    if (show) this.arrivalsShownMs = now;
    // Everything made asks for a picture, and doesn't get one of its own.
    this.renderDirty = dirty || show;
  }

  /** Work out how covered the floors near are, while there is time. */
  private coverFloors(more: () => boolean): void {
    if (!this.roomLight?.cover(this.camera().getWorldPosition(this.coverFrom), more)) return;
    const now = performance.now();
    // Not a picture for each floor, and always one after the last.
    if (this.roomLight.covering && now - this.coverShownMs < SHOW_ARRIVALS_MS) return;
    this.coverShownMs = now;
    this.renderDirty = true;
  }

  /** For whoever needs the whole drawing now: a still, a video, a file. */
  private finishDrawing(): void {
    this.nearFiles?.clear();
    this.waiting?.retry();
    this.makeDraws();
    this.outlineDraws();
  }

  /** A walk's own light. Still captures and exports share this scene. */
  private walkLightInFrame(on: boolean, camera: THREE.Camera): void {
    this.walkLighting?.show(on, this.behind.eyesOf(camera));
    if (!this.lightingController) return;
    this.lightingController.showIndoors(on);
    if (this.roomLight) this.roomLight.grid.keep = this.lightingController.leftInRooms();
  }

  /** Only the interactive frame sees people. Still captures and exports share this scene. */
  private peopleInFrame(on: boolean, skipRestingHands = false): void {
    this.walkUse?.show(on, skipRestingHands);
    // The chase camera sees the walker's hands on their body.
    if (on && this.gameWalkOn && this.behind.shown() && this.walkUse) this.walkUse.hands.group.visible = false;
    if (this.gameWalkOn) this.avatars.group.visible = this.marks.group.visible = on;
    if (this.courseRun) this.courseRun.group.visible = on;
    if (this.gameRun) this.gameRun.group.visible = on;
    if (this.together) this.together.group.visible = on;
  }

  private backendFrame(camera: THREE.Camera, width: number, height: number, dirty: boolean, detail?: FrameDetail): RenderBackendFrame | null {
    const { renderer, scene, realisticStyle: style, renderQuality: quality, gameWalkOn: walking } = this;
    const ratio = renderer.getPixelRatio();
    const pixelRatio = walking ? walkPixelRatio(ratio, width, height) : ratio;
    return style && { renderer, scene, camera, width, height, pixelRatio, style, quality, dirty, walking, ...(detail && { detail }) };
  }

  /** Shaded and draft draw straight to the canvas. Its CSS size and pointer coordinates stay put. */
  private walkBuffer(width: number, height: number, resolution: number): void {
    const renderer = this.renderer;
    const native = (this.beforeWalkRatio ??= renderer.getPixelRatio());
    const ratio = bufferRatio(walkPixelRatio(native, width, height, this.softwareGpu && this.renderQuality === "draft") * resolution, width, height, true);
    if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
  }

  private restoreWalkBuffer(): void {
    if (this.beforeWalkRatio === undefined) return;
    if (this.renderer.getPixelRatio() !== this.beforeWalkRatio) this.renderer.setPixelRatio(this.beforeWalkRatio);
    this.beforeWalkRatio = undefined;
  }

  /** Start on the shaders of all that is in the scene, for where it will be drawn. */
  private buildPicture(camera: THREE.Camera, frame: RenderBackendFrame | null): void {
    if (frame && this.activeBackend?.prepare) this.activeBackend.prepare(frame);
    else buildShaders(this.renderer, this.scene, camera, null);
  }

  /** Whether the next picture is held back until its shaders are built. */
  private waitsForShaders(camera: THREE.Camera, width: number, height: number): boolean {
    if (!this.shadersAhead?.waiting) return false;
    const { renderer, activeBackend } = this;
    const real = this.mode === "3d" && this.visualStyle === "realistic";
    const frame = real && activeBackend ? this.backendFrame(camera, width, height, true, this.gameWalkOn && this.renderQuality === "standard" ? this.walkDetail.shown : undefined) : null;
    const build = () => {
      this.peopleInFrame(true);
      // Someone new joins the crowd's own meshes as it is updated.
      this.together?.group.updateMatrixWorld();
      this.buildPicture(camera, frame);
      this.peopleInFrame(false);
    };
    return this.shadersAhead.holds(() => shadersOf(renderer), real && !frame ? null : build, within(SHADERS_MS));
  }

  /**
   * Whether the shaders for `detail` are built, so the picture can go up to it
   * without a stop. The first time starts them. Ask in each frame until it is.
   */
  stepBuilt(detail: FrameDetail): boolean {
    if (this.visualStyle !== "realistic" || this.renderQuality === "draft") return true;
    const { renderer, activeBackend } = this, { width, height } = this.size();
    const frame = this.backendFrame(this.perspective, width, height, false, this.walkDetail.shown);
    if (!frame || !activeBackend?.prepareDetail) return true;
    return this.shadersAhead.has(detail, () => shadersOf(renderer), () => activeBackend.prepareDetail?.(frame, detail), within(SHADERS_MS));
  }

  /** What a walk needs beside the picture, a little in each frame: the walker's hands, also before anyone walks, and what they could bump into further off. Never before the building itself is on screen. */
  private walkAhead(more: () => boolean): void {
    if (this.mode !== "3d" || !this.authoredDraw || this.authoredShown !== this.authoredDraw) return;
    const unmade = !handShapeWithin(() => false);
    if (!handShapeWithin(more)) return;
    // They show from the next picture on.
    if (unmade) this.renderDirty = true;
    if (this.gameWalkOn) this.gameWalk.readAhead(more);
  }

  private tick() {
    if (this.disposed || this.paused || this.contextLost) return;
    // Cached assets can replace many fallback bodies between frames. Refresh
    // once before either render backend sees the newly visible assets.
    if (this.assetCapsDirty) this.syncCropCaps();
    // The animation loop resets its baseline on resume. While visible a slow frame
    // still counts towards deadlines, but must not turn into a giant movement step.
    const elapsed = this.nextFrameDelta();
    const delta = Math.min(0.25, elapsed);
    if (this.gameWalkOn) {
      if (this.company.step(this.gameWalk, this.together, delta)) this.renderDirty = true;
      if (this.gameWalk.step(delta)) this.renderDirty = true;
      if (this.walkEffects.reading) this.inModel(() => this.walkEffects.step());
      const moved = this.walkPlay.step(delta, this.gameWalk, this.perspective, elapsed);
      if (moved) this.renderDirty = true;
      this.wallPull?.step();
      if (this.walkUse?.step(delta)) this.renderDirty = true;
      if (this.walkInside?.step(this.perspective.position)) this.renderDirty = true;
      if (this.courseRun?.step(this.gameWalk.pose(), this.perspective, delta, true)) this.renderDirty = true;
      if (this.gameRun?.step(this.gameWalk.pose(), this.perspective, delta, true, elapsed)) this.renderDirty = true;
      if (this.together?.ordersHistory() && !this.walkPlay.play.orderingAvailable()) this.together.stopOrderedHistory();
      if (this.together?.step(this.gameWalk, this.perspective, delta, undefined, "defer")) this.renderDirty = true;
      this.mapStep?.(delta, this.lastAuthored?.view, this.gameWalk, this.together);
      if (this.walkLighting?.step(delta)) this.renderDirty = true;
      if (this.lightingController?.openEyes(delta)) this.renderDirty = true;
      if (this.lightingController) this.avatars.wardrobe.shadows.setEvenLight(this.lightingController.evenLight());
      if (this.openSky?.step(delta, this.perspective.position, (way, distance) => Boolean(this.gameWalk.firstHit(way, distance)))) {
        this.lightingController?.setOpenSky(this.openSky.share);
        this.renderDirty = true;
      }
      if (this.behind.step(delta, this.gameWalk, this.perspective, this.walkPlay.riding(), this.walkUse?.pending)) this.renderDirty = true;
      this.behind.place(this.perspective, this.renderDirty || this.redrawAsked ? this.gameWalk : undefined, this.renderer.clippingPlanes);
      if (this.avatars.step(delta, this.perspective)) this.renderDirty = true;
      // Peer poses and game interactions have advanced at eye height. Cull and pose each body only once, at the camera that renders it.
      if (this.together?.frame(this.perspective,
        this.planarReflectionController.activePlaneCount() > 0 || this.renderer.xr?.enabled === true)) this.renderDirty = true;
      this.followWithShadows(delta, moved);
      this.courseRun?.frame(this.perspective);
      this.gameRun?.frame(this.perspective);
      // Marks sit where they do on the screen, so they go by the camera the frame is drawn from.
      if (this.marks.step(this.perspective)) this.renderDirty = true;
    } else {
      this.stepWalk(delta);
      this.controls.update(delta);
    }
    const cam = this.camera();
    const camMoved =
      cam.position.distanceToSquared(this.lastRenderedCamPos) > 1e-8 ||
      Math.abs(cam.quaternion.dot(this.lastRenderedCamQuat)) < 0.9999995 ||
      cam.zoom !== this.lastRenderedZoom;
    // Someone standing still doesn't notice a longer frame, and sees the lines sooner.
    const more = within(camMoved ? frameShare(delta) : Math.max(STILL_FRAME_MS, delta * 333));
    this.makeDraws(more);
    this.outlineDraws(more);
    this.walkAhead(more);
    this.coverFloors(more);
    const realisticFrame = this.hasRealisticFrame();
    // A realistic view gets better with every frame, and a new link is toned over several frames. What moves in a walk said so above.
    const changing = this.renderDirty || this.redrawAsked || camMoved || realisticFrame || this.referenceMaterialFrames > 0;
    this.redrawAsked = false;
    if (!this.pace.draws(changing)) {
      if (this.gameWalkOn) this.behind.restore(this.perspective);
      this.syncDrawingState();
      return this.walkDetail?.rest();
    }
    if (camMoved) {
      this.lastRenderedCamPos.copy(cam.position);
      this.lastRenderedCamQuat.copy(cam.quaternion);
      this.lastRenderedZoom = cam.zoom;
    }
    const drawn = this.renderInteractive(cam, camMoved, realisticFrame);
    if (this.gameWalkOn) {
      try {
        if (drawn) for (const draw of this.walkFrames) draw();
      } finally {
        this.behind.restore(this.perspective);
      }
    }
    if (!drawn) {
      this.syncDrawingState();
      return;
    }
    this.pace.drew();
    this.authoredShown = this.authoredDraw;
    this.syncDrawingState();
    this.fpsWindow.push(delta);
    if (this.fpsWindow.length > 60) this.fpsWindow.shift();
    if (++this.frameCount % 30 === 0 && this.options.onStats) this.options.onStats(this.stats());
  }

  private hasRealisticFrame(): boolean {
    return this.mode === "3d" && this.visualStyle === "realistic" && Boolean(this.activeBackend && this.realisticStyle);
  }

  /** Draw the current pose without taking another step. False while the shaders are loading. */
  private renderInteractive(cam: ViewCamera, camMoved: boolean, realisticFrame: boolean): boolean {
    this.renderer.info.reset();
    const { width, height: hPx } = this.size();
    // A drawing aid, not something in the room.
    const originShown = this.origin.visible;
    if (this.gameWalkOn) this.origin.visible = false;
    if (this.origin.visible) this.origin.scale.setScalar(ARROW_PX * metresPerPixel(cam, this.origin.position, hPx));
    const show3dAxes = this.origin.visible && this.mode === "3d";
    this.originAxes.visible = show3dAxes;
    if (show3dAxes) {
      this.originAxes.position.copy(this.origin.position);
      updateDepthAwareAxisLines(this.originAxes, cam, this.origin.position, hPx);
    }
    this.toneNewReferenceMaterials();
    const frameDirty = this.renderDirty || camMoved;
    this.renderDirty = false;
    // Before any pass draws the scene (reflections included): CSM re-suppresses the sun if a re-apply this frame lit it.
    this.aimLights(cam, realisticFrame);
    // In every pass of the frame or in none: three.js sets up each material again whenever the number of lights changes.
    this.walkLightInFrame(this.gameWalkOn, cam);
    if (this.waitsForShaders(cam, width, hPx)) {
      // The last picture stays on the screen, and whoever walks goes on walking.
      this.walkLightInFrame(false, cam);
      this.origin.visible = originShown;
      this.renderDirty = true;
      this.walkDetail?.rest();
      return false;
    }
    const adapt = this.gameWalkOn && this.renderQuality !== "high" && !this.renderer.xr?.enabled;
    // Take the photo at full resolution, keeping the same hands in view.
    const detail = adapt && !this.captures ? this.walkDetail?.frame(true, performance.now()) : undefined;
    if (detail && (!realisticFrame || this.renderQuality === "draft")) this.walkBuffer(width, hPx, detail.resolution);
    else this.restoreWalkBuffer();
    // Still water mirrors who stands by it.
    if (this.together) this.together.group.visible = true;
    if (this.mode === "3d" && cam instanceof THREE.PerspectiveCamera && this.planarReflectionController.activePlaneCount() > 0) {
      this.planarReflectionController.render(this.renderer, this.scene, cam);
    }
    this.walkUse?.warm(this.renderer, realisticFrame);
    this.peopleInFrame(true, adapt && ((this.softwareGpu && this.renderQuality === "draft") || this.walkDetail?.stalled));
    const cloud = this.mode === "3d" && !this.gameWalkOn ? this.cloud : null;
    if (cloud) {
      drawTemperatureContext(this.materials.values(), this.toneMaterials.values(), this.referenceRoot,
        this.palette.edge, () => cloud.openings.draw({
          scene: this.scene, edge: this.palette.edge,
          solids: id => {
            if (this.lastAuthored?.view.elements[id]?.kind !== "opening" || this.leavesOut(id)) return;
            const solids = this.solidsById.get(id);
            return solids?.some(s => this.hiddenGroups.has(s.group)) ? undefined : solids;
          },
          material: s => this.material(s.group, s.tint, s),
          hide: id => {
            // Hidden only while this picture is drawn: that alone must not ask for the next one.
            const asked = this.redrawAsked;
            const restore = this.hidePartForPreview(asElementId(id));
            this.redrawAsked = asked;
            return restore;
          },
        }, () => this.renderScene(cam, null)));
    } else this.renderScene(cam, realisticFrame && this.activeBackend
      ? this.backendFrame(cam, width, hPx, frameDirty, detail)
      : null);
    this.peopleInFrame(false);
    this.origin.visible = originShown;
    this.walkLightInFrame(false, cam);
    // Draw the analysis through the building, with its own depth for overlapping samples.
    if ((cloud || this.field || this.scalarField) && this.mode !== "plan" && !this.gameWalkOn) {
      this.renderer.autoClear = false;
      this.renderer.clearDepth();
      if (cloud) this.renderer.render(cloud.scene, cam);
      if (this.field) this.renderer.render(this.field.scene, cam);
      if (this.scalarField) this.renderer.render(this.scalarField.scene, cam);
      this.renderer.autoClear = true;
    }
    if (this.cropToolShown) {
      // The outline sits exactly on the clipping planes; draw it in its own pass with clipping off.
      const planes = this.renderer.clippingPlanes;
      this.renderer.clippingPlanes = [];
      this.renderer.autoClear = false;
      this.renderer.render(this.overlayScene, cam);
      this.renderer.autoClear = true;
      this.renderer.clippingPlanes = planes;
    }
    return true;
  }

  /** Draws the scene once: with the render backend when `realistic` is given and it can, otherwise plainly. */
  private renderScene(camera: ViewCamera, realistic: Omit<RenderBackendFrame, "renderer" | "scene" | "camera" | "pixelRatio"> & { readonly pixelRatio?: number } | null): void {
    const { renderer, scene } = this;
    const draw = () => {
      if (realistic && this.activeBackend?.render({ renderer, scene, camera, pixelRatio: renderer.getPixelRatio(), ...realistic })) return;
      renderer.render(scene, camera);
    };
    // In first person the walker's own hands are drawn right behind the camera's own near limit.
    if (!this.gameWalkOn) return drawWithNearLimit(scene, camera, draw);
    // A shadow update, XR or a backend may draw from additional cameras.
    // The built-in Draft backends draw directly and report that they handled the frame.
    const shadow = renderer.shadowMap;
    const direct = realistic?.quality === "draft" && (this.activeBackendId === "viewer.realistic" || this.activeBackendId === "viewer.studio");
    if ((realistic && !direct) || !this.siteContextRenderer || renderer.xr?.enabled || (shadow?.enabled && (shadow.autoUpdate || shadow.needsUpdate))) return draw();
    if (this.softwareGpu && this.renderQuality === "draft" && !this.captures && this.lastAuthored && camera instanceof THREE.PerspectiveCamera &&
        (this.visualStyle === "shaded" || this.visualStyle === "shaded_edges" || this.visualStyle === "realistic") && !this.cropBoxPlanes?.length && this.nativeEntries.length > 100) {
      const distance = this.walkDistance ??= new WalkDistance();
      const { view } = this.lastAuthored;
      return this.siteContextRenderer.drawInView(camera, () => distance.draw(scene, camera, view, this.nativeEntries, renderer.domElement.height, draw));
    }
    if (realistic) return draw();
    this.siteContextRenderer.drawInView(camera, draw);
  }

  /** For what draws into `scene` itself: it changed, so draw it. */
  requestRedraw(): void { this.redrawAsked = true; }

  stats(): ViewerStats {
    const avg = this.fpsWindow.reduce((a, b) => a + b, 0) / Math.max(1, this.fpsWindow.length);
    const info = this.renderer.info;
    return {
      fps: avg > 0 ? Math.round(1 / avg) : 0,
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
    };
  }

  // ---------------------------------------------------------------- references

  async addReference(spec: ReferenceSpec): Promise<LoadedReference> {
    // Wait for any previous viewer's FragmentsModels worker to finish tearing down so branch switches
    // and reloads never overlap two ~400-600 MB worker heaps in the same Chromium renderer process.
    await pendingFragmentsDispose;
    if (this.disposed) throw new DOMException("Viewer disposed", "AbortError");
    const t0 = performance.now();
    const model = await this.fragments.load(spec.bytes, { modelId: spec.id, camera: this.camera() });
    // The importer recentres each file on its own base point; undo that so every
    // reference sits in its true IFC coordinates, then apply the link placement.
    const [cx = 0, cy = 0, cz = 0] = await model.getCoordinates();
    const toIfc = new THREE.Matrix4().makeTranslation(-cx, -cy, -cz);
    placeReference(model.object, spec.ifcPlacement, toIfc);
    this.referenceRoot.add(model.object);
    this.gameWalk?.invalidateColliders();
    this.styleReferences(model.object);
    // Lets Fragments skip clipped geometry when streaming and when picking.
    model.getClippingPlanesEvent = () => this.renderer.clippingPlanes;
    // Its pieces arrive from a worker long after the camera has stopped.
    for (const event of [model.tiles.onItemSet, model.tiles.onItemUpdated, model.tiles.onItemDeleted, model.onViewUpdated]) event.add(() => this.requestRedraw());
    // Rooms and annotation are bookkeeping, not geometry anyone wants to look at.
    const hidden = await model.getItemsOfCategories([/^IFCSPACE$/, /^IFCANNOTATION$/, /^IFCOPENINGELEMENT$/]);
    const hiddenIds = Object.values(hidden).flat();
    const levels = await storeyItems(model);
    const info = { id: spec.id, label: spec.label, discipline: spec.discipline, loadMs: 0, levels } satisfies LoadedReference;
    const entry: LoadedEntry = { model, info, hiddenIds, toneHiddenIds: [], categoryIds: new Map(), dirtyTone: false, toIfc, ...(spec.versionIds ? { versionIds: [...spec.versionIds] } : {}) };
    // A replacement arrives after the view has already isolated its storey or plan.
    if (this.shownLevel() !== null || this.mode === "plan") await this.applyReferenceVisibility(entry);
    else if (hiddenIds.length > 0) await model.setVisible(hiddenIds, false);
    await this.fragments.update(true);
    this.gameWalk?.invalidateColliders();
    info.loadMs = Math.round(performance.now() - t0);
    this.references.set(spec.id, entry);
    this.tellReference(entry);
    // A new link can make a GlobalId ambiguous in the others, so every link is matched again.
    await this.queueReplaced();
    this.referencesBoxCache = null;
    if (this.referenceTones.has(spec.id) || this.sessionHiddenReferences.has(spec.id)) {
      // The file is loaded without waiting for it to be read once more.
      const { later } = await this.beginReferenceTone(spec.id, entry);
      later.catch((err: unknown) => this.toneFailed(spec.id, err));
    }
    void this.refreshOrbitFallback();
    this.invalidateShadows();
    return info;
  }

  /** Take a reference out of the view and free its memory (unlink, or before loading a different version). */
  async removeReference(id: string): Promise<void> {
    const ref = this.references.get(id);
    if (!ref) return;
    if (this.selected?.source === "reference" && this.selected.referenceId === id) {
      this.clearReferencePick();
      this.selected = null;
    }
    this.references.delete(id);
    for (const listener of this.referenceListeners ?? []) listener(id, null, []);
    void this.queueReplaced();
    this.setMarkers(id, []);
    this.referenceRoot.remove(ref.model.object);
    this.gameWalk?.invalidateColliders();
    this.referencesBoxCache = null;
    await this.fragments.disposeModel(id);
    await this.fragments.update(true);
    this.invalidateShadows();
    await this.refreshOrbitFallback();
  }

  hasReference(id: string): boolean {
    return this.references.has(id);
  }

  /**
   * Move a loaded reference to a new link placement without loading its file
   * again (the person moved it with Adjust position). Its tone, hidden state,
   * level isolation and selection stay; boxes, picking, clipping and streaming
   * read the new placement from here on. False when it isn't loaded.
   */
  async setReferencePlacement(id: string, ifcPlacement: Mat4Rows | undefined): Promise<boolean> {
    const entry = this.references.get(id);
    if (!entry) return false;
    placeReference(entry.model.object, ifcPlacement, entry.toIfc);
    this.syncReferencePick(entry);
    this.referencesBoxCache = null;
    this.gameWalk?.invalidateColliders();
    await this.fragments.update(true);
    this.invalidateShadows();
    await this.refreshOrbitFallback();
    return true;
  }

  setReferenceVisible(id: string, visible: boolean) {
    if (visible) this.sessionHiddenReferences.delete(id);
    else this.sessionHiddenReferences.add(id);
    this.showReference(id);
    if (visible) {
      const entry = this.references.get(id);
      if (entry?.dirtyTone && this.referenceToneOf(id).visible) {
        this.applyReferenceTone(id, entry).catch((err: unknown) => this.toneFailed(id, err));
      }
    }
  }

  private referenceShown(id: string): boolean {
    return !this.sessionHiddenReferences.has(id) && (this.referenceTones.get(id) ?? NORMAL_REFERENCE_TONE).visible;
  }

  private showReference(id: string) {
    const visible = this.referenceShown(id);
    const ref = this.references.get(id);
    if (ref && this.setWalkColliderVisible(ref.model.object, visible)) {
      this.invalidateShadows();
      this.referencesBoxCache = null;
      void this.refreshOrbitFallback();
    }
    if (ref) this.syncReferencePick(ref);
    const marks = this.markers.get(id);
    if (marks) marks.group.visible = visible;
  }

  /**
   * How a linked model draws in the open view: halftone grey, see-through,
   * an underlay, hidden, or with some IFC categories off or toned
   * (`reference-tone.ts`). Set before or after it loads; a new version keeps it.
   */
  async setReferenceTone(id: string, tone: ReferenceTone): Promise<void> {
    const entry = this.references.get(id);
    if (sameReferenceTone(this.referenceTones.get(id) ?? NORMAL_REFERENCE_TONE, tone) && !(entry?.dirtyTone && tone.visible)) return;
    this.referenceTones.set(id, tone);
    if (entry) await this.applyReferenceTone(id, entry);
  }

  referenceToneOf(id: string): ReferenceTone {
    return this.referenceTones.get(id) ?? NORMAL_REFERENCE_TONE;
  }

  private async categoryItems(entry: LoadedEntry, category: string): Promise<number[]> {
    const cached = entry.categoryIds.get(category);
    if (cached) return cached;
    const found = await entry.model.getItemsOfCategories([new RegExp(`^${category}$`)]);
    const ids = Object.values(found).flat();
    entry.categoryIds.set(category, ids);
    return ids;
  }

  private referenceListeners?: Set<ReferenceListener>;

  /** Tells of every loaded link now and as they change: its file, and the items hidden for our own converted copies. Null once it is taken out. */
  onReferencesChanged(listener: ReferenceListener): () => void {
    (this.referenceListeners ??= new Set()).add(listener);
    for (const { info, model, replacedIds = [] } of this.references.values()) listener(info.id, model, replacedIds);
    return () => void this.referenceListeners?.delete(listener);
  }

  private tellReference({ info, model, replacedIds = [] }: LoadedEntry): void {
    for (const listener of this.referenceListeners ?? []) listener(info.id, model, replacedIds);
  }

  /** Hears of a linked model's display that couldn't be applied when nobody was waiting for it. */
  onReferenceToneFailed: ((id: string, err: unknown) => void) | null = null;

  private toneFailed(id: string, err: unknown): void {
    console.error("[viewer] applying a linked model's display failed", { id, err });
    this.onReferenceToneFailed?.(id, err);
  }

  private async applyReferenceTone(id: string, entry: LoadedEntry): Promise<void> {
    await (await this.beginReferenceTone(id, entry)).later;
  }

  /**
   * Applies all of a tone that is quick to find. `later` is the rest: what the
   * view leaves out for whose work it is, which takes reading the file the
   * first time. That is asked once more after a failure and then waits for the
   * next change, with the rest of the tone kept.
   */
  private async beginReferenceTone(id: string, entry: LoadedEntry): Promise<{ readonly later: Promise<void> }> {
    const done = { later: Promise.resolve() };
    const tone = this.referenceToneOf(id);
    this.showReference(id);
    if (!tone.visible) {
      entry.dirtyTone = true;
      return done;
    }
    entry.dirtyTone = false;
    const hidden: number[] = [];
    for (const o of tone.overrides) if (!o.visible) hidden.push(...(await this.categoryItems(entry, o.category)));
    // Elements the view hides one by one, by GlobalId; the rest of their category stays.
    if (tone.hiddenGlobalIds.length > 0) {
      for (const localId of await entry.model.getLocalIdsByGuids([...tone.hiddenGlobalIds])) if (typeof localId === "number") hidden.push(localId);
    }
    const { leavesOut } = tone;
    if (!leavesOut) {
      await this.hideByTone(id, entry, tone, hidden);
      return done;
    }
    const known = () => (entry.leftOut?.by === leavesOut ? entry.leftOut.ids : null);
    const reading = known() ? null : this.readLeftOut(entry, leavesOut);
    // Objects of a file read before go at once, so none shows for a moment.
    if (reading) await Promise.race([reading.catch(() => {}), new Promise((tick) => setTimeout(tick))]);
    const soon = known();
    await this.hideByTone(id, entry, tone, soon ? [...hidden, ...soon] : hidden);
    if (soon || !reading) return done;
    const later = reading.then(
      (ids) => this.hideByTone(id, entry, tone, [...hidden, ...ids]),
      (err: unknown) => {
        if (this.disposed || this.references.get(id) !== entry || this.referenceToneOf(id) !== tone) return;
        entry.dirtyTone = true;
        throw err;
      },
    );
    return { later };
  }

  private async readLeftOut(entry: LoadedEntry, by: ReferenceLeavesOut): Promise<readonly number[]> {
    const ids = await by(entry.model).catch(() => by(entry.model));
    entry.leftOut = { by, ids };
    return ids;
  }

  /** Paints a tone and hides these items for it, unless the person has asked for another, or replaced the link, since. */
  private async hideByTone(id: string, entry: LoadedEntry, tone: ReferenceTone, hidden: number[]): Promise<void> {
    if (this.disposed || this.references.get(id) !== entry || this.referenceToneOf(id) !== tone) return;
    const hiddenChanged = hidden.length !== entry.toneHiddenIds.length || hidden.some((v, i) => v !== entry.toneHiddenIds[i]);
    entry.toneHiddenIds = hidden;
    await this.paintReference(id, entry);
    if (hiddenChanged) await this.applyReferenceVisibility(entry);
    await this.fragments.update(true);
    if (hiddenChanged) this.gameWalk?.invalidateColliders();
  }

  /** The whole-model tone on its own materials, category exceptions as opaque overlays, then the selection on top. */
  private async paintReference(id: string, entry: LoadedEntry): Promise<void> {
    const { model } = entry;
    const tone = this.referenceToneOf(id);
    for (const m of baseMaterials(model.object)) toneMaterial(m, tone.base);
    await model.resetHighlight();
    for (const o of tone.overrides) {
      if (!o.visible || !o.overlay) continue;
      const ids = await this.categoryItems(entry, o.category);
      if (ids.length === 0) continue;
      const overlay = overlayMaterial(o.overlay);
      if (overlay) await model.highlight(ids, overlay);
      else await model.setOpacity(ids, 1);
    }
    const pick = this.selected;
    if (pick?.source === "reference" && pick.referenceId === id) {
      await this.outlineReferencePick(entry, pick.localId);
    }
  }

  /** Outlines a picked object of a linked model. At full strength it shows in a faded model; its colors stay its own. */
  private async outlineReferencePick(entry: LoadedEntry, localId: number): Promise<void> {
    const { model } = entry;
    await model.setOpacity([localId], 1);
    const meshes = (await model.getItemsGeometry([localId])).flat();
    const pick = this.selected;
    if (this.disposed || pick?.source !== "reference" || pick.localId !== localId || this.references.get(pick.referenceId) !== entry) return;
    this.clearReferencePick();
    for (const { positions, indices, transform } of meshes) {
      if (!positions || !indices) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
      geometry.setIndex(Array.from(indices));
      const outline = outlineOf(geometry, this.palette.selected);
      outline.applyMatrix4(transform);
      this.referencePickRoot.add(outline);
    }
    await this.refreshReferencePick(entry);
  }

  /** Keep the overlay in the link's local coordinates as its placement and visibility change. */
  private syncReferencePick(entry: LoadedEntry): void {
    const pick = this.selected;
    if (pick?.source !== "reference" || this.references.get(pick.referenceId) !== entry) return;
    const root = this.referencePickRoot;
    entry.model.object.updateWorldMatrix(true, false);
    root.matrixAutoUpdate = false;
    root.matrix.copy(entry.model.object.matrixWorld);
    root.matrixWorldNeedsUpdate = true;
    root.visible = entry.model.object.visible && this.pickedItemVisible;
    this.renderDirty = true;
  }

  private pickedItemVisible = false;
  private async refreshReferencePick(entry: LoadedEntry): Promise<void> {
    const pick = this.selected;
    if (pick?.source !== "reference" || this.references.get(pick.referenceId) !== entry) return;
    const [visible] = await entry.model.getVisible([pick.localId]);
    if (this.disposed || this.selected !== pick || this.references.get(pick.referenceId) !== entry) return;
    this.pickedItemVisible = visible === true;
    this.syncReferencePick(entry);
  }

  private clearReferencePick(): void {
    this.pickedItemVisible = false;
    this.referencePickRoot.visible = false;
    for (const child of [...this.referencePickRoot.children]) {
      this.referencePickRoot.remove(child);
      disposeObject(child);
    }
  }

  /** Tiles stream in with materials Fragments makes as it goes; toned models tone them too. */
  private toneNewReferenceMaterials() {
    if (this.referenceMaterialFrames === 0) return;
    this.referenceMaterialFrames -= 1;
    for (const [id, { model }] of this.references) {
      const base = this.referenceToneOf(id).base;
      if (base) for (const m of baseMaterials(model.object)) toneMaterial(m, base);
    }
  }

  // ---------------------------------------------------------------- markers

  private markerMaterial(): { normal: THREE.SpriteMaterial; selected: THREE.SpriteMaterial } {
    if (!this.markerMaterials) {
      // sizeAttenuation off: the symbol keeps its screen size whether the view shows a room or the whole site.
      const outline = this.palette.css("edges");
      const make = (fill: string) => new THREE.SpriteMaterial({ map: markerTexture(fill, outline), sizeAttenuation: false, depthTest: true, transparent: true });
      // The fixture symbol fill is a drawing convention; selection and outline follow the theme.
      this.markerMaterials = { normal: make("#f5c542"), selected: make(this.palette.css("selection")) };
    }
    return this.markerMaterials;
  }

  /** Replace a reference's markers (an empty list removes them). They follow the reference's visibility. */
  setMarkers(referenceId: string, specs: readonly MarkerSpec[]) {
    const previous = this.markers.get(referenceId);
    if (previous) this.markerRoot.remove(previous.group);
    this.markers.delete(referenceId);
    if (specs.length === 0) return;
    const group = new THREE.Group();
    group.visible = this.references.get(referenceId)?.model.object.visible ?? true;
    const { normal, selected } = this.markerMaterial();
    const pick = this.selected;
    const items = specs.map((spec) => {
      const sprite = new THREE.Sprite(pick?.source === "marker" && pick.referenceId === referenceId && pick.markerId === spec.id ? selected : normal);
      sprite.scale.set(MARKER_SCREEN_SIZE, MARKER_SCREEN_SIZE, 1);
      sprite.userData.markerId = spec.id;
      sprite.userData.referenceId = referenceId;
      group.add(sprite);
      return { sprite, spec };
    });
    this.markers.set(referenceId, { group, items });
    this.markerRoot.add(group);
    this.placeMarkers();
  }

  /** True positions in 3D; in plan, just under the cut so a switch at 48" isn't cut away with the walls above it. */
  private placeMarkers() {
    const cut = this.cutPlane ? this.cutPlane.constant - 0.05 : null;
    for (const { items } of this.markers.values()) {
      for (const { sprite, spec } of items) {
        const [x, y, z] = spec.position;
        sprite.position.set(x, cut === null ? y : Math.min(y, cut), z);
        const level = this.shownLevel();
        sprite.visible = level === null || spec.level === null || normalizeLevelName(spec.level) === normalizeLevelName(level);
      }
    }
  }

  /** Show only the given storey names on every reference (null shows all). */
  async isolateLevel(levelName: string | null) {
    this.isolatedLevel = levelName;
    await this.showLevel();
  }

  private shownLevel(): string | null {
    return this.worn ? this.worn.view.props?.level ?? null : this.isolatedLevel;
  }

  private async showLevel(): Promise<void> {
    this.placeMarkers();
    for (const entry of this.references.values()) await this.applyReferenceVisibility(entry, false);
    if (this.mode === "plan") await this.setPlanCategoriesVisible(false);
    await this.fragments.update(true);
    this.gameWalk?.invalidateColliders();
  }

  /** The isolated level, bookkeeping categories, the view's hidden linked categories and (in plan) roofs and slabs. */
  private async applyReferenceVisibility(entry: LoadedEntry, withPlanCategories = true): Promise<void> {
    const { model, info, hiddenIds } = entry;
    // A view on the model's "Level 1" shows the linked storey "LEVEL 1" (and the reverse).
    const level = this.shownLevel();
    const keep = level === null ? undefined : findLevelByName(info.levels, level);
    // A file without a storey of that name stays whole rather than vanishing.
    if (!keep) {
      await model.resetVisible();
    } else {
      await model.setVisible(undefined, false);
      await model.setVisible([...keep.localIds], true);
    }
    if (hiddenIds.length > 0) await model.setVisible(hiddenIds, false);
    // As they are by now: a later change may have asked for others while the lines above waited.
    if (entry.toneHiddenIds.length > 0) await model.setVisible(entry.toneHiddenIds, false);
    if (entry.replacedIds?.length) await model.setVisible(entry.replacedIds, false);
    if (withPlanCategories && this.mode === "plan") await this.planCategoriesOf(entry, false);
    else await this.refreshReferencePick(entry);
  }

  /**
   * Hide the linked elements the open model has its own converted element
   * for, in the link each came from, with their parts; show again the ones it
   * no longer has. Called with each model the viewer draws; nothing happens
   * while the set is the same.
   */
  setReplacedReferenceItems(bySource: ReplacedBySource): Promise<void> {
    if (sameReplaced(bySource, this.replaced ?? NO_REPLACED)) return this.replacedQueue ?? Promise.resolve();
    this.replaced = bySource;
    return this.queueReplaced();
  }

  /** Match every loaded link again, after the ones already asked for (a quick run of models ends on the last). */
  private queueReplaced(): Promise<void> {
    const queue = (this.replacedQueue ?? Promise.resolve())
      .then(() => this.applyReplaced())
      .catch((err: unknown) => console.error("[viewer] hiding converted linked elements failed", err));
    this.replacedQueue = queue;
    return queue;
  }

  private async applyReplaced(): Promise<void> {
    for (;;) {
      if (this.disposed) return;
      const wanted = this.replaced ?? NO_REPLACED;
      const entries = [...this.references.values()];
      if (wanted.size === 0 && entries.every((e) => !e.replacedIds?.length)) return;
      const items = await replacedItems(wanted, entries.map((entry) => ({
        key: entry,
        referenceId: entry.info.id,
        ...(entry.versionIds ? { versionIds: entry.versionIds } : {}),
        lookup: async (globalIds: string[]) => {
          const found = await entry.model.getLocalIdsByGuids(globalIds);
          const out = new Map<string, number>();
          found.forEach((id, i) => {
            const g = globalIds[i];
            if (typeof id === "number" && g !== undefined) out.set(g, id);
          });
          return out;
        },
      })));
      // The model or the links moved on while Fragments looked: match again.
      if (wanted !== (this.replaced ?? NO_REPLACED) || entries.some((e) => this.references.get(e.info.id) !== e) || entries.length !== this.references.size) continue;
      let changed = false;
      for (const entry of entries) {
        const ids = (items.get(entry) ?? []).sort((x, y) => x - y);
        const before = entry.replacedIds ?? [];
        if (ids.length === before.length && ids.every((id, i) => id === before[i])) continue;
        entry.replacedIds = ids;
        this.tellReference(entry);
        changed = true;
        await this.applyReferenceVisibility(entry);
      }
      if (!changed || this.disposed) return;
      this.referencesBoxCache = null;
      await this.fragments.update(true);
      this.gameWalk?.invalidateColliders();
      this.invalidateShadows();
      return;
    }
  }

  /** Whether a converted element draws a body, whatever the view filters (levels, groups, phases). */
  private convertedHasBody(el: BimElement, view: ModelState, levels: ReadonlySet<string> | null, hostedIn: () => ReadonlyMap<string, readonly object[]>): boolean {
    if (this.solidsById?.has(el.id)) return true;
    // Every element's solids are in `solidsById` unless the view keeps to some levels.
    if (levels === null) return false;
    // Off the shown levels the answer is kept per record, and read again when the doors and windows in it change
    // (a window can fill a wall). Other things a body reads from the model (its type, its neighbours' joins)
    // trim it rather than take it away, so they don't renew the answer.
    const cache = this.bodyOffLevel ?? (this.bodyOffLevel = new WeakMap());
    const hosted = hostedIn().get(el.id) ?? NO_HOSTED;
    const kept = cache.get(el);
    if (kept && kept.hosted.length === hosted.length && kept.hosted.every((o, i) => o === hosted[i])) return kept.has;
    const has = elementSolids(el, this.elevations, view).length > 0;
    cache.set(el, { hosted, has });
    return has;
  }

  /** Everything the linked IFC knows about one element: instance and type property sets, quantities, systems, ports. */
  async referenceProperties(referenceId: string, localId: number): Promise<ReferenceItemProperties> {
    const ref = this.references.get(referenceId);
    if (!ref) throw new Error(`Linked model ${referenceId} is not loaded`);
    return readReferenceItem((ids, config) => ref.model.getItemsData(ids, config), localId);
  }

  /** The program that wrote a linked file, as the file names it; null when it doesn't say or the link isn't loaded. */
  referenceAuthoringTool(referenceId: string): Promise<string | null> {
    const ref = this.references.get(referenceId);
    if (!ref) return Promise.resolve(null);
    ref.authoringTool ??= readAuthoringTool(ref.model).catch((err: unknown) => {
      console.warn("[Viewer] reading the linked file's authoring program failed", { referenceId, err });
      return null;
    });
    return ref.authoringTool;
  }

  // ---------------------------------------------------------------- authored

  /**
   * Work out the shapes of a model that is about to be drawn, in short turns, so
   * the page answers meanwhile and `setAuthored` has little left to do. Say which
   * levels it will show first (`setAuthoredLevels`).
   */
  async shapesAhead(model: ModelState, cancelled?: () => boolean): Promise<void> {
    const work = solidsAhead(model, this.elevations, this.shownLevels() ?? undefined);
    // A page in the background gets few turns, and has nobody to answer.
    while (!this.disposed && !cancelled?.() && !work(document.hidden ? () => true : within(SHAPES_TURN_MS))) await new Promise((resolve) => { setTimeout(resolve); });
  }

  /**
   * Draw the authored model. Elements that differ between the accepted model
   * and the local view (edits not yet accepted by the server) use the
   * provisional style.
   */
  setAuthored(accepted: ModelState, view: ModelState = accepted, levels: ReadonlySet<string> | null = this.shownLevels()) {
    const preview = this.positionPreview;
    const previousView = this.lastAuthored?.view;
    const travelGhostSelection = this.travelGhostSelection;
    this.gameWalk?.modelChanging();
    this.clearTravelGhost();
    this.clearSavedOperationRoute();
    this.clearPositionPreview(false);
    this.walkUse?.setTargets([]);
    this.lastAuthored = { accepted, view };
    this.authoredDraw++;
    if (this.visualAssetRoot) {
      for (const child of [...this.visualAssetRoot.children]) {
        this.visualAssetRoot.remove(child);
      }
    }
    this.visualFallbackMeshes?.clear();
    const standing = liveStandingOf(view, this.worn?.context ?? this.displayContext);
    if (this.siteContextRenderer) {
      if (this.visualAssetManager) {
        this.siteContextRenderer.setAssetManager(this.visualAssetManager);
      } else if (siteOf(view).visualContext?.scatterGroups?.length) {
        void this.loadVisualAssetModule().then((mod) => {
          if (this.disposed) return;
          this.ensureVisualAssetManager(mod);
        }).catch(() => {
          // Fallback instanced scatter remains visible if visual asset module fails to load.
        });
      }
      this.siteContextRenderer.sync(view, { standing });
    }
    this.surfaceDecalRenderer?.sync(siteOf(view).visualContext?.decals);
    this.renderDirty = true;

    const bodies = modelSolids(view, this.elevations, levels ?? undefined, standing);
    // Where a plant's leaves are drawn, they lie on its body as it was made. Everywhere else its crown is what shows.
    const leaves = this.visualStyle === "realistic" && getDeviceBudgets().realPictures;
    const solids = settled(leaves ? bodies : withCrowns(bodies, view.elements), this.solidsById);
    const unchangedTints = this.tints && !this.hiddenElements.size && sameDrawSolids(this.lastSolids, solids);
    this.lastSolids = solids;
    // Keep the ground shadow catcher cleanly below the lowest foundation slab in any model,
    // and track float64 scene/site-context extent for the site-scale depth profile.
    let lowestY = Infinity;
    let maxExtentSq = 0;
    for (const s of solids) {
      const hx = s.size[0] * 0.5;
      const hy = s.size[1] * 0.5;
      const hz = s.size[2] * 0.5;
      const y = s.center[1] - hy;
      if (y < lowestY) lowestY = y;
      const fx = Math.abs(s.center[0]) + hx;
      const fy = Math.abs(s.center[1]) + hy;
      const fz = Math.abs(s.center[2]) + hz;
      const d2 = fx * fx + fy * fy + fz * fz;
      if (d2 > maxExtentSq) maxExtentSq = d2;
    }
    if (this.groundShadowPlane && solids.length > 0 && Number.isFinite(lowestY)) {
      this.groundShadowPlane.position.y = lowestY - 0.015;
    }
    this.nativeExtentRadiusM = Math.sqrt(maxExtentSq);
    this.siteContextExtentRadiusM = siteVisualContextRadiusM(siteOf(view).visualContext);
    this.syncDepthProfile();
    this.solidsById = new Map();
    for (const s of solids) {
      const list = this.solidsById.get(s.elementId);
      if (list) list.push(s);
      else this.solidsById.set(s.elementId, [s]);
    }
    // After the solids: a converted element hides its linked copy only when it draws a body.
    const bodyLevels = levels ?? null;
    let hosted: Map<string, object[]> | null = null;
    const hostedIn = () => (hosted ??= hostedOpenings(view));
    void this.setReplacedReferenceItems(replacedGlobalIds(view, (el) => this.convertedHasBody(el, view, bodyLevels, hostedIn)));
    this.markPlanFootprintsStale();
    this.drawHighlight();
    this.drawOverlay(this.groupRoot, this.groupIds, this.palette.groupSelected);
    if (this.xrayId) this.setXrayOverlay(this.xrayId);
    const provisional = new Set<ElementId>();
    for (const [id, el] of elementEntries(view.elements)) if (accepted.elements[id] !== el) provisional.add(el.id);
    const fades = new Set<string>();
    const tones = this.resolveDisplay(view, fades);
    if (this.tints && (!unchangedTints || this.hiddenElements.size)) this.tints.redraw((id) => this.tintSolidsOf(id));
    this.lightingController?.modelDrawn();
    const skip = (s: Solid) => this.hiddenGroups.has(s.group) || this.hiddenElements.has(s.elementId);
    // All of it, also what the scene gets later: a floor is as dark under a table that isn't made yet.
    this.roomLight?.setModel(view.elements, solids.filter((s) => castsShadow(s.group) && !skip(s)));
    const materialFor = (s: Solid) => {
      const tone = tones.get(s.elementId);
      return tone ? this.toneMaterial(s.group, tone, s.tint) : this.material(s.group, s.tint, s, this.waterDepthM(s));
    };

    const selectedId = this.selected?.source === "native" ? this.selected.elementId : null;
    const drawOverlaySelected = selectedId !== null && !provisional.has(selectedId);
    this.drawOverlay(this.selectedRoot, drawOverlaySelected ? new Set([selectedId]) : null, this.palette.selected);
    this.selectedOverlayShown = drawOverlaySelected;
    const needsIndividualSolid = (s: Solid) => {
      const el = view.elements[s.elementId];
      if (!el) return false;
      return !isIdentityMaterialUvTransform(resolveElementMaterialUvTransform(view, el)) || resolveElementPlanarReflection(view, el).enabled;
    };
    // Sloped beams used to instance as boxes. Batch their plumb-ended meshes like
    // joined walls, keeping the same threshold for the remaining primitives.
    let batchedBeams = 0;
    const { groups, origins, rest } = groupMeshSolids(solids, (s) => {
      const el = view.elements[s.elementId];
      const beam = s.group === "structure" && el?.kind === "beam" && solids.length > INSTANCE_THRESHOLD;
      if (!beam && s.group !== "wall") return null;
      // A painting laid once is fitted to each wall, so walls that wear one can't be one mesh.
      if (this.finishOf(s)?.textures?.fit === "once") return null;
      if (s.tint !== undefined || provisional.has(s.elementId) || tones.has(s.elementId) || needsIndividualSolid(s) || skip(s)) return null;
      if (beam) batchedBeams++;
      return `${el?.partition?.level ?? ""}:${s.group}:${s.materialId ?? ""}:${fades.has(s.elementId)}`;
    }, "auto");
    // A crown counts as the drums it stands for, or a planted site would be drawn plant by plant.
    const instance = rest.length + batchedBeams + (bodies.length - solids.length) > INSTANCE_THRESHOLD;
    const meshes = new DrawMeshes();
    const draws: Draw<NativeEntry>[] = [...groups].map(([key, list]) => this.joinedDraw(key, list, list[0].group === "wall" || !instance, meshes, origins.get(key)));

    // Edge lines are see-through and all alike, so where none hides another the picture is the same in any order.
    // Groups are drawn in an order that changes as the camera turns, and lines that cross would flicker.
    this.palette.edge.depthWrite = !instance;
    // A detailed model takes the place of everything drawn for its element.
    const modeled = new Set(rest.filter((s) => s.visualAsset).map((s) => s.elementId));
    const single = new Set<ElementId>();
    const alone = (s: Solid, material: THREE.Material, outline: boolean, dashed = false) => {
      single.add(s.elementId);
      draws.push(this.soloDraw(s, material, outline, dashed, meshes, modeled.has(s.elementId)));
    };
    if (instance) {
      // One that starts with a box or a pipe is drawn in groups, all of it, and has its detailed model near by only (`nearFiles`).
      const always = new Set(rest.filter((s) => s.visualAsset && s.shape === "mesh" && !s.mesh?.soft).map((s) => s.elementId));
      const drawnAlone = (s: Solid, material: THREE.Material) => this.options?.groupSolids === false || needsIndividualSolid(s) || (s.shape === "mesh" && (
        // See-through shapes are sorted by distance one by one, and a dashed outline is measured along each.
        // A crown is grouped like the drums it stands for.
        !s.mesh || material.transparent || tones.get(s.elementId) === "dashed" || (always.has(s.elementId) && !s.mesh.soft) ||
        view.elements[s.elementId]?.kind === "ceiling" || hasPlanarReflectionFlag(material)));
      const drawn = rest.filter((s) => !provisional.has(s.elementId) && !skip(s)).map((s) => ({ s, material: materialFor(s) }));
      draws.push(...this.groupedDraws(drawn.filter(({ s, material }) => !drawnAlone(s, material)), meshes, fades));
      for (const { s, material } of drawn) if (drawnAlone(s, material)) alone(s, material, s.shape === "mesh" || needsIndividualSolid(s), tones.get(s.elementId) === "dashed");
      for (const s of rest) if (provisional.has(s.elementId) && !skip(s)) alone(s, this.palette.provisional, false);
    } else {
      for (const s of rest) {
        if (skip(s)) continue;
        alone(s, provisional.has(s.elementId) ? this.palette.provisional : materialFor(s), true, tones.get(s.elementId) === "dashed");
      }
    }
    this.nearFiles?.clear();
    this.redrawNative(draws);
    this.bindWalkSurfaces(draws, tones, fades);
    this.walkFiles = instance && modeled.size && this.nearFiles
      ? this.fileParts(rest, (s) => single.has(s.elementId) || tones.has(s.elementId) || skip(s)) : [];
    this.nearFiles?.set(this.visualStyle === "realistic" ? this.walkFiles : []);
    this.tuftsDue = true;
    if (preview && view.elements[preview.part.id] === preview.part && view.elements[preview.part.typeId] === previousView?.elements[preview.part.typeId]) {
      this.setPositionPreview(preview.part.id, preview.pose);
    }
    if (this.gameWalkOn) this.walkPlay.redraw(this.gameWalk);
    this.walkInside?.redrawn();
    this.gameRun?.redraw();
    // Only the work that changed since the last draw lifts the cut. The whole model's box did, so any
    // edit (or a redraw for a selection) lifted the Top-down plan's cut above the roof, and the roof
    // covered the plan. The first draw changes nothing: the plan sets its own cut as it opens.
    if (this.mode === "plan" && this.cutPlane && previousView) {
      const changedSolids = solids.filter(({ elementId }) => {
        const element = view.elements[elementId];
        if (previousView.elements[elementId] !== element) return true;
        // A shared part_type or element_type can change an instance's body while retaining its instance record.
        if (element && "typeId" in element && typeof element.typeId === "string") {
          return previousView.elements[element.typeId] !== view.elements[element.typeId];
        }
        return false;
      });
      const topMm = solidsTopMm(changedSolids);
      if (topMm !== null) this.keepInPlanCut(topMm * MM);
    }
    this.drawPlanSymbols();
    this.drawCadUnderlays();
    this.applyTerrainVisibility();
    this.syncCropCaps();
    this.releaseUndrawnMaterials();
    if (this.planarReflectionController) {
      this.planarReflectionController.syncFromRoot(this.nativeRoot);
    }
    this.sync3dLayerVisibility();
    this.invalidateShadows();
    if (travelGhostSelection) {
      const travelPart = view.elements[travelGhostSelection.partId];
      const travelType = travelPart?.kind === "part" ? view.elements[travelPart.typeId] : undefined;
      if (travelPart?.kind !== "part" || travelPart.typeId !== travelGhostSelection.typeId || travelType?.kind !== "part_type") {
        this.travelGhostSelection = null;
      } else {
        this.refreshTravelGhost(view);
        this.refreshSavedOperationRoute(view);
      }
    }
    // Previews (a drag, a route being drawn) leave the orbit point alone; it follows the model once the edit lands.
    if (this.walkUse) this.refreshWalkTargets();
    if (view === accepted) void this.refreshOrbitFallback();
    this.syncDrawingState();
  }

  /** The parts among `solids` that have a 3D file to show near by, in a live Realistic view. Grows with the solids. */
  private fileParts(solids: readonly Solid[], not: (s: Solid) => boolean): FilePart[] {
    const leaves = getDeviceBudgets().realPictures;
    return solids.flatMap((s) => {
      const { elementId: id, visualAsset: asset, visualAnchor: anchor } = s;
      if (!asset || !anchor || not(s)) return [];
      const own = this.solidsById.get(id) ?? [s];
      // Leaves grow on a plant's plain body, near by too.
      if (leaves && own.some((solid) => this.finishOf(solid)?.textures?.tufts)) return [];
      const [x, y, z] = anchor.position;
      const radius = Math.max(...own.map(({ center, size }) => Math.hypot(center[0] - x, center[1] - y, center[2] - z) + Math.hypot(...size) / 2));
      const el = this.lastAuthored?.view.elements[id], values: Readonly<Record<string, unknown>> = el && "values" in el ? el.values ?? {} : {};
      const wears = [values[MATERIAL_ID_KEY], values.material_id].find((value) => typeof value === "string");
      return [{ id, asset, placement: { position: anchor.position, yawRad: anchor.yaw, mount: anchor.mount }, radius, wears }];
    });
  }

  /**
   * Group and phase display for the open view: hidden elements are not drawn
   * or picked, halftone ones draw see-through, dashed (demolished) ones draw
   * faint with dashed edges. Takes effect on the next setAuthored.
   */
  setDisplayContext(ctx: DisplayContext | null) {
    this.displayContext = ctx;
  }

  /** The open view whose Visibility/Graphics switches the live model follows; null for the free model. Takes effect on the next setAuthored. */
  setCategoryView(view: CategoryView | null) {
    // Another view, not an edit of the open one.
    if (view?.id !== this.categoryView?.id) this.leftPlan = false;
    this.categoryView = view;
  }

  /**
   * Whether the view leaves an element out by its own choices. One whose shape isn't here yet, or that stands aside for
   * a preview, isn't left out, nor is one with no record that an add-on's lamp names.
   */
  private leavesOut(id: string): boolean {
    const model = this.lastAuthored?.view;
    if (!model) return false;
    const el = model.elements[id];
    if ((!el && isUnseen(id)) || this.hiddenElements.has(id) || (el && this.shownLevels()?.has(el.partition?.level ?? "L1") === false)) return true;
    const solids = this.hiddenGroups.size > 0 ? this.solidsById.get(id) ?? [] : [];
    return solids.length > 0 && solids.every((s) => this.hiddenGroups.has(s.group));
  }

  /** Ids the current display hides (for tests and the status line). */
  hiddenElementCount(): number {
    return this.hiddenElements.size;
  }

  /** With the model's own add-ons, as its drawings are made. */
  private resolveDisplay(view: ModelState, fades: Set<string>) {
    return withModelPacks(view.modelId, () => this.displayInScope(view, fades));
  }

  private displayInScope(view: ModelState, fades: Set<string>) {
    const tones = new Map<string, "halftone" | "dashed">();
    const hidden = new Set<string>();
    const shown = templatedView(view, this.worn?.view ?? this.categoryView);
    const context = this.worn?.context ?? this.displayContext;
    const resolve = liveDisplayOf(view, context, shown);
    // The two displays differ only in discipline tone. Keep phase, group and category choices in both.
    const walking = shown?.props?.discipline ? liveDisplayOf(view, context, shown, true) : null;
    this.drewWalk = this.drawsWalk;
    // The plan shows what its sheet shows: the same view range test. A plan is drawn before the viewer enters plan mode, and entering draws nothing again.
    const opensAsPlan = shown?.viewType !== undefined && !this.leftPlan;
    const outsideRange = liveViewRangeExcludes(view, shown, this.mode === "plan" || opensAsPlan);
    if (outsideRange) {
      for (const id of this.solidsById.keys()) {
        const el = view.elements[id];
        if (el && outsideRange(el)) hidden.add(id);
      }
    }
    if (resolve) {
      for (const id of this.solidsById.keys()) {
        const el = view.elements[id];
        if (!el || hidden.has(id)) continue;
        const d = resolve(el);
        if (!d.visible) hidden.add(id);
        else if (d.dashed) tones.set(id, "dashed");
        else if (d.halftone) {
          if (walking && !walking(el).halftone) fades.add(id);
          else tones.set(id, "halftone");
        }
      }
    }
    this.hiddenElements = hidden;
    return tones;
  }

  /**
   * Group by the solid finish even outside Walk. A faded draw can then go back to its own finish
   * without regrouping thousands of solids, throwing away outlines or touching the reference files.
   * KeptDraws still compares the original materials, so reset even a reused mesh to its new view's look.
   */
  private bindWalkSurfaces(draws: readonly Draw<NativeEntry>[], tones: ReadonlyMap<string, string>, fades: ReadonlySet<string>): void {
    const realistic = this.visualStyle === "realistic";
    const surfaces = new Map<string, WalkSurface>();
    this.walkChangesShape = false;
    draws.forEach(({ material, solids, many }, i) => {
      const first = solids[0], entry = this.nativeEntries[i];
      if (!first || !entry) return;
      const id = first.elementId;
      const changes = material !== this.palette.provisional && !tones.has(id);
      const fade = changes && fades.has(id);
      const faded = fade ? this.toneMaterial(first.group, "halftone", first.tint) : undefined;
      const current = faded && !this.drawsWalk ? faded : material;
      this.showSurface(entry, current);
      if (!changes) return;
      const joined = many === "joined";
      const key = `${material.id}:${fade}:${joined}`;
      let surface = surfaces.get(key);
      if (!surface) {
        surface = { entries: [], first, current, original: material, realistic, joined, ...(faded ? { faded } : {}) };
        surfaces.set(key, surface);
      }
      surface.entries.push(entry);
      // A different crown, water depth, board cut or detailed file needs a new draw.
      if (!this.walkChangesShape) this.walkChangesShape = solids.some(s => {
        const finish = this.finishOf(s);
        return (!!s.visualAsset && many !== "pieces") || !!finish?.textures?.tufts || finish?.pattern === "water" ||
          (s.group !== "wall" && s.group !== "slab" && cutFromBoards(finish)) ||
          (many === "pieces" && s.shape !== "mesh" && !finish?.textures?.paint && !!finish?.textures?.scan);
      });
    });
    this.walkSurfaces = [...surfaces.values()];
  }

  private showSurface(entry: NativeEntry, material: THREE.Material): void {
    const { object } = entry;
    if (object instanceof StandIn) {
      // Samples are shared. Replace the sample, never change the material on another draw's sample.
      const sample = object.sample;
      if (isMesh(sample) && sample.material !== material) object.sample = sampleOf(material, sample instanceof THREE.BatchedMesh, sample.receiveShadow);
    } else if (isMesh(object)) {
      object.material = material;
      this.walkUvs?.get(object.geometry)?.(this.visualStyle === "realistic");
    }
  }

  private readonly walkUvs = new WeakMap<THREE.BufferGeometry, (realistic: boolean) => void>();

  /**
   * Shaded stretches one tile across a primitive. Realistic repeats it at real size. Keep the
   * same vertex buffer and prepare the other UVs only on the first switch. A batch needs one
   * set per distinct shape, however many times that shape is placed.
   */
  private keepWalkUvs(mesh: THREE.Mesh, first: Solid, material: THREE.Material): void {
    if (!this.walkUvs || first.shape === "mesh" || this.finishOf(first)?.textures?.paint ||
      !(material instanceof THREE.MeshStandardMaterial && (material.map || wearsPictures(material)))) return;
    const { geometry } = mesh;
    const uv = geometry.getAttribute("uv");
    if (!(uv instanceof THREE.BufferAttribute) || !(uv.array instanceof Float32Array)) return;
    let shown = this.visualStyle === "realistic";
    let other: Float32Array | undefined;
    this.walkUvs.set(geometry, realistic => {
      if (realistic === shown) return;
      if (!other) {
        other = new Float32Array(uv.array.length);
        const add = (s: Solid, start: number) => {
          const shape = solidGeometry(s);
          if (realistic) layPrimitiveAtRealSize(shape);
          const el = this.lastAuthored?.view.elements[s.elementId];
          if (el && this.lastAuthored) {
            const transform = resolveElementMaterialUvTransform(this.lastAuthored.view, el);
            if (!isIdentityMaterialUvTransform(transform)) applyMaterialUvTransform(shape, transform);
          }
          other?.set(shape.getAttribute("uv").array, start * 2);
        };
        if (mesh instanceof SolidBatch) {
          const seen = new Set<number>();
          mesh.solids.forEach((solid, piece) => {
            const id = mesh.getGeometryIdAt(piece);
            if (seen.has(id)) return;
            seen.add(id);
            add(solid, mesh.getGeometryRangeAt(id).vertexStart);
          });
        } else add(first, 0);
      }
      const current = uv.array;
      if (!(current instanceof Float32Array)) return;
      uv.array = other;
      other = current;
      uv.needsUpdate = true;
      shown = realistic;
    });
  }

  /** Change just the surfaces that the camera mode affects. No model traversal or scene replacement. */
  private drawForWalk(): void {
    if (this.disposed || !this.lastAuthored || this.drewWalk === this.drawsWalk) return;
    this.drewWalk = this.drawsWalk;
    const realistic = this.visualStyle === "realistic";
    for (const surface of this.walkSurfaces ?? []) {
      const { first, original, faded, joined } = surface;
      let material = original;
      if (!this.drawsWalk && faded) material = faded;
      else if (surface.realistic !== realistic) {
        material = surface.alternate ??= joined
          ? this.material(first.group, undefined, first.materialId ? { materialId: first.materialId } : {})
          : this.material(first.group, first.tint, first, this.waterDepthM(first));
      }
      if (surface.current === material) continue;
      surface.current = material;
      for (const entry of surface.entries) this.showSurface(entry, material);
    }
    this.syncCropCaps();
    this.invalidateShadows();
    this.renderDirty = true;
  }

  private toneMaterial(group: RenderGroup, tone: "halftone" | "dashed", tint?: number): THREE.MeshStandardMaterial {
    const key = `${group}:${tone}:${tint ?? ""}`;
    let entry = this.toneMaterials.get(key);
    if (!entry) {
      const style = surfaceGroupLook(group);
      const material = new THREE.MeshStandardMaterial({ color: tint ?? style.color, roughness: style.roughness, metalness: style.metalness, transparent: true, opacity: tone === "halftone" ? 0.35 : 0.15, depthWrite: false });
      // Faded existing ground stays behind a new slab flush with it.
      const tie = group === "ground" ? tieOffset(group, this.coarseCorners) : undefined;
      if (tie) Object.assign(material, { polygonOffset: true, polygonOffsetFactor: tie.factor, polygonOffsetUnits: tie.units });
      if (this.coarseCorners) drawAtTrueDepth(material, group);
      entry = { group, tone, material, ...(tint !== undefined ? { tint } : {}) };
      this.styleToneMaterial(entry);
      this.toneMaterials.set(key, entry);
    }
    return entry.material;
  }

  private styleToneMaterial(entry: { group: RenderGroup; tint?: number; material: THREE.MeshStandardMaterial }) {
    entry.material.wireframe = this.visualStyle === "wireframe";
    entry.material.color.set(this.visualStyle === "hidden_line" ? 0xffffff : (entry.tint ?? surfaceGroupLook(entry.group).color));
  }

  private dashedEdgeMaterial(): THREE.LineDashedMaterial {
    if (!this.dashedEdge) this.dashedEdge = this.palette.adaptInk(new THREE.LineDashedMaterial({ color: this.palette.edge.color, dashSize: 0.12, gapSize: 0.08, transparent: true }));
    return this.dashedEdge;
  }

  /** The levels the page draws, or those of the view a walk wears. */
  private shownLevels(): ReadonlySet<string> | null {
    return this.worn ? this.worn.levels : this.authoredLevels;
  }

  /**
   * Draw only the authored work on these partition levels (a plan's levels,
   * resolved by the kernel's `viewLevelNames`); null draws every level.
   */
  setAuthoredLevels(levels: ReadonlySet<string> | null) {
    const same = levels === this.authoredLevels || (levels !== null && this.authoredLevels !== null && levels.size === this.authoredLevels.size && [...levels].every((l) => this.authoredLevels?.has(l)));
    if (same) return;
    this.authoredLevels = levels;
    if (this.lastAuthored) this.setAuthored(this.lastAuthored.accepted, this.lastAuthored.view);
  }

  /**
   * Show a live preview (a part being placed or moved) without redrawing the
   * model, so preview cost does not grow with model size. null clears it.
   * `tried`: another size of something that stands there, so both show.
   */
  setGhost(solids: readonly Solid[] | null, tried = false) {
    for (const child of [...this.ghostRoot.children]) {
      this.ghostRoot.remove(child);
      disposeObject(child);
    }
    if (!solids) return;
    for (const s of solids) {
      const geometry = solidGeometry(s);
      const mesh = new THREE.Mesh(geometry, tried ? this.palette.tried : this.palette.provisional);
      placeSolid(mesh, s);
      const edges = new THREE.EdgesGeometry(geometry, 30);
      if (tried) {
        const thick = new LineSegments2(new LineSegmentsGeometry().fromEdgesGeometry(edges), this.palette.triedEdge);
        edges.dispose();
        mesh.add(thick);
      } else mesh.add(new THREE.LineSegments(edges, this.palette.edge));
      this.ghostRoot.add(mesh);
    }
    const ghost = new THREE.Box3().setFromObject(this.ghostRoot);
    if (!ghost.isEmpty()) this.keepInPlanCut(ghost.max.y);
  }

  /** Show every declared travel as its complete kernel-proven envelope. */
  setTravelGhost(partId: string, enabled: boolean): string | null {
    this.clearTravelGhost();
    this.clearSavedOperationRoute();
    if (!enabled) {
      this.travelGhostSelection = null;
      return null;
    }
    this.travelGhostSelection = null;
    const model = this.lastAuthored?.view;
    const part = model?.elements[partId];
    if (!model || part?.kind !== "part" || part.planned !== undefined) return "Select a placed part to show its travel.";
    const type = model.elements[part.typeId];
    if (type?.kind !== "part_type") return "This part has no loaded type definition for its travel.";
    this.travelGhostSelection = { partId: part.id, typeId: type.id };
    const refusal = this.drawTravelGhost(model, part, type, false);
    if (refusal) this.travelGhostSelection = null;
    return refusal;
  }

  private drawTravelGhost(model: ModelState, part: PartInstance, type: PartTypeElement, keepHidden: boolean): string | null {
    const partSolids = this.solidsById.get(part.id) ?? [];
    if (partSolids.length === 0 || this.leavesOut(part.id)) return keepHidden ? null : "This part is hidden in the current view.";
    const travels = type.definition.positions?.flatMap(({ role, sweep, id, name }) => (role === "travel" && sweep ? [{ id, name, sweep }] : [])) ?? [];
    if (travels.length === 0) return "This part type has no named travel to show.";

    const envelopes = partClearances(model, part);
    const staged: THREE.Mesh[] = [];
    try {
      for (const travel of travels) {
        const result = partSweep(type.definition, part.values, travel.sweep);
        if ("refusedAt" in result) {
          const why = result.unloaded ? "the part geometry is not loaded" : result.why;
          throw new Error(`${travel.name} cannot be shown across its full travel because ${why}.`);
        }
        if (result.uncertified && !result.reach) throw new Error(`${travel.name} has no guaranteed full-travel envelope because ${result.uncertified}.`);
        const envelope = envelopes.find((candidate) => candidate.id === `${travel.id}.swept`);
        if (!envelope) throw new Error(`${travel.name} has no full-travel envelope in the current model.`);
        let placed = envelope;
        if (envelope.uncertified) {
          if (!envelope.reach) throw new Error(`${travel.name} has no guaranteed full-travel envelope because ${envelope.uncertified}.`);
          const { min, max } = envelope.reach;
          placed = placeClearance({ ...envelope, min, max }, part, partBaseMm(model, part), partFloorMm(model, part));
        }
        const geometry = travelEnvelopeGeometry(placed);
        const mesh = new THREE.Mesh(geometry, this.travelMaterial());
        mesh.renderOrder = 11;
        mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 1), this.palette.edge));
        staged.push(mesh);
      }
      for (const mesh of staged) this.travelGhostRoot.add(mesh);
      return null;
    } catch (error) {
      for (const mesh of staged) disposeObject(mesh);
      return error instanceof Error ? error.message : "The part's full-travel envelope could not be shown.";
    }
  }

  /** True while the viewer has an active local travel-envelope request. */
  hasTravelGhost(): boolean {
    return this.travelGhostSelection !== null;
  }

  private refreshTravelGhost(model: ModelState): void {
    const selection = this.travelGhostSelection;
    if (!selection) return;
    const part = model.elements[selection.partId];
    const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
    if (part?.kind !== "part" || part.typeId !== selection.typeId || type?.kind !== "part_type") {
      this.travelGhostSelection = null;
      return;
    }
    const refusal = this.drawTravelGhost(model, part, type, true);
    if (refusal) this.travelGhostSelection = null;
  }

  private travelMaterial(): THREE.MeshBasicMaterial {
    if (!this.travelGhostMaterial) {
      this.travelGhostMaterial = new THREE.MeshBasicMaterial({
        color: this.palette.hover.color,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    }
    this.travelGhostMaterial.color.copy(this.palette.hover.color);
    return this.travelGhostMaterial;
  }

  private clearSavedOperationRoute(): void {
    if (!this.savedOpRouteRoot) return;
    for (const child of [...this.savedOpRouteRoot.children]) {
      this.savedOpRouteRoot.remove(child);
      disposeObject(child);
    }
  }

  /** Render swept 3D route segments for any selected part that carries saved operations. */
  private refreshSavedOperationRoute(model: ModelState | null = this.lastAuthored?.view ?? null): void {
    this.clearSavedOperationRoute();
    if (!model || !this.savedOpRouteRoot) return;
    const ids = new Set<string>();
    if (this.selected?.source === "native") ids.add(this.selected.elementId);
    if (this.groupIds) for (const id of this.groupIds) ids.add(id);
    if (ids.size === 0) return;

    const routeMat = this.travelMaterial();
    for (const id of ids) {
      const el = model.elements[id];
      if (el?.kind !== "part" || !el.savedOperations?.length) continue;
      for (const op of el.savedOperations) {
        const resolved = resolveSavedOperationSteps(model, el, op);
        if (!resolved.ok) continue;
        const pathPoints: THREE.Vector3[] = [];
        for (const step of resolved.steps) {
          const s = kernelToScene(step.startCenterMm[0], step.startCenterMm[1], step.startCenterMm[2]);
          const e = kernelToScene(step.endCenterMm[0], step.endCenterMm[1], step.endCenterMm[2]);
          if (pathPoints.length === 0) pathPoints.push(new THREE.Vector3(s[0], s[1], s[2]));
          pathPoints.push(new THREE.Vector3(e[0], e[1], e[2]));

          const bMin = kernelToScene(step.sweptBounds.min[0], step.sweptBounds.max[1], step.sweptBounds.min[2]);
          const bMax = kernelToScene(step.sweptBounds.max[0], step.sweptBounds.min[1], step.sweptBounds.max[2]);
          const sx = Math.max(0.01, Math.abs(bMax[0] - bMin[0]));
          const sy = Math.max(0.01, Math.abs(bMax[1] - bMin[1]));
          const sz = Math.max(0.01, Math.abs(bMax[2] - bMin[2]));
          const boxGeom = new THREE.BoxGeometry(sx, sy, sz);
          const mesh = new THREE.Mesh(boxGeom, routeMat);
          mesh.position.set((bMin[0] + bMax[0]) / 2, (bMin[1] + bMax[1]) / 2, (bMin[2] + bMax[2]) / 2);
          mesh.renderOrder = 11;
          mesh.add(outlineOf(boxGeom, this.palette.selected));
          this.savedOpRouteRoot.add(mesh);
        }
        if (pathPoints.length >= 2) {
          const lineGeom = new THREE.BufferGeometry().setFromPoints(pathPoints);
          const line = new THREE.Line(lineGeom, this.palette.edge);
          line.renderOrder = 12;
          this.savedOpRouteRoot.add(line);
        }
      }
    }
    this.renderDirty = true;
  }

  private clearTravelGhost(): void {
    for (const child of [...this.travelGhostRoot.children]) {
      this.travelGhostRoot.remove(child);
      disposeObject(child);
    }
  }

  /** Display a private pose of the selected part. Only Set submits a model command. */
  setPositionPreview(partId: string, pose: { values: Record<string, ParamValue>; positionId?: string } | null): string | null {
    if (!pose) {
      if (this.positionPreview?.part.id === partId) this.clearPositionPreview();
      return null;
    }
    const view = this.lastAuthored?.view;
    const part = view?.elements[partId];
    if (!view || part?.kind !== "part") return null;
    try {
      const posed = { ...part, ...pose, values: { ...part.values, ...pose.values } };
      const solids = elementSolids(posed, this.elevations, view);
      if (!this.positionPreview || this.positionPreview.part !== part) {
        this.clearPositionPreview(false);
        this.positionPreview = { part, pose, restore: this.hidePartForPreview(part.id) };
        this.syncCropCaps();
      }
      this.positionPreview.pose = pose;
      this.clearPoseMeshes();
      // Without a visible original (hidden group, level or phase) there is nothing to replace.
      if (!this.positionPreview.restore.length) return null;
      for (const solid of solids) {
        if (this.hiddenGroups.has(solid.group)) continue;
        const geometry = this.surface(solid);
        // The moved copy keeps its own surface; only the outline says it is selected.
        const mesh = new THREE.Mesh(geometry, this.material(solid.group, solid.tint, solid));
        placeSolid(mesh, solid);
        mesh.userData.elementId = part.id;
        mesh.userData.positionPreview = true;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.add(outlineOf(geometry, this.palette.selected));
        this.positionPreviewRoot.add(mesh);
        if (this.tufts?.covers(mesh)) this.tuftsDue = true;
      }
      this.invalidateShadows();
      return null;
    } catch (error) {
      this.clearPositionPreview();
      return error instanceof Error ? error.message : "This position could not be drawn.";
    }
  }

  /** Find the saved objects once per scrub, including every primitive in a shared instance batch and its share of a merged mesh. */
  private hidePartForPreview(id: ElementId): Array<() => void> {
    const restore = this.hideDrawing(id);
    if (restore.length > 0 && this.nearFiles?.has(id)) restore.push(this.nearFiles.hold(id));
    return restore;
  }

  private hideDrawing(id: ElementId): Array<() => void> {
    const restore: Array<() => void> = [];
    this.wholeDrawing(id);
    const covered = (object: THREE.Object3D) => {
      if (!this.tufts?.covers(object)) return;
      this.tuftsDue = true;
      restore.push(() => { this.tuftsDue = true; });
    };
    for (const { object, batch } of this.nativeEntriesByElement.get(id) ?? []) {
      if (!object.visible) continue;
      if (batch) {
        // One of many in the mesh: its own triangles and lines go, and the rest of the mesh is left as it is.
        const owner = batch.owners.indexOf(id);
        const outline = batch.outline?.geometry.getAttribute("position");
        for (const show of [
          hideStretches(batch.index, ownedStretches(batch.triangleOwner, owner), 3),
          outline instanceof THREE.BufferAttribute ? hideStretches(outline, ownedStretches(batch.outline?.owners ?? [], owner), 6) : null,
        ]) if (show) restore.push(show);
        continue;
      }
      covered(object);
      object.visible = false;
      restore.push(() => { object.visible = true; });
    }
    for (const { batch, piece } of this.piecesByElement.get(id) ?? []) {
      if (!batch.getVisibleAt(piece)) continue;
      covered(batch);
      batch.showPiece(piece, false);
      restore.push(() => { batch.showPiece(piece, true); });
    }
    return restore;
  }

  private clearPoseMeshes(): void {
    disposeObject(this.positionPreviewRoot);
    this.positionPreviewRoot.clear();
  }

  private clearPositionPreview(refreshCaps = true): void {
    if (!this.positionPreview) return;
    for (const restore of this.positionPreview.restore) restore();
    this.positionPreview = null;
    this.clearPoseMeshes();
    if (refreshCaps) this.syncCropCaps();
    this.invalidateShadows();
  }


  /**
   * Lay a colour over each set of elements: a "colour by" view filter, such
   * as colouring by installed status. The model's own look is untouched and
   * comes back exactly when cleared (null). Hidden elements stay hidden, and
   * the colours follow edits. Colours are `#rrggbb`, from the host's theme.
   */
  setElementTints(tints: readonly ElementTint[] | null): void {
    if (!tints?.length) {
      this.tints?.dispose();
      this.tints = null;
      return;
    }
    const overlay = this.tints ?? new ElementTints(this.scene, () => this.requestRedraw());
    this.tints = overlay.set(tints, (id) => this.tintSolidsOf(id)) ? overlay : null;
  }

  /** Element ids tinted, per colour, once drawn. */
  tintedElements(): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    return this.tints?.drawn() ?? Promise.resolve(new Map<string, ReadonlySet<string>>());
  }

  private tintSolidsOf(id: string): readonly Solid[] {
    const solids = this.solidsById.get(id);
    if (!solids || this.hiddenElements.has(id)) return [];
    return this.hiddenGroups.size === 0 ? solids : solids.filter((s) => !this.hiddenGroups.has(s.group));
  }

  /** Draw historical outlines & translucent ghosts outside live batches, picking, extents and placement previews. */
  setRedlineComparison(sides: { readonly before: readonly Solid[]; readonly after: readonly Solid[] } | null): void {
    this.redlineBefore.draw(sides?.before ?? []);
    this.redlineAfter.draw(sides?.after ?? []);
  }

  /** What an approval would change, see-through where it would stand. Nobody can bump into it or point at it. */
  setProposed(sides: { readonly goes: readonly Solid[]; readonly comes: readonly Solid[] } | null): void {
    this.proposedGoes.draw(sides?.goes ?? []);
    this.proposedComes.draw(sides?.comes ?? []);
  }

  /** Fit both sides of the displayed comparison, including additions outside the saved model.
   * A partial overlay cannot confirm a request to review every proposed part. */
  async frameRedlineComparison(proposedIds: readonly string[]): Promise<boolean> {
    const canvas = this.renderer.domElement;
    const ready = () => canvas.isConnected && canvas.clientWidth > 0 && canvas.clientHeight > 0 && !this.renderer.getContext().isContextLost();
    if (!ready() || !proposedIds.length) return false;
    await this.redlineBefore.ids();
    const drawn = await this.redlineAfter.ids();
    if (!ready() || proposedIds.some((id) => !drawn.has(id))) return false;
    const box = new THREE.Box3().setFromObject(this.redlineAfterRoot).expandByObject(this.redlineBeforeRoot);
    if (box.isEmpty() || ![...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite)) return false;
    await this.frame(box.expandByScalar(1.5), false);
    return ready();
  }

  /** Showing another side only changes outline visibility, not model geometry or the camera. */
  setRedlineComparisonSide(side: "both" | "before" | "after"): void {
    this.redlineBeforeRoot.visible = side !== "after";
    this.redlineAfterRoot.visible = side !== "before";
  }

  /**
   * Pre-highlight what the pointer would select (the piece, or its run, branch
   * or system after Tab). Cost follows the highlighted pieces, not the model.
   */
  setHighlight(ids: ReadonlySet<string> | null) {
    this.highlightIds = ids && ids.size > 0 ? ids : null;
    this.drawHighlight();
  }

  /**
   * The hover overlay, minus what is already selected: a selected run, branch
   * or system (or piece) keeps the selection colour while the pointer is on it,
   * so it is plain what a click selected.
   */
  private drawHighlight() {
    const ids = this.highlightIds;
    const selected = this.selected?.source === "native" ? this.selected.elementId : null;
    const shown = ids ? new Set([...ids].filter((id) => id !== selected && !this.groupIds?.has(id))) : null;
    this.drawOverlay(this.highlightRoot, shown && shown.size > 0 ? shown : null, this.palette.hover);
  }

  /** While routing, mark the face the route would join: an open end to continue, or where a tap would be cut. null clears it. */
  setRouteJoin(model: ModelState | null, join: RouteJoin | null, levelElevationMm = 0) {
    for (const child of [...this.joinRoot.children]) {
      this.joinRoot.remove(child);
      disposeObject(child);
    }
    if (!model || !join) return;
    for (const s of routeJoinSolids(model, join, levelElevationMm)) {
      const geometry = solidGeometry(s);
      const mesh = outlineOf(geometry, this.palette.hover);
      placeSolid(mesh, s);
      this.joinRoot.add(mesh);
    }
  }

  /** Reveal one visible object through occluders. Keep picking, selection, and model materials intact. */
  setXrayOverlay(id: string | null): void {
    this.xrayId = id;
    this.drawOverlay(this.xrayRoot, id ? new Set([id]) : null, this.palette.xray);
    this.renderDirty = true;
  }

  /** Show a selected group (a run, branch, system or box selection). null clears it. */
  setGroupSelection(ids: ReadonlySet<string> | null) {
    this.groupIds = ids && ids.size > 0 ? ids : null;
    this.drawOverlay(this.groupRoot, this.groupIds, this.palette.groupSelected);
    this.drawHighlight();
    this.refreshSavedOperationRoute();
  }

  /**
   * Focus/X-ray isolate a set of elements: softly ghosts all non-focused model
   * and linked geometry (`opacity: 0.14`, `depthWrite: false`) while keeping
   * the focused elements brightly highlighted and outlined on top. Pass `null`
   * to restore normal shading losslessly.
   */
  setFocusIsolation(ids: ReadonlySet<string> | null) {
    const next = ids && ids.size > 0 ? new Set(ids) : null;
    const dimMat = (mat: THREE.Material) => {
      if (!("opacity" in mat) || typeof mat.opacity !== "number") return;
      if (!this.focusSavedMaterials.has(mat)) {
        this.focusSavedMaterials.set(mat, {
          transparent: Boolean(mat.transparent),
          opacity: mat.opacity,
          depthWrite: Boolean(mat.depthWrite),
        });
      }
      mat.transparent = true;
      mat.opacity = 0.14;
      mat.depthWrite = false;
      mat.needsUpdate = true;
    };
    const restoreAll = () => {
      for (const [mat, saved] of this.focusSavedMaterials.entries()) {
        mat.transparent = saved.transparent;
        mat.opacity = saved.opacity;
        mat.depthWrite = saved.depthWrite;
        mat.needsUpdate = true;
      }
      this.focusSavedMaterials.clear();
    };
    // What is faded is the bodies, so nothing covers them meanwhile.
    this.tuftsDue = true;
    if (!next) {
      restoreAll();
      this.palette.edge.visible = this.visualStyle === "hidden_line" || this.visualStyle === "shaded_edges";
      this.syncCropCaps();
      return;
    }
    for (const entry of this.materials.values()) dimMat(entry.material);
    for (const entry of this.toneMaterials.values()) dimMat(entry.material);
    this.referenceRoot.traverse((o) => {
      if (!isMesh(o)) return;
      for (const mat of Array.isArray(o.material) ? o.material : [o.material]) {
        if (mat) dimMat(mat);
      }
    });
    this.palette.edge.visible = true;
    this.syncCropCaps();
    this.setGroupSelection(next);
  }

  /** Smoothly frame the 3D camera around the given authored element ids (padded for context). Returns true if any solid matched. */
  async frameElements(ids: readonly string[], animate = true): Promise<boolean> {
    const box = new THREE.Box3();
    const tmp = new THREE.Box3();
    for (const id of ids) {
      for (const s of this.solidsById.get(id) ?? []) {
        const geo = solidGeometry(s);
        const mesh = new THREE.Mesh(geo);
        placeSolid(mesh, s);
        mesh.updateMatrixWorld(true);
        tmp.setFromObject(mesh);
        if (!tmp.isEmpty()) box.union(tmp);
        geo.dispose();
      }
    }
    if (box.isEmpty()) return false;
    box.expandByScalar(1.5);
    await this.frame(box, animate);
    return true;
  }

  private drawOverlay(root: THREE.Group, ids: ReadonlySet<string> | null, look: HighlightLook) {
    for (const child of [...root.children]) {
      root.remove(child);
      disposeObject(child);
    }
    if (!ids) return;
    for (const id of ids) {
      if (this.hiddenElements.has(id)) continue;
      for (const s of this.solidsById.get(id) ?? []) {
        if (this.hiddenGroups.has(s.group)) continue;
        const rawGeo = solidGeometry(s);
        // Push overlay geometry 2.2 mm outward along face normals so hover/selection never z-fights with batched meshes.
        const geometry = inflateAlongNormals(rawGeo, 0.0022);
        rawGeo.dispose();
        const mesh = outlineOf(geometry, look);
        placeSolid(mesh, s);
        root.add(mesh);
      }
    }
  }

  /** Each authored element's box on screen, in client pixels (for window / crossing selection). */
  authoredScreenBoxes(): Map<string, ScreenRect> {
    const camera = this.camera();
    camera.updateMatrixWorld();
    const rect = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector3();
    const planes = this.renderer.clippingPlanes;
    const solids = planes.length === 0 ? this.lastSolids : this.lastSolids.filter((s) => keptByPlanes(planes, v.set(s.center[0], s.center[1], s.center[2])));
    return screenBoxes(solids.filter((s) => !this.hiddenGroups.has(s.group) && !this.hiddenElements.has(s.elementId)), (x, y, z) => {
      v.set(x, y, z).project(camera);
      if (v.z > 1 || v.z < -1) return null;
      return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
    });
  }

  /** One authored element's box on screen, in client pixels, read from its own solids only; null when it isn't drawn. */
  elementScreenBox(elementId: string): ScreenRect | null {
    if (this.hiddenElements.has(elementId)) return null;
    const camera = this.camera();
    camera.updateMatrixWorld();
    const rect = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector3();
    const planes = this.renderer.clippingPlanes;
    const solids = (this.solidsById.get(elementId) ?? []).filter((s) => !this.hiddenGroups.has(s.group) && (planes.length === 0 || keptByPlanes(planes, v.set(s.center[0], s.center[1], s.center[2]))));
    if (solids.length === 0) return null;
    const boxes = screenBoxes(solids, (x, y, z) => {
      v.set(x, y, z).project(camera);
      if (v.z > 1 || v.z < -1) return null;
      return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
    });
    return boxes.get(elementId) ?? null;
  }

  /** In plan, the cut never hides new work: raise it above what was just drawn (its top, scene metres). */
  private keepInPlanCut(workTopM: number) {
    if (this.mode !== "plan" || !this.cutPlane) return;
    const top = workTopM + 0.3;
    if (top <= this.cutPlane.constant) return;
    this.cutPlane.constant = top;
    this.applyClipping();
  }

  setGroupVisible(group: RenderGroup, visible: boolean) {
    const changed = this.tints && this.hiddenGroups.has(group) === visible;
    if (visible) this.hiddenGroups.delete(group);
    else this.hiddenGroups.add(group);
    if (changed) this.tints?.redraw((id) => this.tintSolidsOf(id));
    const model = this.lastAuthored?.view;
    if (model && this.travelGhostSelection) {
      this.clearTravelGhost();
    this.clearSavedOperationRoute();
      this.refreshTravelGhost(model);
    }
  }

  /** Use each water body's depth for transmission, including on instanced rectangular slabs. */
  private waterDepthM(s: Solid): number | undefined {
    return this.visualStyle === "realistic" && s.group === "slab" && this.finishOf(s)?.pattern === "water" ? s.size[1] : undefined;
  }

  /** The material a solid or a body names: the one its part type brings, else an add-on's or this model's. */
  private finishOf({ finish, materialId }: Finished): MaterialDef | null {
    return finish ?? materialIn(this.lastAuthored?.view.elements, materialId);
  }

  /** The finish a mesh of an asset file names. A painting keeps to the solid it was made for. */
  private assetFinish(group: RenderGroup, materialId: string): THREE.Material | undefined {
    const finish = this.finishOf({ materialId });
    // Where its scan can't be shown, the file keeps its own look, which was made for it.
    if (finish?.textures?.scan && !getDeviceBudgets().realPictures) return undefined;
    return finish && !finish.textures?.paint ? this.material(group, undefined, { materialId }) : undefined;
  }

  private paintedTextures(): PaintTextures {
    const { pictures, onPictureProblem } = this.options;
    return (this.paintings ??= new PaintTextures(pictures, () => { this.renderDirty = true; }, (ref, why) => onPictureProblem?.(ref, why)));
  }

  /** A solid's shape, with any painting on its material laid on it. A Realistic view has every finish at its real size. */
  private surface(s: Solid, alike = false): THREE.BufferGeometry {
    const textures = this.finishOf(s)?.textures;
    const geometry = paintedSolid(s, textures);
    if (this.visualStyle === "realistic" && s.shape !== "mesh" && !textures?.paint) layPrimitiveAtRealSize(geometry);
    const cut = this.boardCut(s, alike);
    if (cut !== null && !s.mesh?.uvs) layBoards(geometry, cut);
    return geometry;
  }

  /**
   * Which cut of the wood a solid is, or null when it isn't made of boards.
   * There are few, so alike shapes still share most of their buffers. `alike`:
   * one cut for them all, where copies of a shape are drawn in one go. Walls and
   * floors have their finish laid over them, in one piece across their joints.
   */
  private boardCut(s: Solid, alike = false): number | null {
    if (this.visualStyle !== "realistic" || s.group === "wall" || s.group === "slab" || !cutFromBoards(this.finishOf(s))) return null;
    if (alike) return 0;
    let cut = boardCuts.get(s);
    if (cut === undefined) {
      let first = 0;
      for (let i = 0; i < s.elementId.length; i++) first += s.elementId.charCodeAt(i);
      this.solidsById.get(s.elementId)?.forEach((solid, i) => boardCuts.set(solid, (first + i) % CUTS));
      // One made for a moment, like a door leaf on the move, isn't in the list.
      cut = boardCuts.get(s) ?? first % CUTS;
      boardCuts.set(s, cut);
    }
    return cut;
  }

  /** How a solid's finish lies on its shape, as text: solids laid alike share buffers. */
  private layingOf(s: Solid, alike = false): string {
    const cut = this.boardCut(s, alike);
    return `${layingKey(this.finishOf(s)?.textures)}${cut === null ? "" : `cut${cut}`}`;
  }

  /**
   * One material per group, system colour, physical mode, and material id (so
   * instancing & wall batching still share materials). An add-on's material
   * resolves by id; a model's own project material (a catalog record) is read
   * from the drawn model and keyed by its definition too, so editing it redraws.
   */
  private material(group: RenderGroup, tint?: number, of: Finished = {}, depthM?: number): THREE.MeshStandardMaterial {
    const physical = this.visualStyle === "realistic";
    const { materialId } = of;
    const matDef = this.finishOf(of);
    const own = matDef && isProjectAssetRef(matDef.id) ? matDef : null;
    const key = `${group}:${tint ?? ""}:${materialId ?? ""}:${physical ? "p" : "s"}:${depthM ?? ""}${own ? `:${materialFingerprint(own)}` : ""}`;
    let entry = this.materials.get(key);
    if (!entry) {
      this.shadersAhead?.expect();
      const { color, roughness, metalness, opacity } = surfaceLook({ group, ...(tint !== undefined ? { tint } : {}) }, matDef, physical);
      const tie = tieOffset(group, this.coarseCorners);
      const mat = buildPbrMaterial({
        group,
        color,
        roughness,
        metalness,
        ...(opacity !== undefined ? { opacity } : {}),
        ...(matDef ? { matDef } : {}),
        ...(materialId ? { materialId } : {}),
        physical,
        ...(depthM !== undefined ? { depthM } : {}),
        doubleSide: group === "duct" || group === "duct_fitting" || group === "pipe" || group === "insulation",
        ...(tie ? { polygonOffset: tie } : {}),
        onTextureLoaded: () => {
          this.renderDirty = true;
          if (matDef?.textures?.tufts) this.tuftsDue = this.assetCapsDirty = true;
        },
        ...(matDef?.textures?.paint ? { paintings: this.paintedTextures() } : {}),
      });
      if (this.coarseCorners) drawAtTrueDepth(mat, group);
      entry = { group, material: mat, drawnIn: this.authoredDraw, ...(physical || tint !== undefined || matDef ? { tint: color } : {}) };
      this.styleMaterial(entry);
      this.materials.set(key, entry);
    }
    entry.drawnIn = this.authoredDraw;
    return entry.material;
  }

  /**
   * Dispose the materials the last authored draw did not use (an old color,
   * the other visual style), so their patterns can be released. Below the
   * pattern limit they stay, ready to draw again.
   */
  private releaseUndrawnMaterials() {
    if (!proceduralPatternsOverLimit() && !this.paintings?.overLimit()) return;
    for (const [key, { material, drawnIn }] of this.materials) {
      if (drawnIn === this.authoredDraw) continue;
      this.materials.delete(key);
      material.dispose();
    }
  }

  /**
   * How the model draws, as a drawing view sets it: wireframe (triangle
   * edges only), hidden line (white surfaces with their edges, so nearer
   * surfaces hide what is behind), shaded (colour, no edges) or shaded with
   * edges (the default). Linked models follow wireframe; their colours stay.
   */
  /** Applies new theme colors in place (selection, edges, backgrounds, axes, fixture symbols). */
  setColors(colors: Partial<ViewerColors>) {
    this.palette.apply(colors);
    this.cropOutline.setColor(this.palette.css("selectionOutline"));
    // Swap the arrows' mesh, keeping the group's position, scale and visibility.
    for (const child of [...this.origin.children]) {
      this.origin.remove(child);
      disposeObject(child);
      if (child instanceof THREE.Mesh && child.material instanceof THREE.Material) child.material.dispose();
    }
    for (const child of [...buildArrows(this.palette.axes).children]) this.origin.add(child);
    for (const child of [...this.originAxes.children]) {
      this.originAxes.remove(child);
      disposeObject(child);
    }
    for (const child of [...buildDepthAwareAxisLines(this.palette.axes).children]) this.originAxes.add(child);
    if (this.markerMaterials) {
      // Sprites keep their material; only the drawn symbol changes.
      const outline = this.palette.css("edges");
      const fills: [THREE.SpriteMaterial, string][] = [[this.markerMaterials.normal, "#f5c542"], [this.markerMaterials.selected, this.palette.css("selection")]];
      for (const [material, fill] of fills) {
        material.map?.dispose();
        material.map = markerTexture(fill, outline);
        material.needsUpdate = true;
      }
    }
  }

  get colors(): ViewerColors {
    return this.palette.colors;
  }

  private setWalkColliderVisible(object: THREE.Object3D, visible: boolean): boolean {
    if (object.visible === visible) return false;
    object.visible = visible;
    if (this.tufts?.covers(object)) this.tuftsDue = true;
    this.gameWalk?.invalidateColliders();
    return true;
  }

  setVisualStyle(style: ViewerVisualStyle) {
    this.applyStyle(style, false);
  }

  private applyStyle(style: ViewerVisualStyle, changingView: boolean) {
    // Whoever sets one during a walk keeps it afterwards.
    this.styleBeforeWalk = null;
    if (style === this.visualStyle) return;
    const wasRealistic = this.visualStyle === "realistic";
    const wasWire = this.visualStyle === "wireframe";
    this.restoreWalkBuffer();
    this.visualStyle = style;
    const nowRealistic = style === "realistic";
    for (const entry of this.materials.values()) this.styleMaterial(entry);
    for (const entry of this.toneMaterials.values()) this.styleToneMaterial(entry);
    this.palette.edge.visible = style === "hidden_line" || style === "shaded_edges";
    if (wasWire !== (style === "wireframe")) this.styleReferences(this.referenceRoot);
    const showVisualAssets = style !== "wireframe" && style !== "hidden_line";
    this.visualAssetRoot.visible = showVisualAssets;
    for (const fallbacks of this.visualFallbackMeshes.values()) {
      for (const obj of fallbacks) this.setWalkColliderVisible(obj, !showVisualAssets);
    }
    this.renderDirty = true;
    if (!changingView && wasRealistic !== nowRealistic && this.lastAuthored) {
      if (this.drewWalk !== this.drawsWalk && !this.walkChangesShape && !this.positionPreview && !this.focusSavedMaterials.size) {
        this.drawForWalk();
        // Files that replace grouped parts are independent of their plain collision bodies.
        if (nowRealistic && this.walkFiles.length) this.nearFiles?.set(this.walkFiles);
        else this.nearFiles?.clear();
        this.drawCadUnderlays();
      } else this.setAuthored(this.lastAuthored.accepted, this.lastAuthored.view);
    } else if (!changingView) this.syncCropCaps();
    this.syncRoomLamps();
    this.syncExposure();
    this.syncRealisticPipeline();
  }

  /**
   * Draw walks in this style, for a view whose own style nobody chose; null
   * walks in the view's own. A computer without the graphics for it, and draft
   * quality, keep the view's own too. Set before a walk starts.
   */
  setWalkVisualStyle(style: ViewerVisualStyle | null): void {
    this.walkVisualStyle = style;
  }

  private styleForWalk(): void {
    const style = this.walkVisualStyle;
    if (!style || style === this.visualStyle || this.renderQuality === "draft" || !this.deviceBudgets.realPictures) return;
    const own = this.visualStyle;
    this.setVisualStyle(style);
    this.styleBeforeWalk = own;
  }

  getVisualStyle(): ViewerVisualStyle {
    return this.visualStyle;
  }

  /** Apply a custom `RenderStyleDef` (from `viewer.render_style` or host) for realistic mode; `null` reverts to built-in `DEFAULT_REALISTIC_RENDER_STYLE`. */
  setRenderStyle(style: RenderStyleDef | null): void {
    this.realisticStyle = style;
    this.renderDirty = true;
    if (style?.progressiveStudio !== undefined) {
      this.progressiveStudioOn = Boolean(style.progressiveStudio);
    }
    this.syncRealisticPipeline();
  }

  getRenderStyle(): RenderStyleDef | null {
    return this.realisticStyle;
  }

  /** Select a pluggable `RenderBackend` registered via `registerRenderBackend(id, factory)`, or `null` for built-in realistic/studio backends. */
  setRenderBackend(backendId: string | null): void {
    if (this.customRenderBackendId === backendId) return;
    this.customRenderBackendId = backendId;
    this.renderDirty = true;
    this.syncRealisticPipeline();
  }

  /** Toggle progressive Halton-jittered multi-sample studio refinement while the camera rests in `"realistic"` style. */
  setProgressiveStudio(enabled: boolean): void {
    if (this.progressiveStudioOn === enabled) return;
    this.progressiveStudioOn = enabled;
    this.renderDirty = true;
    this.syncRealisticPipeline();
  }

  progressiveStudio(): boolean {
    return this.progressiveStudioOn;
  }

  /** Current progressive accumulation status (`samples`, `targetSamples`, `converged`). */
  renderProgress(): RenderBackendProgress {
    return this.activeBackend?.progress() ?? { samples: 0, targetSamples: 0, converged: true };
  }

  /** Export the live 3D model (native geometry + mounted visual GLB assets) to a clean binary `.glb` for Blender / Unreal Engine / USD pipelines. */
  async exportGlb(): Promise<Uint8Array> {
    const mod = await this.loadRealisticModule();
    this.finishDrawing();
    for (const draw of this.bareDraws) draw.outline();
    this.bareDraws = [];
    if (this.tuftsDue) this.dressTufts(this.camera());
    return mod.exportThreeSceneToGlb(this.scene, { tufts: this.tufts });
  }

  /** Apply an interpolated camera pose (eyeMm, targetMm, fovDeg, and optional atmosphere) immediately for flythrough preview. */
  async previewCameraPose(pose: SampledCameraPose): Promise<void> {
    if (this.disposed) return;
    if (this.mode !== "3d") this.setMode("3d");
    const cam: View3dCamera = {
      eye: pose.eyeMm,
      target: pose.targetMm,
      up: { x: 0, y: 0, z: 1 },
      fovDeg: pose.fovDeg,
      orthoHeightMm: cameraPoseHeightMm(pose),
    };
    await this.setCamera3d(cam, false);
    if (pose.atmosphere) {
      this.setAtmosphere(atmosphereStateFromView(pose.atmosphere));
    }
    this.renderDirty = true;
  }

  /** A PNG of the live walk, including open cutaways. Draw optional dimensions in canvas-local CSS pixels. */
  async captureWalkPhoto(overlay?: (ctx: CanvasRenderingContext2D) => void): Promise<Blob> {
    if (!this.gameWalkOn || this.paused || this.disposed || this.contextLost || this.captures) {
      throw new Error("Wait for the walk to be visible and try again.");
    }
    // WebGL clears the buffer after presenting it. Draw and copy in one turn,
    // before a key release can close the window or the walker can take a step.
    this.captures++;
    try {
      this.behind.place(this.perspective, undefined, this.renderer.clippingPlanes);
      if (!this.renderInteractive(this.perspective, true, this.hasRealisticFrame())) {
        throw new Error("The view is still loading. Try the photo again in a moment.");
      }
      const frame = this.renderer.domElement;
      let photo = frame;
      if (overlay) {
        photo = document.createElement("canvas");
        photo.width = frame.width;
        photo.height = frame.height;
        const ctx = photo.getContext("2d");
        if (!ctx) throw new Error("Could not draw the measurement on the photo.");
        ctx.drawImage(frame, 0, 0);
        const { width, height } = this.size();
        ctx.scale(photo.width / width, photo.height / height);
        overlay(ctx);
      }
      return encodeRasterCanvas(photo, "png", { live: true }).then(({ blob }) => blob);
    } finally {
      this.behind.restore(this.perspective);
      this.captures--;
      this.walkDetail?.rest();
    }
  }

  /**
   * Render and encode a deterministic high-resolution still image (PNG, JPEG, WebP, or 16-bit HDR EXR)
   * using either realtime PBR or progressive studio/path-traced multi-sample accumulation.
   */
  async captureStill(
    spec: Partial<StillRenderSpec>,
    opts?: { readonly onProgress?: (p: StillCaptureProgress) => void; readonly signal?: AbortSignal },
  ): Promise<StillCaptureResult> {
    const mod = await this.loadRealisticModule();
    if (!this.realisticStyle) {
      this.realisticStyle = mod.DEFAULT_REALISTIC_RENDER_STYLE;
    }
    const prevStyle = this.visualStyle;
    const prevMode = this.mode;
    const prevAtmosphere = this.atmosphere;
    if (this.mode !== "3d") this.setMode("3d");
    if (this.visualStyle !== "realistic") this.setVisualStyle("realistic");
    this.finishDrawing();
    await picturesSettled();

    const applyBackendAsync = async (backendId: string | null) => {
      const targetId = backendId ?? "viewer.realistic";
      if (targetId === "viewer.pathtracer") {
        await this.loadPathTracerModule();
      }
      this.customRenderBackendId = backendId;
      this.activeBackend?.dispose();
      const factory = renderBackendFactory(targetId);
      this.activeBackend = factory
        ? factory(this.renderer, this.scene)
        : targetId === "viewer.studio"
          ? new mod.StudioAccumulationBackend(this.renderer, this.scene)
          : new mod.RealisticPostProcessBackend(this.renderer, this.scene);
      this.activeBackendId = targetId;
      const { width, height } = this.size();
      this.activeBackend.resize(width, height, this.renderer.getPixelRatio());
    };

    this.restoreWalkBuffer();
    this.captures++;
    try {
      await patternsPainted();
      return await captureViewerStill(
        {
          renderer: this.renderer,
          scene: this.scene,
          camera: this.camera(),
          getSize: () => {
            const { width, height } = this.size();
            return { width, height, pixelRatio: this.renderer.getPixelRatio() };
          },
          setSize: (width, height, pixelRatio = 1) => {
            this.renderer.setPixelRatio(pixelRatio);
            this.renderer.setSize(width, height, false);
            const cam = this.camera();
            if (cam instanceof THREE.PerspectiveCamera) {
              cam.aspect = width / Math.max(1, height);
              cam.updateProjectionMatrix();
            }
            this.activeBackend?.resize(width, height, pixelRatio);
          },
          renderSingleFrame: (frameOpts) => {
            const cam = this.camera();
            const sz = this.renderer.getSize(new THREE.Vector2());
            const style = this.resolveEffectiveRealisticStyle(this.realisticStyle ?? mod.DEFAULT_REALISTIC_RENDER_STYLE);
            this.aimLights(cam, true, true);
            this.renderScene(cam, { width: sz.x, height: sz.y, style, quality: "high", dirty: frameOpts?.dirty ?? false });
          },
          getBackendId: () => this.customRenderBackendId,
          applyBackend: applyBackendAsync,
          setBackendTargetSamples: (samples) => {
            const b = this.activeBackend as { setTargetSamples?: (n: number) => void } | null;
            b?.setTargetSamples?.(samples);
          },
          resetAccumulation: () => {
            this.activeBackend?.resetAccumulation();
          },
          getCameraPose: () => {
            const c = this.camera3dState();
            return c ? { eyeMm: c.eye, targetMm: c.target, fovDeg: c.fovDeg } : null;
          },
          applyCameraPose: async (pose) => {
            const cur = this.camera3dState();
            await this.setCamera3d(
              {
                eye: pose.eyeMm,
                target: pose.targetMm,
                up: { x: 0, y: 0, z: 1 },
                fovDeg: pose.fovDeg ?? cur?.fovDeg ?? 45,
                orthoHeightMm: cur?.orthoHeightMm ?? 12_000,
              },
              false,
            );
          },
          getAtmosphere: () => viewAtmosphereFromState(this.atmosphere),
          applyAtmosphere: (atm: ViewAtmosphere | undefined) => {
            if (atm) this.setAtmosphere(atmosphereStateFromView(atm));
          },
        },
        spec,
        opts,
      );
    } finally {
      this.captures--;
      this.setAtmosphere(prevAtmosphere);
      if (prevStyle !== this.visualStyle) this.setVisualStyle(prevStyle);
      if (prevMode !== this.mode) this.setMode(prevMode);
      const { width, height } = this.size();
      this.renderer.setSize(width, height, false);
      this.activeBackend?.resize(width, height, this.renderer.getPixelRatio());
      this.renderDirty = true;
    }
  }

  /** Record a smooth multi-keyframe camera flythrough as WebM video or PNG frame sequence. */
  async recordFlythrough(
    path: CameraPath,
    opts?: {
      readonly mode?: "auto" | "video" | "frames";
      readonly width?: number;
      readonly height?: number;
      readonly onProgress?: (p: FlythroughProgress) => void;
      readonly signal?: AbortSignal;
      /** PNG frames mode: take each frame as it renders instead of keeping all of them in the result. */
      readonly onFrame?: (frame: FlythroughFrame) => void | Promise<void>;
    },
  ): Promise<FlythroughResult> {
    return this.withFlythroughHost((host) => recordCameraFlythrough(host, path, opts));
  }

  /**
   * Record a saved presentation flythrough (`ViewProps.flythrough`): camera
   * moves and holds, captions and title cards burned into every frame, and the
   * soundtrack mixed into the WebM when it loads (`soundtrackProblem` says why not).
   */
  async recordFlythroughStoryboard(
    flythrough: Flythrough,
    opts?: {
      readonly mode?: "auto" | "video" | "frames";
      readonly width?: number;
      readonly height?: number;
      readonly onProgress?: (p: FlythroughProgress) => void;
      readonly signal?: AbortSignal;
      readonly soundtrackBaseUrl?: string;
      readonly reducedMotion?: boolean;
      /** PNG frames mode: take each frame as it renders instead of keeping all of them in the result. */
      readonly onFrame?: (frame: FlythroughFrame) => void | Promise<void>;
    },
  ): Promise<FlythroughStoryboardResult> {
    return this.withFlythroughHost((host) => recordFlythroughStoryboard(host, flythrough, opts));
  }

  private async withFlythroughHost<T>(record: (host: FlythroughHost) => Promise<T>): Promise<T> {
    this.finishDrawing();
    const prevAtmosphere = this.atmosphere;
    const prevMode = this.mode;
    if (this.mode !== "3d") this.setMode("3d");
    this.restoreWalkBuffer();
    this.captures++;
    try {
      await picturesSettled();
      return await record(
        {
          getCanvas: () => this.renderer.domElement,
          getSize: () => {
            const { width, height } = this.size();
            return { width, height, pixelRatio: this.renderer.getPixelRatio() };
          },
          setSize: (width, height, pixelRatio) => {
            if (pixelRatio !== undefined) this.renderer.setPixelRatio(pixelRatio);
            this.renderer.setSize(width, height, false);
            const cam = this.camera();
            if (cam instanceof THREE.PerspectiveCamera) {
              cam.aspect = width / Math.max(1, height);
              cam.updateProjectionMatrix();
            }
            this.activeBackend?.resize(width, height, this.renderer.getPixelRatio());
          },
          getCameraPose: () => {
            const c = this.camera3dState();
            return c ? { eyeMm: c.eye, targetMm: c.target, fovDeg: c.fovDeg } : null;
          },
          applyCameraPose: async (pose) => {
            await this.previewCameraPose(pose);
          },
          getAtmosphere: () => viewAtmosphereFromState(this.atmosphere),
          applyAtmosphere: (atm) => {
            if (atm) this.setAtmosphere(atmosphereStateFromView(atm));
          },
          getVisualStyle: () => this.visualStyle,
          applyVisualStyle: (style) => {
            if (style) this.setVisualStyle(style);
          },
          getCropBox: () => this.getCropBoxState(),
          applyCropBox: (box, cropOpts) => {
            this.setCropBox(box, cropOpts ?? { crop: Boolean(box), show: false });
          },
          renderFrame: () => {
            const cam = this.camera();
            const sz = this.renderer.getSize(new THREE.Vector2());
            if (this.mode === "3d" && this.visualStyle === "realistic" && this.activeBackend && this.realisticStyle) {
              this.aimLights(cam, true, true);
              this.renderScene(cam, { width: sz.x, height: sz.y, style: this.resolveEffectiveRealisticStyle(this.realisticStyle), quality: this.renderQuality, dirty: true });
              return;
            }
            this.renderScene(cam, null);
          },
        },
      );
    } finally {
      this.captures--;
      this.setAtmosphere(prevAtmosphere);
      if (prevMode !== this.mode) this.setMode(prevMode);
      const { width, height } = this.size();
      this.renderer.setSize(width, height, false);
      this.activeBackend?.resize(width, height, this.renderer.getPixelRatio());
      this.renderDirty = true;
    }
  }

  /**
   * Bring the lamps and the sun's shadows to this camera, before any picture is
   * drawn from it: a frame, a still or a video. Shadow maps are drawn only when
   * asked, so this asks when the camera has left what they cover. `whole`: for
   * a picture that is kept, with nothing left for later.
   */
  private aimLights(cam: THREE.Camera, sunCascades: boolean, whole = false): void {
    this.lookNear(cam, whole);
    this.dressTufts(cam);
    if (this.mode !== "3d" || !this.lightingController) return this.roomLight?.light(cam.position, null);
    const shaded = sunCascades || this.gameWalkOn;
    if (shaded !== this.batchesShaded) this.shadeAllBatches(shaded);
    if (this.gameWalkOn) cam.getWorldDirection(this.lightFocusScratch).multiplyScalar(4).add(cam.position);
    else this.controls.getTarget(this.lightFocusScratch);
    const lamps = this.lightingController.updateCameraFocus(cam, this.lightFocusScratch, this.gameWalkOn);
    const sun = sunCascades && this.sunCsm?.isActive() === true && this.sunCsm.update();
    if (lamps || sun) this.renderer.shadowMap.needsUpdate = true;
    this.roomLight?.light(cam.position, this.lightingController.roomsLit(), whole);
  }

  /** Whether the sun's shadows go with what moves: only where cascades draw them, a few at a time. */
  private shadowsFollow(): boolean {
    return this.mode === "3d" && this.visualStyle === "realistic" && this.sunCsm?.isActive() === true;
  }

  /** One frame of a walk: people stand in the sun, and shadows keep up with them and with what they drive. */
  private followWithShadows(seconds: number, moved: boolean): void {
    const sun = this.shadowsFollow() ? this.sunCsm : null;
    const walked = this.together?.castNear(this.perspective.position, sun ? (material) => sun.setupMaterial(material) : null) ?? false;
    if (!sun) return;
    const maps = this.shadowPace.step(seconds, moved || walked);
    if (maps === 0) return;
    sun.refresh(maps);
    this.renderDirty = true;
  }

  private fileHost(): FileHost {
    return {
      load: async (asset) => {
        const mod = await this.loadVisualAssetModule();
        if (this.disposed) return null;
        const scene = await this.ensureVisualAssetManager(mod).file(asset);
        return scene && mod.meshesOfFile(scene);
      },
      source: (asset) => lookSource(asset, this.options?.visualFiles),
      look: (mesh, { id, asset, wears }) => {
        const group = this.solidsById.get(id)?.[0]?.group ?? "generic";
        return mesh.look(asset.scale ?? 1, wears === undefined ? undefined : this.assetFinish(group, wears), (finish) => this.assetFinish(group, finish));
      },
      cover: (id, covered) => {
        const pieces = this.piecesByElement.get(id);
        if (covered && (!pieces || this.waiting?.has(id) || this.nativeEntriesByElement.has(id))) return false;
        for (const { batch, piece } of pieces ?? []) batch.cover(piece, covered);
        return true;
      },
      ready: (meshes) => this.fileReady(meshes),
      moved: (mesh) => { if (this.tufts?.covers(mesh)) this.tuftsDue = true; },
      redraw: () => { this.renderDirty = true; },
    };
  }

  /** Show the 3D files of what is near. A picture that is kept shows plain bodies: it can't depend on what has loaded, or on where someone was before. */
  private lookNear(cam: THREE.Camera, whole: boolean): void {
    const { nearFiles } = this;
    if (!nearFiles) return;
    const was = nearFiles.size;
    if (whole || this.mode !== "3d" || this.visualStyle !== "realistic" || this.focusSavedMaterials.size > 0 || this.cropCaps) nearFiles.clear();
    else if (!nearFiles.look(cam.position, within(FILE_MS))) return;
    if (was === 0 && nearFiles.size === 0) return;
    this.activeBackend?.resetAccumulation();
    this.invalidateShadows();
  }

  /** Whether files that just came can be drawn without a stop. The first time starts on their shaders. */
  private fileReady(meshes: readonly THREE.InstancedMesh[]): boolean {
    const { renderer, perspective } = this;
    return this.fileShaders.has(meshes[0] ?? meshes, () => shadersOf(renderer), () => {
      const { width, height } = this.size();
      const show = (shown: boolean) => { for (const mesh of meshes) mesh.visible = shown; };
      this.patchSceneMaterialsForCsm();
      show(true);
      this.walkLightInFrame(this.gameWalkOn, perspective);
      this.buildPicture(perspective, this.activeBackend ? this.backendFrame(perspective, width, height, false, this.walkDetail.shown) : null);
      this.walkLightInFrame(false, perspective);
      show(false);
    }, within(SHADERS_MS));
  }

  /** Cover what became due since the last picture, and choose how finely each body is drawn from here. */
  private dressTufts(cam: THREE.Camera): void {
    if (this.tuftsDue && this.tufts) {
      this.tuftsDue = false;
      const grown = this.mode === "3d" && this.visualStyle === "realistic" && this.focusSavedMaterials.size === 0 && [...this.materials.values()].some(({ material }) => growsTufts(material));
      if (this.tufts.sync(grown ? [this.nativeRoot, this.visualAssetRoot, ...(this.nearFiles ? [this.nearFiles.group] : []), this.siteContextRenderer.group, this.positionPreviewRoot] : [])) {
        this.shadersAhead.expect();
        this.patchSceneMaterialsForCsm();
        this.activeBackend?.resetAccumulation();
        this.invalidateShadows();
      }
    }
    if (this.tufts?.look(cam.position)) this.activeBackend?.resetAccumulation();
  }

  /** Grows with the batches, once at each change (`shadeBatch`). */
  private shadeAllBatches(shaded: boolean): void {
    this.batchesShaded = shaded;
    for (const { object } of this.nativeEntries) if (object instanceof SolidBatch) shadeBatch(object, shaded);
    this.invalidateShadows();
  }

  private loadRealisticModule(): Promise<typeof import("./realistic-pipeline")> {
    if (!this.realisticModulePromise) {
      this.realisticModulePromise = import("./realistic-pipeline").catch((err: unknown) => {
        // Kept, one dropped download would fail every later export and render until a reload.
        this.realisticModulePromise = null;
        throw err;
      });
    }
    return this.realisticModulePromise;
  }

  private loadPathTracerModule(): Promise<typeof import("./pathtracer-backend")> {
    if (!this.pathTracerModulePromise) {
      this.pathTracerModulePromise = import("./pathtracer-backend");
    }
    return this.pathTracerModulePromise;
  }

  private ensureVisualAssetManager(mod: typeof import("./visual-assets")): VisualAssetManager {
    if (!this.visualAssetManager) {
      this.visualAssetManager = new mod.VisualAssetManager(undefined, undefined, this.options.visualFiles);
      this.visualAssetManager.configureDecoders(this.renderer, this.options.visualAssetDecoderConfig);
      this.siteContextRenderer?.setAssetManager(this.visualAssetManager);
    }
    return this.visualAssetManager;
  }

  private loadVisualAssetModule(): Promise<typeof import("./visual-assets")> {
    if (!this.visualAssetModulePromise) {
      this.visualAssetModulePromise = import("./visual-assets");
    }
    return this.visualAssetModulePromise;
  }

  /**
   * The one place the viewer turns the single sun's shadow on or off. While
   * cascaded shadow maps carry the sun, only the cascade lights may cast
   * directional shadows (three's CSM shader sizes `CSM_cascades` by the
   * cascade count), so the sun stays shadowless until CSM lets go of it.
   */
  private setSunCastShadow(on: boolean): void {
    if (!this.sunLight) return;
    this.sunLight.castShadow = on && !(this.sunCsm?.isActive() ?? false);
  }

  private patchSceneMaterialsForCsm(): void {
    const csm = this.sunCsm;
    if (!csm || !csm.isActive()) return;
    for (const entry of this.materials.values()) csm.setupMaterial(entry.material);
    if (this.walkUse) csm.setupMaterial(this.walkUse.hands.material);
    this.visualAssetRoot.traverse((obj) => {
      if (!isMesh(obj)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) csm.setupMaterial(m);
    });
    for (const root of [this.siteContextRenderer?.group, this.tufts?.group, this.nearFiles?.group, this.surfaceDecalRenderer?.group]) {
      root?.traverse((obj) => {
        if (!isMesh(obj)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) csm.setupMaterial(m);
      });
    }
  }

  private resolveEffectiveRealisticStyle(base: RenderStyleDef): RenderStyleDef {
    const atm = this.litBy();
    let environment = base.environment;
    let environmentMapUri = base.environmentMapUri;
    if (atm.hdriMode === "auto") {
      environment = "sky";
      environmentMapUri = undefined;
    } else if (atm.hdriMode === "studio") {
      environment = "hdri";
      environmentMapUri = "preset:studio";
    } else if (atm.hdriMode === "overcast") {
      environment = "hdri";
      environmentMapUri = "preset:overcast";
    } else if (atm.hdriMode === "golden_hour") {
      environment = "hdri";
      environmentMapUri = "preset:golden_hour";
    } else if (atm.hdriMode === "custom" && atm.hdriUri) {
      environment = "hdri";
      environmentMapUri = atm.hdriUri;
    }
    return {
      ...base,
      environment,
      environmentMapUri,
      ...(atm.hdriMode !== "auto" || atm.hdriIntensity !== 1 ? { environmentIntensity: atm.hdriIntensity } : {}),
      ...(atm.hdriRotationDeg !== 0 ? { environmentRotationDeg: atm.hdriRotationDeg } : {}),
      environmentAsBackground: atm.hdriAsBackground,
      shadows: {
        ...base.shadows,
        maxSpotShadows: atm.interiorSpotShadows === false ? 0 : (base.shadows?.maxSpotShadows ?? (this.renderQuality === "high" ? 3 : 2)),
      },
    };
  }

  /** Mode gates the parent groups. Each site layer keeps its own visibility choice. */
  private sync3dLayerVisibility(): void {
    const show = this.mode === "3d";
    this.tuftsDue = true;
    if (this.siteContextRenderer) this.siteContextRenderer.group.visible = show;
    if (this.surfaceDecalRenderer) this.surfaceDecalRenderer.group.visible = show;
    if (this.planarReflectionController) this.planarReflectionController.group.visible = show;
  }

  /** A style may have changed away and back while its module was loading. Only prepare the latest request. */
  private pipelineRequest?: object;

  private syncRealisticPipeline(): void {
    const request = {};
    this.pipelineRequest = request;
    const active = this.mode === "3d" && this.visualStyle === "realistic" && !this.disposed;
    this.sync3dLayerVisibility();
    this.lightingController?.setRealPicture(active);
    if (!active) {
      const hadCsm = this.sunCsm?.isActive() ?? false;
      if (this.sunCsm) {
        this.sunCsm.dispose();
        this.sunCsm = null;
      }
      this.lightingController?.setSunDrivenByCsm(false);
      if (this.physicalSky || hadCsm) {
        this.physicalSky?.hide();
        this.applyCurrentAtmosphereLighting();
      }
      this.lightingController?.setRealisticOptions({ maxSpotShadows: 0, iesProjection: false, directionalShadowCount: 1 });
      this.activeBackend?.resetAccumulation();
      return;
    }
    // Drawn without it, every shader would be built for the screen first and then again for the backend.
    if (!this.activeBackend) this.shadersAhead?.expect();
    void this.loadRealisticModule().then(async (mod) => {
      if (this.pipelineRequest !== request || this.disposed || this.mode !== "3d" || this.visualStyle !== "realistic") return;
      if (!this.realisticStyle) {
        this.realisticStyle = mod.DEFAULT_REALISTIC_RENDER_STYLE;
      }
      const style = this.resolveEffectiveRealisticStyle(this.realisticStyle);
      const desiredId = this.customRenderBackendId ?? (this.progressiveStudioOn || style.progressiveStudio ? "viewer.studio" : "viewer.realistic");
      if (desiredId === "viewer.pathtracer" && !renderBackendFactory(desiredId)) {
        await this.loadPathTracerModule();
        if (this.pipelineRequest !== request || this.disposed || this.mode !== "3d" || this.visualStyle !== "realistic") return;
      }
      if (this.activeBackendId !== desiredId || !this.activeBackend) {
        this.activeBackend?.dispose();
        const factory = renderBackendFactory(desiredId);
        this.activeBackend = factory
          ? factory(this.renderer, this.scene)
          : desiredId === "viewer.studio"
            ? new mod.StudioAccumulationBackend(this.renderer, this.scene)
            : new mod.RealisticPostProcessBackend(this.renderer, this.scene);
        this.activeBackendId = desiredId;
        const { width, height } = this.size();
        this.activeBackend.resize(width, height, this.renderer.getPixelRatio());
        this.shadersAhead?.expect();
      }
      if (!this.physicalSky) {
        this.physicalSky = new mod.PhysicalSkyController();
      }
      const cfg = this.lightingController?.getConfig() ?? SCENE_LIGHTING_PRESETS.noon;
      this.physicalSky.sync(this.renderer, this.scene, cfg, style, () => {
        if (this.disposed) return;
        this.activeBackend?.resetAccumulation();
        this.renderDirty = true;
      });

      const maxTextures = this.renderer.capabilities?.maxTextures ?? 16;
      const siteScale = this.depthProfile?.mode === "site-scale";
      const csmCfg = mod.resolveCsmConfig({
        enabled: style.shadows?.csm !== false && this.shadowsEnabled && cfg.sunShadows && cfg.sunIntensity > 0.05,
        cascades: style.shadows?.csmCascades,
        maxFarM: style.shadows?.csmMaxFarM,
        quality: this.renderQuality,
        isPerspective: this.projection === "perspective",
        maxTextures,
        siteScale,
        siteRadiusM: this.depthProfile?.sceneRadiusM ?? 0,
      });

      let csmActive = false;
      if (csmCfg.active) {
        if (!this.sunCsm) this.sunCsm = new mod.SunCsmController();
        const az = (cfg.sunAzimuthDeg * Math.PI) / 180;
        const el = (Math.max(4, Math.min(85, cfg.sunElevationDeg)) * Math.PI) / 180;
        const horiz = Math.cos(el);
        this.csmSunDirScratch.set(Math.cos(az) * horiz, Math.sin(el), Math.sin(az) * horiz).normalize();
        csmActive = this.sunCsm.sync({
          scene: this.scene,
          camera: this.perspective,
          sunDirection: this.csmSunDirScratch,
          sunColorHex: cfg.sunColorHex,
          sunIntensity: cfg.sunIntensity,
          cascades: csmCfg.cascades,
          maxFarM: csmCfg.maxFarM,
          shadowMapSize: csmCfg.shadowMapSize,
          enabled: true,
          siteScale,
          replacesLights: this.sunLight ? [this.sunLight] : [],
        });
        // The cascades carry the sun: no re-apply may give the single sun its shadow back.
        this.lightingController?.setSunDrivenByCsm(csmActive);
        if (csmActive) {
          this.patchSceneMaterialsForCsm();
        }
      } else if (this.sunCsm) {
        this.sunCsm.dispose();
        this.sunCsm = null;
        this.lightingController?.setSunDrivenByCsm(false);
        if (this.sunLight) {
          this.sunLight.intensity = cfg.sunIntensity;
          this.sunLight.castShadow = this.shadowsEnabled && cfg.sunShadows && this.renderQuality !== "draft";
        }
      }

      this.lightingController?.setRealisticOptions({
        // One holds the map of the rooms.
        maxTextures: maxTextures - 1,
        directionalShadowCount: csmActive ? (this.sunCsm?.cascadeCount() ?? csmCfg.cascades) : 1,
        maxSpotShadows: this.renderQuality === "draft" ? 0 : (style.shadows?.maxSpotShadows ?? (this.renderQuality === "high" ? 3 : 2)),
        iesProjection: style.shadows?.iesProjection ?? true,
        maxIesSpotMaps: this.renderQuality === "draft" ? 0 : 2,
      });
      this.activeBackend.resetAccumulation();
      this.renderDirty = true;
    }).catch((err: unknown) => {
      if (this.pipelineRequest !== request || this.disposed) return;
      console.error("[ModelViewer3D] failed to initialize realistic pipeline", err);
      this.shadersAhead.stop();
    });
  }

  private styleMaterial(entry: { group: RenderGroup; tint?: number; material: THREE.MeshStandardMaterial }) {
    const m = entry.material;
    m.wireframe = this.visualStyle === "wireframe";
    const surfaceColor = typeof m.userData.surfaceColor === "number" ? m.userData.surfaceColor : undefined;
    const mapTint: unknown = m.userData.mapTint;
    if (this.visualStyle !== "hidden_line" && m.map && Array.isArray(mapTint)) m.color.fromArray(mapTint);
    else m.color.set(this.visualStyle === "hidden_line" || m.map ? 0xffffff : (surfaceColor ?? entry.tint ?? surfaceGroupLook(entry.group).color));
  }

  private styleReferences(root: THREE.Object3D) {
    const wire = this.visualStyle === "wireframe";
    root.traverse((o) => {
      if (!isMesh(o)) return;
      for (const mat of Array.isArray(o.material) ? o.material : [o.material]) {
        if ("wireframe" in mat && typeof mat.wireframe === "boolean" && mat.wireframe !== wire) {
          mat.wireframe = wire;
          mat.needsUpdate = true;
        }
      }
    });
  }

  /** Put what is to be drawn in the scene. What stands there and would come out the same stays, with everything of it in sight again. */
  private redrawNative(draws: readonly Draw<NativeEntry>[]): void {
    this.waiting?.clear();
    const entries = this.keptDraws.redraw(draws, (gone, kept) => {
      const shared = new Set<THREE.BufferGeometry>();
      for (const { object, batch } of kept) {
        object.visible = true;
        if (batch) for (const held of [batch.index, batch.outline?.geometry.getAttribute("position")]) if (held instanceof THREE.BufferAttribute) showStretches(held);
        if (object instanceof SolidBatch) object.showAll();
        else object.traverse((child) => { if (isMesh(child) || isLineSegments(child)) shared.add(child.geometry); });
      }
      for (const { object } of gone) disposeObject(object, shared);
      this.nativeRoot.clear();
    }, (fresh) => this.standFor(fresh));
    this.walkDistance?.dispose();
    this.walkDistance = undefined;
    this.nativeEntries = entries;
    this.batchGrid = this.solidGrid = null;
    this.bareDraws = [];
    this.nativeEntriesByElement.clear();
    this.piecesByElement.clear();
    for (const entry of entries) {
      this.nativeRoot.add(entry.object);
      if (entry.object instanceof StandIn) {
        entry.slot = this.nativeRoot.children.length - 1;
        this.waiting.add(entry.object, entry.solids);
      } else this.listDraw(entry);
    }
  }

  /** Have all that draws an element, with its lines where they show, before it is read or taken out. */
  private wholeDrawing(id: ElementId): void {
    this.waiting?.need(id);
    if (this.palette?.edge.visible) for (const { lines } of this.nativeEntriesByElement.get(id) ?? []) lines?.outline();
  }

  private listDraw(entry: NativeEntry): void {
    const { object, batch, solids, elementId, lines } = entry;
    if (lines?.bare) this.bareDraws.push(lines);
    if (batch) for (const id of batch.owners) listed(this.nativeEntriesByElement, id, entry);
    else if (object instanceof SolidBatch) {
      solids.forEach((solid, piece) => { listed(this.piecesByElement, solid.elementId, { batch: object, piece }); });
      this.nearFiles?.again();
    }
    else listed(this.nativeEntriesByElement, elementId, entry);
  }

  /**
   * What can come after the picture: draws of elements that weren't in sight, all but the nearest few. An edit, and
   * another look for what is there, come at once, so nothing goes away to come back. Grows with what is new.
   */
  private standFor(fresh: readonly Draw<NativeEntry>[]): ReadonlyMap<Draw<NativeEntry>, NativeEntry> {
    const later = new Map<Draw<NativeEntry>, NativeEntry>();
    if (!this.waiting || fresh.reduce((sum, { solids }) => sum + trianglesOf(solids), 0) <= MADE_AT_ONCE) return later;
    const inSight = new Set(this.nativeEntries.flatMap(({ object, solids }) => (object instanceof StandIn ? [] : solids.map(({ elementId }) => elementId))));
    const eye = this.camera().getWorldPosition(new THREE.Vector3());
    const unseen = fresh.filter(({ solids }) => !solids.some(({ elementId }) => inSight.has(elementId)))
      .map((draw) => ({ draw, bounds: boundsOf(draw.solids) }))
      // Without a place it can't say who is near.
      .filter(({ bounds }) => Number.isFinite(bounds.min.lengthSq() + bounds.max.lengthSq()))
      .map(({ draw, bounds }) => ({ draw, bounds, away: bounds.distanceToPoint(eye) })).sort((a, b) => a.away - b.away);
    let made = 0;
    for (const { draw, bounds } of unseen) {
      if (made < MADE_AT_ONCE) {
        made += trianglesOf(draw.solids);
        continue;
      }
      const [first] = draw.solids;
      if (!first) continue;
      const pieces = draw.many === "pieces";
      const standIn: StandIn = new StandIn(bounds, sampleOf(draw.material, pieces, !pieces || this.batchesShaded || first.shape === "mesh"), () => this.takePlace(standIn, entry, draw));
      const entry: NativeEntry = { object: standIn, elementId: first.elementId, solids: draw.solids, joined: draw.many === "joined" };
      later.set(draw, entry);
    }
    return later;
  }

  /** Make a draw and put it where its stand-in was. */
  private takePlace(standIn: StandIn, entry: NativeEntry, draw: Draw<NativeEntry>): THREE.Object3D {
    const { object } = Object.assign(entry, draw.make());
    if (isMesh(standIn.sample) && !Array.isArray(standIn.sample.material)) this.showSurface(entry, standIn.sample.material);
    this.waiting.arrived(standIn);
    const { children } = this.nativeRoot;
    const at = entry.slot;
    // One that has gone meanwhile leaves nothing to stand for.
    if (at === undefined || children[at] !== standIn) return object;
    children[at] = object;
    object.parent = this.nativeRoot;
    standIn.parent = null;
    object.updateMatrixWorld(true);
    this.listDraw(entry);
    if (growsTufts(draw.material)) this.tuftsDue = true;
    if (!this.waiting.size) this.drawingWhole();
    return object;
  }

  /** The last of it was made: what looks at the whole drawing can. */
  private drawingWhole(): void {
    this.planarReflectionController?.syncFromRoot(this.nativeRoot);
    this.syncCropCaps();
    this.invalidateShadows();
    this.renderDirty = true;
  }

  /** One solid on its own. */
  private soloDraw(s: Solid, material: THREE.Material, outline: boolean, dashed: boolean, meshes: DrawMeshes, modeled: boolean): Draw<NativeEntry> {
    const view = this.lastAuthored?.view, el = view?.elements[s.elementId];
    const uv = el && view ? resolveElementMaterialUvTransform(view, el) : null;
    // A mirror and a detailed model keep something of their own beside the solid, so these are always drawn again.
    const once = modeled || hasPlanarReflectionFlag(material) || (el && view && resolveElementPlanarReflection(view, el).enabled);
    const look = [outline, dashed, this.layingOf(s), uv && !isIdentityMaterialUvTransform(uv) ? JSON.stringify(uv) : "", el?.kind === "ceiling" ? JSON.stringify(el.grid ?? "") : "", once ? this.authoredDraw : ""].join("|");
    return { solids: [s], material, look, make: () => this.drawSolid(s, material, outline, dashed, meshes) };
  }

  private drawSolid(s: Solid, material: THREE.Material, outline: boolean, dashedEdges: boolean, meshes: DrawMeshes): NativeEntry {
    const modelEl = this.lastAuthored?.view.elements[s.elementId];
    const uv = modelEl && this.lastAuthored ? resolveElementMaterialUvTransform(this.lastAuthored.view, modelEl) : undefined;
    // Grid UVs depend on placement and transformed textures are edited in place.
    const shared = s.shape === "mesh" && s.mesh && modelEl?.kind !== "ceiling" && (!uv || isIdentityMaterialUvTransform(uv))
      ? meshes.body(s.mesh, () => this.surface(s), this.layingOf(s))
      : undefined;
    const geometry = shared ?? this.surface(s);
    if (modelEl?.kind === "ceiling") {
      const grid = modelEl.grid ?? { spacingXMm: 1219.2, spacingYMm: 609.6 };
      // Mesh vertices are local to `s.center` (Three.js metres where kernelX = x*1000, kernelY = -z*1000);
      // convert the kernel world grid origin into mesh-local mm so 3D tile joints match the RCP and snapped devices.
      const localOrigin = {
        x: (grid.origin?.x ?? 0) - s.center[0] * 1000,
        y: (grid.origin?.y ?? 0) + s.center[2] * 1000,
      };
      applyCeilingGridUVs(geometry, { ...grid, origin: localOrigin });
    } else {
      ensureBoxUVs(geometry);
    }
    if (uv && !isIdentityMaterialUvTransform(uv)) applyMaterialUvTransform(geometry, uv);
    const mesh = new THREE.Mesh(geometry, material);
    if (modelEl?.kind !== "ceiling") this.keepWalkUvs(mesh, s, material);
    mesh.castShadow = castsShadow(s.group);
    mesh.receiveShadow = true;
    placeSolid(mesh, s);
    mesh.userData.elementId = s.elementId;
    if (s.materialId !== undefined) mesh.userData.materialId = s.materialId;
    if (modelEl && this.lastAuthored?.view) {
      const refl = resolveElementPlanarReflection(this.lastAuthored.view, modelEl);
      const painted = this.finishOf(s)?.textures?.paint?.roughness !== undefined;
      // A painting shows how smooth it is only where materials are drawn as they are.
      if (refl.enabled && (!painted || this.visualStyle === "realistic")) {
        mesh.userData.planarReflectionPainted = painted;
        mesh.userData.planarReflection = true;
        mesh.userData.planarReflectionOpacity = refl.opacity;
      }
    }
    const entry: NativeEntry = { object: holdStill(mesh), elementId: s.elementId, solids: [s] };
    if (dashedEdges) {
      const edges = new THREE.LineSegments(cleanEdgesGeometry(geometry, 30), this.dashedEdgeMaterial());
      edges.computeLineDistances();
      mesh.add(holdStill(edges));
    } else if (outline && this.finishOf(s)?.textures?.cutout === undefined) {
      // One cut to its picture ends where the picture does, not where its triangles do.
      entry.lines = this.linesOf(mesh, meshes, () => (shared && s.mesh ? meshes.outline(shared, s.mesh) : meshes.linesOf(geometry)));
    }
    if (s.visualAsset && s.visualAnchor) {
      const asset = s.visualAsset;
      const anchor = s.visualAnchor;
      void this.loadVisualAssetModule().then((mod) => {
        if (this.disposed || mesh.parent !== this.nativeRoot) return;
        const manager = this.ensureVisualAssetManager(mod);
        const directVals = modelEl && "values" in modelEl ? (modelEl.values as Readonly<Record<string, unknown>> | undefined) : undefined;
        const hasInstanceMatOverride = typeof directVals?.[MATERIAL_ID_KEY] === "string" || typeof directVals?.material_id === "string";
        manager.mount(
          this.visualAssetRoot,
          s.elementId,
          asset,
          { position: anchor.position, yawRad: anchor.yaw, mount: anchor.mount },
          () => {
            if (this.disposed || mesh.parent !== this.nativeRoot) return;
            this.tuftsDue = true;
            // Only a mounted asset can replace the native solids. Remember every sibling
            // even in wireframe so switching back to shaded hides the whole fallback.
            this.waiting?.need(s.elementId);
            const fallbacks = this.nativeEntriesByElement.get(s.elementId)?.map(({ object }) => object) ?? [mesh];
            this.visualFallbackMeshes.set(s.elementId, fallbacks);
            const showAsset = this.visualStyle !== "wireframe" && this.visualStyle !== "hidden_line";
            this.visualAssetRoot.visible = showAsset;
            if (showAsset) {
              for (const object of fallbacks) {
                if (this.cropCaps && object.visible) this.assetCapsDirty = true;
                this.setWalkColliderVisible(object, false);
              }
              this.patchSceneMaterialsForCsm();
            }
            this.renderDirty = true;
          },
          hasInstanceMatOverride ? material : undefined,
          this.visualStyle === "realistic" ? (id) => this.assetFinish(s.group, id) : undefined,
        );
      }).catch((err: unknown) => {
        console.error("[ModelViewer3D] failed to load visual asset", asset.uri, err);
      });
    }
    return entry;
  }

  /** The lines of a mesh of its own. An edit has them at once. A building that opens gets them a little each frame, once it stands (`tick`). */
  private linesOf(mesh: THREE.Mesh, meshes: DrawMeshes, make: () => THREE.BufferGeometry): Outlined {
    const lines = new MeshLines(mesh, () => new THREE.LineSegments(make(), this.palette.edge));
    if (this.palette.edge.visible) lines.outline(() => meshes.outlined < OUTLINED_AT_ONCE);
    return lines;
  }

  /** One draw per level and material. Large beam sets omit edges like the instanced boxes. */
  private joinedDraw(key: string, list: Parameters<typeof joinMeshSolids>[1], outline: boolean, meshes: DrawMeshes, originM?: Vec3Tuple): Draw<NativeEntry> {
    const [first] = list;
    const of = first.materialId ? { materialId: first.materialId } : {};
    const material = this.material(first.group, undefined, of);
    return { solids: list, material, many: "joined", look: `joined|${originM ?? ""}|${outline}|${layingKey(this.finishOf(of)?.textures)}`, make: () => this.drawBatch(joinMeshSolids(key, list, originM), first.elementId, material, outline, meshes) };
  }

  private drawBatch(b: MeshBatch, elementId: ElementId, material: THREE.Material, outline: boolean, meshes: DrawMeshes): NativeEntry {
    const joined = new THREE.BufferGeometry();
    joined.setAttribute("position", new THREE.BufferAttribute(b.positions, 3));
    joined.setIndex(new THREE.BufferAttribute(b.indices, 1));
    joined.computeVertexNormals();
    const geometry = paintedGeometry(joined, this.finishOf(b)?.textures);
    const [solid] = b.solids;
    const cut = solid ? this.boardCut(solid) : null;
    if (cut !== null) layBoards(geometry, cut);
    ensureBoxUVs(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    // Keep both triangle picks and child outlines in the same world frame.
    if (b.originM) mesh.position.set(...b.originM);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.group = b.group;
    // Painted triangles share no corners and come without an index. One of the batch's elements is taken out by it.
    const index = geometry.getIndex() ?? new THREE.BufferAttribute(Uint32Array.from({ length: b.indices.length }, (_, i) => i), 1);
    geometry.setIndex(index);
    const batch: NonNullable<NativeEntry["batch"]> = { owners: b.owners, triangleOwner: b.triangleOwner, index };
    const entry: NativeEntry = { object: holdStill(mesh), elementId, batch, joined: true, solids: b.solids };
    if (outline) entry.lines = this.linesOf(mesh, meshes, () => (batch.outline = readWhole(index, () => meshes.ownedLinesOf(geometry, b.triangleOwner))).geometry);
    return entry;
  }

  /** The element a native hit belongs to: an instance's, a batch triangle's owner, or the mesh's own. */
  private hitElementId(h: THREE.Intersection): string | null {
    const doorId: unknown = h.object.userData.walkDoorId;
    if (typeof doorId === "string") return doorId;
    if (h.object instanceof SolidBatch) return h.object.elementAt(h.batchId);
    if (h.object.userData.positionPreview === true) {
      const previewId: unknown = h.object.userData.elementId;
      return typeof previewId === "string" ? previewId : null;
    }
    const batch = this.batchOf(h.object);
    if (batch) return batchOwnerAt(batch, h.faceIndex);
    const id: unknown = h.object.userData.elementId;
    return typeof id === "string" ? id : null;
  }

  private batchOf(object: THREE.Object3D): NativeEntry["batch"] | null {
    for (const entry of this.nativeEntries) if (entry.object === object) return entry.batch ?? null;
    return null;
  }

  /**
   * Many solids in few draws: one for each finish and square of the plan
   * (`bySquare`). See-through boxes stay in one draw in the order of the
   * model. Grows with the solids; shapes are read only for new solids and for
   * the squares that are made.
   */
  private groupedDraws(drawn: readonly { readonly s: Solid; readonly material: THREE.Material }[], meshes: DrawMeshes, fades: ReadonlySet<string> = new Set()): Draw<NativeEntry>[] {
    const units = new Map<string, THREE.BufferGeometry>();
    /** Boxes and pipes are one shape, stretched. A painting or a textured finish keeps its real size, so those share a shape only at one size. */
    const unitOf = (s: Solid, sized: boolean, alike: boolean): THREE.BufferGeometry => {
      const key = sized ? `${s.shape}:${s.materialId ?? ""}:${s.size.join()}:${this.layingOf(s, alike)}` : s.shape;
      let unit = units.get(key);
      if (!unit) units.set(key, (unit = sized ? this.surface(s, alike) : s.shape === "box" ? new THREE.BoxGeometry(1, 1, 1) : new THREE.CylinderGeometry(0.5, 0.5, 1, 12)));
      return unit;
    };
    const dummy = new THREE.Object3D();
    const pieceOf = (s: Solid, material: THREE.Material, alike = false): Piece => {
      const textures = this.finishOf(s)?.textures;
      placeSolid(dummy, s);
      dummy.scale.setScalar(1);
      let shape: THREE.BufferGeometry, edges: (() => THREE.BufferGeometry) | undefined;
      const { mesh } = s;
      if (s.shape === "mesh" && mesh) {
        const body = shape = meshes.body(mesh, () => this.surface(s, alike), this.layingOf(s, alike));
        ensureBoxUVs(shape);
        edges = () => meshes.outline(body, mesh);
      } else {
        const sized = textures?.paint !== undefined || (material instanceof THREE.MeshStandardMaterial && (material.map !== null || wearsPictures(material)));
        shape = unitOf(s, sized, alike);
        const [x, y, z] = s.size;
        if (!sized) dummy.scale.set(...(s.shape === "box" ? [x, y, z] as const : [y, x, y] as const));
      }
      dummy.updateMatrix();
      return { solid: s, shape, matrix: dummy.matrix.clone(), ...(edges ? { edges } : {}) };
    };
    const looks = new Map<string, { readonly material: THREE.Material; readonly solids: { readonly solid: Solid }[] }>();
    for (const { s, material } of drawn) {
      const laying = layingKey(this.finishOf(s)?.textures);
      // Only a painting changes what a shape is made of, and only a solid that is new needs its shape to tell.
      let shape = PLAIN;
      if (this.finishOf(s)?.textures?.paint) {
        const known = alike.get(s);
        shape = known?.laying === laying ? known.shape : drawnAlike(pieceOf(s, material).shape);
        if (known?.laying !== laying) alike.set(s, { laying, shape });
      }
      const key = `${material.id}:${s.group}:${s.shape === "mesh"}:${shape}:${laying}:${fades.has(s.elementId)}`;
      let look = looks.get(key);
      if (!look) looks.set(key, (look = { material, solids: [] }));
      look.solids.push({ solid: s });
    }
    return [...looks].flatMap(([key, { material, solids }]) => (material.transparent ? [solids] : bySquare(solids)).map((square) => {
      const own = square.map(({ solid }) => solid);
      return { solids: own, material, look: key, many: "pieces", make: () => {
        const batch = new SolidBatch(own.map((s) => pieceOf(s, material, own.length >= COPIES)), material, this.palette.edge);
        // An edit has its lines at once. A building that opens gets them a little each frame, once it stands (`tick`).
        if (this.palette.edge.visible) batch.outline(() => meshes.outlined < OUTLINED_AT_ONCE);
        const first = batch.solids[0];
        if (first) this.keepWalkUvs(batch, first, material);
        shadeBatch(batch, this.batchesShaded);
        return { object: holdStill(batch), elementId: batch.solids[0]?.elementId ?? asElementId(""), solids: batch.solids, lines: batch };
      } };
    }));
  }

  // ---------------------------------------------------------------- views

  /**
   * Plan looks straight down with everything above `cutElevationMm` removed.
   * For MEP the default cut sits just above the new ductwork so it is in the drawing.
   */
  setMode(mode: ViewMode, cutElevationMm?: number) {
    if (mode === this.mode) return;
    // Nothing to walk or drive in plan: any active 3D camera mode ends at once.
    if (mode === "plan") {
      this.releaseCameraMode();
      this.walk.stop();
    }
    const target = new THREE.Vector3();
    this.controls.getTarget(target);
    const enabled = this.controls.enabled;
    this.controls.dispose();
    this.mode = mode;
    this.leftPlan = mode === "3d";
    // Include cached materials on tiles currently outside the camera frustum.
    for (const material of this.fragments.models.materials.list.values()) setReferencePlanFaces(material, mode === "plan");
    // Switching between whole-model views can reuse every authored draw.
    this.sync3dLayerVisibility();
    if (mode === "plan") {
      this.last3dTarget.copy(target);
      const work = this.authoredBox();
      const defaultCutM = this.defaultPlanCutM(work);
      const cutM = cutElevationMm !== undefined ? cutElevationMm * MM : defaultCutM;
      this.cutPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), cutM);
      this.setSunCastShadow(false);
      if (this.groundShadowPlane) this.groundShadowPlane.visible = false;
      this.lightingController?.reapply({
        is3d: false,
        shadowsEnabled: false,
        renderQuality: this.renderQuality,
        customBackground: true,
      });
      this.scene.background = this.palette.planBackground;
      void this.setPlanCategoriesVisible(false);
      this.ortho.position.set(target.x, 200, target.z);
      this.ortho.up.copy(planUpVector(this.planUpDeg));
      this.ortho.lookAt(target.x, 0, target.z);
      this.controls = this.makeControls(this.ortho);
      const eye = this.planEye(target);
      void this.controls.setLookAt(eye.x, 200, eye.z, target.x, 0, target.z, false);
      this.controls.mouseButtons.left = CameraControls.ACTION.TRUCK;
      this.controls.touches.one = CameraControls.ACTION.TOUCH_TRUCK;
      this.controls.minPolarAngle = 0;
      this.controls.maxPolarAngle = 0;
      this.carryControlState(enabled);
    } else {
      this.cutPlane = null;
      const shadowsActive = this.shadowsEnabled && this.renderQuality !== "draft";
      this.setSunCastShadow(shadowsActive);
      if (this.groundShadowPlane) this.groundShadowPlane.visible = shadowsActive;
      this.scene.background = this.palette.background;
      if (this.lightingController) {
        this.lightingController.reapply({
          is3d: true,
          shadowsEnabled: this.shadowsEnabled,
          renderQuality: this.renderQuality,
        });
      }
      void this.setPlanCategoriesVisible(true);
      const camera = this.camera3d();
      // An orbit point a click or a zoom chose survives a trip to plan: the 3D camera comes back as it was, orbiting that point.
      const eye = camera.position.clone();
      const ahead = eye.clone().addScaledVector(camera.getWorldDirection(new THREE.Vector3()), Math.max(eye.distanceTo(this.last3dTarget), 0.01));
      this.controls = this.makeControls(camera);
      if (this.orbitPointPinned) {
        void this.controls.setLookAt(eye.x, eye.y, eye.z, ahead.x, ahead.y, ahead.z, false);
        this.controls.update(0);
        camera.updateMatrixWorld();
        pinOrbitPoint(this.controls, this.last3dTarget);
      } else {
        void this.controls.setTarget(target.x, target.y, target.z, false);
      }
      this.carryControlState(enabled);
      void this.refreshOrbitFallback();
      // A realistic view opened from a plan was given its style while the plan still showed: its sky and sun start here.
      if (this.visualStyle === "realistic") this.syncRealisticPipeline();
    }
    this.applyClipping();
    this.syncCropCaps();
    this.placeMarkers();
    this.drawPlanSymbols();
    this.drawCadUnderlays();
    for (const { model } of this.references.values()) model.useCamera(this.camera());
    void this.fragments.update(true);
    this.renderDirty = true;
    this.syncDrawingState();
  }

  /**
   * The live plan's symbol layer (`livePlanSymbols`): the plan graphics the
   * printed drawing draws for the records on the plan's levels, as lines just
   * under the cut, drawn over the model. Cleared outside plan.
   */
  private drawPlanSymbols() {
    for (const child of [...this.planSymbolRoot.children]) {
      this.planSymbolRoot.remove(child);
      if (isLineSegments(child)) child.geometry.dispose();
      // The text textures stay in `planTextTextures` (the same tags come back on the next redraw).
      if (child instanceof THREE.Sprite) child.material.dispose();
    }
    // The counts ride on the canvas so a browser check can see the plan's symbols (a door's swing, a circuit's home-run tag) without reading pixels.
    this.renderer.domElement.dataset.planSymbols = "0";
    this.renderer.domElement.dataset.planTexts = "";
    if (this.mode !== "plan" || !this.cutPlane || !this.lastAuthored) return;
    const view = templatedView(this.lastAuthored.view, this.categoryView);
    const props = view?.props;
    const symbols = livePlanSymbols(this.lastAuthored.view, {
      levelId: props?.level ?? "",
      scale: props?.scale ?? DEFAULT_PLAN_SYMBOL_SCALE,
      detail: props?.detailLevel ?? "medium",
      levels: this.authoredLevels,
      hasBody: (id) => this.solidsById.has(id),
      hidden: (id) => this.hiddenElements.has(id),
      ...(view ? { view } : {}),
    });
    const elevationMm = this.cutPlane.constant / MM - PLAN_SYMBOL_BELOW_CUT_MM;
    this.drawPlanTexts(symbols.texts, props?.scale ?? DEFAULT_PLAN_SYMBOL_SCALE, elevationMm);
    if (symbols.segments.length === 0) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(symbolPositions(symbols.segments, elevationMm), 3));
    const lines = new THREE.LineSegments(geometry, this.palette.planLine);
    lines.renderOrder = PLAN_SYMBOL_RENDER_ORDER;
    lines.userData.planSymbols = symbols.segments.length;
    this.planSymbolRoot.add(lines);
    this.renderer.domElement.dataset.planSymbols = String(symbols.segments.length);
  }

  /** The live plan's texts (home-run tags, marks) as sprites at their printed size for the plan's scale, level, in the theme's edge colour. */
  private drawPlanTexts(texts: readonly LivePlanText[], scale: number, elevationMm: number) {
    if (texts.length === 0) return;
    const color = `#${this.palette.edge.color.getHexString()}`;
    for (const t of texts) {
      const key = `${color}|${t.text}`;
      let made = this.planTextTextures.get(key);
      if (made) {
        this.planTextTextures.delete(key);
        this.planTextTextures.set(key, made);
      } else {
        made = planTextTexture(t.text, color);
        this.planTextTextures.set(key, made);
        const maxTextures = this.deviceBudgets.viewer3dPlanTextTexturesMax;
        while (this.planTextTextures.size > maxTextures) {
          const oldest = this.planTextTextures.keys().next();
          if (oldest.done) break;
          const evicted = this.planTextTextures.get(oldest.value);
          this.planTextTextures.delete(oldest.value);
          evicted?.texture.dispose();
        }
      }
      const { texture, aspect } = made;
      const sprite = new THREE.Sprite(this.palette.adaptInk(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true })));
      const heightM = t.heightMm * scale * MM * 1.3;
      sprite.scale.set(heightM * aspect, heightM, 1);
      sprite.center.set(0, 0.5);
      const [x, y, z] = kernelToScene(t.at.x, t.at.y, elevationMm);
      sprite.position.set(x, y, z);
      sprite.renderOrder = PLAN_SYMBOL_RENDER_ORDER;
      sprite.userData.planText = t.text;
      this.planSymbolRoot.add(sprite);
    }
    this.renderer.domElement.dataset.planTexts = texts.map((t) => t.text).join("|");
  }

  /** How many plan symbol segments the live plan draws now (for tests and the status line). */
  planSymbolCount(): number {
    let n = 0;
    for (const child of this.planSymbolRoot.children) if (typeof child.userData.planSymbols === "number") n += child.userData.planSymbols;
    return n;
  }

  /**
   * 3D-placed vector CAD/PDF underlays (floor plans on levels, vertical
   * elevations/sections on reference planes or section view planes, or any 3D plane).
   * Drawn as one vertex-colored `LineSegments` batch per underlay, in every view but a Realistic one.
   */
  private drawCadUnderlays() {
    if (!this.lastAuthored) {
      mountVectorUnderlays(this.cadUnderlayRoot, [], PLAN_SYMBOL_RENDER_ORDER + 1);
      this.renderer.domElement.dataset.cadUnderlays = "0";
      this.renderer.domElement.dataset.cadUnderlaySegments = "0";
      return;
    }
    // Its lines are ink, which no light falls on: in a room at night they would glow. Like edges, they belong to a working view.
    const realistic = this.mode === "3d" && this.visualStyle === "realistic";
    const batches = realistic ? [] : buildVectorUnderlayBatches(this.lastAuthored.view.elements, {
      mode: this.mode,
      activeViewId: (this.worn?.view ?? this.categoryView)?.id ?? null,
      inkColorHex: `#${this.palette.edge.color.getHexString()}`,
      hidden: (id) => this.hiddenElements.has(id),
    });
    const total = mountVectorUnderlays(this.cadUnderlayRoot, batches, PLAN_SYMBOL_RENDER_ORDER + 1, (material) => this.palette.adaptInk(material));
    this.renderer.domElement.dataset.cadUnderlays = String(batches.length);
    this.renderer.domElement.dataset.cadUnderlaySegments = String(total);
  }

  /** Number of 3D vector CAD/PDF underlay segments currently mounted in the viewer. */
  cadUnderlaySegmentCount(): number {
    let n = 0;
    for (const child of this.cadUnderlayRoot.children) if (typeof child.userData.cadSegments === "number") n += child.userData.cadSegments;
    return n;
  }

  /** Floors, roofs and ceilings would paint over the plan; hide them while looking down. */
  private async setPlanCategoriesVisible(visible: boolean) {
    for (const entry of this.references.values()) await this.planCategoriesOf(entry, visible);
    await this.fragments.update(true);
    this.gameWalk?.invalidateColliders();
  }

  private async planCategoriesOf(entry: LoadedEntry, visible: boolean) {
    const items = await entry.model.getItemsOfCategories([/^IFCSLAB$/, /^IFCROOF$/, /^IFCCOVERING$/, /^IFCSITE$/]);
    const ids = Object.values(items).flat();
    if (ids.length > 0) await entry.model.setVisible(ids, visible);
    // Back in 3D, slabs return, but not the ones the view hides by category or the model has converted.
    if (visible && entry.toneHiddenIds.length > 0) await entry.model.setVisible(entry.toneHiddenIds, false);
    if (visible && entry.replacedIds?.length) await entry.model.setVisible(entry.replacedIds, false);
    await this.refreshReferencePick(entry);
  }

  getMode(): ViewMode {
    return this.mode;
  }

  /**
   * Perspective or orthographic (parallel) for the 3D view. The picture stays
   * put: the plane through the orbit point keeps its size on screen, and the
   * orbit point (the point a click set, else the middle of the model) stays the pivot.
   * In plan it is remembered for the next 3D view.
   */
  setProjection(projection: Projection) {
    if (projection === this.projection) return;
    if (projection === "orthographic") {
      this.releaseCameraMode();
      this.walk.stop();
      // Releasing playback may have already restored the requested projection.
      if (projection === this.projection) return;
    }
    const from = this.camera3d();
    this.projection = projection;
    const to = this.camera3d();
    const { width, height } = this.size();
    const pivot = new THREE.Vector3();
    this.controls.getTarget(pivot);
    if (this.mode === "plan") {
      // Plan's controls drive the plan camera; carry the 3D camera across about the point it last looked at.
      matchCamera(from, to, this.last3dTarget, width / height);
      return;
    }
    const enabled = this.controls.enabled;
    const centre = matchCamera(from, to, pivot, width / height);
    this.controls.dispose();
    this.controls = this.makeControls(to);
    this.carryControlState(enabled);
    void this.controls.setLookAt(to.position.x, to.position.y, to.position.z, centre.x, centre.y, centre.z, false);
    this.controls.update(0);
    to.updateMatrixWorld();
    this.controls.setOrbitPoint(pivot.x, pivot.y, pivot.z);
    this.controls.update(0);
    for (const { model } of this.references.values()) model.useCamera(to);
    void this.fragments.update(true);
    this.syncRealisticPipeline();
    for (const listener of this.cameraListeners) listener();
  }

  getProjection(): Projection {
    return this.projection;
  }

  /**
   * Lens angle of the perspective camera, degrees (clamped to 5..120, the range a
   * saved 3D camera may store). Felt at once in perspective; an orthographic view
   * keeps its framing, and the angle applies again on the switch back.
   * Pass `{ settle: false }` while dragging a slider and `{ settle: true }` (default)
   * when the gesture finishes so camera memory saves once without per-tick churn.
   */
  setFovDeg(fovDeg: number, options?: { readonly settle?: boolean }) {
    const clamped = Math.min(120, Math.max(5, fovDeg));
    const changed = Math.abs(this.perspective.fov - clamped) > 1e-6;
    if (changed) {
      this.perspective.fov = clamped;
      this.perspective.updateProjectionMatrix();
      this.fovDirty = true;
      void this.fragments.update(true);
      for (const listener of this.cameraListeners) listener();
    }
    if (options?.settle !== false && this.fovDirty) {
      this.fovDirty = false;
      for (const listener of this.cameraSettledListeners) listener();
    }
  }

  /** The perspective camera's lens angle, degrees. */
  getFovDeg(): number {
    return this.perspective.fov;
  }

  /** Visible vertical span of the orthographic 3D camera, mm. */
  getOrthoHeightMm(): number {
    return (this.orthoView.top - this.orthoView.bottom) / Math.max(1e-6, this.orthoView.zoom) / MM;
  }

  /** Look from `eye` at `target`; a parallel view zooms to frame what a perspective eye there would see. */
  private async lookFrom(eye: THREE.Vector3, target: THREE.Vector3, animate: boolean) {
    const camera = this.camera();
    const moving = this.controls.setLookAt(eye.x, eye.y, eye.z, target.x, target.y, target.z, animate);
    if (this.mode === "plan" || !(camera instanceof THREE.OrthographicCamera)) return moving;
    await Promise.all([moving, this.controls.zoomTo(orthoZoomFor(camera, eye.distanceTo(target), this.perspective.fov), animate)]);
  }

  /** Move the plan cut plane (mm above project zero). Only while looking down in plan. */
  /** Default Live Plan cut height (metres): 1.5 m above the lowest above-grade floor so buried civil utilities/footings never pull the cut underground and slice away the building. */
  private defaultPlanCutM(work: THREE.Box3): number {
    if (work.isEmpty()) return 1.5;
    const baseM = work.max.y > 0.5 ? Math.max(0, work.min.y) : work.min.y;
    return baseM + 1.5;
  }

  /**
   * The whole-model plan's cut: just above the lowest above-grade floor, as a fresh plan
   * opens, so a cut left by a saved plan view (or deep buried utilities) never hides
   * the building in "All levels, looking down".
   */
  resetPlanCut() {
    if (this.mode !== "plan" || !this.cutPlane) return;
    const work = this.authoredBox();
    this.setPlanCut(this.defaultPlanCutM(work) / MM);
  }

  /** Mark the cached directional shadow map dirty so the next frame refreshes it once. */
  private invalidateShadows() {
    if (this.renderer?.shadowMap) this.renderer.shadowMap.needsUpdate = true;
    this.sunCsm?.invalidate();
    this.lightingController?.invalidateShadows();
  }

  /** Set the 3D directional sun angle in degrees (`azimuthDeg`: 0 = East, 90 = South, 180 = West; `elevationDeg`: 5..85). */
  setSun(azimuthDeg: number, elevationDeg: number) {
    if (!this.sunLight) return;
    const az = (azimuthDeg * Math.PI) / 180;
    const el = (Math.max(5, Math.min(85, elevationDeg)) * Math.PI) / 180;
    const dist = 120;
    const horiz = Math.cos(el) * dist;
    this.sunLight.position.set(Math.cos(az) * horiz, Math.sin(el) * dist, Math.sin(az) * horiz);
    this.invalidateShadows();
  }

  /** Turn 3D sun shadows on or off (always off in 2D plan mode and Draft quality). */
  setShadows(enabled: boolean) {
    this.shadowsEnabled = enabled;
    const active = this.mode === "3d" && enabled && this.renderQuality !== "draft";
    this.setSunCastShadow(active);
    if (this.groundShadowPlane) this.groundShadowPlane.visible = active;
    this.syncRealisticPipeline();
    this.invalidateShadows();
  }

  /** Switch 3D visual rendering quality (`draft` = fast matte, `standard` = balanced PBR + shadows, `high` = crisp 4K shadow map + rich studio exposure). */
  setRenderQuality(quality: "draft" | "standard" | "high") {
    this.beforeWalkRatio = undefined; // The new quality sets its own ratio below.
    this.renderQuality = quality;
    const shadowsActive = this.mode === "3d" && this.shadowsEnabled && quality !== "draft";
    if (quality === "draft") {
      this.renderer.toneMappingExposure = 1.0;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1));
      this.renderer.shadowMap.enabled = false;
      this.scene.environment = null;
      this.setSunCastShadow(false);
      if (this.groundShadowPlane) this.groundShadowPlane.visible = false;
    } else if (quality === "high") {
      this.renderer.toneMappingExposure = 1.12;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.shadowMap.enabled = true;
      if (!this.studioEnv) this.studioEnv = buildStudioEnvironment(this.renderer);
      if (this.studioEnv) {
        this.scene.environment = this.studioEnv;
        this.scene.environmentIntensity = 0.65;
      }
      if (this.sunLight) {
        this.sunLight.shadow.mapSize.set(4096, 4096);
        this.sunLight.shadow.map?.dispose();
        this.sunLight.shadow.map = null;
        this.setSunCastShadow(shadowsActive);
      }
      if (this.groundShadowPlane) this.groundShadowPlane.visible = shadowsActive;
    } else {
      this.renderer.toneMappingExposure = 1.05;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.deviceBudgets.viewer3dMaxDpr));
      this.renderer.shadowMap.enabled = true;
      if (!this.studioEnv) this.studioEnv = buildStudioEnvironment(this.renderer);
      if (this.studioEnv) {
        this.scene.environment = this.studioEnv;
        this.scene.environmentIntensity = 0.65;
      }
      if (this.sunLight) {
        const shadowSize = this.deviceBudgets.viewer3dShadowMapSize;
        this.sunLight.shadow.mapSize.set(shadowSize, shadowSize);
        this.sunLight.shadow.map?.dispose();
        this.sunLight.shadow.map = null;
        this.setSunCastShadow(shadowsActive);
      }
      if (this.groundShadowPlane) this.groundShadowPlane.visible = shadowsActive;
    }
    if (this.lightingController) {
      this.lightingController.reapply({
        is3d: this.mode === "3d",
        shadowsEnabled: this.shadowsEnabled,
        renderQuality: quality,
      });
    }
    this.syncRealisticPipeline();
    this.invalidateShadows();
  }

  getRenderQuality(): "draft" | "standard" | "high" {
    return this.renderQuality;
  }

  /** Switch 3D time-of-day & atmosphere (`morning`, `noon`, `afternoon`, `evening`, `night`, `night_blackout`, `no_shadows`). */
  setLightingPreset(preset: SceneLightingPreset) {
    this.atmosphere = { ...this.atmosphere, useSolarTime: false, preset };
    if (!this.lightingController) return;
    const cfg = this.applyCurrentAtmosphereLighting();
    if (!cfg) return;
    this.shadowsEnabled = cfg.sunShadows;
    if (this.groundShadowPlane) this.groundShadowPlane.visible = this.mode === "3d" && cfg.sunShadows;
    this.syncRealisticPipeline();
    this.invalidateShadows();
    for (const fn of this.atmosphereListeners) fn(this.atmosphere);
  }

  getLightingPreset(): SceneLightingPreset {
    return this.lightingController?.getPreset() ?? "noon";
  }

  /** Apply continuous solar time-of-day, HDRI environment, luminaire dimmer/CCT, hero shadows, and site context visibility. */
  setAtmosphere(patch: Partial<AtmosphereState>): AtmosphereState {
    const next: AtmosphereState = {
      ...this.atmosphere,
      ...patch,
      siteContext: patch.siteContext
        ? { ...this.atmosphere.siteContext, ...patch.siteContext }
        : this.atmosphere.siteContext,
    };
    this.atmosphere = next;
    this.lightLikeView();
    for (const fn of this.atmosphereListeners) fn(this.atmosphere);
    return this.atmosphere;
  }

  /** The page's atmosphere, or that of the view a walk wears. */
  private viewLight(): AtmosphereState {
    return this.worn?.light ?? this.atmosphere;
  }

  private lightLikeView(): void {
    const { siteContext } = this.viewLight();
    // Walk includes site massing, but imagery and scatter are visual only.
    if (siteContext.massing !== this.massingShown) this.gameWalk.invalidateColliders();
    this.massingShown = siteContext.massing;
    this.siteContextRenderer?.setVisibility(siteContext);
    this.tuftsDue = true;
    this.applyTerrainVisibility();
    this.relight();
    this.walkLighting?.follow();
  }

  /** What the picture is lit by: the view's atmosphere, with a play's look over it while one is shown. */
  private litBy(): AtmosphereState {
    const own = this.viewLight();
    if (!this.walkLook) return own;
    if (this.walkLit?.of !== own) this.walkLit = { of: own, state: atmosphereWithLook(own, this.walkLook) };
    return this.walkLit.state;
  }

  /** Light the scene by `litBy`. Grows with the lamps and materials, not with the parts. */
  private relight(): void {
    const next = this.litBy();
    this.lightingController?.setEmitterOverrides(
      {
        dimmer: next.emitterDimmer,
        colorHex: next.emitterColorTempK != null ? kelvinToHex(next.emitterColorTempK) : null,
      },
      this.mode === "3d",
      this.renderQuality,
    );
    const cfg = this.applyCurrentAtmosphereLighting();
    if (cfg) {
      this.shadowsEnabled = cfg.sunShadows;
      if (this.groundShadowPlane) this.groundShadowPlane.visible = this.mode === "3d" && cfg.sunShadows && next.siteContext.terrain;
    }
    this.syncRealisticPipeline();
    this.invalidateShadows();
    this.renderDirty = true;
  }

  /**
   * Light the walk by this look, over the view's own atmosphere, until it is
   * null or the walk ends. Nothing is saved, and listeners of the atmosphere
   * don't hear of it. However often it is called, the light changes at most
   * five times a second, so it can't flash more than three.
   */
  setWalkLook(look: ViewAtmosphere | null): void {
    this.walkLighting.setLook(look);
  }

  /** Hold lamps steady during walks, for a person who asks for a gentle game. Someone whose computer asks for less motion gets this anyway. */
  setSteadyLight(on: boolean): void {
    this.walkLighting.setSteady(on);
  }

  /** Whether the walker may carry a light, and whether it is on. */
  walkLight(): WalkLightState {
    return this.walkLighting.state();
  }

  onWalkLightChange(listener: (state: WalkLightState) => void): () => void {
    return this.walkLighting.onChange(listener);
  }

  /** Hear what a window someone holds open in the walk shows: this walker's own, else the nearest other's. Null once none is. */
  onWalkInside(listener: (view: InsideView | null) => void): () => void {
    return this.walkInside.onChange(listener);
  }

  /** Toggle 3D visibility of registered terrain meshes via indexed kind lookup. */
  private applyTerrainVisibility(): void {
    const view = this.lastAuthored?.view;
    if (!view) return;
    const showTerrain = this.atmosphere ? this.viewLight().siteContext.terrain : true;
    for (const surf of terrainRecords(view.elements)) {
      // What comes later is in sight.
      if (!showTerrain) this.waiting?.need(surf.id);
      for (const entry of this.nativeEntriesByElement.get(surf.id) ?? []) this.setWalkColliderVisible(entry.object, showTerrain);
      for (const { batch, piece } of this.piecesByElement?.get(surf.id) ?? []) batch.showPiece(piece, showTerrain);
    }
    if (this.groundShadowPlane) {
      this.groundShadowPlane.visible = this.mode === "3d" && this.shadowsEnabled && showTerrain;
    }
  }

  getAtmosphere(): AtmosphereState {
    return this.atmosphere;
  }

  onAtmosphereChange(listener: (state: AtmosphereState) => void): () => void {
    this.atmosphereListeners.add(listener);
    return () => {
      this.atmosphereListeners.delete(listener);
    };
  }

  setSiteContextVisibility(visibility: Partial<SiteContextVisibility>): void {
    this.setAtmosphere({
      siteContext: { ...this.atmosphere.siteContext, ...visibility },
    });
  }

  /** Current camera enclosure state (used to stabilize lighting inside windowless rooms). */
  getCameraEnclosure(): CameraEnclosureState {
    return this.lastCameraEnclosure;
  }

  private syncCameraEnclosureLighting(force: boolean): void {
    if (this.mode !== "3d" || !this.lastAuthored?.view || !this.lightingController) return;
    const pos = this.perspective.position;
    if (!force && Number.isFinite(this.lastEnclosureCheckPos[0])) {
      const dx = pos.x - this.lastEnclosureCheckPos[0];
      const dy = pos.y - this.lastEnclosureCheckPos[1];
      const dz = pos.z - this.lastEnclosureCheckPos[2];
      if (dx * dx + dy * dy + dz * dz < 0.0625) return; // < 0.25 m
    }
    this.lastEnclosureCheckPos = [pos.x, pos.y, pos.z];
    const next = detectCameraInteriorEnclosure(this.lastAuthored.view, [pos.x, pos.y, pos.z]);
    const prev = this.lastCameraEnclosure;
    if (next.enclosed === prev.enclosed && next.windowless === prev.windowless && next.spaceId === prev.spaceId) {
      return;
    }
    this.lastCameraEnclosure = next;
    this.applyCurrentAtmosphereLighting();
    this.syncRealisticPipeline();
    this.renderDirty = true;
  }

  /** Where a picture is meant to look real, or is dark enough to depend on its lamps. A plain 3D view keeps its even light. */
  private lampsLightRooms(): boolean {
    return this.gameWalkOn || this.visualStyle === "realistic" || this.litBy().darkness > 0;
  }

  /** After a change of what `lampsLightRooms` goes by. Lights the scene again only when the answer changed. */
  private syncRoomLamps(): void {
    if (this.lightingController && (this.lightingController.getConfig().lightsRooms ?? false) !== this.lampsLightRooms()) this.applyCurrentAtmosphereLighting();
  }

  /** A view's own exposure counts where the picture is meant to look real. A plain 3D view keeps its even light. */
  private ownExposure(): number {
    return this.walkOn || this.gameWalkOn || this.visualStyle === "realistic" ? this.litBy().exposureOffset : 0;
  }

  /** After a change of what `ownExposure` goes by. */
  private syncExposure(): void {
    if (this.lightingController && this.ownExposure() !== this.exposed) this.applyCurrentAtmosphereLighting();
  }

  private applyCurrentAtmosphereLighting() {
    if (!this.lightingController) return null;
    const lit = this.litBy();
    const view = this.lastAuthored?.view;
    const pos = this.perspective.position;
    this.lastEnclosureCheckPos = [pos.x, pos.y, pos.z];
    this.lastCameraEnclosure = this.mode === "3d" && view
      ? detectCameraInteriorEnclosure(view, [pos.x, pos.y, pos.z])
      : { enclosed: false, windowless: false, spaceId: null, spaceName: null };

    const baseCfg = lit.useSolarTime
      ? synthesizeSolarSceneConfig(
          view ? siteOf(view) : DEFAULT_SITE,
          lit.localTimeHours,
          lit.dayOfYear,
          {
            emitterDimmer: lit.emitterDimmer,
            emitterColorTempK: lit.emitterColorTempK,
          },
        ).config
      : SCENE_LIGHTING_PRESETS[lit.preset];

    this.exposed = this.ownExposure();
    const seen = exposedBy(moodLight(applyInteriorEnclosureLighting(baseCfg, this.lastCameraEnclosure), lit), this.exposed);
    const effectiveCfg = { ...seen, lightsRooms: this.lampsLightRooms(), indoors: this.lastCameraEnclosure.enclosed };
    const shadowsEnabled = lit.useSolarTime
      ? effectiveCfg.sunShadows
      : lit.preset !== "no_shadows";
    return this.lightingController.applyCustomConfig(effectiveCfg, {
      is3d: this.mode === "3d",
      shadowsEnabled,
      renderQuality: this.renderQuality,
    });
  }

  /** Set physical 3D light emitters rendered when the lighting preset illuminates active fixtures (evening/night/blackout). */
  setLightEmitters(emitters: readonly SceneLightEmitter[]) {
    this.lightingController?.setEmitters(emitters, this.mode === "3d", this.renderQuality);
  }

  setPlanCut(elevationMm: number) {
    if (this.mode !== "plan" || !this.cutPlane) return;
    this.cutPlane.constant = elevationMm * MM;
    this.applyClipping();
    this.placeMarkers();
    this.drawPlanSymbols();
  }

  /**
   * A vertical section along a plan cut line (kernel mm): keep what lies on the
   * looked-at side of the line, up to `depthMm` beyond it and between its ends,
   * and look at it straight on from behind the cut. Null removes it.
   */
  async setVerticalSection(cut: { start: { x: number; y: number }; end: { x: number; y: number }; direction: 1 | -1; depthMm: number; eyeElevationMm: number } | null) {
    if (!cut) {
      this.sectionPlanes = [];
      this.applyClipping();
      return;
    }
    if (this.mode === "plan") this.setMode("3d");
    const dx = cut.end.x - cut.start.x;
    const dy = cut.end.y - cut.start.y;
    const len = Math.hypot(dx, dy);
    if (len === 0) return;
    const ax = { x: dx / len, y: dy / len };
    const look = { x: -ax.y * cut.direction, y: ax.x * cut.direction };
    const toScene = (v: { x: number; y: number }) => new THREE.Vector3(v.x, 0, -v.y);
    const n = toScene(look).normalize();
    const a = toScene(ax).normalize();
    const p0 = new THREE.Vector3(cut.start.x * MM, 0, -cut.start.y * MM);
    const depth = cut.depthMm * MM;
    const along = len * MM;
    this.sectionPlanes = [
      new THREE.Plane(n.clone(), -n.dot(p0)),
      new THREE.Plane(n.clone().negate(), n.dot(p0) + depth),
      new THREE.Plane(a.clone(), -a.dot(p0)),
      new THREE.Plane(a.clone().negate(), a.dot(p0) + along),
    ];
    this.applyClipping();
    const mid = p0.clone().add(a.clone().multiplyScalar(along / 2));
    mid.y = cut.eyeElevationMm * MM;
    const back = Math.max(along, 12) * 0.9;
    const eye = mid.clone().sub(n.clone().multiplyScalar(back));
    const target = mid.clone().add(n.clone().multiplyScalar(depth / 2));
    await this.lookFrom(eye, target, true);
  }

  /** Floor elevation (mm) of a storey, from the bottoms of its elements (10th percentile); null when no reference has it. */
  async levelElevationMm(levelName: string): Promise<number | null> {
    const bottoms: number[] = [];
    for (const { model, info } of this.references.values()) {
      const level = findLevelByName(info.levels, levelName);
      if (!level || level.localIds.length === 0) continue;
      const ids = level.localIds.length > 4000 ? level.localIds.filter((_, i) => i % Math.ceil(level.localIds.length / 4000) === 0) : level.localIds;
      for (const box of await model.getBoxes([...ids])) if (!box.isEmpty()) bottoms.push(box.min.y);
    }
    if (bottoms.length === 0) return null;
    bottoms.sort((x, y) => x - y);
    return Math.round((bottoms[Math.floor(bottoms.length * 0.1)] ?? 0) / MM);
  }

  /** Pixel position, relative to the canvas's top-left, of a kernel plan point at an elevation (overlays drawn over the canvas). */
  canvasPointOf(x: number, y: number, elevationMm: number): { x: number; y: number } | null {
    const p = new THREE.Vector3(x * MM, elevationMm * MM, -y * MM).project(this.camera());
    if (p.z < -1 || p.z > 1) return null;
    const { width, height } = this.size();
    return { x: ((p.x + 1) / 2) * width, y: ((1 - p.y) / 2) * height };
  }

  /** Frame a plan rectangle given in kernel millimetres (a view's crop region). `animate: false` opens a view already framed, so its crop grips are where they stay. */
  async framePlanRect(min: { x: number; y: number }, max: { x: number; y: number }, opts: { readonly animate?: boolean } = {}) {
    const scene = await this.sceneBox();
    const box = new THREE.Box3(new THREE.Vector3(min.x * MM, scene.isEmpty() ? 0 : scene.min.y, -max.y * MM), new THREE.Vector3(max.x * MM, scene.isEmpty() ? 3 : scene.max.y, -min.y * MM));
    await this.frame(box, opts.animate ?? true);
  }

  /** The work area (authored work plus `marginM` around it, else the whole scene) as a kernel plan rectangle in mm; null when nothing is loaded. */
  async workRectMm(marginM = 30): Promise<{ min: { x: number; y: number }; max: { x: number; y: number } } | null> {
    const box = await this.workBox(marginM);
    if (box.isEmpty()) return null;
    return { min: { x: Math.round(box.min.x / MM), y: Math.round(-box.max.z / MM) }, max: { x: Math.round(box.max.x / MM), y: Math.round(-box.min.z / MM) } };
  }

  /** Called whenever the camera moves (overlays follow it). Returns an unsubscribe. */
  onCameraChange(listener: () => void): () => void {
    this.cameraListeners.add(listener);
    return () => this.cameraListeners.delete(listener);
  }

  /** Overlay coordinates change on camera motion and canvas resize. Resizing alone does not move or settle the camera. */
  onProjectionChange(listener: () => void): () => void {
    const repaint = () => listener();
    const off = this.onCameraChange(repaint);
    this.resizeListeners.add(repaint);
    return () => {
      this.resizeListeners.delete(repaint);
      off();
    };
  }

  /** Hear when the camera has stopped moving (every change ends with one). */
  onCameraSettled(listener: () => void): () => void {
    this.cameraSettledListeners.add(listener);
    return () => this.cameraSettledListeners.delete(listener);
  }

  /**
   * True while the 3D/plan canvas still has unrendered authored geometry,
   * deferred mesh/outline draws, shader compilation, or reference material
   * toning pending. Returns false when paused, disposed, or context-lost so
   * covered or inactive surfaces never report permanently busy.
   */
  isDrawing(): boolean {
    if (this.disposed || this.paused || this.contextLost) return false;
    return (
      (this.authoredDraw > 0 && this.authoredShown !== this.authoredDraw) ||
      (this.waiting?.size ?? 0) > 0 ||
      ((this.bareDraws?.length ?? 0) > 0 && Boolean(this.palette?.edge?.visible)) ||
      Boolean(this.shadersAhead?.waiting) ||
      (this.referenceMaterialFrames ?? 0) > 0 ||
      Boolean(this.renderDirty)
    );
  }

  /** Hear when pending 3D/plan scene drawing starts or settles. */
  onDrawingChange(listener: (drawing: boolean) => void): () => void {
    if (this.drawingListeners.size === 0) this.lastDrawingReported = this.isDrawing();
    this.drawingListeners.add(listener);
    return () => this.drawingListeners.delete(listener);
  }

  private syncDrawingState(): void {
    if (!this.drawingListeners || this.drawingListeners.size === 0) return;
    const next = this.isDrawing();
    if (next === this.lastDrawingReported) return;
    this.lastDrawingReported = next;
    for (const listener of this.drawingListeners) listener(next);
  }

  /**
   * Claim exclusive ownership of 3D camera navigation (walk mode, floor-walk,
   * route-follow, waypoint flyover, or a host-defined mode). Any previously
   * active mode is stopped first via its `onStop` callback. Returns an
   * idempotent release function.
   */
  claimCameraMode(id: string, onStop: () => void): () => void {
    if (this.walk.look.size) {
      this.releaseLook();
      // End the held turn at the current aim, including any rotation still easing toward its target.
      void this.controls.rotateTo(this.controls.azimuthAngle, this.controls.polarAngle, false);
    }
    this.releaseCameraMode();
    const release = () => {
      if (this.activeCameraMode !== claim) return;
      this.activeCameraMode = null;
      this.notifyCameraMode(null);
    };
    const claim: CameraModeClaim = {
      id,
      stop: () => {
        if (this.activeCameraMode !== claim) return;
        this.activeCameraMode = null;
        this.notifyCameraMode(null);
        onStop();
      },
    };
    this.activeCameraMode = claim;
    this.notifyCameraMode(id);
    return release;
  }

  /** The id of the currently active exclusive 3D camera navigation mode, or null for default orbit. */
  cameraMode(): string | null {
    return this.activeCameraMode?.id ?? null;
  }

  /** Stop whichever exclusive 3D camera navigation mode is currently active, if any. */
  releaseCameraMode(): void {
    this.activeCameraMode?.stop();
  }

  /** Hear when the active exclusive 3D camera navigation mode changes. Returns an unsubscribe. */
  onCameraModeChange(listener: (mode: string | null) => void): () => void {
    this.cameraModeListeners.add(listener);
    return () => this.cameraModeListeners.delete(listener);
  }

  private notifyCameraMode(mode: string | null): void {
    if (!this.cameraModeListeners) return;
    for (const listener of this.cameraModeListeners) listener(mode);
  }

  private finishWalk(): void {
    if (!this.walkOn) return;
    this.walkOn = false;
    this.syncExposure();
    this.releaseWalkMode = null;
    this.controls.walking = false;
    this.walk.releaseAll();
    for (const listener of this.walkListeners) listener(false);
  }

  /**
   * Walk the model with the keyboard: W A S D move the eye on the ground
   * plane, the way the view faces; E and Q raise and lower it. While walking,
   * a drag turns the view where the eye stands. It is a mode the host turns on
   * and off (its Walk button, a key) and reports the keys for (`walkKey`):
   * the letters are the host's own shortcuts the rest of the time. There is
   * nothing to walk in plan or orthographic projection, where it stays off.
   */
  setWalk(on: boolean): void {
    const next = on && this.mode === "3d" && this.projection === "perspective" && !this.paused && !this.disposed;
    if (next === this.walkOn) return;
    if (next) {
      this.releaseCameraMode();
      if (this.projection !== "perspective") return;
      this.releaseWalkMode = this.claimCameraMode("walk", () => this.finishWalk());
      this.walkOn = true;
      this.syncExposure();
      this.controls.walking = true;
      for (const listener of this.walkListeners) listener(true);
      return;
    }
    const release = this.releaseWalkMode;
    this.finishWalk();
    release?.();
  }

  walking(): boolean {
    return this.walkOn;
  }

  /**
   * A key went down or came up (`code` is `KeyboardEvent.code`). True for one
   * of the walk keys, which the host then keeps from its own shortcuts. Only
   * held while the walk is on, so the host turns the walk on first.
   */
  walkKey(code: string, down: boolean): boolean {
    const key = walkKeyOf(code);
    if (!key) return false;
    if (!this.walkOn) return true;
    if (down) this.walk.hold(key);
    else this.walk.release(key);
    return true;
  }

  /**
   * An arrow key went down or came up. Held, it turns and tilts the 3D view
   * as a drag does: about the orbit point or, walking, where the eye stands.
   * False when there is nothing to turn (plan) or something else has the
   * camera, so the host may use the key. Pass KeyboardEvent.repeat so a
   * released key stays released across a camera handoff until a fresh press.
   */
  lookKey(code: string, down: boolean, repeat = false): boolean {
    const key = lookKeyOf(code);
    if (!key) return false;
    if (!down) return this.walk.look.delete(key);
    if (this.mode === "plan" || this.paused || !this.controls.enabled || (this.activeCameraMode && !this.walkOn)) return false;
    if (repeat) return this.walk.look.has(key);
    this.walk.look.add(key);
    return true;
  }

  /** Let go of every arrow key held to look around. */
  releaseLook(): void {
    this.walk.look.clear();
  }

  /** Hear when a walk starts or stops. Returns an unsubscribe. */
  onWalkChange(listener: (walking: boolean) => void): () => void {
    this.walkListeners.add(listener);
    return () => this.walkListeners.delete(listener);
  }

  /**
   * The walk's pace as a multiple of the distance-led speed (`walkSpeedFor`):
   * 0.1 to 10, 1 by default. The scroll wheel with the right button held and
   * the host's slider set it; it outlasts the walk itself.
   */
  setWalkSpeed(scale: number): void {
    if (!Number.isFinite(scale) || (this.gameWalkOn && !this.gameWalk.can("changeSpeed"))) return;
    const next = THREE.MathUtils.clamp(scale, WALK_SPEED_SCALE_MIN, WALK_SPEED_SCALE_MAX);
    if (next === this.walk.speedScale) return;
    this.walk.speedScale = next;
    this.gameWalk?.setSpeedScale(next);
    for (const listener of this.walkSpeedListeners) listener(next);
  }

  /** The walk's pace multiplier (1 = the distance-led speed). */
  walkSpeed(): number {
    return this.walk.speedScale;
  }

  /** Hear when the walk's pace changes. Returns an unsubscribe. */
  onWalkSpeedChange(listener: (scale: number) => void): () => void {
    this.walkSpeedListeners.add(listener);
    return () => this.walkSpeedListeners.delete(listener);
  }

  /** Ask something about the model with its own add-ons in force, so one it doesn't use has no say. Null before there is a model. */
  private inModel<R>(ask: (model: ModelState) => R): R | null {
    const model = this.lastAuthored?.view;
    return model ? withModelPacks(model.modelId, () => ask(model)) : null;
  }

  private usablesNow(): UsableIndex {
    this.inModel(({ elements }) => {
      this.usables.read(elements);
      this.walkEffects.follow(elements, this.usables);
    });
    return this.usables;
  }

  private markOf(id: string): string {
    const el = this.lastAuthored?.view.elements[id];
    return el && "mark" in el && typeof el.mark === "string" ? el.mark : "";
  }

  /** As a walk starts, or once there is a model to walk in: what its links turn on and off joins what people use. */
  private linkWalk(): void {
    if (this.walkEffects.started) return;
    const run = this.inModel(({ elements }) => {
      this.usables.read(elements);
      return this.walkEffects.start(elements, this.usables);
    });
    if (run) this.walkPlay.connect(run);
  }

  /** Light the lights as the walk has switched them, or as the model has them with no `ids`. */
  private lightWalk(ids: ReadonlySet<string> | null): boolean {
    if (!this.lightingController?.setEmitterStates(ids && ((id) => this.walkEffects.light(id)), ids, this.mode === "3d", this.renderQuality)) return false;
    this.invalidateShadows();
    this.renderDirty = true;
    return true;
  }

  /** Check what someone drives while walking against the model itself, as well as by the look around the walk always has. */
  setDriveGuard(guard: DriveGuard | null, joints: ((model: ModelState) => JointCheck) | null = null): void {
    this.joints = joints;
    this.jointCache = undefined;
    this.driveGuard = guard;
    this.driveChecked = null;
  }

  /** Color what someone drives while walking, for as long as they drive it. Null: as the model has it. */
  setDrivePaint(paint: DrivePaint | null): void {
    this.walkPlay.paint.use(paint && ((id) => (this.lastAuthored ? paint(this.lastAuthored.view, id) : null)));
  }

  /** Hear what people use while walking: what it was, the state it is in now, and why. Returns an unsubscribe. */
  onWalkUse(listener: (event: UseEvent) => void): () => void {
    this.useListeners.add(listener);
    return () => this.useListeners.delete(listener);
  }

  /** The wall under the walker's finger as the model has it now: which, where, which face and how thick. Null when they touch none. */
  touchedWall(): WallTouch | null {
    return this.walkUse?.wrist?.touch ?? null;
  }

  /** Hear when the walker touches another wall, another face of it or none, and when the one they touch changes thickness. Returns an unsubscribe. */
  onWallTouch(listener: (touch: WallTouch | null) => void): () => void {
    this.touchListeners.add(listener);
    return () => this.touchListeners.delete(listener);
  }

  /**
   * Show a thickness being tried on the wall under the walker's finger: a ghost
   * of the wall, and the size at their wrist marked as proposed. The finger
   * stays on that wall until null. Nothing is edited. False when they aren't
   * touching that wall.
   */
  proposeWall(proposal: WallProposal | null): boolean {
    const wrist = this.walkUse?.wrist;
    const wall = proposal && this.wristHost.wall(proposal.wallId);
    const shown = wrist !== null && wrist !== undefined && (!proposal || wall !== null) && wrist.propose(proposal);
    this.ghostWall(shown && proposal && wall ? { wall, thicknessMm: proposal.thicknessMm } : null);
    return shown;
  }

  /** Let the walker change the wall under their finger, for someone who may edit the model. Returns a stop. */
  startWallPull(editor: WallEditor): () => void {
    this.wallPull?.dispose();
    const pull = new WallPull({
      canvas: this.renderer.domElement,
      camera: this.perspective,
      touched: () => (this.gameRun ? null : this.touchedWall()),
      propose: (proposal) => { this.proposeWall(proposal); },
      grab: (hand) => this.gameWalk.grab(hand),
    }, editor);
    this.wallPull = pull;
    return () => {
      pull.dispose();
      if (this.wallPull === pull) this.wallPull = null;
    };
  }

  private ghostWall(next: typeof this.wallGhost): void {
    const was = this.wallGhost;
    if (was?.wall === next?.wall && was?.thicknessMm === next?.thicknessMm) return;
    this.wallGhost = next;
    const model = this.lastAuthored?.view;
    // At its own size the ghost would lie in the wall's own faces.
    if (!next || !model || next.thicknessMm === next.wall.thickness) return this.setGhost(null);
    // Carry the indexed joins and hosted cuts onto a one-wall overlay for this frame.
    const tried = { ...next.wall, thickness: next.thicknessMm };
    const elements = draftElements(model.elements);
    elements[tried.id] = tried;
    carryRevision(model.elements, elements, [tried.id]);
    this.setGhost(elementSolids(tried, this.elevations, { ...model, elements }), true);
  }

  startWalkUse(report: (message: string, usable: boolean, driving?: WalkDriving) => void, actorId?: string) {
    if (!this.gameWalkOn) return;
    this.walkUse?.dispose();
    const { walkPlay } = this;
    const climbing = new ClimbingHands();
    const use = new WalkUse(this.scene, this.perspective, this.renderer.domElement, (t, at) => {
      const hit = this.gameWalk.reachHit(at);
      const id = hit && this.hitElementId(hit);
      return !hit || id === t.id || (!!id && (!!t.owns?.(this.solidsById.get(id) ?? []) || this.rideOn(t.id, id) !== null));
    }, report, {
      get play() { return walkPlay.play; },
      facing: () => this.gameRun?.facing() ?? (this.gameRun ? this.gameRun.prompted(this.walkPlay.current()) : this.walkPlay.current()),
      use: (delta, order) => (delta ? null : this.gameRun?.use()) ?? this.walkPlay.use(this.gameWalk, this.perspective, delta, this.gameRun ? undefined : order),
      ordered: () => !this.gameRun && (this.together?.ordersHistory() ?? true),
      historyReady: () => this.together?.historyReady() ?? true,
      driving: () => this.walkPlay.driving(),
      moved: (id) => this.walkPlay.drove(id) || (this.gameRun?.moved(id) ?? false),
      locked: (id, useId, tried) => this.gameRun?.locked(id, useId, tried) ?? false,
      holding: () => {
        const busy = this.walkPlay.holding() ?? this.gameRun?.holding(this.gameWalk.pose());
        this.climbHeld = busy ? null : climbing.holding(this.gameWalk);
        return busy ?? this.climbHeld;
      },
      receive: (id, interactionId, state, eye, reached, connection, order) => this.walkPlay.receive(id, interactionId, state, eye, reached, connection, order),
      links: this.walkEffects,
      wrist: this.wristHost,
    }, actorId);
    this.walkUse = use;
    use.setPaused(this.gameWalk.isNavigationPaused());
    if (this.gameRun) use.disableOrdered();
    if (!walkPlay.play.orderingAvailable() || this.together?.ordersHistory() === false) use.fallbackOrdered();
    use.hands.wear(this.avatars.hands());
    use.hands.setShown(this.walkShowHands());
    this.sunCsm?.setupMaterial(use.hands.material);
    this.refreshWalkTargets();
    return () => {
      if (this.walkUse !== use) return;
      use.dispose();
      this.walkUse = undefined;
      this.climbHeld = null;
    };
  }

  private refreshWalkTargets() {
    const view = this.lastAuthored?.view;
    if (!view || !this.walkUse) return;
    this.linkWalk();
    this.walkUse.setTargets(this.walkTargetsOf(this.usablesNow().ids()));
  }

  /** The elements drawn near a point in plan, in metres. */
  private drawnNear({ x, z, reach }: { readonly x: number; readonly z: number; readonly reach: number }): Set<string> {
    const ids = new Set<string>();
    for (const { object, piece } of this.gameWalk.drawnNear(x, z, reach)) {
      const id: unknown = object instanceof SolidBatch ? object.elementAt(piece) : object.userData.elementId;
      if (typeof id === "string") ids.add(id);
    }
    return ids;
  }

  /** `drawnNear` for what is drawn many to a mesh, which carries no one element's id. */
  private batchedNear(x: number, z: number, reach: number): Set<string> {
    if (!this.batchGrid) {
      this.batchGrid = new SolidGrid();
      for (const entry of this.nativeEntries) if (entry.joined) this.batchGrid.add(entry, entry.solids);
    }
    return this.batchGrid.near(x, z, reach);
  }

  /** What a walker looks at, and then what is round them, nearest first. */
  private roundWalker(): string[] {
    const eye = this.perspective.position;
    const hit = this.gameWalk.firstHit(this.perspective.getWorldDirection(new THREE.Vector3()), READ_FIRST_M);
    const faced = hit && this.hitElementId(hit);
    const off = new Map([...this.drawnNear({ x: eye.x, z: eye.z, reach: READ_FIRST_M })].map((id) => {
      const at = this.solidsById.get(id)?.[0]?.center;
      return [id, at ? eye.distanceToSquared(new THREE.Vector3(...at)) : Infinity];
    }));
    return [...(faced ? [faced] : []), ...[...off].sort(([, a], [, b]) => a - b).map(([id]) => id)];
  }

  /** Links were read or changed: other things can be used at these, and nothing else is different. */
  private relinkWalk(ids: ReadonlySet<string>): void {
    this.walkPlay.play.linked(ids);
    this.walkPlay.linksChanged();
    this.walkUse?.relink(ids, this.walkTargetsOf(ids));
  }

  private walkTargetsOf(ids: Iterable<string>): WalkTarget[] {
    return this.inModel(() => walkTargets(ids, {
      usesOf: (id) => this.usables.usesOf(id),
      markOf: (id) => this.markOf(id),
      solids: (id) => this.solidsById.get(id),
      shown: (id) => this.waiting?.has(id) || this.nativeEntriesByElement.get(id)?.some(e => e.object.visible) ||
        this.piecesByElement.get(id)?.some(({ batch, piece }) => batch.getVisibleAt(piece)) || false,
      open: (id, use, solids, mover) => this.takeOverDrawing(id, use, solids, mover),
    })) ?? [];
  }

  /** Hide an element's still drawing and have its mover draw it, until `restore`. */
  private takeOverDrawing(id: ElementId, use: Usable, solids: readonly Solid[], mover: WalkMover): { door: WalkMoverMotion; restore: () => void } | null {
    const restore = mover.start ? this.hidePartForPreview(id) : [];
    if (restore.length === 0) return null;
    const giveBack = () => { for (const show of restore) show(); };
    const material = (solid: Solid) => this.material(solid.group, solid.tint, solid);
    let motion: WalkMoverMotion | null | undefined;
    try {
      motion = this.inModel(() => mover.start?.({
        elementId: id, scene: this.scene, colliders: this.walkDoorColliders, how: use.how, solids, material,
        meshes: () => solids.map((solid) => this.solidMesh(solid, material(solid))),
        take: (near, fits) => this.takeDrawnNear(id, near, fits, restore, false).map(({ mesh }) => mesh),
        riders: (near, fits) => this.takeDrawnNear(id, near, fits, restore, true),
      }));
    } catch (err) {
      giveBack();
      throw err;
    }
    if (!motion) {
      giveBack();
      return null;
    }
    const door = motion;
    // The collider index already skips what is hidden, so a door opens without reading the building again.
    const indexed = this.gameWalk.colliderBuild();
    this.syncDoorColliders();
    this.invalidateShadows();
    return { door, restore: () => {
      door.dispose();
      this.syncDoorColliders();
      giveBack();
      // Indexed again while the door was open, so the closed leaf isn't in it.
      if (this.gameWalk.colliderBuild() !== indexed) this.gameWalk.invalidateColliders();
      this.invalidateShadows();
    } };
  }

  /** What a walker meets in place of something its own drawing has given up: an open door's leaf, a wall someone looks into. */
  private syncDoorColliders(): void {
    this.gameWalk.setDoorMovers(this.walkDoorColliders.children.filter((child): child is THREE.Mesh => child instanceof THREE.Mesh));
  }

  /** The spot in the middle of the walker's view, as they see it. */
  private aimInside(reach: number): InsideSpot | null {
    const way = this.perspective.getWorldDirection(new THREE.Vector3());
    const hit = this.gameWalk.firstHit(way, reach, { near: this.perspective.near, planes: this.renderer.clippingPlanes });
    return hit ? { at: hit.point, way } : null;
  }

  /** What a layer is drawn in where a window cuts it. It comes between two draws of the building, and no picture waits for it (`canDraw`). */
  private layerMaterial(materialId: string | null): THREE.Material {
    const material = this.shadersAhead.aside(() => this.material("wall", undefined, materialId === null ? {} : { materialId }));
    this.sunCsm?.setupMaterial(material);
    return material;
  }

  private looksOf(id: ElementId): InsideLook[] {
    this.wholeDrawing(id);
    const looks: InsideLook[] = [];
    const add = (material: THREE.Material | THREE.Material[], lines: boolean) => { for (const one of [material].flat()) looks.push({ material: one, lines }); };
    for (const { object } of this.nativeEntriesByElement.get(id) ?? []) {
      if (!object.visible || !isMesh(object)) continue;
      add(object.material, false);
      for (const child of object.children) if (isLineSegments(child)) add(child.material, true);
    }
    for (const { batch, piece } of this.piecesByElement.get(id) ?? []) {
      if (!batch.visible || !batch.getVisibleAt(piece)) continue;
      add(batch.material, false);
      if (batch.edges) add(batch.edges.material, true);
    }
    return looks;
  }

  /** Whether `looks` can be drawn on plain shapes without a stop. What is grouped has a shader of its own, so it needs another one alone. */
  private canDraw(looks: readonly InsideLook[]): boolean {
    const { renderer, scene, perspective } = this;
    if (this.insideAsked?.looks.length !== looks.length || !looks.every(({ material }, i) => this.insideAsked?.looks[i]?.material === material)) {
      const probes = new THREE.Group();
      for (const { material, lines } of looks) {
        const probe = lines ? new THREE.LineSegments(PROBE_LINE, material) : new THREE.Mesh(PROBE, material);
        probe.receiveShadow = !lines;
        probes.add(probe);
      }
      this.insideAsked = { looks, probes };
    }
    const { insideAsked: asked } = this;
    const built = this.insideShaders.has(asked, () => shadersOf(renderer), () => {
      const { width, height } = this.size();
      const real = this.mode === "3d" && this.visualStyle === "realistic";
      scene.add(asked.probes);
      // With the lights of a walk's picture: three.js builds another shader for another number of lights.
      this.walkLightInFrame(true, perspective);
      this.buildPicture(perspective, real && this.activeBackend ? this.backendFrame(perspective, width, height, false, this.walkDetail.shown) : null);
      this.walkLightInFrame(false, perspective);
      scene.remove(asked.probes);
    }, within(SHADERS_MS));
    if (built) this.insideAsked = null;
    return built;
  }

  private drawnNow(id: ElementId): boolean {
    return Boolean(this.nativeEntriesByElement.get(id)?.some(({ object }) => object.visible) || this.piecesByElement.get(id)?.some(({ batch, piece }) => batch.visible && batch.getVisibleAt(piece)));
  }

  /** What the model has near a point, by whether this view draws it. */
  private modelNear(at: THREE.Vector3, reach: number): { drawn: string[]; unseen: string[] } {
    if (!this.solidGrid) {
      this.solidGrid = new SolidGrid();
      this.solidGrid.add({ object: this.nativeRoot }, this.lastSolids);
    }
    const drawn: string[] = [], unseen: string[] = [];
    for (const near of this.solidGrid.near(at.x, at.z, reach)) {
      const id = asElementId(near);
      // Seen through the window too, so none of it is left to come.
      this.waiting?.need(id);
      (this.drawnNow(id) ? drawn : unseen).push(near);
    }
    return { drawn, unseen };
  }

  /** An element just as it is drawn, alone or with others in one mesh, and gone from there until `restore`. */
  private openDrawing(id: ElementId): OpenedDrawing | null {
    this.wholeDrawing(id);
    const shapes: OpenedDrawing["shapes"][number][] = [], lines: OpenedDrawing["lines"][number][] = [];
    for (const { object, batch } of this.nativeEntriesByElement.get(id) ?? []) {
      if (!object.visible || !isMesh(object)) continue;
      // An edit reopens this cut before the next render updates the new mesh and its outlines.
      // The solid that keeps the walker out must stand where the wall is drawn.
      object.updateWorldMatrix(true, true);
      const owner = batch?.owners.indexOf(id) ?? -1;
      // Read before it is hidden: taking it out of a mesh of many blanks its share there.
      shapes.push({ material: object.material, source: new CutSource({ geometry: object.geometry, place: object.matrixWorld, ...(batch ? { triangles: ownedStretches(batch.triangleOwner, owner) } : {}) }) });
      for (const child of object.children) {
        if (isLineSegments(child)) lines.push({ ends: linesOf(child.geometry, child.matrixWorld, batch && ownedStretches(batch.outline?.owners ?? [], owner)), material: child.material });
      }
    }
    for (const { batch, piece } of this.piecesByElement.get(id) ?? []) {
      if (!batch.visible || !batch.getVisibleAt(piece)) continue;
      batch.updateWorldMatrix(true, false);
      const place = batch.worldOf(piece, new THREE.Matrix4());
      shapes.push({ material: batch.material, source: new CutSource({ geometry: batch.shapeOf(piece), place }) });
      if (batch.edges) lines.push({ ends: linesOf(batch.edges.shapeOf(piece), place), material: batch.edges.material });
    }
    const restore = this.hidePartForPreview(id);
    if (restore.length === 0) return null;
    return { shapes, lines, restore: () => {
      for (const show of restore) show();
      // A shadow drawn while it was open has the hole in it.
      this.invalidateShadows();
    } };
  }

  private solidMesh(solid: Solid, material: THREE.Material): THREE.Mesh {
    const mesh = new THREE.Mesh(this.surface(solid), material);
    ensureBoxUVs(mesh.geometry);
    const view = this.lastAuthored?.view, el = view?.elements[solid.elementId];
    if (view && el) {
      const uv = resolveElementMaterialUvTransform(view, el);
      if (!isIdentityMaterialUvTransform(uv)) applyMaterialUvTransform(mesh.geometry, uv);
    }
    placeSolid(mesh, solid);
    return mesh;
  }

  /** An element's pieces whose material gives light, drawn once more in another one, with shapes of their own. */
  private glowOf(id: string, material: THREE.Material): THREE.Mesh[] {
    return (this.solidsById.get(id) ?? []).flatMap((solid) => {
      const finish = this.finishOf(solid);
      if (!finish?.emissive || finish.emissiveIntensity === 0) return [];
      const mesh = this.solidMesh(solid, material);
      mesh.userData.nonPickable = true;
      return [mesh];
    });
  }

  private rideOn(carrierId: string, id: string): Ride | null {
    return this.inModel(({ elements }) => rideOn(elements, carrierId, id));
  }

  /** What a part draws that goes along with something else, piece by piece. Empty when it stays, or is already away from where the model has it. */
  private takeRider(id: ElementId, ride: Ride, restore: (() => void)[]): WalkRider[] {
    const model = this.lastAuthored?.view;
    const part = model?.elements[id];
    if (!model || part?.kind !== "part") return [];
    const shown = this.hidePartForPreview(id);
    if (shown.length === 0) return [];
    restore.push(...shown);
    const features = partFeatureSolids(part, this.elevations, model);
    const drawn = features.length > 0 ? features : (this.solidsById.get(id) ?? []).map((solid) => ({ bodyId: GROUND_BODY, feature: undefined, solid }));
    return drawn.map(({ bodyId, feature, solid }) => {
      const mesh = this.solidMesh(solid, this.material(solid.group, solid.tint, solid));
      mesh.userData.elementId = id;
      return { mesh, putOn: true, ride: ride.of(bodyId, feature) };
    });
  }

  /** What other elements draw that goes along with this one, or sits near a point and `fits` (a door's frame and hardware), hidden where it is and handed over to move. Without `byPiece` only what `fits`, whole. */
  private takeDrawnNear(ownId: ElementId, near: { readonly x: number; readonly z: number; readonly reach: number }, fits: (solids: readonly Solid[]) => boolean, restore: (() => void)[], byPiece: boolean): WalkRider[] {
    const elements = this.lastAuthored?.view.elements ?? {};
    const ids = new Set<string>(byPiece ? this.usablesNow().ridersOf(ownId) : []);
    for (const id of this.drawnNear(near)) if (id !== ownId) ids.add(id);
    const riders: WalkRider[] = [];
    for (const id of ids) {
      const ride = byPiece ? this.rideOn(ownId, id) : null;
      if (ride) {
        riders.push(...this.takeRider(asElementId(id), ride, restore));
        continue;
      }
      const solids = this.solidsById.get(id) ?? [];
      if (!fits(solids) || staysPut(elements, id)) continue;
      const shown = this.hidePartForPreview(asElementId(id));
      if (shown.length === 0) continue;
      restore.push(...shown);
      for (const solid of solids) riders.push({ mesh: this.solidMesh(solid, this.material(solid.group, solid.tint, solid)), putOn: false, ride: null });
    }
    return riders;
  }

  /** Follow the open view's checkpoints independently of any shared walk. */
  startWalkCourse(course: WalkCourse, report: (reached: number) => void) {
    if (!this.gameWalkOn) return;
    this.courseRun?.dispose();
    const run = new WalkCourseRun(this.scene, course, report, this.avatars.wardrobe);
    this.courseRun = run;
    return () => {
      if (this.courseRun !== run) return;
      run.dispose();
      this.courseRun = null;
      this.renderDirty = true;
    };
  }

  /**
   * Offer a saved view's game on this walk. `report` hears each play's progress, and null when it is left. `id`: the
   * view's, which everyone in the walk who has it open plays one round of. Without it this walker plays by themselves.
   */
  startWalkGame(game: WalkGame, report: (view: WalkGameView | null) => void, id?: string): WalkGameControls | undefined {
    if (!this.gameWalkOn) return;
    this.gameRun?.dispose();
    this.walkUse?.disableOrdered();
    this.walkPlay.play.stopOrdering();
    this.together?.stopOrderedHistory();
    const run = new WalkGameRun({
      scene: this.scene,
      drawing: { ...this.walkPlayHost, solids: (part) => (this.lastAuthored ? partCarriedSolids(part, this.elevations, this.lastAuthored.view) : []) },
      parts: this.walkPlay,
      wardrobe: this.avatars.wardrobe,
      elements: () => this.lastAuthored?.view.elements ?? {},
      units: () => unitSystemOf(this.lastAuthored?.view),
      near: (x, z, radius) => this.gameWalk.collidersNear(x, z, radius),
      leaning: (meshes) => this.gameWalk.setLeaning(meshes),
      readingLinks: (ids) => this.walkEffects.readingAt(ids),
      hear: (listener) => this.onWalkUse(listener),
      resetParts: () => {
        this.walkPlay.restart(this.gameWalk);
        this.walkPlay.play.stopOrdering();
        this.walkUse?.startOver();
        this.together?.resetHistory();
      },
      stand: (feet, yaw) => this.gameWalk.standAt(feet, yaw),
      pose: () => this.gameWalk.pose(),
      dress: (typeId) => {
        this.avatars.dress(typeId);
        this.dressWalker();
      },
      light: (atmosphere) => this.setWalkLook(atmosphere),
      steady: (on) => this.setSteadyLight(on),
      others: () => (id === undefined ? [] : this.together?.others() ?? []),
      guest: (connection) => (connection === "" ? this.walksAsGuest : this.together?.isGuest(connection) ?? false),
      tell: (said, runs) => { if (id !== undefined) this.together?.say({ id, said, ...(runs ? { runs } : {}) }); },
    }, game, report);
    this.gameRun = run;
    this.gameId = id;
    const redraw = <T extends unknown[]>(act: (...given: T) => void) => (...given: T) => {
      if (this.gameRun !== run) return;
      act(...given);
      this.renderDirty = true;
    };
    return {
      missing: run.missing(),
      begin: redraw((role: string | null) => run.begin(role)),
      gentle: redraw((on: boolean) => run.gentle(on)),
      end: redraw(() => run.end()),
      change: (next: WalkGame) => {
        run.change(next);
        this.renderDirty = true;
        return run.missing();
      },
      dispose: redraw(() => {
        run.dispose();
        this.gameRun = null;
        this.gameId = undefined;
      }),
    };
  }

  /** Hear which other view's game people in this walk play now, several times a second while they do. Returns an unsubscribe. */
  onWalkRound(listener: (viewId: string) => void): () => void {
    this.roundListeners.add(listener);
    return () => this.roundListeners.delete(listener);
  }

  /** Attach a single live connection for the current first-person walk. `guest`: this person came in by a guest link. */
  shareWalk(publish: (pose: WalkPose | null) => void, count: (n: number) => void, guest = false) {
    this.endSharedWalk();
    if (!this.gameWalkOn) return;
    this.walksAsGuest = guest || this.options.guest === true;
    const walk = new WalkTogether(this.scene, publish, count,
      () => this.walkUse?.takePending(), (action, pose, from) => {
        const receive = () => this.walkUse?.receive(action, pose, from);
        if (this.gameRun) this.gameRun.by(from, receive);
        else receive();
      },
      this.avatars.wardrobe, () => this.avatars.worn(),
      () => [...this.walkPlay.driveStates(), ...(this.walkUse?.states() ?? [])],
      (states, from) => {
        this.walkUse?.join(states);
        this.walkPlay.hear(states, from);
      },
      this.walkPlay,
      (connection, person, at) => this.marks.place(connection, { at: sceneToPoint(at), label: person.name }, walkerAccent(person.id)), {
        heard: (from, { id, said, runs }) => {
          if (id === this.gameId) this.gameRun?.heard(from, said, runs === true);
          // A guest who wants to play needs a member's page to play it, so the game opens on one that has none.
          else if (runs || (this.gameId === undefined && walk.isGuest(from) && asksToPlay(said))) for (const listener of this.roundListeners) listener(id);
        },
        left: (from) => this.gameRun?.left(from),
      }, () => this.climbHeld, !this.gameRun && this.walkPlay.play.orderingAvailable() ? {
        canOrder: (id) => this.walkPlayHost.part(id) ? this.walkPlay.play.canOrder(id) : undefined,
        read: () => this.walkUse?.history() ?? [],
        receive: (actions) => this.walkUse?.joinHistory(actions),
        fallback: () => {
          this.walkPlay.play.stopOrdering();
          this.walkUse?.fallbackOrdered();
        },
      } : undefined, {
        said: () => this.walkInside.said(),
        heard: (from, person, inside) => this.walkInside.hear(from, person && { name: person.name, color: walkerAccent(person.id) }, inside),
      });
    walk.group.softwareGpu = this.softwareGpu;
    this.together = walk;
    return () => { if (this.together === walk) this.endSharedWalk(); };
  }

  /**
   * Show a spot on this screen for a few seconds, with a pointer to it while it
   * is out of view. For a game's rule or an add-on: nobody else needs to be in
   * the walk, and nothing is saved. A mark under the same `key` takes the last
   * one's place. Returns a way to take it down early; undefined outside a walk.
   */
  markWalk(mark: WalkMark, key = mark.label): (() => void) | undefined {
    if (!this.gameWalkOn) return;
    const remove = this.marks.place(`mark:${key}`, mark, walkerAccent(key));
    this.renderDirty = true;
    return () => { remove(); this.renderDirty = true; };
  }

  /** "Look at this": mark the spot the walker aims at, here and for everyone in the walk. False when nothing is near enough there. */
  pointInWalk(person: { readonly id: string; readonly name: string }): boolean {
    const now = performance.now();
    // As often as the server passes it on, so nobody points at something others don't see.
    if (!this.gameWalkOn || now - this.pointedAt < POINT_AGAIN_MS) return true;
    const at = this.gameWalk.aimedAt(this.renderer.clippingPlanes);
    if (!at) return false;
    this.pointedAt = now;
    this.marks.place("you", { at: sceneToPoint(at), label: person.name }, walkerAccent(person.id));
    this.together?.pointAt({ x: at.x, y: at.y, z: at.z, seq: this.pointed++ });
    this.renderDirty = true;
    return true;
  }

  /** The visible surface under the walker's aim in model millimetres. Local only, with the same reach as pointing. */
  walkMeasurePoint(): Point3 | null {
    if (!this.gameWalkOn) return null;
    const planes = this.renderer.clippingPlanes;
    if (!this.walkInside.group.children.length) {
      const point = this.gameWalk.aimedAt(planes);
      return point ? sceneToPoint(point) : null;
    }
    // Keep the indexed ray through the building, but replace each opened body's
    // collision surface with the cut faces and exposed layers on screen.
    const eye = this.perspective;
    const way = eye.getWorldDirection(new THREE.Vector3());
    const ray = new THREE.Raycaster(eye.position, way, eye.near, POINT_REACH_M);
    this.walkInside.group.updateWorldMatrix(true, true);
    const cut = firstKeptHit(ray.intersectObject(this.walkInside.group, true), planes);
    const hit = this.gameWalk.firstHit(way, cut?.distance ?? POINT_REACH_M, {
      near: eye.near, planes, accept: (h) => !this.walkInside.isOpen(this.hitElementId(h)),
    }) ?? cut;
    return hit ? sceneToPoint(hit.point) : null;
  }

  /** Where the walker stands and what is in the middle of their view, in the model's millimetres. Null outside a walk. */
  walkPlace(): { readonly at: Point3; readonly toward?: Point3; readonly elementId?: string } | null {
    const pose = this.gameWalk.pose();
    if (!pose) return null;
    const hit = this.gameWalk.firstHit(this.perspective.getWorldDirection(new THREE.Vector3()), POINT_REACH_M, { near: this.perspective.near, planes: this.renderer.clippingPlanes });
    const elementId = hit && this.hitElementId(hit);
    return { at: sceneToPoint(pose), ...(hit ? { toward: sceneToPoint(hit.point) } : {}), ...(elementId ? { elementId } : {}) };
  }

  /** Who a person can be while walking: the model's own part types, the built-in ones and the people the host offers. */
  avatarChoices(): AvatarChoice[] {
    return this.avatars.choices();
  }

  /** The model whose files this type is shaped by: the drawn one, or the host's people. */
  private filesOf(definition: PartTypeDefinition, view: ModelState): string {
    return this.options.walkPeople?.filesOf(definition) ?? view.modelId;
  }

  /** What this person is drawn as now, whether or not they chose it. Null: the plain person. */
  avatarNow(): string | null {
    return this.avatars.worn() ?? null;
  }

  /** Whether this computer shows the plain person for what they are drawn as elsewhere. */
  avatarPlainHere(): boolean {
    const worn = this.avatars.worn();
    return worn !== undefined && this.avatars.wardrobe.plainHere(worn);
  }

  /** Hear when who there is to choose, or who someone who chose nobody is, becomes known. Returns an unsubscribe. */
  onAvatarsChange(listener: () => void): () => void {
    return this.options.walkPeople?.onChange(listener) ?? (() => undefined);
  }

  /** Wear a part type (null: whoever the walk gives them, `PLAIN_PERSON`: the plain person) on this walk and the next. Others see it from the next moment; `preview` also stands it in front of the wearer for a few seconds, under this name. */
  wearAvatar(typeId: string | null, preview?: string): void {
    this.avatars.wear(typeId);
    this.dressWalker();
    if (!this.gameWalkOn) return;
    if (preview !== undefined) this.avatars.tryOn(this.gameWalk, preview);
    this.renderDirty = true;
  }

  /** Show the walker what they now wear, chosen or given: their hands, and the height they see from. */
  private dressWalker(): void {
    this.walkUse?.hands.wear(this.avatars.hands());
    if (this.gameWalkOn && !this.viewSetsEyes()) this.avatars.fitEyes(this.gameWalk);
  }

  updateWalker(connection: string, person: Walker | null) {
    this.together?.receive(connection, person);
  }

  /** See what another walker sees, until the returned `stop`, a movement key, or they stop walking (`ended`). Null when nobody is walking here. */
  followWalker(connection: string, ended: (why: FollowEnd) => void): (() => void) | null {
    return this.together ? this.company.follow(connection, ended) : null;
  }

  /** Stand near another walker once their position arrives. Each person's own `place` (1, 2, 3…) keeps them out of each other. */
  comeToWalker(connection: string, place: number): void {
    if (this.together) this.company.come(connection, place);
  }

  /** How loud another walker is from here, and from which side. Null when either isn't walking. */
  hearWalker(connection: string): Heard | null {
    const pose = this.gameWalk.pose();
    return this.together?.hear(connection, pose, hearingRange(pose ? this.gameRun?.hearing(pose) : undefined)) ?? null;
  }

  private endSharedWalk() {
    this.company.end();
    if (this.walkUse) this.walkUse.pending = undefined;
    if (this.together) this.gameRun?.part(this.together.others());
    this.together?.dispose();
    this.together = null;
    this.renderDirty = true;
  }

  private finishGameWalk(): void {
    if (!this.gameWalkOn) return;
    const wasNavPaused = this.gameWalk.isNavigationPaused();
    this.gameWalkOn = this.drawsWalk = false;
    this.restoreWalkBuffer();
    this.wallPull?.dispose();
    this.wallPull = null;
    this.behind.stop();
    this.stopHearingPeople?.();
    this.shadersAhead?.expect();
    this.walkUse?.dispose();
    this.walkUse = undefined;
    this.courseRun?.dispose();
    this.courseRun = null;
    this.avatars.stop();
    this.gameRun?.dispose();
    this.gameRun = null;
    this.marks.clear();
    this.lightingController?.setWalking(false);
    this.walkLighting?.stop();
    this.walkInside?.stop();
    this.openSky?.forget();
    this.lightingController?.setOpenSky(1);
    this.syncRoomLamps();
    this.syncExposure();
    this.endSharedWalk();
    this.releaseGameWalkMode = null;
    this.walkPlay.stop();
    if (this.walkEffects.stop()) this.lightWalk(null);
    this.gameWalk.stop();
    // Dropping a worn view already redraws levels and visibility. Do it once in the restored style.
    if (this.worn && this.styleBeforeWalk) this.applyStyle(this.styleBeforeWalk, true);
    this.wearView(null);
    // Sync orbit controls smoothly to wherever the eye ended up so exiting never snaps back.
    const eye = this.perspective.position;
    const forward = new THREE.Vector3();
    this.perspective.getWorldDirection(forward);
    const target = eye.clone().addScaledVector(forward, 3.0);
    this.controls.enabled = true;
    // The eye already includes the orbit offset. Applying it a second time moves each exit further
    // from the floor, so the next click starts a new aerial drop or leaves the walker below ground.
    void this.controls.setFocalOffset(0, 0, 0, false);
    void this.controls.setLookAt(eye.x, eye.y, eye.z, target.x, target.y, target.z, false);
    this.controls.update(0);
    if (this.styleBeforeWalk) this.setVisualStyle(this.styleBeforeWalk);
    this.drawForWalk();
    if (wasNavPaused) {
      this.setHighlight(null);
      for (const listener of this.walkNavigationPausedListeners) listener(false);
    }
    for (const listener of this.gameWalkListeners) listener(false);
  }

  /** Change the body used on the next walk. Omit the profile to restore the standing controller. */
  setGameWalkProfile(profile?: WalkProfile): void {
    const next = new GameWalkController(profile && gameWalkConfig(profile));
    this.setGameWalk(false);
    this.gameWalk = next;
    this.walkProfile = profile;
    this.avatars.viewWears(this.walkBody()?.wear);
  }

  private walkBody(): WalkProfile | undefined {
    return this.worn ? this.worn.view.props?.walkProfile : this.walkProfile;
  }

  /** The view sets the height people see from, so an avatar doesn't. */
  private viewSetsEyes(): boolean {
    return this.walkBody()?.eyeHeightMm !== undefined;
  }

  /** What a walker stands on and bumps into. */
  private walkColliders(): THREE.Object3D[] {
    return [this.nativeRoot, this.referenceRoot, this.siteContextRenderer.massingGroup];
  }

  private floorIndex?: ColliderSpatialIndex;

  /** A view switch can change what stands here even after the controller stops. Rediscover visible
   * tiles, share the same bounded ray queries as Walk, and keep only weak bounds between calls. */
  private floorBelow(roots: THREE.Object3D[], check: (index: ColliderSpatialIndex) => boolean): boolean {
    const index = this.floorIndex ??= new ColliderSpatialIndex();
    try {
      index.rebuild(roots);
      return check(index);
    } finally {
      index.clear();
    }
  }

  /** Whether there is a floor under the walker's eye. */
  private overFloor(): boolean {
    const { position } = this.perspective;
    const roots = this.walkColliders();
    return this.floorBelow(roots, index => {
      const floor = resolveGroundHeight(position, position.y, roots, 0.01, index);
      return floor !== null && position.y - floor < 2.5;
    });
  }

  private standBack(): void {
    const from = this.wornFrom;
    if (!from) return;
    if (this.gameWalkOn) return this.gameWalk.adopt(from);
    this.perspective.position.set(from.x, from.y + from.eyeHeight, from.z);
    this.perspective.quaternion.setFromEuler(new THREE.Euler(from.pitch, from.yaw, 0, "YXZ"));
    this.perspective.updateMatrixWorld();
  }

  /**
   * Show the model as this saved view does for as long as the walk lasts, over
   * whatever the page has open: what it hides, its phase, levels, crop and
   * light, and how its walkers move. The walker stays where they are. A game
   * brings its own view along this way, wherever people started walking.
   * Null, or the end of the walk, gives the page's own look back, and puts
   * whoever stood on something only that view shows back where they put it on,
   * or where their walk began if nothing was there either.
   * It draws the model once, like opening the view, and nothing is saved.
   */
  wearView(view: ViewElement | null): void {
    const model = this.lastAuthored?.view;
    const next = this.gameWalkOn && model ? view : null;
    if (next === (this.worn?.view ?? null)) return;
    const oldLevel = this.shownLevel();
    const stood = this.overFloor();
    // Whoever joined others in a game stands on what only its view shows, so there is nothing to go back to there.
    if (!this.worn) this.wornFrom = (stood ? null : this.walkBegan) ?? this.gameWalk.pose();
    const light = next && model && resolveViewProps(model.elements, next).props.atmosphere;
    this.worn = next && model ? {
      view: next, context: displayContextOf(next), levels: liveView(model, next).levels, crop: viewCropBox3d(model, next),
      light: light ? atmosphereStateFromView(light) : null,
    } : null;
    if (this.disposed) return;
    const profile = this.walkBody();
    this.avatars.viewWears(profile?.wear);
    this.gameWalk.setBody(profile && gameWalkConfig(profile));
    this.gameWalk.setSpeedScale(this.walk.speedScale);
    this.dressWalker();
    this.syncCropBox();
    this.lightLikeView();
    if (this.lastAuthored) this.setAuthored(this.lastAuthored.accepted, this.lastAuthored.view);
    if (stood && !this.overFloor()) this.standBack();
    if (oldLevel !== this.shownLevel()) this.showLevel().catch((err: unknown) => console.error("[viewer] showing a view's own level of the linked models failed", err));
  }

  /**
   * Toggle grounded first-person architectural walkthrough mode (gravity,
   * floor & stair stepping, wall collision slide, pointer-lock mouse look,
   * WASD movement, arrow keys to look, Shift sprint, C crouch, Esc to release).
   */
  setGameWalk(on: boolean): void {
    const next = on && this.mode === "3d" && !this.paused && !this.disposed;
    if (next === this.gameWalkOn) return;
    if (next) {
      if (this.projection !== "perspective") this.setProjection("perspective");
      if (this.pendingTeleport) {
        const { eye, target } = this.pendingTeleport;
        this.pendingTeleport = null;
        // A walk drop or saved view can replace the destination without firing controlstart or sleep.
        const end = new THREE.Vector3();
        if (this.controls.getTarget(end, true).equals(target) && this.controls.getPosition(end, true).distanceTo(eye) < 1e-6) {
          void this.controls.setFocalOffset(0, 0, 0, false);
          void this.controls.setLookAt(eye.x, eye.y, eye.z, target.x, target.y, target.z, false);
          this.controls.update(0);
        }
      }
      this.releaseCameraMode();
      this.walk.stop();
      this.drawsWalk = true;
      this.styleForWalk();
      this.drawForWalk();
      this.walkDetail?.begin();
      this.releaseGameWalkMode = this.claimCameraMode("game-walk", () => this.finishGameWalk());
      this.gameWalkOn = true;
      try {
        this.beginGameWalk();
      } catch (error) {
        // A failed first ground probe can leave the camera claimed before
        // keyboard listeners are bound. Release the same resources as on Esc.
        this.releaseCameraMode();
        throw error;
      }
      for (const listener of this.gameWalkListeners) listener(true);
      return;
    }
    const rel = this.releaseGameWalkMode;
    this.finishGameWalk();
    rel?.();
  }

  private beginGameWalk(): void {
    this.options.walkPeople?.begin();
    this.stopHearingPeople = this.options.walkPeople?.onChange(() => {
      this.dressWalker();
      this.renderDirty = true;
    });
    // A walk brings lights of its own, and every lit shader is built for a number of lights.
    this.shadersAhead?.expect();
    this.controls.enabled = false;
    this.gameWalk.setSpeedScale(this.walk.speedScale);
    this.gameWalk.setUseKeyTaken(() => this.walkUse?.offersUse() ?? false);
    this.gameWalk.setClimbable((hit, ray) => this.gameRun?.climbable(hit) ?? this.walkPlay.climbable(hit, ray));
    if (!this.viewSetsEyes()) this.avatars.fitEyes(this.gameWalk);
    this.gameWalk.start(
      this.perspective,
      this.renderer.domElement,
      () => this.walkColliders(),
      () => {
        const rel = this.releaseGameWalkMode;
        this.finishGameWalk();
        rel?.();
      },
      (direction) => this.setWalkSpeed(Math.pow(10, Math.log10(this.walk.speedScale) + direction * WALK_SPEED_WHEEL_LOG_STEP)),
      (fovDeg, settle) => {
        this.setFovDeg(fovDeg, { settle });
        this.renderDirty = true;
      },
      (active) => {
        for (const listener of this.gameFlightListeners) listener(active);
      },
    );
    this.walkBegan = this.gameWalk.pose();
    this.syncRoomLamps();
    this.lightingController?.setWalking(true);
    this.syncExposure();
    this.walkLighting?.start();
    this.walkInside?.start();
    this.behind.start(this.walkBody()?.startBehind);
    this.renderDirty = true;
  }

  gameWalking(): boolean {
    return this.gameWalkOn;
  }

  /**
   * Pause or resume Walk navigation (releasing pointer lock and keeping camera
   * position & orientation fixed) so the user can intentionally select native
   * elements in place without triggering ordinary Walk movement or door/light use.
   */
  setWalkNavigationPaused(paused: boolean): void {
    const next = Boolean(paused) && this.gameWalkOn;
    if (next === this.gameWalk.isNavigationPaused()) return;
    this.gameWalk.setNavigationPaused(next);
    this.walkUse?.setPaused(next);
    if (!next) this.setHighlight(null);
    this.renderDirty = true;
    for (const listener of this.walkNavigationPausedListeners) listener(next);
  }

  walkNavigationPaused(): boolean {
    return this.gameWalkOn && this.gameWalk.isNavigationPaused();
  }

  onWalkNavigationPausedChange(listener: (paused: boolean) => void): () => void {
    this.walkNavigationPausedListeners.add(listener);
    return () => this.walkNavigationPausedListeners.delete(listener);
  }

  /** Pick the frontmost visible native element under viewport coordinates during Walk. */
  pickNativeInWalk(clientX: number, clientY: number): ElementId | null {
    if (!this.gameWalkOn || this.disposed) return null;
    const hit = this.pickNative(clientX, clientY);
    return hit ? hit.elementId : null;
  }

  /** The 3D canvas element backing this viewer, for Walk selection click listeners. */
  walkCanvasElement(): HTMLCanvasElement | null {
    return this.disposed ? null : this.renderer.domElement;
  }

  /** Highlight a single native element intentionally selected during Walk Live Edit. */
  setWalkSelectedElement(elementId: string | null): void {
    if (!this.gameWalkOn) {
      this.setHighlight(null);
      return;
    }
    this.setHighlight(elementId ? new Set([elementId]) : null);
    this.renderDirty = true;
  }

  /** Current first-person camera pose in Walk, or null outside Walk. */
  walkCameraPose(): { readonly x: number; readonly y: number; readonly z: number; readonly yaw: number; readonly pitch: number; readonly eyeHeight: number } | null {
    return this.gameWalkOn ? this.gameWalk.pose() : null;
  }

  /** Project only nearby cameras in sight. Test the indexed Walk geometry after culling. */
  walkPhotoMarker(point: Point3): { x: number; y: number } | null {
    if (!this.gameWalkOn) return null;
    const eye = this.perspective;
    const at = new THREE.Vector3(...kernelToScene(point.x, point.y, point.z));
    const distance = at.distanceTo(eye.position);
    const planes = this.renderer.clippingPlanes;
    if (distance < 0.35 || distance > 12 || !keptByPlanes(planes, at)) return null;
    const pixel = this.canvasPointOf(point.x, point.y, point.z);
    const { width, height } = this.size();
    if (!pixel || pixel.x < 18 || pixel.x > width - 18 || pixel.y < 18 || pixel.y > height - 18) return null;
    const blocked = this.gameWalk.firstHit(at.sub(eye.position), distance, { near: eye.near, planes });
    return blocked ? null : pixel;
  }

  /** The pose for a project photo. Use the drawn direction, even if the next mouse turn is already queued. */
  walkPhotoPose(): WalkPhotoPose | null {
    const pose = this.gameWalk.pose();
    if (!pose || !this.gameWalkOn) return null;
    const eyes = this.behind.eyesOf(this.perspective);
    const turn = new THREE.Euler().setFromQuaternion(eyes.quaternion, "YXZ");
    const result = walkPhotoPoseSchema.safeParse({
      feetMm: sceneToPoint({ x: eyes.position.x, y: pose.y, z: eyes.position.z }),
      eyeHeightMm: pose.eyeHeight / MM, yawRad: turn.y, pitchRad: THREE.MathUtils.clamp(turn.x, -WALK_MAX_PITCH_RAD, WALK_MAX_PITCH_RAD),
      fovDeg: this.getFovDeg(), behind: this.walkBehind(),
      flying: this.gameWalk.isFlying(), crouched: this.gameWalk.isCrouched(),
    } satisfies WalkPhotoPose);
    return result.success ? result.data : null;
  }

  /** Return to a photo in the current walk. Keep the session and respect this view's movement permissions. */
  restoreWalkPhoto(pose: WalkPhotoPose): boolean {
    if (!this.gameWalkOn || this.paused || this.disposed) return false;
    const { feetMm, eyeHeightMm, yawRad, pitchRad, fovDeg, behind, flying, crouched } = pose;
    const [x, y, z] = kernelToScene(feetMm.x, feetMm.y, feetMm.z);
    if (!this.gameWalk.restorePose({
      x, y, z, eyeHeight: eyeHeightMm * MM, yaw: yawRad, pitch: pitchRad,
      ...(crouched && { stance: "crouch" }),
    }, flying)) return false;
    this.company.end();
    this.pendingTeleport = null;
    this.courseRun?.reset();
    this.behind.recall(behind);
    this.setFovDeg(fovDeg);
    this.renderDirty = true;
    return true;
  }

  /** See the walk from behind the walker, themselves in the picture, or from their own eyes. */
  setWalkBehind(on: boolean): void {
    this.behind.set(on);
  }

  walkBehind(): boolean {
    return this.behind.isOn();
  }

  onWalkBehindChange(listener: (on: boolean) => void): () => void {
    return this.behind.onChange(listener);
  }

  /** Show or hide the first-person hand meshes during Walk. Local viewer preference only. */
  setWalkShowHands(shown: boolean): void {
    const next = Boolean(shown);
    if (next === this.walkShowHands()) return;
    this.walkShowHandsOn = next;
    this.walkUse?.hands.setShown(next);
    this.renderDirty = true;
    if (this.walkShowHandsListeners) {
      for (const listener of this.walkShowHandsListeners) listener(next);
    }
  }

  /** Whether first-person hand meshes are shown during Walk (true by default). */
  walkShowHands(): boolean {
    return this.walkShowHandsOn !== false;
  }

  /** Hear when first-person hand visibility changes. Returns an unsubscribe. */
  onWalkShowHandsChange(listener: (shown: boolean) => void): () => void {
    const listeners = (this.walkShowHandsListeners ??= new Set());
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  /** Where in the picture the walker aims, told as it changes. */
  onWalkAim(listener: (aim: WalkAim) => void): () => void {
    return this.behind.onAim(listener);
  }

  /** Project a walk overlay while the camera is still at the pose used for the picture. */
  onWalkFrame(listener: () => void): () => void {
    this.walkFrames.add(listener);
    this.requestRedraw();
    return () => { this.walkFrames.delete(listener); };
  }

  /** Follow the local walker and only the people already sharing this walk. */
  onWalkMap(listener: (frame: WalkMapFrame) => void): () => void {
    const step = followWalkMap(listener);
    this.mapStep = step;
    return () => { if (this.mapStep === step) this.mapStep = undefined; };
  }

  /** Whose walk this is, so they see themselves in the colour and with the face others do. */
  nameWalker(self: WalkSelf): void {
    this.behind.name(self);
    this.avatars.who(self.id);
    this.dressWalker();
  }

  /** Only flight mode transitions, independent of position updates. */
  onGameFlightChange(listener: (active: boolean) => void): () => void {
    this.gameFlightListeners.add(listener);
    return () => this.gameFlightListeners.delete(listener);
  }

  onGameWalkChange(listener: (active: boolean) => void): () => void {
    this.gameWalkListeners.add(listener);
    return () => this.gameWalkListeners.delete(listener);
  }

  /**
   * Drop the 3D perspective camera directly to an interior/exterior vantage point
   * in kernel millimetres (e.g. a room eye-level walkthrough spawn).
   */
  teleportCamera(
    xMm: number,
    yMm: number,
    zMm: number,
    yawDeg = 0,
    pitchDeg = 0,
  ): void {
    if (this.mode !== "3d") return;
    const [sx, sy, sz] = kernelToScene(xMm, yMm, zMm);
    const yawRad = (yawDeg * Math.PI) / 180;
    const pitchRad = THREE.MathUtils.clamp((pitchDeg * Math.PI) / 180, -1.4, 1.4);
    const dx = -Math.sin(yawRad) * Math.cos(pitchRad);
    const dy = Math.sin(pitchRad);
    const dz = -Math.cos(yawRad) * Math.cos(pitchRad);
    if (this.gameWalkOn) {
      this.pendingTeleport = null;
      this.perspective.position.set(sx, sy, sz);
      this.perspective.lookAt(sx + dx, sy + dy, sz + dz);
      this.gameWalk.resetFromCamera();
      this.courseRun?.reset();
    } else {
      const target = new THREE.Vector3(sx + dx * 4, sy + dy * 4, sz + dz * 4);
      this.pendingTeleport = { eye: new THREE.Vector3(sx, sy, sz), target };
      // An off-centre orbit pin leaves a focal offset that setLookAt alone would preserve.
      void this.controls.setFocalOffset(0, 0, 0, true);
      void this.controls.setLookAt(sx, sy, sz, target.x, target.y, target.z, true);
    }
    this.renderDirty = true;
  }

  /**
   * True when the 3D camera isn't standing in the building: orthographic, outside it, or with no
   * floor within standing height below. `enterWalk` then picks the place to start.
   */
  isCameraAerial(): boolean {
    if (this.mode !== "3d") return true;
    if (this.projection === "orthographic") return true;
    const cam = this.perspective.position;
    const planes = this.renderer.clippingPlanes;
    const overFloor = () => this.floorBelow([this.nativeRoot, this.referenceRoot], index => {
      const down = new THREE.Raycaster(cam, new THREE.Vector3(0, -1, 0), 0, 2.6);
      return down.intersectObjects(index.forRays(cam.x, cam.z, 0.35), false)
        .some(({ point }) => keptByPlanes(planes, point));
    });
    // How high a cropped view's lowest floor is says nothing about the building's, so look for the floor itself.
    if (planes.length > 0) return !overFloor();
    const box = this.authoredBox();
    if (box.isEmpty()) return cam.y > 4.2;
    const margin = 6;
    if (
      cam.x < box.min.x - margin ||
      cam.x > box.max.x + margin ||
      cam.z < box.min.z - margin ||
      cam.z > box.max.z + margin
    ) {
      return true;
    }
    if (cam.y - box.min.y <= 4.2) return false;
    // Higher up: an upper floor is still a floor to stand on.
    return !overFloor();
  }

  /**
   * Start walking. From a view already standing on a floor, right there; from anywhere else, in the
   * room being looked at, or the ground floor's largest room when the whole building is in view.
   * `place` spreads people who enter together; left out, each picks one at random so they rarely share a spot.
   */
  enterWalk(place = Math.floor(Math.random() * 16)): void {
    if (this.mode !== "3d" || this.gameWalkOn) return;
    if (!this.isCameraAerial()) return this.setGameWalk(true);
    const target = this.controls.getTarget(new THREE.Vector3());
    const box = this.authoredBox();
    const whole = box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length();
    const zoomedIn = this.camera().position.distanceTo(target) < whole / 2;
    const elements = this.lastAuthored?.view.elements;
    const planes = this.renderer.clippingPlanes;
    const v = new THREE.Vector3();
    const start = elements && walkStart(elements, {
      place,
      radiusMm: this.walkBody()?.radiusMm,
      shown: (id) => this.solidsById.has(id) && !this.hiddenElements.has(id),
      ...(planes.length > 0 ? { drawnAt: ({ x, y }, floorMm) => keptByPlanes(planes, v.set(x * MM, floorMm * MM + CROP_FLOOR_M, -y * MM)) } : {}),
      ...(zoomedIn ? { near: { x: target.x / MM, y: -target.z / MM } } : {}),
    });
    if (start) {
      const y = start.floorMm * MM;
      this.dropIntoGameWalk(
        { x: start.at.x * MM, y, z: -start.at.y * MM },
        { x: start.toward.x * MM, y, z: -start.toward.y * MM },
      );
    } else {
      this.dropIntoGameWalk({ x: target.x, y: box.isEmpty() ? 0 : box.min.y, z: target.z });
    }
  }

  /**
   * Drop the user straight into first-person Game Walk at `point` (scene metres,
   * floor elevation), looking horizontally toward `lookTarget` or the building center.
   */
  dropIntoGameWalk(
    point: { readonly x: number; readonly y: number; readonly z: number },
    lookTarget?: { readonly x: number; readonly y: number; readonly z: number },
  ): void {
    if (this.mode !== "3d") return;
    if (this.projection !== "perspective") this.setProjection("perspective");
    const eyeY = point.y + 1.68;
    let tx = lookTarget?.x;
    let tz = lookTarget?.z;
    if (tx === undefined || tz === undefined) {
      const box = this.authoredBox();
      if (box && !box.isEmpty()) {
        const c = box.getCenter(new THREE.Vector3());
        if (Math.hypot(c.x - point.x, c.z - point.z) > 1.0) {
          tx = c.x;
          tz = c.z;
        }
      }
    }
    if (tx === undefined || tz === undefined) {
      tx = point.x;
      tz = point.z - 4.0;
    }
    this.perspective.position.set(point.x, eyeY, point.z);
    this.perspective.lookAt(tx, eyeY, tz);
    this.perspective.updateMatrixWorld();
    void this.controls.setLookAt(point.x, eyeY, point.z, tx, eyeY, tz, false);
    this.setGameWalk(true);
  }

  /** One frame of a held arrow key. */
  private stepLook(delta: number) {
    if (this.walk.look.size === 0 || !this.controls.enabled || !Number.isFinite(delta) || delta <= 0) return;
    const { left, up } = this.walk.turn(Math.min(delta, WALK_MAX_FRAME_SECONDS));
    this.controls.turnBy(left, up);
  }

  /** One frame of a walk, before the controls update: how far the held keys carry the eye and the orbit point together. */
  private stepWalk(delta: number) {
    this.stepLook(delta);
    // Navigation is off (an overlay is dragging a grip): the eye holds, keys held or not.
    if (!this.controls.enabled || !Number.isFinite(delta) || delta <= 0) return;
    // No walk on and no speed left to ease out.
    if (!this.walkOn && this.walk.resting) return;
    // A long frame (the tab was away, a stall) is one short step, not a leap.
    const step = Math.min(delta, WALK_MAX_FRAME_SECONDS);
    // The camera never rolls (its up is the world's up), so its screen-right lies on the ground plane, and facing is screen-up on that plane.
    this.walkRight.set(1, 0, 0).applyQuaternion(this.camera().quaternion).setY(0);
    if (this.walkRight.lengthSq() <= 1e-12) return;
    this.walkRight.normalize();
    this.walkForward.crossVectors(WALK_UP, this.walkRight);
    const by = this.walk.step(step, this.walkForward, this.walkRight, this.controls.distance, this.walkStep);
    this.controls.walkBy(by);
  }

  /** Clip to a view's plan crop box (kernel mm), at every height. Null removes it. */
  setPlanCrop(crop: { min: { x: number; y: number }; max: { x: number; y: number } } | null) {
    this.sectionPlanes = crop
      ? [
          new THREE.Plane(new THREE.Vector3(1, 0, 0), -crop.min.x * MM),
          new THREE.Plane(new THREE.Vector3(-1, 0, 0), crop.max.x * MM),
          new THREE.Plane(new THREE.Vector3(0, 0, -1), -crop.min.y * MM),
          new THREE.Plane(new THREE.Vector3(0, 0, 1), crop.max.y * MM),
        ]
      : [];
    this.applyClipping();
  }

  /** Clip everything outside the box (scene metres). Null removes the section. */
  setSectionBox(box: THREE.Box3 | null) {
    this.sectionPlanes = box
      ? [
          new THREE.Plane(new THREE.Vector3(1, 0, 0), -box.min.x),
          new THREE.Plane(new THREE.Vector3(-1, 0, 0), box.max.x),
          new THREE.Plane(new THREE.Vector3(0, 1, 0), -box.min.y),
          new THREE.Plane(new THREE.Vector3(0, -1, 0), box.max.y),
          new THREE.Plane(new THREE.Vector3(0, 0, 1), -box.min.z),
          new THREE.Plane(new THREE.Vector3(0, 0, -1), box.max.z),
        ]
      : [];
    this.applyClipping();
  }

  private applyClipping() {
    this.renderer.clippingPlanes = [...(this.cutPlane ? [this.cutPlane] : []), ...this.sectionPlanes, ...this.cropBoxPlanes];
    this.invalidateShadows();
    void this.fragments.update(true);
  }

  /** Draw the cut in the same lit scene, outside the authored and pickable roots. */
  private syncCropCaps() {
    this.assetCapsDirty = false;
    // The cut faces come with the last of the drawing.
    if (this.disposed || this.mode !== "3d" || !this.cropBoxPlanes?.length || this.visualStyle === "wireframe" || !this.nativeEntries.length || this.waiting?.size) {
      this.cropCaps?.dispose();
      this.cropCaps = null;
      return;
    }
    if (this.cropCaps?.draws !== this.nativeEntries) {
      this.cropCaps?.dispose();
      this.cropCaps = new CropCaps(this.nativeEntries);
      this.scene.add(this.cropCaps.root);
    }
    this.cropCaps.update(this.cropBoxPlanes);
    this.renderDirty = true;
  }

  /** Read the current 3D crop box and its crop/outline visibility switches (for clean preview/export restore). */
  getCropBoxState(): { readonly box: CropBox3d | null; readonly crop: boolean; readonly show: boolean } {
    return {
      box: this.cropBox,
      crop: this.cropOn,
      show: this.cropOutline.object.visible,
    };
  }

  /**
   * The 3D crop box (kernel mm): `crop` clips everything outside it (linked
   * models, authored work, previews; picking skips what is clipped away),
   * `show` draws its outline and lets `cropGrips` report its face grips.
   * Null removes both.
   */
  setCropBox(box: CropBox3d | null, opts: { readonly crop: boolean; readonly show: boolean } = { crop: true, show: true }) {
    this.cropBox = box;
    this.cropOn = opts.crop;
    this.cropOutline.set(box && opts.show ? box : null);
    this.syncCropBox();
    for (const listener of this.cameraListeners) listener();
  }

  /** Crop at the page's box, or that of the view a walk wears. */
  private syncCropBox(): void {
    const box = this.worn ? this.worn.crop : this.cropBox;
    const on = this.worn ? this.worn.view.props?.cropView !== false : this.cropOn;
    // 3 mm outward render epsilon prevents GPU clipping-plane z-shredding on model faces lying flush on the crop box boundary.
    const planes = box && on ? cropBoxScenePlanes(box, 3) : [];
    const changed = planes.length !== this.cropBoxPlanes.length || planes.some((plane, i) => {
      const before = this.cropBoxPlanes[i];
      return !before || !plane.equals(before);
    });
    this.cropBoxPlanes = planes;
    this.applyClipping();
    if (changed) this.syncCropCaps();
  }

  /** Someone walking through a cropped view sees the building, not the box that crops it. */
  private get cropToolShown(): boolean {
    return this.cropOutline.object.visible && !this.gameWalkOn;
  }

  /** The crop box's face grips on the canvas (px from its top-left); null when the box is hidden, in plan or while walking. */
  cropGrips(): GripOnScreen[] | null {
    if (!this.cropBox || !this.cropToolShown || this.mode === "plan") return null;
    const { width, height } = this.size();
    return gripsOnScreen(this.cropBox, this.camera(), width, height);
  }

  /** How far (mm, outward) a face grip dragged to this pointer moves the face of `box` (the shown box by default); null when the pointer looks straight along the face's normal. */
  cropFaceOffsetAt(face: CropFace, clientX: number, clientY: number, box: CropBox3d | null = this.cropBox): number | null {
    if (!box) return null;
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera());
    return faceDragOffsetMm(box, face, this.raycaster.ray);
  }

  /** Everything loaded and drawn (linked models included), kernel mm; null when nothing is. */
  async sceneExtentMm(): Promise<Aabb3 | null> {
    const box = await this.sceneBox();
    if (box.isEmpty()) return null;
    return { min: { x: box.min.x / MM, y: -box.max.z / MM, z: box.min.y / MM }, max: { x: box.max.x / MM, y: -box.min.z / MM, z: box.max.y / MM } };
  }

  /** The 3D camera as a saved 3D view stores it (kernel mm). Null in plan. */
  camera3dState(): View3dCamera | null {
    if (this.mode === "plan") return null;
    const camera = this.camera3d();
    camera.updateMatrixWorld();
    const target = new THREE.Vector3();
    this.controls.getTarget(target);
    // An off-centre orbit pin moves `controls.getTarget()` to the pivot while keeping the picture
    // still via a focal offset. Project onto the camera's true viewing axis so saving and restoring
    // (with the focal offset cleared) preserves the exact viewing direction on the first round trip.
    const dist = Math.max(camera.position.distanceTo(target), 0.01);
    const ahead = camera.position.clone().addScaledVector(camera.getWorldDirection(new THREE.Vector3()), dist);
    const k = (v: THREE.Vector3) => ({ x: v.x / MM, y: -v.z / MM, z: v.y / MM });
    const ortho = this.orthoView;
    return { eye: k(camera.position), target: k(ahead), up: { x: 0, y: 0, z: 1 }, fovDeg: this.perspective.fov, orthoHeightMm: (ortho.top - ortho.bottom) / ortho.zoom / MM };
  }

  /** Drive the live camera in kernel mm. Ordinary camera updates stream fragments during playback. */
  beginCameraMotion(route?: readonly Point3[], onStop?: () => void) {
    if (this.disposed || this.paused || this.mode === "plan" || this.pointerClaimed() || !this.controls.enabled) return null;
    this.releaseCameraMode();
    this.walk.stop();
    const previous = this.projection;
    this.setProjection("perspective");
    const controls = this.controls;
    controls.stop();
    controls.clearFallbackPivot();
    controls.clearPassThrough();
    this.emitPassThrough(false);
    void controls.setFocalOffset(0, 0, 0, false);
    const releasePointer = this.claimPointer("Camera tools");
    const guide = route?.length ? cameraRouteGuide(this.scene, route, this.palette.css("selection")) : null;
    let lastPose: { eye: Point3; target: Point3 } | null = null;
    let active = true;
    const finish = () => {
      if (!active) return;
      active = false;
      guide?.dispose();
      releasePointer();
      if (this.disposed || this.controls !== controls) return;
      this.setProjection(previous);
      for (const listener of this.cameraSettledListeners) listener();
    };
    const releaseMode = this.claimCameraMode("camera-tools", () => {
      finish();
      onStop?.();
    });
    return {
      look: ({ eye, target }: { eye: Point3; target: Point3 }) => {
        if (!active) return false;
        if (lastPose && samePoint(eye, lastPose.eye, 0) && samePoint(target, lastPose.target, 0)) return true;
        lastPose = { eye, target };
        guide?.move(target);
        this.orbitPointPinned = true;
        void controls.setLookAt(...kernelToScene(eye.x, eye.y, eye.z), ...kernelToScene(target.x, target.y, target.z), false);
        controls.update(0);
        return true;
      },
      release: () => {
        releaseMode();
        finish();
      },
    };
  }

  /** Where the plan camera looks and how far it is zoomed; null outside plan. `setPlanCamera` puts it back. */
  planCameraState(): PlanCameraState | null {
    if (this.mode !== "plan") return null;
    const target = this.controls.getTarget(new THREE.Vector3(), true);
    return { targetX: target.x, targetZ: target.z, halfHeight: this.ortho.top, zoom: this.ortho.zoom };
  }

  /** Look at the plan exactly as `planCameraState` read it: same centre, same zoom. */
  async setPlanCamera(state: PlanCameraState) {
    if (this.mode !== "plan") this.setMode("plan");
    this.planFitted = null;
    this.ortho.top = state.halfHeight;
    this.ortho.bottom = -state.halfHeight;
    this.resize();
    const center = new THREE.Vector3(state.targetX, 0, state.targetZ);
    const eye = this.planEye(center);
    await this.controls.setLookAt(eye.x, 200, eye.z, center.x, 0, center.z, false);
    await this.controls.zoomTo(state.zoom, false);
    await this.fragments.update(true);
  }

  /** Look from a saved 3D view's camera (kernel mm). The projection is set separately (`setProjection`). */
  async setCamera3d(camera: View3dCamera, animate = false) {
    if (this.mode === "plan") this.setMode("3d");
    const s = (q: View3dCamera["eye"]) => new THREE.Vector3(q.x * MM, q.z * MM, -q.y * MM);
    const eye = s(camera.eye);
    const target = s(camera.target);
    const clampedFov = Math.min(120, Math.max(5, camera.fovDeg));
    const fovChanged = Math.abs(this.perspective.fov - clampedFov) > 1e-6;
    if (fovChanged) {
      this.perspective.fov = clampedFov;
      this.perspective.updateProjectionMatrix();
      this.fovDirty = false;
    }
    const moving = this.controls.setLookAt(eye.x, eye.y, eye.z, target.x, target.y, target.z, animate);
    const cam = this.camera3d();
    if (cam instanceof THREE.OrthographicCamera) {
      await Promise.all([moving, this.controls.zoomTo((cam.top - cam.bottom) / Math.max(1e-6, camera.orthoHeightMm * MM), animate)]);
    } else await moving;
    // The plan conversion may have left a focal offset behind (a pinned orbit point kept its
    // screen place): setLookAt does not clear one, so the restored view would aim off its
    // target and read as a small turn. Clear it and let it apply before re-pinning, because
    // setOrbitPoint keeps the point where it currently sits on screen. The saved camera is
    // the truth; the pin follows it.
    void this.controls.setFocalOffset(0, 0, 0, false);
    this.controls.update(0);
    if (this.orbitPointPinned) {
      pinOrbitPoint(this.controls, target);
      this.controls.update(0);
    }
    if (fovChanged) {
      for (const listener of this.cameraListeners) listener();
      for (const listener of this.cameraSettledListeners) listener();
    }
    await this.fragments.update(true);
  }

  /** Bounding box of everything visible (references + authored), scene metres. */
  async sceneBox(): Promise<THREE.Box3> {
    const box = (await this.referencesBox()).clone();
    box.union(new THREE.Box3().setFromObject(this.nativeRoot));
    return box;
  }

  /** The visible references' combined box (outliers trimmed), cached until a reference is added, removed, shown or hidden. */
  private referencesBox(): Promise<THREE.Box3> {
    if (this.referencesBoxCache) return this.referencesBoxCache;
    const measuring = (async () => {
      const box = new THREE.Box3();
      const items: THREE.Box3[] = [];
      for (const { model } of this.references.values()) {
        if (!model.object.visible) continue;
        // Boxes come back in world space (the model's placement already applied).
        for (const item of await model.getBoxes()) items.push(item);
      }
      for (const b of robustCore(items)) box.union(b);
      return box;
    })();
    this.referencesBoxCache = measuring;
    // A failure isn't an answer: the next caller measures again.
    measuring.catch(() => {
      if (this.referencesBoxCache === measuring) this.referencesBoxCache = null;
    });
    return measuring;
  }

  /** Active depth profile (`"standard"` for ordinary buildings, `"site-scale"` for kilometre-scale sites). */
  getDepthProfile(): DepthProfile {
    return this.depthProfile;
  }

  /**
   * Synchronize camera far planes and hardware reversed-Z depth mode with the combined float64
   * extent of authored geometry, site context, and linked references. Ordinary building models
   * (radius <= 1.5 km) stay in `"standard"` mode with zero WebGL state or shader changes.
   */
  private syncDepthProfile(): void {
    const prev = this.depthProfile;
    const sceneRadiusM = Math.max(
      this.nativeExtentRadiusM ?? 0,
      this.siteContextExtentRadiusM ?? 0,
      this.referenceExtentRadiusM ?? 0,
    );
    const next = resolveDepthProfile({
      sceneRadiusM,
      supportsReversedDepth: this.renderer ? supportsReversedDepthBuffer(this.renderer) : false,
      baseFarM: DEFAULT_FAR_M,
    });
    this.depthProfile = next;

    if (this.perspective && this.perspective.far !== next.farM) {
      this.perspective.far = next.farM;
      this.perspective.updateProjectionMatrix();
    }
    const orthoHalfDepth = Math.max(5000, next.farM);
    if (this.orthoView && (this.orthoView.far !== orthoHalfDepth || this.orthoView.near !== -orthoHalfDepth)) {
      this.orthoView.near = -orthoHalfDepth;
      this.orthoView.far = orthoHalfDepth;
      this.orthoView.updateProjectionMatrix();
    }

    const cameras = [this.perspective, this.ortho, this.orthoView].filter(
      (cam): cam is THREE.PerspectiveCamera | THREE.OrthographicCamera => Boolean(cam),
    );
    const reversedChanged = this.renderer
      ? applyReversedDepthMode(this.renderer, cameras, next.reversedDepth)
      : false;
    const modeChanged =
      prev !== undefined && (prev.mode !== next.mode || Math.abs(prev.farM - next.farM) > 1e-6);

    if (reversedChanged) {
      // Three.js sets shadow.map.depthTexture.compareFunction only when allocating a shadow map.
      // Dispose the sun's map so the next render creates it with the matching compare direction.
      if (this.sunLight?.shadow?.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
      this.invalidateShadows();
      this.renderDirty = true;
    }

    if (reversedChanged || modeChanged) {
      this.renderDirty = true;
    }

    if ((reversedChanged || modeChanged) && this.mode === "3d" && this.visualStyle === "realistic") {
      this.syncRealisticPipeline();
    }
  }

  /**
   * Until a click or a wheel zoom chooses the orbit point, orbit about the
   * middle of the model (the project origin until something is loaded or
   * drawn). Moves the orbit point only; the camera stays where it is. Also
   * sizes the zoom floor to the model.
   */
  private async refreshOrbitFallback() {
    if (this.disposed) return;
    const measuring = this.referencesBox();
    const refBox = await measuring;
    // A link can move or be hidden while its worker is still measuring the old placement.
    if (this.disposed || this.referencesBoxCache !== measuring) return;
    if (!refBox.isEmpty()) {
      const fx = Math.max(Math.abs(refBox.min.x), Math.abs(refBox.max.x));
      const fy = Math.max(Math.abs(refBox.min.y), Math.abs(refBox.max.y));
      const fz = Math.max(Math.abs(refBox.min.z), Math.abs(refBox.max.z));
      this.referenceExtentRadiusM = Math.hypot(fx, fy, fz);
    } else {
      this.referenceExtentRadiusM = 0;
    }
    this.syncDepthProfile();
    const box = await this.sceneBox();
    if (this.disposed || this.referencesBoxCache !== measuring) return;
    this.zoomFloor = zoomFloorFor(box);
    this.controls.zoomFloor = this.zoomFloor;
    // Checked after the boxes load: the view may have gone to plan, had a point set or closed meanwhile.
    if (!this.orbitsAboutModel()) return;
    this.controls.requestFallbackPivot(chooseOrbitPivot(null, box, this.projectOrigin));
  }

  private orbitsAboutModel(): boolean {
    return this.mode !== "plan" && !this.orbitPointPinned && !this.disposed;
  }

  /**
   * Set the 3D orbit point (a completed click's surface hit, scene metres), or
   * null to go back to the middle of the model. Only the orbit target changes;
   * the camera does not move. Ignored in plan. The wheel sets it too: each
   * zoom makes the point it zoomed toward the orbit point.
   */
  setOrbitPoint(point: Vec3Tuple | null) {
    if (this.mode === "plan" || this.disposed) return;
    if (point) {
      this.orbitPointPinned = true;
      this.controls.clearFallbackPivot();
      pinOrbitPoint(this.controls, new THREE.Vector3(...point));
    } else {
      this.orbitPointPinned = false;
      void this.refreshOrbitFallback();
    }
    for (const listener of this.cameraListeners) listener();
  }

  /** True once a click or a zoom has chosen the orbit point (until it is reset). */
  hasOrbitPoint(): boolean {
    return this.orbitPointPinned;
  }

  /** Where the orbit point is on the canvas (px from its top-left); null in plan or when it is behind the camera. */
  orbitPointScreen(): { x: number; y: number } | null {
    if (this.mode === "plan") return null;
    return this.screenPointOf(this.orbitPoint());
  }

  /** A mouse or touch orbit is turning the 3D view right now (the orbit point's marker shows only then). */
  orbiting(): boolean {
    return this.mode !== "plan" && this.controls.orbiting;
  }

  /**
   * The wheel's question: the nearest visible, unclipped surface along the
   * pointer's ray. Authored solids answer at once. Linked models cast rays
   * asynchronously, so they answer from the last cast while its hit still
   * lies on the ray (zooming toward the pointer keeps it there), and a new
   * cast starts for the next notch when it does not.
   */
  private readonly zoomAnchorAt = (query: ZoomAnchorQuery): THREE.Vector3 | null => {
    const native = this.nativeAlong(query.ray);
    const linked = this.linkedAlong(query);
    if (!native || !linked) return native ?? linked;
    const from = query.ray.origin;
    return native.distanceToSquared(from) <= linked.distanceToSquared(from) ? native : linked;
  };

  private nativeAlong(ray: THREE.Ray): THREE.Vector3 | null {
    this.anchorRaycaster.ray.copy(ray);
    const planes = this.renderer.clippingPlanes;
    for (const h of this.anchorRaycaster.intersectObjects(this.nativeRoot.children, true)) {
      if (!(h.object instanceof THREE.Mesh || h.object instanceof THREE.InstancedMesh)) continue;
      if (!shownInScene(h.object) || !keptByPlanes(planes, h.point)) continue;
      return h.point.clone();
    }
    return null;
  }

  private linkedAlong(query: ZoomAnchorQuery): THREE.Vector3 | null {
    if (this.references.size === 0) return null;
    const hit = this.linkedAnchor && liesOnRay(query.ray, this.linkedAnchor) ? this.linkedAnchor : null;
    const missedHere = this.linkedMiss !== null && sameRay(this.linkedMiss, query.ray);
    if (!hit && !missedHere) this.castLinked(query);
    return hit;
  }

  private castLinked(query: ZoomAnchorQuery) {
    if (this.linkedCast) return;
    const { camera } = query;
    const ray = query.ray.clone();
    const mouse = new THREE.Vector2(query.clientX, query.clientY);
    this.linkedCast = (async () => {
      let best: { point: THREE.Vector3; distance: number } | null = null;
      for (const { model } of this.references.values()) {
        if (!model.object.visible) continue;
        const result = await model.raycast({ camera, mouse, dom: this.renderer.domElement });
        if (result && (!best || result.distance < best.distance)) best = { point: result.point.clone(), distance: result.distance };
      }
      if (this.disposed) return;
      this.linkedAnchor = best?.point ?? null;
      this.linkedMiss = best ? null : ray;
    })()
      .catch((err: unknown) => console.error("[ModelViewer3D] wheel zoom ray cast on a linked model failed; zooming toward the orbit plane", err))
      .finally(() => {
        this.linkedCast = null;
      });
  }

  /** Bounding box of the authored (editable) model, scene metres; empty when there is none. */
  authoredBox(): THREE.Box3 {
    return new THREE.Box3().setFromObject(this.nativeRoot);
  }

  /** The authored work plus `marginM` of its surroundings, or the whole scene when nothing is authored. */
  async workBox(marginM = 30): Promise<THREE.Box3> {
    const work = this.authoredBox();
    const scene = await this.sceneBox();
    if (work.isEmpty()) return scene;
    const box = work.clone().expandByVector(new THREE.Vector3(marginM, 0, marginM));
    box.min.y = scene.min.y;
    box.max.y = scene.max.y;
    return box;
  }

  /**
   * `followInsets: false`: a panel opening over the canvas later leaves the camera where it is. The whole
   * model's plan opens framed, and selecting in it opens Properties: re-framing for that panel moved the
   * drawing between a click and the drag after it, so the drag landed beside what was just selected.
   */
  async frame(box?: THREE.Box3, animate = true, opts: { readonly followInsets?: boolean } = {}) {
    this.controls.clearPassThrough();
    this.emitPassThrough(false);
    const found = box ?? (await this.sceneBox());
    // Nothing linked or drawn yet: frame a room-sized area at the origin so a first part is visible when placed.
    const target = found.isEmpty() ? new THREE.Box3(new THREE.Vector3(-10, 0, -10), new THREE.Vector3(10, 3, 10)) : found;
    if (this.mode === "plan") {
      await this.applyPlanFit(target, animate, opts.followInsets ?? true);
    } else {
      this.planFitted = null;
      // fitToBox snaps to an axis-aligned face; keep a three-quarter view instead.
      await this.controls.rotateTo(Math.PI * 0.8, Math.PI / 3.6, false);
      await this.controls.fitToSphere(target.getBoundingSphere(new THREE.Sphere()), animate);
    }
    await this.fragments.update(true);
  }

  /** Fit a plan rectangle to the uncovered canvas and remember it until someone pans or zooms. */
  private async applyPlanFit(box: THREE.Box3, animate: boolean, followInsets: boolean) {
    const fit = planFit({ minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z }, this.planUpDeg, this.size(), this.frameInsets);
    this.ortho.top = fit.half;
    this.ortho.bottom = -fit.half;
    const center = new THREE.Vector3(fit.center.x, 0, fit.center.z);
    this.planFitted = { box: box.clone(), center, followInsets };
    this.resize();
    const eye = this.planEye(center);
    await this.controls.setLookAt(eye.x, 200, eye.z, center.x, 0, center.z, animate);
    await this.controls.zoomTo(1, animate);
  }

  /** The last plan fit still stands: the camera sits where it put it, at zoom 1. */
  private planFitHolds(): boolean {
    if (this.mode !== "plan" || !this.planFitted) return false;
    const target = this.controls.getTarget(new THREE.Vector3(), true);
    return Math.abs(this.ortho.zoom - 1) < 1e-3 && Math.hypot(target.x - this.planFitted.center.x, target.z - this.planFitted.center.z) < 1e-3;
  }

  /**
   * Canvas edges (px) covered by panels drawn over it. A plan that was just
   * framed is framed again into the part still visible, so a crop box never
   * opens with a side (and its grip) under the properties panel.
   */
  setFrameInsets(insets: FrameInsets) {
    const same = insets.left === this.frameInsets.left && insets.right === this.frameInsets.right && insets.top === this.frameInsets.top && insets.bottom === this.frameInsets.bottom;
    if (same) return;
    const refit = this.planFitHolds() && this.planFitted?.followInsets === true;
    this.frameInsets = insets;
    if (refit && this.planFitted) void this.applyPlanFit(this.planFitted.box, false, true).catch((err: unknown) => console.error("[ModelViewer3D] re-framing the plan for the panel failed", err));
  }

  async lookAtPoint(point: THREE.Vector3, distance: number) {
    await this.lookFrom(new THREE.Vector3(point.x + distance * 0.7, point.y + distance * 0.6, point.z + distance * 0.7), point, true);
  }

  // ---------------------------------------------------------------- orientation

  /** The 3D camera's angles (see orientation.ts); null while looking down in plan, where there is nothing to turn. */
  orientation(): Orientation | null {
    if (this.mode === "plan") return null;
    return { azimuth: this.controls.azimuthAngle, polar: this.controls.polarAngle };
  }

  /** Turn the camera to look from an orientation, the short way round, about the current orbit point (the point a click set, else the middle of the model). */
  async orientTo(target: Orientation) {
    if (this.mode === "plan") return;
    await this.controls.rotateTo(nearestTurn(this.controls.azimuthAngle, target.azimuth), target.polar, true);
  }

  /** Orbit by an angle (dragging the axis navigator). Free: it never settles on a preset view. */
  orbitBy(azimuth: number, polar: number) {
    if (this.mode === "plan" || !this.controls.enabled) return;
    void this.controls.rotate(azimuth, polar, true);
  }

  /** Everything visible, as a kernel plan rectangle in mm; null when nothing is loaded or drawn. */
  async sceneRectMm(): Promise<PlanRectMm | null> {
    const box = await this.sceneBox();
    if (box.isEmpty()) return null;
    return { min: { x: Math.round(box.min.x / MM), y: Math.round(-box.max.z / MM) }, max: { x: Math.round(box.max.x / MM), y: Math.round(-box.min.z / MM) } };
  }

  // ---------------------------------------------------------------- origin and orientation

  /**
   * Put the origin marker at a scene point and show or hide it. Its arrows are
   * drawn here; the overlay draws the axis lines and label from `originGizmoScreen`.
   */
  setOriginGizmo(position: Vec3Tuple, visible: boolean) {
    this.origin.position.set(...position);
    this.origin.visible = visible;
    this.originAxes.position.set(...position);
    this.originAxes.visible = visible && this.mode === "3d";
    for (const listener of this.cameraListeners) listener();
  }

  /** True when the 3D viewport renders depth-aware origin axis lines (dimmed behind building geometry). */
  usesDepthAwareOriginAxes(): boolean {
    return this.mode === "3d";
  }

  /** Where the origin marker and its axis lines are on the canvas (px from its top-left); null while hidden. */
  originGizmoScreen(): GizmoScreen | null {
    if (!this.origin.visible) return null;
    const { width, height } = this.size();
    return gizmoScreen(this.camera(), this.origin.position, width, height);
  }

  /** The marker handle under a client point: the point (move in plan), an arrow (move along it), or null. */
  originHandleAt(clientX: number, clientY: number): GizmoHandle | null {
    const screen = this.originGizmoScreen();
    if (!screen) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    return gizmoHandleAt(screen, { x: clientX - rect.left, y: clientY - rect.top });
  }

  /** Where a scene point (metres) is on the canvas (px from its top-left); null when it's behind the camera. */
  screenPointOf(position: Vec3Tuple): { x: number; y: number } | null {
    const { width, height } = this.size();
    return pointOnScreen(this.camera(), new THREE.Vector3(...position), width, height);
  }

  /** Where a scene point (metres) is in page (client) pixels; null when it's behind the camera. */
  clientPointOf(position: Vec3Tuple): { x: number; y: number } | null {
    const p = this.screenPointOf(position);
    if (!p) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + p.x, y: rect.top + p.y };
  }

  /** The project origin (scene metres): what the 3D view orbits around while no orbit point is chosen and nothing is loaded or drawn. */
  setProjectOrigin(position: Vec3Tuple) {
    this.projectOrigin.set(...position);
    void this.refreshOrbitFallback();
  }

  /** What the 3D view orbits about now: the point the last click or wheel zoom chose, else the middle of the model. */
  orbitPoint(): Vec3Tuple {
    // setOrbitPoint moves the controls' target onto the point without moving the camera.
    const out = new THREE.Vector3();
    this.controls.getTarget(out);
    return [out.x, out.y, out.z];
  }

  /**
   * Which way is up in plan: degrees clockwise from plan north (0 = plan north
   * up; the true north angle puts true north up). Turns the open plan in place.
   */
  setPlanUp(deg: number) {
    if (deg === this.planUpDeg) return;
    this.planUpDeg = deg;
    if (this.mode !== "plan") return;
    const target = new THREE.Vector3();
    this.controls.getTarget(target);
    const enabled = this.controls.enabled;
    this.controls.dispose();
    this.ortho.up.copy(planUpVector(deg));
    this.controls = this.makeControls(this.ortho);
    const eye = this.planEye(target);
    void this.controls.setLookAt(eye.x, 200, eye.z, target.x, 0, target.z, false);
    this.controls.mouseButtons.left = CameraControls.ACTION.TRUCK;
    this.controls.touches.one = CameraControls.ACTION.TOUCH_TRUCK;
    this.controls.minPolarAngle = 0;
    this.controls.maxPolarAngle = 0;
    this.carryControlState(enabled);
    for (const { model } of this.references.values()) model.useCamera(this.camera());
    for (const listener of this.cameraListeners) listener();
  }

  getPlanUp(): number {
    return this.planUpDeg;
  }

  /** A hair below the target on screen, so a straight-down camera knows which way is up. */
  private planEye(target: THREE.Vector3): THREE.Vector3 {
    return target.clone().addScaledVector(planUpVector(this.planUpDeg), -0.0001);
  }

  // ---------------------------------------------------------------- picking

  private ndc(clientX: number, clientY: number): THREE.Vector2 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  }

  /**
   * Synchronous hit test against authored elements only. Pointer-down uses it so a
   * drag on ductwork can stop the camera before the camera starts moving.
   */
  pickNative(clientX: number, clientY: number, accept?: (elementId: string) => boolean): (Pick & { source: "native"; distance: number }) | null {
    // An 8" branch is a few pixels wide in plan; forgive a near miss.
    return pickPreferringSolid(
      PICK_TOLERANCE_PX,
      (dx, dy) => this.pickNativeExact(clientX + dx, clientY + dy, accept),
      () => (this.mode === "plan" ? this.pickPlanNearMiss(clientX, clientY, (id) => !this.isSeeThroughPick(id) && (!accept || accept(id))) : null),
    );
  }

  /** Drawn see-through over the model, so it loses a pick to anything solid under the pointer. */
  private isSeeThroughPick(elementId: string): boolean {
    const group = this.solidsById.get(elementId)?.[0]?.group;
    return group !== undefined && SEE_THROUGH_PICK_GROUPS.has(group);
  }

  /** A draw changed the solids: bring the footprint grid up to date when the page is idle, never inside the draw. */
  private markPlanFootprintsStale() {
    this.planFootprintsStale = true;
    if (this.planFootprintsIdle !== null || typeof window === "undefined") return;
    const run = () => {
      this.planFootprintsIdle = null;
      this.syncPlanFootprints();
    };
    this.planFootprintsIdle = typeof window.requestIdleCallback === "function" ? { id: window.requestIdleCallback(run, { timeout: 500 }), idle: true } : { id: window.setTimeout(run, 0), idle: false };
  }

  private syncPlanFootprints() {
    if (!this.planFootprintsStale) return;
    this.planFootprints.sync(this.solidsById);
    this.planFootprintsStale = false;
  }

  /** Plan: what lies between the tolerance rays (a receptacle under a pixel at a far zoom), by its footprint. */
  private pickPlanNearMiss(clientX: number, clientY: number, accept?: (elementId: string) => boolean): (Pick & { source: "native"; distance: number }) | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width === 0) return null;
    this.syncPlanFootprints();
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.ortho);
    const at = this.raycaster.ray.origin;
    const metresPerPx = (this.ortho.right - this.ortho.left) / this.ortho.zoom / rect.width;
    const planes = this.renderer.clippingPlanes;
    const v = new THREE.Vector3();
    const { hit } = this.planFootprints.nearMiss(
      { x: at.x, z: at.z },
      metresPerPx * PICK_NEAR_MISS_PX,
      (s) => !this.hiddenElements.has(s.elementId) && !this.hiddenGroups.has(s.group) && keptByPlanes(planes, v.set(s.center[0], s.center[1], s.center[2])) && (!accept || accept(s.elementId)),
    );
    if (!hit) return null;
    const point = new THREE.Vector3(at.x, hit.center[1], at.z);
    return { source: "native", elementId: asElementId(hit.elementId), point, distance: this.ortho.position.distanceTo(point) };
  }


  /**
   * `pickNative`, unless a linked model's surface is in front of it (from the
   * linked models' last cast on this ray): what hover names and a drag grabs
   * is what the person sees under the pointer.
   */
  pickNativeInFront(clientX: number, clientY: number, accept?: (elementId: string) => boolean): (Pick & { source: "native"; distance: number }) | null {
    const native = this.pickNative(clientX, clientY, accept);
    if (!native || this.references.size === 0) return native;
    const front = this.surfacePicker.pick(this.surfaceQuery(clientX, clientY));
    return nativeHiddenByLinked(front, native.distance, (id) => this.referenceToneOf(id)) ? null : native;
  }

  /**
   * Other exact, visible native hits under this plan point. Asked by Tab or by
   * a click confirming a cycle, never on an ordinary pointer move. Reuses
   * the native scene's ray intersection and linked-surface occlusion.
   */
  pickPlanOverlaps(clientX: number, clientY: number, accept: (id: string) => boolean): readonly NativeHit[] {
    if (this.mode !== "plan") return [];
    const front = this.references.size === 0 ? null : this.surfacePicker.pick(this.surfaceQuery(clientX, clientY));
    const picks = [];
    for (const hit of this.nativeHits(clientX, clientY, accept)) {
      if (!hit.seeThrough && !nativeHiddenByLinked(front, hit.pick.distance, (id) => this.referenceToneOf(id))) picks.push(hit.pick);
    }
    return uniquePlanPicks(picks);
  }

  private *nativeHits(clientX: number, clientY: number, accept?: (elementId: string) => boolean): Iterable<{ readonly pick: NativeHit; readonly seeThrough: boolean }> {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera());
    const planes = this.renderer.clippingPlanes;
    const previewPartId = this.positionPreview?.part.id ?? null;
    for (const h of this.raycaster.intersectObjects(this.nativePickRoots, true)) {
      if (!keptByPlanes(planes, h.point)) continue;
      if (!(h.object instanceof THREE.Mesh || h.object instanceof THREE.InstancedMesh)) continue;
      const id = this.hitElementId(h);
      if (typeof id !== "string" || (accept && !accept(id))) continue;
      // The saved meshes keep their id while a private pose is drawn. Only the
      // replacement's own ray hits are valid for that id until the preview clears.
      if (id === previewPartId && h.object.userData.positionPreview !== true) continue;
      const seeThrough = this.isSeeThroughPick(id);
      yield { pick: { source: "native", elementId: asElementId(id), point: h.point, distance: h.distance }, seeThrough };
    }
  }

  /** `accept` skips hits it rejects (a live preview's own pieces, for example) and looks behind them. */
  private pickNativeExact(clientX: number, clientY: number, accept?: (elementId: string) => boolean): { readonly solid: NativeHit | null; readonly seeThrough: NativeHit | null } | null {
    let seeThrough: NativeHit | null = null;
    for (const hit of this.nativeHits(clientX, clientY, accept)) {
      if (!hit.seeThrough) return { solid: hit.pick, seeThrough };
      seeThrough ??= hit.pick;
    }
    return seeThrough !== null ? { solid: null, seeThrough } : null;
  }

  async pick(clientX: number, clientY: number): Promise<Pick | null> {
    // Fragments converts client pixels itself (screenToCast); it does not take NDC.
    const mouse = new THREE.Vector2(clientX, clientY);
    const native = this.pickNative(clientX, clientY);
    let best: Pick | null = native ? { source: "native", elementId: native.elementId, point: native.point } : null;
    let bestDistance = native?.distance ?? Infinity;
    for (const [referenceId, { model }] of this.references) {
      if (!model.object.visible) continue;
      // Our own element under the pointer beats a halftone or see-through linked model, even nearer.
      if (!referenceMayWinPick(this.referenceToneOf(referenceId), native !== null)) continue;
      const result = await model.raycast({ camera: this.camera(), mouse, dom: this.renderer.domElement });
      if (result && result.distance < bestDistance) {
        best = { source: "reference", referenceId, localId: result.localId, point: result.point };
        bestDistance = result.distance;
      }
    }
    // A symbol is drawn on top of what it sits in (a receptacle on a wall): it wins a near tie.
    const marker = this.pickMarker(clientX, clientY);
    if (marker && marker.distance <= bestDistance + MARKER_PICK_SLACK_M) best = marker.pick;
    return best;
  }

  private pickMarker(clientX: number, clientY: number): { pick: Pick & { source: "marker" }; distance: number } | null {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera());
    const visible = [...this.markers.values()].filter((m) => m.group.visible).map((m) => m.group);
    const planes = this.renderer.clippingPlanes;
    for (const h of this.raycaster.intersectObjects(visible, true)) {
      if (!(h.object instanceof THREE.Sprite) || !h.object.visible) continue;
      if (!keptByPlanes(planes, h.point)) continue;
      const { markerId, referenceId } = h.object.userData;
      if (typeof markerId === "string" && typeof referenceId === "string") {
        return { pick: { source: "marker", referenceId, markerId, point: h.point }, distance: h.distance };
      }
    }
    return null;
  }

  /**
   * The pointer's nearest point on the vertical line through plan (x, y), and
   * how far from that line the pointer is on screen: routing snaps to vertical
   * when the pointer comes near the last point's vertical line.
   */
  verticalPointAt(clientX: number, clientY: number, x: number, y: number): { elevationMm: number; pixelDistance: number } | null {
    if (this.mode === "plan") return null;
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera());
    const ray = this.raycaster.ray;
    const [sx, , sz] = [x * MM, 0, -y * MM];
    // Closest points between the ray and the vertical line (sx, t, sz).
    const u = ray.direction;
    const w0 = new THREE.Vector3(ray.origin.x - sx, ray.origin.y, ray.origin.z - sz);
    const b = u.y;
    const d = u.dot(w0);
    const e = w0.y;
    const denom = 1 - b * b;
    if (denom < 1e-6) return null;
    const t = (b * e - d) / denom;
    if (t < 0) return null;
    const lineY = (e - b * d) / denom;
    const onLine = new THREE.Vector3(sx, lineY, sz);
    const rect = this.renderer.domElement.getBoundingClientRect();
    const p = onLine.clone().project(this.camera());
    const px = rect.left + ((p.x + 1) / 2) * rect.width;
    const py = rect.top + ((1 - p.y) / 2) * rect.height;
    return { elevationMm: lineY / MM, pixelDistance: Math.hypot(px - clientX, py - clientY) };
  }

  /**
   * The nearest visible, unclipped surface under the pointer (authored work
   * and linked models; the crop box, plan cut and section planes apply),
   * in kernel mm. Linked models answer from their last cast along this ray;
   * `onSurfaceHit` fires when a newer one lands. Never hits the ghost, the
   * hover highlight or the route-join marker.
   */
  pickSurface(clientX: number, clientY: number, accept?: (elementId: string) => boolean): SurfaceHit | null {
    const hit = this.surfacePicker.pick(this.surfaceQuery(clientX, clientY), accept);
    return hit ? toSurfaceHit(hit) : null;
  }

  /** `pickSurface`, waiting for the linked models (for a click that came before its hover cast landed). */
  async pickSurfaceAsync(clientX: number, clientY: number, accept?: (elementId: string) => boolean): Promise<SurfaceHit | null> {
    const hit = await this.surfacePicker.pickAsync(this.surfaceQuery(clientX, clientY), accept);
    return hit ? toSurfaceHit(hit) : null;
  }

  /** Told true when a wheel zoom carried the eye through the surface it zoomed toward, false once that no longer applies. */
  onPassThroughChange(listener: (passed: boolean) => void): () => void {
    this.passThroughListeners.add(listener);
    return () => this.passThroughListeners.delete(listener);
  }

  /** Put the eye back where it was just before it went through a surface (the person asked). False when there is nothing to step out of. */
  stepBackOut(): boolean {
    const stepped = this.controls.stepBackOut();
    this.emitPassThrough(false);
    return stepped;
  }

  /** Keep the view and forget the way back. */
  dismissPassThrough() {
    this.controls.clearPassThrough();
    this.emitPassThrough(false);
  }

  private readonly passThroughListeners = new Set<(passed: boolean) => void>();

  private emitPassThrough(passed: boolean) {
    for (const listener of this.passThroughListeners) listener(passed);
  }

  /** The surface under this pixel is known now (nothing linked is shown, or its cast on this ray landed): a click can act at once. */
  surfaceSettledAt(clientX: number, clientY: number): boolean {
    return this.surfacePicker.settled(this.surfaceQuery(clientX, clientY));
  }

  /** Told when a linked-model surface cast lands: re-run the preview at the last pointer. */
  onSurfaceHit(listener: () => void): () => void {
    this.surfaceListeners.add(listener);
    return () => this.surfaceListeners.delete(listener);
  }

  private surfaceQuery(clientX: number, clientY: number): SurfaceQuery {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera());
    return { ray: this.raycaster.ray.clone(), clientX, clientY };
  }

  private readonly surfaceListeners = new Set<() => void>();
  private readonly surfacePicker = new SurfacePicker(
    (ray, accept) => this.nativeSurfaceAlong(ray, accept),
    (query) => this.linkedSurfaceAlong(query),
    () => {
      for (const listener of this.surfaceListeners) listener();
    },
    () => [...this.references.values()].some(({ model }) => model.object.visible),
  );

  private nativeSurfaceAlong(ray: THREE.Ray, accept?: (elementId: string) => boolean): SceneSurfaceHit | null {
    this.anchorRaycaster.ray.copy(ray);
    const planes = this.renderer.clippingPlanes;
    const targets = this.visualAssetRoot.visible && this.visualAssetRoot.children.length > 0
      ? [...this.nativeRoot.children, ...this.visualAssetRoot.children]
      : this.nativeRoot.children;
    for (const h of this.anchorRaycaster.intersectObjects(targets, true)) {
      if (!(h.object instanceof THREE.Mesh || h.object instanceof THREE.InstancedMesh)) continue;
      if (!shownInScene(h.object) || !keptByPlanes(planes, h.point)) continue;
      const id = this.hitElementId(h);
      if (typeof id === "string" && accept && !accept(id)) continue;
      let normal: THREE.Vector3 | null = null;
      if (h.face) {
        const world = placeOfHit(h, new THREE.Matrix4());
        normal = facingRay(h.face.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(world)), ray);
      }
      return { point: h.point.clone(), normal, distance: h.distance, elementId: typeof id === "string" ? id : null, linked: null };
    }
    return null;
  }

  private async linkedSurfaceAlong(query: SurfaceQuery): Promise<SceneSurfaceHit | null> {
    if (this.references.size === 0) return null;
    const camera = this.camera();
    const mouse = new THREE.Vector2(query.clientX, query.clientY);
    let best: SceneSurfaceHit | null = null;
    for (const [referenceId, { model }] of this.references) {
      if (!model.object.visible) continue;
      const result = await model.raycast({ camera, mouse, dom: this.renderer.domElement });
      if (!result || (best && result.distance >= best.distance)) continue;
      best = { point: result.point.clone(), normal: result.normal ? facingRay(result.normal, query.ray) : null, distance: result.distance, elementId: null, linked: { referenceId, localId: result.localId } };
    }
    return best;
  }

  /** How far below level the camera looks, degrees: 0 looking level, 90 straight down (and in plan). */
  viewPitchDeg(): number {
    if (this.mode === "plan") return 90;
    const dir = this.camera().getWorldDirection(new THREE.Vector3());
    return (Math.asin(Math.min(1, Math.max(-1, -dir.y))) * 180) / Math.PI;
  }

  /**
   * Where the cursor meets the upright plane through a model point that faces
   * the camera (kernel mm; z above project zero). From a low view this is how a
   * drag follows the pointer both sideways and up and down. Null looking
   * straight down or when the ray runs along the plane.
   */
  facingPointAt(clientX: number, clientY: number, x: number, y: number, elevationMm: number): { x: number; y: number; z: number } | null {
    const camera = this.camera();
    const facing = camera.getWorldDirection(new THREE.Vector3()).setY(0);
    if (facing.lengthSq() < 1e-8) return null;
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), camera);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(facing.normalize(), new THREE.Vector3(...kernelToScene(x, y, elevationMm)));
    const point = this.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
    return point ? { ...sceneToKernel(point), z: point.y / MM } : null;
  }

  /** Where the cursor meets the horizontal plane at `elevationMm`, in kernel plan millimetres. */
  planPointAt(clientX: number, clientY: number, elevationMm: number): { x: number; y: number } | null {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera());
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -elevationMm * MM);
    const point = this.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
    return point ? sceneToKernel(point) : null;
  }

  /** A file owns both its fragment ids and its device marker ids. */
  get selectedReferenceId(): string | null {
    const pick = this.selected;
    return pick && pick.source !== "native" ? pick.referenceId : null;
  }

  async select(pick: Pick | null) {
    const before = this.selected?.source === "reference" ? this.selected.referenceId : null;
    this.selected = pick;
    this.clearReferencePick();
    // Only the linked models losing or gaining the highlight repaint; the rest keep their tone untouched.
    const touched = new Set([before, pick?.source === "reference" ? pick.referenceId : null].filter((id): id is string => id !== null));
    for (const id of touched) {
      const entry = this.references.get(id);
      if (entry) await this.paintReference(id, entry);
      // A newer pick may have repainted while the linked worker answered.
      if (this.selected !== pick) return;
    }
    if (this.markerMaterials) {
      const { normal, selected } = this.markerMaterials;
      for (const [referenceId, { items }] of this.markers) {
        for (const { sprite, spec } of items) {
          sprite.material = pick?.source === "marker" && pick.referenceId === referenceId && pick.markerId === spec.id ? selected : normal;
        }
      }
    }
    // Draw selection uniformly as an outline on `selectedRoot`, never a tint,
    // so every element (individual, batched wall, or instanced) keeps its real PBR material
    // visible live while editing materials/UVs, and deselection never strips `materialId`.
    const nextSelectedId = pick?.source === "native" ? pick.elementId : null;
    if (nextSelectedId !== null || this.selectedOverlayShown) {
      this.drawOverlay(this.selectedRoot, nextSelectedId ? new Set([nextSelectedId]) : null, this.palette.selected);
      this.selectedOverlayShown = nextSelectedId !== null;
    }
    if (this.highlightIds) this.drawHighlight();
    this.refreshSavedOperationRoute();
    this.syncCropCaps();
    this.renderDirty = true;
    // Selecting does not move the orbit point: a completed click (setOrbitPoint) or a wheel zoom sets it.
    await this.fragments.update(true);
  }

  /** Select an authored element by id (a pick made in a plan or section drawing); null clears. */
  async selectElement(elementId: ElementId | null) {
    await this.select(elementId ? { source: "native", elementId, point: new THREE.Vector3() } : null);
  }

  /** The selected thing's box in kernel millimetres (see `pickBoxMm`); null when nothing is selected or it can't be measured. */
  async selectedBoxMm(): Promise<Aabb3 | null> {
    return this.selected ? this.pickBoxMm(this.selected) : null;
  }

  /** The picked thing's bounding box in kernel millimetres (plan x / y, z = absolute elevation); null when it can't be measured. */
  async pickBoxMm(pick: Pick): Promise<{ min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null> {
    const box = new THREE.Box3();
    if (pick.source === "native") {
      this.waiting?.need(pick.elementId);
      for (const entry of this.nativeEntries) {
        if (entry.elementId === pick.elementId && !entry.batch && !(entry.object instanceof SolidBatch)) box.expandByObject(entry.object);
      }
      const place = new THREE.Matrix4(), one = new THREE.Box3();
      for (const { batch, piece } of this.piecesByElement?.get(pick.elementId) ?? []) {
        const bounds = batch.shapeOf(piece).boundingBox;
        if (bounds) box.union(one.copy(bounds).applyMatrix4(batch.worldOf(piece, place)));
      }
      // A batched element contributes only its own solids, built in world axes.
      if (this.nativeEntriesByElement.get(asElementId(pick.elementId))?.some(({ batch }) => batch)) {
        const v = new THREE.Vector3();
        for (const s of this.solidsById.get(pick.elementId) ?? []) {
          const p = s.mesh?.positions;
          if (!p) continue;
          for (let i = 0; i < p.length; i += 3) box.expandByPoint(v.set((p[i] ?? 0) + s.center[0], (p[i + 1] ?? 0) + s.center[1], (p[i + 2] ?? 0) + s.center[2]));
        }
      }
    } else if (pick.source === "reference") {
      const ref = this.references.get(pick.referenceId);
      if (ref) box.copy(await ref.model.getMergedBox([pick.localId]));
    }
    if (box.isEmpty()) return null;
    // Scene: x east, y up, z south (metres); kernel: x east, y north, z up (mm).
    return { min: { x: box.min.x / MM, y: -box.max.z / MM, z: box.min.y / MM }, max: { x: box.max.x / MM, y: -box.min.z / MM, z: box.max.y / MM } };
  }

  /** Turn camera navigation (buttons and wheel) off or on, e.g. while an overlay drags a grip. */
  setNavigationEnabled(enabled: boolean) {
    this.controls.enabled = enabled;
  }

  /**
   * An edit takes the pointer (`owner` names it: a duct drag, a route stroke, a
   * box). Until every claim is released, mouse buttons and touches do not move
   * the camera and the orbit point stays put; the wheel still zooms. Survives
   * switching between plan and 3D. Returns the release (safe to call twice).
   */
  claimPointer(owner: string): () => void {
    const token = Symbol(owner);
    this.pointerClaims.add(token);
    this.controls.setPointerBlocked(true);
    return () => {
      if (!this.pointerClaims.delete(token)) return;
      if (this.pointerClaims.size === 0) this.controls.setPointerBlocked(false);
    };
  }

  /** True while an edit owns the pointer. */
  pointerClaimed(): boolean {
    return this.pointerClaims.size > 0;
  }

  /** New controls (plan / 3D / projection / plan-up) start free; carry the switch and the claims across. */
  private carryControlState(enabled: boolean) {
    this.controls.enabled = enabled;
    this.controls.setPointerBlocked(this.pointerClaims.size > 0);
  }

  /** A temporary direction field in the live camera. Never part of a sheet or export. */
  setVectorField(samples: readonly VectorSymbol[] | null): void {
    if (this.disposed) return;
    if (!samples || !this.field || samples.length > this.field.capacity) {
      this.field?.dispose();
      this.field = samples ? new VectorField(Math.max(1, samples.length)) : null;
    }
    if (samples) this.field?.update(samples);
    this.pace.wake();
  }

  /** Same analysis slot and camera as the arrow display. */
  setTemperatureCloud(series: TemperatureSeries | null, seconds = 0, strength = 1): boolean {
    if (this.disposed) return false;
    if (this.cloud?.series !== series) {
      this.cloud?.dispose();
      this.cloud = null;
      if (series) this.cloud = new TemperatureCloud(series);
    }
    const shown = this.cloud?.seek(seconds,strength) ?? false;
    if (!shown && this.cloud) {
      this.cloud.dispose();
      this.cloud = null;
    }
    this.requestRedraw();
    return shown;
  }

  async frameVectorField(): Promise<void> {
    const box = this.cloud?.bounds.clone() ?? this.field?.bounds();
    if (box && !box.isEmpty() && this.mode !== "plan" && !this.gameWalkOn) await this.frame(box);
  }

  /** Display one volume sample in model coordinates, or clear it. */
  setScalarField(frame: ScalarFieldFrame | null): void {
    if (this.disposed) return;
    if (frame && this.scalarField?.fits(frame)) this.scalarField.update(frame);
    else {
      this.scalarField?.dispose();
      this.scalarField = frame ? new ScalarField(frame) : null;
    }
    this.requestRedraw();
  }

  async frameScalarField(): Promise<void> {
    const box = this.scalarField?.bounds();
    if (box && !box.isEmpty() && this.mode !== "plan" && !this.gameWalkOn) await this.frame(box, false);
  }

  /** Display or clear a trade-agnostic 3D false-color scalar heatmap overlay over floors/workplanes. */
  setScalarHeatmap(overlay: ScalarHeatmapOverlay | null): void {
    disposeObject(this.scalarHeatmapRoot);
    this.scalarHeatmapRoot.clear();
    if (!overlay || overlay.cells.length === 0) return;
    this.scalarHeatmapRoot.add(buildScalarHeatmapGroup(overlay));
  }

  dispose() {
    this.tints?.dispose();
    if (this.planFootprintsIdle) {
      if (this.planFootprintsIdle.idle) window.cancelIdleCallback(this.planFootprintsIdle.id);
      else window.clearTimeout(this.planFootprintsIdle.id);
      this.planFootprintsIdle = null;
    }
    this.disposed = true;
    this.syncDrawingState();
    this.drawingListeners.clear();
    this.avatars.wardrobe.shadows.dispose();
    this.assetCapsDirty = false;
    this.cropCaps?.dispose();
    this.cropCaps = null;
    this.releaseCameraMode();
    this.cameraModeListeners.clear();
    this.stopWalkOnBlur();
    this.walkListeners.clear();
    this.walkSpeedListeners.clear();
    this.walkShowHandsListeners?.clear();
    this.walkSurfaces = [];
    this.walkFiles = [];
    this.walkLighting.dispose();
    this.walkInside.dispose();
    this.behind.dispose();
    this.surfacePicker.dispose();
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    const disposed = new Set<THREE.BufferGeometry>();
    for (const entry of this.nativeEntries) disposeObject(entry.object, disposed);
    disposeObject(this.ghostRoot);
    this.clearPositionPreview();
    this.clearTravelGhost();
    this.clearSavedOperationRoute();
    this.travelGhostMaterial?.dispose();
    this.travelGhostMaterial = null;
    for (const drawing of [this.redlineBefore, this.redlineAfter, this.proposedGoes, this.proposedComes]) drawing.clear();
    disposeObject(this.joinRoot);
    disposeObject(this.planSymbolRoot);
    disposeObject(this.cadUnderlayRoot);
    disposeObject(this.scalarHeatmapRoot);
    this.field?.dispose();
    this.field = null;
    this.cloud?.dispose();
    this.cloud = null;
    this.scalarField?.dispose();
    this.scalarField = null;
    this.lightingController?.dispose();
    this.roomLight?.dispose();
    disposeObject(this.selectedRoot);
    disposeObject(this.referencePickRoot);
    disposeObject(this.xrayRoot);
    this.paintings?.dispose();
    for (const { texture } of this.planTextTextures.values()) texture.dispose();
    this.planTextTextures.clear();
    disposeObject(this.originAxes);
    disposeObject(this.origin);
    this.cropOutline.dispose();
    if (this.markerMaterials) {
      for (const m of [this.markerMaterials.normal, this.markerMaterials.selected]) {
        m.map?.dispose();
        m.dispose();
      }
    }
    this.walkUse?.dispose();
    this.walkUse = undefined;
    this.gameWalk.dispose();
    this.activeBackend?.dispose();
    this.activeBackend = null;
    this.sunCsm?.dispose();
    this.sunCsm = null;
    this.physicalSky?.dispose();
    this.physicalSky = null;
    this.nearFiles?.dispose();
    this.visualAssetManager?.dispose();
    this.visualAssetManager = null;
    this.visualFallbackMeshes.clear();
    this.siteContextRenderer?.dispose();
    this.tufts?.dispose();
    this.surfaceDecalRenderer?.dispose();
    this.planarReflectionController?.dispose();
    this.atmosphereListeners.clear();
    for (const entry of this.materials.values()) entry.material.dispose();
    this.materials.clear();
    for (const entry of this.toneMaterials.values()) entry.material.dispose();
    this.toneMaterials.clear();
    this.dashedEdge?.dispose();
    disposeEnvironmentTexture(this.studioEnv);
    this.studioEnv = null;
    this.sunLight?.shadow.map?.dispose();
    this.palette.dispose();
    pendingFragmentsDispose = pendingFragmentsDispose
      .then(() => this.fragments.dispose())
      .catch(() => undefined);
    const canvasEl = this.renderer.domElement;
    this.walkDistance?.dispose();
    this.pace.dispose();
    canvasEl.removeEventListener("webglcontextlost", this.onContextLostHandler);
    canvasEl.removeEventListener("webglcontextrestored", this.onContextRestoredHandler);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibilityChangeHandler);
    }
    this.renderer.dispose();
    // Avoid calling forceContextLoss() on routine unmount/HMR — synchronous WEBGL_lose_context trips
    // macOS Chrome ANGLE/Metal GPU process crashes. Shrink the detached backing store cleanly instead.
    canvasEl.width = 0;
    canvasEl.height = 0;
    canvasEl.remove();
  }
}

/** Box and cylinder solids are unit primitives; fittings carry their own sheet-metal triangles. */
/** What names a material: a solid, a batch of them, or a part type's body. */
interface Finished {
  readonly materialId?: Solid["materialId"];
  readonly finish?: Solid["finish"];
}

function paintedSolid(s: Solid, textures: MaterialTextureMaps | undefined): THREE.BufferGeometry {
  const geometry = solidGeometry(s);
  if (!textures?.paint) return geometry;
  // From the solid's own frame, as it stands, to its part's.
  const [rx, ry, rz] = solidRotation(s);
  const toPart = s.partYaw === undefined ? undefined : new THREE.Matrix4().makeRotationY(-s.partYaw).multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, "YXZ")));
  return paintedGeometry(geometry, textures, s.drawn, toPart);
}

function solidGeometry(s: Solid): THREE.BufferGeometry {
  if (s.shape === "mesh" && s.mesh) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(s.mesh.positions, 3));
    if (s.mesh.uvs && s.mesh.uvs.length === (s.mesh.positions.length / 3) * 2) {
      g.setAttribute("uv", new THREE.BufferAttribute(s.mesh.uvs.slice(), 2));
    }
    g.setIndex(new THREE.BufferAttribute(s.mesh.indices, 1));
    g.computeVertexNormals();
    return g;
  }
  return s.shape === "box" ? new THREE.BoxGeometry(s.size[0], s.size[1], s.size[2]) : new THREE.CylinderGeometry(s.size[1] / 2, s.size[1] / 2, s.size[0], 24);
}

function placeSolid(object: THREE.Object3D, s: Solid) {
  object.position.set(s.center[0], s.center[1], s.center[2]);
  object.userData.group = s.group;
  if (s.tint !== undefined) object.userData.tint = s.tint;
  const [rx, ry, rz] = solidRotation(s);
  object.rotation.set(rx, ry, rz, "YXZ");
}

function disposeObject(object: THREE.Object3D, disposed?: Set<THREE.BufferGeometry>) {
  object.traverse((child) => {
    if (child instanceof THREE.BatchedMesh) child.dispose();
    if ((!isMesh(child) && !isLineSegments(child)) || disposed?.has(child.geometry)) return;
    disposed?.add(child.geometry);
    child.geometry.dispose();
  });
}

function travelEnvelopeGeometry(envelope: PlacedClearance): THREE.BufferGeometry {
  const lower = envelope.corners.map((point) => kernelToScene(point.x, point.y, envelope.bottomMm));
  const upper = envelope.corners.map((point) => kernelToScene(point.x, point.y, envelope.topMm));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([...lower, ...upper].flatMap((point) => [...point]), 3));
  geometry.setIndex([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ]);
  geometry.computeVertexNormals();
  return geometry;
}

async function storeyItems(model: FragmentsModel): Promise<{ name: string; localIds: number[] }[]> {
  const tree = await model.getSpatialStructure();
  const storeys: { localId: number; children: SpatialNode[] }[] = [];
  // The tree alternates category groups (category set, no id) and items (id, no category).
  const walk = (node: SpatialNode) => {
    if (node.category === "IFCBUILDINGSTOREY") {
      for (const item of node.children ?? []) if (item.localId !== null) storeys.push({ localId: item.localId, children: item.children ?? [] });
      return;
    }
    for (const c of node.children ?? []) walk(c);
  };
  walk(tree);
  if (storeys.length === 0) return [];
  const names = await model.getItemsData(
    storeys.map((s) => s.localId),
    { attributesDefault: false, attributes: ["Name"] },
  );
  return storeys.map((s, i) => {
    const ids: number[] = [];
    const collect = (n: SpatialNode) => {
      if (n.localId !== null) ids.push(n.localId);
      for (const c of n.children ?? []) collect(c);
    };
    for (const c of s.children) collect(c);
    return { name: attributeText(names[i], "Name") ?? `Level ${i + 1}`, localIds: ids };
  });
}

interface SpatialNode {
  readonly category: string | null;
  readonly localId: number | null;
  readonly children?: SpatialNode[];
}

function attributeText(item: unknown, key: string): string | null {
  if (typeof item !== "object" || item === null || !(key in item)) return null;
  const attr: unknown = Reflect.get(item, key);
  if (typeof attr === "object" && attr !== null && "value" in attr) {
    const v: unknown = Reflect.get(attr, "value");
    return v === null || v === undefined ? null : String(v);
  }
  return null;
}

/** Drawn: the object and every parent up to the scene are visible. */
function shownInScene(object: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}

/** What only reads the viewer, or runs inside every frame. A call to anything else draws the picture again. */
export const READS: ReadonlySet<string> = new Set([
  "hasRealisticFrame", "renderInteractive", "walkPhotoPose", "walkPhotoMarker",
  // The shared walk decides during step whether a received pose changes the picture.
  "updateWalker", "hearWalker", "tintSolidsOf", "tintedElements", "leavesOut",
  "requestRedraw", "tick", "walkBuffer", "restoreWalkBuffer", "walkLightInFrame", "peopleInFrame", "waitsForShaders", "backendFrame", "stepBuilt", "outlineDraws", "makeDraws", "finishDrawing", "walkAhead", "coverFloors", "aimLights", "lookNear", "fileHost", "fileReady", "fileParts", "dressTufts", "shadowsFollow", "followWithShadows", "renderScene", "nextFrameDelta", "stepWalk", "stepLook", "toneNewReferenceMaterials", "size", "camera", "camera3d", "stats",
  "hasReference", "referenceShown", "referenceToneOf", "categoryItems", "referenceProperties", "hiddenElementCount", "hasTravelGhost",
  "authoredScreenBoxes", "elementScreenBox", "getVisualStyle", "getRenderStyle", "progressiveStudio", "renderProgress", "exportGlb",
  "batchedNear", "modelNear", "drawnNow", "looksOf", "canDraw", "wholeDrawing", "layerMaterial", "buildPicture", "aimInside", "hitElementId", "inModel", "markOf", "usablesNow", "rideOn", "batchOf", "planSymbolCount", "cadUnderlaySegmentCount", "getMode", "getProjection", "getFovDeg", "getOrthoHeightMm",
  "getRenderQuality", "getLightingPreset", "getAtmosphere", "getDepthProfile", "syncDepthProfile", "litBy", "walkLight", "onWalkLightChange", "onWalkInside", "getCameraEnclosure", "levelElevationMm", "canvasPointOf", "workRectMm",
  "onAtmosphereChange", "onCameraChange", "onCameraSettled", "isDrawing", "onDrawingChange", "syncDrawingState", "onCameraModeChange", "onWalkChange", "onWalkSpeedChange", "onGameWalkChange",
  "onGameFlightChange", "touchedWall", "onWallTouch", "avatarChoices", "avatarNow", "avatarPlainHere", "onAvatarsChange", "filesOf", "onPassThroughChange", "onSurfaceHit", "cameraMode", "walking", "walkSpeed", "gameWalking", "walkNavigationPaused", "onWalkNavigationPausedChange", "pickNativeInWalk", "walkCanvasElement", "walkCameraPose", "walkBehind", "onWalkBehindChange", "walkShowHands", "onWalkShowHandsChange", "onWalkAim", "onWalkFrame", "onWalkMap", "isCameraAerial", "floorBelow",
  "cropGrips", "sceneExtentMm", "camera3dState", "planCameraState", "sceneBox", "referencesBox", "orbitsAboutModel", "hasOrbitPoint",
  "orbitPointScreen", "orbiting", "nativeAlong", "linkedAlong", "castLinked", "authoredBox", "workBox", "planFitHolds", "orientation",
  "sceneRectMm", "usesDepthAwareOriginAxes", "originGizmoScreen", "originHandleAt", "screenPointOf", "clientPointOf", "orbitPoint",
  "getPlanUp", "planEye", "ndc", "pickNative", "isSeeThroughPick", "markPlanFootprintsStale", "syncPlanFootprints", "pickPlanNearMiss",
  "pickNativeInFront", "pickPlanOverlaps", "pickNativeExact", "pick", "pickMarker", "verticalPointAt", "pickSurface", "pickSurfaceAsync",
  "surfaceSettledAt", "surfaceQuery", "nativeSurfaceAlong", "linkedSurfaceAlong", "viewPitchDeg", "facingPointAt", "planPointAt",
  "selectedBoxMm", "pickBoxMm", "pointerClaimed", "walkPlace", "walkMeasurePoint",
  "shownLevel", "shownLevels", "viewLight", "walkBody", "viewSetsEyes", "walkColliders", "overFloor", "shapesAhead",
]);
announceCalls(ModelViewer3D, READS, viewer => viewer.requestRedraw());

/** `point` is ahead on `ray` (within about a pixel's angle): a cached hit still under the pointer. */
function liesOnRay(ray: THREE.Ray, point: THREE.Vector3): boolean {
  const along = point.clone().sub(ray.origin).dot(ray.direction);
  return along > 0 && ray.distanceToPoint(point) <= Math.max(1e-3, along * 2e-3);
}

/** Two pointer rays along the same line (a zoom toward the pointer moves the eye along its own ray). */
function sameRay(a: THREE.Ray, b: THREE.Ray): boolean {
  return a.direction.angleTo(b.direction) < 1e-4 && a.distanceToPoint(b.origin) < 1e-3;
}
