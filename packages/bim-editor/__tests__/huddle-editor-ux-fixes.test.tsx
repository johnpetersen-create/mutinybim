/**
 * @jest-environment jsdom
 *
 * Regression tests for editor UX bugs #393, #394, and #395:
 * - #393: Arrow-key nudging of selected model elements in 2D drawing views (respecting working_angle)
 *         and Esc cancelling an active nudge burst.
 * - #394: `suppressHint` prevents DrawingCanvas from stacking a second ToolHintBar at bottom-3
 *         behind the host surface's active hint/warning pill.
 * - #395: Sheet MarkupBar exposes a one-click "Clear all" action wired to `clear_sheet_markups`.
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  asRevision,
  buildViewScene,
  commandSchema,
  DEFAULT_SETTINGS,
  executeCommand,
  viewOnPaper,
  withUpgradePolicy,
  type ModelState,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { DrawingCanvas, drawingModelNudgeAxis } from '../src/editor/views-sheets/DrawingCanvas'
import { MarkupBar } from '../src/editor/views-sheets/MarkupBar'
import { DEFAULT_MARKUP_BRUSH } from '../src/editor/views-sheets/markup-tools'
import type { ModelEditBridge } from '../src/editor/view-input/bridge'

function run(model: ModelState, ...cmds: Array<Record<string, unknown> & { type: string }>): ModelState {
  let cur = model
  for (const raw of cmds) {
    const res = withUpgradePolicy(
      () => true,
      () => executeCommand(cur, commandSchema.parse(raw)),
    )
    if (!res.ok) throw new Error(`${raw.type} failed: ${res.error.message}`)
    cur = { ...res.model, revision: asRevision(cur.revision + 1) }
  }
  return cur
}

function planAndSheetModel(workingAngleDeg = 0): ModelState {
  let m: ModelState = { modelId: 'ux-fixes', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  m = run(
    m,
    { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
    ...(workingAngleDeg !== 0 ? [{ type: 'set_working_angle', angleDeg: workingAngleDeg }] : []),
    {
      type: 'create_view',
      viewId: 'v-plan',
      name: 'Level 1 Plan',
      viewType: 'floor_plan',
      props: { level: 'L1', scale: 48, ...(workingAngleDeg !== 0 ? { orientation: 'working_angle' } : {}) },
    },
    { type: 'create_sheet', sheetId: 's-1', number: 'M-101', name: 'Mechanical Plan' },
    { type: 'place_viewport', viewportId: 'vp-1', sheetId: 's-1', viewId: 'v-plan', center: { x: 400, y: 300 } },
    {
      type: 'add_sheet_markup',
      itemId: 'mk-1',
      sheetId: 's-1',
      points: [
        { x: 100, y: 100 },
        { x: 140, y: 120 },
      ],
      markup: { tool: 'marker', color: '#dc2626', widthMm: 0.9, opacity: 0.92, status: 'open' },
    },
  )
  return m
}

function makeBridge(overrides: Partial<ModelEditBridge> = {}): ModelEditBridge {
  return {
    canEdit: true,
    blockedReason: '',
    tool: 'select',
    selectedIds: ['seg-1'],
    hover: () => null,
    highlighted: () => null,
    tab: () => null,
    select: jest.fn(),
    selectBox: () => '',
    moveBy: () => null,
    nudge: jest.fn(() => 'Nudged 1" east.'),
    cancelNudge: jest.fn(() => true),
    submit: () => null,
    runDrag: {
      begin: () => null,
      preview: () => null,
      previewModel: () => null,
      end: () => null,
      toLength: () => null,
    },
    tools: {
      previewSplit: () => '',
      split: () => '',
      previewRoute: () => null,
      clickRoute: () => '',
      finishRoute: () => null,
      cancelRoute: () => false,
      routeLastPoint: () => null,
      routePreviewModel: () => null,
      routeTicks: () => [],
    },
    hint: jest.fn(),
    ...overrides,
  }
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

it('keeps the sheet readable on hover while preserving the view name and in-place editing', () => {
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  const submit = jest.fn(() => null)
  render(
    <EditorHostProvider host={host}>
      <TooltipProvider>
        <DrawingCanvas
          target={{ kind: 'sheet', sheetId: 's-1' }}
          model={planAndSheetModel()}
          sheetTitle={{ projectName: 'Drawing set', projectNumber: '001', firmName: 'Test' }}
          canEdit
          blockedReason=""
          submit={submit}
          onOpenView={jest.fn()}
        />
      </TooltipProvider>
    </EditorHostProvider>,
  )
  const hit = screen.getByTestId('viewport-hit-Level 1 Plan')
  fireEvent.pointerEnter(hit)
  expect(hit.querySelector('title')).toBeNull()
  expect(hit).not.toHaveAttribute('title')
  expect(hit).toHaveAccessibleName('Level 1 Plan')
  expect(hit).toHaveAttribute('aria-description', 'Double-click to edit it on the sheet.')
  fireEvent.doubleClick(hit)
  expect(screen.getByLabelText('Editing Level 1 Plan on the sheet')).toBeInTheDocument()
  expect(screen.queryByTestId('viewport-hit-Level 1 Plan')).not.toBeInTheDocument()
  fireEvent.doubleClick(screen.getByTestId('sheet-dim'))
  expect(screen.getByTestId('viewport-hit-Level 1 Plan')).toHaveAccessibleName('Level 1 Plan')
  expect(submit).not.toHaveBeenCalled()
})

describe('Issue #393: Arrow-key nudging of selected model elements in 2D drawings', () => {
  it('only offers paging keys on idle sheets, including read-only ones', () => {
    const model = planAndSheetModel()
    const onSheetKey = jest.fn(() => true)
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    function canvas(ids: string[], markup = false) {
      return (
        <EditorHostProvider host={host}>
          <TooltipProvider>
            <DrawingCanvas
              target={{ kind: 'sheet', sheetId: 's-1' }}
              model={model}
              sheetTitle={{ projectName: 'Drawing set', projectNumber: '2026-001', firmName: 'Test' }}
              canEdit={false}
              blockedReason="Read only"
              submit={jest.fn(() => null)}
              onOpenView={jest.fn()}
              onSheetKey={onSheetKey}
              modelEdit={makeBridge({ selectedIds: ids })}
              tool={markup ? 'markup' : 'select'}
            />
          </TooltipProvider>
        </EditorHostProvider>
      )
    }
    const { rerender } = render(canvas(['seg-1']))
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    rerender(canvas([], true))
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(onSheetKey).not.toHaveBeenCalled()
    rerender(canvas([]))
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(onSheetKey).toHaveBeenCalledTimes(1)
    fireEvent(screen.getByTestId('viewport-hit-Level 1 Plan'), new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(onSheetKey).toHaveBeenCalledTimes(1)
  })

  it('computes unit model axes respecting working_angle rotation and PageUp/PageDown elevation', () => {
    const m = planAndSheetModel(30)
    const view = m.elements['v-plan'] as ViewElement
    const drawn = buildViewScene(m, 'v-plan')
    const vop = viewOnPaper(m, view, drawn.frame!)
    const right = drawingModelNudgeAxis(vop, 'ArrowRight')
    const up = drawingModelNudgeAxis(vop, 'ArrowUp')
    // Screen right/up stay orthogonal unit vectors aligned with the rotated working angle.
    expect(Math.hypot(right.x, right.y, right.z)).toBeCloseTo(1, 4)
    expect(Math.hypot(up.x, up.y, up.z)).toBeCloseTo(1, 4)
    expect(right.x * up.x + right.y * up.y + right.z * up.z).toBeCloseTo(0, 4)
    expect(Math.abs(right.y)).toBeCloseTo(Math.sin((30 * Math.PI) / 180), 4)
    expect(right.z).toBeCloseTo(0, 4)
    expect(up.z).toBeCloseTo(0, 4)
    expect(drawingModelNudgeAxis(vop, 'PageUp')).toEqual({ x: 0, y: 0, z: 1 })
    expect(drawingModelNudgeAxis(vop, 'PageDown')).toEqual({ x: 0, y: 0, z: -1 })
  })

  it('nudges selected model elements on Arrow keys and cancels on Escape inside a 2D plan view', () => {
    const model = planAndSheetModel(0)
    const bridge = makeBridge({ selectedIds: ['seg-1'] })
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <DrawingCanvas
            target={{ kind: 'detail', viewId: 'v-plan' }}
            model={model}
            sheetTitle={{ projectName: 'Nudge Test', projectNumber: '2026-001', firmName: 'Test' }}
            canEdit
            blockedReason=""
            submit={jest.fn(() => null)}
            onOpenView={jest.fn()}
            modelEdit={bridge}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )

    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: false })
    expect(bridge.nudge).toHaveBeenCalledTimes(1)
    expect(bridge.nudge).toHaveBeenCalledWith(['seg-1'], 'ArrowRight', false, expect.objectContaining({ x: expect.closeTo(1, 3), y: expect.closeTo(0, 3), z: 0 }))
    expect(bridge.hint).toHaveBeenCalledWith('Nudged 1" east.')

    fireEvent.keyDown(window, { key: 'ArrowUp', shiftKey: true })
    expect(bridge.nudge).toHaveBeenCalledWith(['seg-1'], 'ArrowUp', true, expect.objectContaining({ x: expect.closeTo(0, 3), y: expect.closeTo(1, 3), z: 0 }))

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(bridge.cancelNudge).toHaveBeenCalledTimes(1)
    expect(bridge.select).not.toHaveBeenCalled()
  })
})

describe('Issue #394: Suppress duplicate bottom ToolHintBar when host hint is active', () => {
  it('hides drawing-tool-hint when suppressHint is true and shows it when false', () => {
    const model = planAndSheetModel(0)
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    const { rerender } = render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <DrawingCanvas
            target={{ kind: 'sheet', sheetId: 's-1' }}
            model={model}
            sheetTitle={{ projectName: 'Hint Test', projectNumber: '2026-001', firmName: 'Test' }}
            canEdit
            blockedReason=""
            submit={jest.fn(() => null)}
            onOpenView={jest.fn()}
            suppressHint={false}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )
    expect(screen.getByTestId('drawing-tool-hint')).toBeInTheDocument()

    rerender(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <DrawingCanvas
            target={{ kind: 'sheet', sheetId: 's-1' }}
            model={model}
            sheetTitle={{ projectName: 'Hint Test', projectNumber: '2026-001', firmName: 'Test' }}
            canEdit
            blockedReason=""
            submit={jest.fn(() => null)}
            onOpenView={jest.fn()}
            suppressHint={true}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )
    expect(screen.queryByTestId('drawing-tool-hint')).not.toBeInTheDocument()
  })
})

describe('Issue #395: One-click Clear all on sheet MarkupBar', () => {
  it('renders Clear all when markups exist and dispatches clear_sheet_markups from DrawingCanvas', () => {
    const onClearAll = jest.fn()
    const { rerender } = render(
      <TooltipProvider>
        <MarkupBar brush={DEFAULT_MARKUP_BRUSH} onChange={jest.fn()} onDone={jest.fn()} openCount={1} totalCount={3} onClearAll={onClearAll} />
      </TooltipProvider>,
    )
    const clearBtn = screen.getByTestId('markup-clear-all')
    fireEvent.click(clearBtn)
    expect(onClearAll).toHaveBeenCalledTimes(1)

    rerender(
      <TooltipProvider>
        <MarkupBar brush={DEFAULT_MARKUP_BRUSH} onChange={jest.fn()} onDone={jest.fn()} openCount={0} totalCount={0} onClearAll={onClearAll} />
      </TooltipProvider>,
    )
    expect(screen.queryByTestId('markup-clear-all')).not.toBeInTheDocument()

    const model = planAndSheetModel(0)
    const submit = jest.fn(() => null)
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <DrawingCanvas
            target={{ kind: 'sheet', sheetId: 's-1' }}
            model={model}
            sheetTitle={{ projectName: 'Markup Test', projectNumber: '2026-001', firmName: 'Test' }}
            canEdit
            blockedReason=""
            submit={submit}
            onOpenView={jest.fn()}
            tool="markup"
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )
    fireEvent.click(screen.getByTestId('markup-clear-all'))
    expect(submit).toHaveBeenCalledWith({ type: 'clear_sheet_markups', sheetId: 's-1' }, 'clear all sheet markups')
  })
})
