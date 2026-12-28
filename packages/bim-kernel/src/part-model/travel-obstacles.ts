import { partBaseMm } from "../spatial";
import { drawnShapeParams, localBounds, partToWorld, resolveDim, resolveGeometry, type PartTypeDefinition, type ResolvedPrimitive, type Vec3 } from "../parts";
import { mountedGeometry } from "../part-mount";
import { placedGeometry, placedIntakePrimitives } from "../part-placed";
import { asElementId, type ModelState, type PartInstance } from "../types";
import { withModelInForce } from "../packs/scope";
import { elementsOfKind, isLiveElement } from "../store";
import { featureBoxes, resolvePartModel } from "./resolve";
import { apply, boxCorners } from "./resolve-2";
import { boundsOf, type ResolvedPartModel } from "./resolve-common";
import { meshFileBodyOf, meshFileInfoOf, skinFileInfoOf, type MeshFileInfo } from "./mesh-file";
import type { RigidContactObstacle } from "./rigid-contact";

import { enclosurePad, overlaps, travelCopies, type TravelBounds as Bounds, type TravelQuery } from "./travel-instances";
const cornerOrder = [0, 1, 3, 2, 4, 5, 7, 6] as const;

/** A primitive's world enclosure. Only a native box has this solid boundary. */
function placedBox(part: PartInstance, base: number, box: Bounds): Vec3[] {
  return cornerOrder.map(mask => {
    const x = (mask & 1 ? box.max : box.min)[0];
    const y = (mask & 2 ? box.max : box.min)[1];
    const z = (mask & 4 ? box.max : box.min)[2];
    const xy = partToWorld(part, { x, y });
    return [xy.x, xy.y, base + z];
  });
}

/** A record can come from anywhere, so a size that can't be one is no size. */
function isSize(box: MeshFileInfo["bounds"] | undefined): box is Bounds {
  if (!box || !Array.isArray(box.min) || !Array.isArray(box.max) || box.min.length !== 3 || box.max.length !== 3) return false;
  return ([0, 1, 2] as const).every((axis) => Number.isFinite(box.min[axis]) && Number.isFinite(box.max[axis]) && box.max[axis] > box.min[axis]);
}

/**
 * The boxes round what a part draws from files not loaded here, in its own frame: each file's record in the model says
 * how big it is. Null when something isn't loaded that no record tells the size and place of.
 */
function unloadedBoxes(elements: ModelState["elements"], def: PartTypeDefinition, { bodies = [], unloaded = [] }: ResolvedPartModel): ResolvedPrimitive[] | null {
  const whole = meshFileBodyOf(def);
  const boxes: ResolvedPrimitive[] = [];
  for (const { field } of unloaded) {
    const feature = def.model?.features.find((f) => f.id === field);
    const surface = feature?.kind === "skin" ? feature.surface : undefined;
    const file = surface ?? whole;
    // A saved file is in millimetres with z up, and so is a body that names one.
    if (!surface && (whole?.mmPerUnit !== 1 || whole.upAxis !== "z")) return null;
    if (!file) return null;
    const record = elements[asElementId(file.fileId)];
    const info = surface ? skinFileInfoOf(record) : meshFileInfoOf(record);
    if (!info || record?.id !== file.fileId || info.digest !== file.contentHash || info.unit !== "mm" || !isSize(info.bounds)) return null;
    // A surface's points are each a mean of where the bodies they follow would put them, so inside the box round them all.
    const corners = boxCorners(info.bounds);
    const followed = surface ? bodies.filter((b) => surface.bones.includes(b.id)) : [];
    const { min, max } = boundsOf(followed.length > 0 ? followed.flatMap((b) => corners.map((p) => apply(b.transform, p))) : corners);
    boxes.push({ kind: "box", center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2], size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] });
  }
  return boxes;
}

/** World enclosure for a part left out because a file it draws from isn't loaded, for ruling out distant objects only.
 * An intersection with this box supplies no evidence of contact or solid volume. */
export function unloadedMeshBoundsMm(model: ModelState, part: PartInstance) {
  if (part.planned !== undefined || part.mount || part.curbMm || part.intakes || part.positionId) return null;
  const type = model.elements[part.typeId];
  const level = model.elements[part.levelId];
  if (type?.kind !== "part_type" || level?.kind !== "level" || type.definition.connectors.some(c => c.intake)) return null;
  const def = type.definition;
  if (!def.model) return null;
  const resolved = resolvePartModel(def.model, d => resolveDim(def, part.values, d));
  const boxes = resolved.issues.length ? null : unloadedBoxes(model.elements, def, resolved);
  if (!boxes?.length) return null;
  // The rest of the part is left out with it, so the box is round both.
  const vertices = placedBox(part, partBaseMm(model, part), localBounds([...placedGeometry(type, part), ...boxes]));
  if (!vertices.every(v => v.every(Number.isFinite))) return null;
  const { min, max } = boundsOf(vertices);
  const pad = enclosurePad({ min, max });
  return {
    min: { x: min[0] - pad, y: min[1] - pad, z: min[2] - pad },
    max: { x: max[0] + pad, y: max[1] + pad, z: max[2] + pad },
  };
}

export function travelObstacles(model: ModelState, mover: PartInstance, reach: Bounds): RigidContactObstacle[] {
  const out: RigidContactObstacle[] = [];
  withModelInForce(model.modelId, () => collectTravelObstacles(model, mover, [{ reach, obstacles: out }]));
  return out;
}

interface StationaryGeometry {
  readonly local: readonly ResolvedPrimitive[];
  readonly unloaded: readonly ResolvedPrimitive[];
}

/** Solve identical local bodies once within this travel check. Each placement
 * still has its own mount, intakes, level, curb and repetitions. File presence
 * and validity are read afresh on the next call, even for the same model. */
export function collectTravelObstacles(model: ModelState, mover: PartInstance, queries: readonly TravelQuery[]) {
  const byType = new Map<PartTypeDefinition, Map<string, StationaryGeometry | null>>();
  for (const part of elementsOfKind(model.elements, "part")) {
    if (!isLiveElement(part) || part.id === mover.id || part.planned !== undefined) continue;
    const type = model.elements[part.typeId];
    if (!isLiveElement(type) || type.kind !== "part_type") {
      for (const q of queries) q.obstacles.push({ id: part.id });
      continue;
    }
    const def = type.definition;
    let geometry: StationaryGeometry | undefined;
    if (def.model) {
      let poses = byType.get(def);
      if (!poses) byType.set(def, poses = new Map<string, StationaryGeometry | null>());
      const key = JSON.stringify(drawnShapeParams(def).map(name => {
        const v = part.values[name];
        return [typeof v, Object.is(v, -0) ? "-0" : String(v)];
      }));
      let pose = poses.get(key);
      if (pose === undefined) {
        const resolved = resolvePartModel(def.model, d => resolveDim(def, part.values, d));
        const unloaded = resolved.issues.length ? null : unloadedBoxes(model.elements, def, resolved);
        pose = unloaded && (unloaded.length || resolved.featureBounds.length)
          ? { unloaded, local: featureBoxes(def.model, resolved) } : null;
        poses.set(key, pose);
      }
      if (!pose) {
        for (const q of queries) q.obstacles.push({ id: part.id });
        continue;
      }
      geometry = pose;
    }
    const base = partBaseMm(model, part);
    const copies = travelCopies(model, part);
    const check = (id: string, vertices: Vec3[], exact: boolean) => {
      const bounds = boundsOf(vertices);
      const valid = vertices.every(v => v.every(Number.isFinite));
      const pad = enclosurePad(bounds);
      for (const q of queries) {
        if (valid && !overlaps(bounds, q.reach, pad)) continue;
        q.obstacles.push(valid && exact ? { id, vertices } : { id });
      }
    };
    const consider = (p: ResolvedPrimitive, native: boolean) => {
      const vertices = placedBox(part, base, localBounds([p]));
      const exact = native && p.kind === "box" && p.size.every(v => v > 0);
      check(part.id, vertices, exact);
      // A distant original does not exclude a nearby copy.
      for (const copy of copies) check(copy.id, vertices.map(copy.point), exact);
    };
    // Mounted legacy extrusions can be represented by a box on their side.
    // Such an enclosure is never a contact witness.
    if (geometry) {
      // Both feature boxes and unloaded files' recorded bounds are enclosures only.
      for (const p of mountedGeometry(geometry.local, part.mount)) consider(p, false);
      for (const p of placedIntakePrimitives(type, part)) consider(p, false);
      for (const p of mountedGeometry(geometry.unloaded, part.mount)) consider(p, false);
    } else {
      for (const p of placedGeometry(type, part)) consider(p, !part.mount);
    }
    if (part.curbMm) {
      // The drawing kernel builds curbs from the type's unmounted footprint.
      const b = localBounds(geometry?.local ?? resolveGeometry(def, part.values));
      consider({
        kind: "box", center: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2] - part.curbMm / 2],
        size: [b.max[0] - b.min[0], b.max[1] - b.min[1], part.curbMm]
      }, false);
    }
  }
}
