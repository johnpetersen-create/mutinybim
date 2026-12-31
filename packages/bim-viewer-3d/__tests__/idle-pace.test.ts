/**
 * @jest-environment jsdom
 *
 * A 3D view nothing changes used to be drawn sixty times a second, walking
 * every object of the model on the page's only thread. Counts the draws of a
 * minute left alone, and holds every kind of change to being drawn at once.
 */
import * as THREE from "three";
import { IdlePace } from "../src/idle-pace";
import { ShadersAhead } from "../src/shaders-ahead";
import { ModelViewer3D } from "../src/viewer";
import { WalkTogether } from "../src/walk-together";

const FRAME = 1000 / 60;
const noop = () => undefined;

function idleViewer(over: object = {}) {
  let now = 0;
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1);
  const render = jest.fn();
  const pace = new IdlePace(window, () => now);
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  Object.assign(view, {
    walkFrames: new Set<() => void>(),
    mode: "3d", visualStyle: "shaded", activeBackend: null, realisticStyle: null, pace, renderDirty: true, referenceMaterialFrames: 0, bareDraws: [],
    controls: { update: noop, getTarget: noop }, stepWalk: noop, camera: () => camera, size: () => ({ width: 800, height: 600 }),
    origin: { visible: false }, originAxes: {}, cropOutline: { object: { visible: false } }, planarReflectionController: { activePlaneCount: () => 0 },
    lastRenderedCamPos: camera.position.clone(), lastRenderedCamQuat: camera.quaternion.clone(), lastRenderedZoom: camera.zoom,
    toneNewReferenceMaterials: noop, fpsWindow: [], frameCount: 0, options: {}, renderer: { render, info: { reset: noop } }, ...over,
  });
  const run = (ms: number) => {
    render.mockClear();
    const frames = Math.round(ms / FRAME);
    for (let i = 0; i < frames; i += 1) {
      now += FRAME;
      (view as unknown as { tick(): void }).tick();
    }
    return { drawn: render.mock.calls.length, frames };
  };
  return { view, camera, pace, run };
}

test("a view left alone for a minute is drawn a few times a second, never less", () => {
  const { run, pace } = idleViewer();
  expect(run(1_900)).toEqual({ drawn: 114, frames: 114 });
  run(500);
  const { drawn, frames } = run(60_000);
  expect(frames).toBe(3600);
  expect(drawn).toBeGreaterThanOrEqual(60_000 / 250 - 20);
  expect(drawn).toBeLessThanOrEqual(60_000 / 250);
  // Something changed without a word about it: it is on screen within a quarter of a second.
  expect(run(260).drawn).toBe(1);
  pace.dispose();
});

test("where one drawing is slow, an untouched view leaves the page most of its time", () => {
  let now = 0;
  const pace = new IdlePace(window, () => now);
  const spent = (ms: number, drawMs: number) => {
    let drawing = 0;
    for (const end = now + ms; now < end;) {
      if (!pace.draws(false)) { now += FRAME; continue; }
      now += drawMs;
      drawing += drawMs;
      pace.drew();
    }
    return drawing / ms;
  };
  pace.wake();
  spent(2_000, 400);
  expect(spent(60_000, 400)).toBeLessThan(0.2);
  // A drawing slower still is not put off for ever.
  expect(spent(60_000, 2_000)).toBeGreaterThan(0.3);
  // A hand on the mouse, and every frame counts again.
  document.body.dispatchEvent(new Event("pointermove", { bubbles: true }));
  expect(pace.draws(false)).toBe(true);
  pace.drew();
  expect(pace.draws(false)).toBe(true);
  pace.dispose();
});

test("whatever changes the picture is drawn in the next frame, and every frame for a while after", () => {
  const { view, camera, run, pace } = idleViewer();
  const changes: Record<string, () => void> = {
    "a redraw asked for": () => Object.assign(view, { renderDirty: true }),
    "the camera moved": () => camera.position.set(camera.position.x + 1, 0, 0),
    "the camera turned": () => camera.rotateY(0.1),
    "a zoom without a move": () => { camera.zoom *= 1.1; },
    "a pointer anywhere on the page": () => document.body.dispatchEvent(new Event("pointermove", { bubbles: true })),
    "a key": () => document.body.dispatchEvent(new Event("keydown", { bubbles: true })),
    "the wheel": () => document.body.dispatchEvent(new Event("wheel", { bubbles: true })),
  };
  for (const [what, change] of Object.entries(changes)) {
    run(5_000);
    // Just after an idle draw, when the next one is furthest away.
    while (run(FRAME).drawn === 0);
    expect([what, run(FRAME).drawn]).toEqual([what, 0]);
    change();
    expect([what, run(FRAME).drawn]).toEqual([what, 1]);
    expect([what, run(1_500)]).toEqual([what, { drawn: 90, frames: 90 }]);
  }
  pace.dispose();
});

test("a walk rests while nothing in it moves, and draws the frame anything does", () => {
  const moves = { company: false, walker: false, part: false, hands: false, behind: false, avatar: false, mark: false };
  const step = jest.fn(() => moves.part);
  const { run, pace } = idleViewer({
    gameWalkOn: true,
    company: { step: () => moves.company },
    gameWalk: { step: () => moves.walker },
    walkPlay: { step, riding: () => null },
    behind: { step: () => moves.behind, place: noop, restore: noop, shown: () => false },
    walkEffects: { reading: false },
    walkUse: { step: () => moves.hands, warm: noop, show: noop },
    avatars: { step: () => moves.avatar, group: {} },
    marks: { step: () => moves.mark, group: {} },
  });
  run(5_000);
  step.mockClear();
  expect(run(10_000).drawn).toBeLessThanOrEqual(40);
  // Resting is the picture's alone: the parts still step in every frame.
  expect(step).toHaveBeenCalledTimes(600);
  for (const what of ["company", "walker", "part", "hands", "behind", "avatar", "mark"] as const) {
    run(5_000);
    while (run(FRAME).drawn === 0);
    expect([what, run(FRAME).drawn]).toEqual([what, 0]);
    moves[what] = true;
    expect([what, run(6_000)]).toEqual([what, { drawn: 360, frames: 360 }]);
    moves[what] = false;
  }
  pace.dispose();
});

test("marks are laid out for the camera the frame is drawn from, not the eyes in front of it", () => {
  const seenFrom: number[] = [];
  const markerFrom: number[] = [];
  const perspective = new THREE.PerspectiveCamera();
  const { view, run, pace } = idleViewer({
    gameWalkOn: true,
    perspective,
    company: { step: noop }, gameWalk: { step: noop }, walkEffects: { reading: false }, avatars: { step: noop, group: {} },
    walkPlay: { step: noop, riding: () => null },
    behind: {
      step: noop, shown: () => true,
      place: (camera: THREE.Camera) => { camera.position.z += 4; },
      restore: (camera: THREE.Camera) => { camera.position.z -= 4; },
    },
    marks: { step: (camera: THREE.Camera) => { seenFrom.push(camera.position.z); }, group: {} },
  });
  const stop = view.onWalkFrame(() => { markerFrom.push(perspective.position.z); });
  run(3 * FRAME);
  expect(seenFrom).toEqual([4, 4, 4]);
  expect(markerFrom).toEqual(seenFrom);
  expect(perspective.position.z).toBe(0);
  stop();
  run(FRAME);
  expect(markerFrom).toHaveLength(3);
  pace.dispose();
});

test("the rear camera hides a peer at the lens while sharing the position of the walker", () => {
  const perspective = new THREE.PerspectiveCamera();
  perspective.position.y = 1.65;
  const publish = jest.fn();
  const together = new WalkTogether(new THREE.Scene(), publish, jest.fn());
  const pose = () => ({ x: 0, y: 0, z: perspective.position.z, yaw: 0, pitch: 0, eyeHeight: 1.65 });
  together.receive("near", { id: "a", name: "Ana", pose: { ...pose(), z: 3.9, y: 0.5 } });
  together.receive("far", { id: "b", name: "Bo", pose: { ...pose(), z: -2 } });
  let rear = true;
  const { run, pace } = idleViewer({
    gameWalkOn: true, perspective, together, camera: () => perspective,
    company: { step: noop }, gameWalk: { step: noop, pose }, walkEffects: { reading: false },
    avatars: { step: noop, group: {} }, marks: { step: noop, group: {} },
    walkPlay: { step: noop, riding: () => null },
    behind: {
      step: noop, shown: () => rear,
      place: () => { if (rear) perspective.position.set(0, 2.15, 3.9); },
      restore: () => { perspective.position.set(0, 1.65, 0); },
    },
  });
  run(FRAME);
  expect(together.group.children.filter((child) => child.name === "Walk together").map((peer) => peer.visible)).toEqual([false, true]);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledWith(pose());
  rear = false;
  run(FRAME);
  expect(together.group.children.filter((child) => child.name === "Walk together").map((peer) => peer.visible)).toEqual([true, true]);
  together.dispose();
  pace.dispose();
});

test("a realistic picture getting better and a link being toned are never slowed", () => {
  const render = jest.fn(() => true);
  const realistic = idleViewer({ visualStyle: "realistic", realisticStyle: {}, activeBackend: { render } });
  Object.assign(realistic.view, { renderer: { render: noop, info: { reset: noop }, getPixelRatio: () => 1 } });
  const toning = idleViewer({ referenceMaterialFrames: 1000 });
  expect(toning.run(6_000)).toEqual({ drawn: 360, frames: 360 });
  realistic.run(6_000);
  expect(render).toHaveBeenCalledTimes(360);
  for (const { pace } of [realistic, toning]) pace.dispose();
});

test("a view that is gone listens to nothing", () => {
  const { run, pace } = idleViewer();
  run(5_000);
  pace.dispose();
  while (run(FRAME).drawn === 0);
  document.body.dispatchEvent(new Event("pointermove", { bubbles: true }));
  expect(run(FRAME).drawn).toBe(0);
});

test("a picture waits for its shaders with the last one still up, and walking goes on meanwhile", () => {
  const program = { ready: false, isReady: () => program.ready, getUniforms: noop }, shadersAhead = new ShadersAhead(), compile = jest.fn(), stepWalk = jest.fn();
  const render = jest.fn(), scene = new THREE.Scene();
  const { view, run, pace } = idleViewer({
    shadersAhead, stepWalk, scene,
    renderer: { render, compile, getRenderTarget: () => null, setRenderTarget: noop, info: { reset: noop, programs: [program] } },
  });
  (view as unknown as { shadersAhead: ShadersAhead }).shadersAhead.expect();
  run(500);
  expect(render).not.toHaveBeenCalled();
  expect(compile).toHaveBeenCalledTimes(1);
  expect(stepWalk).toHaveBeenCalledTimes(30);
  program.ready = true;
  run(100);
  expect(render).toHaveBeenCalled();
  // Realistic, and what draws it hasn't loaded: a picture drawn without it would be built twice.
  render.mockClear();
  Object.assign(view, { visualStyle: "realistic" });
  shadersAhead.expect();
  run(500);
  expect(render).not.toHaveBeenCalled();
  pace.dispose();
});

test("someone who arrives before the first picture has the crowd's shaders built ahead with everyone else's", () => {
  const scene = new THREE.Scene(), together = new WalkTogether(scene, noop, noop), built: THREE.Object3D[] = [], shadersAhead = new ShadersAhead();
  together.receive("peer", { id: "peer", name: "Peer", pose: { x: 0, y: 0, z: -4, yaw: 0, pitch: 0, eyeHeight: 1.65 } }, 0);
  const compile = (what: THREE.Object3D) => { what.traverse((object) => { built.push(object); }); };
  const { run, pace } = idleViewer({
    shadersAhead, scene, together,
    renderer: { render: noop, compile, getRenderTarget: () => null, setRenderTarget: noop, info: { reset: noop, programs: [] } },
  });
  shadersAhead.expect();
  run(FRAME);
  expect(built.filter((object) => object instanceof THREE.InstancedMesh)).not.toHaveLength(0);
  together.dispose();
  pace.dispose();
});
