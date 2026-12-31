// SPDX-License-Identifier: Apache-2.0
/**
 * ASHRAE TC 9.9 / ASHRAE 90.4 / Uptime Institute data center thermal envelope,
 * CRAC/CRAH containment cooling, redundancy, and design PUE sizing via
 * `mechanical.dataCenterCooling` and `mechanical.dataCenterCoolingBlock`.
 *
 * Places two side-by-side live calculation sheet blocks on sheet M-510:
 * - DH-1: Tier III enterprise data hall (500 kW IT, Hot Aisle Containment, N+1 CHW CRAH)
 * - DH-2: High-density AI/HPC pod (1,200 kW IT, 20 kW/rack, In-Row CHW, N+2, PUE <= 1.30)
 *
 * Run it: `npm run example -- data-center-cooling-sizing`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["mech.data_center_cooling"], kinds: ["sheet"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "M-510", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("Data center cooling & PUE sizing blocks (DH-1 & DH-2) on sheet " + params.sheet);
    ctx.note({
      publicNote:
        "Evaluate ASHRAE TC 9.9 thermal envelopes, containment airflow, Uptime Institute redundancy (N+1 and N+2), and ASHRAE 90.4 MLC/PUE for DH-1 (500 kW enterprise hall) and DH-2 (1,200 kW high-density AI/HPC pod), and place both live calculation blocks side-by-side on sheet " +
        params.sheet +
        ".",
    });

    const dh1Spec = {
      mark: "DH-1",
      hallName: "DH-1 Enterprise Data Hall",
      basis: "Tier III enterprise data hall, Hot Aisle Containment, N+1 CHW CRAH, ASHRAE TC 9.9 Recommended",
      itLoadKw: 500,
      hallAreaSf: 4000,
      rackCount: 60,
      upsLossPct: 6,
      pduLossPct: 2,
      lightingWPerSf: 1.0,
      occupantCount: 4,
      thermalClass: "recommended" as const,
      supplyAirTemp: units.of("temperature", 72, "degF"),
      supplyRhPct: 45,
      containmentType: "hot_aisle_containment" as const,
      serverDeltaTF: 22,
      coolingSystemType: "crah_chw" as const,
      unitSensibleKw: 150,
      unitAirflowCfm: 25000,
      redundancyMode: "N+1" as const,
      chwDeltaTF: 12,
      coolingKwPerTon: 0.85,
      targetPue: 1.4,
    };

    const dh2Spec = {
      mark: "DH-2",
      hallName: "DH-2 High-Density AI/HPC Pod",
      basis: "High-density 20 kW/rack AI/HPC pod, In-Row CHW coolers, N+2 redundancy, economized CHW",
      itLoadKw: 1200,
      hallAreaSf: 3000,
      rackCount: 60,
      upsLossPct: 5,
      pduLossPct: 1.5,
      lightingWPerSf: 1.0,
      occupantCount: 2,
      thermalClass: "recommended" as const,
      supplyAirTemp: units.of("temperature", 75, "degF"),
      supplyRhPct: 45,
      containmentType: "in_row" as const,
      serverDeltaTF: 30,
      coolingSystemType: "in_row_chw" as const,
      unitSensibleKw: 200,
      unitAirflowCfm: 22000,
      redundancyMode: "N+2" as const,
      chwDeltaTF: 14,
      coolingKwPerTon: 0.65,
      targetPue: 1.3,
    };

    const { mark: _m1, ...dh1CalcSpec } = dh1Spec;
    const { mark: _m2, ...dh2CalcSpec } = dh2Spec;
    const dh1Run = mechanical.dataCenterCooling(ctx, dh1CalcSpec);
    const dh2Run = mechanical.dataCenterCooling(ctx, dh2CalcSpec);

    const val = (run: typeof dh1Run, key: string) =>
      run.ok ? (run.run.values.find((v) => v.key === key)?.value ?? null) : null;

    ctx.report("Data center cooling sizing summary", {
      dh1: {
        status: val(dh1Run, "status"),
        totalSensibleKw: val(dh1Run, "total_sensible_kw"),
        totalAirflowCfm: val(dh1Run, "total_airflow_cfm"),
        installedUnits: val(dh1Run, "installed_unit_count"),
        chwFlowGpm: val(dh1Run, "chw_flow_gpm"),
        estimatedPue: val(dh1Run, "estimated_pue"),
      },
      dh2: {
        status: val(dh2Run, "status"),
        totalSensibleKw: val(dh2Run, "total_sensible_kw"),
        totalAirflowCfm: val(dh2Run, "total_airflow_cfm"),
        installedUnits: val(dh2Run, "installed_unit_count"),
        chwFlowGpm: val(dh2Run, "chw_flow_gpm"),
        estimatedPue: val(dh2Run, "estimated_pue"),
      },
    });

    const block1 = mechanical.dataCenterCoolingBlock(dh1Spec);
    const block2 = mechanical.dataCenterCoolingBlock(dh2Spec);
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "DATA CENTER COOLING & PUE SIZING" });
    const graphics = { maxWidthMm: 340, textSizeMm: 3.65 };
    documents.placeCalcBlock(ctx, sheet, block1.template, { x: units.mm(30), y: units.mm(26) }, {
      graphics,
      textSize: units.mm(graphics.textSizeMm),
      title: block1.title,
      options: block1.options,
    });
    documents.placeCalcBlock(ctx, sheet, block2.template, { x: units.mm(426), y: units.mm(26) }, {
      graphics,
      textSize: units.mm(graphics.textSizeMm),
      title: block2.title,
      options: block2.options,
    });
  },
});
