import { z } from "zod";
import { lengthText, unitSystemOf } from "./display-units";
import { round, roundVec, tiltedZ } from "./geometry";
import { supportsPlacement } from "./materials/registry";
import { partHosting } from "./library/part-hosting";
import { carryLineJoins, lineJoinsOf } from "./joins/solve";
import { carryHostedIndex } from "./qto/hosted";
import { planGapsOf, planHostHoles } from "./hosting/voids";
import { viewFloorMm } from "./levels";
import { footprintOverHoles, footprintOverOpening, inSlabOpening, slabTop, type FootprintOverOpening } from "./placement/slab-top";
import { clearanceBounds, localBounds, paramValue, partFootprint, partSweep, resolveDim, resolveGeometry, resolveSymbol, type LocalBox, type PartTypeDefinition } from "./parts";
import { mountClearance, placeClearance, resolveClearances, resolvePositionEnvelopes, staysOverhead, type ClearanceFace, type PlacedClearance, type ResolvedClearance, type ResolvedEnvelope } from "./part-model/clearance";
import type { Dim } from "./part-dim";
import { mountBox } from "./part-mount";
import { pathLength, profileElevationAt } from "./placement/geometric-math";
import { pointInOutline } from "./propose/perimeter";
import { registerRevisionCarry } from "./revision-carry";
import { elementsOfKind, recordsOfKinds } from "./store";
import { surfaceFaceKinds, surfaceFaceRow, type SurfaceFaceRow } from "./surfaces/faces";
import type { BimElement, ElementId, ModelState, PartInstance, Slab, Vec2, Wall } from "./types";
import { ELEMENT_ID_MAX_LENGTH } from "./ids";

/**
 * Where equipment sits and the space it needs, read from the model: the
 * surface a placed part stands on (its host: one of our slabs or roofs, or a
 * linked slab or roof), its curb, and its clearance zones placed in the world.
 *
 * A host is the engineer's statement "this unit stands on that deck". The
 * kernel keeps it and checks it against heights; it never picks a host by
 * itself. Linked hosts carry the surface top the person or agent picked,
 * because the linked model lives outside the kernel; the lint engine
 * re-checks that against the current linked index.
 */

const idSchema = z.string().min(1).max(ELEMENT_ID_MAX_LENGTH);

export const HOST_SURFACES = ["slab", "roof"] as const;
export type HostSurface = (typeof HOST_SURFACES)[number];

const facePoint = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();
const mountFields = {
  elementId: idSchema,
  /** Where on the host, in its frame, mm. */
  at: z.object({ x: z.number().finite().min(-100_000).max(100_000), y: z.number().finite().min(-100_000).max(100_000) }).strict(),
  /** Its base above the host's base, mm. */
  heightMm: z.number().finite().min(-100_000).max(100_000),
  /** Its turn from the host's rotation, degrees. Absent: 0. */
  turnDeg: z.number().finite().min(-360).max(360).optional(),
};

export const partHostSchema = z.discriminatedUnion("kind", [
  /**
   * One of our slabs, or another element whose top a part can stand on
   * (`standsOnRow`: an add-on's roof or deck). `elementId` says which; the
   * stored word stays `slab` for all of them, so a server or browser of any
   * age reads the record. Read its face at the part's insertion point.
   */
  z.object({ kind: z.literal("slab"), elementId: idSchema }).strict(),
  // Snapshot the oriented finish segment so replay and offline moves need no external IFC.
  z.object({
    kind: z.literal("linked_wall_face"),
    // The local direction the family presents to the room. Legacy families face +Y.
    frontAxis: z.enum(["+x", "-x", "+y", "-y"]).optional(),
    linkedModelId: idSchema,
    globalId: idSchema,
    start: facePoint,
    end: facePoint,
    // A finish segment may start at a doorway. The full axis survives offline moves.
    wallAxis: z.object({ start: facePoint, end: facePoint }).strict().optional(),
    stationMm: z.number().finite().min(0).max(10_000_000),
    side: z.union([z.literal(1), z.literal(-1)]),
    faceOffsetMm: z.number().finite().min(-1000).max(1000).optional(),
  }).strict(),
  /** A linked model's slab or roof. */
  z
    .object({
      kind: z.literal("linked"),
      /** The linked model (reference) id. */
      referenceId: idSchema,
      /** IFC GlobalId of the slab or roof, when known. */
      globalId: z.string().min(1).max(64).optional(),
      /** The viewer's item id, when the host was picked in 3D. */
      localId: z.number().int().min(0).optional(),
      name: z.string().trim().min(1).max(120),
      /** Slab or roof, when known (a pick in 3D may not know yet). */
      surface: z.enum(HOST_SURFACES).optional(),
      /** Top of the surface under the part, model elevation (mm), when it was chosen. */
      topMm: z.number().finite().min(-1_000_000).max(1_000_000),
    })
    .strict(),
  /**
   * One of our elements placed along a line or path (a beam, a wall, a
   * curb), at a station along it from its start. Written only to peers
   * advertising `parts:line_host` (part-model/unit-gate.ts).
   */
  z.object({
    kind: z.literal("element"), elementId: idSchema, stationMm: z.number().finite().min(0).max(10_000_000),
    /** Move with a straight beam in plan. Absent or false keeps the elevation-only seat. */
    followXY: z.boolean().optional(),
  }).strict(),
  /**
   * Mounted flush on one vertical finish face of a wall: either a long face
   * (`side: 1` left/+normal, `side: -1` right/-normal) at `stationMm` along its
   * start → end axis (extending past 0 or length along a joined outer corner),
   * or a narrow end face (`side: "start"` or `"end"`) at lateral offset
   * `stationMm` across the end face (0 = centred). Local +Y points out of the
   * finish face into the room. Long faces with `stationMm >= 0` require
   * `parts:wall_face_host`; end faces and negative stations additionally
   * require `parts:wall_end_host` (part-model/unit-gate.ts).
   */
  z
    .object({
      kind: z.literal("wall_face"),
      elementId: idSchema,
      stationMm: z.number().finite().min(-10_000_000).max(10_000_000),
      side: z.union([z.literal(1), z.literal(-1), z.literal("start"), z.literal("end")]),
      faceOffsetMm: z.number().finite().min(-1000).max(1000).optional(),
    })
    .strict(),
  /**
   * Mounted on another placed part (a reader on a bollard) at a point in that
   * part's own frame (+X along its rotation), and moves, turns and rises with
   * it. Written only to peers advertising `parts:part_host`
   * (part-model/unit-gate.ts).
   */
  z.object({ kind: z.literal("part"), ...mountFields }).strict(),
  /** Native point component. Requires parts:point_component_host on both peers. */
  z.object({ kind: z.literal("point_component"), ...mountFields }).strict(),
]);
export type PartHost = z.infer<typeof partHostSchema>;
export type PartOnPartHost = Extract<PartHost, { kind: "part" }>;

/** The protocol feature for a part mounted on another part (`PartHost` kind `part`). */
export const PARTS_PART_HOST_FEATURE = "parts:part_host";
export const PARTS_POINT_COMPONENT_HOST_FEATURE = "parts:point_component_host";

export type PartMountHost = Extract<PartHost, { kind: "part" | "point_component" }>;
export function isPartMount(ref: PartHost | undefined): ref is PartMountHost {
  return ref?.kind === "part" || ref?.kind === "point_component";
}

type MountCarrier = Pick<PartInstance, "id" | "mark" | "position" | "levelId" | "offsetMm" | "rotationDeg" | "host">;

/** Only an explicit point placement supplies the component's level and base. */
export function mountCarrier(el: BimElement | undefined, kind: PartMountHost["kind"]): MountCarrier | null {
  if (kind === "part") return el?.kind === "part" && el.planned === undefined ? el : null;
  if (el?.kind !== "component" || el.placement?.kind !== "point") return null;
  // Plan edits update the native fields. The placement supplies the vertical datum.
  return { id: el.id, mark: el.typeName, position: el.position, rotationDeg: el.rotationDeg, levelId: el.placement.levelId, offsetMm: el.placement.offsetMm ?? 0 };
}

export const WALL_FACE_SIDES = [1, -1, "start", "end"] as const;
export type WallFaceSide = (typeof WALL_FACE_SIDES)[number];
export type WallLongFaceSide = 1 | -1;
export type WallEndFaceSide = "start" | "end";

export function isWallEndSide(side: WallFaceSide): side is WallEndFaceSide {
  return side === "start" || side === "end";
}

/** The protocol feature for a part mounted on a wall's finish face (`PartHost` kind `wall_face`). */
export const PARTS_WALL_FACE_HOST_FEATURE = "parts:wall_face_host";

/**
 * The protocol feature for a part mounted on a wall's start/end face
 * (`side: "start" | "end"`) or on a joined outer-corner stretch before the
 * wall's start (`stationMm < 0`).
 */
export const PARTS_WALL_END_HOST_FEATURE = "parts:wall_end_host";

export interface WallFaceSpan {
  readonly minMm: number;
  readonly maxMm: number;
}

/**
 * Visible station range `[minMm, maxMm]` along `wall.start -> wall.end` for a
 * long finish face (`side: 1` left, `-1` right). At a free end this stays
 * `[0, len]`. At a joined corner where the outer face extends past the
 * centreline end, the span reaches as far as the joined face does.
 */
export function wallFaceSpan(
  elements: SpatialElements | undefined,
  wall: Pick<Wall, "start" | "end" | "thickness"> & { readonly id?: ElementId | string },
  side: WallLongFaceSide,
): WallFaceSpan {
  const len = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
  if (!elements || !wall.id) return { minMm: 0, maxMm: len };
  const joins = lineJoinsOf(elements, wall.id);
  if (!joins) return { minMm: 0, maxMm: len };
  const startFace = side === 1 ? joins.faces.startLeft : joins.faces.startRight;
  const endFace = side === 1 ? joins.faces.endLeft : joins.faces.endRight;
  return {
    minMm: Math.min(0, startFace),
    maxMm: Math.max(len, endFace),
  };
}

export const PARTS_LINKED_WALL_FACE_FEATURE = "parts:linked_wall_face";
export const PARTS_LINKED_WALL_FRONT_FEATURE = "parts:linked_wall_front";
export type LinkedWallHost = Extract<PartHost, { kind: "linked_wall_face" }>;

/** A snap supplies new geometry. Only the family's mount settings follow it to the new face. */
export function withLinkedWallMount(
  face: LinkedWallHost,
  { frontAxis, faceOffsetMm }: Pick<LinkedWallHost, "frontAxis" | "faceOffsetMm">,
): LinkedWallHost {
  const { frontAxis: _axis, faceOffsetMm: _offset, ...geometry } = face;
  return {
    ...geometry,
    ...(frontAxis !== undefined && frontAxis !== "+y" ? { frontAxis } : {}),
    ...(faceOffsetMm !== undefined && faceOffsetMm !== 0 ? { faceOffsetMm } : {}),
  };
}

export function linkedWallFrame(host: LinkedWallHost): WallFaceFrame {
  const frame = wallFaceFrame({ ...host, thickness: 0 }, host.stationMm, host.side, host.faceOffsetMm);
  if (!host.frontAxis || host.frontAxis === "+y") return frame;
  // Only turn the part. The finish face, outward normal and station never rotate with it.
  const turn = host.frontAxis === "+x" ? 90 : host.frontAxis === "-x" ? -90 : 180;
  return { ...frame, rotationDeg: normalizeAngleDeg(frame.rotationDeg + turn) };
}

export interface WallFaceFrame {
  readonly position: Vec2;
  /** Counter-clockwise degrees from east. The part’s front (normally local +Y) points into the room. */
  readonly rotationDeg: number;
  readonly normal: Vec2;
  readonly tangent: Vec2;
  readonly clampedStationMm: number;
  readonly wallLengthMm: number;
}

function normalizeAngleDeg(deg: number): number {
  const r = round(((deg % 360) + 360) % 360, 6);
  return r === 360 ? 0 : r;
}

/**
 * Exact plan insertion point and outward-facing rotation on one finish face of
 * `wall`. For a long face (`side: 1` left, `-1` right), `stationMm` runs along
 * `wall.start -> wall.end` (extending past 0 or length along a joined outer
 * corner when `elements` is supplied). For an end face (`side: "start"` or
 * `"end"`), `stationMm` is the lateral offset across the end face (0 = centred).
 * Local +Y always points straight out of the chosen finish face.
 */
export function wallFaceFrame(
  wall: Pick<Wall, "start" | "end" | "thickness"> & { readonly id?: ElementId | string },
  stationMm: number,
  side: WallFaceSide,
  faceOffsetMm = 0,
  elements?: SpatialElements,
): WallFaceFrame {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  const ux = len > 1e-6 ? dx / len : 1;
  const uy = len > 1e-6 ? dy / len : 0;
  const baseDeg = (Math.atan2(uy, ux) * 180) / Math.PI;
  if (isWallEndSide(side)) {
    const isStart = side === "start";
    const nx = isStart ? (ux === 0 ? 0 : -ux) : ux;
    const ny = isStart ? (uy === 0 ? 0 : -uy) : uy;
    // Local +X runs along the end face so local +Y (-sin θ, cos θ) points along (nx, ny).
    const tx = isStart ? (uy === 0 ? 0 : -uy) : uy;
    const ty = isStart ? ux : (ux === 0 ? 0 : -ux);
    const half = wall.thickness / 2;
    const clamped = Math.min(half, Math.max(-half, stationMm));
    const anchor = isStart ? wall.start : wall.end;
    const position = roundVec({
      x: anchor.x + tx * clamped + nx * faceOffsetMm,
      y: anchor.y + ty * clamped + ny * faceOffsetMm,
    });
    const rotationDeg = normalizeAngleDeg(baseDeg + (isStart ? 90 : -90));
    return {
      position,
      rotationDeg,
      normal: { x: nx, y: ny },
      tangent: { x: tx, y: ty },
      clampedStationMm: round(clamped),
      wallLengthMm: round(len),
    };
  }
  const nx = side === 1 ? -uy : uy;
  const ny = side === 1 ? ux : -ux;
  let clamped: number;
  if (len <= 1e-6) {
    clamped = 0;
  } else if (stationMm >= 0 && stationMm <= len) {
    clamped = stationMm;
  } else {
    const span = elements && wall.id ? wallFaceSpan(elements, wall, side) : { minMm: 0, maxMm: len };
    clamped = Math.min(span.maxMm, Math.max(span.minMm, stationMm));
  }
  const out = wall.thickness / 2 + faceOffsetMm;
  const position = roundVec({
    x: wall.start.x + ux * clamped + nx * out,
    y: wall.start.y + uy * clamped + ny * out,
  });
  const rotationDeg = normalizeAngleDeg(baseDeg + (side === 1 ? 0 : 180));
  return {
    position,
    rotationDeg,
    normal: { x: nx, y: ny },
    tangent: { x: ux, y: uy },
    clampedStationMm: round(clamped),
    wallLengthMm: round(len),
  };
}

/** Which face of `wall` (`1` = left/+normal, `-1` = right/-normal) faces toward `point`. */
export function wallFaceSideToward(wall: Pick<Wall, "start" | "end">, point: Vec2): 1 | -1 {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const cross = dx * (point.y - wall.start.y) - dy * (point.x - wall.start.x);
  return cross >= 0 ? 1 : -1;
}

/** Project `point` onto a long face of `wall`: clamped station from `wall.start`, facing side, and distance to that finish face. */
export function wallStationOf(
  wall: Pick<Wall, "start" | "end" | "thickness"> & { readonly id?: ElementId | string },
  point: Vec2,
  elements?: SpatialElements,
  allowNegativeStation = true,
): { readonly stationMm: number; readonly side: 1 | -1; readonly distanceMm: number; readonly frame: WallFaceFrame } {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  const proj = len > 1e-6 ? ((point.x - wall.start.x) * dx + (point.y - wall.start.y) * dy) / len : 0;
  const side = wallFaceSideToward(wall, point);
  let stationMm: number;
  if (len <= 1e-6) {
    stationMm = 0;
  } else if (proj >= 0 && proj <= len) {
    stationMm = proj;
  } else {
    const span = elements && wall.id ? wallFaceSpan(elements, wall, side) : { minMm: 0, maxMm: len };
    const minMm = allowNegativeStation ? span.minMm : Math.max(0, span.minMm);
    stationMm = Math.min(span.maxMm, Math.max(minMm, proj));
  }
  const frame = wallFaceFrame(wall, stationMm, side, 0, elements);
  const distanceMm = Math.hypot(point.x - frame.position.x, point.y - frame.position.y);
  return { stationMm: round(stationMm), side, distanceMm, frame };
}

/** Project `point` onto the nearest visible face of `wall` (long faces including joined corners, plus free start/end faces when `wallEndAllowed`). */
function nearestFaceOnWall(
  wall: Wall,
  point: Vec2,
  elements: SpatialElements,
  wallEndAllowed: boolean,
): { readonly stationMm: number; readonly side: WallFaceSide; readonly distanceMm: number; readonly frame: WallFaceFrame } {
  let best: { readonly stationMm: number; readonly side: WallFaceSide; readonly distanceMm: number; readonly frame: WallFaceFrame } =
    wallStationOf(wall, point, elements, wallEndAllowed);
  if (!wallEndAllowed) return best;
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-6) return best;
  const proj = ((point.x - wall.start.x) * dx + (point.y - wall.start.y) * dy) / len;
  if (proj > 0 && proj < len) return best;
  const joins = lineJoinsOf(elements, wall.id);
  const candidateSide: WallEndFaceSide | null =
    proj <= 0 && (!joins || joins.cleanups[0].style === "free")
      ? "start"
      : proj >= len && (!joins || joins.cleanups[1].style === "free")
        ? "end"
        : null;
  if (!candidateSide) return best;
  const frame = wallFaceFrame(wall, 0, candidateSide, 0, elements);
  const distanceMm = Math.hypot(point.x - frame.position.x, point.y - frame.position.y);
  if (distanceMm < best.distanceMm) {
    best = { stationMm: 0, side: candidateSide, distanceMm, frame };
  }
  return best;
}

export interface NearestWallFace {
  readonly wallId: ElementId;
  readonly stationMm: number;
  readonly side: WallFaceSide;
  readonly position: Vec2;
  readonly rotationDeg: number;
  readonly distanceMm: number;
  readonly label: string;
}

// ── Incremental indexes for wall-face hosting (carried across revisions) ────

type SpatialElements = Readonly<Record<string, BimElement>>;

const WALL_CELL_MM = 4000;

interface WallGridIndex {
  /** `${levelName}|${cx}|${cy}` -> wall ids whose bounding box + thickness overlaps that cell. */
  readonly cells: Map<string, Set<ElementId>>;
  /** wallId -> cell keys currently holding it (for O(1) incremental removal on update/delete). */
  readonly keysByWall: Map<ElementId, readonly string[]>;
}

const wallGridCache = new WeakMap<SpatialElements, WallGridIndex>();

function wallCellKeys(wall: Wall): string[] {
  const pad = wall.thickness / 2;
  const lvl = wall.partition?.level ?? "";
  const x0 = Math.floor((Math.min(wall.start.x, wall.end.x) - pad) / WALL_CELL_MM);
  const x1 = Math.floor((Math.max(wall.start.x, wall.end.x) + pad) / WALL_CELL_MM);
  const y0 = Math.floor((Math.min(wall.start.y, wall.end.y) - pad) / WALL_CELL_MM);
  const y1 = Math.floor((Math.max(wall.start.y, wall.end.y) + pad) / WALL_CELL_MM);
  const out: string[] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(`${lvl}|${x}|${y}`);
  return out;
}

function addWallToGrid(grid: WallGridIndex, wall: Wall): void {
  const keys = wallCellKeys(wall);
  grid.keysByWall.set(wall.id, keys);
  for (const k of keys) {
    let bucket = grid.cells.get(k);
    if (!bucket) {
      bucket = new Set();
      grid.cells.set(k, bucket);
    }
    bucket.add(wall.id);
  }
}

function removeWallFromGrid(grid: WallGridIndex, id: ElementId): void {
  const prev = grid.keysByWall.get(id);
  if (!prev) return;
  for (const k of prev) {
    const bucket = grid.cells.get(k);
    if (!bucket) continue;
    bucket.delete(id);
    if (bucket.size === 0) grid.cells.delete(k);
  }
  grid.keysByWall.delete(id);
}

function wallGridFor(elements: SpatialElements): WallGridIndex {
  const cached = wallGridCache.get(elements);
  if (cached) return cached;
  const grid: WallGridIndex = { cells: new Map(), keysByWall: new Map() };
  for (const wall of elementsOfKind(elements, "wall")) addWallToGrid(grid, wall);
  wallGridCache.set(elements, grid);
  return grid;
}

function cloneWallGrid(from: WallGridIndex): WallGridIndex {
  const cells = new Map<string, Set<ElementId>>();
  for (const [k, s] of from.cells) cells.set(k, new Set(s));
  return { cells, keysByWall: new Map(from.keysByWall) };
}

registerRevisionCarry("spatial.walls-grid", (from, to, changedIds) => {
  const prev = wallGridCache.get(from);
  if (!prev) return;
  let anyWall = false;
  for (const id of changedIds) {
    if (from[id]?.kind === "wall" || to[id]?.kind === "wall") {
      anyWall = true;
      break;
    }
  }
  if (!anyWall) {
    wallGridCache.set(to, prev);
    return;
  }
  const next = cloneWallGrid(prev);
  for (const id of changedIds) {
    const a = from[id];
    const b = to[id];
    if (a?.kind !== "wall" && b?.kind !== "wall") continue;
    if (a?.kind === "wall") removeWallFromGrid(next, a.id);
    if (b?.kind === "wall") addWallToGrid(next, b);
  }
  wallGridCache.set(to, next);
});

interface WallHostIndex {
  /** wallId -> set of placed part ids with `host.kind === "wall_face"`. */
  readonly byWall: Map<string, Set<ElementId>>;
  /** partId -> host wallId. */
  readonly wallOfPart: Map<ElementId, string>;
}

const wallHostCache = new WeakMap<SpatialElements, WallHostIndex>();

function addPartHost(idx: WallHostIndex, part: PartInstance): void {
  if (part.planned !== undefined || part.host?.kind !== "wall_face") return;
  const wId = part.host.elementId;
  idx.wallOfPart.set(part.id, wId);
  let set = idx.byWall.get(wId);
  if (!set) {
    set = new Set();
    idx.byWall.set(wId, set);
  }
  set.add(part.id);
}

function removePartHost(idx: WallHostIndex, partId: ElementId): void {
  const wId = idx.wallOfPart.get(partId);
  if (wId === undefined) return;
  const set = idx.byWall.get(wId);
  if (set) {
    set.delete(partId);
    if (set.size === 0) idx.byWall.delete(wId);
  }
  idx.wallOfPart.delete(partId);
}

function wallHostIndexFor(elements: SpatialElements): WallHostIndex {
  const cached = wallHostCache.get(elements);
  if (cached) return cached;
  const idx: WallHostIndex = { byWall: new Map(), wallOfPart: new Map() };
  for (const part of elementsOfKind(elements, "part")) addPartHost(idx, part);
  wallHostCache.set(elements, idx);
  return idx;
}

registerRevisionCarry("spatial.wall-hosts", (from, to, changedIds) => {
  const prev = wallHostCache.get(from);
  if (!prev) return;
  let anyHostChange = false;
  for (const id of changedIds) {
    const a = from[id];
    const b = to[id];
    const aWall = a?.kind === "part" && a.planned === undefined && a.host?.kind === "wall_face" ? a.host.elementId : undefined;
    const bWall = b?.kind === "part" && b.planned === undefined && b.host?.kind === "wall_face" ? b.host.elementId : undefined;
    if (aWall !== bWall) {
      anyHostChange = true;
      break;
    }
  }
  if (!anyHostChange) {
    wallHostCache.set(to, prev);
    return;
  }
  const byWall = new Map<string, Set<ElementId>>();
  for (const [k, s] of prev.byWall) byWall.set(k, new Set(s));
  const next: WallHostIndex = { byWall, wallOfPart: new Map(prev.wallOfPart) };
  for (const id of changedIds) {
    const a = from[id];
    const b = to[id];
    if (a?.kind === "part") removePartHost(next, a.id);
    if (b?.kind === "part") addPartHost(next, b);
  }
  wallHostCache.set(to, next);
});

/**
 * Every placed part hosted via `wall_face` on any wall in `wallIds`, without
 * scanning the model's parts. Reads the incremental index on `baseElements`
 * and reconciles only `touchedIds` against `working`.
 */
export function partsHostedOnWalls(
  baseElements: SpatialElements,
  working: SpatialElements,
  wallIds: ReadonlySet<string>,
  touchedIds: readonly ElementId[] = [],
): PartInstance[] {
  if (wallIds.size === 0) return [];
  const idx = wallHostIndexFor(baseElements);
  const candidateIds = new Set<ElementId>();
  for (const wId of wallIds) {
    const hosted = idx.byWall.get(wId);
    if (hosted) for (const pid of hosted) candidateIds.add(pid);
  }
  for (const tid of touchedIds) {
    const el = working[tid];
    if (el?.kind === "part" && el.planned === undefined && el.host?.kind === "wall_face" && wallIds.has(el.host.elementId)) {
      candidateIds.add(el.id);
    }
  }
  const out: PartInstance[] = [];
  for (const pid of candidateIds) {
    const el = working[pid];
    if (el?.kind === "part" && el.planned === undefined && el.host?.kind === "wall_face" && wallIds.has(el.host.elementId)) {
      out.push(el);
    }
  }
  return out;
}

// ── Parts that follow their hosts (carried across revisions, like the wall-host index) ──

/** Carrier id to mounted part ids, including point components and straight beams. */
const partHostCache = new WeakMap<SpatialElements, Map<string, Set<ElementId>>>();

function guestHostOf(el: BimElement | undefined): string | undefined {
  if (el?.kind !== "part" || el.planned !== undefined) return undefined;
  const host = el.host;
  return isPartMount(host) || (host?.kind === "element" && host.followXY === true) ? host.elementId : undefined;
}

function partHostIndexFor(elements: SpatialElements): Map<string, Set<ElementId>> {
  const cached = partHostCache.get(elements);
  if (cached) return cached;
  const idx = new Map<string, Set<ElementId>>();
  for (const part of elementsOfKind(elements, "part")) {
    const h = guestHostOf(part);
    if (h === undefined) continue;
    let set = idx.get(h);
    if (!set) idx.set(h, (set = new Set()));
    set.add(part.id);
  }
  partHostCache.set(elements, idx);
  return idx;
}

registerRevisionCarry("spatial.part-hosts", (from, to, changedIds) => {
  const prev = partHostCache.get(from);
  if (!prev) return;
  const moved = [...changedIds].filter((id) => guestHostOf(from[id]) !== guestHostOf(to[id]));
  if (moved.length === 0) {
    partHostCache.set(to, prev);
    return;
  }
  const next = new Map<string, Set<ElementId>>();
  for (const [k, s] of prev) next.set(k, new Set(s));
  for (const id of moved) {
    const was = guestHostOf(from[id]);
    const now = guestHostOf(to[id]);
    if (was !== undefined) {
      const set = next.get(was);
      set?.delete(id as ElementId);
      if (set?.size === 0) next.delete(was);
    }
    if (now !== undefined) {
      let set = next.get(now);
      if (!set) next.set(now, (set = new Set()));
      set.add(id as ElementId);
    }
  }
  partHostCache.set(to, next);
});

/**
 * Every placed part mounted on a part in `hostIds`, without scanning the
 * model's parts: the index on `baseElements`, reconciled with `touchedIds`
 * against `working`.
 */
export function partsHostedOnParts(baseElements: SpatialElements, working: SpatialElements, hostIds: ReadonlySet<string>, touchedIds: readonly ElementId[] = []): PartInstance[] {
  if (hostIds.size === 0) return [];
  const idx = partHostIndexFor(baseElements);
  const candidates = new Set<ElementId>();
  for (const h of hostIds) for (const id of idx.get(h) ?? []) candidates.add(id);
  for (const id of touchedIds) candidates.add(id);
  const out: PartInstance[] = [];
  for (const id of candidates) {
    const el = working[id];
    const h = guestHostOf(el);
    if (el?.kind === "part" && isPartMount(el.host) && h !== undefined && hostIds.has(h)) out.push(el);
  }
  return out;
}

/**
 * Nearest wall finish face to `point` on `levelId`'s level within `maxDistanceMm`
 * (default 450 mm). Uses the incremental per-level spatial wall grid so lookups
 * visit only nearby cells rather than scanning every wall in the model.
 */
export function nearestWallFace(
  model: ModelState,
  levelId: string,
  point: Vec2,
  opts: WallFaceSearchOptions = {},
): NearestWallFace | null {
  return wallFaceSearch(model, levelId, point, opts).face;
}

interface WallFaceSearchOptions {
  /** Insertion height above the level. Without a part, use the plan cut. */
  readonly heightMm?: number;
  readonly maxDistanceMm?: number;
  readonly excludeIds?: ReadonlySet<string>;
  /** Whether snapping may select a free wall end (`"start" | "end"`) or a negative joined-corner station. Defaults to true. */
  readonly wallEndAllowed?: boolean;
  /** Optional committed base record whose spatial index can be queried when `model.elements` is a mutable draft overlay. */
  readonly baseElements?: SpatialElements;
  /** Wall ids added or moved in the draft overlay beyond `baseElements`. */
  readonly overlayWallIds?: ReadonlySet<string>;
  /** Include draft additions, removals and changes to opening hosts. A move only changes stations. */
  readonly overlayChangedIds?: readonly ElementId[];
}

/** A blocked face is different from open space: a move into a doorway must
 * not silently detach a hosted part. Another nearby solid face can still win. */
export function wallFaceSearch(
  model: ModelState, levelId: string, point: Vec2, opts: WallFaceSearchOptions = {},
): { face: NearestWallFace | null; blocked: boolean } {
  const maxDist = opts.maxDistanceMm ?? 450;
  const levelEl = model.elements[levelId];
  const levelName = levelEl?.kind === "level" ? levelEl.name : undefined;
  const grid = wallGridFor(opts.baseElements ?? model.elements);
  const x0 = Math.floor((point.x - maxDist) / WALL_CELL_MM);
  const x1 = Math.floor((point.x + maxDist) / WALL_CELL_MM);
  const y0 = Math.floor((point.y - maxDist) / WALL_CELL_MM);
  const y1 = Math.floor((point.y + maxDist) / WALL_CELL_MM);
  const levelsToQuery: string[] = levelName ? [levelName, ""] : [""];
  // If `levelId` did not resolve to a named level, include all levels present in the grid cells.
  const candidateIds = new Set<string>();
  if (levelName) {
    for (const lvl of levelsToQuery) {
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const bucket = grid.cells.get(`${lvl}|${x}|${y}`);
          if (bucket) for (const id of bucket) candidateIds.add(id);
        }
      }
    }
  } else {
    for (const [key, bucket] of grid.cells) {
      const p1 = key.lastIndexOf("|");
      const p0 = key.lastIndexOf("|", p1 - 1);
      const cx = Number(key.slice(p0 + 1, p1));
      const cy = Number(key.slice(p1 + 1));
      if (cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1) {
        for (const id of bucket) candidateIds.add(id);
      }
    }
  }
  if (opts.overlayWallIds) {
    for (const id of opts.overlayWallIds) candidateIds.add(id);
  }
  if (opts.baseElements) {
    const changed = opts.overlayWallIds
      ? [...opts.overlayWallIds, ...(opts.overlayChangedIds ?? [])]
      : (opts.overlayChangedIds ?? []);
    carryLineJoins(opts.baseElements, model.elements, changed);
  }
  const wallEndAllowed = opts.wallEndAllowed ?? true;
  let best: NearestWallFace | null = null;
  let blocked = false;
  for (const wallId of candidateIds) {
    if (opts.excludeIds?.has(wallId)) continue;
    const wall = model.elements[wallId];
    if (wall?.kind !== "wall") continue;
    if (levelName && wall.partition?.level && wall.partition.level !== levelName) continue;
    const hit = nearestFaceOnWall(wall, point, model.elements, wallEndAllowed);
    if (hit.distanceMm > maxDist) continue;
    if (!best || hit.distanceMm < best.distanceMm) {
      if (!isWallEndSide(hit.side)) {
        if (opts.baseElements) carryHostedIndex(opts.baseElements, model.elements, opts.overlayChangedIds ?? []);
        const gaps = planGapsOf(model.elements, wall.id, opts.heightMm);
        if (gaps.some(gap => hit.stationMm >= gap.a && hit.stationMm <= gap.b)) {
          blocked = true;
          continue;
        }
      }
      const faceWord = hit.side === 1 ? "left" : hit.side === -1 ? "right" : hit.side;
      best = {
        wallId: wall.id,
        stationMm: hit.stationMm,
        side: hit.side,
        position: hit.frame.position,
        rotationDeg: hit.frame.rotationDeg,
        distanceMm: hit.distanceMm,
        label: `wall ${wall.id} ${faceWord} face`,
      };
    }
  }
  return { face: best, blocked: !best && blocked };
}

/**
 * Resolve wall-face snapping/re-hosting for a part moved to `candidatePos`.
 * Shared by `move_elements` (before connected-run propagation) and the edit hook.
 */
export function resolveMovedWallFacePart(
  model: ModelState,
  prev: PartInstance,
  candidatePos: Vec2,
  opts: WallFaceSearchOptions & { readonly wallFaceAllowed: boolean },
): { readonly position: Vec2; readonly rotationDeg: number; readonly host: PartHost | undefined; readonly changed: boolean; readonly refusal?: string } {
  const search = { ...opts, heightMm: opts.heightMm ?? prev.offsetMm };
  const hasLinks = Boolean(prev.links && Object.keys(prev.links).length > 0);
  const maxDistanceMm = opts.maxDistanceMm ?? 450;
  if (prev.host?.kind === "linked_wall_face") {
    const host = prev.host;
    const { stationMm } = wallStationOf({ ...host, thickness: 0 }, candidatePos);
    const next = { ...host, stationMm };
    const frame = linkedWallFrame(next);
    const distance = Math.hypot(candidatePos.x - frame.position.x, candidatePos.y - frame.position.y);
    const native = nearestWallFace(model, prev.levelId, candidatePos, search);
    if (distance <= maxDistanceMm && (!native || distance <= native.distanceMm) && (!hasLinks || frame.rotationDeg === prev.rotationDeg)) {
      return { position: frame.position, rotationDeg: frame.rotationDeg, host: next, changed: true };
    }
    if (native && (!hasLinks || native.rotationDeg === prev.rotationDeg)) {
      return { position: native.position, rotationDeg: native.rotationDeg,
        host: { kind: "wall_face", elementId: native.wallId, side: native.side, stationMm: native.stationMm }, changed: true };
    }
    return { position: candidatePos, rotationDeg: prev.rotationDeg, host: undefined, changed: true };
  }
  if (prev.host?.kind === "wall_face") {
    const { face: snap, blocked } = wallFaceSearch(model, prev.levelId, candidatePos, search);
    if (blocked) {
      return { position: prev.position, rotationDeg: prev.rotationDeg, host: prev.host, changed: false,
        refusal: `${prev.mark || prev.id} would land in a wall opening. Move it onto a solid face or change its height` };
    }
    if (snap) {
      const faceOffsetMm = prev.host.faceOffsetMm ?? 0;
      const wall = model.elements[snap.wallId];
      const frame = wall?.kind === "wall" ? wallFaceFrame(wall, snap.stationMm, snap.side, faceOffsetMm, model.elements) : { position: snap.position, rotationDeg: snap.rotationDeg };
      // Connected runs cannot rotate with a part: if snapping would turn it onto a differently oriented wall, detach the host and keep its translated orientation.
      if (hasLinks && frame.rotationDeg !== prev.rotationDeg) {
        return { position: candidatePos, rotationDeg: prev.rotationDeg, host: undefined, changed: true };
      }
      return {
        position: frame.position,
        rotationDeg: frame.rotationDeg,
        host: {
          kind: "wall_face",
          elementId: snap.wallId,
          stationMm: snap.stationMm,
          side: snap.side,
          ...(faceOffsetMm !== 0 ? { faceOffsetMm } : {}),
        },
        changed: true,
      };
    }
    return { position: candidatePos, rotationDeg: prev.rotationDeg, host: undefined, changed: true };
  }
  if (opts.wallFaceAllowed && prev.host === undefined) {
    const typeEl = model.elements[prev.typeId];
    if (typeEl?.kind !== "part_type" || !canAcquireWallHost(typeEl.id, typeEl.definition)) {
      return { position: candidatePos, rotationDeg: prev.rotationDeg, host: prev.host, changed: false };
    }
    const snap = nearestWallFace(model, prev.levelId, candidatePos, search);
    if (!snap) return { position: candidatePos, rotationDeg: prev.rotationDeg, host: prev.host, changed: false };
    const wall = model.elements[snap.wallId];
    const frame = wall?.kind === "wall" ? wallFaceFrame(wall, snap.stationMm, snap.side, 0, model.elements) : { position: snap.position, rotationDeg: snap.rotationDeg };
    if (hasLinks && frame.rotationDeg !== prev.rotationDeg) {
      return { position: candidatePos, rotationDeg: prev.rotationDeg, host: prev.host, changed: false };
    }
    return {
      position: frame.position,
      rotationDeg: frame.rotationDeg,
      host: { kind: "wall_face", elementId: snap.wallId, stationMm: snap.stationMm, side: snap.side },
      changed: true,
    };
  }
  return { position: candidatePos, rotationDeg: prev.rotationDeg, host: prev.host, changed: false };
}

/** Whether someone placing or dragging a part of this type should have it snap to a wall. A category's usual mounting doesn't settle it; the part's shape does. */
export function snapsToWall(typeId: string, definition: PartTypeDefinition): boolean {
  if (definition.hosting !== undefined) return isWallFaceMountable(definition);
  const hosting = partHosting(typeId, definition);
  return hosting && hosting.from !== "category" ? hosting.mode === "wall_face" : isWallFaceMountable(definition);
}

/** A move can acquire a host only if the saved copy already permits it. The library may rule out
 * a misleading one-sided symbol, but never turn a typed move into a new snap. */
function canAcquireWallHost(typeId: string, definition: PartTypeDefinition): boolean {
  if (!isWallFaceMountable(definition)) return false;
  if (definition.hosting !== undefined) return true;
  const hosting = partHosting(typeId, definition);
  return hosting?.from !== "library" || hosting.mode === "wall_face";
}

/**
 * Discipline-neutral check for whether a part type mounts flush onto a wall
 * finish face (local +Y pointing into the room), by its saved copy alone. Placing and
 * dragging ask `snapsToWall`, which also reads what the library says today:
 * 1. Explicit `definition.hosting` (`"wall_face"` vs any other mode).
 * 2. Explicit `typeValues.mounting` hint (`wall`/`counter` vs `ceiling`/`floor`).
 * 3. Geometric self-description: plan symbol anchored on `y = 0` extending strictly
 *    into `+Y`, or 3D box geometry whose back face sits flush/recessed at `y = 0`.
 */
export function isWallFaceMountable(definition: PartTypeDefinition | null | undefined): boolean {
  if (!definition) return false;
  if (definition.hosting !== undefined) return definition.hosting === "wall_face";
  const mounting = definition.typeValues?.mounting;
  if (typeof mounting === "string") {
    const m = mounting.toLowerCase();
    if (m.includes("floor") || m.includes("ceiling")) return false;
    if (m.includes("wall") || m.includes("counter")) return true;
  }
  const family = definition.familyName.toLowerCase();
  if (family.includes("ceiling") || family.includes("floor") || family.includes("pendant")) return false;
  // Geometric check on plan symbol: wall-anchored symbols start at y = 0 and extend outward into +Y.
  const syms = resolveSymbol(definition);
  if (syms.length > 0) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of syms) {
      if (s.kind === "line") {
        minY = Math.min(minY, s.from.y, s.to.y);
        maxY = Math.max(maxY, s.from.y, s.to.y);
      } else if (s.kind === "rect") {
        minY = Math.min(minY, s.center.y - s.size.y / 2);
        maxY = Math.max(maxY, s.center.y + s.size.y / 2);
      } else if (s.kind === "circle" || s.kind === "arc") {
        minY = Math.min(minY, s.center.y - s.radius);
        maxY = Math.max(maxY, s.center.y + s.radius);
      } else if (s.kind === "polyline") {
        for (const pt of s.points) {
          minY = Math.min(minY, pt.y);
          maxY = Math.max(maxY, pt.y);
        }
      }
    }
    if (Number.isFinite(minY) && Number.isFinite(maxY)) {
      // Strictly one-sided into +Y anchored near the wall face (y = 0).
      if (minY >= -0.25 && maxY > 0.5 && minY <= maxY * 0.25) return true;
      // Symmetric around y = 0 (free-standing / ceiling-centered) -> not wall-face mounted.
      if (minY < -0.5 && maxY > 0.5) return false;
    }
  }
  // Fallback geometric check on 3D body bounds: flush on y = 0 (+Y) or shallow recessed back-box (maxY <= 20 mm).
  const bounds = localBounds(resolveGeometry(definition));
  if (bounds) {
    const minY = bounds.min[1];
    const maxY = bounds.max[1];
    if (minY >= -5 && minY <= 5 && maxY > 25) return true;
    if (minY < 0 && maxY >= -5 && maxY <= 20) return true;
  }
  return false;
}

/** Curbs and rails taller than this are not curbs (a typo for millimetres or a raised platform). */
export const MAX_CURB_MM = 3048;
/** Base this close to the host top plus curb is seated. */
export const SEATED_TOLERANCE_MM = 13;

/**
 * `missing`: the host is gone (deleted, or not that kind of element).
 * `unsupported`: the existing host material cannot support placement.
 * `over_opening`: the host slab or roof is there, but the part is over an opening in
 * it with none of the slab under its footprint.
 */
export type HostStatus = "seated" | "floating" | "buried" | "missing" | "unsupported" | "over_opening" | "none";

export interface HostState {
  readonly status: HostStatus;
  /** Plain words: "Stands on Roof deck (linked) on a 14" curb". */
  readonly label: string;
  /** Top of the host surface (model elevation, mm); null with no host, a missing one, or one it is wholly over an opening in. */
  readonly topMm: number | null;
  readonly curbMm: number;
  /** Part base minus (host top + curb); positive floats, negative buries. Null without a usable host. */
  readonly gapMm: number | null;
  /** How the part's plan bounds overlap openings in its host slab or roof (`footprintOverOpening`). */
  readonly opening?: FootprintOverOpening;
}

/** Model elevation of a placed part's base (its insertion point). */
export function partBaseMm(model: Pick<ModelState, "elements">, part: Pick<PartInstance, "levelId" | "offsetMm">): number {
  const level = model.elements[part.levelId];
  return (level?.kind === "level" ? level.elevationMm : 0) + part.offsetMm;
}

/** The protocol feature for a part standing on a line-placed element (`PartHost` kind `element`). */
export const PARTS_LINE_HOST_FEATURE = "parts:line_host";
export const PARTS_BEAM_FOLLOW_XY_FEATURE = "parts:beam_follow_xy";

export function isStraightBeamHost(el: BimElement | undefined): boolean {
  return el?.kind === "beam" && (!el.placement || el.placement.kind === "line") && (el.start.x !== el.end.x || el.start.y !== el.end.y);
}

/** Use the same reverse index as part mounts. Never infer a mount from proximity. */
export function partsFollowingBeams(elements: SpatialElements, ids: readonly ElementId[]): PartInstance[] {
  const followers: PartInstance[] = [];
  for (const id of ids) {
    if (!isStraightBeamHost(elements[id])) continue;
    for (const guestId of partHostIndexFor(elements).get(id) ?? []) {
      const guest = elements[guestId];
      if (guest?.kind === "part" && guest.host?.kind === "element" && guest.host.followXY === true) followers.push(guest);
    }
  }
  // The host gate permits one level of part-on-part mounts. Include that
  // level now so a run between a follower and its child moves as a whole.
  if (!followers.length) return followers;
  const mounted = partsHostedOnParts(elements, elements, new Set(followers.map((part) => part.id)));
  return [...followers, ...mounted];
}

/** Kinds a part may stand on as a line host: what has a line or path, its stored placement or its flat start and end. */
const LINE_HOST_KINDS: ReadonlySet<string> = new Set(["beam", "wall", "grid", "component"]);

function levelElevation(model: ModelState, levelId: string | undefined, levelName: string | undefined): number {
  const byId = levelId !== undefined ? model.elements[levelId] : undefined;
  if (byId?.kind === "level") return byId.elevationMm;
  return viewFloorMm(model, levelName) ?? 0;
}

/**
 * The top of a line host at a station, model elevation in mm, or null when
 * the element is gone or has no line. A stored line placement gives the top
 * between its end offsets (its vertical justification says which face the
 * line is; the placement's own line is taken as the top); a path its profile;
 * a wall without one its height; a beam or grid without one its level's floor.
 */
export function lineHostTopMm(model: ModelState, elementId: string, stationMm: number): number | null {
  const el: BimElement | undefined = model.elements[elementId];
  if (!el || !LINE_HOST_KINDS.has(el.kind)) return null;
  const placement = "placement" in el ? el.placement : undefined;
  const levelName = el.partition?.level;
  if (placement?.kind === "line") {
    const len = Math.hypot(placement.end.x - placement.start.x, placement.end.y - placement.start.y);
    const t = len === 0 ? 0 : Math.min(1, Math.max(0, stationMm / len));
    return levelElevation(model, placement.levelId, levelName) + placement.startOffsetMm + (placement.endOffsetMm - placement.startOffsetMm) * t;
  }
  if (placement?.kind === "path") {
    const s = Math.min(Math.max(0, stationMm), pathLength(placement)) + (placement.startStationMm ?? 0);
    return levelElevation(model, placement.levelId, levelName) + profileElevationAt(placement, s);
  }
  if (el.kind === "wall") return levelElevation(model, undefined, levelName) + el.height;
  if (el.kind === "beam" || el.kind === "grid") return levelElevation(model, undefined, levelName);
  return null;
}

/** A placed part that can carry another: a part, and placed. */
export function partHostOf(model: ModelState, elementId: string): PartInstance | null {
  const el = model.elements[elementId];
  return el?.kind === "part" && el.planned === undefined ? el : null;
}

/**
 * Where a part mounted on `host` stands: its plan point and rotation from the
 * host's position and rotation, and its height above `levelId`'s floor from
 * the host's base. Plan rounding as every placed position.
 */
export function partOnPartFrame(model: Pick<ModelState, "elements">, host: MountCarrier, ref: Pick<PartOnPartHost, "at" | "heightMm" | "turnDeg">, levelId: string): { readonly position: Vec2; readonly rotationDeg: number; readonly offsetMm: number } {
  const rad = (host.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const position = roundVec({ x: host.position.x + ref.at.x * cos - ref.at.y * sin, y: host.position.y + ref.at.x * sin + ref.at.y * cos });
  const level = model.elements[levelId];
  const floor = level?.kind === "level" ? level.elevationMm : 0;
  return { position, rotationDeg: normalizeAngleDeg(host.rotationDeg + (ref.turnDeg ?? 0)), offsetMm: round(partBaseMm(model, host) + ref.heightMm - floor) };
}

/** The `part` host a part at `position`, `rotationDeg` and `offsetMm` on `levelId` has on `host`: the inverse of `partOnPartFrame`. */
export function partOnPartRef(model: ModelState, host: MountCarrier, placed: { readonly position: Vec2; readonly rotationDeg: number; readonly offsetMm: number; readonly levelId: string }): PartOnPartHost {
  const rad = (-host.rotationDeg * Math.PI) / 180;
  const dx = placed.position.x - host.position.x;
  const dy = placed.position.y - host.position.y;
  const level = model.elements[placed.levelId];
  const floor = level?.kind === "level" ? level.elevationMm : 0;
  const turn = round(normalizeAngleDeg(placed.rotationDeg - host.rotationDeg), 6);
  const at = roundVec({ x: dx * Math.cos(rad) - dy * Math.sin(rad), y: dx * Math.sin(rad) + dy * Math.cos(rad) });
  return {
    kind: "part",
    elementId: host.id,
    // A quarter turn can round to -0. Keep the same coordinates before and after JSON sync.
    at: { x: at.x === 0 ? 0 : at.x, y: at.y === 0 ? 0 : at.y },
    heightMm: round(floor + placed.offsetMm - partBaseMm(model, host)),
    ...(turn !== 0 ? { turnDeg: turn > 180 ? turn - 360 : turn } : {}),
  };
}

/**
 * The face row of an element whose top a placed part can stand on: a slab, or
 * an add-on's roof or deck (`kernel.surface_face`). Null for a ceiling, a
 * support that only a named binding reads, and everything with no face. Every
 * edit and picker that asks "can a part stand on this" asks here.
 */
export function standsOnRow(el: BimElement | undefined): SurfaceFaceRow | null {
  const row = el ? surfaceFaceRow(el.kind) : null;
  return row && row.role !== "ceiling" ? row : null;
}

/** "slab", or an add-on's own word ("roof"): what to call an element a part stands on. */
export function standsOnWord(el: BimElement | undefined): string {
  return el?.kind === "slab" ? "slab" : (standsOnRow(el)?.label.toLowerCase() ?? "slab or roof");
}

/** What a part's `slab` host is called ("slab", "roof"), for a sentence about it. */
export function hostWord(model: ModelState, host: PartHost): string {
  return host.kind === "slab" ? standsOnWord(model.elements[host.elementId]) : "host";
}

/** Top of the named host. A sloping slab, and any roof, needs the insertion point to resolve its height. */
export function hostTopMm(model: ModelState, host: PartHost, point?: Vec2): number | null {
  if (host.kind === "linked_wall_face") return null;
  if (host.kind === "linked") return host.topMm;
  if (isPartMount(host)) {
    const carrier = mountCarrier(model.elements[host.elementId], host.kind);
    return carrier ? partBaseMm(model, carrier) + host.heightMm : null;
  }
  if (host.kind === "element") return lineHostTopMm(model, host.elementId, host.stationMm);
  if (host.kind === "wall_face") {
    const wall = model.elements[host.elementId];
    if (wall?.kind !== "wall") return null;
    const levelId = wall.placement?.kind === "line" ? wall.placement.levelId : undefined;
    return levelElevation(model, levelId, wall.partition?.level);
  }
  const slab = model.elements[host.elementId];
  if (!slab || !supportsPlacement(model, slab)) return null;
  if (slab.kind !== "slab") {
    if (!point || planHostHoles(model.elements, slab).some((hole) => pointInOutline(point, hole))) return null;
    return facedTopMm(model, slab, point);
  }
  if (point && inSlabOpening(slab, point)) return null;
  return slabPlaneMm(model, slab, point);
}

/** A slab's top plane at a plan point (model elevation, mm), over an opening in it too. */
export function slabTopElevationMm(model: ModelState, slab: Slab, point: Vec2): number {
  return slabPlaneMm(model, slab, point) ?? levelElevation(model, undefined, slab.partition?.level);
}

/** The elevation of a level an element names by id, or by its partition's level name (model elevation, mm). */
export function storeyElevationMm(model: ModelState, levelId: string | undefined, levelName: string | undefined): number {
  return levelElevation(model, levelId, levelName);
}

/** A slab's top plane at a plan point (model elevation, mm), openings or not; null for a sloping slab without a point. */
function slabPlaneMm(model: ModelState, slab: Slab, point?: Vec2): number | null {
  const plane = slabTop(slab);
  if (plane.tilt && !point) return null;
  const levelId = slab.placement?.kind === "area" ? slab.placement.levelId : undefined;
  return levelElevation(model, levelId, slab.partition?.level) + tiltedZ(plane.topMm, plane.tilt, point ?? plane.at);
}

/** The top an add-on's roof or deck offers at a plan point (its pitch, gable, hip or slope zone read there), openings or not. */
function facedTopMm(model: ModelState, el: BimElement, point: Vec2): number | null {
  return standsOnRow(el)?.faceAt(el, model.elements, point)?.top ?? null;
}

/** What a placed part's host gives it to stand on. */
export interface HostSupport {
  /** The host's top under the part (model elevation, mm); null when the host is gone or the part is wholly over an opening in it. */
  readonly topMm: number | null;
  /** How the part's plan bounds overlap openings in its host slab or roof. */
  readonly opening: FootprintOverOpening | null;
  readonly unsupported?: true;
}

/**
 * The top a placed part stands on at `host` (its own by default). As
 * `hostTopMm` at the insertion point, but over an opening in a host slab or
 * roof it reads the part's footprint: a curb or base whose edge bears on the slab
 * round the opening (an exhaust fan over a shaft, a roof hatch) stands on
 * the slab's plane; one with none of the slab under it has no top. Every
 * reader of a part's host (its state, its floor, `set_part_host`, the
 * surfaces at it) takes the top from here, so they agree.
 */
export function hostSupport(model: ModelState, part: PartInstance, host: PartHost | undefined = part.host): HostSupport {
  if (!host) return { topMm: null, opening: null };
  if (host.kind !== "slab") return { topMm: hostTopMm(model, host, part.position), opening: null };
  const slab = model.elements[host.elementId];
  const row = standsOnRow(slab);
  if (!slab || !row) return { topMm: null, opening: null };
  if (!supportsPlacement(model, slab)) return { topMm: null, opening: null, unsupported: true };
  const footprint = () => {
    const type = model.elements[part.typeId];
    return type?.kind === "part_type" ? partFootprint(type, part) : [];
  };
  if (slab.kind !== "slab") {
    // A roof's openings: the ones drawn in it and the ones cut by what it hosts (building.roofOpening, a hatch, a skylight).
    const holes = planHostHoles(model.elements, slab);
    const opening = holes.length ? footprintOverHoles(row.footprint(slab, model.elements) ?? [], holes, part.position, footprint()) : null;
    return { topMm: opening === "clear" ? null : facedTopMm(model, slab, part.position), opening };
  }
  let opening: FootprintOverOpening | null = null;
  if (slab.placement?.kind === "area" && slab.placement.holes?.length) {
    opening = footprintOverOpening(slab, part.position, footprint());
  }
  return { topMm: opening === "clear" ? null : slabPlaneMm(model, slab, part.position), opening };
}

export function hostName(model: ModelState, host: PartHost): string {
  const units = unitSystemOf(model);
  const along = (mm: number) => `${units === "metric" ? lengthText(mm, units) : `${Math.round((mm / 304.8) * 100) / 100} ft`} along`;
  if (host.kind === "linked_wall_face") return `linked wall ${host.globalId}`;
  if (host.kind === "linked") return `${host.name} (linked)`;
  if (host.kind === "point_component") {
    const carrier = model.elements[host.elementId];
    return carrier?.kind === "component" ? "component " + (carrier.typeName || carrier.id) : "component " + host.elementId + " (deleted)";
  }
  if (host.kind === "part") {
    const carrier = model.elements[host.elementId];
    return carrier?.kind === "part" ? `part ${carrier.mark || carrier.id}` : `part ${host.elementId} (deleted)`;
  }
  if (host.kind === "wall_face") {
    const wall = model.elements[host.elementId];
    if (wall?.kind !== "wall") return `wall ${host.elementId} (deleted)`;
    if (isWallEndSide(host.side)) {
      const face = host.side === "start" ? "start face" : "end face";
      return host.stationMm !== 0 ? `wall ${wall.id} ${face}, ${along(host.stationMm)}` : `wall ${wall.id} ${face}`;
    }
    const face = host.side === 1 ? "left face" : "right face";
    return `wall ${wall.id} ${face}, ${along(host.stationMm)}`;
  }
  if (host.kind === "element") {
    const el = model.elements[host.elementId];
    return el ? `${el.kind.replace(/_/g, " ")} ${el.id}, ${along(host.stationMm)} it` : `${host.elementId} (deleted)`;
  }
  const slab = model.elements[host.elementId];
  if (!slab) return `slab or roof ${host.elementId} (deleted)`;
  return `${standsOnWord(slab)} ${slab.id}${slab.partition?.level ? ` on ${slab.partition.level}` : ""}`;
}

/** A mount can be assigned without seating. Geometry, clashes and services must agree on both axes. */
export function partMountState(model: Pick<ModelState, "elements">, part: PartInstance): {
  readonly status: "seated" | "floating" | "buried";
  readonly topMm: number;
  readonly gapMm: number;
  readonly direction: "off" | "above" | "below" | null;
} | null {
  const ref = part.host;
  if (part.planned !== undefined || !isPartMount(ref)) return null;
  const carrier = mountCarrier(model.elements[ref.elementId], ref.kind);
  if (!carrier) return null;
  const expected = partOnPartFrame(model, carrier, ref, part.levelId);
  const off = round(Math.hypot(part.position.x - expected.position.x, part.position.y - expected.position.y));
  const topMm = partBaseMm(model, carrier) + ref.heightMm;
  if (off > SEATED_TOLERANCE_MM) return { status: "floating", topMm, gapMm: off, direction: "off" };
  const gapMm = partBaseMm(model, part) - (topMm + (part.curbMm ?? 0));
  if (Math.abs(gapMm) <= SEATED_TOLERANCE_MM) return { status: "seated", topMm, gapMm, direction: null };
  return gapMm > 0 ? { status: "floating", topMm, gapMm, direction: "above" } : { status: "buried", topMm, gapMm, direction: "below" };
}

/** What a placed part stands on, and whether it actually sits there. */
export function hostState(model: ModelState, part: PartInstance): HostState {
  const len = (mm: number): string => lengthText(mm, unitSystemOf(model));
  const curbMm = part.curbMm ?? 0;
  if (part.planned !== undefined) return { status: "none", label: "Not placed yet", topMm: null, curbMm, gapMm: null };
  if (!part.host) return { status: "none", label: "No host", topMm: null, curbMm, gapMm: null };
  const name = hostName(model, part.host);
  if (part.host.kind === "wall_face" || part.host.kind === "linked_wall_face") {
    const wall = part.host.kind === "wall_face" ? model.elements[part.host.elementId] : { ...part.host, kind: "wall" as const, thickness: 0 };
    if (wall?.kind !== "wall") return { status: "missing", label: `Its host ${name} is gone`, topMm: null, curbMm, gapMm: null };
    const top = hostTopMm(model, part.host, part.position);
    const expected = wallFaceFrame(
      wall,
      part.host.stationMm,
      part.host.side,
      part.host.faceOffsetMm ?? 0,
      part.host.kind === "wall_face" ? model.elements : undefined,
    );
    const gap = round(Math.hypot(part.position.x - expected.position.x, part.position.y - expected.position.y));
    if (gap > SEATED_TOLERANCE_MM) return { status: "floating", label: `${len(gap)} off ${name}`, topMm: top, curbMm, gapMm: gap };
    return { status: "seated", label: `Mounted on ${name}`, topMm: top, curbMm, gapMm: gap };
  }
  if (isPartMount(part.host)) {
    const mount = partMountState(model, part);
    if (!mount) return { status: "missing", label: `Its host ${name} is gone`, topMm: null, curbMm, gapMm: null };
    const { status, topMm, gapMm, direction } = mount;
    const label = direction === null ? `Mounted on ${name}` : `${len(Math.abs(gapMm))} ${direction} ${name}`;
    return { status, label, topMm, curbMm, gapMm };
  }
  const { topMm: top, opening, unsupported } = hostSupport(model, part);
  if (unsupported) return { status: "unsupported", label: `The material of ${name} cannot support placement`, topMm: null, curbMm, gapMm: null };
  if (opening === "clear") return { status: "over_opening", label: `Over an opening in ${name}, with none of the ${hostWord(model, part.host)} under it`, topMm: null, curbMm, gapMm: null, opening };
  if (top === null) return { status: "missing", label: `Its host ${name} is gone`, topMm: null, curbMm, gapMm: null };
  const gap = partBaseMm(model, part) - (top + curbMm);
  const on = `${name}${curbMm > 0 ? ` on a ${len(curbMm)} curb` : ""}`;
  const over = opening === "spans" ? ", over an opening in it" : opening === "partly" ? ", partly over an opening in it" : "";
  const withOpening = opening ? { opening } : {};
  if (gap > SEATED_TOLERANCE_MM) return { status: "floating", label: `${len(gap)} above ${on}${over}`, topMm: top, curbMm, gapMm: gap, ...withOpening };
  if (gap < -SEATED_TOLERANCE_MM) return { status: "buried", label: `${len(-gap)} below the top of ${on}${over}`, topMm: top, curbMm, gapMm: gap, ...withOpening };
  return { status: "seated", label: `Stands on ${on}${over}`, topMm: top, curbMm, gapMm: gap, ...withOpening };
}

/**
 * The elevation a placed part's floor-measured clearances start from: its
 * host's top when it has one, else its level's floor.
 */
export function partFloorMm(model: ModelState, part: PartInstance): number {
  const top = hostSupport(model, part).topMm;
  if (top !== null) return top;
  const level = model.elements[part.levelId];
  return level?.kind === "level" ? level.elevationMm : 0;
}

/**
 * Automatically shift a wider-than-equipment clearance zone (e.g. 30" working space
 * on a 500 mm wide unit) away from an adjacent perpendicular wall, clamped to
 * the box's own depth/width so the footprint still covers the equipment's full
 * width (per working-space width rules). Skipped whenever the engineer set a manual `offset`.
 * Under a mount a zone's height can lie along the span, all of its spare on one
 * side of the housing, so each way is limited by the spare on its own side.
 */
function autoShiftClearanceForWalls(
  model: ModelState,
  part: PartInstance,
  box: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
  z: ReturnType<typeof resolveClearances>[number],
): ReturnType<typeof resolveClearances>[number] {
  if (part.clearances?.[z.id]?.offset !== undefined) return z;
  const alongX = z.face === "left" || z.face === "right";
  const alongY = z.face === "front" || z.face === "back";
  if (!alongX && !alongY) return z;
  const spanIdx: 0 | 1 = alongX ? 0 : 1;
  const depthIdx: 0 | 1 = alongX ? 1 : 0;
  const equipSpan = box.max[spanIdx] - box.min[spanIdx];
  const zoneSpan = z.max[spanIdx] - z.min[spanIdx];
  const spare = zoneSpan - equipSpan;
  const onSide = (gap: number) => (part.mount ? Math.min(Math.max(gap, 0), spare) : spare / 2);
  const maxRight = onSide(box.min[spanIdx] - z.min[spanIdx]);
  const maxLeft = onSide(z.max[spanIdx] - box.max[spanIdx]);
  if (Math.max(maxRight, maxLeft) <= 1) return z;

  const hostWallId = part.host?.kind === "wall_face" ? part.host.elementId : null;
  const rad = (-part.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const toLocal = (wx: number, wy: number): readonly [number, number] => {
    const dx = wx - part.position.x;
    const dy = wy - part.position.y;
    return [dx * cos - dy * sin, dx * sin + dy * cos];
  };

  const zLo = z.min[spanIdx];
  const zHi = z.max[spanIdx];
  const zMid = (zLo + zHi) / 2;
  const dLo = z.min[depthIdx] + 25;
  const dHi = z.max[depthIdx] - 25;
  if (dHi <= dLo) return z;

  let pushRight = 0; // positive shift needed to clear a wall intruding from zLo
  let pushLeft = 0; // positive magnitude of negative shift needed to clear a wall intruding from zHi

  const partLevelName = (() => {
    const lvl = model.elements[part.levelId];
    return lvl?.kind === "level" ? lvl.name : part.partition?.level ?? null;
  })();

  for (const el of elementsOfKind(model.elements, "wall")) {
    if (el.id === hostWallId) continue;
    if (partLevelName && el.partition?.level && el.partition.level !== partLevelName) continue;
    const halfT = el.thickness / 2;
    const a = toLocal(el.start.x, el.start.y);
    const b = toLocal(el.end.x, el.end.y);
    const wDMin = Math.min(a[depthIdx], b[depthIdx]) - halfT;
    const wDMax = Math.max(a[depthIdx], b[depthIdx]) + halfT;
    if (wDMax <= dLo || wDMin >= dHi) continue;
    const wSMin = Math.min(a[spanIdx], b[spanIdx]) - halfT;
    const wSMax = Math.max(a[spanIdx], b[spanIdx]) + halfT;
    if (wSMax <= zLo + 1 || wSMin >= zHi - 1) continue;
    const wMid = (wSMin + wSMax) / 2;
    if (wMid < zMid) {
      pushRight = Math.max(pushRight, wSMax - zLo);
    } else {
      pushLeft = Math.max(pushLeft, zHi - wSMin);
    }
  }

  let shift = 0;
  if (pushRight > 0 && pushLeft === 0) shift = Math.min(maxRight, pushRight);
  else if (pushLeft > 0 && pushRight === 0) shift = -Math.min(maxLeft, pushLeft);
  if (Math.abs(shift) <= 0.5) return z;

  const nextMin: [number, number, number] = [z.min[0], z.min[1], z.min[2]];
  const nextMax: [number, number, number] = [z.max[0], z.max[1], z.max[2]];
  nextMin[spanIdx] += shift;
  nextMax[spanIdx] += shift;
  return { ...z, min: nextMin, max: nextMax };
}

/**
 * The space each travel position's sweep takes, worked out from the part's
 * bodies (`part-model/motion.ts`): one box per sweep, kept clear whatever
 * position the part is in, like any travel envelope. Its id is
 * `<position>.swept`. `face` names the side of the part's box the swept space
 * reaches furthest beyond, so a finding reads the way a drawn envelope's
 * does. The box is where the part's mount puts it (a part turned over hangs
 * its travel below its insertion point). A sweep the part can't be posed
 * through gives no box here; the part type's own issues say why. One whose
 * sampling bound can't be shown gives its tested box, marked `uncertified`,
 * with a separate reach when proved.
 */
function sweptEnvelopes(def: PartTypeDefinition, part: PartInstance, drawnBox: LocalBox): ResolvedEnvelope[] {
  const out: ResolvedEnvelope[] = [];
  const box = mountBox(part.mount, drawnBox);
  for (const p of def.positions ?? []) {
    if (p.role !== "travel" || !p.sweep) continue;
    const result = partSweep(def, part.values, p.sweep);
    if ("refusedAt" in result) continue;
    const swept = mountBox(part.mount, result.bounds);
    const reach: Array<[ClearanceFace, number]> = [
      ["front", swept.max[0] - box.max[0]],
      ["back", box.min[0] - swept.min[0]],
      ["left", swept.max[1] - box.max[1]],
      ["right", box.min[1] - swept.min[1]],
      ["top", swept.max[2] - box.max[2]],
      ["bottom", box.min[2] - swept.min[2]],
    ];
    const face = reach.reduce((best, r) => (r[1] > best[1] ? r : best))[0];
    out.push({
      id: `${p.id}.swept`, name: p.name, purpose: p.sweep.purpose ?? "keep_out", face, fromFloor: false, min: swept.min, max: swept.max,
      overridden: false, position: { id: p.id, name: p.name, role: p.role },
      ...(result.uncertified ? { uncertified: result.uncertified } : {}),
      ...(result.reach ? { reach: mountBox(part.mount, result.reach) } : {}),
    });
  }
  return out;
}

/**
 * A placed part's own zones as local boxes where its mount puts them, before
 * any wall shift: its clearances, and the envelopes drawn for its current and
 * travel positions. `drawnBox` is the part's body as its type is drawn, without
 * its supports (`clearanceBounds`). The zones and the clash check's reach index
 * both start here, so the index can't miss a zone that turned with its part. A
 * dedicated zone on top is measured from the part as it stands instead of
 * turning (`staysOverhead`). Swept space is apart (`sweptEnvelopes`).
 */
export function mountedClearances(def: PartTypeDefinition, part: PartInstance, drawnBox: LocalBox): { readonly clearances: ResolvedClearance[]; readonly envelopes: ResolvedEnvelope[] } {
  const dim = (d: Dim) => resolveDim(def, part.values, d);
  const from = (box: LocalBox) => resolveClearances(def.clearances, part.clearances, box, dim);
  const drawn = from(drawnBox);
  const overhead = part.mount && drawn.some(staysOverhead) ? new Map(from(mountBox(part.mount, drawnBox)).filter(staysOverhead).map((z) => [z.id, z])) : null;
  return {
    clearances: drawn.map((z) => overhead?.get(z.id) ?? mountClearance(z, part.mount)),
    envelopes: resolvePositionEnvelopes(def.positions, part.positionId, drawnBox, dim, (name) => paramValue(def, part.values, name)).map((z) => mountClearance(z, part.mount)),
  };
}

/** A placed part's clearance zones in the world (type zones with its overrides, then the envelopes of its current and travel positions, drawn or swept), measured from the part's body without its supports (`clearanceBounds`). Obstacle lint can request only the swept envelopes. */
export function partClearances(model: ModelState, part: PartInstance, scope: "all" | "swept" = "all"): PlacedClearance[] {
  if (part.planned !== undefined) return [];
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") return [];
  const def = type.definition;
  if (!def.clearances?.length && !part.clearances && !def.positions?.length) return [];
  const solids = resolveGeometry(def, part.values);
  const box = clearanceBounds(solids);
  const zones: ResolvedClearance[] = [];
  if (scope === "all") {
    const { clearances, envelopes } = mountedClearances(def, part, box);
    // After the mount: a zone slides along the side it is on now.
    const mounted = mountBox(part.mount, box);
    zones.push(...clearances.map((z) => autoShiftClearanceForWalls(model, part, mounted, z)), ...envelopes);
  }
  // A travel's sweep covers every solid, supports too, so its face is told against the whole part.
  zones.push(...sweptEnvelopes(def, part, localBounds(solids)));
  if (zones.length === 0) return [];
  const base = partBaseMm(model, part);
  const floor = scope === "swept" ? base : partFloorMm(model, part);
  return zones.map((z) => placeClearance(z, part, base, floor));
}

/**
 * Parts standing on a slab or roof being deleted. They keep their host link (it now
 * names one that is gone, which Properties and the coordination lint say);
 * undoing the delete puts the deck back under them. Scans parts only when
 * something a part can stand on is among the deleted.
 */
export function partsHostedOn(model: ModelState, removed: ReadonlySet<string>): ElementId[] {
  let hostGone = false;
  for (const id of removed) {
    const el = model.elements[id];
    if (el && (standsOnRow(el) || el.kind === "part" || el.kind === "component" || LINE_HOST_KINDS.has(el.kind))) hostGone = true;
  }
  if (!hostGone) return [];
  return elementsOfKind(model.elements, "part")
    .filter((el) => (el.host?.kind === "slab" || el.host?.kind === "element" || el.host?.kind === "wall_face" || isPartMount(el.host)) && removed.has(el.host.elementId) && !removed.has(el.id))
    .map((el) => el.id);
}

/**
 * The top a slab or roof offers at a point or under a part, for both picking
 * and changing a host. Null where the insertion point is outside its outline
 * or (for a part) wholly over an opening: a face's plane carries on past its
 * edge, but there is nothing there to stand on.
 */
export function surfaceSupportTopMm(model: ModelState, surface: BimElement, target: Vec2 | PartInstance): number | null {
  const point = "position" in target ? target.position : target;
  const outline = standsOnRow(surface)?.footprint(surface, model.elements);
  if (!outline || !pointInOutline(point, outline)) return null;
  const host: PartHost = { kind: "slab", elementId: surface.id };
  return "position" in target ? hostSupport(model, target, host).topMm : hostTopMm(model, host, point);
}

/** Our slabs and roofs under a point or the footprint of a placed part, highest first. */
export function surfacesUnder(model: ModelState, target: Vec2 | PartInstance): Array<{ readonly id: ElementId; readonly name: string; readonly topMm: number }> {
  return recordsOfKinds(model.elements, surfaceFaceKinds())
    .flatMap((s) => {
      const host: PartHost = { kind: "slab", elementId: s.id };
      const topMm = surfaceSupportTopMm(model, s, target);
      return topMm === null ? [] : [{ id: s.id, name: hostName(model, host), topMm }];
    })
    .sort((a, b) => b.topMm - a.topMm);
}
