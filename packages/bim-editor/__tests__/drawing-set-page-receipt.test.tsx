/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, type ElementId, type ModelState, type Sheet } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import type { EditorDataAnswer, EditorDrawingSetsPort } from '@permitzip/bim-editor-host'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { IssueSetDialog, PrintSetDialog } from '../src/editor/views-sheets/DrawingSetDialogs'

const sheet = (id: string, number: string, title: string): Sheet => ({
  kind: 'sheet', id: id as ElementId, number, title, version: 1, authoredRev: {}, viewIds: [],
})
const first = sheet('sheet-first', 'A-101', 'Ground floor')
const second = sheet('sheet-second', 'A-201', 'Upper floor')
const model: ModelState = {
  modelId: 'paper-set-test', revision: asRevision(4), elements: { [second.id]: second, [first.id]: first }, connections: [], settings: DEFAULT_SETTINGS,
}
const baseProps = { projectId: 'project', modelId: model.modelId, model, onCancel: jest.fn(), save: { pending: 0, waitForSaved: async () => true } }
const page = (s: Sheet, n: number) => ({ number: s.number, title: s.title, page: n })
function reply(body: unknown): EditorDataAnswer {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
}
function printReply(sheets: ReturnType<typeof page>[]) {
  return reply({ status: 'printed', revision: 5, sheets, backgroundsMissing: [], printNotes: [], downloadUrl: '/print.pdf', expiresInSeconds: 60 })
}
function show(component: React.ReactNode, data: Partial<EditorDrawingSetsPort>, scheme: 'light' | 'dark' = 'light') {
  const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  const unused = jest.fn(async () => reply({ status: 'refused', message: 'Unexpected request' }))
  const host = { ...local, data: { ...local.data, drawingSets: { print: unused, issue: unused, status: unused, ...data } } }
  return render(<MutinyThemeProvider colorScheme={scheme}><EditorHostProvider host={host}>{component}</EditorHostProvider></MutinyThemeProvider>)
}

it.each(['light', 'dark'] as const)('shows selected page order and the actual print receipt in %s', async (scheme) => {
  const print = jest.fn(async () => printReply([page(second, 1)]))
  show(<PrintSetDialog {...baseProps} />, { print }, scheme)
  const picker = within(screen.getByTestId('set-sheet-picker'))
  expect(picker.getByText(/^Planned page 1 · \d+.* in$/)).toBeVisible()
  expect(picker.getByText(/^Planned page 2 · \d+.* in$/)).toBeVisible()
  expect(screen.getByRole('dialog').closest<HTMLElement>('[data-mutiny-root]')?.dataset.mutinyScheme).toBe(scheme)
  fireEvent.click(picker.getByRole('checkbox', { name: /A-101 Ground floor/ }))
  expect(picker.getByText(/^Not selected · /)).toBeVisible()
  expect(picker.queryByText(/^Planned page 2/)).toBeNull()
  fireEvent.click(screen.getByTestId('print-set-confirm'))
  const receipt = within(await screen.findByTestId('drawing-set-receipt'))
  expect(print).toHaveBeenCalledWith({ projectId: 'project', modelId: 'paper-set-test', input: { sheets: [second.id] } })
  expect(receipt.getByText('1 confirmed page from saved model Rev 5.')).toBeVisible()
  expect(receipt.getByText('Printed · Page 1')).toBeVisible()
  expect(receipt.queryByText('A-101')).toBeNull()
  expect(receipt.queryByTestId('drawing-set-output-not-confirmed')).toBeNull()
})

it('shows exact millimetres for ISO pages and preserves the inch label for US paper in the same print set', () => {
  const iso = { ...second, props: { titleBlock: 'iso_a0_mutinybim' } } satisfies Sheet
  const mixed = { ...model, elements: { ...model.elements, [iso.id]: iso } }
  show(<PrintSetDialog {...baseProps} model={mixed} />, {})
  const picker = within(screen.getByTestId('set-sheet-picker'))
  expect(picker.getByText('Planned page 1 · 36 × 24 in')).toBeVisible()
  expect(picker.getByText('Planned page 2 · ISO A0, 1189 × 841 mm')).toBeVisible()
})

it('does not present an unreported selected sheet as printed', async () => {
  show(<PrintSetDialog {...baseProps} />, { print: async () => printReply([page(first, 1)]) })
  fireEvent.click(screen.getByTestId('print-set-confirm'))
  expect(await screen.findByTestId('drawing-set-output-not-confirmed')).toHaveTextContent('A-201 did not appear')
  expect(screen.getByRole('list', { name: 'Printed pages' })).not.toHaveTextContent('A-201')
})

it('uses the pinned issue check and the per-page issued revisions for the receipt', async () => {
  const issue = jest.fn(async () => reply({
    status: 'issued', message: 'Filed the set.', issueId: 'test-issue', revision: 6, downloadUrl: '/issued.pdf',
    sheets: [{ ...page(first, 1), revision: '2' }, { ...page(second, 2), revision: '2' }],
  }))
  show(<IssueSetDialog {...baseProps} canIssue blockedReason="" onPrintAgain={jest.fn()} />, {
    issue,
    status: async () => reply({
      check: {
        status: 'ready', message: 'Matches the last print', revision: 5, nextRevision: '2',
        comparison: { status: 'matches_print', printedRevision: 5, printedAt: '2026-01-02T00:00:00Z' },
        sheets: [{ number: first.number, title: first.title, lastRevision: '1' }, { number: second.number, title: second.title, lastRevision: '1' }],
      },
      history: { lastPrint: null, issues: [] },
    }),
  })
  await screen.findByText(/Issues from saved Rev 5/)
  fireEvent.click(screen.getByTestId('issue-set-confirm'))
  const issued = within(await screen.findByRole('list', { name: 'Issued pages' }))
  expect(issue).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ expectedRevision: 5 }) }))
  expect(issued.getByText('Issued · Page 2')).toBeVisible()
  expect(issued.getAllByText(/Sheet rev 2/)).toHaveLength(2)
  expect(screen.getByTestId('drawing-set-receipt')).toHaveTextContent('saved model Rev 6')
})

it('does not show an output receipt for a refused print', async () => {
  show(<PrintSetDialog {...baseProps} />, { print: async () => reply({ status: 'refused', message: 'The saved sheets changed.' }) })
  fireEvent.click(screen.getByTestId('print-set-confirm'))
  expect(await screen.findByText('The saved sheets changed.')).toBeVisible()
  expect(screen.queryByTestId('drawing-set-receipt')).toBeNull()
})
