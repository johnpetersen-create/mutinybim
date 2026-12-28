/**
 * @jest-environment node
 *
 * Eyes get used to the color of the lamps in a room, so a warm room looks warm
 * and not orange, and a color somebody chose stays that color.
 */
import * as THREE from "three";
import { luminance } from "../src/adaptive-ink";
import { kelvinToHex } from "../src/atmosphere-controller";
import { lampWhiteness } from "../src/lamp-white";
import { LampGrid } from "../src/room-lamps";
import { SCENE_LIGHTING_PRESETS, SceneLightingController, type SceneLightEmitter, type ScenePresetConfig } from "../src/scene-lighting";
import { moodLight } from "../src/walk-light";

const RED = 0xff1a10;
const EVENING: ScenePresetConfig = { ...SCENE_LIGHTING_PRESETS.evening, lightsRooms: true, indoors: true };
const AS = { is3d: true, shadowsEnabled: false, renderQuality: "standard" } as const;

const lamp = (id: string, xMm: number, colorHex: number): SceneLightEmitter => ({
  id, positionMm: [xMm, 0, 2700], direction: [0, 0, -1], intensityCandela: 1500, lumens: 4000, colorHex, beamAngleDeg: 110, penumbra: 0.7, rangeMm: 4500,
  floorElevationMm: 0, apertureMm: [600, 600], apertureShape: "rect", mountKind: "ceiling", emitterRole: "standard", activeInNormal: true,
});

function place(emitters: readonly SceneLightEmitter[], cfg: ScenePresetConfig = EVENING) {
  const hemi = new THREE.HemisphereLight();
  const scene = new THREE.Scene();
  const lamps = new THREE.Group();
  const controller = new SceneLightingController({ toneMappingExposure: 1 } as THREE.WebGLRenderer, scene, hemi, new THREE.DirectionalLight(), new THREE.DirectionalLight(), lamps, new THREE.Texture(), new THREE.Color(0xffffff));
  controller.setEmitters(emitters, true, "standard");
  controller.applyCustomConfig(cfg, AS);
  const camera = new THREE.PerspectiveCamera(75, 1.6, 0.05, 500);
  const standAt = (x: number, walking = false) => {
    camera.position.set(x, 1.6, 0);
    camera.updateMatrixWorld();
    controller.updateCameraFocus(camera, new THREE.Vector3(x, 1.6, -4), walking);
  };
  standAt(0);
  /** The light of the lamp hanging at `x`, as a white wall under it shows it. */
  const light = (x: number) => {
    let found: THREE.SpotLight | null = null;
    lamps.traverse((o) => { if (o instanceof THREE.SpotLight && o.name === "direct-emitter" && Math.abs(o.position.x - x) < 0.01) found = o; });
    return found!.color.clone().multiplyScalar(found!.intensity);
  };
  return { hemi, scene, lamps, controller, standAt, light };
}

const tint = (c: THREE.Color) => c.r / c.b;
const own = (hex: number) => new THREE.Color(hex);
/** One frame of a walk, in the order the viewer does it. */
const frame = (here: ReturnType<typeof place>, x: number, sky = 0) => {
  const changed = here.controller.openEyes(1 / 60);
  here.controller.setOpenSky(sky);
  here.standAt(x, true);
  return changed;
};

describe("a white wall under lamps", () => {
  it("keeps a little of their tint, more the warmer they are, and is as bright as before", () => {
    const wall = [2700, 3000, 4000, 5000].map((kelvin) => {
      const hex = kelvinToHex(kelvin);
      const plain = place([lamp("a", 0, hex)], { ...EVENING, indoors: false }).light(0), seen = place([lamp("a", 0, hex)]).light(0);
      expect(tint(plain)).toBeCloseTo(tint(own(hex)), 5);
      expect(luminance(seen)).toBeCloseTo(luminance(plain), 5);
      expect(tint(seen)).toBeLessThan(tint(plain) ** 0.5);
      return tint(seen);
    });
    expect(wall).toEqual([...wall].sort((a, b) => b - a));
    // 2700 K is still plainly warm, 5000 K about white.
    expect(wall[0]).toBeGreaterThan(1.6);
    expect(wall[0]).toBeLessThan(2.6);
    expect(wall[3]).toBeLessThan(1.25);
  });

  it("takes on the lamps' color in what the room gives back too, by the same rule", () => {
    const warm = place([lamp("a", 0, kelvinToHex(2700))]);
    expect(tint(warm.hemi.groundColor)).toBeCloseTo(tint(warm.light(0)), 1);
  });
});

describe("a color somebody chose", () => {
  it("passes for white only along the whites lamps are made in", () => {
    for (const kelvin of [2700, 3000, 3500, 4000, 5000, 6500]) expect(lampWhiteness(kelvinToHex(kelvin))).toBe(1);
    for (const hex of [0xfff8ee, 0xfff0d9, 0xffe4b8]) expect(lampWhiteness(hex)).toBe(1);
    for (const hex of [RED, 0xff2b2b, 0xff8800, 0x2bff5a, 0x3366ff, 0xffd0ff, 0]) expect(lampWhiteness(hex)).toBeLessThan(0.05);
  });

  it("stays: a red lamp alone, and one among warm lamps", () => {
    const alone = place([lamp("a", 0, RED)]);
    expect(alone.light(0).multiplyScalar(1 / alone.light(0).r).getHex()).toBe(RED);
    const among = place([lamp("a", 0, RED), lamp("b", 1500, kelvinToHex(3000)), lamp("c", -1500, kelvinToHex(3000))]);
    expect(tint(among.light(0))).toBeCloseTo(tint(own(RED)), 3);
    expect(tint(among.light(1.5))).toBeLessThan(tint(own(kelvinToHex(3000))) ** 0.5);
  });

  it("stays plainer in a dark mood: eyes see less color in the dark", () => {
    const hex = kelvinToHex(2700);
    const horror = place([lamp("a", 0, hex)], { ...moodLight(SCENE_LIGHTING_PRESETS.night, { darkness: 0.9 }), lightsRooms: true, indoors: true });
    expect(tint(horror.light(0))).toBeGreaterThan(tint(own(hex)) ** 0.5);
    expect(tint(horror.light(0))).toBeGreaterThan(tint(place([lamp("a", 0, hex)]).light(0)) * 1.5);
  });
});

describe("where eyes don't get used to lamps", () => {
  const hex = kelvinToHex(3000);
  it("leaves a view whose rooms aren't lit by their lamps, one from outside, and a walk outdoors as they were", () => {
    expect(tint(place([lamp("a", 0, hex)], { ...EVENING, lightsRooms: false }).light(0))).toBeCloseTo(tint(own(hex)), 5);
    expect(tint(place([lamp("a", 0, hex)], { ...EVENING, indoors: false }).light(0))).toBeCloseTo(tint(own(hex)), 5);
    const walk = place([lamp("a", 0, hex)]);
    walk.controller.setWalking(true);
    frame(walk, 0, 1);
    expect(tint(walk.light(0))).toBeCloseTo(tint(own(hex)), 5);
  });

  it("keeps the ground under a lamp outdoors, and the fog round it, as plain as they were", () => {
    const [bare, outdoors] = [{ ...EVENING, hemiIntensity: 0, fog: { colorHex: 0x203040, density: 0.05 } }, { indoors: false }];
    // Six tenths of the tint goes, whatever its color is.
    const plain = (color: THREE.Color) => { const grey = luminance(color); return tint(color.clone().lerp(new THREE.Color().setRGB(grey, grey, grey), 0.6)); };
    const view = place([lamp("a", 0, hex)], { ...bare, ...outdoors });
    const walk = place([lamp("a", 0, hex)], bare);
    walk.controller.setWalking(true);
    for (const sky of [0, 0.5]) frame(walk, 0, sky);
    // Out of the door, until eyes have let go of the room.
    for (let i = 0; i < 1200; i++) frame(walk, 0, 1);
    for (const { hemi, scene } of [view, walk]) {
      expect(tint(hemi.groundColor)).toBeCloseTo(plain(own(hex)), 5);
      const { fog } = scene;
      if (!fog) throw new Error("no fog");
      const added = fog.color.clone().sub(own(0x203040));
      expect(tint(added)).toBeCloseTo(plain(own(hex)), 5);
    }
  });

  it("leaves more of the tint the more daylight there is", () => {
    const noon = place([lamp("a", 0, hex)], { ...SCENE_LIGHTING_PRESETS.noon, emitterFactor: 1, lightsRooms: true, indoors: true });
    expect(tint(noon.light(0))).toBeGreaterThan(tint(place([lamp("a", 0, hex)]).light(0)) * 1.2);
    expect(tint(noon.light(0))).toBeLessThan(tint(own(hex)));
  });
});

describe("a walk", () => {
  const warm = kelvinToHex(2700), cool = kelvinToHex(5000);
  const rooms = () => place([lamp("a", 0, warm), lamp("b", 12_000, cool)]);

  it("starts used to its lamps, as a still picture does", () => {
    const still = place([lamp("a", 0, warm)]);
    const walk = place([lamp("a", 0, warm)]);
    walk.controller.setWalking(true);
    frame(walk, 0);
    expect(tint(walk.light(0))).toBeCloseTo(tint(still.light(0)), 5);
    expect(frame(walk, 0)).toBe(false);
  });

  it("gets used to another room without a step, and then holds still", () => {
    const walk = rooms();
    walk.controller.setWalking(true);
    frame(walk, 0);
    const before = tint(walk.light(0));
    let last = before, most = 0, frames = 0;
    // One bound from the warm room into the cool one.
    while (frame(walk, 12) || frames === 0) {
      const now = tint(walk.light(0));
      most = Math.max(most, Math.abs(now - last));
      last = now;
      if (++frames > 600) break;
    }
    expect(last).toBeGreaterThan(before * 1.5);
    expect(most).toBeLessThan((last - before) * 0.03);
    expect(frames).toBeGreaterThan(60);
    expect(frames).toBeLessThan(420);
    for (let i = 0; i < 30; i++) expect(frame(walk, 12)).toBe(false);
    expect(tint(walk.light(12))).toBeLessThan(1.25);
  });

  it("isn't swayed by lamps that flicker", () => {
    const walk = rooms();
    walk.controller.setWalking(true);
    frame(walk, 0);
    const seen = tint(walk.light(0));
    walk.controller.setLampLevels(new Float32Array(4).fill(0.2));
    expect(frame(walk, 0)).toBe(false);
    expect(tint(walk.light(0))).toBeCloseTo(seen, 5);
  });

  it("asks no lamp and builds no shader while eyes get used to a room, however many lamps there are", () => {
    const work = [30, 3000].map((n) => {
      const walk = place(Array.from({ length: n }, (_, i) => lamp(`l${i}`, i * 3000, i < 10 ? warm : cool)));
      walk.controller.setWalking(true);
      frame(walk, 0);
      frame(walk, 45);
      const materials = new Set<THREE.Material>();
      let lights = 0;
      const count = () => {
        lights = 0;
        walk.lamps.traverse((o) => {
          if (o instanceof THREE.SpotLight) lights++;
          if (o instanceof THREE.Mesh) materials.add(o.material as THREE.Material);
        });
        return { lights, materials: materials.size, versions: [...materials].map((m) => m.version) };
      };
      const before = count();
      const asked = jest.spyOn(LampGrid.prototype, "near");
      expect(walk.controller.openEyes(1 / 60)).toBe(true);
      expect(asked).not.toHaveBeenCalled();
      asked.mockRestore();
      expect(count()).toEqual(before);
      return before.lights + before.materials;
    });
    expect(work[1]).toBeLessThanOrEqual(work[0]! + 8);
  });
});
