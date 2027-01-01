// SPDX-License-Identifier: Apache-2.0
/**
 * NFPA 99-2024 medical gas & vacuum copper tube sizing (`plumbing.medgas_pipe_sizing`).
 *
 * Evaluates four synthetic healthcare distribution cases (Oxygen main riser with
 * ASPE clinical zone diversity, high-pressure Nitrogen Type K surgical boom feeder,
 * Medical Vacuum patient-wing branch with SCFM -> ACFM line expansion, and an
 * undersized 1/2" Oxygen branch refusal) and places live calculation blocks on
 * sheet P-506.
 *
 * Run: npm run example -- medgas-pipe-sizing
 */
import { defineScript, documents, plumbing, units, type MedgasPipeSizingSpec } from "@permitzip/bim-script";

const O2_RISER_SPEC: MedgasPipeSizingSpec = {
  mark: "O2-MAIN-1",
  service: "oxygen",
  tube_type: "type_l",
  zones: [
    { label: "OR Suite", space_type: "operating_room", outlet_count: 4, flow_per_outlet_lpm: 50 },
    { label: "ICU Wing", space_type: "icu_ccu", outlet_count: 12, flow_per_outlet_lpm: 30 },
    { label: "Patient Wing", space_type: "patient_room", outlet_count: 30, flow_per_outlet_lpm: 20 },
  ],
  actual_length_ft: 300,
  fitting_allowance_factor: 1.5,
  provided_nominal_in: 1,
};

const N2_BOOM_SPEC: MedgasPipeSizingSpec = {
  mark: "N2-OR-BOOM",
  service: "nitrogen",
  tube_type: "type_k",
  design_flow_scfm: 45,
  actual_length_ft: 200,
  fitting_allowance_factor: 1.5,
};

const VAC_BRANCH_SPEC: MedgasPipeSizingSpec = {
  mark: "VAC-EAST-3F",
  service: "medical_vacuum",
  tube_type: "type_l",
  zones: [{ label: "3F Patient Rooms", space_type: "patient_room", outlet_count: 40, flow_per_outlet_scfm: 1.0 }],
  actual_length_ft: 250,
  fitting_allowance_factor: 1.5,
};

const UNDERSIZED_O2_SPEC: MedgasPipeSizingSpec = {
  mark: "O2-BR-UNDERSIZED",
  service: "oxygen",
  tube_type: "type_l",
  design_flow_scfm: 30,
  actual_length_ft: 100,
  fitting_allowance_factor: 1.5,
  provided_nominal_in: 0.5,
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"], calc: ["plumbing.medgas_pipe_sizing"] },
  parameters: {
    sheet: { type: "text", default: "P-506", label: "Target sheet number" },
  },
  run(ctx, params) {
    ctx.note({
      publicNote: "Size NFPA 99-2024 medical gas and vacuum copper tube distribution runs and place live calculation blocks on P-506.",
    });

    const o2 = plumbing.medgasPipeSizing(ctx, O2_RISER_SPEC);
    const n2 = plumbing.medgasPipeSizing(ctx, N2_BOOM_SPEC);
    const vac = plumbing.medgasPipeSizing(ctx, VAC_BRANCH_SPEC);
    const fail = plumbing.medgasPipeSizing(ctx, UNDERSIZED_O2_SPEC);

    ctx.report("NFPA 99-2024 medical gas sizing", {
      o2Main: {
        status: o2.status,
        designScfm: Math.round(o2.detail.designFlowScfm * 100) / 100,
        recommended: o2.detail.recommendedNominalLabel,
        evaluated: o2.detail.evaluatedNominalLabel,
        lossPsi: Math.round(o2.detail.lossPsi * 1000) / 1000,
      },
      n2Boom: {
        status: n2.status,
        recommended: n2.detail.recommendedNominalLabel,
        lossPsi: Math.round(n2.detail.lossPsi * 1000) / 1000,
        velocityFpm: Math.round(n2.detail.velocityFpm * 10) / 10,
      },
      medVac: {
        status: vac.status,
        designScfm: Math.round(vac.detail.designFlowScfm * 100) / 100,
        designAcfm: Math.round(vac.detail.designFlowAcfm * 100) / 100,
        recommended: vac.detail.recommendedNominalLabel,
        lossInHg: Math.round(vac.detail.lossInHg * 1000) / 1000,
      },
      undersizedO2: {
        status: fail.status,
        evaluated: fail.detail.evaluatedNominalLabel,
        recommended: fail.detail.recommendedNominalLabel,
        failedChecks: fail.detail.failedChecks,
      },
    });

    const existing = ctx.model.ofKind("sheet").find((s) => s.kind === "sheet" && s.number === params.sheet);
    const sheet = existing?.id ?? documents.sheet(ctx, {
      number: params.sheet,
      name: "MEDICAL GAS & VACUUM PIPE SIZING (NFPA 99-2024)",
      discipline: "plumbing",
    });

    const o2Block = plumbing.medgasPipeSizingBlock(O2_RISER_SPEC);
    const vacBlock = plumbing.medgasPipeSizingBlock(VAC_BRANCH_SPEC);

    documents.placeCalcBlock(ctx, sheet, o2Block.template, { x: units.mm(25), y: units.mm(25) }, {
      title: "O2 MAIN RISER — NFPA 99-2024 (TYPE L)",
      options: o2Block.options,
      textSize: units.mm(1.8),
    });
    documents.placeCalcBlock(ctx, sheet, vacBlock.template, { x: units.mm(420), y: units.mm(25) }, {
      title: "MEDICAL VACUUM BRANCH — NFPA 99-2024 (TYPE L)",
      options: vacBlock.options,
      textSize: units.mm(1.8),
    });

    ctx.label("Place NFPA 99-2024 medical gas & vacuum pipe sizing blocks on P-506");
  },
});
