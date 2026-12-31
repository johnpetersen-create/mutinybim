// SPDX-License-Identifier: Apache-2.0
/**
 * IPC §803.2 / ASPE Vol. 2 / NFPA 45 laboratory acid waste neutralization basin
 * sizing, limestone chip bed stoichiometry, hydraulic retention time (HRT), and
 * POTW effluent pH compliance via `plumbing.acidNeutralization` and
 * `plumbing.acidNeutralizationBlock`.
 *
 * Places two side-by-side live calculation blocks on sheet `P-512`:
 *  1. `ANT-1` Teaching Chemistry Lab central HDPE basin (16 lab + 4 fume hood
 *     sinks, pH 2.5, 500 gal tank, 95% CaCO3 chips, 2 in. vent) -> PASS
 *  2. `ANT-2` High-Strength Research Lab basin audit (15 gpm, pH 1.5, 250 gal
 *     existing tank vs 1,500 gal required -> short HRT & low effluent pH) -> FAIL
 *
 * Run it: `npm run example -- acid-neutralization-sizing`
 */
import { defineScript, documents, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["sheet"], calc: ["plumbing.acid_neutralization"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new calculation sheet", default: "P-512", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("IPC 803.2 laboratory acid neutralization sizing on sheet P-512");
    ctx.note({
      publicNote:
        "Size and verify laboratory acid waste neutralization basins ANT-1 (Teaching Chemistry Lab, 500 gal central HDPE basin -> PASS) and ANT-2 (High-Strength Research Lab existing 250 gal basin audit -> FAIL, recommends 1,500 gal upgrade) per IPC §803.2, ASPE Vol. 2, and EPA 40 CFR 403.5(b)(2), and place both live calculation blocks side-by-side on sheet P-512.",
    });

    const teachingLabInputs = {
      system_mode: "central_basin" as const,
      lab_sink_count: 16,
      fume_hood_sink_count: 4,
      diversity_factor: 0.35,
      influent_ph: 2.5,
      target_min_effluent_ph: 5.5,
      limestone_purity_pct: 95,
      chip_size_in: 2.0,
      provided_tank_gal: 500,
      vent_diameter_in: 2.0,
    };

    const researchLabInputs = {
      system_mode: "central_basin" as const,
      design_flow_gpm: 15,
      influent_ph: 1.5,
      target_min_effluent_ph: 5.5,
      limestone_purity_pct: 92,
      chip_size_in: 2.0,
      provided_tank_gal: 250,
      vent_diameter_in: 2.0,
    };

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "LAB ACID WASTE NEUTRALIZATION CALCS",
    });

    const ant1 = plumbing.acidNeutralizationBlock(ctx, {
      sheet,
      at: { x: units.mm(25), y: units.mm(25) },
      mark: "ANT-1 Teaching Chem Lab",
      inputs: teachingLabInputs,
    });

    const ant2 = plumbing.acidNeutralizationBlock(ctx, {
      sheet,
      at: { x: units.mm(440), y: units.mm(25) },
      mark: "ANT-2 High-Strength Research Lab",
      inputs: researchLabInputs,
    });

    ctx.report("Acid neutralization sizing summary", {
      sheetNumber: params.sheet,
      ant1: {
        itemId: ant1.itemId,
        status: ant1.result.status,
        designFlowGpm: ant1.result.designFlowGpm,
        requiredGrossTankGal: ant1.result.requiredGrossTankGal,
        evaluatedTankGal: ant1.result.evaluatedTankGal,
        actualContactTimeMin: ant1.result.actualContactTimeMin,
        estimatedEffluentPh: ant1.result.estimatedEffluentPh,
        initialLimestoneChargeLb: ant1.result.initialLimestoneChargeLb,
        rechargeIntervalMonths: ant1.result.rechargeIntervalMonths,
      },
      ant2: {
        itemId: ant2.itemId,
        status: ant2.result.status,
        designFlowGpm: ant2.result.designFlowGpm,
        requiredGrossTankGal: ant2.result.requiredGrossTankGal,
        recommendedTankGal: ant2.result.recommendedTankGal,
        evaluatedTankGal: ant2.result.evaluatedTankGal,
        actualContactTimeMin: ant2.result.actualContactTimeMin,
        estimatedEffluentPh: ant2.result.estimatedEffluentPh,
      },
    });
  },
});
