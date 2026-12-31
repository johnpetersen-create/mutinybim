import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ModelViewer3D, WalkMapFrame } from '@permitzip/bim-viewer-3d'
import { WalkMap } from '../src/editor/walk/WalkMap'

test('changing viewers clears the old plan and people before another frame arrives', () => {
  let publish = (_frame: WalkMapFrame) => undefined as void
  const stop = jest.fn()
  const first = { onWalkMap: (cb: typeof publish) => { publish = cb; return stop } } as unknown as ModelViewer3D
  const second = { onWalkMap: jest.fn() } as unknown as ModelViewer3D
  const { rerender } = render(<WalkMap viewer={first} />)
  const at = { x: 0, y: 0, z: 0 }
  act(() => publish({ at, plan: null, heading: 90, others: [{ at, floor: null, connection: 'other', name: 'Lee' }] }))
  expect(screen.getByRole('img')).toHaveAccessibleName(/Lee/)
  rerender(<WalkMap viewer={second} />)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('img')).toBeNull()
})

test('a zoom that fits the new floor offers Follow immediately and keeps following on tiny floors', () => {
  let publish = (_frame: WalkMapFrame) => undefined as void
  const viewer = { onWalkMap: (cb: typeof publish) => { publish = cb } } as unknown as ModelViewer3D
  render(<WalkMap viewer={viewer} />)
  const floor = (width: number, height: number) => {
    const plan = { name: 'Level', elevationMm: 0, bounds: { minX: 0, minY: 0, maxX: width, maxY: height }, floors: [], rooms: [], walls: [] }
    act(() => publish({ at: { x: 0, y: 0, z: 0 }, plan, heading: 0, others: [] }))
  }
  const position = () => screen.getByTestId('walk-map-you').getAttribute('transform')
  const centered = 'translate(0 0) rotate(0)'
  floor(80000, 60000)
  fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
  expect(position()).toBe(centered)
  expect(screen.getByRole('button', { name: 'Fit building' })).toBeEnabled()
  floor(12000, 9000)
  expect(position()).not.toBe(centered)
  expect(screen.getByRole('button', { name: 'Zoom out' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Follow my position' }))
  expect(position()).toBe(centered)
  floor(2000, 1000)
  expect(position()).toBe(centered)
  fireEvent.click(screen.getByRole('button', { name: 'Fit building' }))
  expect(position()).not.toBe(centered)
  fireEvent.click(screen.getByRole('button', { name: 'Follow my position' }))
  expect(position()).toBe(centered)
})

test('fitting a long floor keeps the walker clear of the floor caption and the north marker', () => {
  let publish = (_frame: WalkMapFrame) => undefined as void
  const viewer = { onWalkMap: (cb: typeof publish) => { publish = cb } } as unknown as ModelViewer3D
  render(<WalkMap viewer={viewer} />)
  const plan = {
    name: 'Ground floor', elevationMm: 0, bounds: { minX: 0, minY: 0, maxX: 6000, maxY: 90000 },
    floors: [], rooms: [], walls: [],
  }
  act(() => publish({ at: { x: 3000, y: 100, z: 0 }, plan, heading: 180, others: [] }))
  fireEvent.click(screen.getByRole('button', { name: 'Fit building' }))
  const marker = screen.getByTestId('walk-map-you').getAttribute('transform')
  const south = Number(marker?.match(/translate\(\S+ ([^)]+)\)/)?.[1])
  expect(south).toBeGreaterThan(80)
  const caption = screen.getByText(plan.name).parentElement
  expect(caption).not.toHaveClass('absolute')
  expect(screen.getByRole('img').nextElementSibling).toBe(caption)

  act(() => publish({ at: { x: 3000, y: 89900, z: 0 }, plan, heading: 0, others: [] }))
  const walker = screen.getByTestId('walk-map-you')
  const north = Number(walker.getAttribute('transform')?.match(/translate\(\S+ ([^)]+)\)/)?.[1])
  expect(north).toBeCloseTo(-south)
  const top = north - Number(walker.querySelector('circle')?.getAttribute('r'))
  const badge = screen.getByText('N').parentElement?.querySelector('circle[cy]')
  const cy = Number(badge?.getAttribute('cy'))
  const radius = Number(badge?.getAttribute('r'))
  expect(cy + radius).toBeLessThan(top)
  expect(cy - radius).toBeGreaterThanOrEqual(-120)
})
