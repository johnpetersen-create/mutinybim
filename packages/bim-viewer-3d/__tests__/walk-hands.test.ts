/** @mutinybim-bare-kernel Local first-person overlay geometry. */
import * as THREE from "three";
import { fingerFrames, graspFor, REST_POSE, thumbFrames, type GripKind, type HandGrip, type HandHold, type HandPose } from "../src/walk-grip";
import { BONES, fingerBone, FINGERS, FOREARM, FOREARM_M, HAND_ZONES, PALM, THUMB, THUMB_BONE, UPPER_ARM, UPPER_ARM_M, type HandZone } from "../src/walk-hand-shape";
import { madeHands } from "./made-hands";
import { HandBones } from "../src/walk-hand-rig";
import { SunCsmController } from "../src/csm-shadows";
import { ARM_REACH_M, CONTACT_SECONDS, WalkHands } from "../src/walk-hands";

const EYE = 1.65;
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

// A walk shows its hands once their shape is made. These tests are about what comes after.
beforeAll(() => { madeHands(); });

function rig(reduced: boolean | (() => boolean) = false, fov = 45) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fov, 1.6, 0.15, 100);
  camera.position.set(0, EYE, 0);
  camera.updateMatrixWorld();
  const hands = new WalkHands(scene, undefined, typeof reduced === "boolean" ? () => reduced : reduced);
  const [mesh] = hands.group.children;
  if (!(mesh instanceof THREE.SkinnedMesh)) throw new Error("both hands should be one skinned mesh");
  /** A bone of the left (-1) or right (1) hand, in the world. */
  const bone = (side: number, index: number) => {
    const found = mesh.skeleton.bones[index + (side > 0 ? BONES : 0)];
    if (!found) throw new Error("no such bone");
    return camera.matrixWorld.clone().multiply(found.matrixWorld);
  };
  /** Where the part of a hand that does the holding is. */
  const palm = (side: number, { grip }: HandHold) => {
    const centre = graspFor(grip.kind, grip.radius).centre.clone();
    centre.x *= side;
    return centre.applyMatrix4(bone(side, PALM));
  };
  const step = (seconds: number, each?: (elapsed: number) => void, moving = false) => {
    let moved = false;
    for (let t = 0; t < seconds - 1e-9; t += 0.01) {
      each?.(t + 0.01);
      moved = hands.step(camera, 0.01, moving);
    }
    return moved;
  };
  return { scene, camera, hands, mesh, bone, palm, step };
}

function hold(kind: GripKind, at: THREE.Vector3, more: Partial<HandGrip> = {}, seconds = 0.9): HandHold {
  const frame = new THREE.Object3D();
  frame.position.copy(at);
  return { grip: { kind, at: v(0, 0, 0), out: v(0, 0, 1), along: v(1, 0, 0), radius: 0.011, ...more }, frame, seconds };
}
/** Something that goes along with the walker. */
const carriedBy = (...given: Parameters<typeof hold>): HandHold => ({ ...hold(...given), seconds: Infinity, carried: true });
function heldAt({ grip, frame }: HandHold): THREE.Vector3 {
  frame.updateWorldMatrix(true, false);
  return grip.at.clone().applyMatrix4(frame.matrixWorld);
}

/** How far each bone of a posed hand is from a level bar through its grasp, less both their thicknesses. */
function clearances(pose: HandPose, centre: THREE.Vector3, radius: number): number[] {
  const frames = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()] as const;
  const gaps = (bones: readonly number[], radii: readonly number[]) => {
    let least = Infinity;
    for (const [b, frame] of frames.entries()) for (let t = 0; t <= 1; t += 0.1) {
      const p = v(0, (bones[b] ?? 0) * t, 0).applyMatrix4(frame);
      least = Math.min(least, Math.hypot(p.y - centre.y, p.z - centre.z) - radius - THREE.MathUtils.lerp(radii[b] ?? 0, radii[b + 1] ?? 0, t));
    }
    return least;
  };
  const fingers = FINGERS.map((finger, i) => { fingerFrames(finger, pose, 4 * i, frames); return gaps(finger.bones, finger.radii); });
  thumbFrames(pose, frames);
  return [...fingers, gaps(THUMB.bones.slice(), THUMB.radii.slice())];
}

describe("closing round a bar", () => {
  it.each([5, 8, 11, 16, 22])("lays fingers and thumb on a bar %i mm in radius and not in it", (mm) => {
    const { open, closed, centre } = graspFor("lever", mm / 1000);
    for (const gap of clearances(closed, centre, mm / 1000)) {
      expect(gap).toBeGreaterThan(-0.002);
      expect(gap).toBeLessThan(0.012);
    }
    // The fingers go right round the far side of it.
    const frames = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()] as const;
    fingerFrames(FINGERS[1], closed, 4, frames);
    expect(v(0, FINGERS[1].bones[2], 0).applyMatrix4(frames[2]).z).toBeLessThan(centre.z - mm / 1000);
    expect(open).not.toEqual(closed);
  });
});

test("a hand is 190 mm long", () => {
  const [, middle] = FINGERS;
  expect(middle.at[1] + middle.bones.reduce((sum, b) => sum + b, 0) + middle.radii[3]).toBeCloseTo(0.19, 2);
});

test("the palm is on a lever within a fifth of a second and stays on it while the door swings", () => {
  const { hands, camera, palm, step, bone } = rig();
  const leaf = new THREE.Group();
  leaf.position.set(-0.75, 0, -0.62);
  const lever = hold("lever", v(0.8, 1.01, 0.065), { free: v(1, 0, 0) }, 0.94);
  leaf.add(lever.frame);
  hands.take(lever, camera);
  step(CONTACT_SECONDS + 0.05);
  expect(palm(1, lever).distanceTo(heldAt(lever))).toBeLessThan(0.006);
  let last = bone(1, PALM);
  step(0.5, (t) => {
    // It turns down, then the leaf goes away from the walker.
    lever.frame.rotation.z = -0.7 * Math.min(1, t / 0.12);
    leaf.rotation.y = 0.35 * Math.max(0, t - 0.12);
    if (t < 0.02) return;
    expect(palm(1, lever).distanceTo(heldAt(lever))).toBeLessThan(0.012);
    const next = bone(1, PALM);
    // It never jumps, nor stretches.
    expect(v(0, 0, 0).applyMatrix4(next).distanceTo(v(0, 0, 0).applyMatrix4(last))).toBeLessThan(0.03);
    expect(next.getMaxScaleOnAxis()).toBeCloseTo(1, 5);
    last = next;
  });
  expect(palm(1, lever).distanceTo(heldAt(lever))).toBeLessThan(0.006);
});

test("a hand turns with a knob", () => {
  const { hands, camera, step, bone } = rig();
  const knob = hold("knob", v(0.1, 1.2, -0.55), { radius: 0.026 });
  hands.take(knob, camera);
  step(0.3);
  const before = new THREE.Quaternion().setFromRotationMatrix(bone(1, PALM));
  step(0.2, (t) => { knob.frame.rotation.z = -3 * t; });
  expect(new THREE.Quaternion().setFromRotationMatrix(bone(1, PALM)).angleTo(before)).toBeGreaterThan(0.4);
});

test("a fingertip meets a button and a palm a plate at the point touched", () => {
  for (const kind of ["press", "push"] as const) {
    const { hands, camera, palm, step } = rig();
    const touched = hold(kind, v(0.1, 1.3, -0.5));
    hands.take(touched, camera);
    step(0.3);
    expect(palm(1, touched).distanceTo(heldAt(touched))).toBeLessThan(0.004);
  }
});

test.each([1, -1])("the side of a fingertip is on the switch it pushes over, whichever way the arm comes (%i)", (way) => {
  for (const x of [-0.3, 0, 0.3]) {
    const { hands, camera, step, bone } = rig();
    const touched = hold("flick", v(x, 1.3, -0.5), { along: v(way, 0, 0) });
    hands.take(touched, camera);
    step(0.3);
    // The nearest fingertip's round end, by its middle.
    const tips = [-1, 1].map((side) => v(0, FINGERS[0].bones[2], 0).applyMatrix4(bone(side, fingerBone(0) + 2)).sub(heldAt(touched)));
    const [tip] = tips.sort((a, b) => a.length() - b.length());
    expect(tip?.x).toBeCloseTo(-way * FINGERS[0].radii[3], 3);
    expect(Math.hypot(tip?.y ?? NaN, tip?.z ?? NaN)).toBeLessThan(0.001);
  }
});

test("the hand on the free side is the one that goes, or else the nearer", () => {
  const goes = (at: THREE.Vector3, free?: THREE.Vector3) => {
    const { hands, camera, step, palm } = rig();
    const held = hold("lever", at, free ? { free } : {});
    hands.take(held, camera);
    step(0.3);
    return palm(1, held).distanceTo(heldAt(held)) < palm(-1, held).distanceTo(heldAt(held)) ? "right" : "left";
  };
  expect(goes(v(0.05, 1.05, -0.6), v(1, 0, 0))).toBe("right");
  expect(goes(v(0.05, 1.05, -0.6), v(-1, 0, 0))).toBe("left");
  expect(goes(v(0.3, 1.05, -0.6))).toBe("right");
  expect(goes(v(-0.3, 1.05, -0.6))).toBe("left");
  expect(goes(v(0, 1.05, -0.6))).toBe("right");
});

test("a distant grip on a carried part keeps the wrist within 1.45 m of the eye", () => {
  const { hands, camera, step, bone } = rig();
  const part = carriedBy("carry", v(0.18, 1.3, -2), { out: v(1, 0, 0), along: v(0, 0, 1) });
  step(0.4, () => hands.keep([null, part], camera));
  const wrist = v(0, 0, 0).setFromMatrixPosition(bone(1, FOREARM));
  expect(wrist.distanceTo(camera.position)).toBeCloseTo(1.45, 3);
});

test("two hands keep hold of one thing until there is nothing to hold", () => {
  const { hands, camera, palm, step } = rig();
  const left = carriedBy("carry", v(-0.18, 1.3, -0.5), { out: v(-1, 0, 0), along: v(0, 0, 1) });
  const right = carriedBy("carry", v(0.18, 1.3, -0.5), { out: v(1, 0, 0), along: v(0, 0, 1) });
  step(4, () => hands.keep([left, right], camera));
  expect(palm(-1, left).distanceTo(heldAt(left))).toBeLessThan(0.004);
  expect(palm(1, right).distanceTo(heldAt(right))).toBeLessThan(0.004);
  step(1, () => hands.keep([null, null], camera));
  expect(step(0.02)).toBe(false);
});

test.each([false, true])("hands stay on a wheel, cost nothing while it stays put, and come back to it (reduced motion: %s)", (reduced) => {
  const { hands, camera, palm, step } = rig(reduced);
  const wheel = [-0.15, 0.15].map((x) => hold("bar", v(x, 1.2, -0.55), { out: v(0, 0.87, 0.5), along: v(0, 0, -1), radius: 0.014 }, Infinity));
  const [left, right] = wheel;
  if (!left || !right) throw new Error("two sides");
  const keep = () => hands.keep([left, right], camera);
  const on = (side: number, held: HandHold) => palm(side, held).distanceTo(heldAt(held)) < 0.004;
  expect(step(2, keep)).toBe(false);
  expect([on(-1, left), on(1, right)]).toEqual([true, true]);
  // The driver and the wheel go together.
  camera.position.x += 2;
  for (const { frame } of wheel) frame.position.x += 2;
  expect(step(0.01, keep)).toBe(false);
  expect(on(1, right)).toBe(true);
  // One hand works something else, then goes back. The other never leaves.
  const key = hold("press", v(2.2, 1.4, -0.6), {}, 0.3);
  hands.take(key, camera);
  step(0.25, () => { keep(); expect(on(-1, left)).toBe(true); });
  expect(on(1, right)).toBe(false);
  step(1.5, keep);
  expect(on(1, right)).toBe(true);
  // Looking behind, they let go and don't snatch at it.
  camera.rotation.y = Math.PI;
  step(1, keep);
  expect(step(0.01, keep)).toBe(false);
  camera.rotation.y = 0;
  step(1.5, keep);
  expect([on(-1, left), on(1, right)]).toEqual([true, true]);
});

/** One sleeve before the eye: how near it comes, the share of the view it covers, and how far its elbow is above its wrist. */
function sleeve({ camera, bone }: ReturnType<typeof rig>, side: number) {
  const seen = (index: number) => camera.matrixWorldInverse.clone().multiply(bone(side, index));
  const start = (m: THREE.Matrix4) => new THREE.Vector3().setFromMatrixPosition(m);
  const back = (m: THREE.Matrix4, length: number) => v(0, -length, 0).applyMatrix4(m);
  const [fore, upper] = [seen(FOREARM), seen(UPPER_ARM)];
  const [wrist, elbow, shoulder] = [start(fore), start(upper), back(upper, UPPER_ARM_M)];
  const balls = Array.from({ length: 41 }, (_, i) => {
    const t = i / 20;
    return t <= 1 ? { at: wrist.clone().lerp(elbow, t), r: THREE.MathUtils.lerp(0.037, 0.047, t) } : { at: elbow.clone().lerp(shoulder, t - 1), r: THREE.MathUtils.lerp(0.047, 0.052, t - 1) };
  });
  const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  let covered = 0;
  const [wide, high] = [64, 40];
  for (let i = 0; i < wide; i++) for (let j = 0; j < high; j++) {
    const ray = v((2 * (i + 0.5) / wide - 1) * half * camera.aspect, (2 * (j + 0.5) / high - 1) * half, -1).normalize();
    if (balls.some(({ at, r }) => at.dot(ray) > 0 && at.lengthSq() - at.dot(ray) ** 2 < r * r)) covered++;
  }
  const world = (p: THREE.Vector3) => p.clone().applyMatrix4(camera.matrixWorld);
  expect(elbow.distanceTo(back(fore, FOREARM_M))).toBeLessThan(1e-6);
  return { near: Math.min(...balls.map(({ at, r }) => at.length() - r)), share: covered / wide / high, elbowUp: world(elbow).y - world(wrist).y };
}

test("a driver's sleeves stay low while the wheel they hold goes round, and their fingers stay closed on it", () => {
  const here = rig();
  const { hands, camera, palm, step, bone } = here;
  camera.rotation.x = -0.62;
  camera.updateMatrixWorld();
  // A wheel lying flat, half a metre down and half a metre ahead, held at ten and two.
  const middle = v(0, EYE - 0.53, -0.57);
  const wheel = new THREE.Object3D();
  wheel.position.copy(middle);
  const [left, right] = ([-1, 1] as const).map((side): HandHold => ({
    grip: { kind: "bar", at: v(side * 0.107, 0, -0.107), out: v(0, 0.89, 0.45).normalize(), along: v(0.71, 0, side * 0.71).normalize(), radius: 0.014 }, frame: wheel, seconds: Infinity,
  }));
  if (!left || !right) throw new Error("two sides");
  const keep = () => hands.keep([left, right], camera);
  step(1, keep);
  /** How far a finger's bones are from the straight line the rim runs in where it is held. */
  const fingerGap = (side: number, { grip }: HandHold, finger: 0 | 1 | 2 | 3) => {
    const along = grip.along.clone().transformDirection(wheel.matrixWorld);
    const { bones, radii } = FINGERS[finger];
    return Math.min(...bones.flatMap((length, b) => [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const p = v(0, length * t, 0).applyMatrix4(bone(side, fingerBone(finger) + b)).sub(heldAt({ grip, frame: wheel, seconds: 0 }));
      return p.addScaledVector(along, -p.dot(along)).length() - grip.radius - THREE.MathUtils.lerp(radii[b] ?? 0, radii[b + 1] ?? 0, t);
    })));
  };
  const turned = new Map<number, THREE.Quaternion>();
  // Round to the left as far as it goes, back past straight, and as far to the right.
  for (const deg of Array.from({ length: 73 }, (_, i) => (i <= 24 ? 2.5 * i : 60 - 2.5 * (i - 24)))) {
    wheel.rotation.y = THREE.MathUtils.degToRad(deg);
    step(0.02, keep);
    for (const [side, held] of [[-1, left], [1, right]] as const) {
      const { near, share, elbowUp } = sleeve(here, side);
      expect(near).toBeGreaterThan(0.25);
      expect(share).toBeLessThan(0.1);
      expect(elbowUp).toBeLessThan(0.15);
      expect(palm(side, held).distanceTo(heldAt(held))).toBeLessThan(0.004);
      for (const finger of [0, 1, 2, 3] as const) expect(Math.abs(fingerGap(side, held, finger))).toBeLessThan(0.003);
      const now = new THREE.Quaternion().setFromRotationMatrix(bone(side, PALM));
      // It never flips over.
      expect(now.angleTo(turned.get(side) ?? now)).toBeLessThan(0.25);
      turned.set(side, now);
    }
  }
});

test.each([["square", 0, 60], ["at a slant", 60, 0]])("a hand that held %s lets go that way, however what it held turns", (_, before, after) => {
  const { hands, camera, step, bone } = rig();
  camera.rotation.x = -0.62;
  camera.updateMatrixWorld();
  // The left of a wheel lying flat. Turned 60 degrees to the left, the wrist can't make it square.
  const wheel = new THREE.Object3D();
  wheel.position.set(0, EYE - 0.53, -0.57);
  const turnTo = (deg: number) => { wheel.rotation.y = THREE.MathUtils.degToRad(deg); };
  const held: HandHold = { grip: { kind: "bar", at: v(-0.107, 0, -0.107), out: v(0, 0.89, 0.45).normalize(), along: v(0.71, 0, -0.71).normalize(), radius: 0.014 }, frame: wheel, seconds: Infinity };
  /** How far off square it lies. */
  const off = () => {
    wheel.updateMatrixWorld();
    const across = new THREE.Vector3().setFromMatrixColumn(bone(-1, PALM), 0).normalize();
    return THREE.MathUtils.radToDeg(Math.acos(Math.min(1, Math.abs(across.dot(held.grip.along.clone().transformDirection(wheel.matrixWorld))))));
  };
  turnTo(before);
  step(1, () => hands.keep([held, null], camera));
  const holding = off();
  if (before === 0) expect(holding).toBeLessThan(8);
  else expect(holding).toBeGreaterThan(15);
  hands.keep([null, null], camera);
  turnTo(after);
  // It is still on it for the first moment of letting go.
  step(0.03);
  expect(off()).toBeCloseTo(holding, 3);
});

test.each([-1, 1])("a hand that opens or closes a door stays square across its lever, hinged on side %i", (hinge) => {
  const { hands, camera, step, bone, palm } = rig();
  camera.rotation.x = -0.56;
  camera.updateMatrixWorld();
  let holding = 0;
  for (const swing of [-1, 1]) for (let open = 0; open <= 90; open += 5) {
    const leaf = new THREE.Object3D();
    leaf.position.set(hinge * 0.45, 0, -0.65);
    leaf.rotation.y = THREE.MathUtils.degToRad(swing * hinge * open);
    const lever: HandHold = { grip: { kind: "lever", at: v(-hinge * 0.78, 1.01, 0.065), out: v(0, 0, 1), along: v(1, 0, 0), free: v(hinge, 0, 0), radius: 0.011 }, frame: leaf, seconds: 1 };
    hands.take(lever, camera);
    step(0.5);
    for (const side of [-1, 1]) {
      if (palm(side, lever).distanceTo(heldAt(lever)) > 0.02) continue;
      holding++;
      expect(Math.abs(new THREE.Vector3().setFromMatrixColumn(bone(side, PALM), 0).normalize().dot(lever.grip.along.clone().transformDirection(leaf.matrixWorld)))).toBeGreaterThan(0.9999);
    }
    step(1.5);
  }
  expect(holding).toBeGreaterThan(15);
});

test.each([
  ["rung to rung", v(1, 0, 0), 0.13],
  ["up a pole", v(0, 1, 0), 0],
  ["up a net's strands", v(0, 1, 0), 0.2],
] as const)("hands that hang from what they hold stay square across it, %s, wherever the climber looks", (_, along, x) => {
  for (const pitch of [-0.6, 0, 0.5]) {
    const { hands, camera, step, bone } = rig();
    camera.rotation.x = pitch;
    camera.updateMatrixWorld();
    const next = (side: number, y: number): HandHold => ({ ...hold("bar", v(side * x, y, -0.4), { along, out: v(0, 0, 1), radius: 0.013 }, Infinity), contact: 0.13, hanging: true });
    // Both in view from the start, or a hand rests until its hold comes down to it.
    const held: [HandHold, HandHold] = [next(-1, EYE - 0.04), next(1, EYE + 0.26)];
    step(1, () => hands.keep(held, camera));
    // The body goes up, and each hand in turn leaves its hold for one further up.
    for (let i = 0; i < 200; i++) {
      for (const [hand, side] of [[0, -1], [1, 1]] as const) {
        const { position } = held[hand].frame;
        position.y -= 0.0125;
        if (position.y < EYE - 0.34) held[hand] = next(side, position.y + 0.6);
      }
      step(0.01, () => hands.keep(held, camera));
      for (const side of [-1, 1]) expect(Math.abs(new THREE.Vector3().setFromMatrixColumn(bone(side, PALM), 0).normalize().dot(along))).toBeGreaterThan(0.9999);
    }
  }
});

test.each([
  ["a rung", "bar", v(0.17, 1.3, -0.5), v(1, 0, 0), v(0, 0, 1), 0],
  ["a rung overhead", "bar", v(0.17, 1.9, -0.5), v(1, 0, 0), v(0, 0, 1), 0.3],
  ["a rung low down", "bar", v(0.17, 1, -0.5), v(1, 0, 0), v(0, 0, 1), -0.6],
  ["a ladder's rail", "bar", v(0.24, 1.35, -0.45), v(0, 1, 0), v(0, 0, 1), 0],
  ["a door's lever", "lever", v(0.1, 1.01, -0.6), v(1, 0, 0), v(0, 0, 1), -0.5],
  ["an upright handle", "bar", v(0.15, 1.1, -0.55), v(0, 1, 0), v(0, 0, 1), -0.4],
] as const)("a hand lies square across %s, where the wrist can make it", (_, kind, at, along, out, pitch) => {
  const { hands, camera, step, bone } = rig();
  camera.rotation.x = pitch;
  camera.updateMatrixWorld();
  const held = hold(kind, at, { along, out }, Infinity);
  step(1, () => hands.keep([null, held], camera));
  const across = new THREE.Vector3().setFromMatrixColumn(bone(1, PALM), 0).normalize();
  expect(Math.abs(across.dot(along))).toBeCloseTo(1, 6);
});

test("hands go back to rest and then cost nothing", () => {
  const { hands, camera, mesh, step, bone } = rig();
  step(0.05);
  const rest = bone(1, fingerBone(0));
  hands.take(hold("lever", v(0.1, 1.05, -0.6)), camera);
  expect(step(0.3)).toBe(true);
  step(1.5);
  expect(v(0, 0, 0).applyMatrix4(bone(1, fingerBone(0))).distanceTo(v(0, 0, 0).applyMatrix4(rest))).toBeLessThan(1e-6);
  mesh.skeleton.update();
  const sent = mesh.skeleton.boneTexture?.version;
  // A camera that only looks about still carries them, with nothing to upload.
  camera.rotation.y = 0.4;
  expect(step(0.3)).toBe(false);
  mesh.skeleton.update();
  expect(mesh.skeleton.boneTexture?.version).toBe(sent);
  expect(step(0.05, undefined, true)).toBe(true);
});

test("a hand lets go of what swings behind the walker or out of reach", () => {
  for (const gone of [v(0, 1, 0.5), v(0, 1.2, -2.2)]) {
    const { hands, camera, step } = rig();
    const held = hold("bar", v(0, 1.1, -0.6), {}, 30);
    hands.take(held, camera);
    step(0.4);
    held.frame.position.copy(gone);
    step(0.6);
    expect(step(0.02)).toBe(false);
  }
});

test("a slow first frame releases the current button when reduced motion shortens the press", () => {
  const { hands, camera, palm, step } = rig(true);
  for (const x of [0.1, 0.35]) {
    const button = hold("press", v(x, 1.3, -0.5));
    hands.take(button, camera);
    // One viewer frame can outlast the 0.24 s press. Exercise both a fresh and a reused hand.
    hands.step(camera, 0.25, false);
    expect(palm(1, button).distanceTo(heldAt(button))).toBeLessThan(0.004);
    expect(step(0.2)).toBe(false);
  }
});

test("reduced motion is over sooner", () => {
  const busy = (reduced: boolean) => {
    const { hands, camera, step } = rig(reduced);
    hands.take(hold("lever", v(0.1, 1.05, -0.6)), camera);
    let seconds = 0;
    while (step(0.01) && seconds < 5) seconds += 0.01;
    return seconds;
  };
  expect(busy(true)).toBeLessThan(0.5);
  expect(busy(false)).toBeGreaterThan(1.1);
});

test("resting hands fill the same part of the view through any lens", () => {
  const seen = (fov: number) => {
    const { camera, step, bone } = rig(false, fov);
    step(0.02);
    return [-1, 1].map((side) => v(0, 0, 0).applyMatrix4(bone(side, fingerBone(1))).project(camera));
  };
  const [narrow, wide] = [seen(45), seen(80)];
  for (const [i, point] of narrow.entries()) {
    expect(wide[i]?.x).toBeCloseTo(point.x, 5);
    expect(wide[i]?.y).toBeCloseTo(point.y, 5);
    expect(Math.abs(point.x)).toBeLessThan(1);
  }
});

test("resting hands hang low at the sides in a loose fist, no mirror of each other, and leave the middle of the view free", () => {
  const { camera, step, bone } = rig();
  step(0.02);
  // The back of the hand is up and out, and the fingers point ahead.
  const way = (side: number, i: number) => new THREE.Vector3().setFromMatrixColumn(bone(side, PALM), i).normalize();
  for (const side of [-1, 1]) {
    expect(way(side, 1).z).toBeLessThan(-0.9);
    expect(way(side, 2).y).toBeGreaterThan(0.7);
    expect(side * way(side, 2).x).toBeGreaterThan(0.2);
  }
  const [left, right] = [-1, 1].map((side) => v(0, 0, 0).applyMatrix4(bone(side, PALM)));
  expect(right!.y - left!.y).toBeGreaterThan(0.004);
  expect(left!.z - right!.z).toBeGreaterThan(0.004);
  for (const side of [-1, 1]) for (const finger of [0, 1, 2, 3] as const) {
    const knuckle = bone(side, fingerBone(finger)), end = bone(side, fingerBone(finger) + 2);
    for (const joint of [knuckle, end]) {
      const seen = v(0, 0, 0).applyMatrix4(joint).project(camera);
      expect(seen.y).toBeLessThan(-0.55);
      expect(Math.abs(seen.x)).toBeGreaterThan(0.25);
    }
    // The last bone points well down from where the first one does.
    const along = (m: THREE.Matrix4) => new THREE.Vector3().setFromMatrixColumn(m, 1).normalize();
    expect(along(knuckle).angleTo(along(end))).toBeGreaterThan(THREE.MathUtils.degToRad(45));
  }
});

/** Where the group has the hands, beside the camera that carries them. */
const offset = ({ camera, hands }: ReturnType<typeof rig>) =>
  new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld.clone().invert().multiply(hands.group.matrix));

test("resting hands trail a turn and drop when someone looks down, with nothing to upload, unless less motion is asked for", () => {
  const seen = [false, true].map((reduced) => {
    const one = rig(reduced);
    const { camera, mesh, step } = one;
    step(0.02);
    mesh.skeleton.update();
    const sent = mesh.skeleton.boneTexture?.version;
    // To the left: the hands stay behind, on the right.
    camera.rotation.y = 0.2;
    expect(step(0.01)).toBe(!reduced);
    const turned = offset(one);
    expect(step(0.4)).toBe(false);
    expect(offset(one).length()).toBeCloseTo(0, 6);
    camera.rotation.set(-1, 0, 0);
    step(0.5);
    mesh.skeleton.update();
    expect(mesh.skeleton.boneTexture?.version).toBe(sent);
    return { turned, down: offset(one) };
  });
  const [free, less] = seen;
  expect(free!.turned.x).toBeGreaterThan(0.005);
  expect(free!.down.y).toBeLessThan(-0.01);
  expect(less!.turned.length() + less!.down.length()).toBeCloseTo(0, 6);
});

test("a change to less motion takes effect mid-turn without touching a control", () => {
  let calm = false;
  const one = rig(() => calm);
  const { camera, step } = one;
  step(0.02);
  camera.rotation.y = 0.2;
  step(0.01);
  expect(offset(one).x).toBeGreaterThan(0.005);
  calm = true;
  expect(step(0.01)).toBe(true);
  expect(offset(one).length()).toBeCloseTo(0, 6);
  camera.rotation.set(-1, 0, 0);
  expect(step(0.01)).toBe(false);
  expect(offset(one).length()).toBeCloseTo(0, 6);
  calm = false;
  expect(step(0.01)).toBe(true);
  expect(offset(one).y).toBeLessThan(-0.01);
});

test("hands swing further and faster at a run than at a walk", () => {
  const swings = (metresPerSecond: number, reduced = false) => {
    const { camera, step, bone } = rig(reduced);
    const local = () => v(0, 0, 0).applyMatrix4(camera.matrixWorld.clone().invert().multiply(bone(1, PALM))).z;
    const go = () => { camera.position.z -= metresPerSecond * 0.01; };
    step(1, go, true);
    let least = Infinity, most = -Infinity, turns = 0, was = local(), up = false;
    step(2, () => {
      go();
      const z = local();
      least = Math.min(least, z);
      most = Math.max(most, z);
      if (z > was !== up) turns++;
      up = z > was;
      was = z;
    }, true);
    return { reach: most - least, turns };
  };
  const walk = swings(3.2), run = swings(9.6), calm = swings(9.6, true);
  expect(run.reach).toBeGreaterThan(2 * walk.reach);
  expect(run.turns).toBeGreaterThan(walk.turns);
  expect(calm.reach).toBeCloseTo(walk.reach, 3);
});

test("a resting hand is drawn in front of what stands beside the walker, and at its true depth on what it holds", () => {
  const { camera, hands, step } = rig();
  const { uniforms, vertexShader } = compiled(hands.material);
  const inFront = uniforms.inFront?.value as THREE.Vector2;
  step(0.02);
  expect(inFront.toArray()).toEqual([1, 1]);
  hands.take(hold("lever", v(0.1, 1.05, -0.6)), camera);
  step(0.3);
  expect(inFront.toArray()).toEqual([1, 0]);
  step(2);
  expect(inFront.toArray()).toEqual([1, 1]);
  expect(vertexShader).toContain("0.05 * gl_Position.z - 0.95 * gl_Position.w");
  expect(vertexShader).toContain("gl_Position.z = max(");
});

test.each([false, true])("the gloves' shader is built out of the way once, for the buffer it is drawn to, and they show when it is done (offscreen: %s)", async (offscreen) => {
  const { scene, camera, hands, mesh } = rig();
  const screen = { screen: true };
  let target: unknown = screen, built: unknown, finish = () => {};
  const compileAsync = jest.fn(() => {
    built = target;
    return new Promise<void>((resolve) => { finish = resolve; });
  });
  const renderer = { getRenderTarget: () => target, setRenderTarget: (to: unknown) => { target = to; }, compileAsync } as unknown as THREE.WebGLRenderer;
  const done = jest.fn();
  hands.warm(renderer, camera, offscreen, done);
  hands.warm(renderer, camera, offscreen, done);
  expect(compileAsync.mock.calls).toEqual([[mesh, camera, scene]]);
  expect(built === screen).toBe(!offscreen);
  expect(target).toBe(screen);
  expect([mesh.visible, done.mock.calls.length]).toEqual([false, 0]);
  finish();
  await Promise.resolve();
  expect([mesh.visible, done.mock.calls.length]).toEqual([true, 1]);
});

test.each(["throw", "reject"])("a failed warm-up (%s) restores the render target and falls back to drawing", async (failure) => {
  const { scene, camera, hands, mesh } = rig();
  const screen = { screen: true };
  let target: unknown = screen;
  const disposed = jest.fn(), done = jest.fn();
  const compileAsync = jest.fn(() => {
    if (failure === "throw") throw new Error("warm-up interrupted");
    return Promise.reject(new Error("warm-up interrupted"));
  });
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget: (to: unknown) => {
      if (to instanceof THREE.WebGLRenderTarget) to.addEventListener("dispose", disposed);
      target = to;
    },
    compileAsync,
  } as unknown as THREE.WebGLRenderer;
  const warning = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(() => hands.warm(renderer, camera, true, done)).not.toThrow();
    await Promise.resolve();
    expect(target).toBe(screen);
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(mesh.visible).toBe(true);
    expect(done).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(compileAsync.mock.calls).toEqual([[mesh, camera, scene]]);
  } finally {
    warning.mockRestore();
  }
});

/** The gloves' shader as three.js would hand it to them. */
function compiled(material: THREE.Material) {
  const { uniforms, vertexShader, fragmentShader } = THREE.ShaderLib.physical;
  const shader = { uniforms: { ...uniforms }, vertexShader, fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, null as unknown as THREE.WebGLRenderer);
  return shader;
}

test("the place lights the gloves: sun, lamps, sky and shadows, with a light of their own only where it is dark", () => {
  const { hands, mesh } = rig();
  expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
  expect(mesh.material).toBe(hands.material);
  expect([mesh.receiveShadow, mesh.castShadow]).toEqual([true, false]);
  const { uniforms, vertexShader, fragmentShader } = compiled(hands.material);
  // Each part found its place in three.js's own shader.
  for (const part of ["vDrawn = position", "attribute vec4 finish"]) expect(vertexShader).toContain(part);
  for (const part of ["Glove glove = gloveAt(", "roughnessFactor = glove.roughness", "normal = gloveNormal(", "vFinish.z * steady", "vec3 least =", "max( lightDistance, 1.2 )"]) expect(fragmentShader).toContain(part);
  expect(fragmentShader).toContain("#include <lights_fragment_begin>");
  // smoothstep has undefined results with the edges in reverse order.
  expect(fragmentShader).toContain("1.0 - smoothstep( 0.4, 0.5, side )");
  // A crop box cuts the model and not the walker.
  expect(fragmentShader).not.toContain("#include <clipping_planes_fragment>");
  // What they give off looks the same however far the eyes have opened.
  mesh.onBeforeRender({ toneMappingExposure: 4 } as THREE.WebGLRenderer, new THREE.Scene(), new THREE.Camera(), mesh.geometry, mesh.material, new THREE.Group());
  expect(uniforms.steady?.value).toBe(0.25);
});

test("the sun's cascades light the gloves and leave their shader as it was", () => {
  const { scene, camera, hands } = rig();
  const sun = new SunCsmController();
  const sync = (enabled: boolean) => sun.sync({ scene, camera, sunDirection: v(1, 1, 0), sunColorHex: 0xffffff, sunIntensity: 2, cascades: 3, maxFarM: 60, shadowMapSize: 512, enabled });
  expect(sync(true)).toBe(true);
  sun.setupMaterial(hands.material);
  const under = compiled(hands.material);
  expect(under.uniforms.CSM_cascades).toBeDefined();
  expect(under.fragmentShader).toContain("gloveAt(");
  sync(false);
  const after = compiled(hands.material);
  expect(after.uniforms.CSM_cascades).toBeUndefined();
  expect(after.fragmentShader).toContain("gloveAt(");
});

test("the grip is on the palm and the fingertips, and off the back of the hand", () => {
  const { grip, joint, normal, position, zone } = madeHands();
  const share = (of: (i: number) => boolean) => {
    const on = Array.from(zone.keys()).filter((i) => zone[i] === HAND_ZONES.fabric && of(i));
    return on.filter((i) => (grip[i] ?? 0) > 0).length / on.length;
  };
  const up = (i: number) => normal[3 * i + 2] ?? 0, along = (i: number) => position[3 * i + 1] ?? 0;
  expect(share((i) => up(i) < -0.8 && along(i) > 0.03)).toBeGreaterThan(0.97);
  expect(share((i) => up(i) > 0.8 && (joint[i] ?? 0) < 2)).toBe(0);
  expect(share((i) => (joint[i] ?? 0) > 2.7)).toBe(1);
});

test("hands take no picks, wear a walker's colours, and leave nothing behind", () => {
  const { scene, hands, mesh, step } = rig();
  step(0.02);
  const ray = new THREE.Raycaster(v(0, EYE, 0), v(0.3, -0.35, -0.7).normalize());
  expect(ray.intersectObjects(scene.children)).toHaveLength(0);
  const color = mesh.geometry.getAttribute("color");
  hands.wear({ hand: new THREE.Color(0, 0, 1), sleeve: new THREE.Color(0, 1, 0) });
  for (let i = 0; i < color.count; i += 97) expect(color.getX(i)).toBe(0);
  hands.wear(null);
  expect(color.getX(madeHands().zone.indexOf(HAND_ZONES.panel))).toBeGreaterThan(0);
  const release = jest.spyOn(mesh.geometry, "dispose");
  hands.dispose();
  expect(scene.children).toHaveLength(0);
  expect(release).toHaveBeenCalled();
});

test("a bare hand has nails and skin in place of the glove, with a sleeve or an arm, in the same one draw", () => {
  const { hands, mesh } = rig();
  const { zone, parts } = madeHands();
  const { geometry, material } = mesh, zones = () => {
    const index = geometry.getIndex(), out = new Set<number>();
    for (let i = 0; i < geometry.drawRange.count; i++) out.add(zone[(index?.getX(i) ?? 0) % zone.length] ?? -1);
    return [...out].sort((a, b) => a - b);
  };
  const { fabric, sleeve, nail, arm } = HAND_ZONES, weave = () => geometry.getAttribute("finish").getY(zone.indexOf(fabric));
  const gloved = [zones(), geometry.drawRange.count, weave()];
  expect(gloved[0]).not.toContain(nail);
  const hand = new THREE.Color("#8b5841"), program = material.customProgramCacheKey();
  hands.wear({ hand, sleeve: new THREE.Color("#0f407b"), bare: true });
  expect(zones()).toEqual([fabric, sleeve, nail]);
  // No weave of a glove's, and no other shader for it.
  expect([weave(), mesh.material === material, material.customProgramCacheKey()]).toEqual([4, true, program]);
  expect(geometry.drawRange.count).toBe(2 * (parts.hand.length + parts.nails.length + parts.cloth.length));
  hands.wear({ hand, bare: true });
  expect(zones()).toEqual([fabric, nail, arm]);
  const color = geometry.getAttribute("color"), wrist = zone.indexOf(arm);
  expect([color.getX(wrist), color.getY(wrist), color.getZ(wrist)]).toEqual([hand.r, hand.g, hand.b].map((v) => expect.closeTo(v, 5)));
  // Never more to draw than the glove.
  expect(geometry.drawRange.count).toBeLessThan(Number(gloved[1]));
  hands.wear(null);
  expect([zones(), geometry.drawRange.count, weave()]).toEqual(gloved);
});

test("each nail lies on the end of its own finger, and a bare arm leaves the wrist without a step", () => {
  const { zone, position, parts, skinIndex } = madeHands();
  const at = (i: number) => new THREE.Vector3().fromArray(position, 3 * i);
  const skin = [...new Set(parts.hand)].map(at);
  const off = (i: number) => Math.min(...skin.map((p) => p.distanceTo(at(i))));
  const nails = [...zone.keys()].filter((i) => zone[i] === HAND_ZONES.nail);
  expect(new Set(nails.map((i) => skinIndex[4 * i]))).toEqual(new Set([THUMB_BONE + 2, ...FINGERS.map((_, i) => fingerBone(i) + 2)]));
  for (const i of nails.filter((_, n) => n % 9 === 0)) expect(off(i)).toBeLessThan(0.0025);
  const joins = [...zone.keys()].filter((i) => zone[i] === HAND_ZONES.arm && at(i).y > -0.05);
  expect(joins.length).toBeGreaterThan(50);
  for (const i of joins) expect(off(i)).toBeLessThan(0.0025);
});

test("the glove keeps its plates, cuff and neon trim in any colours, and each plate rides on one bone", () => {
  const { scene, hands, mesh } = rig();
  const { zone, skinWeight, skinIndex } = madeHands();
  const color = mesh.geometry.getAttribute("color");
  const lightest = (on: HandZone) => {
    const out = new THREE.Color(0, 0, 0), c = new THREE.Color();
    zone.forEach((z, i) => { if (z === on && c.fromBufferAttribute(color, i).r + c.g + c.b > out.r + out.g + out.b) out.copy(c); });
    return out;
  };
  const { panel, fabric, silver, trim, ink, sleeve, stripe } = HAND_ZONES;
  const sum = (c: THREE.Color) => c.r + c.g + c.b;
  const looks = () => {
    for (const [light, dark] of [[panel, fabric], [silver, fabric], [trim, ink], [stripe, sleeve]] as const) expect(sum(lightest(light))).toBeGreaterThan(1.05 * sum(lightest(dark)));
  };
  looks();
  // Neon: yellow green.
  expect(lightest(trim).g).toBeGreaterThan(3 * lightest(trim).b);
  // An avatar's one record colours all of it.
  hands.wear({ hand: new THREE.Color(0.3, 0.3, 0.35), sleeve: new THREE.Color(0.5, 0.1, 0) });
  looks();
  for (const on of [panel, fabric, silver, trim, ink]) expect(lightest(on).b / lightest(on).r).toBeCloseTo(0.35 / 0.3, 4);
  for (const on of [sleeve, stripe]) expect(lightest(on).b).toBe(0);
  zone.forEach((z, i) => { if (z === panel || z === silver) expect(skinWeight[4 * i]).toBe(1); });
  // The four guards over the knuckles stay on the back of the hand while the fingers curl.
  const guards = new Set<number>();
  zone.forEach((z, i) => { if (z === silver) guards.add(skinIndex[4 * i] ?? -1); });
  expect([...guards].sort()).toEqual([PALM, FOREARM]);
  // Both gloves, plates and all, are still one mesh with one material.
  expect(scene.getObjectByName("Walk hands")?.children).toEqual([mesh]);
  expect(Array.isArray(mesh.material)).toBe(false);
});

test("the sleeve bends at the elbow and never wrings, whichever way the hand is turned", () => {
  const bones = new HandBones(1);
  const shoulder = new THREE.Vector3(0.21, -0.33, 0.08);
  const [fore, upper] = [new THREE.Matrix4(), new THREE.Matrix4()];
  const column = (m: THREE.Matrix4, i: number) => new THREE.Vector3().setFromMatrixColumn(m, i).normalize();
  for (const at of [new THREE.Vector3(0.1, -0.3, -0.6), new THREE.Vector3(-0.2, -0.9, -0.7), new THREE.Vector3(0, 0.1, -0.9)]) {
    for (let x = -3; x <= 3; x += 0.75) for (let y = -3; y <= 3; y += 0.75) {
      bones.pose(at, new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, 0.4)), REST_POSE, shoulder);
      fore.copy(bones.matrix(FOREARM));
      upper.copy(bones.matrix(UPPER_ARM));
      const bend = column(fore, 1).angleTo(column(upper, 1));
      expect(column(fore, 0).angleTo(column(upper, 0))).toBeLessThanOrEqual(bend + 1e-4);
    }
  }
});

test("a hand has the handle of what it carries wherever the walker looks", () => {
  const { hands, camera, bone, step } = rig();
  const bag = carriedBy("bar", v(0.27, 1.3, -0.5), { out: v(0, 1, 0), along: v(0, 0, 1), radius: 0.015, depth: 0.015 });
  const off = () => { const { centre } = graspFor("bar", 0.015, 0.015); return centre.clone().applyMatrix4(bone(1, PALM)).distanceTo(heldAt(bag)); };
  for (const down of [20, 75, 0, -70, 30]) {
    camera.rotation.x = THREE.MathUtils.degToRad(-down);
    camera.updateMatrixWorld();
    step(0.6, () => hands.keep([null, bag], camera));
    expect(off()).toBeLessThan(0.01);
  }
  // It comes along down a hall.
  camera.position.z -= 5;
  bag.frame.position.z -= 5;
  step(0.02, () => hands.keep([null, bag], camera));
  expect(off()).toBeLessThan(0.01);
});

test.each([["a box", 0.25, 1.2, 0.45, 0], ["a ladder on its side", 0.35, 1.05, 0.4, 0], ["a bag by its handle", 0.2, 0.95, 0.35, 0]])("arms that carry %s stay a believable size, however far down someone looks", (_, aside, height, ahead) => {
  const here = rig(false, 60);
  const { hands, camera, step } = here;
  const holds = ([-1, 1] as const).map((side) => carriedBy("carry", v(side * aside, height, -ahead), { out: v(side, 0, 0), along: v(0, 0, -1) }));
  const keep = () => hands.keep([holds[0] ?? null, holds[1] ?? null], camera);
  for (const down of [0, 20, 40, 60, 75]) {
    camera.rotation.x = THREE.MathUtils.degToRad(-down);
    camera.updateMatrixWorld();
    step(0.6, keep);
    // The shoulders stay on the body: they don't come down to the eyes with the head, which drew a sleeve as thick as a leg.
    for (const side of [-1, 1]) {
      const { near, share, elbowUp } = sleeve(here, side);
      expect(near).toBeGreaterThan(0.33);
      expect(share).toBeLessThan(0.15);
      expect(elbowUp).toBeLessThan(0.15);
    }
  }
});

test("a sleeve never comes so near the eye that the view cuts it open", () => {
  const camera = new THREE.PerspectiveCamera(45, 1.6, 0.15);
  camera.updateMatrixWorld();
  const seen = new THREE.Frustum().setFromProjectionMatrix(new THREE.PerspectiveCamera(45, 1.6, 0.01).projectionMatrix);
  for (const y of [-0.3, -0.1, 0, 0.1, 0.2, 0.3, 0.42]) for (const along of [v(0, 1, 0), v(1, 0, 0)]) {
    const scene = new THREE.Scene();
    const hands = new WalkHands(scene, undefined, () => false);
    // As near as a climber hangs.
    hands.take({ grip: { kind: "bar", at: v(along.x * 0.13, y, -0.37), out: v(0, 0, 1), along, radius: 0.022 }, frame: new THREE.Object3D(), seconds: 3 }, camera);
    for (let i = 0; i < 30; i++) hands.step(camera, 0.02, false);
    const mesh = scene.getObjectByProperty("type", "SkinnedMesh") as THREE.SkinnedMesh;
    mesh.skeleton.update();
    const point = v(0, 0, 0);
    let nearest = Infinity;
    for (let i = 0; i < mesh.geometry.getAttribute("position").count; i += 7) {
      mesh.getVertexPosition(i, point);
      if (seen.containsPoint(point)) nearest = Math.min(nearest, -point.z);
    }
    expect(nearest).toBeGreaterThan(0.15);
    hands.dispose();
  }
});

/** The arm of a hand, from the shoulder to the wrist (m), and where its elbow and its knuckles are in the view, 1 at the top of it. */
function limb(camera: THREE.PerspectiveCamera, bone: (side: number, index: number) => THREE.Matrix4, side: number) {
  const wrist = v(0, 0, 0).setFromMatrixPosition(bone(side, FOREARM));
  const upper = bone(side, UPPER_ARM);
  const seen = (at: THREE.Vector3) => { const p = at.clone().applyMatrix4(camera.matrixWorldInverse); return Math.hypot(p.x, p.y) / -p.z / Math.tan(Math.PI / 8); };
  return {
    length: v(0, -UPPER_ARM_M, 0).applyMatrix4(upper).distanceTo(wrist),
    elbow: seen(v(0, 0, 0).setFromMatrixPosition(upper)),
    hand: seen(v(0, 0.08, 0).applyMatrix4(bone(side, PALM))),
    /** How far a fingertip is bent round from the palm (degrees). */
    curl: THREE.MathUtils.radToDeg(v(0, 0, 0).setFromMatrixColumn(bone(side, fingerBone(1) + 2), 1).angleTo(v(0, 0, 0).setFromMatrixColumn(bone(side, PALM), 1))),
  };
}

test("a hand goes no further than an arm does, and stops in line with what is further off", () => {
  const reach = (z: number) => {
    const { hands, camera, bone } = rig();
    const far = hold("bar", v(0, 1.1, z), {}, 1);
    hands.take(far, camera);
    for (let i = 0; i < 20; i++) hands.step(camera, 0.02, false);
    const arm = limb(camera, bone, 1);
    const wrist = v(0, 0, 0).setFromMatrixPosition(bone(1, FOREARM));
    const elbow = v(0, 0, 0).setFromMatrixPosition(bone(1, UPPER_ARM));
    return { ...arm, off: wrist.clone().sub(elbow).angleTo(heldAt(far).sub(wrist)) };
  };
  expect(reach(-2.2).length).toBeCloseTo(ARM_REACH_M, 2);
  expect(reach(-2.2).off).toBeLessThan(0.15);
  expect(reach(-0.8).length).toBeLessThan(1.1);
});

test("a hand held out toward what no arm reaches stays open, and comes back", () => {
  const { hands, camera, step, bone } = rig();
  hands.take(hold("bar", v(0.1, 1.1, -2.2), {}, 5), camera);
  step(0.05);
  let furthest = 0;
  let curl = 0;
  step(0.4, () => {
    const arm = limb(camera, bone, 1);
    furthest = Math.max(furthest, arm.length);
    curl = Math.max(curl, arm.curl);
    expect(arm.elbow).toBeGreaterThan(arm.hand);
  });
  expect(furthest).toBeCloseTo(ARM_REACH_M, 2);
  expect(curl).toBeLessThan(60);
  // Nothing to wait for: it comes back long before the use is over.
  step(0.6);
  expect(step(0.02)).toBe(false);
});

test("a hand waits, held out, for what comes to it, and closes on it once an arm reaches it", () => {
  const { hands, camera, step, bone, palm } = rig();
  const pull = hold("bar", v(0.1, 1.1, -2), {}, 1.6);
  hands.take(pull, camera);
  hands.step(camera, 0.001, false);
  const curls: number[] = [];
  const last = { at: v(0, 0, 0), length: 0 };
  step(1.3, (t) => {
    pull.frame.position.z = Math.min(-0.8, -2 + t * 1.2);
    const at = v(0, 0, 0).setFromMatrixPosition(bone(1, PALM));
    // Nothing jumps as it closes.
    if (t > 0.25) expect(at.distanceTo(last.at)).toBeLessThan(0.04);
    last.at.copy(at);
    const arm = limb(camera, bone, 1);
    curls.push(arm.curl);
    expect(arm.length).toBeLessThan(ARM_REACH_M + 0.05);
    if (t > 0.05) expect(arm.elbow).toBeGreaterThan(arm.hand);
  });
  // A resting hand is half closed, and opens on its way out.
  expect(Math.max(...curls.slice(10, 40))).toBeLessThan(60);
  expect(curls.at(-1)).toBeGreaterThan(90);
  expect(palm(1, pull).distanceTo(heldAt(pull))).toBeLessThan(0.012);
});

test("a hand lets go at arm's length of what goes away from it, and doesn't go after it", () => {
  const { hands, camera, step, bone } = rig();
  const push = hold("bar", v(0.1, 1.1, -0.8), {}, 5);
  hands.take(push, camera);
  step(0.4);
  expect(limb(camera, bone, 1).curl).toBeGreaterThan(90);
  let open = 180;
  step(0.7, (t) => {
    push.frame.position.z = -0.8 - t * 2;
    const arm = limb(camera, bone, 1);
    expect(arm.length).toBeLessThan(ARM_REACH_M + 0.05);
    if (arm.length > 1.1) open = Math.min(open, arm.curl);
  });
  // It ends on a push of the open hand, before it comes back.
  expect(open).toBeLessThan(60);
  step(0.4);
  expect(step(0.02)).toBe(false);
});

test("a hand lets go of what goes up over the walker's head", () => {
  const { hands, camera, step, bone } = rig();
  const door = hold("bar", v(0.1, 1.1, -0.6), {}, 5);
  hands.take(door, camera);
  step(0.4);
  let highest = 0;
  step(1, (t) => {
    door.frame.position.y = 1.1 + t * 2;
    highest = Math.max(highest, v(0, 0, 0).setFromMatrixPosition(bone(1, FOREARM)).y);
  });
  expect(highest).toBeGreaterThan(EYE + 0.3);
  expect(highest).toBeLessThan(EYE + 0.65);
  step(0.3);
  expect(step(0.02)).toBe(false);
});

test("a hand doesn't go after what it has let go of", () => {
  const { hands, camera, step, bone } = rig();
  const cart = hold("bar", v(0.1, 1.1, -0.6), {}, 0.5);
  hands.take(cart, camera);
  step(0.5);
  let left = Infinity;
  step(0.4, (t) => {
    cart.frame.position.x = 0.1 - t * 4;
    left = Math.min(left, v(0, 0, 0).setFromMatrixPosition(bone(1, FOREARM)).x);
  });
  expect(left).toBeGreaterThan(0.05);
});

test("the elbow stays out of the view while a hand sends something up past the face", () => {
  const { hands, camera, step, bone } = rig();
  camera.rotation.x = -0.56;
  camera.updateMatrixWorld();
  const door = hold("bar", v(0, 1, -0.8), {}, 5);
  hands.take(door, camera);
  step(0.1);
  let seen = 0;
  step(0.9, (t) => {
    door.frame.position.y = 1 + THREE.MathUtils.smoothstep(t, 0.1, 0.8) * 1.3;
    const arm = limb(camera, bone, 1);
    if (arm.hand > 1.2) return;
    seen++;
    expect(arm.elbow).toBeGreaterThan(1.2);
  });
  expect(seen).toBeGreaterThan(20);
});

test("what someone keeps hold of is held however high it is, and a single use is not", () => {
  const { hands, camera, step, bone } = rig();
  // Higher than a hand goes for a single use.
  const rung = hold("bar", v(0.1, EYE + 0.62, -0.4), {}, Infinity);
  step(0.4, () => hands.keep([null, rung], camera));
  expect(limb(camera, bone, 1).curl).toBeGreaterThan(90);
  step(1, () => hands.keep([null, rung], camera));
  expect(limb(camera, bone, 1).curl).toBeGreaterThan(90);

  const once = rig();
  once.hands.take(hold("bar", v(0.1, EYE + 0.62, -0.4), {}, 5), once.camera);
  once.step(0.4);
  expect(limb(once.camera, once.bone, 1).curl).toBeLessThan(60);
});

test.each([-1, 1])("closing a wide-open door keeps the elbow out of the view and the arm its own length, hinged on side %i", (hinge) => {
  const { hands, camera, step, bone, palm } = rig();
  camera.rotation.x = -0.56;
  camera.updateMatrixWorld();
  const leaf = new THREE.Object3D();
  leaf.position.set(hinge * 0.45, 0, -0.8);
  leaf.rotation.y = (-hinge * Math.PI) / 2;
  const lever: HandHold = { grip: { kind: "lever", at: v(-hinge * 0.8, 1.01, 0.065), out: v(0, 0, 1), along: v(1, 0, 0), free: v(-hinge, 0, 0), radius: 0.011 }, frame: leaf, seconds: 1.2 };
  hands.take(lever, camera);
  let held = 0;
  step(1.2, (t) => {
    // The door doesn't wait for the hand.
    leaf.rotation.y = (-hinge * Math.PI) / 2 * (1 - THREE.MathUtils.smoothstep(t, 0, 1));
    const side = Math.abs(palm(1, lever).distanceTo(heldAt(lever))) < Math.abs(palm(-1, lever).distanceTo(heldAt(lever))) ? 1 : -1;
    const arm = limb(camera, bone, side);
    expect(arm.length).toBeLessThan(ARM_REACH_M + 0.05);
    // Out of the view, below it and to the side.
    if (t > 0.05) expect(arm.elbow).toBeGreaterThan(Math.max(arm.hand, 1.15));
    if (palm(side, lever).distanceTo(heldAt(lever)) < 0.02) held++;
  });
  // It is out of reach to begin with, and in hand by the end.
  expect(held).toBeGreaterThan(8);
  expect(held).toBeLessThan(90);
});

test.each([["y", 1], ["y", -1], ["z", 1], ["z", -1]] as const)("a hand goes round what turns in it and never flips over (%s %i)", (axis, way) => {
  const { hands, camera, step, bone } = rig();
  const lever = hold("lever", v(0.1, 1.2, -0.7), {}, 5);
  hands.take(lever, camera);
  step(0.3);
  // A hand on its way to rest is drawn smaller, which is no turn.
  const facing = () => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(bone(1, PALM)));
  const last = facing();
  step(1, (t) => {
    lever.frame.rotation[axis] = way * t * 3;
    const turned = facing();
    expect(THREE.MathUtils.radToDeg(last.angleTo(turned))).toBeLessThan(8);
    last.copy(turned);
  });
});

test("hiding hands hides only the hand mesh and stays hidden across shader warm-up until re-enabled", async () => {
  const { camera, hands, mesh } = rig();
  expect(hands.isShown()).toBe(true);
  expect(mesh.visible).toBe(true);
  hands.setShown(false);
  expect(hands.isShown()).toBe(false);
  expect(mesh.visible).toBe(false);

  let finish = () => {};
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    compileAsync: () => new Promise<void>((resolve) => { finish = resolve; }),
  } as unknown as THREE.WebGLRenderer;
  const done = jest.fn();
  hands.warm(renderer, camera, false, done);
  expect(mesh.visible).toBe(false);
  finish();
  await Promise.resolve();
  expect(done).toHaveBeenCalledTimes(1);
  // Warm-up completion must not override the user's hidden preference.
  expect(mesh.visible).toBe(false);

  hands.setShown(true);
  expect(hands.isShown()).toBe(true);
  expect(mesh.visible).toBe(true);
});
