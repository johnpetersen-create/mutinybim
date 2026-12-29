import type { TrackedReader } from "../model";
import { asElementId, type BimElement, type ElementId } from "../types";
import { linksOf, portInfo, withLink } from "./geometry";
import { systemRules, fittingLabel } from "./rules";
import { chooseFitting } from "./follow-core";
import { findOrphanedFittingsAfterDelete, isBranchTakeoff } from "./topology";
import { isDoubleBranch, withoutBranch } from "./hosted-double";
import type { PortRef, RunFitting } from "./types";
import { runEndIsOpen } from "../connections/open-ends";

/** The words a delete or a batch uses for run ends it leaves open. */
export function leftOpenWords(open: number): string {
  return `${open} run ${open === 1 ? "end is" : "ends are"} left open`;
}

/** Of `ends`, the ones still open in `elements`, as `checks.openEnds` counts them, each once. */
export function stillOpen(elements: Readonly<Record<string, BimElement>>, ends: readonly PortRef[]): PortRef[] {
  const seen = new Set<string>();
  const out: PortRef[] = [];
  for (const ref of ends) {
    const key = `${ref.elementId}\u0000${ref.port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (runEndIsOpen(elements, ref)) out.push(ref);
  }
  return out;
}

/** A link that a delete cuts: `keep` is the port on the element that stays. */
export interface RunCut {
  readonly keep: PortRef;
  readonly gone: PortRef;
}

export interface RunDeletePlan {
  readonly cuts: readonly RunCut[];
  /** Branch fittings removed from a trunk that stays: the trunk is continuous, so it stays whole. */
  readonly trims: ReadonlyArray<{ readonly hostId: ElementId; readonly branchId: ElementId }>;
}

/** What else a deleted run element or system holds up: a trunk's branches, a system's or level's runs. */
export function runDependents(el: BimElement | undefined): readonly ElementId[] {
  return el?.kind === "run_segment" ? el.branches : [];
}

/** Run elements that belong to any of these systems or levels (one pass over the model; only deleting a system or level needs it). */
export function runsReferencing(ids: ReadonlySet<string>, all: readonly BimElement[]): ElementId[] {
  const out: ElementId[] = [];
  for (const el of all) {
    if ((el.kind === "run_segment" || el.kind === "run_fitting") && (ids.has(el.systemId) || ids.has(el.levelId))) out.push(el.id);
  }
  return out;
}

/** Links from the deleted set to what stays, and branches leaving a trunk that stays. */
export function planRunDelete(reader: TrackedReader, removed: ReadonlySet<ElementId>): RunDeletePlan {
  const model = reader.model;
  const cuts: RunCut[] = [];
  const trims: Array<{ hostId: ElementId; branchId: ElementId }> = [];
  for (const id of removed) {
    const el = model.elements[id];
    if (!el) continue;
    for (const [port, link] of linksOf(el)) {
      if (removed.has(link.elementId)) continue;
      const kept = reader.get(link.elementId);
      cuts.push({ keep: link, gone: { elementId: id, port } });
      // A double fitting that loses one branch halves back to a single one (`applyRunDelete`): its host and its other branch are part of that edit.
      if (kept?.kind === "run_fitting" && kept.host && isDoubleBranch(kept)) {
        reader.get(kept.host.segmentId);
        for (const p of kept.ports) if (p.link && p.id !== link.port) reader.get(p.link.elementId);
      }
    }
    if (el.kind === "run_fitting" && el.host && !removed.has(el.host.segmentId)) {
      reader.get(el.host.segmentId);
      trims.push({ hostId: el.host.segmentId, branchId: el.id });
    }
  }
  return { cuts, trims };
}

/** A takeoff (not a valve or another item in line) hosted on a run that isn't going. */
function staysOnTrunk(el: BimElement | undefined, reader: TrackedReader, removed: ReadonlySet<string>): boolean {
  if (el?.kind !== "run_fitting" || !el.host || !isBranchTakeoff(el)) return false;
  const host = reader.get(el.host.segmentId);
  return host?.kind === "run_segment" && !removed.has(host.id);
}

/**
 * Expand `removed` with any surviving `run_fitting`s that the planned cuts would
 * strand with zero live connections to any surviving `run_segment`, `part`, or
 * `load_point` (0-link floating elbows/transitions/caps, dead trunk-hosted branch
 * tees/wyes/taps, and fitting-only islands). Every pruned fitting is recorded on
 * `reader` so conflict detection and undo track it cleanly. With
 * `keepTakeoffs`, a takeoff on a run that stays is not pruned.
 */
export function expandOrphanedFittings(
  reader: TrackedReader,
  removed: Set<ElementId>,
  cuts: readonly RunCut[],
  keepTakeoffs = false,
): ElementId[] {
  if (cuts.length === 0) return [];
  const cutNeighbors = cuts.map((c) => c.keep.elementId);
  const { elements } = reader.model;
  const orphaned = findOrphanedFittingsAfterDelete(elements, removed, cutNeighbors);
  const pruned = keepTakeoffs ? orphaned.filter((id) => !staysOnTrunk(elements[id], reader, removed)) : orphaned;
  for (const id of pruned) {
    reader.get(id);
    removed.add(id);
  }
  return pruned;
}

/**
 * Apply the cuts and trims to a working copy. With `cap`, each run end left
 * open gets a cap (parts are never capped: their connector is just free).
 * Returns the elements changed and created, and what happened, in words.
 */
export function applyRunDelete(working: Record<string, BimElement>, plan: RunDeletePlan, cap: boolean, keepTakeoffs = false): { touched: ElementId[]; summary: string[]; leftOpen: PortRef[] } {
  const touched: ElementId[] = [];
  let capped = 0;
  const maybeOpen: PortRef[] = [];
  let freed = 0;
  for (const cut of plan.cuts) {
    const keep = working[cut.keep.elementId];
    if (!keep) continue;
    // Back-to-back branches on one double fitting: taking one off leaves the single fitting the other still needs (#1176).
    if (!keepTakeoffs && keep.kind === "run_fitting" && keep.host && isDoubleBranch(keep)) {
      const host = working[keep.host.segmentId];
      const halved = host?.kind === "run_segment" ? withoutBranch(host, keep, cut.keep.port) : null;
      if (halved) {
        working[keep.id] = halved.fitting;
        touched.push(keep.id);
        const still = halved.fitting.ports[0]?.link;
        const other = still ? working[still.elementId] : undefined;
        if (halved.renamed && still && other) {
          const relinked = withLink(other, still.port, { elementId: keep.id, port: halved.renamed.to });
          if (relinked) {
            working[relinked.id] = relinked;
            touched.push(relinked.id);
          }
        }
        continue;
      }
    }
    const freedEnd = withLink(keep, cut.keep.port, null);
    if (!freedEnd) continue;
    const next = keepTakeoffs && freedEnd.kind === "run_fitting" && isBranchTakeoff(freedEnd) ? { ...freedEnd, branchKept: true as const } : freedEnd;
    working[next.id] = next;
    touched.push(next.id);
    if (next.kind === "part") {
      freed += 1;
      continue;
    }
    if (!cap || (next.kind !== "run_segment" && next.kind !== "run_fitting")) {
      maybeOpen.push(cut.keep);
      continue;
    }
    const at = portInfo(working, cut.keep);
    const system = working[next.systemId];
    if (!at || !at.size || system?.kind !== "mep_system") {
      maybeOpen.push(cut.keep);
      continue;
    }
    let capId = asElementId(`${next.id}-cap-${cut.keep.port}`);
    for (let n = 2; working[capId]; n++) capId = asElementId(`${next.id}-cap-${cut.keep.port}-${n}`);
    const capEl: RunFitting = {
      id: capId,
      kind: "run_fitting",
      version: 0,
      authoredRev: {},
      ...(next.partition ? { partition: next.partition } : {}),
      fittingType: "cap",
      label: fittingLabel("cap", systemRules(system.systemKind), null),
      domain: next.domain,
      systemId: next.systemId,
      levelId: next.levelId,
      position: at.position,
      ports: [{ id: "a", position: at.position, direction: { x: -at.direction.x, y: -at.direction.y, z: -at.direction.z }, size: at.size, link: cut.keep }],
      // The system's cap fitting, as routes.capEnd and trim_extend_runs place it, so it has a body.
      ...chooseFitting(system, "cap", next.domain, [at.size], undefined, undefined).fields,
    };
    working[capId] = capEl;
    const linked = withLink(next, cut.keep.port, { elementId: capId, port: "a" });
    if (linked) working[linked.id] = linked;
    touched.push(capId);
    capped += 1;
  }
  for (const t of plan.trims) {
    const host = working[t.hostId];
    if (host?.kind !== "run_segment") continue;
    working[host.id] = { ...host, branches: host.branches.filter((b) => b !== t.branchId) };
    touched.push(host.id);
  }
  // Counted the way `checks.openEnds` counts: an end on a load point, or on a fitting left orphaned, isn't an open run end.
  const open = stillOpen(working, maybeOpen);
  const summary: string[] = [];
  if (plan.trims.length > 0) summary.push(`${plan.trims.length === 1 ? "The trunk stays" : "The trunks stay"} whole where ${plan.trims.length === 1 ? "the branch was" : "branches were"} taken off`);
  if (capped > 0) summary.push(`${capped} open ${capped === 1 ? "end was" : "ends were"} capped`);
  if (open.length > 0) summary.push(leftOpenWords(open.length));
  if (freed > 0) summary.push(`${freed} part ${freed === 1 ? "connector is" : "connectors are"} free again`);
  return { touched: [...new Set(touched)], summary, leftOpen: open };
}
