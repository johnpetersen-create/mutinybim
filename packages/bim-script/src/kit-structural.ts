import {
  SEISMIC_DRIFT_CALC_ID,
  steelJoistProperties,
  equipmentOperatingMass,
  equipmentWeight,
  metalDeckChecks as checkMetalDecks,
  seismicDriftInputSchema,
  seismicDriftSheetOptions,
  simpleBeamReactionBounds,
  type MetalDeckCheck,
  type PDeltaStatus,
  type SeismicDriftResult,
} from "@permitzip/bim-pack-structural";
import { building, type PlanPoint } from "./kit-building";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking } from "./working";
export type {
  AuthoredForce,
  AuthoredLength,
  AuthoredLineLoad,
  BoundedPartialLoad,
  BoundedPointLoad,
  EquipmentWeightInput,
  EquipmentWeightResult,
  SimpleBeamForceUnit,
  SimpleBeamLengthUnit,
  SimpleBeamLineLoadUnit,
  SimpleBeamReactionBound,
  SimpleBeamReactionBoundsInput,
  SimpleBeamReactionBoundsProvenance,
  SimpleBeamReactionBoundsResult,
  SimpleBeamReactionEnd,
  PDeltaStatus,
  SeismicDriftResult,
  SeismicDriftStoryResult,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { padFooting } from "./kit-pad-footing";
import { rcBeam } from "./kit-rc-beam";
import { rcBeamTorsionKit } from "./kit-rc-beam-torsion";
import { ndsTimberColumn } from "./kit-nds-timber-column";
export type {
  RcBeamTorsionBlockResult,
  RcBeamTorsionBlockSpec,
  RcBeamTorsionCheckResult,
  RcBeamTorsionResult,
  RcBeamTorsionSectionType,
  RcBeamTorsionSpec,
  RcBeamTorsionStatus,
  RcBeamTorsionType,
} from "./kit-rc-beam-torsion";
export type {
  NdsTimberColumnBearingAdvisory,
  NdsTimberColumnBlockResult,
  NdsTimberColumnBlockSpec,
  NdsTimberColumnCheckResult,
  NdsTimberColumnCheckSpec,
  NdsTimberColumnDesignBasis,
  NdsTimberColumnGoverningAxis,
  NdsTimberColumnMemberType,
  NdsTimberColumnPresetId,
  NdsTimberColumnResult,
  NdsTimberColumnStatus,
} from "./kit-nds-timber-column";
export type {
  RcBeamAsMinStatus,
  RcBeamBarSize,
  RcBeamBlockResult,
  RcBeamCheckResult,
  RcBeamCheckSpec,
  RcBeamDuctilityClass,
  RcBeamMinShearSteelStatus,
  RcBeamOutputItem,
  RcBeamResult,
  RcBeamSectionBehavior,
  RcBeamSourcedValue,
  RcBeamStatus,
  RcBeamStirrupsSpec,
  RcBeamTensionBarsSpec,
} from "./kit-rc-beam";
import { wallFraming } from "./kit-wall-framing";
import { floorFraming } from "./kit-floor-framing";
import { houseFraming } from "./kit-house-framing";
import { roofFraming } from "./kit-roof-framing";
import { gravityTransfer } from "./kit-gravity-transfer";
import { lateralSystem } from "./kit-lateral";
import { connectorCatalog } from "./kit-connector-catalog";
import { connectors } from "./kit-connectors";
import { fireBlocking } from "./kit-fire-blocking";
import { wallBracing } from "./kit-wall-bracing";
import { framingCuts } from "./kit-framing-cuts";
import { serviceNetworks } from "./kit-service-networks";
import { serviceRoutes } from "./kit-service-routes";
import { woodOrder } from "./kit-wood-order";
import { lumberOrder } from "./kit-lumber-order";
import { steelFabrication } from "./kit-steel-fabrication";
import { woodFabrication } from "./kit-wood-fabrication";
import { woodEngineering } from "./kit-wood-engineering";
import { woodPurchase } from "./kit-wood-purchase";
import { woodHouse } from "./kit-wood-house";
import { roofUplift } from "./kit-roof-uplift";
import { foundationDepth } from "./kit-foundation-depth";
import { foundationLayout } from "./kit-foundation-layout";
import { masonry } from "./kit-masonry";
import { structuralSheetSet } from "./kit-structural-sheet-set";
import { steelFraming } from "./kit-steel-framing";
import { steelDecks } from "./kit-steel-deck";
import { steelBuilding } from "./kit-steel-building";
import { steelOptions } from "./kit-steel-options";
import { woodDesign } from "./kit-wood-design";
import { woodMembers } from "./kit-wood-member";
import { woodProducts } from "./kit-wood-products";
import { measureIn, qty, to, type Measure, type UnitCode } from "@permitzip/bim-units";
import type { StructuralLoadCriteriaReadResult as StructuralPackLoadCriteriaReadResult, StructuralLoadCriterionKey, StructuralServiceabilityReadResult } from "@permitzip/bim-pack-structural";

export type { StructuralLoadCriterionKey, StructuralServiceabilityReadResult };

export interface StructuralServiceabilityInput {
  /** Optional single beam element id to evaluate; omit to evaluate every beam in the model. */
  readonly beamId?: string;
}

const SERVICEABILITY_KEYS = knownOptionKeys<StructuralServiceabilityInput>({ beamId: true });

export interface StructuralLoadCriteriaInput {
  /** Filter to one exact, stable model level id. */
  readonly levelId?: string;
}

export interface StructuralSimpleBeamFromCriteriaInput {
  /** Existing model beam id; its project level and straight horizontal span are read from the model. */
  readonly beamId: string;
  /** One stored category per run. Equipment allowance is rejected because it is not an actual equipment load. */
  readonly criterion: StructuralLoadCriterionKey;
  /** Explicit engineer/agent supplied tributary width. Never inferred from nearby geometry. */
  readonly tributaryWidth: Measure;
  /** The existing calculation is simply supported. This must be an explicit caller assertion. */
  readonly supportCondition: "simply_supported";
  /** Optional pair. With both absent, reactions and moment are calculated; deflection is omitted. */
  readonly elasticModulus?: Measure;
  readonly momentOfInertia?: Measure;
}

export interface StructuralSimpleBeamFromCriteriaResult {
  readonly calc: "struct.simple_beam";
  readonly beamId: string;
  readonly levelId: string;
  readonly levelName: string;
  readonly criterion: Exclude<StructuralLoadCriterionKey, "equipmentAllowance">;
  readonly criterionSource: string | null;
  readonly areaLoadPsf: number;
  readonly tributaryWidthFt: number;
  readonly lineLoadPlf: number;
  readonly spanFt: number;
  readonly governingLoadingStandard: StructuralPackLoadCriteriaReadResult["governingLoadingStandard"];
  readonly assumptions: {
    readonly supportCondition: "simply_supported";
    readonly loadCombinationApplied: false;
    readonly structuralSelfWeightIncluded: false;
    readonly otherCriteriaCombined: false;
    readonly modelMutated: false;
    readonly deflection: "calculated" | "not_calculated_missing_EI";
  };
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface StructuralLoadCriterionValue {
  readonly status: "unset" | "set";
  readonly value: number | null;
  readonly unit: "psf";
  readonly source: string | null;
}

export interface StructuralLoadCriteriaLevel {
  readonly levelId: string;
  readonly name: string;
  readonly elevationMm: number;
  readonly classification: "floor" | "roof" | null;
  readonly classificationEvidence: {
    readonly suggestion: "floor" | "roof" | null;
    readonly status: "suggested" | "unresolved" | "conflicting";
    readonly floorDeckIds: readonly string[];
    readonly roofDeckIds: readonly string[];
    readonly roofIds: readonly string[];
    readonly buildingStory: boolean | null;
  };
  readonly values: {
    readonly superimposedDeadLoad: StructuralLoadCriterionValue;
    readonly floorLiveLoad: StructuralLoadCriterionValue;
    readonly roofLiveLoad: StructuralLoadCriterionValue;
    readonly snowLoad: StructuralLoadCriterionValue;
    readonly equipmentAllowance: StructuralLoadCriterionValue;
  };
}

export interface StructuralLoadCriteriaReadResult {
  readonly recordStatus: "saved" | "not_saved";
  readonly appliedToAnalysis: false;
  readonly message: string;
  readonly governingLoadingStandard: StructuralPackLoadCriteriaReadResult["governingLoadingStandard"];
  readonly levels: readonly StructuralLoadCriteriaLevel[];
  readonly orphaned: readonly {
    readonly levelId: string;
    readonly classification: "floor" | "roof";
    readonly values: StructuralLoadCriteriaLevel["values"];
  }[];
}

/** Read the same saved, level-keyed criteria shown in Structural › Load Criteria. */
function loadCriteria(ctx: ScriptContext, input: StructuralLoadCriteriaInput = {}): StructuralLoadCriteriaReadResult {
  return ctx.read<StructuralLoadCriteriaReadResult>("structural.load_criteria", input);
}

/**
 * Evaluate structural beam serviceability deflections against the host's
 * shared firm/project policy context (`struct.deflection_limits` lookup table,
 * `design_limit` records, `code_of_record.structural`, and explicit member
 * criteria). Never ships copyrighted tables and explicitly distinguishes
 * `unavailable_library`, `missing_table`, and `invalid_table`.
 */
function serviceability(ctx: ScriptContext, spec: StructuralServiceabilityInput = {}): StructuralServiceabilityReadResult {
  assertKnownOptions(spec, SERVICEABILITY_KEYS, "structural.serviceability");
  return ctx.read<StructuralServiceabilityReadResult>("structural.serviceability", spec);
}

function positive(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be finite and greater than zero.`);
  return value;
}

function quantityIn(value: Measure, unit: UnitCode): number {
  // Script calls can arrive without TypeScript checks. An untagged number has no verifiable kind or unit.
  if (!value || typeof value !== "object" || typeof value.value !== "number" || typeof value.kind !== "string") {
    throw new Error(`Use a typed measure for ${unit}, such as units.ft(10) for tributary width or units.of(...) for E and I.`);
  }
  return measureIn(value, unit);
}

/**
 * Explicitly invokes the existing statics calculation with one saved area-load
 * criterion. This is not load assignment, a combination, or an automatic
 * recalculation. The model beam supplies only its verified level and straight
 * horizontal plan span; tributary width, support condition and any E/I values
 * remain explicit caller inputs.
 */
function simpleBeamFromCriteria(ctx: ScriptContext, input: StructuralSimpleBeamFromCriteriaInput): StructuralSimpleBeamFromCriteriaResult {
  if (input.criterion === "equipmentAllowance") {
    throw new Error("An equipment allowance is a project criterion, not actual equipment weight; this calculation needs a modeled point load or another explicit load input.");
  }
  if (input.supportCondition !== "simply_supported") {
    throw new Error("struct.simple_beam supports only an explicitly confirmed simply supported beam.");
  }

  const beam = ctx.model.find(input.beamId);
  if (!beam || beam.kind !== "beam") throw new Error(`Beam "${input.beamId}" is missing from the script's model read or is not a beam.`);
  const placement = beam.placement;
  if (!placement || placement.kind !== "line") throw new Error(`Beam "${input.beamId}" has no readable line geometry; a supported straight beam is required.`);
  const levelId = String(placement.levelId);
  const modelLevel = ctx.model.find(levelId);
  if (!modelLevel || modelLevel.kind !== "level") throw new Error(`Beam "${input.beamId}" refers to missing model level "${levelId}".`);
  if (beam.partition?.level && beam.partition.level !== modelLevel.name) throw new Error(`Beam "${input.beamId}" has inconsistent level identity between its partition and placement.`);
  if ((placement.startOffsetMm ?? 0) !== (placement.endOffsetMm ?? 0) || placement.topLevelId || placement.topSurface || placement.baseSurface) {
    throw new Error(`Beam "${input.beamId}" is sloped or surface-bound; this simple-beam workflow requires a horizontal member at constant elevation.`);
  }
  if (placement.rollDeg !== undefined && Math.abs(placement.rollDeg) > 1e-9) {
    throw new Error(`Beam "${input.beamId}" is rolled; this simple-beam workflow does not resolve its bending axis.`);
  }

  const criteria = ctx.read<StructuralLoadCriteriaReadResult>("structural.load_criteria", { levelId });
  const level = criteria.levels.find((candidate) => candidate.levelId === levelId);
  if (!level) throw new Error(`Structural Load Criteria could not resolve beam "${input.beamId}" at level "${levelId}".`);
  if (criteria.recordStatus !== "saved") throw new Error(`No saved Structural Load Criteria record exists for level "${level.name}" (${levelId}).`);
  if ((input.criterion === "floorLiveLoad" && level.classification !== "floor") ||
      ((input.criterion === "roofLiveLoad" || input.criterion === "snowLoad") && level.classification !== "roof")) {
    throw new Error(`${input.criterion} is not applicable to the saved ${level.classification ?? "unclassified"} level "${level.name}".`);
  }
  if (typeof input.criterion !== "string" || !Object.hasOwn(level.values, input.criterion)) throw new Error("Choose a single saved criterion: superimposedDeadLoad, floorLiveLoad, roofLiveLoad or snowLoad.");
  const stored = level.values[input.criterion];
  if (stored.status !== "set" || stored.value === null) throw new Error(`${input.criterion} is unset for level "${level.name}"; no load is inferred.`);
  if (!Number.isFinite(stored.value) || stored.value < 0) throw new Error(`${input.criterion} is not a finite nonnegative psf value.`);

  const spanMm = Math.hypot(placement.end.x - placement.start.x, placement.end.y - placement.start.y);
  const spanFt = positive(to(qty("length", spanMm, "mm"), "ft"), `Beam "${input.beamId}" span`);
  const tributaryWidthFt = positive(quantityIn(input.tributaryWidth, "ft"), "Explicit tributary width");
  const lineLoadPlf = stored.value * tributaryWidthFt;
  if (!Number.isFinite(lineLoadPlf) || lineLoadPlf < 0) throw new Error("The psf × ft conversion did not produce a finite nonnegative plf load.");

  const elasticModulusKsi = input.elasticModulus === undefined ? undefined : positive(quantityIn(input.elasticModulus, "ksi"), "Elastic modulus E");
  const momentInertiaIn4 = input.momentOfInertia === undefined ? undefined : positive(quantityIn(input.momentOfInertia, "in4"), "Moment of inertia I");
  if ((elasticModulusKsi === undefined) !== (momentInertiaIn4 === undefined)) {
    throw new Error("Deflection requires both E and I. Supply both explicitly, or omit both to calculate statics only.");
  }

  const calculation = ctx.calc({
    calc: "struct.simple_beam",
    inputs: {
      span_ft: spanFt,
      uniform_plf: lineLoadPlf,
      ...(elasticModulusKsi !== undefined && momentInertiaIn4 !== undefined
        ? { elastic_modulus_ksi: elasticModulusKsi, moment_inertia_in4: momentInertiaIn4 }
        : {}),
    },
  });

  return {
    calc: "struct.simple_beam",
    beamId: input.beamId,
    levelId,
    levelName: level.name,
    criterion: input.criterion,
    criterionSource: stored.source,
    areaLoadPsf: stored.value,
    tributaryWidthFt,
    lineLoadPlf,
    spanFt,
    governingLoadingStandard: criteria.governingLoadingStandard,
    assumptions: {
      supportCondition: "simply_supported",
      loadCombinationApplied: false,
      structuralSelfWeightIncluded: false,
      otherCriteriaCombined: false,
      modelMutated: false,
      deflection: elasticModulusKsi === undefined ? "not_calculated_missing_EI" : "calculated",
    },
    calculation,
  };
}

/** A partial read cannot establish whether a type formula overrides the instance. */
function equipmentMass(ctx: ScriptContext, partId: string): Measure | null {
  const part = ctx.model.find(partId);
  if (part?.kind !== "part") return null;
  const type = ctx.model.find(part.typeId);
  if (type?.kind !== "part_type") return null;
  const value = equipmentOperatingMass(part, type);
  return value === null ? null : { kind: "mass", value };
}

/**
 * Every metal deck (or those named) against the weight, allowable load and span entered on it: `ok`, `over` or
 * `not_checked`, with the reason. Wind uplift and diaphragm shear are never checked. Include beams and slabs in reads.
 */
function metalDeckChecks(ctx: ScriptContext, deckIds?: string | readonly string[]): MetalDeckCheck[] {
  const ids = deckIds === undefined ? undefined : typeof deckIds === "string" ? [deckIds] : deckIds;
  return onWorking(ctx, "structural.metalDeckChecks", (model) => checkMetalDecks(model, ids));
}

export interface SteelJoistSpec {
  readonly role: "joist" | "girder";
  readonly level: string;
  readonly from: PlanPoint;
  readonly to: PlanPoint;
  readonly mark: string;
  readonly width: Measure;
  readonly depth: Measure;
  /** Uniform line loads for a joist, forces per panel point for a girder. */
  readonly totalLoad: Measure;
  readonly liveLoad: Measure;
  readonly startOffset?: Measure;
  readonly endOffset?: Measure;
  readonly id?: string;
}

const JOIST_KEYS = knownOptionKeys<SteelJoistSpec>({
  role: true, level: true, from: true, to: true, mark: true, width: true, depth: true,
  totalLoad: true, liveLoad: true, startOffset: true, endOffset: true, id: true,
});

/** Place one coordination envelope with the same top line and offsets as a beam. */
function steelJoist(ctx: ScriptContext, spec: SteelJoistSpec): string {
  assertKnownOptions(spec, JOIST_KEYS, "structural.steelJoist");
  const { role, totalLoad, liveLoad, mark, ...placement } = spec;
  if (typeof mark !== "string" || !mark.trim()) throw new Error("Give the steel joist or girder a mark.");
  for (const size of [spec.width, spec.depth]) {
    if (size?.kind !== "length" || !Number.isFinite(size.value) || size.value <= 0) throw new Error("Give positive lengths for the envelope width and depth.");
  }
  return building.beam(ctx, { ...placement, mark: mark.trim(), ...steelJoistProperties(role, totalLoad, liveLoad) });
}

export interface SeismicDriftSourcedInput {
  readonly value: number;
  readonly source: string;
}

export interface SeismicDriftStorySpec {
  readonly name: string;
  readonly story_height_ft: number;
  readonly elastic_displacement_in: number;
  readonly gravity_load_px_kip?: number;
  readonly story_shear_vx_kip?: number;
}

export interface SeismicDriftCheckSpec {
  readonly cd: SeismicDriftSourcedInput;
  readonly ie: SeismicDriftSourcedInput;
  readonly allowable_drift_ratio?: SeismicDriftSourcedInput;
  readonly beta?: SeismicDriftSourcedInput;
  readonly stories: readonly SeismicDriftStorySpec[];
}

export interface SeismicDriftCheckResult {
  readonly calc: "struct.asce7_seismic_drift";
  readonly passes: boolean | null;
  readonly governingPDeltaStatus: PDeltaStatus;
  readonly detail: SeismicDriftResult;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface SeismicDriftBlockSpec extends SeismicDriftCheckSpec {
  /** Optional mark appended to the sheet block heading (e.g. "3-Story Frame"). */
  readonly mark?: string;
  /** Optional explicit sheet block title; defaults to an ASCE 7-22 §12.8.6–12.8.7 heading. */
  readonly title?: string;
}

export interface SeismicDriftBlockOptions {
  readonly template: "struct.asce7_seismic_drift";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const SEISMIC_SOURCED_KEYS = knownOptionKeys<SeismicDriftSourcedInput>({ value: true, source: true });
const SEISMIC_DRIFT_STORY_KEYS = knownOptionKeys<SeismicDriftStorySpec>({
  name: true,
  story_height_ft: true,
  elastic_displacement_in: true,
  gravity_load_px_kip: true,
  story_shear_vx_kip: true,
});
const SEISMIC_DRIFT_CHECK_KEYS = knownOptionKeys<SeismicDriftCheckSpec>({
  cd: true,
  ie: true,
  allowable_drift_ratio: true,
  beta: true,
  stories: true,
});
const SEISMIC_DRIFT_BLOCK_KEYS = knownOptionKeys<SeismicDriftBlockSpec>({
  cd: true,
  ie: true,
  allowable_drift_ratio: true,
  beta: true,
  stories: true,
  mark: true,
  title: true,
});

function assertNestedSeismicDriftSpec(spec: SeismicDriftCheckSpec, who: string): void {
  for (const key of ["cd", "ie", "allowable_drift_ratio", "beta"] as const) {
    const val = spec[key];
    if (val !== undefined && typeof val === "object" && val !== null) {
      assertKnownOptions(val, SEISMIC_SOURCED_KEYS, `${who} ${key}`);
    }
  }
  if (Array.isArray(spec.stories)) {
    spec.stories.forEach((story, idx) => {
      if (story && typeof story === "object") {
        assertKnownOptions(story, SEISMIC_DRIFT_STORY_KEYS, `${who} stories[${idx}]`);
      }
    });
  }
}

/**
 * Run ASCE/SEI 7-22 §12.8.6 story drift, Table 12.12-1 allowable drift, and
 * §12.8.7 P-Delta stability coefficient (`struct.asce7_seismic_drift`) via
 * `ctx.calc`. Every code coefficient carries `{ value, source }`; omitted
 * `allowable_drift_ratio` or per-story P_x/V_x returns null / "not_checked"
 * with explicit "Not checked" warnings. Read only.
 */
function seismicDriftCheck(ctx: ScriptContext, spec: SeismicDriftCheckSpec): SeismicDriftCheckResult {
  assertKnownOptions(spec, SEISMIC_DRIFT_CHECK_KEYS, "structural.seismicDriftCheck");
  assertNestedSeismicDriftSpec(spec, "structural.seismicDriftCheck");
  const calculation = ctx.calc({ calc: SEISMIC_DRIFT_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`${SEISMIC_DRIFT_CALC_ID} did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as SeismicDriftResult;
  return {
    calc: SEISMIC_DRIFT_CALC_ID,
    passes: detail.passes,
    governingPDeltaStatus: detail.governingPDeltaStatus,
    detail,
    calculation,
  };
}

/**
 * Build flat live calculation sheet block options (`template`, `title`,
 * `options`) for `struct.asce7_seismic_drift`, chunking `stories_json` when
 * longer than 400 characters. Pass directly to `documents.placeCalcBlock`.
 */
function seismicDriftBlock(spec: SeismicDriftBlockSpec): SeismicDriftBlockOptions {
  assertKnownOptions(spec, SEISMIC_DRIFT_BLOCK_KEYS, "structural.seismicDriftBlock");
  assertNestedSeismicDriftSpec(spec, "structural.seismicDriftBlock");
  const { mark, title, ...rawInputs } = spec;
  const parsed = seismicDriftInputSchema.safeParse(rawInputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ScriptRunError(`structural.seismicDriftBlock: ${first ? `${first.path.join(".") || "spec"}: ${first.message}` : "invalid inputs"}`);
  }
  const cleanMark = typeof mark === "string" && mark.trim() ? mark.trim() : undefined;
  const resolvedTitle =
    typeof title === "string" && title.trim()
      ? title.trim()
      : cleanMark
        ? `SEISMIC STORY DRIFT & P-DELTA (ASCE 7-22 §12.8.6–12.8.7) — ${cleanMark.toUpperCase()}`
        : "SEISMIC STORY DRIFT & P-DELTA (ASCE 7-22 §12.8.6–12.8.7)";
  return {
    template: SEISMIC_DRIFT_CALC_ID,
    title: resolvedTitle,
    options: seismicDriftSheetOptions(parsed.data, cleanMark),
  };
}

/** Structural script kit. Reads are subject to the script's declared model slice. */
export const structural = Object.freeze({
  loadCriteria,
  serviceability,
  simpleBeamFromCriteria,
  simpleBeamReactionBounds,
  seismicDriftCheck,
  seismicDriftBlock,
  equipmentMass,
  equipmentWeight,
  metalDeckChecks,
  steelJoist,
  ...padFooting,
  ...rcBeam,
  ...rcBeamTorsionKit,
  ...ndsTimberColumn,
  ...serviceNetworks,
  ...woodHouse,
  ...woodPurchase,
  ...steelFabrication,
  ...woodFabrication,
  ...woodEngineering,
  ...wallFraming,
  ...woodDesign,
  ...woodMembers,
  ...woodProducts,
  ...floorFraming,
  ...roofFraming,
  ...gravityTransfer,
  ...lateralSystem,
  ...connectors,
  ...roofUplift,
  ...connectorCatalog,
  ...fireBlocking,
  ...lumberOrder,
  ...wallBracing,
  ...framingCuts,
  ...serviceRoutes,
  ...woodOrder,
  ...houseFraming,
  ...steelFraming,
  ...steelDecks,
  ...steelOptions,
  ...steelBuilding,
  ...foundationLayout,
  ...foundationDepth,
  ...masonry,
  ...structuralSheetSet,
});
