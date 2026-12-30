/**
 * @jest-environment jsdom
 *
 * A building opens before its finishes' patterns are painted: each surface
 * shows its plain colour until a worker has painted its pattern.
 */
import * as THREE from "three";
import { paintPatternsWith, patternsPainted } from "../src/pattern-painter";
import { paintPattern, patternRelief, synthesizePatternBuffers, type PatternJob } from "../src/pattern-synthesis";
import { buildPbrMaterial, clearPbrTextureCache } from "../src/pbr-textures";

/** What was put on each canvas last. jsdom draws nothing itself. */
const drawn = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
function context(this: HTMLCanvasElement) {
  return {
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: ({ data }: { data: Uint8ClampedArray }) => void drawn.set(this, data),
  };
}

class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  readonly jobs: { id: number; job: PatternJob }[] = [];
  readonly terminate = jest.fn();
  postMessage(data: { id: number; job: PatternJob }) { this.jobs.push(data); }
  /** Paint the oldest pattern still owed. */
  paint() {
    const { id, job } = this.jobs.shift()!;
    this.onmessage?.({ data: { id, painted: paintPattern(job) } });
  }
}
let workers: FakeWorker[];
const withWorker = () => paintPatternsWith(() => { const made = new FakeWorker(); workers.push(made); return made as unknown as Worker; });

const brick = (onTextureLoaded?: () => void, tileWidthMm?: number) => buildPbrMaterial({
  group: "wall", color: 0x8f5446, roughness: 0.8, metalness: 0, physical: true, ...(onTextureLoaded ? { onTextureLoaded } : {}),
  matDef: { id: "test.brick", name: "Brick", color: "#8f5446", pattern: "brick", ...(tileWidthMm ? { textures: { tileWidthMm } } : {}) },
});
const canvasOf = (texture: THREE.Texture | null) => texture!.image as HTMLCanvasElement;
const maps = (m: THREE.MeshStandardMaterial) => [m.map, m.normalMap, m.roughnessMap];

beforeEach(() => {
  workers = [];
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(context as unknown as HTMLCanvasElement["getContext"]);
});
afterEach(() => {
  paintPatternsWith(null);
  clearPbrTextureCache();
  jest.restoreAllMocks();
});

it("shows the plain colour at once, and the pattern when the worker has painted it, without a new shader", async () => {
  withWorker();
  const redraw = jest.fn();
  const wall = brick(redraw), tiled = brick(redraw, 600);
  expect(maps(wall).map((m) => canvasOf(m).width)).toEqual([1, 1, 1]);
  expect([...drawn.get(canvasOf(wall.map))!]).toEqual([0x8f, 0x54, 0x46, 255]);
  // One pattern, however many surfaces repeat it at their own size.
  expect(workers[0]!.jobs).toHaveLength(1);
  const before = maps(wall), versions = [...maps(wall), ...maps(tiled)].map((m) => m!.version), shader = wall.version;
  const gone = jest.fn();
  for (const m of [...maps(wall), ...maps(tiled)]) m!.addEventListener("dispose", gone);
  let ready = false;
  const still = patternsPainted().then(() => { ready = true; });
  await Promise.resolve();
  expect(ready).toBe(false);

  workers[0]!.paint();
  await still;
  expect(maps(wall).map((m) => canvasOf(m).width)).toEqual([512, 512, 512]);
  expect(maps(wall).every((m, i) => m === before[i])).toBe(true);
  expect(wall.version).toBe(shader);
  // The graphics card has each at its old size: every texture is sent anew, the tiled copies too.
  expect(gone).toHaveBeenCalledTimes(6);
  expect([...maps(wall), ...maps(tiled)].map((m, i) => m!.version > versions[i]!)).toEqual(Array(6).fill(true));
  expect(redraw).toHaveBeenCalledTimes(2);
  expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);
});

it("paints on the page at once where nothing serves the worker", () => {
  const wall = brick();
  expect(maps(wall).map((m) => canvasOf(m).width)).toEqual([512, 512, 512]);
});

it("paints on the page what a broken worker still owes, and everything after", async () => {
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  withWorker();
  const wall = brick();
  const still = patternsPainted();
  workers[0]!.onerror?.({ message: "not found", preventDefault: () => undefined });
  await still;
  expect(canvasOf(wall.map).width).toBe(512);
  clearPbrTextureCache();
  expect(canvasOf(brick().map).width).toBe(512);
  expect(workers).toHaveLength(1);
});

it("paints on the page what a worker that hangs still owes, but gives a slow one time for each pattern", async () => {
  jest.useFakeTimers();
  try {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    withWorker();
    const wall = brick();
    const floor = buildPbrMaterial({ group: "slab", color: 0x7a5a3c, roughness: 0.8, metalness: 0, physical: true, matDef: { id: "test.wood", name: "Wood", color: "#7a5a3c", pattern: "wood" } });
    const widths = () => [wall, floor].map(({ map }) => canvasOf(map).width);
    let ready = false;
    const still = patternsPainted().then(() => { ready = true; });
    jest.advanceTimersByTime(19_000);
    expect(widths()).toEqual([1, 1]);
    workers[0]!.paint();
    jest.advanceTimersByTime(14_000);
    expect(widths()).toEqual([512, 1]);
    expect(workers[0]!.terminate).not.toHaveBeenCalled();
    jest.advanceTimersByTime(7_000);
    expect(widths()).toEqual([512, 512]);
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);
    await still;
    expect(ready).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

it("leaves a pattern alone that was let go before it was painted", () => {
  withWorker();
  const redraw = jest.fn();
  const wall = brick(redraw);
  clearPbrTextureCache();
  workers[0]!.paint();
  expect(canvasOf(wall.map).width).toBe(0);
  expect(redraw).not.toHaveBeenCalled();
});

it("knows a pattern's relief without painting it", () => {
  const wood = synthesizePatternBuffers("wood", "default", [120, 90, 60], 16);
  expect(patternRelief("wood", "default")).toBe(wood.normalScale);
  expect(patternRelief("brick", "default")).toBe(1.25);
});

it("paints carpet at the specified repeat without borrowing the upholstery weave", async () => {
  withWorker();
  const fabric = (id: string, name: string, tile?: number) => buildPbrMaterial({
    group: "slab", color: 0x786e5a, roughness: 0.9, metalness: 0, physical: true, materialId: id,
    matDef: { id, name, color: "#786e5a", pattern: "fabric", ...(tile ? { textures: { tileWidthMm: tile, tileHeightMm: tile } } : {}) },
  });
  const seat = fabric("part.chair", "Upholstery");
  const floor = fabric("project.classroom_carpet", "Heather");
  const tile = fabric("part.cpt_1", "Carpet tile", 500);
  expect(workers[0]!.jobs.map(({ job }) => job.variant)).toEqual(["boucle", "carpet"]);
  expect(floor.normalScale.x).toBeLessThan(seat.normalScale.x);
  expect(tile.normalScale).toEqual(floor.normalScale);
  for (const map of maps(tile)) expect(map!.repeat.toArray()).toEqual([3, 3]);
  workers[0]!.paint();
  workers[0]!.paint();
  await patternsPainted();
  expect(canvasOf(tile.map)).toBe(canvasOf(floor.map));
  expect(canvasOf(floor.map)).not.toBe(canvasOf(seat.map));
});

it("keeps the same carpet nap at corresponding points on both texture budgets", () => {
  const carpet = (size: number) => synthesizePatternBuffers("fabric", "carpet", [120, 110, 90], size);
  const small = carpet(256), large = carpet(512);
  expect(small.roughness.every((r) => r > 230)).toBe(true);
  expect(new Set(small.height).size).toBeGreaterThan(20);
  expect(small.height.every((h, i) => h === large.height[Math.floor(i / 256) * 1024 + (i % 256) * 2])).toBe(true);
});
