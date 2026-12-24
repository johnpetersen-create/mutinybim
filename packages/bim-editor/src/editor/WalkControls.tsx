'use client'

import { useCallback, useEffect, useState } from 'react'
import { GAME_WALK_HELP } from '@permitzip/bim-viewer-3d/startup'
import { Button } from '@permitzip/bim-ui'
import { typingInField } from './input/typing-in-field'

const HIDDEN_KEY = 'mutiny.walk.controls-hidden'

function wasHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1'
  } catch {
    return false
  }
}

/** The walk keys, which a person can put away and call back with H. The choice is kept in this browser. */
export function WalkControls({ flying }: { readonly flying: boolean }) {
  const [hidden, setHidden] = useState(wasHidden)
  const toggle = useCallback(() => {
    setHidden(!hidden)
    try {
      localStorage.setItem(HIDDEN_KEY, hidden ? '0' : '1')
    } catch {
      // Private browsing: the choice lasts while this screen is open.
    }
  }, [hidden])

  useEffect(() => {
    // Ahead of the editor's own shortcuts, which use H for a wall's height.
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'KeyH' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || typingInField(e.target)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      toggle()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [toggle])

  return (
    <>
      {!hidden && (
        <>
          <span><strong>{GAME_WALK_HELP.move}</strong> Move</span>
          <span><strong>Move pointer or swipe</strong> Look</span>
          <span><strong>Click</strong> Lock cursor</span>
          <span><strong>Pinch</strong> Zoom</span>
          <span><strong>Wheel</strong> Speed</span>
          {flying ? (
            <span role="status"><strong>Flying</strong> · Look up or down as you move forward · {GAME_WALK_HELP.flight}</span>
          ) : (
            <>
              <span><strong>{GAME_WALK_HELP.jump}</strong> Jump · Double-tap to fly</span>
              <span><strong>{GAME_WALK_HELP.sprint}</strong> Sprint</span>
            </>
          )}
          <span><strong>E</strong> Use</span>
          <span><strong>{GAME_WALK_HELP.crouch}</strong> Crouch</span>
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
        <strong>H</strong> {hidden ? 'Controls' : 'Hide'}
      </Button>
    </>
  )
}
