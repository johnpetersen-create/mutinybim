'use client'

import Box from 'lucide-react/icons/box'
import Info from 'lucide-react/icons/info'
import FileStack from 'lucide-react/icons/file-stack'
import Layers from 'lucide-react/icons/layers'
import Move from 'lucide-react/icons/move'
import PanelsTopLeft from 'lucide-react/icons/panels-top-left'
import PencilRuler from 'lucide-react/icons/pencil-ruler'
import Settings2 from 'lucide-react/icons/settings-2'
import type { LucideIcon } from 'lucide-react'
import { Alert, AlertDescription, Button } from '@permitzip/bim-ui'
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '../../ui/dropdown-menu'
import { FOCUSED_ROLE_PRESETS } from '../layout/focused-layout'
import type { MoreTabsHintFor } from '../layout/use-focused-ribbon'
import type { RibbonTab } from './types'

/** The main tabs' icons (the tool dock's mode buttons and More tabs). */
export const TAB_ICONS: Readonly<Record<string, LucideIcon>> = {
  model: Box, annotate: PencilRuler, modify: Move, views: PanelsTopLeft, sheets: FileStack, manage: Settings2,
}

/**
 * Focused layout: the tabs the model doesn't use yet, at the end of the
 * Trades (or Disciplines) menu. Picking one opens it and keeps it shown for
 * the rest of the visit. Nothing renders in Full, where nothing is hidden.
 */
export function MoreTabs({ tabs, separated, onOpen, itemClassName }: { readonly tabs: readonly RibbonTab[]; readonly separated: boolean; readonly onOpen: (id: string) => void; readonly itemClassName?: string }) {
  if (tabs.length === 0) return null
  return (
    <>
      {separated && <DropdownMenuSeparator />}
      <DropdownMenuLabel className="text-xs font-medium text-(--mutiny-muted)">More tabs</DropdownMenuLabel>
      {tabs.map((tab) => {
        const Icon = TAB_ICONS[tab.id] ?? tab.groups.find((g) => g.section === 'create')?.commands[0]?.icon ?? Layers
        return (
          <DropdownMenuItem key={tab.id} className={itemClassName} onSelect={() => onOpen(tab.id)} data-testid={`ribbon-more-tab-${tab.id}`}>
            <Icon />
            {tab.label}
          </DropdownMenuItem>
        )
      })}
    </>
  )
}

/**
 * Focused layout: the one-time "where did it go?" hint (#2275). Tool search
 * just opened a tool whose tab was under More tabs; this says where that tab
 * lives and offers every tab back. A polite status, so a screen reader reads
 * it without moving focus from the tool that was chosen; its buttons are in
 * the tab order. `strip` runs along under the classic ribbon; `card` floats
 * beside the Building Model's tool dock, next to its Trades menu.
 */
export function MoreTabsHint({ hint, menu, placement, onDismiss, onShowEveryTab }: {
  readonly hint: MoreTabsHintFor
  /** The menu that holds More tabs: Disciplines (classic ribbon) or Trades (tool dock). */
  readonly menu: string
  readonly placement: 'strip' | 'card'
  readonly onDismiss: () => void
  readonly onShowEveryTab: () => void
}) {
  const card = placement === 'card'
  const presetLabel = hint.preset && hint.preset !== 'auto' ? FOCUSED_ROLE_PRESETS.find((p) => p.id === hint.preset)?.label : null
  const reason = presetLabel
    ? `the Focused (${presetLabel}) preset keeps other tabs there.`
    : "the Focused layout hides tabs this model doesn't use yet."
  return (
    <Alert
      role="status"
      aria-live="polite"
      aria-label="Where that tab went"
      className={card
        ? 'flex w-72 flex-col gap-2 border-(--mutiny-border) bg-(--mutiny-field) p-3 text-(--mutiny-text) shadow-lg'
        : 'flex items-center gap-2 rounded-none border-x-0 border-b-0 bg-(--mutiny-accent-subtle) px-3 py-1.5 text-(--mutiny-text)'}
      data-testid="ribbon-more-tabs-hint"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-(--mutiny-muted)" />
        <AlertDescription className="min-w-0 flex-1 text-[13px] text-(--mutiny-text)">
          {hint.label} is under <strong>More tabs</strong> in the {menu} menu: {reason} It stays open for this visit.
        </AlertDescription>
      </div>
      <div className={card ? 'flex gap-2 self-end' : 'flex shrink-0 gap-2'}>
        <Button variant="outline" size="sm" className="h-7 text-[13px]" onClick={onShowEveryTab} data-testid="ribbon-more-tabs-hint-full">
          Show every tab
        </Button>
        <Button variant="ghost" size="sm" className="h-7 text-[13px]" onClick={onDismiss} data-testid="ribbon-more-tabs-hint-dismiss">
          Got it
        </Button>
      </div>
    </Alert>
  )
}
