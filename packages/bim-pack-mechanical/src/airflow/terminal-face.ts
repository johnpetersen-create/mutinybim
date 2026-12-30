// SPDX-License-Identifier: Apache-2.0

import {
  areaConvexPieces, asElementId, ceilingHeightAtPoint, ceilingPlanPieces, clipPolygonToConvex,
  isLiveElement, isPlaced, partToWorld, planRings, pointInPolygon,
  resolveGeometry, signedPolygonArea,
  type BimElement, type ElementId, type PartInstance, type PartTypeDefinition, type Vec2, type Vec3,
} from "@permitzip/bim-kernel";
import { qty, to } from "@permitzip/bim-units";
import {
  modelMmToRoomLocalM, type Point3M, type RoomShell, type RoomShellResult, type RoomShellSurface, type UnitVector3,
} from "./room-shell";

/** Nominal contact for room ownership only. Discharge area and jet directions need a profile. */
export interface CeilingDiffuserFace {
  readonly elementId: ElementId;
  readonly connectorId: string;
  readonly spaceId: ElementId;
  readonly surfaceId: string;
  /** Room-local meters, wound toward the occupied side, opposite the shell's outward normal. */
  readonly verticesM: readonly Point3M[];
  readonly normal: UnitVector3;
}

export interface TerminalFaceIssue {
  readonly code: "unsupported_terminal" | "invalid_terminal_geometry" | "invalid_face_orientation"
    | "unusable_room_shell" | "invalid_room_probe" | "ambiguous_terminal_face" | "obstructed_terminal_face";
  readonly message: string;
  readonly elementIds: readonly ElementId[];
  readonly surfaceIds: readonly string[];
}

export type CeilingDiffuserMatch =
  | { readonly status: "matched"; readonly face: CeilingDiffuserFace }
  | { readonly status: "excluded" }
  | { readonly status: "blocked"; readonly issue: TerminalFaceIssue };

const DIFFUSER_TYPE = "builtin:supply-diffuser-24@1";
// Match the shell compiler's ceiling tolerance. Probe beyond it, just inside the room.
// The same 1e-12 m of unit conversion noise applies to a drawn panel and the shell plane.
const PLANE_TOL_MM = 1 + 1e-9;
const PLANE_TOL_M = qty("length", PLANE_TOL_MM, "mm");
const PROBE_M = qty("length", 2, "mm");
// Ignore clipping slivers up to 1 mm², consistent with room-shell overlap checks.
const AREA_TOL_MM2 = 1;

function planMm([x, y]: Point3M): Vec2 {
  return { x: to(x, "mm"), y: to(y, "mm") };
}

/** The generic square diffuser's first box is the face plate. Its underside is at local Z=0. */
function underside(part: PartInstance, def: PartTypeDefinition, z: number): Vec3[] | null {
  let plate;
  try {
    [plate] = resolveGeometry(def, part.values);
  } catch {
    return null;
  }
  if (plate?.kind !== "box") return null;
  const [width, depth, height] = plate.size;
  const [cx, cy, cz] = plate.center;
  if (!plate.size.every(n => Number.isFinite(n) && n > 0) || width !== depth || cx !== 0 || cy !== 0 || cz !== height / 2) return null;
  const r = width / 2;
  const corners = [[-r, -r], [-r, r], [r, r], [r, -r]] as const;
  const vertices = corners.map(([x, y]): Vec3 => {
    const p = partToWorld(part, { x, y });
    return [p.x, p.y, z];
  });
  return vertices.every(v => v.every(Number.isFinite)) ? vertices : null;
}

function overlapMm2(ring: readonly Vec2[], face: readonly Vec2[]): number {
  return Math.abs(signedPolygonArea(clipPolygonToConvex(ring, face)));
}

function onPlane([x, y, z]: Point3M, surface: RoomShellSurface): boolean {
  const origin = surface.verticesM[0];
  if (!origin) return false;
  const [nx, ny, nz] = surface.normal;
  return Math.abs(nx * (x - origin[0]) + ny * (y - origin[1]) + nz * (z - origin[2])) <= PLANE_TOL_M;
}

// With a horizontal top and vertical space walls, the inward probe must be above
// a floor of this outline. A bounding box would also accept the notch of an L.
function probeInside(shell: RoomShell, center: Point3M): boolean {
  const probeZ = center[2] - PROBE_M;
  return shell.surfaces.some(s => s.category.startsWith("floor_") &&
    s.verticesM.every(v => v[2] < probeZ) && pointInPolygon(planMm(center), s.verticesM.map(planMm)));
}

/**
 * Match a horizontal, as-drawn builtin:supply-diffuser-24@1 to the shortlisted rooms.
 * The caller supplies the part and all shells from the same model revision.
 * Pass all potential owners together. A partial or competing hit cannot establish ownership.
 * Resolve airflow separately with resolveAirTerminalFlow using the returned element and connector IDs.
 */
export function matchCeilingDiffuserFace(
  elements: Readonly<Record<string, BimElement>>,
  elementId: string,
  candidates: readonly RoomShellResult[],
): CeilingDiffuserMatch {
  const id = asElementId(elementId);
  function blocked(
    code: TerminalFaceIssue["code"], message: string, ids: ElementId[] = [], surfaceIds: string[] = [],
  ): CeilingDiffuserMatch {
    return { status: "blocked", issue: { code, message, elementIds: [...new Set([id, ...ids])], surfaceIds: [...new Set(surfaceIds)] } };
  }

  function live(key: ElementId) {
    const el = Object.hasOwn(elements, key) ? elements[key] : undefined;
    return isLiveElement(el) ? el : undefined;
  }

  const part = live(id);
  if (part?.kind !== "part" || !isPlaced(part) || part.phaseDemolished || part.typeId !== DIFFUSER_TYPE || part.provenance?.linkedCopy) {
    return blocked("unsupported_terminal", "Select a local, placed 24-inch square supply diffuser.");
  }
  const type = live(part.typeId);
  if (type?.kind !== "part_type" || type.definition.category !== "air_terminal" || type.definition.source.kind !== "builtin") {
    return blocked("unsupported_terminal", "Restore the diffuser type before matching its face.", [part.typeId]);
  }
  const def = type.definition;
  const neck = def.connectors[0];
  if (def.connectors.length !== 1 || neck?.id !== "neck" || neck.domain !== "duct" || neck.systemKind !== "supply_air") {
    return blocked("unsupported_terminal", "Use a diffuser with one supply neck.", [part.typeId]);
  }
  // Only the as-drawn underside is supported. Unknown future mounts cannot establish ownership.
  if (part.mount !== undefined) {
    return blocked("invalid_face_orientation", "Mount the diffuser facing down into the room.");
  }
  const level = live(part.levelId);
  if (level?.kind !== "level") {
    return blocked("invalid_terminal_geometry", "Restore the diffuser's placement level.", [part.levelId]);
  }
  const zMm = level.elevationMm + part.offsetMm;
  const corners = underside(part, def, zMm);
  if (!corners) {
    return blocked("invalid_terminal_geometry", "Check the diffuser plate dimensions, placement and level.", [part.typeId, part.levelId]);
  }

  const rooms = new Map<ElementId, RoomShell>();
  for (const { usable, shell, spaceId } of candidates) {
    if (!usable || !shell || shell.spaceId !== spaceId) {
      return blocked("unusable_room_shell", "Resolve the room shell errors before matching its diffusers.", [spaceId]);
    }
    rooms.set(spaceId, shell);
  }

  const hits: {
    shell: RoomShell;
    surface: RoomShellSurface;
    verticesM: Point3M[];
    center: Point3M;
    partial: boolean;
  }[] = [];
  for (const shell of rooms.values()) {
    const verticesM = corners.map(p => modelMmToRoomLocalM(shell.originM, p));
    const center = modelMmToRoomLocalM(shell.originM, [part.position.x, part.position.y, zMm]);
    // Clip the possibly concave host against the convex CCW square, including cuts between corners.
    const square = verticesM.map(planMm).reverse();
    const area = signedPolygonArea(square);
    if (!(area > AREA_TOL_MM2)) {
      return blocked("invalid_terminal_geometry", "Check the diffuser face size.", [part.typeId]);
    }
    for (const surface of shell.surfaces) {
      if (surface.category !== "ceiling" && surface.category !== "roof") continue;
      if (!onPlane(center, surface)) continue;
      const covered = overlapMm2(surface.verticesM.map(planMm), square);
      if (covered <= AREA_TOL_MM2) continue;
      hits.push({ shell, surface, verticesM, center, partial: Math.abs(covered - area) > AREA_TOL_MM2 });
    }
  }

  const hit = hits[0];
  if (!hit) return { status: "excluded" };
  if (hit.partial || hits.length > 1) {
    return blocked("ambiguous_terminal_face", "Place the whole diffuser face inside one room ceiling.",
      hits.map(h => h.shell.spaceId), hits.map(h => h.surface.id));
  }
  const { shell, surface, verticesM, center } = hit;
  const { spaceId } = shell;
  if (surface.normal[2] < 1 - 1e-6 || !verticesM.every(p => onPlane(p, surface)) ||
      surface.adjacency.kind === "air_boundary" || surface.boundaryOverride === "air_boundary") {
    return blocked("invalid_face_orientation", "Check for a solid horizontal ceiling above the room.", [spaceId], [surface.id]);
  }
  if (!probeInside(shell, center)) {
    return blocked("invalid_room_probe", "Check that the room has a floor beneath the diffuser.", [spaceId], [surface.id]);
  }

  const localFace = verticesM.map(planMm).reverse();
  const opening = surface.subSurfaces.find(s =>
    overlapMm2(s.verticesM.map(planMm), localFace) > AREA_TOL_MM2);
  if (opening) {
    return blocked("obstructed_terminal_face", "Move the diffuser clear of the ceiling opening.", [spaceId, opening.elementId], [surface.id]);
  }

  // Drawn ceiling and roof cutouts use absolute model millimeters.
  const face = corners.map(([x, y]) => ({ x, y })).reverse();
  // The analytical top spans the space outline, even across cutouts. Subtract the union of
  // actual ceiling material so adjoining panels can support a single face across their seam.
  const { solidCeilingIds, baseElevationM } = shell.verticalBounds;
  let coveredBySolidCeiling = false;
  if (solidCeilingIds?.length) {
    const heightMm = zMm - to(baseElevationM, "mm");
    const material = solidCeilingIds.flatMap(ceilingId => {
      const c = live(ceilingId);
      if (c?.kind !== "ceiling" || !face.every(p => Math.abs(ceilingHeightAtPoint(c, p) - heightMm) <= PLANE_TOL_MM)) return [];
      return ceilingPlanPieces(c).map(piece => clipPolygonToConvex(piece.ring, face)).filter(ring => ring.length >= 3);
    });
    const uncovered = areaConvexPieces(face, material).reduce((sum, ring) => sum + Math.abs(signedPolygonArea(ring)), 0);
    if (uncovered > AREA_TOL_MM2) {
      return blocked("obstructed_terminal_face", "Place the whole diffuser on solid ceiling material at its mounting height.",
        [spaceId, ...solidCeilingIds], [surface.id]);
    }
    coveredBySolidCeiling = true;
  }

  // Without verified solid ceiling coverage over the whole face, check every reported roof opening
  // (including reason "ceiling", because the kernel counts cloud/soffit ceilings as closing holes).
  // Empty or incompletely described openings only carry area and host IDs in the shell, so read
  // the host's actual holes and refuse an uncertain match if that geometry is missing.
  if (!coveredBySolidCeiling) {
    const checkedHosts = new Set<ElementId>();
    for (const cut of surface.roofedOpenings ?? []) {
      if (checkedHosts.has(cut.hostElementId)) continue;
      checkedHosts.add(cut.hostElementId);
      const host = live(cut.hostElementId);
      const holes = host && planRings(host)?.holes;
      if (!holes?.length || holes.some(ring => overlapMm2(ring, face) > AREA_TOL_MM2)) {
        return blocked("obstructed_terminal_face", "Check the roof opening and move the diffuser clear of it.",
          [spaceId, cut.hostElementId, cut.elementId], [surface.id]);
      }
    }
  }
  return { status: "matched", face: {
    elementId: id, connectorId: neck.id, spaceId, surfaceId: surface.id, verticesM, normal: [0, 0, -1],
  } };
}
