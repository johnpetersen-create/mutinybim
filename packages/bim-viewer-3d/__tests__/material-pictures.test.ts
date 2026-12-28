/**
 * @jest-environment jsdom
 *
 * A material can name pictures by address. They go on only when all have come,
 * one picture is one upload however many materials wear it, and a scan is only
 * for a Realistic view, in the finish's own color.
 */
import * as THREE from "three";
import { materialRowProblems, type MaterialDef, type MaterialTextureMaps } from "@permitzip/bim-kernel";
import { setDeviceTierOverrideForTests } from "../src/device-profile";
import { picturesSettled } from "../src/material-pictures";
import { PaintTextures } from "../src/paint-textures";
import { buildPbrMaterial, clearPbrTextureCache } from "../src/pbr-textures";
import { clearProceduralTextureCache } from "../src/procedural-textures";
import { TuftMaterial, tuftOf } from "../src/tufts";

/** The one pixel color a picture is filled with, by address. */
const PIXELS: Record<string, readonly [number, number, number]> = {
  "/striped.webp": [255, 255, 255], // every other pixel black
  "/a-color.webp": [128, 64, 32], "/a-normal.webp": [128, 128, 255], "/a-rough.webp": [102, 102, 102],
};
const asked: string[] = [];
let answer: () => void = () => {};
let gate: Promise<void> = Promise.resolve();

class FakeImage {
  src = "";
  crossOrigin = "";
  width = 4;
  height = 4;
  async decode(): Promise<void> {
    asked.push(this.src);
    await gate;
    if (!PIXELS[this.src]) throw new Error("no such picture");
  }
}

function context(): unknown {
  let fill: readonly [number, number, number] = [0, 0, 0], striped = false;
  return new Proxy({}, {
    get: (_target, name) => {
      if (name === "createImageData") return (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) });
      if (name === "drawImage") return (image: FakeImage) => { fill = PIXELS[image.src] ?? fill; striped = image.src === "/striped.webp"; };
      if (name === "getImageData") return (_x: number, _y: number, w: number, h: number) => ({ data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (striped && i % 4 < 3 && Math.floor(i / 4) % 2 ? 0 : fill[i % 4] ?? 255)) });
      return () => undefined;
    },
    set: () => true,
  });
}

const SCAN: MaterialTextureMaps = { albedo: "/a-color.webp", normal: "/a-normal.webp", roughness: "/a-rough.webp", tileWidthMm: 3000, tileHeightMm: 750, scan: true };
const made: THREE.MeshStandardMaterial[] = [];
function build(textures: MaterialTextureMaps, { physical = true, color = 0x336699, changed, paintings }: { physical?: boolean; color?: number; changed?: () => void; paintings?: PaintTextures } = {}): THREE.MeshStandardMaterial {
  const matDef: MaterialDef = { id: "test.stone", name: "Stone", color: `#${color.toString(16).padStart(6, "0")}`, pattern: "stone", textures };
  const mat = buildPbrMaterial({ group: "wall", color, roughness: 0.6, metalness: 0, physical, matDef, ...(changed ? { onTextureLoaded: changed } : {}), ...(paintings ? { paintings } : {}) });
  made.push(mat);
  return mat;
}
const src = (texture: THREE.Texture | null) => (texture?.image as { src?: string } | undefined)?.src;
const drawn = (mat: THREE.MeshStandardMaterial) => mat.map?.image instanceof HTMLCanvasElement;

beforeEach(() => {
  asked.length = 0;
  gate = Promise.resolve();
  setDeviceTierOverrideForTests("standard");
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => context()) as unknown as HTMLCanvasElement["getContext"]);
  (globalThis as { Image: unknown }).Image = FakeImage;
});
afterEach(() => {
  for (const mat of made.splice(0)) mat.dispose();
  clearProceduralTextureCache();
  clearPbrTextureCache();
  setDeviceTierOverrideForTests(null);
  jest.restoreAllMocks();
});

it("shows the drawn pattern until every picture has come, then the scan at its real size", async () => {
  gate = new Promise((resolve) => { answer = resolve; });
  const changed = jest.fn();
  const mat = build(SCAN, { changed });
  expect(drawn(mat)).toBe(true);
  answer();
  await picturesSettled();
  expect([src(mat.map), src(mat.normalMap), src(mat.roughnessMap)]).toEqual(["/a-color.webp", "/a-normal.webp", "/a-rough.webp"]);
  expect(mat.map?.repeat.toArray()).toEqual([0.5, 2]);
  expect(changed).toHaveBeenCalledTimes(1);
});

it.each(["color", "relief", "roughness"] as const)("leaves a painted %s on when the scan under it comes, and when it can't be had", async (layer) => {
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  const paintings = new PaintTextures(undefined, jest.fn(), jest.fn());
  const paint = { [layer]: { width: 64, height: 64, marks: [{ kind: "rect", x: 0, y: 0, width: 32, height: 32, fill: "#ff0000" }] } };
  const on = { color: "map", relief: "normalMap", roughness: "roughnessMap" } as const;
  for (const gone of [false, true]) {
    const mat = build({ ...SCAN, ...(gone ? { [layer === "relief" ? "albedo" : "normal"]: "/unpainted.webp" } : {}), paint }, { paintings });
    const painted = mat[on[layer]], [shine, tint] = [mat.roughness, mat.color.getHex()], lost = jest.fn();
    expect(painted?.image).toBeInstanceOf(HTMLCanvasElement);
    painted?.addEventListener("dispose", lost);
    await picturesSettled();
    expect(mat[on[layer]]).toBe(painted);
    expect(lost).not.toHaveBeenCalled();
    if (layer === "color") expect(mat.color.getHex()).toBe(tint);
    if (layer === "roughness") expect(mat.roughness).toBe(shine);
    // The rest of the scan is on, or none of it.
    const other = layer === "relief" ? mat.map : mat.normalMap;
    expect(src(other)).toBe(gone ? undefined : layer === "relief" ? "/a-color.webp" : "/a-normal.webp");
  }
  paintings.dispose();
});

it("keeps the whole drawn pattern when one picture is missing", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  const mat = build({ ...SCAN, normal: "/gone.webp" });
  const before = [mat.map, mat.normalMap, mat.roughnessMap, mat.color.getHex()];
  await picturesSettled();
  expect(drawn(mat)).toBe(true);
  expect([mat.map, mat.normalMap, mat.roughnessMap, mat.color.getHex()]).toEqual(before);
  expect(warn).toHaveBeenCalledTimes(1);
});

it("doesn't ask for a scan in a Shaded view or on a constrained device, and still shows an author's own artwork there", async () => {
  expect(drawn(build(SCAN, { physical: false }))).toBe(true);
  setDeviceTierOverrideForTests("constrained");
  build(SCAN);
  await picturesSettled();
  expect(asked).toEqual([]);
  const art = build({ albedo: "/a-color.webp" }, { physical: false });
  await picturesSettled();
  expect(src(art.map)).toBe("/a-color.webp");
  expect(art.color.getHex()).toBe(0xffffff);
});

it("moves a scan to the finish's stated color and roughness", async () => {
  const mat = build(SCAN);
  await picturesSettled();
  const seen = new THREE.Color().setRGB(128 / 255, 64 / 255, 32 / 255, THREE.SRGBColorSpace).multiply(mat.color);
  expect(seen.getHex()).toBe(0x336699);
  expect(mat.userData.mapTint).toEqual(mat.color.toArray());
  expect(mat.roughness * (102 / 255)).toBeCloseTo(0.6);
});

it("averages a scan's light, not its stored numbers, as a view from afar does", async () => {
  const mat = build({ ...SCAN, albedo: "/striped.webp" }, { color: 0xbcbcbc }); // #bcbcbc gives off half of white's light
  await picturesSettled();
  expect(mat.color.r).toBeCloseTo(1, 1);
});

it("fetches and uploads one picture once for all that wear it, and lets go of it with the last", async () => {
  const one = build(SCAN), two = build({ ...SCAN, tileWidthMm: 1000 }, { color: 0xaa2211 });
  await picturesSettled();
  expect(asked).toHaveLength(3);
  expect(two.map?.source).toBe(one.map?.source);
  expect(two.map?.repeat.x).toBe(1.5);
  const sent = one.map!.source.version;
  build(SCAN);
  await picturesSettled();
  expect(one.map!.source.version).toBe(sent);
  const gone = jest.fn();
  one.map!.addEventListener("dispose", gone);
  for (const mat of made.splice(0)) mat.dispose();
  expect(gone).toHaveBeenCalledTimes(1);
  build(SCAN);
  await picturesSettled();
  expect(asked).toHaveLength(6);
});

it("leaves a material alone that was let go before its pictures came", async () => {
  gate = new Promise((resolve) => { answer = resolve; });
  const mat = build(SCAN);
  mat.dispose();
  answer();
  await picturesSettled();
  expect(src(mat.map)).toBeUndefined();
});

it("refuses a scan with no color picture", () => {
  const row = (textures: unknown) => materialRowProblems([{ id: "test.stone", name: "Stone", color: "#336699", pattern: "stone", textures } as MaterialDef]);
  expect(row(SCAN)).toEqual([]);
  expect(row({ scan: true }).join()).toContain("textures.scan");
  expect(row({ ...SCAN, scan: "yes" }).join()).toContain("textures.scan");
});

it("covers bodies with a cut-out of a tuft in a Realistic view, and leaves the material itself as it was", async () => {
  const tufts: MaterialTextureMaps = { albedo: "/a-color.webp", tileWidthMm: 400, tileHeightMm: 200, scan: true, tufts: { stem: "test.wood" } };
  const [mat, shaded] = [build(tufts), build(tufts, { physical: false })];
  await picturesSettled();
  const tuft = tuftOf(mat);
  expect(tuft).toMatchObject({ width: 0.4, height: 0.2, stem: "test.wood" });
  expect(tuft?.material).toBeInstanceOf(TuftMaterial);
  expect(src(tuft?.material.map ?? null)).toBe("/a-color.webp");
  expect(src(mat.map)).not.toBe("/a-color.webp");
  expect(tuftOf(shaded)).toBeUndefined();
  const gone = jest.fn();
  tuft?.material.addEventListener("dispose", gone);
  mat.dispose();
  expect(gone).toHaveBeenCalledTimes(1);
  setDeviceTierOverrideForTests("constrained");
  const small = build(tufts);
  await picturesSettled();
  expect(tuftOf(small)).toBeUndefined();
});

it("moves a scan to its own average color where the finish's is one for drawings", async () => {
  const mat = build({ ...SCAN, scanColor: "#804020" }, { color: 0x00ff00 });
  await picturesSettled();
  expect(mat.color.toArray().map((v) => Math.round(v * 100) / 100)).toEqual([1, 1, 1]);
});

it("says what is wrong with a material's tufts", () => {
  const wrong = (textures: MaterialTextureMaps) => materialRowProblems([{ id: "test.leaf", name: "Leaf", color: "#336633", textures }]);
  expect(wrong({ albedo: "/a-color.webp", tufts: {} })).toEqual([expect.stringContaining("textures.tufts needs scan")]);
  expect(wrong({ albedo: "/a-color.webp", scan: true, tufts: { stem: "" } })).toHaveLength(1);
  expect(wrong({ albedo: "/a-color.webp", scan: true, tufts: { stem: "test.wood" }, scanColor: "green", topped: "" })).toHaveLength(2);
  expect(wrong({ albedo: "/a-color.webp", scan: true, tufts: {}, scanColor: "#506030", topped: "test.blades" })).toEqual([]);
});
