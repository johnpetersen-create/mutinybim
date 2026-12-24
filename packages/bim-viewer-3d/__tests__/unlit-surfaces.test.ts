/**
 * @jest-environment node
 *
 * A draft view (a computer without a graphics card, or draft quality) draws
 * without the environment picture. No surface may come out black for that.
 */
import * as THREE from "three";
import { allMaterials, parseHexColor } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { reflectSkyLight } from "../src/ambient-reflection";
import { SceneLightingController, type SceneLightingPreset } from "../src/scene-lighting";

installFirstPartyAddOns();

function lights() {
  const scene = new THREE.Scene();
  const hemi = new THREE.HemisphereLight();
  scene.add(hemi);
  const renderer = { toneMappingExposure: 1 } as THREE.WebGLRenderer;
  const controller = new SceneLightingController(renderer, scene, hemi, new THREE.DirectionalLight(), new THREE.DirectionalLight(), new THREE.Group(), new THREE.Texture(), new THREE.Color(0xffffff));
  const light = (preset: SceneLightingPreset, renderQuality: "draft" | "standard") => controller.apply(preset, { is3d: true, shadowsEnabled: false, renderQuality });
  /** The sky lights that shine, and what an upright surface gets from them. */
  const skies = () => scene.children.filter((o): o is THREE.HemisphereLight => o instanceof THREE.HemisphereLight && o.visible);
  const sideways = (c: "r" | "g" | "b") => skies().reduce((sum, sky) => sum + (sky.color[c] + sky.groundColor[c]) / 2 * sky.intensity, 0);
  /** The brightest channel, 0 to 255 on screen, of an upright surface turned from the sun and the fill light: the least light a wall or door gets. */
  const least = (hex: number) => {
    const color = new THREE.Color(hex);
    const channel = (c: "r" | "g" | "b") => color[c] * sideways(c) / Math.PI;
    // three.js's ACES curve on a grey.
    const v = Math.max(channel("r"), channel("g"), channel("b")) * renderer.toneMappingExposure / 0.6;
    const tone = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
    return Math.round(255 * new THREE.Color().setRGB(Math.max(0, tone), 0, 0).convertLinearToSRGB().r);
  };
  /** What three.js calls before it gathers the lights of a scene. */
  const draw = scene.onBeforeRender as () => void;
  return { scene, controller, light, least, skies, sideways, draw };
}

const opaque = [
  ...allMaterials().filter((m) => (m.opacity ?? 1) === 1).map((m) => ({ id: m.id, color: parseHexColor(m.color) ?? 0 })),
  // What a door or a frame shows when its type names no material.
  { id: "no material", color: 0x3c3a37 },
  // Too dark for anyone to tell from black in real life.
].filter(({ color }) => new THREE.Color(color).getHSL({ h: 0, s: 0, l: 0 }).l > 0.02);

describe("a view drawn without the environment picture", () => {
  it("shows every opaque material by day, on faces the sun doesn't reach", () => {
    const { light, least } = lights();
    expect(opaque.length).toBeGreaterThan(20);
    for (const preset of ["morning", "noon", "afternoon", "no_shadows"] as const) {
      light(preset, "draft");
      // 0 to 2 of 255 is what people saw as black; the darkest bronze now gets 8.
      expect({ preset, black: opaque.filter(({ color }) => least(color) < 6).map(({ id }) => id) }).toEqual({ preset, black: [] });
      expect(least(0x3c3a37)).toBeGreaterThan(15);
    }
    // Dark on purpose stays dark.
    light("night_blackout", "draft");
    expect(least(0x3c3a37)).toBe(0);
    expect(least(0xdedbd5)).toBeLessThan(40);
  });

  it("has a sky light standing in for the picture, only in 3D and only while there is no picture", () => {
    const { scene, controller, light, skies, sideways, draw } = lights();
    light("noon", "standard");
    expect(scene.environment).not.toBeNull();
    expect(skies()).toHaveLength(1);
    const before = sideways("g");
    light("noon", "draft");
    expect(scene.environment).toBeNull();
    expect(skies()).toHaveLength(2);
    expect(sideways("g")).toBeGreaterThan(2 * before);
    // A style can bring its own picture to a draft view.
    scene.environment = new THREE.Texture();
    draw();
    expect(skies()).toHaveLength(1);
    expect(sideways("g")).toBe(before);
    // A plan has no picture and needs none.
    controller.apply("noon", { is3d: false, shadowsEnabled: false, renderQuality: "draft" });
    expect(skies()).toHaveLength(1);
    controller.dispose();
    expect(scene.children.filter((o) => o instanceof THREE.HemisphereLight)).toHaveLength(1);
  });

  it("lets metals reflect the sky, and leaves every scene without a stand-in as three.js ships it", () => {
    reflectSkyLight();
    const chunk = THREE.ShaderChunk.lights_fragment_maps;
    reflectSkyLight();
    expect(THREE.ShaderChunk.lights_fragment_maps).toBe(chunk);
    const added = chunk.slice(chunk.lastIndexOf("#if ! defined( USE_ENVMAP )"));
    expect(added).toContain("radiance += material.metalness * skyLightSeen");
    expect(added).toContain("&& ( NUM_HEMI_LIGHTS > 1 )");
    // Its loop is in the exact form three.js unrolls.
    expect(added).toMatch(/#pragma unroll_loop_start\s+for \( int i = 0; i < NUM_HEMI_LIGHTS; i \+\+ \) \{[\s\S]+?\s\}\s+#pragma unroll_loop_end/);
  });
});
