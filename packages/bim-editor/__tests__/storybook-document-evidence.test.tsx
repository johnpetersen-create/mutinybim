/** @jest-environment jsdom */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { asElementId, asRevision, DEFAULT_SETTINGS, type DeterminationElement, type DocumentEvidenceAnchor } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { ProvenanceStorybook } from '../src/editor/checklist/ProvenanceStorybook'

const fixtures = path.resolve(__dirname, '../../bim-script/examples/fixtures')
const g19PdfBytes = new Uint8Array(readFileSync(path.join(fixtures, 'g19-synthetic-drawing.pdf')))
const g19CsvBytes = new Uint8Array(readFileSync(path.join(fixtures, 'g19-synthetic-clearance-schedule.csv')))

const pdf: DocumentEvidenceAnchor = { assetRef: 'synthetic-plan.pdf', digest: `sha256:${'a'.repeat(64)}`, reading: 'direct', locator: { kind: 'pdf_page', page: 2 } }
const cell: DocumentEvidenceAnchor = { assetRef: 'synthetic-book', digest: `sha256:${'b'.repeat(64)}`, reading: 'direct', locator: { kind: 'worksheet_cells', sheet: 'Clearances', range: 'B2' } }
const realPdf: DocumentEvidenceAnchor = {
  assetRef: 'g19-synthetic-drawing.pdf',
  digest: 'sha256:3aa0540e0bc814c2abc5cba1f3f72d05ce1331b209602f7cffd44862d17d3b35',
  reading: 'direct',
  locator: { kind: 'pdf_page', page: 2, region: { left: 0.1, top: 0.2, right: 0.7, bottom: 0.32 } },
}
const realCsv: DocumentEvidenceAnchor = {
  assetRef: 'g19-synthetic-clearance-schedule.csv',
  digest: 'sha384:b5f91f51b4a9d1876c6d4c4bd533a36d0867304719b26ea4eba3a532ffd22020c202a2bbb38f45506b0847a9b98dae2f',
  reading: 'direct',
  locator: { kind: 'worksheet_cells', sheet: 'Clearances', range: 'B2' },
}

function localFile(bytes: Uint8Array, name: string, type: string): File {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const file = new File([copy], name, { type })
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => copy.buffer,
  })
  return file
}

function specimen(key: string, value: number, inputs: DeterminationElement['determination']['inputs'], status: string): DeterminationElement {
  return { id: asElementId(key), kind: 'determination', authoredRev: {}, version: 1, determination: {
    subject: { kind: 'model' }, key: 'demo.clearance', title: key, value, unit: 'mm', inputs, reasoning: 'Synthetic evidence',
    decidedBy: 'Synthetic reviewer', status, confidence: 'medium',
  } }
}

it.each(['light', 'dark'] as const)('shows exact competing sources and separates the unchecked OCR draft in %s', (scheme) => {
  const decided = specimen('Decided clearance', 950, [{ key: 'drawing', value: 950, unit: 'mm', evidence: pdf }, { key: 'schedule', value: 900, unit: 'mm', evidence: cell }], 'recorded')
  const draft = specimen('OCR draft', 905, [{ key: 'scan', value: 905, unit: 'mm', evidence: { ...pdf, reading: 'ocr_pending' } }], 'draft')
  render(<MutinyThemeProvider colorScheme={scheme}><ProvenanceStorybook model={{ modelId: 'evidence', revision: asRevision(2), elements: { [decided.id]: decided, [draft.id]: draft }, connections: [], settings: DEFAULT_SETTINGS }} /></MutinyThemeProvider>)
  expect(screen.getByTestId('provenance-storybook').closest<HTMLElement>('[data-mutiny-root]')?.dataset.mutinyScheme).toBe(scheme)
  const item = within(screen.getByTestId('storybook-entry-Decided clearance'))
  expect(item.getByText('drawing · 950 mm')).toBeVisible()
  expect(item.getByText('schedule · 900 mm')).toBeVisible()
  expect(item.getByText('synthetic-plan.pdf · Page 2')).toBeVisible()
  expect(item.getByText('synthetic-book · Clearances!B2')).toBeVisible()
  expect(item.getByText(cell.digest)).toBeVisible()
  fireEvent.click(screen.getByTestId('storybook-filter-pending-evidence'))
  expect(screen.queryByTestId('storybook-entry-Decided clearance')).toBeNull()
  expect(screen.getByTestId('storybook-status-OCR draft')).toHaveTextContent('Draft')
  expect(screen.getByText('scan · 905 mm')).toBeVisible()
})

it.each(['light', 'dark'] as const)('opens digest-verified local PDF & CSV exact sources inline and shows Unreadable on mismatch without altering claim status in %s', async (scheme) => {
  const decided = specimen(
    'G19 clearance',
    950,
    [
      { key: 'drawing.clearance', value: 950, unit: 'mm', evidence: realPdf },
      { key: 'schedule.clearance', value: 900, unit: 'mm', evidence: realCsv },
    ],
    'recorded',
  )
  render(
    <MutinyThemeProvider colorScheme={scheme}>
      <ProvenanceStorybook
        model={{ modelId: 'evidence-open', revision: asRevision(2), elements: { [decided.id]: decided }, connections: [], settings: DEFAULT_SETTINGS }}
      />
    </MutinyThemeProvider>,
  )

  const entry = screen.getByTestId('storybook-entry-G19 clearance')
  expect(within(entry).getByTestId('storybook-status-G19 clearance')).toHaveTextContent('Active')

  const evidenceRows = within(entry).getAllByTestId('storybook-source-evidence')
  expect(evidenceRows).toHaveLength(2)

  // 1) Open exact PDF source: matching bytes show ONLY cited page 2 and region.
  const pdfRow = evidenceRows[0]!
  fireEvent.click(within(pdfRow).getByTestId('storybook-open-exact-source'))
  const pdfInput = within(pdfRow).getByTestId('exact-source-file-input')
  fireEvent.change(pdfInput, { target: { files: [localFile(g19PdfBytes, 'g19-synthetic-drawing.pdf', 'application/pdf')] } })

  await waitFor(() => {
    expect(within(pdfRow).getByTestId('exact-source-verified')).toBeVisible()
  })
  expect(within(pdfRow).getByTestId('exact-source-pdf-excerpt')).toHaveTextContent('Page 2 of 2')
  expect(within(pdfRow).getByTestId('exact-source-pdf-text')).toHaveTextContent('Clearance 950 mm')
  expect(pdfRow.textContent).not.toContain('Synthetic sheet cover')

  // 2) Open exact CSV source (SHA-384): matching bytes show ONLY B2 (900), never B3 (925) or headers.
  const csvRow = evidenceRows[1]!
  fireEvent.click(within(csvRow).getByTestId('storybook-open-exact-source'))
  const csvInput = within(csvRow).getByTestId('exact-source-file-input')
  fireEvent.change(csvInput, { target: { files: [localFile(g19CsvBytes, 'g19-synthetic-clearance-schedule.csv', 'text/csv')] } })

  await waitFor(() => {
    expect(within(csvRow).getByTestId('exact-source-verified')).toBeVisible()
  })
  const table = within(csvRow).getByTestId('exact-source-cells-table')
  expect(table).toHaveTextContent('B2')
  expect(table).toHaveTextContent('900')
  expect(table.textContent).not.toContain('925')
  expect(table.textContent).not.toContain('Schedule rev A')

  // 3) Mismatched bytes refuse fail-closed with "Unreadable" and leak nothing.
  const tampered = new TextEncoder().encode('Source,Clearance mm\nSECRET_TAMPER,777\n')
  fireEvent.change(csvInput, { target: { files: [localFile(tampered, 'wrong.csv', 'text/csv')] } })

  await waitFor(() => {
    expect(within(csvRow).getByTestId('exact-source-unreadable')).toBeVisible()
  })
  expect(within(csvRow).getByTestId('exact-source-unreadable')).toHaveTextContent('Unreadable')
  expect(csvRow.textContent).not.toContain('SECRET_TAMPER')
  expect(csvRow.textContent).not.toContain('777')

  // Claim status is never changed by opening or failing verification.
  expect(within(entry).getByTestId('storybook-status-G19 clearance')).toHaveTextContent('Active')
})
