/** @mutinybim-bare-kernel Local first-person overlay geometry. */
import * as THREE from "three";
import { fingerFrames, graspFor, REST_POSE, thumbFrames, type GripKind, type HandGrip, type HandHold, type HandPose } from "../src/walk-grip";
import { BONES, fingerBone, FINGERS, FOREARM, HAND_ZONES, handShape, PALM, THUMB, UPPER_ARM, type HandZone } from "../src/walk-hand-shape";
import { HandBones } from "../src/walk-hand-rig";
import { CONTACT_SECONDS, WalkHands } from "../src/walk-hands";

const EYE = 1.65;
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function rig(reduced = false, fov = 45) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fov, 1.6, 0.15, 100);
  camera.position.set(0, EYE, 0);
  camera.updateMatrixWorld();
  const hands = new WalkHands(scene, undefined, () => reduced);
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

test("two hands keep hold of one thing until there is nothing to hold", () => {
  const { hands, camera, palm, step } = rig();
  const left = hold("carry", v(-0.18, 1.3, -0.5), { out: v(-1, 0, 0), along: v(0, 0, 1) }, Infinity);
  const right = hold("carry", v(0.18, 1.3, -0.5), { out: v(1, 0, 0), along: v(0, 0, 1) }, Infinity);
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

test("hands take no picks, wear a walker's colours, and leave nothing behind", () => {
  const { scene, hands, mesh, step } = rig();
  step(0.02);
  const ray = new THREE.Raycaster(v(0, EYE, 0), v(0.3, -0.35, -0.7).normalize());
  expect(ray.intersectObjects(scene.children)).toHaveLength(0);
  const color = mesh.geometry.getAttribute("color");
  hands.wear({ hand: new THREE.Color(0, 0, 1), sleeve: new THREE.Color(0, 1, 0) });
  for (let i = 0; i < color.count; i += 97) expect(color.getX(i)).toBe(0);
  hands.wear(null);
  expect(color.getX(handShape().zone.indexOf(HAND_ZONES.panel))).toBeGreaterThan(0);
  const release = jest.spyOn(mesh.geometry, "dispose");
  hands.dispose();
  expect(scene.children).toHaveLength(0);
  expect(release).toHaveBeenCalled();
});

test("the glove keeps its plates, cuff and neon trim in any colours, and each plate rides on one bone", () => {
  const { scene, hands, mesh } = rig();
  const { zone, skinWeight, skinIndex } = handShape();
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

test("a hand goes no further than an arm does, and stops in line with what is further off", () => {
  const bones = (z: number) => {
    const { hands, camera, bone } = rig();
    const frame = new THREE.Object3D();
    frame.position.set(0, 1.1, z);
    hands.take({ grip: { kind: "bar", at: v(0, 0, 0), out: v(0, 0, 1), along: v(1, 0, 0), radius: 0.011 }, frame, seconds: 1 }, camera);
    for (let i = 0; i < 20; i++) hands.step(camera, 0.02, false);
    return v(0, 0, 0).setFromMatrixPosition(bone(1, PALM)).sub(v(0, EYE, 0));
  };
  expect(bones(-2.2).length()).toBeCloseTo(1.45, 2);
  expect(bones(-2.2).angleTo(v(0, 1.1 - EYE, -2.2))).toBeLessThan(0.09);
  expect(bones(-0.8).length()).toBeLessThan(1.1);
});
