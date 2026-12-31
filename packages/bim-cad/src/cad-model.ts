import { Arc, Circle, Face3D, Insert, InvisibleEdgeFlags, Line, XYZ, type BlockRecord } from "@node-projects/acad-ts";
import { gridArcOf, elementsOfKind, type ModelState } from "@permitzip/bim-kernel";
import { extractExportScene, type ExportApproximation, type ExportDetail, type ExportMeshNode, type ExportScope, type ExportSkippedKind, type ExportUnit } from "@permitzip/bim-kernel/formats";
import { UNIT_SCALE_FROM_MM, type CadDrawing } from "./cad-drawing";
import { layerSpecForKind } from "./cad-layers";

type ModelScope = Extract<ExportScope, { kind: "model" | "level" | "elements" }>;

interface ModelOptions {
  readonly unit: ExportUnit;
  readonly detail: ExportDetail;
  readonly centerAtOrigin?: boolean;
  readonly mode: "3d" | "2d";
}

type Point = readonly [x: number, y: number, z: number];
type Three<T> = readonly [T, T, T];
interface Triangle {
  readonly corners: Three<Point>;
  /** For the edge leaving each corner: it only splits a flat face, so it isn't an edge of the object. */
  readonly seams: Three<boolean>;
}

const mapThree = <T, U>([a, b, c]: Three<T>, to: (item: T) => U): Three<U> => [to(a), to(b), to(c)];

/** Two triangles lie in one plane when their unit normals agree this closely (about a tenth of a degree). */
const FLAT = 1 - 1.5e-6;

function normalOf([a, b, c]: Three<Point>): Point | null {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as const;
  const length = Math.hypot(...n);
  return length > 0 ? [n[0] / length, n[1] / length, n[2] / length] : null;
}

/** A mesh's triangles, each knowing which of its edges are only seams between it and its neighbour in the same plane. */
function trianglesOf(positions: ArrayLike<number>, indices: ArrayLike<number>, scale: number): Triangle[] {
  const point = (at: number): Point => {
    const i = indices[at] ?? 0;
    return [(positions[i * 3] ?? 0) * scale, (positions[i * 3 + 1] ?? 0) * scale, (positions[i * 3 + 2] ?? 0) * scale];
  };
  // Meshes repeat a corner for each face that meets there, so edges are matched by place, to a hundredth of a mm.
  const keyOf = (p: Point) => p.map((v) => Math.round((v / scale) * 100)).join(",");
  const edgeOf = (k: string, next: string) => (k < next ? `${k}|${next}` : `${next}|${k}`);
  const faces: Array<{ corners: Three<Point>; edges: Three<string> }> = [];
  /** The normals of the triangles at each edge. */
  const sharing = new Map<string, Array<Point | null>>();
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const corners: Three<Point> = [point(i), point(i + 1), point(i + 2)];
    const [a, b, c] = mapThree(corners, keyOf);
    const edges: Three<string> = [edgeOf(a, b), edgeOf(b, c), edgeOf(c, a)];
    const normal = normalOf(corners);
    for (const edge of edges) {
      const list = sharing.get(edge);
      if (list) list.push(normal);
      else sharing.set(edge, [normal]);
    }
    faces.push({ corners, edges });
  }
  const isSeam = (edge: string): boolean => {
    const shared = sharing.get(edge) ?? [];
    const [a, b] = shared;
    return shared.length === 2 && a != null && b != null && Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) >= FLAT;
  };
  return faces.map(({ corners, edges }) => ({ corners, seams: mapThree(edges, isSeam) }));
}

interface MeshDefinition {
  copies: number;
  block?: BlockRecord;
}

/** Match translated meshes by all corners and triangle indices. Ignore sub-nanometre coordinate
 * noise in the key only. Keep very large, unique surfaces out of the block table. */
function repeatedMeshes(nodes: readonly ExportMeshNode[]): Map<ExportMeshNode, MeshDefinition> {
  const byShape = new Map<string, MeshDefinition>();
  const definitions = new Map<ExportMeshNode, MeshDefinition>();
  for (const node of nodes) {
    const { positions, indices } = node;
    if (!indices.length || indices.length > 4096 * 3) continue;
    const offsets = Array.from(positions, (v, i) => Math.round((v - (positions[i % 3] ?? 0)) * 1e7));
    const key = `${node.kind}:${offsets.join(",")}|${indices.join(",")}`;
    const definition = byShape.get(key) ?? { copies: 0 };
    definition.copies++;
    byShape.set(key, definition);
    definitions.set(node, definition);
  }
  return definitions;
}

/** Objects as 3D faces, or as their edges seen from above, on the layer of what they are. */
export function writeModel(
  model: ModelState,
  scope: ModelScope,
  opts: ModelOptions,
  drawing: CadDrawing,
  reportOnly = false,
): {
  readonly faces: number;
  readonly edges: number;
  readonly objects: number;
  readonly warnings: readonly string[];
  readonly skipped: readonly ExportSkippedKind[];
  readonly approximated: readonly ExportApproximation[];
} {
  const scene = extractExportScene(model, scope, {
    doublePrecision: true,
    detail: opts.detail,
    ...(opts.centerAtOrigin !== undefined ? { centerAtOrigin: opts.centerAtOrigin } : {}),
  });
  const scale = UNIT_SCALE_FROM_MM[opts.unit];
  const space = drawing.doc.modelSpace;
  const meshes = !reportOnly && opts.mode === "3d" ? repeatedMeshes(scene.nodes) : undefined;
  let faces = 0;
  let edges = 0;

  for (const node of scene.nodes) {
    const { name, aci } = layerSpecForKind(node.kind);
    const layer = drawing.layer(name, aci);
    if (opts.mode === "3d") {
      faces += node.indices.length / 3;
      if (reportOnly) continue;
      const definition = meshes?.get(node);
      let target = space;
      let positions = node.positions;
      if (definition && definition.copies > 1) {
        const existing = definition.block;
        const block = existing ?? drawing.symbolBlock(name);
        const insert = new Insert(block);
        const [x = 0, y = 0, z = 0] = positions;
        insert.insertPoint = new XYZ(x * scale, y * scale, z * scale);
        drawing.add(space, insert, layer);
        if (existing) continue;
        definition.block = block;
        target = block;
        positions = Float64Array.from(positions, (v, i) => v - (node.positions[i % 3] ?? 0));
      }
      for (const { corners, seams } of trianglesOf(positions, node.indices, scale)) {
        const face = new Face3D();
        const [a, b, c] = mapThree(corners, (p) => new XYZ(...p));
        face.firstCorner = a;
        face.secondCorner = b;
        face.thirdCorner = c;
        // A triangle repeats its last corner, so its third edge has no length and its closing edge is the fourth.
        face.fourthCorner = c;
        face.flags = (seams[0] ? InvisibleEdgeFlags.First : 0) | (seams[1] ? InvisibleEdgeFlags.Second : 0) | (seams[2] ? InvisibleEdgeFlags.Fourth : 0);
        drawing.add(target, face, layer);
      }
      continue;
    }
    const seen = new Set<string>();
    const flat = (v: number) => Math.round(v * 1000) / 1000;
    for (const { corners, seams } of trianglesOf(node.positions, node.indices, scale)) {
      const [a, b, c] = corners;
      for (const [from, to, seam] of [[a, b, seams[0]], [b, c, seams[1]], [c, a, seams[2]]] as const) {
        if (seam) continue;
        const [x0, y0] = mapThree(from, flat);
        const [x1, y1] = mapThree(to, flat);
        if (Math.hypot(x1 - x0, y1 - y0) < 1e-4) continue;
        const key = x0 < x1 || (x0 === x1 && y0 < y1) ? `${x0},${y0}|${x1},${y1}` : `${x1},${y1}|${x0},${y0}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!reportOnly) {
          const line = new Line();
          line.startPoint = new XYZ(x0, y0, 0);
          line.endPoint = new XYZ(x1, y1, 0);
          drawing.add(space, line, layer);
        }
        edges += 1;
      }
    }
  }

  // Include structural/datum grids on A-GRID for model and level scopes
  let wroteGrids = false;
  if (scope.kind === "model" || scope.kind === "level") {
    const layer = drawing.layer("A-GRID", 8);
    const [ox, oy, oz] = scene.centered ? (scene.facts.originMm ?? [0, 0, 0]) : [0, 0, 0];
    const z = opts.mode === "2d" ? 0 : -oz * scale;
    for (const grid of elementsOfKind(model.elements, "grid")) {
      wroteGrids = true;
      if (reportOnly) {
        edges += 1;
        continue;
      }
      const arc = gridArcOf(grid);
      if (arc) {
        const center = new XYZ((arc.center.x - ox) * scale, (arc.center.y - oy) * scale, z);
        // A CAD arc always runs counter-clockwise from its start angle to its end angle.
        const from = arc.sweep > 0 ? arc.startAngle : arc.startAngle + arc.sweep;
        const curve = arc.full ? new Circle() : new Arc(center, arc.radiusMm * scale, turnFrom0(from), turnFrom0(from + Math.abs(arc.sweep)));
        curve.center = center;
        curve.radius = arc.radiusMm * scale;
        drawing.add(space, curve, layer);
        edges += 1;
        continue;
      }
      const line = new Line();
      line.startPoint = new XYZ((grid.start.x - ox) * scale, (grid.start.y - oy) * scale, z);
      line.endPoint = new XYZ((grid.end.x - ox) * scale, (grid.end.y - oy) * scale, z);
      drawing.add(space, line, layer);
      edges += 1;
    }
  }

  const entity = opts.mode === "2d" ? "LINE" : "3DFACE";
  const approximated: ExportApproximation[] = [
    ...scene.approximated.map((a) => ({ elementId: a.elementId, entity, kind: a.kind, why: a.why })),
    ...(opts.mode === "2d"
      ? scene.nodes.map((node) => ({
          elementId: node.id,
          entity: "LINE",
          kind: "flattened_2d",
          why: `${node.id}: 3D geometry flattened to 2D XY edges at Z = 0.`,
        }))
      : []),
  ].sort((a, b) => a.elementId.localeCompare(b.elementId) || a.kind.localeCompare(b.kind));
  const skipped = wroteGrids ? scene.skippedKinds.filter((s) => s.kind !== "grid") : scene.skippedKinds;

  return { faces, edges, objects: scene.nodes.length, warnings: scene.warnings, skipped, approximated };
}

/** An angle as CAD files keep it: 0 up to a full turn, radians. */
function turnFrom0(angle: number): number {
  const turn = 2 * Math.PI;
  return ((angle % turn) + turn) % turn;
}
