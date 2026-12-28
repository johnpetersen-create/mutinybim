// SPDX-License-Identifier: Apache-2.0
/**
 * The 3D files of parts in a large building. A part drawn in a group with
 * others is its plain body from afar, and its file from near by.
 *
 * All copies of a file are instances, one draw for each mesh in it. A plain
 * body is covered in the very step that shows its file, and stays in its group:
 * whoever points at the part, walks into it, hides it or takes it along goes on
 * meeting that body. Files load one at a time, nearest first.
 */
import * as THREE from "three";
import type { ElementId, PartVisualAsset } from "@permitzip/bim-kernel";
import { placeAsPart, placeInPart, type VisualAssetPlacement } from "./asset-place";
import type { FileMesh } from "./visual-assets";

/** A part shows its file from this many times its own size away, and no nearer or further than these, metres. */
const SIZES = 12;
const REACH_M = [6, 30] as const;
/** It keeps it until it is this many times as far as that, so nothing changes back and forth for someone at the edge. */
export const LEAVES_AT = 1.25;
/** Most copies and triangles of all files together. One file has at most half of the triangles, unless a single copy is more. */
export const MOST_COPIES = 200;
export const MOST_TRIANGLES = 240_000;
/** Files nobody is near are kept for a return, up to this many, and up to `MOST_TRIANGLES` together. */
const MOST_IDLE = 12;
/** What is near is chosen again when the camera has moved this far, metres. */
const STEP_M = 1;
const SQUARE_M = 8;

/** A part that has a file and is drawn in a group. */
export interface FilePart {
  readonly id: ElementId;
  /** Copies share one object. */
  readonly asset: PartVisualAsset;
  readonly placement: VisualAssetPlacement;
  /** How far its body reaches from its own point, metres. */
  readonly radius: number;
  /** A material this one part wears all over, by id. */
  readonly wears?: string | undefined;
}

export interface FileHost {
  /** The meshes of a file, null when it can't be drawn. */
  load(asset: PartVisualAsset): Promise<readonly FileMesh[] | null>;
  /** Where its file would come from now. It changes when the model gets its own copy. */
  source(asset: PartVisualAsset): string;
  /** What a mesh is drawn with on this part. */
  look(mesh: FileMesh, part: FilePart): ReturnType<FileMesh["look"]>;
  /** Leave a part's plain body out of the picture, or not. False while it can't be: nothing changes then. */
  cover(id: ElementId, covered: boolean): boolean;
  /** Whether `meshes` can be drawn without a stop. Asked in each frame until it is so. */
  ready(meshes: readonly THREE.InstancedMesh[]): boolean;
  /** `mesh` has other copies now. */
  moved(mesh: THREE.InstancedMesh): void;
  /** Another picture is due. */
  redraw(): void;
}

/** One file as some parts wear it. */
interface FileDraw {
  readonly part: FilePart;
  /** Where its file comes from. */
  source: string;
  state: "new" | "loading" | "making" | "ready" | "none";
  from: readonly FileMesh[];
  readonly meshes: THREE.InstancedMesh[];
  triangles: number;
  shown: FilePart[];
  /** When it was last near, in steps. */
  last: number;
}

const FLIP = new THREE.Matrix4().makeScale(-1, 1, 1);
const place = new THREE.Matrix4();
const holder = new THREE.Object3D(), frame = new THREE.Object3D();

/** Where a part's file stands in the scene. */
export function filePlace({ placement, asset }: FilePart, into: THREE.Matrix4): THREE.Matrix4 {
  for (const object of [holder, frame]) {
    object.position.set(0, 0, 0);
    object.rotation.set(0, 0, 0);
    object.scale.setScalar(1);
  }
  placeAsPart(holder, placement);
  placeInPart(frame, asset);
  holder.updateMatrix();
  frame.updateMatrix();
  return into.multiplyMatrices(holder.matrix, frame.matrix);
}

/** Copies of one mesh. A mirrored one is turned inside out, which three can only tell for a whole mesh and not for an instance. */
function instancesOf(from: FileMesh, geometry: THREE.BufferGeometry, material: THREE.Mesh["material"], most: number): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, most);
  mesh.count = 0;
  mesh.visible = false;
  mesh.matrixAutoUpdate = false;
  if (from.place.determinant() < 0) mesh.matrix.copy(FLIP);
  mesh.castShadow = mesh.receiveShadow = true;
  // The plain body is what a ray meets.
  mesh.raycast = () => undefined;
  return mesh;
}

function placeInstance(mesh: THREE.InstancedMesh, i: number, from: FileMesh, part: FilePart): void {
  filePlace(part, place).multiply(from.place);
  if (from.place.determinant() < 0) place.premultiply(FLIP);
  mesh.setMatrixAt(i, place);
}

const squareOf = (v: number) => Math.floor(v / SQUARE_M);

export class NearFiles {
  readonly group = new THREE.Group();
  private squares = new Map<string, FilePart[]>();
  private byId = new Map<ElementId, FilePart>();
  private readonly draws = new Map<PartVisualAsset, Map<string, FileDraw>>();
  private readonly shown = new Map<ElementId, FileDraw>();
  private readonly held = new Map<ElementId, symbol>();
  /** The one file that is on its way. */
  private coming: FileDraw | null = null;
  private due = false;
  private steps = 0;
  private readonly from = new THREE.Vector3(Infinity, Infinity, Infinity);

  constructor(private readonly host: FileHost) {
    this.group.name = "near-files";
  }

  /** The model is drawn again. Call `clear` before the plain bodies change. What is loaded stays, for the parts that still wear it. */
  set(parts: readonly FilePart[]): void {
    this.clear();
    this.due = true;
    this.held.clear();
    this.squares = new Map<string, FilePart[]>();
    this.byId = new Map(parts.map((part) => [part.id, part]));
    const worn = new Map<PartVisualAsset, Set<string>>();
    for (const part of parts) {
      const [x, , z] = part.placement.position, key = `${squareOf(x)},${squareOf(z)}`;
      const square = this.squares.get(key);
      if (square) square.push(part);
      else this.squares.set(key, [part]);
      const wears = worn.get(part.asset);
      if (wears) wears.add(part.wears ?? "");
      else worn.set(part.asset, new Set([part.wears ?? ""]));
    }
    for (const [asset, own] of this.draws) {
      for (const [wears, draw] of own) {
        // One that couldn't be had is asked for again, and so is one that has come to be kept with the model.
        if (!worn.get(asset)?.has(wears) || draw.state === "none" || draw.source !== this.host.source(asset)) this.drop(draw);
        // A finish may be another one now.
        else draw.meshes.forEach((mesh, i) => { const from = draw.from[i]; if (from) [mesh.geometry, mesh.material] = this.host.look(from, draw.part); });
      }
    }
  }

  /** Choose again, though nobody has moved. */
  again(): void {
    this.due = true;
  }

  /**
   * Show the files of what is near `eye`, and the plain bodies of everything
   * else. Reads the squares round it, and only when it has moved or something
   * changed. `more` says whether a file may be worked on in this frame. True
   * when something else is drawn now.
   */
  look(eye: THREE.Vector3, more: () => boolean): boolean {
    if (this.coming?.state === "making") this.make(this.coming, more);
    if (!this.due && eye.distanceToSquared(this.from) < STEP_M ** 2) return false;
    this.due = false;
    this.from.copy(eye);
    this.steps++;
    const chosen = this.choose(eye);
    let changed = false;
    // What goes and what comes are both done before the next picture.
    for (const [id, draw] of this.shown) {
      if (chosen.has(id)) continue;
      this.host.cover(id, false);
      this.shown.delete(id);
      draw.shown = [];
      changed = true;
    }
    const redrawn = new Map<FileDraw, FilePart[]>();
    for (const [id, draw] of chosen) {
      const part = this.byId.get(id);
      if (!part || (!this.shown.has(id) && !this.host.cover(id, true))) continue;
      this.shown.set(id, draw);
      const list = redrawn.get(draw);
      if (list) list.push(part);
      else redrawn.set(draw, [part]);
    }
    for (const own of this.draws.values()) for (const draw of own.values()) {
      const parts = redrawn.get(draw) ?? [];
      if (parts.length > 0) draw.last = this.steps;
      if (parts.length === (draw.meshes[0]?.count ?? 0) && parts.every((part, i) => part === draw.shown[i])) continue;
      this.write(draw, parts);
      changed = true;
    }
    this.forget();
    return changed;
  }

  /** The nearest parts within reach, as many as fit. Starts on the nearest file that isn't here yet. */
  private choose(eye: THREE.Vector3): Map<ElementId, FileDraw> {
    const near: { readonly part: FilePart; readonly rank: number }[] = [];
    const wide = REACH_M[1] * LEAVES_AT + SQUARE_M;
    for (let x = squareOf(eye.x - wide); x <= squareOf(eye.x + wide); x++) {
      for (let z = squareOf(eye.z - wide); z <= squareOf(eye.z + wide); z++) {
        for (const part of this.squares.get(`${x},${z}`) ?? []) {
          if (this.held.has(part.id)) continue;
          const [px, py, pz] = part.placement.position;
          const away = Math.max(0, Math.hypot(px - eye.x, py - eye.y, pz - eye.z) - part.radius);
          const reach = Math.min(REACH_M[1], Math.max(REACH_M[0], part.radius * 2 * SIZES));
          // What is shown counts as nearer than it is, for the limits too.
          const rank = away / reach / (this.shown.has(part.id) ? LEAVES_AT : 1);
          if (rank <= 1) near.push({ part, rank });
        }
      }
    }
    near.sort((a, b) => a.rank - b.rank);
    const chosen = new Map<ElementId, FileDraw>(), used = new Map<FileDraw, number>();
    let left = MOST_TRIANGLES;
    for (const { part } of near) {
      if (chosen.size >= MOST_COPIES) break;
      const draw = this.drawOf(part);
      if (draw.state === "new" && !this.coming) this.start(draw);
      if (draw.state !== "ready") continue;
      const own = used.get(draw) ?? 0, { triangles } = draw;
      // One that doesn't fit leaves the room to the others.
      if (triangles > left || (own > 0 && own + triangles > MOST_TRIANGLES / 2)) continue;
      used.set(draw, own + triangles);
      left -= triangles;
      chosen.set(part.id, draw);
    }
    return chosen;
  }

  private drawOf(part: FilePart): FileDraw {
    let own = this.draws.get(part.asset);
    if (!own) this.draws.set(part.asset, (own = new Map<string, FileDraw>()));
    let draw = own.get(part.wears ?? "");
    if (!draw) own.set(part.wears ?? "", (draw = { part, source: this.host.source(part.asset), state: "new", from: [], meshes: [], triangles: 0, shown: [], last: 0 }));
    return draw;
  }

  private start(draw: FileDraw): void {
    this.coming = draw;
    draw.state = "loading";
    draw.source = this.host.source(draw.part.asset);
    void this.host.load(draw.part.asset).catch(() => null).then((from) => {
      if (this.coming !== draw) return;
      draw.triangles = from?.reduce((sum, { triangles }) => sum + triangles, 0) ?? 0;
      // One that can't be drawn, or never fits, leaves its parts their plain bodies.
      if (from && draw.triangles > 0 && draw.triangles <= MOST_TRIANGLES) {
        draw.from = from;
        draw.state = "making";
      } else this.settle(draw, "none");
      this.host.redraw();
    });
  }

  /** Make its meshes, one after another while there is time, and wait until they can be drawn. */
  private make(draw: FileDraw, more: () => boolean): void {
    while (draw.meshes.length < draw.from.length) {
      if (!more()) return this.host.redraw();
      const from = draw.from[draw.meshes.length];
      if (!from) return;
      const mesh = instancesOf(from, ...this.host.look(from, draw.part), Math.min(MOST_COPIES, Math.ceil(MOST_TRIANGLES / draw.triangles)));
      draw.meshes.push(mesh);
      this.group.add(mesh);
      mesh.updateMatrixWorld(true);
    }
    if (this.host.ready(draw.meshes)) this.settle(draw, "ready");
    else this.host.redraw();
  }

  /** The next one can come. */
  private settle(draw: FileDraw, state: "ready" | "none"): void {
    draw.state = state;
    draw.last = this.steps;
    this.coming = null;
    this.due = true;
  }

  private write(draw: FileDraw, parts: FilePart[]): void {
    draw.shown = parts;
    draw.meshes.forEach((mesh, k) => {
      const from = draw.from[k];
      if (!from) return;
      parts.forEach((part, i) => { placeInstance(mesh, i, from, part); });
      mesh.count = parts.length;
      mesh.visible = parts.length > 0;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.host.moved(mesh);
    });
  }

  /** Let go of what nobody has been near for longest, over the limits. */
  private forget(): void {
    const idle = [...this.draws.values()].flatMap((own) => [...own.values()]).filter((draw) => draw.state === "ready" && draw.shown.length === 0).sort((a, b) => b.last - a.last);
    let triangles = 0;
    idle.forEach((draw, i) => {
      triangles += draw.triangles;
      if (i >= MOST_IDLE || triangles > MOST_TRIANGLES) this.drop(draw);
    });
  }

  private drop(draw: FileDraw): void {
    if (this.coming === draw) this.coming = null;
    for (const mesh of draw.meshes) {
      this.group.remove(mesh);
      mesh.dispose();
      // Its buffers on the graphics card. Whoever else draws the shape gets them again.
      mesh.geometry.dispose();
    }
    const own = this.draws.get(draw.part.asset);
    own?.delete(draw.part.wears ?? "");
    if (own?.size === 0) this.draws.delete(draw.part.asset);
  }

  /** Whether this part has a file to show near by. */
  has(id: ElementId): boolean {
    return this.byId.has(id);
  }

  /** Something else draws this part, or nothing does. Its file is gone from the next picture until the answer is called. */
  hold(id: ElementId): () => void {
    const own = Symbol(id);
    this.held.set(id, own);
    this.due = true;
    return () => {
      if (this.held.get(id) !== own) return;
      this.held.delete(id);
      this.due = true;
    };
  }

  /** A part's file on its own, standing where the model has it, for someone who carries it. Null while it isn't here. For whoever asks to dispose. */
  apart(id: ElementId): THREE.InstancedMesh[] | null {
    const part = this.byId.get(id), draw = part && this.draws.get(part.asset)?.get(part.wears ?? "");
    if (!part || draw?.state !== "ready") return null;
    return draw.meshes.map((mesh, i) => {
      const from = draw.from[i], [geometry, material] = from ? this.host.look(from, part) : [mesh.geometry, mesh.material];
      const one = new THREE.InstancedMesh(geometry, material, 1);
      one.matrixAutoUpdate = false;
      one.matrix.copy(mesh.matrix);
      if (from) placeInstance(one, 0, from, part);
      one.computeBoundingSphere();
      return one;
    });
  }

  /** Every part as its plain body, until the next `look`. */
  clear(): void {
    if (this.shown.size === 0) return;
    for (const id of this.shown.keys()) this.host.cover(id, false);
    for (const draw of new Set(this.shown.values())) this.write(draw, []);
    this.shown.clear();
    this.due = true;
  }

  get size(): number {
    return this.shown.size;
  }

  dispose(): void {
    this.clear();
    for (const own of [...this.draws.values()]) for (const draw of [...own.values()]) this.drop(draw);
    this.squares.clear();
    this.byId.clear();
  }
}
