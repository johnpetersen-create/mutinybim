// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- storefront-panels
 * Lists a storefront's panes by size, puts the same list on a sheet as a live block, then moves a mullion.
 * The 12 mm the glass runs into the frame is an example input. Take the real figure from the frame's maker.
 */
import { building, defineScript, documents, units, type CurtainWallPanels } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "A-1133", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Add a storefront with a door and schedule its panes on a new sheet." });
    const level = building.level(ctx, { name: "Storefront level", elevation: units.mm(0) });
    // Clear of the Showcase's own storefronts, so a preview there adds one more beside them.
    const at = (x: number) => ({ x: units.mm(265_000 + x), y: units.mm(310_000) });
    const bars = (positions: readonly number[]) => ({ positions: positions.map((x) => units.mm(x)), width: units.mm(50), transoms: [units.mm(2400)] });
    const front = building.curtainWall(ctx, { level, height: units.mm(3300), thickness: units.mm(127), from: at(0), to: at(7200), mullions: bars([1800, 5400]) });
    building.door(ctx, { wall: front, along: units.mm(3600), width: units.mm(1000), height: units.mm(2100), mark: "SF-3" });

    const glassBite = units.mm(12);
    const tell = (title: string, t: CurtainWallPanels) => ctx.report(title, {
      sizes: t.sizes.map((s) => `${s.mark}: ${s.count} at ${s.widthMm} x ${s.heightMm}, glass ${s.glassWidthMm} x ${s.glassHeightMm} mm`),
      panes: t.panels.map((p) => `${p.at} ${p.mark}`),
      clearAreaM2: t.clearAreaM2,
      uprightsM: t.uprights.lengthMm / 1000,
      railsM: t.rails.lengthMm / 1000,
    });
    tell("As drawn", building.curtainWallPanels(ctx, front, { glassBite }));

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "STOREFRONT PANES" });
    documents.placeCalcBlock(ctx, sheet, "architecture.curtain_wall_panels", { x: units.mm(20), y: units.mm(20) }, { subjectId: front, title: "STOREFRONT PANES BY SIZE", options: { glassBiteMm: 12 } });

    // The block on the sheet follows this. Nothing on it is typed again.
    building.setMullions(ctx, front, bars([1500, 5400]));
    tell("After the first mullion moves 300 mm", building.curtainWallPanels(ctx, front, { glassBite }));
    ctx.label("Storefront with its panes scheduled");
  },
});
