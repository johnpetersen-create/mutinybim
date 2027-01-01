// SPDX-License-Identifier: Apache-2.0
/**
 * IEEE Std 1584-2018 / NFPA 70E-2024 arc-flash incident energy, arcing current,
 * reduced arcing current variation (VarCf), enclosure size correction factor
 * (CF), arc-flash boundary (AFB), and minimum arc rating (`electrical.arc_flash_ieee1584`)
 * via `electrical.arcFlashIeee1584` and `electrical.arcFlashIeee1584Block`,
 * plus live calculation blocks placed on a new electrical sheet.
 *
 * Run it: `npm run example -- arc-flash-ieee1584`
 */
import { defineScript, documents, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "E-702", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("IEEE 1584-2018 arc-flash hazard calculations on a new sheet");
    ctx.note({
      publicNote:
        "Evaluate 480 V LV MCC (VCB) and 4.16 kV MV switchgear (HCB) arc-flash incident energy and boundaries per IEEE Std 1584-2018 / NFPA 70E-2024 via electrical.arcFlashIeee1584 and place live calculation blocks on a new sheet.",
    });

    const lvMccSpec = {
      equipment_label: "MCC-1",
      v_oc_kv: 0.48,
      i_bf_ka: 22,
      electrode_config: "VCB" as const,
      gap_mm: 25,
      working_distance_mm: 455,
      enclosure_height_mm: 508,
      enclosure_width_mm: 508,
      enclosure_depth_mm: 508,
      arc_duration_ms: 50,
      reduced_arc_duration_ms: 80,
    };

    const mvSwgrSpec = {
      equipment_label: "MV-SWGR-4.16kV",
      v_oc_kv: 4.16,
      i_bf_ka: 20,
      electrode_config: "HCB" as const,
      gap_mm: 104,
      working_distance_mm: 910,
      enclosure_height_mm: 914.4,
      enclosure_width_mm: 914.4,
      enclosure_depth_mm: 914.4,
      arc_duration_ms: 200,
      reduced_arc_duration_ms: 240,
    };

    const lvMcc = electrical.arcFlashIeee1584(ctx, lvMccSpec);
    const mvSwgr = electrical.arcFlashIeee1584(ctx, mvSwgrSpec);
    const checked = ctx.calcs().find((c) => c.id === "electrical.arc_flash_ieee1584")?.references.count ?? 0;

    ctx.report("Arc-flash study summary (IEEE 1584-2018 / NFPA 70E-2024)", {
      reference_cases: checked,
      lv_mcc: {
        equipment: lvMcc.detail.equipmentLabel,
        i_arc_ka: Number(lvMcc.detail.nominal.arcingCurrentKa.toFixed(3)),
        i_arc_min_ka: Number(lvMcc.detail.reduced.arcingCurrentKa.toFixed(3)),
        enclosure_cf: Number(lvMcc.detail.enclosure.cf.toFixed(4)),
        governing_case: lvMcc.governingCase,
        incident_energy_cal_cm2: Number(lvMcc.incidentEnergyCalCm2.toFixed(2)),
        afb_mm: Math.ceil(lvMcc.afbMm),
        minimum_arc_rating_cal_cm2: lvMcc.minimumArcRatingCalCm2,
        rating_decision: lvMcc.ratingDecision,
        project_limit_status: lvMcc.projectLimitStatus,
      },
      mv_switchgear: {
        equipment: mvSwgr.detail.equipmentLabel,
        i_arc_ka: Number(mvSwgr.detail.nominal.arcingCurrentKa.toFixed(3)),
        i_arc_min_ka: Number(mvSwgr.detail.reduced.arcingCurrentKa.toFixed(3)),
        enclosure_cf: Number(mvSwgr.detail.enclosure.cf.toFixed(4)),
        governing_case: mvSwgr.governingCase,
        incident_energy_cal_cm2: Number(mvSwgr.incidentEnergyCalCm2.toFixed(2)),
        afb_mm: Math.ceil(mvSwgr.afbMm),
        minimum_arc_rating_cal_cm2: mvSwgr.minimumArcRatingCalCm2,
        rating_decision: mvSwgr.ratingDecision,
        project_limit_status: mvSwgr.projectLimitStatus,
      },
    });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "ARC-FLASH HAZARD ANALYSIS (IEEE 1584-2018)" });
    const lvBlock = electrical.arcFlashIeee1584Block({ ...lvMccSpec, mark: "MCC-1 (480V VCB)" });
    const mvBlock = electrical.arcFlashIeee1584Block({ ...mvSwgrSpec, mark: "MV-SWGR (4.16kV HCB)" });

    documents.placeCalcBlock(ctx, sheet, lvBlock.template, { x: units.mm(25), y: units.mm(20) }, {
      title: lvBlock.title,
      options: lvBlock.options,
    });
    documents.placeCalcBlock(ctx, sheet, mvBlock.template, { x: units.mm(25), y: units.mm(235) }, {
      title: mvBlock.title,
      options: mvBlock.options,
    });
  },
});
