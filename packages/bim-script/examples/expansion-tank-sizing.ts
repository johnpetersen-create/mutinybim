// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- expansion-tank-sizing
 * Sizes thermal expansion tanks for both potable domestic hot water (IPC §607.3)
 * and a 30% propylene glycol closed-loop chilled-water system (ASHRAE Ch. 13),
 * then prints both live `plumbing.expansion_tank_sizing` blocks on a new sheet.
 */
import { defineScript, documents, plumbing, units, type ExpansionTankSizingSpec } from "@permitzip/bim-script";

const { mm } = { mm: units.mm };
const round2 = (v: number) => Math.round(v * 100) / 100;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "P-168", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.note({
      publicNote:
        "Size potable DHW (IPC 607.3) and 30% propylene glycol chilled-water (ASHRAE Ch. 13) thermal expansion tanks and place live calculation blocks on a sheet.",
    });

    const dhwSpec: ExpansionTankSizingSpec = {
      system_mode: "potable_dhw",
      heater_volume_gal: 100,
      piping_volume_gal: 10,
      t_min_f: 50,
      t_max_f: 140,
      p_fill_psig: 60,
      p_max_psig: 135,
      relief_valve_psig: 150,
      selected_tank_gal: 5.0,
      selected_acceptance_gal: 3.0,
    };

    const chwSpec: ExpansionTankSizingSpec = {
      system_mode: "hydronic_closed",
      system_volume_gal: 800,
      fluid: "propylene_glycol",
      glycol_pct: 30,
      t_min_f: 42,
      t_max_f: 95,
      pipe_material: "copper",
      tank_type: "diaphragm_bladder",
      static_height_ft: 40,
      p_fill_psig: 22,
      p_max_psig: 65,
      relief_valve_psig: 75,
      selected_tank_gal: 25,
    };

    const dhw = plumbing.expansionTankSizing(ctx, dhwSpec);
    const chw = plumbing.expansionTankSizing(ctx, chwSpec);

    ctx.report("Potable DHW expansion tank (ET-DHW-1)", {
      systemVolumeGal: dhw.detail.systemVolumeGal,
      netExpansionGal: round2(dhw.detail.netExpansionGal),
      acceptanceFactor: round2(dhw.detail.acceptanceFactor),
      requiredTankGal: round2(dhw.detail.requiredTankGal),
      prechargePsig: dhw.detail.recommendedPrechargePsig,
      reliefValveStatus: dhw.reliefValveStatus,
      passes: dhw.passes,
    });

    ctx.report("Chilled-water 30% PG expansion tank (ET-CHW-1)", {
      systemVolumeGal: chw.detail.systemVolumeGal,
      glycolMultiplierVsWater: round2(chw.detail.glycolExpansionMultiplier),
      netExpansionGal: round2(chw.detail.netExpansionGal),
      acceptanceFactor: round2(chw.detail.acceptanceFactor),
      requiredTankGal: round2(chw.detail.requiredTankGal),
      reliefValveStatus: chw.reliefValveStatus,
      passes: chw.passes,
    });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "THERMAL EXPANSION TANK SIZING" });
    const dhwBlock = plumbing.expansionTankSizingBlock({ ...dhwSpec, mark: "ET-DHW-1" });
    const chwBlock = plumbing.expansionTankSizingBlock({ ...chwSpec, mark: "ET-CHW-1" });

    documents.placeCalcBlock(ctx, sheet, dhwBlock.template, { x: mm(20), y: mm(20) }, {
      title: dhwBlock.title,
      options: dhwBlock.options,
    });
    documents.placeCalcBlock(ctx, sheet, chwBlock.template, { x: mm(225), y: mm(20) }, {
      title: chwBlock.title,
      options: chwBlock.options,
    });

    ctx.label("Thermal expansion tank sizing blocks placed");
  },
});
