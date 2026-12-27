/**
 * @jest-environment jsdom
 *
 * A color someone picked looks like that color in a picture meant to look
 * real. Every other view keeps the curve it had.
 */
import * as THREE from "three";
import { SCENE_LIGHTING_PRESETS, SceneLightingController } from "../src/scene-lighting";
import { openUnder, toneCurve } from "../src/tone-curve";
import { ModelViewer3D } from "../src/viewer";
import { moodLight } from "../src/walk-light";

const noon = SCENE_LIGHTING_PRESETS.noon;

it("goes with the style, and back", () => {
  const renderer = { toneMapping: toneCurve(false), toneMappingExposure: 1 } as THREE.WebGLRenderer;
  const lightingController = new SceneLightingController(renderer, new THREE.Scene(), new THREE.HemisphereLight(), new THREE.DirectionalLight(), new THREE.DirectionalLight(), new THREE.Group(), null, new THREE.Color(0xffffff));
  const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as { visualStyle: string; syncRealisticPipeline(): void }, {
    mode: "3d", visualStyle: "shaded_edges", disposed: false, renderer, lightingController, physicalSky: null, sunCsm: null, activeBackend: null,
    // Never arrives: the curve doesn't wait for the rest of the effects.
    realisticModulePromise: new Promise(() => undefined),
  });
  const curve = (style: string) => {
    viewer.visualStyle = style;
    viewer.syncRealisticPipeline();
    return renderer.toneMapping;
  };
  expect(curve("shaded_edges")).toBe(THREE.ACESFilmicToneMapping);
  expect(curve("realistic")).toBe(THREE.NeutralToneMapping);
  expect(curve("hidden_line")).toBe(THREE.ACESFilmicToneMapping);
});

it("opens eyes further only deep in the dark, and never makes a darker room look brighter", () => {
  const opens = Array.from({ length: 101 }, (_, i) => {
    const { eyesOpen = 1, sunIntensity } = moodLight(noon, { darkness: i / 100 });
    return { film: openUnder(toneCurve(false), eyesOpen), real: openUnder(toneCurve(true), eyesOpen), eyesOpen, day: sunIntensity / noon.sunIntensity };
  });
  expect(opens.map(({ film }) => film)).toEqual(opens.map(({ eyesOpen }) => eyesOpen));
  expect(opens[0]!.real).toBe(1);
  expect(opens[20]!.real / opens[20]!.eyesOpen).toBeLessThan(1.001);
  expect(opens[85]!.real / opens[85]!.eyesOpen).toBeCloseTo(1.26, 1);
  // Half a level of the 255 a screen shows.
  for (let i = 1; i < opens.length; i++) expect(opens[i]!.real * opens[i]!.day).toBeLessThan(opens[i - 1]!.real * opens[i - 1]!.day + 0.5 / 255);
});
