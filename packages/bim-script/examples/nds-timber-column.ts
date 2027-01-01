// SPDX-License-Identifier: Apache-2.0
/**
 * AWC NDS-2024 timber column buckling (CP, §3.7) and combined axial compression
 * + biaxial bending interaction (§3.9.2, Eq. 3.9-3) via
 * `structural.ndsTimberColumnCheck` and `structural.ndsTimberColumnBlock`, plus
 * a live calculation block placed on a new structural sheet.
 *
 * Demonstrates:
 * 1. Sawn 6x6 (5.5 x 5.5 in) sample timber interior post under ASD snow load -> PASS
 * 2. Glulam 6.75 x 12 in 24F-V4 DF beam-column with strong-axis wind moment -> PASS
 * 3. LRFD 5.5 x 5.5 in sample timber exterior wet-service column under combined load -> FAIL
 * 4. Excessive slenderness 4x4 (3.5 x 3.5 in) post at 16 ft (le/d = 54.86 > 50) -> FAIL
 *
 * Run it: `npm run example -- nds-timber-column`
 */
import { defineScript, documents, structural, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "S-795", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("NDS-2024 timber column buckling and combined bending on a new sheet");
    ctx.note({
      publicNote:
        "Run AWC NDS-2024 §3.7 column buckling (CP) and §3.9.2 combined axial + bending checks via structural.ndsTimberColumnCheck for sawn lumber and glulam columns, report ASD/LRFD pass and fail benchmarks, and place the live glulam beam-column calculation block on a new sheet.",
    });

    const sawnPost = structural.ndsTimberColumnCheck(ctx, {
      mark: "TC-1",
      design_basis: "ASD",
      member_type: "sawn_lumber", Fc_psi: 1500, E_min_psi: 620_000, Fc_perp_psi: 625,
      design_value_source: "Synthetic hand-check inputs for a solid timber",
      b_in: 5.5,
      d_in: 5.5,
      lx_ft: 10,
      ly_ft: 10,
      P_kips: 25,
      CD: 1.15,
    });

    const glulamInputs = {
      mark: "GLC-2",
      design_basis: "ASD" as const,
      preset: "glulam_24f_v4_df" as const,
      b_in: 6.75,
      d_in: 12,
      lx_ft: 16,
      ly_ft: 8,
      kx: 1.0,
      ky: 1.0,
      P_kips: 45,
      Mx_kip_ft: 12,
      CD: 1.6,
    };
    const glulamColumn = structural.ndsTimberColumnCheck(ctx, glulamInputs);

    const lrfdWetFail = structural.ndsTimberColumnCheck(ctx, {
      mark: "TC-3-EXT",
      design_basis: "LRFD",
      member_type: "sawn_lumber", Fc_psi: 1120, Fb_psi: 1000, E_min_psi: 459_000,
      design_value_source: "Synthetic timber values already adjusted for moisture",
      b_in: 5.5,
      d_in: 5.5,
      lx_ft: 14,
      ly_ft: 14,
      P_kips: 14,
      Mx_kip_ft: 2.5,
      My_kip_ft: 1.0,
      lambda: 0.8,
      wet_service: true, CM: 1,
    });

    const slenderFail = structural.ndsTimberColumnCheck(ctx, {
      mark: "TC-4-SLENDER",
      design_basis: "ASD",
      preset: "df_larch_no1",
      b_in: 3.5,
      d_in: 3.5,
      lx_ft: 16,
      ly_ft: 16,
      P_kips: 2,
      CD: 1.0,
    });

    const refCount = ctx.calcs().find((c) => c.id === "struct.nds_timber_column")?.references.count ?? 0;

    ctx.report("NDS-2024 timber column summary", {
      reference_cases: refCount,
      sawn_post_6x6: {
        status: sawnPost.status,
        cp: sawnPost.detail.factors.CP,
        p_cap_kips: sawnPost.detail.axialCapacityKips,
        axial_utilization: sawnPost.detail.axialUtilization,
      },
      glulam_beam_column: {
        status: glulamColumn.status,
        cp: glulamColumn.detail.factors.CP,
        cl: glulamColumn.detail.factors.CL,
        cv: glulamColumn.detail.factors.CV,
        p_cap_kips: glulamColumn.detail.axialCapacityKips,
        combined_dcr: glulamColumn.detail.combinedDcr,
      },
      lrfd_wet_biaxial: {
        status: lrfdWetFail.status,
        axial_utilization: lrfdWetFail.detail.axialUtilization,
        combined_dcr: lrfdWetFail.detail.combinedDcr,
        failed_checks: lrfdWetFail.detail.failedChecks,
      },
      slenderness_edge: {
        status: slenderFail.status,
        max_slenderness: slenderFail.detail.maxSlenderness,
        failed_checks: slenderFail.detail.failedChecks,
      },
    });

    const block = structural.ndsTimberColumnBlock(glulamInputs);
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "NDS-2024 TIMBER COLUMN CHECK" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, {
      title: block.title,
      options: block.options,
    });
  },
});
