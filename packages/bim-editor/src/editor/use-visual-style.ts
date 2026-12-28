import { useEffect, useState } from 'react'
import { resolveViewProps, type ModelState, type ViewElement, type VisualStyle } from '@permitzip/bim-kernel'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { templateHolds } from './views-sheets/template-lock'
import type { SubmitCommand } from './views-sheets/types'

type StyleViewer = Pick<ModelViewer3D, 'setVisualStyle' | 'setWalkVisualStyle' | 'getVisualStyle'>

interface Shown {
  readonly viewer: StyleViewer | null
  /** The saved view open in the live model; null for the free 3D model, or while a drawing covers it. */
  readonly view: ViewElement | null
  readonly elements: ModelState['elements'] | null
  readonly walking: boolean
}

export interface VisualStyleControl {
  /** Whether the live model is drawn realistic now. */
  readonly realistic: boolean
  /**
   * Switch between shaded and realistic. An open view saves it through `submit` (null: this person can't edit). A style the
   * view's template sets is switched here only: nothing is saved, and `say` tells the person so.
   */
  readonly toggle: (submit: SubmitCommand | null, say: (message: string) => void) => void
}

/** The live model's visual style: the open view's, with its template applied, or the quick toggle on the free 3D model. */
export function useVisualStyle({ viewer, view, elements, walking }: Shown): VisualStyleControl {
  const [freeStyle, setFreeStyle] = useState<VisualStyle | null>(null)
  const [hereOnly, setHereOnly] = useState<{ readonly key: string; readonly style: VisualStyle } | null>(null)

  const held = view && elements ? templateHolds(elements, view, 'visualStyle') : null
  const savedStyle = view ? (elements ? resolveViewProps(elements, view).props : view.props)?.visualStyle : freeStyle
  const hereKey = view && held ? JSON.stringify([view.id, view.props?.viewTemplateId, savedStyle]) : null
  // Another view, a detached template or a new template style: the choice made for the old one is over, for good.
  if (hereOnly && hereOnly.key !== hereKey) setHereOnly(null)
  const chosenStyle = hereOnly && hereOnly.key === hereKey ? hereOnly.style : savedStyle
  const style = chosenStyle ?? 'shaded_edges'

  useEffect(() => {
    viewer?.setVisualStyle(style)
  }, [viewer, style])
  // A walk looks real unless somebody chose this view's style.
  useEffect(() => {
    viewer?.setWalkVisualStyle(chosenStyle ? null : 'realistic')
  }, [viewer, chosenStyle])

  const realistic = (walking ? viewer?.getVisualStyle() : style) === 'realistic'
  const toggle: VisualStyleControl['toggle'] = (submit, say) => {
    let next: VisualStyle = realistic ? 'shaded_edges' : 'realistic'
    if (!view) setFreeStyle(next)
    else if (hereKey !== null) {
      // Switching realistic off goes back to the template's own style, when that is another one.
      if (realistic && savedStyle && savedStyle !== 'realistic') next = savedStyle
      if (next === savedStyle) setHereOnly(null)
      else {
        setHereOnly({ key: hereKey, style: next })
        say(`Showing ${view.name} ${next === 'realistic' ? 'realistic' : 'shaded'} here only. ${held}`)
      }
    } else submit?.({ type: 'set_view_properties', viewId: view.id, props: { visualStyle: next } }, `set ${view.name} visual style to ${next}`)
    // Now, and not only when the page's own style changes: a walk may be drawn in one the page never set.
    viewer?.setVisualStyle(next)
  }
  return { realistic, toggle }
}
