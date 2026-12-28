/** @jest-environment node */
import * as THREE from "three";
import { exampleFoldingLeaves } from "@permitzip/bim-kernel";
import { presenceSchema, type WalkClimb } from "@permitzip/bim-sync";
import { GameWalkController } from "../src/game-walk";
import { Wardrobe } from "../src/walk-avatars";
import { FootShadows } from "../src/walk-foot-shadows";
import type { Figure, FigureStep } from "../src/walk-figure";
import type { HandHold, Held } from "../src/walk-grip";
import { WalkTogether, type SharedDriving, type WalkPose } from "../src/walk-together";

/** Someone else holding on, to a ladder or to a wheel: what they send, and where their hands and feet are drawn. */

const camera = new THREE.PerspectiveCamera();
const still = new GameWalkController();
const RUNG_M = 0.3;
const AHEAD_M = 0.42;
const spot = (x: number, y: number) => ({ x, y, z: -AHEAD_M });
const base: WalkPose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: 1.65 };
const person = (pose: Partial<WalkPose>) => ({ id: "avery", name: "Avery", pose: { ...base, ...pose } });
const middle = (body: THREE.Object3D, name: string) => new THREE.Box3().setFromObject(body.getObjectByName(name)!).getCenter(new THREE.Vector3());

function watcher(driving?: SharedDriving) {
  const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, undefined, undefined, undefined, undefined, driving);
  let now = 0;
  const run = (seconds: number, each?: () => void) => {
    for (let t = 0; t < seconds - 1e-6; t += 1 / 60) {
      now += 1000 / 60;
      share.step(still, camera, 1 / 60, now);
      share.group.updateMatrixWorld(true);
      each?.();
    }
  };
  const say = (pose: Partial<WalkPose>) => share.receive("peer", person(pose), now);
  say({});
  const [body] = share.group.children;
  if (!body) throw new Error("Nobody is drawn");
  return { say, run, body };
}

it("puts both hands of someone climbing on what they hold, and leaves them there as the body goes up", () => {
  const { say, run, body } = watcher();
  const left = spot(-0.13, 1.8), right = spot(0.13, 1.5);
  say({ climb: { hands: [left, right] } });
  run(0.5);
  for (const [name, at] of [["Left glove", left], ["Right glove", right]] as const) expect(middle(body, name).distanceTo(new THREE.Vector3(at.x, at.y, at.z))).toBeLessThan(0.05);
  for (let y = 0.02; y <= 0.2; y += 0.02) {
    say({ y });
    run(1 / 12, () => {
      expect(middle(body, "Left glove").distanceTo(new THREE.Vector3(left.x, left.y, left.z))).toBeLessThan(0.05);
      expect(middle(body, "Right glove").distanceTo(new THREE.Vector3(right.x, right.y, right.z))).toBeLessThan(0.05);
    });
  }
});

it("goes hand over hand up a ladder with the feet on its rungs, and no limb comes off its joint", () => {
  const { say, run, body } = watcher();
  let hands: WalkClimb["hands"] = [spot(-0.13, 1.8), spot(0.13, 1.5)];
  say({ climb: { hands } });
  run(0.4);
  let holding = 0;
  const heights = new Set<string>();
  for (let n = 1; n <= 24; n++) {
    const y = n * 0.075;
    if (n % 4 === 0) {
      hands = n % 8 ? [hands[0], spot(0.13, (hands[0]?.y ?? 0) + RUNG_M)] : [spot(-0.13, (hands[1]?.y ?? 0) + RUNG_M), hands[1]];
      say({ y, climb: { hands } });
    } else say({ y });
    run(1 / 8);
    for (const [i, name] of ["Left glove", "Right glove"].entries()) {
      const hold = hands[i]!;
      const off = middle(body, name).distanceTo(new THREE.Vector3(hold.x, hold.y, hold.z));
      if (off < 0.05) holding++;
      expect(off).toBeLessThan(0.25);
    }
    for (const name of ["Left boot", "Right boot"]) {
      const box = new THREE.Box3().setFromObject(body.getObjectByName(name)!);
      expect(box.min.y - body.position.y).toBeGreaterThan(-0.12);
      heights.add(((((box.min.y % RUNG_M) + RUNG_M) % RUNG_M) / RUNG_M).toFixed(1));
    }
  }
  // Most of the time each hand is on its rung: the rest it is on its way.
  expect(holding).toBeGreaterThan(36);
});

it("stands with free arms again once they are off, or after going quiet about it", () => {
  const free = watcher();
  free.run(1);
  const at = middle(free.body, "Left glove");
  for (const end of [(w: ReturnType<typeof watcher>) => { w.say({ climb: null }); w.run(1); }, (w: ReturnType<typeof watcher>) => { w.run(1.5); w.say({}); w.run(2); w.say({}); w.run(1); }]) {
    const w = watcher();
    w.say({ climb: { hands: [spot(-0.13, 1.8), null] } });
    w.run(0.5);
    expect(middle(w.body, "Left glove").distanceTo(at)).toBeGreaterThan(0.5);
    end(w);
    expect(middle(w.body, "Left glove").distanceTo(at)).toBeLessThan(0.03);
  }
});

it("keeps a driver's hands on the wheel as it turns and rolls on, and gives them back when they get off", () => {
  const wheel = new THREE.Object3D();
  const grip = (x: number): HandHold => ({ grip: { kind: "bar", at: new THREE.Vector3(x, 0, 0), out: new THREE.Vector3(0, 0, 1), along: new THREE.Vector3(0, 1, 0), radius: 0.015 }, frame: wheel, seconds: Infinity });
  const hands: Held = [grip(-0.17), grip(0.17)];
  const eyes = new THREE.Vector3(0, 1.75, 0);
  let aboard = false;
  const { say, run, body } = watcher({ said: () => undefined, left: () => {}, seatOf: () => (aboard ? { eyes, topM: 2.1, standing: false, hands } : null) });
  run(1);
  const at = middle(body, "Left glove");
  aboard = true;
  const place = (z: number, turned: number) => {
    eyes.z = z;
    wheel.position.set(0, 1.2, z - 0.42);
    wheel.rotation.set(-0.5, 0, turned, "XYZ");
  };
  place(0, 0);
  run(1);
  // As they drive off at 5 m/s, to one lock and then the other.
  let z = 0, seconds = 0;
  run(2, () => {
    for (const [name, x] of [["Left glove", -0.17], ["Right glove", 0.17]] as const) expect(middle(body, name).distanceTo(wheel.localToWorld(new THREE.Vector3(x, 0, 0)))).toBeLessThan(0.05);
    seconds += 1 / 60;
    place(z -= 5 / 60, 1.2 * Math.sin(seconds * Math.PI));
  });
  aboard = false;
  say({});
  run(2);
  expect(middle(body, "Left glove").distanceTo(at)).toBeLessThan(0.03);
});

it.each([["sitting", false, 1.71, 1.18, 0.677], ["standing", true, 1.65, 1.05, 0.62]] as const)("leans over to a wheel or a rail further off than an arm is long, %s, and sits up again", (_, standing, eyes, high, ahead) => {
  const frame = new THREE.Object3D();
  const grip = (x: number): HandHold => ({ grip: { kind: "bar", at: new THREE.Vector3(x, high, -ahead), out: new THREE.Vector3(0, 1, 0), along: new THREE.Vector3(1, 0, 0), radius: 0.014 }, frame, seconds: Infinity });
  const hands: Held = [grip(-0.12), grip(0.12)];
  let aboard = false;
  const { say, run, body } = watcher({ said: () => undefined, left: () => {}, seatOf: () => (aboard ? { eyes: new THREE.Vector3(0, eyes, 0), topM: 2.1, standing, hands } : null) });
  run(1);
  const head = () => middle(body, "Vest").z;
  const upright = head();
  aboard = true;
  run(1.5);
  for (const [name, x] of [["Left glove", -0.12], ["Right glove", 0.12]] as const) expect(middle(body, name).distanceTo(new THREE.Vector3(x, high, -ahead))).toBeLessThan(0.05);
  expect(head()).toBeLessThan(upright - 0.02);
  aboard = false;
  say({});
  run(2);
  expect(head()).toBeCloseTo(upright, 2);
});

it("leans out after a rail that swings away and back, once and evenly, without bowing on the way", () => {
  const frame = new THREE.Object3D();
  const grip = (x: number): HandHold => ({ grip: { kind: "bar", at: new THREE.Vector3(x, 1.05, 0), out: new THREE.Vector3(0, 1, 0), along: new THREE.Vector3(1, 0, 0), radius: 0.014 }, frame, seconds: Infinity });
  const hands: Held = [grip(-0.12), grip(0.12)];
  const { say, run, body } = watcher({ said: () => undefined, left: () => {}, seatOf: () => ({ eyes: new THREE.Vector3(0, 1.65, 0), topM: 2.1, standing: true, hands }) });
  const over = () => -(body.getObjectByName("Vest")?.parent?.rotation.x ?? NaN);
  frame.position.z = -0.4;
  run(1);
  expect(over()).toBe(0);
  // Three times over the edge of their reach, and far past what a lean makes up for.
  let seconds = 0, turns = 0, way = 0, most = 0;
  let last = over();
  const watch = () => {
    seconds += 1 / 60;
    frame.position.z = -0.4 - 0.4 * Math.sin((seconds * Math.PI) / 2) ** 2;
    const by = over() - last;
    last += by;
    most = Math.max(most, last);
    expect(Math.abs(by)).toBeLessThan(0.03);
    if (Math.abs(by) > 1e-4 && Math.sign(by) !== way) {
      way = Math.sign(by);
      turns++;
    }
  };
  for (let n = 0; n < 6; n++) {
    say({});
    run(1, watch);
  }
  expect(most).toBeGreaterThan(0.3);
  expect(most).toBeLessThanOrEqual(0.6);
  expect(turns).toBeLessThanOrEqual(6);
});

it("tells whatever they wear what they hold, which way it faces and how far they came up, seen or not", () => {
  const steps: FigureStep[] = [];
  const worn: Figure = { root: new THREE.Group(), topM: 1.8, spread: { across: 0.3, along: 0.2, ahead: 0 }, touches: [], step: (step) => void steps.push(step), dispose: () => {} };
  const wardrobe = Object.assign(Object.create(Wardrobe.prototype) as Wardrobe, { wearable: () => exampleFoldingLeaves(), shadows: new FootShadows(), floorUnder: () => null, claim: () => () => {}, figure: () => worn });
  const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, wardrobe);
  const eyes = new THREE.PerspectiveCamera();
  eyes.position.set(0, 1.6, 4);
  let now = 0;
  const run = (seconds: number) => { for (let t = 0; t < seconds; t += 1 / 60) share.step(still, eyes, 1 / 60, (now += 1000 / 60)); };
  const say = (pose: Partial<WalkPose>) => share.receive("peer", person(pose), now);
  say({});
  say({ climb: { hands: [spot(0, 1.8), null] } });
  run(0.2);
  expect(steps.at(-1)).toMatchObject({ climb: { risenM: 0 } });
  const hold = steps.at(-1)?.holds?.[0];
  expect(hold?.at.toArray()).toEqual([0, 1.8, -AHEAD_M]);
  expect(hold?.out.toArray()).toEqual([0, 0, 1]);
  steps.length = 0;
  // Behind whoever watches they go up unseen, and come back as high as they are.
  eyes.rotation.y = Math.PI;
  say({ y: 0.5 });
  run(1);
  expect(steps).toHaveLength(0);
  eyes.rotation.y = 0;
  run(0.2);
  expect(steps.reduce((sum, { climb }) => sum + (climb?.risenM ?? NaN), 0)).toBeCloseTo(0.5, 3);
  say({ y: 0.5, climb: null });
  run(0.1);
  expect(steps.at(-1)).toMatchObject({ climb: undefined, holds: undefined });
});

it("sends a climber's holds as a hand moves on and once a second, never with every pose", () => {
  const walk = new GameWalkController();
  const eyes = new THREE.PerspectiveCamera();
  eyes.position.set(0, 1.65, 0);
  walk.start(eyes, null, () => []);
  const hold = (x: number, y: number): HandHold => {
    const frame = new THREE.Object3D();
    frame.position.set(x, y, -AHEAD_M);
    return { grip: { kind: "bar", at: new THREE.Vector3(), out: new THREE.Vector3(0, 0, 1), along: new THREE.Vector3(1, 0, 0), radius: 0.012 }, frame, seconds: Infinity };
  };
  let held: Held | null = null;
  const sent: WalkPose[] = [];
  const share = new WalkTogether(new THREE.Scene(), (p) => { if (p) sent.push(p); }, jest.fn(), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => held);
  let now = 0;
  const run = (ms: number) => { for (const end = now + ms; now < end; now += 16) { eyes.position.x += 0.004; share.step(walk, camera, 0.016, now); } };
  run(500);
  expect(sent.some((p) => p.climb !== undefined)).toBe(false);
  held = [hold(-0.13, 1.8), null];
  run(900);
  expect(sent.filter((p) => p.climb !== undefined).map((p) => p.climb)).toEqual([{ hands: [spot(-0.13, 1.8), null] }]);
  held = [held[0], hold(0.13, 2.1)];
  run(400);
  expect(sent.at(-1)?.climb).toBeUndefined();
  expect(sent.filter((p) => p.climb)).toHaveLength(2);
  run(2000);
  expect(sent.filter((p) => p.climb).length).toBeLessThanOrEqual(4);
  expect(sent.length).toBeGreaterThan(30);
  held = null;
  run(1500);
  expect(sent.filter((p) => p.climb === null)).toHaveLength(1);
  walk.stop();
});

it("shows a peer the same hands riding a moving deck at the pose rate, then goes quiet", () => {
  const walk = new GameWalkController();
  const eyes = new THREE.PerspectiveCamera();
  eyes.position.set(0, 1.65, 0);
  walk.start(eyes, null, () => []);
  const peer = watcher();
  const frame = new THREE.Object3D();
  frame.position.set(0, 1.5, -AHEAD_M);
  const hand = (x: number): HandHold => ({ grip: { kind: "push", at: new THREE.Vector3(x, 0, 0), out: new THREE.Vector3(0, 1, 0), along: new THREE.Vector3(1, 0, 0), radius: 0 }, frame, seconds: Infinity });
  const held: Held = [hand(-0.13), hand(0.13)];
  let now = 0;
  const sent: number[] = [];
  const share = new WalkTogether(new THREE.Scene(), (p) => {
    if (!p) return;
    peer.say(p);
    if (p.climb) sent.push(now);
  }, jest.fn(), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => held);
  try {
    // Keep the same pair of holds throughout. Only their shared frame rises.
    for (let i = 0; i < 60; i++) {
      now = i * 1000 / 60;
      frame.position.y = 1.5 + Math.min(now, 400) * 0.0005;
      share.step(walk, camera, 1 / 60, now);
      peer.run(1 / 60);
    }
    for (const [name, x] of [["Left glove", -0.13], ["Right glove", 0.13]] as const) {
      expect(middle(peer.body, name).distanceTo(new THREE.Vector3(x, 1.7, -AHEAD_M))).toBeLessThan(0.05);
    }
    expect(sent.length).toBeGreaterThan(2);
    for (let i = 1; i < sent.length; i++) expect(sent[i]! - sent[i - 1]!).toBeGreaterThanOrEqual(1000 / 12);
    expect(sent.at(-1)).toBeLessThan(500);
  } finally {
    share.dispose();
    walk.stop();
  }
});

it("reads holds from the wire, and drops ones it can't read without losing the pose", () => {
  const read = (climb: unknown) => presenceSchema.parse({ actor: { id: "a", kind: "human", name: "Avery" }, activity: { kind: "idle", walk: { ...base, climb } } }).activity;
  const hands = [spot(0, 1), null];
  expect(read({ hands })).toMatchObject({ walk: { climb: { hands } } });
  expect(read(null)).toMatchObject({ walk: { climb: null } });
  expect(read({ hands: [{ x: "far" }, null] })).toMatchObject({ walk: { x: 0, climb: undefined } });
});
