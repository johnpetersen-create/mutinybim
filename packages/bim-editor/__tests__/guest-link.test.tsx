import { act, fireEvent, render, screen } from '@testing-library/react'
import { toast } from 'sonner'
import type { EditorGuestLink } from '@permitzip/bim-editor-host'
import { InviteGuests, leftOutWords } from '../src/editor/meet/InviteGuests'
import { useGuestLink } from '../src/editor/meet/use-guest-link'

jest.mock('sonner', () => ({ toast: Object.assign(jest.fn(() => 7), { error: jest.fn(), dismiss: jest.fn() }) }))

const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const writeText = jest.fn()
const on: EditorGuestLink = { expires: Date.now() + 7_200_000, open: true, guests: 0, leftOut: { kinds: {}, fileParts: 0, pictures: 0, sounds: 0, lamps: 0 } }
const made = { ...on, url: 'https://bim.example/walk#key' }
const port = () => ({ status: jest.fn(async (): Promise<EditorGuestLink | null> => null), copy: jest.fn(async () => made), keep: jest.fn(async (): Promise<EditorGuestLink | null> => on), end: jest.fn(async () => undefined) })

function Panel({ link, branch = null, view = null }: { link: ReturnType<typeof port>; branch?: string | null; view?: string | null }) {
  const invite = useGuestLink(link, branch, view)
  return invite && <InviteGuests invite={invite} />
}
const copy = () => screen.getByTestId('meet-invite-copy')
const end = () => screen.queryByTestId('meet-invite-end')
const settled = () => act(async () => undefined)
const focus = () => act(async () => { window.dispatchEvent(new Event('focus')) })

beforeEach(() => {
  jest.clearAllMocks()
  writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})
afterAll(() => {
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

test('the link opens the branch and view the owner is in, and the panel says who is on it and what they miss', async () => {
  const link = port()
  link.copy.mockResolvedValue({ ...made, guests: 2, linkedModels: 1, direct: true, leftOut: { kinds: { 'acme.thing': 4 }, fileParts: 3, pictures: 2, sounds: 1, lamps: 0 } })
  render(<Panel link={link} branch="play-1" view="view-lobby" />)
  await settled()
  expect(screen.getByTestId('meet-invite')).toHaveTextContent(/for two hours, without an account/)
  await act(async () => { fireEvent.click(copy()) })
  expect(link.copy).toHaveBeenCalledWith('play-1', 'view-lobby')
  expect(writeText).toHaveBeenCalledWith(made.url)
  const panel = screen.getByTestId('meet-invite')
  expect(panel).toHaveTextContent('Link copied')
  expect(panel).toHaveTextContent('2 guests here.')
  expect(panel).toHaveTextContent("Guests don't hear 1 of the game's sounds, because it comes from a web address.")
  expect(panel).toHaveTextContent("see each other's internet address")
  expect(panel).toHaveTextContent("Guests don't see 3 parts that come from a file or 2 pictures on materials or 1 linked model or 4 items from add-ons that have no guest version.")
  await act(async () => { fireEvent.click(end()!) })
  expect(link.end).toHaveBeenCalledWith('play-1')
  expect(end()).toBeNull()
})

test('nothing is said about missing things when nothing is missing, and a closed link says so', async () => {
  expect(leftOutWords(on)).toBeNull()
  expect(leftOutWords({ ...on, leftOut: { ...on.leftOut, lamps: 1 } })).toBe('1 light shines for guests as a plain one, because the shape of its light is in a file.')
  expect(leftOutWords({ ...on, leftOut: { ...on.leftOut, lamps: 2 } })).toBe('2 lights shine for guests as plain ones, because the shape of their light is in a file.')
  const link = port()
  link.status.mockResolvedValue({ ...on, open: false, guests: 1 })
  render(<Panel link={link} />)
  await settled()
  expect(screen.getByTestId('meet-invite')).toHaveTextContent('This link no longer lets anyone in. 1 guest is still here.')
  expect(copy()).toHaveTextContent('Invite guests')
})

test('whoever makes the link is told before that every game can be played', async () => {
  render(<Panel link={port()} />)
  await settled()
  expect(screen.getByTestId('meet-invite')).toHaveTextContent('Guests can play every game in this model.')
})

test('an older answer never hides a new link or brings an ended one back, and a check asked for meanwhile runs once after', async () => {
  const link = port()
  const before = Promise.withResolvers<EditorGuestLink | null>()
  const making = Promise.withResolvers<typeof made>()
  link.status.mockReturnValueOnce(before.promise).mockResolvedValue(on)
  link.copy.mockReturnValue(making.promise)
  render(<Panel link={link} />)
  await act(async () => { fireEvent.click(copy()) })
  await focus()
  await focus()
  expect(link.status).toHaveBeenCalledTimes(1)
  await act(async () => { making.resolve(made) })
  await act(async () => { before.resolve(null) })
  expect(end()).toBeEnabled()
  expect(link.status).toHaveBeenCalledTimes(2)
  const late = Promise.withResolvers<EditorGuestLink | null>()
  link.status.mockReturnValueOnce(late.promise)
  await focus()
  await act(async () => { fireEvent.click(end()!) })
  await act(async () => { late.resolve(on) })
  expect(end()).toBeNull()
})

test('another project or branch starts over, and a link still being made for the last one is never copied', async () => {
  const [first, second] = [port(), port()]
  const making = Promise.withResolvers<typeof made>()
  first.copy.mockReturnValue(making.promise)
  const view = render(<Panel link={first} />)
  await settled()
  await act(async () => { fireEvent.click(copy()) })
  view.rerender(<Panel link={second} />)
  expect(copy()).toBeEnabled()
  await act(async () => { making.resolve(made) })
  expect(writeText).not.toHaveBeenCalled()
  expect(end()).toBeNull()
})

test('an address the browser would not copy is shown to copy by hand', async () => {
  writeText.mockRejectedValue(new Error('no'))
  const link = port()
  render(<Panel link={link} />)
  await settled()
  await act(async () => { fireEvent.click(copy()) })
  expect(screen.getByLabelText('Guest link')).toHaveValue(made.url)
  expect(copy()).toHaveTextContent('Copy guest link')
})

test('before a link ends the host is told, wherever they are, and one click keeps the same link and everyone on it', async () => {
  jest.useFakeTimers({ now: 0 })
  try {
    const link = port()
    link.status.mockResolvedValue({ ...on, expires: 2 * 60 * 60_000, guests: 3 })
    link.keep.mockResolvedValue({ ...on, expires: 4 * 60 * 60_000, guests: 3 })
    render(<Panel link={link} branch="play-1" />)
    await settled()
    await act(async () => { jest.advanceTimersByTime(109 * 60_000) })
    expect(screen.queryByTestId('meet-invite-keep')).toBeNull()
    expect(toast).not.toHaveBeenCalled()
    await act(async () => { jest.advanceTimersByTime(60_000) })
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/ends at .* every guest leaves/), expect.objectContaining({ duration: Infinity }))
    await act(async () => { fireEvent.click(screen.getByTestId('meet-invite-keep')) })
    expect(link.keep).toHaveBeenCalledWith('play-1')
    expect(link.copy).not.toHaveBeenCalled()
    expect(screen.queryByTestId('meet-invite-keep')).toBeNull()
    expect(toast.dismiss).toHaveBeenCalledWith(7)
    expect(end()).toBeEnabled()
    await act(async () => { jest.advanceTimersByTime(30 * 60_000) })
    expect(end()).toBeEnabled()
  } finally {
    jest.useRealTimers()
  }
})
