/**
 * @jest-environment jsdom
 *
 * A sheet opened before its imported shapes have arrived. The model itself doesn't change when they do, so nothing
 * but the arrival tells the open sheet to draw itself again.
 */
import { act, render } from '@testing-library/react'
import { DEFAULT_SETTINGS, asRevision, executeCommand, meshFileBodies, meshFileOf, meshFilePartModel, meshFileRecord, type Command, type ModelState, type SheetScene } from '@permitzip/bim-kernel'
import { ModelStore } from '../src/editor/model-store'
import { ModelFromStore } from '../src/editor/state/model-from-store'
import { useDrawnScene } from '../src/editor/views-sheets/use-drawn-scene'

const { bytes, info } = meshFileOf({
  positions: Float64Array.from([0, 0, 0, 900, 0, 0, 0, 900, 0, 0, 0, 900]),
  indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
})

function sheetModel(): ModelState {
  let model: ModelState = { modelId: 'late-shapes', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  for (const command of [
    { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
    { type: 'create_view', viewId: 'v1', name: 'Plan', viewType: 'floor_plan', crop: { min: { x: -2000, y: -2000 }, max: { x: 3000, y: 3000 } }, props: { level: 'Level 1', scale: 50 } },
    { type: 'create_sheet', sheetId: 's1', number: 'G-101', name: 'Plan' },
    { type: 'place_viewport', viewportId: 'vp1', sheetId: 's1', viewId: 'v1', center: { x: 300, y: 250 } },
  ] as Command[]) {
    const done = executeCommand(model, command)
    if (!done.ok) throw new Error(done.error.message)
    model = done.model
  }
  const base = { version: 1, partition: { discipline: 'general', level: 'Level 1' }, provenance: null }
  const record = meshFileRecord(info)
  const definition = { typeName: 'Planter', familyName: 'Mesh', category: 'generic_model', typeParams: [], typeValues: {}, instanceParams: [], geometry: [], symbol: [], connectors: [], tagFields: [], source: { kind: 'ifc' }, model: meshFilePartModel(info) }
  const elements = {
    ...model.elements,
    t1: { ...base, id: 't1', kind: 'part_type', definition, source: 'project' },
    p1: { ...base, id: 'p1', kind: 'part', typeId: 't1', mark: 'P-1', values: {}, position: { x: 0, y: 0 }, rotationDeg: 0, offsetMm: 0, hostId: null },
    [record.id]: record,
  } as unknown as ModelState['elements']
  return { ...model, elements }
}

afterEach(() => meshFileBodies.clear())

it('draws the open sheet again once its shapes arrive, though the model is the same', () => {
  const model = sheetModel(), store = new ModelStore(), title = { projectName: 'Test', projectNumber: '', firmName: '' }
  store.publish(model, null)
  let drawn: SheetScene | null = null
  const Sheet = ({ shown, shapes }: { shown: ModelState; shapes: string }) => {
    drawn = useDrawnScene(shown, { kind: 'sheet', sheetId: 's1' }, title, undefined, undefined, { includeMarkups: false, shapes }).scene
    return null
  }
  render(<ModelFromStore store={store}>{(shown, shapes) => shown && <Sheet shown={shown} shapes={shapes} />}</ModelFromStore>)
  const scene = (): SheetScene => {
    if (!drawn) throw new Error('the sheet drew nothing')
    return drawn
  }
  const before = scene()

  act(() => {
    expect(meshFileBodies.add(model.modelId, info.digest, bytes)).toBeNull()
    store.publish(model, [])
  })
  const after = scene()
  expect(after.primitives.length).toBeGreaterThan(before.primitives.length)

  // Reporting the same model with the same shapes again draws nothing anew.
  act(() => store.publish(model, []))
  expect(scene()).toBe(after)
})
