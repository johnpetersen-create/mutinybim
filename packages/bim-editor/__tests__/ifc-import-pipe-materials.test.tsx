import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MutinyThemeProvider, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { importReportSchema, proposeStartBodySchema } from '../src/contracts/building-model/ifc-import/contract'
import { ProposeChangesDialog } from '../src/editor/ifc-import/ProposeChangesDialog'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'

/**
 * The import report offers products for pipes of a material the model doesn't know. Nothing is picked for the
 * person: each word starts on Keep linked, one product a word can be chosen, and the retry sends the chosen
 * products with any checked sizes, from the same run.
 */
const runId = 'e17bf20c-ee6e-41d3-b33a-2ecf08518670'
const pvc = { id: '["pipe_material","plastic","plumbing_gas.pvc_dwv_sch40"]', productId: 'plumbing_gas.pvc_dwv_sch40', product: 'PVC DWV, schedule 40',
  count: 3, planned: 0, chosen: false }
const abs = { ...pvc, id: '["pipe_material","plastic","plumbing_gas.abs_dwv_sch40"]', productId: 'plumbing_gas.abs_dwv_sch40', product: 'ABS DWV, schedule 40' }
const copper = { ...pvc, id: '["pipe_material","","plumbing_gas.copper_type_l"]', productId: 'plumbing_gas.copper_type_l', product: 'Copper tube, type L', count: 1 }
const plastic = { key: 'plastic', wordings: ['Plastic'], moreWordings: 0, count: 4, examples: ['000000000000000000001A'], products: [pvc, abs] }
const none = { key: '', wordings: [] as string[], moreWordings: 0, count: 1, examples: [] as string[], products: [copper] }
/** Another material with its own PVC and ABS. */
const other = (word: string) => ({ ...plastic, key: word.toLowerCase(), wordings: [word],
  products: [pvc, abs].map(p => ({ ...p, id: JSON.stringify(['pipe_material', word.toLowerCase(), p.productId]) })) })
type Review = { materials: (typeof plastic)[]; leftOut?: { total: number; names: string[] } }
const size = { id: '["Copper/L",12.7,15.875]', product: 'Copper tube, type L', nominalMm: 12.7, outsideMm: 15.875,
  minDrawnMm: 12.7, maxDrawnMm: 12.7, count: 2, planned: 0, reviewed: false, examples: [] }
const report = {
  source: { id: 'v1', label: 'Plumbing', disciplines: [] }, converted: 0, stayLinked: 7, levelsAdded: [], classes: [], notes: [],
  summary: 'Pipes remain linked.', pipeSizeReview: { total: 1, groups: [size] }, pipeMaterialReview: { materials: [plastic, none] } as Review,
}

it('bounds the material choices a report and a start request can carry', () => {
  expect(importReportSchema.parse(report)).toEqual(report)
  for (const bad of [{ products: [pvc, pvc] }, { products: [{ ...pvc, count: 5 }] }, { products: [{ ...pvc, planned: 4 }] }, { products: [] }, { key: 'p'.repeat(256) },
    { wordings: ['P'.repeat(256)] }, { wordings: Array.from({ length: 11 }, (_, i) => `${i}`) }, { examples: ['a', 'b', 'c', 'd'] }]) {
    expect(importReportSchema.safeParse({ ...report, pipeMaterialReview: { materials: [{ ...plastic, ...bad }] } }).success).toBe(false)
  }
  const many = (n: number) => ({ ...report, pipeMaterialReview: { materials: Array.from({ length: n }, (_, i) => other(`Word ${i}`)) } })
  expect(importReportSchema.safeParse(many(100)).success).toBe(true)
  expect(importReportSchema.safeParse(many(101)).success).toBe(false)
  expect(importReportSchema.safeParse({ ...report, pipeMaterialReview: { materials: [plastic, plastic] } }).success).toBe(false)
  const body = { agreementVersion: 'v1', name: 'Pipes', choosePipeMaterialsFromRun: { runId, groupIds: [pvc.id] } }
  expect(proposeStartBodySchema.parse(body)).toEqual(body)
  for (const groupIds of [[], [pvc.id, pvc.id], ['x'.repeat(2049)], Array.from({ length: 101 }, (_, i) => String(i))]) {
    expect(proposeStartBodySchema.safeParse({ ...body, choosePipeMaterialsFromRun: { runId, groupIds } }).success).toBe(false)
  }
})

function mount(status: string, shown = report, subsequent = shown) {
  const local = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000' })
  const reference = { id: 'ref', label: 'Plumbing' }
  const start = jest.fn(async () => jsonAnswer({ runId, modelId: 'm', jobId: 'job' }))
  const host = { ...local, data: { ...local.data, ifcImport: {
    state: async () => jsonAnswer({ agreement: { version: 'v1', title: 'Reviewed terms', body: 'Test source',
      sha256: 'a'.repeat(64), acceptedAt: '2026-01-02T00:00:00Z' },
    reference: { ...reference, disciplines: [], contributor: null }, blocked: null, defaultName: 'Plumbing' }),
    start, progress: async () => jsonAnswer({ status, total: 0, landed: 0, branchId: status === 'done' ? 'b' : null,
      report: start.mock.calls.length === 1 ? shown : subsequent, error: null }),
    stop: async () => jsonAnswer({ ok: true }),
  } } }
  function Subject() {
    const container = useMutinyPortalContainer()
    return <PortalContainerProvider container={container}><EditorHostProvider host={host}>
      <ProposeChangesDialog projectId="p" reference={reference} onClose={jest.fn()} />
    </EditorHostProvider></PortalContainerProvider>
  }
  render(<MutinyThemeProvider><Subject /></MutinyThemeProvider>)
  return start
}

it.each(['done', 'failed'])('a %s proposal offers one product a material, none picked, and sends it with checked sizes', async status => {
  const start = mount(status)
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  const section = await screen.findByRole('region', { name: 'Pipe material choices' }, { timeout: 8000 })
  const plastic = within(section).getByRole('radiogroup', { name: 'Pipes the file says are “Plastic”' })
  expect(within(plastic).getByRole('radio', { name: 'Keep linked' })).toBeChecked()
  expect(within(plastic).getAllByRole('radio')).toHaveLength(3)
  expect(within(section).getByRole('radiogroup', { name: 'Pipes that name no material' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Propose selected sizes' })).toBeDisabled()
  fireEvent.click(within(plastic).getByRole('radio', { name: 'ABS DWV, schedule 40 · fits 3 of 4' }))
  fireEvent.click(within(plastic).getByRole('radio', { name: 'PVC DWV, schedule 40 · fits 3 of 4' }))
  const submit = screen.getByRole('button', { name: 'Propose chosen materials' })
  expect(submit).toBeEnabled()
  fireEvent.click(screen.getByRole('checkbox', { name: /Copper tube, type L.*12.7 mm nominal/ }))
  fireEvent.change(screen.getByRole('textbox', { name: 'New proposal branch name' }), { target: { value: 'Plumbing chosen' } })
  fireEvent.click(screen.getByRole('button', { name: 'Propose selected sizes and materials' }))
  await waitFor(() => expect(start).toHaveBeenNthCalledWith(2, {
    projectId: 'p', referenceId: 'ref',
    body: { agreementVersion: 'v1', name: 'Plumbing chosen', floorPlans: true, reviewPipeSizesFromRun: { runId, groupIds: [size.id] }, choosePipeMaterialsFromRun: { runId, groupIds: [pvc.id] } },
  }))
})

it('going back to Keep linked takes the choice out', async () => {
  const start = mount('done', { ...report, pipeSizeReview: { total: 0, groups: [] } })
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  const section = await screen.findByRole('region', { name: 'Pipe material choices' }, { timeout: 8000 })
  const plastic = within(section).getByRole('radiogroup', { name: 'Pipes the file says are “Plastic”' })
  fireEvent.click(within(plastic).getByRole('radio', { name: 'PVC DWV, schedule 40 · fits 3 of 4' }))
  fireEvent.click(within(plastic).getByRole('radio', { name: 'Keep linked' }))
  expect(screen.getByRole('button', { name: 'Propose selected sizes' })).toBeDisabled()
  expect(start).toHaveBeenCalledTimes(1)
})

it('a cancelled run lists the products without a choice, and a word chosen earlier says what was planned', async () => {
  mount('cancelled', { ...report, pipeMaterialReview: { materials: [{ ...plastic, products: [{ ...pvc, chosen: true, planned: 2 }, abs] }, none] } })
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  const section = await screen.findByRole('region', { name: 'Pipe material choices' }, { timeout: 8000 })
  expect(within(section).queryAllByRole('radio')).toHaveLength(0)
  expect(within(section).getByText('Chosen for this proposal: PVC DWV, schedule 40. 2 of 4 planned.')).toBeVisible()
  expect(within(section).getByText('Copper tube, type L · fits 1 of 1')).toBeVisible()
})

it('keeps a choice for each material, whatever the file calls it, and shows every spelling', async () => {
  // Names that are also members of a plain object, and one the file spells three ways.
  const names = ['constructor', '__proto__', 'toString', 'Resin']
  const materials = [{ ...plastic, wordings: ['Plastic', 'PLASTIC'], moreWordings: 1 }, ...names.map(other)]
  const start = mount('done', { ...report, pipeSizeReview: { total: 0, groups: [] }, pipeMaterialReview: { materials } })
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  const section = await screen.findByRole('region', { name: 'Pipe material choices' }, { timeout: 8000 })
  // Past two materials each is a closed row that says what is picked for it.
  const rows = within(section).getAllByRole('group').filter(el => el.tagName === 'DETAILS')
  expect(rows).toHaveLength(5)
  for (const row of rows) {
    expect(row).not.toHaveAttribute('open')
    expect(row.querySelector('summary')).toHaveTextContent('Keep linked')
    fireEvent.click(row.querySelector('summary')!)
  }
  expect(rows[0]!.querySelector('summary')).toHaveTextContent('Pipes the file says are “Plastic”, “PLASTIC” or 1 more spelling · 4 pipes')
  for (const name of names) {
    const group = within(section).getByRole('radiogroup', { name: `Pipes the file says are “${name}”`, hidden: true })
    expect(within(group).getByRole('radio', { name: 'Keep linked', hidden: true })).toBeChecked()
    fireEvent.click(within(group).getByRole('radio', { name: 'ABS DWV, schedule 40 · fits 3 of 4', hidden: true }))
  }
  expect(rows.map(row => row.querySelector('summary')!.textContent!.includes('ABS DWV'))).toEqual([false, true, true, true, true])
  fireEvent.click(screen.getByRole('button', { name: 'Propose chosen materials' }))
  await waitFor(() => expect(start).toHaveBeenNthCalledWith(2, expect.objectContaining({
    body: expect.objectContaining({ choosePipeMaterialsFromRun: { runId, groupIds: names.map(n => other(n).products[1]!.id) } }),
  })))
})

it('says which materials were left out', async () => {
  mount('done', { ...report, pipeSizeReview: { total: 0, groups: [] }, pipeMaterialReview: { materials: [plastic], leftOut: { total: 3, names: ['Resin', 'Polymer'] } } })
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  const section = await screen.findByRole('region', { name: 'Pipe material choices' }, { timeout: 8000 })
  expect(within(section).getByText(/^3 more materials can't be chosen here, so their pipes stay linked: “Resin”, “Polymer” and 1 more\.$/)).toBeVisible()
})

it('revisits the original offers together without copying a previous proposal or losing an unsent retry', async () => {
  const chosen = { ...plastic, products: [{ ...pvc, chosen: true, planned: 2 }, abs] }
  const start = mount('done', report, { ...report, pipeMaterialReview: { materials: [chosen, none] } })
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  fireEvent.click(await screen.findByRole('radio', { name: /PVC DWV/ }, { timeout: 8000 }))
  start.mockResolvedValueOnce(jsonAnswer({ runId: '00000002-ee6e-41d3-b33a-2ecf08518670', modelId: 'm', jobId: 'job2' }))
  fireEvent.click(screen.getByRole('button', { name: 'Propose chosen materials' }))
  await screen.findByText(/Chosen for this proposal: PVC DWV/, {}, { timeout: 8000 })
  expect(screen.queryByRole('radio')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Review pipe choices again' }))
  const defaults = screen.getAllByRole('radio', { name: 'Keep linked' })
  expect(defaults).toHaveLength(2)
  for (const option of defaults) expect(option).toBeChecked()
  expect(screen.getByRole('checkbox', { name: /Copper tube/ })).not.toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: /ABS DWV/ }))
  fireEvent.click(screen.getByRole('radio', { name: /Copper tube/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Copper tube/ }))
  const submit = 'Propose selected sizes and materials'
  start.mockResolvedValueOnce(jsonAnswer({ error: 'Name taken' }, 409))
  fireEvent.click(screen.getByRole('button', { name: submit }))
  await screen.findByText('Name taken')
  expect(screen.getByRole('radio', { name: /ABS DWV/ })).toBeChecked()
  fireEvent.change(screen.getByRole('textbox', { name: 'New proposal branch name' }), { target: { value: 'Revised' } })
  fireEvent.click(screen.getByRole('button', { name: submit }))
  await waitFor(() => expect(start).toHaveBeenNthCalledWith(4, {
    projectId: 'p', referenceId: 'ref',
    body: { agreementVersion: 'v1', name: 'Revised', floorPlans: true, reviewPipeSizesFromRun: { runId, groupIds: [size.id] },
      choosePipeMaterialsFromRun: { runId, groupIds: [abs.id, copper.id] } },
  }))
})

it('forgets the original offers when a new file version appears', async () => {
  mount('done', report, { ...report, summary: 'File revision two.', source: { ...report.source, id: 'v2' }, pipeMaterialReview: { materials: [none] } })
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  fireEvent.click(await screen.findByRole('radio', { name: /PVC DWV/ }, { timeout: 8000 }))
  fireEvent.click(screen.getByRole('button', { name: 'Propose chosen materials' }))
  await screen.findByText('File revision two.', {}, { timeout: 8000 })
  expect(screen.getByRole('radio', { name: /Copper tube/ })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Review pipe choices again' })).toBeNull()
  expect(screen.queryByRole('radio', { name: /PVC DWV/ })).toBeNull()
  expect(screen.getByRole('radio', { name: 'Keep linked' })).toBeChecked()
})
