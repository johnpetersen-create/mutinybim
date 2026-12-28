/**
 * @jest-environment node
 *
 * PR #2243 review: a styled region's own boundary, tone or spacing must not replace its graphic style's hatch.
 * `drafting.region` used to write the default "diagonal" pattern whenever any of them was set, and the item's own
 * pattern wins over the style's, so `regionBelow({ style: earth, boundary: false })` drew diagonal lines (S-542).
 * Each case is checked on what is drawn (scene, SVG, PDF), against the same region with the hatch stated on the item.
 */
import { DEFAULT_SETTINGS, buildSheetSceneFor, buildViewScene, commandSchema, executeCommand, planCommit, sceneToSvg, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, drafting, runScript, sliceModel, units, type ScriptContext } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const p = (x: number, y: number) => ({ x: units.in(x), y: units.in(y) });
const META = { title: "t", modelRevision: 0, snapshotSha256: "x", renderer: "t" };
const RECT = { corner: p(0, 0), opposite: p(36, 18) };

async function build(discipline: string, body: (ctx: ScriptContext, view: string) => void): Promise<ModelState> {
  const start: ModelState = { modelId: "rsp", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: {}, parameters: {},
    run(ctx) {
      body(ctx, drafting.view(ctx, { name: "Detail", scale: 16, discipline, id: "d-1" }));
    },
  });
  const output = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "rsp" });
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  let cur = start;
  const set = new Set<string>(FEATURES);
  for (const batch of output.batches) {
    const r = withUpgradePolicy((f) => set.has(f), () => executeCommand(cur, batch as Command));
    if (!r.ok) throw new Error(`batch failed: ${r.error.message}`);
    cur = r.model;
  }
  return cur;
}

const region = (m: ModelState): DrawingItem => {
  const found = Object.values(m.elements).find((e): e is DrawingItem => e.kind === "drawing_item" && e.shape === "region");
  if (!found) throw new Error("no region");
  return found;
};
const svg = (m: ModelState) => sceneToSvg(buildViewScene(m, "d-1").scene);
const outlineLines = (m: ModelState) => buildViewScene(m, "d-1").scene.primitives.filter((q) => q.kind === "line" && q.pen !== "thin").length;

function run(m: ModelState, command: unknown): ModelState {
  const d = withUpgradePolicy(() => true, () => planCommit(m, [], { idempotencyKey: `rsp-${Math.random()}`, baseRevision: m.revision, actor: { id: "a", name: "A", kind: "agent" }, command: commandSchema.parse(command) }, () => "2026-12-24T00:00:00Z"));
  if (!d.ok) throw new Error(d.error.message);
  return d.model;
}
async function pdf(m: ModelState): Promise<string> {
  let s = run(m, { type: "create_sheet", sheetId: "sh", number: "X-1", name: "Regions" });
  s = run(s, { type: "place_viewport", viewportId: "vp", sheetId: "sh", viewId: "d-1", center: { x: 300, y: 250 } });
  return Buffer.from((await renderSheetPdf(buildSheetSceneFor(s, "sh", { projectName: "Sample" }), META)).bytes).toString("base64");
}

const earth = (ctx: ScriptContext) => drafting.graphicStyle(ctx, { name: "Earth", fill: "hatch", hatch: "earth", tone: "halftone", cutPen: "medium", id: "gs-earth" });

describe("a styled region takes its style's hatch unless the item states one", () => {
  it("boundary: false changes only the boundary: earth hatch, no outline, same SVG and PDF as hatch stated on the item", async () => {
    const fromStyle = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: earth(ctx), boundary: false }));
    const stated = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: earth(ctx), boundary: false, hatch: "earth" }));
    const diagonal = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: earth(ctx), boundary: false, hatch: "diagonal" }));
    expect(region(fromStyle).fill).toMatchObject({ fromStyle: true, boundary: false });
    expect(svg(fromStyle)).toBe(svg(stated));
    expect(svg(fromStyle)).not.toBe(svg(diagonal));
    expect(outlineLines(fromStyle)).toBe(0);
    expect(await pdf(fromStyle)).toBe(await pdf(stated));
    expect(await pdf(fromStyle)).not.toBe(await pdf(diagonal));
  });

  it("an explicit hatch still overrides the style", async () => {
    const diagonal = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: earth(ctx), hatch: "diagonal" }));
    const diagonalStyle = await build("structure", (ctx, view) => {
      drafting.graphicStyle(ctx, { name: "Earth", fill: "hatch", hatch: "diagonal", tone: "halftone", cutPen: "medium", id: "gs-earth" });
      drafting.region(ctx, { view, rect: RECT, style: "gs-earth" });
    });
    expect(region(diagonal).fill).toEqual({ pattern: "diagonal" });
    expect(svg(diagonal)).toBe(svg(diagonalStyle));
  });

  it.each([
    ["tone", { tone: "screened" }],
    ["spacing", { spacing: units.in(0.2) }],
  ] as const)("a %s override keeps the style's pattern", async (_k, extra) => {
    const fromStyle = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: earth(ctx), ...extra }));
    const stated = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: earth(ctx), hatch: "earth", ...extra }));
    expect(region(fromStyle).fill?.fromStyle).toBe(true);
    expect(svg(fromStyle)).toBe(svg(stated));
  });

  it("a grey override is a solid fill the item states, and draws grey", async () => {
    const m = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: earth(ctx), hatch: "solid", grey: 0.4 }));
    expect(region(m).fill).toEqual({ pattern: "solid", grey: 0.4 });
    expect(buildViewScene(m, "d-1").scene.primitives.some((q) => q.kind === "fill" && q.grey === 0.4)).toBe(true);
  });

  it("masked and solid regions are unchanged by a style", async () => {
    const masked = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: earth(ctx), masking: true }));
    expect(region(masked).fill).toEqual({ pattern: "solid", masking: true });
    const solid = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: earth(ctx), hatch: "solid", boundary: false }));
    expect(region(solid).fill).toEqual({ pattern: "solid", boundary: false });
  });

  it("regionBelow with the earth style and no boundary draws the earth hatch (S-542)", async () => {
    const below = await build("structure", (ctx, view) => drafting.regionBelow(ctx, { view, path: [p(0, 0), p(36, 0)], depth: units.in(18), style: earth(ctx), boundary: false, id: "r" }));
    const stated = await build("structure", (ctx, view) => drafting.regionBelow(ctx, { view, path: [p(0, 0), p(36, 0)], depth: units.in(18), style: earth(ctx), boundary: false, hatch: "earth", id: "r" }));
    expect(region(below).fill).toMatchObject({ fromStyle: true, boundary: false });
    expect(svg(below)).toBe(svg(stated));
    expect(outlineLines(below)).toBe(0);
  });

  it.each([
    ["architecture", "gypsum"],
    ["mechanical", "insulation_rigid"],
  ] as const)("a %s styled region with no boundary takes the style's %s hatch", async (discipline, hatch) => {
    const style = (ctx: ScriptContext) => drafting.graphicStyle(ctx, { name: "S", fill: "hatch", hatch, cutPen: "medium", id: "gs-t" });
    const fromStyle = await build(discipline, (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: style(ctx), boundary: false }));
    const stated = await build(discipline, (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: style(ctx), boundary: false, hatch }));
    expect(svg(fromStyle)).toBe(svg(stated));
  });
});

describe("an unstyled region keeps its old defaults", () => {
  it("no hatch is diagonal, with or without boundary, and never marked fromStyle", async () => {
    const plain = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT, boundary: false }));
    expect(region(plain).fill).toEqual({ pattern: "diagonal", boundary: false });
    const bare = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT }));
    expect(region(bare).fill).toEqual({ pattern: "diagonal" });
  });
});

describe("the fromStyle mark goes only with a style", () => {
  it("is refused on a region that names no style, and comes off with the reference", async () => {
    const m = await build("structure", (ctx, view) => drafting.region(ctx, { view, rect: RECT, style: earth(ctx), boundary: false, id: "rg" }));
    expect(() => run(m, { type: "add_drawing_item", itemId: "x", ownerId: "d-1", shape: "region", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], fill: { pattern: "diagonal", fromStyle: true } })).toThrow(/names a graphic style/);
    const cleared = run(m, { type: "update_drawing_item", itemId: "rg", styleRef: null });
    expect(region(cleared).fill).toEqual({ pattern: "diagonal", boundary: false });
  });
});
