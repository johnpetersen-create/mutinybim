/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { asElementId, type Sheet, type TitleBlockRow } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { PrintDialog, SheetDialog } from '../src/editor/views-sheets/ViewsSheetsDialogs'
import { createStarterGraphicTitleBlock } from '../src/editor/views-sheets/TitleBlockGraphicDialog'

const isoOptions = [
  'ISO A0, 1189 × 841 mm',
  'ISO A1, 841 × 594 mm',
  'ISO A2, 594 × 420 mm',
  'ISO A3, 420 × 297 mm',
  'ISO A4, 297 × 210 mm',
] as const

const sheet: Sheet = {
  kind: 'sheet', id: asElementId('a-201'), number: 'A-201', title: 'Plans', version: 1, authoredRev: {}, viewIds: [],
  props: { titleBlock: 'iso_a1_mutinybim' },
}

beforeAll(() => {
  // Radix measures the guide checkbox in browsers. JSDOM has no layout observer.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  if (!HTMLElement.prototype.hasPointerCapture) HTMLElement.prototype.hasPointerCapture = () => false
  if (!HTMLElement.prototype.setPointerCapture) HTMLElement.prototype.setPointerCapture = () => undefined
  if (!HTMLElement.prototype.releasePointerCapture) HTMLElement.prototype.releasePointerCapture = () => undefined
  if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => undefined
})

function show(node: React.ReactNode, scheme: 'light' | 'dark') {
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  return render(<MutinyThemeProvider colorScheme={scheme}><EditorHostProvider host={host}>{node}</EditorHostProvider></MutinyThemeProvider>)
}

async function openTitleBlocks() {
  const control = screen.getByLabelText('Title block')
  await waitFor(() => expect(control).toBeEnabled())
  fireEvent.pointerDown(control, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  fireEvent.pointerUp(control, { button: 0, pointerType: 'mouse' })
  fireEvent.click(control)
  return control
}

function pick(label: string) {
  const option = screen.getByRole('option', { name: label })
  fireEvent.pointerUp(option, { button: 0, pointerType: 'mouse' })
  fireEvent.click(option)
}

it('lists all five exact landscape dimensions and preserves the US choices on a new sheet', async () => {
  const save = jest.fn(() => null)
  show(<SheetDialog sheet={null} suggestedNumber="A-201" onCancel={jest.fn()} onSave={save} />, 'light')
  const control = await openTitleBlocks()
  expect(screen.getByRole('option', { name: 'ARCH D, 36" x 24"' })).toBeVisible()
  expect(screen.getByRole('option', { name: 'ANSI B, 17" x 11"' })).toBeVisible()
  for (const label of isoOptions) expect(screen.getByRole('option', { name: label })).toBeVisible()
  pick(isoOptions[1])
  expect(control).toHaveTextContent(isoOptions[1])
  fireEvent.click(screen.getByRole('button', { name: 'Create and open' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ titleBlock: 'iso_a1_mutinybim', titleBlockRow: null })))
})

it('shows the saved ISO selection and applies a different ISO format when editing', async () => {
  const save = jest.fn(() => null)
  show(<SheetDialog sheet={sheet} suggestedNumber="A-202" onCancel={jest.fn()} onSave={save} />, 'dark')
  expect(screen.getByLabelText('Title block')).toHaveTextContent(isoOptions[1])
  const control = await openTitleBlocks()
  pick(isoOptions[4])
  expect(control).toHaveTextContent(isoOptions[4])
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ number: 'A-201', titleBlock: 'iso_a4_mutinybim', titleBlockRow: null })))
})

it('shows the exact metric paper size in the single PDF dialog', () => {
  show(<PrintDialog sheet={sheet} savedRevision={4} pendingOnSheet={0} onCancel={jest.fn()} onPrint={async () => null} />, 'dark')
  expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/true scale, ISO A1, 841 × 594 mm/)
})

it("starts a new sheet with the title block most of the model's sheets use, and lists the others", async () => {
  const save = jest.fn(() => null)
  const strip: TitleBlockRow = { id: 'studio:strip', revision: 1, name: 'Sample Studio strip', definition: createStarterGraphicTitleBlock('right') }
  const other: TitleBlockRow = { ...strip, id: 'studio:cover', name: 'Sample Studio cover' }
  const inUse = [
    { titleBlock: 'arch_d_mutinybim', titleBlockRow: strip, sheetNumbers: ['A-101', 'A-102', 'A-103'] },
    { titleBlock: 'arch_d_mutinybim', titleBlockRow: other, sheetNumbers: ['G-001'] },
  ] as const
  show(<SheetDialog sheet={null} suggestedNumber="A-104" titleBlocksInUse={inUse} onCancel={jest.fn()} onSave={save} />, 'light')
  const control = await openTitleBlocks()
  expect(control).toHaveTextContent('Sample Studio strip')
  expect(screen.getByRole('option', { name: 'Sample Studio strip (A-101 and 2 more)' })).toBeVisible()
  expect(screen.getByRole('option', { name: 'Sample Studio cover (G-001)' })).toBeVisible()
  pick('Sample Studio strip (A-101 and 2 more)')
  fireEvent.click(screen.getByRole('button', { name: 'Create and open' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ titleBlockRow: strip })))
})

it('starts on the built-in size the set uses, and never changes the title block of an existing sheet', async () => {
  const save = jest.fn(() => null)
  const inUse = [{ titleBlock: 'iso_a3_mutinybim', sheetNumbers: ['A-101'] }] as const
  const { unmount } = show(<SheetDialog sheet={null} suggestedNumber="A-102" titleBlocksInUse={inUse} onCancel={jest.fn()} onSave={save} />, 'light')
  await waitFor(() => expect(screen.getByLabelText('Title block')).toHaveTextContent(isoOptions[3]))
  fireEvent.click(screen.getByRole('button', { name: 'Create and open' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ titleBlock: 'iso_a3_mutinybim', titleBlockRow: null })))
  unmount()
  show(<SheetDialog sheet={sheet} suggestedNumber="A-202" titleBlocksInUse={inUse} onCancel={jest.fn()} onSave={save} />, 'light')
  expect(screen.getByLabelText('Title block')).toHaveTextContent(isoOptions[1])
})

it.each([false, true])('only replaces a saved library snapshot on request (update %s)', async (update) => {
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  const kept = { id: 'studio:strip', name: 'Sample strip', revision: 1, definition: createStarterGraphicTitleBlock('right') }
  const row = { ...kept, revision: 2, definition: { ...kept.definition, projectFields: [{ key: 'use', label: 'Use' }] } }
  const choices = [{ id: row.id, name: row.name, paperName: row.definition.paperName, row, isDefault: true }]
  const titleBlocks = {
    list: async () => ({ ok: true, status: 200, json: async () => ({ choices, defaultId: row.id, canWrite: false }), text: async () => '' }),
    makeDefault: jest.fn(),
  }
  const save = jest.fn(() => null)
  render(<MutinyThemeProvider colorScheme="light">
    <EditorHostProvider host={{ ...host, data: { ...host.data, titleBlocks } }}>
      <SheetDialog sheet={{ ...sheet, props: { titleBlockRow: kept } }} suggestedNumber="A-202" onCancel={jest.fn()} onSave={save} />
    </EditorHostProvider>
  </MutinyThemeProvider>)
  const button = await screen.findByRole('button', { name: 'Use library revision 2' })
  if (update) fireEvent.click(button)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ titleBlockRow: update ? row : kept })))
})
