import * as THREE from "three";
import { OBB } from "three/examples/jsm/math/OBB.js";
import { DEFAULT_DRIVE_FORWARD_DEG, DRIVE_START, driveFollowers, driveHeading, driverEyeMm, driverFootMm, driveSeat, driveSeatMove, easeDrive, travelDrive, type DrivenGrip, type DriveFloor, type DriveFollowers, type DriveInput, type DrivePose, type DriveState, type DriveTravel, type PartDrive, type PartInstance, type PartTypeDefinition, type ResolvedBody } from "@permitzip/bim-kernel";
import type { HandHold, Held } from "./walk-grip";
import { handGrip, METRES } from "./walk-hold";
import type { DriveStop } from "./walk-guard";
import type { Cargo } from "./walk-load";
import { comesToTouch, looksAlong, reachOf, touches, type Feet } from "./walk-people";
import { depthIn, hasTriangles, solidRound, trianglesIn, type DrawnTriangle } from "./walk-touch";

const MM = 0.001;
/** A driven part rolls down this much at once, and more is an edge. A floor this much higher than where it was placed is still the one it stands on. */
const STEP_M = 0.2;
/** What stands no higher than this over the floor it rolls over and up onto: a threshold, a ramp's start. */
const LOW_M = 0.12;
/** A body may be this far into what it brushes past, and a thin one a quarter of its own thickness. */
const TOUCH_M = 0.02;
/** Someone who walks with it: this far to each side of where they stand, and this much above their eyes. */
const WALKER_HALF_M = 0.3;
const CROWN_M = 0.1;
/** What a control sends up or down stops this far off what it meets, or up to one frame's travel more. */
const UNDER_M = 0.0005;
/** A load whose drawing starts this far over the forks, or nearer, has them under it. */
const OVER_M = 1;
/** A face this near upright is a wall and no ramp: the sine of its lean. */
const STEEP = 0.7;
/** With no way to go at all, it may be this much deeper in what holds it, in all. */
const PLAY_M = 0.004;
/** On a slope a wall leans this much toward the foot or the top of a body that a control sends past it. */
const LEANS_M = 0.003;
/** Deeper by less than this is no deeper: it is only rounding. */
const SAME_M = 1e-7;
/** A move that turns, or that starts in something, is looked at again and again along the way: this far apart, and no body skips over a thing between two looks. */
const LOOK_M = 0.005;
const MAX_LOOKS = 80;
/** Rows of rays this far apart look for what has only rays of its own to tell its shape. */
const ROW_M = 0.05;
/** A floor that rises less than this from its back to its front is level. */
const LEVEL_M = 0.001;
const LEVEL_RATE = 14;
/** How fast it closes on where someone else has it: the rate their own figure is drawn at (walk-together.ts). */
const FOLLOW_RATE = 16;
/** Further off than this it is put there, as a walker is. A fast part may cover more between two messages. */
const JUMP_M = 4;
const JUMP_SECONDS = 0.25;
const DOWN = new THREE.Vector3(0, -1, 0);
const SIZE = new THREE.Vector3();
const RAY = new THREE.Raycaster();
const FROM = new THREE.Vector3();
const TO = new THREE.Vector3();
const ALONG = new THREE.Vector3();
const LOCAL = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
const TO_LOCAL = new THREE.Matrix4();
const ALONG_BODY = new THREE.Matrix4();
const IN_METRES = new THREE.Vector3(1 / MM, 1 / MM, 1 / MM);

/** `share` of one tested move. The kernel steps along the chord of a curve, so part of it is a shorter chord. */
function partWay(from: DrivePose, to: DrivePose, share: number): DrivePose {
  const [x, y, turn] = [to.xMm - from.xMm, to.yMm - from.yMm, THREE.MathUtils.degToRad(to.headingDeg - from.headingDeg)];
  const long = turn === 0 ? share : Math.sin((share * turn) / 2) / Math.sin(turn / 2);
  const back = ((share - 1) * turn) / 2;
  return {
    xMm: from.xMm + long * (x * Math.cos(back) - y * Math.sin(back)),
    yMm: from.yMm + long * (x * Math.sin(back) + y * Math.cos(back)),
    headingDeg: from.headingDeg + share * (to.headingDeg - from.headingDeg),
  };
}

/** Floor heights under its front and its back, in its frame. */
interface Ends { readonly front: number; readonly back: number }

/** It at one place: how it leans there, the floor it settles on, and its bodies. */
interface Stand {
  readonly pose: DrivePose;
  /** The heights it is drawn on, which ease toward `floor`. */
  readonly drawn: Ends;
  readonly floor: Ends;
  readonly bodies: readonly THREE.Box3[];
}

/** Which way a control sends a body. */
interface Sent { readonly up: boolean; readonly down: boolean }

/** What a move comes into. */
interface Met {
  readonly hit: THREE.Intersection;
  /** It was in this already, and would go deeper. */
  readonly known: boolean;
  /** Which of its bodies. */
  readonly body: number;
  /** What is drawn there. */
  readonly thing: THREE.Object3D;
}

const between = (from: Ends, to: Ends, share: number): Ends => ({ front: from.front + (to.front - from.front) * share, back: from.back + (to.back - from.back) * share });
const sameEnds = (a: Ends, b: Ends) => Math.abs(a.front - b.front) < 1e-5 && Math.abs(a.back - b.back) < 1e-5;
const boxBetween = (from: THREE.Box3, to: THREE.Box3, share: number) => new THREE.Box3(from.min.clone().lerp(to.min, share), from.max.clone().lerp(to.max, share));

/** Whether a drawn face is nearer upright than a ramp. */
function steep({ corners: [a, b, c] }: DrawnTriangle): boolean {
  return Math.abs(new THREE.Triangle(a, b, c).getNormal(LOCAL[0]).y) < STEEP;
}

/** Whether a move only slides, along one axis of the frame it is in. A box round where a box was and where it is then holds nothing else. */
function alongOneAxis({ elements: m }: THREE.Matrix4): boolean {
  const off = (n = 0) => Math.abs(n) > 1e-12;
  return ![m[1], m[2], m[4], m[6], m[8], m[9]].some(off) && [m[12], m[13], m[14]].filter(off).length < 2;
}

interface Skin { readonly box: THREE.Box3; readonly over: THREE.Box3 | null }

/**
 * A body as it meets things: in from its faces, so what it only brushes past
 * isn't in its way. This comes from the body alone, so it is the same while it
 * rolls, stands, settles or is worked. Below `LOW_M` it rolls over things, so a
 * body that is all below meets only what stands up past there: `over` it, as
 * well as in it. A face that a control sends up or down meets things where it
 * is drawn, a little further in from its sides, and the top of what goes up is
 * looked at however low it is.
 */
function skin(body: THREE.Box3, sent?: Sent): Skin {
  const { min, max } = body;
  const [x, y, z] = body.getSize(SIZE).toArray().map((long, axis) => Math.min(TOUCH_M, long / 4) + (axis !== 1 && (sent?.up || sent?.down) ? Math.min(LEANS_M, long / 8) : 0)) as [number, number, number];
  const top = max.y - (sent?.up ? Math.min(UNDER_M, y) : y);
  const under = min.y + (sent?.down ? Math.min(UNDER_M, y) : y), tested = sent?.up ? Math.min(LOW_M, max.y - y) : LOW_M;
  const between = (foot: number, head: number) => new THREE.Box3(new THREE.Vector3(min.x + x, foot, min.z + z), new THREE.Vector3(max.x - x, head, max.z - z));
  return top < tested ? { box: between(under, top), over: between(LOW_M, 2 * LOW_M) } : { box: between(Math.max(under, tested), top), over: null };
}

/** Rays round the edge of a box and across it, from its foot to its top: the first thing they hit, and how far into the box the deepest hit is. */
function raysMeet({ min, max }: THREE.Box3, toScene: THREE.Matrix4, object: THREE.Object3D): { readonly hit: THREE.Intersection; readonly depth: number } | null {
  const rows = Math.max(1, Math.ceil((max.y - min.y) / ROW_M));
  const toBox = TO_LOCAL.copy(toScene).invert();
  let first: THREE.Intersection | undefined, depth = 0;
  for (let row = 0; row <= rows; row++) {
    const up = min.y + ((max.y - min.y) * row) / rows;
    for (const [xa, za, xb, zb] of [[min.x, min.z, max.x, min.z], [max.x, min.z, max.x, max.z], [max.x, max.z, min.x, max.z], [min.x, max.z, min.x, min.z], [min.x, min.z, max.x, max.z], [max.x, min.z, min.x, max.z]] as const) {
      FROM.set(xa, up, za).applyMatrix4(toScene);
      ALONG.set(xb, up, zb).applyMatrix4(toScene).sub(FROM);
      const far = ALONG.length();
      if (far < 1e-6) continue;
      RAY.set(FROM, ALONG.divideScalar(far));
      RAY.near = 0;
      RAY.far = far;
      for (const hit of RAY.intersectObject(object, false)) {
        first ??= hit;
        const { x, y, z } = TO.copy(hit.point).applyMatrix4(toBox);
        depth = Math.max(depth, Math.min(x - min.x, max.x - x, y - min.y, max.y - y, z - min.z, max.z - z));
      }
    }
  }
  return first ? { hit: first, depth } : null;
}

/** A driven part's bodies as the scene has them where the part was placed. */
export interface DrivenBodies {
  readonly definition: PartTypeDefinition;
  /** The bodies where they are posed now, in the part's own frame. */
  readonly posed: readonly Pick<ResolvedBody, "id" | "transform">[];
  /** The part's own frame, millimetres, to the scene. Null when nothing of it is drawn. */
  readonly partToScene: THREE.Matrix4 | null;
  /** One box for each separate piece of its bodies as they are posed now, always in the same order, in scene axes turned by `sceneToFrame`. */
  boxes(sceneToFrame: THREE.Matrix4): THREE.Box3[];
  /** Each body as a box that turns with it, as it is posed now or as `values` would pose it: always the same bodies in the same order. Null when they can't. */
  solid(sceneToFrame: THREE.Matrix4, values?: PartInstance["values"]): readonly OBB[] | null;
}

/**
 * One part someone has driven in this walk: where it is, what it would run
 * into, and the move that carries its drawing there. The motion itself is the
 * kernel's `stepDrive`.
 *
 * Its frame has x ahead, y up and z to the right, in metres, from where the
 * part was placed.
 */
export class DrivenPart {
  state: DriveState = DRIVE_START;
  /** What its driver's last step covered. */
  travel: DriveTravel = { rolledMm: 0, seconds: 0 };
  /** Takes the part's drawing from where it was placed to where it is. */
  readonly carry = new THREE.Matrix4();
  /** What each of the driver's hands holds. The same for as long as it is driven, so a redraw of the model doesn't make them let go. */
  readonly hands: Held;
  /** Each grip with the part's own axes, in metres, carried along by the body that hand is on. */
  private readonly held: { readonly grip: DrivenGrip; readonly frame: THREE.Object3D; readonly placed: THREE.Matrix4 }[] = [];
  private readonly frame = new THREE.Matrix4();
  private readonly unframe = new THREE.Matrix4();
  private readonly here = new THREE.Matrix4();
  private readonly eyeAt = new THREE.Vector3();
  /** How high above the floor it is on the driver's feet are. */
  footUp = 0;
  /** How far the seat has turned with the body it is on, counterclockwise. */
  private seatYaw = 0;
  /** What the drive sets by itself as it goes: wheels that turn and steer. */
  readonly followers: DriveFollowers | null;
  private boxes: THREE.Box3[] = [];
  /** The same bodies as people meet them: a boom that has swung round is no wider than it is. */
  private solid: readonly OBB[] = [];
  /** What is on its forks, which meets things as its own bodies do. It is no part of its outline: nobody gets off beside it, and no wheel stands under it. */
  private cargo: Cargo | null = null;
  /** The last place it was found to fit on this frame's way. */
  private last: DrivePose = DRIVE_START;
  /** The body of a driver who walks with it: one more of its bodies, except that they are never inside anything. */
  private onFoot: THREE.Box3 | null = null;
  private readonly outline = new THREE.Box3();
  private back = -0.5;
  private front = 0.5;
  /** What those were measured from. */
  private standsAs: PartTypeDefinition | null = null;
  /** Floor heights under it, front and back, in its frame. Drawn easing toward them. */
  private readonly floor = { front: 0, back: 0 };
  private readonly drawn = { front: 0, back: 0 };
  /** The floor under the feet of whoever walks with it, in its frame, and how high they are drawn, easing toward it. */
  private readonly feet = { floor: 0, drawn: 0 };
  /** It was placed over nothing, so it stays level. */
  private floating = false;
  /**
   * How deep it has been in what was put in it: its own moves put it in
   * nothing. Kept until that is clear of its whole outline, since a post may
   * still stand between two of its bodies. Infinity: every way out is deeper.
   */
  private readonly inside = new Map<THREE.Object3D, number>();
  /** What the middle of some of its bodies was in when somebody got on, or when the model was last drawn, and which. */
  private stoodIn = new Map<THREE.Object3D, ReadonlySet<number>>();
  /** What someone else put round some of its bodies, and which. */
  private readonly putRound = new Map<THREE.Object3D, ReadonlySet<number>>();
  /** What stopped it where it stands, for each way it was tried: 2 ahead, 1 round to the left, and less than zero the other way. */
  private readonly stops = new Map<number, THREE.Object3D>();
  private stopsAt: DrivePose | null = null;
  /** Which of what was put in it last stopped it, and going which way. */
  private barred: { readonly thing: THREE.Object3D; readonly way: number } | null = null;
  /** Feet of the other walkers, in the scene. It stops short of a person, so nobody ends up inside it. */
  people: readonly THREE.Vector3[] = [];
  /** An exact check of a step, on top of the look around. Null: none. */
  guard: ((from: DrivePose, to: DrivePose, upMm: number) => DriveStop | null) | null = null;
  /** Which of its pieces are its forks, and the load that something seen belongs to. Null: it has none. */
  lifts: { readonly pieces: () => readonly boolean[]; readonly loadOf: (hit: THREE.Intersection) => string | null } | null = null;
  /** What it stands against, until it moves again. */
  against: { readonly found: DriveStop } | { readonly hit: THREE.Intersection; /** A control was sending a body up into it, or down onto it. */ readonly side?: "over" | "under" } | null = null;
  /** What this step met first, and on the way from where to where. */
  private met: { readonly from: DrivePose; readonly to: DrivePose; readonly by: NonNullable<DrivenPart["against"]> } | null = null;

  private constructor(readonly id: string, readonly drive: PartDrive, definition: PartTypeDefinition) {
    this.followers = driveFollowers(definition, drive);
    const hold = (grip: DrivenGrip | undefined): HandHold | null => {
      if (!grip) return null;
      const frame = new THREE.Object3D();
      frame.matrixAutoUpdate = false;
      this.held.push({ grip, frame, placed: new THREE.Matrix4() });
      return { grip: handGrip(grip, METRES), frame, seconds: Infinity };
    };
    this.hands = [hold(drive.grips?.left), hold(drive.grips?.right)];
  }

  /** Null for a part that isn't drawn, or doesn't stand upright. */
  static of(id: string, drive: PartDrive, bodies: DrivenBodies): DrivenPart | null {
    const part = new DrivenPart(id, drive, bodies.definition);
    return part.fit(bodies) ? part : null;
  }

  /** Whether it is still driven by these settings, with the same wheels turning. */
  drivenBy(drive: PartDrive, definition: PartTypeDefinition): boolean {
    return JSON.stringify([drive, driveFollowers(definition, drive)]) === JSON.stringify([this.drive, this.followers]);
  }

  /** Go on from where this part had got to, now that it drives another way. */
  goOnFrom({ state, floor, drawn, feet }: DrivenPart): this {
    if (this.drive.topSpeedMmPerSec === 0) return this;
    this.state = state;
    Object.assign(this.feet, feet);
    Object.assign(this.floor, floor);
    Object.assign(this.drawn, drawn);
    this.place(state);
    return this;
  }

  /** Read its place and bodies again: the model was redrawn, or a control moved a body. */
  fit(bodies: DrivenBodies): boolean {
    const { partToScene } = bodies;
    if (!partToScene) return false;
    const forward = THREE.MathUtils.degToRad(this.drive.forwardDeg ?? DEFAULT_DRIVE_FORWARD_DEG);
    const origin = new THREE.Vector3().applyMatrix4(partToScene);
    const up = new THREE.Vector3(0, 0, 1000).applyMatrix4(partToScene).sub(origin);
    if (up.y < 0.99) return false;
    const ahead = new THREE.Vector3(Math.cos(forward) * 1000, Math.sin(forward) * 1000, 0).applyMatrix4(partToScene).sub(origin).setY(0).normalize();
    this.frame.makeBasis(ahead, new THREE.Vector3(0, 1, 0), new THREE.Vector3().crossVectors(ahead, THREE.Object3D.DEFAULT_UP)).setPosition(origin);
    this.unframe.copy(this.frame).invert();
    this.sit(bodies);
    this.boxes = bodies.boxes(this.unframe).filter((box) => !box.isEmpty());
    this.solid = bodies.solid(this.unframe) ?? [];
    const all = this.outline.makeEmpty();
    for (const box of this.boxes) all.union(box);
    if (all.isEmpty()) return false;
    // A control that reaches further out moves none of its wheels.
    if (this.standsAs !== bodies.definition) {
      const length = all.max.x - all.min.x;
      this.back = all.min.x + 0.2 * length;
      this.front = all.min.x + 0.6 * length;
      this.standsAs = bodies.definition;
    }
    if (this.drive.onFoot) {
      const { x, y, z } = this.eyeAt;
      this.onFoot = new THREE.Box3(new THREE.Vector3(x - WALKER_HALF_M, 0, z - WALKER_HALF_M), new THREE.Vector3(x + WALKER_HALF_M, y + CROWN_M, z + WALKER_HALF_M));
      this.solid = [...this.solid, new OBB().fromBox3(this.onFoot)];
    }
    this.place(this.state);
    return true;
  }

  /** Take a load on, or put it off. */
  bear(cargo: Cargo | null): void {
    this.cargo = cargo;
  }

  /** The scene to the frame its bodies are measured in. */
  fromScene(): THREE.Matrix4 {
    return this.unframe.clone().multiply(new THREE.Matrix4().copy(this.carry).invert());
  }

  /** How high the floor under it is, millimetres from where it was placed. Null on a slope. */
  levelMm(): number | null {
    const { front, back } = this.floor;
    return Math.abs(front - back) > LEVEL_M ? null : Math.round(((front + back) / 2 / MM) * 100) / 100;
  }

  /** Put the driver where their seat is with the bodies as they are posed now. */
  sit({ partToScene, posed }: DrivenBodies): void {
    if (!partToScene) return;
    const { drive } = this;
    const forward = THREE.MathUtils.degToRad(drive.forwardDeg ?? DEFAULT_DRIVE_FORWARD_DEG);
    const { x, y, z } = driveSeat(drive, posed);
    const ahead = driveSeat({ ...drive, seat: { ...drive.seat, x: drive.seat.x + Math.cos(forward) * 1000, y: drive.seat.y + Math.sin(forward) * 1000 } }, posed);
    const turned = Math.atan2(ahead.y - y, ahead.x - x) - forward;
    // Nothing turns it unless a joint does: no rounding for a seat that stands still.
    this.seatYaw = drive.seatBody === undefined || Math.hypot(ahead.x - x, ahead.y - y) < 1 ? 0 : Math.atan2(Math.sin(turned), Math.cos(turned));
    this.eyeAt.set(x, y, z + driverEyeMm(drive)).applyMatrix4(partToScene).applyMatrix4(this.unframe);
    this.footUp = driverFootMm(drive, posed) * MM;
    for (const { grip, placed } of this.held) placed.copy(partToScene).multiply(ALONG_BODY.fromArray(driveSeatMove(drive, posed, grip))).scale(IN_METRES);
    this.placeHands();
  }

  private placeHands(): void {
    for (const { frame, placed } of this.held) {
      frame.matrix.multiplyMatrices(this.carry, placed);
      frame.matrixWorldNeedsUpdate = true;
    }
  }

  /** Take stock of what is around it before the first move. False when whoever walks with it has no room where they would stand, or someone (`people`) is standing there. */
  start(near: (radius: number) => THREE.Object3D[]): boolean {
    this.state = { ...this.state, speedMmPerSec: 0 };
    this.against = null;
    this.lookRound(near);
    this.feet.drawn = this.feet.floor;
    if (!this.onFoot) return true;
    const place = new OBB().fromBox3(this.onFoot);
    if (this.people.some((feet) => touches(place, this.fromPose(this.state, this.local(feet))))) return false;
    const around = near(this.reach());
    return this.walkerMeets(this.state, this.feetAt(this.state, around), around) === null;
  }

  /** What is around it changed while it was driven. It keeps its speed. */
  lookRound(near: (radius: number) => THREE.Object3D[]): void {
    const around = near(this.reach());
    // Stationary equipment keeps its authored base even when the terrain or drawing changes.
    if (this.drive.topSpeedMmPerSec === 0) {
      this.stoodIn = this.middlesIn(around);
      return;
    }
    const [front, back] = [this.floorAt(this.state, this.front, 0, around), this.floorAt(this.state, this.back, 0, around)];
    this.floating = front === null || back === null;
    if (front !== null && back !== null) Object.assign(this.floor, { front, back });
    this.stoodIn = this.middlesIn(around);
    if (this.onFoot) this.feet.floor = this.feetAt(this.state, around) ?? this.heightAt(this.floor, this.eyeAt.x);
  }

  /**
   * What holds the middle of a body, and of which. Something round all of the
   * machine is a room, whose walls do stop it. Over a low body it stands up
   * past what that rolls over.
   */
  private middlesIn(near: readonly THREE.Object3D[]): Map<THREE.Object3D, ReadonlySet<number>> {
    const toScene = this.hereAt(this.state, this.drawn, new THREE.Matrix4());
    const middles = this.pieces().map((body) => { const { box, over } = skin(body); return [box, ...(over ? [over] : [])].map((one) => one.getCenter(new THREE.Vector3()).applyMatrix4(toScene)); });
    const out = new Map<THREE.Object3D, ReadonlySet<number>>();
    // What holds some middles and not others has a face between them.
    for (const mesh of new Set(trianglesIn([this.overall()], toScene.clone().invert(), near).map(({ mesh }) => mesh))) {
      const held = middles.flatMap((at, i) => (at.every((one) => solidRound(mesh, one)) ? [i] : []));
      if (held.length > 0 && held.length < middles.length) out.set(mesh, new Set(held));
    }
    return out;
  }

  /**
   * Someone else put these where they are now. A body they were put in isn't
   * held by them, whichever way it goes, until all of it is clear. Its other
   * bodies still meet them.
   */
  putHere(things: readonly THREE.Object3D[]): void {
    const { carry, unframe } = this;
    const toBodies = unframe.clone().multiply(carry.clone().invert());
    for (const { mesh, boxes } of trianglesIn(this.pieces().map((body) => skin(body).box), toBodies, things)) this.putRound.set(mesh, new Set([...this.putRound.get(mesh) ?? [], ...boxes]));
  }

  /** How far from its middle anything it could touch in one step can be. */
  reach(): number {
    let far = 0;
    // On a slope its top leans out over its foot.
    const lean = Math.max(...[this.floor, this.drawn].map(({ front, back }) => Math.abs(front - back))) / (this.front - this.back);
    for (const { min, max } of this.onFoot ? [...this.pieces(), this.onFoot] : this.pieces()) far = Math.max(far, Math.hypot(Math.max(-min.x, max.x) + lean * Math.max(0, max.y), Math.max(-min.z, max.z)));
    return far + 0.5 + this.drive.topSpeedMmPerSec * MM * 0.1;
  }

  /** A box for each separate piece of it and of what is on its forks, as they are posed now. The same boxes until it is fitted again. */
  pieces(): readonly THREE.Box3[] {
    return this.cargo ? [...this.boxes, ...this.cargo.boxes] : this.boxes;
  }

  /** The driver's eyes in the scene. */
  eye(into: THREE.Vector3): THREE.Vector3 {
    return this.onFoot ? this.upright(into, this.eyeAt.y) : into.copy(this.eyeAt).applyMatrix4(this.here);
  }

  /** `up` above the feet of whoever walks with it. They stay upright on their own floor, whatever slope the part is on. */
  private upright(into: THREE.Vector3, up: number): THREE.Vector3 {
    into.set(this.eyeAt.x, 0, this.eyeAt.z).applyMatrix4(this.here).applyMatrix4(this.unframe);
    return into.setY(this.feet.drawn + up).applyMatrix4(this.frame);
  }

  /** The height of its top, in the scene. */
  topM(): number {
    return TO.set(0, this.outline.max.y, 0).applyMatrix4(this.here).y;
  }

  /** Corner to corner across the floor. */
  sizeM(): number {
    const { min, max } = this.outline;
    return Math.hypot(max.x - min.x, max.z - min.z);
  }

  /** The way the driver's seat faces, as a camera's yaw. */
  yaw(): number {
    const [x = 0, , z = 0] = this.here.elements;
    return Math.atan2(-x, -z) + this.seatYaw;
  }

  /** Its middle at floor level, in the scene. */
  middle(into: THREE.Vector3): THREE.Vector3 {
    return into.set(0, 0, 0).applyMatrix4(this.here);
  }

  /** How far along a look its outline is, windows and open sides included. Null when it is not looked at. */
  lookedAt(ray: THREE.Ray): number | null {
    const local = ray.clone().applyMatrix4(TO_LOCAL.copy(this.here).invert());
    if (this.outline.containsPoint(local.origin)) return 0;
    const at = local.intersectBox(this.outline, FROM);
    return at ? at.distanceTo(local.origin) : null;
  }

  /** Where someone who drives it standing has their feet, in the scene. */
  footing(into: THREE.Vector3): THREE.Vector3 {
    return this.onFoot ? this.upright(into, 0) : into.set(this.eyeAt.x, this.footUp, this.eyeAt.z).applyMatrix4(this.here);
  }

  /** Places beside it and `up` above its floor where a person could stand, nearest the seat first. */
  *beside(clearM: number, up = 0): Generator<THREE.Vector3> {
    const all = this.outline;
    const left = all.min.z - clearM;
    const right = all.max.z + clearM;
    const spots = [[this.eyeAt.x, left], [this.eyeAt.x, right], [this.back, left], [this.back, right], [this.front, left], [this.front, right], [all.min.x - clearM, 0], [all.max.x + clearM, 0]] as const;
    for (const [x, z] of spots) yield new THREE.Vector3(x, up, z).applyMatrix4(this.here);
  }

  /** Move for one frame. True when it went anywhere or is still settling on the floor. `near` reads what is around its middle. */
  step(input: DriveInput, seconds: number, near: (radius: number) => THREE.Object3D[]): boolean {
    const before = this.state;
    if (this.drive.topSpeedMmPerSec === 0) return false;
    this.travel = { rolledMm: 0, seconds };
    const idle = before.speedMmPerSec === 0 && input.throttle === 0 && input.steer === 0;
    if (!idle) {
      const around = near(this.reach());
      this.last = before;
      this.met = null;
      ({ state: this.state, travel: this.travel } = travelDrive(this.drive, before, input, seconds, (pose) => this.fits(pose, around)));
      this.closeUp(before, around);
      this.comeClear(around);
    }
    const settling = this.level(1 - Math.exp(-seconds * LEVEL_RATE));
    if (this.state === before && !settling) return false;
    this.place(this.state);
    return true;
  }

  /** Something was in the way: roll the last of the step, up to where it was found, and remember what it is. */
  private closeUp(before: DriveState, around: THREE.Object3D[]): void {
    const { met } = this;
    if (this.state.speedMmPerSec !== 0 || (!met && this.state !== before)) this.against = null;
    if (!met || this.state.speedMmPerSec !== 0) return;
    this.against = met.by;
    if (!("found" in met.by) || met.by.found.share === 0 || met.from !== this.last) return;
    const to = partWay(met.from, met.to, met.by.found.share);
    if (!this.fits(to, around)) return;
    this.state = { ...to, speedMmPerSec: 0 };
    const [x, y, along] = [to.xMm - met.from.xMm, to.yMm - met.from.yMm, THREE.MathUtils.degToRad(met.from.headingDeg)];
    this.travel = { ...this.travel, rolledMm: this.travel.rolledMm + Math.sign(x * Math.cos(along) + y * Math.sin(along)) * Math.hypot(x, y) };
  }

  /** A redraw or a control changed the geometry while stopped. Retry the rejected step without moving. */
  recheckStop(near: (radius: number) => THREE.Object3D[]): void {
    const { against, met } = this;
    if (!against) return;
    this.against = null;
    if (!met || !this.guard) return;
    if ("found" in against) {
      const found = this.guarded(met.to, this.floor, met.from);
      if (found && found.obstacleId === against.found.obstacleId && found.piece === against.found.piece && found.share === against.found.share) {
        this.against = { found };
      }
    } else {
      const around = near(this.reach());
      this.last = this.state;
      const floor = this.floorFor(met.to, around);
      const from: Stand = { pose: this.last, drawn: { ...this.drawn }, floor: { ...this.floor }, bodies: this.pieces() };
      const still = floor && this.rollsInto(from, { ...from, pose: met.to, floor }, around);
      const walker = still ? null : this.walkerMeets(met.to, this.onFoot && this.feetAt(met.to, around), around);
      if (still) this.against = { hit: still.hit };
      else if (walker && walker !== "edge") this.against = { hit: walker };
    }
  }

  /** The floor under it, to tell others. */
  floorNow(): DriveFloor {
    return { backMm: this.floor.back / MM, frontMm: this.floor.front / MM };
  }

  /**
   * Go toward where someone else drives it; at once when it is `first` heard
   * of. True while it is still on its way. It stands on the floor its driver
   * has under it, so nothing is looked up here.
   */
  follow(to: DrivePose, { backMm, frontMm }: DriveFloor, seconds: number, first: boolean): boolean {
    const { state } = this;
    if (this.drive.topSpeedMmPerSec === 0) return false;
    const gap = Math.hypot(to.xMm - state.xMm, to.yMm - state.yMm) * MM;
    const jump = first || gap > JUMP_M + this.drive.topSpeedMmPerSec * MM * JUMP_SECONDS;
    const moved = first || gap > 0 || to.headingDeg !== state.headingDeg;
    if (moved) this.state = easeDrive(state, to, jump ? 1 : 1 - Math.exp(-seconds * FOLLOW_RATE));
    this.floor.back = backMm * MM;
    this.floor.front = frontMm * MM;
    this.feet.floor = this.heightAt(this.floor, this.eyeAt.x);
    const settling = this.level(jump ? 1 : 1 - Math.exp(-seconds * LEVEL_RATE));
    if (!moved && !settling) return false;
    this.place(this.state);
    return true;
  }

  /** Draw it `share` of the way nearer to level with the floor under it. False once it is. */
  private level(share: number): boolean {
    let settling = false;
    for (const end of ["front", "back"] as const) {
      const off = this.floor[end] - this.drawn[end];
      if (off === 0) continue;
      settling = true;
      this.drawn[end] = Math.abs(off) < 1e-4 ? this.floor[end] : this.drawn[end] + off * share;
    }
    const step = this.feet.floor - this.feet.drawn;
    if (step !== 0) {
      settling = true;
      this.feet.drawn = Math.abs(step) < 1e-4 ? this.feet.floor : this.feet.drawn + step * share;
    }
    return settling;
  }

  /**
   * Whether a control may take its bodies from where they `were` (`pieces`) to
   * where they are posed now. What goes up stops under what is over it, and
   * what goes down stops on what is under it. `answered` says which pieces an
   * exact check already answers for with which things. A box round a fork that
   * leans is thicker than the fork, and would meet a load before it does.
   */
  mayWork(were: readonly THREE.Box3[], near: (radius: number) => THREE.Object3D[], answered?: (piece: number, thing: DrawnTriangle) => boolean): boolean {
    const { state: pose, drawn, floor } = this;
    const bodies = this.pieces();
    const around = near(this.reach());
    // A load comes down to rest on something, so it may touch it. Its own check says where it lands (walk-load.ts).
    const sent = bodies.map(({ min, max }, i): Sent => { const was = were[i]; return { up: was !== undefined && max.y - was.max.y > SAME_M, down: was !== undefined && was.min.y - min.y > SAME_M && i < this.boxes.length }; });
    const now: Stand = { pose, drawn, floor, bodies };
    const was: Stand = { ...now, bodies: were.length === bodies.length ? were : bodies };
    const met = this.comesInto(was, now, around, sent, answered) ?? this.comesInto(was, now, around, [], answered) ?? this.settlesInto(now, around);
    if (!met) return true;
    const { up, down } = sent[met.body] ?? {};
    const box = bodies[met.body];
    const over = up && (!down || (box && met.hit.point.clone().applyMatrix4(this.sceneTo(pose, drawn)).y > (box.min.y + box.max.y) / 2));
    this.against = { hit: met.hit, ...(over ? { side: "over" as const } : down ? { side: "under" as const } : {}) };
    this.met = null;
    return false;
  }

  private fits(pose: DrivePose, near: THREE.Object3D[]): boolean {
    const floor = this.floorFor(pose, near);
    if (!floor) return false;
    // Asked first: it finds the touch itself, and the look around only what is already a little way in.
    const found = this.guarded(pose, floor);
    if (found) this.met ??= { from: this.last, to: pose, by: { found } };
    if (found) return false;
    const easing: Stand = { pose: this.last, drawn: { ...this.drawn }, floor: { ...this.floor }, bodies: this.pieces() };
    let met = this.rollsInto(easing, { ...easing, pose, floor }, near);
    // Its drawing eases after the floor: from above on the way down a ramp, and from below on the way back. Only that is in its way, so it goes level with the floor.
    const settled: Stand = { ...easing, drawn: easing.floor };
    const level = met !== null && !(sameEnds(easing.drawn, easing.floor) && sameEnds(easing.floor, floor)) && !this.rollsInto(settled, { ...settled, pose, floor, drawn: floor }, near);
    if (level) met = null;
    if (met) this.stop(this.wayTo(this.last, pose), met.thing);
    if (met) this.met ??= { from: this.last, to: pose, by: { hit: met.hit } };
    if (met) return false;
    const feet = this.onFoot && this.feetAt(pose, near);
    const walker = this.walkerMeets(pose, feet, near);
    if (walker) {
      if (walker !== "edge") this.met ??= { from: this.last, to: pose, by: { hit: walker } };
      return false;
    }
    if (this.runsInto(pose)) return false;
    if (feet !== null) this.feet.floor = feet;
    this.last = pose;
    Object.assign(this.floor, floor);
    if (level) Object.assign(this.drawn, floor);
    return true;
  }

  /** On a slope or a step it leans, and the check is only for a level drive. */
  private guarded(pose: DrivePose, floor: Ends = this.floor, from: DrivePose = this.last): DriveStop | null {
    const upMm = this.guard && this.levelMm();
    return this.guard && upMm !== null && Math.abs(floor.front - this.floor.front) < LEVEL_M && Math.abs(floor.back - this.floor.back) < LEVEL_M ? this.guard(from, pose, upMm) : null;
  }

  /** Whether anyone is in the way from the last place it fitted to `pose`. The end of a long boom goes far in a small turn. */
  private runsInto(pose: DrivePose): boolean {
    if (this.people.length === 0) return false;
    const { last } = this;
    const [x, y, turn] = [pose.xMm - last.xMm, pose.yMm - last.yMm, driveHeading(pose.headingDeg - last.headingDeg)];
    const looks = looksAlong(Math.hypot(x, y) * MM + THREE.MathUtils.degToRad(Math.abs(turn)) * reachOf(this.touching()));
    for (let i = 1; i < looks; i++) {
      const share = i / looks;
      if (this.meetsAnyone({ xMm: last.xMm + x * share, yMm: last.yMm + y * share, headingDeg: last.headingDeg + turn * share })) return true;
    }
    return this.meetsAnyone(pose);
  }

  private meetsAnyone(pose: DrivePose): boolean {
    const solid = this.touching();
    return this.people.some((feet) => {
      const local = this.local(feet);
      return comesToTouch(solid, this.fromPose(this.state, local), solid, this.fromPose(pose, local));
    });
  }

  private touching(): readonly OBB[] {
    return this.cargo ? [...this.solid, ...this.cargo.solid] : this.solid;
  }

  private local(feet: THREE.Vector3): THREE.Vector3 {
    return TO.copy(feet).applyMatrix4(this.unframe);
  }

  /** A point of its frame as the part has it at `pose`, up from the floor under it there. */
  private fromPose(pose: DrivePose, { x: atX, y, z: atZ }: THREE.Vector3): Feet {
    const turn = THREE.MathUtils.degToRad(pose.headingDeg);
    const [dx, dz] = [atX - pose.xMm * MM, atZ + pose.yMm * MM];
    const x = dx * Math.cos(turn) - dz * Math.sin(turn);
    return { x, y: y - this.heightAt(this.floor, x), z: dx * Math.sin(turn) + dz * Math.cos(turn) };
  }

  /** A point in its frame, at `pose` and `up` above the floor there, in the scene. */
  private at(pose: DrivePose, x: number, up: number, z: number, into: THREE.Vector3): THREE.Vector3 {
    const turn = THREE.MathUtils.degToRad(pose.headingDeg);
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    return into.set(pose.xMm * MM + x * cos + z * sin, this.heightAt(this.floor, x) + up, -pose.yMm * MM - x * sin + z * cos).applyMatrix4(this.frame);
  }

  private heightAt(ends: { readonly front: number; readonly back: number }, x: number): number {
    return ends.back + ((ends.front - ends.back) * (x - this.back)) / (this.front - this.back);
  }

  private floorAt(pose: DrivePose, x: number, z: number, near: THREE.Object3D[]): number | null {
    RAY.set(this.at(pose, x, STEP_M, z, FROM), DOWN);
    RAY.near = 0;
    RAY.far = 2 * STEP_M;
    // The end of a ramp is no floor, though it leans enough to be seen from above. Nor is what was put round it.
    const hit = RAY.intersectObjects(near, false).find((seen) => {
      const { face, object } = seen;
      return !this.putRound.has(object) && (!face || !hasTriangles(object) || Math.abs(ALONG.copy(face.normal).transformDirection(object.matrixWorld).y) >= STEEP) && !this.forksUnder(seen, pose, near);
    });
    return hit ? hit.point.applyMatrix4(this.unframe).y : null;
  }

  /**
   * Whether its forks are in under the load this was seen on: some of that is
   * over them. Wheels that go in with the forks roll between its boards, so it
   * is no floor. A low load that the forks are above is one, as anything is.
   */
  private forksUnder(seen: THREE.Intersection, pose: DrivePose, near: THREE.Object3D[]): boolean {
    const { lifts } = this;
    const load = lifts?.loadOf(seen) ?? null;
    if (!lifts || load === null) return false;
    const forks = lifts.pieces();
    const over = this.boxes.flatMap(({ min, max }, i) => (forks[i] ? [new THREE.Box3(new THREE.Vector3(min.x, max.y, min.z), new THREE.Vector3(max.x, max.y + OVER_M, max.z))] : []));
    return trianglesIn(over, this.sceneTo(pose, this.floor), near).some(({ mesh: object, faceIndex, corners: [point] }) => lifts.loadOf({ distance: 0, point, object, faceIndex }) === load);
  }

  /** The floor it would have under it at `pose`. Null over an edge or up a kerb. */
  private floorFor(pose: DrivePose, near: THREE.Object3D[]): Ends | null {
    if (this.floating) return { ...this.floor };
    const front = this.floorAt(pose, this.front, 0, near);
    const back = front === null ? null : this.floorAt(pose, this.back, 0, near);
    // Up on something its bodies can't roll over, it could get off it neither way.
    return front === null || back === null || front - this.floor.front > LOW_M || back - this.floor.back > LOW_M ? null : { front, back };
  }

  /** The floor at `pose` for the feet of whoever walks with it. Null over an edge or up a kerb. */
  private feetAt(pose: DrivePose, near: THREE.Object3D[]): number | null {
    if (this.floating) return this.heightAt(this.floor, this.eyeAt.x);
    const at = this.floorAt(pose, this.eyeAt.x, this.eyeAt.z, near);
    return at === null || at - this.feet.floor > LOW_M ? null : at;
  }

  /**
   * What whoever walks with it would be in at `pose`, on their own floor and
   * upright. "edge": nothing is there to stand on. Unlike the part, a person is
   * never in anything to begin with, so nothing lets them stay in it.
   */
  private walkerMeets(pose: DrivePose, feet: number | null, near: THREE.Object3D[]): THREE.Intersection | "edge" | null {
    if (!this.onFoot) return null;
    if (feet === null) return "edge";
    const body = this.onFoot.clone().expandByScalar(-TOUCH_M);
    body.min.y = LOW_M;
    const toScene = this.hereAt(pose, { front: feet, back: feet }, new THREE.Matrix4());
    for (const { mesh, faceIndex, corners: [a, b, c] } of trianglesIn([body], toScene.clone().invert(), near)) {
      return { distance: 0, point: new THREE.Triangle(a, b, c).getMidpoint(new THREE.Vector3()), object: mesh, faceIndex };
    }
    for (const object of near) {
      const met = hasTriangles(object) ? null : raysMeet(body, toScene, object);
      if (met) return met.hit;
    }
    return null;
  }

  /** How far ahead of `from` a pose is, in metres. Negative behind it. */
  private aheadOf(from: DrivePose, to: DrivePose): number {
    const turn = THREE.MathUtils.degToRad(to.headingDeg);
    return ((to.xMm - from.xMm) * Math.cos(turn) + (to.yMm - from.yMm) * Math.sin(turn)) * MM;
  }

  /** Ahead or back, or left or right where it stands (`stops`). */
  private wayTo(from: DrivePose, to: DrivePose): number {
    const ahead = this.aheadOf(from, to);
    return Math.abs(ahead) > SAME_M ? 2 * Math.sign(ahead) : Math.sign(to.headingDeg - from.headingDeg);
  }

  /**
   * It was stopped going one way. It may have slid in between two things by a
   * bit of rolling and a bit of turning that no key does backwards. Once every
   * way is tried from one place, it gets a little play in what stopped it.
   */
  private stop(way: number, thing: THREE.Object3D): void {
    const { last, stopsAt } = this;
    if (!stopsAt || last.xMm !== stopsAt.xMm || last.yMm !== stopsAt.yMm || last.headingDeg !== stopsAt.headingDeg) this.stops.clear();
    this.stopsAt = last;
    this.stops.set(way, thing);
    if ([2, 1, -1, -2].every((each) => this.stops.has(each))) for (const each of this.stops.values()) this.putIn(each, PLAY_M);
  }

  /** What it comes into on its way from the last place it fitted, and as it settles on the floor there. */
  private rollsInto(from: Stand, to: Stand, near: THREE.Object3D[]): Met | null {
    const { pose } = to;
    const way = this.wayTo(from.pose, pose);
    for (;;) {
      const met = this.comesInto(from, to, near) ?? this.settlesInto(to, near);
      const caught = this.barred?.way === -way && (this.inside.get(this.barred.thing) ?? 0) > PLAY_M + SAME_M ? this.barred : null;
      if (met?.known && !caught) this.barred = { thing: met.thing, way };
      // Stopped both ways by what was put in it, it may go this way. With something else behind it, it may go back the other way.
      else if (met?.known) {
        this.inside.set(met.thing, Infinity);
        continue;
      } else if (met && caught && this.touched(this.pieces().map((body) => skin(body).box), near).has(caught.thing)) this.inside.set(caught.thing, Infinity);
      return met;
    }
  }

  /** What it comes into while its drawing eases down or up to the floor it is on. */
  private settlesInto(at: Stand, near: THREE.Object3D[]): Met | null {
    return sameEnds(at.drawn, at.floor) ? null : this.comesInto(at, { ...at, drawn: at.floor }, near);
  }

  /** Keep how deep it is in something. Not again for rounding, which would add up. */
  private putIn(thing: THREE.Object3D, depth: number): void {
    if (depth > (this.inside.get(thing) ?? -1) + 2 * SAME_M) this.inside.set(thing, depth);
  }

  /** Forget what was put in it once it is clear of that. */
  private comeClear(near: THREE.Object3D[]): void {
    const clear = (from: THREE.Box3, held: readonly Map<THREE.Object3D, unknown>[]) => {
      if (held.every((things) => things.size === 0)) return;
      const still = this.touched([from.expandByScalar(PLAY_M)], near);
      for (const things of held) for (const thing of things.keys()) if (!still.has(thing)) things.delete(thing);
    };
    clear(skin(this.pieces().reduce((all, box) => all.union(box), new THREE.Box3())).box, [this.inside, this.putRound]);
    clear(this.overall(), [this.stoodIn]);
  }

  /** The box round all of it, right out to its faces, over what it rolls over. */
  private overall(): THREE.Box3 {
    const all = this.pieces().reduce((round, box) => round.union(box), new THREE.Box3());
    all.min.y = Math.min(Math.max(all.min.y, LOW_M), all.max.y);
    return all;
  }

  /** Everything in these boxes where it last fitted. */
  private touched(skins: readonly THREE.Box3[], near: THREE.Object3D[]): Set<THREE.Object3D> {
    const toScene = this.hereAt(this.last, this.drawn, new THREE.Matrix4());
    const odd = near.filter((object) => !hasTriangles(object) && skins.some((box) => raysMeet(box, toScene, object)));
    return new Set([...trianglesIn(skins, toScene.clone().invert(), near).map(({ mesh }) => mesh), ...odd]);
  }

  /**
   * The rule for every move it makes, rolling, settling or worked by a control:
   * nothing drawn may come into a body on the way that wasn't in it before,
   * however thin either is, and what already was may go no deeper than it has
   * been. So what it touches never holds it there, or hides the rest from it.
   * A thin body may be all of the way in, where it touches no face until it
   * comes out through one (`comesOut`).
   */
  private comesInto(from: Stand, to: Stand, near: THREE.Object3D[], sent: readonly Sent[] = [], answered?: (piece: number, thing: DrawnTriangle) => boolean): Met | null {
    const [intoFrom, intoTo] = [this.sceneTo(from.pose, from.drawn), this.sceneTo(to.pose, to.drawn)];
    const moves = new THREE.Matrix4().multiplyMatrices(intoTo, intoFrom.clone().invert());
    const skinAt = (i: number, share: number) => {
      const [a, b] = [from.bodies[i], to.bodies[i]];
      return a && b ? skin(share === 0 ? a : share === 1 ? b : boxBetween(a, b, share), sent[i]) : null;
    };
    const round = (from: THREE.Box3 | null | undefined, to: THREE.Box3 | null | undefined) => (from?.clone().applyMatrix4(moves) ?? new THREE.Box3()).union(to ?? new THREE.Box3());
    // Round the whole way of each body, and round what stands over a low one.
    const ways = to.bodies.map((_, i) => { const [a, b] = [skinAt(i, 0), skinAt(i, 1)]; return { box: round(a?.box, b?.box), over: a?.over && b?.over ? round(a.over, b.over) : null }; });
    const counts = this.inside.size === 0 ? near : near.filter((object) => this.inside.get(object) !== Infinity);
    const lows = ways.flatMap(({ over }, body) => (over ? [{ body, over }] : []));
    const all = trianglesIn([...ways.map(({ box }) => box), ...lows.map(({ over }) => over)], intoTo, counts);
    const tall = new Map(lows.map(({ body, over }, n) => [body, all.filter((triangle) => triangle.boxes.includes(ways.length + n) && steep(triangle) && this.deep(triangle, over, intoTo) > 0)]));
    const standing = new Map([...tall].map(([body, over]) => [body, new Set(over.map(({ mesh }) => mesh))]));
    const found = all.flatMap((triangle) => {
      const boxes = triangle.boxes.filter((i) => {
        const way = ways[i];
        // Up against it is not in it.
        return way !== undefined && this.deep(triangle, way.box, intoTo) > SAME_M && (!way.over || (steep(triangle) && standing.get(i)?.has(triangle.mesh))) && !answered?.(i, triangle) && !this.putRound.get(triangle.mesh)?.has(i);
      });
      return boxes.length > 0 ? [{ ...triangle, boxes }] : [];
    });
    return (found.length > 0 ? this.goesDeeper(from, to, found, tall, skinAt, from.bodies === to.bodies && alongOneAxis(moves), sent.length === 0) : null)
      ?? this.raysInto(from, to, skinAt, counts, sent.length === 0);
  }

  /** How deep a triangle is in a box, in the frame that `into` takes the scene to. */
  private deep({ corners: [a, b, c] }: DrawnTriangle, box: THREE.Box3, into: THREE.Matrix4): number {
    return depthIn(box, LOCAL[0].copy(a).applyMatrix4(into), LOCAL[1].copy(b).applyMatrix4(into), LOCAL[2].copy(c).applyMatrix4(into));
  }

  /**
   * The first of these triangles, all near its way, that a body comes newly
   * into or deeper into. `tall`: what stands up over each low body. A face is
   * two triangles or more, and the one over it need not be the one in it.
   * `swept`: near its way is on it.
   */
  private goesDeeper(from: Stand, to: Stand, found: readonly DrawnTriangle[], tall: ReadonlyMap<number, readonly DrawnTriangle[]>, skinAt: (body: number, share: number) => Skin | null, swept: boolean, keep: boolean): Met | null {
    const met = ({ mesh, faceIndex, corners: [a, b, c] }: DrawnTriangle, known: boolean, body: number): Met => ({ known, body, thing: mesh, hit: { distance: 0, point: new THREE.Triangle(a, b, c).getMidpoint(new THREE.Vector3()), object: mesh, faceIndex } });
    // Each body on the way, with the meshes that stand up over a low one there.
    const bodyAt = (i: number, share: number, into: THREE.Matrix4) => {
      const own = skinAt(i, share), over = own?.over;
      return own && { box: own.box, over: over ? new Set((tall.get(i) ?? []).filter((triangle) => this.deep(triangle, over, into) > 0).map(({ mesh }) => mesh)) : null };
    };
    const deep = (triangle: DrawnTriangle, { box, over }: NonNullable<ReturnType<typeof bodyAt>>, into: THREE.Matrix4) => (over && !over.has(triangle.mesh) ? 0 : this.deep(triangle, box, into));
    const bodies = [...new Set(found.flatMap(({ boxes }) => boxes))];
    const start = this.sceneTo(from.pose, from.drawn);
    const boxes = new Map(bodies.map((i) => [i, bodyAt(i, 0, start)]));
    const inMesh = new Map<THREE.Mesh, number>();
    // How deep each is in each body, whatever stands over a low one.
    const depths = found.map((triangle) => triangle.boxes.map((i) => { const own = boxes.get(i); return own ? this.deep(triangle, own.box, start) : 0; }));
    for (const [t, triangle] of found.entries()) for (const [n, i] of triangle.boxes.entries()) {
      const own = boxes.get(i), depth = own?.over ? deep(triangle, own, start) : depths[t]?.[n] ?? 0;
      if (depth > SAME_M) inMesh.set(triangle.mesh, Math.max(inMesh.get(triangle.mesh) ?? 0, depth));
    }
    // A control's look reaches further out, so its depths are no guide to rolling.
    if (keep) for (const [mesh, depth] of inMesh) this.putIn(mesh, depth);
    const out = new Map<string, boolean>();
    const leaves = (i: number, { mesh }: DrawnTriangle) => {
      const key = `${i} ${mesh.id}`, known = out.get(key) ?? this.comesOut(from, i, mesh, (body) => skinAt(body, 0)?.box);
      out.set(key, known);
      return known;
    };
    if (swept && inMesh.size === 0 && this.inside.size === 0) {
      for (const triangle of found) for (const i of triangle.boxes) if (!leaves(i, triangle)) return met(triangle, false, i);
      return null;
    }
    const apart = Math.min(LOOK_M, ...bodies.map((i) => { const own = skinAt(i, 1); return own ? Math.min(...own.box.getSize(SIZE).toArray()) : LOOK_M; }));
    const far = this.furthest(from, to, bodies);
    const looks = Math.min(MAX_LOOKS, Math.max(1, Math.ceil(far / apart)));
    // It gets no deeper than the move is long, so most of what it is deep in already needs no look.
    const could = found.flatMap((triangle, t) => {
      const most = Math.max(this.inside.get(triangle.mesh) ?? 0, inMesh.get(triangle.mesh) ?? 0);
      const into = triangle.boxes.filter((_, n) => (depths[t]?.[n] ?? 0) + far > most);
      return into.length > 0 ? [{ triangle, most, into }] : [];
    });
    for (let look = 1; look <= looks; look++) {
      const share = look / looks;
      const into = this.sceneTo(share === 1 ? to.pose : partWay(from.pose, to.pose, share), between(from.drawn, to.drawn, share));
      const there = new Map(bodies.map((i) => [i, bodyAt(i, share, into)]));
      for (const { triangle, most, into: bodies } of could) {
        for (const i of bodies) {
          const own = there.get(i);
          if (own && deep(triangle, own, into) > most + SAME_M && !leaves(i, triangle)) return met(triangle, most > 0, i);
        }
      }
    }
    return null;
  }

  /**
   * Whether a body meets a face of this from the back: its middle was in there
   * to begin with (`stoodIn`), and still is, so it is on its way out.
   */
  private comesOut(from: Stand, body: number, mesh: THREE.Mesh, boxAt: (body: number) => THREE.Box3 | undefined): boolean {
    if (!this.stoodIn.get(mesh)?.has(body)) return false;
    const box = boxAt(body);
    return box !== undefined && solidRound(mesh, box.getCenter(new THREE.Vector3()).applyMatrix4(this.hereAt(from.pose, from.drawn, new THREE.Matrix4())));
  }

  /** The furthest any corner of these bodies goes on the way. */
  private furthest(from: Stand, to: Stand, bodies: readonly number[]): number {
    const [out, there] = [this.sceneTo(from.pose, from.drawn).invert(), this.sceneTo(to.pose, to.drawn).invert()];
    let far = 0;
    for (const i of bodies) {
      const [a, b] = [from.bodies[i], to.bodies[i]];
      if (!a || !b) continue;
      for (let k = 0; k < 8; k++) {
        FROM.set((k & 1 ? a.max : a.min).x, (k & 2 ? a.max : a.min).y, (k & 4 ? a.max : a.min).z).applyMatrix4(out);
        TO.set((k & 1 ? b.max : b.min).x, (k & 2 ? b.max : b.min).y, (k & 4 ? b.max : b.min).z).applyMatrix4(there);
        far = Math.max(far, FROM.distanceTo(TO));
      }
    }
    return far;
  }

  /** The scene to where its bodies are square, exactly as it is drawn at `pose` on these heights. */
  private sceneTo(pose: DrivePose, ends: Ends): THREE.Matrix4 {
    return this.hereAt(pose, ends, new THREE.Matrix4()).invert();
  }

  private hereAt(pose: DrivePose, ends: Ends, into: THREE.Matrix4): THREE.Matrix4 {
    const pitch = Math.atan2(ends.front - ends.back, this.front - this.back);
    return into.makeRotationFromEuler(new THREE.Euler(0, THREE.MathUtils.degToRad(pose.headingDeg), pitch, "YXZ"))
      .setPosition(pose.xMm * MM, this.heightAt(ends, 0), -pose.yMm * MM).premultiply(this.frame);
  }

  /** The same rule for what only its own rays can tell the shape of: how far in the rays find it stands for how deep it is. */
  private raysInto(from: Stand, to: Stand, skinAt: (body: number, share: number) => Skin | null, near: THREE.Object3D[], keep: boolean): Met | null {
    const odd = near.filter((object) => !hasTriangles(object));
    if (odd.length === 0) return null;
    const [before, after] = [this.hereAt(from.pose, from.drawn, new THREE.Matrix4()), this.hereAt(to.pose, to.drawn, new THREE.Matrix4())];
    const back = ALONG.set(-this.aheadOf(from.pose, to.pose), 0, 0).clone();
    for (const i of to.bodies.keys()) {
      const [first, last] = [skinAt(i, 0), skinAt(i, 1)];
      if (!first || !last) continue;
      const [a, b] = [first.box, last.box];
      const swept = a.clone().translate(back).union(b);
      for (const object of odd) {
        const now = raysMeet(swept, after, object);
        if (!now || (last.over && !raysMeet(last.over, after, object))) continue;
        const was = raysMeet(a, before, object);
        const then = raysMeet(b, after, object);
        if (keep && was) this.putIn(object, was.depth);
        const been = this.inside.get(object) ?? was?.depth;
        if (been === undefined || (then && then.depth > Math.max(been, was?.depth ?? 0) + SAME_M)) return { hit: now.hit, known: been !== undefined, body: i, thing: object };
      }
    }
    return null;
  }

  private place(pose: DrivePose): void {
    this.hereAt(pose, this.drawn, this.here);
    this.carry.multiplyMatrices(this.here, this.unframe);
    this.placeHands();
  }
}
