// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, sliceModel, units, type FinishRecipe, type ScriptDefinition, type ScriptOutput, type WallPaintOptions } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import { searchHits } from "../src/discovery";
import { kitExample } from "../src/examples";
import example from "../examples/wall-paint";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "wall-paint-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

const level = { id: "l1", kind: "level", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, name: "Level 1", elevationMm: 0 } as unknown as BimElement;

async function run(script: ScriptDefinition, model = empty): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:wall-paint-kit" }));
}
const RECIPE: FinishRecipe = { id: "a", revision: "1", source: "Example inputs", products: [{ product: "Paint", coats: 1, coverage: { area: units.of("area", 10, "m2"), volume: units.of("volume", 1, "L") }, waste: units.of("ratio", 0, "%") }] };
const painting = (spec: unknown, reads: ScriptDefinition["manifest"]["reads"] = { all: true }): ScriptDefinition =>
  defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { ctx.report("t", cost.wallPaint(ctx, spec as WallPaintOptions)); } });

describe("cost.wallPaint", () => {
  it.each(["count paint cans", "how many cans", "paint quantity", "wall coating area", "primer volume"])("finds the takeoff in the first three results for %s", (query) => {
    expect(searchReference(query, 3).map((hit) => hit.name)).toContain("cost.wallPaint");
  });

  it.each(["Count paint cans", "Paint quantity", "wall paint", "wall paint takeoff", "paint coverage"])("keeps the takeoff and runnable example together on the discovery cards for %s", (query) => {
    const hits = searchHits(query, true);
    expect(hits.slice(0, 3).map((hit) => hit.name)).toContain("cost.wallPaint");
    expect(hits).toContainEqual(expect.objectContaining({ kind: "example", name: "wall-paint" }));
    const handler = searchReference(query, 3).find((hit) => hit.kind === "function" && hit.name === "cost.wallPaint");
    expect(handler).toMatchObject({ example: kitExample("wall-paint")?.source });
  });

  it("keeps measured coating areas and saved takeoff checks discoverable", () => {
    expect(searchReference("paint quantity", 3).map((hit) => hit.name)).toContain("cost.coatingQuantities");
    expect(searchReference("stale paint quantity", 3).map((hit) => hit.name)).toContain("cost.wallPaintReview");
  });

  it.each(["wall paint", "primer and topcoat", "accent wall"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("cost.wallPaint");
  });

  it("runs its example: a color for each side, one primer order, and a stale takeoff once a window is cut", async () => {
    const out = await run(example);
    type Told = { complete: boolean; faces: { side: string; recipe: string; netM2: number }[]; products: { product: string; requiredL: number; containers: number }[] };
    const [all, accent, review] = (out.report ?? []).map((r) => r.value) as [Told, Told, { status: string; faces: { change: string }[] }];
    // Washroom 2.8 × 3.8 m and office 3.8 × 3.8 m, 3 m high: 39.6 and 45.6 m² gross. The 0.9 × 2.1 m door is out of both.
    const green = 3.8 * 3 - 1.89, white = 39.6 + 45.6 - 2 * 1.89 - green;
    expect(all.complete).toBe(true);
    expect(all.products).toEqual([
      { product: "Wall primer", requiredL: expect.closeTo(((green + white) / 12) * 1.05, 9), containers: 2, for: expect.any(Array) },
      { product: "Eggshell, white", requiredL: expect.closeTo((white / 5) * 1.1, 9), containers: 4, for: expect.any(Array) },
      { product: "Eggshell, green", requiredL: expect.closeTo((green / 5) * 1.1, 9), containers: 1, for: expect.any(Array) },
    ]);
    expect(accent.faces).toEqual([expect.objectContaining({ recipe: "accent", netM2: expect.closeTo(11.4, 9) })]);
    expect(accent.products.map((p) => p.product)).toEqual(["Wall primer", "Eggshell, dark blue"]);
    expect(review).toMatchObject({ status: "stale", faces: [{ change: "changed" }] });
  });

  it("refuses a partial read, a misspelt option and a misspelt figure in plain words", async () => {
    await expect(run(painting({ recipes: [RECIPE] }, { kinds: ["space"] }), { ...empty, elements: { l1: level } })).rejects.toThrow(/all: true/);
    await expect(run(painting({ recipes: [RECIPE], rooms: ["101"] }))).rejects.toThrow(/rooms/);
    await expect(run(painting({ recipes: [{ ...RECIPE, products: [{ product: "Paint", covrage: 1 }] }] }))).rejects.toThrow(/covrage/);
    await expect(run(painting({ recipes: [{ ...RECIPE, products: [{ product: "Paint", coats: 0 }] }] }))).rejects.toThrow(/cost.wallPaint: Recipe "a": "Paint": coats/);
  });
});
