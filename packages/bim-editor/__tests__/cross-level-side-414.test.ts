/**
 * Dragging a pipe's open end onto the side of a pipe filed on another level (#414): taken where the two really touch,
 * passed over when it is only above or below in plan.
 */
import { PLUMBING_GAS_PACK } from '@permitzip/bim-pack-plumbing'
import { PackSet, withPackSet } from '@permitzip/bim-kernel/packs'
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type RunSegment } from '@permitzip/bim-kernel'
import { connectEndToSideCommand, sideUnderEnd } from '../src/editor/run-grab'

const PLUMBING_SET = PackSet.create([PLUMBING_GAS_PACK])
const FT = 304.8
const pipe = { shape: 'pipe', nominalMm: 50.8, material: 'copper' } as const
const system = { id: 'chw', kind: 'chilled_water_supply', name: 'Chilled water' } as const

function run(model: ModelState, ...commands: Command[]): ModelState {
  return commands.reduce((m, command) => {
    const r = withPackSet(PLUMBING_SET, () => withUpgradePolicy(() => true, () => executeCommand(m, command)))
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`)
    return { ...r.model, revision: (m.revision + 1) as Revision }
  }, model)
}

/** A branch on B1 at 14 ft below grade, its open end drawn up to a B2 pipe `trunkFt` below grade. */
function drawn(trunkFt: number, riser = false): ModelState {
  const route = { type: 'route_run', domain: 'pipe', size: pipe, system } as const
  return run(
    { modelId: 'm', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: 'create_level', levelId: 'b1', name: 'B1', elevationMm: -12 * FT },
    { type: 'create_level', levelId: 'b2', name: 'B2', elevationMm: -24 * FT },
    riser
      ? { ...route, idPrefix: 'trunk', levelId: 'b2', elevationMm: 6 * FT, points: [{ x: 0, y: 0, elevationMm: 11.5 * FT }] }
      : { ...route, idPrefix: 'trunk', levelId: 'b2', elevationMm: (24 + trunkFt) * FT, points: [{ x: 0, y: -10 * FT }, { x: 0, y: 10 * FT }] },
    { ...route, idPrefix: 'br', levelId: 'b1', elevationMm: -2 * FT, points: [{ x: 10 * FT, y: 0 }, { x: 20, y: 0 }] },
  )
}

it.each([['a level pipe', false], ['a riser', true]])('takes %s of another level the end touches, and joins it', (_what, riser) => {
  const m = drawn(-14, riser)
  const onto = sideUnderEnd(m, 'br-s1', 'end')
  expect(onto?.id).toBe('trunk-s1')
  // The run as it is stored, not as measured from the dragged pipe's floor.
  expect(onto).toBe(m.elements['trunk-s1'])
  const command = connectEndToSideCommand(m, 'br-s1', 'end', onto as RunSegment, 'tap')
  const after = run(m, command as Command)
  expect((after.elements['trunk-s1'] as RunSegment).branches).toHaveLength(1)
  expect(after.elements['trunk-s1']).toMatchObject({ levelId: 'b2', start: (m.elements['trunk-s1'] as RunSegment).start })
})

it('passes over a pipe a floor below the end, and one whose stored height only looks the same', () => {
  expect(sideUnderEnd(drawn(-20), 'br-s1', 'end')).toBeNull()
  // -2 ft above B2 is the branch's own number, and 12 ft lower.
  expect(sideUnderEnd(drawn(-26), 'br-s1', 'end')).toBeNull()
})

it.each(['rect', 'oval'] as const)('uses the %s duct height for vertical reach and its width in plan', shape => {
  const m = drawn(-15)
  const trunk = m.elements['trunk-s1'] as RunSegment
  const branch = m.elements['br-s1'] as RunSegment
  const side = (width: number, height: number) => {
    const host: RunSegment = { ...trunk, domain: 'duct', size: { shape, width, height } }
    const end: RunSegment = { ...branch, domain: 'duct', size: { shape: 'round', diameter: 100 } }
    return sideUnderEnd({ ...m, elements: { ...m.elements, [host.id]: host, [end.id]: end } }, end.id, 'end')
  }
  // Centre lines differ by one foot. Only the tall duct reaches that elevation.
  expect(side(800, 200)).toBeNull()
  expect(side(200, 800)?.id).toBe(trunk.id)
})
