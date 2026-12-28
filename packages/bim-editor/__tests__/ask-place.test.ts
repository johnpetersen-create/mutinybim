/** @jest-environment jsdom */
import { ModelSession, type SessionEvents } from '../src/editor/model-session'

const level = (id: string, name: string, elevationMm: number) => ({ kind: 'level', id, name, elevationMm })
const elements = Object.fromEntries([level('a', 'Level 2', 3500), level('b', 'Basement', -3000), level('c', 'Level 1', 0), { kind: 'wall', id: 'north' }, { kind: 'part', id: 'chest' }].map((l) => [l.id, l]))

/** Somebody walking with their feet at this height, whose assistant is told where they are. */
function standingAt(z: number, more: object = {}) {
  const session = new ModelSession(document.createElement('div'), { id: 'p', name: 'Priya', kind: 'human' }, { onStatus: jest.fn() } as unknown as SessionEvents, async () => null)
  const place = { at: { x: 1000, y: 2000, z }, ...more }
  Object.assign(session, { viewer: { walkPlace: () => place }, client: { confirmedModel: () => ({ elements }) } })
  return { place: session.askPlace(), example: session.askExample(session.askPlace()) }
}

it.each([
  ['on the floor of a level', 3500, 'Level 2'],
  ['on a floor set down for its finish', 3450, 'Level 2'],
  ['on a stair up to it', 3000, 'Level 1'],
  ['on something above it', 5200, 'Level 2'],
  ['below the ground', -3000, 'Basement'],
  ['under every level', -9000, undefined],
])('names the level they stand on: %s', (_, z, name) => {
  expect(standingAt(z).place?.level).toBe(name)
})

it('passes on what they look at, and nothing when they look at nothing', () => {
  const toward = { x: 1000, y: 5900, z: 5100 }
  expect(standingAt(0, { toward, elementId: 'north' }).place).toEqual({ at: { x: 1000, y: 2000, z: 0 }, toward, level: 'Level 1', facing: ['north'] })
  expect(standingAt(0).place).toEqual({ at: { x: 1000, y: 2000, z: 0 }, level: 'Level 1', facing: [] })
})

it('suggests something that fits what they look at', () => {
  expect(standingAt(0, { elementId: 'north' }).example).toBe('Put a door in this wall')
  expect(standingAt(0, { elementId: 'chest' }).example).toBe('Put a bench here')
  expect(standingAt(0, { elementId: 'gone' }).example).toBe('Put a bench here')
  expect(standingAt(0).example).toBe('Put a bench here')
})
