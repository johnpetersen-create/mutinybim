/**
 * @jest-environment node
 *
 * A still of a saved 3D view in a model over the triangle limit counts and traces only
 * the triangles its 3D crop box reaches, so a small area of a large model renders.
 * The picture is the one the whole mesh gives. A model within the limit is traced whole.
 */
import { asElementId, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type CropBox3d, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { ScriptExportRequest } from "@permitzip/bim-script";
import { retainedBoundary } from "../src/render/triangle-slots";
import { renderPresentation } from "../src/render/job";
import { decodePng } from "../testing/render-files";

beforeAll(() => {
  installFirstPartyAddOns();
});

const ROOMS = 6;
const PITCH_MM = 8000;

function run(model: ModelState, command: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

/** A row of six 4 m square rooms, 8 m apart. */
function rooms(): ModelState {
  let model: ModelState = { modelId: "crop-427", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = run(model, { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
  for (let i = 0; i < ROOMS; i += 1) {
    const x = i * PITCH_MM;
    const points = [{ x, y: 0 }, { x: x + 4000, y: 0 }, { x: x + 4000, y: 4000 }, { x, y: 4000 }];
    model = run(model, { type: "create_elements", idPrefix: `w${i}-`, kind: "wall", levelId: "l1", points, closed: true, size: { heightMm: 3000, thicknessMm: 150 } });
  }
  return model;
}

/** The second room, in a box turned 30°: its edges follow none of the walls. */
const ROOM_2: CropBox3d = { center: { x: PITCH_MM + 2000, y: 2000, z: 1500 }, halfSize: { x: 1800, y: 1800, z: 1600 }, rotationDeg: 30 };

function withView(cropBox: CropBox3d): ModelState {
  return run(rooms(), { type: "create_3d_view", viewId: "v", name: "Cropped", lookFrom: "south_east", cropBox });
}

const still = (over: { readonly width?: number; readonly height?: number } = {}, scope: ScriptExportRequest["scope"] = { kind: "view", viewId: asElementId("v") }): ScriptExportRequest => ({
  target: "still",
  scope,
  label: "Cropped",
  render: { kind: "still", width: 96, height: 64, samples: 4, bounces: 1, ...over },
});

const wholeCount = (model: ModelState) => extractExportScene(model, { kind: "view", viewId: asElementId("v") }, { detail: "fine", separatePartMaterials: true, physicalFinishes: true }).triangleCount;
/** One triangle under the whole model: the crop box has to bring it under the limit. */
const overLimit = (model: ModelState) => ({ threads: 1, maxTriangles: wholeCount(model) - 1 });

describe("a still of a cropped 3D view", () => {
  it("renders a model over the triangle limit from the triangles its crop box reaches", async () => {
    const model = withView(ROOM_2);
    const done = await renderPresentation(model, still(), overLimit(model));
    expect(done.counts.triangles).toBeGreaterThan(0);
    expect(done.counts.triangles).toBeLessThanOrEqual(wholeCount(model) / ROOMS);
  }, 60_000);

  it("keeps every triangle of a model within the limit", async () => {
    const model = withView(ROOM_2);
    expect((await renderPresentation(model, still(), { threads: 1 })).counts.triangles).toBe(wholeCount(model));
  }, 60_000);

  it("draws the same picture from the cropped triangles as from all of them", async () => {
    const model = withView(ROOM_2);
    const [all, cropped] = [await renderPresentation(model, still(), { threads: 1 }), await renderPresentation(model, still(), overLimit(model))].map((done) => decodePng(done.bytes).rgb);
    if (!all || !cropped) throw new Error("no picture");
    expect(new Set(all).size).toBeGreaterThan(20);
    expect(all.reduce((n, value, k) => n + Math.abs(value - (cropped[k] ?? 0)), 0) / all.length).toBeLessThan(0.05);
  }, 60_000);

  it("refuses in words when the crop box still reaches too many, or there is no box", async () => {
    const model = withView(ROOM_2);
    const { counts } = await renderPresentation(model, still(), overLimit(model));
    const maxTriangles = Number(counts.triangles);
    await expect(renderPresentation(model, still(), { threads: 1, maxTriangles })).resolves.toMatchObject({ mime: "image/png" });
    await expect(renderPresentation(model, still(), { threads: 1, maxTriangles: maxTriangles - 1 })).rejects.toThrow(/That counts only what the view's 3D crop box reaches: make the box smaller/);
    await expect(renderPresentation(model, still({}, { kind: "model" }), { threads: 1, maxTriangles })).rejects.toThrow(/Render a saved 3D view with a tighter 3D crop box/);
  }, 60_000);

  it("keeps the size asked at high resolution, wide or tall", async () => {
    const model = withView(ROOM_2);
    for (const [width, height] of [[2400, 200], [200, 2400]] as const) {
      const png = decodePng((await renderPresentation(model, still({ width, height }), { threads: 2 })).bytes);
      expect([png.width, png.height]).toEqual([width, height]);
    }
  }, 60_000);

  it("says in words when nothing reaches the box", async () => {
    const model = withView({ ...ROOM_2, center: { x: 0, y: 90_000, z: 1500 } });
    expect((await renderPresentation(model, still(), overLimit(model))).warnings).toContainEqual(expect.stringMatching(/^Nothing in the model reaches the view's 3D crop box/));
  }, 60_000);
});

it("maps finish ranges to retained triangles even when a finish disappears inside a gap", () => {
  const kept = new Uint32Array([1, 2, 7, 10, 11]);
  const ranges = [[0, 2], [2, 3], [3, 7], [7, 11], [11, 13]] as const;
  for (const [from, to] of ranges) {
    expect(kept.slice(retainedBoundary(kept, from), retainedBoundary(kept, to))).toEqual(
      kept.filter(slot => slot >= from && slot < to),
    );
  }
  expect(retainedBoundary(null, 7)).toBe(7);
  expect(retainedBoundary(new Uint32Array(), 7)).toBe(0);
});
