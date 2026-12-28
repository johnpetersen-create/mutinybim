/** @jest-environment node */
import { MeshCache } from '@permitzip/bim-geometry'
import { nodeManifoldEngine } from '../../bim-geometry/testing/node-manifold'
import { clearanceBounds, partMesh, setPartMeshProvider, builtinPartTypes, definitionTypes, localBounds, resolveConnectors, resolveGeometry, resolvePartModel, resolveDim, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { catalogSketchCopy } from '../src/editor/parts-list/catalog-sketch'
import { addSketch, addCircle, addExtrude, draftFromDefinition, sizedDefinition, setTypeValue } from '../src/editor/part-editor/draft'

const products = builtinPartTypes().filter(e => e.definition.typeValues.reference_type && !e.definition.model)
const convert = (def: PartTypeDefinition) => {
  const result = catalogSketchCopy(def)
  if (typeof result === 'string') throw new Error(def.typeName + ' – ' + result)
  return result
}

test('products become editable copies with the same bounds, materials, connectors, clearances and metadata', () => {
  expect(products.length).toBeGreaterThan(100)
  for (const { definition: def, id } of products) {
    const before = JSON.stringify(def)
    const converted = convert(def)
    expect(converted.model!.features.map(f => f.kind === 'extrude' ? f.material : undefined)).toEqual(def.geometry.map(g => g.material))
    expect(converted.model!.features.every(f => f.kind === 'extrude')).toBe(true)
    expect(resolveConnectors(converted)).toEqual(resolveConnectors(def))
    expect(converted.typeValues).toEqual(def.typeValues)
    expect(converted.clearances).toEqual(def.clearances)
    expect(definitionTypes(converted)[0]!.typeId).not.toEqual(id)
    expect(JSON.stringify(def)).toBe(before)
  }
})

test('all cylinder directions, formula points and profile depths still follow the size table', () => {
  const def = products[0]!.definition
  const p = { param: 'span' }
  const source: PartTypeDefinition = {
    ...def,
    typeParams: [...def.typeParams, { name: 'span', label: 'Span', kind: 'length', unit: 'mm' }],
    typeValues: { ...def.typeValues, span: 50 },
    geometry: [
      { kind: 'box', center: [10, 20, 30], size: [100, p, 20] },
      { kind: 'extrusion', z: p, height: { formula: 'span / 2' }, profile: [[0, 0], [p, 0], [p, 100]] },
      ...(['x', 'y', 'z'] as const).map(axis => ({ kind: 'cylinder' as const, axis, center: [10, p, 30] as [number, typeof p, number], radius: p, height: p })),
    ],
  }
  const draft = draftFromDefinition(convert(source))
  const updated = sizedDefinition(setTypeValue(draft, draft.typeName, 'span', 88))
  const resolved = resolvePartModel(updated.model!, d => resolveDim(updated, {}, d))
  expect(resolved.issues).toEqual([])
  const expected = resolveGeometry({ ...source, typeValues: { ...source.typeValues, span: 88 } })
  for (const [i, body] of expected.entries()) {
    const bounds = localBounds([body])
    const actual = resolved.featureBounds[i]!
    bounds.min.forEach((v, k) => expect(actual.min[k]).toBeCloseTo(v))
    bounds.max.forEach((v, k) => expect(actual.max[k]).toBeCloseTo(v))
  }
  expect(catalogSketchCopy(updated)).toEqual(expect.any(String))
  expect(catalogSketchCopy({ ...source, geometry: [] })).toEqual(expect.any(String))
})

test('Sketch & cut makes a real through hole in the 62-solid rooftop unit', async () => {
  const source = products.find(p => p.definition.typeValues.manufacturer === 'Carrier')!.definition
  const copy = convert(source)
  expect(copy.model!.features.length).toBe(62)
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()))
  try {
    const original = partMesh(copy)
    const sketch = addSketch(draftFromDefinition(copy), 'base', 'Cable access')
    const circle = addCircle(sketch.draft, sketch.id, { u: 0, v: 0 }, 40)
    const cut = addExtrude(circle, sketch.id, 'cut', -10, 1000)
    const edited = partMesh(sizedDefinition(cut.draft))
    expect(edited.bounds).toEqual(original.bounds)
    // None of the factory fittings is near the centre. The through hole
    // introduces a ring there on both the deck and the bottom of the case.
    const ring = (positions: Float32Array) => {
      const elevations = new Set<number>()
      for (let i = 0; i < positions.length; i += 3) {
        if (Math.abs(Math.hypot(positions[i]!, positions[i+1]!) - 40) < 0.01) elevations.add(positions[i+2]!)
      }
      return elevations
    }
    expect(ring(original.positions).size).toBe(0)
    expect(ring(edited.positions)).toEqual(new Set([95, 847]))
  } finally {
    setPartMeshProvider(null)
  }
})

test('a solid marked as a support stays one in the sketch copy', () => {
  const source = products[0]!.definition
  const def: PartTypeDefinition = { ...source, geometry: [...source.geometry, { kind: 'cylinder', axis: 'z', center: [0, 0, 2000], radius: 3, height: 1000, support: true }] }
  const copy = convert(def)
  expect(copy.model!.features.map(f => 'support' in f && f.support)).toEqual(def.geometry.map((_, i) => i === source.geometry.length))
  expect(clearanceBounds(resolveGeometry(copy)).max[2]).toBeCloseTo(clearanceBounds(resolveGeometry(def)).max[2])
})
