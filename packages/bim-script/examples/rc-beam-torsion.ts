// SPDX-License-Identifier: Apache-2.0
/**
 * ACI 318-19 §22.7 reinforced concrete beam combined torsion and shear via
 * `structural.rcBeamTorsion` and `structural.rcBeamTorsionBlock`, placing two
 * side-by-side live calculation blocks (`SP-1` Equilibrium Spandrel & `SP-2`
 * Compatibility Spandrel) on a new structural sheet.
 *
 * Demonstrates:
 * 1. `SP-1` Equilibrium canopy spandrel beam (18 x 30 in, f'c = 5,000 psi,
 *    Vu = 45 kips, Tu = 35 kip-ft, #4 closed @ 6 in, Al = 2.20 in2) -> PASS
 * 2. `SP-2` Indeterminate compatibility spandrel beam (Tu = 60 kip-ft reduced
 *    to phi*Tcr per §22.7.3.2, #4 closed @ 5 in, Al = 2.20 in2) -> PASS
 * 3. Undersized 12 x 20 in beam failing §22.7.7.1 concrete crushing -> FAIL
 * 4. Low torsion edge case (Tu = 5 kip-ft <= phi*Tth -> torsion neglected) -> PASS
 *
 * Run it: `npm run example -- rc-beam-torsion`
 */
import { defineScript, documents, structural, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "S-797", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("ACI 318-19 RC beam combined torsion & shear on a new sheet");
    ctx.note({
      publicNote:
        "Run ACI 318-19 §22.7 combined torsion and shear checks via structural.rcBeamTorsion for equilibrium and compatibility spandrel beams, verify crushing and threshold benchmarks, and place side-by-side SP-1 and SP-2 live calculation blocks on a new sheet.",
    });

    const sp1Inputs = {
      mark: "SP-1",
      web_width_in: 18,
      total_depth_in: 30,
      effective_depth_in: 27.5,
      clear_cover_in: 1.5,
      stirrup_bar_dia_in: 0.5,
      fc_psi: 5000,
      lambda_concrete: 1,
      fyt_psi: 60_000,
      fyl_psi: 60_000,
      theta_deg: 45,
      vu_kips: 45,
      tu_kip_ft: 35,
      torsion_type: "equilibrium" as const,
      provided_stirrup_spacing_in: 6,
      provided_stirrup_leg_area_in2: 0.2,
      provided_al_in2: 2.2,
      provided_al_bar_dia_in: 0.5,
      provided_al_spacing_in: 9,
      material_source: "Synthetic structural notes (5,000 psi NWC, ASTM A615 Gr. 60)",
    };
    const sp1 = structural.rcBeamTorsion(ctx, sp1Inputs);

    const sp2Inputs = {
      mark: "SP-2",
      web_width_in: 18,
      total_depth_in: 30,
      effective_depth_in: 27.5,
      clear_cover_in: 1.5,
      stirrup_bar_dia_in: 0.5,
      fc_psi: 5000,
      lambda_concrete: 1,
      fyt_psi: 60_000,
      fyl_psi: 60_000,
      theta_deg: 45,
      vu_kips: 45,
      tu_kip_ft: 60,
      torsion_type: "compatibility" as const,
      provided_stirrup_spacing_in: 5,
      provided_stirrup_leg_area_in2: 0.2,
      provided_al_in2: 2.2,
      provided_al_bar_dia_in: 0.5,
      provided_al_spacing_in: 9,
      material_source: "Synthetic structural notes (5,000 psi NWC, ASTM A615 Gr. 60)",
    };
    const sp2 = structural.rcBeamTorsion(ctx, sp2Inputs);

    const crushFail = structural.rcBeamTorsion(ctx, {
      mark: "B-3-CRUSH",
      web_width_in: 12,
      total_depth_in: 20,
      effective_depth_in: 17.5,
      fc_psi: 4000,
      vu_kips: 65,
      tu_kip_ft: 45,
      torsion_type: "equilibrium",
      provided_stirrup_spacing_in: 4,
      provided_stirrup_leg_area_in2: 0.2,
      provided_al_in2: 2.5,
    });

    const lowTorsion = structural.rcBeamTorsion(ctx, {
      mark: "B-4-LOW",
      web_width_in: 18,
      total_depth_in: 30,
      effective_depth_in: 27.5,
      fc_psi: 4000,
      vu_kips: 20,
      tu_kip_ft: 5,
      torsion_type: "equilibrium",
      provided_stirrup_spacing_in: 10,
      provided_stirrup_leg_area_in2: 0.2,
      provided_al_in2: 0,
    });

    const refCount = ctx.calcs().find((c) => c.id === "struct.rc_beam_torsion")?.references.count ?? 0;

    ctx.report("ACI 318-19 RC beam torsion summary", {
      reference_cases: refCount,
      sp1_equilibrium: {
        status: sp1.status,
        phi_t_th_kip_ft: sp1.detail.phi_t_th_kip_ft,
        section_crushing_dc: sp1.detail.section_crushing_dc,
        required_al_in2: sp1.detail.al_req_in2,
        overall_pass: sp1.detail.overall_pass,
      },
      sp2_compatibility: {
        status: sp2.status,
        phi_t_cr_kip_ft: sp2.detail.phi_t_cr_kip_ft,
        redistribution_applied: sp2.detail.redistribution_applied,
        tu_design_kip_ft: sp2.detail.tu_design_kip_ft,
        overall_pass: sp2.detail.overall_pass,
      },
      undersized_crushing: {
        status: crushFail.status,
        section_size_ok: crushFail.detail.section_size_ok,
        section_crushing_dc: crushFail.detail.section_crushing_dc,
        failed_checks: crushFail.detail.failed_checks,
      },
      low_torsion_edge: {
        status: lowTorsion.status,
        torsion_can_be_neglected: lowTorsion.detail.torsion_can_be_neglected,
        required_at_per_s: lowTorsion.detail.at_per_s_req_in2_per_in,
        required_al_in2: lowTorsion.detail.al_req_in2,
      },
    });

    const sp1Block = structural.rcBeamTorsionBlock({
      ...sp1Inputs,
      title: "SP-1 EQUILIBRIUM SPANDREL TORSION (ACI 318-19)",
    });
    const sp2Block = structural.rcBeamTorsionBlock({
      ...sp2Inputs,
      title: "SP-2 COMPATIBILITY SPANDREL TORSION (ACI 318-19)",
    });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "RC BEAM TORSION & SHEAR (ACI 318-19)" });
    documents.placeCalcBlock(ctx, sheet, sp1Block.template, { x: units.mm(32), y: units.mm(30) }, {
      title: sp1Block.title,
      textSize: units.mm(2.6),
      options: sp1Block.options,
    });
    documents.placeCalcBlock(ctx, sheet, sp2Block.template, { x: units.mm(415), y: units.mm(30) }, {
      title: sp2Block.title,
      textSize: units.mm(2.6),
      options: sp2Block.options,
    });
  },
});
