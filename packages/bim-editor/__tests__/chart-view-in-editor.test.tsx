/**
 * @jest-environment jsdom
 *
 * A chart view in the editor (#2505): it opens as its drawing, its properties
 * name what it reads, and nothing offers a scale, a crop box or a live model
 * it doesn't have.
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, asRevision, commandSchema, executeCommand, withUpgradePolicy, type ModelState, type ViewElement } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { catalogTarget } from '../src/editor/parts-list/placement-target'
import { placeSurfaceNow } from '../src/editor/place-planned-live'
import { doubleClickOpensView } from '../src/editor/views-sheets/placed-view-actions'
import { VIEW_TYPE_LABEL, isDrawingOnlyView } from '../src/editor/views-sheets/types'
import { ViewPropertiesPanel } from '../src/editor/views-sheets/ViewPropertiesPanel'

beforeAll(() => {
  globalThis.ResizeObserver ??= class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

function chartModel(): ModelState {
  return [
    { type: 'create_view', viewId: 'rooms', name: 'Room Schedule', viewType: 'schedule', props: { scheduleV2: { name: 'Rooms', source: { kind: 'classes', classes: ['gen.space'], includeSubclasses: true }, columns: [{ id: 'level', kind: 'field', path: 'level' }, { id: 'area', kind: 'field', path: 'area' }], filters: [], sort: [], groups: [], grandTotals: false, itemize: true, presentation: { kind: 'list' }, display: { textSizeMm: 2.5, emptyText: 'NONE' } } } },
    { type: 'create_view', viewId: 'chart', name: 'Room area by level', viewType: 'chart', props: { chart: { v: 1, space: 'xy', sources: [{ id: 'rooms', source: 'schedule', params: { viewId: 'rooms' } }], layers: [{ id: 'a', source: 'rooms', mark: 'bar', fields: { x: 'level', y: 'area' }, aggregate: 'sum' }] } } },
  ].reduce<ModelState>((model, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)))
    if (!result.ok) throw new Error(result.error.message)
    return result.model
  }, { modelId: 'charts', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS })
}

describe('a chart view in the editor', () => {
  it('says what it reads and offers nothing it has not got', () => {
    const model = chartModel()
    render(
      <EditorHostProvider host={createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })}>
        <TooltipProvider>
          <ViewPropertiesPanel view={model.elements.chart as ViewElement} canEdit blockedReason="Read-only" submit={() => null} references={[]} display="drawing" onDisplay={jest.fn()} onRename={jest.fn()} elements={model.elements} />
        </TooltipProvider>
      </EditorHostProvider>,
    )
    expect(screen.getByText('Chart')).toBeInTheDocument()
    expect(screen.getByTestId('chart-view-facts')).toHaveTextContent('Reads: Room Schedule')
    expect(screen.queryByTestId('view-display')).toBeNull()
    expect(screen.queryByLabelText('Scale')).toBeNull()
  })

  it('opens as its drawing and never takes a part', () => {
    const view = { id: 'chart', name: 'Room area', viewType: 'chart' } as const
    const plan = { id: 'plan', name: 'First floor', viewType: 'floor_plan' } as const
    expect(isDrawingOnlyView(view)).toBe(true)
    expect(VIEW_TYPE_LABEL.chart).toBe('Chart')
    expect(doubleClickOpensView(view)).toBe(true)
    const active = placeSurfaceNow({ openKind: 'view', view, showDrawing: true, sheetLabel: null })
    expect(active.canPlace).toBe(false)
    expect(catalogTarget({ open: { kind: 'view', id: 'chart' }, active, views: [view, plan], tabs: [{ kind: 'view', id: 'plan' }], recentPlanIds: [], frames: [] }).item).toEqual({ kind: 'view', id: 'plan' })
  })
})
