// SPDX-License-Identifier: Apache-2.0
/**
 * Power factor correction shunt capacitor bank sizing, parallel harmonic
 * resonance screening, series detuning reactor selection, and NEC 2023
 * Article 460 conductor/OCPD/disconnect sizing (`electrical.power_factor_capacitor`)
 * placed as live calculation blocks on sheet E-708.
 *
 * Compares two 480 V three-phase buses:
 * 1. Linear commercial main bus (600 kW, 0.78 -> 0.95 PF, 1500 kVA 5.75% Z tx)
 *    -> auto-sized 300 kvar standard bank (PASS).
 * 2. Industrial VFD bus with 35% nonlinear load (800 kW, 0.80 -> 0.95 PF,
 *    2000 kVA 5.75% Z tx): un-detuned bank fails harmonic resonance screening,
 *    while a 7% series detuning reactor (h_t = 3.78, 525 V capacitor cans)
 *    mitigates the resonance hazard (PASS).
 *
 * Run it: `npm run example -- power-factor-capacitor`
 */
import { defineScript, documents, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["electrical.power_factor_capacitor"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new electrical sheet", default: "E-708", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("Power factor capacitor bank sizing & harmonic screening on " + params.sheet);
    ctx.note({
      publicNote:
        "Run IEEE Std 1036-2020 & NEC 2023 Article 460 shunt capacitor bank sizing and harmonic resonance screening for a commercial 480 V bus and a 35% nonlinear VFD bus, and place both live calculation blocks on sheet " +
        params.sheet +
        ".",
    });

    const commercialSpec = {
      mark: "CAP-MDP-1",
      basis: "Commercial 480 V main bus metered demand (synthetic example)",
      realPowerKw: 600,
      existingPf: 0.78,
      targetPf: 0.95,
      systemVoltageV: 480,
      frequencyHz: 60 as const,
      transformerKva: 1500,
      transformerZPct: 5.75,
      nonlinearLoadPct: 0,
      detuningReactorPct: 0,
    };

    const vfdRawSpec = {
      mark: "CAP-VFD-RAW",
      basis: "Industrial 480 V VFD bus without detuning reactor (synthetic example)",
      realPowerKw: 800,
      existingPf: 0.8,
      targetPf: 0.95,
      systemVoltageV: 480,
      frequencyHz: 60 as const,
      transformerKva: 2000,
      transformerZPct: 5.75,
      nonlinearLoadPct: 35,
      detuningReactorPct: 0,
    };

    const vfdDetunedSpec = {
      ...vfdRawSpec,
      mark: "CAP-VFD-7PCT",
      basis: "Industrial 480 V VFD bus with 7% detuning reactor below 5th harmonic (synthetic example)",
      detuningReactorPct: 7,
    };

    const commercial = electrical.powerFactorCapacitor(ctx, commercialSpec);
    const vfdRaw = electrical.powerFactorCapacitor(ctx, vfdRawSpec);
    const vfdDetuned = electrical.powerFactorCapacitor(ctx, vfdDetunedSpec);

    ctx.report("Commercial 480 V linear bus (CAP-MDP-1)", {
      status: commercial.status,
      requiredKvar: commercial.detail.requiredKvar,
      selectedKvar: commercial.detail.selectedKvar,
      actualPf: commercial.detail.actualPf,
      releasedCapacityKva: commercial.detail.releasedCapacityKva,
      feederLossReductionPct: commercial.detail.feederLossReductionPct,
      parallelResonanceOrder: commercial.detail.parallelResonanceOrder,
      standardOcpdA: commercial.detail.standardOcpdA,
      standardDisconnectA: commercial.detail.standardDisconnectA,
    });

    ctx.report("Industrial 480 V VFD bus comparison", {
      undeterminedStatus: vfdRaw.status,
      undeterminedDetuningRequired: vfdRaw.detail.detuningRequired,
      detunedStatus: vfdDetuned.status,
      selectedKvar: vfdDetuned.detail.selectedKvar,
      seriesTunedOrder: vfdDetuned.detail.seriesTunedOrder,
      capacitorVoltageV: vfdDetuned.detail.capacitorVoltageV,
      recommendedCapVoltageV: vfdDetuned.detail.recommendedCapVoltageV,
      installedCanKvar: vfdDetuned.detail.installedCanKvar,
      standardOcpdA: vfdDetuned.detail.standardOcpdA,
    });

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "POWER FACTOR CAPACITOR BANK & HARMONIC SCREENING",
      discipline: "electrical",
    });

    const commercialBlock = electrical.powerFactorCapacitorBlock(commercialSpec);
    documents.placeCalcBlock(
      ctx,
      sheet,
      commercialBlock.template,
      { x: units.mm(25), y: units.mm(25) },
      { title: "CAP-MDP-1: COMMERCIAL 480 V LINEAR BUS (IEEE 1036 / NEC 460)", options: commercialBlock.options },
    );

    const vfdDetunedBlock = electrical.powerFactorCapacitorBlock(vfdDetunedSpec);
    documents.placeCalcBlock(
      ctx,
      sheet,
      vfdDetunedBlock.template,
      { x: units.mm(430), y: units.mm(25) },
      { title: "CAP-VFD-7PCT: 480 V VFD BUS WITH 7% DETUNING REACTOR", options: vfdDetunedBlock.options },
    );
  },
});
