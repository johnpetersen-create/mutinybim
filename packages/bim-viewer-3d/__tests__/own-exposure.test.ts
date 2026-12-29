/**
 * @jest-environment jsdom
 *
 * A view's own exposure: used where the picture is meant to look real, in a
 * realistic view or a walk. A plain 3D view keeps its even light.
 */
import * as THREE from "three";
import { DEFAULT_ATMOSPHERE_STATE } from "../src/atmosphere-controller";
import { SCENE_LIGHTING_PRESETS, SceneLightingController, type ScenePresetConfig } from "../src/scene-lighting";
import { ModelViewer3D } from "../src/viewer";
import { WalkMotion } from "../src/walk";
import { exposedBy } from "../src/walk-light";

interface Lit {
  visualStyle: string;
  gameWalkOn: boolean;
  syncExposure(): void;
  setWalk(on: boolean): void;
}

it("counts in a realistic view and in a walk, and goes again after", () => {
  const seen: number[] = [];
  const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as Lit, {
    mode: "3d",
    visualStyle: "shaded",
    gameWalkOn: false,
    walkOn: false,
    projection: "perspective",
    walk: new WalkMotion(),
    controls: { walking: false },
    walkListeners: new Set(),
    exposed: 0,
    perspective: new THREE.PerspectiveCamera(),
    atmosphere: { ...DEFAULT_ATMOSPHERE_STATE, useSolarTime: false, preset: "noon", exposureOffset: 0.4 },
    lightingController: { applyCustomConfig: (cfg: ScenePresetConfig) => { seen.push(cfg.exposure); return cfg; } },
  });
  const after = (change: Partial<Lit>) => {
    Object.assign(viewer, change);
    viewer.syncExposure();
    return seen.at(-1);
  };
  const { exposure } = SCENE_LIGHTING_PRESETS.noon;
  expect(after({})).toBeUndefined();
  expect(after({ visualStyle: "realistic" })).toBeCloseTo(exposure + 0.4);
  expect(after({ gameWalkOn: true })).toBeCloseTo(exposure + 0.4);
  expect(seen).toHaveLength(1);
  expect(after({ visualStyle: "shaded" })).toBeCloseTo(exposure + 0.4);
  expect(after({ gameWalkOn: false })).toBe(exposure);
  expect(seen).toHaveLength(2);
  // The keyboard walk uses a different camera mode from the Walk button.
  viewer.setWalk(true);
  expect(seen.at(-1)).toBeCloseTo(exposure + 0.4);
  viewer.setWalk(false);
  expect(seen.at(-1)).toBe(exposure);
});

it.each(["draft", "standard", "high"] as const)("stops at black after the %s quality adjustment", (renderQuality) => {
  const { noon } = SCENE_LIGHTING_PRESETS;
  expect(exposedBy(noon, 0)).toBe(noon);
  expect(exposedBy(noon, -4).exposure).toBe(0);
  const renderer = { toneMappingExposure: 1 } as THREE.WebGLRenderer;
  const controller = new SceneLightingController(
    renderer, new THREE.Scene(), new THREE.HemisphereLight(), new THREE.DirectionalLight(),
    new THREE.DirectionalLight(), new THREE.Group(), new THREE.Texture(), new THREE.Color(),
  );
  const options = { is3d: true, shadowsEnabled: false, renderQuality };
  controller.applyCustomConfig(exposedBy(noon, -4), options);
  expect(renderer.toneMappingExposure).toBe(0);
  controller.reapply({ ...options, is3d: false });
  const daylight = renderer.toneMappingExposure;
  expect(daylight).toBeGreaterThan(0);
  controller.reapply(options);
  expect(renderer.toneMappingExposure).toBe(0);
  controller.applyCustomConfig(exposedBy(noon, 0.15), options);
  controller.reapply(options);
  expect(renderer.toneMappingExposure).toBeCloseTo(daylight + 0.15);
  controller.dispose();
});
