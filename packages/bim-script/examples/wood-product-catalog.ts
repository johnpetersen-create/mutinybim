// SPDX-License-Identifier: Apache-2.0
/**
 * Lumber and engineered wood from a document the project may use: read,
 * searched, compared on a real girder, used in a saved design, and what
 * happens when the document is revised.
 *
 * A 24 ft x 16 ft framed floor on two bearing walls, with a girder and a post
 * at mid-depth.
 *
 * 1. structural.woodProductRecords reads a table of design values. One row in
 *    it is wrong on purpose: it is left out and named, not guessed.
 * 2. structural.woodProductCatalog keeps the rest with the document they are
 *    from, its revision and the terms the project has them on, and adds a
 *    maker's hole table to an I-joist.
 * 3. structural.findWoodProducts searches it, and
 *    structural.compareWoodProducts tries the lumber grades on the girder.
 * 4. structural.woodProductValues gives a design its values. The girder is
 *    designed and saved with them.
 * 5. structural.woodHoleRules reads the hole rows that hold for one span, and
 *    structural.catalogHoleRules gives them to the service check's own form.
 * 6. A revision lowers Fb. structural.woodProductChanges tells what it
 *    touches before it is written. Written, it changes no design: the saved
 *    girder reads as stale until it is designed again.
 *
 * The maker, the documents and every value are made up. Never use them.
 *
 * Run it: `npm run example -- wood-product-catalog`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const X0 = 1700 * 12;
const Y0 = -420 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const W = 288;
const D = 192;
const T = 2.75;
const SAMPLE = "SAMPLE: stated by the engineer for this example";

/** SAMPLE table: one row for each grade or product. The last row's shear value can't be read. */
const TABLE = `record,family,table,compared_on,species,grade,product,fb_psi,fv_psi,fc_psi,fc_perp_psi,e_psi,emin_psi,size_factors,thicknesses_in,volume_factors,depth_in,flange_width_in,moment_ftlb,shear_lb,end_reactions,ei_lb_in2,shear_stiffness_lb,limitations
SAMPLE No. 1,sawn_lumber,Table S1,2026-12-01,SAMPLE species,No. 1,,1100,150,1400,500,1600000,580000,2x10 fb 1.1 fc 1; 2x12 fb 1 fc 1,,,,,,,,,,
SAMPLE No. 2,sawn_lumber,Table S1,2026-12-01,SAMPLE species,No. 2,,800,150,1300,500,1500000,550000,2x10 fb 1.1 fc 1; 2x12 fb 1 fc 1,,,,,,,,,,
SAMPLE LVL 2.0E,lvl,Table S2,,,,2.0E,2600,285,2500,750,2000000,1016000,,1.75,9.25: 1.04; 11.875: 1,,,,,,,,Dry service only
SAMPLE J-20,i_joist,Table S3,2026-12-01,,,J-20,,,,,,,,,,11.875,2.5,4000,1500,1.75: 1000; 3.5 with stiffeners: 1300,300000000,6000000,Dry service only; Flanges are never cut
SAMPLE bad row,sawn_lumber,Table S1,,SAMPLE species,No. 3,,500,about 150,800,500,1300000,470000,2x10 fb 1.1,,,,,,,,,,
`;
const HOLES = {
  source: "Table S4, uniform loads", measuredFrom: "support_face" as const, measuredTo: "hole_edge" as const, minSpacing: { timesLarger: 2 }, minEdgeIn: 0.25, conditions: ["Flanges are never cut"],
  rows: [{ shape: "round" as const, maxHeightIn: 4, minFromSupportIn: 12 }, { shape: "round" as const, maxHeightIn: 8, minFromSupportIn: 48, maxSpanFt: 18 }, { shape: "rectangular" as const, maxHeightIn: 6, maxWidthIn: 12, minFromSupportIn: 60, maxSpanFt: 18, zone: "middle third of the span" }],
};

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "architecture.roof", "beam", "column", "component", "part", "determination", "struct.wood_design_record"] },
  parameters: {},
  notes: { publicNote: "Frame a small floor, read a SAMPLE table of wood design values into a catalog, compare the grades on the girder, design and save it, then revise the catalog and see which design is stale." },
  run(ctx) {
    for (const [key, instrument, edition, name] of [["asce7", "ASCE 7", "2022", "ASCE 7-22"], ["nds", "NDS", "2024", "NDS 2024"]] as const) {
      if (ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === `code_of_record.structural.${key}`)) continue;
      ctx.edit({
        type: "record_determination", determinationId: `det-code-structural-${key}-sample`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `Structural Code of Record: ${name} (SAMPLE)`, value: name,
        inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "low",
      });
    }
    const l1 = building.level(ctx, { name: "WP Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "WP Level 2", elevation: ft(10) });
    const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level: l1, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(110) });
    const walls = [wall([T, T], [W - T, T]), wall([T, D - T], [W - T, D - T]), wall([T, T], [T, D - T]), wall([W - T, T], [W - T, D - T])];
    for (const [i, y] of [T, D - T].entries()) building.footing(ctx, { level: l1, at: at(W / 2, y), width: inch(W + 24), depth: inch(24), thickness: inch(10), mark: `F${i + 1}` });
    for (const [i, x] of [T, W - T].entries()) building.footing(ctx, { level: l1, at: at(x, D / 2), width: inch(24), depth: inch(D - 24), thickness: inch(10), mark: `F${i + 3}` });
    building.footing(ctx, { level: l1, at: at(W / 2, D / 2), width: inch(36), thickness: inch(12), mark: "P1" });
    for (const w of walls) structural.frameWall(ctx, { wall: w, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing" });
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(W, 0), at(W, D), at(0, D)] });
    const floor = structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: walls, girders: [{ id: "G1", through: at(W / 2, D / 2), size: "4-2x10", posts: [ft(12)], postSize: "4x4", postBaseBelowJoists: inch(119.25) }], blockingAtSupports: true });
    const transfer = structural.gravityTransfer(ctx, { framing: [floor], floorLoads: { dead: { psf: 10, source: "SAMPLE dead load takeoff" }, live: { psf: 40, source: "SAMPLE: ASCE 7-22 Table 4.3-1" } } });

    // 1 and 2. The table, and the catalog it makes.
    const read = structural.woodProductRecords(ctx, TABLE);
    const joist = read.records["SAMPLE J-20"];
    const records: typeof read.records = { ...read.records, ...(joist ? { "SAMPLE J-20": { ...joist, holes: HOLES } } : {}) };
    const source = {
      maker: "Sample Wood Co. (made up)", document: "SAMPLE design values 0000", revision: "Rev A, 2026-01",
      obtained: { how: "typed_from_document" as const, statement: "Made up for this example. State here how the project came by the values and may use them." },
    };
    const catalog = structural.woodProductCatalog(ctx, { level: l1, source, records });
    ctx.report("1. Records read", { read: Object.keys(records), refused: read.refused.map((r) => `row ${r.row}, ${r.record}: ${r.why}`) });

    const file = structural.woodProductRecordsCsv(ctx, catalog);
    ctx.report("1b. Written out as a table", { rows: file.csv.trim().split("\n").length - 1, leftOut: file.leftOut.map((x) => `${x.record}: ${x.what}`), readBack: Object.keys(structural.woodProductRecords(ctx, file.csv).records) });

    // 3. Search, then try the lumber on one piece of the girder.
    const lumber = structural.findWoodProducts(ctx, { family: "sawn_lumber", size: "2x10" });
    const beam = structural.pathMembers(ctx, transfer).find((k) => k.startsWith("beam:") && k.includes("G1")) ?? "";
    const member = { transfer, member: beam, method: "ASD", bearing_length_in: 3.5, self_weight: "in_loads", top_edge: "continuously_braced", bottom_edge: "at_supports", live_deflection_limit: 360, total_deflection_limit: 240, creep_factor: 1.5, load_source: SAMPLE };
    const compared = structural.compareWoodProducts(ctx, lumber.map((x) => ({ catalog: x.catalog, record: x.record })), { member });
    ctx.report("2. Compared on the girder", compared.map((r) => `${r.record}: ${r.design?.status}${r.design?.maxUtilisation == null ? "" : ` at ${r.design.maxUtilisation}, ${r.design.governing}`}${r.design?.problems.length ? ` (${r.design.problems.join("; ")})` : ""}`));

    // 4. The engineer's own pick: here the first that passes.
    const pick = compared.find((r) => r.design?.status === "passes") ?? compared[0];
    if (!pick) return;
    const design = () => structural.designPathMember(ctx, { ...member, values: structural.woodProductValues(ctx, { catalog, record: pick.record }) });
    structural.saveWoodDesign(ctx, design(), { revision: "A", savedAt: "2026-12-26" });
    const status = () => structural.woodProductCatalogs(ctx).flatMap((c) => c.uses).map((u) => `${u.member}: ${u.record}, ${u.stale ? "stale" : u.status}${u.issue ? `. ${u.issue}` : ""}`);
    ctx.report("3. Designed and saved", status());

    // 5. The hole rows for a joist of this product, by its span.
    const joistValues = structural.woodProductValues(ctx, { catalog, record: "SAMPLE J-20" });
    const holes = (spanFt: number) => { const r = structural.woodHoleRules(ctx, joistValues, { depthIn: 11.875, spanFt }); return r.state === "stated" ? [...r.rules.rows.map((x) => `${x.shape} up to ${x.maxHeightIn} in.: ${x.minFromSupportIn} in. from a support`), ...r.rules.notes] : [r.why]; };
    ctx.report("4. Holes", { "16 ft": holes(16), "20 ft": holes(20) });
    ctx.report("4b. For structural.holeRules", structural.catalogHoleRules(ctx, joistValues, { members: ["SAMPLE J-20"], depth: inch(11.875), span: ft(16), flange: inch(1.5) }));

    // 6. Revision B lowers the bending value.
    const old = records[pick.record];
    if (!old) return;
    const next = { source: { ...source, revision: "Rev B, 2026-09" }, records: { ...records, [pick.record]: { ...old, values: { ...old.values, fb_psi: 750 } } } };
    ctx.report("5. What Rev B would change", structural.woodProductChanges(ctx, catalog, next).map((c) => `${c.record}: ${c.change} ${c.fields.join(", ")}. ${c.lower.join("; ")}. Used by ${c.affects.join(", ") || "nothing"}`));
    structural.woodProductCatalog(ctx, { id: catalog, ...next });
    ctx.report("6. Written, and no design changed", status());
    ctx.label(`Wood member catalog: ${Object.keys(records).length} SAMPLE records, ${lumber.length} tried on the girder. Made-up values, not for construction.`);
  },
});
