// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, cost, defineScript, rendering, runScript, sliceModel, units, type CatalogMatchSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/catalog-match";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "catalog-match-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "A-1153" }, scriptHash: "sha256:catalog-match-kit" }));
}
const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { ctx.report("read", cost.catalogMatch(ctx, spec as CatalogMatchSpec)); } });
const catalog = { id: "list", revision: "1", source: "made up", records: [{ id: "P-1", fits: ["primer"] }] };

describe("cost.catalogMatch", () => {
  it.each(["map materials to products", "product catalog", "product number"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("cost.catalogMatch");
  });

  it("runs its example: to choose, chosen, then an older revision", async () => {
    const reports = ((await run(example)).report ?? []).map((r) => r.value) as { status: string; areaM2: number; record: string | null }[][];
    expect(reports.map((r) => r.map((x) => x.status))).toEqual([["to_choose", "missing"], ["chosen", "missing"], ["revision_changed", "missing"]]);
    // 5 × 3 m of board on both faces.
    expect(reports[1]?.[0]).toMatchObject({ areaM2: 30, record: "GB-16" });
  });

  it("requires a pick for framing without counting its space as solid material", async () => {
    const out = await run(defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const { m, mm } = units;
        const component = "project.studs";
        rendering.defineMaterial(ctx, { id: component, name: "Studs", category: "framing", color: "#aaaaaa" });
        rendering.defineLayerSet(ctx, { id: "project.frame", name: "Frame", layers: [{ material: component, thickness: mm(150), studSpace: true }] });
        const level = building.level(ctx, { name: "Ground", elevation: m(0) });
        const wall = building.wall(ctx, { level, from: { x: m(0), y: m(0) }, to: { x: m(5), y: m(0) }, thickness: mm(150), height: m(3), values: { "material.layer_set": "project.frame" } });
        const spec = { elementIds: [wall], catalogs: [{ ...catalog, records: [{ id: "S-1", fits: [component] }] }] };
        ctx.report("Open", cost.catalogMatch(ctx, spec));
        ctx.report("Picked", cost.catalogMatch(ctx, { ...spec, picks: [{ component, catalog: catalog.id, record: "S-1", revision: catalog.revision }] }));
      },
    }));
    const stud = { component: "project.studs", name: "Studs", areaM2: null };
    expect(out.report?.[0]?.value).toMatchObject({ complete: false, notMeasured: [], matches: [{ ...stud, status: "to_choose" }] });
    expect(out.report?.[1]?.value).toMatchObject({ complete: true, unusedPicks: [], matches: [{ ...stud, status: "chosen" }] });
  });

  it("matches a paint recipe's products, which are in no layer", async () => {
    const picks = [{ component: "primer", catalog: "list", record: "P-1", revision: "1" }];
    const out = await run(asking({ catalogs: [catalog], picks, elementIds: [], components: ["primer", "topcoat"] }));
    expect(out.report?.[0]?.value).toMatchObject({ complete: false, matches: [{ component: "primer", status: "chosen", areaM2: null }, { component: "topcoat", status: "missing" }] });
  });

  it("refuses a matching record and pick whose line number procurement cannot accept", async () => {
    const record = "GB-16 ";
    const catalogs = [{ ...catalog, records: [{ id: record, fits: ["primer"] }] }];
    const picks = [{ component: "primer", catalog: catalog.id, record, revision: catalog.revision }];
    await expect(run(asking({ catalogs, picks, elementIds: [], components: ["primer"] }))).rejects.toThrow(/record/i);
  });

  it("refuses in plain words", async () => {
    await expect(run(asking({ catalogs: [null] }))).rejects.toThrow(/each catalog/);
    await expect(run(asking({ catalogs: [{ ...catalog, records: [null] }] }))).rejects.toThrow(/each record/);
    await expect(run(asking({ catalogs: [catalog], picks: [null] }))).rejects.toThrow(/each pick/);
    await expect(run(asking({ catalogs: [{ ...catalog, records: [{ id: "B-1", name: 123, fits: ["board"] }] }] }))).rejects.toThrow(/name/);
    await expect(run(asking({ catalogs: [catalog], components: new Array<string>(1) }))).rejects.toThrow(/lists of ids/);
    await expect(run(asking(undefined))).rejects.toThrow(/give catalogs/);
    await expect(run(asking({ catalogs: [catalog], price: 1 }))).rejects.toThrow(/price/);
    await expect(run(asking({ catalogs: [{ ...catalog, revision: undefined }] }))).rejects.toThrow(/needs an id, a revision/);
    await expect(run(asking({ catalogs: [{ ...catalog, records: [{ id: "P-1" }] }] }))).rejects.toThrow(/an id and fits/);
    await expect(run(asking({ catalogs: [catalog], picks: [{ component: "primer", catalog: "list", record: "P-1" }] }))).rejects.toThrow(/the revision it was picked from/);
    await expect(run(asking({ catalogs: [catalog, catalog] }))).rejects.toThrow(/list is given as a catalog twice/);
  });
});
