/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { builtinFormTemplate, evaluateFormSchedule, withUpgradePolicy, type FormScheduleDefinition } from '@permitzip/bim-kernel'
import { formScheduleToV2 } from '@permitzip/bim-kernel/schedules'
import { referenceDistribution } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { distributionCell } from '../src/editor/electrical/schedules/distribution-cell'
import { ModelSchedulePane } from '../src/editor/schedules/ModelSchedulePane'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'

const panel: FormScheduleDefinition = { kind: 'panel', elementId: 'mdp', template: builtinFormTemplate('panel') }
const board: FormScheduleDefinition = { kind: 'switchboard', elementId: 'mdp', template: builtinFormTemplate('switchboard') }

test('panel mirrors the second circuit, locks continuation slots and keeps printed values in sync through undo', () => {
  const b = referenceDistribution()
  const grid = () => evaluateFormSchedule(b.head, panel).grid
  const right = grid().headings.length - 1
  const cell = (row: number, col: number) => distributionCell(b.head, panel, row, col)
  expect(cell(0, 5)?.rawValue).toBe('225')
  expect(cell(0, right - 5)?.rawValue).toBe('100')
  expect(cell(0, 1)?.source).not.toBe(cell(0, right - 1)?.source)
  expect(cell(0, 1)?.rawValue).toBe('')
  const cmd = cell(0, right - 1)?.command(' Revised feeder ')
  if (!cmd || typeof cmd === 'string') throw Error(cmd ?? 'Missing right-hand description')
  b.ok(cmd)
  expect(grid().rows[0]?.[right - 1]).toBe('Revised feeder')
  expect(b.el('f-h1')).toMatchObject({ description: '' })
  expect(b.el('f-t1')).toMatchObject({ description: 'Revised feeder', electrical: { feederType: 'F100T', ratingA: 100 } })
  expect(cell(0, right - 1)?.command('')).toEqual({ type: 'edit_service_link', linkId: 'f-t1', description: '' })
  b.ok({ type: 'undo', revision: b.head.revision })
  expect(grid().rows[0]?.[right - 1]).not.toBe('Revised feeder')
  for (const c of [0, 2, 3, 4, 6, 7, right - 7, right]) expect(cell(0, c)).toBeNull()
  for (const row of [1, 2, 3, 99]) expect(cell(row, right - 1)).toBeNull()
})

test('one populated side stays distinct from empty space, even with custom columns and no phase loads', () => {
  const b = referenceDistribution()
  b.ok({ type: 'create_service_link', linkId: 'spare', sourceId: 'h1', positions: [2], members: [] })
  const form: FormScheduleDefinition = { ...panel, elementId: 'h1', template: { ...panel.template,
    body: { layout: 'slots', phaseLoads: false, columns: [
      { heading: 'B', value: '{rating_a}' }, { heading: 'Two fields', value: '{description} {poles}' },
    ] },
  } }
  const cell = (col: number) => distributionCell(b.head, form, 0, col)
  for (const col of [0, 1, 2, 4]) expect(cell(col)).toBeNull()
  expect(cell(3)?.command('20')).toEqual({ type: 'edit_service_link', linkId: 'spare', electrical: { ratingA: 20 } })
})

test('switchboard applies typed provider writes only to the selected live feeder and rejects invalid ratings', () => {
  const b = referenceDistribution()
  const cell = (row: number, col: number) => distributionCell(b.head, board, row, col)
  expect(cell(0, 2)?.command('New')).toEqual({ type: 'edit_service_link', linkId: 'f-h1', description: 'New' })
  expect(cell(0, 6)?.command('F150')).toEqual({ type: 'edit_service_link', linkId: 'f-h1', electrical: { feederType: 'F150' } })
  const trip = cell(1, 5)
  expect(trip?.command('125')).toEqual({ type: 'edit_service_link', linkId: 'f-t1', electrical: { ratingA: 125 } })
  expect(trip?.command('')).toEqual({ type: 'edit_service_link', linkId: 'f-t1', electrical: { ratingA: null } })
  for (const text of ['-1', '0', 'abc', '10001', '1,2']) expect(typeof trip?.command(text)).toBe('string')
  for (const col of [0, 1, 3, 4, 7, 8]) expect(cell(0, col)).toBeNull()
  expect(distributionCell(b.head, { ...board, elementId: 'gone' }, 0, 2)).toBeNull()
})

test('custom columns preserve the stored units and distinguish a class override from its computed fallback', () => {
  const b = referenceDistribution()
  const form: FormScheduleDefinition = { ...board, template: { ...board.template,
    body: { layout: 'rows', columns: [
      { heading: 'Distance', value: '{length}' }, { heading: 'Category', value: '{load_class}' },
    ] },
  } }
  const length = distributionCell(b.head, form, 0, 0)
  expect(length?.command('50')).toEqual({ type: 'edit_service_link', linkId: 'f-h1', electrical: { lengthFt: 50 } })
  expect(typeof length?.command('100001')).toBe('string')
  const cls = distributionCell(b.head, form, 0, 1)
  expect(cls?.rawValue).toBe('')
  expect(cls?.command('Motors')).toEqual({ type: 'edit_service_link', linkId: 'f-h1', electrical: { loadClass: 'Motors' } })
  expect(typeof cls?.command('unknown')).toBe('string')
})

test('a V2-only form opens directly in the grid and retains its docked circuit editor', async () => {
  const b = referenceDistribution()
  b.ok({ type: 'create_view', viewId: 'v', viewType: 'schedule', name: 'Distribution', props: { scheduleV2: formScheduleToV2(board) } })
  const view = b.el('v')
  if (view.kind !== 'view') throw Error('Missing form')
  const open = jest.fn(() => true)
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  render(<EditorHostProvider host={host}>
    <ModelSchedulePane projectId="p" session={null} connected={false} view={view} model={b.head}
      actor={{ id: 'a', name: 'Author' }} onShowInModel={jest.fn()} onUndo={jest.fn()} onRedo={jest.fn()}
      submit={jest.fn()} editBlocked={null} onOpenFormEditor={open} />
  </EditorHostProvider>)
  await act(async () => {})
  expect(screen.getByTestId('form-schedule-interactive')).toBeVisible()
  fireEvent.click(screen.getByTestId('model-schedule-open-form'))
  expect(open).toHaveBeenCalledWith('switchboard', 'mdp')
})

test('board edits use the active design and undo reveals the same raw and printed feeder values', () => {
  const b = referenceDistribution()
  const legacy = b.el('f-h1')
  if (legacy.kind !== 'service_link') throw new Error('Missing feeder')
  const link = { ...legacy, design: { electrical: { feederType: 'FT200', ratingA: 200 } } }
  b.head = { ...b.head, elements: { ...b.head.elements, [link.id]: link } }
  const cell = (col: number) => distributionCell(b.head, board, 0, col)
  const printed = () => evaluateFormSchedule(b.head, board).grid.rows[0]?.[6]
  expect(cell(5)?.rawValue).toBe('200')
  expect(cell(6)?.rawValue).toBe('FT200')
  expect(printed()).toBe('FT200')
  const cmd = cell(6)?.command('FT250')
  if (!cmd || typeof cmd === 'string') throw new Error(cmd ?? 'Missing feeder type editor')
  withUpgradePolicy(() => true, () => {
    const edit = b.ok(cmd)
    expect(cell(6)?.rawValue).toBe('FT250')
    expect(printed()).toBe('FT250')
    b.ok({ type: 'undo', revision: edit.revision })
    expect(cell(6)?.rawValue).toBe('FT200')
    expect(printed()).toBe('FT200')
  })
})
