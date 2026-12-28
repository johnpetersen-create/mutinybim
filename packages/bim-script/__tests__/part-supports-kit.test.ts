import { clearanceBounds, localBounds, partTypeIssues, resolveGeometry } from '@permitzip/bim-kernel'
import { parts, units } from '@permitzip/bim-script'

/** A panel on wires as tall as its `wire` parameter. */
function hung(opts: { support?: boolean }) {
  const b = parts.part('Hung panel', { type: '24 x 48', category: 'mechanical_equipment' })
  b.instanceParam('wire', { label: 'Wire height', kind: 'length', default: units.ft(4) })
  b.box({ length: units.in(48), width: units.in(24), height: units.in(3) })
  b.cylinder({ diameter: units.in(0.25), length: { param: 'wire' } }, { x: units.in(22), base: units.in(3), id: 'wire', ...opts })
  b.mirror(['wire'], { across: 'x' })
  b.clearance({ id: 'wiring', name: 'Wiring space', purpose: 'service_access', face: 'top', depth: units.in(6) })
  return b
}

test('support: true keeps a wire and its mirrored copy out of what clearance zones measure', () => {
  const def = hung({ support: true }).build()
  expect(partTypeIssues(def)).toEqual([])
  const solids = resolveGeometry(def, { wire: 3048 })
  expect(clearanceBounds(solids).max[2]).toBeCloseTo(76.2)
  expect(localBounds(solids).max[2]).toBeCloseTo(3124.2)
})

test('a part that marks nothing stores nothing new', () => {
  const plain = hung({}).build()
  expect(JSON.stringify(plain)).not.toContain('support')
  expect(hung({ support: false }).build()).toEqual(plain)
  const solids = resolveGeometry(plain, { wire: 3048 })
  expect(clearanceBounds(solids).max[2]).toBeCloseTo(3124.2)
})

test('every way to build a solid takes it, and a cut refuses it', () => {
  const b = parts.part('Rack', { type: 'A', category: 'generic' })
  b.box({ length: 400, width: 400, height: 100 })
  b.extrude(parts.rect(20, 20), { from: 100, to: 900, support: true })
  b.loft([{ profile: parts.rect(20, 20), at: 100 }, { profile: parts.rect(40, 40), at: 700 }], { support: true })
  b.revolve(parts.rect(10, 10).at(60, 200), { on: 'front', axis: [[0, 0], [0, 1]], support: true })
  expect(clearanceBounds(resolveGeometry(b.build())).max[2]).toBeCloseTo(100)
  expect(() => b.box({ length: 10, width: 10, height: 10 }, { cut: true, support: true })).toThrow(/support/)
  expect(() => b.box({ length: 10, width: 10, height: 10 }, { support: 'yes' as unknown as boolean })).toThrow(/support/)
  // @ts-expect-error a cut is never a support
  expect(() => b.cut(parts.rect(5, 5), { to: 50, support: true })).toThrow(/support/)
})

test('a skin follows bodies but cannot be a clearance support', () => {
  const part = parts.part('Skin', { type: 'A', category: 'generic' })
  // @ts-expect-error only a solid body can support the part
  expect(() => part.skin({ patches: [], support: true })).toThrow(/support/)
})
