import { useCallback, useState } from 'react'
import type { EditorApprovalsPort, EditorHost, EditorWaitingApproval } from '@permitzip/bim-editor-host'
import { toast } from 'sonner'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { MeetingAct, MeetingEvent, MeetingServerMessage } from '@permitzip/bim-sync/meetings'
import { EditorHostProvider } from '../src/host/context'
import { TooltipProvider } from '../src/ui/tooltip'
import { WalkControls } from '../src/editor/WalkControls'
import { MeetButton } from '../src/editor/meet/MeetButton'
import MeetPanel from '../src/editor/meet/MeetPanel'
import { MeetRoom, type RoomState } from '../src/editor/meet/room'
import type { GuestInvite } from '../src/editor/meet/use-guest-link'
import { useMeet, type Meet, type MeetInput } from '../src/editor/meet/use-meet'

jest.mock('sonner', () => ({ toast: Object.assign(jest.fn(), { error: jest.fn() }) }))

/** The editor around the meeting: a model connection, and Walk a frame after it is asked for. */
function rig(first: Partial<MeetInput> = {}, { mayAsk = true, invite = null, approvals, assistantConnected, connectAgentHref = '/connect', modelId = 'clinic~roof' }: { readonly modelId?: string; readonly mayAsk?: boolean; readonly invite?: GuestInvite | null; readonly approvals?: EditorApprovalsPort; readonly assistantConnected?: () => Promise<boolean>; readonly connectAgentHref?: string | null } = {}) {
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
  const asker: NonNullable<MeetInput['asker']> = {
    mayAsk: () => mayAsk,
    askPlace: () => ({ at: { x: 1000, y: 2000, z: 0 }, facing: ['wall-1'] }),
    askExample: (place) => (place ? 'Put a door in this wall' : 'Add a level on top'),
    showProposed: async (changes) => { calls.push(`shown ${changes.map((c) => c.id).join()}`); return Object.fromEntries(changes.map((c) => [c.id, { things: (c.drawn?.elements.length ?? 0) + (c.drawn?.removed.length ?? 0), all: true }])) },
  }
  const input: MeetInput = {
    session, asker, branch: null, online: true, denied: false, walking: false, joinOnOpen: false, onJoined: () => calls.push('joined'), onChange: () => calls.push('look'),
    goWalk: (place) => { calls.push(`walk at ${place}`) }, ...first,
  }
  function Editor(props: MeetInput) {
    const meet = useMeet(props)
    const [open, setOpen] = useState(true)
    const openPanel = useCallback(() => setOpen(true), [])
    return (
      <EditorHostProvider host={{ data: { ...(approvals ? { approvals } : {}), ...(assistantConnected ? { assistantConnected } : {}) }, shell: { connectAgentHref } } as EditorHost}><TooltipProvider>
        <MeetButton meet={meet} panelOpen={open} onTogglePanel={() => setOpen(!open)} />
        {meet.room && <MeetPanel meet={meet} room={meet.room} {...(props.joinOnly ? {} : { link: () => 'https://bim.example/m/clinic?meet=1', assistant: { projectId: 'local', modelId } })} invite={invite} open={open} onOpen={openPanel} onClose={() => setOpen(false)} />}
        {props.walking && <WalkControls flying={false} onPoint={() => {}} />}
      </TooltipProvider></EditorHostProvider>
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
  return joined(rig(), you, host, ...names)
}

async function joined(r: ReturnType<typeof rig>, you: string, host: string, ...names: string[]) {
  r.status(host === you ? 0 : 1)
  fireEvent.click(screen.getByTestId('meet'))
  await waitFor(() => expect(r.sent).toEqual([{ kind: 'join', start: true }]))
  r.event(state(you, host, ...names))
  r.status(names.length)
  r.set({ walking: true })
  return r
}

beforeEach(() => localStorage.clear())

const hidePanel = () => fireEvent.click(screen.getByLabelText('Hide this panel. You stay in the meeting'))

test('M inside a custom textbox does not toggle the microphone', async () => {
  const mic = jest.spyOn(MeetRoom.prototype, 'toggleMic').mockResolvedValue()
  try {
    await inMeeting('blake', 'avery', 'avery', 'blake')
    render(<div role="textbox"><span>Notes</span></div>)
    fireEvent.keyDown(screen.getByText('Notes'), { code: 'KeyM' })
    expect(mic).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { code: 'KeyM' })
    expect(mic).toHaveBeenCalledTimes(1)
  } finally {
    mic.mockRestore()
  }
})

test('with the panel closed, M still turns the microphone on and off, and Enter opens the chat', async () => {
  const mic = jest.spyOn(MeetRoom.prototype, 'toggleMic').mockResolvedValue()
  try {
    const r = await inMeeting('blake', 'avery', 'avery', 'blake')
    hidePanel()
    expect(screen.queryByTestId('meet-panel')).toBeNull()
    fireEvent.keyDown(document.body, { code: 'KeyM' })
    expect(mic).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('meet-panel')).toBeNull()
    // H puts away what Enter and / would open. The microphone key is about nothing on screen.
    fireEvent.keyDown(document.body, { code: 'KeyH' })
    fireEvent.keyDown(document.body, { code: 'Enter' })
    fireEvent.keyDown(document.body, { key: '/', code: 'Slash' })
    fireEvent.keyDown(document.body, { code: 'KeyM' })
    expect(mic).toHaveBeenCalledTimes(2)
    fireEvent.keyDown(document.body, { code: 'KeyH' })
    expect(screen.queryByTestId('meet-panel')).toBeNull()
    fireEvent.keyDown(document.body, { code: 'Enter' })
    await waitFor(() => expect(screen.getByLabelText('Message everyone in the meeting')).toHaveFocus())
    hidePanel()
    // Outside a walk the letters are the editor's.
    r.set({ walking: false })
    fireEvent.keyDown(document.body, { code: 'KeyM' })
    expect(mic).toHaveBeenCalledTimes(2)
  } finally {
    mic.mockRestore()
  }
})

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

test('Enter on a disclosure, custom button or nested icon leaves meeting chat closed', async () => {
  await inMeeting('blake', 'avery', 'avery', 'blake')
  hidePanel()
  const controls = render(<><details><summary>Options</summary></details><div role="button" tabIndex={0}>Action</div><button><svg data-testid="icon" /></button></>)
  for (const target of [controls.getByText('Options'), controls.getByText('Action'), controls.getByTestId('icon')]) {
    expect(fireEvent.keyDown(target, { code: 'Enter' })).toBe(true)
    expect(screen.queryByTestId('meet-panel')).toBeNull()
  }
  fireEvent.keyDown(document.body, { code: 'Enter' })
  expect(screen.getByLabelText('Message everyone in the meeting')).toBeInTheDocument()
})

test.each(['menuitemcheckbox', 'menuitemradio', 'treeitem', 'combobox', 'option'])('Enter reaches a focused %s before meeting chat', async (role) => {
  await inMeeting('blake', 'avery', 'avery', 'blake')
  hidePanel()
  const choose = jest.fn()
  render(<div role={role} tabIndex={0} onKeyDown={choose}><span>Choice</span></div>)
  expect(fireEvent.keyDown(screen.getByText('Choice'), { code: 'Enter', key: 'Enter' })).toBe(true)
  expect(choose).toHaveBeenCalledTimes(1)
  expect(screen.queryByTestId('meet-panel')).toBeNull()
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
  const r = rig({ joinOnly: true, joinOnOpen: true, asker: null })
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
  // Nor do they have an assistant here.
  r.set({ walking: true })
  expect(screen.queryByText('Ask your assistant')).toBeNull()
  fireEvent.keyDown(document.body, { key: '/', code: 'Slash' })
  expect(screen.queryByTestId('meet-ask')).toBeNull()
})

test('taking a guest out says the link lets nobody else in, and what to do about it', async () => {
  const invite = inviting()
  const r = rig({}, { invite })
  fireEvent.click(screen.getByTestId('meet'))
  await waitFor(() => expect(r.sent).toHaveLength(1))
  r.event({ ...state('avery', 'avery', 'avery', 'sam'), people: people('avery', 'sam').map((p) => (p.id === 'sam' ? { ...p, guest: true } : p)) } as MeetingEvent)
  expect(screen.getByTestId('meet-invite')).toHaveTextContent(/walk, play and talk in this building for two hours, without an account.*a copy of what the 3D view they start in shows, and what the view of each game shows, with the names shown on parts.*every game.*No drawings, notes or files.*may keep/)
  fireEvent.click(screen.getByTestId('meet-invite-copy'))
  expect(invite.copy).toHaveBeenCalledTimes(1)
  // A guest can type the same name as a member. Host actions must distinguish them.
  r.event({ kind: 'person', person: { ...people('member')[0]!, name: 'sam', muted: false } })
  r.event({ kind: 'person', person: { ...people('sam')[0]!, guest: true, muted: false } })
  expect(screen.getByRole('button', { name: 'Mute sam' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Mute sam (guest)' })).toBeInTheDocument()
  r.set({ walking: true })
  fireEvent.click(screen.getByRole('button', { name: /^Follow sam \(guest\)/ }))
  expect(r.calls.at(-1)).toBe('follow sam')
  fireEvent.click(screen.getByRole('button', { name: 'Stop following sam (guest)' }))
  fireEvent.click(screen.getByRole('button', { name: 'Take sam (guest) out of the meeting' }))
  expect(r.sent.at(-1)).toEqual({ kind: 'remove', id: 'sam' })
  expect(toast).toHaveBeenCalledWith('Removed. The link no longer lets anyone in. Copy a new one to invite more people.')
  expect(invite.refresh).toHaveBeenCalledTimes(1)
})

function voicePanel(initial: Partial<RoomState> = {}) {
  const retry = jest.fn()
  const chosen: boolean[] = []
  let now: RoomState = {
    you: 'blake', host: 'avery', startedAt: 1, people: people('avery', 'blake'), canEnd: false, muted: true, noVoice: null, direct: false,
    fading: false, chat: [], asks: [], unheard: null, changes: [], soundBlocked: false, failed: [], voiceHint: null, retrying: false, notice: null, passing: null, ...initial,
  }
  const listeners = new Set<() => void>()
  const room = {
    subscribe: (listen: () => void) => { listeners.add(listen); return () => listeners.delete(listen) },
    snapshot: () => now, retry,
    fadeVoices: (fading: boolean) => { chosen.push(fading); now = { ...now, fading }; for (const listen of listeners) listen() },
  } as unknown as MeetRoom
  const meet: Meet = { available: true, people: 2, joining: false, room, walking: true, canStart: true, turnedAway: null, following: null, join: jest.fn(), follow: jest.fn(), stopFollowing: jest.fn(), askFrom: null, shown: {} }
  render(<TooltipProvider><MeetPanel meet={meet} room={room} link={() => ''} open onOpen={() => undefined} onClose={() => undefined} /></TooltipProvider>)
  return { chosen, retry, update: (state: Partial<RoomState>) => act(() => {
    now = { ...now, ...state }
    for (const listen of listeners) listen()
  }) }
}

test('shows the voice hint, accepts one retry and clears the action when the peer recovers', () => {
  const { retry, update } = voicePanel({ failed: ['avery'], voiceHint: 'Check your network.' })
  expect(screen.getByText('Check your network.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Retry voice' }))
  expect(retry).toHaveBeenCalledTimes(1)
  update({ retrying: true })
  expect(screen.getByRole('button', { name: 'Checking voice…' })).toBeDisabled()
  update({ retrying: false, failed: [], voiceHint: null })
  expect(screen.queryByRole('button', { name: 'Retry voice' })).toBeNull()
  expect(screen.queryByText('Check your network.')).toBeNull()
})

test('asks how people are heard in plain words, with everyone at full volume chosen first', () => {
  const { chosen } = voicePanel()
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

describe('asking your own assistant for a change', () => {
  const asks = (...list: Extract<MeetingEvent, { kind: 'asks' }>['asks']): MeetingEvent => ({ kind: 'asks', asks: list })
  /** The part of the panel that shows requests loads with the first one. */
  async function withAsks(...who: Parameters<typeof inMeeting>) {
    const r = await inMeeting(...who)
    r.event(asks({ id: 'first', from: who[1], state: 'working' }))
    await screen.findByTestId('meet-asks')
    r.event(asks())
    return r
  }

  test('/ asks from where they stand, says who hears it, and gives the keys back to the walk', async () => {
    const r = await inMeeting('a', 'a', 'a', 'b')
    fireEvent.keyDown(window, { key: '/', code: 'Slash' })
    const box = await screen.findByLabelText('Ask your assistant for a change')
    expect(box).toHaveAttribute('placeholder', 'Put a door in this wall')
    expect(screen.getByTestId('meet-ask')).toHaveTextContent('Everyone signed in here sees what you ask. Main stays as it is.')
    fireEvent.change(box, { target: { value: '  put a door here ' } })
    fireEvent.submit(screen.getByTestId('meet-ask'))
    expect(r.sent.at(-1)).toEqual({ kind: 'ask', text: 'put a door here', place: { at: { x: 1000, y: 2000, z: 0 }, facing: ['wall-1'] } })
    expect(screen.queryByTestId('meet-ask')).toBeNull()
  })

  test('shows how each request is going, as text, and only its person can take it back', async () => {
    const r = await withAsks('a', 'a', 'a', 'b')
    r.event(asks({ id: '1', from: 'a', state: 'working', text: '<img src=x>' }, { id: '2', from: 'b', state: 'ready', text: 'a slide', change: 'Add a slide' }))
    const list = screen.getByTestId('meet-asks')
    expect(list).toHaveTextContent('Your assistant is working on it.“<img src=x>”')
    expect(list.querySelector('img')).toBeNull()
    expect(list).toHaveTextContent('b has a change to approve: Add a slide.')
    expect(within(list).getAllByRole('button')).toHaveLength(1)
    fireEvent.click(screen.getByLabelText('Take this request back'))
    expect(r.sent.at(-1)).toEqual({ kind: 'withdraw' })
    r.event(asks({ id: '2', from: 'b', state: 'working', text: 'a slide' }))
    expect(screen.getByTestId('meet-asks')).toHaveTextContent("b's assistant is working on a change.")
    r.event(asks())
    expect(screen.queryByTestId('meet-asks')).toBeNull()
  })

  test('says when no assistant is listening, with the words that start one', async () => {
    const r = await withAsks('a', 'a', 'a')
    const writeText = jest.fn(() => Promise.resolve())
    Object.assign(navigator, { clipboard: { writeText } })
    jest.useFakeTimers()
    try {
      r.event(asks({ id: '1', from: 'a', state: 'waiting', text: 'a door' }))
      act(() => { jest.advanceTimersByTime(19_000) })
      expect(screen.getByTestId('meet-asks')).toHaveTextContent('Waiting for your assistant…')
      act(() => { jest.advanceTimersByTime(2000) })
      expect(screen.getByTestId('meet-asks')).toHaveTextContent("Your assistant isn't listening.")
      fireEvent.click(screen.getByText('Copy a message that starts it'))
      expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/model_id "clinic~roof" and wait_for_requests: true[\s\S]*only after I approve/))
      r.event(asks({ id: '1', from: 'a', state: 'working', text: 'a door' }))
      expect(screen.getByTestId('meet-asks')).toHaveTextContent('Your assistant is working on it.')
    } finally {
      jest.useRealTimers()
    }
  })

  test('/ opens a closed panel to ask in, and what was being asked goes when the panel does', async () => {
    await inMeeting('a', 'a', 'a')
    hidePanel()
    fireEvent.keyDown(document.body, { key: '/', code: 'Slash' })
    await waitFor(() => expect(screen.getByLabelText('Ask your assistant for a change')).toHaveFocus())
    hidePanel()
    fireEvent.click(screen.getByTestId('meet-in'))
    expect(screen.getByTestId('meet-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('meet-ask')).toBeNull()
  })

  test('the time an assistant has belongs to the request, not to the panel', async () => {
    const r = await withAsks('a', 'a', 'a')
    const waiting = (id: string) => r.event(asks({ id, from: 'a', state: 'waiting', text: 'a door' }))
    const pass = (ms: number) => act(() => { jest.advanceTimersByTime(ms) })
    const alone = "Your assistant isn't listening."
    jest.useFakeTimers()
    try {
      waiting('1')
      pass(19_000)
      hidePanel()
      pass(500)
      fireEvent.click(screen.getByTestId('meet-in'))
      expect(screen.getByTestId('meet-asks')).toHaveTextContent('Waiting for your assistant…')
      pass(600)
      expect(screen.getByTestId('meet-asks')).toHaveTextContent(alone)
      hidePanel()
      fireEvent.click(screen.getByTestId('meet-in'))
      expect(screen.getByTestId('meet-asks')).toHaveTextContent(alone)
      // A new request has 20 seconds of its own.
      waiting('2')
      expect(screen.getByTestId('meet-asks')).toHaveTextContent('Waiting for your assistant…')
      pass(19_000)
      waiting('3')
      pass(19_000)
      expect(screen.getByTestId('meet-asks')).toHaveTextContent('Waiting for your assistant…')
      r.event(asks({ id: '3', from: 'a', state: 'working', text: 'a door' }))
      pass(60_000)
      expect(screen.getByTestId('meet-asks')).toHaveTextContent('Your assistant is working on it.')
      waiting('4')
      pass(19_000)
      // The same list again, for somebody else's news, gives it no more time.
      waiting('4')
      pass(1500)
      expect(screen.getByTestId('meet-asks')).toHaveTextContent(alone)
    } finally {
      jest.useRealTimers()
    }
  })

  test("isn't offered to someone who can only look", async () => {
    const r = rig({}, { mayAsk: false })
    fireEvent.click(screen.getByTestId('meet'))
    await waitFor(() => expect(r.sent).toHaveLength(1))
    r.event(state('a', 'a', 'a'))
    r.set({ walking: true })
    fireEvent.keyDown(window, { key: '/', code: 'Slash' })
    expect(screen.queryByText('Ask your assistant')).toBeNull()
    expect(screen.queryByTestId('meet-ask')).toBeNull()
    hidePanel()
    fireEvent.keyDown(window, { key: '/', code: 'Slash' })
    expect(screen.queryByTestId('meet-panel')).toBeNull()
  })

  test('shows a ready change in the building, says what it does, and takes it away with its request', async () => {
    const r = await inMeeting('a', 'a', 'a', 'b')
    r.event(asks({ id: 'ask-1', from: 'b', state: 'ready', text: 'a door here', change: 'Add a door' }))
    r.event({ kind: 'ask_change', id: 'ask-1', count: 2, drawn: { elements: [], removed: ['wall-9'] } })
    expect(await screen.findByTestId('meet-change')).toHaveTextContent('1 thing changes. See-through green is new, red goes away.')
    expect(r.calls).toEqual(expect.arrayContaining(['shown ask-1', 'look']))
    // Worked out again: the person isn't called to look a second time.
    r.event({ kind: 'ask_change', id: 'ask-1', count: 0, drawn: null })
    await waitFor(() => expect(screen.getByTestId('meet-change')).toHaveTextContent("It can't be shown on the building as it is now."))
    r.event({ kind: 'ask_change', id: 'ask-1', count: 1, drawn: { elements: [], removed: [] } })
    await waitFor(() => expect(screen.getByTestId('meet-change')).toHaveTextContent('1 record changes, nothing to see in the building.'))
    r.event({ kind: 'ask_change', id: 'ask-1', count: 2340, drawn: null })
    await waitFor(() => expect(screen.getByTestId('meet-change')).toHaveTextContent('2340 things change. Too much to show here.'))
    expect(r.calls.filter((call) => call === 'look')).toHaveLength(1)
    r.event(asks())
    await waitFor(() => expect(screen.queryByTestId('meet-change')).toBeNull())
    expect(r.calls.at(-1)).toBe('shown ')
  })

  describe('for someone who never heard of it', () => {
    const LINE = 'Say what to build here. Your own AI makes it, and everyone signed in sees it. You can undo it.'
    const mine = (state: 'waiting' | 'working', id = '1') => asks({ id, from: 'a', state, text: 'a door' })
    const connect = () => screen.queryByRole('link', { name: 'Connect your AI' })

    test('says what asking is until an assistant of theirs has taken up a request', async () => {
      const r = await joined(rig({}, { assistantConnected: async () => true }), 'a', 'a', 'a', 'b')
      expect(await screen.findByTestId('meet-ask-help')).toHaveTextContent(LINE)
      await waitFor(() => expect(connect()).toBeNull())
      // Somebody else's request is no use of theirs, and their own isn't until it is heard.
      r.event(asks({ id: '9', from: 'b', state: 'working', text: 'a slide' }))
      expect(screen.getByTestId('meet-ask-help')).toBeVisible()
      r.event(mine('waiting'))
      expect(screen.queryByTestId('meet-ask-help')).toBeNull()
      r.event(asks())
      expect(screen.getByTestId('meet-ask-help')).toBeVisible()
      r.event(mine('working'))
      r.event(asks())
      expect(screen.queryByTestId('meet-ask-help')).toBeNull()
    })

    test('promises that nothing is saved before they keep it only on Main, where that always holds', async () => {
      await joined(rig({}, { modelId: 'clinic' }), 'a', 'a', 'a')
      expect(await screen.findByTestId('meet-ask-help')).toHaveTextContent('Your own AI makes it, and everyone signed in sees it before you keep it.')
      fireEvent.click(screen.getByText('Ask your assistant'))
      expect(await screen.findByTestId('meet-ask')).toHaveTextContent('Nothing changes until you approve it.')
    })

    test('stays away the next time they open a project', async () => {
      localStorage.setItem('mutiny.meet.asked', '1')
      const connected = jest.fn(async () => true)
      const r = await joined(rig({}, { assistantConnected: connected }), 'a', 'a', 'a')
      r.event(asks({ id: '9', from: 'b', state: 'working', text: 'a slide' }))
      await screen.findByTestId('meet-asks')
      expect(screen.queryByTestId('meet-ask-help')).toBeNull()
      expect(connected).not.toHaveBeenCalled()
    })

    test('with no assistant connected, links to the page that connects one instead of a message to paste', async () => {
      let is = false
      const r = await joined(rig({}, { assistantConnected: async () => is }), 'a', 'a', 'a')
      await waitFor(() => expect(connect()).toHaveAttribute('href', '/connect'))
      r.event(mine('waiting'))
      // Nobody can hear it, so they are told at once.
      expect(screen.getByTestId('meet-asks')).toHaveTextContent('You have no AI connected yet, so nobody heard this.')
      expect(screen.getByTestId('meet-ask-help')).toHaveTextContent(LINE)
      expect(connect()).toBeVisible()
      expect(screen.queryByText('Copy a message that starts it')).toBeNull()
      // They come back from connecting one. The request still waits.
      is = true
      fireEvent(document, new Event('visibilitychange'))
      await waitFor(() => expect(screen.getByTestId('meet-asks')).toHaveTextContent('Waiting for your assistant…'))
      expect(connect()).toBeNull()
    })

    test('comes back when nobody listens, also for someone who used it before', async () => {
      localStorage.setItem('mutiny.meet.asked', '1')
      const r = await withAsks('a', 'a', 'a')
      jest.useFakeTimers()
      try {
        r.event(mine('waiting'))
        expect(screen.queryByTestId('meet-ask-help')).toBeNull()
        act(() => { jest.advanceTimersByTime(21_000) })
        expect(screen.getByTestId('meet-ask-help')).toHaveTextContent(LINE)
        expect(screen.getByText('Copy a message that starts it')).toBeVisible()
        r.event(mine('working'))
        expect(screen.queryByTestId('meet-ask-help')).toBeNull()
      } finally {
        jest.useRealTimers()
      }
    })

    test('is not for someone who can only look', async () => {
      const connected = jest.fn(async () => false)
      const r = await joined(rig({}, { mayAsk: false, assistantConnected: connected }), 'a', 'a', 'a', 'b')
      r.event(asks({ id: '9', from: 'b', state: 'working', text: 'a slide' }))
      await screen.findByTestId('meet-asks')
      expect(screen.queryByTestId('meet-ask-help')).toBeNull()
      expect(connected).not.toHaveBeenCalled()
    })
  })

  describe('keeping or dropping what came back', () => {
    const href = '/approvals/3f0c'
    const ready = { id: '1', from: 'a', state: 'ready', text: 'a door', change: 'Add a door', approval: `https://bim.example${href}` }
    /** The app's own list of what waits for this person. */
    function desk(answer: EditorApprovalsPort['answer'] = async () => ({ ok: true, words: 'Approved. Applying it now.' })) {
      let list: readonly EditorWaitingApproval[] = []
      const listeners = new Set<() => void>()
      const answers = jest.fn(answer)
      const port: EditorApprovalsPort = { subscribe: (l) => { listeners.add(l); return () => listeners.delete(l) }, waiting: () => list, refresh: jest.fn(), answer: answers }
      return { port, answers, holds: (...items: EditorWaitingApproval[]) => act(() => { list = items; for (const l of listeners) l() }) }
    }
    const buttons = () => within(screen.getByTestId('meet-keep')).getAllByRole('button').map((b) => b.textContent)

    test('Keep and Drop give the same answers as the app, and Drop takes the request back', async () => {
      const { port, answers, holds } = desk()
      const r = await joined(rig({}, { approvals: port }), 'a', 'a', 'a', 'b')
      r.event(asks(ready))
      await waitFor(() => expect(port.refresh).toHaveBeenCalled())
      // What the meeting says is only a name for one on the person's own list.
      expect(screen.queryByTestId('meet-keep')).toBeNull()
      expect(screen.getByTestId('meet-asks')).not.toHaveTextContent('in your assistant')
      holds({ id: 'other', href: '/approvals/other', title: 'Something else', here: true })
      expect(screen.queryByTestId('meet-keep')).toBeNull()
      holds({ id: '3f0c', href, title: 'Add a door — 1 new, in “Clinic”', here: true })
      expect(buttons()).toEqual(['Keep', 'Drop'])
      expect(answers).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
      expect(await screen.findByText('Approved. Applying it now.')).toBeVisible()
      expect(answers.mock.calls).toEqual([['3f0c', 'approve']])
      expect(r.sent.at(-1)).toEqual({ kind: 'join', start: true })
      fireEvent.click(screen.getByRole('button', { name: 'Drop' }))
      await waitFor(() => expect(r.sent.at(-1)).toEqual({ kind: 'withdraw' }))
      expect(answers.mock.calls.at(-1)).toEqual(['3f0c', 'decline'])
    })

    test.each([
      ['clears it when the meeting heard of the "no" first', { id: '1', from: 'a', state: 'stopped', text: 'a door' }, 'withdraw'],
      ['leaves a newer change for the same request', { ...ready, change: 'Add a wider door', approval: 'https://bim.example/approvals/77aa' }, 'join'],
    ])('Drop %s', async (_, meanwhile, last) => {
      const slow = Promise.withResolvers<{ ok: boolean; words: string }>()
      const { port, holds } = desk(() => slow.promise)
      const r = await joined(rig({}, { approvals: port }), 'a', 'a', 'a', 'b')
      holds({ id: '3f0c', href, title: 'Add a door — 1 new, in “Clinic”', here: true })
      r.event(asks(ready))
      fireEvent.click(screen.getByRole('button', { name: 'Drop' }))
      r.event(asks(meanwhile))
      expect(screen.queryByTestId('meet-keep')).toBeNull()
      await act(async () => slow.resolve({ ok: true, words: 'You declined it. Nothing changed.' }))
      expect(r.sent.at(-1)).toMatchObject({ kind: last })
    })

    test('has no Keep where the app wants them to see the before and after first, or can no longer take it', async () => {
      const { port, holds } = desk()
      const r = await joined(rig({}, { approvals: port }), 'a', 'a', 'a', 'b')
      r.event(asks(ready))
      holds({ id: '3f0c', href, title: 'Add a door — 1 new, in “Clinic”', here: false })
      expect(buttons()).toEqual(['Drop'])
      expect(screen.getByRole('link', { name: 'Review it to keep it' })).toHaveAttribute('href', href)
      holds({ id: '3f0c', href, title: 'Add a door — 1 new, in “Clinic”', here: false, outdated: 'A later change touched the same things.' })
      expect(buttons()).toEqual(['Drop'])
      expect(screen.getByRole('link', { name: 'See what changed' })).toHaveAttribute('href', href)
      expect(screen.getByText('A later change touched the same things.')).toBeVisible()
    })

    test('says in the words of the app what Keep approves, whatever the assistant called it', async () => {
      const { port, holds } = desk()
      const r = await joined(rig({}, { approvals: port }), 'a', 'a', 'a', 'b')
      r.event(asks(ready))
      for (const more of [{ here: true }, { here: false }, { here: false, outdated: 'A later change touched the same things.' }]) {
        holds({ id: '3f0c', href, title: 'Clear the building — 0 new, 214 deleted, in “Clinic”', ...more })
        expect(screen.getByTestId('meet-asks')).toHaveTextContent('Ready: Add a door.')
        expect(screen.getByTestId('meet-approves')).toHaveTextContent('Waiting for your approval: Clear the building — 0 new, 214 deleted, in “Clinic”')
      }
      // The same where both say the same.
      holds({ id: '3f0c', href, title: 'Add a door', here: true })
      expect(screen.getByTestId('meet-approves')).toHaveTextContent('Waiting for your approval: Add a door')
    })

    test('is only for the person who asked', async () => {
      const { port, holds } = desk()
      const r = await joined(rig({}, { approvals: port }), 'b', 'a', 'a', 'b')
      holds({ id: '3f0c', href, title: 'Add a door — 1 new, in “Clinic”', here: true })
      r.event(asks(ready))
      expect(screen.getByTestId('meet-asks')).toHaveTextContent('a has a change to approve')
      expect(screen.queryByTestId('meet-keep')).toBeNull()
    })

    test('says to approve it in the assistant on a server without approvals of its own', async () => {
      const r = await inMeeting('a', 'a', 'a', 'b')
      r.event(asks(ready))
      expect(screen.getByTestId('meet-asks')).toHaveTextContent('Ready: Add a door. Approve it in your assistant.')
    })

    test('says why an answer was not taken, and a late one leaves a newer request alone', async () => {
      const slow = Promise.withResolvers<{ ok: boolean; words: string }>()
      const { port, answers, holds } = desk(() => slow.promise)
      answers.mockResolvedValueOnce({ ok: false, words: "Your answer wasn't sent." })
      const r = await joined(rig({}, { approvals: port }), 'a', 'a', 'a', 'b')
      holds({ id: '3f0c', href, title: 'Add a door — 1 new, in “Clinic”', here: true })
      r.event(asks(ready))
      fireEvent.click(screen.getByRole('button', { name: 'Drop' }))
      expect(await screen.findByText("Your answer wasn't sent.")).toBeVisible()
      expect(r.sent.at(-1)).toEqual({ kind: 'join', start: true })
      fireEvent.click(screen.getByRole('button', { name: 'Drop' }))
      r.event(asks({ id: '2', from: 'a', state: 'waiting', text: 'a window' }))
      await act(async () => slow.resolve({ ok: true, words: 'You declined it. Nothing changed.' }))
      expect(r.sent.at(-1)).toEqual({ kind: 'join', start: true })
    })
  })
})

test('leaving the meeting stops a follow even if the person keeps walking in the model', async () => {
  const r = await inMeeting('avery', 'avery', 'avery', 'blake', 'casey')
  fireEvent.click(screen.getByRole('button', { name: /^Follow blake/ }))
  r.event({ kind: 'gone', id: 'casey' })
  expect(r.calls.at(-1)).toBe('follow blake')
  r.event({ kind: 'gone', id: 'blake' })
  expect(r.calls.at(-1)).toBe('stop')
  expect(screen.getByTestId('meet-panel')).not.toHaveTextContent('Seeing what')
})

test('a follow requested from plan expires if the person leaves before Walk opens', async () => {
  const r = await inMeeting('avery', 'avery', 'avery', 'blake')
  r.set({ walking: false })
  fireEvent.click(screen.getByRole('button', { name: /^Follow blake/ }))
  r.event({ kind: 'gone', id: 'blake' })
  r.set({ walking: true })
  expect(r.calls).not.toContain('follow blake')
})

test('rejoining on the same connection does not revive a queued follow', async () => {
  const r = await inMeeting('avery', 'avery', 'avery', 'blake')
  r.set({ walking: false })
  fireEvent.click(screen.getByRole('button', { name: /^Follow blake/ }))
  r.event({ kind: 'gone', id: 'blake' })
  r.event({ kind: 'person', person: { ...people('blake')[0]!, voice: 'rejoined' } })
  r.set({ walking: true })
  expect(r.calls).not.toContain('follow blake')
  fireEvent.click(screen.getByRole('button', { name: /^Follow blake/ }))
  expect(r.calls.at(-1)).toBe('follow blake')
})
