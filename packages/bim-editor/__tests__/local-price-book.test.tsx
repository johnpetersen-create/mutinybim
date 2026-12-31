/** @jest-environment jsdom */
// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen } from '@testing-library/react'
import { commit, threeOffices } from '../../bim-kernel/__tests__/q7-fixtures'
import { ConstructionCost } from '../src/editor/cost/ConstructionCost'
import { readLocalPriceBook } from '../src/editor/cost/local-price-book'
import { MeetRoom } from '../src/editor/meet/room'
import { ModelStore } from '../src/editor/model-store'

jest.mock('@permitzip/bim-editor/host', () => ({ useEditorHost: () => ({ data: {} }) }))

const usd = (minor: number) => ({ minor, currency: 'USD' })
const effectiveDate = '2026-01-01'
const rate = {
  typeId: 't-1hr', measure: 'qto.length', per: 'ft', unitRate: usd(300),
  breakdown: { material: usd(200), labor: { hoursPerUnit: 0.1, ratePerHour: usd(1000) } },
  provenance: { ownedBy: { party: 'private-owner' }, source: 'private-source', date: effectiveDate },
}
const book = { name: 'Local estimate', currency: 'USD', effectiveDate, rates: [rate] }
const file = (data: unknown) => Object.assign(new File([], 'book.json'), { text: async () => JSON.stringify(data) })
const load = (data: unknown) => fireEvent.change(screen.getByLabelText(/Load local price book/), { target: { files: [file(data)] } })

it('prices live quantities privately while closed, sends only a deliberate snapshot and unloads back to allowances', async () => {
  const model = threeOffices()
  const store = new ModelStore()
  store.publish(model, null)
  const send = jest.fn(() => true)
  const room = new MeetRoom({ send, hear: () => null, gather: jest.fn(), over: jest.fn() })
  room.receive({ kind: 'state', you: 'a', host: 'a', startedAt: 1, canEnd: false, people: [
    { id: 'a', actorId: 'a', name: 'a', muted: true, talking: false, voice: 'sample' },
  ], voiceKey: { epoch: 1, key: 'first' } })
  render(<ConstructionCost projectId="test" store={store} room={room} />)
  const button = screen.getByRole('button', { name: /Construction cost/ })
  fireEvent.click(button)
  fireEvent.change(screen.getByLabelText('Other work Labor'), { target: { value: '12' } })
  load({ ...book, rates: [{ ...rate, elementId: 'W-11' }] })
  expect(await screen.findByRole('alert')).toHaveTextContent('Check rate 1')
  expect(button.textContent).toBe('$12')
  load(book)
  await screen.findByText(book.name)
  expect(button.textContent).toBe('$225') // 5 walls × 15 ft × $3. The three doors have no price.
  expect(screen.getByText(/unpriced groups/)).toBeVisible()
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Show in Meet'))
  expect(send).toHaveBeenCalledWith({ kind: 'estimate', estimate: {
    currency: 'USD', basis: 'takeoff', warnings: 0, missing: 1,
    rows: [{ name: 'Other work', labor: 7500, material: 15000, other: 0, unsplit: 0 }],
  } })
  fireEvent.click(button)
  const edited = commit(model, { type: 'delete_elements', ids: ['W-11'], policy: 'disconnect' })
  act(() => store.publish(edited, ['W-11']))
  expect(button.textContent).toBe('$180')
  expect(send).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(edited)).not.toContain('private-source')
  fireEvent.click(button)
  fireEvent.click(screen.getByText('Unload local book'))
  expect(button.textContent).toBe('$12')
  expect(screen.queryByText(book.name)).toBeNull()
})

it('honors a phase and exact group key, flags breakdown gaps and never shows a false zero for invalid or missing scope', async () => {
  const store = new ModelStore()
  store.publish(threeOffices(), null)
  render(<ConstructionCost projectId="test" store={store} room={null} />)
  const button = screen.getByRole('button', { name: /Construction cost/ })
  fireEvent.click(button)
  const group = { ...rate, typeId: undefined, groupKey: 'type:t-1hr' }
  load({ ...book, phaseId: 'phase-new', rates: [{ ...group, unitRate: usd(400) }] })
  expect(await screen.findByText(/duplicate pricing issues/)).toBeVisible()
  expect(button.textContent).toBe('$300')
  fireEvent.click(screen.getByText('Unload local book'))
  load({ ...book, rates: [{ ...group, groupKey: 'type:t-1' }] })
  expect(await screen.findByText(/No work matched/)).toBeVisible()
  expect(button.textContent).toBe('Add estimate')
  fireEvent.click(screen.getByText('Unload local book'))
  load({ ...book, rates: [{ ...rate, per: 'ft2' }] })
  expect(await screen.findByText(/compatible unit/)).toBeVisible()
  expect(button.textContent).toBe('Add estimate')
})

it('refuses an entire damaged book without echoing private file contents', async () => {
  for (const data of [
    { ...book, visibility: { kind: 'shared_with' } },
    { ...book, rates: [rate, rate] },
    { ...book, rates: [{ ...rate, typeId: undefined }] },
    { ...book, rates: [{ ...rate, unitRate: usd(1.1) }] },
    { ...book, rates: [{ ...rate, breakdown: { material: { minor: 1, currency: 'CAD' } } }] },
    { ...book, rates: [{ ...rate, work: 'unknown' }] },
  ]) expect(typeof await readLocalPriceBook(file(data))).toBe('string')
  const invalid = Object.assign(file(book), { text: async () => 'private-source' })
  expect(await readLocalPriceBook(invalid)).toMatch(/^Could not read/)
})
