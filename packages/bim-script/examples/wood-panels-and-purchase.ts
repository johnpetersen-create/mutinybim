// SPDX-License-Identifier: Apache-2.0
/**
 * A house's sheathing, its nails, and what to buy.
 *
 * The two-story house of residential-house-setup, 40 ft x 24 ft, with a door
 * and windows.
 *
 * 1. Frame it from stated lumber.
 * 2. Lay the panels (structural.woodPanels): wall sheathing on end, starting on
 *    the framing, a floor deck and a roof deck across it. Each panel is cut to
 *    the openings and rakes in the model. Joints with no framing behind them
 *    are given in inches: that is the blocking the wall still needs. A plan
 *    at fine detail draws every nail where it is counted.
 * 3. State the lumber and the nailing between members, and read one purchase
 *    list (structural.woodPurchase). Each nail is counted where it goes.
 * 4. Add prices. One is a quotation for a stated number of panels.
 * 5. Widen a window. The panels, nails and studs follow, and the quotation
 *    says it is out of date.
 * 6. Write the list as CSV and read the prices back from it.
 *
 * Every size, nail, product and price is a SAMPLE. Not for construction.
 *
 * Run it: `npm run example -- wood-panels-and-purchase`.
 */
import { building, defineScript, documents, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building.
const X0 = 1900 * 12;
const Y0 = -420 * 12;
const L = 480;
const W = 288;
const LOWER = 120 - 0.75 - 9.25;
const UPPER = 96;
const E = 2.75;
const SOURCE = "SAMPLE structural notes S-001";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Frame a two-story house, lay its wall, floor and roof panels, count the nails and list what to buy with SAMPLE prices." },
  run(ctx) {
    const l1 = building.level(ctx, { name: "WP Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "WP Level 2", elevation: ft(10) });
    const at = (x: number, y: number) => ({ x: inch(X0 + x), y: inch(Y0 + y) });
    const wall = (level: string, from: [number, number], to: [number, number], height: number) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(height) });
    const outside = ([[l1, LOWER], [l2, UPPER]] as const).flatMap(([level, height]) => [
      wall(level, [E, E], [L - E, E], height), wall(level, [E, W - E], [L - E, W - E], height),
      wall(level, [E, E], [E, W - E], height), wall(level, [L - E, E], [L - E, W - E], height),
    ]);
    const middle = wall(l1, [E, W / 2], [L - E, W / 2], LOWER);
    building.door(ctx, { wall: outside[0] ?? "", along: ft(8), width: inch(36), height: inch(80) });
    const window = building.window(ctx, { wall: outside[0] ?? "", along: ft(24), width: inch(48), height: inch(48), sill: inch(32) });
    building.window(ctx, { wall: outside[5] ?? "", along: ft(20), width: inch(60), height: inch(42), sill: inch(36) });
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(L, 0), at(L, W), at(0, W)] });
    const roof = building.roof(ctx, { level: l2, form: "gable", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(UPPER + 7.25 * Math.sqrt(1.25) - 2 - 6), points: [at(0, -12), at(L, -12), at(L, W + 12), at(0, W + 12)] });
    const made = structural.applyHouseFraming(ctx, structural.proposeHouseFraming(ctx, {
      floors: { joistSize: "2x10", spacing: inch(16), maxSpan: ft(13), headerPlies: 2, trimmerPlies: 2 },
      roofs: { rafterSize: "2x8", spacing: inch(16), ridge: { kind: "beam", size: "3-2x12", postSize: "6x6", maxPostSpacing: ft(14) } },
      walls: { studSize: "2x6", studSpacing: inch(16), topPlates: 2, headerSize: "2-2x10", jacksPerSide: 1, kingsPerSide: 1, others: "non_bearing" },
      only: [...outside, middle, deck, roof],
    }));
    const framing = Object.values(made);
    const of = (kind: string) => Object.entries(made).filter(([k]) => k.startsWith(`${kind}:`)).map(([, id]) => id);
    const outer = outside.map((w) => made[`wall:${w}`] ?? "");

    // 2. Panels.
    const nails = (fastener: string) => ({ fastener, edgeIn: 6, fieldIn: 12, edgeDistanceIn: 0.375, source: SOURCE });
    const sheet = (name: string, thicknessIn: number) => ({ name, thicknessIn, lengthIn: 96, widthIn: 48, source: SOURCE });
    const spare = { percent: 5, source: "SAMPLE: the builder's allowance" };
    const panels = structural.woodPanels(ctx, { applications: [
      { id: "wall sheathing", sets: outer, face: "outside", panel: sheet("SAMPLE wall panel", 0.4375), strength: "along", start: "framing", edges: "unblocked", nailing: nails("8d SAMPLE"), kerfIn: 0.125, gapIn: 0.125, spare },
      { id: "floor deck", sets: of("floor"), face: "top", panel: sheet("SAMPLE floor panel", 0.75), strength: "across", staggerIn: 48, start: "framing", edges: "tongue_and_groove", nailing: nails("8d ring shank SAMPLE"), kerfIn: 0.125, gapIn: 0.125, spare },
      { id: "roof deck", sets: of("roof"), face: "top", panel: sheet("SAMPLE roof panel", 0.46875), strength: "across", staggerIn: 48, start: "framing", edges: "clips", nailing: nails("8d SAMPLE"), kerfIn: 0.125, gapIn: 0.125, spare },
    ] });
    const laid = () => {
      const p = structural.woodPanelsOf(ctx, panels);
      return {
        faces: p.faces.map((f) => `${f.application}, ${f.side}: ${f.netSqFt} of ${f.grossSqFt} sq ft in ${f.panels.length} pieces`),
        buy: p.buy.map((b) => `${b.panel}: ${b.sheets} panels and ${b.spare} spare for ${b.pieces} pieces (never under ${b.leastSheets})`),
        nails: p.fasteners.map((n) => `${n.application}: ${n.edge} at panel edges, ${n.field} between`), open: p.findings.map((f) => `${f.severity}: ${f.message}`),
      };
    };
    ctx.report("1. Panels", laid());
    documents.planView(ctx, { name: "WP Floor Panel Nailing", level: l2, discipline: "structure", scale: 24, detailLevel: "fine" });

    // 3. Lumber, nails between members, and the list.
    const stockIn = [96, 120, 144, 168, 192, 240];
    const order = structural.lumberOrder(ctx, {
      sets: framing, kerfIn: 0.125,
      materials: [{ id: "framing", sizes: ["2x6", "2x8", "2x10", "2x12", "6x6"], species: "SPF", grade: "No. 2", stockIn, source: SOURCE }],
      joined: { roles: ["bottom_plate", "top_plate", "rim_joist", "band_joist", "ridge_beam"], minPieceIn: 48, source: "SAMPLE note: joints as detailed" },
    });
    const list = structural.woodPurchase(ctx, {
      framing, lumberOrders: [order], panels: [panels],
      fastening: [
        { id: "studs", joint: "Stud to plates", roles: ["stud", "king_stud", "cripple", "tee_backing", "end_stud", "corner_stud"], fastener: "16d SAMPLE", per: "end", count: 2, source: SOURCE },
        { id: "jacks", joint: "Jack to king", roles: ["jack_stud"], fastener: "10d SAMPLE", per: "length", everyIn: 12, source: SOURCE },
        { id: "plates", joint: "Plate to plate and floor", roles: ["top_plate", "bottom_plate"], fastener: "16d SAMPLE", per: "length", everyIn: 16, source: SOURCE },
        { id: "headers", joint: "Header plies", roles: ["header"], fastener: "10d SAMPLE", per: "seam", everyIn: 16, rows: 2, source: SOURCE },
        { id: "header ends", joint: "Header and sill to king", roles: ["header", "sill"], fastener: "16d SAMPLE", per: "end", count: 4, source: SOURCE },
        { id: "seats", joint: "Joist or rafter to plate", roles: ["joist", "rafter"], fastener: "8d common SAMPLE", per: "seat", count: 3, source: SOURCE },
        { id: "rim", joint: "Rim to joists", roles: ["rim_joist", "band_joist", "blocking"], fastener: "16d SAMPLE", per: "end", count: 3, source: SOURCE },
        { id: "ridge", joint: "Ridge plies", roles: ["ridge_beam"], fastener: "16d SAMPLE", per: "seam", everyIn: 12, rows: 2, source: SOURCE },
      ],
      fastenedElsewhere: [{ roles: ["post"], source: "SAMPLE detail 5/S-501" }],
      fastenerAllowance: { percent: 5, source: "SAMPLE: the builder's allowance" },
    });
    const buying = (keep: (key: string) => boolean = () => true) => {
      const p = structural.woodPurchaseOf(ctx, list);
      return { complete: p.complete, priced: p.priced, lines: p.lines.filter((l) => keep(l.key)).map((l) => `${l.key}: measured ${l.measured.quantity} ${l.measured.unit}, buy ${l.buy}${l.allowance ? ` (${l.allowance} spare)` : ""}, ${l.price.amount === undefined ? l.price.status : `${l.price.amount} ${l.price.currency} ${l.price.kind}`}`), totals: p.totals, open: p.findings.map((f) => `${f.severity}: ${f.message}`) };
    };
    ctx.report("2. To buy, with no prices", buying());

    // 4. Prices, as a supplier would give them. Lines left without one stay marked.
    const lines = structural.woodPurchaseOf(ctx, list).lines;
    const row = { supplier: "SAMPLE Lumber Co.", currency: "USD", source: "SAMPLE price sheet", date: "2026-12-20" };
    const wallPanel = lines.find((l) => l.key.startsWith("panel/SAMPLE wall"));
    structural.woodPrices(ctx, list, { asOf: "2026-12-26", rows: [
      ...lines.filter((l) => l.group === "lumber").map((l) => ({ ...row, item: l.key, unit: "bd_ft" as const, price: 0.9, kind: "list" as const })),
      ...lines.filter((l) => l.group === "fasteners").map((l) => ({ ...row, item: l.key, unit: "pack" as const, perPack: 1000, price: 40, kind: "estimate" as const })),
      ...(wallPanel ? [{ ...row, item: wallPanel.key, unit: "ea" as const, price: 18.5, kind: "quote" as const, quoted: wallPanel.buy, revision: "Q-1", validUntil: "2027-01-31" }] : []),
    ] });
    ctx.report("3. With prices", buying());

    // 5. Change the house.
    ctx.edit({ type: "set_opening_size", elementIds: [window], widthMm: 12 * 304.8 });
    structural.frameWall(ctx, { wall: outside[0] ?? "", id: outer[0] ?? "", studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x12", jacksPerSide: 2, kingsPerSide: 1 });
    ctx.report("4. A 12 ft window", { panels: laid().buy, list: buying((k) => k.startsWith("panel/SAMPLE wall") || k.startsWith("fastener/")) });

    // 6. Out to a supplier and back.
    const back = structural.woodPricesFromCsv(ctx, structural.woodPurchaseOf(ctx, list).csv);
    ctx.report("5. Prices read back from the CSV", { rows: back.rows.length, refused: back.refused });
    ctx.label(`Panels, nails and a purchase list for a house, ${middle ? "with its middle wall" : ""}. SAMPLE products and prices, not for construction.`);
  },
});
