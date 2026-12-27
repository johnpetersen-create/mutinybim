/** @jest-environment node */
import { MeshCache } from '@permitzip/bim-geometry'
import { nodeManifoldEngine } from '../../bim-geometry/testing/node-manifold'
import { partMesh, resolvePartModel, resolveDim, setPartMeshProvider, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { blankDraft } from '../src/editor/part-editor/draft'
import { applySections, sectionDraft } from '../src/editor/part-editor/section-model'

function blank(): PartTypeDefinition {
  const def = blankDraft().definition
  return { ...def, model: { schema: 2, id: 'sections', planDisplay: 'model', types: def.model!.types, features: [], referencePlanes: [], symbols: [], profiles: [], sketches: [] } }
}

beforeAll(async () => { setPartMeshProvider(new MeshCache(await nodeManifoldEngine())) })
afterAll(() => setPartMeshProvider(null))

test('a round sweep resolves into a straight run and tangent bends and reopens for edits', () => {
  const def = blank()
  const draft = sectionDraft(def, 'sweep')
  draft.segments.push({ turn: 'left', angle: 90, length: 200 }, { turn: 'straight', length: 50, angle: 90 }, { turn: 'right', angle: 45, length: 150 })
  const first = applySections(def, draft)
  expect(def.model!.features).toHaveLength(0)
  expect(partMesh(first).positions.length).toBeGreaterThan(100)
  const edit = sectionDraft(first, 'sweep', 0)
  expect(edit).toEqual(draft)
  edit.segments[1]!.angle = 60
  const next = applySections(first, edit, 0)
  expect(next.model!.sketches).toHaveLength(2)
  expect(next.model!.referencePlanes).toHaveLength(1)
  expect(next.model!.features[0]!.id).toEqual(first.model!.features[0]!.id)
  expect(partMesh(next).positions.length).toBeGreaterThan(100)
})

test.each(['loft', 'transition'] as const)('%s makes a real solid with parameter-driven sizes and positions', tool => {
  const def = blank()
  const draft = sectionDraft(def, tool)
  draft.sections[1]!.at = { param: 'length' }
  draft.sections[0]!.width = { param: 'width' }
  const first = applySections(def, draft)
  expect(partMesh(first).positions.length).toBeGreaterThan(10)
  expect(sectionDraft(first, tool, 0)).toEqual(draft)
  const changed = { ...first, typeValues: { ...first.typeValues, width: 620, length: 800 } }
  const bounds = resolvePartModel(changed.model!, d => resolveDim(changed, {}, d)).featureBounds[0]!
  expect(bounds.max[tool === 'loft' ? 2 : 0]).toBeCloseTo(800)
  expect(bounds.max[tool === 'loft' ? 0 : 1]).toBeCloseTo(310)
})

test('rejects coincident sections, collapsing bends and zero lengths before commit', () => {
  const def = blank()
  const d = sectionDraft(def, 'transition')
  d.sections[1]!.at = 0
  expect(() => applySections(def, d)).toThrow(/different distance/)
  const s = sectionDraft(def, 'sweep')
  s.segments.push({ turn: 'right', length: 25, angle: 90 })
  expect(() => applySections(def, s)).toThrow(/radius/)
  s.segments[1]!.length = 200
  s.segments[0]!.length = 0
  expect(() => applySections(def, s)).toThrow(/positive length/)
})

test('sweep adapts to an existing closed sketch, retaining its drawing and plane on edits', () => {
  const def = blank()
  def.model!.sketches.push({
    id: 'drawer', name: 'Handle', plane: 'center_fb', constraints: [],
    points: [{ id: 'a', u: 0, v: 0 }], entities: [{ kind: 'circle', id: 'ring', center: 'a', radius: 12 }],
  })
  const draft = sectionDraft(def, 'sweep')
  draft.sections[0]!.shape = 'sketch:drawer'
  const first = applySections(def, draft)
  const edit = sectionDraft(first, 'sweep', 0)
  expect(edit.axis).toBe('y')
  edit.segments[0]!.length = 450
  const second = applySections(first, edit, 0)
  expect(second.model!.sketches[0]).toEqual(def.model!.sketches[0])
  const bounds = resolvePartModel(second.model!, d => resolveDim(second, {}, d)).featureBounds[0]!
  expect(bounds.max[1]).toBeCloseTo(450)
  const mesh = partMesh(second)
  const ys = mesh.positions.filter((_, i) => i % 3 === 1)
  expect(Math.min(...ys)).toBeCloseTo(0)
  expect(Math.max(...ys)).toBeCloseTo(450)
})

test('a swept support stays one when edited, and stops being one when it becomes a cut', () => {
  const def = blank()
  const housing = applySections(def, sectionDraft(def, 'loft'))
  const swept = applySections(housing, sectionDraft(housing, 'sweep'))
  const model = swept.model!
  const marked = { ...swept, model: { ...model, features: model.features.map((f, i) => i === 1 ? { ...f, support: true } : f) } } as PartTypeDefinition
  const edit = sectionDraft(marked, 'sweep', 1)
  expect(applySections(marked, edit, 1).model!.features[1]).toMatchObject({ kind: 'sweep', support: true })
  expect(applySections(marked, { ...edit, operation: 'cut' }, 1).model!.features[1]).toMatchObject({ operation: 'cut', support: undefined })
})
