import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { asElementId, type BimElement, type ModelState } from '@permitzip/bim-kernel'
import { commit, levelRecord, modelOf, wallRecord } from '../../bim-kernel/__tests__/q7-fixtures'
import { priceWithBook } from '../src/contracts/bim/cost-source/cost-source'
import { priceBookRateSchema } from '../src/contracts/bim/cost-source/schemas'
import type { PriceBookRate, ReadablePriceBook } from '../src/contracts/bim/cost-source/types'
import { PriceWith, PricedTable } from '../src/editor/schedules/PriceWith'

/** Price with on a renovation: what comes out is its own row, and what stays is shown without a price. */

const rate = (unitRateMinor: number, extra: Partial<PriceBookRate> = {}): PriceBookRate => ({ system: 'firm:codes', code: 'W1', stageId: null, typeKey: null, measure: 'qto.length', unit: 'm', unitRateMinor, description: null, ...extra })
const readable = (rates: readonly PriceBookRate[]): ReadablePriceBook => ({
  book: { id: 'b1', name: 'Test book', basis: 'estimate', currency: 'USD', effectiveDate: '2026-12-01', notes: null, owner: { organizationId: 'org', name: 'Test Co' }, mine: true, sharedOnProjects: [], updatedAt: '2026-12-01T00:00:00Z' },
  rates,
  readerCompany: { organizationId: 'org', name: 'Test Co' },
})
const wall = (id: string, y: number): BimElement => wallRecord(id, { x: 0, y }, { x: 10_000, y }, { classification: [{ system: 'firm:codes', code: 'W1' }] })

function renovation(): ModelState {
  let m = modelOf([levelRecord(), wall('stays', 0), wall('goes', 5000), wall('new', 9000)])
  m = commit(m, { type: 'set_element_phases', ids: ['stays', 'goes'], phaseCreated: 'phase-existing' })
  return commit(m, { type: 'demolish_elements', ids: [asElementId('goes')], phaseId: 'phase-new' })
}

function show(rates: readonly PriceBookRate[]) {
  const model = renovation()
  const book = readable(rates)
  render(<PricedTable model={model} readable={book} priced={priceWithBook(model, book)} />)
}

describe('Price with: phases', () => {
  it('prices demolition on its own row and lists the wall that stays', () => {
    show([rate(10_000), rate(2_000, { work: 'demolition' })])
    const rows = screen.getAllByTestId('price-with-line')
    expect(rows).toHaveLength(2)
    expect(rows[0]).not.toHaveTextContent('Demolition')
    expect(rows[1]).toHaveTextContent('Demolition')
    expect(screen.getByTestId('price-with-existing')).toHaveTextContent('1 element')
    expect(screen.getByTestId('price-with-existing')).toHaveTextContent('Existing, stays: not part of the work')
    expect(screen.getByTestId('price-with-total')).toHaveTextContent('$1,200.00')
  })

  it('says when the book has no demolition rate', () => {
    show([rate(10_000)])
    expect(screen.getByTestId('price-with-no-price')).toHaveTextContent('No price: Test book has no demolition rate for W1')
    expect(screen.getByTestId('price-with-total')).toHaveTextContent('$1,000.00')
  })

  it('reads a demolition rate from the host, and refuses a kind of work it does not know', () => {
    expect(priceBookRateSchema.parse(rate(2_000, { work: 'demolition' })).work).toBe('demolition')
    expect(priceBookRateSchema.safeParse({ ...rate(2_000), work: 'salvage' }).success).toBe(false)
  })
})

const renovationBook = readable([rate(10_000), rate(2_000, { work: 'demolition' })])
const reply = (value: unknown) => Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify(value) })
const mockCostSource = {
  list: () => reply({ companies: [], books: [renovationBook.book], canWrite: false }),
  read: () => reply(renovationBook),
}
jest.mock('@permitzip/bim-editor/host', () => ({ useEditorHost: () => ({ data: { costSource: mockCostSource } }) }))

it('flags a pinned phase when its work moves even though the whole job price stays the same', async () => {
  HTMLElement.prototype.scrollIntoView ??= () => undefined
  HTMLElement.prototype.hasPointerCapture ??= () => false
  const early = commit(renovation(), { type: 'create_phase', phaseId: 'phase-2', name: 'Phase 2' })
  const later = commit(early, { type: 'set_element_phases', ids: ['new'], phaseCreated: 'phase-2' })
  const view = (model: ModelState) => <PriceWith projectId="sample" model={model} />
  const { rerender } = render(view(later))
  const pick = async (id: string, label: string) => {
    fireEvent.keyDown(await screen.findByTestId(id), { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: label }))
  }
  await pick('price-with-select', 'Test book (your company)')
  expect(await screen.findByTestId('price-with-total')).toHaveTextContent('$1,200.00')
  await pick('price-with-phase', 'Phase 2 only')
  expect(screen.getByTestId('price-with-total')).toHaveTextContent('$1,000.00')
  fireEvent.click(screen.getByTestId('price-with-pin-baseline'))
  expect(screen.getByTestId('pricing-integrity-banner')).toHaveTextContent('Pricing integrity verified')
  rerender(view(early))
  expect(screen.getByTestId('pricing-integrity-banner')).toHaveTextContent('Pricing drift detected')
})

it('gives no cost change when work has moved to a code with no rate', async () => {
  const model = renovation()
  const view = (m: ModelState) => <PriceWith projectId="sample" model={m} />
  const { rerender } = render(view(model))
  fireEvent.keyDown(await screen.findByTestId('price-with-select'), { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('option', { name: 'Test book (your company)' }))
  await screen.findByTestId('price-with-total')
  fireEvent.click(screen.getByTestId('price-with-pin-baseline'))
  const banner = () => screen.getByTestId('pricing-integrity-banner')
  expect(banner()).toHaveTextContent('Live cost delta: +$0.00')
  rerender(view(commit(model, { type: 'set_classification', elementIds: ['new'], system: 'firm:codes', code: 'W9' })))
  expect(banner()).toHaveTextContent("Live cost delta: not given, because W9 isn't fully priced both then and now")
})
