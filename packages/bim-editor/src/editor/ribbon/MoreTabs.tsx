'use client'

import Box from 'lucide-react/icons/box'
import FileStack from 'lucide-react/icons/file-stack'
import Layers from 'lucide-react/icons/layers'
import Move from 'lucide-react/icons/move'
import PanelsTopLeft from 'lucide-react/icons/panels-top-left'
import PencilRuler from 'lucide-react/icons/pencil-ruler'
import Settings2 from 'lucide-react/icons/settings-2'
import type { LucideIcon } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '../../ui/dropdown-menu'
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
