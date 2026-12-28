/** @jest-environment jsdom */
import * as kernel from '@permitzip/bim-kernel'
import { ModelSession } from '../src/editor/model-session'
import { readThenEdit } from '../src/editor/read-then-edit'

const model: kernel.ModelState = { modelId: 'hall', revision: kernel.asRevision(0), elements: {}, connections: [], settings: kernel.DEFAULT_SETTINGS }
const command = { type: 'create_level', levelId: 'l1', name: 'Level 1', elevationMm: 0 } as unknown as kernel.Command
const MAIN = 'hall', BRANCH = 'hall~try'
const refused = { status: 'rejected', error: { code: 'invalid_value', message: 'This file is too big.', elementIds: [] } }

/** A page on Main whose file is read when told, and whose server answers when told. */
function page() {
  const events = { onRefused: jest.fn(), onActivity: jest.fn(), onUndoState: jest.fn(), onPresence: jest.fn(), onStatus: jest.fn(), onProblem: jest.fn() }
  const session = new ModelSession(document.createElement('div'), { kind: 'human', id: 'p1', name: 'Editor' }, events as unknown as ConstructorParameters<typeof ModelSession>[2], async () => null)
  const sent: { readonly to: string | null; readonly key: string }[] = []
  const client = {
    view: () => model, branch: () => null, serverProtocolOf: () => null, dispose: () => {}, saveState: () => ({ pending: 0 }),
    submit: () => {
      const key = `k${sent.length}`
      sent.push({ to: session.liveModelId(), key })
      return { ok: true, request: { idempotencyKey: key } }
    },
  }
  const inside = session as unknown as { connect(sync: unknown, to: { url: string; modelId: string }): void; settleOutcome(r: object, o: object): void }
  // What opening the line to a model leaves behind, without the line.
  inside.connect = (_sync, authority) => { Object.assign(session, { authority, client, view: model, accepted: model }) }
  Object.assign(session, { kernel, syncModule: {} })
  inside.connect(null, { url: 'ws://here', modelId: MAIN })
  let arrive: (bytes: string) => void = () => {}
  let current: ModelSession | null = session
  const edit = jest.fn((bytes: string) => ({ command, label: `Attach ${bytes}` }))
  return {
    events, session, sent, edit,
    answer: (outcome: object) => { inside.settleOutcome({ idempotencyKey: sent.at(-1)?.key, command, actor: { id: 'p1' } }, outcome) },
    go: (modelId: string) => { expect(session.reconnect({ url: 'ws://here', modelId })).toBeNull() },
    replace: (next: ModelSession | null) => { current = next },
    arrive: () => { arrive('lamp') },
    start: () => readThenEdit({ session: () => current, read: () => new Promise<string>((resolve) => { arrive = resolve }), edit }),
  }
}
const settled = (p: Promise<string | null>) => Promise.race([p, new Promise((r) => setTimeout(() => r('still waiting'), 0))])

test('an edit is made in the copy it was asked for in, and is done when the server says so', async () => {
  const { start, arrive, answer, sent, events } = page()
  const done = start()
  arrive()
  expect(await settled(done)).toBe('still waiting')
  expect(sent.map(({ to }) => to)).toEqual([MAIN])
  answer({ status: 'committed', revision: 1, rebased: false })
  expect(await done).toBeNull()
  expect(events.onRefused).not.toHaveBeenCalled()
})

test.each([['to another branch', [BRANCH]], ['to another branch and back', [BRANCH, MAIN]]])('nothing is changed for somebody who moved %s meanwhile, and they hear why', async (_, moves) => {
  const { start, go, arrive, sent, edit } = page()
  const done = start()
  moves.forEach(go)
  arrive()
  expect(await done).toMatch(/opened, or this one was reloaded/)
  expect(edit).not.toHaveBeenCalled()
  expect(sent).toEqual([])
})

test('nor in a page that was opened again', async () => {
  const own = page(), again = page()
  const done = own.start()
  own.replace(again.session)
  own.arrive()
  expect(await done).toMatch(/opened, or this one was reloaded/)
  expect([own.sent, again.sent]).toEqual([[], []])
})

test('being sent to the copy that is already open is no move', async () => {
  const { start, go, arrive, sent } = page()
  void start()
  go(MAIN)
  arrive()
  await new Promise((r) => setTimeout(r, 0))
  expect(sent).toHaveLength(1)
})

test('a refusal is told once, to whoever asked', async () => {
  const { start, arrive, answer, events } = page()
  const done = start()
  arrive()
  await settled(done)
  answer(refused)
  expect(await done).toBe('This file is too big.')
  expect([events.onRefused.mock.calls, events.onActivity.mock.calls]).toEqual([[], []])
})

test('who only waits to hear still has it shown for them', async () => {
  const { session, answer, events } = page()
  const heard = session.submitAndHear(command)
  answer(refused)
  expect(await heard).toBe('This file is too big.')
  expect(events.onRefused.mock.calls).toEqual([['This file is too big.']])
})

test('a file that can’t be read and an edit that can’t be made are answers too', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => {})
  const { session, sent } = page()
  expect(await readThenEdit({ session: () => session, read: () => Promise.reject(new Error("Couldn't read this 3D file.")), edit: () => 'x' })).toBe("Couldn't read this 3D file.")
  expect(await readThenEdit({ session: () => session, read: async () => 1, edit: () => 'That part is gone.' })).toBe('That part is gone.')
  expect(await readThenEdit({ session: () => null, read: async () => 1, edit: () => ({ command, label: 'x' }) })).toMatch(/isn't open/)
  expect(sent).toEqual([])
  error.mockRestore()
})
