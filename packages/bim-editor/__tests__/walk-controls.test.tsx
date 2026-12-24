import { act, fireEvent, render, screen } from '@testing-library/react'
import { GAME_WALK_HELP } from '@permitzip/bim-viewer-3d/startup'
import { WalkControls } from '../src/editor/WalkControls'

beforeEach(() => localStorage.clear())

test('H puts the walk keys away and brings them back, and the choice is kept', () => {
  const shortcut = jest.fn()
  window.addEventListener('keydown', shortcut)
  const first = render(<WalkControls flying={false} />)
  expect(screen.getByText('Crouch')).toBeInTheDocument()
  fireEvent.keyDown(document.body, { code: 'KeyH' })
  expect(screen.queryByText('Crouch')).toBeNull()
  // The editor's own H (a wall's height) must not fire as well.
  expect(shortcut).not.toHaveBeenCalled()
  first.unmount()
  render(<WalkControls flying={false} />)
  expect(screen.queryByText('Crouch')).toBeNull()
  fireEvent.click(screen.getByTestId('walk-controls-toggle'))
  expect(screen.getByText('Crouch')).toBeInTheDocument()
  window.removeEventListener('keydown', shortcut)
})

test('an H typed into a field, or with a modifier, is left alone', () => {
  render(<><input aria-label="Name" /><WalkControls flying /></>)
  act(() => { fireEvent.keyDown(screen.getByLabelText('Name'), { code: 'KeyH' }) })
  fireEvent.keyDown(document.body, { code: 'KeyH', metaKey: true })
  expect(screen.getByRole('status')).toHaveTextContent('Flying')
})

test('the editor shows the shared walking keys and switches to the flight hints', () => {
  const controls = render(<WalkControls flying={false} />)
  for (const key of [GAME_WALK_HELP.move, GAME_WALK_HELP.jump, GAME_WALK_HELP.sprint, GAME_WALK_HELP.crouch]) {
    expect(screen.getByText(key)).toBeInTheDocument()
  }
  controls.rerender(<WalkControls flying />)
  expect(screen.getByRole('status')).toHaveTextContent(GAME_WALK_HELP.flight)
  fireEvent.keyDown(document.body, { code: 'KeyH' })
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.keyDown(document.body, { code: 'KeyH' })
  expect(screen.getByRole('status')).toHaveTextContent(GAME_WALK_HELP.flight)
})
