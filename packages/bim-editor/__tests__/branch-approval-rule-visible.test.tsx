import '@testing-library/jest-dom'
import { useState } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, type BranchApprovals, type BranchRef } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { WorkspaceProvider } from '../src/editor/layout/Workspace'
import { BranchHeader } from '../src/editor/branches/BranchHeader'
import type { BranchChannel } from '../src/editor/branches/useBranches'

const replace = jest.fn()
const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })

const branch: BranchRef = { branchId: 'dd', modelId: 'demo~dd', baseModelId: 'demo', name: 'Playground', state: 'open', baseRevision: 10, createdBy: 'Designer', createdAt: '2026-01-01T00:00:00Z' }
const REACH = 'For every ordinary branch of this model, new ones too.'

/** What the server says of the rule: a rule, nothing (it can't tell), or a refusal. */
type Says = BranchApprovals | 'nothing' | 'refused'
function channelOn(at: BranchRef | null, says: () => Says): BranchChannel {
  return {
    branchesAvailable: () => true,
    branch: () => at,
    request: async () => {
      const rule = says()
      if (rule === 'refused') return { type: 'request_refused', requestId: 'r', reason: 'Not now.' }
      return { type: 'branches', requestId: 'r', branches: [branch], ...(rule === 'nothing' ? {} : { approvals: rule }) }
    },
  }
}

const submit = jest.fn(() => null)
const main = { modelId: 'demo', revision: asRevision(11), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
/** `manager`: the owner, an editor or viewer (false), or a host that doesn't say (null). */
function Header({ channel, manager, canEdit }: { readonly channel: BranchChannel | null; readonly manager: boolean | null; readonly canEdit: boolean }) {
  const [asked, setAsked] = useState(false)
  return (
    <EditorHostProvider host={{ ...local, router: { ...local.router, replace } }}>
      <TooltipProvider>
        <WorkspaceProvider>
          {channel && <BranchHeader approvalsOnMain={asked} onApprovalsOnMain={setAsked} channel={channel} connected canEdit={canEdit} manager={manager} revision={11} versions={[]}
            {...(manager && channel.branch() === null ? { approvals: { main, pending: false, submit } } : {})} />}
        </WorkspaceProvider>
      </TooltipProvider>
    </EditorHostProvider>
  )
}
/** Null: connecting, when the page has no header. */
const header = (channel: BranchChannel | null, manager: boolean | null, canEdit = true) => <Header channel={channel} manager={manager} canEdit={canEdit} />
async function menu() {
  fireEvent.keyDown(screen.getByRole('button', { name: /^Branch: / }), { key: 'ArrowDown' })
  return screen.findByRole('menu')
}
const line = (open: HTMLElement) => within(open).findByTestId('branch-approval-rule')
const item = () => screen.queryByRole('menuitem', { name: /Branch approvals/ })

beforeEach(() => { replace.mockClear(); submit.mockClear() })

test('the owner on Main reads the rule, and how far it reaches beside the way to change it', async () => {
  render(header(channelOn(null, () => 'none'), true))
  expect(await line(await menu())).toHaveTextContent("Main always asks. On branches, assistants' changes land without asking.")
  expect(item()).toHaveTextContent(REACH)
  fireEvent.click(item()!)
  expect(await screen.findByRole('dialog', { name: 'Branch approvals' })).toBeVisible()
  expect(replace).not.toHaveBeenCalled()
})

test.each([null, branch])('shows the merge grant and direct edit restriction in the menu on %p', async (current) => {
  render(header(channelOn(current, () => 'none_including_merges'), false))
  const rule = await line(await menu())
  expect(rule).toHaveTextContent('merge eligible changes into Main without asking')
  expect(rule).toHaveTextContent('Direct edits to Main still ask')
  expect(item()).toBeNull()
})

test('the owner on a branch goes to Main for the choice, which is still theirs to make', async () => {
  const view = render(header(channelOn(branch, () => 'each_step'), true))
  const open = await menu()
  expect(await line(open)).toHaveTextContent('Assistants ask before each change here.')
  expect(open).not.toHaveTextContent('Only the model')
  expect(item()).toHaveTextContent('Branch approvals, on Main…')
  expect(item()).toHaveTextContent(REACH)
  fireEvent.click(item()!)
  expect(replace).toHaveBeenCalledTimes(1)
  expect(replace.mock.calls[0]![0]).not.toContain('branch=')
  expect(screen.queryByRole('dialog')).toBeNull()
  view.rerender(header(null, true))
  view.rerender(header(channelOn(null, () => 'each_step'), true))
  expect(await screen.findByRole('dialog', { name: 'Branch approvals' })).toBeVisible()
  expect(screen.getByRole('combobox')).toHaveValue('each_step')
  expect(submit).not.toHaveBeenCalled()
})

test('going to Main for the choice ends when they open a branch instead', async () => {
  const view = render(header(channelOn(branch, () => 'each_step'), true))
  await menu()
  fireEvent.click(item()!)
  const other = { ...branch, branchId: 'ee', modelId: 'demo~ee', name: 'Other' }
  view.rerender(header(null, true))
  view.rerender(header(channelOn(other, () => 'each_step'), true))
  await menu()
  fireEvent.click(await screen.findByTestId('branch-row'))
  view.rerender(header(channelOn(null, () => 'each_step'), true))
  await menu()
  expect(screen.queryByRole('dialog')).toBeNull()
})

test.each([['an editor', true], ['a viewer', false]])('%s reads the rule and who can change it, and gets nothing to press', async (_who, canEdit) => {
  const view = render(header(channelOn(branch, () => 'none'), false, canEdit))
  const there = await line(await menu())
  expect(there).toHaveTextContent("Assistants' changes land here without asking. Only the model's owner can change this, on Main.")
  expect(item()).toBeNull()
  view.unmount()
  render(header(channelOn(null, () => 'each_step'), false, canEdit))
  expect(await line(await menu())).toHaveTextContent("On branches, assistants ask before each change. Only the model's owner can change this.")
  expect(item()).toBeNull()
})

test.each(['nothing', 'refused'] as const)('says it could not check when the server answers with %s', async (says) => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  render(header(channelOn(branch, () => says), false))
  expect(await line(await menu())).toHaveTextContent("Couldn't check whether assistants ask before each change here.")
})

test('a rule read earlier is not claimed once it can no longer be read', async () => {
  let now: Says = 'none'
  const channel = channelOn(branch, () => now)
  let release!: () => void
  const retry = new Promise<void>((resolve) => { release = resolve })
  const failing: BranchChannel = {
    ...channel,
    request: async (msg) => {
      if (now === 'refused') throw new Error('offline')
      if (now === 'each_step') await retry
      return channel.request(msg)
    },
  }
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  render(header(failing, null))
  const open = await menu()
  expect(await within(open).findByText("Assistants' changes land here without asking.")).toBeVisible()
  now = 'refused'
  fireEvent(window, new Event('focus'))
  expect(await within(open).findByText("Couldn't check whether assistants ask before each change here.")).toBeVisible()
  expect(open).not.toHaveTextContent('without asking')

  now = 'each_step'
  fireEvent.click(within(open).getByRole('button', { name: 'Retry' }))
  expect(await within(open).findByTestId('branch-list-refreshing')).toBeVisible()
  expect(within(open).queryByTestId('branch-approval-rule')).toBeNull()
  expect(open).not.toHaveTextContent('without asking')
  await act(async () => { release() })
  expect(await line(open)).toHaveTextContent('Assistants ask before each change here.')
})

test('Main keeps its branch rows during a refresh but waits for the new rule', async () => {
  let now: Says = 'none'
  const channel = channelOn(null, () => now)
  let release!: () => void
  const refresh = new Promise<void>((resolve) => { release = resolve })
  const delayed: BranchChannel = {
    ...channel,
    request: async (msg) => {
      if (now === 'each_step') await refresh
      return channel.request(msg)
    },
  }
  render(header(delayed, null))
  const open = await menu()
  expect(await line(open)).toHaveTextContent('without asking')
  now = 'each_step'
  fireEvent(window, new Event('focus'))
  expect(await within(open).findByTestId('branch-list-refreshing')).toBeVisible()
  expect(within(open).getByTestId('branch-row')).toHaveTextContent('Playground')
  expect(within(open).queryByTestId('branch-approval-rule')).toBeNull()
  await act(async () => { release() })
  expect(await line(open)).toHaveTextContent('On branches, assistants ask before each change.')
})

test('a closed branch says nothing about it', async () => {
  render(header(channelOn({ ...branch, state: 'closed' }, () => 'none'), false))
  const open = await menu()
  await within(open).findByText('Main')
  expect(within(open).queryByTestId('branch-approval-rule')).toBeNull()
})
