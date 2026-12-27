// The color and the words on the arm of the digger from Showcase sheet G-453.
import { act, render, screen, within } from '@testing-library/react'
import { asElementId, DEFAULT_SETTINGS, executeCommand, partBodyPoses, withUpgradePolicy, type ModelState, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { ARM_STRESS_CAVEAT, armBodies, solveArm, type ArmSpec } from '@permitzip/bim-pack-structural'
import { to } from '@permitzip/bim-units'
import { sampleHeatmapColor, type BodyPaint, type DrivePaint, type ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { diggerType } from '../../bim-first-party/src/seed/showcase-digger'
import { paintStress, type ArmReading } from '../src/editor/walk/drive-stress'
import { WalkStressPanel } from '../src/editor/walk/WalkStressPanel'

const digger = diggerType()
const REACHING = { slew: 0, boom: 30, stick: -40, bucket: -60 }, TUCKED = { slew: 0, boom: 45, stick: -135, bucket: -90 }

function modelOf(definition: PartTypeDefinition): ModelState {
  let model: ModelState = { modelId: 'stress', revision: 0 as ModelState['revision'], elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  for (const command of [{ type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 } as const, { type: 'place_part', partId: 'digger', typeId: 'digger-type', partType: digger, levelId: 'L1', position: { x: 0, y: 0 }, mark: 'DIGGER-1' } as const]) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command))
    if (!result.ok) throw new Error(result.error.message)
    model = result.model
  }
  const type = model.elements[asElementId('digger-type')]
  if (type?.kind !== 'part_type') throw new Error('no type')
  return { ...model, elements: { ...model.elements, [type.id]: { ...type, definition } } }
}
function driving(definition = digger, model = modelOf(definition)) {
  const say = jest.fn<undefined, [ArmReading | null]>()
  return { say, last: () => say.mock.calls.at(-1)?.[0], painter: paintStress(say)(model, 'digger') }
}
/** The color at one pixel, 0 to 255 a channel. */
const pixel = ({ rgba, columns }: BodyPaint, column: number, row: number) => [...rgba.slice((row * columns + column) * 4, (row * columns + column) * 4 + 3)]

describe('the numbers', () => {
  it('says what the arm test works out by hand, far out', () => {
    const { painter, last } = driving()
    expect(painter?.update(partBodyPoses(digger, REACHING), true)).toBe(true)
    expect(last()).toMatchObject({
      none: null, caveat: ARM_STRESS_CAVEAT,
      links: [{ name: 'Boom', peak: '76 MPa', share: '21% of yield', where: 'by the lift rams' }, { name: 'Stick', peak: '79 MPa', share: '22% of yield', where: 'at the stick pin' }],
      rams: [{ name: 'Lift rams', force: '678 kN push', oil: 'oil 30 MPa' }, { name: 'Stick ram', force: '244 kN pull' }, { name: 'Bucket ram', force: '62 kN pull' }],
      key: { ticks: ['0', '30', '60', '90 and over'], steel: 'Yield 355 MPa. Declared for this made-up machine.' },
    })
  })

  it('is hot at the stick pin far out, cool there tucked in, and cold at the free end', () => {
    const { painter } = driving()
    const stick = painter?.bodies.find(({ bodyId }) => bodyId === 'stick')
    if (!painter || !stick) throw new Error('the stick should be colored')
    expect(painter.bodies.map(({ bodyId, lengthMm }) => [bodyId, Math.round(lengthMm)])).toEqual([['boom', 3250], ['boom_upper', 2535], ['stick', 3600]])
    // The pin is 600 mm along the stick, the twelfth step of 50, and pulls on its top face.
    expect([(stick.columns - 1) * 50, 600 / 50]).toEqual([3600, 12])
    painter.update(partBodyPoses(digger, REACHING), true)
    const far = pixel(stick, 12, stick.rows - 1)
    painter.update(partBodyPoses(digger, TUCKED), true)
    const near = Math.max(...[0, stick.rows - 1].map((row) => (pixel(stick, 12, row)[0] ?? 0)))
    expect(far[0]).toBeGreaterThan(200)
    expect(near).toBeLessThan(60)
    // Its free end bends nothing: the bottom of the scale, near enough.
    const [red, , blue] = pixel(stick, stick.columns - 1, stick.rows - 1)
    expect([(red ?? 255) < 40, (blue ?? 0) > 160]).toEqual([true, true])
  })

  /** The stress a color stands for, read back off the scale. */
  const scale = Array.from({ length: 901 }, (_, i) => sampleHeatmapColor(i / 10, 0, 90, 'thermal').map((part) => part * 255))
  const mpaOf = (color: readonly number[]) => {
    const off = scale.map((at) => Math.hypot(...at.map((part, i) => part - (color[i] ?? 0))))
    return off.indexOf(Math.min(...off)) / 10
  }

  it.each([[0, 1000, 2800, 850], [2000, 2000, 2800, 850], [0, 3000, 2720, 816]])('does not miss a peak between texture rows or nearby force jumps (%d kg arm, %d kg load)', (massKg, loadKg, reach, ram) => {
    // The third ram falls halfway between samples 16 and 17. Both rounded distances can exceed half a step.
    const jib: ArmSpec = {
      house: 'house', yieldMpa: 355, yieldSource: 'synthetic', fullColorMpa: 90,
      links: [{ name: 'Jib', bodies: ['boom'], pin: [0, 4000], path: [[0, 4000], [reach, 4000]],
        ram: { name: 'Ram', base: [ram, 2500], eye: [ram, 4000] },
        box: { widthMm: 340, depthMm: 160, webMm: 7, flangeMm: 21 }, massKg, centre: [870, 4000] }],
      load: { body: 'weight', at: [reach, 4000], massKg: loadKg },
    }
    const { painter } = driving({ ...digger, behaviors: [{ kind: 'struct.arm', ...jib }] })
    const drawn = partBodyPoses(digger, { slew: 0, boom: 0, stick: 0, bucket: 0 })
    const posed = armBodies(jib, [0]).map(({ id, transform }) => {
      const old = drawn.find((body) => body.id === id)
      if (!old) throw new Error(`missing ${id}`)
      return { ...old, transform }
    })
    const answer = solveArm(jib, posed)
    if ('noAnswer' in answer || !answer.links[0] || !painter) throw new Error('jib has no answer')
    const link = answer.links[0]
    expect(Math.abs(link.peakDepthMm)).toBe(59)
    expect(painter.update(posed, true)).toBe(true)
    const picture = painter.bodies[0]
    if (!picture) throw new Error('no picture')
    const hottest = Math.max(...Array.from({ length: picture.rows }, (_, row) => Array.from({ length: picture.columns }, (__, column) => mpaOf(pixel(picture, column, row)))).flat())
    expect(Math.abs(hottest - to(link.peak, 'MPa'))).toBeLessThan(0.7)
  })

  it.each([[30, -40, -60], [33, -48, -85], [45, -110, -60], [45, -135, -95]])('paints its hottest spot at the peak the panel gives, at %d/%d/%d', (boom, stick, bucket) => {
    const { painter, last } = driving()
    painter?.update(partBodyPoses(digger, { slew: 0, boom, stick, bucket }), true)
    const hottest = (name: string) => Math.max(...(painter?.bodies ?? []).filter(({ bodyId }) => bodyId.startsWith(name)).flatMap((body) =>
      Array.from({ length: body.rows }, (_, row) => Array.from({ length: body.columns }, (__, column) => mpaOf(pixel(body, column, row)))).flat()))
    // The panel gives whole MPa, and a color is good to about a tenth.
    for (const { name, peak } of last()?.links ?? []) expect(Math.abs(hottest(name.toLowerCase()) - Number.parseInt(peak, 10))).toBeLessThan(0.7)
  })

  it.each([
    ['on a slope', REACHING, false, 'On a slope: no reading'],
    ['with the weight on the floor', { ...REACHING, boom: -10 }, true, 'Weight is down: no reading'],
  ] as const)('has no color and says why %s', (_, pose, level, words) => {
    const { painter, last } = driving()
    expect(painter?.update(partBodyPoses(digger, pose), level)).toBe(false)
    expect(last()).toMatchObject({ none: words, links: [], rams: [], caveat: ARM_STRESS_CAVEAT })
  })

  it('does not color an arm when the load body has no resolved geometry', () => {
    const source = digger.model
    if (!source || !('schema' in source) || source.schema !== 3) throw new Error('no digger bodies')
    const weight = source.bodies.find(({ id }) => id === 'weight')
    if (!weight?.features.length) throw new Error('no load features')
    const definition: PartTypeDefinition = { ...digger, model: { ...source,
      features: source.features.filter(({ id }) => !weight.features.includes(id)),
      bodies: source.bodies.map((body) => body.id === 'weight' ? { ...body, features: [] } : body),
    } }
    // Unlike modelOf(), place this edited definition through the real command.
    let model: ModelState = { modelId: 'stress', revision: 0 as ModelState['revision'], elements: {}, connections: [], settings: DEFAULT_SETTINGS }
    for (const command of [{ type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 } as const, { type: 'place_part', partId: 'digger', typeId: 'digger-type', partType: definition, levelId: 'L1', position: { x: 0, y: 0 }, mark: 'DIGGER-1' } as const]) {
      const result = withUpgradePolicy(() => true, () => executeCommand(model, command))
      if (!result.ok) throw new Error(result.error.message)
      model = result.model
    }
    const { painter, last } = driving(definition, model)
    for (const pose of [REACHING, { ...REACHING, boom: -10 }]) {
      const posed = partBodyPoses(definition, pose)
      expect(posed.find(({ id }) => id === 'weight')?.drawnBounds).toHaveLength(0)
      expect(painter?.update(posed, true)).toBe(false)
      expect(last()).toMatchObject({ none: 'Weight geometry is unavailable: no reading', links: [], rams: [], caveat: ARM_STRESS_CAVEAT })
    }
  })

  it('leaves alone what has no arm, or a bad one, or is not there', () => {
    const arm = digger.behaviors?.find(({ kind }) => kind === 'struct.arm')
    const rest = digger.behaviors?.filter((behavior) => behavior !== arm) ?? []
    expect(driving({ ...digger, behaviors: rest }).painter).toBeNull()
    expect(driving({ ...digger, behaviors: [...rest, { kind: 'struct.arm', house: 3 }] }).painter).toBeNull()
    expect(paintStress(jest.fn())(modelOf(digger), 'nobody')).toBeNull()
  })
})

test('the panel always has its caveat beneath the numbers, and lets go of the viewer', async () => {
  const setDrivePaint = jest.fn<undefined, [DrivePaint | null]>()
  const { unmount } = render(<WalkStressPanel viewer={{ setDrivePaint } as unknown as ModelViewer3D} />)
  await act(async () => { await import('../src/editor/walk/drive-stress') })
  expect(screen.queryByTestId('walk-stress')).toBeNull()
  const painter = setDrivePaint.mock.calls.at(-1)?.[0]?.(modelOf(digger), 'digger')
  const at = (pose: typeof REACHING) => act(() => { painter?.update(partBodyPoses(digger, pose), true) })
  at(REACHING)
  const panel = within(screen.getByTestId('walk-stress'))
  expect(panel.getAllByTestId('walk-stress-link').map((link) => link.textContent)).toEqual(['Boom76 MPaby the lift rams21% of yield', 'Stick79 MPaat the stick pin22% of yield'])
  expect(panel.getByTestId('walk-stress-caveat')).toHaveTextContent('Not a rating.')
  expect(panel.getByTestId('walk-stress-key')).toHaveTextContent('0 MPa306090 and over')
  at({ ...REACHING, boom: -10 })
  expect(panel.getByRole('status')).toHaveTextContent('Weight is down: no reading')
  expect(panel.queryAllByTestId('walk-stress-link')).toEqual([])
  expect(panel.getByTestId('walk-stress-caveat')).toHaveTextContent('Not a rating.')
  act(() => painter?.end())
  expect(screen.queryByTestId('walk-stress')).toBeNull()
  unmount()
  expect(setDrivePaint).toHaveBeenLastCalledWith(null)
})
