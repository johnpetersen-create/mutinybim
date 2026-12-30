/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node","node-addons"]}
 *
 * Undo on a branch a linked model was converted to takes the whole conversion back, on a live model server. The page
 * never saw the saves being made: the server made them before the branch was opened.
 */
import { once } from 'node:events'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import * as kernel from '@permitzip/bim-kernel'
import * as sync from '@permitzip/bim-sync'
import { landImportOnBranch } from '@permitzip/bim-sync/import-land'
import { readIfcSource } from '@permitzip/bim-ifc'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { WebSocketServer } from 'ws'
import { architectureAndStructure, hostModel } from '../../bim-ifc/__tests__/i9-fixtures'
import { ProposeChangesDialog } from '../src/editor/ifc-import/ProposeChangesDialog'
import { ModelSession, readPersistedUndoHistory, rememberImportUndo, writePersistedUndoHistory, type SessionEvents } from '../src/editor/model-session'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'

const SAM = { id: 'sam', name: 'Sam', kind: 'human' } as const
let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  sessionStorage.clear()
  await stop?.()
  stop = undefined
})

/** Sam's session on a branch a file was just converted to, in several saves. */
async function open({ older = false } = {}) {
  const host = await sync.InMemoryBranchHost.start({ ...hostModel(), modelId: 'site-1' }, { authorize: async (hello) => ({ ok: true, principal: { actorId: hello.actor.id, canWrite: true } }) })
  const result = await landImportOnBranch({
    createBranch: (input) => host.registry.create({ baseModelId: 'site-1', ...input }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const served = await host.open(id)
      if (!served) throw new Error('branch not served')
      return served.sequencer
    },
  }, { main: await host.main.store.head(), source: readIfcSource(architectureAndStructure().text, { sourceId: 'ver-1', label: 'Shell', disciplines: ['architecture', 'structure'] }), referenceId: 'ref', sourceKey: 'v1', branchName: 'Shell', actor: SAM, chunkSize: 3 })
  if (result.status !== 'done' || !result.report.firstSave) throw new Error(result.status)
  const branch = await host.open(result.branch.modelId)
  if (!branch) throw new Error('branch not served')
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  server.on('connection', (socket) => {
    const conn = { id: `c${Math.random()}`, send: (data: string) => socket.send(older ? data.replaceAll('"history:undo_import",', '') : data) }
    branch.hub.join(conn)
    let queue = Promise.resolve()
    socket.on('message', (raw) => { queue = queue.then(() => branch.hub.handle(conn, String(raw))) })
    socket.on('close', () => void queue.then(() => branch.hub.leave(conn)))
  })
  rememberImportUndo(result.report.firstSave, SAM.id, 'Shell')
  const refusals: string[] = []
  const events = new Proxy({}, { get: (_t, key) => key === 'onRefused' ? (why: string) => refusals.push(why) : () => undefined }) as SessionEvents
  const session = new ModelSession(document.createElement('div'), SAM, events, async () => 'test')
  Object.assign(session, { kernel, syncModule: sync })
  session.reconnect({ modelId: result.branch.modelId, url: `ws://127.0.0.1:${address.port}/` })
  stop = async () => {
    session.dispose()
    for (const client of server.clients) client.terminate()
    await new Promise<void>((done) => server.close(() => done()))
  }
  await waitFor(() => expect(session.confirmedModel()?.modelId).toBe(result.branch.modelId), { timeout: 30_000 })
  const imported = () => Object.keys(session.confirmedModel()?.elements ?? {}).filter((id) => id.startsWith('imp.')).length
  return { session, refusals, imported, revision: async () => (await branch.store.head()).revision }
}

it('takes the whole conversion back in one step, and Redo brings it back', async () => {
  const p = await open()
  const all = p.imported()
  const before = await p.revision()
  expect(all).toBeGreaterThan(3)
  expect(p.session.undoState()).toEqual({ undo: 'convert Shell', redo: null })
  expect(p.session.undo()).toBeNull()
  // A second press while it reads the saves doesn't undo twice.
  expect(p.session.undo()).toContain('Still undoing the import')
  await waitFor(() => expect(p.imported()).toBe(0), { timeout: 10_000 })
  expect(await p.revision()).toBe(before + 1)
  await waitFor(() => expect(p.session.undoState()).toEqual({ undo: null, redo: 'convert Shell' }))
  expect(p.session.redo()).toBeNull()
  await waitFor(() => expect(p.imported()).toBe(all), { timeout: 10_000 })
  await waitFor(() => expect(p.session.undoState().undo).toBe('convert Shell'))
  expect(p.session.undo()).toBeNull()
  await waitFor(() => expect(p.imported()).toBe(0), { timeout: 10_000 })
  expect(p.refusals).toEqual([])
}, 60_000)

it('a model server that can\'t do it yet says so, and nothing is undone', async () => {
  const p = await open({ older: true })
  const before = await p.revision()
  expect(p.session.undo()).toBe("This model server can't undo a whole import yet. Nothing was undone.")
  expect(await p.revision()).toBe(before)
}, 60_000)

it('leaves a list the person already has on the branch alone', () => {
  const own = { undoStack: [{ revision: 9, label: 'move a wall', seq: 4 }], redoStack: [], undoSeq: 4 }
  writePersistedUndoHistory('site-1~b', SAM.id, own)
  rememberImportUndo({ modelId: 'site-1~b', revision: 2 }, SAM.id, 'Shell')
  expect(readPersistedUndoHistory('site-1~b', SAM.id)).toEqual(own)
})

it('the dialog puts a finished conversion on the branch\'s undo list', async () => {
  const local = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000', userId: SAM.id })
  const reference = { id: 'ref', label: 'Shell' }
  const report = { source: { id: 'v1', label: 'Shell', disciplines: [] }, converted: 3, stayLinked: 0, levelsAdded: [], classes: [], notes: [], summary: 'Converted 3 walls.', firstSave: { modelId: 'site-1~b', revision: 5 } }
  const host = { ...local, data: { ...local.data, ifcImport: {
    state: async () => jsonAnswer({ agreement: { version: 'v1', title: 'Terms', body: 'Test', sha256: 'a'.repeat(64), acceptedAt: '2026-01-02T00:00:00Z' },
      reference: { ...reference, disciplines: [], contributor: null }, blocked: null, defaultName: 'Shell' }),
    start: async () => jsonAnswer({ runId: 'e17bf20c-ee6e-41d3-b33a-2ecf08518670', modelId: 'site-1', jobId: 'job' }),
    progress: async () => jsonAnswer({ status: 'done', total: 3, landed: 3, branchId: 'b', report, error: null }), stop: async () => jsonAnswer({ ok: true }),
  } } }
  render(<MutinyThemeProvider><EditorHostProvider host={host}><ProposeChangesDialog projectId="site-1" reference={reference} onClose={jest.fn()} /></EditorHostProvider></MutinyThemeProvider>)
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  await screen.findByTestId('propose-open-branch', {}, { timeout: 10_000 })
  expect(readPersistedUndoHistory('site-1~b', SAM.id).undoStack).toEqual([{ revision: 5, label: 'convert Shell', seq: 1, wholeImport: true }])
}, 30_000)
