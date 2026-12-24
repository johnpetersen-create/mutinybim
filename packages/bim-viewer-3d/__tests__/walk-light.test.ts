/**
 * @jest-environment node
 *
 * What lights a walk: darkness, fog, lamps that flicker and a light people carry.
 */
import * as THREE from "three";
import { mergeViewAtmosphere } from "@permitzip/bim-kernel";
import { SunCsmController } from "../src/csm-shadows";
import { SCENE_LIGHTING_PRESETS, SceneLightingController, type SceneLightEmitter } from "../src/scene-lighting";
import { Eyes, FLICKER_GROUPS, LightBeat, moodLight, WalkFlashlight } from "../src/walk-light";
import { WalkLighting } from "../src/walk-lighting";
import { DEFAULT_ATMOSPHERE_STATE } from "../src/atmosphere-controller";
import { atmosphereWithLook } from "../src/view-atmosphere-sync";

const lamp = (id: string, xMm: number): SceneLightEmitter => ({
  id, positionMm: [xMm, 0, 2700], direction: [0, 0, -1], intensityCandela: 1100, lumens: 3500, colorHex: 0xfff8ee, beamAngleDeg: 110,
  penumbra: 0.7, rangeMm: 3000, apertureMm: [1200, 600], apertureShape: "rect", mountKind: "ceiling", emitterRole: "standard", activeInNormal: true,
});

function lights(emitters: readonly SceneLightEmitter[] = []) {
  const scene = new THREE.Scene();
  const hemi = new THREE.HemisphereLight();
  const sun = new THREE.DirectionalLight();
  const fill = new THREE.DirectionalLight();
  const lamps = new THREE.Group();
  const renderer = { toneMappingExposure: 1 } as THREE.WebGLRenderer;
  const controller = new SceneLightingController(renderer, scene, hemi, sun, fill, lamps, new THREE.Texture(), new THREE.Color(0xffffff));
  if (emitters.length > 0) controller.setEmitters(emitters, true, "standard");
  return { scene, hemi, sun, fill, lamps, renderer, controller };
}

describe("mood", () => {
  it("takes the stand-in for the environment picture away with the daylight", () => {
    const { scene, hemi, controller } = lights();
    controller.applyCustomConfig(moodLight(SCENE_LIGHTING_PRESETS.noon, { darkness: 1 }), { is3d: true, shadowsEnabled: false, renderQuality: "draft" });
    const skies = [hemi, ...scene.children.filter((o): o is THREE.HemisphereLight => o instanceof THREE.HemisphereLight)];
    expect(skies.map((l) => l.intensity)).toEqual(skies.map(() => 0));
    expect(skies.length).toBeGreaterThan(1);
  });

  it("takes away daylight in steps and leaves lamps alone", () => {
    const { noon } = SCENE_LIGHTING_PRESETS;
    expect(moodLight(noon, {})).toBe(noon);
    const half = moodLight(noon, { darkness: 0.5 });
    expect(half).toMatchObject({ sunIntensity: noon.sunIntensity / 2, hemiIntensity: noon.hemiIntensity / 2, emitterFactor: noon.emitterFactor, daylight: 0.5 });
    expect(moodLight(noon, { darkness: 1 })).toMatchObject({ sunIntensity: 0, fillIntensity: 0, envIntensity: 0, backgroundHex: 0, emitterFactor: noon.emitterFactor });
  });

  it("opens eyes in the dark, and never so far that darker looks brighter by day", () => {
    const { noon } = SCENE_LIGHTING_PRESETS;
    expect(moodLight(noon, { fog: { visibilityMm: 8000 } }).eyesOpen).toBeUndefined();
    const seen = Array.from({ length: 21 }, (_, i) => moodLight(noon, { darkness: i / 20 })).map((lit) => ({ open: lit.eyesOpen ?? 1, sun: lit.sunIntensity * (lit.eyesOpen ?? 1) }));
    for (const [i, now] of seen.entries()) {
      const before = seen[i - 1];
      if (!before) continue;
      expect(now.sun).toBeLessThanOrEqual(before.sun);
      expect(now.open).toBeGreaterThan(before.open);
    }
  });

  it("opens eyes over a second or two in a walk, closes them at once, and shows any other picture as it is", () => {
    const { controller, renderer } = lights();
    const options = { is3d: true, shadowsEnabled: false, renderQuality: "standard" } as const;
    const night = SCENE_LIGHTING_PRESETS.night;
    const dark = moodLight(night, { darkness: 0.85 });
    const lit = () => renderer.toneMappingExposure / night.exposure;
    controller.applyCustomConfig(dark, options);
    const open = lit();
    expect(open).toBeCloseTo(dark.eyesOpen!);
    controller.setWalking(true);
    controller.applyCustomConfig(night, options);
    expect(lit()).toBeCloseTo(1);
    controller.applyCustomConfig(dark, options);
    expect(lit()).toBeCloseTo(1);
    let before = lit();
    for (let i = 0; i < 150; i++) {
      controller.openEyes(1 / 60);
      expect(lit()).toBeGreaterThanOrEqual(before);
      expect(lit() - before).toBeLessThan(0.07);
      before = lit();
      if (i === 30) expect(lit()).toBeLessThan(1 + (open - 1) * 0.7);
    }
    controller.openEyes(5);
    expect(lit()).toBeCloseTo(open);
    expect(controller.openEyes(1 / 60)).toBe(false);
  });

  it("hides what stands as far off as the fog says, and clears again", () => {
    const { scene, controller } = lights();
    const options = { is3d: true, shadowsEnabled: true, renderQuality: "standard" } as const;
    controller.applyCustomConfig(moodLight(SCENE_LIGHTING_PRESETS.noon, { fog: { visibilityMm: 8000, color: "#808890" } }), options);
    const fog = scene.fog as THREE.FogExp2;
    expect(Math.exp(-((fog.density * 8) ** 2))).toBeCloseTo(0.02, 5);
    expect(fog.color.getHex()).toBe(0x808890);
    expect((scene.background as THREE.Color).getHex()).toBe(0x808890);
    // A plan is never in the fog.
    controller.reapply({ ...options, is3d: false });
    expect(scene.fog).toBeNull();
    controller.reapply(options);
    expect(scene.fog).not.toBeNull();
    controller.applyCustomConfig(SCENE_LIGHTING_PRESETS.noon, options);
    expect(scene.fog).toBeNull();
  });

  it("dips lamps for the same work whether a model has ten or a thousand", () => {
    const touched = (n: number) => {
      const { lamps, controller } = lights(Array.from({ length: n }, (_, i) => lamp(`lamp-${i}`, i * 4000)));
      const set = new Set<unknown>();
      const colors = new Set<THREE.Material>();
      lamps.traverse((o) => {
        if (o instanceof THREE.SpotLight) set.add(o);
        if (o instanceof THREE.Mesh) colors.add(o.material as THREE.Material);
      });
      const lit = () => [...set].reduce<number>((sum, o) => sum + (o as THREE.SpotLight).intensity, 0);
      const full = lit();
      controller.setLampLevels(new Float32Array(FLICKER_GROUPS).fill(0.25));
      expect(lit()).toBeCloseTo(full / 4, 5);
      controller.setLampLevels(new Float32Array(FLICKER_GROUPS).fill(1));
      expect(lit()).toBeCloseTo(full, 5);
      return set.size + colors.size;
    };
    expect(touched(1000)).toBeLessThanOrEqual(touched(100) + FLICKER_GROUPS);
  });

  it("overrides spot shadows only when the play asks", () => {
    const own = { ...DEFAULT_ATMOSPHERE_STATE, interiorSpotShadows: true };
    const off = atmosphereWithLook(own, { interiorSpotShadows: false });
    expect(off.interiorSpotShadows).toBe(false);
    expect(atmosphereWithLook(off, { darkness: 1 }).interiorSpotShadows).toBe(false);
    expect(atmosphereWithLook(off, { interiorSpotShadows: true }).interiorSpotShadows).toBe(true);
    expect(own.interiorSpotShadows).toBe(true);
  });

  it("lays a play's look over the view's and keeps the rest", () => {
    const own = { ...DEFAULT_ATMOSPHERE_STATE, preset: "evening" as const, emitterDimmer: 0.5, fog: { visibilityMm: 9000, color: "#445566" } };
    const lit = atmosphereWithLook(own, { darkness: 0.8, fog: { visibilityMm: 3000 } });
    expect(lit).toMatchObject({ preset: "evening", emitterDimmer: 0.5, darkness: 0.8, fog: { visibilityMm: 3000, color: "#445566" }, flashlight: null });
    expect(atmosphereWithLook(own, mergeViewAtmosphere(undefined, { fog: null }) ?? {}).fog).toBeNull();
  });
});

/** Rises followed by falls (or the other way round) in every one-second window, of anything over a tenth. */
function mostFlashes(samples: readonly { t: number; light: number }[]): number {
  const turns: number[] = [];
  let extreme = samples[0]!.light, way = 0;
  for (const { t, light } of samples) {
    const step = light - extreme;
    if (way !== 0 && Math.sign(step) === way) extreme = light;
    else if (Math.abs(step) >= 0.1) {
      turns.push(t);
      way = Math.sign(step);
      extreme = light;
    }
  }
  return Math.max(0, ...turns.map((from) => Math.floor(turns.filter((t) => t >= from && t < from + 1).length / 2)));
}

describe("flashes", () => {
  for (const fps of [30, 60, 144]) {
    it(`are at most three a second at ${fps} frames a second, however fast a play changes the light`, () => {
      const beat = new LightBeat();
      const samples: { t: number; light: number }[] = [];
      let dark = false;
      const eyes = new Eyes();
      for (let i = 0; i < fps * 40; i++) {
        const t = i / fps;
        // Ten seconds each of: every frame a change, lamps failing, both, a change now and then.
        const part = Math.floor(t / 10);
        const { change } = beat.step(1 / fps, part === 0 ? 0 : 1, part === 0 || part === 2 || (part === 3 && i % 7 === 0));
        if (change) dark = !dark;
        if (change) eyes.see(dark ? 4 : 1, false);
        eyes.step(1 / fps);
        samples.push({ t, light: ((dark ? 0 : 1) + [...beat.levels].reduce((a, b) => a + b, 0) / FLICKER_GROUPS) * eyes.open });
      }
      const most = mostFlashes(samples);
      expect(most).toBeGreaterThan(0);
      expect(most).toBeLessThanOrEqual(3);
    });
  }

  it("does not resume an unfinished dip in the next steady walk", () => {
    const dips: number[] = [];
    const lighting = new WalkLighting(new THREE.Scene(), {
      mood: () => ({ flicker: 1, flashlight: null }),
      relight: () => {},
      switched: () => false,
      lamps: (levels) => { if (levels.some((l) => l < 1)) dips.push(Math.min(...levels)); },
    });
    lighting.start();
    for (let i = 0; i < 120 && !dips.length; i++) lighting.step(1 / 60);
    expect(dips).toHaveLength(1);
    lighting.stop();
    lighting.setSteady(true);
    lighting.start();
    for (let i = 0; i < 60; i++) lighting.step(1 / 60);
    expect(dips).toHaveLength(1);
    lighting.dispose();
  });

  it("are held off when a switch is thrown on every frame too, and what isn't a lamp holds nothing up", () => {
    const shown: string[][] = [];
    const looks: unknown[] = [];
    const lighting = new WalkLighting(new THREE.Scene(), {
      mood: () => ({ flicker: 0, flashlight: null }),
      relight: (look) => looks.push(look),
      lamps: () => {},
      switched: (ids) => { shown.push([...ids]); return ids.has("lamp"); },
    });
    lighting.start();
    lighting.switch(new Set(["lamp"]));
    lighting.step(1 / 60);
    // The first shows at once, whatever else it reached shows with it.
    expect(shown).toEqual([["lamp"]]);
    for (let i = 0; i < 60; i++) {
      lighting.switch(new Set(["lamp", `fan-${i}`]));
      lighting.step(1 / 60);
    }
    expect(shown.length - 1).toBeLessThanOrEqual(5);
    expect(new Set(shown.flat()).size).toBeGreaterThan(40);

    // Steady light: one lamp a second. A fan that starts doesn't make a lamp or a look wait for its second.
    lighting.setSteady(true);
    for (let i = 0; i < 150; i++) lighting.step(1 / 60);
    lighting.switch(new Set(["fan"]));
    lighting.step(1 / 60);
    lighting.setLook({ darkness: 1 });
    for (let i = 0; i < 15; i++) lighting.step(1 / 60);
    expect(looks).toEqual([{ darkness: 1 }]);
    lighting.dispose();
  });

  it("stop for a gentle game, where the light still changes, once a second", () => {
    const looks: unknown[] = [];
    let flickered = 0;
    const lighting = new WalkLighting(new THREE.Scene(), {
      mood: () => ({ flicker: 1, flashlight: {} }),
      relight: (look) => looks.push(look),
      switched: () => false,
      lamps: (levels) => { if (levels.some((l) => l !== 1)) flickered++; },
    });
    lighting.setSteady(true);
    lighting.start();
    for (let i = 0; i < 300; i++) {
      lighting.setLook({ darkness: i % 2 });
      lighting.step(1 / 60);
    }
    expect(flickered).toBe(0);
    expect(looks.length).toBeGreaterThanOrEqual(4);
    expect(looks.length).toBeLessThanOrEqual(6);
    lighting.stop();
    expect(looks.at(-1)).toBeNull();
  });
});

describe("a light people carry", () => {
  it("is in the scene only where the view allows it, and keeps the person's choice", () => {
    const scene = new THREE.Scene();
    const torch = new WalkFlashlight(scene);
    expect(torch.state).toBe("none");
    torch.switch(true);
    expect([torch.state, scene.children.length]).toEqual(["none", 0]);
    torch.allow({});
    expect(torch.state).toBe("off");
    torch.switch(true);
    // The view turns the fog up and says nothing new about the light.
    torch.allow({ beamDeg: 60 });
    expect(torch.state).toBe("on");
    torch.allow({ beamDeg: 60, on: false });
    expect(torch.state).toBe("off");
    const light = scene.children.find((o): o is THREE.SpotLight => o instanceof THREE.SpotLight)!;
    expect(light.visible).toBe(false);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(3, 1.6, 2);
    camera.lookAt(3, 1.6, -10);
    torch.show(true, camera);
    expect(light.visible).toBe(true);
    expect(light.position.distanceTo(camera.position)).toBeLessThan(0.3);
    expect(light.target.position.z).toBeLessThan(-5);
    torch.allow(null);
    expect(scene.children).toHaveLength(0);
  });
});

describe("the sun's shadows in a walk", () => {
  it("follow the walker, always cover what is seen, and are drawn again only now and then", () => {
    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.05, 2000);
    camera.position.set(0, 1.6, 0);
    camera.updateMatrixWorld();
    const scene = new THREE.Scene();
    const sun = new SunCsmController();
    sun.sync({ scene, camera, sunDirection: new THREE.Vector3(1, 2, 0.5), sunColorHex: 0xffffff, sunIntensity: 2, cascades: 3, maxFarM: 120, shadowMapSize: 1024, enabled: true });
    const cascades = scene.children.filter((o): o is THREE.DirectionalLight => o instanceof THREE.DirectionalLight);
    expect(cascades).toHaveLength(3);
    const draw = () => cascades.reduce((n, { shadow }) => { const due = shadow.needsUpdate; shadow.needsUpdate = false; return n + (due ? 1 : 0); }, 0);
    expect(sun.update()).toBe(true);
    expect(draw()).toBe(3);
    expect(sun.update()).toBe(false);

    const frames = 600;
    let drawn = 0;
    const seen = new THREE.Vector3();
    for (let i = 0; i < frames; i++) {
      // Ten seconds of walking, looking about.
      camera.position.x += 1.4 / 60;
      camera.rotation.y = 0.5 * Math.sin(i / 90);
      camera.updateMatrixWorld();
      if (sun.update()) drawn += draw();
      // What stands two metres ahead is inside the nearest cascade.
      const { shadow } = cascades[0]!;
      cascades[0]!.updateMatrixWorld();
      cascades[0]!.target.updateMatrixWorld();
      shadow.updateMatrices(cascades[0]!);
      seen.set(0, 0, -2).applyMatrix4(camera.matrixWorld).applyMatrix4(shadow.matrix);
      expect(seen.x > 0 && seen.x < 1 && seen.y > 0 && seen.y < 1 && seen.z > 0 && seen.z < 1).toBe(true);
    }
    // One cascade in every few frames at most, where each of the three used to follow every frame or none did.
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(frames / 4);
    sun.invalidate();
    expect(sun.update()).toBe(true);
    expect(draw()).toBe(3);
    sun.dispose();
  });
});
