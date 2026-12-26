import { useEffect, useState } from 'react'

/** A guest link says it is about to end this long before it does. */
const WARN_MS = 10 * 60_000

/** Whether a guest link that ends at `at` is about to. */
export function useEndsSoon(at: number | null): boolean {
  const [soon, setSoon] = useState(false)
  useEffect(() => {
    const left = at === null ? Infinity : at - Date.now() - WARN_MS
    setSoon(left <= 0)
    if (left <= 0 || left === Infinity) return
    const timer = setTimeout(() => setSoon(true), left)
    return () => clearTimeout(timer)
  }, [at])
  return soon
}

export const clockTime = (at: number): string => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
