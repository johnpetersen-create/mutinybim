'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Footprints from 'lucide-react/icons/footprints'
import { toast } from 'sonner'
import type { ModelState, UnitSystem } from '@permitzip/bim-kernel'
import { dialogOwnsWalkKey } from '@permitzip/bim-viewer-3d/walk-keys'
import type { ModelViewer3D, WalkDriving } from '@permitzip/bim-viewer-3d'
import { clientOnly } from '../../client-only'
import { Button, cn } from '@permitzip/bim-ui'
import { typingInField } from '../input/typing-in-field'
import type { AssistantTarget } from '../meet/Asks'
import { PresentedCost } from '../cost/CostCard'
import { MeetButton } from '../meet/MeetButton'
import type { GuestInvite } from '../meet/use-guest-link'
import { WalkControls } from '../WalkControls'
import { WalkGames } from '../WalkGameHud'
import type { WalkPhotos } from '../views-sheets/project-photos'
import { WalkInspection } from './WalkInspection'
import { WalkInside } from './WalkInside'
import {
  WalkLiveEdit,
  type WalkAssistantHandoffResult,
  type WalkSuggestionSubmitResult,
} from './WalkLiveEdit'
import {
  formatWalkChangeSuggestionText,
  type WalkAssistantContext,
  type WalkChangeSuggestion,
} from './walk-live-edit'
import { WalkMap } from './WalkMap'
import { WalkStressPanel } from './WalkStressPanel'
import { WalkTools } from './WalkTools'
import { TouchWalkKeys } from './TouchWalkKeys'
import type { Walk } from './use-walk'
import { useWallPull, type WalkEdit } from './use-wall-pull'

export {
  formatWalkChangeSuggestionText,
  type WalkAssistantContext,
  type WalkAssistantHandoffResult,
  type WalkChangeSuggestion,
  type WalkSuggestionSubmitResult,
}

const MeetPanel = clientOnly(() => import('../meet/MeetPanel'), { ssr: false })

interface Props {
  readonly walk: Walk
  readonly album?: WalkPhotos | undefined
  /** The 3D model is showing, not a drawing or a plan laid over it. */
  readonly shown: boolean
  readonly units: UnitSystem
  /** The address others open to join this meeting, for people who can open the project. */
  readonly link?: () => string
  /** Set for whoever may let guests in. */
  readonly invite?: GuestInvite | null
  /** Set only while this person may edit the model. A guest's page has none. */
  readonly edit?: WalkEdit | null
  /** The model as this person's assistant names it, for asking it for changes from inside the walk. */
  readonly assistant?: AssistantTarget
  /** Optional read-only model getter for revision-linked change suggestions when `edit` is null. */
  readonly readOnlyModel?: (() => ModelState | null) | undefined
  /** Optional editor-only assistant context attachment handler from Walk Live Edit. */
  readonly onAskAssistant?: ((context: WalkAssistantContext) => void | WalkAssistantHandoffResult | Promise<void | WalkAssistantHandoffResult>) | undefined
  /** Optional read-only viewer change suggestion handler (never mutates the model). */
  readonly onSubmitSuggestion?: ((suggestion: WalkChangeSuggestion) => void | WalkSuggestionSubmitResult | Promise<void | WalkSuggestionSubmitResult>) | undefined
  /** Walking is all this page does, so the walk brings its own meeting button, tools and way back in. An editor has places for them. */
  readonly alone?: boolean
  /** A saved release cannot join the live room. */
  readonly solo?: boolean
}

type WalkHint = { text: string; usable: boolean; driving?: WalkDriving | undefined }

/** Everything drawn over a walk: what you can use, the course, the meeting and the keys. */
export function WalkShell({
  walk,
  album,
  shown,
  units,
  link,
  invite,
  assistant,
  edit = null,
  readOnlyModel,
  onAskAssistant,
  onSubmitSuggestion,
  alone = false,
  solo = false,
}: Props) {
  const { viewer, walking, meet } = walk
  const [hint, setHint] = useState<WalkHint>({ text: '', usable: false })
  const [liveEditActive, setLiveEditActive] = useState(false)
  const canSuggest = !edit && Boolean(onSubmitSuggestion && readOnlyModel)
  useEffect(() => {
    if (!walking || !shown || (!edit && !canSuggest)) setLiveEditActive(false)
  }, [walking, shown, edit, canSuggest])
  useEffect(() => {
    if (!walking || !viewer || !shown) return
    const stop = viewer.startWalkUse((text, usable, driving) => setHint({ text, usable, driving }), walk.me.id)
    return () => { stop?.(); setHint({ text: '', usable: false }) }
  }, [viewer, walking, shown, walk.me.id])
  return (
    <>
      {walking && viewer && shown && <OnFoot viewer={viewer} walk={walk} edit={edit} hint={hint} liveEditActive={liveEditActive} />}
      {/* The keys take the height they need, more lines in a narrow window, and the panels end above them. */}
      <div className={cn('pointer-events-none absolute inset-0 pb-3 pt-12 z-30 flex flex-col @container/walk', alone && 'max-[32rem]:pt-32')} data-testid="walk-stack">
        {/* One column, so the meeting never lies over the game. In a short window the meeting shrinks and scrolls first. */}
        <div className={cn('ml-1 flex min-h-0 max-w-[calc(100%-0.5rem)] flex-1 flex-col items-start gap-2 self-start overflow-y-auto p-2', !walking && 'mb-23')} data-testid="walk-panels">
          {walking && viewer && shown && <WalkGames viewer={viewer} games={walk.games} units={units} />}
          {walking && viewer && shown && <WalkStressPanel viewer={viewer} />}
          {meet.room && <PresentedCost room={meet.room} />}
          {meet.room && <MeetPanel meet={meet} room={meet.room} link={link} invite={invite} assistant={assistant} open={walk.panelOpen} onOpen={walk.openPanel} onClose={walk.closePanel} />}
        </div>
        {walking && viewer && shown && <WalkMap viewer={viewer} />}
        {walking && viewer && shown && <WalkInside viewer={viewer} units={units} />}
        {walking && viewer && shown && (
          <WalkLiveEdit
            viewer={viewer}
            edit={edit}
            units={units}
            active={liveEditActive}
            onActiveChange={setLiveEditActive}
            readOnlyModel={readOnlyModel}
            viewerLabel={walk.me.name}
            onAskAssistant={onAskAssistant}
            onSubmitSuggestion={onSubmitSuggestion}
          />
        )}
        {walking && viewer && shown && <Keys album={album} viewer={viewer} walk={walk} hint={hint} units={units} />}
      </div>
      {alone && viewer && (
        <div className="absolute right-3 top-3 z-30 flex flex-col items-end gap-1.5">
          <div className="flex gap-1.5">
            {!solo && <MeetButton meet={meet} panelOpen={walk.panelOpen} onTogglePanel={walk.panelOpen ? walk.closePanel : walk.openPanel} />}
            {!walking && <Button size="sm" className="h-7 px-2 text-xs" onClick={(e) => { if (e.detail > 0) e.currentTarget.blur(); walk.toggle() }}><Footprints data-icon="inline-start" />Walk</Button>}
          </div>
          {meet.turnedAway && !meet.room && <p role="status" className="w-56 rounded-lg border bg-background/95 px-3 py-2 text-xs text-foreground shadow-md">{meet.turnedAway}</p>}
          {walking && <WalkTools viewer={viewer} inside session={walk.together} />}
        </div>
      )}
    </>
  )
}

function OnFoot({ viewer, edit, hint, liveEditActive, walk: { me, view } }: Pick<Props, 'walk'> & { readonly viewer: ModelViewer3D; readonly hint: WalkHint; readonly edit: WalkEdit | null; readonly liveEditActive: boolean }) {
  useEffect(() => viewer.nameWalker?.(me), [viewer, me])

  // Moved by hand: it can change every frame.
  const dot = useRef<HTMLDivElement>(null)
  useEffect(() => viewer.onWalkAim?.(({ x, y, seen }) => {
    if (!dot.current) return
    dot.current.style.left = `${50 + 50 * x}%`
    dot.current.style.top = `${50 + 50 * y}%`
    dot.current.dataset.seen = String(seen)
  }), [viewer])

  const wall = useWallPull(viewer, liveEditActive ? null : edit)
  const said = liveEditActive ? '' : (hint.text || wall)

  const course = view?.props?.walkCourse
  const viewId = view?.id
  const [reached, setReached] = useState(0)
  useEffect(() => course && viewer.startWalkCourse(course, setReached), [viewer, course, viewId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (liveEditActive) return
      if (e.key !== 'Escape' || e.defaultPrevented || typingInField(e.target)) return
      if (dialogOwnsWalkKey(e)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      viewer.setGameWalk(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [viewer, liveEditActive])

  return (
    <>
      {!liveEditActive && (
        <div
          ref={dot}
          data-testid="walk-aim"
          className="pointer-events-none absolute left-1/2 top-1/2 z-20 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-black/70 bg-white shadow data-[seen=false]:size-2.5 data-[seen=false]:border-2 data-[seen=false]:border-white data-[seen=false]:bg-transparent"
        />
      )}
      <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center">
        <div className="relative size-1.5">
          {said && (
            <div role="status" data-testid="walk-use-hint" className={cn("absolute left-1/2 flex w-max max-w-[90vw] -translate-x-1/2 items-center gap-2 rounded-lg bg-black/80 px-3 py-2 text-sm font-medium text-white shadow", hint.text ? "top-20" : "bottom-16 max-w-md", hint.driving && "pointer-coarse:hidden")}>
              {hint.usable && <kbd className="rounded bg-white px-1.5 font-bold text-black">E</kbd>}<span>{said}</span>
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
    </>
  )
}

function Keys({ viewer, hint, album, units, walk: { me, view } }: Pick<Props, 'walk' | 'units' | 'album'> & { readonly viewer: ModelViewer3D; readonly hint: WalkHint }) {
  const [flying, setFlying] = useState(false)
  useEffect(() => viewer.onGameFlightChange?.(setFlying), [viewer])

  const [light, setLight] = useState<'none' | 'off' | 'on'>('none')
  useEffect(() => {
    setLight(viewer.walkLight?.() ?? 'none')
    return viewer.onWalkLightChange?.(setLight)
  }, [viewer])

  const [behind, setBehind] = useState(() => viewer.walkBehind?.() ?? false)
  useEffect(() => viewer.onWalkBehindChange?.(setBehind), [viewer])

  const point = useCallback(() => {
    if (!viewer.pointInWalk(me)) toast('Nothing there to point at. Look at something closer.')
  }, [viewer, me])

  return (
    <>
      <TouchWalkKeys light={light !== 'none'} driving={hint.driving} />
      <WalkInspection album={album} key={view?.id} viewer={viewer} units={units} />
      <div
        className="pointer-coarse:hidden flex w-max max-w-[62%] shrink-0 flex-wrap justify-center gap-x-3 gap-y-1 self-center text-center rounded-xl border bg-background/90 px-3.5 py-1.5 text-xs text-foreground shadow-md"
        data-testid="walk-controls-hud"
      >
        <WalkControls flying={flying} onPoint={point} abilities={view?.props?.walkProfile?.abilities} light={light} behind={behind} />
      </div>
    </>
  )
}
