export * from './host'
export {
  createLocalEditorHost,
  historyRouter,
  memoryPreferences,
  type LocalEditorHostOptions,
  type LocalFirmPartsPort,
  createLocalDataHost,
  jsonAnswer,
  CONNECT_AGENT_DOC_HREF,
  MUTINYBIM_REPOSITORY_URL,
  createLocalShellHost,
  type LocalShellHostOptions,
} from './host/local'
export type * from '@permitzip/bim-editor-host'
export {
  SpaceBoundaryProperties,
  SPACE_ROLE_LABELS,
  BOUNDARY_OVERRIDE_LABELS,
  buildSpaceRoleCommand,
  buildEdgeBoundaryOverrideCommand,
  type SpaceBoundaryPropertiesProps,
} from './editor/spaces/SpaceBoundaryProperties'
export {
  SiteOrientationControl,
  buildSiteOrientationCommand,
  type SiteOrientationControlProps,
} from './editor/site/SiteOrientationControl'
export {
  PerformanceLibraryPanel,
  createDefaultScheduleGrid,
  createDefaultCurveGrid,
  buildUpsertScheduleCommand,
  buildDeleteScheduleCommand,
  buildUpsertCurveCommand,
  buildDeleteCurveCommand,
  sampleCurvePreviewSeries,
  type PerformanceLibraryPanelProps,
  type CurvePreviewSeries,
} from './editor/ventilation/PerformanceLibraryPanel'
export {
  ScenarioComparePanel,
  SCENARIO_PRESETS,
  buildPresetScenarioOverlay,
  type ScenarioComparePanelProps,
  type ScenarioPresetId,
  type ScenarioPresetMeta,
} from './editor/ventilation/ScenarioComparePanel'
export {
  EDITOR_BUSY_REASONS,
  editorIdle,
  editorIdleAttributes,
  type EditorBusyReason,
  type EditorIdleSignals,
  type EditorIdleState,
} from './editor/idle'
export {
  ACTIONABLE_AX_ROLES,
  INTRINSIC_TOGGLE_AX_ROLES,
  agentReadinessFromReport,
  axNodeSchema,
  axPropertySchema,
  axTreeSnapshotSchema,
  axValueSchema,
  checkAccessibilityTree,
  evaluateAgentReadiness,
  formatAgentReadinessResult,
  formatAxTreeCheckReport,
  parseAccessibilityTree,
  type AgentReadinessResult,
  type AgentReadinessStatus,
  type AxFinding,
  type AxFindingCode,
  type AxFindingSeverity,
  type AxNode,
  type AxProperty,
  type AxTreeCheckReport,
  type AxTreeSnapshot,
  type AxValue,
  type CheckAccessibilityTreeOptions,
  type EvaluateAgentReadinessOptions,
  type ParseAxTreeResult,
} from './editor/accessibility/ax-tree-checker'
export {
  captureDomAxTree,
  normalizeCdpAxTree,
  serializeAxTreeSnapshot,
  type CaptureAxTreeOptions,
  type DomDocumentLike,
  type DomElementLike,
} from './editor/accessibility/ax-tree-capture'
