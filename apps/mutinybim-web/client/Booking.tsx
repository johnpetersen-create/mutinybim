import { useRef, useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { z } from 'zod'
import { ArrowRight, Check, ChevronLeft, ChevronRight, Clock, Globe, Video, X } from 'lucide-react'
import { Button, Card, Input, Label, MutinyWordmark, NativeSelect } from '@permitzip/bim-ui'
import { readAnswer } from '@permitzip/bim-editor/contracts/read-answer'
import GuestWalk, { frozenWalk } from '@permitzip/bim-editor/editor/walk/GuestWalk'
import { GUEST_CLOSED, joined } from '../src/walk-contract'
import { lobbyInfo, publicInfo, slotAnswer, slides, type Slide } from '../src/booking-contract'
import { ask, key, message, ok, postBooking } from './booking-api'

type Info = z.infer<typeof publicInfo>
const line = 'flex flex-wrap items-center gap-2'
const muted = 'text-sm text-(--mutiny-muted)'
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
function color(info: Info): CSSProperties {
  const accent = info.brand.accent
  if (!accent) return {}
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((k) => Math.pow(parseInt(accent.slice(k, k + 2), 16) / 255, 2.2))
  return {
    '--mutiny-accent': accent,
    '--mutiny-accent-foreground':
      0.213 * r + 0.715 * g + 0.072 * b > 0.18 ? 'var(--mutiny-paper-text)' : 'var(--mutiny-paper)',
  } as CSSProperties
}
function Brand({ info }: { info: Info }) {
  return (
    <>
      <div className={line}>
        {info.brand.picture ? (
          <img className="max-h-14 max-w-52 object-contain" alt={info.brand.name} src={info.brand.picture} />
        ) : (
          <MutinyWordmark className="h-5" />
        )}
        <span className="ml-auto text-sm font-medium">{info.brand.name}</span>
      </div>
      <div className="mt-6 flex items-center gap-2 text-xs font-semibold tracking-widest uppercase">
        <span className="size-2 rounded-full bg-(--mutiny-accent)" />
        {info.title}
      </div>
      <h1 className="my-3 text-3xl font-semibold tracking-tight xl:text-4xl">{info.project}</h1>
      <div className={line + ' mb-5 gap-x-5 text-sm'}>
        <span className={line}>
          <Clock size={16} />
          {info.minutes} min
        </span>
        <span className={line}>
          <Video size={17} /> Mutiny Meet
        </span>
      </div>
    </>
  )
}

const panel =
  'relative flex h-[36svh] min-h-60 w-full shrink-0 flex-col overflow-hidden md:h-full md:min-h-0 md:w-auto md:flex-1'
function Gallery({ info }: { info: Info }) {
  const [photos, setPhotos] = useState<Slide[]>([])
  const [error, tell] = useState('')
  const [index, show] = useState(0)
  const touch = useRef<number | null>(null)
  useEffect(() => {
    let gone = false
    void ask({ action: 'pictures', key }, z.object({ slides }))
      .then((r) => {
        if (!gone) setPhotos(r.slides)
      })
      .catch((e) => {
        if (!gone) tell(message(e))
      })
    return () => {
      gone = true
    }
  }, [])
  const count = photos.length + Number(info.revision !== null)
  const current = photos[index] ?? photos[0]
  const step = (n: number) => show((index + n + count) % count)
  if (info.revision !== null && ((index === photos.length && photos.length > 0) || error)) {
    return (
      <Preview
        revision={info.revision}
        wireframe={!!info.wireframe}
        back={photos.length ? () => show(photos.length - 1) : undefined}
      />
    )
  }
  return (
    <section
      aria-label="Project images"
      className={panel + ' touch-pan-y bg-(--mutiny-panel)'}
      onTouchStart={(e) => {
        touch.current = e.touches[0]?.clientX ?? null
      }}
      onTouchEnd={(e) => {
        const end = e.changedTouches[0]?.clientX
        if (current && touch.current !== null && end !== undefined && Math.abs(touch.current - end) > 45)
          step(end < touch.current ? 1 : -1)
        touch.current = null
      }}
    >
      {!current ? (
        <p className="m-auto" role="status">
          {error || 'Opening project images…'}
        </p>
      ) : (
        <>
          <img
            className="absolute inset-0 h-full w-full object-contain"
            src={current.image}
            alt={current.caption || info.project + ' · ' + current.label}
          />
          <div
            aria-live="polite"
            className="absolute top-4 left-4 max-w-[85%] rounded-(--mutiny-radius) bg-(--mutiny-panel)/95 px-4 py-2 text-sm"
          >
            <strong>{current.label}</strong> {current.caption}
          </div>
          {count > 1 && (
            <div className="absolute right-4 bottom-4 left-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 rounded-full bg-(--mutiny-panel)/95 p-1 text-sm">
                <Button
                  className="size-10 rounded-full"
                  aria-label="Previous view"
                  variant="ghost"
                  onClick={() => step(-1)}
                >
                  <ChevronLeft />
                </Button>
                {index + 1} / {count}
                <Button className="size-10 rounded-full" aria-label="Next view" variant="ghost" onClick={() => step(1)}>
                  <ChevronRight />
                </Button>
              </div>
              {info.revision !== null && (
                <Button variant="outline" className="h-11 rounded-full" onClick={() => show(photos.length)}>
                  {info.wireframe ? 'Explore wireframe' : 'View 3D tour'}
                  <ArrowRight />
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}
function Preview({
  revision,
  wireframe,
  back,
}: {
  revision: number
  wireframe: boolean
  back?: (() => void) | undefined
}) {
  const [snapshot, setSnapshot] = useState<z.infer<typeof frozenWalk>>()
  const [error, problem] = useState('')
  const [walking, walk] = useState(false)
  // Enter Walk with the loaded viewer. Restore the authored arrival when leaving.
  const [visit, reset] = useState(0)
  const [attempt, retry] = useState(0)
  const enter = useCallback(() => walk(true), [])
  useEffect(() => {
    const abort = new AbortController()
    void readAnswer(postBooking({ action: 'scene', key }, abort.signal), frozenWalk, 'load this project')
      .then((scene) => {
        if (!abort.signal.aborted) {
          setSnapshot(scene)
          problem('')
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) problem(message(e))
      })
    return () => abort.abort()
  }, [revision, attempt])
  return (
    <section aria-label="Project preview" className={walking ? 'fixed inset-0 z-50 flex flex-col' : panel}>
      {error ? (
        <div className="m-auto p-5 text-center">
          <p role="alert">{error}</p>
          <Button variant="outline" onClick={() => retry((n) => n + 1)}>
            Retry preview
          </Button>
        </div>
      ) : snapshot ? (
        <Scene
          wireframe={wireframe}
          key={visit + String(wireframe)}
          snapshot={snapshot}
          enter={walking ? undefined : enter}
        />
      ) : (
        <p role="status" className="m-auto">
          Opening the 3D model…
        </p>
      )}
      {back && !walking && (
        <Button variant="outline" className="absolute top-4 left-1/2 z-10 -translate-x-1/2 rounded-full" onClick={back}>
          <ChevronLeft /> Images
        </Button>
      )}
      {walking && (
        <Button variant="outline" className="absolute top-4 left-4 z-50" onClick={() => { reset(n => n + 1); walk(false) }}>
          <X /> Back to booking
        </Button>
      )}
    </section>
  )
}
function Scene({
  snapshot,
  enter,
  wireframe,
}: {
  wireframe: boolean
  snapshot: z.infer<typeof frozenWalk>
  enter: (() => void) | undefined
}) {
  const [error, problem] = useState('')
  const current = useMemo(
    () => ({
      frozen: snapshot,
      url: '',
      protocols: [],
      closedCode: GUEST_CLOSED,
      meshFile: (digest: string, signal: AbortSignal) => postBooking({ action: 'scene', key, digest }, signal),
    }),
    [snapshot],
  )
  return error ? (
    <p role="alert">{error}</p>
  ) : (
    <GuestWalk wireframe={wireframe} line={current} onWalk={enter} onOut={problem} />
  )
}

const stamp = (time: number, zone: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(undefined, { timeZone: zone, ...opts }).format(time)
const summary = (time: number, zone: string) =>
  stamp(time, zone, { dateStyle: 'full', timeStyle: 'short' }) + ' · ' + zone

function Schedule({ info }: { info: Info }) {
  const [week, turn] = useState(0)
  const [refresh, retry] = useState(0)
  const [zone, pickZone] = useState(localZone)
  const [times, setTimes] = useState<number[]>()
  const [selected, select] = useState('')
  const [time, choose] = useState<number>()
  const [step, go] = useState<'time' | 'details' | 'confirmed'>('time')
  const [problem, tell] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    let stopped = false
    setTimes(undefined)
    select('')
    choose(undefined)
    tell('')
    void ask({ action: 'slots', key, week }, slotAnswer)
      .then((r) => {
        if (!stopped) setTimes(r.times)
      })
      .catch((e) => {
        if (!stopped) tell(message(e))
      })
    return () => {
      stopped = true
    }
  }, [week, refresh])
  const slots = useMemo(() => {
    const days = new Map<string, number[]>()
    const fmt = new Intl.DateTimeFormat(undefined, { timeZone: zone, month: 'short', day: 'numeric', year: 'numeric' })
    for (const t of times ?? []) {
      const date = fmt.format(t)
      if (!days.has(date)) days.set(date, [])
      days.get(date)?.push(t)
    }
    return days
  }, [times, zone])
  const day = selected || [...slots.keys()][0] || ''
  const open = slots.get(day) ?? []
  const fmt = new Intl.DateTimeFormat(undefined, { timeZone: zone, hour: 'numeric', minute: '2-digit' })
  const labels = open.map((t) => fmt.format(t))
  const repeated = new Set(labels).size !== labels.length
  const first = times?.[0]
  const changeWeek = (k: number) => {
    turn(k)
    setTimes(undefined)
  }
  if (step === 'confirmed' && time)
    return (
      <div role="status" className="flex flex-col gap-4">
        <Check />
        <h2 className="text-2xl font-semibold">You’re booked</h2>
        <p>{summary(time, zone)}</p>
        <p>Check your email for the invitation and your private Mutiny Meet link.</p>
      </div>
    )
  if (step === 'details' && time)
    return (
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          wait(true)
          tell('')
          void ask(
            { action: 'reserve', key, time, email: String(f.get('email')).trim(), name: String(f.get('name')).trim() },
            ok,
          )
            .then(() => go('confirmed'))
            .catch((e) => tell(message(e)))
            .finally(() => wait(false))
        }}
      >
        <Button
          type="button"
          variant="ghost"
          className="self-start"
          disabled={busy}
          onClick={() => {
            go('time')
            retry((n) => n + 1)
          }}
        >
          <ChevronLeft /> Change time
        </Button>
        <p>{summary(time, zone)}</p>
        <Label>
          Your name
          <Input className="mt-2 h-11" name="name" autoComplete="name" maxLength={40} required />
        </Label>
        <Label>
          Email
          <Input type="email" className="mt-2 h-11" name="email" autoComplete="email" required />
        </Label>
        <Button className="h-12" disabled={busy}>
          {busy ? 'Checking availability…' : 'Book meeting'}
        </Button>
        {problem && <p role="alert">{problem}</p>}
      </form>
    )
  return (
    <div className="flex flex-col gap-4">
      <div className={line + ' justify-between'}>
        <h2 className="text-xl font-semibold">Choose a time</h2>
        <div className={line}>
          <Button
            aria-label="Previous week"
            variant="ghost"
            size="icon"
            disabled={!week}
            onClick={() => changeWeek(week - 1)}
          >
            <ChevronLeft />
          </Button>
          <Button
            aria-label="Next week"
            variant="ghost"
            size="icon"
            disabled={(week + 1) * 7 > info.days}
            onClick={() => changeWeek(week + 1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      {first !== undefined && (
        <>
          <p className="font-medium">{stamp(open[0] ?? first, zone, { month: 'long', year: 'numeric' })}</p>
          <div className="flex flex-wrap gap-1">
            {[...slots].map(([d, items]) => (
              <Button
                key={d}
                aria-label={d}
                aria-pressed={d === day}
                variant={day === d ? 'default' : 'ghost'}
                className="h-16 min-w-11 flex-1 flex-col gap-0 px-1"
                onClick={() => {
                  select(d)
                  choose(undefined)
                }}
              >
                <span className="text-xs">{stamp(items[0] ?? first, zone, { weekday: 'short' })}</span>
                <span className="text-xl">{stamp(items[0] ?? first, zone, { day: 'numeric' })}</span>
              </Button>
            ))}
          </div>
        </>
      )}
      <div className="flex items-center gap-2">
        <Globe size={16} />
        <NativeSelect
          aria-label="Time zone"
          className="min-w-0 flex-1"
          value={zone}
          onChange={(e) => {
            pickZone(e.target.value)
            select('')
            choose(undefined)
          }}
        >
          {[...new Set([localZone, info.zone, ...Intl.supportedValuesOf('timeZone')])].map((z) => (
            <option key={z}>{z}</option>
          ))}
        </NativeSelect>
      </div>
      {problem ? (
        <>
          <p role="alert">{problem}</p>
          <Button variant="outline" onClick={() => retry((n) => n + 1)}>
            Retry
          </Button>
        </>
      ) : !times ? (
        <p role="status">Checking availability…</p>
      ) : !times.length ? (
        <p>No openings this week.</p>
      ) : (
        <>
          <div className="grid max-h-48 grid-cols-2 gap-2 overflow-auto">
            {open.map((t, i) => (
              <Button
                key={t}
                aria-pressed={time === t}
                className="h-11"
                variant={time === t ? 'default' : 'outline'}
                onClick={() => choose(t)}
              >
                {repeated
                  ? stamp(t, zone, { hour: 'numeric', minute: '2-digit', timeZoneName: 'shortOffset' })
                  : labels[i]}
              </Button>
            ))}
          </div>
          <Button className="h-12 text-base" disabled={!time} onClick={() => go('details')}>
            Continue <ArrowRight />
          </Button>
        </>
      )}
    </div>
  )
}

export function Booking() {
  const [info, set] = useState<Info>()
  const [error, tell] = useState('')
  useEffect(() => {
    let stopped = false
    let loading = false
    async function load() {
      if (loading || stopped) return
      loading = true
      try {
        const response = await postBooking({ action: 'info', key })
        // A transient refresh failure must not erase a form, a confirmation or an active walk.
        if (!stopped && response.status === 404) set(undefined)
        const next = await readAnswer(response, publicInfo, 'load this invitation')
        if (!stopped) {
          set(next)
          tell('')
        }
      } catch (e) {
        if (!stopped) tell(message(e))
      } finally {
        loading = false
      }
    }
    void load()
    const timer = setInterval(() => {
      if (!document.hidden) void load()
    }, 30000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [])
  if (!info)
    return (
      <p className="m-auto p-6" role="status">
        {error || 'Opening your invitation…'}
      </p>
    )
  return (
    <div style={color(info)} className="flex h-dvh min-h-0 flex-col overflow-auto md:flex-row md:overflow-hidden">
      <aside
        className={
          'flex shrink-0 flex-col justify-center gap-2 p-6 max-md:order-2 md:h-full md:justify-start md:overflow-auto md:p-9 xl:p-12 ' +
          (!info.gallery && info.revision === null ? 'mx-auto w-full max-w-lg' : 'md:w-1/3 md:min-w-96')
        }
      >
        <div className="my-auto break-words">
          <Brand info={info} />
          <div className="mt-5 border-t border-(--mutiny-border) pt-5">
            <Schedule info={info} key={info.minutes + info.zone} />
          </div>
        </div>
      </aside>
      {info.gallery ? (
        <Gallery info={info} key={info.gallery} />
      ) : (
        info.revision !== null && <Preview revision={info.revision} wireframe={!!info.wireframe} />
      )}
    </div>
  )
}

export function Appointment({ room }: { room: (token: string) => ReactNode }) {
  const [info, set] = useState<z.infer<typeof lobbyInfo>>()
  const [error, tell] = useState('')
  const [session, enter] = useState('')
  const [waiting, wait] = useState(false)
  useEffect(() => {
    void ask({ action: 'lobby', key }, lobbyInfo)
      .then(set)
      .catch((e) => tell(message(e)))
  }, [])
  if (!info) return <p className="m-auto p-5">{error || 'Opening lobby…'}</p>
  if (session) return room(session)
  return (
    <main className="flex min-h-0 flex-1 overflow-auto p-5" style={color(info)}>
      <Card className="m-auto w-full max-w-lg p-6">
        <Brand info={info} />
        <p>{summary(info.start, localZone)}</p>
        {info.host ? (
          <Button
            disabled={waiting}
            onClick={() => {
              const destination = info.host
              if (!destination) return
              wait(true)
              tell('')
              void ask({ action: 'start', key }, ok)
                .then(() => location.assign(destination))
                .catch((e) => {
                  tell(message(e))
                  wait(false)
                })
            }}
          >
            Start Mutiny Meet
          </Button>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              wait(true)
              tell('')
              void ask({ action: 'join', name: String(new FormData(e.currentTarget).get('name')), key }, joined)
                .then((r) => enter(r.session))
                .catch((e) => tell(message(e)))
                .finally(() => wait(false))
            }}
          >
            <Label>
              Display name
              <Input className="mt-2" required maxLength={40} name="name" />
            </Label>
            <p className={muted}>
              Join when your host is present, from five minutes before the start. Everyone in the room sees your name.{' '}
              {info.direct ? 'Direct voice connections can reveal your IP address to other participants.' : ''}
            </p>
            <Button disabled={waiting}>Join Mutiny Meet</Button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </Card>
    </main>
  )
}
