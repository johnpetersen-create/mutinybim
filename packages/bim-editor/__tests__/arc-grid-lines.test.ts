/** Ring grid lines in the editor: the pointer snaps to the arc and its crossings, and tools that need a straight line say so. */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type Vec2 } from '@permitzip/bim-kernel'
import { buildGraphicsSnapIndex, snapToGraphics } from '../src/editor/views-sheets/annotation-tools'
import { moveCommandFor } from '../src/editor/model-session'
import { snapBeamEnd } from '../src/editor/architecture/beam-ends'
import { modelEdges } from '../src/editor/orientation/edge-pick'
import { AlignSession, TrimExtendSession } from '../src/editor/trim-align-chord'

const C: Vec2 = { x: 10_000, y: 10_000 }
const toPaper = (p: Vec2): Vec2 => ({ x: p.x / 100, y: 300 - p.y / 100 })

function ringGrid(): ModelState {
  let m: ModelState = { modelId: 'ring-grid', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const grid = (elementId: string, placement: object) => ({ type: 'create_element', elementId, kind: 'grid', levelId: 'L1', placement })
  const steps: object[] = [
    { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
    { type: 'create_view', viewId: 'plan', name: 'Plan', viewType: 'floor_plan', crop: { min: { x: 0, y: 0 }, max: { x: 30_000, y: 30_000 } }, props: { level: 'Level 1', scale: 100 } },
    grid('half', { kind: 'arc', center: C, radiusMm: 6000, startAngleDeg: 0, sweepDeg: 180 }),
    grid('radial', { kind: 'line', start: C, end: { x: 10_000, y: 20_000 } }),
    { type: 'create_element', elementId: 'b1', kind: 'beam', levelId: 'L1', placement: { kind: 'line', start: { x: 20_000, y: 0 }, end: { x: 25_000, y: 0 } } },
  ]
  for (const step of steps) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, step as Command))
    if (!r.ok) throw new Error(r.error.message)
    m = { ...r.model, revision: (m.revision + 1) as Revision }
  }
  return m
}

describe('ring grid lines in the editor', () => {
  const m = ringGrid()
  const plan = m.elements['plan' as keyof typeof m.elements]
  if (plan?.kind !== 'view') throw new Error('no plan')

  it('snaps drawing tools to the arc and to its crossing, never to the chord between its ends', () => {
    const index = buildGraphicsSnapIndex(m, plan, toPaper)
    const crossing = snapToGraphics(index, toPaper({ x: 10_050, y: 16_050 }), 2)
    expect(crossing).toMatchObject({ label: 'grid intersection', at: toPaper({ x: 10_000, y: 16_000 }) })
    const q = { x: C.x + 6050 * Math.cos(0.6), y: C.y + 6050 * Math.sin(0.6) }
    const on = snapToGraphics(index, toPaper(q), 2)
    expect(on?.label).toBe('grid A')
    expect(Math.hypot(on!.at.x - toPaper(C).x, on!.at.y - toPaper(C).y)).toBeCloseTo(60, 1)
    expect(snapToGraphics(index, toPaper({ x: 13_000, y: 10_000 }), 2)?.label).not.toBe('grid A')
  })

  it('explains a refused drag, including a selection that could otherwise move only the beam', () => {
    const delta = { x: 200, y: 0 }
    for (const ids of [['half'], ['b1', 'half']]) expect(moveCommandFor(m, ids, delta)).toMatch(/Grid A follows an arc/)
    expect(moveCommandFor(m, ['b1'], delta)).toMatchObject({ type: 'move_elements', ids: ['b1'], delta })
  })

  it('snaps a beam end to where the radial crosses the ring', () => {
    expect(snapBeamEnd({ model: m, levelId: 'L1', beamId: 'b1', raw: { x: 10_040, y: 15_970 }, toleranceMm: 100 })).toMatchObject({ kind: 'grid_crossing', point: { x: 10_000, y: 16_000 } })
  })

  it('offers only straight grid lines as edges to align to, and says why trim and align refuse an arc', () => {
    expect(modelEdges(m).filter((e) => e.label === 'a grid line')).toEqual([{ from: C, to: { x: 10_000, y: 20_000 }, label: 'a grid line' }])
    const trim = new TrimExtendSession('single').pick('half', m)
    const align = new AlignSession().pick('half', m)
    for (const r of [trim, align]) expect(r).toMatchObject({ status: 'refused', reason: expect.stringContaining('Grid line A is drawn on an arc') })
    expect(new AlignSession().pick('radial', m).status).toBe('need_target')
  })
})
