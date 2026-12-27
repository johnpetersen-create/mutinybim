import { networkOf } from "./network";
import type { ElementId, ModelState } from "./types";

export { downstreamEndsOf, upstreamEndOf } from "./network";

/** Parents from the immediate host to the root. Refuse cycles and broken or ambiguous connections on this path. */
export function upstreamPath(model: ModelState, id: ElementId): readonly ElementId[] | null {
  const index = networkOf(model);
  const seen = new Set<ElementId>();
  const path: ElementId[] = [];
  let current = id;
  for (;;) {
    const el = model.elements[current];
    if (!el || seen.has(current)) return null;
    seen.add(current);
    const up = index.parent(current);
    const inlet = index.ends.upstream(el.kind);
    // The index records a parent from its downstream end. An orphaned
    // connection can look like a loose inlet, and a second parent can
    // overwrite the first. Inspect just this element's indexed connections.
    if (inlet !== null && index.ends.hostField(el.kind) === null) {
      let found = false;
      for (const { a, b } of index.connectionsOf(current)) {
        const other = a.elementId === current && a.end === inlet ? b : b.elementId === current && b.end === inlet ? a : null;
        if (!other) continue;
        if (found || other.elementId !== up) return null;
        found = true;
      }
      if (up !== undefined && !found) return null;
    }
    if (up === undefined) return path;
    path.push(up);
    current = up;
  }
}

export function downstreamOf(model: ModelState, id: ElementId): ElementId[] {
  if (!model.elements[id]) return [];
  return [...networkOf(model).children(id)];
}

/** Network elements not reachable from any tree root (a kind row says which kinds start a tree). */
export function findDisconnected(model: ModelState): ElementId[] {
  return [...networkOf(model).disconnected()];
}
