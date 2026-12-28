/**
 * @jest-environment node
 *
 * The one small picture that stands for a whole model: which drawing it is,
 * how it is cut to what is drawn, and that a server's own drawing process
 * makes the same one.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asRevision, buildViewScene, builtinCategoryRegistry, DEFAULT_SETTINGS, documentIndex, executeCommand, meshFileBodies, meshFileOf, meshFilePartModel, meshFileRecord, sheetsByNumber, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { savedDrawingsHere, ViewRenderers, type ModelPictureKind } from "@permitzip/bim-mcp";
import { modelPicture } from "../src/render/model-picture";
import { loadSolidEngine } from "../src/render/solid-engine";

const ALL: readonly ModelPictureKind[] = ["three_d", "floor_plan", "sheet"];
const PAVILION = "view-a1097-pavilion-sw";
const PLAN = "view-plan-l1";
let showcase: ModelState;

beforeAll(async () => {
  await loadSolidEngine();
  showcase = createShowcaseDemoModel("model-picture");
}, 120_000);

/** The Showcase with only these views, and with sheets only when asked. */
function withOnly(ids: readonly string[], sheets = false, more: readonly BimElement[] = []): ModelState {
  const kept = Object.entries(showcase.elements).filter(([id, el]) => (el.kind === "view" ? ids.includes(id) : sheets || el.kind !== "sheet"));
  return { ...showcase, elements: Object.fromEntries([...kept, ...more.map((el) => [el.id, el] as const)]) };
}

/** A copy of the pavilion's view, listed before it, looking at an empty spot far away. */
function emptyView(): BimElement {
  const view = showcase.elements[PAVILION];
  const box = view?.kind === "view" ? view.props?.cropBox3d : undefined;
  if (view?.kind !== "view" || !box) throw new Error("The Showcase pavilion has no cropped 3D view");
  return { ...view, id: "view-empty" as BimElement["id"], name: "A first look", props: { ...view.props, sortOrder: 1, cropBox3d: { ...box, center: { x: 9e6, y: 9e6, z: 9e6 } } } } as BimElement;
}

const sameDrawing = (model: ModelState, viewId: string, choices = ALL) =>
  expect(modelPicture(model, choices, 640).scene.primitives).toEqual(buildViewScene(model, viewId).scene.primitives);

it("is the first 3D view with something in it", () => {
  const model = withOnly([PAVILION, PLAN], true, [emptyView()]);
  expect(buildViewScene(model, "view-empty").scene.primitives).toEqual([]);
  sameDrawing(model, PAVILION);
});

it("is the first floor plan, then the first sheet, then a blank sheet", async () => {
  sameDrawing(withOnly([PLAN], true, [emptyView()]), PLAN);
  const sheetsOnly = withOnly([], true);
  const [first] = sheetsByNumber(documentIndex(sheetsOnly).sheets);
  const sheet = modelPicture(sheetsOnly, ALL, 640);
  expect(JSON.stringify(sheet.scene.primitives)).toContain(`"${first?.number}"`);
  expect(sheet.region.max.x).toBeGreaterThanOrEqual(sheet.scene.paper.x);
  const blank = modelPicture(withOnly([]), ALL, 640);
  expect(blank.scene.primitives).toEqual([]);
  const { image } = await savedDrawingsHere.image(withOnly([]), { kind: "model", choices: ALL, maxPx: 640 }, { categories: builtinCategoryRegistry() });
  expect([image.widthPx, image.heightPx]).toEqual([640, 427]);
});

it("passes over a floor plan with nothing in it", () => {
  const plan = showcase.elements[PLAN];
  if (plan?.kind !== "view") throw new Error("The Showcase has no first floor plan");
  const bare = { ...plan, id: "view-bare" as BimElement["id"], name: "A bare plan", props: { sortOrder: 1, cropView: true, cropPolygon: [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x = 0, y = 0]) => ({ x: 9e6 + x * 3000, y: 9e6 + y * 3000 })) } } as BimElement;
  const model = withOnly([PLAN], true, [bare]);
  expect(buildViewScene(model, "view-bare").scene.primitives.filter((p) => p.kind !== "text")).toEqual([]);
  sameDrawing(model, PLAN);
  // A model with only that plan and its sheets shows its first sheet.
  const [first] = sheetsByNumber(documentIndex(model).sheets);
  expect(JSON.stringify(modelPicture(withOnly([], true, [bare]), ALL, 640).scene.primitives)).toContain(`"${first?.number}"`);
});

function smallPlan(...edits: Command[]): ModelState {
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_view", viewId: "plan", name: "Site", viewType: "floor_plan",
      crop: { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } }, props: { level: "Level 1", scale: 100 } },
    { type: "create_sheet", sheetId: "s", number: "G-001", name: "Fallback" },
    ...edits,
  ];
  let model: ModelState = { modelId: "small-plan", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of commands) {
    const done = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!done.ok) throw new Error(done.error.message);
    model = { ...done.model, revision: asRevision(model.revision + 1) };
  }
  return model;
}

it.each([{ x: 2000, y: 1000 }, { x: 1000, y: 2000 }])("draws a plan containing only a short line to %j", async (to) => {
  const model = smallPlan({ type: "add_drawing_item", itemId: "line", ownerId: "plan", shape: "line", points: [{ x: 1000, y: 1000 }, to] });
  sameDrawing(model, "plan");
  const { image } = await savedDrawingsHere.image(model, { kind: "model", choices: ALL, maxPx: 640 }, { categories: builtinCategoryRegistry() });
  expect(Math.min(image.widthPx, image.heightPx)).toBeGreaterThan(0);
  expect(Math.max(image.widthPx, image.heightPx)).toBeLessThanOrEqual(640);
});

it("chooses an embedded aerial alone ahead of a sheet only where the crop shows it", () => {
  const uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const site = (min: number) => smallPlan(
    { type: "set_site_visual_context", imageryDrape: { uri, rotationDeg: 45, boundsMm: { minX: min, minY: min, maxX: min + 1600, maxY: min + 1600 } } },
    { type: "set_view_properties", viewId: "plan", props: { siteImagery: { show: true } } },
  );
  expect(modelPicture(site(4000), ALL, 640).scene.images?.[0]?.uri).toBe(uri);
  // Its bounding box overlaps the corner, but the turned square misses it.
  const outside = site(10200);
  expect(buildViewScene(outside, "plan").scene.images).toHaveLength(1);
  expect(modelPicture(outside, ALL, 640).scene).toEqual(modelPicture(outside, ["sheet"], 640).scene);
});

it("follows the order it is given", () => {
  sameDrawing(withOnly([PAVILION, PLAN], true), PLAN, ["floor_plan", "three_d"]);
});

it("is cut to what is drawn, with lines that still show", () => {
  const { scene, region, penScale } = modelPicture(withOnly([PAVILION]), ALL, 640);
  const long = Math.max(region.max.x - region.min.x, region.max.y - region.min.y);
  expect(long).toBeLessThan(0.95 * Math.max(scene.paper.x, scene.paper.y));
  // The thinnest pen, 0.18 mm on paper, in the picture's pixels.
  expect((0.18 * penScale * 640) / long).toBeGreaterThan(0.7);
});

it("leaves review markups out of a sheet", () => {
  const { markupsBySheet, sheets } = documentIndex(showcase);
  const marked = sheets.find((s) => (markupsBySheet.get(s.id)?.length ?? 0) > 0);
  if (!marked) throw new Error("The Showcase has no marked-up sheet");
  const elements = Object.fromEntries(Object.entries(showcase.elements).filter(([id, el]) => el.kind !== "sheet" || id === marked.id));
  const { primitives } = modelPicture({ ...showcase, elements }, ["sheet"], 640).scene;
  expect(primitives.filter((p) => p.kind === "stroke" && p.markupId)).toEqual([]);
});

it("is never somebody's own working 3D view", () => {
  const view = showcase.elements[PAVILION];
  const box = view?.kind === "view" ? view.props?.cropBox3d : undefined;
  if (view?.kind !== "view" || !box) throw new Error("The Showcase pavilion has no cropped 3D view");
  // Listed before the saved view, with something in it, and cut closer so the two can be told apart.
  const own = { ...view, id: "view-own" as BimElement["id"], name: "{3D - Bea}", props: { ...view.props, sortOrder: 1, workingFor: "bea", cropBox3d: { ...box, halfSize: { ...box.halfSize, z: box.halfSize.z / 2 } } } } as BimElement;
  const model = withOnly([PAVILION], false, [own]);
  const theirs = buildViewScene(model, "view-own").scene.primitives;
  expect(theirs.length).toBeGreaterThan(0);
  expect(theirs).not.toEqual(buildViewScene(model, PAVILION).scene.primitives);
  sameDrawing(model, PAVILION);
  expect(modelPicture(withOnly([], false, [own]), ALL, 640).scene.primitives).toEqual([]);
});

describe("a server's drawing process", () => {
  const renderers = new ViewRenderers({ timeoutMs: 110_000 });
  let dir = "";
  beforeAll(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "bim-model-picture-")); });
  afterAll(async () => {
    renderers.close();
    await rm(dir, { recursive: true, force: true });
  });
  const inside = ["host", "main", "head"];
  const save = async (contents: unknown) => {
    const file = path.join(dir, "model.json");
    await writeFile(file, JSON.stringify(contents));
    return { file, inside };
  };

  it("makes the same picture, from a model it is sent or a saved file it reads", async () => {
    const model = withOnly([PAVILION, PLAN]);
    const drawing = { kind: "model", choices: ALL, maxPx: 640 } as const;
    const here = await savedDrawingsHere.image(model, drawing, { categories: builtinCategoryRegistry() });
    expect(Math.max(here.image.widthPx, here.image.heightPx)).toBe(640);
    const sent = await renderers.image(model, drawing, { categories: builtinCategoryRegistry() });
    const branch = { ...model, elements: {} };
    const read = await renderers.savedImage(await save({ format: "test", host: { main: { head: model }, copies: [branch] } }), drawing);
    const bare = await renderers.savedImage(await save(model), drawing);
    for (const { image } of [sent, read, bare]) expect(image.png.equals(here.image.png)).toBe(true);
  }, 120_000);

  it("draws a saved model's mesh files, which are kept beside it", async () => {
    const elements = Object.fromEntries(Object.entries(showcase.elements).filter(([id, el]) => el.kind !== "sheet" || id === "sheet-g921-ifc-mesh"));
    const model = { ...showcase, elements };
    const drawing = { kind: "model", choices: ["sheet"], maxPx: 640 } as const;
    const here = await savedDrawingsHere.image(model, drawing, { categories: builtinCategoryRegistry() });
    const read = await renderers.savedImage(await save(model), drawing);
    expect(read.image.png.equals(here.image.png)).toBe(true);
  }, 120_000);

  it("draws a mesh file loaded for one model in that model's picture only", async () => {
    const solid = meshFileOf({ positions: Float64Array.from([0, 0, 0, 900, 0, 0, 0, 900, 0, 0, 0, 900]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
    const base = { version: 1, partition: { discipline: "general", level: "Level 1" }, provenance: null };
    const definition = { typeName: "Thing", familyName: "Mesh", category: "generic_model", typeParams: [], typeValues: {}, instanceParams: [], geometry: [], symbol: [], connectors: [], tagFields: [], source: { kind: "ifc" }, model: meshFilePartModel(solid.info) };
    const type = { ...base, id: "thing", kind: "part_type", definition, source: "project" };
    const part = { ...base, id: "thing-1", kind: "part", typeId: "thing", mark: "P-1", values: {}, position: { x: 0, y: 0 }, rotationDeg: 0, offsetMm: 0, hostId: null };
    const record = meshFileRecord(solid.info);
    const plan = smallPlan();
    const holding = (modelId: string) => ({ ...plan, modelId, elements: { ...plan.elements, thing: type, "thing-1": part, [record.id]: record } });
    const drawing = { kind: "model", choices: ["floor_plan"], maxPx: 640 } as const;
    const picture = async (modelId: string) => (await renderers.savedImage(await save(holding(modelId)), drawing)).image.png;
    const without = await picture("m-owner");
    expect(meshFileBodies.add("m-owner", solid.info.digest, solid.bytes)).toBeNull();
    try {
      expect((await picture("m-owner")).equals(without)).toBe(false);
      expect((await picture("m-other")).equals(without)).toBe(true);
    } finally {
      meshFileBodies.clear();
    }
  }, 120_000);

  it("says so when the file is missing or holds no model, and draws the next one", async () => {
    const drawing = { kind: "model", choices: ALL, maxPx: 640 } as const;
    await expect(renderers.savedImage({ file: path.join(dir, "gone.json"), inside }, drawing)).rejects.toThrow("ENOENT");
    await expect(renderers.savedImage(await save({ host: { main: {} } }), drawing)).rejects.toThrow("The saved file is not a model.");
    expect((await renderers.savedImage(await save(withOnly([])), drawing)).image.widthPx).toBe(640);
  }, 120_000);
});
