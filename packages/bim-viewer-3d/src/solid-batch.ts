// SPDX-License-Identifier: Apache-2.0
/**
 * Many solids of any shape in one draw. Each keeps its own place and is
 * skipped on its own while it is out of sight, in the picture and in every
 * shadow map. A square of the plan holds a bounded number of them, so one out
 * of sight is skipped whole.
 */
import * as THREE from "three";
import type { ElementId } from "@permitzip/bim-kernel";
import type { Solid } from "./native-geometry";
import { holdStill, isInstancedMesh } from "./scene-objects";

/** One solid to draw: its shape, and where that goes in the scene. */
export interface Piece {
  readonly solid: Solid;
  readonly shape: THREE.BufferGeometry;
  readonly matrix: THREE.Matrix4;
  /** The lines along its edges, in the shape's own place, or how to make them: that takes longer than all else about a shape. */
  readonly edges?: THREE.BufferGeometry | (() => THREE.BufferGeometry);
}

/** What can be drawn before the lines along its edges are made. */
export interface Outlined {
  /** Whether its lines still have to be made. */
  readonly bare: boolean;
  /** Make them, as far as `more` gives time. True once they are in the picture. */
  outline(more?: () => boolean): boolean;
  /** How far it is from a point in the scene, in metres. */
  away(eye: THREE.Vector3): number;
}

/** A square of the plan is halved while it holds more pieces than this. */
const MOST = 256;
/** Squares are never smaller than this, in metres, however much is piled up in one spot. */
const LEAST_M = 2;

/**
 * `pieces` by square of the plan, each square as large as what stands in it
 * allows: a small house is one, a packed plant room several. Pieces keep their
 * order. Grows with the pieces.
 */
export function bySquare<P extends { readonly solid: Pick<Solid, "center"> }>(pieces: readonly P[], most = MOST): P[][] {
  let half = LEAST_M;
  for (const { solid: { center } } of pieces) while (half < Math.max(Math.abs(center[0]), Math.abs(center[2]))) half *= 2;
  const out: P[][] = [];
  const split = (list: P[], x: number, z: number, r: number): void => {
    if (list.length === 0) return;
    if (list.length <= most || r <= LEAST_M / 2) {
      out.push(list);
      return;
    }
    const quarters: [P[], P[], P[], P[]] = [[], [], [], []];
    for (const piece of list) quarters[((piece.solid.center[0] < x ? 0 : 1) + (piece.solid.center[2] < z ? 0 : 2)) as 0 | 1 | 2 | 3].push(piece);
    quarters.forEach((quarter, i) => split(quarter, x + (i % 2 ? r : -r) / 2, z + (i > 1 ? r : -r) / 2, r / 2));
  };
  split([...pieces], 0, 0, half);
  return out;
}

/** A shadow narrower than this many dots of its map is lost in the soft edge. */
const DOTS = 2;
/** Runs of at least this many copies on average are drawn as instances even where there is multi-draw, which some graphics drivers take apart again. */
export const COPIES = 32;

const REACH = new THREE.Vector3();

/** How wide a solid's shadow can be, in metres: a long thin pipe throws a thin line. */
function shadowBreadth({ solid: { shape: kind, size: [x, y, z] }, shape }: Piece): number {
  let [a, b, c] = kind === "cylinder" ? [x, y, y] : [x, y, z];
  if (kind === "mesh") {
    if (!shape.boundingBox) shape.computeBoundingBox();
    [a, b, c] = shape.boundingBox?.getSize(REACH).toArray() ?? [a, b, c];
  }
  return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
}

// three numbers the pieces of a batch by their draw. Counting copies on top lets one draw hold many pieces of a shape.
const COUNTED = "float getIndirectIndex( const in int i ) {";
if (!THREE.ShaderChunk.batching_pars_vertex.includes(COUNTED)) throw new Error("three.js numbers the pieces of a batch in another way now");
THREE.ShaderChunk.batching_pars_vertex = THREE.ShaderChunk.batching_pars_vertex.replace(
  COUNTED,
  "uniform int batchFirst;\n\tfloat getIndirectIndex( const in int at ) {\n\n\t\tint i = at + batchFirst + gl_InstanceID;",
);

/** What three keeps about a batch's next draw. */
interface NextDraw {
  readonly _multiDrawStarts: Int32Array;
  readonly _multiDrawCounts: Int32Array;
  _multiDrawCount: number;
  _visibilityChanged: boolean;
}

/** three's typings leave these out, so another version of it is caught here. */
function nextDrawOf(batch: object): NextDraw {
  const keeps = (value: object): value is NextDraw =>
    "_multiDrawStarts" in value && value._multiDrawStarts instanceof Int32Array && "_multiDrawCounts" in value && value._multiDrawCounts instanceof Int32Array &&
    "_multiDrawCount" in value && typeof value._multiDrawCount === "number" && "_visibilityChanged" in value && typeof value._visibilityChanged === "boolean";
  if (!keeps(batch)) throw new Error("three.js keeps the next draw of a batch in another way now");
  return batch;
}

const counters = new WeakMap<WebGLProgram, { readonly first: WebGLUniformLocation | null; readonly draw: WebGLUniformLocation | null }>();
const frustum = new THREE.Frustum();
const clipMatrix = new THREE.Matrix4();
const matrix = new THREE.Matrix4();
const sphere = new THREE.Sphere();

/**
 * A `BatchedMesh` that costs less to draw. Copies of one shape that follow
 * each other go in one instanced draw, which every browser has: three draws
 * piece by piece where multi-draw is missing. A batch wholly in sight keeps
 * its list from the last time, so it costs nothing per piece.
 */
class PieceBatch extends THREE.BatchedMesh {
  /** Leave out pieces that come out as nothing in a map this coarse, in metres. Zero leaves out none. */
  protected least = 0;
  /** What the list was last made for, when it holds every piece. */
  private whole = 0;
  /** A partial list can also be reused, but only for exactly the same clip space. */
  private readonly clip = new THREE.Matrix4();
  private partial = 0;
  private listed = 0;
  /** Start, length, first piece and number of pieces of each instanced draw. */
  private runs: number[] | null = null;
  /** This batch, as three sees it. */
  private readonly next: NextDraw = nextDrawOf(this);
  /** What it was made from, by three's number. Copying a shape back out would cost a walk one copy for each square it stands in. */
  private readonly shapes = new Map<number, THREE.BufferGeometry>();
  protected readonly covered = new Set<number>();

  protected constructor(pieces: readonly Piece[], shapeOf: (piece: Piece) => THREE.BufferGeometry, material: THREE.Material, origin: THREE.Vector3) {
    const shapes = new Set(pieces.map(shapeOf));
    let vertices = 0, indices = 0;
    for (const shape of shapes) {
      vertices += shape.getAttribute("position").count;
      indices += shape.index?.count ?? 0;
    }
    super(pieces.length, vertices, indices, material);
    const ids = new Map([...shapes].map((shape) => [shape, this.addGeometry(shape)]));
    for (const [shape, id] of ids) this.shapes.set(id, shape);
    const back = new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z);
    for (const piece of pieces) this.setMatrixAt(this.addInstance(ids.get(shapeOf(piece)) ?? 0), matrix.multiplyMatrices(back, piece.matrix));
    this.sortObjects = false;
    this.computeBoundingBox();
    this.computeBoundingSphere();
  }

  /** A piece's shape on its own. Groups made in one draw share it, so leave it as it is. */
  shapeOf(piece: number): THREE.BufferGeometry {
    const shape = this.shapes.get(this.getGeometryIdAt(piece));
    if (!shape) throw new Error(`no piece ${piece} in this group`);
    if (!shape.boundingBox) shape.computeBoundingBox();
    if (!shape.boundingSphere) shape.computeBoundingSphere();
    return shape;
  }

  placementVersion = 0;

  override setMatrixAt(piece: number, placement: THREE.Matrix4): this {
    this.placementVersion++;
    // Three marks the matrix texture, but not the visibility list, on a move.
    this.partial = 0;
    // A new placement may be outside the bounds used to defer distant collision checks.
    this.boundingBox = null;
    return super.setMatrixAt(piece, placement);
  }

  /**
   * Leave a piece out of pictures and shadows, or not. It is still shown to
   * everyone else: a ray meets it and a file gets it. For what is drawn in
   * another way for a while.
   */
  cover(piece: number, covered: boolean): void {
    if (covered === this.covered.has(piece)) return;
    if (covered) this.covered.add(piece);
    else this.covered.delete(piece);
    this.partial = 0;
    this.next._visibilityChanged = true;
  }

  /** Have three list what is drawn without what is covered. Costs what is covered beside the list. */
  private uncovered(list: () => void): void {
    const covered = [...this.covered].filter((piece) => this.getVisibleAt(piece));
    for (const piece of covered) this.setVisibleAt(piece, false);
    list();
    for (const piece of covered) this.setVisibleAt(piece, true);
    if (covered.length > 0) this.next._visibilityChanged = false;
  }

  /** Whether all of it is in this camera's view. */
  private inside(camera: THREE.Camera, projectionView: THREE.Matrix4): boolean {
    if (!this.boundingSphere || camera instanceof THREE.ArrayCamera) return false;
    const { center, radius } = sphere.copy(this.boundingSphere).applyMatrix4(this.matrixWorld);
    frustum.setFromProjectionMatrix(projectionView, camera.coordinateSystem, camera.reversedDepth);
    return frustum.planes.every((plane) => plane.distanceToPoint(center) >= radius);
  }

  /** Copies in a row, or null where one multi-draw does better. */
  private inRuns(renderer: THREE.WebGLRenderer, material: THREE.Material): number[] | null {
    // three draws these twice, back faces first.
    if (material.transparent && material.side === THREE.DoubleSide && !material.forceSinglePass) return null;
    const { _multiDrawStarts: starts, _multiDrawCounts: counts } = this.next;
    const most = renderer.extensions.has("WEBGL_multi_draw") ? this.listed / COPIES : Infinity;
    const runs: number[] = [];
    for (let from = 0, to = 0; from < this.listed; from = to) {
      while (to < this.listed && starts[to] === starts[from] && counts[to] === counts[from]) to++;
      runs.push(starts[from] ?? 0, counts[from] ?? 0, from, to - from);
      if (runs.length / 4 > most) return null;
    }
    return runs;
  }

  /** Have three list what this camera sees, or keep the list where it still holds. */
  private see(renderer: THREE.WebGLRenderer, camera: THREE.Camera, material: THREE.Material, list: () => void): void {
    const { next } = this;
    const format = "wireframe" in material && material.wireframe ? 2 : 1;
    // A moving person leaves the building still. Glass also draws it twice
    // from the same eye. Keep Three's ordered indices and their GPU texture.
    const projectionView = matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const reuse = !(material.transparent && material.side === THREE.DoubleSide && !material.forceSinglePass)
      && !this.sortObjects && !(camera instanceof THREE.ArrayCamera)
      && camera.coordinateSystem === THREE.WebGLCoordinateSystem && !camera.reversedDepth;
    if (reuse) {
      clipMatrix.multiplyMatrices(projectionView, this.matrixWorld);
      if (!next._visibilityChanged && this.partial === format && this.clip.equals(clipMatrix)) return;
    }
    this.partial = 0;
    const whole = this.least === 0 && this.inside(camera, projectionView) ? format : 0;
    if (reuse && !whole) this.clip.copy(clipMatrix);
    this.perObjectFrustumCulled = whole === 0;
    if (whole !== this.whole) next._visibilityChanged = true;
    this.whole = whole;
    const again = next._visibilityChanged || whole === 0;
    next._multiDrawCount = this.listed;
    // Without a change three keeps the list it has.
    if (this.covered.size > 0 && (again || this.sortObjects)) this.uncovered(list);
    else list();
    this.listed = next._multiDrawCount;
    if (again) this.runs = this.inRuns(renderer, material);
    // three then sets everything up and draws nothing, and `drawRuns` follows.
    if (this.runs) next._multiDrawCount = 0;
    if (reuse && !whole) this.partial = format;
  }

  override onBeforeRender(...args: Parameters<THREE.BatchedMesh["onBeforeRender"]>): void {
    const [renderer, , camera, , material] = args;
    this.see(renderer, camera, material, () => { super.onBeforeRender(...args); });
  }

  // three lists for a shadow map on its own, not through the picture's hook.
  override onBeforeShadow(...args: Parameters<THREE.BatchedMesh["onBeforeShadow"]>): void {
    const [renderer, , , camera, , material] = args;
    this.see(renderer, camera, material, () => { super.onBeforeShadow(...args); });
  }

  override onAfterRender(...[renderer, , , geometry, material]: Parameters<THREE.BatchedMesh["onAfterRender"]>): void {
    this.drawRuns(renderer, geometry, material);
  }

  override onAfterShadow(...[renderer, , , , geometry, material]: Parameters<THREE.BatchedMesh["onAfterShadow"]>): void {
    this.drawRuns(renderer, geometry, material);
  }

  private drawRuns(renderer: THREE.WebGLRenderer, geometry: THREE.BufferGeometry, material: THREE.Material): void {
    const { runs } = this;
    if (!runs?.length) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const program = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram;
    let at = counters.get(program);
    if (!at) counters.set(program, (at = { first: gl.getUniformLocation(program, "batchFirst"), draw: gl.getUniformLocation(program, "_gl_DrawID") }));
    // Without multi-draw, three counts its own draws here and leaves the last number behind.
    if (at.draw) gl.uniform1i(at.draw, 0);
    const wireframe = "wireframe" in material && material.wireframe === true;
    const mode = wireframe || material instanceof THREE.LineBasicMaterial ? gl.LINES : gl.TRIANGLES;
    const { index } = geometry;
    const wide = wireframe ? geometry.getAttribute("position").count > 65535 : index?.array.BYTES_PER_ELEMENT === 4;
    for (let i = 0; i < runs.length; i += 4) {
      const [start = 0, count = 0, piece = 0, copies = 0] = runs.slice(i, i + 4);
      gl.uniform1i(at.first, piece);
      if (index || wireframe) gl.drawElementsInstanced(mode, count, wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, start, copies);
      else gl.drawArraysInstanced(mode, start, count, copies);
      renderer.info.update(count, mode, copies);
    }
    // three's own draws of a batch with this program count from zero.
    gl.uniform1i(at.first, 0);
  }

  /** Where a piece is in the scene. Keep `matrixWorld` current. */
  worldOf(piece: number, into: THREE.Matrix4): THREE.Matrix4 {
    return this.getMatrixAt(piece, into).premultiply(this.matrixWorld);
  }
}

const NO_LINES = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));

/** The lines along the edges of a batch's pieces, in one draw. Never picked. */
class BatchEdges extends PieceBatch {
  constructor(pieces: readonly Piece[], linesOf: (piece: Piece) => THREE.BufferGeometry, material: THREE.LineBasicMaterial, origin: THREE.Vector3) {
    super(pieces, linesOf, material, origin);
    // three reads these flags to choose between triangles and lines.
    Object.assign(this, { isMesh: false, isLine: true, isLineSegments: true });
    this.userData.nonPickable = true;
    // Before anything see-through: these lines lie on solid faces, so glass is either in front of them or hidden. Sorted
    // by the distance to the middle of a whole square, they would come before and after it as the camera turns.
    this.renderOrder = -1;
  }

  override raycast(): void {}
}

/** An order of shapes that depends on nothing but the shapes. */
function compareShapes(a: THREE.BufferGeometry, b: THREE.BufferGeometry): number {
  const p = a.getAttribute("position").array, q = b.getAttribute("position").array;
  let at = 0;
  while (at < p.length && p[at] === q[at]) at++;
  return p.length - q.length || (p[at] ?? 0) - (q[at] ?? 0);
}

/** Copies of one shape next to each other, otherwise in the order they came. Pieces keep their order when another comes, goes or changes. */
function byShape(pieces: readonly Piece[]): Piece[] {
  const alike = new Map<THREE.BufferGeometry, Piece[]>();
  for (const piece of pieces) {
    const list = alike.get(piece.shape);
    if (list) list.push(piece);
    else alike.set(piece.shape, [piece]);
  }
  return [...alike].sort(([a], [b]) => compareShapes(a, b)).flatMap(([, list]) => list);
}

/** The middle of `pieces`, to the metre. */
function middleOf(pieces: readonly Piece[]): THREE.Vector3 {
  const box = new THREE.Box3();
  for (const { solid: { center } } of pieces) box.expandByPoint(sphere.center.set(...center));
  return box.getCenter(new THREE.Vector3()).round();
}

/** Solids of one finish in one draw. A piece is known by its place in `solids`: what three calls a batch id. */
export class SolidBatch extends PieceBatch implements Outlined {
  readonly solids: readonly Solid[];
  /** Its lines. None until `outline` has made them. */
  edges: BatchEdges | null = null;
  /** What `outline` still has to do: the pieces in the order of `solids`, and the lines of each shape so far. */
  private unlined: { readonly pieces: readonly Piece[]; readonly lines: Map<THREE.BufferGeometry, THREE.BufferGeometry>; next: number } | null;
  private readonly hidden = new Set<number>();
  /** Leave a solid out of a shadow map in which its shadow would be too thin to see. */
  leaveOutThin = false;
  private readonly breadths: Float32Array;
  private readonly thinnest: number;

  /** All shapes have the same attributes, and an index or none (`drawnAlike`). Lines that must be made first wait for `outline`. */
  constructor(pieces: readonly Piece[], material: THREE.Material, private readonly edgeMaterial: THREE.LineBasicMaterial) {
    const list = byShape(pieces);
    // The graphics card adds up places in single precision. Measured from their own middle they stay exact however far
    // from the scene's origin the building stands: only this one place is large, and that is worked out in double.
    const origin = middleOf(list);
    super(list, ({ shape }) => shape, material, origin);
    this.position.copy(origin);
    this.solids = list.map(({ solid }) => solid);
    this.breadths = Float32Array.from(list, shadowBreadth);
    this.thinnest = this.breadths.reduce((least, breadth) => Math.min(least, breadth), Infinity);
    this.unlined = list.some(({ edges }) => edges) ? { pieces: list, lines: new Map(), next: 0 } : null;
    if (!list.some(({ edges }) => typeof edges === "function")) this.outline();
  }

  get bare(): boolean {
    return this.unlined !== null;
  }

  away(eye: THREE.Vector3): number {
    return this.boundingSphere ? sphere.copy(this.boundingSphere).applyMatrix4(this.matrixWorld).distanceToPoint(eye) : 0;
  }

  /** `more` is asked before each shape. */
  outline(more: () => boolean = () => true): boolean {
    const { unlined } = this;
    if (!unlined) return true;
    const { pieces, lines } = unlined;
    for (; unlined.next < pieces.length; unlined.next++) {
      const { shape, edges } = pieces[unlined.next] as Piece;
      if (lines.has(shape)) continue;
      if (!more()) return false;
      const made = typeof edges === "function" ? edges() : edges;
      lines.set(shape, made?.getAttribute("position")?.count ? made : NO_LINES);
    }
    this.unlined = null;
    if (![...lines.values()].some((one) => one !== NO_LINES)) return true;
    this.edges = new BatchEdges(pieces, ({ shape }) => lines.get(shape) ?? NO_LINES, this.edgeMaterial, this.position);
    for (const piece of this.hidden) this.edges.setVisibleAt(piece, false);
    for (const piece of this.covered) this.edges.cover(piece, true);
    this.add(holdStill(this.edges));
    return true;
  }

  elementAt(piece: number | undefined): ElementId | null {
    return this.solids[piece ?? -1]?.elementId ?? null;
  }

  drawsPiece(piece: number): boolean {
    return this.getVisibleAt(piece) && !this.covered.has(piece);
  }

  override cover(piece: number, covered: boolean): void {
    super.cover(piece, covered);
    this.edges?.cover(piece, covered);
  }

  /** Draw a piece or not. Costs the same however many pieces there are. */
  showPiece(piece: number, shown: boolean): void {
    this.setVisibleAt(piece, shown);
    this.edges?.setVisibleAt(piece, shown);
    if (shown) this.hidden.delete(piece);
    else this.hidden.add(piece);
  }

  /** Draw every piece again. Costs what was hidden. */
  showAll(): void {
    for (const piece of this.hidden) this.showPiece(piece, true);
  }

  override raycast(raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    if (this.boundingSphere && raycaster.ray.intersectsSphere(sphere.copy(this.boundingSphere).applyMatrix4(this.matrixWorld))) super.raycast(raycaster, hits);
  }

  override onBeforeShadow(...args: Parameters<THREE.BatchedMesh["onBeforeShadow"]>): void {
    const [renderer, , , camera] = args;
    const across = this.leaveOutThin && camera instanceof THREE.OrthographicCamera ? renderer.getRenderTarget()?.width : 0;
    const least = across && camera instanceof THREE.OrthographicCamera ? ((camera.right - camera.left) / camera.zoom / across) * DOTS : 0;
    if (least <= this.thinnest) {
      super.onBeforeShadow(...args);
      return;
    }
    this.least = least;
    // three asks a batch what to draw through its sort.
    this.sortObjects = true;
    this.setCustomSort((list) => {
      let kept = 0;
      for (const item of list) if ((this.breadths[(item as typeof item & { index: number }).index] ?? 0) >= least) list[kept++] = item;
      list.length = kept;
    });
    super.onBeforeShadow(...args);
    this.sortObjects = false;
    this.setCustomSort(null);
    this.least = 0;
  }

  /** The same picture as ordinary meshes, for readers that know no batches: each shaped piece alone, stretched ones as instances. */
  apart(): THREE.Object3D[] {
    this.outline();
    this.updateMatrix();
    const shown = this.solids.map((solid, piece) => ({ solid, piece })).filter(({ piece }) => this.getVisibleAt(piece));
    const placeOf = (piece: number) => this.getMatrixAt(piece, new THREE.Matrix4()).premultiply(this.matrix);
    if (this.solids[0]?.shape !== "mesh") {
      const alike = new Map<THREE.BufferGeometry, number[]>();
      for (const { piece } of shown) {
        const shape = this.shapeOf(piece);
        const list = alike.get(shape);
        if (list) list.push(piece);
        else alike.set(shape, [piece]);
      }
      return [...alike].map(([shape, list]) => {
        const mesh = new THREE.InstancedMesh(shape, this.material, list.length);
        list.forEach((piece, i) => mesh.setMatrixAt(i, placeOf(piece)));
        return mesh;
      });
    }
    return shown.map(({ solid, piece }) => {
      const mesh = new THREE.Mesh(this.shapeOf(piece), this.material);
      mesh.applyMatrix4(placeOf(piece));
      mesh.userData = {
        group: solid.group, elementId: solid.elementId,
        ...(solid.tint !== undefined ? { tint: solid.tint } : {}), ...(solid.materialId !== undefined ? { materialId: solid.materialId } : {}),
      };
      const lines = this.edges?.shapeOf(piece);
      if (this.edges && lines?.getAttribute("position").count) mesh.add(new THREE.LineSegments(lines, this.edges.material));
      return mesh;
    });
  }
}

/** Shapes with the same answer can be in one batch. */
export function drawnAlike(shape: THREE.BufferGeometry): string {
  const names = Object.entries(shape.attributes).map(([name, { itemSize, normalized }]) => `${name}${itemSize}${normalized ? "n" : ""}`);
  return `${names.sort().join()}${shape.index ? ":indexed" : ""}`;
}

/** Where the thing a ray hit is in the scene: the piece or the instance, not the whole draw. */
export function placeOfHit({ object, instanceId, batchId }: Pick<THREE.Intersection, "object" | "instanceId" | "batchId">, into: THREE.Matrix4): THREE.Matrix4 {
  if (object instanceof SolidBatch && batchId !== undefined) return object.worldOf(batchId, into);
  if (isInstancedMesh(object) && instanceId !== undefined) {
    object.getMatrixAt(instanceId, into);
    return into.premultiply(object.matrixWorld);
  }
  return into.copy(object.matrixWorld);
}

/**
 * Make lines for those of `draws` that lack them, nearest to `eye` first,
 * while `more` gives time. The answer is the ones that still lack them.
 */
export function outlineNearest(draws: readonly Outlined[], eye: THREE.Vector3, more: () => boolean): Outlined[] {
  const left = draws.filter(({ bare }) => bare).map((draw) => ({ draw, far: draw.away(eye) })).sort((a, b) => a.far - b.far);
  let done = 0;
  while (left[done]?.draw.outline(more)) done++;
  return left.slice(done).map(({ draw }) => draw);
}
