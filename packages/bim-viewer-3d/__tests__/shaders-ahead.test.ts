import * as THREE from "three";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { outputDefines } from "../src/realistic-pipeline";
import { buildPassShaders, buildShaders, ShadersAhead } from "../src/shaders-ahead";

const shader = (ready = false) => ({ ready, asked: 0, isReady() { return this.ready; }, getUniforms() { if (!this.ready) throw new Error("asked too soon"); this.asked++; } });
const always = () => true;

test("a picture waits until every shader it needs is ready, and none is asked for before that", () => {
  const ahead = new ShadersAhead(() => 0), [a, b] = [shader(), shader()], build = jest.fn();
  const waits = () => ahead.holds(() => [a, b], build, always);
  expect(waits()).toBe(false);
  ahead.expect();
  expect([waits(), waits()]).toEqual([true, true]);
  a.ready = true;
  expect(waits()).toBe(true);
  b.ready = true;
  expect([waits(), waits()]).toEqual([false, false]);
  expect([a.asked, b.asked, build.mock.calls.length]).toEqual([1, 1, 1]);
});

test("nothing is built until it is known what draws the picture, and then only for as long as it may wait", () => {
  let now = 0;
  const ahead = new ShadersAhead(() => now), never = shader(), build = jest.fn();
  ahead.expect();
  now = 60_000; // The building took that long to make. The wait only begins with the first picture held.
  expect(ahead.holds(() => [], null, always)).toBe(true);
  now += 5_000;
  expect(ahead.holds(() => [never], build, always)).toBe(true);
  expect(build).toHaveBeenCalledTimes(1);
  now += 5_000;
  expect(ahead.holds(() => [never], build, always)).toBe(false);
  ahead.expect();
  expect(ahead.holds(() => [], null, always)).toBe(true);
  ahead.stop();
  expect(ahead.holds(() => [], null, always)).toBe(false);
});

test("ready shaders are taken into use a few at a time, and one let go of meanwhile isn't waited for", () => {
  const ahead = new ShadersAhead(() => 0), all = [shader(true), shader(true), shader(true)], gone = shader();
  let left = 0, live = [...all, gone];
  const waits = () => { left = 2; return ahead.holds(() => live, () => undefined, () => left-- > 0); };
  ahead.expect();
  waits();
  live = all;
  expect(waits()).toBe(true);
  expect(all.map(({ asked }) => asked)).toEqual([1, 1, 0]);
  expect(waits()).toBe(false);
});

test("a step up is built while the picture goes on, and again when the scene's shaders change", () => {
  const ahead = new ShadersAhead(() => 0), [scene, glow] = [shader(true), shader()], step = {}, build = jest.fn();
  const has = () => ahead.has(step, () => [scene, glow], build, always);
  expect([has(), has()]).toEqual([false, false]);
  expect(ahead.waiting).toBe(false);
  glow.ready = true;
  expect([has(), has()]).toEqual([true, true]);
  expect(build).toHaveBeenCalledTimes(1);
  ahead.expect();
  expect(has()).toBe(false);
  while (ahead.holds(() => [scene, glow], () => undefined, always));
  has();
  expect(build).toHaveBeenCalledTimes(2);
});

test("what is made for later holds no picture back, and doesn't end a wait there was", () => {
  const ahead = new ShadersAhead(() => 0), late = shader();
  const made = () => { ahead.expect(); return "finish"; };
  expect([ahead.aside(made), ahead.waiting]).toEqual(["finish", false]);
  ahead.expect();
  ahead.aside(made);
  expect(ahead.waiting).toBe(true);
  ahead.holds(() => [late], () => undefined, always);
  expect(ahead.waiting).toBe(true);
});

function fakeRenderer() {
  const screen = { name: "before" } as unknown as THREE.WebGLRenderTarget, compiled: { target: unknown; objects: THREE.Object3D[]; scene: unknown }[] = [];
  let target: unknown = screen;
  const renderer = {
    getRenderTarget: () => target, setRenderTarget: (to: unknown) => { target = to; },
    compile: (what: THREE.Object3D, _: THREE.Camera, scene?: THREE.Scene) => {
      const objects: THREE.Object3D[] = [];
      what.traverse((object) => objects.push(object));
      compiled.push({ target, objects, scene });
    },
  } as unknown as THREE.WebGLRenderer;
  return { renderer, compiled, now: () => target, screen };
}

test("one object stands for all that look alike, in the scene it is in, for where it will be drawn", () => {
  const { renderer, compiled, now, screen } = fakeRenderer(), scene = new THREE.Scene(), to = new THREE.WebGLRenderTarget(1, 1);
  const wood = new THREE.MeshStandardMaterial(), glass = new THREE.MeshStandardMaterial(), box = new THREE.BoxGeometry();
  const alike = [new THREE.Mesh(box, wood), new THREE.Mesh(box, wood)], shaded = new THREE.Mesh(box, wood), pane = new THREE.Mesh(box, [wood, glass]), away = new THREE.Mesh(box, new THREE.MeshBasicMaterial());
  shaded.receiveShadow = true;
  away.visible = false;
  const room = new THREE.Group().add(...alike, shaded, pane, away);
  scene.add(room);
  buildShaders(renderer, scene, new THREE.PerspectiveCamera(), to);
  expect(compiled).toEqual([{ target: to, objects: [alike[0], shaded, pane], scene }]);
  expect(pane.parent).toBe(room);
  expect(now()).toBe(screen);
});

test("a pass over the picture is built for a shape without normals, as it is drawn", () => {
  const { renderer, compiled } = fakeRenderer(), glow = new THREE.ShaderMaterial(), blur = [new THREE.ShaderMaterial(), new THREE.ShaderMaterial()];
  buildPassShaders(renderer, new THREE.PerspectiveCamera(), new THREE.WebGLRenderTarget(1, 1), [{ glow, blur, again: glow, strength: 1 }]);
  const meshes = compiled[0]?.objects as THREE.Mesh[];
  expect(meshes.map(({ material }) => material)).toEqual([glow, ...blur]);
  expect(Object.keys(meshes[0]?.geometry.attributes ?? {}).sort()).toEqual(["position", "uv"]);
});

test("the last pass over the picture is built as three sets it up when it first draws", () => {
  const target = new THREE.WebGLRenderTarget(1, 1), noop = () => undefined;
  for (const toneMapping of [THREE.NoToneMapping, THREE.LinearToneMapping, THREE.ReinhardToneMapping, THREE.CineonToneMapping, THREE.ACESFilmicToneMapping, THREE.AgXToneMapping, THREE.NeutralToneMapping, THREE.CustomToneMapping]) {
    for (const outputColorSpace of [THREE.SRGBColorSpace, THREE.LinearSRGBColorSpace]) {
      const pass = new OutputPass();
      pass.render({ outputColorSpace, toneMapping, toneMappingExposure: 1, setRenderTarget: noop, clear: noop, render: noop } as unknown as THREE.WebGLRenderer, target, target, 0, false);
      expect(outputDefines({ outputColorSpace, toneMapping })).toEqual(pass.material.defines);
    }
  }
});
