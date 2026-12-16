/**
 * @jest-environment jsdom
 *
 * Regression tests for printed-drawing hover hint synchronization between
 * ModelDrawingLayer's deduped hint emitter and child grips (PlanConnectGrip).
 */
import '@testing-library/jest-dom'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { useState } from 'react'
import { asElementId, type SourceCandidates } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../../host'
import { createLocalEditorHost } from '../../host/local'
import { PlanConnectGrip } from '../connect-grip/PlanConnectGrip'
import { useDedupedHint, useHintRef } from '../view-input/use-deduped-hint'

const ANSWER: SourceCandidates = {
  sourceWord: 'run',
  prompt: 'Needs a run. Drag to a run',
  candidates: [
    { sourceId: asElementId('duct-1'), label: 'Supply run', distanceMm: 1000 },
  ],
  refused: [],
}

function Harness({ sink }: { readonly sink: (msg: string | null) => void }) {
  const [host] = useState(() => createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' }))
  const [hovered, setHovered] = useState(false)
  const [tool, setTool] = useState<'select' | 'route'>('select')
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([])
  const { emitHint, hoverHint } = useDedupedHint(sink, tool, selectedIds)

  return (
    <EditorHostProvider host={host}>
      <div>
        <button
          type="button"
          onClick={() => {
            setHovered(true)
            hoverHint('Click to select it.')
          }}
        >
          hover-part
        </button>
        <button type="button" onClick={() => setSelectedIds(['duct-1'])}>
          select-duct
        </button>
        <button type="button" onClick={() => setSelectedIds([])}>
          clear-selection
        </button>
        <button type="button" onClick={() => setTool('route')}>
          switch-tool
        </button>
        <button type="button" onClick={() => emitHint(null)}>
          hide
        </button>
        <svg>
          {hovered && (
            <PlanConnectGrip
              elementId={asElementId('diffuser-1')}
              answer={ANSWER}
              at={{ x: 50, y: 50 }}
              paperMmPerPx={0.25}
              paperOf={() => ({ x: 50, y: 50 })}
              sourceUnder={() => null}
              outlineOf={() => null}
              onDrop={() => null}
              hint={emitHint}
              firstUseHint={hoverHint}
            />
          )}
        </svg>
      </div>
    </EditorHostProvider>
  )
}

describe('useDedupedHint + PlanConnectGrip synchronization', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('restores the hover hint after PlanConnectGrip shows its first-use hint and does not re-fire on re-render', () => {
    const emitted: Array<string | null> = []
    render(<Harness sink={(msg) => emitted.push(msg)} />)

    // First hover over an unconnected part emits "Click to select it.", then
    // mounting PlanConnectGrip writes its first-use hint through the same emitter.
    act(() => {
      fireEvent.click(screen.getByText('hover-part'))
    })
    expect(emitted).toEqual(['Click to select it.', 'Drag the + to a run'])

    // Moving the pointer again on the same part must emit "Click to select it."
    // (previously silently dropped because lastHintRef stayed "Click to select it.")
    // and must NOT re-trigger PlanConnectGrip's first-use effect.
    act(() => {
      fireEvent.click(screen.getByText('hover-part'))
    })
    expect(emitted).toEqual([
      'Click to select it.',
      'Drag the + to a run',
      'Click to select it.',
    ])

    // Consecutive identical hovers are still deduplicated.
    act(() => {
      fireEvent.click(screen.getByText('hover-part'))
    })
    expect(emitted).toHaveLength(3)
  })

  it('resets the dedup cache when selection or tool changes externally', () => {
    const emitted: Array<string | null> = []
    render(<Harness sink={(msg) => emitted.push(msg)} />)

    act(() => {
      fireEvent.click(screen.getByText('hover-part'))
    })
    act(() => {
      fireEvent.click(screen.getByText('hover-part'))
    })
    const countBeforeClear = emitted.length
    expect(emitted[countBeforeClear - 1]).toBe('Click to select it.')

    // External selection change (e.g. Escape clearing selection in BuildingModelSurface)
    // invalidates the dedup cache so the next hover emits even with the same text.
    act(() => {
      fireEvent.click(screen.getByText('select-duct'))
    })
    act(() => {
      fireEvent.click(screen.getByText('clear-selection'))
    })
    act(() => {
      fireEvent.click(screen.getByText('hover-part'))
    })
    expect(emitted.length).toBe(countBeforeClear + 1)
    expect(emitted[emitted.length - 1]).toBe('Click to select it.')
  })

  it.each(['select-duct', 'switch-tool'])('forwards the first hide after %s and deduplicates later hides', (change) => {
    const sink = jest.fn()
    render(<Harness sink={sink} />)
    fireEvent.click(screen.getByText('hover-part'))
    expect(sink).toHaveBeenLastCalledWith('Drag the + to a run')
    fireEvent.click(screen.getByText(change))
    sink.mockClear()
    fireEvent.click(screen.getByText('hide'))
    fireEvent.click(screen.getByText('hide'))
    expect(sink.mock.calls).toEqual([[null]])
  })

  it('forwards the same message to a replacement host', () => {
    const first = jest.fn()
    const next = jest.fn()
    const { rerender } = render(<Harness sink={first} />)
    fireEvent.click(screen.getByText('hover-part'))
    expect(first).toHaveBeenLastCalledWith('Drag the + to a run')
    rerender(<Harness sink={next} />)
    expect(next).toHaveBeenCalledWith('Drag the + to a run')
  })

  it('resumes after a host clear and only hides the current hover, preserving a newer host result', () => {
    const ids: string[] = []
    const sink = jest.fn()
    const { result, rerender } = renderHook(({ text }: { text: string | null }) => {
      const shared = useHintRef(text)
      return useDedupedHint(sink, 'select', ids, shared)
    }, { initialProps: { text: null as string | null } })
    const { hoverHint, clearHoverHint, emitHint } = result.current
    act(() => hoverHint('Continue from this end'))
    rerender({ text: 'Continue from this end' })
    act(() => hoverHint('Continue from this end'))
    expect(sink).toHaveBeenCalledTimes(1)
    rerender({ text: null })
    act(() => hoverHint('Continue from this end'))
    expect(sink).toHaveBeenCalledTimes(2)
    rerender({ text: 'Saved by another layer' })
    act(() => clearHoverHint())
    expect(sink).toHaveBeenCalledTimes(2)
    act(() => {
      hoverHint('Continue from this end')
      clearHoverHint()
      clearHoverHint()
      emitHint('Connection cancelled')
      clearHoverHint()
    })
    expect(sink.mock.calls.slice(2)).toEqual([['Continue from this end'], [null], ['Connection cancelled']])
    expect(result.current.hoverHint).toBe(hoverHint)
  })

  it('routes every hint write in ModelDrawingLayer through emitHint (no direct bridge.hint bypass)', () => {
    const src = readFileSync(
      resolve(__dirname, '../view-input/ModelDrawingLayer.tsx'),
      'utf8',
    )
    expect(src).not.toMatch(/bridge\.hint\s*\(/)
    expect(src).not.toMatch(/hint=\{bridge\.hint\}/)
    expect(src).toContain('useDedupedHint(bridge.hint')
  })
})
