// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `civil.weirOrificeSpillway` and `civil.weirOrificeSpillwayBlock`:
 * USBR Design of Small Dams / FHWA HDS-4 / FHWA HEC-22 hydraulic weir,
 * orifice, and multi-stage outlet spillway rating curve calculator and live
 * calculation sheet block helper.
 *
 * Keeps `@permitzip/bim-script` strictly free of Civil pack imports by
 * invoking the registered `civil.weir_orifice_spillway` calc and emitting flat
 * sheet options compatible with `CALC_SHEET_POINT` (`civil.weir_orifice_spillway`).
 */

export const WEIR_ORIFICE_SPILLWAY_CALC_ID = "civil.weir_orifice_spillway" as const;

export type CivilWeirOrificeStageType =
  | "sharp_crested_rect"
  | "broad_crested"
  | "v_notch"
  | "cipolletti"
  | "ogee_spillway"
  | "orifice_circular"
  | "orifice_rect";

const VALID_STAGE_TYPES = new Set<string>([
  "sharp_crested_rect",
  "broad_crested",
  "v_notch",
  "cipolletti",
  "ogee_spillway",
  "orifice_circular",
  "orifice_rect",
]);

/** One outlet stage (weir or orifice) on a multi-stage riser, dam, or detention basin. */
export interface CivilWeirOrificeStageSpec {
  /** Unique stage identifier (e.g. `"low-orifice"`, `"main-weir"`). */
  readonly id: string;
  /** Optional display label for schedules and sheet tables. */
  readonly label?: string;
  /** Hydraulic element type. */
  readonly type: CivilWeirOrificeStageType;
  /** Weir crest or orifice invert elevation: length `Measure` (e.g. `units.ft(100)`) or finite number in ft. */
  readonly invertEl: Measure | number;
  /** Linear weir crest length L (required for rectangular, broad-crested, Cipolletti, and ogee weirs): `Measure` or ft. */
  readonly crestLength?: Measure | number;
  /** Weir discharge coefficient Cw (defaults: 3.33 sharp_crested_rect, 2.85 broad_crested, 3.367 cipolletti). */
  readonly cw?: number;
  /** Number of Francis end contractions (0, 1, or 2; default 0) for `sharp_crested_rect`. */
  readonly nContractions?: 0 | 1 | 2;
  /** V-notch apex angle in degrees (default 90) for `v_notch`. */
  readonly notchAngleDeg?: number;
  /** V-notch discharge coefficient Cv in Q = Cv·tan(θ/2)·H^2.5 (default 2.50). */
  readonly cv?: number;
  /** USBR ogee crest discharge coefficient Co at design head Hd (default 3.90). */
  readonly co?: number;
  /** USBR ogee design head Hd (`Measure` or ft); enables head-ratio adjustment C = Co·(H/Hd)^0.12. */
  readonly designHead?: Measure | number;
  /** Circular orifice diameter D (`Measure`, e.g. `units.in(12)`, or ft; required for `orifice_circular`). */
  readonly diameter?: Measure | number;
  /** Rectangular orifice width W (`Measure` or ft; required for `orifice_rect`). */
  readonly width?: Measure | number;
  /** Rectangular orifice height H (`Measure` or ft; required for `orifice_rect`). */
  readonly height?: Measure | number;
  /** Orifice discharge coefficient Cd (default 0.60). */
  readonly cd?: number;
}

/** Inputs for `civil.weirOrificeSpillway` (USBR / FHWA HDS-4 / HEC-22 rating curve & freeboard check). */
export interface CivilWeirOrificeSpillwaySpec {
  /** Optional outlet structure or detention basin name. */
  readonly structureName?: string;
  /** Optional design storm / hydrology basis note. */
  readonly basis?: string;
  /** Design storm peak inflow Q_design in cfs (>= 0). */
  readonly designInflowCfs: number;
  /** Top of dam / embankment / berm elevation (`Measure` or ft). */
  readonly topOfDamEl: Measure | number;
  /** Required minimum freeboard below top of dam (`Measure` or ft; default 1.0 ft). */
  readonly minFreeboard?: Measure | number;
  /** Optional fixed design water surface elevation (`Measure` or ft). When omitted, bisection must balance inflow and outflow. Check designWseSolved before using the trial elevation. */
  readonly designWse?: Measure | number;
  /** Optional downstream tailwater elevation (`Measure` or ft) for Villemonte weir submergence & submerged orifice head. */
  readonly tailwaterEl?: Measure | number;
  /** Number of elevation points in the output rating curve from lowest invert to top of dam (2–50; default 8). */
  readonly ratingSteps?: number;
  /** 1 to 6 outlet stages on the riser, dam, or basin. */
  readonly stages: readonly CivilWeirOrificeStageSpec[];
}

/** Inputs for `civil.weirOrificeSpillwayBlock`: same as `CivilWeirOrificeSpillwaySpec` plus optional sheet `mark`. */
export interface CivilWeirOrificeSpillwayBlockSpec extends CivilWeirOrificeSpillwaySpec {
  /** Optional short structure mark appended to the sheet block title (e.g. `"OS-1"`). */
  readonly mark?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface CivilWeirOrificeSpillwayBlock {
  readonly template: "civil.weir_orifice_spillway";
  readonly options: Readonly<Record<string, string | number>>;
}

const SPEC_OPTIONS = knownOptionKeys<CivilWeirOrificeSpillwaySpec>({
  structureName: true,
  basis: true,
  designInflowCfs: true,
  topOfDamEl: true,
  minFreeboard: true,
  designWse: true,
  tailwaterEl: true,
  ratingSteps: true,
  stages: true,
});

const BLOCK_OPTIONS = knownOptionKeys<CivilWeirOrificeSpillwayBlockSpec>({
  structureName: true,
  basis: true,
  designInflowCfs: true,
  topOfDamEl: true,
  minFreeboard: true,
  designWse: true,
  tailwaterEl: true,
  ratingSteps: true,
  stages: true,
  mark: true,
});

const STAGE_OPTIONS = knownOptionKeys<CivilWeirOrificeStageSpec>({
  id: true,
  label: true,
  type: true,
  invertEl: true,
  crestLength: true,
  cw: true,
  nContractions: true,
  notchAngleDeg: true,
  cv: true,
  co: true,
  designHead: true,
  diameter: true,
  width: true,
  height: true,
  cd: true,
});

function lengthFt(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in ft.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.ft(10)) or a finite number in ft.`);
  }
  return Math.round(measureIn(value, "ft") * 1e6) / 1e6;
}

interface WireStage {
  readonly id: string;
  readonly label?: string;
  readonly type: CivilWeirOrificeStageType;
  readonly invert_el_ft: number;
  readonly crest_length_ft?: number;
  readonly cw?: number;
  readonly n_contractions?: 0 | 1 | 2;
  readonly notch_angle_deg?: number;
  readonly cv?: number;
  readonly co?: number;
  readonly design_head_ft?: number;
  readonly diameter_ft?: number;
  readonly width_ft?: number;
  readonly height_ft?: number;
  readonly cd?: number;
}

interface WireInputs {
  readonly structure_name?: string;
  readonly basis?: string;
  readonly design_inflow_cfs: number;
  readonly top_of_dam_el_ft: number;
  readonly min_freeboard_ft?: number;
  readonly design_wse_ft?: number;
  readonly tailwater_el_ft?: number;
  readonly rating_steps?: number;
  readonly stages: readonly WireStage[];
}

function normalizeWireInputs(spec: CivilWeirOrificeSpillwaySpec, helper: string): WireInputs {
  if (!isReadonlyArray(spec.stages) || spec.stages.length === 0) {
    throw new ScriptRunError(`${helper}: stages must be a non-empty array of 1–6 outlet stages.`);
  }
  if (spec.stages.length > 6) {
    throw new ScriptRunError(`${helper}: at most 6 outlet stages are supported (got ${spec.stages.length}).`);
  }
  const stages: WireStage[] = spec.stages.map((stage: CivilWeirOrificeStageSpec, idx): WireStage => {
    assertKnownOptions(stage, STAGE_OPTIONS, `${helper}.stages[${idx}]`);
    return {
      id: stage.id,
      ...(stage.label !== undefined ? { label: stage.label } : {}),
      type: stage.type,
      invert_el_ft: lengthFt(stage.invertEl, `stages[${idx}].invertEl`, helper),
      ...(stage.crestLength !== undefined ? { crest_length_ft: lengthFt(stage.crestLength, `stages[${idx}].crestLength`, helper) } : {}),
      ...(stage.cw !== undefined ? { cw: stage.cw } : {}),
      ...(stage.nContractions !== undefined ? { n_contractions: stage.nContractions } : {}),
      ...(stage.notchAngleDeg !== undefined ? { notch_angle_deg: stage.notchAngleDeg } : {}),
      ...(stage.cv !== undefined ? { cv: stage.cv } : {}),
      ...(stage.co !== undefined ? { co: stage.co } : {}),
      ...(stage.designHead !== undefined ? { design_head_ft: lengthFt(stage.designHead, `stages[${idx}].designHead`, helper) } : {}),
      ...(stage.diameter !== undefined ? { diameter_ft: lengthFt(stage.diameter, `stages[${idx}].diameter`, helper) } : {}),
      ...(stage.width !== undefined ? { width_ft: lengthFt(stage.width, `stages[${idx}].width`, helper) } : {}),
      ...(stage.height !== undefined ? { height_ft: lengthFt(stage.height, `stages[${idx}].height`, helper) } : {}),
      ...(stage.cd !== undefined ? { cd: stage.cd } : {}),
    };
  });

  return {
    ...(spec.structureName !== undefined ? { structure_name: spec.structureName } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    design_inflow_cfs: spec.designInflowCfs,
    top_of_dam_el_ft: lengthFt(spec.topOfDamEl, "topOfDamEl", helper),
    ...(spec.minFreeboard !== undefined ? { min_freeboard_ft: lengthFt(spec.minFreeboard, "minFreeboard", helper) } : {}),
    ...(spec.designWse !== undefined ? { design_wse_ft: lengthFt(spec.designWse, "designWse", helper) } : {}),
    ...(spec.tailwaterEl !== undefined ? { tailwater_el_ft: lengthFt(spec.tailwaterEl, "tailwaterEl", helper) } : {}),
    ...(spec.ratingSteps !== undefined ? { rating_steps: spec.ratingSteps } : {}),
    stages,
  };
}

function validateBlockWireInputs(wire: WireInputs, helper: string): void {
  if (!Number.isFinite(wire.design_inflow_cfs) || wire.design_inflow_cfs < 0) {
    throw new ScriptRunError(`${helper}: designInflowCfs must be a finite number >= 0.`);
  }
  if (wire.min_freeboard_ft !== undefined && (!Number.isFinite(wire.min_freeboard_ft) || wire.min_freeboard_ft < 0)) {
    throw new ScriptRunError(`${helper}: minFreeboard must be >= 0 ft.`);
  }
  if (
    wire.rating_steps !== undefined &&
    (!Number.isInteger(wire.rating_steps) || wire.rating_steps < 2 || wire.rating_steps > 50)
  ) {
    throw new ScriptRunError(`${helper}: ratingSteps must be an integer between 2 and 50.`);
  }
  const seen = new Set<string>();
  for (let i = 0; i < wire.stages.length; i++) {
    const s = wire.stages[i];
    if (!s) continue;
    if (typeof s.id !== "string" || s.id.trim().length === 0) {
      throw new ScriptRunError(`${helper}: stages[${i}].id must be a non-empty string.`);
    }
    if (seen.has(s.id)) {
      throw new ScriptRunError(`${helper}: duplicate stage id "${s.id}".`);
    }
    seen.add(s.id);
    if (!VALID_STAGE_TYPES.has(s.type)) {
      throw new ScriptRunError(`${helper}: stages[${i}].type "${String(s.type)}" is not a supported outlet stage type.`);
    }
    if (s.invert_el_ft >= wire.top_of_dam_el_ft) {
      throw new ScriptRunError(`${helper}: stages[${i}].invertEl (${s.invert_el_ft} ft) must be below topOfDamEl (${wire.top_of_dam_el_ft} ft).`);
    }
    if (
      (s.type === "sharp_crested_rect" || s.type === "broad_crested" || s.type === "cipolletti" || s.type === "ogee_spillway") &&
      (s.crest_length_ft === undefined || !Number.isFinite(s.crest_length_ft) || s.crest_length_ft <= 0)
    ) {
      throw new ScriptRunError(`${helper}: stages[${i}] (${s.type}) requires positive crestLength.`);
    }
    if (
      s.type === "orifice_circular" &&
      (s.diameter_ft === undefined || !Number.isFinite(s.diameter_ft) || s.diameter_ft <= 0)
    ) {
      throw new ScriptRunError(`${helper}: stages[${i}] (orifice_circular) requires positive diameter.`);
    }
    if (
      s.type === "orifice_rect" &&
      (s.width_ft === undefined || !Number.isFinite(s.width_ft) || s.width_ft <= 0 || s.height_ft === undefined || !Number.isFinite(s.height_ft) || s.height_ft <= 0)
    ) {
      throw new ScriptRunError(`${helper}: stages[${i}] (orifice_rect) requires positive width and height.`);
    }
    if (s.notch_angle_deg !== undefined && (!Number.isFinite(s.notch_angle_deg) || s.notch_angle_deg <= 0 || s.notch_angle_deg >= 180)) {
      throw new ScriptRunError(`${helper}: stages[${i}].notchAngleDeg must be between 0 and 180 degrees.`);
    }
  }
}

/**
 * `civil.weirOrificeSpillway`: runs `civil.weir_orifice_spillway` (USBR Design
 * of Small Dams / FHWA HDS-4 / HEC-22 hydraulic weir, orifice, and multi-stage
 * outlet spillway rating curve and freeboard check). Edits nothing.
 */
export function weirOrificeSpillway(ctx: ScriptContext, spec: CivilWeirOrificeSpillwaySpec): RunResult {
  const helper = "civil.weirOrificeSpillway";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const inputs = normalizeWireInputs(spec, helper);
  return ctx.calc({
    calc: WEIR_ORIFICE_SPILLWAY_CALC_ID,
    inputs,
  });
}

/**
 * `civil.weirOrificeSpillwayBlock`: builds a live calculation sheet block
 * payload (`{ template: "civil.weir_orifice_spillway", options }`) for
 * `documents.placeCalcBlock`, chunking `stages_json` automatically when over
 * `CALC_OPTION_LENGTH`.
 */
export function weirOrificeSpillwayBlock(spec: CivilWeirOrificeSpillwayBlockSpec): CivilWeirOrificeSpillwayBlock {
  const helper = "civil.weirOrificeSpillwayBlock";
  assertKnownOptions(spec, BLOCK_OPTIONS, helper);
  const wire = normalizeWireInputs(spec, helper);
  validateBlockWireInputs(wire, helper);
  const options: Record<string, string | number> = {
    design_inflow_cfs: wire.design_inflow_cfs,
    top_of_dam_el_ft: wire.top_of_dam_el_ft,
    ...(wire.structure_name !== undefined ? { structure_name: wire.structure_name } : {}),
    ...(wire.basis !== undefined ? { basis: wire.basis } : {}),
    ...(wire.min_freeboard_ft !== undefined ? { min_freeboard_ft: wire.min_freeboard_ft } : {}),
    ...(wire.design_wse_ft !== undefined ? { design_wse_ft: wire.design_wse_ft } : {}),
    ...(wire.tailwater_el_ft !== undefined ? { tailwater_el_ft: wire.tailwater_el_ft } : {}),
    ...(wire.rating_steps !== undefined ? { rating_steps: wire.rating_steps } : {}),
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
  };
  const encoded = JSON.stringify(wire.stages);
  if (encoded.length <= CALC_OPTION_LENGTH) options.stages_json = encoded;
  else Object.assign(options, optionPieces("stages_json_", encoded));
  return { template: WEIR_ORIFICE_SPILLWAY_CALC_ID, options };
}
