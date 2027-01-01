// SPDX-License-Identifier: Apache-2.0

import {
  areaConvexPieces, asElementId, ceilingHeightAtPoint, ceilingPlanPieces, clipPolygonToConvex,
  isLiveElement, isPlaced, partToWorld, planRings, pointInPolygon,
  localBounds, mountPoint, resolveConnectors, resolveGeometry, rotatePlanVector, signedPolygonArea,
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
const ceilingServices = new Map([
  [DIFFUSER_TYPE, "supply_air"],
  ["builtin:return-grille-24@1", "return_air"],
  ["builtin:exhaust-grille-12@1", "exhaust_air"],
]);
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

/** A unique rectangular plate touches local Z=0, with the neck behind it.
 * A linked view, an imported fallback box or a model's coarse extents cannot
 * identify the face. Apply the instance mount before its plan rotation. */
function underside(part: PartInstance, def: PartTypeDefinition, z: number): Vec3[] | null {
  try {
    const geometry = resolveGeometry(def, part.values);
    const plate = geometry.filter(p => localBounds([p]).min[2] <= 1e-6);
    const first = plate[0];
    if (plate.length !== 1 || first?.kind !== "box" || def.model) return null;
    const [width, depth, height] = first.size;
    const [cx, cy, cz] = first.center;
    if (!first.size.every(n => Number.isFinite(n) && n > 0) || (ceilingServices.has(part.typeId) && width !== depth) ||
        cx !== 0 || cy !== 0 || cz !== height / 2) return null;
    const [neck] = resolveConnectors(def, part.values);
    if (!neck || neck.direction[0] !== 0 || neck.direction[1] !== 0 || neck.direction[2] !== 1 ||
        !neck.position.every(Number.isFinite) || neck.position[2] < height ||
        Math.abs(neck.position[0]) > width/2 || Math.abs(neck.position[1]) > depth/2) return null;
    const u = width/2, v = depth/2;
    const vertices = ([[-u,-v],[-u,v],[u,v],[u,-v]] as const).map(([x,y]): Vec3 => {
      const [a,b,c] = mountPoint(part.mount,[x,y,0]);
      const p = partToWorld(part,{x:a,y:b});
      return [p.x,p.y,z+c];
    });
    return vertices.every(p => p.every(Number.isFinite)) ? vertices : null;
  } catch {
    return null;
  }
}

/** The ordered tangent axes are the same on the two opposing patches. */
export function tangentAxes(normal: UnitVector3): readonly [0 | 1, 1 | 2] {
  return Math.abs(normal[0]) > 0.5 ? [1,2] : Math.abs(normal[1]) > 0.5 ? [0,2] : [0,1];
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
function probeInside(shell: RoomShell, center: Point3M, inward: UnitVector3): boolean {
  const probeZ = center[2] + PROBE_M * inward[2];
  const probe = { x:to(center[0],"mm") + 2*inward[0], y:to(center[1],"mm") + 2*inward[1] };
  return probeZ < shell.verticalBounds.heightM && shell.surfaces.some(s => s.category.startsWith("floor_") &&
    s.verticesM.every(v => v[2] < probeZ) && pointInPolygon(probe, s.verticesM.map(planMm)));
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
  const part = elements[elementId];
  if (part?.kind !== "part" || part.typeId !== DIFFUSER_TYPE) {
    return { status: "blocked", issue: { code: "unsupported_terminal", elementIds: [asElementId(elementId)],
      surfaceIds: [], message: "Select a local, placed 24-inch square supply diffuser." } };
  }
  return matchCeilingTerminalFace(elements, elementId, candidates);
}

/** The three generic square ceiling terminals share the same underside and ownership rules. */
export function matchCeilingTerminalFace(
  elements: Readonly<Record<string, BimElement>>,
  elementId: string,
  candidates: readonly RoomShellResult[],
): CeilingDiffuserMatch {
  return matchRoomTerminalFace(elements,elementId,candidates,true);
}

/** Resolve a single duct terminal against the actual occupied side of a
 * ceiling, wall or floor. The ceiling-only API retains its narrower contract. */
export function matchRoomTerminalFace(
  elements: Readonly<Record<string, BimElement>>,
  elementId: string,
  candidates: readonly RoomShellResult[],
  ceilingOnly = false,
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
  if (part?.kind !== "part" || !isPlaced(part) || part.phaseDemolished || part.provenance?.linkedCopy ||
      (ceilingOnly && !ceilingServices.has(part.typeId))) {
    return blocked("unsupported_terminal", "Use a local placed supply diffuser, return grille or exhaust grille.");
  }
  const type = live(part.typeId);
  if (type?.kind !== "part_type" || type.definition.category !== "air_terminal") {
    return blocked("unsupported_terminal", "Restore the terminal type before matching its face.", [part.typeId]);
  }
  const def = type.definition;
  const builtin = ceilingServices.get(part.typeId);
  if ((builtin && def.source.kind !== "builtin") || (!builtin && def.source.kind !== "cut_sheet" &&
      def.source.kind !== "script" && !(def.source.kind === "revit" && def.source.boundingBoxGeometry === false))) {
    return blocked("unsupported_terminal", "Use a verified face plate. A bounding box cannot identify the air opening.", [part.typeId]);
  }
  const neck = def.connectors[0];
  if (def.connectors.length !== 1 || !neck?.id || neck.domain !== "duct" ||
      (builtin ? neck.id !== "neck" || neck.systemKind !== builtin :
        !["supply_air","return_air","exhaust_air"].includes(neck.systemKind))) {
    return blocked("unsupported_terminal", "Check the service of the single terminal neck.", [part.typeId]);
  }
  if (part.mount !== undefined && (ceilingOnly || (part.mount !== "on_side" && part.mount !== "turned_over"))) {
    return blocked("invalid_face_orientation", "Check the terminal mounting orientation.");
  }
  const [nx,ny,nz] = mountPoint(part.mount,[0,0,-1]);
  const turn = rotatePlanVector({x:nx,y:ny},part.rotationDeg);
  const inward: UnitVector3 = nz ? [0,0,nz] : [turn.x,turn.y,0];
  const [u,v] = tangentAxes(inward);
  const project = (p: Point3M): Vec2 => ({x:to(p[u],"mm"),y:to(p[v],"mm")});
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
    // Clip in the tangent plane, including openings between the plate corners.
    const square = verticesM.map(project);
    if (signedPolygonArea(square) < 0) square.reverse();
    const area = signedPolygonArea(square);
    if (!(area > AREA_TOL_MM2)) {
      return blocked("invalid_terminal_geometry", "Check the diffuser face size.", [part.typeId]);
    }
    for (const surface of shell.surfaces) {
      if (nz < 0 && surface.category !== "ceiling" && surface.category !== "roof") continue;
      if (nz > 0 && !surface.category.startsWith("floor_")) continue;
      if (!nz && Math.abs(surface.normal[2]) > 1e-6) continue;
      if (!onPlane(center, surface)) continue;
      const covered = overlapMm2(surface.verticesM.map(project), square);
      if (covered <= AREA_TOL_MM2) continue;
      hits.push({ shell, surface, verticesM, center, partial: Math.abs(covered - area) > AREA_TOL_MM2 });
    }
  }

  const hit = hits[0];
  if (!hit) return { status: "excluded" };
  if (hit.partial || hits.length > 1) {
    return blocked("ambiguous_terminal_face", "Place the whole terminal plate on one room surface.",
      hits.map(h => h.shell.spaceId), hits.map(h => h.surface.id));
  }
  const { shell, surface, verticesM, center } = hit;
  const { spaceId } = shell;
  if (surface.normal.some((n,i) => Math.abs(n + (inward[i] ?? NaN)) > 1e-6) || !verticesM.every(p => onPlane(p, surface)) ||
      surface.adjacency.kind === "air_boundary" || surface.boundaryOverride === "air_boundary") {
    return blocked("invalid_face_orientation", "Aim the face into the room and check the solid mounting surface.", [spaceId], [surface.id]);
  }
  if (!probeInside(shell, center, inward)) {
    return blocked("invalid_room_probe", "Check that the room has a floor beneath the diffuser.", [spaceId], [surface.id]);
  }

  const localFace = verticesM.map(project);
  if (signedPolygonArea(localFace) < 0) localFace.reverse();
  const opening = surface.subSurfaces.find(s =>
    overlapMm2(s.verticesM.map(project), localFace) > AREA_TOL_MM2);
  if (opening) {
    return blocked("obstructed_terminal_face", "Move the terminal clear of the opening.", [spaceId, opening.elementId], [surface.id]);
  }

  const matched: CeilingDiffuserMatch = {status:"matched",face:{
    elementId:id,connectorId:neck.id,spaceId,surfaceId:surface.id,verticesM,normal:inward,
  }};
  if (nz >= 0) return matched;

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
  // even if a ceiling covers part of the opening elsewhere on the same host.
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
  return matched;
}
