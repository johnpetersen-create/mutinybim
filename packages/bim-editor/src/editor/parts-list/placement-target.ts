import type { ViewElement, Viewport } from '@permitzip/bim-kernel'
import { isDrawingOnlyView, type OpenItem } from '../views-sheets/types'

type Candidate = Pick<ViewElement, 'name' | 'viewType' | 'props' | 'deleted'> & { readonly id: string }
type Frame = Pick<Viewport, 'size' | 'deleted'> & { readonly viewId: string }

export interface CatalogTarget {
  /** Null keeps the active canvas and its camera, including an edited viewport. */
  readonly item: Extract<OpenItem, { kind: 'model' | 'view' }> | null
  readonly label: string
}

export function isCatalogPlan(view: Candidate) {
  return !view.deleted && !view.props?.diagram && (view.viewType === 'floor_plan' || view.viewType === 'ceiling_plan')
}

/**
 * Library placement can be invoked from a non-model screen. Always prefer
 * continuing in the current surface. Otherwise use real saved plans before
 * the free top-down camera, so level, orientation and crop follow the drawing.
 */
export function catalogTarget(input: {
  readonly open: OpenItem
  readonly active: { readonly canPlace: boolean; readonly label: string }
  readonly tabs: readonly OpenItem[]
  readonly recentPlanIds: readonly string[]
  readonly views: readonly Candidate[]
  readonly frames: readonly Frame[]
  readonly drawingOnly?: boolean
}): CatalogTarget {
  const { open, active, views, tabs, recentPlanIds, frames } = input
  // Project Hub uses the model behind the page for tools, but covers its canvas.
  if (active.canPlace && open.kind !== 'hub' && !input.drawingOnly) {
    if (open.kind === 'model') return { item: null, label: open.mode === 'plan' ? 'Top-down plan' : '3D model' }
    if (open.kind === 'sheet') return { item: null, label: active.label }
    const view = views.find(v => v.id === open.id)
    if (view && !view.deleted && !view.props?.diagram && view.viewType !== 'profile' && view.viewType !== 'schedule' && !isDrawingOnlyView(view)) {
      return { item: null, label: view.name }
    }
  }

  const plans = new Map(views.filter(isCatalogPlan).map(v => [v.id, v]))
  const target = (plan: Candidate): CatalogTarget => ({ item: { kind: 'view', id: plan.id }, label: plan.name })
  if (input.drawingOnly && open.kind === 'view') {
    const current = plans.get(open.id)
    if (current) return target(current)
  }
  const openPlans = new Set(tabs.flatMap(tab => tab.kind === 'view' && plans.has(tab.id) ? [tab.id] : []))
  // Tabs keep their original positions when revisited. Use visit order first,
  // then the newest still-open tab for restored sessions without a visit log.
  for (const id of recentPlanIds) {
    const plan = openPlans.has(id) ? plans.get(id) : undefined
    if (plan) return target(plan)
  }
  for (let i = tabs.length - 1; i >= 0; i--) {
    const tab = tabs[i]
    if (tab?.kind !== 'view') continue
    const plan = plans.get(tab.id)
    if (plan) return target(plan)
  }

  if (open.kind === 'sheet') {
    // Ignore oversized schedules, legends and deleted viewports. The largest
    // plan is normally the primary drawing when there are multiple insets.
    let primary: Candidate | undefined
    let area = -1
    for (const frame of frames) {
      const plan = plans.get(frame.viewId)
      const size = frame.size.x * frame.size.y
      if (!frame.deleted && plan && size > area) {
        primary = plan
        area = size
      }
    }
    if (primary) return target(primary)
  }
  if (input.drawingOnly) {
    const first = plans.values().next().value
    if (first) return target(first)
  }
  return { item: { kind: 'model', mode: 'plan' }, label: 'Top-down plan' }
}

/** A numeric size alone cannot tell the user which family is on the cursor. */
export function placementName({ familyName, typeName }: { familyName: string; typeName: string }) {
  return !typeName || typeName === 'Standard' || typeName === familyName ? familyName : familyName + ' · ' + typeName
}

export function placementHint(part: { familyName: string; typeName: string }) {
  return 'Click in the view to place ' + placementName(part) + '. R rotates, Esc stops.'
}
