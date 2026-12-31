'use client'

import { Fragment, memo, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Boxes from 'lucide-react/icons/boxes'
import Check from 'lucide-react/icons/check'
import Ellipsis from 'lucide-react/icons/ellipsis'
import Layers from 'lucide-react/icons/layers'
import Maximize2 from 'lucide-react/icons/maximize-2'
import Minimize2 from 'lucide-react/icons/minimize-2'
import SlidersHorizontal from 'lucide-react/icons/sliders-horizontal'
import Wrench from 'lucide-react/icons/wrench'
import { MutinyIcon, ScrollStrip, useStudioAppearance, useMutinyTheme } from '@permitzip/bim-ui'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { Popover, PopoverTrigger, PopoverContent } from '../../ui/popover'
import { usePortalContainer } from '../../ui/overlay-boundary'
import { TooltipHint } from '../../ui/tooltip'
import { useFocusedRibbon, type RibbonFocus } from '../layout/use-focused-ribbon'
import { FocusButton, useWorkspace } from '../layout/Workspace'
import { Appearance } from './Appearance'
import { MoreTabs, MoreTabsHint, TAB_ICONS } from './MoreTabs'
import { CommandButton, CommandSearch, GroupControls } from './Ribbon'
import { isTradeTab } from './trade-tab'
import type { RibbonCommand, RibbonTab } from './types'

const modes = TAB_ICONS

function Masthead() {
  const { brand } = useMutinyTheme()
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" className="size-10 p-1" aria-label="About MutinyBIM">
          <MutinyIcon className="size-7" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 overflow-hidden p-0">
        {brand.logoUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- same first-party artwork as the splash
          <img src={brand.logoUrl} className="w-full" alt="MutinyBIM Boston Tea Party" />
        )}
        <div className="space-y-2 p-4 text-xs">
          <strong className="text-sm">Workspace shortcuts</strong>
          {['Find a tool', 'Toggle browser', 'Toggle properties', 'Focus mode', 'Fit drawing'].map((label, i) => (
            <div key={label} className="flex justify-between"><span>{label}</span><kbd>{['/', '[', ']', 'F9', 'F'][i]}</kbd></div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function ProjectBar({ children, status, actions }: { children: ReactNode; status: ReactNode; actions?: ReactNode }) {
  const studio = useStudioAppearance()
  const actionId = useId()
  const [expanded, setExpanded] = useState(false)
  return (
    <header className={cn(studio?.darkChrome && 'dark', 'flex min-w-0 shrink-0 items-start border-b border-(--mutiny-border) bg-(--mutiny-panel) text-(--mutiny-text)')} style={studio?.headerVars}>
      <div className="flex h-12 w-16 shrink-0 items-center justify-center border-r max-sm:w-12"><Masthead /></div>
      <div className="min-w-0 flex-1">{children}</div>
      <div className="flex h-12 max-w-[36%] items-center gap-1 px-1 max-sm:max-w-none">
        <div id={actionId} className={cn(
          'flex min-w-0 items-center gap-1 [scrollbar-width:none] sm:overflow-x-auto',
          'max-sm:absolute max-sm:inset-x-0 max-sm:top-12 max-sm:z-40 max-sm:flex-wrap max-sm:justify-end max-sm:border-y max-sm:bg-(--mutiny-panel) max-sm:p-2',
          !expanded && 'max-sm:hidden',
        )}>
          {status}
          {actions}
        </div>
        <Button variant="ghost" size="icon-sm" className="sm:hidden" aria-label="Project actions" aria-expanded={expanded} aria-controls={actionId} onClick={() => setExpanded(open => !open)}>
          <Ellipsis />
        </Button>
        <FocusButton />
      </div>
    </header>
  )
}

interface Tools {
  tabs: readonly RibbonTab[]
  value: string
  onValueChange: (id: string) => void
  quick: readonly RibbonCommand[]
}

const modeClass = 'h-14 w-full flex-col gap-1.5 rounded-lg px-0.5 text-[10px] font-medium text-(--mutiny-muted) hover:bg-(--mutiny-subtle) hover:text-(--mutiny-text) aria-pressed:bg-(--mutiny-accent)! aria-pressed:text-(--mutiny-accent-foreground)!'

/** All jobs are derived from the registered tabs, including transient selections and add-ons. */
export const ToolDock = memo(function ToolDock({ tabs, value, onValueChange, quick, openLibrary, libraryOpen, focus = null, chromeHidden = false }: Tools & {
  openLibrary: () => void
  libraryOpen?: boolean
  focus?: RibbonFocus | null
  /** The model chrome around the dock is hidden and inert (a part or shape editor is open): what the dock portals out goes too. */
  chromeHidden?: boolean
}) {
  const studio = useStudioAppearance()
  const workspace = useWorkspace()
  const [searchOpen, setSearchOpen] = useState(false)
  const active = useRef<HTMLButtonElement>(null)
  const tradesButton = useRef<HTMLButtonElement>(null)
  // Focused layout: the tabs the model uses; the rest under More tabs. Tool search keeps every tab.
  const focused = useFocusedRibbon(tabs, value, focus, onValueChange)
  const trades = focused.shown.filter(isTradeTab)
  const trade = trades.find(t => t.id === value)
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: 'nearest' })
  }, [value])
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (active.current?.closest('[inert]')) return
      if (event.defaultPrevented || event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input, textarea, select, [role=dialog]'))) return
      event.preventDefault()
      if (workspace?.focused) workspace.toggle()
      setSearchOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [workspace])
  return (
    <nav aria-label="Tool groups" style={studio?.headerVars} className={cn(studio?.darkChrome && 'dark', 'flex w-16 shrink-0 flex-col items-center gap-2 overflow-y-auto border-r border-(--mutiny-border) bg-(--mutiny-panel) px-1.5 py-2 text-(--mutiny-text) [scrollbar-width:none] max-sm:w-12 [&>*]:shrink-0', workspace?.focused && 'hidden')}>
      <CommandSearch compact tabs={tabs} quick={quick} open={searchOpen} onOpenChange={setSearchOpen} onTab={focused.openFromSearch} />
      <div ref={workspace?.setBrowser} className="flex items-center justify-center" />
      <div className="flex w-full flex-col gap-1 border-y py-2">
        {focused.shown.filter(tab => !isTradeTab(tab)).map(tab => {
          const Icon = modes[tab.id] ?? Wrench
          return (
            <TooltipHint key={tab.id} text={tab.label}>
              <Button ref={tab.id === value ? active : undefined} variant="ghost" className={modeClass} aria-label={tab.label} aria-pressed={!libraryOpen && tab.id === value} onClick={() => onValueChange(tab.id)} data-testid={`ribbon-tab-${tab.id}`}>
                <Icon className="size-5" strokeWidth={1.7} />
                <span className="max-w-full truncate max-sm:hidden">{tab.label}</span>
              </Button>
            </TooltipHint>
          )
        })}
        <Button variant="ghost" className={modeClass} aria-label="Library" aria-pressed={libraryOpen} title="Parts, materials, layer assemblies and visual assets" onClick={openLibrary}>
          <Boxes className="size-5" />
          <span className="max-sm:hidden">Library</span>
        </Button>
        {(trades.length > 0 || focused.more.length > 0) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button ref={tradesButton} variant="ghost" className={modeClass} aria-label={trade ? `${trade.label}, trades` : 'Trades'} aria-pressed={!libraryOpen && !!trade} title={trade?.label ?? 'Disciplines'} data-testid="ribbon-trades">
                <Layers className="size-5" />
                <span className="max-w-full truncate max-sm:hidden">{trade?.label ?? 'Trades'}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="start" className="w-56 p-1.5">
              {trades.map(tab => {
                const Icon = tab.groups.find(g => g.section === 'create')?.commands[0]?.icon ?? Layers
                return <DropdownMenuItem key={tab.id} onSelect={() => onValueChange(tab.id)}><Icon />{tab.label}{trade === tab && <Check className="ml-auto" />}</DropdownMenuItem>
              })}
              <MoreTabs tabs={focused.more} separated={trades.length > 0} onOpen={focused.open} />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div className="flex flex-col gap-1" aria-label="Quick access" role="group">
        {quick.map(command => <CommandButton key={command.id} command={command} compact />)}
      </div>
      {focused.hint && (
        <BesideDock anchor={tradesButton} hidden={chromeHidden}>
          <MoreTabsHint hint={focused.hint} menu="Trades" placement="card" onDismiss={focused.dismissHint} onShowEveryTab={focused.showEveryTab} />
        </BesideDock>
      )}
      <div className="mt-auto flex w-full flex-col items-center gap-2">
        <Appearance />
        <Button variant="ghost" className={modeClass} aria-label="View settings" aria-pressed={workspace?.settings} onClick={workspace?.toggleSettings} title="Group, phase, snapping and selection settings">
          <SlidersHorizontal className="size-5" />
          <span className="max-sm:hidden">Settings</span>
        </Button>
      </div>
    </nav>
  )
})

/**
 * Floats its content just right of the dock, level with `anchor` (the Trades
 * button): the dock scrolls and is too narrow to hold it. Portaled like the
 * dock's menus, so it takes the page's theme rather than the dock's chrome.
 * Being outside the dock, it leaves with it by hand: on F9, and while a part
 * or shape editor hides and inerts the model chrome (`hidden`).
 */
function BesideDock({ anchor, hidden, children }: { readonly anchor: { readonly current: HTMLElement | null }; readonly hidden: boolean; readonly children: ReactNode }) {
  const workspace = useWorkspace()
  const container = usePortalContainer()
  const [at, setAt] = useState<{ top: number; left: number } | null>(null)
  useLayoutEffect(() => {
    const place = () => {
      const box = anchor.current?.getBoundingClientRect()
      if (box) setAt({ top: Math.max(8, Math.min(box.top, window.innerHeight - 180)), left: box.right + 8 })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor, hidden])
  if (hidden || workspace?.focused || typeof document === 'undefined') return null
  return createPortal(<div className="fixed z-40" style={at ?? { top: 64, left: 72 }} data-testid="ribbon-more-tabs-hint-anchor">{children}</div>, container ?? document.body)
}

const tray = 'flex min-w-0 items-center rounded-xl border border-(--mutiny-border) bg-(--mutiny-field) px-1 shadow-sm'

/** Reserve a single row outside the paper so the palette never obscures a title block or a grip. */
export const ToolTray = memo(function ToolTray({ tabs, value, title }: Pick<Tools, 'tabs' | 'value'> & { title: string }) {
  const workspace = useWorkspace()
  const [preference, setCompact] = useState<boolean | null>(null)
  const trayRef = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    if (!trayRef.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => setNarrow((entries[0]?.contentRect.width ?? 0) < 1040))
    observer.observe(trayRef.current)
    return () => observer.disconnect()
  }, [])
  const compact = preference ?? (narrow || value !== 'sheets')
  const tab = tabs.find(t => t.id === value) ?? tabs[0]
  const focused = workspace?.focused
  return (
    <div ref={trayRef} className="@container/tray min-w-0 shrink-0 bg-(--mutiny-canvas) px-3 pb-2" data-testid="tool-tray">
      <div className="flex min-h-12 items-center justify-between gap-2 @max-[560px]/tray:grid @max-[560px]/tray:grid-cols-[minmax(0,1fr)_auto]">
        {!focused && tab ? (
          <div className={cn(tray, 'max-w-full')}>
            <ScrollStrip label="tools" role="toolbar" aria-label={`${tab.label} tools`} data-testid="ribbon-commands" resetKey={tab.id + tab.groups.map(g => g.id).join(',')} rowClassName="gap-1 py-1">
              {tab.groups.map((group, i) => (
                <Fragment key={group.id}>
                  {i > 0 && (group.tool || tab.groups[i-1]?.tool) && <span className="mx-1 h-5 border-l" />}
                  <div className="flex shrink-0 items-center" role="group" aria-label={group.label} data-testid={`ribbon-group-${group.id}`}>
                    <GroupControls group={group} compact={compact} contextual={tab.contextual} />
                  </div>
                </Fragment>
              ))}
            </ScrollStrip>
            <TooltipHint text={compact ? 'Show tool names' : 'Use compact tools'}>
              <Button variant="ghost" size="icon-sm" aria-label={compact ? 'Show tool names' : 'Use compact tools'} aria-pressed={compact} onClick={() => setCompact(!compact)}>
                {compact ? <Maximize2 /> : <Minimize2 />}
              </Button>
            </TooltipHint>
          </div>
        ) : (
          <div className={cn(tray, 'h-10 gap-2')}><FocusButton /><span className="hidden truncate pr-2 text-xs font-medium md:block">{title}</span></div>
        )}
        <div ref={workspace?.dock} className={cn(tray, 'ml-auto max-w-[48%] shrink-0 empty:hidden @max-[560px]/tray:order-last @max-[560px]/tray:col-span-full @max-[560px]/tray:w-full @max-[560px]/tray:max-w-full', focused && '@[560px]/tray:max-w-[70%]')} />
        <div ref={workspace?.setInspector} className={cn(tray, 'h-[42px] shrink-0 empty:hidden', focused && 'hidden')} />
      </div>
    </div>
  )
})
