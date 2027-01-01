import { guardKitNamespaces } from "./kit-ctx";

export * from "./define";
export * from "./determinism";
export { scriptRefusalOf, scriptRefusalSchema, type ScriptRefusal, type ScriptRepairHint } from "./refusal";
export * from "./next-step";
export {
  SLICE_FORMAT,
  MAX_SLICE_LIBRARY_PARTS,
  MAX_SLICE_UNDO_CHANGESETS,
  MAX_SLICE_UNREAD_LINKS,
  MAX_SLICE_VERSION_DELTA_LINES,
  MAX_SLICE_VERSION_DELTA_KINDS,
  MAX_SLICE_AS_BUILT_DIFFERENCES,
  RECENT_UNDO_CHANGESETS,
  modelAddOns,
  modelSliceSchema,
  MAX_LINKED_FOOTPRINT_POINTS,
  ScriptReadError,
  globMatch,
  sliceModel,
  sliceAsModel,
  sliceReader,
  type LinkedPointSample,
  type LinkedElementsFilter,
  type LinkedModelElement,
  type LinkedModelSummary,
  type LinkedOpeningsFilter,
  type LinkedSpacesFilter,
  type LinkedWallSnapScriptOptions,
  type LinkedWallsFilter,
  type ModelSlice,
  type ScriptAddOn,
  type SliceBranchInfo,
  type SliceVariantReview,
  type SliceCompareToBase,
  type SliceCompareToBaseOptionSnapshot,
  type SliceCompareToBaseSnapshots,
  type SliceOptionCopies,
  type SliceOptionCopyRefusal,
  type SliceOptionCopyRefusalReason,
  type SliceOptionCopySnapshot,
  type SliceSavedVersionGuard,
  type SliceSavedVersionGuardReason,
  type SliceBranchProposal,
  type SliceModelOptions,
  type SliceReader,
  type ScriptUndoHistory,
  type IssuedAgainRow,
  type ScriptVersionDelta,
  type ScriptAsBuiltDifferences,
  type ScriptVersionElementCounts,
  type ScriptVersionKindCounts,
  type ScriptStageAt,
  type ScriptStageAtRow,
  type ScriptMetricsSeries,
  type ScriptRiskTrend,
  type ScriptSavedVersion,
} from "./slice";
export * from "./output";
export * from "./branch-coordination";
export * from "./consequences";
export { scriptPullRequestSchema, scriptPullConflictSchema, type ScriptPullRequest, type ScriptPullAnchor, type ScriptPullComment, type ScriptPullConflict } from "./pull-requests";
export * from "./render-job";
// Automated checks on a merge proposal (the host runs them when a branch is proposed; `branches.list` carries them on the branch).
export { mergeProposalChecks, mergeProposalChecksAsync, type MergeCheckFinding, type MergeCheckKind, type MergeCheckSummary, type MergeProposalCheckOptions, type MergeProposalChecks } from "@permitzip/bim-lint";
export * from "./context";
export * from "./check";
export * from "./provenance";
export * from "./runner";
export * from "./conformance";
export * from "./schemas";
export * from "./kit-parts";
export type { AssetClaimBasis, AssetIntakeNote, AssetIntakeProblem, AssetIntakeRecord, AssetIntakeResult, AssetIntakeReview, AssetIntakeRights, AssetIntakeSpec, AssetIntakeStatus, AssetReplacement } from "./kit-asset-intake";
export type { MaterialSpec } from "./kit-material-spec";
export * from "./kit-acoustics";
export * from "./kit-anchorage";
export * from "./kit-routes";
export type { DrawnProposal, RouteCheckAnswer, RouteCheckOutcome, RouteProposal, RouteProposalFinding, RouteProposalResult, RouteProposalReview, RouteProposalStatus, RouteReviewSpec, RouteSubject, RouteSubjectResult } from "./kit-route-proposals";
export type { ConduitRouteCandidate, ConduitRouteEnd, ConduitRouteNeighbour, ConduitRouteStatus, ConduitRouteSuggestions, ConduitRouteSuggestionSpec } from "./kit-conduit-routes";
export type { RouteChoice, RouteChoiceResult, RouteChoiceStatus, RouteCompareSpec, RouteComparison } from "./kit-route-compare";
export type {
  RouteBasisAuthoredSize,
  RouteBasisEndType,
  RouteBasisEnvelope,
  RouteBasisInput,
  RouteBasisInsulation,
  RouteBasisMember,
  RouteBasisPort,
  RouteBasisReview,
  RouteBasisSizeResolution,
  RouteBasisStatus,
} from "@permitzip/bim-kernel";
export * from "./kit-building";
export type {
  CivilBoundQuantityRow,
  CivilDetailCategory,
  CivilDetailParamUnit,
  CivilDetailParameterSpec,
  CivilNarrativeCategory,
  CivilNarrativeId,
  CivilNarrativeKind,
  CivilNarrativeQuantities,
  CivilPlaceNarrativeBlockOptions,
  CivilPlaceStandardDetailOptions,
  CivilPlacedNarrativeBlock,
  CivilPlacedStandardDetail,
  CivilQuantityKey,
  CivilSheetPoint,
  CivilStandardDetailId,
  CivilStandardDetailSummary,
  CivilStandardDetailsFilter,
  CivilStandardNarrativeSummary,
  CivilStandardNarrativesFilter,
} from "./kit-civil-library";
export type {
  CivilSheetPileSection,
  CivilSheetPileWallBlock,
  CivilSheetPileWallBlockSpec,
  CivilSheetPileWallSpec,
  CivilSheetPileWallType,
} from "./kit-sheet-pile";
export type {
  CivilWeirOrificeSpillwayBlock,
  CivilWeirOrificeSpillwayBlockSpec,
  CivilWeirOrificeSpillwaySpec,
  CivilWeirOrificeStageSpec,
  CivilWeirOrificeStageType,
} from "./kit-weir-orifice-spillway";
export type {
  CivilConsolidationRegime,
  CivilDrainageBoundary,
  CivilSoilConsolidationBlockResult,
  CivilSoilConsolidationBlockSpec,
  CivilSoilConsolidationResult,
  CivilSoilConsolidationSpec,
  CivilSoilConsolidationStatus,
  CivilStressDistributionMethod,
} from "./kit-soil-consolidation";
export type {
  CivilGravitySewerBlock,
  CivilGravitySewerBlockSpec,
  CivilGravitySewerSpec,
} from "./kit-gravity-sewer";
export type { PlaceWoodTrussesSpec, SteelTrussSpec, WoodTrussBearingSpec, WoodTrussChordSpec, WoodTrussDesignLoads, WoodTrussInfo, WoodTrussLumber, WoodTrussMemberInfo, WoodTrussPlateSpec, WoodTrussPoint, WoodTrussRecord, WoodTrussSpec, WoodTrussWebSpec } from "./kit-wood-truss";
export type {
  CompareScanProgressElement,
  CompareScanProgressReport,
  CompareScanProgressSpec,
  CompareScanToModelCounts,
  CompareScanToModelElement,
  CompareScanToModelReport,
  CompareScanToModelSpec,
  CompareScanUnmodeledPlane,
  FitHorizontalPlanesSpec,
  FitWallOpeningsSpec,
  FitWallOpeningsWallInput,
  FitWallsSpec,
  HorizontalPlaneCandidate,
  HorizontalPlaneRole,
  ScanCompareElementKind,
  ScanCompareReasonStatus,
  ScanCompareStatus,
  ScanDeviationReport,
  ScanDeviationSpec,
  ScanLinkRead,
  ScanProgressClassification,
  ScanProgressCounts,
  ScanProgressProposedStatus,
  ScanProgressProposedUpdate,
  ScanProgressSkippedUpdate,
  ScanProgressStageRollup,
  ScanProgressUpdateEvidence,
  ScanSlice,
  WallCandidate,
  WallOpeningCandidate,
  WallOpeningKind,
  WallOpeningsReport,
} from "./kit-scan";
export type { HollowMetalFrameInfo, HollowMetalFramePiece, HollowMetalFramePrep, HollowMetalFrameSizes, HollowMetalFrameSpec, HollowMetalWallFrameInfo } from "./kit-hollow-metal";
export type { AnchorSpec, AnchorRead } from "./kit-foundation-anchors";
export type { StoreyWallFacePartCopyBasis, StoreyWallFacePartCopySpec, StoreyWallFacePartCopyReview } from "./storey-wall-face-part-copy";
export type { MeasurePathOfTravelBlock, MeasurePathOfTravelResult, MeasurePathOfTravelSpec, PathOfTravelDoorLeaves, PathOfTravelFrom, PathOfTravelKeepOut, PathOfTravelInPhasesSpec, PathOfTravelInPhasesResult, PathOfTravelPhaseCheck, PathOfTravelNarrowest, PathOfTravelPlace, PathOfTravelResult, PathOfTravelRoute, PathOfTravelSpec } from "./kit-path-of-travel";
export type { DaylightGridPoint, DaylightRoom, DaylightRoomReason, DaylightSky, DaylightSourceKind, DaylightStudy, DaylightStudySpec } from "./kit-daylight";
export type { RoomConstraintsDoor, RoomConstraintsDoorLeaf, RoomConstraintsKeepOut, RoomConstraintsObstruction, RoomConstraintsResult, RoomConstraintsSpec, RoomConstraintsWindow } from "./kit-room-constraints";
export type { TurningSpace, TurningSpaceLimit, TurningSpaceSpec } from "./kit-turning-space";
export type {
  BenchmarkTerrainCheckSpec,
  BenchmarkTerrainReport,
  BenchmarkTerrainRow,
  SurveyControlCsvDigest,
  SurveyControlFrame,
  SurveyControlPartCheck,
  SurveyControlPartCheckSpec,
  SurveyControlPartStatus,
  SurveyControlPoint,
  SurveyControlReview,
  SurveyControlSpec,
  SurveyControlStatus,
} from "./kit-survey-control";
export type { MaterialFlowZone, MaterialFlowRoute, MaterialFlowEquipment, MaterialFlowFootprints, MaterialFlowSpec, MaterialFlowReport } from "./kit-material-flow";
export type {
  RoofInterfaceCurbInput,
  RoofInterfaceElectricalConnectorReceipt,
  RoofInterfaceInput,
  RoofInterfaceInstallationInput,
  RoofInterfaceInstallationReceipt,
  RoofInterfaceModeledEquipment,
  RoofInterfacePlanPoint,
  RoofInterfacePowerBasisInput,
  RoofInterfaceQuantityInput,
  RoofInterfaceReport,
  RoofInterfaceReservationInput,
  RoofInterfaceReservationReceipt,
  RoofInterfaceRoofReceipt,
  RoofInterfaceSpec,
  RoofInterfaceSummary,
  RoofInterfaceSuppliedQuantity,
  RoofInterfaceUntypedWeightParam,
  RoofReservationKind,
} from "./kit-roof-interface";
export type {
  FoundationAnchorRefInput,
  FoundationAnchorRefReceipt,
  FoundationBasisInput,
  FoundationBasisKind,
  FoundationBasisReceipt,
  FoundationHandoffInput,
  FoundationHandoffReport,
  FoundationHandoffSpec,
  FoundationHandoffSummary,
  FoundationModeledAnchorAssemblyReceipt,
  FoundationOffsetPoint,
  FoundationPadReceipt,
  FoundationReactionInput,
  FoundationReactionReceipt,
  FoundationSiteReceipt,
  FoundationSupportedMemberReceipt,
} from "./kit-foundation-handoff";
export type { FloorAreaBudget, FloorAreaBudgetInput, FloorAreaBudgetRoom, FloorRoomCoverage, FloorRoomCoverageAreas, FloorRoomCoverageExclusion, FloorRoomCoverageMode, FloorRoomCoverageRegion, ConnectorDisposition, ConnectorDispositionStatus, ConnectorRole, OpenEnd, OpenEndDisposition, OpenEndKind } from "@permitzip/bim-kernel";
export type { ZoneAssemblyComparison, ZoneAssemblyFact, ZoneAssemblySource, ZoneCeilingAssemblyReport, ZoneCeilingAssemblyRoom, ZoneCeilingAssemblySpec } from "./zone-ceiling-assembly";
export type { SpaceRejoinEffect, SpaceRejoinList, SpaceRejoinReference, SpaceRejoinReview, SpaceRejoinSnapshot, SpaceRejoinSpec } from "./space-rejoin-review";
export * from "./kit-documents";
export type {
  CitedPdfHeadingsProposal,
  CitedPdfHeadingsProposed,
  CitedPdfHeadingsUnavailable,
  CitedPdfItemCitation,
  CitedPdfProposalWarning,
  CitedPdfRegion,
  CitedPdfSource,
  CitedPdfUnavailableCode,
  CitedProposalConfidence,
  CitedProposalWarningCode,
  CitedScheduleProposalSpec,
  ProposedLegendEntry,
  ProposedLegendSection,
  ProposedScheduleHeading,
  ProposedScheduleSection,
  PlanAdjacentLevelAlignment,
  PlanControl,
  PlanCrop,
  PlanDoorEvidence,
  PlanFrame,
  PlanGridResidual,
  PlanLevelCounts,
  PlanOpeningConfidence,
  PlanRead,
  PlanReadDoor,
  PlanReadNote,
  PlanReadPoint,
  PlanReadWall,
  PlanReadWindow,
  PlanSetEntrySpec,
  PlanSetLevelRead,
  PlanSetRead,
  PlanSetSpec,
  PlanSetSummary,
  PlanVerticalAlignmentReport,
  PlanWallConfidence,
  PlanWallStackComparison,
  PlanWallStackStatus,
  PlanWindowEvidence,
  RegisteredLevelPlan,
  RegisteredPlan,
} from "@permitzip/bim-kernel";
export type {
  ApplyStarterRuleTableResult,
  ApplyStarterRuleTableSpec,
  ResolvedStarterRuleEntry,
  ResolveStarterRuleTableSpec,
  StarterRuleEntry,
  StarterRuleEntryBasis,
  StarterRuleOverride,
  StarterRuleProvenanceRow,
  StarterRuleScalar,
  StarterRuleSubjectSpec,
  StarterRuleTable,
  StarterRuleTableHeader,
  StarterRuleTableItem,
  StarterRuleTableResolution,
  StarterRuleUnitSystem,
} from "./kit-starter-rule-table";
export type {
  AsBuiltChangeCategory,
  AsBuiltDifferencesCounts,
  AsBuiltDifferencesReport,
  AsBuiltDifferencesResult,
  AsBuiltDifferencesSpec,
  AsBuiltDimensionChange,
  AsBuiltElementDifference,
  AsBuiltMovement,
  AsBuiltReason,
  AsBuiltReasonKind,
  AsBuiltResize,
  AsBuiltRetype,
  FeedbackLogEntry,
  FeedbackLogRecordKind,
  FeedbackLogReport,
  FeedbackLogScheduleBlock,
  FeedbackLogScheduleResult,
  FeedbackLogScheduleSpec,
} from "./kit-as-built";
export type { BodySpot, Model3dTarget, ModelPoint3 } from "./view3d-targets";
export type { DesignOptionBrief, DesignOptionEvidence } from "@permitzip/bim-kernel";
export * from "./kit-markups";
export * from "./kit-drafting";
export * from "./kit-structural-drafting";
export * from "./kit-workcells";
export * from "./kit-games";
export type { FindingGame, FindingGameSpec, GameCheckSpec, GameFind, GameFindStatus, GameStandSpec, OwnFindSpec } from "./kit-finding-games";
export type { ServiceCall, ServiceCallSpec, ServiceChoice, ServiceStep, ServiceStop, ServiceThing, ServiceWay } from "./kit-service-call";
export type { ViewAtmosphere, WalkGame, WalkGameEffect, WalkGameLogEntry, WalkGameObjectiveStatus, WalkGameRoleReport, WalkGameSimulation, WalkGameStatus } from "@permitzip/bim-kernel";
export type { StraightSliderAttachment, SavedSliderStatus, SavedOperation, SavedOperationPayload, SavedOperationStep, SavedOperationDestination } from "@permitzip/bim-kernel";
export type { SavedOperationBlocker, SavedOperationEvaluation, SavedOperationStatus, SavedOperationStepResult } from "@permitzip/bim-lint";
export type { CheckOperationsSpec, SaveOperationDestinationSpec, SaveOperationPayloadSpec, SaveOperationSpec, SaveOperationStepSpec, SavedOperationEntry, SavedOperationSummary, SavedOperationsReport } from "./kit-saved-operations";
export { inTurns, type Steps } from "@permitzip/bim-lint";
export * from "./kit-checks";
export * from "./kit-starters";
export type { CompareRegistersSpec, RegisterCell, RegisterComparison, RegisterDifference, RegisterRow, RegisterSide } from "@permitzip/bim-kernel";
export type { SubmittalBillLine, SubmittalCoverDisagreement, SubmittalCoverLine, SubmittalLineNeed, SubmittalLineRating, SubmittalLineRatingResult, SubmittalLineReview, SubmittalLineReviewInput, SubmittalLineReviewRow, SubmittalSelectionNotInBill } from "@permitzip/bim-kernel";
export type { SubmittalChangeEffect, SubmittalCoverage, SubmittalCoverageEntry, SubmittalCoverageNaming, SubmittalCoverageOptions, SubmittalCoverageRef, SubmittalCoverageScheduleOptions, SubmittalCoverageScope, SubmittalDocumentDates, SubmittalDocumentDelta, SubmittalDocumentReading, SubmittalDocumentStatus, SubmittalDocumentValidityTransition, SubmittalDroppedItem, SubmittalIdenticalPageGroup, SubmittalLineChange, SubmittalLineDelta, SubmittalLineFieldChange, SubmittalLineStanding, SubmittalNotInDesign, SubmittalNotReviewed, SubmittalPageChange, SubmittalPageComparison, SubmittalPageDelta, SubmittalPageIndex, SubmittalPageLocation, SubmittalPagePin, SubmittalPageRole, SubmittalPinnedPage, SubmittalResubmittalToCheck, SubmittalRevisionCompareInput, SubmittalRevisionComparison, SubmittalRevisionIdenticalPageGroup, SubmittalRevisionPageLocation, SubmittalRevisionSide } from "@permitzip/bim-kernel";
export type { SubmittalCoverageInput, SubmittalCoverageScheduleInput } from "./kit-documents";
export type { BasisOfDesignItem, BrandNeutralBasisOfDesign, BrandNeutralRequirement, BrandNeutralSpecDraft, BrandNeutralSpecDraftInput, SpecClassification, SpecConnectionProfile, SpecDraftGap, SpecExpectedField, SpecExplicitRequirement, SpecRequirementCategory, SpecRequirementDirection, SpecRequirementSource, SpecTolerance, StrippedProprietaryField } from "@permitzip/bim-kernel";
export type { ProposedConnectionInput, ProposedQuantityValue, ProposedScalarOrQuantity, ProposedSubstituteInput, SubstitutionCheckInput, SubstitutionCheckResult, SubstitutionDivergenceDraft, SubstitutionDivergenceException, SubstitutionEvaluationItem, SubstitutionItemStatus, SubstitutionOverallStatus } from "@permitzip/bim-kernel";
export * from "./landed";
export { BUILDING_CODE_RULE_IDS, evaluateBuildingCode, type BuildingCodeReport, type BuildingCodeRuleState, type BuildingCodeSpec } from "./kit-building-code";
export { buildFallHazardSheet, readFallHazards, type FallHazardSheetItem, type FallHazardSheetSpec, type FallHazardSheetsResult, type FallHazardsSpec } from "./kit-fall-hazards";
export type { FallHazardEdge, FallHazardNearby, FallHazardOpening, FallHazardOpenWhile, FallHazardReport, FallHazardStage, FallHazardStageInfo, FallHazardStageSnapshot, FallHazardSurface, FallHazardTiming } from "@permitzip/bim-pack-architecture";
export { disciplinesInUseRead, type DisciplineInUseRow, type DisciplinesInUseReport } from "./kit-disciplines";
export type { OrphanRunsOptions, OrphanRunsReport, ReachableFromOptions, RunReachability } from "./kit-reachability";
export type { BlockedResultInput, BlockingInput, BlockingInputsReport } from "@permitzip/bim-kernel";
export type { DuctBlankRow, DuctCutListReport, DuctCutListSettings, ExportDuctBlanksSpec, SavedDuctCutList } from "./kit-duct-blanks";
export type { ShearPlateFabricationReport, ShearPlateFabricationSpec } from "./kit-steel-fabrication";
export type { FabricDuctBodySpec, FabricDuctOutletsResult, FabricDuctOutletsSpec, FabricDuctResult, FabricDuctRowResult, FabricDuctRowSpec, FabricDuctSpec, SourcedValue } from "./kit-fabric-duct";
export type { DwellingVentilationAdjustment, DwellingVentilationSpec } from "./kit-dwelling-ventilation";
export type {
  Ashrae621AirDistribution,
  Ashrae621CustomRatesSpec,
  Ashrae621EvMethod,
  Ashrae621OccupancyCategory,
  Ashrae621SystemType,
  Ashrae621VrpBlock,
  Ashrae621VrpBlockSpec,
  Ashrae621VrpSpec,
  Ashrae621VrpZoneSpec,
} from "./kit-ashrae621-vrp";
export type { CoolingTowerBlockOptions, CoolingTowerBlockSpec, CoolingTowerRedundancy, CoolingTowerSizingDetail, CoolingTowerSizingResult, CoolingTowerSizingSpec, CoolingTowerType } from "./kit-cooling-tower";
export type {
  AshraeClimateZone,
  ErvAirStateIp,
  ErvCodeCheckResult,
  ErvCodeComplianceStatus,
  ErvDeviceType,
  ErvFanBalanceResult,
  ErvFrostResult,
  ErvOverallStatus,
  ErvPsychrometricBlockResult,
  ErvPsychrometricSizingDetail,
  ErvPsychrometricSizingResult,
  ErvPsychrometricSizingSpec,
  ErvSeasonConditionSpec,
  ErvSeasonResult,
} from "./kit-erv-sizing";
export type { DryerElbowConstruction, DryerExhaustSpec } from "./kit-dryer-exhaust";
export type { CleanroomIso14644Block, CleanroomIso14644BlockSpec, CleanroomIso14644Spec, CleanroomIsoClass } from "./kit-cleanroom-iso14644";
export type { CondensationRiskBlock, CondensationRiskBlockSpec, CondensationRiskLayerSpec, CondensationRiskSpec } from "./kit-condensation-risk";
export type {
  PlateHeatExchangerApplication,
  PlateHeatExchangerBlock,
  PlateHeatExchangerBlockSpec,
  PlateHeatExchangerFluid,
  PlateHeatExchangerSpec,
} from "./kit-plate-heat-exchanger";
export type {
  DataCenterContainmentType,
  DataCenterCoolingBlock,
  DataCenterCoolingBlockSpec,
  DataCenterCoolingSpec,
  DataCenterCoolingSystemType,
  DataCenterRedundancyMode,
  DataCenterThermalClass,
} from "./kit-data-center-cooling";
export type { PowerFactorCapacitorBlock, PowerFactorCapacitorDetail, PowerFactorCapacitorResult, PowerFactorCapacitorSpec, PowerFactorCapacitorStatus, PowerFactorDirection, ShortCircuitSource } from "./kit-power-factor-capacitor";
export type {
  HydronicFittingSpec,
  HydronicFluidType,
  HydronicPipeMaterial,
  HydronicPumpHeadBlockOptions,
  HydronicPumpHeadSpec,
  HydronicSegmentSpec,
  HydronicStandardFittingType,
  HydronicSuctionSpec,
} from "./kit-hydronic-pump-head";
export type {
  Ashrae901FanComplianceOption,
  Ashrae901FanDriveType,
  Ashrae901FanPowerBlockOptions,
  Ashrae901FanPowerBlockSpec,
  Ashrae901FanPowerDetail,
  Ashrae901FanPowerFanRow,
  Ashrae901FanPowerResult,
  Ashrae901FanPowerSpec,
  Ashrae901FanPowerStandard,
  Ashrae901FanPowerStatus,
  Ashrae901FanRole,
  Ashrae901FanSpec,
  Ashrae901FanSystemType,
  Ashrae901PressureDropAdjustmentKind,
  Ashrae901PressureDropAdjustmentRow,
  Ashrae901PressureDropAdjustmentSpec,
} from "./kit-ashrae901-fan-power";
export type {
  CondensateReturnResult,
  CondensateReturnType,
  FlashSteamResult,
  SaturatedSteamProperties,
  SteamPipeSchedule,
  SteamPipeSizingBlockOptions,
  SteamPipeSizingBlockSpec,
  SteamPipeSizingDetail,
  SteamPipeSizingResult,
  SteamPipeSizingSpec,
  SteamPressureRegime,
  SteamReturnDpGrade,
  SteamServiceType,
} from "./kit-steam-pipe";
export type {
  ChillerCompliancePath,
  ChillerEfficiencyInputMode,
  ChillerPlantAshrae901Limit,
  ChillerPlantBlockOptions,
  ChillerPlantBlockSpec,
  ChillerPlantDetail,
  ChillerPlantGlycolProperties,
  ChillerPlantSizingResult,
  ChillerPlantSizingSpec,
  ChillerRatingBasis,
  ChillerRedundancy,
  ChillerType,
} from "./kit-chiller-plant";
export type { ChilledBeamBlockResult, ChilledBeamCondensationRisk, ChilledBeamDetail, ChilledBeamHeatingDetail, ChilledBeamMode, ChilledBeamSizingResult, ChilledBeamSizingSpec, ChilledBeamStatus } from "./kit-chilled-beam";
export type { KitchenCookingDuty, KitchenHoodBlock, KitchenHoodBlockSpec, KitchenHoodExhaustSpec, KitchenHoodType } from "./kit-kitchen-hood";
export type { StairwellPressurizationBlock, StairwellPressurizationBlockSpec, StairwellPressurizationSpec, StairwellWallLeakageClass } from "./kit-stairwell-pressurization";
export type { Ashrae15Application, Ashrae15OccupancyClass, Ashrae15RefrigerantRclBlock, Ashrae15RefrigerantRclBlockSpec, Ashrae15RefrigerantRclSpec, Ashrae34SafetyGroup } from "./kit-ashrae15-refrigerant-rcl";
export type {
  LabFumeHoodExhaustBlock,
  LabFumeHoodExhaustBlockSpec,
  LabFumeHoodExhaustSpec,
  LabHoodGroupSpec,
  LabHoodType,
  LabRoomPressureMode,
} from "./kit-lab-fume-hood-exhaust";
export type { ClearDuctSize, DuctAcousticsResult, DuctAcousticsSpec, OctaveBandHz, OctaveBandLevels, OctaveBandValues, RoomCrosstalkResult, RoomCrosstalkSpec, SoundAbsorption, SoundIssue, SoundPathPiece, SoundPathResult, SoundRoomSpec, SoundSurfaceSpec } from "./kit-duct-acoustics";
export type { AirCleanerRemoval, AirCleanerSpec, AreaEmissionUnit, ConcentrationUnit, ContaminantEmission, EmissionUnit, IaqAirResult, IaqOutcome, IaqTable, IndoorAirQualityReport, IndoorAirQualitySpec, IndoorContaminantSpec, KnownContaminantId } from "./kit-indoor-air-quality";
export type { ScheduledFlowSource, UnitFlowLoadPoint, UnitFlowRow, UnitFlowTerminal, UnitFlowsOptions, UnitFlowsReport } from "./kit-unit-flow";
export type { WhichChangedGroup, WhichChangedReport, WhichChangedSpec } from "./which-changed";
export * from "./kit-cost";
export type { FinishAssemblyDriver, FinishAssemblyLine, FinishAssemblyRecipe, FinishAssemblySpec } from "./kit-finish-assembly";
export type { EgressRoutesSpec } from "./kit-egress-routes";
export type { EgressDoor, EgressDoorOpens, EgressLeg, EgressReport, EgressRoute, EgressRouteSpec, EgressStatus } from "@permitzip/bim-pack-architecture";
export type { CatalogComponentMatch, CatalogComponentReport, CatalogMatchSpec } from "./kit-catalog-match";
export type { CatalogCitation, CatalogMatch, CatalogMatchStatus, CatalogPick, ProductRecord, ProductCatalog } from "@permitzip/bim-kernel";
export type { RoomLayoutClash, RoomLayoutPieceResult, RoomLayoutPieceSpec, RoomLayoutResult, RoomLayoutSpec } from "./kit-room-layout";
export type { LayoutItemSpec, LayoutPlacement, LayoutProposalItem, LayoutProposalPiece, LayoutProposalResult, LayoutProposalSpec } from "./kit-propose-layout";
export type { CountertopCutoutSpec, CountertopReportSpec, CountertopSpec } from "./kit-countertop";
export type { CountertopCutout, CountertopReport } from "@permitzip/bim-pack-architecture";
export type { CompartmentReportSpec, CompartmentSpec } from "./kit-compartments";
export type { Compartment, CompartmentBeyond, CompartmentIssue, CompartmentOpening, CompartmentProblemKind, CompartmentRating, CompartmentReport, CompartmentSide } from "@permitzip/bim-pack-architecture";
export type { WetAreaInput, WetAreasSpec } from "./kit-wet-areas";
export type { WetArea, WetAreaReport, WetAreaStatus, WetFloor, WetReviewItem, WetReviewKind, WetWall, WetWallReason } from "@permitzip/bim-pack-architecture";
export type { FirestopListingSpec, RatedCrossingSpec } from "./kit-rated-crossings";
export type { FirestopComparison, FirestopLimit, FirestopMatch, RatedCrossing, RatedCrossingHost, RatedCrossingReport, RatedCrossingStatus, RatedCrossingWay } from "@permitzip/bim-pack-architecture";
export type { ServicePenetrationHost, ServicePenetrationHostKind, ServicePenetrationOpening, ServicePenetrationPlaced, ServicePenetrationRow, ServicePenetrationSchedule, ServicePenetrationScheduleSpec, ServicePenetrationShape, ServicePenetrationSpec, ServicePenetrationStatus, ServicePenetrationWay } from "./kit-penetrations";
export type { IrrigationClearance, IrrigationDevice, IrrigationDripSpec, IrrigationFeed, IrrigationHeadSpec, IrrigationPlan, IrrigationPlanSpec, IrrigationThrow, IrrigationUnknown, IrrigationZone, IrrigationZoneSpec } from "./kit-irrigation";
export type { RoomProgramBriefColumns, RoomProgramBriefRow, RoomProgramBriefRowStatus, RoomProgramBriefSource, RoomProgramComparison, RoomProgramNotCheckedReason, RoomProgramRow, RoomProgramScheduleSpec, RoomProgramSpaceEvidence, RoomProgramSpec, RoomProgramTableSpec, RoomProgramTarget, RoomProgramUse, SpaceAdjacencyAccess, SpaceAdjacencyHop, SpaceAdjacencyOptions, SpaceAdjacencyPair, SpaceAdjacencyRelation, SpaceAdjacencyReport, SpaceAdjacencyResult, SpaceAdjacencyVia } from "./kit-room-program";
export type { FurnitureListLineSpec, FurnitureListResult, FurnitureListRow, FurnitureListSpec } from "./kit-furniture-list";
export type { SunContextSpec, SunHoursPlace, SunHoursResult, SunHoursSpec, SunNeighborSpec, SunPlaceOptions } from "./kit-sun-hours";
export type {
  FfeField,
  FfeFinishLegendEntryResult,
  FfeFinishLegendMissingItem,
  FfeFinishLegendResult,
  FfeFinishLegendSpec,
  FfeFinishLegendWarningKind,
  FfeFinishLegendWarningResult,
  FfeProcurementField,
  FfeScheduleResult,
  FfeScheduleRow,
  FfeScheduleSpec,
  FfeScheduleViewSpec,
  FfeSourceKind,
  FfeSourceStatus,
  FfeValuesSpec,
} from "./kit-ffe";
export type {
  CompareOptionCopyRef,
  CompareOptionsSpec,
  PlaceOptionComparisonSpec,
  DesignOptionCarbon,
  DesignOptionCarbonCoverage,
  DesignOptionCarbonCoverageStatus,
  DesignOptionCarbonFactor,
  DesignOptionCarbonInput,
  DesignOptionCarbonLine,
  DesignOptionCarbonSource,
  DesignOptionComparison,
  DesignOptionCopyBasis,
  DesignOptionCost,
  DesignOptionEnergy,
  DesignOptionMaintenance,
  DesignOptionMaintenanceCost,
  DesignOptionMaintenanceCoverage,
  DesignOptionMaintenanceCoverageStatus,
  DesignOptionMaintenanceInput,
  DesignOptionMaintenanceMode,
  DesignOptionMaintenanceRate,
  DesignOptionMetric,
  DesignOptionNotCompared,
  DesignOptionRow,
  DesignOptionSourceKind,
  DesignOptionSourceProvenance,
} from "./kit-design-options";
export type { DesignValueSpec, PlaceDesignValueSpec, DesignValueCarbon, DesignValueCarbonInput, DesignValueColumn, DesignValueDecisionInput, DesignValueEnergy, DesignValueEnergyCost, DesignValueEnergyPrice, DesignValueFirstCost, DesignValueLedger, DesignValueMaintenanceCost, DesignValueNotCompared, DesignValuePayback, DesignValueRecord, DesignValueRow, DesignValueTotal, EmbodiedCarbonCoverage, EmbodiedCarbonFactor, EmbodiedCarbonFactorRef, EmbodiedCarbonSource, EmbodiedCarbonUnfactored, MaintenanceCostRate, MaintenanceCostSource } from "./kit-design-value";
export type { CompareMeasuredSpec, DegreeDayUnit, MeasuredEnergyAnnual, MeasuredEnergyComparison, MeasuredEnergyFuel, MeasuredEnergyMeter, MeasuredEnergyMeterBreakdown, MeasuredEnergyMeterMonthBreakdown, MeasuredEnergyMonth, MeasuredEnergyRecord, MeasuredEnergyRecordRef, MeasuredEnergyRevisionEntry, MeasuredEnergySharedMeter, MeasuredEnergySkipped, MeasuredEnergySource, MeasuredEnergySystemBreakdown, MeasuredEnergySystemLinkSource, MeasuredEnergySystemMonthBreakdown, MeasuredEnergySystemRef, MeasuredEnergyUnit, MeasuredEnergyUnlinkedMeter, MeasuredEnergyWeatherNormalization, MeasuredEnergyWithheld, MeasuredReading, MeasuredSeries, PlaceMeasuredEnergySpec, PredictedFuelSeries, PredictedRun, ReadingSource, SaveMeasuredSeriesSpec, SavedMeasuredSeriesResult, WeatherNormalizationFuelConfig, WeatherNormalizationInput, WeatherNormalizationMode, WeatherNormalizationTarget, WeatherNormalizedAnnual, WeatherNormalizedMonth } from "./kit-measured-energy";
export * from "./kit-schedule";
export type { MakeSpoolsOptions, ProposeSpoolsOptions, ProposedSplit, ProposedSpool, SplitRunOptions, SpoolCutRule, SpoolDomain, SpoolFitting, SpoolInstallSequenceInput, SpoolInstallSequenceSpec, SpoolJoint, SpoolPiece, SpoolProblem, SpoolProposal, SpoolSheets, SpoolSheetsSpec, SpoolTakeoff, SpoolTakeoffOptions, SpoolTakeoutEntry, SpoolTakeoutEntryInput, SpoolTakeoutTable, SpoolTakeoutTableInput } from "./kit-spools";
export type { BillBasis, BillLeadTime, BillOfMaterials, BillOfMaterialsProblem, BillOfMaterialsReadOptions, BillOfMaterialsRow, BillOfMaterialsRunRow, BillRunSize, BillRunSubmittal, BillSubmittal, LeadTimeInput, ProductSelectionInput, ProductSelectionState, RunBillOfMaterialsScheduleOptions, RunProductInput, LongLeadTimeline, LongLeadTimelineReadOptions, LongLeadTimelineRow, LongLeadUndated } from "./kit-bill-of-materials";
export type { CarbonDeclaredUnit, CarbonFactor, CarbonFactorSourceDef, CarbonModule, DesignMetrics, DesignMetricsCarbon, DesignMetricsCarbonMaterialLine, DesignMetricsCarbonUncovered, DesignMetricsChange, DesignMetricsCost, DesignMetricsCostInput, DesignMetricsCostUseLine, DesignMetricsEnergy, DesignMetricsEnergyValue, DesignMetricsExisting, DesignMetricsLevelLine, DesignMetricsListed, DesignMetricsRates, DesignMetricsRead, DesignMetricsReadOptions, DesignMetricsUnpriced, DesignMetricsUseLine } from "./kit-design-metrics";
export type { RecordSetCheck, RecordSetCheckInput, RecordSetManifest, RecordSetPlan, RecordSetPlanOptions, RecordSetVerifyInput } from "./kit-record-set";
export type { AssetCopyRole, AssetDiffField, AssetRegisterChangedAsset, AssetRegisterComparison, AssetRegisterDiffCounts, AssetRegisterDiffTruncation, AssetRegisterExpectedRoles, AssetRegisterFieldDiff, AssetRegisterGapDelta, AssetRegisterGapFieldDelta, AssetRegisterRekeyedAsset, AssetRegisterSideProvenance, CompareAssetRegistersOptions, CompareAssetRegistersSpec } from "./kit-asset-register-diff";
export type { AssetBasis, AssetCareInput, AssetCommissioningStatus, AssetCommissioningSummary, AssetHandoverCell, AssetHandoverSheet, AssetHandoverWorkbook, AssetProcurementUrgency, AssetRegister, AssetRegisterField, AssetRegisterProblem, AssetRegisterProcurementOptions, AssetRegisterProcurementSummary, AssetRegisterReadOptions, AssetRegisterRow, AssetRegisterRowProcurement, AssetFeedStep, AssetSpace, AssetSystem, AssetValue, MaintenanceTask } from "./kit-asset-register";
export type { Checklist, ChecklistElement, ChecklistFilter, ChecklistLevelRollup, ChecklistLevelStageRollup, ChecklistProblem, ChecklistRollup, ChecklistRollupBlock, ChecklistRollupBlockSpec, ChecklistRollupCounts, ChecklistRollupOptions, ChecklistRow, ChecklistScheduleInput, ChecklistStageRollup, ChecklistTemplate, ShownOnSheet } from "./kit-checklists";
export type { CommissioningApplies, CommissioningChecklist, CommissioningChecklistBlock, CommissioningChecklistBlockSpec, CommissioningChecklistProblem, CommissioningChecklistReadOptions, CommissioningChecklistRow, CommissioningCondition, CommissioningResultInput, CommissioningResultStatus, CommissioningRowResult, CommissioningSkippedStep, CommissioningStep, CommissioningSummaryBlock, CommissioningSummaryBlockSpec, CommissioningSummaryReadOptions, CommissioningSystemGroup, CommissioningSystemSummary, CommissioningTarget, CommissioningTargetStatus, CommissioningTargetValue, CommissioningTemplate, CommissioningTolerance } from "./kit-commissioning";
export type { CreateSafetyZoneSpec, CreatedSafetyZone, MarkSafetyZoneSpec, SafetyZone, SafetyZoneCircleSpec, SafetyZoneFallHazardsSpec, SafetyZonePeriod, SafetyZoneSeries, SafetyZoneSeriesSpec, SafetyZoneSet, SafetyZonesSpec } from "./kit-site-zones";
export { INSTALL_STATUS_HATCHES } from "./kit-install-status";
export type { InstallFilterClass, InstallFilterGroup, InstallProgress, InstallProgressProblem, InstallStatusFilter, InstallStatusHatchSpec, InstallStatusViewMode, InstallQuantity, InstallStatus, InstallStatusRead, InstallStatusRow, ProgressBlock, ScheduleProgressOptions, SetInstallStatusSpec, StageInstallProgress, ViewInstallStatusFilter, ChecklistAlreadyAtStatusElement, ChecklistBlockedElement, ChecklistCheckRef, ChecklistCheckResult, ChecklistEligibleElement, ChecklistInstallStatusOptions, ChecklistInstallStatusPlan, ChecklistOutcome, ChecklistStatusProblem, ChecklistStatusProblemKind, ChecklistTargetStatus, SetInstallStatusFromChecklistResult, SetInstallStatusFromChecklistSpec } from "./kit-install-status";
export type { InstallProgressStageHistory, ProgressVsBaselineResult, ProgressVsBaselineSpec, RemovedBaselineStageHistory, StageAtSnapshot, StageBaselineRef, StageHistoryTotals, StageNewlyStagedItem, StagePlannedDatesShift, StageProgressHistory, StageReassignedInItem, StageReassignedOutItem, StageUnstagedItem } from "./kit-progress-baseline";
export type { EarnedValueOptions, EarnedValueReport, EarnedValueTotals, StageEarnedValue } from "./kit-cost";
export type {
  DesignValueMetricsExportSpec,
  MetricDefinition,
  MetricMilestoneDelta,
  MetricReadId,
  MetricSet,
  MetricValue,
  MetricsPackage,
  MetricsPackageSection,
  MetricsPackageSeries,
  MetricsPackageSpec,
  MetricsReportManifest,
  MetricsReportPayload,
  MetricsSectionRequest,
  MetricsSeriesMilestone,
  MetricsSeriesMilestoneRef,
  MetricsSeriesPackageEntry,
  MetricsSeriesSnapshot,
  MetricsSeriesSpec,
  MetricsSeriesStep,
  SignedMetricsReportCheck,
  SignedMetricsVerifyInput,
} from "./kit-metrics-package";
export type { InstallCheckpointProblem, InstallCheckpointStatus, InstallOrderEdge, InstallOrderEdgeReason, InstallPartLine, InstallSequence, InstallSequenceAmbiguity, InstallSequenceInput, InstallSequenceProposal, InstallSequenceSpec, InstallSheetResult, InstallSheetSpec, InstallStep, InstallStepCheckpoint, InstallStepCheckpointInput, InstallStepInput, InstallUnreadable, ProposeInstallSequenceInput, ProposeInstallSequenceSpec, ProposedInstallStep, ProposedInstallStepRole } from "./kit-install-sheet";
export {
  ANONYMISED_AREA_BANDS,
  ANONYMISED_BUILDING_TYPES,
  ANONYMISED_COUNT_BANDS,
  ANONYMISED_EUI_BANDS,
  ANONYMISED_FACTS_SCHEMA,
  ANONYMISED_REGIONS,
  ANONYMISED_STOREY_BANDS,
  ANONYMISED_WITHHELD_CATEGORIES,
  type AnonymisedAreaBand,
  type AnonymisedBuildingType,
  type AnonymisedBuildingTypeOutput,
  type AnonymisedCountBand,
  type AnonymisedEuiBand,
  type AnonymisedFactsOptions,
  type AnonymisedFactsPayload,
  type AnonymisedFactsReport,
  type AnonymisedFactsWithheldEntry,
  type AnonymisedFindingsSummary,
  type AnonymisedRegion,
  type AnonymisedReidentificationRisk,
  type AnonymisedStoreyBand,
} from "./kit-anonymised-facts";
export * from "./kit-electrical";
export * from "./kit-fire-alarm";
export * from "./kit-plumbing";
export type {
  BoosterArrangement,
  BoosterPumpSizingBlockResult,
  BoosterPumpSizingDetail,
  BoosterPumpSizingRun,
  BoosterPumpSizingSpec,
  BoosterSizingStatus,
  BoosterSystemType,
} from "./kit-booster-pump-sizing";
export type {
  PrvWaterHammerBlock,
  PrvWaterHammerBlockSpec,
  PrvWaterHammerPipeMaterial,
  PrvWaterHammerSpec,
} from "./kit-prv-water-hammer";
export type {
  DhwRecircBlock,
  DhwRecircBlockSpec,
  DhwRecircInsulationThicknessIn,
  DhwRecircNominalSizeIn,
  DhwRecircPipeMaterial,
  DhwRecircSegmentRole,
  DhwRecircSegmentSpec,
  DhwRecircSpec,
} from "./kit-dhw-recirc";
export * from "./kit-structural";
export type { StructuralSheetMaterial, StructuralSheetSetResult, StructuralSheetSetSpec } from "./kit-structural-sheet-set";
export { PAD_DESIGN_KEYS, type PadFootingAssemblyInputSpec, type PadFootingAssemblyDetail, type PadFootingAssemblyResult, type PadFootingFromModelSpec, type PadFootingFromModelResult, type PadFootingApplySpec, type PadFootingApplyResult, type PadFootingStaleResult } from "./kit-pad-footing";
export type { FrameWallSpec, WallFramingCutRow, WallFramingHeaderInfo, WallBackingSpec, WallBeamPocketSpec, WallFramingInfo, WallFramingMemberInfo, WallFramingOpeningOverride, WallPlateSplices } from "./kit-wall-framing";
export type { FloorCantileverSpec, FloorFramingInfo, FloorGirderSpec, FloorMemberDesignInfo, FloorMemberDesignSpec, FloorMemberInfo, FrameFloorSpec } from "./kit-floor-framing";
export type { ApplyHouseFramingOptions, HouseFloorSpec, HouseRoofSpec, HouseWallSpec, ProposeHouseFramingSpec } from "./kit-house-framing";
export type { FrameRoofSpec, RoofFramingInfo, RoofMemberDesignInfo, RoofMemberDesignSpec, RoofMemberInfo } from "./kit-roof-framing";
export type { AddedLoadSpec, GravityTransferInfo, GravityTransferSpec, StatedLoad, TransferForces } from "./kit-gravity-transfer";
export type { LateralSystemInfo, LateralSystemSpec } from "./kit-lateral";
export type { ConnectorCatalogChangeInfo, ConnectorCatalogInfo, ConnectorCatalogSpec, ConnectorComparisonInfo, ConnectorProductFilter, ConnectorProductInfo } from "./kit-connector-catalog";
export type { ConnectorPointInfo, ConnectorSetInfo, ConnectorSetSpec } from "./kit-connectors";
export type { LumberGroupInfo, LumberOrderInfo, LumberOrderSpec } from "./kit-lumber-order";
export type { WoodPieceInfo, WoodPiecesInfo, WoodPiecesSpec, WoodSchedulesInfo } from "./kit-wood-fabrication";
export type { TrussReactionsSpec, WoodEngineeringInfo, WoodEngineeringSpec } from "./kit-wood-engineering";
export type { WoodPanelsInfo, WoodPanelsSpec, WoodPricesSpec, WoodPurchaseInfo, WoodPurchaseSpec } from "./kit-wood-purchase";
export type { WoodHouseOptions, WoodHouseStatusInfo, WoodTakeoffInfo } from "./kit-wood-house";
export type { WoodProductCatalogInfo, WoodProductCatalogSpec, WoodProductChangeInfo, WoodProductComparisonInfo, WoodProductFilter, WoodProductInfo } from "./kit-wood-products";
export type { SteelBuildingComparison, SteelBuildingPreview, SteelBuildingSearch, SteelSetOnPath } from "./kit-steel-building";
export type { SteelFloorSearch, SteelFramingComparison, SteelFramingPreview, SteelFramingSearch, SteelRoofSearch, SteelWallSearch } from "./kit-steel-options";
export type { SteelDeckInfo, SteelDeckMember, SteelFloorSpec, SteelRoofSpec } from "./kit-steel-deck";
export type { FoundationColumnSpec, FoundationInfo, FoundationSpec, FoundationWallSpec, LaidFoundation } from "./kit-foundation-layout";
export type { FoundationDepthInfo, FoundationDepthSpec } from "./kit-foundation-depth";
export type { RoofUpliftInfo, RoofUpliftSpec, UpliftForceInfo, UpliftJointInfo } from "./kit-roof-uplift";
export type { MasonryCheckInput, MasonryWallInfo, MasonryWallSpec } from "./kit-masonry";
export type { SteelProfile, SteelWallInfo, SteelWallSpec } from "./kit-steel-framing";
export type { FireBlockingInfo, FireBlockingSpec } from "./kit-fire-blocking";
export type { WoodCutInfo, WoodCutListInfo, WoodCutListOptions } from "./kit-wood-order";
export type { CatalogHoleRulesSpec, FramingCutInfo, HoleRuleSpec, LinkedContactsBasis, LinkedServiceContactInfo, LinkedServiceContactsInfo, LinkedServiceContactsOptions, ServiceContactInfo, ServiceContactsInfo, ServiceContactsOptions } from "./kit-framing-cuts";
export type { NetworkInfo, NetworkRouteCandidate, NetworkRoutesSpec, NetworkRouteSuggestions } from "./kit-service-networks";
export type { ServiceRouteCandidate, ServiceRoutesSpec, ServiceRouteSuggestions, ServiceRouteThrough } from "./kit-service-routes";
export type { WallBracingInfo, WallBracingLineInfo, WallBracingSpec } from "./kit-wall-bracing";
export type { PathMemberDesignInfo, PathDesignInputs, PathMemberDesignSpec, SlopedMemberDesignInfo, SlopedMemberDesignSpec, StudPackDesignSpec, StudPackProposal, WoodMemberCheckInfo } from "./kit-wood-member";
export type { PanelConstruction } from "@permitzip/bim-pack-structural";
export type { NdsCodeOfRecordInfo, WallHeaderDesignInfo, WallHeaderDesignSpec, WallStudDesignInfo, WallStudDesignSpec, WoodCheckInfo, WoodDesignCandidateInfo, WoodDesignRecordInfo } from "./kit-wood-design";
export type { ServiceAmenityKind, ServiceAmenitySpec, ServiceDemandReport, ServiceDemandRow, ServiceDemandSpec, ServiceSewerRatesSpec, ServiceUnitTypeSpec, SewerRateBasis } from "./kit-service-demand";
export type {
  RainwaterComplianceNote,
  RainwaterHarvestingBlockOptions,
  RainwaterHarvestingBlockSpec,
  RainwaterHarvestingDetail,
  RainwaterHarvestingResult,
  RainwaterHarvestingSpec,
  RainwaterMonthName,
  RainwaterMonthlyBalanceRow,
  RainwaterRoofSurface,
} from "./kit-rainwater-harvesting";
export * from "./kit-mechanical";
export type { ProvisionSet, ProvisionSetInput } from "@permitzip/bim-calc";
export * from "./kit-barriers";
export * from "./kit-controls";
export * from "./kit-sequence";
export * from "./kit-automation";
export * from "./kit-thermal";
export * from "./kit-use";
export * from "./kit-civil";
export type {
  CivilBioretentionBasinBlockResult,
  CivilBioretentionBasinBlockSpec,
  CivilBioretentionBasinCheckResult,
  CivilBioretentionBasinResult,
  CivilBioretentionBasinSpec,
  CivilBioretentionFacilityMode,
  CivilBioretentionStatus,
} from "./kit-bioretention-basin";
export type { CivilPlantList, CivilPlantListSpec } from "./civil-plant-list";
export type {
  CivilCoverageControl,
  CivilEdgeRole,
  CivilHeightBasis,
  CivilHeightCapControl,
  CivilRatioControl,
  CivilSetbackControl,
  CivilZoningCheck,
  CivilZoningCheckBuildingSummary,
  CivilZoningCheckControlRow,
  CivilZoningCheckResultCode,
  CivilZoningCheckSpec,
  CivilZoningControlStatus,
  CivilZoningControlSummary,
  CivilZoningEncroachment,
  CivilZoningEnvelope,
  CivilZoningEnvelope3D,
  CivilZoningEnvelopePoint3,
  CivilZoningEnvelopeSpec,
  CivilZoningLotArea,
} from "./civil-zoning-envelope";
export type { CivilCadastralParcel, CivilCadastralParcels, CivilCadastralParcelSpec, CivilCadastralParcelsSpec } from "./civil-parcel-file";
export type { CompareMassingSpec, MassingComparison, MassingComparisonRow, MassingBandSpec, MassingBuildingSpec, MassingEnvelopeSpec, MassingFit, MassingFitBreachRead, MassingFitSpec, StackFloorsSpec, StackedBandResult, StackedBuildingResult, StackedOption } from "./kit-massing";
export type { DiggsBoringsReport, ReadDiggsSpec, ReviseSoilBoringSpec, SoilBoringLog, SoilBoringSpec, SoilLogUnit } from "./kit-soil-borings";
export type { PoolFeatureKind, PoolFeatureSpec, PoolPartUse, PoolReport, PoolReportSpec, PoolSpec } from "./kit-pools";
export type { RoadPoint, RoadPoints, RoadPointsSpec } from "./kit-road-points";
export type { AlignmentSpec, GradeRoadSpec, RoadGroundReport, RoadGroundSide, RoadGroundSpec, RoadReport, RoadReportSpec, RoadSectionPoint, RoadSpec, RoadStripQuantity, RoadStripSpec, RoadStripUse, JunctionSpec, RoadJunctionPart, RoadJunctionReport, RoadNetwork } from "./kit-roads";
export type { CivilSlopeTieIn, CivilSlopeTieInSpec } from "./civil-slope-tie-in";
export type { CivilPathLeg, CivilPathLimits, CivilPathPoint, CivilPathReview, CivilPathReviewSpec, CivilPathSlope, CivilPathSpec } from "./kit-path-review";
export type { CivilMulch, CivilMulchSpec, CivilPathPlace, CivilPlantingAlong, CivilPlantingAlongSpec } from "./civil-planting-path";
export type { CivilPlantCategory, CivilPlantingLayout, CivilPlantingLayoutSpec, CivilPlantingMixItem, CivilPlantingPlace } from "./civil-planting";
export * from "./kit-rendering";
export * from "./kit-sightlines";
export type { CrossedElement, CrossedLayer, InsideElement, InsideStep, InsideWindow, InsideWords, LayersMissing, LookInsideResult, LookInsideSpec, StatedLayer } from "./kit-look-inside";
export * from "./kit-charts";
export * from "./kit-effects";
export { pullRequests } from "./kit-pull-requests";
export type { BranchRevisionStatus } from "@permitzip/bim-kernel";
export { type BranchLine, type SliceBranchQuestions } from "./branch-questions";
export * from "./kit-ifc";
export { reconciliationReport } from "./reconciliation-report";
export { reconciliationModelId, reconciliationSelection, reconciliationScriptRef, reconciliationValuesSchema, type ReconciliationRequest, type ReconciliationCall } from "./reconciliation";
export { modelAccessScope, modelAccessScriptRef, modelAccessIdSchema, modelAccessRequestSchema, type ModelAccessRequest, type ModelAccessCall } from "./kit-branches";
export type { ClassificationCodeRead, ClassificationRead } from "./kit-classification";
export { branches, MAIN_CANNOT_APPROVE_MERGE_SCRIPT_ERROR, MERGE_INTO_MAIN_SCRIPT_ERROR, type OwnRevision, type BranchUndoSpec, type BranchApprovalsSpec, type BranchReviewRulesSpec, type BranchApproveMergeSpec, type BranchReverseMergeSpec, type BranchDiscardSpec, type BranchCheckoutSpec, type BranchCloseSpec, type BranchReopenSpec, type BranchCreateSpec, type BranchMergeIntoSpec, type BranchProposeMergeSpec, type BranchRebaseFromMainSpec, type BranchRebaseResolution, type BranchRebaseSpec, type CompareToBaseSpec, type CompareToBaseMetricsSpec, type CompareToBaseMetricsResult, type CompareToBaseOptionMetricsReview, type CompareToBaseOptionNote, type CompareToBaseOptionReview, type CompareToBaseReviewResult, type CompareToBaseRequirement, type CompareToBaseAssumption, type CompareToBaseRole, type SavedVersionGuardSpec } from "./kit-branches";
export * from "./self-clash";
export * from "./native-first-check";
export * from "./sheet-values-check";
export * from "./lint";
export { sheetNameWarnings, sheetReadsWarnings, type SheetCheckWarning } from "./sheet-check";
export * from "./preflight";
export { ctxFirstKitCalls, type CtxFirstKitCall } from "./kit-ctx";
export * from "./reference";
export * from "./discovery";
export * from "./recipe-catalog";
export * from "./starters";
export * from "./examples";
export * from "./standard-notes";
export type { HandoffSnapshot, HandoffSourcePin, HandoffSourceReceipt, HandoffValue } from "./handoff-evidence";

export type { NativeSubsystemAssembly, NativeSubsystemAssemblyReceipt } from "@permitzip/bim-kernel";
export {
  matchOntologyAliases,
  ONTOLOGY_GRAPH_FORMAT,
  ONTOLOGY_SCHEMA_VERSION,
  ontologySchemaTable,
  parseOntologyGraphExport,
  type ChangeImpactSpec,
  type OntologyGraphSpec,
} from "./kit-ontology";
export type {
  KnownOntologyNodeType,
  KnownOntologyPredicate,
  OntologyAliasMatch,
  OntologyChangeImpactSummary,
  OntologyCoverage,
  OntologyDerivedRuleDef,
  OntologyDirection,
  OntologyEdge,
  OntologyEdgeProvenance,
  OntologyEvidenceRef,
  OntologyExternalMapping,
  OntologyGraphExport,
  OntologyImpactItem,
  OntologyMappingFidelity,
  OntologyMissingLink,
  OntologyNode,
  OntologyNodeType,
  OntologyNodeTypeDef,
  OntologyPath,
  OntologyPathStep,
  OntologyPredicate,
  OntologyPredicateDef,
  OntologyQuantity,
  OntologySchemaTable,
  OntologyTruncation,
  OntologyUnsupportedItem,
  ParseOntologyExportResult,
} from "@permitzip/bim-kernel";
export { stairArrivalDependencies } from "./stair-reads";
export type {
  SolarPvInterconnectionMethod,
  SolarPvInterconnectionStatus,
  SolarPvResult,
  SolarPvSizingBlockResult,
  SolarPvSizingResult,
  SolarPvSizingSpec,
  SolarPvStatus,
} from "./kit-solar-pv";
export type {
  CivilDeepFoundationPileBlock,
  CivilDeepFoundationPileBlockSpec,
  CivilDeepFoundationPileSpec,
  CivilDeepFoundationType,
  CivilFoundationDesignMethod,
  CivilPileGroupSpec,
  CivilSoilLayerSpec,
  CivilSoilLayerType,
} from "./kit-deep-foundation-pile";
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
  BatteryChemistry,
  BatteryDutyPeriodSpec,
  BatteryDutySectionResult,
  BatterySystemMode,
  BatteryUpsIeee485BlockResult,
  BatteryUpsIeee485CheckResult,
  BatteryUpsIeee485Result,
  BatteryUpsIeee485Spec,
  BatteryUpsStatus,
} from "./kit-battery-ups";
export type {
  EvseChargerLevel,
  EvseComplianceStatus,
  EvseConductorSelection,
  EvseConduitType,
  EvseEmsMode,
  EvseEmsNec625BlockResult,
  EvseEmsNec625BlockSpec,
  EvseEmsNec625CheckResult,
  EvseEmsNec625Result,
  EvseEmsNec625Spec,
  EvsePhase,
  EvseServiceVoltage,
} from "./kit-evse-ems-nec625";
export type {
  ElectricalSelectiveCoordinationBlock,
  ElectricalSelectiveCoordinationBlockSpec,
  ElectricalSelectiveCoordinationSpec,
  ElectricalSelectiveDeviceType,
  ElectricalSelectiveSystemClass,
} from "./kit-selective-coordination";
export type {
  HydronicColdStartCheck,
  HydronicFreezeCheckStatus,
  HydronicGlycolApplication,
  HydronicGlycolBasis,
  HydronicGlycolBlockResult,
  HydronicGlycolCharge,
  HydronicGlycolDeratingDetail,
  HydronicGlycolDeratingResult,
  HydronicGlycolDeratingSpec,
  HydronicGlycolProtectionMode,
  HydronicGlycolStatus,
  HydronicGlycolType,
} from "./kit-glycol-derating";
export type {
  FirePumpNfpa20BlockResult,
  FirePumpNfpa20CheckResult,
  FirePumpNfpa20CurveCoefficients,
  FirePumpNfpa20DriverType,
  FirePumpNfpa20FlowTestSpec,
  FirePumpNfpa20PipeTableRow,
  FirePumpNfpa20RatedFlowGpm,
  FirePumpNfpa20Result,
  FirePumpNfpa20Spec,
  FirePumpNfpa20Status,
  FirePumpNfpa20SuctionSource,
} from "./kit-fire-pump";
export type {
  AstmB819NominalIn,
  MedgasPipeSizingBlockResult,
  MedgasPipeSizingDetail,
  MedgasPipeSizingResult,
  MedgasPipeSizingSpec,
  MedgasSegmentRole,
  MedgasServiceId,
  MedgasServiceMode,
  MedgasSpaceType,
  MedgasStatus,
  MedgasTubeCandidate,
  MedgasTubeType,
  MedgasZoneSpec,
  MedgasZoneSummary,
} from "./kit-medgas-sizing";
export type {
  CivilAashtoFlexibleDetail,
  CivilAashtoFlexibleLayerResult,
  CivilAashtoPavementBlockResult,
  CivilAashtoPavementDetail,
  CivilAashtoPavementResult,
  CivilAashtoPavementSpec,
  CivilAashtoRigidDetail,
  CivilAashtoTrafficSummary,
  CivilPavementDesignStatus,
  CivilPavementLayerRole,
  CivilPavementLayerSpec,
  CivilPavementType,
} from "./kit-pavement";
export type {
  CivilForceMainPipeMaterial,
  CivilLiftStationPumpConfig,
  CivilLiftStationStatus,
  CivilLiftStationWastewaterType,
  CivilSanitaryLiftStationBlockResult,
  CivilSanitaryLiftStationDetail,
  CivilSanitaryLiftStationResult,
  CivilSanitaryLiftStationSpec,
} from "./kit-lift-station";
export type {
  RoadwayDsdManeuver,
  RoadwayHorizontalCurveResult,
  RoadwayHorizontalCurveSpec,
  RoadwaySightDistanceBlockResult,
  RoadwaySightDistanceCheckResult,
  RoadwaySightDistanceDetail,
  RoadwaySightDistanceSpec,
  RoadwaySightDistanceStatus,
  RoadwayVerticalControllingCriterion,
  RoadwayVerticalCurveKind,
  RoadwayVerticalCurveRegime,
  RoadwayVerticalCurveResult,
  RoadwayVerticalCurveSpec,
} from "./kit-roadway-sight-distance";

export type {
  CivilSlopeStabilityBlockResult,
  CivilSlopeStabilityBlockSpec,
  CivilSlopeStabilityCircularDetail,
  CivilSlopeStabilityCircularSolve,
  CivilSlopeStabilityDetail,
  CivilSlopeStabilityInfiniteDetail,
  CivilSlopeStabilityMode,
  CivilSlopeStabilityResult,
  CivilSlopeStabilitySlice,
  CivilSlopeStabilitySlipCircleSpec,
  CivilSlopeStabilitySpec,
  CivilSlopeStabilityStatus,
} from "./kit-slope-stability";

// Every ctx-first namespace function says so when a script leaves ctx out (kit-ctx.ts).
guardKitNamespaces();
