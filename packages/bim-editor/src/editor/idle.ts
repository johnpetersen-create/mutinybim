/**
 * Why the editor is not idle yet, ordered from most fundamental (session and
 * persistence) down to view/sheet rendering and font settlement.
 */
export const EDITOR_BUSY_REASONS = [
  'connecting',
  'saving',
  'loading-sheet',
  'loading-panel',
  'drawing',
  'fonts',
] as const

export type EditorBusyReason = (typeof EDITOR_BUSY_REASONS)[number]

/**
 * Real readiness signals owned by the editor surface. Every flag is derived
 * synchronously from live state — no arbitrary timers or sleeps.
 */
export interface EditorIdleSignals {
  /** Model config, add-ons, initial snapshot, or live sync connection is still opening or disconnected. */
  readonly connecting: boolean
  /** Local edits are pending, retrying, unconfirmed, or the connection is degraded while saving. */
  readonly saving: boolean
  /** The active sheet/drawing canvas chunk, linked backgrounds, sheet images, or sheet preview is loading. */
  readonly loadingSheet: boolean
  /** An on-demand panel, dialog, or editor tool chunk is still loading. */
  readonly loadingPanel: boolean
  /** A 2D/3D view is mid-draw (camera placing/moving, printed view rasterizing, or linked 3D references loading). */
  readonly drawing: boolean
  /** Page fonts (`document.fonts`) or sheet note fonts are still loading. */
  readonly fontsLoading: boolean
}

export interface EditorIdleState {
  readonly idle: boolean
  readonly reason: EditorBusyReason | null
}

/**
 * Combine the editor's readiness signals into one deterministic idle state and
 * primary busy reason. Returns `{ idle: true, reason: null }` only when every
 * signal reports settled.
 */
export function editorIdle(signals: EditorIdleSignals): EditorIdleState {
  if (signals.connecting) return { idle: false, reason: 'connecting' }
  if (signals.saving) return { idle: false, reason: 'saving' }
  if (signals.loadingSheet) return { idle: false, reason: 'loading-sheet' }
  if (signals.loadingPanel) return { idle: false, reason: 'loading-panel' }
  if (signals.drawing) return { idle: false, reason: 'drawing' }
  if (signals.fontsLoading) return { idle: false, reason: 'fonts' }
  return { idle: true, reason: null }
}

/**
 * Read-only DOM attributes published on the editor root container.
 * `data-mutiny-busy` is present only when `data-mutiny-idle="false"`.
 */
export function editorIdleAttributes(state: EditorIdleState): {
  readonly 'data-mutiny-idle': 'true' | 'false'
  readonly 'data-mutiny-busy'?: EditorBusyReason
} {
  return state.idle || state.reason === null
    ? { 'data-mutiny-idle': 'true' }
    : { 'data-mutiny-idle': 'false', 'data-mutiny-busy': state.reason }
}
