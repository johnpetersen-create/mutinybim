/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, executeCommand, branchApprovalsOf, branchReviewRulesOf, type BranchApprovals, type BranchReviewRules, type ModelState } from '@permitzip/bim-kernel'
import { PROTOCOL_FEATURES } from '@permitzip/bim-sync'
import { BranchApprovalDialog } from '../src/editor/branches/BranchApprovalDialog'
import { reviewRuleWords } from '../src/editor/branches/BranchPicker'
import { ModelSession } from '../src/editor/model-session'
import { SessionChromeStore } from '../src/editor/state/session-chrome-store'

const main: ModelState = { modelId: 'sample', revision: asRevision(8), elements: {}, connections: [], settings: DEFAULT_SETTINGS }

function connection() {
  const session = new ModelSession(document.createElement('div'), { id: 'manager', name: 'Owner', kind: 'human' },
    {} as ConstructorParameters<typeof ModelSession>[2], async () => null)
  const client = {
    confirmedModel: () => main, branch: () => null, branchesAvailable: () => true, mergeAvailable: () => false,
    serverProtocolOf: () => ({ features: [PROTOCOL_FEATURES.scriptExactReview] }), saveState: () => ({ pending: 0 }),
  }
  Object.assign(session, { syncModule: { PROTOCOL_FEATURES }, client, status: 'live', authority: { modelId: 'sample' }, copyCanWrite: true, copyCanManage: true })
  const send = jest.spyOn(session, 'submitCommand').mockReturnValue(null)
  return { session, client, send }
}

it('requires a live, explicit manager and write grant on this confirmed Main, even at submit time', () => {
  const { session, client, send } = connection()
  expect(session.canSetBranchApprovals()).toBe(true)
  for (const props of [{ copyCanManage: false }, { copyCanManage: undefined }, { copyCanManage: null }, { copyCanWrite: false }, { copyCanWrite: undefined }, { status: 'offline' }, { status: 'degraded' }]) {
    Object.assign(session, { copyCanManage: true, copyCanWrite: true, status: 'live' }, props)
    expect(session.canSetBranchApprovals()).toBe(false)
    expect(session.setBranchApprovals(main, 'none')).toBeTruthy()
    expect(session.setBranchApprovals(main, 'none_including_merges')).toBeTruthy()
  }
  Object.assign(session, { status: 'live' })
  for (const model of [{ ...main, modelId: 'sample~a' }, { ...main, modelId: 'other' }, { ...main, revision: asRevision(9) }]) {
    client.confirmedModel = () => model
    expect(session.setBranchApprovals(main, 'none')).toBeTruthy()
    expect(session.setBranchApprovals(main, 'none_including_merges')).toBeTruthy()
  }
  client.confirmedModel = () => main
  client.saveState = () => ({ pending: 1 })
  expect(session.setBranchApprovals(main, 'none')).toBeTruthy()
  Object.assign(client, { saveState: () => ({ pending: 0 }), serverProtocolOf: () => ({ features: [] }) })
  expect(session.canSetBranchApprovals()).toBe(false)
  expect(send).not.toHaveBeenCalled()
})

it('refreshes the branch menu even when a manager becomes an editor or an unverified viewer', () => {
  const { session } = connection()
  const store = new SessionChromeStore()
  store.setSource(session)
  expect(store.getSnapshot().canSetBranchApprovals).toBe(true)
  Object.assign(session, { copyCanManage: undefined })
  store.notify()
  expect(store.getSnapshot().canSetBranchApprovals).toBe(false)
})

it('sends only an explicit choice against the exact Main revision, using the same rule as BIMScript', () => {
  const { session, send } = connection()
  const submit = jest.fn((rule: BranchApprovals) => session.setBranchApprovals(main, rule))
  const view = render(<BranchApprovalDialog main={main} pending={false} submit={submit} onClose={jest.fn()} />)
  const select = screen.getByRole('combobox', { name: 'Agent work on development branches' })
  expect(select).toHaveValue('each_step')
  fireEvent.change(select, { target: { value: 'none' } })
  expect(screen.getByText(/delete/i)).toBeVisible()
  expect(screen.getByText(/closing a branch/i)).toBeVisible()
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Allow branch work only' }))
  expect(send).toHaveBeenCalledTimes(1)
  const command = send.mock.calls[0]![0]
  expect(command).toMatchObject({ type: 'batch_edits', expectedHeadRevision: 8,
    commands: [{ type: 'set_branch_approvals', approvals: 'none', expected: 'each_step' }] })
  const result = executeCommand(main, command)
  if (!result.ok) throw new Error(result.error.message)
  expect(branchApprovalsOf(result.model.settings)).toBe('none')
  view.rerender(<BranchApprovalDialog main={main} pending submit={submit} onClose={jest.fn()} />)
  expect(screen.getByText(/Saved rule.*each step/)).toBeVisible()
  expect(select).toBeDisabled()
  view.rerender(<BranchApprovalDialog main={{ ...result.model, revision: asRevision(9) }} pending={false} submit={submit} onClose={jest.fn()} />)
  expect(screen.getByText(/Saved rule.*unattended/)).toBeVisible()
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'each_step' } })
  fireEvent.click(screen.getByRole('button', { name: 'Require approval at each step' }))
  expect(submit).toHaveBeenLastCalledWith('each_step')
})

it('requires an explicit opt-in for merges into Main and lets the owner revoke only that grant', () => {
  const { session, send, client } = connection()
  const dialog = (model: ModelState) => (
    <BranchApprovalDialog main={model} pending={false} submit={rule => session.setBranchApprovals(model, rule)}
      submitReviewRules={jest.fn()} onClose={jest.fn()} />
  )
  const branchOnly: ModelState = { ...main, settings: { ...main.settings, branchApprovals: 'none' } }
  client.confirmedModel = () => branchOnly
  const view = render(dialog(branchOnly))
  const select = screen.getByLabelText('Agent work on development branches')
  expect(select).toHaveValue('none')
  expect(screen.getByText(/Merging into Main still requires confirmation/)).toBeVisible()
  fireEvent.change(select, { target: { value: 'none_including_merges' } })
  expect(screen.getByText(/required human reviews and merge checks still apply/)).toBeVisible()
  expect(screen.getByText(/Direct edits to Main, policy changes/)).toBeVisible()
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Allow unattended merges into Main' }))
  expect(send).toHaveBeenCalledTimes(1)
  const command = send.mock.calls[0]![0]
  expect(command).toMatchObject({
    type: 'batch_edits', expectedHeadRevision: 8, label: expect.stringContaining('merges into Main'),
    commands: [{ type: 'set_branch_approvals', approvals: 'none_including_merges', expected: 'none' }],
  })
  const result = executeCommand(branchOnly, command)
  if (!result.ok) throw new Error(result.error.message)
  const confirmed = { ...result.model, revision: asRevision(9) }
  client.confirmedModel = () => confirmed
  view.rerender(dialog(confirmed))
  expect(select).toHaveValue('none_including_merges')
  expect(screen.getByText(/Saved rule.*unattended branch work and merges into Main/)).toBeVisible()
  fireEvent.change(select, { target: { value: 'none' } })
  fireEvent.click(screen.getByRole('button', { name: 'Allow branch work only' }))
  expect(send.mock.calls[1]![0]).toMatchObject({
    expectedHeadRevision: 9,
    commands: [{ type: 'set_branch_approvals', approvals: 'none', expected: 'none_including_merges' }],
  })
})

it('drops unsubmitted merge permission when Main advances', () => {
  const submit = jest.fn()
  const dialog = (model: ModelState) => <BranchApprovalDialog main={model} pending={false} submit={submit} onClose={jest.fn()} />
  const view = render(dialog(main))
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'none_including_merges' } })
  view.rerender(dialog({ ...main, revision: asRevision(9) }))
  expect(screen.getByRole('combobox')).toHaveValue('each_step')
  expect(screen.getByRole('alert')).toHaveTextContent('Main changed')
  expect(screen.queryByRole('button', { name: 'Allow unattended merges into Main' })).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

it('keeps refusals visible and discards unattended consent when Main changes', () => {
  const submit = jest.fn(() => 'Your access has changed.')
  const dialog = (model: ModelState) => <BranchApprovalDialog main={model} pending={false} submit={submit} onClose={jest.fn()} />
  const view = render(dialog(main))
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'none' } })
  fireEvent.click(screen.getByRole('button', { name: 'Allow branch work only' }))
  expect(screen.getByText('Your access has changed.')).toBeVisible()
  view.rerender(dialog({ ...main, revision: asRevision(9) }))
  expect(screen.getByRole('combobox')).toHaveValue('each_step')
  expect(screen.queryByRole('button', { name: 'Allow branch work only' })).toBeNull()
})

it('uses the live owner grant for note visibility independently of a copy’s write permission', () => {
  const { session } = connection()
  const store = new SessionChromeStore()
  store.setSource(session)
  for (const [copyCanManage, copyCanWrite, visible] of [
    [true, false, true], [false, true, false], [false, false, false], [null, undefined, false],
    [undefined, undefined, true], [true, true, true],
  ] as const) {
    Object.assign(session, { copyCanManage, copyCanWrite })
    store.notify()
    expect(store.getSnapshot().privateNotesVisible).toBe(visible)
  }
})

it('configures independent automatic branch review submission rules on Main (#4417)', () => {
  const { session, send } = connection()
  const submit = jest.fn((rule: BranchApprovals) => session.setBranchApprovals(main, rule))
  const submitReviewRules = jest.fn((rules: BranchReviewRules) => session.setBranchReviewRules(main, rules))
  const view = render(
    <BranchApprovalDialog main={main} pending={false} submit={submit} submitReviewRules={submitReviewRules} onClose={jest.fn()} />,
  )
  expect(screen.getByText(/Saved review rule on Main · Rev 8 · no automatic review patterns/)).toBeVisible()
  const input = screen.getByLabelText('Automatic review submissions and updates')
  expect(input).toHaveValue('')

  // Invalid literal "main" shows validation error and keeps save disabled
  fireEvent.change(input, { target: { value: 'main' } })
  expect(screen.getByRole('alert')).toHaveTextContent(/Main cannot be matched/i)
  const saveBtn = screen.getByRole('button', { name: 'Save automatic review rule' })
  expect(saveBtn).toBeDisabled()

  // Valid patterns submit set_branch_review_rules independently of branchApprovals
  fireEvent.change(input, { target: { value: 'agent/*, Option ?' } })
  expect(saveBtn).toBeEnabled()
  fireEvent.click(saveBtn)
  expect(submit).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(1)
  const cmd = send.mock.calls[0]![0]
  expect(cmd).toMatchObject({
    type: 'batch_edits',
    expectedHeadRevision: 8,
    commands: [{ type: 'set_branch_review_rules', expected: [], autoSubmitBranches: ['agent/*', 'Option ?'] }],
  })
  const res = executeCommand(main, cmd)
  if (!res.ok) throw new Error(res.error.message)
  expect(branchReviewRulesOf(res.model.settings)).toEqual({ autoSubmitBranches: ['agent/*', 'Option ?'] })
  expect(branchApprovalsOf(res.model.settings)).toBe('each_step')

  // Rerender with updated Main shows saved patterns and lets manager clear them
  view.rerender(
    <BranchApprovalDialog
      main={{ ...res.model, revision: asRevision(9) }}
      pending={false}
      submit={submit}
      submitReviewRules={submitReviewRules}
      onClose={jest.fn()}
    />,
  )
  expect(screen.getByText(/auto-submit: agent\/\*, Option \?/)).toBeVisible()

  // BranchPicker summary helper reflects matching vs non-matching branches
  const ready = { status: 'ready' as const, branches: [], reviewRules: { autoSubmitBranches: ['agent/*'] } }
  expect(reviewRuleWords(ready, null)).toContain('agent/*')
  expect(reviewRuleWords(ready, { modelId: 'm~b1', baseModelId: 'm', branchId: 'b1', name: 'agent/coord', state: 'open', baseRevision: 1, createdBy: 'u', createdAt: '2026-01-01T00:00:00Z' })).toContain('submit and update automatically')
  expect(reviewRuleWords(ready, { modelId: 'm~b2', baseModelId: 'm', branchId: 'b2', name: 'Manual', state: 'open', baseRevision: 1, createdBy: 'u', createdAt: '2026-01-01T00:00:00Z' })).toBeNull()
})
