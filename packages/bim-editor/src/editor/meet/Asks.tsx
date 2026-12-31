'use client'

import { Bot, Send, X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { EditorApprovalsPort, EditorWaitingApproval } from '@permitzip/bim-editor-host'
import { parseBranchModelId } from '@permitzip/bim-kernel'
import { ASK_CHARS, type AskChange, type MeetingAsk } from '@permitzip/bim-sync/meetings'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { useOptionalEditorHost } from '../../host/context'
import { askedBefore, noteAsked } from './asked-before'
import type { Shown } from './proposed'
import type { MeetRoom, RoomState } from './room'
import type { AskFrom } from './use-meet'

/** The model as an assistant names it, branch included. */
export interface AssistantTarget {
  readonly projectId: string
  readonly modelId: string
}

interface Props {
  readonly state: RoomState
  readonly room: MeetRoom
  /** What of each change can be seen in the building. */
  readonly shown: Readonly<Record<string, Shown>>
  readonly assistant: AssistantTarget
  /** This person can ask here, not only see what others ask. */
  readonly mayAsk: boolean
  /** Set while this person types what they want, with where they stood when they began. */
  readonly asking: AskFrom | null
  readonly onAsked: () => void
}

/** What people in the meeting ask their own assistants for, and how each request is going. */
export default function Asks({ state, room, shown, assistant, mayAsk, asking, onAsked }: Props) {
  const branch = parseBranchModelId(assistant.modelId) !== null
  const own = state.asks.find((ask) => ask.from === state.you)
  const waiting = own?.state === 'waiting'
  const taken = own !== undefined && !waiting
  const [used, setUsed] = useState(askedBefore)
  if (taken && !used) setUsed(true)
  useEffect(() => { if (taken) noteAsked() }, [taken])
  const connected = useConnected(mayAsk && (!used || waiting))
  const unheard = waiting && (own.id === state.unheard || connected === false)
  return (
    <>
      {mayAsk && (unheard || (!used && !own)) && <AskHelp connected={connected} branch={branch} />}
      {asking && <AskBox room={room} branch={branch} asking={asking} onClose={onAsked} />}
      <AskLines state={state} room={room} shown={shown} connected={connected} prompt={() => listenPrompt(assistant)} />
    </>
  )
}

/** Whether they have an assistant to ask at all, where the app can tell. Looked up again when they come back from connecting one. */
function useConnected(wanted: boolean): boolean | undefined {
  const ask = useOptionalEditorHost()?.data.assistantConnected
  const [connected, setConnected] = useState<boolean>()
  useEffect(() => {
    if (!ask || !wanted) return
    const over = new AbortController()
    const look = () => {
      if (document.visibilityState !== 'visible') return
      ask(over.signal).then(
        (is) => { if (!over.signal.aborted) setConnected(is) },
        (err: unknown) => { if (!over.signal.aborted) console.error('[meeting] could not tell whether an assistant is connected', err) },
      )
    }
    look()
    document.addEventListener('visibilitychange', look)
    return () => {
      over.abort()
      document.removeEventListener('visibilitychange', look)
    }
  }, [ask, wanted])
  return connected
}

/**
 * What asking is, for someone who never did it or whose assistant isn't there to hear it. Main always asks before it
 * saves. A branch may be allowed to save without asking, and only Main knows, so there the line promises what holds either way.
 */
function AskHelp({ connected, branch }: { readonly connected: boolean | undefined; readonly branch: boolean }) {
  const href = useOptionalEditorHost()?.shell.connectAgentHref
  return (
    <div className="flex flex-col items-start gap-1.5" data-testid="meet-ask-help">
      <p className="text-muted-foreground">Say what to build here. Your own AI makes it, and everyone signed in sees it{branch ? '. You can undo it.' : ' before you keep it.'}</p>
      {href && connected !== true && (
        <Button asChild size="sm" variant={connected === false ? 'default' : 'outline'} className="h-7 text-xs">
          <a href={href} target="_blank" rel="noopener noreferrer">Connect your AI</a>
        </Button>
      )}
    </div>
  )
}

/** Each open request in the meeting on a line of its own. Its person can take theirs back. */
function AskLines({ state, room, shown, connected, prompt }: Pick<Props, 'state' | 'room' | 'shown'> & { readonly connected: boolean | undefined; readonly prompt: () => string }) {
  if (state.asks.length === 0) return null
  return (
    <ul className="flex flex-col gap-1.5 border-t pt-2" aria-live="polite" data-testid="meet-asks">
      {state.asks.map((ask) => (
        <li key={ask.id} className="flex flex-col gap-1">
          {ask.from === state.you
            ? <OwnAsk ask={ask} alone={ask.id === state.unheard && ask.state === 'waiting'} connected={connected} prompt={prompt} cancel={() => room.act({ kind: 'withdraw' })} />
            : <AskWords ask={ask} says={othersLine(state.people.find((p) => p.id === ask.from)?.name ?? 'Someone', ask)} />}
          <ChangeLine change={state.changes.find((c) => c.id === ask.id)} shown={shown[ask.id]} />
        </li>
      ))}
    </ul>
  )
}

function AskWords({ ask, says }: { readonly ask: MeetingAsk; readonly says: string }) {
  return (
    <span className="min-w-0 break-words">
      <Bot className="mr-1 inline size-3 text-muted-foreground" aria-hidden />{says}
      {ask.text && <span className="block text-muted-foreground">“{ask.text}”</span>}
    </span>
  )
}

function ChangeLine({ change, shown }: { readonly change: AskChange | undefined; readonly shown: Shown | undefined }) {
  const says = change && changeWords(change, shown)
  return says ? <span className="text-muted-foreground" data-testid="meet-change">{says}</span> : null
}

/** Null while it is worked out what of it can be seen. */
function changeWords({ count, drawn }: AskChange, shown: Shown | undefined): string | null {
  if (count === 0) return "It can't be shown on the building as it is now."
  if (!drawn) return `${count} ${count === 1 ? 'thing changes' : 'things change'}. Too much to show here.`
  if (!shown) return null
  if (shown.things === 0) return `${count} ${count === 1 ? 'record changes' : 'records change'}, nothing to see in the building.`
  return `${shown.things} ${shown.things === 1 ? 'thing changes' : 'things change'}. See-through green is new, red goes away.${shown.all ? '' : ' Only some of it is shown.'}`
}

function OwnAsk({ ask, alone, connected, prompt, cancel }: { readonly ask: MeetingAsk; readonly alone: boolean; readonly connected: boolean | undefined; readonly prompt: () => string; readonly cancel: () => void }) {
  const approvals = useOptionalEditorHost()?.data.approvals
  const item = useWaiting(approvals, ask)
  const nobody = ask.state === 'waiting' && connected === false
  const now = useRef<MeetingAsk | null>(null)
  useEffect(() => {
    now.current = ask
    return () => { now.current = null }
  }, [ask])
  // The meeting often hears of the "no" before this page has its answer, and shows the request as stopped until it is
  // cleared here. A newer request, or a newer change for this one, isn't this answer's to take back.
  const dropped = () => {
    if (now.current && (now.current.state === 'stopped' || now.current.approval === ask.approval)) cancel()
  }
  return (
    <>
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1"><AskWords ask={ask} says={nobody ? 'You have no AI connected yet, so nobody heard this.' : alone ? "Your assistant isn't listening." : ownLine(ask, approvals !== undefined && ask.approval !== undefined)} /></div>
        <Button size="icon" variant="ghost" className="size-7 shrink-0" aria-label={ask.state === 'ready' || ask.state === 'stopped' ? 'Clear this request' : 'Take this request back'} onClick={cancel}><X /></Button>
      </div>
      {alone && !nobody && (
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={(e) => {
          e.currentTarget.blur()
          navigator.clipboard.writeText(prompt()).then(() => toast('Copied. Paste it into your assistant and it will start listening.'), () => toast.error("The message couldn't be copied."))
        }}>Copy a message that starts it</Button>
      )}
      {approvals && ask.approval && <KeepOrDrop key={ask.approval} approvals={approvals} item={item} dropped={dropped} />}
    </>
  )
}

const NONE: readonly EditorWaitingApproval[] = []
const never = () => () => {}

/** The approval the app waits for on this request. The meeting only names it: what it is comes from the person's own list. */
function useWaiting(approvals: EditorApprovalsPort | undefined, { approval }: MeetingAsk): EditorWaitingApproval | undefined {
  const waiting = useSyncExternalStore(approvals?.subscribe ?? never, approvals?.waiting ?? (() => NONE), () => NONE)
  useEffect(() => { if (approval) approvals?.refresh() }, [approvals, approval])
  return approval ? waiting.find((w) => approval.endsWith(w.href)) : undefined
}

/** The same answers as on the app's own approvals, beside the change they are about. Keep only where the app lets them approve outside the review page. */
function KeepOrDrop({ approvals, item, dropped }: { readonly approvals: EditorApprovalsPort; readonly item: EditorWaitingApproval | undefined; readonly dropped: () => void }) {
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => { shown.current = false }
  }, [])
  const answer = async (id: string, keep: boolean) => {
    setBusy(true)
    setSaid(null)
    const { ok, words } = await approvals.answer(id, keep ? 'approve' : 'decline')
    if (ok && !keep) return dropped()
    if (!shown.current) return
    setBusy(false)
    setSaid(words)
  }
  return (
    <>
      {/* The app's words for what it would approve. The line above is the assistant's, and could be about something else. */}
      {item && <p className="break-words" data-testid="meet-approves">Waiting for your approval: {item.title}</p>}
      {item && (
        <div className="flex flex-wrap items-center gap-1" data-testid="meet-keep" data-mutiny-approval="meet-approval">
          {item.here && <Button size="sm" className="h-7 text-xs" disabled={busy} onClick={(e) => { e.currentTarget.blur(); void answer(item.id, true) }}>Keep</Button>}
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy} onClick={(e) => { e.currentTarget.blur(); void answer(item.id, false) }}>Drop</Button>
          <a className="underline" href={item.href} target="_blank" rel="noopener noreferrer">{item.outdated ? 'See what changed' : item.here ? 'See all of it' : 'Review it to keep it'}</a>
        </div>
      )}
      {item?.outdated && <p className="text-destructive">{item.outdated}</p>}
      {said && <p role="status">{said}</p>}
    </>
  )
}

function ownLine(ask: MeetingAsk, inApp: boolean): string {
  if (ask.state === 'waiting') return 'Waiting for your assistant…'
  if (ask.state === 'ready') return `Ready${ask.change ? `: ${ask.change}` : ''}${inApp ? '.' : '. Approve it in your assistant.'}`
  if (ask.state === 'stopped') return 'Your assistant stopped without a change. See what it said, or ask again.'
  return 'Your assistant is working on it.'
}

function othersLine(name: string, ask: MeetingAsk): string {
  if (ask.state === 'waiting') return `${name} asked for a change.`
  if (ask.state === 'ready') return `${name} has a change to approve${ask.change ? `: ${ask.change}` : ''}.`
  if (ask.state === 'stopped') return `${name}'s assistant stopped without a change.`
  return `${name}'s assistant is working on a change.`
}

/** Where a person types what they want changed. It goes with the place they stood in when they opened it. */
function AskBox({ room, branch, asking, onClose }: { readonly room: MeetRoom; readonly branch: boolean; readonly asking: NonNullable<Props['asking']>; readonly onClose: () => void }) {
  const { place, example } = asking
  const [text, setText] = useState('')
  const input = useRef<HTMLInputElement | null>(null)
  // Each time they press the key, also with the box already open.
  useEffect(() => { input.current?.focus() }, [asking])
  return (
    <form className="flex flex-col gap-1 border-t pt-2" data-testid="meet-ask" onSubmit={(e) => {
      e.preventDefault()
      if (room.ask(text, place)) onClose()
    }}>
      <div className="flex gap-1">
        <Input ref={input} value={text} maxLength={ASK_CHARS} aria-label="Ask your assistant for a change" placeholder={example} className="h-7 text-xs"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            // Back to the walk, not out of it.
            e.preventDefault()
            e.stopPropagation()
            onClose()
          }} />
        <Button size="icon" type="submit" className="size-7 shrink-0" aria-label="Ask" disabled={text.trim() === ''}><Send /></Button>
      </div>
      <p className="text-muted-foreground">{place ? 'It also gets where you stand and what you look at. ' : ''}Everyone signed in here sees what you ask. {branch ? 'Main stays as it is.' : 'Nothing changes until you approve it.'}</p>
    </form>
  )
}

/** What a person pastes into their assistant so it listens to them. */
function listenPrompt({ projectId, modelId }: AssistantTarget): string {
  return [
    "I'm in a meeting in a MutinyBIM model. Listen for the changes I ask for there.",
    `Call bim_model_summary with project_id ${JSON.stringify(projectId)}, model_id ${JSON.stringify(modelId)} and wait_for_requests: true. When it gives you a request, write a script for it, preview it with bim_run_script and pass the request's id as request. Show me the preview, and save it only after I approve. If its answer says to send it now because that asks me first, send it.`,
    'Then make the same call again and keep listening until I tell you to stop.',
  ].join('\n')
}
