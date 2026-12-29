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

/**
 * The ASCE 7-22 §12.8 equation numbers this calc cites, in one table so a
 * correction is one edit here. ASCE 7-22 added Eq. 12.8-2 (Method 1,
 * Cs = Sa/(R/Ie)), so the Method 2 equations sit one number above their
 * ASCE 7-16 numbers (12.8-2 to 12.8-6 there) and Ta = Ct·hn^x is Eq. 12.8-8.
 */
export const ASCE7_22_ELF_EQ = {
  /** V = Cs·W. */
  baseShear: "12.8-1",
  /** Method 1: Cs = Sa/(R/Ie), from the multi-period spectrum. Not worked here. */
  csMethod1: "12.8-2",
  /** Method 2: Cs = SDS/(R/Ie). */
  cs: "12.8-3",
  /** Upper limit for T ≤ TL. */
  csMaxShort: "12.8-4",
  /** Upper limit for T > TL. */
  csMaxLong: "12.8-5",
  /** Minimum, 0.044·SDS·Ie ≥ 0.01. */
  csMin: "12.8-6",
  /** Floor where S1 ≥ 0.6g. */
  csMinS1: "12.8-7",
  /** Approximate period Ta = Ct·hn^x. */
  ta: "12.8-8",
} as const;
const EQ = ASCE7_22_ELF_EQ;

/** Said on every run: this calc is Method 2 of §12.8.1.1 only. */
export const SEISMIC_BASE_SHEAR_METHOD_NOTE = `Method 2 of ASCE 7-22 §12.8.1.1: Cs from SDS and SD1 (Eq. ${EQ.cs} to ${EQ.csMaxLong}) with the lower limits of Eq. ${EQ.csMin} and ${EQ.csMinS1}. Method 1 (Cs = Sa/(R/Ie), Eq. ${EQ.csMethod1}, from the multi-period spectrum) is not worked here.`;

export const ELF_BASE_SHEAR = asce(`§12.8.1, Eq. ${EQ.baseShear}`, "seismic base shear V = Cs·W");
export const ELF_CS = asce(`§12.8.1.1, Eq. ${EQ.cs}`, "seismic response coefficient Cs = SDS/(R/Ie) (Method 2)");
export const ELF_CS_MAX_SHORT = asce(`§12.8.1.1, Eq. ${EQ.csMaxShort}`, "Cs need not exceed SD1/(T·(R/Ie)) for T ≤ TL");
export const ELF_CS_MAX_LONG = asce(`§12.8.1.1, Eq. ${EQ.csMaxLong}`, "Cs need not exceed SD1·TL/(T²·(R/Ie)) for T > TL");
export const ELF_CS_MIN = asce(`§12.8.1.1, Eq. ${EQ.csMin}`, "Cs not less than 0.044·SDS·Ie ≥ 0.01");
export const ELF_CS_MIN_S1 = asce(`§12.8.1.1, Eq. ${EQ.csMinS1}`, "where S1 ≥ 0.6g, Cs not less than 0.5·S1/(R/Ie)");
export const ELF_TA = asce(`§12.8.2.1, Eq. ${EQ.ta}`, "approximate fundamental period Ta = Ct·hn^x");
export const ELF_T_CAP = asce("§12.8.2", "a computed period not to exceed Cu·Ta");

export const seismicBaseShearInputSchema = z
  .object({
    /** Design spectral acceleration at short periods, in g: the site's value. */
    sds_g: sourced(z.number().finite().positive().max(10)),
    /** Design spectral acceleration at 1 s, in g: the site's value. */
    sd1_g: sourced(z.number().finite().positive().max(10)),
    /** Mapped MCER spectral acceleration at 1 s, in g. Needed for the S1 floor (Eq. 12.8-7); without it that floor is not checked. */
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
  /** Cs = SDS/(R/Ie), Eq. 12.8-3 (`ASCE7_22_ELF_EQ.cs`). */
  readonly csSds: number;
  readonly csMax: number;
  /** Which upper limit applies: T ≤ TL or T > TL. */
  readonly csMaxBy: "csMaxShort" | "csMaxLong";
  readonly csMin: number;
  /** The S1 floor (Eq. 12.8-7): a number where S1 ≥ 0.6g, "not_applicable" below, null when S1 wasn't given. */
  readonly csMinS1: number | "not_applicable" | null;
  readonly cs: number;
  /** The limit that sets Cs, a key of `ASCE7_22_ELF_EQ`. */
  readonly governs: "cs" | "csMaxShort" | "csMaxLong" | "csMin" | "csMinS1";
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
  const csSds = sds / rIe;
  const csMaxBy = t <= tl ? "csMaxShort" : "csMaxLong";
  const csMax = t <= tl ? sd1 / (t * rIe) : (sd1 * tl) / (t * t * rIe);
  const csMin = Math.max(0.044 * sds * i.ie.value, 0.01);
  const s1 = i.s1_g?.value;
  const csMinS1 = s1 === undefined ? null : s1 >= 0.6 ? (0.5 * s1) / rIe : "not_applicable";
  const upper = Math.min(csSds, csMax);
  const floor = Math.max(csMin, typeof csMinS1 === "number" ? csMinS1 : 0);
  const cs = Math.max(upper, floor);
  let governs: SeismicBaseShearResult["governs"];
  if (floor > upper) governs = typeof csMinS1 === "number" && csMinS1 > csMin ? "csMinS1" : "csMin";
  else governs = csMax < csSds ? csMaxBy : "cs";
  // Each of these is strictly positive on valid inputs. An overflowing
  // denominator can otherwise silently turn a limit into zero.
  const baseShearKip = cs * i.w_kip;
  if (![ta, t, csSds, csMax, baseShearKip].every((n) => Number.isFinite(n) && n > 0)) throw new CalcRangeError();
  return { taS: ta, tS: t, periodBasis, csSds, csMax, csMaxBy, csMin, csMinS1, cs, governs, baseShearKip };
}

/**
 * Print enough of Cs for the multiplication to reproduce both the three-place
 * sheet result and the two-place calc. The product always uses the full Cs.
 */
export function printedSeismicCoefficient(r: SeismicBaseShearResult, wKip: number) {
  const decimal = (n: number, maximumFractionDigits: number) => n.toLocaleString("en-US", { maximumFractionDigits, useGrouping: false });
  const sheet = decimal(r.baseShearKip, 3);
  const calc = roundTo(r.baseShearKip, 2);
  for (let digits = 6; digits < 20; digits++) {
    const text = decimal(r.cs, digits);
    const product = Number(text) * wKip;
    if (decimal(product, 3) === sheet && roundTo(product, 2) === calc) return { text, digits };
  }
  return { text: decimal(r.cs, 20), digits: 20 };
}

const GOVERNS_CITE: Readonly<Record<SeismicBaseShearResult["governs"], CalcCitation>> = {
  cs: ELF_CS,
  csMaxShort: ELF_CS_MAX_SHORT,
  csMaxLong: ELF_CS_MAX_LONG,
  csMin: ELF_CS_MIN,
  csMinS1: ELF_CS_MIN_S1,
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
  const maxCite = r.csMaxBy === "csMaxShort" ? ELF_CS_MAX_SHORT : ELF_CS_MAX_LONG;
  const values: CalcValueRow[] = [
    { key: "ta", label: "Approximate period Ta", value: roundTo(r.taS, 4), unit: "s", cite: [ELF_TA, given.ct, given.x] },
    { key: "t", label: "Period used T", value: roundTo(r.tS, 4), unit: "s", cite: periodCite },
    { key: "cs_sds", label: `Cs = SDS/(R/Ie) (Eq. ${EQ.cs}, Method 2)`, value: roundTo(r.csSds, 6), unit: "ratio", cite: [ELF_CS, given.sds, given.r, given.ie] },
    { key: "cs_max", label: `Cs upper limit (Eq. ${EQ[r.csMaxBy]})`, value: roundTo(r.csMax, 6), unit: "ratio", cite: [maxCite, given.sd1, given.tl, given.r, given.ie] },
    { key: "cs_min", label: `Cs lower limit (Eq. ${EQ.csMin})`, value: roundTo(r.csMin, 6), unit: "ratio", cite: [ELF_CS_MIN, given.sds, given.ie] },
    {
      key: "cs_min_s1",
      label: `Cs lower limit where S1 ≥ 0.6g (Eq. ${EQ.csMinS1})`,
      value: typeof r.csMinS1 === "number" ? roundTo(r.csMinS1, 6) : r.csMinS1 === "not_applicable" ? "not applicable (S1 < 0.6g)" : null,
      unit: typeof r.csMinS1 === "number" ? "ratio" : null,
      cite: [ELF_CS_MIN_S1, ...(given.s1 ? [given.s1] : [])],
    },
    { key: "cs", label: "Seismic response coefficient Cs", value: roundTo(r.cs, 6), unit: "ratio", cite: [GOVERNS_CITE[r.governs]] },
    { key: "cs_governs", label: "Cs set by", value: `Eq. ${EQ[r.governs]}`, unit: null, cite: [GOVERNS_CITE[r.governs]] },
    { key: "base_shear", label: "Seismic base shear V", value: roundTo(r.baseShearKip, 2), unit: "kip", cite: [ELF_BASE_SHEAR, GOVERNS_CITE[r.governs]] },
  ];
  const periodWords =
    r.periodBasis === "approximate"
      ? `T = Ta = ${i.ct.value}·${i.hn_ft}^${i.x.value} = ${roundTo(r.tS, 4)} s`
      : r.periodBasis === "capped"
        ? `The computed ${i.t_computed_s} s exceeds Cu·Ta = ${roundTo((i.cu?.value ?? 0) * r.taS, 4)} s, so T = Cu·Ta`
        : `T = the computed ${i.t_computed_s} s (not above Cu·Ta = ${roundTo((i.cu?.value ?? 0) * r.taS, 4)} s)`;
  const printedCs = printedSeismicCoefficient(r, i.w_kip).text;
  const steps: CalcStepRow[] = [
    { label: "Period", detail: `Eq. ${EQ.ta}: Ta = Ct·hn^x = ${i.ct.value}·${i.hn_ft}^${i.x.value} = ${roundTo(r.taS, 4)} s. ${periodWords}`, cite: periodCite },
    { label: "Cs", detail: `Method 2, Eq. ${EQ.cs}: Cs = SDS/(R/Ie) = ${i.sds_g.value}/(${i.r.value}/${i.ie.value}) = ${roundTo(r.csSds, 6)}`, cite: [ELF_CS] },
    { label: "Upper limit", detail: r.csMaxBy === "csMaxShort" ? `T ≤ TL: Cs ≤ SD1/(T·R/Ie) = ${roundTo(r.csMax, 6)}` : `T > TL: Cs ≤ SD1·TL/(T²·R/Ie) = ${roundTo(r.csMax, 6)}`, cite: [maxCite] },
    { label: "Lower limit", detail: `Cs ≥ max(0.044·SDS·Ie, 0.01) = ${roundTo(r.csMin, 6)}${typeof r.csMinS1 === "number" ? `; S1 ≥ 0.6g, so also Cs ≥ 0.5·S1/(R/Ie) = ${roundTo(r.csMinS1, 6)}` : ""}`, cite: typeof r.csMinS1 === "number" ? [ELF_CS_MIN, ELF_CS_MIN_S1] : [ELF_CS_MIN] },
    { label: "Base shear", detail: `Cs = ${printedCs} (Eq. ${EQ[r.governs]} governs); V = Cs·W = ${printedCs} × ${i.w_kip} kip = ${roundTo(r.baseShearKip, 2)} kip`, cite: [ELF_BASE_SHEAR] },
  ];
  const issues: CalcIssueRow[] = [];
  if (r.csMinS1 === null) issues.push(notChecked(`S1 was not given, so the S1 floor of Eq. ${EQ.csMinS1} (it applies where S1 ≥ 0.6g) is not applied. Give s1_g with its source.`));
  issues.push({
    severity: "info",
    message: "Equivalent lateral force base shear only: whether ELF is permitted (§12.6), the maximum SDS value of §12.8.1.3, redundancy (ρ), the vertical distribution of forces and drift are not checked.",
    cite: [],
  });
  issues.push({ severity: "info", message: SEISMIC_BASE_SHEAR_METHOD_NOTE, cite: [ELF_CS] });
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
  summary: "Method 2 of §12.8.1.1: V = Cs·W with Cs from SDS, SD1, R and Ie, its upper limit by period (Ta = Ct·hn^x, or a computed period capped at Cu·Ta) and its lower limits. Site values and table coefficients are inputs with their sources; none are built in.",
  codeFamily: null,
  needsModel: false,
  input: seismicBaseShearInputSchema,
  example: SEISMIC_BASE_SHEAR_EXAMPLE,
  references: SEISMIC_BASE_SHEAR_REFERENCES,
  run: (input) => runSeismicBaseShear(input),
});
