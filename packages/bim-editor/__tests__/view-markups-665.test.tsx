/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import {
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  SHEET_MARKUPS_FEATURE,
  VIEW_MARKUPS_FEATURE,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from '@permitzip/bim-kernel'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

function planWithMarkup(): ModelState {
  let model: ModelState = { modelId: 'vm-ui-665', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  function add(command: Command) {
    const result = withUpgradePolicy(
      (f) => f === SHEET_MARKUPS_FEATURE || f === VIEW_MARKUPS_FEATURE,
      () => executeCommand(model, command),
    )
    if (!result.ok) throw new Error(result.error.message)
    model = result.model
  }
  add({ type: 'create_level', levelId: 'level-1', name: 'Level 1', elevationMm: 0 })
  add({ type: 'create_view', viewId: 'plan-1', name: 'Level 1 Floor Plan', viewType: 'floor_plan', props: { level: 'Level 1', scale: 48 } })
  add({
    type: 'add_sheet_markup',
    itemId: 'vm-1',
    sheetId: 'plan-1',
    points: [{ x: 1000, y: 1000 }, { x: 4000, y: 1000 }],
    markup: { tool: 'marker', color: '#dc2626', widthMm: 2.4, note: 'Check clearance in model view' },
  })
  return model
}

describe('DrawingCanvas model-view markups (#665)', () => {
  it('renders Marker toolbar, existing view markups, and activates MarkupBar on M shortcut in a floor plan view', () => {
    const { container } = render(
      <TooltipProvider>
        <DrawingCanvas
          model={planWithMarkup()}
          target={{ kind: 'detail', viewId: 'plan-1' }}
          sheetTitle={{ projectName: 'Test', projectNumber: '1', firmName: 'Test' }}
          canEdit
          blockedReason=""
          submit={() => null}
          onOpenView={() => undefined}
        />
      </TooltipProvider>,
    )

    // Marker button and Markups menu are available directly in the model view.
    expect(screen.getByTestId('sheet-marker-toggle')).toBeTruthy()
    expect(screen.getByTestId('sheet-markups-menu').textContent).toContain('(1)')

    // Existing view markup renders in SheetMarkupLayer with its note label.
    expect(container.querySelector('[data-testid="sheet-markup-layer"]')).toBeTruthy()
    expect(container.querySelector('[data-markup-id="vm-1"]')).toBeTruthy()
    expect(container.querySelector('[data-markup-label="vm-1"]')).toBeTruthy()

    // Pressing M activates the markup tool and opens MarkupBar directly on the floor plan view.
    fireEvent.keyDown(window, { key: 'm' })
    expect(screen.getByTestId('sheet-markup-bar')).toBeTruthy()
    expect(screen.getByTestId('sheet-marker-toggle').getAttribute('aria-pressed')).toBe('true')
  })
})
