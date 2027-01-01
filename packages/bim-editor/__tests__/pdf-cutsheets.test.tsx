// SPDX-License-Identifier: Apache-2.0
/** @jest-environment jsdom */
// @mutinybim-bare-kernel Document links must also work in hosts without discipline add-ons.
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  asElementId, contentDigestOf, DEFAULT_SETTINGS, executeCommand, pdfMarkupOf,
  type Command, type ModelState, type PdfMarkupSpec, type Revision,
} from '@permitzip/bim-kernel'
import type { PdfTabMemory } from '../src/editor/questions/CutsheetPage'
import { ModelStore } from '../src/editor/model-store'
import { PdfCutsheets, PdfFileReview } from '../src/editor/questions/PdfCutsheets'
import { checkCutsheet, cutsheetEdit, regionOf } from '../src/editor/questions/pdf-cutsheet'

const mockDestroy = jest.fn()
const mockGetPage = jest.fn(async () => ({
  getViewport: () => ({ width: 600, height: 800 }),
  render: () => ({ promise: Promise.resolve(), cancel: jest.fn() }),
}))
jest.mock('@permitzip/bim-editor/assets/pdf-worker', () => ({ PDF_WORKER_SRC: 'worker', PDF_DOCUMENT_OPTIONS: {} }))
jest.mock('react-pdf', () => ({ pdfjs: {
  GlobalWorkerOptions: {}, AnnotationMode: { DISABLE: 0 },
  getDocument: () => ({ promise: Promise.resolve({ numPages: 2, getPage: mockGetPage }), destroy: mockDestroy }),
} }))

const bytes = new TextEncoder().encode('%PDF-1.7 synthetic fixture')
function fixture(data = bytes) {
  const file = new File([data], 'Fixture.pdf')
  Object.defineProperty(file, 'arrayBuffer', { value: async () => data.buffer })
  return file
}

async function open(canEdit = true, read = jest.fn(async () => fixture()), fromFiles = false, allowed = true, memory: PdfTabMemory = {}, branchName = 'Review copy', useTab = false) {
  const store = new ModelStore()
  const id = asElementId('level')
  let model: ModelState = {
    modelId: 'fixture', revision: 0 as Revision, connections: [], settings: DEFAULT_SETTINGS,
    elements: { [id]: { id, kind: 'level', version: 1, authoredRev: {}, name: 'First floor', elevationMm: 0 } },
  }
  function apply(command: Command | null) {
    if (!command) throw new Error('No command')
    const result = executeCommand(model, command)
    if (!result.ok) throw new Error(result.error.message)
    model = { ...result.model, revision: (model.revision + 1) as Revision }
    store.publish(model, null)
    return null
  }
  const spec: PdfMarkupSpec = {
    note: 'Check clearance', elementIds: [id], style: 'rect',
    evidence: { assetRef: 'fixture', digest: await contentDigestOf(bytes, fromFiles ? 'sha384' : 'sha512'), reading: 'direct',
      locator: { kind: 'pdf_page', page: 2, region: { left: 0.1, top: 0.2, right: 0.4, bottom: 0.6 } } },
  }
  apply(cutsheetEdit(model, 'q1', spec))
  const files = { list: jest.fn(async () => [{ id: 'fixture', name: 'Fixture.pdf' }]), read,
    lookupPdf: jest.fn(async () => allowed ? { name: 'Fixture.pdf', audience: 'editors' as const } : null), uploadPdf: jest.fn(async () => 'uploaded') }
  const submit = jest.fn(apply)
  const props = { store, projectId: 'model', canEdit, submit, files, close: jest.fn(), onOpenFile: jest.fn() }
  const onName = jest.fn()
  const view = render(fromFiles ? <PdfFileReview fileId="fixture" branchName={branchName} memory={memory} onName={onName} {...props} /> : <PdfCutsheets ids={[id]} {...props} onOpenFile={useTab ? props.onOpenFile : undefined} />)
  const link = fromFiles ? await screen.findByRole('region', { name: 'PDF review' }) : await screen.findByRole('button', { name: /Fixture.pdf Page 2/ })
  return { ...view, ...props, onName, read, link, apply, spec, current: () => model }
}

test('a linked PDF opens at its page, live edits refresh without another download, and an old draft cannot overwrite them', async () => {
  const { link, current, apply, spec, read, submit, unmount } = await open()
  fireEvent.click(link)
  const overlay = await screen.findByLabelText('PDF markup regions')
  expect(mockGetPage).toHaveBeenCalledWith(2)
  expect(overlay.querySelector('rect')).toHaveAttribute('x', '10%')
  fireEvent.click(screen.getByRole('button', { name: /rect .* Check clearance/ }))
  fireEvent.change(screen.getByLabelText('Edit markup'), { target: { value: 'Local draft' } })
  const old = pdfMarkupOf(current().elements.q1)!
  act(() => { apply(cutsheetEdit(current(), 'q1', { ...spec, style: 'arrow', note: 'From another editor' }, old)) })
  expect(overlay.querySelector('line')).toBeInTheDocument()
  expect(read).toHaveBeenCalledTimes(1)
  expect(screen.getByText(/This markup changed/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  expect(() => cutsheetEdit(current(), 'q1', spec, old)).toThrow('This markup changed')
  fireEvent.click(screen.getByRole('button', { name: /arrow .* From another editor/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  const confirm = await screen.findByRole('button', { name: 'Delete markup' })
  await act(async () => { fireEvent.click(confirm) })
  expect(submit).toHaveBeenCalledTimes(1)
  expect(current().elements.q1).toBeUndefined()
  expect(overlay.querySelector('line')).toBeNull()
  unmount()
  expect(mockDestroy).toHaveBeenCalled()
})

test('upload reads the committed copy back before linking a dragged region and note in one edit', async () => {
  const { files, current, submit } = await open()
  fireEvent.change(screen.getByLabelText(/Upload to all branches/), { target: { files: [fixture()] } })
  const overlay = await screen.findByLabelText('PDF markup regions')
  expect(files.read).toHaveBeenCalledWith('model', 'uploaded', expect.any(AbortSignal))
  overlay.setPointerCapture = jest.fn()
  overlay.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100)
  const pointer = (type: string, clientX: number, clientY: number) => {
    const event = new MouseEvent(type, { bubbles: true, clientX, clientY })
    Object.defineProperty(event, 'pointerId', { value: 7 })
    fireEvent(overlay, event)
  }
  pointer('pointerdown', 160, 90)
  pointer('pointerup', 40, 30)
  pointer('lostpointercapture', 40, 30)
  fireEvent.change(screen.getByLabelText('New markup'), { target: { value: 'Check size' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Link markup' })) })
  expect(submit).toHaveBeenCalledTimes(1)
  const mark = Object.values(current().elements).map(pdfMarkupOf).find(item => item?.note === 'Check size')
  expect(mark).toMatchObject({ elementIds: ['level'], evidence: { assetRef: 'uploaded', locator: {
    page: 1, region: { left: 0.2, top: 0.3, right: 0.8, bottom: 0.9 },
  } } })
})

test('changed bytes do not render a pinned overlay and viewers cannot upload or edit', async () => {
  const { link } = await open(false, jest.fn(async () => fixture(new TextEncoder().encode('%PDF-1.7 changed'))))
  fireEvent.click(link)
  expect(await screen.findByRole('alert')).toHaveTextContent('The file changed')
  expect(screen.queryByLabelText('PDF markup regions')).toBeNull()
  expect(screen.queryByLabelText(/Upload to all branches/)).toBeNull()
  expect(screen.queryByText('Link markup')).toBeNull()
})

test('loss of read permission leaves no preview', async () => {
  const { link } = await open(false, jest.fn(async () => { throw new Error('File access denied') }))
  fireEvent.click(link)
  expect(await screen.findByRole('alert')).toHaveTextContent('File access denied')
  expect(screen.queryByLabelText('PDF markup regions')).toBeNull()
})

test('rejects empty or unrelated files and zero-area gestures', async () => {
  await expect(checkCutsheet(new Blob())).rejects.toThrow('32 MiB')
  await expect(checkCutsheet(fixture(new Uint8Array([1, 2])))).rejects.toThrow('PDF document')
  expect(regionOf({ x: 0, y: 0 }, { x: 0, y: 1 })).toBeNull()
})

test('Files opens without selection and edits the script pin without relinking or repinning it', async () => {
  const { files, submit, current, spec } = await open(true, undefined, true)
  await screen.findByLabelText('PDF markup regions')
  expect(files.lookupPdf).toHaveBeenCalledWith('model', 'fixture', expect.any(AbortSignal))
  expect(files.list).not.toHaveBeenCalled()
  expect(screen.getByText(/Review copy · Files/)).toBeVisible()
  expect(screen.getByText(/restricted to owner/)).toBeVisible()
  fireEvent.change(screen.getByLabelText(/Marked pages/), { target: { value: '2' } })
  fireEvent.click(await screen.findByRole('button', { name: /rect .* Check clearance/ }))
  fireEvent.change(await screen.findByLabelText('Edit markup'), { target: { value: 'Check sill' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  expect(submit).toHaveBeenCalledTimes(1)
  expect(pdfMarkupOf(current().elements.q1)).toMatchObject({ ...spec, note: 'Check sill' })
  expect(files.read).toHaveBeenCalledTimes(1)
})

test('Files links new marks to a chosen level or an exact element id, never a fabricated subject', async () => {
  const { submit, current } = await open(true, undefined, true)
  await screen.findByLabelText('PDF markup regions')
  for (const note of ['Level note', 'By id']) {
    fireEvent.click(screen.getByRole('button', { name: 'Mark whole page' }))
    fireEvent.change(screen.getByLabelText('New markup'), { target: { value: note } })
    const save = screen.getByRole('button', { name: 'Link markup' })
    expect(save).toBeDisabled()
    if (note === 'By id') fireEvent.click(screen.getByRole('button', { name: 'Use element ID' }))
    fireEvent.change(screen.getByLabelText(/Link to (level|element ID)/), { target: { value: 'level' } })
    fireEvent.click(save)
    expect(Object.values(current().elements).map(pdfMarkupOf).find(item => item?.note === note)).toMatchObject({
      elementIds: ['level'], evidence: { assetRef: 'fixture', locator: { page: 1 } },
    })
  }
  expect(submit).toHaveBeenCalledTimes(2)
})

test('Files hides marks on changed bytes and offers no edits to viewers', async () => {
  const { submit } = await open(false, jest.fn(async () => fixture(new TextEncoder().encode('%PDF-1.7 changed'))), true)
  await screen.findByLabelText('PDF markup regions')
  expect(screen.queryByLabelText(/Marked pages/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await screen.findByLabelText('PDF markup regions')
  expect(screen.queryByText('Check clearance')).toBeNull()
  expect(screen.queryByLabelText('New markup')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

test('a hidden upload exposes no title, mark or bytes from the file link', async () => {
  const { read, onName } = await open(false, undefined, true, false)
  expect(onName).not.toHaveBeenCalled()
  expect(await screen.findByRole('alert')).toHaveTextContent('unavailable')
  expect(read).not.toHaveBeenCalled()
  expect(screen.queryByText('Fixture.pdf')).toBeNull()
  expect(screen.queryByText('Check clearance')).toBeNull()
})

test('Files reviews inline, navigates without another download and keeps canvas keys out of notes', async () => {
  const memory = { page: 2 }
  const { read, submit, onName, close } = await open(true, undefined, true, true, memory)
  await screen.findByLabelText('PDF markup regions')
  expect(onName).toHaveBeenCalledWith('Fixture.pdf')
  expect(screen.queryByRole('dialog')).toBeNull()
  const number = screen.getByLabelText('Page number')
  expect(number).toHaveValue('2')
  fireEvent.change(number, { target: { value: '3' } })
  fireEvent.keyDown(number, { key: 'Enter' })
  expect(number).toHaveValue('2')
  fireEvent.change(number, { target: { value: '1' } })
  fireEvent.keyDown(number, { key: 'Enter' })
  await screen.findByLabelText('PDF markup regions')
  expect(memory.page).toBe(1)
  fireEvent.keyDown(screen.getByLabelText('New markup'), { key: 'PageDown' })
  expect(memory.page).toBe(1)
  fireEvent.keyDown(screen.getByLabelText('PDF canvas'), { key: 'PageDown' })
  await screen.findByLabelText('PDF markup regions')
  expect(memory.page).toBe(2)
  expect(read).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Close PDF review' }))
  expect(close).toHaveBeenCalledTimes(1)
  expect(submit).not.toHaveBeenCalled()
})

test('sheet controls fit a portrait page, preserve zoom and never draw during a pan', async () => {
  const bounds = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 832, 632))
  try {
    const memory = { zoom: 2 }
    const { submit } = await open(true, undefined, true, true, memory)
    const overlay = await screen.findByLabelText('PDF markup regions')
    const viewer = screen.getByLabelText('PDF canvas')
    viewer.setPointerCapture = jest.fn()
    const paper = screen.getByLabelText('PDF page 1').parentElement!
    expect(paper.style.width).toBe('900px')
    fireEvent.click(screen.getByRole('button', { name: 'Fit page' }))
    expect(paper.style.width).toBe('450px')
    fireEvent.click(screen.getByRole('button', { name: 'Fit width' }))
    expect(paper.style.width).toBe('800px')
    fireEvent.keyDown(viewer, { key: '+' })
    await waitFor(() => expect(memory.zoom).toBeCloseTo(800 * 1.25 / 450))
    expect(screen.getByRole('button', { name: 'Pan' })).toHaveAttribute('aria-pressed', 'true')
    for (const [type, clientX] of [['pointerdown', 100], ['pointermove', 150], ['pointerup', 150]] as const) {
      const event = new MouseEvent(type, { bubbles: true, clientX, clientY: clientX })
      Object.defineProperty(event, 'pointerId', { value: 3 })
      fireEvent(overlay, event)
    }
    expect(paper.style.transform).toContain('translate(50px, 50px)')
    expect(overlay.querySelector('rect')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Box' }))
    expect(screen.getByRole('button', { name: 'Box' })).toHaveAttribute('aria-pressed', 'true')
    expect(submit).not.toHaveBeenCalled()
  } finally {
    bounds.mockRestore()
  }
})

test('selection preview opens the verified page in a tab', async () => {
  const { link, close, onOpenFile, spec, read } = await open(true, undefined, false, true, {}, 'Review copy', true)
  fireEvent.click(link)
  expect(read).not.toHaveBeenCalled()
  expect(onOpenFile).toHaveBeenCalledWith('fixture', 2, spec.evidence.digest)
  expect(close).toHaveBeenCalledTimes(1)
})

test('a new PDF markup keeps its page, element ID and region across tab switches, then clears on save', async () => {
  const memory: PdfTabMemory = {}
  const first = await open(true, undefined, true, true, memory)
  await screen.findByLabelText('PDF markup regions')
  fireEvent.click(screen.getByRole('button', { name: 'Use element ID' }))
  fireEvent.change(screen.getByLabelText('Link to element ID'), { target: { value: 'level' } })
  fireEvent.click(screen.getByRole('button', { name: 'Mark whole page' }))
  fireEvent.change(screen.getByLabelText('New markup'), { target: { value: 'Check plenum' } })
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(await screen.findByLabelText('New markup')).toHaveValue('')
  fireEvent.change(screen.getByLabelText('New markup'), { target: { value: 'Second page' } })
  expect(first.submit).not.toHaveBeenCalled()
  first.unmount()

  const second = await open(true, undefined, true, true, memory)
  expect(await screen.findByLabelText('New markup')).toHaveValue('Second page')
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
  expect(await screen.findByLabelText('New markup')).toHaveValue('Check plenum')
  expect(screen.getByLabelText('Link to element ID')).toHaveValue('level')
  fireEvent.click(screen.getByRole('button', { name: 'Link markup' }))
  expect(second.submit).toHaveBeenCalledTimes(1)
  expect(memory.drafts).toBeUndefined()
  expect(Object.values(second.current().elements).map(pdfMarkupOf).find(m => m?.note === 'Check plenum')).toMatchObject({
    elementIds: ['level'], style: 'rect', evidence: { locator: { page: 1, region: { left: 0, top: 0, right: 1, bottom: 1 } } },
  })
})

test('existing question edits never persist as new notes or overwrite a previous new note', async () => {
  const memory: PdfTabMemory = { page: 2 }
  const first = await open(true, undefined, true, true, memory)
  fireEvent.change(await screen.findByLabelText('New markup'), { target: { value: 'New note' } })
  fireEvent.click(screen.getByRole('button', { name: /rect .* Check clearance/ }))
  fireEvent.change(screen.getByLabelText('Edit markup'), { target: { value: 'Unsaved edit' } })
  first.unmount()
  const second = await open(true, undefined, true, true, memory)
  expect(await screen.findByLabelText('New markup')).toHaveValue('New note')
  expect(screen.queryByLabelText('Edit markup')).toBeNull()
  expect(second.submit).not.toHaveBeenCalled()
})

test.each(['branch', 'bytes', 'view only', 'denied'])('drops pending notes on a change of %s', async change => {
  const memory: PdfTabMemory = {}
  const first = await open(true, undefined, true, true, memory)
  fireEvent.change(await screen.findByLabelText('New markup'), { target: { value: 'Private note' } })
  expect(memory.drafts?.pages.size).toBe(1)
  first.unmount()
  const changed = jest.fn(async () => fixture(new TextEncoder().encode('%PDF-1.7 revised')))
  const next = await open(change !== 'view only', change === 'bytes' ? changed : undefined, true, change !== 'denied',
    memory, change === 'branch' ? 'Different branch' : 'Review copy')
  if (change === 'denied') await screen.findByRole('alert')
  else await screen.findByLabelText('PDF markup regions')
  expect(screen.queryByDisplayValue('Private note')).toBeNull()
  expect(memory.drafts).toBeUndefined()
  expect(next.submit).not.toHaveBeenCalled()
})
