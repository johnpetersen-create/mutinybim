import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MutinyThemeProvider, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { importReportSchema, proposeStartBodySchema } from '../src/contracts/building-model/ifc-import/contract'
import { ProposeChangesDialog } from '../src/editor/ifc-import/ProposeChangesDialog'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'

const runId = 'e17bf20c-ee6e-41d3-b33a-2ecf08518670'
const group = {
  id: '["PVC/40",50,60.3]', product: 'PVC Schedule 40', nominalMm: 50, outsideMm: 60.3,
  minDrawnMm: 49.8, maxDrawnMm: 50, count: 4, planned: 0, reviewed: false, examples: ['000000000000000000001A'],
}
const report = {
  source: { id: 'v1', label: 'Water', disciplines: [] }, converted: 0, stayLinked: 9,
  levelsAdded: [], classes: [], summary: 'Pipes remain linked.',
  notes: ['Levels matched', 'Wall A', 'Wall B', 'Wall C', 'Wall D', 'Beam E stays linked because its section has cuts.'],
  pipeSizeReview: { total: 5, groups: [
    group,
    { ...group, product: 'Steel', id: 'steel', count: 2 },
    { ...group, product: 'Copper', id: 'copper', count: 3, reviewed: true },
  ] },
}

it('bounds pipe size evidence and keeps the exact keys of one completed run', () => {
  const body = { agreementVersion: 'v1', name: 'Pipes', reviewPipeSizesFromRun: { runId, groupIds: [group.id] } }
  expect(proposeStartBodySchema.parse(body)).toEqual(body)
  for (const groupIds of [[], [group.id, group.id], ['x'.repeat(513)], Array.from({ length: 33 }, (_, i) => String(i))]) {
    expect(proposeStartBodySchema.safeParse({ ...body, reviewPipeSizesFromRun: { runId, groupIds } }).success).toBe(false)
  }
  expect(importReportSchema.parse(report)).toEqual(report)
  for (const groups of [[group, group], [{ ...group, examples: ['a', 'b', 'c', 'd'] }], [{ ...group, maxDrawnMm: 70 }]]) {
    expect(importReportSchema.safeParse({ ...report, pipeSizeReview: { total: 5, groups } }).success).toBe(false)
  }
})

it.each(['done', 'failed', 'cancelled'])('limits size retries to an explicit selection after a %s proposal', async status => {
  const local = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000' })
  const reference = { id: 'ref', label: 'Water' }
  const start = jest.fn(async () => jsonAnswer({ runId, modelId: 'm', jobId: 'job' }))
  const host = { ...local, data: { ...local.data, ifcImport: {
    state: async () => jsonAnswer({ agreement: { version: 'v1', title: 'Reviewed terms', body: 'Test source',
      sha256: 'a'.repeat(64), acceptedAt: '2026-01-02T00:00:00Z' },
    reference: { ...reference, disciplines: [], contributor: null }, blocked: null, defaultName: 'Water' }),
    start, progress: async () => jsonAnswer({ status, total: 0, landed: 0, branchId: status === 'done' ? 'b' : null, report, error: null }),
    stop: async () => jsonAnswer({ ok: true }),
  } } }
  function Subject() {
    const container = useMutinyPortalContainer()
    return <PortalContainerProvider container={container}><EditorHostProvider host={host}>
      <ProposeChangesDialog projectId="p" reference={reference} onClose={jest.fn()} />
    </EditorHostProvider></PortalContainerProvider>
  }
  render(<MutinyThemeProvider><Subject /></MutinyThemeProvider>)
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  await screen.findByRole('region', { name: 'Pipe size review' }, { timeout: 8000 })
  expect(start).toHaveBeenNthCalledWith(1, { projectId: 'p', referenceId: 'ref', body: { agreementVersion: 'v1', name: 'Water', floorPlans: true } })
  expect(screen.getAllByText(/Radius increases by 5.15–5.25 mm/)).toHaveLength(3)
  expect(screen.getByText('Showing 3 of 5 groups.')).toBeVisible()
  expect(screen.getByText('Selected for this proposal. 0 of 3 planned.')).toBeVisible()
  if (status === 'cancelled') {
    expect(screen.queryByRole('checkbox')).toBeNull()
    return
  }
  const submit = screen.getByRole('button', { name: 'Propose selected sizes' })
  expect(submit).toBeDisabled()
  expect(screen.getAllByRole('checkbox')).toHaveLength(2)
  const option = screen.getByRole('checkbox', { name: /PVC Schedule 40.*50 mm nominal.*4 pipes/ })
  expect(option).not.toBeChecked()
  fireEvent.click(option)
  // Size review remains usable alongside warnings for other imported classes.
  expect(screen.getByText(/Beam E stays linked/)).not.toBeVisible()
  fireEvent.click(screen.getByText('1 more import note'))
  expect(screen.getByText(/Beam E stays linked/)).toBeVisible()
  expect(option).toBeChecked()
  expect(submit).toBeEnabled()
  expect(start).toHaveBeenCalledTimes(1)
  const name = screen.getByRole('textbox', { name: 'New proposal branch name' })
  fireEvent.change(name, { target: { value: 'Water' } })
  expect(submit).toBeDisabled()
  fireEvent.change(name, { target: { value: 'Water resize' } })
  fireEvent.click(submit)
  await waitFor(() => expect(start).toHaveBeenNthCalledWith(2, {
    projectId: 'p', referenceId: 'ref',
    body: { agreementVersion: 'v1', name: 'Water resize', floorPlans: true, reviewPipeSizesFromRun: { runId, groupIds: [group.id] } },
  }))
})
