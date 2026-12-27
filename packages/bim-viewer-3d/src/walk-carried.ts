import * as THREE from "three";
import { CARRY_TRIGGER, partInteractions, resolveDim } from "@permitzip/bim-kernel";
import type { HandHold, Held } from "./walk-grip";
import { handGrip } from "./walk-hold";
import { dropMeshes, mounted, type WalkPlayHost } from "./walk-play";

/** Something no bigger than this lies on one hand (m). */
const ONE_HAND_M = 0.16;
/** A side lower than this is a rim: the hands go under it. So they do for what is wider than arms are apart. */
const RIM_M = 0.06;
const APART_M = 0.3;
/** What a walker holds begins this far in front of their eyes, and one hand holds a thing this far to its side. */
const AHEAD_M = 0.34;
const ASIDE_M = 0.2;
/** Its top is this far below their eyes, so they see what they hold and where they go. */
const BELOW_EYES_M = 0.3;
/** What lies on one hand is small enough to be held higher without being in the way. */
const SMALL_BELOW_EYES_M = 0.2;
const SAME_M = 0.002;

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
  /** The part's own frame, millimetres, to the group's. */
  private readonly fromPart = new THREE.Matrix4();
  private restore: readonly (() => void)[] | null = null;
  private pickedYaw = 0;
  private hold: { readonly hands: Held; readonly nearM: number; readonly aside: number } | null = null;
  readonly center = new THREE.Vector3();
  readonly size = new THREE.Vector3();

  constructor(private readonly host: WalkPlayHost, private readonly partId: string) {
    const part = host.part(partId)?.part;
    this.meshes = part ? host.solids(part).map((solid) => host.mesh(solid)) : [];
    const box = new THREE.Box3();
    for (const mesh of this.meshes) {
      mesh.castShadow = false;
      mesh.raycast = () => {};
      mesh.updateMatrixWorld(true);
      box.expandByObject(mesh);
    }
    const [first] = this.meshes;
    if (!part || !first || box.isEmpty()) return;
    box.getCenter(this.center);
    box.getSize(this.size);
    this.fromPart.makeTranslation(-this.center.x, -box.min.y, -this.center.z).multiply(first.matrixWorld).multiply(mounted(part));
    for (const mesh of this.meshes) {
      mesh.position.x -= this.center.x;
      mesh.position.y -= box.min.y;
      mesh.position.z -= this.center.z;
      mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  drawn(): boolean {
    return this.meshes.length > 0;
  }

  away(): boolean {
    return this.restore !== null;
  }

  /** Someone facing this way picks it up, so it keeps the way it lay before them. */
  lift(root: THREE.Object3D, yaw: number): void {
    this.pickedYaw = yaw - this.group.rotation.y;
    this.hold = null;
    if (this.restore || !this.drawn()) return;
    this.restore = this.host.hide(this.partId);
    root.add(this.group);
    this.host.settled();
  }

  put(x: number, y: number, z: number, yaw?: number): void {
    this.group.position.set(x, y, z);
    if (yaw !== undefined) this.group.rotation.y = yaw - this.pickedYaw;
    this.center.set(x, y + this.size.y / 2, z);
  }

  /** Bring it along in front of the walker. What each of their hands holds of it, the same until it is picked up again. */
  carry({ x, y, z, yaw, eyeHeight }: Eyes): Held {
    const { hands, nearM, aside } = (this.hold ??= this.held());
    const ahead = AHEAD_M + nearM;
    const right = rightOf(yaw).multiplyScalar(aside);
    this.put(x - Math.sin(yaw) * ahead + right.x, Math.max(y + 0.3, y + eyeHeight - (aside > 0 ? SMALL_BELOW_EYES_M : BELOW_EYES_M) - this.size.y), z - Math.cos(yaw) * ahead + right.z, yaw);
    return hands;
  }

  /** Stand where another drawing of the same part stood, after the model was drawn again. */
  follow(before: CarriedPart, root: THREE.Object3D): void {
    this.pickedYaw = before.pickedYaw;
    this.restore = this.host.hide(this.partId);
    this.group.position.copy(before.group.position);
    this.group.rotation.copy(before.group.rotation);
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
    dropMeshes(this.meshes);
  }

  /** How it is held: as its type says, or else as its shape suggests. It reads every corner once, when it is first held. */
  private held() {
    const right = rightOf(this.pickedYaw);
    const ahead = new THREE.Vector3(right.z, 0, -right.x);
    const point = new THREE.Vector3();
    const corners: { readonly side: number; readonly ahead: number; readonly up: number }[] = [];
    for (const { geometry, matrix } of this.meshes) {
      const at = geometry.getAttribute("position");
      for (let i = 0; i < at.count; i++) {
        point.fromBufferAttribute(at, i).applyMatrix4(matrix);
        corners.push({ side: point.dot(right), ahead: point.dot(ahead), up: point.y });
      }
    }
    const nearM = -corners.reduce((least, c) => Math.min(least, c.ahead), 0);
    const { x, y, z } = this.size;
    const small = Math.max(x, y, z) <= ONE_HAND_M;
    const said = this.said(right);
    if (said) return { hands: said, nearM, aside: small ? ASIDE_M : 0 };
    const grip = (side: number, forward: number, up: number, out: THREE.Vector3): HandHold => ({
      grip: { kind: "carry", at: right.clone().multiplyScalar(side).addScaledVector(ahead, forward).setY(up), out, along: ahead, radius: 0.01 },
      frame: this.group, seconds: Infinity,
    });
    const down = () => new THREE.Vector3(0, -1, 0);
    if (small) return { hands: [null, grip(0, 0, 0, down())] satisfies Held, nearM, aside: ASIDE_M };
    const hand = (to: -1 | 1): HandHold => {
      const far = corners.reduce((most, c) => Math.max(most, c.side * to), 0);
      const edge = corners.filter((c) => c.side * to > far - SAME_M);
      const [low, high] = edge.reduce(([a, b], { up }) => [Math.min(a, up), Math.max(b, up)], [Infinity, 0]);
      if (far > APART_M + 0.1 || high - low < RIM_M) return grip(to * Math.min(APART_M, Math.max(0.04, far - 0.04)), 0, low, down());
      return grip(to * far, edge.reduce((sum, c) => sum + c.ahead, 0) / edge.length, (low + high) / 2, right.clone().multiplyScalar(to));
    };
    return { hands: [hand(-1), hand(1)] satisfies Held, nearM, aside: 0 };
  }

  /** The type's own word on it: up to two interactions set off by carrying it, each with a grip. One alone is the right hand's. */
  private said(right: THREE.Vector3): Held | null {
    const found = this.host.part(this.partId);
    if (!found) return null;
    const { definition, part } = found;
    const [one, two] = partInteractions(definition).flatMap(({ trigger, grip }): HandHold[] => (trigger === CARRY_TRIGGER && grip
      ? [{ grip: handGrip(grip, this.fromPart, (dim) => resolveDim(definition, part.values, dim)), frame: this.group, seconds: Infinity }] : []));
    if (!one) return null;
    if (!two) return [null, one];
    return one.grip.at.dot(right) <= two.grip.at.dot(right) ? [one, two] : [two, one];
  }
}
