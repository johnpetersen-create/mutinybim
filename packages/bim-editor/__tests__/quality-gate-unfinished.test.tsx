/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react'
import { asRevision, commandSchema, DEFAULT_SETTINGS, executeCommand, type ElementId, type ModelState, type Sheet } from '@permitzip/bim-kernel'
import { LintEngine } from '@permitzip/bim-lint'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import type { EditorDataAnswer } from '@permitzip/bim-editor-host'
import { loadAddOns } from '../src/contracts/building-model/add-ons'
import { IssueSetDialog, PrintSetDialog } from '../src/editor/views-sheets/DrawingSetDialogs'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'

/** Print set and Issue set show the model check. A check that stopped part way must never look like one that passed. */

const MODEL_ID = 'gate-test'
const RULE = 'title-field-not-printing'
const sheet = (n: number, projectName: string): Sheet => ({
  kind: 'sheet', id: `sheet-${n}` as ElementId, number: `A-10${n}`, title: `Floor ${n}`, version: 1, authoredRev: {}, viewIds: [],
  props: { fields: { project_name: projectName } },
})
/** A sheet that prints the model id instead of a project name is a real finding of the model check. */
const CLEAN = 'Sample house'
const FAULTY = MODEL_ID

/** One sheet per project name; `severity` is the project's own setting for the finding a faulty sheet gives. */
function modelOf(names: readonly string[], severity: 'error' | 'warning' = 'error', revision = 4): ModelState {
  const sheets = names.map((name, i) => sheet(i + 1, name))
  const base: ModelState = { modelId: MODEL_ID, revision: asRevision(revision), elements: Object.fromEntries(sheets.map((s) => [s.id, s])), connections: [], settings: DEFAULT_SETTINGS }
  const set = executeCommand(base, commandSchema.parse({ type: 'save_catalog_entry', entry: { type: 'lint_settings', name: 'Project', rules: { [RULE]: { severity } } } }))
  if (!set.ok) throw new Error(set.error.message)
  return { ...set.model, revision: asRevision(revision) }
}

const reply = (body: unknown): EditorDataAnswer => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) })
const save = { pending: 0, waitForSaved: async () => true }

function showWindow(window: 'print' | 'issue', model: ModelState) {
  const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  const unused = jest.fn(async () => reply({ status: 'refused', message: 'Unexpected request' }))
  const status = async () => reply({
    check: {
      status: 'ready', message: 'Compared.', revision: 99, nextRevision: '2', comparison: { status: 'matches_print' },
      sheets: Object.values(model.elements).flatMap((e) => (e.kind === 'sheet' ? [e] : [])).map((s, i) => ({ number: s.number, title: s.title, page: i + 1 })),
    },
    history: { issues: [], lastPrint: null },
  })
  const host = { ...local, data: { ...local.data, drawingSets: { print: unused, issue: unused, status } } }
  const props = { projectId: 'project', modelId: MODEL_ID, model, save, onCancel: jest.fn() }
  render(
    <MutinyThemeProvider colorScheme="light">
      <EditorHostProvider host={host}>
        {window === 'print' ? <PrintSetDialog {...props} /> : <IssueSetDialog {...props} canIssue blockedReason="" onPrintAgain={jest.fn()} />}
      </EditorHostProvider>
    </MutinyThemeProvider>,
  )
}
const confirmButton = (window: 'print' | 'issue') => screen.getByTestId(window === 'print' ? 'print-set-confirm' : 'issue-set-confirm')

beforeAll(() => loadAddOns())
afterEach(() => jest.restoreAllMocks())

describe.each(['print', 'issue'] as const)('the model check in the %s window', (window) => {
  it("says the check couldn't finish, logs why, and shows no result", async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {})
    const cause = new Error('A rule failed')
    jest.spyOn(LintEngine.prototype, 'check').mockImplementation(() => { throw cause })
    showWindow(window, modelOf([FAULTY]))
    const notice = await screen.findByTestId('preprint-quality-unfinished')
    expect(notice).toHaveTextContent("The model check couldn't finish")
    expect(notice).toHaveTextContent("The model may have errors that aren't shown here. This is not a clean result.")
    expect(screen.queryByTestId('preprint-quality-gate')).toBeNull()
    expect(screen.queryByText(/Quality gate clear/)).toBeNull()
    expect(logged).toHaveBeenCalledWith('[PrePrintQualityGate] the model check failed', cause)
    await waitFor(() => expect(confirmButton(window)).toBeEnabled())
  })

  it('shows a clean model as clear', async () => {
    showWindow(window, modelOf([CLEAN]))
    expect(await screen.findByTestId('preprint-quality-gate')).toHaveTextContent('Quality gate clear — 0 errors, 0 warnings')
    expect(screen.queryByTestId('preprint-quality-unfinished')).toBeNull()
    await waitFor(() => expect(confirmButton(window)).toBeEnabled())
  })

  it('counts the errors of a model that has them', async () => {
    showWindow(window, modelOf([FAULTY, CLEAN, FAULTY]))
    expect(await screen.findByTestId('preprint-quality-gate')).toHaveTextContent('Quality gate: 2 errors, 0 warnings')
    expect(screen.queryByTestId('preprint-quality-unfinished')).toBeNull()
  })
})
