// SPDX-License-Identifier: Apache-2.0
// Host-only worker. Process the same immutable fragments as the viewer. No STEP,
// source paths, user-supplied URLs or credentials cross into MCP, and no property
// set as a set: only the short list of stated facts in stated.ts.
import { readFile } from "node:fs/promises";
import { SingleThreadedFragmentsModel } from "@thatopen/fragments";
import { Box3, Vector3 } from "three";
import type { LinkedSurfaceElement } from "@permitzip/bim-kernel";
import { MESH_OUTLINE_MAX_TRIANGLES, meshPlanOutline } from "@permitzip/bim-kernel/mesh-outline";
import { OccurrenceFaces } from "./faces";
import { z } from "zod";
import { Elevations, type Probe } from "./elevations";
import { fitStraightBody, MAX_STRAIGHT_VERTICES } from "./straight-body";
import { answerText } from "./answer";
import { readOwners, type OwnerFacts } from "@permitzip/bim-ifc/linked/owner-facts";
import { readPartClasses, readSlabs, readStated, type ReadItems, type StatedFacts } from "./stated";

type Indexed = Pick<LinkedSurfaceElement, "globalId" | "ifcClass" | "box" | "straight" | "trianglesMm" | "footprint" | "footprintHoles" | "footprintSource"> & StatedFacts & { roof?: 1; owner?: number };

const probesSchema: z.ZodType<Probe[]> = z.array(z.object({ xMm: z.number(), yMm: z.number() }));
const [input, dx, dy, dz, degrees, probes] = process.argv.slice(2);
if (!input) throw new Error("Expected a hosted reference.");
const samples = probes ? new Elevations(probesSchema.parse(JSON.parse(await readFile(probes, "utf8")))) : undefined;
const angle = Number(degrees) * Math.PI / 180;
const c = Math.cos(angle), s = Math.sin(angle);
const model = new SingleThreadedFragmentsModel("reference", await readFile(input));
await model.ready;
try {
  const categories = new Map<number, string>();
  const surfaceClass = /^IFC(?:ROOF|SLAB(?:STANDARDCASE|ELEMENTEDCASE)?|COVERING)$/;
  const runClass = /^IFC(?:PIPE|DUCT|CABLE|CABLECARRIER|FLOW)SEGMENT$/;
  let unmeasured = 0;
  for (const [name, ids] of Object.entries(model.getItemsOfCategories([/^IFC/i]))) {
    const category = name.toUpperCase();
    if (samples && surfaceClass.test(category)) unmeasured += ids.length;
    for (const id of ids) categories.set(id, category);
  }
  const ids = model.getItemsWithGeometry();
  if (ids.length > 50000) throw new Error("Reference exceeds the geometry budget.");
  const guids = model.getGuidsByLocalIds(ids);
  const elements: Indexed[] = [];
  const kept: { id: number; ifcClass: string }[] = [];
  let remaining = 2048 * 9; // Per-file ceiling for the bounded script slice.
  // Rooms whose plan outline is read from their faces. Past this many triangles in one file the rest keep their box.
  let outlineBudget = 400_000 * 9;
  const point = new Vector3();
  const [cx = 0, cy = 0, cz = 0] = model.getCoordinates();
  for (const [i, id] of ids.entries()) {
    const globalId = guids[i], ifcClass = categories.get(id);
    if (!globalId || globalId.length > 200 || !ifcClass || ifcClass.length > 120) continue;
    const bounds = new Box3();
    const measure = samples && surfaceClass.test(ifcClass);
    const faces = remaining && surfaceClass.test(ifcClass) && ifcClass !== "IFCCOVERING"
      ? new OccurrenceFaces(remaining) : undefined;
    const room = ifcClass === "IFCSPACE" && outlineBudget > 0 ? new OccurrenceFaces(Math.min(outlineBudget, MESH_OUTLINE_MAX_TRIANGLES * 9)) : undefined;
    // A run's corners, kept only while they are few enough to be one plain length.
    let corners: number[] | null = runClass.test(ifcClass) ? [] : null;
    for (const { positions, transform, indices } of model.getItemsGeometry([id])[0] ?? []) {
      if (!positions) { corners = null; faces?.add(); room?.add(); if (measure) samples?.incomplete(); continue; }
      const world = (measure || ((faces || room) && positions.length <= 2048 * 9)) && positions.length <= 3_000_000 ? new Float64Array(positions.length) : undefined;
      if (measure && !world) samples?.incomplete();
      for (let j = 0; j < positions.length; j += 3) {
        point.fromArray(positions, j).applyMatrix4(transform);
        // Undo viewer recentering, change scene metres to IFC axes, then
        // apply the saved placement before bounding the rotated vertices.
        const x = point.x - cx, y = cz - point.z, z = point.y - cy;
        point.set(c * x - s * y + Number(dx), s * x + c * y + Number(dy), z + Number(dz));
        bounds.expandByPoint(point.multiplyScalar(1000));
        if (world) point.toArray(world, j);
        if (corners) { corners.push(point.x, point.y, point.z); if (corners.length > MAX_STRAIGHT_VERTICES * 6) corners = null; }
      }
      faces?.add(world, indices);
      room?.add(world, indices);
      if (world && measure) samples?.add(id, globalId, ifcClass, world, indices);
    }
    const { min, max } = bounds;
    const box = [min.x, min.y, min.z, max.x, max.y, max.z] as const;
    if (!bounds.isEmpty() && box.every(Number.isFinite)) {
      if (measure) unmeasured--;
      const trianglesMm = faces?.trianglesMm;
      remaining -= trianglesMm?.length ?? 0;
      // A room's faces never leave this process: only its simplified outline does.
      const body = room?.trianglesMm;
      outlineBudget -= body?.length ?? 0;
      const plan = body ? meshPlanOutline(body) : null;
      const flat = (ring: readonly { x: number; y: number }[]) => ring.flatMap(p => [p.x, p.y]);
      const straight = corners ? fitStraightBody(corners) : null;
      kept.push({ id, ifcClass });
      elements.push({
        globalId, ifcClass, box, ...(straight ? { straight } : {}), ...(trianglesMm ? { trianglesMm } : {}),
        ...(plan ? { footprint: flat(plan.outline), footprintSource: "mesh", ...(plan.holes.length ? { footprintHoles: plan.holes.map(flat) } : {}) } : {}),
      });
    }
  }
  // Names and the few stated facts, read after the geometry so a file whose
  // item data cannot be read still returns its bounds.
  try {
    const assignments = Object.entries(model.getItemsOfCategories([/^IFCUNITASSIGNMENT$/])).flatMap(([, list]) => list);
    const stated = readStated((list, config) => model.getItemsData(list, config), kept, assignments);
    kept.forEach(({ id }, i) => {
      const element = elements[i];
      if (!element) throw new Error("A linked item has no surface to describe.");
      Object.assign(element, stated.get(id));
    });
  } catch {
    for (const element of elements) for (const key of ["name", "number", "typeName", "storey", "isExternal", "uValueWPerM2K", "shgc", "hostGlobalId", "occupancyType", "occupants"] as const) delete element[key];
  }
  // What says whose work each object is. Unread, the reader has its class alone, as it had before.
  let owners: readonly OwnerFacts[] = [];
  try {
    const read = readOwners((list, config) => model.getItemsData(list, config), kept);
    owners = read.facts;
    elements.forEach((element, i) => {
      const owner = read.of.get(kept[i]?.id ?? -1);
      if (owner !== undefined) element.owner = owner;
    });
  } catch { /* As above. */ }
  // An IfcRoof with no geometry here is drawn by its parts: each slab is read as a roof, and the roof
  // itself lacks nothing once every part is a surface measured here. One with a body is read
  // from that, so being part of it says nothing more of a slab than the slab's own type does.
  try {
    const drawn = new Set(ids), readBodies = new Set(kept.map(({ id }) => id)), roofsOfSlabs = new Set<number>();
    const read: ReadItems = (list, config) => model.getItemsData(list, config);
    const slabs = readSlabs(read, kept);
    elements.forEach((element, i) => {
      const { predefinedType, whole } = slabs.get(kept[i]?.id ?? -1) ?? {};
      const inRoof = whole?.ifcClass === "IFCROOF" && !readBodies.has(whole.id);
      // A roof whose own body was left out above stays unmeasured, whatever its slabs give.
      if (inRoof && !drawn.has(whole.id)) roofsOfSlabs.add(whole.id);
      // One short flag, and only on a roof: a large file must not outgrow the reader's output limit.
      if (predefinedType === "ROOF" || inRoof) element.roof = 1;
    });
    if (samples) for (const parts of readPartClasses(read, [...roofsOfSlabs]).values()) if (parts.length && parts.every((part) => surfaceClass.test(part))) unmeasured--;
  } catch { /* Unread, a slab keeps the kind its class gives and a roof with no body stays unmeasured. */ }
  // A listed surface with no geometry never enters getItemsWithGeometry.
  // Without its extent no column can positively exclude an intersection.
  if (unmeasured > 0) samples?.incomplete();
  process.stdout.write(answerText({ elements, owners, columns: samples?.columns, skipped: ids.length - elements.length }));
} finally {
  model.dispose();
}
