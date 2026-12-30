import * as THREE from "three";
import { MAX_WALK_HISTORY, MAX_WALK_STATES, WALKER_GONE_MS, type WalkClimb, type WalkInside, type WalkInteraction, type WalkHistoryPage, type WalkPoint, type WalkRoundMessage, type WalkState } from "@permitzip/bim-sync";
import { MAX_WALK_ACTIONS, heardFrom, type Heard, type HearingRange, type PartTypeDefinition, type Point3, type SoundListener } from "@permitzip/bim-kernel";
import { MM, sceneToKernel } from "./coords";
import { WalkCrowd } from "./walk-crowd";
import { walkerAccent } from "./walk-colors";
import type { GameWalkController } from "./game-walk";
import type { Wardrobe } from "./walk-avatars";
import { placeOf } from "./walk-climb";
import { Reach, type Figure, type FigureHold } from "./walk-figure";
import type { HandHold, Held } from "./walk-grip";
import type { WalkPerson } from "./walk-play";
import { PersonFigure } from "./walk-person";

export type { WalkInteraction };
export type WalkPose = Omit<NonNullable<ReturnType<GameWalkController["pose"]>>, "stance"> & {
  readonly stance?: "crouch" | "air" | undefined;
  readonly action?: WalkInteraction | undefined;
  readonly states?: WalkState[] | undefined;
  readonly orderedWalk?: true | undefined;
  readonly history?: WalkInteraction[] | undefined;
  readonly historyPage?: WalkHistoryPage | undefined;
  readonly historyRequest?: true | undefined;
  /** A spot this person points at, sent once. */
  readonly point?: WalkPoint | undefined;
  /** What they say of the round everyone is in (walk-game.ts). */
  readonly round?: WalkRoundMessage | undefined;
  /** What their hands took to climb, null once they are off. Absent: as they last said. */
  readonly climb?: WalkClimb | null | undefined;
  /** Where their hand-held viewer is open. Absent: it isn't. */
  readonly inside?: WalkInside | undefined;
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
  const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false, fog: false }));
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
  /** More loads for a walker who joined. Each sample still sends just one state per truck. */
  moreDriveStates?(): readonly WalkState[];
  /** They stopped walking or went quiet: what they drove stays where it is. */
  left(connection: string): void;
  /** Where the eyes of someone at the wheel are, and the height of the top of what they drive, as it is drawn. */
  seatOf(connection: string): { readonly eyes: THREE.Vector3; readonly topM: number; /** They drive it on their feet. */ readonly standing: boolean; /** They walk with it, so they stride, and their feet are at the height they say. */ readonly onFoot?: boolean; /** What each of their hands is on. */ readonly hands: Held } | null;
}

const MAX_UNSAID = 8;
/** Wait at most three seconds for initial complete journals. Long/incomplete
 * greetings may fall back; ordinary Walk controls never wait indefinitely. */
export const WALK_HISTORY_WAIT_MS = 3000;
const legacyAction = ({ order: _order, ...action }: WalkInteraction): WalkInteraction => action;
const legacyState = ({ ordered: _ordered, ...state }: WalkState): WalkState => state;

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

/** A type that isn't drawn yet (its shapes are being made, or its files are loading) is asked for again this often. */
const DRESS_AGAIN_SECONDS = 0.25;
/** Someone climbing says again what they hold this often, so a lost message costs no more than that. */
const TELL_CLIMB_MS = 1000;
/** What somebody wore who went quiet, as a page in the background does, stays made this long: they are themselves at once when they come back. */
const BACK_SOON_MS = 5 * 60_000;
/** Someone who hasn't said so for this long has let go (s). */
const CLIMB_GONE_SECONDS = 3;

const spotOf = (hold: HandHold | null) => {
  if (!hold) return null;
  const { x, y, z } = placeOf(hold);
  return { x, y, z };
};

/** Suppress tiny changes on the wire, but draw every distinct pose that arrived. */
function changedPose(p: WalkPose, last: WalkPose, tolerance = 0): boolean {
  return p.avatar !== last.avatar || p.stance !== last.stance ||
    Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z, p.eyeHeight - last.eyeHeight) > tolerance ||
    Math.abs(p.yaw - last.yaw) + Math.abs(p.pitch - last.pitch) > tolerance;
}

/** A ledge can move under the same hands. Use the same 2 mm tolerance as for the body. */
function moved(a: WalkClimb["hands"][number], b: WalkClimb["hands"][number]): boolean {
  return a && b ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > 0.002 : a !== b;
}

/** An aim that moved less than this shows the same window (m, and the same for the way it looks). */
function aimMoved(a: WalkInside | undefined, b: WalkInside | undefined): boolean {
  return a && b ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > 0.004 || Math.hypot(a.dx - b.dx, a.dy - b.dy, a.dz - b.dz) > 0.004 : a !== b;
}

const middle = new THREE.Vector3();
/** Room for arms, wings and a wide load beside someone this tall. */
const ROUND_THEM = 1.6;
/** Long enough for a figure to settle into what its wearer does now. */
const SETTLE_SECONDS = 0.6;
/** How fast it follows a change of pace, per second. */
const PACE_RATE = 10;

/** Whether any of a figure this tall, standing here, can be in the picture. */
function inSight(feet: THREE.Vector3, topM: number, camera: THREE.Camera, labelRadius: number): boolean {
  // Where it looks now, not in the picture before: whoever they turned to face must be posed before they are drawn.
  camera.updateWorldMatrix(true, false);
  const radius = Math.max(Math.max(1, topM) * ROUND_THEM, labelRadius);
  const { x, y, z } = middle.set(feet.x, feet.y + topM / 2, feet.z).applyMatrix4(camera.matrixWorldInverse);
  const { elements } = camera.projectionMatrix;
  // A camera without a lens, or one looking square on, is never far enough off to matter.
  if (elements[15] !== 0 || elements[8] !== 0 || elements[9] !== 0) return true;
  const [across, up] = [elements[0], elements[5]];
  return z < radius && Math.abs(x) * across <= -z + radius * Math.hypot(1, across) && Math.abs(y) * up <= -z + radius * Math.hypot(1, up);
}

/** People this near cast a shadow that goes with them. Further off, one is a few pixels. */
const SHADOW_REACH_M = 40;
/** A shadow is drawn again once its person has gone this far, metres, or turned this much, radians. */
const SHADOW_STEP = 0.02;

/** A walker's name, held at a size that reads however far off they are: metres tall for each metre away, and the least and most. */
const TAG_SIZE = { perMetre: 0.032, least: 0.12, most: 2.4 } as const;

/** Someone else in the walk, in what they wear. Local forward is -Z, just like the walk camera. A frame costs one matrix per body of it. */
export function avatar(person: Walker, now: number, wardrobe?: Wardrobe, crowd?: WalkCrowd) {
  const color = walkerAccent(person.id);
  const root = new THREE.Group();
  root.name = "Walk together";
  let wears = wardrobe?.wearable(person.pose.avatar) ?? null;
  /** Gives up what they wait for. Null when they wait for nothing. */
  let waiting: (() => void) | null = null;
  const stopWaiting = () => {
    waiting?.();
    waiting = null;
  };
  let sinceDressed = 0;
  /** What they wear, or null while it is being made. */
  const dress = (): Figure | null => {
    // Asked for before the last is given up: it can be the same.
    const claim = (wears && wardrobe?.claim(wears)) || null;
    stopWaiting();
    waiting = claim;
    const body = (wears && wardrobe?.figure(wears)) || null;
    if (body) stopWaiting();
    sinceDressed = 0;
    return body;
  };
  const plain = () => new PersonFigure({ name: person.name, color, picture: person.picture }, crowd);
  let figure: Figure = dress() ?? plain();
  root.add(figure.root);
  const tag = nameTag(person.name, color);
  if (tag) root.add(tag.sprite);
  root.position.copy(person.pose);
  root.rotation.y = person.pose.yaw;
  let pitch = person.pose.pitch;
  let eye = person.pose.eyeHeight;
  const hand = new Reach();
  let reach = 0;
  let framePending = false;
  let frameDriver: ReturnType<SharedDriving["seatOf"]> = null;
  let redraw = false;
  let wasInFrame = false;
  let previous = person.pose;
  let settling = person.pose.stance === "air" ? SETTLE_SECONDS : 0;
  let aboard = false;
  const unseen = { seconds: 0, movedM: 0, risenM: 0 };
  let paceMPerS = 0;
  // How far they still are from the seat they are getting onto.
  const aside = new THREE.Vector3();
  const walkedAt = new THREE.Vector3();
  const seat = new THREE.Vector3();
  // Where their shadow was last drawn, and how they faced. NaN: they have none.
  const shadowAt = new THREE.Vector4(NaN, 0, 0, 0);
  let shadowFigure: Figure | null = null;
  let unlitFigure: Figure | null = null;
  // What they said they climb by, and what they hold of what they drive.
  let climbed: [left: FigureHold | null, right: FigureHold | null] | null = null;
  const driven: [left: FigureHold | null, right: FigureHold | null] = [null, null];
  let sinceHeld = 0;
  const shadow = wardrobe?.shadows.add();
  /** Put on what they want once it is made. */
  const dressed = (dt: number, avatar: string | undefined) => {
    sinceDressed += dt;
    const wanted = wardrobe?.wearable(avatar) ?? null;
    if (wanted === wears && !(waiting && sinceDressed >= DRESS_AGAIN_SECONDS)) return;
    wears = wanted;
    // Until what they put on is made they stay as they were.
    const next = dress() ?? (wears ? null : plain());
    if (!next) return;
    figure.dispose();
    figure = next;
    root.add(figure.root);
    // In its stride from the first frame, not from standing.
    unseen.seconds = Math.max(unseen.seconds, 2 * SETTLE_SECONDS);
    unseen.movedM = Math.max(unseen.movedM, paceMPerS * unseen.seconds);
  };
  return {
    name: person.name,
    target: person.pose,
    seen: now,
    root,
    /** What they wear, or wait for. */
    get wears() { return wears; },
    get casting() { return !Number.isNaN(shadowAt.x); },
    /** Stand in the sun as the model does, lit by `lit` (null: no sun follows people). True when the shadow they cast is out of date. */
    cast(eye: THREE.Vector3, lit: ((material: THREE.Material) => void) | null): boolean {
      // Without cascades the same figure needs its shadow flags cleared just once.
      if (!lit && unlitFigure === figure) return false;
      unlitFigure = lit ? null : figure;
      const { x, y, z } = root.position, turn = root.rotation.y;
      const casts = root.visible && lit !== null && root.position.distanceTo(eye) < SHADOW_REACH_M;
      figure.root.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.castShadow = casts;
        o.receiveShadow = lit !== null;
        // On no layer, it is drawn with everyone's (`WalkCrowd`), in a finish of its own.
        if (lit && o.layers.mask !== 0 && o.material instanceof THREE.MeshStandardMaterial) lit(o.material);
      });
      const had = !Number.isNaN(shadowAt.x);
      if (casts === had && (!casts || (shadowFigure === figure && Math.max(Math.hypot(x - shadowAt.x, y - shadowAt.y, z - shadowAt.z), Math.abs(turn - shadowAt.w)) < SHADOW_STEP))) return false;
      shadowFigure = casts ? figure : null;
      shadowAt.set(casts ? x : NaN, y, z, turn);
      return true;
    },
    reach(kind: WalkInteraction["kind"]) {
      hand.begin(kind);
    },
    /** What they say they climb by. */
    climbs(climb: WalkClimb | null) {
      const [left = null, right = null] = climb?.hands ?? [];
      const held = (spot: typeof left): FigureHold | null => {
        if (!spot) return null;
        const at = new THREE.Vector3().copy(spot);
        // Nobody says which way a rung faces, and whoever climbs it is before its face.
        const out = root.position.clone().sub(at).setY(0).normalize();
        return { at, out: out.lengthSq() > 0 ? out : out.setY(1) };
      };
      climbed = climb && [held(left), held(right)];
      sinceHeld = 0;
    },
    /** For someone out of sight, who isn't stepped: they are dressed by the time they are seen. */
    dress(dt: number) {
      dressed(dt, this.target.avatar);
    },
    step(dt: number, camera: THREE.Camera, driver: ReturnType<SharedDriving["seatOf"]> = null, otherView: boolean | "defer" = false) {
      const p = this.target;
      const before = figure;
      dressed(dt, p.avatar);
      // Keep the clock running for breathing, but don't repaint a whole building for it.
      // A custom figure, a seat or a grip can animate independently of the pose stream.
      const moving = (p !== previous && changedPose(p, previous)) || wears || before !== figure || driver || climbed;
      previous = p;
      redraw = !!moving || settling > 0 || reach > 0;
      settling = moving ? SETTLE_SECONDS : Math.max(0, settling - dt);
      const alpha = 1 - Math.exp(-16 * dt);
      let stride = 0;
      const wasAt = root.position.y;
      sinceHeld += dt;
      if (sinceHeld > CLIMB_GONE_SECONDS) climbed = null;
      if (driver) {
        // They ride with the part as it is drawn, so neither slides about on the other.
        seat.set(driver.eyes.x, driver.eyes.y - eye, driver.eyes.z);
        if (!aboard) aside.subVectors(root.position, seat);
        if (driver.onFoot) {
          seat.y = THREE.MathUtils.lerp(root.position.y, p.y, alpha);
          aside.y = 0;
          // Once they are at the handle, not while they are still being drawn up to it.
          if (aboard && walkedAt.distanceTo(seat) < 4) stride = Math.hypot(seat.x - walkedAt.x, seat.z - walkedAt.z);
          walkedAt.copy(seat);
        }
        if (aside.length() > 4) aside.set(0, 0, 0);
        root.position.addVectors(seat, aside.multiplyScalar(1 - alpha));
        for (const side of [0, 1] as const) {
          const hold = driver.hands[side];
          if (!hold) driven[side] = null;
          else {
            const to = (driven[side] ??= { at: new THREE.Vector3(), out: new THREE.Vector3() });
            to.at.copy(placeOf(hold));
            to.out.copy(hold.grip.out).transformDirection(hold.frame.matrixWorld);
          }
        }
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
      reach = hand.step(dt);
      redraw ||= reach > 0;
      unseen.seconds += dt;
      unseen.movedM += stride;
      unseen.risenM += climbed && !driver ? root.position.y - wasAt : 0;
      if (dt > 0) paceMPerS += (stride / dt - paceMPerS) * (1 - Math.exp(-PACE_RATE * dt));
      framePending = true;
      frameDriver = driver;
      return otherView !== "defer" && this.frame(camera, otherView);
    },
    /** Pose and frame once at the lens that will actually draw the body. */
    frame(camera: THREE.Camera, otherView = false) {
      if (!framePending) return false;
      framePending = false;
      const p = this.target, driver = frameDriver;
      const distance = root.position.distanceTo(camera.position);
      // Out of sight nobody moves. When they come back into view, the first frame shows them as they are now: one step
      // for what they did meanwhile, and one at the pace they have come to, so nobody stands who has started to walk.
      // Include the far corner of a wide name plate even if the wearer is outside the picture.
      const h = THREE.MathUtils.clamp(distance * TAG_SIZE.perMetre, TAG_SIZE.least, TAG_SIZE.most);
      const labelRadius = tag ? Math.hypot(h * tag.aspect / 2, figure.topM / 2 + .2 + h * 1.1) : 0;
      const visible = otherView || inSight(root.position, figure.topM, camera, labelRadius);
      if (visible) {
        const now = { pitch, yaw: root.rotation.y, eyeHeightM: eye, crouched: p.stance === "crouch", airborne: p.stance === "air", seated: driver?.standing === false, reach, holds: driver ? driven : climbed ?? undefined, awayM: distance };
        const rising = (risenM: number) => (climbed && !driver ? { risenM } : undefined);
        if (unseen.seconds > SETTLE_SECONDS) {
          const movedM = Math.min(unseen.movedM, paceMPerS * SETTLE_SECONDS);
          const risenM = unseen.risenM * SETTLE_SECONDS / unseen.seconds;
          figure.step({ ...now, seconds: unseen.seconds - SETTLE_SECONDS, movedM: unseen.movedM - movedM, climb: rising(unseen.risenM - risenM) });
          unseen.seconds = SETTLE_SECONDS;
          unseen.movedM = movedM;
          unseen.risenM = risenM;
        }
        figure.step({ ...now, seconds: unseen.seconds, movedM: unseen.movedM, climb: rising(unseen.risenM) });
        unseen.seconds = unseen.movedM = unseen.risenM = 0;
      }
      // Never fill the screen when two people drop at exactly the same spot.
      root.visible = Math.hypot(root.position.x - camera.position.x, root.position.z - camera.position.z) > .48 || distance > 2.3;
      // On whatever they stand on. Someone off the ground is looked under, and one aboard something stands on that.
      const off = p.stance === "air" || climbed !== null;
      if (!root.visible || driver) shadow?.hide();
      else shadow?.lay(root.position, off ? wardrobe?.floorUnder(root.position) ?? null : root.position.y, root.rotation.y, figure.spread, figure.touches);
      if (tag) {
        // Over the roof of what they drive, where it can be read.
        tag.sprite.position.y = Math.max(figure.topM, driver ? driver.topM - root.position.y : 0) + .2 + h * .6;
        tag.sprite.scale.set(h * tag.aspect, h, 1);
      }
      // The standing person's foot patches fit inside the same generous body
      // sphere. A custom footprint, a lower floor, a seat or a sun shadow may
      // reach further. Keep those, secondary cameras and the frame they leave.
      const separateShadow = !!shadow && (off || !(figure instanceof PersonFigure));
      const inFrame = visible || separateShadow || !!driver;
      const draw = redraw && (inFrame || wasInFrame || this.casting);
      wasInFrame = inFrame;
      return draw;
    },
    /** Nobody sees them until they step again. */
    hide() {
      framePending = false;
      root.visible = false;
      shadow?.hide();
    },
    dispose() {
      root.removeFromParent();
      stopWaiting();
      shadow?.dispose();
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
  private lostShadow = false;
  private readonly peers = new Map<string, ReturnType<typeof avatar>>();
  private redraw = false;
  private last: WalkPose | null = null;
  private lastSentSeq = -1;
  private readonly lastReceivedSeq = new Map<string, number>();
  private sent = -Infinity;
  private sampled = -Infinity;
  private stepped?: number;
  /** Someone joined since the last pose: the next one says where everything used so far stands. */
  private greet = false;
  private history: readonly WalkInteraction[] = [];
  private historyAt = 0;
  private historySerial = 0;
  private sendingHistory = false;
  private readonly histories = new Map<string, { serial: number; count: number; seen: number; requests: number; ready: boolean; done: boolean; pages: Map<number, readonly WalkInteraction[]> }>();
  private requestedHistory = -Infinity;
  private historyWaitUntil: number | null = null;
  private legacyWalk = false;
  /** Marked state-only greetings can still help an untouched part on fallback. */
  private readonly fallbackStates = new Map<string, { states: readonly WalkState[]; from: WalkSender }>();
  /** The spot to send with the next pose. */
  private point?: WalkPoint;
  private readonly lastPointed = new Map<string, number>();
  private lastDrive: string | undefined;
  private lastClimb: WalkClimb | null = null;
  private toldHeld = -Infinity;
  private readonly guests = new Set<string>();
  /** What people wore who went quiet, one for each type however many wore it, and until when it is kept. */
  private readonly quiet = new Map<PartTypeDefinition, { until: number; readonly release: () => void }>();

  /** Said of a round before this walker had a place. */
  private readonly unsaid: WalkRoundMessage[] = [];
  readonly group = new WalkCrowd();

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
    /** What this walker's hands hold to climb: the same object until a hand moves on, null while they climb nothing. */
    private readClimb?: () => Held | null,
    private ordered?: { read(): readonly WalkInteraction[]; receive(actions: readonly WalkInteraction[]): void; fallback?(): void; canOrder?(id: string): boolean | undefined },
    /** Where this walker's hand-held viewer is open, and what to do with where someone else's is: null once it isn't. */
    private insides?: { said(): WalkInside | undefined; heard(connection: string, person: Walker | null, inside: WalkInside | null): void },
  ) {
    this.group.visible = false;
    scene.add(this.group);
  }

  receive(connection: string, person: Walker | null, now = performance.now()) {
    const peer = this.peers.get(connection);
    if (!person) {
      if (!peer) return;
      if (peer.casting) this.lostShadow = true;
      peer.dispose();
      this.peers.delete(connection);
      this.redraw = true;
      this.driving?.left(connection);
      this.rounds?.left(connection);
      this.insides?.heard(connection, null, null);
      this.guests.delete(connection);
      this.lastReceivedSeq.delete(connection);
      this.lastPointed.delete(connection);
      this.histories.delete(connection);
      this.fallbackStates.delete(connection);
      this.updateHistoryWait(now);
      this.expireHistory(now);
      this.count(this.peers.size);
      return;
    }
    // Keep only the pose for interpolation. Never relay a peer's action to the next walker.
    const { action, states, point, round, climb, inside, history, historyPage, historyRequest, orderedWalk, ...pose } = person.pose;
    // Absence is the legacy protocol, including a hub that strips the marker.
    // Check this before its greeting/action changes anything.
    if (!orderedWalk) this.fallback();
    this.expireHistory(now);
    if (peer) {
      peer.target = pose;
      peer.seen = now;
    } else {
      const next = avatar({ ...person, pose }, now, this.wardrobe, this.group);
      this.group.addPeer(next.root);
      this.peers.set(connection, next);
      this.redraw = true;
      if (person.guest) this.guests.add(connection);
      this.count(this.peers.size);
      this.greet = true;
      if (this.ordersHistory()) this.histories.set(connection, {serial: -1, count: 0, seen: now, requests: 0, ready: false, done: false, pages: new Map()});
      this.updateHistoryWait(now);
    }
    if (states) {
      const from = { connection, name: person.name };
      if (this.ordersHistory()) {
        const marked = states.filter((state) => state.ordered && !state.drive && this.ordered?.canOrder?.(state.id) !== false);
        if (marked.length > 0) this.fallbackStates.set(connection, { states: marked, from });
      }
      this.receiveStates?.(states.map((state) => this.ordersHistory() && this.ordered?.canOrder?.(state.id) !== false ? state : legacyState(state)), from);
    }
    this.insides?.heard(connection, person, inside ?? null);
    if (climb !== undefined) this.peers.get(connection)?.climbs(climb);
    if (states?.length || round) this.redraw = true;
    if (point && point.seq > (this.lastPointed.get(connection) ?? -1)) {
      this.redraw = true;
      this.lastPointed.set(connection, point.seq);
      this.receivePoint?.(connection, person, point);
    }
    if (action) {
      const first = action.seq > (this.lastReceivedSeq.get(connection) ?? -1);
      if (first) {
        this.redraw = true;
        this.lastReceivedSeq.set(connection, action.seq);
        this.peers.get(connection)?.reach(action.kind);
      }
      // Ordered actions have their own stable identity in the part journal.
      // Do not discard an older packet (or a conflicting copy) here.
      const ordered = this.ordersHistory() && this.ordered?.canOrder?.(action.id) !== false;
      if (first || (action.order && ordered)) this.receiveAction?.(ordered ? action : legacyAction(action), pose, connection);
    }
    if (historyRequest && this.ordersHistory() && !this.sendingHistory) this.greet = true;
    if (historyPage && history && this.ordersHistory()) this.hearHistory(connection, historyPage, history, now);
    if (round) this.rounds?.heard(connection, round);
  }

  /** Drop queued greeting state when a game starts over. */
  resetHistory(): void { this.history = []; this.historyAt = 0; this.sendingHistory = false; }

  /** Once downgraded, this walk keeps ordinary controls even if pages arrive
   * late or all its old peers leave. Every following pose tells new peers. */
  ordersHistory(): boolean { return !!this.ordered && !this.legacyWalk; }

  /** A game reset is already on its own ordinary transport: never announce
   * capability or restore prior greeting snapshots across that reset. */
  stopOrderedHistory(): void { this.fallback(false); }

  private fallback(useGreetings = true): void {
    if (!this.ordersHistory()) return;
    this.legacyWalk = true;
    this.historyWaitUntil = null;
    this.histories.clear();
    this.resetHistory();
    this.ordered?.fallback?.();
    if (useGreetings) for (const { states, from } of this.fallbackStates.values()) this.receiveStates?.(states.map(legacyState), from);
    this.fallbackStates.clear();
    this.greet = true;
    this.sent = -Infinity;
    if (this.last) {
      const { orderedWalk: _ordered, ...plain } = this.last;
      this.last = plain;
    }
  }

  private updateHistoryWait(now: number): void {
    if (!this.ordersHistory() || [...this.histories.values()].every((h) => h.ready)) this.historyWaitUntil = null;
    else this.historyWaitUntil ??= now + WALK_HISTORY_WAIT_MS;
  }

  private expireHistory(now: number): void {
    if (this.historyWaitUntil !== null && now >= this.historyWaitUntil) this.fallback();
  }

  historyReady(now = performance.now()): boolean {
    this.expireHistory(now);
    return this.historyWaitUntil === null;
  }

  private hearHistory(connection: string, page: WalkHistoryPage, history: readonly WalkInteraction[], now: number): void {
    if (page.count > Math.ceil(MAX_WALK_ACTIONS / MAX_WALK_HISTORY) || history.length > MAX_WALK_HISTORY) return this.fallback();
    const h = this.histories.get(connection);
    if (!h || page.serial < h.serial) return;
    if (page.serial > h.serial) {
      h.serial = page.serial;
      h.count = page.count;
      h.pages.clear();
      h.done = false;
    }
    if (h.done || page.count !== h.count || h.pages.has(page.index)) return;
    h.seen = now;
    h.requests = 0;
    h.pages.set(page.index, history);
    if (h.pages.size !== h.count) return;
    const all: WalkInteraction[] = [];
    for (let i = 0; i < h.count; i++) {
      const one = h.pages.get(i);
      if (!one) return;
      all.push(...one);
    }
    h.done = true;
    h.ready = true;
    h.pages.clear();
    this.updateHistoryWait(now);
    this.ordered?.receive(all);
    if (all.length) this.redraw = true;
  }

  /** Ask again only when incomplete coverage has made no progress. Neither a
   * request nor an arriving page extends the fixed first-greeting deadline. */
  private needsHistory(now: number): boolean {
    if (!this.ordersHistory() || now - this.requestedHistory < 1000) return false;
    const waiting = [...this.histories.values()].filter((h) => !h.done && h.requests < 3 && now - h.seen >= 1000);
    if (waiting.length === 0) return false;
    for (const h of waiting) h.requests++;
    this.requestedHistory = now;
    return true;
  }

  /** Say something of the round at once, with where this walker was last. */
  say(round: WalkRoundMessage): void {
    if (this.last) this.publish({ ...this.last, round });
    // Whoever misses one asks for all of it.
    else if (this.unsaid.push(round) > MAX_UNSAID) this.unsaid.shift();
  }

  /** Everyone else in the walk. */
  *others(): Generator<OtherWalker & { readonly name: string }> {
    for (const [connection, { target, root, name }] of this.peers) yield { connection, name, feet: target, root };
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

  /** Maintain presence every tick. True when the shared walk needs a new frame.
   * Use "defer" when the camera still has to move from the walker’s eyes to the drawing lens.
   * Pass the secondary-view flag to frame() in that case, or here for immediate drawing. */
  step(controller: GameWalkController, camera: THREE.Camera, dt: number, now = performance.now(), otherView: boolean | "defer" = false) {
    this.expireHistory(now);
    // At most 12 updates/s while moving. A stationary person still greets new arrivals.
    if (now - this.sampled >= 1000 / 12) {
      this.sampled = now;
      const at = controller.pose();
      const worn = this.readWorn?.();
      const inside = at ? this.insides?.said() : undefined;
      const p: WalkPose | null = at && { ...at, ...(worn !== undefined ? { avatar: worn } : {}), ...(this.ordersHistory() ? { orderedWalk: true as const } : {}), ...(inside ? { inside } : {}) };
      const l = this.last;
      // A new action wakes a stationary walker for one sample only. No heartbeat or replay.
      const pending = p ? this.readAction?.() : undefined;
      const action = pending && pending.seq > this.lastSentSeq ? this.ordersHistory() && this.ordered?.canOrder?.(pending.id) !== false ? pending : legacyAction(pending) : undefined;
      const drive = p ? this.driving?.said() : undefined;
      const driveNow = drive && JSON.stringify(drive);
      const drove = drive !== undefined && driveNow !== this.lastDrive;
      // At the wheel every pose says so, which is what keeps the seat theirs. Getting off is said once.
      const states = drive && (drove || drive.value === 1) ? [drive] : [];
      const held = p ? this.readClimb?.() ?? null : null;
      const climb: WalkClimb | null = held && { hands: [spotOf(held[0]), spotOf(held[1])] };
      const last = this.lastClimb;
      const climbs = climb && last
        ? this.greet || now - this.toldHeld >= TELL_CLIMB_MS || moved(climb.hands[0], last.hands[0]) || moved(climb.hands[1], last.hands[1])
        : climb !== last;
      const greeting = p ? (this.greet ? this.readStates?.() : this.driving?.moreDriveStates?.()) ?? [] : [];
      const same = (a: WalkState) => (b: WalkState) => a.id === b.id && a.use === b.use;
      // What they drive goes first. It says only what was last done with loads, and someone new needs all of that.
      const driven = states.map((s): WalkState => {
        const loads = greeting.find(same(s))?.drive?.loads;
        return s.drive && loads ? { ...s, drive: { ...s.drive, loads } } : s;
      });
      const standing = [...driven, ...greeting.filter((s) => !states.some(same(s)))].slice(0, MAX_WALK_STATES);
      const told = this.ordersHistory() ? standing : standing.map(legacyState);
      if (p && this.greet && this.ordersHistory() && this.ordered && !this.sendingHistory) {
        this.history = this.ordered.read();
        this.historyAt = 0;
        this.historySerial++;
        this.sendingHistory = true;
      }
      const history = p && this.sendingHistory ? this.history.slice(this.historyAt, this.historyAt + MAX_WALK_HISTORY) : undefined;
      const historyPage = history ? { serial: this.historySerial, index: Math.floor(this.historyAt / MAX_WALK_HISTORY), count: Math.max(1, Math.ceil(this.history.length / MAX_WALK_HISTORY)) } : undefined;
      const historyRequest = p && this.needsHistory(now);
      if (p) {
        this.greet = false;
        this.lastDrive = driveNow;
        if (climbs) {
          this.lastClimb = climb;
          this.toldHeld = now;
        }
      }
      const { point } = this;
      if (p && (action || drove || climbs || historyPage || historyRequest || point || greeting.length > 0 || !l || now - this.sent >= 1000 || changedPose(p, l, .002) || aimMoved(p.inside, l.inside))) {
        this.sent = now;
        this.last = p;
        if (action) this.lastSentSeq = action.seq;
        this.point = undefined;
        this.historyAt += history?.length ?? 0;
        this.publish(action || told.length > 0 || point || climbs || historyPage || historyRequest ? { ...p, ...(climbs ? { climb } : {}), ...(action ? { action } : {}), ...(told.length > 0 ? { states: told } : {}), ...(point ? { point } : {}), ...(historyPage ? { history, historyPage } : {}), ...(historyRequest ? { historyRequest: true } : {}) } : p);
        if (this.sendingHistory && this.historyAt >= this.history.length) this.resetHistory();
        for (const round of this.unsaid.splice(0)) this.say(round);
      }
    }
    // Local collision steps are capped. Remote interpolation can catch up after a
    // slow frame, with at most one settling interval to make up, no replay loop.
    const elapsed = (now - (this.stepped ?? now)) / 1000;
    this.stepped = now;
    const peerDelta = Math.max(dt, Math.min(SETTLE_SECONDS, elapsed));
    for (const [wears, { until, release }] of this.quiet) if (now > until && this.quiet.delete(wears)) release();
    for (const [id, peer] of this.peers) {
      if (now - peer.seen > WALKER_GONE_MS) {
        this.keepMade(peer.wears, now + BACK_SOON_MS);
        this.receive(id, null, now);
      } else if (peer.step(peerDelta, camera, this.driving?.seatOf(id), otherView)) this.redraw = true;
    }
    const redraw = this.redraw;
    this.redraw = false;
    return redraw;
  }

  private keepMade(wears: PartTypeDefinition | null, until: number): void {
    const kept = wears && this.quiet.get(wears);
    if (kept) kept.until = until;
    else if (wears && this.wardrobe) this.quiet.set(wears, { until, release: this.wardrobe.claim(wears) });
  }

  /**
   * After `step`: light the others by the sun the model has, through `lit`, and
   * have those near the eye cast a shadow. Null where no sun follows people.
   * True when a shadow is out of date. Grows with the people in the walk.
   */
  castNear(eye: THREE.Vector3, lit: ((material: THREE.Material) => void) | null): boolean {
    let stale = this.lostShadow;
    this.lostShadow = false;
    for (const peer of this.peers.values()) stale = peer.cast(eye, lit) || stale;
    this.group.light(lit);
    return stale;
  }

  /** Lay out the people for a different camera without publishing another pose. */
  frame(camera: THREE.Camera, otherView = false): boolean {
    let redraw = false;
    for (const peer of this.peers.values()) if (peer.frame(camera, otherView)) redraw = true;
    return redraw;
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
    for (const { release } of this.quiet.values()) release();
    this.quiet.clear();
    this.lastReceivedSeq.clear();
    this.lastPointed.clear();
    this.histories.clear();
    this.fallbackStates.clear();
    this.resetHistory();
    this.historyWaitUntil = null;
    this.group.removeFromParent();
    this.publish(null);
  }
}
