'use client'
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react'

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
  const seek = (position: number) => {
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
    const remainingMs = (next.seconds - frame.seconds) * 1000 - interval.elapsedMs
    const timer = window.setTimeout(() => {
      if (clock.current !== interval) return
      seek(index + 1)
      if (index + 1 === last) setPlaying(false)
    }, Math.max(0, Math.ceil(remainingMs / rate)))
    return () => {
      window.clearTimeout(timer)
      interval.elapsedMs += (performance.now() - start) * rate
    }
  }, [playing, index, frame, frames, last, rate])
  return { index, frame, last, rate, setRate, playing, setPlaying, seek }
}
