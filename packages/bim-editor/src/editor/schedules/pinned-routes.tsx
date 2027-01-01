import { createContext, useContext, useState, type ReactNode } from 'react'
import type { FormRoute, ModelState } from '@permitzip/bim-kernel'

/** A result a person kept, with the model snapshot it came from. Nothing later writes to either. */
export interface PinnedRoute {
  readonly route: FormRoute
  readonly model: ModelState
}

/** How a pinned result stands beside the live one, in words. Snapshots are compared by content: two can share a revision. */
export function pinnedStanding(pinned: PinnedRoute, live: FormRoute | null): string {
  if (!live) return 'No live result to compare with. This is what was pinned.'
  if (live.snapshot === pinned.route.snapshot) return 'Same model snapshot as the live result.'
  return 'Out of date: pinned from a different snapshot of the model. It stays as it was pinned.'
}

// A schedule can close while the editor stays open. Keep its result on that
// editor only, so another session with the same model id starts empty.
const newPins = () => new Map<string, PinnedRoute>()
const usePins = () => useState(newPins)
const PinContext = createContext<ReturnType<typeof usePins> | null>(null)

export function RoutePinProvider({ children }: { readonly children: ReactNode }) {
  const pins = usePins()
  return <PinContext.Provider value={pins}>{children}</PinContext.Provider>
}

/** The outlet and fitting schedules for a subject share its pin. A standalone
 * viewer without an editor provider keeps its own pins for its lifetime. */
export function usePinnedRoute(modelId: string, subject: string | null | undefined) {
  const local = usePins()
  const [pins, setPins] = useContext(PinContext) ?? local
  const key = JSON.stringify([modelId, subject ?? null])
  const setPinned = (pin: PinnedRoute | null) => setPins((current) => {
    const next = new Map(current)
    if (pin) next.set(key, pin)
    else next.delete(key)
    return next
  })
  return { pinned: pins.get(key) ?? null, setPinned }
}
