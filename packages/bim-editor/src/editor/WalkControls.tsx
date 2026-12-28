'use client'

import { useCallback, useEffect } from 'react'
import { GAME_WALK_HELP } from '@permitzip/bim-viewer-3d/startup'
import { Button } from '@permitzip/bim-ui'
import { WALK_INSIDE_KEY, WALK_LETTERS, WALK_LIGHT_KEY, type WalkProfile } from '@permitzip/bim-kernel'
import { WALK_VIEW_KEY } from '@permitzip/bim-kernel/walk-keys'
import { typingInField } from './input/typing-in-field'
import { setWalkControlsHidden, useWalkControlsHidden } from './walk-controls-hidden'

/** The walk keys, which a person can put away and call back with H. The choice is kept in this browser. */
export function WalkControls({ flying, abilities, onPoint, light = 'none', behind = false }: { readonly flying: boolean; /** They see themselves from behind. */ readonly behind?: boolean; /** The light the view lets them carry. */ readonly light?: 'none' | 'off' | 'on'; /** Shows everyone in the walk the spot in the middle of the view. */ readonly onPoint: () => void; /** What the open view's walkers may do. Absent: everything. */ readonly abilities?: WalkProfile['abilities'] }) {
  const { fly = true, sprint = true, jump = true, climb = true, changeSpeed = true } = abilities ?? {}
  const space = [jump && (climb ? 'Jump, or climb what you walk into' : 'Jump'), fly && 'Double-tap to fly'].filter(Boolean).join(' · ')
  const hidden = useWalkControlsHidden()
  const toggle = useCallback(() => setWalkControlsHidden(!hidden), [hidden])

  useEffect(() => {
    // Ahead of the editor's own shortcuts, which use H for a wall's height and P to place a part.
    const onKey = (e: KeyboardEvent) => {
      const act = e.code === `Key${WALK_LETTERS.help}` ? toggle : e.code === `Key${WALK_LETTERS.point}` ? onPoint : null
      if (!act || e.metaKey || e.ctrlKey || e.altKey || typingInField(e.target)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      // Held down it acts once, and the editor still doesn't get it.
      if (!e.repeat) act()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [toggle, onPoint])

  return (
    <>
      {!hidden && (
        <>
          <span><strong>{GAME_WALK_HELP.move}</strong> Move</span>
          <span><strong>{GAME_WALK_HELP.look}, pointer or swipe</strong> Look</span>
          <span><strong>Click</strong> Lock cursor</span>
          <span><strong>Pinch</strong> Zoom</span>
          {changeSpeed && <span><strong>Wheel</strong> Speed</span>}
          {flying ? (
            <span role="status"><strong>Flying</strong> · Look up or down as you move forward · {sprint ? GAME_WALK_HELP.flight : GAME_WALK_HELP.glide}</span>
          ) : (
            <>
              {space && <span><strong>{GAME_WALK_HELP.jump}</strong> {space}</span>}
              {sprint && <span><strong>{GAME_WALK_HELP.sprint}</strong> Sprint</span>}
            </>
          )}
          <span><strong>{WALK_LETTERS.up}</strong> {flying ? 'Use, when offered' : 'Use'}</span>
          <span><strong>{GAME_WALK_HELP.crouch}</strong> Crouch</span>
          <span><strong>{WALK_LETTERS.point}</strong> Point</span>
          {light !== 'none' && <span><strong>{WALK_LIGHT_KEY.label}</strong> Flashlight {light}</span>}
          <span><strong>{WALK_VIEW_KEY.label}</strong> {behind ? 'See from your eyes' : 'See yourself'}</span>
          <span><strong>Hold {WALK_INSIDE_KEY.label}</strong> Look inside</span>
          <span><strong>Esc</strong> Exit</span>
        </>
      )}
      <Button
        variant="ghost"
        className="pointer-events-auto h-auto gap-1 px-1 py-0 text-xs font-normal"
        aria-expanded={!hidden}
        onClick={(e) => {
          toggle()
          // Space jumps while walking; a focused button would take it.
          e.currentTarget.blur()
        }}
        data-testid="walk-controls-toggle"
      >
        <strong>{WALK_LETTERS.help}</strong> {hidden ? 'Controls' : 'Hide'}
      </Button>
    </>
  )
}
