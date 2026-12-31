/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { QuantityDelta } from '@permitzip/bim-kernel'

// A native select stands in for Radix so the test can pick a book.
jest.mock('../src/ui/select', () => {
  const React = require('react')
  const Ctx = React.createContext(null)
  return {
    Select: ({ value, onValueChange, children }: any) => React.createElement(Ctx.Provider, { value: { value, onValueChange } }, children),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: any) => {
      const c: any = React.useContext(Ctx)
      return React.createElement('select', { 'aria-label': 'Price with', value: c.value, onChange: (e: any) => c.onValueChange(e.target.value) }, children)
    },
    SelectItem: ({ value, children }: any) => React.createElement('option', { value }, children),
  }
})

const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) })
const summary = (id: string, owner: string, name: string) => ({
  id, name, basis: 'estimate', currency: 'USD', effectiveDate: '2026-10-01', notes: null,
  owner: { organizationId: owner, name }, mine: true, sharedOnProjects: [], updatedAt: '2026-10-01',
})
const rate = (code: string, minor: number, work?: 'demolition') => ({ ...(work ? { work } : {}), system: 'firm:cost_codes', code, stageId: null, typeKey: null, measure: 'qto.length', unit: 'ft', unitRateMinor: minor, description: null })
const BOOKS: Record<string, { book: any; rates: any[] }> = {
  gc: { book: summary('gc', 'org-gc', 'GC Acme'), rates: [rate('TEST-0100', 4_250)] },
  reno: { book: summary('reno', 'org-gc', 'GC Reno'), rates: [rate('TEST-0100', 4_250), rate('TEST-0100', 1_000, 'demolition'), rate('TEST-0200', 9_000)] },
  empty: { book: summary('empty', 'org-gc', 'GC Empty'), rates: [] },
}
const testPort = {
  list: async () => answer({ companies: [], canWrite: true, books: Object.values(BOOKS).map((b) => b.book) }),
  read: async ({ id }: { id: string }) => answer({ ...BOOKS[id], readerCompany: { organizationId: BOOKS[id]!.book.owner.organizationId, name: 'x' } }),
}
let mockPort: { list: unknown; read: unknown } = testPort
jest.mock('@permitzip/bim-editor/host', () => ({ useEditorHost: () => ({ data: { costSource: mockPort } }) }))

import { PriceDeltaWith } from '../src/editor/change-orders/PriceDeltaWith'

const d = (code: string, delta: number): QuantityDelta =>
  ({ group: `code:firm:cost_codes:${code}`, measure: 'qto.length', unit: 'ft', delta, label: `${delta > 0 ? '+' : ''}${delta} ft of ${code}` }) as QuantityDelta

async function pick(id: string) {
  const sel = await screen.findByLabelText('Price with')
  await act(async () => {
    fireEvent.change(sel, { target: { value: id } })
  })
}
const headline = () => screen.getByTestId('price-delta-headline').textContent ?? ''

describe('PriceDeltaWith headline', () => {
  beforeEach(() => {
    mockPort = testPort
  })

  it('names the total and the book when every line is priced', async () => {
    render(<PriceDeltaWith projectId="p" deltas={[d('TEST-0100', 20)]} />)
    await pick('gc')
    expect(headline()).toMatch(/^\$850\.00 with GC Acme \(your company\)\./)
    expect(headline()).not.toMatch(/no price/i)
  })

  it('shows no amount when nothing in the change has a price in the book', async () => {
    render(<PriceDeltaWith projectId="p" deltas={[d('TEST-0100', 20)]} />)
    await pick('empty')
    expect(headline()).toMatch(/^Nothing in this change has a price in GC Empty \(your company\)\./)
    expect(headline()).not.toMatch(/\$/)
    expect(screen.getByText('+20 ft of TEST-0100: No price in this book')).toBeTruthy()
  })

  it('says how many lines a partial total leaves out', async () => {
    render(<PriceDeltaWith projectId="p" deltas={[d('TEST-0100', 20), d('NO-RATE', 5)]} />)
    await pick('gc')
    expect(headline()).toMatch(/^\$850\.00 with GC Acme \(your company\)\. 1 line has no price and isn’t included\./)
  })

  it('says why a change costs nothing when the book prices it by a measure that did not change', async () => {
    const taller = { ...d('TEST-0100', 10), measure: 'qto.area_net', unit: 'm2', label: '+108 ft² of TEST-0100', alsoMeasured: ['qto.length'] }
    render(<PriceDeltaWith projectId="p" deltas={[taller]} />)
    await pick('gc')
    expect(headline()).toMatch(/^Nothing GC Acme \(your company\) charges for changed\./)
    expect(headline()).not.toMatch(/\$/)
    expect(screen.getByText('+108 ft² of TEST-0100: This book prices it by length, which didn’t change')).toBeTruthy()
  })

  it('prices demolition at the demolition rate, and names it when the book has only a new-work rate', async () => {
    const demolish = (code: string) => ({ ...d(code, 20), work: 'demolition' as const, label: `+20 ft of ${code} to demolish` })
    render(<PriceDeltaWith projectId="p" deltas={[demolish('TEST-0100'), demolish('TEST-0200')]} />)
    await pick('reno')
    expect(headline()).toMatch(/^\$200\.00 with GC Reno \(your company\)\. 1 line has no price/)
    expect(screen.getByText('+20 ft of TEST-0200 to demolish: No demolition price in this book')).toBeTruthy()
  })

  it('shows no amount when only something existing changed', async () => {
    render(<PriceDeltaWith projectId="p" deltas={[{ ...d('TEST-0100', 5), work: 'existing', label: '+5 ft of existing TEST-0100' }]} />)
    await pick('reno')
    expect(headline()).toMatch(/^This change adds no new work or demolition to price\./)
    expect(headline()).not.toMatch(/\$/)
    expect(screen.getByText('+5 ft of existing TEST-0100: Existing, stays: not part of the work')).toBeTruthy()
  })

  it('counts every unpriced line', async () => {
    render(<PriceDeltaWith projectId="p" deltas={[d('TEST-0100', 20), d('NO-RATE', 5), d('NO-RATE-2', -3)]} />)
    await pick('gc')
    expect(headline()).toMatch(/2 lines have no price and aren’t included\./)
  })

  it('a slower read of an earlier pick never replaces the book picked last', async () => {
    let releaseGc: () => void = () => {}
    const gcHeld = new Promise<void>((r) => (releaseGc = r))
    mockPort = { ...testPort, read: async (a: { id: string }) => (a.id === 'gc' ? (await gcHeld, testPort.read(a)) : testPort.read(a)) }
    render(<PriceDeltaWith projectId="p" deltas={[d('TEST-0100', 20)]} />)
    await pick('gc')
    await pick('empty')
    expect(headline()).toMatch(/^Nothing in this change has a price in GC Empty/)
    await act(async () => {
      releaseGc()
      await gcHeld
    })
    expect(headline()).toMatch(/^Nothing in this change has a price in GC Empty/)
    expect(headline()).not.toMatch(/850/)
  })

  it('picking A, then B, then A again never shows the first, slower read of A', async () => {
    let releaseFirst: () => void = () => {}
    const firstHeld = new Promise<void>((r) => (releaseFirst = r))
    let gcReads = 0
    mockPort = {
      ...testPort,
      read: async (a: { id: string }) => {
        if (a.id !== 'gc' || ++gcReads > 1) return testPort.read(a)
        await firstHeld
        // The first read of GC Acme answers late, with a rate the book no longer has.
        return answer({ ...BOOKS.gc, rates: [rate('TEST-0100', 9_999)], readerCompany: { organizationId: 'org-gc', name: 'x' } })
      },
    }
    render(<PriceDeltaWith projectId="p" deltas={[d('TEST-0100', 20)]} />)
    await pick('gc')
    await pick('empty')
    await pick('gc')
    expect(headline()).toMatch(/^\$850\.00 with GC Acme/)
    await act(async () => {
      releaseFirst()
      await firstHeld
    })
    expect(headline()).toMatch(/^\$850\.00 with GC Acme/)
    expect(headline()).not.toMatch(/1,999\.80/)
  })

  it('another project starts over: nothing picked, and a read still out for the old project never shows', async () => {
    let releaseGc: () => void = () => {}
    const gcHeld = new Promise<void>((r) => (releaseGc = r))
    const reads: string[] = []
    mockPort = {
      ...testPort,
      read: async (a: { id: string; projectId?: string }) => {
        reads.push(a.id)
        await gcHeld
        return testPort.read(a)
      },
    }
    const { rerender } = render(<PriceDeltaWith projectId="project-a" deltas={[d('TEST-0100', 20)]} />)
    await pick('gc')
    expect(reads).toEqual(['gc'])
    rerender(<PriceDeltaWith projectId="project-b" deltas={[d('TEST-0100', 20)]} />)
    const sel = (await screen.findByLabelText('Price with')) as HTMLSelectElement
    expect(sel.value).toBe('__none__')
    await act(async () => {
      releaseGc()
      await gcHeld
    })
    expect(screen.queryByTestId('price-delta-headline')).toBeNull()
    expect((screen.getByLabelText('Price with') as HTMLSelectElement).value).toBe('__none__')
  })

  it('a book priced on one project is gone after switching to another', async () => {
    const { rerender } = render(<PriceDeltaWith projectId="project-a" deltas={[d('TEST-0100', 20)]} />)
    await pick('gc')
    expect(headline()).toMatch(/^\$850\.00 with GC Acme/)
    rerender(<PriceDeltaWith projectId="project-b" deltas={[d('TEST-0100', 20)]} />)
    await screen.findByLabelText('Price with')
    expect(screen.queryByTestId('price-delta-headline')).toBeNull()
  })

  it('says when a priced line rests on an assumed quantity', async () => {
    render(<PriceDeltaWith projectId="p" deltas={[{ ...d('TEST-0100', 20), assumed: [{ basis: 'no thickness stated', elementCount: 2 }] } as QuantityDelta]} />)
    await pick('gc')
    expect(screen.getByText(/20 ft of TEST-0100/)).toHaveTextContent('+20 ft of TEST-0100: $850.00 (2 elements: no thickness stated)')
  })

  it('another price-book service starts over too', async () => {
    const { rerender } = render(<PriceDeltaWith projectId="p" deltas={[d('TEST-0100', 20)]} />)
    await pick('gc')
    expect(headline()).toMatch(/^\$850\.00 with GC Acme/)
    mockPort = { ...testPort }
    rerender(<PriceDeltaWith projectId="p" deltas={[d('TEST-0100', 20)]} />)
    expect(((await screen.findByLabelText('Price with')) as HTMLSelectElement).value).toBe('__none__')
    expect(screen.queryByTestId('price-delta-headline')).toBeNull()
  })

  it('a change with no quantity lines says so, never $0.00', async () => {
    render(<PriceDeltaWith projectId="p" deltas={[]} />)
    await pick('gc')
    expect(headline()).toMatch(/^This change has no quantity lines to price\./)
    expect(headline()).not.toMatch(/\$/)
  })

  it('keeps the picked book and prices again when the change’s lines change', async () => {
    const { rerender } = render(<PriceDeltaWith projectId="p" deltas={[d('TEST-0100', 20)]} />)
    await pick('gc')
    expect(headline()).toMatch(/^\$850\.00 with GC Acme/)
    rerender(<PriceDeltaWith projectId="p" deltas={[d('TEST-0100', 10)]} />)
    expect(headline()).toMatch(/^\$425\.00 with GC Acme/)
  })

  it('on the Showcase, the owner pro forma book prices no CSI-coded line and says so', async () => {
    const { createLocalDataHost } = jest.requireActual('../src/host/local-data') as typeof import('../src/host/local-data')
    const data = createLocalDataHost(undefined, undefined, { showcaseSeed: true })
    mockPort = { list: data.costSource!.list, read: data.costSource!.read }
    const busway = { group: 'code:firm:csi_2018:26 25 00', measure: 'qto.length', unit: 'ft', delta: 184, label: '+184 ft of 26 25 00' } as QuantityDelta
    render(<PriceDeltaWith projectId="showcase-demo" deltas={[busway]} />)
    await pick('dev-schematic-2026')
    expect(headline()).toMatch(/^Nothing in this change has a price in Developer Schematic Pro Forma \(UniFormat II\) \(Campus Owner Pro Forma\)\./)
    expect(headline()).not.toMatch(/\$/)
  })
})
