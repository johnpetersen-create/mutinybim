/**
 * Someone who joins a walk late is told once where everything stands.
 */
import * as THREE from "three";
import { PartPlay, type Usable } from "@permitzip/bim-kernel";
import { MAX_WALK_STATES, presenceSchema, walkUseMessage, type WalkState } from "@permitzip/bim-sync";
import { GameWalkController } from "../src/game-walk";
import { avatar, WalkTogether, type SharedDriving, type WalkPose } from "../src/walk-together";
import { WalkUse } from "../src/walk-use";

const camera = new THREE.PerspectiveCamera();
camera.position.set(0, 1.65, 0);
const actor = { id: "avery", name: "Avery", kind: "human" as const };

function share(states: () => readonly WalkState[], told = jest.fn()) {
  const controller = new GameWalkController();
  controller.start(camera, null, () => []);
  const sent: (WalkPose | null)[] = [];
  const together = new WalkTogether(new THREE.Scene(), (pose) => sent.push(pose), jest.fn(), undefined, undefined, undefined, undefined, states, told);
  return { together, sent, told, step: (at: number) => together.step(controller, camera, 0.01, at), done: () => { together.dispose(); controller.stop(); } };
}

it("sends them with the next pose when someone appears, once, and never on a heartbeat", () => {
  const open = [{ id: "door-1", use: "door", value: 1 }];
  const here = share(() => open);
  const joiner = share(() => []);
  here.step(0);
  expect(here.sent[0]).not.toHaveProperty("states");
  const pose = here.sent[0];
  if (!pose) throw new Error("no pose");
  here.together.receive("joiner", { id: "jordan", name: "Jordan", pose }, 10);
  here.step(100);
  const message = here.sent[1];
  expect(message?.states).toEqual(open);
  // As it arrives over the wire.
  const read = presenceSchema.parse(JSON.parse(JSON.stringify({ actor, activity: { kind: "idle", walk: message } }))).activity;
  if (read.kind !== "idle" || !read.walk) throw new Error("no walk");
  joiner.together.receive("avery", { id: "avery", name: "Avery", pose: read.walk }, 110);
  expect(joiner.told).toHaveBeenCalledWith(open, { connection: "avery", name: "Avery" });
  // Having used nothing, the joiner has nothing to say back.
  joiner.step(120);
  expect(joiner.sent.every((p) => p?.states === undefined)).toBe(true);
  here.together.receive("joiner", { id: "jordan", name: "Jordan", pose }, 1100);
  here.step(1200);
  expect(here.sent).toHaveLength(3);
  expect(here.sent[2]).not.toHaveProperty("states");
  here.done();
  joiner.done();
});

it("sends no more than one message holds", () => {
  const here = share(() => Array.from({ length: MAX_WALK_STATES + 50 }, (_, i) => ({ id: `door-${i}`, use: "door", value: 1 })));
  here.step(0);
  const pose = here.sent[0];
  if (!pose) throw new Error("no pose");
  here.together.receive("joiner", { id: "jordan", name: "Jordan", pose }, 10);
  here.step(100);
  expect(here.sent[1]?.states).toHaveLength(MAX_WALK_STATES);
  here.done();
});

describe("someone at the wheel", () => {
  const at = (value: 0 | 1, xMm: number): WalkState => ({ id: "truck", use: "drive", value, drive: { pose: { xMm, yMm: 0, headingDeg: 0 }, floor: { backMm: 0, frontMm: 0 } } });

  function cab(standing = false, onFoot = false) {
    let said: WalkState | undefined;
    let eyes: THREE.Vector3 | null = null;
    const left = jest.fn();
    const driving: SharedDriving = { said: () => said, left, seatOf: () => eyes && { eyes, topM: 2.1, standing, onFoot, hands: [null, null] } };
    const controller = new GameWalkController();
    controller.start(camera, null, () => []);
    const sent: (WalkPose | null)[] = [];
    const scene = new THREE.Scene();
    const together = new WalkTogether(scene, (pose) => sent.push(pose), jest.fn(), undefined, undefined, undefined, undefined, () => [at(1, 5), { id: "door-1", use: "door", value: 1 }], undefined, driving);
    return {
      together, sent, left, scene, say: (state: WalkState | undefined) => { said = state; }, sit: (where: THREE.Vector3 | null) => { eyes = where; },
      step: (now: number, dt = 0.01) => together.step(controller, camera, dt, now), done: () => { together.dispose(); controller.stop(); },
    };
  }

  it("says where it is with each pose, no more often, and that they got off once", () => {
    const { sent, say, step, done, together } = cab();
    step(0);
    expect(sent[0]).not.toHaveProperty("states");
    say(at(1, 0));
    step(100);
    // The truck moves on every frame; twelve a second go out, as for anyone walking.
    for (let ms = 110; ms <= 1100; ms += 10) { say(at(1, ms)); step(ms); }
    expect(sent.length).toBeLessThanOrEqual(2 + 12);
    expect(sent.at(-1)?.states?.[0]?.drive?.pose.xMm).toBeGreaterThan(1000);
    // Standing still, the heartbeat keeps the seat theirs.
    const moving = sent.length;
    for (let ms = 1200; ms <= 3300; ms += 100) step(ms);
    expect(sent.length - moving).toBeLessThanOrEqual(3);
    expect(sent.slice(moving).every((p) => p?.states?.[0]?.value === 1)).toBe(true);
    say(at(0, 1100));
    step(3400);
    expect(sent.at(-1)?.states).toEqual([at(0, 1100)]);
    step(4500);
    expect(sent.at(-1)).not.toHaveProperty("states");
    // A newcomer is told once of the truck and once of the door.
    say(at(1, 7));
    const pose = sent[0];
    if (!pose) throw new Error("no pose");
    together.receive("joiner", { id: "jordan", name: "Jordan", pose }, 4510);
    step(4600);
    expect(sent.at(-1)?.states).toEqual([at(1, 7), { id: "door-1", use: "door", value: 1 }]);
    done();
  });

  it("is drawn in the seat, sitting, and steps down when they get off", () => {
    const { together, sent, sit, step, scene, done, left } = cab();
    step(0);
    const pose = sent[0];
    if (!pose) throw new Error("no pose");
    together.receive("ben", { id: "ben", name: "Ben", pose: { ...pose, x: 3, z: 0 } }, 0);
    step(10);
    const root = scene.getObjectByName("Walk together");
    if (!root) throw new Error("nobody is drawn");
    const seat = new THREE.Vector3(4, 1.58, 0);
    sit(seat);
    for (let i = 0; i < 120; i++) { seat.z -= 0.05; step(20 + i, 1 / 60); }
    // They keep up with it exactly, however fast it goes.
    expect(root.position.distanceTo(new THREE.Vector3(4, 1.58 - 1.65, seat.z))).toBeLessThan(1e-3);
    const vest = scene.getObjectByName("Vest");
    const glove = scene.getObjectByName("Right glove");
    if (!vest || !glove) throw new Error("no figure");
    scene.updateMatrixWorld(true);
    // Hands out in front of them, the way they face.
    expect(glove.getWorldPosition(new THREE.Vector3()).z).toBeLessThan(vest.getWorldPosition(new THREE.Vector3()).z - 0.25);
    sit(null);
    for (let i = 0; i < 120; i++) step(200 + i, 1 / 60);
    expect(root.position.y).toBeCloseTo(0, 2);
    step(10_000);
    expect(left).toHaveBeenCalledWith("ben");
    done();
  });

  it("is drawn on their feet at the controls of something driven standing", () => {
    const glove = (standing: boolean) => {
      const { together, sent, sit, step, scene, done } = cab(standing);
      step(0);
      const pose = sent[0];
      if (!pose) throw new Error("no pose");
      together.receive("ben", { id: "ben", name: "Ben", pose: { ...pose, x: 3, z: 0 } }, 0);
      // In front of the camera: nobody poses a figure it can't see.
      sit(new THREE.Vector3(4, 4, -6));
      for (let i = 0; i < 120; i++) step(20 + i, 1 / 60);
      const root = scene.getObjectByName("Walk together");
      const hand = scene.getObjectByName("Right glove");
      if (!root || !hand) throw new Error("no figure");
      scene.updateMatrixWorld(true);
      expect(root.position.y).toBeCloseTo(4 - pose.eyeHeight);
      const ahead = root.position.z - hand.getWorldPosition(new THREE.Vector3()).z;
      done();
      return ahead;
    };
    expect(glove(true)).toBeLessThan(glove(false) - 0.2);
  });

  it("strides along with something they walk with, on the floor they say they are on", () => {
    const { together, sent, sit, step, scene, done } = cab(true, true);
    step(0);
    const pose = sent[0];
    if (!pose) throw new Error("no pose");
    together.receive("ben", { id: "ben", name: "Ben", pose: { ...pose, x: 4, y: 0.3, z: 0 } }, 0);
    const eyes = new THREE.Vector3(4, 1.65, 0);
    sit(eyes);
    const root = scene.getObjectByName("Walk together");
    const boot = scene.getObjectByName("Right boot");
    if (!root || !boot) throw new Error("no figure");
    /** How far one foot swings fore and aft of them, over a second. */
    const swing = (mPerSecond: number, from: number) => {
      const at: number[] = [];
      for (let i = 0; i < 90; i++) {
        eyes.z -= mPerSecond / 60;
        step(from + i, 1 / 60);
        scene.updateMatrixWorld(true);
        if (i >= 30) at.push(boot.getWorldPosition(new THREE.Vector3()).z - root.position.z);
      }
      return Math.max(...at) - Math.min(...at);
    };
    expect(swing(0, 10)).toBeLessThan(0.02);
    expect(swing(1.4, 200)).toBeGreaterThan(0.2);
    expect(root.position.y).toBeCloseTo(0.3, 2);
    expect(root.position.z).toBeCloseTo(eyes.z, 3);
    done();
  });
});

it.each([
  ["stopped after a walk", (s: number) => Math.min(s, 2) * 1.4, false],
  ["set off after standing", (s: number) => Math.max(0, s - 2) * 1.4, false],
  ["crouched", () => 0, true],
] as const)("someone who %s out of sight is posed so in the first frame that shows them", (_, walked, crouches) => {
  const drawn = (watched: boolean) => {
    const eye = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
    const pose: WalkPose = { x: 0, y: 0, z: 6, yaw: Math.PI / 2, pitch: 0, eyeHeight: 1.65 };
    const them = avatar({ id: "ben", name: "Ben", pose }, 0);
    // Until its last frame the camera faces them, or the other way.
    if (watched) eye.rotation.y = Math.PI;
    eye.updateMatrixWorld();
    for (let i = 1; i <= 240; i++) {
      // The viewer turns the camera and steps the others before it draws, so nothing has read where it points.
      if (i === 240) eye.rotation.y = Math.PI;
      them.target = { ...pose, x: -walked(i / 60), ...(crouches && i > 120 ? { stance: "crouch" as const, eyeHeight: 1.15 } : {}) };
      them.step(1 / 60, eye);
    }
    them.root.updateMatrixWorld(true);
    const at: THREE.Vector3[] = [];
    them.root.traverse((part) => { if (part instanceof THREE.Mesh) at.push(part.getWorldPosition(new THREE.Vector3())); });
    them.dispose();
    return at;
  };
  const [seen, watched] = [drawn(false), drawn(true)];
  expect(seen.length).toBeGreaterThan(10);
  expect(Math.max(...seen.map((at, i) => at.distanceTo(watched[i] ?? new THREE.Vector3(Infinity))))).toBeLessThan(0.01);
});

/** One walker with real play state: a button that springs back, the gate its signal works, and a panel with two switches. */
function walker() {
  const two = (id: string, param: string, more: Partial<Usable> = {}): Usable =>
    ({ id, name: id, trigger: "use", seconds: 0, states: [{ name: "Off", values: { [param]: 0 } }, { name: "On", values: { [param]: 1 } }], ...more });
  const things: Record<string, readonly Usable[]> = {
    button: [two("press", "q", { link: "yard", returnAfterSeconds: 0 })],
    gate: [two("gate", "q", { trigger: "signal", hears: "yard" })],
    panel: [two("left", "l"), two("right", "r")],
  };
  const play = new PartPlay((id) => (things[id] ? { uses: things[id], values: {} } : null), () => Object.keys(things));
  const scene = new THREE.Scene();
  const use = new WalkUse(scene, camera, document.createElement("canvas"), () => true, jest.fn(), {
    play, facing: () => null, use: () => null,
    receive: (id, interaction, state, _eye, reached) => play.use(id, interaction, state, "peer", reached),
  });
  const controller = new GameWalkController();
  controller.start(camera, null, () => []);
  const sent: WalkPose[] = [];
  const together = new WalkTogether(scene, (pose) => { if (pose) sent.push(pose); }, jest.fn(), () => use.pending,
    (action, pose) => use.receive(action, pose), undefined, undefined, () => use.states(), (states) => use.join(states));
  let seq = 0;
  return {
    play, sent, together,
    /** What the use key does: the use, and the message that tells the others. */
    press: (id: string, interaction: string) => {
      play.use(id, interaction);
      const reached = play.reachedBy(id, interaction).map((s) => ({ id: s.element, use: s.use, value: s.value }));
      use.pending = walkUseMessage({ id, use: interaction, value: 1, seq: ++seq }, true, reached);
    },
    step: (at: number) => together.step(controller, camera, 0.01, at),
    /** The last thing said, as it arrives over the wire. */
    said: (): WalkPose => {
      const read = presenceSchema.parse(JSON.parse(JSON.stringify({ actor, activity: { kind: "idle", walk: sent.at(-1) } }))).activity;
      if (read.kind !== "idle" || !read.walk) throw new Error("no walk");
      return read.walk;
    },
    stands: () => {
      for (let i = 0; i < 3; i++) play.step(0.1);
      return { gate: play.valuesOf("gate").q ?? 0, left: play.valuesOf("panel").l ?? 0, right: play.valuesOf("panel").r ?? 0 };
    },
    done: () => { together.dispose(); use.dispose(); controller.stop(); },
  };
}

it("stands a newcomer where everyone else is when a press and the welcome come in one message", () => {
  const [avery, blake, jordan] = [walker(), walker(), walker()];
  avery.step(0);
  const pose = avery.said();
  blake.together.receive("avery", { id: "avery", name: "Avery", pose }, 1);
  avery.press("panel", "left");
  avery.step(100);
  blake.together.receive("avery", { id: "avery", name: "Avery", pose: avery.said() }, 101);
  avery.press("panel", "right");
  avery.step(200);
  blake.together.receive("avery", { id: "avery", name: "Avery", pose: avery.said() }, 201);
  // Jordan appears in the same moment as the button is pressed.
  avery.together.receive("jordan", { id: "jordan", name: "Jordan", pose }, 210);
  avery.press("button", "press");
  avery.step(300);
  const both = avery.said();
  expect(both).toMatchObject({ action: { use: "press", reached: [{ id: "gate", value: 1 }] } });
  expect(both.states).toEqual(expect.arrayContaining([{ id: "gate", use: "gate", value: 1 }]));
  for (const other of [blake, jordan]) other.together.receive("avery", { id: "avery", name: "Avery", pose: both }, 301);
  const everyone = { gate: 1, left: 1, right: 1 };
  expect([avery.stands(), blake.stands(), jordan.stands()]).toEqual([everyone, everyone, everyone]);
  for (const one of [avery, blake, jordan]) one.done();
});
