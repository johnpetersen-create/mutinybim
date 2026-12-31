// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { lengthOptionIn } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `civil.deepFoundationPile` and `civil.deepFoundationPileBlock`:
 * FHWA GEC-10 (Drilled Shafts) / FHWA GEC-12 (Driven Piles) & AASHTO LRFD
 * §10.7–10.8 axial compression, uplift, negative skin friction (downdrag), and
 * pile group capacity calculator and live calculation sheet block helper.
 *
 * Keeps `@permitzip/bim-script` strictly free of `@permitzip/bim-pack-civil`
 * imports by invoking the registered `civil.deep_foundation_pile` calc and
 * emitting flat sheet options compatible with `CALC_SHEET_POINT`.
 */

export const DEEP_FOUNDATION_PILE_CALC_ID = "civil.deep_foundation_pile" as const;

/** Deep foundation section and installation type for `civil.deepFoundationPile`. */
export type CivilDeepFoundationType =
  | "drilled_shaft"
  | "driven_pipe_closed"
  | "driven_concrete_square"
  | "driven_h_pile";

/** Subsurface soil or rock stratum category. */
export type CivilSoilLayerType = "clay" | "sand" | "rock_socket";

/** Axial resistance design basis: AASHTO LRFD resistance factors or ASD safety factors. */
export type CivilFoundationDesignMethod = "LRFD" | "ASD";

/** One soil or rock layer ordered from ground surface downward (1–10 layers). */
export interface CivilSoilLayerSpec {
  /** Optional stratum label for reporting (e.g. `"Stiff Clay"`). */
  readonly name?: string;
  /** Stratum thickness: a length `Measure` (e.g. `units.ft(25)`) or finite number in ft. */
  readonly thickness: Measure | number;
  /** Stratum classification: `"clay"`, `"sand"`, or `"rock_socket"`. */
  readonly soilType: CivilSoilLayerType;
  /** Total unit weight γ in pcf (65–200 pcf). */
  readonly gammaPcf: number;
  /** Undrained shear strength Su in psf (required when `soilType` is `"clay"`). */
  readonly suPsf?: number;
  /** Effective friction angle φ' in degrees (15–50 deg; for `"sand"` strata). */
  readonly phiDeg?: number;
  /** Corrected SPT blow count N60 (1–100; for `"sand"` strata). */
  readonly n60?: number;
  /** Unconfined compressive strength qu in psi (required when `soilType` is `"rock_socket"`). */
  readonly quPsi?: number;
  /** When `true`, side shear acts downward as negative skin friction (downdrag). */
  readonly downdrag?: boolean;
}

/** Rectangular pile group layout for Converse-Labarre efficiency and Terzaghi-Peck block failure checks. */
export interface CivilPileGroupSpec {
  /** Number of pile rows `m` (integer 1–20; `rows * cols >= 2`). */
  readonly rows: number;
  /** Number of pile columns `n` (integer 1–20; `rows * cols >= 2`). */
  readonly cols: number;
  /** Center-to-center spacing in multiples of pile diameter/width `B` (2.0–12.0). */
  readonly spacingDiameters: number;
}

/** Inputs for `civil.deepFoundationPile` (FHWA GEC-10 / GEC-12 & AASHTO LRFD). */
export interface CivilDeepFoundationPileSpec {
  /** Optional foundation designation for reporting (e.g. `"DS-1 Bridge Pier"`). */
  readonly foundationName?: string;
  /** Optional geotechnical report or boring log citation note. */
  readonly basis?: string;
  /** Drilled shaft or driven pile type. */
  readonly foundationType: CivilDeepFoundationType;
  /** Shaft diameter or square pile width B: length `Measure` (e.g. `units.in(36)`) or finite number in inches. */
  readonly diameterOrWidth: Measure | number;
  /** Embedment depth L below ground surface: length `Measure` (e.g. `units.ft(45)`) or finite number in ft. */
  readonly embedment: Measure | number;
  /** Groundwater table depth below top of soil profile: length `Measure` or number in ft (omit if below tip). */
  readonly groundwaterDepth?: Measure | number;
  /** Upper clay side-resistance exclusion depth: length `Measure` or number in ft (default 5 ft for drilled shafts in clay, 0 for driven piles). */
  readonly topExclusion?: Measure | number;
  /** Ordered subsurface strata from ground surface downward (1–10 layers; total thickness >= embedment). */
  readonly layers: readonly CivilSoilLayerSpec[];
  /** Design basis: `"LRFD"` (default, AASHTO Tables 10.5.5.2.3-1 / 10.5.5.2.4-1) or `"ASD"`. */
  readonly designMethod?: CivilFoundationDesignMethod;
  /** Applied compression load in kips (factored Pu in LRFD or service P in ASD; total group load when `group` is given). */
  readonly factoredCompressionKips: number;
  /** Optional applied uplift tension load in kips (factored Tu in LRFD or service T in ASD). */
  readonly factoredUpliftKips?: number;
  /** Optional single-unit structural axial compression capacity cap in kips. */
  readonly structuralLimitKips?: number;
  /** Optional rectangular pile group configuration for efficiency and block failure checks. */
  readonly group?: CivilPileGroupSpec;
  /** Optional ASD compression factor of safety (default `2.5` when `designMethod` is `"ASD"`). */
  readonly fsCompression?: number;
  /** Optional ASD uplift factor of safety (default `3.0` when `designMethod` is `"ASD"`). */
  readonly fsUplift?: number;
}

/** Inputs for `civil.deepFoundationPileBlock`: same as `CivilDeepFoundationPileSpec` plus optional sheet title `mark`. */
export interface CivilDeepFoundationPileBlockSpec extends CivilDeepFoundationPileSpec {
  /** Optional short foundation mark appended to the calculation sheet block title (e.g. `"DS-1"`). */
  readonly mark?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface CivilDeepFoundationPileBlock {
  readonly template: "civil.deep_foundation_pile";
  readonly options: Readonly<Record<string, string | number>>;
}

const SPEC_OPTIONS = knownOptionKeys<CivilDeepFoundationPileSpec>({
  foundationName: true,
  basis: true,
  foundationType: true,
  diameterOrWidth: true,
  embedment: true,
  groundwaterDepth: true,
  topExclusion: true,
  layers: true,
  designMethod: true,
  factoredCompressionKips: true,
  factoredUpliftKips: true,
  structuralLimitKips: true,
  group: true,
  fsCompression: true,
  fsUplift: true,
});

const BLOCK_OPTIONS = knownOptionKeys<CivilDeepFoundationPileBlockSpec>({
  foundationName: true,
  basis: true,
  foundationType: true,
  diameterOrWidth: true,
  embedment: true,
  groundwaterDepth: true,
  topExclusion: true,
  layers: true,
  designMethod: true,
  factoredCompressionKips: true,
  factoredUpliftKips: true,
  structuralLimitKips: true,
  group: true,
  fsCompression: true,
  fsUplift: true,
  mark: true,
});

const LAYER_OPTIONS = knownOptionKeys<CivilSoilLayerSpec>({
  name: true,
  thickness: true,
  soilType: true,
  gammaPcf: true,
  suPsf: true,
  phiDeg: true,
  n60: true,
  quPsi: true,
  downdrag: true,
});

const GROUP_OPTIONS = knownOptionKeys<CivilPileGroupSpec>({
  rows: true,
  cols: true,
  spacingDiameters: true,
});

const FOUNDATION_TYPES = new Set<string>([
  "drilled_shaft",
  "driven_pipe_closed",
  "driven_concrete_square",
  "driven_h_pile",
]);

const SOIL_TYPES = new Set<string>(["clay", "sand", "rock_socket"]);

interface WireLayer {
  readonly name?: string;
  readonly thickness_ft: number;
  readonly soil_type: CivilSoilLayerType;
  readonly gamma_pcf: number;
  readonly su_psf?: number;
  readonly phi_deg?: number;
  readonly n60?: number;
  readonly qu_psi?: number;
  readonly downdrag?: boolean;
}

interface WireInputs {
  readonly foundation_name?: string;
  readonly basis?: string;
  readonly foundation_type: CivilDeepFoundationType;
  readonly diameter_or_width_in: number;
  readonly embedment_ft: number;
  readonly groundwater_depth_ft?: number;
  readonly top_exclusion_ft?: number;
  readonly layers: readonly WireLayer[];
  readonly design_method?: CivilFoundationDesignMethod;
  readonly factored_compression_kips: number;
  readonly factored_uplift_kips?: number;
  readonly structural_limit_kips?: number;
  readonly group?: {
    readonly rows: number;
    readonly cols: number;
    readonly spacing_diameters: number;
  };
  readonly fs_compression?: number;
  readonly fs_uplift?: number;
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function normalizeWireInputs(spec: CivilDeepFoundationPileSpec, helper: string): WireInputs {
  if (!isReadonlyArray(spec.layers) || spec.layers.length === 0) {
    throw new ScriptRunError(`${helper}: layers must be a non-empty array of 1–10 soil or rock strata.`);
  }
  if (spec.layers.length > 10) {
    throw new ScriptRunError(`${helper}: at most 10 soil layers are supported (got ${spec.layers.length}).`);
  }

  const layers: WireLayer[] = spec.layers.map((layer: CivilSoilLayerSpec, idx): WireLayer => {
    assertKnownOptions(layer, LAYER_OPTIONS, `${helper}.layers[${idx}]`);
    const thicknessFt = round6(lengthOptionIn(layer.thickness, "ft", `${helper} layers[${idx}].thickness`));
    return {
      ...(layer.name !== undefined ? { name: layer.name } : {}),
      thickness_ft: thicknessFt,
      soil_type: layer.soilType,
      gamma_pcf: layer.gammaPcf,
      ...(layer.suPsf !== undefined ? { su_psf: layer.suPsf } : {}),
      ...(layer.phiDeg !== undefined ? { phi_deg: layer.phiDeg } : {}),
      ...(layer.n60 !== undefined ? { n60: layer.n60 } : {}),
      ...(layer.quPsi !== undefined ? { qu_psi: layer.quPsi } : {}),
      ...(layer.downdrag !== undefined ? { downdrag: layer.downdrag } : {}),
    };
  });

  let group: WireInputs["group"];
  if (spec.group !== undefined) {
    assertKnownOptions(spec.group, GROUP_OPTIONS, `${helper}.group`);
    group = {
      rows: spec.group.rows,
      cols: spec.group.cols,
      spacing_diameters: spec.group.spacingDiameters,
    };
  }

  return {
    ...(spec.foundationName !== undefined ? { foundation_name: spec.foundationName } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    foundation_type: spec.foundationType,
    diameter_or_width_in: round6(lengthOptionIn(spec.diameterOrWidth, "in", `${helper} diameterOrWidth`)),
    embedment_ft: round6(lengthOptionIn(spec.embedment, "ft", `${helper} embedment`)),
    ...(spec.groundwaterDepth !== undefined
      ? { groundwater_depth_ft: round6(lengthOptionIn(spec.groundwaterDepth, "ft", `${helper} groundwaterDepth`)) }
      : {}),
    ...(spec.topExclusion !== undefined
      ? { top_exclusion_ft: round6(lengthOptionIn(spec.topExclusion, "ft", `${helper} topExclusion`)) }
      : {}),
    layers,
    ...(spec.designMethod !== undefined ? { design_method: spec.designMethod } : {}),
    factored_compression_kips: spec.factoredCompressionKips,
    ...(spec.factoredUpliftKips !== undefined ? { factored_uplift_kips: spec.factoredUpliftKips } : {}),
    ...(spec.structuralLimitKips !== undefined ? { structural_limit_kips: spec.structuralLimitKips } : {}),
    ...(group !== undefined ? { group } : {}),
    ...(spec.fsCompression !== undefined ? { fs_compression: spec.fsCompression } : {}),
    ...(spec.fsUplift !== undefined ? { fs_uplift: spec.fsUplift } : {}),
  };
}

function validateBlockWireInputs(wire: WireInputs, helper: string): void {
  if (!FOUNDATION_TYPES.has(wire.foundation_type)) {
    throw new ScriptRunError(
      `${helper}: foundationType must be drilled_shaft, driven_pipe_closed, driven_concrete_square, or driven_h_pile.`,
    );
  }
  if (!Number.isFinite(wire.diameter_or_width_in) || wire.diameter_or_width_in < 6 || wire.diameter_or_width_in > 180) {
    throw new ScriptRunError(`${helper}: diameterOrWidth must be between 6 in and 180 in.`);
  }
  if (!Number.isFinite(wire.embedment_ft) || wire.embedment_ft < 3 || wire.embedment_ft > 300) {
    throw new ScriptRunError(`${helper}: embedment must be between 3 ft and 300 ft.`);
  }
  if (
    wire.groundwater_depth_ft !== undefined &&
    (!Number.isFinite(wire.groundwater_depth_ft) || wire.groundwater_depth_ft < 0 || wire.groundwater_depth_ft > 500)
  ) {
    throw new ScriptRunError(`${helper}: groundwaterDepth must be between 0 ft and 500 ft.`);
  }
  if (
    wire.top_exclusion_ft !== undefined &&
    (!Number.isFinite(wire.top_exclusion_ft) || wire.top_exclusion_ft < 0 || wire.top_exclusion_ft >= wire.embedment_ft)
  ) {
    throw new ScriptRunError(`${helper}: topExclusion must be >= 0 and less than embedment.`);
  }
  if (!Number.isFinite(wire.factored_compression_kips) || wire.factored_compression_kips < 0) {
    throw new ScriptRunError(`${helper}: factoredCompressionKips must be >= 0.`);
  }
  if (
    wire.factored_uplift_kips !== undefined &&
    (!Number.isFinite(wire.factored_uplift_kips) || wire.factored_uplift_kips < 0)
  ) {
    throw new ScriptRunError(`${helper}: factoredUpliftKips must be >= 0.`);
  }
  if (
    wire.structural_limit_kips !== undefined &&
    (!Number.isFinite(wire.structural_limit_kips) || wire.structural_limit_kips <= 0)
  ) {
    throw new ScriptRunError(`${helper}: structuralLimitKips must be > 0.`);
  }
  if (wire.design_method !== undefined && wire.design_method !== "LRFD" && wire.design_method !== "ASD") {
    throw new ScriptRunError(`${helper}: designMethod must be "LRFD" or "ASD".`);
  }
  if (wire.group !== undefined) {
    if (!Number.isInteger(wire.group.rows) || wire.group.rows < 1 || wire.group.rows > 20) {
      throw new ScriptRunError(`${helper}: group.rows must be an integer between 1 and 20.`);
    }
    if (!Number.isInteger(wire.group.cols) || wire.group.cols < 1 || wire.group.cols > 20) {
      throw new ScriptRunError(`${helper}: group.cols must be an integer between 1 and 20.`);
    }
    if (wire.group.rows * wire.group.cols < 2) {
      throw new ScriptRunError(`${helper}: pile group must contain at least 2 piles (rows * cols >= 2).`);
    }
    if (
      !Number.isFinite(wire.group.spacing_diameters) ||
      wire.group.spacing_diameters < 2.0 ||
      wire.group.spacing_diameters > 12.0
    ) {
      throw new ScriptRunError(`${helper}: group.spacingDiameters must be between 2.0 and 12.0.`);
    }
  }
  let totalDepthFt = 0;
  for (let i = 0; i < wire.layers.length; i++) {
    const l = wire.layers[i];
    if (!l) continue;
    if (!SOIL_TYPES.has(l.soil_type)) {
      throw new ScriptRunError(`${helper}: layers[${i}].soilType must be "clay", "sand", or "rock_socket".`);
    }
    if (!Number.isFinite(l.thickness_ft) || l.thickness_ft <= 0) {
      throw new ScriptRunError(`${helper}: layers[${i}].thickness must be > 0.`);
    }
    if (!Number.isFinite(l.gamma_pcf) || l.gamma_pcf < 65 || l.gamma_pcf > 200) {
      throw new ScriptRunError(`${helper}: layers[${i}].gammaPcf must be between 65 and 200 pcf.`);
    }
    if (l.soil_type === "clay" && (l.su_psf === undefined || !Number.isFinite(l.su_psf) || l.su_psf <= 0)) {
      throw new ScriptRunError(`${helper}: clay layer layers[${i}] requires positive suPsf.`);
    }
    if (l.soil_type === "sand" && l.phi_deg === undefined && l.n60 === undefined) {
      throw new ScriptRunError(`${helper}: sand layer layers[${i}] requires phiDeg and/or n60.`);
    }
    if (l.soil_type === "rock_socket" && (l.qu_psi === undefined || !Number.isFinite(l.qu_psi) || l.qu_psi <= 0)) {
      throw new ScriptRunError(`${helper}: rock_socket layer layers[${i}] requires positive quPsi.`);
    }
    totalDepthFt += l.thickness_ft;
  }
  if (totalDepthFt + 1e-6 < wire.embedment_ft) {
    throw new ScriptRunError(
      `${helper}: total soil profile thickness (${totalDepthFt.toFixed(2)} ft) is less than embedment (${wire.embedment_ft.toFixed(2)} ft).`,
    );
  }
}

/**
 * `civil.deepFoundationPile`: runs `civil.deep_foundation_pile` (FHWA GEC-10 /
 * GEC-12 & AASHTO LRFD drilled shaft and driven pile axial compression, uplift,
 * negative skin friction downdrag, and pile group capacity). Edits nothing.
 */
export function deepFoundationPile(ctx: ScriptContext, spec: CivilDeepFoundationPileSpec): RunResult {
  assertKnownOptions(spec, SPEC_OPTIONS, "civil.deepFoundationPile");
  const inputs = normalizeWireInputs(spec, "civil.deepFoundationPile");
  return ctx.calc({
    calc: DEEP_FOUNDATION_PILE_CALC_ID,
    inputs,
  });
}

/**
 * `civil.deepFoundationPileBlock`: builds a live calculation sheet block
 * payload (`{ template: "civil.deep_foundation_pile", options }`) for
 * `documents.placeCalcBlock`, chunking `layers_json` automatically when over
 * `CALC_OPTION_LENGTH`.
 */
export function deepFoundationPileBlock(spec: CivilDeepFoundationPileBlockSpec): CivilDeepFoundationPileBlock {
  assertKnownOptions(spec, BLOCK_OPTIONS, "civil.deepFoundationPileBlock");
  const wire = normalizeWireInputs(spec, "civil.deepFoundationPileBlock");
  validateBlockWireInputs(wire, "civil.deepFoundationPileBlock");
  const options: Record<string, string | number> = {
    foundation_type: wire.foundation_type,
    diameter_or_width_in: wire.diameter_or_width_in,
    embedment_ft: wire.embedment_ft,
    factored_compression_kips: wire.factored_compression_kips,
    ...(wire.foundation_name !== undefined ? { foundation_name: wire.foundation_name } : {}),
    ...(wire.basis !== undefined ? { basis: wire.basis } : {}),
    ...(wire.groundwater_depth_ft !== undefined ? { groundwater_depth_ft: wire.groundwater_depth_ft } : {}),
    ...(wire.top_exclusion_ft !== undefined ? { top_exclusion_ft: wire.top_exclusion_ft } : {}),
    ...(wire.design_method !== undefined ? { design_method: wire.design_method } : {}),
    ...(wire.factored_uplift_kips !== undefined ? { factored_uplift_kips: wire.factored_uplift_kips } : {}),
    ...(wire.structural_limit_kips !== undefined ? { structural_limit_kips: wire.structural_limit_kips } : {}),
    ...(wire.fs_compression !== undefined ? { fs_compression: wire.fs_compression } : {}),
    ...(wire.fs_uplift !== undefined ? { fs_uplift: wire.fs_uplift } : {}),
    ...(wire.group
      ? {
          group_rows: wire.group.rows,
          group_cols: wire.group.cols,
          group_spacing_diameters: wire.group.spacing_diameters,
        }
      : {}),
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
  };
  const encoded = JSON.stringify(wire.layers);
  if (encoded.length <= CALC_OPTION_LENGTH) options.layers_json = encoded;
  else Object.assign(options, optionPieces("layers_json_", encoded));
  return { template: DEEP_FOUNDATION_PILE_CALC_ID, options };
}
