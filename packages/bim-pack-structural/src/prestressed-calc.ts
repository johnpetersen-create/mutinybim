import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import {
  PRESTRESSED_MEMBER_CALC_ID,
  PRESTRESSED_MEMBER_CALC_VERSION,
  PrestressedMemberInputError,
  prestressedMember,
  prestressedMemberInputSchema,
  type PrestressedMemberInput,
  type PrestressedMemberResult,
} from "./prestressed";

/**
 * `struct.prestressed_member` on the calc point: a pretensioned precast
 * member checked to ACI 318-19, values in bim-units codes (psi, ksi, kip,
 * kip.ft, in, plf, ft). Stresses are positive in compression.
 */

type Output = CalcOutput<PrestressedMemberResult | null>;
type Value = Output["values"][number];
type Step = Output["steps"][number];
type Issue = Output["issues"][number];
type Citation = Value["cite"][number];

const aci = (clause: string, detail?: string): Citation => ({
  source: "code",
  code: "ACI 318",
  edition: "2019",
  clause,
  ...(detail ? { detail } : {}),
  text: `ACI 318-19 ${clause}${detail ? `, ${detail}` : ""}`,
});

export const PRESTRESSED_CITES = {
  modulus: aci("19.2.2.1(b)", "Ec = 57,000√f'c psi, normalweight"),
  strandLimits: aci("Table 20.3.2.5.1", "strand stress at jacking and just after transfer"),
  transfer: aci("24.5.3", "concrete stresses just after transfer"),
  transferLength: aci("22.5.7", "transfer length taken as 50 strand diameters"),
  serviceClass: aci("24.5.2.1", "Class U, T or C by the precompressed tension"),
  serviceCompression: aci("Table 24.5.4.1", "service compression, sustained and total load"),
  fps: aci("20.3.2.3.1", "fps for bonded strand, approximate"),
  block: aci("22.2.2", "equivalent rectangular stress block, β1 by Table 22.2.2.4.3"),
  phi: aci("21.2.2", "φ from the net tensile strain, εty = 0.002 for strand"),
  minimum: aci("9.6.2.1", "φMn ≥ 1.2 Mcr; waived under 9.6.2.2"),
  rupture: aci("19.2.3.1", "fr = 7.5√f'c"),
  development: aci("25.4.8.1", "strand development length"),
  shear: aci("Table 22.5.6.2", "simplified Vc for prestressed members, at h/2 (9.4.3.2), φ = 0.75 (21.2.1)"),
  deflectionLimit: aci("Table 24.2.2", "immediate live-load deflection"),
  deflectionGross: aci("24.2.3.8", "Class U deflection on the gross section"),
  camber: {
    source: "method",
    code: "PCI Design Handbook",
    edition: "8th",
    clause: "long-time camber and deflection multipliers",
    detail: "Martin's multipliers: erection 1.85 × self weight, 1.80 × prestress; final 2.70 / 2.45 / 3.00 without a topping, 2.40 / 2.20 / 3.00 and 2.30 × topping with one",
    text: "PCI Design Handbook 8th Ed., long-time camber and deflection multipliers (Martin's method)",
  } satisfies Citation,
  mechanics: {
    source: "method",
    code: "Elastic beam theory",
    edition: null,
    clause: "transformed composite section, elastic shortening at the strand, simple-span camber and deflection",
    detail: "parallel-axis composite properties; ΔfES = (Eps/Eci)·fcgp solved with the force after the loss; camber P·L²/8EI × (e_end + ⅔(e_mid − e_end)); deflection 5wL⁴/384EI",
    text: "Elastic beam theory: transformed composite section, elastic shortening, simple-span camber and deflection",
  } satisfies Citation,
} as const;

export const PRESTRESSED_REVIEW_NOTICE =
  "A licensed structural engineer has not reviewed this calculation method. Do not use it for a permit or for production until one has; the engineer of record still checks every member.";

const r = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

/** The calc on parsed inputs. An impossible member is an error issue, never a throw. */
export function runPrestressedMember(i: PrestressedMemberInput): Output {
  let res: PrestressedMemberResult;
  try {
    res = prestressedMember(i);
  } catch (err) {
    if (!(err instanceof PrestressedMemberInputError)) throw err;
    console.error("[struct.prestressed_member] impossible member", { message: err.message });
    return { values: [], steps: [], issues: [{ severity: "error", message: err.message, cite: [] }], detail: null };
  }
  const C = PRESTRESSED_CITES;
  const check = (key: string) => res.checks.find((c) => c.key === key);
  const pass = (key: string) => {
    const c = check(key);
    return c === undefined ? null : c.status !== "fail";
  };
  const values: Value[] = [
    { key: "self_weight_plf", label: "Self weight", value: r(res.section.selfWeightPlf, 1), unit: "plf", cite: [C.mechanics] },
    { key: "topping_weight_plf", label: "Topping weight", value: r(res.section.toppingWeightPlf, 1), unit: "plf", cite: [C.mechanics] },
    { key: "aps_in2", label: "Strand area Aps", value: r(res.prestress.apsIn2, 3), unit: "in2", cite: [C.fps] },
    { key: "fpj_ksi", label: "Jacking stress", value: r(res.prestress.fpjKsi, 2), unit: "ksi", cite: [C.strandLimits] },
    { key: "elastic_shortening_ksi", label: "Elastic shortening loss at release", value: r(res.prestress.elasticShorteningKsi, 2), unit: "ksi", cite: [C.mechanics, C.modulus] },
    { key: "fpt_ksi", label: "Strand stress just after transfer", value: r(res.prestress.fptKsi, 2), unit: "ksi", cite: [C.strandLimits] },
    { key: "pi_kip", label: "Prestress force at release", value: r(res.prestress.piKip, 1), unit: "kip", cite: [C.mechanics] },
    { key: "fse_ksi", label: "Effective strand stress (lump-sum loss)", value: r(res.prestress.fseKsi, 2), unit: "ksi", cite: [C.fps] },
    { key: "pe_kip", label: "Effective prestress force", value: r(res.prestress.peKip, 1), unit: "kip", cite: [C.fps] },
    { key: "transfer_top_end_psi", label: "Transfer: top stress at the transfer length (+ compression)", value: r(res.transfer.endTopPsi, 0), unit: "psi", cite: [C.transfer, C.transferLength] },
    { key: "transfer_bottom_end_psi", label: "Transfer: bottom stress at the transfer length (+ compression)", value: r(res.transfer.endBottomPsi, 0), unit: "psi", cite: [C.transfer, C.transferLength] },
    { key: "transfer_top_min_psi", label: "Transfer: least top stress along the span (+ compression)", value: r(res.transfer.interiorTopMinPsi, 0), unit: "psi", cite: [C.transfer] },
    { key: "transfer_bottom_max_psi", label: "Transfer: greatest bottom stress along the span (+ compression)", value: r(res.transfer.interiorBottomMaxPsi, 0), unit: "psi", cite: [C.transfer] },
    { key: "service_bottom_min_psi", label: "Service: least bottom stress (− tension)", value: r(res.service.bottomMinPsi, 0), unit: "psi", cite: [C.serviceClass] },
    { key: "service_bottom_at_ft", label: "Service: where the bottom tension peaks, from the end", value: r(res.service.bottomMinAtFt, 2), unit: "ft", cite: [C.serviceClass] },
    { key: "service_class", label: "Service class", value: res.service.serviceClass, unit: null, cite: [C.serviceClass] },
    { key: "service_top_total_psi", label: "Service: precast top compression, all loads", value: r(res.service.precastTopTotalPsi, 0), unit: "psi", cite: [C.serviceCompression] },
  ];
  if (res.service.toppingTopTotalPsi !== null) values.push({ key: "topping_top_total_psi", label: "Service: topping top compression, all loads", value: r(res.service.toppingTopTotalPsi, 0), unit: "psi", cite: [C.serviceCompression] });
  if (res.strength) {
    const s = res.strength;
    values.push(
      { key: "fps_ksi", label: "Strand stress at nominal strength fps", value: r(s.fpsKsi, 2), unit: "ksi", cite: [C.fps] },
      { key: "phi_flexure", label: "Flexure φ", value: r(s.phi, 3), unit: "ratio", cite: [C.phi] },
      { key: "mu_kip_ft", label: "Factored moment Mu (governing station)", value: r(s.muKipFt, 1), unit: "kip.ft", cite: [C.fps] },
      { key: "phi_mn_kip_ft", label: "Design strength φMn (governing station)", value: r(s.phiMnKipFt, 1), unit: "kip.ft", cite: [C.fps, C.block, C.phi] },
      { key: "flexure_at_ft", label: "Governing flexure station, from the end", value: r(s.atFt, 2), unit: "ft", cite: [C.fps, C.development] },
      { key: "flexure_ratio", label: "Mu ÷ φMn", value: r(s.muKipFt / s.phiMnKipFt, 3), unit: "ratio", cite: [C.fps] },
      { key: "mcr_kip_ft", label: "Cracking moment Mcr at midspan", value: r(s.mcrKipFt, 1), unit: "kip.ft", cite: [C.minimum, C.rupture] },
      { key: "min_flexure_ratio", label: "φMn ÷ 1.2 Mcr at midspan", value: r(s.midspanPhiMnKipFt / (1.2 * s.mcrKipFt), 3), unit: "ratio", cite: [C.minimum] },
    );
  }
  if (res.shear) {
    values.push(
      { key: "vu_kip", label: "Factored shear Vu at h/2", value: r(res.shear.vuKip, 1), unit: "kip", cite: [C.shear] },
      { key: "phi_vc_kip", label: "Design shear strength φVc at h/2", value: r(res.shear.phiVcKip, 1), unit: "kip", cite: [C.shear] },
      { key: "shear_ratio", label: "Vu ÷ φVc", value: r(res.shear.vuKip / res.shear.phiVcKip, 3), unit: "ratio", cite: [C.shear] },
    );
  }
  const d = res.deflection;
  values.push(
    { key: "camber_release_in", label: "Net camber at release (+ up)", value: r(d.releaseNetIn, 2), unit: "in", cite: [C.mechanics] },
    { key: "camber_erection_in", label: "Net camber at erection (+ up)", value: r(d.erectionNetIn, 2), unit: "in", cite: [C.camber] },
    { key: "camber_final_in", label: "Net long-term camber (+ up)", value: r(d.finalNetIn, 2), unit: "in", cite: [C.camber] },
    { key: "live_deflection_in", label: "Immediate live-load deflection", value: r(d.liveIn, 3), unit: "in", cite: [C.mechanics, C.deflectionGross] },
    { key: "live_deflection_limit_in", label: "Live-load deflection limit", value: r(d.liveLimitIn, 3), unit: "in", cite: [C.deflectionLimit] },
    { key: "transfer_ok", label: "Transfer stresses within limits", value: ["transfer_end_compression", "transfer_end_tension", "transfer_interior_compression", "transfer_interior_tension"].every((k) => check(k)?.status === "pass"), unit: null, cite: [C.transfer] },
    { key: "service_ok", label: "Service stresses within limits (Class U)", value: res.checks.filter((c) => c.key.startsWith("service_")).every((c) => c.status === "pass"), unit: null, cite: [C.serviceClass, C.serviceCompression] },
    { key: "flexure_ok", label: "Flexural strength and minimum pass", value: pass("flexure") === true && pass("flexure_minimum") === true, unit: null, cite: [C.fps, C.minimum] },
    { key: "shear_ok", label: "Shear passes without computed stirrups", value: pass("shear") === true, unit: null, cite: [C.shear] },
    { key: "deflection_ok", label: "Live-load deflection passes", value: pass("live_deflection") === true, unit: null, cite: [C.deflectionLimit] },
    { key: "checks_failed", label: "Checks failed", value: res.checks.filter((c) => c.status === "fail").length, unit: "ea", cite: [C.fps] },
    { key: "checks_warned", label: "Checks that need action (warnings)", value: res.checks.filter((c) => c.status === "warn").length, unit: "ea", cite: [C.transfer] },
  );

  const p = res.prestress;
  const at = (ft: number | null) => (ft === null ? "" : ` at ${ft.toFixed(2)} ft`);
  const steps: Step[] = [
    {
      label: "Section and loads",
      detail: `Self weight ${r(res.section.selfWeightPlf, 1)} plf from A × unit weight; yt = ${r(res.section.ytIn, 2)} in, Sb = ${r(res.section.sbIn3, 0)} in³, St = ${r(res.section.stIn3, 0)} in³; Eci = ${r(res.section.eciKsi, 0)} ksi, Ec = ${r(res.section.ecKsi, 0)} ksi${res.section.composite ? `; topping transformed by n = ${r(res.section.composite.modularRatio, 4)}: Ac = ${r(res.section.composite.areaIn2, 1)} in², ybc = ${r(res.section.composite.ybIn, 2)} in, Ic = ${r(res.section.composite.inertiaIn4, 0)} in⁴ (topping ${r(res.section.toppingWeightPlf, 1)} plf on the precast section)` : "; no topping"}`,
      cite: [C.mechanics, C.modulus],
    },
    {
      label: "Prestress",
      detail: `${p.profile === "straight" ? "Straight strands" : "Strands depressed at midspan"}; Aps = ${r(p.apsIn2, 3)} in², fpj = ${r(p.fpjKsi, 2)} ksi; elastic shortening ΔfES = (Eps/Eci)·fcgp = ${r(p.elasticShorteningKsi, 2)} ksi solved at midspan, so fpt = ${r(p.fptKsi, 2)} ksi and Pi = ${r(p.piKip, 1)} kip; lump-sum loss ${i.loss_percent}% of jacking gives fse = ${r(p.fseKsi, 2)} ksi, Pe = ${r(p.peKip, 1)} kip; transfer length 50 db = ${r(p.transferLengthIn, 1)} in`,
      cite: [C.mechanics, C.strandLimits, C.transferLength],
    },
    {
      label: "Stresses at transfer",
      detail: "f = P/A ∓ P·e/S ± Mg/S with the force after elastic shortening and the member's own weight, at the transfer length (end region: 0.70 f'ci, 6√f'ci) and at every L/40 station beyond it (0.60 f'ci, 3√f'ci)",
      cite: [C.transfer],
    },
    {
      label: "Stresses at service",
      detail: `Effective prestress; self weight and topping on the precast section, superimposed dead and live on the composite section. Least bottom stress ${r(res.service.bottomMinPsi, 0)} psi${at(r(res.service.bottomMinAtFt, 2))} → Class ${res.service.serviceClass} (U up to 7.5√f'c, T up to 12√f'c); compression against 0.45 f'c sustained and 0.60 f'c total`,
      cite: [C.serviceClass, C.serviceCompression],
    },
  ];
  if (res.strength) {
    const s = res.strength;
    steps.push(
      {
        label: "Flexural strength",
        detail: `fps = fpu(1 − γp/β1·ρp·fpu/f'c) = ${r(s.fpsKsi, 2)} ksi at dp = ${r(s.dpIn, 2)} in; compression block a = ${r(s.aIn, 3)} in found layer by layer (topping, flange, web) with 0.85 f'c of each; c = a/β1 = ${r(s.cIn, 3)} in, εt = ${r(s.netTensileStrain, 4)}, φ = ${r(s.phi, 3)}; φMn = ${r(s.phiMnKipFt, 1)} kip·ft vs Mu = ${r(s.muKipFt, 1)} kip·ft at ${r(s.atFt, 2)} ft (stations from the development length ${p.developmentLengthIn === null ? "" : `${r(p.developmentLengthIn, 1)} in `}to midspan)`,
        cite: [C.fps, C.block, C.phi, C.development],
      },
      {
        label: "Minimum flexural strength",
        detail: `Mcr = Sbc(fr + Pe/A + Pe·e/Sb) − Mnc(Sbc/Sb − 1) = ${r(s.mcrKipFt, 1)} kip·ft; φMn at midspan ${r(s.midspanPhiMnKipFt, 1)} kip·ft vs 1.2 Mcr = ${r(1.2 * s.mcrKipFt, 1)} kip·ft`,
        cite: [C.minimum, C.rupture],
      },
    );
  }
  if (res.shear) {
    steps.push({
      label: "Shear at h/2",
      detail: `Vu = ${r(res.shear.vuKip, 1)} kip, Mu = ${r(res.shear.muKipFt, 1)} kip·ft at ${r(res.shear.atFt, 2)} ft; Vc = (0.6√f'c + 700·Vu·dp/Mu)·bw·d, at most 5√f'c·bw·d and at least 2√f'c·bw·d, with d ≥ 0.8h = ${r(res.shear.dIn, 2)} in: Vc = ${r(res.shear.vcKip, 1)} kip, φVc = ${r(res.shear.phiVcKip, 1)} kip`,
      cite: [C.shear],
    });
  }
  steps.push({
    label: "Camber and deflection",
    detail: `Prestress camber ${r(d.prestressCamberIn, 3)} in up, self weight ${r(d.selfWeightIn, 3)} in down at release (Eci, gross I); topping ${r(d.toppingIn, 3)} in, superimposed dead ${r(d.superimposedIn, 3)} in; long-term multipliers give ${r(d.erectionNetIn, 2)} in at erection and ${r(d.finalNetIn, 2)} in final; live ${r(d.liveIn, 3)} in vs L/${i.live_deflection_limit} = ${r(d.liveLimitIn, 3)} in`,
    cite: [C.mechanics, C.camber, C.deflectionLimit],
  });
  steps.push({
    label: "Checks",
    detail: res.checks.map((c) => `${c.label}: ${r(c.demand, 2)} vs ${r(c.capacity, 2)} ${c.unit}${at(c.atFt)}, ${c.status.toUpperCase()} (ACI 318-19 ${c.clause})`).join("; "),
    cite: [C.transfer, C.serviceCompression, C.fps, C.shear, C.deflectionLimit],
  });

  const issues: Issue[] = [
    { severity: "info", message: PRESTRESSED_REVIEW_NOTICE, cite: [] },
    {
      severity: "info",
      message: `Loads: one uniform load per case over a simple span; Mu from ${i.dead_factor}D + ${i.live_factor}L as given (no load-combination engine). Losses: a ${i.loss_percent}% lump sum with elastic shortening computed. Not checked here: Vci / Vcw and stirrup design, horizontal shear at the topping, strain compatibility, sections inside the development length, ledges and hangers, bearing, connections, handling and stripping.`,
      cite: [],
    },
  ];
  for (const c of res.checks) {
    if (c.status === "pass") continue;
    issues.push({ severity: c.status === "fail" ? "error" : "warning", message: `${c.label}: ${r(c.demand, 2)} vs ${r(c.capacity, 2)} ${c.unit}${at(c.atFt)} (ACI 318-19 ${c.clause}).${c.note ? ` ${c.note}.` : ""}`, cite: [] });
  }
  if (res.strength?.blockBelowFace) issues.push({ severity: "warning", message: "The compression block reaches below the top layer. fps from the approximate expression uses the face width; confirm by strain compatibility.", cite: [C.fps] });
  return { values, steps, issues, detail: res };
}

/** A 12DT34-like double tee (idealised geometry), 3 in topping, 60 ft span, 40 psf parking live load on a 12 ft tee. */
export const PRESTRESSED_MEMBER_EXAMPLE = {
  mark: "DT-1",
  member_type: "double_tee",
  span_ft: 60,
  area_in2: 592,
  inertia_in4: 62935,
  yb_in: 24.85,
  h_in: 34,
  top_width_in: 144,
  top_flange_in: 2,
  web_width_in: 9.5,
  fci_psi: 4500,
  fc_psi: 6000,
  strand_count: 12,
  e_end_in: 11.85,
  e_mid_in: 20.85,
  loss_percent: 20,
  topping_in: 3,
  topping_fc_psi: 5000,
  superimposed_dead_plf: 60,
  live_plf: 480,
} as const;

export const PRESTRESSED_MEMBER_CALC = defineCalc({
  id: PRESTRESSED_MEMBER_CALC_ID,
  version: PRESTRESSED_MEMBER_CALC_VERSION,
  domain: "struct",
  title: "Prestressed precast member",
  summary:
    "A simply supported pretensioned member (double tee, inverted tee, rectangular or L beam), with or without a composite topping, to ACI 318-19: strand stresses, concrete stresses at transfer and service (Class U / T / C), φMn with the approximate fps against Mu, 1.2 Mcr, simplified shear at h/2, camber with the PCI long-time multipliers and live-load deflection. Needs licensed review.",
  codeFamily: null,
  needsModel: false,
  input: prestressedMemberInputSchema,
  example: PRESTRESSED_MEMBER_EXAMPLE,
  run: (input) => runPrestressedMember(input),
});
