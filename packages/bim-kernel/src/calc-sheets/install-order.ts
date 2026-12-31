// SPDX-License-Identifier: Apache-2.0
import type { ServiceLink } from "../connections/types";
import type { RunSegment } from "../routing/types";
import type { BimElement, ModelState, PartInstance } from "../types";
import {
  INSTALL_SEQUENCE_MAX_STEPS,
  INSTALL_SEQUENCE_OPTION_CHARS,
  type InstallSequenceInput,
  type InstallStepInput,
} from "./install-sequence";

/**
 * Connection-based install order proposer (#2288, Later Step 1).
 *
 * Pure, trade-neutral helper that inspects explicit model relationships among
 * an assembly's members — supports, hosts, run-support hardware, cast-in
 * hardware, service links, hosted fittings, and physical run/part connections —
 * and proposes a deterministic step-by-step installation order for human review.
 *
 * Never mutates the model and never guesses where disconnected or cyclic
 * elements belong:
 * - `disconnected`: live members with no relationship to any other member.
 *   Left out of proposed steps so a person explicitly assigns them.
 * - `ambiguous`: dependency cycles or unresolvable tie groups broken
 *   deterministically by element id and surfaced in plain words for review.
 * - `missing`: member ids not found (or deleted) in the model.
 * - `reviewRequired`: always `true`.
 */

const NAME_CHARS = 80;

export interface ProposeInstallSequenceInput {
  /** The assembly's name ("RTU-1", "Pump Skid A", "Riser Stack 2"). */
  readonly assembly: string;
  /** Every element id belonging to the assembly. */
  readonly members: readonly string[];
}

export type InstallOrderEdgeReason =
  | "supports"
  | "supports_run"
  | "cast_in"
  | "hosts"
  | "mounting_plane"
  | "anchored_to"
  | "hosts_fitting"
  | "feeds_run"
  | "realizes_service"
  | "feeds"
  | "connected_upstream"
  | "connected_branch"
  | "connected_terminal";

export interface InstallOrderEdge {
  readonly from: string;
  readonly to: string;
  readonly reason: InstallOrderEdgeReason;
}

export type ProposedInstallStepRole =
  | "supports_and_hosts"
  | "primary_units"
  | "main_runs"
  | "branches_and_fittings"
  | "terminals"
  | "connected"
  | "review_cycle";

export interface ProposedInstallStep {
  /** 1-based step number. */
  readonly number: number;
  readonly title: string;
  readonly elements: readonly string[];
  readonly note: string;
  readonly role: ProposedInstallStepRole;
  /** Plain-word summary of the model relationships that placed this step here. */
  readonly reasons: readonly string[];
}

export interface InstallSequenceAmbiguity {
  readonly elementIds: readonly string[];
  readonly reason: string;
}

export interface InstallSequenceProposal {
  readonly assembly: string;
  readonly members: readonly string[];
  readonly steps: readonly ProposedInstallStep[];
  readonly edges: readonly InstallOrderEdge[];
  /** Live members with no connection, host, support, or service link to any other member. Never guessed into a step. */
  readonly disconnected: readonly string[];
  /** Dependency cycles or combined layers that need human verification. */
  readonly ambiguous: readonly InstallSequenceAmbiguity[];
  /** Member ids not present (or deleted) in the model. */
  readonly missing: readonly string[];
  /**
   * Ready-to-review `InstallSequenceInput` carrying the full `members` list and
   * proposed `steps`, or `null` when no connected steps could be proposed.
   * Any `disconnected` members remain in `members` (not guessed into steps), so
   * reading `draft` with `installSequenceOf` highlights them as `unassigned`
   * until a person assigns them.
   */
  readonly draft: InstallSequenceInput | null;
  /** Always true: a proposed order is a starter for human review, never applied automatically. */
  readonly reviewRequired: true;
}

type Elements = Readonly<Record<string, BimElement>>;

const present = (elements: Elements, id: string): BimElement | undefined => {
  const el = Object.hasOwn(elements, id) ? elements[id] : undefined;
  return el && !(el as { deleted?: boolean }).deleted ? el : undefined;
};

const idsOf = (ids: readonly string[]): string[] => [...new Set(ids.map((id) => id.trim()).filter((id) => id !== ""))];

function strings(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  for (const id of value as readonly unknown[]) if (typeof id !== "string") return false;
  return true;
}

/** Validate `ProposeInstallSequenceInput`; returns a plain-word problem or null. */
export function proposeInstallSequenceProblem(input: ProposeInstallSequenceInput): string | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return "give the assembly as an object ({ assembly, members })";
  }
  const unknown = Object.keys(input).filter((k) => k !== "assembly" && k !== "members");
  if (unknown.length > 0) return `${unknown.join(", ")} isn't an option; use assembly and members`;
  if (typeof input.assembly !== "string" || input.assembly.trim() === "") return "name the assembly (assembly)";
  if (input.assembly.trim().length > NAME_CHARS) return `the assembly's name is at most ${NAME_CHARS} characters`;
  if (!strings(input.members)) return "list the assembly's members as element ids (members)";
  const members = idsOf(input.members);
  if (members.length === 0) return "an assembly has at least one member (members is empty)";
  if (members.some((id) => id.includes(","))) return "a member id cannot contain a comma (the separator between members)";
  if (members.join(",").length > INSTALL_SEQUENCE_OPTION_CHARS) {
    return `the members list is ${members.join(",").length} characters; a block stores at most ${INSTALL_SEQUENCE_OPTION_CHARS} (split the assembly)`;
  }
  return null;
}

/** Nominal cross-section area proxy (mm^2) used only to distinguish trunks from smaller branches when flow direction is absent. */
function segmentSizeScore(seg: RunSegment): number {
  const s = seg.size;
  if (s.shape === "rect" || s.shape === "oval") return s.width * s.height;
  if (s.shape === "round") return Math.PI * (s.diameter / 2) ** 2;
  if ("nominalMm" in s) return Math.PI * (s.nominalMm / 2) ** 2;
  if ("tradeSizeMm" in s) return Math.PI * (s.tradeSizeMm / 2) ** 2;
  return 0;
}

/** Inspect a part's type definition to classify its connectors' flow directions. */
function partConnectorFlow(elements: Elements, part: PartInstance): { readonly hasOut: boolean; readonly hasIn: boolean; readonly connectorCount: number } {
  const type = present(elements, part.typeId);
  if (type?.kind !== "part_type") return { hasOut: false, hasIn: false, connectorCount: 0 };
  const conns = type.definition.connectors ?? [];
  let hasOut = false;
  let hasIn = false;
  for (const c of conns) {
    if (c.flowDirection === "out") hasOut = true;
    else if (c.flowDirection === "in") hasIn = true;
  }
  return { hasOut, hasIn, connectorCount: conns.length };
}

function edgePriority(reason: InstallOrderEdgeReason): number {
  switch (reason) {
    case "supports":
    case "supports_run":
    case "cast_in":
    case "hosts":
    case "mounting_plane":
    case "anchored_to":
      return 1;
    case "hosts_fitting":
    case "feeds_run":
    case "realizes_service":
    case "feeds":
      return 2;
    case "connected_upstream":
    case "connected_branch":
    case "connected_terminal":
      return 3;
  }
}

const ROLE_ORDER: Record<ProposedInstallStepRole, number> = {
  supports_and_hosts: 0,
  primary_units: 1,
  main_runs: 2,
  branches_and_fittings: 3,
  terminals: 4,
  connected: 5,
  review_cycle: 6,
};

const ROLE_TITLE: Record<ProposedInstallStepRole, string> = {
  supports_and_hosts: "Set supports and hosts",
  primary_units: "Set primary units",
  main_runs: "Install main runs",
  branches_and_fittings: "Install branches and fittings",
  terminals: "Mount connected devices",
  connected: "Install connected items",
  review_cycle: "Review cyclic items",
};

const ROLE_NOTE: Record<ProposedInstallStepRole, string> = {
  supports_and_hosts: "Proposed from support, host, or anchor relationships. Verify sequence before issuing.",
  primary_units: "Proposed upstream of connected runs or served elements. Verify sequence before issuing.",
  main_runs: "Proposed after supports and upstream units, ahead of branches. Verify sequence before issuing.",
  branches_and_fittings: "Proposed downstream of main runs and hosted taps. Verify sequence before issuing.",
  terminals: "Proposed at downstream or served ends of connected runs. Verify sequence before issuing.",
  connected: "Proposed from model connections. Verify sequence before issuing.",
  review_cycle: "Connections form a cycle; order was broken by element id for human review.",
};

const REASON_WORD: Record<InstallOrderEdgeReason, string> = {
  supports: "explicit support relation",
  supports_run: "run support hardware before supported run",
  cast_in: "cast-in hardware before host",
  hosts: "host element before hosted element",
  mounting_plane: "mounting plane before mounted part",
  anchored_to: "anchor target before anchored element",
  hosts_fitting: "host run before hosted tap/branch fitting",
  feeds_run: "source before realizing run",
  realizes_service: "realizing run before served element",
  feeds: "service source before served element",
  connected_upstream: "upstream unit before connected run",
  connected_branch: "upstream run/fitting before downstream branch",
  connected_terminal: "run before terminal part",
};

/**
 * Propose a deterministic, connection-based install order for an assembly.
 * Pure read: writes nothing to the model.
 */
export function proposeInstallSequence(
  model: Pick<ModelState, "elements" | "connections" | "settings">,
  raw: ProposeInstallSequenceInput,
): InstallSequenceProposal {
  const problem = proposeInstallSequenceProblem(raw);
  if (problem) throw new Error(`Propose install sequence: ${problem}.`);

  const assembly = raw.assembly.trim();
  const members = idsOf(raw.members);
  const elements = model.elements;
  const memberSet = new Set(members);

  const liveIds: string[] = [];
  const missing: string[] = [];
  for (const id of members) {
    if (present(elements, id)) liveIds.push(id);
    else missing.push(id);
  }
  const liveSet = new Set(liveIds);

  // Explicit directed precedence edges (from -> to), keyed by `${from}\0${to}` keeping highest-priority reason.
  const directed = new Map<string, InstallOrderEdge>();
  // Undirected physical adjacency among live members.
  const physicalAdj = new Map<string, Set<string>>();
  for (const id of liveIds) physicalAdj.set(id, new Set());

  const addDirected = (from: string, to: string, reason: InstallOrderEdgeReason) => {
    if (from === to || !liveSet.has(from) || !liveSet.has(to)) return;
    const key = `${from}\0${to}`;
    const existing = directed.get(key);
    if (!existing || edgePriority(reason) < edgePriority(existing.reason)) {
      directed.set(key, { from, to, reason });
    }
  };

  const addPhysical = (a: string, b: string) => {
    if (a === b || !liveSet.has(a) || !liveSet.has(b)) return;
    physicalAdj.get(a)?.add(b);
    physicalAdj.get(b)?.add(a);
  };

  // 1. Extract explicit directed relations and physical links from every live member.
  for (const id of liveIds) {
    const el = present(elements, id);
    if (!el) continue;

    // Explicit `supports: readonly ElementId[]` (e.g. footing/pad/frame supporting another element).
    const supports = (el as { readonly supports?: readonly string[] }).supports;
    if (Array.isArray(supports)) {
      for (const targetId of supports) {
        if (typeof targetId === "string") addDirected(id, targetId, "supports");
      }
    }

    // Explicit `hostId` (openings or hosted elements).
    const hostId = (el as { readonly hostId?: unknown }).hostId;
    if (typeof hostId === "string") addDirected(hostId, id, "hosts");

    // Placement anchor (`anchor.targetId`).
    const anchor = (el as { readonly anchor?: { readonly targetId?: unknown } }).anchor;
    if (anchor && typeof anchor === "object" && typeof anchor.targetId === "string") {
      addDirected(anchor.targetId, id, "anchored_to");
    }

    if (el.kind === "part") {
      if (el.supportedRunId) addDirected(id, el.supportedRunId, "supports_run");
      if (el.castInId) addDirected(id, el.castInId, "cast_in");
      if (el.planeId) addDirected(el.planeId, id, "mounting_plane");
      if (el.host && "elementId" in el.host && typeof el.host.elementId === "string") {
        addDirected(el.host.elementId, id, "hosts");
      }
      if (el.links) {
        for (const ref of Object.values(el.links)) {
          if (ref?.elementId) addPhysical(id, ref.elementId);
        }
      }
    } else if (el.kind === "run_segment") {
      if (el.links.start?.elementId) addPhysical(id, el.links.start.elementId);
      if (el.links.end?.elementId) addPhysical(id, el.links.end.elementId);
      for (const bId of el.branches) {
        addDirected(id, bId, "hosts_fitting");
        addPhysical(id, bId);
      }
    } else if (el.kind === "run_fitting") {
      if (el.host?.segmentId) {
        addDirected(el.host.segmentId, id, "hosts_fitting");
        addPhysical(el.host.segmentId, id);
      }
      for (const port of el.ports) {
        if (port.link?.elementId) addPhysical(id, port.link.elementId);
      }
    }
  }

  // 2. Model-level `connections` between live members.
  for (const conn of model.connections ?? []) {
    if (liveSet.has(conn.a.elementId) && liveSet.has(conn.b.elementId)) {
      addPhysical(conn.a.elementId, conn.b.elementId);
    }
  }

  // 3. ServiceLink elements connecting live members (source -> realizedBy -> members).
  for (const el of Object.values(elements)) {
    if (el.kind !== "service_link" || (el as { deleted?: boolean }).deleted) continue;
    const link = el as ServiceLink;
    const sourceId = link.source.elementId;
    const realized = (link.realizedBy ?? []).filter((rid) => liveSet.has(rid));
    const served = link.members.map((m) => m.elementId).filter((mid) => liveSet.has(mid));
    if (realized.length > 0) {
      for (const rid of realized) {
        if (liveSet.has(sourceId)) addDirected(sourceId, rid, "feeds_run");
        for (const mid of served) addDirected(rid, mid, "realizes_service");
      }
    } else if (liveSet.has(sourceId)) {
      for (const mid of served) addDirected(sourceId, mid, "feeds");
    }
  }

  // 4. Identify connected vs disconnected live members.
  const touched = new Set<string>();
  for (const edge of directed.values()) {
    touched.add(edge.from);
    touched.add(edge.to);
  }
  for (const [id, neighbors] of physicalAdj.entries()) {
    if (neighbors.size > 0) touched.add(id);
  }

  const disconnected = liveIds.filter((id) => !touched.has(id)).sort((a, b) => a.localeCompare(b));
  const connectedIds = liveIds.filter((id) => touched.has(id)).sort((a, b) => a.localeCompare(b));

  if (connectedIds.length === 0) {
    return {
      assembly,
      members,
      steps: [],
      edges: [],
      disconnected,
      ambiguous: [],
      missing,
      draft: null,
      reviewRequired: true,
    };
  }

  // 5. Orient undirected physical edges inside each connected component of physicalAdj.
  //    Pick deterministic roots:
  //    (a) parts that are upstream units (have "out" flow connector, >1 physical neighbors, or are not solely "in" terminals)
  //    (b) otherwise, largest-size run_segments (trunks before branches), then lowest id.
  const visitedComp = new Set<string>();
  const isTerminalPart = new Set<string>();
  const isUpstreamPart = new Set<string>();
  const isBranchRun = new Set<string>();

  for (const startId of connectedIds) {
    if (visitedComp.has(startId)) continue;
    if ((physicalAdj.get(startId)?.size ?? 0) === 0) continue;

    // Collect physical component
    const comp: string[] = [];
    const stack = [startId];
    visitedComp.add(startId);
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur === undefined) continue;
      comp.push(cur);
      for (const n of [...(physicalAdj.get(cur) ?? [])].sort((a, b) => a.localeCompare(b))) {
        if (!visitedComp.has(n)) {
          visitedComp.add(n);
          stack.push(n);
        }
      }
    }
    comp.sort((a, b) => a.localeCompare(b));

    const partsInComp = comp.filter((id) => present(elements, id)?.kind === "part");
    const runsInComp = comp.filter((id) => present(elements, id)?.kind === "run_segment");

    const roots: string[] = [];
    for (const pid of partsInComp) {
      const part = present(elements, pid) as PartInstance;
      const deg = physicalAdj.get(pid)?.size ?? 0;
      const flow = partConnectorFlow(elements, part);
      const hasOtherSource = partsInComp.some((other) => other !== pid && (partConnectorFlow(elements, present(elements, other) as PartInstance).hasOut || (physicalAdj.get(other)?.size ?? 0) > 1));
      const isLeafInOnly = deg === 1 && flow.hasIn && !flow.hasOut && (hasOtherSource || runsInComp.length > 0);
      if (isLeafInOnly) {
        isTerminalPart.add(pid);
      } else {
        isUpstreamPart.add(pid);
        roots.push(pid);
      }
    }

    if (roots.length === 0 && runsInComp.length > 0) {
      // Pick the largest-size run segment(s) that are not downstream of a hosted fitting.
      const hostedDownstream = new Set<string>();
      for (const id of comp) {
        const el = present(elements, id);
        if (el?.kind === "run_fitting" && el.host) {
          for (const p of el.ports) {
            if (p.link?.elementId && p.link.elementId !== el.host.segmentId && liveSet.has(p.link.elementId)) {
              hostedDownstream.add(p.link.elementId);
            }
          }
        }
      }
      const candidates = runsInComp.filter((id) => !hostedDownstream.has(id));
      const pool = candidates.length > 0 ? candidates : runsInComp;
      let maxScore = -1;
      for (const id of pool) {
        const score = segmentSizeScore(present(elements, id) as RunSegment);
        if (score > maxScore) maxScore = score;
      }
      const best = pool.filter((id) => segmentSizeScore(present(elements, id) as RunSegment) === maxScore).sort((a, b) => a.localeCompare(b));
      if (best[0]) roots.push(best[0]);
    }
    if (roots.length === 0 && comp[0]) roots.push(comp[0]);

    // BFS outward from roots, respecting any already-directed reverse edges.
    const dist = new Map<string, number>();
    const queue: string[] = [];
    for (const r of roots.sort((a, b) => a.localeCompare(b))) {
      dist.set(r, 0);
      queue.push(r);
    }
    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === undefined) continue;
      const d = dist.get(cur) ?? 0;
      const curEl = present(elements, cur);
      const neighbors = [...(physicalAdj.get(cur) ?? [])].sort((a, b) => a.localeCompare(b));
      for (const nxt of neighbors) {
        // Never add a physical edge contradicting an explicit support/host/service edge.
        if (directed.has(`${nxt}\0${cur}`)) continue;
        const nxtEl = present(elements, nxt);
        if (!dist.has(nxt)) {
          dist.set(nxt, d + 1);
          queue.push(nxt);
        }
        const nd = dist.get(nxt) ?? d + 1;
        if (nd > d) {
          if (curEl?.kind === "part" && isUpstreamPart.has(cur)) {
            addDirected(cur, nxt, "connected_upstream");
          } else if (nxtEl?.kind === "part" && isTerminalPart.has(nxt)) {
            addDirected(cur, nxt, "connected_terminal");
          } else {
            // Mark branch runs downstream of a hosted fitting.
            if (curEl?.kind === "run_fitting" && curEl.host && nxtEl?.kind === "run_segment" && nxt !== curEl.host.segmentId) {
              isBranchRun.add(nxt);
            } else if (isBranchRun.has(cur) && (nxtEl?.kind === "run_segment" || nxtEl?.kind === "run_fitting")) {
              isBranchRun.add(nxt);
            }
            addDirected(cur, nxt, "connected_branch");
          }
        }
      }
    }
  }

  // Propagate branch marking through directed edges downstream of any hosted fitting.
  let branchChanged = true;
  while (branchChanged) {
    branchChanged = false;
    for (const e of directed.values()) {
      const fromEl = present(elements, e.from);
      const toEl = present(elements, e.to);
      if (!toEl || (toEl.kind !== "run_segment" && toEl.kind !== "run_fitting")) continue;
      const fromIsHostedFitting = fromEl?.kind === "run_fitting" && fromEl.host !== undefined;
      if ((fromIsHostedFitting || isBranchRun.has(e.from)) && !isBranchRun.has(e.to)) {
        isBranchRun.add(e.to);
        branchChanged = true;
      }
    }
  }

  // 6. Deterministic Kahn topological sort + explicit cycle detection.
  const outEdges = new Map<string, InstallOrderEdge[]>();
  const inDegree = new Map<string, number>();
  for (const id of connectedIds) {
    outEdges.set(id, []);
    inDegree.set(id, 0);
  }
  const allEdges = [...directed.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  for (const e of allEdges) {
    outEdges.get(e.from)?.push(e);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const layerOf = new Map<string, number>();
  const ready = connectedIds.filter((id) => (inDegree.get(id) ?? 0) === 0).sort((a, b) => a.localeCompare(b));
  for (const id of ready) layerOf.set(id, 0);

  const ordered: string[] = [];
  while (ready.length > 0) {
    const cur = ready.shift();
    if (cur === undefined) continue;
    ordered.push(cur);
    const curLayer = layerOf.get(cur) ?? 0;
    for (const e of outEdges.get(cur) ?? []) {
      const nextDeg = (inDegree.get(e.to) ?? 1) - 1;
      inDegree.set(e.to, nextDeg);
      const prevLayer = layerOf.get(e.to) ?? 0;
      layerOf.set(e.to, Math.max(prevLayer, curLayer + 1));
      if (nextDeg === 0) {
        ready.push(e.to);
        ready.sort((a, b) => a.localeCompare(b));
      }
    }
  }

  const ambiguous: InstallSequenceAmbiguity[] = [];
  const cyclicIds = connectedIds.filter((id) => !ordered.includes(id)).sort((a, b) => a.localeCompare(b));
  if (cyclicIds.length > 0) {
    ambiguous.push({
      elementIds: cyclicIds,
      reason: `Dependency cycle among ${cyclicIds.join(", ")}; ordered deterministically by element id for human review.`,
    });
  }

  // 7. Classify each acyclic element into a trade-neutral semantic role.
  const hasSupportOrHostOut = new Set<string>();
  const isServedLeaf = new Set<string>();
  for (const e of allEdges) {
    if (e.reason === "supports" || e.reason === "supports_run" || e.reason === "cast_in" || e.reason === "hosts" || e.reason === "mounting_plane" || e.reason === "anchored_to") {
      hasSupportOrHostOut.add(e.from);
    }
    if (e.reason === "feeds" || e.reason === "realizes_service") {
      if ((outEdges.get(e.to)?.length ?? 0) === 0) isServedLeaf.add(e.to);
    }
  }

  const roleOf = (id: string): ProposedInstallStepRole => {
    const el = present(elements, id);
    if (!el) return "connected";
    if (hasSupportOrHostOut.has(id)) return "supports_and_hosts";
    if (isTerminalPart.has(id) || isServedLeaf.has(id)) return "terminals";
    if (el.kind === "part") {
      if (isUpstreamPart.has(id) || (outEdges.get(id)?.length ?? 0) > 0) return "primary_units";
      return "terminals";
    }
    if (el.kind === "run_segment") {
      return isBranchRun.has(id) ? "branches_and_fittings" : "main_runs";
    }
    if (el.kind === "run_fitting") {
      return el.host || isBranchRun.has(id) ? "branches_and_fittings" : "main_runs";
    }
    if ((outEdges.get(id)?.length ?? 0) === 0 && (inDegree.get(id) ?? 0) === 0) return "connected";
    return "terminals";
  };

  // 8. Group acyclic elements into human-scale steps respecting topological precedence:
  //    Every predecessor `u` of `v` must sit in a strictly earlier step when their roles differ,
  //    or in the same/earlier step when they are chained pieces of the same role (e.g. a main run
  //    and its inline elbow go together in "Install main runs", while supports -> mains -> branches -> terminals
  //    stay in distinct sequential steps!).
  const stepIndexOf = new Map<string, number>();
  // Compute role-stage index: step advances whenever an edge crosses from a different role or explicit support/host/feeds boundary.
  const incomingEdges = new Map<string, InstallOrderEdge[]>();
  for (const id of connectedIds) incomingEdges.set(id, []);
  for (const e of allEdges) incomingEdges.get(e.to)?.push(e);

  const stageKeyOf = new Map<string, { readonly stage: number; readonly role: ProposedInstallStepRole }>();
  for (const id of ordered) {
    const role = roleOf(id);
    let stage = 0;
    for (const e of incomingEdges.get(id) ?? []) {
      const pred = stageKeyOf.get(e.from);
      if (!pred) continue;
      const forceNext =
        pred.role !== role
        || e.reason === "supports"
        || e.reason === "supports_run"
        || e.reason === "cast_in"
        || e.reason === "hosts"
        || e.reason === "mounting_plane"
        || e.reason === "anchored_to"
        || e.reason === "feeds"
        || e.reason === "feeds_run"
        || e.reason === "realizes_service";
      stage = Math.max(stage, forceNext ? pred.stage + 1 : pred.stage);
    }
    stageKeyOf.set(id, { stage, role });
  }

  // Bucket ordered elements by (stage, ROLE_ORDER[role]) deterministically.
  interface RawBucket {
    readonly stage: number;
    readonly role: ProposedInstallStepRole;
    readonly elements: string[];
    readonly reasons: Set<string>;
  }
  const bucketMap = new Map<string, RawBucket>();
  for (const id of ordered) {
    const info = stageKeyOf.get(id);
    if (!info) continue;
    const key = `${info.stage}:${info.role}`;
    let b = bucketMap.get(key);
    if (!b) {
      b = { stage: info.stage, role: info.role, elements: [], reasons: new Set() };
      bucketMap.set(key, b);
    }
    b.elements.push(id);
    for (const e of incomingEdges.get(id) ?? []) b.reasons.add(REASON_WORD[e.reason]);
    for (const e of outEdges.get(id) ?? []) b.reasons.add(REASON_WORD[e.reason]);
  }

  const sortedBuckets = [...bucketMap.values()].sort(
    (a, b) => a.stage - b.stage || ROLE_ORDER[a.role] - ROLE_ORDER[b.role],
  );
  for (const b of sortedBuckets) b.elements.sort((a, bId) => a.localeCompare(bId));

  if (cyclicIds.length > 0) {
    sortedBuckets.push({
      stage: (sortedBuckets[sortedBuckets.length - 1]?.stage ?? 0) + 1,
      role: "review_cycle",
      elements: cyclicIds,
      reasons: new Set(["cyclic connections; review order"]),
    });
  }

  // Enforce INSTALL_SEQUENCE_MAX_STEPS (8) by combining trailing buckets if needed and noting the merge.
  const finalBuckets: RawBucket[] = [];
  if (sortedBuckets.length <= INSTALL_SEQUENCE_MAX_STEPS) {
    finalBuckets.push(...sortedBuckets);
  } else {
    finalBuckets.push(...sortedBuckets.slice(0, INSTALL_SEQUENCE_MAX_STEPS - 1));
    const tail = sortedBuckets.slice(INSTALL_SEQUENCE_MAX_STEPS - 1);
    const mergedElements = tail.flatMap((b) => b.elements);
    const mergedReasons = new Set<string>();
    for (const b of tail) for (const r of b.reasons) mergedReasons.add(r);
    const firstTail = tail[0];
    if (firstTail) {
      finalBuckets.push({
        stage: firstTail.stage,
        role: firstTail.role,
        elements: mergedElements,
        reasons: mergedReasons,
      });
    }
    ambiguous.push({
      elementIds: mergedElements,
      reason: `Sequence had ${sortedBuckets.length} dependency stages; stages ${INSTALL_SEQUENCE_MAX_STEPS}–${sortedBuckets.length} were combined to fit the ${INSTALL_SEQUENCE_MAX_STEPS}-step sheet limit.`,
    });
  }

  // Disambiguate repeated titles when the same role appears in multiple stages (e.g. "Set supports and hosts (stage 2)").
  const roleTotals = new Map<ProposedInstallStepRole, number>();
  for (const b of finalBuckets) roleTotals.set(b.role, (roleTotals.get(b.role) ?? 0) + 1);
  const roleSeen = new Map<ProposedInstallStepRole, number>();

  const steps: ProposedInstallStep[] = finalBuckets.map((b, idx) => {
    const count = (roleSeen.get(b.role) ?? 0) + 1;
    roleSeen.set(b.role, count);
    const baseTitle = ROLE_TITLE[b.role];
    const title = (roleTotals.get(b.role) ?? 1) > 1 ? `${baseTitle} (${count})` : baseTitle;
    for (const id of b.elements) stepIndexOf.set(id, idx + 1);
    return {
      number: idx + 1,
      title,
      elements: b.elements,
      note: ROLE_NOTE[b.role],
      role: b.role,
      reasons: [...b.reasons].sort((a, c) => a.localeCompare(c)),
    };
  });

  const draftSteps: InstallStepInput[] = steps.map((s) => ({
    title: s.title,
    elements: s.elements,
    note: s.note,
  }));

  // Guard memberSet usage (all members preserved verbatim in draft so disconnected items surface as unassigned).
  const draft: InstallSequenceInput | null = draftSteps.length > 0 && memberSet.size > 0
    ? { assembly, members, steps: draftSteps }
    : null;

  return {
    assembly,
    members,
    steps,
    edges: allEdges,
    disconnected,
    ambiguous,
    missing,
    draft,
    reviewRequired: true,
  };
}
