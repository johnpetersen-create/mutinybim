/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { DEFAULT_SETTINGS, asRevision, type ModelState } from '@permitzip/bim-kernel'
import type { EditorHost } from '@permitzip/bim-editor-host'
import { act, render, screen } from '@testing-library/react'
import { versionEntries } from '../src/contracts/building-model/branch-versions'
import { ModelStore } from '../src/editor/model-store'
import { ProjectHub } from '../src/editor/SurfaceRail'
import { VersionsDialog } from '../src/editor/versions/VersionsDialog'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'

/**
 * A host that can't store change orders leaves the service out, and then nothing
 * may offer or miss them. The standalone app keeps them.
 */
const model: ModelState = { modelId: 'no-orders', revision: asRevision(3), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
const local = createLocalEditorHost({ authorityUrl: 'ws://localhost:1/sync' })
const without: EditorHost = { ...local, data: { ...local.data, changeOrders: undefined } }
const entries = versionEntries({
  head: 4, issued: [],
  saved: [{ versionId: 'v1', modelId: 'no-orders', revision: 3, name: 'Permit set', savedBy: 'avery', savedAt: '2026-12-01T00:00:00Z' }],
})

async function show(host: EditorHost) {
  const store = new ModelStore()
  store.publish(model, null)
  await act(async () => {
    render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <ProjectHub store={store} projectId="p" open={{ kind: 'view', id: 'none' } as never} onOpen={() => {}} />
          <VersionsDialog onOpenChange={() => {}} projectId="p" modelId="no-orders" state={{ status: 'ready', entries, issuedError: null }} onRetry={() => {}} onSaveVersion={async () => {}} cantEditReason={null} onNewBranchFrom={() => {}} channel={null} store={store} />
        </TooltipProvider>
      </EditorHostProvider>,
    )
  })
}

it('the standalone app still offers change orders and what kind of change a version was', async () => {
  await show(local)
  expect(screen.getByTestId('rail-hub-change-orders')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'What kind of change was this?' })).toBeInTheDocument()
})

it('without them, the hub has no such section and saved versions show no error', async () => {
  await show(without)
  expect(screen.getByTestId('rail-hub-versions')).toBeInTheDocument()
  expect(screen.queryByTestId('rail-hub-change-orders')).toBeNull()
  expect(screen.getByText('Permit set')).toBeInTheDocument()
  expect(screen.queryByText(/what kind of change/i)).toBeNull()
  expect(screen.queryByText(/not available here/)).toBeNull()
})
