import * as THREE from "three";
import type { PartTypeDefinition } from "@permitzip/bim-kernel";
import { WALK_VIEW_KEY } from "@permitzip/bim-kernel/walk-keys";
import type { WalkInteraction } from "@permitzip/bim-sync";
import { POINT_REACH_M, type GameWalkController } from "./game-walk";
import type { WalkAvatars } from "./walk-avatars";
import { walkerAccent } from "./walk-colors";
import { Reach, type Figure } from "./walk-figure";
import { isTyping } from "./walk-keys";
import { PersonFigure } from "./walk-person";

/** Behind the eyes and above them, metres, for a standing adult. */
const BACK_M = 3.9;
const UP_M = 0.5;
/** With something close behind, the view climbs over it: these angles up are tried, the lowest with this much room wins. */
const RAISES = [0, 0.4, 0.8, 1.15] as const;
const ENOUGH_M = 2;
const RAISE_RATE = 5;
/** The view keeps this far off whatever is behind the walker. */
const CLEAR_M = 0.22;
/** Any nearer and the view would be inside their head, so it is their own eyes again. */
const NEAREST_M = 0.8;
/** Limit the collision search even for a very large vehicle. */
const FARTHEST_M = 32;
/** The view turns to keep what the walker aims at in its middle, no further than this. */
const AIM_M = 14;
/** The walker's head stays this near the middle, as a part of the way to the edge, so their body is in the picture too. */
const IN_FRAME = 0.6;
/** How quickly the view follows along the floor, up and down, and draws back out of a tight spot, per second. */
const FOLLOW_RATE = 13;
const RISE_RATE = 8;
const OUT_RATE = 5;
const AIM_RATE = 9;
/** How quickly the body turns the way it goes, and leans into the turn. */
const TURN_RATE = 12;
const LEAN_RATE = 9;
const LEAN = 0.011;
const MAX_LEAN = 0.16;
/** Slower than this along the floor they stand, and the body stays as it is while the view goes round it. */
const STANDING_MPS = 0.35;
/** Further than this in one frame is a jump to somewhere else, not a walk. */
const ELSEWHERE_M = 4;
const DRESS_AGAIN_SECONDS = 0.25;
/** The frame rests this long after the view and the body last moved, when their arms and legs have settled too. */
const SETTLE_SECONDS = 1;
const SHADOW_M = 0.42;
const SHADOW_FROM_M = 12;
const DOWN = new THREE.Vector3(0, -1, 0);
const UP = new THREE.Vector3(0, 1, 0);
/** As far from the middle as the dot goes, and how near its spot a surface may be without hiding it. */
const AIM_EDGE = 0.94;
const AIM_CLEAR_M = 0.05;
const LEVEL = new THREE.Quaternion();

const eased = (rate: number, seconds: number) => 1 - Math.exp(-rate * seconds);
const angle = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** Who the walk belongs to, for the colour and face others know them by. */
export interface WalkSelf {
  readonly id: string;
  readonly name: string;
}

/** Where in the drawn picture the walker aims: from its middle, -1 to 1 right and down. Not `seen` when that spot is outside the picture or behind something. */
export interface WalkAim {
  readonly x: number;
  readonly y: number;
  readonly seen: boolean;
}
const MIDDLE: WalkAim = { x: 0, y: 0, seen: true };

/** What someone at the wheel drives: how far round it reaches, and whether they stand to it. */
export interface Riding {
  readonly sizeM: number;
  readonly standing: boolean;
}

/** A soft round shadow, which also shows where a jump comes down. */
function shadow(): THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial> {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const far = Math.hypot((i % size) + 0.5 - size / 2, Math.floor(i / size) + 0.5 - size / 2) / (size / 2);
    data[i * 4 + 3] = 255 * (1 - THREE.MathUtils.smoothstep(far, 0.15, 1));
  }
  const map = new THREE.DataTexture(data, size, size);
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0, map, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2 }));
  mesh.raycast = () => {};
  return mesh;
}

/**
 * A walk seen from behind the walker, so they see themselves as others do.
 * Only the drawn frame moves: the walk, what is in reach and what is pointed
 * at all go on from the walker's own eyes. Where a wall leaves no room behind
 * them the view is their eyes again.
 */
export class WalkBehind {
  private on = false;
  /** What this person last chose. A view's own start never changes it. */
  private mine = false;
  private walking = false;
  private self: WalkSelf = { id: "you", name: "" };
  private figure: Figure | null = null;
  private wears: PartTypeDefinition | null = null;
  /** Gives up what they wear. It is kept for the whole walk, so they are themselves at once each time the view goes behind them. */
  private release: (() => void) | null = null;
  /** Seconds until what they wear, still loading, is tried again. */
  private again = Infinity;
  private readonly root = new THREE.Group();
  private readonly blob = shadow();
  private readonly listeners = new Set<(on: boolean) => void>();
  private readonly aims = new Set<(aim: WalkAim) => void>();
  private dot = MIDDLE;
  private readonly lessMotion = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

  /** Where the feet and the view were, and how the body stands. */
  private started = false;
  private readonly last = new THREE.Vector3();
  private readonly follow = new THREE.Vector3();
  private readonly spot = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly tip = new THREE.Quaternion();
  private readonly look = new THREE.Vector3();
  private readonly out = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private yaw = 0;
  private lean = 0;
  /** The part of the way out there is room for, and how far the view has climbed to find it. */
  private room = 1;
  private raise = 0;
  private aim = AIM_M;
  /** The view last drawn, and the seconds since it or the body moved. */
  private readonly drawnSpot = new THREE.Vector3();
  private readonly drawnTurn = new THREE.Quaternion();
  private drawnYaw = 0;
  private still = 0;
  private switched = false;
  private reach = new Reach();
  private used = -1;
  private reaching = false;

  /** The walker's eyes while the view is drawn from behind them. */
  private readonly eyes = new THREE.PerspectiveCamera();
  private away = false;

  constructor(private readonly avatars: WalkAvatars) {
    this.root.name = "Yourself";
    this.root.rotation.order = "YXZ";
    this.root.visible = this.blob.visible = false;
    avatars.group.add(this.root, this.blob);
  }

  private readonly key = (e: KeyboardEvent) => {
    if (e.code !== WALK_VIEW_KEY.code || e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    e.preventDefault();
    this.set(!this.on);
  };

  /** The walk began. A view that says how its walk starts decides for this walk only; otherwise it is seen the way this person last chose. */
  start(startBehind?: boolean): void {
    if (this.walking) return;
    this.show(startBehind ?? this.mine);
    this.walking = true;
    this.started = false;
    if (typeof window !== "undefined") window.addEventListener("keydown", this.key);
  }

  stop(): void {
    if (!this.walking) return;
    this.walking = false;
    if (typeof window !== "undefined") window.removeEventListener("keydown", this.key);
    this.undress();
    this.keep(null);
    this.show(this.mine);
  }

  /** The person chose. Later walks start this way too, unless their view says otherwise. */
  set(on: boolean): void {
    this.mine = on;
    this.show(on);
  }

  /** A saved view starts the camera at its destination and leaves the person's own preference alone. */
  recall(on: boolean): void {
    this.show(on);
    this.started = false;
  }

  private show(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    this.switched = true;
    this.started = false;
    if (!on) this.undress();
    for (const listener of this.listeners) listener(on);
  }

  isOn(): boolean {
    return this.on;
  }

  onChange(listener: (on: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Told where the walker aims, now and as it changes. */
  onAim(listener: (aim: WalkAim) => void): () => void {
    listener(this.dot);
    this.aims.add(listener);
    return () => this.aims.delete(listener);
  }

  private tellAim(next: WalkAim): void {
    // Suppress jitter while moving, but always finish a switch back to eye view at the exact center.
    if (next === this.dot) return;
    if (next !== MIDDLE && next.seen === this.dot.seen && Math.abs(next.x - this.dot.x) < 1e-3 && Math.abs(next.y - this.dot.y) < 1e-3) return;
    this.dot = next;
    for (const listener of this.aims) listener(next);
  }

  name(self: WalkSelf): void {
    if (self.id === this.self.id && self.name === this.self.name) return;
    this.self = self;
    this.undress();
  }

  /** The view is behind the walker now, so nothing is drawn as if from their eyes. */
  shown(): boolean {
    return this.root.visible;
  }

  /** Keep this type made, in place of the one before. */
  private keep(wears: PartTypeDefinition | null): void {
    if (wears === this.wears) return;
    const claim = wears && this.avatars.wardrobe.claim(wears);
    this.release?.();
    this.release = claim;
    this.wears = wears;
  }

  private undress(): void {
    this.figure?.dispose();
    this.figure = null;
    this.root.visible = this.blob.visible = false;
    this.tellAim(MIDDLE);
  }

  private dress(seconds: number): Figure {
    const { wardrobe } = this.avatars;
    const wears = wardrobe.wearable(this.avatars.worn());
    this.again -= seconds;
    if (this.figure && wears === this.wears && this.again > 0) return this.figure;
    this.keep(wears);
    const worn = wears && wardrobe.figure(wears);
    this.again = wears && !worn ? DRESS_AGAIN_SECONDS : Infinity;
    // Until what they put on is made they stay as they were, so they change once.
    if (this.figure && wears && !worn) return this.figure;
    const next = worn ?? new PersonFigure({ name: this.self.name, color: walkerAccent(this.self.id) });
    this.figure?.dispose();
    this.still = 0;
    this.switched = true;
    this.root.add(next.root);
    return (this.figure = next);
  }

  /** One frame, after the walk's own. `camera` is the walker's eyes. True when the picture changed. */
  step(seconds: number, walker: GameWalkController, camera: THREE.PerspectiveCamera, riding: Riding | null, using?: WalkInteraction): boolean {
    const pose = this.on && this.walking ? walker.pose() : null;
    const { switched } = this;
    this.switched = false;
    if (!pose || !(seconds > 0)) return switched;
    const eye = camera.position;
    const calm = this.lessMotion?.matches === true;
    // What they used before the view came round is not reached for again.
    if (!this.started) {
      this.reach = new Reach();
      this.used = using?.seq ?? -1;
    }
    if (!this.started || this.last.distanceTo(eye) > ELSEWHERE_M) {
      this.started = true;
      this.last.copy(eye);
      this.follow.copy(eye);
      this.yaw = pose.yaw;
      this.lean = 0;
      this.room = 0;
      this.raise = 0;
    }
    const dx = eye.x - this.last.x;
    const dz = eye.z - this.last.z;
    const movedM = Math.hypot(dx, dz);
    this.last.copy(eye);
    this.pose(seconds, walker, pose, riding, { dx, dz, movedM, calm }, using);

    // The view trails a run and a jump a little, which is what gives them weight.
    const along = calm ? 1 : eased(FOLLOW_RATE, seconds);
    this.follow.x += (eye.x - this.follow.x) * along;
    this.follow.z += (eye.z - this.follow.z) * along;
    this.follow.y += (eye.y - this.follow.y) * (calm ? 1 : eased(RISE_RATE, seconds));

    camera.getWorldDirection(this.look);
    // Small avatars still need room beyond the head. Keep a tall profile's camera local.
    const size = THREE.MathUtils.clamp(pose.eyeHeight / 1.65, 0.5, 2.5);
    const back = riding ? BACK_M + riding.sizeM * 1.1 : BACK_M * size;
    const up = riding ? UP_M + riding.sizeM * 0.28 : UP_M * size;
    this.side.set(Math.cos(pose.yaw), 0, -Math.sin(pose.yaw));
    /** How far out there is room, with the view this much higher. Leaves the way there in `out`. */
    const freeAt = (raise: number): { readonly far: number; readonly free: number } => {
      this.out.copy(this.look).multiplyScalar(-back).addScaledVector(UP, up).applyAxisAngle(this.side, -raise).add(this.follow).sub(eye);
      const far = Math.min(FARTHEST_M, this.out.length());
      if (far < 1e-6) return { far: 0, free: 0 };
      this.out.normalize();
      return { far, free: THREE.MathUtils.clamp(((walker.firstHit(this.out, far + CLEAR_M)?.distance ?? Infinity) - CLEAR_M) / far, 0, 1) };
    };
    let best = { raise: 0, room: -1 };
    for (const raise of RAISES) {
      const { far, free } = freeAt(raise);
      if (far * free > best.room + 0.3) best = { raise, room: far * free };
      if (best.room >= Math.min(ENOUGH_M, far)) break;
    }
    this.raise += (best.raise - this.raise) * (calm || this.room === 0 ? 1 : eased(RAISE_RATE, seconds));
    const { far, free } = freeAt(this.raise);
    // In at once, so no wall is ever between; out gently.
    this.room = free < this.room ? free : this.room + (free - this.room) * (calm ? 1 : eased(OUT_RATE, seconds));
    this.spot.copy(eye).addScaledVector(this.out, far * this.room);

    const ahead = walker.firstHit(this.look, AIM_M)?.distance ?? AIM_M;
    this.aim += (ahead - this.aim) * (calm ? 1 : eased(AIM_RATE, seconds));
    this.out.copy(eye).addScaledVector(this.look, this.aim);
    this.turn.setFromRotationMatrix(this.matrix.lookAt(this.spot, this.out, UP));
    // Climbing over something close behind would leave them under the picture, so the view tips down to keep them in it.
    if (far * this.room > NEAREST_M) {
      this.side.copy(this.out).sub(this.spot).normalize();
      this.out.copy(eye).sub(this.spot).normalize();
      const off = this.side.angleTo(this.out);
      const most = THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2) * IN_FRAME;
      if (off > most) {
        this.side.applyQuaternion(this.tip.setFromUnitVectors(this.side, this.out).slerp(LEVEL, most / off));
        this.turn.setFromRotationMatrix(this.matrix.lookAt(this.spot, this.side.add(this.spot), UP));
      }
    }

    const seen = far * this.room > NEAREST_M;
    this.root.visible = seen;
    this.shade(walker, pose, riding, size, seen);
    const moved = switched || this.reaching || movedM > 0 || this.spot.distanceToSquared(this.drawnSpot) > 1e-8
      || this.turn.angleTo(this.drawnTurn) > 1e-4 || Math.abs(angle(this.drawnYaw, this.yaw)) > 1e-4;
    this.drawnSpot.copy(this.spot);
    this.drawnTurn.copy(this.turn);
    this.drawnYaw = this.yaw;
    this.still = moved ? 0 : this.still + seconds;
    return this.still < SETTLE_SECONDS;
  }

  private pose(seconds: number, walker: GameWalkController, pose: NonNullable<ReturnType<GameWalkController["pose"]>>, riding: Riding | null, { dx, dz, movedM, calm }: { readonly dx: number; readonly dz: number; readonly movedM: number; readonly calm: boolean }, using?: WalkInteraction): void {
    const speed = movedM / seconds;
    if (using && using.seq !== this.used) this.reach.begin(using.kind);
    this.used = using?.seq ?? -1;
    const reach = this.reach.step(seconds);
    this.reaching = reach > 0;
    const facing = riding || walker.isClimbing() || reach > 0 ? pose.yaw : speed > STANDING_MPS ? Math.atan2(-dx, -dz) : this.yaw;
    const turned = angle(this.yaw, facing) * (riding ? 1 : eased(TURN_RATE, seconds));
    this.yaw += turned;
    const lean = riding || calm ? 0 : THREE.MathUtils.clamp((turned / seconds) * speed * LEAN, -MAX_LEAN, MAX_LEAN);
    this.lean += (lean - this.lean) * eased(LEAN_RATE, seconds);
    this.root.position.set(this.last.x, pose.y, this.last.z);
    this.root.rotation.set(0, this.yaw, this.lean);
    // Looking back over their shoulder they look level.
    const pitch = pose.pitch * Math.max(0, Math.cos(angle(this.yaw, pose.yaw)));
    this.dress(seconds).step({ seconds, movedM: riding ? 0 : movedM, pitch, eyeHeightM: pose.eyeHeight, crouched: pose.stance === "crouch", airborne: pose.stance === "air", seated: riding?.standing === false, reach });
  }

  private shade(walker: GameWalkController, pose: NonNullable<ReturnType<GameWalkController["pose"]>>, riding: Riding | null, size: number, seen: boolean): void {
    const floor = !seen || riding ? undefined : pose.stance === "air" ? walker.firstHit(DOWN, SHADOW_FROM_M)?.point.y : pose.y;
    this.blob.visible = floor !== undefined;
    if (floor === undefined) return;
    const high = Math.max(0, pose.y - floor);
    this.blob.position.set(this.last.x, floor + 0.012, this.last.z);
    this.blob.scale.setScalar(SHADOW_M * size * (1 + 0.12 * high));
    this.blob.material.opacity = 0.42 / (1 + 0.8 * high);
  }

  /** Draw this frame from behind them. `restore` gives the walk its eyes back. Without a walker nothing has moved, and the dot stays where it is. */
  place(camera: THREE.PerspectiveCamera, walker: GameWalkController | undefined, planes: readonly THREE.Plane[]): void {
    if (this.away) return;
    if (!this.root.visible) return this.tellAim(MIDDLE);
    const at = walker && (walker.aimedAt(planes) ?? camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(POINT_REACH_M).add(camera.position));
    this.away = true;
    this.eyes.position.copy(camera.position);
    this.eyes.quaternion.copy(camera.quaternion);
    this.eyes.updateMatrixWorld();
    camera.position.copy(this.spot);
    camera.quaternion.copy(this.turn);
    camera.updateMatrixWorld();
    if (!at) return;
    const way = at.clone().sub(this.spot);
    const ahead = way.dot(camera.getWorldDirection(new THREE.Vector3())) > 0;
    const { x, y } = ahead ? at.project(camera) : { x: 0, y: 1 };
    this.tellAim({
      x: THREE.MathUtils.clamp(x, -AIM_EDGE, AIM_EDGE),
      y: THREE.MathUtils.clamp(-y, -AIM_EDGE, AIM_EDGE),
      seen: Math.max(Math.abs(x), Math.abs(y)) < AIM_EDGE && !walker.firstHit(way, Math.max(0, way.length() - AIM_CLEAR_M), { near: camera.near, planes }),
    });
  }

  /** Where the walker sees from, whatever the frame is drawn from. */
  eyesOf<C extends THREE.Camera>(camera: C): C | THREE.PerspectiveCamera {
    return this.away ? this.eyes : camera;
  }

  restore(camera: THREE.PerspectiveCamera): void {
    if (!this.away) return;
    this.away = false;
    camera.position.copy(this.eyes.position);
    camera.quaternion.copy(this.eyes.quaternion);
    camera.updateMatrixWorld();
  }

  dispose(): void {
    this.stop();
    this.listeners.clear();
    this.aims.clear();
    this.root.removeFromParent();
    this.blob.removeFromParent();
    this.blob.geometry.dispose();
    this.blob.material.map?.dispose();
    this.blob.material.dispose();
  }
}
