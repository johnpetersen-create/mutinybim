/** @jest-environment jsdom */
import * as kernel from '@permitzip/bim-kernel'
import { ModelSession } from '../src/editor/model-session'

const LABEL = { kind: 'length', mm: 2032, prefix: 'HEAD HEIGHT ', suffix: '', units: 'imperial' } as const

/** A session whose server saves every edit at once. */
function open(...setup: kernel.Command[]) {
  let model: kernel.ModelState = { modelId: 'm', revision: kernel.asRevision(0), elements: {}, connections: [], settings: kernel.DEFAULT_SETTINGS }
  const save = (command: kernel.Command) => {
    const done = kernel.executeCommand(model, command)
    if (done.ok) model = done.model
    return done
  }
  for (const command of setup) expect(save(command).ok).toBe(true)
  const events = { onActivity: jest.fn(), onRefused: jest.fn(), onUndoState: jest.fn() }
  const session = new ModelSession(document.createElement('div'), { kind: 'human', id: 'p1', name: 'Editor' }, events as unknown as ConstructorParameters<typeof ModelSession>[2], async () => null)
  let sent = 0
  const submit = (command: kernel.Command) => {
    const done = save(command)
    return done.ok ? { ok: true, request: { idempotencyKey: `k${++sent}` } } : done
  }
  Object.assign(session, { kernel, client: { view: () => model, branch: () => null, serverProtocolOf: () => null, saveState: () => ({ pending: 0, retrying: 0, message: null }), unfoundSaves: () => [], submit } })
  return { session, get: (id: string) => model.elements[id], put: (el: kernel.BimElement) => { model = { ...model, elements: { ...model.elements, [el.id]: el } } } }
}

const caption: kernel.Command[] = [
  { type: 'create_sheet', sheetId: 's', number: 'A-1', name: 'Sheet' },
  { type: 'add_drawing_item', itemId: 'cap', ownerId: 's', shape: 'text', points: [{ x: 50, y: 60 }], text: kernel.lengthLabelText(LABEL), lengthLabel: LABEL },
]
const nudge: kernel.Command = { type: 'update_drawing_item', itemId: 'cap', points: [{ x: 51, y: 60 }] }

test('undo and redo a nudge of a measured caption', () => {
  const { session, get } = open(...caption)
  expect(session.submitCommand(nudge)).toBeNull()
  expect(session.undo()).toBeNull()
  expect(get('cap')).toMatchObject({ points: [{ x: 50, y: 60 }], lengthLabel: LABEL })
  expect(session.redo()).toBeNull()
  expect(get('cap')).toMatchObject({ points: [{ x: 51, y: 60 }], lengthLabel: LABEL })
})

test('refuses to undo or redo what it cannot put back, instead of deleting it', () => {
  const { session, get, put } = open(...caption)
  // A newer version saved the label with a field this one can't restore.
  put({ ...get('cap'), lengthLabel: { ...LABEL, precision: 2 } } as unknown as kernel.BimElement)
  expect(session.submitCommand(nudge)).toBeNull()
  const saved = get('cap')
  expect(session.undo()).toMatch(/nothing was undone/)
  expect(get('cap')).toEqual(saved)

  const entry = { label: 'nudge', seq: 1, before: { cap: saved }, after: { cap: saved } }
  Object.assign(session, { documentRedoStack: [entry] })
  expect(session.redo()).toMatch(/nothing was redone/)
  expect(get('cap')).toEqual(saved)
})

test('undoing the rename of a long-named view copy never deletes the view', () => {
  const { session, get } = open(
    { type: 'create_view', viewId: 'v', name: 'A'.repeat(120), viewType: 'detail' },
    { type: 'duplicate_view', viewId: 'v', newViewId: 'copy' },
  )
  expect(session.submitCommand({ type: 'rename_view', viewId: 'copy', name: 'Plan B' })).toBeNull()
  expect(session.undo()).toMatch(/nothing was undone/)
  expect(get('copy')).toMatchObject({ name: 'Plan B' })
  expect(get('copy')).not.toHaveProperty('deleted', true)
})
