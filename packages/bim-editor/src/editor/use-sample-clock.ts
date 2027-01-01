'use client'
// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from 'react'

/** Read local playback time from irregular samples without changing the recorded data.
 * The caller keys its player by run so a different recording starts at frame zero.
 */
export function useSampleClock<T extends { readonly seconds: number }>(frames: readonly T[], initialRate: number) {
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [rate, setRate] = useState(initialRate)
  // Keep the elapsed simulation time through pause and speed changes. A seek
  // gets a new clock so the old timer cleanup cannot move the new position.
  const clock = useRef({ elapsedMs: 0 })
  // The display can sample sub-frame time without rerendering the rail on every tick.
  const startMs = useRef<number | undefined>(undefined)
  const seek = (position: number) => {
    startMs.current = undefined
    clock.current = { elapsedMs: 0 }
    setIndex(position)
  }
  const last = frames.length - 1
  const frame = frames[index]
  useEffect(() => {
    const next = frames[index + 1]
    if (!playing || !frame || !next) return
    const interval = clock.current
    const start = performance.now()
    startMs.current = start
    const remainingMs = (next.seconds - frame.seconds) * 1000 - interval.elapsedMs
    const timer = window.setTimeout(() => {
      if (clock.current !== interval) return
      seek(index + 1)
      if (index + 1 === last) setPlaying(false)
    }, Math.max(0, Math.ceil(remainingMs / rate)))
    return () => {
      window.clearTimeout(timer)
      startMs.current = undefined
      interval.elapsedMs += (performance.now() - start) * rate
    }
  }, [playing, index, frame, frames, last, rate])
  const seconds = useCallback(() => {
    const base = frame?.seconds ?? 0
    const next = frames[index + 1]?.seconds ?? base
    const active = startMs.current === undefined ? 0 : (performance.now() - startMs.current) * rate
    return Math.min(next, base + (clock.current.elapsedMs + active) / 1000)
  }, [index, frame, frames, rate])
  return { index, seconds, frame, last, rate, setRate, playing, setPlaying, seek }
}
