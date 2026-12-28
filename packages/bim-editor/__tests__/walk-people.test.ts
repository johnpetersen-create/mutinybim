import { importedBodiesEpoch, meshFileBodies, meshFileDigestsIn, meshFileOf, meshFilePartModel, PLAY_MODEL_ID, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { WalkPeople } from '../src/editor/walk/walk-people'

const file = meshFileOf({ positions: Float64Array.from([0, 0, 0, 900, 0, 0, 0, 900, 0, 0, 0, 900]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) })
const definition = (typeName: string): PartTypeDefinition => ({
  familyName: typeName, typeName, category: 'generic', typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: [], source: { kind: 'builtin', libraryVersion: '1' }, model: meshFilePartModel(file.info),
})
const list = { everyday: ['ann'], figures: [{ id: 'ann', name: 'Ann', hands: { hand: '#c48d76', finish: 'skin' } }, { id: 'ben', name: 'Ben', hands: { hand: 'red' } }] }
const reply = (status: number, { body, bytes }: { readonly body?: unknown; readonly bytes?: Uint8Array } = {}) => ({
  ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body), arrayBuffer: async () => Uint8Array.from(bytes ?? []).buffer,
})
const settle = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms))

function host({ bytes = file.bytes, listed = true }: { bytes?: Uint8Array | null; listed?: boolean } = {}) {
  const state = { bytes, listed }
  const read = jest.fn(async ({ id }: { readonly id?: string }) => {
    if (!state.listed) return reply(503, { body: { error: 'Not now.' } })
    return reply(200, { body: id === undefined ? list : { definition: ['ann', 'ben', 'cam'].includes(id) ? definition(id) : null } })
  })
  const send = jest.fn(async (_: { readonly id: string }) => (state.bytes ? reply(200, { bytes: state.bytes }) : reply(404)))
  return { state, read, send, people: new WalkPeople({ read, file: send }) }
}

let at: ReturnType<typeof host>
let said: jest.SpyInstance[] = []
beforeEach(() => { said = (['warn', 'error'] as const).map((method) => jest.spyOn(console, method).mockImplementation(() => undefined)) })
afterEach(() => { at.people.dispose(); for (const spy of said) spy.mockRestore() })

test('asks nothing before a walk begins, then who there are, and reads one figure when somebody is seen as them', async () => {
  at = host()
  const { people, read, send } = at
  expect([people.everyday(), people.has('ann'), people.figure('ann')]).toEqual([null, null, null])
  await settle(50)
  expect(read).not.toHaveBeenCalled()
  const told = jest.fn()
  people.onChange(told)
  people.begin()
  people.begin()
  await settle(50)
  expect(read).toHaveBeenCalledTimes(1)
  expect([people.everyday(), people.has('ben'), told.mock.calls.length]).toEqual([['ann'], true, 1])
  // Their hands come with the list, before any figure.
  expect([people.hands('ann'), people.hands('ben')]).toEqual([{ hand: '#c48d76', finish: 'skin' }, null])
  expect(send).not.toHaveBeenCalled()
  const drawings = importedBodiesEpoch()
  for (let i = 0; i < 5; i++) people.figure('ann')
  expect(people.awaits('ann')).toBe(true)
  await settle()
  expect(send.mock.calls.map(([{ id }]) => id)).toEqual(['ann'])
  const ann = people.figure('ann')
  expect(ann?.typeName).toBe('ann')
  expect(people.awaits('ann')).toBe(false)
  // Held under an id of its own, so the building isn't drawn again for it, and a guest's building doesn't have it.
  expect(ann && meshFileBodies.has(people.filesOf(ann) ?? '', meshFileDigestsIn(ann)[0] ?? '')).toBe(true)
  expect(meshFileBodies.has(PLAY_MODEL_ID, file.info.digest)).toBe(false)
  expect(importedBodiesEpoch()).toBe(drawings)
})

test('finds somebody a walk names who is not on the list, and says no for a name nobody has', async () => {
  at = host()
  const { people, read } = at
  people.begin()
  await settle(50)
  expect([people.has('cam'), people.has('nobody')]).toEqual([null, null])
  await settle(50)
  expect([people.has('cam'), people.has('nobody')]).toEqual([true, false])
  // Anyone in the walk can say they are anybody. Only so many are asked about.
  for (let i = 0; i < 500; i++) people.has(`made-up-${i}`)
  expect(read.mock.calls.length).toBeLessThan(70)
})

test.each([
  ['is gone', null],
  ['is another file', file.bytes.slice(0, -4)],
])('leaves a figure whose file %s alone until the next walk, and asks for it once', async (_, bytes) => {
  at = host({ bytes })
  const { people, send, state } = at
  people.begin()
  await settle(50)
  people.figure('ann')
  await settle()
  for (let i = 0; i < 5; i++) expect(people.figure('ann')).toBeNull()
  expect([people.awaits('ann'), people.everyday(), send.mock.calls.length]).toEqual([false, ['ann'], 1])
  state.bytes = file.bytes
  people.begin()
  people.figure('ann')
  await settle()
  expect(people.figure('ann')?.typeName).toBe('ann')
})

test('asks again on the next walk about somebody the host could not be asked about, and no more names than before', async () => {
  at = host()
  const { people, read, state } = at
  people.begin()
  await settle(50)
  state.listed = false
  for (let i = 0; i < 70; i++) people.has(i === 0 ? 'cam' : `made-up-${i}`)
  await settle(50)
  // This walk leaves them alone, and nobody waits for them.
  expect([people.has('cam'), people.awaits('cam'), read.mock.calls.length]).toEqual([false, false, 65])
  state.listed = true
  people.begin()
  expect(people.has('cam')).toBeNull()
  await settle(50)
  expect(people.has('cam')).toBe(true)
  people.figure('cam')
  await settle()
  expect(people.figure('cam')?.typeName).toBe('cam')
  // A host that says it has nobody by a name is believed, on later walks too.
  for (let walk = 0; walk < 3; walk++) {
    people.begin()
    for (let i = 0; i < 200; i++) people.has(`made-up-${i}`)
    await settle(20)
  }
  expect(read).toHaveBeenCalledTimes(65 + 64)
})

test('knows nobody while the host cannot say, and asks again on the next walk', async () => {
  at = host({ listed: false })
  at.people.begin()
  await settle(50)
  expect(at.people.everyday()).toBeNull()
  at.state.listed = true
  at.people.begin()
  await settle(50)
  expect(at.people.everyday()).toEqual(['ann'])
})
