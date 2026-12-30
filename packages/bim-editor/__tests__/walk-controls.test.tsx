import { act, fireEvent, render, screen } from '@testing-library/react'
import { DRIVE_KEYS, WALK_LETTERS } from '@permitzip/bim-kernel'
import { GAME_WALK_HELP, walkKeyOf } from '@permitzip/bim-viewer-3d/startup'
import { WalkControls } from '../src/editor/WalkControls'

const point = jest.fn()
beforeEach(() => { localStorage.clear(); point.mockClear() })

test('H puts the walk keys away and brings them back, and the choice is kept', () => {
  const shortcut = jest.fn()
  window.addEventListener('keydown', shortcut)
  const first = render(<WalkControls onPoint={point} flying={false} />)
  expect(screen.getByText('Crouch')).toBeInTheDocument()
  fireEvent.keyDown(document.body, { code: 'KeyH' })
  expect(screen.queryByText('Crouch')).toBeNull()
  // The editor's own H (a wall's height) must not fire as well.
  expect(shortcut).not.toHaveBeenCalled()
  first.unmount()
  render(<WalkControls onPoint={point} flying={false} />)
  expect(screen.queryByText('Crouch')).toBeNull()
  fireEvent.click(screen.getByTestId('walk-controls-toggle'))
  expect(screen.getByText('Crouch')).toBeInTheDocument()
  window.removeEventListener('keydown', shortcut)
})

test('a failed save still hides the keys until the next successful choice', () => {
  render(<WalkControls onPoint={point} flying={false} />)
  const save = jest.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
    throw new DOMException('Full', 'QuotaExceededError')
  })
  try {
    fireEvent.keyDown(document.body, { code: 'KeyH' })
    expect(screen.queryByText('Crouch')).toBeNull()
    fireEvent.click(screen.getByTestId('walk-controls-toggle'))
    expect(screen.getByText('Crouch')).toBeInTheDocument()
    expect(localStorage.getItem('mutiny.walk.controls-hidden')).toBe('0')
  } finally {
    save.mockRestore()
  }
})

test('an H typed into a field, or with a modifier, is left alone', () => {
  render(<><input aria-label="Name" /><WalkControls onPoint={point} flying /></>)
  act(() => { fireEvent.keyDown(screen.getByLabelText('Name'), { code: 'KeyH' }) })
  fireEvent.keyDown(document.body, { code: 'KeyH', metaKey: true })
  expect(screen.getByRole('status')).toHaveTextContent('Flying')
})

test('letters inside a custom search field neither hide the controls nor point', () => {
  render(<><div role="searchbox"><span>Search</span></div><WalkControls onPoint={point} flying /></>)
  const field = screen.getByText('Search')
  fireEvent.keyDown(field, { code: 'KeyH' })
  fireEvent.keyDown(field, { code: 'KeyP' })
  expect(screen.getByRole('status')).toBeInTheDocument()
  expect(point).not.toHaveBeenCalled()
})

test('P points at what is in view, with the keys shown or hidden, and never places a part', () => {
  const shortcut = jest.fn()
  window.addEventListener('keydown', shortcut)
  render(<><input aria-label="Name" /><WalkControls onPoint={point} flying={false} /></>)
  expect(screen.getByText('Point')).toBeInTheDocument()
  fireEvent.keyDown(document.body, { code: 'KeyP' })
  fireEvent.keyDown(document.body, { code: 'KeyP', repeat: true })
  fireEvent.keyDown(document.body, { code: 'KeyH' })
  fireEvent.keyDown(document.body, { code: 'KeyP' })
  expect(shortcut).not.toHaveBeenCalled()
  fireEvent.keyDown(screen.getByLabelText('Name'), { code: 'KeyP' })
  expect(point).toHaveBeenCalledTimes(2)
  window.removeEventListener('keydown', shortcut)
})

test('says which key to hold to look inside something', () => {
  render(<WalkControls onPoint={point} flying={false} />)
  expect(screen.getByText('Look inside')).toHaveTextContent('Hold 3 Look inside')
})

test('only the keys the open view allows are shown', () => {
  const { rerender } = render(<WalkControls onPoint={point} flying={false} abilities={{ climb: false, sprint: false }} />)
  expect(screen.getByText('Jump · Double-tap to fly')).toBeInTheDocument()
  expect(screen.queryByText('Sprint')).toBeNull()
  rerender(<WalkControls onPoint={point} flying={false} abilities={{ jump: false, fly: false, changeSpeed: false }} />)
  expect(screen.queryByText('Space')).toBeNull()
  expect(screen.queryByText('Speed')).toBeNull()
  expect(screen.getByText('Sprint')).toBeInTheDocument()
})

test('the flashlight key is shown only where the view lets someone carry one, and says if it is on', () => {
  const { rerender } = render(<WalkControls onPoint={point} flying={false} />)
  expect(screen.queryByText(/Flashlight/)).toBeNull()
  rerender(<WalkControls onPoint={point} flying={false} light="off" />)
  expect(screen.getByText('Flashlight off')).toHaveTextContent('1 Flashlight off')
  rerender(<WalkControls onPoint={point} flying={false} light="on" />)
  expect(screen.getByText('Flashlight on')).toBeInTheDocument()
})

test('the editor shows the shared walking keys and switches to the flight hints', () => {
  const controls = render(<WalkControls onPoint={point} flying={false} />)
  for (const key of [GAME_WALK_HELP.move, GAME_WALK_HELP.jump, GAME_WALK_HELP.sprint, GAME_WALK_HELP.crouch]) {
    expect(screen.getByText(key)).toBeInTheDocument()
  }
  expect(screen.getByText(`${GAME_WALK_HELP.look}, pointer or swipe`)).toBeInTheDocument()
  controls.rerender(<WalkControls onPoint={point} flying />)
  expect(screen.getByText('Use, when offered')).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent(GAME_WALK_HELP.flight)
  fireEvent.keyDown(document.body, { code: 'KeyH' })
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.keyDown(document.body, { code: 'KeyH' })
  expect(screen.getByRole('status')).toHaveTextContent(GAME_WALK_HELP.flight)
})

test('no key that works a driven part also walks, crouches, uses something or hides the keys', () => {
  render(<WalkControls onPoint={point} flying />)
  expect(DRIVE_KEYS.length).toBeGreaterThan(0)
  for (const key of DRIVE_KEYS) {
    expect(walkKeyOf(`Key${key}`)).toBeNull()
    fireEvent.keyDown(document.body, { code: `Key${key}` })
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(Object.values<string>(WALK_LETTERS)).not.toContain(key)
    expect(Object.values<string>(GAME_WALK_HELP)).not.toContain(key)
  }
})
