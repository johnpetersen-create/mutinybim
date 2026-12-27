import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { convert, qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import type { ModelState } from "@permitzip/bim-kernel";
import { lookupTableSchema } from "@permitzip/bim-kernel/policy";
import { wBeamMember } from "./w-beam-member";
import { simpleBeam } from "./simple-beam";
import { steelCatalogueFromLookupTable, steelCatalogueToLookupTable } from "./steel-catalogue/lookup-table";
import { STEEL_PROPERTY_BY_KEY, type SteelPropertyKey } from "./steel-catalogue/properties";
import { recordSteelPropertyVerification } from "./steel-catalogue/verification";
import type { SteelCatalogueFile } from "./steel-catalogue/file";
import { evaluateWBeamStrength, type WBeamStrengthInput, type WBeamStrengthResult } from "./w-beam-strength";
import type { SteelCatalogue } from "./steel-catalogue/catalogue";

const pointLoadsSchema = z.array(z.object({
  p_lbf: z.number().finite().nonnegative(),
  a_ft: z.number().finite().nonnegative(),
  label: z.string().trim().min(1).max(80).optional(),
}).strict()).max(100).default([]);

const serviceCaseSchema = z.object({
  uniform_plf: z.number().finite().nonnegative(),
  point_loads: pointLoadsSchema,
}).strict();

const restraintSchema = z.object({
  support_rotation: z.enum(["restrained", "unrestrained"]),
  segment_ends: z.enum(["both_ends_lateral_or_twist_braced", "other_or_unknown"]),
  load_height: z.enum(["shear_center", "compression_flange", "other_or_unknown"]),
  bending_axis: z.enum(["major", "minor"]),
  support_condition: z.enum(["simple_span", "other_or_unknown"]),
  composite_action: z.enum(["none", "present_or_unknown"]),
  other_actions: z.enum(["none", "present_or_unknown"]),
  section_condition: z.enum(["intact", "modified_or_unknown"]),
  web_transverse_stiffeners: z.enum(["none", "present"]),
}).strict();

const common = {
  beam_id: z.string().trim().min(1).max(200),
  catalogue: lookupTableSchema,
  candidate_designations: z.array(z.string().trim().min(1).max(120)).max(5000).optional(),
  fy_ksi: z.number().finite().positive(),
  e_ksi: z.number().finite().positive(),
  unbraced_length_ft: z.number().finite().positive(),
  c_b: z.number().finite().positive().optional(),
  restraints: restraintSchema,
  /** Required confirmation that the supplied service loads include all applicable load components. */
  service_loads_complete: z.boolean(),
  service_dead: serviceCaseSchema,
  service_live: serviceCaseSchema,
  service_equipment: serviceCaseSchema,
  live_limit_denominator: z.number().finite().int().positive(),
  total_limit_denominator: z.number().finite().int().positive(),
  /** Explicit load-combination coefficient for candidate self-weight. No AISC load factor is inferred. */
  strength_self_weight_factor: z.number().finite().positive(),
} as const;

/** Base required strengths exclude this candidate's self-weight; the caller supplies the applicable factor. */
export const wBeamDesignInputSchema = z.discriminatedUnion("design_basis", [
  z.object({ ...common, design_basis: z.literal("LRFD"), mu_excluding_self_weight_kip_ft: z.number().finite().nonnegative(), vu_excluding_self_weight_kip: z.number().finite().nonnegative() }).strict(),
  z.object({ ...common, design_basis: z.literal("ASD"), ma_excluding_self_weight_kip_ft: z.number().finite().nonnegative(), va_excluding_self_weight_kip: z.number().finite().nonnegative() }).strict(),
]);
export type WBeamDesignInput = z.output<typeof wBeamDesignInputSchema>;

export const W_BEAM_DESIGN_CALC_ID = "struct.w_beam_design";
export const W_BEAM_DESIGN_CALC_VERSION = "1.3.2";

function syntheticDesignCatalogue() {
  const designation = "W-SYNTH-DESIGN";
  const source = { publication: "Synthetic W design example", release: "example-only", consistentWith: "fabricated data for software demonstration" };
  const values: Record<string, string> = { W: "25", Ix: "780", bf_2tf: "7", h_tw: "44", Zx: "70", Sx: "65", d: "24", tw: "0.5", ry: "2.5" };
  const metricValues = Object.fromEntries(Object.entries(values).map(([key, raw]) => {
    const property = STEEL_PROPERTY_BY_KEY.get(key);
    if (!property) throw new Error(`Unknown synthetic steel property ${key}.`);
    const value = Number(raw);
    const metric = property.metric
      ? convert(value, property.unit as never, property.metric.unit as never) / property.metric.scale
      : convert(value, "plf", "N/m") / 9.80665;
    return [key, Number(metric.toPrecision(3)).toString()];
  }));
  let file: SteelCatalogueFile = {
    format: "mutinybim.steel-shapes", version: 3, source,
    shapes: [{
      type: "W", manual: designation, edi: designation, metricManual: `${designation}-METRIC`, metricEdi: `${designation}-METRIC`,
      specialNote: "F", values, metricValues, propertyVerification: {}, legacyPropertyVerification: {},
    }],
  };
  for (const key of Object.keys(values) as SteelPropertyKey[]) {
    file = recordSteelPropertyVerification(file, designation, key, {
      method: "independent_calculation", reference: "Synthetic example fixture", location: `${designation} ${key}`,
      checkedBy: "Example fixture only", checkedAt: "2026-01-01T00:00:00.000Z",
      note: "Fabricated test data; not AISC catalogue data and not engineering evidence.",
    });
  }
  return steelCatalogueToLookupTable(file, { id: "struct.steel_sections.synthetic-design-example" });
}

export type WBeamCandidateStatus = "pass" | "fail" | "incomplete" | "unsupported";
export type WBeamCandidateEvaluation = "verified_pass" | "verified_fail" | "unevaluable";
export interface WBeamCandidateResult {
  readonly designation: string;
  readonly status: WBeamCandidateStatus;
  /** A check is verified only when every required property and calculation completed. */
  readonly evaluation: WBeamCandidateEvaluation;
  readonly weight_plf: number | null;
  /** Full strength response, including each available flexural limit-state check and source citations. */
  readonly strength: WBeamStrengthResult | null;
  readonly strength_steps: Output["steps"];
  readonly strength_status: WBeamStrengthResult["status"] | null;
  readonly flexural_utilization: number | null;
  readonly shear_utilization: number | null;
  readonly strength_governing_limit_state: WBeamStrengthResult["governing_limit_state"] | null;
  readonly live_deflection_in: number | null;
  readonly live_peak_ft: number | null;
  readonly live_ratio: number | null;
  readonly live_limit_in: number;
  readonly live_pass: boolean | null;
  readonly total_deflection_in: number | null;
  readonly total_peak_ft: number | null;
  readonly total_ratio: number | null;
  readonly total_limit_in: number;
  readonly total_pass: boolean | null;
  readonly diagnostics: readonly string[];
}

export interface WBeamDesignResult {
  readonly status: "selected" | "provisional" | "no_solution" | "incomplete";
  readonly beam_id: string;
  readonly span_ft: number | null;
  readonly design_basis: "LRFD" | "ASD";
  readonly selected_designation: string | null;
  readonly selected_weight_plf: number | null;
  /** Best verified passing candidate when an unevaluable candidate could still be lighter. */
  readonly provisional_designation: string | null;
  readonly provisional_weight_plf: number | null;
  readonly governing_check: "flexure" | "shear" | "live deflection" | "total deflection" | null;
  readonly catalogue: { readonly publication: string; readonly release: string; readonly scope: "explicit payload" };
  readonly load_basis: string;
  readonly service_criteria: { readonly live: string; readonly total: string };
  readonly diagnostics: readonly string[];
  readonly candidates: readonly WBeamCandidateResult[];
}

type Output = CalcOutput<WBeamDesignResult>;
type Value = Output["values"][number];
type Citation = Value["cite"][number];

const DESIGN_BASIS: Citation = {
  source: "code", code: "AISC 360", edition: "2022", clause: "F1–F4, G2.1",
  text: "ANSI/AISC 360-22, Specification for Structural Steel Buildings",
};
const SERVICE_METHOD: Citation = {
  source: "method", code: "AISC Steel Construction Manual", edition: "16th", clause: "Table 3-23, cases 1 and 8",
  detail: "Elastic simple-span beam response using superposed uniform and point loads",
  text: "AISC Steel Construction Manual, 16th Ed., Table 3-23 (elastic simple beam cases)",
};

function incomplete(input: WBeamDesignInput, message: string, spanFt: number | null = null): Output {
  const detail: WBeamDesignResult = {
    status: "incomplete", beam_id: input.beam_id, span_ft: spanFt, design_basis: input.design_basis,
    selected_designation: null, selected_weight_plf: null,
    provisional_designation: null, provisional_weight_plf: null, governing_check: null,
    catalogue: { publication: "unavailable", release: "unavailable", scope: "explicit payload" },
    load_basis: "Explicit service-level dead, live, and equipment loads; LRFD/ASD required strengths are separately supplied.",
    service_criteria: { live: `L/${input.live_limit_denominator}`, total: `L/${input.total_limit_denominator}` },
    diagnostics: [message], candidates: [],
  };
  return { values: [], steps: [], issues: [{ severity: "error", message, cite: [DESIGN_BASIS] }], detail };
}

function toSimpleLoads(service: WBeamDesignInput["service_live"], spanFt: number) {
  if (service.point_loads.some((p) => p.a_ft > spanFt)) throw new Error("A service point load is outside the beam span.");
  return service.point_loads.map((p) => ({
    load: qty("force", p.p_lbf, "lbf"), at: qty("length", p.a_ft, "ft"), ...(p.label ? { label: p.label } : {}),
  }));
}

function strengthInput(input: WBeamDesignInput, designation: string, catalogue: WBeamDesignInput["catalogue"], spanFt: number, weightPlf: number): WBeamStrengthInput | null {
  const weightMoment = input.strength_self_weight_factor * weightPlf * spanFt ** 2 / 8000;
  const weightShear = input.strength_self_weight_factor * weightPlf * spanFt / 2000;
  if (![weightMoment, weightShear].every(Number.isFinite)) return null;
  const shared = {
    designation, catalogue, design_basis: input.design_basis, fy_ksi: input.fy_ksi, e_ksi: input.e_ksi,
    member_length_ft: spanFt, unbraced_length_ft: input.unbraced_length_ft,
    ...(input.c_b === undefined ? {} : { c_b: input.c_b }), restraints: input.restraints,
  };
  if (input.design_basis === "LRFD") {
    const mu = input.mu_excluding_self_weight_kip_ft + weightMoment;
    const vu = input.vu_excluding_self_weight_kip + weightShear;
    return [mu, vu].every(Number.isFinite) ? { ...shared, design_basis: "LRFD", mu_kip_ft: mu, vu_kip: vu } : null;
  }
  const ma = input.ma_excluding_self_weight_kip_ft + weightMoment;
  const va = input.va_excluding_self_weight_kip + weightShear;
  return [ma, va].every(Number.isFinite) ? { ...shared, design_basis: "ASD", ma_kip_ft: ma, va_kip: va } : null;
}

function propertyNumber(catalogue: SteelCatalogue, designation: string, key: SteelPropertyKey): number | null {
  const request = catalogue.require(designation, [key], { verified: true });
  if (!request.ok) return null;
  return key === "W" ? catalogue.valueIn(request.shape, key, "plf") : key === "Ix" ? catalogue.valueIn(request.shape, key, "in4") : null;
}

function evaluateCandidate(input: WBeamDesignInput, designation: string, catalogue: SteelCatalogue, spanFt: number): WBeamCandidateResult {
  const liveLimitIn = spanFt * 12 / input.live_limit_denominator;
  const totalLimitIn = spanFt * 12 / input.total_limit_denominator;
  const blank = (status: WBeamCandidateStatus, diagnostics: readonly string[], weightPlf: number | null = null): WBeamCandidateResult => ({
    designation, status, evaluation: "unevaluable", weight_plf: weightPlf, strength: null, strength_steps: [], strength_status: null, flexural_utilization: null, shear_utilization: null,
    strength_governing_limit_state: null, live_deflection_in: null, live_peak_ft: null, live_ratio: null,
    live_limit_in: liveLimitIn, live_pass: null, total_deflection_in: null, total_peak_ft: null, total_ratio: null,
    total_limit_in: totalLimitIn, total_pass: null, diagnostics,
  });
  const found = catalogue.find(designation);
  if (!found.ok) return blank("incomplete", [found.message]);
  if (found.shape.family !== "W") return blank("unsupported", [`${found.shape.id} is ${found.shape.family}, not a rolled W section.`]);
  const weightPlf = propertyNumber(catalogue, found.shape.id, "W");
  if (weightPlf === null || !(weightPlf > 0 && Number.isFinite(weightPlf))) {
    const property = catalogue.require(found.shape.id, ["W"], { verified: true });
    return blank("incomplete", [property.ok ? `${found.shape.id} has a nonpositive or nonfinite verified W weight.` : property.message]);
  }
  const ixIn4 = propertyNumber(catalogue, found.shape.id, "Ix");
  if (ixIn4 === null || !(ixIn4 > 0 && Number.isFinite(ixIn4))) {
    const property = catalogue.require(found.shape.id, ["Ix"], { verified: true });
    return blank("incomplete", [property.ok ? `${found.shape.id} has a nonpositive or nonfinite verified Ix.` : property.message], weightPlf);
  }
  const strength = strengthInput(input, found.shape.id, input.catalogue, spanFt, weightPlf);
  if (!strength) return blank("incomplete", [`${found.shape.id}: candidate self-weight produced a nonfinite required strength.`], weightPlf);
  const strengthOutput = evaluateWBeamStrength(strength, catalogue, "model");
  const strengthResult = strengthOutput.detail as WBeamStrengthResult;
  if (strengthResult.status !== "complete") return blank(strengthResult.status === "unsupported" ? "unsupported" : "incomplete", strengthResult.diagnostics, weightPlf);

  try {
    const liveLoads = toSimpleLoads(input.service_live, spanFt);
    const deadLoads = toSimpleLoads(input.service_dead, spanFt);
    const equipmentLoads = toSimpleLoads(input.service_equipment, spanFt);
    const live = simpleBeam({
      span: qty("length", spanFt, "ft"), uniform: qty("line_load", input.service_live.uniform_plf, "plf"), pointLoads: liveLoads,
      elasticModulus: qty("stress", input.e_ksi, "ksi"), momentOfInertia: qty("second_moment_of_area", ixIn4, "in4"),
    });
    const total = simpleBeam({
      span: qty("length", spanFt, "ft"),
      uniform: qty("line_load", input.service_dead.uniform_plf + input.service_live.uniform_plf + input.service_equipment.uniform_plf + weightPlf, "plf"),
      pointLoads: [...deadLoads, ...liveLoads, ...equipmentLoads],
      elasticModulus: qty("stress", input.e_ksi, "ksi"), momentOfInertia: qty("second_moment_of_area", ixIn4, "in4"),
    });
    if (live.maxDeflection === undefined || live.maxDeflectionAt === undefined || total.maxDeflection === undefined || total.maxDeflectionAt === undefined) {
      return blank("incomplete", [`${found.shape.id} did not produce finite deflection results.`], weightPlf);
    }
    const liveIn = to(live.maxDeflection, "in");
    const totalIn = to(total.maxDeflection, "in");
    const livePeakFt = to(live.maxDeflectionAt, "ft");
    const totalPeakFt = to(total.maxDeflectionAt, "ft");
    if (![liveIn, totalIn, livePeakFt, totalPeakFt].every(Number.isFinite)) return blank("incomplete", [`${found.shape.id} produced a nonfinite serviceability result.`], weightPlf);
    const livePass = Math.abs(liveIn) <= liveLimitIn;
    const totalPass = Math.abs(totalIn) <= totalLimitIn;
    const liveRatio = liveIn === 0 ? null : spanFt * 12 / Math.abs(liveIn);
    const totalRatio = totalIn === 0 ? null : spanFt * 12 / Math.abs(totalIn);
    const strengthPass = strengthResult.flexure !== null && strengthResult.shear !== null
      && strengthResult.flexure.utilization <= 1 && strengthResult.shear.utilization <= 1;
    const diagnostics = [
      ...strengthResult.diagnostics,
      `Candidate self-weight ${weightPlf} plf was added to service total load and multiplied by the caller's explicit strength coefficient ${input.strength_self_weight_factor}.`,
      `Service limits were supplied explicitly as live L/${input.live_limit_denominator} and total L/${input.total_limit_denominator}; only the supplied service load cases were analyzed.`,
      ...(strengthPass ? [] : ["At least one AISC strength demand exceeds the available strength."]),
      ...(livePass ? [] : ["Live-load deflection exceeds its explicitly supplied limit."]),
      ...(totalPass ? [] : ["Total-load deflection exceeds its explicitly supplied limit."]),
    ];
    return {
      designation: found.shape.id,
      status: strengthPass && livePass && totalPass ? "pass" : "fail",
      evaluation: strengthPass && livePass && totalPass ? "verified_pass" : "verified_fail",
      weight_plf: weightPlf,
      strength: strengthResult, strength_steps: strengthOutput.steps,
      strength_status: strengthResult.status, flexural_utilization: strengthResult.flexure?.utilization ?? null,
      shear_utilization: strengthResult.shear?.utilization ?? null, strength_governing_limit_state: strengthResult.governing_limit_state,
      live_deflection_in: liveIn, live_peak_ft: livePeakFt, live_ratio: liveRatio, live_limit_in: liveLimitIn, live_pass: livePass,
      total_deflection_in: totalIn, total_peak_ft: totalPeakFt, total_ratio: totalRatio, total_limit_in: totalLimitIn, total_pass: totalPass,
      diagnostics,
    };
  } catch (error) {
    return blank("incomplete", [`${found.shape.id}: ${error instanceof Error ? error.message : String(error)}`], weightPlf);
  }
}

/** Evaluate every eligible W row in the supplied catalogue (or a caller's candidate subset). */
export function runWBeamDesign(input: WBeamDesignInput, model: Pick<ModelState, "elements"> | null): Output {
  if (!model) return incomplete(input, "Open a model containing the modeled beam before running W-beam design.");
  const member = model.elements[input.beam_id];
  if (member?.kind !== "beam" || member.classId !== "struct.beam_steel") return incomplete(input, `${input.beam_id} is not a modeled structural steel beam.`);
  const section = wBeamMember(model, member);
  if ("message" in section) return incomplete(input, section.message);
  const { spanFt } = section;
  if (input.unbraced_length_ft > spanFt) return incomplete(input, "The stated unbraced length exceeds the modeled beam span.", spanFt);
  if (!input.service_loads_complete) return incomplete(input, "The supplied service load cases are marked incomplete or unknown; no passing serviceability result is reported.", spanFt);

  const noBaseDemand = input.design_basis === "LRFD"
    ? input.mu_excluding_self_weight_kip_ft === 0 && input.vu_excluding_self_weight_kip === 0
    : input.ma_excluding_self_weight_kip_ft === 0 && input.va_excluding_self_weight_kip === 0;
  if (noBaseDemand && [input.service_dead, input.service_live, input.service_equipment].some((load) =>
    load.uniform_plf > 0 || load.point_loads.some((point) => point.p_lbf > 0 && point.a_ft > 0 && point.a_ft < spanFt))) {
    return incomplete(input, "Service loads act on the span, but both strength demands excluding self-weight are zero. Provide the governing required strengths before selecting a section.", spanFt);
  }

  let catalogue: SteelCatalogue;
  try {
    catalogue = steelCatalogueFromLookupTable(input.catalogue);
  } catch (error) {
    return incomplete(input, `The explicit structural steel catalogue was refused: ${error instanceof Error ? error.message : String(error)}`, spanFt);
  }
  const candidateNames = input.candidate_designations ?? catalogue.shapes("W").map((shape) => shape.id);
  if (candidateNames.length === 0) return incomplete(input, "The selected catalogue contains no W-shape candidates.", spanFt);
  const candidates = [...new Set(candidateNames)].map((name) => evaluateCandidate(input, name, catalogue, spanFt));
  const passing = candidates.filter((candidate) => candidate.evaluation === "verified_pass" && candidate.weight_plf !== null)
    .sort((a, b) => (a.weight_plf as number) - (b.weight_plf as number) || (a.designation < b.designation ? -1 : a.designation > b.designation ? 1 : 0));
  const unevaluable = candidates.filter((candidate) => candidate.evaluation === "unevaluable");
  const bestPassing = passing[0] ?? null;
  // An unevaluable candidate can disprove the ranking only when it could weigh
  // less (or tie) the best passing candidate. Unknown weights always block proof.
  const rankingBlocked = bestPassing !== null && unevaluable.some((candidate) =>
    candidate.weight_plf === null || candidate.weight_plf <= (bestPassing.weight_plf as number));
  const selected = bestPassing && !rankingBlocked ? bestPassing : null;
  const provisional = bestPassing && rankingBlocked ? bestPassing : null;
  const status: WBeamDesignResult["status"] = selected
    ? "selected"
    : provisional
      ? "provisional"
      : unevaluable.length > 0
        ? "incomplete"
        : "no_solution";
  const diagnostics = [
    ...(status === "selected"
      ? ["This is the proven lightest passing W section among the supplied candidates: every candidate that could be lighter was evaluated."]
      : status === "provisional"
        ? [`${bestPassing?.designation} is a provisional passing recommendation only; one or more unevaluable candidates have unknown weight or weigh no more than the recommendation.`]
      : status === "incomplete"
        ? ["No passing candidate was found, and one or more supplied candidates were unevaluable; a no-solution conclusion cannot be established."]
        : ["Every supplied candidate was evaluated, and none passes all required checks."]),
    ...candidates.filter((candidate) => candidate.evaluation === "verified_fail")
      .map((candidate) => `Verified failing candidate ${candidate.designation}: ${candidate.diagnostics.join(" ")}`),
    ...unevaluable.map((candidate) => `Unevaluable candidate ${candidate.designation} (${candidate.status}; ${candidate.weight_plf === null ? "weight unknown" : `verified weight ${candidate.weight_plf} plf`}): ${candidate.diagnostics.join(" ")}`),
    `Candidate ranking covers ${input.candidate_designations ? "only the supplied designation list" : "all W rows in the explicit lookup table"}; no optimum outside that set or supported check scope is claimed.`,
    "The calculation uses an explicit lookup-table payload; it does not resolve a firm or project library table or its revision.",
    "Model-derived LRFD/ASD load combinations are not available here. Required strengths and the candidate self-weight coefficient are supplied explicitly.",
    "Serviceability uses the explicit dead, live and equipment cases with Euler–Bernoulli simple-span bending only; results are not a complete building-code compliance determination.",
    ...(status === "no_solution" ? ["No evaluated candidate passes strength, live deflection, and total deflection."] : []),
  ];
  const governingCheck = selected ? (() => {
    const normalized = [
      { name: "flexure" as const, utilization: selected.flexural_utilization ?? -1 },
      { name: "shear" as const, utilization: selected.shear_utilization ?? -1 },
      { name: "live deflection" as const, utilization: selected.live_deflection_in === 0 ? 0 : Math.abs(selected.live_deflection_in ?? Infinity) / selected.live_limit_in },
      { name: "total deflection" as const, utilization: selected.total_deflection_in === 0 ? 0 : Math.abs(selected.total_deflection_in ?? Infinity) / selected.total_limit_in },
    ];
    return normalized.sort((a, b) => b.utilization - a.utilization)[0]?.name ?? null;
  })() : null;
  const detail: WBeamDesignResult = {
    status, beam_id: input.beam_id, span_ft: spanFt, design_basis: input.design_basis,
    selected_designation: selected?.designation ?? null, selected_weight_plf: selected?.weight_plf ?? null,
    provisional_designation: provisional?.designation ?? null, provisional_weight_plf: provisional?.weight_plf ?? null,
    governing_check: governingCheck,
    catalogue: { publication: catalogue.source.publication, release: catalogue.source.release, scope: "explicit payload" },
    load_basis: "Explicit service-level dead, live and equipment loads. Strength required demands exclude candidate beam self-weight and receive only the explicitly stated self-weight coefficient.",
    service_criteria: { live: `L/${input.live_limit_denominator}`, total: `L/${input.total_limit_denominator}` },
    diagnostics, candidates,
  };
  const sourceCitation: Citation = { source: "method", code: catalogue.source.publication, edition: catalogue.source.release, clause: input.catalogue.slot, text: `${catalogue.source.publication} ${catalogue.source.release}, explicit W-shape lookup table` };
  const criterionCitation = (basis: "live" | "total", denominator: number): Citation => ({ source: "design_criteria", code: "User-supplied serviceability criterion", edition: null, clause: `L/${denominator}`, detail: `${basis} load case`, text: `Explicit ${basis}-load deflection limit L/${denominator}` });
  const values: Value[] = [
    { key: "w_beam_design_status", label: "Sizing result", value: status, unit: null, cite: [DESIGN_BASIS, sourceCitation] },
    { key: "w_beam_selected_section", label: "Proven lightest passing W section", value: selected?.designation ?? null, unit: null, cite: [DESIGN_BASIS, sourceCitation] },
    ...(provisional ? [
      { key: "w_beam_provisional_section", label: "Provisional passing recommendation", value: provisional.designation, unit: null, cite: [DESIGN_BASIS, sourceCitation] },
      { key: "w_beam_provisional_section_weight", label: "Provisional section weight", value: Number(provisional.weight_plf?.toFixed(3)), unit: "plf" as const, cite: [sourceCitation] },
    ] : []),
    ...(selected ? [
      { key: "w_beam_section_weight", label: "Section weight", value: Number(selected.weight_plf?.toFixed(3)), unit: "plf" as const, cite: [sourceCitation] },
      { key: "w_beam_live_deflection", label: "Live-load max deflection", value: Number(selected.live_deflection_in?.toFixed(5)), unit: "in" as const, cite: [SERVICE_METHOD, criterionCitation("live", input.live_limit_denominator)] },
      { key: "w_beam_live_ratio", label: "Live-load span / deflection", value: selected.live_ratio === null ? null : Number(selected.live_ratio.toFixed(2)), unit: null, cite: [SERVICE_METHOD, criterionCitation("live", input.live_limit_denominator)] },
      { key: "w_beam_total_deflection", label: "Total-load max deflection", value: Number(selected.total_deflection_in?.toFixed(5)), unit: "in" as const, cite: [SERVICE_METHOD, criterionCitation("total", input.total_limit_denominator)] },
      { key: "w_beam_total_ratio", label: "Total-load span / deflection", value: selected.total_ratio === null ? null : Number(selected.total_ratio.toFixed(2)), unit: null, cite: [SERVICE_METHOD, criterionCitation("total", input.total_limit_denominator)] },
      { key: "w_beam_flexural_demand", label: input.design_basis === "LRFD" ? "Required flexural strength Mu" : "Required flexural strength Ma", value: selected.strength?.flexure?.demand_kip_ft ?? null, unit: "kip.ft" as const, cite: [DESIGN_BASIS, sourceCitation] },
      { key: "w_beam_flexural_available", label: input.design_basis === "LRFD" ? "Available flexural strength φbMn" : "Available flexural strength Mn/Ωb", value: selected.strength?.flexure?.available_kip_ft ?? null, unit: "kip.ft" as const, cite: [DESIGN_BASIS, sourceCitation] },
      { key: "w_beam_shear_demand", label: input.design_basis === "LRFD" ? "Required shear strength Vu" : "Required shear strength Va", value: selected.strength?.shear?.demand_kip ?? null, unit: "kip" as const, cite: [DESIGN_BASIS, sourceCitation] },
      { key: "w_beam_shear_available", label: input.design_basis === "LRFD" ? "Available shear strength φvVn" : "Available shear strength Vn/Ωv", value: selected.strength?.shear?.available_kip ?? null, unit: "kip" as const, cite: [DESIGN_BASIS, sourceCitation] },
      { key: "w_beam_flexural_utilization", label: "Flexural utilization", value: Number(selected.flexural_utilization?.toFixed(5)), unit: "ratio" as const, cite: [DESIGN_BASIS, sourceCitation] },
      { key: "w_beam_shear_utilization", label: "Shear utilization", value: Number(selected.shear_utilization?.toFixed(5)), unit: "ratio" as const, cite: [DESIGN_BASIS, sourceCitation] },
      { key: "w_beam_governing_check", label: "Governing check", value: governingCheck, unit: null, cite: [DESIGN_BASIS, criterionCitation("live", input.live_limit_denominator), criterionCitation("total", input.total_limit_denominator)] },
    ] : []),
  ];
  const output: Output = {
    values,
    steps: [
      { label: "Candidate evaluation", detail: `${candidates.length} W candidate(s): ${passing.length} verified passing, ${candidates.filter((candidate) => candidate.evaluation === "verified_fail").length} verified failing, ${unevaluable.length} unevaluable. Each candidate's diagnostics are included in the result.`, cite: [sourceCitation] },
      ...(selected?.strength_steps ?? []),
      ...(selected ? [{ label: "Selection", detail: `${selected.designation} is the proven lightest passing supplied candidate at ${selected.weight_plf?.toFixed(3)} plf. Its live deflection is ${selected.live_deflection_in?.toFixed(5)} in (${selected.live_ratio?.toFixed(1) ?? "zero-load"} ratio) and total deflection is ${selected.total_deflection_in?.toFixed(5)} in (${selected.total_ratio?.toFixed(1) ?? "zero-load"} ratio).`, cite: [DESIGN_BASIS, SERVICE_METHOD, sourceCitation, criterionCitation("live", input.live_limit_denominator), criterionCitation("total", input.total_limit_denominator)] }] : []),
      ...(provisional ? [{ label: "Provisional recommendation", detail: `${provisional.designation} passes the evaluated checks at ${provisional.weight_plf?.toFixed(3)} plf, but an unevaluable candidate could tie or be lighter. This recommendation is not eligible for automatic application.`, cite: [DESIGN_BASIS, SERVICE_METHOD, sourceCitation] }] : []),
      { label: "Application boundary", detail: "This calculation is read-only. Initial assignment must be staged as an explicit model edit and accepted through the host's normal approval transaction.", cite: [] },
    ],
    issues: [
      { severity: "info", message: "The design includes only the explicit service load cases and demands supplied by the caller; it does not infer serviceability criteria, LRFD/ASD combinations, restraint, material grade, or catalogue provenance.", cite: [DESIGN_BASIS, SERVICE_METHOD] },
      ...(status === "no_solution" ? [{ severity: "error" as const, message: "No evaluated W candidate passes all required checks.", cite: [DESIGN_BASIS, SERVICE_METHOD] }] : []),
      ...(status === "incomplete" ? [{ severity: "warning" as const, message: "No passing design was established because at least one candidate or input was incomplete or unsupported.", cite: [DESIGN_BASIS, SERVICE_METHOD] }] : []),
      ...(status === "provisional" ? [{ severity: "warning" as const, message: "A passing W section is provisional because an unevaluable candidate could tie or be lighter; review the candidate diagnostics before proceeding.", cite: [DESIGN_BASIS, SERVICE_METHOD] }] : []),
    ],
    detail,
  };
  return output;
}

export const W_BEAM_DESIGN_CALC = defineCalc({
  id: W_BEAM_DESIGN_CALC_ID,
  version: W_BEAM_DESIGN_CALC_VERSION,
  domain: "struct",
  title: "W-beam strength, serviceability, and candidate selection",
  summary: "Model-linked W-shape candidate evaluation using explicit LRFD/ASD required strengths, verified catalogue properties, explicit service loads, and user-selected live and total deflection limits. The read-only calc distinguishes a proven lightest passing candidate from a provisional recommendation.",
  codeFamily: null,
  needsModel: true,
  modelKinds: ["beam", "level", "element_type"],
  input: wBeamDesignInputSchema.meta({ type: "object" }),
  example: {
    beam_id: "beam-to-size", catalogue: syntheticDesignCatalogue(), candidate_designations: ["W-SYNTH-DESIGN"],
    design_basis: "LRFD", fy_ksi: 50, e_ksi: 29000, unbraced_length_ft: 8, mu_excluding_self_weight_kip_ft: 150,
    vu_excluding_self_weight_kip: 100, strength_self_weight_factor: 1.2,
    restraints: { support_rotation: "restrained", segment_ends: "both_ends_lateral_or_twist_braced", load_height: "shear_center", bending_axis: "major", support_condition: "simple_span", composite_action: "none", other_actions: "none", section_condition: "intact", web_transverse_stiffeners: "none" },
    service_loads_complete: true,
    service_dead: { uniform_plf: 100, point_loads: [] },
    service_live: { uniform_plf: 500, point_loads: [] },
    service_equipment: { uniform_plf: 0, point_loads: [] },
    live_limit_denominator: 360, total_limit_denominator: 240,
  },
  run: (input, context) => runWBeamDesign(input, context.model),
});
