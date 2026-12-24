import * as THREE from "three";
import type { OBB } from "three/examples/jsm/math/OBB.js";
import { isLineSegments, isMesh } from "./scene-objects";
import {
  bounceSpeedMps,
  interactionGrip,
  movedByHand,
  resolveDim,
  driveControlLimits,
  driveControls,
  driveHeading,
  driveOf,
  DRIVE_USE_ID,
  type EffectRun,
  interactionAction,
  INTERACTION_REACH_MM,
  mountPoint,
  partPieces,
  partPoser,
  PartPlay,
  playInteractions,
  readDriveControls,
  stepDriveControl,
  stepDriveFollowers,
  type ParamValue,
  type RideOf,
  type PartInstance,
  type DriveFloor,
  type DriveOwnMove,
  type DriveSeenMove,
  type DrivePose,
  type PartDrive,
  type PartTypeDefinition,
  type ResolvedBody,
  type Usable,
  useStep,
  type UseEvent,
  type UseState,
} from "@permitzip/bim-kernel";
import type { WalkState } from "@permitzip/bim-sync";
import type { GameWalkController } from "./game-walk";
import type { PartBodySolid } from "./native-geometry";
import type { HandHold, Held } from "./walk-grip";
import { HAND_LEAD_SECONDS, handGrip, holdSeconds } from "./walk-hold";
import type { WalkRider } from "./walk-mover-point";
import { findRoom, roomAt, type ClimbedPart } from "./walk-climb";
import { DrivenPart } from "./walk-drive";
import { clearOfPeople, turnedBox } from "./walk-people";
import { isTyping } from "./walk-keys";
import { WalkNear, type WalkUsable } from "./walk-near";
import type { SharedDriving, WalkSender } from "./walk-together";

const MM = 0.001;
const REACH_M = INTERACTION_REACH_MM * MM;
/** What a walker faces is looked up this often. A person can't read a prompt faster, and a ray each frame would buy nothing. */
const AIM_SECONDS = 0.1;
/** From further off nobody sees whether a fan turns. */
const RUN_M = 30;
/** A person standing still is on the same thing as before. */
const FOOT_MOVE_M = 0.02;
const DOWN = new THREE.Vector3(0, -1, 0);
/** About where the eyes of someone else in the walk are. */
const EYE_M = 1.6;
/** Parts to drive are looked at from this far away. Longer than any reach, plus the part itself. */
const NEAR_M = 15;
const BOARD_SECONDS = 0.35;
/** Room between a person getting off and what they got off. */
const BESIDE_M = 0.45;
/** From a raised platform a person reaches across a gap to a floor beside it: this much room is tried in turn. */
const ACROSS_M = [0.45, 0.75, 1.05] as const;
/** A person getting off climbs down this far. From higher up they stay where they stand. */
const CLIMB_DOWN_M = 1.2;
/** Lower than this, the floor beside it is the one they are on. */
const STEP_DOWN_M = 0.3;
/** Someone else's controls move this quickly to where they have them, as the part does (walk-drive.ts). */
const FOLLOW_RATE = 16;
/** Closer than this share of a control's travel is there. */
const THERE = 1e-3;

/** What a person walking could do now: "Open" the "Panel door". */
export interface WalkPrompt {
  readonly partId: string;
  readonly interactionId: string;
  readonly name: string;
  readonly action: string;
  /** Where the walker's hand goes, in the scene. */
  readonly at: THREE.Vector3;
  /** The whole prompt, when it isn't an action and a name. */
  readonly text?: string;
  /** An add-on said what this does, and not the part's own type. */
  readonly contributed?: boolean;
  /** It only says how things are: the key does nothing now. */
  readonly idle?: boolean;
}

/** A part someone used, and the state they sent it to. */
export interface WalkPartUse {
  readonly prompt: WalkPrompt;
  readonly state: number;
  /** What the walker's hand does. */
  readonly hold?: HandHold | null;
  /** Getting on or off something they drive, or picking up something they carry: seen in this walk alone. */
  readonly local?: boolean;
}

interface Ride {
  readonly driven: DrivenPart;
  readonly controls: ReturnType<typeof driveControls>;
  /** Keys down for the controls, by place on the keyboard. */
  readonly keys: Set<string>;
  readonly from: THREE.Vector3;
  aboard: number;
  yaw: number;
  /** Where the driver's eyes were last put. */
  readonly eye: THREE.Vector3;
  rolling: boolean;
  /** The model was drawn again since the last frame. */
  redrawn: boolean;
  readonly stop: () => void;
}

/** A part someone else in the walk drives, or left somewhere, on its way to where they have it. */
interface PeerDrive {
  /** Null once they are off it. */
  by: WalkSender | null;
  to: DrivePose;
  floor: DriveFloor;
  controls: Record<string, number>;
  /** Nobody here has seen it move yet, so it is put there at once. */
  first: boolean;
  rolling: boolean;
}

/** Someone else in the walk. */
export interface WalkPerson {
  readonly connection: string;
  readonly feet: THREE.Vector3;
}

/** What play needs from the scene that draws the model. */
export interface WalkPlayHost {
  part(id: string): { readonly part: PartInstance; readonly definition: PartTypeDefinition } | null;
  partIds(): Iterable<string>;
  /** What people can do with any element. Absent: only what a part's own type says. Keep the same list while it means the same. */
  usesOf?(id: string): readonly Usable[];
  /** Everything with something to use, when that is more than parts. */
  usableIds?(): Iterable<string>;
  /** Draw something that has a mover of its own where play now has it. */
  move?(id: string, values: Readonly<Record<string, ParamValue>>): void;
  /** Whether any of these eyes is this close to something aimed at from a point; undefined for anything else. */
  near?(id: string, mm: number, eyes: readonly THREE.Vector3[]): boolean | undefined;
  /** What to say of something that has nothing to work from: "No power". Null while it has. */
  without?(id: string): string | null;
  /** Everything that moves by itself while it runs, or stands somewhere while it does. */
  followers?(): Iterable<string>;
  /** What was used, moved by a signal or went back, as it happens. */
  used?(event: UseEvent): void;
  /** The box round an element that isn't a part, in the scene. */
  bounds?(id: string): THREE.Box3 | null;
  /** The other people in the walk, with their feet where the scene has them. */
  people?(): readonly WalkPerson[];
  /** The part a hit belongs to, null for anything else. */
  partIdOf(hit: THREE.Intersection): string | null;
  /** The part body by body, each as it was drawn. Empty when it can't be drawn that way. */
  solids(part: PartInstance): readonly PartBodySolid[];
  mesh(solid: PartBodySolid): THREE.Mesh;
  /** Where the part's own axes were placed, metres and Y up. Asked for one drawn as a single piece, which has no `solids`. */
  placed?(part: PartInstance): THREE.Matrix4 | null;
  /** What other parts draw that goes along with this one, taken from where they are drawn until `restore`. */
  riders?(id: string, restore: (() => void)[]): readonly WalkRider[];
  /** Hide the part's still drawing. Returns what brings it back; empty when nothing of it is showing. */
  hide(id: string): readonly (() => void)[];
  /** A part came to rest somewhere new, or its drawing was swapped. */
  settled(): void;
}

const handKey = (element: string, use: string) => `${element}\n${use}`;

/** Take a part's own bodies out of the scene for good. */
export function dropMeshes(meshes: readonly THREE.Mesh[]): void {
  for (const mesh of meshes) {
    mesh.removeFromParent();
    mesh.traverse((o) => {
      if (isMesh(o) || isLineSegments(o)) o.geometry.dispose();
    });
  }
}

/** The part's own frame (millimetres, Z up) to the frame its meshes are in (metres, Y up), mounted. */
export function mounted(part: PartInstance, out = new THREE.Matrix4()): THREE.Matrix4 {
  const [x, y, z] = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const).map((axis) => {
    const [ax, ay, az] = mountPoint(part.mount, axis);
    return new THREE.Vector3(ax, az, -ay).multiplyScalar(MM);
  });
  return x && y && z ? out.makeBasis(x, y, z) : out;
}


/** A used part drawn as separate bodies, so moving one is a matrix and no new geometry. */
class Rig {
  readonly meshes: THREE.Mesh[] = [];
  private readonly place = new THREE.Matrix4();
  private readonly unplace: THREE.Matrix4;
  private readonly bodies = new Map<string, THREE.Mesh[]>();
  /** Stands where the part does, for one with no bodies: all of it is the one piece that stays put. */
  private readonly still = new THREE.Object3D();
  private readonly placed: THREE.Matrix4 | null;
  /** Where each mesh is before anything carries the whole part. */
  private readonly uncarried = new Map<THREE.Mesh, THREE.Matrix4>();
  private carried: THREE.Matrix4 | null = null;
  private restore: readonly (() => void)[] | null = null;

  /** The bodies as they are posed now, in the part's own frame. */
  posed: readonly ResolvedBody[] = [];
  /** The values that put them there. */
  values: PartInstance["values"] = {};
  private readonly poser: ReturnType<typeof partPoser>;

  constructor(private readonly host: WalkPlayHost, readonly part: PartInstance, readonly definition: PartTypeDefinition) {
    this.poser = partPoser(definition, "fine", part.values);
    for (const solid of host.solids(part)) {
      const mesh = host.mesh(solid);
      mesh.updateMatrix();
      mesh.matrixAutoUpdate = false;
      mesh.userData.placed = mesh.matrix.clone();
      mesh.userData.bodyId = solid.bodyId;
      this.meshes.push(mesh);
      const body = this.bodies.get(solid.bodyId);
      if (body) body.push(mesh);
      else this.bodies.set(solid.bodyId, [mesh]);
    }
    const placed: unknown = this.meshes[0]?.userData.placed ?? host.placed?.(part);
    this.placed = placed instanceof THREE.Matrix4 ? placed : null;
    if (this.placed) this.still.applyMatrix4(this.placed);
    mounted(part, this.place);
    this.unplace = this.place.clone().invert();
  }

  /** Put every body where these values place it. False when the part can't stand there. */
  pose(values: PartInstance["values"]): boolean {
    if (!this.poser) return true;
    const poses = this.poser(values);
    // A joint at its limit: the part jams where it is.
    if (!poses) return false;
    this.posed = poses;
    this.values = values;
    for (const body of poses) {
      const meshes = this.bodies.get(body.id);
      if (!meshes) continue;
      const moved = this.moveOf(body);
      for (const mesh of meshes) {
        this.drawnAt(mesh, moved, mesh.matrix);
        this.uncarried.set(mesh, mesh.matrix.clone());
        if (this.carried) mesh.matrix.premultiply(this.carried);
        mesh.updateMatrixWorld(true);
      }
    }
    return true;
  }

  private moveOf({ transform }: ResolvedBody): THREE.Matrix4 {
    return new THREE.Matrix4().fromArray(transform).premultiply(this.place).multiply(this.unplace);
  }

  /** Where a mesh of a body that has moved so goes, before anything carries the whole part. */
  private drawnAt(mesh: THREE.Mesh, moved: THREE.Matrix4, into: THREE.Matrix4): THREE.Matrix4 {
    const placed: unknown = mesh.userData.placed;
    const frame: unknown = mesh.userData.carriedBy;
    // What another part draws has a frame of its own, so the move is taken out to the scene first.
    if (placed instanceof THREE.Matrix4 && frame instanceof THREE.Matrix4) return into.copy(frame).multiply(moved).multiply(frame.clone().invert()).multiply(placed);
    return placed instanceof THREE.Matrix4 ? into.multiplyMatrices(placed, moved) : into;
  }

  /** Move the whole part from where it was placed. Its bodies keep their pose. */
  carry(by: THREE.Matrix4): void {
    this.carried = by;
    for (const mesh of this.meshes) {
      const uncarried = this.uncarried.get(mesh);
      if (uncarried) mesh.matrix.multiplyMatrices(by, uncarried);
      mesh.updateMatrixWorld(true);
    }
  }

  /** The part's own frame, millimetres, to the scene where it was placed. */
  get partToScene(): THREE.Matrix4 | null {
    return this.placed && new THREE.Matrix4().multiplyMatrices(this.placed, this.place);
  }

  /** The box round all of it where it now is, in the scene. */
  bounds(): THREE.Box3 {
    const box = new THREE.Box3();
    for (const mesh of this.meshes) {
      mesh.updateMatrixWorld(true);
      box.expandByObject(mesh);
    }
    const toScene = this.meshes.length === 0 && this.partToScene;
    if (!toScene) return box;
    for (const { drawnBounds } of partPieces(this.definition, this.part.values)) {
      for (const { min, max } of drawnBounds) box.union(new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max)).applyMatrix4(toScene));
    }
    return box;
  }

  boxes(sceneToFrame: THREE.Matrix4): THREE.Box3[] {
    const to = new THREE.Matrix4();
    return [...this.bodies.values()].map((meshes) => meshes.reduce((box, mesh) => {
      const uncarried = this.uncarried.get(mesh);
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const { boundingBox } = mesh.geometry;
      return uncarried && boundingBox ? box.union(boundingBox.clone().applyMatrix4(to.multiplyMatrices(sceneToFrame, uncarried))) : box;
    }, new THREE.Box3()));
  }

  solid(sceneToFrame: THREE.Matrix4, values?: PartInstance["values"]): readonly OBB[] | null {
    const poses = values ? this.poser?.(values) : this.posed;
    if (!poses) return null;
    return poses.flatMap((body) => {
      const moved = this.moveOf(body);
      const [own, riders] = [new THREE.Box3(), new Array<OBB>()];
      let at: THREE.Matrix4 | null = null;
      for (const mesh of this.bodies.get(body.id) ?? []) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const { boundingBox } = mesh.geometry;
        if (!boundingBox || boundingBox.isEmpty()) continue;
        const where = this.drawnAt(mesh, moved, new THREE.Matrix4()).premultiply(sceneToFrame);
        if (mesh.userData.carriedBy !== undefined) riders.push(turnedBox(boundingBox, where));
        else {
          own.union(boundingBox);
          at = where;
        }
      }
      return at ? [turnedBox(own, at), ...riders] : riders;
    });
  }

  /**
   * How much of a move, 0 to 1, its bodies can make before one meets one of
   * these people. `values` says how it is posed that far along. It stops at a
   * pose its joints can't hold, unless the move carries on `past` those.
   */
  clearOf(feet: readonly THREE.Vector3[], values: (share: number) => PartInstance["values"], past = false): number {
    if (feet.length === 0) return 1;
    const { placed } = this;
    if (!placed) return 1;
    // Someone may have driven it away, and its bodies are posed where it was placed.
    const toPart = placed.clone().invert();
    const toHere = this.carried ? toPart.clone().multiply(this.carried.clone().invert()) : toPart;
    const [from, to] = [values(0), values(1)];
    let last: readonly OBB[] | null = null;
    const degrees = this.definition.instanceParams.reduce((most, { name, kind }) => (kind === "angle" ? Math.max(most, Math.abs(Number(to[name] ?? 0) - Number(from[name] ?? 0))) : most), 0);
    return clearOfPeople(feet.map((at) => at.clone().applyMatrix4(toHere)), degrees, (share) => {
      const there = this.solid(toPart, values(share));
      if (past) last = there ?? last;
      return there ?? last;
    });
  }

  /** A shadow is drawn again only when something settles, so what is rolling has none. */
  castShadows(on: boolean): void {
    for (const mesh of this.meshes) mesh.castShadow = on;
  }

  /** Point `ray` at a spot on its surface from just outside, to ask whether the scene draws it there. */
  touch(ray: THREE.Raycaster): boolean {
    const [mesh] = this.meshes;
    const at = mesh?.geometry.getAttribute("position");
    if (!mesh || !at || at.count < 3) return false;
    const [a, b, c] = [0, 1, 2].map((i) => new THREE.Vector3().fromBufferAttribute(at, mesh.geometry.index?.getX(i) ?? i).applyMatrix4(mesh.matrixWorld));
    if (!a || !b || !c) return false;
    const face = new THREE.Triangle(a, b, c);
    const out = face.getNormal(new THREE.Vector3());
    ray.set(face.getMidpoint(new THREE.Vector3()).addScaledVector(out, 0.005), out.negate());
    ray.near = 0;
    ray.far = 0.01;
    return true;
  }

  shown(): boolean {
    return this.restore !== null;
  }

  /** How a hand takes hold of what an interaction moves, going on from `at`. The points are the scene's. */
  hold(interaction: Usable, now: PartInstance["values"], reach: { at: number; turn: number; eye: THREE.Vector3; facing: THREE.Vector3 }, seconds: number): HandHold | null {
    if (!this.pose(now)) return null;
    const inPart = this.partToScene;
    if (!inPart) return null;
    // Someone may have driven it since it was placed.
    if (this.carried) inPart.premultiply(this.carried);
    inPart.invert();
    const point = (p: THREE.Vector3) => p.clone().applyMatrix4(inPart).toArray();
    let found: ReturnType<typeof interactionGrip>;
    try {
      found = interactionGrip(this.definition, now, interaction, { at: reach.at, turn: reach.turn, eye: point(reach.eye), facing: point(reach.facing) });
    } catch {
      // It jams on the way there: there is nothing to follow.
      return null;
    }
    const frame = found && (this.bodies.get(found.body)?.[0] ?? (this.meshes.length === 0 ? this.still : null));
    return found && frame ? { grip: handGrip(found.grip, this.place, (dim) => resolveDim(this.definition, now, dim)), frame, seconds } : null;
  }

  /** Swap the part's still drawing for this one. False when the part isn't showing. */
  show(root: THREE.Object3D): boolean {
    if (this.restore) return true;
    if (this.meshes.length === 0) return false;
    const restore = this.host.hide(this.part.id);
    if (restore.length === 0) return false;
    const back = [...restore];
    this.restore = back;
    const own = this.meshes.length;
    for (const { mesh, ride } of this.host.riders?.(this.part.id, back) ?? []) this.join(mesh, ride);
    // What just joined goes where the bodies are now, before anything carries them.
    if (this.meshes.length > own) this.pose(this.values);
    root.add(...this.meshes);
    return true;
  }

  /** Something another part draws goes with one of this part's bodies: the one it names, or the one it is nearest. */
  private join(mesh: THREE.Mesh, ride: RideOf): void {
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    this.meshes.push(mesh);
    if (ride === "stays") return;
    // As drawn, before anything moved.
    const drawn = (m: THREE.Mesh) => {
      m.geometry.computeBoundingBox();
      const placed: unknown = m.userData.placed;
      return (m.geometry.boundingBox?.clone() ?? new THREE.Box3()).applyMatrix4(placed instanceof THREE.Matrix4 ? placed : m.matrix);
    };
    const at = drawn(mesh).getCenter(new THREE.Vector3());
    let carrier = ride ? this.bodies.get(ride.piece) : undefined;
    if (!carrier) {
      let nearest = Infinity;
      for (const meshes of this.bodies.values()) {
        const away = Math.min(...meshes.filter((m) => m.userData.carriedBy === undefined).map((m) => drawn(m).distanceToPoint(at)));
        if (away < nearest) [carrier, nearest] = [meshes, away];
      }
    }
    const frame: unknown = carrier?.[0]?.userData.placed;
    if (!carrier || !(frame instanceof THREE.Matrix4)) return;
    mesh.userData.placed = mesh.matrix.clone();
    mesh.userData.carriedBy = frame;
    carrier.push(mesh);
  }

  /** `restoreStill` is false when the still drawing has itself been replaced. */
  dispose(restoreStill: boolean): void {
    if (restoreStill) for (const back of this.restore ?? []) back();
    this.restore = null;
    dropMeshes(this.meshes);
  }
}

/**
 * Using parts while walking: what the walker faces, what they stand on, and
 * the parts now moving. The rules live in the kernel's `PartPlay`; this draws
 * them. Nothing here edits the model, and `stop` puts every part back.
 *
 * Each frame costs the parts in motion, plus one short ray against what is
 * within reach every tenth of a second.
 */
export class WalkPlay implements SharedDriving {
  readonly root = new THREE.Group();
  /** Whether this walker may use something by hand now. Null: always. */
  allows: ((id: string, useId: string) => boolean) | null = null;
  play: PartPlay;
  /** What the model's links turn on and off in this walk. */
  private links: EffectRun | null = null;
  private readonly rigs = new Map<string, Rig>();
  private readonly ray = new THREE.Raycaster();
  private readonly direction = new THREE.Vector3();
  private sinceAim = Infinity;
  private prompt: WalkPrompt | null = null;
  private standable: ReadonlySet<string> | null = null;
  private readonly lastFoot = new THREE.Vector3(Infinity, Infinity, Infinity);
  private standingOn: string | null = null;
  private wasAirborne = false;
  /** Parts driven in this walk, where each was left. */
  private readonly driven = new Map<string, DrivenPart>();
  /** Parts nearby that could be driven. */
  private readonly approached = new Map<string, DrivenPart | null>();
  /** Every part to drive, by where the model has it, on one level: what is near is asked in plan. */
  private drivable: WalkNear<WalkUsable> | null = null;
  private ride: Ride | null = null;
  /** What moves while it runs, and where the model has it in plan (m). */
  private followers: readonly { readonly id: string; readonly x: number; readonly z: number }[] | null = null;
  /** Parts someone else has moved that are not at rest here yet, or that they still drive. */
  private readonly peers = new Map<string, PeerDrive>();
  /** Parts nobody drives any more whose wheels are still coming straight. */
  private readonly straightening = new Set<string>();
  /** What this walker last said of a part they drove. */
  private lastSaid: WalkState | undefined;
  /** Who has a hand on what they moved, by part and use: null for the walker here. It doesn't stop for them. */
  private readonly inHand = new Map<string, string | null>();
  private readonly eye = new THREE.Vector3();
  private readonly middle = new THREE.Vector3();

  constructor(private readonly host: WalkPlayHost) {
    this.root.name = "walk-play";
    this.play = this.newPlay();
  }

  private newPlay(): PartPlay {
    return new PartPlay((id) => {
      const found = this.host.part(id);
      const uses = this.host.usesOf?.(id);
      if (found) return { definition: found.definition, values: found.part.values, ...(uses ? { uses } : {}) };
      return uses && uses.length > 0 ? { uses, values: {} } : null;
    }, () => this.host.usableIds?.() ?? this.host.partIds(), (event) => {
      // A signal moves it, or it goes back: nobody has a hand on it.
      if (event.cause === "signal" || event.cause === "returned") this.inHand.delete(handKey(event.element, event.use));
      this.host.used?.(event);
    });
  }

  /** Someone used this, here (null) or somewhere else. */
  private took(id: string, use: Usable, who: string | null): void {
    const definition = this.host.part(id)?.definition;
    if (definition && use.mover === undefined && movedByHand(definition, this.play.valuesOf(id), use)) this.inHand.set(handKey(id, use.id), who);
    else this.inHand.delete(handKey(id, use.id));
  }

  /** How much of its step a used part can make before it meets someone. Whoever moves it by hand is not in its way. */
  private clearOf(id: string, use: Usable, values: (share: number) => PartInstance["values"], walker: GameWalkController): number {
    const rig = this.rig(id);
    if (!rig) return 1;
    const hand = this.inHand.get(handKey(id, use.id));
    const feet = (this.host.people?.() ?? []).flatMap((person) => (person.connection === hand ? [] : [person.feet]));
    const here = hand === null ? null : walker.pose();
    if (here) feet.push(new THREE.Vector3(here.x, here.y, here.z));
    return rig.clearOf(feet, values, true);
  }

  /** Follow what the model's links turn on and off, until the walk ends. */
  connect(links: EffectRun): void {
    this.links = links;
    this.play.connect(links);
    this.linksChanged();
  }

  /** The links changed, or are known at last: look again at what runs, and at what the walker faces. */
  linksChanged(): void {
    this.followers = null;
    this.sinceAim = Infinity;
  }

  /** Set what runs near the walker going, and leave the rest. Costs the things that can run, a few times a second. */
  private runNear({ x, z }: THREE.Vector3): void {
    this.followers ??= [...this.host.followers?.() ?? []].flatMap((id) => {
      const at = this.host.part(id)?.part.position;
      if (at) return [{ id, x: at.x * MM, z: -at.y * MM }];
      const box = this.host.bounds?.(id);
      const middle = box?.getCenter(new THREE.Vector3());
      return middle ? [{ id, x: middle.x, z: middle.z }] : [];
    });
    for (const follower of this.followers) {
      if (Math.hypot(follower.x - x, follower.z - z) < RUN_M) this.play.started(follower.id);
      else this.play.rest(follower.id);
    }
  }

  private usesOf(id: string): readonly Usable[] {
    if (this.host.usesOf) return this.host.usesOf(id);
    const definition = this.host.part(id)?.definition;
    return definition ? playInteractions(definition) : [];
  }

  /** What the walker would do by pressing the use key now. */
  current(): WalkPrompt | null {
    return this.prompt;
  }

  /** Use what the walker faces. Null when they face nothing they can use. */
  use(walker: GameWalkController, camera: THREE.Camera, delta = 0): WalkPartUse | null {
    const { ride } = this;
    if (ride) return delta || !this.getOff(ride, walker) || !this.prompt ? null : { prompt: this.prompt, state: 0, local: true };
    // The walker may have turned since the last look.
    this.aim(walker, camera);
    const prompt = this.prompt;
    if (prompt?.interactionId === DRIVE_USE_ID) return delta || !this.getOn(prompt.partId, walker, camera) ? null : { prompt, state: 1, local: true };
    const use = prompt && this.interaction(prompt.partId, prompt.interactionId);
    if (!prompt || !use || (delta && !use.level) || this.allows?.(prompt.partId, prompt.interactionId) === false) return null;
    const { level } = use;
    const at = this.play.valueOf(prompt.partId, use);
    const hold = (level ?? use.states) ? this.hold(prompt, use, at, delta || 1, camera.position) : null;
    // The hand sets off at once, and what it moves goes as the fingers close on it.
    if (!this.play.use(prompt.partId, prompt.interactionId, level && useStep(use, at, delta || 1), "used", undefined, HAND_LEAD_SECONDS)) return null;
    this.took(prompt.partId, use, null);
    this.sinceAim = Infinity;
    return { prompt, state: Math.max(level ? -Infinity : 0, this.play.valueOf(prompt.partId, use)), hold };
  }

  private hold(prompt: WalkPrompt, use: Usable, at: number, turn: number, eye: THREE.Vector3): HandHold | null {
    // What an add-on's mover draws, it says how to hold.
    const rig = use.mover === undefined ? this.rig(prompt.partId) : null;
    if (!rig) return null;
    return rig.hold(use, this.play.valuesOf(prompt.partId), { at, turn, eye, facing: prompt.at }, holdSeconds(use, HAND_LEAD_SECONDS));
  }

  /** The name of what the walker is driving, null when they are on their feet. */
  driving(): string | null {
    return this.ride?.driven.drive.name ?? null;
  }

  /** What the hands of someone driving hold: null when they are on their feet. */
  holding(): Held | null {
    return this.ride?.driven.hands ?? null;
  }

  /** Whether they drove this part, so it is not where the model has it. */
  drove(id: string): boolean {
    return this.driven.has(id);
  }

  said(): WalkState | undefined {
    return this.ride ? this.driveState(this.ride.driven, 1) : this.lastSaid;
  }

  /** Every part driven in this walk and where it was left, for someone who joins. What someone else drives is theirs to tell. */
  driveStates(): WalkState[] {
    const out: WalkState[] = [];
    for (const [id, driven] of this.driven) {
      if (this.peers.get(id)?.by) continue;
      const state = this.driveState(driven, this.ride?.driven === driven ? 1 : 0);
      if (state) out.push(state);
    }
    return out;
  }

  private driveState(driven: DrivenPart, value: 0 | 1): WalkState | undefined {
    const { id, drive } = driven;
    const { xMm, yMm, headingDeg } = this.peers.get(id)?.to ?? driven.state;
    const heard = this.peers.get(id)?.controls ?? {};
    const { backMm, frontMm } = this.peers.get(id)?.floor ?? driven.floorNow();
    const hundredth = (n: number) => Math.round(n * 100) / 100;
    const controls = Object.fromEntries((drive.controls ?? []).flatMap(({ param }) => {
      // Where it is going, not where it is: this may be the last word on something still moving.
      const at = heard[param] ?? this.play.goalOf(id, param);
      return typeof at === "number" ? [[param, at] as const] : [];
    }));
    return { id, use: DRIVE_USE_ID, value, drive: { pose: { xMm: hundredth(xMm), yMm: hundredth(yMm), headingDeg: hundredth(driveHeading(headingDeg)) }, floor: { backMm: hundredth(backMm), frontMm: hundredth(frontMm) }, controls } };
  }

  /**
   * Where others have the parts they drive. The hub passes on one driver for a
   * part, so whoever says they are at the wheel is. Anyone else's word counts
   * only for a part that nobody here has seen move.
   */
  hear(states: readonly WalkState[], from: WalkSender): void {
    for (const { id, use, value, drive: said } of states) {
      if (use !== DRIVE_USE_ID || !said) continue;
      const aboard = value === 1;
      const known = this.peers.get(id);
      const theirs = known?.by?.connection === from.connection;
      if (!aboard && !theirs && (known || this.driven.has(id))) continue;
      const drive = this.driveOf(id);
      const rig = drive && this.rig(id);
      const driven = rig && (this.driven.get(id) ?? this.approached.get(id) ?? DrivenPart.of(id, drive, rig));
      const definition = this.host.part(id)?.definition;
      if (!rig || !driven || !definition) continue;
      const shown = rig.shown();
      if (!rig.show(this.root)) continue;
      if (!shown) {
        // Whatever goes along with it is drawn now, and is as tall as it is.
        this.fit(driven, rig);
        this.host.settled();
      }
      if (aboard && !theirs) this.left(from.connection);
      const first = known?.first ?? !this.driven.has(id);
      this.driven.set(id, driven);
      const controls = readDriveControls(definition, drive, said.controls ?? {});
      this.peers.set(id, {
        by: aboard ? from : null, to: said.pose, floor: said.floor, first, rolling: known?.rolling ?? false,
        // Each control by itself: someone may have worked the forks here before hearing where the truck was left.
        controls: aboard || theirs ? controls : Object.fromEntries(Object.entries(controls).filter(([param]) => !this.play.worked(id, param))),
      });
    }
  }

  left(connection: string): void {
    for (const peer of this.peers.values()) if (peer.by?.connection === connection) peer.by = null;
  }

  seatOf(connection: string): ReturnType<SharedDriving["seatOf"]> {
    for (const [id, { by, first }] of this.peers) {
      const driven = by?.connection === connection && !first ? this.driven.get(id) : undefined;
      if (driven) return { eyes: driven.eye(this.eye), topM: driven.topM(), standing: driven.drive.standing === true };
    }
    return null;
  }

  /** Carry what others drive on toward where they have it. True when anything moved. */
  private follow(seconds: number, walker: GameWalkController): boolean {
    let any = false;
    for (const [id, peer] of this.peers) {
      // Two people got on at once and they had it first.
      if (this.ride?.driven.id === id && peer.by) this.giveUp(this.ride, walker);
      const driven = this.driven.get(id);
      const rig = this.rig(id);
      if (!driven || !rig) {
        this.peers.delete(id);
        continue;
      }
      const worked = this.followControls(id, peer, rig, seconds);
      if (worked) this.fit(driven, rig);
      const from = driven.state;
      const moved = driven.follow(peer.to, peer.floor, seconds, peer.first);
      if (moved) rig.carry(driven.carry);
      const turned = this.turnWheels(driven, rig, peer.first ? { rolledMm: 0, seconds, steer: 0 } : { from, to: driven.state, seconds });
      const rolling = moved || turned;
      if (rolling !== peer.rolling) {
        peer.rolling = rolling;
        rig.castShadows(!rolling);
        this.host.settled();
      }
      peer.first = false;
      any ||= moved || worked || turned;
      if (!moved && !worked && !turned && !peer.by) this.peers.delete(id);
    }
    for (const id of this.straightening) {
      const driven = this.driven.get(id);
      const rig = this.rig(id);
      if (driven && rig && driven !== this.ride?.driven && !this.peers.has(id) && this.turnWheels(driven, rig, { rolledMm: 0, seconds, steer: 0 })) any = true;
      else {
        this.straightening.delete(id);
        this.host.settled();
      }
    }
    if (!any) return false;
    walker.setMovers(this.movers());
    // It may be what the walker stands on.
    walker.unsettle();
    return true;
  }

  /**
   * What the drive sets by itself as it goes: by what its driver's step
   * covered, or by where someone watching saw it go. True when something turned.
   */
  private turnWheels(driven: DrivenPart, rig: Rig, move: DriveOwnMove | DriveSeenMove): boolean {
    const { id, drive, followers } = driven;
    if (!followers) return false;
    const values = this.play.valuesOf(id);
    const next = stepDriveFollowers(drive, followers, values, move);
    if (!next || !rig.pose({ ...values, ...next })) return false;
    this.play.put(id, next);
    // A hand can be on the wheel that steers, and a cab on the piece it steers.
    driven.sit(rig);
    return true;
  }

  /**
   * Read a part's bodies again after one moved. What it bumps into is measured
   * with its wheels straight, so steering beside a wall can't wedge it there.
   */
  private fit(driven: DrivenPart, rig: Rig): boolean {
    const { values } = rig;
    const straight = this.straight(driven);
    const turned = Object.entries(straight).some(([param, at]) => values[param] !== undefined && values[param] !== at);
    if (!turned || !rig.pose({ ...values, ...straight })) return driven.fit(rig);
    const fits = driven.fit(rig);
    rig.pose(values);
    driven.sit(rig);
    return fits;
  }

  private straight({ followers }: DrivenPart): Record<string, number> {
    const { rolled, steered } = followers ?? {};
    return { ...(rolled ? { [rolled.param]: rolled.start } : {}), ...(steered ? { [steered.param]: 0 } : {}) };
  }

  private followControls(id: string, peer: PeerDrive, rig: Rig, seconds: number): boolean {
    const values = this.play.valuesOf(id);
    const definition = this.host.part(id)?.definition;
    const next: Record<string, number> = {};
    for (const control of this.driven.get(id)?.drive.controls ?? []) {
      const to = peer.controls[control.param];
      const limits = definition && driveControlLimits(definition, control);
      if (to === undefined || !limits) continue;
      const from = this.controlAt(id, control.param, limits);
      if (!peer.by && this.play.goalOf(id, control.param) !== this.play.valuesOf(id)[control.param]) {
        // Someone worked it after the driver got off, so that is the later word.
        peer.controls = Object.fromEntries(Object.entries(peer.controls).filter(([param]) => param !== control.param));
        continue;
      }
      if (from === to) continue;
      const near = peer.first || Math.abs(to - from) < THERE * (limits.max - limits.min);
      next[control.param] = near ? to : from + (to - from) * (1 - Math.exp(-seconds * FOLLOW_RATE));
    }
    if (Object.keys(next).length === 0) return false;
    if (!rig.pose({ ...values, ...next })) {
      // Its joints won't go there in this copy of the model, so it stays.
      peer.controls = {};
      return false;
    }
    this.play.put(id, next);
    return true;
  }

  /** Someone else has the seat: step down beside it, or back to where they got on. */
  private giveUp(ride: Ride, walker: GameWalkController): void {
    if (this.getOff(ride, walker)) return;
    const { eyeHeight = 0 } = walker.pose() ?? {};
    walker.stepOff(ride.from.clone().setY(ride.from.y - eyeHeight));
    this.endRide(walker);
  }

  private getOn(id: string, walker: GameWalkController, camera: THREE.Camera): boolean {
    const peer = this.peers.get(id);
    const drive = this.driveOf(id);
    const rig = this.rig(id);
    if (!drive || !rig || peer?.by) return false;
    const driven = this.driven.get(id) ?? this.approached.get(id) ?? DrivenPart.of(id, drive, rig);
    if (!driven) return false;
    const shown = rig.shown();
    if (!rig.show(this.root)) return false;
    if (!shown) this.host.settled();
    // Whatever goes along with it is drawn now, and can run into things too.
    this.fit(driven, rig);
    const keys = new Set<string>();
    const press = (e: KeyboardEvent) => { if (!e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) keys.add(e.code); };
    const release = (e: KeyboardEvent) => { keys.delete(e.code); };
    const drop = () => keys.clear();
    const page = typeof window === "undefined" ? null : window;
    page?.addEventListener("keydown", press);
    page?.addEventListener("keyup", release);
    page?.addEventListener("blur", drop);
    this.driven.set(id, driven);
    if (peer) {
      // It was still on its way to where they left it.
      driven.follow(peer.to, peer.floor, 0, true);
      rig.carry(driven.carry);
      rig.castShadows(true);
      this.peers.delete(id);
    }
    this.ride = {
      driven, keys, controls: driveControls(drive), from: camera.position.clone(), aboard: 0, yaw: driven.yaw(), eye: new THREE.Vector3(Infinity, Infinity, Infinity), rolling: false, redrawn: false,
      stop: () => {
        page?.removeEventListener("keydown", press);
        page?.removeEventListener("keyup", release);
        page?.removeEventListener("blur", drop);
      },
    };
    // What it runs into doesn't include itself.
    walker.setMovers(this.movers());
    driven.start((radius) => this.around(driven, walker, radius));
    walker.ride(driven.yaw());
    this.sinceAim = Infinity;
    return true;
  }

  /** Step down beside it, wherever there is room to stand. False when there is none. */
  private getOff(ride: Ride, walker: GameWalkController): boolean {
    const room = this.landing(ride.driven, walker);
    if (!room) return false;
    walker.stepOff(room);
    this.endRide(walker);
    return true;
  }

  /**
   * Where someone who gets off stands: on the ground beside it when that is a
   * short way down, else on a floor beside it at the height they are at, else
   * on what they drive it from, if they stand to drive. Null when none has room.
   */
  private landing(driven: DrivenPart, walker: GameWalkController): THREE.Vector3 | null {
    const body = { eyeHeightM: walker.pose()?.eyeHeight ?? 0, radiusM: 0.3 };
    const from = driven.middle(this.middle).clone();
    const beside = (at: THREE.Vector3, up: number, across: readonly number[]) => {
      for (const clear of across) for (const spot of driven.beside(clear, up)) {
        const room = findRoom(walker.collidersNear(spot.x, spot.z, Math.hypot(spot.x - at.x, spot.z - at.z) + 0.5), spot, at, body);
        if (room) return room;
      }
      return null;
    };
    const { footUp } = driven;
    const down = footUp > CLIMB_DOWN_M ? null : beside(from, 0, [BESIDE_M]);
    if (down || footUp < STEP_DOWN_M) return down;
    const stands = driven.footing(this.eye).clone();
    const across = beside(from.setY(stands.y), footUp, ACROSS_M);
    if (across || !driven.drive.standing) return across;
    return roomAt([...this.rig(driven.id)?.meshes ?? [], ...walker.collidersNear(stands.x, stands.z, 0.5)], stands, body);
  }

  private endRide(walker: GameWalkController | null): void {
    const { ride } = this;
    if (!ride) return;
    this.ride = null;
    ride.stop();
    ride.driven.state = { ...ride.driven.state, speedMmPerSec: 0 };
    this.lastSaid = this.driveState(ride.driven, 0);
    if (walker && ride.driven.followers?.steered) this.straightening.add(ride.driven.id);
    if (ride.rolling) this.rig(ride.driven.id)?.castShadows(true);
    if (!walker) return;
    if (ride.rolling) this.host.settled();
    walker.setMovers(this.movers());
    walker.unsettle();
    this.sinceAim = Infinity;
  }

  /** Where a control stands now: what play or the model says, else its parameter's default. */
  private controlAt(id: string, param: string, limits: { readonly min: number }): number {
    const at = this.play.valuesOf(id)[param] ?? this.host.part(id)?.definition.instanceParams.find((p) => p.name === param)?.default;
    return typeof at === "number" ? at : limits.min;
  }

  private around(driven: DrivenPart, walker: GameWalkController, radius: number): THREE.Object3D[] {
    const { x, z } = driven.middle(this.middle);
    return walker.collidersNear(x, z, radius);
  }

  /** One frame at the wheel. True when anything moved. */
  private drive(ride: Ride, seconds: number, walker: GameWalkController): boolean {
    const { driven, controls, keys } = ride;
    const { id } = driven;
    const rig = this.rig(id);
    if (!rig) return false;
    const near = (radius: number) => this.around(driven, walker, radius);
    driven.people = (this.host.people?.() ?? []).map(({ feet }) => feet);
    const straight = this.straight(driven);
    if (ride.redrawn) driven.lookRound(near);
    ride.redrawn = false;
    let worked = false;
    for (const control of controls) {
      const direction = Number(keys.has(`Key${control.keys[0]}`)) - Number(keys.has(`Key${control.keys[1]}`));
      const definition = direction ? this.host.part(id)?.definition : undefined;
      const limits = definition && driveControlLimits(definition, control);
      if (!limits) continue;
      const values = this.play.valuesOf(id);
      const value = this.controlAt(id, control.param, limits);
      const whole = stepDriveControl(control, value, direction, seconds, limits);
      if (whole === value) continue;
      const share = rig.clearOf(driven.people, (part) => ({ ...values, ...straight, [control.param]: value + (whole - value) * part }));
      const next = share === 1 ? whole : value + (whole - value) * share;
      // Something is in its way, or its joints won't go there: it stays.
      if (next === value || !rig.pose({ ...values, [control.param]: next })) continue;
      this.fit(driven, rig);
      if (driven.fitsHere(near)) {
        this.play.put(id, { [control.param]: next });
        worked = true;
      } else {
        rig.pose(values);
        this.fit(driven, rig);
      }
    }
    const { throttle, steer, brake } = walker.steering();
    const moved = driven.step({ throttle, steer, brake }, seconds, near);
    if (moved) rig.carry(driven.carry);
    const turned = this.turnWheels(driven, rig, { ...driven.travel, steer });
    const rolling = driven.state.speedMmPerSec !== 0 || turned;
    if (rolling !== ride.rolling) {
      ride.rolling = rolling;
      rig.castShadows(!rolling);
      this.host.settled();
    }
    const boarding = ride.aboard < 1;
    const yaw = driven.yaw();
    // A platform going up, or a cab turning, takes the driver along though the part stands still.
    if (!boarding && yaw === ride.yaw && driven.eye(this.eye).equals(ride.eye)) return moved || worked || turned;
    ride.eye.copy(driven.eye(this.eye));
    ride.aboard = Math.min(1, ride.aboard + seconds / BOARD_SECONDS);
    walker.carry(this.eye.lerpVectors(ride.from, this.eye, THREE.MathUtils.smoothstep(ride.aboard, 0, 1)), yaw - ride.yaw);
    ride.yaw = yaw;
    return true;
  }

  /** Someone else in the walk used a part: move it here too. Refused unless it is within their reach. */
  receive(id: string, interactionId: string, state: number, eye: THREE.Vector3, reached?: readonly UseState[], connection = ""): boolean {
    const use = this.interaction(id, interactionId);
    if (use?.trigger !== "use" || !this.near(id, [eye])) return false;
    if (!this.play.use(id, interactionId, state, "peer", reached)) return false;
    this.took(id, use, connection);
    return true;
  }

  private driveOf(id: string): PartDrive | null {
    const definition = this.host.part(id)?.definition;
    return definition ? driveOf(definition) : null;
  }

  private interaction(id: string, interactionId: string): Usable | undefined {
    return this.usesOf(id).find((i) => i.id === interactionId);
  }

  private near(id: string, eyes: readonly THREE.Vector3[], reach = REACH_M + 0.5): boolean {
    const box = this.host.bounds?.(id)?.clone() ?? new THREE.Box3();
    const drawn = this.rig(id)?.bounds();
    if (drawn && !drawn.isEmpty()) box.union(drawn);
    return !box.isEmpty() && eyes.some((eye) => box.distanceToPoint(eye) <= reach);
  }

  /** Advance one frame. True when something drawn changed. */
  step(seconds: number, walker: GameWalkController, camera: THREE.Camera): boolean {
    // Leaving for somewhere else gets off first.
    if (this.ride && !walker.isRiding()) this.endRide(walker);
    const followed = this.follow(seconds, walker);
    const drove = this.ride ? this.drive(this.ride, seconds, walker) : false;
    this.stand(walker);
    const eyes = () => [camera.position, ...(this.host.people?.() ?? []).map(({ feet }) => feet.clone().setY(feet.y + EYE_M))];
    const { moved, settled } = this.play.step(seconds, (id, mm) => this.host.near?.(id, mm, eyes()) ?? this.near(id, eyes(), mm * MM), (id, use, values) => this.clearOf(id, use, values, walker));
    const drawn = moved.filter((id) => this.draw(id));
    for (const id of drawn) {
      const rig = this.rig(id);
      if (rig) this.driven.get(id)?.sit(rig);
    }
    if (drawn.length > 0) {
      walker.setMovers(this.movers());
      // What moved may be what the walker stands on.
      walker.unsettle();
    }
    if (settled && drawn.length > 0) this.host.settled();
    this.sinceAim += seconds;
    if (this.sinceAim >= AIM_SECONDS) {
      this.runNear(camera.position);
      this.aim(walker, camera);
    }
    return drove || followed || moved.length > 0;
  }

  /** The model was drawn again: put the parts still in use back where play has them. */
  redraw(walker: GameWalkController): void {
    for (const rig of this.rigs.values()) rig.dispose(false);
    this.rigs.clear();
    this.standable = null;
    this.standingOn = null;
    this.followers = null;
    this.play.modelChanged();
    this.approached.clear();
    this.drivable = null;
    for (const [id, was] of this.driven) {
      const drive = this.driveOf(id);
      const rig = drive && this.rig(id);
      const driven = drive && rig && (was.drivenBy(drive, rig.definition) ? was : DrivenPart.of(id, drive, rig)?.goOnFrom(was));
      if (rig && driven && this.fit(driven, rig) && rig.show(this.root) && this.fit(driven, rig)) {
        rig.carry(driven.carry);
        this.driven.set(id, driven);
        if (this.ride?.driven === was) this.ride = { ...this.ride, driven, controls: driveControls(drive), rolling: false, redrawn: true };
        continue;
      }
      this.driven.delete(id);
      this.peers.delete(id);
      if (this.ride?.driven !== was) continue;
      walker.stepOff(was.middle(this.middle));
      this.endRide(walker);
    }
    for (const id of this.play.usedIds()) this.draw(id);
    walker.setMovers(this.movers());
    this.sinceAim = Infinity;
  }

  /** Put every part back and go on walking. What people turned on or off goes back too. */
  restart(walker: GameWalkController): void {
    const { ride, links } = this;
    // What they drive goes back too, so they get off it first.
    if (ride && !this.getOff(ride, walker)) {
      walker.stepOff(ride.driven.middle(this.middle));
      this.endRide(walker);
    }
    this.stop();
    if (links) {
      links.startOver();
      this.connect(links);
    }
    walker.setMovers([]);
    walker.invalidateColliders();
    this.host.settled();
  }

  stop(): void {
    this.endRide(null);
    this.straightening.clear();
    this.lastSaid = undefined;
    this.peers.clear();
    this.driven.clear();
    this.approached.clear();
    this.drivable = null;
    for (const rig of this.rigs.values()) rig.dispose(true);
    this.rigs.clear();
    this.standable = null;
    this.followers = null;
    this.standingOn = null;
    this.wasAirborne = false;
    this.lastFoot.set(Infinity, Infinity, Infinity);
    this.play.connect(null);
    this.links = null;
    this.play = this.newPlay();
    this.inHand.clear();
    this.prompt = null;
  }

  private movers(): THREE.Mesh[] {
    const ridden = this.ride?.driven.id;
    return [...this.rigs.values()].flatMap((rig) => (rig.shown() && rig.part.id !== ridden ? rig.meshes : []));
  }

  private rig(id: string): Rig | null {
    let rig = this.rigs.get(id);
    if (!rig) {
      const found = this.host.part(id);
      if (!found) return null;
      rig = new Rig(this.host, found.part, found.definition);
      rig.pose(this.play.valuesOf(id));
      this.rigs.set(id, rig);
    }
    return rig;
  }

  /** False when its bodies aren't what moves: it has a mover of its own, or isn't a part. */
  private draw(id: string): boolean {
    const uses = this.usesOf(id);
    if (uses.some((i) => i.mover !== undefined)) this.host.move?.(id, this.play.valuesOf(id));
    if (uses.every((i) => i.mover !== undefined)) return false;
    const rig = this.rig(id);
    if (!rig) return false;
    const shown = rig.shown();
    if (rig.show(this.root) && !shown) this.host.settled();
    rig.pose(this.play.valuesOf(id));
    return true;
  }

  /** The interaction a hit on a part sets off, by the body that was hit. */
  private found(id: string, hit: THREE.Intersection, ray: THREE.Raycaster, trigger: string): Usable | null {
    // One with a point to aim at is found by that point (walk-use.ts), and getting on is `toDrive`'s to find.
    const able = this.usesOf(id).filter((i) => i.trigger === trigger && !i.aim && i.id !== DRIVE_USE_ID);
    if (able.length === 0) return null;
    let body: unknown = hit.object.userData.bodyId;
    // The still drawing is one mesh. Its bodies, posed but not shown, say which one this is.
    if (body === undefined && able.some((i) => i.body !== undefined)) {
      body = ray.intersectObjects(this.rig(id)?.meshes ?? [], false)[0]?.object.userData.bodyId;
    }
    return able.find((i) => i.body !== undefined && i.body === body) ?? able.find((i) => i.body === undefined) ?? null;
  }

  private aim(walker: GameWalkController, camera: THREE.Camera): void {
    this.sinceAim = 0;
    const eye = camera.position;
    if (this.ride) {
      const { driven: { id, drive }, controls } = this.ride;
      const keys = controls.map((c) => ` · ${c.keys.join(" / ")} ${c.name}`).join("");
      this.prompt = { partId: id, interactionId: DRIVE_USE_ID, name: `${drive.name}${keys} · Space Brake`, action: "Get off", at: eye.clone() };
      return;
    }
    this.ray.set(eye, camera.getWorldDirection(this.direction));
    this.ray.near = 0;
    this.ray.far = REACH_M;
    const hit = this.ray.intersectObjects(walker.collidersNear(eye.x, eye.z, REACH_M), false)[0];
    const id = hit ? this.host.partIdOf(hit) : null;
    const interaction = hit && id !== null ? this.found(id, hit, this.ray, "use") : null;
    // A body with a use of its own is used. Anywhere else on a part to drive, open sides included, a person gets on.
    const ahead = interaction?.body === undefined
      ? this.toDrive(walker, this.ray.ray.clone(), hit && id !== null && this.driveOf(id) ? REACH_M : hit?.distance ?? REACH_M)
        // Up on a platform they see over its rails, so with nothing else to use it is what they stand on.
        ?? (interaction ? null : this.toDrive(walker, new THREE.Ray(eye.clone(), DOWN), REACH_M, true))
      : null;
    const driver = ahead && this.peers.get(ahead.id)?.by;
    if (ahead && driver) {
      const text = `${driver.name} is driving`;
      this.prompt = { partId: ahead.id, interactionId: DRIVE_USE_ID, name: ahead.drive.name, action: text, text, at: eye.clone(), idle: true };
      return;
    }
    if (ahead) {
      this.prompt = { partId: ahead.id, interactionId: DRIVE_USE_ID, name: ahead.drive.name, action: "Drive", at: eye.clone().addScaledVector(this.direction, ahead.away) };
      return;
    }
    if (!hit || id === null || !interaction) {
      this.prompt = null;
      return;
    }
    const without = this.play.able(id, interaction) ? null : this.host.without?.(id);
    this.prompt = {
      partId: id,
      interactionId: interaction.id,
      name: interaction.name,
      action: without ?? interactionAction(interaction, this.play.stateIndex(id, interaction)) ?? "Press",
      at: hit.point,
      ...(without ? { idle: true } : {}),
      ...(interaction.level ? { text: `${interaction.name}: ${this.play.valueOf(id, interaction)}${interaction.level.unit ?? ""} · − / +` } : {}),
      ...(this.host.part(id)?.definition.interactions || this.host.part(id)?.definition.positions ? {} : { contributed: true }),
    };
  }

  /** The nearest part to drive that `ray` looks at within `reach`. `standing`: only those driven standing up. */
  private toDrive(walker: GameWalkController, ray: THREE.Ray, reach: number, standing = false): { readonly id: string; readonly drive: PartDrive; readonly away: number } | null {
    this.drivable ??= new WalkNear(this.toDriveAt());
    let best: { readonly id: string; readonly drive: PartDrive; readonly away: number } | null = null;
    // What someone drove off is wherever they left it.
    const near = new Set([...this.drivable.within(this.middle.set(ray.origin.x, 0, ray.origin.z), NEAR_M).map(({ id }) => id), ...this.driven.keys()]);
    for (const id of near) {
      const drive = this.driveOf(id);
      if (!drive || (standing && !drive.standing)) continue;
      let at = this.driven.get(id) ?? this.approached.get(id);
      if (at === undefined) {
        const rig = this.rig(id);
        at = rig && DrivenPart.of(id, drive, rig);
        this.approached.set(id, at);
      }
      const away = at?.lookedAt(ray) ?? Infinity;
      if (away <= Math.min(reach, best?.away ?? Infinity) && this.drawn(id, walker)) best = { id, drive, away };
    }
    return best;
  }

  private *toDriveAt(): Generator<WalkUsable> {
    for (const id of this.host.partIds()) {
      const found = this.host.part(id);
      if (!found || !driveOf(found.definition)) continue;
      const { x, y } = found.part.position;
      yield { id, point: new THREE.Vector3(x * MM, 0, -y * MM), standoff: 0, visible: () => true };
    }
  }

  /** Whether the walk shows this part: a view can hide it, and a look through its open sides hits nothing of it. */
  private drawn(id: string, walker: GameWalkController): boolean {
    const rig = this.rig(id);
    if (!rig || rig.shown()) return rig !== null;
    if (!rig.touch(this.ray)) return false;
    const { x, z } = this.ray.ray.origin;
    return this.ray.intersectObjects(walker.collidersNear(x, z, 0.1), false).some((hit) => this.host.partIdOf(hit) === id);
  }

  /** Whether what was hit is made for climbing: a net, a climbing wall. Its own grip says how hands hold it. */
  climbable(hit: THREE.Intersection, ray: THREE.Raycaster): ClimbedPart | null {
    const id = this.host.partIdOf(hit);
    const climbed = id === null ? null : this.found(id, hit, ray, "climb");
    if (id === null || !climbed) return null;
    return climbed.grip ? { hold: (near) => this.rig(id)?.hold(climbed, this.play.valuesOf(id), { at: 0, turn: 1, eye: near, facing: near }, Infinity) ?? null } : {};
  }

  /** Feet coming down on something set off its `stand` interactions, once until they leave it. */
  private stand(walker: GameWalkController): void {
    this.standable ??= new Set([...(this.host.usableIds?.() ?? this.host.partIds())].filter((id) => this.usesOf(id).some((i) => i.trigger === "stand")));
    if (this.standable.size === 0) return;
    const foot = walker.standingAt();
    if (!foot) {
      this.wasAirborne = true;
      this.standingOn = null;
      return;
    }
    if (!this.wasAirborne && Math.hypot(foot.x - this.lastFoot.x, foot.z - this.lastFoot.z) < FOOT_MOVE_M) return;
    this.wasAirborne = false;
    this.lastFoot.set(foot.x, foot.y, foot.z);
    this.ray.set(new THREE.Vector3(foot.x, foot.y + 0.1, foot.z), DOWN);
    this.ray.near = 0;
    this.ray.far = 0.3;
    const hit = this.ray.intersectObjects(walker.collidersNear(foot.x, foot.z, 0.35), false)[0];
    const id = hit ? this.host.partIdOf(hit) : null;
    const interaction = hit && id !== null && this.standable.has(id) ? this.found(id, hit, this.ray, "stand") : null;
    const on = id !== null && interaction ? `${id}\n${interaction.id}` : null;
    if (on === this.standingOn) return;
    this.standingOn = on;
    if (id === null || !interaction) return;
    this.play.use(id, interaction.id, 1);
    if (interaction.bounceMm !== undefined && !walker.isCrouched()) walker.launch(bounceSpeedMps(interaction.bounceMm, walker.gravityMmPerSec2()));
  }
}
