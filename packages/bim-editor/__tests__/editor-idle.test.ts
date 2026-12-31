/** @jest-environment node */
import {
  EDITOR_BUSY_REASONS,
  editorIdle,
  editorIdleAttributes,
  type EditorBusyReason,
  type EditorIdleSignals,
} from '../src/editor/idle'
import { editorIdle as exportedEditorIdle } from '../src/index'
import { CameraPlacement } from '../src/editor/views-sheets/view-camera-memory'

const ALL_SETTLED: EditorIdleSignals = {
  connecting: false,
  saving: false,
  loadingSheet: false,
  loadingPanel: false,
  drawing: false,
  fontsLoading: false,
}

const SIGNAL_FOR_REASON: ReadonlyArray<readonly [EditorBusyReason, keyof EditorIdleSignals]> = [
  ['connecting', 'connecting'],
  ['saving', 'saving'],
  ['loading-sheet', 'loadingSheet'],
  ['loading-panel', 'loadingPanel'],
  ['drawing', 'drawing'],
  ['fonts', 'fontsLoading'],
]

describe('editorIdle', () => {
  it('is re-exported from the @permitzip/bim-editor root barrel', () => {
    expect(exportedEditorIdle).toBe(editorIdle)
  })

  it('returns idle=true and reason=null only when every readiness signal is settled', () => {
    const state = editorIdle(ALL_SETTLED)
    expect(state).toEqual({ idle: true, reason: null })
    expect(editorIdleAttributes(state)).toEqual({ 'data-mutiny-idle': 'true' })
    expect('data-mutiny-busy' in editorIdleAttributes(state)).toBe(false)
  })

  it.each(SIGNAL_FOR_REASON)('reports busy reason "%s" when %s is true', (reason, field) => {
    const busy = editorIdle({ ...ALL_SETTLED, [field]: true })
    expect(busy).toEqual({ idle: false, reason })
    expect(editorIdleAttributes(busy)).toEqual({
      'data-mutiny-idle': 'false',
      'data-mutiny-busy': reason,
    })

    const settled = editorIdle(ALL_SETTLED)
    expect(settled).toEqual({ idle: true, reason: null })
    expect(editorIdleAttributes(settled)).toEqual({ 'data-mutiny-idle': 'true' })
  })

  it('resolves overlapping busy signals in strict priority order', () => {
    expect(EDITOR_BUSY_REASONS).toEqual([
      'connecting',
      'saving',
      'loading-sheet',
      'loading-panel',
      'drawing',
      'fonts',
    ])

    let signals: EditorIdleSignals = {
      connecting: true,
      saving: true,
      loadingSheet: true,
      loadingPanel: true,
      drawing: true,
      fontsLoading: true,
    }

    for (const [expectedReason, field] of SIGNAL_FOR_REASON) {
      expect(editorIdle(signals)).toEqual({ idle: false, reason: expectedReason })
      signals = { ...signals, [field]: false }
    }

    expect(editorIdle(signals)).toEqual({ idle: true, reason: null })
  })
})

describe('CameraPlacement.subscribe', () => {
  it('notifies subscribers only when inFlight transitions between false and true', () => {
    const placement = new CameraPlacement()
    const listener = jest.fn()
    const unsub = placement.subscribe(listener)

    expect(placement.inFlight).toBe(false)
    const first = placement.start()
    expect(placement.inFlight).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)

    // Overlapping second placement does not double-notify while already in flight.
    const second = placement.start()
    expect(listener).toHaveBeenCalledTimes(1)

    placement.finish(first)
    expect(placement.inFlight).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)

    placement.finish(second)
    expect(placement.inFlight).toBe(false)
    expect(listener).toHaveBeenCalledTimes(2)

    unsub()
    const third = placement.start()
    placement.finish(third)
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
