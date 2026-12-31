'use client'

import { Fragment, useCallback, useEffect, useRef, type ReactNode } from 'react'
import ArrowDown from 'lucide-react/icons/arrow-down'
import ArrowLeft from 'lucide-react/icons/arrow-left'
import ArrowRight from 'lucide-react/icons/arrow-right'
import ArrowUp from 'lucide-react/icons/arrow-up'
import type { WalkDriving } from '@permitzip/bim-viewer-3d'
import { WALK_INSIDE_KEY, WALK_LETTERS, WALK_LIGHT_KEY, WALK_VIEW_KEY } from '@permitzip/bim-kernel/walk-keys'
import { Button, cn } from '@permitzip/bim-ui'

const WALK_KEYS = [
  { code: `Key${WALK_LETTERS.up}`, label: 'Use', at: 'col-start-1 row-start-1' },
  { code: `Key${WALK_LETTERS.forward}`, label: 'Forward', at: 'col-start-2 row-start-1', icon: ArrowUp },
  { code: 'Space', label: 'Jump', at: 'col-start-3 row-start-1' },
  { code: `Key${WALK_LETTERS.left}`, label: 'Left', at: 'col-start-1 row-start-2', icon: ArrowLeft },
  { code: `Key${WALK_LETTERS.back}`, label: 'Back', at: 'col-start-2 row-start-2', icon: ArrowDown },
  { code: `Key${WALK_LETTERS.right}`, label: 'Right', at: 'col-start-3 row-start-2', icon: ArrowRight },
] as const
const STEERING = new Set<string>([WALK_LETTERS.forward, WALK_LETTERS.left, WALK_LETTERS.back, WALK_LETTERS.right].map((letter) => `Key${letter}`).concat('Space'))

function send(type: 'keydown' | 'keyup', code: string) {
  window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }))
}

/** A button is the existing key. Release on every pointer ending, losing focus,
 * a change of machine, or unmount; never leave a held actuator in the old mode. */
function TouchKey({ code, label, className, children }: { readonly code: string; readonly label: string; readonly className?: string; readonly children: ReactNode }) {
  const held = useRef(new Set<number>())
  const releaseAll = useCallback(() => {
    if (held.current.size === 0) return
    held.current.clear()
    send('keyup', code)
  }, [code])
  const release = useCallback((pointerId: number) => {
    if (held.current.delete(pointerId) && held.current.size === 0) send('keyup', code)
  }, [code])
  useEffect(() => {
    const ended = (e: PointerEvent) => release(e.pointerId)
    const hidden = () => { if (document.hidden) releaseAll() }
    window.addEventListener('pointerup', ended, true)
    window.addEventListener('pointercancel', ended, true)
    window.addEventListener('blur', releaseAll)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('pointerup', ended, true)
      window.removeEventListener('pointercancel', ended, true)
      window.removeEventListener('blur', releaseAll)
      document.removeEventListener('visibilitychange', hidden)
      releaseAll()
    }
  }, [release, releaseAll])
  return <Button type="button" variant="outline" aria-label={label} className={cn('touch-none bg-(--mutiny-panel)/90 p-0 text-xs', className)}
    onContextMenu={(e) => e.preventDefault()}
    onClick={(e) => {
      // Enter, Space and assistive clicks have no pointer press to send.
      if (e.detail !== 0 || held.current.size) return
      send('keydown', code)
      send('keyup', code)
    }}
    onPointerDown={(e) => {
      if (e.button > 0) return
      e.preventDefault()
      if (held.current.has(e.pointerId)) return
      const first = held.current.size === 0
      held.current.add(e.pointerId)
      try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* Window pointer-end listeners still release it. */ }
      if (first) send('keydown', code)
    }}
    onPointerUp={(e) => release(e.pointerId)}
    onPointerCancel={(e) => release(e.pointerId)}
    onLostPointerCapture={(e) => release(e.pointerId)}>
    {children}
  </Button>
}

/** Machine selection changes reset the held keys, even if the next machine
 * has the same name and controls. A stop message alone never remounts them. */
export function TouchWalkKeys({ light, driving }: { readonly light: boolean; readonly driving?: WalkDriving | undefined }) {
  const scope = JSON.stringify([driving?.partId, driving?.travels, driving?.controls.map(({ keys }) => keys)])
  return <KeyDock key={scope} light={light} driving={driving} />
}

function KeyDock({ light, driving }: { readonly light: boolean; readonly driving?: WalkDriving | undefined }) {
  const parked = driving !== undefined && !driving.travels
  // Preserve the two-row walking pad below the meeting. In a machine,
  // reserve the right side for actuators and keep auxiliary keys below steering.
  const view = { code: WALK_VIEW_KEY.code, label: 'View', at: driving ? 'col-start-2 row-start-3' : 'col-start-4 row-start-1' }
  const lamp = { code: WALK_LIGHT_KEY.code, label: 'Light', at: driving ? 'col-start-1 row-start-3' : 'col-start-4 row-start-2' }
  const inside = { code: WALK_INSIDE_KEY.code, label: 'Inside', at: driving ? 'col-start-3 row-start-3' : 'col-start-5 row-start-1' }
  const keys = [...WALK_KEYS, view, inside, ...(light ? [lamp] : [])].filter(({ code }) => !parked || !STEERING.has(code))
  const named = (label: string) => driving && label === 'Use' ? 'Get off' : driving && label === 'Jump' ? 'Brake' : label
  const buttons = (
    <div className={cn('select-none', driving ? 'grid grid-cols-3 shrink-0 gap-1' : 'pointer-events-auto ml-3 hidden shrink-0 grid-cols-5 gap-1.5 self-start pointer-coarse:grid')} data-testid="walk-touch-keys">
      {keys.map(({ code, label, at, ...rest }) => <TouchKey key={code} code={code} label={named(label)} className={cn(driving ? 'size-11' : 'size-14', at)}>
        {'icon' in rest ? <rest.icon /> : named(label)}
      </TouchKey>)}
    </div>
  )
  if (!driving) return buttons
  return (
    <div className="pointer-events-none mx-3 hidden shrink-0 flex-col gap-1 pointer-coarse:flex" data-testid="walk-touch-machine">
      <div className="pointer-events-none self-center max-w-full rounded-(--mutiny-radius) bg-(--mutiny-panel)/90 text-(--mutiny-text) px-2 py-1 text-center text-xs">
        <strong className="break-words">{driving.name}</strong>
        {driving.stopped && <p role="status" className="break-words">{driving.stopped}</p>}
      </div>
      <div className="flex items-end justify-between gap-2">
        <div className="pointer-events-auto shrink-0">{buttons}</div>
        {driving.controls.length > 0 && <div role="group" aria-label={`${driving.name} controls`} className="pointer-events-auto grid max-h-[40dvh] min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-1 gap-y-1 overflow-y-auto overscroll-contain rounded-(--mutiny-radius) bg-(--mutiny-panel)/90 text-(--mutiny-text) p-1" data-testid="walk-touch-drive">
          {driving.controls.map(({ name, keys: [increase, decrease] }) => <Fragment key={increase}>
            <span className="min-w-0 break-words text-right text-xs font-medium leading-tight">{name}</span>
            <TouchKey code={`Key${decrease}`} label={`${name} decrease (${decrease})`} className="size-11"><ArrowDown /></TouchKey>
            <TouchKey code={`Key${increase}`} label={`${name} increase (${increase})`} className="size-11"><ArrowUp /></TouchKey>
          </Fragment>)}
        </div>}
      </div>
    </div>
  )
}
