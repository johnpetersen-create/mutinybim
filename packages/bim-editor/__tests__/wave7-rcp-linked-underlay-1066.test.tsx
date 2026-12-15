/**
 * @jest-environment jsdom
 *
 * Issue #1066: Verifies `backgroundCutFor` honors `ViewProps.showFloorUnderlay`
 * on `ceiling_plan` views without allowing a raised `viewBottomMm` (e.g. 7.5 ft)
 * to clip out floor-level underlay elements, while keeping exact existing behavior
 * when `showFloorUnderlay` is false/unset.
 */
import type { Level, ViewElement } from '@permitzip/bim-kernel'
import { backgroundCutFor } from '../src/contracts/building-model/view-background-request'

const FT = 304.8

const LEVELS: Level[] = [
  { id: 'l1' as Level['id'], kind: 'level', version: 1, authoredRev: {}, name: 'Level 1', elevationMm: 0, buildingStory: true },
  { id: 'l2' as Level['id'], kind: 'level', version: 1, authoredRev: {}, name: 'Level 2', elevationMm: 10 * FT, buildingStory: true },
]

function makeView(viewType: ViewElement['viewType'], props: ViewElement['props']): ViewElement {
  return {
    id: `v-${viewType}` as ViewElement['id'],
    kind: 'view',
    version: 1,
    authoredRev: {},
    name: 'Test View',
    viewType,
    cropMin: { x: 0, y: 0 },
    cropMax: { x: 10000, y: 10000 },
    props,
  }
}

describe('Issue #1066 — backgroundCutFor RCP showFloorUnderlay request generation', () => {
  it('omits underlayBelow and preserves raised viewBottomMm when showFloorUnderlay is false or unset on ceiling_plan', () => {
    const rcpOff = makeView('ceiling_plan', {
      level: 'Level 1',
      cutHeightMm: 9 * FT,
      viewBottomMm: 7.5 * FT,
      showFloorUnderlay: false,
    })
    const cut = backgroundCutFor(rcpOff, LEVELS)
    expect(cut?.kind).toBe('plan')
    if (cut?.kind !== 'plan') return
    expect(cut.lookingUp).toBe(true)
    expect(cut.underlayBelow).toBeUndefined()
    expect(cut.lowestAboveLevelMm).toBeCloseTo(7.5 * FT, 1)
  })

  it('sets underlayBelow and clears raised lowestAboveLevelMm when showFloorUnderlay is true on ceiling_plan', () => {
    const rcpOn = makeView('ceiling_plan', {
      level: 'Level 1',
      cutHeightMm: 9 * FT,
      viewBottomMm: 7.5 * FT,
      showFloorUnderlay: true,
    })
    const cut = backgroundCutFor(rcpOn, LEVELS)
    expect(cut?.kind).toBe('plan')
    if (cut?.kind !== 'plan') return
    expect(cut.lookingUp).toBe(true)
    expect(cut.underlayBelow).toBe(true)
    // Raised viewBottomMm (7.5 ft) must not clip out 0..7 ft floor underlay doors/vanities.
    expect(cut.lowestAboveLevelMm).toBeUndefined()
    expect(cut.cutHeightMm).toBeCloseTo(9 * FT, 1)
    expect(cut.topAboveLevelMm).toBeCloseTo(10 * FT, 1)
  })

  it('preserves negative lowestAboveLevelMm (below-floor depth) when showFloorUnderlay is true on ceiling_plan', () => {
    const rcpDeep = makeView('ceiling_plan', {
      level: 'Level 1',
      cutHeightMm: 9 * FT,
      viewBottomMm: 0,
      viewDepthMm: 500,
      showFloorUnderlay: true,
    })
    const cut = backgroundCutFor(rcpDeep, LEVELS)
    expect(cut?.kind).toBe('plan')
    if (cut?.kind !== 'plan') return
    expect(cut.underlayBelow).toBe(true)
    expect(cut.lowestAboveLevelMm).toBe(-500)
  })

  it('produces distinct serialized cut keys when toggling showFloorUnderlay so useViewBackgroundsFrom re-cuts immediately', () => {
    const off = backgroundCutFor(makeView('ceiling_plan', { level: 'Level 1', cutHeightMm: 9 * FT, viewBottomMm: 7.5 * FT }), LEVELS)
    const on = backgroundCutFor(makeView('ceiling_plan', { level: 'Level 1', cutHeightMm: 9 * FT, viewBottomMm: 7.5 * FT, showFloorUnderlay: true }), LEVELS)
    expect(JSON.stringify(on)).not.toBe(JSON.stringify(off))
  })
})
