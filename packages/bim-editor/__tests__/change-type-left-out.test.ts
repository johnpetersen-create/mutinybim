/**
 * Changing a placed part's type in the editor: a value the new type doesn't
 * take is named where the person who changed it sees it, and a change that
 * keeps every value says nothing more.
 */
import * as kernelModule from '@permitzip/bim-kernel'
import { builtinPartTypes, executeCommand, type Command, type ModelState } from '@permitzip/bim-kernel'
import { createDemoModel } from '@permitzip/bim-pack-mechanical/seed'
import { ModelSession } from '../src/editor/model-session'

const typeOf = (id: string) => {
  const found = builtinPartTypes().find((t) => t.id === id)
  if (!found) throw new Error(`no ${id}`)
  return found
}
const DISCONNECT = typeOf('builtin:disconnect-fused-60-480@1')

function did(model: ModelState, command: Command): ModelState {
  const done = executeCommand(model, command)
  if (!done.ok) throw new Error(done.error.message)
  return done.model
}

function open() {
  const level = did(createDemoModel(), { type: 'create_level', levelId: 'lvl-1', name: 'Level 1', elevationMm: 0 })
  const model = did(level, { type: 'place_part', partId: 'p2', typeId: DISCONNECT.id, partType: DISCONNECT.definition, levelId: 'lvl-1', position: { x: 2400, y: 1200 }, mark: 'P2', values: { panel_name: 'P2', serves: 'Lighting' } })
  const events = { onSelection: jest.fn(), onActivity: jest.fn(), onRefused: jest.fn() }
  const session = new ModelSession(document.createElement('div'), { kind: 'human', id: 'editor', name: 'Editor' }, events as unknown as ConstructorParameters<typeof ModelSession>[2], async () => null)
  const submit = jest.fn((): unknown => ({ ok: true, request: { idempotencyKey: 'k' } }))
  Object.assign(session, { kernel: kernelModule, client: { view: () => model, branch: () => null, serverProtocolOf: () => null, submit } })
  const change = (id: string) => session.submitCommand({ type: 'set_part_type', partIds: ['p2'], typeId: id, partType: typeOf(id).definition })
  return { change, events, submit, session }
}

it('says which values a change of type left out', () => {
  const { change, events } = open()
  expect(change('builtin:panelboard-225-mcb@3')).toBeNull()
  expect(events.onActivity).toHaveBeenCalledTimes(1)
  expect(events.onActivity).toHaveBeenCalledWith(expect.stringMatching(/^Changed P2 to .*\. Left out, as the new type doesn't take them: Serves\.$/))
})

it('says nothing when the new type takes every value, or the change is refused', () => {
  const { change, events, submit } = open()
  expect(change('builtin:disconnect-fused-100-480@1')).toBeNull()
  submit.mockReturnValueOnce({ ok: false, error: { code: 'invalid_value', message: 'no' } })
  expect(change('builtin:panelboard-225-mcb@3')).toBe('no')
  expect(events.onActivity).not.toHaveBeenCalled()
})

it('says the change was not saved when the server refuses it after the notice', () => {
  const { change, events, session } = open()
  expect(change('builtin:panelboard-225-mcb@3')).toBeNull()
  const request = { idempotencyKey: 'k', actor: { kind: 'human', id: 'editor', name: 'Editor' }, command: { type: 'set_part_type', partIds: ['p2'], typeId: 'builtin:panelboard-225-mcb@3' } }
  session['settleOutcome'](request as never, { status: 'rejected', error: { code: 'conflict', message: 'P2 was changed by someone else.', elementIds: ['p2'] } } as never)
  expect(events.onActivity.mock.calls.map(([said]) => said)).toEqual([expect.stringContaining('Left out'), "Your change wasn't saved. P2 was changed by someone else."])
  expect(events.onRefused).toHaveBeenCalledWith('P2 was changed by someone else.')
})
