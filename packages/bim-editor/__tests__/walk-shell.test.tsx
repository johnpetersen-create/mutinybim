import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ViewElement } from '@permitzip/bim-kernel'
import type { ModelViewer3D, WalkDriving, WalkMapFrame } from '@permitzip/bim-viewer-3d'
import { TooltipProvider } from '../src/ui/tooltip'
import { useWalk, type Walk, type WalkInput } from '../src/editor/walk/use-walk'
import { CameraPlacement } from '../src/editor/views-sheets/view-camera-memory'
import { WalkLine } from '../src/editor/walk/walk-line'
import { WalkShell } from '../src/editor/walk/WalkShell'

// Radix watches sizes; jsdom has no way to.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type Hint = (text: string, usable: boolean, driving?: WalkDriving) => void

function viewerWith() {
  const listeners = new Set<(on: boolean) => void>()
  let on = false
  let hint: Hint = () => undefined
  let reached: (n: number) => void = () => undefined
  const set = (next: boolean) => {
    if (on === next) return
    on = next
    for (const listen of listeners) listen(next)
  }
  const viewer = {
    gameWalking: () => on,
    onGameWalkChange: (listen: (on: boolean) => void) => { listeners.add(listen); return () => listeners.delete(listen) },
    onGameFlightChange: () => () => undefined,
    walking: () => false,
    setWalk: jest.fn(),
    setGameWalk: jest.fn(set),
    enterWalk: jest.fn(() => set(true)),
    setGameWalkProfile: jest.fn(),
    startWalkUse: jest.fn((report: Hint) => { hint = report; return () => undefined }),
    startWalkCourse: jest.fn((_course: unknown, report: (n: number) => void) => { reached = report; return () => undefined }),
    pointInWalk: jest.fn(() => true),
    walkSpeed: () => 1,
    setWalkSpeed: jest.fn(),
    onWalkSpeedChange: () => () => undefined,
    avatarChoices: () => [],
    wearAvatar: jest.fn(),
  }
  return { viewer, as3d: viewer as unknown as ModelViewer3D, set, say: (text: string, driving?: WalkDriving) => hint(text, true, driving), reach: (n: number) => reached(n) }
}

const VIEW = { id: 'v1', viewType: 'three_d', props: { walkProfile: { eyeHeightMm: 1200 }, walkCourse: { checkpoints: [{ x: 0, y: 0, z: 0, label: 'Lobby' }] } } } as unknown as ViewElement
const me = { id: 'ana', name: 'Ana' }
const nothing = () => undefined

function Page({ viewer, shown = true, alone, ...rest }: { viewer: ModelViewer3D; shown?: boolean; alone?: boolean } & Partial<WalkInput>) {
  const walk = useWalk({ viewer, me, view: VIEW, ready: true, showModel: nothing, session: null, branch: null, online: true, denied: false, joinOnOpen: false, onJoined: nothing, ...rest })
  return <TooltipProvider><WalkShell walk={walk} shown={shown} units="imperial" link={() => ''} {...(alone ? { alone } : {})} /></TooltipProvider>
}

test('a walk shows what you can use, the course and the keys, and Esc ends it', () => {
  const { viewer, as3d, set, say, reach } = viewerWith()
  render(<Page viewer={as3d} />)
  expect(viewer.setGameWalkProfile).toHaveBeenCalledWith(VIEW.props?.walkProfile)
  expect(screen.queryByTestId('walk-controls-hud')).toBeNull()
  act(() => set(true))
  expect(viewer.startWalkUse).toHaveBeenCalledWith(expect.any(Function), 'ana')
  act(() => say('Open door'))
  expect(screen.getByTestId('walk-use-hint')).toHaveTextContent('Open door')
  expect(screen.getByTestId('walk-course-progress')).toHaveTextContent('0 / 1Lobby')
  act(() => reach(1))
  expect(screen.getByTestId('walk-course-progress')).toHaveTextContent('Course complete')
  const editor = jest.fn()
  window.addEventListener('keydown', editor)
  fireEvent.keyDown(document.body, { key: 'Escape' })
  window.removeEventListener('keydown', editor)
  expect(viewer.setGameWalk).toHaveBeenLastCalledWith(false)
  expect(editor).not.toHaveBeenCalled()
  expect(screen.queryByTestId('walk-controls-hud')).toBeNull()
})

test('the game saved on the view is played from the shell, so a guest plays it too', () => {
  const { viewer, as3d } = viewerWith()
  const begin = jest.fn()
  const startWalkGame = jest.fn(() => ({ missing: [], begin, gentle: nothing, end: nothing, dispose: nothing }))
  Object.assign(viewer, { startWalkGame })
  const walkGame = { version: 1, title: 'Lights out', bindings: {}, roles: [{ id: 'guard', name: 'Guard', start: 'hall' }] }
  render(<Page viewer={as3d} alone view={{ ...VIEW, props: { ...VIEW.props, walkGame } } as unknown as ViewElement} />)
  expect(screen.queryByTestId('walk-game-roles')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Walk' }))
  expect(startWalkGame).toHaveBeenCalledWith(walkGame, expect.any(Function), 'v1')
  fireEvent.click(screen.getByRole('button', { name: 'Play Guard' }))
  expect(begin).toHaveBeenCalledWith('guard')
})

test('a game picked from another view shows the walk as its own view does, and never ends the walk', () => {
  const { viewer, as3d, set } = viewerWith()
  const order: string[] = []
  const wearView = jest.fn((view: { readonly id: string } | null) => { order.push(`wear ${view?.id ?? 'nothing'}`) })
  const startWalkGame = jest.fn(() => {
    order.push('start')
    return { missing: [], begin: nothing, gentle: nothing, end: nothing, dispose: () => { order.push('end') } }
  })
  Object.assign(viewer, { startWalkGame, wearView })
  const walkGame = { version: 1, title: 'Lights out', bindings: {}, roles: [{ id: 'guard', name: 'Guard', start: 'hall' }] }
  const night = { id: 'night', viewType: 'three_d', props: { walkGame, hiddenElementIds: ['car'] } } as unknown as ViewElement
  render(<Page viewer={as3d} views={[VIEW, night]} />)
  expect(screen.queryByTestId('walk-game-offer')).toBeNull()
  act(() => set(true))
  const column = screen.getByTestId('walk-panels')
  expect(column).toContainElement(screen.getByTestId('walk-game-offer'))
  viewer.setGameWalkProfile.mockClear()
  fireEvent.click(screen.getByRole('button', { name: 'Play Lights out' }))
  expect(wearView).toHaveBeenLastCalledWith(night)
  expect(startWalkGame).toHaveBeenCalledWith(walkGame, expect.any(Function), 'night')
  // The open view's course isn't part of it.
  expect(screen.queryByTestId('walk-course-progress')).toBeNull()
  // Setting the page's own body would put them out of the walk.
  expect(viewer.setGameWalkProfile).not.toHaveBeenCalled()
  expect(viewer.gameWalking()).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }))
  expect(wearView).toHaveBeenLastCalledWith(null)
  // A round that is on moves whoever comes into it at once, so the viewer has to know where they stood by then.
  expect(order.slice(-4)).toEqual(['wear night', 'start', 'end', 'wear nothing'])
  expect(screen.getByTestId('walk-course-progress')).toBeInTheDocument()
})

test('the game and the meeting share one column, the game first, so neither lies over the other', async () => {
  const { viewer, as3d, set } = viewerWith()
  Object.assign(viewer, { startWalkGame: () => ({ missing: [], begin: nothing, gentle: nothing, end: nothing, dispose: nothing }) })
  const walkGame = { version: 1, title: 'Lights out', bindings: {}, roles: [{ id: 'guard', name: 'Guard', start: 'hall' }] }
  const view = { ...VIEW, props: { ...VIEW.props, walkGame } } as unknown as ViewElement
  let now: object | null = {
    you: 'ana', host: 'ana', startedAt: 1, people: [{ id: 'ana', actorId: 'ana', name: 'Ana', muted: true, talking: false, voice: 'v' }], canEnd: false, muted: true, noVoice: null, direct: false,
    fading: false, chat: [], soundBlocked: false, failed: [], voiceHint: null, retrying: false, notice: null, passing: null,
  }
  const listeners = new Set<() => void>()
  const room = { subscribe: (listen: () => void) => { listeners.add(listen); return () => listeners.delete(listen) }, snapshot: () => now } as unknown as NonNullable<Walk['meet']['room']>
  const Together = () => {
    const walk = useWalk({ viewer: as3d, me, view, ready: true, showModel: nothing, session: null, branch: null, online: true, denied: false, joinOnOpen: false, onJoined: nothing })
    return <TooltipProvider><WalkShell walk={{ ...walk, meet: { ...walk.meet, room } }} shown units="imperial" /></TooltipProvider>
  }
  render(<Together />)
  act(() => set(true))
  const meeting = await screen.findByTestId('meet-panel')
  const column = screen.getByTestId('walk-panels')
  const [first, second] = Array.from(column.children)
  expect(column.children).toHaveLength(2)
  expect(first).toContainElement(screen.getByTestId('walk-game-roles'))
  expect(second).toBe(meeting)
  // Only the column says where they go.
  for (const el of [first, second]) expect(el?.className).not.toMatch(/\b(absolute|fixed)\b/)
  // The keys come under it in the same stack and take the height they need, so however many lines they are the column ends above them.
  const keys = screen.getByTestId('walk-controls-hud')
  expect(keys.parentElement).toBe(column.parentElement)
  expect(keys.parentElement?.lastElementChild).toBe(keys)
  expect(keys.className).not.toMatch(/\b(absolute|fixed)\b/)
  expect(column.className).toMatch(/\bmin-h-0\b/)
  // A meeting that draws nothing (over, or put away) takes no room.
  now = null
  act(() => { for (const listen of listeners) listen() })
  expect(Array.from(column.children)).toEqual([first])
})

test('a new connection starts a fresh shared walk even before the old controls unmount', () => {
  const stop = jest.fn()
  const shareWalk = jest.fn(() => stop)
  const viewer = { shareWalk } as unknown as ModelViewer3D
  const sender = { publishPresence: nothing, meet: () => true, servesMeetings: () => true }
  let line = sender
  const walks = new WalkLine({ viewer: () => viewer, line: () => line, me: () => 'ana' })
  const old = walks.shareWalk(jest.fn())
  walks.dropped()
  expect(stop).toHaveBeenCalledTimes(1)
  line = { ...sender }
  const current = walks.shareWalk(jest.fn())
  expect(shareWalk).toHaveBeenCalledTimes(2)
  old?.()
  expect(stop).toHaveBeenCalledTimes(1)
  current?.()
  expect(stop).toHaveBeenCalledTimes(2)
})

test("the 3D view is told who came in by a guest link, this page's own person too", () => {
  const updateWalker = jest.fn()
  const shareWalk = jest.fn(() => nothing)
  const line = { publishPresence: nothing, meet: () => true, servesMeetings: () => true }
  const port = { viewer: () => ({ updateWalker, shareWalk }) as unknown as ModelViewer3D, line: () => line, me: () => 'ana' }
  const walk = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: 1.6 }
  const sam = { actor: { id: 'sam', name: 'Sam', kind: 'human' as const }, activity: { kind: 'idle' as const, walk } }
  new WalkLine(port).heard('c1', sam, true)
  expect(updateWalker).toHaveBeenLastCalledWith('c1', { id: 'sam', name: 'Sam (guest)', kind: 'human', pose: walk, guest: true })
  new WalkLine(port).shareWalk(nothing)
  new WalkLine({ ...port, guest: true }).shareWalk(nothing)
  expect(shareWalk.mock.calls.map((call: unknown[]) => call[2])).toEqual([undefined, true])
})

test('nothing is drawn while a drawing covers the model', () => {
  const { as3d, set, viewer } = viewerWith()
  render(<Page viewer={as3d} shown={false} />)
  act(() => set(true))
  expect(screen.queryByTestId('walk-controls-hud')).toBeNull()
  expect(viewer.startWalkUse).not.toHaveBeenCalled()
})

test('a page that is only a walk brings its own tools and way back in', () => {
  const { as3d, viewer } = viewerWith()
  render(<Page viewer={as3d} alone />)
  expect(screen.queryByTestId('orientation-walk-speed')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Walk' }))
  expect(viewer.enterWalk).toHaveBeenCalledTimes(1)
  expect(screen.getByTestId('orientation-walk-speed')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Avatar' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Walk' })).toBeNull()
})

test('on a touch screen each button is a walk key, held for as long as the finger is on it', () => {
  const { viewer, as3d, set } = viewerWith()
  render(<Page viewer={as3d} />)
  act(() => set(true))
  const keys: string[] = []
  const hear = (e: KeyboardEvent) => { keys.push(`${e.type} ${e.code}`) }
  window.addEventListener('keydown', hear)
  window.addEventListener('keyup', hear)
  const forward = screen.getByRole('button', { name: 'Forward' })
  fireEvent.pointerDown(forward)
  fireEvent.lostPointerCapture(forward)
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Use' }))
  window.removeEventListener('keydown', hear)
  window.removeEventListener('keyup', hear)
  expect(keys).toEqual(['keydown KeyW', 'keyup KeyW', 'keydown KeyE'])
  expect(viewer.setGameWalk).not.toHaveBeenCalled()
})

test.each(['none', 'off'] as const)('the view key stays within two touch rows below the meeting with flashlight %s', (light) => {
  const { viewer, as3d, set } = viewerWith()
  let changed: (rear: boolean) => void = nothing
  Object.assign(viewer, { walkLight: () => light, onWalkBehindChange: (listen: typeof changed) => { changed = listen; return nothing } })
  render(<Page viewer={as3d} alone />)
  act(() => set(true))
  const pad = screen.getByTestId('walk-touch-keys')
  // The pad takes its own room under the game and meeting panels, in the same column.
  expect(screen.getByTestId('walk-stack')).toHaveClass('flex-col')
  expect(screen.getByTestId('walk-panels').nextElementSibling).toBe(pad)
  expect(pad).toHaveClass('grid-cols-5', 'shrink-0', 'gap-1.5')
  expect(pad.children).toHaveLength(light === 'none' ? 8 : 9)
  for (const button of Array.from(pad.children)) expect(button.className).toMatch(/\brow-start-[12]\b/)
  const view = screen.getByRole('button', { name: 'View', hidden: true })
  expect(view).toHaveClass('col-start-4', 'row-start-1')
  expect(screen.getByRole('button', { name: 'Inside', hidden: true })).toHaveClass('col-start-5', 'row-start-1')
  if (light !== 'none') expect(screen.getByRole('button', { name: 'Light', hidden: true })).toHaveClass('col-start-4', 'row-start-2')
  const pressed = jest.fn()
  window.addEventListener('keydown', pressed)
  fireEvent.pointerDown(view)
  fireEvent.lostPointerCapture(view)
  window.removeEventListener('keydown', pressed)
  expect(pressed).toHaveBeenCalledWith(expect.objectContaining({ code: 'Digit2' }))
  act(() => changed(true))
  expect(screen.getByTestId('walk-controls-hud')).toHaveTextContent('See from your eyes')
  act(() => changed(false))
  expect(screen.getByTestId('walk-controls-hud')).toHaveTextContent('See yourself')
})

test('a view that lets walkers carry a flashlight shows it to a guest, with a button on a phone', () => {
  const { viewer, as3d } = viewerWith()
  let light: (state: 'none' | 'off' | 'on') => void = nothing
  Object.assign(viewer, { walkLight: () => 'off', onWalkLightChange: (listen: typeof light) => { light = listen; return nothing } })
  render(<Page viewer={as3d} alone />)
  fireEvent.click(screen.getByRole('button', { name: 'Walk' }))
  expect(screen.getByTestId('walk-controls-hud')).toHaveTextContent('Flashlight off')
  const pressed = jest.fn()
  window.addEventListener('keydown', pressed)
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Light', hidden: true }))
  window.removeEventListener('keydown', pressed)
  expect(pressed).toHaveBeenCalledWith(expect.objectContaining({ code: 'Digit1' }))
  act(() => light('on'))
  expect(screen.getByTestId('walk-controls-hud')).toHaveTextContent('Flashlight on')
  act(() => light('none'))
  expect(screen.getByTestId('walk-controls-hud')).not.toHaveTextContent('Flashlight')
  expect(screen.queryByRole('button', { name: 'Light', hidden: true })).toBeNull()
})

test('the dot goes where the walker aims, and is hollow when that is out of sight', () => {
  const { viewer, as3d } = viewerWith()
  let aim: (at: { x: number; y: number; seen: boolean }) => void = nothing
  Object.assign(viewer, { onWalkAim: (listen: typeof aim) => { aim = listen; return nothing } })
  render(<Page viewer={as3d} alone />)
  fireEvent.click(screen.getByRole('button', { name: 'Walk' }))
  const dot = screen.getByTestId('walk-aim')
  aim({ x: 0.5, y: -0.2, seen: true })
  expect(dot).toHaveStyle({ left: '75%', top: '40%' })
  expect(dot).toHaveAttribute('data-seen', 'true')
  aim({ x: 0, y: -0.94, seen: false })
  expect(dot).toHaveAttribute('data-seen', 'false')
})

test('Meet from plan enters Walk once the 3D camera has actually been placed', () => {
  const { as3d, viewer } = viewerWith()
  Object.assign(viewer, { shareWalk: () => nothing })
  const session = new WalkLine({ viewer: () => as3d, me: () => me.id, line: () => ({
    publishPresence: nothing, servesMeetings: () => true, meet: () => true,
  }) })
  session.heardMeeting({ type: 'meeting_status', people: 2 })
  const placing = new CameraPlacement()
  const showModel = jest.fn()
  const page = (ready: boolean) => <Page alone viewer={as3d} session={session} ready={ready}
    showModel={showModel} whenPlaced={(enter) => placing.whenPlaced(enter)} />
  const view = render(page(false))
  fireEvent.click(screen.getByTestId('meet'))
  expect(showModel).toHaveBeenCalled()
  const move = placing.startView()
  move.beginMove()
  view.rerender(page(true))
  expect(viewer.enterWalk).not.toHaveBeenCalled()
  act(() => move.finish())
  expect(viewer.enterWalk).toHaveBeenCalledTimes(1)
  expect(viewer.enterWalk).toHaveBeenCalledWith(2)
})

test('the viewer reports machine controls through the walk shell and clears them on leaving', () => {
  const { as3d, set, say } = viewerWith()
  render(<Page viewer={as3d} />)
  act(() => set(true))
  act(() => say('Get off · Crane', { partId: 'crane', name: 'Crane', travels: false, controls: [{ name: 'Hook', keys: ['R', 'F'] }], stopped: null }))
  expect(screen.getByRole('button', { name: 'Hook increase (R)' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Forward' })).toBeNull()
  act(() => say('Open door'))
  expect(screen.queryByTestId('walk-touch-drive')).toBeNull()
  expect(screen.getByRole('button', { name: 'Forward' })).toBeTruthy()
})

test('on a touch screen the keyboard hints make way for the buttons, on foot as well as driving', () => {
  const { as3d, set } = viewerWith()
  render(<Page viewer={as3d} />)
  act(() => set(true))
  expect(screen.getByTestId('walk-controls-hud')).toHaveClass('pointer-coarse:hidden')
  expect(screen.getByRole('button', { name: 'Forward' })).toBeTruthy()
})

test.each([true, false])('the map follows the walk in the guest and editor shell (alone %s)', (alone) => {
  const { viewer, as3d, set } = viewerWith()
  let update: (frame: WalkMapFrame) => void = nothing
  const stop = jest.fn()
  Object.assign(viewer, { onWalkMap: (listen: typeof update) => { update = listen; return stop } })
  const { rerender } = render(<Page viewer={as3d} alone={alone} />)
  const plan = { name: 'Main', elevationMm: 0, bounds: { minX: 0, minY: 0, maxX: 20400, maxY: 12000 }, rooms: [], floors: [], walls: [] }
  const at = { x: 10200, y: 6000, z: 0 }
  const peer = { connection: 'b', name: 'Bo Li', at: { ...at, z: 3000 }, floor: { ...plan, name: 'Upper', elevationMm: 3000 } }
  expect(screen.queryByTestId('walk-map')).toBeNull()
  act(() => set(true))
  act(() => update({ at, plan, heading: 45, others: [peer] }))
  expect(screen.getByTestId('walk-map-you')).toHaveAttribute('transform', 'translate(0 0) rotate(45)')
  expect(screen.getByTestId('walk-map-peer')).toHaveTextContent('BL↑')
  expect(screen.getByTestId('walk-map-peer').querySelector('line')).not.toHaveAttribute('x2', '0')
  const transform = () => screen.getByTestId('walk-map-plan').getAttribute('transform')
  const start = transform()
  const next = { x: 8000, y: 9000, z: 0 }
  act(() => update({ at: next, plan, heading: 0, others: [] }))
  expect(screen.getByTestId('walk-map-you')).toHaveAttribute('transform', 'translate(0 0) rotate(0)')
  expect(screen.queryByTestId('walk-map-peer')).toBeNull()
  const moved = transform()
  expect(moved).not.toBe(start)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const scale = () => Number(transform()?.split('scale(')[1]?.split(' ')[0])
  const original = scale()
  click('Zoom in')
  expect(scale()).toBeGreaterThan(original)
  const zoomed = scale()
  const toggle = screen.getByTestId('walk-controls-toggle')
  fireEvent.keyDown(document.body, { code: 'KeyH' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getByTestId('walk-map')).toBeVisible()
  act(() => update({ at: next, plan, heading: 90, others: [peer] }))
  expect(screen.getByTestId('walk-map-you')).toHaveAttribute('transform', 'translate(0 0) rotate(90)')
  expect(screen.getByTestId('walk-map-peer')).toHaveTextContent('BL↑')
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(scale()).toBe(zoomed)
  click('Zoom out')
  expect(scale()).toBeCloseTo(original, 8)
  click('Fit building')
  expect(screen.getByTestId('walk-map-you')).not.toHaveAttribute('transform', 'translate(0 0) rotate(0)')
  expect(screen.getByRole('button', { name: 'Zoom out' })).toBeDisabled()
  click('Follow my position')
  expect(transform()).toBe(moved)
  act(() => update({ at, plan: null, heading: 0, others: [] }))
  expect(screen.getByTestId('walk-map-you')).toBeVisible()
  rerender(<Page viewer={as3d} alone={alone} shown={false} />)
  expect(screen.queryByTestId('walk-map')).toBeNull()
  expect(stop).toHaveBeenCalledTimes(1)
})

test('guest Walk exposes the Show hands toggle alongside touch controls without blocking Use', () => {
  localStorage.clear()
  const { viewer, as3d } = viewerWith()
  let showHands = true
  const listeners = new Set<(shown: boolean) => void>()
  Object.assign(viewer, {
    walkShowHands: () => showHands,
    setWalkShowHands: jest.fn((next: boolean) => {
      showHands = next
      for (const listen of listeners) listen(next)
    }),
    onWalkShowHandsChange: (listen: (shown: boolean) => void) => {
      listeners.add(listen)
      return () => listeners.delete(listen)
    },
  })
  render(<Page viewer={as3d} alone />)
  expect(screen.queryByTestId('walk-show-hands-toggle')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Walk' }))
  const toggle = screen.getByRole('switch', { name: 'Show hands' })
  expect(toggle).toBeChecked()
  fireEvent.click(toggle)
  expect(toggle).not.toBeChecked()
  expect(showHands).toBe(false)

  // Touch Use control still dispatches KeyE with hands hidden.
  const keys: string[] = []
  const hear = (e: KeyboardEvent) => { keys.push(`${e.type} ${e.code}`) }
  window.addEventListener('keydown', hear)
  try {
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Use' }))
    expect(keys).toEqual(['keydown KeyE'])
  } finally {
    window.removeEventListener('keydown', hear)
    localStorage.clear()
  }
})

test('Escape can dismiss a native dialog without taking the user out of Walk', () => {
  const { viewer, as3d, set } = viewerWith()
  render(<><Page viewer={as3d} /><dialog open><button>Close details</button></dialog></>)
  act(() => set(true))
  const button = screen.getByText('Close details')
  expect(fireEvent.keyDown(button, { key: 'Escape', code: 'Escape' })).toBe(true)
  expect(viewer.gameWalking()).toBe(true)
  fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' })
  expect(viewer.gameWalking()).toBe(false)
})
