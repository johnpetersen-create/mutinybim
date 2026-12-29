/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node","node-addons"]}
 *
 * The notice after an edit, and which edit its Undo takes back: the whole editor on a live model server. Only the 3D view is left out.
 */
import { once } from 'node:events'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as kernel from '@permitzip/bim-kernel'
import * as sync from '@permitzip/bim-sync'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { toast, Toaster } from 'sonner'
import { WebSocketServer, type WebSocket } from 'ws'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { BuildingModelSurface } from '../src/editor/BuildingModelSurface'
import { ModelSession, readPersistedUndoHistory, writePersistedUndoHistory, type PersistedUndoHistory, type SessionEvents } from '../src/editor/model-session'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { noticeWithUndo } from '../src/editor/undo-notice'
import { TooltipProvider } from '../src/ui/tooltip'

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const SAM = 'sam', ALEX = 'alex', OTHER = 'other-branch'
let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  act(() => void toast.dismiss())
  cleanup()
  sessionStorage.clear()
  await stop?.()
  stop = undefined
  jest.restoreAllMocks()
})

/** Sam's editor and Alex's session on one model with a 3 m wall `w`, picked in Sam's editor, and a wall `x`. */
async function open({ history }: { readonly history?: PersistedUndoHistory } = {}) {
  const m = twoLevels('edit-notices')
  for (const [id, y] of [['w', 0], ['x', 9000]] as const) {
    m.ok({ type: 'create_element', kind: 'wall', elementId: id, levelId: 'L1', size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: 'line', start: { x: 0, y }, end: { x: 6000, y } } })
  }
  const main = (await sync.InMemoryBranchHost.start(m.head, {
    authorize: async (hello) => ({ ok: true, principal: { actorId: hello.actor.id, canWrite: true } }),
  })).main
  // Another branch, with the same walls.
  const other = await sync.InMemoryBranchHost.start({ ...m.head, modelId: OTHER }, {
    authorize: async (hello) => ({ ok: true, principal: { actorId: hello.actor.id, canWrite: true } }),
  })
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  const url = `ws://127.0.0.1:${address.port}/`
  /** While slow, the server's answers wait: an edit is sent and not saved yet. */
  let slow = false
  const held: (() => void)[] = []
  /** While deaf, edits never reach the server, so it decides nothing about them. */
  let deaf = false
  const got: string[] = []
  let samSocket: WebSocket | undefined
  server.on('connection', (socket, request) => {
    if (request.url?.endsWith(SAM)) samSocket = socket
    const conn = { id: `${request.url}${Math.random()}`, send: (data: string) => void (slow ? held.push(() => socket.send(data)) : socket.send(data)) }
    const hub = request.url?.includes(OTHER) ? other.main.hub : main.hub
    hub.join(conn)
    let queue = Promise.resolve()
    socket.on('message', (raw) => { got.push(String(raw)); if (deaf && String(raw).includes('"type":"command"')) return; queue = queue.then(() => hub.handle(conn, String(raw))) })
    socket.on('close', () => void queue.then(() => hub.leave(conn)))
  })

  const sequencer = main.sequencer
  const modelId = m.head.modelId
  if (history) writePersistedUndoHistory(modelId, SAM, history)
  let sam: ModelSession | undefined
  let samEvents: SessionEvents | undefined
  jest.spyOn(ModelSession.prototype, 'open').mockImplementation(async function (this: ModelSession) {
    sam = this
    samEvents = (this as unknown as { events: SessionEvents }).events
    Object.assign(this, { kernel, syncModule: sync })
    this.reconnect({ modelId, url: `${url}${SAM}` })
  })
  render(
    <MutinyThemeProvider>
      <EditorHostProvider host={createLocalEditorHost({ authorityUrl: `${url}${SAM}` })}>
        <TooltipProvider>
          <BuildingModelSurface projectId={modelId} projectName="Example" userId={SAM} userName="Sam" initialView="3d" />
          {/* Keep the click target mounted during real socket round trips on slow runners.
              The separate timer test below uses the normal duration and checks expiry. */}
          <Toaster duration={Infinity} />
        </TooltipProvider>
      </EditorHostProvider>
    </MutinyThemeProvider>,
  )
  const quiet = new Proxy({}, { get: () => () => undefined }) as SessionEvents
  const alex = new ModelSession(document.createElement('div'), { kind: 'human', id: ALEX, name: 'Alex' }, quiet, async () => 'test')
  Object.assign(alex, { kernel, syncModule: sync })
  alex.reconnect({ modelId, url: `${url}${ALEX}` })
  stop = async () => {
    alex.dispose()
    for (const client of server.clients) client.terminate()
    await new Promise<void>((done) => server.close(() => done()))
  }

  await waitFor(() => { if (!sam?.confirmedModel() || !alex.confirmedModel()) throw new Error('not live yet') }, { timeout: 30_000 })
  const wall = (id: string): kernel.Wall => {
    const el = sam?.syncChannel()?.view()?.elements[id]
    if (el?.kind !== 'wall') throw new Error(`no wall ${id}`)
    return el
  }
  act(() => samEvents?.onSelection({ kind: 'authored', element: wall('w') }))
  await screen.findByTestId('architecture-wall-height', {}, { timeout: 30_000 })

  const saved = async () => {
    await waitFor(async () => {
      expect(sam?.syncChannel()?.saveState().pending).toBe(0)
      expect(sam?.confirmedModel()?.revision).toBe((await sequencer.head()).revision)
    }, { timeout: 10_000 })
    await settle()
  }
  const type = (testId: string, text: string) => {
    const input = screen.getByTestId(testId)
    fireEvent.change(input, { target: { value: text } })
    fireEvent.keyDown(input, { key: 'Enter' })
  }
  if (!sam) throw new Error('no session')
  const session = sam
  return {
    wall, saved, session, modelId,
    revision: async () => (await sequencer.head()).revision,
    /** Alex's edit reaches the server, and Sam hasn't heard yet. */
    alexUnheard: async (command: kernel.Command) => {
      const before = (await sequencer.head()).revision
      expect(alex.submitCommand(command)).toBeNull()
      await waitFor(async () => expect((await sequencer.head()).revision).toBe(before + 1))
    },
    /** How often the server got the edit with this key. */
    received: (key: string) => got.filter((raw) => raw.includes(key) && raw.includes('"type":"command"')).length,
    tellSam: (message: object) => samSocket?.send(JSON.stringify(message)),
    /** Lose every connection, and every answer that was on its way. */
    lose: () => {
      held.length = 0
      slow = false
      for (const client of server.clients) client.terminate()
    },
    /** Switch Sam's editor to the other branch, or back. */
    goTo: async (id: string) => {
      act(() => { expect(session.reconnect({ modelId: id, url: id === OTHER ? `${url}${OTHER}/${SAM}` : `${url}${SAM}` })).toBeNull() })
      await waitFor(() => expect(session.confirmedModel()?.modelId).toBe(id), { timeout: 10_000 })
      await settle()
    },
    /** Where wall `w` stands: its line, and how far its base is above the level. */
    placement: () => kernel.editableLinePlacement(wall('w'), sam?.syncChannel()?.view()?.elements ?? {}),
    /** Edit A, in Properties: the wall's height. */
    height: (text: string) => type('architecture-wall-height', text),
    /** Another edit in Properties: how far the wall's base is above its level. */
    base: (text: string) => type('architecture-wall-base-offset', text),
    /** An edit with no notice of its own, such as a drag in 3D. */
    drag: () => act(() => { expect(sam?.submitCommand({ type: 'move_elements', ids: ['x'], delta: { x: 0, y: 500 } })).toBeNull() }),
    alex: async (command: kernel.Command) => {
      await act(async () => expect(await alex.submitAndHear(command)).toBeNull())
      await saved()
    },
    ctrlZ: () => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }),
    deaf: (on: boolean) => { deaf = on },
    slow: (on: boolean) => { slow = on; if (!on) for (const send of held.splice(0)) send() },
  }
}

const notices = () => [...document.querySelectorAll<HTMLElement>('[data-sonner-toast]')].filter((el) => el.dataset.removed !== 'true')
const said = () => notices().map((el) => el.textContent)
/** Undo in the notice of the height edit. Undefined once that notice is closed or offers none. */
const undoHeight = () => notices().find((el) => el.textContent?.startsWith('Set the wall height'))?.querySelector('button[data-action]') ?? undefined
/** Press it if it is still there: a notice may close, but it must never take back another edit. */
async function pressUndoHeight() {
  const button = undoHeight()
  if (button) fireEvent.click(button)
  await settle()
}
/** Let answers arrive and closed notices fade. */
const settle = () => act(async () => new Promise((r) => setTimeout(r, 300)))

const NINE_FT = `9'-0"`, NINE_FT_MM = 2743

it('takes back its own edit', async () => {
  const p = await open()
  p.height(NINE_FT)
  await p.saved()
  expect(p.wall('w').height).toBe(NINE_FT_MM)
  expect(undoHeight()).toBeDefined()
  await pressUndoHeight()
  await p.saved()
  expect(p.wall('w').height).toBe(3000)
}, 120_000)

describe('its Undo never takes back another edit', () => {
  it('after a newer edit with a notice of its own', async () => {
    const p = await open()
    p.height(NINE_FT)
    await p.saved()
    p.base(`1'-0"`)
    await p.saved()
    const raised = p.placement()
    await pressUndoHeight()
    await p.saved()
    expect(p.placement()).toEqual(raised)
  }, 120_000)

  it('after a newer edit without a notice, such as a drag', async () => {
    const p = await open()
    p.height(NINE_FT)
    await p.saved()
    p.drag()
    await p.saved()
    await pressUndoHeight()
    await p.saved()
    expect(p.wall('x').start.y).toBe(9500)
  }, 120_000)

  it('after Ctrl+Z already took its edit back', async () => {
    const p = await open()
    p.drag()
    await p.saved()
    p.height(NINE_FT)
    await p.saved()
    p.ctrlZ()
    await p.saved()
    expect(p.wall('w').height).toBe(3000)
    await pressUndoHeight()
    await p.saved()
    expect(p.wall('x').start.y).toBe(9500)
  }, 120_000)

  it('while its own edit is still being saved', async () => {
    const p = await open()
    p.drag()
    await p.saved()
    p.slow(true)
    p.height(NINE_FT)
    await settle()
    expect(p.wall('w').height).toBe(NINE_FT_MM)
    await pressUndoHeight()
    // It says what to do, and stays up for the second press: longer than the usual 4 seconds.
    await act(() => new Promise((r) => setTimeout(r, 5000)))
    expect(undoHeight()).toBeDefined()
    expect(said().join('\n')).toContain('Still saving. Wait a moment, then press Undo again.')
    p.slow(false)
    await p.saved()
    expect(p.wall('w').height).toBe(NINE_FT_MM)
    await pressUndoHeight()
    await p.saved()
    expect(p.wall('w').height).toBe(3000)
    expect(p.wall('x').start.y).toBe(9500)
  }, 120_000)

  it('while a newer edit is still being saved', async () => {
    const p = await open()
    p.height(NINE_FT)
    await p.saved()
    p.slow(true)
    p.drag()
    await pressUndoHeight()
    expect(undoHeight()).toBeDefined()
    p.slow(false)
    await p.saved()
    expect([p.wall('w').height, p.wall('x').start.y]).toEqual([NINE_FT_MM, 9500])
    await pressUndoHeight()
    await p.saved()
    expect([p.wall('w').height, p.wall('x').start.y]).toEqual([NINE_FT_MM, 9500])
    expect(said().join('\n')).toContain("Something else changed since. To go back one change at a time, press Ctrl+Z. Nothing was undone.")
  }, 120_000)

  it('after a switch to another branch, or back from it', async () => {
    const p = await open()
    p.height(NINE_FT)
    await p.saved()
    await p.goTo(OTHER)
    // The newest edit there, made in the other branch.
    p.drag()
    await waitFor(() => expect(p.session.syncChannel()?.saveState().pending).toBe(0))
    await settle()
    const edit = p.session.sentEdit()
    await pressUndoHeight()
    expect(p.wall('x').start.y).toBe(9500)
    expect(said().join('\n')).toContain("That change was made in another branch or model, so it can't be undone here. Nothing was undone.")
    expect(edit?.modelId).toBe(OTHER)
    await p.goTo(p.modelId)
    if (!edit) throw new Error('no edit')
    expect(p.session.undoEdit(edit)?.message).toContain('another branch or model')
    expect(p.wall('w').height).toBe(NINE_FT_MM)
    expect(p.wall('x').start.y).toBe(9000)
  }, 120_000)

  it('and is not stuck on "still saving" after a switch that left an edit unanswered', async () => {
    const p = await open()
    p.slow(true)
    p.drag()
    await settle()
    // The server went back to an earlier model. The switch comes before the fresh copy of it.
    act(() => p.tellSam({ type: 'head', revision: 0 }))
    await waitFor(() => expect(p.session.confirmedModel()).toBeNull())
    expect(p.session.syncChannel()?.saveState().pending).toBe(0)
    const there = p.goTo(OTHER)
    p.slow(false)
    await there
    p.drag()
    const edit = p.session.sentEdit()
    if (!edit) throw new Error('no edit')
    await waitFor(() => expect(p.session.undoState().undo).not.toBeNull())
    expect(p.wall('x').start.y).toBe(9500)
    act(() => { expect(p.session.undoEdit(edit)).toBeNull() })
    await settle()
    expect(p.wall('x').start.y).toBe(9000)
  }, 120_000)

  it('after the server refused its edit', async () => {
    const p = await open()
    p.drag()
    await p.saved()
    p.slow(true)
    await p.alexUnheard({ type: 'delete_elements', ids: ['w'], policy: 'cascade' })
    p.height(NINE_FT)
    const edit = p.session.sentEdit()
    p.slow(false)
    await p.saved()
    await pressUndoHeight()
    await p.saved()
    expect(p.wall('x').start.y).toBe(9500)
    if (!edit) throw new Error('no edit')
    expect(p.session.undoEdit(edit)).toEqual({ message: "That change wasn't saved, so there is nothing to undo.", wait: false })
  }, 120_000)

  it('after the model was reloaded at an earlier revision', async () => {
    const p = await open()
    p.height(NINE_FT)
    await p.saved()
    const client = p.session.syncChannel() as unknown as { events: { onModelReset(info: object): void } }
    act(() => client.events.onModelReset({ fromRevision: 9, toRevision: 8, droppedEdits: 0 }))
    await pressUndoHeight()
    await p.saved()
    expect(p.wall('w').height).toBe(NINE_FT_MM)
    expect(said().join('\n')).toContain("That change can't be undone from here any more. Nothing was undone.")
  }, 120_000)
})

describe('an edit sent twice', () => {
  /** Sam's undo list holds the drag, then the height edit once, under the key it was first sent with. */
  const once = (p: Awaited<ReturnType<typeof open>>, key: string | undefined) => {
    const list = readPersistedUndoHistory(p.modelId, SAM).undoStack
    expect(list).toHaveLength(2)
    expect(list[1]?.edit).toBe(key)
    expect(list[0]?.edit).not.toBe(key)
  }

  it('because the server could not store it at first, is taken back once', async () => {
    const p = await open()
    p.drag()
    await p.saved()
    const before = await p.revision()
    p.slow(true)
    p.height(NINE_FT)
    const edit = p.session.sentEdit()
    if (!edit) throw new Error('no edit')
    const sent = p.received(edit.key)
    p.tellSam({ type: 'unsaved', idempotencyKey: edit.key, message: 'The disk is full.' })
    await waitFor(() => expect(p.received(edit.key)).toBeGreaterThan(sent), { timeout: 20_000 })
    p.slow(false)
    await p.saved()
    expect(await p.revision()).toBe(before + 1)
    once(p, edit.key)
    act(() => { expect(p.session.undoEdit(edit)).toBeNull() })
    await p.saved()
    expect([p.wall('w').height, p.wall('x').start.y]).toEqual([3000, 9500])
  }, 120_000)

  it('because the connection was lost, never leads to undoing another', async () => {
    const p = await open()
    p.drag()
    await p.saved()
    const before = await p.revision()
    p.slow(true)
    p.height(NINE_FT)
    const edit = p.session.sentEdit()
    if (!edit) throw new Error('no edit')
    await waitFor(async () => expect(await p.revision()).toBe(before + 1))
    p.lose()
    await p.saved()
    expect(await p.revision()).toBe(before + 1)
    once(p, edit.key)
    // This page got the whole model again and has no older history, so undo is refused here, as Ctrl+Z is.
    act(() => { expect(p.session.undoEdit(edit)?.message).toMatch(/not in the recent history/) })
    await p.saved()
    expect([p.wall('w').height, p.wall('x').start.y]).toEqual([NINE_FT_MM, 9500])
  }, 120_000)
})

it('takes back its own edit after Ctrl+Z and redo', async () => {
  const p = await open()
  p.height(NINE_FT)
  await p.saved()
  p.ctrlZ()
  await p.saved()
  act(() => { expect(p.session.redo()).toBeNull() })
  await p.saved()
  expect(p.wall('w').height).toBe(NINE_FT_MM)
  await pressUndoHeight()
  await p.saved()
  expect(p.wall('w').height).toBe(3000)
}, 120_000)

it('takes back a change to a view, and no other', async () => {
  const p = await open()
  const send = async (command: kernel.Command) => {
    act(() => { expect(p.session.submitCommand(command, 'a view change')).toBeNull() })
    const edit = p.session.sentEdit()
    await p.saved()
    if (!edit) throw new Error('no edit')
    return edit
  }
  const undo = (edit: NonNullable<ReturnType<ModelSession['sentEdit']>>) => {
    let refused: ReturnType<ModelSession['undoEdit']> = null
    act(() => { refused = p.session.undoEdit(edit) })
    return refused as ReturnType<ModelSession['undoEdit']>
  }
  const nameOf = () => { const v = p.session.syncChannel()?.view()?.elements.v; return v && 'name' in v ? v.name : null }
  await send({ type: 'create_view', viewId: 'v', name: 'Plan A', viewType: 'detail' })
  const renamed = await send({ type: 'rename_view', viewId: 'v', name: 'Plan B' })
  p.drag()
  await p.saved()
  expect(undo(renamed)?.message).toContain("Something else changed since.")
  expect([nameOf(), p.wall('x').start.y]).toEqual(['Plan B', 9500])
  p.ctrlZ()
  await p.saved()
  expect(undo(renamed)).toBeNull()
  await p.saved()
  expect([nameOf(), p.wall('x').start.y]).toEqual(['Plan A', 9000])
  expect(undo(renamed)?.message).toBe('That change is already undone. Nothing was undone.')
  expect(nameOf()).toBe('Plan A')
}, 120_000)

it('forgets view notice keys across a model reset, even when the same view comes back', async () => {
  const p = await open()
  const send = async (command: kernel.Command) => {
    act(() => { expect(p.session.submitCommand(command, 'a view change')).toBeNull() })
    const edit = p.session.sentEdit()
    if (!edit) throw new Error('no edit')
    await p.saved()
    return edit
  }
  const name = () => {
    const view = p.session.confirmedModel()?.elements.v
    return view?.kind === 'view' ? view.name : null
  }
  await send({ type: 'create_view', viewId: 'v', name: 'Plan A', viewType: 'detail' })
  const renamed = await send({ type: 'rename_view', viewId: 'v', name: 'Plan B' })
  const earlier = p.session.confirmedModel()
  const newer = await send({ type: 'rename_view', viewId: 'v', name: 'Plan C' })
  p.ctrlZ()
  await p.saved()
  const latest = p.session.confirmedModel()
  if (!earlier || !latest) throw new Error('no saved model')
  expect(name()).toBe('Plan B')

  // Roll back below the saved revision, then catch up to the same content on the live server.
  p.tellSam({ type: 'welcome', protocol: sync.serverProtocol(), canWrite: true, model: earlier })
  await waitFor(() => expect(p.session.confirmedModel()?.revision).toBe(earlier.revision))
  p.tellSam({ type: 'welcome', protocol: sync.serverProtocol(), canWrite: true, model: latest })
  await p.saved()
  act(() => { expect(p.session.undoEdit(renamed)?.message).toContain("can't be undone from here") })
  expect(await p.revision()).toBe(latest.revision)
  expect(name()).toBe('Plan B')

  // Redo must not revive the other notice. The ordinary shortcuts still work.
  act(() => { expect(p.session.redo()).toBeNull() })
  await p.saved()
  expect(name()).toBe('Plan C')
  act(() => { expect(p.session.undoEdit(newer)?.message).toContain("can't be undone from here") })
  p.ctrlZ()
  await p.saved()
  expect(name()).toBe('Plan B')
  p.ctrlZ()
  await p.saved()
  expect(name()).toBe('Plan A')
}, 120_000)

it('still loads an undo list an older page saved, and never takes an edit from it for its own', async () => {
  // Without the edit's key, as older pages wrote it.
  const history = { undoStack: [{ revision: 3, label: 'move a wall', seq: 1 }], redoStack: [], undoSeq: 1 }
  const p = await open({ history })
  expect(readPersistedUndoHistory(p.modelId, SAM).undoStack).toEqual(history.undoStack)
  expect(p.session.undoState().undo).toBe('move a wall')
  p.height(NINE_FT)
  await p.saved()
  p.ctrlZ()
  await p.saved()
  await pressUndoHeight()
  expect(p.session.undoState().undo).toBe('move a wall')
  expect(said().join('\n')).toContain('That change is already undone. Nothing was undone.')
}, 120_000)

it('takes back its own edit after a newer change to a view was refused', async () => {
  const p = await open()
  act(() => { expect(p.session.submitCommand({ type: 'create_view', viewId: 'v', name: 'Plan A', viewType: 'detail' }, 'a view change')).toBeNull() })
  await p.saved()
  p.height(NINE_FT)
  await p.saved()
  p.slow(true)
  await p.alexUnheard({ type: 'delete_view', viewId: 'v' })
  act(() => { expect(p.session.submitCommand({ type: 'rename_view', viewId: 'v', name: 'Plan B' }, 'the refused change')).toBeNull() })
  p.slow(false)
  await p.saved()
  await pressUndoHeight()
  await p.saved()
  expect(p.wall('w').height).toBe(3000)
  expect(p.session.undoState().undo).not.toBe('the refused change')
}, 120_000)

it('leaves a view edit on the undo list when it was refused at first, then redone and saved', async () => {
  const p = await open()
  const nameOf = () => { const v = p.session.syncChannel()?.view()?.elements.v; return v && 'name' in v ? v.name : null }
  act(() => { expect(p.session.submitCommand({ type: 'create_view', viewId: 'v', name: 'Plan A', viewType: 'detail' }, 'add the view')).toBeNull() })
  await p.saved()
  p.drag()
  const drag = p.session.sentEdit()
  if (!drag) throw new Error('no edit')
  await p.saved()
  p.deaf(true)
  act(() => {
    expect(p.session.submitCommand({ type: 'rename_view', viewId: 'v', name: 'Plan B' }, 'rename the view')).toBeNull()
    expect(p.session.undo()).toBeNull()
  })
  // The server goes back before it decides either of them, and sends a fresh copy.
  act(() => p.tellSam({ type: 'head', revision: 0 }))
  await waitFor(() => expect(p.session.confirmedModel()).toBeNull())
  p.deaf(false)
  await waitFor(() => expect(p.session.confirmedModel()).not.toBeNull())
  await settle()
  expect(nameOf()).toBe('Plan A')
  act(() => { expect(p.session.redo()).toBeNull() })
  await p.saved()
  expect(nameOf()).toBe('Plan B')
  // Undo in the drag's notice: refused, and the rename stays the newest edit.
  act(() => { expect(p.session.undoEdit(drag)).not.toBeNull() })
  expect(p.session.undoState().undo).toBe('rename the view')
  act(() => { expect(p.session.undo()).toBeNull() })
  await p.saved()
  expect([nameOf(), p.wall('x').start.y]).toEqual(['Plan A', 9500])
}, 120_000)

it('gives the full 20 seconds again on each press while saving', () => {
  jest.useFakeTimers()
  try {
    render(<Toaster />)
    const session = { undoEdit: () => ({ message: 'Still saving.', wait: true }) } as unknown as ModelSession
    act(() => noticeWithUndo('Set the wall height', { key: 'k', modelId: 'm' }, () => session))
    const pass = (seconds: number) => act(() => { jest.advanceTimersByTime(seconds * 1000) })
    const press = () => {
      const button = undoHeight()
      if (!button) throw new Error('the notice is closed')
      act(() => { fireEvent.click(button) })
    }
    pass(1)
    press()
    pass(15)
    // A mouse over the notice stops its time.
    const list = document.querySelector('[data-sonner-toaster]')
    if (!list) throw new Error('no notices')
    fireEvent.mouseEnter(list)
    press()
    fireEvent.mouseLeave(list)
    pass(15)
    expect(undoHeight()).toBeDefined()
    pass(10)
    expect(undoHeight()).toBeUndefined()
  } finally {
    jest.useRealTimers()
  }
})

describe('after an edit by someone else', () => {
  it('still takes back its own edit, and leaves theirs', async () => {
    const p = await open()
    p.height(NINE_FT)
    await p.saved()
    await p.alex({ type: 'move_elements', ids: ['x'], delta: { x: 0, y: 500 } })
    expect(undoHeight()).toBeDefined()
    await pressUndoHeight()
    await p.saved()
    expect(p.wall('w').height).toBe(3000)
    expect(p.wall('x').start.y).toBe(9500)
  }, 120_000)

  it('is refused, with the reason, when they changed the same wall', async () => {
    const p = await open()
    p.height(NINE_FT)
    await p.saved()
    await p.alex({ type: 'set_element_thickness', elementIds: ['w'], thicknessMm: 300 })
    await pressUndoHeight()
    await p.saved()
    expect(p.wall('w')).toMatchObject({ height: NINE_FT_MM, thickness: 300 })
    expect(said().join('\n')).toMatch(/Alex changed this since/)
  }, 120_000)
})
