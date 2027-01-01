// SPDX-License-Identifier: Apache-2.0
/**
 * Commercial rooftop solar PV array string sizing, DC/AC circuit sizing, and
 * 120% panelboard busbar interconnection check per NEC 2023 Articles 690 & 705
 * (`electrical.solar_pv_nec690`), placed as a live calculation sheet block on
 * a new sheet (`E-704` by default).
 *
 * All module STC values, temperature coefficients, inverter limits, and panel
 * ratings are synthetic commercial design parameters. Verify equipment nameplates
 * and local site temperatures before permit issue.
 *
 * Run it: `npm run example -- solar-pv-nec690`
 */
import { defineScript, documents, electrical, units, type SolarPvSizingSpec } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "E-704", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("Commercial solar PV sizing (NEC 690 / 705) on a new sheet");
    ctx.note({
      publicNote:
        "Evaluate a synthetic 57.6 kW DC / 50 kW AC 480 V 3-phase rooftop solar PV array under NEC 2023 Articles 690 & 705 and place the live calculation block on a new sheet.",
    });

    const spec: SolarPvSizingSpec = {
      mark: "PV-1",
      module_pmax_w: 450,
      module_voc_v: 49.5,
      module_vmp_v: 41.5,
      module_isc_a: 11.4,
      module_imp_a: 10.85,
      voc_temp_coeff_pct_per_c: -0.27,
      vmp_temp_coeff_pct_per_c: -0.35,
      module_max_series_fuse_a: 20,
      min_ambient_temp_c: -10,
      max_ambient_temp_c: 38,
      cell_temp_rise_c: 30,
      inverter_max_dc_v: 1000,
      mppt_min_v: 250,
      mppt_max_v: 850,
      inverter_ac_kw: 50,
      inverter_ac_voltage_v: 480,
      inverter_phases: 3,
      inverter_count: 1,
      modules_per_string: 16,
      parallel_strings_per_inverter: 8,
      panel_busbar_rating_a: 400,
      main_breaker_rating_a: 400,
      interconnection_method: "120_pct_opposite_end",
    };

    const res = electrical.solarPvSizing(ctx, spec);
    const d = res.detail;
    const referenceCount = ctx.calcs().find((c) => c.id === "electrical.solar_pv_nec690")?.references.count ?? 0;

    ctx.report("Commercial Solar PV Sizing (NEC 690 / 705)", {
      status: res.status,
      stringWindow: {
        modulesPerString: d.modulesPerString,
        allowedRange: `${d.minModulesPerString}-${d.maxModulesPerString}`,
        stringVocMaxV: d.stringVocMaxV,
        inverterMaxDcV: d.inverterMaxDcV,
        stringVmpHotV: d.stringVmpHotV,
        mpptWindowV: `${d.mpptMinV}-${d.mpptMaxV}`,
      },
      arrayPower: {
        totalModules: d.totalModules,
        dcCapacityKw: d.dcCapacityKw,
        acCapacityKw: d.acCapacityKw,
        dcAcRatio: d.dcAcRatio,
      },
      circuits: {
        stringOcpdA: d.stringOcpdA,
        stringFusingRequired: d.stringFusingRequired,
        combinedDcOcpdA: d.combinedDcOcpdA,
        inverterAcOutputA: d.inverterAcOutputA,
        pvAcOcpdA: d.pvAcOcpdA,
      },
      interconnection: {
        method: d.interconnectionMethod,
        status: d.interconnectionStatus,
        busbarLimitA: d.busbarLimitA,
        combinedOcpdA: d.combinedOcpdA,
        maxPvBreakerA: d.maxPvBreakerA,
        busbarUtilization: d.busbarUtilization,
      },
      referenceCases: referenceCount,
    });

    const block = electrical.solarPvSizingBlock(spec);
    const sheet = documents.sheet(ctx, {
      number: params.sheet || "E-704",
      name: "SOLAR PV SIZING & INTERCONNECTION (NEC 690 / 705)",
      discipline: "electrical",
    });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, {
      title: "SOLAR PV SIZING & 120% BUSBAR CHECK (NEC 690/705)",
      options: block.options,
      textSize: units.mm(2.4),
    });
  },
});
