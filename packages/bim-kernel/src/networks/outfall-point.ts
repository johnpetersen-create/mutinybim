import type { PackRefusal } from "../packs/points";
import { partNode, runNeighbours, type RunGraphNode } from "../routing/derive";
import type { BimElement, ElementId, ModelState } from "../types";
import { outfallOf, type GravityOutfall } from "./gravity-outfall";

// The point, its rows and `outfallOf` live in gravity-outfall.ts, which the flow root in routing/derive.ts reads too.
export * from "./gravity-outfall";

export interface OutfallWalk {
  readonly outfall: GravityOutfall;
  /** Every record from the start to the outfall, in walk order (the start first, the outfall last). */
  readonly path: readonly ElementId[];
}

/** The first record the walk can start from: a part's connected connectors, else the record itself. */
function startNodes(from: BimElement): RunGraphNode[] {
  if (from.kind !== "part") return [from.id];
  const linked = Object.keys(from.links ?? {});
  return linked.length > 0 ? linked.map((c) => partNode(from.id, c)) : [];
}

const elementIdOf = (node: RunGraphNode): ElementId => {
  const hash = node.indexOf("#");
  return (hash >= 0 ? node.slice(0, hash) : node) as ElementId;
};

/**
 * A walk from one record (a part, a run, a load) along what is drawn
 * connected to it, to the nearest record an outfall row reads (fewest
 * connections; the connection index, never a model scan). Refuses in words
 * when nothing drawn reaches one, naming what to draw.
 */
export function walkToOutfall(model: ModelState, fromId: ElementId): OutfallWalk | PackRefusal {
  const elements = model.elements;
  const from = elements[fromId];
  if (!from) return { refused: `${fromId} isn't in this model` };
  const here = outfallOf(from, elements);
  if (here) return { outfall: here, path: [fromId] };
  const starts = startNodes(from);
  if (starts.length === 0) return { refused: `${fromId} isn't connected to anything drawn yet: connect it, then draw the line on to where it leaves the building` };
  const cameFrom = new Map<RunGraphNode, RunGraphNode | null>(starts.map((s) => [s, null]));
  const queue: RunGraphNode[] = [...starts];
  for (let i = 0; i < queue.length; i += 1) {
    const node = queue[i] as RunGraphNode;
    for (const next of runNeighbours(elements, node)) {
      if (cameFrom.has(next)) continue;
      cameFrom.set(next, node);
      const el = elements[elementIdOf(next)];
      const outfall = el ? outfallOf(el, elements) : null;
      if (outfall) {
        const path: ElementId[] = [];
        for (let at: RunGraphNode | null = next; at !== null; at = cameFrom.get(at) ?? null) {
          const id = elementIdOf(at);
          if (path[path.length - 1] !== id) path.push(id);
        }
        if (path[path.length - 1] !== fromId) path.push(fromId);
        return { outfall, path: path.reverse() };
      }
      queue.push(next);
    }
  }
  return { refused: `Nothing drawn connects ${fromId} to where it leaves the building: draw the line on to an outfall (a connection to the public main, a structure or a receptor)` };
}
