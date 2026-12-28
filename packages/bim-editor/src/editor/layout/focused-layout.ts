import type { ComponentType } from 'react'
import { withModelStatePacks } from '@permitzip/bim-kernel/packs'
import { activeCategoryRegistry, type CategoryRegistry, disciplinesInUse, elementDiscipline, type BimElement, type ModelState } from '@permitzip/bim-kernel'
import { shallowArrayEqual, type ModelSelector } from '../model-store'
import { isTradeTab } from '../ribbon/trade-tab'
import type { RibbonTab } from '../ribbon/types'
import type { ProjectHubSection } from '../views-sheets/types'

/**
 * The Focused layout (#2275): the editor shows the tools a person uses and
 * keeps the rest one click away. Full is today's layout and the default.
 *
 * In Focused the ribbon keeps Model, Annotate, Modify, Views and Sheets, the
 * tab of what is selected, and a trade's tab only when the model holds an
 * element of that trade's discipline (each add-on's UI data names the
 * discipline of its tab). Everything else sits under More tabs; picking one
 * shows it for the rest of the visit. Tool search still reaches every tool.
 */
export type EditorLayout = 'full' | 'focused'

export const EDITOR_LAYOUTS: readonly { readonly id: EditorLayout; readonly label: string; readonly description: string }[] = [
  { id: 'full', label: 'Full', description: 'Every tab and panel' },
  { id: 'focused', label: 'Focused', description: "The tabs this model uses; the rest under More tabs" },
]

/** The tabs Focused always shows, whatever the model holds. */
export const FOCUSED_CORE_TABS: ReadonlySet<string> = new Set(['model', 'annotate', 'modify', 'views', 'sheets'])

export interface FocusedTabsInput {
  readonly tabs: readonly RibbonTab[]
  readonly layout: EditorLayout
  /** The disciplines the model draws; null while it is unknown (no model yet), when nothing is hidden. */
  readonly used: readonly string[] | null
  /** The discipline an add-on's UI data gives a tab, by tab id. */
  readonly tabDiscipline: ReadonlyMap<string, string>
  /** Tabs picked from More tabs this visit. */
  readonly revealed: ReadonlySet<string>
  /** The open tab: never hidden, so a tab opened by a selection or a search stays in view. */
  readonly active: string
}

export interface FocusedTabs {
  readonly shown: readonly RibbonTab[]
  /** What More tabs lists, in ribbon order. Empty in Full. */
  readonly more: readonly RibbonTab[]
}

/** Whether Focused shows `tab` without being asked. */
function keeps(tab: RibbonTab, input: FocusedTabsInput, used: ReadonlySet<string>): boolean {
  if (tab.contextual || tab.id === input.active || input.revealed.has(tab.id) || FOCUSED_CORE_TABS.has(tab.id)) return true
  const discipline = input.tabDiscipline.get(tab.id)
  if (discipline !== undefined) return used.has(discipline)
  // An add-on's trade tab whose UI data names no discipline: there is no way to tell it is unused, so it stays.
  return isTradeTab(tab)
}

/** Splits the ribbon's tabs into those shown and those under More tabs. */
export function focusedTabs(input: FocusedTabsInput): FocusedTabs {
  if (input.layout === 'full' || input.used === null) return { shown: input.tabs, more: [] }
  const used = new Set(input.used)
  const shown: RibbonTab[] = []
  const more: RibbonTab[] = []
  for (const tab of input.tabs) (keeps(tab, input, used) ? shown : more).push(tab)
  return { shown, more }
}

/** One Project hub section with the count its badge shows: null when there is nothing to count (Pull requests) or no answer yet. */
export interface HubItem {
  readonly id: ProjectHubSection
  readonly label: string
  readonly icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  readonly count: number | null
}

/**
 * The Project hub in the person's layout. Focused folds the sections with
 * nothing in them (a count of zero) under More; a section with no count, one
 * still loading, and the open one stay shown. Full shows them all.
 */
export function focusedHubItems<T extends { readonly id: string; readonly count: number | null }>(items: readonly T[], layout: EditorLayout, open: string | null): { readonly shown: readonly T[]; readonly more: readonly T[] } {
  if (layout === 'full') return { shown: items, more: [] }
  const shown: T[] = []
  const more: T[] = []
  for (const item of items) (item.count === 0 && item.id !== open ? more : shown).push(item)
  return { shown, more }
}

function affectsOtherClasses(el: BimElement | undefined): boolean {
  return el?.kind === 'part_type' || el?.kind === 'element_type' || el?.kind === 'mep_system'
}

/** The element when it is in the model and not removed. */
function present(el: BimElement | undefined): BimElement | null {
  return el === undefined || ('deleted' in el && el.deleted === true) ? null : el
}

/**
 * The model's disciplines (`disciplinesInUse`), sorted, as a selector: the
 * first snapshot counts every element; after that only the elements an edit
 * changed are recounted. A new registry or a system or type edit can
 * reclassify placements even when their records are unchanged.
 */
export function createUsedDisciplinesSelector(): ModelSelector<readonly string[] | null> {
  let counts: Map<string, number> | null = null
  let last: ModelState | null = null
  let lastVersion = -1
  let lastRegistry: CategoryRegistry | null = null
  const add = (discipline: string | null, by: number) => {
    if (discipline === null || counts === null) return
    const n = (counts.get(discipline) ?? 0) + by
    if (n > 0) counts.set(discipline, n)
    else counts.delete(discipline)
  }
  return (s, prev) => {
    const follows = s.version === lastVersion + 1
    lastVersion = s.version
    const model = s.model
    if (!model) {
      counts = null
      last = null
      return null
    }
    withModelStatePacks(model, () => {
      const registry = activeCategoryRegistry()
      const before = last
      const changed = s.changedIds
      const incremental = counts !== null && before !== null && changed !== null && follows &&
        model.modelId === before.modelId && model.settings === before.settings && registry === lastRegistry
      lastRegistry = registry
      if (!incremental || [...changed].some(id => affectsOtherClasses(before.elements[id]) || affectsOtherClasses(model.elements[id]))) {
        counts = new Map(disciplinesInUse(model.elements, registry).disciplines.map(d => [d.discipline, d.elements] as const))
        return
      }
      for (const id of changed) {
        const was = before.elements[id]
        const now = model.elements[id]
        if (was === now) continue
        const gone = present(was)
        const added = present(now)
        if (gone) add(elementDiscipline(before.elements, gone, registry), -1)
        if (added) add(elementDiscipline(model.elements, added, registry), 1)
      }
    })
    last = model
    const list = [...(counts ?? new Map<string, number>()).keys()].sort()
    return prev && shallowArrayEqual(prev, list) ? prev : list
  }
}

/** For `useModelSelector`'s `equals`: the same disciplines. */
export function sameDisciplines(a: readonly string[] | null, b: readonly string[] | null): boolean {
  return a === b || (a !== null && b !== null && shallowArrayEqual(a, b))
}
