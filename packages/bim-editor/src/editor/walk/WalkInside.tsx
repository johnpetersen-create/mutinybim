'use client'

import { useEffect, useState } from 'react'
import { insideWords, type InsideWords, type UnitSystem } from '@permitzip/bim-kernel'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'

interface Shown extends InsideWords {
  /** Whose window it is, when it isn't this walker's. */
  readonly by: string | null
}

/** What the round window someone holds open in the walk shows: the thing under its middle, the layers and what the model doesn't say. */
export function WalkInside({ viewer, units }: { readonly viewer: ModelViewer3D; readonly units: UnitSystem }) {
  const [shown, setShown] = useState<Shown | null>(null)
  useEffect(() => viewer.onWalkInside?.((view) => {
    const next = view && { by: view.by, ...insideWords(view.window, units) }
    // The aim moves with every step. The page is only drawn again when the words change.
    setShown((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next))
  }), [viewer, units])
  if (!shown) return null
  const { by, name, size, within, behind, layers, notes } = shown
  // The keyboard help wraps to as many rows as it needs. Stay in the stack
  // above it. Only a wide touch display has free space beside its walking pad.
  return (
    <div role="status" data-testid="walk-inside" className="pointer-events-none z-20 mr-2 mb-2 w-64 max-w-[calc(100%-1rem)] shrink-0 self-end rounded-lg border bg-background/95 px-3 py-2 text-xs text-foreground shadow-md max-[32rem]:mx-2 max-[32rem]:mb-3.5 max-[32rem]:w-auto max-[32rem]:self-stretch min-[32rem]:pointer-coarse:absolute min-[32rem]:pointer-coarse:right-2 min-[32rem]:pointer-coarse:bottom-0 min-[32rem]:pointer-coarse:m-0 min-[32rem]:pointer-coarse:max-w-[calc(100%-21rem)]">
      {by !== null && <p className="text-muted-foreground">{by} is looking at</p>}
      <p className="text-sm font-semibold">{name}</p>
      {size && <p className="tabular-nums">{size}</p>}
      {within && <p className="mt-1 text-muted-foreground">In {within}</p>}
      {behind && <p className="mt-1 text-muted-foreground">Behind {behind}</p>}
      {layers.length > 0 && (
        <ol className="mt-1.5 border-t pt-1.5">
          {layers.map((layer, i) => (
            // Two layers of a wall can be alike, and their order is what tells them apart.
            <li key={i} className="flex justify-between gap-3"><span>{layer.name}</span><span className="shrink-0 tabular-nums text-muted-foreground">{layer.size}</span></li>
          ))}
        </ol>
      )}
      {notes.map((note) => <p key={note} className="mt-1.5 font-medium">{note}</p>)}
    </div>
  )
}
