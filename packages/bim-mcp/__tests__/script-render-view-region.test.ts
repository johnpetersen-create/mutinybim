/**
 * @jest-environment node
 *
 * `documents.renderView` crops. A coordination run passed model millimetres as `regionMm` on
 * a fresh plan and got a 6 x 6 px corner: `regionMm` is paper millimetres, so the host
 * clamped a region far off the paper to 1 mm. Now `regionMm` off the paper is refused in
 * words, `modelRegion` and `around` crop in model coordinates through the view's own mapping,
 * and lengths (`units.ft(53.5)`) are accepted as coordinates.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildViewScene, DEFAULT_SETTINGS, executeCommand, modelToPaper, viewCropAndWindow, withUpgradePolicy, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel, units, type ScriptContext, type ScriptRenderRequest } from "@permitzip/bim-script";
import { renderScriptRequests } from "../src/scripts/render-images";

const model = createShowcaseDemoModel("render-view-region");
const plan = Object.values(model.elements).find((e): e is ViewElement => e.kind === "view" && !e.deleted && e.viewType === "floor_plan")!;
const planLevel = Object.values(model.elements).find((l) => l.kind === "level" && l.name === plan.props?.level)?.id;
const part = Object.values(model.elements).find((e) => e.kind === "part" && e.levelId === planLevel)
  ?? Object.values(model.elements).find((e) => e.kind === "part")!;

async function requests(body: (ctx: ScriptContext) => void): Promise<readonly ScriptRenderRequest[]> {
  const script = defineScript({ kind: "layout", reads: { kinds: ["view", "level", "part", "part_type"] }, parameters: {}, run: body });
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "render-view-region" });
  if (output.kind !== "edits") throw new Error(`expected renders: ${JSON.stringify(output)}`);
  return output.renders ?? [];
}

describe("documents.renderView crops", () => {
  const { crop } = viewCropAndWindow(model, plan);
  const { scene, frame } = buildViewScene(model, plan.id);
  // A quarter of the plan's crop, in model millimetres.
  const quarter = {
    min: { x: crop.min.x, y: crop.min.y },
    max: { x: (crop.min.x + crop.max.x) / 2, y: (crop.min.y + crop.max.y) / 2 },
  };

  it("modelRegion crops a plan to that part of the model", async () => {
    const reqs = await requests((ctx) => {
      documents.renderView(ctx, plan.id, { modelRegion: quarter, dpi: 72, maxPx: 600 });
    });
    expect(reqs[0]?.modelRegionMm).toEqual(quarter);
    const [img] = await renderScriptRequests(model, reqs);
    const a = modelToPaper(frame, quarter.min);
    const b = modelToPaper(frame, quarter.max);
    expect(img!.regionMm.min.x).toBeCloseTo(Math.min(a.x, b.x), 3);
    expect(img!.regionMm.max.x).toBeCloseTo(Math.max(a.x, b.x), 3);
    expect(img!.regionMm.min.y).toBeCloseTo(Math.min(a.y, b.y), 3);
    expect(img!.regionMm.max.y).toBeCloseTo(Math.max(a.y, b.y), 3);
    // Not a collapsed corner: about half the paper each way.
    expect(img!.regionMm.max.x - img!.regionMm.min.x).toBeGreaterThan(scene.paper.x / 4);
    expect(img!.widthPx).toBeGreaterThan(50);
  });

  it("takes lengths as coordinates", async () => {
    const reqs = await requests((ctx) => {
      documents.renderView(ctx, plan.id, {
        modelRegion: { min: { x: units.mm(quarter.min.x), y: units.mm(quarter.min.y) }, max: { x: units.mm(quarter.max.x), y: units.mm(quarter.max.y) } },
      });
      documents.renderView(ctx, plan.id, { regionMm: { min: { x: units.mm(10), y: units.mm(10) }, max: { x: units.in(4), y: units.in(4) } } });
    });
    expect(reqs[0]?.modelRegionMm?.min.x).toBeCloseTo(quarter.min.x, 3);
    expect(reqs[1]?.regionMm).toEqual({ min: { x: 10, y: 10 }, max: { x: 101.6, y: 101.6 } });
  });

  it("around crops to the elements' boxes with padding", async () => {
    const reqs = await requests((ctx) => {
      documents.renderView(ctx, plan.id, { around: [part.id], padding: units.ft(3), dpi: 72 });
    });
    expect(reqs[0]).toMatchObject({ aroundIds: [part.id], aroundPadMm: 914.4 });
    const [img] = await renderScriptRequests(model, reqs);
    expect(img!.regionMm.max.x - img!.regionMm.min.x).toBeLessThan(scene.paper.x / 2);
    expect(img!.regionMm.max.x - img!.regionMm.min.x).toBeGreaterThan(2);
  });

  it("refuses regionMm off the view's paper in words, naming modelRegion", async () => {
    const reqs = await requests((ctx) => {
      // Model millimetres where paper millimetres belong: the live mistake.
      documents.renderView(ctx, plan.id, { regionMm: { min: { x: 300000, y: 300000 }, max: { x: 320000, y: 316000 } } });
    });
    await expect(renderScriptRequests(model, reqs)).rejects.toThrow(/regionMm .* is off view .* paper millimetres .* modelRegion/);
  });

  it("takes one crop at a time and refuses a non-length coordinate", async () => {
    await expect(requests((ctx) => {
      documents.renderView(ctx, plan.id, { regionMm: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } }, around: [part.id] });
    })).rejects.toThrow(/one crop/);
    await expect(requests((ctx) => {
      documents.renderView(ctx, plan.id, { regionMm: { min: { x: "12" as unknown as number, y: 0 }, max: { x: 10, y: 10 } } });
    })).rejects.toThrow(/regionMm\.min\.x must be a number of millimetres or a length/);
  });
});

describe("documents.sectionView crop", () => {
  it("is x along the cut from `from` and y the elevation above project zero", async () => {
    let m: ModelState = { modelId: "section-crop", revision: 0 as Revision, connections: [], elements: {}, settings: DEFAULT_SETTINGS };
    const script = defineScript({
      kind: "layout", reads: { levels: true }, parameters: {},
      run(ctx) {
        ctx.edit({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
        documents.sectionView(ctx, {
          id: "sec", name: "Section A", from: { x: units.ft(10), y: units.ft(5) }, to: { x: units.ft(40), y: units.ft(5) }, scale: 48,
          crop: { from: { x: units.ft(-2), y: units.ft(-1) }, to: { x: units.ft(32), y: units.ft(14) } },
        });
      },
    });
    const output = await runScript(script, { slice: sliceModel(m, script.manifest.reads), values: {}, scriptHash: "section-crop" });
    if (output.kind !== "edits") throw new Error("expected edits");
    for (const batch of output.batches) {
      const res = withUpgradePolicy(() => true, () => executeCommand(m, batch));
      if (!res.ok) throw new Error(res.error.message);
      m = res.model;
    }
    const sec = m.elements.sec as ViewElement;
    const expected = { min: { x: -2 * 304.8, y: -1 * 304.8 }, max: { x: 32 * 304.8, y: 14 * 304.8 } };
    expect({ min: sec.cropMin, max: sec.cropMax }).toEqual(expected);
    const { crop } = viewCropAndWindow(m, sec);
    expect(crop).toEqual(expected);
    // At 1/4" = 1'-0" (48) the 34 ft x 15 ft crop is 215.9 x 95.25 mm of paper (plus the 10 mm render margin each side).
    const { scene } = buildViewScene(m, "sec");
    expect(scene.paper.x).toBeCloseTo(34 * 304.8 / 48 + 20, 1);
    expect(scene.paper.y).toBeCloseTo(15 * 304.8 / 48 + 20, 1);
  });
});
