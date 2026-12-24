import * as THREE from "three";
import type { Vec2 } from "@permitzip/bim-kernel";
import { MM, kernelToScene } from "./coords";
import type { Solid } from "./native-geometry";
import { isMesh } from "./scene-objects";
import { looseBodies } from "./walk-fittings";

export interface WalkDoorSpec {
  readonly operation: string;
  readonly sectional?: boolean;
  readonly along: Vec2;
  readonly sweeps: readonly { readonly hinge: Vec2; readonly toward: Vec2; readonly out: Vec2; readonly r: number }[];
}

const direction = (v: Vec2) => new THREE.Vector3(v.x, 0, -v.y).normalize();
const up = new THREE.Vector3(0, 1, 0);

interface Piece {
  mesh: THREE.Mesh;
  bounds: THREE.Box3;
}

/** classBodySolids merges prisms by finish. Recover each closed prism without
 * writing into the viewer's cached buffers. Bounds are in the door's axes. */
function pieces(solid: Solid, finish: THREE.Material, axes: THREE.Matrix4): Piece[] {
  const body = solid.mesh;
  if (!body?.prismEnds) return [];
  let start = 0;
  const point = new THREE.Vector3();
  return body.prismEnds.map(end => {
    const positions = new Float32Array((end - start) * 3);
    const uv = body.uvs ? new Float32Array((end - start) * 2) : null;
    const bounds = new THREE.Box3();
    for (let i = start; i < end; i++) {
      const v = body.indices[i];
      if (v === undefined) continue;
      point.fromArray(body.positions, 3 * v).toArray(positions, (i - start) * 3);
      if (uv && body.uvs) uv.set(body.uvs.subarray(2 * v, 2 * v + 2), (i - start) * 2);
      point.x += solid.center[0];
      point.y += solid.center[1];
      point.z += solid.center[2];
      bounds.expandByPoint(point.applyMatrix4(axes));
    }
    start = end;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    if (uv) geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, finish);
    mesh.position.fromArray(solid.center);
    return { mesh, bounds };
  });
}

/** What is drawn on or around the door by other parts, body by body, in the door's axes. */
function fittingPieces(fittings: readonly THREE.Mesh[], axes: THREE.Matrix4): Piece[] {
  const rotated = new THREE.BufferGeometry();
  return fittings.flatMap(fitting => looseBodies(fitting).map(geometry => {
    rotated.setAttribute("position", geometry.getAttribute("position").clone());
    rotated.applyMatrix4(axes).computeBoundingBox();
    return { mesh: new THREE.Mesh(geometry, fitting.material), bounds: rotated.boundingBox?.clone() ?? new THREE.Box3() };
  }));
}

/** Whether a fitting is fixed to a leaf that fills this much of the opening: inside it, off the frame round it, and not a threshold on the floor. */
function rides(from: number, to: number, bottom: number, head: number, { bounds: b }: Piece): boolean {
  return b.min.x >= from - 0.01 && b.max.x <= to + 0.01 && b.max.y <= head + 0.005 && b.max.y > bottom + 0.05;
}

function extent(parts: Piece[]): THREE.Box3 {
  return parts.reduce((box, p) => box.union(p.bounds), new THREE.Box3());
}

/** Temporary scene-only copy of an architectural door. The viewer owns the
 * original objects, their materials and the walk collision policy. */
export class WalkDoor {
  readonly group = new THREE.Group();
  private readonly handles: THREE.Object3D[] = [];
  private readonly hardware = new THREE.MeshStandardMaterial({ color: 0xb6b9ba, metalness: 0.65, roughness: 0.32 });
  private readonly motions: ((fraction: number) => void)[] = [];
  private readonly fittings: Piece[];

  /** `fittings`: what other parts draw in the opening, placed in the scene. What is on the leaf swings with it. */
  constructor(scene: THREE.Scene, spec: WalkDoorSpec, solids: readonly Solid[], material: (solid: Solid) => THREE.Material, fittings: readonly THREE.Mesh[] = []) {
    const along = direction(spec.along);
    const normal = up.clone().cross(along);
    const axes = new THREE.Matrix4().makeBasis(along, up, normal);
    const project = axes.clone().invert();
    const all = solids.flatMap(s => pieces(s, material(s), project));
    // Both jambs and the header reach the very top. Even the tallest stile
    // stops underneath the header. This works with widened and offset frames.
    const opening = extent(all);
    const head = opening.max.y;
    const moving = all.filter(p => p.bounds.max.y < head - MM);
    this.fittings = fittingPieces(fittings, project);
    for (const piece of [...all, ...this.fittings]) this.group.add(piece.mesh);
    const track = all.at(-1)?.bounds;
    const panel = all.at(-5)?.bounds;
    if (spec.sectional && panel && track) {
      // SECTIONAL_DOOR_BODY emits optional lining, equal-height sections,
      // then the vertical and horizontal tracks on each side. The tracks
      // remain fixed. Take their actual elevation and inside face.
      const height = panel.max.y - panel.min.y;
      const panels = all.slice(0, -4).filter(({ bounds }) =>
        Math.abs(bounds.min.x - panel.min.x) < MM && Math.abs(bounds.max.x - panel.max.x) < MM &&
        Math.abs(bounds.max.y - bounds.min.y - height) < MM);
      const side = Math.sign(track.min.z + track.max.z - panel.min.z - panel.max.z);
      this.roll(panels, axes, along, normal, side, (track.min.y + track.max.y) / 2);
    } else if (moving.length && spec.operation === "ROLLINGUP") {
      this.roll(moving, axes, along, normal);
    } else {
      const sweeps = spec.sweeps.slice(0, spec.operation.startsWith("DOUBLE_DOOR") ? 2 : 1);
      for (const sweep of sweeps) {
        const hinge = new THREE.Vector3(...kernelToScene(sweep.hinge.x, sweep.hinge.y, 0)).dot(along);
        const sign = Math.sign(direction(sweep.toward).dot(along));
        const side = Math.sign(direction(sweep.out).dot(normal));
        const parts = moving.filter(({ bounds }) => {
          const middle = (bounds.min.x + bounds.max.x) / 2;
          return (middle - hinge) * sign < sweep.r * MM;
        });
        if (!parts.length) continue;
        const box = extent(parts);
        // Seat the pivot on the actual leaf, even when the plan symbol's
        // nominal jamb depth differs from the installed frame.
        const x = sign > 0 ? box.min.x : box.max.x;
        const z = side > 0 ? box.max.z : box.min.z;
        // The door draws a frame inside its opening, so its leaf is narrower than one the hardware is set out for.
        const middle = (opening.min.x + opening.max.x) / 2;
        const from = sweeps.length > 1 && sign < 0 ? middle : opening.min.x;
        const to = sweeps.length > 1 && sign > 0 ? middle : opening.max.x;
        const on = this.fittings.filter(p => rides(from, to, box.min.y, head, p));
        const pivot = this.mount([...parts, ...on], new THREE.Vector3(x, box.min.y, z).applyMatrix4(axes));
        this.grips(pivot, axes, box, sign, on.length > 0);
        this.motions.push(t => { pivot.rotation.y = side * sign * t * Math.PI / 2; });
      }
    }
    this.group.traverse(obj => {
      obj.userData.nonPickable = true;
      obj.castShadow = obj.receiveShadow = true;
    });
    scene.add(this.group);
  }

  private mount(parts: Piece[], origin: THREE.Vector3): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.copy(origin);
    for (const p of parts) {
      p.mesh.position.sub(origin);
      pivot.add(p.mesh);
    }
    this.group.add(pivot);
    return pivot;
  }

  /** Group overlapping stiles, rails and glass into rigid sections. As each
   * top hinge reaches the header it follows the horizontal track. */
  private roll(parts: Piece[], axes: THREE.Matrix4, along: THREE.Vector3, normal: THREE.Vector3, side = 1, trackY?: number): void {
    const box = extent(parts);
    const sections: Piece[][] = [];
    let top = -Infinity;
    for (const p of parts.sort((a, b) => a.bounds.min.y - b.bounds.min.y)) {
      const previous = sections.at(-1);
      if (!previous || p.bounds.min.y > top + MM) sections.push([p]);
      else previous.push(p);
      top = Math.max(top, p.bounds.max.y);
    }
    const panels = sections.map((section, i) => {
      const b = extent(section);
      const origin = b.getCenter(new THREE.Vector3());
      origin.y = b.min.y;
      const on = this.fittings.filter(p => rides(b.min.x, b.max.x, b.min.y, b.max.y, p));
      const pivot = this.mount([...section, ...on], origin.applyMatrix4(axes));
      if (!i) this.grips(pivot, axes, b, 0, on.length > 0);
      const next = sections[i + 1]?.[0]?.bounds.min.y ?? top;
      return { pivot, origin, height: next - b.min.y };
    });
    const turn = trackY ?? top;
    this.motions.push(t => {
      let y = box.min.y + t * (turn - box.min.y);
      // A flush sectional panel pulls inward onto its tracks before
      // lifting, clear of the wall over the opening.
      let depth = trackY === undefined ? 0 : (box.max.z - box.min.z) * THREE.MathUtils.smoothstep(t, 0, 0.18);
      for (const { pivot, origin, height } of panels) {
        pivot.position.copy(origin).addScaledVector(normal, side * depth);
        pivot.position.y = y;
        const rise = THREE.MathUtils.clamp(turn - y, 0, height);
        pivot.setRotationFromAxisAngle(along, -side * Math.acos(rise / height));
        depth += Math.sqrt(Math.max(0, height * height - rise * rise));
        y += rise;
      }
    });
  }

  /** Where a hand goes, and a plain handle there unless the door is drawn with hardware of its own. */
  private grips(pivot: THREE.Group, axes: THREE.Matrix4, box: THREE.Box3, sign: number, fitted: boolean): void {
    const centre = box.getCenter(new THREE.Vector3());
    const x = sign ? (sign > 0 ? box.max.x : box.min.x) - sign * 0.115 : centre.x;
    const y = sign ? Math.min(centre.y, box.min.y + 1.01) : centre.y;
    for (const side of [-1, 1]) {
      const z = side > 0 ? box.max.z : box.min.z;
      const grip = new THREE.Group();
      grip.position.set(x, y, z + side * 0.065).applyMatrix4(axes).sub(pivot.position);
      grip.rotation.y = Math.atan2(-axes.elements[2], axes.elements[0]);
      pivot.add(grip);
      this.handles.push(grip);
      if (fitted) continue;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.135, 0.021, 0.024), this.hardware);
      grip.add(bar);
      for (const post of sign ? [sign] : [-1, 1]) {
        const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.065, 12), this.hardware);
        stem.rotation.x = Math.PI / 2;
        // Local +Z points opposite the plan normal.
        stem.position.set(post * 0.053, 0, side * 0.0325);
        grip.add(stem);
      }
    }
  }

  step(openFraction: number): void {
    const t = THREE.MathUtils.clamp(openFraction, 0, 1);
    for (const motion of this.motions) motion(t);
  }

  handle(camera: THREE.Vector3): THREE.Vector3 {
    let nearest = Infinity;
    const result = new THREE.Vector3();
    const point = new THREE.Vector3();
    for (const handle of this.handles) {
      const d = handle.getWorldPosition(point).distanceToSquared(camera);
      if (d < nearest) {
        nearest = d;
        result.copy(point);
      }
    }
    return result;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.traverse(obj => { if (isMesh(obj)) obj.geometry.dispose(); });
    this.hardware.dispose();
  }
}
