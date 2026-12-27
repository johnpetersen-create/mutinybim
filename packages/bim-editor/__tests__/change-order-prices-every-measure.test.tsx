/** @jest-environment jsdom */
// A wall made taller changes no length, so the order's signed rows are empty. The order must still offer to price it.
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { EditorChangeOrdersPort } from '@permitzip/bim-editor-host'
import { changeOrderView } from '../src/contracts/bim/change-orders/model'

const mockTaller = { group: 'code:firm:cost_codes:TEST-0100', measure: 'qto.area_net', unit: 'm2', delta: 10, label: '+108 ft² of TEST-0100', contributors: [], alsoMeasured: ['qto.length'] }
jest.mock('../src/editor/change-orders/useQuantityDelta', () => ({
  useQuantityDelta: () => ({ state: { status: 'ready', read: { changedIds: ['w'], deltas: [], reviewDeltas: [mockTaller], evidence: null, digest: 'sha256:none', changedRecords: [] } }, retry: () => {} }),
}))
jest.mock('../src/editor/change-orders/PriceDeltaWith', () => ({
  PriceDeltaWith: ({ deltas }: { deltas: readonly { label: string }[] }) => `Priced here: ${deltas.map((d) => d.label).join()}`,
}))

import { ChangeOrdersDialog } from '../src/editor/change-orders/ChangeOrdersDialog'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'

it('offers to price a change that only non-primary measures show', async () => {
  const order = changeOrderView({
    id: 'o1', model_id: 'demo', target_kind: 'branch', from_revision: null, to_revision: null, branch_id: 'b', branch_head: 2, title: 'Taller wall', description: null, addressee_kind: 'contact', addressee_id: 'c1',
    addressee_label: 'Owner', status: 'sent', reason: null, citation: null, delta_digest: null, opened_by: 'u2', opened_by_label: 'Lee', opened_at: '2026-12-02T00:00:00Z', sent_at: null, decided_at: null,
    i_am_addressee: true, addressee_has_login: true, addressee_invite_pending: false, addressee_email: null,
  }, 'u1')
  const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync', showcaseSeed: true })
  const changeOrders: EditorChangeOrdersPort = {
    ...local.data.changeOrders!,
    list: async () => jsonAnswer({ modelId: 'demo', powers: { canOpen: true, canInvite: false, onProject: true }, orders: [order] }),
    read: async () => jsonAnswer({ order, events: [] }),
  }
  render(<EditorHostProvider host={{ ...local, data: { ...local.data, changeOrders } }}><TooltipProvider><ChangeOrdersDialog open onOpenChange={() => {}} projectId="demo" model={null} channel={null} versions={null} /></TooltipProvider></EditorHostProvider>)
  fireEvent.click(await screen.findByRole('button', { name: 'Open' }))
  await act(async () => {})
  expect(await screen.findByText(/Priced here: \+108 ft² of TEST-0100/)).toBeInTheDocument()
})
