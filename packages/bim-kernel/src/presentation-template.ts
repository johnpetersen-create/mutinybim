import {
  flythroughSchema,
  type Flythrough,
  type FlythroughPresentationTheme,
  type FlythroughShot,
  type FlythroughSoundtrack,
  type FlythroughTitleCard,
} from "./flythrough";
import { boxOf, outlineAreaMm2, spaceOutlines } from "./spaces/space-geometry";
import { roomiestPoint, walkStart } from "./spaces/walk-start";
import { elementsOfKind } from "./store";
import type { Point3 } from "./math/point-bounds";
import type { BimElement, ModelState, Vec2 } from "./types";
import type { ViewAtmosphere } from "./view-atmosphere";
import { elementsAabb } from "./view3d";

/**
 * Native presentation template builder: derives an editable, saved-ready
 * storyboard (`Flythrough`) strictly from a model's actual bounding box,
 * ground-level entrance and spaces without modifying any native model elements.
 */

export const PRESENTATION_TEMPLATE_IDS = ["arrival", "plan_to_room"] as const;
export type PresentationTemplateId = (typeof PRESENTATION_TEMPLATE_IDS)[number];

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

/**
 * Generate a native, editable storyboard (`Flythrough`) from the actual saved
 * model geometry (bounding box, ground-level entrance, and rooms/spaces).
 *
 * Pure and read-only: never modifies any model element. Callers can inspect
 * or edit shots, captions, title cards, timing, and `presentationTheme` before
 * saving the storyboard onto a 3D view.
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
