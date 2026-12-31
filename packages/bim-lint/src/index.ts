export * from "./types";
export * from "./coverage";
export * from "./engine";
export { keepingShapes, KeptShapes, type ModelShapes } from "./kept-shapes";
export { finish, inTurns, oneAtATime, stepsWithin, type Steps } from "./turns";
export * from "./decision-review";
export { assertDecisionCameraClear, decisionCameraPath } from "./decision-camera";
export * from "./block";
export * from "./constructability";
export * from "./grouped";
export { NOT_READ_BY_CLASH_CHECKS, sameForClashChecks } from "./clash-inputs";
export { effectiveLintConfig, evaluateRuleParamBasis, planRuleSettings, ruleSettingsEntryProblem, ruleSettingSources, rulesTurnedOff, severitySetBy, storedRuleOverrides, type LintRuleBasisReport, type RuleParamBasisEntry, type RuleTurnedOff, type RuleSettingPatch, type RuleSettingStagePatch, type RuleSettingsChange, type RuleSettingsPlan } from "./settings";
export { ALL_RULES, LINT_RULE_POINT, activeLintRules, lintRuleRank, withLintRank } from "./rules";
export { LOAD_RULE_FIX, loadRuleAt } from "./rules/packs/requirements";
export { SUBMITTAL_MISSING_RULE } from "./rules/packs/submittals";
export {
  RULESET_PACKS,
  effectiveRuleParams,
  elementTypeReadIssue,
  ruleInRuleset,
  ruleNotChecked,
  ruleNoSolid,
  type RuleNotChecked,
  clashComparisonKey,
  findingId,
  findingIdElementIds,
  firstOf,
  type FindingGroup,
  inspectLintRules,
  mergeRuleOverrides,
  resolveRuleConfig,
  resolveRuleParams,
  citesCodeClause,
  raiseSeverity,
  ruleOverrideProblems,
  severityLowered,
  ruleParamDefaults,
  ruleParamProblem,
  ruleSourceOf,
  rulesFor,
  type ExtensibleRuleConfig,
  type LintElementKind,
  type RuleConfigEntry,
  type RuleContext,
  type RuleDef,
  type RuleOverride,
  type RuleOverrideMap,
  type RuleParamDef,
  type RuleParamEntry,
  type RuleParamType,
  type RuleParamValue,
  type RuleSettingSource,
  type RuleScope,
} from "./rules/registry";
export * from "./rules/format";
export { emitNotChecked, isNotChecked, notCheckedWords } from "./rules/not-checked";
export { isSiteSlabName, mountingOf, type Mounting } from "./rules/packs/placement";
export { voidBase } from "./geometry/wall-cuts";
export { wallCrossing, isAccessoryOfOpening, solidInWallOpening, type MissedWallOpening, type WallOpeningMatch } from "./rules/packs/coordination";
export { castInHost, inBoreOf, seatOf, type SeatedSleeve, type UnseatedSleeve } from "./cast-in";
export { clashObstaclesNear, clashSize, obstacleBodyChanged } from "./shapes";
export { fitInStudSpace, studOverrunWords, type StudOverrun, type StudSpaceFit } from "./stud-space";
export { pointsInBand, pointsInHeightBand, measurePair, penetration, piecesTouch, closestVector, distance, loftConvex, prismConvex, boxConvex, growAabb, verticalSpan, type Aabb, type Convex, type P3, type PairMeasure } from "./geometry/convex";
export { convexBoundary, plateSolid, plateSolids, type CutPlate, planarGap, type PlanarPlate, type PlanarGap } from "./geometry/planar-fit";
export {
  LEVEL_SLOPE, backedSide, edgeFall, edgeTouches, freeEdges, lappedEdges, leadsBehind, openSide, panelOfBody, partOfEdge, sheetLaps, sheetPanel, sideOfPanel, uncoveredStretches,
  type EdgeFall, type LappedEdge, type Sheet, type SheetEdge, type SheetLap, type SheetPanel, type Stretch,
} from "./geometry/sheet-laps";
export { memberFrame, stationRange, frameBox, framePoint, frameStations, engagedInterval, engagedEdge, deepestOverlap, piecesBetween, type MemberFrame, type Ranges as MemberRanges, type Axis as MemberAxis } from "./geometry/member";
export { wallHeightsAt } from "./shapes";
export { UniformGrid } from "./spatial/grid";
export { aabbOfPoints, aabbOverlap, visitConvexEdges, visitClippedEdges, clearanceGap, facetDepthMm, type ClearanceGap } from "./geometry/convex";
export { p3 } from "./geometry/convex";
export { classSolidConvexes, measuredOnOutline, partPieces, partPrimitives, placedFloor } from "./shapes";
export { elementShape, elementName, linkedStraightSolid, convexHull2, isTangentJoint, partApproximation, coarsePieces, componentMissingClassBody, componentAssumedBody } from "./shapes";
export { bodiesNear, bodyReadKinds, type NearbyBodies, type NearbyBody, type UnreadBody } from "./nearby-bodies";
export { clearanceEvidence, clearanceReadings, type ClearanceEvidence, type ClearanceEvidenceBody, type ClearanceEvidenceStatus, type ClearanceReading, type ClearanceReadingOptions, type ClearanceReadings } from "./clearance-readings";
export { pointInPolygon, type BodyRecord, type Surface } from "./index-state";
export { compareSharedSiteClashes } from "./shared-site-clashes";
export { MERGE_CHECKS_VERSION, MERGE_CHECK_KINDS, ProposalCheckReuse, SHEET_PROOF_SEVERITY, changedSheets, keptProposalChecks, mergeProposalChecks, mergeProposalChecksAsync, mergeProposalChecksSchema, proposalChecksNeverRan, unfinishedProposalChecks, mergeCheckScopeWords, mergeCheckRemovalWords, onlyMergeRemovals, type MergeCheckScope, type MergeCheckCounts, type MergeCheckFinding, type MergeCheckKind, type MergeCheckSummary, type MergeProposalCheckOptions, type MergeProposalChecks, type ProposalCheckInput, type ProposalCheckRunner } from "./proposal-checks";
export { RULESETS, type Ruleset } from "./rulesets";
export { DUPLICATE_PIPE_RULE, NEARBY_FAMILY_RULE } from "./rules/packs/duplicate-proximity";
export {
  evaluateWallSlabContact,
  type EvaluateWallSlabContactOptions,
  type WallSlabContactItem,
  type WallSlabContactReport,
  type WallSlabContactRequirement,
  type WallSlabContactSummary,
  type WallSlabContactUnsupportedSpan,
  type WallSlabContactWitness,
} from "./rules/packs/wall-floor-junctions";
export { UNSUPPORTED_RUN_RULE, DEFAULT_MAX_UNSUPPORTED_SPAN_MM } from "./rules/packs/unsupported-run";
export { CEILING_NO_STRUCTURE_ABOVE_RULE, DEFAULT_MAX_STRUCTURE_REACH_MM } from "./rules/packs/ceiling-structure-above";
export {
  FLOOR_OPENING_NO_EDGE_FRAMING_RULE,
  DEFAULT_MIN_OPENING_SPAN_MM,
  DEFAULT_EDGE_TOLERANCE_MM,
  DEFAULT_VERTICAL_REACH_MM,
} from "./rules/packs/floor-opening-edge-framing";
export {
  DEFAULT_SAVED_OPERATION_TOLERANCE_MM,
  SAVED_OPERATION_RULE,
  evaluateModelSavedOperations,
  evaluateSavedOperation,
  modelHasSavedOperations,
  savedOperationFindingPoint,
  savedOperationMessage,
  sweptConvexContact,
  type EvaluateModelSavedOperationsOptions,
  type SavedOperationBlocker,
  type SavedOperationEvaluation,
  type SavedOperationQueryContext,
  type SavedOperationStatus,
  type SavedOperationStepResult,
} from "./saved-operations";
export { STRUCTURAL_PART_RULE } from "./rules/packs/structural-parts";
export {
  SERVICES_IN_DEFAULT_MARGIN_MM,
  SERVICES_IN_NOTE,
  ServicesInZoneError,
  servicesInZone,
  type ServiceCircuitInfo,
  type ServiceInZoneItem,
  type ServicesInZoneOptions,
  type ServicesInZonePlanRegionMm,
  type ServicesInZoneRegionMm,
  type ServicesInZoneResult,
  type ServicesInZoneSpec,
} from "./services-in";
export {
  SERVICES_SCAN_COMPARE_NOTE,
  SERVICES_SCAN_DEFAULT_MIN_POINTS,
  SERVICES_SCAN_DEFAULT_SEARCH_RADIUS_MM,
  SERVICES_SCAN_DEFAULT_TOLERANCE_MM,
  ServicesScanCompareError,
  compareScannedServicesInZone,
  type CompareScannedServicesInZoneOptions,
  type CompareScannedServicesInZoneResult,
  type CompareScannedServicesInZoneSpec,
  type ScannedServiceComparison,
  type ScannedServiceOffsetMm,
  type ScannedServiceStatus,
  type UnmodeledScanCluster,
} from "./services-scan-compare";
export {
  discoverFeasibilityImpact,
  evaluateCheckpointFeasibility,
  runCheckpointSequence,
  type CheckpointSequenceOptions,
  type CheckpointSequenceReport,
  type CheckpointSequenceStepResult,
  type CrossTradeFeasibilityInput,
  type CrossTradeFeasibilityReport,
  type FeasibilityImpact,
} from "./feasibility";
export {
  RISK_BUCKETS,
  RISK_SOURCES,
  createRiskSpatialIndex,
  evaluateRiskReport,
  openQuestionsOf,
  riskAreaDisplay,
  riskDensity,
  riskSpatialSnapshotOf,
  riskUnitsMeta,
  type RiskAreaDisplay,
  type RiskBucket,
  type RiskBucketKind,
  type RiskChangeInput,
  type RiskChanges,
  type RiskFindingInput,
  type RiskFindingLocation,
  type RiskLocatedBy,
  type RiskReport,
  type RiskReportOptions,
  type RiskRoomInfo,
  type RiskSource,
  type RiskSpatialIndex,
  type RiskSpatialSnapshot,
  type RiskUnitsMeta,
} from "./risk-report";
export {
  MAX_RISK_TREND_VERSIONS,
  RISK_TREND_BUCKET_STATUSES,
  RISK_TREND_DIRECTIONS,
  evaluateRiskTrend,
  trendDirectionOf,
  type RiskTrendBucket,
  type RiskTrendBucketStatus,
  type RiskTrendDirection,
  type RiskTrendLevel,
  type RiskTrendMilestone,
  type RiskTrendMilestoneInput,
  type RiskTrendOptions,
  type RiskTrendPoint,
  type RiskTrendReport,
  type RiskTrendUnlocated,
  type RiskTrendUnlocatedPoint,
} from "./risk-trend";
