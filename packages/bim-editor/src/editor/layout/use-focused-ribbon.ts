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

export interface FocusedRibbon extends FocusedTabs {
  /** Opens a tab, showing it for the rest of the visit when Focused had it under More tabs. */
  readonly open: (tabId: string) => void
}

/**
 * The ribbon's tabs in the person's layout (Full or Focused). A tab picked
 * from More tabs, or reached through tool search, stays shown until the
 * editor closes.
 */
export function useFocusedRibbon(tabs: readonly RibbonTab[], active: string, focus: RibbonFocus | null, onValueChange: (tabId: string) => void): FocusedRibbon {
  const { layout } = useLayoutPrefs()
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set())
  const used = focus ? focus.used : null
  const tabDiscipline = focus?.tabDiscipline ?? NO_DISCIPLINES
  const split = useMemo(() => focusedTabs({ tabs, layout: focus ? layout : 'full', used, tabDiscipline, revealed, active }), [tabs, layout, focus, used, tabDiscipline, revealed, active])
  const { more } = split
  const open = useCallback(
    (tabId: string) => {
      if (more.some((t) => t.id === tabId)) setRevealed((was) => new Set([...was, tabId]))
      onValueChange(tabId)
    },
    [more, onValueChange],
  )
  return { ...split, open }
}
