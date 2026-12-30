'use client'

import { useMemo, useRef } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { setOrder, type Sheet } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { TooltipHint } from '../../ui/tooltip'
import type { OpenItem } from './types'

/** Page through the live printed set, independent of open tabs, browser groups and search. */
export function useSheetPager(sheets: readonly Sheet[] | undefined, current: Sheet | null, open: (item: OpenItem) => void) {
  const group = useRef<HTMLDivElement>(null)
  const ordered = useMemo(() => sheets ? setOrder(sheets) : [], [sheets])
  const position = current ? ordered.indexOf(current) : -1
  if (!current || position < 0 || ordered.length < 2) return null

  const previous = ordered[position - 1]
  const next = ordered[position + 1]
  function turn(sheet: Sheet) {
    open({ kind: 'sheet', id: sheet.id })
  }

  // DrawingCanvas has first refusal for selections, tools, and in-place edits.
  function onKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
    const back = event.key === 'ArrowLeft' || event.key === 'PageUp'
    if (!back && event.key !== 'ArrowRight' && event.key !== 'PageDown') return false
    const destination = back ? previous : next
    if (!destination) return false
    const target = event.target
    // After opening a sheet, focus can still be on its browser row or document tab.
    // Never claim a key aimed at another control, including a menu or an editor.
    if (target !== document.body && target !== window && target !== document) {
      if (!(target instanceof HTMLElement)) return false
      if (target.matches('[data-sheet-link][aria-current=page]')) group.current?.focus({ preventScroll: true })
      else if (!group.current?.contains(target)) return false
    }
    event.preventDefault()
    turn(destination)
    return true
  }

  function button(sheet: Sheet | undefined, back: boolean) {
    const label = back ? 'Previous sheet' : 'Next sheet'
    const keys = back ? 'ArrowLeft PageUp' : 'ArrowRight PageDown'
    const scope = sheet?.props?.numberingScope?.trim()
    const hint = sheet
      ? `${label} · ${sheet.number}${scope ? ` [${scope}]` : ''} ${sheet.title} (${back ? '← or Page Up' : '→ or Page Down'})`
      : back ? 'First sheet' : 'Last sheet'
    const Icon = back ? ChevronLeft : ChevronRight
    return (
      <TooltipHint text={hint}>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} aria-keyshortcuts={keys}
          disabled={!sheet} onClick={() => sheet && turn(sheet)}>
          <Icon aria-hidden />
        </Button>
      </TooltipHint>
    )
  }

  const controls = (
    <div ref={group} role="group" aria-label="Browse drawing set" tabIndex={-1}
      className="flex shrink-0 items-center gap-1 border-r px-1 text-xs tabular-nums">
      {button(previous, true)}
      <span aria-live="polite" aria-atomic="true">
        <span className="sr-only">{current.number}, sheet </span>{position + 1} of {ordered.length}
      </span>
      {button(next, false)}
    </div>
  )
  return { controls, onKey }
}
