/**
 * @jest-environment node
 *
 * The wood member catalog in a model: a saved header that used a record goes
 * stale when the record changes, the two checks that read it, search, the
 * sheet, and what a guest gets.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { memberCatalogSheetSpec, type HoleTable, type MemberCatalog, type MemberRecord } from "@permitzip/bim-pack-structural";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type WoodProductCatalogInfo } from "@permitzip/bim-script";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE];
const { ft, in: inch } = units;

const compared = { status: "compared_with_document" as const, on: "2026-12-01" };
const LUMBER: MemberRecord = {
  values: { family: "sawn_lumber", species: "TEST species", grade: "No. 2", fb_psi: 900, fv_psi: 150, fc_psi: 1300, fc_perp_psi: 500, e_psi: 1_500_000, emin_psi: 550_000, size_factors: { "2x6": { fb: 1.3, fc: 1.1 }, "2x8": { fb: 1.2, fc: 1.05 }, "2x10": { fb: 1.1, fc: 1 } } },
  table: "Table 1", verification: compared,
};
const HOLES: HoleTable = {
  source: "Table 9", measuredFrom: "support_face", measuredTo: "hole_edge", minSpacing: { inches: 12, timesLarger: 2 }, minEdgeIn: 0.25,
  rows: [{ shape: "round", maxHeightIn: 4, minFromSupportIn: 12 }, { shape: "round", maxHeightIn: 8, minFromSupportIn: 48, maxSpanFt: 18 }, { shape: "rectangular", maxHeightIn: 6, maxWidthIn: 12, minFromSupportIn: 60, maxSpanFt: 18, zone: "middle third" }],
};
const JOIST: MemberRecord = {
  values: { family: "i_joist", product: "TJ", depth_in: 11.875, flange_width_in: 2.5, moment_ftlb: 4000, shear_lb: 1500, end_reactions: [{ bearing_in: 1.75, web_stiffeners: false, lb: 1000 }, { bearing_in: 3.5, web_stiffeners: true, lb: 1300 }], ei_lb_in2: 3e8, shear_stiffness_lb: 6e6 },
  table: "Table 3", verification: { status: "not_compared" }, limitations: ["Dry service only"], holes: HOLES,
};
const LVL: MemberRecord = {
  values: { family: "lvl", product: "2.0E", fb_psi: 2600, fv_psi: 285, fc_psi: 2500, fc_perp_psi: 750, e_psi: 2_000_000, emin_psi: 1_016_000, thicknesses_in: [1.75], volume_factors: { "9.25": 1.04, "11.875": 1 } },
  table: "Table 2", verification: compared,
};
const CATALOG: MemberCatalog = {
  source: { maker: "Test Wood Co. (made up)", document: "TEST-1", revision: "Rev A", obtained: { how: "typed_from_document", statement: "Made up for this test." } },
  records: { "No. 2": LUMBER, "TJ 11-7/8": JOIST, "LVL 2.0E": LVL },
};
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((m, c) => {
  const r = executeCommand(m, c);
  if (!r.ok) throw new Error(r.error.message);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ readonly model: ModelState; readonly said: Readonly<Record<string, unknown>> }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:wood-products" }));
  return { model: output.kind === "edits" ? apply(model, output.batches) : model, said: Object.fromEntries((output.report ?? []).map((r) => [r.label, r.value])) };
}
const lint = (m: ModelState) => withModelStatePacks(m, () => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "struct.wood_design_review" || f.rule === "struct.wood_member_catalog_review").map((f) => `${f.rule.slice(7)} ${f.severity}: ${f.message}`); });

const NDS = { type: "record_determination", determinationId: "det-nds", subject: { kind: "model" }, key: "code_of_record.structural.nds", title: "NDS 2018", value: "NDS 2018", inputs: [{ key: "instrument", value: "NDS" }, { key: "edition", value: "2018" }, { key: "source_reference", value: "Test" }], reasoning: "Test.", decidedBy: "Test", decidedAt: "2026-12-01T12:00:00Z", edition: "2018", confidence: "high" } as Command;

describe("in a model", () => {
  /** A window's header in a 2x6 wall, designed and saved with a catalog's lumber. */
  const built = () => run(apply({ modelId: "wood-products", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [NDS]), (ctx) => {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(5.5), height: ft(9) });
    building.wallOpening(ctx, { id: "N1", wall, along: ft(10), sill: inch(36), width: ft(4), height: ft(4), mark: "N1" });
    structural.frameWall(ctx, { wall, id: "F1", studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x6", jacksPerSide: 1 });
    structural.woodProductCatalog(ctx, { id: "cat", level, ...CATALOG });
    const values = structural.woodProductValues(ctx, { catalog: "cat", record: "No. 2" });
    const design = structural.designWallHeader(ctx, { framing: "F1", opening: "N1", plies: [2], value_sets: [values], support: "simply_supported", dead_plf: 200, live_plf: 450, load_duration_factor: 1.15, self_weight: { density_pcf: 35 }, compression_edge: "continuously_braced", live_deflection_limit: 360, total_deflection_limit: 240 });
    structural.saveWoodDesign(ctx, design, { revision: "A", savedAt: "2026-12-26" });
  });
  const uses = async (m: ModelState) => ((await run(m, (ctx) => ctx.report("c", structural.woodProductCatalogs(ctx)))).said.c as readonly WoodProductCatalogInfo[])[0]!.uses;

  it("a revision marks the saved design that used the older record stale, and changes nothing else", async () => {
    const { model } = await built();
    expect(lint(model)).toEqual([]);
    expect(await uses(model)).toEqual([{ design: "F1--header-N1", member: "N1", record: "No. 2", status: "selected", stale: false, issue: null }]);
    const next = { source: { ...CATALOG.source, revision: "Rev B" }, records: { ...CATALOG.records, "No. 2": { ...LUMBER, values: { ...LUMBER.values, fb_psi: 850 } } } };
    const { model: after, said } = await run(model, (ctx) => { ctx.report("changes", structural.woodProductChanges(ctx, "cat", next)); structural.woodProductCatalog(ctx, { id: "cat", ...next }); });
    expect(said.changes).toEqual([{ record: "No. 2", change: "changed", fields: ["fb_psi"], lower: ["fb_psi: 900 to 850"], affects: ["F1--header-N1"] }]);
    expect(await uses(after)).toMatchObject([{ status: "selected", stale: true }]);
    expect(lint(after)).toEqual([expect.stringMatching(/^wood_design_review warning: The N1 header design is stale: It used an older record of No\. 2/)]);
    expect(after.elements["F1--header-N1"]).toEqual(model.elements["F1--header-N1"]);
  });

  it("finds a superseded document, values nobody compared, and a catalog that can't be read", async () => {
    const { model } = await built();
    const write = (c: MemberCatalog) => run(model, (ctx) => { structural.woodProductCatalog(ctx, { id: "cat", ...c }); }).then((r) => lint(r.model).sort());
    expect(await write({ ...CATALOG, source: { ...CATALOG.source, supersededBy: "TEST-2" } })).toEqual([expect.stringMatching(/wood_design_review warning: .*superseded by TEST-2/), expect.stringMatching(/member_catalog_review warning: .*superseded by TEST-2/)]);
    expect(await write({ ...CATALOG, records: { ...CATALOG.records, "No. 2": { ...LUMBER, verification: { status: "not_compared" } } } })).toEqual([expect.stringMatching(/wood_design_review warning: .*not compared with TEST-1/)]);
    const el = model.elements.cat!;
    const broken: ModelState = { ...model, elements: { ...model.elements, cat: { ...el, values: { "struct.member_catalog_source": "{" } } as BimElement } };
    expect(lint(broken).sort()).toEqual([expect.stringMatching(/wood_design_review warning: .*stale/), expect.stringMatching(/member_catalog_review error: .*can't be read/)]);
    // Damaged records are never an empty catalog: an edit that drops one value makes the whole catalog unreadable.
    expect(memberCatalogSheetSpec(broken, { template: "struct.wood_member_catalog", subjectId: "cat" } as never)).toMatchObject({ refused: expect.stringContaining("can't be read") });
  });

  it("searches, prints its records and holes, and gives a guest none of it", async () => {
    const { model } = await built();
    const { said } = await run(model, (ctx) => {
      const names = (f: Parameters<typeof structural.findWoodProducts>[1]) => structural.findWoodProducts(ctx, f).map((x) => x.record);
      ctx.report("found", [names({ family: ["lvl", "i_joist"], depthIn: 11.875 }), names({ atLeast: { fb_psi: 1000 } }), names({ text: "test species no. 2", size: "2x10" }), names({ compared: false }), names({ compared: true }), names({ holes: true }), names({ size: "2x14" })]);
    });
    expect(said.found).toEqual([["LVL 2.0E", "TJ 11-7/8"], ["LVL 2.0E"], ["No. 2"], ["LVL 2.0E", "No. 2", "TJ 11-7/8"], ["LVL 2.0E", "No. 2"], ["TJ 11-7/8"], []]);
    const sheet = memberCatalogSheetSpec(model, { template: "struct.wood_member_catalog", subjectId: "cat" } as never);
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.sections?.map((s) => s.rows.length)).toEqual([3, 3, 1]);
    expect(JSON.stringify(sheet.sections)).toContain("NOT COMPARED");
    expect(JSON.stringify(withModelStatePacks(model, () => playCopy(model)).model)).not.toMatch(/TEST-1|Test Wood|member_catalog_records|fb_psi/);
  });
});
