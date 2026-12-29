// SPDX-License-Identifier: Apache-2.0
// Synthetic shop inputs only. Check the seam, connectors and diameter convention before cutting.
import { building, defineScript, mechanical, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "service_catalog"] },
  parameters: {},
  run(ctx) {
    const { mm } = units;
    ctx.note({ publicNote: "Lay out a synthetic round supply duct. Confirm the diameter convention and seam allowances with the shop before cutting." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Shop", elevation: mm(0) });
    const run = routes.along(ctx, {
      id: "round-stock", level, domain: "duct", system: { id: "roll-sa", kind: "supply_air" },
      height: mm(3200), size: routes.round(mm(300)), insulation: null,
      points: [{ x: mm(515000), y: mm(235000) }, { x: mm(518400), y: mm(235000) }],
    });
    // 300 mm inside diameter, 0.7 mm sheet. At mid-thickness the diameter is
    // 300.7 mm. Each blank is pi * 300.7 + 20 + 6 mm wide, with no extra end metal.
    const { name, report } = mechanical.saveDuctCutList(ctx, "Rolled supply", {
      elements: [run.segment(1)], marks: "RS",
      sheet: { gauge: "0.7 mm steel", thickness: mm(0.7), density: units.of("density", 7850, "kg/m3") },
      jointLength: mm(1500),
      round: { seam: "longitudinal", diameter: "inside", ends: "plain", minimumJointLength: mm(100), maxBlankWidth: mm(1200) },
      seam: { name: "Longitudinal lock", pocket: mm(20), flange: mm(6) },
      connector: { name: "Separate sleeve", allowance: mm(0), cornerNotch: mm(0) },
    });
    ctx.report("Rolled joints", report.rows);
    ctx.report("No blank", report.notLaidOut);
    ctx.report("Shop assumptions", report.basis);
    if (!report.notLaidOut.length) mechanical.exportDuctBlanks(ctx, { saved: name, unit: "mm" });
  },
});
