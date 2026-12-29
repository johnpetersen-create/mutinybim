// SPDX-License-Identifier: Apache-2.0
import { linkAdapterId, type ModelState, type ServiceLink } from "@permitzip/bim-kernel";
import { isDemolished } from "./loads";

/** A stored connection can outlive its breaker or source in a renovation.
 * Apply the panel's demolition rule in both directions of the trace. */
export function traceableSupply(elements: ModelState["elements"], link: ServiceLink): boolean {
  if (linkAdapterId(link) !== "electrical" || isDemolished(elements, link)) return false;
  const source = elements[link.source.elementId];
  return source?.kind === "part" && !isDemolished(elements, source);
}
