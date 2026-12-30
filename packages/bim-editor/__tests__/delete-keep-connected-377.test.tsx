/** @jest-environment jsdom */
import * as kernel from '@permitzip/bim-kernel'
import { fireEvent, render, screen } from '@testing-library/react'
import { DeleteConfirmDialog } from '../src/editor/DeleteConfirmDialog'
import { ModelSession } from '../src/editor/model-session'

const FT = 304.8
const pvc = (inches: number) => ({ shape: 'pipe' as const, nominalMm: inches * 25.4, material: 'pvc' as const })
const pipe = { levelId: 'l1', domain: 'pipe' as const, system: { id: 'cond', kind: 'condensate' as const, name: 'Condensate' } }

function collector() {
  let model: kernel.ModelState = { modelId: 'm', revision: kernel.asRevision(0), elements: {}, connections: [], settings: kernel.DEFAULT_SETTINGS }
  const save = (command: kernel.Command) => {
    const done = kernel.withUpgradePolicy(() => true, () => kernel.executeCommand(model, command))
    if (done.ok) model = done.model
    return done
  }
  const setup: kernel.Command[] = [
    { type: 'create_level', levelId: 'l1', name: 'Level 1', elevationMm: 0 },
    { type: 'route_run', ...pipe, idPrefix: 'col', size: pvc(4), elevationMm: 5 * FT, points: [{ x: 0, y: 0 }, { x: 30 * FT, y: 0 }] },
    ...[10, 20].flatMap((x): kernel.Command[] => [
      { type: 'route_run', ...pipe, idPrefix: `st${x}`, size: pvc(2), elevationMm: 14 * FT, points: [{ x: x * FT, y: 8 * FT, elevationMm: 14 * FT }, { x: x * FT, y: 8 * FT, elevationMm: 8 * FT }] },
      { type: 'connect_into', from: [{ elementId: `st${x}-s1`, port: 'end' }], into: 'col-s1', idPrefix: `in${x}` },
    ]),
  ]
  for (const command of setup) expect(save(command)).toMatchObject({ ok: true })
  const events = { onActivity: jest.fn(), onRefused: jest.fn(), onUndoState: jest.fn() }
  const session = new ModelSession(document.createElement('div'), { kind: 'human', id: 'p1', name: 'Editor' }, events as unknown as ConstructorParameters<typeof ModelSession>[2], async () => null)
  const submit = (command: kernel.Command) => {
    const done = save(command)
    return done.ok ? { ok: true, request: { idempotencyKey: 'k' } } : done
  }
  Object.assign(session, { kernel, view: model, client: { view: () => model, branch: () => null, serverProtocolOf: () => null, submit } })
  return { session, elements: () => model.elements }
}

test('deleting a collector offers to keep the runs joined to it, and does', () => {
  const { session, elements } = collector()
  const plan = session.planDelete(['col-s1'])
  expect(plan).toMatchObject({ kind: 'dependents', keepConnected: { takeoffs: 2, opens: 2, tags: 0 } })
  const runs = Object.keys(elements()).filter((id) => /^(st|in)/.test(id))
  const confirm = jest.fn((policy: 'refuse' | 'disconnect' | 'cascade', ids?: readonly string[]) => session.deleteElements(ids ?? ['col-s1'], policy))
  render(<DeleteConfirmDialog pending={{ title: 'the collector', plan }} onClose={() => {}} onConfirm={confirm} />)
  expect(screen.getByTestId('delete-keep-connected-note')).toHaveTextContent(/2 fittings on it go, \d+ connected pieces stay and 2 ends are left open\./)
  fireEvent.click(screen.getByTestId('delete-keep-connected'))
  expect(confirm).toHaveLastReturnedWith(null)
  expect(elements()['col-s1']).toBeUndefined()
  // Only the takeoffs on the collector went with it.
  expect(runs.filter((id) => !elements()[id])).toHaveLength(2)
  expect(Object.values(elements()).some((e) => e.kind === 'run_fitting' && e.fittingType === 'cap')).toBe(false)
})

test('a run with nothing joined to it gets no such choice', () => {
  const { session } = collector()
  expect(session.planDelete(['st10-s1'])).not.toHaveProperty('keepConnected')
})
