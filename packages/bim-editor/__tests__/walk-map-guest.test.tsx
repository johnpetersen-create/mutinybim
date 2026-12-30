import { act, render, screen } from '@testing-library/react'
import type { ModelViewer3D, WalkMapFrame } from '@permitzip/bim-viewer-3d'
import { WalkMap } from '../src/editor/walk/WalkMap'

test('map pins use guest initials and keep the guest label in the accessible name', () => {
  let publish = (_frame: WalkMapFrame) => undefined as void
  const viewer = { onWalkMap: (cb: typeof publish) => { publish = cb } } as unknown as ModelViewer3D
  render(<WalkMap viewer={viewer} />)
  const at = { x: 0, y: 0, z: 0 }
  const others = ['Avery Lee (guest)', 'Jo (guest)', 'Avery Lee'].map((name, i) => ({
    name, at, floor: null, connection: String(i), guest: i < 2,
  }))
  act(() => publish({ at, plan: null, heading: 90, others }))
  expect(screen.getByRole('img')).toHaveAccessibleName(/Avery Lee \(guest\)/)
  const pins = screen.getAllByTestId('walk-map-peer')
  expect(pins.map(p => p.querySelector('text')?.textContent)).toEqual(['AL', 'J', 'AL'])
  expect(pins.map(p => Boolean(p.querySelector('circle[stroke-dasharray]')))).toEqual([true, true, false])
})
