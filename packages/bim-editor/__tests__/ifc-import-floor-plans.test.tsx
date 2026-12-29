import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MutinyThemeProvider, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { importReportSchema, proposeStartBodySchema } from '../src/contracts/building-model/ifc-import/contract'
import { ImportReport, ProposeChangesDialog } from '../src/editor/ifc-import/ProposeChangesDialog'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'

/** Propose changes offers a floor plan for each floor: on unless the person unticks it, and the report names what was made. */
const report = { source: { id: 'v1', label: 'House', disciplines: [] }, converted: 3, stayLinked: 0, levelsAdded: ['Level 2'], classes: [], notes: [], summary: 'Converted 3 walls.' }

function mount() {
  const local = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000' })
  const reference = { id: 'ref', label: 'House' }
  const start = jest.fn(async (_input: { body: unknown }) => jsonAnswer({ runId: 'e17bf20c-ee6e-41d3-b33a-2ecf08518670', modelId: 'm', jobId: 'job' }))
  const host = { ...local, data: { ...local.data, ifcImport: {
    state: async () => jsonAnswer({ agreement: { version: 'v1', title: 'Terms', body: 'Test', sha256: 'a'.repeat(64), acceptedAt: '2026-01-02T00:00:00Z' },
      reference: { ...reference, disciplines: [], contributor: null }, blocked: null, defaultName: 'House' }),
    start, progress: async () => jsonAnswer({ status: 'converting', total: 0, landed: 0, branchId: null, report: null, error: null }), stop: async () => jsonAnswer({ ok: true }),
  } } }
  function Subject() {
    const container = useMutinyPortalContainer()
    return <PortalContainerProvider container={container}><EditorHostProvider host={host}><ProposeChangesDialog projectId="p" reference={reference} onClose={jest.fn()} /></EditorHostProvider></PortalContainerProvider>
  }
  render(<MutinyThemeProvider><Subject /></MutinyThemeProvider>)
  return start
}

it('is ticked at first and sent with the start', async () => {
  const start = mount()
  expect(await screen.findByRole('checkbox', { name: 'Make a floor plan for each floor' })).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: 'Open as my branch' }))
  await waitFor(() => expect(start.mock.calls[0]?.[0].body).toEqual({ agreementVersion: 'v1', name: 'House', floorPlans: true }))
})

it('sends what it always did once unticked', async () => {
  const start = mount()
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Make a floor plan for each floor' }))
  fireEvent.click(screen.getByRole('button', { name: 'Open as my branch' }))
  await waitFor(() => expect(start.mock.calls[0]?.[0].body).toEqual({ agreementVersion: 'v1', name: 'House' }))
})

it('names the plans it made, and an older report without them still reads', () => {
  const made = importReportSchema.parse({ ...report, floorPlans: ['Level 1 plan', 'Level 2 plan'] })
  const { rerender } = render(<ImportReport report={made} />)
  expect(screen.getByText('New floor plans: Level 1 plan, Level 2 plan.')).toBeVisible()
  rerender(<ImportReport report={importReportSchema.parse(report)} />)
  expect(screen.queryByText(/New floor plans/)).toBeNull()
  expect(proposeStartBodySchema.parse({ agreementVersion: 'v1', name: 'House' })).toEqual({ agreementVersion: 'v1', name: 'House' })
})
