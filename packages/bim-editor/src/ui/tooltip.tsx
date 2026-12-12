'use client'

import type { ComponentProps, ReactElement } from 'react'
import { Tooltip, TooltipContent as SharedContent, TooltipProvider, TooltipTrigger } from '@permitzip/bim-ui'
import { usePortalContainer, useResolvedOverlayCollision } from './overlay-boundary'

/** The editor owns its fullscreen mount and docked window bounds. */
function TooltipContent({ collisionPadding, collisionBoundary, ...props }: ComponentProps<typeof SharedContent>) {
  const overlay = useResolvedOverlayCollision(collisionBoundary, typeof collisionPadding === 'number' ? collisionPadding : undefined)
  const container = usePortalContainer()
  return (
    <SharedContent
      container={container}
      collisionBoundary={overlay.collisionBoundary}
      collisionPadding={collisionPadding ?? overlay.collisionPadding}
      {...props}
    />
  )
}

function TooltipHint({ text, children }: { text?: string; children: ReactElement }) {
  if (!text) return children
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  )
}

export { Tooltip, TooltipContent, TooltipHint, TooltipProvider, TooltipTrigger }
