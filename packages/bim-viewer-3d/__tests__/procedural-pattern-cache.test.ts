/**
 * @jest-environment jsdom
 *
 * A model can use more pattern and color combinations than the cache keeps.
 * Every surface being drawn holds on to its pattern (a released one is a 0 x 0
 * image, which draws solid black), and the ones nothing draws are released.
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { setDeviceTierOverrideForTests } from "../src/device-profile";
import { DEFAULT_ELEVATIONS } from "../src/native-geometry";
import { buildPbrMaterial, clearPbrTextureCache } from "../src/pbr-textures";
import { clearProceduralTextureCache } from "../src/procedural-textures";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";
import { KeptDraws } from "../src/kept-draws";

installFirstPartyAddOns();

/** jsdom has no 2D canvas. Only the canvas size matters here, so drawing on it does nothing. */
const context = new Proxy({}, {
  get: (_target, name) => name === "createImageData"
    ? (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) })
    : () => undefined,
  set: () => true,
});

const brick = (i: number) => 0x800000 + i * 0x000301;
const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;
function brickMaterial(i: number, physical = false, tileWidthMm?: number): THREE.MeshStandardMaterial {
  return buildPbrMaterial({
    group: "wall", color: brick(i), roughness: 0.8, metalness: 0, physical,
    matDef: { id: `test.brick_${i}`, name: `Brick ${i}`, color: hex(brick(i)), pattern: "brick", ...(tileWidthMm ? { textures: { tileWidthMm } } : {}) },
  });
}
const bricks = (count: number, physical = false) => Array.from({ length: count }, (_, i) => brickMaterial(i, physical));
const image = (texture: THREE.Texture | null) => (texture?.image as HTMLCanvasElement | undefined)?.width;
/** Which materials have a pattern image that is missing or empty. */
const blank = (materials: readonly THREE.MeshStandardMaterial[], relief: "bumpMap" | "normalMap" = "bumpMap") =>
  materials.flatMap((m, i) => (image(m.map) && image(m[relief]) ? [] : [i]));

beforeEach(() => {
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => context) as unknown as HTMLCanvasElement["getContext"]);
});
afterEach(() => {
  clearProceduralTextureCache();
  clearPbrTextureCache();
  setDeviceTierOverrideForTests(null);
});

it.each([["constrained", 40], ["standard", 70], ["workstation", 70]] as const)("keeps every pattern being drawn on a %s device, %i colors at once", (tier, count) => {
  setDeviceTierOverrideForTests(tier);
  const live = bricks(count);
  expect(blank(live)).toEqual([]);
  for (const m of live) m.dispose();
});

it("releases unused patterns past the limit, oldest first, and keeps the rest for reuse", () => {
  setDeviceTierOverrideForTests("constrained");
  const live = bricks(40);
  const released = jest.fn();
  live[0]!.map!.addEventListener("dispose", released);
  for (const m of live) m.dispose();
  expect(blank(live)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(released).toHaveBeenCalledTimes(1);
  // One of the 32 kept is reused. A released one is drawn anew.
  const again = brickMaterial(20), anew = brickMaterial(0);
  expect(again.map).toBe(live[20]!.map);
  expect(blank([again, anew])).toEqual([]);
  // Unused patterns make room for new ones, whatever the session has opened.
  for (let i = 100; i < 200; i++) brickMaterial(i).dispose();
  expect(blank(live)).toHaveLength(39);
  expect(blank([again, anew])).toEqual([]);
  again.dispose();
  anew.dispose();
  clearProceduralTextureCache();
  expect(blank(live)).toHaveLength(40);
});

it("keeps a shared pattern until the last material that draws with it is disposed", () => {
  setDeviceTierOverrideForTests("constrained");
  const first = brickMaterial(0), second = brickMaterial(0), tiled = brickMaterial(0, false, 600);
  expect(second.map).toBe(first.map);
  expect(tiled.map!.image).toBe(first.map!.image);
  first.dispose();
  first.dispose();
  second.dispose();
  const others = Array.from({ length: 40 }, (_, i) => brickMaterial(i + 1));
  expect(blank([tiled, ...others])).toEqual([]);
  const copyReleased = jest.fn();
  tiled.map!.addEventListener("dispose", copyReleased);
  tiled.dispose();
  expect(copyReleased).toHaveBeenCalledTimes(1);
  expect(blank([tiled])).toEqual([0]);
  expect(blank(others)).toEqual([]);
  for (const m of others) m.dispose();
});

it("keeps every pattern being drawn after the device turns out to be constrained", () => {
  setDeviceTierOverrideForTests("workstation");
  const before = bricks(40);
  setDeviceTierOverrideForTests("constrained");
  const after = bricks(40);
  expect(blank([...before, ...after])).toEqual([]);
  for (const m of before) m.dispose();
  expect(blank(before)).toHaveLength(40);
  expect(blank(after)).toEqual([]);
  for (const m of after) m.dispose();
});

it("keeps every pattern in the realistic view, past its own limit too", () => {
  setDeviceTierOverrideForTests("constrained");
  const live = bricks(100, true);
  expect(blank(live, "normalMap")).toEqual([]);
  for (const m of live) m.dispose();
}, 60_000);

describe("in the viewer", () => {
  const COUNT = 40;
  const recolor = (i: number, color: string): Command =>
    ({ type: "save_catalog_entry", entry: { type: "material", id: `project.brick_${i}`, name: `Brick ${i}`, category: "masonry", color, roughness: 0.8, pattern: "brick" } }) as unknown as Command;

  /** A row of plain walls, each its own brick color. */
  function brickWalls() {
    const m = twoLevels("brick-colors");
    for (let i = 0; i < COUNT; i++) {
      m.ok(recolor(i, hex(brick(i))));
      m.ok({
        type: "create_element", elementId: `w${i}`, kind: "wall", levelId: "L1",
        placement: { kind: "line", start: { x: 2000 * i, y: 0 }, end: { x: 2000 * i, y: 1000 } },
        size: { thicknessMm: 100, heightMm: 2400 }, values: { "material.id": `project.brick_${i}` },
      });
    }
    return m;
  }

  /** The real authored draw and materials, without a WebGL context. */
  function viewer() {
    const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
    const nativeRoot = new THREE.Group();
    const materials = new Map<string, { material: THREE.MeshStandardMaterial }>();
    const noop = () => undefined;
    Object.assign(view, {
      nativeRoot, materials, authoredDraw: 0, selectedRoot: new THREE.Group(), groupRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), mode: "3d", visualStyle: "shaded",
      nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(), keptDraws: new KeptDraws(), solidsById: new Map(),
      palette: new ViewerPalette(), referencePickRoot: new THREE.Group(), elevations: DEFAULT_ELEVATIONS, hiddenGroups: new Set(), hiddenElements: new Set(), fragments: { update: noop },
      markPlanFootprintsStale: noop, drawHighlight: noop, drawPlanSymbols: noop, drawCadUnderlays: noop, invalidateShadows: noop, refreshOrbitFallback: noop,
    });
    const draw = (model: ModelState) => {
      view.setAuthored(model);
      return nativeRoot.children.map((o) => (o as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material);
    };
    return { draw, materials };
  }

  it("draws every wall with its pattern, and lets go of the old colors as they change", () => {
    setDeviceTierOverrideForTests("constrained");
    const m = brickWalls();
    const { draw, materials } = viewer();
    const first = draw(m.head);
    expect(new Set(first).size).toBe(COUNT);
    expect(blank(first)).toEqual([]);
    // Try thirty colors on one wall, as when choosing one.
    let drawn = first;
    const tried: THREE.MeshStandardMaterial[] = [];
    for (let i = 0; i < 30; i++) {
      m.ok(recolor(0, hex(0x2040a0 + i)));
      drawn = draw(m.head);
      tried.push(...drawn.filter((d) => !first.includes(d)));
      expect(blank(drawn)).toEqual([]);
    }
    expect(new Set(tried).size).toBe(30);
    expect(blank(tried)).toHaveLength(29);
    expect(materials.size).toBe(COUNT);
    // Nothing left to draw: the cache is back to its limit.
    draw(twoLevels("empty").head);
    expect(materials.size).toBe(0);
    expect([...new Set([...first, ...tried])].filter((d) => image(d.map))).toHaveLength(32);
  });
});
