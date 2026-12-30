'use client'

import { Bot, Eye, EyeOff, Link2, LogOut, MessageSquare, Mic, MicOff, Send, UserX, Users, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from 'sonner'
import { WALK_LETTERS } from '@permitzip/bim-kernel/walk-keys'
import { ToggleGroup, ToggleGroupItem } from '@permitzip/bim-ui'
import { MEETING_CHAT_CHARS } from '@permitzip/bim-sync/meetings'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { Input } from '../../ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { clientOnly } from '../../client-only'
import { typingInField } from '../input/typing-in-field'
import { useWalkControlsHidden } from '../walk-controls-hidden'
import type { AssistantTarget } from './Asks'
import { shownName, type MeetRoom, type RoomState } from './room'
import { InviteGuests } from './InviteGuests'
import type { GuestInvite } from './use-guest-link'
import type { AskFrom, Meet } from './use-meet'

/** Loaded for whoever can ask their assistant, or hears that somebody did. A guest's page never loads it. */
const Asks = clientOnly(() => import('./Asks'), { ssr: false })

interface Props {
  readonly meet: Meet
  readonly room: MeetRoom
  /** This project's address that joins on open, for people who can open it. A guest can't. */
  readonly link?: (() => string) | undefined
  /** Set for whoever may let guests in. */
  readonly invite?: GuestInvite | null | undefined
  /** The model as this person's assistant names it. A guest has no assistant here. */
  readonly assistant?: AssistantTarget | undefined
  readonly open: boolean
  readonly onOpen: () => void
  readonly onClose: () => void
}

/**
 * People, voice and chat. Small, beside the walk, and gone with the other walk controls when H hides them.
 * It stays for the whole meeting: closed, it shows nothing, and the walk's meeting keys still work.
 */
export default function MeetPanel({ meet, room, link, invite, assistant, open, onOpen, onClose }: Props) {
  const state = useSyncExternalStore(room.subscribe, room.snapshot, () => null)
  const hidden = useWalkControlsHidden() && meet.walking
  const [chatOpen, setChatOpen] = useState(false)
  const [read, setRead] = useState(0)
  const chatInput = useRef<HTMLInputElement | null>(null)
  const [asking, setAsking] = useState<AskFrom | null>(null)
  // What someone was about to ask goes with the panel. They may stand elsewhere when they open it again.
  if (!open && asking) setAsking(null)

  const openChat = useCallback(() => {
    // Typing needs the pointer back from the walk.
    if (document.pointerLockElement) document.exitPointerLock()
    onOpen()
    setChatOpen(true)
    requestAnimationFrame(() => chatInput.current?.focus())
  }, [onOpen])

  const { askFrom } = meet
  const openAsk = useCallback(() => {
    if (!askFrom) return
    if (document.pointerLockElement) document.exitPointerLock()
    // Now, while they look at what they mean. They may turn away as they type.
    setAsking(askFrom())
    onOpen()
  }, [askFrom, onOpen])

  // The walk keeps M, Enter and / for this. Outside a walk they belong to the editor.
  useEffect(() => {
    if (!meet.walking) return
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || typingInField(e.target)) return
      if (e.code === `Key${WALK_LETTERS.microphone}`) void room.toggleMic()
      else if (e.code === 'Enter' && !hidden && !(e.target instanceof Element && e.target.closest('button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="treeitem"], [role="combobox"], [role="option"], [role="tab"], [role="switch"]'))) openChat()
      else if (e.key === '/' && !hidden && askFrom) openAsk()
      else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [meet.walking, room, hidden, openChat, openAsk, askFrom])

  if (!state || hidden || !open) return null
  const last = state.chat.at(-1)?.id ?? 0
  const seen = chatOpen ? last : read
  const unread = state.chat.filter((line) => line.id > seen && line.from !== state.you).length
  const hosting = state.host === state.you
  const others = state.people.filter((p) => p.id !== state.you)

  return (
    <section aria-label="Meeting" data-testid="meet-panel"
      className="pointer-events-auto flex min-h-28 w-64 max-w-full flex-col gap-2 overflow-y-auto rounded-xl border bg-background/95 p-2.5 text-xs text-foreground shadow-md">
      <div className="flex items-center justify-between gap-2">
        <strong>Meeting · {state.people.length}</strong>
        <IconButton label="Hide this panel. You stay in the meeting" onClick={onClose}><X /></IconButton>
      </div>
      <ul className="flex flex-col gap-0.5" data-testid="meet-people">
        {state.people.map((p) => {
          const name = shownName(p)
          const me = p.id === state.you
          const muted = me ? state.muted : p.muted
          const following = meet.following === p.id
          return (
            <li key={p.id} className="flex min-h-7 items-center gap-1.5" data-meet-person={p.name}>
              <span aria-label={p.talking ? 'Talking' : muted ? 'Microphone off' : 'Microphone on'} role="img"
                className={cn('grid size-5 shrink-0 place-items-center rounded-full [&_svg]:size-3', p.talking ? 'bg-primary text-primary-foreground' : 'text-muted-foreground')}>
                {muted ? <MicOff /> : <Mic />}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {name}
                <span className="text-muted-foreground">{me ? ' (you)' : ''}{p.id === state.host ? ' · Host' : ''}</span>
              </span>
              {!me && (
                <IconButton label={following ? `Stop following ${name}` : `Follow ${name}: see what they see until you move`} pressed={following}
                  onClick={() => (following ? meet.stopFollowing() : meet.follow(p.id))}>
                  {following ? <EyeOff /> : <Eye />}
                </IconButton>
              )}
              {!me && hosting && !p.muted && <IconButton label={`Mute ${name}`} onClick={() => room.act({ kind: 'mute', id: p.id })}><MicOff /></IconButton>}
              {!me && hosting && <IconButton label={`Take ${name} out of the meeting`} onClick={() => { if (room.act({ kind: 'remove', id: p.id }) && p.guest) guestRemoved(invite) }}><UserX /></IconButton>}
            </li>
          )
        })}
      </ul>
      {meet.following && <p className="text-muted-foreground">Seeing what {nameOf(state, meet.following)} sees. Move to stop.</p>}
      <p role="status" data-testid="meet-passing" className="text-muted-foreground empty:hidden">{state.passing}</p>
      {state.notice && <p role="status" data-testid="meet-notice">{state.notice}</p>}
      {state.soundBlocked && <Button size="sm" className="h-7 text-xs" onClick={blurred(() => room.listen())}>Click to hear everyone</Button>}
      {state.voiceHint && <p role="status">{state.voiceHint}</p>}
      {state.failed.length > 0 && (
        <Button size="sm" variant="outline" className="h-10 text-xs" disabled={state.retrying} onClick={blurred(() => void room.retry())}>
          {state.retrying ? 'Checking voice…' : 'Retry voice'}
        </Button>
      )}
      {state.direct && !state.noVoice && <p role="status" data-testid="meet-direct">Voice connects people directly, so they can see each other&apos;s internet address.</p>}
      {state.noVoice && <p role="status" data-testid="meet-no-voice">{state.noVoice}</p>}
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant={state.muted ? 'outline' : 'default'} className="h-7 flex-1 px-2 text-xs" disabled={state.noVoice !== null} aria-pressed={!state.muted} data-testid="meet-mic" onClick={blurred(() => void room.toggleMic())}>
          {state.muted ? <MicOff data-icon="inline-start" /> : <Mic data-icon="inline-start" />}
          {state.muted ? 'Unmute' : 'Mute'}{meet.walking && <kbd className="opacity-70">{WALK_LETTERS.microphone}</kbd>}
        </Button>
        <IconButton label={`${chatOpen ? 'Close' : 'Open'} chat${unread ? `, ${unread} new` : ''}`} pressed={chatOpen} highlight={unread > 0}
          onClick={() => {
            if (!chatOpen) return openChat()
            setRead(last)
            setChatOpen(false)
          }}><MessageSquare /></IconButton>
        {link && <IconButton label="Copy a link that joins this meeting. It only works for people who can open the project" onClick={() => {
          navigator.clipboard.writeText(link()).then(() => toast('Link copied. It works for anyone who can open this project.'), () => toast.error("The link couldn't be copied."))
        }}><Link2 /></IconButton>}
        <IconButton label="Leave the meeting" onClick={() => room.leave()} testId="meet-leave"><LogOut /></IconButton>
      </div>
      {assistant && askFrom && (
        <Button size="sm" variant="outline" className="h-7 text-xs" aria-expanded={asking !== null} onClick={() => (asking ? setAsking(null) : openAsk())}>
          <Bot data-icon="inline-start" />Ask your assistant{meet.walking && <kbd className="opacity-70">/</kbd>}
        </Button>
      )}
      {assistant && (askFrom || state.asks.length > 0) && <Asks state={state} room={room} shown={meet.shown} assistant={assistant} mayAsk={askFrom !== null} asking={askFrom && asking} onAsked={() => setAsking(null)} />}
      {state.noVoice === null && <VoiceDistance fading={state.fading} choose={(on) => room.fadeVoices(on)} />}
      {invite && <InviteGuests invite={invite} />}
      {hosting && others.length > 0 && (
        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={!meet.walking} title={meet.walking ? undefined : 'Walk first, so they have somewhere to come'} data-testid="meet-gather"
          onClick={blurred(() => room.act({ kind: 'gather' }))}>
          <Users data-icon="inline-start" />Bring everyone to me
        </Button>
      )}
      {(hosting || state.canEnd) && others.length > 0 && (
        <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive" data-testid="meet-end" onClick={blurred(() => room.act({ kind: 'end' }))}>End for everyone</Button>
      )}
      {chatOpen && <Chat state={state} room={room} input={chatInput} onClose={() => { setRead(last); setChatOpen(false) }} />}
    </section>
  )
}

/** The server closes the link to newcomers, or the same person would be back with one click. */
function guestRemoved(invite: GuestInvite | null | undefined): void {
  toast(`Removed. The link no longer lets anyone in. ${invite ? 'Copy a new one' : "The project's owner can copy a new one"} to invite more people.`)
  invite?.refresh()
}

const nameOf = (state: RoomState, id: string) => {
  const person = state.people.find((p) => p.id === id)
  return person ? shownName(person) : 'Someone'
}

function VoiceDistance({ fading, choose }: { readonly fading: boolean; readonly choose: (fading: boolean) => void }) {
  const item = 'h-7 w-full px-2 text-xs'
  return (
    <div className="flex flex-col gap-1">
      <ToggleGroup type="single" aria-label="How you hear people" className="w-full flex-col" value={fading ? 'fade' : 'full'}>
        <ToggleGroupItem value="full" className={item} onClick={blurred(() => choose(false))}>Everyone at full volume</ToggleGroupItem>
        <ToggleGroupItem value="fade" className={item} onClick={blurred(() => choose(true))}>Voices fade with distance</ToggleGroupItem>
      </ToggleGroup>
      {fading && <p className="text-muted-foreground">While you both walk, people further away sound quieter and come from where they stand. You can always hear everyone.</p>}
    </div>
  )
}

/** Space jumps while walking, so a clicked button must not keep the focus. */
const blurred = (act: () => void) => (e: React.MouseEvent<HTMLButtonElement>) => {
  if (e.detail > 0) e.currentTarget.blur()
  act()
}

function IconButton({ label, pressed, highlight, onClick, children, testId }: { readonly label: string; readonly pressed?: boolean; readonly highlight?: boolean; readonly onClick: () => void; readonly children: ReactNode; readonly testId?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="icon" variant={highlight ? 'default' : pressed ? 'secondary' : 'ghost'} className="size-7 shrink-0" aria-label={label} aria-pressed={pressed} data-testid={testId} onClick={blurred(onClick)}>{children}</Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function Chat({ state, room, input, onClose }: { readonly state: RoomState; readonly room: MeetRoom; readonly input: React.RefObject<HTMLInputElement | null>; readonly onClose: () => void }) {
  const [text, setText] = useState('')
  const end = useRef<HTMLLIElement | null>(null)
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'nearest' }) }, [state.chat])
  return (
    <div className="flex flex-col gap-1.5 border-t pt-2">
      <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto" aria-live="polite" data-testid="meet-chat">
        {state.chat.length === 0 && <li className="text-muted-foreground">Nothing yet. Chat isn&apos;t saved.</li>}
        {state.chat.map((line) => <li key={line.id} className="break-words"><strong>{line.from === state.you ? 'You' : line.name}</strong> {line.text}</li>)}
        <li ref={end} aria-hidden />
      </ul>
      <form className="flex gap-1" onSubmit={(e) => {
        e.preventDefault()
        if (room.say(text)) setText('')
      }}>
        <Input ref={input} value={text} maxLength={MEETING_CHAT_CHARS} aria-label="Message everyone in the meeting" placeholder="Message everyone" className="h-7 text-xs"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            // Back to the walk, not out of it.
            e.preventDefault()
            e.stopPropagation()
            onClose()
          }} />
        <Button size="icon" type="submit" className="size-7 shrink-0" aria-label="Send" disabled={text.trim() === ''}><Send /></Button>
      </form>
    </div>
  )
}
