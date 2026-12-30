import {
  SERVICE_CATEGORY_PREFIX,
  SYSTEM_LINE_PATTERNS,
  VIEW_CATEGORIES,
  categoryLook,
  isViewCategory,
  type CategoryId,
  type CategoryLook,
  type CategoryOverride,
  type CategoryOverrides,
  type CategoryRegistry,
  type DetailLevel,
  type LineWeight,
  type ServiceDef,
  type ViewCategory,
  type ViewElement,
  type ViewPropsPatch,
} from '@permitzip/bim-kernel'

/** View categories without solid 3D bodies whose hidden edges can be dashed. */
export const NO_HIDDEN_EDGE_CATEGORIES: ReadonlySet<ViewCategory> = new Set([
  'tags',
  'dimensions',
  'rooms',
  'grids',
  'opening_tags',
  'run_labels',
  'part_marks',
  'space_labels',
  'explicit_tags',
  'insulation',
  'load_point',
])

/** Every view category whose 3D edges can be dashed when hidden behind nearer elements. */
export const HIDDEN_EDGE_VIEW_CATEGORIES: readonly ViewCategory[] = VIEW_CATEGORIES.filter((c) => !NO_HIDDEN_EDGE_CATEGORIES.has(c))

/**
 * Resolves the governing `ViewCategory` whose hidden-edge dashing controls `id`
 * in Visibility / Graphics (`Hidden` column):
 * - Direct view categories (except non-solid annotation/datum categories)
 * - Class and firm categories via their `ViewCategory` lineage ancestor
 * - Drawn service categories via their connector domain (`duct`, `pipe`, `electrical`, `member`)
 * Returns `null` for 2D drafting categories and non-solid annotation categories.
 */
export function hiddenLineViewCategory(
  id: CategoryId,
  categories: CategoryRegistry,
  services?: readonly ServiceDef[],
): ViewCategory | null {
  if (isViewCategory(id)) {
    return NO_HIDDEN_EDGE_CATEGORIES.has(id) ? null : id
  }
  const reg = categories.get(id)
  if (!reg || reg.source === 'drafting') return null
  for (const ancestor of categories.lineage(id)) {
    if (isViewCategory(ancestor)) {
      return NO_HIDDEN_EDGE_CATEGORIES.has(ancestor) ? null : ancestor
    }
  }
  if (reg.source === 'service' && id.startsWith(SERVICE_CATEGORY_PREFIX)) {
    const serviceId = id.slice(SERVICE_CATEGORY_PREFIX.length)
    const svc = services?.find((s) => s.id === serviceId)
    if (svc) {
      if (svc.connector === 'duct' || svc.medium === 'air') return 'duct'
      if (svc.connector === 'pipe' || svc.medium === 'liquid' || svc.medium === 'gas') return 'pipe'
      if (svc.connector === 'electrical' || svc.medium === 'electric' || svc.medium === 'data' || svc.medium === 'signal') return 'electrical_equipment'
      if (svc.connector === 'member' || svc.medium === 'structural') return 'structure'
    }
    if (reg.discipline === 'plumbing') return 'pipe'
    if (reg.discipline === 'mechanical') return 'duct'
    if (reg.discipline === 'electrical') return 'electrical_equipment'
    if (reg.discipline === 'structure') return 'structure'
    return 'pipe'
  }
  return null
}

/**
 * What one change in Visibility/Graphics writes. View categories (Duct,
 * Electrical devices…) keep writing the older fields for show/hide and pens,
 * which every model server stores; halftone, pattern, detail level, and every
 * class, system and firm category write `categoryOverrides`, which the model
 * server stores once it advertises per-category graphics.
 */
export type GraphicsEdit =
  | { readonly field: 'visible'; readonly value: boolean }
  | { readonly field: 'halftone'; readonly value: boolean }
  | { readonly field: 'hiddenLines'; readonly value: boolean }
  | { readonly field: 'cut' | 'projection'; readonly value: LineWeight | null }
  | { readonly field: 'pattern'; readonly value: string | null }
  | { readonly field: 'detailLevel'; readonly value: DetailLevel | null }
  | { readonly field: 'singleLineBelowMm'; readonly value: number | null }

function withoutField(o: CategoryOverride | undefined, field: keyof CategoryOverride): CategoryOverride {
  if (!o) return {}
  const { [field]: _dropped, ...rest } = o
  return rest
}

function normalized(o: CategoryOverride): CategoryOverride | null {
  const lw = o.lineWeights
  const cleaned: CategoryOverride = lw && !lw.cut && !lw.projection ? withoutField(o, 'lineWeights') : o
  return Object.keys(cleaned).length === 0 ? null : cleaned
}

type PatchOverrides = NonNullable<ViewPropsPatch['categoryOverrides']>

/** The stored overrides with `id` replaced, as a patch the view schema accepts: a pattern outside the system patterns is dropped, since the schema would refuse it. */
function withOverride(all: CategoryOverrides | undefined, id: CategoryId, next: CategoryOverride | null): PatchOverrides {
  const out: PatchOverrides = {}
  for (const [key, o] of Object.entries({ ...(all ?? {}), ...(next ? { [id]: next } : {}) })) {
    if (key === id && !next) continue
    const { pattern, ...rest } = o
    const known = SYSTEM_LINE_PATTERNS.find((p) => p === pattern)
    out[key] = known ? { ...rest, pattern: known } : rest
  }
  return out
}

/** The look a category would have with its own override field removed: what "Default" shows. */
export function inheritedLook(view: Pick<ViewElement, 'props'>, id: CategoryId, field: keyof CategoryOverride, categories: CategoryRegistry): CategoryLook {
  const props = view.props ?? {}
  const own = props.categoryOverrides?.[id]
  if (!own || own[field] === undefined) return categoryLook(view, id, categories)
  const cleared = normalized(withoutField(own, field))
  return categoryLook({ props: { ...props, categoryOverrides: withOverride(props.categoryOverrides, id, cleared) } }, id, categories)
}

/** The `set_view_properties` patch for one change to one category's row. */
export function graphicsPatch(
  view: Pick<ViewElement, 'props'>,
  id: CategoryId,
  edit: GraphicsEdit,
  categories: CategoryRegistry,
  services?: readonly ServiceDef[],
): ViewPropsPatch {
  const props = view.props ?? {}
  const overrides = props.categoryOverrides
  const own = overrides?.[id]
  if (edit.field === 'hiddenLines') {
    const target = hiddenLineViewCategory(id, categories, services)
    if (!target) return {}
    if (props.showHiddenLines === true) {
      if (edit.value) return {}
      return { showHiddenLines: false, hiddenLineCategories: HIDDEN_EDGE_VIEW_CATEGORIES.filter((c) => c !== target) }
    }
    const dashed = new Set(props.hiddenLineCategories ?? [])
    if (edit.value) dashed.add(target)
    else dashed.delete(target)
    return { hiddenLineCategories: [...dashed] }
  }
  if (isViewCategory(id) && edit.field === 'visible' && own?.visible === undefined) {
    const hidden = new Set(props.hiddenCategories ?? [])
    if (edit.value) hidden.delete(id)
    else hidden.add(id)
    return { hiddenCategories: [...hidden] }
  }
  if (isViewCategory(id) && (edit.field === 'cut' || edit.field === 'projection') && own?.lineWeights?.[edit.field] === undefined) {
    const current = props.lineWeights?.[id] ?? {}
    const cut = edit.field === 'cut' ? (edit.value ?? undefined) : current.cut
    const projection = edit.field === 'projection' ? (edit.value ?? undefined) : current.projection
    const { [id]: _old, ...others } = props.lineWeights ?? {}
    return { lineWeights: cut || projection ? { ...others, [id]: { ...(cut ? { cut } : {}), ...(projection ? { projection } : {}) } } : others }
  }
  let next: CategoryOverride
  switch (edit.field) {
    case 'visible': {
      const base = withoutField(own, 'visible')
      next = edit.value === inheritedLook(view, id, 'visible', categories).visible ? base : { ...base, visible: edit.value }
      break
    }
    case 'halftone': {
      const base = withoutField(own, 'halftone')
      next = edit.value === (inheritedLook(view, id, 'halftone', categories).halftone === true) ? base : { ...base, halftone: edit.value }
      break
    }
    case 'cut':
    case 'projection': {
      const lw = own?.lineWeights ?? {}
      const cut = edit.field === 'cut' ? (edit.value ?? undefined) : lw.cut
      const projection = edit.field === 'projection' ? (edit.value ?? undefined) : lw.projection
      next = { ...withoutField(own, 'lineWeights'), lineWeights: { ...(cut ? { cut } : {}), ...(projection ? { projection } : {}) } }
      break
    }
    case 'pattern':
      next = edit.value ? { ...withoutField(own, 'pattern'), pattern: edit.value } : withoutField(own, 'pattern')
      break
    case 'detailLevel':
      next = edit.value ? { ...withoutField(own, 'detailLevel'), detailLevel: edit.value } : withoutField(own, 'detailLevel')
      break
    case 'singleLineBelowMm':
      next = edit.value !== null ? { ...withoutField(own, 'singleLineBelowMm'), singleLineBelowMm: edit.value } : withoutField(own, 'singleLineBelowMm')
      break
  }
  return { categoryOverrides: withOverride(overrides, id, normalized(next)) }
}
