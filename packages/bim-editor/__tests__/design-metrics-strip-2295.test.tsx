import '@testing-library/jest-dom'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { designMetricsWork, materialQuantitiesWork, type ModelState } from '@permitzip/bim-kernel'
import { commit, levelRecord, modelOf } from '../../bim-kernel/__tests__/q7-fixtures'
import type { VersionEntry } from '../src/contracts/building-model/branch-versions'
import type { PriceBookRate, ReadablePriceBook } from '../src/contracts/bim/cost-source/types'
import type { BranchChannel } from '../src/editor/branches/useBranches'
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
const mockCarbonSourceData = {
  id: 'demo-a1a3',
  name: 'Illustrative A1–A3',
  version: '1.0',
  illustrative: true,
  factors: [
    { id: 'f-conc', materialId: 'project.conc', declaredUnit: 'kg', kgCo2ePerUnit: 0.15, source: 'Demo EPD', sourceVersion: '2026' },
    { id: 'f-wood', materialId: 'project.wood', declaredUnit: 'kg', kgCo2ePerUnit: 0.4, biogenicKgCo2ePerUnit: -1.4, moduleDKgCo2ePerUnit: -0.2, source: 'Demo EPD', sourceVersion: '2026' },
  ],
}
const mockCarbonSource = {
  list: () => reply({ sources: [{ id: mockCarbonSourceData.id, name: mockCarbonSourceData.name, version: mockCarbonSourceData.version, illustrative: true }] }),
  read: () => reply({ source: mockCarbonSourceData }),
}
let mockActiveSource = mockCostSource
let mockActiveCarbonSource: typeof mockCarbonSource | undefined = mockCarbonSource
afterEach(() => {
  mockActiveSource = mockCostSource
  mockActiveCarbonSource = mockCarbonSource
})
jest.mock('@permitzip/bim-editor/host', () => ({ useEditorHost: () => ({ data: { costSource: mockActiveSource, carbonSource: mockActiveCarbonSource } }) }))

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

  it('compares against the latest saved version automatically via history reads and supports switching to session baseline and back', async () => {
    const mSaved = start()
    // Edit res from 100x50 (5,000 sf) to 100x60 (6,000 sf): +1,000 sf since saved version!
    const mHead = commit(mSaved, {
      type: 'set_element_placement',
      elementId: 'res',
      placement: { ...(mSaved.elements.res as unknown as { placement: object }).placement, outline: rect(100, 60) },
    })
    const savedEntry: VersionEntry = {
      kind: 'saved',
      key: 'saved:v-1',
      revision: mSaved.revision,
      label: 'Milestone 1',
      detail: 'Saved version',
      version: { versionId: 'v-1', modelId: mSaved.modelId, revision: mSaved.revision, name: 'Milestone 1', savedAt: '2026-12-20T00:00:00Z', savedBy: 'u1' },
    }
    let changedBetweenCalls = 0
    const fakeChannel = {
      branch: () => null,
      revisionReadsAvailable: () => true,
      request: async (msg: { type: string; ids?: string[] }) => {
        if (msg.type === 'changed_between') {
          changedBetweenCalls++
          return { type: 'changed_between_result', ids: ['res'] }
        }
        if (msg.type === 'state_at') {
          return { type: 'state_at_result', revision: mSaved.revision, elements: { res: mSaved.elements.res ?? null } }
        }
        throw new Error(`unexpected ${msg.type}`)
      },
    } as unknown as BranchChannel

    const { rerender } = render(
      <DesignMetricsStrip projectId="p" model={mHead} versions={[savedEntry]} channel={fakeChannel} historySupported />,
    )
    fireEvent.click(screen.getByTestId('design-metrics-open'))

    await waitFor(() => expect(screen.getByTestId('design-metrics-baseline-kind')).toHaveTextContent('Saved'))
    expect(screen.getByTestId('design-metrics-baseline-label')).toHaveTextContent(`Since saved "Milestone 1" (r${mSaved.revision})`)
    expect(screen.getByTestId('design-metrics-change')).toHaveTextContent('+1,000 sq ft')
    expect(changedBetweenCalls).toBe(1)

    // Subsequent edit updates delta against saved version WITHOUT re-fetching history!
    const mNext = commit(mHead, {
      type: 'set_element_placement',
      elementId: 'res',
      placement: { ...(mHead.elements.res as unknown as { placement: object }).placement, outline: rect(100, 70) },
    })
    rerender(<DesignMetricsStrip projectId="p" model={mNext} versions={[savedEntry]} channel={fakeChannel} historySupported />)
    expect(screen.getByTestId('design-metrics-change')).toHaveTextContent('+2,000 sq ft')
    expect(changedBetweenCalls).toBe(1)

    // Override to session baseline, then switch back to saved version!
    fireEvent.click(screen.getByTestId('design-metrics-set-baseline'))
    expect(screen.getByTestId('design-metrics-baseline-kind')).toHaveTextContent('Session')
    expect(screen.getByTestId('design-metrics-clear-baseline')).toHaveTextContent('Use saved')
    fireEvent.click(screen.getByTestId('design-metrics-clear-baseline'))
    expect(screen.getByTestId('design-metrics-baseline-kind')).toHaveTextContent('Saved')
    expect(screen.getByTestId('design-metrics-change')).toHaveTextContent('+2,000 sq ft')
  })

  it('refreshes embodied carbon incrementally from the edit spine and reports uncovered elements honestly', async () => {
    let m0 = modelOf([levelRecord()], 'carbon-strip')
    m0 = commit(m0, { type: 'save_catalog_entry', entry: { type: 'material', id: 'project.conc', name: 'Concrete', color: '#999999', densityKgPerM3: 2400 } })
    m0 = commit(m0, { type: 'save_catalog_entry', entry: { type: 'material', id: 'project.wood', name: 'Oak Timber', color: '#a07040', densityKgPerM3: 600 } })
    m0 = commit(m0, {
      type: 'create_element',
      elementId: 's-conc',
      kind: 'slab',
      levelId: 'lvl-1',
      placement: { kind: 'area', outline: rect(100, 50, 0) },
      size: { thicknessMm: 200 },
      values: { 'struct.occupancy': 'residential', 'material.id': 'project.conc' },
    })
    m0 = commit(m0, {
      type: 'create_element',
      elementId: 's-wood',
      kind: 'slab',
      levelId: 'lvl-1',
      placement: { kind: 'area', outline: rect(40, 20, 150) },
      size: { thicknessMm: 150 },
      values: { 'struct.occupancy': 'office_space', 'material.id': 'project.wood' },
    })
    m0 = commit(m0, {
      type: 'create_element',
      elementId: 's-unassigned',
      kind: 'slab',
      levelId: 'lvl-1',
      placement: { kind: 'area', outline: rect(20, 20, 250) },
      size: { thicknessMm: 200 },
      values: { 'struct.occupancy': 'office_space' },
    })

    const { rerender } = render(<DesignMetricsStrip projectId="p" model={m0} />)
    fireEvent.click(screen.getByTestId('design-metrics-open'))
    await screen.findByRole('option', { name: mockCarbonSourceData.name })
    fireEvent.change(screen.getByTestId('design-metrics-carbon-source'), { target: { value: mockCarbonSourceData.id } })
    await screen.findByTestId('design-metrics-carbon-total')
    expect(screen.getByTestId('design-metrics-carbon-illustrative')).toHaveTextContent('Illustrative')
    expect(screen.getByTestId('design-metrics-carbon-coverage')).toHaveTextContent('Partly estimated')
    expect(screen.getByTestId('design-metrics-carbon-uncovered')).toHaveTextContent(/not counted as zero/i)
    expect(screen.getByTestId('design-metrics-carbon-separate')).toHaveTextContent(/Biogenic:.*not netted into A1–A3/)

    fireEvent.click(screen.getByTestId('design-metrics-set-baseline'))
    const beforeTotal = screen.getByTestId('design-metrics-carbon-total').textContent
    const beforeWork = materialQuantitiesWork()
    const m1 = commit(m0, {
      type: 'set_element_placement',
      elementId: 's-conc',
      placement: { ...(m0.elements['s-conc'] as unknown as { placement: object }).placement, outline: rect(100, 70, 0) },
    })
    rerender(<DesignMetricsStrip projectId="p" model={m1} />)
    const afterWork = materialQuantitiesWork()
    expect(afterWork.builds).toBe(beforeWork.builds)
    expect(screen.getByTestId('design-metrics-carbon-total').textContent).not.toBe(beforeTotal)
    expect(screen.getByTestId('design-metrics-carbon-change')).toHaveTextContent(/\+/)
  })

  it('names what was there before the job and leaves it out of the carbon', async () => {
    let m = modelOf([levelRecord()], 'existing-strip')
    m = commit(m, { type: 'save_catalog_entry', entry: { type: 'material', id: 'project.conc', name: 'Concrete', color: '#999999', densityKgPerM3: 2400 } })
    for (const [id, x] of [['new', 0], ['stays', 200]] as const) {
      m = commit(m, { type: 'create_element', elementId: id, kind: 'slab', levelId: 'lvl-1', placement: { kind: 'area', outline: rect(100, 50, x) }, size: { thicknessMm: 200 }, values: { 'struct.occupancy': 'residential', 'material.id': 'project.conc' } })
    }
    const { rerender } = render(<DesignMetricsStrip projectId="p" model={m} />)
    fireEvent.click(screen.getByTestId('design-metrics-open'))
    expect(screen.queryByTestId('design-metrics-notes')).toBeNull()
    await screen.findByRole('option', { name: mockCarbonSourceData.name })
    fireEvent.change(screen.getByTestId('design-metrics-carbon-source'), { target: { value: mockCarbonSourceData.id } })
    // 5,000 sf = 464.5152 m2, x 0.2 m x 2,400 kg/m3 x 0.15 = 33,445 kgCO2e a floor.
    expect(await screen.findByTestId('design-metrics-carbon-total')).toHaveTextContent('66.89 tCO₂e')
    expect(screen.queryByTestId('design-metrics-carbon-existing')).toBeNull()
    rerender(<DesignMetricsStrip projectId="p" model={commit(m, { type: 'set_element_phases', ids: ['stays'], phaseCreated: 'phase-existing' })} />)
    expect(screen.getByTestId('design-metrics-gross')).toHaveTextContent('10,000 sq ft')
    expect(screen.getByTestId('design-metrics-notes')).toHaveTextContent(/1 floor was there before the job/)
    expect(screen.getByTestId('design-metrics-carbon-total')).toHaveTextContent('33.45 tCO₂e')
    expect(screen.getByTestId('design-metrics-carbon-existing')).toHaveTextContent('1 element was there before the job, not in this total.')
  })

  it('shows recorded energy EUI as Current, keeps it Current on unrelated edits, and marks it Stale on envelope edits', () => {
    let m = modelOf([levelRecord()], 'energy-strip')
    m = commit(m, {
      type: 'create_element',
      elementId: 'w-1',
      kind: 'wall',
      levelId: 'lvl-1',
      placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 8000, y: 0 } },
      size: { thicknessMm: 200, heightMm: 3000 },
    })
    m = commit(m, {
      type: 'create_sheet',
      sheetId: 'sh-1',
      number: 'A-101',
      name: 'PLAN',
      discipline: 'architecture',
      group: 'Architectural',
      sortOrder: 1,
      titleBlock: 'ansi_b_mutinybim',
    })

    const { rerender } = render(<DesignMetricsStrip projectId="p" model={m} />)
    fireEvent.click(screen.getByTestId('design-metrics-open'))
    expect(screen.getByTestId('design-metrics-energy-status')).toHaveTextContent('No run')

    // Save an energy simulation result
    const mRecorded = commit(m, {
      type: 'save_analysis_result',
      subjectId: 'lvl-1',
      analysis: 'energy.annual',
      source: 'simulation',
      engine: 'EnergyPlus',
      engineVersion: '26.1',
      ranAt: '2026-12-20T12:00:00.000Z',
      watchedIds: ['w-1'],
      watchedKinds: ['wall', 'opening', 'space'],
      values: [{ key: 'building', mode: 'annual', quantity: 'site_eui', value: 142.5, unit: 'kWh/m2' }],
    })
    rerender(<DesignMetricsStrip projectId="p" model={mRecorded} />)
    expect(screen.getByTestId('design-metrics-energy-status')).toHaveTextContent('Current')
    expect(screen.getByTestId('design-metrics-energy-eui')).toHaveTextContent(/kBtu\/ft²·yr/)
    expect(screen.queryByTestId('design-metrics-energy-stale-note')).toBeNull()

    // Unrelated annotation edit keeps energy Current!
    const mNote = commit(mRecorded, {
      type: 'create_text_note',
      itemId: 'note-1',
      ownerId: 'sh-1',
      at: { x: 10, y: 10 },
      width: 100,
      textSize: 2.5,
      paragraphs: [{ runs: [{ text: 'Sheet note' }] }],
    })
    rerender(<DesignMetricsStrip projectId="p" model={mNote} />)
    expect(screen.getByTestId('design-metrics-energy-status')).toHaveTextContent('Current')

    // Envelope wall edit flips energy to Stale immediately!
    const origWallPlacement = (mNote.elements['w-1'] as unknown as { placement: object }).placement
    const mWallMoved = commit(mNote, {
      type: 'set_element_placement',
      elementId: 'w-1',
      placement: { ...origWallPlacement, end: { x: 10_000, y: 0 } },
    })
    rerender(<DesignMetricsStrip projectId="p" model={mWallMoved} />)
    expect(screen.getByTestId('design-metrics-energy-status')).toHaveTextContent('Stale')
    expect(screen.getByTestId('design-metrics-energy-stale-note')).toHaveTextContent(/re-run simulation/i)
  })

  it('uses only theme tokens in DesignMetricsStrip (no hardcoded hex colors or legacy CSS-var brackets)', () => {
    const src = readFileSync(path.join(__dirname, '../src/editor/metrics/DesignMetricsStrip.tsx'), 'utf8')
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(codeOnly).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(src).not.toMatch(/[\w:-]+-\[(?:[\w-]+:)?--[\w-]+[\],]/)
  })
})
