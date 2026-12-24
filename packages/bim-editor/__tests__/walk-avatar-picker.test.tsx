import { fireEvent, render, screen } from '@testing-library/react'
import { WalkAvatarPicker } from '../src/editor/orientation/WalkAvatarPicker'

beforeAll(() => {
  // Radix captures the pointer and scrolls to the chosen row; jsdom does neither.
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
  Element.prototype.scrollIntoView ??= () => {}
})
beforeEach(() => window.localStorage.clear())

function viewerWith(...names: string[]) {
  return { avatarChoices: jest.fn(() => names.map((name) => ({ id: `type-${name}`, name }))), wearAvatar: jest.fn() }
}
const open = () => fireEvent.keyDown(screen.getByRole('button', { name: 'Avatar' }), { key: 'Enter' })

it('wears a chosen avatar, shows it to the person, and wears it again on the next walk', async () => {
  const viewer = viewerWith('Dragon', 'Robot')
  const { unmount } = render(<WalkAvatarPicker viewer={viewer} />)
  expect(viewer.wearAvatar).toHaveBeenLastCalledWith(null)
  open()
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Dragon' }))
  expect(viewer.wearAvatar).toHaveBeenLastCalledWith('type-Dragon', 'You')
  expect(screen.getByRole('button', { name: 'Avatar' })).toHaveTextContent('Dragon')
  unmount()
  const next = viewerWith('Dragon')
  render(<WalkAvatarPicker viewer={next} />)
  expect(next.wearAvatar).toHaveBeenLastCalledWith('type-Dragon')
  open()
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Default person' }))
  expect(next.wearAvatar).toHaveBeenLastCalledWith(null, 'You')
  expect(window.localStorage).toHaveLength(0)
})

it('lists an avatar saved while the walk runs, and shows the default person where the model lacks the chosen one', async () => {
  window.localStorage.setItem('mutinybim:walk-avatar:v1', 'type-Dragon')
  const viewer = viewerWith()
  render(<WalkAvatarPicker viewer={viewer} />)
  expect(screen.getByRole('button', { name: 'Avatar' })).toHaveTextContent('Default person')
  viewer.avatarChoices.mockReturnValue([{ id: 'type-Dragon', name: 'Dragon' }])
  open()
  expect(await screen.findByRole('menuitemradio', { name: 'Dragon' })).toHaveAttribute('aria-checked', 'true')
})
