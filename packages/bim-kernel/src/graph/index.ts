/**
 * The requirements graph engine (contract 1.4.0). Types and the source
 * contract are exported from `graph/types.ts` and `graph/source.ts`; this is
 * the engine, its queries, the local source and the graph commands.
 */
export { bindRequirementsSnapshot, boundSnapshots, unbindRequirementsSnapshot } from "./snapshots";
export { registerBuiltinRequirementsSource, builtinRequirementsSources } from "./builtin-sources";
export { compileSnapshot, type CompiledSnapshot } from "./compile";
export {
  anchorOfRequirementId,
  graphStats,
  parseRequirementId,
  requirementById,
  requirementsAt,
  requirementsOf,
  requirementsSources,
  type GraphStats,
  type SourceBinding,
} from "./engine";
export { determinationSlot } from "./auxiliary";
export { anchorKeyOf, type AnchorRef as RequirementAnchorRef } from "./inputs";
export { anchorKindTable, BUILTIN_ANCHOR_KIND_ROWS, GRAPH_ANCHOR_POINT, GRAPH_OWN_ANCHOR_KINDS, type AnchorKindTable, type GraphAnchorKindRow } from "./anchors";
export {
  decisionImpactsFor,
  DEFAULT_DECISION_IMPACT_LIMIT,
  dependsOn,
  MAX_STORYBOOK_LIMIT,
  partsOfChangedTypes,
  STORYBOOK_CHANGE_NOTE_KEY,
  storybookIndex,
  why,
  type DependsOnTarget,
  type ProposedEdit,
  type StorybookEntry,
  type StorybookIndex,
  type StorybookIndexOptions,
} from "./queries";
export { editPreviewFingerprint, previewEdit, type EditPreview, type EditPreviewChecked, type EditPreviewItem, type EditPreviewRefused, type PreviewEditOptions } from "./preview-edit";
export { checkRequirementsSnapshot, checkRequirementsSourceRow, checkRules, checkRuleWords, looksVerbatim, verbatimSignals, type RuleFinding, type VerbatimSignals } from "./conformance";
export {
  determinationsWritable,
  isDeterminationRecord,
  isObservationRecord,
  isRequirementStateRecord,
  observationsWritable,
  readObservationBody,
  isRuleRecordElement,
  publicDeterminationElement,
  readDeterminationBody,
  readRequirementStateBody,
  readRuleRecord,
  requirementStatesWritable,
  rulesWritable,
  stripPrivateNotes,
  withoutPrivateNote,
  DETERMINATION_RECORD_STEP,
  REQUIREMENT_STATE_RECORD_STEP,
  RULE_RECORD_STEP,
  type ReadResult,
} from "./records";
export {
  exportRuleToLibraryItem,
  importRuleFromLibraryItem,
  localRuleElementId,
  localRuleRecord,
  localRules,
  sameRule,
  LOCAL_SOURCE_DESCRIPTOR,
  LOCAL_SOURCE_ID,
  LOCAL_SOURCE_ROW,
  RULE_LIBRARY_ITEM_TYPE,
  type ImportedRule,
  type RuleLibraryItem,
  type RuleLibraryItemBody,
} from "./sources/local";
export { executeGraphCommand, graphCommandSchema, graphCommandSchemas, isGraphCommand, requirementStateElementId, strictProvenanceRefusal, type GraphCommand, type StrictProvenanceOptions } from "./commands";
export * from "./document-evidence";
export * from "./design-variance";
export {
  coordinationImpactsFor,
  coordinationRecordsForSheet,
  elementCoordinationTrace,
  sheetsShowingElements,
  type CoordinationImpact,
  type ElementCoordinationTrace,
  type SheetCoordinationItem,
  type SheetCoordinationLinks,
  type SheetElementMatch,
  type SheetMatchReason,
} from "./coordination-trace";
export {
  asBuiltDifferences,
  NO_RECORDED_REASON,
  type AsBuiltChangeCategory,
  type AsBuiltDifferencesCounts,
  type AsBuiltDifferencesOptions,
  type AsBuiltDifferencesReport,
  type AsBuiltDimensionChange,
  type AsBuiltElementDifference,
  type AsBuiltMovement,
  type AsBuiltReason,
  type AsBuiltReasonKind,
  type AsBuiltResize,
  type AsBuiltRetype,
} from "./as-built-differences";
export {
  FEEDBACK_LOG_RECORD_KINDS,
  feedbackLogEntries,
  type FeedbackLogEntry,
  type FeedbackLogFilter,
  type FeedbackLogRecordKind,
  type FeedbackLogReport,
} from "./feedback-log";
