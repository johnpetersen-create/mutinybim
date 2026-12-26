import * as THREE from "three";
import { fingerFrames, POSE_SIZE, thumbFrames, type HandPose } from "./walk-grip";
import { BONES, fingerBone, FINGERS, FOREARM, FOREARM_M, HAND_ZONES, handShape, PALM, THUMB, THUMB_BONE, UPPER_ARM, UPPER_ARM_M } from "./walk-hand-shape";

/** The colours of the hands a walker sees: their own avatar's. */
export interface HandColors {
  readonly hand: THREE.Color;
  readonly sleeve: THREE.Color;
}

/** Bones move only when a pose changes, so a frame with resting hands uploads nothing. */
class RestingSkeleton extends THREE.Skeleton {
  changed = true;
  override update(): void {
    if (!this.changed) return;
    this.changed = false;
    super.update();
  }
}

/** A wrist bends this far and no further. */
export const MAX_WRIST_BEND = THREE.MathUtils.degToRad(48);
const position = new THREE.Vector3();
const fingers = new THREE.Vector3();
const thumbward = new THREE.Vector3();
const back = new THREE.Vector3();
const along = new THREE.Vector3();
const elbow = new THREE.Vector3();
const pole = new THREE.Vector3();
const across = new THREE.Vector3();
const before = new THREE.Vector3();
const bend = new THREE.Quaternion();
const drawn = new THREE.Vector3();
const local = new THREE.Matrix4();
const triple = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()] as const;

/**
 * Which way a relaxed forearm points with the wrist at `at`: its elbow low and
 * out to the side, whatever the hand holds. Answers how long the forearm is.
 */
export function relaxedForearm(result: THREE.Vector3, at: THREE.Vector3, shoulder: THREE.Vector3, side: 1 | -1): number {
  result.subVectors(at, shoulder);
  const distance = Math.max(result.length(), 1e-4);
  result.divideScalar(distance);
  const forearm = Math.max(FOREARM_M, (distance * FOREARM_M) / (FOREARM_M + UPPER_ARM_M));
  const upper = Math.max(UPPER_ARM_M, distance - forearm);
  const toElbow = THREE.MathUtils.clamp((distance * distance + upper * upper - forearm * forearm) / (2 * distance), -upper, upper);
  pole.set(side * 0.85, -0.7, 0.1).addScaledVector(result, -pole.dot(result)).normalize();
  elbow.copy(shoulder).addScaledVector(result, toElbow).addScaledVector(pole, Math.sqrt(Math.max(0, upper * upper - toElbow * toElbow)));
  result.subVectors(at, elbow).normalize();
  return forearm;
}

/** The same turn and place on the other hand: mirrored across X. */
function mirror(m: THREE.Matrix4): THREE.Matrix4 {
  const e = m.elements;
  e[1] = -e[1];
  e[2] = -e[2];
  e[4] = -e[4];
  e[8] = -e[8];
  e[12] = -e[12];
  return m;
}

/** One arm's bones, posed in the camera's space. */
export class HandBones {
  readonly bones = Array.from({ length: BONES }, () => new THREE.Bone());

  /** `side` is 1 for the right hand and -1 for the left. */
  constructor(readonly side: 1 | -1) {
    for (const bone of this.bones) bone.matrixAutoUpdate = bone.matrixWorldAutoUpdate = false;
  }

  matrix(bone: number): THREE.Matrix4 {
    const found = this.bones[bone];
    if (!found) throw new Error(`A hand has no bone ${bone}`);
    return found.matrixWorld;
  }

  /**
   * Put the wrist at `at`, turned `turn`, with the fingers in `pose`. The arm
   * runs back to the shoulder: bent at the elbow when the hand is near, and
   * lengthened when it is further off than an arm reaches.
   */
  pose(at: THREE.Vector3, turn: THREE.Quaternion, pose: HandPose, shoulder: THREE.Vector3): void {
    const palm = this.matrix(PALM).makeRotationFromQuaternion(turn).setPosition(at);
    for (const [i, finger] of FINGERS.entries()) {
      fingerFrames(finger, pose, 4 * i, triple);
      this.attach(palm, fingerBone(i));
    }
    thumbFrames(pose, triple);
    this.attach(palm, THUMB_BONE);
    this.reachBack(palm, at, shoulder);
  }

  private attach(palm: THREE.Matrix4, first: number): void {
    for (const [i, frame] of triple.entries()) {
      if (this.side < 0) mirror(frame);
      this.matrix(first + i).multiplyMatrices(palm, frame);
    }
  }

  private reachBack(palm: THREE.Matrix4, at: THREE.Vector3, shoulder: THREE.Vector3): void {
    palm.extractBasis(thumbward, fingers, back);
    const forearm = relaxedForearm(along, at, shoulder, this.side);
    // A wrist only bends so far. Past that the elbow comes round instead.
    const bent = along.angleTo(fingers);
    if (bent > MAX_WRIST_BEND) along.lerp(fingers, 1 - MAX_WRIST_BEND / bent).normalize();
    elbow.copy(at).addScaledVector(along, -forearm);
    across.crossVectors(along, back);
    if (across.lengthSq() < 1e-6) across.copy(thumbward);
    this.limb(FOREARM, at, along, forearm / FOREARM_M);
    before.copy(along);
    const length = along.subVectors(elbow, shoulder).length();
    along.divideScalar(Math.max(length, 1e-4));
    // The elbow only bends. Were the upper arm rolled on its own, the sleeve would wring there.
    across.applyQuaternion(bend.setFromUnitVectors(before, along));
    this.limb(UPPER_ARM, elbow, along, length / UPPER_ARM_M);
  }

  /** A bone from its far end `at` back along `direction`, its width lying along `across`. */
  private limb(bone: number, at: THREE.Vector3, direction: THREE.Vector3, stretch: number): void {
    position.copy(across).addScaledVector(direction, -across.dot(direction)).normalize();
    pole.crossVectors(position, direction);
    this.matrix(bone).makeBasis(position, drawn.copy(direction).multiplyScalar(stretch), pole).setPosition(at);
  }

  /** Shrink everything toward the eye. The picture stays the same, and it draws in front of whatever is behind. */
  scale(x: number, y: number, z: number): void {
    local.makeScale(x, y, z);
    for (const bone of this.bones) bone.matrixWorld.premultiply(local);
  }
}

/** Both hands as one mesh and one draw. It stands in the camera's space, casts no shadow and takes no pick. */
export class HandMesh {
  readonly mesh: THREE.SkinnedMesh<THREE.BufferGeometry, THREE.MeshMatcapMaterial>;
  readonly hands = [new HandBones(-1), new HandBones(1)] as const;
  private readonly skeleton: RestingSkeleton;

  constructor() {
    const shape = handShape();
    const count = shape.zone.length;
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(count * 6), normals = new Float32Array(count * 6);
    const skinIndex = new Uint16Array(count * 8), skinWeight = new Float32Array(count * 8);
    const index = new Uint32Array(shape.index.length * 2);
    for (const [h, sign] of [-1, 1].entries()) {
      for (let i = 0; i < count * 3; i++) {
        const flip = i % 3 === 0 ? sign : 1;
        positions[h * count * 3 + i] = (shape.position[i] ?? 0) * flip;
        normals[h * count * 3 + i] = (shape.normal[i] ?? 0) * flip;
      }
      for (let i = 0; i < count * 4; i++) {
        skinIndex[h * count * 4 + i] = (shape.skinIndex[i] ?? 0) + h * BONES;
        skinWeight[h * count * 4 + i] = shape.skinWeight[i] ?? 0;
      }
      for (let i = 0; i < shape.index.length; i += 3) {
        const at = h * shape.index.length + i;
        index[at] = (shape.index[i] ?? 0) + h * count;
        index[at + 1] = (shape.index[i + (sign > 0 ? 1 : 2)] ?? 0) + h * count;
        index[at + 2] = (shape.index[i + (sign > 0 ? 2 : 1)] ?? 0) + h * count;
      }
    }
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute("skinIndex", new THREE.BufferAttribute(skinIndex, 4));
    geometry.setAttribute("skinWeight", new THREE.BufferAttribute(skinWeight, 4));
    geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(count * 6), 3));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshMatcapMaterial({ matcap: softLight(), vertexColors: true, toneMapped: false, fog: false }));
    this.mesh.frustumCulled = false;
    this.mesh.raycast = () => {};
    this.mesh.userData.nonPickable = true;
    this.mesh.bindMode = THREE.DetachedBindMode;
    this.skeleton = new RestingSkeleton(this.hands.flatMap((hand) => hand.bones), this.bind());
    this.mesh.bind(this.skeleton, new THREE.Matrix4());
  }

  /** The bones as the hand was drawn: fingers fanned, the arm straight back. */
  private bind(): THREE.Matrix4[] {
    const fanned = new Float32Array(POSE_SIZE);
    FINGERS.forEach((finger, i) => { fanned[4 * i] = finger.fan; });
    fanned[16] = THUMB.fan;
    fanned[17] = THUMB.forward;
    for (const hand of this.hands) hand.pose(new THREE.Vector3(), new THREE.Quaternion(), fanned, new THREE.Vector3(0, -FOREARM_M - UPPER_ARM_M, 0));
    return this.hands.flatMap((hand) => hand.bones.map((bone) => bone.matrixWorld.clone().invert()));
  }

  /** The bones moved: send them to the next draw. */
  moved(): void {
    this.skeleton.changed = true;
  }

  /** Colour each zone, in the order of HAND_ZONES. */
  tint(zones: readonly THREE.Color[]): void {
    const { zone, palm, shade } = handShape();
    const color = this.mesh.geometry.getAttribute("color");
    for (let i = 0; i < color.count; i++) {
      const at = i % zone.length;
      const tint = zones[zone[at] ?? 0];
      const light = (shade[at] ?? 1) * (1 - 0.24 * (palm[at] ?? 0));
      if (tint) color.setXYZ(i, tint.r * light, tint.g * light, tint.b * light);
    }
    color.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.matcap?.dispose();
    this.mesh.material.dispose();
    this.skeleton.dispose();
  }
}

/** Fabric, panel, ink, seam, rubber, silver, neon trim, sleeve, and the stripe down it: the order of HAND_ZONES. */
const GLOVE = [0x087785, 0x20b2ba, 0x142235, 0x394f63, 0x263749, 0xc3d6dc, 0xd8f44a, 0x087785, 0x20b2ba] as const;
/** How light each zone is beside an avatar's colour, so the glove keeps its seams and plates in any of them. */
const SHADE = [1, 1.15, 0.6, 0.8, 0.72, 1.35, 1.5, 1, 1.15] as const;

/** A walker's own gloves: their accent on the plates and stripe, over a dark fabric of the same hue. Teal without one. */
export function gloveColors(accent?: THREE.Color): readonly THREE.Color[] {
  return GLOVE.map((hex, zone) => {
    if (!accent) return new THREE.Color(hex);
    if (zone === HAND_ZONES.panel || zone === HAND_ZONES.stripe) return accent.clone();
    return zone === HAND_ZONES.fabric || zone === HAND_ZONES.sleeve ? accent.clone().multiplyScalar(0.42) : new THREE.Color(hex);
  });
}

/** An avatar's hands, all of one colour, and its sleeve. */
export function avatarColors({ hand, sleeve }: HandColors): readonly THREE.Color[] {
  return SHADE.map((shade, zone) => (zone === HAND_ZONES.sleeve || zone === HAND_ZONES.stripe ? sleeve : hand).clone().multiplyScalar(shade));
}

/** Soft light from over the walker's left shoulder, as a picture of a lit ball. The hands then read the same in any view style, by day or night. */
function softLight(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  const n = new THREE.Vector3();
  const key = new THREE.Vector3(-0.42, 0.74, 0.53).normalize();
  for (let i = 0; i < size * size; i++) {
    const x = ((i % size) + 0.5) / size * 2 - 1, y = (Math.floor(i / size) + 0.5) / size * 2 - 1;
    const r = Math.min(Math.hypot(x, y), 1);
    n.set(x, y, Math.sqrt(Math.max(0, 1 - r * r)));
    const lit = Math.max(0, n.dot(key) * 0.62 + 0.38);
    const light = 0.37 + 0.66 * lit ** 1.25 + 0.05 * Math.max(0, n.dot(key)) ** 24 - 0.1 * r ** 6;
    // A little cooler in shadow, as under a sky.
    data[i * 4] = 255 * Math.min(1, light);
    data[i * 4 + 1] = 255 * Math.min(1, light * 0.99 + 0.006);
    data[i * 4 + 2] = 255 * Math.min(1, light * 0.96 + 0.03);
    data[i * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
