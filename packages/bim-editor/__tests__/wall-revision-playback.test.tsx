/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, asRevision, lengthText, planCommit, withUpgradePolicy, type Changeset, type Command, type ModelState } from '@permitzip/bim-kernel'
import { BranchService, InMemoryBranchRegistry, InMemoryCommitStore, storeHistory, type BranchRequest, type BranchServerMessage } from '@permitzip/bim-sync'
import { MutinyThemeProvider, mutinyDarkTheme, mutinyDefaultTheme } from '@permitzip/bim-ui'
import { versionEntries } from '../src/contracts/building-model/branch-versions'
import { SavedRevisionPlayback } from '../src/editor/versions/SavedRevisionPlayback'

const modelId = 'playback-sample'
const wallId = 'wall-a'
const now = () => '2026-01-01T00:00:00.000Z'

async function fixture(keepHistory = true) {
  let head: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: 'metric' } }
  const history: Changeset[] = []
  const commit = (command: Command) => {
    const decided = withUpgradePolicy(() => true, () =>
      planCommit(head, [], { idempotencyKey: `sample-${head.revision}`, baseRevision: head.revision, actor: { id: 'editor', name: 'Editor', kind: 'human' }, command }, now),
    )
    if (!decided.ok) throw new Error(decided.error.message)
    head = decided.model
    history.push(decided.changeset)
  }
  const registry = new InMemoryBranchRegistry(now)
  const save = (name: string) => registry.saveVersion({ modelId, revision: head.revision, name, savedBy: 'editor' })
  commit({ type: 'create_level', levelId: 'L1', name: 'L1', elevationMm: 0 })
  await save('Before wall')
  commit({ type: 'create_element', elementId: wallId, kind: 'wall', levelId: 'L1', placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } } })
  await save('Wall added')
  commit({ type: 'move_wall', wallId, delta: { x: 300, y: 600 } })
  await save('Wall moved')
  const store = new InMemoryCommitStore(head, keepHistory ? history : [])
  const service = new BranchService({ modelId, registry, history: storeHistory(store) })
  const request = jest.fn((msg: BranchRequest) => service.handle({ ...msg, requestId: 'playback-test' }, { actorId: 'reviewer', canWrite: false }))
  const entries = versionEntries({
    head: head.revision,
    saved: [...await registry.versions(modelId), { versionId: 'other', modelId: 'another-copy', revision: 1, name: 'Other copy', savedBy: 'editor', savedAt: now() }],
    issued: [{ issueId: 'first', name: 'Issued sheets', modelRevision: 2, issuedAt: now() }],
  })
  const props = { modelId, wallId, entries, channel: { request, branchesAvailable: () => true, branch: () => null }, connected: true, historySupported: true, confirmedHead: () => head }
  const select = (name: string) => {
    const entry = entries.find((candidate) => candidate.label === name)
    if (!entry) throw new Error(`Fixture didn't save ${name}`)
    fireEvent.change(screen.getByRole('combobox', { name: 'Saved revision' }), { target: { value: entry.key } })
  }
  return { head, store, registry, props, request, select }
}

test.each(['light', 'dark'] as const)('plays saved wall facts in %s without moving head, even for a view-only reviewer', async (colorScheme) => {
  const { head, store, registry, props, request, select } = await fixture()
  render(<MutinyThemeProvider colorScheme={colorScheme}><SavedRevisionPlayback {...props} /></MutinyThemeProvider>)
  const region = screen.getByRole('region', { name: 'Saved wall playback' })
  const themed = region.closest<HTMLElement>('[data-mutiny-root]')
  expect(themed?.dataset.mutinyScheme).toBe(colorScheme)
  expect(themed?.style.getPropertyValue('--mutiny-surface')).toBe((colorScheme === 'dark' ? mutinyDarkTheme : mutinyDefaultTheme).colors.surface)
  expect(region.textContent).toContain(`Model ${modelId} · Wall ${wallId}`)
  expect(screen.queryByRole('option', { name: /Other copy|Issued sheets|Now/ })).toBeNull()
  expect(request).not.toHaveBeenCalled()

  select('Wall moved')
  await screen.findByText('Saved revision 3')
  expect(screen.getByText('End in model coordinates').nextElementSibling?.textContent).toBe(`X ${lengthText(3300, 'metric')}, Y ${lengthText(600, 'metric')}`)
  fireEvent.click(screen.getByRole('button', { name: 'Older' }))
  await screen.findByText('Saved revision 2')
  expect(screen.getByText('End in model coordinates').nextElementSibling?.textContent).toBe(`X ${lengthText(3000, 'metric')}, Y ${lengthText(0, 'metric')}`)
  fireEvent.click(screen.getByRole('button', { name: 'Older' }))
  await screen.findByText('The wall was not present at saved revision 1.')
  expect(screen.queryByText('End in model coordinates')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Newer' }))
  await screen.findByText('Saved revision 2')
  expect(request.mock.calls.map(([r]) => r)).toEqual([3, 2, 1, 2].map((revision) => ({ type: 'state_at', revision, ids: [wallId] })))
  expect(await store.head()).toBe(head)
  expect((await store.changesSince(0)).map((c) => c.revision)).toEqual([1, 2, 3])
  expect(await registry.versions(modelId)).toHaveLength(3)
})

test('preserves the authority refusal when the saved snapshot cannot be read', async () => {
  const { props, select } = await fixture(false)
  render(<SavedRevisionPlayback {...props} />)
  select('Wall added')
  await screen.findByText("The history back to version 2 is no longer kept, so it can't be compared.")
  expect(screen.queryByText(/wall was not present/)).toBeNull()
  expect(screen.queryByText('End in model coordinates')).toBeNull()
})

test('does not request unsupported history, old versions or a mismatched model', async () => {
  const { props, head, request, select } = await fixture()
  const rendered = render(<SavedRevisionPlayback {...props} historySupported={false} />)
  expect(screen.getByRole('status')).toHaveTextContent("doesn't support revision history reads")
  expect(screen.queryByRole('combobox')).toBeNull()
  rendered.rerender(<SavedRevisionPlayback {...props} confirmedHead={() => ({ ...head, modelId: 'another-copy' })} />)
  select('Wall added')
  await screen.findByText('Connect to this exact model before reading its history.')
  rendered.rerender(<SavedRevisionPlayback {...props} confirmedHead={() => ({ ...head, revision: asRevision(123) })} />)
  await screen.findByText('Playback reads the last 120 revisions. This saved version is older.')
  expect(request).not.toHaveBeenCalled()
})

test('a replaced channel cannot paint late evidence, and a mismatched revision stays unread', async () => {
  const { props, head, select } = await fixture()
  const wall = head.elements[wallId]
  if (!wall) throw new Error('Missing fixture wall.')
  let complete: ((answer: BranchServerMessage) => void) | undefined
  const first = jest.fn(() => new Promise<BranchServerMessage>((resolve) => { complete = resolve }))
  const second = jest.fn(async (): Promise<BranchServerMessage> => ({ type: 'state_at_result', requestId: 'new', revision: 3, elements: { [wallId]: wall } }))
  const rendered = render(<SavedRevisionPlayback {...props} channel={{ ...props.channel, request: first }} />)
  select('Wall added')
  rendered.rerender(<SavedRevisionPlayback {...props} channel={{ ...props.channel, request: second }} />)
  await screen.findByText("The model server didn't return the requested wall and revision.")
  await act(async () => { complete?.({ type: 'state_at_result', requestId: 'old', revision: 2, elements: { [wallId]: wall } }) })
  expect(screen.queryByText('End in model coordinates')).toBeNull()
  expect(screen.queryByText('Saved revision 2')).toBeNull()
})
