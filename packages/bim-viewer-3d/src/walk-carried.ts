import * as THREE from "three";
import { carryGrips, leanOf, type CarryGrips, type GripBox, type PartGrip, type PartLean } from "@permitzip/bim-kernel";
import type { HandHold, Held } from "./walk-grip";
import type { ClimbedPart } from "./walk-climb";
import { handGrip } from "./walk-hold";
import { dropMeshes, mounted, type WalkPlayHost } from "./walk-play";

/** Something this low is no higher than the hand it lies on (m). */
const LOW_M = 0.16;
/** What a walker holds begins this far in front of their eyes, and one hand holds a thing this far to its side. */
const AHEAD_M = 0.34;
const ASIDE_M = 0.2;
/** What one arm has, while the other has something too, stays this far to its own side. */
const INNER_M = 0.04;
/** Its top is this far below their eyes, so they see what they hold and where they go. */
const BELOW_EYES_M = 0.3;
/** What lies on one hand is small enough to be held higher without being in the way. */
const SMALL_BELOW_EYES_M = 0.2;

/** A long thing goes along on its side, at the hip, with its front end this far ahead. */
const HIP_M = 0.95;
const FRONT_M = 1.6;
const LONG_ASIDE_M = 0.34;
/** The hands on it, this far back from its front end, millimetres: the left, then the right. */
const LONG_HANDS_MM = [980, 1280] as const;

const UP = new THREE.Vector3(0, 1, 0);
const ACROSS = new THREE.Vector3(1, 0, 0);
const TURN = new THREE.Quaternion();
const point = new THREE.Vector3();
/** From standing on its foot to lying on its side, that end first. */
const ON_ITS_SIDE = new THREE.Quaternion().setFromAxisAngle(ACROSS, -Math.PI / 2).multiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.PI / 2));
const AHEAD = new THREE.Vector3(0, 0, -1);
/** A part's own frame has Z up. The scene has Y up. */
const Z_UP = new THREE.Quaternion().setFromAxisAngle(ACROSS, -Math.PI / 2);
/** Meshes are in metres, and a part's own frame is in millimetres. */
const IN_MM = new THREE.Vector3(1000, 1000, 1000);

/** To the right of someone who faces this way. */
const rightOf = (yaw: number) => new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));

/** Where the walker stands and looks, in the scene. */
interface Eyes {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly eyeHeight: number;
}

/** A part people carry, drawn away from where the model has it. */
export class CarriedPart {
  /** Its own origin is the middle of its base, which is what stands on a table or rides in a hand. */
  readonly group = new THREE.Group();
  private readonly meshes: THREE.Mesh[];
  /** Its 3D file, seen in place of the meshes. */
  private readonly file: readonly THREE.InstancedMesh[] = [];
  /** The part's own frame, millimetres, to the group's. */
  private readonly fromPart = new THREE.Matrix4();
  private restore: readonly (() => void)[] | null = null;
  private pickedYaw = 0;
  private spinning = false;
  /** How a person takes it, worked out once each time it is picked up. Null: nothing of it can be held. */
  private taken: { readonly grips: CarryGrips; readonly hands: Held } | null = null;
  /** It takes both hands. */
  private both = false;
  private hold: { readonly hands: Held; readonly nearM: number; readonly aside: number } | null = null;
  /** The one arm that has it, -1 the left, while the other has something else. 0: in front of them. */
  private arm: -1 | 0 | 1 = 0;
  readonly center = new THREE.Vector3();
  readonly size = new THREE.Vector3();
  /** How it stands against things, for one that does. */
  readonly lean: PartLean | null = null;
  /** What a walker meets of it where it leans: its whole face, so there is a hold at every height. */
  private face: THREE.Mesh | null = null;
  private stands: { readonly forward: THREE.Vector3; readonly perM: number } | null = null;

  constructor(private readonly host: WalkPlayHost, private readonly partId: string) {
    const part = host.part(partId)?.part;
    this.meshes = part ? host.solids(part).map((solid) => host.mesh(solid)) : [];
    const box = new THREE.Box3();
    const measure = () => {
      box.makeEmpty();
      for (const mesh of this.meshes) {
        mesh.updateMatrixWorld(true);
        box.expandByObject(mesh);
      }
    };
    for (const mesh of this.meshes) {
      mesh.castShadow = false;
      mesh.raycast = () => {};
    }
    measure();
    const [first] = this.meshes;
    if (!part || !first || box.isEmpty()) return;
    const stood = first.matrixWorld.clone().invert();
    box.getCenter(this.center);
    // Where the part itself stands. Each mesh of one drawn in plain solids stands at its own middle.
    const placed = host.placed?.(part) ?? first.matrixWorld;
    this.fromPart.copy(placed).multiply(mounted(part));
    this.lean = leanOf(host.part(partId)?.definition ?? {});
    if (this.lean) {
      // The model may have it lying down or turned any way. It is stood on its foot here, the way its type draws it.
      const upright = TURN.setFromRotationMatrix(this.fromPart.clone().scale(IN_MM).setPosition(0, 0, 0)).invert().premultiply(Z_UP);
      for (const mesh of this.meshes) {
        mesh.position.applyQuaternion(upright);
        mesh.quaternion.premultiply(upright);
      }
      this.fromPart.premultiply(new THREE.Matrix4().makeRotationFromQuaternion(upright));
      measure();
    }
    const middle = box.getCenter(new THREE.Vector3());
    box.getSize(this.size);
    for (const mesh of this.meshes) {
      mesh.position.sub(middle.setY(box.min.y));
      mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.fromPart.premultiply(new THREE.Matrix4().makeTranslation(middle.clone().negate()));
    first.updateMatrixWorld(true);
    this.file = host.file?.(partId) ?? [];
    if (this.file.length === 0) return;
    const moved = stood.premultiply(first.matrixWorld);
    for (const mesh of this.file) {
      mesh.matrix.premultiply(moved);
      mesh.castShadow = false;
      mesh.raycast = () => undefined;
      this.group.add(mesh);
    }
    for (const mesh of this.meshes) mesh.visible = false;
  }

  drawn(): boolean {
    return this.meshes.length > 0;
  }

  away(): boolean {
    return this.restore !== null;
  }

  /** Someone facing this way picks it up, with both hands if it takes them. They square it up, so it keeps very nearly the way it lay before them. */
  lift(root: THREE.Object3D, yaw: number, both = false): void {
    this.endSpin();
    this.pickedYaw = yaw - this.group.rotation.y;
    this.hold = this.taken = null;
    this.both = both;
    if (!this.lean) {
      this.taken = this.grips(new THREE.Quaternion().setFromAxisAngle(UP, -this.pickedYaw));
      const way = this.taken && point.set(...this.taken.grips.ahead).transformDirection(this.fromPart);
      if (way && Math.hypot(way.x, way.z) > 0.5) this.pickedYaw = Math.atan2(-way.x, -way.z);
    }
    this.stands = null;
    if (this.restore || !this.drawn()) return;
    this.restore = this.host.hide(this.partId);
    root.add(this.group);
    this.host.settled();
  }

  /** Turned to face `yaw`, tipped forward from upright and rolled on its own length, all from the way the part is drawn. */
  private turn(yaw: number, tip: number, roll: number): void {
    this.group.quaternion.setFromAxisAngle(UP, yaw)
      .multiply(TURN.setFromAxisAngle(ACROSS, -tip))
      .multiply(TURN.setFromAxisAngle(UP, roll));
  }

  private placed(): void {
    this.group.updateMatrixWorld(true);
    this.center.set(0, this.size.y / 2, 0).applyQuaternion(this.group.quaternion).add(this.group.position);
  }

  /** Lean it from here on its foot, for someone who climbs it facing `yaw`. */
  leans(x: number, y: number, z: number, yaw: number, tiltDeg: number): void {
    const tilt = THREE.MathUtils.degToRad(tiltDeg);
    this.group.position.set(x, y, z);
    this.turn(yaw, Math.PI / 2 - tilt, 0);
    this.placed();
    this.stands = { forward: new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), perM: 1 / Math.tan(tilt) };
  }

  /** Lay it on the floor where they stand, the way they face. */
  lay(x: number, y: number, z: number, yaw: number): void {
    this.group.position.set(x + Math.sin(yaw) * this.size.y / 2, y + this.thick() / 2, z + Math.cos(yaw) * this.size.y / 2);
    this.turn(yaw, Math.PI / 2, 0);
    this.placed();
  }

  /** Its measure through, the way it is climbed. */
  private thick(): number {
    return this.across().depth;
  }

  private girth: { readonly width: number; readonly depth: number } | undefined;
  /** Its width and depth as the part has them. Every corner is read once: a climber asks at each step. */
  private across(): { readonly width: number; readonly depth: number } {
    if (this.girth) return this.girth;
    const box = new THREE.Box3(), point = new THREE.Vector3();
    for (const { geometry, matrix } of this.meshes) {
      const at = geometry.getAttribute("position");
      for (let i = 0; i < at.count; i++) box.expandByPoint(point.fromBufferAttribute(at, i).applyMatrix4(matrix));
    }
    box.getSize(point);
    return (this.girth = { width: point.x, depth: point.z });
  }

  /** What a walker runs into and climbs while it leans somewhere. */
  collider(): THREE.Mesh | null {
    if (!this.stands || !this.drawn()) return null;
    if (!this.face) {
      const { width, depth } = this.across();
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, this.size.y, depth), new THREE.MeshBasicMaterial());
      mesh.name = "Leans here";
      mesh.position.y = this.size.y / 2;
      mesh.visible = false;
      this.face = mesh;
      this.group.add(mesh);
    }
    this.face.updateWorldMatrix(true, false);
    return this.face;
  }

  /** How it is climbed, when that is what a ray hit. */
  climbed(object: THREE.Object3D): ClimbedPart | null {
    const { stands, face } = this;
    return stands && face && object === face ? { leans: { forward: stands.forward, perM: stands.perM, middle: this.group.position, halfWidth: this.across().width / 2, body: face } } : null;
  }

  private endSpin(): void {
    if (!this.spinning) return;
    this.group.quaternion.identity();
    this.group.position.copy(this.center);
    this.group.position.y -= this.size.y / 2;
    this.spinning = false;
  }

  put(x: number, y: number, z: number, yaw?: number, spin?: readonly [number, number, number, number]): void {
    if (!spin) this.endSpin();
    this.stands = null;
    this.group.position.set(x, y, z);
    if (yaw !== undefined) this.group.rotation.y = yaw - this.pickedYaw;
    this.center.set(x, y + this.size.y / 2, z);
    if (spin) {
      this.spinning = true;
      // Model Z-up to scene Y-up. The carry group pivots at the base.
      this.group.quaternion.set(spin[0], spin[2], -spin[1], spin[3]);
      this.group.position.copy(this.center).add(point.set(0, -this.size.y / 2, 0).applyQuaternion(this.group.quaternion));
    }
  }

  /** In a pocket or on a belt: with whoever has it, and nothing to see. */
  stow(stowed: boolean): void {
    this.group.visible = !stowed;
  }

  /** Bring it along in front of the walker, or at the side of `arm`. What each of their hands holds of it, the same until it is picked up again. */
  carry({ x, y, z, yaw, eyeHeight }: Eyes, arm: -1 | 0 | 1 = 0): Held {
    if (arm !== this.arm) this.hold = null;
    this.arm = arm;
    if (this.lean) return this.shoulder(x, y, z, yaw);
    const { hands, nearM, aside } = (this.hold ??= this.held(arm));
    const ahead = AHEAD_M + nearM;
    const right = rightOf(yaw).multiplyScalar(aside);
    this.put(x - Math.sin(yaw) * ahead + right.x, Math.max(y + 0.3, y + eyeHeight - (this.size.y <= LOW_M && aside !== 0 ? SMALL_BELOW_EYES_M : BELOW_EYES_M) - this.size.y), z - Math.cos(yaw) * ahead + right.z, yaw);
    return hands;
  }

  /** A long thing beside them on its side, with a hand under its upper edge ahead of the other. */
  private shoulder(x: number, y: number, z: number, yaw: number): Held {
    const right = rightOf(yaw).multiplyScalar(LONG_ASIDE_M);
    const back = this.size.y - FRONT_M;
    this.group.position.set(x + right.x + Math.sin(yaw) * back, y + HIP_M, z + right.z + Math.cos(yaw) * back);
    this.turn(yaw, Math.PI / 2, Math.PI / 2);
    this.placed();
    this.taken ??= this.grips(ON_ITS_SIDE, LONG_HANDS_MM);
    return this.taken?.hands ?? [null, null];
  }

  /** Stand where another drawing of the same part stood, after the model was drawn again. */
  follow(before: CarriedPart, root: THREE.Object3D): void {
    this.spinning = before.spinning;
    this.pickedYaw = before.pickedYaw;
    this.arm = before.arm;
    this.both = before.both;
    this.group.visible = before.group.visible;
    this.restore = this.host.hide(this.partId);
    this.group.position.copy(before.group.position);
    this.group.quaternion.copy(before.group.quaternion);
    this.stands = before.stands;
    this.center.copy(before.center);
    root.add(this.group);
  }

  dispose(restoreStill: boolean): void {
    if (restoreStill && this.restore) {
      for (const back of this.restore) back();
      this.host.settled();
    }
    this.restore = null;
    this.group.removeFromParent();
    if (this.face) dropMeshes([this.face]);
    dropMeshes(this.meshes);
    // Its shapes belong to every copy of the file.
    for (const mesh of this.file) {
      mesh.removeFromParent();
      mesh.dispose();
    }
  }

  /** How hands take it when it is turned so, from the way it is drawn. */
  private grips(turned: THREE.Quaternion, along?: readonly [number, number]): { readonly grips: CarryGrips; readonly hands: Held } | null {
    const found = this.host.part(this.partId);
    if (!found) return null;
    const { definition, part: { values } } = found;
    const back = TURN.copy(turned).invert(), toPart = this.fromPart.clone().invert();
    const own = (way: THREE.Vector3): readonly [number, number, number] => point.copy(way).applyQuaternion(back).transformDirection(toPart).toArray();
    const grips = carryGrips(definition, values, { up: own(UP), ahead: own(AHEAD), both: this.both, ...(along ? { along } : {}), drawn: this.boxes(toPart) });
    if (!grips) return null;
    const hold = (grip: PartGrip | null): HandHold | null => grip && { grip: handGrip(grip, this.fromPart), frame: this.group, seconds: Infinity, carried: true };
    return { grips, hands: [hold(grips.left), hold(grips.right)] };
  }

  /** The box of each of its meshes, in the part's own frame, millimetres. */
  private boxes(toPart: THREE.Matrix4): GripBox[] {
    const box = new THREE.Box3(), matrix = new THREE.Matrix4();
    return this.meshes.map(({ geometry, matrix: at }) => {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const { min, max } = box.copy(geometry.boundingBox ?? box.makeEmpty()).applyMatrix4(matrix.multiplyMatrices(toPart, at));
      return { min: min.toArray(), max: max.toArray() };
    });
  }

  /** Where it goes while it is held, and what the hands have of it: the one arm that has it, or both. */
  private held(arm: -1 | 0 | 1): { readonly hands: Held; readonly nearM: number; readonly aside: number } {
    const taken = (this.taken ??= this.grips(new THREE.Quaternion().setFromAxisAngle(UP, -this.pickedYaw)));
    if (!taken) return { hands: [null, null], nearM: 0, aside: 0 };
    const { grips: { beside, box: { min, max } }, hands: [left, right] } = taken;
    /** How far it goes this way from its middle. */
    const reach = (way: THREE.Vector3) => {
      let most = 0;
      for (let i = 0; i < 8; i++) most = Math.max(most, point.set((i & 1 ? max : min)[0], (i & 2 ? max : min)[1], (i & 4 ? max : min)[2]).applyMatrix4(this.fromPart).dot(way));
      return most;
    };
    const across = rightOf(this.pickedYaw);
    const nearM = reach(new THREE.Vector3(across.z, 0, -across.x).negate());
    if (!arm) return { hands: [left, right], nearM, aside: beside ? Math.max(ASIDE_M, INNER_M + reach(across.negate())) : 0 };
    const one = beside || !left ? right ?? left : arm < 0 ? left : right;
    return { hands: arm < 0 ? [one, null] : [null, one], nearM, aside: arm * Math.max(ASIDE_M, INNER_M + reach(across.multiplyScalar(-arm))) };
  }
}
