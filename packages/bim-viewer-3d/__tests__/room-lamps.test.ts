/**
 * @jest-environment node
 *
 * Lamps light the room they hang in, however high its ceiling, and the room
 * gives some of that light back to whoever stands in it.
 */
import * as THREE from "three";
import { luminance } from "../src/adaptive-ink";
import { LampGrid } from "../src/room-lamps";
import { SCENE_LIGHTING_PRESETS, SceneLightingController, type SceneLightEmitter, type ScenePresetConfig } from "../src/scene-lighting";
import { moodLight } from "../src/walk-light";

const lamp = (id: string, xMm: number, yMm: number, heightMm: number): SceneLightEmitter => ({
  id, positionMm: [xMm, yMm, heightMm], direction: [0, 0, -1], intensityCandela: 1500, lumens: 4000, colorHex: 0xfff8ee, beamAngleDeg: 110, penumbra: 0.7,
  rangeMm: Math.max(4200, Math.min(6400, heightMm * 1.65)), floorElevationMm: 0, apertureMm: [1200, 600], apertureShape: "rect", mountKind: "ceiling",
  emitterRole: "standard", activeInNormal: true,
});

function room(emitters: readonly SceneLightEmitter[], cfg: ScenePresetConfig) {
  const scene = new THREE.Scene();
  const hemi = new THREE.HemisphereLight();
  const lamps = new THREE.Group();
  const controller = new SceneLightingController({ toneMappingExposure: 1 } as THREE.WebGLRenderer, scene, hemi, new THREE.DirectionalLight(), new THREE.DirectionalLight(), lamps, new THREE.Texture(), new THREE.Color(0xffffff));
  controller.setEmitters(emitters, true, "standard");
  controller.applyCustomConfig(cfg, { is3d: true, shadowsEnabled: true, renderQuality: "standard" });
  const camera = new THREE.PerspectiveCamera(75, 1.6, 0.05, 500);
  const standAt = (x: number, y: number, turn = 0) => {
    camera.position.set(x, 1.6, -y);
    camera.rotation.y = turn;
    camera.updateMatrixWorld();
    controller.updateCameraFocus(camera, new THREE.Vector3(x, 1.6, -y));
  };
  return { scene, hemi, lamps, controller, standAt };
}

/** The light the lamps throw straight on a patch of floor, as three.js works it out. */
function onFloor(lamps: THREE.Group, x: number, y: number): number {
  let light = 0;
  const at = new THREE.Vector3(x, 0, -y);
  lamps.traverse((spot) => {
    if (!(spot instanceof THREE.SpotLight) || spot.name !== "direct-emitter") return;
    const from = spot.position.clone().sub(at);
    const d = from.length();
    const down = from.y / d;
    const cone = THREE.MathUtils.smoothstep(down, Math.cos(spot.angle), Math.cos(spot.angle * (1 - spot.penumbra)));
    light += spot.intensity * d ** -spot.decay * THREE.MathUtils.clamp(1 - (d / spot.distance) ** 4, 0, 1) ** 2 * cone * down;
  });
  return light;
}

const NIGHT: ScenePresetConfig = { ...SCENE_LIGHTING_PRESETS.night, lightsRooms: true };
/** What a lamp and the sky give the underside of something, green channel. */
const fromBelow = (hemi: THREE.HemisphereLight) => hemi.groundColor.g * hemi.intensity;

describe("a lamp in a room", () => {
  it("lights the floor under a high ceiling about as well as under a low one", () => {
    const under = (heightMm: number, cfg: ScenePresetConfig) => onFloor(room([lamp("a", 0, 0, heightMm)], cfg).lamps, 0, 0);
    const low = under(3000, NIGHT);
    expect(under(5000, SCENE_LIGHTING_PRESETS.night)).toBeLessThan(low * 0.3);
    expect(under(5000, NIGHT)).toBeGreaterThan(low * 0.45);
    for (const height of [5000, 9000, 15000]) expect(under(height, NIGHT)).toBeLessThan(low);
  });

  it("changes nothing where rooms are not lit by their lamps", () => {
    const plain = room([lamp("a", 0, 0, 5000)], SCENE_LIGHTING_PRESETS.night);
    plain.standAt(0, 0);
    expect(plain.hemi.intensity).toBe(SCENE_LIGHTING_PRESETS.night.hemiIntensity);
    expect(plain.hemi.color.getHex()).toBe(SCENE_LIGHTING_PRESETS.night.hemiSkyHex);
    expect(plain.hemi.groundColor.getHex()).toBe(SCENE_LIGHTING_PRESETS.night.hemiGroundHex);
  });

  it("has its light given back by the room to someone near it, whichever way they look, and not to someone far off", () => {
    const hall = room([lamp("a", 4000, 4000, 4900), lamp("b", 8500, 4000, 4900)], NIGHT);
    const night = new THREE.Color(NIGHT.hemiGroundHex).g * NIGHT.hemiIntensity;
    hall.standAt(200, 200);
    expect(fromBelow(hall.hemi)).toBeCloseTo(night, 6);
    const dark = hall.controller.evenLight();
    expect(dark).toBeCloseTo(luminance(new THREE.Color(NIGHT.hemiSkyHex)) * NIGHT.hemiIntensity, 6);
    hall.standAt(6, 4);
    const near = fromBelow(hall.hemi);
    expect(near).toBeGreaterThan(night + 0.05);
    expect(hall.controller.evenLight()).toBeGreaterThan(dark + 0.05);
    hall.standAt(6, 4, Math.PI);
    expect(fromBelow(hall.hemi)).toBeCloseTo(near, 6);
  });

  it("has its room tinted less than its own light", () => {
    const own = new THREE.Color(0xffa95c);
    const hall = room([{ ...lamp("a", 4000, 4000, 3000), colorHex: 0xffa95c }], NIGHT);
    hall.standAt(4, 4);
    const back = hall.hemi.groundColor;
    expect(back.r / back.b).toBeGreaterThan(1.3);
    expect(back.r / back.b).toBeLessThan((own.r / own.b) * 0.5);
  });

  it("goes out with the lamps: when they flicker, and when there are none left", () => {
    const hall = room([lamp("a", 4000, 4000, 4900)], NIGHT);
    hall.standAt(4, 4);
    const lit = fromBelow(hall.hemi);
    const night = new THREE.Color(NIGHT.hemiGroundHex).g * NIGHT.hemiIntensity;
    hall.controller.setLampLevels(new Float32Array(4).fill(0));
    expect(fromBelow(hall.hemi)).toBeCloseTo(night, 6);
    hall.controller.setLampLevels(new Float32Array(4).fill(1));
    expect(fromBelow(hall.hemi)).toBeCloseTo(lit, 6);
    hall.controller.setEmitters([], true, "standard");
    expect(fromBelow(hall.hemi)).toBeCloseTo(night, 6);
  });

  it("shows in the fog near it, and in the dark goes by the dimmer, as the lamp does", () => {
    const mood = { darkness: 0.85, fog: { visibilityMm: 16_000, color: "#1c2530" } };
    const dark = room([lamp("a", 4000, 4000, 4900)], { ...moodLight(SCENE_LIGHTING_PRESETS.night, mood), lightsRooms: true });
    const bright = room([lamp("a", 4000, 4000, 4900)], NIGHT);
    const far = room([lamp("a", 4000, 4000, 4900)], { ...moodLight(SCENE_LIGHTING_PRESETS.night, mood), lightsRooms: true });
    for (const each of [dark, bright]) each.standAt(4, 4);
    far.standAt(200, 200);
    expect((dark.scene.fog as THREE.FogExp2).color.g).toBeGreaterThan((far.scene.fog as THREE.FogExp2).color.g + 0.01);
    // Darkness takes away daylight, not lamps.
    expect(fromBelow(dark.hemi)).toBeCloseTo(fromBelow(bright.hemi));
    const dimmed = room([{ ...lamp("a", 4000, 4000, 4900), intensityCandela: 300 }], { ...moodLight(SCENE_LIGHTING_PRESETS.night, mood), lightsRooms: true });
    dimmed.standAt(4, 4);
    expect(fromBelow(dimmed.hemi)).toBeLessThan(fromBelow(bright.hemi) * 0.4);
  });
});

describe("lamps on a switch", () => {
  it("take the room's light with them when they go off, keep the same lights in the scene, and bring it back", () => {
    const on = [{ ...lamp("a", 4000, 4000, 3000), elementId: "a" }, { ...lamp("b", 7000, 4000, 3000), elementId: "b" }];
    const hall = room(on, NIGHT);
    hall.standAt(4, 4);
    const night = new THREE.Color(NIGHT.hemiGroundHex).g * NIGHT.hemiIntensity;
    const lit = fromBelow(hall.hemi);
    const lights = () => { let n = 0; hall.lamps.traverse((o) => { if (o instanceof THREE.SpotLight) n++; }); return n; };
    const before = lights();
    hall.controller.setEmitterStates(() => "off", null, true, "standard");
    expect(lights()).toBe(before);
    expect(onFloor(hall.lamps, 4, 4)).toBe(0);
    expect(fromBelow(hall.hemi)).toBeCloseTo(night, 6);
    // A flicker leaves a lamp that is off in the dark.
    hall.controller.setLampLevels(new Float32Array(4).fill(1));
    expect(onFloor(hall.lamps, 4, 4)).toBe(0);
    hall.controller.setEmitterStates((id) => (id === "a" ? "off" : "on"), null, true, "standard");
    expect(fromBelow(hall.hemi)).toBeGreaterThan(night);
    expect(fromBelow(hall.hemi)).toBeLessThan(lit);
    hall.controller.setEmitterStates(null, null, true, "standard");
    expect(fromBelow(hall.hemi)).toBeCloseTo(lit, 6);
  });
});

describe("a building with a hundred times the lamps", () => {
  /** A square floor of lamps 4 m apart. `asked` counts how often a lamp's place is read. */
  function floorOf(side: number) {
    let asked = 0;
    const lamps = Array.from({ length: side * side }, (_, i) => {
      const own = lamp(`l${i}`, (i % side) * 4000, Math.floor(i / side) * 4000, 3000);
      const { positionMm } = own;
      return Object.defineProperty({ ...own }, "positionMm", { enumerable: true, get: () => { asked++; return positionMm; } });
    });
    return { lamps, asked: () => asked };
  }

  it("lights the room round a walker at the same cost, and changes the light at the same cost per lamp", () => {
    const visits = [10, 100].map((side) => {
      const grid = new LampGrid<number>(10);
      for (let i = 0; i < side * side; i++) grid.add((i % side) * 4, Math.floor(i / side) * 4, i);
      let seen = 0;
      grid.near(20, 20, 15, () => { seen++; });
      return seen;
    });
    expect(visits[1]).toBe(visits[0]);

    const perLamp = [10, 100].map((side) => {
      const floor = floorOf(side);
      const { controller } = room(floor.lamps, NIGHT);
      const before = floor.asked();
      controller.applyCustomConfig(NIGHT, { is3d: true, shadowsEnabled: true, renderQuality: "standard" });
      return (floor.asked() - before) / (side * side);
    });
    expect(perLamp[1]).toBeLessThan(perLamp[0]! * 1.3);
  });

  it("chooses a walker's lamps from the ones near them, and the same ones as if it had looked at all", () => {
    const wide = Array.from({ length: 10_000 }, (_, i) => lamp(`l${i}`, (i % 100) * 3000, Math.floor(i / 100) * 3000, 3000));
    const shown = (walking: boolean, x: number, y: number, turn: number) => {
      const { controller, lamps } = room(wide, NIGHT);
      const camera = new THREE.PerspectiveCamera(75, 1.6, 0.05, 500);
      camera.position.set(x, 1.6, -y);
      camera.rotation.y = turn;
      camera.updateMatrixWorld();
      const ahead = camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(4).add(camera.position);
      const looks = jest.spyOn(THREE.Frustum.prototype, "intersectsSphere");
      controller.updateCameraFocus(camera, ahead, walking);
      const looked = looks.mock.calls.length;
      looks.mockRestore();
      const at: string[] = [];
      lamps.traverse((spot) => { if (spot instanceof THREE.SpotLight && spot.name === "direct-emitter") at.push(spot.position.toArray().map((n) => n.toFixed(2)).join()); });
      return { at, looked };
    };
    for (const [x, y, turn] of [[150, 150, 0], [150, 150, 2], [4, 7, 1]] as const) {
      const all = shown(false, x, y, turn), near = shown(true, x, y, turn);
      expect(near.at).toEqual(all.at);
      expect(all.looked).toBe(10_000);
      expect(near.looked).toBeLessThan(900);
    }
  });

  it("puts out the lights it has no lamp for, where a walker is far from most lamps", () => {
    const far = Array.from({ length: 40 }, (_, i) => lamp(`far${i}`, 500_000 + i * 2000, 0, 3000));
    const { controller, lamps } = room([lamp("a", 0, 0, 3000), ...far], NIGHT);
    const camera = new THREE.PerspectiveCamera(75, 1.6, 0.05, 500);
    camera.position.set(0, 1.6, 2);
    camera.updateMatrixWorld();
    controller.updateCameraFocus(camera, new THREE.Vector3(0, 1.6, -2), true);
    const lit: number[] = [];
    lamps.traverse((spot) => { if (spot instanceof THREE.SpotLight && spot.name === "direct-emitter" && spot.intensity > 0) lit.push(spot.position.x); });
    expect(lit).toEqual([0]);
  });
});
