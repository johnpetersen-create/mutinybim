/**
 * Interactive editor routing with mixed per-point `riseStyle` (#1278):
 * Switching `riseStyle` between elevation changes mid-route preserves the
 * first height change's style and emits `points[i].riseStyle` on `route_run`.
 */
import * as kernelModule from '@permitzip/bim-kernel'
import {
  DEFAULT_SETTINGS,
  executeCommand,
  validateModel,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
  type RunFitting,
  type RunSegment,
  type RunSize,
} from '@permitzip/bim-kernel'
import { PackSet, withPackSet } from '@permitzip/bim-kernel/packs'
import { FIRST_PARTY_ADDONS } from '@permitzip/bim-first-party'
import { ModelSession } from '../src/editor/model-session'

const FT = 304.8
const IN = 25.4
const ALL_PACKS = PackSet.create(FIRST_PARTY_ADDONS)
const SA = { id: 'sys-sa', kind: 'supply_air' as const, name: 'Supply Air' }
const DUCT10R: RunSize = { shape: 'round', diameter: 10 * IN }

function runCmd(model: ModelState, command: Command): ModelState {
  const res = withPackSet(ALL_PACKS, () => withUpgradePolicy(() => true, () => executeCommand(model, command)))
  if (!res.ok) throw new Error(`${command.type} failed: ${res.error.message}`)
  return { ...res.model, revision: (model.revision + 1) as Revision }
}

function headlessSession() {
  const initial = runCmd(
    { modelId: 'editor-rise-style', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: 'create_level', levelId: 'lvl-1', name: 'Level 1', elevationMm: 0 },
  )
  const container = document.createElement('div')
  const session = new ModelSession(
    container,
    { id: 'eng', name: 'Engineer', kind: 'human' },
    {} as unknown as ConstructorParameters<typeof ModelSession>[2],
    async () => null,
  )
  const submitted: Command[] = []
  const internal = session as unknown as {
    kernel: typeof kernelModule
    view: ModelState
    accepted: ModelState
    submit: (cmd: Command) => string | null
    redraw: () => void
    canEdit: () => boolean
  }
  internal.kernel = kernelModule
  internal.view = initial
  internal.accepted = initial
  internal.canEdit = () => true
  internal.redraw = () => {}
  internal.submit = (cmd: Command) => {
    submitted.push(cmd)
    const res = withPackSet(ALL_PACKS, () => withUpgradePolicy(() => true, () => executeCommand(internal.view, cmd)))
    if (!res.ok) return res.error.message
    internal.view = { ...res.model, revision: (internal.view.revision + 1) as Revision }
    internal.accepted = internal.view
    return null
  }
  return { session, getModel: () => internal.view, submitted }
}

describe('ModelSession per-point riseStyle during interactive routing (#1278)', () => {
  it('keeps an earlier 45° drop when switching to vertical for a later rise in the same route', () => {
    const { session, getModel, submitted } = headlessSession()
    const baseSpec = { domain: 'duct' as const, levelId: 'lvl-1', size: DUCT10R, system: SA }

    // Start at 10' with 45° rises
    session.armRoute({ ...baseSpec, elevationMm: 10 * FT, riseStyle: '45' })
    withPackSet(ALL_PACKS, () => {
      session.clickRouteOnDrawing({ x: 0, y: 0 }, false, null, null)
      session.clickRouteOnDrawing({ x: 8 * FT, y: 0 }, false, null, null)
    })
    // Drop to 8' at x=8' (stamped as 45°)
    session.armRoute({ ...baseSpec, elevationMm: 8 * FT, riseStyle: '45' })
    withPackSet(ALL_PACKS, () => {
      session.clickRouteOnDrawing({ x: 18 * FT, y: 0 }, false, null, null)
    })
    // Switch to vertical and rise to 14' at x=18'
    session.armRoute({ ...baseSpec, elevationMm: 8 * FT, riseStyle: 'vertical' })
    session.armRoute({ ...baseSpec, elevationMm: 14 * FT, riseStyle: 'vertical' })
    const result = withPackSet(ALL_PACKS, () => session.finishRoute())
    expect(result).toBe('Routed.')

    const routeCmd = submitted.find((c) => c.type === 'route_run')
    expect(routeCmd?.type).toBe('route_run')
    if (routeCmd?.type === 'route_run') {
      expect(routeCmd.riseStyle).toBeUndefined()
      expect(routeCmd.points.map((p) => p.riseStyle ?? null)).toEqual([null, '45', null])
    }

    const model = getModel()
    const elbows = Object.values(model.elements)
      .filter((el): el is RunFitting => el.kind === 'run_fitting' && el.fittingType === 'elbow')
      .sort((a, b) => a.position.x - b.position.x || a.position.z - b.position.z)
    expect(elbows.map((e) => e.angleDeg)).toEqual([45, 45, 90])
    const segs = Object.values(model.elements).filter((el): el is RunSegment => el.kind === 'run_segment')
    expect(segs).toHaveLength(4)
    expect(validateModel(model)).toEqual([])
  })
})
