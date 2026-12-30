// SPDX-License-Identifier: Apache-2.0
import { partModelReady } from "../part-model/engine";
import type { DetailLevel } from "../part-model/schema";
import type { ModelState, PartInstance } from "../types";
import type { WorldMesh } from "./mesh-projection";
import { FaceIndex, atDrawingScale, planProjector, projectSolid, splitHidden, type Projector, type ProjPoint } from "./projection";
import type { LineFn } from "./runs";
import { elementSolid, type ElementSolid } from "./solids";

interface PlanEdges {
  readonly indices: WeakRef<WorldMesh["indices"]>;
  readonly edges: WeakRef<WorldMesh["edges"]>;
  readonly positions: Float64Array;
  readonly minEdgeMm: number | undefined;
  readonly lines: Float64Array;
}

// Only the most recent model. Keep at most 8 MiB of coordinates and 512
// entries, without keeping any model, part or source mesh alive.
const MAX_COORDS = 1024 * 1024;
const MAX_ENTRIES = 512;
interface PlanCache {
  readonly elements: WeakRef<ModelState["elements"]>;
  readonly byPart: WeakMap<PartInstance, PlanEdges>;
  count: number;
  left: number;
}

let recent: PlanCache | undefined;

function cacheFor(elements: ModelState["elements"]): PlanCache {
  if (recent?.elements.deref() !== elements) recent = { elements: new WeakRef(elements), byPart: new WeakMap(), count: 0, left: MAX_COORDS };
  return recent;
}

function samePositions(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

/** What of a body's edges its own faces leave in sight, each line once: a box's top and bottom edges fall on each other from above. */
function* ownVisibleEdges(solid: ElementSolid, projector: Projector): Generator<{ readonly a: ProjPoint; readonly b: ProjPoint }> {
  const { faces, edges } = projectSolid(solid, projector);
  if (faces.length === 0) return;
  const index = new FaceIndex();
  for (const f of faces) index.add(f);
  const drawn = new Set<string>();
  for (const e of edges) {
    for (const [a, b] of splitHidden(e.a, e.b, index, undefined, undefined, projector.minEdgeMm).visible) {
      // To a hundredth of a millimeter.
      const from = `${Math.round(a.u * 100)},${Math.round(a.v * 100)}`, to = `${Math.round(b.u * 100)},${Math.round(b.v * 100)}`;
      const line = from < to ? `${from} ${to}` : `${to} ${from}`;
      if (drawn.has(line)) continue;
      drawn.add(line);
      yield { a, b };
    }
  }
}

/** Only the edges visible against the part's own body. The caller still draws
 * them against other objects, at the new crop, rotation, scale and pen. Before
 * the geometry engine is loaded the body is plain boxes and cylinders, as 3D
 * views and sections draw it then. */
export function drawPartModelPlan(model: ModelState, part: PartInstance, line: LineFn, detail: DetailLevel, scale: number, missingPlanParts?: string[], noHiddenLines = false): void {
  // Proof skips edge projection but must report exactly the same missing bodies as print.
  const type = missingPlanParts ? model.elements[part.typeId] : undefined;
  const needsBody = type?.kind === "part_type" && type.definition.model && type.definition.geometry.length === 0 && !partModelReady(type.definition);
  if (noHiddenLines && !needsBody) return;
  // A simple extrusion can still produce a mesh without the full geometry engine.
  const solid = elementSolid(model, part, 0, "display", undefined, detail);
  if (needsBody && !solid?.mesh) missingPlanParts?.push(part.id);
  if (noHiddenLines || !solid) return;
  const projector = atDrawingScale(planProjector(false), scale, detail);
  if (!solid.mesh) {
    for (const { a, b } of ownVisibleEdges(solid, projector)) line({ x: a.u, y: a.v }, { x: b.u, y: b.v }, "medium");
    return;
  }
  const { positions, indices, edges } = solid.mesh;
  // A curb, intake or other added piece can hide an edge even on the same mesh.
  const alone = solid.pieces.length === 0 && !solid.divided;
  const cache = alone ? cacheFor(model.elements) : undefined;
  const known = cache?.byPart.get(part);
  // As in meshEdges, index buffers and their edge tables are immutable.
  // Check every transformed coordinate too, including height and mount.
  if (known && known.minEdgeMm === projector.minEdgeMm && known.indices.deref() === indices && known.edges.deref() === edges && samePositions(known.positions, positions)) {
    const xy = known.lines;
    for (let i = 0; i < xy.length; i += 4) line({ x: xy[i] as number, y: xy[i + 1] as number }, { x: xy[i + 2] as number, y: xy[i + 3] as number }, "medium");
    return;
  }

  let coords: number[] | undefined = cache && cache.count < MAX_ENTRIES && positions.length < cache.left ? [] : undefined;
  for (const { a, b } of ownVisibleEdges(solid, projector)) {
    if (coords && cache && coords.length + 4 + positions.length > cache.left) coords = undefined;
    coords?.push(a.u, a.v, b.u, b.v);
    line({ x: a.u, y: a.v }, { x: b.u, y: b.v }, "medium");
  }
  if (coords && cache && coords.length + positions.length <= cache.left && cache.count < MAX_ENTRIES) {
    cache.byPart.set(part, { indices: new WeakRef(indices), edges: new WeakRef(edges), positions: positions.slice(), minEdgeMm: projector.minEdgeMm, lines: new Float64Array(coords) });
    // Count writes, including replacements after a change in detail.
    cache.count++;
    cache.left -= coords.length + positions.length;
  }
}
