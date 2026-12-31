/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { DEFAULT_SETTINGS, asRevision, planCommit, withUpgradePolicy, type Changeset, type Command, type ModelState } from '@permitzip/bim-kernel'
import { BranchService, InMemoryBranchRegistry, InMemoryCommitStore, storeHistory, type BranchRequest, type BranchServerMessage } from '@permitzip/bim-sync'
import { MutinyThemeProvider, mutinyDarkTheme, mutinyDefaultTheme } from '@permitzip/bim-ui'
import { versionEntries } from '../src/contracts/building-model/branch-versions'
import { SavedRevisionPlayback } from '../src/editor/versions/SavedRevisionPlayback'
import { STAGE_PLAYBACK_LIMIT } from '../src/editor/versions/saved-stage-evidence'

const modelId = 'stage-playback-sample'
const memberIds = ['wall-a', 'slab-a']
const now = () => '2026-01-01T00:00:00.000Z'
const outline = [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 2400 }, { x: 0, y: 2400 }]

async function fixture(keepHistory = true) {
  let head: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: 'metric' } }
  const history: Changeset[] = []
  const commit = (command: Command) => {
    const decided = withUpgradePolicy(() => true, () =>
      planCommit(head, [], { idempotencyKey: 'saved-stage-' + head.revision, baseRevision: head.revision, actor: { id: 'editor', name: 'Editor', kind: 'human' }, command }, now),
    )
    if (!decided.ok) throw new Error(decided.error.message)
    head = decided.model
    history.push(decided.changeset)
  }
  const registry = new InMemoryBranchRegistry(now)
  const save = (name: string) => registry.saveVersion({ modelId, revision: head.revision, name, savedBy: 'editor' })
  commit({ type: 'create_level', levelId: 'L1', name: 'L1', elevationMm: 0 })
  commit({ type: 'create_element', elementId: 'wall-a', kind: 'wall', levelId: 'L1', placement: { kind: 'line', start: outline[0]!, end: outline[1]! } })
  commit({ type: 'add_construction_stage', stageId: 'shell', name: 'Shell', plannedStart: '2027-01-05', plannedFinish: '2027-02-20' })
  commit({ type: 'add_construction_stage', stageId: 'inside', name: 'Inside' })
  commit({ type: 'set_construction_stage', elementIds: ['wall-a'], stageId: 'shell' })
  const before = await save('Before slab')
  commit({ type: 'create_element', elementId: 'slab-a', kind: 'slab', levelId: 'L1', placement: { kind: 'area', outline } })
  commit({ type: 'set_construction_stage', elementIds: ['slab-a'], stageId: 'shell' })
  const shared = await save('Both in shell')
  commit({ type: 'edit_construction_stage', stageId: 'shell', name: 'Shell revised', plannedFinish: '2027-03-10' })
  commit({ type: 'reorder_construction_stages', stageIds: ['inside', 'shell'] })
  commit({ type: 'set_construction_stage', elementIds: ['wall-a'], stageId: 'inside' })
  const moved = await save('Wall moved to inside')
  commit({ type: 'set_construction_stage', elementIds: ['slab-a'], stageId: null })
  const cleared = await save('Slab assignment cleared')
  commit({ type: 'edit_construction_stage', stageId: 'inside', name: 'Live name, not saved' })
  const store = new InMemoryCommitStore(head, keepHistory ? history : [])
  const service = new BranchService({ modelId, registry, history: storeHistory(store) })
  const request = jest.fn((msg: BranchRequest) => service.handle({ ...msg, requestId: 'stage-playback-test' }, { actorId: 'reviewer', canWrite: false }))
  const entries = versionEntries({
    head: head.revision,
    saved: [...await registry.versions(modelId), { ...before, versionId: 'other', modelId: 'another-copy', name: 'Other copy' }],
    issued: [{ issueId: 'first', name: 'Issued sheets', modelRevision: 7, issuedAt: now() }],
  })
  const props = { modelId, selectedIds: memberIds, entries, channel: { request, branchesAvailable: () => true, branch: () => null }, connected: true, historySupported: true, confirmedHead: () => head }
  const select = (name: string) => {
    const entry = entries.find((candidate) => candidate.label === name)
    if (!entry) throw new Error('Fixture did not save ' + name)
    fireEvent.change(screen.getByRole('combobox', { name: 'Saved revision' }), { target: { value: entry.key } })
  }
  const selectCompareFrom = (name: string) => {
    const entry = entries.find((candidate) => candidate.label === name)
    if (!entry) throw new Error('Fixture did not save ' + name)
    fireEvent.change(screen.getByRole('combobox', { name: 'Compare from' }), { target: { value: entry.key } })
  }
  return { head, history, store, registry, before, shared, moved, cleared, props, request, select, selectCompareFrom }
}

const cell = (id: string) => within(screen.getByText(new RegExp(id + '$'), { selector: 'dt' }).parentElement!)

test.each(['light', 'dark'] as const)('plays exact stage assignments and definitions in %s without changing head or adding saves', async (colorScheme) => {
  const { head, history, store, registry, before, shared, moved, cleared, props, request, select } = await fixture()
  render(<MutinyThemeProvider colorScheme={colorScheme}><SavedRevisionPlayback {...props} /></MutinyThemeProvider>)
  const region = screen.getByRole('region', { name: 'Saved construction stage playback' })
  const themed = region.closest<HTMLElement>('[data-mutiny-root]')
  expect(themed?.dataset.mutinyScheme).toBe(colorScheme)
  expect(themed?.style.getPropertyValue('--mutiny-surface')).toBe((colorScheme === 'dark' ? mutinyDarkTheme : mutinyDefaultTheme).colors.surface)
  expect(screen.queryByRole('option', { name: /Other copy|Issued sheets|Now/ })).toBeNull()
  expect(request).not.toHaveBeenCalled()

  select('Before slab')
  await screen.findByText('Construction stage assignments at saved revision ' + before.revision)
  expect(cell('wall-a').getByText('Shell')).toBeVisible()
  expect(cell('wall-a').getByText('Planned start 2027-01-05')).toBeVisible()
  expect(cell('slab-a').getByText('Not present at this revision')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Newer' }))
  await screen.findByText('Construction stage assignments at saved revision ' + shared.revision)
  expect(cell('wall-a').getByText('Shell')).toBeVisible()
  expect(cell('slab-a').getByText('Shell')).toBeVisible()
  expect(cell('slab-a').getByText('Planned finish 2027-02-20')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Newer' }))
  await screen.findByText('Construction stage assignments at saved revision ' + moved.revision)
  expect(cell('wall-a').getByText('Inside')).toBeVisible()
  expect(cell('wall-a').getByText('inside · Saved order 0')).toBeVisible()
  expect(cell('slab-a').getByText('Shell revised')).toBeVisible()
  expect(cell('slab-a').getByText('shell · Saved order 1')).toBeVisible()
  expect(cell('slab-a').getByText('Planned finish 2027-03-10')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Newer' }))
  await screen.findByText('Construction stage assignments at saved revision ' + cleared.revision)
  expect(cell('wall-a').getByText('Inside')).toBeVisible()
  expect(cell('slab-a').getByText('No assignment recorded')).toBeVisible()
  expect(screen.queryByText('Live name, not saved')).toBeNull()
  expect(region).toHaveTextContent('Showing 2 selected elements. Other elements were not assessed.')
  expect(request.mock.calls.map(([r]) => r)).toEqual([
    [before.revision, memberIds], [before.revision, ['shell']],
    [shared.revision, memberIds], [shared.revision, ['shell']],
    [moved.revision, memberIds], [moved.revision, ['inside', 'shell']],
    [cleared.revision, memberIds], [cleared.revision, ['inside']],
  ].map(([revision, ids]) => ({ type: 'state_at', revision, ids })))
  expect(await store.head()).toBe(head)
  expect(await store.changesSince(0)).toEqual(history)
  expect(await registry.versions(modelId)).toHaveLength(4)
})

test('one wall shares the same navigation and does not request geometry twice', async () => {
  const { before, props, request, select } = await fixture()
  render(<SavedRevisionPlayback {...props} wallId="wall-a" selectedIds={['wall-a']} />)
  select('Before slab')
  expect(await screen.findByText('Shell')).toBeVisible()
  expect(screen.getByText('Centreline length')).toBeVisible()
  expect(request.mock.calls.map(([r]) => r)).toEqual([
    { type: 'state_at', revision: before.revision, ids: ['wall-a'] },
    { type: 'state_at', revision: before.revision, ids: ['shell'] },
  ])
})

test('limits the historical scan to explicit selected ids and reports the rest as unevaluated', async () => {
  const { props, request, select } = await fixture()
  const selectedIds = [...memberIds, ...Array.from({ length: STAGE_PLAYBACK_LIMIT }, (_, n) => 'selection-' + n)]
  render(<SavedRevisionPlayback {...props} selectedIds={selectedIds} />)
  select('Before slab')
  expect(await screen.findByText(/2 more selected elements were not read/)).toBeVisible()
  expect(request.mock.calls[0]?.[0]).toMatchObject({ type: 'state_at', ids: selectedIds.slice(0, STAGE_PLAYBACK_LIMIT) })
  expect(screen.queryByText('selection-' + (STAGE_PLAYBACK_LIMIT - 1))).toBeNull()
})

test('missing history never appears as no assignments', async () => {
  const { props, before, select } = await fixture(false)
  render(<SavedRevisionPlayback {...props} />)
  select('Before slab')
  await screen.findByText('Revision ' + before.revision + ' unavailable')
  expect(screen.queryByText('No assignment recorded')).toBeNull()
  expect(screen.queryByText('Not present at this revision')).toBeNull()
  expect(screen.getByText(/history back to version/)).toBeVisible()
})

test.each(['revision', 'malformed'])('keeps a confirmed assignment when saved details fail (%s)', async (failure) => {
  const { props, shared, head, select } = await fixture()
  const request = jest.fn(async (msg: BranchRequest): Promise<BranchServerMessage> => {
    if (msg.type !== 'state_at') throw new Error('Expected only historical reads')
    if (msg.ids.includes('shell') && failure === 'malformed') {
      return { type: 'state_at_result', requestId: 'bad', revision: Number(msg.revision), elements: null } as unknown as BranchServerMessage
    }
    if (msg.ids.includes('shell')) return { type: 'state_at_result', requestId: 'bad', revision: Number(msg.revision) + 1, elements: { shell: head.elements.shell! } }
    const wall = head.elements['wall-a']
    if (wall?.kind !== 'wall') throw new Error('Missing fixture wall')
    return { type: 'state_at_result', requestId: 'read', revision: Number(msg.revision), elements: { 'wall-a': { ...wall, constructionStageId: 'shell' } } }
  })
  render(<SavedRevisionPlayback {...props} channel={{ ...props.channel, request }} />)
  select('Both in shell')
  await screen.findByText('Construction stage assignments at saved revision ' + shared.revision)
  expect(cell('wall-a').getByText('Assignment to shell recorded. Saved stage details unavailable.')).toBeVisible()
  expect(cell('slab-a').getByText('Saved element unreadable')).toBeVisible()
  expect(screen.queryByText('Shell revised')).toBeNull()
  expect(screen.queryByText('No assignment recorded')).toBeNull()
})

test('an old channel cannot publish late stage details after the model changes', async () => {
  const { props, head, select } = await fixture()
  let finish: ((msg: BranchServerMessage) => void) | undefined
  const request = jest.fn(async (msg: BranchRequest): Promise<BranchServerMessage> => {
    if (msg.type === 'state_at' && msg.ids.includes('shell')) return new Promise((ok) => { finish = ok })
    return props.channel.request(msg)
  })
  const mounted = render(<SavedRevisionPlayback {...props} channel={{ ...props.channel, request }} />)
  await act(async () => select('Both in shell'))
  expect(finish).toBeDefined()
  mounted.rerender(<SavedRevisionPlayback {...props} confirmedHead={() => ({ ...head, modelId: 'another-copy' })} />)
  await screen.findByText('Connect to this exact model before reading its history.')
  await act(async () => { finish?.({ type: 'state_at_result', requestId: 'old', revision: 7, elements: { shell: head.elements.shell! } }) })
  expect(screen.queryByText('Shell revised')).toBeNull()
})

test('an older server can still play the wall but never claims that stages are unassigned', async () => {
  const { props, request, select } = await fixture()
  const rendered = render(<SavedRevisionPlayback {...props} stagesSupported={false} />)
  expect(screen.getByText("This model server doesn't support construction stage records.")).toBeVisible()
  expect(screen.queryByRole('combobox', { name: 'Saved revision' })).toBeNull()
  expect(request).not.toHaveBeenCalled()

  rendered.rerender(<SavedRevisionPlayback {...props} stagesSupported={false} wallId="wall-a" selectedIds={['wall-a']} />)
  select('Before slab')
  expect(await screen.findByText('Centreline length')).toBeVisible()
  expect(request).toHaveBeenCalledTimes(1)
  expect(screen.getByText("This model server doesn't support construction stage records.")).toBeVisible()
  expect(screen.queryByText('No assignment recorded')).toBeNull()
})

test.each(['light', 'dark'] as const)('compares two saved revisions and filters to stage changed only in %s without mutating head', async (colorScheme) => {
  const { head, history, store, registry, shared, moved, props, select, selectCompareFrom } = await fixture()
  render(<MutinyThemeProvider colorScheme={colorScheme}><SavedRevisionPlayback {...props} /></MutinyThemeProvider>)

  select('Wall moved to inside')
  await screen.findByText('Construction stage assignments at saved revision ' + moved.revision)

  selectCompareFrom('Both in shell')
  await screen.findByText(new RegExp(`Stage comparison · Rev ${shared.revision} \\(Both in shell\\) → Rev ${moved.revision} \\(Wall moved to inside\\)`))
  expect(screen.getByText('1 changed · 1 unchanged')).toBeVisible()
  expect(cell('wall-a').getByText('Stage changed')).toBeVisible()
  expect(cell('wall-a').getByText('Shell')).toBeVisible()
  expect(cell('wall-a').getByText('Inside')).toBeVisible()
  expect(cell('slab-a').getByText('Unchanged')).toBeVisible()
  expect(cell('slab-a').getByText('Shell')).toBeVisible()
  expect(cell('slab-a').getByText('Shell revised')).toBeVisible()

  // Toggle "Stage changed only" ON: only wall-a remains visible, while counts stay honest.
  const toggle = screen.getByRole('switch', { name: 'Stage changed only' })
  fireEvent.click(toggle)
  expect(screen.getByText('1 changed · 1 unchanged')).toBeVisible()
  expect(screen.getByText(/Showing 1 of 2 selected elements/)).toBeVisible()
  expect(cell('wall-a').getByText('Stage changed')).toBeVisible()
  expect(screen.queryByText(/slab-a$/, { selector: 'dt' })).toBeNull()

  // Toggle OFF: both rows come back.
  fireEvent.click(toggle)
  expect(screen.getByText(/Showing 2 of 2 selected elements/)).toBeVisible()
  expect(cell('slab-a').getByText('Unchanged')).toBeVisible()

  // Comparing a revision with itself shows 0 changed and a clear empty state when filtered.
  selectCompareFrom('Wall moved to inside')
  await screen.findByText('0 changed · 2 unchanged')
  fireEvent.click(toggle)
  expect(screen.getByText(`No selected elements changed stage between revision ${moved.revision} and revision ${moved.revision}.`)).toBeVisible()

  expect(await store.head()).toBe(head)
  expect(await store.changesSince(0)).toEqual(history)
  expect(await registry.versions(modelId)).toHaveLength(4)
})

test('comparison shows Not in model, No stage stored, unread honesty, cap honesty, and preserves single-wall geometry', async () => {
  const { before, cleared, head, props, select, selectCompareFrom } = await fixture()
  // 1) Absent -> unassigned transition + single-wall geometry preservation.
  const { unmount } = render(<SavedRevisionPlayback {...props} wallId="wall-a" selectedIds={memberIds} />)
  select('Slab assignment cleared')
  await screen.findByText('Construction stage assignments at saved revision ' + cleared.revision)
  expect(screen.getByText('Centreline length')).toBeVisible()

  selectCompareFrom('Before slab')
  await screen.findByText(new RegExp(`Stage comparison · Rev ${before.revision}`))
  // Single-wall geometry remains visible alongside stage comparison.
  expect(screen.getByText('Centreline length')).toBeVisible()
  expect(screen.getByText('2 changed · 0 unchanged')).toBeVisible()
  expect(cell('wall-a').getByText('Shell')).toBeVisible()
  expect(cell('wall-a').getByText('Inside')).toBeVisible()
  expect(cell('slab-a').getByText('Not in model')).toBeVisible()
  expect(cell('slab-a').getByText('No stage stored')).toBeVisible()
  unmount()

  // 2) Unread element fails closed (never counted as unchanged) + 40-element cap honesty.
  const extraIds = [...memberIds, ...Array.from({ length: STAGE_PLAYBACK_LIMIT }, (_, n) => 'extra-' + n)]
  const request = jest.fn(async (msg: BranchRequest): Promise<BranchServerMessage> => {
    if (msg.type !== 'state_at') throw new Error('Expected state_at')
    const base = await props.channel.request(msg)
    if (base.type === 'state_at_result' && Number(msg.revision) === cleared.revision && Object.hasOwn(base.elements, 'slab-a')) {
      const elements = { ...base.elements }
      delete elements['slab-a']
      return { ...base, elements }
    }
    return base
  })
  render(<SavedRevisionPlayback {...props} selectedIds={extraIds} channel={{ ...props.channel, request }} />)
  select('Slab assignment cleared')
  await screen.findByText('Construction stage assignments at saved revision ' + cleared.revision)
  selectCompareFrom('Before slab')
  await screen.findByText(new RegExp(`Stage comparison · Rev ${before.revision}`))
  expect(screen.getByText(/1 unreadable/)).toBeVisible()
  expect(screen.getByText(/2 more selected elements were not read/)).toBeVisible()
  expect(screen.getByText(/Some selected elements could not be read/)).toBeVisible()
  expect(cell('slab-a').getAllByText('History not readable').length).toBeGreaterThanOrEqual(2)

  // Toggling "Stage changed only" hides slab-a from the changed list but preserves the explicit unreadable alert & count.
  fireEvent.click(screen.getByRole('switch', { name: 'Stage changed only' }))
  expect(screen.getByText(/1 unreadable/)).toBeVisible()
  expect(screen.getByText(/Some selected elements could not be read/)).toBeVisible()
  expect(screen.queryByText(/slab-a$/, { selector: 'dt' })).toBeNull()
  expect(head.revision).toBeGreaterThan(0)
})
