import { act, render, screen } from '@testing-library/react'
import type { InsideWindow } from '@permitzip/bim-kernel'
import type { InsideView, ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { WalkInside } from '../src/editor/walk/WalkInside'

const layer = (name: string | null, does: string, from: number, to: number, studSpace = false) =>
  ({ elementId: 'w', name, materialId: 'm', color: null, function: does, fromMm: from, toMm: to, thicknessMm: to - from, hollow: studSpace, layer: true })
const WINDOW: InsideWindow = {
  at: { x: 0, y: 0, z: 1400 }, axis: { x: 0, y: 1, z: 0 }, radiusMm: 300, depthMm: 156, through: false,
  opened: [{ elementId: 'w', name: 'W-1', size: '6 3/4" thick', kind: 'wall', layersMissing: null }],
  steps: [layer('Gypsum', 'finish', 0, 15.875), layer('Batts', 'insulation', 15.875, 155.575, true), layer('Gypsum', 'finish', 155.575, 171.45)],
  under: { elementId: 'pipe', name: 'Cold water pipe', size: '1"', fromMm: 60, behind: false }, inside: ['pipe', 'studs'], members: ['studs'], unseen: [],
}

function watch(units: 'imperial' | 'metric' = 'imperial') {
  let say: (view: InsideView | null) => void = () => undefined
  const left = jest.fn()
  const viewer = { onWalkInside: (listen: typeof say) => { say = listen; return left } } as unknown as ModelViewer3D
  const page = render(<WalkInside viewer={viewer} units={units} />)
  return { ...page, left, say: (over: Partial<InsideWindow> | null, by: string | null = null) => act(() => say(over && { by, window: { ...WINDOW, ...over } })) }
}

test('names what is under the middle, what it is in and each layer with its thickness, until the window shuts', () => {
  const { say, left, unmount } = watch()
  expect(screen.queryByTestId('walk-inside')).toBeNull()
  say({})
  const label = screen.getByTestId('walk-inside')
  expect(label).toHaveTextContent('Cold water pipe1"In W-1, 6 3/4" thick')
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([expect.stringMatching(/^Gypsum.*5\/8"$/), expect.stringMatching(/^Batts.*5 1\/2"$/), expect.stringMatching(/^Gypsum.*5\/8"$/)])
  expect(label).not.toHaveTextContent('No framing')
  say({ under: { elementId: 'case', name: 'Casework', size: null, fromMm: 200, behind: true } })
  expect(label).toHaveTextContent('CaseworkBehind W-1, 6 3/4" thick')
  expect(label).not.toHaveTextContent('In W-1')
  say(null)
  expect(screen.queryByTestId('walk-inside')).toBeNull()
  unmount()
  expect(left).toHaveBeenCalled()
})

test('says what the model does not hold, never a guess', () => {
  const { say } = watch()
  say({ members: [], inside: [], under: null })
  expect(screen.getByTestId('walk-inside')).toHaveTextContent('No framing modeled here')
  say({ members: [], inside: [], under: null, steps: [], opened: [{ elementId: 'w', name: 'W-3', size: null, kind: 'wall', layersMissing: 'none' }] })
  expect(screen.getByTestId('walk-inside')).toHaveTextContent("This wall's layers aren't in the model")
  // Framing the model has and this view hides isn't framing nobody modeled.
  say({ unseen: ['studs'] })
  expect(screen.getByTestId('walk-inside')).toHaveTextContent('Framing here is hidden in this view')
  expect(screen.getByTestId('walk-inside')).not.toHaveTextContent('No framing')
})

test("says whose window it is when it isn't yours, in the project's units, and gives a layer without a name what it is for", () => {
  const { say } = watch('metric')
  say({ steps: [layer('Material', 'air_barrier', 0, 16)] }, 'Avery')
  const label = screen.getByTestId('walk-inside')
  expect(label).toHaveTextContent('Avery is looking at')
  expect(screen.getByRole('listitem')).toHaveTextContent(/Air barrier16 mm/)
})
