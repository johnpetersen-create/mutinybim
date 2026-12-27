/** @jest-environment jsdom */
import { renderHook } from '@testing-library/react'
import { LAMP_SOURCE_POINT, draftElements, freezeElements, type BimElement, type Lamp, type ModelState } from '@permitzip/bim-kernel'
import { bindModelPacks, contribute, definePack, PACK_CONTRACT_VERSION, PackSet } from '@permitzip/bim-kernel/packs'
import { useModelLamps } from '../src/editor/lighting/use-model-lamps'

/** An add-on's own kind of lamp: nothing in the editor knows it. */
const read = jest.fn((record: BimElement): readonly Lamp[] => [{ id: record.id, elementId: record.id, positionMm: [0, 0, 3000], direction: [0, 0, -1], intensityCandela: 900, lumens: 2000, colorHex: 0xffffff, beamAngleDeg: 90, penumbra: 0.5, rangeMm: 5000, apertureMm: [200, 200] }])
const pack = definePack({ id: 'acme', name: 'Acme (test)', version: '1.0.0', kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(LAMP_SOURCE_POINT, [{ id: 'acme.beacons', label: 'Beacons', kinds: ['acme.beacon'], read }])])
const modelOf = (elements: object) => ({ modelId: 'lamps-test', revision: 1, elements: freezeElements(elements as ModelState['elements']) }) as unknown as ModelState
const START = modelOf({ b1: { id: 'b1', kind: 'acme.beacon', version: 1 }, note: { id: 'note', kind: 'acme.note', version: 1 } })
const edited = (from: ModelState, id: string, next: object): ModelState => modelOf(Object.assign(draftElements(from.elements), { [id]: next }))

const newViewer = () => ({ setLightEmitters: jest.fn<void, [readonly Lamp[]]>() })
type Shown = { readonly viewer: ReturnType<typeof newViewer> | null; readonly model: ModelState | null; readonly lit?: boolean }
const show = (first: Shown) => renderHook(({ viewer, model, lit }: Shown) => useModelLamps(viewer, model, lit), { initialProps: first })

beforeAll(() => bindModelPacks('lamps-test', PackSet.create([pack])))
beforeEach(() => read.mockClear())

test('a viewer gets the lamps once, and nothing at all for an edit that changes none', () => {
  const viewer = newViewer()
  const { rerender } = show({ viewer, model: START })
  expect(viewer.setLightEmitters.mock.lastCall?.[0].map((lamp) => lamp.id)).toEqual(['b1'])
  const next = edited(START, 'note', { id: 'note', kind: 'acme.note', version: 2 })
  rerender({ viewer, model: next })
  expect([viewer.setLightEmitters.mock.calls.length, read.mock.calls.length]).toEqual([1, 1])
  rerender({ viewer, model: edited(next, 'b2', { id: 'b2', kind: 'acme.beacon', version: 1 }) })
  expect(viewer.setLightEmitters.mock.lastCall?.[0].map((lamp) => lamp.id)).toEqual(['b1', 'b2'])
  // The new one was read. The other was not read again.
  expect(read).toHaveBeenCalledTimes(2)
})

test('a second viewer is given them too, and a closed model takes them away', () => {
  const second = newViewer()
  const { rerender } = show({ viewer: newViewer(), model: START })
  rerender({ viewer: second, model: START })
  expect(second.setLightEmitters).toHaveBeenCalledTimes(1)
  rerender({ viewer: second, model: null })
  expect(second.setLightEmitters).toHaveBeenLastCalledWith([])
})

test('nothing is read while the light shows no lamps', () => {
  const viewer = newViewer()
  const { rerender } = show({ viewer, model: START, lit: false })
  expect([read.mock.calls.length, viewer.setLightEmitters.mock.calls.length]).toEqual([0, 0])
  rerender({ viewer, model: START, lit: true })
  expect(viewer.setLightEmitters).toHaveBeenCalledTimes(1)
})
