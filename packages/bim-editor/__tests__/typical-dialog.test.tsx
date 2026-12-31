/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, TYPICALS_MIRROR_FEATURE, asRevision, executeCommand, organizationOf, withUpgradePolicy, type BimElement, type Command, type ModelState } from '@permitzip/bim-kernel'
import { ManageGroupsDialog } from '../src/editor/organization/ManageGroupsDialog'

const run = (model: ModelState, command: Command): ModelState => {
  const result = withUpgradePolicy((feature) => feature === TYPICALS_MIRROR_FEATURE, () => executeCommand(model, command))
  if (!result.ok) throw new Error(result.error.message)
  return result.model
}
const part = { id: 'p1', kind: 'part', groupId: 'grp-a', version: 0, authoredRev: {}, partition: { level: '*', zone: '*', discipline: 'architecture' } } as unknown as BimElement
const group = run({ modelId: 'm', revision: asRevision(0), elements: { p1: part }, connections: [], settings: DEFAULT_SETTINGS }, { type: 'create_group', groupId: 'grp-a', name: 'Unit A' })
const typicalOf = (model: ModelState) => {
  const typical = organizationOf(model).groupById.get('grp-a')?.entry.typical
  if (!typical) throw new Error('not a typical')
  return typical
}

/** Open the group's typical, change some boxes, save, and read back the model. */
function saved(model: ModelState, ...edits: readonly (readonly [label: string, value: string])[]): ModelState {
  const submit = jest.fn<string | null, [Command, string?]>(() => null)
  const { unmount } = render(<ManageGroupsDialog model={model} canEdit blockedReason="" submit={submit} onClose={() => {}} />)
  fireEvent.click(screen.getByTestId('typical-group-grp-a'))
  for (const [label, value] of edits) {
    if (value === 'press') fireEvent.click(screen.getByLabelText(label))
    else fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }
  fireEvent.click(screen.getByTestId('typical-apply'))
  unmount()
  const [command] = submit.mock.calls[0] ?? []
  if (!command) throw new Error('nothing was saved')
  return run(model, command)
}
const save = (...args: Parameters<typeof saved>) => typicalOf(saved(...args))

const custom = run(group, {
  type: 'set_group_typical', groupId: 'grp-a', mark: '001',
  copies: [
    { mark: '7B', offset: { x: 10000, y: 0 }, rotationDeg: 90 },
    { mark: '7C', offset: { x: -21000, y: 500 }, mirror: { axis: 'y' } },
  ],
})

it.each([undefined, 'same', 'rotate'] as const)('changing only the label leaves the rest of the model as stored, with phases %s', (phaseRotation) => {
  const before = phaseRotation ? run(custom, { type: 'set_group_typical', groupId: 'grp-a', phaseRotation }) : custom
  const after = saved(before, ['Each one is a', 'Suite'])
  const { version: _version, ...renamed } = after.elements['grp-a'] ?? {}
  const { version: _was, ...group } = before.elements['grp-a'] ?? {}
  expect(after).toEqual({ ...before, revision: after.revision, elements: { ...before.elements, 'grp-a': after.elements['grp-a'] } })
  expect(JSON.stringify(renamed)).toBe(JSON.stringify(group).replace('"label":"Unit"', '"label":"Suite"'))
  expect(typicalOf(after)).toEqual({ ...typicalOf(before), label: 'Suite' })
})

it('says when nobody chose how copies take phases, keeps it that way, and saves either choice', () => {
  const spread = 'Spread copies over the phases (A-B, B-C, C-A)'
  const words = (model: ModelState) => {
    const { unmount } = render(<ManageGroupsDialog model={model} canEdit blockedReason="" submit={() => null} onClose={() => {}} />)
    fireEvent.click(screen.getByTestId('typical-group-grp-a'))
    const said = screen.queryByText(/Not chosen yet: copies fed through a feeder with an assigned breaker spread, and all others stay on this one’s phases\./) !== null
    unmount()
    return said
  }
  expect(words(custom)).toBe(true)
  expect(save(custom, ['How many in all', '4']).phaseRotation).toBeUndefined()
  const same = saved(custom, [spread, 'press'])
  expect(typicalOf(same)).toEqual({ ...typicalOf(custom), phaseRotation: 'same' })
  const rotate = saved(custom, [spread, 'press'], [spread, 'press'])
  expect(typicalOf(rotate)).toEqual({ ...typicalOf(custom), phaseRotation: 'rotate' })
  expect([words(same), words(rotate), words(group)]).toEqual([false, false, false])
})

it('typing a layout value and typing it back leaves the copies as stored', () => {
  expect(save(custom, ['How many in all', '9'], ['How many in all', '03'])).toEqual(typicalOf(custom))
})

it('turning the mirror switch off and on again mirrors every other copy, and leaves copies that already are', () => {
  const row = (...axes: readonly ('x' | undefined)[]) => run(group, {
    type: 'set_group_typical', groupId: 'grp-a', mark: '001',
    copies: axes.map((axis, i) => ({ mark: `00${i + 2}`, offset: { x: (i + 1) * 3048 + i * 7, y: 0 }, rotationDeg: 90, ...(axis ? { mirror: { axis } } : {}) })),
  })
  const offAndOn = [['Mirror every other one', 'press'], ['Mirror every other one', 'press']] as const
  expect(save(row('x', 'x'), ...offAndOn).copies.map((c) => c.mirror?.axis)).toEqual(['x', undefined])
  const every = row('x', undefined, 'x')
  expect(save(every, ...offAndOn)).toEqual(typicalOf(every))
})

it('a new mark renumbers the copies and leaves them where they are', () => {
  const places = (model: ReturnType<typeof typicalOf>) => model.copies.map(({ offset, rotationDeg, mirror }) => ({ offset, rotationDeg, mirror }))
  const saved = save(custom, ['This one’s mark', '101'])
  expect([saved.mark, ...saved.copies.map((c) => c.mark)]).toEqual(['101', '102', '103'])
  expect(places(saved)).toEqual(places(typicalOf(custom)))
})

it('a plain row takes a new mark too long for a copy to be typed with', () => {
  const row = run(group, { type: 'set_group_typical', groupId: 'grp-a', array: { count: 3, columns: 3, spacingMm: { x: 10000, y: 0 } } })
  const saved = save(row, ['This one’s mark', 'PENTHOUSE SUITE WEST'])
  expect(saved.copies.map((c) => c.mark)).toEqual(['PENTHOUSE SUITE WEST-2', 'PENTHOUSE SUITE WEST-3'])
  expect(JSON.stringify(saved.copies.map((c) => c.offset))).toBe(JSON.stringify(typicalOf(row).copies.map((c) => c.offset)))
  expect(saved.phaseRotation).toBeUndefined()
})

it('refuses a new mark too long for mirrored copies laid out again', () => {
  render(<ManageGroupsDialog model={custom} canEdit blockedReason="" submit={() => null} onClose={() => {}} />)
  fireEvent.click(screen.getByTestId('typical-group-grp-a'))
  fireEvent.change(screen.getByLabelText('This one’s mark'), { target: { value: 'PENTHOUSE SUITE WEST' } })
  fireEvent.change(screen.getByLabelText('How many in all'), { target: { value: '4' } })
  expect(screen.getByText(/Shorten the mark/)).toBeInTheDocument()
  expect(screen.getByTestId('typical-apply')).toBeDisabled()
})

it.each<[string, Command]>([
  ['changed', { type: 'set_group_typical', groupId: 'grp-a', mark: '201' }],
  ['removed', { type: 'clear_group_typical', groupId: 'grp-a' }],
])('a typical %s elsewhere while the dialog is open is not saved over', (_, command) => {
  const dialog = (model: ModelState) => <ManageGroupsDialog model={model} canEdit blockedReason="" submit={() => null} onClose={() => {}} />
  const { rerender } = render(dialog(custom))
  fireEvent.click(screen.getByTestId('typical-group-grp-a'))
  // The server can send the same record back with its keys in another order.
  const record = custom.elements['grp-a']
  if (record?.kind !== 'organization' || record.entry.type !== 'group' || !record.entry.typical) throw new Error('not a typical')
  const { copies, mark, ...rest } = record.entry.typical
  rerender(dialog({ ...custom, elements: { ...custom.elements, 'grp-a': { ...record, entry: { ...record.entry, typical: { copies, mark, ...rest } } } } }))
  expect(screen.getByTestId('typical-apply')).toBeEnabled()
  rerender(dialog(run(custom, command)))
  fireEvent.change(screen.getByLabelText('Each one is a'), { target: { value: 'Suite' } })
  expect(screen.getByText(/Close this and open it again/)).toBeInTheDocument()
  expect(screen.getByTestId('typical-apply')).toBeDisabled()
  for (const clear of screen.queryAllByTestId('typical-clear')) expect(clear).toBeDisabled()
})

it('a new count lays the copies out again at the exact spacing', () => {
  const row = run(group, { type: 'set_group_typical', groupId: 'grp-a', array: { count: 3, columns: 3, spacingMm: { x: 10000, y: 0 } } })
  expect(save(row, ['How many in all', '4'], ['Across', '4']).copies.map((c) => c.offset)).toEqual([10000, 20000, 30000].map((x) => ({ x, y: expect.closeTo(0) })))
})

it('keeps all 20 characters of a numeric mark when renumbering turned copies', () => {
  const after = save(custom, ['This one’s mark', 'B-009007199254740992'])
  expect(after.copies.map((copy) => copy.mark)).toEqual(['B-009007199254740993', 'B-009007199254740994'])
  expect(after.copies.map((copy) => copy.offset)).toEqual(typicalOf(custom).copies.map((copy) => copy.offset))
})
