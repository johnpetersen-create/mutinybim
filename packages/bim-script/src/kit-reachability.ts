import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { ScriptRunError } from "./context";

/**
 * Which runs reach equipment: a walk over parts, run fittings and run
 * segments that follows every link both ways. A part joins its runs through
 * `part.links`, or through a fitting whose port names it
 * (`run_fitting.ports[i].link = { elementId: <part id>, port }`) while another
 * port of the same fitting names the segment; a segment names its ends
 * (`run_segment.links.start / end`) and the fittings it hosts
 * (`run_segment.branches`, `run_fitting.host`). A link written on one side
 * only still joins the two, so a run connected through fitting ports is never
 * reported as an orphan. Reads only what the script's slice holds: list
 * `part`, `run_segment` and `run_fitting` in `reads.kinds`.
 */

export interface ReachableFromOptions {
  /** Ids (parts, segments, fittings) the walk starts from. */
  readonly seeds: readonly string[];
  /** A system id or name: only that system's segments and fittings are walked (parts still join them). */
  readonly system?: string;
}

export interface RunReachability {
  /** The system walked, by id; null for every system. */
  readonly system: string | null;
  /** The seeds the walk started from that the slice holds, sorted. */
  readonly seeds: readonly string[];
  /** Every part, segment and fitting reached from a seed, sorted. */
  readonly reachable: readonly string[];
  /** Segments and fittings (of the system, when one is given) no seed reaches, sorted. */
  readonly unreachable: readonly string[];
}

export interface OrphanRunsOptions {
  /** A system id or name: only that system's runs are checked. */
  readonly system?: string;
  /** Where the walk starts. Absent: every part joined to a run of the system (directly or through a fitting port). */
  readonly seeds?: readonly string[];
}

export interface OrphanRunsReport {
  readonly system: string | null;
  /** The parts (or given seeds) the walk started from, sorted. */
  readonly seeds: readonly string[];
  /** Segments and fittings that reach no seed, sorted. */
  readonly orphans: readonly string[];
  /** The orphans that are segments. */
  readonly segments: readonly string[];
  /** The orphans that are fittings. */
  readonly fittings: readonly string[];
}

type Elements = Readonly<Record<string, BimElement>>;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The ids an element names: its links, the fittings it hosts, its host. */
function namedBy(el: BimElement): string[] {
  switch (el.kind) {
    case "run_segment": {
      const out: string[] = [];
      if (el.links.start) out.push(el.links.start.elementId);
      if (el.links.end) out.push(el.links.end.elementId);
      out.push(...el.branches);
      return out;
    }
    case "run_fitting": {
      const out = el.ports.flatMap((p) => (p.link ? [p.link.elementId] : []));
      if (el.host) out.push(el.host.segmentId);
      return out;
    }
    case "part":
      return Object.values(el.links ?? {}).map((l) => l.elementId);
    default:
      return [];
  }
}

const isRun = (el: BimElement | undefined): el is Extract<BimElement, { kind: "run_segment" | "run_fitting" }> => el?.kind === "run_segment" || el?.kind === "run_fitting";

/** The system a reference names, by id, else by name (any case); refuses one the slice doesn't hold. */
function systemIdOf(elements: Elements, ref: string | undefined, helper: string): string | null {
  if (ref === undefined) return null;
  const byId = elements[ref];
  if (byId?.kind === "mep_system") return byId.id;
  const want = ref.trim().toLowerCase();
  for (const el of Object.values(elements)) if (el.kind === "mep_system" && el.name.trim().toLowerCase() === want) return el.id;
  throw new ScriptRunError(`${helper}: no system "${ref}" in what this script reads. Pass a system id or name, and add "mep_system" to reads.kinds.`);
}

interface Graph {
  readonly adjacent: ReadonlyMap<string, ReadonlySet<string>>;
  /** The segments and fittings in scope (of the system, when one is given). */
  readonly runs: readonly string[];
}

function graphOf(elements: Elements, systemId: string | null): Graph {
  const inScope = (el: BimElement | undefined): boolean => el !== undefined && (el.kind === "part" || (isRun(el) && (systemId === null || el.systemId === systemId)));
  const adjacent = new Map<string, Set<string>>();
  const join = (a: string, b: string) => {
    if (a === b) return;
    let s = adjacent.get(a);
    if (!s) adjacent.set(a, (s = new Set()));
    s.add(b);
    let t = adjacent.get(b);
    if (!t) adjacent.set(b, (t = new Set()));
    t.add(a);
  };
  const runs: string[] = [];
  for (const el of Object.values(elements)) {
    if (!inScope(el)) continue;
    if (isRun(el)) runs.push(el.id);
    for (const other of namedBy(el)) {
      const there = elements[other];
      // Parts never join two runs of another system into this one: both sides must be in scope.
      if (inScope(there)) join(el.id, other);
    }
  }
  return { adjacent, runs: runs.sort(cmp) };
}

function walk(graph: Graph, seeds: readonly string[]): Set<string> {
  const seen = new Set<string>(seeds);
  const stack = [...seeds];
  while (stack.length > 0) {
    const n = stack.pop() as string;
    for (const m of graph.adjacent.get(n) ?? []) {
      if (seen.has(m)) continue;
      seen.add(m);
      stack.push(m);
    }
  }
  return seen;
}

/** Everything the seeds reach, and the runs they don't. */
export function runReachability(model: ModelState, options: ReachableFromOptions, helper = "routes.reachableFrom"): RunReachability {
  const elements = model.elements;
  const system = systemIdOf(elements, options.system, helper);
  const graph = graphOf(elements, system);
  const seeds = [...new Set(options.seeds)].filter((id) => elements[id] !== undefined).sort(cmp);
  const reached = walk(graph, seeds);
  return {
    system,
    seeds,
    reachable: [...reached].sort(cmp),
    unreachable: graph.runs.filter((id) => !reached.has(id)),
  };
}

/** Segments and fittings that reach no equipment: by default, no part joined to a run of the system. */
export function orphanRuns(model: ModelState, options: OrphanRunsOptions = {}): OrphanRunsReport {
  const elements = model.elements;
  const helper = "checks.orphanRuns";
  const system = systemIdOf(elements, options.system, helper);
  const graph = graphOf(elements, system);
  const seeds = options.seeds ? options.seeds : [...graph.adjacent.keys()].filter((id) => elements[id]?.kind === "part" && [...(graph.adjacent.get(id) ?? [])].some((m) => isRun(elements[m])));
  const result = runReachability(model, { seeds, ...(options.system !== undefined ? { system: options.system } : {}) }, helper);
  return {
    system: result.system,
    seeds: result.seeds,
    orphans: result.unreachable,
    segments: result.unreachable.filter((id) => elements[id]?.kind === "run_segment"),
    fittings: result.unreachable.filter((id) => elements[id]?.kind === "run_fitting"),
  };
}
