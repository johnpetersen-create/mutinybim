/**
 * @jest-environment node
 *
 * Dimensioning grid lines on a framing plan from a script (issue #1239):
 * - drafting.dimension with more than two points draws one continuous chain
 *   (it was sent without `chain`, and the kernel refused "A aligned dimension
 *   needs 2 points; it has 12"); two points stay one dimension.
 * - documents.autoDimension puts a grid chain just inside the grid bubbles on
 *   the side asked for, with an overall dimension further out, instead of
 *   through the middle of the building.
 */
import { DEFAULT_SETTINGS, dimensionValues, documentIndex, executeCommand, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, drafting, runScript, searchReference, sliceModel, units } from "../src";
import gridDimensionChains from "../examples/grid-dimension-chains";

const FT = 304.8;
const PROTOCOL_FEATURES_ALL = Object.values(PROTOCOL_FEATURES);

function emptyModel(): ModelState {
  return { modelId: "grid-dims", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

async function run(script: ReturnType<typeof defineScript>, base: ModelState = emptyModel()): Promise<ModelState> {
  const out = await runScript(script, { slice: sliceModel(base, script.manifest.reads, [], PROTOCOL_FEATURES_ALL), values: {}, scriptHash: `grid-dims-${Math.random()}` });
  if (out.kind !== "edits") throw new Error("Expected edits");
  let cur = base;
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(cur, batch as Command));
    if (!r.ok) throw new Error(r.error.message);
    cur = r.model;
  }
  return cur;
}

const viewNamed = (m: ModelState, name: string): ViewElement => {
  const v = Object.values(m.elements).find((e): e is ViewElement => e.kind === "view" && e.name === name);
  if (!v) throw new Error(`no view ${name}`);
  return v;
};
const dims = (m: ModelState, view: ViewElement): DrawingItem[] => (documentIndex(m).itemsByOwner.get(view.id) ?? []).filter((i) => i.shape === "dimension");

describe("drafting.dimension: several points are one chain", () => {
  const along = (n: number) => Array.from({ length: n }, (_, i) => ({ x: units.ft(i * 30), y: units.ft(0) }));

  it("twelve points draw one continuous string of eleven dimensions; two points stay one", async () => {
    const m = await run(defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const v = drafting.view(ctx, { name: "Bay Strings", scale: 128 });
        drafting.dimension(ctx, { view: v, points: along(12), kind: "linear", direction: "horizontal", id: "dim-12" });
        drafting.dimension(ctx, { view: v, from: { x: units.ft(0), y: units.ft(10) }, to: { x: units.ft(30), y: units.ft(10) }, id: "dim-2" });
        drafting.dimension(ctx, { view: v, points: along(4), kind: "linear", direction: "horizontal", chain: "baseline", id: "dim-base" });
      },
    }));
    const view = viewNamed(m, "Bay Strings");
    const byId = new Map<string, DrawingItem>(dims(m, view).map((d) => [d.id, d]));
    const twelve = byId.get("dim-12");
    expect(twelve?.points).toHaveLength(12);
    expect(twelve?.dim?.chain).toBe("continuous");
    const values = twelve ? dimensionValues(m, view, twelve) : [];
    expect(values).toHaveLength(11);
    for (const v of values) expect(v).toBeCloseTo(30 * FT, 3);
    const two = byId.get("dim-2");
    expect(two?.dim?.chain).toBeUndefined();
    expect(two ? dimensionValues(m, view, two) : []).toEqual([expect.closeTo(30 * FT, 3)]);
    const base = byId.get("dim-base");
    expect(base ? dimensionValues(m, view, base).map((v) => Math.round(v / FT)) : []).toEqual([30, 60, 90]);
  });

  it("more than fifty points is refused in words before anything is sent", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const v = drafting.view(ctx, { name: "Too Long", scale: 128 });
        drafting.dimension(ctx, { view: v, points: along(51) });
      },
    });
    await expect(run(script)).rejects.toThrow(/at most 50 points; it has 51/);
  });
});

describe("documents.autoDimension: grid chains inside the bubbles", () => {
  it("the worked example dimensions a 330' parking deck: bays along the top and down the left, each with its overall, and a twelve-point string along the bottom", async () => {
    const m = await run(gridDimensionChains);
    const view = viewNamed(m, "Level 1 Framing Plan");
    const items = dims(m, view);
    expect(items).toHaveLength(5);
    const values = items.map((d) => dimensionValues(m, view, d).map((v) => Math.round(v / FT)));
    const top = items.find((d) => d.dim?.chain && d.dim.refs?.every((r) => r?.anchor === "end"));
    const bottom = items.find((d) => d.dim?.chain && d.dim.refs?.every((r) => r?.anchor === "start") && d.dim.direction === "horizontal");
    expect(top && dimensionValues(m, view, top).map((v) => Math.round(v / FT))).toEqual(Array(11).fill(30));
    expect(bottom && dimensionValues(m, view, bottom).map((v) => Math.round(v / FT))).toEqual(Array(11).fill(30));
    expect(values).toContainEqual([330]);
    expect(values).toContainEqual([180]);
    expect(values).toContainEqual([60, 60, 60]);
  });

  const twoGrids = (each: boolean) => defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["grid", "view"] },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const a = building.grid(ctx, { level, from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(0), y: units.ft(40) } });
      const b = building.grid(ctx, { level, from: { x: units.ft(30), y: units.ft(0) }, to: { x: units.ft(30), y: units.ft(40) } });
      const plan = documents.planView(ctx, { level, name: "Grid Plan", scale: 96 });
      documents.autoDimension(ctx, { view: plan, elements: [a, b], side: "top",
        ...(each ? { mode: "each" as const } : { mode: "chain" as const, overall: true, overallSpacing: units.in(0.25) }),
      });
    },
  });

  it("side, at and overall need a chain", async () => {
    await expect(run(twoGrids(true))).rejects.toThrow(/use mode: "chain"/);
  });

  it("uses a typed paper distance between the bay and overall dimension lines", async () => {
    const m = await run(twoGrids(false));
    const items = dims(m, viewNamed(m, "Grid Plan"));
    const offsets = items.map((i) => i.dim?.offsetMm ?? NaN);
    expect(offsets).toHaveLength(2);
    expect(Math.max(...offsets) - Math.min(...offsets)).toBeCloseTo(6.35, 3);
  });

  it("the reference finds the grid chain example and the overall option", () => {
    const hits = searchReference("dimension grid lines inside the bubbles with an overall").slice(0, 5).map((h) => h.name);
    expect(hits).toContain("documents.autoDimension");
  });
});
