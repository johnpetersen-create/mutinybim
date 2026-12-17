import { elementsOfKind, isFrozenElements } from "../store";
import type { ElementId, ModelState } from "../types";
import type { ServiceLink } from "./types";

type LinksByRun = ReadonlyMap<ElementId, readonly ServiceLink[]>;
const indexes = new WeakMap<ModelState["elements"], LinksByRun>();

/**
 * Logical services explicitly assigned to each physical segment, in model order.
 * A shared segment carries each link once. A reference alone says nothing about
 * route continuity, capacity or how the service splits between runs.
 */
export function serviceLinksByRun(elements: ModelState["elements"]): LinksByRun {
  const cached = indexes.get(elements);
  if (cached) return cached;
  const index = new Map<ElementId, ServiceLink[]>();
  for (const link of elementsOfKind(elements, "service_link")) {
    if (!link.realizedBy?.length) continue;
    for (const id of new Set(link.realizedBy)) {
      const links = index.get(id);
      if (links) links.push(link);
      else index.set(id, [link]);
    }
  }
  // A draft can still change beneath a caller. Cache only immutable revisions.
  if (isFrozenElements(elements)) indexes.set(elements, index);
  return index;
}
