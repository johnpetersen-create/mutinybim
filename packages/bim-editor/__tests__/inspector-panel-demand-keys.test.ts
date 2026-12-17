import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { ELECTRICAL_NODE_DEMAND_PARAMETER_SET } from '@permitzip/bim-pack-electrical'
import type { PartInstance } from '@permitzip/bim-kernel'
import { referenceBuilding } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { PANEL_DEMAND_FORM_KEYS, keysEditedElsewhere } from '../src/editor/inspector/parameter-model'

beforeAll(() => installFirstPartyAddOns())

// One control per value: the panel's Demand profile form edits these, so the generic list leaves them out (#1098 QC).
test('a panel hides the demand values its Demand profile form edits; other parts keep theirs', () => {
  const b = referenceBuilding()
  const part = (id: string) => b.head.elements[id] as PartInstance
  expect([...PANEL_DEMAND_FORM_KEYS].sort()).toEqual(ELECTRICAL_NODE_DEMAND_PARAMETER_SET.parameters.map((p) => p.key).sort())
  for (const panel of ['h1', 'mdp', 't1', 'l1']) {
    const hidden = keysEditedElsewhere(part(panel), b.head.elements, { unifiedDisconnectCard: false })
    for (const key of PANEL_DEMAND_FORM_KEYS) expect(hidden.has(key)).toBe(true)
    expect(hidden.has('electrical.disconnect_required')).toBe(false)
  }
  const rtu = keysEditedElsewhere(part('rtu1'), b.head.elements, { unifiedDisconnectCard: true })
  expect(rtu.has('electrical.disconnect_required')).toBe(true)
  for (const key of PANEL_DEMAND_FORM_KEYS) expect(rtu.has(key)).toBe(false)
  // Without the model's elements the Inspector can't tell a panel, so nothing extra is hidden.
  expect(keysEditedElsewhere(part('h1'), undefined, { unifiedDisconnectCard: false }).size).toBe(0)
})
