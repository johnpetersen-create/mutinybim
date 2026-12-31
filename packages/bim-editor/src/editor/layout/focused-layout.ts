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

/**
 * Per-role presets for the Focused layout (#2275).
 *
 * - `auto`: model-driven default (core tabs plus trades the model draws).
 * - `reviewer`: Sheets, Views, Annotate and RFIs/Codes first; authoring tabs under More tabs.
 * - `architect`: Architecture trade plus Model, Annotate, Views, Sheets and Modify first.
 * - `mep`: Mechanical, Electrical, Plumbing, Fire Protection and Coordination first.
 * - `structural`: Structural trade plus Model, Views, Sheets, Modify and Annotate first.
 * - `civil`: Civil & Site trade plus Views, Sheets, Modify and Annotate first.
 *
 * Full layout ignores the preset and shows every tab and hub section.
 */
export type FocusedRolePreset = 'auto' | 'reviewer' | 'architect' | 'mep' | 'structural' | 'civil'

export interface FocusedRolePresetSpec {
  readonly id: FocusedRolePreset
  readonly label: string
  readonly description: string
}

export const DEFAULT_FOCUSED_PRESET: FocusedRolePreset = 'auto'

export const FOCUSED_ROLE_PRESETS: readonly FocusedRolePresetSpec[] = [
  { id: 'auto', label: 'Model-driven', description: 'Core tabs plus the trades this model uses' },
  { id: 'reviewer', label: 'Reviewer', description: 'Sheets, views, annotations and RFIs first' },
  { id: 'architect', label: 'Architect', description: 'Architecture, model, views and sheets first' },
  { id: 'mep', label: 'MEP', description: 'Mechanical, electrical, plumbing and fire protection first' },
  { id: 'structural', label: 'Structural', description: 'Structural, model, views and sheets first' },
  { id: 'civil', label: 'Civil & Site', description: 'Civil & site, views and sheets first' },
]

/** Prefix for workspace layout preference flags storing the chosen Focused role preset (`focused-preset-reviewer: true`). */
export const FOCUSED_PRESET_KEY_PREFIX = 'focused-preset-'

export function isFocusedRolePreset(value: unknown): value is FocusedRolePreset {
  return typeof value === 'string' && FOCUSED_ROLE_PRESETS.some((p) => p.id === value)
}

/** Validates a persisted or external preset value, falling back to `'auto'` for unknown or corrupt values. */
export function parseFocusedPreset(value: unknown): FocusedRolePreset {
  return isFocusedRolePreset(value) ? value : DEFAULT_FOCUSED_PRESET
}

/** Reads the saved Focused role preset from a workspace `collapsed` flag map; invalid entries fall back to `'auto'`. */
export function readFocusedPresetFromCollapsed(collapsed: Readonly<Record<string, unknown>> | null | undefined): FocusedRolePreset {
  if (!collapsed || typeof collapsed !== 'object') return DEFAULT_FOCUSED_PRESET
  for (const preset of FOCUSED_ROLE_PRESETS) {
    if (preset.id === DEFAULT_FOCUSED_PRESET) continue
    if (collapsed[`${FOCUSED_PRESET_KEY_PREFIX}${preset.id}`] === true) return preset.id
  }
  return DEFAULT_FOCUSED_PRESET
}

/** Returns a new workspace `collapsed` map with `preset` recorded (omitted for `'auto'` so default rows stay minimal). */
export function withFocusedPresetInCollapsed(collapsed: Readonly<Record<string, boolean>>, preset: FocusedRolePreset): Record<string, boolean> {
  const next: Record<string, boolean> = {}
  for (const [key, value] of Object.entries(collapsed)) {
    if (!key.startsWith(FOCUSED_PRESET_KEY_PREFIX)) next[key] = value
  }
  const safe = parseFocusedPreset(preset)
  if (safe !== DEFAULT_FOCUSED_PRESET) next[`${FOCUSED_PRESET_KEY_PREFIX}${safe}`] = true
  return next
}

/** The tabs Focused always shows in Model-driven (`auto`) mode, whatever the model holds. */
export const FOCUSED_CORE_TABS: ReadonlySet<string> = new Set(['model', 'annotate', 'modify', 'views', 'sheets'])

type PresetMatcher =
  | { readonly kind: 'discipline'; readonly id: string }
  | { readonly kind: 'tab'; readonly id: string }

/**
 * Ordered priority matchers for each explicit role preset.
 * Matched against `tabDiscipline` (`ObjectClass.discipline`) first where declared,
 * and by stable tab id, so add-ons work data-driven without hardcoding internals.
 */
const PRESET_TAB_PRIORITY: Readonly<Record<Exclude<FocusedRolePreset, 'auto'>, readonly PresetMatcher[]>> = {
  reviewer: [
    { kind: 'tab', id: 'sheets' },
    { kind: 'tab', id: 'views' },
    { kind: 'tab', id: 'annotate' },
    { kind: 'tab', id: 'coordinate' },
    { kind: 'tab', id: 'coordination' },
    { kind: 'tab', id: 'issues' },
    { kind: 'tab', id: 'rfis' },
    { kind: 'discipline', id: 'coordination' },
    { kind: 'discipline', id: 'coordinate' },
    { kind: 'discipline', id: 'documentation' },
  ],
  architect: [
    { kind: 'discipline', id: 'architecture' },
    { kind: 'tab', id: 'architecture' },
    { kind: 'tab', id: 'model' },
    { kind: 'tab', id: 'annotate' },
    { kind: 'tab', id: 'views' },
    { kind: 'tab', id: 'sheets' },
    { kind: 'tab', id: 'modify' },
  ],
  mep: [
    { kind: 'discipline', id: 'mechanical' },
    { kind: 'discipline', id: 'electrical' },
    { kind: 'discipline', id: 'plumbing' },
    { kind: 'discipline', id: 'fire_protection' },
    { kind: 'discipline', id: 'coordination' },
    { kind: 'discipline', id: 'coordinate' },
    { kind: 'tab', id: 'coordinate' },
    { kind: 'tab', id: 'coordination' },
    { kind: 'tab', id: 'views' },
    { kind: 'tab', id: 'sheets' },
    { kind: 'tab', id: 'modify' },
    { kind: 'tab', id: 'annotate' },
  ],
  structural: [
    { kind: 'discipline', id: 'structure' },
    { kind: 'discipline', id: 'structural' },
    { kind: 'tab', id: 'structural' },
    { kind: 'tab', id: 'structure' },
    { kind: 'tab', id: 'model' },
    { kind: 'tab', id: 'views' },
    { kind: 'tab', id: 'sheets' },
    { kind: 'tab', id: 'modify' },
    { kind: 'tab', id: 'annotate' },
  ],
  civil: [
    { kind: 'discipline', id: 'civil' },
    { kind: 'discipline', id: 'site' },
    { kind: 'tab', id: 'civil' },
    { kind: 'tab', id: 'site' },
    { kind: 'tab', id: 'views' },
    { kind: 'tab', id: 'sheets' },
    { kind: 'tab', id: 'modify' },
    { kind: 'tab', id: 'annotate' },
  ],
}

export interface FocusedTabsInput {
  readonly tabs: readonly RibbonTab[]
  readonly layout: EditorLayout
  /** Role preset applied when `layout === 'focused'`. Defaults to `'auto'` (model-driven). */
  readonly preset?: FocusedRolePreset
  /** The disciplines the model draws; null while it is unknown (no model yet), when `auto` hides nothing. */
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

/** Whether Model-driven Focused (`auto`) shows `tab` without being asked. */
function keepsAuto(tab: RibbonTab, input: FocusedTabsInput, used: ReadonlySet<string>): boolean {
  if (tab.contextual || tab.id === input.active || input.revealed.has(tab.id) || FOCUSED_CORE_TABS.has(tab.id)) return true
  const discipline = input.tabDiscipline.get(tab.id)
  if (discipline !== undefined) return used.has(discipline)
  // An add-on's trade tab whose UI data names no discipline: there is no way to tell it is unused, so it stays.
  return isTradeTab(tab)
}

/** Priority rank of `tab` under an explicit role preset, or null when the preset tucks it under More tabs. */
function presetTabRank(tab: RibbonTab, preset: Exclude<FocusedRolePreset, 'auto'>, tabDiscipline: ReadonlyMap<string, string>): number | null {
  const discipline = tabDiscipline.get(tab.id)
  const matchers = PRESET_TAB_PRIORITY[preset]
  for (let i = 0; i < matchers.length; i++) {
    const m = matchers[i]
    if (!m) continue
    if (m.kind === 'discipline' && discipline === m.id) return i
    if (m.kind === 'tab' && tab.id === m.id) return i
  }
  return null
}

/** Splits the ribbon's tabs into those shown and those under More tabs. */
export function focusedTabs(input: FocusedTabsInput): FocusedTabs {
  if (input.layout === 'full') return { shown: input.tabs, more: [] }
  const preset = parseFocusedPreset(input.preset)
  if (preset === 'auto') {
    if (input.used === null) return { shown: input.tabs, more: [] }
    const used = new Set(input.used)
    const shown: RibbonTab[] = []
    const more: RibbonTab[] = []
    for (const tab of input.tabs) (keepsAuto(tab, input, used) ? shown : more).push(tab)
    return { shown, more }
  }
  const ranked: { readonly tab: RibbonTab; readonly rank: number; readonly index: number }[] = []
  const more: RibbonTab[] = []
  input.tabs.forEach((tab, index) => {
    const rank = presetTabRank(tab, preset, input.tabDiscipline)
    if (rank !== null) {
      ranked.push({ tab, rank, index })
    } else if (tab.contextual || tab.id === input.active || input.revealed.has(tab.id)) {
      // Active, contextual and revealed tabs are never hidden; they sit after prioritized tabs in ribbon order.
      ranked.push({ tab, rank: Number.MAX_SAFE_INTEGER, index })
    } else {
      more.push(tab)
    }
  })
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index)
  return { shown: ranked.map((r) => r.tab), more }
}

/** One Project hub section with the count its badge shows: null when there is nothing to count (Pull requests) or no answer yet. */
export interface HubItem {
  readonly id: ProjectHubSection
  readonly label: string
  readonly icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  readonly count: number | null
}

/**
 * Project Hub sections elevated to the top of the Reviewer preset (and kept
 * visible even when their count is 0 so reviewers can reach RFIs and sign-off
 * without expanding More).
 */
const REVIEWER_HUB_PRIORITY: readonly string[] = [
  'coordination',
  'questions',
  'rfis',
  'issues',
  'submittals',
  'sheets',
  'governance',
  'pull-requests',
]

/**
 * The Project hub in the person's layout. Focused folds the sections with
 * nothing in them (a count of zero) under More; a section with no count, one
 * still loading, and the open one stay shown. In the Reviewer preset, RFIs,
 * submittals, issues and sign-off sections are elevated first and stay visible.
 * Full shows them all in default order.
 */
export function focusedHubItems<T extends { readonly id: string; readonly count: number | null }>(
  items: readonly T[],
  layout: EditorLayout,
  open: string | null,
  preset: FocusedRolePreset = DEFAULT_FOCUSED_PRESET,
): { readonly shown: readonly T[]; readonly more: readonly T[] } {
  if (layout === 'full') return { shown: items, more: [] }
  const safePreset = parseFocusedPreset(preset)
  if (safePreset === 'reviewer') {
    const prioritized: { readonly item: T; readonly rank: number; readonly index: number }[] = []
    const restShown: T[] = []
    const more: T[] = []
    items.forEach((item, index) => {
      const rank = REVIEWER_HUB_PRIORITY.indexOf(item.id)
      if (rank >= 0) prioritized.push({ item, rank, index })
      else if (item.count === 0 && item.id !== open) more.push(item)
      else restShown.push(item)
    })
    prioritized.sort((a, b) => a.rank - b.rank || a.index - b.index)
    return { shown: [...prioritized.map((p) => p.item), ...restShown], more }
  }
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
