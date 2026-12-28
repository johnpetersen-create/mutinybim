import type { BimElement } from "../../types";
import { runNeighbours, type RunGraphNode } from "../derive";
import type { RunSegment } from "../types";

/**
 * The pipe walk both the hydraulics reports and the gas zones build on: one
 * system's nodes, its tree from a root, and where a neighbour meets a
 * segment. A leaf of both.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface PipeWalk {
  readonly nodes: readonly RunGraphNode[];
  readonly root: RunGraphNode;
  readonly parent: ReadonlyMap<RunGraphNode, RunGraphNode | null>;
  readonly children: ReadonlyMap<RunGraphNode, readonly RunGraphNode[]>;
  readonly order: readonly RunGraphNode[];
}

export const pipeNodeId = (n: RunGraphNode): string => (n.includes("#") ? n.slice(0, n.indexOf("#")) : n);

export function pipeComponent(elements: Elements, start: RunGraphNode): RunGraphNode[] {
  const seen = new Set<RunGraphNode>([start]);
  const stack = [start];
  const out: RunGraphNode[] = [];
  while (stack.length > 0) {
    const n = stack.pop();
    if (n === undefined) break;
    out.push(n);
    for (const m of runNeighbours(elements, n)) {
      if (seen.has(m) || (!m.includes("#") && !elements[m])) continue;
      seen.add(m);
      stack.push(m);
    }
  }
  return out.sort();
}

export function pipeWalkTree(elements: Elements, nodes: readonly RunGraphNode[], root: RunGraphNode): PipeWalk {
  const parent = new Map<RunGraphNode, RunGraphNode | null>([[root, null]]);
  const children = new Map<RunGraphNode, RunGraphNode[]>();
  const order: RunGraphNode[] = [];
  const queue = [root];
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i];
    if (n === undefined) break;
    order.push(n);
    const kids: RunGraphNode[] = [];
    for (const m of runNeighbours(elements, n).sort()) {
      if (parent.has(m) || (!m.includes("#") && !elements[m])) continue;
      parent.set(m, n);
      kids.push(m);
      queue.push(m);
    }
    children.set(n, kids);
  }
  return { nodes, root, parent, children, order };
}

/**
 * Trace each entry to a reachable outlet, taking the fewest connections.
 * The caller chooses which services and equipment a walk may cross. Reverse
 * the accepted edges once, so entries sharing a trunk follow the same suffix.
 * A dead end stays in the read set but has no step toward an outlet.
 */
export function pipeRoutesTo(
  entries: readonly RunGraphNode[],
  neighbours: (node: RunGraphNode) => readonly RunGraphNode[],
  terminal: (node: RunGraphNode) => boolean,
): { readonly visited: ReadonlySet<RunGraphNode>; readonly toward: ReadonlyMap<RunGraphNode, RunGraphNode> } {
  const visited = new Set(entries);
  const incoming = new Map<RunGraphNode, RunGraphNode[]>();
  const queue: RunGraphNode[] = [];
  for (const node of visited) {
    if (terminal(node)) {
      queue.push(node);
      continue;
    }
    for (const next of neighbours(node)) {
      visited.add(next);
      const from = incoming.get(next);
      if (from) from.push(node);
      else incoming.set(next, [node]);
    }
  }
  const toward = new Map<RunGraphNode, RunGraphNode>();
  for (const node of queue) {
    for (const from of incoming.get(node) ?? []) {
      if (toward.has(from)) continue;
      toward.set(from, node);
      queue.push(from);
    }
  }
  return { visited, toward };
}

/** Where along a segment a neighbour meets it (mm from its start). */
export function pipePositionOn(elements: Elements, seg: RunSegment, n: RunGraphNode | null, total: number): number {
  if (n === null) return 0;
  const id = pipeNodeId(n);
  if (seg.links.start?.elementId === id) return 0;
  if (seg.links.end?.elementId === id) return total;
  const hosted = elements[id];
  if (hosted?.kind === "run_fitting" && hosted.host?.segmentId === seg.id) return hosted.host.s;
  return 0;
}
