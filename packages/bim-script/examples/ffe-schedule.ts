// SPDX-License-Identifier: Apache-2.0
/**
 * An FF&E schedule from furniture types.
 *
 * Builds two small rooms, an open office and a meeting room, and three
 * furniture types. Each type carries its FF&E values: tag, vendor, item code,
 * finish, fabric and the vendor's stated size, which is kept apart from the
 * modelled box. The meeting table has no item code on purpose, so it is
 * counted as missing, never filled in. The read gives each item's quantity
 * and the rooms it stands in, worked out from where each piece stands. A live
 * schedule prints the same items on sheet A-1161.
 *
 * The chair and the desk give a lead time with the quote it came from. The desk
 * quotes an older revision than the one listed as current, so it reads stale.
 * The table gives no lead time, so it is counted as missing.
 *
 * Vendor names and codes are invented and only illustrate the fields. No
 * prices are stored in the model.
 *
 * Run: npm run example -- ffe-schedule
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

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
    ctx.note({ publicNote: "Store FF&E values on furniture types and print an FF&E schedule with counts by room." });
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

    // Only the two sample rooms: a real model would leave rooms out to read every piece.
    const ffe = building.ffeSchedule(ctx, { rooms: [office, meeting], current: [{ source: "Example quote Q-118", revision: "B" }, { source: "Example quote Q-204", revision: "B" }] });
    ctx.report("FF&E schedule", ffe.rows.map((r) => ({
      tag: r.tag, item: r.name, vendor: r.vendor, itemCode: r.itemCode, finish: r.finish, quantity: r.quantity,
      rooms: r.rooms.map((x) => `${x.number} ${x.name} x${x.quantity} (${x.basis})`),
    })));
    ctx.report("Blank values, counted by item", ffe.missing);
    ctx.report("Lead times and their sources", ffe.rows.map((r) => ({ tag: r.tag, leadTime: r.procurement.leadTime, source: r.procurement.source, sourceStatus: r.procurement.sourceStatus, missing: r.procurement.missing })));

    const schedule = documents.ffeSchedule(ctx, { name: "FF&E schedule (sample)", rooms: [office, meeting], procurement: true });
    const sheet = documents.sheet(ctx, { number: "A-1161", name: "FF&E SCHEDULE (SAMPLE)", discipline: "architecture" });
    documents.place(ctx, sheet, schedule, { x: mm(200), y: mm(150) });
    ctx.label("FF&E schedule from furniture types");
  },
});
