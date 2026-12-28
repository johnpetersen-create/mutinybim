/** @jest-environment jsdom
 * @mutinybim-bare-kernel
 */
import { createHash, webcrypto } from 'node:crypto'
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type ModelState } from '@permitzip/bim-kernel'
import { printSheetPdf, scenePdfBytes } from '../src/editor/views-sheets/print-sheet'
import type { PdfMetadata } from '@permitzip/bim-sheets/pdf-core'

const mockRender = jest.fn<Promise<{ bytes: Uint8Array }>, [unknown, Omit<PdfMetadata, 'snapshotSha256'> & { snapshotSha256?: string }]>()

jest.mock('@permitzip/bim-sheets/pdf-core', () => ({
  renderSheetPdfWith: (scene: unknown, meta: Omit<PdfMetadata, 'snapshotSha256'> & { snapshotSha256?: string }) => mockRender(scene, meta),
  fetchNoteFonts: () => null,
  modelPrintOptions: () => ({}),
}))

const title = { projectName: 'Synthetic', projectNumber: '1', firmName: 'Example' }
const bytes = Uint8Array.from([37, 80, 68, 70])
const scene = { paper: { x: 300, y: 200 }, revision: 1, primitives: [], details: [], tags: [], dimensions: [], schedule: [] }

function model(): ModelState {
  const empty: ModelState = { modelId: 'print-receipt', revision: asRevision(1), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const result = withUpgradePolicy(() => true, () => executeCommand(empty, { type: 'create_sheet', sheetId: 'sheet', number: 'A-101', name: 'Original' }))
  if (!result.ok) throw new Error(result.error.message)
  return result.model
}

beforeEach(() => {
  jest.useFakeTimers()
  Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, value: webcrypto.subtle })
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: jest.fn(() => 'blob:test') })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() })
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  mockRender.mockReset().mockResolvedValue({ bytes })
})
afterEach(() => {
  jest.runOnlyPendingTimers()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

it('does not claim an archived snapshot for different browser models at the same revision', async () => {
  const original = model()
  const sheet = original.elements.sheet
  if (sheet?.kind !== 'sheet') throw new Error('missing sheet')
  const edited: ModelState = { ...original, elements: { ...original.elements, sheet: { ...sheet, title: 'Changed' } } }
  const a = await printSheetPdf(original, 'sheet', title)
  const b = await printSheetPdf(edited, 'sheet', title)
  expect(mockRender.mock.calls.map(([, meta]) => Object.hasOwn(meta, 'snapshotSha256'))).toEqual([false, false])
  expect(original.elements.sheet).not.toEqual(edited.elements.sheet)
  expect(a.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
  expect(b.sha256).toBe(a.sha256) // renderer double returns the same bytes
  expect(a.fileName).toBe('A-101-rev1.pdf')
})

it('does not present a preview scene as a hashed model snapshot', async () => {
  await scenePdfBytes(scene, 'Preview', undefined)
  expect(mockRender.mock.calls[0]?.[1]).not.toHaveProperty('snapshotSha256')
})
