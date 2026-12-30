/**
 * @jest-environment jsdom
 *
 * The add-ons the screen reads a linked file with are the open model's, its firm disciplines and add-on switches included.
 * Those are records of the model, so the set must be made from the whole of it, and change when they do.
 */
import { renderHook } from '@testing-library/react'
import { DEFAULT_SETTINGS, asRevision, executeCommand, linkedLeftOutByShowOnly, withUpgradePolicy, type Command, type ModelState } from '@permitzip/bim-kernel'
import { modelPackSet, withDefaultModelStatePacks, withPackSet, type PackSet } from '@permitzip/bim-kernel/packs'
import { ensureFirstPartyAddOns } from '../src/contracts/building-model/installed-packs'
import { loadAddOns } from '../src/contracts/building-model/add-ons'
import { useModelPacks } from '../src/editor/state/use-model-packs'

const PIPE = { ifcClass: 'IFCPIPESEGMENT', systems: [{ name: 'Cold 1', predefinedType: 'DOMESTICCOLDWATER' }] }
const run = (m: ModelState, command: unknown): ModelState => {
  const r = withDefaultModelStatePacks(m, () => withUpgradePolicy(() => true, () => executeCommand(m, command as Command)))
  if (!r.ok) throw new Error(r.error.message)
  return { ...r.model, revision: asRevision(m.revision + 1) }
}
const plain: ModelState = { modelId: 'packs-on-screen', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }

it("a firm's own discipline shows the linked objects of the one it is part of, as a print does", async () => {
  ensureFirstPartyAddOns()
  await loadAddOns()
  const pinned = run(plain, { type: 'pin_firm_discipline', discipline: { id: 'firm:bar', label: 'Bar', parent: 'plumbing', display: { colour: '#445566' } } })
  const inRender: (PackSet | undefined)[] = []
  const { result, rerender, unmount } = renderHook(({ model }) => {
    const set = useModelPacks(model)
    inRender.push(set === modelPackSet(model.modelId) ? set : undefined)
    return set
  }, { initialProps: { model: pinned } })
  const leftOut = () => result.current && withPackSet(result.current, () => linkedLeftOutByShowOnly({ showOnlyDisciplines: ['firm:bar'] }, PIPE))
  expect(leftOut()).toBe(false)
  const first = result.current
  // Any other edit keeps the set, so nothing on screen is asked again.
  const edited = run(pinned, { type: 'create_level', levelId: 'l', name: 'Level 1', elevationMm: 0 })
  rerender({ model: edited })
  expect(result.current).toBe(first)
  rerender({ model: run(edited, { type: 'unpin_firm_discipline', disciplineId: 'firm:bar' }) })
  expect(result.current).not.toBe(first)
  expect(leftOut()).toBe(true)
  // The model was never bound to another set than the one the render read.
  expect(inRender).not.toContain(undefined)
  unmount()
})
