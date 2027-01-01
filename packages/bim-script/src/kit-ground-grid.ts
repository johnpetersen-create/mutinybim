// SPDX-License-Identifier: Apache-2.0
import {
  GROUND_GRID_IEEE80_CALC_ID,
  GROUND_GRID_IEEE80_SHEET_ID,
  groundGridIeee80SheetOptions,
  type GroundGridBodyWeight,
  type GroundGridConductorMaterial,
  type GroundGridIeee80Result,
  type GroundGridStatus,
} from "@permitzip/bim-pack-electrical";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type {
  GroundGridBodyWeight,
  GroundGridConductorMaterial,
  GroundGridIeee80Result,
  GroundGridStatus,
};

export interface GroundGridIeee80Spec {
  readonly mark?: string;
  readonly lx_m: number;
  readonly ly_m: number;
  readonly d_m: number;
  readonly h_m: number;
  readonly n_rods?: number;
  readonly lr_m?: number;
  readonly rho_ohm_m: number;
  readonly rho_s_ohm_m?: number;
  readonly hs_m?: number;
  readonly if_a: number;
  readonly sf?: number;
  readonly df?: number;
  readonly xr_ratio?: number;
  readonly freq_hz?: 50 | 60;
  readonly tf_s: number;
  readonly cp?: number;
  readonly body_weight?: GroundGridBodyWeight;
  readonly conductor_material?: GroundGridConductorMaterial;
  readonly d_cond_mm?: number;
  readonly cond_area_mm2?: number;
  readonly ta_c?: number;
}

export interface GroundGridIeee80CheckResult {
  readonly calc: "electrical.ground_grid_ieee80";
  readonly status: GroundGridStatus;
  readonly detail: GroundGridIeee80Result;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface GroundGridIeee80BlockResult {
  readonly template: "electrical.ground_grid_ieee80";
  readonly options: Readonly<Record<string, string | number>>;
}

const ALLOWED_OPTIONS = knownOptionKeys<GroundGridIeee80Spec>({
  mark: true,
  lx_m: true,
  ly_m: true,
  d_m: true,
  h_m: true,
  n_rods: true,
  lr_m: true,
  rho_ohm_m: true,
  rho_s_ohm_m: true,
  hs_m: true,
  if_a: true,
  sf: true,
  df: true,
  xr_ratio: true,
  freq_hz: true,
  tf_s: true,
  cp: true,
  body_weight: true,
  conductor_material: true,
  d_cond_mm: true,
  cond_area_mm2: true,
  ta_c: true,
});

/**
 * Evaluate an AC substation or commercial grounding grid per IEEE Std 80-2013
 * (`electrical.ground_grid_ieee80`): surface layer derating Cs (Eq. 27),
 * tolerable touch/step voltages (Eq. 29-34), Onderdonk conductor thermal sizing
 * (Eq. 37 / Table 1), Sverak grid resistance Rg (Eq. 57), ground potential rise
 * (GPR), and mesh/step voltages Em and Es (Section 16.5, Eq. 85-97). Read-only.
 */
function groundGridIeee80(ctx: ScriptContext, spec: GroundGridIeee80Spec): GroundGridIeee80CheckResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "electrical.groundGridIeee80");
  const calculation = ctx.calc({ calc: GROUND_GRID_IEEE80_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`electrical.ground_grid_ieee80 did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as GroundGridIeee80Result;
  return { calc: GROUND_GRID_IEEE80_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `electrical.ground_grid_ieee80` calculation sheet block spec
 * (`{ template, options }`) ready to pass directly into
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
 */
function groundGridIeee80Block(spec: GroundGridIeee80Spec): GroundGridIeee80BlockResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "electrical.groundGridIeee80Block");
  const built = groundGridIeee80SheetOptions(spec);
  if ("refused" in built) throw new ScriptRunError(`electrical.groundGridIeee80Block: ${built.refused}`);
  return { template: GROUND_GRID_IEEE80_SHEET_ID, options: built.options };
}

export const groundGrid = Object.freeze({ groundGridIeee80, groundGridIeee80Block });
