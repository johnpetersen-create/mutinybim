import { DIAGRAM_KINDS, PIPING_DIAGRAM_KINDS, diagramKindLabel, diagramKinds, diagramNodes, documentIndex, type Command, type DiagramHints, type ModelState, type PipeLabel, type StoredDiagramKind, type ViewElement } from '@permitzip/bim-kernel'
import { requireAddOns } from '../../contracts/building-model/add-ons'

/** Electrical diagrams backed by the electrical feeder/controls graph. */
export const ELECTRICAL_DIAGRAM_KINDS: ReadonlySet<StoredDiagramKind> = new Set([
  'one_line',
  'electrical_riser',
  'controls_diagram',
])

/** Composable mechanical/thermal schematic kinds supporting internal cutaway sections, control links, and system scope filters. */
export const COMPOSABLE_SCHEMATIC_KINDS: ReadonlySet<StoredDiagramKind> = new Set([
  'hydronic_schematic',
  'hvac_system_schematic',
])

export interface DiagramScopePreset {
  readonly id: string
  readonly label: string
  readonly scope: string | undefined
}

/** System scope presets for `hydronic_schematic` views. */
export const HYDRONIC_SCOPE_PRESETS: readonly DiagramScopePreset[] = [
  { id: 'all', label: 'All hydronic loops', scope: undefined },
  { id: 'chilled_water', label: 'Chilled water (CWS / CWR)', scope: 'chilled_water' },
  { id: 'heating_water', label: 'Heating water (HWS / HWR)', scope: 'heating_water' },
  { id: 'condenser_water', label: 'Condenser / general hydronic', scope: 'condenser_water' },
  { id: 'refrigerant', label: 'Refrigerant / DX / VRF', scope: 'refrigerant' },
]

/** System scope presets for `hvac_system_schematic` views. */
export const HVAC_SCOPE_PRESETS: readonly DiagramScopePreset[] = [
  { id: 'all', label: 'Coupled air + hydronic plant', scope: undefined },
  { id: 'air', label: 'Air-side only', scope: 'air' },
  { id: 'hydronic', label: 'Hydronic plant only', scope: 'hydronic' },
]

/** Return the built-in `systemScope` presets for a diagram kind, or an empty list for free-form scopes. */
export function scopePresetsForDiagramKind(kind: StoredDiagramKind): readonly DiagramScopePreset[] {
  if (kind === 'hydronic_schematic') return HYDRONIC_SCOPE_PRESETS
  if (kind === 'hvac_system_schematic') return HVAC_SCOPE_PRESETS
  return []
}

/** True when a diagram kind supports composable schematic hints (`showInternalSections`, `showControls`, `systemScope`). */
export function supportsSchematicHints(kind: StoredDiagramKind): boolean {
  return !PIPING_DIAGRAM_KINDS.has(kind) && !ELECTRICAL_DIAGRAM_KINDS.has(kind)
}

/** Every live diagram kind available from active `DIAGRAM_GRAPH_POINT` packs (with built-in fallback). */
export function availableDiagramKinds(): readonly { readonly kind: StoredDiagramKind; readonly label: string }[] {
  const registered = diagramKinds()
  if (registered.length > 0) return registered
  return DIAGRAM_KINDS.map((kind) => ({ kind, label: diagramKindLabel(kind) }))
}

/** Which systems a piping diagram draws: the risers on a plumbing set (sanitary with its vents, domestic water, gas), or all of them. */
export const PIPING_SYSTEM_PRESETS = [
  { id: 'all', label: 'All plumbing systems', kinds: undefined },
  { id: 'sanitary', label: 'Sanitary and vent', kinds: ['sanitary', 'vent'] },
  { id: 'water', label: 'Domestic water', kinds: ['domestic_cold_water', 'domestic_hot_water', 'domestic_hot_water_return'] },
  { id: 'gas', label: 'Gas', kinds: ['natural_gas'] },
] as const satisfies ReadonlyArray<{ id: string; label: string; kinds: readonly string[] | undefined }>

export type PipingSystemPreset = (typeof PIPING_SYSTEM_PRESETS)[number]['id']

/** The preset a view's system kinds match; 'custom' when they were set some other way (an agent, an older view). */
export function pipingPresetOf(view: ViewElement): PipingSystemPreset | 'custom' {
  const kinds = view.props?.diagram?.hints?.systemKinds
  if (!kinds || kinds.length === 0) return 'all'
  const key = [...kinds].sort().join(',')
  return PIPING_SYSTEM_PRESETS.find((p) => p.kinds && [...p.kinds].sort().join(',') === key)?.id ?? 'custom'
}

/** The labels a piping diagram can print, in the order they read, and what each is called. */
export const PIPE_LABEL_CHOICES: ReadonlyArray<{ readonly id: PipeLabel; readonly label: string }> = [
  { id: 'load', label: 'What each pipe carries (DFU, WFU, MBH)' },
  { id: 'slope', label: 'Slopes on drains' },
  { id: 'invert', label: 'Inverts on drains' },
  { id: 'length', label: 'Lengths (LF)' },
]

export const isPipingDiagram = (view: ViewElement): boolean => {
  const kind = view.props?.diagram?.kind
  return kind !== undefined && PIPING_DIAGRAM_KINDS.has(kind)
}

export const isElectricalDiagram = (view: ViewElement): boolean => {
  const kind = view.props?.diagram?.kind
  return kind !== undefined && ELECTRICAL_DIAGRAM_KINDS.has(kind)
}

export const isComposableSchematicDiagram = (view: ViewElement): boolean => {
  const kind = view.props?.diagram?.kind
  return kind !== undefined && supportsSchematicHints(kind)
}

/**
 * Live diagram edits as kernel commands: the same `create_view` and
 * `set_view_properties` the agent's bim_layout_one_line sends. A diagram view
 * stores only its kind and hints; nothing here writes line work.
 */

/** The live diagram views of a kind, in name order. */
export function diagramViews(model: ModelState, kind?: StoredDiagramKind): ViewElement[] {
  return documentIndex(model)
    .views.filter((v) => v.viewType === 'detail' && v.props?.diagram && (!kind || v.props.diagram.kind === kind))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

/** A name for a new diagram view that no view has yet: "One-line diagram", "One-line diagram 2"… */
export function newDiagramName(model: ModelState, kind: StoredDiagramKind): string {
  const taken = new Set(documentIndex(model).views.map((v) => v.name.toLowerCase()))
  const base = diagramKindLabel(kind)
  if (!taken.has(base.toLowerCase())) return base
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`
}

export function createDiagramCommand(model: ModelState, kind: StoredDiagramKind, viewId: string): Command {
  return { type: 'create_view', viewId, name: newDiagramName(model, kind), viewType: 'detail', props: { diagram: { kind } } }
}

/** The view's hints with `patch` applied; a key set to undefined goes back to its default. */
export function hintsCommand(view: ViewElement, patch: Partial<{ [K in keyof DiagramHints]: DiagramHints[K] | undefined }>): Command | null {
  const def = view.props?.diagram
  if (!def) return null
  const hints: Record<string, unknown> = { ...(def.hints ?? {}) }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete hints[k]
    else hints[k] = v
  }
  return { type: 'set_view_properties', viewId: view.id, props: { diagram: { kind: def.kind, hints: hints as DiagramHints } } }
}

/** Where a piece of equipment sits among what its source feeds: the parent and the siblings in drawing order. */
export function siblingsOf(model: ModelState, view: ViewElement, elementId: string): { parentId: string; ids: string[] } | null {
  const def = view.props?.diagram
  if (!def || !ELECTRICAL_DIAGRAM_KINDS.has(def.kind)) return null
  const graph = requireAddOns().electrical.electricalDiagramGraph(model.elements, def.hints)
  for (const n of diagramNodes(graph)) {
    const i = n.children.findIndex((c) => c.id === elementId)
    if (i >= 0 && n.elementId) return { parentId: n.elementId, ids: n.children.filter((c) => !c.placeholder && c.elementId).map((c) => c.id) }
  }
  return null
}

/** Move a piece of equipment one place earlier (-1) or later (+1) under its source; null when it can't move that way. */
export function reorderCommand(model: ModelState, view: ViewElement, elementId: string, step: -1 | 1): Command | null {
  const s = siblingsOf(model, view, elementId)
  if (!s) return null
  const i = s.ids.indexOf(elementId)
  const j = i + step
  if (i < 0 || j < 0 || j >= s.ids.length) return null
  const ids = [...s.ids]
  const [moved] = ids.splice(i, 1)
  if (moved === undefined) return null
  ids.splice(j, 0, moved)
  return hintsCommand(view, { order: { ...(view.props?.diagram?.hints?.order ?? {}), [s.parentId]: ids } })
}

/** Add a drag to a piece of equipment's pin (drawing mm), as one hint change. */
export function pinCommand(view: ViewElement, elementId: string, delta: { x: number; y: number }): Command | null {
  const pins = { ...(view.props?.diagram?.hints?.pins ?? {}) }
  const old = pins[elementId] ?? { dx: 0, dy: 0 }
  const round = (v: number) => Math.round(v * 10) / 10
  pins[elementId] = { dx: round(old.dx + delta.x), dy: round(old.dy + delta.y) }
  return hintsCommand(view, { pins })
}

/** Add a drag to one block of diagram text (drawing mm), as one hint change; the text keeps reading the model and any custom elbow translates with the label. Dragging back close to home clears stale leader/offset automatically unless `leader: true` was pinned. */
export function textOffsetCommand(view: ViewElement, key: string, delta: { x: number; y: number }): Command | null {
  const offsets = { ...(view.props?.diagram?.hints?.textOffsets ?? {}) }
  const old = offsets[key] ?? { dx: 0, dy: 0 }
  const round = (v: number) => Math.round(v * 10) / 10
  const nextDx = round(old.dx + delta.x)
  const nextDy = round(old.dy + delta.y)
  // Dragging back close to the default home clears custom offset & leader unless the user explicitly pinned `leader: true`.
  if (old.leader !== true && Math.hypot(nextDx, nextDy) < 4) {
    if (!offsets[key]) return null
    delete offsets[key]
    return hintsCommand(view, { textOffsets: Object.keys(offsets).length > 0 ? offsets : undefined })
  }
  const nextElbow = old.elbow ? { x: round(old.elbow.x + delta.x), y: round(old.elbow.y + delta.y) } : undefined
  const next = {
    ...old,
    dx: nextDx,
    dy: nextDy,
    ...(nextElbow ? { elbow: nextElbow } : {}),
  }
  if (next.dx === 0 && next.dy === 0 && !next.elbow && !next.anchor && next.leader === undefined) delete offsets[key]
  else offsets[key] = next
  return hintsCommand(view, { textOffsets: Object.keys(offsets).length > 0 ? offsets : undefined })
}

/** Reset one block of diagram text back to its automatic home position and default leader. */
export function resetTextCommand(view: ViewElement, key: string): Command | null {
  const offsets = { ...(view.props?.diagram?.hints?.textOffsets ?? {}) }
  if (!offsets[key]) return null
  delete offsets[key]
  return hintsCommand(view, { textOffsets: Object.keys(offsets).length > 0 ? offsets : undefined })
}

/** Set or clear (null) a diagram text block's custom leader visibility, elbow, or anchor point (drawing mm). */
export function textLeaderCommand(
  view: ViewElement,
  key: string,
  patch: {
    readonly leader?: boolean | null
    readonly elbow?: { readonly x: number; readonly y: number } | null
    readonly anchor?: { readonly x: number; readonly y: number } | null
  },
): Command | null {
  const offsets = { ...(view.props?.diagram?.hints?.textOffsets ?? {}) }
  const old = offsets[key] ?? { dx: 0, dy: 0 }
  const round = (v: number) => Math.round(v * 10) / 10
  const next: { dx: number; dy: number; leader?: boolean; elbow?: { x: number; y: number }; anchor?: { x: number; y: number } } = {
    dx: old.dx,
    dy: old.dy,
    ...(old.leader !== undefined ? { leader: old.leader } : {}),
    ...(old.elbow ? { elbow: old.elbow } : {}),
    ...(old.anchor ? { anchor: old.anchor } : {}),
  }
  if (patch.leader === null) delete next.leader
  else if (patch.leader !== undefined) {
    next.leader = patch.leader
    if (patch.leader === false) {
      delete next.elbow
      delete next.anchor
    }
  }
  if (patch.elbow === null) delete next.elbow
  else if (patch.elbow) next.elbow = { x: round(patch.elbow.x), y: round(patch.elbow.y) }
  if (patch.anchor === null) delete next.anchor
  else if (patch.anchor) next.anchor = { x: round(patch.anchor.x), y: round(patch.anchor.y) }
  if (next.dx === 0 && next.dy === 0 && !next.elbow && !next.anchor && next.leader === undefined) delete offsets[key]
  else offsets[key] = next
  return hintsCommand(view, { textOffsets: Object.keys(offsets).length > 0 ? offsets : undefined })
}

/** How many things were moved by hand on a diagram: equipment pins and text blocks. */
export function movedCount(view: ViewElement): number {
  const hints = view.props?.diagram?.hints
  return Object.keys(hints?.pins ?? {}).length + Object.keys(hints?.textOffsets ?? {}).length
}
