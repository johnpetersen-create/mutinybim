import '@testing-library/jest-dom'
import { act, fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import type { BimElement, ModelState, ScheduleDefinitionV2 } from '@permitzip/bim-kernel'
import { kernelScheduleEvaluator, LocalScheduleClient, LocalScheduleRunner, MAX_WINDOW_ROWS, SyncScheduleConnection } from '@permitzip/bim-sync'
import { MAX_SCHEDULE_WINDOW_ROWS, readAllRows, rowSetsToCsv, createScheduleUnits, ScheduleGrid, type ScheduleConnection } from '@permitzip/bim-schedules-ui'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { commit, levelRecord, modelOf, openingRecord, tryCommit, wallRecord } from '../../bim-kernel/__tests__/q7-fixtures'
import { createLocalScheduleConnection, type LocalScheduleConnection } from '../src/editor/schedules/local-schedule-connection'
import { toGridConnection } from '../src/editor/schedules/ModelSchedulePane'
import { KernelCellPlanner } from '../src/editor/schedules/schedule-planner'

/** #4884: both connections open with 200 rows, and the grid and its CSV stopped there without saying so. */
const VIEW = 'doors'
const actor = { id: 'u1', name: 'Engineer', color: '#2563eb' }
const definition: ScheduleDefinitionV2 = {
  name: 'Doors', source: { kind: 'classes', classes: ['arch.door'], includeSubclasses: false },
  columns: [{ id: 'mark', kind: 'field', path: 'mark', heading: 'MARK' }, { id: 'note', kind: 'field', path: 'site.remark', heading: 'NOTE' }],
  filters: [], sort: [{ path: 'mark', direction: 'asc' }], groups: [], grandTotals: false, itemize: true,
  presentation: { kind: 'list' }, display: { textSizeMm: 2.5, emptyText: 'NONE' },
}
const markOf = (i: number) => `D-${String(i + 1).padStart(4, '0')}`
const marks = (count: number) => Array.from({ length: count }, (_, i) => markOf(i))
function doors(count: number): ModelState {
  return commit(modelOf([
    levelRecord(), wallRecord('w', { x: 0, y: 0 }, { x: 2000 * count, y: 0 }),
    ...marks(count).map((mark, i) => ({ ...openingRecord(mark, 'w', 'door', 900, 2100, 1000 + 2000 * i), values: { 'site.remark': 'as drawn' } } as BimElement)),
  ], `doors-${count}`), { type: 'create_view', viewId: VIEW, name: 'Doors', viewType: 'schedule', props: { scheduleV2: definition } })
}
function local(start: ModelState) {
  const at = { model: start }
  const connection: LocalScheduleConnection = createLocalScheduleConnection({
    actor, getModel: () => at.model, planner: new KernelCellPlanner({ model: () => at.model }),
    submit: (command) => { at.model = commit(at.model, command); return null }, onUndo: () => {}, onRedo: () => {},
  })
  return { at, connection }
}
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: MutinyThemeProvider })
async function open(connection: ScheduleConnection) {
  const onExportCsv = jest.fn<void, [string, string]>()
  render(<ScheduleGrid connection={connection} target={{ viewId: VIEW }} title="Doors" onExportCsv={onExportCsv} />)
  await screen.findByRole('grid', { name: 'Doors' })
  return onExportCsv
}
const grid = () => screen.getByRole('grid', { name: 'Doors' })
const lastRow = () => { grid().focus(); fireEvent.keyDown(grid(), { key: 'End', ctrlKey: true }); return within(grid()).getAllByRole('row').at(-1) }
const noteOf = (model: ModelState, id: string) => (model.elements[id] as { readonly values?: Readonly<Record<string, unknown>> } | undefined)?.values?.['site.remark']
const csvOf = (rows: readonly string[]) => ['MARK,NOTE', ...rows.map((mark) => `${mark},as drawn`)]
const exportCsv = async () => {
  fireEvent.keyDown(screen.getByRole('button', { name: 'More schedule actions' }), { key: 'Enter' })
  const item = await screen.findByRole('menuitem', { name: /Export CSV/ })
  await act(async () => { fireEvent.click(item) })
}

it('reaches row 201, says which rows are shown, and exports every row whichever page is open', async () => {
  const { connection } = local(doors(201))
  const exported = await open(connection)
  await exportCsv()
  await waitFor(() => expect(exported).toHaveBeenCalledWith(csvOf(marks(201)).join('\n'), 'doors.csv'))
  expect(screen.getByRole('status')).toHaveTextContent('Exported 201 rows to doors.csv.')
  expect(screen.getByTestId('schedule-rows-shown')).toHaveTextContent('Rows 1 to 200 of 201')
  expect(lastRow()).toHaveTextContent('D-0200')

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(screen.getByTestId('schedule-rows-shown')).toHaveTextContent('Rows 201 to 201 of 201')
  expect(lastRow()).toHaveTextContent('D-0201')
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  await exportCsv()
  await waitFor(() => expect(exported).toHaveBeenCalledTimes(2))
  expect(exported.mock.calls[1]).toEqual(exported.mock.calls[0])
})

it('shows no pages for 200 rows, and goes back when the last page empties', async () => {
  const { at, connection } = local(doors(201))
  await open(connection)
  fireEvent.click(screen.getByRole('button', { name: 'Last' }))
  act(() => {
    at.model = commit(at.model, { type: 'delete_elements', ids: ['D-0201'], policy: 'refuse' })
    connection.refresh()
  })
  expect(screen.queryByTestId('schedule-rows-shown')).toBeNull()
  expect(lastRow()).toHaveTextContent('D-0200')
})

it('saves an edit on a later page, and holds the next page until the edit is settled', async () => {
  const { at, connection } = local(doors(401))
  let release: () => void = () => undefined
  const slow: ScheduleConnection = {
    actor,
    open: (target, listener) => {
      const sub = connection.open(target, listener)
      return { ...sub, edit: async (batch) => { await new Promise<void>((r) => { release = r }); return sub.edit(batch) } }
    },
  }
  await open(slow)
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(screen.getByTestId('schedule-rows-shown')).toHaveTextContent('Rows 201 to 400 of 401')
  grid().focus()
  fireEvent.keyDown(grid(), { key: 'Home', ctrlKey: true })
  fireEvent.keyDown(grid(), { key: 'ArrowRight' })
  fireEvent.keyDown(grid(), { key: 'Enter' })
  const box = within(grid()).getByRole('textbox')
  fireEvent.change(box, { target: { value: 'checked' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(screen.getByTestId('schedule-rows-shown')).toHaveTextContent('Rows 201 to 400 of 401')
  await act(async () => { await Promise.resolve(); await Promise.resolve(); release() })
  await waitFor(() => expect(screen.getByTestId('schedule-rows-shown')).toHaveTextContent('Rows 401 to 401 of 401'))
  expect(noteOf(at.model, 'D-0201')).toBe('checked')
})

it('pastes nothing when the rows run onto the next page, and says so', async () => {
  const { at, connection } = local(doors(201))
  await open(connection)
  lastRow()
  const before = at.model
  const paste = (text: string) => fireEvent.paste(grid(), { clipboardData: { getData: () => text } })
  paste('X-1\nX-2\nX-3')
  expect(screen.getByRole('status')).toHaveTextContent('Nothing was pasted: the last 2 rows would run onto the next page.')
  expect(at.model).toBe(before)
  // On the last page there is nothing below to miss, so what fits goes in, as before.
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  lastRow()
  paste('X-1\nX-2')
  await waitFor(() => expect(noteOf(at.model, 'D-0201')).toBe('X-1'))
})

it('reads every row from the model server too, and starts again when an edit lands between pages', async () => {
  // A copy of the protocol's limit, since the grid package doesn't depend on the sync one.
  expect(MAX_SCHEDULE_WINDOW_ROWS).toBe(MAX_WINDOW_ROWS)
  const start = doors(2_300)
  const windows: number[] = []
  const client: LocalScheduleClient = new LocalScheduleClient((message) => void runner.handle(message), () => { throw new Error('No edits here') })
  const runner: LocalScheduleRunner = new LocalScheduleRunner(kernelScheduleEvaluator(), start, (message) => {
    if (message.type === 'schedule_rows') {
      windows.push(message.window.offset)
      // Row 1 changes after its page has gone. The server sends nothing: that row isn't on the page being read.
      if (windows.length === 2) {
        const edit = tryCommit(start, { type: 'set_element_values', elementIds: ['D-0001'], values: { 'site.remark': 'changed' } })
        if (!edit.ok) throw new Error(edit.message)
        runner.commit(edit.changeset, edit.model)
        runner.flush()
      }
    }
    client.receive(message)
  })
  const pages = await readAllRows(toGridConnection(new SyncScheduleConnection(client, actor)), { viewId: VIEW })
  expect(rowSetsToCsv(pages, createScheduleUnits()).split('\n')).toEqual(['MARK,NOTE', 'D-0001,changed', ...csvOf(marks(2_300)).slice(2)])
  expect(windows).toEqual([0, 200, 2200, 0, 2000])
})
