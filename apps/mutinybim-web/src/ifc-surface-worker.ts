// SPDX-License-Identifier: Apache-2.0
// Host-only worker. Process the same immutable fragments as the viewer. No STEP,
// source paths, user-supplied URLs, credentials or property sets cross into MCP.
import { readFile } from "node:fs/promises";
import { SingleThreadedFragmentsModel } from "@thatopen/fragments";
import { Box3, Vector3 } from "three";
import type { LinkedSurfaceElement } from "@permitzip/bim-kernel";
import { OccurrenceFaces } from "./ifc-faces";
import { Elevations, type Probe } from "./ifc-elevations";

const [input, dx, dy, dz, degrees, probes] = process.argv.slice(2);
if (!input) throw new Error("Expected a hosted reference.");
const samples = probes ? new Elevations(JSON.parse(await readFile(probes, "utf8")) as Probe[]) : undefined;
const angle = Number(degrees) * Math.PI / 180;
const c = Math.cos(angle), s = Math.sin(angle);
const model = new SingleThreadedFragmentsModel("reference", await readFile(input));
await model.ready;
try {
  const categories = new Map<number, string>();
  const surfaceClass = /^IFC(?:ROOF|SLAB(?:STANDARDCASE|ELEMENTEDCASE)?|COVERING)$/;
  let unmeasured = 0;
  for (const [name, ids] of Object.entries(model.getItemsOfCategories([/^IFC/i]))) {
    const category = name.toUpperCase();
    if (samples && surfaceClass.test(category)) unmeasured += ids.length;
    for (const id of ids) categories.set(id, category);
  }
  const ids = model.getItemsWithGeometry();
  if (ids.length > 50000) throw new Error("Reference exceeds the geometry budget.");
  const guids = model.getGuidsByLocalIds(ids);
  const elements: Pick<LinkedSurfaceElement, "globalId" | "ifcClass" | "box" | "trianglesMm">[] = [];
  let remaining = 2048 * 9; // Per-file ceiling for the bounded script slice.
  const point = new Vector3();
  const [cx = 0, cy = 0, cz = 0] = model.getCoordinates();
  for (const [i, id] of ids.entries()) {
    const globalId = guids[i], ifcClass = categories.get(id);
    if (!globalId || globalId.length > 200 || !ifcClass || ifcClass.length > 120) continue;
    const bounds = new Box3();
    const measure = samples && surfaceClass.test(ifcClass);
    const faces = remaining && surfaceClass.test(ifcClass) && ifcClass !== "IFCCOVERING"
      ? new OccurrenceFaces(remaining) : undefined;
    for (const { positions, transform, indices } of model.getItemsGeometry([id])[0] ?? []) {
      if (!positions) { faces?.add(); if (measure) samples?.incomplete(); continue; }
      const world = (measure || (faces && positions.length <= 2048 * 9)) && positions.length <= 3_000_000 ? new Float64Array(positions.length) : undefined;
      if (measure && !world) samples?.incomplete();
      for (let j = 0; j < positions.length; j += 3) {
        point.fromArray(positions, j).applyMatrix4(transform);
        // Undo viewer recentering, change scene metres to IFC axes, then
        // apply the saved placement before bounding the rotated vertices.
        const x = point.x - cx, y = cz - point.z, z = point.y - cy;
        point.set(c * x - s * y + Number(dx), s * x + c * y + Number(dy), z + Number(dz));
        bounds.expandByPoint(point.multiplyScalar(1000));
        if (world) point.toArray(world, j);
      }
      faces?.add(world, indices);
      if (world && measure) samples?.add(id, globalId, ifcClass, world, indices);
    }
    const { min, max } = bounds;
    const box = [min.x, min.y, min.z, max.x, max.y, max.z] as const;
    if (!bounds.isEmpty() && box.every(Number.isFinite)) {
      if (measure) unmeasured--;
      const trianglesMm = faces?.trianglesMm;
      remaining -= trianglesMm?.length ?? 0;
      elements.push({ globalId, ifcClass, box, ...(trianglesMm ? { trianglesMm } : {}) });
    }
  }
  // A listed surface with no geometry never enters getItemsWithGeometry.
  // Without its extent no column can positively exclude an intersection.
  if (unmeasured > 0) samples?.incomplete();
  process.stdout.write(JSON.stringify({ elements, columns: samples?.columns, skipped: ids.length - elements.length }));
} finally {
  model.dispose();
}
