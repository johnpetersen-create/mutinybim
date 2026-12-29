'use client'

import { useCallback, useMemo, useState } from 'react'
import type { RibbonTab } from '../ribbon/types'
import { useModelSelector } from '../use-model-selector'
import type { ModelStore } from '../model-store'
import { addonTabDisciplines } from '../contributions/registry'
import { useContributionsVersion } from '../contributions/AddonComponent'
import { createUsedDisciplinesSelector, sameDisciplines, focusedTabs, type FocusedTabs } from './focused-layout'
import { useLayoutPrefs } from './LayoutPrefsProvider'

/** What the Building Model tells its ribbon for the Focused layout. A ribbon given none shows every tab. */
export interface RibbonFocus {
  /** The model's disciplines (`createUsedDisciplinesSelector`); null while unknown, when nothing is hidden. */
  readonly used: readonly string[] | null
  /** Each add-on tab's discipline, from its UI data (`addonTabsWith('discipline')`). */
  readonly tabDiscipline: ReadonlyMap<string, string>
}

// A new tab can arrive without a model edit. Full needs no model scan.
export function useRibbonFocus(store: ModelStore): RibbonFocus {
  const { layout } = useLayoutPrefs()
  useContributionsVersion()
  const [selector] = useState(createUsedDisciplinesSelector)
  const used = useModelSelector(layout === 'focused' ? store : null, selector, sameDisciplines)
  const tabDiscipline = addonTabDisciplines()
  return useMemo(() => ({ used, tabDiscipline }), [used, tabDiscipline])
}

const NO_DISCIPLINES: ReadonlyMap<string, string> = new Map()

/** The tab that tool search just opened from under More tabs, for the one-time hint (`MoreTabsHint`). */
export interface MoreTabsHintFor {
  readonly tabId: string
  readonly label: string
}

export interface FocusedRibbon extends FocusedTabs {
  /** Opens a tab, showing it for the rest of the visit when Focused had it under More tabs. */
  readonly open: (tabId: string) => void
  /** `open` for a tool found by search: the first time it reaches a tab under More tabs, it also raises `hint`. */
  readonly openFromSearch: (tabId: string) => void
  /** The "it was under More tabs" hint to show, or null. Only ever set in Focused, and only until the person dismisses it once. */
  readonly hint: MoreTabsHintFor | null
  /** Closes the hint for good (saved with the layout). */
  readonly dismissHint: () => void
  /** Switches to Full, where every tab shows, and closes the hint for good. */
  readonly showEveryTab: () => void
}

/**
 * The ribbon's tabs in the person's layout (Full or Focused). A tab picked
 * from More tabs, or reached through tool search, stays shown until the
 * editor closes. The first time a search reaches a hidden tab, a short hint
 * says where that tab lives; once dismissed it never shows again, for any
 * tab: the lesson (hidden tabs wait under More tabs) is the same for each.
 */
export function useFocusedRibbon(tabs: readonly RibbonTab[], active: string, focus: RibbonFocus | null, onValueChange: (tabId: string) => void): FocusedRibbon {
  const { layout, setLayout, moreTabsHintSeen, dismissMoreTabsHint } = useLayoutPrefs()
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set())
  const [raised, setRaised] = useState<MoreTabsHintFor | null>(null)
  const used = focus ? focus.used : null
  const tabDiscipline = focus?.tabDiscipline ?? NO_DISCIPLINES
  const effective = focus ? layout : 'full'
  const split = useMemo(() => focusedTabs({ tabs, layout: effective, used, tabDiscipline, revealed, active }), [tabs, effective, used, tabDiscipline, revealed, active])
  const { more } = split
  const open = useCallback(
    (tabId: string) => {
      if (more.some((t) => t.id === tabId)) setRevealed((was) => new Set([...was, tabId]))
      onValueChange(tabId)
    },
    [more, onValueChange],
  )
  const openFromSearch = useCallback(
    (tabId: string) => {
      const hidden = more.find((t) => t.id === tabId)
      if (hidden && effective === 'focused' && !moreTabsHintSeen) setRaised({ tabId: hidden.id, label: hidden.label })
      open(tabId)
    },
    [more, effective, moreTabsHintSeen, open],
  )
  const dismissHint = useCallback(() => {
    setRaised(null)
    dismissMoreTabsHint()
  }, [dismissMoreTabsHint])
  const showEveryTab = useCallback(() => {
    setRaised(null)
    dismissMoreTabsHint()
    setLayout('full')
  }, [dismissMoreTabsHint, setLayout])
  // Switching to Full (from Appearance) or a dismissal elsewhere takes the hint away.
  const hint = raised && effective === 'focused' && !moreTabsHintSeen ? raised : null
  return { ...split, open, openFromSearch, hint, dismissHint, showEveryTab }
}
