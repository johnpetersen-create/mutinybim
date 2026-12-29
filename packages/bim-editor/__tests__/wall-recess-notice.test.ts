/**
 * @jest-environment jsdom
 *
 * An edit in the editor that leaves a wall's recess uncut says so on screen: the recess is often out of sight.
 */
import * as kernel from '@permitzip/bim-kernel'
import { PROTOCOL_FEATURES } from '@permitzip/bim-sync'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { ModelSession } from '../src/editor/model-session'

function open() {
  const m = twoLevels()
  m.ok({ type: 'create_element', kind: 'wall', elementId: 'w', levelId: 'L1', size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } })
  const wall = m.head.elements.w as kernel.Wall
  let view: kernel.ModelState = { ...m.head, elements: { ...m.head.elements, w: { ...wall, cuts: [{ id: 'r', kind: 'recess', face: 'left', fromMm: 1000, toMm: 1800, bottomMm: 500, topMm: 1500, depthMm: 100 }] } } }
  const events = { onActivity: jest.fn() }
  const session = new ModelSession(document.createElement('div'), { kind: 'human', id: 'editor', name: 'Editor' }, events as unknown as ConstructorParameters<typeof ModelSession>[2], async () => null)
  const client = {
    view: () => view,
    submit: (command: kernel.Command) => {
      const res = kernel.withUpgradePolicy(() => true, () => kernel.executeCommand(view, command))
      if (!res.ok) return { ok: false, error: res.error }
      view = res.model
      return { ok: true, request: { idempotencyKey: 'k', command } }
    },
    serverProtocolOf: () => ({ features: Object.values(PROTOCOL_FEATURES) }),
    dispose: () => {},
  }
  Object.assign(session, { kernel, client, view })
  const send = (command: object): string | null => (session as unknown as { submit(c: unknown): string | null }).submit(command)
  return { send, said: () => events.onActivity.mock.calls.map(([words]) => words as string) }
}

it('says a recess is no longer cut', () => {
  const { send, said } = open()
  expect(send({ type: 'set_element_thickness', elementIds: ['w'], thicknessMm: 90 })).toBeNull()
  expect(said()).toEqual(['Recess r in Wall w is no longer cut, because it would leave almost no wall behind it; it is kept, and comes back if it fits again.'])
})

it('says nothing about an edit that leaves it alone, and refuses a door over it in words', () => {
  const { send, said } = open()
  expect(send({ type: 'set_element_thickness', elementIds: ['w'], thicknessMm: 250 })).toBeNull()
  expect(send({ type: 'create_hosted', elementId: 'd', kind: 'opening', openingType: 'door', mark: 'D', hostId: 'w', s: 1200, side: 1, size: { widthMm: 900, heightMm: 2100 } })).toMatch(/^Recess r in Wall w and door D would overlap/)
  expect(said()).toEqual([])
})
