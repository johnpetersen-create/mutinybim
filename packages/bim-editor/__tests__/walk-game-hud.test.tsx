/** @jest-environment jsdom */
/**
 * The game on the open view, while walking: pick a role, follow the clock and
 * the objectives, then read what the run cost each role and play it again.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { bindWalkGame, WalkGamePlay, type WalkGame } from '@permitzip/bim-kernel'
import { MutinyThemeProvider, mutinyDarkTheme, mutinyDefaultTheme } from '@permitzip/bim-ui'
import type { ModelViewer3D, WalkGameView } from '@permitzip/bim-viewer-3d'
import { clockText, walkedText, WalkGameHud, WalkGames } from '../src/editor/WalkGameHud'
import { setWalkControlsHidden } from '../src/editor/walk-controls-hidden'
import { useWalkGames, type WalkView } from '../src/editor/walk/use-walk-games'

const at = (x: number) => ({ x, y: 0, z: 0 })
const start = (x: number) => ({ x, y: 0 })
const dinner: WalkGame = {
  version: 1, title: 'Dinner <img src=x onerror=alert(1)>', intro: 'Get it out hot.', timeLimitSeconds: 90,
  bindings: { places: { door: start(0), range: start(5000), table: start(10_000), line: { ...start(2500), radiusMm: 300 } } },
  counters: [{ id: 'plates', label: 'Plates' }, { id: 'quiet' }],
  roles: [{ id: 'chef', name: 'Chef', start: 'door' }, { id: 'server', name: 'Server', start: 'door', speedMmPerSec: 1000 }, { id: 'host', name: 'Host', start: 'door', npc: true }],
  objectives: [
    { id: 'pan', label: 'Heat the pan', role: 'chef', kind: 'reach', at: 'range', points: 10 },
    { id: 'plate', label: 'Plate up', role: 'chef', kind: 'reach', at: 'door', points: 5, after: ['pan'] },
    { id: 'serve', label: 'Take it out', role: 'server', kind: 'reach', at: 'table', after: ['plate'], withinSeconds: 1 },
  ],
  penalties: [{ id: 'line', label: 'Crossed the line', points: 3, when: [{ kind: 'enter', place: 'line' }] }],
}

const game = dinner

/** The viewer's half, on the kernel's own rules: the chef stands where the test says. */
function playing(missing: readonly string[] = [], said: WalkGameView['said'] = [], together: Partial<WalkGameView> = {}, game: WalkGame = dinner, elements: Parameters<typeof bindWalkGame>[1] = {}) {
  let report: (view: WalkGameView | null) => void = () => {}
  let play: WalkGamePlay | null = null
  let role: string | null = null
  const show = () => play && report({ status: play.status(), role, lastPenalty: play.status().penalties[0]?.times ? { label: 'Crossed the line', points: 3 } : null, said, seat: role, others: 0, waits: false, ...together })
  const begin = jest.fn((as: string | null) => {
    role = as
    play = new WalkGamePlay(game, bindWalkGame(game, elements), { people: as === null ? [] : [as] })
    show()
  })
  const dispose = jest.fn()
  const gentle = jest.fn()
  const change = jest.fn((_game: WalkGame): readonly string[] => ['part "ghost"'])
  const end = jest.fn(() => { if (!together.others) report(null) })
  const played: { tell: ((id: string) => void) | null } = { tell: null }
  const startWalkGame = jest.fn((_game: WalkGame, to: typeof report, _id?: string) => { report = to; return { missing, begin, gentle, end, change, dispose } })
  const viewer = { startWalkGame, onWalkRound: (tell: (id: string) => void) => { played.tell = tell; return () => { played.tell = null } } }
  const step = (seconds: number, x: number) => act(() => { play?.step(seconds, new Map([['chef', at(x)]])); show() })
  const tried = (partId: string, use: string) => act(() => { play?.tried(partId, use); play?.step(0.1); show() })
  return { tried, viewer: viewer as unknown as ModelViewer3D, begin, gentle, end, change, dispose, step, startWalkGame, played }
}

const hud = (viewer: ModelViewer3D, theme = mutinyDefaultTheme, played = game) => render(
  <MutinyThemeProvider theme={theme}><WalkGameHud viewer={viewer} game={played} units="metric" /></MutinyThemeProvider>,
)

it.each([['light', mutinyDefaultTheme], ['dark', mutinyDarkTheme]])('plays a role from the picker to the summary and again (%s)', (_name, theme) => {
  const exit = jest.fn()
  document.exitPointerLock = exit
  const { viewer, begin, dispose, step } = playing()
  const { container, unmount } = hud(viewer, theme)
  // What a saved game says is text.
  expect(screen.getByText(game.title)).toBeTruthy()
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('[data-slot][style]')).toBeNull()
  expect(screen.getByText(/3 things to do in 1:30/)).toBeTruthy()

  // Nobody can take a role only an NPC plays.
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Play Chef', 'Play Server', 'Watch'])
  fireEvent.click(screen.getByRole('button', { name: 'Play Chef' }))
  expect(begin).toHaveBeenLastCalledWith('chef')
  expect(screen.getByText('You are the Chef · 0 of 2 done')).toBeTruthy()
  expect(within(screen.getByRole('list', { name: 'To do now' })).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Heat the pan'])
  expect(screen.getByRole('timer').textContent).toBe('1:30')
  step(5, 2500)
  expect(screen.getByRole('status').textContent).toBe('−3 · Crossed the line')
  expect(screen.getByTestId('walk-game-score').textContent).toBe('-3 pts')
  step(5, 5000)
  expect(screen.getByText('Plate up')).toBeTruthy()
  step(5, 2500)
  step(5, 0)
  expect(screen.getByText('All yours are done. Waiting for the others.')).toBeTruthy()
  expect(exit).not.toHaveBeenCalled()
  for (let i = 0; i < 120; i++) step(0.1, 0)

  const summary = screen.getByTestId('walk-game-summary')
  expect(exit).toHaveBeenCalledTimes(1)
  expect(summary.textContent).toContain('9 points in 0:30 · 1 late')
  expect(summary.textContent).toContain('Crossed the line: 2 × −3')
  expect(within(summary).getAllByRole('row').map((row) => [...row.children].map((c) => c.textContent))).toEqual([
    ['Role', 'Done', 'Walked', 'Walking', 'Working', 'Waiting'],
    ['Chef', '2 of 2', '8 m', '0:15', '0:00', '0:10'],
    ['Server (NPC)', '1 of 1', '10 m', '0:10', '0:00', '0:20'],
    ['Host (NPC)', '0 of 0', '0 m', '0:00', '0:00', '0:30'],
  ])
  fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
  expect(begin).toHaveBeenCalledTimes(2)
  expect(begin).toHaveBeenLastCalledWith('chef')
  fireEvent.click(screen.getByRole('button', { name: 'Stop game' }))
  fireEvent.click(screen.getByRole('button', { name: 'Watch' }))
  expect(begin).toHaveBeenLastCalledWith(null)
  expect(screen.getByText('Watching everyone · 0 of 3 done')).toBeTruthy()
  unmount()
  expect(dispose).toHaveBeenCalledTimes(1)
})

it('goes on with the round when someone changes the game', () => {
  const { viewer, begin, change, dispose, startWalkGame } = playing()
  const shown = (now: WalkGame) => <MutinyThemeProvider theme={mutinyDefaultTheme}><WalkGameHud viewer={viewer} game={now} viewId="dinner" units="metric" /></MutinyThemeProvider>
  const { rerender } = render(shown(game))
  fireEvent.click(screen.getByRole('button', { name: 'Play Chef' }))
  const next = { ...game, title: 'Dinner with a ghost' }
  rerender(shown(next))
  expect(change).toHaveBeenCalledWith(next)
  expect([startWalkGame.mock.calls.length, begin.mock.calls.length, dispose.mock.calls.length]).toEqual([1, 1, 0])
  expect(screen.getByTestId('walk-game-playing')).toBeTruthy()
})

it('says who else is in the round, and lets someone sit out and come back in', () => {
  const inIt = playing([], [], { others: 1 })
  hud(inIt.viewer)
  fireEvent.click(screen.getByRole('button', { name: 'Play Chef' }))
  expect(screen.getByTestId('walk-game-others').textContent).toBe('1 other person is in this round')
  fireEvent.click(screen.getByRole('button', { name: 'Sit out' }))
  expect(inIt.end).toHaveBeenCalledTimes(1)
  act(() => inIt.begin(null))
  fireEvent.click(screen.getByRole('button', { name: 'Play' }))
  expect(inIt.begin).toHaveBeenLastCalledWith('chef')
  // Over: choosing another role leaves the others' result alone.
  inIt.step(90, 0)
  fireEvent.click(screen.getByRole('button', { name: 'Change role' }))
  expect(inIt.end).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Play Server' }))
  expect(inIt.begin).toHaveBeenLastCalledWith('server')
  expect(screen.getByTestId('walk-game-playing')).toBeTruthy()
})

it('ends a race with who came first and what each person did', () => {
  // Two drivers, a lap for each time through the gate.
  const race: WalkGame = {
    version: 1, title: 'Race', scoreEach: true, timeLimitSeconds: 5, bindings: { places: { start: start(0), gate: { ...start(5000), radiusMm: 500 } } },
    counters: [{ id: 'laps', label: 'Laps', each: true }, { id: 'quiet', each: true }], roles: [{ id: 'driver', name: 'Driver', start: 'start', many: 2 }],
    rules: [
      { id: 'lap', when: [{ kind: 'enter', place: 'gate' }], do: [{ kind: 'count', counter: 'laps', by: 1 }, { kind: 'count', counter: 'score', by: 100 }] },
      { id: 'won', when: [{ kind: 'counter', counter: 'laps', atLeast: 2 }], do: [{ kind: 'end', won: true }] },
    ],
  }
  const startRace = () => new WalkGamePlay(race, bindWalkGame(race, {}), { people: ['driver', 'driver'] })
  let play = startRace()
  const go = (first: number, second: number) => play.step(1, new Map([['driver~1', at(first)], ['driver~2', at(second)]]))
  const shown = (seat: string | null) => {
    const viewer = { startWalkGame: (_game: WalkGame, to: (view: WalkGameView | null) => void) => ({ missing: [], begin: () => to({ status: play.status(), role: seat && 'driver', seat, lastPenalty: null, others: 1, waits: false, said: [] }), gentle: jest.fn(), end: jest.fn(), change: jest.fn(), dispose: jest.fn() }) } as unknown as ModelViewer3D
    const { unmount } = render(<MutinyThemeProvider theme={mutinyDefaultTheme}><WalkGameHud viewer={viewer} game={race} units="metric" /></MutinyThemeProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Watch' }))
    const card = screen.getByTestId('walk-game-summary')
    const read = [card.textContent, within(card).getAllByRole('row').map((row) => [...row.children].map((c) => c.textContent))] as const
    unmount()
    return read
  }
  go(0, 0)
  go(0, 5000)
  go(5000, 0)
  go(5000, 5000)
  const [mine, rows] = shown('driver~1')
  expect(mine).toContain('Driver 2 came first. You got 100 points in 0:04')
  expect(rows).toEqual([['Player', 'Laps', 'Points'], ['Driver 2', '2', '200'], ['You', '1', '100']])
  const [theirs, theirRows] = shown('driver~2')
  expect(theirs).toContain('You came first. You got 200 points in 0:04')
  expect(theirRows.slice(1)).toEqual([['You', '2', '200'], ['Driver 1', '1', '100']])
  // Whoever only watched gets the total.
  expect(shown(null)[0]).toContain('Driver 2 came first. Together they got 300 points in 0:04')

  // A lead when time expires is not a finish. Keep the standings without declaring a winner.
  play = startRace()
  go(0, 0)
  go(0, 5000)
  go(0, 0)
  go(0, 0)
  go(0, 0)
  expect(play.status().phase).toBe('time_up')
  const [timeout, standings] = shown('driver~2')
  expect(timeout).not.toContain('came first')
  expect(timeout).toContain('100 points in 0:05')
  expect(standings.slice(1)).toEqual([['You', '1', '100'], ['Driver 1', '0', '0']])
  expect(shown(null)[0]).not.toContain('came first')
})

it('says so when every role is taken', () => {
  const full = playing([], [], { others: 4, waits: true })
  hud(full.viewer)
  fireEvent.click(screen.getByRole('button', { name: 'Watch' }))
  expect(screen.getByText('4 other people are in this round')).toBeTruthy()
  expect(screen.getByText('Every role is taken. You play as soon as one is free.')).toBeTruthy()
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Sit out'])
})

const three = (id: string, walkGame?: WalkGame, more: object = {}) => ({ id, viewType: 'three_d', props: { ...(walkGame ? { walkGame } : {}), ...more } }) as unknown as WalkView
const titled = (title: string): WalkGame => ({ ...game, title })
const offered = () => [...(screen.queryByTestId('walk-game-offer')?.querySelectorAll('li') ?? [])].map((li) => li.querySelector('span')?.textContent)
const button = (name: string) => screen.getByRole('button', { name })

/** What `useWalk` and the shell do with the games of a model. */
function walked(viewer: ModelViewer3D, views: readonly WalkView[], view: WalkView | null = null, theme = mutinyDefaultTheme) {
  const now: { worn: string | null; walks: (on: boolean) => void } = { worn: null, walks: () => {} }
  const Walk = ({ walking }: { walking: boolean }) => {
    const games = useWalkGames(viewer, walking, view, views)
    now.worn = games.worn?.id ?? null
    return walking && <WalkGames viewer={viewer} games={games} units="metric" />
  }
  const at = (walking: boolean) => <MutinyThemeProvider theme={theme}><Walk walking={walking} /></MutinyThemeProvider>
  const { rerender, container } = render(at(true))
  now.walks = (on) => rerender(at(on))
  return { now, container }
}

it.each([['light', mutinyDefaultTheme], ['dark', mutinyDarkTheme]])('offers the only game by name to whoever walks in from another view, and plays it as itself (%s)', (_name, theme) => {
  const { viewer, startWalkGame, begin } = playing()
  const { now, container } = walked(viewer, [three('hall'), three('dinner', game)], three('hall'), theme)
  expect(offered()).toEqual([game.title])
  expect(container.querySelector('img')).toBeNull()
  expect(screen.queryByText('Games in this model')).toBeNull()
  expect(startWalkGame).not.toHaveBeenCalled()
  fireEvent.click(button(`Play ${game.title}`))
  // The view it is saved on names the round, so everyone who picks it is in the same one.
  expect(startWalkGame).toHaveBeenCalledWith(game, expect.any(Function), 'dinner')
  expect([now.worn, offered()]).toEqual(['dinner', []])
  fireEvent.click(button('Play Chef'))
  expect(begin).toHaveBeenCalledWith('chef')
  expect(screen.queryByRole('button', { name: 'Leave' })).toBeNull()
  fireEvent.click(button('Stop game'))
  fireEvent.click(button('Leave'))
  expect([now.worn, offered()]).toEqual([null, [game.title]])
})

it('lists several games, never somebody\'s own working view or a plan, and nothing where there is none', () => {
  const { viewer } = playing()
  const views = [three('a', titled('Hide')), three('b', titled('Seek')), three('mine', titled('Draft'), { workingFor: 'ana' }), { ...three('plan', titled('Flat')), viewType: 'floor_plan' } as WalkView]
  const { container } = walked(viewer, views)
  expect(offered()).toEqual(['Hide', 'Seek'])
  expect(screen.getByText('Games in this model')).toBeTruthy()
  expect(container.querySelectorAll('[data-testid]')).toHaveLength(1)
  expect(walked(viewer, [three('hall')]).container.querySelector('[data-testid], button')).toBeNull()
})

it('goes away with H, and once put away stays away until the next walk', () => {
  const { viewer, played } = playing()
  const { now } = walked(viewer, [three('a', titled('Hide'))])
  act(() => setWalkControlsHidden(true))
  expect(offered()).toEqual([])
  act(() => setWalkControlsHidden(false))
  expect(offered()).toEqual(['Hide'])
  fireEvent.click(button('Hide this game for now'))
  expect(offered()).toEqual([])
  // Others can still bring this person into theirs, and leaving it is no reason to offer again.
  act(() => played.tell?.('a'))
  fireEvent.click(button('Leave'))
  expect(offered()).toEqual([])
  now.walks(false)
  now.walks(true)
  expect(offered()).toEqual(['Hide'])
})

it('shows a round that is on before the open view\'s own game, and leaves whoever has begun one alone', () => {
  const { viewer, startWalkGame, played } = playing()
  const own = three('hall', titled('Own'))
  const { now } = walked(viewer, [own, three('a', titled('Hide')), three('b', titled('Seek'))], own)
  expect([startWalkGame.mock.lastCall?.[2], offered()]).toEqual(['hall', ['Hide', 'Seek']])
  act(() => played.tell?.('b'))
  expect([startWalkGame.mock.lastCall?.[2], now.worn]).toEqual(['b', 'b'])
  // Out of it: the round goes on, and says so again and again.
  fireEvent.click(button('Leave'))
  act(() => played.tell?.('b'))
  expect([startWalkGame.mock.lastCall?.[2], now.worn, offered()]).toEqual(['hall', null, ['Seek', 'Hide']])
  fireEvent.click(button('Play Chef'))
  expect(offered()).toEqual([])
  act(() => played.tell?.('a'))
  expect([startWalkGame.mock.lastCall?.[2], now.worn]).toEqual(['hall', null])
  expect(screen.getByTestId('walk-game-playing')).toBeTruthy()
})

it('reads the views once for as long as the list is the same', () => {
  const { viewer } = playing()
  let read = 0
  const list = Array.from({ length: 300 }, (_, i) => { const view = three(`v${i}`); return { ...view, get props() { read += 1; return view.props } } })
  const { now } = walked(viewer, list)
  const first = read
  for (let i = 0; i < 20; i++) now.walks(true)
  expect([first > 0, read]).toEqual([true, first])
})

it('joins the game others in the walk play, whichever view someone walked in from', () => {
  const { viewer, startWalkGame, played } = playing()
  walked(viewer, [three('dinner', game)])
  expect(startWalkGame).not.toHaveBeenCalled()
  act(() => played.tell?.('gone'))
  expect(screen.queryByTestId('walk-game-roles')).toBeNull()
  act(() => played.tell?.('dinner'))
  expect(startWalkGame).toHaveBeenCalledWith(game, expect.any(Function), 'dinner')
  act(() => played.tell?.('dinner'))
  expect(startWalkGame).toHaveBeenCalledTimes(1)
})

it('names what a game lacks before it starts', () => {
  hud(playing(['part "plate"', 'place "pass"']).viewer)
  expect(screen.getByRole('alert').textContent).toContain('This model has nothing for part "plate", place "pass".')
})

it.each([['light', mutinyDefaultTheme], ['dark', mutinyDarkTheme]])('shows labelled counters and what people say, as text (%s)', (_name, theme) => {
  const line = 'Order up <img src=x onerror=alert(1)>'
  const { container } = hud(playing([], [{ key: 1, text: line, from: 'Host' }, { key: 2, text: 'Doors open', from: null }]).viewer, theme)
  fireEvent.click(screen.getByRole('button', { name: 'Play Chef' }))
  expect(screen.getByTestId('walk-game-counters').textContent).toBe('Plates0')
  expect([...screen.getByRole('log').children].map((p) => p.textContent)).toEqual([`Host: ${line}`, 'Doors open'])
  expect(container.querySelector('img')).toBeNull()
})

it('prints times and distances short', () => {
  expect([0, 7.9, 60, 750].map(clockText)).toEqual(['0:00', '0:07', '1:00', '12:30'])
  expect(walkedText(214_400, 'metric')).toBe('214 m')
  expect(walkedText(30_480, 'imperial')).toBe('100 ft')
})

/** One that changes the light, which can startle. */
const spooky: WalkGame = { ...game, rules: [{ id: 'dark', when: [{ kind: 'begin' }], do: [{ kind: 'look', atmosphere: { darkness: 0.9 } }] }] }

it.each([['light', mutinyDefaultTheme], ['dark', mutinyDarkTheme]])('offers a gentle game where one can startle (%s)', (_name, theme) => {
  const { viewer, gentle } = playing()
  hud(viewer, theme, spooky)
  expect(gentle).toHaveBeenLastCalledWith(false)
  fireEvent.click(screen.getByRole('switch', { name: 'Gentle: soft sounds, no sudden surprises' }))
  expect(gentle).toHaveBeenLastCalledWith(true)
  // Someone who comes into a round already on gets a role without this card, so they can still choose while they play.
  fireEvent.click(screen.getByRole('button', { name: 'Play Chef' }))
  fireEvent.click(screen.getByRole('switch', { name: 'Gentle: soft sounds, no sudden surprises' }))
  expect(gentle).toHaveBeenLastCalledWith(false)
})

it('is gentle from the start for whoever asks for less motion, and never asks where nothing startles', () => {
  const before = window.matchMedia
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  try {
    const { viewer, gentle } = playing()
    const { unmount } = hud(viewer, mutinyDefaultTheme, spooky)
    expect(gentle).toHaveBeenLastCalledWith(true)
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true')
    unmount()
    hud(playing().viewer)
    expect(screen.queryByRole('switch')).toBeNull()
  } finally {
    window.matchMedia = before
  }
})

it('shrinks to the clock and what to do now while nothing happens, and grows back', () => {
  jest.useFakeTimers()
  try {
    const { viewer, step } = playing()
    hud(viewer)
    fireEvent.click(screen.getByRole('button', { name: 'Play Chef' }))
    const card = screen.getByTestId('walk-game-playing')
    const whole = () => card.textContent?.includes('You are the Chef')
    const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms) })
    expect(whole()).toBe(true)
    wait(6100)
    expect([whole(), card.textContent]).toEqual([false, expect.stringContaining('Heat the pan')])
    // Something new shows it all.
    step(5, 5000)
    expect(whole()).toBe(true)
    wait(6100)
    expect(whole()).toBe(false)
    // So does pointing at it or tabbing to it, for as long as they stay.
    fireEvent.pointerEnter(card)
    wait(20_000)
    expect(whole()).toBe(true)
    fireEvent.pointerLeave(card)
    wait(6100)
    expect(whole()).toBe(false)
    fireEvent.focus(screen.getByRole('button', { name: 'Stop game' }))
    expect(whole()).toBe(true)
  } finally { jest.useRealTimers() }
})

it('lists what stopped someone, and compares the ways the job was done', async () => {
  const job: WalkGame = {
    version: 1, title: 'Service call', counters: [{ id: 'trips', label: 'Trips', start: 2 }],
    bindings: { parts: { unit: 'rtu' }, places: { van: start(0), desk: start(5000) } },
    roles: [{ id: 'chef', name: 'Mechanic', start: 'van' }],
    objectives: [{ id: 'open', label: 'Open it', role: 'chef', kind: 'use', part: 'unit', interaction: 'cover' }, { id: 'read', label: 'Read the control', role: 'chef', kind: 'reach', at: 'desk' }],
    ways: [{ id: 'roof', label: 'On the roof', objectives: ['open'] }, { id: 'in', label: 'From inside', objectives: ['read'] }],
    stops: [
      { id: 'cover', part: 'unit', interaction: 'cover', say: 'The cover needs 30 in. to open. There is 14 in. to SCREEN-1.', elementIds: ['screen-1'], objectives: ['open'] },
      { id: 'rack', part: 'unit', interaction: 'rack', say: 'The rack needs 22 in. There is 14 in. to SCREEN-1.', elementIds: ['screen-1'], elementsMore: 4 },
      { id: 'door', part: 'unit', interaction: 'door', say: 'Not checked: an add-on moves it.', checked: false },
    ],
  }
  const elements = { rtu: { kind: 'part', id: 'rtu', levelId: 'L1', position: { x: 0, y: 0 }, rotationDeg: 0 }, L1: { kind: 'level', id: 'L1', elevationMm: 0 } } as unknown as Parameters<typeof bindWalkGame>[1]
  const { viewer, tried, step } = playing([], [], {}, job, elements)
  hud(viewer, mutinyDefaultTheme, job)
  fireEvent.click(screen.getByRole('button', { name: 'Play Mechanic' }))
  tried('rtu', 'cover')
  expect(within(screen.getByRole('list', { name: 'To do now' })).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Read the control'])
  step(5, 5000)
  const lists = () => Object.fromEntries(within(screen.getByTestId('walk-game-stops')).getAllByRole('region').map((r) => [r.getAttribute('aria-label'), within(r).getAllByRole('listitem').map((i) => i.textContent)]))
  expect(lists()).toEqual({
    'What stopped you': ['The cover needs 30 in. to open. There is 14 in. to SCREEN-1.'],
    'Also in the way, and not tried': ['The rack needs 22 in. There is 14 in. to SCREEN-1.'],
    "Couldn't be checked": ['Not checked: an add-on moves it.'],
  })
  const writeText = jest.fn(async (_text: string) => undefined)
  Object.assign(navigator, { clipboard: { writeText } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy this list' })) })
  expect(writeText.mock.calls[0]?.[0].split('\n')).toEqual([
    '- The cover needs 30 in. to open. There is 14 in. to SCREEN-1. In the way: screen-1.',
    '- The rack needs 22 in. There is 14 in. to SCREEN-1. (nobody tried it) In the way: screen-1 and 4 more.',
    '- Not checked: an add-on moves it.',
  ])
  fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
  step(60, 5000)
  expect(within(screen.getByTestId('walk-game-tried')).getAllByRole('row').map((row) => [...row.children].map((c) => c.textContent))).toEqual([['How', 'Trips', 'Time'], ['From inside', '2', '0:05'], ['From inside', '2', '1:00']])
})

it("says a job can't be done when nothing is left to try", () => {
  const job: WalkGame = {
    version: 1, title: 'Service call', bindings: { parts: { unit: 'rtu' }, places: { van: start(0) } }, roles: [{ id: 'chef', name: 'Mechanic', start: 'van' }],
    objectives: [{ id: 'open', label: 'Open it', role: 'chef', kind: 'use', part: 'unit', interaction: 'cover' }],
    stops: [{ id: 'cover', part: 'unit', interaction: 'cover', say: 'There is 14 in.', objectives: ['open'] }],
  }
  const elements = { rtu: { kind: 'part', id: 'rtu', levelId: 'L1', position: { x: 0, y: 0 }, rotationDeg: 0 }, L1: { kind: 'level', id: 'L1', elevationMm: 0 } } as unknown as Parameters<typeof bindWalkGame>[1]
  const { viewer, tried } = playing([], [], {}, job, elements)
  hud(viewer, mutinyDefaultTheme, job)
  fireEvent.click(screen.getByRole('button', { name: 'Play Mechanic' }))
  tried('rtu', 'cover')
  expect(screen.getByText("Can't be done: Service call")).toBeTruthy()
})
