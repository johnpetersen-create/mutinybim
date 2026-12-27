'use client'

import { useEffect, useState } from 'react'
import { Users } from 'lucide-react'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

export interface WalkSession {
  shareWalk(count: (n: number) => void): (() => void) | undefined
}

const WALK_ALONE_KEY = 'mutiny.walk.alone'

/** People walking the same branch see each other. Someone who walks alone stays alone in this browser until they turn it back on. */
export function WalkTogetherButton({ session }: { session: WalkSession }) {
  const [active, setActive] = useState(() => {
    try {
      return localStorage.getItem(WALK_ALONE_KEY) !== '1'
    } catch {
      return true
    }
  })
  const [others, setOthers] = useState(0)
  useEffect(() => {
    return active ? session.shareWalk(setOthers) : undefined
  }, [active, session])
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="sm"
          variant={active ? 'secondary' : 'outline'}
          className="mt-2 w-full"
          aria-pressed={active}
          aria-label="Walk together"
          onClick={(event) => {
            setOthers(0)
            setActive(!active)
            try {
              localStorage.setItem(WALK_ALONE_KEY, active ? '1' : '0')
            } catch {
              // Private browsing: the choice lasts for this walk.
            }
            if (event.detail > 0) event.currentTarget.blur()
          }}
        >
          <Users data-icon="inline-start" />
          {active ? (others ? `Walking with ${others}` : 'Together · Just you') : 'Walking alone'}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {active ? 'Others walking this branch see you, and you see them. Click to walk alone' : 'Nobody sees you, and you see nobody. Click to walk together'}
      </TooltipContent>
    </Tooltip>
  )
}
