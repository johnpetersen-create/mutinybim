import { bomWorkbookOptionsProblem } from "@permitzip/bim-kernel/formats";
import { changedComponentFootprints } from "@permitzip/bim-pack-architecture";
import { withCircuitChamferRadius } from "@permitzip/bim-pack-electrical";
import { ExportTargetError, exportReportOf, type ExportApproximation, type ExportClassCoverage, type ExportScope, type ExportSkippedKind } from "@permitzip/bim-kernel/formats";
export type { ExportApproximation, ExportClassCoverage, ExportScope, ExportSkippedKind };
import { buildFallHazardSheet, type FallHazardSheetSpec, type FallHazardSheetsResult } from "./kit-fall-hazards";
import { projectIntake } from "./kit-project-intake";
import { projectTemplates } from "./kit-project-template";
import { riskUnitsMeta, RISK_SOURCES } from "@permitzip/bim-lint";
import { checks, runClashCheck, type RiskReport, type RiskReportSpec } from "./kit-checks";
import { readDecisionReach, traceFindings, type CoordinationTraceOptions, type DecisionReachSpec } from "./finding-trace";
import { asBuiltDifferencesRead, feedbackLogScheduleRead, type AsBuiltDifferencesResult, type AsBuiltDifferencesSpec, type FeedbackLogScheduleResult, type FeedbackLogScheduleSpec } from "./kit-as-built";
import type { DecisionReach } from "@permitzip/bim-kernel/findings";
import type { ElementCoordinationTrace, MovedRunLabel } from "@permitzip/bim-kernel";
import {
  compareSubmittalRevisions,
  submittalCoverage,
  submittalCoverageScheduleDefinition,
  submittalLineReview,
  type PartCategory,
  type SubmittalCoverage,
  type SubmittalCoverageOptions,
  type SubmittalCoverageScheduleOptions,
  type SubmittalCoverageScope,
  type SubmittalLineReview,
  type SubmittalLineReviewInput,
  type SubmittalPagePin,
  type SubmittalRevisionCompareInput,
  type SubmittalRevisionComparison,
  checkSubstitution,
  draftBrandNeutralSpec,
  type BrandNeutralSpecDraft,
  type BrandNeutralSpecDraftInput,
  type ProposedConnectionInput,
  type ProposedSubstituteInput,
  type SpecExpectedField,
  type SpecExplicitRequirement,
  type SpecTolerance,
  type SubstitutionCheckInput,
  type SubstitutionCheckResult,
} from "@permitzip/bim-kernel";
import { sheetCitationUpdates, isReadonlyArray, explainPlanVisibility, viewInstallStatusFilterProblem, type PlanVisibilityReport, type ViewInstallStatusFilter } from "@permitzip/bim-kernel";
import {
  censusSpecReferences,
  changeSummary,
  changeSummaryNoteCommands,
  isLiveElement,
  componentCatalogDigest,
  reviewComponentRatings,
  type CarbonDelta,
  type ChangeSummary,
  type ChangeSummaryCarbonBlock,
  type ChangeSummaryCarbonState,
  type ChangeSummaryCostBlock,
  type ChangeSummaryCostState,
  type ChangeSummaryInput,
  type ChangeSummaryRow,
  type ChangeSummaryRowCarbonState,
  type ChangeSummaryRowCostState,
  type ChangeSummarySource,
  type ComponentRatingQuery,
  type PinnedComponentCatalog,
  type PricedDelta,
  type SpecReferenceCensusReport,
  type SpecSheetTableSpec,
  type SpecSourceMeta,
  type SpecTableOfContents,
} from "@permitzip/bim-kernel";
import {
  FULL_PDF_PAGE, pdfAspect, sheetPdfSchema,
  reviewTitleBlockFields,
  reviewedDraftTitleFields,
  type ReviewedTitleProfile,
  type TitleFieldObservation,
  assessAudienceIssue,
  type AudienceEvidence,
  type AudienceRule,
  type IssueAudience,
  assessExternalPlot,
  type ExternalPlotEvidence,
  type ExternalPlotExpectation,
  sheetAlignmentGuides, type AlignmentGrid,
  DETAIL_LINE_STYLES,
  HATCH_PATTERNS,
  KEYNOTE_FIELD,
  LINE_PATTERNS,
  LINE_WEIGHTS_2D,
  ONE_LINE_TEXT_MM,
  QUESTION_ANSWER_KIND,
  QUESTION_KIND,
  QUESTION_REPLY_KIND,
  questionAt,
  questionReplyRef,
  TAG_FIELDS,
  allUnderlays,
  asElementId,
  autoDimensionPlan,
  modelAnchor,
  spotHeightMm,
  anchorInView,
  boxAroundAabb,
  boxForRegion,
  boxFromAabb,
  buildDeliverableMatrix,
  buildReviewAssignments,
  buildPhaseReadiness,
  reviewAssignmentRecordId,
  storedReviewAssignmentBundle,
  storedReviewAssignmentsOf,
  buildSheetSceneFor,
  buildViewScene,
  buildViewPickIndex,
  levelFloorPlans,
  modelLevels,
  partitionOf,
  builtinFormTemplate,
  cameraLookingFrom,
  canonicalJson,
  calloutSyncCommands,
  coordinationImpactsFor,
  coordinationRecordsForSheet,
  alignReferenceRevision,
  checkReferenceMatchLine,
  checkUnderlayAlignment,
  compareUnderlayLinework,
  resolveLatestUnderlay,
  resolveUnderlayVectors,
  underlayTruncationOf,
  reviewUnderlayVectorMarks, type VectorMarkReview, type VectorMarkReviewSpec, type VectorMarkTransform,
  findUnderlayVectorMarks, type VectorMarkSearch, type VectorMarkSearchSpec,
  traceUnderlayPolyline, type UnderlayPolylineTrace, type UnderlayPolylineTraceSpec, type UnderlayTraceMode,
  searchUnderlayText, type UnderlayTextBounds, type UnderlayTextMatchMode, type UnderlayTextSearch, type UnderlayTextSearchSpec,
  readRegisteredPlan, readPlanSet, vectorsForPlanRead,
  type PlanFrame, type PlanSetEntrySpec, type PlanSetRead, type PlanSetSpec,
  crossCheckUnderlayPair,
  reviewUnderlayOpeningImpacts,
  createTagStyleFromPreset,
  defaultCamera,
  detailAssemblies,
  detailAssemblyById,
  detailAssemblyCommands,
  detailComponents,
  detailsLinkedToElement,
  diagramHintsSchema,
  diagramKinds,
  designOptionSelectedIds,
  designOptionPairSheetCommands,
  layoutDesignOptionPair,
  measureDesignOption,
  type DesignOptionBrief,
  type DesignOptionEvidence,
  elementCoordinationTrace,
  elementsAabb,
  elementsLinkedToDetail,
  elementsOfKind,
  GRID_HEAD_MAX_LATERAL_MM,
  gridHeadSettings,
  compareSheetNumbers,
  compareSheetReportOrder,
  enlargedPlanCommands,
  formatSchedulePaperCell,
  formScheduleKinds,
  formScheduleKindLabel,
  availableViewName,
  generatedBoundScheduleName,
  fieldText,
  documentIndex,
  inSectionOrder,
  scheduleSectionPlan,
  scheduleSectionProblems,
  scheduleSectionSpot,
  scheduleSplitStart,
  type ScheduleSectionSpot,
  projectFieldsEdit,
  titleBlockProjectFields,
  viewPlacement,
  DEFAULT_PLAN_SCALE,
  frameForViewport,
  viewportPrintBoxes,
  printedIntersection,
  printsAtOwnSize,
  viewportFrameSize,
  isAxisAlignedRectPolygon,
  isBoundFormKind,
  issuedSheetDeliverableReceipt,
  isCalibrated,
  underlayHostLevelId,
  fieldProviderRegistry,
  scheduleTemplatesOf,
  SCHEDULE_CATEGORIES,
  SCHEDULE_CATEGORY_CLASSES,
  SYSTEM_LINE_PATTERNS,
  scheduleFields as sheetListFields,
  layoutOneLine,
  modelAabb,
  normalizeBox,
  oneLineCommands,
  oneLineCropCommand,
  organizationOf,
  paperLengthText,
  paperSizeText,
  fineLengthText,
  pickAt,
  planAutoTags,
  bodyEdgeDimension,
  type BodyEdge,
  planAutoTopDescription,
  planReachRange,
  prepareQuestionExchangePacket,
  type BcfImportPlan,
  type BcfTopicPlan,
  type BcfFindingTopicPlan,
  prepareQuestionExchangeResponse,
  polygonBounds,
  preparePublicationReview,
  projectIssueVariant,
  resolveUnderlayFrame,
  elementInkIn, type ElementInk, resolveViewProps,
  hidesUnidentified,
  showOnlyOf,
  reviewSourceIntake,
  type HideDrafting,
  reviewAudienceDates,
  reviewQuestionExchangeReply,
  scheduleColumnDisplayUnit,
  scheduleColumnDisplayValue,
  sha256HexOf,
  sheetLayoutCommand,
  sheetViewports,
  sheetDrawingArea,
  printedSheetItems,
  sidePast,
  sheetsShowingElements,
  boundSnapshots,
  ruleCitationLabel,
  perpendicularTagMove,
  planTagRetarget,
  tagFieldNames,
  tagStylePreset,
  tagStylePresets,
  takeoffScheduleDefinition,
  titleBlockDefinitionSchema,
  readInlinePicture,
  SHEET_IMAGE_MAX_URI_CHARS,
  TITLE_BLOCK_IMAGE_MAX_URI_CHARS,
  titleBlockOrientationOf,
  titleBlockRowSchema,
  unifiedStorybook,
  unitSystemOf,
  type StaticScheduleRow,
  type UnitSystem,
  recordValidityOf,
  viewCamera3d,
  viewCropBox3d,
  workingAngleOf,
  ambiguousSheetReferenceMessage,
  applyScenarioOverlay,
  sheetReferenceMatches,
  type DrawingItem,
  type Aabb3,
  type AudienceCalendarInput,
  type AudienceCalendarReview,
  type AutoDimensionSide,
  type AutoTagCategory,
  type BimElement,
  type CadUnit,
  type Command,
  type CategoryLineWeights,
  type CategoryOverrides,
  type CropBox3d,
  type CutFill,
  type CutPattern,
  type DeliverableEvidence,
  type DeliverableMatrix,
  type DeliverableTemplate,
  type ReviewAssignment,
  type ReviewAssignmentEvidence,
  type ReviewAssignmentsReport,
  type ReviewArrival,
  type ReviewResponse,
  type StoredReviewAssignmentRecord,
  type DetailAssemblyDef,
  type CaptureDetailOptions,
  captureDetailAssembly,
  detailAssemblyPreview,
  detailDrawingDigest,
  detailViewItems,
  detailLocalState,
  detailUpdateCommand,
  detailAssemblyDefProblems,
  type DetailLevel,
  type Discipline,
  type DrawingUnderlay,
  type ElementId,
  type LinkedDetailElementRef,
  type LinkedDetailRef,
  type DiagramHints,
  type KeynoteBadgeShape,
  type IssueVariantPlan,
  type IssueVariantSelection,
  type LookFrom,
  type ModelState,
  type OneLineSpec,
  type PhaseReadinessEvidence,
  type PhaseReadinessPlan,
  type PhaseReadinessReport,
  type ProfileBandRow,
  type ProfileCrossingMarker,
  type ProfileRunSegment,
  type ProfileSeries,
  type ProfileStructureMarker,
  type ProfileViewSpec,
  type PublicationClaim,
  type PublicationDraft,
  type QuestionExchangePacket,
  type QuestionExchangeReplyInput,
  type QuestionExchangeResponse,
  type QuestionExchangeSelection,
  type ScheduleColumnDef,
  type StaticScheduleAlign,
  type ScheduleDefinition,
  type ScheduleDefinitionV2,
  type ScheduleFilter,
  type ScheduleSort,
  type Sheet,
  type SheetSet,
  type SheetTableBorder,
  type SheetTableDivider,
  type SheetTableGraphics,
  type SheetTableHeaderFill,
  type SheetTableTitleAlign,
  type SourceIntakeInput,
  type SourceIntakeReview,
  type StoredDiagramKind,
  type TagStylePreset,
  type TitleBlockDefinition,
  type TitleBlockGraphicLine,
  type TitleBlockGraphicPolygon,
  type TitleBlockGraphicRect,
  type TitleBlockGraphicSlot,
  type TitleBlockGraphicText,
  type TitleBlockGraphicImage,
  type TitleBlockOrientation,
  type TitleBlockRow,
  type TitleBlockSlot,
  type AlignReferenceRevisionOptions,
  type CheckReferenceMatchLineOptions,
  type MappedReferenceMeasurement,
  type MappedReferencePoint,
  type MatchLineCheckDetail,
  type MatchLineMetrics,
  type MatchLineSeamKind,
  type MatchLineSegment,
  type MatchLineStatus,
  type MatchLineTiePoint,
  type MatchLineTiePointResidual,
  type ReferenceMatchLineReport,
  type ReferenceRevisionAlignment,
  type ReferenceTransform2D,
  type RevisionAlignmentCoordinateUnit,
  type RevisionAlignmentMode,
  type RevisionAlignmentStatus,
  type RevisionLandmarkPair,
  type RevisionLandmarkResidual,
  type RevisionMapPointInput,
  type RevisionMappingDirection,
  type UnderlayAlignmentOptions,
  type UnderlayAlignmentReport,
  type UnderlayLineworkComparison,
  type LatestUnderlayOrder,
  type LatestUnderlayResult,
  type UnderlayRevisionEntry,
  type UnderlayPairCrossCheck,
  type UnderlayTextCrossCheck,
  type UnderlayOpeningImpactReport,
  type UnderlayColorMode,
  type UnderlayDisplayMode,
  type UnderlayPlacement,
  type UnderlayVectorData,
  type View3dCamera,
  type ViewElement,
  type ViewProjection,
  type ViewTemplateElement,
  type ViewCategory,
  type ViewTemplateLockKey,
  type ViewTopRef,
  type ViewType,
  type ViewportTitle,
  type SurfaceColors,
  type VisualStyle,
  type DocumentEvidenceAnchor,
  type DesignFactKey,
  type DesignFactPin,
  savedDesignFactEvidence,
  type IssuedArtifactType,
  type PartyPrivateNote,
  type RecordLink,
  type UnifiedStorybookOptions,
  type UnifiedStorybookResult,
  type Validity,
  audienceWithheld as withheldFor,
  findImpactedSheets as impactedSheetsForDiff,
  type AudienceWithheld,
  type ImpactedSheet,
  type TextReplaceOp,
} from "@permitzip/bim-kernel";
export type { IssueVariantPlan, IssueVariantSelection, IssueVariantSheetSelection, IssueVariantViewSelection } from "@permitzip/bim-kernel";
export type { VectorMarkFit, VectorMarkReview, VectorMarkReviewSpec, VectorMarkTransform } from "@permitzip/bim-kernel";
export type { VectorMarkCopy, VectorMarkRegion, VectorMarkSearch, VectorMarkSearchSpec } from "@permitzip/bim-kernel";
export type {
  UnderlayPolylineTrace,
  UnderlayPolylineTraceSpec,
  UnderlayTextBounds,
  UnderlayTextMatch,
  UnderlayTextMatchMode,
  UnderlayTextSearch,
  UnderlayTextSearchSpec,
  UnderlayTraceMeasurement,
  UnderlayTraceMode,
  UnderlayTraceStopReason,
  UnderlayTraceToleranceSpace,
} from "@permitzip/bim-kernel";
import {
  applyStarterRuleTableHelper,
  resolveStarterRuleTableHelper,
  type ApplyStarterRuleTableResult,
  type ApplyStarterRuleTableSpec,
  type ResolveStarterRuleTableSpec,
} from "./kit-starter-rule-table";
import {
  builtinLibraryBundle,
  decisionTemplateFromDetermination,
  detailAssemblyItemSchema,
  detailAssemblyOf,
  specSheetItemSchema,
  standardLegendItemSchema,
  type DecisionTemplateItem,
  type StarterRuleTableItem,
} from "@permitzip/bim-library";
export type { DeliverableArtifact, DeliverableEvidence, DeliverableKind, DeliverableMatrix, DeliverableReceipt, DeliverableRequirement,
  DeliverableReview, DeliverableRow, DeliverableScope, DeliverableStatus, DeliverableTarget, DeliverableTemplate, IssuedDeliverableSheetManifest } from "@permitzip/bim-kernel";
export type { ConfirmedReviewDelegation, ReviewArrival, ReviewAssignment, ReviewAssignmentEvidence, ReviewAssignmentRow, ReviewAssignmentsReport, ReviewAssignmentState,
  ReviewChoice, ReviewHistoryEntry, ReviewHistoryReason, ReviewResponse, StoredReviewAssignmentRecord } from "@permitzip/bim-kernel";
import {
  mapConstructionActivities as reviewStageLinks,
  nativeStageDateRebaseInput,
  normalizeScheduleDefinitionV2,
  openScheduleWithFallback,
  pinApprovedSchedule as pinPlannedBaseline,
  previewScheduleRebase as reviewPlannedRebase,
  readStyledGanttCells,
  readStyledGanttLayout,
  reviewStyledGantt as reviewWorkbookGantt,
  pdfGanttSourceOf,
  reviewPdfGantt as reviewPdfGanttLayout,
  suggestPdfGanttBands as suggestPdfGanttBandsLayout,
  SCHEDULE_VARIES_TEXT,
  reviewNativeStageDateRebase,
  scheduleProfile,
  scheduleV1ToV2,
  ScheduleDefinitionError,
  storedScheduleQuantityField,
  scheduleAggregation,
  storedScheduleFields,
  stageScheduleCsvFill,
  checkScheduleCsv,
  scheduleCsvDefinitionOf,
  scheduleCsvFillMap,
  writeScheduleCsv,
  ScheduleCsvExportError,
  type ScheduleCsvExport,
  SCHEDULE_CSV_MAX_COLUMNS,
  ScheduleCsvError,
  type ScheduleCsvCheck,
  type ScheduleCsvCheckSpec,
  type ScheduleCsvFillSpec,
  type ScheduleCsvReceipt,
  type ActivityStageMap,
  beginScheduleEdits,
  scheduleCellAt,
  type NativeStageDateRebaseReview,
  type RowSet,
  type ScheduleReads,
  type ScheduleBaselinePin,
  type ScheduleRebasePreview,
  type StyledGanttReview,
  type PdfGanttBandSuggestion,
  type PdfGanttReview,
  type SuggestPdfGanttBandsOptions,
} from "@permitzip/bim-kernel/schedules";
export type {
  PdfGanttBandSuggestion,
  PdfGanttEndpoint,
  PdfGanttPageRegion,
  PdfGanttReview,
  PdfGanttRowReview,
  PdfGanttRowStatus,
  PdfGanttSource,
  PdfGanttSuggestedBand,
  SuggestPdfGanttBandsOptions,
} from "@permitzip/bim-kernel/schedules";
export type { ScheduleCsvExport, ScheduleCsvExportColumn, ScheduleCsvProtectedCell, ScheduleCsvSkippedColumn } from "@permitzip/bim-kernel/schedules";
export type { ScheduleCsvCell, ScheduleCsvCheck, ScheduleCsvCheckLine, ScheduleCsvCheckSpec, ScheduleCsvCheckStatus, ScheduleCsvColumnMap, ScheduleCsvFillSpec, ScheduleCsvLine, ScheduleCsvLineStatus, ScheduleCsvReceipt } from "@permitzip/bim-kernel/schedules";
export type { PhaseBlocker, PhaseDeliverable, PhaseFreezeReceipt, PhaseHandoffReceipt, PhaseParty, PhaseReadinessEvidence, PhaseReadinessPlan,
  PhaseReadinessReport, PhaseReadinessRow, PhaseWaiverWindow, ReadinessPhase } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { technicalRoomFitSchedule, type TechnicalRoomFitSpec } from "@permitzip/bim-kernel";
import { LINE_WEIGHTS, MAX_REFERENCE_HIDDEN_ELEMENTS, REFERENCE_DISPLAY_PRESETS, linkedGlobalIdSchema, referenceDisplaySchema, referencePresetDisplay, referenceSurfaceOf, withHiddenLinkedElements, withPens, withReferenceDisplay, type LineWeight, type ReferenceDisplay, type ReferenceDisplayPreset } from "@permitzip/bim-kernel";
import {
  detectReferenceMeasurementDuplicates,
  quantityHandoff,
  referenceRegionScaleText,
  type HandoffAllowanceInput,
  type HandoffScopeItem,
  type NotComparedReferenceMeasurement,
  type ReferenceDuplicateChoice,
  type ReferenceDuplicateDecisionState,
  type ReferenceDuplicatePair,
  type ReferenceDuplicateReport,
  type ReferenceDuplicateSide,
  type ReferenceDuplicateStatus,
  type ReferenceMeasurementRef,
  type UnregisteredReferenceUnderlay,
} from "@permitzip/bim-kernel";
export type {
  NotComparedReferenceMeasurement,
  ReferenceDuplicateChoice,
  ReferenceDuplicateDecisionState,
  ReferenceDuplicatePair,
  ReferenceDuplicateReport,
  ReferenceDuplicateSide,
  ReferenceDuplicateStatus,
  ReferenceMeasurementRef,
  UnregisteredReferenceUnderlay,
};
import { assertKnownOptions, knownOptionKeys, nearestOf } from "./option-keys";
import { SHEET_NAME_MAX_CHARS, SHEET_NUMBER_MAX_CHARS, SHEET_NUMBERING_SCOPE_MAX_CHARS, STATIC_TABLE_COLUMN_MAX_MM, STATIC_TABLE_COLUMN_MIN_MM, VIEW_NAME_MAX_CHARS, duplicatePrintedSheetNumberMessage, parseContentDigest, sheetNumberingScopeKey, sheetNumberingScopeOf, sheetPrintHash, sheetProof as kernelSheetProof, sheetTitleBlock, tagAudit as kernelTagAudit, type TagAuditResult, setProof as kernelSetProof, type SetProofFinding, type SetProofKind, type SetProofSheet, sheetIndexCheck as kernelSheetIndexCheck, type SheetIndexCheckResult, type SheetIndexEntry, titleBlocksInUse as kernelTitleBlocksInUse, type TitleBlockUse, type SheetProofFinding, type SheetProofKind, type SheetProofResult } from "@permitzip/bim-kernel";
import { reviewSchedules as kernelReviewSchedules, type ScheduleReview, type ScheduleReviewFinding, type ScheduleReviewKind } from "@permitzip/bim-kernel";
export type { ScheduleReview, ScheduleReviewFinding, ScheduleReviewKind } from "@permitzip/bim-kernel";
export type { SheetProofFinding, SheetProofKind, SheetProofResult, SheetProofView } from "@permitzip/bim-kernel";
export type { DuplicateMark, TagAuditRow, TagAuditPlacement, TagAuditSchedule, TaggedNotScheduled } from "@permitzip/bim-kernel";
export type { TechnicalRoomFitSpec } from "@permitzip/bim-kernel";

/** One declared way out for the equipment in `documents.technicalRoomFit`: a door, the plan path to it, and its leaf. */
export interface TechnicalRoomRemovalSpec {
  /** A live door in a wall on the equipment's level. */
  readonly doorId: string;
  /** 2 to 64 plan points from inside the equipment's footprint to the door's face on the region's side. */
  readonly path: readonly { readonly x: Measure; readonly y: Measure }[];
  /** The jamb that holds the hinges: toward the host wall's start or its end. */
  readonly hinge: "start" | "end";
  /** The side of the host wall the leaf opens to, looking from the wall's start to its end. */
  readonly swingsTo: "left" | "right";
}

/** `documents.technicalRoomFit` input: `TechnicalRoomFitSpec`, where each variant may declare one way out. */
export interface TechnicalRoomFitInput extends Omit<TechnicalRoomFitSpec, "variants"> {
  readonly variants: readonly { readonly name: string; readonly regionId: string; readonly removal?: TechnicalRoomRemovalSpec }[];
}
import { ScriptRunError, type ScriptContext } from "./context";
import { editElementValues, MAX_SCRIPT_PDF_SHEETS, pngExportOptionsOf, RENDER_ONE_SIZE, type ScriptExportRequest, type ScriptRenderRequest, type ScriptSiteZone } from "./output";
import {
  formatStandardNoteSet,
  listStandardNoteSets,
  type FormatStandardNoteOptions,
} from "./standard-notes";
import { dimensionTextFields, drafting, type DetailViewSpec, type DimensionTextSpec } from "./kit-drafting";
import { resolveDrawingOwner, resolveSheetElement } from "./sheet-reference";
import { checkKeynoteConsistency } from "./keynote-consistency";
import { refuseExtraUnit } from "./length-option";
import { onCompleteWorking, onUneditedInput, onWorking, onWorkingWithTouched, reviewDelegationLookupOf, sliceOf, withWorkingEdits } from "./working";
import { compareOptions, DESIGN_OPTION_SHEET_ID, placeOptionComparisonSpec, type CompareOptionsSpec, type DesignOptionComparison, type PlaceOptionComparisonSpec } from "./kit-design-options";
import { readDesignOptions } from "@permitzip/bim-pack-thermal";
import { DESIGN_VALUE_SHEET_ID, designValue, placeDesignValueSpec, type DesignValueLedger, type DesignValueSpec, type PlaceDesignValueSpec } from "./kit-design-value";
import { MEASURED_ENERGY_SHEET_ID, placeMeasuredEnergySpec, type PlaceMeasuredEnergySpec } from "./kit-measured-energy";
import {
  CARBON_DECLARED_UNITS,
  evaluateSiteSummaryCarbon,
  SITE_SUMMARY_CONTROLS,
  SITE_SUMMARY_UNITS,
  siteSummary,
  siteSummaryNoteCommands,
  siteSummaryOptions,
  siteSummaryRefreshCommands,
  type CarbonDeclaredUnit,
  type ProFormaInput,
  type SiteSummary,
  type SiteSummaryCarbonFactor,
  type SiteSummaryCarbonFactorSource,
  type SiteSummaryCarbonRead,
  type SiteSummaryControl,
  type SiteSummaryOptionsRead,
  type SiteSummaryRiskRead,
  type SiteSummarySource,
  type SiteSummaryUnits,
  type SiteSummaryZoningRead,
} from "@permitzip/bim-pack-development";
export type {
  CarbonDeclaredUnit,
  SiteSummary,
  SiteSummaryCarbonFactor,
  SiteSummaryCarbonFactorSource,
  SiteSummaryCarbonRead,
  SiteSummaryControl,
  SiteSummaryOptionRow,
  SiteSummaryOptionsRead,
  SiteSummaryRiskBucket,
  SiteSummaryRiskRead,
  SiteSummarySource,
  SiteSummaryUnits,
} from "@permitzip/bim-pack-development";
import { cost } from "./kit-cost";
import { applyBcfImportIn, bcfFindingsForExport, bcfQuestionsForExport, previewBcfImportIn, readBcfFindingTopics, readBcfTopics, type BcfImportApplied, type BcfImportScriptOptions } from "./kit-bcf";
import { pcfLinework, pcfLineworkBlock, type PcfLineworkRead, type PcfLineworkSpec, type PlacePcfLineworkOptions } from "./pcf-reads";
export type { PcfLineworkRead, PcfLineworkSpec, PlacePcfLineworkOptions } from "./pcf-reads";
import { safetyZonesForExport, type SafetyZonePeriod, type SafetyZoneSet } from "./kit-site-zones";
import {
  layoutPoints,
  layoutPointsForExport,
  layoutPointsSheet,
  setLayoutPointName,
  type LayoutPointRow,
  type LayoutPointSet,
  type LayoutPointsSheetResult,
  type LayoutPointsSheetSpec,
  type LayoutPointsSpec,
} from "./kit-layout-points";
export type { LayoutPointInclude, LayoutPointRow, LayoutPointSet, LayoutPointsSheetResult, LayoutPointsSheetSpec, LayoutPointsSpec } from "./kit-layout-points";

export type { KeynoteConsistencyOptions, KeynoteConsistencyReport, SheetKeynoteLocation } from "./keynote-consistency";
import { isModel3dTarget, pictureMeasures, resolveModel3dTarget, view3dForAnnotation, type BodySpot, type Model3dTarget, type ModelPoint3 } from "./view3d-targets";
import { recordEvidenceRows, type RecordEvidenceList } from "@permitzip/bim-kernel";
import { clarificationEvidenceReview, type ClarificationEvidenceReview, type ClarificationEvidenceReviewSpec } from "./clarification-evidence";
import { conflictOf, conflictQuestionText, conflictRefs, conflictTable, type ConflictSpec, type ConflictTable } from "./conflicts";
export type { ConflictRow, ConflictSource, ConflictSpec, ConflictTable } from "./conflicts";
import {
  openingReviewSchedule,
  planPreparedOpeningReview,
  prepareOpeningReviewPlan,
  type OpeningInterfaceCenterMm,
  type OpeningInterfaceCenterSpec,
  type OpeningInterfaceRequestSpec,
  type OpeningReviewSchedule,
  type OpeningReviewSpec,
  type ReviewedOpeningInterfaceRequest,
  type ReviewedOpeningRow,
} from "./opening-review";
export type {
  OpeningInterfaceCenterMm,
  OpeningInterfaceCenterSpec,
  OpeningInterfaceRequestSpec,
  OpeningReviewSchedule,
  OpeningReviewSpec,
  ReviewedOpeningInterfaceRequest,
  ReviewedOpeningRow,
};
import { type IssuedAgainRow, ScriptReadError, sliceAsModel, sliceHoldsAll, type ModelSlice } from "./slice";
import { underlayControlReview, validateUnderlayControlReviewSpec, type UnderlayControlReview, type UnderlayControlReviewSpec } from "./underlay-controls";
export type {
  UnderlayControlPointInput,
  UnderlayControlPointResult,
  UnderlayControlPointStatus,
  UnderlayControlResidual,
  UnderlayControlReview,
  UnderlayControlReviewSpec,
  UnderlayHeldOutSummary,
} from "./underlay-controls";
import { asMeasure, planOpeningFromCad, type OpeningFromCadResult, type OpeningFromCadSpec } from "./underlay-opening";
import { readDrawingSchedule, type ReadDrawingScheduleSpec, type DrawingScheduleRead } from "./underlay-schedule";
export type { ReadDrawingScheduleSpec, DrawingScheduleRead } from "./underlay-schedule";
import {
  applyCitedPdfHeadingsStage,
  assertApplyCitedPdfHeadingsOptions,
  assertProposeCitedPdfHeadingsOptions,
  proposeCitedPdfHeadingsRead,
  type ApplyCitedPdfHeadingsResult,
  type ApplyCitedPdfHeadingsSpec,
  type ProposeCitedPdfHeadingsSpec,
} from "./underlay-cited-headings";
export type {
  ApplyCitedPdfHeadingsResult,
  ApplyCitedPdfHeadingsSpec,
  CitedLegendApplySpec,
  CitedLegendEntryInput,
  CitedScheduleApplySpec,
  CitedScheduleHeadingInput,
  ProposeCitedPdfHeadingsSpec,
} from "./underlay-cited-headings";
import {
  joinPlanTagsAndFixtures,
  READ_DRAWING_TAGS_OPTIONS,
  READ_FIXTURE_SYMBOLS_OPTIONS,
  readDrawingTags,
  type DrawingTagRead,
  type ReadDrawingTagsSpec,
  type ReadPlanFrame,
  type RegisteredPlanReport,
} from "./underlay-reads";
import { billOfMaterialsSchedule, longLeadTimelineSchedule, runBillOfMaterialsSchedule } from "./kit-bill-of-materials";
import { ffeScheduleView } from "./kit-ffe";
import { placeOpeningMark as placeOpeningMarkImpl, resetOpeningTags as resetOpeningTagsImpl, type PlaceOpeningMarkSpec, type ResetOpeningTagsSpec } from "./kit-opening-marks";
import { moveRunLabel as moveRunLabelImpl, resetRunLabel as resetRunLabelImpl, runLabelMoves as runLabelMovesImpl, type MoveRunLabelSpec, type ResetRunLabelSpec } from "./kit-run-labels";
import { spoolInstallSequenceRead, spoolSheets } from "./kit-spools";
import { assetRegisterSchedule } from "./kit-asset-register";
import {
  commissioningChecklistBlock,
  commissioningChecklistRead,
  commissioningSummaryBlock,
  commissioningSummaryRead,
  recordCommissioningResult,
} from "./kit-commissioning";
import { recordSetCheck, recordSetPlanRead, verifyRecordSetRead } from "./kit-record-set";
import { checklistRead, checklistRollupBlock, checklistRollupRead, checklistSchedule } from "./kit-checklists";
import { installSequenceRead, installSheet, proposeInstallSequenceRead } from "./kit-install-sheet";
import { designMetricsChangeOf, designMetricsRead, designMetricsSchedule } from "./kit-design-metrics";
import { checkedMetricSections, checkedMetricSet, metricsPackageRead, metricsSeriesRead, verifySignedMetricsPackageRead, type DesignValueMetricsExportSpec } from "./kit-metrics-package";
import { metricsPackageSeriesIntact, type MetricSet, type MetricsPackageSeries, type MetricsSectionRequest } from "@permitzip/bim-kernel";
import { anonymisedFactsRead } from "./kit-anonymised-facts";
export type {
  DrawingTag,
  DrawingTagRead,
  PlanReadFixture,
  PlanReadFixtures,
  PlanReadFixtureTagMatch,
  PlanReadNearestLabel,
  PlanReadSummary,
  PlanReadTag,
  PlanReadTags,
  ReadDrawingTagsSpec,
  ReadPlanFrame,
  RegisteredPlanReport,
} from "./underlay-reads";

/**
 * `documents`: sheets, views and schedules, each one of the
 * kernel's document commands sent through `ctx.edit`. A script prepares the
 * drawing set; printing and issuing are a person's (product decision, Nov 4): there is
 * no print or issue here, and the script output refuses one.
 */

type CreateSheet = Extract<Command, { type: "create_sheet" }>;
type CreateView = Extract<Command, { type: "create_view" }>;
type ViewProps = NonNullable<CreateView["props"]>;
type EditSchedule = Extract<Command, { type: "edit_schedule" }>;
type AddDrawingItem = Extract<Command, { type: "add_drawing_item" }>;
type TagSpecOf = NonNullable<AddDrawingItem["tag"]>;
type DimOf = NonNullable<AddDrawingItem["dim"]>;

const REVIEW_ASSIGNMENTS_OPTIONS = new Set(["template", "assignments", "deliveries", "evidence", "includeStored"]);
const SET_REVIEW_ASSIGNMENT_OPTIONS = new Set(["recordId", "assignment", "arrivals", "responses"]);
const REMOVE_REVIEW_ASSIGNMENT_OPTIONS = new Set(["assignmentId", "recordId"]);
const SUGGEST_PDF_GANTT_BANDS_OPTIONS = knownOptionKeys<SuggestPdfGanttBandsOptions>({ layers: true, maxBands: true });


const PLAN_FRAME_OPTIONS = knownOptionKeys<ReadPlanFrame>({
  crop: true,
  controls: true,
  toleranceMm: true,
  layers: true,
  doorLayers: true,
  windowLayers: true,
  wallThicknessMm: true,
  doorWidthMm: true,
  windowWidthMm: true,
  maxGapMm: true,
  assumedThicknessMm: true,
  tags: true,
  fixtures: true,
});
const PLAN_CROP_OPTIONS = knownOptionKeys<PlanFrame["crop"]>({ minX: true, minY: true, maxX: true, maxY: true });
const PLAN_CONTROL_OPTIONS = knownOptionKeys<PlanFrame["controls"][number]>({ sheet: true, modelMm: true });
const PLAN_SET_OPTIONS = knownOptionKeys<PlanSetSpec>({
  plans: true,
  crop: true,
  controls: true,
  maxResidualMm: true,
  layers: true,
  doorLayers: true,
  windowLayers: true,
  wallThicknessMm: true,
  doorWidthMm: true,
  windowWidthMm: true,
  maxGapMm: true,
  assumedThicknessMm: true,
  includeOpenings: true,
  stackToleranceMm: true,
});
const PLAN_SET_ENTRY_OPTIONS = knownOptionKeys<PlanSetEntrySpec>({
  level: true,
  underlayId: true,
  crop: true,
  controls: true,
  maxResidualMm: true,
  layers: true,
  doorLayers: true,
  windowLayers: true,
  wallThicknessMm: true,
  doorWidthMm: true,
  windowWidthMm: true,
  maxGapMm: true,
  assumedThicknessMm: true,
  includeOpenings: true,
});

export type {
  AudienceCalendarInput,
  AudienceCalendarReview,
  KeynoteBadgeShape,
  SheetTableBorder,
  SheetTableDivider,
  SheetTableGraphics,
  SheetTableHeaderFill,
  SheetTableTitleAlign,
  TitleBlockDefinition,
  TitleBlockGraphicLine,
  TitleBlockGraphicPolygon,
  TitleBlockGraphicRect,
  TitleBlockGraphicSlot,
  TitleBlockGraphicText,
  TitleBlockGraphicImage,
  TitleBlockOrientation,
  TitleBlockRow,
  TitleBlockSlot,
};

/** One named region of a linked PDF page at its own scale (`documents.referenceRegions`). */
export interface ReferenceRegionReading {
  readonly id: string;
  readonly name: string;
  /** The region on the page, in page units with y up. */
  readonly rect: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } };
  /** Model mm per page unit along X inside the region. Pass it as `expectedMmPerUnit` to measure inside it. */
  readonly mmPerUnit: number;
  /** Model mm per page unit along Y when calibrated for a stretched scan; null when uniform. Pass it as `expectedMmPerUnitY`. */
  readonly mmPerUnitY: number | null;
  /** The drawing scale on paper it works out to, such as "1:20" or "1:57 X / 1:60 Y". */
  readonly scale: string;
  /** The known distance it was calibrated from, in millimetres. */
  readonly distanceMm: number;
}

/** One reference measurement as stored on its linked PDF page (`documents.referenceMeasurement`). */
export interface ReferenceMeasurementReading {
  readonly id: string;
  readonly label: string;
  readonly kind: "count" | "length" | "area";
  /** The count, the length, or the area: for an area with deductions, the outlines' area less them. */
  readonly quantity: Measure;
  /** Area with deductions only: the outlines' area before the deductions. */
  readonly gross: Measure | null;
  /** Area with deductions only: the area the deductions take out. */
  readonly deducted: Measure | null;
  /** How many outlines an area has (1 for a plain area, 0 for a count or length). */
  readonly outlines: number;
  /** How many holes were cut out of an area. */
  readonly deductions: number;
  readonly review: "pending" | "accepted" | "omitted";
  readonly reviewNote: string | null;
  /** The named region of the page it was measured in, at that region's own scale. Null when the page's scale applied. */
  readonly region: { readonly id: string; readonly name: string; readonly mmPerUnit: number; readonly mmPerUnitY: number | null } | null;
}

/** Options for `documents.referenceMeasurementDuplicates`. */
export interface ReferenceDuplicatesSpec {
  /** Minimum overlap ratio `overlap / min(first, second)` in `[0, 1]` (default `0.05`). */
  readonly minOverlapRatio?: number;
  /** Maximum lateral offset between collinearly-close length segments (typed `Measure`, default `units.mm(150)`). */
  readonly lengthLateralTolerance?: Measure;
  /** Maximum angular difference in degrees between nearly-parallel length segments (default `5`). */
  readonly lengthAngleToleranceDeg?: number;
  /** Maximum perpendicular separation between coplanar sheets (typed `Measure`, default `units.mm(1)`). */
  readonly planeTolerance?: Measure;
  /** Optional host-observed source digests keyed by underlay id. */
  readonly observedDigests?: Readonly<Record<string, string>>;
}

/** Input for `documents.decideReferenceDuplicate`. */
export type DecideReferenceDuplicateInput = Omit<Extract<Command, { type: "decide_reference_duplicate" }>, "type">;

/** Options for `documents.quantityHandoff`. */
export interface QuantityHandoffSpec {
  readonly observedDigests?: Readonly<Record<string, string>>;
  readonly scope?: readonly HandoffScopeItem[];
  readonly allowance?: HandoffAllowanceInput;
  readonly duplicateOptions?: Omit<ReferenceDuplicatesSpec, "observedDigests">;
}

/** Frozen-ready quantity handoff snapshot returned by `documents.quantityHandoff`. */
export type QuantityHandoffReport = ReturnType<typeof quantityHandoff>;

function readReferenceMeasurementRow(row: NonNullable<DrawingUnderlay["referenceMeasurements"]>[number]): ReferenceMeasurementReading {
  return {
    id: row.id,
    label: row.label,
    kind: row.kind,
    quantity: { ...row.quantity },
    gross: row.gross ? { ...row.gross } : null,
    deducted: row.deducted ? { ...row.deducted } : null,
    outlines: row.kind === "area" ? 1 + (row.otherOutlines?.length ?? 0) : 0,
    deductions: row.deductions?.length ?? 0,
    review: row.review,
    reviewNote: row.reviewNote ?? null,
    region: row.region
      ? { id: row.region.id, name: row.region.name, mmPerUnit: row.region.mmPerUnit, mmPerUnitY: row.region.mmPerUnitY ?? null }
      : null,
  };
}

/** A schedule of one v1 category (the older list format). */
export interface ScheduleSpec {
  readonly name: string;
  /** The element category it lists ("mechanical_equipment", "air_terminal", "plumbing_fixture", "lighting_fixture", "duct", "pipe", "sheet_list"…). */
  readonly category: ScheduleDefinition["category"];
  /** The fields it shows, in order ("mark", "cfm", "name"…), or a field with its heading and where its text sits on paper (absent: centered). */
  readonly columns: readonly (string | { readonly field: string; readonly heading?: string; readonly align?: StaticScheduleAlign })[];
  /** The title printed above it; absent: the name. */
  readonly title?: string;
  /** False: combine matching rows into grouped rows with a count column (default true). */
  readonly itemize?: boolean;
  /** False omits the automatic Count on combined rows. Explicit count fields are always kept. */
  readonly showAutoCount?: boolean;
  /** Optional shared sheet table graphics overrides (border, dividers, headerFill, zebraStripe, titleAlign, textSizeMm, maxWidthMm, cellPaddingMm). */
  readonly graphics?: SheetTableGraphics;
  /** Optional footer notes printed below the schedule table / grand totals. */
  readonly footerNotes?: readonly string[];
  readonly id?: string;
}

/**
 * A schedule of model classes (the v2 format): rooms, spaces, zones,
 * equipment, any class `documents.scheduleFields` lists, with fields,
 * formulas, totals, filters, sorting and grouping.
 */
export interface ClassScheduleSpec {
  readonly name: string;
  /** Class ids: "arch.room", "gen.space", "gen.zone", "mep.air_terminal"… (`documents.scheduleFields(ctx)` lists every class). */
  readonly classes: readonly string[];
  /** Field paths in order ("number", "name", "area"), or full column definitions (formula, aggregate, parameter). */
  readonly columns: readonly (string | ScheduleColumnDef)[];
  /** Only these levels (names). */
  readonly levels?: readonly string[];
  readonly filters?: readonly ScheduleFilter[];
  /** Field paths to sort by (ascending), or full sort rules. */
  readonly sort?: readonly (string | ScheduleSort)[];
  /** Field paths to group by (a header row each), or groups with header, footer and subtotals. */
  readonly groups?: readonly (string | { readonly path: string; readonly header?: boolean; readonly footer?: boolean; readonly totals?: boolean })[];
  /**
   * A grand total row, and a total on every column whose field adds up (area, occupants, airflow,
   * `qto.length`, `qto.area`, `qto.volume`, `stack.dfu`). With `itemize: false`, each combined or grouped row also shows
   * that column's aggregate over its own elements (a piece-mark row of 4 pieces shows their summed volume),
   * never `<varies>`, and a total cell on a row of several elements can't be typed into. A stack's DFU counts
   * once per stack.
   */
  readonly totals?: boolean;
  /**
   * False: combine matching/grouped rows into one row with a count column (default true). With `groups`,
   * one row per group; without, elements whose shown cells all match. On such a row a total column (see
   * `totals`, or a column with `total: true`) shows its members' aggregate (sum, or max/min by the field's
   * rule); any other column shows the members' shared value, or `<varies>` when they print differently.
   */
  readonly itemize?: boolean;
  /** False omits the automatic Count on combined rows. Explicit count fields are always kept. */
  readonly showAutoCount?: boolean;
  /** Include subclasses of each class (default yes). */
  readonly includeSubclasses?: boolean;
  /** Optional shared sheet table graphics overrides (border, dividers, headerFill, zebraStripe, titleAlign, textSizeMm, maxWidthMm, cellPaddingMm). */
  readonly graphics?: SheetTableGraphics;
  /** Optional footer notes printed below the schedule table / grand totals. */
  readonly footerNotes?: readonly string[];
  readonly id?: string;
}

/** One schedule row as numbers and words: `cells` carries SI quantities by default (or display-unit numbers when `units: "display"`), and `display` carries formatted strings in the schedule's display units. */
export interface ScheduleRow {
  readonly key: string;
  /** The element the row is (the first one, for a combined row). */
  readonly element: string;
  /** Every element combined into a grouped (`itemize: false`) row. Absent on itemized rows. */
  readonly elements?: readonly string[];
  /** A non-total column reads `<varies>` when the members differ, even when their formatted display strings agree. */
  readonly cells: Readonly<Record<string, number | string | boolean | null>>;
  /** Every cell formatted using the schedule's display profile and column unit/precision overrides (e.g. `"2.00 ft"`, `"12'-0\""`). */
  readonly display: Readonly<Record<string, string>>;
}

export interface ScheduleCellEditSpec {
  /** Row key from `documents.scheduleRows(ctx, schedule).rows[i].key`. */
  readonly row: string;
  /** Column id or heading from `documents.scheduleRows(ctx, schedule).columns`. */
  readonly column: string;
  /** New value: SI number or `Measure` (e.g. `units.in(10)`) for quantities, string/boolean, or `null` to clear. */
  readonly value: number | string | boolean | Measure | null;
}

export interface ScheduleCellEditResult {
  readonly edited: number;
  /** The elements the edits change. Grouped instance edits skip locked items. Type edits affect every instance, including locked ones. */
  readonly affectedElementIds: readonly string[];
  readonly scopes: readonly ("instance" | "type")[];
  /** What the editor would ask before a grouped or type edit, e.g. "Changes 2 of 3 items on this row. 1 is locked and stays as it is." */
  readonly confirm: readonly string[];
  /** With pasted CSV text: every data line's status (applied, not_selected, blank_key, duplicate_key, no_row, several_rows, invalid, nothing_to_apply), its cells as supplied with the prior value, and the mapping used. */
  readonly csv?: ScheduleCsvReceipt;
}

export interface ScheduleRowsOptions {
  readonly offset?: number;
  readonly limit?: number;
  /** Quantity numeric unit mode for `cells` and `totals`: `"si"` (default, canonical SI) or `"display"` (each column's resolved display unit, e.g. ft/in/mm). `display` strings always use display units. */
  readonly units?: "si" | "display";
}

export interface ScheduleRows {
  readonly name: string;
  readonly columns: readonly { readonly id: string; readonly heading: string; readonly valueType: string; readonly quantityKind?: string; readonly unit?: string }[];
  readonly rows: readonly ScheduleRow[];
  /** Grand totals by column (SI by default, or display units when `units: "display"`), when the schedule has them. */
  readonly totals: Readonly<Record<string, number | null>>;
  /** Grand totals formatted in the schedule's display units. */
  readonly displayTotals: Readonly<Record<string, string>>;
  /** Rows in the whole schedule (`rows` is the window asked for). */
  readonly totalRows: number;
}

export interface ScheduleClassFields {
  readonly id: string;
  readonly label: string;
  readonly fields: readonly { readonly path: string; readonly label: string; readonly valueType: string; readonly kind?: string; readonly unit?: string; readonly totals?: string }[];
  readonly relationships: readonly { readonly id: string; readonly label: string; readonly to: string }[];
}

export interface AutoTagSpec {
  /** The plan or section to tag in, or a locked saved 3D view (each tag then sits beside its element's drawn body, on a leader). */
  readonly view: string;
  /**
   * What gets a tag: "duct", "pipe", "air_terminal", "equipment", "fixture", "part", "room", "space", "opening",
   * or a member tagged by its mark: "beam", "column", "wall", "slab", "footing" (the kernel's auto-tag categories).
   * A placed tag replaces the plan's own label for its element (a beam's size), so tag members on a
   * piece-mark plan rather than the plan that shows their sizes.
   */
  readonly categories: readonly AutoTagCategory[];
  readonly leaders?: "always" | "never" | "when_away";
  /** Tag elements that already have a tag here too (default no). */
  readonly includeTagged?: boolean;
  /** Only these elements (the rest of the view still counts as obstacles). */
  readonly only?: readonly string[];
  readonly textHeight?: Measure;
  readonly styleId?: string;
  /**
   * One tag per value of this tag field, usually "mark": elements that share it are one piece (a double
   * tee's flange and two stems), so the first with a clear spot carries the tag and the rest are skipped
   * (`code: "same_piece"`). A value already tagged in the view counts unless includeTagged is set.
   */
  readonly dedupeBy?: string;
}

export interface AutoDimensionSpec {
  /** The plan or section. */
  readonly view: string;
  /** Runs, walls or grid lines. */
  readonly elements: readonly string[];
  /** "each": one dimension along every element; "chain": one string across them all. */
  readonly mode: "each" | "chain";
  /** Chain only (default horizontal, or what `side` implies). */
  readonly direction?: "horizontal" | "vertical";
  /**
   * Paper distance. "each" and a centreline chain: from what is measured
   * (default 3/8"). A chain on a side: in from the grid bubbles, or out past
   * the view's edge for elements that are not grid lines (default 1/4").
   */
  readonly offset?: Measure;
  /**
   * For a chain, choose the side of the view before it turns on the sheet.
   * Grid chains default to "top" (horizontal) or "left" (vertical), just
   * inside the grid bubbles. Other elements default to their centrelines.
   */
  readonly side?: AutoDimensionSide;
  /** Chain only: a point on the plan the string passes through (instead of `side`). Each line is measured at its end nearer it. */
  readonly at?: { readonly x: Measure; readonly y: Measure };
  /** Chain only: also one overall dimension, first element to last, as a second string further out. */
  readonly overall?: boolean;
  /** Distance between the two strings on paper when overall is true (default 3/8"). */
  readonly overallSpacing?: Measure;
  /** An opaque background under every dimension's text. */
  readonly mask?: boolean;
  /** Leave out what this view already dimensions the same way (a saved dimension of the same kind and direction on the same element ends), so running the script again adds nothing. Needs "drawing_item" in reads.kinds. Default false. */
  readonly skipExisting?: boolean;
}

/** What `documents.autoDimension` drew: how many dimensions it adds, and the elements it left out because the view already dimensions them. */
export interface AutoDimensionResult {
  readonly added: number;
  readonly skipped: readonly string[];
}

export interface PackSheetSpec {
  /** "pack" (default): biggest first, packed tight; "grid": rows and columns. */
  readonly mode?: "pack" | "grid";
  /** Grid only: how many columns. */
  readonly columns?: number;
  /**
   * Shrink a view to the largest standard architect's scale that fits (never larger than it is now).
   * The steps, as scale numbers: 2 (6" = 1'-0"), 4 (3"), 8 (1 1/2"), 12 (1"), 16 (3/4"), 24 (1/2"),
   * 32 (3/8"), 48 (1/4"), 64 (3/16"), 96 (1/8"), 128 (3/32"), 192 (1/16"), 384 (1/32" = 1'-0").
   */
  readonly fitScales?: boolean;
  /** Smallest drawing allowed when fitting (largest scale number; default 192 = 1/16" = 1'-0", 384 allows 1/32"), e.g. 96 for 1/8" = 1'-0". */
  readonly minScale?: number;
  /** Viewports in this order, left to right, top to bottom; absent: the sheet's own order. */
  readonly order?: readonly string[];
  /** Space between views on paper. */
  readonly gap?: Measure;
}

/** Compact and multi-sheet layout hints accepted on `documents.oneLine` and `documents.diagram` (directly or inside `hints`). */
export interface DiagramPaginationHints {
  /** Tighten horizontal column/stack spacing for dense diagrams. */
  readonly compact?: boolean;
  /**
   * Target maximum diagram paper width in mm (e.g. `820` for ARCH D): the widest the drawing itself may be. Its printed
   * frame (`documents.printedSize`) is 8 mm wider on each side, so ask for the room on the sheet less 16 mm.
   */
  readonly maxWidthMm?: number;
  /** 1-based sheet index when splitting a wide diagram across multiple sheets. */
  readonly sheetIndex?: number;
  /** Total sheet count when splitting a wide diagram across multiple sheets. */
  readonly sheetCount?: number;
  /** Optional display sheet labels in 1-based order for continuation callouts. */
  readonly sheetNumbers?: readonly string[];
}

/** A one-line, riser, or pack-contributed live diagram in a new drafting view: drawn from a distribution you describe, or live from the model. */
export type OneLineDiagramSpec =
  | { readonly name: string; readonly diagram: OneLineSpec; readonly id?: string }
  | ({ readonly name: string; readonly live: StoredDiagramKind; readonly hints?: DiagramHints; readonly id?: string } & DiagramPaginationHints);

/** Any live diagram kind registered by an active pack (e.g. `"one_line"`, `"electrical_riser"`, `"electrical.controls_diagram"`, `"plumbing_riser"`). */
export interface LiveDiagramSpec extends DiagramPaginationHints {
  readonly name: string;
  readonly kind: StoredDiagramKind;
  /** A plumbing riser can hide unused outer floors by level ID through hints.hidden. */
  readonly hints?: DiagramHints;
  readonly id?: string;
}

export interface DetailAssemblyFilterSpec {
  readonly discipline?: string;
  readonly category?: string;
  readonly search?: string;
}

export interface DetailAssemblySummary {
  readonly id: string;
  readonly name: string;
  readonly discipline: string;
  readonly category: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly defaultScale?: number;
  readonly standardRef?: string;
}

export interface PlaceDetailAssemblyOptions {
  /** Insertion origin in owner coordinates (typed Measure or mm; default `{ x: 0, y: 0 }`). */
  readonly origin?: { readonly x: Measure | number; readonly y: Measure | number };
  /** Uniform positive scale factor applied to assembly coordinates and linear sizes (default `1`). */
  readonly scale?: number;
  /** Counter-clockwise rotation in degrees about the local origin before translation (default `0`). */
  readonly rotationDeg?: number;
  /** Prefix for deterministic item ids (default `ctx.id("dtl")`). */
  readonly idPrefix?: string;
  /** Optional group label for the placement (default `idPrefix`, so separate copies move independently). */
  readonly detailGroup?: string;
  /** Records which library item and revision this drawing was copied from (detail views only; scale 1, no rotation). */
  readonly source?: DetailSourceInput;
}

/** Which library item and revision a placed detail was copied from. */
export interface DetailSourceInput {
  readonly itemId: string;
  /** e.g. `firm:local`, `project:7301`. */
  readonly scope: string;
  readonly scopeName?: string;
  readonly revision: number;
  /** `sha256:<hex>` content hash of the library item at that revision. */
  readonly contentHash: string;
}

export interface PlacedDetailState {
  /** `none`: no library source recorded; `unchanged`: as placed; `modified`: changed here since it was placed. */
  readonly state: "none" | "unchanged" | "modified";
  readonly source?: DetailSourceInput & { readonly placedDigest: string };
}

export interface CapturedDetailAssembly {
  readonly ok: boolean;
  /** The drawing in local coordinates (lower-left at 0,0), ready for `placeDetailAssembly` or a library item. Present when `ok`. */
  readonly definition?: DetailAssemblyDef;
  readonly itemCount?: number;
  /** Things to know when `ok`: for example a dimension that followed other items is saved as fixed measurements. */
  readonly notices?: readonly string[];
  /** In plain words, when `ok` is false: nothing was captured. */
  readonly message?: string;
  /** The drawn items a reusable detail cannot carry yet, when `ok` is false. */
  readonly unsupported?: readonly { readonly itemId: string; readonly shape: string; readonly message: string }[];
}

export interface DetailAssemblyPreviewResult {
  /** The detail as an SVG picture (paper millimetres), drawn by the renderer sheets and PDFs use. */
  readonly svg: string;
  readonly widthMm: number;
  readonly heightMm: number;
}

export type SheetContentEntryKind = "spec_sheet" | "standard_legend" | "detail_assembly";

export interface SheetContentLibraryFilter {
  readonly kind?: SheetContentEntryKind;
  readonly discipline?: string;
  readonly search?: string;
}

export interface SheetContentLibrarySummary {
  readonly kind: SheetContentEntryKind;
  readonly id: string;
  readonly name: string;
  readonly discipline: string;
  readonly subtitle: string;
  readonly assemblyId?: string;
}

const DIAGRAM_HINTS_OPTIONS = new Set<string>(Object.keys(diagramHintsSchema.shape));

const LIVE_DIAGRAM_OPTIONS = knownOptionKeys<LiveDiagramSpec>({
  name: true,
  kind: true,
  hints: true,
  id: true,
  compact: true,
  maxWidthMm: true,
  sheetIndex: true,
  sheetCount: true,
  sheetNumbers: true,
});

const SET_DIAGRAM_OPTIONS = knownOptionKeys<SetDiagramSpec>({
  hints: true,
  name: true,
  discipline: true,
  browserGroup: true,
  sortOrder: true,
});

function validateDiagramHints(hints: DiagramHints | undefined, helper: string): void {
  if (hints !== undefined && hints !== null && typeof hints === "object") {
    assertKnownOptions(hints as Record<string, unknown>, DIAGRAM_HINTS_OPTIONS, `${helper} hints`);
  }
}

function mergeDiagramHints(spec: { readonly hints?: DiagramHints } & DiagramPaginationHints): DiagramHints | undefined {
  const merged: DiagramHints = {
    ...(spec.hints ?? {}),
    ...(spec.compact !== undefined ? { compact: spec.compact } : {}),
    ...(spec.maxWidthMm !== undefined ? { maxWidthMm: spec.maxWidthMm } : {}),
    ...(spec.sheetIndex !== undefined ? { sheetIndex: spec.sheetIndex } : {}),
    ...(spec.sheetCount !== undefined ? { sheetCount: spec.sheetCount } : {}),
    ...(spec.sheetNumbers !== undefined ? { sheetNumbers: [...spec.sheetNumbers] } : {}),
  };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/** A form schedule (a panel's, a switchboard's, a feeder list): the add-on's built-in form, filled from the model. */
export interface FormScheduleSpec {
  /** The form kind the model's add-ons offer ("panel", "switchboard", "feeder"…; `documents.formKinds(ctx)` lists them). */
  readonly kind: string;
  /** The view's name. Absent: a schedule of one element is named for that element; any other kind uses the kind's label. */
  readonly name?: string;
  /** The element it is the schedule of (a panel), for a kind bound to one (element id string or `{ id }` handle). */
  readonly element?: string | { readonly id: string };
  /** Alias for `element` (element id string or `{ id }` handle). */
  readonly elementId?: string | { readonly id: string };
  /** Demand rules to print by (a load read's `rules.id`); absent: connected load only. */
  readonly rules?: string;
  /** Optional shared sheet table graphics overrides (border, dividers, headerFill, zebraStripe, titleAlign, textSizeMm, maxWidthMm, cellPaddingMm). */
  readonly graphics?: SheetTableGraphics;
  readonly id?: string;
}

function extractElementRefId(ref: string | { readonly id: string } | undefined): string | undefined {
  if (typeof ref === "string") return ref.trim() || undefined;
  if (ref && typeof ref === "object" && typeof ref.id === "string") return ref.id.trim() || undefined;
  return undefined;
}

function resolveFormScheduleElementId(spec: Pick<FormScheduleSpec, "element" | "elementId">): string | undefined {
  return extractElementRefId(spec.element) ?? extractElementRefId(spec.elementId);
}

/** The view name for a new form schedule: the given name, or the add-on's name for that element, made unique against the model's views. */
function formScheduleViewName(model: ModelState, spec: FormScheduleSpec): string {
  const given = spec.name?.trim();
  if (given) return given;
  const resolvedElementId = resolveFormScheduleElementId(spec);
  const equipment = resolvedElementId ? fieldText(model.elements, resolvedElementId, "name").trim() : "";
  const base = (equipment && generatedBoundScheduleName(spec.kind, equipment)) || formScheduleKindLabel(spec.kind);
  const taken = new Set(documentIndex(model).views.map((view) => view.name.trim().toLowerCase()));
  const available = availableViewName(base, taken);
  if (available) return available;
  throw new ScriptRunError(`Every name from "${base}" through "${base} 99" is taken, or the name is too long. Give this schedule a name.`);
}

export interface TagSpec {
  /** The view the tag is drawn in: a plan, a section or elevation, or a locked saved 3D view. */
  readonly view: string;
  /** The element it labels. */
  readonly element: string;
  /** Where the tag's text sits: on plan; in a section, along the cut and up; in a 3D view, in its picture (`documents.pointIn3dView`). */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** In a 3D view: where on the element the leader lands ("center", "top", "bottom" or a model point). Absent: the edge of the drawn body facing the tag. */
  readonly anchor3d?: ModelPoint3 | BodySpot;
  /** What it says; absent: the right text for the element ("auto"). */
  readonly template?: TagSpecOf["template"];
  /** With template "fields": the field paths it prints, one per line ("pipe.size", "pipe.slope", "pipe.carries.dfu"). */
  readonly fields?: readonly string[];
  /** A leader line to the element (default yes). On a section or elevation it ends where the view shows the element. */
  readonly leader?: boolean;
  /** Override the tag style's leader choice for this tag only. */
  readonly leaderOverride?: boolean;
  /** Opaque paper-white background mask behind the tag so crossing lines stay broken and readable. */
  readonly mask?: boolean;
  /** Paper text height in mm. */
  readonly textSizeMm?: number;
  /** Optional named tag style id (e.g. `"tst-mark-clean"`). */
  readonly styleId?: string;
  /** Leader elbow: `"auto"` for a horizontal shoulder, or an explicit plan bend point. */
  readonly elbow?: "auto" | { readonly x: Measure; readonly y: Measure };
  /** Leader attachment position along a hosted run segment (`0..1`), avoiding inline system lettering. */
  readonly anchorT?: number;
  /** Explicit plan attachment point on the host element or rim for the leader dot. */
  readonly anchorPoint?: { readonly x: Measure; readonly y: Measure };
  /** A fixed leader end in the same view coordinates as at. Stays put when the host moves. */
  readonly freeEnd?: { readonly x: Measure; readonly y: Measure };
  /** Append a `"SEE DETAIL X/P-501"` line referencing the element's linked detail view. */
  readonly showDetailRef?: boolean;
  /** Explicit detail view id when `showDetailRef` is enabled and multiple details link to the element. */
  readonly detailViewId?: string;
  readonly id?: string;
}

type CreateTextStyle = Extract<Command, { type: "create_text_style" }>;
type UpdateTextStyle = Extract<Command, { type: "update_text_style" }>;

/** A named model Text Type (font family, paper cap height, bold/italic/uppercase, opaque or transparent background, default roles). */
export type TextStyleSpec = Omit<CreateTextStyle, "type" | "styleId"> & { readonly id?: string };
/** Changes to a model Text Type. Pass `""` for `fontFamily` or `color` to reset to defaults. */
export type TextStyleChanges = Omit<UpdateTextStyle, "type" | "styleId">;

/** Plan-level circuit & control wiring display settings (`ViewProps.circuitGraphics`). */
export interface CircuitGraphicsSettingsSpec {
  /** Positive corner radius in paper mm for chamfered wires. Short runs limit the radius. Pass null to restore automatic rounding. */
  readonly chamferRadiusMm?: number | null;
  readonly style?: "arcs" | "chamfered" | "orthogonal" | "numbers" | "off";
  /** Draw branch power lines or numbers. Use `showCircuits: false, homeRuns: true` to keep arrows without branch lines. */
  readonly showCircuits?: boolean;
  /** Set true to draw solid branch lines to switched lights as well as switch legs. Defaults to false. */
  readonly showSwitchedFixturePower?: boolean;
  /** Defaults to showCircuits if the plan has no explicit home run setting. */
  readonly homeRuns?: boolean;
  /** Curve automatic home runs and center the circuit label above the arrow. Explicitly positioned arrows keep their geometry. */
  readonly curvedHomeRuns?: boolean;
  readonly switchLegs?: boolean;
  readonly switchLegLabels?: boolean;
  readonly allCopies?: boolean;
  readonly hashMarks?: "off" | "hots_neutral" | "hots_neutral_ground";
  readonly hashMarksOn?: "home_runs" | "home_runs_and_switch_legs" | "all_runs";
  readonly typLabelsOnce?: boolean;
}

/** Movable home-run arrow/curve/label offsets in typed length units (relative to the host device so it moves with the device). */
export interface HomeRunSpec {
  /** Re-attach the home run to another member device on the circuit. */
  readonly member?: string;
  /** Offset from the host device's anchor to the arrow tip (e.g. `{ x: units.ft(-4), y: units.ft(1) }`). */
  readonly tipOffset?: { readonly x: Measure; readonly y: Measure };
  /** Optional mid-shaft curve offset from the host device's anchor for a curved home run. */
  readonly bendOffset?: { readonly x: Measure; readonly y: Measure };
  /** Optional offset from the arrow tip to reposition the circuit label independently. */
  readonly labelOffset?: { readonly x: Measure; readonly y: Measure };
}

export interface SpotElevationSpec {
  readonly elementId: string;
  readonly anchor?: "start" | "mid" | "end" | "insertion";
  /** Optional associated dimension. Its head is in drawing coordinates. */
  readonly label?: { readonly view: string; readonly head: { readonly x: Measure; readonly y: Measure }; readonly id?: string };
}

export interface DimensionInViewSpec extends DimensionTextSpec {
  /** The view (plan or detail) it is drawn in. */
  readonly view: string;
  /** The two ends, on plan. */
  readonly from: { readonly x: Measure; readonly y: Measure };
  readonly to: { readonly x: Measure; readonly y: Measure };
  /** Elements the ends follow when they move (each end: an element and where on it), or null for a free end. */
  readonly refs?: DimOf["refs"];
  /**
   * Paper distance. Positive linear offsets go down for horizontal dimensions and left for vertical ones.
   * Aligned dimensions (the default) follow the order of the two ends. Negative offsets reverse the side.
   */
  readonly offset?: Measure;
  readonly kind?: "linear" | "aligned";
  /** Linear only: measure along the page's horizontal or vertical, whichever the line runs (a grid line to a footing's centre or edge, across the grid). Default: horizontal. */
  readonly direction?: "horizontal" | "vertical";
  readonly id?: string;
}

/**
 * A dimension on a locked, orthographic saved 3D view. It prints the true
 * distance in the model between its two ends, never the shortened length the
 * camera makes of it on paper. Give the two ends (`from`, `to`), or `along`
 * for one edge of an element's body.
 */
export interface Dimension3dSpec extends DimensionTextSpec {
  /** The locked saved 3D view it is drawn in. */
  readonly view: string;
  /** The two ends: model points, or points on elements (they then follow the element). */
  readonly from?: Model3dTarget;
  readonly to?: Model3dTarget;
  /** Instead of `from` and `to`: one edge of an element's body, the one on the outline of what the view draws. */
  readonly along?: { readonly element: string; readonly edge: BodyEdge };
  /** Measure only along this model axis (x east, y north, z up) rather than the straight distance. */
  readonly axis?: "x" | "y" | "z";
  /** How far the dimension line sits from the measured points, on paper. Absent: 8 mm, away from the body for `along`. */
  readonly offset?: Measure;
  readonly id?: string;
}

export type DimensionSpec = DimensionInViewSpec | Dimension3dSpec;
type CreateTagStyle = Extract<Command, { type: "create_tag_style" }>;
type UpdateTagStyle = Extract<Command, { type: "update_tag_style" }>;
type CreateTagStyleFields = Omit<CreateTagStyle, "type" | "styleId">;

/**
 * A tag style: either a custom look (`name` + `lines`, box, orientation, appliesTo,
 * arrow) or a starter preset (`preset: "general.space_occupancy"` etc. from
 * `documents.tagStylePresets(ctx)`, with optional overrides such as `name` or `defaultFor`).
 */
export type TagStyleSpec =
  | (CreateTagStyleFields & { readonly preset?: undefined; readonly id?: string })
  | (Partial<CreateTagStyleFields> & { readonly preset: string; readonly id?: string });
/** Changes to a tag style; `arrow: "none"` removes its arrow, `""` clears a prefix or suffix. */
export type TagStyleChanges = Omit<UpdateTagStyle, "type" | "styleId">;
/** One starter tag style preset registered by an active add-on. */
export type TagStylePresetSummary = TagStylePreset;
/** Common tag fields and every field/parameter path a tag style can read in this model. */
export interface TagFieldCatalog {
  readonly common: readonly { readonly name: string; readonly label: string }[];
  readonly available: readonly string[];
}
/** Summary of an existing tag style in the model. */
export interface TagStyleSummary {
  readonly id: string;
  readonly name: string;
  readonly builtIn: boolean;
  readonly lines: readonly string[];
  readonly columns?: readonly string[];
  readonly textSizeMm: number;
  readonly leader: boolean;
  readonly box: CreateTagStyle["box"];
  readonly orientation: CreateTagStyle["orientation"];
  readonly units: CreateTagStyle["units"];
  readonly leaderEnd?: CreateTagStyle["leaderEnd"];
  readonly prefix?: string;
  readonly suffix?: string;
  readonly appliesTo?: CreateTagStyle["appliesTo"];
  readonly defaultFor: NonNullable<CreateTagStyle["defaultFor"]>;
  readonly arrow?: CreateTagStyle["arrow"];
  readonly mask?: boolean;
  readonly textStyleId?: string;
}

function mm(m: Measure, what: string): number {
  if (m.kind !== "length") throw new Error(`${what} is a length; the value given is a ${m.kind}.`);
  refuseExtraUnit(m, what);
  return Math.round(measureIn(m, "mm") * 1000) / 1000;
}

/** A render crop coordinate: a plain number of millimetres or a length (`units.ft(53.5)`). */
export type RenderCoord = number | Measure;
/** A render crop box: `{ min: { x, y }, max: { x, y } }`, each a number of millimetres or a length; `z` only for `modelRegion`. */
export interface RenderBox {
  readonly min: { readonly x: RenderCoord; readonly y: RenderCoord; readonly z?: RenderCoord };
  readonly max: { readonly x: RenderCoord; readonly y: RenderCoord; readonly z?: RenderCoord };
}

function renderCoord(v: RenderCoord | undefined, what: string): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (v && typeof v === "object" && "kind" in v) return mm(v, what);
  throw new ScriptRunError(`${what} must be a number of millimetres or a length (units.ft(53.5)); got ${JSON.stringify(v)}.`);
}

/** A picture's size options as the host takes them. */
export function renderSize(opts: Pick<ScriptRenderRequest, "dpi" | "maxPx" | "longEdgePx">): Pick<ScriptRenderRequest, "dpi" | "maxPx" | "longEdgePx"> {
  if (opts.dpi !== undefined && opts.longEdgePx !== undefined) throw new ScriptRunError(RENDER_ONE_SIZE);
  return {
    ...(opts.dpi !== undefined ? { dpi: opts.dpi } : {}),
    ...(opts.maxPx !== undefined ? { maxPx: opts.maxPx } : {}),
    ...(opts.longEdgePx !== undefined ? { longEdgePx: opts.longEdgePx } : {}),
  };
}

function renderBox(box: RenderBox, what: string, withZ: boolean) {
  if (!box || typeof box !== "object" || !box.min || !box.max) throw new ScriptRunError(`${what} is { min: { x, y }, max: { x, y } }.`);
  const point = (p: RenderBox["min"], end: string) => ({
    x: renderCoord(p.x, `${what}.${end}.x`),
    y: renderCoord(p.y, `${what}.${end}.y`),
    ...(withZ && p.z !== undefined ? { z: renderCoord(p.z, `${what}.${end}.z`) } : {}),
  });
  return { min: point(box.min, "min"), max: point(box.max, "max") };
}

/** A 3D point in model space, typed lengths (`x` east, `y` plan north, `z` up from project zero). */
export interface Point3Spec {
  readonly x: Measure;
  readonly y: Measure;
  readonly z: Measure;
}

/** Named vantage directions for a 3D view (`south_west`, `south_east`, `north_west`, `north_east`, `south`, `north`, `east`, `west`, `top`). */
export type LookFrom3d = LookFrom;

/** Camera settings for a saved 3D view: named vantage or explicit eye/target, lens angle (`fovDeg`, 5–120°), orthographic framing height, and projection. */
export interface Camera3dSpec {
  /** Named vantage looking at the view's 3D crop box (alternative to `eye` + `target`). */
  readonly lookFrom?: LookFrom3d;
  readonly eye?: Point3Spec;
  readonly target?: Point3Spec;
  /** Up direction (unitless vector; default `{ x: 0, y: 0, z: 1 }`). */
  readonly up?: { readonly x: number; readonly y: number; readonly z: number };
  /** Perspective vertical field of view, degrees (5–120). */
  readonly fovDeg?: number;
  /** Orthographic visible vertical span at the target (typed length). */
  readonly orthoHeight?: Measure;
  /** Projection for live 3D viewing (`"perspective"` or `"orthographic"`). */
  readonly projection?: ViewProjection;
}

/** One ground, design-grade, or hydraulic grade curve on a station-elevation profile view. */
export interface ProfileSeriesInput {
  readonly id: string;
  readonly label: string;
  readonly points: readonly { readonly station: Measure; readonly elevation: Measure }[];
  readonly style?: "solid" | "dashed" | "halftone";
  readonly pen?: ProfileSeries["pen"];
}

/** One structure/node shaft on a station-elevation profile view with rim and optional multi-port inverts. */
export interface ProfileStructureInput {
  readonly id: string;
  readonly label: string;
  readonly station: Measure;
  readonly top: Measure;
  readonly bottom: Measure;
  readonly width?: Measure;
  readonly inverts?: readonly { readonly label: string; readonly elevation: Measure }[];
}

/** One sloped gravity or pressure run segment on a station-elevation profile view. */
export interface ProfileRunInput {
  readonly id: string;
  readonly label?: string;
  readonly startStation: Measure;
  readonly startInvert: Measure;
  readonly endStation: Measure;
  readonly endInvert: Measure;
  readonly diameter: Measure;
  readonly slopeLabel?: string;
}

/** One projected utility crossing ellipse on a station-elevation profile view. */
export interface ProfileCrossingInput {
  readonly id: string;
  readonly label: string;
  readonly station: Measure;
  readonly elevation: Measure;
  readonly diameter: Measure;
}

/** One tabular station data band along the bottom of a profile view. */
export interface ProfileBandInput {
  readonly label: string;
  /** Use elevation for levels that follow project units, text for literal labels. */
  readonly values: readonly (
    | { readonly station: Measure; readonly text: string; readonly elevation?: never }
    | { readonly station: Measure; readonly elevation: Measure; readonly text?: never }
  )[];
}

/** Station-elevation profile view specification with independent horizontal and vertical scales (e.g. `1" = 50' H, 1" = 5' V` -> `horizontalScale: 600, verticalScale: 60`). */
export interface ProfileViewInputSpec {
  readonly name: string;
  readonly horizontalScale: number;
  readonly verticalScale: number;
  readonly startStation: Measure;
  readonly endStation: Measure;
  readonly minElevation: Measure;
  readonly maxElevation: Measure;
  readonly stationMajorStep?: Measure;
  readonly elevationMajorStep?: Measure;
  readonly stationStyle?: "us_feet" | "metric";
  readonly alignmentId?: string;
  readonly series?: readonly ProfileSeriesInput[];
  readonly structures?: readonly ProfileStructureInput[];
  readonly runs?: readonly ProfileRunInput[];
  readonly crossings?: readonly ProfileCrossingInput[];
  readonly bands?: readonly ProfileBandInput[];
  readonly discipline?: ViewProps["discipline"];
  readonly id?: string;
}

/** A 3D crop box in model coordinates: two opposite corners, or a centre with half sizes and a turn about its middle. Both are stored as the one box the 3D editor shows. */
export type CropBox3dSpec =
  | { readonly min: Point3Spec; readonly max: Point3Spec }
  | { readonly center: Point3Spec; readonly halfSize: Point3Spec; readonly rotationDeg?: number };

/** What `documents.setCrop3d` changes on a saved 3D view. */
export interface Crop3dSpec {
  /** The exact box. */
  readonly cropBox?: CropBox3dSpec;
  /** Fit the box to these element ids, grown out to nearby levels and grid lines. */
  readonly fitElements?: readonly string[];
  /** Fit the box to this region, grown out to nearby levels and grid lines. */
  readonly fitRegion?: { readonly min: Point3Spec; readonly max: Point3Spec };
  /** Set the box back to the whole model. */
  readonly fitModel?: true;
  /** Crop on/off. */
  readonly cropView?: boolean;
  /** Show the box while editing. */
  readonly showCropBox?: boolean;
}

/** A saved 3D view with optional camera (`fovDeg`, `lookFrom`, `eye`/`target`), projection, and 3D crop box. */
export interface View3dSpec extends Camera3dSpec {
  /** A project image and its original Walk position. This supplies the camera. */
  readonly walkPhoto?: NonNullable<ViewProps["walkPhoto"]>;
  /** Per-link display keyed by link or model ID. Explicit category visibility includes that category overhead in printed 3D views. */
  readonly references?: Extract<Command, { type: "create_3d_view" }>["references"];
  readonly name: string;
  /** Fit the 3D crop box to these element ids (a slab counts down its thickness), grown out to nearby levels and grid lines. The camera (`lookFrom`, default south-west) aims at the fitted box. With no `fitElements`, `fitRegion` or `cropBox`, the box is the whole model, from a foot under its deepest body (or under its lowest level) to a storey above its top level. */
  readonly fitElements?: readonly string[];
  /** Fit the 3D crop box to this typed 3D region, grown out to nearby levels and grid lines. For exact corners give `cropBox: { min, max }`. */
  readonly fitRegion?: { readonly min: Point3Spec; readonly max: Point3Spec };
  /** The exact 3D crop box, in model coordinates. */
  readonly cropBox?: CropBox3dSpec;
  /** Crop on/off (default on). */
  readonly cropView?: boolean;
  /** Show the 3D crop box while editing (default on). */
  readonly showCropBox?: boolean;
  readonly id?: string;
}

function point3Mm(pt: Point3Spec, what: string): { readonly x: number; readonly y: number; readonly z: number } {
  return { x: mm(pt.x, `${what} x`), y: mm(pt.y, `${what} y`), z: mm(pt.z, `${what} z`) };
}

function validFovDeg(fovDeg: number): number {
  if (!Number.isFinite(fovDeg) || fovDeg < 5 || fovDeg > 120) {
    throw new ScriptRunError(`Field of view (${fovDeg}°) must be between 5° and 120°.`);
  }
  return fovDeg;
}

function regionAabb(region: { readonly min: Point3Spec; readonly max: Point3Spec }): Aabb3 {
  const a = point3Mm(region.min, "3D region min");
  const b = point3Mm(region.max, "3D region max");
  return {
    min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: Math.min(a.z, b.z) },
    max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: Math.max(a.z, b.z) },
  };
}

function cropBox3dMm(given: CropBox3dSpec, what: string): CropBox3d {
  if ("min" in given || "max" in given) {
    assertKnownOptions(given as CropBox3dCorners, CROP_BOX_3D_CORNER_OPTIONS, what);
    const { min, max } = given as CropBox3dCorners;
    if (!min || !max) throw new ScriptRunError(`${what} needs both corners, { min, max }.`);
    return boxFromAabb(regionAabb({ min, max }));
  }
  assertKnownOptions(given, CROP_BOX_3D_OPTIONS, what);
  return normalizeBox({
    center: point3Mm(given.center, "3D crop box center"),
    halfSize: point3Mm(given.halfSize, "3D crop box half-size"),
    rotationDeg: given.rotationDeg ?? 0,
  });
}

function cropBoxForCreate(model: ModelState, spec: Pick<View3dSpec, "cropBox" | "fitElements" | "fitRegion">): { readonly box: CropBox3d; readonly cropBox?: CropBox3d; readonly fit?: { readonly elementIds?: readonly string[]; readonly region?: Aabb3 } } {
  const fitElements = spec.fitElements && spec.fitElements.length > 0 ? [...spec.fitElements] : undefined;
  const fitRegion = spec.fitRegion ? regionAabb(spec.fitRegion) : undefined;
  const given = spec.cropBox;
  if (given && (fitElements || fitRegion)) throw new ScriptRunError("Give either cropBox or fitElements/fitRegion, not both.");
  if (given) {
    const cropBox = cropBox3dMm(given, "documents.view3d.cropBox");
    return { box: cropBox, cropBox };
  }
  if (fitElements || fitRegion) {
    const fromElements = fitElements ? elementsAabb(model, fitElements) : null;
    if (fitElements && !fromElements && !fitRegion) throw new ScriptRunError("None of those elements is in what the script reads, or none has a size to fit the 3D view to.");
    const parts = [fromElements, fitRegion ?? null].filter((x): x is Aabb3 => x !== null);
    const merged: Aabb3 = {
      min: { x: Math.min(...parts.map((b) => b.min.x)), y: Math.min(...parts.map((b) => b.min.y)), z: Math.min(...parts.map((b) => b.min.z)) },
      max: { x: Math.max(...parts.map((b) => b.max.x)), y: Math.max(...parts.map((b) => b.max.y)), z: Math.max(...parts.map((b) => b.max.z)) },
    };
    return { box: boxForRegion(model, merged), fit: { ...(fitElements ? { elementIds: fitElements } : {}), ...(fitRegion ? { region: fitRegion } : {}) } };
  }
  return { box: boxAroundAabb(modelAabb(model), workingAngleOf(model)) };
}

function cameraFromSpec(base: View3dCamera, spec: Camera3dSpec, fallbackFovDeg = base.fovDeg): View3dCamera {
  return {
    eye: spec.eye ? point3Mm(spec.eye, "Camera eye") : base.eye,
    target: spec.target ? point3Mm(spec.target, "Camera target") : base.target,
    up: spec.up ?? base.up,
    fovDeg: spec.fovDeg !== undefined ? validFovDeg(spec.fovDeg) : fallbackFovDeg,
    orthoHeightMm: spec.orthoHeight !== undefined ? mm(spec.orthoHeight, "Orthographic view height") : base.orthoHeightMm,
  };
}

/** Length input for title block authoring: either a typed `Measure` (e.g. `units.in(36)`) or plain millimetres. */
export type TitleBlockLength = Measure | number;

export interface TitleBlockGraphicLineSpec {
  readonly x1: TitleBlockLength;
  readonly y1: TitleBlockLength;
  readonly x2: TitleBlockLength;
  readonly y2: TitleBlockLength;
  readonly weightMm?: number;
  readonly color?: string;
  readonly dashed?: boolean;
}

export interface TitleBlockGraphicRectSpec {
  readonly x: TitleBlockLength;
  readonly y: TitleBlockLength;
  readonly width: TitleBlockLength;
  readonly height: TitleBlockLength;
  readonly fill?: string;
  readonly stroke?: string;
  readonly weightMm?: number;
}

export interface TitleBlockGraphicPolygonSpec {
  readonly points: readonly { readonly x: TitleBlockLength; readonly y: TitleBlockLength }[];
  readonly fill?: string;
  readonly stroke?: string;
  readonly weightMm?: number;
}

export interface TitleBlockGraphicTextSpec {
  readonly text?: string;
  readonly field?: string;
  readonly template?: string;
  readonly x: TitleBlockLength;
  readonly y: TitleBlockLength;
  readonly capMm?: number;
  readonly cap?: TitleBlockLength;
  readonly anchor?: "start" | "middle" | "end";
  readonly font?: "display" | "displayBold" | "body";
  readonly color?: string;
  readonly bold?: boolean;
  readonly maxWidthMm?: number;
  readonly maxWidth?: TitleBlockLength;
  readonly uppercase?: boolean;
}

/**
 * A picture in a title block graphic panel (a logo): its top-left corner in mm from the panel's
 * top-left `(0, 0)` (y down), and a `width` and/or `height`. Give one and the other follows the
 * picture's shape; give both and it fits inside that box from its top-left (`keepAspect: false`
 * stretches it to the box). `uri` is a `data:image/png;base64,…` or `data:image/jpeg;base64,…`
 * URI of at most 64,000 characters (about 47 KB): the title block is copied onto every sheet
 * that uses it. It prints under the panel's linework, cut to the panel.
 */
export interface TitleBlockGraphicImageSpec {
  readonly uri: string;
  readonly x: TitleBlockLength;
  readonly y: TitleBlockLength;
  readonly width?: TitleBlockLength;
  readonly height?: TitleBlockLength;
  readonly keepAspect?: boolean;
  readonly name?: string;
}

export interface TitleBlockGraphicSlotSpec {
  /** Replace the default text and rules for one sheet discipline (paper mm). */
  readonly variants?: TitleBlockGraphicSlot["variants"];
  readonly kind: "graphic";
  readonly height?: TitleBlockLength;
  readonly heightMm?: number;
  readonly width?: TitleBlockLength;
  readonly widthMm?: number;
  readonly label?: string;
  readonly lines?: readonly TitleBlockGraphicLineSpec[];
  readonly rects?: readonly TitleBlockGraphicRectSpec[];
  readonly polygons?: readonly TitleBlockGraphicPolygonSpec[];
  readonly texts?: readonly TitleBlockGraphicTextSpec[];
  /** Pictures (PNG or JPEG logos), at most 4 a panel. */
  readonly images?: readonly TitleBlockGraphicImageSpec[];
}

export type TitleBlockSlotSpec = Exclude<TitleBlockSlot, { readonly kind: "graphic" }> | TitleBlockGraphicSlotSpec;

export interface TitleBlockDefinitionSpec {
  readonly projectFields?: TitleBlockDefinition["projectFields"];
  readonly borderStyles?: TitleBlockDefinition["borderStyles"];
  readonly alignmentGuides?: TitleBlockDefinition["alignmentGuides"];
  readonly paperName?: string;
  readonly paper?: { readonly width: TitleBlockLength; readonly height: TitleBlockLength };
  readonly paperMm?: { readonly x: number; readonly y: number };
  readonly margins?: {
    readonly top?: TitleBlockLength;
    readonly right?: TitleBlockLength;
    readonly bottom?: TitleBlockLength;
    readonly left?: TitleBlockLength;
  };
  readonly marginsMm?: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };
  readonly orientation?: TitleBlockOrientation;
  readonly stripWidth?: TitleBlockLength;
  readonly stripWidthMm?: number;
  readonly stripHeight?: TitleBlockLength;
  readonly stripHeightMm?: number;
  readonly colors?: Partial<TitleBlockDefinition["colors"]>;
  readonly fonts?: Partial<TitleBlockDefinition["fonts"]>;
  readonly lines?: Partial<TitleBlockDefinition["lines"]>;
  readonly slots: readonly TitleBlockSlotSpec[];
}

function lengthMm(v: TitleBlockLength, what: string): number {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`${what} must be a finite number in millimetres.`);
    return Math.round(v * 1000) / 1000;
  }
  return mm(v, what);
}

const DEFAULT_TITLE_BLOCK_FONTS: TitleBlockDefinition["fonts"] = {
  display: { family: "Liberation Sans", weight: 700, file: "/mutinybim/fonts/LiberationSans-Bold.ttf", capHeight: 0.716 },
  displayBold: { family: "Liberation Sans", weight: 700, file: "/mutinybim/fonts/LiberationSans-Bold.ttf", capHeight: 0.716 },
  body: { family: "Liberation Sans", weight: 400, file: "/mutinybim/fonts/LiberationSans-Regular.ttf", capHeight: 0.716 },
};

const DEFAULT_TITLE_BLOCK_COLORS: TitleBlockDefinition["colors"] = {
  ink: "#1C1E1B",
  label: "#5B6157",
  accent: "#9DB01C",
  tint: "#F4F7E1",
};

const DEFAULT_TITLE_BLOCK_LINES: TitleBlockDefinition["lines"] = {
  borderMm: 0.7,
  dividerMm: 0.35,
  ruleMm: 0.18,
  accentRuleMm: 0.7,
};

/**
 * A picture's printed size, mm, from a width and/or height: one given, the other follows the
 * picture's shape; both given, it fits inside that box (`keepAspect`) or stretches to it.
 */
function pictureFrameMm(
  picture: { readonly widthPx: number; readonly heightPx: number },
  width: number | undefined,
  height: number | undefined,
  keepAspect: boolean,
  what: string,
  units?: UnitSystem,
): { readonly width: number; readonly height: number } {
  const round = (v: number) => Math.round(v * 100) / 100;
  for (const [v, name] of [[width, "width"], [height, "height"]] as const) {
    if (v !== undefined && !(v >= 1)) throw new ScriptRunError(`${what}: the ${name} must be at least ${fineLengthText(1, units)}; it is ${Number.isFinite(v) ? fineLengthText(v, units) : String(v)}.`);
  }
  const aspect = picture.heightPx / picture.widthPx;
  if (width === undefined) {
    if (height === undefined) throw new ScriptRunError(`${what}: give the printed width or height (e.g. width: units.mm(40)); the other follows the picture's shape.`);
    return { width: round(height / aspect), height: round(height) };
  }
  if (height === undefined) return { width: round(width), height: round(width * aspect) };
  if (!keepAspect) return { width: round(width), height: round(height) };
  const k = Math.min(width / picture.widthPx, height / picture.heightPx);
  return { width: round(picture.widthPx * k), height: round(picture.heightPx * k) };
}

/**
 * Font faces this MutinyBIM serves for title blocks, ready for `fonts` in a title block definition
 * (`documents.titleBlockFonts`). A title block can only print a face the host serves; MutinyBIM
 * does not take font uploads. All are under the SIL Open Font License 1.1.
 */
export interface TitleBlockFontFace {
  readonly family: string;
  readonly weight: number;
  readonly file: string;
  readonly capHeight: number;
}

export const TITLE_BLOCK_FONT_FACES: readonly TitleBlockFontFace[] = [
  { family: "Liberation Sans", weight: 400, file: "/mutinybim/fonts/LiberationSans-Regular.ttf", capHeight: 0.716 },
  { family: "Liberation Sans", weight: 700, file: "/mutinybim/fonts/LiberationSans-Bold.ttf", capHeight: 0.716 },
  { family: "Jost", weight: 500, file: "/mutinybim/firm/permitzip/fonts/Jost-Medium.ttf", capHeight: 0.7 },
  { family: "Jost", weight: 700, file: "/mutinybim/firm/permitzip/fonts/Jost-Bold.ttf", capHeight: 0.7 },
  { family: "Questrial", weight: 400, file: "/mutinybim/firm/permitzip/fonts/Questrial-Regular.ttf", capHeight: 0.662 },
];

function buildTitleBlockDefinition(spec: TitleBlockDefinitionSpec): TitleBlockDefinition {
  const orientation: TitleBlockOrientation = spec.orientation ?? "right";
  const paperMm = spec.paper
    ? { x: lengthMm(spec.paper.width, "Title block paper width"), y: lengthMm(spec.paper.height, "Title block paper height") }
    : spec.paperMm ?? { x: 914.4, y: 609.6 };
  const marginsMm = spec.margins
    ? {
        top: spec.margins.top !== undefined ? lengthMm(spec.margins.top, "Title block top margin") : 12.7,
        right: spec.margins.right !== undefined ? lengthMm(spec.margins.right, "Title block right margin") : 12.7,
        bottom: spec.margins.bottom !== undefined ? lengthMm(spec.margins.bottom, "Title block bottom margin") : 12.7,
        left: spec.margins.left !== undefined ? lengthMm(spec.margins.left, "Title block left margin") : 38.1,
      }
    : spec.marginsMm ?? { top: 12.7, right: 12.7, bottom: 12.7, left: 38.1 };
  const stripWidthMm = spec.stripWidth !== undefined ? lengthMm(spec.stripWidth, "Title block strip width") : spec.stripWidthMm;
  const stripHeightMm = spec.stripHeight !== undefined ? lengthMm(spec.stripHeight, "Title block strip height") : spec.stripHeightMm;
  const slots: TitleBlockSlot[] = spec.slots.map((slot, idx) => {
    if (slot.kind !== "graphic") return slot;
    const h = slot.height !== undefined ? lengthMm(slot.height, `slots[${idx}].height`) : slot.heightMm;
    const w = slot.width !== undefined ? lengthMm(slot.width, `slots[${idx}].width`) : slot.widthMm;
    const out: TitleBlockGraphicSlot = {
      kind: "graphic",
      ...(h !== undefined ? { heightMm: h } : {}),
      ...(w !== undefined ? { widthMm: w } : {}),
      ...(slot.variants ? { variants: slot.variants } : {}),
      ...(slot.label !== undefined ? { label: slot.label } : {}),
      ...(slot.lines
        ? {
            lines: slot.lines.map((l, j): TitleBlockGraphicLine => ({
              x1: lengthMm(l.x1, `slots[${idx}].lines[${j}].x1`),
              y1: lengthMm(l.y1, `slots[${idx}].lines[${j}].y1`),
              x2: lengthMm(l.x2, `slots[${idx}].lines[${j}].x2`),
              y2: lengthMm(l.y2, `slots[${idx}].lines[${j}].y2`),
              ...(l.weightMm !== undefined ? { weightMm: l.weightMm } : {}),
              ...(l.color !== undefined ? { color: l.color } : {}),
              ...(l.dashed !== undefined ? { dashed: l.dashed } : {}),
            })),
          }
        : {}),
      ...(slot.rects
        ? {
            rects: slot.rects.map((r, j): TitleBlockGraphicRect => ({
              x: lengthMm(r.x, `slots[${idx}].rects[${j}].x`),
              y: lengthMm(r.y, `slots[${idx}].rects[${j}].y`),
              width: lengthMm(r.width, `slots[${idx}].rects[${j}].width`),
              height: lengthMm(r.height, `slots[${idx}].rects[${j}].height`),
              ...(r.fill !== undefined ? { fill: r.fill } : {}),
              ...(r.stroke !== undefined ? { stroke: r.stroke } : {}),
              ...(r.weightMm !== undefined ? { weightMm: r.weightMm } : {}),
            })),
          }
        : {}),
      ...(slot.polygons
        ? {
            polygons: slot.polygons.map((p, j): TitleBlockGraphicPolygon => ({
              points: p.points.map((pt, k) => ({
                x: lengthMm(pt.x, `slots[${idx}].polygons[${j}].points[${k}].x`),
                y: lengthMm(pt.y, `slots[${idx}].polygons[${j}].points[${k}].y`),
              })),
              ...(p.fill !== undefined ? { fill: p.fill } : {}),
              ...(p.stroke !== undefined ? { stroke: p.stroke } : {}),
              ...(p.weightMm !== undefined ? { weightMm: p.weightMm } : {}),
            })),
          }
        : {}),
      ...(slot.texts
        ? {
            texts: slot.texts.map((t, j): TitleBlockGraphicText => ({
              ...(t.text !== undefined ? { text: t.text } : {}),
              ...(t.field !== undefined ? { field: t.field } : {}),
              ...(t.template !== undefined ? { template: t.template } : {}),
              x: lengthMm(t.x, `slots[${idx}].texts[${j}].x`),
              y: lengthMm(t.y, `slots[${idx}].texts[${j}].y`),
              capMm: t.cap !== undefined ? lengthMm(t.cap, `slots[${idx}].texts[${j}].cap`) : (t.capMm ?? 3),
              ...(t.anchor !== undefined ? { anchor: t.anchor } : {}),
              ...(t.font !== undefined ? { font: t.font } : {}),
              ...(t.color !== undefined ? { color: t.color } : {}),
              ...(t.bold !== undefined ? { bold: t.bold } : {}),
              ...(t.maxWidth !== undefined
                ? { maxWidthMm: lengthMm(t.maxWidth, `slots[${idx}].texts[${j}].maxWidth`) }
                : t.maxWidthMm !== undefined
                  ? { maxWidthMm: t.maxWidthMm }
                  : {}),
              ...(t.uppercase !== undefined ? { uppercase: t.uppercase } : {}),
            })),
          }
        : {}),
      ...(slot.images
        ? {
            images: slot.images.map((im, j): TitleBlockGraphicImage => {
              const what = `slots[${idx}].images[${j}]`;
              const read = readInlinePicture(im.uri, TITLE_BLOCK_IMAGE_MAX_URI_CHARS);
              if ("problem" in read) throw new ScriptRunError(`Title block ${what}: ${read.problem}`);
              const size = pictureFrameMm(read, im.width !== undefined ? lengthMm(im.width, `${what}.width`) : undefined, im.height !== undefined ? lengthMm(im.height, `${what}.height`) : undefined, im.keepAspect ?? true, `Title block ${what}`);
              return {
                x: lengthMm(im.x, `${what}.x`),
                y: lengthMm(im.y, `${what}.y`),
                width: size.width,
                height: size.height,
                uri: im.uri,
                ...(im.name !== undefined ? { name: im.name } : {}),
              };
            }),
          }
        : {}),
    };
    return out;
  });
  const colors = {
    ink: spec.colors?.ink ?? DEFAULT_TITLE_BLOCK_COLORS.ink,
    label: spec.colors?.label ?? DEFAULT_TITLE_BLOCK_COLORS.label,
    accent: spec.colors?.accent ?? DEFAULT_TITLE_BLOCK_COLORS.accent,
    ...(spec.colors && "tint" in spec.colors ? (spec.colors.tint ? { tint: spec.colors.tint } : {}) : DEFAULT_TITLE_BLOCK_COLORS.tint ? { tint: DEFAULT_TITLE_BLOCK_COLORS.tint } : {}),
  };
  const fonts = {
    display: spec.fonts?.display ?? DEFAULT_TITLE_BLOCK_FONTS.display,
    displayBold: spec.fonts?.displayBold ?? DEFAULT_TITLE_BLOCK_FONTS.displayBold,
    body: spec.fonts?.body ?? DEFAULT_TITLE_BLOCK_FONTS.body,
  };
  const lines = {
    borderMm: spec.lines?.borderMm ?? DEFAULT_TITLE_BLOCK_LINES.borderMm,
    dividerMm: spec.lines?.dividerMm ?? DEFAULT_TITLE_BLOCK_LINES.dividerMm,
    ruleMm: spec.lines?.ruleMm ?? DEFAULT_TITLE_BLOCK_LINES.ruleMm,
    ...(spec.lines && "accentRuleMm" in spec.lines
      ? spec.lines.accentRuleMm !== undefined
        ? { accentRuleMm: spec.lines.accentRuleMm }
        : {}
      : DEFAULT_TITLE_BLOCK_LINES.accentRuleMm !== undefined
        ? { accentRuleMm: DEFAULT_TITLE_BLOCK_LINES.accentRuleMm }
        : {}),
  };
  return titleBlockDefinitionSchema.parse({
    schema: 1,
    ...(spec.projectFields ? { projectFields: spec.projectFields } : {}),
    ...(spec.borderStyles ? { borderStyles: spec.borderStyles } : {}),
    ...(spec.alignmentGuides ? { alignmentGuides: spec.alignmentGuides } : {}),
    paperName: spec.paperName ?? "ARCH D",
    paperMm,
    marginsMm,
    ...(spec.orientation ? { orientation: spec.orientation } : {}),
    ...(orientation === "bottom"
      ? { stripHeightMm: stripHeightMm ?? 63.5, ...(stripWidthMm !== undefined ? { stripWidthMm } : {}) }
      : { stripWidthMm: stripWidthMm ?? 88.9, ...(stripHeightMm !== undefined ? { stripHeightMm } : {}) }),
    colors,
    fonts,
    lines,
    slots,
  });
}

function normalizeSheetTitleBlockRow(input: TitleBlockRow | TitleBlockDefinition): TitleBlockRow {
  if ("definition" in input) {
    return titleBlockRowSchema.parse(input);
  }
  const definition = titleBlockDefinitionSchema.parse(input);
  const slug =
    definition.paperName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "custom";
  return titleBlockRowSchema.parse({
    // Competing sheet edits compare id@revision. Different graphics can share a paper name.
    id: `script:title_block:${slug}:${sha256HexOf(canonicalJson(definition))}`,
    revision: 1,
    name: `${definition.paperName} Title Block`,
    definition,
  });
}

/** A change to a sheet. Omit a field to leave it. `null` clears titleBlockRow, discipline, browser group, or sort order. */
export interface SetSheetSpec {
  /** Renumber explicit sheet citations in editable part text (default true, requires reads.all). */
  readonly coordinateCitations?: boolean;
  readonly showAlignmentGuides?: boolean;
  readonly number?: string;
  readonly name?: string;
  readonly titleBlock?: SheetSpec["titleBlock"];
  /** Custom graphic or firm library title block (`TitleBlockDefinition` or `TitleBlockRow`), or `null` to revert to the built-in title block. */
  readonly titleBlockRow?: TitleBlockRow | TitleBlockDefinition | null;
  /** Title block fields by name; long values fit their slots as `SheetSpec.fields` describes. */
  readonly fields?: SheetSpec["fields"];
  /** Targeted find-and-replace on existing title-block fields without replacing them whole. */
  readonly fieldReplace?: Readonly<Record<string, readonly TextReplaceOp[]>>;
  /** Full replacement revision table. */
  readonly revisions?: readonly { readonly number: string; readonly date: string; readonly description: string }[];
  /** Targeted keyed patch on the sheet's revision table (mutually exclusive with `revisions`). */
  readonly revisionPatch?: {
    readonly upsert?: readonly { readonly number: string; readonly date: string; readonly description: string }[];
    readonly remove?: readonly string[];
    readonly replace?: readonly { readonly number: string; readonly replace: readonly TextReplaceOp[] }[];
  };
  /** Set the discipline id (`"structure"`, `"mechanical"`, …; a new value must be one this model may store), or null to clear it. */
  readonly discipline?: string | null;
  /** Set the browser group, or null to clear it so the discipline names the heading. */
  readonly group?: string | null;
  /** Set the independent numbering scope (allows separate packages to reuse printed sheet numbers while keeping unique IDs), or null to move the sheet back to the default unscoped namespace. Independent of display `group`. */
  readonly numberingScope?: string | null;
  /** Set the sort position, or null to clear it. */
  readonly sortOrder?: number | null;
}

export interface SheetSpec {
  readonly showAlignmentGuides?: boolean;
  /** The sheet number people read ("M-101"). */
  readonly number: string;
  readonly name: string;
  readonly titleBlock?: CreateSheet["titleBlock"];
  /** Custom graphic or firm library title block (`TitleBlockDefinition` or `TitleBlockRow`). */
  readonly titleBlockRow?: TitleBlockRow | TitleBlockDefinition;
  /**
   * Title block fields by name (`project_name`, `drawn_by`, `checked_by`, a custom key…). A value longer than its
   * title block slot fits it: it wraps at word boundaries where the slot has room for another line (the project
   * name and sheet title), then shrinks to no less than 1.8 mm text. The SVG and the PDF print the same lines at the
   * same size. A value that still does not fit prints cut short with "…", and `documents.proofSheet` reports it as
   * `title_block_overflow`. The sheet's `name` (its printed title) fits the same way.
   * `page_order: "3"` binds the sheet as page 3 of the set, whatever its number: the sheet browser, the print dialogs
   * and the printed set list those sheets first, by page, then the rest by number.
   */
  readonly fields?: CreateSheet["fields"];
  /** Discipline id for sidebar grouping (`"architecture"`, `"structure"`, `"mechanical"`, `"electrical"`, `"plumbing"`, `"civil"`, `"general"`, …): the same ids a view takes, and an id this model doesn't know is refused with the closest ones (`"structural"` → `"structure"`). */
  readonly discipline?: string;
  /** Optional custom folder/group label in the Views & Sheets panel (overrides the discipline heading). Independent of `numberingScope`. */
  readonly group?: string;
  /** Optional independent numbering scope (e.g. a package or sub-project name) so separate packages can share printed numbers like `"X1"` while keeping unique IDs. Absent: default legacy unscoped namespace. Independent of display `group`. */
  readonly numberingScope?: string;
  /** Explicit numeric sort position within the sheet set (lower first; ties sort naturally by sheet number). */
  readonly sortOrder?: number;
  readonly id?: string;
}

type PatchCategoryOverride = NonNullable<ViewProps["categoryOverrides"]>[string];

/** Per-category or per-service visibility/graphics override in a view (e.g. `"pipe"`, `"service:sanitary"`, `"duct"`). */
export interface CategoryOverrideSpec extends Omit<PatchCategoryOverride, "singleLineBelowMm"> {
  /** Runs narrower than this nominal width draw single-line; runs at or above draw double-line (e.g. `units.in(4)`). */
  readonly singleLineBelow?: Measure;
}

export interface ProofSheetSpec {
  /** The project name the title block prints (default ""). */
  readonly projectName?: string;
  /** Only the label checks (collisions and tight pairs). */
  readonly labelsOnly?: boolean;
  /** Select details before applying the cap. Counts and totalFindings still cover every check run. */
  readonly kinds?: readonly SheetProofKind[];
  /** Findings to return, 1 to 500 (default 50); `counts` always covers all of them. */
  readonly maxFindings?: number;
}

/** `documents.tagAudit`'s input (#2149). */
export interface TagAuditSpec {
  /** The schedule, or schedules, whose rows should be tagged: id or name, such as "Door Schedule". */
  readonly schedule?: string | readonly string[];
  /** Or the category, or categories, to audit directly: a category name or class id, such as "doors", "arch.door", or ["doors", "windows"]. Uses placed schedules of that category when present, else audits all live elements of that category directly. */
  readonly category?: string | readonly string[];
  /** The set to read tags on: sheet ids, numbers or titles. Absent: every sheet. */
  readonly sheets?: readonly string[];
  /** Rows to return, 1 to 2000 (default 500). Every count, and every id list but `rows`, stays complete. */
  readonly maxRows?: number;
}

const CALIBRATE_UNDERLAY_OPTIONS = knownOptionKeys<Omit<Extract<Command, { type: "calibrate_underlay" }>, "type">>({
  underlayId: true, calibration: true, expectedDigest: true, modelAt: true, rotationDeg: true,
});
const REFERENCE_REGION_OPTIONS = knownOptionKeys<Omit<Extract<Command, { type: "calibrate_reference_region" }>, "type">>({
  underlayId: true, regionId: true, name: true, expectedDigest: true, pageSize: true, rect: true, a: true, b: true, distanceMm: true, calibrationY: true, diagonal: true,
});
const RECORD_REFERENCE_MEASUREMENT_OPTIONS = knownOptionKeys<Omit<Extract<Command, { type: "record_reference_measurement" }>, "type">>({
  underlayId: true, measurementId: true, label: true, expectedDigest: true, expectedMmPerUnit: true, expectedMmPerUnitY: true, kind: true, pageSize: true, points: true, outlines: true, deductions: true,
});
const REFERENCE_DUPLICATES_OPTIONS = knownOptionKeys<ReferenceDuplicatesSpec>({
  minOverlapRatio: true, lengthLateralTolerance: true, lengthAngleToleranceDeg: true, planeTolerance: true, observedDigests: true,
});
const DECIDE_REFERENCE_DUPLICATE_OPTIONS = knownOptionKeys<DecideReferenceDuplicateInput>({
  first: true, second: true, decision: true, primary: true, excluded: true, reason: true, decidedBy: true, citation: true, expectedBasisDigest: true,
});
const QUANTITY_HANDOFF_OPTIONS = knownOptionKeys<QuantityHandoffSpec>({
  observedDigests: true, scope: true, allowance: true, duplicateOptions: true,
});

/** Input to `documents.alignReferenceRevision`: align a base reference sheet to a revised sheet using landmark pairs. */
export interface AlignReferenceRevisionSpec {
  /** Base (earlier) linked reference underlay id. */
  readonly baseUnderlayId: string;
  /** Revised (later) linked reference underlay id. */
  readonly revisedUnderlayId: string;
  /** Two or more corresponding landmark pairs (`{ base: { x, y }, revised: { x, y }, label? }`). Affine mode requires >= 3 non-collinear pairs. */
  readonly landmarks: readonly RevisionLandmarkPair[];
  /** Transform mode: `"rigid"`, `"similarity"` (default), or `"affine"`. */
  readonly mode?: RevisionAlignmentMode;
  /** Units of landmark coordinates: `"page"` (source/page units, default) or `"mm"`. */
  readonly coordinateUnit?: RevisionAlignmentCoordinateUnit;
  /** Maximum acceptable landmark residual (default `units.mm(25)`). */
  readonly tolerance?: Measure;
  /** Scale drift percentage above which a warning is emitted (default `0.5`). */
  readonly scaleDriftWarningPct?: number;
  /** Optional scale drift percentage ceiling above which status becomes `"fail"`. */
  readonly maxScaleDriftPct?: number;
  /** Anisotropic X/Y stretch percentage above which a warning is emitted (default `0.5`). */
  readonly stretchWarningPct?: number;
  /** Shear deviation in degrees above which a warning is emitted (default `0.5`). */
  readonly shearWarningDeg?: number;
  /** Optional shear deviation ceiling in degrees above which status becomes `"fail"`. */
  readonly maxShearDeg?: number;
  /** Optional points to project through the solved transform without mutating any record. */
  readonly mapPoints?: readonly RevisionMapPointInput[];
  /** Projection direction for `mapPoints` and mapped measurements (default `"base_to_revised"`). */
  readonly mapDirection?: RevisionMappingDirection;
  /** Optional reference measurement ids on the source sheet to project onto the target sheet without modifying them. */
  readonly measurementIds?: readonly string[];
  /** When true, project every reference measurement stored on the source sheet without modifying them. */
  readonly includeMeasurements?: boolean;
}

/** Input to `documents.checkReferenceMatchLine`: verify world-space match-line alignment between two adjacent registered sheets. */
export interface CheckReferenceMatchLineSpec {
  /** First adjacent linked reference underlay id. */
  readonly sheetAId: string;
  /** Second adjacent linked reference underlay id. */
  readonly sheetBId: string;
  /** Declared match-line segment on sheet A in page/source coordinates. */
  readonly matchLineA: MatchLineSegment;
  /** Corresponding match-line segment on sheet B in page/source coordinates. */
  readonly matchLineB: MatchLineSegment;
  /** Optional point in sheet A's page coordinates on its drawn interior side (to distinguish gap vs overlap). */
  readonly sheetAInterior?: { readonly x: number; readonly y: number };
  /** Optional point in sheet B's page coordinates on its drawn interior side (to verify opposite-side orientation). */
  readonly sheetBInterior?: { readonly x: number; readonly y: number };
  /** Optional page size of sheet A (source units) for inferring interior side when vector bounds and `sheetAInterior` are absent. */
  readonly pageSizeA?: { readonly x: number; readonly y: number };
  /** Optional page size of sheet B (source units) for inferring interior side when vector bounds and `sheetBInterior` are absent. */
  readonly pageSizeB?: { readonly x: number; readonly y: number };
  /** Optional corresponding tie points along the match line on sheet A and sheet B (page coordinates). */
  readonly tiePoints?: readonly MatchLineTiePoint[];
  /** Maximum allowed gap/overlap perpendicular band (default `units.mm(25)`). */
  readonly gapOverlapTolerance?: Measure;
  /** Maximum allowed longitudinal shift along the match line (default `gapOverlapTolerance`). */
  readonly longitudinalTolerance?: Measure;
  /** Maximum allowed angular discrepancy between match lines in degrees (default `0.5`). */
  readonly angleToleranceDeg?: number;
  /** Maximum allowed world-space offset for corresponding tie points (default `gapOverlapTolerance`). */
  readonly tiePointTolerance?: Measure;
  /** Maximum allowed host-plane separation (default `units.mm(1)`). */
  readonly planeTolerance?: Measure;
}

export type {
  MappedReferenceMeasurement,
  MappedReferencePoint,
  MatchLineCheckDetail,
  MatchLineMetrics,
  MatchLineSeamKind,
  MatchLineSegment,
  MatchLineStatus,
  MatchLineTiePoint,
  MatchLineTiePointResidual,
  ReferenceMatchLineReport,
  ReferenceRevisionAlignment,
  ReferenceTransform2D,
  RevisionAlignmentCoordinateUnit,
  RevisionAlignmentMode,
  RevisionAlignmentStatus,
  RevisionLandmarkPair,
  RevisionLandmarkResidual,
  RevisionMapPointInput,
  RevisionMappingDirection,
};

const ALIGN_REFERENCE_REVISION_OPTIONS = knownOptionKeys<AlignReferenceRevisionSpec>({
  baseUnderlayId: true, revisedUnderlayId: true, landmarks: true, mode: true, coordinateUnit: true,
  tolerance: true, scaleDriftWarningPct: true, maxScaleDriftPct: true, stretchWarningPct: true,
  shearWarningDeg: true, maxShearDeg: true, mapPoints: true, mapDirection: true,
  measurementIds: true, includeMeasurements: true,
});
const REVISION_LANDMARK_OPTIONS = knownOptionKeys<RevisionLandmarkPair>({ base: true, revised: true, label: true });
const REVISION_MAP_POINT_OPTIONS = knownOptionKeys<RevisionMapPointInput>({ x: true, y: true, label: true });
const CHECK_REFERENCE_MATCH_LINE_OPTIONS = knownOptionKeys<CheckReferenceMatchLineSpec>({
  sheetAId: true, sheetBId: true, matchLineA: true, matchLineB: true,
  sheetAInterior: true, sheetBInterior: true, pageSizeA: true, pageSizeB: true,
  tiePoints: true, gapOverlapTolerance: true, longitudinalTolerance: true,
  angleToleranceDeg: true, tiePointTolerance: true, planeTolerance: true,
});
const MATCH_LINE_SEGMENT_OPTIONS = knownOptionKeys<MatchLineSegment>({ start: true, end: true });
const MATCH_LINE_TIE_POINT_OPTIONS = knownOptionKeys<MatchLineTiePoint>({ sheetA: true, sheetB: true, label: true });
const TAG_AUDIT_OPTIONS = knownOptionKeys<TagAuditSpec>({ schedule: true, category: true, sheets: true, maxRows: true });

/** `documents.tagAudit`'s answer. Every count lists the element ids behind it. */
export interface TagAuditReport extends Omit<TagAuditResult, "rows"> {
  readonly rows: TagAuditResult["rows"];
  /** True when `rows` was cut to `maxRows`. */
  readonly rowsTruncated: boolean;
}

/** `documents.proofSet`'s input (#2149). */
export interface ProofSetSpec {
  /** Sheets to proof: ids, numbers or titles. Absent: every sheet. */
  readonly sheets?: readonly string[];
  /** The project name the title blocks print (default ""). */
  readonly projectName?: string;
  /** Only the label checks (collisions and tight pairs); no callout check. */
  readonly labelsOnly?: boolean;
  /** Select details before applying the cap. Counts and totalFindings still cover every check run. */
  readonly kinds?: readonly SetProofKind[];
  /** Findings to return, 1 to 2000 (default 200); `counts` and each sheet's counts always cover all of them. */
  readonly maxFindings?: number;
}

/** `documents.reviewSchedules`' input (#2149). */
export interface ReviewSchedulesSpec {
  /** The schedule, or schedules, to review: id or name. Absent: every list schedule in the model. */
  readonly schedule?: string | readonly string[];
  /** Only schedules placed on these sheets: ids, numbers or titles. */
  readonly sheets?: readonly string[];
  /** Findings to return, 1 to 2000 (default 200); `counts` always covers all of them. */
  readonly maxFindings?: number;
}

const REVIEW_SCHEDULES_OPTIONS = knownOptionKeys<ReviewSchedulesSpec>({ schedule: true, sheets: true, maxFindings: true });

/** `documents.reviewSchedules`' answer: how many cells were checked in each schedule, and what disagrees. */
export interface ReviewSchedulesReport {
  readonly schedules: readonly Omit<ScheduleReview, "findings">[];
  readonly counts: Readonly<Record<ScheduleReviewKind, number>>;
  readonly findings: readonly ScheduleReviewFinding[];
  readonly totalFindings: number;
}

const PROOF_SET_OPTIONS = knownOptionKeys<ProofSetSpec>({ sheets: true, projectName: true, labelsOnly: true, kinds: true, maxFindings: true });

/** `documents.proofSet`'s answer: totals per kind and per sheet, and the findings, each with its sheet. */
export interface ProofSetReport {
  readonly sheets: readonly SetProofSheet[];
  readonly counts: Readonly<Record<SetProofKind, number>>;
  readonly findings: readonly SetProofFinding[];
  readonly totalFindings: number;
}

/** `documents.indexCheck`'s input (#2149). */
export interface IndexCheckSpec {
  /** The index as a list, from an issued or received set: `{ number, title?, revision? }` per line. */
  readonly entries?: readonly SheetIndexEntry[];
  /** Or the sheet list schedule, or schedules, to read as the index: id or name. Absent with no `entries`: every placed sheet list. */
  readonly schedule?: string | readonly string[];
  /** The set to compare with: sheet ids, numbers or titles. Absent: every sheet. */
  readonly sheets?: readonly string[];
}

const INDEX_CHECK_OPTIONS = knownOptionKeys<IndexCheckSpec>({ entries: true, schedule: true, sheets: true });

export type IndexCheckReport = SheetIndexCheckResult;

/** Carbon input for `documents.siteSummarySheet`: private A1–A3 material factors (evaluated against layer takeoff) or a pre-computed read. Never stored in the model. */
export type SiteSummaryCarbonSpec =
  | SiteSummaryCarbonFactorSource
  | {
      readonly source: string;
      readonly version?: string;
      readonly verified?: boolean;
      readonly estimate: Omit<SiteSummaryCarbonRead, "source" | "version" | "verified">;
    };

/** Side-by-side options input for `documents.siteSummarySheet`: either a `checks.compareOptions` report or its inputs (1 to 3 options beside baseline). */
export type SiteSummaryOptionsSpec = DesignOptionComparison | CompareOptionsSpec;

/** Optional design risk input for `documents.siteSummarySheet`: `true` (default `checks.riskReport`), `checks.riskReport` options, or a pre-computed `RiskReport`. Omitted or `false`: risk block is not included. */
export type SiteSummaryRiskSpec = boolean | RiskReportSpec | RiskReport;

/** A script can supply saved JSON, so verify the fields used to rank and label locations before any model read. */
function isSummaryRiskRead(value: unknown): value is SiteSummaryRiskRead {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const nonnegative = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
  const count = (v: unknown) => nonnegative(v) && Number.isSafeInteger(v);
  if (!record(value) || (value.units !== "imperial" && value.units !== "metric")) return false;
  const meta = riskUnitsMeta(value.units);
  const { sources, unlocated, changes } = value;
  const isRiskSource = (source: unknown): source is (typeof RISK_SOURCES)[number] =>
    RISK_SOURCES.some(known => known === source);
  if (!Array.isArray(sources)) return false;
  const validSources = sources.filter(isRiskSource);
  if (validSources.length !== sources.length || new Set(validSources).size !== validSources.length) return false;
  const counts = (v: unknown) => record(v) && validSources.every(source => count(v[source]));
  return value.areaUnit === meta.areaUnit && value.densityPer === meta.densityPer &&
    (value.bucket === "room" || value.bucket === "level") &&
    (value.orderBy === undefined || value.orderBy === "density" || value.orderBy === "count") &&
    counts(value.totals) && record(unlocated) && count(unlocated.total) && counts(unlocated.counts) &&
    [value.omittedBuckets, value.outside, value.repeated, value.notChecked].every(count) &&
    (changes === undefined || (record(changes) && typeof changes.label === "string" && count(changes.located) && count(changes.unlocated))) &&
    Array.isArray(value.buckets) && value.buckets.every((row: unknown) => record(row) &&
      typeof row.key === "string" && typeof row.levelId === "string" && typeof row.levelName === "string" &&
      [row.roomId, row.roomName, row.roomNumber].every(field => field === undefined || typeof field === "string") &&
      count(row.total) && counts(row.counts) && (row.area === null || nonnegative(row.area)) &&
      (row.density === null || (record(row.density) && nonnegative(row.density.total) && row.area !== null)));
}

/** `documents.siteSummarySheet`'s input. The pro forma and carbon assumptions are the script's own and are never stored. */
export interface SiteSummarySheetSpec {
  /** The sheet's number, like "G-011". */
  readonly number: string;
  /** Default "SITE SUMMARY". */
  readonly name?: string;
  readonly id?: string;
  /** The parcel zone; default the model's first parcel. */
  readonly parcelId?: string;
  /** Where each zoning control's limit comes from. Only `verified: true` prints as checked. */
  readonly sources?: Partial<Record<SiteSummaryControl, SiteSummarySource>>;
  /** Assumptions for `cost.proForma`; without them the cost block reads not set. */
  readonly proForma?: ProFormaInput;
  /** Print the cost amounts. Default false: the cost rows read "withheld". */
  readonly showAmounts?: boolean;
  /** Private A1–A3 embodied carbon factors or pre-computed read; never stored in the model. Omitted: prints "Not estimated". */
  readonly carbon?: SiteSummaryCarbonSpec;
  /** Optional side-by-side design option comparison (1 to 3 options beside baseline). */
  readonly options?: SiteSummaryOptionsSpec;
  /** Optional design risk block from `checks.riskReport` (`true`, `checks.riskReport` options, or a pre-computed `RiskReport`). Counts and densities side by side; no composite score. */
  readonly risk?: SiteSummaryRiskSpec;
  /** Display unit system (`"imperial"` default, or `"metric"`). */
  readonly units?: SiteSummaryUnits;
  /** When true, refresh an existing sheet with this id or number in place without duplicating the sheet or leaving orphaned notes. Default false. */
  readonly refresh?: boolean;
}
/** The summary as printed, with the sheet it went on and whether an existing sheet was refreshed in place. */
export type SiteSummarySheet = SiteSummary & { readonly sheetId: string; readonly number: string; readonly refreshed: boolean };

export type {
  ChangeSummary,
  ChangeSummaryCarbonBlock,
  ChangeSummaryCarbonState,
  ChangeSummaryCostBlock,
  ChangeSummaryCostState,
  ChangeSummaryRow,
  ChangeSummaryRowCarbonState,
  ChangeSummaryRowCostState,
  ChangeSummarySource,
};

/** Input to `documents.changeSummarySheet`: a `cost.versionDelta` or `cost.quantityChange` read, plus opt-in pricing, optional carbon delta, and optional drawing-set attachment. */
export interface ChangeSummarySheetSpec {
  /** The new sheet's number, like "G-936". */
  readonly number: string;
  /** Sheet title. Default "CHANGE SUMMARY". */
  readonly name?: string;
  readonly id?: string;
  /** Title block id (e.g. "arch_d_mutinybim", "ansi_b_mutinybim"). Defaults to the model's standard title block. */
  readonly titleBlock?: SheetSpec["titleBlock"];
  /** Sidebar discipline / group / sort order. Default: discipline "general", group "General". */
  readonly discipline?: string;
  readonly group?: string;
  readonly sortOrder?: number;
  /** Output of `cost.versionDelta(ctx)` or `cost.quantityChange(ctx, { added })`. */
  readonly change: import("./kit-cost").VersionDelta | import("./kit-cost").QuantityChangeRead;
  /** Override for the earlier version / issue label. Defaults to `change.fromName` (or "Earlier issue"). */
  readonly from?: string;
  /** Override for the later version / issue label. Defaults to `change.toName` (or "Later issue"). */
  readonly to?: string;
  /** Opt-in priced delta from `cost.priceDelta(...)`. Amounts are ONLY printed when `showAmounts: true`. */
  readonly priced?: PricedDelta;
  /** Print monetary amounts on the sheet. Default `false`: amounts are withheld and no money is stored in the model. */
  readonly showAmounts?: boolean;
  /** Optional embodied carbon A1-A3 delta from `cost.carbonDelta(change.lines, source)`. */
  readonly carbon?: CarbonDelta;
  /** Attach the new change summary sheet to an existing saved sheet set (by id or name), so it issues with the drawing set. */
  readonly sheetSet?: string;
  /** Where to insert the sheet in `sheetSet`: `"start"` or `"end"` (default `"end"`). */
  readonly sheetSetPosition?: "start" | "end";
}

/** The generated change summary sheet metadata, plus the attached sheet set if requested. */
export type ChangeSummarySheet = ChangeSummary & {
  readonly sheetId: string;
  readonly number: string;
  readonly sheetSet?: { readonly id: string; readonly name: string; readonly sheetIds: readonly string[] };
};

/** One checked page: its sheet and the hash of what it printed. A `proofSheet` report is one. */
export interface PageProof {
  readonly sheetNumber: string;
  readonly sheetId: string;
  readonly printHash: string;
}
/** A page register after a reviewed batch. `unchanged`: the same print hash; `notReviewed`: carried forward, not compared. */
export interface PageRevisionSet {
  readonly latest: readonly PageProof[];
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly notReviewed: readonly string[];
}
/** `sheetProof`'s result with the findings capped at `maxFindings`; `totalFindings` is the full count. */
export interface ProofSheetReport extends Omit<SheetProofResult, "findings"> {
  readonly findings: readonly SheetProofFinding[];
  readonly totalFindings: number;
  /**
   * `sha384:` of what the sheet prints from this model: paper size, linework, crops, text, notes, fonts, which
   * pictures and where, and black-only printing. The model's revision number is not part of it, so a sheet whose
   * print did not change keeps its hash when the model moves on. Pass the same `projectName` to compare two proofs.
   * Not covered, because a script does not hold them: linked model backgrounds, the bytes of pictures the
   * host stores, and review markups. Check those, and the finished PDF, separately.
   */
  readonly printHash: string;
}

export interface PlanViewSpec {
  /** The level it shows (its id or name). */
  readonly level: string;
  readonly name: string;
  /** The discipline id it is drawn for (`"mechanical"`, `"structure"` — not `"structural"`); absent: every discipline. An id this model doesn't know is refused with the closest ones. */
  readonly discipline?: string;
  /** Drawing scale as a ratio (48 is 1/4" = 1'-0"). */
  readonly scale?: number;
  readonly cutHeight?: Measure;
  /** Plans: upper height limit (offset above `viewTopRef`, default associated level). */
  readonly viewTop?: Measure;
  /** Plans: reference datum for `viewTop` (`"associated_level"`, `"level_above"` = Revit MEP default, or `"unlimited"`). */
  readonly viewTopRef?: "associated_level" | "level_above" | "unlimited";
  /** By discipline, "Plumbing / Domestic Water" nests under the matching Plumbing heading. Other labels stay top-level. */
  readonly browserGroup?: string;
  /** Optional numeric sort key for ordering views in the Project Browser. */
  readonly sortOrder?: number;
  /** Plans: lower height limit above the level (negative is below). */
  readonly viewBottom?: Measure;
  /** Plans: view depth below `viewBottom`. */
  readonly viewDepth?: Measure;
  /** Floor plans: also draw this level's own equipment below `viewBottom` and its depth, and nothing from the floors below. Default false. */
  readonly equipmentBelowBottom?: boolean;
  /** Coarse: all runs single-line schematic. Medium: duct double-line, pipe/conduit single-line schematic. Fine: all double-line, and at 1:50 or larger the joints between a cut wall's material layers. */
  readonly detailLevel?: DetailLevel;
  /** Visual style: wireframe, hidden_line, shaded, shaded_edges, realistic. */
  readonly visualStyle?: VisualStyle;
  /** Shaded styles: surfaces in their materials' colors (`material`, the default) or gray (`gray`). */
  readonly surfaceColors?: SurfaceColors;
  /** Print repeating inline service codes (CW, SAN, G…) inside single-line runs. Absent: on. */
  readonly showLineCodes?: boolean;
  /** Automatically offset vertically stacked single-line runs laterally on plan (clear of enclosing walls) without moving 3D geometry. Default on for floor plans, opt-in (`true`) for ceiling plans. */
  readonly offsetStackedRuns?: boolean;
  /** Paper-space spacing between visually offset stacked single-line runs (paper mm, 0.6–6.0; default 1.6). */
  readonly stackedRunSpacingMm?: number;
  /** Draw a combined multi-line callout tag listing each stacked run's service code, size, and elevation (suppresses redundant per-segment labels on grouped runs). */
  readonly stackedRunCallout?: boolean;
  /**
   * Which vertical-view disciplines (`["architecture"]`, …) display their section/elevation callout markers on this plan;
   * absent or `["all"]`, every one, and `[]`, none.
   * On a plan with a `discipline`, it also brings back listed disciplines' beams, columns and trusses above the plan's cut, and a
   * discipline named here prints its members' automatic labels unless `referenceLabels` says otherwise. `"all"` prints no other labels.
   */
  readonly showReferenceDisciplines?: readonly string[];
  /**
   * On a plan with a `discipline`: which other disciplines' members (beams, columns, walls, slabs, footings) print their automatic
   * labels (`["structure"]`; `["all"]`, every one; `[]`, none). Labels only: it never changes what shows. Absent, those named in
   * `showReferenceDisciplines`.
   */
  readonly referenceLabels?: readonly string[];
  /** Show only these disciplines' objects, the model's own and linked files', here and in print. */
  readonly showOnly?: readonly string[];
  /** With `showOnly`: false also leaves out the objects no discipline is known for. Default true. */
  readonly showUnidentified?: boolean;
  /** Plans: hide section and elevation reference marks whose views are not placed on any sheet. Default false. */
  readonly hideUnplacedMarks?: boolean;
  /** Multiplier for annotative paper-space symbols and `minPaperMm` floors in this plan (0.5–3.0). Absent: 1. */
  readonly symbolScale?: number;
  /** Categories the view hides, e.g. `["walls", "equipment"]`. Stored and read back as `hiddenCategories`. */
  readonly hide?: ViewProps["hiddenCategories"];
  /** Individual element ids hidden in this view only. */
  readonly hideElements?: readonly string[];
  /** Plans and sections: hide clearance outlines and labels with false. Checks still run. Default true. */
  readonly showClearanceOutlines?: boolean;
  /** Show text inside visible clearance zones. Default true. */
  readonly showClearanceLabels?: boolean;
  /** Plans: hide automatic per-instance marks on repetitive devices (receptacles, switches, fixtures) while keeping equipment & manual tags visible. Default false. */
  readonly hideDeviceMarks?: boolean;
  /** Plans: print automatic marks only on these parts, by discipline, category or both (both must match). The other parts still draw, and placed tags stay. Default: every part. */
  readonly partMarkFilter?: ViewProps["partMarkFilter"];
  /** Plans: false leaves a part with a blank mark unmarked, instead of printing its type mark. Marks of its own and placed tags still print. Default true. */
  readonly typeMarkFallback?: boolean;
  /** Plans: how rooms and spaces print their own name and number: "two_lines" (the default), "one_line" (`OFFICE 101`), "name_only" or "number_only". A blank one is left out. Placed tags keep their own format. */
  readonly roomLabelFormat?: ViewProps["roomLabelFormat"];
  /**
   * Drafting categories to hide on this view only (tags, callouts, and the rest).
   * tags hides every tag: placed tags (documents.tag, documents.autoTag) and automatic labels and marks; to hide only the placed ones use explicit_tags. Enlarged-plan callouts stay until callouts is listed.
   * Granular toggles: `run_labels` (alias `pipe_labels`) hides automatic inline run labels only; `run_insulation`
   * hides run insulation graphics (insulation stays in the model and schedules); `part_marks` hides automatic marks;
   * `space_labels` (alias `room_labels`) hides automatic room/space labels; `explicit_tags` hides placed tags except room/space name tags.
   */
  readonly hideDrafting?: readonly HideDrafting[];
  /** Per-category or per-service overrides (`pipe`, `service:sanitary`, `duct`…): detailLevel, singleLineBelow, lineWeights, pattern, halftone, visible. */
  readonly categoryOverrides?: Readonly<Record<string, CategoryOverrideSpec>>;
  /**
   * Optional crop box corners in model coordinates. A plan without a crop matches another plan of its level.
   * The first plan fits the visible work and nearby grids, columns and stairs passing through the level,
   * with a 10 ft margin. Use `documents.setCrop(ctx, view, { fit: true })` to fit it again after modeling.
   */
  readonly crop?: { readonly from: { readonly x: Measure; readonly y: Measure }; readonly to: { readonly x: Measure; readonly y: Measure } };
  /** Optional custom closed polygon crop boundary (L-shape / P-line in model coordinates, >= 3 corners). */
  readonly cropPolygon?: readonly { readonly x: Measure; readonly y: Measure }[];
  /** Optional `view_template` id or name to bind live to this view. */
  readonly viewTemplate?: string;
  readonly id?: string;
}

/** Which floors `documents.floorPlans` answers for. */
export interface FloorPlansSpec {
  /** Level ids or names. Left out: every level. */
  readonly levels?: readonly string[];
}

const FLOOR_PLANS_OPTIONS = knownOptionKeys<FloorPlansSpec>({ levels: true });
const FOOTPRINT_OPTIONS = knownOptionKeys<ComponentFootprintsSpec>({ furniture: true, casework: true });

export interface FloorPlansResult {
  /** The new plans, lowest floor first. */
  readonly made: readonly { readonly id: string; readonly name: string; readonly level: string }[];
  /** Floors that got no plan, and why. A floor that already has one isn't listed. */
  readonly passedOver: readonly { readonly level: string; readonly reason: string }[];
  /** Objects too far from the rest for the plans to reach. */
  readonly strays: number;
}

/** Ceiling plan creation options (adds `showFloorUnderlay` for below-cut floor-plan coordination). */
export interface CeilingViewSpec extends PlanViewSpec {
  /** Ceiling plans: draw floor-level doors, swings, devices, and casework below the cut plane screened for coordination. */
  readonly showFloorUnderlay?: boolean;
}

export interface ViewChanges {
  /** Sections and elevations only. Clear an existing storey filter to show every level in the crop. */
  readonly level?: null;
  /** Restrict the marker to plans on this level. Pass null to follow the view's own level again. */
  readonly markerLevelId?: string | null;
  /** Replace grid bubble offsets in this plan by grid ID. Signed paper lengths up to 50 mm. Positive is right looking from start to end. Pass {} to reset. */
  readonly gridHeadOffsets?: Readonly<Record<string, Measure>>;
  /** Bind a `view_template` (id or name) or pass `null` to detach. */
  readonly viewTemplate?: string | null;
  /** The discipline id it is drawn for (`"structure"`, `"mechanical"`, …), or `null` for every discipline. */
  readonly discipline?: string | null;
  readonly scale?: number;
  readonly cutHeight?: Measure;
  /** Plans: upper height limit (`null` clears the limit). */
  readonly viewTop?: Measure | null;
  /** Plans: reference datum for `viewTop` (`"associated_level"`, `"level_above"`, `"unlimited"`, or `null` to reset). */
  readonly viewTopRef?: "associated_level" | "level_above" | "unlimited" | null;
  /** By discipline, use "Discipline heading / Subfolder" under a matching heading or a plain label for a top-level folder. `null` clears. Changing only the folder or sort order preserves the placed viewport. */
  readonly browserGroup?: string | null;
  /** Optional numeric sort key for ordering views in the Project Browser (`null` clears). */
  readonly sortOrder?: number | null;
  /** Plans: lower height limit above the level (`null` clears the limit). */
  readonly viewBottom?: Measure | null;
  /** Plans: view depth below `viewBottom`. */
  readonly viewDepth?: Measure;
  /** Floor plans: also draw this level's own equipment below `viewBottom` and its depth, and nothing from the floors below. Default false. */
  readonly equipmentBelowBottom?: boolean;
  /** Ceiling plans: draw floor-level doors, swings, fixtures, and casework below the cut plane screened for coordination. */
  readonly showFloorUnderlay?: boolean;
  /**
   * Sections: also outline embedded steel that runs on past the cut, inside the concrete the cut goes through, as far as the view looks.
   * Embedded steel the cut itself goes through draws solid either way. Both need medium or fine detail and 1:32 (3/8" = 1'-0") or larger. Default false.
   */
  readonly embeddedBeyond?: boolean;
  /** Sections and elevations: fill cut walls, slabs and roofs plain (`"solid"`, the default) or each layer by its own material (`"material"`: its `planCutFill` shade and hatch), at fine detail and 1:50 or larger. */
  readonly cutFill?: CutFill;
  /**
   * Floor plans: draw the site's aerial/ortho imagery (`rendering.setSiteImageryGeoBounds`) under the
   * linework and print it on the sheets the plan is placed on. `true` shows it at 60% opacity in colour;
   * `{ opacityPct, halftone }` screens it (10–100) and greys it; `false` or `null` hides it.
   */
  readonly siteImagery?: boolean | { readonly opacityPct?: number; readonly halftone?: boolean } | null;
  readonly detailLevel?: DetailLevel;
  readonly visualStyle?: VisualStyle;
  /** Shaded styles: surfaces in their materials' colors (`material`, the default) or gray (`gray`). */
  readonly surfaceColors?: SurfaceColors;
  readonly showLineCodes?: boolean;
  readonly offsetStackedRuns?: boolean;
  readonly stackedRunSpacingMm?: number;
  readonly stackedRunCallout?: boolean;
  readonly showReferenceDisciplines?: readonly string[];
  /** Which other disciplines' members print their automatic labels; `null`: back to those named in `showReferenceDisciplines`. */
  readonly referenceLabels?: readonly string[] | null;
  /** Show only these disciplines' objects, the model's own and linked files', here and in print; `[]` shows everything again. */
  readonly showOnly?: readonly string[];
  /** With `showOnly`: false also leaves out the objects no discipline is known for; true shows them again. */
  readonly showUnidentified?: boolean;
  /** Plans: hide section and elevation reference marks whose views are not placed on any sheet. Default false. */
  readonly hideUnplacedMarks?: boolean;
  /** Sections and elevations: discipline ids of plans on which this view's mark prints (`["architecture"]`, `["all"]`, `[]` to hide on every plan, or `null` to reset to all matching-level plans). */
  readonly showInDisciplines?: readonly string[] | null;
  /** Multiplier for annotative paper-space symbols and `minPaperMm` floors in this plan (0.5–3.0). */
  readonly symbolScale?: number;
  /** Replaces the categories the view hides (`[]` shows all). Stored and read back as `hiddenCategories`. */
  readonly hide?: ViewProps["hiddenCategories"];
  /** Replaces the individual element ids hidden in this view (`[]` shows all). A level's id hides its line and head in a section or elevation. */
  readonly hideElements?: readonly string[];
  /**
   * Replaces the individual element ids drawn halftone (greyed) in this view only (`[]` ends those greys and no others), whatever
   * their category or discipline says, in the view and where it prints; a hidden element stays hidden. Install sheets
   * grey what earlier steps put in this way.
   */
  readonly halftoneElements?: readonly string[];
  /**
   * Replaces the individual element ids drawn in full ink in this view only, over whatever would grey them: the view's
   * discipline, a category, a group, a phase or `halftoneElements`. A hidden element stays hidden, and its own discipline
   * doesn't change. Take an id off (`[]` for all) and the view's normal rules decide again. Naming an id here takes it off
   * `halftoneElements`, and the other way round; naming it in both at once is refused. `documents.elementInk` says which
   * rule decides.
   */
  readonly fullInkElements?: readonly string[];
  /**
   * Replaces the individual element ids whose seen faces this view hatches (`[]` clears them): diagonal lines, as a
   * drafting region draws them, hidden where something nearer covers the face, so the elements read on a black and
   * white print. 3D views, sections and elevations draw it; a hidden element stays hidden. Install sheets hatch each
   * step's own elements this way.
   */
  readonly hatchedElements?: readonly string[];
  /**
   * Saved installed-status filter on this view (#2291): filters elements by recorded status on `on` (YYYY-MM-DD)
   * against the 4D plan across both 2D drawings and the live editor, and prints distinct monochrome status hatches
   * on drawings unless `hatch: false`. Pass `null` to clear.
   */
  readonly installStatusFilter?: ViewInstallStatusFilter | null;
  /** Plans and sections: hide clearance outlines and labels with false. Checks still run. Default true. */
  readonly showClearanceOutlines?: boolean;
  /** Show text inside visible clearance zones. Default true. */
  readonly showClearanceLabels?: boolean;
  /** Plans: hide automatic per-instance marks on repetitive devices (receptacles, switches, fixtures) while keeping equipment & manual tags visible. */
  readonly hideDeviceMarks?: boolean;
  /** Plans: print automatic marks only on these parts, by discipline, category or both (both must match). The other parts still draw, and placed tags stay. Default: every part. null marks every part again. */
  readonly partMarkFilter?: ViewProps["partMarkFilter"] | null;
  /** Plans: false leaves a part with a blank mark unmarked, instead of printing its type mark. Marks of its own and placed tags still print. Default true. */
  readonly typeMarkFallback?: boolean;
  /** Plans: how rooms and spaces print their own name and number: "two_lines" (the default), "one_line" (`OFFICE 101`), "name_only" or "number_only". A blank one is left out. Placed tags keep their own format. */
  readonly roomLabelFormat?: ViewProps["roomLabelFormat"];
  /**
   * Drafting categories to hide on this view only (tags, callouts, and the rest).
   * tags hides every tag: placed tags (documents.tag, documents.autoTag) and automatic labels and marks; to hide only the placed ones use explicit_tags. Enlarged-plan callouts stay until callouts is listed.
   * Granular toggles: `run_labels` (alias `pipe_labels`), `run_insulation`, `part_marks`, `space_labels` (alias `room_labels`), `explicit_tags`.
   * Replaces the view's hidden drafting list (classic categories and granular toggles).
   */
  readonly hideDrafting?: readonly HideDrafting[];
  /**
   * Merges per-category and per-service (`"service:<id>"`) graphics overrides into the view's existing overrides:
   * categories omitted keep their overrides; named categories replace their override; `null` clears that single
   * category (`{ pipe: null }`); `{}` or `null` clears every override on the view.
   */
  readonly categoryOverrides?: Readonly<Record<string, CategoryOverrideSpec | null>> | null;
  /** Optional custom closed polygon crop boundary (model coordinates, >= 3 corners); `null` resets to rectangular crop. */
  readonly cropPolygon?: readonly { readonly x: Measure; readonly y: Measure }[] | null;
  /** Partial diagram layout hints merged in place into a live diagram view (`compact`, `maxWidthMm`, `labels`, `textOffsets`, `pins`, etc.). */
  readonly diagramHints?: DiagramHints;
  /**
   * Saved 3D views: lock the view (`true`) so it can take notes, tags and dimensions, or unlock it (`false`).
   * A locked view's camera, projection and crop box are frozen (changing them is refused, and says to unlock);
   * its scale stays free. Unlocked, leaders, tags and dimensions tied to the model follow a new camera, and
   * text placed in the picture stays where it was put.
   */
  readonly locked?: boolean;
  /**
   * How linked models draw in this view, per link (`linkedPlacementId ?? linkedModelId` from
   * `ctx.model.linkedElements()`): `{ visible, halftone, transparencyPct?, underlay?, categories?, cutPen?,
   * beyondPen?, hiddenElements? }`, e.g. `{ arch: { visible: true, halftone: true, categories: { IFCCOVERING: { visible: false } } } }`.
   * A category covers every class that names the same thing (`IFCWALL`: standard-case and elemented walls too, never
   * curtain walls); an entry for one exact class is an exception to its category.
   * Each link named replaces that link's display; `null` puts it back to the default; links left out keep theirs.
   * To hide single elements by GlobalId use `documents.hideLinkedElements`, which merges.
   */
  readonly references?: Readonly<Record<string, ReferenceDisplay | null>>;
}

const VIEW_CHANGE_OPTIONS = knownOptionKeys<ViewChanges>({
  level: true, markerLevelId: true,
  gridHeadOffsets: true,
  viewTemplate: true, discipline: true, scale: true, cutHeight: true, viewTop: true, viewTopRef: true, browserGroup: true, sortOrder: true,
  viewBottom: true, viewDepth: true, showFloorUnderlay: true, equipmentBelowBottom: true, cutFill: true, embeddedBeyond: true, siteImagery: true, detailLevel: true, visualStyle: true, surfaceColors: true, showLineCodes: true,
  offsetStackedRuns: true, stackedRunSpacingMm: true, stackedRunCallout: true, showReferenceDisciplines: true, referenceLabels: true, showOnly: true, showUnidentified: true, hideUnplacedMarks: true, showInDisciplines: true, symbolScale: true, hide: true,
  hideElements: true, halftoneElements: true, fullInkElements: true, hatchedElements: true, installStatusFilter: true, showClearanceOutlines: true, showClearanceLabels: true, hideDeviceMarks: true, partMarkFilter: true, typeMarkFallback: true, roomLabelFormat: true, hideDrafting: true, categoryOverrides: true, cropPolygon: true,
  diagramHints: true, locked: true, references: true,
});

/** Only consult placements attached to the authorized slice. Stored keys remain usable without a linked index. */
function linkedDisplayTarget(ctx: ScriptContext, helper: string, link: unknown) {
  const requested = typeof link === "string" ? link.trim() : "";
  if (!requested) throw new ScriptRunError(`${helper}: name the linked model in \`link\` using linkedPlacementId or linkedModelId from ctx.model.linkedElements().`);
  const sources = sliceOf(ctx)?.linkedSources ?? [];
  const exact = sources.find(s => (s.linkId ?? s.modelId) === requested);
  const matches = exact ? [exact] : sources.filter(s => s.modelId === requested);
  if (matches.length > 1) throw new ScriptRunError(`${helper}: "${requested}" has multiple placements. Use linkedPlacementId from ctx.model.linkedElements().`);
  const source = matches[0];
  const linkId = source?.linkId ?? requested;
  return { linkId, source };
}

/** `documents.setView`'s `references`, checked and merged into what the view already stores per link. */
function viewReferencesPatch(ctx: ScriptContext, viewId: string, changes: NonNullable<ViewChanges["references"]>) {
  if (typeof changes !== "object" || changes === null || Array.isArray(changes)) {
    throw new ScriptRunError("documents.setView: `references` maps each linked model (linkedPlacementId ?? linkedModelId) to its display, e.g. { arch: { visible: true, halftone: true } }.");
  }
  const view = onWorking(ctx, "documents.setView", (m) => viewIn(m, viewId, "view"));
  if (!LINKED_DISPLAY_VIEW_TYPES.has(view.viewType)) throw new ScriptRunError(`documents.setView: "${view.name}" is a ${view.viewType.replace(/_/g, " ")} view; linked models draw only in plans, sections, elevations and 3D views.`);
  const previous = view.props?.references ?? {};
  const next = new Map(Object.entries(previous));
  const seen = new Set<string>();
  for (const [link, display] of Object.entries(changes)) {
    if (display === undefined) continue;
    const { linkId, source } = linkedDisplayTarget(ctx, "documents.setView", link);
    if (seen.has(linkId)) throw new ScriptRunError(`documents.setView: references names placement "${linkId}" more than once.`);
    seen.add(linkId);
    if (display === null) {
      next.delete(linkId);
      continue;
    }
    const parsed = referenceDisplaySchema.safeParse(display);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
      // A bad category key carries its own words ("Use an IFC category such as IFCWALL.") one level down.
      const inner = issue && "issues" in issue && Array.isArray(issue.issues) ? (issue.issues[0] as { message?: string } | undefined)?.message : undefined;
      const words = (inner ?? issue?.message ?? "invalid").replace(/\.$/, "");
      throw new ScriptRunError(`documents.setView: references.${link} isn't a linked model display${where}: ${words}. Give { visible, halftone } and optionally transparencyPct, underlay, categories, cutPen, beyondPen, hiddenElements.`);
    }
    // Match hide/show's sorted, unique IDs. Older peers cannot even store an empty hiddenElements field.
    const value = parsed.data as ReferenceDisplay;
    next.set(linkId, value.hiddenElements ? withHiddenLinkedElements(value, [], true, {
      surface: referenceSurfaceOf(view), discipline: source?.discipline ?? "architecture",
    }) : value);
  }
  const references = Object.fromEntries(next);
  return { viewId: view.id, references: canonicalJson(previous) === canonicalJson(references) ? undefined : references };
}

/** Normalized sheet metadata returned by `documents.inspectSheet` and `documents.sheets`. */
export interface SheetSummary {
  readonly id: ElementId;
  readonly number: string;
  readonly title: string;
  readonly discipline: string | null;
  readonly group: string | null;
  readonly numberingScope: string | null;
  readonly sortOrder: number | null;
  /** The title block the sheet prints with: a library or custom title block's name when one is attached (`titleBlockRow`), else the built-in id (`arch_d_mutinybim`, ...). */
  readonly titleBlock: string | null;
  /** `library` when a library or custom title block is attached, else `built_in`. */
  readonly titleBlockSource: "library" | "built_in";
  /** The attached library or custom title block's id and revision; null on a built-in title block. */
  readonly titleBlockRow: { readonly id: string; readonly revision: number } | null;
  /** The sheet's paper, mm (width, height), from the title block in use. */
  readonly paperMm: { readonly x: number; readonly y: number };
  readonly fields: Readonly<Record<string, string>>;
  readonly viewportCount: number;
}

/** Updates to an existing live diagram view (`documents.setDiagram`). */
export interface SetDiagramSpec {
  /** Partial hints merged in place into `view.props.diagram.hints` (e.g. `{ compact: true, maxWidthMm: 760 }`). */
  readonly hints?: DiagramHints;
  /** Optional new view name. */
  readonly name?: string;
  /** Optional discipline (`null` clears). */
  readonly discipline?: string | null;
  /** By discipline, use "Discipline heading / Subfolder" under a matching heading or a plain label for a top-level folder. `null` clears. */
  readonly browserGroup?: string | null;
  /** Optional numeric sort key (`null` clears). */
  readonly sortOrder?: number | null;
}

export interface SetDiagramResult {
  readonly viewId: ElementId;
  readonly name: string;
  readonly kind: StoredDiagramKind;
  readonly hints: DiagramHints;
}

function toCategoryOverrides(spec: Readonly<Record<string, CategoryOverrideSpec>>): NonNullable<ViewProps["categoryOverrides"]> {
  const out: Record<string, PatchCategoryOverride> = {};
  for (const [id, o] of Object.entries(spec)) {
    const { singleLineBelow, ...rest } = o;
    out[id] = {
      ...rest,
      ...(singleLineBelow !== undefined ? { singleLineBelowMm: mm(singleLineBelow, `Single-line threshold for ${id}`) } : {}),
    };
  }
  return out;
}

function viewCategoryOverridesPatch(
  ctx: ScriptContext,
  viewId: string,
  changes: NonNullable<ViewChanges["categoryOverrides"]> | null,
): { readonly viewId: string; readonly categoryOverrides: NonNullable<ViewProps["categoryOverrides"]> } {
  if (changes === null) {
    const resolvedId = onWorking(ctx, "documents.setView", (m) => viewIn(m, viewId, "view").id);
    return { viewId: resolvedId, categoryOverrides: {} };
  }
  if (typeof changes !== "object" || Array.isArray(changes)) {
    throw new ScriptRunError("documents.setView: `categoryOverrides` must be an object mapping category ids to overrides (or null to clear all).");
  }
  const entries = Object.entries(changes);
  if (entries.length === 0) {
    const resolvedId = onWorking(ctx, "documents.setView", (m) => viewIn(m, viewId, "view").id);
    return { viewId: resolvedId, categoryOverrides: {} };
  }
  const view = onWorking(ctx, "documents.setView", (m) => viewIn(m, viewId, "view"));
  const next: Record<string, PatchCategoryOverride> = {};
  for (const [id, o] of Object.entries(view.props?.categoryOverrides ?? {})) {
    const { pattern, ...rest } = o;
    if (pattern !== undefined) {
      const known = SYSTEM_LINE_PATTERNS.find((p) => p === pattern);
      if (!known) {
        throw new ScriptRunError(`documents.setView: existing override for "${id}" uses line pattern "${pattern}" from a newer version; set its pattern explicitly or clear it with null.`);
      }
      next[id] = { ...rest, pattern: known };
    } else {
      next[id] = { ...rest };
    }
  }
  for (const [id, spec] of entries) {
    if (spec === undefined) continue;
    if (spec === null) {
      delete next[id];
      continue;
    }
    const { singleLineBelow, ...rest } = spec;
    next[id] = {
      ...rest,
      ...(singleLineBelow !== undefined ? { singleLineBelowMm: mm(singleLineBelow, `Single-line threshold for ${id}`) } : {}),
    };
  }
  return { viewId: view.id, categoryOverrides: next };
}

/** A vertical orthographic view (section or elevation): the line it cuts/looks from, which side it faces, and how far it sees. */
export interface VerticalViewSpec {
  readonly name: string;
  /** Start of the cut/view plane on plan. */
  readonly from: { readonly x: Measure; readonly y: Measure };
  /** End of the cut/view plane on plan. */
  readonly to: { readonly x: Measure; readonly y: Measure };
  /** +1 looks to the left of from→to, so `from` is at the drawing's left. -1 looks to the right, so `to` is (default +1). */
  readonly direction?: 1 | -1;
  /** Far clip depth beyond the plane (default 20 ft). */
  readonly depth?: Measure;
  /**
   * Optional explicit crop, in the section's own frame: x is the distance along the cut from
   * the end at the drawing's left (0 at `from`, or at `to` when `direction` is -1), y is the elevation above project zero (model z). Either
   * corner order: `{ from: { x: ft(-2), y: ft(-1) }, to: { x: ft(32), y: ft(14) } }`.
   * Without a crop, the view fits the full cut length and grows vertically for tall or deep work.
   * Use `documents.setCrop(ctx, view, { fit: true })` to fit it again after modeling.
   */
  readonly crop?: { readonly from: { readonly x: Measure; readonly y: Measure }; readonly to: { readonly x: Measure; readonly y: Measure } };
  /** Extra annotative extension of the section head past `from` (independent of cut range). */
  readonly headExt?: Measure;
  /** Extra annotative extension of the section tail past `to` (independent of cut range). */
  readonly tailExt?: Measure;
  /** Split/broken section line across the middle of the plan (Revit break). */
  readonly splitGap?: boolean;
  /** Left paper-mm extension of level datum lines past the crop box. */
  readonly levelLeftExtMm?: number;
  /** Right paper-mm extension of level datum heads past the crop box. */
  readonly levelRightExtMm?: number;
  /** Drawing scale as a ratio (default 48 = 1/4" = 1'-0"). */
  readonly scale?: number;
  /** Show the marker only on plans of this level, independently of the geometry in the cut. */
  readonly markerLevelId?: string;
  /** Restrict the cut itself to this level. Also scopes the marker unless markerLevelId is given. */
  readonly level?: string;
  readonly discipline?: string;
  /** Optional Project Browser folder/group label for organizing this section/elevation. */
  readonly browserGroup?: string;
  /** Optional numeric sort key for ordering this section/elevation in the Project Browser. */
  readonly sortOrder?: number;
  /** Optional parent plan view id that owns/references this section or elevation cut. */
  readonly referencingView?: string;
  /** Limit the mark to referencingView, for example on a comparison sheet. */
  readonly markOnSourceOnly?: boolean;
  /** Disciplines whose plans print this section/elevation callout marker (e.g. `["architecture"]`; absent or `["all"]`: every plan; `[]`: none). */
  readonly showInDisciplines?: readonly string[];
  /** Categories this section or elevation hides. */
  readonly hide?: ViewProps["hiddenCategories"];
  /** Per-category or per-service overrides in this section/elevation (e.g. `{ pipe: { detailLevel: "fine" } }`). */
  readonly categoryOverrides?: Readonly<Record<string, CategoryOverrideSpec>>;
  readonly id?: string;
}

/** A Revit-style enlarged plan: creates a cropped plan view at enlarged scale (rectangular OR custom L-shape / P-line polygon) AND places a live auto-updating callout bubble on the parent plan. */
export interface EnlargedPlanSpec {
  /** Parent floor plan or ceiling plan (id or name). */
  readonly parent: string;
  /** Name of the new enlarged plan view. */
  readonly name: string;
  /** One corner of a rectangular enlarged callout box on plan (optional when `polygon` is supplied). */
  readonly from?: { readonly x: Measure; readonly y: Measure };
  /** Opposite corner of a rectangular enlarged callout box on plan (optional when `polygon` is supplied). */
  readonly to?: { readonly x: Measure; readonly y: Measure };
  /** Optional custom closed P-line / L-shape boundary (>= 3 corners on plan); shapes both the callout outline and the enlarged view's polygonal crop region. */
  readonly polygon?: readonly { readonly x: Measure; readonly y: Measure }[];
  /** Enlarged scale ratio (e.g. 48 = 1/4"=1'-0", 24 = 1/2"=1'-0"). Defaults to 24 if parent is <= 48, else 48. */
  readonly scale?: number;
  /** Optional callout head label (e.g. "EEP"); absent: live detail number on its sheet. */
  readonly label?: string;
  /** Print the enlarged view name beside the bubble (default true). */
  readonly showLabel?: boolean;
  /** Optional head bubble position on plan; absent: just outside the upper-left corner. */
  readonly head?: { readonly x: Measure; readonly y: Measure };
  readonly discipline?: string;
  readonly cutHeight?: Measure;
  readonly id?: string;
  readonly calloutId?: string;
}

/** A live parametric callout box or custom P-line polygon + split bubble placed on a view, referencing any existing enlarged plan, detail, section, or elevation view. */
export interface CalloutRefSpec {
  /** View the callout is drawn on (id or name). */
  readonly view: string;
  /** Existing view the callout refers to (id or name); head reads its live detail#/sheet#. */
  readonly target: string;
  readonly from?: { readonly x: Measure; readonly y: Measure };
  readonly to?: { readonly x: Measure; readonly y: Measure };
  /** Optional custom closed P-line / L-shape boundary (>= 3 corners on plan). */
  readonly polygon?: readonly { readonly x: Measure; readonly y: Measure }[];
  /** Optional head bubble position on plan; absent: just outside the upper-left corner. */
  readonly head?: { readonly x: Measure; readonly y: Measure };
  /** Optional head label; absent: live detail number on its sheet. */
  readonly label?: string;
  /** Whether to print the referenced view's name beside the callout bubble (default true). */
  readonly showLabel?: boolean;
  readonly id?: string;
}

/** Reshapes an existing callout's boundary (rectangular OR custom L-shape / P-line polygon) and optionally syncs its referenced enlarged plan's crop region. */
export interface CalloutBoundarySpec {
  /** Rectangular extents (optional when `polygon` is given). */
  readonly from?: { readonly x: Measure; readonly y: Measure };
  readonly to?: { readonly x: Measure; readonly y: Measure };
  /** Custom closed P-line / L-shape polygon boundary (>= 3 corners on plan). */
  readonly polygon?: readonly { readonly x: Measure; readonly y: Measure }[];
  /** Optional new callout head bubble position on plan. */
  readonly head?: { readonly x: Measure; readonly y: Measure };
  /** Whether to print the referenced view's name beside the callout bubble. */
  readonly showLabel?: boolean;
  /** Keep the referenced enlarged plan's crop box and cropPolygon synced in lockstep (default true). */
  readonly syncViewCrop?: boolean;
}

/** Changes a view's crop box or custom polygonal crop region (and optionally far clip depth, level datum extensions, or annotative section head/tail/split). */
export interface CropBoxSpec {
  /** Fit to the visible work. Omit `from`, `to` and any polygon outline. Pass `cropPolygon: null` to clear an existing polygon. */
  readonly fit?: true;
  readonly from?: { readonly x: Measure; readonly y: Measure };
  readonly to?: { readonly x: Measure; readonly y: Measure };
  /** Optional custom closed polygon crop boundary (L-shape / P-line, >= 3 corners); pass `null` to reset to a plain rectangle. */
  readonly cropPolygon?: readonly { readonly x: Measure; readonly y: Measure }[] | null;
  readonly cropView?: boolean;
  readonly showCropBox?: boolean;
  /** Toggle annotation crop boundary and its paper-mm offset outside the model crop box (for section/grid/level bubbles & tags). */
  readonly annotationCrop?: boolean;
  readonly annotationCropOffsetMm?: number;
  /** Sections and elevations only: far clip depth beyond the cut/view plane. */
  readonly depth?: Measure;
  /** Sections and elevations: left/right paper-mm extension of level datum lines past crop. */
  readonly levelLeftExtMm?: number;
  readonly levelRightExtMm?: number;
  /** Sections: annotative head/tail extensions (model units) and middle split-gap toggle. */
  readonly headExt?: Measure;
  readonly tailExt?: Measure;
  readonly splitGap?: boolean;
}

export interface SheetPdfSpec {
  /** Original PDF as a base64 data URI, one-based page and full displayed page width divided by height. */
  readonly uri: string;
  readonly page: number;
  readonly aspect: number;
  readonly crop?: { left: number; top: number; right: number; bottom: number };
  readonly at: SheetPoint;
  readonly width: Measure;
  readonly name?: string;
  readonly id?: string;
}

/** A picture placed on a sheet with `documents.placeImage`. */
export interface SheetImageSpec {
  /** The picture: `data:image/png;base64,…` or `data:image/jpeg;base64,…` (at most 200,000 characters). */
  readonly uri: string;
  /** Its top-left corner on the sheet: paper mm from the sheet's top-left, y down. */
  readonly at: SheetPoint;
  /** Printed width; with no height, the height follows the picture's shape. */
  readonly width?: Measure;
  /** Printed height; with no width, the width follows the picture's shape. */
  readonly height?: Measure;
  /** With both width and height: fit inside that box from its top-left (default true), or stretch to it (false). */
  readonly keepAspect?: boolean;
  /** What it is, for the properties panel (default "Picture"). */
  readonly name?: string;
  readonly id?: string;
}

/** What `documents.placeImage` placed: the drawing item, its printed size and its resolution there. */
export interface PlacedSheetImage {
  readonly id: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly widthPx: number;
  readonly heightPx: number;
  /** Pixels per inch at the printed size (300 or more prints crisp; under 150 looks soft). */
  readonly dpi: number;
}

/** Where a view sits on its sheet: its centre, in paper millimetres from the sheet's top-left corner (x right, y down), the same frame as every other sheet position (notes, blocks, `inspectSheetLayout` boxes, `renderSheet` regions). */
export interface SheetPoint {
  readonly x: Measure;
  readonly y: Measure;
}

/** A view names its level by name (that is what it draws by); scripts give the level's id or its name. */
function levelName(ctx: ScriptContext, level: string): string {
  const el = ctx.model.find(level);
  return el?.kind === "level" && typeof el.name === "string" ? el.name : level;
}

function planPolyMm(pts: readonly { readonly x: Measure; readonly y: Measure }[], what: string): { readonly x: number; readonly y: number }[] {
  return pts.map((p, i) => ({ x: mm(p.x, `${what}[${i}].x`), y: mm(p.y, `${what}[${i}].y`) }));
}

/** Options for detaching a bound view template from a view (`documents.detachViewTemplate` or `documents.applyViewTemplate(ctx, view, null, opts)`). */
export interface DetachViewTemplateOptions {
  /** When true, discard the bound template's locked settings and revert to the view's prior local values instead of baking them in. */
  readonly reset?: boolean;
}

/** Spec for creating or updating a first-class reusable `view_template`. */
export interface ViewTemplateSpec {
  readonly id?: string;
  readonly name: string;
  readonly description?: string;
  /** View types this template applies to (empty/omitted = any view type). */
  readonly viewTypes?: readonly ViewType[];
  /** Property groups locked & enforced by this template on every bound view. */
  readonly locks: readonly ViewTemplateLockKey[];
  readonly discipline?: string;
  readonly browserGroup?: string;
  readonly scale?: number;
  readonly cutHeight?: Measure;
  readonly viewTop?: Measure;
  readonly viewTopRef?: "associated_level" | "level_above" | "unlimited";
  readonly viewBottom?: Measure;
  readonly viewDepth?: Measure;
  readonly showFloorUnderlay?: boolean;
  readonly equipmentBelowBottom?: boolean;
  readonly detailLevel?: DetailLevel;
  readonly visualStyle?: VisualStyle;
  /** Shaded styles: surfaces in their materials' colors (`material`, the default) or gray (`gray`). */
  readonly surfaceColors?: SurfaceColors;
  readonly showHiddenLines?: boolean;
  readonly hiddenLineCategories?: ViewProps["hiddenLineCategories"];
  readonly cutPattern?: CutPattern;
  readonly cutFill?: CutFill;
  readonly embeddedBeyond?: boolean;
  readonly lineWeights?: Readonly<Partial<Record<ViewCategory, CategoryLineWeights>>>;
  readonly showLineCodes?: boolean;
  readonly offsetStackedRuns?: boolean;
  readonly stackedRunSpacingMm?: number;
  readonly stackedRunCallout?: boolean;
  readonly showReferenceDisciplines?: readonly string[];
  /** Which other disciplines' members print their automatic labels; `null`: back to those named in `showReferenceDisciplines`. */
  readonly referenceLabels?: readonly string[] | null;
  /** Its views show only these disciplines' objects (`["all"]`: everything) while `"discipline"` is locked. */
  readonly showOnly?: readonly string[];
  /** With `showOnly`: whether the objects no discipline is known for show too. */
  readonly showUnidentified?: boolean;
  /** Plans: hide section and elevation reference marks whose views are not placed on any sheet. Default false. */
  readonly hideUnplacedMarks?: boolean;
  readonly symbolScale?: number;
  /** Categories the bound views hide, while `category_overrides` is locked. */
  readonly hide?: ViewProps["hiddenCategories"];
  readonly showClearanceOutlines?: boolean;
  readonly showClearanceLabels?: boolean;
  readonly hideDeviceMarks?: boolean;
  /** Plans: print automatic marks only on these parts, by discipline, category or both (both must match). The other parts still draw, and placed tags stay. Default: every part. null marks every part again. */
  readonly partMarkFilter?: ViewProps["partMarkFilter"] | null;
  /** Plans: false leaves a part with a blank mark unmarked, instead of printing its type mark. Marks of its own and placed tags still print. Default true. */
  readonly typeMarkFallback?: boolean;
  /** Plans: how rooms and spaces print their own name and number: "two_lines" (the default), "one_line" (`OFFICE 101`), "name_only" or "number_only". A blank one is left out. Placed tags keep their own format. */
  readonly roomLabelFormat?: ViewProps["roomLabelFormat"];
  /** Drafting categories this template hides. tags hides every tag, placed ones included (explicit_tags hides only the placed ones); callouts stay until callouts is listed. Granular toggles (`run_labels`, `run_insulation`, `part_marks`, `space_labels`, `explicit_tags`) apply too. Applied when category_overrides is locked. */
  readonly hideDrafting?: readonly HideDrafting[];
  readonly categoryOverrides?: Readonly<Record<string, CategoryOverrideSpec>>;
  /** Add-on view graphics hints stored on the template (e.g. `{ circuitGraphics: ... }`), applied when `"pack_props"` is locked. */
  readonly packProps?: Readonly<Record<string, unknown>>;
  /** Optional library item id this template came from (firm or add-on library). */
  readonly sourceLibraryId?: string;
}

function viewTemplateIn(model: ModelState, ref: string): ViewTemplateElement {
  const byId = model.elements[ref];
  if (byId && byId.kind === "view_template" && !byId.deleted) return byId;
  const lower = ref.trim().toLowerCase();
  const byName = Object.values(model.elements).find(
    (e): e is ViewTemplateElement => e.kind === "view_template" && !e.deleted && e.name.trim().toLowerCase() === lower,
  );
  if (byName) return byName;
  throw new ScriptRunError(`View template "${ref}" does not exist.`);
}

export interface SheetSetSpec {
  /** Match only this sheet set ID when supplied. Omit it to match by name or create a new set with a generated ID. */
  readonly id?: string;
  /** Unique display name of the sheet set (case-insensitive, e.g. `"Permit Set"`). */
  readonly name: string;
  /** Ordered sheet references (saved sheet IDs or sheet numbers, e.g. `["A-101", "M-101"]`); each sheet appears at most once. */
  readonly sheets: readonly string[];
  /** Optional short description of what the set is for (e.g. `"Permit set"`, `"Bid set"`); `null` clears it on update. */
  readonly purpose?: string | null;
}

export interface UpdateSheetSetSpec {
  /** New display name for the sheet set. */
  readonly name?: string;
  /** Replacement ordered list of sheet IDs or numbers (replaces membership and print order). */
  readonly sheets?: readonly string[];
  /** What the set is for, or `null` to clear it. */
  readonly purpose?: string | null;
}

export interface SheetSetMemberSummary {
  readonly id: string;
  readonly number: string | null;
  readonly title: string | null;
}

export interface SheetSetSummary {
  readonly id: string;
  readonly name: string;
  readonly purpose: string | null;
  /** Stable sheet element IDs in exact authored print order. */
  readonly sheetIds: readonly string[];
  /** Member sheets in exact authored print order. */
  readonly sheets: readonly SheetSetMemberSummary[];
}

const SHEET_SET_OPTIONS = knownOptionKeys<SheetSetSpec>({
  id: true, name: true, sheets: true, purpose: true,
});

const UPDATE_SHEET_SET_OPTIONS = knownOptionKeys<UpdateSheetSetSpec>({
  name: true, sheets: true, purpose: true,
});

function sheetSetById(model: ModelState, id: string): SheetSet | null {
  // Untyped script values such as ["permit"] must not become an element key through coercion.
  if (typeof id !== "string" || !id.trim()) throw new ScriptRunError("A sheet set reference must be a non-empty string.");
  const byId = model.elements[id];
  return byId && byId.kind === "sheet_set" && !byId.deleted ? byId : null;
}

function sheetSetIn(model: ModelState, ref: string): SheetSet {
  const byId = sheetSetById(model, ref);
  if (byId) return byId;
  const lower = ref.trim().toLowerCase();
  const byName = elementsOfKind(model.elements, "sheet_set").find(
    (s) => !s.deleted && s.name.trim().toLowerCase() === lower,
  );
  if (byName) return byName;
  throw new ScriptRunError(`Sheet set "${ref}" does not exist.`);
}

function resolveSheetSetMembers(ctx: ScriptContext, model: ModelState, refs: readonly string[]): string[] {
  if (!isReadonlyArray(refs)) throw new ScriptRunError("Sheet set sheets must be a list of sheet IDs or numbers.");
  const seen = new Set<string>();
  const sheetIds: string[] = [];
  for (const ref of refs) {
    const sheet = resolveSheetElement(ctx, model, typeof ref === "string" ? ref : "", " Use a sheet ID or number.", false);
    if (seen.has(sheet.id)) throw new ScriptRunError(`Sheet ${sheet.number} (${sheet.id}) is listed more than once in the sheet set.`);
    seen.add(sheet.id);
    sheetIds.push(sheet.id);
  }
  return sheetIds;
}

function toTemplateProps(spec: Omit<ViewTemplateSpec, "id" | "name" | "description" | "viewTypes" | "locks" | "sourceLibraryId">): ViewProps {
  return {
    ...(spec.packProps ?? {}),
    ...(spec.discipline !== undefined ? { discipline: spec.discipline } : {}),
    ...(spec.browserGroup !== undefined ? { browserGroup: spec.browserGroup } : {}),
    ...(spec.scale !== undefined ? { scale: spec.scale } : {}),
    ...(spec.cutHeight !== undefined ? { cutHeightMm: mm(spec.cutHeight, "Cut height") } : {}),
    ...(spec.viewTop !== undefined ? { viewTopMm: mm(spec.viewTop, "View top") } : {}),
    ...(spec.viewTopRef !== undefined ? { viewTopRef: spec.viewTopRef } : {}),
    ...(spec.viewBottom !== undefined ? { viewBottomMm: mm(spec.viewBottom, "View bottom") } : {}),
    ...(spec.viewDepth !== undefined ? { viewDepthMm: mm(spec.viewDepth, "View depth") } : {}),
    ...(spec.showFloorUnderlay !== undefined ? { showFloorUnderlay: spec.showFloorUnderlay } : {}),
    ...(spec.equipmentBelowBottom !== undefined ? { equipmentBelowBottom: spec.equipmentBelowBottom } : {}),
    ...(spec.detailLevel !== undefined ? { detailLevel: spec.detailLevel } : {}),
    ...(spec.visualStyle !== undefined ? { visualStyle: spec.visualStyle } : {}),
    ...(spec.surfaceColors !== undefined ? { surfaceColors: spec.surfaceColors } : {}),
    ...(spec.showHiddenLines !== undefined ? { showHiddenLines: spec.showHiddenLines } : {}),
    ...(spec.hiddenLineCategories !== undefined ? { hiddenLineCategories: [...spec.hiddenLineCategories] } : {}),
    ...(spec.cutPattern !== undefined ? { cutPattern: spec.cutPattern } : {}),
    ...(spec.cutFill !== undefined ? { cutFill: spec.cutFill } : {}),
    ...(spec.embeddedBeyond !== undefined ? { embeddedBeyond: spec.embeddedBeyond } : {}),
    ...(spec.lineWeights !== undefined ? { lineWeights: spec.lineWeights } : {}),
    ...(spec.showLineCodes !== undefined ? { showLineCodes: spec.showLineCodes } : {}),
    ...(spec.offsetStackedRuns !== undefined ? { offsetStackedRuns: spec.offsetStackedRuns } : {}),
    ...(spec.stackedRunSpacingMm !== undefined ? { stackedRunSpacingMm: spec.stackedRunSpacingMm } : {}),
    ...(spec.stackedRunCallout !== undefined ? { stackedRunCallout: spec.stackedRunCallout } : {}),
    ...(spec.showReferenceDisciplines !== undefined ? { showReferenceDisciplines: [...spec.showReferenceDisciplines] } : {}),
    ...(spec.referenceLabels !== undefined ? { referenceLabels: spec.referenceLabels && [...spec.referenceLabels] } : {}),
    ...(spec.showOnly !== undefined ? { showOnlyDisciplines: [...spec.showOnly] } : {}),
    ...(spec.showUnidentified !== undefined ? { showOnlyUnidentified: spec.showUnidentified } : {}),
    ...(spec.hideUnplacedMarks !== undefined ? { hideUnplacedMarks: spec.hideUnplacedMarks } : {}),
    ...(spec.symbolScale !== undefined ? { symbolScale: spec.symbolScale } : {}),
    ...(spec.hide !== undefined ? { hiddenCategories: spec.hide } : {}),
    ...(spec.showClearanceOutlines !== undefined ? { showClearanceOutlines: spec.showClearanceOutlines } : {}),
    ...(spec.showClearanceLabels !== undefined ? { showClearanceLabels: spec.showClearanceLabels } : {}),
    ...(spec.hideDeviceMarks !== undefined ? { hideDeviceMarks: spec.hideDeviceMarks } : {}),
    ...(spec.partMarkFilter !== undefined ? { partMarkFilter: spec.partMarkFilter } : {}),
    ...(spec.typeMarkFallback !== undefined ? { typeMarkFallback: spec.typeMarkFallback } : {}),
    ...(spec.roomLabelFormat !== undefined ? { roomLabelFormat: spec.roomLabelFormat } : {}),
    ...(spec.hideDrafting !== undefined ? { hideDrafting: [...spec.hideDrafting] } : {}),
    ...(spec.categoryOverrides !== undefined ? { categoryOverrides: toCategoryOverrides(spec.categoryOverrides) } : {}),
  };
}

/** What `documents.viewSettings`, the `set_view_properties` command and a plan's visibility report call these: the stored properties, not the script options. */
const HIDE_OPTION_NAMES = { hiddenCategories: "hide", hideCategories: "hide", hiddenElementIds: "hideElements" } as const;
const HIDE_AFTER = "set it afterwards with documents.setView and `hide`";
const HIDE_ELEMENTS_AFTER = "set it afterwards with documents.setView and `hideElements`";
/** Sections and elevations take no list of single elements when they are made. */
const HIDE_CATEGORY_NAMES = { ...HIDE_OPTION_NAMES, hideElements: HIDE_ELEMENTS_AFTER, hiddenElementIds: HIDE_ELEMENTS_AFTER } as const;
const HIDE_TEMPLATE_NAMES = { ...HIDE_OPTION_NAMES, hideElements: "a template holds no single elements: set them on each view with documents.setView", hiddenElementIds: "a template holds no single elements: set them on each view with documents.setView and `hideElements`" } as const;
const HIDE_LATER_NAMES = { ...HIDE_CATEGORY_NAMES, hide: HIDE_AFTER, hiddenCategories: HIDE_AFTER, hideCategories: HIDE_AFTER } as const;

const PLAN_VIEW_KEYS = {
  level: true, name: true, discipline: true, scale: true, cutHeight: true, viewTop: true, viewTopRef: true, browserGroup: true, sortOrder: true,
  viewBottom: true, viewDepth: true, equipmentBelowBottom: true, detailLevel: true, visualStyle: true, surfaceColors: true, showLineCodes: true, offsetStackedRuns: true,
  stackedRunSpacingMm: true, stackedRunCallout: true, showReferenceDisciplines: true, referenceLabels: true, showOnly: true, showUnidentified: true, hideUnplacedMarks: true, symbolScale: true, hide: true, hideElements: true,
  showClearanceOutlines: true, showClearanceLabels: true, hideDeviceMarks: true, partMarkFilter: true, typeMarkFallback: true, roomLabelFormat: true, hideDrafting: true, categoryOverrides: true, crop: true, cropPolygon: true, viewTemplate: true,
  id: true,
} as const;
const PLAN_VIEW_OPTIONS = knownOptionKeys<PlanViewSpec>(PLAN_VIEW_KEYS);
const CEILING_VIEW_OPTIONS = knownOptionKeys<CeilingViewSpec>({ ...PLAN_VIEW_KEYS, showFloorUnderlay: true });
const VERTICAL_VIEW_OPTIONS = knownOptionKeys<VerticalViewSpec>({
  name: true, from: true, to: true, direction: true, depth: true, crop: true, headExt: true, tailExt: true, splitGap: true, levelLeftExtMm: true,
  levelRightExtMm: true, scale: true, markerLevelId: true, level: true, discipline: true, browserGroup: true, sortOrder: true,
  referencingView: true, markOnSourceOnly: true, showInDisciplines: true, hide: true, categoryOverrides: true, id: true,
});
const CAMERA_KEYS = { lookFrom: true, eye: true, target: true, up: true, fovDeg: true, orthoHeight: true, projection: true } as const;
const CAMERA_OPTIONS = knownOptionKeys<Camera3dSpec>(CAMERA_KEYS);
const VIEW_3D_OPTIONS = knownOptionKeys<View3dSpec>({
  ...CAMERA_KEYS, walkPhoto: true, references: true, name: true, fitElements: true, fitRegion: true, cropBox: true, cropView: true, showCropBox: true, id: true,
});
type CropBox3dCorners = Extract<CropBox3dSpec, { readonly min: Point3Spec }>;
const CROP_BOX_3D_CORNER_OPTIONS = knownOptionKeys<CropBox3dCorners>({ min: true, max: true });
const CROP_3D_OPTIONS = knownOptionKeys<Crop3dSpec>({ cropBox: true, fitElements: true, fitRegion: true, fitModel: true, cropView: true, showCropBox: true });
const CROP_BOX_3D_OPTIONS = knownOptionKeys<Extract<CropBox3dSpec, { readonly center: Point3Spec }>>({ center: true, halfSize: true, rotationDeg: true });
const ENLARGED_PLAN_OPTIONS = knownOptionKeys<EnlargedPlanSpec>({
  parent: true, name: true, from: true, to: true, polygon: true, scale: true, label: true, showLabel: true, head: true, discipline: true,
  cutHeight: true, id: true, calloutId: true,
});
const CALLOUT_OPTIONS = knownOptionKeys<CalloutRefSpec>({
  view: true, target: true, from: true, to: true, polygon: true, head: true, label: true, showLabel: true, id: true,
});
const CALLOUT_BOUNDARY_OPTIONS = knownOptionKeys<CalloutBoundarySpec>({ from: true, to: true, polygon: true, head: true, showLabel: true, syncViewCrop: true });
const CROP_OPTIONS = knownOptionKeys<CropBoxSpec>({
  fit: true, from: true, to: true, cropPolygon: true, cropView: true, showCropBox: true, annotationCrop: true, annotationCropOffsetMm: true,
  depth: true, levelLeftExtMm: true, levelRightExtMm: true, headExt: true, tailExt: true, splitGap: true,
});
const VIEW_TEMPLATE_OPTIONS = knownOptionKeys<ViewTemplateSpec>({
  id: true, name: true, description: true, viewTypes: true, locks: true, discipline: true, browserGroup: true, scale: true, cutHeight: true,
  viewTop: true, viewTopRef: true, viewBottom: true, viewDepth: true, showFloorUnderlay: true, equipmentBelowBottom: true, detailLevel: true, visualStyle: true,
  surfaceColors: true, showHiddenLines: true, hiddenLineCategories: true, cutPattern: true, cutFill: true, embeddedBeyond: true, lineWeights: true,
  showLineCodes: true, offsetStackedRuns: true, stackedRunSpacingMm: true, stackedRunCallout: true, showReferenceDisciplines: true, referenceLabels: true, showOnly: true, showUnidentified: true, hideUnplacedMarks: true,
  symbolScale: true, hide: true, showClearanceOutlines: true, showClearanceLabels: true, hideDeviceMarks: true, partMarkFilter: true, typeMarkFallback: true, roomLabelFormat: true, hideDrafting: true, categoryOverrides: true, packProps: true,
  sourceLibraryId: true,
});
const SHEET_OPTIONS = knownOptionKeys<SheetSpec>({
  showAlignmentGuides: true, number: true, name: true, titleBlock: true, titleBlockRow: true, fields: true, discipline: true, group: true,
  numberingScope: true, sortOrder: true, id: true,
});
const SHEET_CHANGE_OPTIONS = knownOptionKeys<SetSheetSpec>({
  coordinateCitations: true, showAlignmentGuides: true, number: true, name: true, titleBlock: true, titleBlockRow: true, fields: true,
  fieldReplace: true, revisions: true, revisionPatch: true, discipline: true, group: true, numberingScope: true, sortOrder: true,
});
const PLACE_OPTIONS = knownOptionKeys<Exclude<NonNullable<Parameters<typeof documents.place>[5]>, string>>({
  offset: true, ruleLength: true, northArrowOffset: true, title: true,
});
const SCHEDULE_SECTION_OPTIONS = knownOptionKeys<ScheduleSectionSpec>({ sheet: true, at: true, maxHeight: true });
const SET_SCHEDULE_SECTION_OPTIONS = knownOptionKeys<Parameters<typeof documents.setScheduleSection>[2]>({ maxHeight: true, at: true });
const FIT_DIAGRAM_OPTIONS = knownOptionKeys<Parameters<typeof documents.fitDiagram>[2]>({ width: true, height: true });
const VIEWPORT_TITLE_OPTIONS = knownOptionKeys<Parameters<typeof documents.setViewportTitle>[2]>({ offset: true, ruleLength: true, title: true });
const NORTH_ARROW_OPTIONS = knownOptionKeys<Parameters<typeof documents.setViewportNorthArrow>[2]>({ show: true, offset: true });
const TAG_OPTIONS = knownOptionKeys<TagSpec>({
  view: true, element: true, at: true, anchor3d: true, template: true, fields: true, leader: true, leaderOverride: true, mask: true,
  textSizeMm: true, styleId: true, elbow: true, anchorT: true, anchorPoint: true, freeEnd: true, showDetailRef: true, detailViewId: true, id: true,
});
const DIMENSION_KEYS = { view: true, from: true, to: true, offset: true, textMove: true, mask: true, id: true } as const;
const DIMENSION_IN_VIEW_OPTIONS = knownOptionKeys<DimensionInViewSpec>({ ...DIMENSION_KEYS, refs: true, kind: true, direction: true });
const DIMENSION_3D_OPTIONS = knownOptionKeys<Dimension3dSpec>({ ...DIMENSION_KEYS, along: true, axis: true });

function view(ctx: ScriptContext, viewType: CreateView["viewType"], spec: CeilingViewSpec): string {
  if (viewType === "ceiling_plan") assertKnownOptions(spec, CEILING_VIEW_OPTIONS, "documents.ceilingView", HIDE_OPTION_NAMES);
  else assertKnownOptions<PlanViewSpec>(spec, PLAN_VIEW_OPTIONS, "documents.planView", HIDE_OPTION_NAMES);
  nameFits("View name", spec.name, VIEW_NAME_MAX_CHARS);
  const cropPolygon = spec.cropPolygon ? planPolyMm(spec.cropPolygon, "Crop polygon") : undefined;
  const { viewTemplate } = spec;
  const viewTemplateId = viewTemplate
    ? onWorking(ctx, "documents.planView", (m) => viewTemplateIn(m, viewTemplate).id)
    : undefined;
  const props: ViewProps = {
    level: levelName(ctx, spec.level),
    ...(viewTemplateId ? { viewTemplateId } : {}),
    ...(spec.discipline ? { discipline: spec.discipline } : {}),
    // A new structural floor plan starts on the compact notation; `documents.structuralAnnotation` turns it off or adds references.
    ...(spec.discipline === "structure" && viewType === "floor_plan" ? { structuralAnnotation: { notation: "compact" as const, references: [] } } : {}),
    ...(spec.scale ? { scale: spec.scale } : {}),
    ...(spec.cutHeight ? { cutHeightMm: mm(spec.cutHeight, "Cut height") } : {}),
    ...(spec.viewTop !== undefined ? { viewTopMm: mm(spec.viewTop, "View top") } : {}),
    ...(spec.viewTopRef !== undefined ? { viewTopRef: spec.viewTopRef } : {}),
    ...(spec.browserGroup !== undefined ? { browserGroup: spec.browserGroup } : {}),
    ...(spec.sortOrder !== undefined ? { sortOrder: spec.sortOrder } : {}),
    ...(spec.viewBottom !== undefined ? { viewBottomMm: mm(spec.viewBottom, "View bottom") } : {}),
    ...(spec.viewDepth !== undefined ? { viewDepthMm: mm(spec.viewDepth, "View depth") } : {}),
    ...(spec.showFloorUnderlay !== undefined ? { showFloorUnderlay: spec.showFloorUnderlay } : {}),
    ...(spec.equipmentBelowBottom !== undefined ? { equipmentBelowBottom: spec.equipmentBelowBottom } : {}),
    ...(spec.detailLevel ? { detailLevel: spec.detailLevel } : {}),
    ...(spec.visualStyle ? { visualStyle: spec.visualStyle } : {}),
    ...(spec.surfaceColors !== undefined ? { surfaceColors: spec.surfaceColors } : {}),
    ...(spec.showLineCodes !== undefined ? { showLineCodes: spec.showLineCodes } : {}),
    ...(spec.offsetStackedRuns !== undefined ? { offsetStackedRuns: spec.offsetStackedRuns } : {}),
    ...(spec.stackedRunSpacingMm !== undefined ? { stackedRunSpacingMm: spec.stackedRunSpacingMm } : {}),
    ...(spec.stackedRunCallout !== undefined ? { stackedRunCallout: spec.stackedRunCallout } : {}),
    ...(spec.showReferenceDisciplines ? { showReferenceDisciplines: [...spec.showReferenceDisciplines] } : {}),
    ...(spec.referenceLabels ? { referenceLabels: [...spec.referenceLabels] } : {}),
    ...(spec.showOnly ? { showOnlyDisciplines: [...spec.showOnly] } : {}),
    ...(spec.showUnidentified !== undefined ? { showOnlyUnidentified: spec.showUnidentified } : {}),
    ...(spec.hideUnplacedMarks !== undefined ? { hideUnplacedMarks: spec.hideUnplacedMarks } : {}),
    ...(spec.symbolScale !== undefined ? { symbolScale: spec.symbolScale } : {}),
    ...(spec.hide ? { hiddenCategories: spec.hide } : {}),
    ...(spec.hideDrafting ? { hideDrafting: [...spec.hideDrafting] } : {}),
    ...(spec.hideElements ? { hiddenElementIds: [...spec.hideElements] } : {}),
    ...(spec.showClearanceOutlines !== undefined ? { showClearanceOutlines: spec.showClearanceOutlines } : {}),
    ...(spec.showClearanceLabels !== undefined ? { showClearanceLabels: spec.showClearanceLabels } : {}),
    ...(spec.hideDeviceMarks !== undefined ? { hideDeviceMarks: spec.hideDeviceMarks } : {}),
    ...(spec.partMarkFilter !== undefined ? { partMarkFilter: spec.partMarkFilter } : {}),
    ...(spec.typeMarkFallback !== undefined ? { typeMarkFallback: spec.typeMarkFallback } : {}),
    ...(spec.roomLabelFormat !== undefined ? { roomLabelFormat: spec.roomLabelFormat } : {}),
    ...(spec.categoryOverrides ? { categoryOverrides: toCategoryOverrides(spec.categoryOverrides) } : {}),
    ...(cropPolygon ? { cropPolygon } : {}),
  };
  const viewId = spec.id ?? ctx.id("view");
  const crop = spec.crop
    ? {
        min: { x: Math.min(mm(spec.crop.from.x, "Crop x"), mm(spec.crop.to.x, "Crop x")), y: Math.min(mm(spec.crop.from.y, "Crop y"), mm(spec.crop.to.y, "Crop y")) },
        max: { x: Math.max(mm(spec.crop.from.x, "Crop x"), mm(spec.crop.to.x, "Crop x")), y: Math.max(mm(spec.crop.from.y, "Crop y"), mm(spec.crop.to.y, "Crop y")) },
      }
    : undefined;
  ctx.edit({ type: "create_view", viewId, name: spec.name, viewType, ...(crop ? { crop } : {}), props });
  return viewId;
}

function verticalView(ctx: ScriptContext, viewType: "section" | "elevation", spec: VerticalViewSpec): string {
  assertKnownOptions(spec, VERTICAL_VIEW_OPTIONS, `documents.${viewType}View`, HIDE_CATEGORY_NAMES);
  if (spec.markOnSourceOnly && !spec.referencingView) throw new ScriptRunError("markOnSourceOnly requires referencingView.");
  const viewId = spec.id ?? ctx.id("view");
  const start = { x: mm(spec.from.x, `${viewType} start x`), y: mm(spec.from.y, `${viewType} start y`) };
  const end = { x: mm(spec.to.x, `${viewType} end x`), y: mm(spec.to.y, `${viewType} end y`) };
  const depthMm = spec.depth ? mm(spec.depth, `${viewType} depth`) : 20 * 304.8;
  const crop = spec.crop
    ? {
        min: { x: Math.min(mm(spec.crop.from.x, "Crop x"), mm(spec.crop.to.x, "Crop x")), y: Math.min(mm(spec.crop.from.y, "Crop y"), mm(spec.crop.to.y, "Crop y")) },
        max: { x: Math.max(mm(spec.crop.from.x, "Crop x"), mm(spec.crop.to.x, "Crop x")), y: Math.max(mm(spec.crop.from.y, "Crop y"), mm(spec.crop.to.y, "Crop y")) },
      }
    : undefined;
  const props: ViewProps = {
    ...(spec.level ? { level: levelName(ctx, spec.level) } : {}),
    ...(spec.markerLevelId !== undefined ? { markerLevelId: spec.markerLevelId } : {}),
    ...(spec.discipline ? { discipline: spec.discipline } : {}),
    ...(spec.browserGroup !== undefined ? { browserGroup: spec.browserGroup } : {}),
    ...(spec.sortOrder !== undefined ? { sortOrder: spec.sortOrder } : {}),
    ...(spec.scale ? { scale: spec.scale } : {}),
    ...(spec.hide ? { hiddenCategories: spec.hide } : {}),
    ...(spec.categoryOverrides ? { categoryOverrides: toCategoryOverrides(spec.categoryOverrides) } : {}),
    ...(spec.levelLeftExtMm !== undefined ? { levelLeftExtMm: spec.levelLeftExtMm } : {}),
    ...(spec.levelRightExtMm !== undefined ? { levelRightExtMm: spec.levelRightExtMm } : {}),
    section: {
      start,
      end,
      direction: spec.direction ?? 1,
      depthMm,
      ...(spec.headExt !== undefined ? { headExtMm: mm(spec.headExt, "Section head extension") } : {}),
      ...(spec.tailExt !== undefined ? { tailExtMm: mm(spec.tailExt, "Section tail extension") } : {}),
      ...(spec.splitGap !== undefined ? { splitGap: spec.splitGap } : {}),
      ...(spec.referencingView ? { referencingViewId: spec.referencingView } : {}),
      ...(spec.markOnSourceOnly ? { markOnSourceOnly: true } : {}),
      ...(spec.showInDisciplines ? { showInDisciplines: [...spec.showInDisciplines] } : {}),
    },
  };
  ctx.edit({ type: "create_view", viewId, name: spec.name, viewType, ...(crop ? { crop } : {}), props });
  return viewId;
}

/** Named linked-model display presets for `documents.setLinkedDisplay`. `"architectural_halftone"` aliases `"background_halftone"` (halftone with thin muted cut/beyond pens). */
export type LinkedDisplayPresetName = ReferenceDisplayPreset | "architectural_halftone";

export interface SetLinkedDisplaySpec {
  /** View id or name, or a list of views to configure (plans, sections, elevations, 3D views). */
  readonly views: string | readonly string[];
  /** Linked model placement id/modelId, list of ids, or `"all"` (every linked model attached to the run or already referenced by each view). Default `"all"`. */
  readonly links?: string | readonly string[] | "all";
  /** Preset name (`"background_halftone"`, `"architectural_halftone"`, `"halftone"`, `"underlay"`, `"transparent"`, `"normal"`, `"hidden"`). */
  readonly preset: LinkedDisplayPresetName;
  /** Optional cut-line pen override (`"thin" | "medium" | "wide" | "heavy"`). */
  readonly cutPen?: LineWeight;
  /** Optional beyond/projection-line pen override (`"thin" | "medium" | "wide" | "heavy"`). */
  readonly beyondPen?: LineWeight;
  /** Optional 3D transparency percentage override (0–90). */
  readonly transparencyPct?: number;
  /** Optional per-IFC-category visibility/halftone overrides (e.g. `{ IFCCOVERING: { visible: false } }`). */
  readonly categories?: ReferenceDisplay["categories"];
}

export interface SetLinkedDisplayResult {
  readonly preset: ReferenceDisplayPreset;
  readonly views: readonly { readonly viewId: string; readonly viewName: string; readonly links: readonly string[] }[];
  readonly updatedCount: number;
}

const SET_LINKED_DISPLAY_OPTIONS = knownOptionKeys<SetLinkedDisplaySpec>({
  views: true, links: true, preset: true, cutPen: true, beyondPen: true, transparencyPct: true, categories: true,
});

function setLinkedDisplayImpl(ctx: ScriptContext, spec: SetLinkedDisplaySpec): SetLinkedDisplayResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError('documents.setLinkedDisplay needs { views, preset, links? }, e.g. { views: "L1 Power", preset: "background_halftone" }.');
  }
  assertKnownOptions(spec, SET_LINKED_DISPLAY_OPTIONS, "documents.setLinkedDisplay");
  const normalizedPreset: ReferenceDisplayPreset | undefined =
    spec.preset === "architectural_halftone"
      ? "background_halftone"
      : (REFERENCE_DISPLAY_PRESETS as readonly string[]).includes(spec.preset)
        ? (spec.preset as ReferenceDisplayPreset)
        : undefined;
  if (!normalizedPreset) {
    throw new ScriptRunError(`documents.setLinkedDisplay: unknown preset "${String(spec.preset)}". Use one of ${[...REFERENCE_DISPLAY_PRESETS, "architectural_halftone"].join(", ")}.`);
  }
  if (spec.cutPen !== undefined && !(LINE_WEIGHTS as readonly string[]).includes(spec.cutPen)) {
    throw new ScriptRunError(`documents.setLinkedDisplay: cutPen must be one of ${LINE_WEIGHTS.join(", ")}.`);
  }
  if (spec.beyondPen !== undefined && !(LINE_WEIGHTS as readonly string[]).includes(spec.beyondPen)) {
    throw new ScriptRunError(`documents.setLinkedDisplay: beyondPen must be one of ${LINE_WEIGHTS.join(", ")}.`);
  }
  const viewRefs = typeof spec.views === "string" ? [spec.views] : [...spec.views];
  if (viewRefs.length === 0) throw new ScriptRunError("documents.setLinkedDisplay needs at least one view id or name.");

  const sources = sliceOf(ctx)?.linkedSources ?? [];
  const attachedLinks = [...new Set(sources.map((s) => s.linkId ?? s.modelId))];
  const linksArg = spec.links ?? "all";
  const explicitLinks = linksArg === "all"
    ? null
    : (typeof linksArg === "string" ? [linksArg] : [...linksArg]).map((l) => linkedDisplayTarget(ctx, "documents.setLinkedDisplay", l).linkId);
  if (explicitLinks && explicitLinks.length === 0) {
    throw new ScriptRunError('documents.setLinkedDisplay: pass at least one link id or "all".');
  }

  const basePreset = referencePresetDisplay(normalizedPreset);
  const viewsOut: { readonly viewId: string; readonly viewName: string; readonly links: readonly string[] }[] = [];
  let updatedCount = 0;

  for (const viewRef of viewRefs) {
    const view = onWorking(ctx, "documents.setLinkedDisplay", (m) => viewIn(m, viewRef, "view"));
    if (!LINKED_DISPLAY_VIEW_TYPES.has(view.viewType)) {
      throw new ScriptRunError(`documents.setLinkedDisplay: "${view.name}" is a ${view.viewType.replace(/_/g, " ")} view; linked models draw only in plans, sections, elevations and 3D views.`);
    }
    const existingRefs = view.props?.references ?? {};
    const targetLinks = explicitLinks ?? [...new Set([...attachedLinks, ...Object.keys(existingRefs)])];
    if (targetLinks.length === 0) {
      throw new ScriptRunError(`documents.setLinkedDisplay: no linked models found for "${view.name}". Set reads.linked: true or pass explicit link ids in \`links\`.`);
    }
    let nextRefs: Readonly<Record<string, ReferenceDisplay>> = existingRefs;
    for (const linkId of targetLinks) {
      const merged = withPens(basePreset, existingRefs[linkId]);
      const candidate: ReferenceDisplay = {
        ...merged,
        ...(spec.cutPen !== undefined ? { cutPen: spec.cutPen } : {}),
        ...(spec.beyondPen !== undefined ? { beyondPen: spec.beyondPen } : {}),
        ...(spec.transparencyPct !== undefined ? { transparencyPct: spec.transparencyPct } : {}),
        ...(spec.categories !== undefined ? { categories: spec.categories } : {}),
      };
      const parsed = referenceDisplaySchema.safeParse(candidate);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new ScriptRunError(`documents.setLinkedDisplay: invalid display for "${linkId}": ${issue?.message ?? "invalid"}.`);
      }
      nextRefs = withReferenceDisplay(nextRefs, linkId, parsed.data as ReferenceDisplay);
    }
    if (canonicalJson(nextRefs) !== canonicalJson(existingRefs)) {
      ctx.edit({ type: "set_view_properties", viewId: view.id, props: { references: nextRefs } });
      updatedCount += 1;
    }
    viewsOut.push({ viewId: view.id, viewName: view.name, links: targetLinks });
  }

  return { preset: normalizedPreset, views: viewsOut, updatedCount };
}

/** Views a linked model draws in: plans, sections, elevations and 3D views. */
const LINKED_DISPLAY_VIEW_TYPES: ReadonlySet<string> = new Set(["floor_plan", "ceiling_plan", "section", "elevation", "three_d"]);

function setLinkedElementsHidden(ctx: ScriptContext, helper: string, viewRef: string, link: unknown, globalIds: unknown, hide: boolean): readonly string[] {
  const { linkId, source } = linkedDisplayTarget(ctx, helper, link);
  let ids: readonly string[] | "all";
  if (!hide && globalIds === undefined) ids = "all";
  else {
    if (!Array.isArray(globalIds) || globalIds.length === 0) throw new ScriptRunError(`${helper}: give \`globalIds\`, the IFC GlobalIds of the linked elements (ctx.model.linkedElements()[i].globalId).`);
    if (globalIds.length > MAX_REFERENCE_HIDDEN_ELEMENTS) throw new ScriptRunError(`${helper}: at most ${MAX_REFERENCE_HIDDEN_ELEMENTS} GlobalIds at a time.`);
    ids = Array.from(globalIds, (g: unknown) => {
      const parsed = linkedGlobalIdSchema.safeParse(typeof g === "string" ? g.trim() : g);
      if (!parsed.success) throw new ScriptRunError(`${helper}: ${JSON.stringify(g)} is not an IFC GlobalId (1 to 64 characters, no spaces).`);
      return parsed.data;
    });
  }
  const view = onWorking(ctx, helper, (m) => viewIn(m, viewRef, "view"));
  if (!LINKED_DISPLAY_VIEW_TYPES.has(view.viewType)) throw new ScriptRunError(`${helper}: "${view.name}" is a ${view.viewType.replace(/_/g, " ")} view; linked models draw only in plans, sections, elevations and 3D views.`);
  const stored = view.props?.references?.[linkId];
  // Nothing stored and nothing to show again: leave the view as it is.
  if (!stored && !hide) return [];
  const discipline = source?.discipline ?? "architecture";
  const next = withHiddenLinkedElements(stored, ids, hide, { surface: referenceSurfaceOf(view), discipline });
  const hidden = next.hiddenElements ?? [];
  if (hidden.length > MAX_REFERENCE_HIDDEN_ELEMENTS) throw new ScriptRunError(`${helper}: "${view.name}" would hide ${hidden.length} elements of ${linkId}; one view hides at most ${MAX_REFERENCE_HIDDEN_ELEMENTS} per linked model. Hide their IFC category instead.`);
  if (canonicalJson(next) !== canonicalJson(stored ?? null)) {
    ctx.edit({ type: "set_view_properties", viewId: view.id, props: { references: withReferenceDisplay(view.props?.references, linkId, next) } });
  }
  return hidden;
}

function viewIn(model: Pick<ModelState, "elements">, ref: string, what: string): ViewElement {
  const direct = model.elements[ref];
  if (direct?.kind === "view") return direct;
  const key = ref.trim().toLowerCase();
  const named = Object.values(model.elements).find((e): e is ViewElement => e.kind === "view" && e.name.trim().toLowerCase() === key);
  if (!named) throw new ScriptRunError(`No ${what} "${ref}" in what the script reads (give its id, or add views to reads.kinds).`);
  return named;
}

/** A name the kernel would refuse for its length, refused here in words that give the limit. */
function nameFits(what: string, value: string, max: number): void {
  const n = value.trim().length;
  if (n > max) throw new ScriptRunError(`${what} "${value.trim().slice(0, 40)}…" is ${n} characters; the most is ${max}. Shorten it.`);
}

/** A column width the kernel would refuse, refused here in the model's paper units, with the `widthMm` it was given and the range it takes. */
function checkStaticColumns(table: string, columns: StaticTableSpec["columns"], units: UnitSystem): void {
  for (const c of columns) {
    if (c.widthMm === undefined) continue;
    if (!(c.widthMm >= STATIC_TABLE_COLUMN_MIN_MM && c.widthMm <= STATIC_TABLE_COLUMN_MAX_MM)) {
      const min = paperLengthText(STATIC_TABLE_COLUMN_MIN_MM, units);
      const max = paperLengthText(STATIC_TABLE_COLUMN_MAX_MM, units);
      throw new ScriptRunError(`Static table "${table}" column "${c.key}" is ${paperLengthText(c.widthMm, units)} wide (widthMm: ${c.widthMm}); a column is ${min} to ${max} (widthMm ${STATIC_TABLE_COLUMN_MIN_MM} to ${STATIC_TABLE_COLUMN_MAX_MM}). For a wider column, split it in two or use a sheet note (drafting.note).`);
    }
  }
}

/** Stored rows can hold cells a script doesn't write (a length label); a target is matched on the cells it names. */
function staticRowIndex(table: string, rows: readonly StaticScheduleRow[], ref: StaticTableRowRef, what: string): number {
  if (typeof ref === "number") {
    if (!Number.isInteger(ref) || ref < 0 || ref >= rows.length) throw new ScriptRunError(`${what}: static table "${table}" has rows 0 to ${rows.length - 1}, not row ${ref}.`);
    return ref;
  }
  const want = Object.entries(ref);
  if (want.length === 0) throw new ScriptRunError(`${what}: give a row index or at least one cell value to find the row by.`);
  const hits = rows.flatMap((r, i) => (want.every(([k, v]) => r[k] === v) ? [i] : []));
  const [hit] = hits;
  if (hit === undefined || hits.length !== 1) {
    throw new ScriptRunError(`${what}: ${hits.length === 0 ? "no row" : `${hits.length} rows (${hits.join(", ")})`} of static table "${table}" ${hits.length === 0 ? "has" : "have"} ${want.map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(" and ")}. Pick exactly one row, by more cells or by its index.`);
  }
  return hit;
}

function staticCells(table: string, keys: ReadonlySet<string>, row: StaticTableRow, what: string): StaticTableRow {
  for (const [k, v] of Object.entries(row)) {
    if (!keys.has(k)) throw new ScriptRunError(`${what}: static table "${table}" has no column "${k}". Its columns: ${[...keys].join(", ")}.`);
    if (!(v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)))) {
      throw new ScriptRunError(`${what}: column "${k}" takes text, a number, true/false or null.`);
    }
  }
  return { ...row };
}

function titleBlockOf(sheet: Sheet): Pick<SheetSummary, "titleBlock" | "titleBlockSource" | "titleBlockRow" | "paperMm"> {
  const inUse = sheetTitleBlock(sheet);
  return {
    titleBlock: inUse.name,
    titleBlockSource: inUse.source,
    titleBlockRow: inUse.source === "library" ? { id: inUse.rowId, revision: inUse.revision } : null,
    paperMm: { x: inUse.paperMm.x, y: inUse.paperMm.y },
  };
}

function sheetSummaryOf(model: ModelState, sheet: Sheet): SheetSummary {
  return {
    id: sheet.id,
    number: sheet.number,
    title: sheet.title,
    discipline: typeof sheet.props?.discipline === "string" ? sheet.props.discipline : null,
    group: typeof sheet.props?.group === "string" ? sheet.props.group : null,
    numberingScope: sheetNumberingScopeOf(sheet),
    sortOrder: typeof sheet.props?.sortOrder === "number" ? sheet.props.sortOrder : null,
    // A library title block prints in place of the built-in one every sheet still stores.
    ...titleBlockOf(sheet),
    fields: { ...(sheet.props?.fields ?? {}) },
    viewportCount: sheetViewports(model, sheet).length,
  };
}

interface TemplateScheduleSpec {
  readonly template: string;
  readonly name: string;
  readonly filters?: readonly ScheduleFilter[];
  readonly id?: string;
}

/** What a submittal or one of its items is offered for (`documents.addSubmittal`). */
export interface SubmittalBasisSpec {
  readonly elementIds?: readonly string[];
  readonly typeIds?: readonly string[];
  readonly requirementRefs?: readonly string[];
}
function basisCommand(b: SubmittalBasisSpec): Record<string, string[]> {
  return {
    ...(b.elementIds?.length ? { elementIds: [...b.elementIds] } : {}),
    ...(b.typeIds?.length ? { typeIds: [...b.typeIds] } : {}),
    ...(b.requirementRefs?.length ? { requirementRefs: [...b.requirementRefs] } : {}),
  };
}
/** What `documents.submittalCoverage` takes. */
export interface SubmittalCoverageInput {
  readonly scope: SubmittalCoverageScope;
  /** Flag an in-scope product type as long-lead when its stored, sourced lead time (from `parts.setLeadTime`) exceeds this. Absent: nothing is flagged long-lead. */
  readonly longLeadOver?: { readonly weeks: number };
}

/** What `documents.submittalCoverageSchedule` takes. */
export interface SubmittalCoverageScheduleInput {
  /** Only these product type ids. Omitted: not filtered by type id. Empty list: no rows. */
  readonly typeIds?: readonly string[];
  /** Only these part categories. Omitted: every part category. Empty list: no rows. */
  readonly categories?: readonly PartCategory[];
  /** Only these object classes (and subclasses). Omitted: derived from `categories` or all part classes. */
  readonly classes?: readonly string[];
  /** Only these family names. Omitted: every family. Empty list: no rows. */
  readonly families?: readonly string[];
  /** Highlight long-lead types whose stored, sourced lead time exceeds this. Absent: no lead-time columns. */
  readonly longLeadOver?: { readonly weeks: number };
  readonly name?: string;
  readonly id?: string;
}

const COVERAGE_THRESHOLD_OPTIONS = knownOptionKeys<{ readonly weeks: number }>({ weeks: true });
const COVERAGE_OPTIONS = knownOptionKeys<SubmittalCoverageInput>({ scope: true, longLeadOver: true });
const COVERAGE_SCOPE_OPTIONS = knownOptionKeys<SubmittalCoverageScope>({ typeIds: true, elementIds: true, categories: true, classes: true, requirementRefs: true });
const LINE_REVIEW_OPTIONS = knownOptionKeys<SubmittalLineReviewInput>({ submittalId: true, lines: true, cover: true, selection: true, catalog: true, condition: true, pages: true });
const COVERAGE_SCHEDULE_OPTIONS = knownOptionKeys<SubmittalCoverageScheduleInput>({ typeIds: true, categories: true, classes: true, families: true, longLeadOver: true, name: true, id: true });

function coverageLongLeadWeeks(helper: string, longLeadOver: { readonly weeks: number } | undefined): number | undefined {
  if (longLeadOver === undefined) return undefined;
  if (typeof longLeadOver !== "object" || longLeadOver === null || Array.isArray(longLeadOver)) {
    throw new ScriptRunError(`${helper}: longLeadOver must be { weeks: number }.`);
  }
  assertKnownOptions(longLeadOver, COVERAGE_THRESHOLD_OPTIONS, `${helper}.longLeadOver`);
  const { weeks } = longLeadOver;
  if (typeof weeks !== "number" || !Number.isFinite(weeks) || weeks < 0) {
    throw new ScriptRunError(`${helper}: longLeadOver.weeks must be a number of weeks, 0 or more.`);
  }
  return weeks;
}
const LINE_OPTIONS = knownOptionKeys<SubmittalLineReviewInput["lines"][number]>({ id: true, label: true, partIds: true, typeId: true, variantId: true, quantity: true, need: true });
const PAGE_PIN_OPTIONS = knownOptionKeys<SubmittalPagePin>({ page: true, digest: true, documentId: true, label: true, role: true });
const REVISION_COMPARE_OPTIONS = knownOptionKeys<SubmittalRevisionCompareInput>({ previous: true, current: true, reviewDate: true, selection: true, catalog: true, condition: true });
const REVISION_SIDE_OPTIONS = knownOptionKeys<SubmittalRevisionCompareInput["previous"]>({ submittalId: true, revision: true, lines: true, cover: true, documents: true, pages: true });
const REVISION_DOCUMENT_OPTIONS = knownOptionKeys<NonNullable<SubmittalRevisionCompareInput["previous"]["documents"]>[number]>({ id: true, label: true, validFrom: true, validUntil: true });

const SPEC_DRAFT_OPTIONS = knownOptionKeys<BrandNeutralSpecDraftInput>({
  elementIds: true, typeIds: true, title: true, requirements: true, expectedFields: true,
  directions: true, tolerances: true, requirementRefs: true, basisOfDesignNotes: true, revision: true,
});
const SPEC_EXPLICIT_REQ_OPTIONS = knownOptionKeys<SpecExplicitRequirement>({
  key: true, label: true, category: true, direction: true, value: true, unit: true,
  allowedValues: true, tolerance: true, connection: true, notes: true,
});
const SPEC_EXPECTED_FIELD_OPTIONS = knownOptionKeys<SpecExpectedField>({
  key: true, label: true, category: true, direction: true, unit: true,
});
const SPEC_TOLERANCE_OPTIONS = knownOptionKeys<SpecTolerance>({ plusMinus: true, percent: true });
const SUBSTITUTION_CHECK_OPTIONS = knownOptionKeys<SubstitutionCheckInput>({
  specDraft: true, elementIds: true, typeIds: true, title: true, requirements: true, expectedFields: true,
  directions: true, tolerances: true, requirementRefs: true, basisOfDesignNotes: true, revision: true, proposed: true,
});
const PROPOSED_SUBSTITUTE_OPTIONS = knownOptionKeys<ProposedSubstituteInput>({
  label: true, submittalId: true, itemId: true, values: true, connections: true, catalog: true, variantId: true, condition: true, notes: true,
});
const PROPOSED_CONNECTION_OPTIONS = knownOptionKeys<ProposedConnectionInput>({
  portId: true, label: true, domain: true, systemKind: true, shape: true, widthMm: true, heightMm: true, diameterMm: true,
  width: true, height: true, diameter: true, flow: true, flowDirection: true, role: true, endType: true,
  poles: true, continuous: true, loadClass: true, attributes: true,
});

function validateSpecDraftNestedOptions(spec: Partial<BrandNeutralSpecDraftInput>, helper: string): void {
  if (spec.requirements !== undefined) {
    if (!Array.isArray(spec.requirements)) throw new ScriptRunError(`${helper}: requirements must be a list.`);
    for (let i = 0; i < spec.requirements.length; i++) {
      const r: unknown = spec.requirements[i];
      if (typeof r !== "object" || r === null || Array.isArray(r)) throw new ScriptRunError(`${helper}: requirements[${i}] must be an object.`);
      assertKnownOptions(r, SPEC_EXPLICIT_REQ_OPTIONS, `${helper} requirements[${i}]`);
      const tol = (r as SpecExplicitRequirement).tolerance;
      if (tol !== undefined) {
        if (typeof tol !== "object" || tol === null || Array.isArray(tol)) throw new ScriptRunError(`${helper}: requirements[${i}].tolerance must be an object.`);
        assertKnownOptions(tol, SPEC_TOLERANCE_OPTIONS, `${helper} requirements[${i}].tolerance`);
      }
    }
  }
  if (spec.expectedFields !== undefined) {
    if (!Array.isArray(spec.expectedFields)) throw new ScriptRunError(`${helper}: expectedFields must be a list.`);
    for (let i = 0; i < spec.expectedFields.length; i++) {
      const f: unknown = spec.expectedFields[i];
      if (typeof f === "string") continue;
      if (typeof f !== "object" || f === null || Array.isArray(f)) throw new ScriptRunError(`${helper}: expectedFields[${i}] must be a string or object.`);
      assertKnownOptions(f, SPEC_EXPECTED_FIELD_OPTIONS, `${helper} expectedFields[${i}]`);
    }
  }
  if (spec.tolerances !== undefined) {
    if (typeof spec.tolerances !== "object" || spec.tolerances === null || Array.isArray(spec.tolerances)) {
      throw new ScriptRunError(`${helper}: tolerances must be a record.`);
    }
    for (const [k, tol] of Object.entries(spec.tolerances)) {
      if (typeof tol !== "object" || tol === null || Array.isArray(tol)) throw new ScriptRunError(`${helper}: tolerances.${k} must be an object.`);
      assertKnownOptions(tol, SPEC_TOLERANCE_OPTIONS, `${helper} tolerances.${k}`);
    }
  }
}

function validatePagePins(pages: unknown, where: string): void {
  if (pages === undefined) return;
  if (!Array.isArray(pages)) throw new ScriptRunError(`${where}: pages must be a list of pinned pages.`);
  for (const entry of pages) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new ScriptRunError(`${where}: each page is an object.`);
    assertKnownOptions(entry, PAGE_PIN_OPTIONS, `${where} page`);
  }
}

const EXPORT_MODEL_OPTIONS = knownOptionKeys<ExportModelSpec>({
  format: true, scope: true, label: true, fileName: true, detail: true, centerAtOrigin: true, unit: true,
  upAxis: true, version: true, mode: true, points: true, columns: true, zip: true, questions: true, findings: true, metrics: true, series: true, designValue: true, metricSections: true, recordEvidenceIds: true, schema: true, include4d: true, zones: true, options: true,
});
const EXPORT_REPORT_OPTIONS = knownOptionKeys<ExportReportSpec>({
  format: true,
  scope: true,
  levelId: true,
  viewId: true,
  sheetId: true,
  schema: true,
  include4d: true,
  detail: true,
  centerAtOrigin: true,
  unit: true,
  upAxis: true,
  version: true,
  mode: true,
  scaleDenominator: true,
  options: true,
});
const EXPORT_REPORT_SCOPE_KEYS = new Set(["level", "elements", "view", "sheet"]);
const BCF_TOPIC_OPTIONS = knownOptionKeys<Pick<ExportModelSpec, "questions">>({ questions: true });
const CAD_OPENING_OPTIONS = knownOptionKeys<OpeningFromCadSpec>({
  underlay: true, line: true, wall: true, openingLayers: true, height: true, sill: true, tolerance: true, id: true, mark: true,
});
const BCF_IMPORT_PREVIEW_OPTIONS = knownOptionKeys<Pick<BcfImportScriptOptions, "projectId">>({ projectId: true });
const BCF_IMPORT_APPLY_OPTIONS = knownOptionKeys<BcfImportScriptOptions>({ projectId: true, topics: true });
const SITE_SUMMARY_SHEET_OPTIONS = knownOptionKeys<SiteSummarySheetSpec>({
  number: true,
  name: true,
  id: true,
  parcelId: true,
  sources: true,
  proForma: true,
  showAmounts: true,
  carbon: true,
  options: true,
  risk: true,
  units: true,
  refresh: true,
});
const SITE_SUMMARY_RISK_OPTIONS = knownOptionKeys<RiskReportSpec>({
  sources: true,
  clashes: true,
  bucket: true,
  levels: true,
  rooms: true,
  units: true,
  orderBy: true,
  maxBuckets: true,
  changes: true,
});
const CHANGE_SUMMARY_SHEET_OPTIONS = knownOptionKeys<ChangeSummarySheetSpec>({
  number: true,
  name: true,
  id: true,
  titleBlock: true,
  discipline: true,
  group: true,
  sortOrder: true,
  change: true,
  from: true,
  to: true,
  priced: true,
  showAmounts: true,
  carbon: true,
  sheetSet: true,
  sheetSetPosition: true,
});
const SPOT_ELEVATION_OPTIONS = knownOptionKeys<SpotElevationSpec>({ elementId: true, anchor: true, label: true });
const SPOT_LABEL_OPTIONS = knownOptionKeys<NonNullable<SpotElevationSpec["label"]>>({ view: true, head: true, id: true });
const TEMPLATE_OPTIONS = knownOptionKeys<TemplateScheduleSpec>({ template: true, name: true, filters: true, id: true });
const DIMENSION_TEXT_CHANGE_OPTIONS = knownOptionKeys<Parameters<typeof documents.updateDimensionText>[2]>({ textMove: true, mask: true });

function templateDefinition(spec: TemplateScheduleSpec): ScheduleDefinitionV2 {
  assertKnownOptions(spec, TEMPLATE_OPTIONS, "documents.schedule (template form)");
  const template = scheduleTemplatesOf().find((row) => row.id === spec.template);
  if (!template) throw new ScriptRunError(`No enabled schedule template "${spec.template}". Choose an id from documents.scheduleTemplates(ctx).`);
  const { definition } = template;
  return { ...definition, name: spec.name, filters: [...definition.filters, ...(spec.filters ?? [])] };
}

const columnId = (path: string) => path.replace(/[^A-Za-z0-9_]+/g, "_").slice(0, 80) || "column";

function fieldTotalRule(field: ReturnType<ReturnType<typeof fieldProviderRegistry>["field"]>) {
  if (!field) return undefined;
  const rule = scheduleAggregation(field.valueType, field.kind, field.aggregation);
  return rule === "none" ? undefined : rule;
}

function classDefinition(spec: ClassScheduleSpec, model: ModelState): ScheduleDefinitionV2 {
  const registry = fieldProviderRegistry();
  const known = (path: string) => spec.classes.some((c) => registry.field(c, path) !== undefined || registry.describePath(c, path).ok);
  const used = new Set<string>();
  const columns = spec.columns.map((c): ScheduleColumnDef => {
    if (typeof c !== "string") return c;
    let id = columnId(c);
    for (let n = 2; used.has(id); n++) id = `${columnId(c)}_${n}`;
    used.add(id);
    const field = known(c);
    const total = spec.totals && (field
      ? spec.classes.some((cls) => fieldTotalRule(registry.field(cls, c)) !== undefined)
      : fieldTotalRule(storedScheduleQuantityField(registry, model.elements, spec.classes, c)) !== undefined);
    return { id, kind: field ? "field" : "parameter", path: c, ...(total ? { total: true } : {}) };
  });
  const levels = spec.levels?.filter((l) => l.trim().length > 0) ?? [];
  const raw = {
    name: spec.name,
    source: { kind: "classes" as const, classes: [...spec.classes], includeSubclasses: spec.includeSubclasses ?? true, ...(levels.length > 0 ? { scope: { levels } } : {}) },
    columns,
    filters: [...(spec.filters ?? [])],
    sort: (spec.sort ?? []).map((s) => (typeof s === "string" ? { path: s, direction: "asc" as const } : s)),
    groups: [...(spec.groups ?? [])],
    grandTotals: spec.totals ?? false,
    itemize: spec.itemize ?? true,
    ...(spec.showAutoCount === false ? { showAutoCount: false } : {}),
    presentation: { kind: "list" as const },
    display: { textSizeMm: 2.38, emptyText: "NONE", ...(spec.graphics ? { graphics: spec.graphics } : {}) },
    ...(spec.footerNotes && spec.footerNotes.length > 0 ? { footerNotes: [...spec.footerNotes] } : {}),
  };
  return normalizeScheduleDefinitionV2(raw) as ScheduleDefinitionV2;
}

/**
 * A one-category schedule takes one of the v1 categories. Anything else
 * (`"door"`, a class name, nothing) is refused in words that give the
 * `classes` form that would work, instead of failing on a schema path.
 */
function refuseScheduleCategory(category: unknown): void {
  if (typeof category === "string" && (SCHEDULE_CATEGORIES as readonly string[]).includes(category)) return;
  const want = typeof category === "string" ? category.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
  const singular = want.replace(/s$/, "");
  const named = (id: string, label: string) => [want, singular].some((w) => w.length > 0 && (id.split(".").pop() === w || id === w || label.toLowerCase().replace(/\s+/g, "_") === w));
  const classes = want ? [...new Set(fieldProviderRegistry().listClasses().filter((c) => named(c.id, c.label)).map((c) => c.id))].sort() : [];
  const what = typeof category === "string" ? `has no category ${JSON.stringify(category.slice(0, 80))}.` : "needs `classes` (any class: rooms, doors, spaces…) or `category`.";
  const instead =
    classes.length === 1
      ? ` Use classes: [${JSON.stringify(classes[0])}] instead of category. documents.scheduleFields(ctx) lists the available columns.`
      : classes.length > 1
        ? ` Choose the intended class in documents.scheduleFields(ctx), then pass its id in classes: ${classes.map((c) => JSON.stringify(c)).join(", ")}.`
        : " To list any other class, give classes instead; documents.scheduleFields(ctx) lists every class.";
  throw new ScriptRunError(`documents.schedule ${what}${instead} category takes: ${SCHEDULE_CATEGORIES.join(", ")}.`);
}

function rowsOut(
  name: string,
  set: RowSet,
  session: ReturnType<typeof openScheduleWithFallback>,
  def: ScheduleDefinitionV2,
  unitSystem: "imperial" | "metric" | undefined,
  unitMode: "si" | "display" = "si",
): ScheduleRows {
  const profile = scheduleProfile(def, unitSystem);
  const defById = new Map(def.columns.map((c) => [c.id, c]));
  const columns = set.columns.map((c) => {
    const colDef = defById.get(c.id);
    const resolvedUnit = scheduleColumnDisplayUnit(c, colDef, profile);
    return {
      id: c.id,
      heading: c.heading,
      valueType: c.valueType,
      ...(c.quantityKind ? { quantityKind: c.quantityKind } : {}),
      ...(resolvedUnit ? { unit: resolvedUnit } : {}),
    };
  });
  const rows = set.rowKeys.map((key, i) => {
    const rowEls = set.rowElementIds?.[i];
    const rawDifferences = rowEls ? session.rawDifferences?.(key) : undefined;
    const cellsEntries: [string, number | string | boolean | null][] = [];
    const displayEntries: [string, string][] = [];
    for (const c of set.columns) {
      const colDef = defById.get(c.id);
      if (c.kind === "expand") {
        const count = set.children.get(c.id)?.get(key)?.rowCount ?? 0;
        cellsEntries.push([c.id, count]);
        displayEntries.push([c.id, String(count)]);
        continue;
      }
      if (set.varying?.get(c.id)?.has(key)) {
        cellsEntries.push([c.id, SCHEDULE_VARIES_TEXT]);
        displayEntries.push([c.id, SCHEDULE_VARIES_TEXT]);
        continue;
      }
      const raw = scheduleCellAt(set.values.get(c.id), i);
      cellsEntries.push([c.id, rawDifferences?.has(c.id) ? SCHEDULE_VARIES_TEXT : unitMode === "display" ? scheduleColumnDisplayValue(c, colDef, profile, raw) : raw]);
      displayEntries.push([c.id, formatSchedulePaperCell(c, colDef, profile, raw)]);
    }
    return {
      key,
      element: set.elementIds[i] ?? "",
      ...(rowEls ? { elements: rowEls } : {}),
      cells: Object.fromEntries(cellsEntries),
      display: Object.fromEntries(displayEntries),
    };
  });
  const totalsEntries: [string, number | null][] = [];
  const displayTotalsEntries: [string, string][] = [];
  for (const [id, m] of set.totals ?? []) {
    const col = set.columns.find((c) => c.id === id);
    const colDef = defById.get(id);
    if (!m) {
      totalsEntries.push([id, null]);
      displayTotalsEntries.push([id, ""]);
      continue;
    }
    const converted = col && unitMode === "display" ? scheduleColumnDisplayValue(col, colDef, profile, m.value) : m.value;
    totalsEntries.push([id, typeof converted === "number" ? converted : null]);
    displayTotalsEntries.push([id, col ? formatSchedulePaperCell(col, colDef, profile, m.value) : String(m.value)]);
  }
  return {
    name,
    columns,
    rows,
    totals: Object.fromEntries(totalsEntries),
    displayTotals: Object.fromEntries(displayTotalsEntries),
    totalRows: set.window?.totalRows ?? set.rowCount,
  };
}

// A writer can accept a cell's shape but refuse its stored value at edit time.
// If the script catches that refusal, keep neither queued nor working edits.
function applyScheduleCells(ctx: ScriptContext, commands: readonly Command[]): void {
  if (!commands.length) return;
  withWorkingEdits(ctx, "documents.editScheduleCells", () => {
    for (const command of commands) ctx.edit(command);
  });
}

const CSV_FILL_OPTIONS = knownOptionKeys<ScheduleCsvFillSpec>({ csv: true, expectedCsvHash: true, match: true, columns: true, apply: true });
const VECTOR_MARK_OPTIONS = knownOptionKeys<VectorMarkReviewSpec>({ underlayId: true, exemplar: true, candidate: true, allow: true });
const VECTOR_MARK_TRANSFORMS: readonly VectorMarkTransform[] = ["quarter_turn", "uniform_scale", "mirror"];
const VECTOR_MARK_SEARCH_OPTIONS = knownOptionKeys<VectorMarkSearchSpec>({ underlayId: true, exemplar: true, allow: true, region: true, includeAttached: true });
const TRACE_UNDERLAY_POLYLINE_OPTIONS = knownOptionKeys<UnderlayPolylineTraceSpec>({
  underlayId: true,
  seed: true,
  from: true,
  to: true,
  mode: true,
  snapToleranceMm: true,
  gapToleranceMm: true,
  maxTurnDeg: true,
  maxSegments: true,
  layer: true,
  regionId: true,
  pageSize: true,
});
const TRACE_UNDERLAY_MODES: readonly UnderlayTraceMode[] = ["straight", "polyline"];
const TRACE_POINT_OPTIONS = new Set<string>(["x", "y"]);
const SEARCH_UNDERLAY_TEXT_OPTIONS = knownOptionKeys<UnderlayTextSearchSpec>({
  underlayId: true,
  query: true,
  match: true,
  caseSensitive: true,
  layer: true,
  bounds: true,
  regionId: true,
  limit: true,
});
const SEARCH_UNDERLAY_TEXT_MODES: readonly UnderlayTextMatchMode[] = ["substring", "word", "exact"];
const SEARCH_UNDERLAY_TEXT_BOUNDS_OPTIONS = knownOptionKeys<UnderlayTextBounds>({ minX: true, minY: true, maxX: true, maxY: true });
const LATEST_UNDERLAY_OPTIONS = knownOptionKeys<LatestUnderlayOptions>({ format: true, level: true, includeHidden: true });
const LATEST_UNDERLAY_FORMATS = new Set<DrawingUnderlay["source"]["format"]>(["pdf", "image", "dxf", "dwg"]);
const COMPARE_UNDERLAY_OPTIONS = new Set<string>(["grid", "limit", "sheets", "pairTolerance", "includeText", "textTolerance"]);
const COMPARE_UNDERLAY_SHEETS_OPTIONS = new Set<string>(["before", "after"]);

function assertVectorMarkAllow(allow: readonly VectorMarkTransform[] | undefined, fn: string): void {
  for (const t of allow ?? []) {
    if (!VECTOR_MARK_TRANSFORMS.includes(t)) {
      const near = nearestOf(String(t), VECTOR_MARK_TRANSFORMS);
      throw new ScriptRunError(`${fn}: allow holds "${String(t)}"${near ? ` (did you mean "${near}"?)` : ""}. Use ${VECTOR_MARK_TRANSFORMS.join(", ")}.`);
    }
  }
}
const CSV_MATCH_OPTIONS = knownOptionKeys<ScheduleCsvFillSpec["match"]>({ csv: true, column: true });
const CSV_COLUMN_OPTIONS = knownOptionKeys<ScheduleCsvFillSpec["columns"][number]>({ csv: true, column: true, unit: true, unitFrom: true });

const CSV_CHECK_OPTIONS = knownOptionKeys<ScheduleCsvCheckSpec>({ csv: true, expectedCsvHash: true, match: true, columns: true });

/** The options of a CSV fill or dry run, checked once before the kernel reads them. */
function assertCsvOptions(spec: ScheduleCsvCheckSpec, options: typeof CSV_CHECK_OPTIONS | typeof CSV_FILL_OPTIONS, helper: string, label: string): void {
  assertKnownOptions(spec, options, label);
  if (spec.match && typeof spec.match === "object") assertKnownOptions(spec.match, CSV_MATCH_OPTIONS, `${helper} match`);
  if (isReadonlyArray(spec.columns) && spec.columns.length <= SCHEDULE_CSV_MAX_COLUMNS) for (const map of spec.columns) {
    if (map && typeof map === "object") assertKnownOptions(map, CSV_COLUMN_OPTIONS, `${helper} column`);
  }
}

/** Opens a list schedule of elements for a CSV fill or dry run, and turns a CSV the kernel can't read into a script error. */
function onCsvSchedule<T>(ctx: ScriptContext, helper: string, schedule: string, read: (session: ReturnType<typeof openRows>) => T): T {
  return onWorking(ctx, helper, (model) => {
    const view = viewIn(model, schedule, "schedule view");
    if (view.viewType !== "schedule") throw new ScriptRunError(`${view.name} is a ${view.viewType.replace("_", " ")}, not a schedule.`);
    const def = storedDefinition(view);
    if (def.source.kind === "static") throw new ScriptRunError(`${view.name} is a static table: its cells are typed in, not read from elements. A CSV fills a schedule of elements.`);
    try {
      return read(openRows(model, def, view.id, sliceOf(ctx)));
    } catch (error) {
      if (error instanceof ScheduleCsvError) throw new ScriptRunError(error.message);
      throw error;
    }
  });
}

/** A dry run of the CSV fill: every line's status and the lines that would write. Nothing is staged. */
function previewScheduleCsvLines(ctx: ScriptContext, schedule: string, spec: ScheduleCsvCheckSpec): ScheduleCsvCheck {
  if (!spec || typeof spec !== "object" || isReadonlyArray(spec)) throw new ScriptRunError("Give the CSV dry run as { csv, match, columns }.");
  if ("apply" in spec) throw new ScriptRunError("documents.previewScheduleCsv writes nothing, so it takes no apply list. Pass its ready lines, or some of them, as apply to documents.editScheduleCells.");
  assertCsvOptions(spec, CSV_CHECK_OPTIONS, "documents.previewScheduleCsv", "documents.previewScheduleCsv");
  return onCsvSchedule(ctx, "documents.previewScheduleCsv", schedule, (session) => checkScheduleCsv(session, spec, sliceOf(ctx)?.scheduleLockedIds));
}

/**
 * Pasted CSV text into a schedule's own editable columns (documents.editScheduleCells with
 * `{ csv, match, columns, apply }`): every line gets a status, and only the chosen lines that
 * match one row and read cleanly write, through the same column writers as a typed cell edit.
 * The text is read strictly and never evaluated.
 */
function scheduleCellsFromCsv(ctx: ScriptContext, schedule: string, spec: ScheduleCsvFillSpec): ScheduleCellEditResult {
  if (!spec || typeof spec !== "object") throw new ScriptRunError("Give a list of cell edits or a CSV fill.");
  assertCsvOptions(spec, CSV_FILL_OPTIONS, "documents.editScheduleCells", "documents.editScheduleCells CSV");
  const staged = onCsvSchedule(ctx, "documents.editScheduleCells", schedule, (session) => stageScheduleCsvFill(session, spec, sliceOf(ctx)?.scheduleLockedIds));
  applyScheduleCells(ctx, staged.commands);
  return { edited: staged.receipt.counts.applied, affectedElementIds: staged.affectedElementIds, scopes: staged.commands.length ? ["instance"] : [], confirm: [], csv: staged.receipt };
}

export interface ScheduleCsvOptions {
  /** The column (id or heading) lines match on when the file is read back, such as "mark". Gives `fill`. */
  readonly key?: string;
}

/** `documents.scheduleCsv`: the file, and with `key` the map that reads it back. */
export interface ScheduleCsvText extends ScheduleCsvExport {
  /** With `key`: `{ match, columns }` for `documents.previewScheduleCsv` or `documents.editScheduleCells` (every column a row can be typed into). */
  readonly fill?: { readonly match: { readonly csv: string; readonly column: string }; readonly columns: readonly ScheduleCsvFillSpec["columns"][number][] };
}

const SCHEDULE_CSV_OPTIONS = knownOptionKeys<ScheduleCsvOptions>({ key: true });

/** A schedule view's CSV as the `csv` export target writes it, with script errors in words. */
function scheduleCsvOfView(model: ModelState, view: ViewElement, slice: ModelSlice | undefined): ScheduleCsvExport {
  try {
    const def = scheduleCsvDefinitionOf(view);
    if (slice) openRows(model, def, view.id, slice);
    const phase = { ...(view.props?.phaseId ? { phaseId: view.props.phaseId } : {}), ...(view.props?.phaseFilterId ? { phaseFilterId: view.props.phaseFilterId } : {}) };
    return writeScheduleCsv(model, def, { viewId: view.id, phase });
  } catch (err) {
    if (err instanceof ScheduleCsvExportError) throw new ScriptRunError(err.message);
    if (err instanceof ScheduleDefinitionError) throw new ScriptRunError(`This schedule can't be built: ${err.problems.map((p) => p.message).join(" ")}`);
    throw err;
  }
}

function storedDefinition(view: ViewElement): ScheduleDefinitionV2 {
  const props = view.props;
  if (props?.scheduleV2) {
    if (props.scheduleV2.presentation.kind === "form") throw new ScriptRunError(`${view.name} is a form schedule (a panel or feeder form): its numbers are the add-on's reads, e.g. ctx.read("electrical.loads", { panel }).`);
    return props.scheduleV2;
  }
  if (props?.formSchedule) throw new ScriptRunError(`${view.name} is a form schedule (a panel or feeder form): its numbers are the add-on's reads, e.g. ctx.read("electrical.loads", { panel }).`);
  if (props?.schedule) return scheduleV1ToV2(props.schedule);
  throw new ScriptRunError(`Schedule view "${view.name}" has no definition yet.`);
}

/** The elements behind every row of a schedule view, for a check that compares them with the model. */
export function scheduledElementIds(model: ModelState, schedule: string): readonly string[] {
  const view = viewIn(model, schedule, "schedule view");
  if (view.viewType !== "schedule") throw new ScriptRunError(`${view.name} is a ${view.viewType.replace("_", " ")}, not a schedule.`);
  const rows = openRows(model, storedDefinition(view), view.id).rows();
  return rows.rowElementIds?.flat() ?? rows.elementIds;
}

/** A schedule view's identity, columns and SI-unit rows, using the same read-slice checks as `documents.scheduleRows`. */
export function readScheduleTable(
  ctx: ScriptContext,
  schedule: string,
  helper: string,
): {
  readonly viewId: string;
  readonly viewName: string;
  readonly columns: ScheduleRows["columns"];
  readonly rows: ScheduleRows["rows"];
} {
  return onWorking(ctx, helper, (model) => {
    const view = viewIn(model, schedule, "schedule view");
    if (view.viewType !== "schedule") throw new ScriptRunError(`${helper}: ${view.name} is a ${view.viewType.replace("_", " ")}, not a schedule.`);
    const def = storedDefinition(view);
    const session = openRows(model, def, view.id, sliceOf(ctx));
    const page = session.window(0, 2000);
    if (page.window && page.window.totalRows > page.rowCount) {
      throw new ScriptRunError(`${helper}: this schedule has ${page.window.totalRows} rows. Filter it to 2000 rows or fewer before comparing the brief.`);
    }
    const out = rowsOut(view.name, page, session, def, model.settings?.unitSystem, "si");
    return { viewId: view.id, viewName: view.name, columns: out.columns, rows: out.rows };
  });
}

/** True when the script read only part of the model, so a value elements already store can be missing from it. */
const readsPart = (slice: ModelSlice | undefined): boolean => slice !== undefined && !slice.complete && !slice.reads.all;

function openRows(model: ModelState, def: ScheduleDefinitionV2, viewId: string, slice?: ModelSlice, partial = readsPart(slice)) {
  let session: ReturnType<typeof openScheduleWithFallback>;
  try {
    session = openScheduleWithFallback(model, def, {
      viewId,
      revision: model.revision,
      ...(slice?.policy !== undefined ? { policy: slice.policy } : {}),
    });
  } catch (err) {
    if (err instanceof ScheduleDefinitionError) {
      const unread = partial && err.problems.some((p) => p.code === "unknown_field") ? " This script reads only part of the model: if elements already store that value, add their kind to reads." : "";
      throw new ScriptRunError(`This schedule can't be built: ${err.problems.map((p) => p.message).join(" ")}${unread}`);
    }
    throw err;
  }
  const issue = slice ? scheduleReadIssue(slice, def.name, session.reads?.()) : null;
  if (issue) throw new ScriptReadError(issue);
  return session;
}

/**
 * Why a schedule can't be read on this slice, naming what to add to `reads`; null when the slice holds
 * every kind its rows and fields read (#1289). The engine is the one the sheet prints through, so on
 * the whole model a script and the sheet read the same value; on part of it, a stack's fixture units
 * (or any value walked over the model) come out smaller with no sign they are, so refuse instead.
 */
export function scheduleReadIssue(slice: Pick<ModelSlice, "complete" | "areaOnly" | "reads">, name: string, reads: ScheduleReads | undefined, what: "Schedule" | "Chart" = "Schedule"): string | null {
  if (!reads) return null;
  // A host may load every record within a level or zone. Even reads.all then
  // cannot establish that a key occurs on only one row of the full schedule.
  if (slice.areaOnly && (reads.whole || reads.connections || reads.kinds.length)) {
    return `${what} "${name}" needs records beyond this area. Run without a level or zone filter.`;
  }
  if (slice.complete || slice.reads.all) return null;
  const why = `so its values could differ from what the sheet prints`;
  if (reads.whole) return `${what} "${name}" reads the whole model, and this script's reads bring only part of it, ${why}. Set reads: { all: true } and run the script again.`;
  const missing = reads.kinds.filter((kind) => !sliceHoldsAll(slice, kind));
  if (missing.length === 0) return null;
  return `${what} "${name}" reads every ${reads.kinds.join(", ")} element, and this script's reads don't bring them all (missing ${missing.join(", ")}), ${why}. Add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds, or set reads: { all: true }, and run the script again.`;
}

/** Options for placing a keynote (Plan Reference Note) tag on an element in a view. */
export interface KeynoteTagSpec {
  readonly id?: string;
  readonly view: string;
  readonly element: string;
  /** Optional keynote key ("M1", "P2", "E4"): when given, assigns the keynote to the element before placing the tag. */
  readonly key?: string;
  readonly at: { readonly x: Measure; readonly y: Measure };
  readonly leader?: boolean;
  readonly elbow?: "auto" | { readonly x: Measure; readonly y: Measure };
  readonly freeEnd?: { readonly x: Measure; readonly y: Measure };
  readonly mask?: boolean;
  readonly textSizeMm?: number;
}

/** Options for placing a live sheet Keynote List (Plan Reference Notes table) onto a sheet. */
export interface KeynoteListOptions {
  readonly id?: string;
  /** Table heading on the sheet (default `"PLAN REFERENCE NOTES (KEYNOTES)"`). */
  readonly title?: string;
  /** Optional snapshot table id (default `"project:keynotes"`). */
  readonly tableId?: string;
  /** Optional table name shown in unresolved-key diagnostics (default matches `title`). */
  readonly tableName?: string;
  /** Keynote dictionary rows in the order used for a complete list. */
  readonly keynotes: readonly { readonly key: string; readonly text: string; readonly group?: string }[];
  /** List visible keys (default), visible keys in this dictionary, or the complete dictionary in row order. */
  readonly keyScope?: "visible" | "visible_defined" | "all_defined";
  /** Callout badge shape beside each description (`"box"` | `"hex"` | `"circle"` | `"plain"`; default `"box"`). */
  readonly keyBadge?: KeynoteBadgeShape;
  /** Print group sub-header banners from `keynotes[].group` (default `true`). */
  readonly showGroups?: boolean;
  /** Print `KEY | DESCRIPTION` column headers under the title (default `true`). */
  readonly showColumnHeaders?: boolean;
  /** Optional shared sheet table graphics overrides (border, dividers, headerFill, zebraStripe, titleAlign, textSizeMm, maxWidthMm, columns, cellPaddingMm). */
  readonly graphics?: SheetTableGraphics;
  /** Optional text cap height (default 2.0 mm). */
  readonly textSize?: Measure;
}

/** Changes to an existing live sheet Keynote List (`documents.updateKeynoteList`). */
export interface UpdateKeynoteListOptions {
  readonly title?: string;
  readonly tableName?: string;
  /** Replace the full keynote list (mutually exclusive with upsertKeynotes/removeKeynotes/keynoteReplace). */
  readonly keynotes?: readonly { readonly key: string; readonly text: string; readonly group?: string }[];
  /** Targeted patch: insert new keynotes or update existing keynotes matching `key` in place. */
  readonly upsertKeynotes?: readonly { readonly key: string; readonly text: string; readonly group?: string }[];
  /** Targeted patch: remove keynotes by `key`. */
  readonly removeKeynotes?: readonly string[];
  /** Targeted patch: find-and-replace inside individual keynotes by `key`. */
  readonly keynoteReplace?: readonly { readonly key: string; readonly replace: readonly TextReplaceOp[] }[];
  /** List visible keys (default), visible keys in this dictionary, or the complete dictionary in row order. */
  readonly keyScope?: "visible" | "visible_defined" | "all_defined";
  readonly keyBadge?: KeynoteBadgeShape;
  readonly showGroups?: boolean;
  readonly showColumnHeaders?: boolean;
  /** Shared sheet table graphics overrides (`null` clears to defaults). */
  readonly graphics?: SheetTableGraphics | null;
}

/** Options for creating a static, custom-rows schedule table (`source: { kind: "static" }`). */
export interface StaticTableSpec {
  readonly id?: string;
  readonly name: string;
  readonly columns: readonly {
    readonly key: string;
    readonly label: string;
    readonly align?: "left" | "center" | "right";
    readonly widthMm?: number;
  }[];
  readonly rows: readonly Readonly<Record<string, string | number | boolean | null>>[];
  readonly footerNotes?: readonly string[];
  readonly graphics?: SheetTableGraphics;
}

/** One static table cell value. */
export type StaticTableCell = string | number | boolean | null;
/** A static table row: its cells by column key. */
export type StaticTableRow = Readonly<Record<string, StaticTableCell>>;
/** Which existing row: its 0-based index in the stored rows, or cell values that pick exactly one row (`{ item: "Energy Code" }`). */
export type StaticTableRowRef = number | StaticTableRow;

/** Changes to a static table's rows (`documents.editStaticTable`). Targets are found in the rows as they stand before the edit. */
export interface EditStaticTableSpec {
  /** Change cells in existing rows; keys left out keep their value, `null` blanks a cell. */
  readonly update?: readonly { readonly row: StaticTableRowRef; readonly values: StaticTableRow }[];
  /** Rows to take out. */
  readonly remove?: readonly StaticTableRowRef[];
  /** Rows to add, at `at` (0-based, in the rows after updates and removals; absent: the end). */
  readonly add?: readonly StaticTableRow[];
  readonly at?: number;
  /** Every row, replacing the stored rows. Not with `update`, `remove` or `add`. */
  readonly rows?: readonly StaticTableRow[];
}

/** What `documents.editStaticTable` changed. */
export interface EditStaticTableResult {
  readonly viewId: string;
  readonly rows: number;
  readonly updated: number;
  readonly removed: number;
  readonly added: number;
}

/** Where to move a placed viewport: its new centre, or how far to move it (paper mm from the sheet's top-left, x right, y down). */
export type MoveViewportSpec = SheetPoint | { readonly by: { readonly x: Measure; readonly y: Measure } };

/** Options for placing a multi-column CSI specification / general notes sheet block (`table: { kind: "spec_sheet" }`) onto a sheet. */
export interface PlaceSpecSheetOptions {
  readonly id?: string;
  readonly title: string;
  readonly columns?: 2 | 3 | 4;
  readonly columnGapMm?: number;
  readonly maxHeightMm?: number;
  readonly widthMm?: number;
  readonly textSize?: Measure;
  readonly sections: readonly {
    readonly code?: string;
    readonly heading: string;
    readonly paragraphs: readonly string[];
  }[];
  readonly graphics?: SheetTableGraphics;
}

/** Options for placing a live, model-driven legend table (`table: { kind: "legend" }`) onto a sheet. */
export interface PlaceLegendOptions {
  readonly id?: string;
  readonly title?: string;
  /** Optional discipline id filter (e.g. `"plumbing"`, `"mechanical"`, `"electrical"`, `"civil"`, `"structure"`, `"architecture"`); omit for whole model. An unknown id matches nothing. */
  readonly discipline?: string;
  /** Include active routed system line styles & inline codes (`true`, `false`, or explicit list of system kinds/ids; default `true`). */
  readonly includeSystems?: boolean | readonly string[];
  /** Exclude the exact system IDs even if their service is included. */
  readonly excludeSystemIds?: readonly string[];
  /** Include run rise/drop/tee transition symbols (`true` auto-detects from active runs/fittings across pipes, ducts, and conduits; `false` hides; or pass an explicit subset of `["elbow_up", "elbow_down", "tee_up", "tee_down", "up_and_down"]`). */
  readonly includeRiseDrop?: boolean | readonly ("elbow_up" | "elbow_down" | "tee_up" | "tee_down" | "up_and_down")[];
  /** Line representation for rise/drop symbols (`"auto"` detects single-line vs double-line and round vs rectangular from model runs). */
  readonly riseDropDetail?: "auto" | "single_line" | "double_line";
  /** Include deduplicated placed part 2D symbols (default `true`). */
  readonly includeParts?: boolean;
  /** Optional allow-list of part categories / families / disciplines to include. */
  readonly includeCategories?: readonly string[];
  /** Optional deny-list of part categories / families / disciplines to exclude. */
  readonly excludeCategories?: readonly string[];
  /** Show live element counts in the legend (`QTY` column); default `false`. */
  readonly showQuantities?: boolean;
  /** How rows are grouped (`"section"` | `"category"` | `"system"` | `"none"`; default `"section"`). */
  readonly groupBy?: "section" | "category" | "system" | "none";
  /** Row sort order (`"name"` | `"mark"` | `"category"` | `"quantity"`; default `"name"`). */
  readonly sortBy?: "name" | "mark" | "category" | "quantity";
  /** Show extended descriptions / secondary metadata beneath each symbol name (default `false`). */
  readonly showDescriptions?: boolean;
  /** Horizontal separator style between legend rows (`"solid"` | `"hairline"` | `"none"`; default `"hairline"`). */
  readonly lineSeparator?: "solid" | "hairline" | "none";
  /** Number of vertical columns (`1` or `2`; default `1`). */
  readonly columns?: 1 | 2;
  /** Render system line-style swatches in pure monochrome black ink (default `true`). */
  readonly monochromeLines?: boolean;
  /** Optional shared sheet table graphics overrides (border, dividers, headerFill, zebraStripe, titleAlign, textSizeMm, maxWidthMm, columns, cellPaddingMm). */
  readonly graphics?: SheetTableGraphics;
  /** Optional text cap height (default 2.0 mm). */
  readonly textSize?: Measure;
}

/** Options for placing a live calculation table block (`block.calc`) onto a sheet. */
export interface PlaceCalcBlockOptions {
  readonly id?: string;
  /** Optional subject element or system id (e.g. `"sys-dcw"`, `"sys-gas"`). */
  readonly subjectId?: string;
  /** Table banner title shown on the sheet (e.g. `"IFGC GAS PIPE SIZING CALCULATION"`). */
  readonly title?: string;
  /** Optional fallback caption stored as `block.template`. */
  readonly caption?: string;
  /** Opt in to the template's built-in equation fallback table when no firm table is attached (e.g. IFGC 402.4). */
  readonly useBuiltinFallback?: boolean;
  /** Additional template-specific options passed through to `calc.options`. */
  readonly options?: Readonly<Record<string, unknown>>;
  /** Optional shared sheet table graphics overrides (border, dividers, headerFill, zebraStripe, titleAlign, textSizeMm, maxWidthMm, cellPaddingMm). */
  readonly graphics?: SheetTableGraphics;
  /** Optional text cap height (default 1.9 mm). */
  readonly textSize?: Measure;
}

export interface SheetLayoutItemBox {
  readonly id: string;
  readonly kind: "viewport" | "legend" | "calc" | "block" | "note";
  readonly label: string;
  /** Paper millimetres; `xMm`/`yMm` are the box's top-left corner, from the sheet's top-left corner (y down). */
  readonly box: { readonly xMm: number; readonly yMm: number; readonly widthMm: number; readonly heightMm: number };
}

/**
 * The size a view prints at (`documents.printedSize`), paper millimetres. A live diagram or a schedule prints at
 * its own size (`scale: null`): it isn't drawn to a scale, so no scale makes it smaller.
 */
export interface PrintedSize {
  readonly viewId: ElementId;
  readonly widthMm: number;
  readonly heightMm: number;
  /** The drawing scale it prints at (48 = 1/4" = 1'-0"); null for a live diagram or schedule (not to scale). */
  readonly scale: number | null;
  /** Where it prints when it is on a sheet: its viewport and printed frame (top-left from the sheet's top-left, y down); null when not placed. For a chart on several sheets, the first in the model. */
  readonly placed: {
    readonly viewportId: ElementId;
    readonly sheetId: ElementId;
    /** Frame first, then the separate title and north arrow when printed. */
    readonly printBoxes: readonly SheetLayoutItemBox["box"][];
    readonly box: { readonly xMm: number; readonly yMm: number; readonly widthMm: number; readonly heightMm: number };
  } | null;
}

/** Where a schedule carries on, and how tall it may print there. */
export interface ScheduleSectionSpec {
  /** Sheet id or number. */
  readonly sheet: string;
  /** Its top-left corner, from the sheet's top-left corner, y down. Left out: the first free column. */
  readonly at?: SheetPoint;
  /** The tallest it may print, title and headings included. Left out: down to the bottom of the drawing area. */
  readonly maxHeight?: Measure;
}

export interface ScheduleSectionsReport {
  readonly viewId: string;
  readonly sections: readonly {
    readonly viewportId: string;
    readonly sheetId: string;
    readonly sheetNumber: string;
    /** Printed rows, counting group headings and totals but not a heading repeated from the section before. */
    readonly rows: number;
    readonly heightMm: number;
    /** The tallest it may print. */
    readonly roomMm: number;
    /** How far past that it prints; only the last section can. */
    readonly overMm: number;
  }[];
  /** What doesn't fit, and what to do about it. */
  readonly problems: readonly string[];
}

function measurePrint(model: ModelState, view: ViewElement, scale?: number) {
  const ownSize = printsAtOwnSize(view);
  const vp = viewPlacement(documentIndex(model), view.id);
  const frame = vp ? frameForViewport(model, vp, view) : null;
  let placed = null;
  if (vp && frame) {
    const sheet = model.elements[vp.sheetId];
    if (sheet?.kind !== "sheet") {
      throw new ScriptReadError(`documents.printedSize: viewport "${vp.id}" is placed on sheet "${vp.sheetId}". Include that sheet in reads.ids or add "sheet" to reads.kinds to measure it.`);
    }
    const number = sheetViewports(model, sheet).find(row => row.viewport.id === vp.id)?.number ?? 1;
    placed = { viewportId: vp.id, sheetId: vp.sheetId, boxes: viewportPrintBoxes(model, vp, view, number, frame) };
  }
  if (scale !== undefined && !(scale > 0)) throw new ScriptRunError(`documents.printedSize: scale must be a positive number (48 = 1/4" = 1'-0"), got ${String(scale)}.`);
  const s = ownSize ? 1 : (scale ?? vp?.scale ?? view.props?.scale ?? DEFAULT_PLAN_SCALE);
  const size = frame && (ownSize || s === vp?.scale) ? frame.size : viewportFrameSize(model, view, s);
  return { viewId: view.id, size, scale: ownSize ? null : s, placed };
}

// Rounding belongs to the report. A fit check needs the actual paper bounds.
function printSizeOf({ viewId, size, scale, placed }: ReturnType<typeof measurePrint>): PrintedSize {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const frame = { viewId, widthMm: r2(size.x), heightMm: r2(size.y), scale };
  if (!placed) return { ...frame, placed: null };
  const { viewportId, sheetId, boxes: [first, ...rest] } = placed;
  const box = paperBox(first);
  return { ...frame, placed: { viewportId, sheetId, box, printBoxes: [box, ...rest.map(paperBox)] } };
}

function paperBox({ min, max }: ReturnType<typeof viewportPrintBoxes>[number]): SheetLayoutItemBox["box"] {
  const round = (n: number) => Math.round(n * 100) / 100;
  return { xMm: round(min.x), yMm: round(min.y), widthMm: round(max.x - min.x), heightMm: round(max.y - min.y) };
}

export interface SheetLayoutInspection {
  readonly sheetId: string;
  readonly sheetNumber: string;
  readonly paper: { readonly widthMm: number; readonly heightMm: number };
  readonly drawingArea: { readonly xMm: number; readonly yMm: number; readonly widthMm: number; readonly heightMm: number };
  readonly items: readonly SheetLayoutItemBox[];
  readonly overlaps: readonly { readonly a: string; readonly b: string; readonly overlapAreaMm2: number }[];
  readonly outOfBounds: readonly { readonly id: string; readonly reason: string }[];
}

/** One view template in the model (`documents.viewTemplates`): what it controls and the views bound to it. */
export interface ViewTemplateSummary {
  readonly id: ElementId;
  readonly name: string;
  readonly description: string | null;
  /** View types it applies to; empty: any. */
  readonly viewTypes: readonly ViewType[];
  readonly locks: readonly ViewTemplateLockKey[];
  readonly sourceLibraryId: string | null;
  readonly boundViewIds: readonly ElementId[];
}

/** A view's effective settings after its view template (`documents.viewSettings`). `null`: not set. Heights in mm. */
export interface ViewSettingsReport {
  readonly id: ElementId;
  readonly name: string;
  readonly viewType: ViewType;
  readonly viewTemplateId: ElementId | null;
  readonly viewTemplateName: string | null;
  readonly lockedGroups: readonly ViewTemplateLockKey[];
  readonly level: string | null;
  readonly discipline: Discipline | null;
  /** The disciplines it shows only (`showOnly`); null when it shows everything. */
  readonly showOnly: readonly string[] | null;
  /** False when it also leaves out the objects no discipline is known for. */
  readonly showUnidentified: boolean;
  readonly scale: number | null;
  readonly browserGroup: string | null;
  readonly sortOrder: number | null;
  /** Floor plans: the site aerial drawn under the linework (`setView({ siteImagery })`), or null when off. */
  readonly siteImagery: { readonly opacityPct: number; readonly halftone: boolean } | null;
  readonly viewRange: {
    readonly viewTopRef: ViewTopRef | null;
    readonly viewTopMm: number | null;
    readonly cutHeightMm: number | null;
    readonly viewBottomMm: number | null;
    readonly viewDepthMm: number | null;
    readonly showFloorUnderlay: boolean;
    readonly equipmentBelowBottom: boolean;
    readonly effectiveLowMm: number | null;
    readonly effectiveHighMm: number | null;
    readonly autoTopDescription: string | null;
  };
  readonly detailLevel: DetailLevel | null;
  readonly visualStyle: VisualStyle | null;
  /** How a section or elevation fills cut walls, slabs and roofs. */
  readonly cutFill: CutFill;
  /** Whether a section outlines embedded steel past the cut. */
  readonly embeddedBeyond: boolean;
  /** What a shaded style fills surfaces with. */
  readonly surfaceColors: SurfaceColors;
  readonly offsetStackedRuns: boolean;
  readonly stackedRunSpacingMm: number;
  readonly stackedRunCallout: boolean;
  /** Plans: whether section and elevation marks of views not placed on any sheet are hidden. */
  readonly hideUnplacedMarks: boolean;
  readonly showReferenceDisciplines: readonly string[] | null;
  readonly referenceLabels: readonly string[] | null;
  /** Sections and elevations: discipline ids whose plans show this view's mark, or null when unrestricted. */
  readonly showInDisciplines: readonly string[] | null;
  readonly hiddenCategories: readonly ViewCategory[];
  readonly hiddenElementIds: readonly string[];
  /** Elements this view draws halftone by id (`setView`'s `halftoneElements`). */
  readonly halftoneElementIds: readonly string[];
  /** Elements this view draws in full ink by id (`setView`'s `fullInkElements`). */
  readonly fullInkElementIds: readonly string[];
  /** Elements whose seen faces this view hatches by id (`setView`'s `hatchedElements`). */
  readonly hatchedElementIds: readonly string[];
  /** Saved installed-status filter on this view (`setView`'s `installStatusFilter`), or null when none is set. */
  readonly installStatusFilter: ViewInstallStatusFilter | null;
  readonly categoryOverrides: CategoryOverrides;
}

/** One standard general-notes set (`documents.listStandardNoteSets`). */
export type StandardNoteSetSummary = ReturnType<typeof listStandardNoteSets>[number];

/** A check finding as `checks.clashes` gives it: what the `bcf` export reads of one. */
export interface BcfFindingLike {
  readonly id: string;
  readonly rule: string;
  readonly severity: string;
  readonly message: string;
  readonly elementIds: readonly string[];
  readonly linked?: readonly { readonly modelId: string; readonly globalId: string; readonly name: string; readonly ifcClass: string }[];
  readonly at?: { readonly level: string; readonly x_ft: number; readonly y_ft: number; readonly z_ft: number; readonly hasPoint?: boolean };
  readonly fix?: { readonly tool: string; readonly hint: string };
}

export interface ExportModelSpec {
  /** Registered export format id: `"glb"` (glTF 2.0 binary, default), `"obj"` (Wavefront OBJ), `"stl"` (Binary STL), `"ifc"` (IFC 4.3, the whole model or selected elements; `metadata.skipped` lists what it left out and why), `"dwg"` (DWG), `"dxf"` (DXF), `"pdf"` (single sheet, ordered sheet set, or single view review PDF), `"png"` (saved sheet or view PNG), `"csv"` (one schedule's rows, with `scope: { view }`), or `"<pack>.<name>"`. */
  readonly format?: string;
  /** What to export: `"model"` (default), `{ level: "<id or name>" }`, `{ elements: ["<id, type, or mark>", ...] }`, `{ view: "<id or name>" }` (DWG/DXF at full size in model space, review PDF, saved PNG, or schedule CSV), `{ sheet: "<id or number>" }` (DWG/DXF as a layout with a viewport to scale for each view, review PDF, or saved PNG), an ordered list of sheet ids or numbers in `{ sheets }` (one review PDF), or a saved native sheet set by id or name in `{ sheetSet }` (one review PDF in saved order). */
  readonly scope?: "model" | { readonly level: string } | { readonly elements: readonly string[] } | { readonly view: string } | { readonly sheet: string } | { readonly sheets: readonly string[] } | { readonly sheetSet: string };
  /** Human-readable label shown in the tool response. */
  readonly label?: string;
  /** Optional download file name (extension appended if omitted). */
  readonly fileName?: string;
  /** For full or selected IFC export of a saved revision, request emission evidence for up to 32 exact native record IDs. */
  readonly recordEvidenceIds?: readonly string[];
  /** IFC only. IFC4 requires the whole model or one level (`scope: { level }`) and a supported coordination profile. Defaults to IFC4X3_ADD2. */
  readonly schema?: "IFC4" | "IFC4X3_ADD2";
  /** IFC only (IFC4X3_ADD2 model/level/view/elements, or IFC4 model/level): also write the construction stages as IFC work schedules (planned + baseline, dates, Completion, nested split segments, links and exported assigned elements). `metadata.counts` gains `workSchedules`, `tasks`, `milestones`, `nestedTasks`, `baselineTasks`, `taskSequences` and `taskAssignments`. */
  readonly include4d?: boolean;
  /** Geometry detail level for 3D mesh/CAD exports (default `"fine"` for mesh, `"medium"` for CAD). */
  readonly detail?: "fine" | "medium" | "coarse";
  /** Shift horizontal center to `(0, 0)` with base at `z = 0` (defaults to `true` for a single element or part type, `false` for multi-element/model). */
  readonly centerAtOrigin?: boolean;
  /** Linear unit for OBJ/STL/DWG/DXF exports (`"m"` | `"mm"` | `"in"` | `"ft"`). GLB always uses metres per glTF 2.0. */
  readonly unit?: "m" | "mm" | "in" | "ft";
  /** Up-axis for OBJ exports (`"y"` default for SketchUp/Blender/glTF, or `"z"` for CAD). */
  readonly upAxis?: "y" | "z";
  /** File version for DWG/DXF exports (`"AC1015"` R2000 | `"AC1018"` R2004 default | `"AC1024"` R2010 | `"AC1032"` R2018). */
  readonly version?: "AC1015" | "AC1018" | "AC1024" | "AC1032";
  /** CAD export mode for model/level/elements scopes: `"3d"` (default) or `"2d"` (flat XY plan projection). */
  readonly mode?: "3d" | "2d";
  /** Package a DWG or DXF sheet or view with its embedded pictures and PDF pages. Defaults to R2018. Extract together before opening. */
  readonly zip?: boolean;
  /** `layout-points-csv`, `layout-points-dxf`, `layout-points-landxml`, `layout-points-geojson`, or `layout-points-gsi` only: the points to write, the result of `documents.layoutPoints` or its `points`. */
  readonly points?: LayoutPointSet | readonly LayoutPointRow[];
  /** `layout-points-csv` only: coordinate column order, `"northing_easting"` (default) or `"easting_northing"`. */
  readonly columns?: "northing_easting" | "easting_northing";
  /** `site-zones-geojson` or `kml-zones` only: the zones to write, the result of `civil.safetyZones`, a period of `civil.safetyZoneSeries`, or their `items`. */
  readonly zones?: SafetyZoneSet | SafetyZonePeriod | readonly ScriptSiteZone[];
  /** `bcf` only: the questions to write as BCF 3.0 topics, by id or number. Omitted: every question in the model; an empty list is refused. */
  readonly questions?: readonly string[];
  /** `bcf` only, instead of questions: check findings to write as BCF 3.0 topics, one each (`checks.clashes`, 1 to 500). */
  readonly findings?: readonly BcfFindingLike[];
  /** `metrics-json` only (and required there): the metric set the file computes on the saved revision, as `documents.metricsPackage` takes it. */
  readonly metrics?: MetricSet;
  /** `metrics-series-json` only (and required there): an intact milestone series from `documents.metricsSeries`. */
  readonly series?: MetricsPackageSeries;
  /** `metrics-json` only: optional design value ledger attached as a digested `mech.design_value_ledger` section (#2296). */
  readonly designValue?: DesignValueMetricsExportSpec;
  /** `metrics-json` only: optional registered `METRICS_SECTION_POINT` sections attached to the metrics package. */
  readonly metricSections?: readonly MetricsSectionRequest[];
  /** Optional format-specific settings passed through to `EXPORT_TARGET_POINT` writers (for example LandXML `linearUnit`/`includeSurfaces`/`includeAlignments`, Radiance `skyModel`/`sunAzimuthDeg`/`sunElevationDeg`/`includeLuminaires`/`gridSpacingFt`/`workplaneHeightIn`, or `bom-xlsx` `longLeadOverWeeks`/`families`/`includeRuns`/`runSystemKinds`/`statusDate`/`atRiskWindowDays`). */
  readonly options?: Readonly<Record<string, unknown>>;
}

/** Scope selector for `documents.exportReport`. */
export type ExportReportScopeSpec =
  | "model"
  | { readonly level: string }
  | { readonly elements: readonly string[] }
  | { readonly view: string }
  | { readonly sheet: string };

/** Inputs for `documents.exportReport`: what an export would write, skip, and approximate, without emitting bytes. */
export interface ExportReportSpec {
  /** Registered export format id (`"glb"`, `"obj"`, `"stl"`, `"usdz"`, `"dwg"`, `"dxf"`, `"ifc"`, or `"<pack>.<name>"`). */
  readonly format: string;
  /** Scope to inspect: `"model"` (default), `{ level }`, `{ elements }`, `{ view }`, or `{ sheet }`. Mutually exclusive with `levelId`, `viewId`, and `sheetId`. */
  readonly scope?: ExportReportScopeSpec;
  /** Shorthand for `scope: { level: levelId }`. */
  readonly levelId?: string;
  /** Shorthand for `scope: { view: viewId }`. */
  readonly viewId?: string;
  /** Shorthand for `scope: { sheet: sheetId }`. */
  readonly sheetId?: string;
  /** IFC only: `"IFC4"` or `"IFC4X3_ADD2"` (default). */
  readonly schema?: "IFC4" | "IFC4X3_ADD2";
  /** IFC only, whole-model IFC4X3_ADD2: include construction stages as a work schedule. */
  readonly include4d?: boolean;
  /** Geometry detail level for 3D mesh and CAD exports (`"fine"` | `"medium"` | `"coarse"`). */
  readonly detail?: "fine" | "medium" | "coarse";
  /** Shift horizontal center to `(0, 0)` with base at `z = 0`. */
  readonly centerAtOrigin?: boolean;
  /** Linear unit for OBJ/STL/DWG/DXF exports (`"m"` | `"mm"` | `"in"` | `"ft"`). */
  readonly unit?: "m" | "mm" | "in" | "ft";
  /** Up-axis for OBJ exports (`"y"` | `"z"`). */
  readonly upAxis?: "y" | "z";
  /** File version for DWG/DXF exports (`"AC1015"` | `"AC1018"` | `"AC1024"` | `"AC1032"`). */
  readonly version?: "AC1015" | "AC1018" | "AC1024" | "AC1032";
  /** CAD export mode for model/level/elements scopes: `"3d"` (default) or `"2d"`. */
  readonly mode?: "3d" | "2d";
  /** USDZ scale denominator (`1` | `10` | `20` | `30` | `50`). */
  readonly scaleDenominator?: 1 | 10 | 20 | 30 | 50;
  /** Optional format-specific settings passed through to `EXPORT_TARGET_POINT`. */
  readonly options?: Readonly<Record<string, unknown>>;
}

/** Preflight report returned by `documents.exportReport` from the target's own `report()` hook. */
export interface ExportReportRead {
  readonly target: string;
  readonly targetLabel: string;
  readonly modelId: string;
  readonly revision: number;
  readonly scope: ExportScope;
  readonly summary: string;
  readonly counts: Readonly<Record<string, number>>;
  readonly warnings: readonly string[];
  readonly skipped: readonly ExportSkippedKind[];
  readonly approximated: readonly ExportApproximation[];
  readonly notes: readonly string[];
  readonly schema?: string;
  readonly byEntity?: Readonly<Record<string, number>>;
  readonly coverage?: Readonly<Record<string, ExportClassCoverage>>;
}

/** Where a linked CAD (`.dwg` / `.dxf`) or scaled vector PDF underlay sits in 3D model space. */
export type CadUnderlayHostSpec =
  | { readonly kind: "level"; readonly level: string; readonly elevationOffset?: Measure }
  | { readonly kind: "reference_plane"; readonly referencePlane: string; readonly baseElevation?: Measure }
  | { readonly kind: "view_plane"; readonly view: string; readonly baseElevation?: Measure }
  | {
      readonly kind: "plane";
      readonly origin: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
      readonly uAxis: { readonly x: number; readonly y: number; readonly z: number };
      readonly vAxis: { readonly x: number; readonly y: number; readonly z: number };
      readonly label?: string;
    };

/** Ergonomic vector input accepted by `documents.linkCad` alongside compact `UnderlayVectorData`. */
export interface LinkCadVectorInput {
  readonly layers: readonly { readonly name: string; readonly color?: string; readonly visible?: boolean }[];
  readonly segments: readonly { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly layer?: string }[];
  readonly texts?: readonly { readonly x: number; readonly y: number; readonly text: string; readonly height?: number; readonly rotationDeg?: number; readonly layer?: string }[];
  readonly unit?: CadUnit;
}

export interface ReloadCadSpec {
  readonly expectedDigest: string;
  readonly modelFileId: string;
  readonly name: string;
  readonly format: "dwg" | "dxf" | "pdf";
  readonly page?: number;
  readonly sourceFileDigest: string;
  readonly vectors: UnderlayVectorData;
  /** Optional drawing series identifier shared across revisions (e.g. `"A-101"`). */
  readonly drawingKey?: string;
  /** Optional revision label (e.g. `"A"`, `"B"`, `"1"`, `"Rev 2"`, `"2026-03-15"`). */
  readonly revision?: string;
  /** Optional ISO calendar date (`YYYY-MM-DD`) when this revision was issued. */
  readonly revisionDate?: string;
  /** Optional prior `drawing_underlay` element id superseded by this revision. */
  readonly supersedes?: string;
}

export type LinkCadUnderlaySpec = {
  /** Opaque uploaded file id. Never pass a signed URL. */
  readonly modelFileId?: string;
  /** Optional explicit underlay element id (deterministic `ctx.id(...)` used when omitted). */
  readonly id?: string;
  /** Display name (usually the file name, e.g. `"A-101_Arch_Background.dwg"`). */
  readonly name: string;
  /** Optional source reference/path/URI stored on the underlay record. */
  readonly ref?: string;
  /** SHA-256 (sha256:<hex>) of the exact original bytes, from the reader that supplied the vectors. */
  readonly sourceFileDigest?: string;
  /** Optional drawing series identifier shared across revisions of the same drawing (e.g. `"A-101"`). */
  readonly drawingKey?: string;
  /** Optional revision label on this issued drawing (e.g. `"A"`, `"B"`, `"1"`, `"Rev 2"`, `"2026-03-15"`). */
  readonly revision?: string;
  /** Optional ISO calendar date (`YYYY-MM-DD`) when this revision was issued. */
  readonly revisionDate?: string;
  /** Optional prior `drawing_underlay` element id directly superseded by this revision. */
  readonly supersedes?: string;
  /** Optional PDF page number (1-indexed, for `"pdf"`). */
  readonly page?: number;
  /** 3D host plane: a level, a reference plane, a section/elevation view plane, or an explicit 3D plane. */
  readonly host: CadUnderlayHostSpec;
  /** Extracted CAD/PDF vector linework + layers (`UnderlayVectorData` or object segments). */
  readonly vectors: UnderlayVectorData | LinkCadVectorInput;
  /** Where the first calibration point (otherwise the source origin) lands in host coordinates. */
  readonly modelAt?: { readonly x: Measure; readonly y: Measure };
  /** Rotation in the host plane (degrees counter-clockwise). */
  readonly rotationDeg?: number;
  /** Bind this underlay to one specific view id/name only (Revit "Current view only"). Omitted = visible in 3D (not in a Realistic view) and all matching views. */
  readonly viewOnly?: string;
  /** Draw behind model elements (`"background"`, default) or over them (`"foreground"`). */
  readonly displayMode?: UnderlayDisplayMode;
  /** Layer color presentation: `"preserve"` (CAD colors), `"halftone"` (screened background), or `"monochrome"`. */
  readonly colorMode?: UnderlayColorMode;
  /** CAD layer names to switch off initially. */
  readonly hiddenLayers?: readonly string[];
  /** Opacity percentage `10..100` (default `55`). */
  readonly opacityPct?: number;
  /** Lock position after linking (default `true`). */
  readonly locked?: boolean;
  /** Drawing units for CAD. A PDF uses its calibration even if a unit is also supplied. */
  readonly cadUnit?: CadUnit;
} & (
  | { readonly format?: "dwg" | "dxf"; readonly paperScale?: never; readonly twoPoints?: never }
  | { readonly format: "pdf"; readonly paperScale: string; readonly twoPoints?: never }
  | {
      readonly format: "pdf";
      readonly paperScale?: never;
      /** Two positions in source PDF points and the real length between them. */
      readonly twoPoints: {
        readonly a: { readonly x: number; readonly y: number };
        readonly b: { readonly x: number; readonly y: number };
        readonly distance: Measure;
      };
    }
);

export interface EditCadUnderlayPatch {
  /** Re-host onto another level, reference plane, section/elevation view plane, or 3D plane. */
  readonly host?: CadUnderlayHostSpec;
  /** Bind to one view id/name, or `null` to show across 3D and all matching views. */
  readonly viewOnly?: string | null;
  readonly displayMode?: UnderlayDisplayMode;
  readonly colorMode?: UnderlayColorMode;
  readonly hiddenLayers?: readonly string[];
  readonly visible?: boolean;
  readonly opacityPct?: number;
  readonly locked?: boolean;
  readonly modelAt?: { readonly x: Measure; readonly y: Measure };
  readonly rotationDeg?: number;
  /** Drawing series identifier (e.g. `"A-101"`), or `null` to clear. */
  readonly drawingKey?: string | null;
  /** Revision label (e.g. `"B"`, `"Rev 2"`), or `null` to clear. */
  readonly revision?: string | null;
  /** ISO calendar date (`YYYY-MM-DD`), or `null` to clear. */
  readonly revisionDate?: string | null;
  /** Prior `drawing_underlay` element id directly superseded by this revision, or `null` to clear. */
  readonly supersedes?: string | null;
}

export interface LatestUnderlayOptions {
  /** Filter to one file format (`"pdf"`, `"dwg"`, `"dxf"`, or `"image"`). */
  readonly format?: DrawingUnderlay["source"]["format"];
  /** Filter to underlays hosted on one level (level id or level name). */
  readonly level?: string;
  /** Include hidden underlays (default `true`, because prior or paired revisions are commonly hidden). */
  readonly includeHidden?: boolean;
}

export type { LatestUnderlayOrder, LatestUnderlayResult, UnderlayRevisionEntry };

export interface UnderlaySummary {
  readonly modelFileId?: string;
  readonly page?: number;
  readonly id: string;
  readonly name: string;
  readonly format: DrawingUnderlay["source"]["format"];
  /** Original file SHA-256, if recorded at intake. */
  readonly sourceFileDigest?: string;
  /** Drawing series identifier shared across revisions of the same drawing, if recorded. */
  readonly drawingKey?: string;
  /** Revision label on this issued drawing, if recorded. */
  readonly revision?: string;
  /** ISO calendar date (`YYYY-MM-DD`) when this revision was issued, if recorded. */
  readonly revisionDate?: string;
  /** Prior `drawing_underlay` element id directly superseded by this revision, if recorded. */
  readonly supersedes?: string;
  readonly hostKind: "level" | "reference_plane" | "view_plane" | "plane";
  /** Level used for plan tracing. A custom or vertical plane has no host level. */
  readonly hostLevelId: string | null;
  readonly hostLabel: string;
  readonly orientation: "horizontal" | "vertical" | "oblique" | null;
  readonly calibrated: boolean;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly opacityPct: number;
  readonly displayMode: UnderlayDisplayMode;
  readonly colorMode: UnderlayColorMode;
  readonly viewOnlyId: string | null;
  readonly layers: readonly string[];
  readonly hiddenLayers: readonly string[];
  readonly segmentCount: number;
  readonly textCount: number;
  /** True when the reader hit its line or text cap and omitted part of the drawing. */
  readonly truncated?: boolean;
  /** Number of valid vector segments omitted at the import cap. Omitted when 0. */
  readonly droppedSegments?: number;
  /** Number of valid text items omitted at the import cap. Omitted when 0. */
  readonly droppedTexts?: number;
  /** Plain-language truncation notice when `truncated` is true. */
  readonly truncationNote?: string;
  /** True when the underlay references a content-addressed vector record that is missing from the model. */
  readonly vectorsMissing?: boolean;
  /** Plain-language reason when `vectorsMissing` is true. */
  readonly vectorsMissingReason?: string;
  /** External drawings declared by the primary CAD file. Their bytes were not opened. */
  readonly externalDrawingCount?: number;
}

/** `ViewChanges.siteImagery` as the stored `ViewProps.siteImagery` patch (`null` switches it off). */
function viewSiteImageryPatch(v: NonNullable<ViewChanges["siteImagery"]> | null): { show: boolean; opacityPct?: number; halftone?: boolean } | null {
  if (v === null || v === false) return null;
  if (v === true) return { show: true };
  if (v.opacityPct !== undefined && (!Number.isFinite(v.opacityPct) || v.opacityPct < 10 || v.opacityPct > 100)) {
    throw new ScriptRunError(`documents.setView: siteImagery.opacityPct must be 10–100 (got ${v.opacityPct}).`);
  }
  return { show: true, ...(v.opacityPct !== undefined ? { opacityPct: v.opacityPct } : {}), ...(v.halftone !== undefined ? { halftone: v.halftone } : {}) };
}

/** Proposed source-reviewed metadata and an optional fresh native publication draft. */
export interface PublicationMetadataInput {
  readonly claims: readonly PublicationClaim[];
  readonly draft?: PublicationDraft;
}

export type PublicationMetadataReview = ReturnType<typeof preparePublicationReview>["report"];

function publicationReview(ctx: ScriptContext, input: PublicationMetadataInput) {
  const slice = sliceOf(ctx);
  if (!slice || (!slice.complete && !slice.reads.kinds?.includes("organization"))) {
    throw new ScriptRunError('Read the "organization" kind to review existing publication evidence.');
  }
  return onWorking(ctx, "documents.previewPublicationMetadata", (model) => preparePublicationReview(model, input));
}

export type {
  ComponentCatalog,
  ComponentRatingQuery,
  ComponentRatingReview,
  PinnedComponentCatalog,
  SpecCensusOverallStatus,
  SpecCensusRow,
  SpecCitationOccurrence,
  SpecReferenceCensusReport,
  SpecReferenceCoverage,
  SpecReferenceStatus,
  SpecSheetSection,
  SpecSheetTableSpec,
  SpecSourceMeta,
  SpecTableOfContents,
  SpecTocEntry,
  SpecTocOccurrence,
} from "@permitzip/bim-kernel";

/** How a plan prints its grid heads, as `documents.gridHeads` takes it. */
export interface GridHeadsSpec {
  /** Jog overlapping heads on their own (the default on new plans). `false` disables automatic jogging without clearing manual placements. */
  readonly auto?: boolean;
  /** Put heads where you want them: the grid (its id or its name), the end ("start" or "end" of the grid line) and the sideways offset from the line in paper millimetres (positive turns left of the way out). Other heads stay as they were. */
  readonly place?: readonly { readonly grid: string; readonly end: "start" | "end"; readonly offset: Measure }[];
  /** Hand a head back to automatic jogging: the grids (ids or names) whose placed heads are cleared, or "all". */
  readonly clear?: readonly string[] | "all";
}

/** Which furniture and casework outlines a floor plan draws, as `documents.componentFootprints` takes it. A switch left out stays as the plan has it, unset when it was never set. */
export interface ComponentFootprintsSpec {
  readonly furniture?: boolean;
  readonly casework?: boolean;
}

/** A framing plan's structural annotation, as `documents.structuralAnnotation` takes it. */
export interface StructuralAnnotationSpec {
  /** Kept so older scripts still run. A plan has one key, so it changes nothing. */
  readonly notation?: "compact" | "legacy";
  readonly references?: readonly {
    readonly id: string;
    /** Where the marker sits on the plan. */
    readonly at: { readonly x: Measure; readonly y: Measure };
    /** The datum: a level's id with an optional offset from its floor... */
    readonly level?: string;
    readonly offset?: Measure;
    /** ...or one stated elevation. */
    readonly elevation?: Measure;
    /** The part of the plan it governs; absent: the whole plan. */
    readonly region?: { readonly min: { readonly x: Measure; readonly y: Measure }; readonly max: { readonly x: Measure; readonly y: Measure } };
    readonly label?: string;
  }[];
}

function requireConflictQuestions(ctx: ScriptContext): void {
  const slice = sliceOf(ctx);
  if (!slice || !sliceHoldsAll(slice, QUESTION_KIND)) {
    throw new ScriptReadError('Include "question" in reads.kinds to list existing conflicts, detect duplicates and assign question numbers.');
  }
}

export interface RetargetTagsSpec {
  /** The element or elements being replaced, still in the model. */
  readonly from: string | readonly string[];
  /** The element that replaces them. */
  readonly to: string;
  /** Only these tags. Absent: every tag on `from`. */
  readonly tags?: readonly string[];
}
const RETARGET_TAGS_OPTIONS = knownOptionKeys<RetargetTagsSpec>({ from: true, to: true, tags: true });

/** A tag `documents.retargetTags` moved, with the lines it printed before and prints now. */
export interface RetargetedTagReport {
  readonly tagId: string;
  readonly viewId: string;
  readonly view: string;
  readonly from: string;
  readonly printed: readonly string[];
  readonly prints: readonly string[];
}

export const documents = {
  /** The Files page's next issue per sheet. Null when the host does not supply issued sets. */
  issuedAgain(ctx: ScriptContext): readonly IssuedAgainRow[] | null {
    const slice = sliceOf(ctx);
    if (!slice?.reads.issuedAgain) throw new ScriptReadError("Declare reads.issuedAgain: true to compare issued drawing sets.");
    return slice.issuedAgain ?? null;
  },

  /**
   * Named layout points on one level for a total station or layout tool: grid intersections (`A-3`), both ends of named
   * walls (`<wall>-S`, `<wall>-E`), wall sleeves, floor sleeves / slab openings (`"floor_sleeve"`), column centres
   * (`"column_center"` or `{ columns: ids }`), named parts' insertion points (code `part`), and run supports' ceiling
   * anchor drill points (`<support>-A1`, code `anchor`). Honours explicit stored `layout.point_name` values so point IDs
   * stay stable across re-exports and flags duplicates cleanly. Export them with `documents.exportModel` in
   * `"layout-points-csv"`, `"layout-points-dxf"`, `"layout-points-landxml"`, `"layout-points-geojson"`, or
   * `"layout-points-gsi"`, or plot a live field sheet with
   * `documents.layoutPointsSheet`.
   */
  layoutPoints(ctx: ScriptContext, spec: LayoutPointsSpec): LayoutPointSet {
    return layoutPoints(ctx, spec);
  },
  /** Store or clear an explicit stable total-station point name (`layout.point_name`) on an element so it keeps the same point ID across re-exports. */
  setLayoutPointName(ctx: ScriptContext, element: string | { readonly id: string }, name: string | null): void {
    setLayoutPointName(ctx, element, name);
  },
  /** Create a live field layout sheet placing crosshair point markers and names on a floor plan beside a live coordinate table with survey basis and revision footer. */
  layoutPointsSheet(ctx: ScriptContext, spec: LayoutPointsSheetSpec): LayoutPointsSheetResult {
    return layoutPointsSheet(ctx, spec);
  },
  /** Measure the drawn plan outlines named in a typed brief on this script's authorized slice. */
  measureDesignOption(ctx: ScriptContext, brief: DesignOptionBrief): DesignOptionEvidence {
    const records = Object.fromEntries(designOptionSelectedIds(brief).map((id) => [id, ctx.model.find(id)]));
    return measureDesignOption(brief, records);
  },
  /** Stage a same-scale comparison sheet from two supplied reports and their brief. */
  drawDesignOptionPair(ctx: ScriptContext, input: { readonly brief: DesignOptionBrief; readonly base: DesignOptionEvidence;
    readonly left: DesignOptionEvidence; readonly right: DesignOptionEvidence; readonly titles: readonly [string, string]; readonly number: string }): string | null {
    const layout = layoutDesignOptionPair(input.brief, input.base, input.left, input.right);
    if (layout.status !== "laid_out") {
      ctx.report("Design comparison not drawn", layout.reason);
      return null;
    }
    const sheetId = ctx.id("design-option-pair");
    for (const step of designOptionPairSheetCommands(layout, { sheetId, titles: input.titles, number: input.number })) ctx.edit(step);
    return sheetId;
  },
  /** Return the project elevation of a native run, fitting or part, the base of a wall or column, or the sill of an opening (a door's threshold), and optionally label it. */
  spotElevation(ctx: ScriptContext, spec: SpotElevationSpec): Measure {
    assertKnownOptions(spec, SPOT_ELEVATION_OPTIONS, "documents.spotElevation");
    const { label } = spec;
    if (label) assertKnownOptions(label, SPOT_LABEL_OPTIONS, "documents.spotElevation label");
    const { elevation, ref, at, viewId } = onWorking(ctx, "documents.spotElevation", model => {
      const el = model.elements[spec.elementId];
      if (el?.kind !== "run_segment" && el?.kind !== "run_fitting" && el?.kind !== "part" && el?.kind !== "wall" && el?.kind !== "column" && el?.kind !== "opening") {
        throw new ScriptRunError("Expected a run segment, fitting, part, wall, column or opening in the working model.");
      }
      if (el.kind === "opening" && !model.elements[el.hostId]) throw new ScriptRunError("Spot elevations need the opening's host wall. Include the wall and its level in reads.");
      if ("levelId" in el && model.elements[el.levelId]?.kind !== "level") throw new ScriptRunError("Spot elevations need the host level. Include levels in reads.");
      const hasLine = el.kind === "run_segment" || el.kind === "wall";
      const anchor = spec.anchor ?? (hasLine ? "mid" : "insertion");
      if (!hasLine && anchor !== "insertion") throw new ScriptRunError("Use insertion for a fitting, part, column or opening.");
      const ref = { elementId: el.id, anchor };
      const point = modelAnchor(model, ref);
      if (!point) throw new ScriptRunError("The spot elevation anchor is unavailable.");
      // The height the label prints on a plan: a wall's anchor carries none of its own, and a column's or an opening's is its middle.
      const height = spotHeightMm(model, ref, point);
      if (typeof height !== "number") throw new ScriptRunError("Spot elevations need the host level. Include levels in reads.");
      const view = label && viewIn(model, label.view, "Spot elevation view");
      if ((el.kind === "wall" || el.kind === "column" || el.kind === "opening") && (view?.viewType === "section" || view?.viewType === "elevation")) throw new ScriptRunError("A wall's, column's or opening's spot elevation can be labeled on a plan or a detail, not in a section or elevation. Label it on a plan.");
      return { elevation: measure("length", height, "mm"), ref, at: view && anchorInView(model, view, ref), viewId: view?.id };
    });
    if (label && viewId) {
      if (!at) throw new ScriptRunError("The anchor cannot be projected in the requested view.");
      ctx.edit({ type: "add_drawing_item", itemId: label.id ?? ctx.id("spot"), ownerId: viewId, shape: "dimension",
        points: [at, { x: mm(label.head.x, "Spot head x"), y: mm(label.head.y, "Spot head y") }],
        dim: { kind: "spot_elevation", offsetMm: 0, refs: [ref] } });
    }
    return elevation;
  },

  /**
   * Preview exact-audience dates without changing the model or sending anything.
   * Business-day rules need explicit weekends, holidays and coverage. Missing
   * events remain pending, and an estimated window never becomes a deadline.
   */
  reviewAudienceDates(input: AudienceCalendarInput): AudienceCalendarReview {
    return reviewAudienceDates(input);
  },
  ...projectIntake,
  /** Preview a positive list against the working copy. Does not pin, print, approve or issue the model. */
  issueVariantPlan(ctx: ScriptContext, selection: IssueVariantSelection): IssueVariantPlan {
    return onWorking(ctx, "documents.issueVariantPlan", (model) => projectIssueVariant(model, selection).plan);
  },

  /** Preview a sourced registry and the values permitted on a fresh draft, without saving anything. */
  previewPublicationMetadata(ctx: ScriptContext, input: PublicationMetadataInput): PublicationMetadataReview {
    return publicationReview(ctx, input).report;
  },
  /** Stage registry evidence and an optional new draft for ordinary model approval. Never updates an issued set. */
  stagePublicationMetadata(ctx: ScriptContext, input: PublicationMetadataInput, digest: string): { readonly draftId?: string } {
    const prepared = publicationReview(ctx, input);
    if (prepared.report.digest !== digest) throw new ScriptRunError("Review the current publication metadata again and use its exact digest.");
    const draft = prepared.report.draft;
    ctx.edit({ type: "set_project_publication", claims: [...prepared.claims], reviewDigest: digest,
      expectedRevision: prepared.report.baseRevision,
      ...(draft ? { draft: { number: draft.number, name: draft.name } } : {}),
    });
    if (!draft) return {};
    const draftId = ctx.id("publication-draft");
    ctx.edit({ type: "create_sheet", sheetId: draftId, number: draft.number, name: draft.name, discipline: "general",
      fields: { ...draft.fields, issue_purpose: "DRAFT / NOT ISSUED" },
    });
    return { draftId };
  },
  /** Uses the existing draft sheet fields; never sets names, approvals or seal statements. */
  bindReviewedTitleBlock(ctx: ScriptContext, sheetId: string, profile: ReviewedTitleProfile): void {
    ctx.model.get(sheetId);
    const fields = onWorking(ctx, "documents.bindReviewedTitleBlock", (model) => {
      const sheet = model.elements[sheetId];
      if (sheet?.kind !== "sheet" || sheet.deleted) throw new ScriptRunError("Choose a live, unissued draft sheet.");
      return reviewedDraftTitleFields(sheet, profile);
    });
    ctx.edit({ type: "set_sheet_properties", sheetId, fields });
  },

  /** Read-only checks on supplied observations. This cannot attest an original PDF or verify a signature. */
  reviewTitleBlock(profile: ReviewedTitleProfile, discipline: string, observations: readonly TitleFieldObservation[]) {
    return { ...reviewTitleBlockFields(profile, discipline, observations), evidenceOrigin: "supplied_observations_only" as const };
  },
  /**
   * Print Proof: check one sheet against the model that printed it. Labels that collide (estimated text boxes),
   * automatic part marks with no position inside the annotation crop (`part_mark_omitted`, located at the part),
   * space labels printed outside their outline, printed values that disagree with the model, lengths a metric
   * model still prints in feet and inches, `title_block_overflow` (a title block value too long for its slot even
   * wrapped and shrunk to 1.8 mm text, so it prints cut short with "…"; a value that wrapped or shrank to fit is not
   * a finding) and `viewport_overhang` (a viewport whose printed frame runs past the drawing area, inside the border
   * and left of the title block: the same rule and words as the warning an edit gets, and as
   * `documents.inspectSheetLayout`'s `outOfBounds`) and `viewport_overlap` (two viewports whose printed frames
   * overlap, a schedule's frame taking in its group and grand totals and footer notes) and `schedule_overflow` (a split schedule with more rows
   * than its sections have room for: the last one prints them past its height). `note_overhang` flags sheet notes,
   * notes inside fitting detail frames, keynote lists, tables and blocks printing across the border or into the title strip. `faces_unordered` is a shaded 3D view with too many
   * surfaces passing through each other to put in order, so some may print over nearer ones. `labelsOnly` skips these
   * layout checks. Both modes report one `collision` per solid horizontal sheet line crossing at least 1 mm
   * of a printed word in a schedule. The finding names the line and schedule so the line can be moved or shortened.
   * `printHash` names the sheet's native drawing as it prints now (not the model revision, nor linked backgrounds).
   * Read-only; needs `reads: { all: true }`. `sheet` is a sheet id, number or title.
   */
  proofSheet(ctx: ScriptContext, sheet: string, spec: ProofSheetSpec = {}): ProofSheetReport {
    return onCompleteWorking(ctx, "documents.proofSheet", (model) => {
      const r = kernelSheetProof(model, resolveSheetElement(ctx, model, sheet).id, {
        // The hash below needs the full base drawing. Proof overlays review marks without changing that base.
        preparePrint: true,
        ...(spec.projectName !== undefined ? { projectName: spec.projectName } : {}),
        ...(spec.labelsOnly !== undefined ? { labelsOnly: spec.labelsOnly } : {}),
      });
      const max = Math.max(1, Math.min(500, Math.round(spec.maxFindings ?? 50)));
      const kinds = spec.kinds && new Set(spec.kinds);
      const details = kinds ? r.findings.filter((f) => kinds.has(f.kind)) : r.findings;
      return { ...r, findings: details.slice(0, max), totalFindings: r.findings.length, printHash: sheetPrintHash(model, r.sheetId, spec.projectName) };
    });
  },

  /**
   * Tag audit across the set (#2149): reads each row of a schedule (or category) against the marks that print on floor
   * and ceiling plans placed on sheets. Pass `schedule` (schedule id/name or list) or `category` (category name or
   * class id, such as `"doors"`, `"arch.door"`, or `["doors", "windows"]`). When `category` is given, any placed
   * schedules of that category are audited; when none are placed, every live element of that category is audited
   * directly without needing a schedule view first. `rows` gives each row's mark and every (sheet, plan, tag) that
   * prints it. `scheduledNotTagged` lists rows whose mark prints on no placed plan (a tag the plan hides, or one only
   * in a plan on no sheet, does not count). `markedByPlanOnly` lists doors and windows whose mark prints only as the
   * plan's own mark, where no tag labels them (`tagId: null`). `taggedNotScheduled` lists printed marks on elements of
   * the audited kind (the schedule's source before its filters, or the requested category) that are no row of it.
   * `duplicateMarks` lists one mark on more than one row of the same schedule or category (matched on category and
   * mark); a schedule whose rows each stand for several elements (a type schedule) reports none. `noMark` lists rows
   * with no mark. `sheets` limits the set to those sheets. Automatic part marks and older model-level tags do not
   * count yet. Reports only; it fixes nothing (`documents.autoTag` adds tags). Read-only; needs `reads: { all: true }`.
   */
  tagAudit(ctx: ScriptContext, spec: TagAuditSpec): TagAuditReport {
    if (Array.isArray(ctx) || !spec || typeof spec !== "object") {
      throw new ScriptRunError('documents.tagAudit(ctx, spec) takes your script\'s ctx, then { schedule: "Door Schedule" } or { category: "doors" }.');
    }
    assertKnownOptions(spec, TAG_AUDIT_OPTIONS, "documents.tagAudit");
    const hasSchedule = spec.schedule !== undefined;
    const hasCategory = spec.category !== undefined;
    if (hasSchedule && hasCategory) throw new ScriptRunError("documents.tagAudit takes schedule or category, not both.");
    if (!hasSchedule && !hasCategory) throw new ScriptRunError('documents.tagAudit needs schedule or category, such as { schedule: "Door Schedule" } or { category: "doors" }.');
    const invalidRef = (ref: unknown) => typeof ref !== "string" || !ref.trim();
    const refs = !hasSchedule ? undefined : typeof spec.schedule === "string" ? [spec.schedule] : isReadonlyArray(spec.schedule) ? spec.schedule : [];
    if (refs && (refs.length === 0 || [...refs].some(invalidRef))) throw new ScriptRunError('documents.tagAudit needs schedule: a schedule id or name, such as "Door Schedule", or a list of them.');
    const catRefs = !hasCategory ? undefined : typeof spec.category === "string" ? [spec.category] : isReadonlyArray(spec.category) ? spec.category : [];
    if (catRefs && (catRefs.length === 0 || [...catRefs].some(invalidRef))) throw new ScriptRunError('documents.tagAudit: category must be a category name or class id, such as "doors" or "arch.door", or a list of them.');
    if (spec.sheets !== undefined && (!isReadonlyArray(spec.sheets) || [...spec.sheets].some(invalidRef))) throw new ScriptRunError("documents.tagAudit: sheets must be a list of sheet ids, numbers or titles.");
    if (spec.maxRows !== undefined && !Number.isFinite(spec.maxRows)) throw new ScriptRunError("documents.tagAudit: maxRows must be a finite number.");
    return onCompleteWorking(ctx, "documents.tagAudit", (model) => {
      const ids = refs?.map((ref) => {
        const view = viewIn(model, ref, "schedule view");
        if (view.viewType !== "schedule") throw new ScriptRunError(`${view.name} is a ${view.viewType.replace("_", " ")}, not a schedule.`);
        return view.id;
      });
      const sheetIds = spec.sheets?.map((ref) => resolveSheetElement(ctx, model, ref).id);
      let r: TagAuditResult;
      try {
        r = kernelTagAudit(model, { ...(ids ? { scheduleIds: ids } : { categories: catRefs }), ...(sheetIds ? { sheetIds } : {}) });
      } catch (err) {
        throw new ScriptRunError(`documents.tagAudit: ${err instanceof Error ? err.message : String(err)}`);
      }
      const max = Math.max(1, Math.min(2000, Math.round(spec.maxRows ?? 500)));
      return { ...r, rows: r.rows.slice(0, max), rowsTruncated: r.rows.length > max };
    });
  },

  /**
   * Print Proof across the set (#2149): `documents.proofSheet`'s checks on every sheet, or `sheets`, plus one kind
   * only the set mode adds, `callout_unresolved`: a callout whose head prints that the view it points at is on no
   * sheet ("NOT ON A SHEET") or gone ("VIEW REMOVED"), or, with its label hidden, prints "—" for the sheet. A callout
   * in a view on no sheet prints nowhere and is not reported. `counts` totals each kind over the set; `sheets` gives
   * each sheet's counts, in set order. Findings carry their sheet. Reports only. Read-only; needs `reads: { all: true }`.
   * A large set takes a while: each sheet is drawn once.
   */
  proofSet(ctx: ScriptContext, spec: ProofSetSpec = {}): ProofSetReport {
    if (Array.isArray(ctx) || !spec || typeof spec !== "object") throw new ScriptRunError("documents.proofSet(ctx, spec?) takes your script's ctx, then { sheets?, kinds?, maxFindings? }.");
    assertKnownOptions(spec, PROOF_SET_OPTIONS, "documents.proofSet");
    if (spec.sheets !== undefined && (!isReadonlyArray(spec.sheets) || spec.sheets.some((ref) => typeof ref !== "string" || !ref.trim()))) throw new ScriptRunError("documents.proofSet: sheets must be a list of sheet ids, numbers or titles.");
    if (spec.maxFindings !== undefined && !Number.isFinite(spec.maxFindings)) throw new ScriptRunError("documents.proofSet: maxFindings must be a finite number.");
    return onCompleteWorking(ctx, "documents.proofSet", (model) => {
      const sheetIds = spec.sheets?.map((ref) => resolveSheetElement(ctx, model, ref).id);
      const r = kernelSetProof(model, {
        ...(sheetIds ? { sheetIds } : {}),
        ...(spec.projectName !== undefined ? { projectName: spec.projectName } : {}),
        ...(spec.labelsOnly !== undefined ? { labelsOnly: spec.labelsOnly } : {}),
      });
      const max = Math.max(1, Math.min(2000, Math.round(spec.maxFindings ?? 200)));
      const kinds = spec.kinds && new Set(spec.kinds);
      const details = kinds ? r.findings.filter((f) => kinds.has(f.kind)) : r.findings;
      return { sheets: r.sheets, counts: r.counts, findings: details.slice(0, max), totalFindings: r.findings.length };
    });
  },

  /**
   * Does each printed schedule cell say what the model stores (#2149)? Reads every cell of the list schedules named by
   * `schedule`, those placed on `sheets`, or all of them, against the value stored on the row's element, then on its
   * type. Kinds: `not_printed` (a stored value the cell leaves blank or prints as something else), `differs_from_type`
   * (the element's own value against its type's, for a person to decide), `not_stored` (one per column: cells blank
   * because nothing is stored for those elements) and `empty_column` (nothing stored on any row). A cell with no stored
   * value to hold it against, such as an area worked out from geometry, counts as `unchecked`, never as agreeing. The
   * first two kinds come first in `findings`. Form schedules are skipped. Reports only. Read-only; needs `reads: { all: true }`.
   */
  reviewSchedules(ctx: ScriptContext, spec: ReviewSchedulesSpec = {}): ReviewSchedulesReport {
    if (Array.isArray(ctx) || !spec || typeof spec !== "object") throw new ScriptRunError("documents.reviewSchedules(ctx, spec?) takes your script's ctx, then { schedule?, sheets?, maxFindings? }.");
    assertKnownOptions(spec, REVIEW_SCHEDULES_OPTIONS, "documents.reviewSchedules");
    const invalidRef = (ref: unknown) => typeof ref !== "string" || !ref.trim();
    const refs = spec.schedule === undefined ? undefined : typeof spec.schedule === "string" ? [spec.schedule] : isReadonlyArray(spec.schedule) ? spec.schedule : [];
    if (refs && (refs.length === 0 || [...refs].some(invalidRef))) throw new ScriptRunError('documents.reviewSchedules: schedule must be a schedule id or name, such as "Door Schedule", or a list of them.');
    if (spec.sheets !== undefined && (!isReadonlyArray(spec.sheets) || [...spec.sheets].some(invalidRef))) throw new ScriptRunError("documents.reviewSchedules: sheets must be a list of sheet ids, numbers or titles.");
    if (spec.maxFindings !== undefined && !Number.isFinite(spec.maxFindings)) throw new ScriptRunError("documents.reviewSchedules: maxFindings must be a finite number.");
    return onCompleteWorking(ctx, "documents.reviewSchedules", (model) => {
      const scheduleIds = refs?.map((ref) => {
        const view = viewIn(model, ref, "schedule view");
        if (view.viewType !== "schedule") throw new ScriptRunError(`${view.name} is a ${view.viewType.replace("_", " ")}, not a schedule.`);
        return view.id;
      });
      const sheetIds = spec.sheets?.map((ref) => resolveSheetElement(ctx, model, ref).id);
      const reviews = kernelReviewSchedules(model, { ...(scheduleIds ? { scheduleIds } : {}), ...(sheetIds ? { sheetIds } : {}) });
      const all = reviews.flatMap((r) => r.findings);
      const of = (kind: ScheduleReviewKind) => all.filter((f) => f.kind === kind);
      const kinds = { not_printed: of("not_printed"), differs_from_type: of("differs_from_type"), not_stored: of("not_stored"), empty_column: of("empty_column") };
      return {
        schedules: reviews.map(({ findings: _, ...rest }) => rest),
        counts: { not_printed: kinds.not_printed.length, differs_from_type: kinds.differs_from_type.length, not_stored: kinds.not_stored.length, empty_column: kinds.empty_column.length },
        findings: Object.values(kinds).flat().slice(0, Math.max(1, Math.min(2000, Math.round(spec.maxFindings ?? 200)))),
        totalFindings: all.length,
      };
    });
  },

  /**
   * The drawing index against the set (#2149). Reads an index (`entries` from an issued or received set, or a sheet
   * list schedule: `schedule`, else every sheet list placed on a sheet) and matches each line to a sheet by number.
   * Kinds: `not_in_set` (a line no sheet has), `not_in_index` (a sheet the index leaves out), `title_differs` and
   * `revision_differs` (against the sheet's title block: its title, in capitals, and its latest revision), and
   * `number_format`, a note for a number that matches only once case, spaces, dashes, dots and leading zeros are set
   * aside ("A101" for "A-101"). A line with no title or revision is not compared on it. A sheet list prints each
   * sheet's own values, so from the model only sheets its filters leave out can differ. `sheets` limits the set.
   * Reports only. Read-only; needs `reads: { all: true }`.
   */
  indexCheck(ctx: ScriptContext, spec: IndexCheckSpec = {}): IndexCheckReport {
    if (Array.isArray(ctx) || !spec || typeof spec !== "object") throw new ScriptRunError("documents.indexCheck(ctx, spec?) takes your script's ctx, then { entries? | schedule?, sheets? }.");
    assertKnownOptions(spec, INDEX_CHECK_OPTIONS, "documents.indexCheck");
    if (spec.entries !== undefined && spec.schedule !== undefined) throw new ScriptRunError("documents.indexCheck takes entries or schedule, not both.");
    if (spec.entries !== undefined && (!isReadonlyArray(spec.entries) || spec.entries.some((e) => !e || typeof e !== "object" || typeof e.number !== "string" || !e.number.trim() || (e.title !== undefined && typeof e.title !== "string") || (e.revision !== undefined && typeof e.revision !== "string")))) {
      throw new ScriptRunError('documents.indexCheck: entries must be a list of { number, title?, revision? }, such as { number: "A-101", title: "FLOOR PLAN", revision: "2" }.');
    }
    const refs = spec.schedule === undefined ? undefined : typeof spec.schedule === "string" ? [spec.schedule] : isReadonlyArray(spec.schedule) ? spec.schedule : [];
    if (refs && (refs.length === 0 || refs.some((ref) => typeof ref !== "string" || !ref.trim()))) throw new ScriptRunError('documents.indexCheck: schedule must be a sheet list schedule id or name, such as "Drawing Index", or a list of them.');
    if (spec.sheets !== undefined && (!isReadonlyArray(spec.sheets) || spec.sheets.some((ref) => typeof ref !== "string" || !ref.trim()))) throw new ScriptRunError("documents.indexCheck: sheets must be a list of sheet ids, numbers or titles.");
    return onCompleteWorking(ctx, "documents.indexCheck", (model) => {
      const scheduleIds = refs?.map((ref) => {
        const view = viewIn(model, ref, "schedule view");
        if (view.viewType !== "schedule") throw new ScriptRunError(`${view.name} is a ${view.viewType.replace("_", " ")}, not a schedule.`);
        return view.id;
      });
      const sheetIds = spec.sheets?.map((ref) => resolveSheetElement(ctx, model, ref).id);
      try {
        return kernelSheetIndexCheck(model, { ...(spec.entries ? { entries: spec.entries } : {}), ...(scheduleIds ? { scheduleIds } : {}), ...(sheetIds ? { sheetIds } : {}) });
      } catch (err) {
        throw new ScriptRunError(`documents.indexCheck: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  },

  /**
   * Print a one-page site summary: zoning fit, yield, cost, embodied carbon (A1 to A3), optional side-by-side
   * design options and an optional design risk block, each figure with its source and state. Zoning and yield come
   * from the civil site statistics of the parcel; cost from `cost.proForma` when the script gives its own assumptions,
   * with amounts withheld unless `showAmounts` is true; carbon from caller-supplied A1–A3 factors (never stored in the
   * model) or `"Not estimated"` (never zero); options from `checks.compareOptions` (1 to 3 options beside baseline,
   * no verdict or score); risk from `checks.riskReport` (`true`, options, or a pre-computed `RiskReport`, showing
   * counts by source, unlocated count, and highest-density rooms/levels side by side with no composite score). Set
   * `units: "metric"` for metric display and `refresh: true` to update an existing sheet in place. Needs `reads: { all: true }`.
   */
  siteSummarySheet(ctx: ScriptContext, spec: SiteSummarySheetSpec): SiteSummarySheet {
    if (Array.isArray(ctx) || !spec || typeof spec !== "object") {
      throw new ScriptRunError('documents.siteSummarySheet(ctx, spec) takes your script\'s ctx, then { number, parcelId?, sources?, proForma?, showAmounts?, carbon?, options?, risk?, units?, refresh? }.');
    }
    assertKnownOptions(spec, SITE_SUMMARY_SHEET_OPTIONS, "documents.siteSummarySheet");
    const number = typeof spec.number === "string" ? spec.number.trim() : "";
    if (!number) throw new ScriptRunError("documents.siteSummarySheet: give the sheet a number, like \"G-011\".");
    const name = spec.name ?? "SITE SUMMARY";
    nameFits("Sheet number", number, SHEET_NUMBER_MAX_CHARS);
    nameFits("Sheet name", name, SHEET_NAME_MAX_CHARS);
    if (spec.showAmounts !== undefined && typeof spec.showAmounts !== "boolean") throw new ScriptRunError("documents.siteSummarySheet: showAmounts is true or false.");
    if (spec.refresh !== undefined && typeof spec.refresh !== "boolean") throw new ScriptRunError("documents.siteSummarySheet: refresh is true or false.");
    const summaryUnits: SiteSummaryUnits = spec.units ?? "imperial";
    if (!(SITE_SUMMARY_UNITS as readonly string[]).includes(summaryUnits)) {
      throw new ScriptRunError(`documents.siteSummarySheet: units must be ${SITE_SUMMARY_UNITS.map((u) => `"${u}"`).join(" or ")}.`);
    }
    const sources: Partial<Record<SiteSummaryControl, SiteSummarySource>> = {};
    for (const [key, value] of Object.entries(spec.sources ?? {})) {
      if (!(SITE_SUMMARY_CONTROLS as readonly string[]).includes(key)) {
        throw new ScriptRunError(`documents.siteSummarySheet: sources has no control "${key}". Known: ${SITE_SUMMARY_CONTROLS.join(", ")}.`);
      }
      const v = value as SiteSummarySource | undefined;
      if (!v || typeof v.source !== "string" || !v.source.trim()) throw new ScriptRunError(`documents.siteSummarySheet: sources.${key} needs a source, like { source: "Zoning code 4.2, table B", verified: true }.`);
      if (v.verified !== undefined && typeof v.verified !== "boolean") throw new ScriptRunError(`documents.siteSummarySheet: sources.${key}.verified is true or false.`);
      sources[key as SiteSummaryControl] = { source: v.source.trim(), ...(v.verified === true ? { verified: true } : {}) };
    }

    // Validate optional embodied carbon spec up front before running reads.
    let carbonFactorSource: SiteSummaryCarbonFactorSource | null = null;
    let precomputedCarbon: SiteSummaryCarbonRead | null = null;
    if (spec.carbon !== undefined) {
      const c: unknown = spec.carbon;
      if (!c || typeof c !== "object" || Array.isArray(c)) {
        throw new ScriptRunError('documents.siteSummarySheet: carbon must be { source, version?, verified?, factors } or { source, version?, verified?, estimate }.');
      }
      const rec = c as Record<string, unknown>;
      const src = typeof rec.source === "string" ? rec.source.trim() : "";
      if (!src) throw new ScriptRunError('documents.siteSummarySheet: carbon.source must name the factor source, like "Illustrative EPD table".');
      if (rec.version !== undefined && typeof rec.version !== "string") throw new ScriptRunError("documents.siteSummarySheet: carbon.version must be text.");
      if (rec.verified !== undefined && typeof rec.verified !== "boolean") throw new ScriptRunError("documents.siteSummarySheet: carbon.verified is true or false.");
      const hasFactors = rec.factors !== undefined;
      const hasEstimate = rec.estimate !== undefined;
      if (hasFactors === hasEstimate) {
        throw new ScriptRunError("documents.siteSummarySheet: pass either carbon.factors or carbon.estimate (not both).");
      }
      if (hasFactors) {
        if (!rec.factors || typeof rec.factors !== "object" || Array.isArray(rec.factors)) {
          throw new ScriptRunError("documents.siteSummarySheet: carbon.factors must map materialId to { kgCO2ePerUnit, declaredUnit }.");
        }
        const cleanedFactors: Record<string, SiteSummaryCarbonFactor> = {};
        for (const [matId, rawFactor] of Object.entries(rec.factors as Record<string, unknown>)) {
          if (!rawFactor || typeof rawFactor !== "object" || Array.isArray(rawFactor)) {
            throw new ScriptRunError(`documents.siteSummarySheet: carbon.factors["${matId}"] must be { kgCO2ePerUnit, declaredUnit }.`);
          }
          const f = rawFactor as Record<string, unknown>;
          if (typeof f.kgCO2ePerUnit !== "number" || !Number.isFinite(f.kgCO2ePerUnit) || f.kgCO2ePerUnit <= 0) {
            throw new ScriptRunError(`documents.siteSummarySheet: carbon.factors["${matId}"].kgCO2ePerUnit must be a finite number greater than zero.`);
          }
          if (typeof f.declaredUnit !== "string" || !(CARBON_DECLARED_UNITS as readonly string[]).includes(f.declaredUnit)) {
            throw new ScriptRunError(`documents.siteSummarySheet: carbon.factors["${matId}"].declaredUnit must be ${CARBON_DECLARED_UNITS.map((u) => `"${u}"`).join(", ")}.`);
          }
          if (f.densityKgPerM3 !== undefined && (typeof f.densityKgPerM3 !== "number" || !Number.isFinite(f.densityKgPerM3) || f.densityKgPerM3 <= 0)) {
            throw new ScriptRunError(`documents.siteSummarySheet: carbon.factors["${matId}"].densityKgPerM3 must be a finite number greater than zero.`);
          }
          cleanedFactors[matId] = {
            kgCO2ePerUnit: f.kgCO2ePerUnit,
            declaredUnit: f.declaredUnit as CarbonDeclaredUnit,
            ...(typeof f.factorId === "string" ? { factorId: f.factorId } : {}),
            ...(typeof f.source === "string" ? { source: f.source } : {}),
            ...(typeof f.densityKgPerM3 === "number" ? { densityKgPerM3: f.densityKgPerM3 } : {}),
          };
        }
        carbonFactorSource = {
          source: src,
          ...(typeof rec.version === "string" && rec.version.trim() ? { version: rec.version.trim() } : {}),
          ...(rec.verified === true ? { verified: true } : {}),
          factors: cleanedFactors,
        };
      } else {
        const est = rec.estimate as Record<string, unknown> | null;
        if (
          !est || typeof est !== "object" || Array.isArray(est) ||
          typeof est.totalKgCO2e !== "number" || !Number.isFinite(est.totalKgCO2e) || est.totalKgCO2e < 0 ||
          typeof est.factoredLineCount !== "number" || !Number.isInteger(est.factoredLineCount) || est.factoredLineCount < 0 ||
          typeof est.totalLineCount !== "number" || !Number.isInteger(est.totalLineCount) || est.totalLineCount < 0 ||
          typeof est.factoredAreaM2 !== "number" || !Number.isFinite(est.factoredAreaM2) || est.factoredAreaM2 < 0 ||
          typeof est.totalAreaM2 !== "number" || !Number.isFinite(est.totalAreaM2) || est.totalAreaM2 < 0
        ) {
          throw new ScriptRunError("documents.siteSummarySheet: carbon.estimate needs finite non-negative totalKgCO2e, factoredLineCount, totalLineCount, factoredAreaM2, and totalAreaM2.");
        }
        precomputedCarbon = {
          source: src,
          ...(typeof rec.version === "string" && rec.version.trim() ? { version: rec.version.trim() } : {}),
          ...(rec.verified === true ? { verified: true } : {}),
          totalKgCO2e: est.totalKgCO2e,
          factoredLineCount: est.factoredLineCount,
          totalLineCount: est.totalLineCount,
          factoredAreaM2: est.factoredAreaM2,
          totalAreaM2: est.totalAreaM2,
          ...(typeof est.notMeasuredElementCount === "number" ? { notMeasuredElementCount: est.notMeasuredElementCount } : {}),
          ...(typeof est.thicknessMismatchCount === "number" ? { thicknessMismatchCount: est.thicknessMismatchCount } : {}),
          ...(Array.isArray(est.unfactoredMaterials) ? { unfactoredMaterials: est.unfactoredMaterials.map(String) } : {}),
        };
      }
    }

    // Validate optional design risk spec up front before running reads.
    let precomputedRisk: SiteSummaryRiskRead | null = null;
    let riskEvalSpec: RiskReportSpec | null = null;
    if (spec.risk !== undefined && spec.risk !== false) {
      const rawRisk: unknown = spec.risk;
      if (rawRisk === true) {
        riskEvalSpec = { units: summaryUnits };
      } else if (!rawRisk || typeof rawRisk !== "object" || Array.isArray(rawRisk)) {
        throw new ScriptRunError("documents.siteSummarySheet: risk must be true, false, checks.riskReport options, or a checks.riskReport result.");
      } else if ("buckets" in rawRisk || "totals" in rawRisk || "unlocated" in rawRisk) {
        if (!isSummaryRiskRead(rawRisk)) {
          throw new ScriptRunError("documents.siteSummarySheet: risk must be true, false, checks.riskReport options, or a checks.riskReport result.");
        }
        precomputedRisk = rawRisk;
      } else {
        assertKnownOptions(rawRisk, SITE_SUMMARY_RISK_OPTIONS, "documents.siteSummarySheet risk");
        const opts = rawRisk as RiskReportSpec;
        riskEvalSpec = { ...opts, units: opts.units ?? summaryUnits };
      }
    }

    const working = onCompleteWorking(
      ctx,
      "documents.siteSummarySheet",
      (model) => {
        const carbonRead = carbonFactorSource ? evaluateSiteSummaryCarbon(model, carbonFactorSource) : precomputedCarbon;
        let existingSheet: Sheet | null = null;
        if (spec.refresh === true) {
          if (spec.id !== undefined) {
            const byId = model.elements[spec.id];
            if (byId && byId.kind === "sheet" && !byId.deleted) {
              existingSheet = byId;
            } else {
              const byNum = sheetReferenceMatches(model, number);
              const firstByNum = byNum[0];
              if (firstByNum) {
                throw new ScriptRunError(`documents.siteSummarySheet: sheet id "${spec.id}" does not exist, while sheet "${number}" already exists (${firstByNum.id}). Omit id or pass the existing sheet's id to refresh it.`);
              }
            }
          } else {
            const matches = sheetReferenceMatches(model, number);
            if (matches.length > 1) throw new ScriptRunError(`documents.siteSummarySheet: ${ambiguousSheetReferenceMessage(number, matches)}`);
            existingSheet = matches[0] ?? null;
          }
        }
        const targetSheetId = existingSheet?.id;
        const existingNotes: DrawingItem[] = targetSheetId
          ? Object.values(model.elements).filter(
              (el): el is DrawingItem => el.kind === "drawing_item" && !el.deleted && el.ownerId === targetSheetId && el.shape === "text",
            )
          : [];
        return {
          basis: { modelId: model.modelId, revision: model.revision },
          carbonRead,
          existingSheet,
          existingNotes,
          occupiedIds: new Set(Object.keys(model.elements)),
          model,
        };
      },
      "documents.siteSummarySheet reads the parcel, every floor and every stall: set reads: { all: true } and run the script again.",
    );

    const run = ctx.calc({ calc: "civil.site_statistics", inputs: spec.parcelId !== undefined ? { parcelId: spec.parcelId } : {} });
    if (!run.ok) throw new ScriptRunError(`documents.siteSummarySheet: the site statistics did not run: ${run.reason}`);
    const zoning = run.run.detail as SiteSummaryZoningRead;
    if (spec.parcelId !== undefined && zoning.parcelId !== spec.parcelId) throw new ScriptRunError(`documents.siteSummarySheet: no parcel zone "${spec.parcelId}" in the model.`);
    const proForma = spec.proForma ? cost.proForma(ctx, spec.proForma) : null;

    let optionsRead: SiteSummaryOptionsRead | null = null;
    if (spec.options !== undefined) {
      const rawOpt: unknown = spec.options;
      if (!rawOpt || typeof rawOpt !== "object" || Array.isArray(rawOpt)) {
        throw new ScriptRunError("documents.siteSummarySheet: options must be a checks.compareOptions result or { options: ScenarioOverlay[], metrics?, cost?, energy? }.");
      }
      if ("options" in rawOpt) {
        const cmpSpec = rawOpt as CompareOptionsSpec;
        if (Array.isArray(cmpSpec.options) && cmpSpec.options.length > 3) {
          throw new ScriptRunError("documents.siteSummarySheet: site summary fits at most 3 options side by side alongside the baseline.");
        }
        const cmp = compareOptions(ctx, cmpSpec);
        const toSiteOptionRow = (
          row: typeof cmp.baseline,
          carbon?: SiteSummaryCarbonRead | null,
        ): SiteSummaryOptionsRead["baseline"] => {
          const { carbon: _designCarbon, ...rest } = row;
          return carbon ? { ...rest, carbon } : rest;
        };
        if (carbonFactorSource) {
          const overlays = readDesignOptions(cmpSpec.options);
          const carbonByOption = new Map<string, SiteSummaryCarbonRead>();
          for (const overlay of overlays) {
            const applied = applyScenarioOverlay(working.model, overlay);
            carbonByOption.set(overlay.scenario.id, evaluateSiteSummaryCarbon(applied.after, carbonFactorSource));
          }
          optionsRead = {
            basis: cmp.basis,
            baseline: toSiteOptionRow(cmp.baseline, working.carbonRead),
            rows: cmp.rows.map((r) => toSiteOptionRow(r, carbonByOption.get(r.option))),
            warnings: cmp.warnings,
          };
        } else {
          optionsRead = siteSummaryOptions(cmp);
        }
      } else if ("baseline" in rawOpt && "rows" in rawOpt && "basis" in rawOpt) {
        const cmp = rawOpt as DesignOptionComparison | SiteSummaryOptionsRead;
        if (!Array.isArray(cmp.rows) || cmp.rows.length === 0 || cmp.rows.length > 3) {
          throw new ScriptRunError("documents.siteSummarySheet: options comparison must include 1 to 3 options beside the baseline.");
        }
        optionsRead = siteSummaryOptions(cmp);
      } else {
        throw new ScriptRunError("documents.siteSummarySheet: options must be a checks.compareOptions result or { options: ScenarioOverlay[], metrics?, cost?, energy? }.");
      }
    }

    const riskRead: SiteSummaryRiskRead | null = riskEvalSpec ? checks.riskReport(ctx, { ...riskEvalSpec, orderBy: riskEvalSpec.orderBy ?? "density" }) : precomputedRisk;

    let summary: SiteSummary;
    try {
      summary = siteSummary({
        basis: working.basis,
        zoning,
        sources,
        proForma,
        carbon: working.carbonRead,
        options: optionsRead,
        risk: riskRead,
        units: summaryUnits,
        ...(spec.showAmounts !== undefined ? { showAmounts: spec.showAmounts } : {}),
      });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new ScriptRunError(`documents.siteSummarySheet: ${error.message}`);
    }

    if (working.existingSheet) {
      const sheetId = working.existingSheet.id;
      let commands: readonly Command[];
      try {
        commands = siteSummaryRefreshCommands(
          summary,
          sheetId,
          `${sheetId}-summary`,
          working.existingNotes,
          working.occupiedIds,
          working.existingSheet,
        );
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new ScriptRunError(`documents.siteSummarySheet: ${error.message}`);
      }
      if (spec.name !== undefined && spec.name !== working.existingSheet.title) {
        ctx.edit({ type: "set_sheet_properties", sheetId, name: spec.name });
      }
      for (const command of commands) ctx.edit(command);
      return { ...summary, sheetId, number: working.existingSheet.number, refreshed: true };
    }

    const sheetId = spec.id ?? ctx.id("sheet");
    // A caller can catch a layout refusal and retry on the same sheet number.
    let notes: readonly Command[];
    try {
      notes = siteSummaryNoteCommands(summary, sheetId, `${sheetId}-summary`);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new ScriptRunError(`documents.siteSummarySheet: ${error.message}`);
    }
    ctx.edit({ type: "create_sheet", sheetId, number, name, discipline: "general", group: "General" });
    for (const command of notes) ctx.edit(command);
    return { ...summary, sheetId, number, refreshed: false };
  },

  /**
   * Create one tagged fall-hazard plan sheet per level (or for a single named level): crops a floor plan around the
   * level's walked slabs and roofs, marks permanent unguarded runs dashed (`FH-n`), construction-only runs dotted,
   * and openings (`FO-n`), and prints the edge table, openings, 4D per-stage exposure and guarded lengths beside it.
   * `guardHeight` and `minDrop` are required (no height is assumed). Needs `reads: { all: true }`.
   */
  fallHazardSheet(ctx: ScriptContext, spec: FallHazardSheetSpec): FallHazardSheetsResult {
    return buildFallHazardSheet(ctx, spec);
  },

  /**
   * Builds a printable Change Summary sheet from `cost.versionDelta(ctx)` or `cost.quantityChange(ctx, { added })`
   * (#2274), showing element counts added/modified/removed per kind, quantity delta lines with contributor counts,
   * opt-in priced columns (`priced` + `showAmounts: true`), and optional embodied carbon A1-A3 deltas (`carbon`).
   *
   * By default (`showAmounts` omitted or `false`), no monetary amounts are printed and no private prices are stored
   * in the model. When `priced` is provided with `showAmounts: false`, cost reads "withheld". Unpriced and unfactored
   * lines are explicitly called out, never silently zeroed; missing or unfactored carbon reads "Not estimated".
   *
   * Every note is validated against the sheet's drawing area before creation so the sheet passes `documents.proofSheet`
   * with zero collisions and zero note overhangs. Pass `sheetSet` (id or name of an existing saved sheet set) to
   * attach the sheet directly to a drawing set for printing/issuing.
   */
  changeSummarySheet(ctx: ScriptContext, spec: ChangeSummarySheetSpec): ChangeSummarySheet {
    const helper = "documents.changeSummarySheet";
    if (Array.isArray(ctx) || !spec || typeof spec !== "object") {
      throw new ScriptRunError(
        `${helper}(ctx, spec) takes your script's ctx, then { number, change, from?, to?, priced?, showAmounts?, carbon?, sheetSet? }.`,
      );
    }
    assertKnownOptions(spec, CHANGE_SUMMARY_SHEET_OPTIONS, helper);
    const number = typeof spec.number === "string" ? spec.number.trim() : "";
    if (!number) throw new ScriptRunError(`${helper}: give the sheet a number, like "G-936".`);
    const name = spec.name ?? "CHANGE SUMMARY";
    nameFits("Sheet number", number, SHEET_NUMBER_MAX_CHARS);
    nameFits("Sheet name", name, SHEET_NAME_MAX_CHARS);
    if (spec.showAmounts !== undefined && typeof spec.showAmounts !== "boolean") {
      throw new ScriptRunError(`${helper}: showAmounts must be true or false.`);
    }
    if (spec.sheetSetPosition !== undefined && spec.sheetSetPosition !== "start" && spec.sheetSetPosition !== "end") {
      throw new ScriptRunError(`${helper}: sheetSetPosition must be "start" or "end".`);
    }
    if (spec.sheetSet !== undefined && (typeof spec.sheetSet !== "string" || spec.sheetSet.trim() === "")) {
      throw new ScriptRunError(`${helper}: sheetSet must be the id or name of an existing saved sheet set.`);
    }
    const rawChange = spec.change as unknown;
    if (
      !rawChange ||
      typeof rawChange !== "object" ||
      !Array.isArray((rawChange as { lines?: unknown }).lines) ||
      typeof (rawChange as { digest?: unknown }).digest !== "string" ||
      !(rawChange as { elements?: unknown }).elements ||
      typeof (rawChange as { elements?: unknown }).elements !== "object" ||
      !Array.isArray((rawChange as { elements: { byKind?: unknown } }).elements.byKind)
    ) {
      throw new ScriptRunError(
        `${helper}: change must be the result of cost.versionDelta(ctx) or cost.quantityChange(ctx, { added }).`,
      );
    }
    if (spec.priced !== undefined) {
      const p = spec.priced as unknown;
      if (
        !p ||
        typeof p !== "object" ||
        !Array.isArray((p as { lines?: unknown }).lines) ||
        !Array.isArray((p as { noRate?: unknown }).noRate) ||
        !(p as { source?: unknown }).source ||
        !(p as { coverage?: unknown }).coverage
      ) {
        throw new ScriptRunError(`${helper}: priced must be the PricedDelta returned by cost.priceDelta(...).`);
      }
    }
    if (spec.carbon !== undefined) {
      const c = spec.carbon as unknown;
      if (
        !c ||
        typeof c !== "object" ||
        !Array.isArray((c as { lines?: unknown }).lines) ||
        !Array.isArray((c as { unfactored?: unknown }).unfactored) ||
        !(c as { source?: unknown }).source ||
        !(c as { coverage?: unknown }).coverage
      ) {
        throw new ScriptRunError(`${helper}: carbon must be the CarbonDelta returned by cost.carbonDelta(...).`);
      }
    }

    const isVersionDelta = "fromVersion" in spec.change && "toVersion" in spec.change;
    const fromLabel =
      (typeof spec.from === "string" && spec.from.trim() !== "" ? spec.from.trim() : undefined) ??
      (isVersionDelta ? spec.change.fromName : "Earlier issue");
    const toLabel =
      (typeof spec.to === "string" && spec.to.trim() !== "" ? spec.to.trim() : undefined) ??
      (isVersionDelta ? spec.change.toName : "Later issue");

    const { basis, existingSet } = onWorking(ctx, helper, (model) => ({
      basis: { modelId: model.modelId, revision: model.revision },
      existingSet: spec.sheetSet !== undefined ? sheetSetIn(model, spec.sheetSet) : null,
    }));

    const summaryInput: ChangeSummaryInput = {
      basis,
      source: isVersionDelta ? "version_delta" : "quantity_change",
      fromLabel,
      toLabel,
      ...(isVersionDelta
        ? {
            fromRevision: spec.change.fromRevision,
            toRevision: spec.change.toRevision,
            changedCount: spec.change.changedCount,
          }
        : { missing: spec.change.missing }),
      elements: spec.change.elements,
      lines: spec.change.lines,
      digest: spec.change.digest,
      ...(spec.priced !== undefined ? { priced: spec.priced } : {}),
      ...(spec.showAmounts !== undefined ? { showAmounts: spec.showAmounts } : {}),
      ...(spec.carbon !== undefined ? { carbon: spec.carbon } : {}),
    };

    const summary = changeSummary(summaryInput);
    const sheetId = spec.id ?? ctx.id("sheet");
    let notes: readonly Command[];
    try {
      notes = changeSummaryNoteCommands(summary, sheetId, `${sheetId}-chg`, spec.titleBlock);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new ScriptRunError(`${helper}: ${error.message}`);
    }

    ctx.edit({
      type: "create_sheet",
      sheetId,
      number,
      name,
      ...(spec.titleBlock ? { titleBlock: spec.titleBlock } : {}),
      discipline: spec.discipline ?? "general",
      group: spec.group ?? "General",
      ...(spec.sortOrder !== undefined ? { sortOrder: spec.sortOrder } : {}),
    });
    for (const command of notes) ctx.edit(command);

    let attachedSheetSet: { readonly id: string; readonly name: string; readonly sheetIds: readonly string[] } | undefined;
    if (existingSet) {
      const currentIds = existingSet.sheetIds.map(String);
      const nextIds = currentIds.includes(sheetId)
        ? currentIds
        : spec.sheetSetPosition === "start"
          ? [sheetId, ...currentIds]
          : [...currentIds, sheetId];
      ctx.edit({
        type: "update_sheet_set",
        setId: existingSet.id,
        sheetIds: nextIds,
      });
      attachedSheetSet = { id: existingSet.id, name: existingSet.name, sheetIds: nextIds };
    }

    return {
      ...summary,
      sheetId,
      number,
      ...(attachedSheetSet ? { sheetSet: attachedSheetSet } : {}),
    };
  },

  /** Merge one reviewed batch into the preceding page register. Unreviewed pages carry forward. */
  pageRevisionSet(previous: readonly PageProof[], reviewed: readonly PageProof[]): PageRevisionSet {
    const index = (pages: readonly PageProof[]) => {
      if (!isReadonlyArray(pages)) throw new ScriptRunError("Supply an array of proofs for each batch.");
      const byNumber = new Map<string, PageProof>();
      for (const page of pages) {
        const { sheetNumber: number, sheetId, printHash } = page ?? {};
        const sheetNumber = typeof number === "string" ? number.trim() : "";
        if (!sheetNumber || typeof sheetId !== "string" || !sheetId.trim() || typeof printHash !== "string" || !parseContentDigest(printHash)) {
          throw new ScriptRunError("Supply the sheet number, id and complete content digest for each proof.");
        }
        const key = sheetNumber.toLowerCase();
        if (byNumber.has(key)) throw new ScriptRunError("Two proofs in one batch have sheet number " + sheetNumber + ".");
        byNumber.set(key, { sheetNumber, sheetId, printHash });
      }
      return byNumber;
    };
    const register = index(previous);
    const batch = index(reviewed);
    const added: string[] = [], changed: string[] = [], unchanged: string[] = [], notReviewed: string[] = [];
    for (const [k, old] of register) if (!batch.has(k)) notReviewed.push(old.sheetNumber);
    for (const [k, page] of batch) {
      const old = register.get(k);
      if (!old) added.push(page.sheetNumber);
      else if (old.printHash === page.printHash) unchanged.push(page.sheetNumber);
      else changed.push(page.sheetNumber);
      register.set(k, page);
    }
    return { latest: [...register.values()], added, changed, unchanged, notReviewed };
  },

  /** Review declared mount witnesses and copy/link alias conflicts without reading or changing source files. */
  reviewSourceIntake(input: SourceIntakeInput): SourceIntakeReview {
    return reviewSourceIntake(input);
  },
  ...projectTemplates,
  /** Preview supplied observations. Only the local host inspects and stages exact files. */
  reviewAudienceIssue(audience: IssueAudience, rules: readonly AudienceRule[], included: readonly AudienceEvidence[]) {
    return { ...assessAudienceIssue(audience, rules, included), evidenceOrigin: "supplied_observations_only" as const };
  },

  /** Check already supplied evidence. This does not read a PDF or claim a native render. */
  reviewExternalPlot(expected: ExternalPlotExpectation, evidence: ExternalPlotEvidence) {
    return { ...assessExternalPlot(expected, evidence), evidenceOrigin: "supplied_measurements_only" as const };
  },

  componentCatalogDigest,
  /** Report exact measured points and their declared tested extent without interpolation. */
  reviewComponentRatings(catalog: PinnedComponentCatalog, request: ComponentRatingQuery) {
    return reviewComponentRatings(structuredClone(catalog), structuredClone(request));
  },
  /** Census section references in a `spec_sheet` against a TOC with explicit coverage and freshness. */
  censusSpecReferences(spec: SpecSheetTableSpec, toc: SpecTableOfContents, specSource?: SpecSourceMeta): SpecReferenceCensusReport {
    try {
      return censusSpecReferences(
        structuredClone(spec),
        structuredClone(toc),
        specSource === undefined ? undefined : structuredClone(specSource),
      );
    } catch (err) {
      throw new ScriptRunError(err instanceof Error ? err.message : String(err));
    }
  },
  /** Creates the standard takeoff schedule, with the editor's quantity-only handoff. */
  takeoffSchedule(ctx: ScriptContext, input: { readonly name?: string; readonly id?: string } = {}): string {
    const viewId = input.id ?? ctx.id("takeoff");
    const definition = onWorking(ctx, "documents.takeoffSchedule", () => takeoffScheduleDefinition(input.name));
    ctx.edit({ type: "create_view", viewId, name: definition.name, viewType: "schedule", props: { scheduleV2: definition } });
    return viewId;
  },
  /** Creates a live bill of materials schedule: one row per part type, linked cut sheets, LONG LEAD against `longLeadOver`. */
  billOfMaterialsSchedule,
  /** Creates a live bill of materials by length: runs (busway, tray, duct, pipe) by system and size, with the product stored on the system. */
  runBillOfMaterialsSchedule,
  /** Creates a live long-lead timeline schedule: long-lead types by 4D stage, with NEED BY (stage start) and ORDER BY dates. */
  longLeadTimelineSchedule,
  /** Creates a live FF&E schedule: furniture by tag, item, item code and room, with vendor, finish, fabric, the vendor's size and a count. */
  ffeSchedule: ffeScheduleView,
  /** One sheet per prefab pipe or duct spool, each printing its cut list, fittings and joints live beside an annotated isometric; optionally a spool schedule sheet. */
  spoolSheets,
  /** Converts an ordered list of prefab spools (#2293) into an `#2288` install sequence ready for `documents.installSequence` or `documents.installSheet`. */
  spoolInstallSequence: spoolInstallSequenceRead,
  /** Creates a live asset register schedule: one row per placed part, MISSING for each value the model doesn't hold, gaps totalled. */
  assetRegisterSchedule,
  /** Inspection or quality checklist from a template: one row per matching element per check, with tag, level, room and the sheet that locates it. */
  checklist: checklistRead,
  /** Creates a live checklist schedule: one row per element the template takes, a box per check, NO ROOM / NO SHEET where the model has none. */
  checklistSchedule,
  /** Rolls up a checklist template's elements, checks, and installed/inspected status overall, by level, by construction stage, and by level × stage (optionally as of `on`, YYYY-MM-DD). */
  checklistRollup: checklistRollupRead,
  /** A live checklist rollup block for `documents.placeCalcBlock`: stores the template (and optional `on` day) and reads per-level and per-stage counts live on every draw. */
  checklistRollupBlock,
  /** A commissioning checklist from supplied templates: one row per placed part and step that applies, each design target read from the model (or MISSING), any recorded field result with deviation & tolerance check, and every step that dropped out with the reason. */
  commissioningChecklist: commissioningChecklistRead,
  /** Record or update a commissioning test result (`pass`, `fail`, `not_tested`, optional measured value, unit, tolerance, recorder, date, note) on a placed part's step. */
  recordCommissioningResult,
  /** Commissioning step counts grouped by system (`mep_system` and served-from supply links, plus `"Unassigned"` for unlinked equipment). Pure counts, no pass grade. */
  commissioningSummary: commissioningSummaryRead,
  /** A live commissioning checklist block for `documents.placeCalcBlock`: stores one template (and optionally the parts) and reads the model each time the sheet draws. */
  commissioningChecklistBlock,
  /** A live commissioning summary block by system for `documents.placeCalcBlock`: stores one or several templates (and optionally parts) and reads live systems and results each draw. */
  commissioningSummaryBlock,
    /** Proposes a deterministic, connection-based install order for an assembly for human review (writes nothing; surfaces disconnected and cyclic items explicitly). */
  proposeInstallSequence: proposeInstallSequenceRead,
  /** Reads an assembly's install sequence against the model: each step's parts list, live inspection checkpoints, and what doesn't add up. */
  installSequence: installSequenceRead,
  /** One new sheet per assembly: the live install sequence block and one 3D picture per step. */
  installSheet,
  /**
   * Live design metrics: gross floor area by use and by level, floors left out and why, element counts by kind and,
   * when you bind one, a cost (your rates per area by use, or a price list you may read). The cost basis is yours
   * and is never written to the model. The same read as the editor's metrics strip. Reads the whole model.
   */
  designMetrics: designMetricsRead,
  /** What changed between two `designMetrics` reads, like for like; a figure that wasn't read the same way is withheld with the reason. */
  designMetricsChange: designMetricsChangeOf,
  /** Creates a live design metrics schedule (area by use and level, floors left out, counts; never cost). Returns its view id. */
  designMetricsSchedule,
  /**
   * Calibrates a linked PDF, image, or CAD underlay by two points and a real distance, a printed scale, or CAD units.
   * For stretched scans, pass `calibrationY` (a vertical reference distance) and an optional `diagonal` check on
   * `method: "two_points"` so lengths and areas use independent X and Y scales.
   */
  calibrateUnderlay(ctx: ScriptContext, input: Omit<Extract<Command, { type: "calibrate_underlay" }>, "type">): void {
    assertKnownOptions(input, CALIBRATE_UNDERLAY_OPTIONS, "documents.calibrateUnderlay");
    ctx.edit({ ...input, type: "calibrate_underlay" });
  },
  /**
   * Names a rectangle of a calibrated, pinned PDF page that is drawn at its own scale (a 1:20 detail on a 1:100 plan),
   * from two points inside it and the real distance between them. Pass optional `calibrationY` and `diagonal` for a
   * stretched scan. A measurement wholly inside the region then uses its scale (pass the region's `mmPerUnit` as
   * `expectedMmPerUnit`, and `mmPerUnitY` as `expectedMmPerUnitY` when stretched); one that crosses its edge is
   * refused. The same `regionId` again recalibrates it, and measurements taken in it go stale. Returns the region id.
   */
  calibrateReferenceRegion(ctx: ScriptContext, input: Omit<Extract<Command, { type: "calibrate_reference_region" }>, "type" | "regionId"> & { readonly regionId?: string }): string {
    assertKnownOptions(input, REFERENCE_REGION_OPTIONS, "documents.calibrateReferenceRegion");
    const regionId = input.regionId ?? ctx.id("region");
    ctx.edit({ ...input, type: "calibrate_reference_region", regionId });
    return regionId;
  },
  /** The named regions of a linked PDF page, each with its own scale in model mm per page unit. Empty when it has none. */
  referenceRegions(ctx: ScriptContext, underlayId: string): readonly ReferenceRegionReading[] {
    return onWorking(ctx, "documents.referenceRegions", (model) => {
      const page = model.elements[underlayId];
      if (!isLiveElement(page) || page.kind !== "drawing_underlay") throw new ScriptRunError(`documents.referenceRegions: "${underlayId}" is no linked drawing this script read. Add its id to reads.ids.`);
      return (page.referenceRegions ?? []).map((r) => ({
        id: r.id, name: r.name, rect: { min: { ...r.rect.min }, max: { ...r.rect.max } },
        mmPerUnit: r.mmPerUnit, mmPerUnitY: r.mmPerUnitY ?? null,
        scale: referenceRegionScaleText(r.mmPerUnit, r.mmPerUnitY), distanceMm: r.distanceMm,
      }));
    });
  },
  /** Records source geometry from a calibrated, pinned PDF. It stays pending until reviewed. */
  recordReferenceMeasurement(ctx: ScriptContext, input: Omit<Extract<Command, { type: "record_reference_measurement" }>, "type" | "measurementId"> & { readonly measurementId?: string }): string {
    assertKnownOptions(input, RECORD_REFERENCE_MEASUREMENT_OPTIONS, "documents.recordReferenceMeasurement");
    const measurementId = input.measurementId ?? ctx.id("measurement");
    ctx.edit({ ...input, type: "record_reference_measurement", measurementId });
    return measurementId;
  },
  /** Reads one reference measurement back from its linked page, with an area's gross and deducted parts. Null when the page has none by that id. */
  referenceMeasurement(ctx: ScriptContext, underlayId: string, measurementId: string): ReferenceMeasurementReading | null {
    return onWorking(ctx, "documents.referenceMeasurement", (model) => {
      const page = model.elements[underlayId];
      if (!isLiveElement(page) || page.kind !== "drawing_underlay") throw new ScriptRunError(`documents.referenceMeasurement: "${underlayId}" is no linked drawing this script read. Add its id to reads.ids.`);
      const row = page.referenceMeasurements?.find((r) => r.id === measurementId);
      if (!row) return null;
      return readReferenceMeasurementRow(row);
    });
  },
  /** Lists every reference measurement stored on a linked PDF page, with gross/deducted parts and any governing named region. Empty when it has none. */
  referenceMeasurements(ctx: ScriptContext, underlayId: string): readonly ReferenceMeasurementReading[] {
    return onWorking(ctx, "documents.referenceMeasurements", (model) => {
      const page = model.elements[underlayId];
      if (!isLiveElement(page) || page.kind !== "drawing_underlay") throw new ScriptRunError(`documents.referenceMeasurements: "${underlayId}" is no linked drawing this script read. Add its id to reads.ids.`);
      return (page.referenceMeasurements ?? []).map(readReferenceMeasurementRow);
    });
  },
  /** Reviews a measurement. Accept only with the current source digest verified by the host. */
  reviewReferenceMeasurement(ctx: ScriptContext, input: Omit<Extract<Command, { type: "review_reference_measurement" }>, "type">): void {
    ctx.edit({ ...input, type: "review_reference_measurement" });
  },
  /**
   * Detects overlapping area and length reference measurements across different registered PDF underlays
   * on the same model plane. Unregistered underlays, stale rows, and inset scale regions are surfaced
   * explicitly rather than silently claimed duplicate-free. Include `"drawing_underlay"` in `reads.kinds`
   * (or the underlay ids in `reads.ids`) and `levels: true` when reading existing sheets.
   */
  referenceMeasurementDuplicates(ctx: ScriptContext, spec: ReferenceDuplicatesSpec = {}): ReferenceDuplicateReport {
    assertKnownOptions(spec, REFERENCE_DUPLICATES_OPTIONS, "documents.referenceMeasurementDuplicates");
    const lengthLateralToleranceMm = spec.lengthLateralTolerance !== undefined ? measureIn(spec.lengthLateralTolerance, "mm") : undefined;
    const planeToleranceMm = spec.planeTolerance !== undefined ? measureIn(spec.planeTolerance, "mm") : undefined;
    const observedDigests = spec.observedDigests ? new Map(Object.entries(spec.observedDigests)) : undefined;
    return onWorking(ctx, "documents.referenceMeasurementDuplicates", (model) =>
      detectReferenceMeasurementDuplicates(model.elements, {
        ...(spec.minOverlapRatio !== undefined ? { minOverlapRatio: spec.minOverlapRatio } : {}),
        ...(lengthLateralToleranceMm !== undefined ? { lengthLateralToleranceMm } : {}),
        ...(spec.lengthAngleToleranceDeg !== undefined ? { lengthAngleToleranceDeg: spec.lengthAngleToleranceDeg } : {}),
        ...(planeToleranceMm !== undefined ? { planeToleranceMm } : {}),
        ...(observedDigests ? { observedDigests } : {}),
      }),
    );
  },
  /**
   * Records or reopens an explicit human decision for two overlapping reference measurements across
   * different registered PDF sheets (`"count_primary"`, `"exclude_duplicate"`, `"keep_both"`, or `"reopen"`).
   * Persists across saves, invalidates automatically if either sheet's registration or geometry changes,
   * and never modifies native model quantities.
   */
  decideReferenceDuplicate(ctx: ScriptContext, input: DecideReferenceDuplicateInput): void {
    assertKnownOptions(input, DECIDE_REFERENCE_DUPLICATE_OPTIONS, "documents.decideReferenceDuplicate");
    ctx.edit({ ...input, type: "decide_reference_duplicate" });
  },
  /**
   * Reads the working quantity handoff snapshot, keeping native model quantities separate from PDF reference
   * evidence and reporting cross-sheet duplicate warnings, active PDF totals, and current human exclusions.
   */
  quantityHandoff(ctx: ScriptContext, spec: QuantityHandoffSpec = {}): QuantityHandoffReport {
    assertKnownOptions(spec, QUANTITY_HANDOFF_OPTIONS, "documents.quantityHandoff");
    if (spec.duplicateOptions) {
      assertKnownOptions(spec.duplicateOptions, REFERENCE_DUPLICATES_OPTIONS, "documents.quantityHandoff.duplicateOptions");
    }
    const observedDigests = spec.observedDigests ? new Map(Object.entries(spec.observedDigests)) : undefined;
    const dup = spec.duplicateOptions;
    const duplicateOptions = dup
      ? {
          ...(dup.minOverlapRatio !== undefined ? { minOverlapRatio: dup.minOverlapRatio } : {}),
          ...(dup.lengthLateralTolerance !== undefined ? { lengthLateralToleranceMm: measureIn(dup.lengthLateralTolerance, "mm") } : {}),
          ...(dup.lengthAngleToleranceDeg !== undefined ? { lengthAngleToleranceDeg: dup.lengthAngleToleranceDeg } : {}),
          ...(dup.planeTolerance !== undefined ? { planeToleranceMm: measureIn(dup.planeTolerance, "mm") } : {}),
        }
      : undefined;
    return onWorking(ctx, "documents.quantityHandoff", (model) =>
      quantityHandoff(model, {
        ...(observedDigests ? { observedDigests } : {}),
        ...(spec.scope ? { scope: spec.scope } : {}),
        ...(spec.allowance ? { allowance: spec.allowance } : {}),
        ...(duplicateOptions ? { duplicateOptions } : {}),
      }),
    );
  },

  /**
   * Aligns a base linked reference sheet to a revised sheet from >= 2 corresponding landmark pairs using a
   * deterministic rigid, similarity, or affine transform. Reports X/Y or isotropic scale, rotation, translation,
   * per-landmark residuals and RMS/max residual in mm, scale drift %, anisotropic stretch warnings, and
   * pass/warn/fail status against explicit tolerances. Optionally projects points or existing reference measurements
   * between revisions without mutating any underlay or measurement. Read-only.
   */
  alignReferenceRevision(ctx: ScriptContext, spec: AlignReferenceRevisionSpec): ReferenceRevisionAlignment {
    assertKnownOptions(spec, ALIGN_REFERENCE_REVISION_OPTIONS, "documents.alignReferenceRevision");
    if (!Array.isArray(spec.landmarks)) {
      throw new ScriptRunError("documents.alignReferenceRevision: landmarks must be an array of { base, revised, label? } pairs.");
    }
    for (const [i, lm] of spec.landmarks.entries()) {
      assertKnownOptions(lm, REVISION_LANDMARK_OPTIONS, `documents.alignReferenceRevision landmarks[${i}]`);
    }
    if (spec.mapPoints !== undefined) {
      if (!Array.isArray(spec.mapPoints)) {
        throw new ScriptRunError("documents.alignReferenceRevision: mapPoints must be an array of { x, y, label? } points.");
      }
      for (const [i, pt] of spec.mapPoints.entries()) {
        assertKnownOptions(pt, REVISION_MAP_POINT_OPTIONS, `documents.alignReferenceRevision mapPoints[${i}]`);
      }
    }
    const opts: AlignReferenceRevisionOptions = {
      ...(spec.mode !== undefined ? { mode: spec.mode } : {}),
      ...(spec.coordinateUnit !== undefined ? { coordinateUnit: spec.coordinateUnit } : {}),
      ...(spec.tolerance !== undefined ? { toleranceMm: mm(spec.tolerance, "Alignment tolerance") } : {}),
      ...(spec.scaleDriftWarningPct !== undefined ? { scaleDriftWarningPct: spec.scaleDriftWarningPct } : {}),
      ...(spec.maxScaleDriftPct !== undefined ? { maxScaleDriftPct: spec.maxScaleDriftPct } : {}),
      ...(spec.stretchWarningPct !== undefined ? { stretchWarningPct: spec.stretchWarningPct } : {}),
      ...(spec.shearWarningDeg !== undefined ? { shearWarningDeg: spec.shearWarningDeg } : {}),
      ...(spec.maxShearDeg !== undefined ? { maxShearDeg: spec.maxShearDeg } : {}),
      ...(spec.mapPoints !== undefined ? { mapPoints: spec.mapPoints } : {}),
      ...(spec.mapDirection !== undefined ? { mapDirection: spec.mapDirection } : {}),
      ...(spec.measurementIds !== undefined ? { measurementIds: spec.measurementIds } : {}),
      ...(spec.includeMeasurements !== undefined ? { includeMeasurements: spec.includeMeasurements } : {}),
    };
    return onWorking(ctx, "documents.alignReferenceRevision", (model) => {
      try {
        return alignReferenceRevision(model, asElementId(spec.baseUnderlayId), asElementId(spec.revisedUnderlayId), spec.landmarks, opts);
      } catch (err) {
        throw new ScriptRunError(`documents.alignReferenceRevision: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  },
  /**
   * Verifies world-space alignment along the declared match line between two adjacent registered reference sheets
   * (`sheetA` and `sheetB`). Reports exact lateral offset, longitudinal shift, angular discrepancy, gap/overlap band,
   * and per-tie-point residuals, or an explicit `status: "incomplete"` report with warnings when either sheet is
   * uncalibrated or sits on a different host plane. Strictly read-only.
   */
  checkReferenceMatchLine(ctx: ScriptContext, spec: CheckReferenceMatchLineSpec): ReferenceMatchLineReport {
    assertKnownOptions(spec, CHECK_REFERENCE_MATCH_LINE_OPTIONS, "documents.checkReferenceMatchLine");
    assertKnownOptions(spec.matchLineA, MATCH_LINE_SEGMENT_OPTIONS, "documents.checkReferenceMatchLine matchLineA");
    assertKnownOptions(spec.matchLineB, MATCH_LINE_SEGMENT_OPTIONS, "documents.checkReferenceMatchLine matchLineB");
    if (spec.tiePoints !== undefined) {
      if (!Array.isArray(spec.tiePoints)) {
        throw new ScriptRunError("documents.checkReferenceMatchLine: tiePoints must be an array of { sheetA, sheetB, label? } pairs.");
      }
      for (const [i, tp] of spec.tiePoints.entries()) {
        assertKnownOptions(tp, MATCH_LINE_TIE_POINT_OPTIONS, `documents.checkReferenceMatchLine tiePoints[${i}]`);
      }
    }
    const opts: CheckReferenceMatchLineOptions = {
      ...(spec.sheetAInterior !== undefined ? { sheetAInterior: spec.sheetAInterior } : {}),
      ...(spec.sheetBInterior !== undefined ? { sheetBInterior: spec.sheetBInterior } : {}),
      ...(spec.pageSizeA !== undefined ? { pageSizeA: spec.pageSizeA } : {}),
      ...(spec.pageSizeB !== undefined ? { pageSizeB: spec.pageSizeB } : {}),
      ...(spec.tiePoints !== undefined ? { tiePoints: spec.tiePoints } : {}),
      ...(spec.gapOverlapTolerance !== undefined ? { gapOverlapToleranceMm: mm(spec.gapOverlapTolerance, "Gap/overlap tolerance") } : {}),
      ...(spec.longitudinalTolerance !== undefined ? { longitudinalToleranceMm: mm(spec.longitudinalTolerance, "Longitudinal shift tolerance") } : {}),
      ...(spec.angleToleranceDeg !== undefined ? { angleToleranceDeg: spec.angleToleranceDeg } : {}),
      ...(spec.tiePointTolerance !== undefined ? { tiePointToleranceMm: mm(spec.tiePointTolerance, "Tie-point tolerance") } : {}),
      ...(spec.planeTolerance !== undefined ? { planeToleranceMm: mm(spec.planeTolerance, "Host plane tolerance") } : {}),
    };
    return onWorking(ctx, "documents.checkReferenceMatchLine", (model) => {
      try {
        return checkReferenceMatchLine(model, asElementId(spec.sheetAId), asElementId(spec.sheetBId), spec.matchLineA, spec.matchLineB, opts);
      } catch (err) {
        throw new ScriptRunError(`documents.checkReferenceMatchLine: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  },
  /** Plan an as-built record set: the sheets, each page's sha384 fingerprint as it prints now, and what stops the issue. Signs nothing. */
  recordSetPlan: recordSetPlanRead,
  /** Place a live record set check on a sheet: each recorded page against how it prints now, the digests and the attached signature. */
  recordSetCheck,
  /** Check an issued record set: PDF digests against the manifest and its ML-DSA-87 envelope against trusted keys. */
  verifyRecordSet: verifyRecordSetRead,
  /** Show the declared checklist, not a permission to issue. Scripts cannot supply verified approvals. */
  deliverableMatrix(ctx: ScriptContext, template: DeliverableTemplate, evidence: DeliverableEvidence = {}): DeliverableMatrix {
    return onWorking(ctx, "documents.deliverableMatrix", (model) => buildDeliverableMatrix(model, template, evidence));
  },
  /** Read public evidence pins for one fact from the saved model. This does not select or approve a baseline. */
  designFactEvidence(ctx: ScriptContext, fact: DesignFactKey): readonly DesignFactPin[] {
    const slice = sliceOf(ctx);
    // Check declared scope. A list of IDs may cover a small snapshot by coincidence.
    if (!slice || !sliceHoldsAll({ reads: slice.reads }, "determination")) {
      throw new ScriptReadError('Include "determination" in reads.kinds to read the saved facts.');
    }
    return savedDesignFactEvidence(sliceAsModel(slice), fact);
  },

  /** Explain what blocks each phase, without changing, issuing or sharing a model. */
  phaseReadiness(ctx: ScriptContext, args: { readonly template: DeliverableTemplate; readonly plan: PhaseReadinessPlan;
    readonly deliveries?: DeliverableEvidence; readonly readiness?: PhaseReadinessEvidence }): PhaseReadinessReport {
    return onWorking(ctx, "documents.phaseReadiness", (model) => buildPhaseReadiness(
      buildDeliverableMatrix(model, args.template, args.deliveries), args.plan, args.readiness,
    ));
  },

  /**
   * Who reviews each deliverable, when each revision reached them and what they answered.
   * Pass `assignments` directly, omit `assignments` to evaluate model-stored review assignments,
   * or set `includeStored: true` to combine stored records with explicit inputs without mutating the model.
   * Sends nothing. Only a trusted host can supply delegation approval verification; scripts fail closed if they try.
   */
  reviewAssignments(ctx: ScriptContext, args: {
    readonly template: DeliverableTemplate;
    readonly assignments?: readonly ReviewAssignment[];
    readonly deliveries?: DeliverableEvidence;
    readonly evidence?: ReviewAssignmentEvidence;
    readonly includeStored?: boolean;
  }): ReviewAssignmentsReport {
    assertKnownOptions(args, REVIEW_ASSIGNMENTS_OPTIONS, "documents.reviewAssignments");
    const wantStored = args.assignments === undefined || args.includeStored === true;
    if (wantStored) {
      const slice = sliceOf(ctx);
      if (slice && !sliceHoldsAll({ reads: slice.reads }, "review_assignment")) {
        throw new ScriptReadError('Include "review_assignment" in reads.kinds to read stored review assignments from the model.');
      }
    }
    const hostLookup = reviewDelegationLookupOf(ctx);
    return onWorking(ctx, "documents.reviewAssignments", (model) => {
      const matrix = buildDeliverableMatrix(model, args.template, args.deliveries);
      if (!wantStored) {
        return buildReviewAssignments(matrix, args.assignments ?? [], args.evidence, hostLookup);
      }
      const stored = storedReviewAssignmentBundle(model.elements);
      const assignments = args.assignments === undefined ? stored.assignments : [...stored.assignments, ...args.assignments];
      const evidence: ReviewAssignmentEvidence = {
        arrivals: [...(stored.evidence.arrivals ?? []), ...(args.evidence?.arrivals ?? [])],
        responses: [...(stored.evidence.responses ?? []), ...(args.evidence?.responses ?? [])],
      };
      return buildReviewAssignments(matrix, assignments, evidence, hostLookup);
    });
  },

  /** Store or update a deliverable review assignment (and optional arrivals/responses) in the model. Host delegation approvals are never stored in the model. */
  setReviewAssignment(ctx: ScriptContext, spec: {
    readonly recordId?: string;
    readonly assignment: ReviewAssignment;
    readonly arrivals?: readonly ReviewArrival[];
    readonly responses?: readonly ReviewResponse[];
  }): string {
    assertKnownOptions(spec, SET_REVIEW_ASSIGNMENT_OPTIONS, "documents.setReviewAssignment");
    const recordId = spec.recordId ?? String(reviewAssignmentRecordId(spec.assignment.id));
    ctx.edit({
      type: "set_review_assignment",
      ...(spec.recordId ? { recordId: spec.recordId } : {}),
      assignment: spec.assignment,
      ...(spec.arrivals ? { arrivals: [...spec.arrivals] } : {}),
      ...(spec.responses ? { responses: [...spec.responses] } : {}),
    });
    return recordId;
  },

  /** Remove a model-stored review assignment by `assignmentId` (or `{ assignmentId }` / `{ recordId }`). Reversible via undo. */
  removeReviewAssignment(ctx: ScriptContext, target: string | { readonly assignmentId?: string; readonly recordId?: string }): void {
    if (typeof target === "string") {
      ctx.edit({ type: "remove_review_assignment", assignmentId: target });
      return;
    }
    assertKnownOptions(target, REMOVE_REVIEW_ASSIGNMENT_OPTIONS, "documents.removeReviewAssignment");
    ctx.edit({
      type: "remove_review_assignment",
      ...(target.assignmentId !== undefined ? { assignmentId: target.assignmentId } : {}),
      ...(target.recordId !== undefined ? { recordId: target.recordId } : {}),
    });
  },

  /** List all live model-stored deliverable review assignments (`kind: "review_assignment"`), sorted by assignment id. Requires `"review_assignment"` in `reads.kinds`. */
  storedReviewAssignments(ctx: ScriptContext): readonly StoredReviewAssignmentRecord[] {
    const slice = sliceOf(ctx);
    if (slice && !sliceHoldsAll({ reads: slice.reads }, "review_assignment")) {
      throw new ScriptReadError('Include "review_assignment" in reads.kinds to read stored review assignments from the model.');
    }
    return onWorking(ctx, "documents.storedReviewAssignments", (model) => storedReviewAssignmentsOf(model.elements));
  },

  /** Reuse one exact issued sheet in a review matrix without interpreting issue metadata as a signature. */
  issuedDeliverableReceipt: issuedSheetDeliverableReceipt,
  /** Compare fixed native equipment against two named technical-room plans. This is measured plan evidence, not approval. */
  technicalRoomFit(ctx: ScriptContext, input: TechnicalRoomFitInput) {
    ctx.model.get(input.equipmentId);
    for (const id of input.drawingBasisIds) ctx.model.get(id);
    const variants = (isReadonlyArray(input.variants) ? input.variants : []).map(({ removal, ...variant }, i) => {
      if (removal === undefined) return variant;
      const door = ctx.model.get(removal.doorId);
      if (door.kind === "opening") ctx.model.get(door.hostId);
      const path = isReadonlyArray(removal.path) ? planPolyMm(removal.path, `variants[${i}].removal.path`) : removal.path;
      return { ...variant, removal: { ...removal, path } };
    });
    const slice = sliceOf(ctx);
    // A part the script could not read may stand in the aisle: the check says so instead of passing it.
    const partsRead = slice === undefined || sliceHoldsAll(slice, "part");
    return onWorking(ctx, "documents.technicalRoomFit", (model) =>
      technicalRoomFitSchedule(model, structuredClone({ ...input, variants }) as TechnicalRoomFitSpec, { partsRead }));
  },

  /** Pure validated builder/normalizer for graphic or firm `TitleBlockDefinition` rows (accepts typed `Measure` or mm), ready for `documents.sheet` / `documents.setSheet`. */
  titleBlockDefinition(spec: TitleBlockDefinitionSpec): TitleBlockDefinition {
    return buildTitleBlockDefinition(spec);
  },
  /** Visible guides in paper mm, including clear column edges for details and schedules. Hidden sheets have no snap targets. */
  alignmentGuides(ctx: ScriptContext, sheet: string): AlignmentGrid | null {
    return onWorking(ctx, "documents.alignmentGuides", model => sheetAlignmentGuides(resolveSheetElement(ctx, model, sheet)));
  },
  /** Set shared sheet fields once, using the project or library definitions. */
  setProjectParameters(ctx: ScriptContext, values: Record<string, string | null>): void {
    const command = onWorking(ctx, "documents.setProjectParameters", model =>
      projectFieldsEdit(titleBlockProjectFields(model, documentIndex(model).sheets), values));
    ctx.edit(command);
  },
  /** The title blocks this model's sheets print with, most used first: give a new sheet the first so it matches the set. */
  titleBlocksInUse(ctx: ScriptContext): readonly TitleBlockUse[] {
    return onWorking(ctx, "documents.titleBlocksInUse", (model) => kernelTitleBlocksInUse(documentIndex(model).sheets));
  },
  /** A new sheet; returns its id. */
  sheet(ctx: ScriptContext, spec: SheetSpec): string {
    assertKnownOptions(spec, SHEET_OPTIONS, "documents.sheet");
    nameFits("Sheet name", spec.name, SHEET_NAME_MAX_CHARS);
    nameFits("Sheet number", spec.number, SHEET_NUMBER_MAX_CHARS);
    if (spec.numberingScope !== undefined) nameFits("Sheet numbering scope", spec.numberingScope, SHEET_NUMBERING_SCOPE_MAX_CHARS);
    const sheetId = spec.id ?? ctx.id("sheet");
    const titleBlockRow = spec.titleBlockRow ? normalizeSheetTitleBlockRow(spec.titleBlockRow) : undefined;
    ctx.edit({
      type: "create_sheet",
      sheetId,
      number: spec.number,
      name: spec.name,
      ...(spec.showAlignmentGuides !== undefined ? { showAlignmentGuides: spec.showAlignmentGuides } : {}),
      ...(spec.titleBlock ? { titleBlock: spec.titleBlock } : {}),
      ...(titleBlockRow ? { titleBlockRow } : {}),
      ...(spec.fields ? { fields: spec.fields } : {}),
      ...(spec.discipline !== undefined ? { discipline: spec.discipline } : {}),
      ...(spec.group !== undefined ? { group: spec.group } : {}),
      ...(spec.numberingScope !== undefined ? { numberingScope: spec.numberingScope } : {}),
      ...(spec.sortOrder !== undefined ? { sortOrder: spec.sortOrder } : {}),
    });
    return sheetId;
  },
  /** Changes a sheet's number, name, title block, custom titleBlockRow, fields, numberingScope, or sidebar discipline/group/sortOrder. Omit a field to leave it; null clears titleBlockRow, discipline, group, numberingScope, or sort order. */
  setSheet(ctx: ScriptContext, sheetId: string, changes: SetSheetSpec): void {
    assertKnownOptions(changes, SHEET_CHANGE_OPTIONS, "documents.setSheet");
    if (typeof changes.numberingScope === "string") nameFits("Sheet numbering scope", changes.numberingScope, SHEET_NUMBERING_SCOPE_MAX_CHARS);
    const titleBlockRow =
      changes.titleBlockRow === undefined
        ? undefined
        : changes.titleBlockRow === null
          ? null
          : normalizeSheetTitleBlockRow(changes.titleBlockRow);
    const number = changes.number;
    const citations = number !== undefined && changes.coordinateCitations !== false
      ? onCompleteWorking(ctx, "documents.setSheet", model => sheetCitationUpdates(model, sheetId, number),
          "Renumbering with citation updates requires reads: { all: true }. To leave part text unchanged, pass coordinateCitations: false.")
      : [];
    ctx.edit({
      type: "set_sheet_properties",
      sheetId,
      ...(changes.number !== undefined ? { number: changes.number } : {}),
      ...(changes.name !== undefined ? { name: changes.name } : {}),
      ...(changes.showAlignmentGuides !== undefined ? { showAlignmentGuides: changes.showAlignmentGuides } : {}),
      ...(changes.titleBlock !== undefined ? { titleBlock: changes.titleBlock } : {}),
      ...(titleBlockRow !== undefined ? { titleBlockRow } : {}),
      ...(changes.fields !== undefined ? { fields: changes.fields } : {}),
      ...(changes.fieldReplace !== undefined ? { fieldReplace: changes.fieldReplace } : {}),
      ...(changes.revisions !== undefined ? { revisions: changes.revisions } : {}),
      ...(changes.revisionPatch !== undefined ? { revisionPatch: changes.revisionPatch } : {}),
      ...(changes.discipline !== undefined ? { discipline: changes.discipline } : {}),
      ...(changes.group !== undefined ? { group: changes.group } : {}),
      ...(changes.numberingScope !== undefined ? { numberingScope: changes.numberingScope } : {}),
      ...(changes.sortOrder !== undefined ? { sortOrder: changes.sortOrder } : {}),
    });
    for (const { id, values } of citations) ctx.edit({ type: "set_parameters", id, scope: "instance", values });
  },
  /** Normalized metadata for one sheet (by id, number, or title), reading `sheet.props` cleanly. */
  inspectSheet(ctx: ScriptContext, sheetRef: string): SheetSummary {
    return onWorking(ctx, "documents.inspectSheet", (model) => sheetSummaryOf(model, resolveSheetElement(ctx, model, sheetRef)));
  },
  /** Report order honors explicit ranks first. Choose number order to match the sheet browser and printed set: a `page_order` field first, then the sheet number. Pass `numberingScope` to filter to one scope (or `null` for legacy unscoped sheets). */
  sheets(ctx: ScriptContext, options?: { readonly order?: "report" | "number"; readonly numberingScope?: string | null }): readonly SheetSummary[] {
    return onWorking(ctx, "documents.sheets", (model) => {
      const scopeFilter = options?.numberingScope === undefined ? undefined : sheetNumberingScopeKey(options.numberingScope);
      return elementsOfKind(model.elements, "sheet")
        .filter((s) => !s.deleted && (scopeFilter === undefined || sheetNumberingScopeKey(s.props?.numberingScope) === scopeFilter))
        .map((s) => sheetSummaryOf(model, s))
        .sort(options?.order === "number" ? compareSheetNumbers : compareSheetReportOrder);
    });
  },
  /**
   * A framing plan's structural annotation (`view.props.structuralAnnotation`): `notation` "compact" prints each steel
   * beam's compact key (section, studs, camber, each end's reaction, the offset from the reference TOS, a typed grade
   * note) and each steel column's compact annotation; "legacy" keeps the older labels. `references` are the reference
   * top-of-steel elevations the offsets are measured from: each has an `id`, a marker position `at`, a datum (a `level`
   * id with an optional `offset`, or one stated `elevation`), an optional `region` of the plan it governs and a `label`.
   * Replaces the view's record whole, so give every reference you want kept. Offsets are never stored: they are worked
   * out from each beam's actual top of steel and the reference that applies to it.
   */
  structuralAnnotation(ctx: ScriptContext, viewId: string, spec: StructuralAnnotationSpec): void {
    const view = ctx.model.find(viewId);
    if (!view || view.kind !== "view") throw new ScriptRunError(`documents.structuralAnnotation: ${viewId} isn't a view in this model.`);
    const references = (spec.references ?? []).map((r) => {
      const datum = r.level !== undefined ? { levelId: r.level, ...(r.offset !== undefined ? { offsetMm: mm(r.offset, `Reference ${r.id} offset`) } : {}) } : r.elevation !== undefined ? { elevationMm: mm(r.elevation, `Reference ${r.id} elevation`) } : null;
      if (!datum) throw new ScriptRunError(`documents.structuralAnnotation: reference ${r.id} needs a level (with an optional offset) or an elevation.`);
      if ("levelId" in datum) {
        const level = ctx.model.find(datum.levelId);
        if (!level || level.kind !== "level") throw new ScriptRunError(`documents.structuralAnnotation: reference ${r.id}: ${datum.levelId} isn't a level in this model.`);
      }
      return {
        id: r.id,
        at: { x: mm(r.at.x, `Reference ${r.id} x`), y: mm(r.at.y, `Reference ${r.id} y`) },
        ...datum,
        ...(r.region ? { region: { minX: mm(r.region.min.x, "Region min x"), minY: mm(r.region.min.y, "Region min y"), maxX: mm(r.region.max.x, "Region max x"), maxY: mm(r.region.max.y, "Region max y") } } : {}),
        ...(r.label !== undefined ? { label: r.label } : {}),
      };
    });
    const record = { ...(spec.notation ? { notation: spec.notation } : {}), ...(spec.references ? { references } : {}) };
    if (Object.keys(record).length === 0) throw new ScriptRunError("documents.structuralAnnotation: give a notation, references, or both.");
    ctx.edit({ type: "set_view_properties", viewId, props: { structuralAnnotation: record } });
  },
  /**
   * How a plan prints its grid heads (`view.props.gridHeads`). New plans jog overlapping bubbles apart in the
   * drawing only: the grid lines, names and dimensions never move. `place` puts a head where you want it (a sideways
   * offset from its line in paper mm) and the automatic layout then leaves it alone; `clear` hands heads back to the
   * paired offset or automatic layout. `auto: false` disables automatic jogging without clearing manual placements. Offsets are paper millimetres, so they hold when the scale changes.
   */
  gridHeads(ctx: ScriptContext, viewId: string, spec: GridHeadsSpec): void {
    const { view, grids } = onWorking(ctx, "documents.gridHeads", (model) => ({
      view: model.elements[viewId],
      grids: elementsOfKind(model.elements, "grid"),
    }));
    if (!view || view.kind !== "view" || view.deleted) throw new ScriptRunError(`documents.gridHeads: ${viewId} isn't a view the script reads. Give its id and include views in reads.kinds.`);
    if (view.viewType !== "floor_plan" && view.viewType !== "ceiling_plan") throw new ScriptRunError("documents.gridHeads: choose a floor or ceiling plan.");
    const find = (name: string): string => {
      const direct = grids.find((g) => g.id === name);
      if (direct) return direct.id;
      const hits = grids.filter((g) => g.label === name);
      if (!hits[0]) throw new ScriptRunError(`documents.gridHeads: no grid named ${name} in what the script reads. Include grids in reads.kinds.`);
      if (hits.length > 1) throw new ScriptRunError(`documents.gridHeads: ${hits.length} grids are named ${name}. Give the grid's id instead (${hits.map((g) => g.id).join(", ")}).`);
      return hits[0].id;
    };
    const current = view.props?.gridHeads;
    const manual: Record<string, { a?: number; b?: number }> = {};
    for (const [id, o] of Object.entries(current?.manual ?? {})) manual[id] = { ...o };
    if (spec.clear === "all") for (const id of Object.keys(manual)) delete manual[id];
    else for (const name of spec.clear ?? []) delete manual[find(name)];
    for (const p of spec.place ?? []) {
      if (p.end !== "start" && p.end !== "end") throw new ScriptRunError("documents.gridHeads: choose start or end.");
      const offset = mm(p.offset, "Grid head paper offset");
      if (!Number.isFinite(offset) || Math.abs(offset) > GRID_HEAD_MAX_LATERAL_MM) throw new ScriptRunError(`documents.gridHeads: the offset for ${p.grid} must be within ${GRID_HEAD_MAX_LATERAL_MM} paper mm of its line.`);
      const id = find(p.grid);
      manual[id] = { ...manual[id], [p.end === "start" ? "a" : "b"]: offset };
    }
    const auto = spec.auto ?? current?.auto ?? false;
    ctx.edit({ type: "set_view_properties", viewId, props: { gridHeads: gridHeadSettings(auto, manual) } });
  },
  /**
   * Which furniture and casework outlines a floor plan draws (`view.props.componentFootprints`). A new plan with no
   * discipline, or for architecture, starts with both; a plan made earlier, or for another discipline, draws none until
   * asked. A piece wholly above the cut plane (an upper cabinet) draws dashed.
   */
  componentFootprints(ctx: ScriptContext, viewId: string, spec: ComponentFootprintsSpec): void {
    const view = onWorking(ctx, "documents.componentFootprints", (model) => model.elements[viewId]);
    if (!view || view.kind !== "view" || view.deleted) throw new ScriptRunError(`documents.componentFootprints: ${viewId} isn't a view the script reads. Give its id and include views in reads.kinds.`);
    if (view.viewType !== "floor_plan") throw new ScriptRunError("documents.componentFootprints: choose a floor plan.");
    assertKnownOptions(spec, FOOTPRINT_OPTIONS, "documents.componentFootprints");
    const { furniture, casework } = spec;
    if (furniture === undefined && casework === undefined) throw new ScriptRunError("documents.componentFootprints: say whether to draw furniture, casework or both.");
    ctx.edit({ type: "set_view_properties", viewId, props: { componentFootprints: changedComponentFootprints(view.props, { furniture, casework }) } });
  },
  /** A floor plan of one level; returns the view's id. */
  planView(ctx: ScriptContext, spec: PlanViewSpec): string {
    return view(ctx, "floor_plan", spec);
  },
  /**
   * One floor plan for each floor that has something to draw and no floor plan yet: what the import's "Make a floor plan
   * for each floor" makes. All get one box round the work on every floor, so they line up. A plan made here before and
   * since renamed or deleted isn't made again. Linked models don't count. Needs `reads: { all: true }`.
   */
  floorPlans(ctx: ScriptContext, spec: FloorPlansSpec = {}): FloorPlansResult {
    assertKnownOptions(spec, FLOOR_PLANS_OPTIONS, "documents.floorPlans");
    const { levels: wanted }: { readonly levels?: unknown } = spec;
    if (wanted !== undefined && !(Array.isArray(wanted) && wanted.every((ref) => typeof ref === "string"))) {
      throw new ScriptRunError('documents.floorPlans: give levels as a list of level ids or names, for example { levels: ["Level 1"] }.');
    }
    const plans = onCompleteWorking(ctx, "documents.floorPlans", (model) => {
      const levels = modelLevels(model);
      const chosen = !spec.levels ? levels : spec.levels.map((ref) => {
        const level = levels.find((l) => l.id === ref) ?? levels.find((l) => l.name === ref);
        if (!level) throw new ScriptRunError(`documents.floorPlans: there is no level ${JSON.stringify(ref)}. Give a level's id or name.`);
        return level;
      });
      const names = new Set(chosen.map((l) => l.name));
      const elementIds = Object.values(model.elements).filter((el) => names.has(partitionOf(el).level)).map((el) => el.id);
      return levelFloorPlans(model, { elementIds, levelIds: chosen.map((l) => l.id), removedLevelIds: sliceOf(ctx)?.removedFloorPlans ?? [] });
    });
    for (const command of plans.commands) ctx.edit(command);
    return {
      made: plans.commands.map((c) => ({ id: c.viewId, name: c.name, level: c.props?.level ?? "" })),
      passedOver: plans.passedOver,
      strays: plans.strays,
    };
  },
  /** The authored elements a saved plan's drawing can pick at a model point, best first. Never writes or queries linked models. */
  planPicks(ctx: ScriptContext, spec: { readonly view: string; readonly at: { readonly x: Measure; readonly y: Measure }; readonly tolerance?: Measure }): readonly { readonly id: string; readonly kind: BimElement["kind"] }[] {
    if (sliceOf(ctx)?.complete !== true) throw new ScriptRunError("Reading the full plan pick stack needs all model elements and connections. Include the kinds listed by the model summary before running this check.");
    return onWorking(ctx, "documents.planPicks", (model) => {
      const selected = model.elements[spec.view];
      if (selected?.kind !== "view" || (selected.viewType !== "floor_plan" && selected.viewType !== "ceiling_plan") || selected.deleted) {
        throw new ScriptRunError("Give the id of a saved floor plan or reflected ceiling plan.");
      }
      const index = buildViewPickIndex(model, selected);
      const { u: x, v: y } = index.mapping.toDrawing({ x: mm(spec.at.x, "Pick x"), y: mm(spec.at.y, "Pick y"), z: 0 });
      if (x < index.window.min.x || x > index.window.max.x || y < index.window.min.y || y > index.window.max.y) return [];
      const tolerance = spec.tolerance ? mm(spec.tolerance, "Pick tolerance") : 0;
      if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 1000) throw new ScriptRunError("Pick tolerance must be between 0 and 1000 mm.");
      return pickAt(index, { x, y }, tolerance).flatMap((id) => {
        const el = model.elements[id];
        return el ? [{ id, kind: el.kind }] : [];
      });
    });
  },
  /** A reflected ceiling plan of one level; returns the view's id. */
  ceilingView(ctx: ScriptContext, spec: CeilingViewSpec): string {
    return view(ctx, "ceiling_plan", spec);
  },
  /** A vertical building section cut across the model; its live section mark prints on overlapping plans. Returns the view's id. */
  sectionView(ctx: ScriptContext, spec: VerticalViewSpec): string {
    return verticalView(ctx, "section", spec);
  },
  /** An interior or exterior elevation looking from `from..to`; its live elevation marker prints on overlapping plans. Returns the view's id. */
  elevationView(ctx: ScriptContext, spec: VerticalViewSpec): string {
    return verticalView(ctx, "elevation", spec);
  },
  /** A 2D CAD drafting detail view (default scale 16 = 3/4" = 1'-0"). Alias for `drafting.view`. Returns the view's id. */
  detailView(ctx: ScriptContext, spec: DetailViewSpec): string {
    return drafting.view(ctx, spec);
  },
  /** A station-elevation profile view with differential horizontal and vertical scales (e.g. `horizontalScale: 600, verticalScale: 60` for `1" = 50' H, 1" = 5' V`). Returns the view's id. */
  profileView(ctx: ScriptContext, spec: ProfileViewInputSpec): string {
    const viewId = spec.id ?? ctx.id("view");
    const profile: ProfileViewSpec = {
      horizontalScale: spec.horizontalScale,
      verticalScale: spec.verticalScale,
      startStationMm: mm(spec.startStation, "Profile startStation"),
      endStationMm: mm(spec.endStation, "Profile endStation"),
      minElevationMm: mm(spec.minElevation, "Profile minElevation"),
      maxElevationMm: mm(spec.maxElevation, "Profile maxElevation"),
      ...(spec.stationMajorStep ? { stationMajorStepMm: mm(spec.stationMajorStep, "Profile stationMajorStep") } : {}),
      ...(spec.elevationMajorStep ? { elevationMajorStepMm: mm(spec.elevationMajorStep, "Profile elevationMajorStep") } : {}),
      ...(spec.stationStyle ? { stationStyle: spec.stationStyle } : {}),
      ...(spec.alignmentId ? { alignmentId: spec.alignmentId } : {}),
      ...(spec.series
        ? {
            series: spec.series.map(
              (s): ProfileSeries => ({
                id: s.id,
                label: s.label,
                points: s.points.map((pt, i) => ({
                  stationMm: mm(pt.station, `Series ${s.id} point ${i + 1} station`),
                  elevationMm: mm(pt.elevation, `Series ${s.id} point ${i + 1} elevation`),
                })),
                ...(s.style ? { style: s.style } : {}),
                ...(s.pen ? { pen: s.pen } : {}),
              }),
            ),
          }
        : {}),
      ...(spec.structures
        ? {
            structures: spec.structures.map(
              (st): ProfileStructureMarker => ({
                id: st.id,
                label: st.label,
                stationMm: mm(st.station, `Structure ${st.id} station`),
                topMm: mm(st.top, `Structure ${st.id} top`),
                bottomMm: mm(st.bottom, `Structure ${st.id} bottom`),
                ...(st.width ? { widthMm: mm(st.width, `Structure ${st.id} width`) } : {}),
                ...(st.inverts
                  ? {
                      inverts: st.inverts.map((inv) => ({
                        label: inv.label,
                        elevationMm: mm(inv.elevation, `Structure ${st.id} invert ${inv.label}`),
                      })),
                    }
                  : {}),
              }),
            ),
          }
        : {}),
      ...(spec.runs
        ? {
            runs: spec.runs.map(
              (r): ProfileRunSegment => ({
                id: r.id,
                ...(r.label ? { label: r.label } : {}),
                startStationMm: mm(r.startStation, `Run ${r.id} startStation`),
                startInvertMm: mm(r.startInvert, `Run ${r.id} startInvert`),
                endStationMm: mm(r.endStation, `Run ${r.id} endStation`),
                endInvertMm: mm(r.endInvert, `Run ${r.id} endInvert`),
                diameterMm: mm(r.diameter, `Run ${r.id} diameter`),
                ...(r.slopeLabel ? { slopeLabel: r.slopeLabel } : {}),
              }),
            ),
          }
        : {}),
      ...(spec.crossings
        ? {
            crossings: spec.crossings.map(
              (c): ProfileCrossingMarker => ({
                id: c.id,
                label: c.label,
                stationMm: mm(c.station, `Crossing ${c.id} station`),
                elevationMm: mm(c.elevation, `Crossing ${c.id} elevation`),
                diameterMm: mm(c.diameter, `Crossing ${c.id} diameter`),
              }),
            ),
          }
        : {}),
      ...(spec.bands
        ? {
            bands: spec.bands.map(
              (b): ProfileBandRow => ({
                label: b.label,
                values: b.values.map((v, i) => {
                  const where = `Band ${b.label} value ${i + 1}`;
                  const stationMm = mm(v.station, `${where} station`);
                  if (v.elevation === undefined && typeof v.text === "string") return { stationMm, text: v.text };
                  if (v.elevation !== undefined && v.text === undefined) return { stationMm, elevationMm: mm(v.elevation, `${where} elevation`) };
                  throw new ScriptRunError(`${where} needs either text or an elevation.`);
                }),
              }),
            ),
          }
        : {}),
    };
    ctx.edit({
      type: "create_view",
      viewId,
      name: spec.name,
      viewType: "profile",
      props: {
        scale: spec.horizontalScale,
        ...(spec.discipline ? { discipline: spec.discipline } : {}),
        profile,
      },
    });
    return viewId;
  },
  /** A saved 3D view with its 3D crop box, projection, and camera (`lookFrom` preset or explicit `eye`/`target`, `fovDeg` 5–120°, `orthoHeight`). Returns the view's id. */
  view3d(ctx: ScriptContext, spec: View3dSpec): string {
    assertKnownOptions(spec, VIEW_3D_OPTIONS, "documents.view3d", HIDE_LATER_NAMES);
    const viewId = spec.id ?? ctx.id("view3d");
    // An explicit eye, target, up or height places the camera here; otherwise the kernel aims it
    // at the crop box it fits (the script's slice may lack the levels and grid lines the fit grows to).
    const placesCamera = spec.eye !== undefined || spec.target !== undefined || spec.up !== undefined || spec.orthoHeight !== undefined;
    if (spec.fovDeg !== undefined) validFovDeg(spec.fovDeg);
    const resolved = onWorking(ctx, "documents.view3d", (model) => {
      const { box, cropBox, fit } = cropBoxForCreate(model, spec);
      const base = spec.lookFrom ? cameraLookingFrom(box, spec.lookFrom) : defaultCamera(box);
      const camera = placesCamera ? cameraFromSpec(base, spec) : undefined;
      return { cropBox, fit, camera };
    });
    ctx.edit({
      type: "create_3d_view",
      viewId,
      name: spec.name,
      ...(spec.walkPhoto ? { walkPhoto: spec.walkPhoto } : {}),
      ...(resolved.camera ? { camera: resolved.camera } : {}),
      ...(!resolved.camera && spec.lookFrom ? { lookFrom: spec.lookFrom } : {}),
      ...(!resolved.camera && spec.fovDeg !== undefined ? { fovDeg: spec.fovDeg } : {}),
      ...(spec.projection ? { projection: spec.projection } : {}),
      ...(resolved.cropBox ? { cropBox: resolved.cropBox } : {}),
      ...(resolved.fit ? { fit: resolved.fit } : {}),
      ...(spec.references !== undefined ? { references: spec.references } : {}),
      ...(spec.cropView !== undefined ? { cropView: spec.cropView } : {}),
      ...(spec.showCropBox !== undefined ? { showCropBox: spec.showCropBox } : {}),
    });
    return viewId;
  },
  /** Updates a saved 3D view's camera (`fovDeg` 5–120°, `lookFrom`, `eye`/`target`, `orthoHeight`, `projection`), preserving any unspecified fields from its current camera. */
  setCamera3d(ctx: ScriptContext, viewRef: string, spec: Camera3dSpec): void {
    assertKnownOptions(spec, CAMERA_OPTIONS, "documents.setCamera3d");
    const { viewId, camera } = onWorking(ctx, "documents.setCamera3d", (model) => {
      const v = viewIn(model, viewRef, "3D view");
      if (v.viewType !== "three_d") throw new ScriptRunError(`View "${v.name}" is not a 3D view.`);
      const box = viewCropBox3d(model, v);
      const current = viewCamera3d(model, v);
      if (!box || !current) throw new ScriptRunError(`View "${v.name}" has no 3D camera.`);
      const base = spec.lookFrom ? cameraLookingFrom(box, spec.lookFrom) : current;
      return { viewId: v.id, camera: cameraFromSpec(base, spec, current.fovDeg) };
    });
    ctx.edit({
      type: "set_3d_view_camera",
      viewId,
      camera,
      ...(spec.projection ? { projection: spec.projection } : {}),
    });
  },
  /**
   * Changes a saved 3D view's crop box in model coordinates: an exact `cropBox`, a fit to elements, a region or the
   * whole model, and crop or its outline on or off. The camera stays where it is; to frame the new box, follow with
   * `documents.setCamera3d(ctx, view, { lookFrom: "south_east" })`. A locked view is refused.
   */
  setCrop3d(ctx: ScriptContext, viewRef: string, spec: Crop3dSpec): void {
    assertKnownOptions(spec, CROP_3D_OPTIONS, "documents.setCrop3d");
    const fits = Boolean(spec.fitElements || spec.fitRegion);
    if (Number(Boolean(spec.cropBox)) + Number(fits) + Number(Boolean(spec.fitModel)) > 1) throw new ScriptRunError("documents.setCrop3d takes one of cropBox, fitElements/fitRegion or fitModel.");
    if (spec.fitElements?.length === 0 && !spec.fitRegion) throw new ScriptRunError("documents.setCrop3d: fitElements is empty. Give the elements to fit to, or fitModel: true for the whole model.");
    if (!spec.cropBox && !fits && !spec.fitModel && spec.cropView === undefined && spec.showCropBox === undefined) throw new ScriptRunError("documents.setCrop3d: give a cropBox, fitElements, fitRegion, fitModel, cropView or showCropBox.");
    const { viewId, box, fit } = onWorking(ctx, "documents.setCrop3d", (model) => {
      const v = viewIn(model, viewRef, "3D view");
      if (v.viewType !== "three_d") throw new ScriptRunError(`View "${v.name}" is not a 3D view. Use documents.setCrop for its crop rectangle.`);
      const resolved = spec.cropBox || fits ? cropBoxForCreate(model, spec) : null;
      return { viewId: v.id, box: resolved?.cropBox, fit: resolved?.fit };
    });
    ctx.edit({
      type: "set_3d_crop_box",
      viewId,
      ...(box ? { box } : {}),
      ...(fit ? { fit: "selection" as const, ...(fit.elementIds ? { elementIds: [...fit.elementIds] } : {}), ...(fit.region ? { region: fit.region } : {}) } : {}),
      ...(spec.fitModel ? { fit: "model" as const } : {}),
      ...(spec.cropView !== undefined ? { enabled: spec.cropView } : {}),
      ...(spec.showCropBox !== undefined ? { show: spec.showCropBox } : {}),
    });
  },
  /**
   * A Revit-style enlarged plan: creates a cropped plan view on the same level
   * at enlarged scale and places a live auto-updating callout bubble on the
   * parent plan pointing to it. Returns `{ viewId, calloutId }`.
   */
  enlargedPlan(ctx: ScriptContext, spec: EnlargedPlanSpec): { readonly viewId: string; readonly calloutId: string } {
    assertKnownOptions(spec, ENLARGED_PLAN_OPTIONS, "documents.enlargedPlan");
    const viewId = spec.id ?? ctx.id("view");
    const calloutId = spec.calloutId ?? ctx.id("callout");
    const polygon = spec.polygon ? planPolyMm(spec.polygon, "Callout polygon") : undefined;
    const box =
      spec.from && spec.to
        ? {
            min: { x: mm(spec.from.x, "Callout start x"), y: mm(spec.from.y, "Callout start y") },
            max: { x: mm(spec.to.x, "Callout end x"), y: mm(spec.to.y, "Callout end y") },
          }
        : undefined;
    if (!box && !polygon) throw new ScriptRunError("documents.enlargedPlan requires either `from` + `to` or a `polygon` of at least 3 corners.");
    const head = spec.head ? { x: mm(spec.head.x, "Callout head x"), y: mm(spec.head.y, "Callout head y") } : undefined;
    const cutHeightMm = spec.cutHeight ? mm(spec.cutHeight, "Cut height") : undefined;
    const commands = onWorking(ctx, "documents.enlargedPlan", (model) => {
      const parent = viewIn(model, spec.parent, "parent plan view");
      return enlargedPlanCommands(model, {
        parentViewId: parent.id,
        viewId,
        calloutId,
        name: spec.name,
        ...(box ? { box } : {}),
        ...(polygon ? { polygon } : {}),
        ...(spec.scale ? { scale: spec.scale } : {}),
        ...(spec.label ? { label: spec.label } : {}),
        ...(spec.showLabel !== undefined ? { showLabel: spec.showLabel } : {}),
        ...(head ? { head } : {}),
        ...(spec.discipline ? { discipline: spec.discipline } : {}),
        ...(cutHeightMm !== undefined ? { cutHeightMm } : {}),
      });
    });
    if (typeof commands === "string") throw new ScriptRunError(commands);
    for (const step of commands) ctx.edit(step);
    return { viewId, calloutId };
  },
  /**
   * A live parametric callout box or custom P-line polygon + split head bubble
   * on `view` pointing to an existing `target` view (enlarged plan, 2D detail,
   * section, or elevation). The head reads the target's live detail#/sheet#
   * whenever it moves sheets.
   */
  callout(ctx: ScriptContext, spec: CalloutRefSpec): string {
    assertKnownOptions(spec, CALLOUT_OPTIONS, "documents.callout");
    const itemId = spec.id ?? ctx.id("callout");
    const polygon = spec.polygon ? planPolyMm(spec.polygon, "Callout polygon") : undefined;
    const polyBounds = polygon ? polygonBounds(polygon) : null;
    const givenBounds = () => {
      const { from, to } = spec;
      if (!from || !to) throw new ScriptRunError("documents.callout requires either `from` + `to` or a `polygon` of at least 3 corners.");
      const x = [mm(from.x, "Callout x"), mm(to.x, "Callout x")], y = [mm(from.y, "Callout y"), mm(to.y, "Callout y")];
      return { min: { x: Math.min(...x), y: Math.min(...y) }, max: { x: Math.max(...x), y: Math.max(...y) } };
    };
    const { min, max } = polyBounds ?? givenBounds();
    const useCustomPoly = polygon !== undefined && polygon.length >= 3 && !isAxisAlignedRectPolygon(polygon, 1.0);
    const resolved = onWorking(ctx, "documents.callout", (model) => {
      const owner = viewIn(model, spec.view, "view");
      const target = viewIn(model, spec.target, "target view");
      const scale = owner.props?.scale ?? 96;
      const head = spec.head ? { x: mm(spec.head.x, "Callout head x"), y: mm(spec.head.y, "Callout head y") } : { x: min.x - 8 * scale, y: max.y + 8 * scale };
      return { ownerId: owner.id, targetId: target.id, head };
    });
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: resolved.ownerId,
      shape: "callout",
      points: [min, max, resolved.head],
      callout: {
        viewId: resolved.targetId,
        ...(spec.label?.trim() ? { label: spec.label.trim() } : {}),
        ...(useCustomPoly && polygon ? { boundary: polygon } : {}),
        ...(spec.showLabel !== undefined ? { showLabel: spec.showLabel } : {}),
      },
    });
    return itemId;
  },
  /**
   * Reshapes an existing callout's boundary (rectangular OR custom L-shape /
   * P-line polygon) and atomically syncs its referenced enlarged plan's crop
   * box and polygonal crop region in lockstep (Revit behavior).
   */
  setCalloutBoundary(ctx: ScriptContext, calloutId: string, spec: CalloutBoundarySpec): void {
    assertKnownOptions(spec, CALLOUT_BOUNDARY_OPTIONS, "documents.setCalloutBoundary");
    const polygon = spec.polygon
      ? planPolyMm(spec.polygon, "Callout polygon")
      : spec.from && spec.to
        ? (() => {
            const min = { x: Math.min(mm(spec.from.x, "Callout x"), mm(spec.to.x, "Callout x")), y: Math.min(mm(spec.from.y, "Callout y"), mm(spec.to.y, "Callout y")) };
            const max = { x: Math.max(mm(spec.from.x, "Callout x"), mm(spec.to.x, "Callout x")), y: Math.max(mm(spec.from.y, "Callout y"), mm(spec.to.y, "Callout y")) };
            return [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
          })()
        : null;
    if (!polygon) throw new ScriptRunError("documents.setCalloutBoundary requires either `polygon` or `from` + `to`.");
    const head = spec.head ? { x: mm(spec.head.x, "Callout head x"), y: mm(spec.head.y, "Callout head y") } : undefined;
    const commands = onWorking(ctx, "documents.setCalloutBoundary", (model) => {
      const item = model.elements[calloutId];
      if (!item || item.kind !== "drawing_item" || item.deleted || item.shape !== "callout") {
        throw new ScriptRunError(`Callout "${calloutId}" does not exist.`);
      }
      const nextItem =
        spec.showLabel !== undefined && item.callout
          ? { ...item, callout: { ...item.callout, showLabel: spec.showLabel } }
          : item;
      return calloutSyncCommands(model, nextItem, polygon, head, { syncViewCrop: spec.syncViewCrop !== false });
    });
    if (typeof commands === "string") throw new ScriptRunError(commands);
    for (const step of commands) ctx.edit(step);
  },
  /**
   * Moves a label a plan prints on a run by itself, in that view only: the code in the line (`code`, along the pipe)
   * or the size beside it (`size`). `aside` moves a code off its line, up the page, or left on a line that runs up it.
   * Distances are on paper. The run doesn't move, and the label stays its run's when the drawing is made again.
   * Call it again to replace the move.
   */
  moveRunLabel(ctx: ScriptContext, spec: MoveRunLabelSpec): void {
    moveRunLabelImpl(ctx, spec);
  },
  /** Puts moved run labels back where the plan prints them by itself: one run's, or every one in the view. Returns the runs. */
  resetRunLabel(ctx: ScriptContext, spec: ResetRunLabelSpec): readonly string[] {
    return resetRunLabelImpl(ctx, spec);
  },
  /**
   * Moves the mark a plan prints on a door or window by itself, staggers several, or leaves them off, in that view only.
   * Distances are on paper. The door, its stored mark and other views don't change. Call it again to replace the move.
   */
  placeOpeningMark(ctx: ScriptContext, spec: PlaceOpeningMarkSpec): void {
    placeOpeningMarkImpl(ctx, spec);
  },
  /** Prints moved or hidden door and window marks as the plan does by itself: those named, or every one in the view. Returns the openings. */
  resetOpeningTags(ctx: ScriptContext, spec: ResetOpeningTagsSpec): readonly string[] {
    return resetOpeningTagsImpl(ctx, spec);
  },
  /** Every run label moved in a plan and whether it prints: `placed`, `nudged` to a clear spot, `outside_crop` or `not_printed`. Needs reads: { all: true }. */
  runLabelMoves(ctx: ScriptContext, spec: { readonly view: string }): readonly MovedRunLabel[] {
    return runLabelMovesImpl(ctx, spec);
  },
  /** Sets a view's crop box, fits it to what the view draws (`fit: true`), or sets a custom polygonal crop region (and optionally crop on/off, far clip depth, level datum extensions, or section head/tail/split). */
  setCrop(ctx: ScriptContext, viewRef: string, spec: CropBoxSpec): void {
    assertKnownOptions(spec, CROP_OPTIONS, "documents.setCrop");
    if (spec.fit && (spec.from || spec.to || spec.cropPolygon)) throw new ScriptRunError("documents.setCrop takes fit: true or a crop box (from/to, cropPolygon), not both.");
    const { viewId, existingSection } = onWorking(ctx, "documents.setCrop", (model) => {
      const v = viewIn(model, viewRef, "view");
      return { viewId: v.id, existingSection: v.props?.section };
    });
    const crop =
      spec.from && spec.to
        ? {
            min: { x: Math.min(mm(spec.from.x, "Crop x"), mm(spec.to.x, "Crop x")), y: Math.min(mm(spec.from.y, "Crop y"), mm(spec.to.y, "Crop y")) },
            max: { x: Math.max(mm(spec.from.x, "Crop x"), mm(spec.to.x, "Crop x")), y: Math.max(mm(spec.from.y, "Crop y"), mm(spec.to.y, "Crop y")) },
          }
        : undefined;
    const cropPolygon =
      spec.cropPolygon === undefined ? undefined : spec.cropPolygon === null ? null : planPolyMm(spec.cropPolygon, "Crop polygon");
    const sectionUpdate =
      existingSection && (spec.headExt !== undefined || spec.tailExt !== undefined || spec.splitGap !== undefined)
        ? {
            ...existingSection,
            ...(spec.headExt !== undefined ? { headExtMm: mm(spec.headExt, "Section head extension") } : {}),
            ...(spec.tailExt !== undefined ? { tailExtMm: mm(spec.tailExt, "Section tail extension") } : {}),
            ...(spec.splitGap !== undefined ? { splitGap: spec.splitGap } : {}),
          }
        : undefined;
    ctx.edit({
      type: "set_view_crop",
      viewId,
      ...(crop ? { crop } : {}),
      ...(spec.fit ? { fit: true } : {}),
      ...(cropPolygon !== undefined ? { cropPolygon } : {}),
      ...(spec.cropView !== undefined ? { cropView: spec.cropView } : {}),
      ...(spec.showCropBox !== undefined ? { showCropBox: spec.showCropBox } : {}),
      ...(spec.annotationCrop !== undefined ? { annotationCrop: spec.annotationCrop } : {}),
      ...(spec.annotationCropOffsetMm !== undefined ? { annotationCropOffsetMm: spec.annotationCropOffsetMm } : {}),
      ...(spec.depth ? { farClipMm: mm(spec.depth, "Far clip depth") } : {}),
      ...(spec.levelLeftExtMm !== undefined ? { levelLeftExtMm: spec.levelLeftExtMm } : {}),
      ...(spec.levelRightExtMm !== undefined ? { levelRightExtMm: spec.levelRightExtMm } : {}),
      ...(sectionUpdate ? { section: sectionUpdate } : {}),
    });
  },
  /** Single-line service codes move along a run to clear fittings, crossings, labels and pinned leader dots. A span too crowded for a code stays continuous.
   * Changes a view's detail level, visual style, inline service codes, scale, discipline, view template, polygonal crop, or per-category/service graphics overrides; `locked: true` locks a saved 3D view so it can take notes, tags and dimensions. */
  setView(ctx: ScriptContext, viewId: string, changes: ViewChanges): void {
    if (typeof changes !== "object" || changes === null || Array.isArray(changes)) throw new ScriptRunError("documents.setView: give the changes as an object, e.g. { scale: 48 }.");
    assertKnownOptions(changes, VIEW_CHANGE_OPTIONS, "documents.setView", HIDE_OPTION_NAMES);
    if (changes.level !== undefined && changes.level !== null) throw new ScriptRunError("documents.setView: use level: null to clear a section or elevation filter. Use markerLevelId to place its marker on one floor.");
    if (changes.installStatusFilter !== undefined && changes.installStatusFilter !== null) {
      const filterProblem = viewInstallStatusFilterProblem(changes.installStatusFilter);
      if (filterProblem) throw new ScriptRunError(`documents.setView: ${filterProblem}`);
    }
    const linked = changes.references === undefined ? undefined : viewReferencesPatch(ctx, viewId, changes.references);
    const categoryPatch = changes.categoryOverrides === undefined ? undefined : viewCategoryOverridesPatch(ctx, viewId, changes.categoryOverrides);
    const showInDisciplines = changes.showInDisciplines;
    const sectionUpdate =
      showInDisciplines === undefined
        ? undefined
        : onWorking(ctx, "documents.setView", (m) => {
            const v = viewIn(m, viewId, "view");
            const cut = v.props?.section;
            if ((v.viewType !== "section" && v.viewType !== "elevation") || !cut) {
              throw new ScriptRunError("documents.setView: showInDisciplines applies only to section and elevation views (on a plan, use showReferenceDisciplines).");
            }
            if (showInDisciplines === null) {
              const { showInDisciplines: _drop, ...rest } = cut;
              return rest;
            }
            return { ...cut, showInDisciplines: [...showInDisciplines] };
          });
    const cropPolygon =
      changes.cropPolygon === undefined ? undefined : changes.cropPolygon === null ? null : planPolyMm(changes.cropPolygon, "Crop polygon");
    const { viewTemplate } = changes;
    const resolvedTemplateId =
      viewTemplate === undefined
        ? undefined
        : viewTemplate === null
          ? null
          : onWorking(ctx, "documents.setView", (m) => viewTemplateIn(m, viewTemplate).id);
    const props = {
        ...(resolvedTemplateId !== undefined ? { viewTemplateId: resolvedTemplateId } : {}),
        ...(changes.discipline !== undefined ? { discipline: changes.discipline } : {}),
        ...(changes.scale !== undefined ? { scale: changes.scale } : {}),
        ...(changes.cutHeight !== undefined ? { cutHeightMm: mm(changes.cutHeight, "Cut height") } : {}),
        ...(changes.viewTop !== undefined ? { viewTopMm: changes.viewTop === null ? null : mm(changes.viewTop, "View top") } : {}),
        ...(changes.viewTopRef !== undefined ? { viewTopRef: changes.viewTopRef } : {}),
        ...(changes.browserGroup !== undefined ? { browserGroup: changes.browserGroup } : {}),
        ...(changes.sortOrder !== undefined ? { sortOrder: changes.sortOrder } : {}),
        ...(changes.viewBottom !== undefined ? { viewBottomMm: changes.viewBottom === null ? null : mm(changes.viewBottom, "View bottom") } : {}),
        ...(changes.viewDepth !== undefined ? { viewDepthMm: mm(changes.viewDepth, "View depth") } : {}),
        ...(changes.showFloorUnderlay !== undefined ? { showFloorUnderlay: changes.showFloorUnderlay } : {}),
        ...(changes.equipmentBelowBottom !== undefined ? { equipmentBelowBottom: changes.equipmentBelowBottom } : {}),
        ...(changes.siteImagery !== undefined ? { siteImagery: viewSiteImageryPatch(changes.siteImagery) } : {}),
        ...(changes.cutFill !== undefined ? { cutFill: changes.cutFill } : {}),
        ...(changes.embeddedBeyond !== undefined ? { embeddedBeyond: changes.embeddedBeyond } : {}),
        ...(changes.detailLevel !== undefined ? { detailLevel: changes.detailLevel } : {}),
        ...(changes.visualStyle !== undefined ? { visualStyle: changes.visualStyle } : {}),
        ...(changes.surfaceColors !== undefined ? { surfaceColors: changes.surfaceColors } : {}),
        ...(changes.showLineCodes !== undefined ? { showLineCodes: changes.showLineCodes } : {}),
        ...(changes.offsetStackedRuns !== undefined ? { offsetStackedRuns: changes.offsetStackedRuns } : {}),
        ...(changes.stackedRunSpacingMm !== undefined ? { stackedRunSpacingMm: changes.stackedRunSpacingMm } : {}),
        ...(changes.stackedRunCallout !== undefined ? { stackedRunCallout: changes.stackedRunCallout } : {}),
        ...(changes.level === null ? { level: null } : {}),
        ...(changes.markerLevelId !== undefined ? { markerLevelId: changes.markerLevelId } : {}),
        ...(changes.gridHeadOffsets !== undefined ? {
          gridHeadOffsetsMm: Object.fromEntries(Object.entries(changes.gridHeadOffsets).map(([id, value]) => [id, mm(value, "Grid head paper offset")])),
        } : {}),
        ...(changes.showReferenceDisciplines !== undefined ? { showReferenceDisciplines: [...changes.showReferenceDisciplines] } : {}),
        ...(changes.referenceLabels !== undefined ? { referenceLabels: changes.referenceLabels && [...changes.referenceLabels] } : {}),
        ...(changes.showOnly !== undefined ? { showOnlyDisciplines: [...changes.showOnly] } : {}),
        ...(changes.showUnidentified !== undefined ? { showOnlyUnidentified: changes.showUnidentified } : {}),
        ...(changes.hideUnplacedMarks !== undefined ? { hideUnplacedMarks: changes.hideUnplacedMarks } : {}),
        ...(sectionUpdate !== undefined ? { section: sectionUpdate } : {}),
        ...(changes.symbolScale !== undefined ? { symbolScale: changes.symbolScale } : {}),
        ...(changes.hide !== undefined ? { hiddenCategories: changes.hide } : {}),
        ...(changes.hideElements !== undefined ? { hiddenElementIds: [...changes.hideElements] } : {}),
        ...(changes.halftoneElements !== undefined ? { halftoneElementIds: [...changes.halftoneElements] } : {}),
        ...(changes.fullInkElements !== undefined ? { fullInkElementIds: [...changes.fullInkElements] } : {}),
        ...(changes.hatchedElements !== undefined ? { hatchedElementIds: [...changes.hatchedElements] } : {}),
        ...(changes.installStatusFilter !== undefined ? { installStatusFilter: changes.installStatusFilter } : {}),
        ...(changes.showClearanceOutlines !== undefined ? { showClearanceOutlines: changes.showClearanceOutlines } : {}),
        ...(changes.showClearanceLabels !== undefined ? { showClearanceLabels: changes.showClearanceLabels } : {}),
        ...(changes.hideDeviceMarks !== undefined ? { hideDeviceMarks: changes.hideDeviceMarks } : {}),
        ...(changes.partMarkFilter !== undefined ? { partMarkFilter: changes.partMarkFilter } : {}),
        ...(changes.typeMarkFallback !== undefined ? { typeMarkFallback: changes.typeMarkFallback } : {}),
        ...(changes.roomLabelFormat !== undefined ? { roomLabelFormat: changes.roomLabelFormat } : {}),
        ...(changes.hideDrafting !== undefined ? { hideDrafting: [...changes.hideDrafting] } : {}),
        ...(categoryPatch !== undefined ? { categoryOverrides: categoryPatch.categoryOverrides } : {}),
        ...(cropPolygon !== undefined ? { cropPolygon } : {}),
        ...(changes.diagramHints !== undefined ? { diagramHints: changes.diagramHints } : {}),
        ...(changes.locked !== undefined ? { locked: changes.locked } : {}),
        ...(linked?.references !== undefined ? { references: linked.references } : {}),
    };
    // Nothing named a change: no step, rather than an edit that changes nothing.
    if (Object.keys(props).length === 0) return;
    ctx.edit({ type: "set_view_properties", viewId: linked?.viewId ?? categoryPatch?.viewId ?? viewId, props });
  },
  /**
   * Hides linked elements in one view, one by one, by IFC GlobalId: an old
   * rooftop unit proxy goes, and the rest of its category (trees, trim and
   * gutters modelled as proxies) still draws. Merges with what the view
   * already hides and keeps the rest of the link's display. Returns the
   * GlobalIds the view now hides for that link.
   */
  hideLinkedElements(ctx: ScriptContext, viewRef: string, spec: { readonly link: string; readonly globalIds: readonly string[] }): readonly string[] {
    return setLinkedElementsHidden(ctx, "documents.hideLinkedElements", viewRef, spec?.link, spec?.globalIds, true);
  },
  /**
   * Applies a linked IFC background display preset (such as `"background_halftone"` / `"architectural_halftone"`,
   * `"halftone"`, `"underlay"`, `"transparent"`, `"normal"`, or `"hidden"`) to one or more views across linked models,
   * setting halftone tone and muted thin cut/beyond wall line weights in one call.
   */
  setLinkedDisplay(ctx: ScriptContext, spec: SetLinkedDisplaySpec): SetLinkedDisplayResult {
    return setLinkedDisplayImpl(ctx, spec);
  },
  /** Shows linked elements a view hides one by one again (omit `globalIds` to show every one). Returns the GlobalIds the view still hides for that link. */
  showLinkedElements(ctx: ScriptContext, viewRef: string, spec: { readonly link: string; readonly globalIds?: readonly string[] }): readonly string[] {
    return setLinkedElementsHidden(ctx, "documents.showLinkedElements", viewRef, spec?.link, spec?.globalIds, false);
  },
  /** Updates a live diagram view in place (merging `hints` such as `compact` / `maxWidthMm`, plus optional name/discipline/browserGroup/sortOrder). */
  setDiagram(ctx: ScriptContext, viewRef: string, spec: SetDiagramSpec): SetDiagramResult {
    assertKnownOptions(spec, SET_DIAGRAM_OPTIONS, "documents.setDiagram");
    validateDiagramHints(spec.hints, "documents.setDiagram");
    const view = onWorking(ctx, "documents.setDiagram", (model) => {
      const v = viewIn(model, viewRef, "diagram view");
      if (!v.props?.diagram) {
        throw new ScriptRunError(`View "${v.name}" is not a live diagram view (no props.diagram).`);
      }
      return v;
    });
    if (spec.name !== undefined && spec.name !== view.name) {
      ctx.edit({ type: "rename_view", viewId: view.id, name: spec.name });
    }
    const propsPatch: Record<string, unknown> = {};
    if (spec.hints !== undefined) propsPatch.diagramHints = spec.hints;
    if (spec.discipline !== undefined) propsPatch.discipline = spec.discipline;
    if (spec.browserGroup !== undefined) propsPatch.browserGroup = spec.browserGroup;
    if (spec.sortOrder !== undefined) propsPatch.sortOrder = spec.sortOrder;
    if (Object.keys(propsPatch).length > 0) {
      ctx.edit({
        type: "set_view_properties",
        viewId: view.id,
        props: propsPatch as Extract<Command, { type: "set_view_properties" }>["props"],
      });
    }
    return onWorking(ctx, "documents.setDiagram", (model) => {
      const updated = viewIn(model, view.id, "diagram view");
      const diag = updated.props?.diagram;
      if (!diag) throw new ScriptRunError(`View "${updated.name}" is not a live diagram view (no props.diagram).`);
      return {
        viewId: updated.id,
        name: updated.name,
        kind: diag.kind,
        hints: diag.hints ?? {},
      };
    });
  },
  /** A copy of a view (a second plan of the same level for another discipline); returns the new id. */
  duplicateView(ctx: ScriptContext, viewId: string, name: string, id?: string): string {
    const newViewId = id ?? ctx.id("view");
    ctx.edit({ type: "duplicate_view", viewId, newViewId, name });
    return newViewId;
  },
  /** Creates or updates a reusable first-class view template (`kind: "view_template"`), returning its id. Locked groups enforce view range, overrides, detail level, discipline, annotations, and pack graphics live across every bound view. */
  viewTemplate(ctx: ScriptContext, spec: ViewTemplateSpec): string {
    assertKnownOptions(spec, VIEW_TEMPLATE_OPTIONS, "documents.viewTemplate", HIDE_TEMPLATE_NAMES);
    const existing = onWorking(ctx, "documents.viewTemplate", (m) => {
      if (spec.id) {
        const byId = m.elements[spec.id];
        if (byId && byId.kind === "view_template" && !byId.deleted) return byId;
      }
      const lower = spec.name.trim().toLowerCase();
      return Object.values(m.elements).find(
        (e): e is ViewTemplateElement => e.kind === "view_template" && !e.deleted && e.name.trim().toLowerCase() === lower,
      ) ?? null;
    });
    const props = toTemplateProps(spec);
    if (existing) {
      ctx.edit({
        type: "update_view_template",
        viewTemplateId: existing.id,
        name: spec.name,
        ...(spec.description !== undefined ? { description: spec.description } : {}),
        ...(spec.viewTypes !== undefined ? { viewTypes: [...spec.viewTypes] } : {}),
        locks: [...spec.locks],
        props,
      });
      return existing.id;
    }
    const viewTemplateId = spec.id ?? ctx.id("vt");
    ctx.edit({
      type: "create_view_template",
      viewTemplateId,
      name: spec.name,
      ...(spec.description !== undefined ? { description: spec.description } : {}),
      ...(spec.viewTypes && spec.viewTypes.length > 0 ? { viewTypes: [...spec.viewTypes] } : {}),
      locks: [...spec.locks],
      props,
      ...(spec.sourceLibraryId ? { sourceLibraryId: spec.sourceLibraryId } : {}),
    });
    return viewTemplateId;
  },
  /** Binds a view template (by id or name) to one or many views, or passes `null` to detach (preserving resolved template settings by default; pass `{ reset: true }` to discard them). */
  applyViewTemplate(
    ctx: ScriptContext,
    viewRef: string | readonly string[],
    templateRef: string | null,
    opts?: DetachViewTemplateOptions,
  ): void {
    const refs = typeof viewRef === "string" ? [viewRef] : [...viewRef];
    const resolved = onWorking(ctx, "documents.applyViewTemplate", (m) => ({
      viewIds: refs.map((r) => viewIn(m, r, "view").id),
      templateId: templateRef === null ? null : viewTemplateIn(m, templateRef).id,
    }));
    for (const viewId of resolved.viewIds) {
      ctx.edit({
        type: "set_view_properties",
        viewId,
        props: { viewTemplateId: resolved.templateId },
        ...(resolved.templateId === null && opts?.reset === true ? { resetTemplateProps: true } : {}),
      });
    }
  },
  /** Detaches any bound view template from one or many views. Preserves the view's resolved template settings by default; pass `{ reset: true }` to discard them and revert to prior local values. */
  detachViewTemplate(
    ctx: ScriptContext,
    viewRef: string | readonly string[],
    opts?: DetachViewTemplateOptions,
  ): void {
    const refs = typeof viewRef === "string" ? [viewRef] : [...viewRef];
    const viewIds = onWorking(ctx, "documents.detachViewTemplate", (m) => refs.map((r) => viewIn(m, r, "view").id));
    for (const viewId of viewIds) {
      ctx.edit({
        type: "set_view_properties",
        viewId,
        props: { viewTemplateId: null },
        ...(opts?.reset === true ? { resetTemplateProps: true } : {}),
      });
    }
  },
  /** Lists all active view templates in the model along with their locked groups and bound views. */
  viewTemplates(ctx: ScriptContext): readonly ViewTemplateSummary[] {
    return onWorking(ctx, "documents.viewTemplates", (m) => {
      const views = Object.values(m.elements).filter((e): e is ViewElement => e.kind === "view" && !e.deleted);
      return Object.values(m.elements)
        .filter((e): e is ViewTemplateElement => e.kind === "view_template" && !e.deleted)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description ?? null,
          viewTypes: t.viewTypes ?? [],
          locks: t.locks,
          sourceLibraryId: t.sourceLibraryId ?? null,
          boundViewIds: views.filter((v) => v.props?.viewTemplateId === t.id).map((v) => v.id),
        }));
    });
  },
  /** Deletes a view template (by id or name) and detaches any views currently bound to it. */
  deleteViewTemplate(ctx: ScriptContext, templateRef: string): void {
    const viewTemplateId = onWorking(ctx, "documents.deleteViewTemplate", (m) => viewTemplateIn(m, templateRef).id);
    ctx.edit({ type: "delete_view_template", viewTemplateId });
  },
  /** Creates or updates a saved, named, ordered sheet set (`kind: "sheet_set"`), returning its id. Source sheets are referenced by stable ID in authored print order and are never deleted when a set changes or is removed. */
  sheetSet(ctx: ScriptContext, spec: SheetSetSpec): string {
    assertKnownOptions(spec, SHEET_SET_OPTIONS, "documents.sheetSet");
    const { existing, sheetIds } = onWorking(ctx, "documents.sheetSet", (m) => {
      let match: SheetSet | null = null;
      if (spec.id !== undefined) {
        match = sheetSetById(m, spec.id);
      } else {
        const lower = spec.name.trim().toLowerCase();
        match = elementsOfKind(m.elements, "sheet_set").find(
          (s) => !s.deleted && s.name.trim().toLowerCase() === lower,
        ) ?? null;
      }
      return { existing: match, sheetIds: resolveSheetSetMembers(ctx, m, spec.sheets) };
    });
    if (existing) {
      ctx.edit({
        type: "update_sheet_set",
        setId: existing.id,
        name: spec.name,
        sheetIds,
        ...(spec.purpose !== undefined ? { purpose: spec.purpose } : {}),
      });
      return existing.id;
    }
    const setId = spec.id ?? ctx.id("sset");
    ctx.edit({
      type: "create_sheet_set",
      setId,
      name: spec.name,
      sheetIds,
      ...(spec.purpose !== undefined && spec.purpose !== null ? { purpose: spec.purpose } : {}),
    });
    return setId;
  },
  /** Renames, reorders, updates members, or edits the purpose of an existing saved sheet set (by id or name), returning its id. */
  updateSheetSet(ctx: ScriptContext, setRef: string, spec: UpdateSheetSetSpec): string {
    assertKnownOptions(spec, UPDATE_SHEET_SET_OPTIONS, "documents.updateSheetSet");
    const { setId, sheetIds } = onWorking(ctx, "documents.updateSheetSet", (m) => {
      const existing = sheetSetIn(m, setRef);
      return {
        setId: existing.id,
        sheetIds: spec.sheets !== undefined ? resolveSheetSetMembers(ctx, m, spec.sheets) : undefined,
      };
    });
    ctx.edit({
      type: "update_sheet_set",
      setId,
      ...(spec.name !== undefined ? { name: spec.name } : {}),
      ...(sheetIds !== undefined ? { sheetIds } : {}),
      ...(spec.purpose !== undefined ? { purpose: spec.purpose } : {}),
    });
    return setId;
  },
  /** Lists all saved sheet sets in the model with their stable ordered sheet IDs and resolved sheet numbers and titles. */
  sheetSets(ctx: ScriptContext): readonly SheetSetSummary[] {
    return onWorking(ctx, "documents.sheetSets", (m) =>
      elementsOfKind(m.elements, "sheet_set")
        .filter((s) => !s.deleted)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((s) => ({
          id: s.id,
          name: s.name,
          purpose: s.purpose ?? null,
          sheetIds: [...s.sheetIds],
          sheets: s.sheetIds.map((id) => {
            const el = m.elements[id];
            const sheet = el?.kind === "sheet" && !el.deleted ? el : undefined;
            return { id, number: sheet?.number ?? null, title: sheet?.title ?? null };
          }),
        })),
    );
  },
  /** Deletes a saved sheet set (by id or name). Source sheets in the set are untouched. */
  deleteSheetSet(ctx: ScriptContext, setRef: string): void {
    const setId = onWorking(ctx, "documents.deleteSheetSet", (m) => sheetSetIn(m, setRef).id);
    ctx.edit({ type: "delete_sheet_set", setId });
  },
  /** Inspects a view's effective settings (resolved through any bound `view_template`, including view range in mm, locked groups, browser group/sortOrder, and overrides). */
  viewSettings(ctx: ScriptContext, viewRef: string): ViewSettingsReport {
    return onWorking(ctx, "documents.viewSettings", (m) => {
      const v = viewIn(m, viewRef, "view");
      const resolved = resolveViewProps(m.elements, v);
      const props = resolved.props;
      const resolvedView = resolved.template ? { ...v, props } : v;
      const reach = planReachRange(m, resolvedView);
      return {
        id: v.id,
        name: v.name,
        viewType: v.viewType,
        viewTemplateId: resolved.template?.id ?? null,
        viewTemplateName: resolved.template?.name ?? null,
        lockedGroups: [...resolved.lockedGroups],
        level: props.level ?? null,
        discipline: props.discipline ?? null,
        showOnly: showOnlyOf(props),
        showUnidentified: !hidesUnidentified(props),
        scale: props.scale ?? null,
        browserGroup: props.browserGroup ?? null,
        sortOrder: props.sortOrder ?? null,
        siteImagery: props.siteImagery?.show ? { opacityPct: props.siteImagery.opacityPct ?? 60, halftone: props.siteImagery.halftone === true } : null,
        viewRange: {
          viewTopRef: props.viewTopRef ?? null,
          viewTopMm: props.viewTopMm ?? null,
          cutHeightMm: props.cutHeightMm ?? null,
          viewBottomMm: props.viewBottomMm ?? null,
          viewDepthMm: props.viewDepthMm ?? null,
          showFloorUnderlay: props.showFloorUnderlay === true,
          equipmentBelowBottom: props.equipmentBelowBottom === true,
          effectiveLowMm: reach?.lowMm ?? null,
          effectiveHighMm: reach?.highMm ?? null,
          autoTopDescription: planAutoTopDescription(m, resolvedView),
        },
        detailLevel: props.detailLevel ?? null,
        visualStyle: props.visualStyle ?? null,
        cutFill: props.cutFill ?? "solid",
        embeddedBeyond: props.embeddedBeyond === true,
        surfaceColors: props.surfaceColors ?? "material",
        offsetStackedRuns: v.viewType === "ceiling_plan" ? props.offsetStackedRuns === true : props.offsetStackedRuns !== false,
        stackedRunSpacingMm: props.stackedRunSpacingMm ?? 1.6,
        stackedRunCallout: props.stackedRunCallout === true,
        hideUnplacedMarks: props.hideUnplacedMarks === true,
        showReferenceDisciplines: props.showReferenceDisciplines ? [...props.showReferenceDisciplines] : null,
        referenceLabels: props.referenceLabels ? [...props.referenceLabels] : null,
        showInDisciplines: props.section?.showInDisciplines !== undefined ? [...props.section.showInDisciplines] : null,
        hiddenCategories: props.hiddenCategories ?? [],
        hiddenElementIds: props.hiddenElementIds ?? [],
        halftoneElementIds: props.halftoneElementIds ?? [],
        fullInkElementIds: props.fullInkElementIds ?? [],
        hatchedElementIds: props.hatchedElementIds ?? [],
        installStatusFilter: props.installStatusFilter ?? null,
        categoryOverrides: props.categoryOverrides ?? {},
      };
    });
  },
  /**
   * Whether a view draws an element in ink or grey, and the rule that decides: `full_ink` or `halftone_elements` (a list
   * names it), `group_or_phase`, `install_status`, `category`, `discipline` or `default`; `hidden` with a null tone when the view hides it.
   * Read it before `documents.setView(ctx, view, { fullInkElements })` to see why something prints grey.
   */
  elementInk(ctx: ScriptContext, viewRef: string, elementId: string): ElementInk {
    return onWorking(ctx, "documents.elementInk", (model) => {
      const element = model.elements[elementId];
      if (!element || !isLiveElement(element)) throw new ScriptRunError(`No element has the id "${elementId}".`);
      return elementInkIn(model, viewIn(model, viewRef, "view"), element);
    });
  },
  /**
   * The size a view prints at on paper, before or after you place it: at `scale` (default: its viewport's, else
   * its own). A live diagram or schedule prints at its own size and ignores `scale` (`scale: null` in the answer).
   * Read it to fit a diagram to a sheet before `documents.place`. When the view is on a sheet, `placed` is its
   * printed frame. `placed.printBoxes` includes the title and arrow as separate boxes for collision checks.
   */
  printedSize(ctx: ScriptContext, viewRef: string, scale?: number): PrintedSize {
    return onWorking(ctx, "documents.printedSize", (model) => {
      const view = viewIn(model, viewRef, "view");
      return printSizeOf(measurePrint(model, view, scale));
    });
  },
  /**
   * Check a live diagram against a paper panel at its current top left.
   * Try tighter spacing only when needed. Check again after model edits.
   */
  fitDiagram(ctx: ScriptContext, viewRef: string, panel: { width: Measure; height: Measure }): PrintedSize {
    assertKnownOptions(panel, FIT_DIAGRAM_OPTIONS, "documents.fitDiagram");
    if (!sliceOf(ctx)?.complete) throw new ScriptReadError("documents.fitDiagram needs reads: { all: true } to measure every device and the placed view.");
    const width = mm(panel.width, "Panel width");
    const height = mm(panel.height, "Panel height");
    if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) throw new ScriptRunError("Give the panel a positive width and height.");
    // Measure both layouts before emitting any edit. A failed fit leaves the view alone.
    const choice = onWorking(ctx, "documents.fitDiagram", model => {
      const view = viewIn(model, viewRef, "diagram view");
      const diagram = view.props?.diagram;
      if (!diagram) throw new ScriptRunError(`Choose a live diagram view. "${view.name}" is not a diagram.`);
      const current = measurePrint(model, view);
      // A shrinking diagram can be pulled back onto the page by the renderer.
      // Keep checking against the original panel, even if that happens.
      const origin = current.placed?.boxes[0].min;
      const fits = ({ size, placed }: typeof current) => {
        const tolerance = 1e-6;
        if (size.x > width + tolerance || size.y > height + tolerance) return false;
        if (!placed || !origin) return true;
        return placed.boxes.every(({ min, max }) => min.x >= origin.x - tolerance && min.y >= origin.y - tolerance &&
          max.x <= origin.x + width + tolerance && max.y <= origin.y + height + tolerance);
      };
      if (fits(current)) return { current, change: false };
      const hints = { ...diagram.hints, compact: true };
      const tight = diagram.hints?.compact ? current : measurePrint(model, { ...view, props: { ...view.props, diagram: { ...diagram, hints } } });
      if (!fits(tight)) {
        const units = unitSystemOf(model);
        throw new ScriptRunError(`"${view.name}" does not fit the ${paperSizeText(width, height, units)} panel. The compact frame is ${paperSizeText(tight.size.x, tight.size.y, units)}. Check the title and arrow, allow more space or split the diagram by scope.`);
      }
      return { current, change: true };
    });
    if (!choice.change) return printSizeOf(choice.current);
    documents.setDiagram(ctx, choice.current.viewId, { hints: { compact: true } });
    return documents.printedSize(ctx, choice.current.viewId);
  },
  /**
   * Puts a view (a plan, a schedule, a detail) on a sheet; returns the viewport's id. A live diagram or schedule
   * prints at its own size: give it no scale (a live diagram given another scale is refused, with the size it
   * prints at). `documents.printedSize` gives that size before you place it.
   */
  place(
    ctx: ScriptContext,
    sheetId: string,
    viewId: string,
    at: SheetPoint,
    scale?: number,
    title?:
      | ViewportTitle
      | {
          readonly offset?: { readonly x: Measure; readonly y: Measure };
          readonly ruleLength?: Measure;
          readonly northArrowOffset?: { readonly x: Measure; readonly y: Measure };
          readonly title?: ViewportTitle;
        },
  ): string {
    const viewportId = ctx.id("vp");
    const opts = typeof title === "string" ? { title } : title;
    if (opts) assertKnownOptions(opts, PLACE_OPTIONS, "documents.place");
    ctx.edit({
      type: "place_viewport",
      viewportId,
      sheetId,
      viewId,
      center: { x: mm(at.x, "Viewport x"), y: mm(at.y, "Viewport y") },
      ...(scale ? { scale } : {}),
      ...(opts?.northArrowOffset ? { northArrowOffsetMm: { x: mm(opts.northArrowOffset.x, "North arrow offset x"), y: mm(opts.northArrowOffset.y, "North arrow offset y") } } : {}),
      ...(opts?.offset ? { titleOffsetMm: { x: mm(opts.offset.x, "Title offset x"), y: mm(opts.offset.y, "Title offset y") } } : {}),
      ...(opts?.ruleLength ? { titleRuleMm: mm(opts.ruleLength, "Title rule length") } : {}),
      ...(opts?.title !== undefined ? { title: opts.title } : {}),
    });
    return viewportId;
  },
  placePdf(ctx: ScriptContext, sheet: string, spec: SheetPdfSpec): string {
    const ownerId = onWorking(ctx, "documents.placePdf", model => resolveSheetElement(ctx, model, sheet).id);
    const pdf = sheetPdfSchema.parse({
      name: spec.name ?? "PDF", uri: spec.uri, page: spec.page, aspect: spec.aspect, crop: spec.crop ?? FULL_PDF_PAGE,
    });
    const at = { x: mm(spec.at.x, "PDF x"), y: mm(spec.at.y, "PDF y") };
    const width = mm(spec.width, "PDF width");
    if (width <= 0) throw new ScriptRunError("Choose a positive PDF width.");
    const itemId = spec.id ?? ctx.id("pdf");
    ctx.edit({
      type: "add_drawing_item", itemId, ownerId, shape: "figure",
      points: [at, { x: at.x + width, y: at.y + width / pdfAspect(pdf) }], figure: { kind: "pdf", pdf },
    });
    return itemId;
  },
  /**
   * Places a picture (a logo, a stamp graphic, a photo) on a sheet, kept in the model so it prints
   * in the sheet SVG, the PDF and the editor with no workspace file. `at` is the picture's top-left
   * corner on the sheet (paper mm from the sheet's top-left, y down: the frame `documents.place`
   * uses). Give `width` and/or `height`: one given, the other follows the picture's shape; both
   * given, it fits inside that box from its top-left (`keepAspect: false` stretches it). `uri` is a
   * `data:image/png;base64,…` or `data:image/jpeg;base64,…` URI of at most 200,000 characters
   * (about 145 KB); SVG is refused (a PDF embeds PNG and JPEG only). The picture prints in its own
   * colours (greyed on a black-only print) under the sheet's linework; everything else on the
   * sheet stays black on white. Returns the drawing item's id, its printed size and its
   * resolution at that size (300 dpi or more prints crisp).
   */
  placeImage(ctx: ScriptContext, sheet: string, spec: SheetImageSpec): PlacedSheetImage {
    const sheetId = onWorking(ctx, "documents.placeImage", (model) => resolveSheetElement(ctx, model, sheet).id);
    const read = readInlinePicture(spec.uri, SHEET_IMAGE_MAX_URI_CHARS);
    if ("problem" in read) throw new ScriptRunError(`documents.placeImage: ${read.problem}`);
    const size = pictureFrameMm(
      read,
      spec.width !== undefined ? mm(spec.width, "Picture width") : undefined,
      spec.height !== undefined ? mm(spec.height, "Picture height") : undefined,
      spec.keepAspect ?? true,
      "documents.placeImage",
      onWorking(ctx, "documents.placeImage", (model) => unitSystemOf(model)),
    );
    const at = { x: mm(spec.at.x, "Picture x"), y: mm(spec.at.y, "Picture y") };
    const name = (spec.name ?? "Picture").trim().slice(0, 200) || "Picture";
    const itemId = spec.id ?? ctx.id("img");
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: sheetId,
      shape: "figure",
      points: [at, { x: at.x + size.width, y: at.y + size.height }],
      figure: { kind: "image", image: { uri: spec.uri, name, mime: read.mime } },
    });
    const dpi = Math.round(Math.min(read.widthPx / (size.width / 25.4), read.heightPx / (size.height / 25.4)));
    return { id: itemId, widthMm: size.width, heightMm: size.height, widthPx: read.widthPx, heightPx: read.heightPx, dpi };
  },
  /** A `data:` URI picture's format and pixel size, or throws why a sheet can't print it (not PNG/JPEG, SVG, damaged, too big). */
  pictureInfo(_ctx: ScriptContext, uri: string): { readonly mime: "image/png" | "image/jpeg"; readonly widthPx: number; readonly heightPx: number; readonly bytes: number } {
    const read = readInlinePicture(uri, SHEET_IMAGE_MAX_URI_CHARS);
    if ("problem" in read) throw new ScriptRunError(`documents.pictureInfo: ${read.problem}`);
    return read;
  },
  /**
   * The font faces this MutinyBIM serves for title blocks, each ready to drop into a title block
   * definition's `fonts` (`display`, `displayBold`, `body`). A title block prints only a face the
   * host serves: Liberation Sans (400, 700; the default), Jost (500, 700) and Questrial (400).
   * Fonts can't be uploaded; any other `file` fails when the sheet prints.
   */
  titleBlockFonts(_ctx: ScriptContext): readonly TitleBlockFontFace[] {
    return TITLE_BLOCK_FONT_FACES;
  },
  /** Moves a placed viewport's title on its sheet, changes its underline, or chooses which title prints. `none` prints no title. */
  setViewportTitle(
    ctx: ScriptContext,
    viewportId: string,
    spec: { readonly offset?: { readonly x: Measure; readonly y: Measure }; readonly ruleLength?: Measure | null; readonly title?: ViewportTitle },
  ): void {
    assertKnownOptions(spec, VIEWPORT_TITLE_OPTIONS, "documents.setViewportTitle");
    ctx.edit({
      type: "set_viewport_title",
      viewportId,
      ...(spec.offset ? { titleOffsetMm: { x: mm(spec.offset.x, "Title offset x"), y: mm(spec.offset.y, "Title offset y") } } : {}),
      ...(spec.ruleLength !== undefined ? { titleRuleMm: spec.ruleLength === null ? null : mm(spec.ruleLength, "Title rule length") } : {}),
      ...(spec.title !== undefined ? { title: spec.title } : {}),
    });
  },
  /** Shows, hides, or repositions a placed viewport's north arrow on its sheet. */
  setViewportNorthArrow(
    ctx: ScriptContext,
    viewportId: string,
    spec: { readonly show?: boolean; readonly offset?: { readonly x: Measure; readonly y: Measure } | null },
  ): void {
    assertKnownOptions(spec, NORTH_ARROW_OPTIONS, "documents.setViewportNorthArrow");
    ctx.edit({
      type: "set_viewport_north_arrow",
      viewportId,
      ...(spec.show !== undefined ? { show: spec.show } : {}),
      ...(spec.offset !== undefined ? { offsetMm: spec.offset === null ? null : { x: mm(spec.offset.x, "North arrow offset x"), y: mm(spec.offset.y, "North arrow offset y") } } : {}),
    });
  },
  /**
   * Moves a placed viewport on its sheet: `{ x, y }` is its new centre, `{ by: { x, y } }` moves it by that much.
   * Paper mm from the sheet's top-left corner, x right, y down (a positive `by.y` moves it down the sheet).
   * Returns the new centre in mm.
   */
  moveViewport(ctx: ScriptContext, viewportId: string, to: MoveViewportSpec): { readonly x: number; readonly y: number } {
    const center = onWorking(ctx, "documents.moveViewport", (m) => {
      const vp = m.elements[viewportId];
      if (vp?.kind !== "viewport") throw new ScriptRunError(`"${viewportId}" isn't a placed viewport: give the id documents.place returned, or one from documents.inspectSheetLayout.`);
      if ("by" in to) return { x: vp.center.x + mm(to.by.x, "Move by x"), y: vp.center.y + mm(to.by.y, "Move by y") };
      return { x: mm(to.x, "Viewport x"), y: mm(to.y, "Viewport y") };
    });
    ctx.edit({ type: "move_viewport", viewportId, center });
    return center;
  },
  /**
   * Takes a view off its sheet (the viewport `documents.place` returned). The view, and every note, tag
   * and dimension it owns, is untouched: place it again, on any sheet at any scale, and they print with it.
   */
  removeViewport(ctx: ScriptContext, viewportId: string): void {
    onWorking(ctx, "documents.removeViewport", (m) => {
      if (m.elements[viewportId]?.kind !== "viewport") throw new ScriptRunError(`"${viewportId}" isn't a placed viewport: give the id documents.place returned, or one from documents.inspectSheetLayout.`);
    });
    ctx.edit({ type: "remove_viewport", viewportId });
  },
  /**
   * Carries a list schedule on in another column or on another sheet; returns the new section's viewport id. A
   * schedule already on a sheet becomes section 1. When it is too tall from where it stands it moves up to
   * the top margin and fills its column to the bottom margin, clear of anything else there, before the next one starts.
   * One that isn't placed yet gets its first section here. Call again for as many sections as it needs.
   *
   * Every section prints the one live schedule: its headings repeat, its totals and notes print once at the end, and
   * its rows move along by themselves when some are added, removed or grow taller. Without `at` it takes the first
   * free column on the sheet, beside the schedule's last section when that is there (this needs
   * `reads: { all: true }`). A form schedule prints whole, so
   * it is refused. Check the result with `documents.scheduleSections`.
   */
  continueSchedule(ctx: ScriptContext, view: string, spec: ScheduleSectionSpec): string {
    assertKnownOptions(spec, SCHEDULE_SECTION_OPTIONS, "documents.continueSchedule");
    const maxHeightMm = spec.maxHeight === undefined ? undefined : mm(spec.maxHeight, "Section height");
    const { viewId, sheetId, spot, start } = (spec.at ? onWorking : onCompleteWorking)(ctx, "documents.continueSchedule", (model) => {
      const schedule = viewIn(model, view, "schedule view");
      const sheet = resolveSheetElement(ctx, model, spec.sheet);
      const last = inSectionOrder(documentIndex(model).placementsByView.get(schedule.id) ?? []).findLast((vp) => vp.sheetId === sheet.id);
      const found: ScheduleSectionSpot | null = spec.at
        ? { topLeft: { x: mm(spec.at.x, "Section x"), y: mm(spec.at.y, "Section y") } }
        : schedule.viewType === "schedule" ? scheduleSectionSpot(model, schedule, sheet.id, last?.id) : { topLeft: { x: 0, y: 0 } };
      if (!found) throw new ScriptRunError(`Sheet ${sheet.number} has no free column wide enough for "${schedule.name}". Give \`at\`, move something on it, or use another sheet.`);
      return { viewId: schedule.id, sheetId: sheet.id, spot: found, start: schedule.viewType === "schedule" ? scheduleSplitStart(model, schedule) : null };
    });
    if (start) ctx.edit({ type: "set_schedule_section", ...start });
    const viewportId = ctx.id("vp");
    const room = Math.min(spot.maxHeightMm ?? Infinity, maxHeightMm ?? Infinity);
    ctx.edit({ type: "add_schedule_section", viewportId, viewId, sheetId, topLeft: spot.topLeft, ...(Number.isFinite(room) ? { maxHeightMm: room } : {}) });
    return viewportId;
  },
  /**
   * Changes how tall one section of a schedule may print (`maxHeight: null` lets it run to the bottom of the drawing
   * area), or moves its top-left corner to `at`. On a schedule that isn't split yet it sets the first section's height.
   */
  setScheduleSection(ctx: ScriptContext, viewportId: string, spec: { readonly maxHeight?: Measure | null; readonly at?: SheetPoint }): void {
    assertKnownOptions(spec, SET_SCHEDULE_SECTION_OPTIONS, "documents.setScheduleSection");
    ctx.edit({
      type: "set_schedule_section",
      viewportId,
      ...(spec.maxHeight !== undefined ? { maxHeightMm: spec.maxHeight === null ? null : mm(spec.maxHeight, "Section height") } : {}),
      ...(spec.at ? { topLeft: { x: mm(spec.at.x, "Section x"), y: mm(spec.at.y, "Section y") } } : {}),
    });
  },
  /** Prints a split schedule in one piece again, where its first section is (or the section `keep` names). The others come off their sheets. Read all views, sheets and viewports. */
  joinSchedule(ctx: ScriptContext, view: string, keep?: string): void {
    const viewportId = onWorking(ctx, "documents.joinSchedule", (model) => {
      const schedule = viewIn(model, view, "schedule view");
      const slice = sliceOf(ctx);
      if (slice?.areaOnly) throw new ScriptReadError("Join the schedule without a level or zone filter so every section is visible.");
      if (!slice || !["view", "sheet", "viewport"].every((kind) => sliceHoldsAll(slice, kind))) {
        throw new ScriptReadError('Include "view", "sheet" and "viewport" in reads.kinds to see all sections before joining them.');
      }
      const placements = documentIndex(model).placementsByView.get(schedule.id) ?? [];
      const [first] = inSectionOrder(placements);
      if (!first) throw new ScriptRunError(`"${schedule.name}" isn't on a sheet, so there is nothing to join.`);
      if (keep !== undefined && !placements.some((vp) => vp.id === keep)) {
        throw new ScriptRunError(`"${keep}" isn't a section of "${schedule.name}". Choose one of its viewport IDs from documents.scheduleSections.`);
      }
      return keep ?? first.id;
    });
    ctx.edit({ type: "join_schedule", viewportId });
  },
  /**
   * How a schedule's rows fall across its sections now, in order, and what to do when they don't fit. Empty `sections`
   * means it isn't split. Read-only; needs `reads: { all: true }`. A section with `rows: 0` prints nothing and keeps its place for when rows reach it.
   */
  scheduleSections(ctx: ScriptContext, view: string): ScheduleSectionsReport {
    return onCompleteWorking(ctx, "documents.scheduleSections", (model) => {
      const schedule = viewIn(model, view, "schedule view");
      const plan = scheduleSectionPlan(model, schedule);
      const r2 = (n: number) => Math.round(n * 100) / 100;
      return {
        viewId: schedule.id,
        sections: (plan?.sections ?? []).map((s) => {
          const sheet = model.elements[s.viewport.sheetId];
          return {
            viewportId: s.viewport.id,
            sheetId: s.viewport.sheetId,
            sheetNumber: sheet?.kind === "sheet" ? sheet.number : "",
            rows: s.rows.to - s.rows.from,
            heightMm: s.paper ? r2(s.paper.table.size.y) : 0,
            roomMm: r2(s.roomMm),
            overMm: r2(s.overMm),
          };
        }),
        problems: scheduleSectionProblems(model, schedule).map((p) => p.message),
      };
    });
  },
  /** Edits a schedule view, one undo step per call: add / move / remove columns, filter, sort, group, totals, footer notes. */
  editSchedule(ctx: ScriptContext, viewId: string, steps: EditSchedule["steps"]): void {
    ctx.edit({ type: "edit_schedule", viewId, steps });
  },
  /** Templates supplied by the add-ons enabled on this model. */
  scheduleTemplates(ctx: ScriptContext) {
    return onWorking(ctx, "documents.scheduleTemplates", () => scheduleTemplatesOf().map(({ id, addon, name, description }) => ({ id, addon, name, description })));
  },
  /**
   * A schedule view; returns its id. Put it on a sheet with `documents.place`.
   * Give an enabled `template` id, `classes` for the full format, or
   * `category` for a one-category list.
   */
  schedule(ctx: ScriptContext, spec: ScheduleSpec | ClassScheduleSpec | TemplateScheduleSpec): string {
    if (!("classes" in spec) && !("template" in spec)) refuseScheduleCategory(spec.category);
    const viewId = spec.id ?? ctx.id("schedule");
    const definition =
      "template" in spec || "classes" in spec
        ? onWorking(ctx, "documents.schedule", (model) => "template" in spec ? templateDefinition(spec) : classDefinition(spec, model))
        : (() => {
            const v1Cols = spec.columns.map((entry, idx) => {
              if (typeof entry === "string") return { field: entry };
              if (entry && typeof entry === "object" && "field" in entry && typeof (entry as { field?: unknown }).field === "string") {
                const obj = entry as { field: string; heading?: unknown };
                return { field: obj.field, ...(typeof obj.heading === "string" ? { heading: obj.heading } : {}) };
              }
              throw new ScriptRunError(
                `documents.schedule (category form): columns[${idx}] must be a field-name string (or { field, heading }), or use the classes: [...] form for column objects.`,
              );
            });
            const v1 = scheduleV1ToV2({
              category: spec.category,
              title: spec.title ?? spec.name,
              columns: v1Cols,
              ...(spec.itemize !== undefined ? { itemize: spec.itemize } : {}),
              ...(spec.graphics ? { graphics: spec.graphics } : {}),
            });
            const aligned = v1.columns.map((c, i) => {
              const entry = spec.columns[i];
              return typeof entry === "object" && entry.align !== undefined ? { ...c, align: entry.align } : c;
            });
            return {
              ...v1,
              columns: aligned,
              ...(spec.showAutoCount === false ? { showAutoCount: false } : {}),
              ...(spec.graphics ? { display: { ...v1.display, graphics: spec.graphics } } : {}),
              ...(spec.footerNotes && spec.footerNotes.length > 0 ? { footerNotes: [...spec.footerNotes] } : {}),
            };
          })();
    if ("classes" in spec || "template" in spec) onWorking(ctx, "documents.schedule", (model) => openRows(model, definition, viewId, undefined, readsPart(sliceOf(ctx))));
    ctx.edit({ type: "create_view", viewId, name: spec.name, viewType: "schedule", props: { scheduleV2: definition } });
    return viewId;
  },
  /**
   * Why a plan draws what it draws, read-only: for each element on the plan's level (and each reaching in from another
   * level) whether it is drawn, in ink or as halftone reference, or the reason it isn't; each placed tag and whether its
   * element is drawn; and findings that name the view setting responsible (no view range, no discipline, another
   * discipline's reference, other levels reaching in). The script must read the plan's elements and the views and
   * placed tags: `reads.kinds` with `view`, `drawing_item` and the kinds in the plan, and `view_template` when the plan
   * uses a template (it may set the discipline). `drawnFor` lists the disciplines whose plans draw an element in ink;
   * one stored under "general" takes them from the IFC class its type names.
   */
  planVisibility(ctx: ScriptContext, plan: string): PlanVisibilityReport {
    return onWorking(ctx, "documents.planVisibility", (model) => {
      const view = viewIn(model, plan, "plan");
      const report = explainPlanVisibility(model, view.id);
      if (!report) throw new ScriptRunError(`${view.name} is a ${view.viewType.replace("_", " ")}, not a floor or ceiling plan.`);
      return report;
    });
  },
  /** A schedule's rows as numbers and formatted display strings (the model as the script has it so far): from `offset`, at most `limit` (default 200). Pass `{ units: "display" }` to also convert numeric `cells`/`totals` into each column's display unit. */
  scheduleRows(ctx: ScriptContext, schedule: string, window: ScheduleRowsOptions = {}): ScheduleRows {
    return onWorking(ctx, "documents.scheduleRows", (model) => {
      const view = viewIn(model, schedule, "schedule view");
      if (view.viewType !== "schedule") throw new ScriptRunError(`${view.name} is a ${view.viewType.replace("_", " ")}, not a schedule.`);
      const def = storedDefinition(view);
      const session = openRows(model, def, view.id, sliceOf(ctx));
      return rowsOut(
        view.name,
        session.window(Math.max(0, window.offset ?? 0), Math.min(Math.max(1, window.limit ?? 200), 2000)),
        session,
        def,
        model.settings?.unitSystem,
        window.units ?? "si",
      );
    });
  },
  /**
   * A schedule's rows as CSV text, the same file `documents.exportModel(ctx, { format: "csv", scope: { view } })`
   * writes: a heading line from the columns (units in the headings), then one line per row in the schedule's
   * order, RFC 4180 quoting, UTF-8 with no byte-order mark. Quantities are plain numbers in the heading's unit.
   * A text value a spreadsheet would run as a formula gets a leading apostrophe and is listed in `protectedCells`.
   * Pass `{ key: "mark" }` for `fill`, the `{ match, columns }` that reads the file back with
   * `documents.previewScheduleCsv` or `documents.editScheduleCells`.
   */
  scheduleCsv(ctx: ScriptContext, schedule: string, opts: ScheduleCsvOptions = {}): ScheduleCsvText {
    assertKnownOptions(opts, SCHEDULE_CSV_OPTIONS, "documents.scheduleCsv");
    if (opts.key !== undefined && (typeof opts.key !== "string" || !opts.key.trim())) throw new ScriptRunError("documents.scheduleCsv key is the id or heading of the column lines match on, such as \"mark\".");
    return onWorking(ctx, "documents.scheduleCsv", (model) => {
      const view = viewIn(model, schedule, "schedule view");
      const file = scheduleCsvOfView(model, view, sliceOf(ctx));
      if (opts.key === undefined) return file;
      try {
        return { ...file, fill: scheduleCsvFillMap(file, opts.key) };
      } catch (err) {
        if (err instanceof ScheduleCsvExportError) throw new ScriptRunError(err.message);
        throw err;
      }
    });
  },
  /**
   * A dry run of the CSV form of `editScheduleCells`: pass `{ csv, match, columns }`
   * with no `apply` (and optional `expectedCsvHash` to verify a received copy). Every
   * data line is read and matched exactly as the fill would, and nothing is staged.
   * `csvHash` (`sha384:<hex>`) pins the exact reviewed CSV text for `expectedCsvHash`,
   * and `ready` lists the lines that would write; pass those, or some of them, as `apply`.
   * Each line's status is `ready`, `blank_key`, `duplicate_key`, `no_row`,
   * `several_rows`, `invalid` or `nothing_to_apply`.
   */
  previewScheduleCsv(ctx: ScriptContext, schedule: string, spec: ScheduleCsvCheckSpec): ScheduleCsvCheck {
    return previewScheduleCsvLines(ctx, schedule, spec);
  },
  /**
   * Edits cells on a list schedule through each column's kernel field writer —
   * supporting type-scoped `part_type` `typeParams` columns and grouped
   * (`itemize: false`) rows. Type edits affect all instances, including locked ones. An instance
   * write updates only unlocked items on the selected row in one script edit.
   * Or pass pasted CSV text, `{ csv, match, columns, apply, expectedCsvHash? }`: lines match
   * rows by a key column, quantities need a unit (`unit` or `unitFrom`), a blank cell is
   * left alone, and only the listed lines write. Optional `expectedCsvHash` (`sha384:<hex>` or
   * `sha512:<hex>`, e.g. `check.csvHash` from `previewScheduleCsv`) refuses any CSV other than
   * the reviewed copy before staging edits. `result.csv` has `csvHash` and every line's status.
   */
  editScheduleCells(ctx: ScriptContext, schedule: string, edits: readonly ScheduleCellEditSpec[] | ScheduleCsvFillSpec): ScheduleCellEditResult {
    if (!isReadonlyArray(edits)) return scheduleCellsFromCsv(ctx, schedule, edits);
    if (edits.length === 0) throw new ScriptRunError("editScheduleCells requires at least one cell edit.");
    const planned = onWorking(ctx, "documents.editScheduleCells", (model) => {
      const view = viewIn(model, schedule, "schedule view");
      if (view.viewType !== "schedule") throw new ScriptRunError(`${view.name} is a ${view.viewType.replace("_", " ")}, not a schedule.`);
      if (storedDefinition(view).source.kind === "static") {
        throw new ScriptRunError(`${view.name} is a static table: its cells are typed in, not read from elements. Change them with documents.editStaticTable(ctx, "${view.id}", { update: [{ row: 0, values: { <column key>: <value> } }] }).`);
      }
      const session = openRows(model, storedDefinition(view), view.id, sliceOf(ctx));
      const columns = session.rows().columns;
      const commands: Command[] = [];
      const affected = new Set<string>();
      const scopes = new Set<"instance" | "type">();
      const confirm: string[] = [];
      const planCell = beginScheduleEdits(session);
      for (const e of edits) {
        if (!e || typeof e.row !== "string" || typeof e.column !== "string" || e.value === undefined) throw new ScriptRunError("Each schedule cell edit needs a row key, a column and a value.");
        const col = columns.find((c) => c.id === e.column) ?? columns.find((c) => c.heading.toLowerCase() === e.column.toLowerCase());
        if (!col) throw new ScriptRunError(`No column "${e.column}" in schedule "${view.name}".`);
        const raw = typeof e.value === "object" && e.value !== null && "value" in e.value ? e.value.value : e.value;
        const plan = planCell({ rowKey: e.row, columnId: col.id, value: raw });
        if (!plan.ok) throw new ScriptRunError(plan.reason);
        commands.push(...plan.commands);
        for (const id of plan.affectedElementIds) affected.add(id);
        scopes.add(plan.scope);
        if (plan.confirm) confirm.push(plan.confirm);
      }
      return { commands, affectedElementIds: [...affected], scopes: [...scopes], confirm };
    });
    applyScheduleCells(ctx, planned.commands);
    return { edited: edits.length, affectedElementIds: planned.affectedElementIds, scopes: planned.scopes, confirm: planned.confirm };
  },
  /** Link cited activities to native stages in a planned-only report. Incomplete model slices never return stage totals. */
  mapConstructionActivities(ctx: ScriptContext, input: unknown): ActivityStageMap {
    const scope = sliceOf(ctx)?.complete === true ? "full" : "limited_slice";
    try { return onWorkingWithTouched(ctx, "documents.mapConstructionActivities", (model, touched) => reviewStageLinks(model, input, { scope, basis: touched.length ? "working_preview" : "model_revision" })); }
    catch (error) { throw new ScriptRunError(error instanceof Error ? error.message : String(error)); }
  },
  /** Content pin for an already-approved source snapshot. Does not approve a plan or change a model. */
  pinApprovedSchedule(snapshot: unknown): ScheduleBaselinePin {
    try { return pinPlannedBaseline(snapshot); }
    catch (error) { throw new ScriptRunError(error instanceof Error ? error.message : String(error)); }
  },
  /** Preview a new working implementation anchor with preparation held fixed. No dates are applied. */
  previewScheduleRebase(input: { readonly approved: unknown; readonly proposed: unknown; readonly targetAnchor: unknown; readonly logic?: unknown }): ScheduleRebasePreview {
    try { return reviewPlannedRebase(input); }
    catch (error) { throw new ScriptRunError(error instanceof Error ? error.message : String(error)); }
  },
  /** Read an exact native date candidate from saved stages without adding an edit. */
  reviewNativeStageDateRebase(ctx: ScriptContext, input: unknown): NativeStageDateRebaseReview {
    const slice = sliceOf(ctx);
    if (!slice || (!slice.complete && !slice.reads.kinds?.includes("construction_stage"))) {
      throw new ScriptRunError('Read the "construction_stage" kind to check the native stage dependencies.');
    }
    try { return reviewNativeStageDateRebase(sliceAsModel(slice), input); }
    catch (error) { throw new ScriptRunError(error instanceof Error ? error.message : String(error)); }
  },
  /** Queue the exact reviewed native dates for the usual human approval. Does not publish the schedule. */
  applyNativeStageDateRebase(ctx: ScriptContext, input: unknown, reviewedDigest: string): NativeStageDateRebaseReview {
    const review = documents.reviewNativeStageDateRebase(ctx, input);
    if (review.status === "blocked" || review.digest !== reviewedDigest) {
      throw new ScriptRunError("The rebase is blocked or no longer matches the saved review. Review it again before applying dates.");
    }
    if (review.status === "ready") {
      ctx.edit({ type: "apply_construction_stage_date_rebase", input: nativeStageDateRebaseInput.parse(input), reviewedDigest });
    }
    return review;
  },
  /** Re-evaluate the exact cell range exported by `mutiny schedule gantt --evidence`; never reads a file or writes a model. */
  reviewStyledGantt(cells: unknown, layout: unknown): StyledGanttReview {
    try { return reviewWorkbookGantt(readStyledGanttCells(cells), readStyledGanttLayout(layout)); }
    catch (error) { throw new ScriptRunError(error instanceof Error ? error.message : String(error)); }
  },
  /**
   * Reads a programme from a linked PDF Gantt chart by dates a person confirmed on the page. `source.underlayId` is the
   * linked PDF; each row is one band with an id, a label, a start and an exclusive end, and each endpoint is
   * `{ state: "confirmed", locator, date }` or `{ state: "pending", locator }`, where `locator` is a region on the
   * linked page. Each row comes back confirmed, pending or invalid with the reason. Read only: it reads no pixels,
   * opens no file and guesses no dates.
   */
  reviewPdfGantt(ctx: ScriptContext, layout: { readonly source: { readonly underlayId: string }; readonly rows: readonly unknown[] }): PdfGanttReview {
    return onWorking(ctx, "documents.reviewPdfGantt", (model) => {
      const underlayId = layout?.source?.underlayId;
      const underlay = typeof underlayId === "string" ? model.elements[underlayId] : undefined;
      const source = pdfGanttSourceOf(underlay);
      if (!source) {
        if (isLiveElement(underlay) && underlay.kind === "drawing_underlay") {
          throw new ScriptRunError(`documents.reviewPdfGantt: ${underlay.source.name} is a ${underlay.source.format.toUpperCase()} file. Link the programme as a PDF.`);
        }
        throw new ScriptRunError(`documents.reviewPdfGantt: "${String(underlayId)}" is no linked drawing this script read. Add "drawing_underlay" to reads.kinds and pass the PDF's id from documents.underlays.`);
      }
      try { return reviewPdfGanttLayout({ rows: layout.rows }, source); }
      catch (error) { throw new ScriptRunError(`documents.reviewPdfGantt: ${error instanceof Error ? error.message : String(error)}`); }
    });
  },
  /**
   * Read-only vector bar suggestion on a linked PDF Gantt page (#2357). Inspects extracted vector linework
   * (inline or content-addressed `underlay_vectors` records) to locate horizontal rectangular or parallel-edge
   * bars and match left-column row labels. Every suggested bar returns normalized `0..1` top-left page fractions
   * with BOTH endpoints strictly `state: "pending"` (never guesses calendar dates). Fails closed
   * (`status: "unavailable"`) on non-PDF underlays, raster/vectorless PDFs, missing vector records or missing
   * page bounds.
   */
  suggestPdfGanttBands(ctx: ScriptContext, underlayId: string, options?: SuggestPdfGanttBandsOptions): PdfGanttBandSuggestion {
    const helper = "documents.suggestPdfGanttBands";
    if (options !== undefined) {
      if (options === null || typeof options !== "object" || Array.isArray(options)) {
        throw new ScriptRunError(`${helper}: options must be an object ({ layers?, maxBands? }).`);
      }
      assertKnownOptions(options, SUGGEST_PDF_GANTT_BANDS_OPTIONS, helper);
      if (options.layers !== undefined) {
        if (!Array.isArray(options.layers) || options.layers.length === 0 || options.layers.some((l) => typeof l !== "string" || l.trim() === "")) {
          throw new ScriptRunError(`${helper}: layers must be a non-empty list of layer names.`);
        }
      }
      if (options.maxBands !== undefined && (typeof options.maxBands !== "number" || !Number.isInteger(options.maxBands) || options.maxBands < 1 || options.maxBands > 1000)) {
        throw new ScriptRunError(`${helper}: maxBands must be an integer between 1 and 1000.`);
      }
    }
    if (typeof underlayId !== "string" || underlayId.trim() === "") {
      throw new ScriptRunError(`${helper}: pass the linked PDF underlay id from documents.underlays.`);
    }
    return onWorking(ctx, helper, (model) => {
      try { return suggestPdfGanttBandsLayout(model.elements, model.elements[underlayId], options); }
      catch (error) { throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`); }
    });
  },
  /** Record a construction RFI, assumption, or field-verify question anchored to model elements or a plan point. */
  addQuestion(
    ctx: ScriptContext,
    spec: {
      readonly id?: string;
      readonly number?: string;
      readonly type?: "question" | "assumption" | "field_verify";
      readonly text: string;
      readonly askOf: string;
      readonly elementIds?: readonly string[];
      readonly point?: { readonly levelId: string; readonly position: { readonly x: number; readonly y: number } };
      /** Sheets, views and details the question is about ("see detail 4 on S-501"); each must exist. Not a pin: name elements or a point too. */
      readonly documentRefs?: readonly { readonly kind: "sheet" | "view" | "detail"; readonly id: string; readonly detail?: string }[];
      readonly blocksIssue?: boolean;
      readonly closeBy?: string;
    },
  ): string {
    const questionId = spec.id ?? ctx.id("q");
    ctx.edit({
      type: "add_question",
      questions: [
        {
          questionId,
          ...(spec.number ? { number: spec.number } : {}),
          ...(spec.type ? { type: spec.type } : {}),
          text: spec.text,
          askOf: spec.askOf,
          anchor: {
            ...(spec.elementIds?.length ? { elementIds: [...spec.elementIds] } : {}),
            ...(spec.point ? { point: { levelId: spec.point.levelId, position: { x: spec.point.position.x, y: spec.point.position.y } } } : {}),
            ...(spec.documentRefs?.length ? { documentRefs: spec.documentRefs.map((d) => ({ kind: d.kind, id: d.id, ...(d.detail ? { detail: d.detail } : {}) })) } : {}),
          },
          ...(spec.blocksIssue !== undefined ? { blocksIssue: spec.blocksIssue } : {}),
          ...(spec.closeBy ? { closeBy: spec.closeBy } : {}),
        },
      ],
    });
    return questionId;
  },
  /**
   * Reply to a question, here or on another branch. A question on this branch gets the reply on its thread (read
   * `question`, `question_answer` and `question_reply`). One that `branches.questions` read on another branch isn't
   * touched: the reply is kept on this branch as an answered question naming the original, and whoever asked reads it
   * with `branches.questions`. It is pinned to the question's elements that this branch has; pass `elementIds` or
   * `point` when it has none of them. Returns the id of the question that holds the reply.
   */
  replyQuestion(
    ctx: ScriptContext,
    spec: { readonly questionId: string; readonly text: string; readonly elementIds?: readonly string[]; readonly point?: { readonly levelId: string; readonly position: { readonly x: number; readonly y: number } } },
  ): string {
    const text = typeof spec?.text === "string" ? spec.text.trim() : "";
    if (!text || text.length > 2000) throw new ScriptRunError("Give a reply of 1 to 2000 characters.");
    const { questionId } = spec;
    if (onWorking(ctx, "documents.replyQuestion", (m) => questionAt(m.elements, questionId))) {
      const slice = sliceOf(ctx);
      if (slice && ![QUESTION_ANSWER_KIND, QUESTION_REPLY_KIND].every((kind) => sliceHoldsAll(slice, kind))) {
        throw new ScriptReadError('Add "question_answer" and "question_reply" to reads.kinds so the preview can number the reply.');
      }
      ctx.edit({ type: "reply_question", questionId, text });
      return questionId;
    }
    const slice = sliceOf(ctx);
    const asked = slice?.branchQuestions?.questions.find((q) => q.id === questionId);
    if (!slice || !asked) {
      throw new ScriptRunError(`No open question ${questionId} was read. For one on this branch add "question" to reads.kinds. For one on another branch set reads.branchQuestions to true, or to that branch's name.`);
    }
    const elementIds = (spec.elementIds ?? asked.elementIds).filter((id) => spec.elementIds || slice.elements[id]);
    const point = spec.point ?? (asked.point && slice.elements[asked.point.levelId] ? asked.point : undefined);
    if (elementIds.length === 0 && !point) {
      throw new ScriptRunError(`This branch has none of the elements ${asked.number} is about. Pass elementIds with something here that your reply is about, such as a level.`);
    }
    const quoted = `Re ${asked.number} on ${asked.line.name}: ${asked.text}`;
    const replyId = ctx.id("reply");
    ctx.edit({
      type: "add_question",
      questions: [{
        questionId: replyId,
        text: quoted.length > 1000 ? `${quoted.slice(0, 997)}...` : quoted,
        askOf: asked.line.name.length <= 60 ? asked.line.name : asked.line.id,
        anchor: { ...(elementIds.length ? { elementIds } : {}), ...(point ? { point } : {}) },
        externalRefs: [questionReplyRef(asked.line.id, questionId)],
      }],
    });
    ctx.edit({ type: "answer_question", questionId: replyId, answer: text });
    return replyId;
  },
  /**
   * Record document conflicts as questions: for each, what source A says, what
   * source B says, which one the model follows until it is answered, and the
   * elements it affects (the question's members). Both sources stay on the
   * question; `documents.conflictTable` prints them. A conflict whose `id` is
   * already a question is reported in `alreadyRecorded`, not written again.
   */
  recordConflicts(ctx: ScriptContext, conflicts: readonly ConflictSpec[]): { readonly recorded: readonly { readonly questionId: string; readonly number: string; readonly about: string }[]; readonly alreadyRecorded: readonly string[] } {
    if (conflicts.length > 200) throw new ScriptRunError(`documents.recordConflicts takes up to 200 conflicts at a time; ${conflicts.length} were given.`);
    const existing = new Set<string>();
    const seen = new Set<string>();
    requireConflictQuestions(ctx);
    const elements = onWorking(ctx, "documents.recordConflicts", (m) => m.elements);
    const questions: Record<string, unknown>[] = [];
    const fresh: { questionId: string; about: string }[] = [];
    for (const c of conflicts) {
      const questionId = c.id?.trim() ?? ctx.id("q");
      if (seen.has(questionId)) throw new ScriptRunError("Repeated conflict id in this batch: " + questionId);
      seen.add(questionId);
      if (c.elementIds.length === 0) throw new ScriptRunError(`Name the elements the conflict "${c.about}" affects (elementIds); a conflict pinned to nothing can't be found from the model.`);
      let text: string, externalRefs: { provider: string; ref: string }[];
      try { text = conflictQuestionText(c); externalRefs = conflictRefs(c); }
      catch (error) { throw new ScriptRunError(error instanceof Error ? error.message : String(error)); }
      const prior = elements[questionId];
      if (prior) {
        // Match the kernel's trimmed IDs and first-occurrence order in anchorFrom.
        const members = [...new Set(c.elementIds.map(id => id.trim()))];
        const row = prior.kind === "question" && !("deleted" in prior && prior.deleted) ? conflictOf(prior) : null;
        if (!row || row.about !== c.about.trim() || row.askOf !== c.askOf.trim() ||
          (c.number !== undefined && row.number !== c.number.trim()) || row.follows !== (c.follows ?? null) ||
          row.a.source !== c.a.source.trim() || row.a.says !== c.a.says.trim() ||
          row.b.source !== c.b.source.trim() || row.b.says !== c.b.says.trim() ||
          row.elementIds.length !== members.length || row.elementIds.some((id, i) => id !== members[i])) {
          throw new ScriptRunError("Id " + questionId + " is already in use for a different record. Review it or use a new conflict id.");
        }
        existing.add(questionId);
        continue;
      }
      questions.push({ questionId, type: "question", ...(c.number !== undefined ? { number: c.number } : {}), text, askOf: c.askOf, anchor: { elementIds: [...c.elementIds] }, externalRefs });
      fresh.push({ questionId, about: c.about.trim() });
    }
    if (questions.length > 0) ctx.edit({ type: "add_question", questions });
    const recorded = onWorking(ctx, "documents.recordConflicts", (m) => fresh.map((f) => {
      const q = m.elements[f.questionId];
      if (q?.kind !== "question") throw new ScriptRunError(`The recorded conflict ${f.questionId} is missing from the working model.`);
      return { ...f, number: q.number };
    }));
    return { recorded, alreadyRecorded: [...existing] };
  },
  /** Every document conflict recorded with `documents.recordConflicts`, as rows and as a plain-text table. */
  conflictTable(ctx: ScriptContext): ConflictTable {
    requireConflictQuestions(ctx);
    return onWorking(ctx, "documents.conflictTable", (m) => conflictTable(m));
  },
  /** Record a vendor submittal package offered for specific model elements and specification/requirement references. */
  addSubmittal(
    ctx: ScriptContext,
    spec: {
      readonly id?: string;
      readonly title: string;
      readonly revision?: string;
      readonly elementIds?: readonly string[];
      /** Element or part type ids the submittal is offered for. */
      readonly typeIds?: readonly string[];
      readonly requirementRefs?: readonly string[];
      /** Each item may say what it is offered for; absent, the submittal's own elements, types and requirements. */
      readonly items: readonly { readonly id: string; readonly label: string; readonly offeredFor?: SubmittalBasisSpec; readonly externalRefs?: readonly { readonly provider: string; readonly ref: string }[] }[];
    },
  ): string {
    const submittalId = spec.id ?? ctx.id("sub");
    ctx.edit({
      type: "add_submittal",
      submittalId,
      title: spec.title,
      ...(spec.revision ? { revision: spec.revision } : {}),
      offeredFor: {
        ...(spec.elementIds?.length ? { elementIds: [...spec.elementIds] } : {}),
        ...(spec.typeIds?.length ? { typeIds: [...spec.typeIds] } : {}),
        ...(spec.requirementRefs?.length ? { requirementRefs: [...spec.requirementRefs] } : {}),
      },
      items: spec.items.map((item) => ({
        id: item.id,
        label: item.label,
        ...(item.offeredFor ? { offeredFor: basisCommand(item.offeredFor) } : {}),
        ...(item.externalRefs?.length ? { externalRefs: item.externalRefs.map((r) => ({ provider: r.provider, ref: r.ref })) } : {}),
      })),
    });
    return submittalId;
  },
  /**
   * Which products and requirements have a submittal (#2303). `scope` says what should be submitted: type ids, single
   * elements, part categories, classes, requirement keys, or any mix. Covered means named by a current submittal or
   * item, whatever its review says; the states are listed beside it, and an approved substitution reads
   * `covered: "divergence"`. Pass `longLeadOver: { weeks }` to link stored bill-of-materials lead times
   * (`parts.setLeadTime`) so `longLeadWithoutSubmittal` and `longLeadOpen` highlight long-lead products that still
   * lack a submittal or approval. Also lists items naming nothing in the model or nothing in scope, items still
   * pending, and items sent back on one revision that no later revision has (a revision supersedes the earlier record
   * through a `supersedes` link). Reads only; it never sets a review state. Needs `reads: { all: true }`.
   */
  submittalCoverage(ctx: ScriptContext, spec: SubmittalCoverageInput): SubmittalCoverage {
    const helper = "documents.submittalCoverage";
    if (typeof spec !== "object" || spec === null || Array.isArray(spec)) throw new ScriptRunError(`${helper} takes an options object.`);
    assertKnownOptions(spec, COVERAGE_OPTIONS, helper);
    if (typeof spec.scope !== "object" || spec.scope === null || Array.isArray(spec.scope)) throw new ScriptRunError(`${helper} takes { scope: { typeIds, elementIds, categories, classes, requirementRefs }, longLeadOver? }.`);
    assertKnownOptions(spec.scope, COVERAGE_SCOPE_OPTIONS, `${helper} scope`);
    const longLeadOverWeeks = coverageLongLeadWeeks(helper, spec.longLeadOver);
    const opts: SubmittalCoverageOptions = longLeadOverWeeks !== undefined ? { longLeadOverWeeks } : {};
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return submittalCoverage(model.elements, spec.scope, opts);
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
  /**
   * Create a live submittal coverage schedule view (#2303): one row per in-scope placed product type, printing its
   * count, coverage status (`SUBMITTED, APPROVED`, `SUBMITTED, OPEN`, `NOT SUBMITTED`, `APPROVED SUBSTITUTION`), and
   * current submittals and review states directly from the live model. With `longLeadOver: { weeks }`, adds stored
   * lead time and flags `LONG LEAD — NO SUBMITTAL` and `LONG LEAD — OPEN` so procurement risks stand out on sheets.
   * Returns the view id.
   */
  submittalCoverageSchedule(ctx: ScriptContext, input: SubmittalCoverageScheduleInput = {}): string {
    const helper = "documents.submittalCoverageSchedule";
    if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ScriptRunError(`${helper} takes an options object.`);
    assertKnownOptions(input, COVERAGE_SCHEDULE_OPTIONS, helper);
    const longLeadOverWeeks = coverageLongLeadWeeks(helper, input.longLeadOver);
    const checkList = (name: string, value: unknown): readonly string[] | undefined => {
      if (value === undefined) return undefined;
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) throw new ScriptRunError(`${helper}: ${name} must be a list of strings.`);
      return value as readonly string[];
    };
    const typeIds = checkList("typeIds", input.typeIds);
    const categories = checkList("categories", input.categories) as readonly PartCategory[] | undefined;
    const classes = checkList("classes", input.classes);
    const families = checkList("families", input.families);
    if (input.name !== undefined && (typeof input.name !== "string" || input.name.trim() === "")) {
      throw new ScriptRunError(`${helper}: name must be non-empty text.`);
    }
    if (input.id !== undefined && (typeof input.id !== "string" || input.id.trim() === "")) {
      throw new ScriptRunError(`${helper}: id must be non-empty text.`);
    }
    const opts: SubmittalCoverageScheduleOptions = {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(typeIds !== undefined ? { typeIds } : {}),
      ...(categories !== undefined ? { categories } : {}),
      ...(classes !== undefined ? { classes } : {}),
      ...(families !== undefined ? { families } : {}),
      ...(longLeadOverWeeks !== undefined ? { longLeadOverWeeks } : {}),
    };
    const definition = onWorking(ctx, helper, () => {
      try {
        return submittalCoverageScheduleDefinition(opts);
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    const viewId = input.id ?? ctx.id("submittal-coverage");
    ctx.edit({ type: "create_view", viewId, name: definition.name, viewType: "schedule", props: { scheduleV2: definition } });
    return viewId;
  },
  /**
   * One supplier submittal's bill lines against the selected parts and types, and each line's stated catalog variant
   * against its design need (#2346). Each line names model parts, a type or both, the catalog variant the author says
   * it is (never inferred), a quantity and an optional need (`{ metric, atLeast, atMost }`). The selection defaults to
   * what the submittal record is offered for. Per line: `matches_selection` or `not_in_selection`, and the rating at
   * the design `condition` from the pinned `catalog`: `meets`, `does_not_meet`, `outside_tested_range`, `no_rating`
   * or `not_checked`. Selected parts and types no line names are listed as `selection_not_in_bill`, and a cover that
   * disagrees with the bill is listed with both values and no winner. Reads only; it never sets a review state or
   * approves the submittal. Needs `reads: { all: true }`.
   */
  submittalLineReview(ctx: ScriptContext, spec: SubmittalLineReviewInput): SubmittalLineReview {
    const helper = "documents.submittalLineReview";
    if (typeof spec !== "object" || spec === null || Array.isArray(spec)) throw new ScriptRunError(`${helper} takes an options object.`);
    assertKnownOptions(spec, LINE_REVIEW_OPTIONS, helper);
    if (!Array.isArray(spec.lines)) throw new ScriptRunError(`${helper} takes lines: [{ id, partIds, typeId, variantId, quantity, need }].`);
    for (const line of spec.lines) {
      if (typeof line !== "object" || line === null || Array.isArray(line)) throw new ScriptRunError(`${helper}: each line is an object.`);
      assertKnownOptions(line, LINE_OPTIONS, `${helper} line`);
    }
    validatePagePins(spec.pages, helper);
    const input = structuredClone(spec);
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return submittalLineReview(model.elements, input);
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
  /**
   * Two revisions of one supplier submittal, line by line (#2346). `previous` and `current` each give a submittalId,
   * the bill lines (as documents.submittalLineReview takes them), an optional cover and optional documents with their
   * validity dates (`{ id, label, validFrom, validUntil }`, YYYY-MM-DD). The two are one record read twice (each side
   * then gives its `revision` label) or a later record that supersedes the earlier one through a `supersedes` link.
   * Both bills are read against one selection (what the current record is offered for, unless given), one pinned
   * catalog and one design condition. Lines match by id: `added`, `removed`, `changed` (with each field that differs)
   * or `unchanged`, each with its standing before and after and an `effect` (`improves`, `worsens`, `mixed`,
   * `neutral`). Also lists selected parts and types `nowBilled` and `noLongerBilled`, and each document's status at
   * `reviewDate`: `valid`, `expired`, `not_yet_valid` or `no_dates`. Reads only; it never sets a review state or
   * approves a revision. Needs `reads: { all: true }`.
   */
  compareSubmittalRevisions(ctx: ScriptContext, spec: SubmittalRevisionCompareInput): SubmittalRevisionComparison {
    const helper = "documents.compareSubmittalRevisions";
    if (typeof spec !== "object" || spec === null || Array.isArray(spec)) throw new ScriptRunError(`${helper} takes an options object.`);
    assertKnownOptions(spec, REVISION_COMPARE_OPTIONS, helper);
    for (const which of ["previous", "current"] as const) {
      const side: unknown = spec[which];
      if (typeof side !== "object" || side === null || Array.isArray(side)) throw new ScriptRunError(`${helper} takes ${which}: { submittalId, revision, lines, cover, documents }.`);
      assertKnownOptions(side, REVISION_SIDE_OPTIONS, `${helper} ${which}`);
      const { lines, documents, pages } = side as SubmittalRevisionCompareInput["previous"];
      if (!Array.isArray(lines)) throw new ScriptRunError(`${helper}: ${which}.lines is a list of bill lines.`);
      for (const line of lines) {
        if (typeof line !== "object" || line === null || Array.isArray(line)) throw new ScriptRunError(`${helper}: each ${which} line is an object.`);
        assertKnownOptions(line, LINE_OPTIONS, `${helper} ${which} line`);
      }
      if (documents !== undefined) {
        if (!Array.isArray(documents)) throw new ScriptRunError(`${helper}: ${which}.documents is a list.`);
        for (const doc of documents) {
          if (typeof doc !== "object" || doc === null || Array.isArray(doc)) throw new ScriptRunError(`${helper}: each ${which} document is an object.`);
          assertKnownOptions(doc, REVISION_DOCUMENT_OPTIONS, `${helper} ${which} document`);
        }
      }
      validatePagePins(pages, `${helper} ${which}`);
    }
    const input = structuredClone(spec);
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return compareSubmittalRevisions(model.elements, input);
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
  /**
   * Draft a brand-neutral specification from selected model elements and/or part/element types (#2346).
   * Reads model-stored performance parameters, envelope dimensions, service connections/ports, classifications
   * and referenced project requirements. Strips proprietary/brand identifiers (`manufacturer`, `model`,
   * `modelNumber`, `catalogNumber`, `vendor`, `sku`, `cutSheetUrl`, `brand`) into `strippedFields` without
   * leaking them into the neutral requirement lines or `neutralText`. Preserves source provenance
   * (`type`, `instance`, `requirement_record`, `explicit`, `unstated`), a separate `basisOfDesign` trace
   * (ids, revision, content digest), and explicit `gaps` for unstated fields. Reads only. Needs `reads: { all: true }`.
   */
  specDraft(ctx: ScriptContext, spec: BrandNeutralSpecDraftInput): BrandNeutralSpecDraft {
    const helper = "documents.specDraft";
    if (typeof spec !== "object" || spec === null || Array.isArray(spec)) throw new ScriptRunError(`${helper} takes an options object.`);
    assertKnownOptions(spec, SPEC_DRAFT_OPTIONS, helper);
    validateSpecDraftNestedOptions(spec, helper);
    const input = structuredClone(spec);
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return draftBrandNeutralSpec(model.elements, {
          ...input,
          revision: input.revision ?? Number(model.revision),
        });
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
  /**
   * Check a proposed substitute against a brand-neutral specification draft (or directly against selected model
   * elements/types) using strict directional comparison (`min`, `max`, `exact`, `tolerance`, `enum`, `connection`)
   * and physical unit conversion (#2346). Classifies each requirement as `meets`, `exceeds`, `shortfall`,
   * `incompatible`, or `unverified` (omitted values, unstated requirements or incompatible units never guess
   * equivalence). Returns an overall status (`equivalent`, `shortfalls`, `unverified`, `incompatible`) plus a
   * read-only `divergenceDraft` summary for human review (never auto-approves or modifies the model).
   * Needs `reads: { all: true }` when deriving from model elements/types.
   */
  checkSubstitution(ctx: ScriptContext, spec: SubstitutionCheckInput): SubstitutionCheckResult {
    const helper = "documents.checkSubstitution";
    if (typeof spec !== "object" || spec === null || Array.isArray(spec)) throw new ScriptRunError(`${helper} takes an options object.`);
    assertKnownOptions(spec, SUBSTITUTION_CHECK_OPTIONS, helper);
    validateSpecDraftNestedOptions(spec, helper);
    if (typeof spec.proposed !== "object" || spec.proposed === null || Array.isArray(spec.proposed)) {
      throw new ScriptRunError(`${helper} takes proposed: { label, values, connections, ... }.`);
    }
    assertKnownOptions(spec.proposed, PROPOSED_SUBSTITUTE_OPTIONS, `${helper} proposed`);
    if (spec.proposed.connections !== undefined) {
      if (!Array.isArray(spec.proposed.connections)) throw new ScriptRunError(`${helper}: proposed.connections must be a list.`);
      for (let i = 0; i < spec.proposed.connections.length; i++) {
        const c: unknown = spec.proposed.connections[i];
        if (typeof c !== "object" || c === null || Array.isArray(c)) throw new ScriptRunError(`${helper}: proposed.connections[${i}] must be an object.`);
        assertKnownOptions(c, PROPOSED_CONNECTION_OPTIONS, `${helper} proposed.connections[${i}]`);
      }
    }
    const input = structuredClone(spec);
    const needsModel = input.specDraft === undefined || (input.elementIds?.length ?? 0) > 0 || (input.typeIds?.length ?? 0) > 0;
    const runCheck = (model: Parameters<Parameters<typeof onWorking>[2]>[0]) => {
      try {
        return checkSubstitution(model.elements, {
          ...input,
          revision: input.revision ?? Number(model.revision),
        });
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    return needsModel ? onCompleteWorking(ctx, helper, runCheck) : onWorking(ctx, helper, runCheck);
  },
  /** Record an approved product / cut-sheet divergence from the contract design basis (never infers responsibility). */
  recordDivergence(
    ctx: ScriptContext,
    spec: {
      readonly id?: string;
      readonly elementIds?: readonly string[];
      readonly requirementRefs?: readonly string[];
      readonly approvedProduct: { readonly label: string; readonly submittalId?: string; readonly itemId?: string };
      readonly notes: string;
      readonly responsibleParty?: { readonly label: string; readonly ref?: string };
      readonly responsibilityNote?: string;
    },
  ): string {
    const divergenceId = spec.id ?? ctx.id("div");
    ctx.edit({
      type: "record_divergence",
      divergenceId,
      designBasis: {
        ...(spec.elementIds?.length ? { elementIds: [...spec.elementIds] } : {}),
        ...(spec.requirementRefs?.length ? { requirementRefs: [...spec.requirementRefs] } : {}),
      },
      approvedProduct: {
        label: spec.approvedProduct.label,
        ...(spec.approvedProduct.submittalId ? { submittalId: spec.approvedProduct.submittalId } : {}),
        ...(spec.approvedProduct.itemId ? { itemId: spec.approvedProduct.itemId } : {}),
      },
      notes: spec.notes,
      ...(spec.responsibleParty ? { responsibleParty: spec.responsibleParty } : {}),
      ...(spec.responsibilityNote ? { responsibilityNote: spec.responsibilityNote } : {}),
    });
    return divergenceId;
  },
  /**
   * Trace every drawing sheet, RFI/question, vendor submittal, approved divergence, and Storybook determination linked to
   * `elementIds`, and the findings about them (#2261): each with its standing on this copy, who decided, when and why, and
   * the questions and determinations it links to (as `checks.findingLedger` gives them). Decisions on clashes are listed
   * always; `{ clashes: true }` also runs the clash check near the elements so open clashes join. On a partial slice the
   * findings are empty and `findingsNotRead` says why.
   */
  coordinationTrace(ctx: ScriptContext, elementIds: readonly string[], options?: CoordinationTraceOptions): ElementCoordinationTrace & ReturnType<typeof traceFindings> {
    const findings = traceFindings(runClashCheck, ctx, elementIds, options, "documents.coordinationTrace");
    const trace = onWorking(ctx, "documents.coordinationTrace", (model) => elementCoordinationTrace(model, elementIds));
    return { ...trace, ...findings };
  },
  /**
   * Everything one question or determination reached (#2261): "what else did that decision touch?" The elements it and
   * the records linked to it point at, every finding whose decision cites it (or that it links to), the determinations
   * answering a question (or the questions a determination answers), and the sheets showing those elements. Name a
   * question by its id or its number. One hop, never a chain. Needs the whole model (`reads: { all: true }`).
   */
  decisionReach(ctx: ScriptContext, spec: DecisionReachSpec): DecisionReach {
    return readDecisionReach(ctx, spec);
  },
  /**
   * Compare a baseline design snapshot against an as-built snapshot (#2261): classifies every changed element into
   * `moved` (planar/vertical/3D displacement in mm), `resized` (before/after dimension summary), `retyped` (before/after
   * type names), `added`, and `removed`, and joins all linked questions/field-verify notes, divergences, finding ledger
   * decisions, and determinations. Any changed element without a linked recorded reason explicitly reports
   * `hasRecordedReason: false` and `reasonSummary: "no recorded reason"`. Works across host saved versions or frozen
   * gates (`reads.asBuiltDifferences`), in-script edits (`{ compareEdits: true }`), or explicit snapshots (`{ baseline }`).
   */
  asBuiltDifferences(ctx: ScriptContext, spec?: AsBuiltDifferencesSpec): AsBuiltDifferencesResult {
    return asBuiltDifferencesRead(ctx, spec);
  },
  /**
   * Live status-filterable feedback log schedule (#2261): reads all questions/RFIs, finding/clash decisions, Storybook
   * determinations, and divergences filtered by `statuses`, `kinds`, and/or `elementIds`, and builds (or places onto
   * `sheet`) a live `kernel.feedback_log` calculation block that updates automatically whenever any record changes.
   */
  feedbackLogSchedule(ctx: ScriptContext, spec?: FeedbackLogScheduleSpec): FeedbackLogScheduleResult {
    return feedbackLogScheduleRead(ctx, spec);
  },
  /** Find every drawing sheet that draws any of `elementIds`: a placed view that would print it (level, view range, crop or cut, groups, phase, hidden categories), a detail that links it, or the sheet itself. */
  sheetsForElements(ctx: ScriptContext, elementIds: readonly string[]) {
    return onWorking(ctx, "documents.sheetsForElements", (model) => sheetsShowingElements(model, elementIds));
  },
  /** Reverse lookup for a drawing sheet: list every RFI, submittal, divergence, and Storybook decision anchored to elements on `sheetId`. */
  coordinationForSheet(ctx: ScriptContext, sheetId: string) {
    return onWorking(ctx, "documents.coordinationForSheet", (model) => coordinationRecordsForSheet(model, sheetId));
  },
  /** Check which RFIs, submittals, or divergences would be edited or orphaned if `touchedIds` are modified or `removedIds` deleted. */
  coordinationImpacts(ctx: ScriptContext, touchedIds: readonly string[], removedIds?: readonly string[]) {
    return onWorking(ctx, "documents.coordinationImpacts", (model) => coordinationImpactsFor(model, touchedIds, removedIds ?? []));
  },
  /** Unified chronological Storybook across determinations, RFIs, submittals, divergences, 4D stages, PE-issued deliverables, and optional host Change Orders — with fail-closed party-scoped private note filtering. */
  unifiedStorybook(ctx: ScriptContext, options?: UnifiedStorybookOptions): UnifiedStorybookResult {
    return onWorking(ctx, "documents.unifiedStorybook", (model) => unifiedStorybook(model, options));
  },
  /** Add or remove a typed cross-record link on any model record (`determination`, `question`, `submittal`, `divergence`, `construction_stage`, `issued_artifact`). Enforces the commercial firewall. */
  linkRecords(ctx: ScriptContext, recordId: string, link: RecordLink, options?: { readonly remove?: boolean }): string {
    ctx.edit({ type: "link_records", recordId, link, ...(options?.remove ? { remove: true } : {}) });
    return recordId;
  },
  /** Update `publicNote` and/or a party-scoped `privateNote` (`{ partyId, text }`) on any governed record kind. */
  setNotes(
    ctx: ScriptContext,
    recordId: string,
    notes: {
      readonly publicNote?: string | null;
      readonly privateNote?: { readonly partyId: string; readonly text: string | null; readonly updatedBy?: string; readonly updatedAt?: string };
    },
  ): string {
    ctx.edit({
      type: "set_record_notes",
      recordId,
      ...(notes.publicNote !== undefined ? { publicNote: notes.publicNote } : {}),
      ...(notes.privateNote !== undefined ? { privateNote: notes.privateNote } : {}),
    });
    return recordId;
  },
  /** Attach or remove a digest-pinned `DocumentEvidenceAnchor` (PDF page/crop, image region, or workbook cell range) on any governed record kind. */
  attachEvidence(ctx: ScriptContext, recordId: string, evidence: DocumentEvidenceAnchor, options?: { readonly remove?: boolean }): string {
    ctx.edit({ type: "attach_record_evidence", recordId, evidence, ...(options?.remove ? { remove: true } : {}) });
    return recordId;
  },
  /** Prepare public portable JSON from saved question and evidence pins. Saves and sends nothing. */
  prepareQuestionExchange(ctx: ScriptContext, choice: QuestionExchangeSelection): QuestionExchangePacket {
    const slice = sliceOf(ctx);
    if (!slice) throw new ScriptRunError("Read the saved question and its selected subject before preparing an exchange.");
    return prepareQuestionExchangePacket(sliceAsModel(slice), choice);
  },
  /**
   * What a BCF 3.0 file of these questions would hold, topic by topic, without writing it: title, type, status,
   * who asked and is asked, answers and replies as comments oldest first, subject elements (and any the model no
   * longer has), the camera of the first saved 3D view the question names, and how many private notes are left
   * out. Write the file with documents.exportModel(ctx, { format: "bcf", questions }). Omit questions for every
   * question; an empty list is refused. Read all: a partial read can't tell a deleted subject from an unread one, and is refused when a question names one it didn't read.
   */
  bcfTopics(ctx: ScriptContext, opts: { readonly questions?: readonly string[] } = {}): readonly BcfTopicPlan[] {
    assertKnownOptions(opts, BCF_TOPIC_OPTIONS, "documents.bcfTopics");
    return readBcfTopics(ctx, opts.questions, "documents.bcfTopics");
  },
  /**
   * What a BCF 3.0 file of these check findings would hold, one topic per finding, without writing it (#2273): title
   * (the finding's message), type ("Clash", "Clearance" or "Issue"), priority (its severity), the rule as a label,
   * the elements the model still has (and any it doesn't), linked-model elements by their own GlobalIds, and the
   * viewpoint: orthographic from the south-east at a 3 m box around the clash point, or at the box around its
   * elements when the check gave no point. Pass findings from checks.clashes (1 to 500). The topic GUID is made from
   * the finding id, so sending the same finding again updates the same topic. Write the file with
   * documents.exportModel(ctx, { format: "bcf", findings }). Reads the whole model.
   */
  bcfFindingTopics(ctx: ScriptContext, findings: readonly BcfFindingLike[]): readonly BcfFindingTopicPlan[] {
    return readBcfFindingTopics(ctx, findings, "documents.bcfFindingTopics");
  },
  /**
   * A metrics package (#2298): the agreed metric set computed on the saved revision this script opened. Each metric
   * names a read (`quantity.total`, `elements.count`, `questions.count`, `analysis.value`) and its options; each value
   * comes back with its unit, source and state, `not_available` with the reason when the model can't give it, never
   * filled in. The package carries the model id, revision, the set's digest and sha512 digests over the result. Write
   * it as JSON with documents.exportModel(ctx, { format: "metrics-json", metrics: set }). Needs reads: { all: true } and
   * no staged edits.
   */
  metricsPackage: metricsPackageRead,
  /**
   * A metrics milestone series across saved versions (#2298): evaluates the agreed metric set across ordered
   * milestones (`reads: { metricsSeries: { set, milestones } }`) or compares intact packages directly
   * (`{ packages }`), with consecutive deltas (never gap-filled) and a canonical sha512 digest. Write it as JSON
   * with `documents.exportModel(ctx, { format: "metrics-series-json", series })`.
   */
  metricsSeries: metricsSeriesRead,
  /**
   * Verify a formally signed metrics package or milestone series against its `#2294` ML-DSA-87 (or interim
   * `es384+ml-dsa-87`) report manifest and signature envelope. Scripts never hold keys and never sign; only
   * people sign on the host.
   */
  verifySignedMetricsPackage: verifySignedMetricsPackageRead,
  /**
   * Generate a strictly local, read-only anonymised model fact sheet (#2299, first slice).
   */
  anonymisedFacts: anonymisedFactsRead,
  /**
   * What a BCF 3.0 file would do to this model, topic by topic, without changing it (#2273). `file` is the file's
   * bytes, its base64, or a `data:` URI with base64 (at most 8 MB). Each topic maps to an existing question by its
   * GUID (the one an earlier import stored, or the one documents.exportModel's bcf file gave it) or becomes a new
   * question; its IFC GlobalIds are matched to elements by the rules the IFC export uses, and the ones this model
   * doesn't have are named (`unmatchedGlobalIds`). A comment already in the question's thread is named, not repeated.
   * A status the file changed is reported in `differences`, never applied. Entries the file can't give (a damaged
   * XML file, an unsafe path, a bad GUID or date) are listed in `problems`. Read all. `projectId`: the project id the
   * exports used (default: the model id). Apply it with documents.applyBcfImport.
   */
  previewBcfImport(ctx: ScriptContext, file: Uint8Array | string, opts: { readonly projectId?: string } = {}): BcfImportPlan {
    assertKnownOptions(opts, BCF_IMPORT_PREVIEW_OPTIONS, "documents.previewBcfImport");
    return previewBcfImportIn(ctx, file, opts, "documents.previewBcfImport");
  },
  /**
   * Queues what documents.previewBcfImport shows, as ordinary edits for the person to approve: a new question per
   * topic to create (on its matched elements, keeping the topic GUID so the next import finds it, with the GlobalIds
   * not in this model written into its text) and a reply per new comment. A matched question's text, status and
   * subjects are never changed. `topics` limits it to some topic GUIDs (an empty list is refused, an unknown one too).
   */
  applyBcfImport(ctx: ScriptContext, file: Uint8Array | string, opts: { readonly projectId?: string; readonly topics?: readonly string[] } = {}): BcfImportApplied {
    assertKnownOptions(opts, BCF_IMPORT_APPLY_OPTIONS, "documents.applyBcfImport");
    return applyBcfImportIn(ctx, file, opts, "documents.applyBcfImport");
  },
  /** Draft a portable answer from a verified packet, without reading or editing a model. */
  prepareQuestionExchangeResponse(packet: unknown, claimedResponder: string, message: string): QuestionExchangeResponse {
    return prepareQuestionExchangeResponse(packet, claimedResponder, message);
  },
  /** Preview a native thread reply. A portable response never answers or closes the question. */
  attachQuestionExchangeResponse(ctx: ScriptContext, exchange: QuestionExchangeReplyInput): "queued" | "duplicate" {
    // Answers and replies share the sequence that assigns a native thread record its ID.
    const slice = sliceOf(ctx);
    if (!slice || !sliceHoldsAll(slice, QUESTION_ANSWER_KIND) || !sliceHoldsAll(slice, QUESTION_REPLY_KIND)) {
      throw new ScriptReadError('Add "question_answer" and "question_reply" to reads.kinds so the preview can number the reply and detect duplicates.');
    }
    const checked = onWorking(ctx, "documents.attachQuestionExchangeResponse", (model) => reviewQuestionExchangeReply(model, exchange));
    if (checked.status === "duplicate") return "duplicate";
    ctx.edit({ type: "reply_question", questionId: exchange.packet.question.id, text: checked.text, exchange });
    return "queued";
  },
  /** Record a PE-sealed formal deliverable (`drawing_set`, `calculation`, or `engineering_report`) with automatic incremental `Reliance` snapshot. Engineers sign issued deliverables only, never raw live models. */
  recordIssuedArtifact(
    ctx: ScriptContext,
    spec: {
      readonly id?: string;
      readonly artifactType: IssuedArtifactType;
      readonly title: string;
      readonly issueNumber: string;
      readonly lineageId?: string;
      readonly revision?: number;
      readonly contentDigest: string;
      readonly sealedBy: string;
      readonly licenceRef?: string;
      readonly sealedAt?: string;
      readonly discipline?: string;
      readonly sheetIds?: readonly string[];
      readonly elementIds?: readonly string[];
      readonly publicNote?: string;
      readonly privateNotes?: readonly PartyPrivateNote[];
      readonly links?: readonly RecordLink[];
      readonly evidence?: readonly DocumentEvidenceAnchor[];
    },
  ): string {
    const artifactId = spec.id ?? ctx.id("issued");
    const modelRev = onWorking(ctx, "documents.recordIssuedArtifact", (m) => m.revision);
    ctx.edit({
      type: "record_issued_artifact",
      artifactId,
      artifact: {
        artifactType: spec.artifactType,
        title: spec.title,
        issueNumber: spec.issueNumber,
        lineageId: spec.lineageId ?? "main",
        revision: spec.revision ?? modelRev,
        contentDigest: spec.contentDigest,
        sealedBy: spec.sealedBy,
        ...(spec.licenceRef ? { licenceRef: spec.licenceRef } : {}),
        sealedAt: spec.sealedAt ?? new Date().toISOString(),
        ...(spec.discipline ? { discipline: spec.discipline } : {}),
        ...(spec.sheetIds && spec.sheetIds.length > 0 ? { sheetIds: [...spec.sheetIds] } : {}),
        ...(spec.elementIds && spec.elementIds.length > 0 ? { elementIds: [...spec.elementIds] } : {}),
        ...(spec.publicNote ? { publicNote: spec.publicNote } : {}),
        ...(spec.privateNotes && spec.privateNotes.length > 0 ? { privateNotes: [...spec.privateNotes] } : {}),
        ...(spec.links && spec.links.length > 0 ? { links: [...spec.links] } : {}),
        ...(spec.evidence && spec.evidence.length > 0 ? { evidence: [...spec.evidence] } : {}),
      },
    });
    return artifactId;
  },
  /** Check incremental temporal validity (`Reliance`) on any governed record: returns `holds` or `may_not_hold` with exact changed elements or Code-of-Record shifts. */
  recordValidity(ctx: ScriptContext, recordId: string): Validity | null {
    return onWorking(ctx, "documents.recordValidity", (model) => recordValidityOf(model, recordId));
  },
  /** Stages a Storybook opening review using the normal model approval path. Does not cut or resize the opening. */
  recordOpeningReview(ctx: ScriptContext, spec: OpeningReviewSpec): string {
    const { id: requestedId, kernelSpec } = prepareOpeningReviewPlan(spec);
    const id = requestedId ?? ctx.id("opening-review");
    const command = onWorking(ctx, "documents.recordOpeningReview", (model) => planPreparedOpeningReview(model, id, kernelSpec));
    ctx.edit(command);
    return id;
  },
  /** Reads accepted, still-current reviews from the input snapshot. Unapplied script edits never become schedule rows. */
  reviewedOpenings(ctx: ScriptContext, activeDrawingIds?: readonly string[]): OpeningReviewSchedule {
    const slice = sliceOf(ctx);
    if (!slice || (!slice.complete && !slice.reads.kinds?.includes("determination"))) {
      throw new ScriptRunError('Read the "determination" kind to check competing opening reviews.');
    }
    return openingReviewSchedule(sliceAsModel(slice), activeDrawingIds);
  },
  /** Read an explicitly selected saved clarification round without opening files or making a decision. */
  reviewClarificationEvidence(ctx: ScriptContext, spec: ClarificationEvidenceReviewSpec): ClarificationEvidenceReview {
    const slice = sliceOf(ctx);
    if (!slice) throw new ScriptRunError("Open the saved question and its selected decisions before reviewing evidence.");
    return clarificationEvidenceReview(sliceAsModel(slice), spec);
  },
  /**
   * List every document anchor one record cites, in record order, each beside the value it supports
   * (`key = value unit`), with its digest and the place in words (`Page 2`, `Clearances!B3`). Sources that disagree
   * stay on separate rows. Reads the script's model as it is now, so a decision recorded earlier in the same run is
   * listed. Opens no file and checks no bytes. Refuses an unknown or deleted id and an element that is not a record.
   */
  recordEvidence(ctx: ScriptContext, recordId: string): RecordEvidenceList {
    if (typeof recordId !== "string" || !recordId.trim()) throw new ScriptRunError('Name the record: documents.recordEvidence(ctx, "det-g019-clearance").');
    return onWorking(ctx, "documents.recordEvidence", (model) => {
      const slice = sliceOf(ctx);
      if (!Object.hasOwn(model.elements, recordId) && slice && (!slice.complete || slice.areaOnly)) {
        throw new ScriptRunError(`No record "${recordId}" in what this script reads. Check the id, or add its kind (such as "determination") to reads.kinds.`);
      }
      try {
        return recordEvidenceRows(model, recordId);
      } catch (err) {
        throw new ScriptRunError(err instanceof Error ? err.message : String(err));
      }
    });
  },
  /** Stamp a reusable Firm Decision Library template (`DecisionTemplateItem`) into this project's Storybook, pinning `libraryTemplateRef` and keeping firm-private QA checklists scoped to `firmPartyId`. A template about a space, zone or element needs `subject`: what it is about, or `{ kind: "model" }`. */
  applyDecisionTemplate(
    ctx: ScriptContext,
    template: DecisionTemplateItem,
    spec: {
      readonly id?: string;
      readonly subject?: { readonly kind: "model" | "space" | "zone" | "element"; readonly id?: string };
      readonly value?: string | number | boolean;
      readonly decidedBy: string;
      readonly decidedAt?: string;
      readonly firmPartyId?: string;
      readonly publicNote?: string;
      readonly links?: readonly RecordLink[];
      readonly evidence?: readonly DocumentEvidenceAnchor[];
    },
  ): string {
    const determinationId = spec.id ?? ctx.id("det");
    const subject = spec.subject ?? { kind: template.subjectKind ?? "model" };
    // An unknown kind is refused by the command, which lists the ones there are.
    if (["space", "zone", "element"].includes(subject.kind) && (typeof subject.id !== "string" || !subject.id.trim())) {
      throw new ScriptRunError(`documents.applyDecisionTemplate: subject with kind "${subject.kind}" requires a non-empty string id. Pass subject: { kind: "${subject.kind}", id: "..." }, or { kind: "model" } to record it for the whole model.`);
    }
    const privateNotes: PartyPrivateNote[] =
      template.firmPrivateNote && spec.firmPartyId
        ? [{ partyId: spec.firmPartyId, text: template.firmPrivateNote, updatedBy: spec.decidedBy, updatedAt: spec.decidedAt }]
        : [];
    ctx.edit({
      type: "record_determination",
      determinationId,
      subject,
      key: template.key,
      title: template.name,
      value: spec.value ?? template.defaultValue,
      ...(template.unit ? { unit: template.unit } : {}),
      reasoning: template.reasoning,
      ...(spec.publicNote ?? template.publicNote ? { publicNote: spec.publicNote ?? template.publicNote } : {}),
      ...(privateNotes.length > 0 ? { privateNotes } : {}),
      ...(spec.links && spec.links.length > 0 ? { links: [...spec.links] } : {}),
      ...(spec.evidence && spec.evidence.length > 0 ? { evidence: [...spec.evidence] } : {}),
      libraryTemplateRef: {
        id: template.id,
        revision: template.revision,
        ...(template.contentHash ? { contentHash: template.contentHash } : {}),
      },
      decidedBy: spec.decidedBy,
      ...(spec.decidedAt ? { decidedAt: spec.decidedAt } : {}),
      ...(template.edition ? { edition: template.edition } : {}),
      confidence: template.confidence,
    });
    return determinationId;
  },
  /** Extract a live project Storybook determination into a reusable Firm Decision Library template (`DecisionTemplateItem`). */
  exportDecisionTemplate(
    ctx: ScriptContext,
    determinationId: string,
    meta: {
      readonly id?: string;
      readonly name?: string;
      readonly discipline: string;
      readonly revision?: number;
      readonly firmPrivateNote?: string;
      readonly codeCitations?: readonly string[];
      readonly tags?: readonly string[];
    },
  ): DecisionTemplateItem {
    return onWorking(ctx, "documents.exportDecisionTemplate", (model) => {
      const el = model.elements[determinationId];
      if (!el || el.kind !== "determination") {
        throw new ScriptRunError(`No determination "${determinationId}" found to export as a Firm Decision Library template.`);
      }
      return decisionTemplateFromDetermination(el.determination, meta);
    });
  },
  /** Read-only resolution of a firm's reviewed Starter Rule Table (`StarterRuleTableItem`) against optional caller overrides and target unit system. Refuses invalid tables, unknown override keys, type mismatches, and out-of-bounds values. Stages zero model edits. */
  resolveStarterRuleTable(
    ctx: ScriptContext,
    table: StarterRuleTableItem,
    spec?: ResolveStarterRuleTableSpec,
  ) {
    return resolveStarterRuleTableHelper(ctx, table, spec);
  },
  /** Resolve a firm's reviewed Starter Rule Table (`StarterRuleTableItem`), stage a Storybook determination pinning `libraryTemplateRef: { id, revision, contentHash? }`, and optionally stamp `set_element_basis` onto target `elementIds` as one atomic previewable edit. */
  applyStarterRuleTable(
    ctx: ScriptContext,
    table: StarterRuleTableItem,
    spec: ApplyStarterRuleTableSpec,
  ): ApplyStarterRuleTableResult {
    return applyStarterRuleTableHelper(ctx, table, spec);
  },
  /** Record a project Code Reference / Code Study (`rule` record) in the author's own words (never copyrighted code text), optionally anchored to specific model elements/spaces and linked to Storybook decisions or RFIs. Works alongside any external `kernel.requirements_source` provider. */
  addCodeReference(
    ctx: ScriptContext,
    spec: {
      readonly ruleId?: string;
      readonly title: string;
      readonly summary: string;
      readonly discipline: string;
      readonly citation: { readonly instrument: string; readonly edition: string; readonly section: string; readonly jurisdiction?: string; readonly adoptedAs?: string };
      readonly elementIds?: readonly string[];
      readonly spaceIds?: readonly string[];
      readonly verifiedBy?: string;
      readonly verifiedAt?: string;
      readonly sourceRef?: { readonly provider: string; readonly ref: string };
      readonly publicNote?: string;
      readonly privateNotes?: readonly PartyPrivateNote[];
      readonly links?: readonly RecordLink[];
      readonly evidence?: readonly DocumentEvidenceAnchor[];
    },
  ): string {
    const ruleId = spec.ruleId?.trim() || ctx.id("code-ref");
    const anchors = [
      ...(spec.elementIds ?? []).map((id) => ({ kind: "element" as const, id })),
      ...(spec.spaceIds ?? []).map((id) => ({ kind: "space" as const, id })),
    ];
    ctx.edit({
      type: "add_local_rule",
      rule: {
        ruleId,
        title: spec.title,
        summary: spec.summary,
        discipline: spec.discipline,
        citation: spec.citation,
        reads: [],
        produces: [],
        manual: true,
        verification: spec.verifiedBy
          ? { status: "verified", by: spec.verifiedBy, at: spec.verifiedAt ?? new Date().toISOString() }
          : { status: "unverified" },
        ...(anchors.length > 0 ? { appliesAt: { anchors } } : {}),
        ...(spec.sourceRef ? { sourceRef: spec.sourceRef } : {}),
        ...(spec.publicNote ? { publicNote: spec.publicNote } : {}),
      },
    });
    const recordId = `rule:${ruleId}`;
    for (const lnk of spec.links ?? []) {
      ctx.edit({ type: "link_records", recordId, link: lnk });
    }
    for (const ev of spec.evidence ?? []) {
      ctx.edit({ type: "attach_record_evidence", recordId, evidence: ev });
    }
    for (const pn of spec.privateNotes ?? []) {
      ctx.edit({ type: "set_record_notes", recordId, privateNote: pn });
    }
    return recordId;
  },
  /** Before sharing, issuing or exporting: how many private notes a reader would not see. Counts only, never note text. Omit the party for an outside audience. */
  audienceWithheld(ctx: ScriptContext, readerPartyId?: string | null): AudienceWithheld {
    const party = readerPartyId ?? null;
    const slice = sliceOf(ctx);
    return onWorking(ctx, "documents.audienceWithheld", (model) => {
      const live = withheldFor(model, { readerPartyId: party });
      if (slice && !slice.includePrivateNotes && slice.audienceWithheld) {
        const base = party ? (slice.audienceWithheld.byParty?.[party] ?? slice.audienceWithheld.outside) : slice.audienceWithheld.outside;
        return { records: base.records + live.records, notes: base.notes + live.notes };
      }
      return live;
    });
  },
  /** List all project Code References / Studies from both local `rule` records and any bound external `kernel.requirements_source` provider snapshots, optionally filtered by discipline or element id. */
  codeReferences(ctx: ScriptContext, options?: { readonly discipline?: string; readonly elementId?: string }) {
    return onWorking(ctx, "documents.codeReferences", (model) => {
      const local = Object.values(model.elements)
        .filter((el) => el.kind === "rule" && !("deleted" in el && el.deleted))
        .map((el) => {
          const r = (el as Extract<typeof el, { kind: "rule" }>).rule;
          return {
            id: el.id,
            provider: r.sourceRef?.provider ?? "local",
            ruleId: r.ruleId,
            title: r.title,
            summary: r.summary,
            discipline: r.discipline,
            citation: ruleCitationLabel(r.citation),
            verification: r.verification.status,
            anchorIds: (r.appliesAt?.anchors ?? []).flatMap((a) => (a.id ? [a.id] : [])),
            linksCount: Array.isArray(r.links) ? r.links.length : 0,
            evidenceCount: Array.isArray(r.evidence) ? r.evidence.length : 0,
          };
        });
      const external = boundSnapshots(model.modelId).flatMap((snap) =>
        snap.rules.map((r) => ({
          id: `ext:${snap.source.id}:${r.ruleId}`,
          provider: snap.source.id,
          ruleId: r.ruleId,
          title: r.title,
          summary: r.summary,
          discipline: r.discipline,
          citation: ruleCitationLabel(r.citation),
          verification: r.verification.status,
          anchorIds: (r.appliesAt?.anchors ?? []).flatMap((a) => (a.id ? [a.id] : [])),
          linksCount: Array.isArray(r.links) ? r.links.length : 0,
          evidenceCount: Array.isArray(r.evidence) ? r.evidence.length : 0,
        })),
      );
      return [...local, ...external].filter((row) => {
        if (options?.discipline && row.discipline !== options.discipline) return false;
        if (options?.elementId && !row.anchorIds.includes(options.elementId)) return false;
        return true;
      });
    });
  },
  /** What a schedule can list and show: every class (no argument), or one/more named classes, always including each class's fields and relationships, and the values this script can read on its elements that no field declares (`values: { "demo.source": "A" }`). */
  scheduleFields(ctx: ScriptContext, classes?: string | readonly string[]): readonly ScheduleClassFields[] {
    return onWorking(ctx, "documents.scheduleFields", (model) => {
      const registry = fieldProviderRegistry();
      const stored = storedScheduleFields(model, registry);
      const requested = typeof classes === "string" ? [classes] : classes;
      const ids = requested && requested.length > 0 ? requested : registry.listClasses().map((c) => c.id);
      return ids.map((id) => {
        const cls = registry.getClass(id);
        if (!cls) throw new ScriptRunError(`No schedule class "${id}". documents.scheduleFields(ctx) lists them.`);
        return {
          id,
          label: cls.label,
          fields: [
            ...registry.fieldsFor(id).map((f) => {
              const totals = fieldTotalRule(f);
              return { path: f.path, label: f.label, valueType: String(f.valueType), ...(f.kind ? { kind: String(f.kind) } : {}), ...(f.unit ? { unit: String(f.unit) } : {}), ...(totals ? { totals } : {}) };
            }),
            // A sheet's number, title and latest revision, which every sheet list has read since the first kind of schedule.
            ...(id === SCHEDULE_CATEGORY_CLASSES.sheet_list ? sheetListFields(model, "sheet_list").map(({ key, label }) => ({ path: key, label, valueType: "text" })) : []),
            ...stored([id]).map(({ path, label, valueType, kind, unit }) => ({ path, label, valueType, ...(kind ? { kind } : {}), ...(unit ? { unit } : {}) })),
          ],
          relationships: registry.relationshipsFor(id).map((r) => ({ id: r.id, label: r.label, to: String(r.to) })),
        };
      });
    });
  },
  /**
   * Tags every element of these categories in a view, each head placed clear
   * of the others, of notes and dimensions, and on a plan of the words the
   * plan prints on its own (a panel's working space name, an equipment mark, a
   * member's size), moving off on its leader when nothing near is clear, as one edit. Members (beams,
   * columns, walls, slabs, footings) print their mark; a line member's tag sits
   * at midspan, on the member itself when it is wide enough on paper to hold it
   * (a double tee whose neighbours abut it). Returns how many it tagged, what it skipped (with why, and a
   * `code` for a member with no mark or a piece already tagged), and any tag
   * that had to sit across a grid line or section cut (with their ids) or the
   * plan's own words.
   */
  autoTag(ctx: ScriptContext, spec: AutoTagSpec): { readonly tagged: number; readonly skipped: readonly { readonly elementId: string; readonly reason: string; readonly code?: "no_mark" | "same_piece" | "plan_key" }[]; readonly crossing: readonly { readonly elementId: string; readonly crosses: readonly string[] }[] } {
    const { view, plan } = onWorking(ctx, "documents.autoTag", (model) => {
      const v = viewIn(model, spec.view, "view");
      return {
        view: v,
        plan: planAutoTags(model, v.id, {
          categories: spec.categories,
          leader: spec.leaders ?? "when_away",
          skipTagged: !(spec.includeTagged ?? false),
          idPrefix: ctx.id("atag"),
          ...(spec.textHeight ? { textSizeMm: mm(spec.textHeight, "Tag text height") } : {}),
          ...(spec.styleId ? { styleId: spec.styleId } : {}),
          ...(spec.only ? { onlyElementIds: new Set(spec.only) } : {}),
          ...(spec.dedupeBy ? { dedupeBy: spec.dedupeBy } : {}),
        }),
      };
    });
    const items = plan.items.slice(0, 500);
    for (const it of items) ctx.edit({ type: "add_drawing_item", itemId: it.itemId, ownerId: view.id, shape: "tag", points: [it.at], tag: it.tag });
    return { tagged: items.length, skipped: plan.skipped, crossing: items.flatMap((it) => (it.crosses ? [{ elementId: it.elementId, crosses: it.crosses }] : [])) };
  },
  /**
   * Dimensions runs, walls or grid lines in a plan or section as one edit;
   * every dimension follows its elements. A grid chain sits just inside the
   * grid bubbles (top or left by default; `side` or `at` to choose), and
   * `overall: true` adds the first-to-last dimension further out. With
   * `skipExisting`, what the view already dimensions the same way is left
   * out, so a rerun adds nothing.
   */
  autoDimension(ctx: ScriptContext, spec: AutoDimensionSpec): AutoDimensionResult {
    if (spec.skipExisting) {
      const slice = sliceOf(ctx);
      if (!slice?.complete && !slice?.reads.kinds?.includes("drawing_item")) {
        throw new ScriptRunError('To skip existing dimensions, declare "drawing_item" in reads.kinds so the script can see every saved dimension in this view.');
      }
    }
    const plan = onWorking(ctx, "documents.autoDimension", (model) => {
      const v = viewIn(model, spec.view, "view");
      return autoDimensionPlan(model, v.id, v, spec.elements, {
        mode: spec.mode,
        ...(spec.direction ? { direction: spec.direction } : {}),
        ...(spec.offset ? { offsetMm: mm(spec.offset, "Dimension offset") } : {}),
        ...(spec.side !== undefined ? { side: spec.side } : {}),
        ...(spec.at ? { at: { x: mm(spec.at.x, "Dimension line x"), y: mm(spec.at.y, "Dimension line y") } } : {}),
        ...(spec.overall ? { overall: true } : {}),
        ...(spec.overallSpacing ? { overallSpacingMm: mm(spec.overallSpacing, "Overall spacing") } : {}),
        ...(spec.mask !== undefined ? { mask: spec.mask } : {}),
        idPrefix: ctx.id("adim"),
        skipExisting: spec.skipExisting ?? false,
      });
    });
    if (typeof plan === "string") throw new ScriptRunError(plan);
    if (plan.command) ctx.editSteps(plan.command);
    const added = !plan.command ? 0 : plan.command.type === "batch_documents" ? plan.command.commands.length : 1;
    return { added, skipped: plan.skipped };
  },
  /** Packs a sheet's viewports into its drawing area (the editor's Arrange), as one edit. Returns how many moved. */
  packSheet(ctx: ScriptContext, sheet: string, spec: PackSheetSpec = {}): { readonly moved: number } {
    const planned = onWorking(ctx, "documents.packSheet", (model) => sheetLayoutCommand(model, resolveSheetElement(ctx, model, sheet).id, { mode: spec.mode ?? "pack", ...(spec.columns ? { columns: spec.columns } : {}), ...(spec.fitScales ? { fitScales: true } : {}), ...(spec.minScale ? { minScale: spec.minScale } : {}), ...(spec.order ? { order: spec.order } : {}), ...(spec.gap ? { gapMm: mm(spec.gap, "Gap") } : {}) }));
    if (planned.command) ctx.editSteps(planned.command);
    return { moved: planned.layout.moves.length };
  },
  /** Every live diagram kind available from the model's active packs (`"one_line"`, `"electrical_riser"`, `"electrical.controls_diagram"`, `"plumbing_riser"`, …). */
  diagramKinds(ctx: ScriptContext): readonly { readonly kind: StoredDiagramKind; readonly label: string }[] {
    return onWorking(ctx, "documents.diagramKinds", () => diagramKinds());
  },
  /** A live diagram view from an active pack. See `documents.diagramKinds(ctx)`. Routed air schematics follow the model units for size and airflow. Returns the view id. */
  diagram(ctx: ScriptContext, spec: LiveDiagramSpec): string {
    assertKnownOptions(spec, LIVE_DIAGRAM_OPTIONS, "documents.diagram");
    validateDiagramHints(spec.hints, "documents.diagram");
    const viewId = spec.id ?? ctx.id("view");
    const hints = mergeDiagramHints(spec);
    ctx.edit({ type: "create_view", viewId, name: spec.name, viewType: "detail", props: { diagram: { kind: spec.kind, ...(hints ? { hints } : {}) } } });
    return viewId;
  },
  /**
   * Reposition a live label or adjust its bend and tip in drawing mm. A freeEnd overrides the snapped anchor until freeEnd: null.
   * Pass `null` to reset that label and its leader back to automatic layout.
   */
  setDiagramLabel(
    ctx: ScriptContext,
    viewRef: string,
    textKey: string,
    spec:
      | null
      | {
          readonly dx?: number | Measure;
          readonly dy?: number | Measure;
          readonly leader?: boolean;
          readonly elbow?: { readonly x: number | Measure; readonly y: number | Measure } | null;
          readonly anchor?: { readonly x: number | Measure; readonly y: number | Measure } | null;
          readonly freeEnd?: { readonly x: number | Measure; readonly y: number | Measure } | null;
        },
  ): void {
    const toMm = (v: number | Measure): number => {
      refuseExtraUnit(v, "Diagram label position");
      return typeof v === "number" ? v : measureIn(v, "mm");
    };
    const { viewId, nextDiagram } = onWorking(ctx, "documents.setDiagramLabel", (m) => {
      const views = Object.values(m.elements).filter((el): el is Extract<typeof el, { kind: "view" }> => el.kind === "view" && !el.deleted);
      const low = viewRef.trim().toLowerCase();
      const view = views.find((v) => v.id === viewRef) ?? views.find((v) => v.name.trim().toLowerCase() === low);
      if (!view?.props?.diagram) throw new ScriptRunError(`Diagram view "${viewRef}" was not found or is not a live diagram.`);
      const hints = view.props.diagram.hints ?? {};
      const offsets = { ...(hints.textOffsets ?? {}) };
      if (spec === null) {
        delete offsets[textKey];
      } else {
        const cur = offsets[textKey] ?? { dx: 0, dy: 0 };
        const dx = spec.dx !== undefined ? Math.round(toMm(spec.dx) * 10) / 10 : cur.dx;
        const dy = spec.dy !== undefined ? Math.round(toMm(spec.dy) * 10) / 10 : cur.dy;
        const deltaX = dx - cur.dx;
        const deltaY = dy - cur.dy;
        const freeEnd = spec.freeEnd === undefined ? cur.freeEnd : spec.freeEnd === null ? undefined : { x: Math.round(toMm(spec.freeEnd.x) * 10) / 10, y: Math.round(toMm(spec.freeEnd.y) * 10) / 10 };
        const anchor = spec.anchor === undefined ? cur.anchor : spec.anchor === null ? undefined : { x: Math.round(toMm(spec.anchor.x) * 10) / 10, y: Math.round(toMm(spec.anchor.y) * 10) / 10 };
        let elbow: { x: number; y: number } | undefined;
        if (spec.elbow === null) {
          elbow = undefined;
        } else if (spec.elbow !== undefined) {
          elbow = { x: Math.round(toMm(spec.elbow.x) * 10) / 10, y: Math.round(toMm(spec.elbow.y) * 10) / 10 };
        } else if (cur.elbow) {
          // Mirror interactive DiagramLayer/textOffsetCommand behavior: translate existing elbow with label moves,
          // and slide 90°-aligned elbows when moving the anchor point without an explicit elbow override.
          let ex = cur.elbow.x + deltaX;
          let ey = cur.elbow.y + deltaY;
          if (!freeEnd && anchor && cur.anchor && deltaX === 0 && deltaY === 0) {
            if (Math.abs(cur.elbow.x - cur.anchor.x) <= 1.5) ex = anchor.x;
            if (Math.abs(cur.elbow.y - cur.anchor.y) <= 1.5) ey = anchor.y;
          }
          elbow = { x: Math.round(ex * 10) / 10, y: Math.round(ey * 10) / 10 };
        }
        const leader = spec.leader !== undefined ? spec.leader : cur.leader;
        if (Math.hypot(dx, dy) < 0.2 && elbow === undefined && anchor === undefined && freeEnd === undefined && leader === undefined) {
          delete offsets[textKey];
        } else {
          offsets[textKey] = {
            dx,
            dy,
            ...(leader !== undefined ? { leader } : {}),
            ...(elbow ? { elbow } : {}),
            ...(anchor ? { anchor } : {}),
            ...(freeEnd ? { freeEnd } : {}),
          };
        }
      }
      return {
        viewId: view.id,
        nextDiagram: {
          ...view.props.diagram,
          hints: {
            ...hints,
            textOffsets: offsets,
          },
        },
      };
    });
    ctx.edit({ type: "set_view_properties", viewId, props: { diagram: nextDiagram } });
  },
  /** Create a diagram view for `documents.place`. Use "tap_box" for a wireway without a bus. Set `diagram.demolition` to dot the entire static distribution. A one-line draws the lead below a fused disconnect only when it shows downstream equipment. */
  oneLine(ctx: ScriptContext, spec: OneLineDiagramSpec): string {
    const viewId = spec.id ?? ctx.id("view");
    if ("live" in spec) {
      const hints = mergeDiagramHints(spec);
      ctx.edit({ type: "create_view", viewId, name: spec.name, viewType: "detail", props: { diagram: { kind: spec.live, ...(hints ? { hints } : {}) } } });
      return viewId;
    }
    const layout = layoutOneLine(spec.diagram);
    ctx.edit({ type: "create_view", viewId, name: spec.name, viewType: "detail", props: { scale: 1 } });
    for (const step of oneLineCommands(viewId, layout, ctx.id("sld"), ONE_LINE_TEXT_MM)) ctx.edit(step);
    ctx.edit(oneLineCropCommand(viewId, layout));
    return viewId;
  },
  /** The form schedule kinds the model's add-ons offer, and whether each is bound to one element (a panel). */
  formKinds(ctx: ScriptContext): readonly { readonly kind: string; readonly boundToElement: boolean }[] {
    return onWorking(ctx, "documents.formKinds", () => formScheduleKinds().map((kind) => ({ kind, boundToElement: isBoundFormKind(kind) })));
  },
  /** A form schedule view with the add-on's built-in form; returns its id. Put it on a sheet with `documents.place`. Leave name off and a schedule of one element is named for that element. */
  formSchedule(ctx: ScriptContext, spec: FormScheduleSpec): string {
    const viewId = spec.id ?? ctx.id("schedule");
    const planned = onWorking(ctx, "documents.formSchedule", (model) => {
      if (!formScheduleKinds().includes(spec.kind)) throw new ScriptRunError(`No form schedule "${spec.kind}" on this model. documents.formKinds(ctx) lists them.`);
      const resolvedElementId = resolveFormScheduleElementId(spec);
      if (isBoundFormKind(spec.kind) && !resolvedElementId) {
        throw new ScriptRunError(`A ${spec.kind} schedule is the schedule of one element: pass element or elementId (an element id string or { id } handle).`);
      }
      const formSchedule = {
        kind: spec.kind,
        ...(resolvedElementId ? { elementId: resolvedElementId } : {}),
        template: builtinFormTemplate(spec.kind),
        ...(spec.rules ? { rules: spec.rules } : {}),
        ...(spec.graphics ? { graphics: spec.graphics } : {}),
      };
      return { formSchedule, name: formScheduleViewName(model, spec) };
    });
    ctx.edit({ type: "create_view", viewId, name: planned.name, viewType: "schedule", props: { formSchedule: planned.formSchedule } });
    return viewId;
  },
  /** The 2D detail library: components (with their default size, mm), hatch and line patterns, line styles and weights. */
  detailLibrary(ctx: ScriptContext) {
    return onWorking(ctx, "documents.detailLibrary", () => ({
      components: detailComponents().map((c) => ({ id: c.id, name: c.name, category: c.category, widthMm: c.widthMm, heightMm: c.heightMm, linear: c.linear === true })),
      hatchPatterns: HATCH_PATTERNS,
      linePatterns: LINE_PATTERNS,
      lineStyles: DETAIL_LINE_STYLES.map((x) => ({ id: x.id, name: x.name })),
      lineWeights: LINE_WEIGHTS_2D,
    }));
  },
  /** Lists registered 2D detail assemblies (`DETAIL_ASSEMBLY_POINT`) from active packs, optionally filtered by discipline, category, or search text. */
  detailAssemblies(ctx: ScriptContext, filter?: DetailAssemblyFilterSpec): readonly DetailAssemblySummary[] {
    return onWorking(ctx, "documents.detailAssemblies", () =>
      detailAssemblies(filter).map((a) => ({
        id: a.id,
        name: a.name,
        discipline: a.discipline,
        category: a.category,
        widthMm: a.widthMm,
        heightMm: a.heightMm,
        ...(a.defaultScale !== undefined ? { defaultScale: a.defaultScale } : {}),
        ...(a.standardRef !== undefined ? { standardRef: a.standardRef } : {}),
      })),
    );
  },
  /**
   * Reads a drawn detail view as a reusable drawing definition (the same one the editor's "Save as reusable detail" uses).
   * Returns `{ ok: false, message, unsupported }` and captures nothing when the view holds something a reusable detail cannot carry
   * (tags, callouts, clouds, figures, markups, plain-text notes); it never drops content silently.
   */
  captureDetailAssembly(ctx: ScriptContext, viewRef: string, opts: CaptureDetailOptions): CapturedDetailAssembly {
    return onWorking(ctx, "documents.captureDetailAssembly", (model) => {
      const viewId = resolveDrawingOwner(ctx, model, viewRef, "folded").id;
      const slice = sliceOf(ctx);
      // Views created here are complete even when the script starts with no reads.
      if (slice?.elements[viewId] && !opts.itemIds && !sliceHoldsAll(slice, "drawing_item")) {
        throw new ScriptReadError('Include "drawing_item" in reads.kinds to save the whole detail, or select specific itemIds.');
      }
      const out = captureDetailAssembly(model, viewId, opts);
      if (out.ok) return { ok: true, definition: out.definition, itemCount: out.itemCount, notices: out.notices };
      return { ok: false, message: out.message, unsupported: out.unsupported.map((u) => ({ itemId: u.itemId, shape: u.shape, message: u.reason })) };
    });
  },
  /**
   * Draws a detail as an SVG picture without placing it: a registered assembly id, or a whole drawing definition
   * (from `captureDetailAssembly` or a library item). Throws, in words, when the drawing is not valid.
   */
  detailAssemblyPreview(ctx: ScriptContext, assembly: string | DetailAssemblyDef): DetailAssemblyPreviewResult {
    return onWorking(ctx, "documents.detailAssemblyPreview", (model) => {
      const def = typeof assembly === "string" ? detailAssemblyById(assembly) : assembly;
      if (!def) throw new ScriptRunError(`Detail assembly "${String(assembly)}" is not registered in active packs. Call documents.detailAssemblies(ctx) to list available assemblies.`);
      const out = detailAssemblyPreview(def, unitSystemOf(model));
      if (!out.ok) throw new ScriptRunError(out.message);
      return { svg: out.svg, widthMm: out.widthMm, heightMm: out.heightMm };
    });
  },
  /**
   * Expands a registered 2D detail assembly onto a detail view or sheet via `detailAssemblyCommands`; returns created item ids.
   * `assembly` is a registered assembly id, or a whole drawing definition (from `captureDetailAssembly` or a library item).
   */
  placeDetailAssembly(
    ctx: ScriptContext,
    ownerRef: string,
    assemblyId: string | DetailAssemblyDef,
    opts?: PlaceDetailAssemblyOptions,
  ): readonly string[] {
    const idPrefix = opts?.idPrefix?.trim() || ctx.id("dtl");
    const origin = opts?.origin
      ? {
          x: lengthMm(opts.origin.x, "Detail assembly origin x"),
          y: lengthMm(opts.origin.y, "Detail assembly origin y"),
        }
      : { x: 0, y: 0 };
    const steps = onWorking(ctx, "documents.placeDetailAssembly", (model) => {
      const ownerId = resolveDrawingOwner(ctx, model, ownerRef, "folded").id;
      let assembly: DetailAssemblyDef | undefined;
      if (typeof assemblyId === "string") assembly = detailAssemblyById(assemblyId);
      else {
        const problems = detailAssemblyDefProblems(assemblyId);
        if (problems.length > 0) throw new ScriptRunError(`The detail drawing is not valid: ${problems.join("; ")}`);
        assembly = assemblyId;
      }
      if (!assembly) {
        throw new ScriptRunError(
          `Detail assembly "${String(assemblyId)}" is not registered in active packs. Call documents.detailAssemblies(ctx) to list available assemblies.`,
        );
      }
      const placed = detailAssemblyCommands(assembly, {
        ownerId,
        idPrefix,
        origin,
        ...(opts?.scale !== undefined ? { scale: opts.scale } : {}),
        ...(opts?.rotationDeg !== undefined ? { rotationDeg: opts.rotationDeg } : {}),
        detailGroup: opts?.detailGroup ?? idPrefix,
      });
      if (opts?.source === undefined) return placed;
      const owner = model.elements[ownerId];
      if (owner?.kind !== "view" || owner.viewType !== "detail") throw new ScriptRunError("A library source can only be recorded on a detail view, not a sheet.");
      if (owner.props?.detailSource || detailViewItems(model, ownerId).length > 0) throw new ScriptRunError("Record a source only on an empty detail view. Use updatePlacedDetail to revise an existing copy.");
      if (opts.scale !== undefined && opts.scale !== 1 || opts.rotationDeg) throw new ScriptRunError("Place a detail at scale 1 and no rotation to record its library source; a resized or turned copy no longer matches the library drawing.");
      return [...placed, { type: "set_view_properties", viewId: ownerId, props: { detailSource: { ...opts.source, placedDigest: detailDrawingDigest(assembly) } } }] as typeof placed;
    });
    const createdIds: string[] = [];
    for (const step of steps) {
      ctx.edit(step);
      if ("itemId" in step && typeof step.itemId === "string") createdIds.push(step.itemId);
    }
    return createdIds;
  },
  /**
   * Whether a detail view still matches the library drawing it was placed from: `none` (no source recorded),
   * `unchanged`, or `modified` (changed here since it was placed), with the recorded source (item, scope, revision, hash).
   */
  placedDetailState(ctx: ScriptContext, viewRef: string): PlacedDetailState {
    return onWorking(ctx, "documents.placedDetailState", (model) => {
      const state = detailLocalState(model, resolveDrawingOwner(ctx, model, viewRef, "folded").id);
      return state.state === "none" ? { state: "none" } : { state: state.state, source: state.source };
    });
  },
  /**
   * Replaces a placed detail's drawing with a newer definition and moves its recorded source to `source`, as one edit.
   * Refuses, naming what would be lost, when the copy was changed here, unless `replaceLocalChanges: true`.
   * Nothing is merged and the library item is never read or changed.
   */
  updatePlacedDetail(ctx: ScriptContext, viewRef: string, definition: DetailAssemblyDef, source: DetailSourceInput, opts?: { readonly replaceLocalChanges?: boolean }): { readonly itemCount: number } {
    const planned = onWorking(ctx, "documents.updatePlacedDetail", (model) => {
      const viewId = resolveDrawingOwner(ctx, model, viewRef, "folded").id;
      const state = detailLocalState(model, viewId);
      if (state.state === "none") throw new ScriptRunError("This detail view has no recorded library source, so there is nothing to update. Place a library detail with a source first.");
      if (state.state === "modified" && opts?.replaceLocalChanges !== true) {
        throw new ScriptRunError("This detail was changed here after it was placed, and updating would replace those changes. Pass replaceLocalChanges: true to replace them, or save the changed copy as its own detail first.");
      }
      const out = detailUpdateCommand(model, viewId, definition, { idPrefix: ctx.id("upd"), replaceLocalChanges: opts?.replaceLocalChanges === true, source: { ...source, placedDigest: detailDrawingDigest(definition) } });
      if (!out.ok) throw new ScriptRunError(out.message);
      return out.command.commands;
    });
    for (const step of planned) ctx.edit(step);
    return { itemCount: definition.items.length };
  },
  /** Lists available specification sheets, live discipline legends, and 2D detail assemblies from the built-in library and active packs. */
  sheetContentLibrary(ctx: ScriptContext, filter?: SheetContentLibraryFilter): readonly SheetContentLibrarySummary[] {
    return onWorking(ctx, "documents.sheetContentLibrary", () => {
      const bundle = builtinLibraryBundle();
      const entries: SheetContentLibrarySummary[] = [];
      const seenAssemblyIds = new Set<string>();

      for (const raw of bundle.specSheets ?? []) {
        const parsed = specSheetItemSchema.safeParse(raw);
        if (!parsed.success || parsed.data.deprecated) continue;
        const item = parsed.data;
        entries.push({
          kind: "spec_sheet",
          id: item.id,
          name: item.name,
          discipline: item.discipline ?? "general",
          subtitle: item.codeBasis ?? item.description ?? (item.csiDivision ? `CSI Division ${item.csiDivision}` : "Specification sheet"),
        });
      }

      for (const raw of bundle.standardLegends ?? []) {
        const parsed = standardLegendItemSchema.safeParse(raw);
        if (!parsed.success || parsed.data.deprecated) continue;
        const item = parsed.data;
        entries.push({
          kind: "standard_legend",
          id: item.id,
          name: item.name,
          discipline: item.discipline ?? item.definition.discipline ?? "general",
          subtitle: item.description ?? "Live model-driven symbol and system legend",
        });
      }

      for (const raw of bundle.detailAssemblies ?? []) {
        const parsed = detailAssemblyItemSchema.safeParse(raw);
        if (!parsed.success || parsed.data.deprecated) continue;
        const item = parsed.data;
        const assembly = detailAssemblyOf(item, detailAssemblyById);
        if (!assembly) continue;
        seenAssemblyIds.add(assembly.id);
        entries.push({
          kind: "detail_assembly",
          id: item.id,
          name: item.name,
          discipline: item.discipline ?? assembly.discipline,
          subtitle: assembly.standardRef ?? item.description ?? assembly.description ?? assembly.category,
          assemblyId: assembly.id,
        });
      }

      for (const assembly of detailAssemblies()) {
        if (seenAssemblyIds.has(assembly.id)) continue;
        seenAssemblyIds.add(assembly.id);
        entries.push({
          kind: "detail_assembly",
          id: `assembly:${assembly.id}`,
          name: assembly.name,
          discipline: assembly.discipline,
          subtitle: assembly.standardRef ?? assembly.description ?? assembly.category,
          assemblyId: assembly.id,
        });
      }

      if (!filter) return entries;
      const wantKind = filter.kind;
      const wantDiscipline = filter.discipline?.trim().toLowerCase();
      const needle = filter.search?.trim().toLowerCase();
      return entries.filter((entry) => {
        if (wantKind && entry.kind !== wantKind) return false;
        if (wantDiscipline && entry.discipline.toLowerCase() !== wantDiscipline) return false;
        if (needle) {
          const hay = `${entry.id} ${entry.name} ${entry.subtitle} ${entry.discipline} ${entry.kind}`.toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      });
    });
  },
  /** A tag on one element in a plan view; returns the tag's id. */
  tag(ctx: ScriptContext, spec: TagSpec): string {
    assertKnownOptions(spec, TAG_OPTIONS, "documents.tag");
    const itemId = spec.id ?? ctx.id("tag");
    // A saved 3D view: it must be locked, and the leader's landing point is a place on the element's body.
    const anchor3d = onWorking(ctx, "documents.tag", (model) => {
      const view = model.elements[spec.view];
      if (view?.kind !== "view" || view.viewType !== "three_d") {
        if (spec.anchor3d !== undefined) throw new ScriptRunError("documents.tag: anchor3d is for a tag on a saved 3D view. In a plan or a section use anchorPoint (a point on the drawing) or anchorT (along a run).");
        return undefined;
      }
      view3dForAnnotation(view, "documents.tag");
      if (spec.anchor3d === undefined) return undefined;
      const on = resolveModel3dTarget(model, view, { element: spec.element, at: spec.anchor3d }, "Tag anchor3d").anchor;
      return on.point;
    });
    const elbow =
      spec.elbow === "auto"
        ? ("auto" as const)
        : spec.elbow
          ? { x: mm(spec.elbow.x, "Tag elbow x"), y: mm(spec.elbow.y, "Tag elbow y") }
          : undefined;
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: spec.view,
      shape: "tag",
      points: [{ x: mm(spec.at.x, "Tag x"), y: mm(spec.at.y, "Tag y") }],
      tag: {
        elementId: spec.element,
        template: spec.template ?? (spec.fields ? "fields" : "auto"),
        leader: spec.leader ?? true,
        ...(spec.fields ? { fields: [...spec.fields] } : {}),
        ...(spec.leaderOverride !== undefined ? { leaderOverride: spec.leaderOverride } : {}),
        ...(spec.mask !== undefined ? { mask: spec.mask } : {}),
        ...(spec.textSizeMm !== undefined ? { textSizeMm: spec.textSizeMm } : {}),
        ...(spec.styleId !== undefined ? { styleId: spec.styleId } : {}),
        ...(elbow !== undefined ? { elbow } : {}),
        ...(spec.freeEnd !== undefined ? { freeEnd: { x: mm(spec.freeEnd.x, "Leader end x"), y: mm(spec.freeEnd.y, "Leader end y") } } : {}),
        ...(spec.anchorT !== undefined ? { anchorT: spec.anchorT } : {}),
        ...(spec.anchorPoint !== undefined
          ? { anchorPoint: { x: mm(spec.anchorPoint.x, "Tag anchor x"), y: mm(spec.anchorPoint.y, "Tag anchor y") } }
          : {}),
        ...(spec.showDetailRef !== undefined ? { showDetailRef: spec.showDetailRef } : {}),
        ...(spec.detailViewId !== undefined ? { detailViewId: spec.detailViewId } : {}),
        ...(anchor3d ? { anchor3d } : {}),
      },
    });
    return itemId;
  },
  /**
   * A dimension between two points in a view (tied to elements with `refs`); returns its id.
   * On a locked, orthographic saved 3D view give model points or points on elements (`from`, `to`),
   * or one edge of an element's body (`along`): it prints the true distance in the model, not the
   * shortened length on paper. A perspective view, or a direction the view looks straight along, is refused.
   */
  dimension(ctx: ScriptContext, spec: DimensionSpec): string {
    const itemId = spec.id ?? ctx.id("dim");
    const in3d = onWorking(ctx, "documents.dimension", (model) => {
      const view = model.elements[spec.view];
      if (view?.kind !== "view" || view.viewType !== "three_d") return null;
      view3dForAnnotation(view, "documents.dimension");
      const d = spec as Dimension3dSpec;
      assertKnownOptions(d, DIMENSION_3D_OPTIONS, "documents.dimension (saved 3D view)");
      const given = d.offset ? mm(d.offset, "Dimension offset") : undefined;
      if (d.along) {
        if (d.from || d.to) throw new ScriptRunError("documents.dimension: give the two ends (from, to) or an edge (along), not both.");
        const edge = bodyEdgeDimension(model, view, d.along.element, d.along.edge, given ?? 8);
        if (!edge) throw new ScriptRunError(`documents.dimension: "${d.along.element}" has no body a 3D view draws, so it has no ${d.along.edge} to dimension. Give its id, and add its kind to reads.kinds.`);
        return edge;
      }
      if (!d.from || !d.to || !isModel3dTarget(d.from) || !isModel3dTarget(d.to)) {
        throw new ScriptRunError("documents.dimension: on a 3D view give the two ends as model points ({ x, y, z }) or points on elements ({ element, at }), or an edge (along: { element, edge }). Points in the picture would measure the paper, not the model.");
      }
      const from = resolveModel3dTarget(model, view, d.from, "Dimension start");
      const to = resolveModel3dTarget(model, view, d.to, "Dimension end");
      return { points: [from.at, to.at], anchors3d: [from.anchor, to.anchor], offsetMm: given ?? -8 };
    });
    if (in3d) {
      const axis = (spec as Dimension3dSpec).axis;
      ctx.edit({ type: "add_drawing_item", itemId, ownerId: spec.view, shape: "dimension", points: in3d.points, dim: { kind: "aligned", offsetMm: in3d.offsetMm, anchors3d: in3d.anchors3d, ...(axis ? { axis3d: axis } : {}), ...dimensionTextFields(spec, "documents.dimension") } });
      return itemId;
    }
    const flat = spec as DimensionInViewSpec;
    if (!("along" in spec) && !isModel3dTarget(spec.from) && !isModel3dTarget(spec.to)) assertKnownOptions(flat, DIMENSION_IN_VIEW_OPTIONS, "documents.dimension");
    // Without a view, a misspelt `view` is named before the message about 3D views.
    else if (spec.view === undefined) assertKnownOptions(spec as Dimension3dSpec, DIMENSION_3D_OPTIONS, "documents.dimension (saved 3D view)");
    if (!("from" in spec) || !spec.from || !spec.to || isModel3dTarget(spec.from) || isModel3dTarget(spec.to) || "along" in spec) {
      throw new ScriptRunError("documents.dimension: model points ({ x, y, z }), points on elements and edges (along) are for a locked saved 3D view. In a plan or a section give the two ends on the drawing ({ x, y }) and tie them to elements with refs.");
    }
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: spec.view,
      shape: "dimension",
      points: [
        { x: mm(flat.from.x, "Dimension start x"), y: mm(flat.from.y, "Dimension start y") },
        { x: mm(flat.to.x, "Dimension end x"), y: mm(flat.to.y, "Dimension end y") },
      ],
      dim: { kind: flat.kind ?? "aligned", offsetMm: flat.offset ? mm(flat.offset, "Dimension offset") : -8, ...(flat.direction ? { direction: flat.direction } : {}), ...(flat.refs ? { refs: flat.refs } : {}), ...dimensionTextFields(flat, "documents.dimension") },
    });
    return itemId;
  },
  /**
   * Moves an existing dimension's text or gives it an opaque background. `textMove` replaces every move the
   * dimension stores, and null puts all its text back where it prints by itself; `mask: null` makes it see-through.
   */
  updateDimensionText(ctx: ScriptContext, dimensionId: string, changes: { readonly textMove?: DimensionTextSpec["textMove"] | null; readonly mask?: boolean | null }): void {
    assertKnownOptions(changes, DIMENSION_TEXT_CHANGE_OPTIONS, "documents.updateDimensionText");
    const dim = onWorking(ctx, "documents.updateDimensionText", (m) => {
      const el = m.elements[dimensionId];
      if (el?.kind !== "drawing_item" || el.deleted || !el.dim) throw new ScriptRunError(`No dimension "${dimensionId}" on this model. Give its id, and add "drawing_item" to reads.kinds.`);
      return el.dim;
    });
    const { textMoves, mask, ...rest } = dim;
    const next = dimensionTextFields({ ...(changes.textMove ? { textMove: changes.textMove } : {}), ...(typeof changes.mask === "boolean" ? { mask: changes.mask } : {}) }, "documents.updateDimensionText");
    ctx.edit({
      type: "update_drawing_item",
      itemId: dimensionId,
      dim: { ...rest, ...(changes.textMove === undefined && textMoves ? { textMoves } : {}), ...(changes.mask === undefined && mask !== undefined ? { mask } : {}), ...next },
    });
  },
  /**
   * Where a place in the model is in a saved 3D view's picture: the frame its notes' and tags' text is
   * placed in (lengths right of and above the point the camera looks at). Pass the result as a note's or
   * tag's `at`. `offset` moves it on paper at the view's scale (`right`, `up`), so text can sit a fixed
   * paper distance from what it describes.
   */
  pointIn3dView(ctx: ScriptContext, viewRef: string, target: Model3dTarget, offset?: { readonly right?: Measure; readonly up?: Measure }): { readonly x: Measure; readonly y: Measure } {
    return onWorking(ctx, "documents.pointIn3dView", (model) => {
      const view = viewIn(model, viewRef, "3D view");
      if (view.viewType !== "three_d" || !view.props?.camera3d) throw new ScriptRunError(`documents.pointIn3dView: "${view.name}" is not a saved 3D view with a camera.`);
      const { at } = resolveModel3dTarget(model, view, target, "documents.pointIn3dView");
      const scale = view.props.scale ?? DEFAULT_PLAN_SCALE;
      return pictureMeasures({ x: at.x + (offset?.right ? mm(offset.right, "Offset right") : 0) * scale, y: at.y + (offset?.up ? mm(offset.up, "Offset up") : 0) * scale });
    });
  },
  /** Starter tag style presets registered by the model's active add-ons (e.g. `general.space_occupancy`, `mechanical.duct_size_cfm`). */
  tagStylePresets(ctx: ScriptContext): readonly TagStylePresetSummary[] {
    return onWorking(ctx, "documents.tagStylePresets", () => tagStylePresets());
  },
  /** Tag fields a tag style line can print (`{name}`, `{number}`, `{area}`, `{occupants}`, `{cfm}`, field paths, and part parameters). */
  tagFields(ctx: ScriptContext): TagFieldCatalog {
    return onWorking(ctx, "documents.tagFields", (model) => ({
      common: TAG_FIELDS.map((f) => ({ name: f.name, label: f.label })),
      available: tagFieldNames(model),
    }));
  },
  /** Built-in and saved project tag styles in the model. */
  tagStyles(ctx: ScriptContext): readonly TagStyleSummary[] {
    return onWorking(ctx, "documents.tagStyles", (model) => {
      const orgStyles = organizationOf(model).tagStyles;
      const toSummary = (
        id: string,
        entry: (typeof orgStyles)[number]["entry"],
        builtIn: boolean,
      ): TagStyleSummary => ({
        id,
        name: entry.name,
        builtIn,
        lines: [...entry.lines],
        ...(entry.columns ? { columns: [...entry.columns] } : {}),
        textSizeMm: entry.textSizeMm,
        leader: entry.leader,
        box: entry.box,
        orientation: entry.orientation,
        units: entry.units,
        ...(entry.leaderEnd ? { leaderEnd: entry.leaderEnd } : {}),
        ...(entry.prefix ? { prefix: entry.prefix } : {}),
        ...(entry.suffix ? { suffix: entry.suffix } : {}),
        ...(entry.appliesTo ? { appliesTo: [...entry.appliesTo] } : {}),
        defaultFor: [...entry.defaultFor],
        ...(entry.arrow ? { arrow: entry.arrow } : {}),
        ...(entry.mask !== undefined ? { mask: entry.mask } : {}),
        ...(entry.textStyleId ? { textStyleId: entry.textStyleId } : {}),
      });
      const seen = new Set<string>();
      const out: TagStyleSummary[] = [];
      for (const { id, entry, builtIn } of orgStyles) {
        seen.add(id);
        out.push(toSummary(id, entry, builtIn));
      }
      // Also surface any saved project tag_style elements stored outside the organization partition.
      for (const el of elementsOfKind(model.elements, "organization")) {
        if (el.deleted || seen.has(el.id) || el.entry.type !== "tag_style") continue;
        seen.add(el.id);
        out.push(toSummary(el.id, el.entry, false));
      }
      return out;
    });
  },
  /** A new tag style, either from a starter `preset` (`documents.tagStylePresets(ctx)`) or custom `name` + `lines`; returns its id. */
  tagStyle(ctx: ScriptContext, spec: TagStyleSpec): string {
    const styleId = spec.id ?? ctx.id("tag-style");
    if (typeof spec.preset === "string") {
      const { id: _id, preset: presetId, ...rawOverrides } = spec;
      const overrides = Object.fromEntries(Object.entries(rawOverrides).filter(([, v]) => v !== undefined)) as Partial<CreateTagStyleFields>;
      const command = onWorking(ctx, "documents.tagStyle", (model) => {
        const preset = tagStylePreset(presetId);
        if (!preset) {
          const available = tagStylePresets().map((p) => p.id);
          throw new ScriptRunError(
            `No tag style preset "${presetId}".${available.length > 0 ? ` Available: ${available.join(", ")}.` : " No presets are registered on this model."}`,
          );
        }
        const base = createTagStyleFromPreset(
          preset,
          styleId,
          organizationOf(model).tagStyles.map((t) => t.entry.name),
        );
        return { ...base, ...overrides };
      });
      ctx.edit(command);
      return styleId;
    }
    const { id: _id, preset: _preset, ...style } = spec as CreateTagStyleFields & { readonly id?: string; readonly preset?: undefined };
    ctx.edit({ type: "create_tag_style", styleId, ...style });
    return styleId;
  },
  /** Changes a tag style's look: lines, box, orientation, applies-to, mask, textStyleId or its arrow (`"none"` removes it). */
  setTagStyle(ctx: ScriptContext, styleId: string, changes: TagStyleChanges): void {
    ctx.edit({ type: "update_tag_style", styleId, ...changes });
  },
  /** Deletes an unused project tag style by id. */
  deleteTagStyle(ctx: ScriptContext, styleId: string): void {
    ctx.edit({ type: "delete_tag_style", styleId });
  },
  /** Choose project-wide capital lettering for the editor and sheet exports. */
  setPrintCapitals(ctx: ScriptContext, capitals: boolean): void {
    ctx.edit({ type: "set_print_capitals", capitals });
  },
  /** Creates a model-wide Text Type (font, cap height on paper, bold/italic/uppercase, opaque or transparent background, default roles); returns its id. */
  textStyle(ctx: ScriptContext, spec: TextStyleSpec): string {
    const { id, ...style } = spec;
    const styleId = id ?? ctx.id("text-style");
    ctx.edit({ type: "create_text_style", styleId, ...style });
    return styleId;
  },
  /** Updates a model-wide Text Type (updates every mark, circuit label, tag, dimension or room title inheriting it). */
  setTextStyle(ctx: ScriptContext, styleId: string, changes: TextStyleChanges): void {
    ctx.edit({ type: "update_text_style", styleId, ...changes });
  },
  /** Deletes an unused model-wide Text Type. */
  deleteTextStyle(ctx: ScriptContext, styleId: string): void {
    ctx.edit({ type: "delete_text_style", styleId });
  },
  /** Configures a plan view's circuit & switch-leg display (style, home runs, switch legs/labels, NECA 100 hash marks & placement) while preserving existing wire/home-run routing hints. */
  setCircuitGraphics(ctx: ScriptContext, viewRef: string, settings: CircuitGraphicsSettingsSpec): void {
    const view = onWorking(ctx, "documents.setCircuitGraphics", (m) => viewIn(m, viewRef, "plan view"));
    const cur = (view.props as { readonly circuitGraphics?: Record<string, unknown> } | undefined)?.circuitGraphics ?? {};
    const next: Record<string, unknown> = {
      ...cur,
      ...(settings.style !== undefined ? { style: settings.style } : {}),
      ...(settings.showCircuits !== undefined ? { showCircuits: settings.showCircuits } : {}),
      ...(settings.showSwitchedFixturePower !== undefined ? { showSwitchedFixturePower: settings.showSwitchedFixturePower } : {}),
      ...(settings.homeRuns !== undefined ? { homeRuns: settings.homeRuns } : {}),
      ...(settings.curvedHomeRuns !== undefined ? { curvedHomeRuns: settings.curvedHomeRuns } : {}),
      ...(settings.switchLegs !== undefined ? { switchLegs: settings.switchLegs } : {}),
      ...(settings.switchLegLabels !== undefined ? { switchLegLabels: settings.switchLegLabels } : {}),
      ...(settings.allCopies !== undefined ? { allCopies: settings.allCopies } : {}),
      ...(settings.hashMarks !== undefined ? { hashMarks: settings.hashMarks } : {}),
      ...(settings.hashMarksOn !== undefined ? { hashMarksOn: settings.hashMarksOn } : {}),
      ...(settings.typLabelsOnce !== undefined ? { typLabelsOnce: settings.typLabelsOnce } : {}),
    };
    if (settings.chamferRadiusMm === null) delete next.chamferRadiusMm;
    else if (settings.chamferRadiusMm !== undefined) next.chamferRadiusMm = settings.chamferRadiusMm;
    ctx.edit({ type: "set_view_properties", viewId: view.id, props: { circuitGraphics: next } as ViewProps });
  },
  /** Set a chamfered wire span's radius in paper mm, or pass null to inherit the plan radius. */
  setWireChamferRadius(ctx: ScriptContext, viewRef: string, hintKey: string, fromElementId: string, toElementId: string, radiusMm: number | null): void {
    const view = onWorking(ctx, "documents.setWireChamferRadius", m => viewIn(m, viewRef, "plan view"));
    const circuitGraphics = withCircuitChamferRadius(view, hintKey, fromElementId, toElementId, radiusMm);
    ctx.edit({ type: "set_view_properties", viewId: view.id, props: { circuitGraphics } });
  },
  /**
   * Pins multi-vertex spline/orthogonal waypoints on one circuit or switch-leg wire span in a plan view.
   * Pass 1 point for a custom arc, 2+ points for a smooth Catmull-Rom spline, or `null` / `[]` to reset to automatic routing.
   */
  setWirePath(
    ctx: ScriptContext,
    viewRef: string,
    hintKey: string,
    fromElementId: string,
    toElementId: string,
    waypoints: readonly { readonly x: Measure; readonly y: Measure }[] | null,
  ): void {
    const view = onWorking(ctx, "documents.setWirePath", (m) => viewIn(m, viewRef, "plan view"));
    const cur = ((view.props as { readonly circuitGraphics?: Record<string, unknown> } | undefined)?.circuitGraphics ?? {}) as Record<string, unknown>;
    const hints = { ...((cur.hints as Record<string, Record<string, unknown>> | undefined) ?? {}) };
    const hint = { ...(hints[hintKey] ?? {}) };
    const spanKey = fromElementId < toElementId ? `${fromElementId}|${toElementId}` : `${toElementId}|${fromElementId}`;
    const bends = { ...((hint.bends as Record<string, unknown> | undefined) ?? {}) };
    delete bends[spanKey];
    const wps = { ...((hint.waypoints as Record<string, unknown> | undefined) ?? {}) };
    if (waypoints && waypoints.length > 0) {
      const mmPts = waypoints.map((pt, i) => ({ x: Math.round(mm(pt.x, `Waypoint ${i + 1} x`)), y: Math.round(mm(pt.y, `Waypoint ${i + 1} y`)) }));
      wps[spanKey] = fromElementId < toElementId ? mmPts : [...mmPts].reverse();
    } else {
      delete wps[spanKey];
    }
    const nextHint: Record<string, unknown> = { ...hint };
    if (Object.keys(bends).length > 0) nextHint.bends = bends;
    else delete nextHint.bends;
    if (Object.keys(wps).length > 0) nextHint.waypoints = wps;
    else delete nextHint.waypoints;
    if (Object.keys(nextHint).length > 0) hints[hintKey] = nextHint;
    else delete hints[hintKey];
    ctx.edit({ type: "set_view_properties", viewId: view.id, props: { circuitGraphics: { ...cur, hints } } as ViewProps });
  },
  /** Flips (or explicitly sets) the automatic wire arc bulge side on one circuit or switch-leg span. */
  flipWireArc(ctx: ScriptContext, viewRef: string, hintKey: string, fromElementId: string, toElementId: string, flipped?: boolean): void {
    const view = onWorking(ctx, "documents.flipWireArc", (m) => viewIn(m, viewRef, "plan view"));
    const cur = ((view.props as { readonly circuitGraphics?: Record<string, unknown> } | undefined)?.circuitGraphics ?? {}) as Record<string, unknown>;
    const hints = { ...((cur.hints as Record<string, Record<string, unknown>> | undefined) ?? {}) };
    const hint = { ...(hints[hintKey] ?? {}) };
    const spanKey = fromElementId < toElementId ? `${fromElementId}|${toElementId}` : `${toElementId}|${fromElementId}`;
    const bends = { ...((hint.bends as Record<string, unknown> | undefined) ?? {}) };
    const wps = { ...((hint.waypoints as Record<string, unknown> | undefined) ?? {}) };
    delete bends[spanKey];
    delete wps[spanKey];
    const flipMap = { ...((hint.flipArc as Record<string, boolean> | undefined) ?? {}) };
    const next = flipped ?? !flipMap[spanKey];
    if (next) flipMap[spanKey] = true;
    else delete flipMap[spanKey];
    const nextHint: Record<string, unknown> = { ...hint };
    if (Object.keys(bends).length > 0) nextHint.bends = bends;
    else delete nextHint.bends;
    if (Object.keys(wps).length > 0) nextHint.waypoints = wps;
    else delete nextHint.waypoints;
    if (Object.keys(flipMap).length > 0) nextHint.flipArc = flipMap;
    else delete nextHint.flipArc;
    if (Object.keys(nextHint).length > 0) hints[hintKey] = nextHint;
    else delete hints[hintKey];
    ctx.edit({ type: "set_view_properties", viewId: view.id, props: { circuitGraphics: { ...cur, hints } } as ViewProps });
  },
  /** Aims, resizes, curves, re-attaches, or repositions a circuit's home run arrow & label (relative to its host device so it auto-follows moves). Pass `null` to reset. */
  setHomeRun(ctx: ScriptContext, viewRef: string, linkId: string, spec: HomeRunSpec | null): void {
    const view = onWorking(ctx, "documents.setHomeRun", (m) => viewIn(m, viewRef, "plan view"));
    const cur = ((view.props as { readonly circuitGraphics?: Record<string, unknown> } | undefined)?.circuitGraphics ?? {}) as Record<string, unknown>;
    const hints = { ...((cur.hints as Record<string, Record<string, unknown>> | undefined) ?? {}) };
    const hint = { ...(hints[linkId] ?? {}) };
    if (spec === null) {
      delete hint.homeRun;
    } else {
      const hr: Record<string, unknown> = {};
      if (spec.member !== undefined) hr.memberId = spec.member;
      if (spec.tipOffset !== undefined) hr.tipOffset = { x: Math.round(mm(spec.tipOffset.x, "Home run tip offset x")), y: Math.round(mm(spec.tipOffset.y, "Home run tip offset y")) };
      if (spec.bendOffset !== undefined) hr.bendOffset = { x: Math.round(mm(spec.bendOffset.x, "Home run bend offset x")), y: Math.round(mm(spec.bendOffset.y, "Home run bend offset y")) };
      if (spec.labelOffset !== undefined) hr.labelOffset = { x: Math.round(mm(spec.labelOffset.x, "Home run label offset x")), y: Math.round(mm(spec.labelOffset.y, "Home run label offset y")) };
      if (Object.keys(hr).length > 0) hint.homeRun = hr;
      else delete hint.homeRun;
    }
    if (Object.keys(hint).length > 0) hints[linkId] = hint;
    else delete hints[linkId];
    ctx.edit({ type: "set_view_properties", viewId: view.id, props: { circuitGraphics: { ...cur, hints } } as ViewProps });
  },
  /** Repositions (or resets with `null`) a switch-leg designation ("a", "b") relative to its member device in typed length units. */
  setSwitchLegLabelOffset(
    ctx: ScriptContext,
    viewRef: string,
    hintKey: string,
    memberId: string,
    offset: { readonly x: Measure; readonly y: Measure } | null,
  ): void {
    const view = onWorking(ctx, "documents.setSwitchLegLabelOffset", (m) => viewIn(m, viewRef, "plan view"));
    const cur = ((view.props as { readonly circuitGraphics?: Record<string, unknown> } | undefined)?.circuitGraphics ?? {}) as Record<string, unknown>;
    const hints = { ...((cur.hints as Record<string, Record<string, unknown>> | undefined) ?? {}) };
    const hint = { ...(hints[hintKey] ?? {}) };
    const offsets = { ...((hint.memberLabelOffsets as Record<string, unknown> | undefined) ?? {}) };
    if (offset === null) {
      delete offsets[memberId];
    } else {
      offsets[memberId] = { x: Math.round(mm(offset.x, "Switch-leg label offset x")), y: Math.round(mm(offset.y, "Switch-leg label offset y")) };
    }
    if (Object.keys(offsets).length > 0) hint.memberLabelOffsets = offsets;
    else delete hint.memberLabelOffsets;
    if (Object.keys(hint).length > 0) hints[hintKey] = hint;
    else delete hints[hintKey];
    ctx.edit({ type: "set_view_properties", viewId: view.id, props: { circuitGraphics: { ...cur, hints } } as ViewProps });
  },
  /** Combines (or splits with `null`) branch circuits on the same panel into a shared-neutral Multi-Wire Branch Circuit (MWBC, NEC 210.4) multi-arrowhead home run. */
  setMwbcGroup(ctx: ScriptContext, viewRef: string, linkIds: readonly string[], groupName: string | null): void {
    const view = onWorking(ctx, "documents.setMwbcGroup", (m) => viewIn(m, viewRef, "plan view"));
    const cur = ((view.props as { readonly circuitGraphics?: Record<string, unknown> } | undefined)?.circuitGraphics ?? {}) as Record<string, unknown>;
    const hints = { ...((cur.hints as Record<string, Record<string, unknown>> | undefined) ?? {}) };
    const trimmed = groupName?.trim() || undefined;
    for (const id of linkIds) {
      const hint = { ...(hints[id] ?? {}) };
      if (trimmed) hint.mwbcGroup = trimmed;
      else delete hint.mwbcGroup;
      if (Object.keys(hint).length > 0) hints[id] = hint;
      else delete hints[id];
    }
    ctx.edit({ type: "set_view_properties", viewId: view.id, props: { circuitGraphics: { ...cur, hints } } as ViewProps });
  },
  /**
   * Updates an existing tag in place: reassign its host `element`, swap or clear its
   * `styleId` (`null` clears), change `template`/`fields`, move `at`/`elbow`/`anchorT`/`anchorPoint`,
   * or toggle `leader`, `mask`, `textSizeMm`, and `showDetailRef` (`SEE DETAIL`).
   */
  updateTag(
    ctx: ScriptContext,
    tagId: string,
    changes: {
      readonly element?: string;
      readonly at?: { readonly x: Measure; readonly y: Measure };
      readonly template?: TagSpecOf["template"];
      readonly fields?: readonly string[] | null;
      readonly styleId?: string | null;
      readonly leader?: boolean;
      readonly leaderOverride?: boolean | null;
      readonly mask?: boolean | null;
      readonly textSizeMm?: number | null;
      readonly elbow?: "auto" | { readonly x: Measure; readonly y: Measure } | null;
      readonly anchorT?: number | null;
      readonly anchorPoint?: { readonly x: Measure; readonly y: Measure } | null;
      /** Set a free end in view coordinates, or null to restore the host attachment. */
      readonly freeEnd?: { readonly x: Measure; readonly y: Measure } | null;
      readonly showDetailRef?: boolean;
      readonly detailViewId?: string | null;
    },
  ): void {
    const cur = onWorking(ctx, "documents.updateTag", (m) => {
      const el = m.elements[tagId];
      if (!el || el.kind !== "drawing_item" || el.shape !== "tag" || !el.tag) {
        throw new ScriptRunError(`No tag "${tagId}" on this model.`);
      }
      return el.tag;
    });
    const nextTag: Record<string, unknown> = {
      ...cur,
      ...(changes.element !== undefined ? { elementId: changes.element } : {}),
      ...(changes.template !== undefined ? { template: changes.template } : {}),
      ...(changes.leader !== undefined ? { leader: changes.leader } : {}),
      ...(changes.showDetailRef !== undefined ? { showDetailRef: changes.showDetailRef } : {}),
    };
    if (changes.fields === null) delete nextTag.fields;
    else if (changes.fields !== undefined) nextTag.fields = [...changes.fields];
    if (changes.styleId === null) delete nextTag.styleId;
    else if (changes.styleId !== undefined) nextTag.styleId = changes.styleId;
    if (changes.leaderOverride === null) delete nextTag.leaderOverride;
    else if (changes.leaderOverride !== undefined) nextTag.leaderOverride = changes.leaderOverride;
    if (changes.mask === null) delete nextTag.mask;
    else if (changes.mask !== undefined) nextTag.mask = changes.mask;
    if (changes.textSizeMm === null) delete nextTag.textSizeMm;
    else if (changes.textSizeMm !== undefined) nextTag.textSizeMm = changes.textSizeMm;
    if (changes.elbow === null) delete nextTag.elbow;
    else if (changes.elbow === "auto") nextTag.elbow = "auto";
    else if (changes.elbow !== undefined) nextTag.elbow = { x: mm(changes.elbow.x, "Tag elbow x"), y: mm(changes.elbow.y, "Tag elbow y") };
    if (changes.freeEnd === null) delete nextTag.freeEnd;
    else if (changes.freeEnd !== undefined) nextTag.freeEnd = { x: mm(changes.freeEnd.x, "Leader end x"), y: mm(changes.freeEnd.y, "Leader end y") };
    if (changes.anchorT === null) delete nextTag.anchorT;
    else if (changes.anchorT !== undefined) nextTag.anchorT = changes.anchorT;
    if (changes.anchorPoint === null) delete nextTag.anchorPoint;
    else if (changes.anchorPoint !== undefined) nextTag.anchorPoint = { x: mm(changes.anchorPoint.x, "Tag anchor x"), y: mm(changes.anchorPoint.y, "Tag anchor y") };
    if (changes.detailViewId === null) delete nextTag.detailViewId;
    else if (changes.detailViewId !== undefined) nextTag.detailViewId = changes.detailViewId;

    ctx.edit({
      type: "update_drawing_item",
      itemId: tagId,
      ...(changes.at ? { points: [{ x: mm(changes.at.x, "Tag x"), y: mm(changes.at.y, "Tag y") }] } : {}),
      tag: nextTag as Extract<Command, { type: "update_drawing_item" }>["tag"],
    });
  },
  /** Batch-assigns (or clears with `null`) a named Tag Style across one or more existing tags. */
  assignTagStyle(ctx: ScriptContext, tagIds: string | readonly string[], styleId: string | null): number {
    const ids = typeof tagIds === "string" ? [tagIds] : tagIds;
    for (const id of ids) {
      documents.updateTag(ctx, id, { styleId });
    }
    return ids.length;
  },
  /**
   * Keeps the tags on something you replace: points every tag on `from`, in every view, at `to`, and leaves the rest
   * of each tag as it is (view, place, style, words set by hand, leader). Do it after drawing the replacement and
   * before deleting the old element, because a deleted element's tags go with it. A leader dot placed along a run
   * lands at the nearest place on the new one. Name the replacement: nothing is matched up for you. All or none:
   * it refuses a replacement of another kind, or one that a tag's own view doesn't show. `tags` moves only those.
   */
  retargetTags(ctx: ScriptContext, spec: RetargetTagsSpec): readonly RetargetedTagReport[] {
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError("documents.retargetTags takes { from, to, tags? }.");
    assertKnownOptions(spec, RETARGET_TAGS_OPTIONS, "documents.retargetTags");
    const { from: source, to, tags } = spec;
    const from = typeof source === "string" ? [source] : source;
    const idGiven = (value: unknown) => typeof value === "string" && value.trim().length > 0;
    if (!Array.isArray(from) || from.length === 0 || !from.every(idGiven)) throw new ScriptRunError("documents.retargetTags needs the element being replaced in `from`.");
    if (!idGiven(to)) throw new ScriptRunError("documents.retargetTags needs a replacement element id in `to`.");
    if (tags !== undefined && (!Array.isArray(tags) || !tags.every(idGiven))) throw new ScriptRunError("documents.retargetTags takes a list of tag ids in `tags`. Leave it out to move all tags.");
    const plan = onCompleteWorking(ctx, "documents.retargetTags", (m) => planTagRetarget(m, { from, to, ...(tags !== undefined ? { tagIds: tags } : {}) }), "documents.retargetTags moves the tags in every view, so it needs reads: { all: true }.");
    if ("refusal" in plan) throw new ScriptRunError(`documents.retargetTags: ${plan.refusal}`);
    for (const { id, tag } of plan.tags) ctx.edit({ type: "update_drawing_item", itemId: id, tag });
    return plan.tags.map(({ id, ownerId, viewName, fromId, printed, prints }) => ({ tagId: id, viewId: ownerId, view: viewName, from: fromId, printed, prints }));
  },
  /** With perpendicular, move the head onto a rectangular part's face normal and draw a single straight leader. */
  moveTag(ctx: ScriptContext, tagId: string, at: { readonly x: Measure; readonly y: Measure }, opts?: { readonly leader?: boolean; readonly perpendicular?: boolean }): void {
    const nx = mm(at.x, "Tag x");
    const ny = mm(at.y, "Tag y");
    const { existing, snap } = onWorking(ctx, "documents.moveTag", (m) => {
      const el = m.elements[tagId];
      if (!el || el.kind !== "drawing_item" || el.shape !== "tag") throw new ScriptRunError(`No tag "${tagId}" on this model.`);
      if (!opts?.perpendicular) return { existing: el, snap: null };
      if (opts.leader === false) throw new ScriptRunError("A perpendicular tag needs a leader. Omit leader: false.");
      const move = perpendicularTagMove(m, el, { x: nx, y: ny });
      if (!move) throw new ScriptRunError("Choose a plan tag on a rectangular part and move it outside the face to draw a perpendicular leader.");
      return { existing: el, snap: move };
    });
    if (snap) {
      ctx.edit({ type: "update_drawing_item", itemId: tagId, ...snap });
      return;
    }
    const oldHead = existing.points[0];
    const translatedElbow =
      existing.tag?.elbow && existing.tag.elbow !== "auto" && oldHead
        ? {
            x: Math.round((existing.tag.elbow.x + (nx - oldHead.x)) * 1000) / 1000,
            y: Math.round((existing.tag.elbow.y + (ny - oldHead.y)) * 1000) / 1000,
          }
        : existing.tag?.elbow;
    ctx.edit({
      type: "update_drawing_item",
      itemId: tagId,
      points: [{ x: nx, y: ny }],
      ...(opts?.leader !== undefined && existing.tag
        ? { tag: { ...existing.tag, leader: opts.leader, ...(translatedElbow ? { elbow: translatedElbow } : {}) } }
        : {}),
    });
  },
  /**
   * Every text label rendered on a plan view (paper mm, including rotated tags
   * and laid-out text blocks) plus any colliding pairs, so a script can verify
   * legibility and move overlapping tags. A printed load designator carries
   * its loadPointId even when several loads share a plan position.
   */
  planLabels(ctx: ScriptContext, viewRef: string): {
    readonly viewId: string;
    readonly scale: number;
    readonly labels: readonly {
      readonly text: string;
      readonly loadPointId?: string;
      readonly at: { readonly xMm: number; readonly yMm: number };
      readonly sizeMm: number;
      readonly anchor: "start" | "middle" | "end";
      readonly box: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
    }[];
    readonly overlaps: readonly { readonly a: string; readonly b: string; readonly overlapAreaMm2: number }[];
  } {
    return onWorking(ctx, "documents.planLabels", (m) => {
      const v = viewIn(m, viewRef, "planLabels");
      const { scene, frame } = buildViewScene(m, v.id, [], { traceSources: true });
      const r2 = (n: number) => Math.round(n * 100) / 100;
      const rotatedBounds = (
        origin: { readonly x: number; readonly y: number },
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        deg: number,
      ) => {
        if (!deg) return { minX: r2(x0), minY: r2(y0), maxX: r2(x1), maxY: r2(y1) };
        const rad = (deg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const corners = [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ] as const;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const [cx, cy] of corners) {
          const dx = cx - origin.x;
          const dy = cy - origin.y;
          const rx = origin.x + dx * c - dy * s;
          const ry = origin.y + dx * s + dy * c;
          if (rx < minX) minX = rx;
          if (ry < minY) minY = ry;
          if (rx > maxX) maxX = rx;
          if (ry > maxY) maxY = ry;
        }
        return { minX: r2(minX), minY: r2(minY), maxX: r2(maxX), maxY: r2(maxY) };
      };
      const labels: {
        readonly text: string;
        readonly loadPointId?: string;
        readonly at: { readonly xMm: number; readonly yMm: number };
        readonly sizeMm: number;
        readonly anchor: "start" | "middle" | "end";
        readonly box: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
      }[] = scene.primitives
        .filter((p): p is Extract<typeof p, { kind: "text" }> => p.kind === "text")
        .map((p) => {
          const w = Math.max(p.size * 0.65, p.text.length * p.size * 0.6);
          const x0 = p.anchor === "start" ? p.at.x : p.anchor === "end" ? p.at.x - w : p.at.x - w / 2;
          const y0 = p.at.y - p.size;
          const x1 = x0 + w;
          const y1 = p.at.y + p.size * 0.25;
          const id = p.source?.elementId;
          return {
            text: p.text,
            ...(id && m.elements[id]?.kind === "load_point" ? { loadPointId: id } : {}),
            at: { xMm: r2(p.at.x), yMm: r2(p.at.y) },
            sizeMm: p.size,
            anchor: p.anchor,
            box: rotatedBounds(p.at, x0, y0, x1, y1, p.rotate ?? 0),
          };
        });
      for (const block of scene.textBlocks ?? []) {
        for (const line of block.layout.lines) {
          const text = line.pieces.map((pc) => pc.text).join("").trim();
          if (!text) continue;
          const x0 = block.origin.x + line.left;
          const y0 = block.origin.y + line.top;
          const x1 = block.origin.x + line.right;
          const y1 = block.origin.y + line.top + line.height;
          labels.push({
            text,
            at: { xMm: r2(x0), yMm: r2(block.origin.y + line.baseline) },
            sizeMm: r2(line.height),
            anchor: "start",
            box: rotatedBounds(block.origin, x0, y0, x1, y1, block.rotation),
          });
        }
      }
      const overlaps: { readonly a: string; readonly b: string; readonly overlapAreaMm2: number }[] = [];
      for (const [i, a] of labels.entries()) {
        for (let j = i + 1; j < labels.length; j++) {
          const b = labels[j];
          if (!b) continue;
          const ox = Math.min(a.box.maxX, b.box.maxX) - Math.max(a.box.minX, b.box.minX);
          const oy = Math.min(a.box.maxY, b.box.maxY) - Math.max(a.box.minY, b.box.minY);
          if (ox > 0.1 && oy > 0.1) {
            overlaps.push({ a: a.text, b: b.text, overlapAreaMm2: r2(ox * oy) });
          }
        }
      }
      return { viewId: v.id, scale: frame.scale, labels, overlaps };
    });
  },
  /** Gives elements a keynote (its key, "P1"): a keynote tag on a view prints it and the sheet's keynote list words it. */
  keynote(ctx: ScriptContext, elementIds: readonly string[], key: string): void {
    editElementValues(ctx, elementIds, { [KEYNOTE_FIELD]: key });
  },
  /** Places a keynote (Plan Reference Note) tag on an element in a view, optionally assigning `spec.key` first; returns the tag id. */
  keynoteTag(ctx: ScriptContext, spec: KeynoteTagSpec): string {
    if (spec.key !== undefined) {
      documents.keynote(ctx, [spec.element], spec.key);
    }
    return documents.tag(ctx, {
      id: spec.id ?? ctx.id("ktag"),
      view: spec.view,
      element: spec.element,
      at: spec.at,
      template: "fields",
      fields: [KEYNOTE_FIELD],
      ...(spec.freeEnd !== undefined ? { freeEnd: spec.freeEnd } : {}),
      leader: spec.leader ?? true,
      ...(spec.elbow !== undefined ? { elbow: spec.elbow } : {}),
      ...(spec.mask !== undefined ? { mask: spec.mask } : {}),
      ...(spec.textSizeMm !== undefined ? { textSizeMm: spec.textSizeMm } : {}),
    });
  },
  /** Places a live sheet Keynote List (Plan Reference Notes table) onto a sheet. By default it lists the visible keys on that sheet. */
  keynoteList(
    ctx: ScriptContext,
    sheetRef: string,
    at: { readonly x: Measure; readonly y: Measure },
    opts: KeynoteListOptions,
  ): string {
    const sheetId = onWorking(ctx, "documents.keynoteList", (m) => resolveSheetElement(ctx, m, sheetRef).id);
    const itemId = opts.id ?? ctx.id("keynotes");
    const title = opts.title ?? "PLAN REFERENCE NOTES (KEYNOTES)";
    ctx.edit({
      type: "add_field_block",
      itemId,
      sheetId,
      at: { x: measureIn(at.x, "mm"), y: measureIn(at.y, "mm") },
      ...(opts.textSize !== undefined ? { textSize: measureIn(opts.textSize, "mm") } : { textSize: 2.0 }),
      block: {
        template: title,
        title,
        table: {
          kind: "keynotes",
          sheetId,
          table: {
            id: opts.tableId ?? "project:keynotes",
            revision: 1,
            name: opts.tableName ?? title,
            keynotes: opts.keynotes.map((k) => ({
              key: k.key,
              text: k.text,
              ...(k.group !== undefined ? { group: k.group } : {}),
            })),
          },
          ...(opts.keyScope !== undefined ? { keyScope: opts.keyScope } : {}),
          ...(opts.keyBadge !== undefined ? { keyBadge: opts.keyBadge } : {}),
          ...(opts.showGroups !== undefined ? { showGroups: opts.showGroups } : {}),
          ...(opts.showColumnHeaders !== undefined ? { showColumnHeaders: opts.showColumnHeaders } : {}),
          ...(opts.graphics !== undefined ? { graphics: opts.graphics } : {}),
        },
      },
    });
    return itemId;
  },
  /** Compare exact descriptions printed for the same key and table ID across selected live sheets. */
  checkKeynoteConsistency,
  /** Updates an existing live sheet Keynote List's title, dictionary rows, badge shape, group/header toggles, or table graphics in place. */
  updateKeynoteList(
    ctx: ScriptContext,
    itemId: string,
    changes: UpdateKeynoteListOptions,
  ): void {
    const hasKeynotePatch = Boolean(changes.upsertKeynotes?.length || changes.removeKeynotes?.length || changes.keynoteReplace?.length);
    if (changes.keynotes !== undefined && hasKeynotePatch) {
      throw new Error("documents.updateKeynoteList: pass either full keynotes or targeted patch fields (upsertKeynotes/removeKeynotes/keynoteReplace), not both.");
    }
    const hasTableLayoutChange =
      changes.tableName !== undefined ||
      changes.keynotes !== undefined ||
      changes.keyScope !== undefined ||
      changes.keyBadge !== undefined ||
      changes.showGroups !== undefined ||
      changes.showColumnHeaders !== undefined;
    if (hasKeynotePatch && !hasTableLayoutChange) {
      // Pure kernel-level keyed patch: no full table replacement required.
      ctx.edit({
        type: "edit_field_block",
        itemId,
        ...(changes.title !== undefined ? { title: changes.title, template: changes.title } : {}),
        keynotePatch: {
          ...(changes.upsertKeynotes ? { upsert: changes.upsertKeynotes } : {}),
          ...(changes.removeKeynotes ? { remove: changes.removeKeynotes } : {}),
          ...(changes.keynoteReplace ? { replace: changes.keynoteReplace } : {}),
        },
        ...(changes.graphics !== undefined ? { graphics: changes.graphics } : {}),
      });
      return;
    }
    const cur = onWorking(ctx, "documents.updateKeynoteList", (m) => {
      const el = m.elements[itemId];
      if (!el || el.kind !== "drawing_item" || el.shape !== "field_block" || el.block?.table?.kind !== "keynotes") {
        throw new Error(`No live keynote list drawing item "${itemId}" in the script's reads.`);
      }
      return el.block.table;
    });
    const keyScope = changes.keyScope ?? cur.keyScope;
    const nextKeyBadge = changes.keyBadge !== undefined ? changes.keyBadge : cur.keyBadge;
    const nextShowGroups = changes.showGroups !== undefined ? changes.showGroups : cur.showGroups;
    const nextShowColumnHeaders = changes.showColumnHeaders !== undefined ? changes.showColumnHeaders : cur.showColumnHeaders;
    const nextGraphics = changes.graphics === null ? undefined : changes.graphics !== undefined ? changes.graphics : cur.graphics;
    const baseKeynotes = (changes.keynotes ?? cur.table.keynotes).map((k) => ({
      key: k.key,
      text: k.text,
      ...(k.group !== undefined ? { group: k.group } : {}),
    }));
    const setLayout = () => ctx.edit({
      type: "edit_field_block",
      itemId,
      ...(changes.title !== undefined ? { title: changes.title, template: changes.title } : {}),
      table: {
        kind: "keynotes",
        sheetId: cur.sheetId,
        table: {
          id: cur.table.id,
          revision: cur.table.revision,
          name: changes.tableName ?? changes.title ?? cur.table.name,
          keynotes: baseKeynotes,
        },
        ...(keyScope !== undefined ? { keyScope } : {}),
        ...(nextKeyBadge !== undefined ? { keyBadge: nextKeyBadge } : {}),
        ...(nextShowGroups !== undefined ? { showGroups: nextShowGroups } : {}),
        ...(nextShowColumnHeaders !== undefined ? { showColumnHeaders: nextShowColumnHeaders } : {}),
        ...(nextGraphics !== undefined ? { graphics: nextGraphics } : {}),
      },
      ...(changes.graphics === null ? { graphics: null } : {}),
    });
    if (!hasKeynotePatch) return setLayout();
    // A script can catch a refused row edit. Keep its layout change out of that preview too.
    withWorkingEdits(ctx, "documents.updateKeynoteList", () => {
      setLayout();
      ctx.edit({
        type: "edit_field_block",
        itemId,
        keynotePatch: {
          ...(changes.upsertKeynotes ? { upsert: changes.upsertKeynotes } : {}),
          ...(changes.removeKeynotes ? { remove: changes.removeKeynotes } : {}),
          ...(changes.keynoteReplace ? { replace: changes.keynoteReplace } : {}),
        },
      });
    });
  },
  /** Lists the reusable standard general-notes & specification sets available by discipline so scripts never rewrite boilerplate from scratch. */
  listStandardNoteSets(discipline?: string): readonly StandardNoteSetSummary[] {
    return listStandardNoteSets(discipline);
  },
  /** Places a formatted, code-grounded standard general-notes block from the reusable library onto a sheet or view. `at` is the block's top-left corner: on a sheet, paper millimetres from the sheet's top-left corner (y down); in a view, view coordinates. */
  placeStandardNotes(
    ctx: ScriptContext,
    ownerRef: string,
    setId: string,
    at: { readonly x: Measure; readonly y: Measure },
    opts: FormatStandardNoteOptions & { readonly id?: string; readonly width?: Measure } = {},
  ): string {
    const text = formatStandardNoteSet(setId, opts);
    const itemId = opts.id ?? ctx.id(`notes-${setId}`);
    const paragraphs = text.split("\n").map((line, idx) => ({
      runs: [{ text: line, ...(idx === 0 ? { bold: true } : {}) }],
    }));
    ctx.edit({
      type: "create_text_note",
      itemId,
      ownerId: ownerRef,
      at: { x: measureIn(at.x, "mm"), y: measureIn(at.y, "mm") },
      width: opts.width ? measureIn(opts.width, "mm") : 165,
      paragraphs,
    });
    return itemId;
  },
  /** Creates a static custom-rows schedule view (`source: { kind: "static" }`) that places on sheets, renders identically in SVG and PDF, and supports filtering/sorting/totals like any live schedule. */
  staticTable(ctx: ScriptContext, spec: StaticTableSpec): string {
    nameFits("Static table name", spec.name, VIEW_NAME_MAX_CHARS);
    checkStaticColumns(spec.name, spec.columns, onWorking(ctx, "documents.staticTable", (model) => unitSystemOf(model)));
    const viewId = spec.id ?? ctx.id("static-table");
    const columns = spec.columns.map((c) => ({
      id: c.key,
      kind: "field" as const,
      path: c.key,
      heading: c.label,
      ...(c.widthMm !== undefined ? { widthMm: c.widthMm } : {}),
    }));
    const definition: ScheduleDefinitionV2 = {
      name: spec.name,
      source: {
        kind: "static",
        columns: spec.columns.map((c) => ({
          key: c.key,
          label: c.label,
          ...(c.align !== undefined ? { align: c.align } : {}),
          ...(c.widthMm !== undefined ? { widthMm: c.widthMm } : {}),
        })),
        rows: spec.rows.map((r) => ({ ...r })),
      },
      columns,
      filters: [],
      sort: [],
      groups: [],
      grandTotals: false,
      itemize: true,
      presentation: { kind: "list" },
      display: {
        textSizeMm: 2.5,
        emptyText: "—",
        ...(spec.graphics ? { graphics: spec.graphics } : {}),
      },
      ...(spec.footerNotes && spec.footerNotes.length > 0 ? { footerNotes: [...spec.footerNotes] } : {}),
    };
    ctx.edit({ type: "create_view", viewId, name: spec.name, viewType: "schedule", props: { scheduleV2: definition } });
    return viewId;
  },
  /**
   * Changes a static table's rows in one undo step: `update` cells of rows picked by index or by cell values,
   * `remove` rows, `add` rows (at `at`), or replace every row with `rows`. Row targets are found in the rows as they
   * stand before the edit. Where the table is placed, its sheet shows the new rows.
   */
  editStaticTable(ctx: ScriptContext, table: string, spec: EditStaticTableSpec): EditStaticTableResult {
    const planned = onWorking(ctx, "documents.editStaticTable", (model) => {
      const view = viewIn(model, table, "static table");
      const def = view.viewType === "schedule" ? storedDefinition(view) : null;
      if (!def || def.source.kind !== "static") throw new ScriptRunError(`${view.name} isn't a static table (documents.staticTable makes one). A schedule of elements changes with documents.editScheduleCells.`);
      const source = def.source;
      const keys = new Set(source.columns.map((c) => c.key));
      const patches = spec.update ?? [];
      const removals = spec.remove ?? [];
      const additions = spec.add ?? [];
      if (spec.rows !== undefined && (patches.length > 0 || removals.length > 0 || additions.length > 0)) throw new ScriptRunError("Give either rows (every row) or update/remove/add, not both.");
      if (spec.rows === undefined && patches.length === 0 && removals.length === 0 && additions.length === 0) throw new ScriptRunError("Nothing to change: give update, remove, add or rows.");
      let rows: StaticScheduleRow[];
      let removed = source.rows.length;
      const updated = new Set<number>();
      if (spec.rows !== undefined) {
        rows = spec.rows.map((r, i) => staticCells(view.name, keys, r, `rows[${i}]`));
      } else {
        const before = source.rows;
        const next: StaticScheduleRow[] = before.map((r) => ({ ...r }));
        patches.forEach((p, i) => {
          const at = staticRowIndex(view.name, before, p.row, `update[${i}]`);
          updated.add(at);
          next[at] = { ...next[at], ...staticCells(view.name, keys, p.values, `update[${i}]`) };
        });
        const gone = new Set(removals.map((r, i) => staticRowIndex(view.name, before, r, `remove[${i}]`)));
        // Two selectors can identify the same original row. Count it once, as removed if it is gone.
        removed = gone.size;
        for (const i of gone) updated.delete(i);
        rows = next.filter((_, i) => !gone.has(i));
        const added = additions.map((r, i) => staticCells(view.name, keys, r, `add[${i}]`));
        const at = spec.at ?? rows.length;
        if (!Number.isInteger(at) || at < 0 || at > rows.length) throw new ScriptRunError(`at: rows can go at 0 to ${rows.length}, not ${at}.`);
        rows.splice(at, 0, ...added);
      }
      return { viewId: view.id, definition: { ...def, source: { ...source, rows } }, result: { viewId: view.id, rows: rows.length, updated: updated.size, removed, added: spec.rows === undefined ? additions.length : rows.length } };
    });
    ctx.edit({ type: "set_view_properties", viewId: planned.viewId, props: { scheduleV2: planned.definition } });
    return planned.result;
  },
  /** Places a multi-column CSI specification / general notes block (`table: { kind: "spec_sheet" }`) onto a sheet with deterministic auto-flow across 2–4 columns. `at` is paper millimetres from the sheet's top-left corner (y down). */
  placeSpecSheet(
    ctx: ScriptContext,
    sheetRef: string,
    at: { readonly x: Measure; readonly y: Measure },
    opts: PlaceSpecSheetOptions,
  ): string {
    const sheetId = onWorking(ctx, "documents.placeSpecSheet", (m) => resolveSheetElement(ctx, m, sheetRef).id);
    const itemId = opts.id ?? ctx.id("spec-sheet");
    const columns = opts.columns ?? 3;
    ctx.edit({
      type: "add_field_block",
      itemId,
      sheetId,
      at: { x: measureIn(at.x, "mm"), y: measureIn(at.y, "mm") },
      ...(opts.textSize !== undefined ? { textSize: measureIn(opts.textSize, "mm") } : { textSize: 2.0 }),
      block: {
        template: opts.title,
        title: opts.title,
        table: {
          kind: "spec_sheet",
          title: opts.title,
          columns,
          ...(opts.columnGapMm !== undefined ? { columnGapMm: opts.columnGapMm } : {}),
          ...(opts.maxHeightMm !== undefined ? { maxHeightMm: opts.maxHeightMm } : {}),
          ...(opts.widthMm !== undefined ? { widthMm: opts.widthMm } : {}),
          sections: opts.sections.map((s) => ({
            ...(s.code !== undefined ? { code: s.code } : {}),
            heading: s.heading,
            paragraphs: [...s.paragraphs],
          })),
          ...(opts.graphics !== undefined ? { graphics: opts.graphics } : {}),
        },
      },
    });
    return itemId;
  },
  /** Places a live, model-driven legend (active system line styles + actual 2D part symbols & live counts) onto a sheet. */
  placeLegend(
    ctx: ScriptContext,
    sheetRef: string,
    at: { readonly x: Measure; readonly y: Measure },
    opts: PlaceLegendOptions = {},
  ): string {
    const sheetId = onWorking(ctx, "documents.placeLegend", (m) => resolveSheetElement(ctx, m, sheetRef).id);
    const itemId = opts.id ?? ctx.id(opts.discipline ? `legend-${opts.discipline}` : "legend");
    const defaultTitle = opts.discipline ? `${opts.discipline.toUpperCase()} LEGEND` : "MODEL LEGEND";
    const title = opts.title ?? defaultTitle;
    ctx.edit({
      type: "add_field_block",
      itemId,
      sheetId,
      at: { x: measureIn(at.x, "mm"), y: measureIn(at.y, "mm") },
      ...(opts.textSize !== undefined ? { textSize: measureIn(opts.textSize, "mm") } : { textSize: 2.0 }),
      block: {
        template: title,
        title,
        table: {
          kind: "legend",
          ...(opts.discipline !== undefined ? { discipline: opts.discipline } : {}),
          ...(opts.includeSystems !== undefined
            ? { includeSystems: typeof opts.includeSystems === "boolean" ? opts.includeSystems : [...opts.includeSystems] }
            : {}),
          ...(opts.includeRiseDrop !== undefined
            ? { includeRiseDrop: typeof opts.includeRiseDrop === "boolean" ? opts.includeRiseDrop : [...opts.includeRiseDrop] }
            : {}),
          ...(opts.riseDropDetail !== undefined ? { riseDropDetail: opts.riseDropDetail } : {}),
          ...(opts.includeParts !== undefined ? { includeParts: opts.includeParts } : {}),
          ...(opts.includeCategories !== undefined ? { includeCategories: [...opts.includeCategories] } : {}),
          ...(opts.excludeSystemIds !== undefined ? { excludeSystemIds: [...opts.excludeSystemIds] } : {}),
          ...(opts.excludeCategories !== undefined ? { excludeCategories: [...opts.excludeCategories] } : {}),
          ...(opts.showQuantities !== undefined ? { showQuantities: opts.showQuantities } : {}),
          ...(opts.groupBy !== undefined ? { groupBy: opts.groupBy } : {}),
          ...(opts.sortBy !== undefined ? { sortBy: opts.sortBy } : {}),
          ...(opts.showDescriptions !== undefined ? { showDescriptions: opts.showDescriptions } : {}),
          ...(opts.lineSeparator !== undefined ? { lineSeparator: opts.lineSeparator } : {}),
          ...(opts.columns !== undefined ? { columns: opts.columns } : {}),
          ...(opts.monochromeLines !== undefined ? { monochromeLines: opts.monochromeLines } : {}),
          ...(opts.graphics !== undefined ? { graphics: opts.graphics } : {}),
        },
      },
    });
    return itemId;
  },
  /** Updates an existing live legend's filters, grouping, sorting, quantities, line styling, or table graphics without replacing it. */
  updateLegend(
    ctx: ScriptContext,
    itemId: string,
    changes: Omit<PlaceLegendOptions, "id" | "textSize" | "graphics"> & { readonly graphics?: SheetTableGraphics | null },
  ): void {
    const cur = onWorking(ctx, "documents.updateLegend", (m) => {
      const el = m.elements[itemId];
      if (!el || el.kind !== "drawing_item" || el.shape !== "field_block" || el.block?.table?.kind !== "legend") {
        throw new Error(`No live legend drawing item "${itemId}" in the script's reads.`);
      }
      return el.block.table;
    });
    const { graphics: graphicsChange, ...restChanges } = changes;
    const merged = { ...cur, ...restChanges };
    const nextGraphics = graphicsChange === null ? undefined : graphicsChange !== undefined ? graphicsChange : cur.graphics;
    ctx.edit({
      type: "edit_field_block",
      itemId,
      ...(changes.title !== undefined ? { title: changes.title, template: changes.title } : {}),
      table: {
        kind: "legend",
        ...(merged.discipline !== undefined ? { discipline: merged.discipline } : {}),
        ...(merged.includeSystems !== undefined
          ? { includeSystems: typeof merged.includeSystems === "boolean" ? merged.includeSystems : [...merged.includeSystems] }
          : {}),
        ...(merged.includeRiseDrop !== undefined
          ? { includeRiseDrop: typeof merged.includeRiseDrop === "boolean" ? merged.includeRiseDrop : [...merged.includeRiseDrop] }
          : {}),
        ...(merged.riseDropDetail !== undefined ? { riseDropDetail: merged.riseDropDetail } : {}),
        ...(merged.includeParts !== undefined ? { includeParts: merged.includeParts } : {}),
        ...(merged.includeCategories !== undefined ? { includeCategories: [...merged.includeCategories] } : {}),
        ...(merged.excludeSystemIds !== undefined ? { excludeSystemIds: [...merged.excludeSystemIds] } : {}),
        ...(merged.excludeCategories !== undefined ? { excludeCategories: [...merged.excludeCategories] } : {}),
        ...(merged.showQuantities !== undefined ? { showQuantities: merged.showQuantities } : {}),
        ...(merged.groupBy !== undefined ? { groupBy: merged.groupBy } : {}),
        ...(merged.sortBy !== undefined ? { sortBy: merged.sortBy } : {}),
        ...(merged.showDescriptions !== undefined ? { showDescriptions: merged.showDescriptions } : {}),
        ...(merged.lineSeparator !== undefined ? { lineSeparator: merged.lineSeparator } : {}),
        ...(merged.columns !== undefined ? { columns: merged.columns } : {}),
        ...(merged.monochromeLines !== undefined ? { monochromeLines: merged.monochromeLines } : {}),
        ...(nextGraphics !== undefined ? { graphics: nextGraphics } : {}),
      },
      ...(graphicsChange === null ? { graphics: null } : {}),
    });
  },
  /** Places a live calculation sheet table block (rendered identically in browser and PDF) onto a sheet. */
  placeCalcBlock(
    ctx: ScriptContext,
    sheetRef: string,
    templateId: string,
    at: { readonly x: Measure; readonly y: Measure },
    opts: PlaceCalcBlockOptions = {},
  ): string {
    const sheetId = onWorking(ctx, "documents.placeCalcBlock", (m) => resolveSheetElement(ctx, m, sheetRef).id);
    const itemId = opts.id ?? ctx.id(`calc-${templateId}`);
    const mergedOptions: Record<string, string | number | boolean> = {
      ...((opts.options ?? {}) as Record<string, string | number | boolean>),
      ...(opts.useBuiltinFallback ? { useBuiltinFallback: true } : {}),
    };
    const hasOptions = Object.keys(mergedOptions).length > 0;
    const title = opts.title;
    const templateCaption = opts.caption ?? title ?? templateId;
    ctx.edit({
      type: "add_field_block",
      itemId,
      sheetId,
      at: { x: measureIn(at.x, "mm"), y: measureIn(at.y, "mm") },
      ...(opts.textSize !== undefined ? { textSize: measureIn(opts.textSize, "mm") } : { textSize: 1.9 }),
      block: {
        template: templateCaption,
        ...(title !== undefined ? { title } : {}),
        ...(opts.subjectId !== undefined ? { subjectId: opts.subjectId } : {}),
        calc: {
          template: templateId,
          ...(hasOptions ? { options: mergedOptions } : {}),
        },
        ...(opts.graphics !== undefined ? { graphics: opts.graphics } : {}),
      },
    });
    return itemId;
  },
  /**
   * Places design options side by side on a sheet as a live calculation block: the options are stored on the block,
   * and each time the sheet is drawn the comparison runs on the model as it stands (an edit reprints it, an undo
   * prints it as before). First cost reads "not compared" on a sheet, since prices are private: price with
   * `checks.compareOptions` and your own book.
   */
  placeOptionComparison(ctx: ScriptContext, sheetRef: string, spec: PlaceOptionComparisonSpec): string {
    const read = placeOptionComparisonSpec("documents.placeOptionComparison", spec);
    return documents.placeCalcBlock(ctx, sheetRef, DESIGN_OPTION_SHEET_ID, read.spec.at, {
      ...(read.spec.id !== undefined ? { id: read.spec.id } : {}),
      title: read.spec.title ?? "DESIGN OPTIONS SIDE BY SIDE",
      options: read.options,
    });
  },
  /**
   * A design value report: each design decision you pick (its Storybook record, and the two states it was
   * chosen between: `"model"` or a `ScenarioOverlay`) with its first cost change (your own price book), annual
   * energy change (`thermal.compareScenarios`), annual energy cost change (your own energy price) and simple
   * payback, all from one model revision. A column that can't be read is `notCompared` with the reason; no
   * saving is reported as such, never infinite. Totals name the decisions left out. Reads the whole model;
   * writes nothing and stores no price.
   */
  designValue(ctx: ScriptContext, spec: DesignValueSpec): DesignValueLedger {
    return designValue(ctx, spec);
  },
  /** Puts the design value report on a sheet as a live calculation block: decisions stored on the block, read from the model each time it is drawn. Amounts print only with `showAmounts: true`. Returns the block id. */
  placeDesignValue(ctx: ScriptContext, sheetRef: string, spec: PlaceDesignValueSpec): string {
    const read = placeDesignValueSpec("documents.placeDesignValue", spec);
    return documents.placeCalcBlock(ctx, sheetRef, DESIGN_VALUE_SHEET_ID, read.spec.at, {
      ...(read.spec.id !== undefined ? { id: read.spec.id } : {}),
      title: read.spec.title ?? "DESIGN VALUE REPORT",
      options: read.options,
      graphics: { maxWidthMm: 222 },
    });
  },
  /**
   * Places one meter's measured series (or a stored `mechanical.measured_energy` model record via `recordId`) on a sheet
   * as a live calculation block against the model's analytical annual estimate (#2297): each month's predicted, measured,
   * difference and percent, totals of the months compared, optional opt-in degree-day weather-normalized table, MEP system
   * links, black-on-white text bars, weather check, months not compared and why, and the source of every reading.
   * When bound via `recordId`, updating the stored record with `thermal.saveMeasuredSeries` reprints the live block.
   */
  placeMeasuredEnergy(ctx: ScriptContext, sheetRef: string, spec: PlaceMeasuredEnergySpec): string {
    const read = placeMeasuredEnergySpec("documents.placeMeasuredEnergy", spec);
    return documents.placeCalcBlock(ctx, sheetRef, MEASURED_ENERGY_SHEET_ID, read.spec.at, {
      ...(read.spec.id !== undefined ? { id: read.spec.id } : {}),
      title: read.spec.title ?? "MEASURED AGAINST PREDICTED ENERGY",
      options: read.options,
    });
  },
  /** Updates a live calculation block's configurable options (e.g. `hunterCurve`, `supplyPsi`, `maxVelocityFps`, `maxFrictionPsi`, `useBuiltinFallback`) and optional `graphics` (`null` resets). */
  updateCalcBlock(
    ctx: ScriptContext,
    itemId: string,
    changes: Pick<PlaceCalcBlockOptions, "title" | "subjectId" | "useBuiltinFallback" | "options"> & { readonly graphics?: SheetTableGraphics | null },
  ): void {
    const calc = onWorking(ctx, "documents.updateCalcBlock", (m) => {
      const el = m.elements[itemId];
      if (!el || el.kind !== "drawing_item" || el.shape !== "field_block" || !el.block?.calc) {
        throw new Error(`No live calculation block "${itemId}" in the script's reads.`);
      }
      return el.block.calc;
    });
    const nextOptions: Record<string, string | number | boolean> = {
      ...((calc.options ?? {}) as Record<string, string | number | boolean>),
      ...((changes.options ?? {}) as Record<string, string | number | boolean>),
      ...(changes.useBuiltinFallback !== undefined ? { useBuiltinFallback: changes.useBuiltinFallback } : {}),
    };
    ctx.edit({
      type: "edit_field_block",
      itemId,
      ...(changes.title !== undefined ? { title: changes.title } : {}),
      ...(changes.subjectId !== undefined ? { subjectId: changes.subjectId } : {}),
      calc: {
        template: calc.template,
        ...(Object.keys(nextOptions).length > 0 ? { options: nextOptions } : {}),
      },
      ...(changes.graphics !== undefined ? { graphics: changes.graphics } : {}),
    });
  },
  /** Places a live printable sheet chart (e.g. `"plumbing.hunter_curve"` or `"plumbing.friction_loss_chart"`) on `sheet` within `[x, y, width, height]` (paper units); returns the item id. */
  placeChart(
    ctx: ScriptContext,
    sheet: string,
    chart: string,
    box: { readonly x: Measure; readonly y: Measure; readonly width: Measure; readonly height: Measure },
    options?: { readonly id?: string; readonly title?: string; readonly params?: Readonly<Record<string, string | number | boolean>> },
  ): string {
    const sheetId = onWorking(ctx, "documents.placeChart", (m) => resolveSheetElement(ctx, m, sheet).id);
    const x = measureIn(box.x, "mm");
    const y = measureIn(box.y, "mm");
    const w = measureIn(box.width, "mm");
    const h = measureIn(box.height, "mm");
    const itemId = options?.id ?? ctx.id("fig");
    ctx.edit({
      type: "add_drawing_item",
      itemId,
      ownerId: sheetId,
      shape: "figure",
      points: [{ x, y }, { x: x + w, y: y + h }],
      figure: {
        kind: "chart",
        chart,
        ...(options?.title ? { title: options.title } : {}),
        ...(options?.params && Object.keys(options.params).length > 0 ? { params: { ...options.params } } : {}),
      },
    });
    return itemId;
  },
  /** Returns every detail view linked to an element or system (with sheet/detail number `refCode`, e.g. `"1/P-501"`). */
  linkedDetails(ctx: ScriptContext, elementId: string): readonly LinkedDetailRef[] {
    return onWorking(ctx, "documents.linkedDetails", (m) => detailsLinkedToElement(m, elementId));
  },
  /** Returns every model element and system linked to a detail view. */
  detailLinkedElements(ctx: ScriptContext, detailViewId: string): readonly LinkedDetailElementRef[] {
    return onWorking(ctx, "documents.detailLinkedElements", (m) => elementsLinkedToDetail(m, detailViewId));
  },
  /**
   * Inspects the rendered paper-space bounding boxes of every viewport, expanded
   * calculation table, live legend, and sheet note on a sheet, reporting any
   * overlapping pairs or items encroaching on the margins/title block. Boxes
   * are paper millimetres from the sheet's top-left corner, y down (`xMm`,
   * `yMm` are a box's top-left), the frame `documents.place` and sheet notes use.
   * `drawingArea` is the sheet's drawing area as every check uses it (inside the
   * border, left of or above the title block, less a 6 mm clear band), with the
   * same 0.5 mm tolerance as the warning an edit gets and Print Proof's
   * `viewport_overhang`.
   */
  inspectSheetLayout(ctx: ScriptContext, sheetRef: string): SheetLayoutInspection {
    return onWorking(ctx, "documents.inspectSheetLayout", (model) => {
      const sheet = resolveSheetElement(ctx, model, sheetRef);
      const scene = buildSheetSceneFor(model, sheet.id, { projectName: "" });
      const r2 = (n: number) => Math.round(n * 100) / 100;
      const items: SheetLayoutItemBox[] = [];

      const footprints = new Map<string, ReturnType<typeof viewportPrintBoxes>>();
      for (const { viewport, view, number } of sheetViewports(model, sheet)) {
        const frame = frameForViewport(model, viewport, view);
        const boxes = viewportPrintBoxes(model, viewport, view, number, frame);
        footprints.set(viewport.id, boxes);
        items.push({ id: viewport.id, kind: "viewport", label: view.name, box: paperBox(boxes[0]) });
      }

      for (const { item, box, text } of printedSheetItems(model, sheet, scene)) {
        const spec = item.block;
        const kind: SheetLayoutItemBox["kind"] = !spec ? "note" : spec.table?.kind === "legend" ? "legend" : spec.calc ? "calc" : "block";
        const words = text?.layout.lines[0]?.pieces.map((p) => p.text).join("").trim();
        items.push({
          id: item.id,
          kind,
          label: spec ? spec.title ?? spec.template ?? item.id : words ?? item.id,
          box: { xMm: r2(box.min.x), yMm: r2(box.min.y), widthMm: r2(box.max.x - box.min.x), heightMm: r2(box.max.y - box.min.y) },
        });
      }

      const overlaps: { readonly a: string; readonly b: string; readonly overlapAreaMm2: number }[] = [];
      const occupied = items.map(({ id, box }) => ({
        id,
        boxes: footprints.get(id) ?? [
          { min: { x: box.xMm, y: box.yMm }, max: { x: box.xMm + box.widthMm, y: box.yMm + box.heightMm } },
        ],
      }));
      for (const [i, a] of occupied.entries()) {
        for (let j = i + 1; j < occupied.length; j++) {
          const b = occupied[j];
          if (!b) continue;
          const hit = printedIntersection(a.boxes, b.boxes);
          if (hit) overlaps.push({ a: a.id, b: b.id, overlapAreaMm2: r2(hit.areaMm2) });
        }
      }

      const tbRow = sheet.props?.titleBlockRow;
      // The same drawing area and tolerance as the warning an edit gets and Print Proof's viewport_overhang (`frameOverhang`).
      const drawingArea = sheetDrawingArea(sheet);
      const orientation = tbRow ? titleBlockOrientationOf(tbRow.definition) : "right";
      const paper = (mmVal: number): string => paperLengthText(mmVal, unitSystemOf(model));
      const outOfBounds: { readonly id: string; readonly reason: string }[] = [];
      for (const item of occupied) {
        const box = {
          min: { x: Math.min(...item.boxes.map((b) => b.min.x)), y: Math.min(...item.boxes.map((b) => b.min.y)) },
          max: { x: Math.max(...item.boxes.map((b) => b.max.x)), y: Math.max(...item.boxes.map((b) => b.max.y)) },
        };
        const side = sidePast(box, drawingArea);
        if (!side) continue;
        const near = side === "left" || side === "top";
        const axis = side === "left" || side === "right" ? "x" : "y";
        const edge = paper((near ? box.min : box.max)[axis]);
        const limit = paper((near ? drawingArea.min : drawingArea.max)[axis]);
        const reason = near
          ? `${side} edge ${edge} < ${limit} margin`
          : side === orientation
            ? `${side} edge ${edge} encroaches on title block (${limit})`
            : `${side} edge ${edge} exceeds drawing area (${limit})`;
        outOfBounds.push({ id: item.id, reason });
      }

      return {
        sheetId: sheet.id,
        sheetNumber: sheet.number,
        paper: { widthMm: r2(scene.paper.x), heightMm: r2(scene.paper.y) },
        drawingArea: {
          xMm: r2(drawingArea.min.x),
          yMm: r2(drawingArea.min.y),
          widthMm: r2(drawingArea.max.x - drawingArea.min.x),
          heightMm: r2(drawingArea.max.y - drawingArea.min.y),
        },
        items,
        overlaps,
        outOfBounds,
      };
    });
  },
  /** Queues a sheet PNG image to be rasterized by the host and attached to `bim_run_script`'s answer (with review markups included by default). Set `save: true` to also persist the PNG to the model's Files page (default false: transient preview only). */
  renderSheet(
    ctx: ScriptContext,
    sheetRef: string,
    opts: {
      readonly label?: string;
      /** Crop to this paper box: millimetres from the sheet's top-left corner, y down. */
      readonly regionMm?: RenderBox;
      readonly includeMarkups?: boolean;
      readonly includeResolvedMarkups?: boolean;
      readonly monochromeSheet?: boolean;
      readonly highlightIds?: readonly string[];
      /** Saved 3D views: draw linked models (the architect's IFC) as halftone context. Default true. */
      readonly linkedModels?: boolean;
      /** Dots per paper inch (default 150). */
      readonly dpi?: number;
      /** The most pixels on the longest side (default 1800). A ceiling, never a target. */
      readonly maxPx?: number;
      /** Pixels wanted on the longest side, instead of `dpi` (up to 400 dpi). */
      readonly longEdgePx?: number;
      /** Save the rendered PNG to the model or copy's Files page and return an authenticated download link (default false: transient preview only). */
      readonly save?: boolean;
      /** Optional file name when `save: true` (e.g. `"M-101-review.png"`). */
      readonly fileName?: string;
    } = {},
  ): ScriptRenderRequest {
    if (opts.fileName !== undefined && opts.save !== true) {
      throw new ScriptRunError("documents.renderSheet: fileName requires save: true.");
    }
    const req = onWorking(ctx, "documents.renderSheet", (model): ScriptRenderRequest => {
      const sheet = resolveSheetElement(ctx, model, sheetRef);
      const scopeTag = sheetNumberingScopeOf(sheet);
      return {
        kind: "sheet",
        targetId: sheet.id,
        label: opts.label ?? (scopeTag ? `Sheet ${sheet.number} [${scopeTag}] (${sheet.title})` : `Sheet ${sheet.number} (${sheet.title})`),
        ...(opts.regionMm ? { regionMm: renderBox(opts.regionMm, "regionMm", false) } : {}),
        includeMarkups: opts.includeMarkups ?? true,
        ...(opts.includeResolvedMarkups ? { includeResolvedMarkups: true } : {}),
        ...(opts.monochromeSheet !== undefined ? { monochromeSheet: opts.monochromeSheet } : {}),
        ...(opts.highlightIds && opts.highlightIds.length > 0 ? { highlightIds: [...opts.highlightIds] } : {}),
        ...(opts.linkedModels === false ? { linkedModels: false } : {}),
        ...renderSize(opts),
      };
    });
    ctx.render(req);
    if (opts.save === true) {
      ctx.export({
        target: "png",
        scope: { kind: "sheet", sheetId: req.targetId },
        label: req.label,
        ...(opts.fileName?.trim() ? { fileName: opts.fileName.trim() } : {}),
        image: pngExportOptionsOf(req),
      });
    }
    return req;
  },
  /**
   * Queues a view PNG image to be rasterized by the host and attached to `bim_run_script`'s answer.
   * `regionMm` is in PAPER mm of the view's printed frame (not model mm). A saved 3D view prints
   * from its camera, clipped to its 3D crop box, with linked models as halftone context.
   * Set `save: true` to also persist the PNG to the model's Files page (default false: transient preview only).
   */
  renderView(
    ctx: ScriptContext,
    viewRef: string,
    opts: {
      readonly label?: string;
      /** Paper millimetres from the image's top-left corner, not model millimetres (use `modelRegion` or `around` to crop by the model). */
      readonly regionMm?: RenderBox;
      readonly modelRegion?: RenderBox;
      readonly around?: readonly string[];
      readonly padding?: Measure;
      readonly highlightIds?: readonly string[];
      /** Draw review markups owned by this view on top of the rendered view (default false). */
      readonly includeMarkups?: boolean;
      /** Include resolved markups when `includeMarkups` is true (default false). */
      readonly includeResolvedMarkups?: boolean;
      /** Render view linework monochrome so coloured markups stand out (default false). */
      readonly monochromeSheet?: boolean;
      /** Saved 3D views: draw linked models (the architect's IFC) as halftone context. Default true. */
      readonly linkedModels?: boolean;
      /** Dots per paper inch (default 150). */
      readonly dpi?: number;
      /** The most pixels on the longest side (default 1800). A ceiling, never a target. */
      readonly maxPx?: number;
      /** Pixels wanted on the longest side, instead of `dpi` (up to 400 dpi). */
      readonly longEdgePx?: number;
      /** Save the rendered PNG to the model or copy's Files page and return an authenticated download link (default false: transient preview only). */
      readonly save?: boolean;
      /** Optional file name when `save: true` (e.g. `"Level-1-Plan.png"`). */
      readonly fileName?: string;
    } = {},
  ): ScriptRenderRequest {
    if (opts.fileName !== undefined && opts.save !== true) {
      throw new ScriptRunError("documents.renderView: fileName requires save: true.");
    }
    const crops = [opts.regionMm, opts.modelRegion, opts.around].filter((c) => c !== undefined).length;
    if (crops > 1) throw new ScriptRunError("documents.renderView takes one crop: regionMm (paper millimetres), modelRegion (model coordinates) or around (element ids).");
    if (opts.around !== undefined && (!Array.isArray(opts.around) || opts.around.length === 0)) throw new ScriptRunError("documents.renderView around is a list of element ids.");
    const req = onWorking(ctx, "documents.renderView", (model): ScriptRenderRequest => {
      const trimmed = viewRef.trim();
      const direct = model.elements[trimmed];
      let view = direct && direct.kind === "view" && !direct.deleted ? direct : undefined;
      if (!view) {
        const lower = trimmed.toLowerCase();
        for (const el of Object.values(model.elements)) {
          if (el.kind === "view" && !el.deleted && el.name.toLowerCase() === lower) {
            view = el;
            break;
          }
        }
      }
      if (!view) throw new ScriptRunError(`View "${viewRef}" was not found.`);
      return {
        kind: "view",
        targetId: view.id,
        label: opts.label ?? `View ${view.name}`,
        ...(opts.regionMm ? { regionMm: renderBox(opts.regionMm, "regionMm", false) } : {}),
        ...(opts.modelRegion ? { modelRegionMm: renderBox(opts.modelRegion, "modelRegion", true) } : {}),
        ...(opts.around ? { aroundIds: [...opts.around], ...(opts.padding ? { aroundPadMm: mm(opts.padding, "padding") } : {}) } : {}),
        ...(opts.highlightIds && opts.highlightIds.length > 0 ? { highlightIds: [...opts.highlightIds] } : {}),
        ...(opts.includeMarkups ? { includeMarkups: true } : {}),
        ...(opts.includeResolvedMarkups ? { includeResolvedMarkups: true } : {}),
        ...(opts.monochromeSheet ? { monochromeSheet: true } : {}),
        ...(opts.linkedModels === false ? { linkedModels: false } : {}),
        ...renderSize(opts),
      };
    });
    ctx.render(req);
    if (opts.save === true) {
      ctx.export({
        target: "png",
        scope: { kind: "view", viewId: req.targetId },
        label: req.label,
        ...(opts.fileName?.trim() ? { fileName: opts.fileName.trim() } : {}),
        image: pngExportOptionsOf(req),
      });
    }
    return req;
  },
  /**
   * Queues a 3D mesh, BIM, CAD or sheet export (`glb`, `obj`, `stl`, `ifc`, `dwg`,
   * `dxf`, `pdf`, or an add-on export target) to be written by the host and returned
   * with a download URL or file path in `bim_run_script`'s answer.
   * IFC writes the whole model, one level (`scope: { level }`), one model view (`scope: { view }`),
   * or chosen rooms, ceilings, slabs, walls (with the doors, windows and openings cut in them),
   * parts, run segments and fittings with `scope: { elements }`.
   */
  exportModel(ctx: ScriptContext, spec: ExportModelSpec = {}): ScriptExportRequest {
    assertKnownOptions(spec, EXPORT_MODEL_OPTIONS, "documents.exportModel");
    const target = (spec.format ?? "glb").trim().toLowerCase();
    if (!target) throw new ScriptRunError('documents.exportModel requires a non-empty format such as "glb", "obj", "stl", "ifc", "dwg", or "dxf".');
    if (target === "pdf" && (!spec.scope || spec.scope === "model" || (!("sheet" in spec.scope) && !("sheets" in spec.scope) && !("sheetSet" in spec.scope) && !("view" in spec.scope)))) {
      throw new ScriptRunError('PDF requires scope: { sheet: "M-101" }, scope: { sheets: ["M-101", "A-101"] }, scope: { sheetSet: "Permit Set" }, or scope: { view: "Floor Plan - Level 1" }.');
    }
    if (target === "png" && (!spec.scope || spec.scope === "model" || (!("sheet" in spec.scope) && !("view" in spec.scope)))) {
      throw new ScriptRunError('PNG requires scope: { sheet: "M-101" } or scope: { view: "Floor Plan - Level 1" }.');
    }
    const isPointFile =
      target === "layout-points-csv"
      || target === "layout-points-dxf"
      || target === "layout-points-landxml"
      || target === "layout-points-geojson"
      || target === "layout-points-gsi";
    if (isPointFile && spec.points === undefined) throw new ScriptRunError(`A layout point file needs its points: documents.exportModel(ctx, { format: "${target}", points: documents.layoutPoints(ctx, { level, include }) }).`);
    if (!isPointFile && spec.points !== undefined) throw new ScriptRunError('points is for format "layout-points-csv", "layout-points-dxf", "layout-points-landxml", "layout-points-geojson", or "layout-points-gsi" only.');
    if (target !== "layout-points-csv" && spec.columns !== undefined) throw new ScriptRunError('columns is for format "layout-points-csv" only.');
    if (isPointFile && spec.scope !== undefined && spec.scope !== "model") throw new ScriptRunError("A layout point file writes the points it is given, not a part of the model: leave scope out.");
    const points = spec.points === undefined ? undefined : layoutPointsForExport(spec.points);
    const isZoneFile = target === "site-zones-geojson" || target === "kml-zones";
    if (isZoneFile && spec.zones === undefined) throw new ScriptRunError(`A site zone file needs its zones: documents.exportModel(ctx, { format: "${target}", zones: civil.safetyZones(ctx) }).`);
    if (!isZoneFile && spec.zones !== undefined) throw new ScriptRunError('zones is for format "site-zones-geojson" or "kml-zones" only.');
    if (isZoneFile && spec.scope !== undefined && spec.scope !== "model") throw new ScriptRunError("A site zone file writes the zones it is given, not a part of the model: leave scope out.");
    const zones = spec.zones === undefined ? undefined : safetyZonesForExport(spec.zones);
    const isBcf = target === "bcf";
    if (!isBcf && spec.questions !== undefined) throw new ScriptRunError('questions is for format "bcf" only.');
    if (!isBcf && spec.findings !== undefined) throw new ScriptRunError('findings is for format "bcf" only.');
    if (isBcf && spec.scope !== undefined && spec.scope !== "model") throw new ScriptRunError('A BCF file writes questions or findings, not a part of the model: leave scope out and name them in questions or findings.');
    if (isBcf && spec.questions !== undefined && spec.findings !== undefined) throw new ScriptRunError("A BCF file carries questions or findings, not both. Export two files.");
    const findings = isBcf && spec.findings !== undefined ? bcfFindingsForExport(ctx, spec.findings) : undefined;
    const questions = isBcf && findings === undefined ? bcfQuestionsForExport(ctx, spec.questions) : undefined;
    const isScheduleCsv = target === "csv";
    if (isScheduleCsv && (!spec.scope || spec.scope === "model" || !("view" in spec.scope))) throw new ScriptRunError('A CSV is written from one schedule: documents.exportModel(ctx, { format: "csv", scope: { view: "<schedule id or name>" } }).');
    const isBomWorkbook = target === "bom-xlsx";
    if (isBomWorkbook && spec.scope !== undefined && spec.scope !== "model") {
      throw new ScriptRunError('A bill of materials workbook is computed on the whole saved revision: leave scope out (or use scope: "model").');
    }
    if (isBomWorkbook) {
      const bomProblem = bomWorkbookOptionsProblem(spec.options);
      if (bomProblem) throw new ScriptRunError(`documents.exportModel (bom-xlsx): ${bomProblem}.`);
    }
    const isMetrics = target === "metrics-json";
    if (!isMetrics && spec.metrics !== undefined) throw new ScriptRunError('metrics is for format "metrics-json" only.');
    if (!isMetrics && (spec.designValue !== undefined || spec.metricSections !== undefined)) throw new ScriptRunError('designValue and metricSections are for format "metrics-json" only.');
    if (isMetrics && spec.scope !== undefined && spec.scope !== "model") throw new ScriptRunError('A metrics package is computed on the whole saved revision: leave scope out.');
    const metrics = isMetrics ? onWorking(ctx, "documents.exportModel", () => checkedMetricSet("documents.exportModel (metrics-json)", spec.metrics)) : undefined;
    const metricSections = isMetrics && (spec.metricSections !== undefined || spec.designValue !== undefined)
      ? onWorking(ctx, "documents.exportModel", () => checkedMetricSections("documents.exportModel (metrics-json)", spec.metricSections, spec.designValue))
      : undefined;
    const isMetricsSeries = target === "metrics-series-json";
    if (!isMetricsSeries && spec.series !== undefined) throw new ScriptRunError('series is for format "metrics-series-json" only.');
    if (isMetricsSeries && spec.scope !== undefined && spec.scope !== "model") throw new ScriptRunError('A metrics milestone series writes the series it is given: leave scope out.');
    const metricsSeries = isMetricsSeries
      ? onWorking(ctx, "documents.exportModel", (model) => {
          if (spec.series === undefined) {
            throw new ScriptRunError('A metrics milestone series export needs its series: documents.exportModel(ctx, { format: "metrics-series-json", series: documents.metricsSeries(ctx) }).');
          }
          if (!metricsPackageSeriesIntact(spec.series)) {
            throw new ScriptRunError("documents.exportModel (metrics-series-json): the metrics milestone series failed integrity checks.");
          }
          if (spec.series.modelId !== model.modelId) {
            throw new ScriptRunError(`documents.exportModel (metrics-series-json): the series belongs to model "${spec.series.modelId}", not "${model.modelId}".`);
          }
          return spec.series;
        })
      : undefined;
    const req = onWorking(ctx, "documents.exportModel", (model): ScriptExportRequest => {
      let scope: ScriptExportRequest["scope"];
      let defaultLabel: string;
      const rawScope = spec.scope ?? "model";
      if (rawScope === "model") {
        scope = { kind: "model" };
        defaultLabel = `Model export (${target.toUpperCase()})`;
      } else if ("level" in rawScope) {
        const wanted = rawScope.level.trim();
        const direct = model.elements[wanted];
        let level = direct && direct.kind === "level" ? direct : undefined;
        if (!level) {
          const lower = wanted.toLowerCase();
          for (const el of Object.values(model.elements)) {
            if (el.kind === "level" && el.name.toLowerCase() === lower) {
              level = el;
              break;
            }
          }
        }
        if (!level) throw new ScriptRunError(`Level "${rawScope.level}" was not found.`);
        scope = { kind: "level", levelId: level.id };
        defaultLabel = `${level.name} (${target.toUpperCase()})`;
      } else if ("view" in rawScope) {
        const v = viewIn(model, rawScope.view, "exportModel");
        // Build it now, so a view that isn't a list schedule is refused before anyone approves the run.
        if (isScheduleCsv) scheduleCsvOfView(model, v, sliceOf(ctx));
        scope = { kind: "view", viewId: v.id };
        defaultLabel = `${v.name} (${target.toUpperCase()})`;
      } else if ("sheetSet" in rawScope) {
        if (target !== "pdf") throw new ScriptRunError("A sheet set requires PDF format.");
        const set = sheetSetIn(model, rawScope.sheetSet);
        if (set.sheetIds.length === 0) {
          throw new ScriptRunError(`Sheet set "${set.name}" has no sheets to export.`);
        }
        if (set.sheetIds.length > MAX_SCRIPT_PDF_SHEETS) {
          throw new ScriptRunError(`Choose 1 to ${MAX_SCRIPT_PDF_SHEETS} sheets for a PDF set.`);
        }
        const sheetIds = set.sheetIds.map((sheetId) => {
          const el = model.elements[sheetId];
          if (!el || el.kind !== "sheet" || el.deleted) {
            throw new ScriptRunError(`Sheet set "${set.name}" lists sheet ${sheetId}, which no longer exists.`);
          }
          return el.id;
        });
        scope = { kind: "sheets", sheetIds };
        defaultLabel = `${set.name} (PDF)`;
      } else if ("sheets" in rawScope) {
        if (target !== "pdf") throw new ScriptRunError("A sheet set requires PDF format.");
        if (!isReadonlyArray(rawScope.sheets) || !rawScope.sheets.length || rawScope.sheets.length > MAX_SCRIPT_PDF_SHEETS) {
          throw new ScriptRunError(`Choose 1 to ${MAX_SCRIPT_PDF_SHEETS} sheets for a PDF set.`);
        }
        const resolvedSheets = rawScope.sheets.map(ref =>
          resolveSheetElement(ctx, model, typeof ref === "string" ? ref : "", " Use a sheet ID or number.", false));
        const dupNumber = duplicatePrintedSheetNumberMessage(resolvedSheets);
        if (dupNumber) throw new ScriptRunError(dupNumber);
        const sheetIds = resolvedSheets.map(s => s.id);
        scope = { kind: "sheets", sheetIds };
        defaultLabel = `${sheetIds.length} sheets (PDF)`;
      } else if ("sheet" in rawScope) {
        const sheet = resolveSheetElement(ctx, model, rawScope.sheet);
        const scopeTag = sheetNumberingScopeOf(sheet);
        scope = { kind: "sheet", sheetId: sheet.id };
        defaultLabel = scopeTag
          ? `Sheet ${sheet.number} [${scopeTag}] (${target.toUpperCase()})`
          : `Sheet ${sheet.number} (${target.toUpperCase()})`;
      } else {
        if (!isReadonlyArray(rawScope.elements) || rawScope.elements.length === 0) {
          throw new ScriptRunError("documents.exportModel elements scope requires at least one element id, part type id, or part mark.");
        }
        const resolvedIds: string[] = [];
        const seen = new Set<string>();
        // Direct ids need no scan. Index names once per selection, in model
        // order so duplicate marks and type names keep the first live match.
        let byName: Map<string, string> | undefined;
        for (const ref of rawScope.elements) {
          const trimmed = ref.trim();
          if (!trimmed) continue;
          const direct = model.elements[trimmed];
          if (direct && !("deleted" in direct && direct.deleted)) {
            if (!seen.has(direct.id)) {
              seen.add(direct.id);
              resolvedIds.push(direct.id);
            }
            continue;
          }
          if (!byName) {
            byName = new Map<string, string>();
            for (const el of elementsOfKind(model.elements, "part", "part_type")) {
              if ("deleted" in el && el.deleted) continue;
              const name = (el.kind === "part" ? el.mark : el.definition.typeName).trim().toLowerCase();
              if (!byName.has(name)) byName.set(name, el.id);
            }
          }
          // An id outside the script's slice may exist in the saved model.
          const finalId = byName.get(trimmed.toLowerCase()) ?? trimmed;
          if (!seen.has(finalId)) {
            seen.add(finalId);
            resolvedIds.push(finalId);
          }
        }
        if (resolvedIds.length === 0) {
          throw new ScriptRunError("documents.exportModel elements scope resolved no non-empty ids.");
        }
        scope = { kind: "elements", ids: resolvedIds };
        defaultLabel =
          resolvedIds.length === 1
            ? `${resolvedIds[0]} (${target.toUpperCase()})`
            : `${resolvedIds.length} elements (${target.toUpperCase()})`;
      }
      return {
        target,
        scope,
        label: spec.label?.trim() || defaultLabel,
        ...(spec.fileName?.trim() ? { fileName: spec.fileName.trim() } : {}),
        ...(spec.schema !== undefined ? { schema: spec.schema } : {}),
        ...(spec.include4d !== undefined ? { include4d: spec.include4d } : {}),
        ...(spec.recordEvidenceIds !== undefined ? { recordEvidenceIds: spec.recordEvidenceIds } : {}),
        ...(spec.detail !== undefined ? { detail: spec.detail } : {}),
        ...(spec.centerAtOrigin !== undefined ? { centerAtOrigin: spec.centerAtOrigin } : {}),
        ...(spec.unit !== undefined ? { unit: spec.unit } : {}),
        ...(spec.upAxis !== undefined ? { upAxis: spec.upAxis } : {}),
        ...(spec.version !== undefined ? { version: spec.version } : {}),
        ...(spec.mode !== undefined ? { mode: spec.mode } : {}),
        ...(spec.zip !== undefined ? { zip: spec.zip } : {}),
        ...(points ? { points } : {}),
        ...(zones ? { zones } : {}),
        ...(spec.columns !== undefined ? { columns: spec.columns } : {}),
        ...(questions ? { questions } : {}),
        ...(findings ? { findings } : {}),
        ...(metrics ? { metrics } : {}),
        ...(metricsSeries ? { metricsSeries } : {}),
        ...(metricSections ? { metricSections } : {}),
        ...(spec.options !== undefined ? { options: spec.options } : {}),
      };
    });
    ctx.export(req);
    return req;
  },
  /**
   * Read-only preflight export report for any registered export target that implements `report()`
   * (`"glb"`, `"obj"`, `"stl"`, `"usdz"`, `"dwg"`, `"dxf"`, `"ifc"`, or `"<pack>.<name>"`):
   * returns the exact `summary`, `counts`, `warnings`, `skipped`, `approximated`, `notes`,
   * and (when the format provides them) `schema`, `byEntity`, and `coverage` that writing the
   * file would produce, without emitting bytes or mutating the model. Requires `reads: { all: true }`.
   */
  exportReport(ctx: ScriptContext, spec: ExportReportSpec): ExportReportRead {
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      throw new ScriptRunError('documents.exportReport needs { format: "glb" | "obj" | "stl" | "usdz" | "dwg" | "dxf" | "ifc", ... }.');
    }
    assertKnownOptions(spec, EXPORT_REPORT_OPTIONS, "documents.exportReport");
    if (typeof spec.format !== "string" || !spec.format.trim()) {
      throw new ScriptRunError('documents.exportReport requires a non-empty format such as "glb", "obj", "stl", "usdz", "dwg", "dxf", or "ifc".');
    }
    const target = spec.format.trim().toLowerCase();
    const scopeInputs = [
      spec.scope !== undefined,
      spec.levelId !== undefined,
      spec.viewId !== undefined,
      spec.sheetId !== undefined,
    ].filter(Boolean).length;
    if (scopeInputs > 1) {
      throw new ScriptRunError("documents.exportReport: specify at most one of scope, levelId, viewId, or sheetId.");
    }
    if (spec.options !== undefined && (typeof spec.options !== "object" || spec.options === null || Array.isArray(spec.options))) {
      throw new ScriptRunError("documents.exportReport: options must be a plain object.");
    }
    let rawScope: ExportReportScopeSpec = "model";
    if (spec.levelId !== undefined) {
      if (typeof spec.levelId !== "string" || !spec.levelId.trim()) throw new ScriptRunError("documents.exportReport: levelId must be a non-empty string.");
      rawScope = { level: spec.levelId };
    } else if (spec.viewId !== undefined) {
      if (typeof spec.viewId !== "string" || !spec.viewId.trim()) throw new ScriptRunError("documents.exportReport: viewId must be a non-empty string.");
      rawScope = { view: spec.viewId };
    } else if (spec.sheetId !== undefined) {
      if (typeof spec.sheetId !== "string" || !spec.sheetId.trim()) throw new ScriptRunError("documents.exportReport: sheetId must be a non-empty string.");
      rawScope = { sheet: spec.sheetId };
    } else if (spec.scope !== undefined) {
      if (spec.scope !== "model") {
        if (typeof spec.scope !== "object" || spec.scope === null || Array.isArray(spec.scope)) {
          throw new ScriptRunError('documents.exportReport: scope must be "model", { level }, { view }, { sheet }, or { elements }.');
        }
        assertKnownOptions(spec.scope, EXPORT_REPORT_SCOPE_KEYS, "documents.exportReport scope");
        const scopeKeys = Object.keys(spec.scope);
        if (scopeKeys.length !== 1) {
          throw new ScriptRunError('documents.exportReport: scope object must specify exactly one of level, view, sheet, or elements.');
        }
      }
      rawScope = spec.scope;
    }

    return onCompleteWorking(ctx, "documents.exportReport", (model) => {
      const slice = sliceOf(ctx);
      if (slice?.exportMeshLimit) {
        throw new ScriptRunError("The model's imported meshes exceed this script runner's memory allowance for an accurate export report. Read the host's export report instead.");
      }
      let scope: ExportScope;
      if (rawScope === "model") {
        scope = { kind: "model" };
      } else if ("level" in rawScope) {
        const wanted = rawScope.level.trim();
        const direct = model.elements[wanted];
        let level = direct && direct.kind === "level" ? direct : undefined;
        if (!level) {
          const lower = wanted.toLowerCase();
          for (const el of Object.values(model.elements)) {
            if (el.kind === "level" && el.name.toLowerCase() === lower) {
              level = el;
              break;
            }
          }
        }
        if (!level) throw new ScriptRunError(`Level "${rawScope.level}" was not found.`);
        scope = { kind: "level", levelId: level.id };
      } else if ("view" in rawScope) {
        const v = viewIn(model, rawScope.view, "exportReport");
        scope = { kind: "view", viewId: v.id };
      } else if ("sheet" in rawScope) {
        const sheet = resolveSheetElement(ctx, model, rawScope.sheet);
        scope = { kind: "sheet", sheetId: sheet.id };
      } else {
        if (!isReadonlyArray(rawScope.elements) || rawScope.elements.length === 0) {
          throw new ScriptRunError("documents.exportReport elements scope requires at least one element id, part type id, or part mark.");
        }
        const resolvedIds: ElementId[] = [];
        const seen = new Set<string>();
        let byName: Map<string, string> | undefined;
        for (const ref of rawScope.elements) {
          const trimmed = ref.trim();
          if (!trimmed) continue;
          const direct = model.elements[trimmed];
          if (direct && !("deleted" in direct && direct.deleted)) {
            if (!seen.has(direct.id)) {
              seen.add(direct.id);
              resolvedIds.push(direct.id);
            }
            continue;
          }
          if (!byName) {
            byName = new Map<string, string>();
            for (const el of elementsOfKind(model.elements, "part", "part_type")) {
              if ("deleted" in el && el.deleted) continue;
              const name = (el.kind === "part" ? el.mark : el.definition.typeName).trim().toLowerCase();
              if (!byName.has(name)) byName.set(name, el.id);
            }
          }
          const finalId = byName.get(trimmed.toLowerCase()) ?? trimmed;
          if (!seen.has(finalId)) {
            seen.add(finalId);
            resolvedIds.push(asElementId(finalId));
          }
        }
        if (resolvedIds.length === 0) {
          throw new ScriptRunError("documents.exportReport elements scope resolved no non-empty ids.");
        }
        scope = { kind: "elements", ids: resolvedIds };
      }

      const mergedOptions: Record<string, unknown> = {
        ...(spec.options ?? {}),
        ...(spec.schema !== undefined ? { schema: spec.schema } : {}),
        ...(spec.include4d !== undefined ? { include4d: spec.include4d } : {}),
        ...(spec.detail !== undefined ? { detail: spec.detail } : {}),
        ...(spec.centerAtOrigin !== undefined ? { centerAtOrigin: spec.centerAtOrigin } : {}),
        ...(spec.unit !== undefined ? { unit: spec.unit } : {}),
        ...(spec.upAxis !== undefined ? { upAxis: spec.upAxis } : {}),
        ...(spec.version !== undefined ? { version: spec.version } : {}),
        ...(spec.mode !== undefined ? { mode: spec.mode } : {}),
        ...(spec.scaleDenominator !== undefined ? { scaleDenominator: spec.scaleDenominator } : {}),
      };

      let row;
      try {
        row = exportReportOf(
          target,
          {
            model,
            project: { id: slice?.exportProjectId ?? (model.modelId || "model"), name: model.modelId || "Building Model" },
            timeStamp: "1970-01-01T00:00:00.000Z",
            scope,
            ...(Object.keys(mergedOptions).length > 0 ? { options: mergedOptions } : {}),
          },
          slice?.exportUnavailableSurfaces,
        );
      } catch (err) {
        if (err instanceof ExportTargetError) throw new ScriptRunError(`documents.exportReport: ${err.message}`);
        throw err;
      }

      return {
        target: row.target,
        targetLabel: row.targetLabel,
        modelId: row.modelId,
        revision: row.revision,
        scope: row.scope,
        summary: row.summary,
        counts: row.counts,
        warnings: row.warnings,
        skipped: row.skipped ?? [],
        approximated: row.approximated ?? [],
        notes: row.notes ?? [],
        ...(row.schema !== undefined ? { schema: row.schema } : {}),
        ...(row.byEntity !== undefined ? { byEntity: row.byEntity } : {}),
        ...(row.coverage !== undefined ? { coverage: row.coverage } : {}),
      };
    }, "documents.exportReport reads the whole model, as an export writes it: set reads: { all: true } and run the script again.");
  },
  /** Lists every linked CAD (`.dwg` / `.dxf`), vector PDF, or image underlay on the model with its 3D host plane and layer table. */
  underlays(ctx: ScriptContext): readonly UnderlaySummary[] {
    return onWorking(ctx, "documents.underlays", (model) =>
      allUnderlays(model.elements).map((u): UnderlaySummary => {
        const frame = resolveUnderlayFrame(model.elements, u);
        const resolved = resolveUnderlayVectors(model.elements, u);
        const vectors = resolved.status === "ready" ? resolved.vectors : null;
        const truncation = underlayTruncationOf(vectors);
        return {
          id: u.id,
          ...(u.source.provider === "model.files" ? { modelFileId: u.source.ref } : {}),
          ...(u.source.page ? { page: u.source.page } : {}),
          name: u.source.name,
          format: u.source.format,
          ...(u.source.sourceFileDigest !== undefined ? { sourceFileDigest: u.source.sourceFileDigest } : {}),
          ...(u.source.drawingKey !== undefined ? { drawingKey: u.source.drawingKey } : {}),
          ...(u.source.revision !== undefined ? { revision: u.source.revision } : {}),
          ...(u.source.revisionDate !== undefined ? { revisionDate: u.source.revisionDate } : {}),
          ...(u.source.supersedes !== undefined ? { supersedes: u.source.supersedes } : {}),
          hostKind: u.placement?.kind ?? "level",
          hostLevelId: underlayHostLevelId(u) ?? null,
          hostLabel: frame?.hostLabel ?? u.levelId,
          orientation: frame?.orientation ?? null,
          calibrated: isCalibrated(u),
          visible: u.hidden !== true,
          locked: u.locked ?? false,
          opacityPct: u.opacityPct ?? 50,
          displayMode: u.displayMode ?? "background",
          colorMode: u.colorMode ?? "preserve",
          viewOnlyId: u.viewOnlyId ?? null,
          layers: vectors?.layers.map((l) => l.name) ?? [],
          hiddenLayers: u.hiddenLayers ? [...u.hiddenLayers] : [],
          segmentCount: vectors?.segments.length ?? 0,
          textCount: vectors?.texts?.length ?? 0,
          ...(truncation.truncated ? { truncated: true } : {}),
          ...(truncation.droppedSegments > 0 ? { droppedSegments: truncation.droppedSegments } : {}),
          ...(truncation.droppedTexts > 0 ? { droppedTexts: truncation.droppedTexts } : {}),
          ...(truncation.note ? { truncationNote: truncation.note } : {}),
          ...(resolved.status === "missing" ? { vectorsMissing: true, vectorsMissingReason: resolved.reason } : {}),
          ...(vectors?.externalDrawingCount !== undefined ? { externalDrawingCount: vectors.externalDrawingCount } : {}),
        };
      }),
    );
  },
  /**
   * Links a scaled CAD (`.dwg` / `.dxf`) or vector PDF underlay onto a Level,
   * Reference Plane, Section/Elevation View Plane, or explicit 3D Plane.
   */
  linkCad(ctx: ScriptContext, spec: LinkCadUnderlaySpec): string {
    if (spec.modelFileId !== undefined && (spec.ref !== undefined || !spec.sourceFileDigest || !/^[a-zA-Z0-9_-]{1,128}$/.test(spec.modelFileId)))
      throw new ScriptRunError("Supply a model file id with its original digest and omit ref.");
    const { format = "dwg", paperScale, twoPoints } = spec;
    // Check before resolving the host or copying potentially large vector arrays.
    if (format === "pdf") {
      if ((paperScale !== undefined && twoPoints !== undefined) ||
          (twoPoints === undefined && (typeof paperScale !== "string" || !paperScale.trim()))) {
        throw new ScriptRunError("documents.linkCad needs one PDF calibration. Give paperScale as printed on the sheet or twoPoints with a known distance. CAD units cannot scale a PDF.");
      }
      if (twoPoints !== undefined && (!twoPoints?.a || !twoPoints.b || !twoPoints.distance)) {
        throw new ScriptRunError("documents.linkCad needs twoPoints.a and .b in PDF points and a real distance such as units.ft(10).");
      }
    } else if (paperScale !== undefined || twoPoints !== undefined) {
      throw new ScriptRunError("documents.linkCad uses cadUnit for DWG and DXF. Use format \"pdf\" for a printed scale or two points.");
    }
    const underlayId = spec.id ?? ctx.id("cad-underlay");
    const resolved = onWorking(ctx, "documents.linkCad", (model) => {
      const findLevelId = (ref: string): ElementId => {
        const direct = model.elements[ref];
        if (direct && direct.kind === "level") return direct.id;
        const lower = ref.trim().toLowerCase();
        for (const el of Object.values(model.elements)) {
          if (el.kind === "level" && el.name.toLowerCase() === lower) return el.id;
        }
        throw new ScriptRunError(`Level "${ref}" was not found.`);
      };
      const firstLevelId = (): ElementId => {
        const levels = Object.values(model.elements)
          .filter((el): el is Extract<typeof el, { kind: "level" }> => el.kind === "level")
          .sort((a, b) => a.elevationMm - b.elevationMm);
        const [lowest] = levels;
        if (!lowest) throw new ScriptRunError("Create at least one level before linking a CAD underlay.");
        return lowest.id;
      };

      let levelId: ElementId;
      let placement: UnderlayPlacement;
      if (spec.host.kind === "level") {
        levelId = findLevelId(spec.host.level);
        placement = {
          kind: "level",
          levelId,
          ...(spec.host.elevationOffset !== undefined ? { elevationOffsetMm: mm(spec.host.elevationOffset, "Elevation offset") } : {}),
        };
      } else if (spec.host.kind === "reference_plane") {
        const wanted = spec.host.referencePlane.trim();
        const direct = model.elements[wanted];
        let rp = direct && direct.kind === "reference_plane" ? direct : undefined;
        if (!rp) {
          const lower = wanted.toLowerCase();
          for (const el of Object.values(model.elements)) {
            if (el.kind === "reference_plane" && el.name?.toLowerCase() === lower) {
              rp = el;
              break;
            }
          }
        }
        if (!rp) throw new ScriptRunError(`Reference plane "${spec.host.referencePlane}" was not found.`);
        levelId = rp.levelId;
        placement = {
          kind: "reference_plane",
          referencePlaneId: rp.id,
          ...(spec.host.baseElevation !== undefined ? { baseElevationMm: mm(spec.host.baseElevation, "Base elevation") } : {}),
        };
      } else if (spec.host.kind === "view_plane") {
        const v = viewIn(model, spec.host.view, "linkCad");
        levelId = v.props?.level ? findLevelId(v.props.level) : firstLevelId();
        placement = {
          kind: "view_plane",
          viewId: v.id,
        };
      } else {
        levelId = firstLevelId();
        placement = {
          kind: "plane",
          origin: {
            x: mm(spec.host.origin.x, "Plane origin x"),
            y: mm(spec.host.origin.y, "Plane origin y"),
            z: mm(spec.host.origin.z, "Plane origin z"),
          },
          uAxis: spec.host.uAxis,
          vAxis: spec.host.vAxis,
        };
      }
      const viewOnlyId = spec.viewOnly ? viewIn(model, spec.viewOnly, "linkCad").id : undefined;
      return { levelId, placement, viewOnlyId };
    });

    const normalizeVectors = (input: UnderlayVectorData | LinkCadVectorInput): UnderlayVectorData => {
      if ("bounds" in input) return input;
      const layerList = [...input.layers];
      const layerIdxByName = new Map<string, number>();
      layerList.forEach((l, i) => layerIdxByName.set(l.name.toUpperCase(), i));
      const idxOf = (name?: string): number => {
        const key = (name?.trim() || "0").toUpperCase();
        const hit = layerIdxByName.get(key);
        if (hit !== undefined) return hit;
        const idx = layerList.length;
        layerList.push({ name: name?.trim() || "0", visible: true });
        layerIdxByName.set(key, idx);
        return idx;
      };
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const segments = input.segments.map((s): readonly [number, number, number, number, number] => {
        minX = Math.min(minX, s.x1, s.x2);
        minY = Math.min(minY, s.y1, s.y2);
        maxX = Math.max(maxX, s.x1, s.x2);
        maxY = Math.max(maxY, s.y1, s.y2);
        return [s.x1, s.y1, s.x2, s.y2, idxOf(s.layer)];
      });
      const texts = input.texts?.map((t) => {
        minX = Math.min(minX, t.x);
        minY = Math.min(minY, t.y);
        maxX = Math.max(maxX, t.x);
        maxY = Math.max(maxY, t.y);
        return {
          x: t.x,
          y: t.y,
          text: t.text,
          height: t.height ?? 1,
          ...(t.rotationDeg !== undefined ? { rotationDeg: t.rotationDeg } : {}),
          layerIndex: idxOf(t.layer),
        };
      });
      return {
        layers: layerList,
        segments,
        ...(texts && texts.length > 0 ? { texts } : {}),
        bounds: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
        ...(input.unit ? { cadUnit: input.unit } : format !== "pdf" && spec.cadUnit ? { cadUnit: spec.cadUnit } : {}),
      };
    };

    const vectors = normalizeVectors(spec.vectors);
    const calibration = twoPoints
      ? { method: "two_points" as const, a: twoPoints.a, b: twoPoints.b, distanceMm: mm(twoPoints.distance, "Calibration distance") }
      : paperScale
        ? { method: "stated_scale" as const, scale: paperScale }
        : { method: "cad_units" as const, unit: spec.cadUnit ?? vectors.cadUnit ?? "in" };

    ctx.edit({
      type: "place_underlay",
      underlayId,
      levelId: resolved.levelId,
      source: {
        format,
        provider: spec.modelFileId ? "model.files" : "local.cad",
        ref: spec.modelFileId ?? (spec.ref?.trim() || `${underlayId}.${format}`),
        ...(format === "pdf" ? { page: spec.page ?? 1 } : {}),
        name: spec.name.trim(),
        ...(spec.sourceFileDigest !== undefined ? { sourceFileDigest: spec.sourceFileDigest } : {}),
        ...(spec.drawingKey !== undefined ? { drawingKey: spec.drawingKey.trim() } : {}),
        ...(spec.revision !== undefined ? { revision: spec.revision.trim() } : {}),
        ...(spec.revisionDate !== undefined ? { revisionDate: spec.revisionDate.trim() } : {}),
        ...(spec.supersedes !== undefined ? { supersedes: spec.supersedes.trim() } : {}),
      },
      placement: resolved.placement,
      ...(resolved.viewOnlyId ? { viewOnlyId: resolved.viewOnlyId } : {}),
      displayMode: spec.displayMode ?? "background",
      colorMode: spec.colorMode ?? "preserve",
      ...(spec.hiddenLayers && spec.hiddenLayers.length > 0 ? { hiddenLayers: [...spec.hiddenLayers] } : {}),
      vectors,
      calibration,
      ...(spec.modelAt ? { modelAt: { x: mm(spec.modelAt.x, "modelAt.x"), y: mm(spec.modelAt.y, "modelAt.y") } } : {}),
      ...(spec.rotationDeg !== undefined ? { rotationDeg: spec.rotationDeg } : {}),
      opacityPct: spec.opacityPct ?? 55,
      locked: spec.locked ?? true,
    });
    return underlayId;
  },
  /** Replace one pinned source in place. The previous digest prevents stale reloads. */
  reloadCad(ctx: ScriptContext, underlayId: string, spec: ReloadCadSpec): void {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(spec.modelFileId)) throw new ScriptRunError("Supply an opaque model file id.");
    const { modelFileId, vectors, ...source } = spec;
    ctx.edit({ type: "edit_underlay", underlayId, vectors, replacement: { ...source, provider: "model.files", ref: modelFileId } });
  },
  /** Updates a linked CAD/PDF underlay's 3D host plane, layer visibility, display mode, color mode, opacity, lock, or offset. */
  editUnderlay(ctx: ScriptContext, underlayRef: string, patch: EditCadUnderlayPatch): void {
    const resolved = onWorking(ctx, "documents.editUnderlay", (model) => {
      const target =
        allUnderlays(model.elements).find((u) => u.id === underlayRef || u.source.name.toLowerCase() === underlayRef.trim().toLowerCase()) ??
        null;
      if (!target) throw new ScriptRunError(`Underlay "${underlayRef}" was not found.`);

      let placement: UnderlayPlacement | undefined;
      if (patch.host) {
        if (patch.host.kind === "level") {
          const wanted = patch.host.level.trim();
          const lv = Object.values(model.elements).find((el) => el.kind === "level" && (el.id === wanted || el.name.toLowerCase() === wanted.toLowerCase()));
          if (!lv || lv.kind !== "level") throw new ScriptRunError(`Level "${patch.host.level}" was not found.`);
          placement = {
            kind: "level",
            levelId: lv.id,
            ...(patch.host.elevationOffset !== undefined ? { elevationOffsetMm: mm(patch.host.elevationOffset, "Elevation offset") } : {}),
          };
        } else if (patch.host.kind === "reference_plane") {
          const wanted = patch.host.referencePlane.trim();
          const rp = Object.values(model.elements).find((el) => el.kind === "reference_plane" && (el.id === wanted || el.name?.toLowerCase() === wanted.toLowerCase()));
          if (!rp || rp.kind !== "reference_plane") throw new ScriptRunError(`Reference plane "${patch.host.referencePlane}" was not found.`);
          placement = {
            kind: "reference_plane",
            referencePlaneId: rp.id,
            ...(patch.host.baseElevation !== undefined ? { baseElevationMm: mm(patch.host.baseElevation, "Base elevation") } : {}),
          };
        } else if (patch.host.kind === "view_plane") {
          const v = viewIn(model, patch.host.view, "editUnderlay");
          placement = {
            kind: "view_plane",
            viewId: v.id,
          };
        } else {
          placement = {
            kind: "plane",
            origin: {
              x: mm(patch.host.origin.x, "Plane origin x"),
              y: mm(patch.host.origin.y, "Plane origin y"),
              z: mm(patch.host.origin.z, "Plane origin z"),
            },
            uAxis: patch.host.uAxis,
            vAxis: patch.host.vAxis,
          };
        }
      }
      const viewOnlyId =
        patch.viewOnly === null ? null : patch.viewOnly !== undefined ? viewIn(model, patch.viewOnly, "editUnderlay").id : undefined;
      return { underlayId: target.id, placement, viewOnlyId };
    });

    ctx.edit({
      type: "edit_underlay",
      underlayId: resolved.underlayId,
      ...(resolved.placement ? { placement: resolved.placement } : {}),
      ...(resolved.viewOnlyId !== undefined ? { viewOnlyId: resolved.viewOnlyId } : {}),
      ...(patch.displayMode !== undefined ? { displayMode: patch.displayMode } : {}),
      ...(patch.colorMode !== undefined ? { colorMode: patch.colorMode } : {}),
      ...(patch.hiddenLayers !== undefined ? { hiddenLayers: [...patch.hiddenLayers] } : {}),
      ...(patch.visible !== undefined ? { hidden: !patch.visible } : {}),
      ...(patch.opacityPct !== undefined ? { opacityPct: patch.opacityPct } : {}),
      ...(patch.locked !== undefined ? { locked: patch.locked } : {}),
      ...(patch.modelAt ? { modelAt: { x: mm(patch.modelAt.x, "modelAt.x"), y: mm(patch.modelAt.y, "modelAt.y") } } : {}),
      ...(patch.rotationDeg !== undefined ? { rotationDeg: patch.rotationDeg } : {}),
      ...(patch.drawingKey !== undefined ? { drawingKey: patch.drawingKey === null ? null : patch.drawingKey.trim() } : {}),
      ...(patch.revision !== undefined ? { revision: patch.revision === null ? null : patch.revision.trim() } : {}),
      ...(patch.revisionDate !== undefined ? { revisionDate: patch.revisionDate === null ? null : patch.revisionDate.trim() } : {}),
      ...(patch.supersedes !== undefined ? { supersedes: patch.supersedes === null ? null : patch.supersedes.trim() } : {}),
    });
  },
  /**
   * Resolves the latest revision of a linked drawing by drawing series key (e.g. `"A-101"`)
   * or any linked underlay id in its series. Follows explicit `supersedes` chains first, then
   * `revisionDate` (ISO `YYYY-MM-DD`) and deterministic revision labels (`1 < 2 < 10`,
   * `A < B < AA`, `Rev 1 < Rev 2`) only when unambiguous; fails closed with
   * `status: "ambiguous"` and all competing `candidates` whenever heads fork, conflict,
   * cycle, or cannot be unambiguously ordered. Read-only.
   */
  latestUnderlay(ctx: ScriptContext, drawing: string, opts?: LatestUnderlayOptions): LatestUnderlayResult {
    if (opts !== undefined) assertKnownOptions(opts, LATEST_UNDERLAY_OPTIONS, "documents.latestUnderlay");
    if (typeof drawing !== "string" || !drawing.trim()) {
      throw new ScriptRunError('documents.latestUnderlay needs a drawing key (such as "A-101") or a linked underlay id.');
    }
    if (opts?.format !== undefined && !LATEST_UNDERLAY_FORMATS.has(opts.format)) {
      throw new ScriptRunError(`documents.latestUnderlay: format "${String(opts.format)}" is not supported. Use "pdf", "dwg", "dxf", or "image".`);
    }
    if (opts?.includeHidden !== undefined && typeof opts.includeHidden !== "boolean") {
      throw new ScriptRunError("documents.latestUnderlay: includeHidden must be a boolean.");
    }
    return onWorking(ctx, "documents.latestUnderlay", (model) => {
      let levelId: ElementId | undefined;
      if (opts?.level !== undefined) {
        const wanted = opts.level.trim();
        const direct = model.elements[wanted];
        const found =
          direct && direct.kind === "level"
            ? direct
            : elementsOfKind(model.elements, "level").find(
                (el) => el.name.toLowerCase() === wanted.toLowerCase(),
              );
        if (!found) throw new ScriptRunError(`documents.latestUnderlay: level "${opts.level}" was not found.`);
        levelId = found.id;
      }
      return resolveLatestUnderlay(model, {
        drawing,
        ...(opts?.format !== undefined ? { format: opts.format } : {}),
        ...(levelId !== undefined ? { levelId } : {}),
        ...(opts?.includeHidden !== undefined ? { includeHidden: opts.includeHidden } : {}),
      });
    });
  },
  /**
   * Checks whether native 3D modeled elements (walls, columns, beams, slabs,
   * equipment, duct/pipe runs) align with a linked CAD or vector PDF underlay
   * in its 3D plane (floor plan, reference plane, or section/elevation).
   */
  checkUnderlayAlignment(
    ctx: ScriptContext,
    underlayRef: string,
    opts?: {
      readonly elementIds?: readonly string[];
      readonly kinds?: UnderlayAlignmentOptions["kinds"];
      readonly tolerance?: Measure;
      readonly searchRadius?: Measure;
      readonly angleToleranceDeg?: number;
      readonly planeThickness?: Measure;
    },
  ): UnderlayAlignmentReport {
    return onWorking(ctx, "documents.checkUnderlayAlignment", (model) => {
      const target =
        allUnderlays(model.elements).find((u) => u.id === underlayRef || u.source.name.toLowerCase() === underlayRef.trim().toLowerCase()) ??
        null;
      if (!target) throw new ScriptRunError(`Underlay "${underlayRef}" was not found.`);
      const kernelOpts: UnderlayAlignmentOptions = {
        ...(opts?.elementIds ? { elementIds: opts.elementIds.map((id) => asElementId(id)) } : {}),
        ...(opts?.kinds ? { kinds: opts.kinds } : {}),
        ...(opts?.tolerance !== undefined ? { toleranceMm: mm(opts.tolerance, "Alignment tolerance") } : {}),
        ...(opts?.searchRadius !== undefined ? { searchRadiusMm: mm(opts.searchRadius, "Search radius") } : {}),
        ...(opts?.angleToleranceDeg !== undefined ? { angleToleranceDeg: opts.angleToleranceDeg } : {}),
        ...(opts?.planeThickness !== undefined ? { planeThicknessMm: mm(opts.planeThickness, "Plane thickness") } : {}),
      };
      return checkUnderlayAlignment(model, target.id, kernelOpts);
    });
  },
  /**
   * Lists every drawing sheet impacted by the script's staged edits (or by a
   * specific list of element ids), with paper-space highlight boxes (mm) for
   * each affected viewport, schedule, or sheet note.
   */
  impactedSheets(ctx: ScriptContext, elementIds?: readonly string[]): readonly ImpactedSheet[] {
    return onWorking(ctx, "documents.impactedSheets", (afterModel) => {
      const beforeModel = onUneditedInput(ctx, "documents.impactedSheets", (m) => m) ?? afterModel;
      if (elementIds && elementIds.length > 0) {
        const synthetic = {
          added: [],
          modified: elementIds.map((id) => ({
            id,
            kind: (afterModel.elements[id] ?? beforeModel.elements[id])?.kind ?? "element",
            label: id,
            status: "modified" as const,
            fields: [],
          })),
          removed: [],
          counts: { added: 0, modified: elementIds.length, removed: 0, total: elementIds.length },
          changedIds: [...elementIds],
        };
        return impactedSheetsForDiff(beforeModel, afterModel, synthetic);
      }
      return impactedSheetsForDiff(beforeModel, afterModel);
    });
  },
  /**
   * Reads wall candidates, doors, windows, room labels, and optional drawing tags (`frame.tags`) and fixture
   * symbols (`frame.fixtures`) from a checked window on a level-hosted vector PDF or CAD (DWG/DXF) underlay.
   * Read-only: places nothing. Each wall says why it was read (`paired`, `gap_closed`, `single_face`, `layer_only`)
   * and which source segments it came from; doors report host-wall coordinates (`wallIndex`, `alongMm`, `widthMm`,
   * `hingeSide`, `swingSide`, `confidence`, `evidence`) and windows report glazed or layered wall breaks
   * (`wallIndex`, `alongMm`, `widthMm`, `center`, `from`, `to`, `confidence`, `evidence`). When `tags` and/or
   * `fixtures` are requested, they reuse the same checked grid transform and `crop` window, reporting source
   * text/segment ids, nearest room labels, and unambiguous fixture-to-tag links (`matchedTag`). Ambiguous wall
   * breaks, hatches, unresolved fixture outlines, and ambiguous tag links go in `notes`, never guessed.
   * Place what the person accepts with `building.wall`, `building.door`, `building.window`, `building.spaceInWalls`,
   * and `equipment.place`.
   */
  readPlan(ctx: ScriptContext, id: string, frame: ReadPlanFrame): RegisteredPlanReport {
    assertKnownOptions(frame, PLAN_FRAME_OPTIONS, "documents.readPlan");
    if (frame.crop && typeof frame.crop === "object") assertKnownOptions(frame.crop, PLAN_CROP_OPTIONS, "documents.readPlan.crop");
    if (Array.isArray(frame.controls)) {
      frame.controls.forEach((control, index) => {
        if (control && typeof control === "object") assertKnownOptions(control, PLAN_CONTROL_OPTIONS, `documents.readPlan.controls[${index}]`);
      });
    }
    if (frame.tags !== undefined) {
      if (typeof frame.tags !== "object" || frame.tags === null || Array.isArray(frame.tags)) {
        throw new ScriptRunError('documents.readPlan: tags must be an options object with prefixes (for example { prefixes: ["WC", "LAV"] }).');
      }
      assertKnownOptions(frame.tags, READ_DRAWING_TAGS_OPTIONS, "documents.readPlan.tags");
    }
    if (frame.fixtures !== undefined) {
      if (typeof frame.fixtures !== "object" || frame.fixtures === null || Array.isArray(frame.fixtures)) {
        throw new ScriptRunError('documents.readPlan: fixtures must be an options object (for example {} or { layers: ["A-FIXT"] }).');
      }
      assertKnownOptions(frame.fixtures, READ_FIXTURE_SYMBOLS_OPTIONS, "documents.readPlan.fixtures");
    }
    return onWorking(ctx, "documents.readPlan", (model) => {
      const underlay = allUnderlays(model.elements).find(u => u.id === id);
      if (!underlay) throw new ScriptRunError(`documents.readPlan: "${id}" is no linked drawing with stored vectors this script read. Add "drawing_underlay" to reads.kinds and pass an id from documents.underlays.`);
      const resolved = resolveUnderlayVectors(model.elements, underlay);
      if (resolved.status === "missing") throw new ScriptRunError(`documents.readPlan: ${resolved.reason}`);
      if (resolved.status === "none") throw new ScriptRunError(`documents.readPlan: "${id}" is no linked drawing with stored vectors this script read. Add "drawing_underlay" to reads.kinds and pass an id from documents.underlays.`);
      if (underlay.placement && underlay.placement.kind !== "level")
        throw new ScriptRunError(`documents.readPlan: "${id}" is hosted on a ${underlay.placement.kind.replace("_", " ")}, not a level. Read a plan linked to a level.`);
      const vectors = vectorsForPlanRead(underlay, resolved.vectors);
      const basePlan = readRegisteredPlan(vectors, frame, unitSystemOf(model));
      return joinPlanTagsAndFixtures(model, underlay, vectors, frame, basePlan);
    });
  },
  /**
   * Reads several level-hosted vector PDF or CAD (DWG/DXF) plan sheets in one call, checking each sheet's grid
   * controls and reporting a grid residual per level (`maxMm`, `rmsMm`, `perPointMm`, `withinLimit`, `limitMm`)
   * plus cross-level vertical wall alignment (`verticalAlignment`) and set summary (`exceededLevelIds`,
   * `worstResidualMm`, `worstLevelId`, candidate counts). Strictly read-only: places nothing and never mutates
   * the model. Refuses empty or oversized (> 32) sets, duplicate levels or underlays, unknown levels/underlays,
   * and underlays hosted on the wrong level.
   */
  readPlanSet(ctx: ScriptContext, spec: PlanSetSpec): PlanSetRead {
    assertKnownOptions(spec, PLAN_SET_OPTIONS, "documents.readPlanSet");
    if (spec.crop && typeof spec.crop === "object") assertKnownOptions(spec.crop, PLAN_CROP_OPTIONS, "documents.readPlanSet.crop");
    if (Array.isArray(spec.controls as unknown)) {
      spec.controls?.forEach((control, index) => {
        if (control && typeof control === "object") assertKnownOptions(control, PLAN_CONTROL_OPTIONS, `documents.readPlanSet.controls[${index}]`);
      });
    }
    if (Array.isArray(spec.plans as unknown)) {
      spec.plans.forEach((entry, index) => {
        if (entry && typeof entry === "object") {
          assertKnownOptions(entry, PLAN_SET_ENTRY_OPTIONS, `documents.readPlanSet.plans[${index}]`);
          if (entry.crop && typeof entry.crop === "object") {
            assertKnownOptions(entry.crop, PLAN_CROP_OPTIONS, `documents.readPlanSet.plans[${index}].crop`);
          }
          if (Array.isArray(entry.controls as unknown)) {
            entry.controls?.forEach((control, cIdx) => {
              if (control && typeof control === "object") {
                assertKnownOptions(control, PLAN_CONTROL_OPTIONS, `documents.readPlanSet.plans[${index}].controls[${cIdx}]`);
              }
            });
          }
        }
      });
    }
    return onWorking(ctx, "documents.readPlanSet", (model) => readPlanSet(model, spec));
  },
  /**
   * Compares the stored linework and vector text of two placed drawing underlays, without editing either.
   * `textChanges` reports added, removed and modified texts (dimensions, revision tags, callouts, notes) or
   * `{ status: "unavailable", reason }` when either drawing has no stored vector text layer. Pass
   * `includeText: false` to skip text comparison, or `textTolerance` to override the anchor matching distance.
   * With `sheets` (the PDF sheets of the two CAD revisions), also cross-checks the CAD file against its sheet:
   * `sheetCheck.cadOnly` and `sheetCheck.sheetOnly` list linework changes not fully shown by the other drawing,
   * and `textCrossCheck` (also on `sheetCheck.textCrossCheck`) reports `inBoth`, `onlyInPdf`, and `onlyInCad`
   * text changes. `pairTolerance` (default 50 mm) is how far apart the same change may sit in the two files.
   */
  compareUnderlayLinework(
    ctx: ScriptContext,
    beforeId: string,
    afterId: string,
    opts: {
      readonly grid: Measure;
      readonly limit?: number;
      readonly sheets?: { readonly before: string; readonly after: string };
      readonly pairTolerance?: Measure;
      readonly includeText?: boolean;
      readonly textTolerance?: Measure;
    },
  ): UnderlayLineworkComparison & { readonly sheetCheck?: UnderlayPairCrossCheck; readonly textCrossCheck?: UnderlayTextCrossCheck } {
    assertKnownOptions(opts, COMPARE_UNDERLAY_OPTIONS, "documents.compareUnderlayLinework");
    if (opts.sheets !== undefined && typeof opts.sheets === "object" && opts.sheets !== null) {
      assertKnownOptions(opts.sheets, COMPARE_UNDERLAY_SHEETS_OPTIONS, "documents.compareUnderlayLinework (sheets)");
    }
    if (opts.includeText !== undefined && typeof opts.includeText !== "boolean") {
      throw new ScriptRunError("documents.compareUnderlayLinework: includeText must be a boolean.");
    }
    return onWorking(ctx, "documents.compareUnderlayLinework", (model) => {
      const grid = mm(opts.grid, "Comparison grid");
      const textOpts = {
        ...(opts.includeText !== undefined ? { includeText: opts.includeText } : {}),
        ...(opts.textTolerance !== undefined ? { textToleranceMm: mm(opts.textTolerance, "Text comparison distance") } : {}),
      };
      if (!opts.sheets) return compareUnderlayLinework(model, beforeId, afterId, grid, opts.limit, textOpts);
      const pair = { before: { cad: beforeId, sheet: opts.sheets.before }, after: { cad: afterId, sheet: opts.sheets.after } };
      const tolerance = opts.pairTolerance === undefined ? 50 : mm(opts.pairTolerance, "CAD-to-sheet distance");
      const sheetCheck = crossCheckUnderlayPair(model, pair, grid, tolerance, opts.limit, textOpts);
      return {
        ...sheetCheck.cad,
        sheetCheck,
        ...(sheetCheck.textCrossCheck ? { textCrossCheck: sheetCheck.textCrossCheck } : {}),
      };
    });
  },
  /**
   * Tells whether a mark on a linked vector PDF page is a copy of a chosen exemplar: the same outline moved,
   * turned a quarter turn, scaled uniformly (0.5× to 2×) or mirrored. A turned, scaled or mirrored copy is a
   * `match` only when `allow` names that transform; otherwise it is `needs_opt_in`. Read only (#2356).
   */
  reviewUnderlayVectorMarks(ctx: ScriptContext, spec: VectorMarkReviewSpec): VectorMarkReview {
    assertKnownOptions(spec, VECTOR_MARK_OPTIONS, "documents.reviewUnderlayVectorMarks");
    assertVectorMarkAllow(spec.allow, "documents.reviewUnderlayVectorMarks");
    return onWorking(ctx, "documents.reviewUnderlayVectorMarks", (model) => {
      if (!model.elements[spec.underlayId]) {
        throw new ScriptRunError(`documents.reviewUnderlayVectorMarks: "${spec.underlayId}" is no linked drawing this script read. Add "drawing_underlay" to reads.kinds and pass an id from documents.underlays.`);
      }
      return reviewUnderlayVectorMarks(model, spec);
    });
  },
  /**
   * Finds every copy of a chosen exemplar on a linked vector PDF page, or in a region of it, with each copy's
   * segments, transform and position (page points, and model millimetres when the drawing is calibrated and its
   * level was read). Pass `includeAttached: true` to also extract exact non-overlapping sub-chains touching a
   * leader or shared linework. Each candidate goes through the same exact review as reviewUnderlayVectorMarks, so
   * a turned, scaled or mirrored copy is listed under needsOptIn until `allow` names that transform. Read only (#2356).
   */
  findUnderlayVectorMarks(ctx: ScriptContext, spec: VectorMarkSearchSpec): VectorMarkSearch {
    assertKnownOptions(spec, VECTOR_MARK_SEARCH_OPTIONS, "documents.findUnderlayVectorMarks");
    assertVectorMarkAllow(spec.allow, "documents.findUnderlayVectorMarks");
    return onWorking(ctx, "documents.findUnderlayVectorMarks", (model) => {
      if (!model.elements[spec.underlayId]) {
        throw new ScriptRunError(`documents.findUnderlayVectorMarks: "${spec.underlayId}" is no linked drawing this script read. Add "drawing_underlay" to reads.kinds and pass an id from documents.underlays.`);
      }
      return findUnderlayVectorMarks(model, spec);
    });
  },
  /**
   * Traces a straight segment or open polyline from a linked vector underlay starting at `seed` (or `from` with an
   * optional `to` hint), stopping cleanly at junctions, sharp turns, loops, or segment caps. Computes calibrated
   * length through the underlay's page or named-region scale (including stretched X/Y calibration) and formats it in
   * display units, or reports `"uncalibrated"` when uncalibrated. Read-only: stages and records nothing until a
   * person confirms and records via `documents.recordReferenceMeasurement` (#2344).
   */
  traceUnderlayPolyline(ctx: ScriptContext, spec: UnderlayPolylineTraceSpec): UnderlayPolylineTrace {
    assertKnownOptions(spec, TRACE_UNDERLAY_POLYLINE_OPTIONS, "documents.traceUnderlayPolyline");
    if (spec.seed !== undefined && typeof spec.seed === "object" && spec.seed !== null) {
      assertKnownOptions(spec.seed, TRACE_POINT_OPTIONS, "documents.traceUnderlayPolyline (seed)");
    }
    if (spec.from !== undefined && typeof spec.from === "object" && spec.from !== null) {
      assertKnownOptions(spec.from, TRACE_POINT_OPTIONS, "documents.traceUnderlayPolyline (from)");
    }
    if (spec.to !== undefined && typeof spec.to === "object" && spec.to !== null) {
      assertKnownOptions(spec.to, TRACE_POINT_OPTIONS, "documents.traceUnderlayPolyline (to)");
    }
    if (spec.pageSize !== undefined && typeof spec.pageSize === "object" && spec.pageSize !== null) {
      assertKnownOptions(spec.pageSize, TRACE_POINT_OPTIONS, "documents.traceUnderlayPolyline (pageSize)");
    }
    if (spec.mode !== undefined && !TRACE_UNDERLAY_MODES.includes(spec.mode)) {
      const near = nearestOf(String(spec.mode), TRACE_UNDERLAY_MODES);
      throw new ScriptRunError(`documents.traceUnderlayPolyline: mode holds "${String(spec.mode)}"${near ? ` (did you mean "${near}"?)` : ""}. Use ${TRACE_UNDERLAY_MODES.join(", ")}.`);
    }
    return onWorking(ctx, "documents.traceUnderlayPolyline", (model) => {
      if (!model.elements[spec.underlayId]) {
        throw new ScriptRunError(`documents.traceUnderlayPolyline: "${spec.underlayId}" is no linked drawing this script read. Add "drawing_underlay" to reads.kinds and pass an id from documents.underlays.`);
      }
      return traceUnderlayPolyline(model, spec, unitSystemOf(model));
    });
  },
  /**
   * Searches stored vector text runs on a linked underlay by substring (default), whole-word, or exact match,
   * returning deterministic reading-order matches with origins, bounding boxes, and optional reference region names.
   * Honestly reports `hasTextLayer: false` when the underlay has no stored text runs. Read-only (#2344).
   */
  searchUnderlayText(ctx: ScriptContext, spec: UnderlayTextSearchSpec): UnderlayTextSearch {
    assertKnownOptions(spec, SEARCH_UNDERLAY_TEXT_OPTIONS, "documents.searchUnderlayText");
    if (spec.bounds !== undefined && typeof spec.bounds === "object" && spec.bounds !== null) {
      assertKnownOptions(spec.bounds, SEARCH_UNDERLAY_TEXT_BOUNDS_OPTIONS, "documents.searchUnderlayText (bounds)");
    }
    if (spec.match !== undefined && !SEARCH_UNDERLAY_TEXT_MODES.includes(spec.match)) {
      const near = nearestOf(String(spec.match), SEARCH_UNDERLAY_TEXT_MODES);
      throw new ScriptRunError(`documents.searchUnderlayText: match holds "${String(spec.match)}"${near ? ` (did you mean "${near}"?)` : ""}. Use ${SEARCH_UNDERLAY_TEXT_MODES.join(", ")}.`);
    }
    return onWorking(ctx, "documents.searchUnderlayText", (model) => {
      if (!model.elements[spec.underlayId]) {
        throw new ScriptRunError(`documents.searchUnderlayText: "${spec.underlayId}" is no linked drawing this script read. Add "drawing_underlay" to reads.kinds and pass an id from documents.underlays.`);
      }
      return searchUnderlayText(model, spec);
    });
  },
  /** Checks only the persisted input snapshot, never an unapplied opening or drawing. */
  reviewUnderlayOpeningImpacts(ctx: ScriptContext, beforeId: string, afterId: string, opts: { readonly openingIds: readonly string[]; readonly grid: Measure }): UnderlayOpeningImpactReport {
    const slice = sliceOf(ctx);
    if (!slice) throw new ScriptRunError("Read the saved opening, host wall, level and both underlays before checking revision impacts.");
    return reviewUnderlayOpeningImpacts(sliceAsModel(slice), beforeId, afterId, opts.openingIds, mm(opts.grid, "Comparison grid"));
  },
  /**
   * Places one unfilled opening in a wall from one line of a linked DXF or DWG. Give the line by its two ends in
   * drawing units, exactly as the drawing has them, and name the opening layers: the line must be a stored line on
   * one of them, not part of an arc or polyline. Both ends, mapped through the drawing's saved scale and placement,
   * must lie on the wall's centreline within `tolerance` (default 5 mm); the line gives the width and centre, `height`
   * and `sill` the rest. Otherwise it returns `not_placed` with the reason and stages nothing. The opening keeps the
   * drawing, layer and line ends in its values, and the usual preview and approval apply.
   */
  openingFromCad(ctx: ScriptContext, spec: OpeningFromCadSpec): OpeningFromCadResult {
    assertKnownOptions(spec, CAD_OPENING_OPTIONS, "documents.openingFromCad");
    const id = spec.id ?? ctx.id("cad-opening");
    const planned = onWorking(ctx, "documents.openingFromCad", (model) => {
      try { return planOpeningFromCad(model, spec, id); }
      catch (error) { throw new ScriptRunError(error instanceof Error ? error.message : String(error)); }
    });
    if (!planned.ok) return { status: "not_placed", reason: planned.reason };
    ctx.edit(planned.command);
    return { status: "staged", openingId: id, wall: planned.command.hostId, layer: planned.layer, along: asMeasure(planned.alongMm), width: asMeasure(planned.widthMm) };
  },
  /** Checks calibration and optional independent held-out points on a saved underlay against exact native site benchmarks, without editing calibration or the model. */
  reviewUnderlayControls(ctx: ScriptContext, spec: UnderlayControlReviewSpec): UnderlayControlReview {
    validateUnderlayControlReviewSpec(spec);
    const slice = sliceOf(ctx);
    if (!slice) throw new ScriptRunError("Open the saved drawing and site before reviewing controls.");
    return underlayControlReview(sliceAsModel(slice), spec);
  },
  /** Read the body of a linked vector schedule by source column boundaries. */
  readDrawingSchedule(ctx: ScriptContext, drawingRef: string, spec: ReadDrawingScheduleSpec): DrawingScheduleRead {
    return onWorking(ctx, "documents.readDrawingSchedule", model => readDrawingSchedule(model, drawingRef, spec));
  },
  /**
   * Propose schedule column headings and legend entries from a cited linked vector PDF page, with
   * exact page citations and coordinates. Read-only: stages nothing and refuses raster or text-less PDFs.
   */
  proposeCitedPdfHeadings(ctx: ScriptContext, spec: ProposeCitedPdfHeadingsSpec) {
    assertProposeCitedPdfHeadingsOptions(spec);
    return onWorking(ctx, "documents.proposeCitedPdfHeadings", (model) => proposeCitedPdfHeadingsRead(model, spec));
  },
  /**
   * Stage creating a cited static schedule table and/or cited legend table (and optional sheet placement)
   * from a linked vector PDF page in one atomic reviewable script batch. Supports human overrides of headings
   * and legend entries; never writes to native model quantities or bypasses approval.
   */
  applyCitedPdfHeadings(ctx: ScriptContext, spec: ApplyCitedPdfHeadingsSpec): ApplyCitedPdfHeadingsResult {
    assertApplyCitedPdfHeadingsOptions(spec);
    const model = onWorking(ctx, "documents.applyCitedPdfHeadings", (m) => {
      if (spec.sheet !== undefined) resolveSheetElement(ctx, m, spec.sheet);
      return m;
    });
    return withWorkingEdits(ctx, "documents.applyCitedPdfHeadings", () => applyCitedPdfHeadingsStage(ctx, model, spec, {
      staticTable: (c, s) => documents.staticTable(c, s),
      place: (c, sheetRef, viewRef, at) => documents.place(c, sheetRef, viewRef, at),
    }));
  },
  /**
   * Reads the straight pipes in a PCF (piping component file) the script
   * supplies as text, as reference linework in model millimetres (#2388).
   * Places nothing. Elbows, tees, valves and other records are counted in
   * `skipped` and listed with their line in `notRead`, never guessed. The
   * file's coordinate and bore units are reported separately. With `underlay`,
   * the pipes are placed through that calibrated linked drawing's frame.
   */
  pcfLinework(ctx: ScriptContext, spec: PcfLineworkSpec): PcfLineworkRead {
    return pcfLinework(ctx, spec);
  },
  /** Places a live sheet table of a PCF's straight pipes (`table: { kind: "pcf_linework" }`); it reads the stored text again each time the sheet draws. `at` is paper mm from the sheet's top-left corner. */
  placePcfLinework(ctx: ScriptContext, sheetRef: string, at: { readonly x: Measure; readonly y: Measure }, opts: PlacePcfLineworkOptions): string {
    const block = pcfLineworkBlock(ctx, opts);
    const sheetId = onWorking(ctx, "documents.placePcfLinework", (m) => resolveSheetElement(ctx, m, sheetRef).id);
    const itemId = opts.id ?? ctx.id("pcf-linework");
    ctx.edit({ type: "add_field_block", itemId, sheetId, at: { x: measureIn(at.x, "mm"), y: measureIn(at.y, "mm") }, textSize: 2.0, block });
    return itemId;
  },
  /**
   * Reads tags such as `WC-1` or `LAV-2` from a linked drawing's text (a vector
   * PDF or CAD plan on a level, calibrated). Each tag comes back with its mark
   * and where its text sits in the model, and the read counts each mark. Text
   * that looks like a tag with a prefix not asked for is listed in `notes`.
   * It places nothing: place what the tags name with `equipment.place`.
   */
  readDrawingTags(ctx: ScriptContext, drawingRef: string, spec: ReadDrawingTagsSpec): DrawingTagRead {
    assertKnownOptions(spec, READ_DRAWING_TAGS_OPTIONS, "documents.readDrawingTags");
    return onWorking(ctx, "documents.readDrawingTags", (model) => readDrawingTags(model, drawingRef, spec));
  },
};
