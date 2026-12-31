// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import {
  areaConvexPieces, clipConvexHalfPlane, elementKindTable,
  querySurfaceElevations, terrainRecords, signedPolygonArea, siteImageryCorners,
  type ModelState, type PhaseStanding, type SiteImageryDrape, type Vec2,
} from "@permitzip/bim-kernel";
import { kernelToScene } from "./coords";

/** The aerial clears the ground by 25 mm. A cut has two different heights
 * at its edge. Split there instead of stretching the photo from one to the other. */
export function drapedImagery(model: ModelState, drape: SiteImageryDrape, nx: number, ny: number, standing?: PhaseStanding): THREE.BufferGeometry {
  const { bl, br, tl } = siteImageryCorners(drape);
  const width = drape.boundsMm.maxX - drape.boundsMm.minX;
  const height = drape.boundsMm.maxY - drape.boundsMm.minY;
  const ux = (br.x - bl.x) / width, uy = (br.y - bl.y) / width;
  const vx = (tl.x - bl.x) / height, vy = (tl.y - bl.y) / height;
  const dx = width / nx, dy = height / ny;
  const positions: number[] = [], uvs: number[] = [], indices: number[] = [];
  // Clip in millimetres along the picture's axes, even when it is rotated.
  const vertex = (p: Vec2, elevation: number) => {
    const index = positions.length / 3;
    positions.push(...kernelToScene(bl.x + p.x * ux + p.y * vx, bl.y + p.x * uy + p.y * vy, elevation + 25));
    uvs.push(p.x / width, p.y / height);
    return index;
  };
  const face = (ring: readonly Vec2[], elevation: (p: Vec2) => number) => {
    const first = positions.length / 3;
    for (const p of ring) {
      const next = vertex(p, elevation(p));
      if (next >= first + 2) indices.push(first, next - 1, next);
    }
  };

  // Use the registered provider's drawn faces, including any holes. A bounding box,
  // or the elevations at the grid corners, cannot describe that footprint.
  const masks = new Map<number, Vec2[][]>();
  const drawn = new Set<string>();
  const table = elementKindTable();
  for (const surface of terrainRecords(model.elements)) {
    if (!("role" in surface) || surface.role !== "proposed" || standing?.of(surface) === "absent") continue;
    const mesh = table.row(surface.kind)?.solid?.(surface, { elements: model.elements, floorMm: 0, standing });
    if (mesh?.form !== "mesh") continue;
    const point = (i: number) => {
      const id = mesh.indices[i];
      if (id === undefined) return null;
      const east = mesh.positionsMm[id * 3], north = mesh.positionsMm[id * 3 + 1], z = mesh.positionsMm[id * 3 + 2];
      if (east === undefined || north === undefined || z === undefined) return null;
      const x = east - bl.x, y = north - bl.y;
      return { x: x * ux + y * uy, y: x * vx + y * vy, z };
    };
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const a = point(i), b = point(i + 1), c = point(i + 2);
      if (!a || !b || !c) continue;
      const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x) / dx));
      const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y) / dy));
      const x1 = Math.min(nx, Math.ceil(Math.max(a.x, b.x, c.x) / dx));
      const y1 = Math.min(ny, Math.ceil(Math.max(a.y, b.y, c.y) / dy));
      if (x0 >= x1 || y0 >= y1) continue;
      const area = signedPolygonArea([a, b, c]);
      let ring = clipConvexHalfPlane([a, b, c], p => p.x);
      ring = clipConvexHalfPlane(ring, p => p.y);
      ring = clipConvexHalfPlane(ring, p => width - p.x);
      ring = clipConvexHalfPlane(ring, p => height - p.y);
      if (area <= 0 || signedPolygonArea(ring) <= 0) continue;
      // The two sub-areas give the weights on this sloping triangle.
      face(ring, p => a.z + ((b.z - a.z) * signedPolygonArea([a, p, c]) + (c.z - a.z) * signedPolygonArea([a, b, p])) / area);
      drawn.add(surface.id);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const key = y * nx + x;
        const cell = masks.get(key);
        if (cell) cell.push(ring);
        else masks.set(key, [ring]);
      }
    }
  }

  // Keep the original coarse grid outside cuts. Interpolate every new
  // boundary vertex on its original grid face, never on the other side.
  const points: Vec2[] = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const x = i * dx, y = j * dy;
    points.push({ x: bl.x + x * ux + y * vx, y: bl.y + x * uy + y * vy });
  }
  const samples = querySurfaceElevations(model.elements, points,
    { includeSlope: false, filter: el => !drawn.has(el.id) && standing?.of(el) !== "absent" });
  const grid: { x: number; y: number; z: number; index: number }[] = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const x = i * dx, y = j * dy;
    const z = samples[grid.length]?.elevationMm ?? 0;
    grid.push({ x, y, z, index: vertex({ x, y }, z) });
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * (nx + 1) + i;
    const a = grid[k], b = grid[k + 1], c = grid[k + nx + 1], d = grid[k + nx + 2];
    if (!a || !b || !c || !d) continue;
    const holes = masks.get(j * nx + i);
    if (!holes) {
      indices.push(a.index, b.index, d.index, a.index, d.index, c.index);
      continue;
    }
    for (const ring of areaConvexPieces([a, b, d], holes)) {
      face(ring, p => a.z + (b.z - a.z) * (p.x - a.x) / dx + (d.z - b.z) * (p.y - a.y) / dy);
    }
    for (const ring of areaConvexPieces([a, d, c], holes)) {
      face(ring, p => a.z + (d.z - c.z) * (p.x - a.x) / dx + (c.z - a.z) * (p.y - a.y) / dy);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}
