/** Resizing a selection of pipe from the Properties panel changes its size and leaves each piece's material alone. */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, executeCommand, type Command, type ModelState } from '@permitzip/bim-kernel'
import { GroupProperties } from '../src/editor/GroupProperties'
import { resizeRequestFor, type SelectionSize } from '../src/editor/resize-scope'

const FT = 304.8
const IN = 25.4

function run(model: ModelState, command: Command): ModelState {
  const r = executeCommand(model, command)
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`)
  return r.model
}

it('typing 3 in. on a PVC run keeps it PVC', () => {
  let m: ModelState = { modelId: 'group-resize', revision: 0 as ModelState['revision'], elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  m = run(m, { type: 'create_level', levelId: 'lvl-1', name: 'Level 1', elevationMm: 0 })
  m = run(m, {
    type: 'route_run', idPrefix: 'l', levelId: 'lvl-1', domain: 'pipe', size: { shape: 'pipe', nominalMm: 2 * IN, material: 'pvc' }, elevationMm: 10 * FT,
    system: { id: 'san', kind: 'sanitary', name: 'Sanitary 1' }, points: [{ x: 0, y: 0 }, { x: 30 * FT, y: 0 }, { x: 30 * FT, y: 20 * FT }],
  })
  const ids = Object.keys(m.elements).filter((id) => id.startsWith('l-'))
  const onResize = (size: SelectionSize) => {
    const req = resizeRequestFor(m, ids, size, 'rs')
    if (!req.ok) return req.reason
    m = run(m, req.command)
    return null
  }
  const totals = { summary: { segments: 2, fittings: 1, parts: 0, lengthMm: 50 * FT, flowEntering: null, domain: 'pipe' }, pressure: [] } as never
  render(<GroupProperties scope="run" count={3} totals={totals} canEdit onMove={() => null} onResize={onResize} onDelete={() => {}} />)
  fireEvent.change(screen.getByLabelText('Pipe size (in)'), { target: { value: '3' } })
  fireEvent.click(screen.getByTestId('group-resize'))
  expect(screen.getByTestId('group-done')).toBeInTheDocument()
  for (const id of ['l-s1', 'l-s2']) expect(m.elements[id]).toMatchObject({ size: { shape: 'pipe', nominalMm: 76.2, material: 'pvc' } })
})
