// @mutinybim-bare-kernel: a host without the structural add-on.
import { asElementId, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from '@permitzip/bim-kernel'
import { bindModelPacks, PackSet } from '@permitzip/bim-kernel/packs'
import { STRUCTURAL_PACK } from '@permitzip/bim-pack-structural'
import { diggerType } from '../../bim-first-party/src/seed/showcase-digger'
import { paintStress } from '../src/editor/walk/drive-stress'

it("leaves the digger's arm plain steel until the add-on that knows about arms is on", () => {
  let model: ModelState = { modelId: 'bare', revision: 0 as ModelState['revision'], elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  for (const command of [{ type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 } as const, { type: 'place_part', partId: 'digger', typeId: 'digger-type', partType: diggerType(), levelId: 'L1', position: { x: 0, y: 0 }, mark: 'DIGGER-1' } as const]) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command))
    if (!result.ok) throw new Error(result.error.message)
    model = result.model
  }
  expect(model.elements[asElementId('digger')]).toBeDefined()
  const say = jest.fn()
  expect(paintStress(say)(model, 'digger')).toBeNull()
  expect(say).not.toHaveBeenCalled()
  bindModelPacks('bare', PackSet.create([STRUCTURAL_PACK]))
  expect(paintStress(say)(model, 'digger')?.bodies).toHaveLength(3)
})
