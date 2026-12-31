/**
 * @jest-environment node
 *
 * Paintings in 3D: they lie upright on the side they name, stay on a body
 * however its joints and mount move it, and cost one texture however many
 * parts wear them.
 */
import * as THREE from "three";
import { exampleFoldingLeaves, paintPart, partTypeDefinitionSchema, setPartMeshProvider, type MaterialDef, type MaterialTextureMaps, type Painting, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { sha384Digest } from "../../bim-kernel/src/authorship/sha384";
import { partMaterialMeshes } from "../../bim-kernel/src/part-model/engine";
import { budgetsForTier, updateDeviceGpuProfile } from "../src/device-profile";
import { DrawMeshes } from "../src/draw-meshes";
import { partTypeMeshes } from "../src/native-geometry";
import { paintedGeometry } from "../src/paint-geometry";
import { PaintTextures } from "../src/paint-textures";
import { laidUVs, layingKey, paintUVs, type PaintSurface } from "../src/paint-uvs";
import { buildPbrMaterial } from "../src/pbr-textures";
import { Wardrobe } from "../src/walk-avatars";

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

const square: Painting = { width: 64, height: 64, marks: [{ kind: "rect", x: 0, y: 0, width: 32, height: 32, fill: "#ff0000" }] };
const once: MaterialTextureMaps = { paint: { color: square }, fit: "once" };

/** A box from the origin, in the part's frame, wound outwards. */
function box(x: number, y: number, z: number): PaintSurface {
  const positions = Float32Array.from([0, 0, 0, x, 0, 0, x, y, 0, 0, y, 0, 0, 0, z, x, 0, z, x, y, z, 0, y, z]);
  const indices = Uint32Array.from([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 1, 2, 6, 1, 6, 5, 3, 0, 4, 3, 4, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6]);
  return { positions, indices };
}

/** Where the painting's (u, v) lands at each corner of the triangles that face `normal`, keyed by the point. */
function cornersFacing(surface: PaintSurface, uvs: Float32Array, normal: readonly [number, number, number]): Map<string, readonly [number, number]> {
  const at = (i: number) => new THREE.Vector3().fromArray(surface.positions, (surface.indices[i] ?? 0) * 3);
  const out = new Map<string, readonly [number, number]>();
  for (let t = 0; t < surface.indices.length; t += 3) {
    const n = at(t + 1).sub(at(t)).cross(at(t + 2).sub(at(t))).normalize();
    if (n.dot(new THREE.Vector3(...normal)) < 0.99) continue;
    for (let k = 0; k < 3; k++) out.set(at(t + k).toArray().join(), [uvs[(t + k) * 2] ?? NaN, uvs[(t + k) * 2 + 1] ?? NaN]);
  }
  return out;
}

describe("how a painting lies", () => {
  const b = box(1000, 600, 300);

  it("fits each side once, upright and never mirrored, as someone looking at that side sees it", () => {
    const uvs = paintUVs([b], once);
    // [side, its normal, the point at the lower left as seen, the point at the upper right].
    const sides = [
      [[1, 0, 0], "1000,0,0", "1000,600,300"], [[-1, 0, 0], "0,600,0", "0,0,300"],
      [[0, 1, 0], "1000,600,0", "0,600,300"], [[0, -1, 0], "0,0,0", "1000,0,300"],
      [[0, 0, 1], "1000,0,300", "0,600,300"], [[0, 0, -1], "0,0,0", "1000,600,0"],
    ] as const;
    for (const [normal, low, high] of sides) {
      const corners = cornersFacing(b, uvs, normal);
      const near = (corner: string) => corners.get(corner)?.map((v) => Math.round(v * 1e6) / 1e6);
      expect([normal, near(low), near(high)]).toEqual([normal, [0, 0], [1, 1]]);
    }
  });

  it("stays off the sides it isn't named for", () => {
    const uvs = paintUVs([b], { ...once, faces: ["top"] });
    expect([...cornersFacing(b, uvs, [0, 0, 1]).values()].flat().every((v) => v >= 0 && v <= 1)).toBe(true);
    expect([...cornersFacing(b, uvs, [1, 0, 0]).values()].flat().every((v) => v === -1)).toBe(true);
  });

  it("repeats at its real size", () => {
    const top = cornersFacing(b, paintUVs([b], {}), [0, 0, 1]);
    const [u0 = 0, v0 = 0] = top.get("1000,0,300") ?? [];
    const [u1 = 0, v1 = 0] = top.get("0,600,300") ?? [];
    expect(u1 - u0).toBeCloseTo(600 / 1500);
    expect(v1 - v0).toBeCloseTo(1000 / 1500);
  });

  it("is worked out once for a shape, however often it is drawn", () => {
    expect(laidUVs([b], once)).toBe(laidUVs([b], { ...once, normalScale: 2 }));
    expect(laidUVs([b], once)).not.toBe(laidUVs([b], { ...once, faces: ["top"] }));
  });

  it("lays a replacement panel afresh even when the first panel and triangle counts stay put", () => {
    const left = box(200, 400, 12);
    const old = box(240, 350, 12);
    const wider = box(520, 350, 12);
    const tile: MaterialTextureMaps = { paint: { color: square } };
    const before = laidUVs([left, old], tile);
    const after = laidUVs([left, wider], tile);
    expect(after).not.toEqual(before);
    expect(after).toEqual(paintUVs([left, wider], tile));
    expect(laidUVs([left, wider], tile)).toBe(after);
  });

  it("respects a change of triangle order on the same points", () => {
    const reordered = { ...b, indices: Uint32Array.from([...b.indices.slice(3), ...b.indices.slice(0, 3)]) };
    laidUVs([b], once);
    expect(laidUVs([reordered], once)).toEqual(paintUVs([reordered], once));
  });

  it("leaves a surface that brings its own u and v alone", () => {
    for (const [name, textures] of [["uv", { paint: { color: square } }], ["uv1", once]] as const) {
      const geometry = new THREE.BoxGeometry(1, 1, 1);
      geometry.deleteAttribute("uv");
      const own = new THREE.BufferAttribute(new Float32Array(48), 2);
      geometry.setAttribute(name, own);
      expect(paintedGeometry(geometry, textures).getAttribute(name)).toBe(own);
    }
  });

  it("keeps an unpainted shape as it is", () => {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    expect(paintedGeometry(geometry, { tileWidthMm: 5 })).toBe(geometry);
  });

  it("shares a shape between parts painted alike, not between ones painted another way", () => {
    const meshes = new DrawMeshes();
    const build = () => new THREE.BufferGeometry();
    const plain = meshes.body(b, build);
    const painted = meshes.body(b, build, layingKey(once));
    expect(painted).not.toBe(plain);
    expect(meshes.body(b, build, layingKey(once))).toBe(painted);
  });
});

describe("a painted part", () => {
  const leaves = exampleFoldingLeaves();
  const painted = (): PartTypeDefinition => partTypeDefinitionSchema.parse(paintPart(leaves, { id: "part.sign", name: "Sign", color: "#ffffff", textures: { paint: { color: square }, fit: "once", faces: ["front"] } }));

  it("wears it in the same place on every body whatever its joints do", () => {
    const def = painted();
    const at = (fold: number) => partMaterialMeshes(def, { fold_q: fold }).map(({ mesh, drawn }) => ({ mesh, uvs: laidUVs(drawn, once) }));
    const [shut] = at(0);
    const [open] = at(0.8);
    if (!shut || !open) throw new Error("nothing was drawn");
    expect(open.mesh.positions).not.toEqual(shut.mesh.positions);
    expect(open.uvs.length).toBe(open.mesh.indices.length * 2);
    expect(open.uvs).toEqual(shut.uvs);
  });

  it("is worn with it, by the same path as any avatar", () => {
    const def: PartTypeDefinition = { ...painted(), behaviors: [{ kind: "avatar" }] };
    const material = new THREE.MeshStandardMaterial();
    const wardrobe = new Wardrobe({ definition: () => def, types: () => [], meshes: (d) => partTypeMeshes(d, "m"), skins: () => [], material: () => material, textures: (mesh) => mesh.finish?.textures });
    wardrobe.claim(def);
    wardrobe.step(() => true);
    const figure = wardrobe.figure(def);
    const worn: THREE.Mesh[] = [];
    figure?.root.traverse((o) => { if (o instanceof THREE.Mesh) worn.push(o); });
    expect(worn.length).toBeGreaterThan(1);
    for (const { geometry } of worn) {
      expect(geometry.getAttribute("uv1").count).toBe(geometry.getAttribute("position").count);
      expect(Math.max(...geometry.getAttribute("uv1").array)).toBeCloseTo(1);
    }
  });
});

describe("paintings as textures", () => {
  /** A canvas that keeps what was asked of it. */
  function fakeCanvas() {
    const asked: string[] = [];
    const context = new Proxy({}, {
      get: (_target, name) => {
        if (name === "getImageData") return (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) });
        if (name === "createImageData") return (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
        return (...args: unknown[]) => { asked.push(`${String(name)}(${args.filter((a) => typeof a === "number").join()})`); };
      },
      set: () => true,
    });
    return { width: 0, height: 0, asked, getContext: () => context };
  }
  let made: ReturnType<typeof fakeCanvas>[] = [];
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  beforeEach(() => {
    made = [];
    Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => { const canvas = fakeCanvas(); made.push(canvas); return canvas; } } });
  });
  afterEach(() => {
    if (before) Object.defineProperty(globalThis, "document", before);
    else Reflect.deleteProperty(globalThis, "document");
  });

  it("turns a ring's marks evenly round its point", () => {
    const paintings = new PaintTextures(undefined, jest.fn(), jest.fn());
    build(paintings, { ...flag, textures: { paint: { color: { ...square, marks: [{ kind: "ring", x: 32, y: 32, count: 4, marks: [{ kind: "ellipse", x: 32, y: 8, rx: 4, ry: 4 }] }] } } } });
    const turns = (made[0]?.asked ?? []).filter((a) => a.startsWith("rotate(")).map((a) => Number(a.slice(7, -1)) / Math.PI);
    expect(turns).toEqual([0, 0.5, 1, 1.5]);
  });

  const flag: MaterialDef = { id: "project.flag", name: "Flag", color: "#ffffff", textures: { paint: { color: square } } };
  const build = (paintings: PaintTextures, matDef: MaterialDef) => buildPbrMaterial({ group: "furnishing", color: 0xffffff, roughness: 0.5, metalness: 0, matDef, materialId: matDef.id, physical: true, paintings });

  it("draws a painting once for all who wear it, and lets it go with the last", () => {
    const paintings = new PaintTextures(undefined, jest.fn(), jest.fn());
    const materials = Array.from({ length: 1000 }, (_, i) => build(paintings, { ...structuredClone(flag), id: `project.flag_${i}` }));
    expect(made).toHaveLength(1);
    expect(new Set(materials.map((m) => m.map)).size).toBe(1);
    expect(paintings.pixels).toBe(64 * 64);
    for (const m of materials) m.dispose();
    expect(paintings.pixels).toBe(0);
  });

  it("draws the next ones smaller when a scene holds many, so memory has a bound", () => {
    const paintings = new PaintTextures(undefined, jest.fn(), jest.fn());
    const limit = budgetsForTier("workstation").viewer3dPaintPixelsMax;
    for (let i = 0; i < 200; i++) build(paintings, { ...flag, color: `#0000${i.toString(16).padStart(2, "0")}`, textures: { paint: { color: { ...square, width: 2048, height: 2048 } } } });
    expect(paintings.pixels).toBeLessThan(limit * 1.2);
  });

  it.each([["constrained", 4096], ["standard", 8192]] as const)("holds four different figures whole on a %s machine, and two of the same as one", async (tier, maxTextureSize) => {
    const heap = Object.getOwnPropertyDescriptor(performance, "memory");
    Object.defineProperty(performance, "memory", { configurable: true, value: { jsHeapSizeLimit: 3 * 1024 ** 3 } });
    try {
      expect(updateDeviceGpuProfile({ maxTextureSize }).tier).toBe(tier);
      const paintings = new PaintTextures(undefined, jest.fn(), jest.fn());
      const surface = (who: string, sides: readonly (readonly [number, number])[], cutout?: number) => {
        const [color, normal, shine] = sides.map(([width, height]): Painting => ({ width, height, marks: [{ kind: "picture", picture: { fileId: who, contentHash: `${who}${width}` }, x: 0, y: 0, width, height }] }));
        if (!color) throw new Error("A surface needs a color.");
        return build(paintings, { ...flag, color: "#ffffff", textures: { paint: { color, ...(normal ? { normal } : {}), ...(shine ? { shine } : {}) }, fit: "wrap", ...(cutout ? { cutout } : {}) } });
      };
      const person = (who: string, hair: boolean, helmet: boolean) => [
        surface(`${who}-body`, [[2048, 2048], [2048, 2048], [512, 512]]), surface(`${who}-head`, [[2048, 2048], [1024, 1024], [512, 512]]),
        ...(hair ? [surface(`${who}-hair`, [[1024, 1024]], 0.5)] : []), ...(helmet ? [surface(`${who}-helmet`, [[1024, 512], [512, 256], [512, 256]])] : []),
      ];
      const crowd = [person("a", true, false), person("b", true, false), person("c", false, false), person("d", false, true)];
      const { viewer3dPaintPixelsMax } = budgetsForTier(tier);
      expect(paintings.pixels).toBeLessThanOrEqual(viewer3dPaintPixelsMax);
      // Whoever came last is drawn as finely as whoever came first.
      const side = tier === "standard" ? 2048 : 1024;
      const drawn = (m?: THREE.MeshStandardMaterial) => [m?.map, m?.normalMap].map((t) => { const image: unknown = t?.image; return image && typeof image === "object" && "width" in image ? image.width : null; });
      for (const one of crowd) expect(drawn(one[1])).toEqual([side, tier === "standard" ? 1024 : 512]);
      const before = paintings.pixels;
      person("a", true, false);
      expect(paintings.pixels).toBe(before);
      // Nothing is drawn after the test.
      paintings.dispose();
      await settle();
    } finally {
      if (heap) Object.defineProperty(performance, "memory", heap);
      else Reflect.deleteProperty(performance, "memory");
      updateDeviceGpuProfile({});
    }
  });

  it("wears the pictures another program exports: bumps, one for what shines, and an outline to be cut to", () => {
    const paintings = new PaintTextures(undefined, jest.fn(), jest.fn());
    const paint = { color: square, normal: square, shine: square };
    const worn = build(paintings, { ...flag, roughness: 0.6, metalness: 0.9, textures: { paint, fit: "wrap", normalScale: 0.5, cutout: 0.35 } });
    expect(worn.normalMap?.colorSpace).toBe(THREE.NoColorSpace);
    expect(worn.normalScale.toArray()).toEqual([0.5, 0.5]);
    // One texture for both, read in different channels, each times the material's own.
    expect(worn.roughnessMap).toBe(worn.metalnessMap);
    expect([worn.roughness, worn.metalness]).toEqual([0.6, 0.9]);
    expect([worn.alphaTest, worn.alphaToCoverage, worn.transparent, worn.alphaMap === null]).toEqual([0.35, true, false, false]);
    // An edge that covers part of a pixel leaves the picture as solid as it was.
    expect([worn.blending, worn.blendSrc, worn.blendDst, worn.blendSrcAlpha, worn.blendDstAlpha]).toEqual([THREE.CustomBlending, THREE.OneFactor, THREE.ZeroFactor, THREE.OneFactor, THREE.OneMinusSrcAlphaFactor]);
    // The outline brings its own smaller sizes, so thin strands stay from afar.
    expect([worn.alphaMap?.mipmaps?.length, worn.map?.mipmaps?.length]).toEqual([7, 0]);
    // A surface with its own picture coordinates may use the picture over again.
    for (const map of [worn.map, worn.normalMap, worn.roughnessMap, worn.alphaMap]) expect([map?.wrapS, map?.channel, map?.repeat.x]).toEqual([THREE.RepeatWrapping, 1, 1]);
    expect(paintings.pixels).toBe(4 * 64 * 64);
    worn.dispose();
    expect(paintings.pixels).toBe(0);
  });

  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 9, 0, 0, 0, 9]);
  const photo = (contentHash: string): MaterialDef => ({ ...flag, textures: { paint: { color: { ...square, marks: [...square.marks, { kind: "picture", picture: { fileId: "f", contentHash }, x: 0, y: 0, width: 9, height: 9 }] } } } });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const later = setTimeout;
  /** Wait for it to happen, in real time even while a test's clock stands still. The check after says what is wrong if it never does. */
  const until = async (happened: () => boolean) => { for (let i = 0; i < 500 && !happened(); i++) await new Promise((resolve) => { later(resolve, 10); }); };

  it("lets a material go once, however often it is disposed, so the others keep what they share", () => {
    const paintings = new PaintTextures(undefined, jest.fn(), jest.fn());
    const [first, second] = [build(paintings, flag), build(paintings, flag)];
    const shared = second.map;
    const gone = jest.fn();
    shared?.addEventListener("dispose", gone);
    first.dispose();
    first.dispose();
    expect(gone).not.toHaveBeenCalled();
    expect(paintings.pixels).toBeGreaterThan(0);
    const third = build(paintings, flag);
    expect(third.map).toBe(shared);
    second.dispose();
    third.dispose();
    third.dispose();
    expect(gone).toHaveBeenCalledTimes(1);
    expect(paintings.pixels).toBe(0);
  });

  it("asks for a picture once, says once why it can't be had, and shows the other marks", async () => {
    const read = jest.fn(async () => { throw new Error("You don't have access to this file"); });
    const problem = jest.fn();
    const paintings = new PaintTextures(read, jest.fn(), problem);
    const def = photo(`sha384:${"0".repeat(96)}`);
    build(paintings, def);
    build(paintings, { ...def, color: "#123456" });
    await until(() => problem.mock.calls.length > 0);
    build(paintings, { ...def, color: "#654321" });
    await until(() => read.mock.calls.length > 1);
    await settle();
    // The two that waited together share one try. The one made later asks again, once, and nobody is told twice.
    expect(read).toHaveBeenCalledTimes(2);
    expect(problem).toHaveBeenCalledTimes(1);
    expect(problem.mock.calls[0]?.[1]).toBe("You don't have access to this file");
    expect(made[0]?.asked).toContain("roundRect(-16,-16,32,32,0)");
  });

  /** Stands in for the browser's decoder, and counts the pictures unpacked and not yet closed. */
  function decoder(release?: Promise<void>) {
    const sizes: (readonly [number, number] | null)[] = [];
    const now = { open: 0, most: 0, closed: 0 };
    Object.defineProperty(globalThis, "createImageBitmap", {
      configurable: true,
      value: async (_file: Blob, how: { resizeWidth?: number; resizeHeight?: number } = {}) => {
        sizes.push(how.resizeWidth === undefined || how.resizeHeight === undefined ? null : [how.resizeWidth, how.resizeHeight]);
        now.most = Math.max(now.most, ++now.open);
        await settle();
        if (release) await release;
        return { close: () => { now.open--; now.closed++; } };
      },
    });
    return { sizes, now };
  }
  afterEach(() => { Reflect.deleteProperty(globalThis, "createImageBitmap"); });
  const drewPicture = () => made.filter((canvas) => canvas.asked.some((a) => a.startsWith("drawImage"))).length;

  it("gets a picture back after a break in the connection, when a painting that shows it is next made", async () => {
    decoder();
    const read = jest.fn(async () => bytes);
    read.mockRejectedValueOnce(new Error("The connection was lost"));
    const problem = jest.fn();
    const paintings = new PaintTextures(read, jest.fn(), problem);
    const def = photo(sha384Digest(bytes));
    build(paintings, def).dispose();
    build(paintings, def);
    await until(() => problem.mock.calls.length > 0);
    await settle();
    expect(drewPicture()).toBe(0);
    build(paintings, { ...def, color: "#123456" });
    await until(() => drewPicture() > 0);
    expect(drewPicture()).toBe(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(problem).toHaveBeenCalledTimes(1);
  });

  it("reads few pictures at a time, unpacks each no larger than it is drawn, and holds none once it is on the sheet", async () => {
    // The four reads can finish at different times. Keep the first bitmaps open
    // until every slot has reached the decoder, regardless of digest speed.
    const release = Promise.withResolvers<void>();
    const { sizes, now } = decoder(release.promise);
    const reading = { open: 0, most: 0 };
    const files = Array.from({ length: 24 }, (_, i) => { const file = bytes.slice(); file[31] = i; new DataView(file.buffer).setUint32(16, 4096); new DataView(file.buffer).setUint32(20, 4096); return file; });
    const paintings = new PaintTextures(async ({ fileId }) => {
      reading.most = Math.max(reading.most, ++reading.open);
      await settle();
      reading.open--;
      return files[Number(fileId)] ?? bytes;
    }, jest.fn(), jest.fn());
    // Twelve paintings of two pictures each: a thumbnail, and one larger than the file.
    for (let i = 0; i < 12; i++) {
      const mark = (n: number, side: number) => ({ kind: "picture" as const, picture: { fileId: String(n), contentHash: sha384Digest(files[n] ?? bytes) }, x: 0, y: 0, width: side, height: side });
      build(paintings, { ...flag, textures: { paint: { color: { ...square, marks: [mark(i * 2, 40), mark(i * 2 + 1, 8000)] } } } });
    }
    try {
      await until(() => now.open >= 4);
      expect(now.open).toBe(4);
    } finally {
      release.resolve();
    }
    await until(() => now.closed >= 24);
    expect(now).toEqual({ open: 0, most: 4, closed: 24 });
    expect(reading.most).toBeLessThanOrEqual(4);
    expect(sizes.filter((s) => s?.[0] === 40 && s[1] === 40)).toHaveLength(12);
    expect(sizes.filter((s) => s === null)).toHaveLength(12);
  });

  it("gives a picture that never comes a limited wait, stops asking for it, and draws the paintings behind it", async () => {
    decoder();
    jest.useFakeTimers({ doNotFake: ["setImmediate", "queueMicrotask", "nextTick"] });
    try {
      const stopped: boolean[] = [];
      const problem = jest.fn();
      // Four that never answer take every place there is.
      const paintings = new PaintTextures(({ fileId }, signal) => fileId === "good" ? Promise.resolve(bytes) : new Promise(() => signal.addEventListener("abort", () => stopped.push(true))), jest.fn(), problem);
      const showing = (fileId: string) => ({ ...flag, textures: { paint: { color: { ...square, marks: [{ kind: "picture" as const, picture: { fileId, contentHash: sha384Digest(bytes) }, x: 0, y: 0, width: 40, height: 40 }] } } } });
      for (let i = 0; i < 4; i++) build(paintings, showing(`stuck ${i}`));
      build(paintings, showing("good"));
      await jest.advanceTimersByTimeAsync(29_000);
      await new Promise((resolve) => { later(resolve, 50); });
      expect(drewPicture()).toBe(0);
      await jest.advanceTimersByTimeAsync(1_000);
      // The clock moves only for the stand-in decoder, which takes 20 ms of it. The file's digest takes real time.
      for (let i = 0; i < 500 && drewPicture() === 0; i++) { await jest.advanceTimersByTimeAsync(20); await new Promise((resolve) => { later(resolve, 10); }); }
      expect(drewPicture()).toBe(1);
      expect(stopped).toHaveLength(4);
      expect(problem.mock.calls.map((call) => call[1])).toEqual(Array(4).fill("it took longer than 30 seconds to come"));
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it("holds nothing after it is disposed, whoever lets go later", () => {
    const paintings = new PaintTextures(undefined, jest.fn(), jest.fn());
    const worn = build(paintings, flag);
    paintings.dispose();
    worn.dispose();
    expect(paintings.pixels).toBe(0);
  });

  it("refuses a file that isn't the one the painting pins, and draws the one that is", async () => {
    const { now } = decoder();
    const problem = jest.fn();
    const changed = jest.fn();
    const paintings = new PaintTextures(async () => bytes, changed, problem);
    build(paintings, photo(`sha384:${"0".repeat(96)}`));
    await until(() => problem.mock.calls.length > 0);
    expect(problem.mock.calls[0]?.[1]).toMatch(/digest differs/);
    const read = jest.fn(async () => bytes);
    const good = new PaintTextures(read, changed, problem);
    build(good, photo(sha384Digest(bytes)));
    build(good, { ...photo(sha384Digest(bytes)), color: "#123456" });
    await until(() => drewPicture() >= 2 && now.closed >= 2);
    expect(problem).toHaveBeenCalledTimes(1);
    expect(drewPicture()).toBe(2);
    expect(read).toHaveBeenCalledTimes(1);
    expect(now).toMatchObject({ open: 0, closed: 2 });
  });
});
