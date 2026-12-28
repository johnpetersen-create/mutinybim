import { BufferAttribute, BufferGeometry } from "three";
import { cleanEdgesGeometry, ownedEdgesGeometry } from "./feature-edges";
import type { Solid } from "./native-geometry";

type Mesh = NonNullable<Solid["mesh"]>;

function same(a?: Float32Array | Uint32Array, b?: Float32Array | Uint32Array): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

/**
 * The outline of each shape, as plain numbers. A solid keeps its shape while its
 * element is unchanged, so an edit works out only what it touched, and the
 * numbers go when the shape does. No view, finish or paint moves an outline.
 */
const outlines = new WeakMap<Mesh, BufferAttribute["array"]>();

/**
 * Reuse local vertex buffers and feature edges only within one authored draw.
 * Each placement still owns its scene objects, transforms, visibility, material
 * and pick id. No GPU resources survive the draw's disposal.
 */
export class DrawMeshes {
  private readonly bodies = new Map<number, { mesh: Mesh; laying: string; body: BufferGeometry }>();
  private readonly edges = new Map<BufferGeometry, BufferGeometry>();
  private readonly none = new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(), 3));
  /** The triangles whose edges this draw had to look for. */
  outlined = 0;

  /** `laying` is how a painting lies on it (`layingKey`): one shape can be painted two ways in one draw. */
  body(mesh: Mesh, build: () => BufferGeometry, laying = ""): BufferGeometry {
    // One candidate per bucket bounds lookup even when many variants collide.
    // A hash hit alone must never cause one part to draw another part's shape.
    const { positions, indices, uvs } = mesh;
    const words = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
    let key = indices.length;
    for (let i = 0; i < laying.length; i++) key = Math.imul(key ^ laying.charCodeAt(i), 16777619);
    for (const word of words) key = Math.imul(key ^ word, 16777619);
    const prior = this.bodies.get(key);
    if (prior && prior.laying === laying && same(positions, prior.mesh.positions) && same(indices, prior.mesh.indices) && same(uvs, prior.mesh.uvs)) return prior.body;
    const body = build();
    this.bodies.set(key, { mesh, laying, body });
    return body;
  }

  /** The outline of a shape that nothing else draws. */
  linesOf(shape: BufferGeometry): BufferGeometry {
    this.outlined += (shape.index ?? shape.getAttribute("position")).count / 3;
    return cleanEdgesGeometry(shape, 30);
  }

  /** The same for a shape of several owners, and whose each line is. */
  ownedLinesOf(shape: BufferGeometry, triangleOwner: ArrayLike<number>): ReturnType<typeof ownedEdgesGeometry> {
    this.outlined += triangleOwner.length;
    return ownedEdgesGeometry(shape, triangleOwner, 30);
  }

  /** The outline of `mesh`, which this draws as `body`. */
  outline(body: BufferGeometry, mesh: Mesh): BufferGeometry {
    let edge = this.edges.get(body);
    if (!edge) {
      if (mesh.soft) return this.none;
      const known = outlines.get(mesh);
      if (!known) this.outlined += mesh.indices.length / 3;
      edge = known ? new BufferGeometry().setAttribute("position", new BufferAttribute(known, 3)) : cleanEdgesGeometry(body, 30);
      this.edges.set(body, edge);
    }
    // Also for a shape that only shares this one's body: it may be the first drawn next time.
    outlines.set(mesh, edge.getAttribute("position").array);
    return edge;
  }
}
