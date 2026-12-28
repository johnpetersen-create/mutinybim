/**
 * @jest-environment jsdom
 *
 * A color someone picked looks like that color in a picture meant to look
 * real. Every other view keeps the curve it had.
 */
import * as THREE from "three";
import { SCENE_LIGHTING_PRESETS, SceneLightingController } from "../src/scene-lighting";
import { toneCurve } from "../src/tone-curve";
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
  expect(curve("realistic")).toBe(THREE.CustomToneMapping);
  expect(curve("hidden_line")).toBe(THREE.ACESFilmicToneMapping);
});

it("never makes a darker room look brighter", () => {
  // The curve keeps the darkest tones itself, so eyes open only as far as the light asks.
  const shows = Array.from({ length: 101 }, (_, i) => {
    const { eyesOpen = 1, sunIntensity } = moodLight(noon, { darkness: i / 100 });
    return (eyesOpen * sunIntensity) / noon.sunIntensity;
  });
  // Half a level of the 255 a screen shows.
  for (let i = 1; i < shows.length; i++) expect(shows[i]!).toBeLessThan(shows[i - 1]! + 0.5 / 255);
});

/** The curve as the graphics card runs it: its shader, read as arithmetic. */
function throughCurve(color: readonly number[]): number[] {
  const body = /vec3 CustomToneMapping\([^{]*\{([^]*?)\n\}/.exec(THREE.ShaderChunk.tonemapping_pars_fragment)![1]!;
  const each = (a: number | number[], b: number | number[], f: (x: number, y: number) => number) => [0, 1, 2].map((i) => f(typeof a === "number" ? a : a[i]!, typeof b === "number" ? b : b[i]!));
  const script = body
    .replace("color *= toneMappingExposure;", "")
    .replace("color -= offset;", "color = each(color, offset, (a, b) => a - b);")
    .replace("color *= newPeak / peak;", "color = each(color, newPeak / peak, (a, b) => a * b);")
    .replace("return mix( color, vec3( newPeak ), g );", "return each(color, newPeak, (a, b) => a + (b - a) * g);")
    .replace(/const float|float/g, "let").replace(/color\.r/g, "color[0]").replace(/color\.g/g, "color[1]").replace(/color\.b/g, "color[2]");
  return (new Function("color", "each", "min", "max", script) as (c: readonly number[], e: typeof each, min: typeof Math.min, max: typeof Math.max) => number[])(color, each, Math.min, Math.max);
}

it("keeps a color's hue in a dim room, and what daylight showed", () => {
  // Oak, #b88c5a, in linear light.
  const oak = [0.479, 0.262, 0.102], hue = (c: readonly number[]) => c[0]! / c[2]!;
  // Khronos' own curve makes it 10 times as red as it is blue at this light, and 20 times at half of it.
  for (const light of [0.6, 0.3, 0.1]) expect(hue(throughCurve(oak.map((c) => c * light))) / hue(oak)).toBeLessThan(1.6);
  // Dark bronze keeps nearly all of its light.
  expect(throughCurve([0.01, 0.007, 0.005])[2]! / 0.005).toBeGreaterThan(0.9);
  // White paper in full light is the same as before, and light brighter than white is still pressed together.
  throughCurve([0.7, 0.7, 0.7]).forEach((c) => expect(c).toBeCloseTo(0.672, 3));
  expect(Math.max(...throughCurve([9, 8, 7]))).toBeLessThan(1);
});
