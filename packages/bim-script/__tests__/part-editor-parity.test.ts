import { localBounds, paramValue, resolveClearances, resolveDim, resolveGeometry } from '@permitzip/bim-kernel'
import { parts, units } from '@permitzip/bim-script'

test('type, instance and formula dimensions drive the same shapes and clearances', () => {
  const part = parts.part('Equipment base', { type: '24', typeMark: 'EB-1', category: 'generic', tagFields: ['type_mark', 'finish'] })
  const length = part.param('length', { label: 'Length', value: units.in(24), min: 200, max: 1200 })
  const depth = part.param('depth', { label: 'Depth', kind: 'length', formula: 'length / 2' })
  part.instanceParam('reach', { label: 'Reach', kind: 'length', default: units.mm(150), showDefaultAsBlank: true })
  part.instanceParam('travel', { label: 'Travel', kind: 'length', formula: 'reach * 2' })
  part.instanceParam('finish', { label: 'Finish', kind: 'material', default: 'Steel', required: true })
  part.box({ length, width: depth, height: { param: 'travel' } })
  part.clearance({ id: 'front', name: 'Front access', purpose: 'service_access', face: 'front',
    depth: { param: 'reach' }, width: length, height: depth, offset: units.in(-2), cite: 'Installation guide p. 4' })
  part.clearance({ id: 'overhead', name: 'Overhead', purpose: 'dedicated_space', face: 'top', depth: units.ft(6),
    excludes: 'foreign_systems', toStructure: true, endsAtSuspendedCeiling: true, fromFloor: false })
  const def = part.build()
  expect(def.typeMark).toBe('EB-1')
  expect(def.typeValues).toEqual({ length: 609.6 })
  expect(def.typeParams[0]).toMatchObject({ min: 200, max: 1200, unit: 'mm' })
  expect(def.instanceParams[0]).toMatchObject({ default: 150, showDefaultAsBlank: true })
  expect(paramValue(def, { reach: 225 }, 'travel')).toBe(450)
  const extents = localBounds(resolveGeometry(def, { reach: 225 }))
  expect(extents.max[2]).toBeCloseTo(450)
  const zones = resolveClearances(def.clearances, undefined, extents, d => resolveDim(def, { reach: 225 }, d))
  expect(zones[0]!.max[0] - zones[0]!.min[0]).toBeCloseTo(225)
  expect(zones[0]!.min[1]).toBeCloseTo(-355.6)
  expect(zones[0]!.max[2]).toBeCloseTo(304.8)
  expect(zones[0]!.cite).toBe('Installation guide p. 4')
  expect(zones[1]).toMatchObject({ excludes: 'foreign_systems', toStructure: true, endsAtSuspendedCeiling: true, fromFloor: false })
})

test('reject invalid limits and ambiguous inputs instead of silently dropping options', () => {
  const b = parts.part('Cabinet', { type: 'Standard', category: 'generic' })
  expect(() => b.param('width', { label: 'Width', min: 100, max: 20, value: 40 })).toThrow(/minimum/)
  expect(() => b.instanceParam('finish', { label: 'Finish', kind: 'choice' })).toThrow(/choices/)
  expect(() => b.instanceParam('code', { label: 'Code', kind: 'text', default: units.in(3) })).toThrow(/length/)
  expect(() => b.instanceParam('height', { label: 'Height', kind: 'length', default: 20, formula: 'depth * 2' })).toThrow(/default/)
})
