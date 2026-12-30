// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import type { ElementId, ModelState } from "@permitzip/bim-kernel";
import { SolidBatch } from "./solid-batch";
import { isMesh } from "./scene-objects";

interface Entry {
  readonly elementId: ElementId;
  readonly object: THREE.Object3D;
}

interface Piece {
  readonly center: THREE.Vector3;
  readonly span: number;
  readonly placement: THREE.Matrix4;
}

interface Saved {
  readonly world: THREE.Matrix4;
  readonly version: number;
  readonly pieces: Piece[];
}

// Bound the extra work and storage even in a very large site.
const LIMIT = 24_000;
const DETAIL = new Set(["part", "component", "run_segment", "run_fitting"]);

/** Draft walks on a CPU. Small distant details share one draw, in the colour and
 * oriented bounds of each original piece. Keep the actual shape within reach.
 * Only this camera sees the substitute. Picks and collisions use the originals. */
export class WalkDistance {
  private readonly saved = new WeakMap<THREE.Mesh, Saved>();
  private readonly boxes = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial(), LIMIT);
  private readonly wrap = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial({ transparent: true, opacity: .35, depthWrite: false }), 2048);
  private readonly diffuse = new Map<THREE.MeshStandardMaterial, THREE.MeshLambertMaterial>();
  private readonly originals = new Map<THREE.Mesh, THREE.MeshStandardMaterial>();
  private readonly clip = new THREE.Matrix4();
  private readonly sight = new THREE.Frustum();
  private readonly sphere = new THREE.Sphere();
  private readonly hidden: THREE.Mesh[] = [];
  private readonly changed: SolidBatch[] = [];
  private readonly indices: number[] = [];

  /** CPU shading for opaque surfaces. Keep the finish colour, image and edge depth
   * offset. A material can be edited without replacing the mesh it belongs to. */
  private shade(mesh: THREE.Mesh, mat: THREE.MeshStandardMaterial): void {
    if (mat.transparent || mat.displacementMap || mat.alphaHash) return;
    let flat = this.diffuse.get(mat);
    if (!flat) {
      if (this.diffuse.size >= 512) return;
      flat = new THREE.MeshLambertMaterial();
      this.diffuse.set(mat, flat);
    }
    if (flat.side !== mat.side || !!flat.map !== !!mat.map || flat.vertexColors !== mat.vertexColors) flat.needsUpdate = true;
    flat.color.copy(mat.color);
    flat.emissive.copy(mat.emissive);
    flat.emissiveIntensity = mat.emissiveIntensity;
    flat.map = mat.map;
    flat.side = mat.side;
    flat.vertexColors = mat.vertexColors;
    flat.polygonOffset = mat.polygonOffset;
    flat.polygonOffsetFactor = mat.polygonOffsetFactor;
    flat.polygonOffsetUnits = mat.polygonOffsetUnits;
    this.originals.set(mesh, mat);
    mesh.material = flat;
  }

  private bounds(mesh: THREE.Mesh, batch: SolidBatch | undefined): Piece[] {
    mesh.updateWorldMatrix(true, false);
    const version = batch?.placementVersion ?? 0;
    const before = this.saved.get(mesh);
    if (before && before.version === version && before.world.equals(mesh.matrixWorld)) return before.pieces;
    const pieces: Piece[] = [];
    const size = new THREE.Vector3();
    for (let i = 0; i < (batch?.solids.length ?? 1); i++) {
      const geometry = batch?.shapeOf(i) ?? mesh.geometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const box = geometry.boundingBox;
      if (!box || box.isEmpty()) return [];
      const world = batch ? batch.worldOf(i, new THREE.Matrix4()) : mesh.matrixWorld;
      const center = box.getCenter(new THREE.Vector3());
      const placement = new THREE.Matrix4().makeTranslation(center.x, center.y, center.z).scale(box.getSize(size)).premultiply(world);
      pieces.push({ center: center.applyMatrix4(world), span: placement.getMaxScaleOnAxis(), placement });
    }
    this.saved.set(mesh, { world: mesh.matrixWorld.clone(), version, pieces });
    return pieces;
  }

  draw(scene: THREE.Scene, camera: THREE.PerspectiveCamera, model: ModelState, entries: readonly Entry[], height: number, render: () => void): void {
    const { boxes, hidden, changed, indices, sight, sphere } = this;
    camera.updateWorldMatrix(true, false);
    sight.setFromProjectionMatrix(
      this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      camera.coordinateSystem,
      camera.reversedDepth,
    );
    const wrap = this.wrap;
    boxes.count = wrap.count = 0;
    const samples = Math.abs(camera.projectionMatrix.elements[5]) * height / 2;
    let left = LIMIT;
    try {
      for (const { object, elementId } of entries) {
        if (--left < 0) break;
        if (!object.visible || !isMesh(object)) continue;
        const mat = object.material;
        if (!(mat instanceof THREE.MeshStandardMaterial) || !mat.visible || mat.wireframe || mat.alphaTest || mat.alphaMap || mat.clippingPlanes?.length) continue;
        this.shade(object, mat);
        if (!DETAIL.has(model.elements[elementId]?.kind ?? "") || mat.displacementMap || mat.alphaHash) continue;
        const target = mat.transparent ? wrap : boxes;
        if (mat.transparent && (object instanceof SolidBatch || mat.opacity > .5 || (wrap.count && mat.opacity !== wrap.material.opacity) || wrap.count >= wrap.instanceMatrix.count)) continue;
        if (mat.transparent) wrap.material.opacity = mat.opacity;
        const batch = object instanceof SolidBatch ? object : undefined;
        left -= batch?.solids.length ?? 1;
        if (left < 0) break;
        const bounds = this.bounds(object, batch);
        if (!bounds.length) continue;
        const first = indices.length;
        let near = false;
        for (let i = 0; i < bounds.length; i++) {
          if (batch && !batch.drawsPiece(i)) continue;
          const piece = bounds[i];
          if (!piece) continue;
          if (!sight.intersectsSphere(sphere.set(piece.center, piece.span * .87))) continue;
          const distance = camera.position.distanceTo(piece.center);
          const span = piece.span;
          if (distance < 1.8 || distance < span * camera.zoom * 2.5) {
            near = true;
            continue;
          }
          // Subpixel details disappear into the surface behind them.
          if (span * samples >= distance) {
            target.setMatrixAt(target.count, piece.placement);
            target.setColorAt(target.count++, mat.color);
          }
          if (batch) {
            changed.push(batch);
            indices.push(i);
          }
        }
        if (!near) {
          indices.length = changed.length = first;
          object.visible = false;
          hidden.push(object);
        }
      }
      for (let i = 0; i < changed.length; i++) changed[i]?.showPiece(indices[i] ?? 0, false);
      for (const mesh of [boxes, wrap]) if (mesh.count) {
        mesh.frustumCulled = false;
        for (const buffer of [mesh.instanceMatrix, mesh.instanceColor]) if (buffer) {
          buffer.clearUpdateRanges();
          buffer.addUpdateRange(0, mesh.count * buffer.itemSize);
          buffer.needsUpdate = true;
        }
        scene.add(mesh);
      }
      render();
    } finally {
      for (const [object, material] of this.originals) object.material = material;
      this.originals.clear();
      boxes.removeFromParent();
      wrap.removeFromParent();
      for (const mesh of hidden) mesh.visible = true;
      for (let i = 0; i < changed.length; i++) changed[i]?.showPiece(indices[i] ?? 0, true);
      hidden.length = changed.length = indices.length = 0;
    }
  }

  dispose(): void {
    for (const material of this.diffuse.values()) material.dispose();
    this.diffuse.clear();
    for (const mesh of [this.boxes, this.wrap]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose();
    }
  }
}
