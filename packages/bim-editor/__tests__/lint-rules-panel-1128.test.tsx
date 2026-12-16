// @mutinybim-bare-kernel
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { DEFAULT_SETTINGS, LINT_SETTINGS_PROJECT_ID, commandSchema, planCommit, type Changeset, type Command, type ModelState } from '@permitzip/bim-kernel'
import { DEFAULT_LINT_CONFIG, LintEngine, type LintConfig } from '@permitzip/bim-lint'
import { ModelSession } from '../src/editor/model-session'
import { AWAITING_WRITE_ACCESS, MODEL_VIEW_ONLY } from '../src/editor/operator-messages'
import { LintRulesPanel } from '../src/editor/coordination/LintRulesPanel'

/**
 * The rules panel sets a rule's severity and parameters for the project
 * (#1128, item 10). The panel's edits go through the kernel's own command
 * schema and commit path here, so what it submits is what a model server
 * would accept, and the panel is re-rendered from the model that results.
 */

const DRIFT = 'equipment-requirements-drift'
const STALE = 'linked-detail-stale'

function emptyModel(): ModelState {
  return { modelId: 'sample-warehouse', revision: 0 as ModelState['revision'], elements: {}, connections: [], settings: DEFAULT_SETTINGS }
}

interface Harness {
  readonly model: () => ModelState
  readonly submitted: Command[]
  readonly labels: string[]
  readonly log: Changeset[]
  readonly commit: (command: Command) => string | null
}

function Mounted({ start, harness, config = DEFAULT_LINT_CONFIG, canEdit = true, manageBlocked = null, onConfigChange = () => {} }: { start: ModelState; harness: { current: Harness | null }; config?: LintConfig; canEdit?: boolean; manageBlocked?: string | null; onConfigChange?: (next: LintConfig) => void }) {
  const [model, setModel] = useState(start)
  const [state] = useState(() => ({ submitted: [] as Command[], labels: [] as string[], log: [] as Changeset[], seq: 0 }))
  const commit = (command: Command): string | null => {
    // A host reads every command through the command schema before it commits.
    const parsed = commandSchema.safeParse(command)
    if (!parsed.success) return parsed.error.issues[0]?.message ?? 'invalid command'
    state.seq += 1
    const decided = planCommit(model, state.log, { idempotencyKey: `rules-panel-${state.seq}-key`, baseRevision: model.revision, actor: { id: 'user:reviewer', name: 'Reviewer', kind: 'human' }, command: parsed.data as Command })
    if (!decided.ok) return decided.error.message
    state.log.push(decided.changeset)
    setModel(decided.model)
    return null
  }
  harness.current = { model: () => model, submitted: state.submitted, labels: state.labels, log: state.log, commit }
  return (
    <LintRulesPanel
      config={config}
      onConfigChange={onConfigChange}
      model={model}
      canEdit={canEdit}
      blockedReason={canEdit ? undefined : 'You can view this model but not change it'}
      manageBlocked={manageBlocked}
      submit={(command, label) => {
        state.submitted.push(command)
        state.labels.push(label)
        return commit(command)
      }}
    />
  )
}

function mount(props: Partial<Parameters<typeof Mounted>[0]> = {}) {
  const harness: { current: Harness | null } = { current: null }
  render(<Mounted start={emptyModel()} harness={harness} {...props} />)
  const now = (): Harness => {
    if (!harness.current) throw new Error('not mounted')
    return harness.current
  }
  return now
}

const projectRules = (model: ModelState): unknown => {
  const el = model.elements[LINT_SETTINGS_PROJECT_ID]
  return el?.kind === 'service_catalog' && 'rules' in el.entry ? el.entry.rules : undefined
}

describe('LintRulesPanel: project rule settings (#1128)', () => {
  it('shows each rule as shipped, and opens a rule to its severity and declared parameters with defaults', () => {
    mount()
    expect(screen.queryByTestId(`lint-rule-settings-${DRIFT}`)).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${DRIFT}`))
    expect(screen.getByTestId(`lint-rule-severity-${DRIFT}`)).toHaveValue('')
    expect(screen.getByTestId(`lint-rule-severity-${DRIFT}`)).toHaveTextContent('As shipped (warning)')
    expect(screen.getByTestId(`lint-rule-param-input-${DRIFT}-numericRelativeTolerance`)).toHaveValue('0.0001')
    expect(screen.getByTestId(`lint-rule-param-${DRIFT}-numericRelativeTolerance`)).toHaveTextContent('ratio')
    expect(screen.getByTestId(`lint-rule-param-${DRIFT}-numericRelativeTolerance`)).toHaveTextContent(/Default 0\.0001 ratio; 0 to 1\./)
    expect(screen.getByTestId(`lint-rule-param-reset-${DRIFT}-numericRelativeTolerance`)).toBeDisabled()
    // A rule that declares none says so.
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${STALE}`))
    expect(screen.getByTestId(`lint-rule-no-params-${STALE}`)).toBeInTheDocument()
  })

  it('sets a severity for the project as one edit to the model record, and shows it on the row', () => {
    const now = mount()
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${STALE}`))
    fireEvent.change(screen.getByTestId(`lint-rule-severity-${STALE}`), { target: { value: 'error' } })

    expect(now().submitted).toEqual([{ type: 'save_catalog_entry', entry: { type: 'lint_settings', name: 'Project', rules: { [STALE]: { severity: 'error' } } } }])
    expect(now().labels).toEqual([`Set ${STALE} severity`])
    expect(projectRules(now().model())).toEqual({ [STALE]: { severity: 'error' } })
    expect(screen.getByTestId(`lint-rule-override-${STALE}`)).toHaveTextContent('Severity: error')
    expect(screen.getByTestId(`lint-rule-set-by-${STALE}-project`)).toHaveTextContent('Project')
    expect(screen.getByTestId('lint-rules-project-count')).toHaveTextContent('1 set for the project')

    // The check the pane runs sees the same thing: nothing else told the engine.
    const engine = new LintEngine()
    engine.build(now().model(), [])
    expect(engine.availability(DEFAULT_LINT_CONFIG).some((r) => r.rule === STALE)).toBe(true)

    // Back to the shipped severity removes the project's setting; the record keeps no empty rule.
    fireEvent.change(screen.getByTestId(`lint-rule-severity-${STALE}`), { target: { value: '' } })
    expect(projectRules(now().model())).toEqual({})
    expect(screen.queryByTestId(`lint-rule-set-by-${STALE}-project`)).not.toBeInTheDocument()
  })

  it('sets a parameter, keeps other settings on the rule, and resets it', () => {
    const now = mount()
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${DRIFT}`))
    fireEvent.change(screen.getByTestId(`lint-rule-severity-${DRIFT}`), { target: { value: 'info' } })
    const input = screen.getByTestId(`lint-rule-param-input-${DRIFT}-numericRelativeTolerance`)
    fireEvent.change(input, { target: { value: '0.05' } })
    // Typing saves nothing until the field is left.
    expect(now().submitted).toHaveLength(1)
    fireEvent.blur(input)
    expect(projectRules(now().model())).toEqual({ [DRIFT]: { severity: 'info', params: { numericRelativeTolerance: 0.05 } } })
    expect(screen.getByTestId(`lint-rule-params-${DRIFT}`)).toHaveTextContent('numericRelativeTolerance=0.05')
    expect(now().labels.at(-1)).toBe(`Set ${DRIFT} numericRelativeTolerance`)

    fireEvent.click(screen.getByTestId(`lint-rule-param-reset-${DRIFT}-numericRelativeTolerance`))
    expect(projectRules(now().model())).toEqual({ [DRIFT]: { severity: 'info' } })
    expect(screen.getByTestId(`lint-rule-param-input-${DRIFT}-numericRelativeTolerance`)).toHaveValue('0.0001')

    fireEvent.click(screen.getByTestId(`lint-rule-reset-${DRIFT}`))
    expect(projectRules(now().model())).toEqual({})
  })

  it('saves a project value equal to the session override and keeps it in a fresh session', () => {
    const start = emptyModel()
    const seeded = planCommit(start, [], {
      idempotencyKey: 'rules-panel-project-key',
      baseRevision: start.revision,
      actor: { id: 'user:reviewer', name: 'Reviewer', kind: 'human' },
      command: { type: 'save_catalog_entry', entry: { type: 'lint_settings', name: 'Project', rules: { [DRIFT]: { params: { numericRelativeTolerance: 0.02 } } } } },
    })
    if (!seeded.ok) throw new Error(seeded.error.message)
    const config = { ...DEFAULT_LINT_CONFIG, rule_overrides: { [DRIFT]: { params: { numericRelativeTolerance: 0.05 } } } }
    const harness: { current: Harness | null } = { current: null }
    const session = render(<Mounted start={seeded.model} config={config} harness={harness} />)
    const open = () => fireEvent.click(screen.getByTestId(`lint-rule-edit-${DRIFT}`))
    const input = () => screen.getByTestId(`lint-rule-param-input-${DRIFT}-numericRelativeTolerance`)
    open()
    expect(screen.getByTestId(`lint-rule-params-${DRIFT}`)).toHaveTextContent('numericRelativeTolerance=0.05')
    expect(screen.getByTestId(`lint-rule-param-${DRIFT}-numericRelativeTolerance`)).toHaveTextContent('Session uses 0.05')
    expect(input()).toHaveValue('0.02')
    fireEvent.change(input(), { target: { value: '0.05' } })
    fireEvent.blur(input())
    if (!harness.current) throw new Error('not mounted')
    expect(harness.current.submitted).toHaveLength(1)
    const saved = harness.current.model()
    expect(projectRules(saved)).toEqual({ [DRIFT]: { params: { numericRelativeTolerance: 0.05 } } })
    session.unmount()

    mount({ start: saved })
    open()
    expect(screen.queryByTestId(`lint-rule-set-by-${DRIFT}-session`)).not.toBeInTheDocument()
    expect(screen.queryByText('Session uses 0.05')).not.toBeInTheDocument()
    expect(input()).toHaveValue('0.05')
  })

  it('refuses a value the rule cannot take, in words, and saves nothing', () => {
    const now = mount()
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${DRIFT}`))
    const input = screen.getByTestId(`lint-rule-param-input-${DRIFT}-numericRelativeTolerance`)
    fireEvent.change(input, { target: { value: '4' } })
    fireEvent.blur(input)
    expect(screen.getByTestId(`lint-rule-problem-${DRIFT}`)).toHaveTextContent("numericRelativeTolerance can't be more than 1 ratio; 4 was given")
    fireEvent.change(input, { target: { value: 'loose' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByTestId(`lint-rule-problem-${DRIFT}`)).toHaveTextContent('numericRelativeTolerance is a number in ratio')
    expect(now().submitted).toEqual([])
    expect(now().model().elements[LINT_SETTINGS_PROJECT_ID]).toBeUndefined()
  })

  it('turns a rule off for the project: the row shows Off, and the session switch is still the session’s own', () => {
    const onConfigChange = jest.fn()
    const now = mount({ onConfigChange })
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${STALE}`))
    fireEvent.change(screen.getByTestId(`lint-rule-enabled-${STALE}`), { target: { value: 'off' } })
    expect(projectRules(now().model())).toEqual({ [STALE]: { enabled: false } })
    expect(screen.getByTestId(`lint-rule-row-${STALE}`)).toHaveAttribute('data-enabled', 'false')
    expect(screen.getByTestId(`lint-rule-override-${STALE}`)).toHaveTextContent('Off')
    expect(onConfigChange).not.toHaveBeenCalled()
    const toggle = screen.getByTestId(`lint-rule-switch-${STALE}`)
    expect(toggle).toBeDisabled()
    expect(toggle).toHaveAttribute('title', 'Open Settings to turn this rule on for the project')
    fireEvent.change(screen.getByTestId(`lint-rule-enabled-${STALE}`), { target: { value: 'on' } })
    expect(toggle).toBeEnabled()
    // The row's switch writes this session's skip list, never the model.
    const before = now().submitted.length
    fireEvent.click(screen.getByTestId('lint-rule-switch-view-shows-nothing'))
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ disabled_rules: ['view-shows-nothing'] }))
    expect(now().submitted).toHaveLength(before)
  })

  it('is read-only for someone who cannot edit the model, with the reason', () => {
    const now = mount({ canEdit: false })
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${DRIFT}`))
    expect(screen.getByTestId(`lint-rule-severity-${DRIFT}`)).toBeDisabled()
    expect(screen.getByTestId(`lint-rule-severity-${DRIFT}`)).toHaveAttribute('title', 'You can view this model but not change it')
    expect(screen.getByTestId(`lint-rule-param-input-${DRIFT}-numericRelativeTolerance`)).toBeDisabled()
    expect(screen.getByTestId(`lint-rule-reset-${DRIFT}`)).toBeDisabled()
    expect(now().submitted).toEqual([])
  })

  it('shows what a session set over the project, by layer', () => {
    const start = emptyModel()
    const seeded = planCommit(start, [], { idempotencyKey: 'rules-panel-seed-key', baseRevision: start.revision, actor: { id: 'user:reviewer', name: 'Reviewer', kind: 'human' }, command: { type: 'save_catalog_entry', entry: { type: 'lint_settings', name: 'Firm', rules: { [STALE]: { severity: 'info' } } } } })
    if (!seeded.ok) throw new Error(seeded.error.message)
    mount({ start: seeded.model, config: { ...DEFAULT_LINT_CONFIG, rule_overrides: { [STALE]: { severity: 'error' } } } })
    expect(screen.getByTestId(`lint-rule-set-by-${STALE}-firm`)).toBeInTheDocument()
    expect(screen.getByTestId(`lint-rule-set-by-${STALE}-session`)).toBeInTheDocument()
    expect(screen.getByTestId(`lint-rule-override-${STALE}`)).toHaveTextContent('Severity: error')
  })

  it('needs a reason to lower a rule that cites a code clause, saves it with the setting, and never reuses it', () => {
    const CLAUSE = 'dedicated-space-intrusion'
    const now = mount()
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${CLAUSE}`))
    // No reason yet: the planner refuses in words and nothing is saved.
    fireEvent.change(screen.getByTestId(`lint-rule-severity-${CLAUSE}`), { target: { value: 'warning' } })
    expect(screen.getByTestId(`lint-rule-problem-${CLAUSE}`)).toHaveTextContent('needs a note saying why')
    expect(now().submitted).toEqual([])

    fireEvent.change(screen.getByTestId(`lint-rule-note-${CLAUSE}`), { target: { value: 'Electrical engineer approved, memo 14' } })
    fireEvent.change(screen.getByTestId(`lint-rule-severity-${CLAUSE}`), { target: { value: 'warning' } })
    expect(projectRules(now().model())).toEqual({ [CLAUSE]: { severity: 'warning', note: 'Electrical engineer approved, memo 14' } })
    // The field clears; the saved reason is shown, not carried into the next change.
    expect(screen.getByTestId(`lint-rule-note-${CLAUSE}`)).toHaveValue('')
    expect(screen.getByTestId(`lint-rule-saved-note-${CLAUSE}`)).toHaveTextContent('Electrical engineer approved, memo 14')
    fireEvent.change(screen.getByTestId(`lint-rule-severity-${CLAUSE}`), { target: { value: 'info' } })
    expect(screen.getByTestId(`lint-rule-problem-${CLAUSE}`)).toHaveTextContent('needs a note saying why')
    expect(projectRules(now().model())).toEqual({ [CLAUSE]: { severity: 'warning', note: 'Electrical engineer approved, memo 14' } })

    // A reason can be updated on its own; back to shipped drops it.
    fireEvent.change(screen.getByTestId(`lint-rule-note-${CLAUSE}`), { target: { value: 'Memo 14, revised' } })
    fireEvent.click(screen.getByTestId(`lint-rule-note-save-${CLAUSE}`))
    expect(projectRules(now().model())).toEqual({ [CLAUSE]: { severity: 'warning', note: 'Memo 14, revised' } })
    fireEvent.change(screen.getByTestId(`lint-rule-severity-${CLAUSE}`), { target: { value: '' } })
    expect(projectRules(now().model())).toEqual({})
  })

  it('is read-only for an editor who is not a model manager, says so, and leaves the session switch working', () => {
    const NOT_MANAGER = "Only a model manager can change the project's check rule settings. You can read them; ask a manager of this model to change them."
    const onConfigChange = jest.fn()
    const now = mount({ manageBlocked: NOT_MANAGER, onConfigChange })
    expect(screen.getByTestId('lint-rules-manager-only')).toHaveTextContent(NOT_MANAGER)
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${DRIFT}`))
    for (const id of [`lint-rule-severity-${DRIFT}`, `lint-rule-enabled-${DRIFT}`, `lint-rule-note-${DRIFT}`, `lint-rule-param-input-${DRIFT}-numericRelativeTolerance`, `lint-rule-reset-${DRIFT}`]) {
      expect(screen.getByTestId(id)).toBeDisabled()
    }
    expect(screen.getByTestId(`lint-rule-severity-${DRIFT}`)).toHaveAttribute('title', NOT_MANAGER)
    expect(now().submitted).toEqual([])
    // The session's own skip is the person's, not the project's: it still works.
    fireEvent.click(screen.getByTestId(`lint-rule-switch-${STALE}`))
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ disabled_rules: [STALE] }))
  })

  it('explains why a non-manager cannot turn a project-disabled rule back on', () => {
    const start = emptyModel()
    const seeded = planCommit(start, [], { idempotencyKey: 'rules-panel-seed-key', baseRevision: start.revision, actor: { id: 'user:reviewer', name: 'Reviewer', kind: 'human' }, command: { type: 'save_catalog_entry', entry: { type: 'lint_settings', name: 'Project', rules: { [STALE]: { enabled: false } } } } })
    if (!seeded.ok) throw new Error(seeded.error.message)
    mount({ start: seeded.model, manageBlocked: 'Ask a model manager' })
    const toggle = screen.getByTestId(`lint-rule-switch-${STALE}`)
    expect(toggle).toBeDisabled()
    expect(toggle).toHaveAttribute('title', 'Ask a model manager')
  })

  it.each([
    { access: 'manager role', canEdit: true, manageBlocked: 'Ask the model manager' },
    { access: 'copy write access', canEdit: false, manageBlocked: null },
  ])('discards the pending parameter on loss of $access', ({ canEdit, manageBlocked }) => {
    const harness: { current: Harness | null } = { current: null }
    const start = emptyModel()
    const view = render(<Mounted start={start} harness={harness} />)
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${DRIFT}`))
    const input = () => screen.getByTestId(`lint-rule-param-input-${DRIFT}-numericRelativeTolerance`)
    fireEvent.change(input(), { target: { value: '0.09' } })
    view.rerender(<Mounted start={start} harness={harness} canEdit={canEdit} manageBlocked={manageBlocked} />)
    expect(input()).toBeDisabled()
    expect(input()).toHaveValue('0.0001')
    view.rerender(<Mounted start={start} harness={harness} />)
    expect(input()).toBeEnabled()
    expect(input()).toHaveValue('0.0001')
    fireEvent.focus(input())
    fireEvent.blur(input())
    expect(harness.current?.submitted).toEqual([])
  })

  it.each([
    { phase: 'view-only copy', copyCanWrite: false, copyCanManage: true, reason: MODEL_VIEW_ONLY },
    { phase: 'reconnecting', copyCanWrite: undefined, copyCanManage: null, reason: AWAITING_WRITE_ACCESS },
  ])('clears the hosted manager draft while $phase even if general editing stays on', ({ copyCanWrite, copyCanManage, reason }) => {
    const session = new ModelSession(
      document.createElement('div'), { id: 'owner', name: 'Owner', kind: 'human' },
      {} as ConstructorParameters<typeof ModelSession>[2], async () => null,
    )
    const harness: { current: Harness | null } = { current: null }
    const start = emptyModel()
    const panel = () => <Mounted start={start} harness={harness} canEdit manageBlocked={session.manageBlockedReason()} />
    expect(session.manageBlockedReason()).toBeNull() // Hosts that report neither flag.
    Object.assign(session, { copyCanWrite: true, copyCanManage: true })
    const view = render(panel())
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${DRIFT}`))
    const input = () => screen.getByTestId(`lint-rule-param-input-${DRIFT}-numericRelativeTolerance`)
    fireEvent.focus(input())
    fireEvent.change(input(), { target: { value: '0.09' } })
    Object.assign(session, { copyCanWrite, copyCanManage })
    view.rerender(panel())
    expect(input()).toBeDisabled()
    expect(input()).toHaveAttribute('title', reason)
    expect(input()).toHaveValue('0.0001')
    Object.assign(session, { copyCanWrite: true, copyCanManage: true })
    view.rerender(panel())
    expect(input()).toBeEnabled()
    fireEvent.focus(input())
    fireEvent.blur(input())
    expect(harness.current?.submitted).toEqual([])
  })

  it('a manager sees no manager-only note', () => {
    mount({ manageBlocked: null })
    expect(screen.queryByTestId('lint-rules-manager-only')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId(`lint-rule-edit-${DRIFT}`))
    expect(screen.getByTestId(`lint-rule-severity-${DRIFT}`)).not.toBeDisabled()
  })
})
