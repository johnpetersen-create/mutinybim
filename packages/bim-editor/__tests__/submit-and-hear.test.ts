/** @jest-environment jsdom */
import * as kernel from '@permitzip/bim-kernel'
import { ModelSession } from '../src/editor/model-session'

const model: kernel.ModelState = { modelId: 'hall', revision: kernel.asRevision(0), elements: {}, connections: [], settings: kernel.DEFAULT_SETTINGS }
const command = { type: 'create_level', levelId: 'l1', name: 'Level 1', elevationMm: 0 } as unknown as kernel.Command
const saved = { status: 'committed', revision: 1, rebased: false }
const refused = { status: 'rejected', error: { code: 'locked', message: 'This branch needs an approval first.', elementIds: [] } }

/** A session whose server answers when told. `during`: what arrives while an edit is still being sent. */
function open(during: (key: string, answer: (key: string, outcome: object) => void) => void = () => {}) {
  const events = { onActivity: jest.fn(), onRefused: jest.fn(), onUndoState: jest.fn() }
  const session = new ModelSession(document.createElement('div'), { kind: 'human', id: 'p1', name: 'Editor' }, events as unknown as ConstructorParameters<typeof ModelSession>[2], async () => null)
  let sent = 0
  const answer = (key: string, outcome: object) =>
    (session as unknown as { settleOutcome(r: object, o: object): void }).settleOutcome({ idempotencyKey: key, command, actor: { id: 'p1' } }, outcome)
  const client = {
    view: () => model,
    branch: () => null,
    serverProtocolOf: () => null,
    dispose: () => {},
    submit: () => {
      const key = `k${++sent}`
      during(key, answer)
      return { ok: true, request: { idempotencyKey: key } }
    },
  }
  Object.assign(session, { kernel, client, view: model, accepted: model })
  return { session, answer }
}

const settled = async (p: Promise<string | null>) => Promise.race([p, new Promise((r) => setTimeout(() => r('still waiting'), 0))])

test('an edit is saved when the model server says so, not when it is sent', async () => {
  const { session, answer } = open()
  const heard = session.submitAndHear(command)
  expect(await settled(heard)).toBe('still waiting')
  answer('another', saved)
  expect(await settled(heard)).toBe('still waiting')
  answer('k1', saved)
  expect(await heard).toBeNull()
})

test('a later refusal comes back in words', async () => {
  const { session, answer } = open()
  const heard = session.submitAndHear(command)
  answer('k1', refused)
  expect(await heard).toBe('This branch needs an approval first.')
})

test("an answer that comes while it is being sent counts only when it is this edit's", async () => {
  const other = open((_key, answer) => answer('another', saved))
  expect(await settled(other.session.submitAndHear(command))).toBe('still waiting')
  const own = open((key, answer) => answer(key, refused))
  expect(await own.session.submitAndHear(command)).toBe('This branch needs an approval first.')
})

test('closing the model answers whoever still waits', async () => {
  const { session } = open()
  const heard = session.submitAndHear(command)
  session.dispose()
  expect(await heard).toMatch(/closed before it answered/)
})

test('a wall callback and a pending promise hear only their own outcomes, once each', async () => {
  const { session, answer } = open()
  const wall = jest.fn()
  const existing = session.submitAndHear(command)
  expect(session.submitCommand(command, 'Wall', wall)).toBeNull()
  answer('k2', refused)
  expect(await settled(existing)).toBe('still waiting')
  answer('k1', saved)
  expect(await existing).toBeNull()
  expect(wall.mock.calls).toEqual([['This branch needs an approval first.']])
})

test('a wall edit still hears an answer received during submission', () => {
  const { session } = open((key, answer) => answer(key, saved))
  const wall = jest.fn()
  expect(session.submitCommand(command, 'Wall', wall)).toBeNull()
  session.dispose()
  expect(wall.mock.calls).toEqual([[null]])
})
