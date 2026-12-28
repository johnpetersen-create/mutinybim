/** @jest-environment jsdom */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import type { SavedVersion } from '@permitzip/bim-kernel'
import type { BranchRequest, BranchServerMessage } from '@permitzip/bim-sync'
import { MutinyThemeProvider, mutinyDarkTheme, mutinyDefaultTheme, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { EditorHostProvider } from '../src/host'
import { browserReviewPreferences, createLocalEditorHost, memoryPreferences } from '../src/host/local'
import { versionEntries } from '../src/contracts/building-model/branch-versions'
import { ModelStore } from '../src/editor/model-store'
import { VersionsDialog } from '../src/editor/versions/VersionsDialog'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'

// The sibling change-classification panel belongs to an optional host service.
jest.mock('../src/editor/versions/ChangeKind', () => ({ useChangeKindSlot: () => () => null }))

function SharedOverlays({ children }: { readonly children: ReactNode }) {
  const root = useMutinyPortalContainer()
  return <PortalContainerProvider container={root}>{children}</PortalContainerProvider>
}

const modelId = 'example-model'
const projectId = 'example-project'
const saved = (revision: number, model = modelId): SavedVersion => ({
  versionId: `version-${revision}`, modelId: model, revision, name: `Checkpoint ${revision}`, savedBy: 'designer', savedAt: '2026-01-01T00:00:00Z',
})

function fixture(preferences = memoryPreferences(), progress: 'tab' | 'browser' = 'tab') {
  const store = new ModelStore()
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000' })
  const refresh = jest.fn()
  const changed = jest.fn()
  let liveVersions = [saved(10)]
  let stillCurrent = true
  const request = jest.fn(async (_query: BranchRequest): Promise<BranchServerMessage> => ({
    type: 'versions', requestId: 'reviewer-test', head: 20, versions: liveVersions,
  }))
  const channel = { request, branchesAvailable: () => true, branch: () => null }
  const scene = ({ user = 'reviewer-a', colorScheme = 'light', histories = liveVersions, currentModel = modelId,
    project = projectId, stale = false, authenticated = true, accountMain }: {
      user?: string; colorScheme?: 'light' | 'dark'; histories?: readonly SavedVersion[]; currentModel?: string; project?: string; stale?: boolean; authenticated?: boolean
      accountMain?: string
    } = {}) => (
    <EditorHostProvider host={{
      ...host, preferences, identity: { userId: user, displayName: 'Reviewer' },
      capabilities: { ...host.capabilities, ...(authenticated ? accountMain
        ? { reviewerProgress: 'account' as const, accountReviewModelId: accountMain } : { reviewerProgress: progress } : {}) },
    }}>
      <MutinyThemeProvider colorScheme={colorScheme}><SharedOverlays>
        <VersionsDialog
          modelId={currentModel} projectId={project} channel={channel} store={store} onOpenChange={changed}
          state={{ status: 'ready', entries: versionEntries({
            head: 20, saved: histories, issued: [{ issueId: 'issue-20', name: 'Issued drawing', modelRevision: 20, issuedAt: '2026-01-01T00:00:00Z' }],
          }), issuedError: null, savedListStale: stale }}
          cantEditReason="This reviewer can view the model only." onRetry={refresh} onSaveVersion={changed} onNewBranchFrom={changed}
          reviewChannelIsCurrent={(askedChannel, askedModel) => stillCurrent && askedChannel === channel && askedModel === currentModel}
        />
      </SharedOverlays></MutinyThemeProvider>
    </EditorHostProvider>
  )
  return {
    scene, request, changed, refresh,
    update: (...versions: SavedVersion[]) => { liveVersions = versions },
    disconnect: () => { stillCurrent = false },
  }
}

test.each(['light', 'dark'] as const)('private catch-up stays separate for two reviewers, in %s mode', async (colorScheme) => {
  const { scene, changed, request, update } = fixture()
  const { rerender } = render(scene({ colorScheme }))
  const panel = () => within(screen.getByRole('region', { name: 'Your version catch-up' }))
  const themeRoot = screen.getByRole('region', { name: 'Your version catch-up' }).closest<HTMLElement>('[data-mutiny-root]')
  expect(themeRoot?.dataset.mutinyScheme).toBe(colorScheme)
  expect(themeRoot?.style.getPropertyValue('--mutiny-surface')).toBe((colorScheme === 'dark' ? mutinyDarkTheme : mutinyDefaultTheme).colors.surface)
  expect(panel().getByRole('status')).toHaveTextContent("You haven't marked a version reviewed yet.")
  expect(panel().getByText(/lost on reload/)).toBeVisible()
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(panel().getByRole('button', { name: 'Mark revision 10 reviewed up to here' }))
  await panel().findByText('Reviewed up to revision 10 · Checkpoint 10')
  expect(request.mock.calls).toEqual([[{ type: 'version_list' }]])

  update(saved(10), saved(12), saved(14), saved(17, 'another-model'))
  rerender(scene({ colorScheme }))
  expect(panel().getByRole('status')).toHaveTextContent('2 newer versions since you last reviewed.')
  fireEvent.click(panel().getByRole('button', { name: 'Jump to earliest newer version' }))
  expect(document.activeElement).toHaveTextContent('Checkpoint 12')
  fireEvent.click(panel().getByRole('button', { name: 'Go to your reviewed version' }))
  expect(document.activeElement).toHaveTextContent('Checkpoint 10')
  expect(request).toHaveBeenCalledTimes(1)
  expect(changed).not.toHaveBeenCalled()

  rerender(scene({ user: 'reviewer-b', colorScheme }))
  expect(panel().getByRole('status')).toHaveTextContent("You haven't marked a version reviewed yet.")
  fireEvent.click(panel().getByRole('button', { name: 'Mark revision 14 reviewed up to here' }))
  await panel().findByText('Reviewed up to revision 14 · Checkpoint 14')
  rerender(scene({ colorScheme }))
  expect(panel().getByRole('status')).toHaveTextContent('Reviewed up to revision 10')

  rerender(scene({ colorScheme, project: 'another-project' }))
  expect(panel().getByRole('status')).toHaveTextContent("You haven't marked a version reviewed yet.")
  rerender(scene({ colorScheme, currentModel: 'another-model' }))
  expect(panel().getByRole('status')).toHaveTextContent("You haven't marked a version reviewed yet.")
})

test('a removed marker or cached version list does not invent a catch-up count', async () => {
  const { scene, update, disconnect, request } = fixture()
  const { rerender } = render(scene())
  const panel = () => within(screen.getByRole('region', { name: 'Your version catch-up' }))
  fireEvent.click(panel().getByRole('button', { name: 'Mark revision 10 reviewed up to here' }))
  await panel().findByText('Reviewed up to revision 10 · Checkpoint 10')
  update(saved(12))
  rerender(scene())
  expect(panel().getByRole('status')).toHaveTextContent("Your marked saved version isn't available.")
  expect(panel().queryByRole('button', { name: /Jump to earliest/ })).toBeNull()
  expect(panel().queryByRole('button', { name: 'Go to your reviewed version' })).toBeNull()
  rerender(scene({ stale: true }))
  expect(panel().getByRole('status')).toHaveTextContent('Saved versions are not current.')
  expect(panel().queryByRole('button', { name: /Mark revision/ })).toBeNull()
  disconnect()
  rerender(scene())
  expect(panel().getByRole('status')).toHaveTextContent('Saved versions are not current.')
  expect(request).toHaveBeenCalledTimes(1)
})

test('only the configured Main model uses account progress and other scopes remain separate and tab-only', async () => {
  const { scene, update } = fixture()
  const { rerender } = render(scene({ accountMain: modelId }))
  const panel = () => within(screen.getByRole('region', { name: 'Your version catch-up' }))
  expect(panel().getByText(/Only your account sees this marker/)).toBeVisible()
  fireEvent.click(panel().getByRole('button', { name: 'Mark revision 10 reviewed up to here' }))
  await panel().findByText('Reviewed up to revision 10 · Checkpoint 10')
  const branch = 'test-branch'
  update(saved(5, branch))
  rerender(scene({ accountMain: modelId, currentModel: branch }))
  expect(panel().getByText(/lost on reload/)).toBeVisible()
  expect(panel().getByText("You haven't marked a version reviewed yet.")).toBeVisible()
  expect(panel().queryByRole('button', { name: 'Go to your reviewed version' })).toBeNull()
})

test('a checkpoint superseded before clicking is not marked, and anonymous hosts never offer the control', async () => {
  const { scene, update, request } = fixture()
  const { rerender } = render(scene({ authenticated: false, user: 'local-user' }))
  expect(screen.queryByRole('region', { name: 'Your version catch-up' })).toBeNull()
  expect(request).not.toHaveBeenCalled()
  rerender(scene())
  update(saved(10), saved(14))
  fireEvent.click(screen.getByRole('button', { name: 'Mark revision 10 reviewed up to here' }))
  await screen.findByText('The saved versions changed. Refresh the list before marking one reviewed.')
  expect(screen.queryByText(/Reviewed up to/)).toBeNull()
})

test('a late version answer cannot mark either reviewer after the person changes', async () => {
  const { scene, request } = fixture()
  let answer: ((value: BranchServerMessage) => void) | undefined
  request.mockImplementationOnce(() => new Promise<BranchServerMessage>((resolve) => { answer = resolve }))
  const { rerender } = render(scene())
  fireEvent.click(screen.getByRole('button', { name: 'Mark revision 10 reviewed up to here' }))
  rerender(scene({ user: 'reviewer-b' }))
  await act(async () => { answer?.({ type: 'versions', requestId: 'earlier-reviewer', head: 10, versions: [saved(10)] }) })
  expect(screen.queryByText(/Reviewed up to/)).toBeNull()
  rerender(scene())
  expect(screen.queryByText(/Reviewed up to/)).toBeNull()
})

test('the local editor keeps each person\'s marker in this browser, apart from other people and other preferences', async () => {
  const storage = window.localStorage
  storage.clear()
  const first = fixture(browserReviewPreferences(memoryPreferences(), () => storage), 'browser')
  const { unmount } = render(first.scene())
  const panel = () => within(screen.getByRole('region', { name: 'Your version catch-up' }))
  expect(panel().getByText(/stays in this browser/)).toBeVisible()
  fireEvent.click(panel().getByRole('button', { name: 'Mark revision 10 reviewed up to here' }))
  await panel().findByText('Reviewed up to revision 10 · Checkpoint 10')
  const keys = Object.keys(storage)
  expect(keys).toHaveLength(1)
  expect(keys[0]).toContain('reviewer-a')
  expect(JSON.parse(storage.getItem(keys[0] ?? '') ?? 'null')).toEqual({ marker: { versionId: 'version-10', revision: 10 } })
  unmount()

  // A reload: a new tab-memory store, the same browser storage.
  const again = fixture(browserReviewPreferences(memoryPreferences(), () => storage), 'browser')
  again.update(saved(10), saved(12))
  const { rerender } = render(again.scene({ histories: [saved(10), saved(12)] }))
  expect(panel().getByRole('status')).toHaveTextContent('1 newer version since you last reviewed.')
  rerender(again.scene({ user: 'reviewer-b', histories: [saved(10), saved(12)] }))
  expect(panel().getByRole('status')).toHaveTextContent("You haven't marked a version reviewed yet.")
  expect(Object.keys(storage)).toHaveLength(1)
  storage.clear()
})

test('browser storage holds only review markers; other preferences stay in the tab', async () => {
  const storage = window.localStorage
  storage.clear()
  const preferences = browserReviewPreferences(memoryPreferences(), () => storage)
  let state: ReturnType<typeof preferences.usePreferences<{ seen: boolean | undefined }>> | undefined
  const defaults = { seen: undefined as boolean | undefined }
  function Probe() {
    state = preferences.usePreferences('building_model.first_use_hint', defaults)
    return null
  }
  render(<Probe />)
  await act(async () => { await state?.set('seen', true) })
  expect(state?.values.seen).toBe(true)
  expect(storage.length).toBe(0)
})

test('a later save at the same revision is a new checkpoint, even when name order disagrees', async () => {
  const { scene, update } = fixture()
  const first = saved(10)
  const second = { ...first, name: 'Zenith', versionId: 'other-save', savedAt: '2026-01-01T01:00:00Z' }
  const third = { ...first, name: 'Middle', versionId: 'last-save', savedAt: '2026-01-01T02:00:00Z' }
  const { rerender } = render(scene())
  const panel = () => within(screen.getByRole('region', { name: 'Your version catch-up' }))
  const mark = () => fireEvent.click(panel().getByRole('button', { name: /Mark revision 10/ }))
  update(first, second)
  mark()
  await panel().findByText(/saved versions changed/)
  expect(panel().queryByText(/Reviewed up to/)).toBeNull()
  update(first)
  mark()
  await panel().findByText('Reviewed up to revision 10 · Checkpoint 10')
  update(first, third, second)
  rerender(scene())
  expect(panel().getByRole('status')).toHaveTextContent('2 newer versions')
  fireEvent.click(panel().getByRole('button', { name: 'Jump to earliest newer version' }))
  expect(document.activeElement).toHaveTextContent('Zenith')
  expect(panel().getByRole('button', { name: /Mark revision 10 · Middle/ })).toBeVisible()
  mark()
  await panel().findByText('Reviewed up to revision 10 · Middle')
  expect(panel().queryByRole('button', { name: /Mark revision/ })).toBeNull()
  update(second)
  rerender(scene())
  expect(panel().getByRole('status')).toHaveTextContent("Your marked saved version isn't available.")
})

test('local names with one demo user ID do not share a marker, and another tab can update it', async () => {
  const storage = window.localStorage
  storage.clear()
  const editor = (name: string) => fixture(createLocalEditorHost({
    authorityUrl: 'ws://localhost:9000', userId: 'local-a-b', displayName: name, browserReviewProgress: () => storage,
  }).preferences, 'browser')
  const alice = editor('A B')
  const { unmount } = render(alice.scene())
  fireEvent.click(screen.getByRole('button', { name: /Mark revision 10/ }))
  await screen.findByText(/Reviewed up to revision 10/)
  unmount()
  const other = render(editor('A-B').scene())
  expect(screen.queryByText(/Reviewed up to revision/)).toBeNull()
  other.unmount()
  render(alice.scene())
  expect(screen.getByText(/Reviewed up to revision 10/)).toBeVisible()
  act(() => {
    storage.clear()
    window.dispatchEvent(new StorageEvent('storage'))
  })
  expect(screen.queryByText(/Reviewed up to revision/)).toBeNull()
})

test('a browser that refuses storage does not present an unset marker or a save button', () => {
  const local = fixture(browserReviewPreferences(memoryPreferences(), () => { throw new Error('Disabled') }), 'browser')
  render(local.scene())
  expect(screen.getByText(/review marker could not be read/)).toBeVisible()
  expect(screen.queryByRole('button', { name: /Mark revision/ })).toBeNull()
})

test('the browser adapter keeps the private marker for a named copy in the tab only', async () => {
  const storage = window.localStorage
  storage.clear()
  const branch = modelId + '~review'
  const local = fixture(browserReviewPreferences(memoryPreferences(), () => storage), 'browser')
  local.update(saved(10, branch))
  render(local.scene({ currentModel: branch }))
  expect(screen.getByText(/lost on reload/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: /Mark revision 10/ }))
  await screen.findByText(/Reviewed up to revision 10/)
  expect(storage.length).toBe(0)
})
