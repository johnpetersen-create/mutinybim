/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node","node-addons"]}
 *
 * The notice after an edit, and which edit its Undo takes back: the whole editor on a live model server. Only the 3D view is left out.
 */
import { once } from 'node:events'
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
import { OpenRoomsAlert } from '../src/editor/spaces/OpenRoomsAlert'
import { noticeWithUndo, undoOrSay } from '../src/editor/undo-notice'
import { TooltipProvider } from '../src/ui/tooltip'

/** A busy computer can take a while. */
configure({ asyncUtilTimeout: 30_000 })

/** What the editor hands every panel to send an edit with (`submitWithUndo`). */
let submit: (command: kernel.Command, label?: string) => string | null = () => 'not open yet'
jest.mock('../src/editor/organization/OrganizationStatusBar', () => {
  const real = jest.requireActual('../src/editor/organization/OrganizationStatusBar')
  return { ...real, OrganizationStatusBar: (props: { submit: typeof submit }) => { submit = props.submit; return null } }
})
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
async function open({ history, also }: { readonly history?: PersistedUndoHistory; readonly also?: readonly kernel.Command[] } = {}) {
  const m = twoLevels('edit-notices')
  for (const [id, y] of [['w', 0], ['x', 9000]] as const) {
    m.ok({ type: 'create_element', kind: 'wall', elementId: id, levelId: 'L1', size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: 'line', start: { x: 0, y }, end: { x: 6000, y } } })
  }
  for (const command of also ?? []) m.ok(command)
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

  await waitFor(() => { if (!sam?.confirmedModel() || !alex.confirmedModel()) throw new Error('not live yet') })
  const wall = (id: string): kernel.Wall => {
    const el = sam?.syncChannel()?.view()?.elements[id]
    if (el?.kind !== 'wall') throw new Error(`no wall ${id}`)
    return el
  }
  act(() => samEvents?.onSelection({ kind: 'authored', element: wall('w') }))
  await screen.findByTestId('architecture-wall-height')

  const saved = async () => {
    await waitFor(async () => {
      expect(sam?.syncChannel()?.saveState().pending).toBe(0)
      expect(sam?.confirmedModel()?.revision).toBe((await sequencer.head()).revision)
    })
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
      await waitFor(() => expect(session.confirmedModel()?.modelId).toBe(id))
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
/** Let answers arrive and closed notices fade. In small steps, so on a busy computer waiting answers still get their turn. */
const settle = () => act(async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 10)) })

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

it('Unlock clears a lock set from a plan, and one of its own, as one edit, and says why when it is refused', async () => {
  const p = await open({ also: [
    { type: 'lock_elements', elementIds: ['w'], state: 'existing', reason: 'Surveyed' },
    { type: 'set_element_locks', ids: ['w'], locked: true },
  ] })
  const locks = () => {
    const view = p.session.syncChannel()?.view()
    if (!view) throw new Error('no model')
    return [kernel.lockOf(view.elements.w)?.lock.reason, kernel.organizationOf(view).lockedElementIds.has('w')]
  }
  const pin = () => screen.getByTestId('selection-pin-button')
  const before = await p.revision()
  expect(pin()).toHaveTextContent('Unlock')
  fireEvent.click(pin())
  await p.saved()
  expect(locks()).toEqual([undefined, false])
  expect(await p.revision()).toBe(before + 1)
  p.ctrlZ()
  await p.saved()
  expect(locks()).toEqual(['Surveyed', true])
  fireEvent.click(pin())
  await p.saved()
  expect(locks()).toEqual([undefined, false])

  await p.alex({ type: 'set_element_locks', ids: ['w'], locked: true })
  fireEvent.click(pin())
  await p.saved()
  expect(locks()).toEqual([undefined, false])
  p.ctrlZ()
  await p.saved()
  expect(locks()).toEqual([undefined, true])
  act(() => { expect(p.session.redo()).toBeNull() })
  await p.saved()
  expect(locks()).toEqual([undefined, false])

  // The button follows locks set after the wall was picked, by this person or another, and never replaces theirs.
  fireEvent.click(pin())
  await p.saved()
  expect(locks()).toEqual(['Pinned by user', false])
  expect(pin()).toHaveTextContent('Unlock')
  fireEvent.click(pin())
  await p.saved()
  expect(locks()).toEqual([undefined, false])
  await p.alex({ type: 'lock_elements', elementIds: ['w'], state: 'issued', reason: 'Permit' })
  expect(pin()).toHaveTextContent('Unlock')
  fireEvent.click(pin())
  await p.saved()
  expect(locks()).toEqual([undefined, false])

  await p.alex({ type: 'lock_category', category: 'walls', locked: true })
  expect(pin()).toHaveTextContent('Lock')
  fireEvent.click(pin())
  await settle()
  expect(locks()).toEqual([undefined, false])
  expect(said().join('\n')).toContain('Unlock the category first.')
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
    // It says what to do, and stays up for the second press.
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

it('says once that an edit is still saving, however often Ctrl+Z is pressed', async () => {
  const p = await open()
  p.slow(true)
  p.drag()
  for (let i = 0; i < 3; i++) act(() => void p.ctrlZ())
  await waitFor(() => expect(said().filter((words) => words?.includes('is still saving'))).toHaveLength(1))
  await settle()
  expect(said().filter((words) => words?.includes('is still saving'))).toHaveLength(1)
}, 120_000)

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
    await waitFor(() => expect(p.received(edit.key)).toBeGreaterThan(sent))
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
  act(() => { expect(p.session.submitCommand({ type: 'rename_view', viewId: 'v', name: 'Plan B' }, 'rename the view')).toBeNull() })
  const rename = p.session.sentEdit()
  if (!rename) throw new Error('no edit')
  const refused: sync.CommitOutcome = { status: 'rejected', error: { code: 'conflict', message: 'Not now.', elementIds: [kernel.asElementId('v')] } }
  act(() => p.tellSam({ type: 'outcome', idempotencyKey: rename.key, outcome: refused }))
  await p.saved()
  p.deaf(false)
  expect(nameOf()).toBe('Plan A')
  expect(p.session.undoState().undo).toBe('rename the view')
  // Alex gives it the same name, so there is something for Sam's Undo to take back.
  await p.alex({ type: 'rename_view', viewId: 'v', name: 'Plan B' })
  act(() => { expect(p.session.undo()).toBeNull() })
  await p.saved()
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

it('stays 20 seconds with a warning, and the usual few without', () => {
  jest.useFakeTimers()
  try {
    render(<Toaster />)
    act(() => {
      noticeWithUndo('With a warning', { key: 'k1', modelId: 'm', note: 'Recess r is no longer cut.' }, () => null)
      noticeWithUndo('Without', { key: 'k2', modelId: 'm' }, () => null)
    })
    const pass = (seconds: number) => act(() => { jest.advanceTimersByTime(seconds * 1000) })
    pass(10)
    expect(said()).toEqual([expect.stringMatching(/^With a warning/)])
    pass(8)
    expect(said()).toHaveLength(1)
    pass(5)
    expect(said()).toEqual([])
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
    // In one place that a screen reader reads out, not in the hint bar too.
    const read = [...document.querySelectorAll('[aria-live]')].filter((el) => el.textContent?.includes('Alex changed this since'))
    expect(read).toHaveLength(1)
  }, 120_000)
})

/** The same notice as `undoHeight`, whole. */
const recessNotices = () => notices().filter((el) => el.textContent?.includes('Recess r in Wall w'))
const recessIn = (wallId: string, cutId: string): kernel.Command => ({ type: 'set_wall_cut', wallId, cutId, cut: { kind: 'recess', face: 'left', fromMm: 1000, toMm: 1800, bottomMm: 500, topMm: 1500, depthMm: 100 } })
const RECESS = recessIn('w', 'r')
const thin = (thicknessMm: number): kernel.Command => ({ type: 'set_element_thickness', elementIds: ['w'], thicknessMm })

describe('an edit that leaves a recess uncut', () => {
  it('says so in its one notice, whose Undo takes it back', async () => {
    const p = await open({ also: [RECESS] })
    act(() => { expect(submit(thin(90), 'set the wall thickness')).toBeNull() })
    await p.saved()
    expect(said()).toEqual([expect.stringMatching(/^Set the wall thicknessRecess r in Wall w is no longer cut, .*Undo$/)])
    fireEvent.click(recessNotices()[0]?.querySelector('button[data-action]') ?? document.body)
    await p.saved()
    expect(p.wall('w').thickness).toBe(200)
    // The warning is gone, and the undo says the recess is back.
    expect(said()).toEqual([expect.stringMatching(/^Recess r in Wall w is cut again/)])
  }, 120_000)

  it('names two when it leaves more uncut', async () => {
    const also = [1000, 2000, 3000, 4000].map((fromMm, i): kernel.Command => ({ type: 'set_wall_cut', wallId: 'w', cutId: `r${i + 1}`, cut: { kind: 'recess', face: 'left', fromMm, toMm: fromMm + 800, bottomMm: 500, topMm: 1500, depthMm: 100 } }))
    const p = await open({ also })
    act(() => { expect(submit(thin(90), 'set the wall thickness')).toBeNull() })
    await p.saved()
    expect(said()).toEqual([expect.stringMatching(/^Set the wall thicknessRecess r1 .*Recess r2 .*fits again\. More recesses changed; run the model checks to see which don't fit\.Undo$/)])
    expect(said().join()).not.toContain('Recess r3')
  }, 120_000)

  it('does too for an edit without a notice of its own, such as a drag', async () => {
    const p = await open({ also: [RECESS] })
    act(() => { expect(p.session.submitCommand(thin(90))).toBeNull() })
    await p.saved()
    expect(said()).toEqual([expect.stringMatching(/^Your changeRecess r in Wall w is no longer cut, .*Undo$/)])
  }, 120_000)

  it('keeps the warning beside "still saving", and is closed by Ctrl+Z', async () => {
    const p = await open({ also: [RECESS] })
    p.slow(true)
    act(() => { expect(submit(thin(90), 'set the wall thickness')).toBeNull() })
    await settle()
    const warning = recessNotices()[0]?.querySelector('[data-description] span')
    // What a screen reader reads out: the words that are new.
    const read: string[] = []
    const watch = new MutationObserver((changes) => { for (const c of changes) for (const n of c.type === 'characterData' ? [c.target] : c.addedNodes) if (n.textContent?.trim()) read.push(n.textContent) })
    watch.observe(document.querySelector('[data-sonner-toaster]')?.closest('section') ?? document.body, { subtree: true, childList: true, characterData: true })
    fireEvent.click(recessNotices()[0]?.querySelector('button[data-action]') ?? document.body)
    await settle()
    watch.disconnect()
    expect(warning?.textContent).toContain('no longer cut')
    expect(read).toEqual(['Still saving. Wait a moment, then press Undo again.'])
    expect(said()).toEqual([expect.stringMatching(/no longer cut, .*fits again\. Still saving\. Wait a moment, then press Undo again\.Undo$/)])
    p.slow(false)
    await p.saved()
    p.ctrlZ()
    await p.saved()
    expect(said()).toEqual([expect.stringMatching(/is cut again/)])
  }, 120_000)

  it('takes the warning away when the server refuses the edit', async () => {
    const p = await open({ also: [RECESS] })
    p.slow(true)
    await p.alexUnheard({ type: 'delete_elements', ids: ['w'], policy: 'cascade' })
    act(() => { expect(submit(thin(90), 'set the wall thickness')).toBeNull() })
    await settle()
    expect(recessNotices()).toHaveLength(1)
    p.slow(false)
    await p.saved()
    expect(said().join()).not.toContain('no longer cut')
  }, 120_000)

  it('names the one that is lost before those that are cut again', async () => {
    const second = ['x1', 'x2'].map((cutId, i): kernel.Command => ({ type: 'set_wall_cut', wallId: 'x', cutId, cut: { kind: 'recess', face: 'left', fromMm: 1000 + i * 1000, toMm: 1800 + i * 1000, bottomMm: 500, topMm: 1500, depthMm: 100 } }))
    const p = await open({ also: [...second, { type: 'set_element_thickness', elementIds: ['x'], thicknessMm: 90 }, RECESS] })
    act(() => { expect(submit({ type: 'batch_edits', label: 'Two walls', commands: [{ type: 'set_element_thickness', elementIds: ['x'], thicknessMm: 200 }, { type: 'set_element_thickness', elementIds: ['w'], thicknessMm: 90 }] }, 'two walls')).toBeNull() })
    await p.saved()
    expect(said()).toEqual([expect.stringMatching(/^Two wallsRecess r in Wall w is no longer cut, .*Recess x1 in Wall x is cut again\. More recesses changed/)])
  }, 120_000)

  it('takes the warning away when the model is reloaded without the edit, and keeps that of a saved one', async () => {
    const p = await open({ also: [RECESS, recessIn('x', 'q')] })
    act(() => { expect(submit({ type: 'set_element_thickness', elementIds: ['x'], thicknessMm: 90 }, 'set the other wall')).toBeNull() })
    await p.saved()
    p.deaf(true)
    act(() => { expect(submit(thin(90), 'set the wall thickness')).toBeNull() })
    await settle()
    expect(recessNotices()).toHaveLength(1)
    // The server went back to an earlier model, and sends a fresh copy.
    act(() => p.tellSam({ type: 'head', revision: 0 }))
    await waitFor(() => expect(p.session.confirmedModel()).toBeNull())
    p.deaf(false)
    await waitFor(() => expect(p.session.confirmedModel()).not.toBeNull())
    await settle()
    expect(p.wall('w').thickness).toBe(200)
    expect(recessNotices()).toEqual([])
    expect(said().join()).toContain('Recess q in Wall x is no longer cut')
  }, 120_000)

  it('takes the warning away on a switch to another branch', async () => {
    const p = await open({ also: [RECESS] })
    act(() => { expect(submit(thin(90), 'set the wall thickness')).toBeNull() })
    await p.saved()
    expect(recessNotices()).toHaveLength(1)
    await p.goTo(OTHER)
    expect(p.wall('w').thickness).toBe(200)
    expect(recessNotices()).toEqual([])
  }, 120_000)

  it('takes back nothing after a newer edit, and says why', async () => {
    const p = await open({ also: [RECESS] })
    act(() => { expect(submit(thin(90), 'set the wall thickness')).toBeNull() })
    await p.saved()
    p.drag()
    await p.saved()
    fireEvent.click(recessNotices()[0]?.querySelector('button[data-action]') ?? document.body)
    await p.saved()
    expect([p.wall('w').thickness, p.wall('x').start.y]).toEqual([90, 9500])
    expect(said().join()).toContain('Something else changed since.')
  }, 120_000)
})

describe('what every panel gets back when it sends an edit', () => {
  it.each<[string, object, string, string]>([
    ['a wall', thin(150), 'set the wall thickness', 'Set the wall thickness'],
    ['a new element', { type: 'create_element', kind: 'wall', elementId: 'n', levelId: 'L1', size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: 'line', start: { x: 0, y: 20_000 }, end: { x: 6000, y: 20_000 } } }, 'add a wall', 'Add a wall'],
    ['a delete', { type: 'delete_elements', ids: ['x'], policy: 'cascade' }, 'delete the wall', 'Delete the wall'],
    ['a view', { type: 'create_view', viewId: 'v', name: 'Plan A', viewType: 'detail' }, 'create Plan A', 'Create Plan A'],
    ['a sheet', { type: 'create_sheet', sheetId: 's', number: 'A-1', name: 'Plans' }, 'create sheet A-1', 'Create sheet A-1'],
    ['several at once', { type: 'batch_edits', label: 'Two walls', commands: [thin(150), { type: 'move_elements', ids: ['x'], delta: { x: 0, y: 500 } }] }, 'two walls', 'Two walls'],
  ])('is null for %s, with one notice and Undo', async (_kind, command, label, title) => {
    const p = await open()
    let answer: string | null = 'not sent'
    act(() => { answer = submit(command as kernel.Command, label) })
    expect(answer).toBeNull()
    await p.saved()
    expect(said()).toEqual([`${title}Undo`])
  }, 120_000)

  it('is the reason for a refused edit, with no notice', async () => {
    const p = await open()
    let answer: string | null = null
    act(() => { answer = submit({ type: 'move_elements', ids: ['nowhere'], delta: { x: 0, y: 500 } }, 'move it') })
    expect(answer).toEqual(expect.stringMatching(/\w+/))
    await p.saved()
    expect(said()).toEqual([])
  }, 120_000)
})

describe('Undo under "A room is no longer closed"', () => {
  const side = (id: string, x1: number, y1: number, x2: number, y2: number): kernel.Command => ({ type: 'create_element', kind: 'wall', elementId: id, levelId: 'L1', size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: 'line', start: { x: x1, y: y1 }, end: { x: x2, y: y2 } } })
  const ROOM: readonly kernel.Command[] = [
    side('s', 20_000, 0, 26_000, 0), side('e', 26_000, 0, 26_000, 4000), side('n', 26_000, 4000, 20_000, 4000), side('o', 20_000, 4000, 20_000, 0),
    { type: 'place_space_in_walls', spaceId: 'room', levelId: 'L1', seed: { x: 22_500, y: 2000 }, number: '101', name: 'Office' },
  ]
  const OPEN: kernel.Command = { type: 'move_wall', wallId: 'e', delta: { x: 1000, y: 0 }, disjoin: true }
  const isOpen = (p: Awaited<ReturnType<typeof open>>) => { const s = p.session.syncChannel()?.view()?.elements.room; return s?.kind === 'space' && s.bounds.kind === 'bounded' && s.bounds.open !== undefined }
  const mine = (p: Awaited<ReturnType<typeof open>>) => p.session.roomOpenedBy(kernel.asElementId('room'))

  it('is there for your own edit, takes back that edit, and is there again after Redo', async () => {
    const p = await open({ also: ROOM })
    act(() => { expect(submit(OPEN, 'move the wall')).toBeNull() })
    await p.saved()
    expect(isOpen(p)).toBe(true)
    const edit = mine(p)
    if (!edit) throw new Error('no edit')
    expect(p.session.undoEdit(edit)).toBeNull()
    await p.saved()
    expect([isOpen(p), mine(p)]).toEqual([false, null])
    expect(p.session.redo()).toBeNull()
    await p.saved()
    expect([isOpen(p), mine(p)?.key]).toEqual([true, edit.key])
    expect(p.session.undoEdit(edit)).toBeNull()
    await p.saved()
    expect(isOpen(p)).toBe(false)
  }, 120_000)

  it('takes back nothing after a newer edit of yours, and says why', async () => {
    const p = await open({ also: ROOM })
    act(() => { expect(submit(OPEN, 'move the wall')).toBeNull() })
    await p.saved()
    p.drag()
    await p.saved()
    const edit = mine(p)
    if (!edit) throw new Error('no edit')
    act(() => undoOrSay(edit, p.session))
    await p.saved()
    expect([isOpen(p), p.wall('x').start.y]).toEqual([true, 9500])
    expect(said().join()).toContain('Something else changed since.')
  }, 120_000)

  it("isn't there when someone else opened it, also after yours was undone", async () => {
    const p = await open({ also: ROOM })
    act(() => { expect(submit(OPEN, 'move the wall')).toBeNull() })
    await p.saved()
    act(() => { expect(p.session.undo()).toBeNull() })
    await p.saved()
    await p.alex(OPEN)
    expect([isOpen(p), mine(p)]).toEqual([true, null])
  }, 120_000)

  it("isn't there when your Ctrl+Z opened it: an undo can't be undone", async () => {
    const p = await open({ also: [...ROOM, OPEN] })
    const back: kernel.Command = { type: 'move_wall', wallId: 'e', delta: { x: -1000, y: 0 } }
    act(() => { expect(submit(back, 'move it back')).toBeNull() })
    await p.saved()
    expect(isOpen(p)).toBe(false)
    act(() => { expect(p.session.undo()).toBeNull() })
    await p.saved()
    expect([isOpen(p), mine(p)]).toEqual([true, null])
  }, 120_000)

  /** The Undo in the real Spaces panel. */
  const undoButton = () => screen.queryByTestId('spaces-open-room')?.querySelector('button:last-of-type')?.textContent === 'Undo'
  const showSpaces = async () => {
    const plan = await screen.findByTestId('ribbon-group-model-plan')
    fireEvent.keyDown(plan.querySelector('button') ?? plan, { key: 'Enter' })
    fireEvent.click(await screen.findByTestId('ribbon-model-spaces'))
  }

  it('is in the Spaces panel, and takes the edit back there', async () => {
    const p = await open({ also: ROOM })
    await showSpaces()
    act(() => { expect(submit(OPEN, 'move the wall')).toBeNull() })
    await p.saved()
    await screen.findByTestId('spaces-open-room')
    expect(undoButton()).toBe(true)
    fireEvent.click(screen.getByTestId('spaces-open-room').querySelector('button:last-of-type') ?? document.body)
    await p.saved()
    expect(isOpen(p)).toBe(false)
    expect(screen.queryByTestId('spaces-open-room')).toBeNull()
  }, 120_000)

  it("isn't there when someone else's edit, not heard of yet, opened it first", async () => {
    const p = await open({ also: ROOM })
    await showSpaces()
    p.slow(true)
    await p.alexUnheard(OPEN)
    const west: kernel.Command = { type: 'move_wall', wallId: 'o', delta: { x: -1000, y: 0 }, disjoin: true }
    act(() => { expect(submit(west, 'move the other wall')).toBeNull() })
    await settle()
    const edit = mine(p)
    expect(edit).not.toBeNull()
    p.slow(false)
    await p.saved()
    await screen.findByTestId('spaces-open-room')
    expect([isOpen(p), mine(p), undoButton()]).toEqual([true, null, false])
    expect(p.wall('o').start.x).toBe(19_000)
  }, 120_000)

  it("isn't there when the server refused your edit, and someone else's opened it", async () => {
    const p = await open({ also: ROOM })
    await showSpaces()
    p.slow(true)
    await p.alexUnheard({ type: 'delete_elements', ids: ['e'], policy: 'cascade' })
    act(() => { expect(submit(OPEN, 'move the wall')).toBeNull() })
    await settle()
    expect(mine(p)).not.toBeNull()
    p.slow(false)
    await p.saved()
    await screen.findByTestId('spaces-open-room')
    expect([isOpen(p), mine(p), undoButton()]).toEqual([true, null, false])
  }, 120_000)

  it("isn't there when the server refused your Redo, and someone else's edit opened it", async () => {
    const p = await open({ also: ROOM })
    act(() => { expect(submit(OPEN, 'move the wall')).toBeNull() })
    await p.saved()
    act(() => { expect(p.session.undo()).toBeNull() })
    await p.saved()
    p.slow(true)
    await p.alexUnheard({ type: 'delete_elements', ids: ['e'], policy: 'cascade' })
    act(() => { expect(p.session.redo()).toBeNull() })
    expect(mine(p)).not.toBeNull()
    p.slow(false)
    await p.saved()
    expect([isOpen(p), mine(p)]).toEqual([true, null])
  }, 120_000)

  it('stays with the edit that opened the room after a later edit to the room', async () => {
    const p = await open({ also: ROOM })
    act(() => { expect(submit(OPEN, 'move the wall')).toBeNull() })
    await p.saved()
    const first = mine(p)?.key
    act(() => { expect(submit({ type: 'edit_space', spaceId: 'room', name: 'Study' }, 'rename the room')).toBeNull() })
    await p.saved()
    expect(first).toBeDefined()
    expect([isOpen(p), mine(p)?.key]).toEqual([true, first])
  }, 120_000)

  it('is a button only on the rooms your own edits opened', () => {
    const m = twoLevels('rooms')
    for (const command of [...ROOM, OPEN]) m.ok(command)
    const pressed = jest.fn()
    const { rerender } = render(<OpenRoomsAlert model={m.head} undoOpened={() => undefined} />)
    expect(screen.getByTestId('spaces-open-room').textContent).toContain('is no longer closed')
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    rerender(<OpenRoomsAlert model={m.head} undoOpened={(id) => (id === 'room' ? pressed : undefined)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(pressed).toHaveBeenCalledTimes(1)
  })
})
