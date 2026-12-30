import { act, render, screen } from '@testing-library/react'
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
