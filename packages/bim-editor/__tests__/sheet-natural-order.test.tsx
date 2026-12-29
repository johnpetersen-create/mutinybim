import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { asElementId, DEFAULT_SETTINGS, documentIndex, executeCommand, setOrder, sheetsShowingElements, withUpgradePolicy, type Command, type ModelState, asRevision } from '@permitzip/bim-kernel'
import { comparisonSheets } from '../src/editor/branches/pinned-comparison'
import { drawingChoices } from '../src/editor/questions/drawing-refs'
import { TooltipProvider } from '../src/ui/tooltip'
import { ViewsSheetsPanel } from '../src/editor/views-sheets/ViewsSheetsPanel'
import { useSheetPager } from '../src/editor/views-sheets/SheetPager'

function run(model: ModelState, cmd: Command): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd))
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`)
  return { ...res.model, revision: asRevision(model.revision + 1) }
}

function modelWithLevel(): ModelState {
  const empty: ModelState = { modelId: 'sheet-natural-order', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  return run(empty, { type: 'create_level', levelId: 'lvl-1', name: 'L1', elevationMm: 0 })
}

function panel(model: ModelState, onRequest = jest.fn(), canEdit = true) {
  return (
    <TooltipProvider>
      <ViewsSheetsPanel model={model} canEdit={canEdit} blockedReason={canEdit ? '' : 'Read only'} open={{ kind: 'model', mode: '3d' }} onOpen={jest.fn()} onRequest={onRequest} onRenameView={jest.fn()} />
    </TooltipProvider>
  )
}

function rowNumbers(): string[] {
  return Array.from(document.querySelectorAll('[data-testid^="sheet-row-"]')).map((row) => (row.getAttribute('data-testid') ?? '').replace('sheet-row-', ''))
}

function withSheets(model: ModelState, sheets: readonly (readonly [string, string, number?])[]): ModelState {
  return sheets.reduce((m, [sheetId, number, sortOrder]) => run(m, { type: 'create_sheet', sheetId, number, name: `Sheet ${number}`, ...(sortOrder === undefined ? {} : { sortOrder }) }), model)
}

async function sortBy(trigger: 'views-group-sort-trigger' | 'sheets-sort-trigger', label: string) {
  fireEvent.keyDown(screen.getByTestId(trigger), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: label }))
}

/** The headings directly under a list, in the order shown. */
function headings(testId: string): string[] {
  return Array.from(screen.getByTestId(testId).children).map((group) => group.querySelector('button span.truncate')?.textContent ?? '')
}

/** A sheet for each number, bound in the order given. */
function withPages(model: ModelState, numbers: readonly string[]): ModelState {
  return numbers.reduce((m, number, at) => run(m, { type: 'create_sheet', sheetId: number, number, name: `Sheet ${number}`, fields: { page_order: String(at + 1) } }), model)
}

describe('Sheet browser order', () => {
  beforeAll(() => {
    HTMLElement.prototype.hasPointerCapture = () => false
    HTMLElement.prototype.setPointerCapture = () => undefined
    HTMLElement.prototype.releasePointerCapture = () => undefined
    HTMLElement.prototype.scrollIntoView = () => undefined
  })

  test('an empty sheet list leads to manual sheet creation without an agent shortcut', async () => {
    const onRequest = jest.fn()
    render(panel(modelWithLevel(), onRequest))
    expect(screen.getByText(/No sheets yet/)).toHaveTextContent('Choose + → New sheet')
    expect(screen.queryByRole('button', { name: /with the agent/i })).not.toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('button', { name: 'New view or sheet' }), { key: 'Enter' })
    const create = await screen.findByRole('menuitem', { name: 'New sheet' })
    expect(screen.queryByRole('menuitem', { name: /with the agent/i })).not.toBeInTheDocument()
    fireEvent.click(create)
    expect(onRequest).toHaveBeenCalledWith({ kind: 'new_sheet' })
  })

  test('read-only browsers offer no creation hints and keep new sheet disabled', async () => {
    const onRequest = jest.fn()
    render(panel(modelWithLevel(), onRequest, false))
    expect(screen.getByText('No sheets yet.')).toBeInTheDocument()
    expect(screen.queryByText(/Make a floor plan/)).not.toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('button', { name: 'New view or sheet' }), { key: 'Enter' })
    const create = await screen.findByRole('menuitem', { name: 'New sheet' })
    expect(create).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(create)
    expect(onRequest).not.toHaveBeenCalled()
  })

  test('sheets created out of order list in number order, even when only some carry a sortOrder', () => {
    const m = withSheets(modelWithLevel(), [['a', 'S-107', 10], ['b', 'S-201', 20], ['c', 'S-001'], ['d', 'S-100'], ['e', 'S-101'], ['f', 'S-102'], ['g', 'S-106']])
    render(panel(m))
    expect(rowNumbers()).toEqual(['S-001', 'S-100', 'S-101', 'S-102', 'S-106', 'S-107', 'S-201'])
  })

  test('adding S-001 after S-201 puts it first, and renaming re-sorts without touching other numbers', () => {
    let m = withSheets(modelWithLevel(), [['a', 'S-100'], ['b', 'S-201']])
    const view = render(panel(m))
    expect(rowNumbers()).toEqual(['S-100', 'S-201'])
    m = withSheets(m, [['c', 'S-001']])
    view.rerender(panel(m))
    expect(rowNumbers()).toEqual(['S-001', 'S-100', 'S-201'])
    m = run(m, { type: 'set_sheet_properties', sheetId: 'a', number: 'S-300' })
    view.rerender(panel(m))
    expect(rowNumbers()).toEqual(['S-001', 'S-201', 'S-300'])
  })

  test('S-9 before S-10, suffixes after their base, leading zeros kept', () => {
    const m = withSheets(modelWithLevel(), [['a', 'S-10'], ['b', 'S-9'], ['c', 'S-101A'], ['d', 'S-101'], ['e', 'S-002']])
    render(panel(m))
    expect(rowNumbers()).toEqual(['S-002', 'S-9', 'S-10', 'S-101', 'S-101A'])
  })

  test('grouping views by sheet follows the printed set with unplaced views last', async () => {
    let model = withSheets(modelWithLevel(), [['a', 'A-101'], ['s', 'S-9']])
    for (const [id, sortOrder] of [['a', 1], ['s', 2], ['unplaced', 0]] as const) {
      const viewId = `plan-${id}`
      model = run(model, {
        type: 'create_view', viewId, name: viewId, viewType: 'floor_plan',
        crop: { min: { x: 0, y: 0 }, max: { x: 2000, y: 2000 } },
        props: { level: 'L1', scale: 100, sortOrder },
      })
      if (id !== 'unplaced') model = run(model, { type: 'place_viewport', viewportId: `vp-${id}`, sheetId: id, viewId, center: { x: 200, y: 200 } })
    }
    render(panel(model))
    fireEvent.keyDown(screen.getByTestId('views-group-sort-trigger'), { key: 'Enter' })
    fireEvent.click(await screen.findByText('Sheet placement'))
    expect(headings('views-section-content')).toEqual(['Sheet A-101', 'Sheet S-9', 'Unplaced views'])
    await sortBy('views-group-sort-trigger', 'Order / Level')
    const views = within(screen.getByTestId('views-section-content'))
    expect(views.getAllByText(/^(Sheet S-9|Sheet A-101|Unplaced views)$/).map((el) => el.textContent))
      .toEqual(['Sheet S-9', 'Sheet A-101', 'Unplaced views'])
  })

  test('question references and comparisons use sheet order while changed pages stay first', () => {
    const before = withSheets(modelWithLevel(), [['a', 'M-101'], ['b', 'A-001'], ['c', 'S-10'], ['d', 'S-9']])
    const after = run(before, { type: 'delete_sheet', sheetId: 'd' })
    const expected = ['S-9', 'S-10', 'A-001', 'M-101']
    expect(drawingChoices(before).map((row) => row.label.split(' ')[0])).toEqual(expected)
    const all = comparisonSheets(before, after, [])
    expect(all.map((row) => row.number)).toEqual(expected)
    const changes = all.filter((row) => row.number === 'M-101')
    expect(comparisonSheets(before, after, changes).map((row) => row.number)).toEqual(['M-101', 'S-9', 'S-10', 'A-001'])
  })

  test('a set with its own page order keeps it in Print order and in Previous and Next', async () => {
    const order = ['A-101', 'M-101', 'A-102']
    const m = withPages(modelWithLevel(), order)
    expect(setOrder(documentIndex(m).sheets).map((s) => s.number)).toEqual(order)
    render(panel(m))
    expect(rowNumbers()).toEqual(['A-101', 'A-102', 'M-101'])
    await sortBy('sheets-sort-trigger', 'Print order')
    expect(rowNumbers()).toEqual(order)
    const onOpen = jest.fn()
    const { sheets } = documentIndex(m)
    function Pager() {
      return useSheetPager(sheets, sheets.find((s) => s.number === 'A-101') ?? null, onOpen)?.controls ?? null
    }
    render(<TooltipProvider><Pager /></TooltipProvider>)
    expect(screen.getByRole('button', { name: 'Previous sheet' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Next sheet' }))
    expect(onOpen).toHaveBeenCalledWith({ kind: 'sheet', id: 'M-101' })
  })

  test('views grouped by sheet, comparisons and coordination matches keep a set\'s own page order', async () => {
    let m = withPages(modelWithLevel(), ['M-101', 'A-101'])
    for (const id of ['A-101', 'M-101']) {
      m = run(m, { type: 'create_view', viewId: `plan-${id}`, name: `plan-${id}`, viewType: 'floor_plan', crop: { min: { x: 0, y: 0 }, max: { x: 2000, y: 2000 } }, props: { level: 'L1', scale: 100 } })
      m = run(m, { type: 'place_viewport', viewportId: `vp-${id}`, sheetId: id, viewId: `plan-${id}`, center: { x: 200, y: 200 } })
    }
    expect(comparisonSheets(m, m, []).map((row) => row.number)).toEqual(['M-101', 'A-101'])
    expect(sheetsShowingElements(m, ['A-101', 'M-101']).map((match) => match.sheetNumber)).toEqual(['M-101', 'A-101'])
    render(panel(m))
    fireEvent.keyDown(screen.getByTestId('views-group-sort-trigger'), { key: 'Enter' })
    fireEvent.click(await screen.findByText('Sheet placement'))
    await sortBy('views-group-sort-trigger', 'Order / Level')
    const views = within(screen.getByTestId('views-section-content'))
    expect(views.getAllByText(/^Sheet [AM]-101$/).map((el) => el.textContent)).toEqual(['Sheet M-101', 'Sheet A-101'])
  })

  test('Print order repeats a heading when the set returns to it without explicit page numbers', async () => {
    let m = modelWithLevel()
    for (const [number, group] of [['A-103', 'Plans'], ['A-101', 'Plans'], ['A-102', 'Details']] as const)
      m = run(m, { type: 'create_sheet', sheetId: number, number, name: 'Level', group })
    render(panel(m))
    expect(headings('sheet-groups')).toEqual(['Details', 'Plans'])
    expect(rowNumbers()).toEqual(['A-102', 'A-101', 'A-103'])
    await sortBy('sheets-sort-trigger', 'Print order')
    expect(headings('sheet-groups')).toEqual(['Plans', 'Details', 'Plans'])
    const { sheets } = documentIndex(m)
    expect(rowNumbers()).toEqual(setOrder(sheets).map(s => s.number))
    const onOpen = jest.fn()
    function Pager() {
      return useSheetPager(sheets, sheets.find(s => s.number === 'A-101') ?? null, onOpen)?.controls ?? null
    }
    render(<TooltipProvider><Pager /></TooltipProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Next sheet' }))
    expect(onOpen).toHaveBeenCalledWith({ kind: 'sheet', id: 'A-102' })
    await sortBy('sheets-sort-trigger', 'Name (A–Z)')
    expect(headings('sheet-groups')).toEqual(['Details', 'Plans'])
    expect(rowNumbers()).toEqual(['A-102', 'A-101', 'A-103'])
  })

  test('natural ties keep a stable order for numbered headings and view names', () => {
    let m = modelWithLevel()
    for (const [number, group, id] of [['A-1', 'Group 2', 'z'], ['A-2', 'Group 02', 'a']] as const) {
      m = run(m, { type: 'create_sheet', sheetId: number, number, name: 'Details', group })
      m = run(m, { type: 'create_view', viewId: id, name: group, viewType: 'floor_plan',
        crop: { min: { x: 0, y: 0 }, max: { x: 2000, y: 2000 } }, props: { level: 'L1', scale: 100 } })
    }
    render(panel(m))
    expect(headings('sheet-groups')).toEqual(['Group 02', 'Group 2'])
    expect(Array.from(document.querySelectorAll('[data-testid^="view-row-"]'), r => r.getAttribute('data-testid'))).toEqual(['view-row-a', 'view-row-z'])
  })

  test('Print order follows the drawing set, headings included', async () => {
    const m = withSheets(modelWithLevel(), [['a', 'M-101'], ['b', 'A-001'], ['c', 'S-201'], ['d', 'S-001']])
    render(panel(m))
    await sortBy('sheets-sort-trigger', 'Print order')
    const shown = rowNumbers()
    expect(shown).toEqual(['S-001', 'S-201', 'A-001', 'M-101'])
    expect(setOrder(documentIndex(m).sheets).map((s) => s.number)).toEqual(shown)
  })

  test('sheets list A to Z by default, by title on request, with Other last', async () => {
    let m = modelWithLevel()
    for (const [number, name] of [['S-9', 'Beams'], ['S-10', 'Anchors'], ['Q-1', 'Misc'], ['C-101', 'Grading'], ['A-101', 'Plans'], ['P-101', 'Drains']] as const) {
      m = run(m, { type: 'create_sheet', sheetId: number, number, name })
    }
    render(panel(m))
    expect(headings('sheet-groups')).toEqual(['Architectural', 'Civil', 'Plumbing', 'Structural', 'Other'])
    expect(rowNumbers()).toEqual(['A-101', 'C-101', 'P-101', 'S-9', 'S-10', 'Q-1'])
    await sortBy('sheets-sort-trigger', 'Name (A–Z)')
    expect(rowNumbers()).toEqual(['A-101', 'C-101', 'P-101', 'S-10', 'S-9', 'Q-1'])
    expect(screen.getByRole('button', { name: 'Sort sheets, sorted by Name (A–Z)' })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'structural' } })
    expect(rowNumbers()).toEqual(['S-10', 'S-9'])
  })

  test('every view sort reorders the discipline headings as well as the views', async () => {
    let m = modelWithLevel()
    for (const [name, discipline, viewType, sortOrder] of [
      ['Zones', 'architecture', 'floor_plan', 1],
      ['Attic', 'architecture', 'floor_plan', 2],
      ['Lights', 'architecture', 'ceiling_plan', 3],
      ['Framing', 'structure', 'floor_plan', 4],
      ['Grading', 'civil', 'floor_plan', 5],
    ] as const) {
      m = run(m, { type: 'create_view', viewId: name, name, viewType, crop: { min: { x: 0, y: 0 }, max: { x: 2000, y: 2000 } }, props: { level: 'L1', scale: 100, discipline, sortOrder } })
    }
    render(panel(m))
    const rows = () => Array.from(document.querySelectorAll('[data-testid^="view-row-"]')).map((row) => row.getAttribute('data-testid')?.replace('view-row-', ''))
    const aToZ = ['Architectural', 'Civil', 'Structural']
    expect(headings('views-section-content')).toEqual(aToZ)
    expect(rows()).toEqual(['Lights', 'Attic', 'Zones', 'Grading', 'Framing'])
    await sortBy('views-group-sort-trigger', 'Order / Level')
    expect(headings('views-section-content')).toEqual(['Architectural', 'Structural', 'Civil'])
    expect(rows()).toEqual(['Zones', 'Attic', 'Lights', 'Framing', 'Grading'])
    await sortBy('views-group-sort-trigger', 'Discipline')
    expect(headings('views-section-content')).toEqual(aToZ)
    await sortBy('views-group-sort-trigger', 'View type')
    expect(headings('views-section-content')).toEqual(['Ceiling plans', 'Floor plans'])
  })

  test('Order / Level gives every view type its place under a discipline', async () => {
    let m = run(modelWithLevel(), { type: 'create_view', viewId: 'arch', name: 'arch', viewType: 'floor_plan', crop: { min: { x: 0, y: 0 }, max: { x: 2000, y: 2000 } }, props: { level: 'L1', scale: 100, discipline: 'architecture' } })
    const arch = m.elements.arch
    if (arch?.kind !== 'view') throw new Error('The plan was not created.')
    for (const viewType of ['three_d', 'chart', 'schedule', 'detail', 'profile', 'elevation', 'section', 'ceiling_plan', 'floor_plan'] as const) {
      m = { ...m, elements: { ...m.elements, [viewType]: { ...arch, id: asElementId(viewType), name: viewType, viewType, props: { ...arch.props, discipline: 'electrical' } } } }
    }
    render(panel(m))
    const rows = () => Array.from(document.querySelectorAll('[data-testid^="view-row-"]')).map((row) => row.getAttribute('data-testid')?.replace('view-row-', ''))
    await sortBy('views-group-sort-trigger', 'Order / Level')
    expect(rows()).toEqual(['arch', 'floor_plan', 'ceiling_plan', 'section', 'elevation', 'profile', 'detail', 'schedule', 'chart', 'three_d'])
    await sortBy('views-group-sort-trigger', 'Name (A–Z)')
    expect(rows()).toEqual(['arch', 'three_d', 'ceiling_plan', 'chart', 'detail', 'elevation', 'floor_plan', 'profile', 'schedule', 'section'])
  })
})
