import * as THREE from "three";
import type { Solid } from "./native-geometry";
import { solidRotation } from "./solid-pose";

/** How long one go at building may hold the page. The rest of it waits for a frame to be drawn. */
const SLICE_MS = 6;
const EDGE_DEGREES = 30;

interface Shape {
  readonly positions: ArrayLike<number>;
  readonly index: ArrayLike<number>;
  /** Pairs of points. */
  readonly edges: ArrayLike<number>;
}

function shapeOf(geometry: THREE.BufferGeometry): Shape {
  const edges = new THREE.EdgesGeometry(geometry, EDGE_DEGREES);
  const { index } = geometry;
  if (!index) throw new Error("A see-through solid needs an index.");
  const shape = { positions: geometry.getAttribute("position").array, index: index.array, edges: edges.getAttribute("position").array };
  geometry.dispose();
  edges.dispose();
  return shape;
}

// Every box and cylinder is one of these, stretched.
let box: Shape | undefined;
let cylinder: Shape | undefined;

function shaped(s: Solid): { readonly shape: Shape; readonly scale: THREE.Vector3 } {
  const [x, y, z] = s.size;
  if (s.shape === "mesh" && s.mesh) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(s.mesh.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(s.mesh.indices, 1));
    return { shape: shapeOf(geometry), scale: new THREE.Vector3(1, 1, 1) };
  }
  if (s.shape === "box") return { shape: box ??= shapeOf(new THREE.BoxGeometry(1, 1, 1)), scale: new THREE.Vector3(x, y, z) };
  return { shape: cylinder ??= shapeOf(new THREE.CylinderGeometry(0.5, 0.5, 1, 24)), scale: new THREE.Vector3(y, x, y) };
}

/** Numbers that grow without copying one by one at the end. */
class Column<T extends Float32Array | Uint32Array> {
  private readonly parts: T[] = [];
  length = 0;

  add(part: T): void {
    this.parts.push(part);
    this.length += part.length;
  }

  into(all: T): T {
    let at = 0;
    for (const part of this.parts) {
      all.set(part, at);
      at += part.length;
    }
    return all;
  }
}

/**
 * Solids drawn see-through with dashed outlines, over the model and never picked. However many there are, they are one
 * mesh and one set of lines, and a long list is built a little at a time. What was drawn before stays until the new is ready.
 */
export class SeeThrough {
  private drawnIds: ReadonlySet<string> = new Set();
  private going: { readonly done: Promise<void>; stop(): void } | null = null;

  constructor(
    private readonly root: THREE.Group,
    private readonly line: THREE.Material,
    private readonly fill: THREE.Material,
    private readonly order: number,
    /** Something was drawn after `draw` returned. */
    private readonly changed: () => void,
  ) {}

  draw(solids: readonly Solid[], defer = false): void {
    this.going?.stop();
    if (solids.length === 0) return this.show([], new Set());
    const steps = this.build(solids);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over: () => void = () => undefined;
    const done = new Promise<void>((resolve) => { over = resolve; });
    const stop = () => {
      clearTimeout(timer);
      this.going = null;
      over();
    };
    const resume = () => { if (go()) this.changed(); };
    const go = (): boolean => {
      try {
        const until = performance.now() + SLICE_MS;
        while (performance.now() < until) if (steps.next().done) {
          stop();
          return true;
        }
      } catch (err) {
        stop();
        throw err;
      }
      timer = setTimeout(resume, 0);
      return false;
    };
    this.going = { done, stop };
    // A set of many chunks must not spend a full slice per chunk before yielding.
    if (defer) timer = setTimeout(resume, 0);
    else go();
  }

  /** The elements in view, once all of them are drawn. */
  async ids(): Promise<ReadonlySet<string>> {
    while (this.going) await this.going.done;
    return this.drawnIds;
  }

  clear(): void {
    this.draw([]);
  }

  private *build(solids: readonly Solid[]): Generator<undefined, void> {
    const positions = new Column<Float32Array>(), index = new Column<Uint32Array>(), edges = new Column<Float32Array>(), along = new Column<Float32Array>();
    // Measured from the first of them, so a site far from the origin keeps its precision.
    const from = new THREE.Vector3(...(solids[0]?.center ?? [0, 0, 0]));
    const [place, at, turn, euler, a, b] = [new THREE.Matrix4(), new THREE.Vector3(), new THREE.Quaternion(), new THREE.Euler(), new THREE.Vector3(), new THREE.Vector3()];
    for (const solid of solids) {
      const { shape, scale } = shaped(solid);
      place.compose(at.set(...solid.center).sub(from), turn.setFromEuler(euler.set(...solidRotation(solid), "YXZ")), scale);
      const placed = (points: ArrayLike<number>): Float32Array => {
        const out = new Float32Array(points.length);
        for (let i = 0; i < out.length; i += 3) a.fromArray(points, i).applyMatrix4(place).toArray(out, i);
        return out;
      };
      const first = positions.length / 3;
      index.add(Uint32Array.from(shape.index, (i) => i + first));
      positions.add(placed(shape.positions));
      const lines = placed(shape.edges);
      const lengths = new Float32Array(lines.length / 3);
      for (let i = 1; i < lengths.length; i += 2) lengths[i] = a.fromArray(lines, i * 3 - 3).distanceTo(b.fromArray(lines, i * 3));
      edges.add(lines);
      along.add(lengths);
      yield;
    }
    const body = new THREE.BufferGeometry();
    body.setAttribute("position", new THREE.BufferAttribute(positions.into(new Float32Array(positions.length)), 3));
    body.setIndex(new THREE.BufferAttribute(index.into(new Uint32Array(index.length)), 1));
    const mesh = new THREE.Mesh(body, this.fill);
    mesh.renderOrder = this.order - 2;
    const outline = new THREE.BufferGeometry();
    outline.setAttribute("position", new THREE.BufferAttribute(edges.into(new Float32Array(edges.length)), 3));
    outline.setAttribute("lineDistance", new THREE.BufferAttribute(along.into(new Float32Array(along.length)), 1));
    const lines = new THREE.LineSegments(outline, this.line);
    lines.renderOrder = this.order;
    for (const object of [mesh, lines]) object.position.copy(from);
    this.show([mesh, lines], new Set(solids.map((s) => s.elementId)));
  }

  private show(objects: readonly (THREE.Mesh | THREE.LineSegments)[], ids: ReadonlySet<string>): void {
    this.root.traverse((old) => { if (old instanceof THREE.Mesh || old instanceof THREE.LineSegments) (old.geometry as THREE.BufferGeometry).dispose(); });
    this.root.clear();
    if (objects.length > 0) this.root.add(...objects);
    // Named in the scene as well, so a page's own drawing can be checked from outside.
    this.root.userData.elementIds = ids;
    this.drawnIds = ids;
  }
}
