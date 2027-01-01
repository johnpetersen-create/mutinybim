/** @jest-environment jsdom */
// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { commit, threeOffices } from '../../bim-kernel/__tests__/q7-fixtures'
import { LinkedEstimateProvider } from '../src/editor/cost/LinkedEstimate'
import { ConstructionCost } from '../src/editor/cost/ConstructionCost'
import { estimateAccess } from '../src/editor/cost/use-private-estimate'
import { ModelStore } from '../src/editor/model-store'

type Request = Parameters<NonNullable<EditorDataHost['privateEstimate']>['read']>[0]
const answer = (data: unknown, status = 200) => ({ status, json: async () => data })
const mockRead = jest.fn<Promise<ReturnType<typeof answer>>, [Request]>()
const mockPort = { read: mockRead }
jest.mock('@permitzip/bim-editor/host', () => ({ useEditorHost: () => ({ data: { privateEstimate: mockPort } }) }))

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
function ribbon(store: ModelStore, branch: string | null = 'main', user = 'reader', opening = false) {
  return (
    <LinkedEstimateProvider store={store} scope={user} branch={branch} opening={opening}>
      <ConstructionCost key={user} projectId="test" store={store} room={null} />
    </LinkedEstimateProvider>
  )
}
const button = () => screen.getByRole('button', { name: /Construction cost/ })
const refresh = () => act(async () => { fireEvent.focus(window) })

beforeEach(() => {
  mockRead.mockReset()
  jest.useFakeTimers()
})
afterEach(() => { jest.useRealTimers() })

const liveCopy = {
  status: 'live', canEdit: true, modelId: 'model', authorityModelId: 'model',
  pageBranch: 'copy', connectedBranch: 'copy', preparingModel: false,
} as const

it('keeps the read through startup and sync progress, stopping on denial or disconnect', () => {
  expect(estimateAccess({ ...liveCopy, status: 'connecting', authorityModelId: null, modelId: undefined, canEdit: false })).toBe('opening')
  expect(estimateAccess({ ...liveCopy, status: 'catching_up', canEdit: false })).toBe('opening')
  expect(estimateAccess({ ...liveCopy, problem: 'waiting', canEdit: false })).toBe('opening')
  expect(estimateAccess({ ...liveCopy, problem: 'loading' })).toBe('opening')
  expect(estimateAccess({ ...liveCopy, problem: 'no_access', status: 'connecting' })).toBe('off')
  expect(estimateAccess({ ...liveCopy, problem: 'signed_out' })).toBe('off')
  for (const status of ['offline', 'read_only', 'denied'] as const) {
    expect(estimateAccess({ ...liveCopy, status, problem: 'loading' })).toBe('off')
  }
})

it.each(['live', 'degraded'] as const)('only follows the matching editable model once %s', (status) => {
  const copy = { ...liveCopy, status }
  const arriving = { ...copy, preparingModel: true, canEdit: false, modelId: undefined }
  expect(estimateAccess(arriving)).toBe('opening')
  expect(estimateAccess({ ...arriving, connectedBranch: 'other' })).toBe('off')
  expect(estimateAccess({ ...arriving, problem: 'no_access' })).toBe('off')
  expect(estimateAccess(copy)).toBe('ready')
  expect(estimateAccess({ ...copy, pageBranch: null, connectedBranch: null })).toBe('ready')
  expect(estimateAccess({ ...copy, canEdit: false })).toBe('off')
  expect(estimateAccess({ ...copy, authorityModelId: null })).toBe('off')
  expect(estimateAccess({ ...copy, modelId: undefined })).toBe('off')
  expect(estimateAccess({ ...copy, authorityModelId: 'next' })).toBe('off')
  expect(estimateAccess({ ...copy, connectedBranch: null })).toBe('off')
  expect(estimateAccess({ ...copy, pageBranch: 'other' })).toBe('off')
  expect(estimateAccess({ ...copy, authorityModelId: 'next', modelId: 'next' })).toBe('ready')
})

it('overlaps the authorized read with startup but waits for the live copy before disclosing the book', async () => {
  const store = new ModelStore()
  store.publish(threeOffices(), null)
  mockRead.mockResolvedValueOnce(answer({ revision: 'one', book: sample(300) }))
  const ui = render(ribbon(store, null, 'reader', true))
  expect(button()).toHaveTextContent('Loading estimate')
  expect(mockRead).not.toHaveBeenCalled()
  await act(async () => { ui.rerender(ribbon(store, 'copy', 'reader', true)) })
  expect(mockRead).toHaveBeenCalledTimes(1)
  expect(button()).toHaveAccessibleName(/Loading estimate/)
  fireEvent.click(button())
  expect(screen.queryByText(/Wall estimate/)).toBeNull()
  expect(screen.queryByText(/225/)).toBeNull()
  ui.rerender(ribbon(store, 'copy'))
  expect(button()).toHaveTextContent('$225')
  expect(mockRead).toHaveBeenCalledTimes(1)
})

it('distinguishes waiting for a book, waiting for quantities, and a confirmed empty book', async () => {
  const store = new ModelStore()
  const pending = Promise.withResolvers<ReturnType<typeof answer>>()
  mockRead.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(answer({ revision: 'two', book: null }))
  render(ribbon(store))
  expect(button()).toHaveTextContent('Loading estimate')
  await act(async () => { pending.resolve(answer({ revision: 'one', book: sample(300) })) })
  expect(button()).toHaveTextContent('Loading estimate')
  act(() => store.publish(threeOffices(), null))
  expect(button()).toHaveTextContent('$225')
  await refresh()
  expect(button()).toHaveTextContent('Add estimate')
})

it('opens directly on the linked book, reads dated stages, updates on poll and respects an explicit allowance choice', async () => {
  const store = new ModelStore()
  const staged = commit(threeOffices(), {
    type: 'add_construction_stage', stageId: 'stage', name: 'Fit out', plannedStart: '2027-01-04', plannedFinish: '2027-03-26',
  })
  const model = commit(staged, { type: 'set_construction_stage', stageId: 'stage', elementIds: ['W-11'] })
  store.publish(model, null)
  mockRead.mockResolvedValueOnce(answer({ revision: 'one', book: sample(300) }))
    .mockResolvedValueOnce(answer(null, 304))
    .mockResolvedValueOnce(answer({ revision: 'two', book: sample(400) }))
    .mockResolvedValueOnce(answer({ revision: 'three', book: sample(500) }))
  render(ribbon(store))
  await screen.findByRole('button', { name: /Construction cost · \$225/ })
  expect(mockRead.mock.calls[0]?.[0]).toMatchObject({ branch: 'main', revision: undefined })
  await refresh()
  expect(mockRead.mock.calls[1]?.[0]).toMatchObject({ branch: 'main', revision: 'one' })
  expect(button().textContent).toBe('$225')
  await act(async () => { jest.advanceTimersByTime(5000) })
  expect(button().textContent).toBe('$300')
  fireEvent.click(button())
  const details = within(screen.getByRole('region', { name: 'Private cost details' }))
  expect(details.getByText(/7.5 h of known labor/)).toBeVisible()
  fireEvent.click(details.getByText('Construction stages and planned dates'))
  expect(details.getByText('Fit out')).toHaveTextContent('$60.00')
  expect(details.getByText('2027-01-04 – 2027-03-26')).toBeVisible()
  expect(details.getByText('Unassigned')).toHaveTextContent('$240.00')
  fireEvent.change(screen.getByLabelText('Pricing source'), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText('Mechanical Labor'), { target: { value: '42' } })
  await refresh()
  expect(button().textContent).toBe('$42')
  fireEvent.change(screen.getByLabelText('Pricing source'), { target: { value: 'linked' } })
  expect(button().textContent).toBe('$375')
  fireEvent.click(button())
  const edited = commit(model, { type: 'delete_elements', ids: ['W-11'], policy: 'disconnect' })
  act(() => store.publish(edited, ['W-11']))
  expect(button().textContent).toBe('$300')
  expect(mockRead).toHaveBeenCalledTimes(4)
})

it('requires an explicit switch back to earlier allowances when a linked estimate becomes unavailable', async () => {
  const store = new ModelStore()
  store.publish(threeOffices(), null)
  mockRead.mockResolvedValueOnce(answer({ revision: 'one', book: sample(500) }))
    .mockResolvedValueOnce(answer({}, 403))
  render(ribbon(store))
  fireEvent.click(await screen.findByRole('button', { name: /Construction cost · \$375/ }))
  const pricing = () => screen.getByLabelText('Pricing source')
  fireEvent.change(pricing(), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText('Mechanical Labor'), { target: { value: '42' } })
  expect(button().textContent).toBe('$42')
  fireEvent.change(pricing(), { target: { value: 'linked' } })
  expect(button().textContent).toBe('$375')
  await refresh()
  expect(button().textContent).toBe('Check estimate')
  expect(screen.getByText(/Choose Trade allowances/)).toBeVisible()
  fireEvent.change(pricing(), { target: { value: '' } })
  expect(button().textContent).toBe('$42')
})

it('clears denied, malformed and removed books, and reads the authorized book again on remount', async () => {
  const store = new ModelStore()
  store.publish(threeOffices(), null)
  const good = answer({ revision: 'one', book: sample(300) })
  mockRead.mockResolvedValueOnce(good)
    .mockResolvedValueOnce(answer({ error: 'private-source' }, 403))
    .mockResolvedValueOnce(good)
    .mockResolvedValueOnce(answer({ revision: 'two', book: { ...sample(500), unsafe: 'private-source' } }))
    .mockResolvedValueOnce(good)
    .mockResolvedValueOnce(answer({ revision: 'three', book: null }))
    .mockResolvedValueOnce(good)
  const ui = render(ribbon(store))
  await screen.findByRole('button', { name: /Construction cost · \$225/ })
  for (let i = 0; i < 3; i++) {
    await refresh()
    expect(button().textContent).toBe(i < 2 ? 'Check estimate' : 'Add estimate')
    expect(document.body.textContent).not.toContain('private-source')
    if (i < 2) {
      await refresh()
      expect(mockRead.mock.calls.at(-1)?.[0].revision).toBeUndefined()
      expect(button().textContent).toBe('$225')
    }
  }
  ui.unmount()
  render(ribbon(store))
  await screen.findByRole('button', { name: /Construction cost · \$225/ })
  expect(mockRead.mock.calls.at(-1)?.[0].revision).toBeUndefined()
})

it('aborts old reads and ignores a reply after switching branches, changing readers or hiding the tab', async () => {
  const store = new ModelStore()
  store.publish(threeOffices(), null)
  const stale = Promise.withResolvers<ReturnType<typeof answer>>()
  mockRead.mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(answer({ revision: 'other', book: sample(400) }))
    .mockResolvedValueOnce(answer({ revision: 'none', book: null }))
    .mockResolvedValueOnce(answer({ revision: 'new', book: sample(500) }))
  const ui = render(ribbon(store))
  ui.rerender(ribbon(store, 'copy'))
  expect(mockRead.mock.calls[0]?.[0].signal.aborted).toBe(true)
  await screen.findByRole('button', { name: /Construction cost · \$300/ })
  expect(mockRead.mock.calls[1]?.[0].branch).toBe('copy')
  await act(async () => { stale.resolve(answer({ revision: 'old', book: sample(300) })) })
  expect(button().textContent).toBe('$300')
  await act(async () => { ui.rerender(ribbon(store, 'copy', 'other-reader')) })
  expect(button().textContent).toBe('Add estimate')
  const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  try {
    fireEvent(document, new Event('visibilitychange'))
    await act(async () => { jest.advanceTimersByTime(10000) })
    expect(mockRead).toHaveBeenCalledTimes(3)
  } finally {
    hidden.mockRestore()
  }
  await act(async () => { fireEvent(document, new Event('visibilitychange')) })
  expect(button().textContent).toBe('$375')
})

it('drops a timed-out amount and stops polling when model editing becomes unavailable', async () => {
  const store = new ModelStore()
  store.publish(threeOffices(), null)
  const good = answer({ revision: 'one', book: sample(300) })
  mockRead.mockResolvedValueOnce(good)
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValueOnce(good)
  const ui = render(ribbon(store))
  await screen.findByRole('button', { name: /Construction cost · \$225/ })
  await refresh()
  await act(async () => { jest.advanceTimersByTime(15000) })
  expect(mockRead.mock.calls[1]?.[0].signal.aborted).toBe(true)
  expect(button().textContent).toBe('Check estimate')
  await act(async () => { jest.advanceTimersByTime(5000) })
  expect(mockRead.mock.calls[2]?.[0].revision).toBeUndefined()
  expect(button().textContent).toBe('$225')
  ui.rerender(ribbon(store, null))
  await refresh()
  await act(async () => { jest.advanceTimersByTime(20000) })
  expect(button().textContent).toBe('Add estimate')
  expect(mockRead).toHaveBeenCalledTimes(3)
})
