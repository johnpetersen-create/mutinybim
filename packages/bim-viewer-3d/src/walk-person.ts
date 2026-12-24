import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { DEFAULT_WALKER_BODY } from "@permitzip/bim-kernel";
import type { Figure, FigureStep } from "./walk-figure";

/**
 * Whoever has not chosen an avatar: a person dressed for site, whose face is
 * their picture, or their initials. Local forward is -Z, like the walk camera.
 */

const STANDING_EYE_M = DEFAULT_WALKER_BODY.eyeHeightMm / 1000;
/** How far the eyes come down in a full crouch (`DEFAULT_GAME_WALK_CONFIG`). */
const CROUCH_DROP_M = 0.5;
const HIP_M = 0.93;
const THIGH_M = 0.43;
const SHIN_M = 0.42;
const FACE_PX = 256;
/** How far each joint turns to sit at a wheel, radians. */
const SIT = { thigh: 1.45, shin: -1.3, upperArm: 0.7, foreArm: 0.6 } as const;

const NAVY = 0x27364d;
const BOOT = 0x4a3526;
const SOLE = 0x1b1f24;
const SKIN = 0xd8b49a;
const SHIRT = 0x55657c;
const REFLECTIVE = 0xf1f4f2;

type Tone = number | "own";
type Joint = "torso" | "head" | "upperArm" | "foreArm" | "hand" | "thigh" | "shin" | "foot";
/** A joint's pieces in fixed colours, and those in the person's own. */
interface JointShape {
  readonly fixed: THREE.BufferGeometry | null;
  readonly own: THREE.BufferGeometry | null;
}
type PersonShapes = Readonly<Record<Joint, JointShape>>;

interface Placed {
  readonly geometry: THREE.BufferGeometry;
  readonly tone: Tone;
}

/** A primitive scaled, turned and moved into its joint's frame. */
function piece(geometry: THREE.BufferGeometry, tone: Tone, at: readonly [number, number, number], scale: readonly [number, number, number] = [1, 1, 1], tilt: readonly [number, number, number] = [0, 0, 0]): Placed {
  geometry.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(...at), new THREE.Quaternion().setFromEuler(new THREE.Euler(...tilt)), new THREE.Vector3(...scale)));
  return { geometry, tone };
}

function joined(pieces: readonly Placed[]): JointShape {
  const merge = (of: readonly Placed[]) => {
    if (of.length === 0) return null;
    const ready = of.map(({ geometry, tone }) => {
      const flat = geometry.index ? geometry.toNonIndexed() : geometry;
      flat.deleteAttribute("uv");
      const color = new THREE.Color(tone === "own" ? 0xffffff : tone);
      const count = flat.getAttribute("position").count;
      const colors = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) color.toArray(colors, i * 3);
      flat.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      return flat;
    });
    return mergeGeometries(ready);
  };
  return { fixed: merge(pieces.filter((p) => p.tone !== "own")), own: merge(pieces.filter((p) => p.tone === "own")) };
}

const ball = (r: number) => new THREE.SphereGeometry(r, 24, 16);
const limb = (r: number, length: number) => new THREE.CapsuleGeometry(r, length, 6, 16);
/** A tube of revolution through [radius, height] points. */
const turned = (points: readonly (readonly [number, number])[], from = 0, sweep = 2 * Math.PI) => new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), Math.max(3, Math.round((32 * sweep) / (2 * Math.PI))), from, sweep);

function makeShapes(): PersonShapes {
  const flat = [1, 1, 0.66] as const;
  // The vest, 4 mm proud of itself at each reflective band.
  const vest = [[0.165, 0.02], [0.188, 0.06], [0.194, 0.2], [0.212, 0.36], [0.212, 0.44], [0.185, 0.5], [0.13, 0.55], [0.07, 0.575]] as const;
  // Braces over both shoulders, front and back: strips of the vest, just proud of it.
  const brace = vest.filter(([, y]) => y > 0.3).map(([r, y]) => [r + 0.006, y] as const);
  const band = (y: number, r: number) => piece(turned([[r, y - 0.025], [r + 0.005, y - 0.022], [r + 0.005, y + 0.022], [r, y + 0.025]]), REFLECTIVE, [0, 0, 0], flat);
  return {
    // From the hips up.
    torso: joined([
      piece(limb(0.15, 0.06), NAVY, [0, 0.02, 0], [1.12, 0.85, 0.82]),
      piece(turned([[0.176, 0.015], [0.182, 0.02], [0.182, 0.055], [0.176, 0.06]]), SOLE, [0, 0, 0], flat),
      piece(new RoundedBoxGeometry(0.055, 0.04, 0.02, 2, 0.006), REFLECTIVE, [0, 0.038, -0.122]),
      piece(turned(vest), "own", [0, 0, 0], flat),
      band(0.15, 0.192),
      band(0.27, 0.203),
      ...[0.5, -0.5, Math.PI - 0.5, Math.PI + 0.5].map((turn) => piece(turned([[0.204, 0.28], ...brace], turn - 0.11, 0.22), REFLECTIVE, [0, 0, 0], flat)),
      piece(turned(vest.slice(1, -1).map(([r, y]) => [r + 0.007, y] as const), Math.PI - 0.022, 0.044), SOLE, [0, 0, 0], flat),
      piece(new RoundedBoxGeometry(0.07, 0.09, 0.02, 2, 0.008), SOLE, [0.1, 0.355, -0.131], [1, 1, 1], [0.05, 0, 0]),
      piece(new THREE.CylinderGeometry(0.052, 0.06, 0.1, 20), SKIN, [0, 0.6, 0.005]),
      piece(new THREE.TorusGeometry(0.062, 0.014, 10, 24), SHIRT, [0, 0.572, 0.005], [1, 1, 1], [Math.PI / 2, 0, 0]),
    ]),
    // From the neck up; the eyes are 0.105 above it.
    head: joined([
      piece(ball(0.115), SKIN, [0, 0.105, 0], [0.92, 1.14, 1]),
      ...[-1, 1].map((side) => piece(ball(0.026), SKIN, [side * 0.108, 0.1, 0.012], [0.45, 1.2, 0.8])),
      // A hard hat: crown, ridge, brim and peak.
      piece(new THREE.SphereGeometry(0.138, 32, 14, 0, 2 * Math.PI, 0, Math.PI / 2), "own", [0, 0.165, 0.004], [0.97, 0.86, 1.1]),
      piece(new THREE.TorusGeometry(0.139, 0.007, 8, 32), "own", [0, 0.168, 0.004], [0.97, 1.1, 1], [Math.PI / 2, 0, 0]),
      piece(new THREE.CylinderGeometry(0.128, 0.142, 0.012, 32, 1, false, Math.PI * 0.68, Math.PI * 0.64), "own", [0, 0.166, -0.05], [0.95, 1, 1.05], [0.1, 0, 0]),
      ...[-0.032, 0, 0.032].map((x) => piece(new THREE.TorusGeometry(0.122, 0.006, 8, 24, Math.PI * 0.8), "own", [x, 0.166, 0.004], [1.06, 0.98, 1], [0, Math.PI / 2, Math.PI * 0.1])),
      // Hair under it, at the back and sides.
      piece(new THREE.SphereGeometry(0.119, 28, 14, Math.PI / 2 - 1.45, 2.9, 0, Math.PI * 0.6), SOLE, [0, 0.105, 0.002], [0.93, 1.14, 1]),
    ]),
    upperArm: joined([
      piece(turned([[0.05, -0.065], [0.063, -0.06], [0.064, 0], [0.052, 0.036], [0.028, 0.054], [0, 0.06]]), "own", [0, 0, 0]),
      piece(turned([[0, -0.315], [0.034, -0.305], [0.044, -0.27], [0.05, -0.14], [0.056, 0], [0, 0.04]]), SHIRT, [0, 0, 0]),
    ]),
    foreArm: joined([
      piece(turned([[0.034, -0.21], [0.045, -0.06], [0.044, 0], [0.03, 0.036], [0, 0.045]]), SHIRT, [0, 0, 0]),
    ]),
    // A glove in the person's own colour, as they see their own hands (walk-hands.ts).
    hand: joined([
      piece(new THREE.CylinderGeometry(0.046, 0.042, 0.05, 16), "own", [0, 0.047, 0]),
      piece(new RoundedBoxGeometry(0.045, 0.1, 0.082, 3, 0.02), "own", [0, -0.018, 0]),
      piece(limb(0.014, 0.035), "own", [0, 0, -0.048], [1, 1, 1], [-0.5, 0, 0]),
    ]),
    thigh: joined([piece(turned([[0, -0.49], [0.045, -0.475], [0.061, -0.43], [0.066, -0.34], [0.084, -0.1], [0.088, 0], [0.06, 0.07], [0, 0.09]]), NAVY, [0, 0, 0], [1, 1, 1.05])]),
    shin: joined([
      piece(turned([[0.054, -0.33], [0.056, -0.24], [0.064, -0.11], [0.061, 0], [0.04, 0.045], [0, 0.06]]), NAVY, [0, 0, 0], [1, 1, 1.05]),
      piece(new THREE.CylinderGeometry(0.063, 0.06, 0.045, 20), REFLECTIVE, [0, -0.2, 0], [1, 1, 1.05]),
      piece(new THREE.CylinderGeometry(0.064, 0.06, 0.12, 20), BOOT, [0, -0.36, 0]),
    ]),
    foot: joined([
      piece(ball(0.06), BOOT, [0, 0.005, 0.005], [0.95, 0.85, 1.05]),
      piece(ball(0.062), BOOT, [0, -0.022, -0.1], [0.92, 0.72, 1.5]),
      piece(new RoundedBoxGeometry(0.112, 0.028, 0.27, 2, 0.012), SOLE, [0, -0.064, -0.065]),
    ]),
  };
}

// Everyone in the default figure shares one set of buffers, freed with the last of them.
let shapes: PersonShapes | null = null;
let people = 0;

function takeShapes(): PersonShapes {
  people++;
  return (shapes ??= makeShapes());
}

function leaveShapes(): void {
  if (--people > 0 || !shapes) return;
  for (const { fixed, own } of Object.values(shapes)) {
    fixed?.dispose();
    own?.dispose();
  }
  shapes = null;
}

/** At most two letters: the first of the first and last words. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = [words[0], words.length > 1 ? words.at(-1) : undefined].map((word) => Array.from(word ?? "")[0] ?? "");
  return first.join("").toUpperCase() || "?";
}

/** A round picture of the person for the front of the head. The picture is one the host already holds: nothing is fetched here. */
function faceOf(name: string, color: THREE.Color, picture: CanvasImageSource | undefined): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = FACE_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const mid = FACE_PX / 2;
  ctx.beginPath();
  ctx.arc(mid, mid, mid - 2, 0, 2 * Math.PI);
  ctx.clip();
  ctx.fillStyle = color.clone().lerp(new THREE.Color(0xffffff), 0.82).getStyle();
  ctx.fillRect(0, 0, FACE_PX, FACE_PX);
  if (picture) ctx.drawImage(picture, 0, 0, FACE_PX, FACE_PX);
  else {
    ctx.fillStyle = "#1b2636";
    ctx.font = `700 ${FACE_PX * 0.46}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(initialsOf(name), mid, mid + FACE_PX * 0.03, FACE_PX * 0.8);
  }
  ctx.lineWidth = FACE_PX * 0.05;
  ctx.strokeStyle = color.getStyle();
  ctx.stroke();
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  // A patch of the head's own oval, just outside it, from brow to chin.
  const wide = 1.5, tall = 1.3;
  const patch = new THREE.SphereGeometry(0.118, 20, 20, 1.5 * Math.PI - wide / 2, wide, Math.PI / 2 + 0.18 - tall / 2, tall);
  const face = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>(patch, new THREE.MeshBasicMaterial({ map, transparent: true, toneMapped: false }));
  face.position.set(0, 0.105, 0);
  face.scale.set(0.92, 1.14, 1);
  face.raycast = () => {};
  return face;
}

export interface Person {
  readonly name: string;
  readonly color: THREE.Color;
  readonly picture?: CanvasImageSource | undefined;
}

export class PersonFigure implements Figure {
  readonly root = new THREE.Group();
  readonly topM = 1.84;
  private readonly hips = new THREE.Group();
  private readonly head: THREE.Group;
  private readonly limbs: readonly { readonly side: number; readonly upperArm: THREE.Group; readonly foreArm: THREE.Group; readonly thigh: THREE.Group; readonly shin: THREE.Group; readonly foot: THREE.Group }[];
  private readonly fixed = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78 });
  private readonly own: THREE.MeshStandardMaterial;
  private readonly face: ReturnType<typeof faceOf>;
  private phase = 0;
  private clock = 0;
  private stride = 0;
  private air = 0;
  private sit = 0;

  constructor({ name, color, picture }: Person) {
    this.own = new THREE.MeshStandardMaterial({ color, vertexColors: true, roughness: 0.55 });
    const from = takeShapes();
    const joint = (parent: THREE.Object3D, shape: Joint, x: number, y: number, z = 0, ownName = "") => {
      const group = new THREE.Group();
      group.position.set(x, y, z);
      for (const [geometry, material] of [[from[shape].fixed, this.fixed], [from[shape].own, this.own]] as const) {
        if (!geometry) continue;
        const mesh = new THREE.Mesh(geometry, material);
        mesh.raycast = () => {};
        if (material === this.own) mesh.name = ownName;
        group.add(mesh);
      }
      parent.add(group);
      return group;
    };
    this.root.add(this.hips);
    this.hips.position.y = HIP_M;
    const torso = joint(this.hips, "torso", 0, 0, 0, "Vest");
    this.head = joint(torso, "head", 0, STANDING_EYE_M - HIP_M - 0.105);
    this.face = faceOf(name, color, picture);
    if (this.face) this.head.add(this.face);
    this.limbs = [-1, 1].map((side) => {
      const upperArm = joint(torso, "upperArm", side * 0.222, 0.462);
      const thigh = joint(this.hips, "thigh", side * 0.092, 0);
      const shin = joint(thigh, "shin", 0, -THIGH_M);
      const foreArm = joint(upperArm, "foreArm", 0, -0.27);
      joint(foreArm, "hand", 0, -0.262, 0, side > 0 ? "Right glove" : "Left glove");
      return { side, upperArm, foreArm, thigh, shin, foot: joint(shin, "foot", 0, -SHIN_M) };
    });
    this.step({ seconds: 0, movedM: 0, pitch: 0, eyeHeightM: STANDING_EYE_M, crouched: false, airborne: false, seated: false, reach: 0 });
  }

  step({ seconds, movedM, pitch, eyeHeightM, airborne, seated, reach }: FigureStep): void {
    const ease = 1 - Math.exp(-10 * seconds);
    const speed = seconds > 0 ? movedM / seconds : 0;
    this.clock += seconds;
    this.phase += movedM * 3.6;
    this.stride += ((airborne ? 0 : Math.min(1, speed / 2.6)) - this.stride) * ease;
    this.air += (Number(airborne) - this.air) * ease;
    this.sit += (Number(seated) - this.sit) * ease;
    const { stride, air, sit } = this;
    // The eyes say how far down a person is, so a walker from an older version crouches too.
    const crouch = THREE.MathUtils.clamp((STANDING_EYE_M - eyeHeightM) / CROUCH_DROP_M, 0, 1) * (1 - air);
    const breath = Math.sin(this.clock * 1.7);
    const bend = 1.32 * crouch;
    const drop = THIGH_M * (1 - Math.cos(bend)) + SHIN_M * (1 - Math.cos(bend * 0.62));
    this.hips.position.y = HIP_M - drop + Math.abs(Math.cos(this.phase)) * 0.028 * stride - 0.012 * stride;
    this.hips.rotation.x = -0.09 * stride - 0.35 * crouch - Math.min(0.5, speed * 0.07) * air;
    this.root.scale.y = THREE.MathUtils.clamp(eyeHeightM / (STANDING_EYE_M - CROUCH_DROP_M * crouch), 0.5, 1.2);
    this.head.rotation.x = pitch - this.hips.rotation.x;
    for (const { side, upperArm, foreArm, thigh, shin, foot } of this.limbs) {
      const swing = side * Math.sin(this.phase);
      const lift = Math.max(0, side * Math.cos(this.phase));
      thigh.rotation.x = (swing * 0.62 + 0.12) * stride + bend - this.hips.rotation.x + 0.35 * air * (side > 0 ? 1 : 0.2);
      shin.rotation.x = -(0.12 + lift * 0.95) * stride - bend * 1.62 - 0.6 * air;
      // Thighs along the seat, shins down, and both hands on the wheel.
      thigh.rotation.x += SIT.thigh * sit;
      shin.rotation.x += SIT.shin * sit;
      foot.rotation.x = -(thigh.rotation.x + shin.rotation.x + this.hips.rotation.x) * (1 - 0.4 * stride - 0.7 * air);
      upperArm.rotation.x = -swing * 0.5 * stride + 0.5 * crouch + 0.02 * breath;
      upperArm.rotation.z = side * (0.09 + 0.012 * breath + 0.75 * air);
      foreArm.rotation.x = 0.16 + 0.5 * stride + 0.8 * crouch + 0.25 * air;
      upperArm.rotation.x += SIT.upperArm * sit;
      foreArm.rotation.x += SIT.foreArm * sit;
      if (side < 0 || !reach) continue;
      // The right arm goes out along their gaze, however they lean.
      const out = Math.PI / 2 + THREE.MathUtils.clamp(pitch, -0.9, 0.8) - this.hips.rotation.x;
      upperArm.rotation.x = THREE.MathUtils.lerp(upperArm.rotation.x, out, reach);
      foreArm.rotation.x = THREE.MathUtils.lerp(foreArm.rotation.x, 0.05, reach);
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    this.fixed.dispose();
    this.own.dispose();
    this.face?.geometry.dispose();
    this.face?.material.map?.dispose();
    this.face?.material.dispose();
    leaveShapes();
  }
}
