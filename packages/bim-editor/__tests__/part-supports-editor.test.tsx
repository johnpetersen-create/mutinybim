import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { setImportedBodySource, type PartTypeDefinition } from '@permitzip/bim-kernel'
import PartEditorWindow from '../src/editor/part-editor/PartEditorWindow'
import { AssetTools } from '../src/editor/part-editor/AssetTools'
import { addCircle, addExtrude, addRectangle, addSketch, blankDraft, draftDefinition } from '../src/editor/part-editor/draft'
import { ClearancesPanel } from '../src/editor/part-editor/ClearancesPanel'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/contracts/bim/part-geometry', () => ({ initPartGeometry: () => new Promise(() => {}) }))

/** An 80 mm deep housing with one 1000 mm wire over it. */
function hung() {
  const plate = addSketch(blankDraft(), 'base', 'Plate')
  const housing = addExtrude(addRectangle(plate.draft, plate.id, { u: -300, v: -200 }, { u: 300, v: 200 }, 0), plate.id, 'join', 0, 80)
  const ring = addSketch(housing.draft, 'base', 'Wire')
  const wire = addExtrude(addCircle(ring.draft, ring.id, { u: 0, v: 0 }, 3), ring.id, 'join', 80, 1080)
  return { def: draftDefinition(wire.draft), wire: wire.id }
}
const supportOf = (def: PartTypeDefinition, id: string) => {
  const f = def.model!.features.find(x => x.id === id)!
  return 'support' in f ? f.support : undefined
}

test('a wire is marked as a support in its properties, and a void can\'t be one', () => {
  const { def, wire } = hung()
  const save = jest.fn<null, [PartTypeDefinition, PartTypeDefinition | null]>(() => null)
  render(<TooltipProvider><PartEditorWindow initial={def} canEdit onSave={save} onClose={jest.fn()} /></TooltipProvider>)
  fireEvent.click(screen.getByTestId(`pe-feature-${wire}`))
  const box = screen.getByRole('checkbox', { name: 'Only holds the part up' })
  expect(box).not.toBeChecked()
  fireEvent.click(box)
  expect(box).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: /^Save/ }))
  expect(supportOf(save.mock.calls[0]![0], wire)).toBe(true)
  fireEvent.click(screen.getByRole('radio', { name: 'Void' }))
  expect(screen.queryByRole('checkbox', { name: 'Only holds the part up' })).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'Solid' }))
  expect(screen.getByRole('checkbox', { name: 'Only holds the part up' })).not.toBeChecked()
})

test('a vendor body that is a support stays one when its fields are edited', () => {
  const { def } = hung()
  const body = { fileId: 'rod', contentHash: 'sha256:' + 'a'.repeat(64), format: 'obj', mmPerUnit: 1 }
  const model = { schema: 2 as const, id: 'm', planDisplay: 'model' as const, referencePlanes: [], types: [], sketches: [], profiles: [], symbols: [],
    features: [{ kind: 'imported' as const, id: 'rod', name: 'Rod', operation: 'join' as const, body, at: { x: 0, y: 0, z: 0 }, support: true }] }
  const change = jest.fn<void, [PartTypeDefinition]>()
  const mesh = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]), bounds: { min: [0, 0, 0], max: [1, 1, 0] }, triangleCount: 1 }
  setImportedBodySource({ body: () => mesh as never })
  try {
    render(<AssetTools tool="import" def={{ ...def, model } as PartTypeDefinition} change={change} index={0} />)
    fireEvent.click(screen.getByText('Update body'))
  } finally { setImportedBodySource(null) }
  expect(supportOf(change.mock.calls[0]![0], 'rod')).toBe(true)
})

test('the clearance preview and "matches part" measure the housing', () => {
  const { def, wire } = hung()
  const marked = { ...def, model: { ...def.model, features: def.model!.features.map(f => f.id === wire ? { ...f, support: true } : f) } } as PartTypeDefinition
  const change = jest.fn()
  const zones = [{ id: 'side', name: 'Side', purpose: 'service_access' as const, face: 'front' as const, depth: 500 }]
  render(<ClearancesPanel def={{ ...marked, clearances: zones }} unit="mm" canEdit change={change} />)
  fireEvent.click(screen.getByText('Width, height and offset'))
  fireEvent.click(screen.getByRole('button', { name: /Height matches part/ }))
  expect(change).toHaveBeenLastCalledWith([expect.objectContaining({ height: 80 })])
})
