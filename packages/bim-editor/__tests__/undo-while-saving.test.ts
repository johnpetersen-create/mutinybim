/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node","node-addons"]}
 *
 * Ctrl+Z and Redo while an edit is still saving. A model edit joins the undo list when the server has saved it, so
 * Undo used to take back the one before it. Live sessions on a real model server, whose answers can be held up.
 */
import { once } from 'node:events'
import { waitFor as waitForBriefly } from '@testing-library/react'
import * as kernel from '@permitzip/bim-kernel'
import * as sync from '@permitzip/bim-sync'
import { WebSocketServer, type WebSocket } from 'ws'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { describeCommand, ModelSession, type SessionEvents } from '../src/editor/model-session'

/** A busy computer can take a while. */
jest.setTimeout(120_000)
const waitFor = <T,>(check: () => T | Promise<T>) => waitForBriefly(check, { timeout: 20_000 })

const OTHER = 'other-branch'
const SAVING = 'Your last change is still saving. Try again in a moment.'
let stop: (() => Promise<void>) | undefined
beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(async () => {
  await stop?.()
  stop = undefined
  sessionStorage.clear()
  jest.restoreAllMocks()
})

/** Sam and Alex on one model with walls `a`, `b` and `c`, drawn at y = 0, and a view `v` named "Plan 0". */
async function open() {
  const m = twoLevels('undo-while-saving')
  for (const [i, id] of ['a', 'b', 'c'].entries()) {
    m.ok({ type: 'create_element', kind: 'wall', elementId: id, levelId: 'L1', size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: 'line', start: { x: i * 9000, y: 0 }, end: { x: i * 9000 + 6000, y: 0 } } })
  }
  m.ok({ type: 'create_view', viewId: 'v', name: 'Plan 0', viewType: 'detail' })
  const authorize = async (hello: { readonly actor: kernel.Actor }) => ({ ok: true as const, principal: { actorId: hello.actor.id, canWrite: true } })
  const { main } = await sync.InMemoryBranchHost.start(m.head, { authorize })
  const { main: other } = await sync.InMemoryBranchHost.start({ ...m.head, modelId: OTHER }, { authorize })
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  const url = `ws://127.0.0.1:${address.port}/`
  /** While slow, answers wait. While deaf, edits never reach the server; nor does the one with the `lost` key. */
  let slow = false, deaf = false, lost = ''
  const held: (() => void)[] = []
  /** What the server says when Sam's page asks whether an edit was saved. */
  let receipt: sync.CommitOutcome | null = null
  let samSocket: WebSocket | undefined
  server.on('connection', (socket, request) => {
    if (request.url?.endsWith('sam')) samSocket = socket
    const conn = { id: `${request.url}${Math.random()}`, send: (data: string) => void (slow && request.url?.endsWith('sam') ? held.push(() => socket.send(data)) : socket.send(data)) }
    const hub = (request.url?.includes(OTHER) ? other : main).hub
    hub.join(conn)
    let queue = Promise.resolve()
    socket.on('message', (raw) => {
      const asked = JSON.parse(String(raw))
      if (asked.type === 'read_save_receipt') { socket.send(JSON.stringify({ type: 'save_receipt', idempotencyKey: asked.idempotencyKey, outcome: receipt })); return }
      if (String(raw).includes('"type":"command"') && (deaf || (lost && String(raw).includes(lost)))) return
      queue = queue.then(() => hub.handle(conn, String(raw)))
    })
    socket.on('close', () => void queue.then(() => hub.leave(conn)))
  })
  const modelId = m.head.modelId
  const said: string[] = []
  const connect = (id: string) => {
    const events = new Proxy({ onActivity: (message: string) => void said.push(message) }, { get: (own, key) => Reflect.get(own, key) ?? (() => undefined) }) as unknown as SessionEvents
    const session = new ModelSession(document.createElement('div'), { kind: 'human', id, name: id }, events, async () => 'test')
    Object.assign(session, { kernel, syncModule: sync })
    session.reconnect({ modelId, url: `${url}${id}` })
    return session
  }
  const sam = connect('sam'), alex = connect('alex')
  stop = async () => {
    sam.dispose()
    alex.dispose()
    for (const client of server.clients) client.terminate()
    await new Promise<void>((done) => server.close(() => done()))
  }
  const live = (session: ModelSession) => waitFor(() => expect(session.confirmedModel()).not.toBeNull())
  await live(sam)
  await live(alex)
  const send = (command: kernel.Command, label?: string) => { expect(sam.submitCommand(command, label)).toBeNull(); return sam.sentEdit()?.key ?? '' }
  return {
    sam, said, modelId,
    move: (id: string) => send({ type: 'move_elements', ids: [id], delta: { x: 0, y: 500 } }),
    rename: (name: string) => send({ type: 'rename_view', viewId: 'v', name }, 'rename the view'),
    /** A cell typed in a live schedule goes to the client, not through the session. */
    typeInSchedule: (id: string) => expect(sam.scheduleClient()?.submit({ type: 'move_elements', ids: [id], delta: { x: 0, y: 500 } }).ok).toBe(true),
    /** Which walls have been moved, and the view's name. */
    now: () => {
      const elements = sam.syncChannel()?.view()?.elements ?? {}
      const v = elements.v
      return [...['a', 'b', 'c'].filter((id) => { const w = elements[id]; return w?.kind === 'wall' && w.start.y > 1 }), v && 'name' in v ? v.name : null].join(' ')
    },
    saved: async () => {
      await waitFor(async () => {
        expect(sam.syncChannel()?.saveState().pending).toBe(0)
        expect(sam.confirmedModel()?.revision).toBe((await (sam.liveModelId() === OTHER ? other : main).sequencer.head()).revision)
      })
    },
    /** Alex's edit reaches the server; Sam hears of it once the line isn't slow. */
    alex: async (command: kernel.Command) => { expect(await alex.submitAndHear(command)).toBeNull() },
    slow: (on: boolean) => { slow = on; if (!on) for (const go of held.splice(0)) go() },
    deaf: (on: boolean) => { deaf = on },
    loseEdit: (key: string) => { lost = key },
    tellSam: (message: object) => samSocket?.send(JSON.stringify(message)),
    /** Sam may only view for a while, on a server that can be asked whether an edit was saved. The unanswered ones stay unknown. */
    viewOnlyForAWhile: async () => {
      const client = sam.syncChannel()
      if (!client) throw new Error('no client')
      Object.assign(client, { serverProtocol: sync.serverProtocol([sync.PROTOCOL_FEATURES.saveReceipts]) })
      samSocket?.send(JSON.stringify({ type: 'model_access', canWrite: false }))
      await waitFor(() => expect(client.saveState().unconfirmed).toBe(true))
      await waitFor(() => expect(client.unfoundSaves()).toHaveLength(client.saveState().pending))
      samSocket?.send(JSON.stringify({ type: 'model_access', canWrite: true }))
      await waitFor(() => expect(sam['copyCanWrite']).toBe(true))
    },
    /** The server finds the edit it had no record of. */
    found: (key: string, outcome: sync.CommitOutcome) => { receipt = outcome; samSocket?.send(JSON.stringify({ type: 'save_receipt', idempotencyKey: key, outcome })) },
    /** The connection drops, with every answer on its way. */
    lose: () => { held.length = 0; samSocket?.terminate() },
    goTo: async (id: string) => {
      expect(sam.reconnect({ modelId: id, url: id === OTHER ? `${url}${OTHER}/sam` : `${url}sam` })).toBeNull()
      await waitFor(() => expect(sam.confirmedModel()?.modelId).toBe(id))
    },
  }
}

describe('while a newer edit is still saving', () => {
  it('Undo never takes the edit before it, and says why; once saved it takes the newer one', async () => {
    const p = await open()
    p.move('a')
    await p.saved()
    p.slow(true)
    p.move('b')
    expect(p.sam.undo()).toBe(SAVING)
    expect(p.now()).toBe('a b Plan 0')
    p.slow(false)
    await p.saved()
    expect(p.sam.undo()).toBeNull()
    await p.saved()
    expect(p.now()).toBe('a Plan 0')
  })

  it('so does the very first edit, with nothing to undo before it', async () => {
    const p = await open()
    p.slow(true)
    p.move('a')
    expect(p.sam.undo()).toBe(SAVING)
  })

  it('Redo never brings an older edit back under it', async () => {
    const p = await open()
    p.move('a')
    await p.saved()
    p.sam.undo()
    await p.saved()
    p.slow(true)
    p.move('b')
    expect(p.sam.redo()).toBe(SAVING)
    p.slow(false)
    await p.saved()
    expect(p.sam.redo()).toBe('Nothing to redo.')
    expect(p.now()).toBe('b Plan 0')
  })

  it('also when a schedule grid sent it', async () => {
    const p = await open()
    p.move('a')
    await p.saved()
    p.slow(true)
    p.typeInSchedule('b')
    expect(p.sam.undo()).toBe(SAVING)
    p.slow(false)
    await p.saved()
    expect(p.sam.undo()).toBeNull()
    await p.saved()
    expect(p.now()).toBe('a Plan 0')
  })
})

describe('pressed quickly', () => {
  it.each([[2, 'a Plan 0'], [3, 'Plan 0']])('Undo %d times takes back that many, newest first, and Redo as many brings them back', async (times, left) => {
    const p = await open()
    for (const id of ['a', 'b', 'c']) { p.move(id); await p.saved() }
    const press = (what: () => string | null) => Array.from({ length: times }, what)
    const all = Array.from({ length: times }, () => null)
    p.slow(true)
    expect(press(() => p.sam.undo())).toEqual(all)
    p.slow(false)
    await p.saved()
    expect(p.now()).toBe(left)
    p.slow(true)
    expect(press(() => p.sam.redo())).toEqual(all)
    p.slow(false)
    await p.saved()
    expect(p.now()).toBe('a b c Plan 0')
  })

  it('Redo right after Undo waits for it, and never brings back another; so does Undo right after Redo', async () => {
    const p = await open()
    for (const id of ['a', 'b']) { p.move(id); await p.saved() }
    p.sam.undo()
    await p.saved()
    p.slow(true)
    expect([p.sam.undo(), p.sam.redo()]).toEqual([null, SAVING])
    p.slow(false)
    await p.saved()
    expect(p.now()).toBe('Plan 0')
    p.slow(true)
    expect([p.sam.redo(), p.sam.undo()]).toEqual([null, SAVING])
    p.slow(false)
    await p.saved()
    expect(p.now()).toBe('a Plan 0')
    expect(p.sam.undo()).toBeNull()
    await p.saved()
    expect(p.now()).toBe('Plan 0')
  })
})

describe('pressed quickly on the same wall', () => {
  it('waits for the first Undo, then takes the next; Redo too', async () => {
    const p = await open()
    const y = () => { const w = p.sam.syncChannel()?.view()?.elements.a; return w?.kind === 'wall' ? w.start.y : null }
    for (let i = 0; i < 2; i++) { p.move('a'); await p.saved() }
    for (const [press, ys] of [[() => p.sam.undo(), [500, 0]], [() => p.sam.redo(), [500, 1000]]] as const) {
      p.slow(true)
      expect([press(), press()]).toEqual([null, SAVING])
      expect(y()).toBe(ys[0])
      p.slow(false)
      await p.saved()
      expect(press()).toBeNull()
      await p.saved()
      expect(y()).toBe(ys[1])
    }
    expect(p.said.filter((words) => words.includes("wasn't saved"))).toEqual([])
  })
})

describe('view and sheet edits between model edits', () => {
  it('are undone and redone in the order they were sent, not saved', async () => {
    const p = await open()
    p.slow(true)
    p.move('a')
    p.rename('Plan 1')
    p.move('b')
    p.slow(false)
    await p.saved()
    const seen: string[] = []
    for (let i = 0; i < 3; i++) { expect(p.sam.undo()).toBeNull(); await p.saved(); seen.push(p.now()) }
    expect(seen).toEqual(['a Plan 1', 'a Plan 0', 'Plan 0'])
    for (let i = 0; i < 3; i++) { expect(p.sam.redo()).toBeNull(); await p.saved(); seen.push(p.now()) }
    expect(seen.slice(3)).toEqual(['a Plan 0', 'a Plan 1', 'a b Plan 1'])
  })

  it('can be undone while an older model edit is still saving, and redone after it', async () => {
    const p = await open()
    const key = p.move('a')
    p.loseEdit(key)
    p.rename('Plan 1')
    await waitFor(() => expect(p.sam.syncChannel()?.saveState().pending).toBe(1))
    expect(p.sam.undo()).toBeNull()
    expect(p.now()).toBe('a Plan 0')
    expect(p.sam.undo()).toBe(SAVING)
    p.loseEdit('')
    p.tellSam({ type: 'unsaved', idempotencyKey: key, message: 'The disk is full.' })
    await p.saved()
    // Saving the older edit doesn't end redo of the newer one.
    expect(p.sam.redo()).toBeNull()
    await p.saved()
    expect(p.now()).toBe('a Plan 1')
  })

  it('wait for their own save, or the server refuses the undo and it is lost', async () => {
    const p = await open()
    p.slow(true)
    p.rename('Plan 1')
    p.rename('Plan 2')
    expect(p.sam.undo()).toBe(SAVING)
    p.slow(false)
    await p.saved()
    p.slow(true)
    expect(p.sam.undo()).toBeNull()
    // The next one is of the same view.
    expect(p.sam.undo()).toBe(SAVING)
    expect(p.sam.redo()).toBe(SAVING)
    p.slow(false)
    await p.saved()
    expect(p.now()).toBe('Plan 1')
    expect(p.sam.undo()).toBeNull()
    await p.saved()
    expect(p.now()).toBe('Plan 0')
    expect(p.sam.redo()).toBeNull()
    await p.saved()
    expect(p.now()).toBe('Plan 1')
    expect(p.said.filter((words) => words.includes("wasn't saved"))).toEqual([])
  })

  it('end redo of an undo that was still saving', async () => {
    const p = await open()
    p.move('a')
    await p.saved()
    p.slow(true)
    p.sam.undo()
    p.rename('Plan 1')
    p.slow(false)
    await p.saved()
    expect(p.sam.redo()).toBe('Nothing to redo.')
    expect(p.now()).toBe('Plan 1')
  })
})

it('an undo that is stored after a newer edit does not bring redo back', async () => {
  const p = await open()
  for (const id of ['a', 'b']) { p.move(id); await p.saved() }
  p.deaf(true)
  expect(p.sam.undo()).toBeNull()
  const key = [...p.sam['undoing'].keys()][0] ?? ''
  p.loseEdit(key)
  p.deaf(false)
  p.move('c')
  await waitFor(() => expect(p.sam.syncChannel()?.saveState().pending).toBe(1))
  p.loseEdit('')
  p.tellSam({ type: 'unsaved', idempotencyKey: key, message: 'The disk is full.' })
  await p.saved()
  expect(p.now()).toBe('a c Plan 0')
  expect(p.sam.redo()).toBe('Nothing to redo.')
})

it("undoes your own newest edit when someone else's is saved in between", async () => {
  const p = await open()
  p.move('a')
  await p.saved()
  p.slow(true)
  await p.alex({ type: 'move_elements', ids: ['c'], delta: { x: 0, y: 500 } })
  p.move('b')
  expect(p.sam.undo()).toBe(SAVING)
  p.slow(false)
  await p.saved()
  expect(p.sam.undo()).toBeNull()
  await p.saved()
  expect(p.now()).toBe('a c Plan 0')
})

describe('is never held up for good', () => {
  /** Undo works again, and takes the edit that was saved. */
  const undoes = async (p: Awaited<ReturnType<typeof open>>, left: string) => {
    expect(p.sam.undo()).toBeNull()
    await p.saved()
    expect(p.now()).toBe(left)
  }

  it('when the edit is refused', async () => {
    const p = await open()
    p.move('a')
    await p.saved()
    p.sam.undo()
    await p.saved()
    p.sam.redo()
    await p.saved()
    p.slow(true)
    await p.alex({ type: 'delete_elements', ids: ['b'], policy: 'cascade' })
    p.move('b')
    expect(p.sam.undo()).toBe(SAVING)
    p.slow(false)
    await p.saved()
    await undoes(p, 'Plan 0')
  })

  it('and a refused edit does not end redo', async () => {
    const p = await open()
    p.move('a')
    await p.saved()
    p.sam.undo()
    await p.saved()
    p.slow(true)
    await p.alex({ type: 'delete_elements', ids: ['b'], policy: 'cascade' })
    p.move('b')
    expect(p.sam.redo()).toBe(SAVING)
    p.slow(false)
    await p.saved()
    expect(p.sam.redo()).toBeNull()
    await p.saved()
    expect(p.now()).toBe('a Plan 0')
  })

  it('when the server cannot store it at first, and says so meanwhile', async () => {
    const p = await open()
    p.move('a')
    await p.saved()
    const key = p.move('b')
    p.loseEdit(key)
    p.tellSam({ type: 'unsaved', idempotencyKey: key, message: 'The disk is full.' })
    await waitFor(() => expect(p.sam.undo()).toBe("The model server couldn't save your last change yet. It keeps trying. Try again once it is saved."))
    // A newer edit is saved first.
    p.move('c')
    await waitFor(() => expect(p.sam.undoState().undo).toBe(describeCommand(p.sam.confirmedModel(), { type: 'move_elements', ids: ['c'], delta: { x: 0, y: 500 } })))
    p.loseEdit('')
    await p.saved()
    await undoes(p, 'a b Plan 0')
    await undoes(p, 'a Plan 0')
  })

  it('when the connection is lost, and never says to wait a moment meanwhile', async () => {
    const p = await open()
    p.move('a')
    await p.saved()
    p.deaf(true)
    const key = p.move('b')
    p.lose()
    const lost = "The connection is lost, so your last change isn't saved yet. Keep this tab open: it is sent when the connection is back. Try again then."
    await waitFor(() => expect(p.sam.undo()).toBe(lost))
    expect(p.sam.redo()).toBe(lost)
    expect(p.sam.undoEdit({ key, modelId: p.modelId })).toEqual({ message: lost, wait: true })
    p.deaf(false)
    await p.saved()
    await undoes(p, 'a Plan 0')
  })

  it('when the computer goes offline and comes back', async () => {
    const p = await open()
    p.deaf(true)
    p.move('a')
    window.dispatchEvent(new Event('offline'))
    expect(p.sam.undo()).toMatch(/^The connection is lost/)
    p.deaf(false)
    window.dispatchEvent(new Event('online'))
    await p.saved()
    await undoes(p, 'Plan 0')
  })

  it('when the model is reloaded before it was saved', async () => {
    const p = await open()
    p.deaf(true)
    p.move('a')
    expect(p.sam.undo()).toBe(SAVING)
    p.tellSam({ type: 'head', revision: 0 })
    p.slow(true)
    await waitFor(() => expect(p.sam.confirmedModel()).toBeNull())
    p.deaf(false)
    p.slow(false)
    await waitFor(() => expect(p.sam.confirmedModel()).not.toBeNull())
    expect(p.sam.undo()).toBe('Nothing to undo.')
    p.move('b')
    await p.saved()
    await undoes(p, 'Plan 0')
  })

  it('when a switch to another branch leaves it unanswered', async () => {
    const p = await open()
    p.deaf(true)
    p.move('a')
    p.tellSam({ type: 'head', revision: 0 })
    p.slow(true)
    await waitFor(() => expect(p.sam.confirmedModel()).toBeNull())
    p.deaf(false)
    const there = p.goTo(OTHER)
    p.slow(false)
    await there
    p.move('b')
    await p.saved()
    await undoes(p, 'Plan 0')
  })

  it('when the server stops live editing: it says so', async () => {
    const p = await open()
    p.deaf(true)
    const key = p.move('a')
    p.tellSam({ type: 'denied', reason: 'expired' })
    const stopped = "Your last change isn't saved, and live editing has stopped. Nothing was undone or redone."
    await waitFor(() => expect(p.sam.undo()).toBe(stopped))
    expect(p.sam.undoEdit({ key, modelId: p.modelId })).toEqual({ message: stopped, wait: false })
  })

  it('when it was lost while this person could only view: the server has no record of it', async () => {
    const p = await open()
    p.move('a')
    await p.saved()
    p.deaf(true)
    const key = p.move('b')
    await p.viewOnlyForAWhile()
    p.deaf(false)
    expect(p.now()).toBe('a Plan 0')
    expect(p.sam.undoEdit({ key, modelId: p.modelId })).toEqual({ message: 'Checking your earlier save. Keep this tab open.', wait: true })
    expect(p.sam.undo()).toBeNull()
    await waitFor(() => expect(p.now()).toBe('Plan 0'))
    await waitFor(() => expect(p.sam.undoState().redo).not.toBeNull())
    expect(p.sam.redo()).toBeNull()
    await waitFor(() => expect(p.sam.undoState().undo).not.toBeNull())
    expect(p.now()).toBe('a Plan 0')
  })

  it('and after such a lost edit, a new one that is saving still says only that', async () => {
    const p = await open()
    p.deaf(true)
    p.move('a')
    await p.viewOnlyForAWhile()
    p.deaf(false)
    await waitFor(() => expect(p.sam.syncChannel()?.saveState().retrying).toBe(1))
    p.slow(true)
    const key = p.move('b')
    expect(p.sam.undo()).toBe(SAVING)
    // The new one can't be stored either: now it is true.
    p.loseEdit(key)
    p.tellSam({ type: 'unsaved', idempotencyKey: key, message: 'The disk is full.' })
    await waitFor(() => expect(p.sam.undo()).toMatch(/^The model server couldn't save/))
    // And once it is stored, the next one is only saving again.
    p.loseEdit('')
    p.slow(false)
    await waitFor(() => expect(p.sam.syncChannel()?.saveState()).toMatchObject({ pending: 1, retrying: 1 }))
    p.slow(true)
    p.move('c')
    expect(p.sam.undo()).toBe(SAVING)
  })

  it('when someone waits to hear how that lost edit went', async () => {
    const p = await open()
    p.move('a')
    await p.saved()
    p.deaf(true)
    void p.sam.submitAndHear({ type: 'move_elements', ids: ['b'], delta: { x: 0, y: 500 } })
    await waitFor(() => expect(p.sam.undo()).toBe(SAVING))
    await p.viewOnlyForAWhile()
    p.deaf(false)
    expect(p.sam.undo()).toBeNull()
    expect(p.now()).toBe('Plan 0')
  })

  it('when the undo itself was lost that way: it can be undone again', async () => {
    const p = await open()
    for (const id of ['a', 'b']) { p.move(id); await p.saved() }
    p.deaf(true)
    expect(p.sam.undo()).toBeNull()
    await p.viewOnlyForAWhile()
    p.deaf(false)
    expect(p.now()).toBe('a b Plan 0')
    expect(p.sam.undo()).toBeNull()
    expect(p.now()).toBe('a Plan 0')
  })

  it('when the lost undo turns out to be saved: it is listed once, for redo', async () => {
    const p = await open()
    for (const id of ['a', 'b']) { p.move(id); await p.saved() }
    p.deaf(true)
    expect(p.sam.undo()).toBeNull()
    const key = [...p.sam['undoing'].keys()][0] ?? ''
    await p.viewOnlyForAWhile()
    const revision = p.sam.confirmedModel()?.revision ?? 0
    p.found(key, { status: 'committed', revision, rebased: false })
    await waitFor(() => expect(p.sam.undoState().redo).not.toBeNull())
    expect(p.sam['undoStack']).toHaveLength(1)
    expect(p.sam['redoStack']).toHaveLength(1)
  })

  it('when Retry is pressed and the server is still away: it says the connection is lost', async () => {
    const p = await open()
    p.deaf(true)
    p.move('a')
    p.sam.retry()
    expect(p.sam.undo()).toMatch(/^The connection is lost/)
    p.deaf(false)
    await p.saved()
    await undoes(p, 'Plan 0')
  })

  it("when it is still being tried again after someone else's edit was saved", async () => {
    const p = await open()
    const key = p.move('a')
    p.loseEdit(key)
    p.tellSam({ type: 'unsaved', idempotencyKey: key, message: 'The disk is full.' })
    await waitFor(() => expect(p.sam.syncChannel()?.saveState().retrying).toBe(1))
    await p.alex({ type: 'move_elements', ids: ['c'], delta: { x: 0, y: 500 } })
    await waitFor(() => expect(p.now()).toContain('c'))
    expect(p.sam['status']).toBe('live')
    expect(p.sam.undo()).toMatch(/^The model server couldn't save/)
    p.loseEdit('')
    await p.saved()
    await undoes(p, 'c Plan 0')
  })

  it('when a view edit is answered before sending it is done', async () => {
    const p = await open()
    p.deaf(true)
    const { events } = p.sam.syncChannel() as unknown as { events: sync.SyncClientEvents }
    const { onSubmitted } = events
    events.onSubmitted = (request) => {
      onSubmitted?.(request)
      events.onOutcome?.(request, { status: 'rejected', error: { code: 'locked', message: 'Locked.', elementIds: [] } })
    }
    p.rename('Plan 1')
    expect(p.sam.undo()).not.toBe(SAVING)
  })

  it('when this person may only view now: it says that', async () => {
    const p = await open()
    p.deaf(true)
    const key = p.move('a')
    p.tellSam({ type: 'model_access', canWrite: false })
    await waitFor(() => expect(p.sam.undo()).toBe('View only on this copy'))
    expect(p.sam.undoEdit({ key, modelId: p.modelId })).toEqual({ message: 'View only on this copy', wait: false })
  })

  it('when the undo itself is refused', async () => {
    const p = await open()
    for (const id of ['a', 'b']) { p.move(id); await p.saved() }
    p.slow(true)
    await p.alex({ type: 'move_elements', ids: ['b'], delta: { x: 0, y: 500 } })
    expect(p.sam.undo()).toBeNull()
    expect(p.sam.redo()).toBe(SAVING)
    p.slow(false)
    await p.saved()
    await undoes(p, 'b Plan 0')
  })
})
