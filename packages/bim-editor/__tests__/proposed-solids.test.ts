/** @jest-environment node */
import { asElementId, DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from '@permitzip/bim-kernel'
import { proposedSolids } from '../src/editor/meet/proposed'

function after(model: ModelState, command: Command): ModelState {
  const done = withUpgradePolicy(() => true, () => planCommit(model, [], { idempotencyKey: `k-${model.revision}`, baseRevision: model.revision, actor: { id: 'a', name: 'A', kind: 'human' }, command }))
  if (!done.ok) throw new Error(done.error.message)
  return done.model
}
const wall = (elementId: string, y: number): Command => ({ type: 'create_element', elementId, levelId: 'L1', kind: 'wall', placement: { kind: 'line', start: { x: 0, y }, end: { x: 4000, y } }, size: { thicknessMm: 200, heightMm: 2700 } })
const empty: ModelState = { modelId: 'm', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
const model = [wall('old', 0), wall('stays', 9000)].reduce(after, after(empty, { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 }))
const drawn = (from: ModelState, id: string): BimElement => {
  const el = from.elements[id]
  if (!el) throw new Error(`no ${id}`)
  return el
}
async function drawnOf(changes: Parameters<typeof proposedSolids>[1]) {
  const found = await proposedSolids(model, changes)
  if (!found) throw new Error('not drawn')
  return found
}
const ids = (solids: readonly { readonly elementId: string }[]) => [...new Set(solids.map((s) => s.elementId))]

it('draws what comes and what goes, and nothing else of the building', async () => {
  const found = await drawnOf( [
    { id: 'one', count: 3, drawn: { elements: [drawn(after(model, wall('new', 5000)), 'new'), drawn(model, 'L1')], removed: ['old'] } },
    { id: 'two', count: 1, drawn: { elements: [drawn(model, 'L1')], removed: [] } },
    { id: 'three', count: 9000, drawn: null },
  ])
  expect([ids(found.comes), ids(found.goes)]).toEqual([['new'], ['old']])
  expect(found.shown).toEqual({ one: { things: 2, all: true }, two: { things: 0, all: true } })
  expect(model.elements).not.toHaveProperty('new')
})

it('stops at what a walk can draw, and says that it did', async () => {
  const one = drawn(model, 'old')
  const many = Array.from({ length: 900 }, (_, i) => ({ ...one, id: asElementId(`w${i}`) }))
  const found = await drawnOf( [{ id: 'one', count: 900, drawn: { elements: many, removed: [] } }])
  expect(found.comes.length).toBeLessThanOrEqual(600)
  expect(found.comes.length).toBeGreaterThan(500)
  expect(found.shown).toEqual({ one: { things: 900, all: false } })
})

it('shows what moves where it is and where it would be, and what only changes in place once', async () => {
  const change = (command: Command) => ({ id: 'one', count: 1, drawn: { elements: [drawn(after(model, command), 'old')], removed: [] } })
  const moved = await drawnOf([change({ type: 'move_elements', ids: ['old'], delta: { x: 0, y: 3000 } } as Command)])
  expect([ids(moved.goes), ids(moved.comes)]).toEqual([['old'], ['old']])
  expect(moved.goes[0]?.center[2]).not.toBeCloseTo(moved.comes[0]?.center[2] ?? 0)
  const thicker = drawn(model, 'old')
  const grown = await drawnOf([{ id: 'one', count: 1, drawn: { elements: [{ ...thicker, size: { thicknessMm: 300, heightMm: 2700 } } as unknown as BimElement], removed: [] } }])
  expect([ids(grown.goes), ids(grown.comes)]).toEqual([[], ['old']])
})

it('lets the page go on while a long list is worked out, and stops when nobody needs it', async () => {
  const one = drawn(model, 'old')
  const many = Array.from({ length: 600 }, (_, i) => ({ ...one, id: asElementId(`w${i}`) }))
  let clock = 0
  jest.spyOn(performance, 'now').mockImplementation(() => (clock += 1))
  const rested = jest.spyOn(globalThis, 'setTimeout')
  try {
    await drawnOf([{ id: 'one', count: 600, drawn: { elements: many, removed: [] } }])
    expect(rested.mock.calls.length).toBeGreaterThan(50)
    expect(await proposedSolids(model, [{ id: 'one', count: 600, drawn: { elements: many, removed: [] } }], () => false)).toBeNull()
  } finally {
    jest.restoreAllMocks()
  }
})
