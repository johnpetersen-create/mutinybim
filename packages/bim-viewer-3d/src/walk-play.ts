import * as THREE from "three";
import { isLineSegments, isMesh } from "./scene-objects";
import {
  bounceSpeedMps,
  interactionGrip,
  resolveDim,
  driveControlLimits,
  driveControls,
  driveHeading,
  driveOf,
  DRIVE_USE_ID,
  interactionAction,
  INTERACTION_REACH_MM,
  mountPoint,
  partBodyPoses,
  PartPlay,
  playInteractions,
  readDriveControls,
  stepDriveControl,
  type ParamValue,
  type RideOf,
  type PartInstance,
  type DriveFloor,
  type DrivePose,
  type PartDrive,
  type PartTypeDefinition,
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
import { findRoom } from "./walk-climb";
import { DrivenPart } from "./walk-drive";
import { isTyping } from "./walk-keys";
import { WalkNear, type WalkUsable } from "./walk-near";
import type { SharedDriving, WalkSender } from "./walk-together";

const MM = 0.001;
const REACH_M = INTERACTION_REACH_MM * MM;
/** What a walker faces is looked up this often. A person can't read a prompt faster, and a ray each frame would buy nothing. */
const AIM_SECONDS = 0.1;
/** A person standing still is on the same thing as before. */
const FOOT_MOVE_M = 0.02;
const DOWN = new THREE.Vector3(0, -1, 0);
/** Parts to drive are looked at from this far away. Longer than any reach, plus the part itself. */
const NEAR_M = 15;
const BOARD_SECONDS = 0.35;
/** Room between a person getting off and what they got off. */
const BESIDE_M = 0.45;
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
  /** Getting on or off something they drive: seen in this walk alone. */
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
  rolling: boolean;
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
  /** Whether the walker is this close to something aimed at from a point; undefined for anything else. */
  near?(id: string, mm: number): boolean | undefined;
  /** What was used, moved by a signal or went back, as it happens. */
  used?(event: UseEvent): void;
  /** The box round an element that isn't a part, in the scene. */
  bounds?(id: string): THREE.Box3 | null;
  /** Feet of the other people in the walk, in the scene. */
  people?(): readonly THREE.Vector3[];
  /** The part a hit belongs to, null for anything else. */
  partIdOf(hit: THREE.Intersection): string | null;
  /** The part body by body, each as it was drawn. Empty when it can't be drawn that way. */
  solids(part: PartInstance): readonly PartBodySolid[];
  mesh(solid: PartBodySolid): THREE.Mesh;
  /** What other parts draw that goes along with this one, taken from where they are drawn until `restore`. */
  riders?(id: string, restore: (() => void)[]): readonly WalkRider[];
  /** Hide the part's still drawing. Returns what brings it back; empty when nothing of it is showing. */
  hide(id: string): readonly (() => void)[];
  /** A part came to rest somewhere new, or its drawing was swapped. */
  settled(): void;
}

/** A used part drawn as separate bodies, so moving one is a matrix and no new geometry. */
class Rig {
  readonly meshes: THREE.Mesh[] = [];
  private readonly place = new THREE.Matrix4();
  private readonly unplace: THREE.Matrix4;
  private readonly bodies = new Map<string, THREE.Mesh[]>();
  /** Where each mesh is before anything carries the whole part. */
  private readonly posed = new Map<THREE.Mesh, THREE.Matrix4>();
  private carried: THREE.Matrix4 | null = null;
  private values: PartInstance["values"] = {};
  private restore: readonly (() => void)[] | null = null;

  constructor(private readonly host: WalkPlayHost, readonly part: PartInstance, private readonly definition: PartTypeDefinition) {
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
    // The part's own frame (millimetres, Z up) to the frame its meshes are in (metres, Y up), mounted.
    const [x, y, z] = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const).map((axis) => {
      const [ax, ay, az] = mountPoint(part.mount, axis);
      return new THREE.Vector3(ax, az, -ay).multiplyScalar(MM);
    });
    if (x && y && z) this.place.makeBasis(x, y, z);
    this.unplace = this.place.clone().invert();
  }

  /** Put every body where these values place it. False when the part can't stand there. */
  pose(values: PartInstance["values"]): boolean {
    let poses: ReturnType<typeof partBodyPoses>;
    try {
      poses = partBodyPoses(this.definition, values);
    } catch {
      // A joint at its limit: the part jams where it is.
      return false;
    }
    this.values = values;
    for (const body of poses) {
      const meshes = this.bodies.get(body.id);
      if (!meshes) continue;
      const moved = new THREE.Matrix4().fromArray(body.transform).premultiply(this.place).multiply(this.unplace);
      for (const mesh of meshes) {
        const placed: unknown = mesh.userData.placed;
        const frame: unknown = mesh.userData.carriedBy;
        // What another part draws has a frame of its own, so the move is taken out to the scene first.
        if (placed instanceof THREE.Matrix4 && frame instanceof THREE.Matrix4) mesh.matrix.copy(frame).multiply(moved).multiply(frame.clone().invert()).multiply(placed);
        else if (placed instanceof THREE.Matrix4) mesh.matrix.multiplyMatrices(placed, moved);
        this.posed.set(mesh, mesh.matrix.clone());
        if (this.carried) mesh.matrix.premultiply(this.carried);
        mesh.updateMatrixWorld(true);
      }
    }
    return true;
  }

  /** Move the whole part from where it was placed. Its bodies keep their pose. */
  carry(by: THREE.Matrix4): void {
    this.carried = by;
    for (const mesh of this.meshes) {
      const posed = this.posed.get(mesh);
      if (posed) mesh.matrix.multiplyMatrices(by, posed);
      mesh.updateMatrixWorld(true);
    }
  }

  /** The part's own frame, millimetres, to the scene where it was placed. */
  get partToScene(): THREE.Matrix4 | null {
    const placed: unknown = this.meshes[0]?.userData.placed;
    return placed instanceof THREE.Matrix4 ? new THREE.Matrix4().multiplyMatrices(placed, this.place) : null;
  }

  boxes(sceneToFrame: THREE.Matrix4): THREE.Box3[] {
    const to = new THREE.Matrix4();
    return [...this.bodies.values()].map((meshes) => meshes.reduce((box, mesh) => {
      const posed = this.posed.get(mesh);
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const { boundingBox } = mesh.geometry;
      return posed && boundingBox ? box.union(boundingBox.clone().applyMatrix4(to.multiplyMatrices(sceneToFrame, posed))) : box;
    }, new THREE.Box3()));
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
    const frame = found && this.bodies.get(found.body)?.[0];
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
    for (const mesh of this.meshes) {
      mesh.removeFromParent();
      mesh.traverse((o) => {
        if (isMesh(o) || isLineSegments(o)) o.geometry.dispose();
      });
    }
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
  play: PartPlay;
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
  /** Parts someone else has moved that are not at rest here yet, or that they still drive. */
  private readonly peers = new Map<string, PeerDrive>();
  /** What this walker last said of a part they drove. */
  private lastSaid: WalkState | undefined;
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
    }, () => this.host.usableIds?.() ?? this.host.partIds(), (event) => this.host.used?.(event));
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
    if (!prompt || !use || (delta && !use.level)) return null;
    const { level } = use;
    const at = this.play.valueOf(prompt.partId, use);
    const hold = (level ?? use.states) ? this.hold(prompt, use, at, delta || 1, camera.position) : null;
    // The hand sets off at once, and what it moves goes as the fingers close on it.
    if (!this.play.use(prompt.partId, prompt.interactionId, level && useStep(use, at, delta || 1), "used", undefined, HAND_LEAD_SECONDS)) return null;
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
        driven.fit(rig);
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
      if (driven) return { eyes: driven.eye(this.eye), topM: driven.topM() };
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
      if (worked) driven.fit(rig);
      const moved = driven.follow(peer.to, peer.floor, seconds, peer.first);
      if (moved) rig.carry(driven.carry);
      if (moved !== peer.rolling) {
        peer.rolling = moved;
        rig.castShadows(!moved);
        this.host.settled();
      }
      peer.first = false;
      any ||= moved || worked;
      if (!moved && !worked && !peer.by) this.peers.delete(id);
    }
    if (!any) return false;
    walker.setMovers(this.movers());
    // It may be what the walker stands on.
    walker.unsettle();
    return true;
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
    driven.fit(rig);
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
      driven, keys, controls: driveControls(drive), from: camera.position.clone(), aboard: 0, yaw: driven.yaw(), rolling: false,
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
    const { driven } = ride;
    const { eyeHeight: eyeHeightM = 0 } = walker.pose() ?? {};
    const from = driven.middle(this.middle).clone();
    for (const spot of driven.beside(BESIDE_M)) {
      const near = walker.collidersNear(spot.x, spot.z, spot.distanceTo(from) + 0.5);
      const room = findRoom(near, spot, from, { eyeHeightM, radiusM: 0.3 });
      if (!room) continue;
      walker.stepOff(room);
      this.endRide(walker);
      return true;
    }
    return false;
  }

  private endRide(walker: GameWalkController | null): void {
    const { ride } = this;
    if (!ride) return;
    this.ride = null;
    ride.stop();
    ride.driven.state = { ...ride.driven.state, speedMmPerSec: 0 };
    this.lastSaid = this.driveState(ride.driven, 0);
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
    let worked = false;
    for (const control of controls) {
      const direction = Number(keys.has(`Key${control.keys[0]}`)) - Number(keys.has(`Key${control.keys[1]}`));
      const definition = direction ? this.host.part(id)?.definition : undefined;
      const limits = definition && driveControlLimits(definition, control);
      if (!limits) continue;
      const values = this.play.valuesOf(id);
      const value = this.controlAt(id, control.param, limits);
      const next = stepDriveControl(control, value, direction, seconds, limits);
      // Something is in its way, or its joints won't go there: it stays.
      if (next === value || !rig.pose({ ...values, [control.param]: next })) continue;
      driven.fit(rig);
      if (driven.fitsHere(near)) {
        this.play.put(id, { [control.param]: next });
        worked = true;
      } else {
        rig.pose(values);
        driven.fit(rig);
      }
    }
    driven.people = this.host.people?.() ?? [];
    const { throttle, steer, brake } = walker.steering();
    const moved = driven.step({ throttle, steer, brake }, seconds, near);
    if (moved) rig.carry(driven.carry);
    const rolling = driven.state.speedMmPerSec !== 0;
    if (rolling !== ride.rolling) {
      ride.rolling = rolling;
      rig.castShadows(!rolling);
      this.host.settled();
    }
    const boarding = ride.aboard < 1;
    if (!moved && !boarding) return worked;
    ride.aboard = Math.min(1, ride.aboard + seconds / BOARD_SECONDS);
    const yaw = driven.yaw();
    walker.carry(driven.eye(this.eye).lerpVectors(ride.from, this.eye, THREE.MathUtils.smoothstep(ride.aboard, 0, 1)), yaw - ride.yaw);
    ride.yaw = yaw;
    return true;
  }

  /** Someone else in the walk used a part: move it here too. Refused unless it is within their reach. */
  receive(id: string, interactionId: string, state: number, eye: THREE.Vector3, reached?: readonly UseState[]): boolean {
    if (this.interaction(id, interactionId)?.trigger !== "use" || !this.near(id, eye)) return false;
    return this.play.use(id, interactionId, state, "peer", reached);
  }

  private driveOf(id: string): PartDrive | null {
    const definition = this.host.part(id)?.definition;
    return definition ? driveOf(definition) : null;
  }

  private interaction(id: string, interactionId: string): Usable | undefined {
    return this.usesOf(id).find((i) => i.id === interactionId);
  }

  private near(id: string, eye: THREE.Vector3, reach = REACH_M + 0.5): boolean {
    const box = this.host.bounds?.(id)?.clone() ?? new THREE.Box3();
    for (const mesh of this.rig(id)?.meshes ?? []) {
      mesh.updateMatrixWorld(true);
      box.expandByObject(mesh);
    }
    return !box.isEmpty() && box.distanceToPoint(eye) <= reach;
  }

  /** Advance one frame. True when something drawn changed. */
  step(seconds: number, walker: GameWalkController, camera: THREE.Camera): boolean {
    // Leaving for somewhere else gets off first.
    if (this.ride && !walker.isRiding()) this.endRide(walker);
    const followed = this.follow(seconds, walker);
    const drove = this.ride ? this.drive(this.ride, seconds, walker) : false;
    this.stand(walker);
    const { moved, settled } = this.play.step(seconds, (id, mm) => this.host.near?.(id, mm) ?? this.near(id, camera.position, mm * MM));
    const drawn = moved.filter((id) => this.draw(id));
    if (drawn.length > 0) {
      walker.setMovers(this.movers());
      // What moved may be what the walker stands on.
      walker.unsettle();
    }
    if (settled && drawn.length > 0) this.host.settled();
    this.sinceAim += seconds;
    if (this.sinceAim >= AIM_SECONDS) this.aim(walker, camera);
    return drove || followed || moved.length > 0;
  }

  /** The model was drawn again: put the parts still in use back where play has them. */
  redraw(walker: GameWalkController): void {
    for (const rig of this.rigs.values()) rig.dispose(false);
    this.rigs.clear();
    this.standable = null;
    this.standingOn = null;
    this.play.modelChanged();
    this.approached.clear();
    this.drivable = null;
    for (const [id, driven] of this.driven) {
      const rig = this.driveOf(id) === driven.drive ? this.rig(id) : null;
      if (rig && driven.fit(rig) && rig.show(this.root) && driven.fit(rig)) {
        rig.carry(driven.carry);
        continue;
      }
      this.driven.delete(id);
      this.peers.delete(id);
      if (this.ride?.driven !== driven) continue;
      walker.stepOff(driven.middle(this.middle));
      this.endRide(walker);
    }
    for (const id of this.play.usedIds()) this.draw(id);
    walker.setMovers(this.movers());
    this.sinceAim = Infinity;
  }

  stop(): void {
    this.endRide(null);
    this.lastSaid = undefined;
    this.peers.clear();
    this.driven.clear();
    this.approached.clear();
    this.drivable = null;
    for (const rig of this.rigs.values()) rig.dispose(true);
    this.rigs.clear();
    this.standable = null;
    this.standingOn = null;
    this.wasAirborne = false;
    this.lastFoot.set(Infinity, Infinity, Infinity);
    this.play = this.newPlay();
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
    const ahead = interaction?.body === undefined ? this.toDrive(walker, this.ray.ray.clone(), hit && id !== null && this.driveOf(id) ? REACH_M : hit?.distance ?? REACH_M) : null;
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
    this.prompt = {
      partId: id,
      interactionId: interaction.id,
      name: interaction.name,
      action: interactionAction(interaction, this.play.stateIndex(id, interaction)) ?? "Press",
      at: hit.point,
      ...(interaction.level ? { text: `${interaction.name}: ${this.play.valueOf(id, interaction)}${interaction.level.unit ?? ""} · − / +` } : {}),
      ...(this.host.part(id)?.definition.interactions || this.host.part(id)?.definition.positions ? {} : { contributed: true }),
    };
  }

  /** The nearest part to drive that `ray` looks at within `reach`. */
  private toDrive(walker: GameWalkController, ray: THREE.Ray, reach: number): { readonly id: string; readonly drive: PartDrive; readonly away: number } | null {
    this.drivable ??= new WalkNear(this.toDriveAt());
    let best: { readonly id: string; readonly drive: PartDrive; readonly away: number } | null = null;
    // What someone drove off is wherever they left it.
    const near = new Set([...this.drivable.within(this.middle.set(ray.origin.x, 0, ray.origin.z), NEAR_M).map(({ id }) => id), ...this.driven.keys()]);
    for (const id of near) {
      const drive = this.driveOf(id);
      if (!drive) continue;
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

  /** Whether what was hit is made for climbing: a ladder, a net, a climbing wall. */
  climbable(hit: THREE.Intersection, ray: THREE.Raycaster): boolean {
    const id = this.host.partIdOf(hit);
    return id !== null && this.found(id, hit, ray, "climb") !== null;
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
