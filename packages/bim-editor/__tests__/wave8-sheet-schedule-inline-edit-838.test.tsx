/**
 * @jest-environment jsdom
 *
 * Wave 8 (#838.2): Inline schedule editing directly on sheets.
 * - Double-clicking a placed list schedule viewport opens `SheetScheduleInlineEditor`
 *   anchored over the clicked cell, with an "Open full schedule" fallback.
 * - Enter / blur commits edits through the kernel's `KernelCellPlanner` (`set_element_values` / `set_parameters`).
 * - Escape cancels edits cleanly without invoking `submit`.
 * - Tab / Shift+Tab navigates cells; computed/read-only columns display explicit read-only
 *   feedback and refuse commits.
 * - `clampSheetOverlayRect` keeps the overlay strictly inside a 1440×900 viewport.
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  FIELD_PROVIDER_POINT,
  PARAMETER_SET_POINT,
  schedulePaperCellBoxes,
  scheduleV2Paper,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type ScheduleDefinitionV2,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { bindModelPacks, contribute, definePack, PackSet, unbindModelPacks } from '@permitzip/bim-kernel/packs'
import { commit, levelRecord, modelOf, openingRecord, wallRecord } from '../../bim-kernel/__tests__/q7-fixtures'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { clampSheetOverlayRect, resolveSheetScheduleGrid } from '../src/editor/views-sheets/SheetScheduleInlineEditor'

const MODEL_ID = 'wave8-sheet-inline-schedule-838'
const FINISH_KEY = 'sheetqa.finish'
const TRIM_FIELD = 'sheetqa.trim'
const STATUS_FIELD = 'sheetqa.status'
const SCHEDULE_VIEW_ID = 'v-door-schedule'
const SHEET_ID = 's-a101'

const qaPack = definePack(
  { id: 'sheetqa', name: 'Sheet inline schedule test pack', version: '1.0.0', kernel: '^1.0.0' },
  [
    contribute(PARAMETER_SET_POINT, [
      {
        id: 'sheetqa.parameters',
        label: 'Sheet QA values',
        parameters: [{ key: FINISH_KEY, label: 'Door finish', classes: ['arch.door'], valueType: 'text' }],
      },
    ]),
    contribute(FIELD_PROVIDER_POINT, [
      {
        id: 'sheetqa.fields',
        provider: {
          id: 'sheetqa.fields',
          fields: [
            {
              path: TRIM_FIELD,
              label: 'Finish',
              classes: ['arch.door'],
              valueType: 'text',
              writer: { kind: 'command', command: 'set_element_values', argument: FINISH_KEY },
              read: (el) => (el.kind === 'opening' ? String(el.values?.[FINISH_KEY] ?? '') : null),
            },
            {
              path: STATUS_FIELD,
              label: 'Review status',
              classes: ['arch.door'],
              valueType: 'text',
              writer: { kind: 'none', reason: 'Computed from QA review; edit in the review log.' },
              read: () => 'Approved',
            },
          ],
        },
      },
    ]),
  ],
)

const scheduleDef: ScheduleDefinitionV2 = {
  name: 'Door Finish Schedule',
  source: { kind: 'classes', classes: ['arch.door'], includeSubclasses: false },
  columns: [
    { id: 'finish', kind: 'field', path: TRIM_FIELD, heading: 'FINISH' },
    { id: 'status', kind: 'field', path: STATUS_FIELD, heading: 'REVIEW STATUS' },
  ],
  filters: [],
  sort: [],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: 'list' },
  display: { textSizeMm: 2.5, emptyText: 'NONE' },
}

function buildSheetWithSchedule(): ModelState {
  let m = modelOf(
    [
      levelRecord(),
      wallRecord('wall-1', { x: 0, y: 0 }, { x: 6000, y: 0 }),
      openingRecord('door-1', 'wall-1', 'door', 900, 2100, 1000),
      openingRecord('door-2', 'wall-1', 'door', 900, 2100, 3500),
    ],
    MODEL_ID,
  )
  m = commit(m, { type: 'set_element_values', elementIds: ['door-1'], values: { [FINISH_KEY]: 'Satin' } })
  m = commit(m, { type: 'set_element_values', elementIds: ['door-2'], values: { [FINISH_KEY]: 'Matte' } })
  m = commit(m, {
    type: 'create_view',
    viewId: SCHEDULE_VIEW_ID,
    name: 'Door Finish Schedule',
    viewType: 'schedule',
    props: { scheduleV2: scheduleDef },
  })
  m = commit(m, { type: 'create_sheet', sheetId: SHEET_ID, number: 'A-101', name: 'Door Schedule Sheet' })
  m = commit(m, {
    type: 'place_viewport',
    viewportId: 'vp-door-sched',
    sheetId: SHEET_ID,
    viewId: SCHEDULE_VIEW_ID,
    center: { x: 250, y: 180 },
  })
  return m
}

const SHARED_DIFFUSER_TYPE: PartTypeDefinition = {
  familyName: 'Supply Diffuser',
  typeName: '24x24 Plaque',
  typeMark: 'SD-A',
  category: 'air_terminal',
  typeParams: [{ name: 'finish', label: 'Finish', kind: 'text', default: 'White' }],
  typeValues: { finish: 'White' },
  instanceParams: [{ name: 'zone_note', label: 'Zone note', kind: 'text', default: 'Open Office' }],
  connectors: [],
  geometry: [{ kind: 'box', center: [0, 0, 100], size: [600, 600, 200] }],
  symbol: [{ kind: 'rect', center: [0, 0], size: [600, 600] }],
  tagFields: ['mark'],
  source: { kind: 'builtin', libraryVersion: '1.0.0' },
}

function buildSheetWithPartSchedule(viewId: string, def: ScheduleDefinitionV2): ModelState {
  let m = modelOf([levelRecord()], MODEL_ID)
  m = commit(m, {
    type: 'place_part',
    partId: 'sd-1',
    typeId: 'pt-sd-24',
    partType: SHARED_DIFFUSER_TYPE,
    levelId: 'lvl-1',
    position: { x: 1000, y: 1000 },
    offsetMm: 2700,
    mark: 'SD-1',
    values: { zone_note: 'North' },
  })
  m = commit(m, {
    type: 'place_part',
    partId: 'sd-2',
    typeId: 'pt-sd-24',
    levelId: 'lvl-1',
    position: { x: 4000, y: 1000 },
    offsetMm: 2700,
    mark: 'SD-2',
    values: { zone_note: 'South' },
  })
  m = commit(m, {
    type: 'create_view',
    viewId,
    name: def.name,
    viewType: 'schedule',
    props: { scheduleV2: def },
  })
  m = commit(m, { type: 'create_sheet', sheetId: SHEET_ID, number: 'A-101', name: 'Mechanical Schedule Sheet' })
  m = commit(m, {
    type: 'place_viewport',
    viewportId: `vp-${viewId}`,
    sheetId: SHEET_ID,
    viewId,
    center: { x: 250, y: 180 },
  })
  return m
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

beforeEach(() => bindModelPacks(MODEL_ID, PackSet.create([qaPack])))
afterEach(() => unbindModelPacks(MODEL_ID))

function renderSheet(overrides: {
  model?: ModelState
  canEdit?: boolean
  blockedReason?: string
  submit?: jest.Mock<string | null, [Command, string?]>
  onOpenView?: jest.Mock<void, [string]>
} = {}) {
  const model = overrides.model ?? buildSheetWithSchedule()
  const submit = overrides.submit ?? jest.fn<string | null, [Command, string?]>(() => null)
  const onOpenView = overrides.onOpenView ?? jest.fn<void, [string]>()
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  const sheet = (currentModel: ModelState, canEdit: boolean) => (
    <EditorHostProvider host={host}>
      <TooltipProvider>
        <DrawingCanvas
          target={{ kind: 'sheet', sheetId: SHEET_ID }}
          model={currentModel}
          sheetTitle={{ projectName: 'Wave 8 Inline Schedule', projectNumber: '2026-838', firmName: 'Test' }}
          canEdit={canEdit}
          blockedReason={overrides.blockedReason ?? ''}
          submit={submit}
          onOpenView={onOpenView}
        />
      </TooltipProvider>
    </EditorHostProvider>
  )
  const utils = render(sheet(model, overrides.canEdit ?? true))
  const refresh = (next: ModelState, editable: boolean) => utils.rerender(sheet(next, editable))
  return { ...utils, model, submit, onOpenView, refresh }
}

describe('Wave 8 (#838.2): Inline schedule editing directly on sheets', () => {
  it('opens inline editor on double-click and commits cell edits with Enter via kernel command', () => {
    const { submit, onOpenView } = renderSheet()
    const vpHit = screen.getByTestId('viewport-hit-Door Finish Schedule')

    expect(vpHit.querySelector('title')).toBeNull()
    expect(vpHit).toHaveAccessibleName('Door Finish Schedule')
    expect(vpHit).toHaveAttribute('aria-description', 'Double-click a cell to edit it. Drag a column edge to resize it.')
    fireEvent.doubleClick(vpHit)

    expect(screen.getByTestId('sheet-schedule-inline-editor')).toBeInTheDocument()
    expect(onOpenView).not.toHaveBeenCalled()

    const input = screen.getByTestId('sheet-schedule-cell-input') as HTMLInputElement
    expect(input.value).toBe('Satin')

    fireEvent.change(input, { target: { value: 'Brushed Bronze' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledWith(
      {
        type: 'set_element_values',
        elementIds: ['door-1'],
        values: { [FINISH_KEY]: 'Brushed Bronze' },
      },
      expect.stringContaining('Door Finish Schedule'),
    )
    expect(screen.queryByTestId('sheet-schedule-inline-editor')).not.toBeInTheDocument()
  })

  it('cancels edits on Escape without calling submit', () => {
    const { submit } = renderSheet()
    fireEvent.doubleClick(screen.getByTestId('viewport-hit-Door Finish Schedule'))

    const input = screen.getByTestId('sheet-schedule-cell-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Unsaved Draft' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(submit).not.toHaveBeenCalled()
    expect(screen.queryByTestId('sheet-schedule-inline-editor')).not.toBeInTheDocument()
  })

  it('navigates with Tab into a read-only/computed column, shows clear read-only feedback, and blocks commits', () => {
    const { submit } = renderSheet()
    fireEvent.doubleClick(screen.getByTestId('viewport-hit-Door Finish Schedule'))

    // Cell (0, 0) is editable FINISH; press Tab to move to cell (0, 1) REVIEW STATUS (read-only).
    const input = screen.getByTestId('sheet-schedule-cell-input')
    fireEvent.keyDown(input, { key: 'Tab' })

    expect(screen.getByTestId('sheet-schedule-cell-heading')).toHaveTextContent('REVIEW STATUS')
    expect(screen.getByTestId('sheet-schedule-readonly-badge')).toHaveTextContent(/Read-only/i)
    const feedback = screen.getByTestId('sheet-schedule-readonly-feedback')
    expect(feedback).toHaveTextContent('Approved')
    expect(feedback).toHaveTextContent('Computed from QA review')
    expect(screen.queryByTestId('sheet-schedule-cell-input')).not.toBeInTheDocument()

    // Pressing Enter on a read-only cell never calls submit.
    fireEvent.keyDown(feedback, { key: 'Enter' })
    expect(submit).not.toHaveBeenCalled()
  })

  it('preserves "Open full schedule" fallback link without committing a partial draft', () => {
    const { submit, onOpenView } = renderSheet()
    fireEvent.doubleClick(screen.getByTestId('viewport-hit-Door Finish Schedule'))

    const input = screen.getByTestId('sheet-schedule-cell-input')
    fireEvent.change(input, { target: { value: 'Draft Not Committed' } })

    const openFull = screen.getByTestId('sheet-schedule-open-full')
    expect(openFull).toHaveTextContent('Open full schedule')
    fireEvent.pointerDown(openFull)
    fireEvent.click(openFull)

    expect(submit).not.toHaveBeenCalled()
    expect(onOpenView).toHaveBeenCalledTimes(1)
    expect(onOpenView).toHaveBeenCalledWith(SCHEDULE_VIEW_ID)
    expect(screen.queryByTestId('sheet-schedule-inline-editor')).not.toBeInTheDocument()
  })

  it('clamps overlay coordinates strictly inside a 1440×900 canvas viewport', () => {
    const overlay = { width: 288, height: 136 }
    const viewport = { width: 1440, height: 900 }

    const bottomRight = clampSheetOverlayRect({ x: 1390, y: 860, w: 60, h: 24 }, viewport, overlay, 10)
    expect(bottomRight.left).toBeGreaterThanOrEqual(10)
    expect(bottomRight.left + overlay.width).toBeLessThanOrEqual(viewport.width - 10)
    expect(bottomRight.top).toBeGreaterThanOrEqual(10)
    expect(bottomRight.top + overlay.height).toBeLessThanOrEqual(viewport.height - 10)

    const topLeft = clampSheetOverlayRect({ x: -30, y: -20, w: 40, h: 20 }, viewport, overlay, 10)
    expect(topLeft.left).toBe(10)
    expect(topLeft.top).toBe(10)
  })

  it('derives cell paper-mm bounds directly from kernel schedulePaperCellBoxes', () => {
    const model = buildSheetWithSchedule()
    const view = model.elements[SCHEDULE_VIEW_ID] as ViewElement
    const viewportRect = { min: { x: 42.5, y: 18.25 }, max: { x: 242.5, y: 140 } }

    const grid = resolveSheetScheduleGrid(model, view, [{ viewportId: 'vp-door-sched', rect: viewportRect }])
    expect(grid).not.toBeNull()
    if (!grid) return

    const expectedBoxes = schedulePaperCellBoxes(scheduleV2Paper(model, scheduleDef), {
      x: viewportRect.min.x,
      y: viewportRect.min.y,
    })

    expect(grid.cells).toHaveLength(expectedBoxes.length)
    expectedBoxes.forEach((box, idx) => {
      const cell = grid.cells[idx]
      expect(cell).toBeDefined()
      if (!cell) return
      expect(cell.rowIndex).toBe(box.rowIndex)
      expect(cell.colIndex).toBe(box.colIndex)
      expect(cell.columnId).toBe(box.columnId)
      expect(cell.rect.min.x).toBeCloseTo(box.xMm, 6)
      expect(cell.rect.min.y).toBeCloseTo(box.yMm, 6)
      expect(cell.rect.max.x).toBeCloseTo(box.xMm + box.widthMm, 6)
      expect(cell.rect.max.y).toBeCloseTo(box.yMm + box.heightMm, 6)
    })
  })

  it.each(['access revoked', 'instance added'])('retires an outdated type confirmation on refresh (%s)', (change) => {
    const model = buildSheetWithPartSchedule('v-air-type-sched', {
      ...scheduleDef,
      name: 'Air Device Type Schedule',
      source: { kind: 'classes', classes: ['mep.air_terminal'], includeSubclasses: true },
      columns: [{ id: 'finish', kind: 'parameter', path: 'finish', heading: 'FINISH' }],
      sort: [{ path: 'mark', direction: 'asc' }],
    })
    const { submit, refresh } = renderSheet({ model })
    fireEvent.doubleClick(screen.getByTestId('viewport-hit-Air Device Type Schedule'))
    const edit = () => {
      const input = screen.getByTestId('sheet-schedule-cell-input')
      fireEvent.change(input, { target: { value: 'Anodized' } })
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    edit()
    expect(screen.getByTestId('sheet-schedule-confirm-banner')).toHaveTextContent('across 2 elements')
    const next = change === 'instance added' ? commit(model, {
      type: 'place_part', partId: 'sd-3', typeId: 'pt-sd-24', levelId: 'lvl-1',
      position: { x: 7000, y: 1000 }, offsetMm: 2700, mark: 'SD-3',
    }) : model
    refresh(next, change !== 'access revoked')
    const stale = screen.queryByTestId('sheet-schedule-confirm-apply')
    if (stale) fireEvent.click(stale)
    expect(submit).not.toHaveBeenCalled()
    expect(screen.queryByTestId('sheet-schedule-confirm-banner')).not.toBeInTheDocument()
    if (change === 'access revoked') {
      expect(screen.getByTestId('sheet-schedule-readonly-feedback')).toBeInTheDocument()
      refresh(model, true)
      expect(screen.queryByTestId('sheet-schedule-confirm-banner')).not.toBeInTheDocument()
    }
    edit()
    expect(screen.getByTestId('sheet-schedule-confirm-banner')).toHaveTextContent(
      change === 'instance added' ? 'across 3 elements' : 'across 2 elements',
    )
    expect(submit).not.toHaveBeenCalled()
  })

  it('pauses typeScope edits for explicit confirmation on Enter and blur, and commits only after clicking "Apply to all"', () => {
    const typeScheduleDef: ScheduleDefinitionV2 = {
      name: 'Air Device Type Schedule',
      source: { kind: 'classes', classes: ['mep.air_terminal'], includeSubclasses: true },
      columns: [
        { id: 'finish', kind: 'parameter', path: 'finish', heading: 'FINISH' },
        { id: 'mark', kind: 'field', path: 'mark', heading: 'MARK' },
      ],
      filters: [],
      sort: [{ path: 'mark', direction: 'asc' }],
      groups: [],
      grandTotals: false,
      itemize: true,
      presentation: { kind: 'list' },
      display: { textSizeMm: 2.5, emptyText: 'NONE' },
    }
    const model = buildSheetWithPartSchedule('v-air-type-sched', typeScheduleDef)
    const { submit } = renderSheet({ model })

    fireEvent.doubleClick(screen.getByTestId('viewport-hit-Air Device Type Schedule'))
    const input = screen.getByTestId('sheet-schedule-cell-input') as HTMLInputElement
    expect(input.value).toBe('White')

    // Enter must NOT silently commit a shared type-scope edit.
    fireEvent.change(input, { target: { value: 'Matte Black' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(submit).not.toHaveBeenCalled()
    const banner = screen.getByTestId('sheet-schedule-confirm-banner')
    expect(banner).toHaveTextContent('This edits the shared type across 2 elements')
    expect(screen.getByTestId('sheet-schedule-confirm-apply')).toHaveTextContent('Apply to all')
    expect(screen.getByTestId('sheet-schedule-confirm-apply')).toHaveAttribute('data-variant', 'default')
    expect(screen.getByTestId('sheet-schedule-open-full')).toHaveTextContent('Open full schedule')

    // Cancel clears the confirmation banner without submitting.
    fireEvent.click(screen.getByTestId('sheet-schedule-confirm-cancel'))
    expect(submit).not.toHaveBeenCalled()
    expect(screen.queryByTestId('sheet-schedule-confirm-banner')).not.toBeInTheDocument()

    // Blur must also pause for confirmation rather than silently committing.
    fireEvent.change(input, { target: { value: 'Anodized' } })
    fireEvent.blur(input, { relatedTarget: document.body })

    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByTestId('sheet-schedule-confirm-banner')).toHaveTextContent(
      'This edits the shared type across 2 elements',
    )

    // Clicking "Apply to all" explicitly commits the shared type command, pinned to the
    // revision it was planned on so a change that lands first refuses it.
    fireEvent.click(screen.getByTestId('sheet-schedule-confirm-apply'))
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledWith(
      {
        type: 'batch_edits',
        label: 'Schedule cell edit',
        expectedHeadRevision: model.revision,
        commands: [{
          type: 'set_parameters',
          id: 'sd-1',
          scope: 'type',
          values: { finish: 'Anodized' },
        }],
      },
      expect.stringContaining('Air Device Type Schedule'),
    )
    expect(screen.queryByTestId('sheet-schedule-inline-editor')).not.toBeInTheDocument()
  })

  const groupedScheduleDef: ScheduleDefinitionV2 = {
    name: 'Grouped Air Device Schedule',
    source: { kind: 'classes', classes: ['mep.air_terminal'], includeSubclasses: true },
    columns: [
      { id: 'zone_note', kind: 'parameter', path: 'zone_note', heading: 'ZONE' },
      { id: 'type_name', kind: 'field', path: 'type_name', heading: 'TYPE' },
    ],
    filters: [],
    sort: [{ path: 'type_name', direction: 'asc' }],
    groups: [{ path: 'type_name', header: false, footer: false, totals: false }],
    grandTotals: false,
    itemize: false,
    presentation: { kind: 'list' },
    display: { textSizeMm: 2.5, emptyText: 'NONE' },
  }

  it('names the locked item count and asks before changing just one remaining instance', () => {
    const original = buildSheetWithPartSchedule('v-air-grouped-sched', groupedScheduleDef)
    const model = commit(original, { type: 'set_element_locks', ids: ['sd-2'], locked: true })
    const { submit } = renderSheet({ model })
    fireEvent.doubleClick(screen.getByTestId('viewport-hit-Grouped Air Device Schedule'))
    const input = screen.getByTestId('sheet-schedule-cell-input')
    fireEvent.change(input, { target: { value: 'West Wing' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByTestId('sheet-schedule-confirm-banner')).toHaveTextContent('Changes 1 of 2 items on this row. 1 is locked and stays as it is.')
    fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }))
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]?.[0]).toMatchObject({
      type: 'batch_edits', expectedHeadRevision: model.revision,
      commands: [{ type: 'set_parameters', id: 'sd-1', scope: 'instance', values: { zone_note: 'West Wing' } }],
    })
  })

  it('pauses groupedRows (>1 element) edits for explicit confirmation on Enter and blur, and commits only after clicking "Apply to all"', () => {
    const model = buildSheetWithPartSchedule('v-air-grouped-sched', groupedScheduleDef)
    const { submit } = renderSheet({ model })

    fireEvent.doubleClick(screen.getByTestId('viewport-hit-Grouped Air Device Schedule'))
    const input = screen.getByTestId('sheet-schedule-cell-input') as HTMLInputElement

    // Enter must pause for confirmation on a grouped row covering 2 elements.
    fireEvent.change(input, { target: { value: 'West Wing' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByTestId('sheet-schedule-confirm-banner')).toHaveTextContent(
      'This grouped row updates 2 elements',
    )

    // Cancel clears confirmation without submitting.
    fireEvent.click(screen.getByTestId('sheet-schedule-confirm-cancel'))
    expect(submit).not.toHaveBeenCalled()
    expect(screen.queryByTestId('sheet-schedule-confirm-banner')).not.toBeInTheDocument()

    // Blur must also pause for confirmation on a grouped row.
    fireEvent.change(input, { target: { value: 'East Wing' } })
    fireEvent.blur(input, { relatedTarget: document.body })

    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByTestId('sheet-schedule-confirm-banner')).toHaveTextContent(
      'This grouped row updates 2 elements',
    )

    // Clicking "Apply to all" commits the grouped batch command.
    fireEvent.click(screen.getByTestId('sheet-schedule-confirm-apply'))
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]?.[0]).toMatchObject({
      type: 'batch_edits',
      expectedHeadRevision: model.revision,
      commands: expect.arrayContaining([
        expect.objectContaining({ type: 'set_parameters', id: 'sd-1', scope: 'instance', values: { zone_note: 'East Wing' } }),
        expect.objectContaining({ type: 'set_parameters', id: 'sd-2', scope: 'instance', values: { zone_note: 'East Wing' } }),
      ]),
    })
    expect(screen.queryByTestId('sheet-schedule-inline-editor')).not.toBeInTheDocument()
  })
})
