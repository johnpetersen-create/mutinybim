import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { designMetricsWork, type ModelState } from '@permitzip/bim-kernel'
import { commit, levelRecord, modelOf } from '../../bim-kernel/__tests__/q7-fixtures'
import type { PriceBookRate, ReadablePriceBook } from '../src/contracts/bim/cost-source/types'
import { DesignMetricsStrip } from '../src/editor/metrics/DesignMetricsStrip'

/** #2295: the editor's live design metrics strip moves with each edit and undo, and prices with a price book kept in the session. */

const FT = 304.8
const rect = (w: number, d: number, x = 0) => [
  { x: x * FT, y: 0 },
  { x: (x + w) * FT, y: 0 },
  { x: (x + w) * FT, y: d * FT },
  { x: x * FT, y: d * FT },
]
const slab = (m: ModelState, id: string, w: number, d: number, x: number, use?: string): ModelState =>
  commit(m, { type: 'create_element', elementId: id, kind: 'slab', levelId: 'lvl-1', placement: { kind: 'area', outline: rect(w, d, x) }, size: { thicknessMm: 250 }, values: use ? { 'struct.occupancy': use } : {} })

const rate = (code: string, unitRateMinor: number): PriceBookRate => ({ system: 'firm:codes', code, stageId: null, typeKey: null, measure: 'qto.area', unit: 'ft2', unitRateMinor, description: null })
let book: ReadablePriceBook = {
  book: { id: 'b1', name: 'Schematic book', basis: 'estimate', currency: 'USD', effectiveDate: '2026-12-01', notes: null, owner: { organizationId: 'org', name: 'Test Co' }, mine: true, sharedOnProjects: [], updatedAt: '2026-12-01T00:00:00Z' },
  rates: [rate('F1', 2_000)],
  readerCompany: { organizationId: 'org', name: 'Test Co' },
}
const reply = (value: unknown) => Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify(value) })
const reads: string[] = []
const mockCostSource = {
  list: () => reply({ companies: [], books: [book.book], canWrite: false }),
  read: () => {
    reads.push(book.book.id)
    return reply(book)
  },
}
let mockActiveSource = mockCostSource
afterEach(() => { mockActiveSource = mockCostSource })
jest.mock('@permitzip/bim-editor/host', () => ({ useEditorHost: () => ({ data: { costSource: mockActiveSource } }) }))

function start(): ModelState {
  let m = modelOf([levelRecord()], 'strip-2295')
  m = slab(m, 'res', 100, 50, 0, 'residential') // 5,000 sf
  m = slab(m, 'open', 100, 30, 200) // 3,000 sf, no use
  return commit(m, { type: 'set_classification', elementIds: ['res', 'open'], system: 'firm:codes', code: 'F1' })
}

describe('design metrics strip (#2295)', () => {
  it('is collapsed until opened, then shows gross area by use and level and names the floor with no use', () => {
    render(<DesignMetricsStrip projectId="p" model={start()} />)
    expect(screen.queryByTestId('design-metrics')).toBeNull()
    fireEvent.click(screen.getByTestId('design-metrics-open'))
    expect(screen.getByTestId('design-metrics-gross')).toHaveTextContent('8,000 sq ft')
    expect(screen.getByTestId('design-metrics-by-use')).toHaveTextContent('residential5,000 sq ft')
    expect(screen.getByTestId('design-metrics-by-level')).toHaveTextContent('8,000 sq ft')
    expect(screen.getByTestId('design-metrics-notes')).toHaveTextContent(/no use/i)
    expect(screen.getByTestId('design-metrics-cost')).toHaveTextContent(/No cost basis/)
  })

  it('moves with an edit and back when it is undone, measuring only the floor the edit touched, and shows the change since the baseline', () => {
    const m0 = start()
    const view = (m: ModelState) => <DesignMetricsStrip projectId="p" model={m} />
    const { rerender } = render(view(m0))
    fireEvent.click(screen.getByTestId('design-metrics-open'))
    fireEvent.click(screen.getByTestId('design-metrics-set-baseline'))
    const before = designMetricsWork()
    const m1 = commit(m0, { type: 'set_element_placement', elementId: 'res', placement: { ...(m0.elements.res as unknown as { placement: object }).placement, outline: rect(100, 60) } })
    rerender(view(m1))
    const after = designMetricsWork()
    expect(after.builds).toBe(before.builds)
    expect(after.floorsMeasured - before.floorsMeasured).toBeLessThanOrEqual(2)
    expect(screen.getByTestId('design-metrics-gross')).toHaveTextContent('9,000 sq ft')
    expect(screen.getByTestId('design-metrics-change')).toHaveTextContent('+1,000 sq ft')
    // Undo as the editor sends it: the floor's earlier outline back (the kernel test covers the undo command itself).
    const m2 = commit(m1, { type: 'set_element_placement', elementId: 'res', placement: (m0.elements.res as unknown as { placement: object }).placement })
    rerender(view(m2))
    expect(screen.getByTestId('design-metrics-gross')).toHaveTextContent('8,000 sq ft')
  })

  it('drops the selected book and comparison before showing a project with no books', async () => {
    const model = start()
    let available = true
    mockActiveSource = { ...mockCostSource, list: () => reply({ companies: [], books: available ? [book.book] : [], canWrite: false }) }
    const { rerender } = render(<DesignMetricsStrip projectId="A" model={model} />)
    fireEvent.click(screen.getByTestId('design-metrics-open'))
    await screen.findByRole('option', { name: book.book.name })
    fireEvent.change(screen.getByTestId('design-metrics-book'), { target: { value: 'b1' } })
    await screen.findByTestId('design-metrics-cost-total')
    fireEvent.click(screen.getByTestId('design-metrics-set-baseline'))
    available = false
    rerender(<DesignMetricsStrip projectId="B" model={model} />)
    expect(screen.getByTestId('design-metrics-cost')).toHaveTextContent(/No cost basis/)
    await screen.findByText('No price book is shared with this project.')
    expect(screen.queryByTestId('design-metrics-change')).toBeNull()
    expect(screen.queryByTestId('design-metrics-cost-total')).toBeNull()
  })

  it.each(['project', 'cost source'])('ignores a pending read after a %s switch even when the book ID repeats', async (boundary) => {
    const model = start()
    const old = Promise.withResolvers<Awaited<ReturnType<typeof reply>>>()
    const fresh = Promise.withResolvers<Awaited<ReturnType<typeof reply>>>()
    let next = old
    mockActiveSource = { ...mockCostSource, read: () => next.promise }
    const { rerender } = render(<DesignMetricsStrip projectId="A" model={model} />)
    fireEvent.click(screen.getByTestId('design-metrics-open'))
    const pick = async () => {
      await screen.findByRole('option', { name: book.book.name })
      fireEvent.change(screen.getByTestId('design-metrics-book'), { target: { value: 'b1' } })
    }
    fireEvent.click(screen.getByTestId('design-metrics-set-baseline'))
    await pick()
    next = fresh
    if (boundary === 'cost source') mockActiveSource = { ...mockActiveSource }
    rerender(<DesignMetricsStrip projectId={boundary === 'project' ? 'B' : 'A'} model={model} />)
    await pick()
    await act(async () => { old.resolve(await reply(book)) })
    expect(screen.queryByTestId('design-metrics-cost-total')).toBeNull()
    await act(async () => { fresh.resolve(await reply({ ...book, rates: [rate('F1', 4_000)] })) })
    expect(await screen.findByTestId('design-metrics-cost-total')).toHaveTextContent('320,000')
    expect(screen.queryByTestId('design-metrics-change')).toBeNull()
  })

  it('prices with a picked price book, reads it again on reload, and drops the cost when set back to none', async () => {
    reads.length = 0
    render(<DesignMetricsStrip projectId="p" model={start()} />)
    fireEvent.click(screen.getByTestId('design-metrics-open'))
    await waitFor(() => expect(screen.getByTestId('design-metrics-book')).not.toBeDisabled())
    fireEvent.change(screen.getByTestId('design-metrics-book'), { target: { value: 'b1' } })
    await screen.findByTestId('design-metrics-cost-total')
    const first = screen.getByTestId('design-metrics-cost').textContent
    fireEvent.click(screen.getByTestId('design-metrics-set-baseline'))
    // The book changes on the server; reload reads it again and the cost follows.
    book = { ...book, rates: [rate('F1', 3_000)] }
    await act(async () => {
      fireEvent.click(screen.getByTestId('design-metrics-book-reload'))
    })
    await waitFor(() => expect(reads).toHaveLength(2))
    await waitFor(() => expect(screen.getByTestId('design-metrics-cost').textContent).not.toBe(first))
    expect(screen.getByTestId('design-metrics-change')).toHaveTextContent(/different bases/)
    fireEvent.change(screen.getByTestId('design-metrics-book'), { target: { value: '__no_cost__' } })
    expect(screen.getByTestId('design-metrics-cost')).toHaveTextContent(/No cost basis/)
  })
})
