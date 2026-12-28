import { act, fireEvent, render, screen } from '@testing-library/react'
import { PLAIN_PERSON } from '@permitzip/bim-viewer-3d'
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

it('shows whoever chose nobody who they are, as soon as it is known, and leaves them free to be somebody else', async () => {
  let given: string | null = null
  const heard = new Set<() => void>()
  const viewer = {
    avatarChoices: () => [...(given ? [{ id: '', name: 'Plain person' }] : []), { id: 'people.ann', name: 'Woman in work clothes' }],
    wearAvatar: jest.fn(), avatarNow: () => given, avatarPlainHere: () => given !== null, onAvatarsChange: (tell: () => void) => { heard.add(tell); return () => { heard.delete(tell) } },
  }
  const { unmount } = render(<WalkAvatarPicker viewer={viewer} />)
  const button = () => screen.getByRole('button', { name: 'Avatar' })
  expect(button()).toHaveTextContent('Default person')
  given = 'people.ann'
  act(() => heard.forEach((tell) => tell()))
  expect(button()).toHaveTextContent('Woman in work clothes')
  open()
  expect(await screen.findByRole('menuitemradio', { name: 'Default: Woman in work clothes' })).toHaveAttribute('aria-checked', 'true')
  // This computer can't draw them, and says so.
  expect(screen.getByText(/you see the plain person/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Plain person' }))
  expect(viewer.wearAvatar).toHaveBeenLastCalledWith('', 'You')
  expect(button()).toHaveTextContent('Plain person')
  unmount()
  expect(heard.size).toBe(0)
  render(<WalkAvatarPicker viewer={viewer} />)
  expect(viewer.wearAvatar).toHaveBeenLastCalledWith('')
})

it("never takes a model's own avatar for the plain person or the default, whatever its id", async () => {
  // Saved before anyone could choose the plain person.
  window.localStorage.setItem('mutinybim:walk-avatar:v1', 'plain-person')
  const viewer = { avatarChoices: () => [{ id: PLAIN_PERSON, name: 'Plain person' }, { id: 'plain-person', name: 'Somebody in grey' }, { id: 'default', name: 'Somebody in red' }], wearAvatar: jest.fn(), avatarNow: () => null }
  const { unmount } = render(<WalkAvatarPicker viewer={viewer} />)
  expect(viewer.wearAvatar).toHaveBeenLastCalledWith('plain-person')
  const names = { 'Plain person': PLAIN_PERSON, 'Somebody in red': 'default', 'Somebody in grey': 'plain-person', 'Default person': null }
  for (const [name, id] of Object.entries(names)) {
    open()
    fireEvent.click(await screen.findByRole('menuitemradio', { name }))
    expect(viewer.wearAvatar).toHaveBeenLastCalledWith(id, 'You')
    expect(screen.getByRole('button', { name: 'Avatar' })).toHaveTextContent(name)
  }
  open()
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Plain person' }))
  unmount()
  render(<WalkAvatarPicker viewer={viewer} />)
  expect(viewer.wearAvatar).toHaveBeenLastCalledWith(PLAIN_PERSON)
  expect(screen.getByRole('button', { name: 'Avatar' })).toHaveTextContent('Plain person')
})
