'use client'

import { useEffect, useRef, useState } from 'react'
import type { UnitSystem, WalkGame, WalkGameRoleReport } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@permitzip/bim-ui'
import type { ModelViewer3D, WalkGameControls, WalkGameView } from '@permitzip/bim-viewer-3d'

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

function Playing({ view, onPlay, onEnd }: { readonly view: WalkGameView; readonly onPlay: (() => void) | null; readonly onEnd: () => void }) {
  const { status, role, seat, lastPenalty, said, others, waits } = view
  // What this person has of their own, in a game that keeps people's apart.
  const own = seat === null ? undefined : status.each?.[seat]
  const mine = role === null ? status.objectives : status.objectives.filter((o) => o.role === role)
  const open = mine.filter((o) => o.state === 'open')
  const later = mine.filter((o) => o.state === 'waiting').length
  const nameOf = (id: string) => status.roles.find((r) => r.id === id)?.name ?? id
  const carrying = seat === null ? undefined : status.carrying[seat]
  const counters = status.counters.filter((c) => c.label)
  return (
    <Card className="pointer-events-auto w-72 gap-2 p-3" data-testid="walk-game-playing">
      <CardHeader className="flex-row items-center gap-2">
        <CardTitle className="min-w-0 flex-1 truncate text-sm">{status.title}</CardTitle>
        <Badge variant="secondary" data-testid="walk-game-score">{own?.score ?? status.score} pts</Badge>
        <span role="timer" className="font-mono text-sm tabular-nums" data-testid="walk-game-clock">{clockText(status.secondsLeft === null ? status.elapsedSeconds : Math.ceil(status.secondsLeft))}</span>
      </CardHeader>
      <CardContent className="gap-1.5">
        <p className="text-xs text-(--mutiny-muted)">
          {role === null ? 'Watching everyone' : `You are the ${nameOf(role)}`}{mine.length > 0 && ` · ${mine.filter((o) => o.state === 'done').length} of ${mine.length} done`}
        </p>
        {others > 0 && <p className="text-xs text-(--mutiny-muted)" data-testid="walk-game-others">{others === 1 ? '1 other person is' : `${others} other people are`} in this round</p>}
        {waits && <p role="status">Every role is taken. You play as soon as one is free.</p>}
        {counters.length > 0 && (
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
        {later > 0 && open.length > 0 && <p className="text-xs text-(--mutiny-muted)">{later} more after that</p>}
        {carrying && <p className="text-xs text-(--mutiny-muted)">Carrying: {carrying}. Look down and press E to set it down.</p>}
        {/* Always there, so a screen reader hears what is added to it. */}
        <div role="log" aria-label="What people say" className="flex flex-col gap-1">
          {said.map(({ key, text, from }) => <p key={key} className="break-words">{from !== null && <span className="text-(--mutiny-muted)">{from}: </span>}{text}</p>)}
        </div>
        {lastPenalty && <p className="text-xs text-(--mutiny-danger)" role="status">−{lastPenalty.points} · {lastPenalty.label}</p>}
      </CardContent>
      <CardFooter>
        {role === null && others > 0 && !waits
          ? onPlay && <Button size="sm" onClick={onPlay}>Play</Button>
          : <Button size="sm" variant="ghost" onClick={onEnd}>{others > 0 ? 'Sit out' : 'Stop game'}</Button>}
      </CardFooter>
    </Card>
  )
}

/** The game saved on the open view, while walking: pick a role, play, and see what the run cost each role. Everything a game says is drawn as text. */
export function WalkGameHud({ viewer, game, viewId, units }: { readonly viewer: ModelViewer3D; readonly game: WalkGame; /** The view it is saved on, which everyone in the walk plays one round of. */ readonly viewId?: string; readonly units: UnitSystem }) {
  const [view, setView] = useState<WalkGameView | null>(null)
  /** Choosing a role over a round that ended, which stays everyone's. */
  const [choosing, setChoosing] = useState(false)
  const [missing, setMissing] = useState<readonly string[]>([])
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

  const phase = view?.status.phase
  useEffect(() => {
    // The buttons to play again need a cursor.
    if (phase !== undefined && phase !== 'playing') document.exitPointerLock?.()
    // Someone else may begin the next round.
    else setChoosing(false)
  }, [phase])

  const begin = (role: string | null) => {
    setChoosing(false)
    controls.current?.begin(role)
  }
  const end = () => controls.current?.end()
  const things = game.objectives?.length ?? 0
  const playable = game.roles.filter((role) => !role.npc)
  let body
  if (!view || choosing) {
    body = (
      <Card className="pointer-events-auto w-80 gap-3 p-4" data-testid="walk-game-roles">
        <CardHeader>
          <CardTitle className="break-words text-base">{game.title}</CardTitle>
          {game.intro && <CardDescription className="break-words">{game.intro}</CardDescription>}
          <CardDescription>
            {things > 0 && `${things} ${things === 1 ? 'thing' : 'things'} to do${game.timeLimitSeconds ? ` in ${clockText(game.timeLimitSeconds)}` : ''}. `}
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
        <CardFooter>
          {playable.map((role) => <Button key={role.id} size="sm" className="max-w-full" onClick={() => begin(role.id)}><span className="truncate">Play {role.name}</span></Button>)}
          <Button size="sm" variant="outline" onClick={() => begin(null)}>Watch</Button>
        </CardFooter>
      </Card>
    )
  } else if (view.status.phase === 'playing') {
    body = <Playing view={view} onPlay={playable[0] ? () => begin(playable[0]?.id ?? null) : null} onEnd={end} />
  } else {
    const { status } = view
    const late = status.objectives.filter((o) => o.late).length
    const slips = status.penalties.filter((p) => p.times > 0)
    body = (
      <Card className="pointer-events-auto w-[26rem] max-w-full gap-3 p-4" role="status" data-testid="walk-game-summary">
        <CardHeader>
          <CardTitle className="break-words text-base">{ENDED[status.phase]}: {status.title}</CardTitle>
          <CardDescription>{status.score} points in {clockText(status.elapsedSeconds)}{late > 0 ? ` · ${late} late` : ''}</CardDescription>
        </CardHeader>
        <CardContent>
          {status.objectives.length > 0 && <RoleTable roles={status.roles} units={units} />}
          {slips.length > 0 && <ul className="text-xs text-(--mutiny-muted)">{slips.map((p) => <li key={p.id}>{p.label}: {p.times} × −{p.points}</li>)}</ul>}
        </CardContent>
        <CardFooter>
          <Button size="sm" onClick={() => begin(view.role)}>{view.role === null ? 'Watch again' : 'Play again'}</Button>
          <Button size="sm" variant="outline" onClick={view.others > 0 ? () => setChoosing(true) : end}>Change role</Button>
        </CardFooter>
      </Card>
    )
  }
  return <div className="pointer-events-none absolute left-3 top-14 z-30 max-w-[calc(100%-1.5rem)]">{body}</div>
}

/** A saved view, as far as a game on it goes. */
type GameView = { readonly id: string; readonly viewType: string; readonly props?: { readonly walkGame?: WalkGame | undefined } | undefined }

/**
 * The game to play on this walk: the open view's, or else the one others in
 * the walk are playing. Whoever is in the walk is in the game, whichever view
 * they walked in from.
 */
export function WalkGames({ viewer, view, views, units }: { readonly viewer: ModelViewer3D; readonly view: GameView | null; readonly views: readonly GameView[]; readonly units: UnitSystem }) {
  const [played, setPlayed] = useState<string | null>(null)
  useEffect(() => viewer.onWalkRound?.(setPlayed), [viewer])
  const found = view?.viewType === 'three_d' && view.props?.walkGame ? view : views.find((v) => v.id === played && v.viewType === 'three_d')
  const game = found?.props?.walkGame
  return found && game ? <WalkGameHud key={found.id} viewer={viewer} game={game} viewId={found.id} units={units} /> : null
}
