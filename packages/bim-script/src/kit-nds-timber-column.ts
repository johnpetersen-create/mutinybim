// SPDX-License-Identifier: Apache-2.0
import {
  NDS_TIMBER_COLUMN_CALC_ID,
  NDS_TIMBER_COLUMN_SHEET_ID,
  ndsTimberColumnSheetOptions,
  type NdsTimberColumnBearingAdvisory,
  type NdsTimberColumnDesignBasis,
  type NdsTimberColumnGoverningAxis,
  type NdsTimberColumnMemberType,
  type NdsTimberColumnPresetId,
  type NdsTimberColumnResult,
  type NdsTimberColumnStatus,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type {
  NdsTimberColumnBearingAdvisory,
  NdsTimberColumnDesignBasis,
  NdsTimberColumnGoverningAxis,
  NdsTimberColumnMemberType,
  NdsTimberColumnPresetId,
  NdsTimberColumnResult,
  NdsTimberColumnStatus,
};

export interface NdsTimberColumnCheckSpec {
  readonly mark?: string;
  readonly design_basis?: NdsTimberColumnDesignBasis;
  readonly member_type?: NdsTimberColumnMemberType;
  readonly preset?: NdsTimberColumnPresetId;
  readonly Fc_psi?: number;
  readonly Fb_psi?: number;
  readonly Fb2_psi?: number;
  readonly E_min_psi?: number;
  readonly E_min_y_psi?: number;
  readonly Fv_psi?: number;
  readonly Fc_perp_psi?: number;
  readonly design_value_source?: string;
  readonly b_in: number;
  readonly d_in: number;
  readonly lx_ft: number;
  readonly ly_ft?: number;
  readonly kx?: number;
  readonly ky?: number;
  readonly lu_ft?: number;
  readonly compression_edge_braced?: boolean;
  readonly P_kips: number;
  readonly Mx_kip_ft?: number;
  readonly My_kip_ft?: number;
  readonly ex_in?: number;
  readonly ey_in?: number;
  readonly CD?: number;
  readonly lambda?: number;
  readonly wet_service?: boolean;
  readonly CM?: number;
  readonly Ct?: number;
  readonly Ci?: number;
  readonly CF?: number;
  readonly CV?: number;
  readonly southern_pine?: boolean;
}

export interface NdsTimberColumnBlockSpec extends NdsTimberColumnCheckSpec {
  readonly title?: string;
}

export interface NdsTimberColumnCheckResult {
  readonly calc: "struct.nds_timber_column";
  readonly status: NdsTimberColumnStatus;
  readonly detail: NdsTimberColumnResult;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface NdsTimberColumnBlockResult {
  readonly template: "struct.nds_timber_column";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

const NDS_TIMBER_COLUMN_SPEC_KEYS = knownOptionKeys<NdsTimberColumnCheckSpec>({
  mark: true,
  design_basis: true,
  member_type: true,
  preset: true,
  Fc_psi: true,
  Fb_psi: true,
  Fb2_psi: true,
  E_min_psi: true,
  E_min_y_psi: true,
  Fv_psi: true,
  Fc_perp_psi: true,
  design_value_source: true,
  b_in: true,
  d_in: true,
  lx_ft: true,
  ly_ft: true,
  kx: true,
  ky: true,
  lu_ft: true,
  compression_edge_braced: true,
  P_kips: true,
  Mx_kip_ft: true,
  My_kip_ft: true,
  ex_in: true,
  ey_in: true,
  CD: true,
  lambda: true,
  wet_service: true,
  CM: true,
  Ct: true,
  Ci: true,
  CF: true,
  CV: true,
  southern_pine: true,
});

const NDS_TIMBER_COLUMN_BLOCK_KEYS = knownOptionKeys<NdsTimberColumnBlockSpec>({
  mark: true,
  design_basis: true,
  member_type: true,
  preset: true,
  Fc_psi: true,
  Fb_psi: true,
  Fb2_psi: true,
  E_min_psi: true,
  E_min_y_psi: true,
  Fv_psi: true,
  Fc_perp_psi: true,
  design_value_source: true,
  b_in: true,
  d_in: true,
  lx_ft: true,
  ly_ft: true,
  kx: true,
  ky: true,
  lu_ft: true,
  compression_edge_braced: true,
  P_kips: true,
  Mx_kip_ft: true,
  My_kip_ft: true,
  ex_in: true,
  ey_in: true,
  CD: true,
  lambda: true,
  wet_service: true,
  CM: true,
  Ct: true,
  Ci: true,
  CF: true,
  CV: true,
  southern_pine: true,
  title: true,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Check a sawn lumber, glulam, or structural composite lumber (SCL) column
 * per AWC NDS-2024 §3.7 (slenderness le/d <= 50, column stability factor CP
 * Eq. 3.7-1) and §3.9.2 (combined axial compression + biaxial bending
 * interaction Eq. 3.9-3) for ASD or LRFD (Appendix N). Read-only.
 */
function ndsTimberColumnCheck(ctx: ScriptContext, spec: NdsTimberColumnCheckSpec): NdsTimberColumnCheckResult {
  if (!isRecord(spec)) throw new ScriptRunError("structural.ndsTimberColumnCheck requires a specification object.");
  assertKnownOptions(spec, NDS_TIMBER_COLUMN_SPEC_KEYS, "structural.ndsTimberColumnCheck");
  const calculation = ctx.calc({ calc: NDS_TIMBER_COLUMN_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`struct.nds_timber_column did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as NdsTimberColumnResult;
  return { calc: NDS_TIMBER_COLUMN_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `struct.nds_timber_column` calculation sheet block spec
 * (`{ template, title, options }`) ready to pass directly into
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { title: block.title, options: block.options })`.
 */
function ndsTimberColumnBlock(spec: NdsTimberColumnBlockSpec): NdsTimberColumnBlockResult {
  if (!isRecord(spec)) throw new ScriptRunError("structural.ndsTimberColumnBlock requires a specification object.");
  assertKnownOptions(spec, NDS_TIMBER_COLUMN_BLOCK_KEYS, "structural.ndsTimberColumnBlock");
  const { title, ...rawInputs } = spec;
  const built = ndsTimberColumnSheetOptions(rawInputs);
  if ("refused" in built) throw new ScriptRunError(`structural.ndsTimberColumnBlock: ${built.refused}`);
  const cleanMark = typeof rawInputs.mark === "string" && rawInputs.mark.trim() ? rawInputs.mark.trim() : undefined;
  const resolvedTitle =
    typeof title === "string" && title.trim()
      ? title.trim()
      : cleanMark
        ? `NDS-2024 TIMBER COLUMN CHECK — ${cleanMark.toUpperCase()}`
        : "NDS-2024 TIMBER COLUMN BUCKLING & COMBINED BENDING";
  return { template: NDS_TIMBER_COLUMN_SHEET_ID, title: resolvedTitle, options: built.options };
}

export const ndsTimberColumn = Object.freeze({ ndsTimberColumnCheck, ndsTimberColumnBlock });
