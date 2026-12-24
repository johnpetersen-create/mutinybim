'use client'

import { useEffect, useState } from 'react'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { Slider } from '../../ui/slider'
import { WalkAvatarPicker, type AvatarViewer } from '../orientation/WalkAvatarPicker'
import { WalkTogetherButton, type WalkSession } from './WalkTogetherButton'

/** Keys that adjust a slider thumb; stop them from bubbling to the menu's roving focus or the window's geometry nudge, while leaving Escape and Tab alone. */
export const SLIDER_ADJUST_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])

/** Only while walking: the pace, who you walk as, and whether others see you. */
export function WalkTools({ viewer, inside, session }: {
  readonly viewer: Pick<ModelViewer3D, 'walkSpeed' | 'setWalkSpeed' | 'onWalkSpeedChange'> & AvatarViewer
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
      {inside && <WalkAvatarPicker viewer={viewer} />}
      {inside && session && <WalkTogetherButton session={session} />}
    </div>
  )
}
