import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CalcRangeError, givenCite, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";
import { SEISMIC_BASE_SHEAR_CALC_ID, SEISMIC_BASE_SHEAR_CALC_VERSION } from "./seismic-elf-id";
import { SEISMIC_BASE_SHEAR_REFERENCES } from "./seismic-elf-references";

/**
 * `struct.asce7_seismic_base_shear`: the equivalent lateral force base shear
 * of ASCE/SEI 7-22 §12.8. V = Cs·W, with Cs from SDS, SD1, R and Ie, bounded
 * above by the period-dependent limit and below by the minimum (and, where
 * S1 ≥ 0.6g, by the S1 floor). The period is the approximate period
 * Ta = Ct·hn^x, or a computed period capped at Cu·Ta.
 *
 * No mapped or tabulated value is built in: SDS, SD1, S1 and TL are the
 * site's values (from the hazard tool or a site-specific study) and R, Ie,
 * Ct, x and Cu are read from the standard's tables by the engineer. Each is
 * given with its source and cited back.
 */

export { SEISMIC_BASE_SHEAR_CALC_ID, SEISMIC_BASE_SHEAR_CALC_VERSION } from "./seismic-elf-id";

const asce = (clause: string, detail: string): CalcCitation => ({ source: "code", code: "ASCE/SEI 7", edition: "7-22", clause, detail, text: `ASCE 7-22 ${clause}: ${detail}` });

/** Said on every run: what the calc takes on trust and what to compare it with. */
export const SEISMIC_BASE_SHEAR_INPUTS_NOTE =
  "Inputs taken as given: SDS, SD1, S1 and TL are the site's values and R, Ie, Ct, x and Cu are read from ASCE 7-22 tables; none are built in. Check each against its source, and compare the result with a hand calculation from the same inputs (the calc's reference cases show three).";

export const ELF_BASE_SHEAR = asce("§12.8.1, Eq. 12.8-1", "seismic base shear V = Cs·W");
export const ELF_CS = asce("§12.8.1.1, Eq. 12.8-2", "seismic response coefficient Cs = SDS/(R/Ie)");
export const ELF_CS_MAX_SHORT = asce("§12.8.1.1, Eq. 12.8-3", "Cs need not exceed SD1/(T·(R/Ie)) for T ≤ TL");
export const ELF_CS_MAX_LONG = asce("§12.8.1.1, Eq. 12.8-4", "Cs need not exceed SD1·TL/(T²·(R/Ie)) for T > TL");
export const ELF_CS_MIN = asce("§12.8.1.1, Eq. 12.8-5", "Cs not less than 0.044·SDS·Ie ≥ 0.01");
export const ELF_CS_MIN_S1 = asce("§12.8.1.1, Eq. 12.8-6", "where S1 ≥ 0.6g, Cs not less than 0.5·S1/(R/Ie)");
export const ELF_TA = asce("§12.8.2.1", "approximate fundamental period Ta = Ct·hn^x");
export const ELF_T_CAP = asce("§12.8.2", "a computed period not to exceed Cu·Ta");

export const seismicBaseShearInputSchema = z
  .object({
    /** Design spectral acceleration at short periods, in g: the site's value. */
    sds_g: sourced(z.number().finite().positive().max(10)),
    /** Design spectral acceleration at 1 s, in g: the site's value. */
    sd1_g: sourced(z.number().finite().positive().max(10)),
    /** Mapped MCER spectral acceleration at 1 s, in g. Needed for the S1 floor (Eq. 12.8-6); without it that floor is not checked. */
    s1_g: sourced(z.number().finite().min(0).max(10)).optional(),
    /** Long-period transition period, s. */
    tl_s: sourced(z.number().finite().positive().max(100)),
    /** Response modification coefficient. */
    r: sourced(z.number().finite().positive().max(20)),
    /** Seismic importance factor. */
    ie: sourced(z.number().finite().positive().max(3)),
    /** Structural height above the base, ft. */
    hn_ft: z.number().finite().positive().max(3000),
    /** Period parameter Ct. */
    ct: sourced(z.number().finite().positive().max(1)),
    /** Period exponent x. */
    x: sourced(z.number().finite().positive().max(2)),
    /** A period from analysis, s. Give it with Cu; it is capped at Cu·Ta. */
    t_computed_s: z.number().finite().positive().max(100).optional(),
    /** Coefficient for the upper limit on the computed period. */
    cu: sourced(z.number().finite().positive().max(3)).optional(),
    /** Effective seismic weight, kip. */
    w_kip: z.number().finite().positive().max(1e8),
  })
  .strict()
  .refine((i) => i.t_computed_s === undefined || i.cu !== undefined, { message: "A computed period (t_computed_s) needs Cu (cu) so it can be capped at Cu·Ta; give cu, or leave out t_computed_s to use Ta", path: ["cu"] });
export type SeismicBaseShearInput = z.input<typeof seismicBaseShearInputSchema>;

export interface SeismicBaseShearResult {
  readonly taS: number;
  readonly tS: number;
  readonly periodBasis: "approximate" | "computed" | "capped";
  readonly csEq2: number;
  readonly csMax: number;
  readonly csMaxEq: "12.8-3" | "12.8-4";
  readonly csMin: number;
  /** The S1 floor (Eq. 12.8-6): a number where S1 ≥ 0.6g, "not_applicable" below, null when S1 wasn't given. */
  readonly csMinS1: number | "not_applicable" | null;
  readonly cs: number;
  readonly governs: "12.8-2" | "12.8-3" | "12.8-4" | "12.8-5" | "12.8-6";
  readonly baseShearKip: number;
}

/** The arithmetic of §12.8.1 and §12.8.2 on plain numbers (g, s, ft, kip). */
export function seismicBaseShear(i: z.output<typeof seismicBaseShearInputSchema>): SeismicBaseShearResult {
  const sds = i.sds_g.value;
  const sd1 = i.sd1_g.value;
  const rIe = i.r.value / i.ie.value;
  const ta = i.ct.value * i.hn_ft ** i.x.value;
  let t = ta;
  let periodBasis: SeismicBaseShearResult["periodBasis"] = "approximate";
  if (i.t_computed_s !== undefined && i.cu !== undefined) {
    const cap = i.cu.value * ta;
    t = Math.min(i.t_computed_s, cap);
    periodBasis = i.t_computed_s > cap ? "capped" : "computed";
  }
  const tl = i.tl_s.value;
  const csEq2 = sds / rIe;
  const csMaxEq = t <= tl ? "12.8-3" : "12.8-4";
  const csMax = t <= tl ? sd1 / (t * rIe) : (sd1 * tl) / (t * t * rIe);
  const csMin = Math.max(0.044 * sds * i.ie.value, 0.01);
  const s1 = i.s1_g?.value;
  const csMinS1 = s1 === undefined ? null : s1 >= 0.6 ? (0.5 * s1) / rIe : "not_applicable";
  const upper = Math.min(csEq2, csMax);
  const floor = Math.max(csMin, typeof csMinS1 === "number" ? csMinS1 : 0);
  const cs = Math.max(upper, floor);
  let governs: SeismicBaseShearResult["governs"];
  if (floor > upper) governs = typeof csMinS1 === "number" && csMinS1 > csMin ? "12.8-6" : "12.8-5";
  else governs = csMax < csEq2 ? csMaxEq : "12.8-2";
  // Each of these is strictly positive on valid inputs. An overflowing
  // denominator can otherwise silently turn a limit into zero.
  const baseShearKip = cs * i.w_kip;
  if (![ta, t, csEq2, csMax, baseShearKip].every((n) => Number.isFinite(n) && n > 0)) throw new CalcRangeError();
  return { taS: ta, tS: t, periodBasis, csEq2, csMax, csMaxEq, csMin, csMinS1, cs, governs, baseShearKip };
}

const GOVERNS_CITE: Readonly<Record<SeismicBaseShearResult["governs"], CalcCitation>> = {
  "12.8-2": ELF_CS,
  "12.8-3": ELF_CS_MAX_SHORT,
  "12.8-4": ELF_CS_MAX_LONG,
  "12.8-5": ELF_CS_MIN,
  "12.8-6": ELF_CS_MIN_S1,
};

type Output = CalcOutput<SeismicBaseShearResult>;

export function runSeismicBaseShear(i: z.output<typeof seismicBaseShearInputSchema>): Output {
  const r = seismicBaseShear(i);
  const given = {
    sds: givenCite("SDS", i.sds_g, "design_criteria"),
    sd1: givenCite("SD1", i.sd1_g, "design_criteria"),
    tl: givenCite("TL", i.tl_s, "design_criteria"),
    r: givenCite("R", i.r, "code"),
    ie: givenCite("Ie", i.ie, "code"),
    ct: givenCite("Ct", i.ct, "code"),
    x: givenCite("x", i.x, "code"),
    ...(i.s1_g ? { s1: givenCite("S1", i.s1_g, "design_criteria") } : {}),
    ...(i.cu ? { cu: givenCite("Cu", i.cu, "code") } : {}),
  };
  const periodCite = r.periodBasis === "approximate" ? [ELF_TA, given.ct, given.x] : [ELF_TA, ELF_T_CAP, given.ct, given.x, ...(given.cu ? [given.cu] : [])];
  const maxCite = r.csMaxEq === "12.8-3" ? ELF_CS_MAX_SHORT : ELF_CS_MAX_LONG;
  const values: CalcValueRow[] = [
    { key: "ta", label: "Approximate period Ta", value: roundTo(r.taS, 4), unit: "s", cite: [ELF_TA, given.ct, given.x] },
    { key: "t", label: "Period used T", value: roundTo(r.tS, 4), unit: "s", cite: periodCite },
    { key: "cs_eq_12_8_2", label: "Cs = SDS/(R/Ie)", value: roundTo(r.csEq2, 6), unit: "ratio", cite: [ELF_CS, given.sds, given.r, given.ie] },
    { key: "cs_max", label: `Cs upper limit (Eq. ${r.csMaxEq})`, value: roundTo(r.csMax, 6), unit: "ratio", cite: [maxCite, given.sd1, given.tl, given.r, given.ie] },
    { key: "cs_min", label: "Cs lower limit (Eq. 12.8-5)", value: roundTo(r.csMin, 6), unit: "ratio", cite: [ELF_CS_MIN, given.sds, given.ie] },
    {
      key: "cs_min_s1",
      label: "Cs lower limit where S1 ≥ 0.6g (Eq. 12.8-6)",
      value: typeof r.csMinS1 === "number" ? roundTo(r.csMinS1, 6) : r.csMinS1 === "not_applicable" ? "not applicable (S1 < 0.6g)" : null,
      unit: typeof r.csMinS1 === "number" ? "ratio" : null,
      cite: [ELF_CS_MIN_S1, ...(given.s1 ? [given.s1] : [])],
    },
    { key: "cs", label: "Seismic response coefficient Cs", value: roundTo(r.cs, 6), unit: "ratio", cite: [GOVERNS_CITE[r.governs]] },
    { key: "cs_governs", label: "Cs set by", value: `Eq. ${r.governs}`, unit: null, cite: [GOVERNS_CITE[r.governs]] },
    { key: "base_shear", label: "Seismic base shear V", value: roundTo(r.baseShearKip, 2), unit: "kip", cite: [ELF_BASE_SHEAR, GOVERNS_CITE[r.governs]] },
  ];
  const periodWords =
    r.periodBasis === "approximate"
      ? `T = Ta = ${i.ct.value}·${i.hn_ft}^${i.x.value} = ${roundTo(r.tS, 4)} s`
      : r.periodBasis === "capped"
        ? `The computed ${i.t_computed_s} s exceeds Cu·Ta = ${roundTo((i.cu?.value ?? 0) * r.taS, 4)} s, so T = Cu·Ta`
        : `T = the computed ${i.t_computed_s} s (not above Cu·Ta = ${roundTo((i.cu?.value ?? 0) * r.taS, 4)} s)`;
  const steps: CalcStepRow[] = [
    { label: "Period", detail: `Ta = Ct·hn^x = ${roundTo(r.taS, 4)} s. ${periodWords}`, cite: periodCite },
    { label: "Cs", detail: `Cs = SDS/(R/Ie) = ${i.sds_g.value}/(${i.r.value}/${i.ie.value}) = ${roundTo(r.csEq2, 6)}`, cite: [ELF_CS] },
    { label: "Upper limit", detail: r.csMaxEq === "12.8-3" ? `T ≤ TL: Cs ≤ SD1/(T·R/Ie) = ${roundTo(r.csMax, 6)}` : `T > TL: Cs ≤ SD1·TL/(T²·R/Ie) = ${roundTo(r.csMax, 6)}`, cite: [maxCite] },
    { label: "Lower limit", detail: `Cs ≥ max(0.044·SDS·Ie, 0.01) = ${roundTo(r.csMin, 6)}${typeof r.csMinS1 === "number" ? `; S1 ≥ 0.6g, so also Cs ≥ 0.5·S1/(R/Ie) = ${roundTo(r.csMinS1, 6)}` : ""}`, cite: typeof r.csMinS1 === "number" ? [ELF_CS_MIN, ELF_CS_MIN_S1] : [ELF_CS_MIN] },
    { label: "Base shear", detail: `Cs = ${roundTo(r.cs, 6)} (Eq. ${r.governs} governs); V = Cs·W = ${roundTo(r.cs, 6)} × ${i.w_kip} kip = ${roundTo(r.baseShearKip, 2)} kip`, cite: [ELF_BASE_SHEAR] },
  ];
  const issues: CalcIssueRow[] = [];
  if (r.csMinS1 === null) issues.push(notChecked("S1 was not given, so the S1 floor of Eq. 12.8-6 (it applies where S1 ≥ 0.6g) is not applied. Give s1_g with its source."));
  issues.push({
    severity: "info",
    message: "Equivalent lateral force base shear only: whether ELF is permitted (§12.6), the Ss limit of §12.8.1.3, redundancy (ρ), the vertical distribution of forces and drift are not checked.",
    cite: [],
  });
  issues.push({ severity: "info", message: SEISMIC_BASE_SHEAR_INPUTS_NOTE, cite: [] });
  return { values, steps, issues, detail: r };
}

export const SEISMIC_BASE_SHEAR_EXAMPLE: SeismicBaseShearInput = {
  sds_g: { value: 1.0, source: "Synthetic site values for the example (use the project's hazard report)" },
  sd1_g: { value: 0.6, source: "Synthetic site values for the example (use the project's hazard report)" },
  s1_g: { value: 0.5, source: "Synthetic site values for the example (use the project's hazard report)" },
  tl_s: { value: 8, source: "Synthetic site values for the example (use ASCE 7-22 Ch. 22 for the site)" },
  r: { value: 8, source: "ASCE 7-22 Table 12.2-1, the system's row (example value)" },
  ie: { value: 1.0, source: "ASCE 7-22 Table 1.5-2, Risk Category II (example value)" },
  hn_ft: 60,
  ct: { value: 0.02, source: "ASCE 7-22 Table 12.8-2, the structure type's row (example value)" },
  x: { value: 0.75, source: "ASCE 7-22 Table 12.8-2, the structure type's row (example value)" },
  w_kip: 2000,
};

export const SEISMIC_BASE_SHEAR_CALC = defineCalc({
  id: SEISMIC_BASE_SHEAR_CALC_ID,
  version: SEISMIC_BASE_SHEAR_CALC_VERSION,
  domain: "struct",
  title: "Seismic base shear, equivalent lateral force (ASCE 7-22 §12.8)",
  summary: "V = Cs·W with Cs from SDS, SD1, R and Ie, its upper limit by period (Ta = Ct·hn^x, or a computed period capped at Cu·Ta) and its lower limits. Site values and table coefficients are inputs with their sources; none are built in.",
  codeFamily: null,
  needsModel: false,
  input: seismicBaseShearInputSchema,
  example: SEISMIC_BASE_SHEAR_EXAMPLE,
  references: SEISMIC_BASE_SHEAR_REFERENCES,
  run: (input) => runSeismicBaseShear(input),
});
