import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { DEFAULT_WALKER_BODY, groundTouch, type GroundTouch } from "@permitzip/bim-kernel";
import type { WalkCrowd } from "./walk-crowd";
import type { Figure, FigureClimb, FigureHold, FigureStep } from "./walk-figure";
import { reachWith, type Limb } from "./walk-limb";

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

const SHOULDER = { x: 0.222, y: 0.462 } as const;
const UPPER_ARM_M = 0.27;
const FORE_ARM_M = 0.262;
/** From the wrist to the middle of a closed hand. */
const FIST_M = 0.02;
const ARM_M = UPPER_ARM_M + FORE_ARM_M + FIST_M;
/** Someone climbing keeps their middle this far from what they hold, and comes up at most this much for a high one. */
const HANG_M = 0.3;
const TIPTOE_M = 0.16;
/** Someone this much in the air or in a seat has no foot on the ground. */
const OFF_GROUND = 0.05;
/** At most how far over someone else leans to what their arms don't reach (radians). */
const LEAN = 0.6;
/** A hand is this long on its way to the next hold, and so is a foot (s). */
const HAND_OVER_SECONDS = 0.13;
/** How far above the ground they would stand on a foot takes and leaves its rung, and how much longer it stays with none to take. */
const FOOT_LOW_M = 0.08;
const FOOT_HIGH_M = 0.48;
const FOOT_STRETCH_M = 0.16;
/** Both feet on one rung are this close. */
const SAME_M = 0.1;
/** With nothing to say how far apart the rungs are, feet go this far at a time. */
const STEP_M = 0.2;
/** Where the round front and back edges of a sole are from its ankle: the middle of the rounding, up and forward (-z), and how round. */
const SOLE_EDGE = { y: -0.066, z: [-0.188, 0.058], radius: 0.012 } as const;
/** Half as wide as a sole, and how far out from the middle its leg is. */
const SOLE_HALF_M = 0.056;
const LEG_OUT_M = 0.092;
/** The ankle over whatever the ball of the foot stands on, and how far behind it. */
const ANKLE = { up: 0.085, back: 0.1 } as const;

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
      // The merge needs one index format. Only the rounded boxes lack an index.
      // Keep their face normals and the shared vertices of every curved piece.
      geometry.deleteAttribute("uv");
      const color = new THREE.Color(tone === "own" ? 0xffffff : tone);
      const count = geometry.getAttribute("position").count;
      if (!geometry.index) geometry.setIndex(Array.from({ length: count }, (_, i) => i));
      const colors = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) color.toArray(colors, i * 3);
      geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      return geometry;
    });
    return mergeGeometries(ready);
  };
  return { fixed: merge(pieces.filter((p) => p.tone !== "own")), own: merge(pieces.filter((p) => p.tone === "own")) };
}

function makeShapes(software: boolean): PersonShapes {
  // At software walk resolution a round limb spans only a few pixels. Keep
  // every piece, its placement and its colours, with fewer sides on curves.
  const ball = (r: number) => new THREE.SphereGeometry(r, software ? 10 : 24, software ? 6 : 16);
  const limb = (r: number, length: number) => new THREE.CapsuleGeometry(r, length, software ? 2 : 6, software ? 8 : 16);
  /** A tube of revolution through [radius, height] points. */
  const turned = (points: readonly (readonly [number, number])[], from = 0, sweep = 2 * Math.PI) => new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), Math.max(3, Math.round(((software ? 10 : 32) * sweep) / (2 * Math.PI))), from, sweep);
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
      piece(new RoundedBoxGeometry(0.055, 0.04, 0.02, software ? 1 : 2, 0.006), REFLECTIVE, [0, 0.038, -0.122]),
      piece(turned(vest), "own", [0, 0, 0], flat),
      band(0.15, 0.192),
      band(0.27, 0.203),
      ...[0.5, -0.5, Math.PI - 0.5, Math.PI + 0.5].map((turn) => piece(turned([[0.204, 0.28], ...brace], turn - 0.11, 0.22), REFLECTIVE, [0, 0, 0], flat)),
      piece(turned(vest.slice(1, -1).map(([r, y]) => [r + 0.007, y] as const), Math.PI - 0.022, 0.044), SOLE, [0, 0, 0], flat),
      piece(new RoundedBoxGeometry(0.07, 0.09, 0.02, software ? 1 : 2, 0.008), SOLE, [0.1, 0.355, -0.131], [1, 1, 1], [0.05, 0, 0]),
      piece(new THREE.CylinderGeometry(0.052, 0.06, 0.1, software ? 8 : 20), SKIN, [0, 0.6, 0.005]),
      piece(new THREE.TorusGeometry(0.062, 0.014, software ? 4 : 10, software ? 10 : 24), SHIRT, [0, 0.572, 0.005], [1, 1, 1], [Math.PI / 2, 0, 0]),
    ]),
    // From the neck up; the eyes are 0.105 above it.
    head: joined([
      piece(ball(0.115), SKIN, [0, 0.105, 0], [0.92, 1.14, 1]),
      ...[-1, 1].map((side) => piece(ball(0.026), SKIN, [side * 0.108, 0.1, 0.012], [0.45, 1.2, 0.8])),
      // A hard hat: crown, ridge, brim and peak.
      piece(new THREE.SphereGeometry(0.138, software ? 12 : 32, software ? 6 : 14, 0, 2 * Math.PI, 0, Math.PI / 2), "own", [0, 0.165, 0.004], [0.97, 0.86, 1.1]),
      piece(new THREE.TorusGeometry(0.139, 0.007, software ? 4 : 8, software ? 12 : 32), "own", [0, 0.168, 0.004], [0.97, 1.1, 1], [Math.PI / 2, 0, 0]),
      piece(new THREE.CylinderGeometry(0.128, 0.142, 0.012, software ? 12 : 32, 1, false, Math.PI * 0.68, Math.PI * 0.64), "own", [0, 0.166, -0.05], [0.95, 1, 1.05], [0.1, 0, 0]),
      ...[-0.032, 0, 0.032].map((x) => piece(new THREE.TorusGeometry(0.122, 0.006, software ? 4 : 8, software ? 10 : 24, Math.PI * 0.8), "own", [x, 0.166, 0.004], [1.06, 0.98, 1], [0, Math.PI / 2, Math.PI * 0.1])),
      // Hair under it, at the back and sides.
      piece(new THREE.SphereGeometry(0.119, software ? 12 : 28, software ? 6 : 14, Math.PI / 2 - 1.45, 2.9, 0, Math.PI * 0.6), SOLE, [0, 0.105, 0.002], [0.93, 1.14, 1]),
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
      piece(new THREE.CylinderGeometry(0.046, 0.042, 0.05, software ? 8 : 16), "own", [0, 0.047, 0]),
      piece(new RoundedBoxGeometry(0.045, 0.1, 0.082, software ? 1 : 3, 0.02), "own", [0, -0.018, 0]),
      piece(limb(0.014, 0.035), "own", [0, 0, -0.048], [1, 1, 1], [-0.5, 0, 0]),
    ]),
    thigh: joined([piece(turned([[0, -0.49], [0.045, -0.475], [0.061, -0.43], [0.066, -0.34], [0.084, -0.1], [0.088, 0], [0.06, 0.07], [0, 0.09]]), NAVY, [0, 0, 0], [1, 1, 1.05])]),
    shin: joined([
      piece(turned([[0.054, -0.33], [0.056, -0.24], [0.064, -0.11], [0.061, 0], [0.04, 0.045], [0, 0.06]]), NAVY, [0, 0, 0], [1, 1, 1.05]),
      piece(new THREE.CylinderGeometry(0.063, 0.06, 0.045, software ? 8 : 20), REFLECTIVE, [0, -0.2, 0], [1, 1, 1.05]),
      piece(new THREE.CylinderGeometry(0.064, 0.06, 0.12, software ? 8 : 20), BOOT, [0, -0.36, 0]),
    ]),
    foot: joined([
      piece(ball(0.06), BOOT, [0, 0.005, 0.005], [0.95, 0.85, 1.05]),
      piece(ball(0.062), BOOT, [0, -0.022, -0.1], [0.92, 0.72, 1.5]),
      piece(new RoundedBoxGeometry(0.112, 0.028, 0.27, software ? 1 : 2, 0.012), SOLE, [0, -0.064, -0.065]),
    ]),
  };
}

/** One set of buffers per detail level, freed with its last person. */
class PersonBuffers {
  private shapes: PersonShapes | null = null;
  private people = 0;
  constructor(readonly software: boolean) {}

  take(): PersonShapes {
    this.people++;
    return (this.shapes ??= makeShapes(this.software));
  }

  leave(): void {
    if (--this.people > 0 || !this.shapes) return;
    for (const { fixed, own } of Object.values(this.shapes)) {
      fixed?.dispose();
      own?.dispose();
    }
    this.shapes = null;
  }
}

const fullBuffers = new PersonBuffers(false);
const softwareBuffers = new PersonBuffers(true);

/** At most two letters: the first of the first and last words. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = [words[0], words.length > 1 ? words.at(-1) : undefined].map((word) => Array.from(word ?? "")[0] ?? "");
  return first.join("").toUpperCase() || "?";
}

/** A round picture of the person for the front of the head. The picture is one the host already holds: nothing is fetched here. */
function faceOf(name: string, color: THREE.Color, picture: CanvasImageSource | undefined, software: boolean): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null {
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
  const patch = new THREE.SphereGeometry(0.118, software ? 10 : 20, software ? 10 : 20, 1.5 * Math.PI - wide / 2, wide, Math.PI / 2 + 0.18 - tall / 2, tall);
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

/** What a foot stands on, or a hand holds, whichever way it faces. */
type Foothold = Pick<FigureHold, "at">;

/** Where a hand or a foot is that holds or stands on something: it goes from one hold to the next, and moves with the one it has. */
class Grasp {
  readonly at = new THREE.Vector3();
  private hold: Foothold | null = null;
  /** How far from the hold it set out. */
  private readonly off = new THREE.Vector3();
  private time = Infinity;
  /** 0 while it goes about its own business, 1 when it is where a hold puts it. */
  weight = 0;

  /** `own`: where it would be otherwise. */
  step(seconds: number, hold: Foothold | null, own: THREE.Vector3): void {
    if (hold && (this.weight === 0 || hold !== this.hold)) {
      this.off.copy(this.weight === 0 ? own : this.at).sub(hold.at);
      this.hold = hold;
      this.time = 0;
    }
    this.time += seconds;
    if (hold) this.at.copy(hold.at).addScaledVector(this.off, 1 - THREE.MathUtils.smoothstep(this.time, 0, HAND_OVER_SECONDS));
    this.weight = THREE.MathUtils.clamp(this.weight + (hold ? 1 : -1) * seconds / HAND_OVER_SECONDS, 0, 1);
  }
}

/** Where a foot goes next: it stays while it can, then takes the furthest rung in reach the other foot isn't on. Heights are the scene's. */
function footing(at: number, other: number, ground: number, rung: number, pitch: number, down: boolean): number {
  const low = ground + FOOT_LOW_M, high = ground + FOOT_HIGH_M;
  if (at >= low && at <= high) return at;
  const top = rung - Math.ceil((rung - high) / pitch) * pitch;
  const bottom = rung - Math.floor((rung - low) / pitch) * pitch;
  const way = down ? pitch : -pitch;
  for (let y = down ? bottom : top; y >= low && y <= high; y += way) if (!(Math.abs(y - other) < SAME_M)) return y;
  if (at >= low - FOOT_STRETCH_M && at <= high + FOOT_STRETCH_M) return at;
  return top >= low ? top : ground + (FOOT_LOW_M + FOOT_HIGH_M) / 2;
}

/** How far the shoulders go forward from over the hips for this arm to reach `at`, which is in the hips' frame. 0 when it does anyway. */
function leanTo(at: THREE.Vector3, side: number): number {
  const aside = at.x - side * SHOULDER.x;
  const far = Math.hypot(at.y, at.z);
  // The law of cosines, for the shoulder's way round the hips.
  const near = (aside * aside + far * far + SHOULDER.y * SHOULDER.y - ARM_M * ARM_M) / (2 * SHOULDER.y * far);
  return THREE.MathUtils.clamp(Math.atan2(-at.z, at.y) - Math.acos(THREE.MathUtils.clamp(near, -1, 1)), 0, LEAN);
}

const POINT = new THREE.Vector3();
const SPOT = new THREE.Vector3();
const POLE = new THREE.Vector3();
const LEVEL = new THREE.Quaternion();

export class PersonFigure implements Figure {
  readonly root = new THREE.Group();
  readonly topM = 1.84;
  readonly spread = { across: 0.58, along: 0.46, ahead: 0 } as const;
  touches: readonly GroundTouch[] = [];
  private readonly hips = new THREE.Group();
  private readonly head: THREE.Group;
  private readonly torso: THREE.Group;
  private readonly limbs: readonly { readonly side: number; readonly upperArm: THREE.Group; readonly foreArm: THREE.Group; readonly thigh: THREE.Group; readonly shin: THREE.Group; readonly foot: THREE.Group; readonly arm: Limb; readonly leg: Limb; readonly hand: Grasp; readonly step: Grasp }[];
  private readonly fixed = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78 });
  private readonly own: THREE.MeshStandardMaterial;
  private readonly leaveCrowd?: () => void;
  private readonly face: ReturnType<typeof faceOf>;
  private readonly buffers: PersonBuffers;
  private phase = 0;
  private clock = 0;
  private stride = 0;
  private air = 0;
  private sit = 0;
  private climbing = 0;
  /** Either hand is on something, or on its way back from it. */
  private holding = false;
  /** How far ahead of them what they climb is, and how far up they come for a high hold. */
  private ahead = HANG_M;
  private tiptoe = 0;
  /** How far over they lean to what they hold, radians. */
  private lean = 0;
  /** How far apart the rungs seem to be. */
  private pitch = Infinity;
  /** Where each foot stands, scene metres up. */
  private readonly stood: [number, number] = [NaN, NaN];
  private readonly stands: [Foothold, Foothold] = [{ at: new THREE.Vector3() }, { at: new THREE.Vector3() }];

  constructor({ name, color, picture }: Person, crowd?: WalkCrowd) {
    const pieces: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
    this.own = new THREE.MeshStandardMaterial({ color, vertexColors: true, roughness: 0.55 });
    this.buffers = crowd?.softwareGpu ? softwareBuffers : fullBuffers;
    const from = this.buffers.take();
    const joint = (parent: THREE.Object3D, shape: Joint, x: number, y: number, z = 0, ownName = "") => {
      const group = new THREE.Group();
      group.position.set(x, y, z);
      for (const [geometry, material] of [[from[shape].fixed, this.fixed], [from[shape].own, this.own]] as const) {
        if (!geometry) continue;
        const mesh = new THREE.Mesh(geometry, material);
        mesh.raycast = () => {};
        if (material === this.own || !from[shape].own) mesh.name = ownName;
        group.add(mesh);
        pieces.push(mesh);
      }
      parent.add(group);
      return group;
    };
    this.root.add(this.hips);
    this.hips.position.y = HIP_M;
    const torso = this.torso = joint(this.hips, "torso", 0, 0, 0, "Vest");
    this.head = joint(torso, "head", 0, STANDING_EYE_M - HIP_M - 0.105);
    this.face = faceOf(name, color, picture, this.buffers.software);
    if (this.face) this.head.add(this.face);
    this.limbs = [-1, 1].map((side) => {
      const upperArm = joint(torso, "upperArm", side * SHOULDER.x, SHOULDER.y);
      const thigh = joint(this.hips, "thigh", side * LEG_OUT_M, 0);
      const shin = joint(thigh, "shin", 0, -THIGH_M);
      const foreArm = joint(upperArm, "foreArm", 0, -UPPER_ARM_M);
      joint(foreArm, "hand", 0, -FORE_ARM_M, 0, side > 0 ? "Right glove" : "Left glove");
      return {
        side, upperArm, foreArm, thigh, shin, foot: joint(shin, "foot", 0, -SHIN_M, 0, side > 0 ? "Right boot" : "Left boot"),
        arm: { upper: upperArm, lower: foreArm, upperM: UPPER_ARM_M, lowerM: FORE_ARM_M + FIST_M, bends: 1 },
        leg: { upper: thigh, lower: shin, upperM: THIGH_M, lowerM: SHIN_M, bends: -1 },
        hand: new Grasp(), step: new Grasp(),
      };
    });
    this.leaveCrowd = crowd?.join(pieces, this.own);
    this.step({ seconds: 0, movedM: 0, pitch: 0, eyeHeightM: STANDING_EYE_M, crouched: false, airborne: false, seated: false, reach: 0 });
  }

  step({ seconds, movedM, pitch, eyeHeightM, airborne, seated, reach, holds, climb }: FigureStep): void {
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
      if (this.climbing > 0 || this.holding) for (const joint of [upperArm, foreArm, thigh, shin, foot]) joint.rotation.set(0, 0, 0);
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
    // Whichever foot is lower stays on the ground.
    this.hips.position.y += (this.standing() - this.hips.position.y) * (1 - air) * (1 - sit) * (1 - this.climbing);
    const free = air > OFF_GROUND || sit > OFF_GROUND || climb !== undefined || this.climbing > 0;
    this.touches = free ? [] : this.limbs.flatMap((leg) => this.soleOf(leg) ?? []);
    if (climb || this.climbing > 0) this.hang(seconds, climb, holds);
    if (holds || this.holding) this.hold(seconds, holds, pitch);
  }

  /** How high the hips are when the lower sole is on the ground. */
  private standing(): number {
    let lowest = 0;
    for (const leg of this.limbs) for (const [, y] of this.edges(leg)) lowest = Math.min(lowest, y);
    return -lowest;
  }

  /** The front and the back edge of a sole: how far behind the hips and how high over them. */
  private edges({ thigh, shin, foot }: Record<"thigh" | "shin" | "foot", THREE.Object3D>): [z: number, y: number][] {
    const upper = this.hips.rotation.x + thigh.rotation.x;
    const lower = upper + shin.rotation.x;
    const sole = lower + foot.rotation.x;
    const [cos, sin] = [Math.cos(sole), Math.sin(sole)];
    const up = -THIGH_M * Math.cos(upper) - SHIN_M * Math.cos(lower);
    const back = -THIGH_M * Math.sin(upper) - SHIN_M * Math.sin(lower);
    return SOLE_EDGE.z.map((z) => [back + SOLE_EDGE.y * sin + z * cos, up + SOLE_EDGE.y * cos - z * sin - SOLE_EDGE.radius]);
  }

  private soleOf(leg: Record<"thigh" | "shin" | "foot", THREE.Object3D> & { readonly side: number }): GroundTouch | null {
    const corners = this.edges(leg).flatMap(([z, y]) => [-1, 1].map((edge) => [leg.side * LEG_OUT_M + edge * SOLE_HALF_M, z, (y + this.hips.position.y) * 1000] as const));
    return groundTouch(corners);
  }

  /** Each hand on what it holds, over the pose of the moment. Only someone who holds something pays for it. */
  private hold(seconds: number, holds: FigureStep["holds"], pitch: number): void {
    const { torso, hips } = this;
    // A climber's whole body comes closer (`hang`).
    let over = 0;
    if (holds && this.climbing === 0) for (const [i, { side }] of this.limbs.entries()) {
      const hold = holds[i];
      if (hold) over = Math.max(over, leanTo(hips.worldToLocal(SPOT.copy(hold.at)), side));
    }
    this.lean += (over - this.lean) * (1 - Math.exp(-10 * seconds));
    torso.rotation.x = -this.lean;
    this.head.rotation.x = pitch - hips.rotation.x + this.lean;
    this.holding = this.lean > 1e-3;
    for (const [i, { side, arm, hand }] of this.limbs.entries()) {
      arm.lower.localToWorld(POINT.set(0, -arm.lowerM, 0));
      hand.step(seconds, holds?.[i] ?? null, POINT);
      if (hand.weight === 0) continue;
      this.holding = true;
      reachWith(arm, torso.worldToLocal(SPOT.copy(hand.at)), POLE.set(side * 0.7, -1, 0.25), hand.weight);
    }
  }

  /** Close to what they climb with both feet under them, over the pose of the moment. Only someone climbing pays for it. */
  private hang(seconds: number, climb: FigureClimb | undefined, holds: FigureStep["holds"]): void {
    const { root, hips, limbs, stood, stands } = this;
    this.climbing = THREE.MathUtils.clamp(this.climbing + (climb ? 1 : -1) * seconds / HAND_OVER_SECONDS, 0, 1);
    const ease = 1 - Math.exp(-14 * seconds);
    const [left, right] = (climb && holds)?.map((hold) => hold?.at) ?? [];
    const held = [left, right].filter((hand) => hand !== undefined);
    let high = 0;
    if (held.length > 0) {
      let ahead = 0;
      for (const hand of held) ahead -= root.worldToLocal(POINT.copy(hand)).z / held.length;
      this.ahead = THREE.MathUtils.clamp(ahead, HANG_M, 0.8);
      const level = Math.sqrt(ARM_M * ARM_M - HANG_M * HANG_M);
      for (const hand of held) high = Math.max(high, root.worldToLocal(POINT.copy(hand)).y - hips.position.y - SHOULDER.y - level);
    }
    this.tiptoe += (Math.min(TIPTOE_M, high) - this.tiptoe) * ease;
    hips.position.y += this.tiptoe * this.climbing;
    hips.position.z = -(this.ahead - HANG_M) * this.climbing;
    // Rungs go on below the hands as far apart as the hands were at their closest.
    const apart = left && right ? Math.abs(left.y - right.y) : 0;
    if (apart > 0.15) this.pitch = Math.min(this.pitch, apart);
    const rung = (left ?? right)?.y ?? 0;
    const down = climb !== undefined && climb.risenM < 0;
    const feet = root.getWorldPosition(POINT).y;
    for (const [i, { side, leg, foot, step }] of limbs.entries()) {
      const next = climb ? footing(stood[i] ?? NaN, stood[1 - i] ?? NaN, feet, rung, Number.isFinite(this.pitch) ? this.pitch : STEP_M, down) : NaN;
      if (climb && next !== stood[i]) stands[i] = { at: new THREE.Vector3() };
      stood[i] = next;
      const under = (climb && stands[i]) || null;
      if (under) root.localToWorld(under.at.set(side * 0.11, next - feet + ANKLE.up, ANKLE.back - this.ahead));
      leg.lower.localToWorld(POINT.set(0, -leg.lowerM, 0));
      step.step(seconds, under, POINT);
      if (step.weight === 0) continue;
      reachWith(leg, hips.worldToLocal(SPOT.copy(step.at)), POLE.set(side, 0.2, -0.5), step.weight);
      // Its sole stays level.
      LEVEL.copy(hips.quaternion).multiply(leg.upper.quaternion).multiply(leg.lower.quaternion).invert();
      foot.quaternion.slerp(LEVEL, step.weight);
    }
    if (this.climbing > 0) return;
    stood.fill(NaN);
    this.pitch = Infinity;
    hips.position.z = 0;
  }

  dispose(): void {
    this.root.removeFromParent();
    this.leaveCrowd?.();
    this.fixed.dispose();
    this.own.dispose();
    this.face?.geometry.dispose();
    this.face?.material.map?.dispose();
    this.face?.material.dispose();
    this.buffers.leave();
  }
}
