/**
 * AASHTO 1993 Flexible (HMA) & Rigid (JPCP) Pavement Thickness Design:
 * evaluates a 3-layer arterial flexible HMA pavement section (compound traffic
 * growth ESALs, exact required structural number SN_req, base protection check,
 * and Table 3.1 minimum thicknesses) and a heavy-duty rigid JPCP concrete slab
 * (exact required thickness D_req, ESAL capacity, max joint spacing, and dowel
 * bar guidance), placing both live calculation blocks onto Sheet C-502.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- civil-pavement-design`.
 */
import { defineScript, civil, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["sheet"] },
  parameters: {},
  run(ctx) {
    ctx.label("AASHTO 1993 flexible (HMA) and rigid (JPCP) pavement design on Sheet C-502");

    // 1. Flexible HMA arterial section (compound traffic growth -> W18, exact SN_req, base protection).
    const flexibleSpec = {
      mark: "PV-FLEX-1",
      pavement_type: "flexible" as const,
      initial_aadt: 12_500,
      truck_pct: 9.0,
      truck_factor: 1.15,
      directional_distribution: 0.5,
      lane_distribution: 0.9,
      annual_growth_rate_pct: 2.5,
      design_life_years: 20,
      reliability_pct: 95,
      overall_std_dev_s0: 0.45,
      initial_serviceability_p0: 4.2,
      terminal_serviceability_pt: 2.5,
      subgrade_mr_psi: 5_000,
      base_mr_psi: 30_000,
      layers: [
        { name: "HMA Surface Course", role: "surface" as const, thickness_in: 7.0, layer_coeff_a: 0.44 },
        { name: "Crushed Aggregate Base", role: "base" as const, thickness_in: 10.0, layer_coeff_a: 0.14, drainage_coeff_m: 1.0 },
        { name: "Granular Subbase", role: "subbase" as const, thickness_in: 14.0, layer_coeff_a: 0.11, drainage_coeff_m: 1.0 },
      ],
    };
    const flexible = civil.aashtoPavementDesign(ctx, flexibleSpec);

    // 2. Rigid JPCP heavy-duty truck apron / arterial slab (direct W18, exact D_req, joint spacing & dowels).
    const rigidSpec = {
      mark: "PV-RIGID-1",
      pavement_type: "rigid" as const,
      design_esal_w18: 5_100_000,
      reliability_pct: 95,
      overall_std_dev_s0: 0.35,
      initial_serviceability_p0: 4.5,
      terminal_serviceability_pt: 2.5,
      pcc_modulus_rupture_sc_psi: 650,
      pcc_elastic_modulus_ec_psi: 4_200_000,
      subgrade_k_pci: 72,
      load_transfer_j: 3.2,
      drainage_coeff_cd: 1.0,
      slab_thickness_in: 10.0,
    };
    const rigid = civil.aashtoPavementDesign(ctx, rigidSpec);

    // 3. Place both live AASHTO 1993 calculation blocks onto Sheet C-502.
    const sheet = documents.sheet(ctx, {
      number: "C-502",
      name: "AASHTO 1993 PAVEMENT THICKNESS DESIGN",
      discipline: "civil",
      group: "Civil",
    });

    const flexBlock = civil.aashtoPavementDesignBlock(flexibleSpec);
    const flexBlockId = documents.placeCalcBlock(
      ctx,
      sheet,
      flexBlock.template,
      { x: units.mm(25), y: units.mm(25) },
      { title: "AASHTO 1993 FLEXIBLE PAVEMENT (PV-FLEX-1)", options: flexBlock.options },
    );

    const rigidBlock = civil.aashtoPavementDesignBlock(rigidSpec);
    const rigidBlockId = documents.placeCalcBlock(
      ctx,
      sheet,
      rigidBlock.template,
      { x: units.mm(425), y: units.mm(25) },
      { title: "AASHTO 1993 RIGID JPCP PAVEMENT (PV-RIGID-1)", options: rigidBlock.options },
    );

    ctx.note({
      publicNote:
        "Created Sheet C-502 with live AASHTO 1993 flexible (HMA PV-FLEX-1) and rigid (JPCP PV-RIGID-1) pavement thickness design calculation blocks.",
    });

    ctx.report("AASHTO 1993 pavement design summary", {
      sheetId: sheet,
      sheetNumber: "C-502",
      flexBlockId,
      rigidBlockId,
      flexible: {
        status: flexible.status,
        w18Design: Math.round(flexible.detail.traffic.designEsalW18),
        snRequired: flexible.detail.flexible ? Number(flexible.detail.flexible.snRequired.toFixed(3)) : null,
        snProvided: flexible.detail.flexible ? Number(flexible.detail.flexible.snProvided.toFixed(3)) : null,
        baseProtectionOk: flexible.detail.flexible?.baseProtectionOk ?? null,
      },
      rigid: {
        status: rigid.status,
        w18Design: Math.round(rigid.detail.traffic.designEsalW18),
        dRequiredIn: rigid.detail.rigid ? Number(rigid.detail.rigid.dRequiredIn.toFixed(3)) : null,
        dEvaluatedIn: rigid.detail.rigid?.dEvaluatedIn ?? null,
        maxJointSpacingFt: rigid.detail.rigid?.maxJointSpacingFt ?? null,
        dowelBarsRecommended: rigid.detail.rigid?.dowelBarsRecommended ?? null,
      },
    });
  },
});
