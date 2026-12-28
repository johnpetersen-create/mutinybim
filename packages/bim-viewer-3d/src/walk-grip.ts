import * as THREE from "three";
import { FINGERS, PALM_HALF_M, THUMB, thumbFrame, type Digit } from "./walk-hand-shape";

/**
 * How a hand takes hold of something. A grip is data any usable thing can
 * give: where it is held, which way it faces and which way it runs. The same
 * few poses then serve a door lever, a drawer pull, a switch or a part
 * somebody scripted, and nothing here knows which one it is.
 *
 * - `lever`, `bar`: fingers and thumb close round it.
 * - `push`: the open palm goes on it.
 * - `knob`: fingertips and thumb pinch its rim, and turn with it.
 * - `press`: one finger, straight on. `flick`: one finger beside it, pushing it over.
 * - `hook`: fingers go round a free edge, the thumb on its face.
 * - `carry`: the palm on its side, held in front of the walker.
 */
export const GRIP_KINDS = ["lever", "bar", "push", "knob", "press", "flick", "hook", "carry"] as const;
export type GripKind = (typeof GRIP_KINDS)[number];
/** How a hand is shaped and turned. A hooked edge met level, as the front of a chest lid is, lies on the fingers of an upturned hand instead: `lift`. */
export type HandShapeKind = GripKind | "lift";

/** Where a hand goes, in the frame of the object that moves it. */
export interface HandGrip {
  readonly kind: GripKind;
  /** The middle of what is held. For push, press and flick it is the point touched, and for hook the middle of the edge itself. */
  readonly at: THREE.Vector3;
  /** Out of its face, toward the person. */
  readonly out: THREE.Vector3;
  /** The way a bar or an edge runs, or the way a flick pushes. A knob's marks where its turn starts. */
  readonly along: THREE.Vector3;
  /** Half its thickness (m). */
  readonly radius: number;
  /** For a bar that isn't round: half its measure from the face `out` looks from to its back. `radius` is then half that face's width. */
  readonly depth?: number;
  /** Away from its hinge or its body, past the free edge. Picks the nearer hand, and the side fingers go round. */
  readonly free?: THREE.Vector3;
}

/** Something to take hold of, and the object whose movement the hand then follows. */
export interface HandHold {
  readonly grip: HandGrip;
  readonly frame: THREE.Object3D;
  /** How long after the walker acted it goes on moving (s). The hand lets go then, or sooner when it is carried out of reach. */
  readonly seconds: number;
  /** How long the hand takes to get there (s). Absent: as long as a use takes. */
  readonly contact?: number;
  /** They hang from it, so the hand stays square across it however the arm comes. */
  readonly hanging?: boolean;
  /** It goes along with them, so the hand has it wherever they look, until it is put down. */
  readonly carried?: boolean;
}

/** What the left and the right hand hold on to for as long as this stays the same: a wheel, two rungs. Their `seconds` is Infinity. */
export type Held = readonly [left: HandHold | null, right: HandHold | null];

const { clamp, degToRad, lerp } = THREE.MathUtils;

/** Joint angles of one hand, in radians: fan, knuckle, middle joint and end joint of each finger from the index, then the thumb's fan, how far forward it stands, and its two bends. */
export type HandPose = Float32Array;
export const POSE_SIZE = 20;
const THUMB_AT = 16;

function degrees(fingers: readonly (readonly [number, number, number, number])[], thumb: readonly [number, number, number, number]): HandPose {
  return Float32Array.from([...fingers.flat(), ...thumb], degToRad);
}
/** A loose fist, the thumb along the first finger. */
export const REST_POSE = degrees([[2, 50, 84, 46], [1, 56, 86, 47], [-1, 61, 87, 48], [-2, 65, 88, 48]], [12, 16, 8, 10]);
const OPEN_POSE = degrees([[5, 4, 22, 10], [1, 4, 24, 10], [-2, 6, 25, 10], [-6, 8, 26, 10]], [48, 22, 4, 6]);
const FLAT_POSE = degrees([[7, 4, 2, 2], [2, 4, 2, 2], [-3, 4, 2, 2], [-9, 5, 3, 2]], [50, 4, 6, 4]);
const POINT_POSE = degrees([[1, 2, 10, 6], [1, 78, 98, 52], [-1, 82, 100, 54], [-3, 84, 98, 54]], [34, 44, 40, 40]);
const LIFT_POSE = degrees([[3, 2, 9, 5], [1, 3, 9, 5], [-1, 4, 10, 5], [-4, 5, 11, 5]], [60, 30, 10, 10]);
const CUP_POSE = degrees([[4, 6, 14, 8], [1, 8, 16, 9], [-2, 10, 18, 10], [-6, 12, 20, 10]], [36, 34, 10, 8]);

/** The furthest each finger joint bends. */
const BEND = [degToRad(92), degToRad(106), degToRad(76)] as const;

const turn = new THREE.Matrix4();
const place = new THREE.Matrix4();

/** The three bones of a finger in the hand's frame. */
export function fingerFrames(finger: Digit, pose: HandPose, from: number, out: readonly [THREE.Matrix4, THREE.Matrix4, THREE.Matrix4]): void {
  out[0].makeRotationZ(pose[from] ?? 0).multiply(turn.makeRotationX(-(pose[from + 1] ?? 0))).setPosition(finger.at[0], finger.at[1], finger.at[2]);
  bend(out[1], out[0], finger.bones[0], pose[from + 2] ?? 0);
  bend(out[2], out[1], finger.bones[1], pose[from + 3] ?? 0);
}

/** The three bones of the thumb in the hand's frame. */
export function thumbFrames(pose: HandPose, out: readonly [THREE.Matrix4, THREE.Matrix4, THREE.Matrix4]): void {
  thumbFrame(out[0], pose[THUMB_AT] ?? 0, pose[THUMB_AT + 1] ?? 0);
  bend(out[1], out[0], THUMB.bones[0], pose[THUMB_AT + 2] ?? 0);
  bend(out[2], out[1], THUMB.bones[1], pose[THUMB_AT + 3] ?? 0);
}

function bend(out: THREE.Matrix4, parent: THREE.Matrix4, length: number, angle: number): void {
  out.multiplyMatrices(parent, place.makeTranslation(0, length, 0)).multiply(turn.makeRotationX(-angle));
}

/** What fingers close round, cut across: how far it goes each way from its middle, along the hand and into the palm, and how round its corners are (m). */
interface Section {
  readonly along: number;
  readonly deep: number;
  readonly corner: number;
}
/** How far a point is outside a section, less than 0 inside it. */
function outside({ along, deep, corner }: Section, y: number, z: number): number {
  const dy = Math.abs(y) - along + corner, dz = Math.abs(z) - deep + corner;
  return Math.hypot(Math.max(dy, 0), Math.max(dz, 0)) + Math.min(Math.max(dy, dz), 0) - corner;
}

/** Where the palm ends and the fingers begin, along the hand (m). */
const PALM_TOP_M = 0.085;
/** The most a finger's end joint bends, as a share of its middle one. */
const END_SHARE = 0.45;
/** How finely a bone is bent toward what it closes on, and checked along its length. */
const CLOSING_STEPS = 48;
const ALONG_BONE = [0.25, 0.5, 0.75, 1] as const;

/**
 * Close a finger round something, whatever its section: each bone in turn
 * bends until it lies on it, on the palm, or as far as its joint goes. `y`, `z`
 * is the middle of the section in the hand's frame. Something at a slant is
 * cut `stretch` times as long along the hand.
 */
function wrap(finger: Digit, pose: HandPose, from: number, y: number, z: number, section: Section, stretch: number): void {
  /** How far a bone from here is off everything, when it runs this way. */
  const off = (i: number, fromY: number, fromZ: number, way: number) => {
    const length = finger.bones[i] ?? 0, dy = Math.cos(way) * length, dz = -Math.sin(way) * length;
    let least = Infinity;
    for (const t of ALONG_BONE) {
      const py = fromY + dy * t, pz = fromZ + dz * t;
      const palm = py < PALM_TOP_M ? -PALM_HALF_M - pz : Infinity;
      least = Math.min(least, Math.min(outside(section, (py - y) / stretch, pz - z), palm) - lerp(finger.radii[i] ?? 0, finger.radii[i + 1] ?? 0, t));
    }
    return least;
  };
  let jy = finger.at[1], jz = finger.at[2], heading = 0;
  for (let i = 0; i < 3; i++) {
    const length = finger.bones[i] ?? 0;
    /** Bent this much it is clear, and leaves the next bone room to go on straight, as no joint bends backward. */
    const clear = (angle: number) => {
      const way = heading + angle;
      return off(i, jy, jz, way) >= 0 && (i === 2 || off(i + 1, jy + Math.cos(way) * length, jz - Math.sin(way) * length, way) >= 0);
    };
    // One tendon bends the two joints past the knuckle, so the end one never goes far by itself.
    const most = i === 2 ? Math.min(BEND[2], END_SHARE * (pose[from + 2] ?? 0)) : BEND[i] ?? 0, open = i === 0 ? -0.15 : 0;
    let angle = open;
    for (let k = 1; k <= CLOSING_STEPS; k++) {
      const next = lerp(open, most, k / CLOSING_STEPS);
      if (clear(next)) {
        angle = next;
        continue;
      }
      // Between the last that was clear and the first that isn't.
      let high = next;
      for (let half = 0; half < 8; half++) {
        const middle = (angle + high) / 2;
        if (clear(middle)) angle = middle;
        else high = middle;
      }
      break;
    }
    pose[from + 1 + i] = angle;
    heading += angle;
    jy += Math.cos(heading) * length;
    jz -= Math.sin(heading) * length;
  }
}

const frames = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()] as const;
const point = new THREE.Vector3();
const spot = new THREE.Vector3();

/** What a digit must not pass into: how far a point is outside it. */
type Solid = (p: THREE.Vector3) => number;
const nearest = new THREE.Vector3();
const span = new THREE.Vector3();
/** A tube, by its ends. */
const tube = (a: THREE.Vector3, b: THREE.Vector3, radius: number): Solid => (p) => {
  span.subVectors(b, a);
  const t = clamp(nearest.subVectors(p, a).dot(span) / Math.max(span.lengthSq(), 1e-12), 0, 1);
  return nearest.copy(a).addScaledVector(span, t).distanceTo(p) - radius;
};

/** How far a posed digit's tip is off its goal, and how deep it is in anything solid. */
function miss(bones: readonly number[], radii: readonly number[], goal: THREE.Vector3, solids: readonly Solid[]): number {
  let cost = spot.set(0, bones[2] ?? 0, 0).applyMatrix4(frames[2]).distanceToSquared(goal);
  for (const [i, frame] of frames.entries()) {
    if (i === 0) continue;
    for (const t of [0.15, 0.4, 0.7, 1]) {
      point.set(0, (bones[i] ?? 0) * t, 0).applyMatrix4(frame);
      for (const solid of solids) {
        const deep = (radii[i + 1] ?? 0) - solid(point);
        if (deep > 0) cost += 400 * deep * deep;
      }
    }
  }
  return cost;
}

/** Settle joint angles onto a goal by trying each joint a little either way, in ever smaller steps. It runs once when a grip is first met, never in a frame. */
function settle(pose: HandPose, joints: readonly { readonly at: number; readonly min: number; readonly max: number; readonly drives?: number }[], cost: () => number): void {
  const comfort = joints.map(({ at }) => pose[at] ?? 0);
  const total = () => cost() + joints.reduce((sum, { at }, i) => sum + 2e-5 * ((pose[at] ?? 0) - (comfort[i] ?? 0)) ** 2, 0);
  const set = (at: number, value: number, drives: number | undefined) => {
    pose[at] = value;
    if (drives !== undefined) pose[drives] = value * 0.62;
  };
  let best = total();
  for (let step = 0.35; step > 0.004; step *= 0.72) {
    for (let round = 0; round < 2; round++) for (const { at, min, max, drives } of joints) {
      for (const sign of [1, -1]) {
        const before = pose[at] ?? 0;
        set(at, clamp(before + sign * step, min, max), drives);
        const now = total();
        if (now < best) best = now;
        else set(at, before, drives);
      }
    }
  }
}

/** Close enough to where it was meant to go (m). */
const LANDS_M = 0.004;

/** Bend the thumb to the first of these points it reaches, or as near one as it gets. */
function placeThumb(pose: HandPose, goals: readonly THREE.Vector3[], solids: readonly Solid[]): void {
  const start = pose.slice();
  let best = pose.slice(), off = Infinity;
  for (const goal of goals) {
    pose.set(start);
    const cost = () => {
      thumbFrames(pose, frames);
      return miss(THUMB.bones, THUMB.radii, goal, solids);
    };
    settle(pose, [
      { at: THUMB_AT, min: 0, max: 1.15 }, { at: THUMB_AT + 1, min: 0, max: 1.25 },
      { at: THUMB_AT + 2, min: -0.1, max: 0.95 }, { at: THUMB_AT + 3, min: -0.15, max: 1.25 },
    ], cost);
    const now = Math.sqrt(cost());
    if (now >= off) continue;
    off = now;
    best = pose.slice();
    if (off < LANDS_M) break;
  }
  pose.set(best);
}

function placeFinger(i: number, pose: HandPose, goal: THREE.Vector3): void {
  const finger = FINGERS[i];
  if (!finger) return;
  const from = 4 * i;
  settle(pose, [
    { at: from, min: -0.35, max: 0.35 }, { at: from + 1, min: -0.2, max: BEND[0] }, { at: from + 2, min: 0, max: BEND[1], drives: from + 3 },
  ], () => {
    fingerFrames(finger, pose, from, frames);
    return miss(finger.bones, finger.radii, goal, []);
  });
}

/** The bones of posed fingers, for the thumb to lie against. */
function fingerSolids(pose: HandPose, fingers: readonly number[]): Solid[] {
  return fingers.flatMap((i) => {
    const finger = FINGERS[i];
    if (!finger) return [];
    fingerFrames(finger, pose, 4 * i, frames);
    return frames.map((frame, b) => tube(new THREE.Vector3().setFromMatrixPosition(frame), new THREE.Vector3(0, finger.bones[b] ?? 0, 0).applyMatrix4(frame), finger.radii[b + 1] ?? 0));
  });
}

/** A hand shaped for one kind and thickness of grip. */
export interface Grasp {
  /** Fingers clear of it, on the way in and out. */
  readonly open: HandPose;
  readonly closed: HandPose;
  /** The point of the hand that goes on the grip's `at`, in the right hand's frame. */
  readonly centre: THREE.Vector3;
  /** How far short of `at` it stops, against the way the grip runs: a finger beside something is touching it with its side. */
  readonly beside: number;
}

/** Half the width of the broadest flat bar whose far edge the little finger gets over with the bar at the knuckles (m). */
const LITTLE_SPAN_M = 0.03;
const BAR_Y = 0.0815;
/** How far off square a hand lies across what it holds. */
const MAX_SLANT = degToRad(30);
/** What a hand can lie across at a slant and still have hold of. */
const SLANTS: ReadonlySet<HandShapeKind> = new Set(["bar", "lever", "hook", "lift"]);
const grasps = new Map<string, Grasp>();

const roundedRadius = (radius: number) => Math.round(clamp(radius, 0.002, 0.06) * 1000) / 1000;
/** A flat bar's corners are eased a little, as anything made to be held is. */
const CORNER_M = 0.001;
const sectionOf = (radius: number, deep = radius): Section => {
  const along = roundedRadius(radius);
  return deep === radius ? { along, deep: along, corner: along } : { along, deep: roundedRadius(deep), corner: Math.min(CORNER_M, along, roundedRadius(deep)) };
};

/**
 * The hand for a grip. The same thickness, to the millimetre, is worked out
 * once. `deep` is for a bar that isn't round: half of what it measures into the
 * palm, when `radius` is half of what it measures along the hand.
 */
export function graspFor(kind: HandShapeKind, radius: number, deep = radius): Grasp {
  const section = sectionOf(radius, deep);
  const key = `${kind} ${section.along} ${section.deep} ${section.corner}`;
  let grasp = grasps.get(key);
  if (!grasp) grasps.set(key, (grasp = shape(kind, section)));
  return grasp;
}

const slantedPoses = new Map<Grasp, readonly [HandPose, HandPose]>();

/** A grasp closed as far off square as a hand lies: `way` is above 0 when the hand is turned counterclockwise, seen from its back. Worked out when a hand first slants on it. */
export function slantedPose(kind: HandShapeKind, radius: number, way: number, deep = radius): HandPose {
  const grasp = graspFor(kind, radius, deep);
  let both = slantedPoses.get(grasp);
  if (!both) {
    const section = sectionOf(radius, deep), slope = Math.tan(MAX_SLANT);
    slantedPoses.set(grasp, (both = [shape(kind, section, -slope, grasp.closed).closed, shape(kind, section, slope, grasp.closed).closed]));
  }
  return both[way > 0 ? 0 : 1];
}

/** `slope` is how much what is held rises toward the little finger, for each metre across the hand. The thumb settles from where it is in `start`. */
function shape(kind: HandShapeKind, section: Section, slope = 0, start: HandPose = OPEN_POSE): Grasp {
  const { along: r, deep } = section;
  switch (kind) {
    case "lever":
    case "bar": {
      // Something flat and broad sits further back in the palm, so the little finger gets over its edge too, and a little off it, on the root of the thumb.
      const back = section.corner < r ? clamp(r - LITTLE_SPAN_M, 0, 0.008) : 0;
      const centre = new THREE.Vector3(0, BAR_Y - back, -(PALM_HALF_M + deep + 0.2 * back));
      const closed = start.slice(), stretch = Math.hypot(1, slope);
      FINGERS.forEach((finger, i) => {
        closed[4 * i] = degToRad(2 - 1.5 * i);
        wrap(finger, closed, 4 * i, centre.y + slope * finger.at[0], centre.z, section, stretch);
      });
      // How far a point is off the bar, which is higher or lower where a finger or the thumb crosses a slanted one.
      const barAt = (x: number) => centre.y + slope * x;
      const bar: Solid = ({ x, y, z }) => outside(section, (y - barAt(x)) / stretch, z - centre.z);
      // The thumb goes round the other way and shuts over the ends of the first two fingers. Round something too thick for that it lies on the bar, as far round as it gets.
      const fingers = fingerSolids(closed, [0, 1]);
      fingerFrames(FINGERS[0], closed, 0, frames);
      const end = new THREE.Vector3(0, FINGERS[0].bones[2], 0).applyMatrix4(frames[2]);
      const up = end.y - barAt(end.x);
      const round = Math.atan2(up, centre.z - end.z);
      const about = (angle: number, away: number) => new THREE.Vector3(-0.024, barAt(-0.024) + away * Math.sin(angle), centre.z - away * Math.cos(angle));
      /** On its surface that way round, with the thumb's own thickness. */
      const lies = (angle: number) => {
        let low = 0, high = 0.2;
        for (let half = 0; half < 14; half++) {
          const middle = (low + high) / 2;
          if (bar(about(angle, middle)) < THUMB.radii[3]) low = middle;
          else high = middle;
        }
        return about(angle, high);
      };
      const goals = [about(round, Math.hypot(up, end.z - centre.z) + FINGERS[0].radii[3] + THUMB.radii[3])];
      for (let angle = round - 0.6; angle > -1.5; angle -= 0.15) goals.push(lies(angle));
      placeThumb(closed, goals, [bar, ...fingers]);
      return { open: OPEN_POSE, closed, centre, beside: 0 };
    }
    case "hook": {
      // The edge comes in at the fingers' roots, and they fold down behind what it is the edge of.
      const centre = new THREE.Vector3(0, 0.1085 - r, -0.0105);
      const closed = start.slice();
      FINGERS.forEach((finger, i) => {
        const [first, second, third] = finger.bones;
        const gap = finger.at[1] + first - finger.radii[1] - (centre.y + slope * finger.at[0] + r);
        closed.set([degToRad(2 - 1.5 * i), 0, Math.PI / 2 + Math.asin(clamp(gap / (second + third), -0.2, 0.75)), degToRad(4)], 4 * i);
      });
      placeThumb(closed, [new THREE.Vector3(-0.024, centre.y - 0.024 * slope - r - THUMB.radii[3], centre.z - 0.03)], []);
      return { open: OPEN_POSE, closed, centre, beside: 0 };
    }
    case "lift": {
      const centre = new THREE.Vector3(0, 0.1, -(r + 0.0112));
      const closed = LIFT_POSE.slice();
      const top = tube(new THREE.Vector3(-0.2, centre.y - 0.2 * slope + r, centre.z), new THREE.Vector3(0.2, centre.y + 0.2 * slope + r, centre.z), r);
      placeThumb(closed, [new THREE.Vector3(-0.045, centre.y - 0.045 * slope + 0.012, centre.z - r - THUMB.radii[3])], [top]);
      return { open: OPEN_POSE, closed, centre, beside: 0 };
    }
    case "knob": {
      const centre = new THREE.Vector3(-0.004, 0.128, -(r + 0.022));
      const rim = (angle: number, tip: number) => new THREE.Vector3(centre.x + (r + tip) * Math.sin(degToRad(angle)), centre.y, centre.z + (r + tip) * Math.cos(degToRad(angle)));
      const closed = CUP_POSE.slice();
      [-32, 8, 48, 88].forEach((angle, i) => { placeFinger(i, closed, rim(angle, FINGERS[i]?.radii[3] ?? 0)); });
      placeThumb(closed, [rim(-118, THUMB.radii[3])], []);
      return { open: CUP_POSE, closed, centre, beside: 0 };
    }
    case "press":
    case "flick": {
      const closed = POINT_POSE.slice();
      placeThumb(closed, [new THREE.Vector3(-0.04, 0.096, -0.031)], fingerSolids(closed, [0, 1]));
      const [index] = FINGERS;
      fingerFrames(index, closed, 0, frames);
      // A press meets it with the end of the finger, and a flick with the side of the round tip.
      const tip = index.radii[3];
      const beside = kind === "flick" ? tip : 0;
      return { open: closed, closed, centre: new THREE.Vector3(0, index.bones[2] + tip - beside, 0).applyMatrix4(frames[2]), beside };
    }
    case "push":
      return { open: OPEN_POSE, closed: FLAT_POSE, centre: new THREE.Vector3(0, 0.064, -0.0145), beside: 0 };
    case "carry":
      return { open: OPEN_POSE, closed: FLAT_POSE, centre: new THREE.Vector3(0, 0.075, -0.0145), beside: 0 };
  }
}

/** A grip as it is now, in the space the hand is posed in. */
export interface GripNow {
  readonly at: THREE.Vector3;
  readonly out: THREE.Vector3;
  readonly along: THREE.Vector3;
  readonly free: THREE.Vector3;
}

const face = new THREE.Vector3();
const over = new THREE.Vector3();
const arm = new THREE.Vector3();
const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3();
const basis = new THREE.Matrix4();
const PALM_OUT = new THREE.Vector3(0, 0, 1);

/** The part of `v` square to `axis`, one long. Falls back when nothing of it is left. */
function square(result: THREE.Vector3, v: THREE.Vector3, axis: THREE.Vector3, otherwise: THREE.Vector3): THREE.Vector3 {
  result.copy(v).addScaledVector(axis, -v.dot(axis));
  if (result.lengthSq() < 1e-6) result.copy(otherwise).addScaledVector(axis, -otherwise.dot(axis));
  return result.normalize();
}

/** Two directions mixed by angle: `a` at 0, `b` a quarter turn on. */
const mix = (result: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, angle: number) => {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return result.set(a.x * cos + b.x * sin, a.y * cos + b.y * sin, a.z * cos + b.z * sin);
};

/** How far round a free edge an arm comes at it: 0 straight into the face it belongs to, a quarter turn level with it. Leaves `face` and `over` square to the edge. */
function overEdge({ out, along, free }: GripNow, forearm: THREE.Vector3, up: THREE.Vector3): number {
  square(face, out, along, up);
  square(over, free, along, up);
  square(over, over, face, up);
  square(arm, forearm, along, face);
  return Math.atan2(-arm.dot(over), -arm.dot(face));
}

/** The shape a hand takes on a grip, given how the arm comes at it. */
export function shapeFor(kind: GripKind, now: GripNow, forearm: THREE.Vector3, up: THREE.Vector3): HandShapeKind {
  return kind === "hook" && overEdge(now, forearm, up) > degToRad(48) ? "lift" : kind;
}

/** How far round a bar a hand has it: 0 with the palm on its face, a quarter turn with the palm on top. */
function overBar(now: GripNow, forearm: THREE.Vector3, up: THREE.Vector3, side: number): number {
  square(face, now.out, now.along, up);
  over.copy(up);
  over.x += side * 0.6;
  square(over, over, now.along, up);
  square(over, over, face, up);
  square(arm, forearm, now.along, face);
  return Math.atan2(-arm.dot(face), arm.dot(over)) - EXTEND;
}

/** Whether the palm goes on the edge of a flat bar rather than on its face, for an arm that comes this way. */
export const onEdge = (now: GripNow, forearm: THREE.Vector3, up: THREE.Vector3, side: number): boolean => overBar(now, forearm, up, side) > Math.PI / 4;

/** A hand on a bar bends back at the wrist about this much. */
const EXTEND = degToRad(24);

/**
 * Which way the hand sits on a grip, turned so the wrist is nearest straight
 * behind the forearm. Give everything in the camera's space: `forearm` points
 * from the elbow to the grip, `up` is the building's, and `side` is 1 for the
 * right hand and -1 for the left. A bar with flat sides says which its palm
 * is on: its `edge` or its face.
 */
export function seat(result: THREE.Quaternion, kind: HandShapeKind, now: GripNow, forearm: THREE.Vector3, up: THREE.Vector3, side: number, edge?: boolean): THREE.Quaternion {
  const { out, along } = now;
  switch (kind) {
    case "lever":
    case "bar": {
      // The hand can turn about the bar: over a level one, and round the outside of an upright one.
      const free = clamp(overBar(now, forearm, up, side), degToRad(35), degToRad(100));
      const angle = edge === undefined ? free : edge ? Math.PI / 2 : 0;
      mix(Z, face, over, angle);
      mix(Y, over, face, -angle);
      break;
    }
    case "hook":
    case "lift": {
      const angle = overEdge(now, forearm, up);
      const turned = kind === "hook" ? clamp(angle, degToRad(-10), degToRad(25)) : clamp(angle, degToRad(65), degToRad(100));
      mix(Z, over, face, -turned);
      mix(Y, face, over, turned).negate();
      break;
    }
    case "push": {
      // Fingers up, tipped the way the forearm comes.
      over.copy(up).multiplyScalar(0.75).addScaledVector(forearm, 0.55);
      over.x -= side * 0.18;
      Z.copy(out);
      square(Y, over, out, forearm);
      break;
    }
    case "press":
    case "flick": {
      Y.copy(out).multiplyScalar(-0.45).addScaledVector(forearm, 0.85).normalize();
      over.copy(up);
      over.x += side * 0.5;
      square(Z, over, Y, out);
      break;
    }
    case "knob": {
      Y.copy(out).multiplyScalar(-1).addScaledVector(forearm, 0.15).normalize();
      square(Z, along, Y, up);
      break;
    }
    case "carry": {
      // The palm on its side, fingers forward and a little under it.
      Z.copy(out);
      over.set(0, 0, -1).addScaledVector(up, -0.25);
      square(Y, over, out, forearm);
      break;
    }
  }
  X.crossVectors(Y, Z).normalize();
  Z.crossVectors(X, Y);
  return result.setFromRotationMatrix(basis.makeBasis(X, Y, Z));
}

/** Which way an open hand sits on an arm held out toward something it isn't on: fingers along the arm, bent back by this much for each metre of it, the back of the hand up and out. */
export function openHand(result: THREE.Quaternion, forearm: THREE.Vector3, up: THREE.Vector3, side: number, back: number): THREE.Quaternion {
  over.copy(up);
  over.x += side * 0.5;
  square(Z, over, forearm, up);
  Y.copy(forearm).addScaledVector(Z, back).normalize();
  X.crossVectors(Y, Z).normalize();
  Z.crossVectors(X, Y);
  return result.setFromRotationMatrix(basis.makeBasis(X, Y, Z));
}

/** How much of the forearm's direction lies in the palm's own plane, from 0 to 1, for a slant to help all it can. */
const SLANT_HELPS = 0.85;
const turnBack = new THREE.Quaternion();

/**
 * How far a seated hand lies across what it holds, toward the `forearm` behind
 * it: by as much as the wrist can't bend. So the elbow hangs where it would,
 * and doesn't swing up beside the eye. It is a share of the most a hand does,
 * more than 0 counterclockwise seen from its back, and 0 when the wrist can
 * make it.
 */
export function slantFor(turn: THREE.Quaternion, kind: HandShapeKind, forearm: THREE.Vector3, wristBend: number): number {
  if (!SLANTS.has(kind)) return 0;
  arm.copy(forearm).applyQuaternion(turnBack.copy(turn).invert());
  // In the hand's own axes: the fingers are along y, and it turns about z.
  const level = Math.hypot(arm.x, arm.y);
  const off = Math.atan2(-arm.x, arm.y);
  const within = Math.cos(wristBend);
  // An arm that comes square at the palm is no nearer for a slant, so there it fades out.
  const helps = THREE.MathUtils.smoothstep(level, within, SLANT_HELPS);
  const by = helps * Math.min(Math.abs(off) - Math.acos(Math.min(1, within / Math.max(level, 1e-6))), MAX_SLANT);
  return by <= 0 ? 0 : (Math.sign(off) * by) / MAX_SLANT;
}

/** Turn a seated hand about its own palm by such a share. */
export function slantBy(turn: THREE.Quaternion, share: number): void {
  turn.multiply(turnBack.setFromAxisAngle(PALM_OUT, share * MAX_SLANT));
}
