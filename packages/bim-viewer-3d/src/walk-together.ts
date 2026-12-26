import * as THREE from "three";
import { MAX_WALK_STATES, WALKER_GONE_MS, type WalkInteraction, type WalkPoint, type WalkRoundMessage, type WalkState } from "@permitzip/bim-sync";
import { heardFrom, type Heard, type HearingRange, type Point3, type SoundListener } from "@permitzip/bim-kernel";
import { MM, sceneToKernel } from "./coords";
import { walkerAccent } from "./walk-colors";
import type { GameWalkController } from "./game-walk";
import type { Wardrobe } from "./walk-avatars";
import type { Figure } from "./walk-figure";
import type { WalkPerson } from "./walk-play";
import { PersonFigure } from "./walk-person";

export type { WalkInteraction };
export type WalkPose = Omit<NonNullable<ReturnType<GameWalkController["pose"]>>, "stance"> & {
  readonly stance?: "crouch" | "air" | undefined;
  readonly action?: WalkInteraction | undefined;
  readonly states?: WalkState[] | undefined;
  /** A spot this person points at, sent once. */
  readonly point?: WalkPoint | undefined;
  /** What they say of the round everyone is in (walk-game.ts). */
  readonly round?: WalkRoundMessage | undefined;
  /** The part type this person wears, by id (walk-avatars.ts). Absent, or not in this model: the default person. */
  readonly avatar?: string | undefined;
};
/** `picture` is a profile picture the host already holds, for the face of a person who wears no avatar. */
export type Walker = { id: string; name: string; pose: WalkPose; picture?: CanvasImageSource | undefined; /** They came in by a guest link. */ guest?: boolean | undefined };

/** A name on a dark plate, in its person's color. */
export function nameTag(name: string, accent: THREE.Color) {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const font = "600 40px system-ui, sans-serif";
  ctx.font = font;
  canvas.width = Math.min(560, Math.ceil(ctx.measureText(name).width) + 82);
  canvas.height = 80;
  ctx.font = font;
  ctx.fillStyle = "rgba(13,23,37,0.92)";
  ctx.beginPath();
  ctx.roundRect(0, 0, canvas.width, 80, 36);
  ctx.fill();
  ctx.fillStyle = accent.getStyle();
  ctx.beginPath();
  ctx.arc(32, 40, 11, 0, 2 * Math.PI);
  ctx.fill();
  ctx.fillStyle = "white";
  ctx.textBaseline = "middle";
  ctx.fillText(name, 56, 39, canvas.width - 80);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false }));
  tag.raycast = () => {};
  return { sprite: tag, aspect: canvas.width / canvas.height };
}

/** Who sent something: which connection, and the name people know them by. */
export interface WalkSender {
  readonly connection: string;
  readonly name: string;
}

/** Parts driven in a shared walk (walk-play.ts): what this walker says of theirs, and what others do. */
export interface SharedDriving {
  /** The part this walker drives, or drove last. The same until they drive again. */
  said(): WalkState | undefined;
  /** They stopped walking or went quiet: what they drove stays where it is. */
  left(connection: string): void;
  /** Where the eyes of someone at the wheel are, and the height of the top of what they drive, as it is drawn. */
  seatOf(connection: string): { readonly eyes: THREE.Vector3; readonly topM: number; /** They drive it on their feet. */ readonly standing: boolean } | null;
}

const MAX_UNSAID = 8;

/** The round of a game everyone in the walk is in: what others say of it, and who left. */
export interface SharedRounds {
  heard(connection: string, message: WalkRoundMessage): void;
  left(connection: string): void;
}

/** Someone else in the walk: the feet they last said they have, in the scene, and how they are drawn. */
export interface OtherWalker {
  readonly connection: string;
  readonly feet: { readonly x: number; readonly y: number; readonly z: number };
  readonly root: THREE.Object3D;
}

/** A type that couldn't be drawn yet (its shapes are still loading) is tried again this often. */
const DRESS_AGAIN_SECONDS = 1;

/** Someone else in the walk, in what they wear. Local forward is -Z, just like the walk camera. A frame costs one matrix per body of it. */
export function avatar(person: Walker, now: number, wardrobe?: Wardrobe) {
  const color = walkerAccent(person.id);
  const root = new THREE.Group();
  root.name = "Walk together";
  let wears = wardrobe?.wearable(person.pose.avatar) ?? null;
  let undrawn = false;
  let sinceDressed = 0;
  const dress = (): Figure => {
    const body = (wears && wardrobe?.figure(wears)) || null;
    undrawn = wears !== null && body === null;
    sinceDressed = 0;
    return body ?? new PersonFigure({ name: person.name, color, picture: person.picture });
  };
  let figure = dress();
  root.add(figure.root);
  const tag = nameTag(person.name, color);
  if (tag) root.add(tag.sprite);
  root.position.copy(person.pose);
  root.rotation.y = person.pose.yaw;
  let pitch = person.pose.pitch;
  let eye = person.pose.eyeHeight;
  let elapsed = Infinity;
  let hold = 0;
  let aboard = false;
  // How far they still are from the seat they are getting onto.
  const aside = new THREE.Vector3();
  const seat = new THREE.Vector3();
  return {
    target: person.pose,
    seen: now,
    root,
    reach(kind: WalkInteraction["kind"]) {
      elapsed = 0;
      hold = kind === "door" ? .60 : .32;
    },
    step(dt: number, camera: THREE.Camera, driver: ReturnType<SharedDriving["seatOf"]> = null) {
      const p = this.target;
      sinceDressed += dt;
      const wanted = wardrobe?.wearable(p.avatar) ?? null;
      if (wanted !== wears || (undrawn && sinceDressed >= DRESS_AGAIN_SECONDS)) {
        wears = wanted;
        const next = dress();
        figure.dispose();
        figure = next;
        root.add(figure.root);
      }
      const alpha = 1 - Math.exp(-16 * dt);
      let stride = 0;
      if (driver) {
        // They ride with the part as it is drawn, so neither slides about on the other.
        seat.set(driver.eyes.x, driver.eyes.y - eye, driver.eyes.z);
        if (!aboard) aside.subVectors(root.position, seat);
        if (aside.length() > 4) aside.set(0, 0, 0);
        root.position.addVectors(seat, aside.multiplyScalar(1 - alpha));
      } else {
        const snap = root.position.distanceTo(p) > 4;
        if (!snap) stride = Math.hypot(p.x - root.position.x, p.z - root.position.z) * alpha;
        root.position.lerp(p, snap ? 1 : alpha);
      }
      aboard = driver !== null;
      const turn = p.yaw - root.rotation.y;
      root.rotation.y += Math.atan2(Math.sin(turn), Math.cos(turn)) * alpha;
      pitch += (p.pitch - pitch) * alpha;
      eye += (p.eyeHeight - eye) * alpha;
      // The pose stream carries aim, not a hand target. Blend the reach into
      // the stride without sending extra samples or moving the walker.
      elapsed += dt;
      const reach = elapsed >= hold + .33 ? 0 : THREE.MathUtils.smoothstep(elapsed, 0, .26)
        * (1 - THREE.MathUtils.smoothstep(elapsed, hold, hold + .33));
      figure.step({ seconds: dt, movedM: stride, pitch, eyeHeightM: eye, crouched: p.stance === "crouch", airborne: p.stance === "air", seated: driver?.standing === false, reach });
      const distance = root.position.distanceTo(camera.position);
      // Never fill the screen when two people drop at exactly the same spot.
      root.visible = Math.hypot(root.position.x - camera.position.x, root.position.z - camera.position.z) > .48 || distance > 2.3;
      if (tag) {
        const h = THREE.MathUtils.clamp(distance * .032, .12, .68);
        // Over the roof of what they drive, where it can be read.
        tag.sprite.position.y = Math.max(figure.topM, driver ? driver.topM - root.position.y : 0) + .2 + h * .6;
        tag.sprite.scale.set(h * tag.aspect, h, 1);
      }
    },
    dispose() {
      root.removeFromParent();
      figure.dispose();
      tag?.sprite.material.map?.dispose();
      tag?.sprite.material.dispose();
    },
  };
}

const headOf = (pose: WalkPose): Point3 => ({ ...sceneToKernel(pose), z: (pose.y + pose.eyeHeight) / MM });
/** A walker as someone who listens, in the model. */
export const listenerOf = (pose: WalkPose): SoundListener => ({ at: headOf(pose), facing: { x: -Math.sin(pose.yaw), y: Math.cos(pose.yaw) } });

/** Session-only objects live outside all authored/pick/collision roots. */
export class WalkTogether {
  private readonly peers = new Map<string, ReturnType<typeof avatar>>();
  private last: WalkPose | null = null;
  private lastSentSeq = -1;
  private readonly lastReceivedSeq = new Map<string, number>();
  private sent = -Infinity;
  private sampled = -Infinity;
  /** Someone joined since the last pose: the next one says where everything used so far stands. */
  private greet = false;
  /** The spot to send with the next pose. */
  private point?: WalkPoint;
  private readonly lastPointed = new Map<string, number>();
  private lastDrive: string | undefined;
  private readonly guests = new Set<string>();

  /** Said of a round before this walker had a place. */
  private readonly unsaid: WalkRoundMessage[] = [];
  readonly group = new THREE.Group();

  constructor(
    scene: THREE.Scene,
    private publish: (pose: WalkPose | null) => void,
    private count: (n: number) => void,
    private readAction?: () => WalkInteraction | undefined,
    private receiveAction?: (action: WalkInteraction, pose: WalkPose, connection: string) => void,
    private wardrobe?: Wardrobe,
    private readWorn?: () => string | undefined,
    private readStates?: () => readonly WalkState[],
    private receiveStates?: (states: readonly WalkState[], from: WalkSender) => void,
    private driving?: SharedDriving,
    private receivePoint?: (connection: string, person: Walker, at: WalkPoint) => void,
    private rounds?: SharedRounds,
  ) {
    this.group.visible = false;
    scene.add(this.group);
  }

  receive(connection: string, person: Walker | null, now = performance.now()) {
    const peer = this.peers.get(connection);
    if (!person) {
      if (!peer) return;
      peer.dispose();
      this.peers.delete(connection);
      this.driving?.left(connection);
      this.rounds?.left(connection);
      this.guests.delete(connection);
      this.lastReceivedSeq.delete(connection);
      this.lastPointed.delete(connection);
      this.count(this.peers.size);
      return;
    }
    // Keep only the pose for interpolation. Never relay a peer's action to the next walker.
    const { action, states, point, round, ...pose } = person.pose;
    if (peer) {
      peer.target = pose;
      peer.seen = now;
    } else {
      const next = avatar({ ...person, pose }, now, this.wardrobe);
      this.group.add(next.root);
      this.peers.set(connection, next);
      if (person.guest) this.guests.add(connection);
      this.count(this.peers.size);
      this.greet = true;
    }
    if (states) this.receiveStates?.(states, { connection, name: person.name });
    if (point && point.seq > (this.lastPointed.get(connection) ?? -1)) {
      this.lastPointed.set(connection, point.seq);
      this.receivePoint?.(connection, person, point);
    }
    if (action && action.seq > (this.lastReceivedSeq.get(connection) ?? -1)) {
      this.lastReceivedSeq.set(connection, action.seq);
      this.peers.get(connection)?.reach(action.kind);
      this.receiveAction?.(action, pose, connection);
    }
    if (round) this.rounds?.heard(connection, round);
  }

  /** Say something of the round at once, with where this walker was last. */
  say(round: WalkRoundMessage): void {
    if (this.last) this.publish({ ...this.last, round });
    // Whoever misses one asks for all of it.
    else if (this.unsaid.push(round) > MAX_UNSAID) this.unsaid.shift();
  }

  /** Everyone else in the walk. */
  *others(): Generator<OtherWalker> {
    for (const [connection, { target, root }] of this.peers) yield { connection, feet: target, root };
  }

  isGuest(connection: string): boolean {
    return this.guests.has(connection);
  }

  /** Show the others this spot. Goes with the next pose. */
  pointAt(point: WalkPoint): void {
    this.point = point;
  }

  /** Where someone last said they are. */
  poseOf(connection: string): WalkPose | undefined {
    return this.peers.get(connection)?.target;
  }

  /** How this walker (`you`) hears someone else talk. Null when either isn't walking here. */
  hear(connection: string, you: WalkPose | null, range: HearingRange): Heard | null {
    const them = this.poseOf(connection);
    if (!you || !them) return null;
    return heardFrom(listenerOf(you), headOf(them), range);
  }

  step(controller: GameWalkController, camera: THREE.Camera, dt: number, now = performance.now()) {
    // At most 12 updates/s while moving. A stationary person still greets new arrivals.
    if (now - this.sampled >= 1000 / 12) {
      this.sampled = now;
      const at = controller.pose();
      const worn = this.readWorn?.();
      const p: WalkPose | null = at && worn !== undefined ? { ...at, avatar: worn } : at;
      const l = this.last;
      // A new action wakes a stationary walker for one sample only. No heartbeat or replay.
      const pending = p ? this.readAction?.() : undefined;
      const action = pending && pending.seq > this.lastSentSeq ? pending : undefined;
      const drive = p ? this.driving?.said() : undefined;
      const driveNow = drive && JSON.stringify(drive);
      const drove = drive !== undefined && driveNow !== this.lastDrive;
      // At the wheel every pose says so, which is what keeps the seat theirs. Getting off is said once.
      const states = drive && (drove || drive.value === 1) ? [drive] : [];
      const greeting = p && this.greet ? this.readStates?.().filter((s) => !states.some((told) => told.id === s.id && told.use === s.use)) ?? [] : [];
      const told = [...states, ...greeting].slice(0, MAX_WALK_STATES);
      if (p) {
        this.greet = false;
        this.lastDrive = driveNow;
      }
      const { point } = this;
      if (p && (action || drove || point || greeting.length > 0 || !l || p.avatar !== l.avatar || p.stance !== l.stance || now - this.sent >= 1000 || Math.hypot(p.x-l.x, p.y-l.y, p.z-l.z, p.eyeHeight-l.eyeHeight) > .002 ||
          Math.abs(p.yaw-l.yaw) + Math.abs(p.pitch-l.pitch) > .002)) {
        this.sent = now;
        this.last = p;
        if (action) this.lastSentSeq = action.seq;
        this.point = undefined;
        this.publish(action || told.length > 0 || point ? { ...p, ...(action ? { action } : {}), ...(told.length > 0 ? { states: told } : {}), ...(point ? { point } : {}) } : p);
        for (const round of this.unsaid.splice(0)) this.say(round);
      }
    }
    const hadPeers = this.peers.size > 0;
    for (const [id, peer] of this.peers) {
      if (now - peer.seen > WALKER_GONE_MS) this.receive(id, null);
      else peer.step(dt, camera, this.driving?.seatOf(id));
    }
    return hadPeers;
  }

  /** The others, where they are drawn. */
  people(): WalkPerson[] {
    return [...this.peers].map(([connection, { root }]) => ({ connection, feet: root.position }));
  }

  dispose() {
    for (const [connection, peer] of this.peers) {
      peer.dispose();
      this.driving?.left(connection);
    }
    this.peers.clear();
    this.lastReceivedSeq.clear();
    this.lastPointed.clear();
    this.group.removeFromParent();
    this.publish(null);
  }
}
