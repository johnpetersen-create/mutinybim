/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { PDFDocument } from 'pdf-lib'
import { asRevision, DEFAULT_SETTINGS, type ElementId, type ModelState, type Sheet } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { DrawingSetRequests } from '../src/editor/views-sheets/DrawingSetRequests'
import { printBrowserSetPdf } from '../src/editor/views-sheets/print-sheet'

const sheet = (number: string): Sheet => ({
  id: ('sheet-' + number) as ElementId, kind: 'sheet', number, title: 'Plan ' + number,
  version: 1, authoredRev: {}, viewIds: [],
  ...(number === 'E4' ? { props: { titleBlock: 'ansi_b_mutinybim' as const } } : {}),
})
const sheets = ['E4', 'E2', 'E1', 'E3'].map(sheet)
const model: ModelState = {
  modelId: 'example', revision: asRevision(7), elements: Object.fromEntries(sheets.map(s => [s.id, s])),
  connections: [], settings: DEFAULT_SETTINGS,
}
const title = { projectName: 'Example', projectNumber: '1', firmName: 'Example' }
const inputs = { title, backgrounds: async () => ({}), images: null }
const download = jest.fn((_file: Blob) => 'blob:download')
const originalFetch = globalThis.fetch

beforeEach(() => {
  download.mockClear()
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: download })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() })
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  globalThis.fetch = jest.fn().mockRejectedValue(new Error('Unexpected network request'))
})
afterEach(() => {
  globalThis.fetch = originalFetch
  jest.restoreAllMocks()
})

it('waits for save and downloads only the picked pages in set order at actual paper sizes', async () => {
  const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  const host = { ...local, capabilities: { ...local.capabilities, browserPrintSets: true } }
  const onDone = jest.fn()
  let saved = false
  const backgrounds = jest.fn(async (_model: ModelState, _sheet: Sheet) => ({}))
  render(<MutinyThemeProvider colorScheme="dark"><EditorHostProvider host={host}>
    <DrawingSetRequests request={{ kind: 'print_set' }} onDone={onDone} onRequest={jest.fn()}
      modelId={model.modelId} model={model} sheets={sheets} projectId="example"
      canEdit={false} blockedReason="Read only" submit={jest.fn()}
      browserPrintInputs={{ ...inputs, backgrounds }} readSavedExportModel={() => saved ? model : null}
      save={{ pending: 1, waitForSaved: async () => { saved = true; return true } }} />
  </EditorHostProvider></MutinyThemeProvider>)
  const picker = within(await screen.findByTestId('set-sheet-picker', {}, { timeout: 10000 }))
  expect(screen.getByText(/browser’s downloads/)).toBeVisible()
  expect(screen.queryByText(/receipt shows/)).toBeNull()
  fireEvent.click(picker.getByRole('checkbox', { name: /E2 Plan/ }))
  fireEvent.click(screen.getByTestId('print-set-confirm'))
  await waitFor(() => expect(download).toHaveBeenCalledTimes(1), { timeout: 10000 })
  expect(onDone).toHaveBeenCalledTimes(1)
  expect(backgrounds.mock.calls.map(([, s]) => s.number)).toEqual(['E1', 'E3', 'E4'])
  const reader = new FileReader()
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(download.mock.calls[0]![0])
  })
  const pdf = await PDFDocument.load(new Uint8Array(bytes))
  expect(pdf.getPages().map(p => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([[2592, 1728], [2592, 1728], [1224, 792]])
  expect(pdf.getKeywords()).toContain('sheets:E1,E3,E4')
  expect(pdf.getKeywords()).not.toContain('snapshot-sha256')
})

it('does not download a partial set when data is missing or the active revision changes', async () => {
  const source = { ...inputs, readSaved: () => model }
  await expect(printBrowserSetPdf({ ...source, readSaved: () => null }, ['sheet-E1'])).rejects.toThrow('full model')
  await expect(printBrowserSetPdf(source, ['sheet-E1', 'gone'])).rejects.toThrow('no longer available')
  await expect(printBrowserSetPdf({ ...source, backgrounds: async () => { throw new Error('Linked plan missing') } }, ['sheet-E1'])).rejects.toThrow('Linked plan missing')
  const readSaved = jest.fn(() => null as ModelState | null).mockReturnValueOnce(model)
  await expect(printBrowserSetPdf({ ...source, readSaved }, ['sheet-E1'])).rejects.toThrow('changed')
  expect(download).not.toHaveBeenCalled()
})
