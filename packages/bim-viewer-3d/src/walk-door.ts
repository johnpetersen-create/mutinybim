import * as THREE from "three";
import { gripOnFace, type GripBox, type OpenMotion, type PartGrip, type RideOf, type Vec2 } from "@permitzip/bim-kernel";
import { MM, kernelToScene } from "./coords";
import type { Solid } from "./native-geometry";
import { ensureBoxUVs } from "./procedural-textures";
import { isMesh } from "./scene-objects";
import { leafBox, outerPart } from "./walk-door-grips";
import { leafMotion } from "./walk-doors";
import { looseBodies } from "./walk-fittings";
import type { HandGrip, HandHold } from "./walk-grip";
import { handGrip } from "./walk-hold";
import type { WalkRider } from "./walk-mover-point";

export interface WalkDoorSpec {
  readonly operation: string;
  readonly sectional?: boolean;
  readonly straightLiftMm?: number;
  readonly along: Vec2;
  readonly sweeps: readonly { readonly hinge: Vec2; readonly toward: Vec2; readonly out: Vec2; readonly r: number }[];
}

const direction = (v: Vec2) => new THREE.Vector3(v.x, 0, -v.y).normalize();
const up = new THREE.Vector3(0, 1, 0);
/** The tallest body that can turn with its lever: a round rose can, and a tall plate the lever is one with can't (m). */
const TURNS_M = 0.08;
/** The height off its foot a person lifts a door from when it has no handle of its own (m). */
const LIFT_FROM_M = 0.85;
/** How far a lever turns to let its door go. */
const LEVER_TURN = THREE.MathUtils.degToRad(42);

interface Piece {
  mesh: THREE.Mesh;
  motion?: OpenMotion;
  bounds: THREE.Box3;
  /** Drawn by another part that is said to be put on the door. */
  putOn?: boolean;
  /** Drawn as what moves to close the opening. */
  closes?: boolean;
  /** How something drawn by another part goes along. */
  ride?: RideOf;
}

/** classBodySolids merges prisms by finish. Recover each closed prism without
 * writing into the viewer's cached buffers. Bounds are in the door's axes. */
export function openingPieces(solid: Solid, finish: THREE.Material, axes: THREE.Matrix4, laid?: THREE.BufferGeometry): Piece[] {
  const body = solid.mesh;
  if (!body?.prismEnds) return [];
  // The viewer lays a finish before the prisms separate. Boards can share vertices,
  // but a painting can give each corner of the same vertex a different place on it.
  const maps = ["uv", "uv1"].flatMap(name => {
    const source = laid?.getAttribute(name);
    if (source && (laid?.index?.count ?? source.count) === body.indices.length) return [{ name, source, index: laid?.index }];
    if (name === "uv" && body.uvs) return [{ name, source: new THREE.BufferAttribute(body.uvs, 2), index: new THREE.BufferAttribute(body.indices, 1) }];
    return [];
  });
  let start = 0;
  let range = 0;
  const point = new THREE.Vector3();
  return body.prismEnds.map(end => {
    const positions = new Float32Array((end - start) * 3);
    const bounds = new THREE.Box3();
    for (let i = start; i < end; i++) {
      const v = body.indices[i];
      if (v === undefined) continue;
      point.fromArray(body.positions, 3 * v).toArray(positions, (i - start) * 3);
      point.x += solid.center[0];
      point.y += solid.center[1];
      point.z += solid.center[2];
      bounds.expandByPoint(point.applyMatrix4(axes));
    }
    // Prisms are emitted in vertex order, even when their caps are ear-clipped.
    const first = body.indices[start] ?? -1;
    let travel = body.travel?.[range];
    while (travel && travel.to <= first) travel = body.travel?.[++range];
    const motion = travel && travel.from <= first ? travel.motion : undefined;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    for (const { name, source, index } of maps) {
      const uv = new THREE.BufferAttribute(new Float32Array((end - start) * 2), 2);
      for (let i = start; i < end; i++) {
        const v = index?.getX(i) ?? i;
        uv.setXY(i - start, source.getX(v), source.getY(v));
      }
      geometry.setAttribute(name, uv);
    }
    start = end;
    geometry.computeVertexNormals();
    ensureBoxUVs(geometry);
    const mesh = new THREE.Mesh(geometry, finish);
    mesh.position.fromArray(solid.center);
    return { mesh, bounds, motion, closes: solid.group === "closure" };
  });
}

/** What is drawn on or around the door by other parts, body by body, in the door's axes. */
function fittingPieces(fittings: readonly WalkRider[], axes: THREE.Matrix4): Piece[] {
  const rotated = new THREE.BufferGeometry();
  return fittings.flatMap(({ mesh: fitting, putOn, ride }) => looseBodies(fitting).map(geometry => {
    rotated.setAttribute("position", geometry.getAttribute("position").clone());
    rotated.applyMatrix4(axes).computeBoundingBox();
    return { mesh: new THREE.Mesh(geometry, fitting.material), bounds: rotated.boundingBox?.clone() ?? new THREE.Box3(), putOn, ride };
  }));
}

/** The furthest a lever or a pull stands off its leaf. What nobody says is put on the door, and starts further out, is fixed to something else (m). */
const STANDS_OFF_M = 0.07;
/** How far off a swinging leaf something fixed to it stands. A lever is often drawn off the wall's face, with the leaf at the far one. */
const OFF_LEAF_M = 0.3;
/** The same for a leaf of sections, whose tracks run back into the room. */
const OFF_SECTION_M = 0.15;
/** How far past the edge of a leaf of sections its rollers sit. */
const ROLLER_M = 0.05;
/** Something on the floor that is no deeper than this is the leaf's own seal, and anything deeper a threshold or a pan. */
const SEAL_M = 0.08;

/** Whether it is by the leaf's faces: within `off` when it is said to be put on the door, or else near enough to touch. */
const beside = (leaf: THREE.Box3, { bounds: b, putOn }: Piece, off: number) =>
  b.min.z >= leaf.min.z - off && b.max.z <= leaf.max.z + off &&
  (putOn === true || (b.min.z <= leaf.max.z + STANDS_OFF_M && b.max.z >= leaf.min.z - STANDS_OFF_M));

/** Whether a fitting is fixed to a leaf that fills this much of the opening: inside it, against its face, off the frame round it, and not a threshold on the floor. */
function rides(from: number, to: number, leaf: THREE.Box3, head: number, p: Piece): boolean {
  const b = p.bounds;
  return b.min.x >= from - 0.01 && b.max.x <= to + 0.01 && b.max.y <= head + 0.005 && b.max.y > leaf.min.y + 0.05 && beside(leaf, p, OFF_LEAF_M);
}

/**
 * Whether a fitting is fixed to a curtain or a leaf of sections, by its
 * middle: a roller reaches past the edge into its track, and a hinge past the
 * top of its section. One taller than a section and a half couldn't follow it
 * round the bend, so it is a track.
 */
function ridesSections(leaf: THREE.Box3, sectionHeight: number, p: Piece): boolean {
  const b = p.bounds;
  const middle = b.getCenter(new THREE.Vector3());
  if (middle.x <= leaf.min.x - ROLLER_M || middle.x >= leaf.max.x + ROLLER_M || middle.y >= leaf.max.y || !beside(leaf, p, OFF_SECTION_M)) return false;
  if (b.max.y - b.min.y > Math.max(sectionHeight * 1.5, 0.05)) return false;
  return b.max.y > leaf.min.y + 0.05 ? middle.y > leaf.min.y : b.max.z - b.min.z <= SEAL_M;
}

function extent(parts: Piece[]): THREE.Box3 {
  return parts.reduce((box, p) => box.union(p.bounds), new THREE.Box3());
}

/** A leaf as its grips see it, the way a part's are given: millimetres, X along the wall, Y off it and Z up. */
class LeafFrame {
  readonly along: THREE.Vector3;
  readonly normal: THREE.Vector3;
  readonly project: THREE.Matrix4;
  readonly leaf: GripBox;
  /** The way the free edge is, or null for a leaf that lifts. */
  readonly toward: 1 | -1;
  readonly free: { readonly axis: 0; readonly side: 1 | -1 } | null;
  readonly edge: Pick<PartGrip, "free">;
  /** Where a handle goes when the door has none: by the free edge, or in the middle of one that lifts. */
  readonly x: number;
  readonly z: number;
  private readonly place: THREE.Matrix4;

  constructor(private readonly pivot: THREE.Group, axes: THREE.Matrix4, box: THREE.Box3, sign: number) {
    this.along = new THREE.Vector3().setFromMatrixColumn(axes, 0);
    this.normal = new THREE.Vector3().setFromMatrixColumn(axes, 2);
    this.place = new THREE.Matrix4().makeBasis(this.along.clone().multiplyScalar(MM), this.normal.clone().multiplyScalar(MM), up.clone().multiplyScalar(MM));
    this.project = this.place.clone().invert();
    this.leaf = leafBox(box, this.project.clone().multiply(axes));
    this.toward = sign > 0 ? 1 : -1;
    this.free = sign ? { axis: 0, side: this.toward } : null;
    this.edge = sign ? { free: [this.toward, 0, 0] } : {};
    const centre = box.getCenter(new THREE.Vector3());
    this.x = (sign ? (sign > 0 ? box.max.x : box.min.x) - sign * 0.115 : centre.x) / MM;
    this.z = (sign ? Math.min(centre.y, box.min.y + 1.01) : centre.y) / MM;
  }

  /** A point of the leaf's, from its pivot. */
  point(x: number, y: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(x, y, z).applyMatrix4(this.place).sub(this.pivot.position);
  }

  /** A grip held by `frame`, which is the pivot or something on it. */
  hold(frame: THREE.Object3D, grip: PartGrip): { frame: THREE.Object3D; grip: HandGrip } {
    const origin = this.pivot.position.clone();
    if (frame !== this.pivot) origin.add(frame.position);
    return { frame, grip: handGrip(grip, new THREE.Matrix4().makeTranslation(origin.negate()).multiply(this.place)) };
  }
}

/** Temporary scene-only copy of an architectural door. The viewer owns the
 * original objects, their materials and the walk collision policy. */
export class WalkDoor {
  readonly group = new THREE.Group();
  private readonly handles: { readonly frame: THREE.Object3D; readonly grip: HandGrip }[] = [];
  private readonly levers: { readonly pivot: THREE.Object3D; readonly axis: THREE.Vector3 }[] = [];
  private readonly hardware = new THREE.MeshStandardMaterial({ color: 0xb6b9ba, metalness: 0.65, roughness: 0.32 });
  private readonly motions: ((fraction: number) => void)[] = [];
  private readonly fittings: Piece[];

  private readonly collider?: THREE.Mesh;

  /** Fittings are other parts drawn in the opening. Pieces on the leaf swing with it. */
  constructor(
    scene: THREE.Scene, spec: WalkDoorSpec, solids: readonly Solid[], material: (solid: Solid) => THREE.Material,
    fittings: readonly WalkRider[] = [], collision?: { root: THREE.Group; id: string },
    drawn: readonly THREE.Mesh[] = [],
  ) {
    const along = direction(spec.along);
    const normal = up.clone().cross(along);
    const axes = new THREE.Matrix4().makeBasis(along, up, normal);
    const project = axes.clone().invert();
    const all = solids.flatMap((s, i) => openingPieces(s, material(s), project, drawn[i]?.geometry));
    // Both jambs and the header reach the very top. Even the tallest stile
    // stops underneath the header. This works with widened and offset frames.
    const opening = extent(all);
    const head = opening.max.y;
    const moving = all.filter(p => p.bounds.max.y < head - MM);
    this.fittings = fittingPieces(fittings, project);
    const piecesInOpening = [...all, ...this.fittings];
    for (const piece of piecesInOpening) this.group.add(piece.mesh);
    const panels = all.filter(p => p.closes);
    const panel = panels[0]?.bounds;
    const track = all.findLast(p => !p.closes)?.bounds;
    if (spec.sectional && panel && track) {
      // On returning tracks the last fixed part gives the turn elevation.
      // Straight tracks instead carry every section up by the same distance.
      const side = Math.sign(track.min.z + track.max.z - panel.min.z - panel.max.z);
      this.roll(panels, axes, along, normal, side, (track.min.y + track.max.y) / 2, spec.straightLiftMm);
    } else if (moving.length && spec.operation === "ROLLINGUP") {
      this.roll(moving, axes, along, normal);
    } else {
      const sweeps = spec.sweeps.slice(0, spec.operation.startsWith("DOUBLE_DOOR") ? 2 : 1);
      // Keep the old plan-based fallback for add-ons that supply only sweeps.
      const groups = new Map<OpenMotion, Piece[]>();
      for (const piece of all) if (piece.motion) {
        const parts = groups.get(piece.motion) ?? [];
        parts.push(piece);
        groups.set(piece.motion, parts);
      }
      const leaves = groups.size ? [...groups] : sweeps.flatMap((sweep): [OpenMotion, Piece[]][] => {
        const hinge = new THREE.Vector3(...kernelToScene(sweep.hinge.x, sweep.hinge.y, 0)).dot(along);
        const sign = Math.sign(direction(sweep.toward).dot(along));
        const side = Math.sign(direction(sweep.out).dot(normal));
        const parts = moving.filter(({ bounds }) => ((bounds.min.x + bounds.max.x) / 2 - hinge) * sign < sweep.r * MM);
        if (!parts.length) return [];
        const box = extent(parts);
        const at = new THREE.Vector3(sign > 0 ? box.min.x : box.max.x, 0, side > 0 ? box.max.z : box.min.z).applyMatrix4(axes);
        return [[{ pivotMm: { x: at.x / MM, y: -at.z / MM }, angleDeg: sign * side * 90 }, parts]];
      });
      const names = new Set(["leaf", ...leaves.map((_, i) => `leaf_${i + 1}`)]);
      const boxes = leaves.map(([, parts]) => extent(parts));
      const nearest = (p: Piece) => {
        const centre = p.bounds.getCenter(new THREE.Vector3());
        let best = Infinity, index = -1;
        for (const [i, box] of boxes.entries()) {
          const d = box.distanceToPoint(centre);
          if (d < best) { best = d; index = i; }
        }
        return index;
      };
      for (const [i, [motion, parts]] of leaves.entries()) {
        const box = boxes[i];
        if (!box) continue;
        const { origin, sign, side, step } = leafMotion(motion, along, axes, box);
        // Let hardware at the jamb ride too, but leave fittings on a fixed panel behind.
        const from = box.min.x - opening.min.x < .05 ? opening.min.x : box.min.x;
        const to = opening.max.x - box.max.x < .05 ? opening.max.x : box.max.x;
        const on = this.fittings.filter((p) => {
          if (p.ride === "stays") return false;
          if (!p.ride || !names.has(p.ride.piece)) return nearest(p) === i && rides(from, to, box, head, p);
          return p.ride.piece === `leaf_${i + 1}` || (p.ride.piece === "leaf" && nearest(p) === i);
        });
        const pivot = this.mount([...parts, ...on], origin);
        if (!this.grips(pivot, axes, box, sign, on, side)) this.plainHandles(pivot, axes, box, sign);
        this.motions.push(t => step(pivot, t));
      }
    }
    this.group.traverse(obj => {
      obj.userData.nonPickable = true;
      obj.castShadow = obj.receiveShadow = true;
    });
    scene.add(this.group);
    if (collision && all.length) {
      // Keep one conservative entry for the entire swing or lift. Its exact ray hits
      // use the same transformed prisms as the display, including during the reach delay.
      const box = new THREE.Box3().setFromObject(this.group);
      const geometry = new THREE.BufferGeometry();
      geometry.boundingBox = box.expandByScalar(box.getSize(new THREE.Vector3()).length());
      geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
      const collider = new THREE.Mesh(geometry, this.hardware);
      for (const { mesh } of piecesInOpening) mesh.userData.walkDoorId = collision.id;
      collider.userData.pieces = piecesInOpening.map(({ mesh }) => mesh);
      collider.raycast = (ray, hits) => {
        for (const { mesh } of piecesInOpening) mesh.raycast(ray, hits);
      };
      this.collider = collider;
      collision.root.add(collider);
    }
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
  private roll(parts: Piece[], axes: THREE.Matrix4, along: THREE.Vector3, normal: THREE.Vector3, side = 1, trackY?: number, straightLiftMm?: number): void {
    const box = extent(parts);
    const sections: Piece[][] = [];
    let top = -Infinity;
    for (const p of parts.sort((a, b) => a.bounds.min.y - b.bounds.min.y)) {
      const previous = sections.at(-1);
      if (!previous || p.bounds.min.y > top + MM) sections.push([p]);
      else previous.push(p);
      top = Math.max(top, p.bounds.max.y);
    }
    const extents = sections.map(extent);
    // Lowest first: a section is told by its number from the floor, and "leaf" is whichever one it is level with.
    const riders: Piece[][] = sections.map(() => []);
    const tallest = Math.max(...extents.map((b) => b.max.y - b.min.y));
    for (const p of this.fittings) {
      if (p.ride === "stays") continue;
      const named = p.ride ? riders[Number(/^section_(\d+)$/.exec(p.ride.piece)?.[1] ?? 0) - 1] : undefined;
      if (named) {
        named.push(p);
        continue;
      }
      if (p.ride?.piece !== "leaf" && !ridesSections(box, sections.length > 1 ? tallest : Infinity, p)) continue;
      const y = (p.bounds.min.y + p.bounds.max.y) / 2;
      riders[Math.max(0, extents.findLastIndex((b) => b.min.y <= y))]?.push(p);
    }
    const panels = sections.map((section, i) => {
      const b = extents[i] ?? extent(section);
      const origin = b.getCenter(new THREE.Vector3());
      origin.y = b.min.y;
      const on = riders[i] ?? [];
      const pivot = this.mount([...section, ...on], origin.applyMatrix4(axes));
      const next = sections[i + 1]?.[0]?.bounds.min.y ?? top;
      return { pivot, origin, height: next - b.min.y, box: b, on };
    });
    // By the hardware on whichever section has some, or else by a plain handle at the height a person lifts from.
    if (!panels.some((p) => this.grips(p.pivot, axes, p.box, 0, p.on, 0))) {
      const held = panels.find((p) => p.box.max.y > box.min.y + LIFT_FROM_M) ?? panels.at(-1);
      if (held) this.plainHandles(held.pivot, axes, held.box, 0);
    }
    if (straightLiftMm !== undefined) {
      this.motions.push(t => {
        for (const { pivot, origin } of panels) pivot.position.y = origin.y + t * straightLiftMm * MM;
      });
      return;
    }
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

  /**
   * Where a hand takes hold of the hardware a door is drawn with. False when
   * nothing drawn there is for a hand. `swing` is the side the leaf goes
   * toward along the door's normal, 0 for one that lifts.
   */
  private grips(pivot: THREE.Group, axes: THREE.Matrix4, box: THREE.Box3, sign: number, fittings: readonly Piece[], swing: number): boolean {
    if (fittings.length === 0) return false;
    const face = new LeafFrame(pivot, axes, box, sign);
    const { leaf, project, free, toward } = face;
    const found = ([-1, 1] as const).map((side) => ({
      side,
      own: gripOnFace({ leaf, fixed: fittings.map((p) => outerPart(p.mesh.geometry, project, leaf, side)), axis: 1, side, free, away: swing !== side }),
    }));
    if (!found.some(({ own }) => own)) return false;
    const turning = new Map<THREE.Mesh, THREE.Object3D>();
    for (const { side, own } of found) {
      if (!own) {
        // Nothing to hold on this face. One that lifts needs a handle. One that swings takes a palm going away, and fingers round its free edge coming.
        const [near, far] = [leaf.min[1], leaf.max[1]];
        if (!free) this.plainHandle(face, pivot, axes, sign, side);
        else if (swing !== side) this.handles.push(face.hold(pivot, { kind: "push", at: [face.x, side > 0 ? far : near, face.z + 100], out: [0, side, 0], along: [1, 0, 0], ...face.edge }));
        else this.handles.push(face.hold(pivot, { kind: "hook", at: [toward > 0 ? leaf.max[0] : leaf.min[0], (near + far) / 2, face.z + 100], out: [0, side, 0], along: [0, 0, 1], thicknessMm: far - near, ...face.edge }));
        continue;
      }
      const piece = own.pivot && fittings[own.piece];
      let frame: THREE.Object3D = pivot;
      if (piece && piece.bounds.max.y - piece.bounds.min.y < TURNS_M) {
        frame = turning.get(piece.mesh) ?? this.lever(pivot, face.point(...own.pivot), face.along.clone().multiplyScalar(-toward), piece.mesh);
        turning.set(piece.mesh, frame);
      }
      this.handles.push(face.hold(frame, own.grip));
    }
    return true;
  }

  /** A plain handle on each face of a door drawn without one: a lever on a leaf that swings, a pull on one that lifts. */
  private plainHandles(pivot: THREE.Group, axes: THREE.Matrix4, box: THREE.Box3, sign: number): void {
    const face = new LeafFrame(pivot, axes, box, sign);
    for (const side of [-1, 1] as const) this.plainHandle(face, pivot, axes, sign, side);
  }

  private plainHandle(face: LeafFrame, pivot: THREE.Group, axes: THREE.Matrix4, sign: number, side: 1 | -1): void {
    const { along, normal, x, z } = face;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.135, 0.021, 0.024), this.hardware);
    bar.rotation.y = Math.atan2(-axes.elements[2], axes.elements[0]);
    const depth = (side > 0 ? face.leaf.max[1] : face.leaf.min[1]) + side * 65;
    const at = face.point(x, depth, z);
    const spindle = at.clone().addScaledVector(along, sign * 0.053);
    const frame = sign ? this.lever(pivot, spindle, along.clone().multiplyScalar(-sign), bar) : pivot;
    const middle = sign ? at.clone().sub(spindle) : at;
    bar.position.copy(middle);
    frame.add(bar);
    for (const post of sign ? [sign] : [-1, 1]) {
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.065, 12), this.hardware);
      stem.quaternion.setFromUnitVectors(up, normal);
      stem.position.copy(middle).addScaledVector(along, post * 0.053).addScaledVector(normal, -side * 0.0325);
      frame.add(stem);
    }
    // The palm sits clear of the neck, toward the free end.
    this.handles.push(face.hold(frame, { kind: sign ? "lever" : "bar", at: [x - sign * 12, depth, z], out: [0, side, 0], along: [1, 0, 0], thicknessMm: 22.4, ...face.edge }));
  }

  /** A lever that turns about `at`, its free end pointing `toward`, carrying a piece already on the leaf or one of its own. */
  private lever(leaf: THREE.Group, at: THREE.Vector3, toward: THREE.Vector3, mesh: THREE.Mesh): THREE.Object3D {
    const pivot = new THREE.Group();
    pivot.position.copy(at);
    leaf.add(pivot);
    mesh.position.sub(at);
    pivot.add(mesh);
    // About this axis the free end goes down.
    this.levers.push({ pivot, axis: new THREE.Vector3().crossVectors(toward, up).negate().normalize() });
    return pivot;
  }

  /** `turned` is how far its levers are pressed down, 0 to 1. */
  step(openFraction: number, turned = 0): void {
    const t = THREE.MathUtils.clamp(openFraction, 0, 1);
    for (const motion of this.motions) motion(t);
    for (const { pivot, axis } of this.levers) pivot.quaternion.setFromAxisAngle(axis, turned * LEVER_TURN);
    if (this.collider) this.group.updateMatrixWorld(true);
  }

  /** The handle on the walker's side, for a hand to take hold of for this long. Null when the door has none. */
  hold(eye: THREE.Vector3, seconds: number): HandHold | null {
    let nearest = Infinity;
    let hold: HandHold | null = null;
    const point = new THREE.Vector3();
    for (const { frame, grip } of this.handles) {
      frame.updateWorldMatrix(true, false);
      const d = point.copy(grip.at).applyMatrix4(frame.matrixWorld).distanceToSquared(eye);
      if (d < nearest) {
        nearest = d;
        hold = { grip, frame, seconds };
      }
    }
    return hold;
  }

  handle(eye: THREE.Vector3): THREE.Vector3 {
    const hold = this.hold(eye, 0);
    return hold ? hold.grip.at.clone().applyMatrix4(hold.frame.matrixWorld) : new THREE.Vector3();
  }

  dispose(): void {
    this.collider?.removeFromParent();
    this.collider?.geometry.dispose();
    this.group.removeFromParent();
    this.group.traverse(obj => { if (isMesh(obj)) obj.geometry.dispose(); });
    this.hardware.dispose();
  }
}
