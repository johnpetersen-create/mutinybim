// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { lengthOptionIn } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `civil.sheetPileWall` and `civil.sheetPileWallBlock`:
 * USACE EM 1110-2-2504 / USS Steel Sheet Piling Design Manual cantilever &
 * anchored (free-earth support) steel sheet pile wall embedment, bending
 * moment, section modulus, tieback force, and hydraulic piping calculator
 * and live calculation sheet block helper.
 *
 * Strictly pack-decoupled: invokes registered calc `civil.sheet_pile_wall` via
 * `ctx.calc` and emits flat `CalcBlockSpec` options compatible with
 * `CALC_SHEET_POINT` (`civil.sheet_pile_wall`).
 */

export const SHEET_PILE_WALL_CALC_ID = "civil.sheet_pile_wall" as const;

export type CivilSheetPileWallType = "cantilever" | "anchored_free_earth";

export type CivilSheetPileSection = "PZ22" | "PZ27" | "PZ35" | "PZ40" | "PZC13" | "PZC18" | "PZC26";

/** Inputs for `civil.sheetPileWall` (USACE EM 1110-2-2504 / USS Sheet Piling Manual). */
export interface CivilSheetPileWallSpec {
  /** Structural wall system: `"cantilever"` or `"anchored_free_earth"`. */
  readonly wallType: CivilSheetPileWallType;
  /** Retained soil height H from top of wall to dredge line: a length `Measure` (e.g. `units.ft(12)`) or number in ft. */
  readonly retainedHeight: Measure | number;
  /** Tieback/strut anchor depth below top of wall (required for `"anchored_free_earth"`): a length `Measure` or number in ft. */
  readonly anchorDepth?: Measure | number;
  /** Groundwater table depth behind wall from top of wall (omit for dry soil): a length `Measure` or number in ft. */
  readonly waterTableDepth?: Measure | number;
  /** Water level depth on dredge side from top of wall (defaults to `waterTableDepth` when set): a length `Measure` or number in ft. */
  readonly dredgeWaterDepth?: Measure | number;
  /** Uniform surface surcharge behind wall (psf, default `0`). */
  readonly surchargePsf?: number;
  /** Moist soil unit weight above groundwater (pcf, default `120`). */
  readonly soilUnitWeightPcf?: number;
  /** Saturated soil unit weight below groundwater (pcf, default `125` or `soilUnitWeightPcf` if higher). */
  readonly saturatedUnitWeightPcf?: number;
  /** Effective internal friction angle phi' (deg, 10–45). */
  readonly frictionAngleDeg: number;
  /** Effective soil cohesion c' (psf, default `0` for granular soil). */
  readonly cohesionPsf?: number;
  /** Wall-soil friction angle delta (deg, default `0` for Rankine; `> 0` uses Coulomb). */
  readonly wallFrictionDeg?: number;
  /** Factor of safety on passive earth pressure coefficient Kp (default `1.5`). */
  readonly passiveFs?: number;
  /** Conventional embedment depth increase over theoretical depth (%, default `30` cantilever, `20` anchored). */
  readonly embedmentIncreasePct?: number;
  /** Steel sheet pile yield strength Fy (ksi, default `50` for ASTM A572 Gr. 50). */
  readonly steelFyKsi?: number;
  /** Allowable bending stress ratio Fb / Fy (default `0.65` per USACE EM 1110-2-2504). */
  readonly allowableStressFactor?: number;
  /** Optional standard PZ/PZC sheet pile section to verify instead of auto-selecting. */
  readonly providedSection?: CivilSheetPileSection;
  /** Optional custom provided elastic section modulus Sx (in³/ft); mutually exclusive with `providedSection`. */
  readonly providedSxIn3PerFt?: number;
  /** Optional provided embedment depth below dredge line to check against required design embedment: a length `Measure` or number in ft. */
  readonly providedEmbedment?: Measure | number;
  /** Optional wall mark/designation for reporting (e.g. `"SPW-1"`). */
  readonly mark?: string;
  /** Optional geotechnical report or project basis note. */
  readonly basis?: string;
}

/** Inputs for `civil.sheetPileWallBlock`: same as `CivilSheetPileWallSpec`. */
export type CivilSheetPileWallBlockSpec = CivilSheetPileWallSpec;

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface CivilSheetPileWallBlock {
  readonly template: "civil.sheet_pile_wall";
  readonly options: Readonly<Record<string, string | number>>;
}

const VALID_SECTIONS = new Set<string>(["PZ22", "PZ27", "PZ35", "PZ40", "PZC13", "PZC18", "PZC26"]);

const SPEC_OPTIONS = knownOptionKeys<CivilSheetPileWallSpec>({
  wallType: true,
  retainedHeight: true,
  anchorDepth: true,
  waterTableDepth: true,
  dredgeWaterDepth: true,
  surchargePsf: true,
  soilUnitWeightPcf: true,
  saturatedUnitWeightPcf: true,
  frictionAngleDeg: true,
  cohesionPsf: true,
  wallFrictionDeg: true,
  passiveFs: true,
  embedmentIncreasePct: true,
  steelFyKsi: true,
  allowableStressFactor: true,
  providedSection: true,
  providedSxIn3PerFt: true,
  providedEmbedment: true,
  mark: true,
  basis: true,
});

function lengthFt(value: Measure | number, what: string, helper: string): number {
  const ft = lengthOptionIn(value, "ft", `${helper}: ${what}`);
  return Math.round(ft * 1e6) / 1e6;
}

function normalizeWireInputs(spec: CivilSheetPileWallSpec, helper: string): Record<string, string | number> {
  const out: Record<string, string | number> = {
    wall_type: spec.wallType,
    retained_height_ft: lengthFt(spec.retainedHeight, "retainedHeight", helper),
    friction_angle_deg: spec.frictionAngleDeg,
  };
  if (spec.anchorDepth !== undefined) out.anchor_depth_ft = lengthFt(spec.anchorDepth, "anchorDepth", helper);
  if (spec.waterTableDepth !== undefined) out.water_table_depth_ft = lengthFt(spec.waterTableDepth, "waterTableDepth", helper);
  if (spec.dredgeWaterDepth !== undefined) out.dredge_water_depth_ft = lengthFt(spec.dredgeWaterDepth, "dredgeWaterDepth", helper);
  if (spec.surchargePsf !== undefined) out.surcharge_psf = spec.surchargePsf;
  if (spec.soilUnitWeightPcf !== undefined) out.soil_unit_weight_pcf = spec.soilUnitWeightPcf;
  if (spec.saturatedUnitWeightPcf !== undefined) out.saturated_unit_weight_pcf = spec.saturatedUnitWeightPcf;
  if (spec.cohesionPsf !== undefined) out.cohesion_psf = spec.cohesionPsf;
  if (spec.wallFrictionDeg !== undefined) out.wall_friction_deg = spec.wallFrictionDeg;
  if (spec.passiveFs !== undefined) out.passive_fs = spec.passiveFs;
  if (spec.embedmentIncreasePct !== undefined) out.embedment_increase_pct = spec.embedmentIncreasePct;
  if (spec.steelFyKsi !== undefined) out.steel_fy_ksi = spec.steelFyKsi;
  if (spec.allowableStressFactor !== undefined) out.allowable_stress_factor = spec.allowableStressFactor;
  if (spec.providedSection !== undefined) out.provided_section = spec.providedSection;
  if (spec.providedSxIn3PerFt !== undefined) out.provided_sx_in3_per_ft = spec.providedSxIn3PerFt;
  if (spec.providedEmbedment !== undefined) out.provided_embedment_ft = lengthFt(spec.providedEmbedment, "providedEmbedment", helper);
  if (spec.mark !== undefined) out.mark = spec.mark;
  if (spec.basis !== undefined) out.basis = spec.basis;
  return out;
}

function validateBlockWireInputs(wire: Record<string, string | number>, helper: string): void {
  const wallType = wire.wall_type;
  if (wallType !== "cantilever" && wallType !== "anchored_free_earth") {
    throw new ScriptRunError(`${helper}: wallType must be "cantilever" or "anchored_free_earth".`);
  }
  const h = Number(wire.retained_height_ft);
  if (!Number.isFinite(h) || h <= 0 || h > 120) {
    throw new ScriptRunError(`${helper}: retainedHeight must be between 0 and 120 ft.`);
  }
  const phi = Number(wire.friction_angle_deg);
  if (!Number.isFinite(phi) || phi < 10 || phi > 45) {
    throw new ScriptRunError(`${helper}: frictionAngleDeg must be between 10 and 45 deg.`);
  }
  if (wallType === "anchored_free_earth") {
    if (wire.anchor_depth_ft === undefined) {
      throw new ScriptRunError(`${helper}: anchorDepth is required when wallType is "anchored_free_earth".`);
    }
    const l1 = Number(wire.anchor_depth_ft);
    if (!Number.isFinite(l1) || l1 <= 0 || l1 >= h) {
      throw new ScriptRunError(`${helper}: anchorDepth must be strictly between 0 and retainedHeight.`);
    }
  } else if (wire.anchor_depth_ft !== undefined) {
    throw new ScriptRunError(`${helper}: anchorDepth is only used when wallType is "anchored_free_earth".`);
  }
  if (wire.dredge_water_depth_ft !== undefined && wire.water_table_depth_ft === undefined) {
    throw new ScriptRunError(`${helper}: waterTableDepth is required when dredgeWaterDepth is provided.`);
  }
  if (wire.provided_section !== undefined) {
    if (typeof wire.provided_section !== "string" || !VALID_SECTIONS.has(wire.provided_section)) {
      throw new ScriptRunError(`${helper}: providedSection must be one of PZ22, PZ27, PZ35, PZ40, PZC13, PZC18, PZC26.`);
    }
    if (wire.provided_sx_in3_per_ft !== undefined) {
      throw new ScriptRunError(`${helper}: provide either providedSection or providedSxIn3PerFt, not both.`);
    }
  }
  const delta = wire.wall_friction_deg !== undefined ? Number(wire.wall_friction_deg) : 0;
  if (!Number.isFinite(delta) || delta < 0 || delta >= phi) {
    throw new ScriptRunError(`${helper}: wallFrictionDeg must be >= 0 and strictly less than frictionAngleDeg.`);
  }
}

/**
 * `civil.sheetPileWall`: runs `civil.sheet_pile_wall` (USACE EM 1110-2-2504 /
 * USS Steel Sheet Piling Design Manual cantilever & anchored free-earth support
 * embedment, bending moment, tieback anchor force, PZ/PZC section modulus, and
 * differential-water piping screening). Read-only.
 */
export function sheetPileWall(ctx: ScriptContext, spec: CivilSheetPileWallSpec): RunResult {
  const helper = "civil.sheetPileWall";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const inputs = normalizeWireInputs(spec, helper);
  return ctx.calc({
    calc: SHEET_PILE_WALL_CALC_ID,
    inputs,
  });
}

/**
 * `civil.sheetPileWallBlock`: builds a live calculation sheet block payload
 * (`{ template: "civil.sheet_pile_wall", options }`) for `documents.placeCalcBlock`.
 */
export function sheetPileWallBlock(spec: CivilSheetPileWallBlockSpec): CivilSheetPileWallBlock {
  const helper = "civil.sheetPileWallBlock";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const options = normalizeWireInputs(spec, helper);
  validateBlockWireInputs(options, helper);
  return { template: SHEET_PILE_WALL_CALC_ID, options };
}
