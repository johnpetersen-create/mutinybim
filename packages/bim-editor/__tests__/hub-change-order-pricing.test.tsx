/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import type { HubChangeOrderRow } from '../src/editor/hub/ChangeOrdersHubSection'

// A native select stands in for Radix so the test can pick an option.
jest.mock('../src/ui/select', () => {
  const React = require('react')
  const Ctx = React.createContext(null)
  return {
    Select: ({ value, onValueChange, children }: any) => React.createElement(Ctx.Provider, { value: { value, onValueChange } }, children),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: any) => {
      const c: any = React.useContext(Ctx)
      return React.createElement('select', { value: c.value, onChange: (e: any) => c.onValueChange(e.target.value) }, children)
    },
    SelectItem: ({ value, children }: any) => React.createElement('option', { value }, children),
  }
})

let mockCostSource: unknown = null
jest.mock('@permitzip/bim-editor/host', () => ({ useEditorHost: () => ({ data: { costSource: mockCostSource } }) }))

import { createLocalDataHost, jsonAnswer } from '../src/host/local-data'
import { ChangeOrdersHubSection } from '../src/editor/hub/ChangeOrdersHubSection'

const host = () => createLocalDataHost(undefined, undefined, { showcaseSeed: true })

async function showcaseOrders(): Promise<readonly HubChangeOrderRow[]> {
  const res = await host().changeOrders!.list({ projectId: 'showcase-demo' }, {} as never)
  return ((await res.json()) as { orders: HubChangeOrderRow[] }).orders
}

function renderHub(orders: readonly HubChangeOrderRow[]) {
  // Some rows here aren't the Showcase's, so their history is answered here.
  const port = { ...host().changeOrders!, read: async ({ id }: { id: string }) => jsonAnswer({ order: { id }, events: [] }) }
  render(<ChangeOrdersHubSection projectId="showcase-demo" model={null} port={port} orders={orders} onOrdersChanged={() => {}} onShowInModel={() => {}} onFocusRecord={() => {}} />)
}

async function priceWith(bookId: string) {
  const sel = await screen.findByDisplayValue('Don’t price it')
  await act(async () => {
    fireEvent.change(sel, { target: { value: bookId } })
  })
}

const pricing = () => within(screen.getByTestId('co-quantity-pricing'))
const headline = () => screen.getByTestId('price-delta-headline').textContent ?? ''

beforeEach(() => {
  mockCostSource = host().costSource
})

describe('Project Hub change-order pricing', () => {
  it('the Showcase change orders share quantities only, never a rate', async () => {
    const orders = await showcaseOrders()
    expect(orders.flatMap((o) => o.quantityDeltas ?? []).length).toBeGreaterThan(0)
    expect(JSON.stringify(orders)).not.toMatch(/UnitRate/)
  })

  it('prices PCO-001 with the reader’s own book and names the line it can’t price', async () => {
    renderHub((await showcaseOrders()).filter((o) => o.number === 'PCO-001'))
    await priceWith('campus-ref-2026')
    // 184 ft × $420 + 2 ea × $68,000; the CHW header piping (23 21 13) has no rate in this book.
    expect(headline()).toMatch(/^\$213,280\.00 with Engineer's Estimate — Detailed CSI 2018 \(your company\)\. 1 line has no price and isn’t included\./)
    expect(pricing().getByText(/23 21 13.*: No price in this book/)).toBeTruthy()
    expect(pricing().queryByText(/\$0(\.00)?\b/)).toBeNull()
  })

  it('a book that prices nothing in the change shows no amount', async () => {
    renderHub((await showcaseOrders()).filter((o) => o.number === 'PCO-001'))
    await priceWith('dev-schematic-2026')
    expect(headline()).toMatch(/^Nothing in this change has a price in Developer Schematic Pro Forma \(UniFormat II\) \(Campus Owner Pro Forma\)\./)
    expect(headline()).not.toMatch(/\$/)
  })

  it('the picked book stays picked when the reader switches change orders', async () => {
    renderHub(await showcaseOrders())
    await priceWith('campus-ref-2026')
    expect(headline()).toMatch(/^\$213,280\.00 with Engineer's Estimate/)
    await act(async () => {
      fireEvent.click(screen.getByText(/ASR-001 — Additional Engineering Services/))
    })
    // ASR-001 is engineering hours; the book has no fee rates, so nothing is priced, but the book is still the one picked.
    expect(headline()).toMatch(/^Nothing in this change has a price in Engineer's Estimate — Detailed CSI 2018 \(your company\)\./)
    await act(async () => {
      fireEvent.click(screen.getAllByText(/PCO-001 — Data Hall 02/)[0]!)
    })
    expect(headline()).toMatch(/^\$213,280\.00 with Engineer's Estimate/)
  })

  it('nothing is priced until the reader picks a book', async () => {
    renderHub((await showcaseOrders()).filter((o) => o.number === 'PCO-001'))
    await screen.findByDisplayValue('Don’t price it')
    expect(pricing().queryByText(/\$/)).toBeNull()
  })

  it('a row with no code system or measure is listed as unpriced, and a decrease keeps its sign', async () => {
    const order: HubChangeOrderRow = {
      id: 'co-x', number: 'PCO-9', title: 'T', status: 'draft', statusWords: 'Draft', targetWords: 'x',
      quantityDeltas: [
        { system: 'firm:csi_2018', measure: 'qto.length', csiCode: '26 25 00', description: 'Busway removed', deltaQty: -10, unit: 'ft' },
        { csiCode: '09 99 99', description: 'Uncoded allowance', deltaQty: 5, unit: 'ea' },
      ],
    }
    renderHub([order])
    expect(pricing().getByText('-10 ft')).toBeTruthy()
    expect(pricing().queryByText(/\+-10/)).toBeNull()
    await priceWith('campus-ref-2026')
    expect(headline()).toMatch(/^-\$4,200\.00 with .*1 line has no price and isn’t included\./)
    expect(pricing().getByText(/09 99 99.*: No price in this book/)).toBeTruthy()
  })
})
