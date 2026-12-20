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
const pvc = { id: '["pipe_material","plastic","plumbing_gas.pvc_dwv_sch40"]', material: 'Plastic', productId: 'plumbing_gas.pvc_dwv_sch40', product: 'PVC DWV, schedule 40',
  count: 3, ofMaterial: 4, planned: 0, chosen: false, examples: ['000000000000000000001A'] }
const abs = { ...pvc, id: '["pipe_material","plastic","plumbing_gas.abs_dwv_sch40"]', productId: 'plumbing_gas.abs_dwv_sch40', product: 'ABS DWV, schedule 40' }
const none = { ...pvc, id: '["pipe_material","","plumbing_gas.copper_type_l"]', material: null, productId: 'plumbing_gas.copper_type_l', product: 'Copper tube, type L', count: 1, ofMaterial: 1 }
const size = { id: '["Copper/L",12.7,15.875]', product: 'Copper tube, type L', nominalMm: 12.7, outsideMm: 15.875,
  minDrawnMm: 12.7, maxDrawnMm: 12.7, count: 2, planned: 0, reviewed: false, examples: [] }
const report = {
  source: { id: 'v1', label: 'Plumbing', disciplines: [] }, converted: 0, stayLinked: 7, levelsAdded: [], classes: [], notes: [],
  summary: 'Pipes remain linked.', pipeSizeReview: { total: 1, groups: [size] }, pipeMaterialReview: { total: 3, groups: [pvc, abs, none] },
}

it('bounds the material choices a report and a start request can carry', () => {
  expect(importReportSchema.parse(report)).toEqual(report)
  for (const groups of [[pvc, pvc], [{ ...pvc, count: 5 }], [{ ...pvc, planned: 4 }], [{ ...pvc, material: 'P'.repeat(121) }], [{ ...pvc, examples: ['a', 'b', 'c', 'd'] }]]) {
    expect(importReportSchema.safeParse({ ...report, pipeMaterialReview: { total: 3, groups } }).success).toBe(false)
  }
  const body = { agreementVersion: 'v1', name: 'Pipes', choosePipeMaterialsFromRun: { runId, groupIds: [pvc.id] } }
  expect(proposeStartBodySchema.parse(body)).toEqual(body)
  for (const groupIds of [[], [pvc.id, pvc.id], ['x'.repeat(513)], Array.from({ length: 33 }, (_, i) => String(i))]) {
    expect(proposeStartBodySchema.safeParse({ ...body, choosePipeMaterialsFromRun: { runId, groupIds } }).success).toBe(false)
  }
})

function mount(status: string, shown = report) {
  const local = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000' })
  const reference = { id: 'ref', label: 'Plumbing' }
  const start = jest.fn(async () => jsonAnswer({ runId, modelId: 'm', jobId: 'job' }))
  const host = { ...local, data: { ...local.data, ifcImport: {
    state: async () => jsonAnswer({ agreement: { version: 'v1', title: 'Reviewed terms', body: 'Test source',
      sha256: 'a'.repeat(64), acceptedAt: '2026-01-02T00:00:00Z' },
    reference: { ...reference, disciplines: [], contributor: null }, blocked: null, defaultName: 'Plumbing' }),
    start, progress: async () => jsonAnswer({ status, total: 0, landed: 0, branchId: status === 'done' ? 'b' : null, report: shown, error: null }),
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
    body: { agreementVersion: 'v1', name: 'Plumbing chosen', reviewPipeSizesFromRun: { runId, groupIds: [size.id] }, choosePipeMaterialsFromRun: { runId, groupIds: [pvc.id] } },
  }))
})

it('going back to Keep linked takes the choice out', async () => {
  const start = mount('done', { ...report, pipeSizeReview: undefined } as typeof report)
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  const section = await screen.findByRole('region', { name: 'Pipe material choices' }, { timeout: 8000 })
  const plastic = within(section).getByRole('radiogroup', { name: 'Pipes the file says are “Plastic”' })
  fireEvent.click(within(plastic).getByRole('radio', { name: 'PVC DWV, schedule 40 · fits 3 of 4' }))
  fireEvent.click(within(plastic).getByRole('radio', { name: 'Keep linked' }))
  expect(screen.getByRole('button', { name: 'Propose selected sizes' })).toBeDisabled()
  expect(start).toHaveBeenCalledTimes(1)
})

it('a cancelled run lists the products without a choice, and a word chosen earlier says what was planned', async () => {
  mount('cancelled', { ...report, pipeMaterialReview: { total: 3, groups: [{ ...pvc, chosen: true, planned: 2 }, abs, none] } })
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  const section = await screen.findByRole('region', { name: 'Pipe material choices' }, { timeout: 8000 })
  expect(within(section).queryAllByRole('radio')).toHaveLength(0)
  expect(within(section).getByText('Chosen for this proposal: PVC DWV, schedule 40. 2 of 4 planned.')).toBeVisible()
  expect(within(section).getByText('Copper tube, type L · fits 1 of 1')).toBeVisible()
})
