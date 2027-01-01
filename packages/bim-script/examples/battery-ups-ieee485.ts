// SPDX-License-Identifier: Apache-2.0
/**
 * Run with: npm run example -- battery-ups-ieee485
 * Sizes a 125 V DC substation VLA flooded battery bank (3-period IEEE 485 duty
 * cycle) and a 150 kW AC data-center VRLA AGM UPS battery bank, then places
 * both live IEEE 485-2020 calculation blocks on sheet E-706.
 */
import { defineScript, documents, electrical, units, type BatteryUpsIeee485Spec } from "@permitzip/bim-script";

const { mm } = units;

const SUBSTATION_BANK: BatteryUpsIeee485Spec = {
  mark: "BATT-SUB-125",
  mode: "dc_stationary",
  chemistry: "vla_flooded",
  nominal_v: 125,
  min_system_v: 105,
  max_system_v: 140,
  periods: [
    { duration_min: 1, load_a: 120 },
    { duration_min: 59, load_a: 30 },
    { duration_min: 120, load_a: 15 },
  ],
  ambient_temp_f: 65,
  design_margin: 1.1,
  aging_factor: 1.25,
  recharge_hours: 8,
  continuous_dc_load_a: 15,
  parallel_strings: 1,
  provided_ah_per_string: 125,
};

const UPS_BANK: BatteryUpsIeee485Spec = {
  mark: "UPS-DC-150",
  mode: "ac_ups",
  chemistry: "vlra_agm",
  ups_load_kw: 150,
  ups_load_pf: 0.9,
  inverter_efficiency: 0.94,
  dc_bus_v: 480,
  max_system_v: 540,
  float_v_per_cell: 2.25,
  runtime_min: 15,
  ambient_temp_f: 77,
  design_margin: 1.1,
  aging_factor: 1.25,
  recharge_hours: 8,
  parallel_strings: 2,
  provided_ah_per_string: 150,
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"], calc: ["electrical.battery_ups_ieee485"] },
  parameters: {
    sheet: { type: "text", label: "Number of the calculation sheet", default: "E-706", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.note({
      publicNote:
        "Size 125 V DC substation VLA flooded battery bank and 150 kW AC data-center VRLA AGM UPS bank per IEEE Std 485-2020 and IEEE Std 946, and place live calculation blocks on sheet E-706.",
    });
    const subCheck = electrical.batteryUpsIeee485(ctx, SUBSTATION_BANK);
    const upsCheck = electrical.batteryUpsIeee485(ctx, UPS_BANK);

    ctx.report("125 V DC Substation Bank (IEEE 485)", {
      status: subCheck.status,
      cells: subCheck.detail.nCellsSelected,
      governingSection: subCheck.detail.governingSection,
      ahRequired: Number(subCheck.detail.ahRequired.toFixed(2)),
      recommendedAhPerString: subCheck.detail.recommendedAhPerString,
      chargerStandardA: subCheck.detail.chargerStandardA,
      qVentCfm: Number(subCheck.detail.qVentCfm.toFixed(2)),
    });
    ctx.report("150 kW AC UPS Bank (IEEE 485 / IEEE 946)", {
      status: upsCheck.status,
      cells: upsCheck.detail.nCellsSelected,
      iDcA: Number(upsCheck.detail.iDcA.toFixed(2)),
      ahRequired: Number(upsCheck.detail.ahRequired.toFixed(2)),
      ahPerStringRequired: Number(upsCheck.detail.ahPerStringRequired.toFixed(2)),
      recommendedAhPerString: upsCheck.detail.recommendedAhPerString,
      chargerStandardA: upsCheck.detail.chargerStandardA,
    });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "BATTERY BANK & UPS SIZING (IEEE 485)" });
    const subBlock = electrical.batteryUpsIeee485Block(SUBSTATION_BANK);
    const upsBlock = electrical.batteryUpsIeee485Block(UPS_BANK);

    documents.placeCalcBlock(ctx, sheet, subBlock.template, { x: mm(25), y: mm(25) }, {
      title: "BATT-SUB-125: 125 V DC SUBSTATION BATTERY BANK (IEEE 485-2020)",
      options: subBlock.options,
    });
    documents.placeCalcBlock(ctx, sheet, upsBlock.template, { x: mm(440), y: mm(25) }, {
      title: "UPS-DC-150: 150 kW AC UPS BATTERY BANK & CHARGER (IEEE 485 / 946)",
      options: upsBlock.options,
    });

    ctx.label(`Placed IEEE 485-2020 battery & UPS calculation blocks on ${params.sheet}`);
  },
});
