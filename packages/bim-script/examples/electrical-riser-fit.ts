// SPDX-License-Identifier: Apache-2.0
/**
 * Fit an electrical riser to its sheet.
 *
 * One meter feeds one panel, and the panel feeds hardwired equipment
 * connections on the same level. None has a mark, so each prints its type's
 * name inside its box.
 *
 * Demonstrates, on `documents.diagram({ kind: "electrical_riser" })`:
 * - `maxWidthMm`: the columns tighten, then wrap onto rows. A line that wraps
 *   ends on a letter and starts from the same letter below, with the name of
 *   the panel it comes from;
 * - `hints.showLoads` with `hints.minLoadRatingA`: only the larger loads;
 * - `documents.printedSize`: the size each prints at, which places it.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- electrical-riser-fit`.
 */
import { defineScript, units, building, equipment, documents } from "@permitzip/bim-script";

const WIDTH_MM = 330;
const MARGIN_MM = 40;
const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  notes: { publicNote: "Draw one service and its hardwired loads as a riser that fits its sheet." },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    building.walls(ctx, { level, points: [at(0, 0), at(80, 0)], thickness: units.in(6), height: units.ft(10) });

    // 1. The meter feeds the panel. Every other load is on a 40 A breaker, the rest on 20 A.
    const meter = equipment.place(ctx, { id: "riser-ct", level, type: "builtin:ct-cabinet-meter-800-480@1", at: at(4, 12), values: { panel_name: "CT-R" } });
    const panel = equipment.place(ctx, { id: "riser-dp", level, type: "builtin:panelboard-225-480@3", at: at(12, 12), values: { panel_name: "DP-R" } });
    ctx.edit({ type: "create_service_link", linkId: "riser-feed", sourceId: meter.id, members: [{ elementId: panel.id }], electrical: { ratingA: 225, feederType: "F225" } });
    for (let i = 0; i < 12; i++) {
      const load = equipment.place(ctx, { id: `riser-load-${i + 1}`, level, type: "builtin:equipment-connection-2p@2", at: at(6 + i * 6, 0.5), onWall: "nearest", height: units.in(48), values: { voltage: 480 } });
      const slot = Math.floor(i / 2) * 4 + (i % 2) + 1;
      ctx.edit({ type: "create_service_link", linkId: `riser-ckt-${i + 1}`, sourceId: panel.id, positions: [slot, slot + 2], members: [{ elementId: load.id }], electrical: { ratingA: i % 3 === 0 ? 40 : 20 } });
    }

    // 2. The same service three ways: as drawn, fitted, and fitted with only the 40 A loads.
    const hints = { roots: [meter.id], showLoads: true };
    const asDrawn = documents.diagram(ctx, { name: "Electrical riser, as drawn", kind: "electrical_riser", hints });
    const fitted = documents.diagram(ctx, { name: "Electrical riser, fitted", kind: "electrical_riser", maxWidthMm: WIDTH_MM, hints });
    const large = documents.diagram(ctx, { name: "Electrical riser, 40 A and up", kind: "electrical_riser", maxWidthMm: WIDTH_MM, hints: { ...hints, minLoadRatingA: 40 } });

    // 3. The size each prints at places it, side by side.
    const sheet = documents.sheet(ctx, { number: "E-602", name: "ELECTRICAL RISER", discipline: "electrical" });
    const sizes = [fitted, large].map((view) => documents.printedSize(ctx, view));
    let left = MARGIN_MM;
    [fitted, large].forEach((view, i) => {
      const size = sizes[i]!;
      documents.place(ctx, sheet, view, { x: units.mm(left + size.widthMm / 2), y: units.mm(MARGIN_MM + size.heightMm / 2) });
      left += size.widthMm + 20;
    });

    const natural = documents.printedSize(ctx, asDrawn);
    ctx.report("As drawn (no width asked)", natural);
    ctx.report(`Fitted to ${WIDTH_MM} mm`, sizes[0]);
    ctx.report("40 A and up", sizes[1]);
    ctx.label(`Electrical riser fitted from ${Math.round(natural.widthMm)} mm to ${Math.round(sizes[0]!.widthMm)} mm wide on E-602`);
  },
});
