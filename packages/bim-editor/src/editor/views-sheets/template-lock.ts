import { elementLook, resolveViewProps, viewPropSource, type BimElement, type ModelState, type ViewElement, type ViewProps, type ViewPropsPatch } from '@permitzip/bim-kernel'

/** What the editor says wherever a view template holds the setting someone tries to change. */
export const heldByTemplate = (templateName: string): string => `Controlled by view template "${templateName}". Edit template or detach to change here.`

/**
 * Why this view setting can't be changed on the view itself: its template sets it, so a value saved here would show
 * nowhere. Null when the view's own value counts, as it does for a setting in a locked group the template leaves unset.
 */
export function templateHolds(elements: ModelState['elements'], view: Pick<ViewElement, 'props'>, key: keyof ViewProps): string | null {
  if (viewPropSource(elements, view, key) !== 'template') return null
  const { template } = resolveViewProps(elements, view)
  return template && heldByTemplate(template.name)
}

type CategoryPatch = Pick<ViewPropsPatch, 'hiddenCategories' | 'categoryOverrides'>

/**
 * Why hiding this element's category on the view (`patch`) would leave it showing because of the view's template; null when
 * the patch hides it, or when the view's own settings are what keep it on. The template either sets what the patch
 * changes, or shows the category through an override, which wins over the hidden list.
 *
 * `elements` holds the view's template; `model` is the one the selected element was read from.
 */
export function templateKeepsCategory(elements: ModelState['elements'], view: Pick<ViewElement, 'props'>, model: Pick<ModelState, 'elements'>, el: BimElement, patch: CategoryPatch): string | null {
  const held = templateHolds(elements, view, patch.hiddenCategories ? 'hiddenCategories' : 'categoryOverrides')
  if (held) return held
  const patched = { props: { ...view.props, ...patch } as ViewProps }
  const { props } = resolveViewProps(elements, patched)
  return elementLook(model, { props }, el).visible ? templateHolds(elements, patched, 'categoryOverrides') : null
}
