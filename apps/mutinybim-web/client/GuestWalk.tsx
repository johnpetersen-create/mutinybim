import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowDown, ArrowUp, ArrowRight, CircleHelp, Footprints, Home, Users, X } from 'lucide-react'
import { Button, Card, CardDescription, CardTitle, Input, Label, MutinyThemeProvider, Spinner } from '@permitzip/bim-ui'
import { readAnswer } from '@permitzip/bim-editor/contracts/read-answer'
import { GAME_WALK_HELP } from '@permitzip/bim-viewer-3d/walk-keys'
import type { mountWalkScene } from '@permitzip/bim-viewer-3d/walk-scene'
import { attendance, guestName, walkKey, walkStart } from '../src/walk-contract'

const invite = walkKey.safeParse(location.hash.slice(1))
const ended = 'This walkthrough has ended. Ask the host for a new link.'
type Scene = Awaited<ReturnType<typeof mountWalkScene>>
type Admission = { session: string; bytes: ArrayBuffer; start: ReturnType<typeof walkStart.parse> }

function post(action: 'join' | 'pulse', body: unknown, leaving = false) {
  return fetch('/api/walk/' + action, {
    method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body), keepalive: leaving, signal: AbortSignal.timeout(action === 'join' ? 90000 : 8000),
  })
}

function Walk({ admission, finish }: { admission: Admission; finish: (message: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const scene = useRef<Scene | null>(null)
  const [ready, setReady] = useState(false)
  const [help, setHelp] = useState(true)
  const [flying, setFlying] = useState(false)
  const [paused, setPaused] = useState(false)
  const [others, setOthers] = useState(0)

  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    let expiry: ReturnType<typeof setTimeout>
    const { session, bytes, start } = admission
    const loader = import('@permitzip/bim-viewer-3d/walk-scene')
    async function pulse() {
      if (!live || !scene.current) return
      const pose = scene.current.walk.pose()
      // Esc pauses local control. Keep the last shared position until resume or leave.
      if (pose) last = pose
      try {
        const response = await post('pulse', { session, pose: last })
        if (!live) return
        if (response.status === 410) return finish(ended)
        const { peers, remainingMs } = await readAnswer(response, attendance, 'stay in the walkthrough')
        if (!live) return
        clearTimeout(expiry)
        expiry = setTimeout(() => finish(ended), remainingMs)
        scene.current?.receive(peers)
        setReady(true)
        timer = setTimeout(() => void pulse(), document.hidden ? 3000 : 500)
      } catch {
        if (live) finish('The connection was lost. Reopen your link to join again.')
      }
    }
    let last: ReturnType<Scene['walk']['pose']> = null
    async function open() {
      const { mountWalkScene } = await loader
      if (!live || !canvas.current) return
      const view = await mountWalkScene(canvas.current, bytes, {
        start, onExit: () => setPaused(true), onCount: setOthers, onFlight: setFlying,
      })
      if (!live) return view.dispose()
      scene.current = view
      await pulse()
    }
    void open().catch(() => { if (live) finish('Couldn’t display this building. Try a browser with WebGL enabled.') })
    return () => {
      live = false
      clearTimeout(timer)
      clearTimeout(expiry)
      scene.current?.dispose()
      scene.current = null
      void post('pulse', { session, pose: null }, true).catch(() => { /* Inactive guests also time out. */ })
    }
  }, [admission, finish])

  return <>
    <header className="flex min-h-12 shrink-0 items-center gap-1 border-b border-(--mutiny-border) bg-(--mutiny-panel) px-2 sm:gap-3 sm:px-4">
      <img src="/assets/bim-ui/mutiny-icon.svg" alt="Mutiny" className="size-6" />
      <strong className="hidden text-sm sm:block">Guest walkthrough</strong>
      <span className="mr-auto flex items-center gap-1 text-sm text-(--mutiny-muted)"><Users size={16} /> {others + 1} here</span>
      {flying && <span className="text-xs">Flying</span>}
      <Button size="sm" variant="ghost" onClick={() => { scene.current?.reset(); setPaused(false); canvas.current?.focus() }}><Home /> Start over</Button>
      <Button size="sm" variant="ghost" aria-expanded={help} onClick={() => { setHelp(!help); canvas.current?.focus() }}><CircleHelp /> Tips</Button>
      <Button size="sm" variant="outline" onClick={() => finish('You left the walkthrough.')}>Leave</Button>
    </header>
    <main className="relative min-h-0 flex-1">
      <canvas ref={canvas} tabIndex={0} aria-label="Building walkthrough" className="block size-full touch-none outline-none" />
      {!ready ? <div role="status" className="absolute inset-0 grid place-content-center bg-(--mutiny-surface)"><Spinner /> Opening the building…</div>
      : paused ? <div className="absolute inset-0 grid place-items-center">
        <Button onClick={() => { scene.current?.resume(); setPaused(false) }}>Resume walkthrough</Button>
      </div> : <>
        {help && <Card className="pointer-events-none absolute bottom-12 left-1/2 w-max max-w-[90%] -translate-x-1/2 gap-1 py-3 pr-12 text-sm shadow-lg pointer-coarse:bottom-32">
          <strong className="flex items-center gap-2"><Footprints size={16} /> {flying ? 'You’re flying' : 'Explore at your own pace'}</strong>
          <p className="pointer-coarse:hidden">Move the mouse to look. Hold near any edge to keep turning. Move back to the middle to stop.</p>
          <p className="hidden pointer-coarse:block">Swipe to look around. Hold the arrows to walk.</p>
          <p className="pointer-coarse:hidden">{flying ? GAME_WALK_HELP.flight : `${GAME_WALK_HELP.ground} · ${GAME_WALK_HELP.sprint} to run · ${GAME_WALK_HELP.crouch} to crouch`}</p>
          <Button aria-label="Hide tips" className="pointer-events-auto absolute top-2 right-2" size="icon-sm" variant="ghost"
            onClick={() => { setHelp(false); canvas.current?.focus() }}><X /></Button>
        </Card>}
        <div className="absolute bottom-6 left-6 hidden gap-2 pointer-coarse:flex">
          {(['forward', 'back'] as const).map(direction => <Button key={direction} size="lg" aria-label={'Walk ' + direction} className="touch-none"
            onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); scene.current?.walk.holdDirection(direction, true) }}
            onLostPointerCapture={() => scene.current?.walk.holdDirection(direction, false)}>
            {direction === 'forward' ? <ArrowUp /> : <ArrowDown />}
          </Button>)}
        </div>
      </>}
    </main>
  </>
}

function GuestWalk() {
  const [name, setName] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState(invite.success ? '' : 'This link is incomplete. Ask the host to copy it again.')
  const [admission, setAdmission] = useState<Admission | null>(null)
  async function join() {
    const parsed = guestName.safeParse(name)
    if (!parsed.success || !invite.success) return setError('Enter your name to join.')
    setLoading(true)
    setError('')
    try {
      const response = await post('join', { key: invite.data, name: parsed.data })
      if (response.status === 410) return setMessage(ended)
      if (!response.ok) {
        await readAnswer(response, attendance, 'join the walkthrough')
        return
      }
      const session = walkKey.parse(response.headers.get('x-walk-session'))
      const start = walkStart.parse(JSON.parse(response.headers.get('x-walk-start') ?? 'null'))
      setAdmission({ session, start, bytes: await response.arrayBuffer() })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t join. Check your connection and try again.')
    } finally { setLoading(false) }
  }
  useEffect(() => { if (message) setAdmission(null) }, [message])
  if (admission && !message) return <Walk admission={admission} finish={setMessage} />
  return <main className="grid min-h-dvh place-items-center overflow-auto px-5">
    <Card className="w-full max-w-sm gap-5 p-7 shadow-sm">
      <div className="flex items-center gap-2 text-sm font-semibold"><img src="/assets/bim-ui/mutiny-icon.svg" alt="" className="size-7" /> MutinyBIM</div>
      {message ? <CardTitle role="status">{message}</CardTitle> : <>
        <div className="space-y-2">
          <CardTitle className="text-2xl">Walk through the building</CardTitle>
          <CardDescription>Stay on your call for audio. Other guests can see your name and where you walk. No account needed.</CardDescription>
        </div>
        <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); void join() }}>
          <Label htmlFor="name">Your name</Label>
          <Input autoFocus id="name" required maxLength={40} autoComplete="given-name" value={name} onChange={e => setName(e.target.value)} />
          {error && <p role="alert" className="text-sm">{error}</p>}
          <Button disabled={loading || !name.trim()} type="submit">{loading ? <><Spinner /> Loading building…</> : <>Enter walkthrough <ArrowRight /></>}</Button>
        </form>
      </>}
    </Card>
  </main>
}

const mount = document.getElementById('app')
if (mount) createRoot(mount).render(
  <MutinyThemeProvider presentation="standalone" initialStudioPreset="mutiny" initialColorScheme="system" applyToDocument
    className="flex h-dvh flex-col overflow-hidden bg-(--mutiny-surface) text-(--mutiny-text)">
    <GuestWalk />
  </MutinyThemeProvider>,
)
