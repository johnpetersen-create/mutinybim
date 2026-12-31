/**
 * @jest-environment jsdom
 *
 * Splitting a placed schedule from its sheet: the panel that adds sections and sets their heights, and editing a
 * cell from whichever section prints it.
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { FIELD_PROVIDER_POINT, PARAMETER_SET_POINT, documentIndex, scheduleSectionPlan, sheetViewportOverlaps, type Command, type ModelState, type ScheduleDefinitionV2, type ViewElement } from '@permitzip/bim-kernel'
import { bindModelPacks, contribute, definePack, PackSet, unbindModelPacks } from '@permitzip/bim-kernel/packs'
import { commit, levelRecord, modelOf, openingRecord, wallRecord } from '../../bim-kernel/__tests__/q7-fixtures'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { parsePaperHeightMm } from '../src/editor/views-sheets/ScheduleSplitSection'
import { resolveSheetScheduleGrid } from '../src/editor/views-sheets/SheetScheduleInlineEditor'

const MODEL_ID = 'schedule-split-section'
const FINISH = 'splitqa.finish'
const DOORS = 40
const pack = definePack({ id: 'splitqa', name: 'Split schedule test pack', version: '1.0.0', kernel: '^1.0.0' }, [
  contribute(PARAMETER_SET_POINT, [{ id: 'splitqa.parameters', label: 'Split values', parameters: [{ key: FINISH, label: 'Finish', classes: ['arch.door'], valueType: 'text' }] }]),
  contribute(FIELD_PROVIDER_POINT, []),
])
const definition: ScheduleDefinitionV2 = {
  name: 'Doors',
  source: { kind: 'classes', classes: ['arch.door'], includeSubclasses: true },
  columns: [
    { id: 'mark', kind: 'field', path: 'mark', heading: 'MARK' },
    { id: 'finish', kind: 'parameter', path: FINISH, heading: 'FINISH', widthMm: 40 },
  ],
  filters: [],
  sort: [{ path: 'mark', direction: 'asc' }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: 'list' },
  display: { textSizeMm: 2.5, emptyText: 'NONE' },
}
const doorId = (n: number) => `d-${String(n).padStart(2, '0')}`

function build(...more: Command[]): ModelState {
  const doors = Array.from({ length: DOORS }, (_, i) => openingRecord(doorId(i + 1), 'wall', 'door', 900, 2100, 500 + i * 1200))
  const m = modelOf([levelRecord(), wallRecord('wall', { x: 0, y: 0 }, { x: 60_000, y: 0 }), ...doors], MODEL_ID)
  const base: Command[] = [
    { type: 'create_view', viewId: 'v', name: 'Doors', viewType: 'schedule', props: { scheduleV2: definition } },
    { type: 'create_sheet', sheetId: 's1', number: 'A-601', name: 'Schedules' },
    { type: 'create_sheet', sheetId: 's2', number: 'A-602', name: 'Schedules' },
    { type: 'place_viewport', viewportId: 'a', sheetId: 's1', viewId: 'v', center: { x: 100, y: 160 } },
  ]
  return [...base, ...more].reduce((state, command) => commit(state, command), m)
}
const height = (viewportId: string, maxHeightMm: number): Command => ({ type: 'set_schedule_section', viewportId, maxHeightMm })
const section = (viewportId: string, sheetId: string, x: number): Command => ({ type: 'add_schedule_section', viewportId, viewId: 'v', sheetId, topLeft: { x, y: 20 } })
const split = () => build(height('a', 100), section('b', 's1', 300))
const planOf = (m: ModelState) => scheduleSectionPlan(m, m.elements.v as ViewElement)

beforeAll(() => {
  // jsdom has no PointerEvent: without one, which button was pressed is dropped.
  if (!('PointerEvent' in window)) Object.defineProperty(window, 'PointerEvent', { value: MouseEvent, configurable: true })
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})
beforeEach(() => bindModelPacks(MODEL_ID, PackSet.create([pack])))
afterEach(() => unbindModelPacks(MODEL_ID))

/** The sheet, saving what it is sent into a model it then draws. */
function open(start: ModelState, canEdit = true) {
  let model = start
  const sent: Command[] = []
  const onOpenSheet = jest.fn<void, [string]>()
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  const submit = (command: Command): string | null => {
    sent.push(command)
    model = commit(model, command)
    return null
  }
  const sheet = () => (
    <EditorHostProvider host={host}>
      <TooltipProvider>
        <DrawingCanvas target={{ kind: 'sheet', sheetId: 's1' }} model={model} sheetTitle={{ projectName: 'P', projectNumber: '1', firmName: 'F' }} canEdit={canEdit} blockedReason="Ask for edit access." submit={submit} onOpenView={jest.fn()} onOpenSheet={onOpenSheet} />
      </TooltipProvider>
    </EditorHostProvider>
  )
  const { rerender } = render(sheet())
  return { sent, onOpenSheet, model: () => model, refresh: () => act(() => rerender(sheet())) }
}
const hit = (viewportId: string) => {
  const el = document.querySelector(`[data-viewport-id="${viewportId}"]`)
  if (!el) throw new Error(`${viewportId} isn't on the sheet`)
  return el
}
const pick = (viewportId: string) => {
  fireEvent.pointerDown(hit(viewportId), { button: 0 })
  fireEvent.pointerUp(hit(viewportId), { button: 0 })
}

describe('the split panel', () => {
  it('sets a height, then continues in the next column beside it', () => {
    const page = open(build())
    pick('a')
    const field = screen.getByTestId('schedule-section-height')
    fireEvent.change(field, { target: { value: '4' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(page.sent.at(-1)).toMatchObject({ type: 'set_schedule_section', viewportId: 'a', maxHeightMm: 101.6 })
    page.refresh()
    // Nowhere for the rest to go yet, and it says so.
    expect(screen.getByTestId('schedule-split-problem')).toHaveTextContent(/isn't enough room for schedule "Doors".*Add another section/)

    fireEvent.click(screen.getByTestId('schedule-continue-column'))
    expect(page.sent.at(-1)).toMatchObject({ type: 'add_schedule_section', viewId: 'v', sheetId: 's1' })
    page.refresh()
    const plan = planOf(page.model())
    expect(plan?.sections.map((s) => s.viewport.sheetId)).toEqual(['s1', 's1'])
    expect(plan?.sections[1]?.rows.to).toBe(DOORS)
    expect(sheetViewportOverlaps(page.model(), 's1')).toEqual([])
    expect(screen.queryByTestId('schedule-split-problem')).not.toBeInTheDocument()
    expect(screen.getByTestId('schedule-section-2')).toHaveAttribute('aria-current', 'true')
  })

  it('puts a section added after the first ahead of the later ones', () => {
    const page = open(build(height('a', 80), section('b', 's2', 20)))
    pick('a')
    fireEvent.click(screen.getByTestId('schedule-continue-column'))
    expect(planOf(page.model())?.sections.map((s) => s.viewport.sheetId)).toEqual(['s1', 's1', 's2'])
  })

  it('refuses a height it can’t use, and lets an empty one run to the bottom', () => {
    const page = open(split())
    pick('a')
    const field = screen.getByTestId('schedule-section-height')
    fireEvent.change(field, { target: { value: 'tall' } })
    fireEvent.blur(field)
    expect(page.sent).toEqual([])
    expect(screen.getByTestId('schedule-split-error')).toHaveTextContent(/Type a height from/)
    fireEvent.change(field, { target: { value: '' } })
    fireEvent.blur(field)
    expect(page.sent.at(-1)).toMatchObject({ type: 'set_schedule_section', maxHeightMm: null })
  })

  it('opens a section on another sheet, and joins them back into one', () => {
    const page = open(build(height('a', 80), section('b', 's2', 20)))
    pick('a')
    fireEvent.click(screen.getByTestId('schedule-section-2'))
    expect(page.onOpenSheet).toHaveBeenCalledWith('s2')
    fireEvent.click(screen.getByTestId('schedule-join'))
    expect(documentIndex(page.model()).placementsByView.get('v')).toHaveLength(1)
    expect(planOf(page.model())).toBeNull()
  })

  it('changes nothing for someone who can only look', () => {
    open(split(), false)
    pick('a')
    for (const id of ['schedule-section-height', 'schedule-continue-column', 'schedule-join']) expect(screen.getByTestId(id)).toBeDisabled()
  })

  it('reads a bare number as inches on paper, or millimetres in a metric model', () => {
    expect(parsePaperHeightMm('10', 'imperial')).toBeCloseTo(254)
    expect(parsePaperHeightMm('10.5', 'imperial')).toBeCloseTo(266.7)
    expect(parsePaperHeightMm(`1' 2"`, 'imperial')).toBeCloseTo(355.6)
    expect(parsePaperHeightMm('250', 'metric')).toBeCloseTo(250)
    expect(parsePaperHeightMm('tall', 'imperial')).toBeNull()
  })
})

describe('a section with no rows yet', () => {
  it('shows where it is on the sheet, so it can be picked and removed', () => {
    const page = open(build(section('b', 's1', 300)))
    expect(screen.getByTestId('empty-section-b')).toHaveTextContent('Section 2 of Doors: no rows yet')
    pick('b')
    expect(screen.getByTestId('schedule-section-2')).toHaveTextContent('No rows yet')
    fireEvent.click(screen.getByText('Take off this sheet'))
    expect(documentIndex(page.model()).placementsByView.get('v')).toHaveLength(1)
  })
})

describe('editing a cell from a continuation', () => {
  const rect = (x: number) => ({ min: { x, y: 20 }, max: { x: x + 1, y: 21 } })

  it('finds each row once, in the section that prints it', () => {
    const m = split()
    const view = m.elements.v as ViewElement
    const both = resolveSheetScheduleGrid(m, view, [{ viewportId: 'a', rect: rect(20) }, { viewportId: 'b', rect: rect(300) }])
    const marks = both?.cells.filter((c) => c.columnId === 'mark') ?? []
    expect(marks.map((c) => c.rowIndex)).toEqual(Array.from({ length: DOORS }, (_, i) => i))
    const b = resolveSheetScheduleGrid(m, view, [{ viewportId: 'b', rect: rect(300) }])
    const first = b?.cells[0]
    const from = planOf(m)!.sections[1]!.rows.from
    expect([first?.rowIndex, first?.rawValue]).toEqual([from, doorId(from + 1).toUpperCase()])
    expect(b?.rowCount).toBe(DOORS)
  })

  it('saves into the one schedule, on the element whose row it is', () => {
    const page = open(split())
    const from = planOf(page.model())!.sections[1]!.rows.from
    fireEvent.doubleClick(hit('b'))
    const input = screen.getByTestId('sheet-schedule-cell-input')
    fireEvent.change(input, { target: { value: 'Oak' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(page.sent.at(-1)).toMatchObject({ type: 'set_element_values', elementIds: [doorId(from + 1)] })
  })
})
