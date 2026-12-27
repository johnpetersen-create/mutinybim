import * as THREE from "three";
import { OpenSky } from "../src/open-sky";
import { SCENE_LIGHTING_PRESETS, SceneLightingController } from "../src/scene-lighting";

/** A flat roof over x < 0, and nothing over the rest. */
const roof = (from: THREE.Vector3) => (way: THREE.Vector3) => from.x + (way.x / way.y) * 3 < 0;

function walk(sky: OpenSky, eye: THREE.Vector3, seconds: number, speed = 0) {
  let asked = 0;
  for (let t = 0; t < seconds; t += 1 / 60) {
    eye.x += speed / 60;
    const covered = roof(eye);
    let now = 0;
    sky.step(1 / 60, eye, (way) => { now++; return covered(way); });
    asked = Math.max(asked, now);
  }
  return asked;
}

test("it is 1 outdoors, 0 indoors and in between near the edge, from the first frame on", () => {
  const at = (x: number) => { const sky = new OpenSky(), eye = new THREE.Vector3(x, 1.6, 0); sky.step(0, eye, roof(eye)); return sky.share; };
  expect(at(10)).toBe(1);
  expect(at(-10)).toBe(0);
  expect(at(-1)).toBeCloseTo(0.2);
});

test("walking in through a door takes a moment and never jumps", () => {
  const sky = new OpenSky(), eye = new THREE.Vector3(10, 1.6, 0);
  walk(sky, eye, 0.1);
  let biggest = 0;
  for (let i = 0; i < 1200; i++) {
    const before = sky.share;
    walk(sky, eye, 1 / 60, eye.x > -10 ? -1.4 : 0);
    biggest = Math.max(biggest, Math.abs(sky.share - before));
  }
  expect(sky.share).toBe(0);
  expect(biggest).toBeLessThan(0.05);
});

test("it asks nothing while someone stands still, and one question a frame while they walk", () => {
  const sky = new OpenSky(), eye = new THREE.Vector3(5, 1.6, 0);
  walk(sky, eye, 0.1);
  expect(walk(sky, eye, 2)).toBe(0);
  expect(walk(sky, eye, 2, 1.4)).toBe(1);
  // Someone put down elsewhere, in another building.
  eye.x = -20;
  sky.forget();
  sky.step(1 / 60, eye, roof(eye));
  expect(sky.share).toBe(0);
});

describe("daylight in a room", () => {
  const grey = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  function noon(lightsRooms: boolean) {
    const scene = new THREE.Scene();
    const hemi = new THREE.HemisphereLight();
    const controller = new SceneLightingController({ toneMappingExposure: 1 } as THREE.WebGLRenderer, scene, hemi, new THREE.DirectionalLight(), new THREE.DirectionalLight(), new THREE.Group(), new THREE.Texture(), new THREE.Color(0xffffff));
    controller.applyCustomConfig({ ...SCENE_LIGHTING_PRESETS.noon, lightsRooms }, { is3d: true, shadowsEnabled: true, renderQuality: "standard" });
    return { scene, controller, light: () => ({ sky: hemi.color.clone().multiplyScalar(hemi.intensity), ground: hemi.groundColor.clone().multiplyScalar(hemi.intensity), around: scene.environmentIntensity }) };
  }

  it("is a warm white with light coming off the floor, and the sky's own again outdoors", () => {
    const { controller, light } = noon(true);
    const outdoors = light();
    controller.setOpenSky(0);
    const inside = light();
    expect(outdoors.sky.b).toBeGreaterThan(outdoors.sky.r);
    expect(inside.sky.b).toBeLessThan(inside.sky.r);
    expect(grey(inside.ground)).toBeGreaterThan(grey(outdoors.ground) * 1.2);
    controller.setOpenSky(1);
    expect(light()).toEqual(outdoors);
  });

  it("takes from the surroundings only while a frame is drawn", () => {
    const { controller, light } = noon(true);
    const before = light().around;
    controller.setOpenSky(0);
    controller.showIndoors(true);
    controller.showIndoors(true);
    expect(light().around).toBeCloseTo(before * 0.4);
    controller.showIndoors(false);
    expect(light().around).toBe(before);
  });

  it("changes nothing in a view whose rooms have no light of their own", () => {
    const { controller, light } = noon(false);
    const before = light();
    controller.setOpenSky(0);
    controller.showIndoors(true);
    expect(light()).toEqual(before);
  });
});
