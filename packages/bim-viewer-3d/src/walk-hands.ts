import * as THREE from "three";
import { graspFor, openHand, POSE_SIZE, REST_POSE, seat, shapeFor, slantBy, slantedPose, slantFor, type Grasp, type GripNow, type HandHold, type Held, type HandPose, type HandShapeKind } from "./walk-grip";
import { walkerAccent } from "./walk-colors";
import { avatarColors, gloveColors, HandMesh, MAX_WRIST_BEND, relaxedForearm, type HandBones, type HandColors } from "./walk-hand-rig";

const { smoothstep, lerp, clamp } = THREE.MathUtils;

/** Seconds from the walker acting to the hand being there. What they act on may already be moving: the hand meets it. */
export const CONTACT_SECONDS = 0.2;
const RELEASE_SECONDS = 0.36;
const REDUCED = { contact: 0.12, hold: 0.12, release: 0.16 } as const;
/** How far off something a hand keeps hold of may go before it lets go, and how much further than where it was taken (m). */
const LET_GO_M = 0.9;
const FOLLOW_M = 0.3;
/** How far out to its side the shoulder of a raised arm is. */
const RAISED_M = 0.65;
/** An arm that is out for a single use is raised from this much lower down, so that it is clear of the face by the time it gets there (m). */
const LIFTED_M = 0.45;
/** How far out an outstretched arm's shoulder goes, as a share of a raised one's. */
const OUTSTRETCHED = 0.3;
/** How much further down an outstretched arm starts, which keeps its elbow low (m). */
const DROP_M = 0.4;
/** An arm's reach: the furthest a wrist goes from its shoulder, with a lean of the body (m). Anything used is held only within it. */
export const ARM_REACH_M = 1.25;
/** The highest over the eye a wrist goes for anything used (m). A lean takes an arm further out and no further up. */
const OVERHEAD_M = 0.5;
/** Held already, it may go this much further before the hand lets go (m). */
const REACH_SLACK_M = 0.03;
/** How long a hand takes to close on what comes into reach, or to open when it goes out of it (s). */
const REGRIP_SECONDS = 0.14;
/** The fastest a hand goes round what it holds, when the arm comes to the far side of it (rad/s). */
const GO_ROUND = 12;
/** An open hand goes on pushing this long after what it held has gone out of reach (s). */
const PUSH_SECONDS = 0.16;
/** How long an arm stays out toward something that comes no nearer (s). */
const WAIT_SECONDS = 0.3;
/** How far an open hand on an outstretched arm bends back, its palm toward what it is out for. */
const OPEN_HAND = Math.tan(THREE.MathUtils.degToRad(32));
/** What one finger is used on: it points along the arm. */
const POINTS: ReadonlySet<HandShapeKind> = new Set(["press", "flick"]);
/** The lens the resting hands were laid out for: 45°. Another lens shows them the same. */
const REST_HALF_LENS = Math.tan(Math.PI / 8);

const view = new THREE.Matrix4();
const frame = new THREE.Matrix4();
const up = new THREE.Vector3();
const forearm = new THREE.Vector3();
const shoulder = new THREE.Vector3();
const goal = new THREE.Vector3();
const goalTurn = new THREE.Quaternion();
const restAt = new THREE.Vector3();
const restTurn = new THREE.Quaternion();
const centre = new THREE.Vector3();
const stray = new THREE.Vector3();
const out = new THREE.Vector3();
const outTurn = new THREE.Quaternion();
const euler = new THREE.Euler();
const now = { at: new THREE.Vector3(), out: new THREE.Vector3(), along: new THREE.Vector3(), free: new THREE.Vector3() } satisfies GripNow;

/** One hand: what it holds, and how far along it is. */
class Hand {
  private hold: HandHold | null = null;
  private shape: HandShapeKind = "push";
  private grasp: Grasp | null = null;
  private elapsed = 0;
  /** When it lets go. */
  private until = 0;
  private near = 0;
  private reduced = false;
  /** Seconds it takes to get there. */
  private contact = CONTACT_SECONDS;
  /** Where it set out from, which is where it is when a second use follows the first. */
  private readonly fromAt = new THREE.Vector3();
  private readonly fromTurn = new THREE.Quaternion();
  private readonly fromPose: HandPose = new Float32Array(POSE_SIZE);
  private fromReach = 0;
  private readonly at = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly pose: HandPose = REST_POSE.slice();
  /** 0 at rest, 1 on what it holds. */
  private reach = 0;
  /** How far off square it lies across that, from -1 to 1. */
  private lean = 0;
  /** The hand closed at the most of that slant. */
  private slanted: HandPose | null = null;
  /** How much it has hold of what is used: 1 when an arm reaches it, 0 for an open hand held out toward it. */
  private has = 1;
  /** Whether it has had hold of it. */
  private had = false;
  /** How far from the shoulder it would have to go for it (m). */
  private away = 0;
  /** How the hand sits on what it holds. */
  private readonly seated = new THREE.Quaternion();
  /** Where the hand was, and how turned, when it let go. */
  private readonly offAt = new THREE.Vector3();
  private readonly offTurn = new THREE.Quaternion();
  /** Where what it holds was before the eye when it was last posed. */
  private readonly posedAt = new THREE.Vector3();
  private readonly posedOut = new THREE.Vector3();
  private readonly posedAlong = new THREE.Vector3();

  constructor(private readonly side: 1 | -1, private readonly bones: HandBones) {
    this.at.set(side * 0.2, -0.23, -0.47);
  }

  busy(): boolean {
    return this.hold !== null;
  }

  take(hold: HandHold, reduced: boolean): void {
    this.fromAt.copy(this.at);
    this.fromTurn.copy(this.turn);
    this.fromPose.set(this.pose);
    this.fromReach = this.reach;
    this.hold = hold;
    this.locate(hold);
    this.toward();
    this.shape = shapeFor(hold.grip.kind, now, forearm, up);
    this.grasp = graspFor(this.shape, hold.grip.radius);
    this.reduced = reduced;
    this.contact = reduced ? REDUCED.contact : hold.contact ?? CONTACT_SECONDS;
    this.elapsed = 0;
    this.near = 0;
    this.has = 1;
    this.had = false;
    this.away = Infinity;
    this.until = hold.seconds === Infinity ? Infinity : reduced ? REDUCED.contact + Math.min(hold.seconds, REDUCED.hold) : Math.max(hold.seconds, CONTACT_SECONDS + 0.1);
  }

  letGo(): void {
    this.until = Math.min(this.until, this.elapsed);
  }

  /** Whether it holds on until told otherwise, rather than for one use. */
  private keeps(): boolean {
    return this.hold?.seconds === Infinity;
  }

  /** Let go to make way for a use by the other hand, unless it is holding on. */
  makeWay(): void {
    if (!this.keeps()) this.letGo();
  }

  /** The model was drawn again: what it used may have moved or gone, and its drawing with it. */
  redrawn(scene: THREE.Object3D): void {
    if (!this.hold || this.keeps()) return;
    let top: THREE.Object3D = this.hold.frame;
    while (top.parent) top = top.parent;
    if (top !== scene) this.letGo();
  }

  /** Hold on to this until it is another or null. A use in between is finished first, and what is out of view is taken when they look back. */
  keep(hold: HandHold | null, reduced: boolean): void {
    if (this.hold === hold || (this.hold && !this.keeps())) return;
    if (!hold) return this.letGo();
    this.locate(hold);
    // What is carried goes with the walker, wherever they look.
    if (hold.grip.kind === "carry" || (now.at.z < -0.16 && now.at.length() < LET_GO_M && !turnedAway(-0.1))) this.take(hold, reduced);
  }

  /** Closed round something it keeps, and that is where it was before the eye: there is nothing to pose. */
  settled(): boolean {
    const { hold } = this;
    if (!hold) return true;
    if (!this.keeps() || this.elapsed < CONTACT_SECONDS * 1.5 || this.elapsed >= this.until) return false;
    this.locate(hold);
    return now.at.distanceToSquared(this.posedAt) < 1e-9 && now.out.distanceToSquared(this.posedOut) < 1e-8 && now.along.distanceToSquared(this.posedAlong) < 1e-8;
  }

  /** Advance and pose. `halfWidth` and `lens` are the view's: half its width a metre off, and how wide the lens is beside the one the resting hands were drawn for. */
  step(dt: number, near: number, halfWidth: number, lens: number, swing: number, bob: number): void {
    const { side } = this;
    // At rest: low in the view, fingers forward and a little in, backs of the hands up and out.
    restAt.set(side * Math.min(0.215, (halfWidth / lens) * 0.36), -0.196 + bob + swing * 0.012, -0.53 - swing * 0.018);
    restTurn.setFromEuler(euler.set(-0.78 + swing * 0.05, side * 0.2, side * 0.36, "YXZ"));
    this.elapsed += dt;
    const { hold, grasp } = this;
    let reach = 0;
    let closed = 0;
    if (hold && grasp) {
      const { contact } = this;
      const release = this.reduced ? REDUCED.release : RELEASE_SECONDS;
      this.locate(hold);
      this.posedAt.copy(now.at);
      this.posedOut.copy(now.out);
      this.posedAlong.copy(now.along);
      if (this.elapsed < this.until && this.lost(contact)) this.until = this.elapsed;
      const left = this.elapsed - this.until;
      if (left >= release) {
        this.hold = null;
        this.fromReach = 0;
      } else {
        const arrive = Math.min(1, this.elapsed / contact);
        // Off at once, and slowing as it arrives.
        reach = (1 - (1 - arrive) ** 2.4) * (1 - smoothstep(left, release * 0.12, release));
        closed = smoothstep(this.elapsed, contact * 0.55, contact * 1.35) * (1 - smoothstep(left, 0, release * 0.32));
        this.aim(hold, grasp, side, left, contact, release, dt);
        if (!this.keeps()) closed *= this.reachOut(left, dt);
      }
    }
    const back = this.hold && this.elapsed < this.until;
    // On the way there it leaves from where it was; on the way back it goes to rest.
    this.at.copy(back ? this.fromAt : restAt).lerp(goal, reach);
    this.turn.copy(back ? this.fromTurn : restTurn).slerp(goalTurn, reach);
    for (let i = 0; i < POSE_SIZE; i++) {
      const start = (back ? this.fromPose[i] : REST_POSE[i]) ?? 0;
      const held = grasp && this.hold ? lerp(grasp.open[i] ?? 0, this.closedAt(grasp, i), closed) : start;
      this.pose[i] = lerp(start, held, Math.min(1, reach * 1.25));
    }
    this.reach = back ? lerp(this.fromReach, 1, reach) : reach;
    this.shoulderFor(this.at);
    this.bones.pose(this.at, this.turn, this.pose, shoulder);
    // Resting hands draw close to the eye, in front of any wall. Reaching ones come out to their true place, so what they hold can stand in front of them.
    const s = Math.exp(Math.log(clamp(near / 0.27, 0.2, 1)) * (1 - smoothstep(this.reach, 0, 0.75)));
    const wide = lerp(lens, 1, smoothstep(this.reach, 0, 0.8));
    this.bones.scale(s * wide, s * wide, s);
  }

  /** The grip as it stands now, seen from the eye. */
  private locate({ grip, frame: object }: HandHold): void {
    object.updateWorldMatrix(true, false);
    frame.multiplyMatrices(view, object.matrixWorld);
    now.at.copy(grip.at).applyMatrix4(frame);
    now.out.copy(grip.out).transformDirection(frame);
    now.along.copy(grip.along).transformDirection(frame);
    now.free.copy(grip.free ?? grip.out).transformDirection(frame);
  }

  /** The way the arm comes from the shoulder to the grip. */
  private toward(): void {
    shoulder.set(this.side * 0.21, -0.33, 0.08);
    forearm.subVectors(now.at, shoulder).normalize();
  }

  /** Whether it has gone where a hand would let go: behind the walker, out of reach, or turned away from them. */
  private lost(contact: number): boolean {
    // What is carried goes with the walker, held by its sides, until it is put down.
    if (this.shape === "carry") return false;
    const distance = now.at.length();
    if (this.elapsed <= contact) this.near = distance;
    if (now.at.z > -0.1) return true;
    // What is used once is let go of at arm's length, and only what a hand is on can turn away from it.
    if (!this.keeps()) return this.had && this.elapsed >= contact * 1.5 && turnedAway(-0.25);
    if (this.elapsed < contact * 1.5) return false;
    return distance > Math.max(LET_GO_M, this.near + FOLLOW_M) || turnedAway(-0.25);
  }

  /**
   * Where the arm to a wrist there starts. One that reaches up goes out to the
   * side, clear of the face. What someone looks down at, such as a wheel, is
   * high in their view and still below them. A climber hangs so close that high
   * in the view is enough.
   */
  private shoulderFor(wrist: THREE.Vector3): void {
    const lifted = this.hold && !this.keeps() ? LIFTED_M * smoothstep(wrist.length(), 0.55, 0.7) : 0;
    const high = this.hold?.hanging ? wrist.y : Math.min(wrist.y, wrist.dot(up) + lifted);
    const out = OUTSTRETCHED * (1 - smoothstep(this.has, 0, 1)) * this.reach;
    shoulder.set(this.side * lerp(0.21, RAISED_M, Math.max(smoothstep(high, -0.2, 0.1), out)), -0.33 - DROP_M * out, 0.08);
  }

  /** A joint of the closed hand, for the slant it has now. */
  private closedAt({ closed }: Grasp, i: number): number {
    const square = closed[i] ?? 0;
    return this.slanted ? lerp(square, this.slanted[i] ?? 0, Math.abs(this.lean)) : square;
  }

  /** The wrist's place, for the hand as it is turned to have its grasp on the grip. */
  private wrist(grasp: Grasp, side: 1 | -1): void {
    centre.copy(grasp.centre);
    centre.x *= side;
    goal.copy(now.at).addScaledVector(now.along, -grasp.beside).sub(centre.applyQuaternion(goalTurn));
  }

  /** Where the wrist goes to hold it, with the hand a little off it while the fingers are open. */
  private aim({ grip, hanging }: HandHold, grasp: Grasp, side: 1 | -1, left: number, contact: number, release: number, dt: number): void {
    this.toward();
    seat(goalTurn, this.shape, now, forearm, up, side);
    if (!this.keeps()) {
      if (this.away !== Infinity) goalTurn.copy(this.seated.rotateTowards(goalTurn, GO_ROUND * dt));
      this.seated.copy(goalTurn);
    }
    this.wrist(grasp, side);
    // Only a hand that keeps hold lies at a slant. One use is over before the arm needs it.
    // A hand on its way off keeps the slant it held with. A new one there is a twitch.
    if (left <= 0) {
      // Only a wrist's place says where its elbow hangs, and a slant hardly moves it.
      this.shoulderFor(goal);
      relaxedForearm(forearm, goal, shoulder, side);
      // Poses are the right hand's, and the left is its mirror.
      this.lean = hanging || !this.keeps() ? 0 : side * slantFor(goalTurn, this.shape, forearm, MAX_WRIST_BEND);
      this.slanted = this.lean === 0 ? null : slantedPose(this.shape, grip.radius, this.lean);
    }
    if (this.slanted) {
      slantBy(goalTurn, side * this.lean);
      this.wrist(grasp, side);
    }
    if (this.reduced) return;
    const off = 1 - smoothstep(this.elapsed, contact * 0.35, contact * 1.1) + smoothstep(left, 0, release * 0.45);
    if (off <= 0) return;
    const pressed = grip.kind === "press" || grip.kind === "push" || grip.kind === "flick";
    if (pressed) stray.copy(now.out).multiplyScalar(0.045);
    // Back off a bar the way the fingers open: off its back, and out of its far side.
    else stray.set(0, -0.03, 0.04).applyQuaternion(goalTurn);
    goal.addScaledVector(stray, off);
  }

  /**
   * An arm is only so long. While what is used is further off, the arm goes
   * out straight toward it with an open hand. The hand closes on it when it
   * comes within reach, and opens when it goes out of it. Answers how much it
   * has hold of it. The use itself never waits for this.
   */
  private reachOut(left: number, dt: number): number {
    this.shoulderFor(goal);
    const away = goal.distanceTo(shoulder);
    if (left <= 0) {
      const slack = this.had ? REACH_SLACK_M : 0;
      const within = away <= ARM_REACH_M + slack && goal.dot(up) <= OVERHEAD_M + slack;
      if (this.away === Infinity) this.has = Number(within);
      else this.has = clamp(this.has + ((within ? 1 : -1) * dt) / REGRIP_SECONDS, 0, 1);
      if (within) this.had = true;
      else if (this.had) this.until = Math.min(this.until, Math.max(this.contact, this.elapsed + PUSH_SECONDS));
      else if (this.elapsed > this.contact + WAIT_SECONDS && away >= this.away) this.until = this.elapsed;
    }
    this.away = away;
    const has = smoothstep(this.has, 0, 1);
    if (has < 1) this.holdOut(away, has);
    // What it let go of may go on moving, and the hand doesn't go with it.
    if (left <= 0) {
      this.offAt.copy(goal);
      this.offTurn.copy(goalTurn);
    } else {
      goal.copy(this.offAt);
      goalTurn.copy(this.offTurn);
    }
    return has;
  }

  /** Bring an arm that has this much hold of something `away` back toward an open hand held out to it. */
  private holdOut(away: number, has: number): void {
    out.subVectors(goal, shoulder).setLength(Math.min(away, ARM_REACH_M)).add(shoulder);
    out.addScaledVector(up, Math.min(0, OVERHEAD_M - out.dot(up)));
    if (away > ARM_REACH_M + REACH_SLACK_M) goal.copy(out);
    // Where the arm starts goes by how high the wrist is, and it isn't as far up as what it is out for.
    this.shoulderFor(out);
    forearm.subVectors(out, shoulder);
    if (forearm.length() > ARM_REACH_M) out.copy(shoulder).add(forearm.setLength(ARM_REACH_M));
    openHand(outTurn, forearm.normalize(), up, this.side, POINTS.has(this.shape) ? 0 : OPEN_HAND);
    goal.lerp(out, 1 - has);
    goalTurn.slerp(outTurn, 1 - has);
  }
}

/** Whether the face it is held by is turned from the eye by more than this. */
function turnedAway(by: number): boolean {
  return -now.out.dot(now.at) / now.at.length() < by;
}

export type { HandColors };

/** A walker's own hands. They reach out, take hold of what is used, move with it and let go. */
export class WalkHands {
  readonly group = new THREE.Group();
  private readonly body = new HandMesh();
  private readonly hands: readonly [Hand, Hand];
  private phase = 0;
  private gait = 0;
  /** The view's shape and lens the hands were last posed for. NaN while they move, so the next frame poses them. */
  private posedAspect = NaN;
  private posedLens = NaN;

  /** `actorId` is whose hands these are: their gloves take the colour other walkers see them in. */
  constructor(private readonly scene: THREE.Scene, private readonly actorId?: string, private readonly reduced: () => boolean = prefersReducedMotion) {
    const [left, right] = this.body.hands;
    this.hands = [new Hand(-1, left), new Hand(1, right)];
    this.group.name = "Walk hands";
    this.group.userData.nonPickable = true;
    this.group.matrixAutoUpdate = false;
    this.group.add(this.body.mesh);
    this.wear(null);
    scene.add(this.group);
  }

  /** Take these colours, an avatar's own. Null: the walker's gloves. */
  wear(colors: HandColors | null): void {
    this.body.tint(colors ? avatarColors(colors) : gloveColors(this.actorId === undefined ? undefined : walkerAccent(this.actorId)));
  }

  /** Take hold of something, with the hand on its free side or else the nearer one. The other hand lets go. */
  take(hold: HandHold, camera: THREE.Camera): void {
    this.look(camera);
    const [left, right] = this.hands;
    const hand = this.sideFor(hold) < 0 ? left : right;
    for (const other of this.hands) if (other !== hand) other.makeWay();
    hand.take(hold, this.reduced());
  }

  /** Hold on to these for as long as this is called with them, whatever is used in between: something carried, a wheel, two rungs. */
  keep([left, right]: Held, camera: THREE.Camera): void {
    if (!left && !right && !this.busy()) return;
    this.look(camera);
    this.hands[0].keep(left, this.reduced());
    this.hands[1].keep(right, this.reduced());
  }

  private busy(): boolean {
    return this.hands.some((hand) => hand.busy());
  }

  letGo(): void {
    for (const hand of this.hands) hand.letGo();
  }

  /** The model was drawn again. A hand lets go, where it was, of anything that isn't drawn any more. What it keeps hold of, `keep` answers for. */
  redrawn(): void {
    for (const hand of this.hands) hand.redrawn(this.scene);
  }

  private look(camera: THREE.Camera): void {
    camera.updateWorldMatrix(true, false);
    view.copy(camera.matrixWorld).invert();
    up.set(0, 1, 0).transformDirection(view);
  }

  private sideFor({ grip, frame: object }: HandHold): number {
    object.updateWorldMatrix(true, false);
    frame.multiplyMatrices(view, object.matrixWorld);
    if (grip.free) {
      now.free.copy(grip.free).transformDirection(frame);
      if (Math.abs(now.free.x) > 0.35) return now.free.x;
    }
    // Straight ahead is the right hand's.
    return now.at.copy(grip.at).applyMatrix4(frame).x + 0.03;
  }

  /** Follow the camera. True when the hands themselves moved: resting hands cost nothing but their place. */
  step(camera: THREE.PerspectiveCamera, dt: number, moving: boolean): boolean {
    this.look(camera);
    this.group.matrix.copy(camera.matrixWorld);
    this.group.matrixWorldNeedsUpdate = true;
    const { elements } = camera.projectionMatrix;
    const lens = 1 / (elements[5] * REST_HALF_LENS);
    const aspect = elements[5] / elements[0];
    this.gait += (Number(moving) - this.gait) * (1 - Math.exp(-10 * dt));
    if (!moving && this.gait < 1e-3) this.gait = 0;
    const still = this.gait === 0 && this.hands.every((hand) => hand.settled());
    if (still && aspect === this.posedAspect && lens === this.posedLens) return false;
    this.phase += this.gait * 8.6 * dt;
    const swing = Math.sin(this.phase) * this.gait;
    const bob = Math.cos(2 * this.phase) * this.gait * 0.005;
    for (const [i, hand] of this.hands.entries()) hand.step(dt, camera.near, 1 / elements[0], lens, i ? swing : -swing, bob);
    this.body.moved();
    // Posed once where they stay, and not again until something moves.
    const posed = this.gait === 0 && this.hands.every((hand) => hand.settled());
    this.posedAspect = posed ? aspect : NaN;
    this.posedLens = posed ? lens : NaN;
    return true;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.body.dispose();
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
