// SPDX-License-Identifier: Apache-2.0
/**
 * An FF&E schedule from furniture types and placed library parts, with lead-time
 * long-lead flagging, a live finish legend, and CSV export.
 *
 * Builds two small rooms, an open office and a meeting room, three furniture
 * element types, and one placed library part (an open-shelf credenza). Each
 * type or placed library part carries its FF&E values: tag, vendor, item code,
 * finish, fabric and the vendor's stated size, which is kept apart from the
 * modelled box. The meeting table has no item code on purpose, so it is
 * counted as missing, never filled in. The read gives each item's sourceKind,
 * quantity and the rooms it stands in, worked out from where each piece stands.
 *
 * The chair, desk and library credenza give sourced lead times. Against an
 * 8-week long-lead threshold, the 10-week desk and 12-week credenza flag as
 * LONG LEAD; the 6-week chair and the table with no lead time do not (missing
 * lead times are never guessed). The desk also quotes an older revision than
 * current, so it reads stale.
 *
 * Sheet A-1161 places the live FF&E schedule beside a live FF&E finish legend
 * block (`architecture.ffe_finish_legend`), and the script reads the exact
 * RFC 4180 CSV text that `documents.exportModel(ctx, { format: "csv", scope: { view } })`
 * exports.
 *
 * Vendor names and codes are invented and only illustrate the fields. No
 * prices are stored in the model.
 *
 * Run: npm run example -- ffe-schedule
 */
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

const { mm } = units;
// Clear of anything else in the model.
const X = 720_000, Y = 340_000;
const weeks = (n: number) => units.of("time", n, "wk");
const at = (x: number, y: number) => ({ x: mm(X + x), y: mm(Y + y) });
const box = (x0: number, x1: number) => [at(x0, 0), at(x1, 0), at(x1, 5000), at(x0, 5000)];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Store FF&E values on furniture types and a placed library part, print a live FF&E schedule with long-lead flags beside a finish legend, and preview its CSV." });
    const level = building.level(ctx, { name: "FF&E sample", elevation: mm(0) });
    const office = building.space(ctx, { level, number: "FFE-201", name: "Open office", outline: box(0, 7000) });
    const meeting = building.space(ctx, { level, number: "FFE-202", name: "Meeting", outline: box(7000, 12000) });

    // Illustrative values, invented for the example.
    const type = (typeId: string, name: string, values: Parameters<typeof building.ffeValues>[0]) =>
      ctx.edit({ type: "create_element_type", typeId, name, forKinds: ["component"], values: building.ffeValues(values) });
    type("ffe-chair", "Task chair", { tag: "CH-1", vendor: "Example Seating Co.", itemCode: "TC-200", finish: "Graphite mesh", fabric: "Charcoal knit", vendorSize: { width: units.in(26), depth: units.in(25), height: units.in(40) }, leadTime: weeks(6), source: "Example quote Q-118", sourceRevision: "B" });
    type("ffe-desk", "Workstation desk", { tag: "DK-1", vendor: "Example Office Works", itemCode: "WD-1560", finish: "White laminate", vendorSize: { width: units.in(60), depth: units.in(30), height: units.in(29) }, leadTime: weeks(10), source: "Example quote Q-204", sourceRevision: "A" });
    type("ffe-table", "Meeting table", { tag: "TB-1", vendor: "Example Tables Ltd.", finish: "White oak" });

    const piece = (typeId: string, label: string, x: number, y: number, w: number, d: number, h: number) =>
      building.furniture(ctx, { level, label, typeId, at: at(x, y), width: mm(w), depth: mm(d), height: mm(h) });
    for (const x of [1500, 3500, 5500]) {
      piece("ffe-desk", "Workstation desk", x, 1500, 1500, 750, 740);
      piece("ffe-chair", "Task chair", x, 2400, 650, 650, 1000);
    }
    piece("ffe-table", "Meeting table", 9500, 2500, 2400, 1100, 740);
    for (const [x, y] of [[8800, 1600], [10200, 1600], [8800, 3400], [10200, 3400]] as const) piece("ffe-chair", "Task chair", x, y, 650, 650, 1000);

    // A placed library part carrying FF&E values and a 12-week sourced lead time.
    const credenzaType = parts.part("Storage credenza", { type: "Two-bay oak", category: "generic" });
    credenzaType.box({ length: mm(450), width: mm(1600), height: mm(760) });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "ffe-credenza", definition: credenzaType.build() }] });
    parts.setLeadTime(ctx, "ffe-credenza", { weeks: 12, source: "Example millwork quote Q-310" });
    const credenza = equipment.place(ctx, { id: "ffe-credenza-1", level, type: "ffe-credenza", at: at(11000, 2500), mark: "CR-1" });
    ctx.edit({
      type: "set_element_values",
      elementIds: [credenza.id],
      values: building.ffeValues({ tag: "CR-1", vendor: "Example Millwork Co.", itemCode: "MW-160", finish: "White oak", vendorSize: { width: units.in(63), depth: units.in(18), height: units.in(30) } }),
    });

    // Only the two sample rooms: a real model would leave rooms out to read every piece.
    const ffe = building.ffeSchedule(ctx, {
      rooms: [office, meeting],
      current: [{ source: "Example quote Q-118", revision: "B" }, { source: "Example quote Q-204", revision: "B" }],
      longLeadOver: weeks(8),
    });
    ctx.report("FF&E schedule", ffe.rows.map((r) => ({
      tag: r.tag, item: r.name, sourceKind: r.sourceKind, vendor: r.vendor, itemCode: r.itemCode, finish: r.finish, quantity: r.quantity,
      rooms: r.rooms.map((x) => `${x.number} ${x.name} x${x.quantity} (${x.basis})`),
    })));
    ctx.report("Blank values, counted by item", ffe.missing);
    ctx.report("Lead times and their sources", ffe.rows.map((r) => ({
      tag: r.tag, leadTime: r.procurement.leadTime, source: r.procurement.source, sourceStatus: r.procurement.sourceStatus, longLead: r.procurement.longLead, missing: r.procurement.missing,
    })));

    const legend = building.ffeFinishLegend(ctx, { rooms: [office, meeting] });
    ctx.report("FF&E finish legend", legend.entries.map((e) => ({
      finish: e.finish, tags: e.tags, vendors: e.vendors, quantity: e.quantity,
    })));

    const schedule = documents.ffeSchedule(ctx, { name: "FF&E schedule (sample)", rooms: [office, meeting], procurement: true, longLeadOver: weeks(8) });
    const csv = documents.scheduleCsv(ctx, schedule);
    ctx.report("FF&E schedule CSV summary", { rows: csv.rows, headings: csv.columns.map((c) => c.csv) });

    const sheet = documents.sheet(ctx, { number: "A-1161", name: "FF&E SCHEDULE (SAMPLE)", discipline: "architecture" });
    documents.place(ctx, sheet, schedule, { x: mm(200), y: mm(180) });
    documents.placeCalcBlock(ctx, sheet, "architecture.ffe_finish_legend", { x: mm(200), y: mm(60) }, { title: "FF&E FINISH LEGEND", options: { roomIds: `${office},${meeting}` } });
    ctx.label("FF&E schedule, library parts and finish legend");
  },
});
