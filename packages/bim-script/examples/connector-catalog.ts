// SPDX-License-Identifier: Apache-2.0
/**
 * Wood connectors from a maker's document: read, compared, copied, chosen,
 * and what happens when the document is revised.
 *
 * A 24 ft x 16 ft framed floor with a stair hole, on two bearing walls. Its
 * hung headers and tail joists need hangers.
 *
 * 1. structural.connectorRecords reads a table of records. One row in it is
 *    wrong on purpose: that record is left out and named, not guessed.
 * 2. structural.connectorCatalog keeps the rest with the document they are
 *    from and the terms the project has them on, and when each was compared
 *    with it. structural.findConnectors searches it, and
 *    structural.connectorRecordsCsv writes it out again as the same table.
 * 3. structural.compareConnectors tries them all on each connection: the ones
 *    published only for denser wood, too small, or with a condition nobody has
 *    confirmed say so.
 * 4. structural.adoptConnector copies the ones the engineer picks into the
 *    set's library, and structural.chooseConnector chooses them.
 * 5. A revision lowers a capacity. structural.connectorCatalogChanges tells
 *    what it touches before it is written. Written, it changes no design: the
 *    product on the connection reads as out of date until it is copied again.
 *
 * The maker, the document and every value are made up. Never use them.
 *
 * Run it: `npm run example -- connector-catalog`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const X0 = 1600 * 12;
const Y0 = -420 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const W = 288;
const D = 192;
const T = 2.75;

/** SAMPLE table: one row for each capacity. The last record's fasteners can't be read. */
const TABLE = `model,use,basis,direction,capacity_lb,duration,sg,width_min_in,width_max_in,depth_min_in,depth_max_in,skew_max_deg,slope_max_deg,fasteners,restrictions,page,compared_on
SAMPLE-A210,joist_hanger,asd,down,640,1,0.42,1.5,1.5,7.25,9.25,0,0,8 x 10d common into header; 4 x 10d x 1-1/2 into joist,,p. 12,2026-01-15
SAMPLE-A210,joist_hanger,asd,up,310,1.6,0.42,,,,,,,,,,
SAMPLE-A210H,joist_hanger,asd,down,980,1,0.5,1.5,1.5,7.25,9.25,0,0,14 x 10d common into header; 6 x 10d x 1-1/2 into joist,,p. 12
SAMPLE-B210-2,joist_hanger,asd,down,1450,1,0.42,3,3.1,7.25,9.25,0,0,14 x 16d common into header; 6 x 16d common into joist,,p. 14,2026-01-15
SAMPLE-C210-2,joist_hanger,asd,down,1900,1,0.42,3,3.1,7.25,9.25,0,0,18 x 16d common into header; 8 x 16d common into joist,Header at least 3 in. thick,p. 15
SAMPLE-D210,joist_hanger,asd,down,700,1,0.42,1.5,1.5,7.25,9.25,0,0,eight nails,,p. 16
`;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "ceiling", "architecture.roof", "architecture.stair", "beam", "column", "component", "part", "determination"] },
  parameters: {},
  notes: { publicNote: "Frame a small floor, read a SAMPLE maker's connector table into a catalog, compare its hangers on the hung headers, copy and choose them, then revise the catalog and see what it touches." },
  run(ctx) {
    if (!ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.asce7")) ctx.edit({
      type: "record_determination", determinationId: "det-code-structural-asce7-sample", subject: { kind: "model" }, key: "code_of_record.structural.asce7", title: "Structural Code of Record: ASCE 7-22 (SAMPLE)", value: "ASCE 7-22",
      inputs: [{ key: "instrument", value: "ASCE 7" }, { key: "edition", value: "2022" }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
      reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2022", confidence: "low",
    });
    const l1 = building.level(ctx, { name: "CC Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "CC Level 2", elevation: ft(9) });
    const wall = (y: number) => building.wall(ctx, { level: l1, from: at(0, y), to: at(W, y), thickness: inch(5.5), height: inch(98) });
    const walls = [wall(T), wall(D - T)];
    for (const [i, y] of [T, D - T].entries()) building.footing(ctx, { level: l1, at: at(W / 2, y), width: inch(W + 24), depth: inch(24), thickness: inch(10), mark: `F${i + 1}` });
    for (const w of walls) structural.frameWall(ctx, { wall: w, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 });
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(W, 0), at(W, D), at(0, D)], holes: [[at(192, 30), at(240, 30), at(240, 84), at(192, 84)]] });
    const floor = structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: walls, headerPlies: 2, trimmerPlies: 2 });
    const transfer = structural.gravityTransfer(ctx, { framing: [floor], floorLoads: { dead: { psf: 10, source: "SAMPLE dead load takeoff" }, live: { psf: 40, source: "SAMPLE: ASCE 7-22 Table 4.3-1" } } });

    // 1 and 2. The table, and the catalog it makes.
    const { records, refused } = structural.connectorRecords(ctx, TABLE);
    const source = {
      maker: "Sample Connector Co. (made up)", document: "SAMPLE report 0000", revision: "Rev A, 2026-01",
      obtained: { how: "typed_from_document" as const, statement: "Made up for this example. State here how the project came by the values and may use them." },
    };
    const catalog = structural.connectorCatalog(ctx, { level: l1, source, records });
    ctx.report("1. Records read", { read: Object.keys(records), refused: refused.map((r) => `row ${r.row}, ${r.model}: ${r.why}`) });

    ctx.report("1b. Found: 1-1/2 in. joists, 600 lb down or more, compared with the document", structural.findConnectors(ctx, { use: "joist_hanger", fits: { widthIn: 1.5, depthIn: 9.25 }, atLeast: { direction: "down", lb: 600, basis: "asd" }, compared: true }).map((r) => `${r.model}, compared ${r.comparedOn}: ${r.words}`));
    const file = structural.connectorRecordsCsv(ctx, catalog);
    ctx.report("1c. Written out as a table", { rows: file.csv.trim().split("\n").length - 1, leftOut: file.leftOut.length, readBack: Object.keys(structural.connectorRecords(ctx, file.csv).records) });

    // 3. Where hangers are needed, and what fits there.
    const scope = { gravityTransfer: transfer, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } };
    const sg = { value: 0.42, source: "SAMPLE: SPF, NDS Table 12.3.3A" };
    const set = structural.connectors(ctx, { scope, library: {}, connections: [] });
    const hung = structural.connectorPoints(ctx, set, { hung: true });
    const headers = [...new Set(hung.filter((p) => p.widthIn === 3).map((p) => p.key))];
    const tails = (end: string) => hung.filter((p) => p.widthIn === 1.5 && p.end === end).map((p) => p.key);
    structural.connectors(ctx, { id: set, scope, library: {}, connections: [
      { id: "H1", at: { framing: floor, members: headers, end: "both" }, sg },
      ...(["a", "b"] as const).flatMap((end) => (tails(end).length ? [{ id: `H2${end}`, at: { framing: floor, members: tails(end), end }, sg }] : [])),
    ] });
    const connections = structural.connectorsOf(ctx, set).connections.map((c) => c.id);
    const compared = connections.map((id) => ({ id, rows: structural.compareConnectors(ctx, set, id, { catalogs: [catalog] }) }));
    ctx.report("2. Compared", Object.fromEntries(compared.map(({ id, rows }) => [id, rows.map((r) => `${r.model}: ${r.fits ? `passes at ${r.worst}` : `no, ${r.why[0] ?? ""}`}`)])));

    // 4. The engineer's own pick: here the first that passes.
    for (const { id, rows } of compared) {
      const pick = rows.find((r) => r.fits);
      if (!pick) continue;
      const library = structural.connectorCatalogs(ctx).flatMap((c) => c.uses).filter((u) => u.set === set).map((u) => u.product);
      const product = library.includes(pick.model) ? pick.model : structural.adoptConnector(ctx, set, { catalog, model: pick.model });
      structural.chooseConnector(ctx, set, { connection: id, product });
    }
    const status = () => { const s = structural.connectorsOf(ctx, set); return { connections: s.connections.map((c) => `${c.id}: ${c.model}, ${c.status} at ${c.worst}, ${c.choice}`), findings: s.findings.map((f) => `${f.severity}: ${f.message}`) }; };
    ctx.report("3. Chosen", status());

    // 5. Revision B lowers the single hanger's value.
    const next = {
      source: { ...source, revision: "Rev B, 2026-09" },
      records: { ...records, "SAMPLE-A210": { ...records["SAMPLE-A210"], capacities: [{ direction: "down" as const, lb: 90, duration: 1, sg: 0.42 }] } },
    } as Parameters<typeof structural.connectorCatalogChanges>[2];
    ctx.report("4. What Rev B would change", { changes: structural.connectorCatalogChanges(ctx, catalog, next).map((c) => `${c.model}: ${c.change} ${c.fields.join(", ")}. ${c.lower.join("; ")}. On ${c.affects.join(", ") || "nothing"}`) });
    structural.connectorCatalog(ctx, { id: catalog, ...next });
    ctx.report("5. Written, and nothing swapped", status());
    for (const u of structural.connectorCatalogs(ctx).flatMap((c) => c.uses)) if (u.set === set) structural.adoptConnector(ctx, set, { catalog, model: u.model, as: u.product, replace: true });
    ctx.report("6. Copied again: check and choose again", status());
    ctx.label(`Connector catalog: ${Object.keys(records).length} SAMPLE records, ${connections.length} connections. Made-up values, not for construction.`);
  },
});
