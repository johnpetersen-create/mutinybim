// SPDX-License-Identifier: Apache-2.0
import {
  activeClassRegistry, areaConvexPieces, classSolidsOf, convexIntersectionArea, elementsOfKind,
  hostedIds, isLiveElement, keepsOwnHeight,
  planObstaclesInBand, planOutlineProblem, reachesPlanBox, signedPolygonArea,
  type ElementId, type ModelState, type Vec2,
} from "@permitzip/bim-kernel";
import { convert, qty } from "@permitzip/bim-units";
import { angledFootprint, domainColumns, fittedEdges, shareColumnFace, type RoomColumn } from "./room-columns";
import type { Point2M, Point3M, RoomShell } from "./room-shell";

/** A vertical extrusion minus the union of the listed solid boxes, relative to
 * the mesh origin. Separate bodies of one element can share an element id. */
export interface RoomDomain {
  readonly footprintM: readonly Point2M[];
  readonly obstructions: readonly {
    readonly elementId: ElementId;
    readonly fromM: Point3M;
    readonly toM: Point3M;
  }[];
  readonly cutsM: readonly (readonly number[])[];
}

const toleranceM = 1e-7;
function orthogonal(outline: readonly Vec2[]): boolean {
  return outline.every((p,i) => {
    const q = outline[(i+1) % outline.length];
    return q && (Math.abs(p.x - q.x) < 1e-6 || Math.abs(p.y - q.y) < 1e-6);
  });
}

/** The same height-band read as paths of travel. Keep only upright rectangular
 * bodies. An outer hull cannot safely stand in for the air under a sloping part. */
function obstacles(model: ModelState, shell: RoomShell, outlineMm: Vec2[], origin: number[], span: number[]) {
  const levelId = shell.levelId;
  const level = levelId && model.elements[levelId];
  if (!level || level.kind !== "level") throw Error("Choose a room on a saved level.");
  const [x, y, z] = origin.map(v => convert(v,"m","mm"));
  const [dx, dy, dz] = span.map(v => convert(v,"m","mm"));
  if (x === undefined || y === undefined || z === undefined || dx === undefined || dy === undefined || dz === undefined) {
    throw Error("Check the room origin and height.");
  }
  const box = { minX:x, minY:y, maxX:x+dx, maxY:y+dy };
  const envelope = new Set(shell.surfaces.map(s => s.sourceElementId));
  const ids = new Set<string>();
  for (const e of elementsOfKind(model.elements, "component", "column", "wall")) {
    if (!isLiveElement(e) || e.phaseDemolished || envelope.has(e.id) ||
        (e.kind === "component" && !keepsOwnHeight(e.category)) || reachesPlanBox(model,e,box) === false) continue;
    ids.add(e.id);
  }
  const solids: Array<RoomDomain["obstructions"][number]> = [];
  if (!ids.size) return solids;
  const bottomMm = z - level.elevationMm;
  const read = planObstaclesInBand(model,level.id,{bottomMm,topMm:bottomMm+dz});
  const missing = read.unread.find(id => ids.has(id));
  if (missing) throw Error("Resolve the unreadable obstruction " + missing + " before meshing this room.");
  const pieces = areaConvexPieces(outlineMm);
  const length = (v: number) => qty("length",v,"mm");
  for (const { id,outline,grade,zMm } of read.obstacles) {
    const element = model.elements[id];
    if (!element || !ids.has(id) || !pieces.some(piece => convexIntersectionArea(piece,outline) > 1e-6)) continue;
    // An exact plan projection alone cannot establish constant height.
    // An open gap in a partition also cannot establish its closure state.
    const custom = classSolidsOf(element,{elements:model.elements,floorMm:level.elevationMm},activeClassRegistry());
    if (grade !== "exact" || !zMm || !orthogonal(outline) || outline.length !== 4 ||
        custom?.some(({shape}) => shape.form !== "prism" &&
          (shape.form !== "prisms" || shape.blocks.some(b => b.tilt0 || b.tilt1))) ||
        (element.kind === "wall" && (element.bodyProfile || [...hostedIds(model.elements,element.id)].some(key => {
          const fill = model.elements[key];
          return fill?.kind === "opening" && isLiveElement(fill);
        }))) ||
        (element.kind === "column" && (element.headCut || element.sectionOutline || element.sectionHole))) {
      throw Error("Review " + id + ". Only upright rectangular obstructions aligned with the model axes can be resolved.");
    }
    // Trim only at the room extents. Recesses are excluded again by the footprint test.
    const xs = outline.map(p => p.x-x), ys = outline.map(p => p.y-y);
    const fromM: Point3M = [length(Math.max(0,Math.min(...xs))),length(Math.max(0,Math.min(...ys))),length(Math.max(0,zMm.bottom-z))];
    const toM: Point3M = [length(Math.min(dx,Math.max(...xs))),length(Math.min(dy,Math.max(...ys))),length(Math.min(dz,zMm.top-z))];
    if (fromM.some((v,i) => !((toM[i] ?? NaN) - v > toleranceM))) throw Error("Check the obstruction dimensions for " + id + ".");
    if (solids.length >= 128) throw Error("Review the room with at most 128 obstruction boxes.");
    solids.push({elementId:element.id,fromM,toM});
  }
  return solids.sort((a,b) => a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0);
}

export function roomDomain(model: ModelState, shell: RoomShell, origin: number[], span: number[], rectangular: boolean): RoomDomain | undefined {
  const [x,y,z] = origin, [width,depth,height] = span;
  if (x === undefined || y === undefined || z === undefined || width === undefined || depth === undefined || height === undefined) {
    throw Error("Check the room extents.");
  }
  const floor = shell.surfaces.filter(s => s.category.startsWith("floor_"));
  const length = (v: number) => qty("length",v,"m");
  const footprintM: Point2M[] = rectangular ?
    [[0,0],[0,depth],[width,depth],[width,0]].map(([a=0,b=0]) => [length(a),length(b)]) :
    (floor[0]?.verticesM ?? []).map(([a,b]) => [length(a + (shell.originM[0]-x)),length(b + (shell.originM[1]-y))]);
  const outlineMm = footprintM.map(([a,b]) => ({x:convert(a+x,"m","mm"),y:convert(b+y,"m","mm")}));
  if (footprintM.length > 64 && angledFootprint({footprintM})) throw Error("Use an angled footprint with at most 64 corners.");
  if ((!rectangular && floor.length !== 1) || planOutlineProblem(outlineMm) ||
      Math.abs(Math.abs(signedPolygonArea(footprintM.map(([a,b]) => ({x:a,y:b})))) * height - shell.volumeM3) > 1e-8 * shell.volumeM3) {
    throw Error("Select a single simple floor outline with vertical walls and a flat top.");
  }
  const obstructions = obstacles(model,shell,outlineMm,origin,span);
  if (rectangular && !obstructions.length) {
    // The six-patch box cannot distinguish coplanar wall segments. The
    // fitted solver splits the boundary faces without subdividing air cells.
    const walls = shell.surfaces.filter(s => Math.abs(s.normal[2]) <= 1e-10);
    if (walls.length === 4) return undefined;
  }
  const cutsM = span.map((limit,axis) => {
    const cuts = new Set([0,limit]);
    if (axis < 2) for (const point of footprintM) cuts.add(point[axis] ?? NaN);
    for (const solid of obstructions) {
      cuts.add(solid.fromM[axis] ?? NaN);
      cuts.add(solid.toM[axis] ?? NaN);
    }
    return [...cuts].sort((a,b) => a-b);
  });
  return {footprintM,obstructions,cutsM};
}

export function axisBreaks(domain: RoomDomain, axis: number): readonly number[] {
  const cuts = domain.cutsM[axis];
  if (!cuts) throw Error("Choose a room mesh axis.");
  return cuts;
}

/** Every cell has a fixed solid membership along its full height. A
 * diagonal wall can leave air even when the grid centre is outside. */
export function activeCellIds(domain: RoomDomain, widths: readonly (readonly number[])[],
  columns?: readonly (RoomColumn | null)[]): number[] {
  const [xs,ys,zs] = fittedEdges(domain,widths).map(row =>
    row.slice(1).map((v,i) => (v+(row[i] ?? NaN))/2));
  if (!xs || !ys || !zs) throw Error("Check the three mesh axes.");
  const nx = xs.length, layer = nx*ys.length;
  const clipped = columns ?? domainColumns(domain,widths);
  const active: number[] = [];
  let index = 0;
  for (const z of zs) for (const y of ys) for (const x of xs) {
    if (clipped[index%layer] && !domain.obstructions.some(({fromM:a,toM:b}) =>
      a[0] < x && x < b[0] && a[1] < y && y < b[1] && a[2] < z && z < b[2])) active.push(index);
    index++;
  }
  const first = active[0];
  if (first === undefined) throw Error("No air remains after subtracting the room obstructions.");
  const unseen = new Set(active);
  const stack = [first];
  unseen.delete(first);
  while (stack.length) {
    const i = stack.pop();
    if (i === undefined) break;
    const take = (n: number) => {
      if (!unseen.has(n)) return;
      const a = clipped[i%layer], b = clipped[n%layer];
      if (a && b && a !== b && !shareColumnFace(a,b)) return;
      unseen.delete(n);
      stack.push(n);
    };
    if (i % nx) take(i-1);
    if ((i+1) % nx) take(i+1);
    if (i % layer >= nx) take(i-nx);
    if (i % layer < layer-nx) take(i+nx);
    take(i-layer);
    take(i+layer);
  }
  if (unseen.size) throw Error("Split disconnected air regions into separate room studies.");
  return active;
}
