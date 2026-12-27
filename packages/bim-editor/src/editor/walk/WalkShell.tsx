'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import ArrowDown from 'lucide-react/icons/arrow-down'
import ArrowLeft from 'lucide-react/icons/arrow-left'
import ArrowRight from 'lucide-react/icons/arrow-right'
import ArrowUp from 'lucide-react/icons/arrow-up'
import Footprints from 'lucide-react/icons/footprints'
import { toast } from 'sonner'
import type { UnitSystem } from '@permitzip/bim-kernel'
import { WALK_LETTERS, WALK_LIGHT_KEY, WALK_VIEW_KEY } from '@permitzip/bim-kernel/walk-keys'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { clientOnly } from '../../client-only'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { typingInField } from '../input/typing-in-field'
import type { AssistantTarget } from '../meet/Asks'
import { MeetButton } from '../meet/MeetButton'
import type { GuestInvite } from '../meet/use-guest-link'
import { WalkControls } from '../WalkControls'
import { WalkGames } from '../WalkGameHud'
import { WalkStressPanel } from './WalkStressPanel'
import { WalkTools } from './WalkTools'
import type { Walk } from './use-walk'

const MeetPanel = clientOnly(() => import('../meet/MeetPanel'), { ssr: false })

interface Props {
  readonly walk: Walk
  /** The 3D model is showing, not a drawing or a plan laid over it. */
  readonly shown: boolean
  readonly units: UnitSystem
  /** The address others open to join this meeting, for people who can open the project. */
  readonly link?: () => string
  /** Set for whoever may let guests in. */
  readonly invite?: GuestInvite | null
  /** The model as this person's assistant names it, for asking it for changes from inside the walk. */
  readonly assistant?: AssistantTarget
  /** Walking is all this page does, so the walk brings its own meeting button, tools and way back in. An editor has places for them. */
  readonly alone?: boolean
}

/** Everything drawn over a walk: what you can use, the course, the meeting and the keys. */
export function WalkShell({ walk, shown, units, link, invite, assistant, alone = false }: Props) {
  const { viewer, walking, meet } = walk
  return (
    <>
      {walking && viewer && shown && <OnFoot viewer={viewer} walk={walk} />}
      {/* One column between the walk's own controls, so the meeting never lies over the game. In a short window the meeting shrinks and scrolls first. */}
      <div className={cn('pointer-events-none absolute bottom-26 left-1 top-12 z-30 flex max-w-[calc(100%-0.5rem)] flex-col items-start gap-2 overflow-y-auto p-2 pointer-coarse:bottom-52', alone && 'max-sm:top-32')} data-testid="walk-panels">
        {walking && viewer && shown && <WalkGames viewer={viewer} games={walk.games} units={units} />}
        {walking && viewer && shown && <WalkStressPanel viewer={viewer} />}
        {meet.room && <MeetPanel meet={meet} room={meet.room} link={link} invite={invite} assistant={assistant} open={walk.panelOpen} onOpen={walk.openPanel} onClose={walk.closePanel} />}
      </div>
      {alone && viewer && (
        <div className="absolute right-3 top-3 z-30 flex flex-col items-end gap-1.5">
          <div className="flex gap-1.5">
            <MeetButton meet={meet} panelOpen={walk.panelOpen} onTogglePanel={walk.panelOpen ? walk.closePanel : walk.openPanel} />
            {!walking && <Button size="sm" className="h-7 px-2 text-xs" onClick={(e) => { if (e.detail > 0) e.currentTarget.blur(); walk.toggle() }}><Footprints data-icon="inline-start" />Walk</Button>}
          </div>
          {meet.turnedAway && !meet.room && <p role="status" className="w-56 rounded-lg border bg-background/95 px-3 py-2 text-xs text-foreground shadow-md">{meet.turnedAway}</p>}
          {walking && <WalkTools viewer={viewer} inside session={walk.together} />}
        </div>
      )}
    </>
  )
}

function OnFoot({ viewer, walk: { me, view } }: Pick<Props, 'walk'> & { readonly viewer: ModelViewer3D }) {
  const [flying, setFlying] = useState(false)
  useEffect(() => viewer.onGameFlightChange?.(setFlying), [viewer])

  const [light, setLight] = useState<'none' | 'off' | 'on'>('none')
  useEffect(() => {
    setLight(viewer.walkLight?.() ?? 'none')
    return viewer.onWalkLightChange?.(setLight)
  }, [viewer])

  const [behind, setBehind] = useState(() => viewer.walkBehind?.() ?? false)
  useEffect(() => viewer.onWalkBehindChange?.(setBehind), [viewer])
  useEffect(() => viewer.nameWalker?.(me), [viewer, me])

  // Moved by hand: it can change every frame.
  const dot = useRef<HTMLDivElement>(null)
  useEffect(() => viewer.onWalkAim?.(({ x, y, seen }) => {
    if (!dot.current) return
    dot.current.style.left = `${50 + 50 * x}%`
    dot.current.style.top = `${50 + 50 * y}%`
    dot.current.dataset.seen = String(seen)
  }), [viewer])

  const [hint, setHint] = useState({ text: '', usable: false })
  useEffect(() => viewer.startWalkUse((text, usable) => setHint({ text, usable }), me.id), [viewer, me.id])

  const course = view?.props?.walkCourse
  const viewId = view?.id
  const [reached, setReached] = useState(0)
  useEffect(() => course && viewer.startWalkCourse(course, setReached), [viewer, course, viewId])

  const point = useCallback(() => {
    if (!viewer.pointInWalk(me)) toast('Nothing there to point at. Look at something closer.')
  }, [viewer, me])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || typingInField(e.target)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      viewer.setGameWalk(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [viewer])

  return (
    <>
      <div
        ref={dot}
        data-testid="walk-aim"
        className="pointer-events-none absolute left-1/2 top-1/2 z-20 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-black/70 bg-white shadow data-[seen=false]:size-2.5 data-[seen=false]:border-2 data-[seen=false]:border-white data-[seen=false]:bg-transparent"
      />
      <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center">
        <div className="relative size-1.5">
          {hint.text && (
            <div role="status" data-testid="walk-use-hint" className="absolute left-1/2 top-20 flex w-max -translate-x-1/2 items-center gap-2 rounded-lg bg-black/80 px-3 py-2 text-sm font-medium text-white shadow">
              {hint.usable && <kbd className="rounded bg-white px-1.5 font-bold text-black">E</kbd>}<span>{hint.text}</span>
            </div>
          )}
        </div>
      </div>
      {course && (
        <div
          className="pointer-events-none absolute left-3 top-3 z-20 flex max-w-[60%] items-center gap-2 rounded-lg border bg-background/95 px-3 py-2 text-sm text-foreground shadow-md"
          role="status"
          data-testid="walk-course-progress"
        >
          <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{reached} / {course.checkpoints.length}</span>
          <strong className="truncate">{course.checkpoints[reached]?.label ?? 'Course complete'}</strong>
        </div>
      )}
      <TouchKeys light={light !== 'none'} />
      <div
        className="pointer-events-none absolute bottom-3 left-1/2 z-20 flex w-max max-w-[62%] -translate-x-1/2 flex-wrap justify-center gap-x-3 gap-y-1 text-center rounded-xl border bg-background/90 px-3.5 py-1.5 text-xs text-foreground shadow-md"
        data-testid="walk-controls-hud"
      >
        <WalkControls flying={flying} onPoint={point} abilities={view?.props?.walkProfile?.abilities} light={light} behind={behind} />
      </div>
    </>
  )
}

/** The walk's keys for a phone or tablet. A button is its key, so whatever a key does in a walk or a game works from here too. */
const TOUCH_KEYS = [
  { code: `Key${WALK_LETTERS.up}`, label: 'Use', at: 'col-start-1 row-start-1' },
  { code: `Key${WALK_LETTERS.forward}`, label: 'Forward', at: 'col-start-2 row-start-1', icon: ArrowUp },
  { code: 'Space', label: 'Jump', at: 'col-start-3 row-start-1' },
  { code: `Key${WALK_LETTERS.left}`, label: 'Left', at: 'col-start-1 row-start-2', icon: ArrowLeft },
  { code: `Key${WALK_LETTERS.back}`, label: 'Back', at: 'col-start-2 row-start-2', icon: ArrowDown },
  { code: `Key${WALK_LETTERS.right}`, label: 'Right', at: 'col-start-3 row-start-2', icon: ArrowRight },
] as const
const TOUCH_VIEW = { code: WALK_VIEW_KEY.code, label: 'View', at: 'col-start-4 row-start-1' } as const
/** Only where the open view lets a walker carry one. */
const TOUCH_LIGHT = { code: WALK_LIGHT_KEY.code, label: 'Light', at: 'col-start-4 row-start-2' } as const

function TouchKeys({ light }: { readonly light: boolean }) {
  const press = (type: 'keydown' | 'keyup', code: string) => window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }))
  return (
    <div className="absolute bottom-20 left-3 z-20 hidden grid-cols-4 gap-1.5 select-none pointer-coarse:grid" data-testid="walk-touch-keys">
      {[...TOUCH_KEYS, TOUCH_VIEW, ...(light ? [TOUCH_LIGHT] : [])].map(({ code, label, at, ...rest }) => (
        <Button key={code} variant="outline" aria-label={label} className={`size-14 touch-none bg-background/80 p-0 text-xs ${at}`}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            e.preventDefault()
            e.currentTarget.setPointerCapture?.(e.pointerId)
            press('keydown', code)
          }}
          onLostPointerCapture={() => press('keyup', code)}>
          {'icon' in rest ? <rest.icon /> : label}
        </Button>
      ))}
    </div>
  )
}
