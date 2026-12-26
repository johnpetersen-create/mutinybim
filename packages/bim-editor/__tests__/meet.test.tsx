import { toast } from 'sonner'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { MeetingAct, MeetingEvent, MeetingServerMessage } from '@permitzip/bim-sync/meetings'
import { TooltipProvider } from '../src/ui/tooltip'
import { WalkControls } from '../src/editor/WalkControls'
import { MeetButton } from '../src/editor/meet/MeetButton'
import MeetPanel from '../src/editor/meet/MeetPanel'
import type { MeetRoom, RoomState } from '../src/editor/meet/room'
import type { GuestInvite } from '../src/editor/meet/use-guest-link'
import { useMeet, type Meet, type MeetInput } from '../src/editor/meet/use-meet'

jest.mock('sonner', () => ({ toast: Object.assign(jest.fn(), { error: jest.fn() }) }))

/** The editor around the meeting: a model connection, and Walk a frame after it is asked for. */
function rig(first: Partial<MeetInput> = {}, invite: GuestInvite | null = null) {
  const sent: MeetingAct[] = []
  const calls: string[] = []
  const followEnds: Array<(why: 'moved' | 'lost' | 'over') => void> = []
  let hear: ((message: MeetingServerMessage) => void) | undefined
  let on = 0
  const session: NonNullable<MeetInput['session']> = {
    watchMeeting: (listen) => {
      hear = listen
      listen({ type: 'meeting_status', people: on })
      return () => { hear = undefined }
    },
    meet: (next) => { sent.push(next); return true },
    servesMeetings: () => true,
    shareWalk: () => { calls.push('share'); return () => { calls.push('unshare') } },
    followWalker: (id, ended) => { calls.push(`follow ${id}`); followEnds.push(ended); return () => { calls.push('stop') } },
    comeToWalker: (id, place) => { calls.push(`come ${id} at ${place}`) },
    hearWalker: () => null,
  }
  const input: MeetInput = {
    session, branch: null, online: true, denied: false, walking: false, joinOnOpen: false, onJoined: () => calls.push('joined'),
    goWalk: (place) => { calls.push(`walk at ${place}`) }, ...first,
  }
  function Editor(props: MeetInput) {
    const meet = useMeet(props)
    return (
      <TooltipProvider>
        <MeetButton meet={meet} panelOpen onTogglePanel={() => undefined} />
        {meet.room && <MeetPanel meet={meet} room={meet.room} {...(props.joinOnly ? {} : { link: () => 'https://bim.example/m/clinic?meet=1' })} invite={invite} onClose={() => undefined} />}
        {props.walking && <WalkControls flying={false} onPoint={() => {}} />}
      </TooltipProvider>
    )
  }
  let props = input
  const view = render(<Editor {...props} />)
  return {
    sent, calls, followEnds,
    set: (next: Partial<MeetInput>) => { props = { ...props, ...next }; view.rerender(<Editor {...props} />) },
    status: (people: number) => act(() => { on = people; hear?.({ type: 'meeting_status', people }) }),
    event: (event: MeetingEvent) => act(() => hear?.({ type: 'meeting', event })),
    connected: () => hear !== undefined,
  }
}

const people = (...names: string[]) => names.map((id) => ({ id, actorId: id, name: id, muted: true, talking: false, voice: `voice-${id}` }))
const state = (you: string, host: string, ...names: string[]): MeetingEvent => ({ kind: 'state', you, host, startedAt: 1, people: people(...names), canEnd: false })

const inviting = () => ({ link: null, busy: false, copied: false, byHand: null, copy: jest.fn(), endsSoon: false, keep: jest.fn(), end: jest.fn(), refresh: jest.fn() }) satisfies GuestInvite

async function inMeeting(you: string, host: string, ...names: string[]) {
  const r = rig()
  r.status(host === you ? 0 : 1)
  fireEvent.click(screen.getByTestId('meet'))
  await waitFor(() => expect(r.sent).toEqual([{ kind: 'join', start: true }]))
  r.event(state(you, host, ...names))
  r.status(names.length)
  r.set({ walking: true })
  return r
}

beforeEach(() => localStorage.clear())

test('everyone with the project open sees that a meeting is on, and joining puts them in Walk beside the host', async () => {
  const r = rig()
  expect(screen.getByTestId('meet')).toHaveTextContent(/^Meet$/)
  r.status(2)
  expect(screen.getByTestId('meet')).toHaveTextContent('Meeting · 2 · Join')
  fireEvent.click(screen.getByTestId('meet'))
  expect(r.calls).toEqual(['walk at 2'])
  await waitFor(() => expect(r.sent).toEqual([{ kind: 'join', start: true }]))
  r.event(state('blake', 'avery', 'avery', 'casey', 'blake'))
  expect(r.calls).toEqual(['walk at 2'])
  r.set({ walking: true })
  expect(r.calls).toEqual(['walk at 2', 'share', 'come avery at 2'])
  expect(screen.getByTestId('meet-people')).toHaveTextContent('avery · Host')
  expect(screen.queryByTestId('meet-gather')).toBeNull()
  expect(screen.queryByTestId('meet-end')).toBeNull()
})

test('the person who starts it is host and can bring everyone, mute, take someone out and end it', async () => {
  const r = await inMeeting('avery', 'avery', 'avery', 'blake')
  expect(r.calls).toEqual(['walk at 0', 'share'])
  r.event({ kind: 'person', person: { ...people('blake')[0]!, muted: false } })
  r.sent.length = 0
  fireEvent.click(screen.getByTestId('meet-gather'))
  fireEvent.click(screen.getByRole('button', { name: 'Mute blake' }))
  fireEvent.click(screen.getByRole('button', { name: 'Take blake out of the meeting' }))
  fireEvent.click(screen.getByTestId('meet-end'))
  expect(r.sent).toEqual([{ kind: 'gather' }, { kind: 'mute', id: 'blake' }, { kind: 'remove', id: 'blake' }, { kind: 'end' }])
})

test('follows someone until told to stop or until they move, and a call to gather ends following', async () => {
  const r = await inMeeting('blake', 'avery', 'avery', 'blake')
  r.calls.length = 0
  fireEvent.click(screen.getByRole('button', { name: /^Follow avery/ }))
  expect(r.calls).toEqual(['follow avery'])
  expect(screen.getByTestId('meet-panel')).toHaveTextContent('Seeing what avery sees')
  act(() => r.followEnds[0]?.('moved'))
  expect(screen.getByTestId('meet-panel')).not.toHaveTextContent('Seeing what avery sees')
  fireEvent.click(screen.getByRole('button', { name: /^Follow avery/ }))
  r.event({ kind: 'gather', to: 'avery' })
  expect(r.calls.slice(1)).toEqual(['follow avery', 'stop', 'come avery at 1'])
  expect(screen.getByTestId('meet-notice')).toHaveTextContent('avery brought everyone together')
})

test('H puts the panel away with the walk controls and the header still shows the meeting', async () => {
  const r = await inMeeting('blake', 'avery', 'avery', 'blake')
  expect(screen.getByTestId('meet-panel')).toBeInTheDocument()
  fireEvent.keyDown(document.body, { code: 'KeyH' })
  expect(screen.queryByTestId('meet-panel')).toBeNull()
  expect(screen.getByTestId('meet-in')).toHaveAccessibleName('Meeting, 2 people, your microphone is off')
  // Out of Walk there is nothing to keep clear of.
  r.set({ walking: false })
  expect(screen.getByTestId('meet-panel')).toBeInTheDocument()
  expect(r.sent).toHaveLength(1)
})

test('Enter opens chat only while walking, sends to everyone, and leaves keys typed there alone', async () => {
  const r = await inMeeting('blake', 'avery', 'avery', 'blake')
  r.set({ walking: false })
  fireEvent.keyDown(document.body, { code: 'Enter' })
  expect(screen.queryByTestId('meet-chat')).toBeNull()
  r.set({ walking: true })
  fireEvent.keyDown(document.body, { code: 'Enter' })
  const box = screen.getByLabelText('Message everyone in the meeting')
  fireEvent.keyDown(box, { code: 'KeyH' })
  fireEvent.keyDown(box, { code: 'KeyM' })
  expect(screen.getByTestId('meet-panel')).toBeInTheDocument()
  fireEvent.change(box, { target: { value: '  Look up  ' } })
  fireEvent.submit(box)
  expect(r.sent.at(-1)).toEqual({ kind: 'chat', text: 'Look up' })
  expect(box).toHaveValue('')
  r.event({ kind: 'chat', from: 'avery', text: 'I see it' })
  expect(within(screen.getByTestId('meet-chat')).getByText('avery').parentElement).toHaveTextContent('avery I see it')
  const outside = jest.fn()
  window.addEventListener('keydown', outside)
  fireEvent.keyDown(box, { key: 'Escape', code: 'Escape' })
  window.removeEventListener('keydown', outside)
  // Esc closes the chat, not the walk behind it.
  expect(outside).not.toHaveBeenCalled()
  expect(screen.queryByTestId('meet-chat')).toBeNull()
})

test('a link joins once, a dropped line comes back in, and another branch or an old server has no part in it', async () => {
  const r = rig({ joinOnOpen: true, online: false })
  expect(r.calls).toEqual([])
  r.set({ online: true })
  expect(r.calls).toEqual(['joined', 'walk at 0'])
  await waitFor(() => expect(r.sent).toHaveLength(1))
  r.event(state('blake', 'avery', 'avery', 'blake'))
  r.set({ online: false })
  expect(screen.getByTestId('meet-notice')).toHaveTextContent('Coming back')
  r.set({ online: true })
  await waitFor(() => expect(r.sent.at(-1)).toEqual({ kind: 'join', start: false }))
  expect(r.calls.filter((c) => c === 'joined')).toHaveLength(1)
  r.event(state('blake2', 'avery', 'avery', 'blake2'))
  r.set({ branch: 'option-b' })
  expect(r.sent.at(-1)).toEqual({ kind: 'leave' })
  expect(screen.queryByTestId('meet-panel')).toBeNull()
  r.set({ session: null })
  expect(screen.queryByTestId('meet')).toBeNull()
})

test('someone whose access is taken away is told so and is out, not left waiting for a line that never comes back', async () => {
  const r = await inMeeting('b', 'a', 'a', 'b')
  r.set({ online: false })
  expect(await screen.findByTestId('meet-notice')).toHaveTextContent('Coming back')
  r.set({ denied: true })
  await waitFor(() => expect(screen.queryByTestId('meet-panel')).toBeNull())
  expect(jest.mocked(toast)).toHaveBeenCalledWith('You no longer have access to this project.')
  expect(r.calls.at(-1)).toBe('unshare')
})

test('a guest joins the meeting as soon as one is on, is told why when there is no place, and gets one with a click', async () => {
  const r = rig({ joinOnly: true, joinOnOpen: true })
  expect(screen.queryByTestId('meet')).toBeNull()
  r.status(3)
  await waitFor(() => expect(r.sent).toEqual([{ kind: 'join', start: true }]))
  r.event({ kind: 'refused', act: 'join', message: 'All 6 places for guests are taken.' })
  expect(toast).toHaveBeenCalledWith('All 6 places for guests are taken.')
  fireEvent.click(screen.getByTestId('meet'))
  await waitFor(() => expect(r.sent).toHaveLength(2))
  r.event({ ...state('sam', 'avery', 'avery', 'sam'), people: people('avery', 'sam').map((p) => (p.id === 'sam' ? { ...p, guest: true } : p)) } as MeetingEvent)
  expect(screen.getByTestId('meet-people')).toHaveTextContent('sam (guest) (you)')
  // Their link is not theirs to pass on, and nothing here is the host's.
  expect(screen.queryByRole('button', { name: /Copy a link/ })).toBeNull()
  expect(screen.queryByTestId('meet-invite')).toBeNull()
  expect(screen.queryByTestId('meet-end')).toBeNull()
})

test('taking a guest out says the link lets nobody else in, and what to do about it', async () => {
  const invite = inviting()
  const r = rig({}, invite)
  fireEvent.click(screen.getByTestId('meet'))
  await waitFor(() => expect(r.sent).toHaveLength(1))
  r.event({ ...state('avery', 'avery', 'avery', 'sam'), people: people('avery', 'sam').map((p) => (p.id === 'sam' ? { ...p, guest: true } : p)) } as MeetingEvent)
  expect(screen.getByTestId('meet-invite')).toHaveTextContent(/walk, play and talk in this building for two hours, without an account.*hidden ones too, and the names shown on parts.*No drawings, notes or files/)
  fireEvent.click(screen.getByTestId('meet-invite-copy'))
  expect(invite.copy).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Take sam out of the meeting' }))
  expect(r.sent.at(-1)).toEqual({ kind: 'remove', id: 'sam' })
  expect(toast).toHaveBeenCalledWith('Removed. The link no longer lets anyone in. Copy a new one to invite more people.')
  expect(invite.refresh).toHaveBeenCalledTimes(1)
})

test('asks how people are heard in plain words, with everyone at full volume chosen first', () => {
  const chosen: boolean[] = []
  let now: RoomState = {
    you: 'blake', host: 'avery', startedAt: 1, people: people('avery', 'blake'), canEnd: false, muted: true, noVoice: null, direct: false,
    fading: false, chat: [], soundBlocked: false, failed: [], notice: null, passing: null,
  }
  const listeners = new Set<() => void>()
  const room = {
    subscribe: (listen: () => void) => { listeners.add(listen); return () => listeners.delete(listen) },
    snapshot: () => now,
    fadeVoices: (fading: boolean) => { chosen.push(fading); now = { ...now, fading }; for (const listen of listeners) listen() },
  } as unknown as MeetRoom
  const meet: Meet = { available: true, people: 2, joining: false, room, walking: true, canStart: true, turnedAway: null, following: null, join: jest.fn(), follow: jest.fn(), stopFollowing: jest.fn() }
  render(<TooltipProvider><MeetPanel meet={meet} room={room} link={() => ''} onClose={() => undefined} /></TooltipProvider>)
  const choice = screen.getByRole('radiogroup', { name: 'How you hear people' })
  const full = within(choice).getByRole('radio', { name: 'Everyone at full volume' })
  const fade = within(choice).getByRole('radio', { name: 'Voices fade with distance' })
  expect(full).toBeChecked()
  // Pressing the one that is on must not leave neither chosen.
  fireEvent.click(full)
  expect(full).toBeChecked()
  expect(screen.queryByText(/sound quieter/)).toBeNull()
  fireEvent.click(fade)
  expect(fade).toBeChecked()
  expect(screen.getByText(/sound quieter/)).toBeInTheDocument()
  fireEvent.click(full)
  expect(chosen).toEqual([false, true, false])
})

test('says how people are heard only where there is voice', async () => {
  await inMeeting('blake', 'avery', 'avery', 'blake')
  // This meeting has no voice key, so nobody is heard at all.
  expect(screen.getByTestId('meet-no-voice')).toBeInTheDocument()
  expect(screen.queryByRole('radiogroup', { name: 'How you hear people' })).toBeNull()
})
