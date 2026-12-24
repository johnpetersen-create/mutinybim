import * as THREE from "three";
import { walkerAccent } from "./walk-colors";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

type Gesture = "door" | "press";
const { smoothstep, lerp, clamp } = THREE.MathUtils;
const DEPTH = 0.18;
/** A 0.19 m hand over the rig's 0.4 half screen heights: its true size at 1 m, before the lens. */
const HAND_HALF_HEIGHTS = 0.475;
const ink = 0x142235, seam = 0x394f63;
const rubber = 0x263749, silver = 0xc3d6dc, reflective = 0xd8f44a;

function joint(parent: THREE.Object3D, x = 0, y = 0, z = 0) {
  const node = new THREE.Object3D();
  node.position.set(x, y, z);
  parent.add(node);
  return node;
}

// A small skeletal rig drives instances of one bevelled block. Rig coordinates are
// in half screen heights, with +Y pointing along an extended finger and +Z toward the eye.
function glove(side: number, panel: number, fabric: number, add: (part: THREE.Object3D, tint: number) => void) {
  const root = new THREE.Object3D();
  const wrist = joint(root);
  const sleeve = joint(root);
  function pad(parent: THREE.Object3D, tint: number, x: number, y: number, z: number, w: number, h: number, d: number) {
    const part = joint(parent, side * x, y, z);
    part.scale.set(w, h, d);
    add(part, tint);
    return part;
  }

  pad(sleeve, fabric, 0, -0.52, 0, 0.183, 1.02, 0.17);
  pad(sleeve, panel, 0.058, -0.5, 0.074, 0.038, 0.98, 0.023);
  const cuff = joint(wrist);
  pad(cuff, ink, 0, -0.038, 0, 0.208, 0.108, 0.174);
  pad(cuff, seam, 0, -0.077, 0, 0.214, 0.026, 0.18);
  pad(cuff, reflective, 0, -0.048, 0, 0.213, 0.018, 0.178);
  pad(cuff, rubber, -0.027, -0.038, 0.088, 0.078, 0.061, 0.012);
  for (let i = -1; i <= 1; i++) {
    pad(cuff, silver, -0.027 + i * 0.017, -0.038, 0.095, 0.008, 0.028, 0.004).rotation.z = -side * 0.36;
  }

  pad(wrist, ink, 0, 0.105, 0, 0.21, 0.213, 0.102);
  pad(wrist, fabric, 0, 0.11, 0.026, 0.198, 0.197, 0.078);
  pad(wrist, panel, 0, 0.099, 0.057, 0.167, 0.114, 0.031);
  pad(wrist, seam, 0, 0.176, 0.054, 0.197, 0.055, 0.044);
  function digit(i: number, length: number) {
    const x = (i - 1.5) * 0.051;
    const y = i === 3 ? 0.182 : 0.197;
    const width = i === 3 ? 0.043 : 0.049;
    const knuckle = joint(wrist, side * x, y);
    pad(wrist, silver, x, 0.178, 0.072, width - 0.008, 0.038, 0.021);
    const middle = joint(knuckle, 0, length * 0.45);
    const tip = joint(middle, 0, length * 0.31);
    pad(knuckle, rubber, 0, length * 0.225, 0, width, length * 0.53, 0.065);
    pad(knuckle, fabric, 0, length * 0.23, 0.031, width * 0.85, length * 0.31, 0.016);
    pad(middle, ink, 0, length * 0.15, 0, width, length * 0.4, 0.059);
    pad(tip, seam, 0, length * 0.105, 0, width, length * 0.27, 0.057);
    return { knuckle, middle, tip, end: joint(tip, 0, length * 0.24) };
  }
  const fingers = [digit(0, 0.183), digit(1, 0.203), digit(2, 0.186), digit(3, 0.147)] as const;
  const thumb = joint(wrist, -side * 0.078, 0.052, -0.005);
  const thumbTip = joint(thumb, 0, 0.091);
  pad(thumb, fabric, 0, 0.041, 0, 0.075, 0.125, 0.084);
  pad(thumbTip, rubber, 0, 0.035, 0, 0.061, 0.092, 0.069);
  pad(thumbTip, seam, 0, 0.054, 0.028, 0.05, 0.045, 0.019);

  const contact = new THREE.Vector3();
  return (aspect: number, swing: number, bob: number, kind: Gesture, time: number, aim: THREE.Vector3, away: number) => {
    const door = kind === "door";
    const approach = smoothstep(time, 0, 0.26);
    const release = door ? smoothstep(time, 0.65, 0.95) : smoothstep(time, 0.36, 0.66);
    const reach = approach * (1 - release);
    const grasp = door ? smoothstep(time, 0.22, 0.35) * (1 - smoothstep(time, 0.51, 0.68)) : 0;
    const push = door ? smoothstep(time, 0.42, 0.65) : smoothstep(time, 0.26, 0.34);
    const turn = door ? smoothstep(time, 0.29, 0.42) * (1 - push) : 0;
    const size = Math.min(1, aspect * 1.5) * lerp(1, away, reach) * (1 - reach * (0.09 + push * (door ? 0.16 : 0.05)));
    wrist.scale.setScalar(size);
    wrist.rotation.set(-0.54 + 0.06 * swing, side * 0.35, side * (0.67 + swing * 0.06 + turn * 0.39), "ZXY");
    for (const [i, finger] of fingers.entries()) {
      const curl = lerp(0.38 + i * 0.08, door ? 0.06 + grasp : i === 0 ? 0 : 1, reach);
      finger.knuckle.rotation.z = side * (1.5 - i) * 0.078 * (1 - curl);
      finger.knuckle.rotation.x = -curl * 0.95;
      finger.middle.rotation.x = -curl * 1.52;
      finger.tip.rotation.x = -curl * 0.81;
    }
    thumb.rotation.z = side * (0.78 - 0.45 * grasp);
    thumb.rotation.x = -0.55 - 0.48 * grasp;
    thumbTip.rotation.z = -side * (0.52 + 0.77 * grasp);
    thumbTip.rotation.x = -0.32;
    wrist.position.set(0, 0, 0);
    // Solve the wrist from the actual posed contact point. Account for the
    // fingertip's depth so even off-centre presses land on the control.
    if (reach > 0) {
      if (door) {
        wrist.updateMatrix();
        contact.set(0, 0.165, -0.064).applyMatrix4(wrist.matrix);
      } else {
        fingers[0].end.getWorldPosition(contact);
      }
    }
    const factor = 1 - contact.z * DEPTH;
    const x = lerp(side * aspect * (0.765 + swing * 0.014), aim.x * aspect * factor - contact.x, reach);
    const y = lerp(-0.904 + swing * 0.026 + bob, aim.y * factor - contact.y - turn * 0.065, reach);
    wrist.position.set(x, y, 0);
    sleeve.position.copy(wrist.position);
    const dx = side * aspect * 0.93 - x;
    const dy = 1.28 + y;
    // Pull the elbow toward the camera so the sleeve widens in perspective.
    const length = Math.hypot(dx, dy);
    const elbowDepth = Math.min(length, 1.2);
    sleeve.rotation.set(-Math.atan2(elbowDepth, length), 0, Math.atan2(dx, dy), "ZXY");
    sleeve.scale.set(size, Math.hypot(length, elbowDepth), size);
    root.updateMatrixWorld(true);
  };
}

/** Local first-person gloves. One draw call, no lighting dependency and no model hits. */
export class WalkHands {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly parts: THREE.Object3D[] = [];
  private readonly hands: ReturnType<typeof glove>[];
  private readonly target = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();
  private kind: Gesture = "press";
  private elapsed = Infinity;
  private side = 0;
  private away = 1;
  private phase = 0;
  private gait = 0;

  constructor(scene: THREE.Scene, actorId?: string) {
    const accent = actorId ? walkerAccent(actorId) : undefined;
    const panel = accent?.getHex() ?? 0x20b2ba;
    const fabric = accent?.multiplyScalar(.42).getHex() ?? 0x087785;
    const colors: number[] = [];
    this.hands = [-1, 1].map(side => glove(side, panel, fabric, (part, tint) => {
      this.parts.push(part);
      colors.push(tint);
    }));
    const geo = new RoundedBoxGeometry(1, 1, 1, 1, 0.22);
    const normal = geo.getAttribute("normal");
    const shade = new THREE.BufferAttribute(new Float32Array(normal.count * 3), 3);
    for (let i = 0; i < normal.count; i++) {
      const light = 0.58 + 0.39 * normal.getZ(i) + 0.21 * normal.getY(i) - 0.1 * normal.getX(i);
      shade.setXYZ(i, light, light, light);
    }
    geo.setAttribute("color", shade);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, fog: false }), colors.length);
    const tint = new THREE.Color();
    colors.forEach((color, i) => this.mesh.setColorAt(i, tint.setHex(color)));
    this.group.name = "Walk hands";
    this.group.userData.nonPickable = this.mesh.userData.nonPickable = true;
    this.mesh.frustumCulled = false;
    this.mesh.raycast = () => {};
    this.group.add(this.mesh);
    scene.add(this.group);
  }

  reach(kind: Gesture, target: THREE.Vector3): void {
    this.target.copy(target);
    this.kind = kind;
    this.elapsed = 0;
    this.side = 0;
  }

  step(camera: THREE.PerspectiveCamera, dt: number, moving: boolean): void {
    camera.updateWorldMatrix(true, false);
    const depth = camera.near * 1.4;
    const height = depth / camera.projectionMatrix.elements[5];
    const aspect = camera.projectionMatrix.elements[5] / camera.projectionMatrix.elements[0];
    this.group.position.set(0, 0, -depth).applyMatrix4(camera.matrixWorld);
    camera.getWorldQuaternion(this.group.quaternion);
    this.group.scale.set(height, height, depth * DEPTH);
    this.elapsed += dt;
    if (this.elapsed < (this.kind === "door" ? 0.95 : 0.66)) {
      // A hand looks smaller the farther it reaches, down to the size it has on a handle two steps away.
      this.away = clamp(HAND_HALF_HEIGHTS * camera.projectionMatrix.elements[5] / Math.max(this.target.distanceTo(camera.position), 0.01), 0.4, 1);
      this.aim.copy(this.target).project(camera);
      if (!Number.isFinite(this.aim.lengthSq()) || Math.abs(this.aim.z) > 1) {
        this.elapsed = Infinity;
      } else {
        this.aim.x = clamp(this.aim.x, -0.94, 0.94);
        this.aim.y = clamp(this.aim.y, -0.92, 0.92);
        if (!this.side) this.side = this.aim.x < 0 ? -1 : 1;
      }
    }
    if (!Number.isFinite(this.elapsed)) this.aim.set(0, 0, 0);
    this.gait += (Number(moving) - this.gait) * (1 - Math.exp(-10 * dt));
    this.phase += this.gait * 8.6 * dt;
    const swing = Math.sin(this.phase) * this.gait;
    const bob = Math.cos(2 * this.phase) * this.gait * 0.012;
    for (const [i, hand] of this.hands.entries()) {
      const side = i ? 1 : -1;
      hand(aspect, side * swing, bob, this.kind, this.side === side ? this.elapsed : 0, this.aim, this.away);
    }
    this.parts.forEach((part, i) => this.mesh.setMatrixAt(i, part.matrixWorld));
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
