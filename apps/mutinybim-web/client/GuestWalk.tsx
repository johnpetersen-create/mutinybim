/** The page a guest link opens: who you are, then the walk everyone else is in. It knows nothing about walking. */
import { StrictMode, useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight } from 'lucide-react'
import { Toaster } from 'sonner'
import { z } from 'zod'
import { Button, Card, CardDescription, CardTitle, Input, Label, MutinyThemeProvider, Spinner, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { readAnswer } from '@permitzip/bim-editor/contracts/read-answer'
import GuestWalk, { frozenWalk } from '@permitzip/bim-editor/editor/walk/GuestWalk'
import { PortalContainerProvider } from '@permitzip/bim-editor/ui/overlay-boundary'
import { TooltipProvider } from '@permitzip/bim-editor/ui/tooltip'
import { meetingVoiceWorker, paintPatternsBesidePage } from '../../../packages/bim-editor/demo/browser-exports'
import { registerOptInAddOns } from '../../../packages/bim-editor/demo/opt-in-addons'
import { mutinyToShadcnVars } from '../../../packages/bim-editor/demo/theme'
import { GUEST_CLOSED, GUEST_LINE, guestName, joined, walkKey } from '../src/walk-contract'
import { relayAnswer } from './meeting-relay'

import { Appointment, Booking } from './Booking'
import { MeetingSettings } from './MeetingSettings'

registerOptInAddOns()
paintPatternsBesidePage()

const invite = walkKey.safeParse(location.hash.slice(1))
const page = z.looseObject({ direct: z.boolean().catch(false) }).parse(JSON.parse(document.getElementById('mutinybim-page')?.textContent ?? '{}'))

/** The key and the session go in the body, so no address or log holds them, and no cookie goes along. */
const post = (action: 'join' | 'ice' | 'shape' | 'people', body: object, signal: AbortSignal = AbortSignal.timeout(30_000)) => fetch(`/api/walk/${action}`, {
  method: 'POST', credentials: 'omit', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
})

/** An imported object's exact shape, or somebody to walk as. When many guests ask at once the server says so, and a moment later there is room. */
async function read(action: 'shape' | 'people', body: object, signal: AbortSignal | undefined = new AbortController().signal): Promise<Response> {
  return retryRead((attempt) => post(action, body, attempt), signal)
}

async function retryRead(request: (attempt: AbortSignal) => Promise<Response>, signal: AbortSignal) {
  for (let again = 0; ; again++) {
    const answer = await request(AbortSignal.any([signal, AbortSignal.timeout(120_000)]))
    if (answer.status !== 429 || again === 20) return answer
    await new Promise((resolve) => setTimeout(resolve, 1000 + Math.random() * 1000))
  }
}

function admitted(session: string) {
  return {
    line: {
      meshFile: (digest: string, signal: AbortSignal) => read('shape', { session, digest }, signal),
      walkPeople: {
        read: ({ id }: { readonly id?: string }, { signal }: { readonly signal?: AbortSignal | undefined }) => read('people', { session, ...(id === undefined ? {} : { id }) }, signal),
        file: ({ id }: { readonly id: string }, { signal }: { readonly signal?: AbortSignal | undefined }) => read('people', { session, id, file: true }, signal),
      },
      url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/sync`, protocols: [GUEST_LINE, session], closedCode: GUEST_CLOSED,
    },
    relay: (signal: AbortSignal) => readAnswer(post('ice', { session }, signal), relayAnswer, 'set up voice'),
  }
}

const release = z.looseObject({ title: z.string(), company: z.string(), drawings: z.boolean() })
type FrozenLine = {
  frozen: z.infer<typeof frozenWalk>
  url: string
  protocols: string[]
  closedCode: number
  meshFile: (digest: string, signal: AbortSignal) => Promise<Response>
}

function Showcase() {
  const info = release.parse(page)
  const [line, setLine] = useState<FrozenLine | null>(null)
  const [problem, setProblem] = useState('')
  const base = location.pathname
  useEffect(() => {
    const controller = new AbortController()
    const credentials = base.startsWith('/showcase-preview/') ? 'same-origin' : 'omit'
    const get = (path: string, signal: AbortSignal) =>
      fetch(base + path, { signal, credentials, cache: 'no-store' })
    void readAnswer(get('/walk', controller.signal), frozenWalk, 'open this walkthrough').then((snapshot) => {
      if (controller.signal.aborted) return
      setLine({
        frozen: snapshot, url: '', protocols: [], closedCode: GUEST_CLOSED,
        meshFile: (digest, signal) => retryRead(attempt => get('/shape?digest=' + encodeURIComponent(digest), attempt), signal),
      })
    }).catch(() => {
      if (!controller.signal.aborted) setProblem('This walkthrough is unavailable. Check the link or reload to try again.')
    })
    return () => controller.abort()
  }, [base])
  return <>
    <header className="flex items-center gap-3 border-b border-(--mutiny-border) px-3 py-2 text-sm">
      <a href="/" target="_blank" rel="noreferrer" title="Try Mutiny BIM" aria-label="Try Mutiny BIM">
        <img src="/assets/bim-ui/mutiny-icon.svg" alt="" className="size-6 opacity-75 hover:opacity-100" />
      </a>
      <div className="min-w-0 flex-1 truncate"><strong>{info.title}</strong>{info.company && ' · ' + info.company}</div>
      {info.drawings && <Button asChild variant="outline" size="sm"><a href={base + '/drawings'} target="_blank" rel="noreferrer">Drawings ↗</a></Button>}
      <Button variant="ghost" size="sm" onClick={() => {
        if (document.fullscreenElement) void document.exitFullscreen()
        else void document.documentElement.requestFullscreen?.()
      }}>Full screen</Button>
    </header>
    {problem ? <p className="m-auto p-6" role="alert">{problem}</p> :
      line ? <GuestWalk line={line} onOut={setProblem} /> : <p role="status" data-walk-loading="" className="m-auto">Opening walk…</p>}
  </>
}

function GuestPage() {
  const [name, setName] = useState('')
  const [joining, setJoining] = useState(false)
  const [error, setError] = useState('')
  const [over, setOver] = useState(invite.success ? '' : "This link isn't complete. Ask the host to copy it again.")
  const [walk, setWalk] = useState<ReturnType<typeof admitted> | null>(null)
  const out = useCallback((why: string) => { setOver(why); setWalk(null) }, [])

  async function join(e: FormEvent) {
    e.preventDefault()
    const typed = guestName.safeParse(name)
    if (!typed.success || !invite.success) return setError('Enter a name of up to 40 letters.')
    setJoining(true)
    setError('')
    try {
      const answer = await post('join', { key: invite.data, name: typed.data })
      if (answer.status === 410) return setOver('This link has ended. Ask the host for a new one.')
      setWalk(admitted((await readAnswer(answer, joined, 'join')).session))
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't join. Check your connection and try again.")
    } finally { setJoining(false) }
  }

  if (walk) return <GuestWalk line={walk.line} relay={walk.relay} voiceWorker={meetingVoiceWorker} onOut={out} />
  return (
    <main className="grid min-h-dvh place-items-center overflow-auto px-5">
      <Card className="w-full max-w-sm gap-5 p-7 shadow-sm">
        <div className="flex items-center gap-2 text-sm font-semibold"><img src="/assets/bim-ui/mutiny-icon.svg" alt="" className="size-7" /> MutinyBIM</div>
        {over ? <CardTitle role="status">{over}</CardTitle> : <>
          <div className="space-y-2">
            <CardTitle className="text-2xl">Walk in and play</CardTitle>
            <CardDescription>Walk through the building with the others, use what&apos;s in it, and talk. No account needed. Everyone in the building sees the name you type.</CardDescription>
          </div>
          <form className="flex flex-col gap-3" onSubmit={(e) => void join(e)}>
            <Label htmlFor="name">Your name</Label>
            <Input autoFocus id="name" required maxLength={40} autoComplete="given-name" value={name} onChange={(e) => setName(e.target.value)} />
            {page.direct && <p className="text-sm text-(--mutiny-muted)" data-testid="guest-direct">Voice connects people directly, so they can see each other&apos;s internet address.</p>}
            {error && <p role="alert" className="text-sm">{error}</p>}
            <Button disabled={joining || !name.trim()} type="submit">{joining ? <><Spinner /> Joining…</> : <>Join <ArrowRight /></>}</Button>
          </form>
        </>}
      </Card>
    </main>
  )
}

/** Menus and tips mount inside the Mutiny root so they wear its palette. */
function Overlays({ children }: { readonly children: ReactNode }) {
  return <PortalContainerProvider container={useMutinyPortalContainer()}>{children}</PortalContainerProvider>
}

function ConfirmedGuest({token}:{token:string}) {
  const [walk]=useState(()=>admitted(token))
  const [over,setOver]=useState('')
  return over ? <p role="status" className="m-auto">{over}</p> : <GuestWalk line={walk.line} relay={walk.relay} voiceWorker={meetingVoiceWorker} onOut={setOver}/>
}
function destination() {
  switch(location.pathname) {
    case '/walk': return <GuestPage/>
    case '/book': return <Booking/>
    case '/appointment': return <Appointment room={token=><ConfirmedGuest token={token}/>}/>
    case '/meet/link':
    case '/meet/settings': return <MeetingSettings/>
    default: return <Showcase/>
  }
}

const mount = document.getElementById('app')
if (mount) createRoot(mount).render(
  <StrictMode>
    <MutinyThemeProvider presentation="standalone" initialStudioPreset="mutiny" hostVars={mutinyToShadcnVars} initialColorScheme={location.pathname === '/book' || location.pathname === '/appointment' ? 'dark' : 'system'} applyToDocument
      className="flex h-dvh min-h-0 w-full flex-col overflow-hidden bg-(--mutiny-surface) text-(--mutiny-text)">
      <TooltipProvider><Overlays>{destination()}</Overlays></TooltipProvider>
      <Toaster />
    </MutinyThemeProvider>
  </StrictMode>,
)
