'use client'

import { useEffect, useId, useRef, useState } from 'react'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { Switch } from '@permitzip/bim-ui'
import { Slider } from '../../ui/slider'
import { WalkAvatarPicker, type AvatarViewer } from '../orientation/WalkAvatarPicker'
import { WalkTogetherButton, type WalkSession } from './WalkTogetherButton'

/** Keys that adjust a slider thumb; stop them from bubbling to the menu's roving focus or the window's geometry nudge, while leaving Escape and Tab alone. */
export const SLIDER_ADJUST_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])

/** Older viewers and test doubles may omit the hand-visibility preference methods. */
export type WalkHandsViewer = Partial<Pick<ModelViewer3D, 'walkShowHands' | 'setWalkShowHands' | 'onWalkShowHandsChange'>>

const WALK_SHOW_HANDS_KEY = 'mutiny.walk.show-hands'
/** Private browsing: the choice lasts while this page is open. */
let unsavedShowHands: boolean | undefined

function readSavedShowHands(): boolean | null {
  if (unsavedShowHands !== undefined) return unsavedShowHands
  try {
    const raw = localStorage.getItem(WALK_SHOW_HANDS_KEY)
    return raw === '0' ? false : raw === '1' ? true : null
  } catch {
    return null
  }
}

function rememberShowHands(next: boolean): void {
  try {
    localStorage.setItem(WALK_SHOW_HANDS_KEY, next ? '1' : '0')
    unsavedShowHands = undefined
  } catch {
    unsavedShowHands = next
  }
}

function WalkShowHandsToggle({ viewer }: { readonly viewer: WalkHandsViewer }) {
  const id = useId()
  const labelClick = useRef(false)
  const [shown, setShown] = useState(() => readSavedShowHands() ?? viewer.walkShowHands?.() ?? true)

  useEffect(() => {
    if (!viewer.setWalkShowHands) return
    const saved = readSavedShowHands()
    if (saved !== null) {
      viewer.setWalkShowHands(saved)
      setShown(saved)
    } else {
      setShown(viewer.walkShowHands?.() ?? true)
    }
    return viewer.onWalkShowHandsChange?.(setShown)
  }, [viewer])

  if (!viewer.setWalkShowHands) return null

  return (
    <div className="mt-2 flex items-center justify-between gap-2">
      <label
        htmlFor={id}
        className="cursor-pointer select-none text-xs font-normal text-muted-foreground"
        onClick={(event) => {
          // A label forwards a click with detail 0, just like keyboard activation.
          labelClick.current = event.detail > 0
        }}
      >
        Show hands
      </label>
      <Switch
        id={id}
        checked={shown}
        aria-label="Show hands"
        data-testid="walk-show-hands-toggle"
        onCheckedChange={(next) => {
          rememberShowHands(next)
          setShown(next)
          viewer.setWalkShowHands?.(next)
        }}
        onClick={(e) => {
          // Space jumps while walking; a focused switch would toggle again.
          if (e.detail > 0 || labelClick.current) e.currentTarget.blur()
          labelClick.current = false
        }}
      />
    </div>
  )
}

/** Only while walking: the pace, hand visibility, who you walk as, and whether others see you. */
export function WalkTools({ viewer, inside, session }: {
  readonly viewer: Pick<ModelViewer3D, 'walkSpeed' | 'setWalkSpeed' | 'onWalkSpeedChange'> & AvatarViewer & WalkHandsViewer
  /** On their feet in the building, not flying the camera past it. */
  readonly inside: boolean
  readonly session?: WalkSession | null | undefined
}) {
  /** The walk's pace, as the slider shows it (the wheel turns it too, so the viewer is the one to ask). */
  const [speed, setSpeed] = useState(() => viewer.walkSpeed())
  useEffect(() => {
    setSpeed(viewer.walkSpeed())
    return viewer.onWalkSpeedChange(setSpeed)
  }, [viewer])
  return (
    <div
      className="w-44 rounded-md border bg-background/95 p-1.5 shadow-sm"
      data-testid="orientation-walk-speed"
      onKeyDown={(e) => {
        if (SLIDER_ADJUST_KEYS.has(e.key)) e.stopPropagation()
      }}
    >
      <div className="flex items-center justify-between gap-2 pb-1">
        <span className="text-xs font-normal text-muted-foreground">Walk speed</span>
        <span className="font-mono text-xs text-muted-foreground">{Math.round(speed * 100)}%</span>
      </div>
      {/* The slider works in log terms, so its middle is 100% and every step feels the same. */}
      <Slider
        value={[Math.log10(speed)]}
        min={-1}
        max={1}
        step={0.05}
        aria-label="Walk speed"
        onValueChange={(values) => {
          const next = values[0]
          if (next !== undefined) viewer.setWalkSpeed(Math.pow(10, next))
        }}
      />
      {inside && <WalkShowHandsToggle viewer={viewer} />}
      {inside && <WalkAvatarPicker viewer={viewer} />}
      {inside && session && <WalkTogetherButton session={session} />}
    </div>
  )
}
