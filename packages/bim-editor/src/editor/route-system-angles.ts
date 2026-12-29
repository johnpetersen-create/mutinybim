import { legalRunAngles, ROUTING_PIPE_HEADINGS_FEATURE, type LegalRunAngles, type ModelState } from '@permitzip/bim-kernel'
import type { RouteSpec } from './model-session'

/** Resolve the same system for drawing snap and the eventual route command. */
export function effectiveRouteSystem(view: Pick<ModelState, 'elements'> | null | undefined, spec: RouteSpec, fromId?: string | null, toId?: string | null): RouteSpec['system'] {
  const continued = fromId ?? toId
  const system = continued ? view?.elements[continued] : undefined
  return system?.kind === 'mep_system' ? { id: system.id, kind: system.systemKind } : spec.system
}

export function routeSystemAngles(view: Pick<ModelState, 'elements'> | null | undefined, spec: RouteSpec, features: readonly string[] | undefined, fromId?: string | null, toId?: string | null): LegalRunAngles {
  const route = effectiveRouteSystem(view, spec, fromId, toId)
  const system = view?.elements[route.id]
  const planHeadings = (!features || features.includes(ROUTING_PIPE_HEADINGS_FEATURE)) && system?.kind === 'mep_system' ? system.design?.pipe?.planHeadings : undefined
  return legalRunAngles({ domain: spec.domain, systemKind: route.kind, size: spec.size, planHeadings })
}
