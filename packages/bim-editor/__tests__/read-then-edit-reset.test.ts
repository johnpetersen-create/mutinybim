/** An edit that waits for a file, while the server puts the model back to an earlier state: the real client and hub. */
import * as kernel from '@permitzip/bim-kernel'
import * as sync from '@permitzip/bim-sync'
import { ModelSession } from '../src/editor/model-session'
import { readThenEdit } from '../src/editor/read-then-edit'

const person: kernel.Actor = { kind: 'human', id: 'p1', name: 'Editor' }
const empty: kernel.ModelState = { modelId: 'hall', revision: kernel.asRevision(0), elements: {}, connections: [], settings: kernel.DEFAULT_SETTINGS }
const level = (id: string): kernel.Command => ({ type: 'create_level', levelId: id, name: `Level ${id}`, elevationMm: 0 })
const serve = async () => new sync.SyncHub(await sync.Sequencer.start(new sync.InMemoryCommitStore(empty)))

/** A page at revision 1, whose edits can be held on their way. */
async function page() {
  let hub = await serve(), held = false
  const onItsWay: Promise<unknown>[] = []
  const settle = async () => { while (onItsWay.length > 0) await Promise.all(onItsWay.splice(0)) }
  // A page that listens to everything and does nothing.
  const events = new Proxy({}, { get: () => () => {} }) as ConstructorParameters<typeof ModelSession>[2]
  const session = new ModelSession(document.createElement('div'), person, events, async () => null)
  const conn: sync.HubConnection = { id: 'page', send: (data) => { inside.client.receive(data) } }
  const socket = {
    readyState: WebSocket.OPEN,
    send: (data: string) => { if (!held || !data.includes('"command"')) onItsWay.push(hub.handle(conn, data)) },
    close: () => {},
  }
  const inside = Object.assign(session, { kernel, socket, openSocket: async () => {}, askStarterLevel: () => {} }) as unknown as {
    client: sync.SyncClient
    connect(module: object, to: { url: string; modelId: string }): void
  }
  inside.connect(sync, { url: 'ws://here', modelId: 'hall' })
  hub.join(conn)
  inside.client.opened()
  await settle()
  expect(await Promise.all([session.submitAndHear(level('first')), settle()])).toEqual([null, undefined])
  return {
    session, settle,
    revision: () => inside.client.confirmedRevision(),
    level: (id: string) => session.element(id),
    hold: () => { held = true },
    reset: async (reconnect: boolean) => {
      expect(inside.client.savedThrough()).toBe(1)
      hub.leave(conn)
      hub = await serve()
      hub.join(conn)
      if (reconnect) {
        inside.client.closed()
        inside.client.opened()
      } else inside.client.checkHead()
      await settle()
    },
  }
}
let open: Awaited<ReturnType<typeof page>>
beforeEach(async () => { open = await page() })
afterEach(() => { open.session.dispose() })

test.each([false, true])('reconnect %s, a reset while the file is read: nothing is changed in the model that came instead', async (reconnect) => {
  let arrive = () => {}
  const edit = jest.fn(() => ({ command: level('second'), label: 'Add' }))
  const done = readThenEdit({ session: () => open.session, read: () => new Promise<void>((resolve) => { arrive = resolve }), edit })
  expect(open.revision()).toBe(1)
  await open.reset(reconnect)
  expect(open.revision()).toBe(0)
  arrive()
  expect(await done).toMatch(/this one was reloaded/)
  await open.settle()
  expect(edit).not.toHaveBeenCalled()
  expect(open.revision()).toBe(0)
})

test.each([false, true])('reconnect %s, a reset while the edit is being saved: whoever waits hears that it was not', async (reconnect) => {
  open.hold()
  const done = readThenEdit({ session: () => open.session, read: async () => {}, edit: () => ({ command: level('second'), label: 'Add' }) })
  await new Promise((r) => setTimeout(r, 0))
  expect(open.level('second')).not.toBeNull()
  await open.reset(reconnect)
  expect(open.level('second')).toBeNull()
  const late = new Promise((r) => setTimeout(() => r('still waiting'), 50))
  expect(await Promise.race([done, late])).toBe('The model was reloaded before this was saved. Try again.')
})
