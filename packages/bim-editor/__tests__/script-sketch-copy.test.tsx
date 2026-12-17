import '@testing-library/jest-dom'
import { render, fireEvent, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, definitionTypes, exampleFoldingLeaves, isPartModel2, partTypeDefinitionSchema, partTypeIssues, resolveDim, resolvePartModel, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { parts, units } from '@permitzip/bim-script'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { addCircle, addExtrude, addParameter, addSketch, canSketchScript, draftDefinition, draftFromDefinition, editableInPartEditor, editorModel, scriptSketchCopy, setTypeValue, sizedDefinition, updateFeature } from '../src/editor/part-editor/draft'
import { partTypeEditBlockedReason } from '../src/editor/parts-list/part-edit'
import PartLibrary from '../src/editor/parts-list/PartLibrary'

jest.mock('../src/contracts/bim/part-geometry', () => ({ initPartGeometry: () => new Promise(() => {}) }))

const mm = units.mm
function fixture() {
  const b = parts.part('Casing', { type: 'Unit', category: 'generic' })
  const width = b.param('width', { label: 'Width', value: mm(120) })
  b.extrude(parts.rect(width, mm(90)).hole(parts.circle(mm(20))), { id: 'body', to: mm(36), material: 'Steel' })
  b.cut(parts.circle(mm(8)).at(mm(30), mm(10)), { id: 'slot', to: mm(40) })
  b.revolve(parts.polygon([[mm(0), mm(0)], [mm(6), mm(0)], [mm(6), mm(50)], [mm(0), mm(50)]]),
    { id: 'pin', axis: [[mm(0), mm(0)], [mm(0), mm(1)]], show: ['fine'] })
  b.connectorAt({ id: 'feed', label: 'Power', domain: 'electrical', systemKind: 'power', shape: 'none', voltage: 208, poles: 3, at: [mm(60), mm(0), mm(15)], facing: 'front' })
  b.symbol('coarse', { shapes: [parts.rect(width, mm(90))] })
  return b.build()
}

function program(def: PartTypeDefinition) {
  const solved = resolvePartModel(def.model!, dim => resolveDim(def, {}, dim))
  expect(solved.issues).toEqual([])
  return solved.program
}

test('a script extrusion with a hole, cut and revolution keeps its complete solid program in an independent editable copy', () => {
  const original = fixture()
  const before = JSON.stringify(original)
  expect(canSketchScript(original)).toBe(true)
  expect(partTypeEditBlockedReason(original)).toMatch(/Edit a copy/)
  const copy = scriptSketchCopy(original)
  expect(copy.model!.id).not.toBe(original.model!.id)
  expect(copy.model!.id).not.toBe(scriptSketchCopy(original).model!.id)
  expect(copy.connectors).toEqual(original.connectors)
  expect(program(copy)).toEqual(program(original))
  expect(editableInPartEditor(copy)).toBe(true)
  expect(editorModel(copy)?.features.map(f => [f.kind, f.operation])).toEqual([['extrude', 'join'], ['extrude', 'cut'], ['revolve', 'join']])
  const resized = setTypeValue(draftFromDefinition(copy), 'Unit', 'width', 255)
  expect(program(sizedDefinition(resized))).toEqual(program({ ...original, typeValues: { width: 255 } }))
  const custom = addParameter(resized, { name: 'depth', label: 'Depth', kind: 'length', unit: 'mm' }, 55)
  const edited = updateFeature(custom, 'body', f => ({ ...f, end: { param: 'depth' } }))
  const sketch = addSketch(edited, 'base', 'Additional hole')
  const cut = addExtrude(addCircle(sketch.draft, sketch.id, { u: 42, v: 0 }, 5), sketch.id, 'cut', 0, 60)
  const saved = partTypeDefinitionSchema.parse(definitionTypes(draftDefinition(cut.draft))[0]!.definition)
  expect(partTypeIssues(saved)).toEqual([])
  expect(program(saved).steps[0]!.op).toMatchObject({ kind: 'extrude', end: 55 })
  expect(program(saved).steps[3]!.operation).toBe('cut')
  expect(saved.model!.features[0]!).toMatchObject({ material: 'Steel' })
  expect(saved.model!.features[2]!).toEqual(original.model!.features[2]!)
  if (!isPartModel2(saved.model!) || !isPartModel2(original.model!)) throw new Error('Solid program was lost')
  expect(saved.model!.profiles.slice(0, 3)).toEqual(original.model!.profiles)
  expect(saved.model!.symbols).toEqual(original.model!.symbols)
  const symbolSketch = original.model!.symbols[0]!.sketch
  expect(saved.model!.sketches.find(s => s.id === symbolSketch)).toEqual(original.model!.sketches.find(s => s.id === symbolSketch))
  expect(editorModel(saved)?.sketches.some(s => s.id === symbolSketch)).toBe(false)
  expect(draftFromDefinition(saved).definition).toEqual(saved)
  const model: ModelState = { modelId: 'script-copy', revision: 0 as ModelState['revision'], elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const types = [{ typeId: 'owned.by.script', definition: original }, ...definitionTypes(saved)]
  const result = withUpgradePolicy(() => true, () => executeCommand(model, { type: 'save_part_types', types }))
  if (!result.ok) throw new Error(result.error.message)
  expect(result.model.elements['owned.by.script']).toMatchObject({ kind: 'part_type', definition: original })
  expect(result.model.elements[types[1]!.typeId]).toMatchObject({ kind: 'part_type', definition: saved })
  expect(JSON.stringify(original)).toEqual(before)
})

test('opens independent copies of partial sketches, sweeps and mechanisms without flattening them', () => {
  const original = fixture()
  if (!isPartModel2(original.model!)) throw new Error('Expected script geometry')
  const partial = { ...original, model: { ...original.model!, profiles: original.model!.profiles.map(p => ({ ...p, holes: [] })) } }
  const sweep = parts.part('Elbow', { type: 'Bend', category: 'generic' }).sweep(parts.circle(mm(10)), {
    on: 'plan', start: [0, 0], heading: 'right', segments: [{ straight: mm(40) }],
  }).build()
  for (const def of [partial, sweep, exampleFoldingLeaves()]) {
    expect(canSketchScript(def)).toBe(true)
    const before = JSON.stringify(def)
    const copy = scriptSketchCopy(def)
    expect(copy.model!.id).not.toBe(def.model!.id)
    expect(copy.model!.features).toEqual(def.model!.features)
    expect(program(copy)).toEqual(program(def))
    const draft = addParameter(draftFromDefinition(copy), { name:'new_input',label:'New input',kind:'number' }, 5)
    const saved = partTypeDefinitionSchema.parse(draftDefinition(draft))
    expect(program(saved)).toEqual(program(copy))
    expect(saved.model).toMatchObject({features:def.model!.features})
    expect(JSON.stringify(def)).toBe(before)
    expect(() => draftFromDefinition(def)).toThrow(/script/)
  }
})

test('Library offers a copy to an editor and never updates the script type directly', () => {
  const definition = fixture()
  const props = {
    entries: [{ typeId: 'owned.by.script', definition, inModel: true, categoryLabel: 'Generic' }],
    selectedId: null, title: 'Test', usePlan: true, firm: { state: 'none' as const },
    retry: jest.fn(), onClose: jest.fn(), onNew: jest.fn(), onPlace: jest.fn(), onEdit: jest.fn(), onOpenSketch: jest.fn(),
  }
  const library = (canEdit: boolean) => <MutinyThemeProvider presentation="standalone" initialStudioPreset="mutiny">
    <PartLibrary {...props} canEdit={canEdit} />
  </MutinyThemeProvider>
  const { rerender } = render(library(false))
  expect(screen.queryByRole('button', { name: 'Edit a copy' })).toBeNull()
  rerender(library(true))
  fireEvent.click(screen.getAllByRole('button', { name: 'Edit a copy' })[0]!)
  expect(props.onEdit).not.toHaveBeenCalled()
  expect(props.onOpenSketch).toHaveBeenCalledTimes(1)
  expect(props.onOpenSketch.mock.calls[0]![0].model.id).not.toBe(definition.model!.id)
})
