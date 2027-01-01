/** @jest-environment jsdom */
// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { commit, threeOffices } from '../../bim-kernel/__tests__/q7-fixtures'
import { LinkedEstimateProvider } from '../src/editor/cost/LinkedEstimate'
import { ConstructionCost } from '../src/editor/cost/ConstructionCost'
import { PriceWith } from '../src/editor/schedules/PriceWith'
import { ModelStore } from '../src/editor/model-store'

type Request = Parameters<NonNullable<EditorDataHost['privateEstimate']>['read']>[0]
const answer = (data: unknown, status = 200) => ({ status, json: async () => data })
const mockRead = jest.fn<Promise<ReturnType<typeof answer>>, [Request]>()
const mockPort = { read: mockRead }
const mockCompany = {
  list: jest.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ companies: [], books: [], canWrite: false }) })),
  read: jest.fn(),
}
jest.mock('@permitzip/bim-editor/host', () => ({ HostLink: 'a', useEditorHost: () => ({ data: { privateEstimate: mockPort, costSource: mockCompany } }) }))

function sample(minor: number) {
  return {
    name: 'Wall estimate', currency: 'USD', effectiveDate: '2026-01-01',
    rates: [{
      typeId: 't-1hr', measure: 'qto.length', per: 'ft', unitRate: { minor, currency: 'USD' },
      breakdown: {
        material: { minor: minor - 100, currency: 'USD' },
        labor: { hoursPerUnit: 0.1, ratePerHour: { minor: 1000, currency: 'USD' } },
      },
      provenance: { ownedBy: { party: 'local' }, source: 'private-source', date: '2026-01-01' },
    }],
  }
}
const button = () => screen.getByRole('button', { name: /Construction cost/ })
const refresh = () => act(async () => { fireEvent.focus(window) })

beforeEach(() => {
  mockRead.mockReset()
  jest.useFakeTimers()
})
afterEach(() => { jest.useRealTimers() })

it('uses one private read for the live ribbon and 5D without any company books', async () => {
  const store = new ModelStore()
  const staged = commit(threeOffices(), { type: 'add_construction_stage', stageId: 'stage', name: 'Fit out' })
  const model = commit(staged, { type: 'set_construction_stage', stageId: 'stage', elementIds: ['W-11'] })
  store.publish(model, null)
  const pending = Promise.withResolvers<ReturnType<typeof answer>>()
  mockRead.mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(answer({ revision: 'two', book: sample(400) }))
    .mockResolvedValueOnce(answer({}, 403))
  const view = (m: typeof model, branch: string | null = 'copy') => (
    <LinkedEstimateProvider store={store} scope="sample" branch={branch} opening={false}>
      <ConstructionCost projectId="test" store={store} room={null} />
      <PriceWith projectId="test" model={m} />
    </LinkedEstimateProvider>
  )
  const ui = render(view(model))
  await act(async () => {})
  expect(screen.queryByTestId('price-with-empty')).toBeNull()
  await act(async () => { pending.resolve(answer({ revision: 'one', book: sample(300) })) })
  expect(button()).toHaveTextContent('$225')
  expect(screen.getByTestId('price-with-total')).toHaveTextContent('$225.00')
  expect(screen.getByTestId('price-with-breakdown-summary')).toHaveTextContent('$150.00')
  expect(screen.getByTestId('price-with-breakdown-summary')).toHaveTextContent('$75.00')
  expect(screen.getByTestId('price-with-breakdown-summary')).toHaveTextContent('7.5 hrs')
  expect(screen.getByTestId('price-with-table')).toHaveTextContent('Fit out')
  expect(screen.getByTestId('price-with-table')).not.toHaveTextContent('private-source')
  expect(mockRead).toHaveBeenCalledTimes(1)
  expect(mockRead.mock.calls[0]?.[0].branch).toBe('copy')
  await refresh()
  expect(button()).toHaveTextContent('$300')
  expect(screen.getByTestId('price-with-total')).toHaveTextContent('$300.00')
  const edited = commit(model, { type: 'delete_elements', ids: ['W-11'], policy: 'disconnect' })
  act(() => store.publish(edited, ['W-11']))
  ui.rerender(view(edited))
  expect(button()).toHaveTextContent('$240')
  expect(screen.getByTestId('price-with-total')).toHaveTextContent('$240.00')
  expect(screen.getByTestId('price-with-breakdown-summary')).toHaveTextContent('6 hrs')
  expect(mockRead).toHaveBeenCalledTimes(2)
  await refresh()
  expect(screen.queryByTestId('price-with-table')).toBeNull()
  expect(screen.queryByText(/Wall estimate/)).toBeNull()
  expect(mockCompany.read).not.toHaveBeenCalled()
})

it('can leave and reselect a private book, then hides it immediately on an account change', async () => {
  HTMLElement.prototype.scrollIntoView ??= () => undefined
  HTMLElement.prototype.hasPointerCapture ??= () => false
  mockRead.mockResolvedValueOnce(answer({ revision: 'one', book: sample(300) }))
    .mockReturnValueOnce(new Promise(() => {}))
  const store = new ModelStore()
  const model = threeOffices()
  store.publish(model, null)
  const view = (scope: string) => (
    <LinkedEstimateProvider store={store} scope={scope} branch="copy" opening={false}>
      <PriceWith projectId="test" model={model} />
    </LinkedEstimateProvider>
  )
  const ui = render(view('first'))
  const pick = async (name: string) => {
    fireEvent.keyDown(await screen.findByTestId('price-with-select'), { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name }))
  }
  await pick('Not priced (quantities only)')
  expect(screen.queryByTestId('price-with-table')).toBeNull()
  await pick('Private · Wall estimate')
  expect(screen.getByTestId('price-with-total')).toHaveTextContent('$225.00')
  expect(mockRead).toHaveBeenCalledTimes(1)
  ui.rerender(view('second'))
  expect(screen.getByRole('status')).toHaveTextContent('Loading estimate')
  expect(screen.queryByTestId('price-with-table')).toBeNull()
  expect(screen.queryByText(/Wall estimate/)).toBeNull()
  expect(mockRead).toHaveBeenCalledTimes(2)
})
