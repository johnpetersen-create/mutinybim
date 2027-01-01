// SPDX-License-Identifier: Apache-2.0
'use client'

import { ArrowDownRight, ChevronLeft, ChevronRight, Hand, Highlighter, MoveHorizontal, PanelRight, Scan, Square, ZoomIn, ZoomOut } from 'lucide-react'
import { Button, Input, NativeSelect } from '@permitzip/bim-ui'
import type { PdfMarkupStyle } from '@permitzip/bim-kernel'
import type { useDrawingZoom } from '../views-sheets/drawing-zoom'

export interface PdfNavigation {
  page: number
  markedPages: number[]
  onPage: (page: number) => void
}

interface Props extends PdfNavigation {
  pages: number
  camera: ReturnType<typeof useDrawingZoom>
  fitWidth: () => void
  tool: PdfMarkupStyle | 'pan'
  choose: (tool: PdfMarkupStyle | 'pan') => void
  editable: boolean
  canEdit: boolean
  showRail: boolean
  toggleRail: () => void
  count: number
}

const tools = [
  { type: 'pan', label: 'Pan', Icon: Hand },
  { type: 'highlight', label: 'Highlight', Icon: Highlighter },
  { type: 'rect', label: 'Box', Icon: Square },
  { type: 'arrow', label: 'Arrow', Icon: ArrowDownRight },
] as const

export function PdfPageTools({ page, pages, onPage, markedPages, camera, fitWidth, tool, choose, editable, canEdit, showRail, toggleRail, count }: Props) {
  function jump(input: HTMLInputElement) {
    const n = Number(input.value)
    if (/^\d+$/.test(input.value) && n >= 1 && n <= pages) onPage(n)
    else input.value = String(page)
  }
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-y border-(--mutiny-border) px-2 py-1 text-xs">
    <div role="group" aria-label="Pages" className="flex items-center gap-1">
      <Button variant="ghost" size="icon-sm" aria-label="Previous" title="Previous page (Page Up)" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft /></Button>
      <Input aria-label="Page number" inputMode="numeric" className="h-7 w-12 px-1 text-center tabular-nums"
        defaultValue={page} onFocus={e => e.currentTarget.select()} onBlur={e => jump(e.currentTarget)}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); jump(e.currentTarget) }
          if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.value = String(page) }
        }} />
      <span className="whitespace-nowrap tabular-nums">of {pages}</span>
      <Button variant="ghost" size="icon-sm" aria-label="Next" title="Next page (Page Down)" disabled={page >= pages} onClick={() => onPage(page + 1)}><ChevronRight /></Button>
      {markedPages.length > 0 && <NativeSelect aria-label="Marked pages" className="h-7 w-28 px-1 text-xs"
        value={markedPages.includes(page) ? String(page) : ''} onChange={event => onPage(Number(event.target.value))}>
        <option value="" disabled>Marked pages</option>
        {markedPages.map(n => <option key={n} value={n}>Marked · {n}</option>)}
      </NativeSelect>}
    </div>
    <div role="group" aria-label="Zoom" className="flex items-center">
      <Button variant="ghost" size="icon-sm" aria-label="Zoom out" title="Zoom out (−)" onClick={camera.zoomOut} disabled={camera.zoom <= camera.limits.min}><ZoomOut /></Button>
      <Button variant="ghost" size="sm" aria-label="Actual size" title="Actual size (100%)" className="w-14 tabular-nums" onClick={camera.actualSize}>{camera.percent}%</Button>
      <Button variant="ghost" size="icon-sm" aria-label="Zoom in" title="Zoom in (+)" onClick={camera.zoomIn} disabled={camera.zoom >= camera.limits.max}><ZoomIn /></Button>
      <Button variant="ghost" size="sm" aria-label="Fit page" title="Fit page (F)" onClick={camera.fit}><Scan /><span className="hidden @[1100px]:inline">Fit page</span></Button>
      <Button variant="ghost" size="sm" aria-label="Fit width" title="Fit width (W)" onClick={fitWidth}><MoveHorizontal /><span className="hidden @[1100px]:inline">Fit width</span></Button>
    </div>
    <div className="flex items-center gap-1" role="group" aria-label="PDF tools">
      {tools.map(({ type, label, Icon }) => type !== 'pan' && !canEdit ? null :
        <Button key={type} variant={tool === type ? 'default' : 'ghost'} size="sm" disabled={type !== 'pan' && !editable}
          aria-label={label} title={label} aria-pressed={tool === type} onClick={() => choose(type)}>
          <Icon /><span className="hidden @[820px]:inline">{label}</span>
        </Button>)}
    </div>
    <Button size="sm" variant={showRail ? 'outline' : 'ghost'} className="ml-auto" aria-expanded={showRail} onClick={toggleRail}>
      <PanelRight />Markups ({count})
    </Button>
  </div>
}
