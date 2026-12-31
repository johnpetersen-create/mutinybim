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
  isValidOntologyExtension,
  matchOntologyAliases,
  ONTOLOGY_DERIVED_RULES,
  ONTOLOGY_EXTENSION_PATTERN,
  ONTOLOGY_GRAPH_FORMAT,
  ONTOLOGY_NODE_TYPE_IDS,
  ONTOLOGY_NODE_TYPES,
  ONTOLOGY_PREDICATE_IDS,
  ONTOLOGY_PREDICATES,
  ONTOLOGY_SCHEMA_VERSION,
  ontologyGraphExportSchema,
  ontologySchemaTable,
  parseOntologyGraphExport,
  type KnownOntologyNodeType,
  type KnownOntologyPredicate,
  type OntologyAliasMatch,
  type OntologyChangeImpactSummary,
  type OntologyCoverage,
  type OntologyDerivedRuleDef,
  type OntologyDirection,
  type OntologyEdge,
  type OntologyEdgeProvenance,
  type OntologyEvidenceRef,
  type OntologyExternalMapping,
  type OntologyGraphExport,
  type OntologyImpactItem,
  type OntologyMappingFidelity,
  type OntologyMissingLink,
  type OntologyNode,
  type OntologyNodeType,
  type OntologyNodeTypeDef,
  type OntologyPath,
  type OntologyPathStep,
  type OntologyPredicate,
  type OntologyPredicateDef,
  type OntologyQuantity,
  type OntologySchemaTable,
  type OntologyTruncation,
  type OntologyUnsupportedItem,
  type ParseOntologyExportResult,
} from "./ontology-schema";
export {
  DEFAULT_ONTOLOGY_MAX_DEPTH,
  DEFAULT_ONTOLOGY_MAX_EDGES,
  DEFAULT_ONTOLOGY_MAX_NODES,
  DEFAULT_ONTOLOGY_MAX_PATHS,
  MAX_ONTOLOGY_DEPTH,
  MAX_ONTOLOGY_EDGES,
  MAX_ONTOLOGY_NODES,
  MAX_ONTOLOGY_PATHS,
  queryChangeImpact,
  queryOntologyGraph,
  requirementsForOntologyAnchor,
  type ChangeImpactQueryOptions,
  type OntologyBranchInfo,
  type OntologyGraphQueryOptions,
  type OntologyVisibility,
} from "./ontology";
export {
  asBuiltDifferences,
  NO_RECORDED_REASON,
  recordedReasonsForElements,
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
