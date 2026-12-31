import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { windVelocityPressurePsf } from "./wind-velocity";
import { CalcRangeError, givenCite, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";
import { WIND_MWFRS_CALC_ID, WIND_MWFRS_CALC_VERSION } from "./wind-mwfrs-id";
import { WIND_MWFRS_REFERENCES } from "./wind-mwfrs-references";

/**
 * `struct.asce7_wind_mwfrs_directional`: ASCE/SEI 7-22 Ch. 26 & Ch. 27 MWFRS
 * directional procedure design wind pressures.
 *
 * Velocity pressure (Eq. 26.10-1):
 *   qz = 0.00256 · Kz · Kzt · Ke · V²  (psf, V in mph)
 *   qh = 0.00256 · Kh · Kzt · Ke · V²  (psf, at mean roof height h)
 *
 * Net design wind pressure on each named surface (Eq. 27.3-1):
 *   p = Kd · [q · G · Cp - qh · (±GCpi)]
 * where q = qz for windward walls and q = qh for leeward walls, side walls and
 * roofs. Both positive (+GCpi) and negative (-GCpi) internal pressure cases are
 * evaluated for every surface.
 *
 * No mapped or tabulated value is built in: V, Kd, Kzt, Ke, Kh, Kz, G, GCpi and
 * Cp are supplied by the engineer with their source and cited back. When Ke is
 * omitted, conservative Ke = 1.0 permitted by §26.9 is used with a warning.
 */

export { WIND_MWFRS_CALC_ID, WIND_MWFRS_CALC_VERSION } from "./wind-mwfrs-id";

const asce = (clause: string, detail: string): CalcCitation => ({
  source: "code",
  code: "ASCE/SEI 7",
  edition: "7-22",
  clause,
  detail,
  text: `ASCE 7-22 ${clause}: ${detail}`,
});

export const ASCE7_22_WIND_EQ = {
  /** Velocity pressure qz = 0.00256·Kz·Kzt·Ke·V² (psf). */
  velocityPressure: "26.10-1",
  /** MWFRS directional design wind pressure p = Kd·[q·G·Cp - qi·(GCpi)]. */
  designPressure: "27.3-1",
} as const;
const EQ = ASCE7_22_WIND_EQ;

export const WIND_VELOCITY_PRESSURE = asce(`§26.10.2, Eq. ${EQ.velocityPressure}`, "velocity pressure qz = 0.00256·Kz·Kzt·Ke·V² (psf)");
export const WIND_DESIGN_PRESSURE = asce(`§27.3.1, Eq. ${EQ.designPressure}`, "MWFRS directional design wind pressure p = Kd·[q·G·Cp - qh·(±GCpi)]");
export const WIND_KE_DEFAULT = asce("§26.9, Table 26.9-1", "ground elevation factor Ke permitted to be taken as 1.0 conservatively for all elevations");

/** Said on every run: what the calc takes on trust and what to compare it with. */
export const WIND_MWFRS_INPUTS_NOTE =
  "Inputs taken as given: Pressures are strength-level for ultimate wind speeds. Apply the wind factor in the governing load combination (0.6W for ASD) once. V is the site's basic wind speed and Kd, Kzt, Ke, Kh, Kz, G, GCpi and Cp are read from ASCE 7-22 tables and figures; none are built in. Check each against its source, and compare the result with a hand calculation from the same inputs (the calc's reference cases show three).";

/** Said on every run: scope of the directional procedure surface pressure calculation. */
export const WIND_MWFRS_SCOPE_NOTE =
  "MWFRS directional procedure surface pressures only (Eq. 26.10-1 and Eq. 27.3-1 with qi = qh): free roofs on open buildings (use net coefficients), minimum design wind load (§27.1.5), torsional load cases (Fig. 27.3-8), partially enclosed qi = qz at opening height, flexible-building gust factor Gf, and Components & Cladding (Ch. 30) are not checked.";

export const WIND_SURFACE_KINDS = ["windward_wall", "leeward_wall", "side_wall", "roof"] as const;
export type WindSurfaceKind = (typeof WIND_SURFACE_KINDS)[number];

const windSurfaceSchema = z
  .object({
    /** Name identifying the surface or roof zone (e.g. "Windward wall 0-15 ft", "Roof zone 1"). */
    name: z.string().trim().min(1, "Give each surface a non-empty name").max(80),
    /** Surface pressure basis per ASCE 7-22 Fig. 27.3-1: windward_wall uses qz; leeward_wall, side_wall and roof use qh. */
    kind: z.enum(WIND_SURFACE_KINDS),
    /** Height z above ground for windward wall evaluation, ft (optional informational elevation). */
    z_ft: z.number().finite().min(0).max(3000).optional(),
    /** Velocity pressure exposure coefficient Kz at height z (required for windward_wall; omit for leeward/side/roof which use Kh). */
    kz: sourced(z.number().finite().positive().max(5)).optional(),
    /** External pressure coefficient Cp from ASCE 7-22 Fig. 27.3-1 (positive = inward toward surface, negative = suction away from surface). */
    cp: sourced(z.number().finite().min(-5).max(5)),
  })
  .strict();

export const windMwfrsInputSchema = z
  .object({
    /** Basic wind speed V, mph (from ASCE 7-22 hazard map or tool). */
    v_mph: sourced(z.number().finite().positive().max(400)),
    /** Wind directionality factor Kd (Table 26.6-1). */
    kd: sourced(z.number().finite().positive().max(1.5)),
    /** Topographic factor Kzt (§26.8.2). */
    kzt: sourced(z.number().finite().positive().max(10)),
    /** Ground elevation factor Ke (§26.9, Table 26.9-1). Optional: if omitted, conservative Ke = 1.0 permitted by §26.9 is used with a warning. */
    ke: sourced(z.number().finite().positive().max(1.5)).optional(),
    /** Velocity pressure exposure coefficient Kh at mean roof height h (Table 26.10-1). */
    kh: sourced(z.number().finite().positive().max(5)),
    /** Gust-effect factor G (§26.11). */
    g: sourced(z.number().finite().positive().max(5)),
    /** Magnitude of internal pressure coefficient |GCpi| (Table 26.13-1, e.g. 0.18 enclosed, 0.55 partially enclosed). Both +GCpi and -GCpi are evaluated. */
    gcpi: sourced(z.number().finite().min(0).max(2)),
    /** Named surfaces to evaluate (1 to 30). */
    surfaces: z.array(windSurfaceSchema).min(1, "Give at least one named surface").max(30),
  })
  .strict()
  .superRefine((i, ctx) => {
    const seen = new Set<string>();
    i.surfaces.forEach((surf, idx) => {
      const norm = surf.name.toLowerCase();
      if (seen.has(norm)) {
        ctx.addIssue({ code: "custom", path: ["surfaces", idx, "name"], message: `Duplicate surface name "${surf.name}": give each surface a distinct name` });
      }
      seen.add(norm);
      if (surf.kind === "windward_wall" && surf.kz === undefined) {
        ctx.addIssue({ code: "custom", path: ["surfaces", idx, "kz"], message: `Windward wall "${surf.name}" needs kz with its source so qz can be computed at height z per ASCE 7-22 §27.3.1` });
      }
      if (surf.kind !== "windward_wall" && surf.kz !== undefined) {
        ctx.addIssue({ code: "custom", path: ["surfaces", idx, "kz"], message: `${surf.kind.replace("_", " ")} "${surf.name}" uses qh (from kh), not kz; omit kz` });
      }
    });
  });

export type WindMwfrsInput = z.input<typeof windMwfrsInputSchema>;

export interface WindMwfrsSurfaceResult {
  readonly index: number;
  readonly name: string;
  readonly kind: WindSurfaceKind;
  readonly zFt: number | null;
  readonly kzUsed: number;
  readonly pressureBasis: "qz" | "qh";
  readonly qPsf: number;
  readonly cp: number;
  readonly pExternalPsf: number;
  /** Net pressure with positive internal pressure (+GCpi): Kd·[q·G·Cp - qh·(+|GCpi|)]. */
  readonly pPosGcpiPsf: number;
  /** Net pressure with negative internal pressure (-GCpi): Kd·[q·G·Cp - qh·(-|GCpi|)]. */
  readonly pNegGcpiPsf: number;
  /** Most positive (inward) net pressure for this surface. */
  readonly pMaxPsf: number;
  /** Most negative (suction) net pressure for this surface. */
  readonly pMinPsf: number;
  /** Governing signed net pressure (largest absolute magnitude). */
  readonly pGoverningPsf: number;
  readonly governingCase: "+GCpi" | "-GCpi";
}

export interface WindMwfrsDirectionalResult {
  readonly keUsed: number;
  readonly keAssumed: boolean;
  readonly qhPsf: number;
  readonly internalPressurePsf: number;
  readonly surfaces: readonly WindMwfrsSurfaceResult[];
  readonly maxPositivePsf: number;
  readonly maxSuctionPsf: number;
  readonly governingPressurePsf: number;
  readonly governingSurface: string;
  readonly governingCase: "+GCpi" | "-GCpi";
}

/** The arithmetic of ASCE 7-22 Eq. 26.10-1 and Eq. 27.3-1 on plain numbers (mph, psf). */
export function windMwfrsDirectional(i: z.output<typeof windMwfrsInputSchema>): WindMwfrsDirectionalResult {
  const v = i.v_mph.value;
  const kd = i.kd.value;
  const kzt = i.kzt.value;
  const keAssumed = i.ke === undefined;
  const keUsed = i.ke?.value ?? 1.0;
  const kh = i.kh.value;
  const g = i.g.value;
  const gcpi = i.gcpi.value;

  const qhPsf = windVelocityPressurePsf(v, kh, kzt, keUsed);
  const internalPressurePsf = kd * qhPsf * gcpi;
  if (!Number.isFinite(qhPsf) || qhPsf <= 0 || !Number.isFinite(internalPressurePsf)) {
    throw new CalcRangeError();
  }

  const surfaces: WindMwfrsSurfaceResult[] = i.surfaces.map((surf, idx) => {
    const isWindward = surf.kind === "windward_wall";
    const kzUsed = isWindward && surf.kz ? surf.kz.value : kh;
    const pressureBasis: "qz" | "qh" = isWindward ? "qz" : "qh";
    const qPsf = isWindward ? windVelocityPressurePsf(v, kzUsed, kzt, keUsed) : qhPsf;
    const cp = surf.cp.value;
    const pExternalPsf = kd * qPsf * g * cp;
    const pPosGcpiPsf = pExternalPsf - internalPressurePsf;
    const pNegGcpiPsf = pExternalPsf + internalPressurePsf;
    const pMaxPsf = Math.max(pPosGcpiPsf, pNegGcpiPsf);
    const pMinPsf = Math.min(pPosGcpiPsf, pNegGcpiPsf);
    const governingCase: "+GCpi" | "-GCpi" = Math.abs(pPosGcpiPsf) > Math.abs(pNegGcpiPsf) ? "+GCpi" : "-GCpi";
    const pGoverningPsf = governingCase === "+GCpi" ? pPosGcpiPsf : pNegGcpiPsf;
    if (![qPsf, pExternalPsf, pPosGcpiPsf, pNegGcpiPsf, pGoverningPsf].every((n) => Number.isFinite(n)) || qPsf <= 0) {
      throw new CalcRangeError();
    }
    return {
      index: idx + 1,
      name: surf.name,
      kind: surf.kind,
      zFt: surf.z_ft ?? null,
      kzUsed,
      pressureBasis,
      qPsf,
      cp,
      pExternalPsf,
      pPosGcpiPsf,
      pNegGcpiPsf,
      pMaxPsf,
      pMinPsf,
      pGoverningPsf,
      governingCase,
    };
  });

  const firstSurface = surfaces[0];
  if (!firstSurface) throw new CalcRangeError();
  // Envelope the two directions separately. One-sided surfaces have zero demand in the opposite direction.
  let maxPositivePsf = 0;
  let maxSuctionPsf = 0;
  let gov = firstSurface;
  for (const surf of surfaces) {
    if (surf.pMaxPsf > maxPositivePsf) maxPositivePsf = surf.pMaxPsf;
    if (surf.pMinPsf < maxSuctionPsf) maxSuctionPsf = surf.pMinPsf;
    if (Math.abs(surf.pGoverningPsf) > Math.abs(gov.pGoverningPsf)) gov = surf;
  }

  return {
    keUsed,
    keAssumed,
    qhPsf,
    internalPressurePsf,
    surfaces,
    maxPositivePsf,
    maxSuctionPsf,
    governingPressurePsf: gov.pGoverningPsf,
    governingSurface: gov.name,
    governingCase: gov.governingCase,
  };
}

type Output = CalcOutput<WindMwfrsDirectionalResult>;

export function runWindMwfrsDirectional(i: z.output<typeof windMwfrsInputSchema>): Output {
  const r = windMwfrsDirectional(i);
  const given = {
    v: givenCite("V", i.v_mph, "design_criteria"),
    kd: givenCite("Kd", i.kd, "code"),
    kzt: givenCite("Kzt", i.kzt, "design_criteria"),
    ke: i.ke ? givenCite("Ke", i.ke, "code") : WIND_KE_DEFAULT,
    kh: givenCite("Kh", i.kh, "code"),
    g: givenCite("G", i.g, "code"),
    gcpi: givenCite("|GCpi|", i.gcpi, "code"),
  };
  const qhCites = [WIND_VELOCITY_PRESSURE, given.kh, given.kzt, given.ke, given.v];
  const internalCites = [WIND_DESIGN_PRESSURE, given.kd, given.gcpi, ...qhCites];

  const values: CalcValueRow[] = [
    { key: "qh", label: `Velocity pressure at mean roof height qh (Eq. ${EQ.velocityPressure})`, value: roundTo(r.qhPsf, 2), unit: "psf", cite: qhCites },
    { key: "internal_pressure", label: "Internal pressure magnitude Kd·qh·|GCpi|", value: roundTo(r.internalPressurePsf, 2), unit: "psf", cite: internalCites },
  ];

  const steps: CalcStepRow[] = [
    {
      label: "Velocity pressure qh",
      detail: `Eq. ${EQ.velocityPressure}: qh = 0.00256 × ${i.kh.value} × ${i.kzt.value} × ${r.keUsed}${r.keAssumed ? " (conservative §26.9)" : ""} × ${i.v_mph.value}² = ${roundTo(r.qhPsf, 2)} psf`,
      cite: qhCites,
    },
    {
      label: "Internal pressure",
      detail: `±Kd·qh·|GCpi| = ±(${i.kd.value} × ${roundTo(r.qhPsf, 2)} × ${i.gcpi.value}) = ±${roundTo(r.internalPressurePsf, 2)} psf`,
      cite: internalCites,
    },
  ];

  const allSurfaceCites: CalcCitation[] = [];
  i.surfaces.forEach((inputSurf, idx) => {
    const s = r.surfaces[idx];
    if (!s) return;
    const cpCite = givenCite(`Cp (${s.name})`, inputSurf.cp, "code");
    const kzCite = inputSurf.kz ? givenCite(`Kz (${s.name})`, inputSurf.kz, "code") : given.kh;
    const qCites = [WIND_VELOCITY_PRESSURE, kzCite, given.kzt, given.ke, given.v];
    const pCites = [...internalCites, cpCite, given.g, ...(inputSurf.kz ? [kzCite] : [])];
    allSurfaceCites.push(cpCite);
    if (inputSurf.kz) allSurfaceCites.push(kzCite);

    const prefix = `surface_${s.index}`;
    const zLabel = s.zFt !== null ? ` at z = ${s.zFt} ft` : "";
    values.push(
      { key: `${prefix}_q`, label: `${s.name}${zLabel} velocity pressure (${s.pressureBasis})`, value: roundTo(s.qPsf, 2), unit: "psf", cite: qCites },
      { key: `${prefix}_p_pos_gcpi`, label: `${s.name} net pressure (+GCpi)`, value: roundTo(s.pPosGcpiPsf, 2), unit: "psf", cite: pCites },
      { key: `${prefix}_p_neg_gcpi`, label: `${s.name} net pressure (-GCpi)`, value: roundTo(s.pNegGcpiPsf, 2), unit: "psf", cite: pCites },
      { key: `${prefix}_p_governing`, label: `${s.name} governing net pressure (${s.governingCase})`, value: roundTo(s.pGoverningPsf, 2), unit: "psf", cite: pCites },
    );
    steps.push({
      label: `${s.name} (${s.kind.replace("_", " ")})`,
      detail: `Eq. ${EQ.designPressure}: ${s.pressureBasis} = ${roundTo(s.qPsf, 2)} psf, Kd·${s.pressureBasis}·G·Cp = ${roundTo(s.pExternalPsf, 2)} psf → p(+GCpi) = ${roundTo(s.pPosGcpiPsf, 2)} psf, p(-GCpi) = ${roundTo(s.pNegGcpiPsf, 2)} psf; governs ${roundTo(s.pGoverningPsf, 2)} psf (${s.governingCase})`,
      cite: pCites,
    });
  });

  const govCites = [...internalCites, given.g, ...allSurfaceCites];
  values.push(
    { key: "max_positive_pressure", label: "Maximum inward (positive) design pressure", value: roundTo(r.maxPositivePsf, 2), unit: "psf", cite: govCites },
    { key: "max_suction_pressure", label: "Maximum outward (suction) design pressure", value: roundTo(r.maxSuctionPsf, 2), unit: "psf", cite: govCites },
    { key: "governing_pressure", label: "Governing design wind pressure (largest |p|)", value: roundTo(r.governingPressurePsf, 2), unit: "psf", cite: govCites },
    { key: "governing_surface", label: "Governing surface and internal pressure case", value: `${r.governingSurface} (${r.governingCase})`, unit: null, cite: govCites },
  );

  const issues: CalcIssueRow[] = [];
  if (r.keAssumed) {
    issues.push(
      notChecked(
        "Ground elevation factor Ke (§26.9, Table 26.9-1) was not given; using conservative Ke = 1.0 permitted by ASCE 7-22 §26.9. Give ke with its source to apply site elevation reduction.",
      ),
    );
  }
  issues.push({ severity: "info", message: WIND_MWFRS_SCOPE_NOTE, cite: [WIND_VELOCITY_PRESSURE, WIND_DESIGN_PRESSURE] });
  issues.push({ severity: "info", message: WIND_MWFRS_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

export const WIND_MWFRS_EXAMPLE: WindMwfrsInput = {
  v_mph: { value: 115, source: "Synthetic site value for the example (use ASCE 7-22 hazard tool)" },
  kd: { value: 0.85, source: "ASCE 7-22 Table 26.6-1, Buildings MWFRS (example value)" },
  kzt: { value: 1.0, source: "ASCE 7-22 §26.8.2, flat terrain (example value)" },
  ke: { value: 1.0, source: "ASCE 7-22 Table 26.9-1, sea level / conservative (example value)" },
  kh: { value: 0.7, source: "ASCE 7-22 Table 26.10-1, Exposure B at h = 30 ft (example value)" },
  g: { value: 0.85, source: "ASCE 7-22 §26.11.1, rigid structure (example value)" },
  gcpi: { value: 0.18, source: "ASCE 7-22 Table 26.13-1, enclosed building (example value)" },
  surfaces: [
    { name: "Windward wall", kind: "windward_wall", z_ft: 30, kz: { value: 0.7, source: "ASCE 7-22 Table 26.10-1, Exposure B at z = 30 ft (example value)" }, cp: { value: 0.8, source: "ASCE 7-22 Fig. 27.3-1, windward wall (example value)" } },
    { name: "Leeward wall", kind: "leeward_wall", cp: { value: -0.5, source: "ASCE 7-22 Fig. 27.3-1, leeward wall L/B ≤ 1 (example value)" } },
    { name: "Side wall", kind: "side_wall", cp: { value: -0.7, source: "ASCE 7-22 Fig. 27.3-1, side wall (example value)" } },
    { name: "Roof", kind: "roof", cp: { value: -0.9, source: "ASCE 7-22 Fig. 27.3-1, flat roof 0 to h/2 (example value)" } },
  ],
};

export const WIND_MWFRS_CALC = defineCalc({
  id: WIND_MWFRS_CALC_ID,
  version: WIND_MWFRS_CALC_VERSION,
  domain: "struct",
  title: "Wind MWFRS directional pressures (ASCE 7-22 Ch. 27)",
  summary:
    "ASCE 7-22 Ch. 26 & Ch. 27 directional procedure: velocity pressures qz and qh (Eq. 26.10-1) and net design wind pressures p = Kd·[q·G·Cp - qh·(±GCpi)] (Eq. 27.3-1) for both +GCpi and -GCpi across named windward, leeward, side wall and roof surfaces. Every wind speed and code coefficient is an input with its source; none are built in.",
  codeFamily: null,
  needsModel: false,
  input: windMwfrsInputSchema,
  example: WIND_MWFRS_EXAMPLE,
  references: WIND_MWFRS_REFERENCES,
  run: (input) => runWindMwfrsDirectional(input),
});
