/** Manage > Copies: the records a copy changed are listed by name, and a long list of copies scrolls inside the window. */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Lineage } from '@permitzip/bim-kernel/lineages'
import type { LineageRequest } from '@permitzip/bim-sync'
import type { LineageServerMessage } from '@permitzip/bim-sync/lineages'
import { CopiesDialog } from '../src/editor/copies/CopiesDialog'

jest.mock('@permitzip/bim-editor/host', () => ({ useEditorHost: () => ({ data: {} }) }))

const REFUSED = "Lever set can't be deleted on Design yet: D-4 still uses it there. Pick D-4 as well, then accept again."

const line = (id: string, name: string, parent: string | null): Lineage => ({
  id, name, parent: parent === null ? null : { lineageId: parent, revision: 1 }, role: parent === null ? 'design_record' : 'shop',
  returnPolicy: parent === null ? 'never' : 'merge', state: 'open', createdBy: { provider: 'unsigned', subject: 'avery', kind: 'person' }, createdAt: '2026-01-01T00:00:00Z',
}) as Lineage

function open(names: Readonly<Record<string, string>> | undefined) {
  const changedIds = ['door-4', 'door-5', 'door-6', 'set-1']
  const ask = jest.fn(async (msg: LineageRequest): Promise<LineageServerMessage> => {
    const requestId = 'r'
    if (msg.type === 'lineage_list') return { type: 'lineages', requestId, lineages: [line('main', 'Design', null), ...Array.from({ length: 40 }, (_, i) => line(`c${i}`, `Copy ${i}`, 'main'))] }
    if (msg.type === 'lineage_delta') return { type: 'lineage_delta_result', requestId, anchor: { lineageId: 'main', revision: 1 }, headRevision: 3, changedIds: msg.recordIds ?? changedIds, ...(names ? { names } : {}), deltaDigest: 'd' }
    return { type: 'request_refused', requestId, reason: REFUSED }
  })
  render(<CopiesDialog open onOpenChange={() => undefined} projectId="p" ask={ask} />)
  return ask
}

async function acceptTab() {
  const tab = await screen.findByRole('tab', { name: 'Accept back' })
  fireEvent.mouseDown(tab, { button: 0 })
  fireEvent.click(tab)
  return within(await screen.findByRole('list', { name: 'Records the copy changed' }))
}

it('lists changed records by name, with the id only where two share a name', async () => {
  const ask = open({ 'door-4': 'D-4', 'door-5': 'D-5', 'door-6': 'D-5', 'set-1': 'Lever set (deleted)' })
  const list = await acceptTab()
  expect(list.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['D-4', 'D-5 · door-5', 'D-5 · door-6', 'Lever set (deleted)'])
  fireEvent.click(list.getByLabelText('Lever set (deleted)'))
  fireEvent.click(screen.getByTestId('copies-accept'))
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Accept back' }))
  await waitFor(() => expect(screen.getByTestId('copies-notice').textContent).toBe(REFUSED))
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({ type: 'lineage_accept_back', recordIds: ['set-1'] }))
})

it('falls back to ids when an older server sends no names', async () => {
  open(undefined)
  expect((await acceptTab()).getByLabelText('door-4')).toBeTruthy()
})

it('scrolls a long list of copies inside the dialog, so New copy stays in reach', async () => {
  open(undefined)
  expect((await screen.findByRole('list', { name: 'Copies' })).className).toMatch(/overflow-y-auto/)
  expect(screen.getByTestId('copies-dialog').className).toMatch(/max-h-\[90vh\].*overflow-y-auto/)
  expect(screen.getByTestId('copies-new')).toBeTruthy()
})

it('wraps a long copy name instead of cutting it off at the edge of the list', async () => {
  open(undefined)
  const [item] = await screen.findAllByTestId('copies-item')
  expect(item?.className).toMatch(/whitespace-normal/)
  expect(item?.className).not.toMatch(/whitespace-nowrap/)
})
