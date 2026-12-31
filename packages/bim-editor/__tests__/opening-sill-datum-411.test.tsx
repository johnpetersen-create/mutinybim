// SPDX-License-Identifier: Apache-2.0
/**
 * The sill field says what it measures from (#411): a wall that starts below its level, one at its level, and a window
 * copied from a link into each. Commands go through the real kernel.
 */
import { asRevision, DEFAULT_SETTINGS, executeCommand, OPENING_CUT_KEYS, OPENING_SILL_KEY, linkedElementKey, openingBottomOffsetMm, openingSillMm as storedSillMm, type Command, type LinkedCopyRow, type LinkedReferenceIndex, type ModelState, type SpaceEnvelope, withUpgradePolicy } from '@permitzip/bim-kernel'
import { fireEvent, render, screen } from '@testing-library/react'
import { OpeningSillField } from '../src/editor/architecture/OpeningSillField'
import { copyEnvelopeForLoads, updateFromLinkCommand } from '../src/editor/linked-reference/linked-copies-for-loads'

const run = (m: ModelState, ...commands: Command[]) => commands.reduce((at, c) => {
  const r = withUpgradePolicy(() => true, () => executeCommand(at, c))
  if (!r.ok) throw new Error(r.error.message)
  return r.model
}, m)

/** A 6 m wall 3600 tall whose base is `offsetMm` from Level 1, with a 900 x 1200 window whose sill is 900 above the base. */
function model(offsetMm: number, unitSystem: 'metric' | 'imperial' = 'metric'): ModelState {
  const placement = { kind: 'line' as const, start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }
  const m = run(
    { modelId: 'sill-datum', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: 'create_level', levelId: 'l1', name: 'Level 1', elevationMm: 0 } as Command,
    { type: 'create_element', elementId: 'w', kind: 'wall', levelId: 'l1', placement, size: { heightMm: 3600, thicknessMm: 200 } } as Command,
    ...(offsetMm ? [{ type: 'set_element_placement', elementId: 'w', placement: { ...placement, levelId: 'l1', startOffsetMm: offsetMm, endOffsetMm: offsetMm } } as Command] : []),
    { type: 'create_hosted', elementId: 'o', kind: 'opening', openingType: 'window', hostId: 'w', s: 3000, side: 1, size: { widthMm: 900, heightMm: 1200 }, values: { [OPENING_SILL_KEY]: 900 } } as Command
  )
  return { ...m, settings: { ...m.settings, unitSystem } }
}

function field(start: ModelState) {
  const at = { model: start, notes: [] as string[] }
  const submit = (command: Command) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(at.model, command))
    if (!r.ok) return r.error.message
    at.model = r.model
    return null
  }
  const ui = () => {
    const el = at.model.elements.o
    if (!el) throw new Error('no window')
    return <OpeningSillField model={at.model} el={el} submit={submit as never} editBlocked={null} notify={(m) => { at.notes.push(m) }} />
  }
  const { rerender } = render(ui())
  const input = () => screen.getByTestId('architecture-opening-sill-input') as HTMLInputElement
  const type = (text: string) => {
    fireEvent.change(input(), { target: { value: text } })
    fireEvent.blur(input())
    rerender(ui())
  }
  const stored = () => {
    const o = at.model.elements.o
    if (o?.kind !== 'opening') throw new Error('no window')
    return [storedSillMm(o, at.model.elements), openingBottomOffsetMm(o, at.model.elements)]
  }
  return { at, input, type, stored, words: () => (screen.getByTestId('architecture-opening-sill-words').textContent ?? '').replace(/[\u00a0\u202f]/g, ' ') }
}

it('reads and sets the sill from the level on a wall that starts below it', () => {
  const f = field(model(-600))
  expect(f.input().value.replace(/[\u00a0\u202f]/g, ' ')).toBe('300 mm')
  expect(f.words()).toMatch(/Measured from Level 1\. The wall's base is 600 mm below Level 1 here, so the bottom of the window is 300 mm from Level 1 and 900 mm from the base/)
  f.type('900')
  expect(f.stored()).toEqual([1500, 900])
  f.type('-200')
  expect(f.stored()).toEqual([400, -200])
  f.type('-700')
  expect(f.words()).toMatch(/starts 600 mm below its level/)
  expect(f.at.notes).toHaveLength(1)
  expect(f.stored()).toEqual([400, -200])
})

it('measures the window itself even when the rough cut reaches below its sill', () => {
  const start = run(model(-600), { type: 'set_element_values', elementIds: ['o'], values: { [OPENING_CUT_KEYS.below]: 50 } } as Command)
  const f = field(start)
  expect(f.input().value.replace(/[\u00a0\u202f]/g, ' ')).toBe('300 mm')
  f.type('450')
  expect(f.stored()).toEqual([1050, 450])
  expect(f.input().value.replace(/[\u00a0\u202f]/g, ' ')).toBe('450 mm')
})

it('reads it in feet, and above a wall that starts over its level', () => {
  const f = field(model(304.8, 'imperial'))
  expect(f.input().value).toMatch(/^3'-11/)
  f.type(`4'-0"`)
  expect(f.stored()[1]).toBeCloseTo(1219.2, 1)
})

it('is unchanged where the wall starts at its level: one field, and no choice', () => {
  const f = field(model(0))
  expect(screen.queryByTestId('architecture-opening-sill-from')).toBeNull()
  expect(f.words()).toMatch(/sits above Level 1, where its wall starts/)
  f.type('1000')
  expect(f.stored()).toEqual([1000, 1000])
  f.type('-100')
  expect(f.words()).toMatch(/doesn't read as a height/)
})

it('copies a linked window at its own height into a wall that starts below its level', () => {
  const start = run(model(-600), { type: 'delete_elements', ids: ['o'], policy: 'cascade' } as Command)
  const ref = (globalId: string) => ({ sourceId: 'src', globalId })
  const envelope = { walls: [{ wall: ref('W') }], openings: [{ ref: ref('O'), wall: ref('W') }] } as unknown as SpaceEnvelope
  const row = (globalId: string, extra: object) => ({ ref: ref(globalId), name: globalId, category: 'architecture', outline: [{ x: 2550, y: -100 }, { x: 3450, y: -100 }, { x: 3450, y: 100 }, { x: 2550, y: 100 }], minZ: 900, maxZ: 2100, ...extra })
  const items = [
    row('W', { rule: { envelope: 'wall' }, minZ: -600, maxZ: 3000, line: { axis: { start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, widthMm: 200 } }),
    row('O', { rule: { envelope: 'window' }, line: { axis: { start: { x: 2550, y: 0 }, end: { x: 3450, y: 0 } }, widthMm: 200 } }),
  ]
  const index = { byKey: new Map(items.map((i) => [linkedElementKey(i.ref), i])), items, sources: [] } as unknown as LinkedReferenceIndex
  const fresh = copyEnvelopeForLoads(start, index, envelope, 'l1' as never, (p) => `${p}-new`)
  if (fresh.kind !== 'command') throw new Error('no wall and window')
  const copied = run(start, fresh.command)
  const copiedWindow = copied.elements['opening-new']
  if (copiedWindow?.kind !== 'opening') throw new Error('no copied opening')
  expect(storedSillMm(copiedWindow, copied.elements)).toBe(1500)
  expect(openingBottomOffsetMm(copiedWindow, copied.elements)).toBe(900)
  const changed = { elementId: 'wall-new', kind: 'wall', status: 'changed', source: index.byKey.get(linkedElementKey(ref('W'))) } as LinkedCopyRow
  const renew = (p: string) => `${p}-updated`
  const refresh = updateFromLinkCommand(copied, index, changed, renew)
  if (typeof refresh === 'string') throw new Error(refresh)
  const updated = run(copied, refresh)
  const restored = updated.elements['opening-updated']
  if (restored?.kind !== 'opening') throw new Error('no refreshed opening')
  expect(storedSillMm(restored, updated.elements)).toBe(1500)
  expect(openingBottomOffsetMm(restored, updated.elements)).toBe(900)
  expect(updateFromLinkCommand(copied, { ...index, byKey: new Map() }, changed, renew)).toMatch(/missing from the link/)
  const wall = start.elements.w
  if (!wall) throw new Error('no wall')
  const held = { ...start, elements: { ...start.elements, w: { ...wall, provenance: { ...('provenance' in wall ? wall.provenance : {}), linkedCopy: { linkId: 'src', globalId: 'W', version: 'v', fingerprint: 'f' } } } } } as unknown as ModelState
  const tooHigh = run(held, { type: 'set_element_placement', elementId: 'w', placement: {
    kind: 'line', levelId: 'l1', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, startOffsetMm: 1200, endOffsetMm: 1200,
  } } as Command)
  expect(copyEnvelopeForLoads(tooHigh, index, envelope, 'l1' as never, (p) => `${p}-new`)).toMatchObject({ kind: 'nothing' })
  const made = copyEnvelopeForLoads(held, index, envelope, 'l1' as never, (p) => `${p}-new`)
  if (made.kind !== 'command' || made.command.type !== 'batch_edits') throw new Error('no copy')
  const step = made.command.commands.find((c) => c.type === 'create_hosted')
  expect(step).toMatchObject({ hostId: 'w', values: { [OPENING_SILL_KEY]: 1500 } })
})
