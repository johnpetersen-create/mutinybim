// SPDX-License-Identifier: Apache-2.0
/**
 * NFPA 70 (NEC 2023) Article 392 cable tray fill, Table 392.22(A)/(B) sizing,
 * §392.20 voltage separation barrier check, §392.80 ampacity adjustment, and
 * NEMA VE 1 structural load class calculation via `electrical.cableTrayNec392`
 * and `electrical.cableTrayNec392Block`.
 *
 * Places two side-by-side live calculation blocks on electrical sheet E-710:
 * 1. CT-1 — Mixed Power/Control Ladder Tray (18 in x 4 in, Table 392.22(A) Col 2)
 * 2. CT-2 — Feeder Single-Conductor Ladder Tray (24 in x 4 in, Table 392.22(B) Col 2,
 *    solid unventilated cover > 6 ft applying 0.95 ampacity derating)
 *
 * Run it: `npm run example -- cable-tray-fill-nec392`
 */
import { defineScript, documents, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["electrical.cable_tray_nec392"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "E-710", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("NEC 2023 Article 392 cable tray fill & NEMA VE 1 load class sheet");
    ctx.note({
      publicNote:
        "Size CT-1 (mixed multiconductor power/control ladder tray per NEC Table 392.22(A) Col 2) and CT-2 (single-conductor feeder ladder tray per NEC Table 392.22(B) Col 2 with 0.95 solid-cover ampacity derating), verify NEMA VE 1 working load classes at 12 ft support span, and place both live calculation blocks side-by-side on sheet E-710.",
    });

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "CABLE TRAY FILL & NEMA VE 1 CALCULATIONS",
      discipline: "electrical",
    });

    const ct1 = electrical.cableTrayNec392Block(ctx, {
      sheet,
      at: { x: units.mm(25), y: units.mm(25) },
      mark: "CT-1",
      title: "CT-1 MIXED POWER/CONTROL LADDER TRAY (NEC 392.22(A) COL 2)",
      textSize: units.mm(2.2),
      inputs: {
        mark: "CT-1",
        tray_type: "ladder",
        tray_width_in: 18,
        tray_depth_in: 4,
        covered_unventilated: false,
        future_spare_pct: 20,
        support_span_ft: 12,
        cables: [
          {
            label: "3/C 250 kcmil Cu Type TC-ER",
            cable_category: "multiconductor_4_0_and_larger",
            count: 4,
            outer_diameter_in: 1.65,
            weight_lb_per_ft: 2.95,
            voltage_class: "power_600v",
          },
          {
            label: "4/C #10 AWG Cu Type TC",
            cable_category: "multiconductor_smaller_than_4_0",
            count: 24,
            outer_diameter_in: 0.56,
            weight_lb_per_ft: 0.25,
            voltage_class: "power_600v",
          },
        ],
      },
    });

    const ct2 = electrical.cableTrayNec392Block(ctx, {
      sheet,
      at: { x: units.mm(430), y: units.mm(25) },
      mark: "CT-2",
      title: "CT-2 FEEDER SINGLE-CONDUCTOR LADDER TRAY (NEC 392.22(B) COL 2)",
      textSize: units.mm(2.2),
      inputs: {
        mark: "CT-2",
        tray_type: "ladder",
        tray_width_in: 24,
        tray_depth_in: 4,
        covered_unventilated: true,
        future_spare_pct: 20,
        support_span_ft: 12,
        cables: [
          {
            label: "1/C 1000 kcmil Cu XHHW-2",
            cable_category: "single_conductor_1000_kcmil_and_larger",
            count: 3,
            outer_diameter_in: 1.38,
            weight_lb_per_ft: 3.45,
            voltage_class: "power_600v",
          },
          {
            label: "1/C 500 kcmil Cu XHHW-2",
            cable_category: "single_conductor_250_to_900_kcmil",
            count: 12,
            outer_diameter_in: 0.99,
            weight_lb_per_ft: 1.75,
            voltage_class: "power_600v",
          },
        ],
      },
    });

    const refCount = ctx.calcs().find((c) => c.id === "electrical.cable_tray_nec392")?.references.count ?? 0;

    ctx.report("NEC 392 cable tray summary", {
      sheet: params.sheet,
      referenceCases: refCount,
      ct1: {
        itemId: ct1.itemId,
        status: ct1.result.status,
        fillPct: ct1.result.fillUtilizationPct,
        sparePct: ct1.result.spareCapacityPct,
        ampacityFactor: ct1.result.ampacityAdjustmentFactor,
        weightLbPerFt: ct1.result.totalCableWeightLbPerFt,
        nemaClass: ct1.result.requiredNemaLoadClass,
        recommendedWidthIn: ct1.result.recommendedTrayWidthIn,
      },
      ct2: {
        itemId: ct2.itemId,
        status: ct2.result.status,
        fillPct: ct2.result.fillUtilizationPct,
        sparePct: ct2.result.spareCapacityPct,
        ampacityFactor: ct2.result.ampacityAdjustmentFactor,
        weightLbPerFt: ct2.result.totalCableWeightLbPerFt,
        nemaClass: ct2.result.requiredNemaLoadClass,
        recommendedWidthIn: ct2.result.recommendedTrayWidthIn,
      },
    });
  },
});
