import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import type { ModelState } from "@permitzip/bim-kernel";
import { wBeamMember } from "./w-beam-member";
import { elementTypeValue } from "@permitzip/bim-kernel/elements";
import { convert, to } from "@permitzip/bim-units";
import { sectionById } from "./sections";
import { z } from "zod";
import { lookupTableSchema } from "@permitzip/bim-kernel/policy";
import { steelCatalogueFromLookupTable } from "./steel-catalogue/lookup-table";
import { halfSourceStep } from "./steel-catalogue/source-pair";
import { STEEL_PROPERTY_BY_KEY } from "./steel-catalogue/properties";
import type { SteelCatalogue } from "./steel-catalogue/catalogue";
import type { SteelShape, SteelPropertyKey } from "./steel-catalogue";

const commonInput = {
  designation: z.string().trim().min(1).max(120),
  catalogue: lookupTableSchema,
  fy_ksi: z.number().finite().positive(),
  e_ksi: z.number().finite().positive(),
  member_length_ft: z.number().finite().positive(),
  unbraced_length_ft: z.number().finite().positive(),
  c_b: z.number().finite().positive().optional(),
  restraints: z.object({
    support_rotation: z.enum(["restrained", "unrestrained"]),
    segment_ends: z.enum(["both_ends_lateral_or_twist_braced", "other_or_unknown"]),
    load_height: z.enum(["shear_center", "compression_flange", "other_or_unknown"]),
    bending_axis: z.enum(["major", "minor"]),
    support_condition: z.enum(["simple_span", "other_or_unknown"]),
    composite_action: z.enum(["none", "present_or_unknown"]),
    other_actions: z.enum(["none", "present_or_unknown"]),
    section_condition: z.enum(["intact", "modified_or_unknown"]),
    web_transverse_stiffeners: z.enum(["none", "present"]),
  }).strict(),
} as const;

/** Explicit required strengths; the caller selects LRFD or ASD and supplies matching demands. */
export const wBeamStrengthInputSchema = z.discriminatedUnion("design_basis", [
  z.object({ ...commonInput, design_basis: z.literal("LRFD"), mu_kip_ft: z.number().finite().nonnegative(), vu_kip: z.number().finite().nonnegative() }).strict(),
  z.object({ ...commonInput, design_basis: z.literal("ASD"), ma_kip_ft: z.number().finite().nonnegative(), va_kip: z.number().finite().nonnegative() }).strict(),
]);
export type WBeamStrengthInput = z.output<typeof wBeamStrengthInputSchema>;

const { designation: _designationInput, ...strengthCommonInput } = commonInput;
const modelLinkedCommonInput = { ...strengthCommonInput, beam_id: z.string().trim().min(1).max(200) } as const;
/** Strength inputs for an existing modeled steel beam; designation comes only from its assigned `struct.section`. */
export const wBeamStrengthModelInputSchema = z.discriminatedUnion("design_basis", [
  z.object({ ...modelLinkedCommonInput, design_basis: z.literal("LRFD"), mu_kip_ft: z.number().finite().nonnegative(), vu_kip: z.number().finite().nonnegative() }).strict(),
  z.object({ ...modelLinkedCommonInput, design_basis: z.literal("ASD"), ma_kip_ft: z.number().finite().nonnegative(), va_kip: z.number().finite().nonnegative() }).strict(),
]);
export type WBeamStrengthModelInput = z.output<typeof wBeamStrengthModelInputSchema>;

export const W_BEAM_STRENGTH_CALC_ID = "struct.w_beam_strength";
export const W_BEAM_STRENGTH_CALC_VERSION = "1.2.2";
export const W_BEAM_STRENGTH_MODEL_CALC_ID = "struct.w_beam_strength_model";
export const W_BEAM_STRENGTH_MODEL_CALC_VERSION = "1.1.3";

export type WBeamStrengthStatus = "complete" | "incomplete" | "unsupported";
export type WBeamStrengthOutcome = "pass" | "fail" | "incomplete" | "unsupported";
export type WBeamFlexureState = "flexural yielding" | "lateral-torsional buckling" | "compression-flange local buckling";

export interface WBeamLimitCheck {
  readonly limit_state: WBeamFlexureState;
  readonly clause: string;
  readonly nominal_kip_ft: number;
  readonly available_kip_ft: number;
}

export interface WBeamStrengthResult {
  readonly status: WBeamStrengthStatus;
  /** Explicit disposition of the stated demand against the available strengths. */
  readonly outcome: WBeamStrengthOutcome;
  readonly design_basis: "LRFD" | "ASD";
  readonly designation: string;
  /** Present only when the result was resolved from a modeled beam. */
  readonly beam_id?: string;
  readonly reference: "AISC 360-22";
  readonly diagnostics: readonly string[];
  readonly flexure: null | {
    readonly demand_kip_ft: number;
    readonly available_kip_ft: number;
    readonly utilization: number;
    readonly governing_limit_state: WBeamFlexureState;
    readonly nominal_governing_kip_ft: number;
    readonly checks: readonly WBeamLimitCheck[];
    readonly web_class: "compact" | "noncompact";
    readonly flange_class: "compact" | "noncompact" | "slender";
    readonly lateral_torsional_buckling_applies: boolean;
  };
  readonly shear: null | {
    readonly demand_kip: number;
    readonly available_kip: number;
    readonly utilization: number;
    readonly nominal_kip: number;
    readonly cv1: number;
    readonly clause: "G2.1(a)" | "G2.1(b)";
  };
  readonly governing_limit_state: WBeamFlexureState | "web shear" | null;
}

const AISC = Object.freeze({
  basis: { source: "code", code: "AISC 360", edition: "2022", clause: "Table B4.1a, B4.1b, F1–F4, G1–G2.1", text: "ANSI/AISC 360-22, Specification for Structural Steel Buildings" },
  flexure: { source: "code", code: "AISC 360", edition: "2022", clause: "F2–F4", text: "ANSI/AISC 360-22 Chapter F" },
  shear: { source: "code", code: "AISC 360", edition: "2022", clause: "G2.1", text: "ANSI/AISC 360-22 Section G2.1" },
  classification: { source: "code", code: "AISC 360", edition: "2022", clause: "B4.1b, Table B4.1b Cases 10 and 15", text: "ANSI/AISC 360-22 section element classification" },
}) satisfies Readonly<Record<"basis" | "flexure" | "shear" | "classification", Citation>>;

type Output = CalcOutput<WBeamStrengthResult>;
type CalcValue = Output["values"][number];
type Citation = CalcValue["cite"][number];

const emptyResult = (input: WBeamStrengthInput, status: "incomplete" | "unsupported", diagnostics: readonly string[]): WBeamStrengthResult => ({
  status,
  outcome: status,
  design_basis: input.design_basis,
  designation: input.designation,
  reference: "AISC 360-22",
  diagnostics,
  flexure: null,
  shear: null,
  governing_limit_state: null,
});

function incomplete(input: WBeamStrengthInput, message: string): Output {
  const detail = emptyResult(input, "incomplete", [message]);
  return { values: [], steps: [], issues: [{ severity: "error", message, cite: [AISC.basis] }], detail };
}

function unsupported(input: WBeamStrengthInput, messages: readonly string[]): Output {
  const detail = emptyResult(input, "unsupported", messages);
  return { values: [], steps: [], issues: messages.map((message) => ({ severity: "warning" as const, message, cite: [AISC.basis] })), detail };
}

function refusalForScope(i: WBeamStrengthInput): string[] {
  const r = i.restraints;
  const reasons: string[] = [];
  if (r.support_rotation !== "restrained") reasons.push("Only supports explicitly restrained against rotation about the member's longitudinal axis are supported (AISC 360-22 F1(b)).");
  if (r.segment_ends !== "both_ends_lateral_or_twist_braced") reasons.push("Both ends of the unbraced segment must be explicitly braced against compression-flange lateral displacement or cross-section twist.");
  if (r.load_height !== "shear_center") reasons.push("Load application at the shear center is required; destabilizing load-height effects are not modeled.");
  if (r.bending_axis !== "major") reasons.push("Only major-axis bending of a W shape is supported.");
  if (r.support_condition !== "simple_span") reasons.push("Only a simply supported, single-span member is supported.");
  if (r.composite_action !== "none") reasons.push("Composite beam action is not supported.");
  if (r.other_actions !== "none") reasons.push("Axial force, torsion, and other simultaneous actions are not supported.");
  if (r.section_condition !== "intact") reasons.push("Modified sections, including openings and cuts, are not supported.");
  if (r.web_transverse_stiffeners !== "none") reasons.push("Transverse web stiffeners and their panel-spacing effects are not supported.");
  return reasons;
}

function unitValue(catalogue: SteelCatalogue, shape: SteelShape, key: "bf_2tf" | "h_tw"): number {
  const value = catalogue.valueIn(shape, key, "1");
  if (value === null) throw new Error(`${shape.id} is missing ${key}.`);
  return value;
}
function lengthValue(catalogue: SteelCatalogue, shape: SteelShape, key: "d" | "bf" | "tw" | "tf" | "kdes" | "ry" | "rts" | "ho"): number {
  const value = catalogue.valueIn(shape, key, "in");
  if (value === null) throw new Error(`${shape.id} is missing ${key}.`);
  return value;
}
function sectionModulus(catalogue: SteelCatalogue, shape: SteelShape, key: "Zx" | "Sx"): number {
  const value = catalogue.valueIn(shape, key, "in3");
  if (value === null) throw new Error(`${shape.id} is missing ${key}.`);
  return value;
}
/** Compare the printed property with the interval implied by independently
 * rounded dimensions. This checks corroborating evidence, never verifies it. */
function agreesWithDimensions(value: number, low: number, high: number): boolean {
  const half = halfSourceStep(value);
  return Number.isFinite(value) && Number.isFinite(low) && Number.isFinite(high)
    && value > 0 && low <= value + half && high >= value - half;
}

function inertia(catalogue: SteelCatalogue, shape: SteelShape, key: "Ix" | "Iy" | "J"): number {
  const value = catalogue.valueIn(shape, key, "in4");
  if (value === null) throw new Error(`${shape.id} is missing ${key}.`);
  return value;
}

function propertyCitation(catalogue: SteelCatalogue, shape: SteelShape, key: SteelPropertyKey): Citation {
  const value = catalogue.value(shape, key);
  const evidence = value?.verification?.evidence;
  return {
    source: "method",
    code: catalogue.source.publication,
    edition: catalogue.source.release,
    clause: `${shape.id} ${key}`,
    ...(evidence ? { detail: `Property-specific evidence: ${evidence.method}, ${evidence.checkedBy}, ${evidence.checkedAt}, ${evidence.reference}, ${evidence.location}` } : {}),
    text: `${catalogue.source.publication} ${catalogue.source.release}: ${shape.id} ${key}`,
  };
}

function f2Ltb(E: number, Fy: number, Sx: number, Mp: number, ry: number, rts: number, J: number, ho: number, Lb: number, Cb: number): { nominal: number; Lp: number; Lr: number; fcr: number | null } {
  if (![Sx, Mp, ry, rts, J, ho, Lb, Cb].every((value) => Number.isFinite(value) && value > 0)) throw new Error("AISC F2 LTB needs finite positive verified section properties, unbraced length, and Cb.");
  const Lp = 1.76 * ry * Math.sqrt(E / Fy);
  const ratio = J / (Sx * ho);
  const Lr = 1.95 * rts * E / (0.7 * Fy) * Math.sqrt(ratio + Math.sqrt(ratio ** 2 + 6.76 * (0.7 * Fy / E) ** 2));
  if (!(Number.isFinite(Lp) && Lp > 0 && Number.isFinite(Lr) && Lr > Lp)) throw new Error("AISC F2 LTB limiting lengths are nonfinite or outside the applicable domain.");
  if (Lb <= Lp) return { nominal: Mp, Lp, Lr, fcr: null };
  if (Lb <= Lr) {
    const value = Cb * (Mp - (Mp - 0.7 * Fy * Sx) * (Lb - Lp) / (Lr - Lp));
    return { nominal: Math.min(value, Mp), Lp, Lr, fcr: null };
  }
  const slenderness = Lb / rts;
  const fcr = Cb * Math.PI ** 2 * E / slenderness ** 2 * Math.sqrt(1 + 0.078 * ratio * slenderness ** 2);
  return { nominal: Math.min(fcr * Sx, Mp), Lp, Lr, fcr };
}

function f4Ltb(E: number, Fy: number, Sxc: number, Myc: number, Rpc: number, FL: number, rt: number, J: number, ho: number, Lb: number, Cb: number): { nominal: number; Lp: number; Lr: number; fcr: number | null } {
  if (![Sxc, Myc, Rpc, FL, rt, Lb, Cb].every((value) => Number.isFinite(value) && value > 0) || !(Number.isFinite(J) && J >= 0)) throw new Error("AISC F4 LTB needs finite positive verified properties, unbraced length, and Cb.");
  if (J > 0 && !(Number.isFinite(ho) && ho > 0)) throw new Error("AISC F4 LTB needs a finite positive verified ho when J is used.");
  const Lp = 1.1 * rt * Math.sqrt(E / Fy);
  const ratio = J === 0 ? 0 : J / (Sxc * ho);
  const Lr = 1.95 * rt * E / FL * Math.sqrt(ratio + Math.sqrt(ratio ** 2 + 6.76 * (FL / E) ** 2));
  if (!(Number.isFinite(Lp) && Lp > 0 && Number.isFinite(Lr) && Lr > Lp)) throw new Error("AISC F4 LTB limiting lengths are nonfinite or outside the applicable domain.");
  const cap = Rpc * Myc;
  if (Lb <= Lp) return { nominal: cap, Lp, Lr, fcr: null };
  if (Lb <= Lr) {
    const value = Cb * (cap - (cap - FL * Sxc) * (Lb - Lp) / (Lr - Lp));
    return { nominal: Math.min(value, cap), Lp, Lr, fcr: null };
  }
  const slenderness = Lb / rt;
  const fcr = Cb * Math.PI ** 2 * E / slenderness ** 2 * Math.sqrt(1 + 0.078 * ratio * slenderness ** 2);
  return { nominal: Math.min(fcr * Sxc, cap), Lp, Lr, fcr };
}

/** Evaluate the explicitly supplied, property-verified design case; no loads, bracing, or material grades are inferred. */
export function runWBeamStrength(input: WBeamStrengthInput): Output {
  return evaluateWBeamStrength(input, null, "standalone");
}

/** The design loop passes its validated catalogue once per run. Never cache
 * mutable caller tables or share verification evidence between runs. */
export function evaluateWBeamStrength(input: WBeamStrengthInput, prepared: SteelCatalogue | null, scope: "standalone" | "model"): Output {
  if (input.unbraced_length_ft > input.member_length_ft) return incomplete(input, "The stated unbraced length exceeds the member length.");
  const scopeProblems = refusalForScope(input);
  if (scopeProblems.length) return unsupported(input, scopeProblems);

  let catalogue: SteelCatalogue;
  try {
    catalogue = prepared ?? steelCatalogueFromLookupTable(input.catalogue);
  } catch (error) {
    return incomplete(input, `The explicit structural steel catalogue was refused: ${error instanceof Error ? error.message : String(error)}`);
  }
  const found = catalogue.find(input.designation);
  if (!found.ok) return incomplete(input, found.message);
  const shape = found.shape;
  if (shape.family !== "W") return unsupported(input, [`${shape.id} is a ${shape.family} shape; only rolled W shapes are supported.`]);

  const E = input.e_ksi;
  const Fy = input.fy_ksi;
  if (E !== 29000) return incomplete(input, "AISC 360-22 Table B4.1a specifies steel E = 29,000 ksi; the supplied modulus must match that value.");
  const eOverFy = E / Fy;
  if (!(Number.isFinite(eOverFy) && eOverFy > 0)) return incomplete(input, "The supplied E/Fy ratio is not representable as a finite positive value.");
  const rootEFy = Math.sqrt(eOverFy);
  let classification: { lambdaF: number; lambdaW: number; lambdaPf: number; lambdaRf: number; lambdaPw: number; lambdaRw: number };
  try {
    const base = catalogue.require(shape.id, ["bf_2tf", "h_tw"], { verified: true });
    if (!base.ok) return incomplete(input, base.message);
    classification = {
      lambdaF: unitValue(catalogue, shape, "bf_2tf"),
      lambdaW: unitValue(catalogue, shape, "h_tw"),
      lambdaPf: 0.38 * rootEFy,
      lambdaRf: rootEFy,
      lambdaPw: 3.76 * rootEFy,
      lambdaRw: 5.70 * rootEFy,
    };
  } catch (error) {
    return incomplete(input, error instanceof Error ? error.message : String(error));
  }
  if (![classification.lambdaF, classification.lambdaW, classification.lambdaPf, classification.lambdaRf, classification.lambdaPw, classification.lambdaRw].every((value) => Number.isFinite(value) && value > 0)) {
    return incomplete(input, `${shape.id} has a nonfinite or nonpositive slenderness ratio or AISC classification limit.`);
  }
  if (classification.lambdaW > classification.lambdaRw) return unsupported(input, [`${shape.id} has a slender web (h/tw = ${classification.lambdaW.toFixed(3)} > λrw = ${classification.lambdaRw.toFixed(3)}); AISC 360-22 F5 is outside this check.`]);

  const webClass = classification.lambdaW <= classification.lambdaPw ? "compact" : "noncompact";
  const flangeClass = classification.lambdaF <= classification.lambdaPf ? "compact" : classification.lambdaF <= classification.lambdaRf ? "noncompact" : "slender";
  const method = webClass === "noncompact" ? "F4" : flangeClass === "compact" ? "F2" : "F3";
  const Lb = input.unbraced_length_ft * 12;
  if (!(Number.isFinite(Lb) && Lb > 0)) return incomplete(input, "The stated unbraced length cannot be represented in inches.");
  const demandM = input.design_basis === "LRFD" ? input.mu_kip_ft : input.ma_kip_ft;
  const demandV = input.design_basis === "LRFD" ? input.vu_kip : input.va_kip;
  const required = new Set<SteelPropertyKey>(["Zx", "Sx", "d", "tw"]);
  if (method === "F2" || method === "F3") required.add("ry");
  if (method === "F4") {
    for (const key of ["bf", "tf", "kdes", "Iy"] as const) required.add(key);
  }
  // Shear uses overall d·tw and the verified h/tw slenderness from the base classification request.
  try {
    const preliminary = catalogue.require(shape.id, [...required], { verified: true });
    if (!preliminary.ok) return incomplete(input, preliminary.message);
    const d = lengthValue(catalogue, shape, "d");
    const tw = lengthValue(catalogue, shape, "tw");
    // The drawing catalogue is not engineering evidence. It does determine
    // which body and self-weight will be modeled under this designation.
    const profile = scope === "model" ? sectionById(input.designation) : null;
    if (profile) {
      const dimensions = [
        ["d", "depth", to(profile.depth, "in")],
        ["tw", "web thickness", to(profile.webThickness, "in")],
        ["bf", "flange width", to(profile.flangeWidth, "in")],
        ["tf", "flange thickness", to(profile.flangeThickness, "in")],
        ["W", "weight", to(profile.weight, "plf")],
      ] as const;
      for (const [key, label, modeled] of dimensions) {
        if (!catalogue.value(shape, key)?.verified) continue;
        required.add(key);
        const value = key === "W" ? catalogue.valueIn(shape, key, "plf") : lengthValue(catalogue, shape, key);
        if (value === null || !agreesWithDimensions(value, modeled - halfSourceStep(modeled), modeled + halfSourceStep(modeled))) {
          const unit = key === "W" ? "plf" : "in";
          return incomplete(input, `${profile.id} drawing profile has a ${label} of ${modeled} ${unit}. The supplied row gives ${value} ${unit}. Reconcile the section and the catalogue before applying this result.`);
        }
      }
    }
    // A typed ratio alone can select the wrong flange buckling equation.
    // Sparse F2/F3 tables need no extra properties, but corroborating
    // evidence on the same row must agree within printed precision.
    if (catalogue.value(shape, "bf")?.verified && catalogue.value(shape, "tf")?.verified) {
      required.add("bf");
      required.add("tf");
      const bf = lengthValue(catalogue, shape, "bf");
      const tf = lengthValue(catalogue, shape, "tf");
      const minRatio = (bf - halfSourceStep(bf)) / (2 * (tf + halfSourceStep(tf)));
      const maxRatio = (bf + halfSourceStep(bf)) / (2 * (tf - halfSourceStep(tf)));
      const lambda = classification.lambdaF;
      if (!(bf > 0 && tf > 0 && agreesWithDimensions(lambda, minRatio, maxRatio))) {
        return incomplete(input, `${shape.id} has conflicting flange evidence. Check bf/(2tf) against the flange width and thickness before using this section.`);
      }
    }
    // Web class alone is insufficient. G2.1 uses the actual slenderness
    // even when two different values both place the web in F4.
    if (catalogue.value(shape, "kdes")?.verified) {
      required.add("kdes");
      const kdes = lengthValue(catalogue, shape, "kdes");
      const h = d - 2 * kdes;
      const deltaH = halfSourceStep(d) + 2 * halfSourceStep(kdes);
      const minRatio = (h - deltaH) / (tw + halfSourceStep(tw));
      const maxRatio = (h + deltaH) / (tw - halfSourceStep(tw));
      if (!(kdes > 0 && h > 0 && tw > 0 && agreesWithDimensions(classification.lambdaW, minRatio, maxRatio))) {
        return incomplete(input, `${shape.id} has conflicting web class or h/tw evidence. Check h/tw against (d − 2kdes)/tw.`);
      }
    }
    // Keep each method's verified geometry together. F4 uses the effective
    // radius rt, while F2/F3 use the tabulated weak-axis radius ry.
    let section: { method: "F2" | "F3"; ry: number; Lp: number }
      | { method: "F4"; rt: number; hc: number; ratio: number; Lp: number };
    if (method === "F4") {
      const bf = lengthValue(catalogue, shape, "bf");
      const tf = lengthValue(catalogue, shape, "tf");
      const kdes = lengthValue(catalogue, shape, "kdes");
      const hc = d - 2 * kdes;
      if (![hc, tw, bf, tf, kdes].every((value) => value > 0 && Number.isFinite(value))) return incomplete(input, `${shape.id} has nonpositive or nonfinite geometry needed by AISC F4.`);
      const rt = bf / Math.sqrt(12 * (1 + (hc * tw / (bf * tf)) / 6));
      const Iy = inertia(catalogue, shape, "Iy");
      const Iyc = bf ** 3 * tf / 12;
      const ratio = Iyc / Iy;
      if (!(Iy > 0 && Number.isFinite(Iy) && Number.isFinite(ratio))) return incomplete(input, `${shape.id} has invalid Iy for AISC F4.`);
      // Two equal flanges alone set a lower bound on the whole shape's Iy.
      const minFlangesIy = 2 * (bf - halfSourceStep(bf)) ** 3 * (tf - halfSourceStep(tf)) / 12;
      if (Iy + halfSourceStep(Iy) < minFlangesIy) {
        return incomplete(input, `${shape.id} has conflicting Iy evidence. The two flanges alone exceed the tabulated weak-axis inertia. Check Iy, bf and tf.`);
      }
      section = { method, rt, hc, ratio, Lp: 1.1 * rt * Math.sqrt(E / Fy) };
    } else {
      const ry = lengthValue(catalogue, shape, "ry");
      section = { method, ry, Lp: 1.76 * ry * Math.sqrt(E / Fy) };
    }
    const { Lp } = section;
    if (!(Number.isFinite(Lp) && Lp > 0)) return incomplete(input, `${shape.id} produced a nonfinite or nonpositive limiting length or effective radius.`);
    const ltbApplies = Lb > Lp;
    const Cb = ltbApplies ? input.c_b : undefined;
    if (ltbApplies) {
      if (Cb === undefined) return incomplete(input, `C_b is required when the unbraced length exceeds L_p (${(Lp / 12).toFixed(3)} ft). It must be explicitly determined; this check does not infer moment-gradient effects.`);
      // F1-1 uses absolute moments. Its denominator is at least 2.5 Mmax.
      if (Cb < 1 || Cb > 5) return incomplete(input, "For this supported doubly symmetric W case, AISC 360-22 F1-1 gives C_b ≥ 1.0 and ≤ 5.0. Check the moment diagram of the governing unbraced segment.");
      if (section.method === "F4") {
        if (section.ratio > 0.23) for (const key of ["J", "ho"] as const) required.add(key);
      } else {
        for (const key of ["rts", "J", "ho"] as const) required.add(key);
      }
    }
    const sectionRequest = catalogue.require(shape.id, [...required], { verified: true });
    if (!sectionRequest.ok) return incomplete(input, sectionRequest.message);

    const Zx = sectionModulus(catalogue, shape, "Zx");
    const Sx = sectionModulus(catalogue, shape, "Sx");
    if (!(Number.isFinite(Zx) && Number.isFinite(Sx) && Number.isFinite(d) && Zx >= Sx && Sx > 0 && d > 0)) return incomplete(input, `${shape.id} has invalid verified flexural or depth properties (Zx must be at least Sx, and Sx and d must be finite and positive).`);
    // For a doubly symmetric W, Zx = ∫ |y| dA and every fibre lies within d/2.
    // Compare the lowest printed Zx with the highest A × d/2 allowed by rounding.
    if (catalogue.value(shape, "A")?.verified) {
      required.add("A");
      const area = catalogue.valueIn(shape, "A", "in2");
      const maxZx = area !== null && area > 0 ? (area + halfSourceStep(area)) * (d + halfSourceStep(d)) / 2 : 0;
      if (!agreesWithDimensions(Zx, 0, maxZx)) {
        return incomplete(input, `${shape.id} has conflicting Zx evidence. Check the plastic section modulus against the upper bound A × d/2.`);
      }
    }
    // The same doubly symmetric shape must govern strength and deflection.
    if (catalogue.value(shape, "Ix")?.verified) {
      required.add("Ix");
      const Ix = inertia(catalogue, shape, "Ix");
      const minIx = (Sx - halfSourceStep(Sx)) * (d - halfSourceStep(d)) / 2;
      const maxIx = (Sx + halfSourceStep(Sx)) * (d + halfSourceStep(d)) / 2;
      if (!agreesWithDimensions(Ix, minIx, maxIx)) {
        return incomplete(input, `${shape.id} has conflicting Ix evidence. Check the strong-axis inertia against Sx × d/2.`);
      }
    }
    const Mp = method === "F4" ? Math.min(Fy * Zx, 1.6 * Fy * Sx) : Fy * Zx;
    const checks: WBeamLimitCheck[] = [];
    if (method === "F2") {
      checks.push({ limit_state: "flexural yielding", clause: "F2.1", nominal_kip_ft: Mp / 12, available_kip_ft: available(Mp / 12, input.design_basis, 0.90, 1.67) });
    }
    if (section.method === "F4") {
      const { hc, ratio, rt } = section;
      const lambdaC = hc / tw;
      if (!(Number.isFinite(ratio) && ratio > 0 && Number.isFinite(lambdaC) && lambdaC > 0)) return incomplete(input, `${shape.id} produced a nonfinite F4 compression-flange or web ratio.`);
      if (lambdaC <= classification.lambdaPw || lambdaC > classification.lambdaRw) {
        return incomplete(input, `${shape.id} has conflicting web class evidence. Tabulated h/tw is ${classification.lambdaW}, but (d − 2kdes)/tw = ${lambdaC.toFixed(3)} lies outside the F4 noncompact range. Verify the catalogue row.`);
      }
      const webRpc = ratio <= 0.23 ? 1 : Math.min(Mp / (Fy * Sx) - (Mp / (Fy * Sx) - 1) * (lambdaC - classification.lambdaPw) / (classification.lambdaRw - classification.lambdaPw), Mp / (Fy * Sx));
      const Myc = Fy * Sx;
      const compressionYield = webRpc * Myc;
      checks.push({ limit_state: "flexural yielding", clause: "F4.1, F4.9–F4.10", nominal_kip_ft: compressionYield / 12, available_kip_ft: available(compressionYield / 12, input.design_basis, 0.90, 1.67) });
      const FL = 0.7 * Fy;
      if (flangeClass === "noncompact") {
        const local = compressionYield - (compressionYield - FL * Sx) * (classification.lambdaF - classification.lambdaPf) / (classification.lambdaRf - classification.lambdaPf);
        checks.push({ limit_state: "compression-flange local buckling", clause: "F4.3, F4.13", nominal_kip_ft: local / 12, available_kip_ft: available(local / 12, input.design_basis, 0.90, 1.67) });
      } else if (flangeClass === "slender") {
        const kc = Math.max(0.35, Math.min(0.76, 4 / Math.sqrt(classification.lambdaW)));
        const local = 0.9 * E * kc * Sx / classification.lambdaF ** 2;
        checks.push({ limit_state: "compression-flange local buckling", clause: "F4.3, F4.14", nominal_kip_ft: local / 12, available_kip_ft: available(local / 12, input.design_basis, 0.90, 1.67) });
      }
      if (Cb !== undefined) {
        const J = ratio > 0.23 ? inertia(catalogue, shape, "J") : 0;
        const ho = ratio > 0.23 ? lengthValue(catalogue, shape, "ho") : 0;
        const ltb = f4Ltb(E, Fy, Sx, Myc, webRpc, FL, rt, J, ho, Lb, Cb);
        checks.push({ limit_state: "lateral-torsional buckling", clause: ltb.fcr === null ? "F4.2(b), F4-2" : "F4.2(c), F4-3–F4-5", nominal_kip_ft: ltb.nominal / 12, available_kip_ft: available(ltb.nominal / 12, input.design_basis, 0.90, 1.67) });
      }
    } else {
      if (Cb !== undefined) {
        const ltb = getF2Ltb(catalogue, shape, E, Fy, Sx, Mp, section.ry, Lb, Cb);
        const clause = section.method === "F3" ? "F2.2; F3.1" : ltb.fcr === null ? "F2.2(b), F2-2" : "F2.2(c), F2-3–F2-4";
        checks.push({ limit_state: "lateral-torsional buckling", clause, nominal_kip_ft: ltb.nominal / 12, available_kip_ft: available(ltb.nominal / 12, input.design_basis, 0.90, 1.67) });
      }
      if (section.method === "F3") addF3LocalCheck(checks, input, classification, E, Fy, Sx, Mp);
    }

    const governingFlexure = [...checks].sort((a, b) => a.available_kip_ft - b.available_kip_ft)[0];
    if (!governingFlexure || checks.some((check) => !Number.isFinite(check.nominal_kip_ft) || !(check.nominal_kip_ft > 0))) return incomplete(input, `${shape.id} produced a nonfinite or nonpositive flexural strength from the supplied properties.`);
    const flexureAvailable = governingFlexure.available_kip_ft;
    const flexureUtilization = flexureAvailable > 0 ? demandM / flexureAvailable : Number.POSITIVE_INFINITY;

    const hTw = classification.lambdaW;
    const webArea = d * tw;
    if (!(Number.isFinite(tw) && tw > 0 && Number.isFinite(webArea) && webArea > 0)) return incomplete(input, `${shape.id} has a nonpositive or nonfinite web thickness or shear area.`);
    const shearAThreshold = 2.24 * Math.sqrt(E / Fy);
    let cv1 = 1;
    let shearClause: "G2.1(a)" | "G2.1(b)" = "G2.1(a)";
    let phiV = 1;
    let omegaV = 1.5;
    if (hTw > shearAThreshold) {
      shearClause = "G2.1(b)";
      phiV = 0.90;
      omegaV = 1.67;
      const kv = 5.34; // G2-5(i), no transverse stiffeners (explicitly required above).
      const bucklingThreshold = 1.10 * Math.sqrt(kv * E / Fy);
      cv1 = hTw <= bucklingThreshold ? 1 : bucklingThreshold / hTw;
    }
    const nominalShear = 0.6 * Fy * webArea * cv1;
    const shearAvailable = input.design_basis === "LRFD" ? phiV * nominalShear : nominalShear / omegaV;
    const shearUtilization = demandV / shearAvailable;
    if (![flexureAvailable, flexureUtilization, nominalShear, shearAvailable, shearUtilization, ...checks.map((check) => check.nominal_kip_ft)].every(Number.isFinite)) {
      return incomplete(input, `${shape.id} produced a nonfinite strength or demand/capacity ratio; the supplied inputs cannot be represented safely.`);
    }

    const flexure: NonNullable<WBeamStrengthResult["flexure"]> = {
      demand_kip_ft: demandM,
      available_kip_ft: flexureAvailable,
      utilization: flexureUtilization,
      governing_limit_state: governingFlexure.limit_state,
      nominal_governing_kip_ft: governingFlexure.nominal_kip_ft,
      checks,
      web_class: webClass,
      flange_class: flangeClass,
      lateral_torsional_buckling_applies: ltbApplies,
    };
    const shear: NonNullable<WBeamStrengthResult["shear"]> = { demand_kip: demandV, available_kip: shearAvailable, utilization: shearUtilization, nominal_kip: nominalShear, cv1, clause: shearClause };
    const governing = flexureUtilization >= shearUtilization ? governingFlexure.limit_state : "web shear";
    const diagnostics = [
      `Flexural path: AISC ${method}; ${webClass} web, ${flangeClass} flange.${ltbApplies ? ` Caller supplied C_b = ${input.c_b} for lateral-torsional buckling. Verify the governing unbraced segment and its moment diagram.` : " L_b ≤ L_p, so lateral-torsional buckling does not apply."}`,
      `Shear path: AISC ${shearClause}, C_v1 = ${cv1.toFixed(6)}; no transverse stiffeners are assumed because their absence was explicitly supplied.`,
      "Required strengths were supplied directly by the caller; no model loads, combinations, or load factors were inferred.",
    ];
    const outcome: WBeamStrengthOutcome = flexureUtilization <= 1 && shearUtilization <= 1 ? "pass" : "fail";
    const detail: WBeamStrengthResult = { status: "complete", outcome, design_basis: input.design_basis, designation: shape.id, reference: "AISC 360-22", diagnostics, flexure, shear, governing_limit_state: governing };
    const sectionKeys: SteelPropertyKey[] = [...new Set<SteelPropertyKey>(["bf_2tf", "h_tw", ...required])];
    const citations = [AISC.basis, AISC.classification, AISC.flexure, AISC.shear, ...sectionKeys.map((key) => propertyCitation(catalogue, shape, key))];
    const value = (key: string, label: string, n: number, unit: CalcValue["unit"], cite: readonly Citation[] = citations): CalcValue => ({ key, label, value: round(n, 5), unit, cite });
    const values = [
      { key: "strength_outcome", label: "Strength check outcome", value: outcome, unit: null, cite: [AISC.basis] },
      value("flexural_demand", input.design_basis === "LRFD" ? "Mu" : "Ma", demandM, "kip.ft"),
      value("flexural_available", input.design_basis === "LRFD" ? "φbMn" : "Mn/Ωb", flexureAvailable, "kip.ft", [AISC.flexure, ...sectionKeys.map((key) => propertyCitation(catalogue, shape, key))]),
      value("flexural_utilization", "Flexural demand / available", flexureUtilization, "ratio"),
      value("flexural_nominal_governing", `Nominal ${governingFlexure.limit_state}`, governingFlexure.nominal_kip_ft, "kip.ft"),
      value("shear_demand", input.design_basis === "LRFD" ? "Vu" : "Va", demandV, "kip"),
      value("shear_available", input.design_basis === "LRFD" ? "φvVn" : "Vn/Ωv", shearAvailable, "kip", [AISC.shear, ...sectionKeys.map((key) => propertyCitation(catalogue, shape, key))]),
      value("shear_utilization", "Shear demand / available", shearUtilization, "ratio"),
      value("shear_cv1", "Web shear coefficient Cv1", cv1, "ratio", [AISC.shear, ...sectionKeys.map((key) => propertyCitation(catalogue, shape, key))]),
      { key: "governing_limit_state", label: "Governing limit state", value: governing, unit: null, cite: citations },
    ];
    const steps = [
      { label: "Section classification", detail: `λf = bf/(2tf) = ${classification.lambdaF.toFixed(5)}; λp,f = ${classification.lambdaPf.toFixed(5)}, λr,f = ${classification.lambdaRf.toFixed(5)}. h/tw = ${classification.lambdaW.toFixed(5)}; λp,w = ${classification.lambdaPw.toFixed(5)}, λr,w = ${classification.lambdaRw.toFixed(5)}.`, cite: [AISC.classification, ...["bf_2tf", "h_tw"].map((key) => propertyCitation(catalogue, shape, key as SteelPropertyKey))] },
      ...checks.map((check) => ({ label: check.limit_state, detail: `AISC ${check.clause}: Mn = ${check.nominal_kip_ft.toFixed(5)} kip·ft; ${input.design_basis === "LRFD" ? "φb" : "1/Ωb"} available = ${check.available_kip_ft.toFixed(5)} kip·ft.`, cite: [AISC.flexure] })),
      { label: "Web shear", detail: `AISC ${shearClause}: Aw = d·tw = ${webArea.toFixed(5)} in²; Vn = 0.6FyAwCv1 = ${nominalShear.toFixed(5)} kip; available = ${shearAvailable.toFixed(5)} kip.`, cite: [AISC.shear, propertyCitation(catalogue, shape, "d"), propertyCitation(catalogue, shape, "tw"), propertyCitation(catalogue, shape, "h_tw")] },
    ];
    const issues = [
      { severity: "info" as const, message: `AISC 360-22 member check outcome: ${outcome}. It uses explicit ${input.design_basis} required strengths and stated restraint inputs; it does not determine load combinations.`, cite: [AISC.basis] },
      ...(flexureUtilization > 1 ? [{ severity: "error" as const, message: `Flexural demand is ${(flexureUtilization * 100).toFixed(1)}% of available strength.`, cite: [AISC.flexure] }] : []),
      ...(shearUtilization > 1 ? [{ severity: "error" as const, message: `Shear demand is ${(shearUtilization * 100).toFixed(1)}% of available strength.`, cite: [AISC.shear] }] : []),
    ];
    return { values, steps, issues, detail };
  } catch (error) {
    return incomplete(input, error instanceof Error ? error.message : String(error));
  }
}

function modelRefusal(input: WBeamStrengthModelInput, outcome: "incomplete" | "unsupported", message: string, designation = "(unassigned)"): Output {
  const detail: WBeamStrengthResult = {
    status: outcome,
    outcome,
    design_basis: input.design_basis,
    designation,
    beam_id: input.beam_id,
    reference: "AISC 360-22",
    diagnostics: [message],
    flexure: null,
    shear: null,
    governing_limit_state: null,
  };
  return {
    values: [
      { key: "modeled_beam", label: "Modeled beam", value: input.beam_id, unit: null, cite: [AISC.basis] },
      { key: "strength_outcome", label: "Strength check outcome", value: outcome, unit: null, cite: [AISC.basis] },
    ],
    steps: [{ label: "Model-linked member", detail: message, cite: [AISC.basis] }],
    issues: [{ severity: outcome === "incomplete" ? "error" : "warning", message, cite: [AISC.basis], elementIds: [input.beam_id] }],
    detail,
  };
}

/** Resolve a modeled steel beam's assigned section, then delegate all engineering checks to the shared strength engine. */
export function runWBeamStrengthOnModel(input: WBeamStrengthModelInput, model: ModelState | null): Output {
  if (!model) return modelRefusal(input, "incomplete", "A model is required to resolve the beam's assigned struct.section.");
  const element = model.elements[input.beam_id];
  if (!element) return modelRefusal(input, "incomplete", `Modeled beam ${input.beam_id} was not found.`);
  if (element.kind !== "beam" || element.classId !== "struct.beam_steel") {
    return modelRefusal(input, "unsupported", `${input.beam_id} is not a modeled structural steel beam.`);
  }
  const assigned = elementTypeValue(model.elements, element, "struct.section");
  if (typeof assigned !== "string" || assigned.trim().length === 0) {
    return modelRefusal(input, "incomplete", `${input.beam_id} has no assigned struct.section; assign a supported W section before checking strength.`);
  }
  const designation = assigned.trim();
  const member = wBeamMember(model, element);
  if ("message" in member) return modelRefusal(input, member.status, member.message, designation);
  // The member length bounds Lb. A different analytical length belongs to the
  // standalone check. Do not change either length to force an apparent match.
  const { spanFt } = member;
  if (Math.abs(input.member_length_ft - spanFt) > 8 * Number.EPSILON * Math.max(spanFt, input.member_length_ft)) {
    return modelRefusal(input, "incomplete", `${input.beam_id} has a ${spanFt} ft modeled axis. The stated member length is ${input.member_length_ft} ft. Review the span or use struct.w_beam_strength for a separate analytical member.`, designation);
  }
  const evaluated = evaluateWBeamStrength({ ...input, designation }, null, "model");
  const detail: WBeamStrengthResult = { ...evaluated.detail, beam_id: input.beam_id };
  return {
    ...evaluated,
    values: [
      { key: "modeled_beam", label: "Modeled beam", value: input.beam_id, unit: null, cite: [AISC.basis] },
      { key: "assigned_section", label: "Assigned struct.section", value: designation, unit: null, cite: [AISC.basis] },
      ...evaluated.values,
    ],
    steps: [
      { label: "Model-linked member", detail: `Resolved ${input.beam_id} as a structural steel beam with assigned struct.section ${designation}. Modeled axis ${spanFt} ft. Unbraced length ${input.unbraced_length_ft} ft is user-supplied. No support faces or brace points were inferred.`, cite: [AISC.basis] },
      ...evaluated.steps,
    ],
    detail,
  };
}

function getF2Ltb(catalogue: SteelCatalogue, shape: SteelShape, E: number, Fy: number, Sx: number, Mp: number, ry: number, Lb: number, Cb: number): ReturnType<typeof f2Ltb> {
  const rts = lengthValue(catalogue, shape, "rts");
  const J = inertia(catalogue, shape, "J");
  const ho = lengthValue(catalogue, shape, "ho");
  return f2Ltb(E, Fy, Sx, Mp, ry, rts, J, ho, Lb, Cb);
}

function addF3LocalCheck(checks: WBeamLimitCheck[], input: WBeamStrengthInput, c: { lambdaF: number; lambdaPf: number; lambdaRf: number; lambdaW: number }, E: number, Fy: number, Sx: number, Mp: number): void {
  if (c.lambdaF <= c.lambdaPf) return;
  const nominal = c.lambdaF <= c.lambdaRf
    ? Mp - (Mp - 0.7 * Fy * Sx) * (c.lambdaF - c.lambdaPf) / (c.lambdaRf - c.lambdaPf)
    : 0.9 * E * Math.max(0.35, Math.min(0.76, 4 / Math.sqrt(c.lambdaW))) * Sx / c.lambdaF ** 2;
  checks.push({ limit_state: "compression-flange local buckling", clause: c.lambdaF <= c.lambdaRf ? "F3.2(a), F3-1" : "F3.2(b), F3-2", nominal_kip_ft: nominal / 12, available_kip_ft: available(nominal / 12, input.design_basis, 0.90, 1.67) });
}

function available(nominal: number, basis: "LRFD" | "ASD", phi: number, omega: number): number {
  return basis === "LRFD" ? phi * nominal : nominal / omega;
}
function round(value: number, places: number): number {
  const scale = 10 ** places;
  const scaled = value * scale;
  return Number.isFinite(scaled) ? Math.round(scaled) / scale : value;
}

function metricSourceValue(key: string, value: number): string {
  const property = STEEL_PROPERTY_BY_KEY.get(key);
  if (!property) throw new Error(`Unknown synthetic example property ${key}.`);
  const metricValue = property.metric
    ? convert(value, property.unit as never, property.metric.unit as never) / property.metric.scale
    : convert(value, "plf", "N/m") / 9.80665;
  return Number(metricValue.toPrecision(3)).toString();
}

function syntheticVerifiedWExample(): z.output<typeof lookupTableSchema> {
  const designation = "W-SYNTH-EXAMPLE";
  const source = { publication: "Synthetic calc example", release: "example-only", consistentWith: "invented values" };
  const values = { bf_2tf: 7, h_tw: 44, Zx: 100, Sx: 90, d: 24, tw: 0.5, ry: 2.5 } as const;
  const keys = Object.keys(values) as (keyof typeof values)[];
  const base = [
    { key: "record", label: "Record" }, { key: "family", label: "Shape family" }, { key: "manual", label: "Manual designation" },
    { key: "edi", label: "EDI designation" }, { key: "metric_manual", label: "Metric designation" }, { key: "metric_edi", label: "Metric EDI designation" },
    { key: "special_note", label: "Special note" }, { key: "source_publication", label: "Source publication" }, { key: "source_release", label: "Source release" },
    { key: "source_consistent_with", label: "Consistent with" }, { key: "source_release_date", label: "Release date" }, { key: "source_notice", label: "Source notice" },
    { key: "verification_state", label: "Verification model" }, { key: "verification_note", label: "Legacy verification note" },
  ];
  const propertyColumns = keys.flatMap((key) => {
    const property = STEEL_PROPERTY_BY_KEY.get(key);
    if (!property) throw new Error(`Unknown example steel property ${key}.`);
    return [
      { key: `customary:${key}`, label: `${property.header} (customary)`, unit: property.unit },
      { key: `metric:${key}`, label: `${property.header} (metric)`, unit: property.metric?.unit ?? "kg/m" },
      { key: `verification:${key}`, label: `${property.header} property evidence` },
    ];
  });
  const columns = [...base, ...propertyColumns];
  const metadata: Record<string, string | null> = {
    record: "catalogue", source_publication: source.publication, source_release: source.release,
    source_consistent_with: source.consistentWith, source_release_date: null,
    source_notice: "Invented example values; not AISC data.", verification_state: "property-level", verification_note: null,
  };
  const shapeRow = columns.map((column) => {
    if (column.key === "record") return "shape";
    if (column.key === "family") return "W";
    if (column.key === "manual" || column.key === "edi") return designation;
    if (column.key === "metric_manual" || column.key === "metric_edi") return `${designation}-METRIC`;
    if (column.key === "special_note") return "F";
    if (["source_publication", "source_release", "source_consistent_with", "source_release_date", "source_notice", "verification_state", "verification_note"].includes(column.key)) return null;
    const [block, key] = column.key.split(":");
    if (!key || !Object.hasOwn(values, key)) return null;
    if (block === "customary") return String(values[key as keyof typeof values]);
    if (block === "metric") return metricSourceValue(key, values[key as keyof typeof values]);
    if (block === "verification") {
      const property = STEEL_PROPERTY_BY_KEY.get(key);
      if (!property) throw new Error(`Unknown example steel property ${key}.`);
      return JSON.stringify({
        state: "verified", designation, family: "W", propertyKey: key,
        unit: property.unit, kind: property.kind, metricUnit: property.metric?.unit ?? "kg/m", metricScale: property.metric?.scale ?? 1,
        sourcePublication: source.publication, sourceRelease: source.release,
        sourceValue: String(values[key as keyof typeof values]), metricValue: metricSourceValue(key, values[key as keyof typeof values]),
        evidence: { method: "other", reference: "Synthetic calc example", location: `${designation} ${key}`, checkedBy: "Example fixture only", checkedAt: "2026-01-01T00:00:00.000Z", note: "Fabricated values and evidence; not engineering data." },
      });
    }
    return null;
  });
  return lookupTableSchema.parse({
    id: "struct.steel_sections.calc-example", slot: "struct.steel_sections", name: "Synthetic W section example",
    columns,
    rows: [columns.map((column) => metadata[column.key] ?? null), shapeRow],
    citation: { source: source.publication, section: source.consistentWith, edition: source.release },
  });
}

export const W_BEAM_STRENGTH_CALC = defineCalc({
  id: W_BEAM_STRENGTH_CALC_ID,
  version: W_BEAM_STRENGTH_CALC_VERSION,
  domain: "struct",
  title: "W-shape beam flexure and shear strength",
  summary: "AISC 360-22 major-axis flexure and web shear strength checks for an intact, noncomposite W-shape with explicit LRFD or ASD demands, material, restraint and property-verified section data.",
  codeFamily: null,
  needsModel: false,
  input: wBeamStrengthInputSchema.meta({ type: "object" }),
  example: {
    designation: "W-SYNTH-EXAMPLE",
    catalogue: syntheticVerifiedWExample(),
    design_basis: "LRFD",
    fy_ksi: 50,
    e_ksi: 29000,
    member_length_ft: 30,
    unbraced_length_ft: 8,
    mu_kip_ft: 300,
    vu_kip: 160,
    restraints: { support_rotation: "restrained", segment_ends: "both_ends_lateral_or_twist_braced", load_height: "shear_center", bending_axis: "major", support_condition: "simple_span", composite_action: "none", other_actions: "none", section_condition: "intact", web_transverse_stiffeners: "none" },
  },
  run: (input) => runWBeamStrength(input),
});


export const W_BEAM_STRENGTH_MODEL_CALC = defineCalc({
  id: W_BEAM_STRENGTH_MODEL_CALC_ID,
  version: W_BEAM_STRENGTH_MODEL_CALC_VERSION,
  domain: "struct",
  title: "Model-linked W-beam flexure and shear strength",
  summary: "Resolves a modeled structural steel beam's assigned struct.section and checks the matching row in an explicit property-verified catalogue using caller-supplied LRFD or ASD demands, material and restraint inputs.",
  codeFamily: null,
  needsModel: true,
  modelKinds: ["beam", "level", "element_type"],
  input: wBeamStrengthModelInputSchema.meta({ type: "object" }),
  example: {
    beam_id: "B2",
    catalogue: syntheticVerifiedWExample(),
    design_basis: "LRFD",
    fy_ksi: 50,
    e_ksi: 29000,
    member_length_ft: 30,
    unbraced_length_ft: 8,
    mu_kip_ft: 300,
    vu_kip: 160,
    restraints: { support_rotation: "restrained", segment_ends: "both_ends_lateral_or_twist_braced", load_height: "shear_center", bending_axis: "major", support_condition: "simple_span", composite_action: "none", other_actions: "none", section_condition: "intact", web_transverse_stiffeners: "none" },
  },
  run: (input, context) => runWBeamStrengthOnModel(input, context.model),
});
