import { systemRules, elementsOfKind, drainSystemKinds } from "@permitzip/bim-kernel";
import type { DiagramBuildContext, MepSystem, BimElement, ElementId, DiagramHints, DiagramGraph, DiagramNode, DiagramPipe } from "@permitzip/bim-kernel";
import { namedVerticalRuns } from "../plumbing/element";
import { copyPlumbingNodeMeta, getPlumbingNodeMeta, plumbingTrees, setPlumbingNodeMeta } from "./plumbing-topology";
import { markStackNumbers, namedStackByMember } from "./riser-stacks";

/**
 * The plumbing riser graph, read from routed piping: one tree per plumbing
 * system (domestic cold, hot, sanitary, vent, storm, condensate, gas…), rooted
 * where the pipe report counts from, with the system's real branch structure:
 * the main, each branch off it as its own line, devices (cleanouts, valves,
 * meters, condensate pumps) where they sit, and every fixture or load point at
 * the end of its pipe (plumbing-topology.ts).
 * A system fed from a fixture of another system drawn here (hot water from the
 * water heater on the cold line) continues from that fixture, as one riser.
 * Vent systems stay cleanly rooted at their roof terminal (VTR) so `layoutDwvRiser`
 * merges sanitary drains (down) and vents (up) onto each shared physical fixture once.
 *
 * `hints.roots` narrows the diagram to specific plumbing systems (system IDs),
 * named stacks (stack numbers or stack record IDs from `plumbing.manageStack`),
 * or source/pipe element IDs so a single stack or chosen subset of stacks can
 * be placed on a sheet.
 */

type Elements = Readonly<Record<string, BimElement>>;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Plumbing systems in the model, by name, filtered to the kinds asked for (including gravity drains like condensate when explicitly requested or targeted by `roots`). */
export function plumbingSystems(elements: Elements, kinds?: readonly string[], extraSystemIds?: ReadonlySet<string>): MepSystem[] {
  const want = kinds && kinds.length > 0 ? new Set(kinds) : null;
  const drains = drainSystemKinds();
  const out: MepSystem[] = [];
  for (const el of elementsOfKind(elements, "mep_system")) {
    if (el.domain !== "pipe") continue;
    const isPlumbing = systemRules(el.systemKind).discipline === "plumbing";
    if (want) {
      if (!want.has(el.systemKind)) continue;
      if (!isPlumbing && !drains.has(el.systemKind)) continue;
    } else if (!isPlumbing && !(extraSystemIds?.has(el.id) && drains.has(el.systemKind))) {
      continue;
    }
    out.push(el);
  }
  return out.sort((a, b) => cmp(a.name, b.name) || cmp(a.id, b.id));
}

/** `tree` with the terminal standing for `elementId` given `children` (the first one found, depth first); null when there is none. */
function graft(tree: DiagramNode, elementId: string, children: readonly DiagramNode[], allowAppend = false): DiagramNode | null {
  if (tree.role === "terminal" && tree.elementId === elementId && (tree.children.length === 0 || allowAppend)) {
    return copyPlumbingNodeMeta(tree, { ...tree, children: [...tree.children, ...children] });
  }
  for (let i = 0; i < tree.children.length; i++) {
    const c = tree.children[i] as DiagramNode;
    const next = graft(c, elementId, children, allowAppend);
    if (next) return copyPlumbingNodeMeta(tree, { ...tree, children: [...tree.children.slice(0, i), next, ...tree.children.slice(i + 1)] });
  }
  return null;
}

/** Invert a tree around a target leaf node (so a vent tree rooted at VTR-1 becomes a tree rooted at a fixture climbing up to VTR-1 and the other vented branches). */
function rerootAt(root: DiagramNode, targetElementId: string): DiagramNode | null {
  const path: DiagramNode[] = [];
  const find = (n: DiagramNode): boolean => {
    path.push(n);
    if (n.role === "terminal" && n.elementId === targetElementId) return true;
    for (const c of n.children) if (find(c)) return true;
    path.pop();
    return false;
  };
  if (!find(root) || path.length < 2) return null;
  // Walk upward from the fixture leaf back to the original root (VTR / roof terminal).
  let prevChild: DiagramNode | null = null;
  for (const [i, parent] of path.entries()) {
    const nextInPath = path[i + 1];
    if (!nextInPath) break;
    const siblings = parent.children.filter((c) => c !== nextInPath);
    const rebuilt: DiagramNode = copyPlumbingNodeMeta(parent, {
      ...parent,
      role: i === 0 ? "terminal" : parent.role === "source" ? "branch" : parent.role,
      feed: nextInPath.feed,
      children: prevChild ? [...siblings, prevChild] : siblings,
    });
    prevChild = rebuilt;
  }
  // What now hangs off the fixture stands for its vent, so it says which stack that vent joins.
  const stackNumbers = getPlumbingNodeMeta(path[path.length - 1] as DiagramNode)?.stackNumbers;
  if (prevChild && stackNumbers) setPlumbingNodeMeta(prevChild, { ...getPlumbingNodeMeta(prevChild), stackNumbers });
  return prevChild;
}

/** Collect every terminal fixture elementId in a diagram tree. */
function collectTerminalIds(node: DiagramNode, out: Set<string>): void {
  if (node.role === "terminal" && node.elementId) out.add(node.elementId);
  for (const c of node.children) collectTerminalIds(c, out);
}

/** Collect every pipe/fitting elementId referenced by edges in a diagram tree. */
function collectTreePipeIds(node: DiagramNode, out: Set<string>): void {
  for (const id of node.feed?.elementIds ?? []) out.add(id);
  if (node.feed?.linkId) out.add(node.feed.linkId);
  if (node.elementId) out.add(node.elementId);
  for (const c of node.children) collectTreePipeIds(c, out);
}

interface RootFilter {
  readonly raw: ReadonlySet<string>;
  readonly stackNumbersUpper: ReadonlySet<string>;
  readonly stackMemberIds: ReadonlySet<string>;
  readonly stackRecordIds: readonly ElementId[];
  readonly extraSystemIds: ReadonlySet<string>;
}

function buildRootFilter(elements: Elements, wantRoots: readonly string[]): RootFilter {
  const raw = new Set(wantRoots);
  const rawUpper = new Set(wantRoots.map((r) => r.trim().toUpperCase()));
  const stackNumbersUpper = new Set<string>();
  const matchedStackRecords = new Set<ElementId>();
  const extraSystemIds = new Set<string>();

  for (const id of raw) {
    const el = elements[id];
    if (el?.kind === "mep_system") extraSystemIds.add(el.id);
    else if (el?.kind === "run_segment" || el?.kind === "run_fitting") extraSystemIds.add(el.systemId);
  }

  for (const r of namedVerticalRuns(elements)) {
    const upper = r.number.trim().toUpperCase();
    if (raw.has(r.id) || raw.has(r.number) || rawUpper.has(upper)) {
      matchedStackRecords.add(r.id);
      stackNumbersUpper.add(upper);
      const seg = elements[r.pipeId];
      if (seg?.kind === "run_segment") extraSystemIds.add(seg.systemId);
    }
  }

  const stackMemberIds = new Set<string>();
  if (matchedStackRecords.size > 0) {
    for (const [memberId, stack] of namedStackByMember(elements)) {
      if (matchedStackRecords.has(stack.recordId)) {
        stackMemberIds.add(memberId);
        const seg = elements[memberId];
        if (seg?.kind === "run_segment" || seg?.kind === "run_fitting") extraSystemIds.add(seg.systemId);
      }
    }
  }

  return { raw, stackNumbersUpper, stackMemberIds, stackRecordIds: [...matchedStackRecords], extraSystemIds };
}

/**
 * Prune a diagram tree to only the branches matching `filter` (or serving one
 * of `keepTerminals`), keeping the full downstream subtree under any directly
 * matched node/stack and the ancestor spine back to the root.
 */
function pruneTree(node: DiagramNode, filter: RootFilter, keepTerminals?: ReadonlySet<string>): DiagramNode | null {
  const directMatch =
    filter.raw.has(node.id) ||
    (node.elementId !== null && filter.raw.has(node.elementId)) ||
    (node.feed?.elementIds?.some((id) => filter.raw.has(id) || filter.stackMemberIds.has(id)) ?? false) ||
    (node.role === "terminal" &&
      ((getPlumbingNodeMeta(node)?.stackNumbers?.some((n) => filter.stackNumbersUpper.has(n.trim().toUpperCase())) ?? false) ||
        (node.elementId !== null && keepTerminals?.has(node.elementId) === true)));
  if (directMatch) return node;
  if (node.children.length === 0) return null;
  const keptChildren: DiagramNode[] = [];
  for (const c of node.children) {
    const pruned = pruneTree(c, filter, keepTerminals);
    if (pruned) keptChildren.push(pruned);
  }
  if (keptChildren.length === 0) return null;
  return copyPlumbingNodeMeta(node, { ...node, children: keptChildren });
}

export function plumbingDiagramGraph(elements: Elements, hints: DiagramHints = {}, context: DiagramBuildContext = { units: "imperial" }): DiagramGraph {
  const reads = new Set<ElementId>();
  const hidden = new Set(hints.hidden ?? []);
  const filter = hints.roots && hints.roots.length > 0 ? buildRootFilter(elements, hints.roots) : null;
  if (filter) for (const id of filter.stackRecordIds) reads.add(id);

  const allPipes: DiagramPipe[] = [];
  interface BuiltTree {
    readonly systemId: string;
    readonly root: DiagramNode;
  }
  const built: BuiltTree[] = [];
  for (const system of plumbingSystems(elements, hints.systemKinds, filter?.extraSystemIds)) {
    reads.add(system.id);
    if (hidden.has(system.id)) continue;
    for (const tree of plumbingTrees(elements, system, hidden, context.units)) {
      for (const id of [...tree.reads, ...markStackNumbers(elements, tree.root)]) reads.add(id);
      allPipes.push(...tree.pipes);
      built.push({ systemId: system.id, root: tree.root });
    }
  }

  let roots: DiagramNode[];
  if (filter) {
    const keptNonVents: DiagramNode[] = [];
    const keptTerminalIds = new Set<string>();
    const pendingVents: BuiltTree[] = [];
    for (const entry of built) {
      if (entry.root.service === "vent" && !filter.raw.has(entry.systemId)) {
        pendingVents.push(entry);
        continue;
      }
      const kept = filter.raw.has(entry.systemId) ? entry.root : pruneTree(entry.root, filter);
      if (kept) {
        keptNonVents.push(kept);
        collectTerminalIds(kept, keptTerminalIds);
      }
    }
    const keptVents: DiagramNode[] = [];
    for (const entry of pendingVents) {
      const kept = pruneTree(entry.root, filter, keptTerminalIds);
      if (kept) keptVents.push(kept);
    }
    roots = [...keptNonVents, ...keptVents];
  } else {
    roots = built.map((b) => b.root);
  }

  // A system whose source is a fixture of another drawn system continues from it (one pass, so two systems never feed each other).
  for (const r of [...roots]) {
    if (r.role !== "source" || r.elementId === null || elements[r.elementId]?.kind !== "part") continue;
    for (let i = 0; i < roots.length; i++) {
      const host = roots[i] as DiagramNode;
      if (host === r || host.service === r.service) continue;
      // Allow domestic hot water return to attach onto a water heater that already has domestic hot water grafted.
      const allowAppend = r.service === "domestic_hot_water_return";
      const grafted = graft(host, r.elementId, r.children, allowAppend);
      if (!grafted) continue;
      roots = roots.flatMap((x, j) => (j === i ? [grafted] : x === r ? [] : [x]));
      break;
    }
  }
  // A vent tree connected to one or more fixtures already on a drawn sanitary tree integrates right onto that sanitary riser.
  const drains = drainSystemKinds();
  for (const r of [...roots]) {
    if (r.service !== "vent") continue;
    const ventTerminals = new Set<string>();
    collectTerminalIds(r, ventTerminals);
    if (ventTerminals.size === 0) continue;
    for (let i = 0; i < roots.length; i++) {
      const host = roots[i] as DiagramNode;
      if (host === r || !host.service || !drains.has(host.service) || host.service === "storm" || host.service === "condensate") continue;
      const hostTerminals = new Set<string>();
      collectTerminalIds(host, hostTerminals);
      const shared = [...ventTerminals].find((id) => hostTerminals.has(id));
      if (!shared) continue;
      const rerooted = rerootAt(r, shared);
      if (!rerooted) continue;
      const grafted = graft(host, shared, [rerooted]);
      if (!grafted) continue;
      roots = roots.flatMap((x, j) => (j === i ? [grafted] : x === r ? [] : [x]));
      break;
    }
  }

  let pipes = allPipes;
  if (filter) {
    const keptPipeIds = new Set<string>();
    for (const r of roots) collectTreePipeIds(r, keptPipeIds);
    pipes = allPipes.filter((p) => keptPipeIds.has(p.elementId));
  }
  return { roots, warnings: [], reads: [...reads].sort(), pipes };
}
