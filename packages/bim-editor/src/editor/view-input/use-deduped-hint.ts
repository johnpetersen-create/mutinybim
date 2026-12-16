import { useCallback, useLayoutEffect, useRef } from 'react'

/** Keep the drawing's deduplication in sync when another surface updates the same status line. */
export function useHintRef(text: string | null) {
  const current = useRef(text)
  useLayoutEffect(() => {
    current.current = text
  }, [text])
  return current
}

/** One status channel for the drawing, its first-use hints and its grips. */
export function useDedupedHint(
  sink: (msg: string | null) => void,
  tool: string,
  selectedIds: readonly string[],
  shared?: { current: string | null },
) {
  // Bridges without a shared status line cannot tell us what the host now shows.
  // Invalidate before child effects run. Null is a real request to hide the hint.
  const local = useRef<string | null | undefined>(undefined)
  useLayoutEffect(() => {
    local.current = undefined
  }, [sink, tool, selectedIds])
  const last = shared ?? local
  const hovered = useRef<string | null>(null)
  const emitHint = useCallback(
    (msg: string | null) => {
      hovered.current = null
      if (last.current === msg) return
      last.current = msg
      sink(msg)
    },
    [last, sink],
  )

  // A result, refusal or another surface's message may have replaced the hover.
  const clearHoverHint = useCallback(() => {
    if (hovered.current !== null && (last.current === undefined || last.current === hovered.current)) emitHint(null)
    hovered.current = null
  }, [emitHint, last])
  const hoverHint = useCallback(
    (msg: string | null) => {
      if (msg === null) return clearHoverHint()
      emitHint(msg)
      hovered.current = msg
    },
    [clearHoverHint, emitHint],
  )
  return { emitHint, hoverHint, clearHoverHint }
}
