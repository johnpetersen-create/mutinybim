/**
 * @jest-environment jsdom
 *
 * A view's own exposure: used where the picture is meant to look real, in a
 * realistic view or a walk. A plain 3D view keeps its even light.
 */
import * as THREE from "three";
import { DEFAULT_ATMOSPHERE_STATE } from "../src/atmosphere-controller";
import { SCENE_LIGHTING_PRESETS, type ScenePresetConfig } from "../src/scene-lighting";
import { ModelViewer3D } from "../src/viewer";
import { exposedBy } from "../src/walk-light";

interface Lit {
  visualStyle: string;
  gameWalkOn: boolean;
  syncExposure(): void;
}

it("counts in a realistic view and in a walk, and goes again after", () => {
  const seen: number[] = [];
  const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as Lit, {
    mode: "3d",
    visualStyle: "shaded",
    gameWalkOn: false,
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
});

it("never goes below black", () => {
  const { noon } = SCENE_LIGHTING_PRESETS;
  expect(exposedBy(noon, 0)).toBe(noon);
  expect(exposedBy(noon, -4).exposure).toBe(0);
});
