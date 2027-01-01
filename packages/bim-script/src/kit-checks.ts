import { partInventoryOf, type PartInventoryReport, type PartInventorySpec } from "@permitzip/bim-calc";
export type { PartInventoryReport, PartInventorySpec } from "@permitzip/bim-calc";
import { readSprinklered } from "./sprinklered";
import { compareOptions, type CompareOptionsSpec, type DesignOptionComparison } from "./kit-design-options";
import type { SprinkleredReport } from "@permitzip/bim-pack-architecture";
export type { ExitMeasurement, ExitWidthSpec, ExitWidthRow, ExitWidthReport } from "@permitzip/bim-pack-architecture";
import { evaluateExitWidth, type ExitWidthReport, type ExitWidthSpec } from "@permitzip/bim-pack-architecture";
import {
  checkGutterCoverage, type GutterCoverage, type GutterCoverageSpec,
  checkOpenSpaceBoundaries, type OpenSpaceBoundariesSpec, type OpenSpaceBoundary, type OpenSpaceBoundariesResult,
  asStair, checkInsulationFit, checkInsulationPenetration, checkStairArrival, checkStairContinuity, DOOR_CLEARANCE_RULES, STAIR_ARRIVAL_RULE, sweepWallRule,
  type DoorLandingBasis, type StairArrivalResult, type StairContinuityResult, type StairEnd, type StairEndCause, type StairEndResult, type StairEndStatus,
  type InsulationFitResult, type InsulationFitSpec, type InsulationPenetrationResult, type InsulationPenetrationSpec,
} from "@permitzip/bim-pack-architecture";
export type { StairContinuityResult, StairEnd, StairEndCause, StairEndResult, StairEndStatus };
import { withDefaultModelStatePacks, withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { arrivalReadIssue, previousArrivalReaders } from "./stair-reads";
export type { DecisionReview } from "@permitzip/bim-lint";
import { clashDelta, type ClashDelta } from "./merge-clash-comparison";
import { layerThicknessRule } from "@permitzip/bim-pack-architecture";
import {
  clashObstaclesNear, obstacleBodyChanged, ruleNoSolid, clashComparisonKey, componentAssumedBody, DUPLICATE_PIPE_RULE, STRUCTURAL_PART_RULE, NEARBY_FAMILY_RULE, prepareClashDecision,
  evaluateWallSlabContact,
  type DecisionReview, type Steps, ALL_RULES, CHECK_RULE_STAGES, RULE_UNAVAILABLE_SUBJECT, findingId, finish, stepsWithin, findingOnLevel, LintEngine, lintStageProblem, ruleNotChecked, activeLintRules, ruleOverrideProblems, type LintStage, type RuleParamValue, type RuleSettingStagePatch, type StageSeverityFloors, effectiveLintConfig, effectiveRuleParams, evaluateRuleParamBasis, inspectLintRules, linkedIndexesFromSources, notCheckedWords, planRuleSettings, readLintConfig, RULESETS, constructabilityOptionsProblem, constructabilityReview, type ConstructabilityCategory, type ConstructabilityOptions, type ConstructabilityReview, type LintRuleBasisReport, type RuleParamBasisEntry, ruleSettingSources, rulesFor, rulesTurnedOff, type RuleDef, type RuleTurnedOff, type Finding, type LinkedRef, type RuleParamEntry, type RuleSettingPatch, type RuleSettingSource, type Ruleset, type Severity, type VerificationCoverageItem, type VerificationCoverageReport, type VerificationCoverageSummary, type VerificationPoint, type VerificationRuleCoverageCounts, type VerificationStatus,
  type WallSlabContactItem, type WallSlabContactReport, type WallSlabContactRequirement, type WallSlabContactSummary, type WallSlabContactUnsupportedSpan, type WallSlabContactWitness,
} from "@permitzip/bim-lint";
import { valueBasisProblem, type BasisRollup } from "@permitzip/bim-kernel/basis";
import type { ValueBasisInput } from "./kit-value-basis";
export type {
  LintRuleBasisReport, RuleParamBasisEntry, VerificationCoverageItem, VerificationCoverageReport, VerificationCoverageSummary, VerificationPoint, VerificationRuleCoverageCounts, VerificationStatus,
  WallSlabContactItem, WallSlabContactReport, WallSlabContactSummary, WallSlabContactUnsupportedSpan, WallSlabContactWitness,
};
import {
  partGeometryEpoch,
  DEFAULT_SETTINGS,
  MAX_REFERENCE_TRIANGLES,
  referenceSurfaceContacts,
  ROUTING_ZONE_KINDS,
  buildHistoryGraph,
  changesBetween,
  draftElements,
  freezeElements,
  collapseHistoryRows,
  compareRegisters,
  type CompareRegistersSpec,
  type RegisterComparison,
  type RegisterSide,
  elementValues,
  elementsOfKind,
  evaluateRoutingZones,
  hostIdOf,
  openEndsOf,
  recordsOfKinds,
  rebaseCommands as kernelRebaseCommands,
  resolveThreeWayMerge,
  routingZoneRuleProblems,
  elementLevel,
  slabCutKinds,
  surfaceBoundPlacement,
  type FloorContactBindingKind,
  type FloorContactEnd,
  type FloorContactFace,
  type FloorContactIntent,
  type FloorContactStatus,
  type UnsupportedContactKind,
  threeWayMerge,
  threeWayMergeSettings,
  type BimElement,
  type BuildHistoryGraphInput,
  type CollapsedHistoryLayout,
  type Command,
  type DetectedRoutingZone,
  type ElementId,
  type HistoryGraph,
  type HistoryGraphEdge,
  type HistoryGraphNode,
  type LinkedSurfaceSource,
  type MergeResolution,
  type ModelSettings,
  type ModelState,
  type OpenEnd,
  type RebaseCommandsResult,
  type RoutingZoneAppliesTo,
  type RoutingZoneCitation,
  type RoutingZoneKind,
  type RoutingZoneLayer,
  type RoutingZoneReport,
  blockingInputs,
  type BlockedResultInput,
  type BlockingInputsReport,
  type RoutingZoneRule,
  type RoutingZoneSeverity,
  type RoutingZoneViolation,
  type RoutingZoneViolationCode,
  type SettingsMergeResult,
  type ThreeWayMerge,
  type UnitSystem,
} from "@permitzip/bim-kernel";
import { placementIndexSteps, previewPlacementFindings } from "./duplicate-preview";
import { touchedScopeOf, touchedScopeWarning } from "./touched-scope";
import { lengthOptionIn } from "./length-option";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { Point3Spec } from "./kit-documents";
import type { ScriptContext } from "./context";
import { assemblyFireEvidence } from "./kit-fire-evidence";
export type { AssemblyFireEvidenceInput, AssemblyFireEvidenceReport, AssemblyFireEvidenceSpec } from "./kit-fire-evidence";
import { assertKnownOptions, knownOptionKeys, nearestOf } from "./option-keys";
import { refuseExtraUnit } from "./length-option";
import { dockLeveller } from "./kit-dock-leveller";
import { placedPartFit } from "./kit-placed-fit";
export type { PlacedPartFitSpec } from "./kit-placed-fit";
export type { PartPlacementAnswer } from "@permitzip/bim-moves";
export type { DockLevellerFixture } from "@permitzip/bim-moves";
import { steerSlew, type SteerSlewCheck } from "./kit-steer-slew";
export type { SteerSlewCheck };
export type { SteerSlewInput } from "@permitzip/bim-moves";
import { routedTension } from "./kit-routed-tension";
export type { RoutedTensionFixture } from "@permitzip/bim-moves";
export type { VehicleSteerInput } from "./kit-move";
import { blindShade, articulatedYard, heldTrack, loadedHandover, drivenMotion, move, safetyZonesCheck, timedVehiclePair, uses, scissorLift, momentBalance, vehicleSteer } from "./kit-move";
export type { FlexPaveInput, ArticulatedYardCheck, HeldTrackCheck, LoadedHandoverCheck, DeclaredGraphCheck, PathMotionSpec, SafetyZoneCheckSpec, SafetyZoneMotionSpec, SafetyZoneWhenSpec, StandingMotionSpec } from "./kit-move";
export type { FlexPaveCheck, ArticulatedYardInput, LoadHandoverInput, HeldTrackInput, SafetyZoneBreach, SafetyZoneCheckAnswer, SafetyZonePermitted, SafetyZoneWitness, TierCheck, TierFixture, ScissorLiftInput, ScissorLiftSectionRect, MomentBalanceInput, VehicleSteerWitnessCheck } from "@permitzip/bim-moves";
import { trailerHitch, type TrailerHitchCheck } from "./kit-trailer-hitch";
export type { TrailerHitchCheck };
export type { TrailerHitchInput } from "@permitzip/bim-moves";
import { linkedGeometryIncomplete, linkedGeometryWarning, ScriptReadError, sliceAsModel, sliceHoldsAll, unreadLinksWords, type ModelSlice } from "./slice";
import { ScriptBuildError, comparingResults, onCompleteWorking, onUneditedInput, onWorking, onWorkingWithTouched, reportKeys, sliceOf } from "./working";
import {
  confirmFloorFinishExclusion,
  configureFloorFinishCoverage,
  floorFinishCoverage,
  floorFinishCoverageTargets,
  removeFloorFinishCoverage,
  validateFloorFinishCoverage,
} from "./floor-finish-coverage";
import { readFindingLedger, type FindingLedgerSpec } from "./finding-trace";
import type { FindingTrace } from "@permitzip/bim-kernel/findings";
import { servicesIn, servicesInLayoutPoints } from "./services-in";
import { compareScannedServices } from "./services-scan-compare";
import { orphanRuns, type OrphanRunsOptions, type OrphanRunsReport } from "./kit-reachability";
import { whichChanged, type WhichChangedReport, type WhichChangedSpec } from "./which-changed";
import { evaluateBuildingCode, type BuildingCodeReport, type BuildingCodeSpec } from "./kit-building-code";
import { assertFallHazardsSpec, readFallHazards, type FallHazardsSpec } from "./kit-fall-hazards";
import { disciplinesInUseRead } from "./kit-disciplines";
import type { FallHazardReport } from "@permitzip/bim-pack-architecture";
import { GroupedLintOptionsError, evaluateGroupedLint, type GroupedLintOptions, type GroupedLintReport } from "@permitzip/bim-lint";
import { clearanceEvidence as lintClearanceEvidence, type ClearanceEvidence as LintClearanceEvidence, type ClearanceEvidenceStatus } from "@permitzip/bim-lint";
import { partialApplyPlan, type PartialApplyPlanReport, type PartialApplyPlanSpec } from "./kit-partial-apply";
export type { PartialApplyChange, PartialApplyPlanReport, PartialApplyPlanSpec } from "./kit-partial-apply";
import {
  MAX_RISK_TREND_VERSIONS,
  RISK_BUCKETS,
  RISK_SOURCES,
  evaluateRiskReport,
  evaluateRiskTrend,
  openQuestionsOf,
  type RiskChangeInput,
  type RiskFindingInput,
  type RiskReport,
  type RiskReportOptions,
  type RiskSource,
  type RiskTrendMilestoneInput,
  type RiskTrendReport,
} from "./risk-report";
import type { VersionDelta } from "./kit-cost";
export type { GroupedLintOptions, GroupedLintReport, LintFindingGroup, LintFindingPage, LintFindingPageCursor, LintFindingPageRequest, LintFindingRow, LintFindingSample, LintRuleCheck } from "@permitzip/bim-lint";
export { evaluateRiskReport, evaluateRiskTrend, MAX_RISK_TREND_VERSIONS, RISK_SOURCES, RISK_TREND_BUCKET_STATUSES, RISK_TREND_DIRECTIONS } from "./risk-report";
export type {
  RiskBucket,
  RiskBucketKind,
  RiskChangeInput,
  RiskChanges,
  RiskLocatedBy,
  RiskReport,
  RiskSource,
  RiskSpatialSnapshot,
  RiskTrendBucket,
  RiskTrendBucketStatus,
  RiskTrendDirection,
  RiskTrendLevel,
  RiskTrendMilestone,
  RiskTrendMilestoneInput,
  RiskTrendOptions,
  RiskTrendPoint,
  RiskTrendReport,
  RiskTrendUnlocated,
  RiskTrendUnlocatedPoint,
} from "./risk-report";
export { CONSTRUCTABILITY_CATEGORIES, CONSTRUCTABILITY_CATEGORY_WORDS } from "@permitzip/bim-lint";
export type {
  ConstructabilityAreaBucket,
  ConstructabilityAreaRisk,
  ConstructabilityAreaUnlocated,
  ConstructabilityCategory,
  ConstructabilityFinding,
  ConstructabilityLevelRow,
  ConstructabilityNotChecked,
  ConstructabilityReview,
  ConstructabilityRuleRow,
} from "@permitzip/bim-lint";

import { checkOperations, listOperations, removeOperation, saveOperation, type CheckOperationsSpec, type SaveOperationSpec, type SavedOperationEntry, type SavedOperationSummary, type SavedOperationsReport } from "./kit-saved-operations";
export type { CheckOperationsSpec, SaveOperationDestinationSpec, SaveOperationPayloadSpec, SaveOperationSpec, SaveOperationStepSpec, SavedOperationEntry, SavedOperationSummary, SavedOperationsReport } from "./kit-saved-operations";
import { changeImpact, ontologyGraph, ontologySchema, type ChangeImpactSpec, type OntologyGraphSpec } from "./kit-ontology";
export type { ChangeImpactSpec, OntologyGraphSpec } from "./kit-ontology";
import { evaluateScriptFeasibility, type FeasibilitySpec } from "./kit-feasibility";
export type { FeasibilitySpec } from "./kit-feasibility";
import type { CrossTradeFeasibilityReport } from "@permitzip/bim-lint";
export type { CrossTradeFeasibilityReport } from "@permitzip/bim-lint";

export type { GutterCoverage, GutterCoverageSpec };
export type { OpenSpaceBoundariesSpec, OpenSpaceBoundary, OpenSpaceBoundariesResult };
export type {
  ConfiguredFloorFinishCoverageTarget,
  FinishZone,
  FloorFinishCoverage,
  FloorFinishCoverageSpec,
  FloorFinishCoverageTargetSpec,
  FloorFinishCoverageValidation,
  FloorFinishCoverageValidationSpec,
  FloorFinishExclusionConfirmationSpec,
} from "./floor-finish-coverage";
export type {
  ServiceCircuit,
  ServiceInZone,
  ServicesInLayoutPoint,
  ServicesInLayoutPointRole,
  ServicesInLayoutPointsOptions,
  ServicesInLayoutPointSet,
  ServicesInLayoutPointTrade,
  ServicesInPlanRegion,
  ServicesInRegion,
  ServicesInResult,
  ServicesInSpec,
} from "./services-in";
export type { CompareScannedServicesResult, CompareScannedServicesSpec, ScannedServiceOffset, ScannedServicePoint3, ScannedServiceResult, UnmodeledScanClusterResult } from "./services-scan-compare";
export type { ScannedServiceStatus } from "@permitzip/bim-lint";
export type { InsulationFitResult, InsulationFitSpec, InsulationPenetrationResult, InsulationPenetrationSpec };

/**
 * `checks`: the coordination check (clashes, clearances, documents) on the
 * model as the script has it so far, the same engine and rules the
 * Coordination panel and bim_lint_check run. Read only: a script decides
 * what to move and sends it with `ctx.edit`. When linked reference models
 * are attached to the run, clashes and clearances against linked obstacles
 * are checked by default (`includeLinked: false` disables them). A part
 * seated on a linked wall's face (`host.kind === "linked_wall_face"`) is no
 * clash with that wall while its body stays inside it; one that comes out of
 * the wall, and any other linked element it meets, still is.
 */

export const CLASH_TYPES = ["hard", "self", "soft", "penetrations", "clearance", "dedicated_space", "ceiling", "placement", "connectors", "junctions", "structure", "door_clearance", "drawings", "duplicates", "nearby_family", "structural_parts"] as const;
export type ClashType = (typeof CLASH_TYPES)[number];

/** An absent stair has no marker. */
export type StairArrivalCheck = Omit<StairArrivalResult, "point"> & { readonly point?: StairArrivalResult["point"] };

export interface StairContinuitySpec {
  /** Horizontal gap and elevation tolerance (default: project lint tolerance, 1/2 in.). */
  readonly tolerance?: Measure;
  /** Minimum continuous usable contact width across each stair edge (default: rule setting or full flight width). */
  readonly minUsableWidth?: Measure;
  /** When true, missing lower entry or upper exit bindings (unless exempt) report `unknown`. */
  readonly requireBothEnds?: boolean;
}

export type StairContinuityCheck =
  | StairContinuityResult
  | { readonly stairId: string; readonly status: "unknown"; readonly reason: string };

export type WallSlabContactEnd = FloorContactEnd;
export type WallSlabContactFace = FloorContactFace;
export type WallSlabContactIntent = FloorContactIntent;
export type WallSlabContactStatus = FloorContactStatus;
export type WallSlabContactGapKind = UnsupportedContactKind;
export type WallSlabContactBindingKind = FloorContactBindingKind;

export interface WallSlabContactSpanSpec {
  /** Start station along the wall from its start endpoint. */
  readonly from: Measure;
  /** End station along the wall from its start endpoint. */
  readonly to: Measure;
}

export interface WallSlabContactRequirementSpec {
  /** Wall element ID. */
  readonly wall: string;
  /** Slab element ID. */
  readonly slab: string;
  /** Wall end to check against the slab ("base" default, or "top"). */
  readonly end?: WallSlabContactEnd;
  /** Target slab face ("top" default for base, "underside" default for top; follows matching binding face when omitted). */
  readonly face?: WallSlabContactFace;
  /** Planned vertical offset from the target slab face (follows matching binding offset when omitted, else 0). */
  readonly offset?: Measure;
  /** Required station span along the wall from its start ("full" default, or `{ from, to }`). */
  readonly span?: "full" | WallSlabContactSpanSpec;
  /** Explicit intent: `"contact_required"` (default) verifies continuous contact, whereas `"elevation_only"` inspects an ordinary elevation binding without producing a failure. */
  readonly intent?: WallSlabContactIntent;
  /** Vertical clearance tolerance for this target (default: batch/project lint tolerance, 1/2 in.). */
  readonly tolerance?: Measure;
}

export interface WallSlabContactSpec {
  /** Single-target wall element ID (omit when passing `requirements`). */
  readonly wall?: string;
  /** Single-target slab element ID (omit when passing `requirements`). */
  readonly slab?: string;
  /** Wall end to check against the slab ("base" default, or "top"). Single-target mode. */
  readonly end?: WallSlabContactEnd;
  /** Target slab face. Single-target mode. */
  readonly face?: WallSlabContactFace;
  /** Planned vertical offset from the target slab face. Single-target mode. */
  readonly offset?: Measure;
  /** Required station span along the wall ("full" default, or `{ from, to }`). Single-target mode. */
  readonly span?: "full" | WallSlabContactSpanSpec;
  /** Explicit intent ("contact_required" default, or "elevation_only"). Single-target mode. */
  readonly intent?: WallSlabContactIntent;
  /** Vertical clearance tolerance (default: project lint tolerance, 1/2 in.). Applies to single target or as default for `requirements`. */
  readonly tolerance?: Measure;
  /** Batch list of wall-slab contact requirements to evaluate together (omit single-target fields when passing `requirements`). */
  readonly requirements?: readonly WallSlabContactRequirementSpec[];
}

export interface VerificationCoverageSpec {
  /** Rule set to evaluate ("coordination" by default, or "default", "documents", "issue"). */
  readonly ruleset?: Ruleset;
  /** Restrict to rules in these coordination categories (e.g. `["junctions"]`). */
  readonly types?: readonly ClashType[];
  /** "touched" (edited elements and their dependent junctions), "level", or "all" (default). */
  readonly scope?: ClashScope;
  /** Restrict coverage rows to one level (by id or name). */
  readonly level?: string;
  /** Restrict coverage rows to these element ids and connections depending on them. */
  readonly ids?: readonly string[];
  /** Horizontal gap and elevation tolerance (default: project lint tolerance, 1/2 in.). */
  readonly tolerance?: Measure;
  /** Rules to leave out (reported as disabled / `unknown` in coverage). */
  readonly skipRules?: readonly string[];
  /** Evaluate only these rule ids. */
  readonly onlyRules?: readonly string[];
  /** Session-only rule parameter overrides (e.g. `{ "architecture.stair_arrival": { require_both_ends: true } }`). */
  readonly ruleParams?: Readonly<Record<string, Readonly<Record<string, RuleParamValue>>>>;
}

export interface RawVerificationCoverageOptions {
  readonly partialModel?: boolean;
  readonly scope?: ClashScope;
  readonly ruleset?: Ruleset;
  readonly types?: readonly ClashType[];
  readonly level?: string;
  readonly ids?: readonly string[];
  readonly toleranceIn?: number;
  readonly skipRules?: readonly string[];
  readonly onlyRules?: readonly string[];
  readonly ruleParams?: Readonly<Record<string, Readonly<Record<string, RuleParamValue>>>>;
  readonly ruleParamBasis?: Readonly<Record<string, Readonly<Record<string, ValueBasisInput>>>>;
}

export const CLASH_DETAIL_LEVELS = ["summary", "compact", "full"] as const;
export type ClashDetailLevel = (typeof CLASH_DETAIL_LEVELS)[number];

export const CLASH_SCOPES = ["touched", "level", "all"] as const;
export type ClashScope = (typeof CLASH_SCOPES)[number];

/** The severities a clash check keeps, worst first (`minSeverity` / `min_severity`). */
export const CLASH_SEVERITIES = ["error", "warning", "info"] as const satisfies readonly Severity[];

/** Check stages that can apply per-stage severity floors (`author`, `review`, `issue`). */
export const CHECK_STAGES = CHECK_RULE_STAGES;
export type CheckStage = LintStage;
export type { RuleSettingStagePatch, StageSeverityFloors };

/** Words people send for a severity, and the severity each means. */
const SEVERITY_WORDS: Readonly<Record<string, Severity>> = {
  critical: "error", severe: "error", high: "error", major: "error", fatal: "error", blocking: "error", errors: "error",
  medium: "warning", moderate: "warning", minor: "warning", warn: "warning", warnings: "warning",
  low: "info", note: "info", notice: "info", information: "info", informational: "info", all: "info",
};

/** Words people send for a scope, and the scope each means. */
const SCOPE_WORDS: Readonly<Record<string, ClashScope>> = {
  changed: "touched", change: "touched", changes: "touched", edited: "touched", edits: "touched", modified: "touched",
  new: "touched", created: "touched", preview: "touched", diff: "touched", touch: "touched", mine: "touched",
  floor: "level", storey: "level", story: "level", levels: "level",
  model: "all", whole: "all", everything: "all", entire: "all", full: "all", global: "all", any: "all",
};

const SCOPE_MEANS: Readonly<Record<ClashScope, string>> = {
  touched: "what the script edited and what depends on it",
  level: "every finding on the level",
  all: "the whole model",
};

const alias = <T extends string>(words: Readonly<Record<string, T>>, key: string) => Object.hasOwn(words, key) ? words[key] : undefined;
const listed = (xs: readonly string[]) => xs.map((x) => `"${x}"`).join(", ");

/**
 * Why a clash check's `scope`, `minSeverity`, `types` or `detail` isn't one it
 * takes, in words that name the values it does take and the nearest one meant
 * ("hard" is a clash type, not a severity: did you mean min_severity: "error",
 * or types: ["hard"]?), or null when every value given is valid. `keys`
 * "tool" spells the fields as `bim_run_script`'s `clashes` option does
 * (`min_severity`); "script" as `checks.clashes` does (`minSeverity`).
 */
export function clashOptionsIssue(spec: { readonly scope?: unknown; readonly minSeverity?: unknown; readonly types?: unknown; readonly detail?: unknown; readonly offset?: unknown; readonly idPrefix?: unknown; readonly stage?: unknown }, keys: "tool" | "script" = "script"): string | null {
  const sev = keys === "tool" ? "min_severity" : "minSeverity";
  const problems: string[] = [];
  const word = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
  if (spec.minSeverity !== undefined && !(CLASH_SEVERITIES as readonly unknown[]).includes(spec.minSeverity)) {
    const given = word(spec.minSeverity);
    const head = `${sev} is the lowest severity to keep: ${listed(CLASH_SEVERITIES)}; ${JSON.stringify(spec.minSeverity)} isn't one.`;
    const asType = (CLASH_TYPES as readonly string[]).includes(given) ? given : null;
    const meant = alias(SEVERITY_WORDS, given) ?? nearestOf(given, CLASH_SEVERITIES);
    if (asType) problems.push(`${head} "${asType}" is a clash type, not a severity. Did you mean ${sev}: "error", or types: ["${asType}"]?`);
    else problems.push(`${head}${meant ? ` Did you mean ${sev}: "${meant}"?` : ""}`);
  }
  if (spec.scope !== undefined && !(CLASH_SCOPES as readonly unknown[]).includes(spec.scope)) {
    const given = word(spec.scope);
    const meant = alias(SCOPE_WORDS, given) ?? nearestOf(given, CLASH_SCOPES);
    problems.push(`scope is ${CLASH_SCOPES.map((s) => `"${s}" (${SCOPE_MEANS[s]})`).join(", ")}; ${JSON.stringify(spec.scope)} isn't one.${meant ? ` Did you mean scope: "${meant}"?` : ""}`);
  }
  if (spec.types !== undefined) {
    const list = Array.isArray(spec.types) ? spec.types : [spec.types];
    for (const t of list) {
      if ((CLASH_TYPES as readonly unknown[]).includes(t)) continue;
      const given = word(t);
      const asSeverity = (CLASH_SEVERITIES as readonly string[]).includes(given) ? given : (alias(SEVERITY_WORDS, given) ?? null);
      const meant = nearestOf(given.replace(/s$/, ""), CLASH_TYPES) ?? nearestOf(given, CLASH_TYPES);
      const hint = asSeverity ? ` "${given}" is a severity: did you mean ${sev}: "${asSeverity}"?` : meant ? ` Did you mean "${meant}"?` : "";
      problems.push(`types takes ${listed(CLASH_TYPES)}; ${JSON.stringify(t)} isn't one.${hint}`);
      break;
    }
    if (!Array.isArray(spec.types)) problems.push(`types is a list, e.g. types: [${JSON.stringify(spec.types)}].`);
  }
  if (spec.detail !== undefined && !(CLASH_DETAIL_LEVELS as readonly unknown[]).includes(spec.detail)) {
    const meant = nearestOf(word(spec.detail), CLASH_DETAIL_LEVELS);
    problems.push(`detail is ${listed(CLASH_DETAIL_LEVELS)}; ${JSON.stringify(spec.detail)} isn't one.${meant ? ` Did you mean detail: "${meant}"?` : ""}`);
  }
  if (spec.offset !== undefined && !(typeof spec.offset === "number" && Number.isSafeInteger(spec.offset) && spec.offset >= 0)) {
    problems.push(`offset is how many findings to skip: 0, or the ${keys === "tool" ? "next_offset" : "report's next_offset"} of the page before; ${JSON.stringify(spec.offset)} isn't one.`);
  }
  if (spec.idPrefix !== undefined && !(typeof spec.idPrefix === "string" && spec.idPrefix.length > 0)) {
    problems.push(`${keys === "tool" ? "id_prefix" : "idPrefix"} is the start of an element id, e.g. "duct-"; ${JSON.stringify(spec.idPrefix)} isn't one.`);
  }
  if (spec.stage !== undefined) {
    const stageErr = lintStageProblem(spec.stage);
    if (stageErr) {
      const meant = nearestOf(word(spec.stage), CHECK_STAGES);
      problems.push(`${stageErr}${meant ? ` Did you mean stage: "${meant}"?` : ""}`);
    }
  }
  return problems.length > 0 ? problems.join(" ") : null;
}

// These checks require a named top/base surface or end join. Geometric checks can run independently.
const WALL_ATTACHMENT_RULES = ["wall-junction-target", "wall-junction-coverage", "wall-junction-base-target", "wall-junction-clearance", "wall-floor-junction-clearance", "wall-top-slab-clearance", "wall-end-junction"];

// These reviews run only when requested by clash type or by the rule ID
// returned in a finding. Keep them out of ordinary coordination runs.
const REVIEWS_ON_REQUEST = [DUPLICATE_PIPE_RULE, NEARBY_FAMILY_RULE, STRUCTURAL_PART_RULE, layerThicknessRule, sweepWallRule];
const requestedReviews = (types: ReadonlySet<string> | null, only: readonly string[] | null | undefined) =>
  REVIEWS_ON_REQUEST.filter((rule) => types ? types.has(rule.id) : only?.includes(rule.id));

const RULES_FOR_TYPE: Readonly<Record<ClashType, readonly string[]>> = {
  duplicates: ["duplicate-footprint", DUPLICATE_PIPE_RULE.id],
  nearby_family: [NEARBY_FAMILY_RULE.id],
  // On request: drawn hardware can overlap on purpose. A cast-in piece that comes out of its host is the same question.
  structural_parts: [STRUCTURAL_PART_RULE.id, "cast-in-host"],
  hard: ["clash-hard"],
  self: ["clash-self"],
  soft: ["clash-soft"],
  penetrations: ["penetration"],
  // Mechanical also checks for missing air clearances and usable service space.
  clearance: ["clearance-intrusion", "equipment-air-clearance-missing", "equipment-service-space"],
  dedicated_space: ["dedicated-space-intrusion"],
  ceiling: ["duct-ceiling-clearance"],
  placement: ["outside-building", "floating-equipment", "buried-equipment", "no-host"],
  junctions: [...WALL_ATTACHMENT_RULES, "wall-top-structure-gap"],
  // "connector-open-end" is not a lint rule: one finding per open run end or free part connector, the
  // same ends checks.openEnds lists, so a connectors check never reports 0 while ends are open.
  connectors: ["connector-touching-not-joined", "connector-shape-size-mismatch", "connector-end-type-mismatch", "connector-service-mismatch", "connector-misplaced", "connector-open-end"],
  // Add-on rules join by their `coordinationGroup` (the Structural add-on's member clashes, bearing and beam ends on nothing).
  structure: [],
  // Contributed by the Architecture add-on (coordinationGroup "door_clearance"): Beams, MEP and components in a door's swing or landing
  // (architecture.door_clearance) or an exterior door's landing (architecture.exterior_door_landing), or close beside a landing (architecture.door_landing_side).
  door_clearance: [],
  drawings: ["off-linked-drawing"],
};

const SEVERITY_RANK: Readonly<Record<Severity, number>> = { error: 0, warning: 1, info: 2 };

export interface ClashCheckSpec {
  /** "coordination" (default: hard and soft clashes, clearances), "default", "documents" or "issue". */
  readonly ruleset?: Ruleset;
  /** Optional check stage ("author", "review", or "issue") that applies configured per-stage severity floors (raise-only; omitting stage preserves default behavior). */
  readonly stage?: CheckStage;
  /** Filter findings to specific clash categories ("hard", "self", "soft", "penetrations", "clearance", "dedicated_space", "ceiling", "placement", "connectors", "junctions", "structure": member against member, precast bearing and beam ends on nothing; "door_clearance": Beams, MEP and components in a door's swing or landing; "drawings": walls and columns off a linked CAD or vector PDF drawing; "duplicates": slabs, same-category parts or matching straight walls on one footprint and same-service pipes run twice; "nearby_family": same-level parts of one family under 1 m apart; "structural_parts": tendons, tie rods, bars and other structural parts against each other and against beams, columns and footings). */
  readonly types?: readonly ClashType[];
  /** Minimum severity to include ("error", "warning", or "info"). */
  readonly minSeverity?: Severity;
  /** "touched" (edited elements, the placed parts of an edited part type, and junctions that depend on them), "level", or "all" (default for checks.clashes). */
  readonly scope?: ClashScope;
  /** One level's findings only (its name). */
  readonly level?: string;
  /**
   * Only findings near these elements: within the scope radius (10 ft by default) of each one,
   * plus findings that depend on them. Scattered ids never widen the check to the span between them.
   * A finding near an id need not name it (two other pipes crossing within 10 ft of it): set
   * `involving: true` to keep only the findings that name one of the ids.
   */
  readonly ids?: readonly string[];
  /**
   * With `ids`: keep only the findings that name one of them as an element (the panel and the duct
   * in its dedicated space), not every finding near them. Default false.
   */
  readonly involving?: boolean;
  /** Only findings that name an element whose id starts with this, e.g. "m209-". The whole scope is still checked, so it narrows the list and its totals, not the time. */
  readonly idPrefix?: string;
  /** Include clashes and clearances against attached references (default true). Closed linked roof
   * and slab faces can disprove a static clearance-intrusion bounds overlap. Review remaining linked depths in section. */
  readonly includeLinked?: boolean;
  /**
   * How deep something may stand in the building (a wall, slab, roof, column, beam, a part classed as structure, or
   * a linked element other than MEP) before it is a hard clash, and the threshold for junction findings (default 1/2").
   * An overlap within it is listed as clash-soft. It doesn't apply between services and equipment (two pipes, two
   * parts, a duct and a part), or to a riser that catches the edge of its floor opening: those are a hard clash from
   * 0.1 mm deep.
   */
  readonly tolerance?: Measure;
  /** Minimum clearance between MEP services (default 1"). */
  readonly softClearance?: Measure;
  /** Minimum clearance to architecture/structure (default 2"). */
  readonly structureClearance?: Measure;
  /** Maximum findings to return: `checks.clashReport` default 20, `checks.clashes` default all; at most 1000 (`MAX_CLASH_FINDINGS`; a larger number is held to it and the report says so). */
  readonly maxFindings?: number;
  /** Rules to leave out. */
  readonly skipRules?: readonly string[];
  /**
   * Run these rules and no others (their ids, as `checks.rules` lists them). The check then costs
   * what those rules cost, so a code check on a large model fits inside a script run. With no
   * `ruleset` given, every rule set is searched ("issue"). A misspelt id is refused. Use "water-straight-drop" to review offsets below a domestic water main.
   * Use ["no-host"] for ceiling air terminals and any part whose type's hosting is "ceiling" (a sensor, a light): it finds
   * one with no ceiling, slab or roof at its height, or one above the ceiling. Ceilings are read at the part's centre.
   * Lights and electrical devices whose type has no hosting are counted in `not_checked`.
   * A named rule that can't run on this model (no ceilings, for this one) is listed with why: in the report's `not_run`,
   * or for `checks.clashes` in the run's report as "Rules that did not run". Other rules that can't run aren't listed.
   */
  readonly onlyRules?: readonly string[];
  /**
   * Parameters for this check only, by rule id, over the firm's and the project's stored values (`checks.rules`
   * lists each rule's parameters). For example `{ "architecture.door_clearance": { code_basis: "IBC 1010.1.5" } }`.
   * A rule or parameter that doesn't exist, or a value of the wrong type or out of range, is refused.
   */
  readonly ruleParams?: Readonly<Record<string, Readonly<Record<string, RuleParamValue>>>>;
  /**
   * Optional shared `ValueBasis` provenance for session-overridden rule parameters, keyed by rule id
   * then parameter name. When supplied (or stored in `checks.configureRules` `paramBasis`), the check
   * report surfaces `ruleBasis` and `basisSummary`.
   */
  readonly ruleParamBasis?: Readonly<Record<string, Readonly<Record<string, ValueBasisInput>>>>;
}

/** `checks.doorClearance`: which doors to check, and the depth of each landing or rolling door approach. */
export interface DoorClearanceSpec {
  /** Where the landing depth comes from: "IRC R311.3" (36 in., exterior doors) or "IBC 1010.1.5" (44 in. under the 2021 code); "IBC 1010.1.5 Exception" (36 in.) for Groups R-3 and U and within individual R-2 units. "IBC 1010.1.6" (44 in.) is the earlier section number. Default: the stored rule setting, else the building code and whole-building occupancy the model records, else IBC 1010.1.5, which each finding calls assumed. */
  readonly codeBasis?: DoorLandingBasis;
  /** Depth from each wall face. Overrides both the landing depth and the separate 60 in. approach warning for equipment. */
  readonly landingDepth?: Measure;
  /** How far past each jamb, beyond the door's width, to note what stands beside the landing (default 3 in., 0 for none). Never a warning or an error. */
  readonly widthAllowance?: Measure;
  /** "touched" (what this script edited), "level" or "all" (default). */
  readonly scope?: ClashScope;
  readonly level?: string;
  readonly ids?: readonly string[];
  /** With ids, keep only findings naming one of those elements. Default false also includes nearby findings. */
  readonly involving?: boolean;
  /** Check doors in attached linked IFC models too (default true when any is attached). */
  readonly includeLinked?: boolean;
  readonly minSeverity?: Severity;
  /** Maximum findings to return (default 100, capped like checks.clashes). */
  readonly maxFindings?: number;
}

export interface ClashReportSpec extends ClashCheckSpec {
  /** Compare against the input snapshot using the same scope and filters. */
  readonly compare?: boolean;
  /** Response verbosity: "summary" (counts only), "compact" (rule/severity/elements/level/message), or "full" (adds coordinates & fix hints). Default "compact". */
  readonly detail?: ClashDetailLevel;
  /**
   * Skip this many findings, to read a long list in parts: the report's `next_offset` is the next one's.
   * The order is the same on every call with the same model and options (worst first, then by finding id).
   */
  readonly offset?: number;
  /** Include per-connection verification coverage (`verification_coverage`), evaluated before severity and finding filters. */
  readonly verificationCoverage?: boolean;
}

export interface RawClashReportOptions {
  /** The host supplied only one level or zone, independent of the report filter. */
  readonly partialModel?: boolean;
  /** Names of linked models the host couldn't read. */
  readonly linkedUnread?: readonly string[];
  /** Compare against the input snapshot using the same scope and filters. */
  readonly compare?: boolean;
  /** Include per-connection verification coverage (`verification_coverage`) alongside findings. */
  readonly verificationCoverage?: boolean;
  readonly scope?: ClashScope;
  readonly ruleset?: Ruleset;
  readonly stage?: CheckStage;
  readonly types?: readonly ClashType[];
  readonly minSeverity?: Severity;
  readonly detail?: ClashDetailLevel;
  readonly level?: string;
  readonly ids?: readonly string[];
  readonly involving?: boolean;
  readonly idPrefix?: string;
  readonly offset?: number;
  readonly includeLinked?: boolean;
  readonly toleranceIn?: number;
  readonly softClearanceIn?: number;
  readonly structureClearanceIn?: number;
  readonly maxFindings?: number;
  readonly skipRules?: readonly string[];
  readonly onlyRules?: readonly string[];
  readonly ruleParams?: Readonly<Record<string, Readonly<Record<string, RuleParamValue>>>>;
  readonly ruleParamBasis?: Readonly<Record<string, Readonly<Record<string, ValueBasisInput>>>>;
}

/** One check rule as `checks.rules` lists it: what it is, what it ships with, and what is in force on this model. */
export interface CheckRuleInfo {
  /** What `onlyRules` and `skipRules` take, and what a finding's `rule` says. */
  readonly id: string;
  /** Plain words: what it flags, with its code clause when it has one. */
  readonly title: string;
  /** The severity in force: the rule's own, unless the firm or the project set another. */
  readonly severity: Severity;
  /** The severity the rule ships with. */
  readonly defaultSeverity: Severity;
  /** Effective per-stage severity floors (`author`, `review`, `issue`) when set. */
  readonly stages?: StageSeverityFloors;
  /** True when the rule must be available to run (failing with an error finding when unavailable). */
  readonly requireAvailable?: boolean;
  readonly version: number;
  /** The rule's group ("coordination", "systems", "documents", an add-on's own name, ...). */
  readonly pack: string;
  /** "kernel" for a built-in rule, "addon" for one an add-on contributes. */
  readonly source: "kernel" | "addon";
  /** What it runs on: each element, each pipe or duct system, each document, or an edit. */
  readonly scope: "element" | "system" | "document" | "edit";
  /** The rule sets that run it, as shipped. */
  readonly rulesets: readonly Ruleset[];
  /** Whether the rule set asked about (`ruleset`, default "default") includes it. */
  readonly inRuleset: boolean;
  /** Whether it runs in that rule set on this model, after the stored settings. */
  readonly enabled: boolean;
  /** The stored layers that set something on it, lowest first; empty when it runs as shipped. */
  readonly setBy: readonly RuleSettingSource[];
  /** Each declared parameter: type, default, unit, range, description, and the value in force. */
  readonly parameters: readonly RuleParamEntry[];
  /** Where the limits it checks against are set when they are not its own parameters (another rule's settings, a script read), in plain words. */
  readonly limits?: string;
}

export interface CheckRulesSpec {
  /** Only rules whose id or title contains every word given ("vent", "trap arm", "IPC 912"). */
  readonly search?: string;
  /** Only rules this rule set runs; `enabled` is worked out for it. Absent: every rule, with `enabled` for "default". */
  readonly ruleset?: Ruleset;
  /** Only rules of this pack ("coordination", "systems", an add-on's namespace). */
  readonly pack?: string;
  /** Only these rule ids. */
  readonly ids?: readonly string[];
  /** Only rules the model's stored settings change. */
  readonly changedOnly?: boolean;
  /** Optional check stage ("author", "review", or "issue") to evaluate each rule's effective severity floor at that stage. */
  readonly stage?: CheckStage;
}

export interface CompactClashFinding {
  readonly rule: string;
  readonly severity: Severity;
  /** The elements the finding names, as on a full finding (`Finding.elementIds`). */
  readonly elementIds: readonly string[];
  /** The same list as `elementIds`, kept for scripts that read it. */
  readonly elements: readonly string[];
  readonly linked?: readonly LinkedRef[];
  readonly level: string;
  readonly message: string;
  /** What the rule reviewed when that is not a model element (a library code, a saved table, a pricing baseline); part of the finding's id. */
  readonly subject?: string;
  /** The severity the rule itself gave it, when a firm, project or session setting changed it. */
  readonly severityFrom?: Severity;
  /** Who changed that severity, lowest layer first. */
  readonly setBy?: readonly ("firm" | "project" | "session")[];
}

/** What a clash report was narrowed by, beside its scope. */
export type ClashFilter = "types" | "severity" | "level" | "ids" | "id prefix" | "rules" | "skipped rules";

function clashFilters(options: RawClashReportOptions): ClashFilter[] {
  const given: readonly (readonly [ClashFilter, boolean])[] = [
    ["types", (options.types?.length ?? 0) > 0],
    ["severity", options.minSeverity !== undefined && options.minSeverity !== "info"],
    ["level", options.level !== undefined],
    ["ids", (options.ids?.length ?? 0) > 0],
    ["id prefix", options.idPrefix !== undefined],
    ["rules", options.onlyRules !== undefined],
    ["skipped rules", (options.skipRules?.length ?? 0) > 0],
  ];
  return given.flatMap(([name, on]) => (on ? [name] : []));
}

/** What held a clash check to part of the model. */
export type ClashCoverageLimit = "touched elements" | "ids" | "level" | "id prefix" | "partial read";

/** Which elements a clash check looked at. It says nothing about rules or severities left out (`filtered_by`) or linked models (`linked_unread`). */
export interface ClashCoverage {
  /** Every element of this model was looked at. False: a total of 0 does not clear the model. */
  readonly whole_model: boolean;
  /** What held the check to part of the model. Absent for the whole model. */
  readonly limited_by?: readonly ClashCoverageLimit[];
  /** With "touched elements" or "ids": how many elements of this model the check started from. */
  readonly elements?: number;
  /** For a limited check: what was looked at, in plain words. */
  readonly looked_at?: string;
  /** For a limited check that found nothing: that its 0 does not clear the model. */
  readonly note?: string;
  /** For a limited check: how to run the same rules on the whole model. */
  readonly whole_model_check?: string;
}

export interface ClashReport {
  /** With compare, counts before truncation. Details list new, then resolved, then retained findings. */
  readonly changes?: {
    readonly introduced: number;
    readonly retained: number;
    readonly resolved: number;
    /** Pass this as offset to continue the changes list, which also includes resolved findings. */
    readonly next_offset?: number;
    readonly findings?: readonly (CompactClashFinding & { readonly change: "introduced" | "retained" | "resolved" })[];
  };
  readonly warning?: string;
  readonly scope: ClashScope;
  /** Whether the whole model was checked, and if not, what limited it. */
  readonly coverage: ClashCoverage;
  readonly detail: ClashDetailLevel;
  /** Every finding that passes the filters, listed or not. */
  readonly total: number;
  /** The filters `total`, the counts and the list are held to. Absent: none, so `total` is the scope's every finding. */
  readonly filtered_by?: readonly ClashFilter[];
  readonly shown: number;
  /** How many findings were skipped before the first one listed. Absent: none. */
  readonly offset?: number;
  /** More findings remain: ask again with this `offset`. Absent: the list reaches the last one. */
  readonly next_offset?: number;
  /** With `offset` or `next_offset`: the model revision this part was read at. Parts read at different revisions can miss or repeat a finding, so start again from the first. */
  readonly revision?: number;
  readonly include_linked?: boolean;
  readonly linked_models?: number;
  /** Linked models the host couldn't read, by name: a 0 says nothing about them. Absent: none known. */
  readonly linked_unread?: readonly string[];
  readonly by_severity: { readonly error: number; readonly warning: number; readonly info: number };
  readonly by_rule: Readonly<Record<string, number>>;
  /** With `ids`: how the findings were narrowed ("near" or "involving" them), how many ids were given, and the ids the model doesn't have (they narrow nothing). */
  readonly ids?: { readonly match: "near" | "involving"; readonly given: number; readonly notFound?: readonly string[] };
  /** Rules this check skipped because the firm's or the project's stored settings turned them off, with who and why. Absent: none. */
  readonly turned_off?: readonly RuleTurnedOff[];
  /** Rules named in `onlyRules` that did not run, with why (nothing for them in this model, or `types` leaves them out), so a 0 is not a pass. Absent: every named rule ran. */
  readonly not_run?: readonly RuleNotRun[];
  /** Check types that could not run on part of the scope (e.g. walls with no named junction), so a 0 is not a pass. Absent: none. */
  readonly not_checked?: readonly ClashNotChecked[];
  /** Per-connection verification coverage evaluated before finding/severity filters (present when `verificationCoverage: true`). */
  readonly verification_coverage?: VerificationCoverageReport;
  /** Overridden rule parameters evaluated in this check with their `ValueBasis` provenance (present when any evaluated rule carries `paramBasis`). */
  readonly ruleBasis?: readonly RuleParamBasisEntry[];
  /** Shared kernel `ValueBasis` rollup across `ruleBasis` (present when any evaluated rule carries `paramBasis`). */
  readonly basisSummary?: BasisRollup;
  readonly findings?: readonly (CompactClashFinding | Finding)[];
}

const IN_PER_MM = 1 / 25.4;

function inches(m: Measure, what: string): number {
  if (m.kind !== "length") throw new Error(`${what} is a length; the value given is a ${m.kind}.`);
  refuseExtraUnit(m, what);
  return measureIn(m, "mm") * IN_PER_MM;
}

const ALL_RULESETS: readonly Ruleset[] = RULESETS;

/** The rule sets that run each rule. */
function rulesetsByRule(): ReadonlyMap<string, readonly Ruleset[]> {
  const out = new Map<string, Ruleset[]>();
  for (const ruleset of ALL_RULESETS) {
    for (const rule of rulesFor(activeLintRules(), readLintConfig({ ruleset }))) {
      const list = out.get(rule.id);
      if (list) list.push(ruleset);
      else out.set(rule.id, [ruleset]);
    }
  }
  return out;
}

/**
 * The check rules, with what each flags and what is in force on `model`: the
 * firm's and the project's stored settings applied over what ships. One list
 * for every use: reading rule ids to name in `onlyRules`, and reading or
 * changing a rule's severity and parameters.
 */
export function listCheckRules(model: Pick<ModelState, "elements">, spec: CheckRulesSpec = {}): readonly CheckRuleInfo[] {
  const stageProblem = lintStageProblem(spec.stage);
  if (stageProblem) throw new ScriptBuildError(`checks.rules: ${stageProblem}`);
  const words = (spec.search ?? "").toLowerCase().split(/\s+/).filter((w) => w.length > 0);
  const sets = rulesetsByRule();
  const session = readLintConfig({ ruleset: spec.ruleset ?? "default", ...(spec.stage !== undefined ? { stage: spec.stage } : {}) });
  const builtin = new Set(ALL_RULES.map((r) => r.id));
  const sources = ruleSettingSources(model, session);
  const only = spec.ids && spec.ids.length > 0 ? new Set(spec.ids) : null;
  const out: CheckRuleInfo[] = [];
  // Include every id accepted by onlyRules, without making a named-only
  // review look enabled in a normal rule set.
  const available = [...activeLintRules(), ...REVIEWS_ON_REQUEST];
  for (const e of inspectLintRules(available, effectiveLintConfig(model, session), builtin, sources)) {
    const rulesets = sets.get(e.id) ?? [];
    if (spec.ruleset && !rulesets.includes(spec.ruleset)) continue;
    if (only && !only.has(e.id)) continue;
    if (spec.pack && e.pack !== spec.pack) continue;
    if (spec.changedOnly && (e.setBy?.length ?? 0) === 0) continue;
    const text = `${e.id} ${e.title}`.toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    out.push({
      id: e.id,
      title: e.title,
      severity: e.severity,
      defaultSeverity: e.defaultSeverity,
      ...(e.stages ? { stages: e.stages } : {}),
      ...(e.requireAvailable !== undefined ? { requireAvailable: e.requireAvailable } : {}),
      version: e.version,
      pack: e.pack,
      source: e.source,
      scope: e.scope,
      rulesets,
      inRuleset: sets.has(e.id) && e.inRuleset,
      enabled: sets.has(e.id) && e.enabled,
      setBy: e.setBy ?? [],
      parameters: e.parameters,
      ...(e.limits ? { limits: e.limits } : {}),
    });
  }
  return out;
}

/** `ruleParams` and `ruleParamBasis` as the session layer of rule settings: every rule named, every parameter declared and in range, every basis valid. */
function sessionRuleParams(
  params: RawClashReportOptions["ruleParams"],
  paramBasis?: RawClashReportOptions["ruleParamBasis"],
): Record<string, { readonly params?: Readonly<Record<string, RuleParamValue>>; readonly paramBasis?: Readonly<Record<string, ValueBasisInput>> }> | undefined {
  if (params === undefined && paramBasis === undefined) return undefined;
  const rules = new Map([...activeLintRules(), ...REVIEWS_ON_REQUEST].map((r) => [r.id, r]));
  const out: Record<string, { params?: Readonly<Record<string, RuleParamValue>>; paramBasis?: Readonly<Record<string, ValueBasisInput>> }> = {};
  if (params !== undefined) {
    for (const [id, values] of Object.entries(params)) {
      const rule = rules.get(id);
      if (!rule) throw new ScriptBuildError(`ruleParams names "${id}", which is no check rule. checks.rules(ctx, { search }) lists the rule ids.`);
      const declared = Object.keys(rule.params ?? {});
      const unknown = Object.keys(values).find((k) => !declared.includes(k));
      if (unknown !== undefined) {
        throw new ScriptBuildError(`${id} has no parameter "${unknown}". ${declared.length > 0 ? `It takes ${declared.join(", ")}.` : "It takes none."}`);
      }
      const problems = ruleOverrideProblems(rule, { params: values });
      if (problems.length > 0) throw new ScriptBuildError(`ruleParams for ${id}: ${problems[0]}`);
      out[id] = { ...(out[id] ?? {}), params: { ...values } };
    }
  }
  if (paramBasis !== undefined) {
    if (!paramBasis || typeof paramBasis !== "object" || Array.isArray(paramBasis)) {
      throw new ScriptBuildError("ruleParamBasis must be an object keyed by rule id.");
    }
    for (const [id, bases] of Object.entries(paramBasis)) {
      const rule = rules.get(id);
      if (!rule) throw new ScriptBuildError(`ruleParamBasis names "${id}", which is no check rule. checks.rules(ctx, { search }) lists the rule ids.`);
      if (!bases || typeof bases !== "object" || Array.isArray(bases)) {
        throw new ScriptBuildError(`ruleParamBasis for ${id} must be an object keyed by parameter name.`);
      }
      const declared = Object.keys(rule.params ?? {});
      for (const [name, basis] of Object.entries(bases)) {
        if (!declared.includes(name)) {
          throw new ScriptBuildError(`${id} has no parameter "${name}" for ruleParamBasis. ${declared.length > 0 ? `It takes ${declared.join(", ")}.` : "It takes none."}`);
        }
        const problem = valueBasisProblem(basis);
        if (problem) throw new ScriptBuildError(`ruleParamBasis for ${id}.${name}: ${problem}`);
      }
      out[id] = { ...(out[id] ?? {}), paramBasis: { ...bases } };
    }
  }
  return out;
}

/** Rule parameter `ValueBasis` rollup for the rules evaluated by these clash options; null when no rule carries any `paramBasis`. */
function clashRuleParamBasis(model: ModelState, options: RawClashReportOptions): LintRuleBasisReport | null {
  const ruleset: Ruleset = options.ruleset ?? (options.onlyRules ? "issue" : "coordination");
  const named = namedRules(model, options.onlyRules, options.ruleset, options.skipRules ?? []);
  const sessionParams = sessionRuleParams(options.ruleParams, options.ruleParamBasis);
  const sessionOverrides: Record<string, { readonly enabled?: boolean; readonly params?: Readonly<Record<string, RuleParamValue>>; readonly paramBasis?: Readonly<Record<string, ValueBasisInput>> }> = { ...(sessionParams ?? {}) };
  for (const id of named?.extraEnabled ?? []) {
    sessionOverrides[id] = { ...(sessionOverrides[id] ?? {}), enabled: true };
  }
  const config = readLintConfig({
    ruleset,
    ...(options.skipRules ? { disabled_rules: [...options.skipRules] } : {}),
    ...(Object.keys(sessionOverrides).length > 0 ? { rule_overrides: sessionOverrides } : {}),
  });
  const types = allowedRules(options.types);
  const only = named ? new Set(named.ids) : null;
  const candidates = [...activeLintRules(), ...requestedReviews(types, options.onlyRules)];
  const active = rulesFor(candidates, effectiveLintConfig(model, config))
    .filter((r) => (!types || types.has(r.id)) && (!only || only.has(r.id)));
  return evaluateRuleParamBasis(model, config, active);
}

/** `onlyRules` as the check takes it: every name a rule this rule set runs, or a refusal that says which name is wrong and what is close. */
function namedRules(model: ModelState, only: readonly string[] | undefined, explicitRuleset: Ruleset | undefined, disabled: readonly string[]): { readonly ids: readonly string[]; readonly extraEnabled: readonly string[] } | null {
  if (only === undefined) return null;
  if (only.length === 0) throw new ScriptBuildError("onlyRules is empty: name at least one rule (checks.rules(ctx) lists them), or leave onlyRules out to run the whole rule set.");
  const all = [...activeLintRules(), ...REVIEWS_ON_REQUEST];
  const known = new Set(all.map((r) => r.id));
  const unknown = only.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    const first = unknown[0] as string;
    const stem = first.toLowerCase().split(/[-_.\s]+/).filter((w) => w.length > 2);
    const near = all.filter((r) => stem.some((w) => r.id.toLowerCase().includes(w))).map((r) => r.id).slice(0, 6);
    throw new ScriptBuildError(`No check rule is named "${first}".${near.length > 0 ? ` Close: ${near.join(", ")}.` : ""} checks.rules(ctx, { search }) lists the rule ids.`);
  }
  const ruleset: Ruleset = explicitRuleset ?? "issue";
  const config = effectiveLintConfig(model, readLintConfig({ ruleset, disabled_rules: [...disabled] }));
  for (const id of only) {
    if (disabled.includes(id)) throw new ScriptBuildError(`"${id}" is in both onlyRules and skipRules.`);
    if (config.rule_overrides?.[id]?.enabled === false) {
      throw new ScriptBuildError(`"${id}" is disabled in the saved rule settings. Check its source with checks.rules(ctx) before requesting it.`);
    }
  }
  const allById = new Map(all.map((r) => [r.id, r]));
  const running = new Set(rulesFor(all, config).map((r) => r.id));
  const extraEnabled: string[] = [];
  const off: string[] = [];
  for (const id of only) {
    if (running.has(id)) continue;
    if (allById.get(id)?.offByDefault) extraEnabled.push(id);
    else off.push(id);
  }
  if (off.length > 0) {
    if (explicitRuleset === undefined) {
      const sets = rulesetsByRule();
      const stillOff: string[] = [];
      for (const id of off) {
        if ((sets.get(id)?.length ?? 0) > 0) extraEnabled.push(id);
        else stillOff.push(id);
      }
      if (stillOff.length > 0) {
        throw new ScriptBuildError(`The "${ruleset}" rule set doesn't run "${stillOff[0]}". Leave ruleset out (onlyRules then searches every rule set) or use ruleset: "issue".`);
      }
    } else {
      const sets = rulesetsByRule().get(off[0] as string);
      const hint = sets && sets.length > 0 ? ` Try ruleset: "${sets[0]}" or leave ruleset out (onlyRules then searches every rule set).` : ' Leave ruleset out (onlyRules then searches every rule set) or use ruleset: "issue".';
      throw new ScriptBuildError(`The "${ruleset}" rule set doesn't run "${off[0]}".${hint}`);
    }
  }
  return { ids: [...new Set(only)], extraEnabled: [...new Set(extraEnabled)] };
}

/**
 * The rules a check with these options would run but skips because the firm's
 * or the project's stored settings turned them off. A check result lists them,
 * so a rule a setting removed never just disappears from the results.
 */
export function clashRulesTurnedOff(model: ModelState, options: RawClashReportOptions = {}): readonly RuleTurnedOff[] {
  const ruleset: Ruleset = options.ruleset ?? (options.onlyRules ? "issue" : "coordination");
  const config = readLintConfig({ ruleset, ...(options.skipRules ? { disabled_rules: [...options.skipRules] } : {}) });
  const types = allowedRules(options.types);
  const only = options.onlyRules ? new Set(options.onlyRules) : null;
  const candidates = [...activeLintRules(), ...requestedReviews(types, options.onlyRules)].filter((r) => (!types || types.has(r.id)) && (!only || only.has(r.id)));
  const turnedOff = rulesTurnedOff(model, config, candidates);
  if (options.ruleset !== undefined || !only) return turnedOff;
  const seen = new Set(turnedOff.map((t) => t.rule));
  const extra = candidates.filter((r) => !seen.has(r.id) && r.constructability !== undefined);
  if (extra.length === 0) return turnedOff;
  return [...turnedOff, ...rulesTurnedOff(model, { ...config, ruleset: "constructability" }, extra)];
}

/** The rules behind some clash types: what a finding's `rule` can say. */
export const clashRuleIds = (types: readonly ClashType[]): ReadonlySet<string> => allowedRules(types) ?? new Set();

function allowedRules(types: readonly ClashType[] | undefined): ReadonlySet<string> | null {
  if (!types || types.length === 0) return null;
  const out = new Set<string>();
  for (const t of types) {
    const list = RULES_FOR_TYPE[t];
    if (list) for (const r of list) out.add(r);
  }
  for (const rule of activeLintRules()) {
    if (rule.coordinationGroup && types.includes(rule.coordinationGroup)) out.add(rule.id);
    if (rule.previewOnPlacement && types.includes("placement")) out.add(rule.id);
    if (rule.hardClash && types.includes("hard")) out.add(rule.id);
  }
  return out;
}

/** The check type a rule belongs to: its own group, else the first type that runs it. Undefined for a rule only its name reaches. */
function typeOfRule(rule: Pick<RuleDef, "id" | "coordinationGroup">): ClashType | undefined {
  return CLASH_TYPES.find((type) => type === rule.coordinationGroup) ?? CLASH_TYPES.find((type) => allowedRules([type])?.has(rule.id));
}

/** Kinds with no body, that size, place or type nothing with one: drawings, and records of what was asked or decided. */
const BODILESS_KINDS: ReadonlySet<string> = new Set([
  "view", "view_template", "sheet", "sheet_set", "viewport", "tag", "dimension", "drawing_item",
  "determination", "question", "requirement_state", "observation", "issued_artifact", "review_assignment",
]);

/**
 * Whether a check with these options could answer differently after an edit to
 * records of `kinds` only. False for a sheet title or a text note, so a host
 * can skip indexing the whole model. An unknown kind, or a rule that reads
 * one of them, is checked.
 */
export function clashChecksRead(model: ModelState, options: RawClashReportOptions, kinds: Iterable<string>): boolean {
  const asked = [...new Set(kinds)];
  if (asked.some((kind) => !BODILESS_KINDS.has(kind))) return true;
  if (asked.length === 0) return false;
  const types = allowedRules(options.types);
  const only = options.onlyRules ? new Set(options.onlyRules) : null;
  const config = readLintConfig({ ruleset: options.ruleset ?? (only ? "issue" : "coordination"), ...(options.skipRules ? { disabled_rules: [...options.skipRules] } : {}) });
  return rulesFor([...activeLintRules(), ...REVIEWS_ON_REQUEST], effectiveLintConfig(model, config))
    .filter((rule) => (!types || types.has(rule.id)) && (!only || only.has(rule.id)))
    .some((rule) => !rule.kinds || [...rule.kinds, ...(rule.reads ?? [])].some((kind) => asked.includes(kind)));
}

/** Named inputs for a scoped host to look up under the model's installed add-ons. */
export function junctionInputRules() {
  return activeLintRules().flatMap(rule =>
    rule.coordinationGroup === "junctions" && rule.kinds && rule.dependencyIds
      ? [{ kinds: rule.kinds, reads: rule.reads, dependencyIds: rule.dependencyIds, requiresArrivalSlab: rule.id === STAIR_ARRIVAL_RULE }]
      : []);
}

/** Use the same selection when loading a scoped preview and filtering its findings.
 * Removed or rehosted cuts and former level-name matches can vanish from the new inputs.
 * The old records are lookup keys only. Always measure the edited model. */
export function junctionInputFilter(model: ModelState, ids: ReadonlySet<string>, before?: ModelState) {
  const lostInput = before && [...ids].some(id => {
    const old = before.elements[id], next = model.elements[id];
    if (old?.kind === "level") return next?.kind !== "level" || old.name !== next.name;
    const host = hostIdOf(old);
    return host !== null && host !== hostIdOf(next);
  });
  const selected = (id: string) => ids.has(id);
  return (el: BimElement, inputs: ReturnType<typeof junctionInputRules>[number]["dependencyIds"], current = inputs(model, el)) =>
    ids.has(el.id) || current.some(selected) ||
    !!(lostInput && inputs(before, before.elements[el.id] ?? el).some(selected));
}

function reportLevel(model: ModelState, ref: string) {
  const q = ref.trim().toLowerCase();
  return elementsOfKind(model.elements, "level").find(el => el.id.toLowerCase() === q || el.name.toLowerCase() === q);
}

/** Match the same level by id or name when loading a scoped report and filtering its findings. */
export function clashLevelName(model: ModelState, ref: string): string {
  return reportLevel(model, ref)?.name ?? ref.trim();
}

/** Runs `@permitzip/bim-lint` on `model` with configurable clash types, severity, scope, tolerances and cap. */
export function evaluateClashes(
  model: ModelState,
  options: RawClashReportOptions = {},
  touchedIds: readonly string[] = [],
  input?: ModelSlice | ModelState,
  linkedSources?: readonly LinkedSurfaceSource[],
): readonly Finding[] {
  return finish(clashSteps(model, options, touchedIds, input, linkedSources));
}

/** One index for many checks of a model and its trial copies. It follows each copy's own changes. */
export interface TrialClashIndex {
  at?: {
    readonly engine: LintEngine; readonly model: ModelState; readonly linked: readonly LinkedSurfaceSource[];
    /** The rules the index was made for, by id, or null for every rule in force. */
    readonly rules: string | null;
    /** What it has already answered on this very model. Dropped with the first edit. */
    readonly answers?: ClashAnswers;
  };
  /** Set where the same question may be asked again: a running script. */
  readonly keepAnswers?: true;
}

/** One check's findings, and what it said of the rules on the way. */
interface ClashAnswer {
  readonly findings: readonly Finding[];
  readonly unavailable: readonly RuleNotRun[];
  readonly checked: readonly string[];
  readonly belowThreshold: readonly string[];
}
/** By the question asked. `shapes`: a part's shape can load with no edit to say so. */
interface ClashAnswers {
  readonly shapes: string;
  readonly input: ModelSlice | ModelState | undefined;
  readonly sources: readonly LinkedSurfaceSource[] | undefined;
  readonly byQuestion: Map<string, ClashAnswer>;
}
/** More questions than a script asks of one state. Each holds only its findings. */
const MOST_KEPT_ANSWERS = 16;

/** Each running script's own index. Another script, run or model never sees it. */
const SCRIPT_INDEX = new WeakMap<ScriptContext, TrialClashIndex>();
function scriptIndexOf(ctx: ScriptContext): TrialClashIndex {
  let held = SCRIPT_INDEX.get(ctx);
  if (!held) SCRIPT_INDEX.set(ctx, held = { keepAnswers: true });
  return held;
}

/** `evaluateClashes` on one of many trial copies. Only what differs from the copy checked before is indexed again: its own records, and the linked models when they aren't the same ones. */
export function evaluateTrialClashes(model: ModelState, options: RawClashReportOptions, trials: TrialClashIndex, linkedSources?: readonly LinkedSurfaceSource[], input?: ModelSlice): readonly Finding[] {
  return finish(scopedClashSteps(model, options, [], input, linkedSources, undefined, undefined, undefined, undefined, trials));
}

/** Lets the check of one state of a model take what it can from the index of the state checked just before it. */
export interface ClashIndexReuse {
  /** Every record that differs between the two states. */
  readonly changedIds: ReadonlySet<string>;
  /** Set by each check for the next one. */
  last?: LintEngine;
}

/** `evaluateClashes` in small steps, for a host that must let other work in between. */
export function* clashSteps(
  model: ModelState,
  options: RawClashReportOptions = {},
  touchedIds: readonly string[] = [],
  input?: ModelSlice | ModelState,
  linkedSources?: readonly LinkedSurfaceSource[],
  reuse?: ClashIndexReuse,
): Steps<readonly Finding[]> {
  const scoped = touchedScopeOf(model, options, touchedIds)?.ids ?? touchedIds;
  return yield* scopedClashSteps(model, options, scoped, input, linkedSources, undefined, undefined, undefined, reuse);
}

/** One empty list, so checks without linked models all name the same one. */
const NO_LINKED: readonly LinkedSurfaceSource[] = [];

// Re-expanding a bounded scope would add the next page of instances while
// the report and junction preload still describe only the first page.
function* scopedClashSteps(
  model: ModelState,
  options: RawClashReportOptions,
  scoped: readonly string[],
  input?: ModelSlice | ModelState,
  linkedSources?: readonly LinkedSurfaceSource[],
  unavailable?: RuleNotRun[],
  belowThreshold?: Set<string>,
  checked?: Set<string>,
  reuse?: ClashIndexReuse,
  trials?: TrialClashIndex,
): Steps<readonly Finding[]> {
  if (!trials?.keepAnswers) return yield* freshClashSteps(model, options, scoped, input, linkedSources, unavailable, belowThreshold, checked, reuse, trials);
  const question = JSON.stringify([options, scoped]);
  const shapes = partGeometryEpoch();
  // A different slice can change the policy or omit a linked model even without an edit.
  const prior = trials.at?.model === model ? trials.at.answers : undefined;
  const same = prior?.shapes === shapes && prior.input === input && prior.sources === linkedSources ? prior : undefined;
  const held = same?.byQuestion.get(question);
  const answer = held ?? (yield* (function* (): Steps<ClashAnswer> {
    const said = { unavailable: [] as RuleNotRun[], belowThreshold: new Set<string>(), checked: new Set<string>() };
    const findings = yield* freshClashSteps(model, options, scoped, input, linkedSources, said.unavailable, said.belowThreshold, said.checked, reuse, trials);
    return { findings, unavailable: said.unavailable, checked: [...said.checked], belowThreshold: [...said.belowThreshold] };
  })());
  const at = trials.at;
  if (!held && at?.model === model) {
    const answers = same && same.byQuestion.size < MOST_KEPT_ANSWERS ? same : { shapes, input, sources: linkedSources, byQuestion: new Map<string, ClashAnswer>() };
    answers.byQuestion.set(question, answer);
    trials.at = { ...at, answers };
  }
  for (const row of answer.unavailable) unavailable?.push({ ...row });
  for (const id of answer.checked) checked?.add(id);
  for (const key of answer.belowThreshold) belowThreshold?.add(key);
  // A script owns the list it gets, and may change it. The kept one stays as it was found.
  return structuredClone(answer.findings);
}

function* freshClashSteps(
  model: ModelState,
  options: RawClashReportOptions,
  scoped: readonly string[],
  input?: ModelSlice | ModelState,
  linkedSources?: readonly LinkedSurfaceSource[],
  unavailable?: RuleNotRun[],
  belowThreshold?: Set<string>,
  checked?: Set<string>,
  reuse?: ClashIndexReuse,
  trials?: TrialClashIndex,
): Steps<readonly Finding[]> {
  const scope: ClashScope = options.scope ?? "all";
  const ids =
    options.ids && options.ids.length > 0
      ? options.ids
      : scope === "touched"
        ? scoped
        : undefined;
  // Named rules are looked for in every rule set unless the script names one.
  const ruleset: Ruleset = options.ruleset ?? (options.onlyRules ? "issue" : "coordination");
  const named = namedRules(model, options.onlyRules, options.ruleset, options.skipRules ?? []);
  const only = named?.ids ?? null;
  if (scope === "touched" && (!ids || ids.length === 0)) return [];

  const slice = input && "format" in input ? input : undefined;
  const resolvedLinked = linkedSources ?? slice?.linkedSources ?? [];
  const effectiveIncludeLinked = options.includeLinked !== false && resolvedLinked.length > 0;
  const linkedInForce = effectiveIncludeLinked ? resolvedLinked : NO_LINKED;

  const sessionParams = sessionRuleParams(options.ruleParams, options.ruleParamBasis);
  const sessionOverrides: Record<string, { readonly enabled?: boolean; readonly params?: Readonly<Record<string, RuleParamValue>>; readonly paramBasis?: Readonly<Record<string, ValueBasisInput>> }> = { ...(sessionParams ?? {}) };
  for (const id of named?.extraEnabled ?? []) {
    sessionOverrides[id] = { ...(sessionOverrides[id] ?? {}), enabled: true };
  }
  const config = readLintConfig({
    ruleset,
    include_linked: effectiveIncludeLinked,
    ...(options.stage !== undefined ? { stage: options.stage } : {}),
    ...(options.toleranceIn !== undefined ? { tolerance_in: options.toleranceIn } : {}),
    ...(options.softClearanceIn !== undefined ? { soft_clearance_in: options.softClearanceIn } : {}),
    ...(options.structureClearanceIn !== undefined ? { structure_clearance_in: options.structureClearanceIn } : {}),
    ...(options.skipRules ? { disabled_rules: [...options.skipRules] } : {}),
    ...(Object.keys(sessionOverrides).length > 0 ? { rule_overrides: sessionOverrides } : {}),
  });
  const rules = allowedRules(options.types);
  const idSet = ids?.length ? new Set(ids) : null;
  const touched = scope === "touched" ? idSet : null;
  const involving = options.involving && options.ids?.length ? idSet : null;
  const before = touched && input ? ("format" in input ? sliceAsModel(input) : input) : undefined;
  const selected = idSet && junctionInputFilter(model, idSet, before);
  const affected = new Map<string, Set<string>>();
  const partial = slice && !slice.complete && !slice.reads.all
    ? { holdsAll: (kind: string) => sliceHoldsAll(slice, kind) } : null;
  const reviews = requestedReviews(rules, only);
  if (partial || (selected && !involving)) {
    for (const rule of rulesFor([...activeLintRules(), ...reviews], effectiveLintConfig(model, config))) {
      if ((rules && !rules.has(rule.id)) || (only && !only.includes(rule.id))) continue;
      if (partial && only) {
        const issue = rule.partialModelReadIssue?.(model, partial);
        if (issue) throw new ScriptReadError(issue);
      }
      // A built-in rule can read a subject's type without belonging to a clash category.
      if (!rule.kinds || (!rule.coordinationGroup && !(partial && rule.partialReadIssue))) continue;
      let subjects = recordsOfKinds(model.elements, rule.kinds);
      if (selected && rule.dependencyIds) {
        // The engine rechecks all readers of a changed kind. Keep only the ones
        // using this particular record, including when validating partial reads.
        const inputs = rule.dependencyIds;
        subjects = subjects.filter(el => selected(el, inputs));
        affected.set(rule.id, new Set(subjects.map(el => el.id)));
      }
      if (!partial) continue;
      if (rule.partialReadIssue) {
        for (const subject of subjects) {
          const issue = rule.partialReadIssue(model, subject, partial);
          if (issue) throw new ScriptReadError(issue);
        }
        continue;
      }
      const missing = rule.reads?.filter(kind => !partial.holdsAll(kind));
      if (missing?.length && subjects.length) {
        throw new ScriptReadError(`To run ${rule.id}, include ${missing.join(", ")} in reads.kinds or set reads.all to true.`);
      }
    }
  }
  const fixed = reviews.length ? [...activeLintRules().filter((rule) => !rules || rules.has(rule.id)), ...reviews] : null;
  const fixedIds = fixed ? fixed.map((rule) => rule.id).join() : null;
  const last = trials?.at;
  const standing = last?.rules === fixedIds ? last : undefined;
  const engine = standing?.engine ?? new LintEngine(fixed);
  // Findings of other types are dropped below, so their rules don't run: one of them draws every sheet.
  const running = rules
    ? (fixed ?? withDefaultModelStatePacks(model, activeLintRules)).map((rule) => rule.id).filter((id) => rules.has(id) && (!only || only.includes(id)))
    : only;
  yield;
  if (trials && standing) {
    // Kept again only once it has moved: one stopped on the way stands on neither model.
    delete trials.at;
    if (standing.linked !== linkedInForce) engine.setLinked(linkedIndexesFromSources(linkedInForce));
    engine.advance(model, changesBetween(standing.model.elements, model.elements).map(({ id }) => id));
  } else yield* engine.buildSteps(model, linkedIndexesFromSources(linkedInForce), reuse?.last && { engine: reuse.last, changedIds: reuse.changedIds });
  if (trials) trials.at = { engine, model, linked: linkedInForce, rules: fixedIds };
  if (reuse) reuse.last = engine;
  // A level or zone read can be complete for that area alone. A rule that reads the whole model must not take it for the whole.
  const coverage = { partial: !!options.partialModel || (!!slice && (!slice.complete || slice.areaOnly === true)) };
  let edited: Set<string> | undefined;
  const raw = yield* engine.checkSteps({
    config, ...coverage,
    ...(slice?.policy !== undefined ? { policy: slice.policy } : {}),
    linkedGap: options.includeLinked === false && resolvedLinked.length > 0 ? "left_out" : slice?.linkedIncomplete || options.linkedUnread?.length ? "not_read" : null,
    linkedUnread: options.linkedUnread ?? slice?.linkedUnread ?? [],
    ...(slice ? {
      readIssue: (el: BimElement, end?: string) => arrivalReadIssue(slice, model, el, end),
      // A script may have created and then deleted a note target in the same run.
      readOrEdited: (id: string) => Object.hasOwn(slice.elements, id) || (edited ??= new Set(scoped)).has(id),
      ...(!slice.areaOnly ? { holdsAllKinds: (kind: string) => sliceHoldsAll(slice, kind) } : {}),
    } : {}),
    ...(ids && ids.length > 0 ? { ids } : {}),
    ...(running ? { onlyRules: running } : {}),
  });
  // Ask the engine that just ran, so the linked models, settings and words are the ones the editor's coverage panel shows.
  for (const { rule, title, reason, notChecked } of unavailable || checked ? engine.availability(config, coverage) : []) {
    if (reason === null && !notChecked && (!running || running.includes(rule)) && !coverage.partial) checked?.add(rule);
    if (reason !== null && (!rules || rules.has(rule))) unavailable?.push({ rule, title, reason: slice && !slice.complete ? `${reason} (in what this script read)` : reason });
  }
  // Not from the engine: with a review run on request it holds only the rules the types keep.
  if (rules && only) {
    for (const { id, title } of [...activeLintRules(), ...REVIEWS_ON_REQUEST]) {
      if (only.includes(id) && !rules.has(id)) unavailable?.push({ rule: id, title, reason: `The types asked for (${options.types?.join(", ")}) leave it out` });
    }
  }

  const { idPrefix } = options;
  const minRank = options.minSeverity ? SEVERITY_RANK[options.minSeverity] : 2;
  const previous = !involving && touched && input && (!rules || rules.has(STAIR_ARRIVAL_RULE))
    ? previousArrivalReaders(model, input.elements, touched) : undefined;
  const wantedLevel = options.level ? clashLevelName(model, options.level).toLowerCase() : null;
  const kept = raw.filter((f) => {
    if (rules && !rules.has(f.rule)) return false;
    if (f.subject === RULE_UNAVAILABLE_SUBJECT) return true;
    if (idSet && (f.rule === "duplicate-footprint" || f.rule === DUPLICATE_PIPE_RULE.id || f.rule === NEARBY_FAMILY_RULE.id) &&
        !f.elementIds.some((id) => idSet.has(id))) return false;
    if (SEVERITY_RANK[f.severity] > minRank) {
      belowThreshold?.add(clashComparisonKey(f));
      return false;
    }
    if (idPrefix !== undefined && !f.elementIds.some((id) => id.startsWith(idPrefix))) return false;
    if (wantedLevel !== null && !findingOnLevel(f, model, wantedLevel)) return false;
    // A touched dependency can trigger a recheck without being named in its finding.
    if (involving) return f.elementIds.some(id => involving.has(id));
    const readers = affected.get(f.rule);
    if (touched && f.dependencyIds?.some(id => touched.has(id))) return true;
    if (idSet && (touched || readers) && !f.elementIds.some(id => idSet.has(id) || readers?.has(id))) {
      return f.rule === STAIR_ARRIVAL_RULE && !!previous && f.elementIds.some(id => previous.has(id));
    }
    return true;
  });
  const wantsOpenEnds = rules?.has(OPEN_END_RULE) && !only && !(options.skipRules ?? []).includes(OPEN_END_RULE) && minRank >= SEVERITY_RANK.warning;
  if (!wantsOpenEnds) return kept;
  const ends = evaluateOpenEnds(model, {
    scope,
    ...(options.level ? { level: options.level } : {}),
    ...(ids && ids.length > 0 ? { ids } : {}),
  }, scoped);
  const open = [...ends.runEnds, ...ends.partConnectors].filter((e) => idPrefix === undefined || e.elementId.startsWith(idPrefix));
  return [...kept, ...open.map((e) => openEndFinding(model, e))];
}

/** The finding id checks.clashReport gives an open run end or free part connector. */
export const OPEN_END_RULE = "connector-open-end";

const MM_PER_FT = 304.8;

function openEndFinding(model: ModelState, e: OpenEnd): Finding {
  const level = e.levelId ? model.elements[e.levelId] : undefined;
  const what = e.kind === "run_end" ? "run end" : "part connector";
  const fix = e.kind === "run_end"
    ? "connect it, cap it with routes.capEnd, or trim/extend it with routes.trimExtend"
    : "connect it, or mark it with parts.setConnectorDisposition (open_as_designed, capped, future)";
  return {
    id: findingId(OPEN_END_RULE, [e.elementId], [], e.port),
    rule: OPEN_END_RULE,
    severity: "warning",
    elementIds: [e.elementId],
    subject: e.port,
    at: {
      level: level?.kind === "level" ? level.name : "",
      x_ft: Math.round((e.at.x / MM_PER_FT) * 100) / 100,
      y_ft: Math.round((e.at.y / MM_PER_FT) * 100) / 100,
      z_ft: Math.round((e.at.z / MM_PER_FT) * 100) / 100,
    },
    message: `${e.elementName}: ${e.domain} ${what} ${e.port} is open. ${fix.charAt(0).toUpperCase()}${fix.slice(1)}.`.slice(0, 160),
    fix: { tool: "bim_run_script", hint: fix },
  };
}

/** A rule that didn't run, and why: the model has nothing for it, or the types asked for leave it out. It found nothing because it looked at nothing. */
export interface RuleNotRun {
  readonly rule: string;
  readonly title: string;
  readonly reason: string;
}

/**
 * The rules a script asked for by name that couldn't run. Only those: most models have nothing for several rules
 * (no linked drawing, no clearance zones), and an ordinary report would list them every time.
 */
function namedNotRun(options: RawClashReportOptions, unavailable: readonly RuleNotRun[]): readonly RuleNotRun[] {
  return unavailable.filter((r) => options.onlyRules?.includes(r.rule));
}

/** Part of a check that had nothing to evaluate. Other rules can still report findings. */
export interface ClashNotChecked {
  /** Absent for a rule that no type runs. */
  readonly type?: ClashType;
  /** The rule that skipped them, when it was one rule. */
  readonly rule?: string;
  readonly count: number;
  readonly message: string;
  /** Up to 20 of the elements it could not check. */
  readonly elementIds: readonly string[];
}

/** Whether a check with these options asked about an element (its ids, the touched ones, its level). */
function askedElements(model: ModelState, options: RawClashReportOptions, touchedIds: readonly string[], obstacleRadiusMm?: number): (el: BimElement) => boolean {
  const ids = options.ids && options.ids.length > 0 ? new Set(options.ids) : options.scope === "touched" ? new Set(touchedIds) : null;
  const near = ids && obstacleRadiusMm !== undefined ? clashObstaclesNear(model, ids, obstacleRadiusMm) : undefined;
  let levelId: string | null = null;
  if (options.level) {
    const q = options.level.trim().toLowerCase();
    const lv = elementValues(model.elements).find((el) => el.kind === "level" && (el.id.toLowerCase() === q || el.name.toLowerCase() === q));
    levelId = lv?.id ?? options.level;
  }
  return (el) => (levelId === null || elementLevel(model.elements, el)?.id === levelId) && (!ids || ids.has(el.id) || near?.(el) === true);
}

/** What the rules this check ran skipped, because the model doesn't say enough about it or it has no solid to measure. A rule that couldn't run skipped everything, so it lists nothing here. */
function rulesNotChecked(model: ModelState, options: RawClashReportOptions, touchedIds: readonly string[], unavailable: readonly RuleNotRun[], input?: ModelSlice | ModelState): ClashNotChecked[] {
  const allowed = allowedRules(options.types);
  const asked = askedElements(model, options, touchedIds);
  const config = readLintConfig({ ruleset: options.ruleset ?? (options.onlyRules ? "issue" : "coordination"), ...(options.skipRules ? { disabled_rules: [...options.skipRules] } : {}) });
  // For a touched or involving report the obstacle has to reach a subject. An id-only
  // neighbourhood includes nearby pairs too, up to the same radius as the engine.
  const radius = options.scope === "touched" || options.involving ? 0 : config.scope_radius_ft * MM_PER_FT;
  const obstacles = askedElements(model, options, touchedIds, radius);
  // A check of one level finds what its elements meet on another, so a stair that comes up through it counts too.
  const throughLevel = options.level ? clashObstaclesNear(model, new Set(elementValues(model.elements).filter(asked).map((el) => el.id)), 0) : undefined;
  // A level edit can move a body without editing its record. Use the
  // same geometry comparison as the checkpoint. Explicit ids take priority.
  const levelEdit = options.scope === "touched" && !options.ids?.length && !options.level
    && touchedIds.some(id => model.elements[id]?.kind === "level");
  const before = levelEdit && input ? ("format" in input ? sliceAsModel(input) : input) : undefined;
  const obstacleAsked = (el: BimElement) => obstacles(el) || throughLevel?.(el) === true
    || (!!before && obstacleBodyChanged(before, model, el.id));
  const reviews = requestedReviews(allowed, options.onlyRules);
  return rulesFor([...activeLintRules(), ...reviews], effectiveLintConfig(model, config)).flatMap((rule) => {
    if ((allowed && !allowed.has(rule.id)) || (options.onlyRules && !options.onlyRules.includes(rule.id))) return [];
    if (unavailable.some((r) => r.rule === rule.id)) return [];
    const type = typeOfRule(rule);
    return [ruleNotChecked(rule, model, asked), ruleNoSolid(rule, model, obstacleAsked)].flatMap((skipped) => skipped ? [{ ...(type ? { type } : {}), ...skipped }] : []);
  });
}

/** Structural components checked only to an assumed default depth (e.g. a pad footing with no stated thickness): clearances below the assumed depth are not verified. */
function assumedBodiesNotChecked(model: ModelState, options: RawClashReportOptions, touchedIds: readonly string[], unavailable: readonly RuleNotRun[]): ClashNotChecked | null {
  const allowed = allowedRules(options.types);
  const reviews = requestedReviews(allowed, options.onlyRules);
  const candidates = ["clash-hard", STRUCTURAL_PART_RULE.id].filter(id =>
    (!allowed || allowed.has(id)) && (!options.onlyRules || options.onlyRules.includes(id)) && !unavailable.some((r) => r.rule === id));
  if (!candidates.length) return null;
  const config = readLintConfig({ ruleset: options.ruleset ?? (options.onlyRules ? "issue" : "coordination"), ...(options.skipRules ? { disabled_rules: [...options.skipRules] } : {}) });
  // Attribute the caveat once if both checks used the same assumed body.
  const enabled = rulesFor([...activeLintRules(), ...reviews], effectiveLintConfig(model, config));
  const rule = candidates.find(id => enabled.some(r => r.id === id));
  if (!rule) return null;
  const asked = askedElements(model, options, touchedIds);
  const ids: string[] = [];
  const reasons = new Set<string>();
  for (const el of elementsOfKind(model.elements, "component")) {
    if (!asked(el)) continue;
    const assumed = componentAssumedBody(model.elements, el);
    if (!assumed) continue;
    ids.push(el.id);
    reasons.add(assumed);
  }
  if (ids.length === 0) return null;
  return {
    type: rule === "clash-hard" ? "hard" : "structural_parts",
    rule,
    count: ids.length,
    message: `checked with assumed dimensions (${[...reasons].join("; ")}): ${ids.length} structural component${ids.length === 1 ? " has" : "s have"} no stated thickness; clearances below the assumed depth are not verified`,
    elementIds: ids.slice(0, 20),
  };
}

/** Unavailable attachment checks do not rule out independent geometric findings on the same walls. */
function junctionsNotChecked(model: ModelState, options: RawClashReportOptions, touchedIds: readonly string[]): ClashNotChecked | null {
  if (!WALL_ATTACHMENT_RULES.some((rule) => (!options.onlyRules || options.onlyRules.includes(rule)) && !options.skipRules?.includes(rule))) return null;
  const asked = askedElements(model, options, touchedIds);
  const unchecked: string[] = [];
  for (const wall of elementsOfKind(model.elements, "wall")) {
    if (!asked(wall)) continue;
    const bound = surfaceBoundPlacement(wall);
    const named = Boolean(bound?.topSurface?.elementId || bound?.baseSurface?.elementId);
    const ends = wall.endAttachments ? Object.values(wall.endAttachments).some(Boolean) : false;
    if (!named && !ends) unchecked.push(wall.id);
  }
  if (unchecked.length === 0) return null;
  return {
    type: "junctions",
    count: unchecked.length,
    message: `not checked: ${unchecked.length} wall${unchecked.length === 1 ? " has" : "s have"} no named top/base attachment or end join. Only attachment checks require those references. Other junction findings still apply. Bind wall tops and bases with building.wall top/base { to, elementId }.`,
    elementIds: unchecked.slice(0, 20),
  };
}

/** The most findings `checks.clashes` and `checks.clashReport` list at once (`maxFindings` is held to it; `total` still counts every finding, and `clashReport`'s `offset` reads the rest). */
export const MAX_CLASH_FINDINGS = 1000;

function clashFindingCap(asked: number): number {
  return Math.max(1, Math.min(MAX_CLASH_FINDINGS, Math.round(Number.isFinite(asked) ? asked : 20)));
}

/** A finding as the compact report lists it. */
export function compactClashFinding(f: Finding): CompactClashFinding {
  return {
    rule: f.rule,
    severity: f.severity,
    elementIds: f.elementIds,
    elements: f.elementIds,
    // One finding can stand for every stair of a linked tower. The message gives the count.
    ...(f.linked && f.linked.length > 0 ? { linked: f.linked.slice(0, 20) } : {}),
    level: f.at.level,
    message: f.message,
    ...(f.subject ? { subject: f.subject } : {}),
    ...(f.severityFrom ? { severityFrom: f.severityFrom, setBy: f.setBy ?? [] } : {}),
  };
}

const PARTIAL_CLASH_WARNING = "Clashes with omitted elements can be missed. To check the whole model, use reads: { all: true } without a level or zone filter.";

/** Formats clash findings into a summary, compact, or full report for scripts and `bim_run_script`. */
export function evaluateClashReport(
  model: ModelState,
  options: RawClashReportOptions = {},
  touchedIds: readonly string[] = [],
  input?: ModelSlice | ModelState,
  linkedSources?: readonly LinkedSurfaceSource[],
): ClashReport {
  return finish(reportSteps(model, options, touchedIds, input, linkedSources));
}

/** `evaluateClashReport` in small steps, under the model's own add-ons, for a host that must let other work in between (`inTurns`). */
export function* clashReportSteps(
  model: ModelState,
  options: RawClashReportOptions = {},
  touchedIds: readonly string[] = [],
  input?: ModelSlice | ModelState,
  linkedSources?: readonly LinkedSurfaceSource[],
): Steps<ClashReport> {
  return yield* stepsWithin((run) => withModelStatePacks(model, run), reportSteps(model, options, touchedIds, input, linkedSources));
}

/** Evaluate per-connection verification coverage before any finding or severity filtering. */
export function evaluateVerificationCoverage(
  model: ModelState,
  options: RawVerificationCoverageOptions = {},
  touchedIds: readonly string[] = [],
  input?: ModelSlice | ModelState,
): VerificationCoverageReport {
  return withModelStatePacks(model, () => {
    const scope: ClashScope = options.scope ?? "all";
    const reach = touchedScopeOf(model, options, touchedIds);
    const scoped = reach?.ids ?? touchedIds;
    const ids = options.ids && options.ids.length > 0 ? options.ids : scope === "touched" ? scoped : undefined;
    const ruleset: Ruleset = options.ruleset ?? (options.onlyRules ? "issue" : "coordination");
    const allRules = [...activeLintRules(), ...REVIEWS_ON_REQUEST];
    if (options.onlyRules !== undefined) {
      if (options.onlyRules.length === 0) {
        throw new ScriptBuildError("onlyRules is empty: name at least one rule (checks.rules(ctx) lists them), or leave onlyRules out.");
      }
      const known = new Set(allRules.map(r => r.id));
      const unknown = options.onlyRules.filter(id => !known.has(id));
      if (unknown.length > 0) {
        throw new ScriptBuildError(`No check rule is named "${unknown[0]}". checks.rules(ctx, { search }) lists the rule ids.`);
      }
    }
    const typeRules = allowedRules(options.types);
    const onlyRules = typeRules
      ? allRules.map(r => r.id).filter(id => typeRules.has(id) && (!options.onlyRules || options.onlyRules.includes(id)))
      : options.onlyRules;
    const config = readLintConfig({
      ruleset,
      ...(options.toleranceIn !== undefined ? { tolerance_in: options.toleranceIn } : {}),
      ...(options.skipRules ? { disabled_rules: [...options.skipRules] } : {}),
      ...(options.ruleParams ? { rule_overrides: sessionRuleParams(options.ruleParams) } : {}),
    });
    const slice = input && "format" in input ? input : undefined;
    const partial = !!options.partialModel || !!reach?.omitted || (!!slice && (!slice.complete || slice.areaOnly === true));
    const before = scope === "touched" && input ? ("format" in input ? sliceAsModel(input) : input) : undefined;
    const engine = new LintEngine(allRules);
    engine.build(model);
    return engine.coverage({
      config,
      partial,
      ...(onlyRules ? { onlyRules, namedRules: options.onlyRules ?? [] } : {}),
      ...(ids ? { ids } : {}),
      ...(options.level ? { level: clashLevelName(model, options.level) } : {}),
      ...(before ? { previous: before } : {}),
      ...(slice ? { readIssue: (el: BimElement, end?: string) => arrivalReadIssue(slice, model, el, end) } : {}),
    });
  });
}

function* reportSteps(
  model: ModelState,
  options: RawClashReportOptions,
  touchedIds: readonly string[],
  input: ModelSlice | ModelState | undefined,
  linkedSources: readonly LinkedSurfaceSource[] | undefined,
  trials?: TrialClashIndex,
): Steps<ClashReport> {
  const reach = touchedScopeOf(model, options, touchedIds);
  const scoped = reach?.ids ?? touchedIds;
  const unavailable: RuleNotRun[] = [];
  // A severity edit can hide the very same finding without removing the obstruction.
  // Track those identities only for comparisons that filter severities.
  const trackSeverity = options.compare && options.minSeverity && options.minSeverity !== "info";
  const hiddenAfter = trackSeverity ? new Set<string>() : undefined;
  const all = yield* scopedClashSteps(model, options, scoped, input, linkedSources, unavailable, hiddenAfter, undefined, undefined, trials);
  yield;
  const verificationCoverage = options.verificationCoverage
    // Coverage expands touched ids itself. Expanding an already bounded list would pull in omitted instances.
    ? evaluateVerificationCoverage(model, options, touchedIds, input)
    : undefined;
  const summarize = (changes?: ClashReport["changes"]) => {
    const base = clashSummary(model, options, all, scoped, reach, input, linkedSources, unavailable, changes);
    return verificationCoverage ? { ...base, verification_coverage: verificationCoverage } : base;
  };
  if (!options.compare) return summarize();
  if (!input || ("format" in input && !input.complete)) {
    throw new ScriptReadError("Comparing clashes needs the complete input model. Set reads: { all: true } and run again.");
  }
  const before = "format" in input ? sliceAsModel(input) : input;
  // Keep exactly the same touched IDs, type reach, filters and attached geometry on both sides.
  const beforeUnavailable: RuleNotRun[] = [];
  const hiddenBefore = trackSeverity ? new Set<string>() : undefined;
  const original = yield* scopedClashSteps(before, options, scoped, input, linkedSources, beforeUnavailable, hiddenBefore, undefined, undefined, trials);
  yield;
  const failed = notCheckedWords(original) ?? notCheckedWords(all)
    ?? coverageGap(options, model, unavailable, original, "edited", hiddenAfter) ?? coverageGap(options, before, beforeUnavailable, all, "input", hiddenBefore);
  if (failed) {
    const report = summarize();
    return { ...report, warning: [report.warning, "Could not compare clashes.", failed].filter(Boolean).join(" ") };
  }
  const limit = options.detail === "summary" ? 0 : clashFindingCap(options.maxFindings ?? 20);
  return summarize(compareClashes(original, all, limit, options.offset ?? 0));
}

// Losing coverage can make a finding disappear without fixing it. Ignore unrelated idle rules.
function coverageGap(
  options: RawClashReportOptions, state: ModelState, skipped: readonly RuleNotRun[], other: readonly Finding[],
  side: string, hidden?: ReadonlySet<string>, required: readonly string[] = [],
) {
  if (hidden?.size) {
    const filtered = other.find(f => hidden.has(clashComparisonKey(f)));
    if (filtered) return `${filtered.rule} still found the clash, but the severity filter hid it on the ${side} model. Include lower severities to compare.`;
  }
  // The availability list only covers enabled rules. Stored settings can differ across the edit.
  const disabled = clashRulesTurnedOff(state, options);
  if (!skipped.length && !disabled.length) return;
  const needed = new Set(options.onlyRules);
  for (const finding of other) needed.add(finding.rule);
  const off = disabled.find(({ rule }) => needed.has(rule) || required.includes(rule));
  if (off) return `${off.rule} did not run on the ${side} model. The ${off.setBy} settings turned it off.`;
  const missing = skipped.find(({ rule }) => needed.has(rule));
  return missing ? `${missing.rule} did not run on the ${side} model. ${missing.reason}` : undefined;
}

/** Match the same subject across a move. Two files can contain the same IFC GlobalId. */
function compareClashes(before: readonly Finding[], after: readonly Finding[], limit: number, offset: number): NonNullable<ClashReport["changes"]> {
  const { introduced, inherited: retained, resolved } = clashDelta(before, after);
  const counts = { introduced: introduced.length, retained: retained.length, resolved: resolved.length };
  if (!limit) return counts;
  const findings = [];
  let index = 0;
  for (const [change, rows] of [["introduced", introduced], ["resolved", resolved], ["retained", retained]] as const) {
    for (const row of rows) {
      if (findings.length >= limit) break;
      if (index++ < offset) continue;
      findings.push({ ...compactClashFinding(row), change });
    }
  }
  const next = offset + findings.length;
  return { ...counts, findings, ...(next < after.length + resolved.length ? { next_offset: next } : {}) };
}

/** The automatic review uses a warm index and the same report shape as a requested check. */
export function previewDuplicateReport(before: ModelState, after: ModelState, touched: readonly string[]): ClashReport | undefined {
  return previewPlacementReport(before, after, touched)?.duplicates;
}

export type PlacementReport = NonNullable<ReturnType<typeof previewPlacementReport>>;

/** Reuse the touched-instance index. Keep placement advice out of the duplicate counts. */
export function previewPlacementReport(before: ModelState, after: ModelState, touched: readonly string[]) {
  return finish(placementSteps(before, after, touched));
}

/** `previewPlacementReport` in small steps, under the edited model's own add-ons. */
export function* previewPlacementSteps(before: ModelState, after: ModelState, touched: readonly string[]): Steps<PlacementReport | undefined> {
  return yield* stepsWithin((run) => withModelStatePacks(after, run), placementSteps(before, after, touched));
}

function* placementSteps(before: ModelState, after: ModelState, touched: readonly string[]) {
  yield* placementIndexSteps(before, after, touched);
  const review = previewPlacementFindings(before, after, touched);
  if (!review) return;
  const duplicates: Finding[] = [];
  const groups = new Map<string, { count: number; message: string }>();
  for (const finding of review.findings) {
    if (RULES_FOR_TYPE.duplicates.includes(finding.rule)) {
      duplicates.push(finding);
      continue;
    }
    const group = groups.get(finding.rule);
    if (group) group.count++;
    else groups.set(finding.rule, { count: 1, message: finding.message });
  }
  return {
    duplicates: clashSummary(after, { types: ["duplicates"], scope: "touched", maxFindings: 10 }, duplicates, review.reach.ids, review.reach),
    warnings: Array.from(groups, ([code, { count, message }]) => ({
      line: 0, rule: "placement", code, count,
      message: count === 1 ? message : count + " findings. First example: " + message,
    })),
  };
}

/** The call that drops every limit but keeps the rules asked for. The same words fit a script and `bim_run_script`'s clashes option. */
const WHOLE_MODEL_CHECK = 'Use scope: "all" without ids, a level or an id prefix. In a script (checks.clashReport), also set reads: { all: true } and run it without a level or zone.';

function clashCoverage(model: ModelState, options: RawClashReportOptions, scoped: readonly string[], slice: ModelSlice | undefined): ClashCoverage {
  const limits: ClashCoverageLimit[] = [];
  const looked: string[] = [];
  const present = (ids: readonly string[]) => new Set(ids.filter((id) => Object.hasOwn(model.elements, id) && !!model.elements[id])).size;
  const givenIds = options.ids && options.ids.length > 0 ? options.ids : undefined;
  let elements: number | undefined;
  if (givenIds) {
    elements = present(givenIds);
    limits.push("ids");
    looked.push(elements === 0 ? "nothing, because this model has none of the ids given" : `${elements} given ${elements === 1 ? "element" : "elements"} and what they meet`);
  } else if (options.scope === "touched") {
    elements = present(scoped);
    limits.push("touched elements");
    // A deleted element is touched too, and what it leaves behind is still checked.
    looked.push(scoped.length === 0 ? "nothing, because no element was edited" : elements === 0 ? "what was next to the deleted elements" : `${elements} edited ${elements === 1 ? "element" : "elements"} and what they meet`);
  }
  if (options.level !== undefined) {
    limits.push("level");
    looked.push(`findings on level ${JSON.stringify(options.level)}`);
  }
  if (options.idPrefix !== undefined) {
    limits.push("id prefix");
    looked.push(`findings on ids starting with ${JSON.stringify(options.idPrefix)}`);
  }
  if (options.partialModel || (slice && (!slice.complete || slice.areaOnly))) {
    limits.push("partial read");
    looked.push("only the part of the model that was read");
  }
  if (limits.length === 0) return { whole_model: true };
  return { whole_model: false, limited_by: limits, ...(elements === undefined ? {} : { elements }), looked_at: looked.join("; "), whole_model_check: WHOLE_MODEL_CHECK };
}

const LIMITED_ZERO = "This 0 does not clear the model.";

/** Words for a 0 that covers only part of the model; undefined when something was found or everything was checked. */
function limitedZeroWords(coverage: ClashCoverage, total: number): string | undefined {
  if (coverage.whole_model || total > 0) return undefined;
  return `${LIMITED_ZERO} The check looked at ${coverage.looked_at}. ${coverage.whole_model_check}`;
}

function clashSummary(
  model: ModelState, options: RawClashReportOptions, all: readonly Finding[], scoped: readonly string[],
  reach: ReturnType<typeof touchedScopeOf>, input?: ModelSlice | ModelState, linkedSources?: readonly LinkedSurfaceSource[],
  unavailable: readonly RuleNotRun[] = [],
  changes?: ClashReport["changes"],
): ClashReport {
  const scope: ClashScope = options.scope ?? "all";
  const detail: ClashDetailLevel = options.detail ?? "compact";
  const maxFindings = clashFindingCap(options.maxFindings ?? 20);
  const slice = input && "format" in input ? input : undefined;
  const resolvedLinked = linkedSources ?? slice?.linkedSources ?? [];
  const effectiveIncludeLinked = options.includeLinked !== false && resolvedLinked.length > 0;
  const linkedModels = effectiveIncludeLinked ? resolvedLinked.length : 0;
  const unread = options.includeLinked === false ? [] : options.linkedUnread ?? slice?.linkedUnread ?? [];
  const incompleteLinks = options.includeLinked === false ? undefined : linkedGeometryWarning(slice, resolvedLinked);
  const bySeverity = { error: 0, warning: 0, info: 0 };
  const byRule: Record<string, number> = {};
  for (const f of all) {
    bySeverity[f.severity] += 1;
    byRule[f.rule] = (byRule[f.rule] ?? 0) + 1;
  }
  // A named rule that needs complete kinds can be unavailable on a partial host
  // read even when the touched elements are present. Do not present its zero as a
  // complete check. Other rules load their own inputs and need no warning.
  const limitedHostRead = options.partialModel && options.onlyRules?.some(id =>
    activeLintRules().find(rule => rule.id === id)?.partialModelReadIssue?.(model, { holdsAll: () => false }));
  const warning = slice && !slice.complete
    ? PARTIAL_CLASH_WARNING
    : limitedHostRead || (scope === "all" && options.level)
      ? "This report is limited to a level or zone. Remove the level and zone filters to check the whole model."
      : undefined;
  const looked = clashCoverage(model, options, scoped, slice);
  const coverage: ClashCoverage = looked.whole_model || all.length > 0 ? looked : { ...looked, note: LIMITED_ZERO };
  const capped = options.maxFindings !== undefined && options.maxFindings > MAX_CLASH_FINDINGS && all.length > MAX_CLASH_FINDINGS
    ? `maxFindings is held to ${MAX_CLASH_FINDINGS}; total counts all ${all.length}. Read the rest with offset, or narrow with types, level, ids or onlyRules.`
    : undefined;
  const offset = options.offset ?? 0;
  // The change list can continue beyond the edited model's last finding.
  const available = all.length + (changes?.resolved ?? 0);
  const past = offset > 0 && offset >= available ? `offset ${offset} is past the last finding: there ${available === 1 ? "is 1" : `are ${available}`}.` : undefined;
  const filters = clashFilters(options);
  const { idPrefix } = options;
  const unmatched = idPrefix !== undefined && !elementValues(model.elements).some((el) => el.id.startsWith(idPrefix))
    ? `No element id starts with ${JSON.stringify(idPrefix)}.` : undefined;
  const reachCut = touchedScopeWarning(reach);
  const failed = notCheckedWords(all);
  const turnedOff = clashRulesTurnedOff(model, options);
  const givenIds = options.ids && options.ids.length > 0 ? [...new Set(options.ids)] : null;
  const namedScope = scope === "touched" && givenIds
    ? "The supplied ids replace the edited elements for this check. Omit ids to check the edited elements."
    : undefined;
  const notFound = givenIds?.filter((id) => !Object.hasOwn(model.elements, id) || !model.elements[id]) ?? [];
  const junctions = options.types?.includes("junctions") ? junctionsNotChecked(model, options, scoped) : null;
  const assumedBodies = assumedBodiesNotChecked(model, options, scoped, unavailable);
  const notChecked = [...(junctions ? [junctions] : []), ...rulesNotChecked(model, options, scoped, unavailable, input), ...(assumedBodies ? [assumedBodies] : [])];
  const notRun = namedNotRun(options, unavailable);
  const ruleParamBasis = clashRuleParamBasis(model, options);
  const warnings = [failed, unreadLinksWords(unread), incompleteLinks, warning, namedScope, capped, reachCut, past, unmatched].filter(Boolean);
  const report = {
    ...(turnedOff.length > 0 ? { turned_off: turnedOff } : {}),
    ...(notRun.length > 0 ? { not_run: notRun } : {}),
    ...(notChecked.length > 0 ? { not_checked: notChecked } : {}),
    ...(ruleParamBasis ? { ruleBasis: ruleParamBasis.parameters, basisSummary: ruleParamBasis.summary } : {}),
    ...(changes ? { changes } : {}),
    scope, coverage, detail, total: all.length, ...(filters.length > 0 ? { filtered_by: filters } : {}),
    include_linked: effectiveIncludeLinked, linked_models: linkedModels,
    ...(unread.length > 0 ? { linked_unread: unread } : {}),
    by_severity: bySeverity, by_rule: byRule,
    ...(givenIds ? { ids: { match: options.involving ? "involving" as const : "near" as const, given: givenIds.length, ...(notFound.length > 0 ? { notFound: notFound.slice(0, 20) } : {}) } } : {}),
    ...(warnings.length ? { warning: warnings.join(" ") } : {}),
  };
  if (detail === "summary") return { ...report, shown: 0 };
  const sliced = all.slice(offset, offset + maxFindings);
  const findings = detail === "full" ? sliced : sliced.map(compactClashFinding);
  const next = offset + findings.length;
  return { ...report, shown: findings.length, ...(offset > 0 ? { offset } : {}), ...(next < all.length ? { next_offset: next } : {}), ...(offset > 0 || next < all.length || changes?.next_offset !== undefined ? { revision: model.revision } : {}), findings };
}

function toRawOptions(spec: ClashReportSpec): RawClashReportOptions {
  // A severity, scope or type the check doesn't take used to pass unread ("hard" kept every severity); now it is refused by name.
  const issue = clashOptionsIssue(spec, "script");
  if (issue) throw new ScriptBuildError(issue);
  return {
    ...(spec.scope ? { scope: spec.scope } : {}),
    ...(spec.ruleset ? { ruleset: spec.ruleset } : {}),
    ...(spec.stage !== undefined ? { stage: spec.stage } : {}),
    ...(spec.types ? { types: spec.types } : {}),
    ...(spec.minSeverity ? { minSeverity: spec.minSeverity } : {}),
    ...(spec.detail ? { detail: spec.detail } : {}),
    ...(spec.level ? { level: spec.level } : {}),
    ...(spec.ids ? { ids: spec.ids } : {}),
    ...(spec.involving !== undefined ? { involving: spec.involving } : {}),
    ...(spec.idPrefix !== undefined ? { idPrefix: spec.idPrefix } : {}),
    ...(spec.offset !== undefined ? { offset: spec.offset } : {}),
    ...(spec.includeLinked !== undefined ? { includeLinked: spec.includeLinked } : {}),
    ...(spec.tolerance ? { toleranceIn: inches(spec.tolerance, "Tolerance") } : {}),
    ...(spec.softClearance ? { softClearanceIn: inches(spec.softClearance, "Soft clearance") } : {}),
    ...(spec.structureClearance ? { structureClearanceIn: inches(spec.structureClearance, "Structure clearance") } : {}),
    ...(spec.maxFindings !== undefined ? { maxFindings: spec.maxFindings } : {}),
    ...(spec.skipRules ? { skipRules: spec.skipRules } : {}),
    ...(spec.onlyRules ? { onlyRules: spec.onlyRules } : {}),
    ...(spec.ruleParams ? { ruleParams: spec.ruleParams } : {}),
    ...(spec.ruleParamBasis ? { ruleParamBasis: spec.ruleParamBasis } : {}),
    ...(spec.verificationCoverage !== undefined ? { verificationCoverage: spec.verificationCoverage } : {}),
  };
}

export type ElementSnapshotMap = Readonly<Record<string, BimElement | null | undefined>>;

export interface MergeBranchesSpec {
  /** Compare hard clashes on the current complete working target with the conflict-free element merge. */
  readonly compareClashes?: boolean | "writes";
  /** Common ancestor element map (or ModelState). */
  readonly base: ModelState | ElementSnapshotMap;
  /** Target side ("ours") element map; defaults to the live working model. */
  readonly ours?: ModelState | ElementSnapshotMap;
  /** Incoming branch ("theirs") element map (or ModelState). */
  readonly theirs: ModelState | ElementSnapshotMap;
  /** Optional explicit element IDs changed on `theirs` (inferred automatically when omitted). */
  readonly changedOnTheirs?: readonly string[];
  /** Optional explicit element IDs changed on `ours` (inferred automatically when omitted). */
  readonly changedOnOurs?: readonly string[];
  /** Optional per-element or per-field conflict resolutions supplied by the agent or reviewer. */
  readonly resolutions?: readonly MergeResolution[];
  /** Optional base `ModelSettings` for key-level three-way settings merge. */
  readonly baseSettings?: ModelSettings;
  /** Optional target (`ours`) `ModelSettings`; defaults to `ours.settings` or the live working model's `settings` when settings merge is requested. */
  readonly oursSettings?: ModelSettings;
  /** Optional incoming (`theirs`) `ModelSettings` for key-level three-way settings merge. */
  readonly theirsSettings?: ModelSettings;
}

export interface MergeBranchesReport extends ThreeWayMerge {
  /** Why a requested comparison or its linked portion could not be completed. */
  readonly clashComparisonWarning?: string;
  /** Absent on conflicts or inadequate rule coverage. Incomplete linked geometry withholds only the linked comparison. */
  readonly clashComparison?: {
    readonly native: ClashDelta;
    readonly linked: ClashDelta | null;
    readonly linkedModelIds: readonly string[];
    readonly unloadedModelIds: readonly string[];
    /** Names supplied by the host, distinct from model IDs. */
    readonly linkedUnread: readonly string[];
  };
  readonly clean: boolean;
  /** Present when `baseSettings`, `oursSettings`, or `theirsSettings` is supplied. */
  readonly settings?: SettingsMergeResult;
}

function compareMergeClashes(
  target: ModelState, merged: ThreeWayMerge, slice: ModelSlice | undefined, scope: true | "writes", settings?: ModelSettings,
): Pick<MergeBranchesReport, "clashComparison" | "clashComparisonWarning"> {
  const elements = draftElements(target.elements);
  for (const { elementId, record } of merged.writes) {
    if (record) elements[elementId] = record;
    else delete elements[elementId];
  }
  const proposed = { ...target, elements: freezeElements(elements), settings: settings ?? target.settings };
  const links = slice?.reads.linked ? slice : undefined;
  const sources = links?.linkedSources ?? [];
  const loaded = sources.filter(source => source.elements.length);
  const linkedUnread = links?.linkedUnread ?? [];
  const unloadedModelIds = sources.filter(s => !s.elements.length).map(s => s.modelId).sort();
  const incomplete = linkedUnread.length > 0 || unloadedModelIds.length > 0 || linkedGeometryIncomplete(links);
  const ids = merged.writes.map(write => write.elementId);
  const reuse: ClashIndexReuse = { changedIds: new Set(ids) };
  // A type write reshapes its instances. Compare the same affected subjects on both sides.
  const options: RawClashReportOptions = { types: ["hard"], scope: "all" };
  const involved = new Set<string>();
  if (scope === "writes") {
    for (const model of [target, proposed]) {
      const reach = touchedScopeOf(model, { scope: "touched" }, ids);
      const warning = touchedScopeWarning(reach);
      if (warning) return { clashComparisonWarning: warning };
      for (const id of reach?.ids ?? ids) involved.add(id);
    }
  }
  const hard = (model: ModelState, unavailable: RuleNotRun[]) => {
    // An empty ids array normally means the whole model. Here it means no changed objects.
    const present = [...involved].filter(id => model.elements[id]);
    if (scope === "writes" && !present.length) return [];
    return finish(scopedClashSteps(model, {
      ...options, ...(scope === "writes" ? { ids: present, involving: true } : {}),
    }, [], undefined, incomplete ? [] : loaded, unavailable, undefined, undefined, settings ? undefined : reuse));
  };
  const beforeSkipped: RuleNotRun[] = [], afterSkipped: RuleNotRun[] = [];
  const before = hard(target, beforeSkipped);
  const after = hard(proposed, afterSkipped);
  const failed = notCheckedWords(before) ?? notCheckedWords(after)
    ?? coverageGap(options, target, beforeSkipped, after, "target", undefined, RULES_FOR_TYPE.hard)
    ?? coverageGap(options, proposed, afterSkipped, before, "proposed", undefined, RULES_FOR_TYPE.hard);
  if (failed) return { clashComparisonWarning: failed };
  const linked = (f: Finding) => !!f.linked?.length;
  return {
    ...(incomplete ? { clashComparisonWarning: "Linked geometry is incomplete. Only native clashes were compared." } : {}),
    clashComparison: {
      native: clashDelta(before.filter(f => !linked(f)), after.filter(f => !linked(f))),
      linked: !incomplete && loaded.length ? clashDelta(before.filter(linked), after.filter(linked)) : null,
      linkedModelIds: loaded.map(s => s.modelId).sort(),
      unloadedModelIds, linkedUnread,
    },
  };
}

export interface RebaseCommandsSpec {
  /** Base model snapshot the commands were originally authored against. */
  readonly base: ModelState;
  /** Optional explicit target head model snapshot; defaults to the live working model (requires a complete read). */
  readonly head?: ModelState;
  /** Ordered commands to replay onto the target head. */
  readonly commands: readonly Command[];
  /** Optional governing determination IDs explicitly acknowledged during rebase. */
  readonly overrideDeterminationIds?: readonly string[];
}

function assertNotPartialSlice(src: unknown, label: string, helper: string): void {
  if (
    src &&
    typeof src === "object" &&
    "reads" in src &&
    "elements" in src &&
    ((src as { complete?: unknown }).complete !== true || (src as { areaOnly?: unknown }).areaOnly === true)
  ) {
    throw new ScriptReadError(`${helper} cannot use an incomplete model slice for ${label}. Set reads: { all: true } or pass a complete snapshot.`);
  }
}

function asElementMap(src: ModelState | ElementSnapshotMap, label: string, helper: string): ElementSnapshotMap {
  assertNotPartialSlice(src, label, helper);
  return "elements" in src && typeof (src as ModelState).revision === "number"
    ? (src as ModelState).elements
    : (src as ElementSnapshotMap);
}

function settingsOfSnapshot(src: ModelState | ElementSnapshotMap | undefined): ModelSettings | undefined {
  return src && "settings" in src && typeof (src as ModelState).revision === "number"
    ? (src as ModelState).settings
    : undefined;
}

function mergeDocuments(target: ModelState | ElementSnapshotMap): BimElement[] {
  if ("elements" in target && typeof target.revision === "number") {
    return elementsOfKind((target as ModelState).elements, "view", "viewport", "drawing_item");
  }
  // A caller-supplied element map can contain null tombstones, which are
  // invalid in an indexed ModelState. Only inspect the supplied snapshot.
  const map = target as ElementSnapshotMap;
  const docs: BimElement[] = [];
  for (const id of Object.keys(map)) {
    const el = map[id];
    if (el?.kind === "view" || el?.kind === "viewport" || el?.kind === "drawing_item") docs.push(el);
  }
  return docs;
}

function inferChangedIds(base: ElementSnapshotMap, side: ElementSnapshotMap): ElementId[] {
  const keys = new Set<string>([...Object.keys(base), ...Object.keys(side)]);
  const changed: ElementId[] = [];
  for (const id of keys) {
    const a = base[id] ?? null;
    const b = side[id] ?? null;
    if (a === b) continue;
    if (JSON.stringify(a) !== JSON.stringify(b)) changed.push(id as ElementId);
  }
  return changed;
}

export interface OpenEndsSpec {
  /** "touched" (only elements this script created or edited, and the placed parts of a part type it edited), "level", or "all" (default). */
  readonly scope?: ClashScope;
  /** One level's open ends only (its id or name). */
  readonly level?: string;
  /** Restrict to specific element IDs. */
  readonly ids?: readonly string[];
  /** Restrict to connector/run domains (`"duct"`, `"pipe"`, `"electrical"`). */
  readonly domains?: readonly ("duct" | "pipe" | "electrical")[];
  /** Include ports marked `open_as_designed` / `capped` / `future` or hooded intakes (default false). */
  readonly includeIntentional?: boolean;
}

export interface OpenEndsReport {
  readonly scope: ClashScope;
  readonly total: number;
  readonly runEnds: readonly OpenEnd[];
  readonly partConnectors: readonly OpenEnd[];
  readonly intentionalCount: number;
  readonly byDomain: Readonly<Record<string, number>>;
  readonly summary: string;
}

export function evaluateOpenEnds(model: ModelState, spec: OpenEndsSpec = {}, touchedIds: readonly string[] = []): OpenEndsReport {
  const scope: ClashScope = spec.scope ?? "all";
  const reach = touchedScopeOf(model, spec, touchedIds);
  const ids = spec.ids?.length ? spec.ids : reach?.ids;
  if (scope === "touched" && (!ids || ids.length === 0)) {
    return { scope, total: 0, runEnds: [], partConnectors: [], intentionalCount: 0, byDomain: {}, summary: "No open run ends or unconnected part connectors" };
  }
  const wantedLevelId = spec.level ? reportLevel(model, spec.level)?.id ?? spec.level : null;
  const all = openEndsOf(model.elements, {
    ...(ids && ids.length > 0 ? { ids: ids as readonly ElementId[] } : {}),
    ...(spec.domains && spec.domains.length > 0 ? { domains: spec.domains } : {}),
    includeIntentional: true,
  }).filter((e) => wantedLevelId === null || e.levelId === wantedLevelId);
  const intentionalCount = all.filter((e) => e.disposition !== null).length;
  const visible = spec.includeIntentional ? all : all.filter((e) => e.disposition === null);
  const runEnds = visible.filter((e) => e.kind === "run_end");
  const partConnectors = visible.filter((e) => e.kind === "part_connector");
  const byDomain: Record<string, number> = {};
  for (const e of visible) byDomain[e.domain] = (byDomain[e.domain] ?? 0) + 1;
  const summary =
    visible.length === 0
      ? `No open run ends or unconnected part connectors${intentionalCount > 0 ? ` (${intentionalCount} intentionally open)` : ""}`
      : `${visible.length} open end${visible.length === 1 ? "" : "s"} (${runEnds.length} run end${runEnds.length === 1 ? "" : "s"}, ${partConnectors.length} part connector${partConnectors.length === 1 ? "" : "s"})${intentionalCount > 0 && !spec.includeIntentional ? `, ${intentionalCount} intentionally open` : ""}`;
  const cut = touchedScopeWarning(reach);
  return { scope, total: visible.length, runEnds, partConnectors, intentionalCount, byDomain, summary: cut ? `${cut} ${summary}` : summary };
}

export {
  ROUTING_ZONE_KINDS,
  type DetectedRoutingZone,
  type RoutingZoneAppliesTo,
  type RoutingZoneCitation,
  type RoutingZoneKind,
  type RoutingZoneLayer,
  type RoutingZoneReport,
  type RoutingZoneRule,
  type RoutingZoneSeverity,
  type RoutingZoneViolation,
  type RoutingZoneViolationCode,
};

export interface RoutingZonesSpec {
  /** Optional ad-hoc rules evaluated alongside (and overriding by id) active project, firm, and add-on rules. */
  readonly rules?: readonly RoutingZoneRule[];
  /** Optional firm-layer rules to include in layered resolution. */
  readonly firmRules?: readonly RoutingZoneRule[];
  /** Restrict evaluation to specific run domains (e.g. `["pipe"]`, `["duct", "conduit"]`). */
  readonly domains?: readonly string[];
  /** Restrict evaluation to these run segments. Omit to check all matching segments. */
  readonly segmentIds?: readonly string[];
  /** Restrict evaluation to specific rule IDs. */
  readonly onlyRuleIds?: readonly string[];
  /** Optional uniform 2D spatial grid cell size in mm (default 2000). */
  readonly cellSizeMm?: number;
}

export interface SetRoutingZoneRulesResult {
  readonly ruleCount: number;
  readonly ruleIds: readonly string[];
}

// A level or zone read may omit a cutter hosted from elsewhere even with
// reads.all or reads.kinds. Levels are global, cutters need a complete slice.
function solidReads(ctx: ScriptContext) {
  const slice = sliceOf(ctx);
  return (kind: string) => !slice || slice.complete === true || (kind === "level" && sliceHoldsAll(slice, kind));
}

/** Which stored layer `checks.configureRules` writes: the project's own (default) or the firm's standard kept in this model. */
export const RULE_SETTING_LAYERS = ["project", "firm"] as const;
export type RuleSettingLayer = (typeof RULE_SETTING_LAYERS)[number];

/** What to set on one rule. A part left out keeps what the layer already has; `null` removes this layer's value, so the layer below (or the rule's default) applies. */
export type RuleSettingSpec = RuleSettingPatch;

export interface ConfigureRulesSpec {
  /** "project" (default) or "firm". The project's settings win over the firm's. */
  readonly layer?: RuleSettingLayer;
  /** Settings by rule id; `null` removes everything this layer sets on that rule. */
  readonly rules: Readonly<Record<string, RuleSettingSpec | null>>;
  /** true: these become the layer's only settings (rules not named lose theirs). */
  readonly replace?: boolean;
  /** Why: the standard, the reviewer, the date. Kept on the record. */
  readonly note?: string;
}

export interface ConfigureRulesResult {
  readonly layer: RuleSettingLayer;
  /** Rule ids whose stored setting in this layer changed; empty when the model already had these settings (no edit is staged). */
  readonly changed: readonly string[];
  /** The rules named, as they apply after this change. */
  readonly rules: readonly CheckRuleInfo[];
}

const LAYER_NAME: Readonly<Record<RuleSettingLayer, "Project" | "Firm">> = { project: "Project", firm: "Firm" };

const gutterOptions = knownOptionKeys<GutterCoverageSpec>({
  roofId: true, facetIndex: true, eave: true, gutterIds: true, exclusions: true, rim: true,
  alignmentTolerance: true, elevationTolerance: true, gapTolerance: true,
});

const gutterRimOptions = knownOptionKeys<NonNullable<GutterCoverageSpec["rim"]>>({ outward: true, above: true });
const gutterExclusionOptions = knownOptionKeys<NonNullable<GutterCoverageSpec["exclusions"]>[number]>({ from: true, to: true });

export interface SurfaceContactsSpec {
  readonly min: Point3Spec;
  readonly max: Point3Spec;
  readonly triangles: readonly (readonly Point3Spec[])[];
}
export type SurfaceContactsResult = ReturnType<typeof referenceSurfaceContacts>;

function contactPointMm(p: Point3Spec) {
  const [x, y, z] = [p?.x, p?.y, p?.z];
  if (x?.kind !== "length" || y?.kind !== "length" || z?.kind !== "length") {
    throw new ScriptBuildError("Give x, y and z as lengths in checks.surfaceContacts.");
  }
  for (const [axis, length] of Object.entries({ x, y, z })) refuseExtraUnit(length, `checks.surfaceContacts ${axis}`);
  return { x: measureIn(x, "mm"), y: measureIn(y, "mm"), z: measureIn(z, "mm") };
}

export type { DriveSegmentSpec, JointPathCheckSpec, MoveCheckSpec, MoveSequenceSpec, MoveStepSpec, ObstacleSpec, SlideCheckSpec, TurnCheckSpec, UseCheckSpec, VehicleCheckSpec, VehiclePieceSpec, TimedVehicleSpec, TimedVehiclePairSpec, TimedVehiclePairCheck } from "./kit-move";

/** `checks.riskReport`: which findings to count, how to bucket them, and where to look. */
export interface RiskReportSpec extends Omit<RiskReportOptions, "changes"> {
  /** Default `["clashes", "questions:open"]`. `"clashes"` is the coordination check; `"ruleset:documents"` (or `default`, `coordination`, `issue`, `constructability`) one lint rule set. */
  readonly sources?: readonly RiskSource[];
  /** Passed to each clash or rule-set source (default scope "all"): `level`, `ids`, `types`, `minSeverity`, `onlyRules`... */
  readonly clashes?: Omit<ClashCheckSpec, "ruleset" | "maxFindings">;
  /**
   * Where recent changes landed: what `cost.versionDelta` returns (the measured elements that changed between
   * two saved versions), or `{ label, elementIds }`. Each bucket then counts the changed elements in it, beside
   * its findings; `changes` says how many were located, unlocated or removed since.
   */
  readonly changes?: VersionDelta | Omit<RiskChangeInput, "completeRead">;
}

const RISK_CLASH_OPTIONS = knownOptionKeys<NonNullable<RiskReportSpec["clashes"]>>({
  stage: true, types: true, minSeverity: true, scope: true, level: true, ids: true, involving: true,
  idPrefix: true, includeLinked: true, tolerance: true, softClearance: true, structureClearance: true,
  skipRules: true, onlyRules: true, ruleParams: true, ruleParamBasis: true,
});
const CONFIGURE_RULES_OPTIONS = knownOptionKeys<ConfigureRulesSpec>({ layer: true, rules: true, replace: true, note: true });
const RISK_OPTIONS = knownOptionKeys<RiskReportSpec>({ sources: true, clashes: true, bucket: true, levels: true, rooms: true, units: true, maxBuckets: true, orderBy: true, changes: true });
const RISK_CHANGE_OPTIONS = knownOptionKeys<Omit<RiskChangeInput, "completeRead">>({ label: true, elementIds: true, changedCount: true });

/** `checks.riskTrend`: compare risk reports across saved versions (declared in `reads.riskTrend`) or explicit milestone snapshots. */
export interface RiskTrendSpec {
  /** Saved version ids or exact names from the Versions panel (2 to 10, earlier first), matching `reads.riskTrend.versions`. */
  readonly versions?: readonly string[];
  /** Explicit ordered milestone snapshots (`{ label, versionId?, revision, report }`) computed in-script, when comparing without saved versions. */
  readonly snapshots?: readonly RiskTrendMilestoneInput[];
  /** At most this many buckets (default 20, at most 200). */
  readonly maxBuckets?: number;
}

const RISK_TREND_OPTIONS = knownOptionKeys<RiskTrendSpec>({ versions: true, snapshots: true, maxBuckets: true });
const RISK_TREND_SNAPSHOT_OPTIONS = knownOptionKeys<RiskTrendMilestoneInput>({ label: true, versionId: true, revision: true, report: true, spatial: true });

/** `RiskReportSpec.changes` as the report takes it: a version read's measured elements, or the list given. */
function riskChangesOf(changes: unknown): RiskChangeInput {
  const helper = "checks.riskReport";
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
    throw new ScriptBuildError(`${helper}: changes is what cost.versionDelta returns, or { label, elementIds }.`);
  }
  const lines = (changes as { lines?: unknown }).lines;
  if (lines !== undefined) {
    const delta = changes as VersionDelta;
    if (!Array.isArray(lines)) throw new ScriptBuildError(`${helper}: changes.lines must be the lines cost.versionDelta returns.`);
    const named = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
    const count = (v: number) => Number.isSafeInteger(v) && v >= 0;
    const invalid = () => new ScriptBuildError(`${helper}: supply the full result of cost.versionDelta, including both versions, the edit count and measured contributors.`);
    if (!named(delta.fromVersion) || !named(delta.toVersion) || typeof delta.fromName !== "string" || typeof delta.toName !== "string"
      || !count(delta.fromRevision) || !count(delta.toRevision) || !count(delta.changedCount) || !named(delta.digest)) throw invalid();
    const ids = new Set<string>();
    for (const line of delta.lines) {
      if (!line || !named(line.measure) || !Number.isFinite(line.delta)) throw invalid();
      const contributors: unknown = line.contributors;
      if (contributors === undefined) continue;
      if (!Array.isArray(contributors)) throw invalid();
      for (const entry of contributors as readonly unknown[]) {
        if (!entry || typeof entry !== "object" || !("elementId" in entry)) throw invalid();
        const id = entry.elementId;
        if (!named(id)) throw invalid();
        ids.add(id);
      }
    }
    const from = delta.fromName.trim() || delta.fromVersion;
    const to = delta.toName.trim() || delta.toVersion;
    return { label: `${from} to ${to}`, elementIds: [...ids], changedCount: delta.changedCount };
  }
  assertKnownOptions(changes, RISK_CHANGE_OPTIONS, `${helper} changes`);
  const { label, elementIds, changedCount } = changes as RiskChangeInput;
  if (typeof label !== "string" || !label.trim()) throw new ScriptBuildError(`${helper}: changes.label says what changed, such as "Issue 1 to Issue 2".`);
  if (!Array.isArray(elementIds) || elementIds.some((id: unknown) => typeof id !== "string" || !id.trim())) {
    throw new ScriptBuildError(`${helper}: changes.elementIds must be a list of element ids.`);
  }
  if (changedCount !== undefined && (typeof changedCount !== "number" || !Number.isInteger(changedCount) || changedCount < 0)) {
    throw new ScriptBuildError(`${helper}: changes.changedCount is a whole number, 0 or more.`);
  }
  return { label: label.trim(), elementIds, ...(changedCount !== undefined ? { changedCount } : {}) };
}

/** `checks.constructability`: which levels, rooms and categories to count, display units for area-weighted density, and how many findings to list. */
export interface ConstructabilitySpec {
  /** Level names or ids. Findings on other levels are counted in `outside`. Absent: every level; an empty list is refused. */
  readonly levels?: readonly string[];
  /** Room or space ids. Findings elsewhere are counted in `outside`. Absent: every room and level; an empty list is refused. */
  readonly rooms?: readonly string[];
  /** Only these categories (`CONSTRUCTABILITY_CATEGORIES`). Absent: all; an empty list is refused. */
  readonly categories?: readonly ConstructabilityCategory[];
  /** Leave out findings below this severity (default "info": keep all). */
  readonly minSeverity?: Severity;
  /** How many findings to list, 0 to 1000 (default 200). The counts always cover every finding. */
  readonly maxFindings?: number;
  /** Display unit system for `areaRisk` (`"imperial"` for sf / per 1,000 sf, `"metric"` for m² / per 100 m²). Default: the model's units. */
  readonly units?: UnitSystem;
  /** Check against attached linked models too (default true when any is attached). */
  readonly includeLinked?: boolean;
  /** Optional check stage ("author", "review", or "issue") to apply per-stage severity floors (raise-only). */
  readonly stage?: CheckStage;
}

const CONSTRUCTABILITY_OPTIONS = knownOptionKeys<ConstructabilitySpec>({ levels: true, rooms: true, categories: true, minSeverity: true, maxFindings: true, units: true, includeLinked: true, stage: true });

const REGISTER_OPTIONS = knownOptionKeys<CompareRegistersSpec>({ a: true, b: true, key: true, fields: true });
const REGISTER_SIDE_OPTIONS = knownOptionKeys<RegisterSide>({ name: true, rows: true });
const OPEN_SPACE_BOUNDARY_OPTIONS = knownOptionKeys<OpenSpaceBoundariesSpec>({ slabId: true, spaceIds: true });
const STAIR_CONTINUITY_OPTIONS = knownOptionKeys<StairContinuitySpec>({ tolerance: true, minUsableWidth: true, requireBothEnds: true });
const WALL_SLAB_CONTACT_OPTIONS = knownOptionKeys<WallSlabContactSpec>({
  wall: true, slab: true, end: true, face: true, offset: true, span: true, intent: true, tolerance: true, requirements: true,
});
const WALL_SLAB_CONTACT_REQUIREMENT_OPTIONS = knownOptionKeys<WallSlabContactRequirementSpec>({
  wall: true, slab: true, end: true, face: true, offset: true, span: true, intent: true, tolerance: true,
});
const WALL_SLAB_CONTACT_SPAN_OPTIONS = knownOptionKeys<WallSlabContactSpanSpec>({ from: true, to: true });
const VERIFICATION_COVERAGE_OPTIONS = knownOptionKeys<VerificationCoverageSpec>({
  ruleset: true, types: true, scope: true, level: true, ids: true, tolerance: true, skipRules: true, onlyRules: true, ruleParams: true,
});

function parseWallSlabContactRequirement(raw: unknown, label: string): WallSlabContactRequirement {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ScriptBuildError(`${label} must be an object with { wall, slab, ... }.`);
  }
  assertKnownOptions(raw, WALL_SLAB_CONTACT_REQUIREMENT_OPTIONS, label);
  const spec = raw as WallSlabContactRequirementSpec;
  if (typeof spec.wall !== "string" || !spec.wall.trim()) {
    throw new ScriptBuildError(`${label}: wall must be a non-empty wall element id.`);
  }
  if (typeof spec.slab !== "string" || !spec.slab.trim()) {
    throw new ScriptBuildError(`${label}: slab must be a non-empty slab element id.`);
  }
  if (spec.end !== undefined && spec.end !== "base" && spec.end !== "top") {
    throw new ScriptBuildError(`${label}: end must be "base" or "top"; ${JSON.stringify(spec.end)} was given.`);
  }
  if (spec.face !== undefined && spec.face !== "top" && spec.face !== "underside") {
    throw new ScriptBuildError(`${label}: face must be "top" or "underside"; ${JSON.stringify(spec.face)} was given.`);
  }
  if (spec.intent !== undefined && spec.intent !== "contact_required" && spec.intent !== "elevation_only") {
    throw new ScriptBuildError(`${label}: intent must be "contact_required" or "elevation_only"; ${JSON.stringify(spec.intent)} was given.`);
  }
  const offsetMm = spec.offset !== undefined ? lengthOptionIn(spec.offset, "mm", `${label} offset`) : undefined;
  let toleranceMm: number | undefined;
  if (spec.tolerance !== undefined) {
    toleranceMm = lengthOptionIn(spec.tolerance, "mm", `${label} tolerance`);
    if (toleranceMm < 0) throw new ScriptBuildError(`${label}: tolerance must be zero or positive.`);
  }
  let span: "full" | { readonly startMm: number; readonly endMm: number } | undefined;
  if (spec.span !== undefined) {
    if (spec.span === "full") {
      span = "full";
    } else if (typeof spec.span === "object" && spec.span !== null && !Array.isArray(spec.span)) {
      assertKnownOptions(spec.span, WALL_SLAB_CONTACT_SPAN_OPTIONS, `${label} span`);
      if (spec.span.from === undefined || spec.span.to === undefined) {
        throw new ScriptBuildError(`${label}: span object requires both from and to lengths.`);
      }
      const startMm = lengthOptionIn(spec.span.from, "mm", `${label} span.from`);
      const endMm = lengthOptionIn(spec.span.to, "mm", `${label} span.to`);
      if (startMm < 0 || endMm <= startMm) {
        throw new ScriptBuildError(`${label}: span requires 0 <= from < to.`);
      }
      span = { startMm, endMm };
    } else {
      throw new ScriptBuildError(`${label}: span must be "full" or { from, to }.`);
    }
  }
  return {
    wallId: spec.wall,
    slabId: spec.slab,
    ...(spec.end !== undefined ? { end: spec.end } : {}),
    ...(spec.face !== undefined ? { face: spec.face } : {}),
    ...(offsetMm !== undefined ? { offsetMm } : {}),
    ...(span !== undefined ? { span } : {}),
    ...(spec.intent !== undefined ? { intent: spec.intent } : {}),
    ...(toleranceMm !== undefined ? { toleranceMm } : {}),
  };
}

function parseWallSlabContactSpec(spec: WallSlabContactSpec): {
  readonly requirements: readonly WallSlabContactRequirement[];
  readonly defaultToleranceMm?: number;
} {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptBuildError("checks.wallSlabContact(ctx, spec) takes { wall, slab, ... } or { requirements: [...] }.");
  }
  assertKnownOptions(spec, WALL_SLAB_CONTACT_OPTIONS, "checks.wallSlabContact");
  let defaultToleranceMm: number | undefined;
  if (spec.tolerance !== undefined) {
    defaultToleranceMm = lengthOptionIn(spec.tolerance, "mm", "checks.wallSlabContact tolerance");
    if (defaultToleranceMm < 0) throw new ScriptBuildError("checks.wallSlabContact: tolerance must be zero or positive.");
  }
  const hasBatch = spec.requirements !== undefined;
  const hasSingle = spec.wall !== undefined || spec.slab !== undefined || spec.end !== undefined
    || spec.face !== undefined || spec.offset !== undefined || spec.span !== undefined || spec.intent !== undefined;
  if (hasBatch && hasSingle) {
    throw new ScriptBuildError("checks.wallSlabContact: pass either { wall, slab, ... } or { requirements: [...] }, not both.");
  }
  if (hasBatch) {
    if (!Array.isArray(spec.requirements) || spec.requirements.length === 0) {
      throw new ScriptBuildError("checks.wallSlabContact: requirements must be a non-empty list of { wall, slab, ... } items.");
    }
    return {
      requirements: spec.requirements.map((item, i) => parseWallSlabContactRequirement(item, `checks.wallSlabContact requirements[${i}]`)),
      ...(defaultToleranceMm !== undefined ? { defaultToleranceMm } : {}),
    };
  }
  if (!hasSingle) {
    throw new ScriptBuildError("checks.wallSlabContact: supply { wall, slab } or { requirements: [...] }.");
  }
  const { tolerance: _tol, requirements: _reqs, ...single } = spec;
  return {
    requirements: [parseWallSlabContactRequirement(single, "checks.wallSlabContact")],
    ...(defaultToleranceMm !== undefined ? { defaultToleranceMm } : {}),
  };
}

/** Pass the coverage of this same engine run to the finding ledger. */
export function runClashCheck(ctx: ScriptContext, spec: ClashCheckSpec, checked?: Set<string>): readonly Finding[] {
  const raw = toRawOptions(spec);
  return onWorkingWithTouched(ctx, "checks.clashes", (model, touchedIds) => {
    const slice = sliceOf(ctx);
    const reach = touchedScopeOf(model, raw, touchedIds);
    const unavailable: RuleNotRun[] = [];
    const all = finish(scopedClashSteps(model, raw, reach?.ids ?? touchedIds, slice, undefined, unavailable, undefined, checked, undefined, scriptIndexOf(ctx)));
    if (!comparingResults(ctx)) {
      const cut = touchedScopeWarning(reach);
      if (cut) ctx.report("Clash check scope cut short", cut);
      const seen = reportKeys(ctx);
      if (slice && !slice.complete && !seen.has("partial-clashes")) {
        ctx.report("Clash check scope", PARTIAL_CLASH_WARNING);
        seen.add("partial-clashes");
      }
      // A list can't carry its coverage, so an empty one that covers only the edits says so, once.
      const limitedZero = raw.scope === "touched" && !checked && (!slice || slice.complete) ? limitedZeroWords(clashCoverage(model, raw, reach?.ids ?? touchedIds, slice), all.length) : undefined;
      if (limitedZero && !seen.has("limited-zero-clashes")) {
        ctx.report("Clash check scope", limitedZero);
        seen.add("limited-zero-clashes");
      }
      // A later check can cover other rules, or a model or setting changed earlier in this script.
      const reportNew = (label: string, entries: readonly (RuleTurnedOff | RuleNotRun)[]) => {
        const added = entries.filter((entry) => !seen.has(JSON.stringify(entry)));
        if (added.length > 0) ctx.report(label, added);
        for (const entry of added) seen.add(JSON.stringify(entry));
      };
      reportNew("Rules the stored settings turned off", clashRulesTurnedOff(model, raw));
      reportNew("Rules that did not run", namedNotRun(raw, unavailable));
      const ruleParamBasis = clashRuleParamBasis(model, raw);
      if (ruleParamBasis) {
        const key = `rule-param-basis:${JSON.stringify(ruleParamBasis.parameters)}`;
        if (!seen.has(key)) {
          ctx.report("Rule parameter basis", { ruleBasis: ruleParamBasis.parameters, basisSummary: ruleParamBasis.summary });
          seen.add(key);
        }
      }
    }
    return spec.maxFindings !== undefined ? all.slice(0, clashFindingCap(spec.maxFindings)) : all;
  });
}

/** `checks.clearanceEvidence`'s input (#2316). */
export interface ClearanceEvidenceSpec {
  /** The two elements, by id: two ducts, a duct and a slab, a pipe and a beam. */
  readonly first: string;
  readonly second: string;
  /** The clearance between services the check would hold the pair to (default 1 in.). */
  readonly softClearance?: Measure;
  /** The clearance to architecture and structure (default 2 in.). */
  readonly structureClearance?: Measure;
}

const CLEARANCE_EVIDENCE_OPTIONS = knownOptionKeys<ClearanceEvidenceSpec>({ first: true, second: true, softClearance: true, structureClearance: true });

/** What one body of the pair was measured on (see `ClearanceEvidence.status`). */
export interface ClearanceEvidenceBody {
  readonly id: string;
  readonly name: string;
  /** "structure" (architecture, structure, roofs) or "service"; null when the body was not read. */
  readonly role: "structure" | "service" | null;
  /** exact: its solids are its surface. sampled: a round or oval section measured on corners on its curve. mesh: hulls of an imported mesh. envelope: an envelope round its lofts, which the real part stands inside. box: only its box. unread: not worked out. none: no body the check measures. */
  readonly read: "exact" | "sampled" | "mesh" | "envelope" | "box" | "unread" | "none";
  /** With `sampled`: how far its real surface can stand outside the corners. */
  readonly facet?: Measure;
}

/** The numbers behind one pair's clearance. It tests nothing: compare `least` with `clearance` yourself. */
export interface ClearanceEvidence {
  readonly status: ClearanceEvidenceStatus;
  readonly first: ClearanceEvidenceBody;
  readonly second: ClearanceEvidenceBody;
  /** The clearance the soft clash check holds this pair to; null when it was not measured. */
  readonly clearance: Measure | null;
  /** measured: the gap on the solids, the most the real gap can be. broad_phase_only: the gap between boxes or envelopes, the least it can be. */
  readonly gap?: Measure;
  /** measured: the least the real gap can be; equal to `gap` when both bodies are exact, but less where the check takes the wall at a recess as a little thicker than it is. */
  readonly least?: Measure;
  /** measured: how deep the solids overlap, when they do. */
  readonly overlap?: Measure;
  readonly note: string;
}

const evidenceLength = (mm: number): Measure => measure("length", mm, "mm");

/** A clearance given as a length measure only, like `units.in(1)`: no bare number, no second unit label to misread. */
function clearanceOptionMm(value: Measure | undefined, name: "softClearance" | "structureClearance"): number | undefined {
  if (value === undefined) return undefined;
  const what = `checks.clearanceEvidence: ${name}`;
  if (!value || typeof value !== "object" || (value as { kind?: unknown }).kind !== "length") throw new ScriptBuildError(`${what} must be a length, like units.in(1).`);
  let mm: number;
  try {
    mm = lengthOptionIn(value, "mm", what);
  } catch (e) {
    throw new ScriptBuildError(e instanceof Error ? e.message : String(e));
  }
  if (!(mm >= 0)) throw new ScriptBuildError(`${what} must be a length of 0 or more.`);
  return mm;
}

function evidenceOf(e: LintClearanceEvidence): ClearanceEvidence {
  const body = (b: LintClearanceEvidence["first"]): ClearanceEvidenceBody => {
    const { facetMm, ...rest } = b;
    return { ...rest, ...(facetMm !== undefined ? { facet: evidenceLength(facetMm) } : {}) };
  };
  return {
    status: e.status,
    first: body(e.first),
    second: body(e.second),
    clearance: e.clearanceMm === null ? null : evidenceLength(e.clearanceMm),
    ...(e.gapMm !== undefined ? { gap: evidenceLength(e.gapMm) } : {}),
    ...(e.leastMm !== undefined ? { least: evidenceLength(e.leastMm) } : {}),
    ...(e.overlapMm !== undefined ? { overlap: evidenceLength(e.overlapMm) } : {}),
    note: e.note,
  };
}

export const checks = {
  blindShade,
  /** Fire evidence for a handoff, one row per assembly. Read-only; never a pass. */
  assemblyFireEvidence,
  steerSlew,
  heldTrack,
  vehicleSteer,
  articulatedYard,
  loadedHandover,
  scissorLift,
  momentBalance,
  timedVehiclePair,
  drivenMotion,
  trailerHitch,
  move,
  placedPartFit,
  /** Check a move (slide, turn/slew, steered vehicle, path) or standing position against live operational site-safety zones. */
  safetyZones: safetyZonesCheck,
  /** Ask about an unmarked split only when all saved dividers and floor cuts are visible. */
  openSpaceBoundaries(ctx: ScriptContext, spec: OpenSpaceBoundariesSpec): OpenSpaceBoundariesResult {
    assertKnownOptions(spec, OPEN_SPACE_BOUNDARY_OPTIONS, "checks.openSpaceBoundaries");
    return onUneditedInput(ctx, "checks.openSpaceBoundaries", (model, slice) => {
      if (!model || !slice?.complete || slice.reads.all !== true || slice.linkedSources?.length) {
        return { status: "not_verified", reason: "Use reads.all on a complete native model without linked references before staging edits." };
      }
      return checkOpenSpaceBoundaries(model, spec);
    });
  },
  routedTension,
  dockLeveller,
  uses,
  /** Attach the current sprinkler evidence tag to every dependent code note. */
  sprinklered(ctx: ScriptContext, notes: readonly string[] = []): SprinkleredReport {
    return readSprinklered(ctx, notes);
  },
  /** Check supplied measurements and occupant allocations. Native stair geometry is nominal only. */
  exitWidth(ctx: ScriptContext, spec: ExitWidthSpec): ExitWidthReport {
    return onWorking(ctx, "checks.exitWidth", (model) => {
      const exits = spec.exits.map((exit) => {
        if (exit.kind !== "stair") return exit;
        const el = model.elements[exit.id];
        if (el && asStair(el)) return exit;
        // A missing stair cannot inherit measurements for a different or unavailable object.
        return { id: exit.id, kind: exit.kind, minimum: exit.minimum };
      });
      return evaluateExitWidth({ ...spec, exits });
    });
  },
  /** Test supplied faces against a 3D region without inferring a material thickness. */
  surfaceContacts({ min, max, triangles }: SurfaceContactsSpec): SurfaceContactsResult {
    if (!Array.isArray(triangles) || triangles.length > MAX_REFERENCE_TRIANGLES) {
      throw new ScriptBuildError(`Pass at most ${MAX_REFERENCE_TRIANGLES} triangles per check.`);
    }
    const faces = triangles.map((triangle, i) => {
      if (!Array.isArray(triangle) || triangle.length !== 3) throw new ScriptBuildError(`Give three points for triangle ${i}.`);
      return triangle.map(contactPointMm);
    });
    return referenceSurfaceContacts({ min: contactPointMm(min), max: contactPointMm(max) }, faces);
  },
  /** Compare a saved room or explicit zone with the named finish areas, before any script edits. */
  floorFinishCoverage,
  /** Validate floor-finish coverage on the proposed final working model (union of selected finishes in the relevant phase). */
  validateFloorFinishCoverage,
  /** Configure or update an opted-in server-side floor-finish coverage guard target on the model. */
  configureFloorFinishCoverage,
  /** Remove an opted-in server-side floor-finish coverage guard target from the model. */
  removeFloorFinishCoverage,
  /** Attach an explicit exclusion confirmation bound to a preview digest onto the emitted edit batch. */
  confirmFloorFinishExclusion,
  /** List opted-in floor-finish coverage targets configured on the model. */
  floorFinishCoverageTargets,
  /** Measure gaps along the explicitly selected eave of a saved roof. */
  gutterCoverage(ctx: ScriptContext, spec: GutterCoverageSpec): GutterCoverage {
    if (spec) {
      assertKnownOptions(spec, gutterOptions, "checks.gutterCoverage");
      if (spec.rim) assertKnownOptions(spec.rim, gutterRimOptions, "checks.gutterCoverage rim");
      if (Array.isArray(spec.exclusions)) {
        for (const gap of spec.exclusions) if (gap) assertKnownOptions(gap, gutterExclusionOptions, "checks.gutterCoverage exclusion");
      }
    }
    return onUneditedInput(ctx, "checks.gutterCoverage", (model, slice) => {
      if (!model || !slice) return { status: "not_verified", reason: "Check the saved roof and gutters before staging any edits." };
      if (!spec) {
        return { status: "not_verified", reason: "Give a roofId, facetIndex, eave, gutterIds and only a supported rim, exclusions and tolerances." };
      }
      return checkGutterCoverage(model.elements, spec, solidReads(ctx));
    });
  },
  /**
   * What runs inside a wall, a floor, a ceiling's space, or a box: every pipe, duct, conduit, fitting and service part whose body
   * passes through the zone (or comes within `margin`, default 1 in.), nearest the face first, with its system, what it
   * carries, its size, its depth from the face and the panel circuit it is on. Give `{ opening }` to list what a planned
   * wall opening in the same script would cut, `{ floor, openingAt }` for an opening in a floor. Read only, from the model:
   * it never says a circuit is off. Needs `reads: { all: true }`.
   */
  servicesIn,
  /**
   * Compare a linked point-cloud scan (#2272) against modeled hidden services in a cut or core zone (#2281).
   * Classifies each modeled service as `confirmed`, `shifted` (with displacement vector and warning that the scanned
   * service is not where the model says), or `unverified` (never assuming a concealed service with no scan points is
   * absent), and reports remaining dense scan clusters inside the cut/core zone as possible `unmodeled` services.
   * Strictly read-only. Needs `reads: { all: true, pointClouds: true }`.
   */
  compareScannedServices,
  /**
   * Hidden services in a cut/core zone as field layout points with `#2277` survey site coordinates
   * (`northing`, `easting`, `elevation`), directly accepted by `documents.exportModel` for
   * `layout-points-csv`, `layout-points-dxf`, and `layout-points-landxml`. Reuses `checks.servicesIn`
   * and the model's saved survey basis (refusing without one, never guessing coordinates), carrying
   * circuit/system metadata, `notChecked`, and the live-circuit safety note. Needs `reads: { all: true }`.
   */
  servicesInLayoutPoints,
  /** Check a selected insulation proxy against one solid, without inferring material or intent. */
  insulationPenetration(ctx: ScriptContext, spec: InsulationPenetrationSpec): InsulationPenetrationResult {
    return onWorking(ctx, "checks.insulationPenetration", model =>
      checkInsulationPenetration(model.elements, spec, solidReads(ctx)));
  },
  /** Check an explicit contact or air gap over the requested planar patch. */
  insulationFit(ctx: ScriptContext, spec: InsulationFitSpec): InsulationFitResult {
    return onWorking(ctx, "checks.insulationFit", model =>
      checkInsulationFit(model.elements, spec, solidReads(ctx)));
  },
  /**
   * Stage a change to the check rule settings kept in the model: turn a rule
   * off or on, set its severity, set its parameters, for the project (default)
   * or the firm. One edit, saved only when the person approves the preview
   * like any other; it is one undo, and a branch keeps its own until it merges.
   * Refuses a rule this model doesn't run and a parameter the rule doesn't
   * declare, in words.
   */
  configureRules(ctx: ScriptContext, spec: ConfigureRulesSpec): ConfigureRulesResult {
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      throw new ScriptBuildError('checks.configureRules needs the rules to set, e.g. { rules: { "clash-soft": { severity: "error" } } }. List them with checks.rules(ctx).');
    }
    assertKnownOptions(spec, CONFIGURE_RULES_OPTIONS, "checks.configureRules");
    if (typeof spec.rules !== "object" || spec.rules === null) {
      throw new ScriptBuildError('checks.configureRules needs the rules to set, e.g. { rules: { "clash-soft": { severity: "error" } } }. List them with checks.rules(ctx).');
    }
    const layer: RuleSettingLayer = spec.layer ?? "project";
    if (!RULE_SETTING_LAYERS.includes(layer)) throw new ScriptBuildError(`checks.configureRules: layer is "project" or "firm"; "${String(spec.layer)}" was given.`);
    const plan = onWorking(ctx, "checks.configureRules", (model) => planRuleSettings(model, activeLintRules(), {
      layer: LAYER_NAME[layer],
      rules: spec.rules,
      ...(spec.replace !== undefined ? { replace: spec.replace } : {}),
      ...(spec.note !== undefined ? { note: spec.note } : {}),
    }));
    if (!plan.ok) throw new ScriptBuildError(`checks.configureRules: ${plan.problem}. checks.rules(ctx) lists every rule and its parameters.`);
    if (plan.entry) ctx.edit({ type: "save_catalog_entry", entry: plan.entry });
    const named = Object.keys(spec.rules);
    const rules = named.length === 0 ? [] : onWorking(ctx, "checks.configureRules", (model) => listCheckRules(model, { ids: named }));
    return { layer, changed: plan.changed, rules };
  },
  /**
   * Segments and fittings that reach no equipment: by default no part joined
   * to a run of `system`, directly (`run_segment.links`) or through a fitting
   * port (`run_fitting.ports[].link`). Check this before deleting "orphan"
   * runs. Reads: `part`, `run_segment`, `run_fitting` (and `mep_system` to name
   * a system).
   */
  orphanRuns(ctx: ScriptContext, options: OrphanRunsOptions = {}): OrphanRunsReport {
    return onWorking(ctx, "checks.orphanRuns", (model) => orphanRuns(model, options));
  },
  /** Check one upper stair connection, including unbound and unmeasurable cases that a finding count cannot distinguish. */
  stairArrival(ctx: ScriptContext, stairId: string, spec: { readonly tolerance?: Measure } = {}): StairArrivalCheck {
    return onWorking(ctx, "checks.stairArrival", model => {
      const el = model.elements[stairId];
      const stair = el && asStair(el);
      const toleranceMm = readLintConfig(spec.tolerance ? { tolerance_in: inches(spec.tolerance, "Tolerance") } : {}).tolerance_in * 25.4;
      if (!el || !stair) return { status: "unknown", stairId, toleranceMm, reason: "Read a native stair by id or include architecture.stair in reads.kinds." };
      return checkStairArrival(model.elements, stair, toleranceMm, arrivalReadIssue(sliceOf(ctx), model, el, "exit"));
    });
  },
  /**
   * Check both lower entry and upper exit walking surfaces of one native stair
   * against their named slabs (or explicit exemptions), measuring horizontal gap,
   * elevation error, and continuous usable contact width across each edge.
   */
  stairContinuity(ctx: ScriptContext, stairId: string, spec: StairContinuitySpec = {}): StairContinuityCheck {
    assertKnownOptions(spec, STAIR_CONTINUITY_OPTIONS, "checks.stairContinuity");
    return onWorking(ctx, "checks.stairContinuity", model => {
      const el = model.elements[stairId];
      const stair = el && asStair(el);
      if (!el || !stair) return { stairId, status: "unknown", reason: "Read a native stair by id or include architecture.stair in reads.kinds." };
      const toleranceMm = readLintConfig(spec.tolerance ? { tolerance_in: inches(spec.tolerance, "Tolerance") } : {}).tolerance_in * 25.4;
      const rule = activeLintRules().find(r => r.id === STAIR_ARRIVAL_RULE);
      const config = effectiveLintConfig(model, readLintConfig({ ruleset: "coordination" }));
      const params = rule ? effectiveRuleParams(rule, config.rule_overrides?.[STAIR_ARRIVAL_RULE]?.params) : {};
      const defaultMinIn = typeof params.min_usable_width_in === "number" && params.min_usable_width_in > 0 ? params.min_usable_width_in : undefined;
      const minUsableWidthMm = spec.minUsableWidth !== undefined
        ? inches(spec.minUsableWidth, "Minimum usable width") * 25.4
        : defaultMinIn !== undefined
          ? defaultMinIn * 25.4
          : undefined;
      const requireBothEnds = spec.requireBothEnds ?? (params.require_both_ends === true);
      const slice = sliceOf(ctx);
      return checkStairContinuity(model.elements, stair, {
        toleranceMm,
        ...(minUsableWidthMm !== undefined ? { minUsableWidthMm } : {}),
        requireBothEnds,
        readIssue: (end) => arrivalReadIssue(slice, model, el, end),
      });
    });
  },
  /**
   * Check wall-to-slab support/contact coverage across an explicit station span
   * (`"full"` or `{ from, to }`) for one target or a batch of `requirements`,
   * distinguishing explicitly required contact (`intent: "contact_required"`, default)
   * from ordinary elevation binding (`intent: "elevation_only"` -> `status: "not_required"`).
   * Accounts for slab outer boundaries (`beyond_edge`), authored slab openings (`over_opening`),
   * vertical clearance tolerance (`vertical_gap`), and fail-closed unverifiable geometry
   * (`not_verified` for sloped slabs, missing elements/levels, invalid rings, or hosted cutters).
   */
  wallSlabContact(ctx: ScriptContext, spec: WallSlabContactSpec): WallSlabContactReport {
    const parsed = parseWallSlabContactSpec(spec);
    return onWorking(ctx, "checks.wallSlabContact", model => {
      const slice = sliceOf(ctx);
      const defaultToleranceMm = parsed.defaultToleranceMm ?? readLintConfig({}).tolerance_in * 25.4;
      const cutKinds = slabCutKinds();
      const missingCutterRead = Boolean(
        slice && !slice.complete && cutKinds.length > 0
        && !cutKinds.every(kind => slice.reads.kinds?.includes(kind)),
      );
      return evaluateWallSlabContact(model, parsed.requirements, {
        defaultToleranceMm,
        readIssue: () => (missingCutterRead
          ? "Read the complete model (reads: { all: true }) or include registered slab cutter kinds in reads.kinds."
          : undefined),
      });
    });
  },
  /**
   * Enumerate per-connection verification coverage (`pass`, `fail`, `unknown`, `not_applicable`)
   * before any finding or severity filtering, so zero findings never silently certifies
   * an unmeasured, unbound, disabled, or unsupported connection.
   */
  verificationCoverage(ctx: ScriptContext, spec: VerificationCoverageSpec = {}): VerificationCoverageReport {
    assertKnownOptions(spec, VERIFICATION_COVERAGE_OPTIONS, "checks.verificationCoverage");
    const issue = clashOptionsIssue(spec, "script");
    if (issue) throw new ScriptBuildError(issue);
    const raw: RawVerificationCoverageOptions = {
      ...(spec.ruleset ? { ruleset: spec.ruleset } : {}),
      ...(spec.types ? { types: spec.types } : {}),
      ...(spec.scope ? { scope: spec.scope } : {}),
      ...(spec.level ? { level: spec.level } : {}),
      ...(spec.ids ? { ids: spec.ids } : {}),
      ...(spec.tolerance ? { toleranceIn: inches(spec.tolerance, "Tolerance") } : {}),
      ...(spec.skipRules ? { skipRules: spec.skipRules } : {}),
      ...(spec.onlyRules ? { onlyRules: spec.onlyRules } : {}),
      ...(spec.ruleParams ? { ruleParams: spec.ruleParams } : {}),
    };
    return onWorkingWithTouched(ctx, "checks.verificationCoverage", (model, touchedIds) =>
      evaluateVerificationCoverage(model, raw, touchedIds, sliceOf(ctx)),
    );
  },
  /**
   * Building-code geometry for stairs, guards and parking garages (IBC 2021 1011, 1015, 406):
   * every item measured, each `fail`, `pass` (with the measured value and the limit) or
   * `unverified` (the model lacks what the check needs, or stairs are in a linked model). Limits are the rules' parameters in
   * force, so `checks.configureRules` changes them for a jurisdiction. Needs `reads: { all: true }`.
   */
  buildingCode(ctx: ScriptContext, spec: BuildingCodeSpec = {}): BuildingCodeReport {
    return onCompleteWorking(ctx, "checks.buildingCode", (model) => evaluateBuildingCode(model, spec, (ids) => listCheckRules(model, { ids }), sliceOf(ctx)?.linkedSources));
  },
  /**
   * A fall-hazard design review: unguarded slab and roof edges and openings where the drop is more
   * than `minDrop` and nothing modelled reaches `guardHeight`, with parts near each run. Both are
   * the person's to supply. Uses the guard rule's edge scan. With construction stages, each run
   * and opening says whether it is open in the finished model or only until a later stage guards
   * it (`timing`). Needs `reads: { all: true }`. Not a code compliance check or a safety certification.
   */
  fallHazards(ctx: ScriptContext, spec: FallHazardsSpec): FallHazardReport {
    assertFallHazardsSpec(spec);
    return onCompleteWorking(ctx, "checks.fallHazards", (model) => readFallHazards(model, spec));
  },
  /**
   * The details that often turn into RFIs: the `constructability` rule set (wall tops short of the
   * structure, ceilings through the roof, bad slab openings, service clearances, blocked doors,
   * unsupported equipment, open duct and pipe ends) over the whole model, each finding counted once
   * by category and level. Says what it could not judge beside the counts. Read only; needs
   * `reads: { all: true }`. Raise a question on a finding with `documents.addQuestion`.
   */
  constructability(ctx: ScriptContext, spec: ConstructabilitySpec = {}): ConstructabilityReview {
    if (spec === null || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptBuildError("checks.constructability takes an options object, e.g. { levels: [\"Level 2\"] }.");
    assertKnownOptions(spec, CONSTRUCTABILITY_OPTIONS, "checks.constructability");
    if (spec.includeLinked !== undefined && typeof spec.includeLinked !== "boolean") throw new ScriptBuildError("checks.constructability: includeLinked is true or false.");
    return onCompleteWorking(ctx, "checks.constructability", (model) => {
      const options: ConstructabilityOptions = {
        ...(spec.levels !== undefined ? { levels: spec.levels } : {}),
        ...(spec.rooms !== undefined ? { rooms: spec.rooms } : {}),
        ...(spec.categories !== undefined ? { categories: spec.categories } : {}),
        ...(spec.minSeverity !== undefined ? { minSeverity: spec.minSeverity } : {}),
        ...(spec.maxFindings !== undefined ? { maxFindings: spec.maxFindings } : {}),
        ...(spec.units !== undefined ? { units: spec.units } : {}),
        ...(spec.stage !== undefined ? { stage: spec.stage } : {}),
      };
      const problem = constructabilityOptionsProblem(model, options);
      if (problem) throw new ScriptBuildError(`checks.constructability: ${problem}`);
      const sources = spec.includeLinked === false ? [] : sliceOf(ctx)?.linkedSources ?? [];
      return constructabilityReview(model, { ...options, ...(sources.length > 0 ? { linked: linkedIndexesFromSources(sources) } : {}) });
    });
  },
  /**
   * Which disciplines the whole model draws, by each element's class, with element counts and the elements no
   * class recognizes (by kind). The editor's Focused layout reads the same to choose its trade tabs.
   */
  disciplinesInUse: disciplinesInUseRead,

  /**
   * The check rules this model runs: each rule's id, what it flags (with its code clause), pack, version
   * and the rule sets that run it; its shipped severity and the one in force; whether it runs here; the
   * stored layers that changed it (firm, project); and each declared parameter with its default and the
   * value in force. Read the ids here, then run a named few with `checks.clashes(ctx, { onlyRules })`,
   * or change a rule for the project with `checks.configureRules`. Read only.
   */
  rules(ctx: ScriptContext, spec: CheckRulesSpec = {}): readonly CheckRuleInfo[] {
    return onWorking(ctx, "checks.rules", (model) => listCheckRules(model, spec));
  },
  /** Create a deterministic witness replay for two named elements in the complete working model. */
  inspectDecision(ctx: ScriptContext, spec: { subjectId: string; obstacleId: string; commandId: string; sequence: number }): Promise<DecisionReview> {
    const finish = onCompleteWorking(ctx, "checks.inspectDecision", model => prepareClashDecision(model, {
      subjectId: spec.subjectId, obstacleId: spec.obstacleId, sequence: spec.sequence, commandId: spec.commandId,
      actor: `script:${ctx.kind}`,
    }));
    return finish();
  },
  /** Every matching finding (worst first): rule, elements, location and fix hint. Routed services are checked against native roof solids, including slopes. Supports filtering by `types`, `minSeverity`, `scope`, tolerances, `maxFindings`, and `onlyRules` (run the named rules and no others). */
  clashes(ctx: ScriptContext, spec: ClashCheckSpec = {}): readonly Finding[] {
    const findings = runClashCheck(ctx, spec);
    // A bare list has nowhere to carry a linked-coverage warning. Report it once per script.
    if (spec.includeLinked !== false && !comparingResults(ctx) && !reportKeys(ctx).has("partial-linked-clashes")) {
      const slice = sliceOf(ctx);
      const warning = [unreadLinksWords(slice?.linkedUnread), linkedGeometryWarning(slice)].filter(Boolean).join(" ");
      if (warning) {
        ctx.report("Clash check scope", warning);
        reportKeys(ctx).add("partial-linked-clashes");
      }
    }
    return findings;
  },
  /**
   * The numbers behind one pair's clearance (#2316), read the way the soft clash check reads it: what each body was
   * measured on, the clearance the check holds the pair to, and the gap. `status`: `measured` on both bodies' solids;
   * `broad_phase_only` when a body is known only by its box or by an envelope round its lofts (`gap` is then to that,
   * the least the real gap can be); `unread` when a body's solid could not be worked out (not clear); `unsupported`
   * when the check does not measure the pair (the same element, pieces joined end to end, phases that never stand
   * together, an analytical stand-in, or an element with no body). A slab cut into pieces is measured as one slab.
   * Give a clearance as a length, like `units.in(1)`. A round or oval section is measured on corners on its curve, so `least` can be under `gap`: the
   * real gap is between them. It tests no clearance and changes nothing. Needs `reads: { all: true }`.
   */
  clearanceEvidence(ctx: ScriptContext, spec: ClearanceEvidenceSpec): ClearanceEvidence {
    if (Array.isArray(ctx) || !spec || typeof spec !== "object") throw new ScriptBuildError("checks.clearanceEvidence(ctx, spec) takes your script's ctx, then { first, second }.");
    assertKnownOptions(spec, CLEARANCE_EVIDENCE_OPTIONS, "checks.clearanceEvidence");
    for (const key of ["first", "second"] as const) {
      if (typeof spec[key] !== "string" || !spec[key].trim()) throw new ScriptBuildError(`checks.clearanceEvidence needs ${key}: an element id.`);
    }
    const softClearanceMm = clearanceOptionMm(spec.softClearance, "softClearance");
    const structureClearanceMm = clearanceOptionMm(spec.structureClearance, "structureClearance");
    return onCompleteWorking(ctx, "checks.clearanceEvidence", (model) => {
      for (const id of [spec.first, spec.second]) {
        const el = model.elements[id];
        if (!el || (el as { deleted?: boolean }).deleted) throw new ScriptBuildError(`checks.clearanceEvidence: no element ${id} in this model.`);
      }
      return evidenceOf(lintClearanceEvidence(model.elements, spec.first, spec.second, {
        ...(softClearanceMm !== undefined ? { softClearanceMm } : {}),
        ...(structureClearanceMm !== undefined ? { structureClearanceMm } : {}),
      }));
    });
  },
  /**
   * Beams, pipes, ducts, fittings, accessories, parts and floor-standing components in a door's clear floor: its leaf swing
   * (native doors) and the landing on each side (native and linked IFC doors), below the door head. A component counts
   * where it stands: a footing, its bars or a pile under the floor doesn't, and one that rises through the floor does. The
   * `architecture.door_clearance` (warning), `architecture.exterior_door_landing` (error) and `architecture.door_landing_side`
   * (a note: beside the landing, clear of the door's width) rules, run alone with these parameters for this check only.
   */
  doorClearance(ctx: ScriptContext, spec: DoorClearanceSpec = {}): readonly Finding[] {
    const params: Record<string, RuleParamValue> = {
      ...(spec.codeBasis !== undefined ? { code_basis: spec.codeBasis } : {}),
      ...(spec.landingDepth ? { landing_depth_in: inches(spec.landingDepth, "Landing depth") } : {}),
      ...(spec.widthAllowance ? { width_allowance_in: inches(spec.widthAllowance, "Width allowance") } : {}),
    };
    return checks.clashes(ctx, {
      onlyRules: DOOR_CLEARANCE_RULES,
      scope: spec.scope ?? "all",
      maxFindings: spec.maxFindings ?? 100,
      ...(Object.keys(params).length > 0 ? { ruleParams: Object.fromEntries(DOOR_CLEARANCE_RULES.map((id) => [id, params])) } : {}),
      ...(spec.level !== undefined ? { level: spec.level } : {}),
      ...(spec.ids !== undefined ? { ids: spec.ids } : {}),
      ...(spec.involving !== undefined ? { involving: spec.involving } : {}),
      ...(spec.includeLinked !== undefined ? { includeLinked: spec.includeLinked } : {}),
      ...(spec.minSeverity !== undefined ? { minSeverity: spec.minSeverity } : {}),
    });
  },
  /** Configurable clash & clearance report (`detail: "summary" | "compact" | "full"`) with counts by severity and rule. */
  clashReport(ctx: ScriptContext, spec: ClashReportSpec = {}): ClashReport {
    if (spec.compare !== undefined && typeof spec.compare !== "boolean") throw new ScriptBuildError("Set compare to true or false.");
    const raw = { ...toRawOptions(spec), ...(spec.compare ? { compare: true } : {}) };
    return onWorkingWithTouched(ctx, "checks.clashReport", (model, touchedIds) => finish(reportSteps(model, raw, touchedIds, sliceOf(ctx), undefined, scriptIndexOf(ctx))));
  },
  /**
   * The finding ledger for some elements (#2261): each finding about them (clashes checked near them, the model's own
   * sources, and every decision on file that names them), where it stands on this copy (`open`, `accepted_known`,
   * `waived`, `deferred_to_stage`, `override`, `earlier_version`, `lapsed`), who decided, when and why, and the
   * questions and determinations it links to (cited in the reason, linked by a typed link, or answering a cited
   * question). `found` says whether a source reported it on this run (null: its source wasn't read). Reads only;
   * a person records a decision (`record_finding_disposition`). Needs the whole model (`reads: { all: true }`).
   */
  findingLedger(ctx: ScriptContext, spec: FindingLedgerSpec = {}): FindingTrace {
    return readFindingLedger(runClashCheck, ctx, spec);
  },
  /** Compare scheduled quantities with placed parts and check every part's required service ports. */
  partInventory(ctx: ScriptContext, spec: PartInventorySpec): PartInventoryReport {
    return onCompleteWorking(ctx, "checks.partInventory", model => partInventoryOf(model, spec));
  },
  /** Unified inventory of open duct/pipe run ends and unconnected placed-part connectors (duct, pipe, electrical), respecting intentional dispositions (`connectorDispositions`, `openAsDesigned`, weather hoods). */
  openEnds(ctx: ScriptContext, spec: OpenEndsSpec = {}): OpenEndsReport {
    return onWorkingWithTouched(ctx, "checks.openEnds", (model, touchedIds) => evaluateOpenEnds(model, spec, touchedIds));
  },
  /**
   * Evaluate configurable spatial containment & routing-zone policy rules (layered
   * `addon -> firm -> project` plus any ad-hoc `rules` passed here) across matching
   * run segments using an O(N) 2D spatial grid over walls, ceilings, slabs and spaces.
   * Set wallFaceClearanceMm on a rule to check the outside width including wrap
   * along the entire segment. For a service_chase, name both parallel wall
   * IDs, maxGapMm and clearanceMm in serviceChases. Read both walls and levels.
   * The pair must stand throughout the run's lifetime.
   * Check framing, openings and fittings separately.
   */
  routingZones(ctx: ScriptContext, options: RoutingZonesSpec = {}): RoutingZoneReport {
    return onWorking(ctx, "checks.routingZones", (model) =>
      evaluateRoutingZones(model, {
        ...(options.rules ? { rules: options.rules } : {}),
        ...(options.firmRules ? { firmRules: options.firmRules } : {}),
        ...(options.domains ? { domains: options.domains } : {}),
        ...(options.segmentIds ? { segmentIds: options.segmentIds } : {}),
        ...(options.onlyRuleIds ? { onlyRuleIds: options.onlyRuleIds } : {}),
        ...(options.cellSizeMm !== undefined ? { cellSizeMm: options.cellSizeMm } : {}),
      }),
    );
  },
  /**
   * Declaratively configure project-level spatial containment & routing-zone policy
   * rules in one edit (`set_routing_zone_rules`), persisted on `organizationOf(model)`
   * so rules round-trip across undo/redo/sync and automatically feed `FINDING_SOURCE_POINT`.
   */
  setRoutingZoneRules(ctx: ScriptContext, rules: readonly RoutingZoneRule[]): SetRoutingZoneRulesResult {
    const problems = routingZoneRuleProblems(rules);
    if (problems.length > 0) {
      throw new ScriptBuildError(`checks.setRoutingZoneRules: ${problems[0]}`);
    }
    ctx.edit({
      type: "set_routing_zone_rules",
      rules: [...rules],
    });
    return {
      ruleCount: rules.length,
      ruleIds: rules.map((r) => r.id),
    };
  },
  /** Field-level 3-way branch merge & conflict inspection/resolution: auto-merges disjoint field edits (and optional `ModelSettings` via `threeWayMergeSettings`) and returns structured per-field conflicts (`base / ours / theirs`) for agents or reviewers to resolve. */
  mergeBranches(ctx: ScriptContext, spec: MergeBranchesSpec): MergeBranchesReport {
    const { ours, compareClashes } = spec;
    const runMerge = (model: ModelState): MergeBranchesReport => {
      if (compareClashes && ours !== undefined) {
        throw new ScriptReadError("To compare clashes against this working target, omit ours and set reads: { all: true, linked: true }.");
      }
      const baseMap = asElementMap(spec.base, "base", "checks.mergeBranches");
      const oursMap = ours !== undefined ? asElementMap(ours, "ours", "checks.mergeBranches") : model.elements;
      const theirsMap = asElementMap(spec.theirs, "theirs", "checks.mergeBranches");
      const at = (m: ElementSnapshotMap) => (id: ElementId): BimElement | null => m[id] ?? null;
      const onTheirs = (spec.changedOnTheirs ?? inferChangedIds(baseMap, theirsMap)) as ElementId[];
      const onOurs = (spec.changedOnOurs ?? inferChangedIds(baseMap, oursMap)) as ElementId[];
      const docs = onTheirs.some((id) => {
        const el = theirsMap[id];
        return el?.kind === "view" || el?.kind === "viewport" || el?.kind === "drawing_item";
      }) ? mergeDocuments(ours ?? model) : undefined;
      const merged =
        spec.resolutions && spec.resolutions.length > 0
          ? resolveThreeWayMerge(at(baseMap), at(oursMap), at(theirsMap), onTheirs, onOurs, spec.resolutions, undefined, docs)
          : threeWayMerge(at(baseMap), at(oursMap), at(theirsMap), onTheirs, onOurs, undefined, docs);
      const mergeSettings =
        spec.baseSettings !== undefined || spec.oursSettings !== undefined || spec.theirsSettings !== undefined;
      const settings: SettingsMergeResult | undefined = mergeSettings
        ? threeWayMergeSettings(
            spec.baseSettings ?? settingsOfSnapshot(spec.base) ?? DEFAULT_SETTINGS,
            spec.oursSettings ?? (ours !== undefined ? settingsOfSnapshot(ours) : model.settings) ?? DEFAULT_SETTINGS,
            spec.theirsSettings ?? settingsOfSnapshot(spec.theirs) ?? DEFAULT_SETTINGS,
            spec.resolutions ?? [],
          )
        : undefined;
      const conflicts = settings?.conflict ? [...merged.conflicts, settings.conflict] : merged.conflicts;
      return {
        ...merged,
        conflicts,
        ...(settings ? { settings } : {}),
        clean: conflicts.length === 0,
        ...(compareClashes && !conflicts.length
          ? compareMergeClashes(model, merged, sliceOf(ctx), compareClashes, settings?.nextSettings ?? undefined)
          : {}),
      };
    };
    // A partial read can omit an existing record; that is not a deletion.
    return ours === undefined
      ? onCompleteWorking(
          ctx,
          "checks.mergeBranches",
          runMerge,
          "checks.mergeBranches needs a complete working model when ours is omitted. Set reads: { all: true } or supply the full ours snapshot.",
        )
      : onWorkingWithTouched(ctx, "checks.mergeBranches", runMerge);
  },
  /** Rebase a command batch authored against an earlier `base` model onto the live working head (or an explicit `head` snapshot); preserves `originalDiff` even on conflict and surfaces structured `conflicts` + `blockingDeterminationIds`. */
  rebaseCommands(ctx: ScriptContext, spec: RebaseCommandsSpec): RebaseCommandsResult {
    assertNotPartialSlice(spec.base, "base", "checks.rebaseCommands");
    if (spec.head !== undefined) assertNotPartialSlice(spec.head, "head", "checks.rebaseCommands");
    const runRebase = (model: ModelState): RebaseCommandsResult =>
      kernelRebaseCommands(spec.base, spec.head ?? model, spec.commands, {
        ...(spec.overrideDeterminationIds ? { overrideDeterminationIds: spec.overrideDeterminationIds } : {}),
      });
    // A partial read can hide existing records or active governing determinations on head.
    return spec.head === undefined
      ? onCompleteWorking(
          ctx,
          "checks.rebaseCommands",
          runRebase,
          "checks.rebaseCommands needs a complete working model when head is omitted. Set reads: { all: true } or supply the full head snapshot.",
        )
      : onWorkingWithTouched(ctx, "checks.rebaseCommands", runRebase);
  },
  /**
   * Keep some of a proposal's changes and drop the rest (#2267): runs the
   * commands in memory, then checks the kept changes alone the way the review
   * queue does (what each stands on, and the kernel's validation of the
   * reduced change). `missingDependencies` names each kept change that needs a
   * dropped one. Reads only.
   */
  partialApplyPlan(ctx: ScriptContext, spec: PartialApplyPlanSpec): PartialApplyPlanReport {
    return partialApplyPlan(ctx, spec);
  },
  /**
   * Per missing input, how many of a run's results it holds back, and the
   * one to ask for first (`ask`). Each result says what it is missing
   * (`missing: []` when complete); one that doesn't is refused, never ready.
   */
  blockingInputs(_ctx: ScriptContext, results: readonly BlockedResultInput[]): BlockingInputsReport {
    try {
      return blockingInputs(results);
    } catch (error) {
      if (error instanceof TypeError) throw new Error(`checks.blockingInputs: ${error.message}`);
      throw error;
    }
  },
  /** Build a deterministic Git-style branch, commit & version DAG (`lanes`, `nodes`, `edges` incl. fork & merge curves, ahead/behind counts) from Main + branch history. */
  historyGraph(_ctx: ScriptContext, spec: BuildHistoryGraphInput): HistoryGraph {
    return buildHistoryGraph(spec);
  },
  /**
   * Which group of elements changed a result: works `result(ctx)` out on the
   * model as it is, then with each group taken out in memory (nothing is
   * saved), and names the groups whose removal changes it (`changedBy`) or,
   * given `before`, gives the earlier answer back (`restoredBy`).
   */
  whichChanged<T>(ctx: ScriptContext, spec: WhichChangedSpec<T>): WhichChangedReport<T> {
    return whichChanged(ctx, spec);
  },
  /**
   * Bounded findings grouped by rule and level, with actual rule coverage on the native model the script read.
   * `page` lists the findings themselves, a page at a time, for one rule and level or for all: pass a page's
   * `next` back as `page.after` for the one after it. A cursor from another revision, or from a list that
   * has changed, is refused (`stale_cursor`) rather than giving a shifted page.
   */
  groupedClashReport(ctx: ScriptContext, spec: GroupedLintOptions = {}): GroupedLintReport {
    return onWorking(ctx, "checks.groupedClashReport", (model) => {
      try {
        return evaluateGroupedLint(model, spec, sliceOf(ctx)?.complete === true);
      } catch (error) {
        if (error instanceof GroupedLintOptionsError) throw new ScriptBuildError(`checks.groupedClashReport: ${error.message}`);
        throw error;
      }
    });
  },
  /**
   * Where the design is weakest: every finding from the chosen sources (clashes, a lint rule set, open
   * questions) put once in the room or space it is in, else its level, with counts by source and
   * category, density per 1,000 sf (or per 100 m²) and the elements named. No score: buckets are
   * sorted by count and ranking is the reader's call. A finding with no point, element or level is
   * `unlocated`. Reads levels, rooms (or spaces), questions and what the clash check reads. Pass
   * `changes` (what `cost.versionDelta` returns, or `{ label, elementIds }`) to see where recent changes
   * landed: each bucket counts the changed elements in it beside its findings.
   */
  riskReport(ctx: ScriptContext, spec: RiskReportSpec = {}): RiskReport {
    assertKnownOptions(spec, RISK_OPTIONS, "checks.riskReport");
    if (spec.clashes !== undefined) {
      if (!spec.clashes || typeof spec.clashes !== "object" || Array.isArray(spec.clashes)) throw new ScriptBuildError("checks.riskReport: clashes must be an options object.");
      assertKnownOptions(spec.clashes, RISK_CLASH_OPTIONS, "checks.riskReport clashes");
    }
    for (const name of ["levels", "rooms"] as const) {
      const filter: unknown = spec[name];
      if (filter !== undefined && (!Array.isArray(filter) || filter.some((id: unknown) => typeof id !== "string" || !id.trim()))) {
        throw new ScriptBuildError(`checks.riskReport: ${name} must be a list of non-empty strings.`);
      }
    }
    const requested: unknown = spec.sources === undefined ? ["clashes", "questions:open"] : spec.sources;
    if (!Array.isArray(requested) || requested.length === 0) throw new ScriptBuildError(`checks.riskReport: sources is a list of ${RISK_SOURCES.map((s) => `"${s}"`).join(", ")}.`);
    const sources = new Set<RiskSource>();
    for (const source of requested) {
      const known = RISK_SOURCES.find((candidate) => candidate === source);
      if (known === undefined) {
        throw new ScriptBuildError(`checks.riskReport: "${String(source)}" is not a source. Use ${RISK_SOURCES.map((s) => `"${s}"`).join(", ")}${nearestOf(String(source), RISK_SOURCES) ? `; did you mean "${nearestOf(String(source), RISK_SOURCES)}"?` : "."}`);
      }
      sources.add(known);
    }
    if (spec.bucket !== undefined && !RISK_BUCKETS.includes(spec.bucket)) throw new ScriptBuildError(`checks.riskReport: bucket is "room" or "level"; "${String(spec.bucket)}" was given.`);
    if (spec.units !== undefined && spec.units !== "imperial" && spec.units !== "metric") throw new ScriptBuildError(`checks.riskReport: units is "imperial" or "metric"; "${String(spec.units)}" was given.`);
    if (spec.orderBy !== undefined && spec.orderBy !== "count" && spec.orderBy !== "density") throw new ScriptBuildError("checks.riskReport: orderBy must be count or density.");
    if (spec.maxBuckets !== undefined && (typeof spec.maxBuckets !== "number" || !Number.isInteger(spec.maxBuckets) || spec.maxBuckets < 1)) throw new ScriptBuildError("checks.riskReport: maxBuckets is a whole number, 1 or more.");
    const slice = sliceOf(ctx);
    // On a partial read an id the script didn't load is not proof it was removed.
    const changes = spec.changes !== undefined ? { ...riskChangesOf(spec.changes), completeRead: !slice || sliceHoldsAll(slice) } : undefined;
    const inputs: RiskFindingInput[] = [];
    for (const source of sources) {
      if (source === "questions:open") continue;
      const ruleset: Ruleset = source === "clashes" ? "coordination" : (source.slice("ruleset:".length) as Ruleset);
      inputs.push({ source, findings: checks.clashes(ctx, { ...spec.clashes, scope: spec.clashes?.scope ?? "all", ruleset }) });
    }
    const options: RiskReportOptions = {
      ...(spec.bucket !== undefined ? { bucket: spec.bucket } : {}),
      ...(spec.levels !== undefined ? { levels: spec.levels } : {}),
      ...(spec.rooms !== undefined ? { rooms: spec.rooms } : {}),
      ...(spec.units !== undefined ? { units: spec.units } : {}),
      ...(spec.orderBy !== undefined ? { orderBy: spec.orderBy } : {}),
      ...(spec.maxBuckets !== undefined ? { maxBuckets: spec.maxBuckets } : {}),
      ...(changes ? { changes } : {}),
    };
    return onWorking(ctx, "checks.riskReport", (model) =>
      evaluateRiskReport(model, inputs, sources.has("questions:open") ? openQuestionsOf(model) : null, options));
  },
  /**
   * How design risk moves across milestones (#2282): counts by source, density (per 1,000 sf or per 100 m²),
   * signed deltas (`deltaTotal`, `deltaBySource`, `deltaDensity`) and direction (`down`, `up`, `unchanged`,
   * `new`, `resolved`) per bucket, per level, and for unlocated findings. No single composite risk score:
   * ranking stays the reader's call.
   *
   * Pass `{ versions }` (matching `reads: { riskTrend: { versions: [...] } }`) to read saved versions from the
   * model server before the script runs, or pass `{ snapshots }` with explicit `{ label, revision, report }`
   * milestone reports built from `checks.riskReport`.
   */
  riskTrend(ctx: ScriptContext, spec: RiskTrendSpec = {}): RiskTrendReport {
    const helper = "checks.riskTrend";
    if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
      throw new ScriptBuildError(`${helper}(ctx, spec) takes { versions } (matching reads.riskTrend) or { snapshots }.`);
    }
    assertKnownOptions(spec, RISK_TREND_OPTIONS, helper);
    if (spec.maxBuckets !== undefined && (typeof spec.maxBuckets !== "number" || !Number.isInteger(spec.maxBuckets) || spec.maxBuckets < 1)) {
      throw new ScriptBuildError(`${helper}: maxBuckets is a whole number, 1 or more.`);
    }
    if (spec.versions !== undefined && spec.snapshots !== undefined) {
      throw new ScriptBuildError(`${helper}: pass either versions (saved versions declared in reads.riskTrend) or snapshots, not both.`);
    }
    if (spec.snapshots !== undefined) {
      if (!Array.isArray(spec.snapshots) || spec.snapshots.length === 0) {
        throw new ScriptBuildError(`${helper}: snapshots must be a non-empty list of { label, revision, report } milestones.`);
      }
      if (spec.snapshots.length > MAX_RISK_TREND_VERSIONS) {
        throw new ScriptBuildError(`${helper}: a risk trend compares at most ${MAX_RISK_TREND_VERSIONS} versions; ${spec.snapshots.length} were given.`);
      }
      for (let i = 0; i < spec.snapshots.length; i++) {
        const snap: unknown = spec.snapshots[i];
        if (!snap || typeof snap !== "object" || Array.isArray(snap)) {
          throw new ScriptBuildError(`${helper}: snapshots[${i}] must be a { label, revision, report } object.`);
        }
        assertKnownOptions(snap, RISK_TREND_SNAPSHOT_OPTIONS, `${helper} snapshots[${i}]`);
        const candidate = snap as Partial<RiskTrendMilestoneInput>;
        if (!candidate.report || typeof candidate.report !== "object" || !Array.isArray(candidate.report.buckets) || !Array.isArray(candidate.report.sources)) {
          throw new ScriptBuildError(`${helper}: snapshots[${i}].report must be a RiskReport returned by checks.riskReport.`);
        }
      }
      try {
        return evaluateRiskTrend(spec.snapshots, spec.maxBuckets !== undefined ? { maxBuckets: spec.maxBuckets } : {});
      } catch (err) {
        throw new ScriptBuildError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (spec.versions !== undefined) {
      if (!Array.isArray(spec.versions) || spec.versions.length < 2 || spec.versions.some((v: unknown) => typeof v !== "string" || !v.trim())) {
        throw new ScriptBuildError(`${helper}: versions must be a list of 2 to ${MAX_RISK_TREND_VERSIONS} saved version ids or exact names.`);
      }
      if (spec.versions.length > MAX_RISK_TREND_VERSIONS) {
        throw new ScriptBuildError(`${helper}: a risk trend compares at most ${MAX_RISK_TREND_VERSIONS} versions; ${spec.versions.length} were given.`);
      }
    }

    const slice = sliceOf(ctx);
    const declared = slice?.reads.riskTrend;
    const wanted = spec.versions ?? declared?.versions;
    const declare = (versions: readonly string[]) =>
      `declare reads: { riskTrend: { versions: ${JSON.stringify(versions)} } } so the host reads those saved versions before the script runs.`;
    if (!declared) {
      throw new ScriptBuildError(`${helper}: ${declare(wanted ?? ["Issue 1", "Issue 2"])}`);
    }
    if (spec.versions && (spec.versions.length !== declared.versions.length || spec.versions.some((v, i) => v !== declared.versions[i]))) {
      throw new ScriptBuildError(`${helper}: this script reads ${JSON.stringify(declared.versions)}. To compare other versions, ${declare(spec.versions)}`);
    }
    const read = slice?.riskTrend;
    if (!read) {
      throw new ScriptBuildError(`${helper}: this host didn't read saved versions. Run the script through a model server that keeps saved versions (the Versions panel), or pass explicit { snapshots }.`);
    }
    if ("refused" in read) throw new ScriptBuildError(`${helper}: ${read.refused}`);
    if (spec.maxBuckets !== undefined && spec.maxBuckets < read.trend.buckets.length) {
      const cap = Math.max(1, Math.min(200, Math.floor(spec.maxBuckets)));
      return {
        ...read.trend,
        buckets: read.trend.buckets.slice(0, cap),
        omittedBuckets: read.trend.omittedBuckets + Math.max(0, read.trend.buckets.length - cap),
      };
    }
    return read.trend;
  },
  /**
   * Design options side by side: the baseline and one to four `ScenarioOverlay` options on energy
   * (`thermal.compareScenarios`, value for value), quantity changes and first cost with your own price book,
   * all from one model revision. A metric that can't run for a row is `notCompared` with the reason; ranking
   * is per metric, never a blended score. Reads the whole model; writes nothing.
   */
  compareOptions(ctx: ScriptContext, spec: CompareOptionsSpec): DesignOptionComparison {
    return compareOptions(ctx, spec);
  },
  /** Collapse consecutive repetitive micro-commits on the same lane & actor into expandable groups while preserving tips, tags, fork points, and merge endpoints. */
  collapseHistoryRows(
    _ctx: ScriptContext,
    spec: {
      readonly nodes: readonly HistoryGraphNode[];
      readonly edges: readonly HistoryGraphEdge[];
      readonly minRunLength?: number;
      readonly expandedGroupIds?: readonly string[];
    },
  ): { readonly rows: CollapsedHistoryLayout["rows"]; readonly rowIndexByNodeId: Readonly<Record<string, number>> } {
    const out = collapseHistoryRows(spec.nodes, spec.edges, {
      ...(spec.minRunLength !== undefined ? { minRunLength: spec.minRunLength } : {}),
      ...(spec.expandedGroupIds ? { expandedGroupIds: new Set(spec.expandedGroupIds) } : {}),
    });
    return { rows: out.rows, rowIndexByNodeId: Object.fromEntries(out.rowIndexByNodeId.entries()) };
  },
  /** Join two registers of the same documents by a key column (door mark, equipment tag, panel and poles) and sort every row into agree, differ (cell by cell), and only in one register. Reads only the rows given. */
  compareRegisters(_ctx: ScriptContext, spec: CompareRegistersSpec): RegisterComparison {
    if (spec) assertKnownOptions(spec, REGISTER_OPTIONS, "checks.compareRegisters");
    for (const side of [spec?.a, spec?.b]) {
      if (side) assertKnownOptions(side, REGISTER_SIDE_OPTIONS, "checks.compareRegisters register");
    }
    try {
      return compareRegisters(spec);
    } catch (error) {
      if (error instanceof TypeError) throw new Error(`checks.compareRegisters: ${error.message}`);
      throw error;
    }
  },
  /**
   * Save an ordered 3D straight-line move sequence on a placed part (what moves,
   * optional payload dimensions, ordered 3D moves, elements temporarily removed
   * per step, and optional destination). Later edits automatically recheck the
   * swept volume via the `saved-operation-blocked` lint rule.
   */
  saveOperation(ctx: ScriptContext, spec: SaveOperationSpec): SavedOperationSummary {
    return saveOperation(ctx, spec);
  },
  /** Remove a saved operation by id from a placed part. */
  removeOperation(ctx: ScriptContext, partId: string, operationId: string): void {
    removeOperation(ctx, partId, operationId);
  },
  /** List all saved operations stored in the model, or on one placed part. */
  listOperations(ctx: ScriptContext, partId?: string): readonly SavedOperationEntry[] {
    return listOperations(ctx, partId);
  },
  /**
   * Evaluate saved operations against the current model using continuous 3D
   * swept-volume collision checks along every step. Reports `clear`, `blocked`
   * (with step number, blocking elements, and contact interval), or `unchecked`
   * when any referenced element or required geometry is missing or unavailable.
   */
  checkOperations(ctx: ScriptContext, spec: CheckOperationsSpec = {}): SavedOperationsReport {
    return checkOperations(ctx, spec);
  },
  /** Return the versioned engineering ontology schema table (`mutinybim.ontology/1`): node types, 15 directed predicates, named derivation rules, and Brick / Google Digital Buildings / W3C PROV-O mappings. */
  ontologySchema() {
    return ontologySchema();
  },
  /** Run a bounded, read-only engineering ontology graph query over the working model, returning portable `mutinybim.ontology-graph/1` JSON with nodes, recorded/derived edges, traversal paths, evidence references, coverage, and truncation metadata. */
  ontologyGraph(ctx: ScriptContext, spec: OntologyGraphSpec = {}) {
    return ontologyGraph(ctx, spec);
  },
  /** Run a bounded, read-only change-impact query from one or more target element IDs or portable aliases (`ifc:*`, `linked:*`, `external:*`), returning affected runs, openings, equipment, systems, zones, spaces, candidate requirements, questions, decisions, sheets, provenance chain, and missing links in portable `mutinybim.ontology-graph/1` JSON. */
  changeImpact(ctx: ScriptContext, spec: ChangeImpactSpec) {
    return changeImpact(ctx, spec);
  },
  /**
   * Evaluate inherited edit locks (direct and indirect writes to protected
   * instances) and cross-trade checkpoint feasibility (clearances, solid
   * clashes, open-end connectivity, baseline finding identity, authorized
   * exceptions, and explicit `unknown` evidence for missing links or partial
   * slices). Compares the script's current working model against its unedited
   * input snapshot.
   */
  feasibility(ctx: ScriptContext, spec: FeasibilitySpec): CrossTradeFeasibilityReport {
    return evaluateScriptFeasibility(ctx, spec);
  },
};
