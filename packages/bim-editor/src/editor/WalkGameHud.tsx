'use client'

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import X from 'lucide-react/icons/x'
import { walkGameStartles, walkRoleOf, type UnitSystem, type WalkGame, type WalkGameRoleReport, type WalkGameStatus } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, Switch } from '@permitzip/bim-ui'
import type { ModelViewer3D, WalkGameControls, WalkGameView } from '@permitzip/bim-viewer-3d'
import type { WalkGames as Games } from './walk/use-walk-games'
import { useWalkControlsHidden } from './walk-controls-hidden'

const MM_PER_FT = 304.8

/** 0:07, 12:30. */
export function clockText(seconds: number): string {
  // Frames added up can land a hair under a whole second.
  const whole = Math.max(0, Math.floor(seconds + 1e-6))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/** How far someone walked, to the whole foot or metre: "214 m". */
export function walkedText(mm: number, units: UnitSystem): string {
  return units === 'metric' ? `${Math.round(mm / 1000)} m` : `${Math.round(mm / MM_PER_FT)} ft`
}

/** Whoever asks their computer for less motion gets a gentle game unless they say otherwise. */
const wantsLessMotion = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** How long the whole card shows after something happens in a game. */
const QUIET_AFTER_MS = 6000

const ENDED = { playing: 'Playing', complete: 'Finished', lost: 'Game over', time_up: "Time's up" } as const

function RoleTable({ roles, units }: { readonly roles: readonly WalkGameRoleReport[]; readonly units: UnitSystem }) {
  const cell = 'py-1 pl-3 text-right tabular-nums'
  return (
    <table className="w-full text-xs">
      <thead className="text-(--mutiny-muted)">
        <tr>
          <th scope="col" className="py-1 text-left font-medium">Role</th>
          {['Done', 'Walked', 'Walking', 'Working', 'Waiting'].map((heading) => <th key={heading} scope="col" className="py-1 pl-3 text-right font-medium">{heading}</th>)}
        </tr>
      </thead>
      <tbody>
        {roles.map((role) => (
          <tr key={role.id} className="border-t border-(--mutiny-border)">
            <th scope="row" className="max-w-32 truncate py-1 text-left font-medium">{role.name}{role.npc ? ' (NPC)' : ''}</th>
            <td className={cell}>{role.done} of {role.objectives}</td>
            <td className={cell}>{walkedText(role.walkedMm, units)}</td>
            <td className={cell}>{clockText(role.walkingSeconds)}</td>
            <td className={cell}>{clockText(role.workingSeconds)}</td>
            <td className={cell}>{clockText(role.waitingSeconds)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** One round of a game with several ways to win it, as it ended. */
interface Tried { readonly way: string; readonly status: WalkGameStatus }

/** What each round took, one under the other: the same job done on the roof and from inside. */
function TriedTable({ tried }: { readonly tried: readonly Tried[] }) {
  const counters = tried[0]?.status.counters.filter((c) => c.label) ?? []
  const cell = 'py-1 pl-3 text-right tabular-nums'
  return (
    <table className="w-full text-xs" data-testid="walk-game-tried">
      <thead className="text-(--mutiny-muted)">
        <tr>
          <th scope="col" className="py-1 text-left font-medium">How</th>
          {counters.map((c) => <th key={c.id} scope="col" className="py-1 pl-3 text-right font-medium">{c.label}</th>)}
          <th scope="col" className="py-1 pl-3 text-right font-medium">Time</th>
        </tr>
      </thead>
      <tbody>
        {tried.map(({ way, status }, i) => (
          // Rounds only ever join the end.
          <tr key={i} className="border-t border-(--mutiny-border)">
            <th scope="row" className="break-words py-1 text-left font-medium">{way}</th>
            {counters.map((c) => <td key={c.id} className={cell}>{status.counters.find(({ id }) => id === c.id)?.value ?? 0}</td>)}
            <td className={cell}>{clockText(status.elapsedSeconds)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

type Stops = NonNullable<WalkGameStatus['stops']>

/** The list as text, with what is in the way by id, for whoever fixes the design from it. */
export function stopsText(stops: Stops): string {
  return stops.map(({ say, elementIds = [], elementsMore, foundAtSeconds, checked }) => `- ${say}${checked === false || foundAtSeconds !== null ? '' : ' (nobody tried it)'}${elementIds.length > 0 ? ` In the way: ${elementIds.join(', ')}${elementsMore ? ` and ${elementsMore} more` : ''}.` : ''}`).join('\n')
}

function StopList({ stops }: { readonly stops: Stops }) {
  const [copied, setCopied] = useState(false)
  const lists = [
    ['What stopped you', stops.filter((s) => s.checked !== false && s.foundAtSeconds !== null)],
    ['Also in the way, and not tried', stops.filter((s) => s.checked !== false && s.foundAtSeconds === null)],
    // Neither passed nor failed.
    ["Couldn't be checked", stops.filter((s) => s.checked === false)],
  ] as const
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="walk-game-stops">
      {lists.map(([heading, list]) => list.length > 0 && (
        <section key={heading} aria-label={heading}>
          <h4 className="font-medium">{heading}</h4>
          <ul className="list-disc pl-4">{list.map((s) => <li key={s.id} className="break-words">{s.say}</li>)}</ul>
        </section>
      ))}
      <Button size="sm" variant="ghost" className="self-start" onClick={() => { void navigator.clipboard?.writeText(stopsText(stops)).then(() => setCopied(true), () => setCopied(false)) }}>{copied ? 'Copied' : 'Copy this list'}</Button>
    </div>
  )
}

/** Everyone's own score, best first, in a game that keeps people's apart: "You", or their role and which of several they were. */
function standingsOf({ each = {}, roles }: WalkGameStatus, seat: string | null) {
  return Object.entries(each).map(([id, own]) => {
    const role = walkRoleOf(id)
    return { id, own, name: id === seat ? 'You' : `${roles.find((r) => r.id === role)?.name ?? role} ${id.slice(role.length + 1)}`.trim() }
  }).sort((a, b) => (b.own.score ?? 0) - (a.own.score ?? 0))
}

function Standings({ people, counters }: { readonly people: ReturnType<typeof standingsOf>; readonly counters: WalkGameStatus['counters'] }) {
  const kept = [...counters.filter((c) => c.label && people.some(({ own }) => own[c.id] !== undefined)), ...(people.some(({ own }) => own.score !== undefined) ? [{ id: 'score', label: 'Points' }] : [])]
  return (
    <table className="w-full text-xs" data-testid="walk-game-standings">
      <thead className="text-(--mutiny-muted)">
        <tr>
          <th scope="col" className="py-1 text-left font-medium">Player</th>
          {kept.map((c) => <th key={c.id} scope="col" className="py-1 pl-3 text-right font-medium">{c.label}</th>)}
        </tr>
      </thead>
      <tbody>
        {people.map(({ id, name, own }) => (
          <tr key={id} className="border-t border-(--mutiny-border)">
            <th scope="row" className="max-w-32 truncate py-1 text-left font-medium">{name}</th>
            {kept.map((c) => <td key={c.id} className="py-1 pl-3 text-right tabular-nums">{Math.round((own[c.id] ?? 0) * 100) / 100}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Playing({ game, view, softer, leave, onPlay, onEnd }: { readonly game: WalkGame; readonly view: WalkGameView; readonly leave: ReactNode; /** Their own choice of a gentle game, where one can startle. */ readonly softer: ReactNode; readonly onPlay: (() => void) | null; readonly onEnd: () => void }) {
  const { status, role, seat, lastPenalty, said, others, waits } = view
  // What this person has of their own, in a game that keeps people's apart.
  const own = seat === null ? undefined : status.each?.[seat]
  const mine = role === null ? status.objectives : status.objectives.filter((o) => o.role === role)
  const open = mine.filter((o) => o.state === 'open')
  const later = mine.filter((o) => o.state === 'waiting').length
  const nameOf = (id: string) => status.roles.find((r) => r.id === id)?.name ?? id
  const carrying = seat === null ? undefined : status.carrying[seat]
  const handles = carrying && game.items?.some(item => item.name === carrying && item.toss?.handling)
  const counters = status.counters.filter((c) => c.label)
  // Whoever plays needs to see where they are going: with nothing new, only the clock and what to do now stay.
  const news = [open.map((o) => o.id).join(), counters.map((c) => c.value).join(), carrying, lastPenalty?.label, said.length].join('|')
  const [quiet, setQuiet] = useState(false)
  const [held, setHeld] = useState(false)
  useEffect(() => {
    setQuiet(false)
    if (held || role === null) return
    const timer = setTimeout(() => setQuiet(true), QUIET_AFTER_MS)
    return () => clearTimeout(timer)
  }, [news, held, role])
  return (
    <Card className="pointer-events-auto w-72 gap-2 p-3" data-testid="walk-game-playing" onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <CardHeader className="flex-row items-center gap-2">
        <CardTitle className="min-w-0 flex-1 truncate text-sm">{status.title}</CardTitle>
        <Badge variant="secondary" data-testid="walk-game-score">{own?.score ?? status.score} pts</Badge>
        <span role="timer" className="font-mono text-sm tabular-nums" data-testid="walk-game-clock">{clockText(status.secondsLeft === null ? status.elapsedSeconds : Math.ceil(status.secondsLeft))}</span>
      </CardHeader>
      <CardContent className="gap-1.5">
        {!quiet && <p className="text-xs text-(--mutiny-muted)">
          {role === null ? 'Watching everyone' : `You are the ${nameOf(role)}`}{mine.length > 0 && ` · ${mine.filter((o) => o.state === 'done').length} of ${mine.length} done`}
        </p>}
        {others > 0 && !quiet && <p className="text-xs text-(--mutiny-muted)" data-testid="walk-game-others">{others === 1 ? '1 other person is' : `${others} other people are`} in this round</p>}
        {waits && <p role="status">Every role is taken. You play as soon as one is free.</p>}
        {!quiet && counters.length > 0 && (
          <dl className="flex flex-wrap gap-x-3 gap-y-1 text-xs" data-testid="walk-game-counters">
            {counters.map((c) => <div key={c.id} className="flex gap-1"><dt className="text-(--mutiny-muted)">{c.label}</dt><dd className="tabular-nums">{Math.round((own?.[c.id] ?? c.value) * 100) / 100}</dd></div>)}
          </dl>
        )}
        <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto" aria-label="To do now">
          {open.map((o) => (
            <li key={o.id} className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 break-words">{o.label}</span>
              {role === null && <span className="text-xs text-(--mutiny-muted)">{nameOf(o.role)}</span>}
              {o.progress > 0 && <span className="text-xs tabular-nums text-(--mutiny-muted)">{Math.floor(o.progress * 100)}%</span>}
            </li>
          ))}
        </ul>
        {open.length === 0 && mine.length > 0 && <p>{later > 0 ? 'Waiting for someone else to finish.' : 'All yours are done. Waiting for the others.'}</p>}
        {!quiet && later > 0 && open.length > 0 && <p className="text-xs text-(--mutiny-muted)">{later} more after that</p>}
        {!quiet && carrying && <p className="text-xs text-(--mutiny-muted)">Carrying {carrying}. {handles ? 'Press E while aiming up to shoot, level to pass, down to dribble or at your feet to set down.' : 'Look down and press E to set down.'}</p>}
        {/* Always there, so a screen reader hears what is added to it. */}
        <div role="log" aria-label="What people say" className="flex flex-col gap-1">
          {said.map(({ key, text, from }) => <p key={key} className="break-words">{from !== null && <span className="text-(--mutiny-muted)">{from}: </span>}{text}</p>)}
        </div>
        {lastPenalty && <p className="text-xs text-(--mutiny-danger)" role="status">−{lastPenalty.points} · {lastPenalty.label}</p>}
      </CardContent>
      {!quiet && softer}
      {/* Out of sight, not gone: tabbing to it shows it all again. */}
      <CardFooter className={quiet ? 'sr-only' : undefined}>
        {role === null && others > 0 && !waits
          ? <>{onPlay && <Button size="sm" onClick={onPlay}>Play</Button>}{leave}</>
          : <Button size="sm" variant="ghost" onClick={onEnd}>{others > 0 ? 'Sit out' : 'Stop game'}</Button>}
      </CardFooter>
    </Card>
  )
}

/** The game saved on the open view, while walking: pick a role, play, and see what the run cost each role. Everything a game says is drawn as text. */
export function WalkGameHud({ viewer, game, viewId, units, onRound, onLeave = null }: { /** Told when a round begins on this screen, and when it is over. */ readonly onRound?: (on: boolean) => void; /** Set when the game was brought into a walk from another view: go on walking without it. */ readonly onLeave?: (() => void) | null; readonly viewer: ModelViewer3D; readonly game: WalkGame; /** The view it is saved on, which everyone in the walk plays one round of. */ readonly viewId?: string; readonly units: UnitSystem }) {
  const [view, setView] = useState<WalkGameView | null>(null)
  /** Choosing a role over a round that ended, which stays everyone's. */
  const [choosing, setChoosing] = useState(false)
  const [missing, setMissing] = useState<readonly string[]>([])
  const [gentle, setGentle] = useState(wantsLessMotion)
  const gentleId = useId()
  const controls = useRef<WalkGameControls | null>(null)
  const latest = useRef(game)
  latest.current = game
  /** The game being played, until someone changes it: a script, or a person in the same walk. */
  const playing = useRef(game)
  useEffect(() => {
    playing.current = latest.current
    const started = viewer.startWalkGame(latest.current, setView, viewId) ?? null
    controls.current = started
    setMissing(started?.missing ?? [])
    setView(null)
    return () => {
      started?.dispose()
      controls.current = null
    }
  }, [viewer, viewId])
  useEffect(() => {
    if (!controls.current || playing.current === game) return
    playing.current = game
    setMissing(controls.current.change(game))
  }, [game])

  useEffect(() => { controls.current?.gentle(gentle) }, [gentle, viewer, viewId])

  const phase = view?.status.phase
  // Rounds of a game with several ways to win it, to compare. They last as long as the view is open.
  const [tried, setTried] = useState<readonly Tried[]>([])
  const ended = useRef(view?.status)
  ended.current = view?.status
  useEffect(() => {
    const status = ended.current
    if (phase === undefined || phase === 'playing' || !status?.ways) return
    setTried((before) => [...before, { way: status.ways?.find((w) => w.state === 'done')?.label ?? 'Not done', status }].slice(-6))
  }, [phase])
  useEffect(() => {
    // The buttons to play again need a cursor.
    if (phase !== undefined && phase !== 'playing') document.exitPointerLock?.()
    // Someone else may begin the next round.
    else setChoosing(false)
  }, [phase])

  const inRound = phase === 'playing'
  useEffect(() => {
    if (!inRound) return
    onRound?.(true)
    return () => onRound?.(false)
  }, [inRound, onRound])
  const leave = onLeave && <Button size="sm" variant="ghost" onClick={onLeave}>Leave</Button>

  const begin = (role: string | null) => {
    setChoosing(false)
    controls.current?.begin(role)
  }
  // Whoever comes into a round already on gets a role without choosing one, so it is here to choose all the time.
  const softer = walkGameStartles(game) && (
    <CardContent>
      <label htmlFor={gentleId} className="flex items-center gap-2 text-sm">
        <Switch id={gentleId} checked={gentle} onCheckedChange={setGentle} />
        Gentle: soft sounds, no sudden surprises
      </label>
    </CardContent>
  )
  const end = () => controls.current?.end()
  const things = game.objectives?.length ?? 0, ways = game.ways?.length ?? 0
  const playable = game.roles.filter((role) => !role.npc)
  let body
  if (!view || choosing) {
    body = (
      <Card className="pointer-events-auto w-80 gap-3 p-4" data-testid="walk-game-roles">
        <CardHeader>
          <CardTitle className="break-words text-base">{game.title}</CardTitle>
          {game.intro && <CardDescription className="break-words">{game.intro}</CardDescription>}
          <CardDescription>
            {things > 0 && `${ways > 1 ? `${ways} ways to do it` : `${things} ${things === 1 ? 'thing' : 'things'} to do`}${game.timeLimitSeconds ? ` in ${clockText(game.timeLimitSeconds)}` : ''}. `}
            {things === 0 && game.timeLimitSeconds && `You have ${clockText(game.timeLimitSeconds)}. `}
            {game.roles.length > 1 && "NPCs play the roles you don't take."}
          </CardDescription>
        </CardHeader>
        {missing.length > 0 && (
          <Alert variant="destructive">
            <AlertTitle>Some of this game is missing</AlertTitle>
            <AlertDescription className="break-words">This model has nothing for {missing.slice(0, 5).join(', ')}{missing.length > 5 ? ` and ${missing.length - 5} more` : ''}. You can still play, but whatever needs {missing.length === 1 ? 'it' : 'them'} won&apos;t happen.</AlertDescription>
          </Alert>
        )}
        {softer}
        <CardFooter>
          {playable.map((role) => <Button key={role.id} size="sm" className="max-w-full" onClick={() => begin(role.id)}><span className="truncate">Play {role.name}</span></Button>)}
          <Button size="sm" variant="outline" onClick={() => begin(null)}>Watch</Button>
          {leave}
        </CardFooter>
      </Card>
    )
  } else if (view.status.phase === 'playing') {
    body = <Playing game={game} view={view} softer={softer} leave={leave} onPlay={playable[0] ? () => begin(playable[0]?.id ?? null) : null} onEnd={end} />
  } else {
    const { status } = view
    const late = status.objectives.filter((o) => o.late).length
    const stops = status.stops ?? []
    const cant = status.phase === 'lost' && status.objectives.some((o) => o.state === 'stopped')
    const slips = status.penalties.filter((p) => p.times > 0)
    const people = standingsOf(status, view.seat)
    const mine = view.seat === null ? undefined : status.each?.[view.seat]?.score
    const [first, second] = people
    const ahead = status.phase === 'complete' && first && second && (first.own.score ?? 0) > (second.own.score ?? 0) ? first : null
    body = (
      <Card className="pointer-events-auto w-[26rem] max-w-full gap-3 p-4" role="status" data-testid="walk-game-summary">
        <CardHeader>
          <CardTitle className="break-words text-base">{cant ? "Can't be done" : ENDED[status.phase]}: {status.title}</CardTitle>
          <CardDescription>{ahead && `${ahead.name} came first. ${mine === undefined ? 'Together they' : 'You'} got `}{mine ?? status.score} points in {clockText(status.elapsedSeconds)}{late > 0 ? ` · ${late} late` : ''}</CardDescription>
        </CardHeader>
        <CardContent>
          {tried.length > 0 && <TriedTable tried={tried} />}
          {stops.length > 0 && <StopList stops={stops} />}
          {people.length > 1 && <Standings people={people} counters={status.counters} />}
          {status.objectives.length > 0 && <RoleTable roles={status.roles} units={units} />}
          {slips.length > 0 && <ul className="text-xs text-(--mutiny-muted)">{slips.map((p) => <li key={p.id}>{p.label}: {p.times} × −{p.points}</li>)}</ul>}
        </CardContent>
        <CardFooter>
          <Button size="sm" onClick={() => begin(view.role)}>{view.role === null ? 'Watch again' : 'Play again'}</Button>
          <Button size="sm" variant="outline" onClick={view.others > 0 ? () => setChoosing(true) : end}>Change role</Button>
          {leave}
        </CardFooter>
      </Card>
    )
  }
  return <div className="max-w-full shrink-0">{body}</div>
}

/** The model's games, for someone who walked in from a view without one. It goes away with the walk's keys, or for the rest of this walk. */
function GameOffer({ games: { offer, pick, dismiss } }: { readonly games: Pick<Games, 'offer' | 'pick' | 'dismiss'> }) {
  if (useWalkControlsHidden() || offer.length === 0) return null
  const one = offer.length === 1
  return (
    <Card className="pointer-events-auto relative w-64 max-w-full gap-1 p-2" role="region" aria-label={one ? 'A game to play' : 'Games to play'} data-testid="walk-game-offer">
      {!one && <CardDescription className="px-1 pr-8 text-xs">Games in this model</CardDescription>}
      <Button size="icon-sm" variant="ghost" className="absolute right-1 top-1" aria-label={one ? 'Hide this game for now' : 'Hide games for now'} onClick={dismiss}><X /></Button>
      <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
        {offer.map(({ id, props }) => (
          <li key={id} className={one ? 'flex items-center gap-2 pr-8' : 'flex items-center gap-2'}>
            <span className="min-w-0 flex-1 line-clamp-2 break-words px-1 text-sm" title={props?.walkGame?.title}>{props?.walkGame?.title}</span>
            <Button size="sm" variant="outline" aria-label={`Play ${props?.walkGame?.title ?? ''}`} onClick={() => pick(id)}>Play</Button>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** The game on this screen and, while no round of it is on, the others this model has. Which game that is, `useWalkGames` says. */
export function WalkGames({ viewer, games, units }: { readonly viewer: ModelViewer3D; readonly games: Games; readonly units: UnitSystem }) {
  const { on, pick, leave } = games
  const game = on?.props?.walkGame
  const viewId = on?.id
  const [inRound, setInRound] = useState(false)
  const onRound = useCallback((began: boolean) => {
    setInRound(began)
    // Whoever is in a round stays in it, whatever others start.
    if (began && viewId !== undefined) pick(viewId)
  }, [pick, viewId])
  return (
    <>
      {on && game && <WalkGameHud key={on.id} viewer={viewer} game={game} viewId={on.id} units={units} onRound={onRound} onLeave={leave} />}
      {!(on && inRound) && <GameOffer games={games} />}
    </>
  )
}
