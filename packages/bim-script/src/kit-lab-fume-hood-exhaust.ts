// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `mechanical.labFumeHoodExhaust` and `mechanical.labFumeHoodExhaustBlock`:
 * ANSI/ASSP Z9.5 / NFPA 45 / ASHRAE Laboratory Design Guide / IMC §510
 * laboratory fume hood exhaust, VAV sash diversity, room negative
 * pressurization makeup air offset, hazardous exhaust header duct transport
 * velocity, rooftop exhaust stack exit velocity & Briggs momentum plume rise,
 * and exhaust fan power calculator and live sheet block helper.
 *
 * Keeps `@permitzip/bim-script` free of Mechanical pack imports by invoking
 * the registered `mech.lab_fume_hood_exhaust` calc and emitting flat sheet
 * options compatible with `CALC_SHEET_POINT` (`mech.lab_fume_hood_exhaust`).
 */

export const LAB_FUME_HOOD_EXHAUST_CALC_ID = "mech.lab_fume_hood_exhaust" as const;

export type LabHoodType =
  | "standard_vav"
  | "high_performance_low_flow"
  | "cav_bypass"
  | "walk_in";

export type LabRoomPressureMode =
  | "negative_standard"
  | "negative_containment"
  | "custom";

/** One group of identical chemical fume hoods inside a laboratory. */
export interface LabHoodGroupSpec {
  /** Optional group label (e.g. `"6 ft High-Performance VAV Hoods"`). */
  readonly label?: string;
  /** Fume hood airflow family (`standard_vav`, `high_performance_low_flow`, `cav_bypass`, or `walk_in`). */
  readonly hoodType: LabHoodType;
  /** Number of identical fume hoods in this group (integer >= 1). */
  readonly hoodCount: number;
  /** Nominal exterior fume hood width in feet (typical: 4, 5, 6, or 8 ft). */
  readonly nominalWidthFt: number;
  /** Explicit clear interior sash width in ft (default: `max(1, nominalWidthFt - 0.833)`). */
  readonly clearSashWidthFt?: number;
  /** Interior work-surface depth in ft for ANSI Z9.5 `25 cfm/ft²` minimum (default `2.5` bench / `3.5` walk-in). */
  readonly interiorDepthFt?: number;
  /** Design working sash opening height in inches (default `18` in bench / `28` in walk-in; `28` in full open). */
  readonly designSashHeightIn?: number;
  /** Minimum closed/bypass sash slot height in inches (default `2` in). */
  readonly minSashHeightIn?: number;
  /** Design sash face velocity in fpm (default `100` standard / `80` high-performance; ANSI Z9.5 band `60–120`, max `150`). */
  readonly faceVelocityFpm?: number;
}

/** Inputs for `mechanical.labFumeHoodExhaust` (ANSI/ASSP Z9.5 / NFPA 45 / ASHRAE Lab Guide / IMC §510). */
export interface LabFumeHoodExhaustSpec {
  /** Optional lab or exhaust system mark (e.g. `"LAB-1"`). */
  readonly mark?: string;
  /** Optional laboratory room or zone name. */
  readonly labName?: string;
  /** Optional design basis note. */
  readonly basis?: string;
  /** Array of fume hood groups (provide either `hoodGroups` or single-group shorthand fields). */
  readonly hoodGroups?: readonly LabHoodGroupSpec[];
  /** Single-group shorthand: hood airflow family. */
  readonly hoodType?: LabHoodType;
  /** Single-group shorthand: number of identical fume hoods. */
  readonly hoodCount?: number;
  /** Single-group shorthand: nominal exterior width in feet. */
  readonly nominalWidthFt?: number;
  /** Single-group shorthand: clear interior sash width in feet. */
  readonly clearSashWidthFt?: number;
  /** Single-group shorthand: interior work-surface depth in feet. */
  readonly interiorDepthFt?: number;
  /** Single-group shorthand: design working sash opening height in inches. */
  readonly designSashHeightIn?: number;
  /** Single-group shorthand: minimum closed/bypass sash slot height in inches. */
  readonly minSashHeightIn?: number;
  /** Single-group shorthand: design sash face velocity in fpm. */
  readonly faceVelocityFpm?: number;
  /** VAV simultaneous sash diversity factor (`0.10–1.00`; default `1.0` for CAV or `<= 2` hoods, `0.75` for multi-hood VAV). */
  readonly diversityFactor?: number;
  /** Auxiliary laboratory general exhaust in cfm (biosafety cabinets, snorkels, flammable storage; default `0`). */
  readonly auxGeneralExhaustCfm?: number;
  /** Laboratory net floor area in square feet (sf). */
  readonly labAreaSf: number;
  /** Laboratory ceiling height in feet (default `10` ft). */
  readonly ceilingHeightFt?: number;
  /** Minimum occupied room ventilation rate in ACH (default `6` ACH per ANSI/ASSP Z9.5). */
  readonly minOccupiedAch?: number;
  /** Minimum unoccupied setback ventilation rate in ACH (default `4` ACH per ANSI/ASSP Z9.5). */
  readonly minUnoccupiedAch?: number;
  /** Room negative pressurization mode (`negative_standard` -10%/-100 cfm, `negative_containment` -15%/-150 cfm, or `custom`). */
  readonly roomPressureMode?: LabRoomPressureMode;
  /** Minimum negative pressurization offset in cfm (default `100` standard / `150` containment). */
  readonly minMakeupOffsetCfm?: number;
  /** Custom percentage negative exhaust offset when `roomPressureMode` is `"custom"`. */
  readonly customOffsetPct?: number;
  /** Optional explicit conditioned supply makeup air in cfm to audit against negative offset; omitted auto-balances negative. */
  readonly suppliedMakeupCfm?: number;
  /** Explicit main exhaust header round duct diameter in inches (auto-sized for `targetDuctVelocityFpm` if omitted). */
  readonly headerDuctDiameterIn?: number;
  /** Target header duct transport velocity for auto-sizing in fpm (default `1800` fpm; IMC §510 minimum `1000` fpm). */
  readonly targetDuctVelocityFpm?: number;
  /** Rooftop exhaust stack height above adjacent roof line in feet (default `10` ft; ANSI Z9.5 / NFPA 45 min `10` ft). */
  readonly stackHeightAboveRoofFt?: number;
  /** Rooftop exhaust stack exit nozzle diameter in inches (auto-sized for `>= 3000` fpm if omitted). */
  readonly stackDiameterIn?: number;
  /** Ambient bypass dilution airflow in cfm inducted at a rooftop high-plume dilution fan (default `0`). */
  readonly bypassDilutionAirCfm?: number;
  /** Design roof crosswind speed in mph for Briggs momentum plume rise (default `10` mph = `880` fpm). */
  readonly designWindMph?: number;
  /** Exhaust fan total static pressure in in. w.c. for BHP sizing (default `4.0`). */
  readonly fanTotalStaticPressureInWc?: number;
  /** Exhaust fan total efficiency fraction (`0.20–0.95`; default `0.65`). */
  readonly fanEfficiency?: number;
  /** Optional winter indoor-to-outdoor delta-T in degF for makeup air heating load (MBH). */
  readonly heatingDeltaTF?: number;
  /** Optional summer outdoor-to-indoor sensible delta-T in degF for makeup air cooling load (tons). */
  readonly coolingDeltaTF?: number;
  /** Optional summer total enthalpy difference in Btu/lb for total (sensible + latent) makeup air cooling load (tons). */
  readonly coolingEnthalpyDeltaBtuLb?: number;
}

/** Inputs for `mechanical.labFumeHoodExhaustBlock`: same as `LabFumeHoodExhaustSpec` plus optional sheet block `title`. */
export interface LabFumeHoodExhaustBlockSpec extends LabFumeHoodExhaustSpec {
  /** Optional custom block heading shown on the drawing sheet. */
  readonly title?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface LabFumeHoodExhaustBlock {
  readonly template: "mech.lab_fume_hood_exhaust";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const VALID_HOOD_TYPES = new Set<string>([
  "standard_vav",
  "high_performance_low_flow",
  "cav_bypass",
  "walk_in",
]);

const VALID_PRESSURE_MODES = new Set<string>([
  "negative_standard",
  "negative_containment",
  "custom",
]);

const HOOD_GROUP_OPTIONS = knownOptionKeys<LabHoodGroupSpec>({
  label: true,
  hoodType: true,
  hoodCount: true,
  nominalWidthFt: true,
  clearSashWidthFt: true,
  interiorDepthFt: true,
  designSashHeightIn: true,
  minSashHeightIn: true,
  faceVelocityFpm: true,
});

const SPEC_OPTIONS = knownOptionKeys<LabFumeHoodExhaustSpec>({
  mark: true,
  labName: true,
  basis: true,
  hoodGroups: true,
  hoodType: true,
  hoodCount: true,
  nominalWidthFt: true,
  clearSashWidthFt: true,
  interiorDepthFt: true,
  designSashHeightIn: true,
  minSashHeightIn: true,
  faceVelocityFpm: true,
  diversityFactor: true,
  auxGeneralExhaustCfm: true,
  labAreaSf: true,
  ceilingHeightFt: true,
  minOccupiedAch: true,
  minUnoccupiedAch: true,
  roomPressureMode: true,
  minMakeupOffsetCfm: true,
  customOffsetPct: true,
  suppliedMakeupCfm: true,
  headerDuctDiameterIn: true,
  targetDuctVelocityFpm: true,
  stackHeightAboveRoofFt: true,
  stackDiameterIn: true,
  bypassDilutionAirCfm: true,
  designWindMph: true,
  fanTotalStaticPressureInWc: true,
  fanEfficiency: true,
  heatingDeltaTF: true,
  coolingDeltaTF: true,
  coolingEnthalpyDeltaBtuLb: true,
});

const BLOCK_OPTIONS = knownOptionKeys<LabFumeHoodExhaustBlockSpec>({
  mark: true,
  labName: true,
  basis: true,
  hoodGroups: true,
  hoodType: true,
  hoodCount: true,
  nominalWidthFt: true,
  clearSashWidthFt: true,
  interiorDepthFt: true,
  designSashHeightIn: true,
  minSashHeightIn: true,
  faceVelocityFpm: true,
  diversityFactor: true,
  auxGeneralExhaustCfm: true,
  labAreaSf: true,
  ceilingHeightFt: true,
  minOccupiedAch: true,
  minUnoccupiedAch: true,
  roomPressureMode: true,
  minMakeupOffsetCfm: true,
  customOffsetPct: true,
  suppliedMakeupCfm: true,
  headerDuctDiameterIn: true,
  targetDuctVelocityFpm: true,
  stackHeightAboveRoofFt: true,
  stackDiameterIn: true,
  bypassDilutionAirCfm: true,
  designWindMph: true,
  fanTotalStaticPressureInWc: true,
  fanEfficiency: true,
  heatingDeltaTF: true,
  coolingDeltaTF: true,
  coolingEnthalpyDeltaBtuLb: true,
  title: true,
});

interface WireHoodGroup {
  readonly label?: string;
  readonly hood_type: LabHoodType;
  readonly hood_count: number;
  readonly nominal_width_ft: number;
  readonly clear_sash_width_ft?: number;
  readonly interior_depth_ft?: number;
  readonly design_sash_height_in?: number;
  readonly min_sash_height_in?: number;
  readonly face_velocity_fpm?: number;
}

interface WireInputs {
  readonly mark?: string;
  readonly lab_name?: string;
  readonly basis?: string;
  readonly hood_groups: readonly WireHoodGroup[];
  readonly diversity_factor?: number;
  readonly aux_general_exhaust_cfm?: number;
  readonly lab_area_sf: number;
  readonly ceiling_height_ft?: number;
  readonly min_occupied_ach?: number;
  readonly min_unoccupied_ach?: number;
  readonly room_pressure_mode?: LabRoomPressureMode;
  readonly min_makeup_offset_cfm?: number;
  readonly custom_offset_pct?: number;
  readonly supplied_makeup_cfm?: number;
  readonly header_duct_diameter_in?: number;
  readonly target_duct_velocity_fpm?: number;
  readonly stack_height_above_roof_ft?: number;
  readonly stack_diameter_in?: number;
  readonly bypass_dilution_air_cfm?: number;
  readonly design_wind_mph?: number;
  readonly fan_total_static_pressure_in_wc?: number;
  readonly fan_efficiency?: number;
  readonly heating_delta_t_f?: number;
  readonly cooling_delta_t_f?: number;
  readonly cooling_enthalpy_delta_btu_lb?: number;
}

function toWireGroup(g: LabHoodGroupSpec, idx: number, helper: string): WireHoodGroup {
  assertKnownOptions(g, HOOD_GROUP_OPTIONS, `${helper}.hoodGroups[${idx}]`);
  return {
    ...(g.label !== undefined ? { label: g.label } : {}),
    hood_type: g.hoodType,
    hood_count: g.hoodCount,
    nominal_width_ft: g.nominalWidthFt,
    ...(g.clearSashWidthFt !== undefined ? { clear_sash_width_ft: g.clearSashWidthFt } : {}),
    ...(g.interiorDepthFt !== undefined ? { interior_depth_ft: g.interiorDepthFt } : {}),
    ...(g.designSashHeightIn !== undefined ? { design_sash_height_in: g.designSashHeightIn } : {}),
    ...(g.minSashHeightIn !== undefined ? { min_sash_height_in: g.minSashHeightIn } : {}),
    ...(g.faceVelocityFpm !== undefined ? { face_velocity_fpm: g.faceVelocityFpm } : {}),
  };
}

function normalizeWireInputs(spec: LabFumeHoodExhaustSpec, helper: string): WireInputs {
  const hasGroups = spec.hoodGroups !== undefined;
  const hasShorthand =
    spec.hoodType !== undefined ||
    spec.hoodCount !== undefined ||
    spec.nominalWidthFt !== undefined ||
    spec.clearSashWidthFt !== undefined ||
    spec.interiorDepthFt !== undefined ||
    spec.designSashHeightIn !== undefined ||
    spec.minSashHeightIn !== undefined ||
    spec.faceVelocityFpm !== undefined;

  if (hasGroups && hasShorthand) {
    throw new ScriptRunError(
      `${helper}: provide either hoodGroups or single-group shorthand fields (hoodType, hoodCount, nominalWidthFt), not both.`,
    );
  }
  if (!hasGroups && !hasShorthand) {
    throw new ScriptRunError(
      `${helper}: provide either hoodGroups or single-group shorthand fields (hoodType, hoodCount, nominalWidthFt).`,
    );
  }

  let hoodGroups: WireHoodGroup[];
  if (hasGroups) {
    if (!isReadonlyArray(spec.hoodGroups) || spec.hoodGroups.length === 0) {
      throw new ScriptRunError(`${helper}: hoodGroups must be a non-empty array of 1–20 fume hood groups.`);
    }
    if (spec.hoodGroups.length > 20) {
      throw new ScriptRunError(`${helper}: at most 20 fume hood groups are supported (got ${spec.hoodGroups.length}).`);
    }
    hoodGroups = spec.hoodGroups.map((g, idx) => toWireGroup(g, idx, helper));
  } else {
    if (spec.hoodType === undefined || spec.hoodCount === undefined || spec.nominalWidthFt === undefined) {
      throw new ScriptRunError(`${helper}: single-group shorthand requires hoodType, hoodCount, and nominalWidthFt.`);
    }
    hoodGroups = [
      {
        hood_type: spec.hoodType,
        hood_count: spec.hoodCount,
        nominal_width_ft: spec.nominalWidthFt,
        ...(spec.clearSashWidthFt !== undefined ? { clear_sash_width_ft: spec.clearSashWidthFt } : {}),
        ...(spec.interiorDepthFt !== undefined ? { interior_depth_ft: spec.interiorDepthFt } : {}),
        ...(spec.designSashHeightIn !== undefined ? { design_sash_height_in: spec.designSashHeightIn } : {}),
        ...(spec.minSashHeightIn !== undefined ? { min_sash_height_in: spec.minSashHeightIn } : {}),
        ...(spec.faceVelocityFpm !== undefined ? { face_velocity_fpm: spec.faceVelocityFpm } : {}),
      },
    ];
  }

  return {
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
    ...(spec.labName !== undefined ? { lab_name: spec.labName } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    hood_groups: hoodGroups,
    ...(spec.diversityFactor !== undefined ? { diversity_factor: spec.diversityFactor } : {}),
    ...(spec.auxGeneralExhaustCfm !== undefined ? { aux_general_exhaust_cfm: spec.auxGeneralExhaustCfm } : {}),
    lab_area_sf: spec.labAreaSf,
    ...(spec.ceilingHeightFt !== undefined ? { ceiling_height_ft: spec.ceilingHeightFt } : {}),
    ...(spec.minOccupiedAch !== undefined ? { min_occupied_ach: spec.minOccupiedAch } : {}),
    ...(spec.minUnoccupiedAch !== undefined ? { min_unoccupied_ach: spec.minUnoccupiedAch } : {}),
    ...(spec.roomPressureMode !== undefined ? { room_pressure_mode: spec.roomPressureMode } : {}),
    ...(spec.minMakeupOffsetCfm !== undefined ? { min_makeup_offset_cfm: spec.minMakeupOffsetCfm } : {}),
    ...(spec.customOffsetPct !== undefined ? { custom_offset_pct: spec.customOffsetPct } : {}),
    ...(spec.suppliedMakeupCfm !== undefined ? { supplied_makeup_cfm: spec.suppliedMakeupCfm } : {}),
    ...(spec.headerDuctDiameterIn !== undefined ? { header_duct_diameter_in: spec.headerDuctDiameterIn } : {}),
    ...(spec.targetDuctVelocityFpm !== undefined ? { target_duct_velocity_fpm: spec.targetDuctVelocityFpm } : {}),
    ...(spec.stackHeightAboveRoofFt !== undefined ? { stack_height_above_roof_ft: spec.stackHeightAboveRoofFt } : {}),
    ...(spec.stackDiameterIn !== undefined ? { stack_diameter_in: spec.stackDiameterIn } : {}),
    ...(spec.bypassDilutionAirCfm !== undefined ? { bypass_dilution_air_cfm: spec.bypassDilutionAirCfm } : {}),
    ...(spec.designWindMph !== undefined ? { design_wind_mph: spec.designWindMph } : {}),
    ...(spec.fanTotalStaticPressureInWc !== undefined
      ? { fan_total_static_pressure_in_wc: spec.fanTotalStaticPressureInWc }
      : {}),
    ...(spec.fanEfficiency !== undefined ? { fan_efficiency: spec.fanEfficiency } : {}),
    ...(spec.heatingDeltaTF !== undefined ? { heating_delta_t_f: spec.heatingDeltaTF } : {}),
    ...(spec.coolingDeltaTF !== undefined ? { cooling_delta_t_f: spec.coolingDeltaTF } : {}),
    ...(spec.coolingEnthalpyDeltaBtuLb !== undefined
      ? { cooling_enthalpy_delta_btu_lb: spec.coolingEnthalpyDeltaBtuLb }
      : {}),
  };
}

function validateBlockWireInputs(wire: WireInputs, helper: string): void {
  if (!Number.isFinite(wire.lab_area_sf) || wire.lab_area_sf <= 0) {
    throw new ScriptRunError(`${helper}: labAreaSf must be a positive number (sf).`);
  }
  if (wire.ceiling_height_ft !== undefined && (!Number.isFinite(wire.ceiling_height_ft) || wire.ceiling_height_ft <= 0 || wire.ceiling_height_ft > 60)) {
    throw new ScriptRunError(`${helper}: ceilingHeightFt must be between 0 and 60 ft.`);
  }
  if (wire.diversity_factor !== undefined && (!Number.isFinite(wire.diversity_factor) || wire.diversity_factor < 0.1 || wire.diversity_factor > 1.0)) {
    throw new ScriptRunError(`${helper}: diversityFactor must be between 0.10 and 1.00.`);
  }
  if (wire.room_pressure_mode !== undefined && !VALID_PRESSURE_MODES.has(wire.room_pressure_mode)) {
    throw new ScriptRunError(`${helper}: invalid roomPressureMode "${wire.room_pressure_mode}".`);
  }
  const occAch = wire.min_occupied_ach ?? 6;
  const unoccAch = wire.min_unoccupied_ach ?? 4;
  if (!Number.isFinite(occAch) || occAch <= 0 || occAch > 60) {
    throw new ScriptRunError(`${helper}: minOccupiedAch must be between 0 and 60 ACH.`);
  }
  if (!Number.isFinite(unoccAch) || unoccAch <= 0 || unoccAch > occAch) {
    throw new ScriptRunError(`${helper}: minUnoccupiedAch must be > 0 and <= minOccupiedAch.`);
  }
  if (wire.stack_height_above_roof_ft !== undefined && (!Number.isFinite(wire.stack_height_above_roof_ft) || wire.stack_height_above_roof_ft <= 0)) {
    throw new ScriptRunError(`${helper}: stackHeightAboveRoofFt must be positive.`);
  }
  if (wire.bypass_dilution_air_cfm !== undefined && (!Number.isFinite(wire.bypass_dilution_air_cfm) || wire.bypass_dilution_air_cfm < 0)) {
    throw new ScriptRunError(`${helper}: bypassDilutionAirCfm must be >= 0.`);
  }
  if (wire.fan_efficiency !== undefined && (!Number.isFinite(wire.fan_efficiency) || wire.fan_efficiency < 0.2 || wire.fan_efficiency > 0.95)) {
    throw new ScriptRunError(`${helper}: fanEfficiency must be between 0.20 and 0.95.`);
  }
  for (let i = 0; i < wire.hood_groups.length; i++) {
    const g = wire.hood_groups[i];
    if (!g) continue;
    if (!VALID_HOOD_TYPES.has(g.hood_type)) {
      throw new ScriptRunError(`${helper}: hoodGroups[${i}].hoodType "${g.hood_type}" is not valid.`);
    }
    if (!Number.isInteger(g.hood_count) || g.hood_count < 1 || g.hood_count > 100) {
      throw new ScriptRunError(`${helper}: hoodGroups[${i}].hoodCount must be an integer 1–100.`);
    }
    if (!Number.isFinite(g.nominal_width_ft) || g.nominal_width_ft <= 0 || g.nominal_width_ft > 20) {
      throw new ScriptRunError(`${helper}: hoodGroups[${i}].nominalWidthFt must be between 0 and 20 ft.`);
    }
    const designH = g.design_sash_height_in ?? (g.hood_type === "walk_in" ? 28 : 18);
    const minH = g.min_sash_height_in ?? 2;
    if (!Number.isFinite(designH) || designH <= 0 || designH > 84) {
      throw new ScriptRunError(`${helper}: hoodGroups[${i}].designSashHeightIn must be between 0 and 84 in.`);
    }
    if (!Number.isFinite(minH) || minH < 0 || minH > designH) {
      throw new ScriptRunError(`${helper}: hoodGroups[${i}].minSashHeightIn must be between 0 and designSashHeightIn.`);
    }
    if (g.clear_sash_width_ft !== undefined && (!Number.isFinite(g.clear_sash_width_ft) || g.clear_sash_width_ft <= 0 || g.clear_sash_width_ft > g.nominal_width_ft)) {
      throw new ScriptRunError(`${helper}: hoodGroups[${i}].clearSashWidthFt must be > 0 and <= nominalWidthFt.`);
    }
    if (g.face_velocity_fpm !== undefined && (!Number.isFinite(g.face_velocity_fpm) || g.face_velocity_fpm <= 0 || g.face_velocity_fpm > 400)) {
      throw new ScriptRunError(`${helper}: hoodGroups[${i}].faceVelocityFpm must be between 0 and 400 fpm.`);
    }
  }
}

/**
 * `mechanical.labFumeHoodExhaust`: runs `mech.lab_fume_hood_exhaust`
 * (ANSI/ASSP Z9.5 / NFPA 45 / ASHRAE Lab Design Guide / IMC §510 laboratory
 * fume hood exhaust, VAV sash diversity, negative room pressurization makeup
 * air offset, hazardous header duct velocity, rooftop stack exit velocity &
 * Briggs momentum plume rise, and N+1 fan power). Edits nothing.
 */
export function labFumeHoodExhaust(ctx: ScriptContext, spec: LabFumeHoodExhaustSpec): RunResult {
  assertKnownOptions(spec, SPEC_OPTIONS, "mechanical.labFumeHoodExhaust");
  const inputs = normalizeWireInputs(spec, "mechanical.labFumeHoodExhaust");
  return ctx.calc({
    calc: LAB_FUME_HOOD_EXHAUST_CALC_ID,
    inputs,
  });
}

/**
 * `mechanical.labFumeHoodExhaustBlock`: builds a live calculation sheet block
 * payload (`{ template: "mech.lab_fume_hood_exhaust", title, options }`) for
 * `documents.placeCalcBlock`, chunking `hood_groups_json` automatically when
 * longer than `CALC_OPTION_LENGTH`.
 */
export function labFumeHoodExhaustBlock(spec: LabFumeHoodExhaustBlockSpec): LabFumeHoodExhaustBlock {
  assertKnownOptions(spec, BLOCK_OPTIONS, "mechanical.labFumeHoodExhaustBlock");
  const wire = normalizeWireInputs(spec, "mechanical.labFumeHoodExhaustBlock");
  validateBlockWireInputs(wire, "mechanical.labFumeHoodExhaustBlock");
  const options: Record<string, string | number> = {
    lab_area_sf: wire.lab_area_sf,
    ...(wire.mark !== undefined ? { mark: wire.mark } : {}),
    ...(wire.lab_name !== undefined ? { lab_name: wire.lab_name } : {}),
    ...(wire.basis !== undefined ? { basis: wire.basis } : {}),
    ...(wire.diversity_factor !== undefined ? { diversity_factor: wire.diversity_factor } : {}),
    ...(wire.aux_general_exhaust_cfm !== undefined ? { aux_general_exhaust_cfm: wire.aux_general_exhaust_cfm } : {}),
    ...(wire.ceiling_height_ft !== undefined ? { ceiling_height_ft: wire.ceiling_height_ft } : {}),
    ...(wire.min_occupied_ach !== undefined ? { min_occupied_ach: wire.min_occupied_ach } : {}),
    ...(wire.min_unoccupied_ach !== undefined ? { min_unoccupied_ach: wire.min_unoccupied_ach } : {}),
    ...(wire.room_pressure_mode !== undefined ? { room_pressure_mode: wire.room_pressure_mode } : {}),
    ...(wire.min_makeup_offset_cfm !== undefined ? { min_makeup_offset_cfm: wire.min_makeup_offset_cfm } : {}),
    ...(wire.custom_offset_pct !== undefined ? { custom_offset_pct: wire.custom_offset_pct } : {}),
    ...(wire.supplied_makeup_cfm !== undefined ? { supplied_makeup_cfm: wire.supplied_makeup_cfm } : {}),
    ...(wire.header_duct_diameter_in !== undefined ? { header_duct_diameter_in: wire.header_duct_diameter_in } : {}),
    ...(wire.target_duct_velocity_fpm !== undefined ? { target_duct_velocity_fpm: wire.target_duct_velocity_fpm } : {}),
    ...(wire.stack_height_above_roof_ft !== undefined
      ? { stack_height_above_roof_ft: wire.stack_height_above_roof_ft }
      : {}),
    ...(wire.stack_diameter_in !== undefined ? { stack_diameter_in: wire.stack_diameter_in } : {}),
    ...(wire.bypass_dilution_air_cfm !== undefined ? { bypass_dilution_air_cfm: wire.bypass_dilution_air_cfm } : {}),
    ...(wire.design_wind_mph !== undefined ? { design_wind_mph: wire.design_wind_mph } : {}),
    ...(wire.fan_total_static_pressure_in_wc !== undefined
      ? { fan_total_static_pressure_in_wc: wire.fan_total_static_pressure_in_wc }
      : {}),
    ...(wire.fan_efficiency !== undefined ? { fan_efficiency: wire.fan_efficiency } : {}),
    ...(wire.heating_delta_t_f !== undefined ? { heating_delta_t_f: wire.heating_delta_t_f } : {}),
    ...(wire.cooling_delta_t_f !== undefined ? { cooling_delta_t_f: wire.cooling_delta_t_f } : {}),
    ...(wire.cooling_enthalpy_delta_btu_lb !== undefined
      ? { cooling_enthalpy_delta_btu_lb: wire.cooling_enthalpy_delta_btu_lb }
      : {}),
  };
  const encoded = JSON.stringify(wire.hood_groups);
  if (encoded.length <= CALC_OPTION_LENGTH) options.hood_groups_json = encoded;
  else Object.assign(options, optionPieces("hood_groups_json_", encoded));

  const cleanMark = typeof wire.mark === "string" && wire.mark.trim() ? wire.mark.trim() : undefined;
  const title =
    typeof spec.title === "string" && spec.title.trim()
      ? spec.title.trim()
      : cleanMark
        ? `LAB FUME HOOD EXHAUST & STACK PLUME — ${cleanMark.toUpperCase()}`
        : "LAB FUME HOOD EXHAUST & STACK PLUME (ANSI Z9.5 / NFPA 45)";
  return { template: LAB_FUME_HOOD_EXHAUST_CALC_ID, title, options };
}
