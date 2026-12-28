import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MutinyThemeProvider, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { ProposeChangesDialog } from '../src/editor/ifc-import/ProposeChangesDialog'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'

/** Propose changes can say what a linked model would convert, and why the rest would stay linked, before a branch is made. */
const runId = 'e17bf20c-ee6e-41d3-b33a-2ecf08518670'
const report = {
  source: { id: 'v1', label: 'Shell', disciplines: [] }, converted: 14, stayLinked: 3, levelsAdded: ['Roof'],
  classes: [
    { classId: 'arch.wall', label: 'Walls', converted: 12, linked: [] },
    { classId: 'arch.door', label: 'Doors', converted: 2, linked: [{ reason: 'the model refused the conversion', count: 1 }] },
    { classId: null, label: 'Curtain walls', converted: 0, linked: [{ reason: 'no class takes it', count: 2 }] },
  ],
  notes: ['The file places Level 1 lower than it says.'], summary: 'Converted 12 walls and 2 doors.',
}
const running = { status: 'converting', total: 0, landed: 0, branchId: null, report: null, error: null }
const finished = { ...running, status: 'done', report }

function mount({ progress = finished as object, acceptedAt = '2026-01-02T00:00:00Z' as string | null, canPreview = true, answer = async () => jsonAnswer({ runId, modelId: 'm', jobId: 'job' }) } = {}) {
  const local = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000' })
  const reference = { id: 'ref', label: 'Shell' }
  const preview = jest.fn(answer)
  const start = jest.fn(async () => jsonAnswer({ runId, modelId: 'm', jobId: 'job' }))
  const stop = jest.fn(async () => jsonAnswer({ ok: true }))
  const host = { ...local, data: { ...local.data, ifcImport: {
    state: async () => jsonAnswer({ agreement: { version: 'v1', title: 'Reviewed terms', body: 'Test source', sha256: 'a'.repeat(64), acceptedAt },
      reference: { ...reference, disciplines: [], contributor: null }, blocked: null, defaultName: 'Shell' }),
    start, stop, progress: async () => jsonAnswer(progress), ...(canPreview ? { preview } : {}),
  } } }
  function Subject() {
    const container = useMutinyPortalContainer()
    return <PortalContainerProvider container={container}><EditorHostProvider host={host}>
      <ProposeChangesDialog projectId="p" reference={reference} onClose={jest.fn()} />
    </EditorHostProvider></PortalContainerProvider>
  }
  const view = render(<MutinyThemeProvider><Subject /></MutinyThemeProvider>)
  return { preview, start, stop, unmount: view.unmount }
}

const previewButton = () => screen.findByRole('button', { name: 'Preview what converts' })
const openButton = () => screen.getByRole('button', { name: 'Open as my branch' })

it('shows the counts by kind and the reasons, and starts nothing', async () => {
  const { preview, start } = mount()
  fireEvent.click(await previewButton())
  expect(openButton()).toBeDisabled()
  const shown = await screen.findByRole('region', { name: 'Preview of what converts' }, { timeout: 8000 })
  expect(within(shown).getByText('14 of 17 items would become editable.')).toBeVisible()
  expect(within(shown).getAllByRole('listitem').slice(0, 3).map((li) => li.textContent)).toEqual([
    'Walls: 12 would convert.',
    'Doors: 2 would convert; 1 would stay linked because the model refused the conversion.',
    'Curtain walls: 2 would stay linked because no class takes it.',
  ])
  expect(within(shown).getByText('New levels: Roof.')).toBeVisible()
  expect(within(shown).getByText(report.notes[0]!)).toBeVisible()
  expect(within(shown).getByText(/No branch was made/)).toBeVisible()
  expect(preview).toHaveBeenCalledWith({ projectId: 'p', referenceId: 'ref', body: { agreementVersion: 'v1' } })
  expect(start).not.toHaveBeenCalled()
  expect(openButton()).toBeEnabled()
})

it('waits for the terms, and is not offered by a host that cannot preview', async () => {
  const { unmount } = mount({ acceptedAt: null })
  expect(await previewButton()).toBeDisabled()
  fireEvent.click(screen.getByRole('checkbox', { name: 'I accept these terms' }))
  expect(await previewButton()).toBeEnabled()
  unmount()
  mount({ canPreview: false })
  await screen.findByRole('button', { name: 'Open as my branch' })
  expect(screen.queryByRole('button', { name: 'Preview what converts' })).toBeNull()
})

it('stops on the host when the person stops it or leaves the dialog', async () => {
  const { stop, unmount } = mount({ progress: running })
  fireEvent.click(await previewButton())
  await act(async () => undefined)
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  await waitFor(() => expect(stop).toHaveBeenCalledTimes(1))
  expect(stop).toHaveBeenCalledWith({ projectId: 'p', referenceId: 'ref', runId })
  expect(openButton()).toBeEnabled()
  fireEvent.click(await previewButton())
  await act(async () => undefined)
  unmount()
  await waitFor(() => expect(stop).toHaveBeenCalledTimes(2))
})

it('stops a preview the host had not answered for when the person left', async () => {
  let release!: () => void
  const { stop, unmount } = mount({ answer: () => new Promise((resolve) => { release = () => resolve(jsonAnswer({ runId, modelId: 'm', jobId: 'job' })) }) })
  fireEvent.click(await previewButton())
  unmount()
  expect(stop).not.toHaveBeenCalled()
  release()
  await waitFor(() => expect(stop).toHaveBeenCalledTimes(1))
})

it('says why there is no preview, or that nothing would convert', async () => {
  const { unmount } = mount({ answer: async () => jsonAnswer({ error: 'Another proposal is still converting.' }, 409) })
  fireEvent.click(await previewButton())
  expect(await screen.findByText('Another proposal is still converting.')).toBeVisible()
  expect(openButton()).toBeEnabled()
  unmount()
  mount({ progress: { ...finished, report: { ...report, converted: 0, classes: report.classes.slice(2), stayLinked: 2 } } })
  fireEvent.click(await previewButton())
  expect(await screen.findByText('Nothing in this linked model would convert.', {}, { timeout: 8000 })).toBeVisible()
  expect(screen.queryByText(/Some pipes/)).toBeNull()
})

it('points to the proposal report when every pipe needs a choice before a branch can be made', async () => {
  const pipes = {
    ...report, converted: 0, stayLinked: 1, levelsAdded: [], notes: [], summary: 'One pipe stays linked.',
    classes: [{ classId: 'pipe', label: 'Pipe', converted: 0, linked: [{ reason: 'choose a size', count: 1 }] }],
    pipeSizeReview: { total: 1, groups: [{
      id: 'half', product: 'Copper', nominalMm: 12.7, outsideMm: 15.875, minDrawnMm: 12.7, maxDrawnMm: 12.7,
      count: 1, planned: 0, reviewed: false, examples: [],
    }] },
  }
  const { start } = mount({ progress: { ...finished, report: pipes } })
  fireEvent.click(await previewButton())
  const shown = await screen.findByRole('region', { name: 'Preview of what converts' }, { timeout: 8000 })
  expect(within(shown).getByText(/Select “Open as my branch” to choose in the report, even if no branch is created/)).toBeVisible()
  expect(openButton()).toBeEnabled()
  expect(start).not.toHaveBeenCalled()
})
