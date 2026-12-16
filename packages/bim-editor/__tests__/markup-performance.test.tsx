/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom'
import { toast } from 'sonner'
import { Profiler } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  DEFAULT_SETTINGS,
  SHEET_MARKUPS_FEATURE,
  asElementId,
  asRevision,
  buildSheetBaseScene,
  executeCommand,
  sheetBaseSceneStats,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from '@permitzip/bim-kernel'
import { TooltipProvider } from '../src/ui/tooltip'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { LiveStrokePathBuilder } from '../src/editor/views-sheets/markup-tools'

if (typeof globalThis.ResizeObserver === 'undefined') {
  class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver
}
if (typeof globalThis.PointerEvent === 'undefined') {
  class PolyfillPointerEvent extends MouseEvent {
    pointerId: number
    pointerType: string
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 1
      this.pointerType = init.pointerType ?? 'mouse'
    }
  }
  globalThis.PointerEvent = PolyfillPointerEvent as unknown as typeof PointerEvent
}

function makeSheetModel(withMarkups = 0): ModelState {
  let m: ModelState = { modelId: 'mk-ui-perf', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const apply = (cmd: Command) => {
    const res = withUpgradePolicy(
      (f) => f === SHEET_MARKUPS_FEATURE,
      () => executeCommand(m, cmd),
    )
    if (!res.ok) throw new Error(res.error.message)
    m = { ...res.model, revision: asRevision(m.revision + 1) }
  }
  apply({ type: 'create_level', levelId: 'l1', name: 'Level 1', elevationMm: 0 })
  apply({ type: 'create_view', viewId: 'v1', name: 'Plan', viewType: 'floor_plan', crop: { min: { x: 0, y: 0 }, max: { x: 5000, y: 5000 } }, props: { level: 'Level 1', scale: 100 } })
  apply({ type: 'create_sheet', sheetId: 's-1', number: 'M-101', name: 'Mechanical Plan' })
  apply({ type: 'place_viewport', viewportId: 'vp-1', sheetId: 's-1', viewId: 'v1', center: { x: 300, y: 250 } })
  for (let i = 0; i < withMarkups; i++) {
    apply({
      type: 'add_sheet_markup',
      itemId: `mk-seed-${i}`,
      sheetId: 's-1',
      points: [
        { x: 100 + i * 50, y: 100 },
        { x: 130 + i * 50, y: 100 },
      ],
      markup: { tool: 'marker', color: '#dc2626', widthMm: 2.4, status: 'open', note: 'Check this load', markupKind: 'callout' },
    })
  }
  return m
}

function mockOverlayRect(svg: Element) {
  Object.defineProperty(svg, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, width: 914.4, height: 609.6, right: 914.4, bottom: 609.6, x: 0, y: 0, toJSON: () => ({}) }),
  })
  Object.defineProperty(svg, 'setPointerCapture', { configurable: true, value: jest.fn() })
}

describe('Markup tool smoothness and performance invariants', () => {
  it('LiveStrokePathBuilder chunks 2,000 samples in O(1) per flush with C1 midpoint continuity', () => {
    const builder = new LiveStrokePathBuilder({ x: 10, y: 10 }, { chunkSize: 32 })
    let maxChunkPathLen = 0
    for (let i = 1; i <= 2000; i++) {
      builder.append({ x: 10 + i * 0.6, y: 10 + Math.sin(i * 0.2) * 15 })
      if (i % 4 === 0) {
        for (const u of builder.flush()) {
          if (u.d.length > maxChunkPathLen) maxChunkPathLen = u.d.length
        }
      }
    }
    const finalUpdates = builder.flush()
    expect(builder.points.length).toBe(2001)
    expect(finalUpdates.length).toBeLessThanOrEqual(2)
    // Bounded chunk size keeps each DOM `d` attribute small even at 2,000+ points.
    expect(maxChunkPathLen).toBeLessThan(1500)
  })

  it('causes 0 DrawingCanvas React renders per pointermove during an active markup stroke and 0 base-sheet rebuilds on commit', () => {
    let model = makeSheetModel(1)
    const sheetTitle = { projectName: 'Perf', projectNumber: '2026-001', firmName: 'MutinyBIM' }
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    let canvasRenders = 0
    const onRender = () => {
      canvasRenders += 1
    }
    const submitted: Command[] = []
    const submit = jest.fn((cmd: Command) => {
      submitted.push(cmd)
      const res = withUpgradePolicy(
        (f) => f === SHEET_MARKUPS_FEATURE,
        () => executeCommand(model, cmd),
      )
      if (!res.ok) return res.error.message
      model = { ...res.model, revision: asRevision(model.revision + 1) }
      return null
    })

    // Use synchronous rAF in JSDOM so imperative DOM updates flush deterministically.
    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    }
    try {
      const { rerender } = render(
        <EditorHostProvider host={host}>
          <TooltipProvider>
            <Profiler id="drawing-canvas" onRender={onRender}>
              <DrawingCanvas
                target={{ kind: 'sheet', sheetId: 's-1' }}
                model={model}
                sheetTitle={sheetTitle}
                canEdit
                blockedReason=""
                submit={submit}
                onOpenView={jest.fn()}
                tool="markup"
              />
            </Profiler>
          </TooltipProvider>
        </EditorHostProvider>,
      )

      expect(screen.getByText('Check this load')).toBeInTheDocument()
      // The note is drawn by the layer once, as paper prints it: black on a white mask, not in the ink colour.
      const noteLabels = screen.getAllByTestId('sheet-markup-label')
      expect(noteLabels).toHaveLength(1)
      expect(noteLabels[0]!.getAttribute('fill')).toBe('#000000')
      expect(noteLabels[0]!.querySelector('rect')?.getAttribute('fill')).toBe('white')
      expect(noteLabels[0]!.getAttribute('data-markup-label')).toBe('mk-seed-0')
      const previewGroup = screen.getByTestId('sheet-markup-preview')
      const overlay = screen.getByTestId('sheet-markup-layer').nextElementSibling
      if (!overlay || overlay.tagName.toLowerCase() !== 'svg') throw new Error('expected interactive overlay svg')
      mockOverlayRect(overlay)
      const baseBefore = buildSheetBaseScene(model, 's-1', sheetTitle)
      const buildsBefore = sheetBaseSceneStats().builds

      // Reset render counter right before starting a 100-sample freehand stroke.
      canvasRenders = 0
      fireEvent.pointerDown(overlay, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
      for (let i = 1; i <= 100; i++) {
        fireEvent.pointerMove(overlay, { button: 0, pointerId: 1, clientX: 100 + i * 3, clientY: 100 + Math.sin(i * 0.2) * 12 })
      }

      // Invariant: markup.canvasRerendersPerPointerMove === 0
      expect(canvasRenders).toBe(0)
      // Live SVG path(s) rendered imperatively into the preview layer.
      expect(previewGroup.querySelectorAll('path').length).toBeGreaterThanOrEqual(1)

      fireEvent.pointerUp(overlay, { button: 0, pointerId: 1, clientX: 400, clientY: 100 })
      expect(submitted).toHaveLength(1)
      expect(submitted[0]?.type).toBe('add_sheet_markup')
      expect(previewGroup.children.length).toBe(0)

      // Re-render with the post-commit model: base sheet scene must not rebuild (0 rebuilds).
      rerender(
        <EditorHostProvider host={host}>
          <TooltipProvider>
            <Profiler id="drawing-canvas" onRender={onRender}>
              <DrawingCanvas
                target={{ kind: 'sheet', sheetId: 's-1' }}
                model={model}
                sheetTitle={sheetTitle}
                canEdit
                blockedReason=""
                submit={submit}
                onOpenView={jest.fn()}
                tool="markup"
              />
            </Profiler>
          </TooltipProvider>
        </EditorHostProvider>,
      )

      expect(buildSheetBaseScene(model, 's-1', sheetTitle)).toBe(baseBefore)
      expect(sheetBaseSceneStats().builds - buildsBefore).toBe(0)
      const markupLayer = screen.getByTestId('sheet-markup-layer')
      expect(markupLayer.querySelectorAll('[data-markup-id]').length).toBe(2)
    } finally {
      globalThis.requestAnimationFrame = origRaf
    }
  })

  it('batches eraser drag hits into a single batch_documents command on pointerup with 0 mid-drag commits', () => {
    const model = makeSheetModel(3)
    const sheetTitle = { projectName: 'Perf', projectNumber: '2026-001', firmName: 'MutinyBIM' }
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    const submit = jest.fn(() => null)

    render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <DrawingCanvas
            target={{ kind: 'sheet', sheetId: 's-1' }}
            model={model}
            sheetTitle={sheetTitle}
            canEdit
            blockedReason=""
            submit={submit}
            onOpenView={jest.fn()}
            tool="markup"
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )

    fireEvent.click(screen.getByTestId('markup-tool-eraser'))
    const overlay = screen.getByTestId('sheet-markup-layer').nextElementSibling
    if (!overlay || overlay.tagName.toLowerCase() !== 'svg') throw new Error('expected interactive overlay svg')
    mockOverlayRect(overlay)

    // Swipe across all 3 seeded markups at x=115, x=165, x=215, y=100.
    fireEvent.pointerDown(overlay, { button: 0, pointerId: 1, clientX: 115, clientY: 100 })
    fireEvent.pointerMove(overlay, { button: 0, pointerId: 1, clientX: 165, clientY: 100 })
    fireEvent.pointerMove(overlay, { button: 0, pointerId: 1, clientX: 215, clientY: 100 })
    // Zero commits while dragging!
    expect(submit).toHaveBeenCalledTimes(0)

    fireEvent.pointerUp(overlay, { button: 0, pointerId: 1, clientX: 215, clientY: 100 })
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledWith(
      {
        type: 'batch_documents',
        label: 'Erase 3 markups',
        commands: [
          { type: 'delete_drawing_item', itemId: asElementId('mk-seed-0') },
          { type: 'delete_drawing_item', itemId: asElementId('mk-seed-1') },
          { type: 'delete_drawing_item', itemId: asElementId('mk-seed-2') },
        ],
      },
      'erase 3 markups',
    )
  })
})

describe('markup owner preflight on an unmarked sheet (#1180)', () => {
  afterEach(() => jest.restoreAllMocks())

  it.each(['whole-model', 'visible-slice', 'clean'] as const)('checks %s without printing or editing', async (coverage) => {
    const base = makeSheetModel()
    const mark = makeSheetModel(1).elements['mk-seed-0']!
    if (mark.kind !== 'drawing_item') throw new Error('Expected a markup')
    const model = coverage === 'clean' ? base : {
      ...base,
      elements: { ...base.elements, [mark.id]: { ...mark, ownerId: asElementId('retired-sheet') } },
    }
    const warning = jest.spyOn(toast, 'warning')
    const success = jest.spyOn(toast, 'success')
    const submit = jest.fn(() => null)
    render(
      <EditorHostProvider host={createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })}>
        <TooltipProvider>
          <DrawingCanvas
            target={{ kind: 'sheet', sheetId: 's-1' }}
            model={model}
            modelCoverage={coverage === 'clean' ? 'whole-model' : coverage}
            sheetTitle={{ projectName: 'Review', projectNumber: '001', firmName: 'Demo' }}
            canEdit={false}
            blockedReason="Read only"
            submit={submit}
            onOpenView={jest.fn()}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )
    const menu = screen.getByTestId('sheet-markups-menu')
    expect(menu).toHaveTextContent('Markups (0)')
    fireEvent.keyDown(menu, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Check markup owners on all sheets' }))
    if (coverage === 'clean') {
      expect(success).toHaveBeenCalledWith('All review markups have a sheet.')
      expect(warning).not.toHaveBeenCalled()
    } else {
      expect(success).not.toHaveBeenCalled()
      if (coverage === 'whole-model') expect(warning).toHaveBeenCalledWith(expect.stringMatching(/mk-seed-0.*retired-sheet/))
      else {
        expect(warning).toHaveBeenCalledWith(expect.stringContaining('Load the whole model'))
        expect(warning).not.toHaveBeenCalledWith(expect.stringContaining('retired-sheet'))
      }
    }
    expect(submit).not.toHaveBeenCalled()
  })
})
