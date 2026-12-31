/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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

function showWindow(window: 'print' | 'issue', model: ModelState, issue = jest.fn(async () => reply({ status: 'refused', message: 'Unexpected request' }))) {
  const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  const unused = jest.fn(async () => reply({ status: 'refused', message: 'Unexpected request' }))
  let shown = model
  const status = async () => reply({
    check: {
      status: 'ready', message: 'Compared.', revision: 99, nextRevision: '2', comparison: { status: 'matches_print' },
      recordSetSigningAvailable: true, sourceInfo: { lineageRole: 'as_built', lineageName: 'As-built', isAsBuilt: true, savedVersions: [] },
      sheets: Object.values(shown.elements).flatMap((e) => (e.kind === 'sheet' ? [e] : [])).map((s, i) => ({ number: s.number, title: s.title, page: i + 1 })),
    },
    history: { issues: [], lastPrint: null },
  })
  const host = { ...local, data: { ...local.data, drawingSets: { print: unused, issue, status } } }
  const ui = (open: boolean) => {
    const props = { projectId: 'project', modelId: MODEL_ID, model: shown, save, onCancel: jest.fn() }
    return (
      <MutinyThemeProvider colorScheme="light">
        <EditorHostProvider host={host}>
          {!open ? null : window === 'print' ? <PrintSetDialog {...props} /> : <IssueSetDialog {...props} canIssue blockedReason="" onPrintAgain={jest.fn()} />}
        </EditorHostProvider>
      </MutinyThemeProvider>
    )
  }
  const view = render(ui(true))
  return {
    changeModel: (next: ModelState) => { shown = next; view.rerender(ui(true)) },
    close: () => view.rerender(ui(false)),
    open: () => view.rerender(ui(true)),
  }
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
    if (window === 'print') expect(confirmButton(window)).toBeEnabled()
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
    if (window === 'print') expect(confirmButton(window)).toBeEnabled()
  })
})

it('never asks for a tick, or turns printing off, in the print window', () => {
  showWindow('print', modelOf([FAULTY]))
  expect(screen.getByTestId('preprint-quality-gate')).toHaveTextContent('1 error')
  expect(screen.queryByTestId('issue-accept-errors')).toBeNull()
  expect(confirmButton('print')).toBeEnabled()
})

describe('issuing with errors', () => {
  const errorsBox = () => screen.getByTestId('issue-accept-errors')
  const unfinishedBox = () => screen.getByTestId('issue-accept-unfinished')
  const reason = () => screen.getByTestId('issue-blocked-reason')
  /** The set is checked again a moment after the model changes; wait for the answer, however long it takes. */
  const issueIsOn = () => waitFor(() => expect(confirmButton('issue')).toBeEnabled(), { timeout: 20_000 })

  it.each(['standard', 'decision', 'record'] as const)('needs the tick for a %s issue, and says so', async (purpose) => {
    const issue = jest.fn(async () => reply({ status: 'refused', message: 'Stopped by the test.' }))
    showWindow('issue', modelOf([FAULTY, FAULTY]), issue)
    fireEvent.click(await screen.findByTestId(`issue-purpose-${purpose}`))
    expect(confirmButton('issue')).toBeDisabled()
    expect(reason()).toHaveTextContent('The model check found 2 errors. Fix or review them, then tick the box under the quality gate to issue anyway.')
    fireEvent.click(confirmButton('issue'))
    expect(issue).not.toHaveBeenCalled()

    fireEvent.click(errorsBox())
    expect(errorsBox()).toBeChecked()
    expect(screen.queryByTestId('issue-blocked-reason')).toBeNull()
    fireEvent.click(confirmButton('issue'))
    expect(await screen.findByText('Stopped by the test.')).toBeVisible()
    expect(issue).toHaveBeenCalledTimes(1)
  })

  it('turns Issue off again when the tick is taken away', async () => {
    showWindow('issue', modelOf([FAULTY]))
    fireEvent.click(await screen.findByTestId('issue-accept-errors'))
    expect(confirmButton('issue')).toBeEnabled()
    fireEvent.click(errorsBox())
    expect(confirmButton('issue')).toBeDisabled()
    expect(reason()).toHaveTextContent('The model check found 1 error. Fix or review it,')
  })

  it('never blocks on warnings alone', async () => {
    showWindow('issue', modelOf([FAULTY], 'warning'))
    expect(await screen.findByTestId('preprint-quality-gate')).toHaveTextContent('0 errors, 1 warning')
    expect(screen.queryByTestId('issue-accept-errors')).toBeNull()
    expect(confirmButton('issue')).toBeEnabled()
  })

  it('asks again for a new error, even when the number of errors stays the same', async () => {
    const shown = showWindow('issue', modelOf([FAULTY, CLEAN]))
    fireEvent.click(await screen.findByTestId('issue-accept-errors'))
    shown.changeModel(modelOf([CLEAN, FAULTY], 'error', 5))
    expect(screen.getByTestId('preprint-quality-gate')).toHaveTextContent('1 error')
    expect(errorsBox()).not.toBeChecked()
    fireEvent.click(errorsBox())
    await issueIsOn()
  })

  it('asks again when an accepted error changes its words', async () => {
    const finding = (message: string) => ({ id: 'same-finding', rule: 'r', severity: 'error' as const, elementIds: [], at: { level: '', x_ft: 0, y_ft: 0, z_ft: 0 }, message })
    const check = jest.spyOn(LintEngine.prototype, 'check').mockReturnValue([finding('Overloaded: 240 A on 225 A')])
    const shown = showWindow('issue', modelOf([CLEAN]))
    fireEvent.click(await screen.findByTestId('issue-accept-errors'))
    shown.changeModel(modelOf([CLEAN], 'error', 5))
    expect(errorsBox()).toBeChecked()
    check.mockReturnValue([finding('Overloaded: 300 A on 225 A')])
    shown.changeModel(modelOf([CLEAN], 'error', 6))
    expect(errorsBox()).not.toBeChecked()
  })

  it('keeps the tick when one of the accepted errors is fixed', async () => {
    const shown = showWindow('issue', modelOf([FAULTY, FAULTY]))
    fireEvent.click(await screen.findByTestId('issue-accept-errors'))
    shown.changeModel(modelOf([FAULTY, CLEAN], 'error', 5))
    expect(screen.getByTestId('preprint-quality-gate')).toHaveTextContent('1 error')
    expect(errorsBox()).toBeChecked()
    await issueIsOn()
  })

  it('asks again after the window is closed and opened', async () => {
    const shown = showWindow('issue', modelOf([FAULTY]))
    fireEvent.click(await screen.findByTestId('issue-accept-errors'))
    shown.close()
    expect(screen.queryByTestId('issue-set-dialog')).toBeNull()
    shown.open()
    expect(await screen.findByTestId('issue-accept-errors')).not.toBeChecked()
    expect(confirmButton('issue')).toBeDisabled()
  })

  it("needs its own tick when the check couldn't finish, again after every model change", async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const check = jest.spyOn(LintEngine.prototype, 'check').mockImplementation(() => { throw new Error('A rule failed') })
    const shown = showWindow('issue', modelOf([FAULTY]))
    await screen.findByTestId('issue-accept-unfinished')
    expect(confirmButton('issue')).toBeDisabled()
    expect(reason()).toHaveTextContent("The model check couldn't finish. Tick the box under that message to issue anyway.")
    fireEvent.click(unfinishedBox())
    expect(confirmButton('issue')).toBeEnabled()

    shown.changeModel(modelOf([FAULTY], 'error', 5))
    expect(unfinishedBox()).not.toBeChecked()
    fireEvent.click(unfinishedBox())
    await issueIsOn()

    // The check works again: that tick says nothing about the errors it now finds.
    check.mockRestore()
    shown.changeModel(modelOf([FAULTY], 'error', 6))
    expect(screen.queryByTestId('issue-accept-unfinished')).toBeNull()
    expect(errorsBox()).not.toBeChecked()
  })
})
