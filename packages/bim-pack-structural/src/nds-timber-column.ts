// SPDX-License-Identifier: Apache-2.0
import { columnEulerPsi, compressionInteraction, timberBendingFactor } from "./wood-member/column-interaction";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import {
  CalcRangeError,
  roundTo,
  type CalcCitation,
  type CalcIssueRow,
  type CalcStepRow,
  type CalcValueRow,
} from "./calc-inputs";
import { NDS_TIMBER_COLUMN_CALC_ID, NDS_TIMBER_COLUMN_CALC_VERSION } from "./nds-timber-column-id";
import { NDS_TIMBER_COLUMN_REFERENCES } from "./nds-timber-column-references";
import { beamStabilityFactor, effectiveLength, glulamVolumeFactor } from "./wood-beam";
import { columnStabilityFactor } from "./wood-design/stud-design";

/**
 * `struct.nds_timber_column`: AWC NDS-2024 sawn lumber, structural glued
 * laminated timber (glulam), and structural composite lumber (SCL) column
 * buckling ($C_P$, §3.7) and combined axial compression + biaxial bending
 * interaction (§3.9.2, Eq. 3.9-3), supporting both ASD and LRFD (Appendix N).
 *
 * Covers:
 * - Member families: `sawn_lumber` (c = 0.80), `glulam` (c = 0.90), `scl` (c = 0.90).
 * - Built-in NDS-2024 Supplement species/grade presets AND explicit custom
 *   reference design values (`Fc_psi`, `Fb_psi`, `Fb2_psi`, `E_min_psi`,
 *   `E_min_y_psi`, `Fv_psi`, `Fc_perp_psi`).
 * - Dual-axis unbraced lengths (`lx_ft`, `ly_ft`) and effective length factors
 *   (`kx`, `ky`), slenderness check le/d <= 50 (§3.7.1.4), and governing
 *   column stability factor CP (Eq. 3.7-1).
 * - ASD (load duration CD, Table 2.3.2) and LRFD (Appendix N format conversion
 *   KF, resistance factors phi_c/phi_b/phi_s, and time effect lambda).
 * - Wet-service CM (automatic NDS Table 4A/4B/5A reductions when `wet_service: true`,
 *   or explicit `CM`), temperature Ct, incising Ci, size CF / volume CV, and
 *   beam stability CL (§3.3.3) with Table 5.3.1 min(CL, CV) for glulam.
 * - Combined axial compression + biaxial bending interaction (Eq. 3.9-3) with
 *   explicit Euler buckling stress guards (fc < FcE1, fc < FcE2, and biaxial
 *   denominator > 0), plus bearing-perpendicular advisory (§3.10.2).
 */

export { NDS_TIMBER_COLUMN_CALC_ID, NDS_TIMBER_COLUMN_CALC_VERSION } from "./nds-timber-column-id";

export const NDS_TIMBER_COLUMN_INPUTS_NOTE =
  "Verify species/grade reference design values, adjustment factors, effective length factors Ke, and factored/service loads against the project's adopted AWC NDS-2024 Supplement and governing building code before relying on this calculation. Five hand-worked reference cases are attached.";

export const NDS_TIMBER_COLUMN_SCOPE_NOTE =
  "Solid rectangular single-member sawn lumber, glulam, or SCL compression and beam-column members per AWC NDS-2024 §3.7 and §3.9.2. Outside this check: built-up mechanically laminated columns (§15.3), spaced columns (§15.2), tapered or notched columns, net-section tension (§3.8 / §3.9.1), transverse shear from lateral loads, fire resistance (Ch. 16), and post-base / cap connections (Ch. 11–14).";

export const NDS_TIMBER_COLUMN_MEMBER_TYPES = ["sawn_lumber", "glulam", "scl"] as const;
export type NdsTimberColumnMemberType = (typeof NDS_TIMBER_COLUMN_MEMBER_TYPES)[number];

export const NDS_TIMBER_COLUMN_DESIGN_BASES = ["ASD", "LRFD"] as const;
export type NdsTimberColumnDesignBasis = (typeof NDS_TIMBER_COLUMN_DESIGN_BASES)[number];

export interface NdsTimberColumnPreset {
  readonly id: NdsTimberColumnPresetId;
  readonly label: string;
  readonly member_type: NdsTimberColumnMemberType;
  readonly Fc_psi: number;
  readonly Fb_psi: number;
  readonly Fb2_psi?: number;
  readonly E_min_psi: number;
  readonly E_min_y_psi?: number;
  readonly Fv_psi: number;
  readonly Fc_perp_psi: number;
  readonly southern_pine: boolean;
  readonly source: string;
}

export const NDS_TIMBER_COLUMN_PRESET_IDS = [
  "df_larch_no1",
  "df_larch_no2",
  "sp_no1",
  "sp_no2",
  "hf_no1",
  "spf_no1",
  "glulam_24f_v4_df",
  "glulam_24f_v8_df",
  "glulam_24f_v3_sp",
  "psl_2_0e",
] as const;
export type NdsTimberColumnPresetId = (typeof NDS_TIMBER_COLUMN_PRESET_IDS)[number];

export const NDS_TIMBER_COLUMN_PRESETS: Readonly<Record<NdsTimberColumnPresetId, NdsTimberColumnPreset>> = {
  df_larch_no1: {
    id: "df_larch_no1",
    label: "Douglas Fir-Larch No. 1 (Sawn Lumber)",
    member_type: "sawn_lumber",
    Fc_psi: 1500,
    Fb_psi: 1000,
    E_min_psi: 620_000,
    Fv_psi: 180,
    Fc_perp_psi: 625,
    southern_pine: false,
    source: "AWC NDS-2024 Supplement Table 4A (Douglas Fir-Larch No. 1, reference design values)",
  },
  df_larch_no2: {
    id: "df_larch_no2",
    label: "Douglas Fir-Larch No. 2 (Sawn Lumber)",
    member_type: "sawn_lumber",
    Fc_psi: 1350,
    Fb_psi: 900,
    E_min_psi: 580_000,
    Fv_psi: 180,
    Fc_perp_psi: 625,
    southern_pine: false,
    source: "AWC NDS-2024 Supplement Table 4A (Douglas Fir-Larch No. 2, reference design values)",
  },
  sp_no1: {
    id: "sp_no1",
    label: "Southern Pine No. 1 (Sawn Lumber)",
    member_type: "sawn_lumber",
    Fc_psi: 1550,
    Fb_psi: 1350,
    E_min_psi: 580_000,
    Fv_psi: 175,
    Fc_perp_psi: 565,
    southern_pine: true,
    source: "AWC NDS-2024 Supplement Table 4B (Southern Pine No. 1, 5-6 in. wide reference design values)",
  },
  sp_no2: {
    id: "sp_no2",
    label: "Southern Pine No. 2 (Sawn Lumber)",
    member_type: "sawn_lumber",
    Fc_psi: 1400,
    Fb_psi: 1000,
    E_min_psi: 510_000,
    Fv_psi: 175,
    Fc_perp_psi: 565,
    southern_pine: true,
    source: "AWC NDS-2024 Supplement Table 4B (Southern Pine No. 2, 5-6 in. wide reference design values)",
  },
  hf_no1: {
    id: "hf_no1",
    label: "Hem-Fir No. 1 (Sawn Lumber)",
    member_type: "sawn_lumber",
    Fc_psi: 1350,
    Fb_psi: 975,
    E_min_psi: 550_000,
    Fv_psi: 150,
    Fc_perp_psi: 405,
    southern_pine: false,
    source: "AWC NDS-2024 Supplement Table 4A (Hem-Fir No. 1, reference design values)",
  },
  spf_no1: {
    id: "spf_no1",
    label: "Spruce-Pine-Fir No. 1 / No. 2 (Sawn Lumber)",
    member_type: "sawn_lumber",
    Fc_psi: 1150,
    Fb_psi: 875,
    E_min_psi: 510_000,
    Fv_psi: 135,
    Fc_perp_psi: 425,
    southern_pine: false,
    source: "AWC NDS-2024 Supplement Table 4A (Spruce-Pine-Fir No. 1/No. 2, reference design values)",
  },
  glulam_24f_v4_df: {
    id: "glulam_24f_v4_df",
    label: "24F-V4 DF/DF Glulam",
    member_type: "glulam",
    Fc_psi: 1650,
    Fb_psi: 2400,
    Fb2_psi: 1450,
    E_min_psi: 950_000,
    E_min_y_psi: 850_000,
    Fv_psi: 265,
    Fc_perp_psi: 650,
    southern_pine: false,
    source: "AWC NDS-2024 Supplement Table 5A (24F-V4 DF/DF structural glued laminated timber)",
  },
  glulam_24f_v8_df: {
    id: "glulam_24f_v8_df",
    label: "24F-V8 DF/DF Glulam",
    member_type: "glulam",
    Fc_psi: 1650,
    Fb_psi: 2400,
    Fb2_psi: 1450,
    E_min_psi: 950_000,
    E_min_y_psi: 850_000,
    Fv_psi: 265,
    Fc_perp_psi: 650,
    southern_pine: false,
    source: "AWC NDS-2024 Supplement Table 5A (24F-V8 DF/DF balanced structural glued laminated timber)",
  },
  glulam_24f_v3_sp: {
    id: "glulam_24f_v3_sp",
    label: "24F-V3 SP/SP Glulam",
    member_type: "glulam",
    Fc_psi: 1700,
    Fb_psi: 2400,
    Fb2_psi: 1700,
    E_min_psi: 950_000,
    E_min_y_psi: 850_000,
    Fv_psi: 300,
    Fc_perp_psi: 740,
    southern_pine: true,
    source: "AWC NDS-2024 Supplement Table 5A (24F-V3 SP/SP structural glued laminated timber)",
  },
  psl_2_0e: {
    id: "psl_2_0e",
    label: "2.0E Structural Composite Lumber (PSL)",
    member_type: "scl",
    Fc_psi: 2500,
    Fb_psi: 2900,
    E_min_psi: 1_015_000,
    Fv_psi: 290,
    Fc_perp_psi: 750,
    southern_pine: false,
    source: "Generic 2.0E structural composite lumber (PSL) benchmark — verify against project evaluation report",
  },
};

/** NDS-2024 Appendix N format conversion factors KF (Table N1) and resistance factors phi (Table N2). */
const LRFD_KF_FC = 2.4;
const LRFD_KF_FB = 2.54;
const LRFD_KF_EMIN = 1.76;
const LRFD_KF_FC_PERP = 1.67;

const LRFD_PHI_C = 0.9;
const LRFD_PHI_B = 0.85;
const LRFD_PHI_S = 0.85;

const SLENDERNESS_LIMIT = 50;
const RB_LIMIT = 50;

const nds2024 = (clause: string, detail: string): CalcCitation => ({
  source: "code",
  code: "AWC NDS",
  edition: "2024",
  clause,
  detail,
  text: `AWC NDS-2024 ${clause}, ${detail}`,
});

const CITE_SECTION = nds2024("§3.6.3 & §3.7.1", "rectangular column cross-section and compression parallel to grain");
const CITE_SLENDERNESS = nds2024("§3.7.1.4", "maximum column slenderness ratio le/d <= 50");
const CITE_CP = nds2024("§3.7.1.5, Eq. 3.7-1", "column stability factor CP and critical buckling stress FcE");
const CITE_CL = nds2024("§3.3.3, Eq. 3.3-6 & Table 3.3.3", "beam stability factor CL, slenderness RB <= 50, and FbE");
const CITE_COMBINED = nds2024("§3.9.2 and §15.4.1, Eq. 3.9-3 and 3.9-4", "combined axial compression and biaxial bending interaction");
const CITE_BEARING = nds2024("§3.10.2", "bearing stress perpendicular to grain advisory");
const CITE_ASD_CD = nds2024("Table 2.3.2", "ASD load duration factor CD");
const CITE_LRFD_N = nds2024("Appendix N, Tables N1–N3", "LRFD format conversion KF, resistance factor phi, and time effect lambda");
const CITE_TABLE_431 = nds2024("Table 4.3.1", "applicability of adjustment factors for sawn lumber");
const CITE_TABLE_531 = nds2024("Table 5.3.1 & §5.3.6", "applicability of adjustment factors and volume factor CV for glulam");
const CITE_TABLE_831 = nds2024("Table 8.3.1", "applicability of adjustment factors for structural composite lumber");
const CITE_INCISING = nds2024("Table 4.3.8", "incising factor Ci for sawn lumber");

export const ndsTimberColumnInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional(),
    /** Design basis: ASD (load duration CD) or LRFD (Appendix N KF, phi, lambda). */
    design_basis: z.enum(NDS_TIMBER_COLUMN_DESIGN_BASES).default("ASD"),
    /** Member family: sawn_lumber (c = 0.80), glulam (c = 0.90), or scl (c = 0.90). Optional when preset is given. */
    member_type: z.enum(NDS_TIMBER_COLUMN_MEMBER_TYPES).optional(),
    /** Built-in NDS-2024 species/grade preset. Optional when explicit Fc_psi and E_min_psi are supplied. */
    preset: z.enum(NDS_TIMBER_COLUMN_PRESET_IDS).optional(),
    /** Reference compression design value parallel to grain Fc, psi (overrides preset when given). */
    Fc_psi: z.number().finite().min(100).max(15_000).optional(),
    /** Reference strong-axis bending design value Fb (or Fbx+), psi (overrides preset when given). */
    Fb_psi: z.number().finite().min(100).max(15_000).optional(),
    /** Optional reference weak-axis bending design value Fb2 (or Fby), psi (defaults to preset Fb2_psi or Fb_psi). */
    Fb2_psi: z.number().finite().min(100).max(15_000).optional(),
    /** Reference modulus of elasticity for beam and column stability Emin (or Ex,min), psi (overrides preset when given). */
    E_min_psi: z.number().finite().min(100_000).max(3_000_000).optional(),
    /** Optional weak-axis stability modulus Ey,min, psi (defaults to preset E_min_y_psi or E_min_psi). */
    E_min_y_psi: z.number().finite().min(100_000).max(3_000_000).optional(),
    /** Optional reference shear design value Fv, psi. */
    Fv_psi: z.number().finite().min(20).max(2_000).optional(),
    /** Optional reference compression perpendicular to grain Fc-perp, psi (used for bearing advisory). */
    Fc_perp_psi: z.number().finite().min(50).max(3_000).optional(),
    /** Optional source note for custom reference design values. */
    design_value_source: z.string().trim().min(3).max(240).optional(),
    /** Actual net width b (dimension in plane of weak Y-Y buckling, d2), in. */
    b_in: z.number().finite().min(0.75).max(48),
    /** Actual net depth d (dimension in plane of strong X-X buckling, d1), in. */
    d_in: z.number().finite().min(0.75).max(72),
    /** Unbraced length for buckling about strong X-X axis (plane of depth d_in), ft. */
    lx_ft: z.number().finite().positive().max(100),
    /** Unbraced length for buckling about weak Y-Y axis (plane of width b_in), ft (defaults to lx_ft). */
    ly_ft: z.number().finite().positive().max(100).optional(),
    /** Buckling length coefficient Ke about strong X-X axis (NDS Appendix G; default 1.0). */
    kx: z.number().finite().min(0.5).max(2.5).default(1.0),
    /** Buckling length coefficient Ke about weak Y-Y axis (NDS Appendix G; default 1.0). */
    ky: z.number().finite().min(0.5).max(2.5).default(1.0),
    /** Optional unbraced length of compression edge for beam stability CL, ft (defaults to ly_ft ?? lx_ft). */
    lu_ft: z.number().finite().positive().max(100).optional(),
    /** Set true when the compression edge is continuously braced against lateral-torsional buckling (CL = 1.0). */
    compression_edge_braced: z.boolean().default(false),
    /** Axial compression demand P, kips (service load for ASD, factored load Pu for LRFD). */
    P_kips: z.number().finite().nonnegative().max(50_000),
    /** Optional strong-axis bending moment Mx (about X-X, resisted by Sx = b*d^2/6), kip-ft. */
    Mx_kip_ft: z.number().finite().nonnegative().max(100_000).default(0),
    /** Optional weak-axis bending moment My (about Y-Y, resisted by Sy = d*b^2/6), kip-ft. */
    My_kip_ft: z.number().finite().nonnegative().max(100_000).default(0),
    /** Optional axial eccentricity ex producing strong-axis moment P*ex/12, in. */
    ex_in: z.number().finite().nonnegative().max(48).default(0),
    /** Optional axial eccentricity ey producing weak-axis moment P*ey/12, in. */
    ey_in: z.number().finite().nonnegative().max(48).default(0),
    /** ASD load duration factor CD (NDS Table 2.3.2: 0.9 dead, 1.0 normal, 1.15 snow, 1.25 construction, 1.6 wind/seismic). */
    CD: z.number().finite().min(0.9).max(2.0).optional(),
    /** LRFD time effect factor lambda (NDS Table N3: 0.6, 0.7, 0.8, 1.0). */
    lambda: z.number().finite().min(0.6).max(1.0).optional(),
    /** Wet service condition (MC > 19% sawn lumber, MC >= 16% glulam/SCL). Applies NDS wet-service CM reductions unless CM is overridden. */
    wet_service: z.boolean().default(false),
    /** Optional explicit wet-service factor CM override (applies to Fc, Fb, and Emin when provided). */
    CM: z.number().finite().min(0.4).max(1.0).optional(),
    /** Temperature factor Ct (NDS Table 2.3.3; default 1.0). */
    Ct: z.number().finite().min(0.5).max(1.0).default(1.0),
    /** Incising factor Ci for sawn lumber (NDS Table 4.3.8; default 1.0; use 0.80 for incised dimension lumber). */
    Ci: z.number().finite().min(0.5).max(1.0).default(1.0),
    /** Size factor CF for sawn lumber (default 1.0; or auto-computed (12/d)^(1/9) for timbers >= 4.5 in. with d > 12 in.). */
    CF: z.number().finite().min(0.5).max(2.0).optional(),
    /** Volume factor CV for glulam or SCL bending (auto-computed via Eq. 5.3-1 for glulam when omitted). */
    CV: z.number().finite().min(0.4).max(1.5).optional(),
    /** Southern Pine glulam flag (x = 20 vs x = 10 in Eq. 5.3-1 CV; defaults to preset value or false). */
    southern_pine: z.boolean().optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    const presetRow = i.preset ? NDS_TIMBER_COLUMN_PRESETS[i.preset] : null;
    const resolvedMemberType = i.member_type ?? presetRow?.member_type;

    if (resolvedMemberType === "sawn_lumber" && Math.min(i.b_in, i.d_in) >= 4.5) {
      if (presetRow) bad("preset", "This post is timber size. Omit the dimension-lumber preset and give the applicable Table 4D values with member_type sawn_lumber, or use structural.checkWoodColumn with family timber.");
      if (i.wet_service && i.CM === undefined) bad("CM", "Give the timber-specific service adjustment. For values already adjusted for moisture, state CM = 1.");
    }
    if (!presetRow && resolvedMemberType === "glulam") {
      if (i.E_min_y_psi === undefined) bad("E_min_y_psi", "Give the weak-axis glulam stability modulus for column and lateral buckling.");
      if ((i.My_kip_ft > 0 || i.ey_in > 0) && i.Fb2_psi === undefined) bad("Fb2_psi", "Give the weak-axis glulam bending value.");
    }
    if (!presetRow && !i.member_type) {
      bad("member_type", "Provide member_type (sawn_lumber, glulam, or scl) when preset is omitted");
    }
    if (presetRow && i.member_type && i.member_type !== presetRow.member_type) {
      bad(
        "member_type",
        `Preset "${i.preset}" is "${presetRow.member_type}", which conflicts with member_type "${i.member_type}"`,
      );
    }
    if (!presetRow) {
      if (i.Fc_psi === undefined) bad("Fc_psi", "Provide Fc_psi (reference compression parallel to grain) when preset is omitted");
      if (i.E_min_psi === undefined) bad("E_min_psi", "Provide E_min_psi (reference stability modulus) when preset is omitted");
      const hasBending = i.Mx_kip_ft > 0 || i.My_kip_ft > 0 || i.ex_in > 0 || i.ey_in > 0;
      if (hasBending && i.Fb_psi === undefined) {
        bad("Fb_psi", "Provide Fb_psi (reference bending design value) when bending moments or eccentricities are non-zero and preset is omitted");
      }
    }
    if (i.design_basis === "ASD" && i.lambda !== undefined) {
      bad("lambda", "Time effect factor lambda is for LRFD only; use CD for ASD");
    }
    if (i.design_basis === "LRFD" && i.CD !== undefined) {
      bad("CD", "Load duration factor CD is for ASD only; use lambda for LRFD");
    }
    if (resolvedMemberType === "glulam" && i.CF !== undefined) {
      bad("CF", "Glulam uses volume factor CV (Table 5.3.1), not size factor CF");
    }
    if (resolvedMemberType === "scl" && i.CF !== undefined) {
      bad("CF", "Structural composite lumber uses volume factor CV (Table 8.3.1), not size factor CF");
    }
    if (resolvedMemberType === "sawn_lumber" && i.CV !== undefined) {
      bad("CV", "Sawn lumber uses size factor CF (Table 4.3.1), not volume factor CV");
    }
    if (resolvedMemberType && resolvedMemberType !== "sawn_lumber" && i.Ci < 1.0) {
      bad("Ci", "Incising factor Ci (Table 4.3.8) applies only to sawn lumber");
    }
    if (i.P_kips === 0 && i.Mx_kip_ft === 0 && i.My_kip_ft === 0) {
      bad("P_kips", "Provide a non-zero axial compression load P_kips or bending moment (Mx_kip_ft / My_kip_ft)");
    }
  });

export type NdsTimberColumnInput = z.input<typeof ndsTimberColumnInputSchema>;
export type NdsTimberColumnParsed = z.output<typeof ndsTimberColumnInputSchema>;

export type NdsTimberColumnStatus = "PASS" | "FAIL";
export type NdsTimberColumnGoverningAxis = "X-X" | "Y-Y" | "equal";
export type NdsTimberColumnBearingAdvisory = "ok" | "exceeds_fc_perp" | "not_evaluated";

export interface NdsTimberColumnResult {
  readonly status: NdsTimberColumnStatus;
  readonly failedChecks: readonly string[];
  readonly mark: string | null;
  readonly designBasis: NdsTimberColumnDesignBasis;
  readonly memberType: NdsTimberColumnMemberType;
  readonly preset: NdsTimberColumnPresetId | null;
  readonly materialLabel: string;
  readonly designValueSource: string;
  readonly cFactor: number;
  readonly bIn: number;
  readonly dIn: number;
  readonly areaIn2: number;
  readonly sxIn3: number;
  readonly syIn3: number;
  readonly ixIn4: number;
  readonly iyIn4: number;
  readonly lxFt: number;
  readonly lyFt: number;
  readonly kx: number;
  readonly ky: number;
  readonly le1In: number;
  readonly le2In: number;
  readonly slendernessX: number;
  readonly slendernessY: number;
  readonly maxSlenderness: number;
  readonly slendernessOk: boolean;
  readonly governingAxis: NdsTimberColumnGoverningAxis;
  readonly fcRefPsi: number;
  readonly fbRefPsi: number | null;
  readonly fb2RefPsi: number | null;
  readonly eMinXRefPsi: number;
  readonly eMinYRefPsi: number;
  readonly fvRefPsi: number | null;
  readonly fcPerpRefPsi: number | null;
  readonly factors: {
    readonly CD: number | null;
    readonly lambda: number | null;
    readonly kfFc: number;
    readonly kfFb: number;
    readonly kfEmin: number;
    readonly phiC: number;
    readonly phiB: number;
    readonly phiS: number;
    readonly cmFc: number;
    readonly cmFb: number;
    readonly cmEmin: number;
    readonly cmFcPerp: number;
    readonly Ct: number;
    readonly CiStrength: number;
    readonly CiEmin: number;
    readonly CF: number;
    readonly CV: number;
    readonly CL: number;
    readonly CP: number;
  };
  readonly eMinXAdjustedPsi: number;
  readonly eMinYAdjustedPsi: number;
  readonly fcE1Psi: number;
  readonly fcE2Psi: number;
  readonly fcEGoverningPsi: number;
  readonly fcStarPsi: number;
  readonly alphaC: number;
  readonly fcPrimePsi: number;
  readonly axialCapacityKips: number;
  readonly pKips: number;
  readonly mxInputKipFt: number;
  readonly myInputKipFt: number;
  readonly exIn: number;
  readonly eyIn: number;
  readonly mxTotalKipFt: number;
  readonly myTotalKipFt: number;
  readonly fcStressPsi: number;
  readonly fb1StressPsi: number;
  readonly fb2StressPsi: number;
  readonly rb: number | null;
  readonly rbOk: boolean;
  readonly fbEPsi: number | null;
  readonly fb1StarPsi: number | null;
  readonly fb1PrimePsi: number | null;
  readonly fb2PrimePsi: number | null;
  readonly axialUtilization: number;
  readonly axialOk: boolean;
  readonly bendingXUtilization: number;
  readonly bendingYUtilization: number;
  readonly magnificationDenom1: number;
  readonly magnificationDenom2: number;
  readonly eulerBucklingOk: boolean;
  readonly combinedDcr: number | null;
  readonly combinedOk: boolean;
  readonly governingUtilization: number | null;
  readonly hasBending: boolean;
  readonly isBiaxial: boolean;
  readonly fcPerpPrimePsi: number | null;
  readonly bearingPerpRatio: number | null;
  readonly bearingPerpAdvisory: NdsTimberColumnBearingAdvisory;
}

function wetServiceFactors(
  memberType: NdsTimberColumnMemberType,
  wetService: boolean,
  explicitCm: number | undefined,
  fcRef: number,
  fbRef: number | null,
  cf: number,
): { readonly cmFc: number; readonly cmFb: number; readonly cmEmin: number; readonly cmFcPerp: number } {
  if (explicitCm !== undefined) {
    return { cmFc: explicitCm, cmFb: explicitCm, cmEmin: explicitCm, cmFcPerp: explicitCm };
  }
  if (!wetService) {
    return { cmFc: 1, cmFb: 1, cmEmin: 1, cmFcPerp: 1 };
  }
  if (memberType === "glulam") {
    // AWC NDS-2024 Supplement Table 5A wet-service factors (MC >= 16%)
    return { cmFc: 0.73, cmFb: 0.8, cmEmin: 0.833, cmFcPerp: 0.53 };
  }
  if (memberType === "sawn_lumber") {
    // AWC NDS-2024 Supplement Table 4A/4B wet-service factors (MC > 19%)
    // Footnotes: CM = 1.0 when Fc*CF <= 750 psi or Fb*CF <= 1150 psi
    const cmFc = fcRef * cf > 750 ? 0.8 : 1.0;
    const cmFb = fbRef !== null && fbRef * cf > 1150 ? 0.85 : 1.0;
    return { cmFc, cmFb, cmEmin: 0.9, cmFcPerp: 0.67 };
  }
  // SCL wet-service representative factors (manufacturer approval required per §8.1.4)
  return { cmFc: 0.8, cmFb: 0.85, cmEmin: 0.9, cmFcPerp: 0.67 };
}

const REFERENCE_KEYS = ["Fc_psi", "Fb_psi", "Fb2_psi", "E_min_psi", "E_min_y_psi", "Fv_psi", "Fc_perp_psi"] as const;

function materialSource(i: NdsTimberColumnParsed) {
  const preset = i.preset ? NDS_TIMBER_COLUMN_PRESETS[i.preset] : undefined;
  const overrides = REFERENCE_KEYS.filter((key) => i[key] !== undefined);
  if (!preset || i.design_value_source || overrides.length > 0) {
    return {
      code: "Given with the inputs",
      edition: null,
      clause: i.design_value_source ?? (preset
        ? `Project overrides (${overrides.join(", ")}) on ${preset.source}`
        : "Custom reference design values supplied with the inputs"),
    };
  }
  return preset.id === "psl_2_0e"
    ? { code: "Generic PSL benchmark", edition: null, clause: preset.source }
    : { code: "AWC NDS-2024 Supplement", edition: "2024", clause: preset.source };
}

/** Keep a visible ratio on the same side of unity as the actual decision. */
export function timberColumnRatioDigits(value: number): number {
  if (value === 1 || roundTo(value, 3) !== 1) return 3;
  return roundTo(value, 6) === 1 ? 16 : 6;
}

/** Pure AWC NDS-2024 timber column buckling & combined bending solver. */
export function evaluateNdsTimberColumn(i: NdsTimberColumnParsed): NdsTimberColumnResult {
  const presetRow = i.preset ? NDS_TIMBER_COLUMN_PRESETS[i.preset] : null;
  const memberType: NdsTimberColumnMemberType = i.member_type ?? presetRow?.member_type ?? "sawn_lumber";
  const isSawn = memberType === "sawn_lumber";
  const isGlulam = memberType === "glulam";
  const isLrfd = i.design_basis === "LRFD";

  const fcRefPsi = i.Fc_psi ?? presetRow?.Fc_psi;
  const fbRefPsi = i.Fb_psi ?? presetRow?.Fb_psi ?? null;
  // A strong-axis override must not displace independent weak-axis preset values.
  const fb2RefPsi = i.Fb2_psi ?? presetRow?.Fb2_psi ?? fbRefPsi;
  const eMinXRefPsi = i.E_min_psi ?? presetRow?.E_min_psi;
  if (fcRefPsi === undefined || eMinXRefPsi === undefined) {
    throw new CalcRangeError();
  }
  const eMinYRefPsi = i.E_min_y_psi ?? presetRow?.E_min_y_psi ?? eMinXRefPsi;
  const fvRefPsi = i.Fv_psi ?? presetRow?.Fv_psi ?? null;
  const fcPerpRefPsi = i.Fc_perp_psi ?? presetRow?.Fc_perp_psi ?? null;
  const southernPine = i.southern_pine ?? presetRow?.southern_pine ?? false;

  const materialLabel = presetRow
    ? presetRow.label
    : memberType === "sawn_lumber"
      ? "Custom Sawn Lumber"
      : memberType === "glulam"
        ? "Custom Glulam"
        : "Custom Structural Composite Lumber (SCL)";
  const designValueSource = materialSource(i).clause;

  const cFactor = isSawn ? 0.8 : 0.9;

  // Section geometry
  const bIn = i.b_in;
  const dIn = i.d_in;
  const areaIn2 = bIn * dIn;
  const sxIn3 = (bIn * dIn * dIn) / 6;
  const syIn3 = (dIn * bIn * bIn) / 6;
  const ixIn4 = (bIn * dIn ** 3) / 12;
  const iyIn4 = (dIn * bIn ** 3) / 12;

  // Unbraced lengths and slenderness (§3.7.1.2–3.7.1.4)
  const lxFt = i.lx_ft;
  const lyFt = i.ly_ft ?? i.lx_ft;
  const kx = i.kx;
  const ky = i.ky;
  const le1In = kx * lxFt * 12;
  const le2In = ky * lyFt * 12;
  const slendernessX = le1In / dIn;
  const slendernessY = le2In / bIn;
  const maxSlenderness = Math.max(slendernessX, slendernessY);
  const slendernessOk = slendernessX <= SLENDERNESS_LIMIT && slendernessY <= SLENDERNESS_LIMIT;

  // Size / volume / wet-service / temperature / incising factors
  const isTimberSize = isSawn && Math.min(bIn, dIn) >= 4.5;
  const CF = isSawn
    ? (i.CF ?? (isTimberSize ? timberBendingFactor(dIn) : 1))
    : 1;
  const CV = isGlulam
    ? (i.CV ?? glulamVolumeFactor(lxFt, dIn, bIn, southernPine))
    : memberType === "scl"
      ? (i.CV ?? 1)
      : 1;

  const cm = wetServiceFactors(memberType, i.wet_service, i.CM, fcRefPsi, fbRefPsi, CF);
  const Ct = i.Ct;
  const CiStrength = isSawn ? i.Ci : 1;
  const CiEmin = isSawn ? (i.Ci < 1 ? (Math.abs(i.Ci - 0.8) < 1e-6 ? 0.95 : i.Ci) : 1) : 1;

  // Design basis factors (ASD Table 2.3.2 vs LRFD Appendix N)
  const cdValue = i.CD ?? 1.0;
  const lambdaValue = i.lambda ?? 0.8;
  const CD = isLrfd ? null : cdValue;
  const lambda = isLrfd ? lambdaValue : null;
  const kfFc = isLrfd ? LRFD_KF_FC : 1;
  const kfFb = isLrfd ? LRFD_KF_FB : 1;
  const kfEmin = isLrfd ? LRFD_KF_EMIN : 1;
  const phiC = isLrfd ? LRFD_PHI_C : 1;
  const phiB = isLrfd ? LRFD_PHI_B : 1;
  const phiS = isLrfd ? LRFD_PHI_S : 1;

  const basisCompressionFactor = isLrfd ? kfFc * phiC * lambdaValue : cdValue;
  const basisBendingFactor = isLrfd ? kfFb * phiB * lambdaValue : cdValue;
  const basisEminFactor = isLrfd ? kfEmin * phiS : 1;

  // Adjusted stability moduli Emin'
  const eMinXAdjustedPsi = eMinXRefPsi * cm.cmEmin * Ct * CiEmin * basisEminFactor;
  const eMinYAdjustedPsi = eMinYRefPsi * cm.cmEmin * Ct * CiEmin * basisEminFactor;

  // Euler critical buckling stresses (NDS §3.7.1.5)
  const fcE1Psi = columnEulerPsi(eMinXAdjustedPsi, slendernessX);
  const fcE2Psi = columnEulerPsi(eMinYAdjustedPsi, slendernessY);
  const fcEGoverningPsi = Math.min(fcE1Psi, fcE2Psi);
  const governingAxis: NdsTimberColumnGoverningAxis =
    Math.abs(fcE1Psi - fcE2Psi) <= 1e-6 ? "equal" : fcE1Psi < fcE2Psi ? "X-X" : "Y-Y";

  // Column stability factor CP (NDS Eq. 3.7-1)
  const fcStarPsi = fcRefPsi * basisCompressionFactor * cm.cmFc * Ct * (isTimberSize ? 1 : CF) * CiStrength;
  const alphaC = fcEGoverningPsi / fcStarPsi;
  const CP = columnStabilityFactor(fcEGoverningPsi, fcStarPsi, cFactor);
  const fcPrimePsi = fcStarPsi * CP;
  const axialCapacityKips = (fcPrimePsi * areaIn2) / 1000;

  // Total demands including eccentricities
  const pKips = i.P_kips;
  const mxInputKipFt = i.Mx_kip_ft;
  const myInputKipFt = i.My_kip_ft;
  const exIn = i.ex_in;
  const eyIn = i.ey_in;
  const mxTotalKipFt = mxInputKipFt + (pKips * exIn) / 12;
  const myTotalKipFt = myInputKipFt + (pKips * eyIn) / 12;
  const hasStrongBending = mxTotalKipFt > 0;
  const hasWeakBending = myTotalKipFt > 0;
  const hasBending = hasStrongBending || hasWeakBending;
  const isBiaxial = hasStrongBending && hasWeakBending;

  // Applied stresses (psi)
  const fcStressPsi = (pKips * 1000) / areaIn2;
  const fb1StressPsi = (mxTotalKipFt * 12_000) / sxIn3;
  const fb2StressPsi = (myTotalKipFt * 12_000) / syIn3;

  // Adjusted bending design values Fb1' and Fb2', plus beam stability CL (§3.3.3)
  let rb: number | null = null;
  let rbOk = true;
  let fbEPsi: number | null = null;
  let CL = 1;
  let fb1StarPsi: number | null = null;
  let fb1PrimePsi: number | null = null;
  let fb2PrimePsi: number | null = null;

  if (fbRefPsi !== null) {
    fb1StarPsi = fbRefPsi * basisBendingFactor * cm.cmFb * Ct * (isSawn ? CF * CiStrength : 1);
    if (!i.compression_edge_braced && dIn > bIn) {
      const luIn = (i.lu_ft ?? lyFt) * 12;
      const leBeamIn = effectiveLength(luIn, dIn, "other");
      rb = Math.sqrt((leBeamIn * dIn) / (bIn * bIn));
      if (hasStrongBending) {
        rbOk = rb <= RB_LIMIT;
      }
      fbEPsi = (1.2 * eMinYAdjustedPsi) / (rb * rb);
      CL = beamStabilityFactor(fbEPsi, fb1StarPsi);
    }
    if (isGlulam) {
      // NDS Table 5.3.1 Footnote 1: CL and CV do not apply simultaneously; use smaller.
      fb1PrimePsi = fb1StarPsi * Math.min(CL, CV);
    } else if (memberType === "scl") {
      // NDS Table 8.3.1 Footnote 1: CV <= 1.0 not combined simultaneously with CL.
      fb1PrimePsi = CV <= 1 ? fb1StarPsi * Math.min(CL, CV) : fb1StarPsi * CL * CV;
    } else {
      fb1PrimePsi = fb1StarPsi * CL;
    }
  }

  if (fb2RefPsi !== null) {
    // Weak-axis bending has CL = 1.0 (not subject to lateral-torsional buckling about strong axis)
    fb2PrimePsi = fb2RefPsi * basisBendingFactor * cm.cmFb * Ct * (isSawn ? (isTimberSize ? 1 : CF) * CiStrength : 1);
  }

  // Utilizations and NDS Eq. 3.9-3 interaction
  // Use the sheet's P / P_cap. Converting both to stress can turn equality into a failure.
  const axialUtilization = pKips / axialCapacityKips;
  const axialOk = axialUtilization <= 1.0;
  const bendingXUtilization = hasStrongBending && fb1PrimePsi !== null ? fb1StressPsi / fb1PrimePsi : 0;
  const bendingYUtilization = hasWeakBending && fb2PrimePsi !== null ? fb2StressPsi / fb2PrimePsi : 0;

  const { denominatorX: magnificationDenom1, denominatorY: magnificationDenom2, interaction: combinedDcr } = compressionInteraction({
    axialRatio: axialUtilization, eulerX: fcStressPsi / fcE1Psi, eulerY: fcStressPsi / fcE2Psi,
    fbE: fbEPsi ?? Number.POSITIVE_INFINITY,
    bendingX: mxInputKipFt * 12_000 / sxIn3, bendingY: myInputKipFt * 12_000 / syIn3,
    eccentricX: pKips * 1000 * exIn / sxIn3, eccentricY: pKips * 1000 * eyIn / syIn3,
    allowableX: fb1PrimePsi ?? Number.NaN, allowableY: fb2PrimePsi ?? Number.NaN,
  });
  const eulerBucklingOk = combinedDcr !== null;
  const combinedOk = combinedDcr !== null && combinedDcr <= 1.0;
  const governingUtilization =
    combinedDcr === null ? null : Math.max(axialUtilization, combinedDcr);

  // Bearing perpendicular to grain advisory (NDS §3.10.2)
  let fcPerpPrimePsi: number | null = null;
  let bearingPerpRatio: number | null = null;
  let bearingPerpAdvisory: NdsTimberColumnBearingAdvisory = "not_evaluated";
  if (fcPerpRefPsi !== null) {
    const lrfdPerpFactor = isLrfd ? LRFD_KF_FC_PERP * LRFD_PHI_C : 1;
    fcPerpPrimePsi = fcPerpRefPsi * cm.cmFcPerp * Ct * lrfdPerpFactor;
    bearingPerpRatio = fcStressPsi / fcPerpPrimePsi;
    bearingPerpAdvisory = bearingPerpRatio > 1.0 ? "exceeds_fc_perp" : "ok";
  }

  if (combinedDcr !== null && !Number.isFinite(combinedDcr)) throw new CalcRangeError();
  const failedChecks: string[] = [];
  if (!slendernessOk) failedChecks.push("slenderness_limit");
  if (!rbOk) failedChecks.push("beam_slenderness_rb");
  if (!eulerBucklingOk) failedChecks.push("euler_buckling_limit");
  if (!axialOk) failedChecks.push("axial_compression");
  if (hasBending && !combinedOk) failedChecks.push("combined_interaction_3_9_3");

  const status: NdsTimberColumnStatus = failedChecks.length === 0 ? "PASS" : "FAIL";

  // Verify all key numerical outputs are finite
  for (const num of [fcE1Psi, fcE2Psi, fcStarPsi, CP, fcPrimePsi, axialCapacityKips, axialUtilization]) {
    if (!Number.isFinite(num)) throw new CalcRangeError();
  }

  return {
    status,
    failedChecks,
    mark: i.mark ?? null,
    designBasis: i.design_basis,
    memberType,
    preset: i.preset ?? null,
    materialLabel,
    designValueSource,
    cFactor,
    bIn,
    dIn,
    areaIn2,
    sxIn3,
    syIn3,
    ixIn4,
    iyIn4,
    lxFt,
    lyFt,
    kx,
    ky,
    le1In,
    le2In,
    slendernessX,
    slendernessY,
    maxSlenderness,
    slendernessOk,
    governingAxis,
    fcRefPsi,
    fbRefPsi,
    fb2RefPsi,
    eMinXRefPsi,
    eMinYRefPsi,
    fvRefPsi,
    fcPerpRefPsi,
    factors: {
      CD,
      lambda,
      kfFc,
      kfFb,
      kfEmin,
      phiC,
      phiB,
      phiS,
      cmFc: cm.cmFc,
      cmFb: cm.cmFb,
      cmEmin: cm.cmEmin,
      cmFcPerp: cm.cmFcPerp,
      Ct,
      CiStrength,
      CiEmin,
      CF,
      CV,
      CL,
      CP,
    },
    eMinXAdjustedPsi,
    eMinYAdjustedPsi,
    fcE1Psi,
    fcE2Psi,
    fcEGoverningPsi,
    fcStarPsi,
    alphaC,
    fcPrimePsi,
    axialCapacityKips,
    pKips,
    mxInputKipFt,
    myInputKipFt,
    exIn,
    eyIn,
    mxTotalKipFt,
    myTotalKipFt,
    fcStressPsi,
    fb1StressPsi,
    fb2StressPsi,
    rb,
    rbOk,
    fbEPsi,
    fb1StarPsi,
    fb1PrimePsi,
    fb2PrimePsi,
    axialUtilization,
    axialOk,
    bendingXUtilization,
    bendingYUtilization,
    magnificationDenom1,
    magnificationDenom2,
    eulerBucklingOk,
    combinedDcr,
    combinedOk,
    governingUtilization,
    hasBending,
    isBiaxial,
    fcPerpPrimePsi,
    bearingPerpRatio,
    bearingPerpAdvisory,
  };
}

export function runNdsTimberColumn(i: NdsTimberColumnParsed): CalcOutput<NdsTimberColumnResult> {
  const r = evaluateNdsTimberColumn(i);

  const memberTableCite =
    r.memberType === "sawn_lumber"
      ? CITE_TABLE_431
      : r.memberType === "glulam"
        ? CITE_TABLE_531
        : CITE_TABLE_831;
  const basisCite = r.designBasis === "LRFD" ? CITE_LRFD_N : CITE_ASD_CD;
  const materialCite: CalcCitation = {
    source: "design_criteria",
    ...materialSource(i),
    detail: `${r.materialLabel}: Fc = ${r.fcRefPsi} psi, Emin = ${r.eMinXRefPsi} psi`,
    text: `${r.materialLabel} (${r.designValueSource})`,
  };

  const values: CalcValueRow[] = [
    { key: "design_basis", label: "Design basis", value: r.designBasis, unit: null, cite: [basisCite] },
    { key: "member_type", label: "Member type", value: r.memberType, unit: null, cite: [memberTableCite, CITE_CP] },
    { key: "c_factor", label: "Column stability parameter c", value: roundTo(r.cFactor, 2), unit: "1", cite: [CITE_CP] },
    { key: "area_in2", label: "Cross-sectional area A", value: roundTo(r.areaIn2, 3), unit: "in2", cite: [CITE_SECTION] },
    { key: "sx_in3", label: "Strong-axis section modulus Sx", value: roundTo(r.sxIn3, 3), unit: "in3", cite: [CITE_SECTION] },
    { key: "sy_in3", label: "Weak-axis section modulus Sy", value: roundTo(r.syIn3, 3), unit: "in3", cite: [CITE_SECTION] },
    { key: "slenderness_x", label: "Strong-axis slenderness le1 / d1", value: roundTo(r.slendernessX, 2), unit: "1", cite: [CITE_SLENDERNESS] },
    { key: "slenderness_y", label: "Weak-axis slenderness le2 / d2", value: roundTo(r.slendernessY, 2), unit: "1", cite: [CITE_SLENDERNESS] },
    { key: "max_slenderness", label: "Governing slenderness max(le/d)", value: roundTo(r.maxSlenderness, 2), unit: "1", cite: [CITE_SLENDERNESS] },
    { key: "slenderness_ok", label: "Slenderness within limit (le/d <= 50)", value: r.slendernessOk, unit: null, cite: [CITE_SLENDERNESS] },
    { key: "governing_axis", label: "Governing buckling axis", value: r.governingAxis, unit: null, cite: [CITE_CP] },
    { key: "emin_x_adjusted_psi", label: "Adjusted strong-axis stability modulus E'min,x", value: roundTo(r.eMinXAdjustedPsi, 0), unit: "psi", cite: [memberTableCite, basisCite, materialCite] },
    { key: "emin_y_adjusted_psi", label: "Adjusted weak-axis stability modulus E'min,y", value: roundTo(r.eMinYAdjustedPsi, 0), unit: "psi", cite: [memberTableCite, basisCite, materialCite] },
    { key: "fce1_psi", label: "Strong-axis critical buckling stress FcE1", value: roundTo(r.fcE1Psi, 1), unit: "psi", cite: [CITE_CP] },
    { key: "fce2_psi", label: "Weak-axis critical buckling stress FcE2", value: roundTo(r.fcE2Psi, 1), unit: "psi", cite: [CITE_CP] },
    { key: "fce_governing_psi", label: "Governing critical buckling stress FcE", value: roundTo(r.fcEGoverningPsi, 1), unit: "psi", cite: [CITE_CP] },
    { key: "fc_star_psi", label: "Unadjusted-for-CP compression value Fc*", value: r.fcStarPsi, unit: "psi", cite: [memberTableCite, basisCite, materialCite] },
    { key: "cp", label: "Column stability factor CP", value: r.factors.CP, unit: "1", cite: [CITE_CP] },
    { key: "fc_prime_psi", label: "Adjusted compression design value F'c", value: r.fcPrimePsi, unit: "psi", cite: [CITE_CP, memberTableCite, basisCite] },
    { key: "p_cap_kips", label: "Adjusted axial compression capacity P_cap", value: r.axialCapacityKips, unit: "kip", cite: [CITE_SECTION, CITE_CP] },
    { key: "fc_stress_psi", label: "Applied axial compressive stress fc", value: roundTo(r.fcStressPsi, 1), unit: "psi", cite: [CITE_SECTION] },
    { key: "axial_utilization", label: "Pure axial utilization fc / F'c", value: r.axialUtilization, unit: "ratio", cite: [CITE_SECTION, CITE_CP] },
    { key: "cl", label: "Beam stability factor CL", value: roundTo(r.factors.CL, 4), unit: "1", cite: [CITE_CL] },
    { key: "cv", label: "Volume factor CV", value: roundTo(r.factors.CV, 4), unit: "1", cite: [memberTableCite] },
    { key: "fb1_stress_psi", label: "Strong-axis bending stress fb1", value: roundTo(r.fb1StressPsi, 1), unit: "psi", cite: [CITE_COMBINED] },
    {
      key: "fb1_prime_psi",
      label: "Adjusted strong-axis bending value F'b1",
      value: r.fb1PrimePsi !== null ? roundTo(r.fb1PrimePsi, 1) : null,
      unit: r.fb1PrimePsi !== null ? "psi" : null,
      cite: [memberTableCite, CITE_CL, basisCite],
    },
    { key: "fb2_stress_psi", label: "Weak-axis bending stress fb2", value: roundTo(r.fb2StressPsi, 1), unit: "psi", cite: [CITE_COMBINED] },
    {
      key: "fb2_prime_psi",
      label: "Adjusted weak-axis bending value F'b2",
      value: r.fb2PrimePsi !== null ? roundTo(r.fb2PrimePsi, 1) : null,
      unit: r.fb2PrimePsi !== null ? "psi" : null,
      cite: [memberTableCite, basisCite],
    },
    { key: "euler_buckling_ok", label: "Positive strong and weak stability denominators (Eq. 3.9-4)", value: r.eulerBucklingOk, unit: null, cite: [CITE_COMBINED] },
    {
      key: "combined_dcr",
      label: "Combined interaction DCR (NDS Eq. 3.9-3)",
      value: r.combinedDcr,
      unit: r.combinedDcr !== null ? "ratio" : null,
      cite: [CITE_COMBINED],
    },
    {
      key: "bearing_perp_advisory",
      label: "End bearing perpendicular to grain advisory (fc vs F'c-perp)",
      value: r.bearingPerpAdvisory,
      unit: null,
      cite: [CITE_BEARING],
    },
    { key: "status", label: "Governing column check status", value: r.status, unit: null, cite: [CITE_SLENDERNESS, CITE_CP, CITE_COMBINED] },
  ];

  const axialDigits = timberColumnRatioDigits(r.axialUtilization);
  const loadDigits = axialDigits === 3 ? 2 : axialDigits;
  const basisSummary =
    r.designBasis === "LRFD"
      ? `LRFD (Appendix N): lambda = ${r.factors.lambda}, KF(Fc) = ${r.factors.kfFc}, phi_c = ${r.factors.phiC}, KF(Fb) = ${r.factors.kfFb}, phi_b = ${r.factors.phiB}, KF(Emin) = ${r.factors.kfEmin}, phi_s = ${r.factors.phiS}`
      : `ASD (Table 2.3.2): CD = ${r.factors.CD}`;

  const steps: CalcStepRow[] = [
    {
      label: "Section & material",
      detail: `${r.materialLabel} (${r.memberType}, c = ${r.cFactor}); b = ${r.bIn} in, d = ${r.dIn} in → A = ${roundTo(r.areaIn2, 2)} in², Sx = ${roundTo(r.sxIn3, 2)} in³, Sy = ${roundTo(r.syIn3, 2)} in³; Fc = ${r.fcRefPsi} psi${r.fbRefPsi !== null ? `, Fb = ${r.fbRefPsi} psi` : ""}, Emin,x = ${r.eMinXRefPsi} psi${r.eMinYRefPsi !== r.eMinXRefPsi ? `, Emin,y = ${r.eMinYRefPsi} psi` : ""}`,
      cite: [CITE_SECTION, materialCite],
    },
    {
      label: "Adjustment factors",
      detail: `${basisSummary}; CM(Fc) = ${r.factors.cmFc}, CM(Fb) = ${r.factors.cmFb}, CM(Emin) = ${r.factors.cmEmin}; Ct = ${r.factors.Ct}${r.memberType === "sawn_lumber" ? `; CF = ${roundTo(r.factors.CF, 3)}; Ci = ${r.factors.CiStrength} (Emin: ${r.factors.CiEmin})` : `; CV = ${roundTo(r.factors.CV, 4)}`}`,
      cite: [memberTableCite, basisCite, ...(r.factors.CiStrength < 1 ? [CITE_INCISING] : [])],
    },
    {
      label: "Slenderness ratios (§3.7.1.4)",
      detail: `le1 = ${r.kx} × ${r.lxFt} × 12 = ${roundTo(r.le1In, 2)} in → le1/d1 = ${roundTo(r.slendernessX, 2)}; le2 = ${r.ky} × ${r.lyFt} × 12 = ${roundTo(r.le2In, 2)} in → le2/d2 = ${roundTo(r.slendernessY, 2)}; max = ${roundTo(r.maxSlenderness, 2)} ${r.slendernessOk ? "<= 50 (OK)" : "> 50 (FAIL)"}`,
      cite: [CITE_SLENDERNESS],
    },
    {
      label: "Column stability CP (Eq. 3.7-1)",
      detail: `E'min,x = ${roundTo(r.eMinXAdjustedPsi, 0)} psi → FcE1 = ${roundTo(r.fcE1Psi, 1)} psi; E'min,y = ${roundTo(r.eMinYAdjustedPsi, 0)} psi → FcE2 = ${roundTo(r.fcE2Psi, 1)} psi; governing FcE = ${roundTo(r.fcEGoverningPsi, 1)} psi (${r.governingAxis}); Fc* = ${roundTo(r.fcStarPsi, 1)} psi, alpha_c = ${roundTo(r.alphaC, 4)} → CP = ${roundTo(r.factors.CP, 4)}; F'c = ${roundTo(r.fcPrimePsi, 1)} psi, P_cap = ${roundTo(r.axialCapacityKips, loadDigits)} kip`,
      cite: [CITE_CP],
    },
    {
      label: "Axial & bending stresses",
      detail: `P = ${roundTo(r.pKips, loadDigits)} kip → fc = ${roundTo(r.fcStressPsi, 1)} psi (fc/F'c = ${roundTo(r.axialUtilization, axialDigits)}); Mx,tot = ${roundTo(r.mxTotalKipFt, 2)} kip·ft → fb1 = ${roundTo(r.fb1StressPsi, 1)} psi${r.fb1PrimePsi !== null ? ` vs F'b1 = ${roundTo(r.fb1PrimePsi, 1)} psi (CL = ${roundTo(r.factors.CL, 4)})` : ""}; My,tot = ${roundTo(r.myTotalKipFt, 2)} kip·ft → fb2 = ${roundTo(r.fb2StressPsi, 1)} psi${r.fb2PrimePsi !== null ? ` vs F'b2 = ${roundTo(r.fb2PrimePsi, 1)} psi` : ""}`,
      cite: [CITE_SECTION, CITE_CL],
    },
    {
      label: "Combined interaction (Eq. 3.9-3)",
      detail: r.combinedDcr !== null
        ? `1 - fc/FcE1 = ${roundTo(r.magnificationDenom1, 4)}${r.isBiaxial ? `, 1 - fc/FcE2 - (fb1/FbE)^2 = ${roundTo(r.magnificationDenom2, 4)}` : ""}; DCR = ${roundTo(r.combinedDcr, timberColumnRatioDigits(r.combinedDcr))} ${r.combinedOk ? "<= 1.000 (OK)" : "> 1.000 (FAIL)"}`
        : `Buckling or lateral instability (1 - fc/FcE1 = ${roundTo(r.magnificationDenom1, 4)}, 1 - fc/FcE2 - (fb1/FbE)^2 = ${roundTo(r.magnificationDenom2, 4)}): Eq. 3.9-3 magnification unstable (FAIL)`,
      cite: [CITE_COMBINED],
    },
  ];

  const issues: CalcIssueRow[] = [];
  if (!r.slendernessOk) {
    issues.push({
      severity: "error",
      message: `Slenderness limit FAIL (AWC NDS-2024 §3.7.1.4): max(le1/d1 = ${roundTo(r.slendernessX, 2)}, le2/d2 = ${roundTo(r.slendernessY, 2)}) = ${roundTo(r.maxSlenderness, 2)} exceeds the maximum permitted slenderness ratio of 50.`,
      cite: [CITE_SLENDERNESS],
    });
  }
  if (!r.rbOk && r.rb !== null) {
    issues.push({
      severity: "error",
      message: `Beam slenderness limit FAIL (AWC NDS-2024 §3.3.3.7): RB = ${roundTo(r.rb, 2)} exceeds 50 under strong-axis bending.`,
      cite: [CITE_CL],
    });
  }
  if (!r.eulerBucklingOk) {
    issues.push({
      severity: "error",
      message: `Column stability FAIL (AWC NDS-2024 §3.9.2): a buckling denominator is not positive. Applied compression = ${roundTo(r.fcStressPsi, 1)} psi (FcE1 = ${roundTo(r.fcE1Psi, 1)} psi, FcE2 = ${roundTo(r.fcE2Psi, 1)} psi, denom1 = ${roundTo(r.magnificationDenom1, 3)}, denom2 = ${roundTo(r.magnificationDenom2, 3)}).`,
      cite: [CITE_COMBINED, CITE_CP],
    });
  }
  if (!r.axialOk) {
    issues.push({
      severity: "error",
      message: `Axial compression FAIL (AWC NDS-2024 §3.7.1): P = ${roundTo(r.pKips, loadDigits)} kip (fc = ${roundTo(r.fcStressPsi, 1)} psi) exceeds P_cap = ${roundTo(r.axialCapacityKips, loadDigits)} kip (F'c = ${roundTo(r.fcPrimePsi, 1)} psi; fc/F'c = ${roundTo(r.axialUtilization, axialDigits)}).`,
      cite: [CITE_SECTION, CITE_CP],
    });
  }
  if (r.hasBending && r.combinedDcr !== null && !r.combinedOk) {
    issues.push({
      severity: "error",
      message: `Combined axial + bending interaction FAIL (AWC NDS-2024 Eq. 3.9-3): DCR = ${roundTo(r.combinedDcr, timberColumnRatioDigits(r.combinedDcr))} exceeds 1.000.`,
      cite: [CITE_COMBINED],
    });
  }
  if (r.memberType === "scl" && i.wet_service) {
    issues.push({
      severity: "warning",
      message: "Structural composite lumber (SCL) in wet service requires manufacturer approval per AWC NDS-2024 §8.1.4; confirm wet-service factors against the product evaluation report.",
      cite: [CITE_TABLE_831],
    });
  }
  if (r.bearingPerpAdvisory === "exceeds_fc_perp" && r.fcPerpPrimePsi !== null && r.bearingPerpRatio !== null) {
    issues.push({
      severity: "warning",
      message: `Bearing-perpendicular advisory (AWC NDS-2024 §3.10.2): column end stress fc = ${roundTo(r.fcStressPsi, 1)} psi exceeds same-species F'c-perp = ${roundTo(r.fcPerpPrimePsi, 1)} psi (ratio ${roundTo(r.bearingPerpRatio, 2)}). Verify end bearing plate, steel post base/cap, or higher-bearing support.`,
      cite: [CITE_BEARING],
    });
  } else if (r.bearingPerpAdvisory === "ok" && r.fcPerpPrimePsi !== null) {
    issues.push({
      severity: "info",
      message: `Bearing-perpendicular advisory (AWC NDS-2024 §3.10.2): column end stress fc = ${roundTo(r.fcStressPsi, 1)} psi is within same-species F'c-perp = ${roundTo(r.fcPerpPrimePsi, 1)} psi.`,
      cite: [CITE_BEARING],
    });
  }
  issues.push({ severity: "info", message: NDS_TIMBER_COLUMN_SCOPE_NOTE, cite: [CITE_CP, CITE_COMBINED] });
  issues.push({ severity: "info", message: NDS_TIMBER_COLUMN_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

export const NDS_TIMBER_COLUMN_EXAMPLE: NdsTimberColumnInput = {
  mark: "TC-1",
  design_basis: "ASD",
  member_type: "sawn_lumber", Fc_psi: 1500, E_min_psi: 620_000, Fc_perp_psi: 625,
  design_value_source: "Synthetic hand-check inputs for a solid timber",
  b_in: 5.5,
  d_in: 5.5,
  lx_ft: 10,
  ly_ft: 10,
  kx: 1.0,
  ky: 1.0,
  P_kips: 25,
  CD: 1.15,
};

export const NDS_TIMBER_COLUMN_CALC = defineCalc({
  id: NDS_TIMBER_COLUMN_CALC_ID,
  version: NDS_TIMBER_COLUMN_CALC_VERSION,
  domain: "struct",
  title: "AWC NDS-2024 column check for a stated axial force and moments",
  summary:
    "Sawn lumber, glulam, and structural composite lumber (SCL) column stability factor CP (AWC NDS-2024 §3.7, Eq. 3.7-1), dual-axis slenderness le/d <= 50 (§3.7.1.4), and combined axial compression + biaxial bending interaction (§3.9.2, Eq. 3.9-3) for ASD and LRFD (Appendix N), with built-in NDS-2024 species/grade presets and custom reference values.",
  codeFamily: null,
  needsModel: false,
  input: ndsTimberColumnInputSchema,
  example: NDS_TIMBER_COLUMN_EXAMPLE,
  references: NDS_TIMBER_COLUMN_REFERENCES,
  run: (input) => runNdsTimberColumn(input),
});
