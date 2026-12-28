/**
 * @jest-environment node
 *
 * The connector catalog through the script kit, on the example's floor: what
 * is copied, chosen and flagged, and what is refused.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, renderCalcBlock, DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { compareConnectors, CONNECTOR_SHEET_ID, CONNECTOR_CATALOG_SHEET_ID, CONNECTOR_COMPARISON_SHEET_ID, connectorCatalogs, connectorCatalogSheetSpec, connectorComparisonSheetSpec, connectorSetOf, connectorSets, readConnectorCatalog } from "@permitzip/bim-pack-structural";
import { defineScript, runScript, sliceModel, structural, type ScriptContext } from "@permitzip/bim-script";
import example from "../../bim-script/examples/connector-catalog";

installFirstPartyAddOns();
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations"];
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<ModelState> {
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:connector-catalog" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 800));
  return withUpgradePolicy(() => true, () => output.batches.reduce((cur, cmd) => {
    const res = executeCommand(cur, cmd);
    if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
    return { ...res.model, revision: (cur.revision + 1) as Revision };
  }, model));
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));
const setOf = (m: ModelState) => connectorSetOf(m.elements, connectorSets(m.elements)[0]!)!;

/** The example's end: every product copied again at Rev B, none chosen again. */
let end: ModelState;
let set = "";
let catalog = "";
beforeAll(async () => {
  end = await runOn({ modelId: "catalog", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, example);
  set = connectorSets(end.elements)[0]!.id;
  catalog = connectorCatalogs(end.elements)[0]!.id;
}, 90_000);

describe("connector catalog", () => {
  it("ends the example at Rev B, with every choice stale and the lowered hanger over", () => {
    expect(setOf(end).connections.map((c) => [c.id, c.product?.revision, c.choice, c.status])).toEqual([["H1", "Rev B, 2026-09", "stale", "ok"], ["H2a", "Rev B, 2026-09", "stale", "over"], ["H2b", "Rev B, 2026-09", "stale", "ok"]]);
  });
  it("tracks unchosen catalogs in comparisons without widening the set’s own schedule", () => {
    const other = asElementId("catalog-alt");
    const el = end.elements[catalog]!;
    const model = { ...end, elements: { ...end.elements, [other]: { ...el, id: other } } };
    const reads = (template: string) => renderCalcBlock(model, { template }, asElementId(set)).dependsOn;
    expect(reads(CONNECTOR_COMPARISON_SHEET_ID)).toContain(other);
    expect(reads(CONNECTOR_SHEET_ID)).not.toContain(other);
  });
  it("tries each catalog once and keeps matching names from separate catalogs", () => {
    const a = asElementId("first-copy"), b = asElementId("second-copy");
    const source = end.elements[catalog]!;
    const elements = { ...end.elements, [a]: { ...source, id: a }, [b]: { ...source, id: b } };
    const compare = (ids: string[]) => compareConnectors(elements, elements[set]!, "H1", ids)!;
    const once = compare([a]);
    expect(once.some((row) => row.catalog === a && row.productId === null)).toBe(true);
    expect(compare([a, a])).toEqual(once);
    const both = compare([a, b, a]).filter((row) => row.model === "SAMPLE-C210-2" && row.productId === null);
    expect(both.map((row) => row.catalog).sort()).toEqual([a, b]);
  });
  it("changes no design when a catalog is rewritten, and says so", async () => {
    const m = await run(end, (ctx) => {
      const c = structural.connectorCatalogs(ctx)[0]!;
      structural.connectorCatalog(ctx, { id: catalog, source: { ...c.source!, revision: "Rev C" }, records: Object.fromEntries(Object.entries(c.records).filter(([k]) => k !== "SAMPLE-B210-2")) });
    });
    expect(setOf(m).connections.map((c) => c.signature)).toEqual(setOf(end).connections.map((c) => c.signature));
    expect(setOf(m).findings.filter((f) => f.code.startsWith("catalog-")).map((f) => f.code).sort()).toEqual(["catalog-dropped", "catalog-revised"]);
  });
  it("flags a copy that was edited, a superseded document and a catalog that is gone", async () => {
    const edited = await run(end, (ctx) => {
      const el = connectorSetOf(end.elements, end.elements[set]!)!;
      const p = el.settings.library["SAMPLE-A210"]!;
      structural.connectors(ctx, { id: set, scope: el.settings.scope, connections: el.settings.connections, library: { ...el.settings.library, "SAMPLE-A210": { ...p, capacities: [{ direction: "down", lb: 9000, duration: 1 }] } } });
    });
    expect(setOf(edited).findings.map((f) => f.code)).toContain("catalog-edited");
    const superseded = await run(end, (ctx) => { const c = structural.connectorCatalogs(ctx)[0]!; structural.connectorCatalog(ctx, { id: catalog, source: { ...c.source!, supersededBy: "SAMPLE report 0001" }, records: c.records }); });
    expect(setOf(superseded).findings.filter((f) => f.code === "catalog-superseded")).toHaveLength(2);
    const gone: ModelState = { ...end, elements: Object.fromEntries(Object.entries(end.elements).filter(([id]) => id !== catalog)) };
    expect(setOf(gone).findings.filter((f) => f.code === "catalog-lost")).toHaveLength(2);
  });
  it("refuses to overwrite a product unasked, and forgets what was said of old conditions", async () => {
    await expect(run(end, (ctx) => { structural.adoptConnector(ctx, set, { catalog, model: "SAMPLE-A210" }); })).rejects.toThrow(/already has a product SAMPLE-A210/);
    await expect(run(end, (ctx) => { structural.adoptConnector(ctx, set, { catalog, model: "NONE" }); })).rejects.toThrow(/has no record NONE/);
    const met = { product: "C", source: "detail 3/S-501" };
    const m = await run(end, (ctx) => {
      structural.adoptConnector(ctx, set, { catalog, model: "SAMPLE-C210-2", as: "C" });
      expect(() => structural.chooseConnector(ctx, set, { connection: "H1", product: "C" })).toThrow(/doesn't say they are: Header at least 3 in\. thick/);
      structural.chooseConnector(ctx, set, { connection: "H1", product: "C", restrictionsMet: met.source });
    });
    expect(setOf(m).connections[0]).toMatchObject({ status: "ok", choice: "current" });
    const el = m.elements[set]!;
    const c = (x: ModelState) => setOf(x).settings.connections.find((k) => k.id === "H1")!;
    expect(c(m).restrictionsMet).toEqual(met);
    expect(connectorSetOf(m.elements, el)!.settings.library.C?.restrictions).toEqual(["Header at least 3 in. thick"]);
    const again = await run(m, (ctx) => {
      const cat = structural.connectorCatalogs(ctx)[0]!;
      structural.connectorCatalog(ctx, { id: catalog, source: cat.source!, records: { ...cat.records, "SAMPLE-C210-2": { ...cat.records["SAMPLE-C210-2"]!, restrictions: ["Header at least 3-1/2 in. thick"] } } });
      structural.adoptConnector(ctx, set, { catalog, model: "SAMPLE-C210-2", as: "C", replace: true });
    });
    expect(c(again).restrictionsMet).toBeUndefined();
  });
  it("lets a condition said to be met count for its own product only", async () => {
    const compare = async (product: string) => {
      const m = await run(end, (ctx) => {
        structural.adoptConnector(ctx, set, { catalog, model: "SAMPLE-C210-2" });
        structural.chooseConnector(ctx, set, { connection: "H1", product, restrictionsMet: "detail 3/S-501" });
      });
      return compareConnectors(m.elements, m.elements[set]!, "H1")!.find((r) => r.model === "SAMPLE-C210-2")?.fits;
    };
    expect(await compare("SAMPLE-C210-2")).toBe(true);
    expect(await compare("SAMPLE-B210-2")).toBe(false);
  });
  it("keeps a catalog's record apart from a library product that has its name", async () => {
    const [B, C] = ["SAMPLE-B210-2", "SAMPLE-C210-2"], as = `${catalog}|${C}`;
    const m = await run(end, (ctx) => {
      structural.adoptConnector(ctx, set, { catalog, model: B!, as });
      structural.chooseConnector(ctx, set, { connection: "H1", product: as, restrictionsMet: "detail 3/S-501" });
    });
    const rows = compareConnectors(m.elements, m.elements[set]!, "H1")!;
    expect(rows.find((r) => r.productId === as)).toMatchObject({ model: B, fits: true });
    const record = rows.filter((r) => r.productId === null && r.model === C);
    // What was confirmed for B says nothing of C's own condition.
    expect(record).toEqual([expect.objectContaining({ catalog, fits: false, why: expect.arrayContaining([expect.stringMatching(/Header at least 3 in\. thick/)]) })]);
    // Nor does a word given for a product with the name a trial goes by.
    const named = await run(end, (ctx) => {
      structural.adoptConnector(ctx, set, { catalog, model: B!, as: "catalog record" });
      structural.chooseConnector(ctx, set, { connection: "H1", product: "catalog record", restrictionsMet: "detail 3/S-501" });
    });
    expect(compareConnectors(named.elements, named.elements[set]!, "H1")!.find((r) => r.model === C)?.fits).toBe(false);
  });
  it("prints the records with their document, and the comparison with nothing chosen for anyone", () => {
    const cat = connectorCatalogSheetSpec(end, { template: CONNECTOR_CATALOG_SHEET_ID, subjectId: catalog } as never);
    const cmp = connectorComparisonSheetSpec(end, { template: CONNECTOR_COMPARISON_SHEET_ID, subjectId: set } as never);
    expect(JSON.stringify(cat)).toContain("SAMPLE report 0000");
    expect("sections" in cat && cat.sections?.[0]?.rows).toHaveLength(Object.keys(readConnectorCatalog(end.elements[catalog]!).catalog!.records).length);
    expect("sections" in cmp && cmp.sections?.find((x) => x.title === "Products tried on H1")?.rows.map((r) => [r[0]?.split(",")[0], r[4]])).toContainEqual(["SAMPLE-B210-2", "PASSES"]);
    expect(connectorCatalogSheetSpec(end, { template: CONNECTOR_CATALOG_SHEET_ID, subjectId: set } as never)).toEqual({ refused: "Pick a connector catalog for this block." });
  });
});
