'use client'

import { TooltipHint } from '../../ui/tooltip'
import { useEffect, useRef } from 'react'
import { ScrollStrip } from '@permitzip/bim-ui'
import { Box, FileText, LayoutDashboard, PanelsTopLeft, Scan, X } from 'lucide-react'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { openItemKey, type DocumentTabText } from './document-tabs'
import { sameOpen, type OpenItem } from './types'

export interface DocumentTab extends DocumentTabText {
  readonly item: OpenItem
}

/**
 * The open sheets and views, in the order they were opened, on the band above
 * the drawing. Click one to show it. The last one stays.
 */
export function DocumentTabBar({
  tabs,
  active,
  onActivate,
  onClose,
}: {
  readonly tabs: readonly DocumentTab[]
  readonly active: OpenItem
  readonly onActivate: (item: OpenItem) => void
  readonly onClose: (item: OpenItem) => void
}) {
  const activeKey = openItemKey(active)
  const activeRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const node = activeRef.current
    if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeKey])

  return (
    <ScrollStrip label="open documents" role="tablist" aria-label="Open sheets and views" data-testid="document-tabs" rowClassName="gap-1 px-2 py-1">
      {tabs.map((tab) => {
        const key = openItemKey(tab.item)
        const Icon = tab.item.kind === 'hub' ? LayoutDashboard : tab.item.kind === 'sheet' ? FileText : tab.item.kind === 'view' ? PanelsTopLeft : tab.item.mode === '3d' ? Box : Scan
        const on = sameOpen(tab.item, active)
        return (
          <div
            key={key}
            ref={on ? activeRef : undefined}
            className={cn('flex max-w-52 shrink-0 items-center rounded-lg border', on ? 'border-border bg-(--mutiny-field) shadow-xs' : 'border-transparent')}
            data-testid={`document-tab-${key}`}
            data-active={on ? 'true' : 'false'}
          >
            <TooltipHint text={tab.title}>
              <Button
                type="button"
                role="tab"
                aria-selected={on}
                variant="ghost"
                size="sm"
                className={cn('h-7 min-w-0 flex-1 justify-start gap-2 px-2 text-xs', on ? 'font-semibold hover:bg-transparent' : 'text-muted-foreground')}
                onClick={() => onActivate(tab.item)}
              >
                <Icon aria-hidden className="size-3.5" />
                <span className="sr-only">{tab.kindLabel}</span>
                <span className="truncate">{tab.label}</span>
              </Button>
            </TooltipHint>
            {tabs.length > 1 ? (
              <Button type="button" variant="ghost" size="icon-sm" className="mr-0.5 size-5 shrink-0" aria-label={`Close ${tab.title}`} onClick={() => onClose(tab.item)}>
                <X />
              </Button>
            ) : null}
          </div>
        )
      })}
    </ScrollStrip>
  )
}
