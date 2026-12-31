import { lengthText, unitSystemOf } from "./display-units";
import {
  flythroughSchema,
  type Flythrough,
  type FlythroughPresentationTheme,
  type FlythroughShot,
  type FlythroughSoundtrack,
  type FlythroughStateBadge,
  type FlythroughTitleCard,
} from "./flythrough";
import { boxOf, outlineAreaMm2, spaceOutlines } from "./spaces/space-geometry";
import { roomiestPoint, walkStart } from "./spaces/walk-start";
import { elementsOfKind } from "./store";
import type { Point3 } from "./math/point-bounds";
import type { BimElement, ModelState, Vec2, ViewElement } from "./types";
import type { ViewAtmosphere } from "./view-atmosphere";
import { elementsAabb, viewCamera3d, type CropBox3d } from "./view3d";

/**
 * Native presentation template builder: derives an editable, saved-ready
 * storyboard (`Flythrough`) strictly from a model's actual bounding box,
 * ground-level entrance, saved 3D views, and spaces without modifying any
 * native model elements.
 */

export const PRESENTATION_TEMPLATE_IDS = [
  "arrival",
  "plan_to_room",
  "drawing_to_building",
  "design_alternatives",
] as const;
export type PresentationTemplateId = (typeof PRESENTATION_TEMPLATE_IDS)[number];

/** Initial drawing cut orientation for the `drawing_to_building` template. */
export const PRESENTATION_CUT_MODES = ["plan", "section"] as const;
export type PresentationCutMode = (typeof PRESENTATION_CUT_MODES)[number];

/** Explicit saved state reference for one side of a `design_alternatives` storyboard. */
export interface PresentationStateReference {
  /** Visible human-readable label for this state (e.g. "Before — Open Plan" or "Option A"). */
  readonly label: string;
  /** Explicit saved state reference (e.g. "Rev 12", branch name, or saved view id). */
  readonly stateRef?: string;
  /** Optional numeric saved revision number. */
  readonly revision?: number;
  /** Optional branch name for this saved state. */
  readonly branchName?: string;
  /** Optional saved 3D view id in the model whose camera establishes or confirms the viewpoint. */
  readonly viewId?: string;
}

/** Paired before/after saved state metadata required by the `design_alternatives` template. */
export interface PresentationComparisonOptions {
  /** Baseline / "before" saved state. Must carry a non-empty label and explicit state/revision metadata. */
  readonly before: PresentationStateReference;
  /** Alternative / "after" saved state. Must carry a non-empty label and distinct state/revision metadata. */
  readonly after: PresentationStateReference;
  /** Optional list of 1–4 saved 3D view ids or names to pair as matched before/after viewpoints. */
  readonly viewpointViewIds?: readonly string[];
  /** Optional brief summary of the change shown in the captions and subtitle. */
  readonly changeSummary?: string;
}

/** Summary of paired saved states recorded on a `design_alternatives` template result. */
export interface PresentationComparisonSummary {
  readonly beforeLabel: string;
  readonly beforeStateRef: string;
  readonly afterLabel: string;
  readonly afterStateRef: string;
  readonly matchedViewpoints: number;
}

/** Eye height above finished floor for grounded eye-level shots (1.68 m). */
const EYE_HEIGHT_MM = 1680;
/** Default frame rate for generated template storyboards. */
const DEFAULT_TEMPLATE_FPS = 30;
/** Safe camera coordinate bound inside camera3dSchema's +/- 2,000,000 mm limit. */
const MAX_CAMERA_COORD_MM = 1_900_000;
/** Maximum exterior camera distance so large multi-parcel sites stay framed cleanly. */
const MAX_EXTERIOR_DIST_MM = 120_000;
/** Radius used to cluster a building around its target room on multi-building campuses. */
const CAMPUS_CLUSTER_RADIUS_MM = 55_000;

export interface PresentationTemplateOptions {
  /** Which storyboard template to generate. */
  readonly template: PresentationTemplateId;
  /** Optional saved storyboard view name. */
  readonly name?: string;
  /** Opening title card heading (defaults to a clean template title). */
  readonly title?: string;
  /** Opening title card subtitle (defaults to a descriptive subtitle derived from the model). */
  readonly subtitle?: string;
  /** Closing title card heading. Omit to omit closing card unless default is desired. */
  readonly closingTitle?: string;
  /** Closing title card subtitle. */
  readonly closingSubtitle?: string;
  /** Target room or space id (used by `plan_to_room` or as the destination room in `arrival`). */
  readonly roomId?: string;
  /** Target room or space name/number (case-insensitive; used when `roomId` is omitted). */
  readonly roomName?: string;
  /** Frame rate (10–60 fps, default 30). */
  readonly fps?: number;
  /**
   * Optional presentation theme. Defaults to `{ preset: "editorial_light" }`.
   * Pass `null` to omit `presentationTheme` and preserve classic default styling.
   */
  readonly presentationTheme?: FlythroughPresentationTheme | null;
  /** Optional default atmosphere applied to shots. */
  readonly atmosphere?: ViewAtmosphere;
  /** Optional soundtrack reference carried on the generated storyboard. */
  readonly soundtrack?: FlythroughSoundtrack;
  /** Initial drawing cut mode for `drawing_to_building` (`"plan"` default, or `"section"`). */
  readonly cutMode?: PresentationCutMode;
  /** Explicit before/after saved state metadata required by `design_alternatives`. */
  readonly comparison?: PresentationComparisonOptions;
}

export interface PresentationTemplateTargetRoom {
  readonly id: string;
  readonly name: string;
  readonly levelName?: string;
  readonly floorMm: number;
  readonly areaM2: number;
}

export interface PresentationTemplateResult {
  readonly template: PresentationTemplateId;
  readonly name: string;
  readonly flythrough: Flythrough;
  readonly targetRoom?: PresentationTemplateTargetRoom;
  readonly cutMode?: PresentationCutMode;
  readonly comparisonSummary?: PresentationComparisonSummary;
}

interface ResolvedSpaceCandidate {
  readonly id: string;
  readonly name: string;
  readonly number?: string;
  readonly levelName?: string;
  readonly floorMm: number;
  readonly outline: readonly Vec2[];
  readonly areaM2: number;
  readonly center: Vec2;
}

interface DoorApproachCandidate {
  readonly position: Vec2;
  readonly outwardNormal: Vec2;
  readonly floorMm: number;
  readonly distToBoundary: number;
}

function roundMm(value: number): number {
  return Math.round(value * 10) / 10;
}

function clampCoord(value: number): number {
  return Math.max(-MAX_CAMERA_COORD_MM, Math.min(MAX_CAMERA_COORD_MM, value));
}

function pt3(x: number, y: number, z: number): Point3 {
  return { x: roundMm(clampCoord(x)), y: roundMm(clampCoord(y)), z: roundMm(clampCoord(z)) };
}

function normalize2(dx: number, dy: number): Vec2 {
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-6)) return { x: 0, y: -1 };
  return { x: dx / len, y: dy / len };
}

function collectModelRooms(model: ModelState): readonly ResolvedSpaceCandidate[] {
  const levels = elementsOfKind(model.elements, "level").sort((a, b) => a.elevationMm - b.elevationMm);
  const levelByKey = new Map<string, { readonly name: string; readonly elevationMm: number }>();
  for (const level of levels) {
    levelByKey.set(level.id, { name: level.name, elevationMm: level.elevationMm });
    levelByKey.set(level.name, { name: level.name, elevationMm: level.elevationMm });
  }
  const fallbackLevel = levels[0];
  const out: ResolvedSpaceCandidate[] = [];

  for (const space of elementsOfKind(model.elements, "space")) {
    if ("deleted" in space && space.deleted) continue;
    const outlines = spaceOutlines(model.elements, space).filter((o) => o.length >= 3);
    const outline = outlines.sort((a, b) => outlineAreaMm2(b) - outlineAreaMm2(a))[0];
    if (!outline) continue;
    const levelInfo = levelByKey.get(space.levelId ?? space.partition?.level ?? "") ?? fallbackLevel;
    const areaM2 = Math.round((outlineAreaMm2(outline) / 1_000_000) * 10) / 10;
    const box = boxOf(outline);
    const center = roomiestPoint(outline) ?? { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    out.push({
      id: space.id,
      name: space.name?.trim() || space.number?.trim() || space.id,
      ...(space.number?.trim() ? { number: space.number.trim() } : {}),
      ...(levelInfo ? { levelName: levelInfo.name } : {}),
      floorMm: levelInfo?.elevationMm ?? 0,
      outline,
      areaM2,
      center,
    });
  }

  for (const room of elementsOfKind(model.elements, "room")) {
    if ("deleted" in room && room.deleted) continue;
    if (room.outline.length < 3) continue;
    const levelInfo = levelByKey.get(room.partition?.level ?? "") ?? fallbackLevel;
    const areaM2 = Math.round((outlineAreaMm2(room.outline) / 1_000_000) * 10) / 10;
    const box = boxOf(room.outline);
    const center = roomiestPoint(room.outline) ?? { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    out.push({
      id: room.id,
      name: room.name?.trim() || room.number?.trim() || room.id,
      ...(room.number?.trim() ? { number: room.number.trim() } : {}),
      ...(levelInfo ? { levelName: levelInfo.name } : {}),
      floorMm: levelInfo?.elevationMm ?? 0,
      outline: room.outline,
      areaM2,
      center,
    });
  }

  return out;
}

function selectTargetRoom(
  rooms: readonly ResolvedSpaceCandidate[],
  roomId: string | undefined,
  roomName: string | undefined,
  required: boolean,
): ResolvedSpaceCandidate | null {
  if (roomId?.trim()) {
    const key = roomId.trim();
    const match = rooms.find((r) => r.id === key);
    if (!match) {
      throw new Error(`No room or space with id "${key}" was found in this model.`);
    }
    return match;
  }
  if (roomName?.trim()) {
    const key = roomName.trim().toLowerCase();
    const match =
      rooms.find((r) => r.name.toLowerCase() === key || r.number?.toLowerCase() === key) ??
      rooms.find((r) => r.name.toLowerCase().includes(key));
    if (!match) {
      throw new Error(`No room or space named "${roomName.trim()}" was found in this model.`);
    }
    return match;
  }
  if (rooms.length === 0) {
    if (required) {
      throw new Error("The Plan to Room template needs at least one room or space in the model.");
    }
    return null;
  }
  // Prefer ground-level (closest to 0 mm elevation, non-negative) largest space.
  const firstRoom = rooms[0];
  if (!firstRoom) return null;
  const groundElev = rooms
    .map((r) => r.floorMm)
    .filter((z) => z >= -100)
    .sort((a, b) => a - b)[0] ?? firstRoom.floorMm;
  const onGround = rooms.filter((r) => Math.abs(r.floorMm - groundElev) <= 100);
  const pool = onGround.length > 0 ? onGround : rooms;
  return [...pool].sort((a, b) => b.areaM2 - a.areaM2 || a.name.localeCompare(b.name))[0] ?? null;
}

function findPrimaryDoorApproach(
  model: ModelState,
  boundsCenter: Vec2,
  boundsMin: Vec2,
  boundsMax: Vec2,
  groundFloorMm: number,
): DoorApproachCandidate | null {
  const levels = elementsOfKind(model.elements, "level");
  const levelElev = new Map<string, number>();
  for (const l of levels) {
    levelElev.set(l.id, l.elevationMm);
    levelElev.set(l.name, l.elevationMm);
  }

  let best: DoorApproachCandidate | null = null;
  for (const opening of elementsOfKind(model.elements, "opening")) {
    if ("deleted" in opening && opening.deleted) continue;
    if (opening.openingType !== "door") continue;
    const host = model.elements[opening.hostId];
    if (!host || host.kind !== "wall" || ("deleted" in host && host.deleted)) continue;
    const wallFloor = levelElev.get(host.partition?.level ?? "") ?? 0;
    if (Math.abs(wallFloor - groundFloorMm) > 500) continue;
    const dx = host.end.x - host.start.x;
    const dy = host.end.y - host.start.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 1)) continue;
    const ux = dx / len;
    const uy = dy / len;
    const rawOffset = Number.isFinite(opening.offset) ? opening.offset : len / 2;
    const s = Math.max(0, Math.min(len, rawOffset));
    const position: Vec2 =
      opening.position && Number.isFinite(opening.position.x) && Number.isFinite(opening.position.y)
        ? opening.position
        : { x: host.start.x + ux * s, y: host.start.y + uy * s };
    // Pick the wall normal pointing outward from the model center.
    const n1: Vec2 = { x: -uy, y: ux };
    const n2: Vec2 = { x: uy, y: -ux };
    const toDoorX = position.x - boundsCenter.x;
    const toDoorY = position.y - boundsCenter.y;
    const dot1 = n1.x * toDoorX + n1.y * toDoorY;
    const dot2 = n2.x * toDoorX + n2.y * toDoorY;
    const outwardNormal = dot1 >= dot2 ? n1 : n2;
    const distToBoundary = Math.min(
      Math.abs(position.x - boundsMin.x),
      Math.abs(boundsMax.x - position.x),
      Math.abs(position.y - boundsMin.y),
      Math.abs(boundsMax.y - position.y),
    );
    if (!best || distToBoundary < best.distToBoundary - 1) {
      best = { position, outwardNormal, floorMm: wallFloor, distToBoundary };
    }
  }
  return best;
}

const PHYSICAL_ELEMENT_KINDS = [
  "wall",
  "slab",
  "column",
  "beam",
  "space",
  "room",
  "part",
  "opening",
] as const;

function physicalElementIds(model: ModelState, near?: { readonly center: Vec2; readonly radiusMm: number }): readonly string[] {
  const ids: string[] = [];
  for (const kind of PHYSICAL_ELEMENT_KINDS) {
    for (const el of elementsOfKind(model.elements, kind) as readonly BimElement[]) {
      if ("deleted" in el && el.deleted) continue;
      if (near) {
        const sample =
          el.kind === "wall"
            ? { x: (el.start.x + el.end.x) / 2, y: (el.start.y + el.end.y) / 2 }
            : el.kind === "slab" || el.kind === "room"
              ? el.outline[0]
              : el.kind === "opening"
                ? el.position
                : el.kind === "column" || el.kind === "part"
                  ? el.position
                  : undefined;
        if (sample && Math.hypot(sample.x - near.center.x, sample.y - near.center.y) > near.radiusMm) {
          continue;
        }
      }
      ids.push(el.id);
    }
  }
  return ids;
}

function pickInteriorLookTarget(room: ResolvedSpaceCandidate): Vec2 {
  const box = boxOf(room.outline);
  const spanX = box.maxX - box.minX;
  const spanY = box.maxY - box.minY;
  // Look along the room's longer axis from the interior point.
  if (spanX >= spanY) {
    return { x: room.center.x + Math.max(2000, spanX * 0.45), y: room.center.y };
  }
  return { x: room.center.x, y: room.center.y + Math.max(2000, spanY * 0.45) };
}

/** Maximum eye/target difference (mm) allowed when verifying two views share a matched viewpoint. */
const MATCHED_VIEWPOINT_POS_TOL_MM = 50;
/** Maximum FOV difference (deg) allowed when verifying two views share a matched viewpoint. */
const MATCHED_VIEWPOINT_FOV_TOL_DEG = 2;

function resolveStateRefString(ref: PresentationStateReference, side: "before" | "after"): {
  readonly label: string;
  readonly stateRef: string;
  readonly revision?: number;
  readonly branchName?: string;
  readonly viewId?: string;
} {
  const label = typeof ref.label === "string" ? ref.label.trim() : "";
  if (!label) {
    throw new Error(`Design Alternatives requires a non-empty ${side} label.`);
  }
  const branchName = ref.branchName?.trim() || undefined;
  const viewId = ref.viewId?.trim() || undefined;
  const revision = ref.revision;
  if (revision !== undefined && (!Number.isInteger(revision) || revision < 0)) {
    throw new Error(`Design Alternatives ${side}.revision must be a non-negative whole number.`);
  }
  let stateRef = ref.stateRef?.trim() || "";
  if (!stateRef) {
    if (branchName && revision !== undefined) stateRef = `${branchName} · Rev ${revision}`;
    else if (revision !== undefined) stateRef = `Rev ${revision}`;
    else if (branchName) stateRef = branchName;
    else if (viewId) stateRef = viewId;
  }
  if (!stateRef) {
    throw new Error(
      `Design Alternatives requires explicit saved state metadata for "${label}" (${side}): provide stateRef, revision, branchName, or viewId.`,
    );
  }
  return {
    label: label.slice(0, 80),
    stateRef: stateRef.slice(0, 120),
    ...(revision !== undefined ? { revision } : {}),
    ...(branchName ? { branchName: branchName.slice(0, 120) } : {}),
    ...(viewId ? { viewId: viewId.slice(0, 120) } : {}),
  };
}

function findThreeDViewByIdOrName(model: ModelState, ref: string): ViewElement | null {
  const key = ref.trim();
  const views = elementsOfKind(model.elements, "view").filter((v) => !v.deleted && v.viewType === "three_d");
  return (
    views.find((v) => v.id === key) ??
    views.find((v) => v.name.trim().toLowerCase() === key.toLowerCase()) ??
    null
  );
}

interface MatchedViewpoint {
  readonly id: string;
  readonly label: string;
  readonly eyeMm: Point3;
  readonly targetMm: Point3;
  readonly fovDeg: number;
}

function pointDistanceMm(a: Point3, b: Point3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function buildCropBoxFromBounds(min: Point3, max: Point3): CropBox3d {
  const halfX = Math.max(100, (max.x - min.x) / 2);
  const halfY = Math.max(100, (max.y - min.y) / 2);
  const halfZ = Math.max(100, (max.z - min.z) / 2);
  return {
    center: pt3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2),
    halfSize: {
      x: roundMm(Math.min(MAX_CAMERA_COORD_MM, halfX)),
      y: roundMm(Math.min(MAX_CAMERA_COORD_MM, halfY)),
      z: roundMm(Math.min(MAX_CAMERA_COORD_MM, halfZ)),
    },
    rotationDeg: 0,
  };
}

/**
 * Generate a native, editable storyboard (`Flythrough`) from the actual saved
 * model geometry (bounding box, ground-level entrance, saved 3D views, and
 * rooms/spaces).
 *
 * Pure and read-only: never modifies any model element. Callers can inspect
 * or edit shots, captions, title cards, timing, reveal fields, state badges,
 * and `presentationTheme` before saving the storyboard onto a 3D view.
 */
export function buildPresentationTemplateStoryboard(
  model: ModelState,
  options: PresentationTemplateOptions,
): PresentationTemplateResult {
  const rooms = collectModelRooms(model);
  const start = walkStart(model.elements);
  const preTargetRoom = selectTargetRoom(rooms, options.roomId, options.roomName, options.template === "plan_to_room");

  const allIds = physicalElementIds(model);
  const globalBounds = elementsAabb(model, allIds);
  if (!globalBounds) {
    throw new Error("Cannot generate a presentation template on an empty model. Model at least one room, slab, or wall first.");
  }

  // On multi-building campuses spanning hundreds of metres, frame the building cluster around the destination room.
  const globalDiag = Math.hypot(globalBounds.max.x - globalBounds.min.x, globalBounds.max.y - globalBounds.min.y);
  const clusterAnchor = preTargetRoom?.center ?? start?.at;
  const clusterBounds =
    globalDiag > 120_000 && clusterAnchor
      ? elementsAabb(model, physicalElementIds(model, { center: clusterAnchor, radiusMm: CAMPUS_CLUSTER_RADIUS_MM }))
      : null;
  const bounds = clusterBounds ?? globalBounds;

  const sizeX = Math.max(3000, bounds.max.x - bounds.min.x);
  const sizeY = Math.max(3000, bounds.max.y - bounds.min.y);
  const sizeZ = Math.max(2600, Math.min(60_000, bounds.max.z - bounds.min.z));
  const diag = Math.min(MAX_EXTERIOR_DIST_MM, Math.hypot(sizeX, sizeY));
  const center: Vec2 = { x: (bounds.min.x + bounds.max.x) / 2, y: (bounds.min.y + bounds.max.y) / 2 };
  const midZ = bounds.min.z + sizeZ * 0.42;

  const groundFloorMm = preTargetRoom?.floorMm ?? start?.floorMm ?? rooms[0]?.floorMm ?? bounds.min.z;

  const fps = options.fps ?? DEFAULT_TEMPLATE_FPS;
  const presentationTheme: FlythroughPresentationTheme | undefined =
    options.presentationTheme === null
      ? undefined
      : (options.presentationTheme ?? { preset: "editorial_light" });
  const atmosphere = options.atmosphere;
  const withAtm = atmosphere ? { atmosphere } : {};

  if (options.template === "arrival") {
    const targetRoom = preTargetRoom;
    const door = findPrimaryDoorApproach(model, center, { x: bounds.min.x, y: bounds.min.y }, { x: bounds.max.x, y: bounds.max.y }, groundFloorMm);

    // Approach direction from exterior toward the entrance or primary south-west front.
    const approachDir = door
      ? normalize2(door.outwardNormal.x, door.outwardNormal.y)
      : normalize2(-0.65, -0.76);
    const sideDir: Vec2 = { x: -approachDir.y, y: approachDir.x };
    const anchorPoint: Vec2 = door?.position ?? targetRoom?.center ?? start?.at ?? center;

    // Shot 1: Elevated three-quarter establishing view framing the model massing.
    const establishDist = Math.min(MAX_EXTERIOR_DIST_MM, Math.max(12_000, diag * 1.15));
    const establishEye = pt3(
      center.x + (approachDir.x * 0.8 + sideDir.x * 0.6) * establishDist,
      center.y + (approachDir.y * 0.8 + sideDir.y * 0.6) * establishDist,
      bounds.min.z + Math.max(8000, sizeZ * 1.15 + diag * 0.28),
    );
    const establishTarget = pt3(center.x, center.y, midZ);

    // Shot 2: Calm eye-level exterior approach toward the entrance.
    const approachDist = Math.max(6000, Math.min(18_000, diag * 0.45));
    const approachEye = pt3(
      anchorPoint.x + approachDir.x * approachDist + sideDir.x * Math.min(2500, approachDist * 0.18),
      anchorPoint.y + approachDir.y * approachDist + sideDir.y * Math.min(2500, approachDist * 0.18),
      groundFloorMm + EYE_HEIGHT_MM,
    );
    const approachTarget = pt3(anchorPoint.x, anchorPoint.y, groundFloorMm + Math.min(sizeZ * 0.45, 2400));

    // Shot 3: Threshold / interior arrival inside the target space or ground-level entry.
    const interiorFloor = targetRoom?.floorMm ?? start?.floorMm ?? groundFloorMm;
    const interiorAt = targetRoom?.center ?? start?.at ?? center;
    const interiorLook = targetRoom
      ? pickInteriorLookTarget(targetRoom)
      : (start?.toward ?? { x: interiorAt.x - approachDir.x * 5000, y: interiorAt.y - approachDir.y * 5000 });
    const interiorEye = pt3(interiorAt.x, interiorAt.y, interiorFloor + EYE_HEIGHT_MM);
    const interiorTarget = pt3(interiorLook.x, interiorLook.y, interiorFloor + EYE_HEIGHT_MM - 100);

    const interiorName = targetRoom?.name ?? "Interior";
    const shots: FlythroughShot[] = [
      {
        timeSec: 0,
        eyeMm: establishEye,
        targetMm: establishTarget,
        fovDeg: 45,
        easing: "ease_in_out",
        label: "Exterior establishing",
        holdSec: 1.5,
        caption: "Exterior overview framed from the model massing and approach",
        ...withAtm,
      },
      {
        timeSec: 4.5,
        eyeMm: approachEye,
        targetMm: approachTarget,
        fovDeg: 50,
        easing: "ease_in_out",
        label: "Eye-level approach",
        holdSec: 1,
        caption: door ? "Calm eye-level approach toward the primary entrance" : "Eye-level approach toward the entry facade",
        ...withAtm,
      },
      {
        timeSec: 9,
        eyeMm: interiorEye,
        targetMm: interiorTarget,
        fovDeg: 55,
        easing: "ease_in_out",
        label: `${interiorName} arrival`,
        holdSec: 2,
        caption: targetRoom
          ? `Arrival inside ${targetRoom.name}${targetRoom.areaM2 > 0 ? ` (${targetRoom.areaM2} m²)` : ""}`
          : "Interior arrival at eye level",
        ...withAtm,
      },
    ];

    const title = options.title?.trim() || "Arrival Presentation";
    const subtitle = options.subtitle?.trim() || (targetRoom ? `Approach to ${targetRoom.name}` : "Exterior overview to interior arrival");
    const titleCards: FlythroughTitleCard[] = [
      { title, subtitle, durationSec: 2.5, atShot: 0 },
      ...(options.closingTitle?.trim()
        ? [{
            title: options.closingTitle.trim(),
            ...(options.closingSubtitle?.trim() ? { subtitle: options.closingSubtitle.trim() } : {}),
            durationSec: 2,
            atShot: shots.length,
          }]
        : [{ title, subtitle: "Generated from the native saved model", durationSec: 2, atShot: shots.length }]),
    ];

    const flythrough = flythroughSchema.parse({
      fps,
      shots,
      titleCards,
      ...(options.soundtrack ? { soundtrack: options.soundtrack } : {}),
      ...(presentationTheme ? { presentationTheme } : {}),
    });

    return {
      template: "arrival",
      name: options.name?.trim() || `${title} — Arrival`,
      flythrough,
      ...(targetRoom
        ? {
            targetRoom: {
              id: targetRoom.id,
              name: targetRoom.name,
              ...(targetRoom.levelName ? { levelName: targetRoom.levelName } : {}),
              floorMm: targetRoom.floorMm,
              areaM2: targetRoom.areaM2,
            },
          }
        : {}),
    };
  }

  if (options.template === "drawing_to_building") {
    const cutMode: PresentationCutMode = options.cutMode ?? "plan";
    if (!(PRESENTATION_CUT_MODES as readonly string[]).includes(cutMode)) {
      throw new Error(`Unknown cutMode "${String(cutMode)}". Choose "plan" or "section".`);
    }
    const targetRoom = preTargetRoom;
    const pad = 500;
    const fullMin = pt3(bounds.min.x - pad, bounds.min.y - pad, bounds.min.z - pad);
    const fullMax = pt3(bounds.max.x + pad, bounds.max.y + pad, bounds.max.z + pad);
    const fullCropBox = buildCropBoxFromBounds(fullMin, fullMax);

    let cutCropBox: CropBox3d;
    let drawEye: Point3;
    let drawTarget: Point3;

    if (cutMode === "plan") {
      // Standard horizontal plan cut 1.2 m above ground floor, clamped within the model height.
      const cutTopZ = Math.max(
        bounds.min.z + 600,
        Math.min(bounds.max.z - 200 > bounds.min.z + 600 ? bounds.max.z - 200 : bounds.max.z, groundFloorMm + 1200),
      );
      cutCropBox = buildCropBoxFromBounds(
        pt3(fullMin.x, fullMin.y, fullMin.z),
        pt3(fullMax.x, fullMax.y, cutTopZ),
      );
      const planHeight = Math.min(MAX_EXTERIOR_DIST_MM, Math.max(14_000, diag * 1.45));
      drawEye = pt3(center.x - diag * 0.06, center.y - diag * 0.12, bounds.min.z + planHeight);
      drawTarget = pt3(center.x, center.y, groundFloorMm);
    } else {
      // Vertical section cut across the model midpoint along its shorter depth axis.
      const sliceAlongY = sizeY >= sizeX;
      cutCropBox = sliceAlongY
        ? buildCropBoxFromBounds(fullMin, pt3(fullMax.x, center.y, fullMax.z))
        : buildCropBoxFromBounds(fullMin, pt3(center.x, fullMax.y, fullMax.z));
      const sectionDist = Math.min(MAX_EXTERIOR_DIST_MM, Math.max(12_000, diag * 1.15));
      drawEye = sliceAlongY
        ? pt3(center.x, center.y + sectionDist, midZ + sizeZ * 0.08)
        : pt3(center.x + sectionDist, center.y, midZ + sizeZ * 0.08);
      drawTarget = pt3(center.x, center.y, midZ);
    }

    const orbitDist = Math.min(MAX_EXTERIOR_DIST_MM, Math.max(12_000, diag * 1.1));
    const revealEye = pt3(
      center.x - orbitDist * 0.68,
      center.y - orbitDist * 0.72,
      bounds.min.z + Math.max(7500, sizeZ * 1.2 + diag * 0.24),
    );
    const revealTarget = pt3(center.x, center.y, midZ);

    const assemblyDist = Math.min(MAX_EXTERIOR_DIST_MM, Math.max(9500, diag * 0.82));
    const assemblyEye = pt3(
      center.x - assemblyDist * 0.52,
      center.y - assemblyDist * 0.82,
      bounds.min.z + Math.max(4800, sizeZ * 0.75 + diag * 0.12),
    );
    const assemblyTarget = pt3(center.x, center.y, midZ);

    const finishDist = Math.min(MAX_EXTERIOR_DIST_MM, Math.max(8500, diag * 0.72));
    const finishEye = pt3(
      center.x - finishDist * 0.35,
      center.y - finishDist * 0.88,
      groundFloorMm + Math.max(EYE_HEIGHT_MM + 400, sizeZ * 0.48),
    );
    const finishTarget = pt3(
      targetRoom ? (center.x + targetRoom.center.x) / 2 : center.x,
      targetRoom ? (center.y + targetRoom.center.y) / 2 : center.y,
      midZ,
    );

    const cutWord = cutMode === "section" ? "Section" : "Plan";
    const shots: FlythroughShot[] = [
      {
        timeSec: 0,
        eyeMm: drawEye,
        targetMm: drawTarget,
        fovDeg: cutMode === "section" ? 36 : 38,
        easing: "ease_in_out",
        label: `${cutWord} drawing cut`,
        holdSec: 2,
        caption: `Clean ${cutWord.toLowerCase()} cut derived from the native model`,
        visualStyle: "hidden_line",
        cropBox3d: cutCropBox,
        finishReveal: 0,
        ...withAtm,
      },
      {
        timeSec: 4.5,
        eyeMm: revealEye,
        targetMm: revealTarget,
        fovDeg: 45,
        easing: "ease_in_out",
        label: "3D geometry reveal",
        holdSec: 1.2,
        caption:
          cutMode === "section"
            ? "Sweeping the section cut to reveal full native 3D geometry"
            : "Rising from the plan cut to reveal full native 3D geometry",
        visualStyle: "shaded_edges",
        cropBox3d: fullCropBox,
        finishReveal: 0.35,
        ...withAtm,
      },
      {
        timeSec: 8.5,
        eyeMm: assemblyEye,
        targetMm: assemblyTarget,
        fovDeg: 48,
        easing: "ease_in_out",
        label: "Massing & assembly",
        holdSec: 1.2,
        caption: "Full native 3D geometry before revealing surface finishes",
        visualStyle: "shaded_edges",
        cropBox3d: fullCropBox,
        finishReveal: 0.65,
        ...withAtm,
      },
      {
        timeSec: 12.5,
        eyeMm: finishEye,
        targetMm: finishTarget,
        fovDeg: 50,
        easing: "ease_in_out",
        label: "Material finishes",
        holdSec: 2.5,
        caption: "Real model finishes revealed without altering native geometry",
        visualStyle: "realistic",
        finishReveal: 1,
        ...withAtm,
      },
    ];

    const title = options.title?.trim() || "Drawing to Building";
    const subtitle =
      options.subtitle?.trim() ||
      `${cutWord} cut to 3D geometry and real material finishes`;
    const titleCards: FlythroughTitleCard[] = [
      { title, subtitle, durationSec: 2.5, atShot: 0 },
      ...(options.closingTitle?.trim()
        ? [
            {
              title: options.closingTitle.trim(),
              ...(options.closingSubtitle?.trim() ? { subtitle: options.closingSubtitle.trim() } : {}),
              durationSec: 2,
              atShot: shots.length,
            },
          ]
        : [{ title, subtitle: "Native cut and finish reveal", durationSec: 2, atShot: shots.length }]),
    ];

    const flythrough = flythroughSchema.parse({
      fps,
      shots,
      titleCards,
      ...(options.soundtrack ? { soundtrack: options.soundtrack } : {}),
      ...(presentationTheme ? { presentationTheme } : {}),
    });

    return {
      template: "drawing_to_building",
      name: options.name?.trim() || `${title} — Drawing to Building`,
      flythrough,
      cutMode,
      ...(targetRoom
        ? {
            targetRoom: {
              id: targetRoom.id,
              name: targetRoom.name,
              ...(targetRoom.levelName ? { levelName: targetRoom.levelName } : {}),
              floorMm: targetRoom.floorMm,
              areaM2: targetRoom.areaM2,
            },
          }
        : {}),
    };
  }

  if (options.template === "design_alternatives") {
    const cmp = options.comparison;
    if (!cmp || typeof cmp !== "object" || !cmp.before || !cmp.after) {
      throw new Error(
        "The Design Alternatives template requires comparison.before and comparison.after saved states with explicit labels and state/revision metadata.",
      );
    }
    const before = resolveStateRefString(cmp.before, "before");
    const after = resolveStateRefString(cmp.after, "after");
    if (
      before.stateRef.toLowerCase() === after.stateRef.toLowerCase() &&
      before.revision === after.revision &&
      (before.branchName ?? "").toLowerCase() === (after.branchName ?? "").toLowerCase() &&
      (before.viewId ?? "") === (after.viewId ?? "")
    ) {
      throw new Error(
        `Design Alternatives requires two distinct saved states or revisions (both before and after point to "${before.stateRef}").`,
      );
    }

    const viewpoints: MatchedViewpoint[] = [];
    if (cmp.viewpointViewIds && cmp.viewpointViewIds.length > 0) {
      if (cmp.viewpointViewIds.length > 4) {
        throw new Error("Design Alternatives supports at most 4 matched viewpointViewIds.");
      }
      for (const [idx, ref] of cmp.viewpointViewIds.entries()) {
        const view = findThreeDViewByIdOrName(model, ref);
        if (!view) {
          throw new Error(`Design Alternatives: saved 3D view "${ref}" was not found in this model.`);
        }
        const cam = viewCamera3d(model, view);
        if (!cam) {
          throw new Error(`Design Alternatives: saved 3D view "${view.name}" has no 3D camera.`);
        }
        viewpoints.push({
          id: `vp-${idx + 1}`,
          label: view.name,
          eyeMm: pt3(cam.eye.x, cam.eye.y, cam.eye.z),
          targetMm: pt3(cam.target.x, cam.target.y, cam.target.z),
          fovDeg: Math.min(110, Math.max(15, cam.fovDeg)),
        });
      }
    } else if (before.viewId && after.viewId) {
      const beforeView = findThreeDViewByIdOrName(model, before.viewId);
      if (!beforeView) {
        throw new Error(`Design Alternatives: before.viewId "${before.viewId}" was not found as a 3D view.`);
      }
      const afterView = findThreeDViewByIdOrName(model, after.viewId);
      if (!afterView) {
        throw new Error(`Design Alternatives: after.viewId "${after.viewId}" was not found as a 3D view.`);
      }
      const beforeCam = viewCamera3d(model, beforeView);
      const afterCam = viewCamera3d(model, afterView);
      if (!beforeCam) throw new Error(`Design Alternatives: before view "${beforeView.name}" has no 3D camera.`);
      if (!afterCam) throw new Error(`Design Alternatives: after view "${afterView.name}" has no 3D camera.`);
      const eyeDelta = pointDistanceMm(beforeCam.eye, afterCam.eye);
      const targetDelta = pointDistanceMm(beforeCam.target, afterCam.target);
      const fovDelta = Math.abs(beforeCam.fovDeg - afterCam.fovDeg);
      if (
        eyeDelta > MATCHED_VIEWPOINT_POS_TOL_MM ||
        targetDelta > MATCHED_VIEWPOINT_POS_TOL_MM ||
        fovDelta > MATCHED_VIEWPOINT_FOV_TOL_DEG
      ) {
        const units = unitSystemOf(model);
        throw new Error(
          `Design Alternatives requires matched viewpoints: before view "${beforeView.name}" and after view "${afterView.name}" differ (eye delta ${lengthText(eyeDelta, units)}, target delta ${lengthText(targetDelta, units)}, FOV delta ${fovDelta.toFixed(1)}°). Align both cameras or specify shared viewpointViewIds.`,
        );
      }
      viewpoints.push({
        id: "vp-1",
        label: beforeView.name,
        eyeMm: pt3(beforeCam.eye.x, beforeCam.eye.y, beforeCam.eye.z),
        targetMm: pt3(beforeCam.target.x, beforeCam.target.y, beforeCam.target.z),
        fovDeg: Math.min(110, Math.max(15, beforeCam.fovDeg)),
      });
    } else if (before.viewId || after.viewId) {
      const ref = before.viewId ?? after.viewId;
      if (!ref) throw new Error("Design Alternatives: missing saved 3D view reference.");
      const view = findThreeDViewByIdOrName(model, ref);
      if (!view) {
        throw new Error(`Design Alternatives: saved 3D view "${ref}" was not found in this model.`);
      }
      const cam = viewCamera3d(model, view);
      if (!cam) {
        throw new Error(`Design Alternatives: saved 3D view "${view.name}" has no 3D camera.`);
      }
      viewpoints.push({
        id: "vp-1",
        label: view.name,
        eyeMm: pt3(cam.eye.x, cam.eye.y, cam.eye.z),
        targetMm: pt3(cam.target.x, cam.target.y, cam.target.z),
        fovDeg: Math.min(110, Math.max(15, cam.fovDeg)),
      });
    } else {
      // Derive 2 matched viewpoints strictly from the native model bounds & primary space.
      const overviewDist = Math.min(MAX_EXTERIOR_DIST_MM, Math.max(11_000, diag * 0.95));
      viewpoints.push({
        id: "vp-1",
        label: "Overview viewpoint",
        eyeMm: pt3(
          center.x - overviewDist * 0.65,
          center.y - overviewDist * 0.72,
          bounds.min.z + Math.max(6500, sizeZ * 1.05 + diag * 0.2),
        ),
        targetMm: pt3(center.x, center.y, midZ),
        fovDeg: 45,
      });
      if (preTargetRoom) {
        const look = pickInteriorLookTarget(preTargetRoom);
        viewpoints.push({
          id: "vp-2",
          label: `${preTargetRoom.name} viewpoint`,
          eyeMm: pt3(preTargetRoom.center.x, preTargetRoom.center.y, preTargetRoom.floorMm + EYE_HEIGHT_MM),
          targetMm: pt3(look.x, look.y, preTargetRoom.floorMm + EYE_HEIGHT_MM - 100),
          fovDeg: 55,
        });
      }
    }

    const summarySuffix = cmp.changeSummary?.trim() ? ` — ${cmp.changeSummary.trim()}` : "";
    const shots: FlythroughShot[] = [];
    for (const [idx, vp] of viewpoints.entries()) {
      const beforeTime = idx * 4.5;
      // With >= 2 viewpoints, Before and After share the exact timestamp for an instantaneous matched-viewpoint cut.
      // With 1 viewpoint, advance timeSec by 0.5 s while holding the exact same camera pose so total path time > 0.
      const afterTime = viewpoints.length === 1 ? 0.5 : beforeTime;
      const beforeBadge: FlythroughStateBadge = {
        role: "before",
        label: before.label,
        stateRef: before.stateRef,
        ...(before.revision !== undefined ? { revision: before.revision } : {}),
        ...(before.branchName ? { branchName: before.branchName } : {}),
        ...(before.viewId ? { viewId: before.viewId } : {}),
        viewpointId: vp.id,
      };
      const afterBadge: FlythroughStateBadge = {
        role: "after",
        label: after.label,
        stateRef: after.stateRef,
        ...(after.revision !== undefined ? { revision: after.revision } : {}),
        ...(after.branchName ? { branchName: after.branchName } : {}),
        ...(after.viewId ? { viewId: after.viewId } : {}),
        viewpointId: vp.id,
      };
      shots.push(
        {
          timeSec: beforeTime,
          eyeMm: vp.eyeMm,
          targetMm: vp.targetMm,
          fovDeg: vp.fovDeg,
          easing: "ease_in_out",
          label: `${vp.label} — ${before.label}`,
          holdSec: 2.5,
          caption: `${before.label} (${before.stateRef})${summarySuffix}`,
          stateBadge: beforeBadge,
          ...withAtm,
        },
        {
          timeSec: afterTime,
          eyeMm: vp.eyeMm,
          targetMm: vp.targetMm,
          fovDeg: vp.fovDeg,
          easing: "ease_in_out",
          label: `${vp.label} — ${after.label}`,
          holdSec: 2.5,
          caption: `${after.label} (${after.stateRef})${summarySuffix}`,
          stateBadge: afterBadge,
          ...withAtm,
        },
      );
    }

    const title = options.title?.trim() || "Design Alternatives";
    const subtitle =
      options.subtitle?.trim() ||
      `${before.label} (${before.stateRef}) vs ${after.label} (${after.stateRef})`;
    const titleCards: FlythroughTitleCard[] = [
      { title, subtitle, durationSec: 2.5, atShot: 0 },
      ...(options.closingTitle?.trim()
        ? [
            {
              title: options.closingTitle.trim(),
              ...(options.closingSubtitle?.trim() ? { subtitle: options.closingSubtitle.trim() } : {}),
              durationSec: 2,
              atShot: shots.length,
            },
          ]
        : [
            {
              title,
              subtitle: `Matched viewpoints · ${before.stateRef} -> ${after.stateRef}`,
              durationSec: 2,
              atShot: shots.length,
            },
          ]),
    ];

    const flythrough = flythroughSchema.parse({
      fps,
      shots,
      titleCards,
      ...(options.soundtrack ? { soundtrack: options.soundtrack } : {}),
      ...(presentationTheme ? { presentationTheme } : {}),
    });

    return {
      template: "design_alternatives",
      name: options.name?.trim() || `${title} — ${before.label} vs ${after.label}`,
      flythrough,
      comparisonSummary: {
        beforeLabel: before.label,
        beforeStateRef: before.stateRef,
        afterLabel: after.label,
        afterStateRef: after.stateRef,
        matchedViewpoints: viewpoints.length,
      },
      ...(preTargetRoom
        ? {
            targetRoom: {
              id: preTargetRoom.id,
              name: preTargetRoom.name,
              ...(preTargetRoom.levelName ? { levelName: preTargetRoom.levelName } : {}),
              floorMm: preTargetRoom.floorMm,
              areaM2: preTargetRoom.areaM2,
            },
          }
        : {}),
    };
  }

  // Template: "plan_to_room" — steep overhead plan perspective descending continuously into a real room's eye-level interior viewpoint.
  const targetRoom = preTargetRoom;
  if (!targetRoom) {
    throw new Error("The Plan to Room template needs at least one room or space in the model.");
  }
  const roomBox = boxOf(targetRoom.outline);
  const roomSpan = Math.min(40_000, Math.max(3000, Math.hypot(roomBox.maxX - roomBox.minX, roomBox.maxY - roomBox.minY)));
  const lookTarget = pickInteriorLookTarget(targetRoom);
  const lookDir = normalize2(lookTarget.x - targetRoom.center.x, lookTarget.y - targetRoom.center.y);

  // Shot 1: Steep overhead plan overview framing the building footprint (slightly offset from zenith for stable up-vector).
  const planHeight = Math.min(MAX_EXTERIOR_DIST_MM, Math.max(14_000, diag * 1.45));
  const planEye = pt3(center.x - diag * 0.08, center.y - diag * 0.14, bounds.min.z + planHeight);
  const planTarget = pt3(center.x, center.y, targetRoom.floorMm);

  // Shot 2: Descending transition focusing on the selected room footprint.
  const descentDist = Math.max(4500, roomSpan * 0.9);
  const descentEye = pt3(
    targetRoom.center.x - lookDir.x * descentDist * 0.55,
    targetRoom.center.y - lookDir.y * descentDist * 0.55,
    targetRoom.floorMm + Math.max(5500, roomSpan * 0.95),
  );
  const descentTarget = pt3(targetRoom.center.x, targetRoom.center.y, targetRoom.floorMm + 1200);

  // Shot 3: Interior eye-level viewpoint inside the selected room.
  const interiorEye = pt3(
    targetRoom.center.x,
    targetRoom.center.y,
    targetRoom.floorMm + EYE_HEIGHT_MM,
  );
  const interiorTarget = pt3(
    lookTarget.x,
    lookTarget.y,
    targetRoom.floorMm + EYE_HEIGHT_MM - 100,
  );

  const levelSuffix = targetRoom.levelName ? ` · ${targetRoom.levelName}` : "";
  const shots: FlythroughShot[] = [
    {
      timeSec: 0,
      eyeMm: planEye,
      targetMm: planTarget,
      fovDeg: 38,
      easing: "ease_in_out",
      label: "Plan overview",
      holdSec: 2,
      caption: `Plan overview${levelSuffix} — locating ${targetRoom.name}`,
      ...withAtm,
    },
    {
      timeSec: 4,
      eyeMm: descentEye,
      targetMm: descentTarget,
      fovDeg: 48,
      easing: "ease_in_out",
      label: `Focus: ${targetRoom.name}`,
      holdSec: 1,
      caption: `${targetRoom.name}${targetRoom.areaM2 > 0 ? ` (${targetRoom.areaM2} m²)` : ""}`,
      ...withAtm,
    },
    {
      timeSec: 8.5,
      eyeMm: interiorEye,
      targetMm: interiorTarget,
      fovDeg: 58,
      easing: "ease_in_out",
      label: `${targetRoom.name} interior`,
      holdSec: 2,
      caption: `Eye-level interior view · ${targetRoom.name}${levelSuffix}`,
      ...withAtm,
    },
  ];

  const title = options.title?.trim() || `Plan to ${targetRoom.name}`;
  const subtitle = options.subtitle?.trim() || `Plan overview into ${targetRoom.name}${levelSuffix}`;
  const titleCards: FlythroughTitleCard[] = [
    { title, subtitle, durationSec: 2.5, atShot: 0 },
    ...(options.closingTitle?.trim()
      ? [{
          title: options.closingTitle.trim(),
          ...(options.closingSubtitle?.trim() ? { subtitle: options.closingSubtitle.trim() } : {}),
          durationSec: 2,
          atShot: shots.length,
        }]
      : [{ title: targetRoom.name, subtitle: "Generated from native room bounds", durationSec: 2, atShot: shots.length }]),
  ];

  const flythrough = flythroughSchema.parse({
    fps,
    shots,
    titleCards,
    ...(options.soundtrack ? { soundtrack: options.soundtrack } : {}),
    ...(presentationTheme ? { presentationTheme } : {}),
  });

  return {
    template: "plan_to_room",
    name: options.name?.trim() || `${title} — Plan to Room`,
    flythrough,
    targetRoom: {
      id: targetRoom.id,
      name: targetRoom.name,
      ...(targetRoom.levelName ? { levelName: targetRoom.levelName } : {}),
      floorMm: targetRoom.floorMm,
      areaM2: targetRoom.areaM2,
    },
  };
}
