// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- trim-stock
 * Fits a room's baseboard and crown into lengths you can buy, puts the list on a sheet as a live block, then widens
 * the door. The stock lengths, saw cut and allowance are examples. Use your supplier's lengths and your own saw.
 */
import { building, cost, defineScript, documents, units } from "@permitzip/bim-script";

const STOCK_MM = [2400, 3600, 4800, 6000];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "A-1145", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Build a sample office and list its trim to buy and cut on a new sheet." });
    const level = building.level(ctx, { name: "Trim stock level", elevation: units.m(100) });
    const walls = building.walls(ctx, {
      level, height: units.mm(3000), thickness: units.mm(200), closed: true,
      points: [{ x: units.m(0), y: units.m(0) }, { x: units.m(6), y: units.m(0) }, { x: units.m(6), y: units.m(4) }, { x: units.m(0), y: units.m(4) }],
    });
    const door = building.door(ctx, { wall: walls.element(1), along: units.m(2), width: units.mm(900), height: units.mm(2100) });
    building.opening(ctx, { wall: walls.element(3), along: units.m(4), width: units.mm(1000), height: units.mm(3000) });
    const room = building.spaceInWalls(ctx, { level, inside: { x: units.m(3), y: units.m(2) }, number: "101", name: "Office" });

    const tell = (title: string) => {
      const t = cost.trimStock(ctx, {
        spaceIds: [room], baseboardHeight: units.mm(100), crown: { top: units.mm(2700), height: units.mm(90) },
        stockLengths: STOCK_MM.map((x) => units.mm(x)), kerf: units.mm(3), allowance: units.mm(20),
      });
      ctx.report(title, { complete: t.complete, trim: t.lines.map((l) => ({
        trim: l.trim,
        buy: l.buy.map((b) => `${b.count} at ${b.stockMm} mm`),
        cut: l.plan.sticks.map((s) => `${s.stockMm}: ${s.pieces.map((p) => `${p.key} ${Math.round(p.lengthMm)}`).join(", ")}`),
        leastForTheseCuts: l.plan.least,
      })) });
    };
    tell("With a 900 mm door");

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "TRIM TO BUY AND CUT" });
    documents.placeCalcBlock(ctx, sheet, "architecture.trim_stock", { x: units.mm(20), y: units.mm(20) }, {
      subjectId: room, title: "OFFICE 101: TRIM TO BUY AND CUT",
      options: { baseboardHeightMm: 100, crownTopMm: 2700, crownHeightMm: 90, stockMm: STOCK_MM.join(", "), kerfMm: 3, allowanceMm: 20 },
    });

    // The block on the sheet follows this. Nothing on it is typed again.
    building.resizeOpening(ctx, door, { width: units.mm(1800) });
    tell("With an 1800 mm door");
    ctx.label("Office trim to buy and cut");
  },
});
