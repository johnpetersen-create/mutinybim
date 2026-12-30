// SPDX-License-Identifier: Apache-2.0
import {
  SERVICES_REGISTRY_FEATURE,
  elementsOfKind,
  isLiveElement,
  runNeighbours,
  runNodeElementId,
  type BimElement,
  type MepSystem,
  type ModelState,
  type RunFitting,
  type RunSegment,
  type ServiceLineCodeDef,
  type ServiceRow,
} from "@permitzip/bim-kernel";
import {
  ALL_FIRE_SPRINKLER_SERVICES,
  FIRE_SPRINKLER_PARAM,
  FIRE_SPRINKLER_SERVICE,
  SPRINKLER_PIPE_ROLES,
  type FireSprinklerServiceId,
  type SprinklerPipeRole,
} from "./ids";
import { sprinklerSpatialIndexOf } from "./spaces";
import type { SprinklerHeadData } from "./heads";
import { defaultHazenWilliamsC, MIN_BRANCH_PIPE_MM, pipeScheduleMaxHeads } from "./nfpa13";

const dist = (predefinedType: string, objectType?: string) => ({
  system: "IfcDistributionSystem" as const,
  predefinedType,
  ...(objectType ? { objectType } : {}),
});

/**
 * Additional fire sprinkler services registered by this add-on on `SERVICE_POINT`.
 * First-party `fire_protection` already registers `fire_protection_wet` (FP) and `fire_protection_dry` (FPD).
 */
export const FIRE_SPRINKLER_SERVICES: readonly ServiceRow[] = [
  {
    id: FIRE_SPRINKLER_SERVICE.preaction,
    label: "Fire protection, pre-action",
    discipline: "fire_protection",
    medium: "liquid",
    regime: "pressure",
    connector: "pipe",
    quantities: ["load.gpm_fixed"],
    asSystem: true,
    asLoad: false,
    ifc: dist("FIREPROTECTION", "PREACTION"),
    graphics: { colour: "#d97706", pattern: "dash_dot" },
    feature: SERVICES_REGISTRY_FEATURE,
    flowUnit: "GPM",
  },
  {
    id: FIRE_SPRINKLER_SERVICE.deluge,
    label: "Fire protection, deluge",
    discipline: "fire_protection",
    medium: "liquid",
    regime: "pressure",
    connector: "pipe",
    quantities: ["load.gpm_fixed"],
    asSystem: true,
    asLoad: false,
    ifc: dist("FIREPROTECTION", "DELUGE"),
    graphics: { colour: "#9333ea", pattern: "dotted" },
    feature: SERVICES_REGISTRY_FEATURE,
    flowUnit: "GPM",
  },
];

export const FIRE_SPRINKLER_SERVICE_LINE_CODES: readonly ServiceLineCodeDef[] = [
  {
    id: "fire_sprinkler.preaction_code",
    serviceId: FIRE_SPRINKLER_SERVICE.preaction,
    lineCode: "FPP",
  },
  {
    id: "fire_sprinkler.deluge_code",
    serviceId: FIRE_SPRINKLER_SERVICE.deluge,
    lineCode: "FPX",
  },
];

export function isFireSprinklerService(systemKind: string | null | undefined): systemKind is FireSprinklerServiceId {
  return typeof systemKind === "string" && (ALL_FIRE_SPRINKLER_SERVICES as readonly string[]).includes(systemKind);
}

export function isDryOrPreactionService(systemKind: string | null | undefined): boolean {
  return systemKind === FIRE_SPRINKLER_SERVICE.dry || systemKind === FIRE_SPRINKLER_SERVICE.preaction;
}

export function pipeRoleOf(seg: RunSegment): SprinklerPipeRole | null {
  const raw = seg.values?.[FIRE_SPRINKLER_PARAM.pipeRole];
  if (typeof raw === "string" && (SPRINKLER_PIPE_ROLES as readonly string[]).includes(raw)) {
    return raw as SprinklerPipeRole;
  }
  return null;
}

export function pipeNominalMmOf(seg: RunSegment): number | null {
  if (seg.size.shape === "pipe") return seg.size.nominalMm;
  if (seg.size.shape === "round") return seg.size.diameter;
  return null;
}

export function pipeMaterialOf(seg: RunSegment): string | undefined {
  return seg.size.shape === "pipe" ? seg.size.material : undefined;
}

export function pipeHazenWilliamsC(seg: RunSegment, systemKind: string): number {
  const raw = seg.values?.[FIRE_SPRINKLER_PARAM.hazenWilliamsC];
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  return defaultHazenWilliamsC(pipeMaterialOf(seg), isDryOrPreactionService(systemKind));
}

export interface SprinklerPipeSegmentSummary {
  readonly id: string;
  readonly systemId: string;
  readonly systemKind: FireSprinklerServiceId;
  readonly levelId: string;
  readonly pipeRole: SprinklerPipeRole | null;
  readonly nominalMm: number | null;
  readonly material: string | null;
  readonly hazenWilliamsC: number;
  readonly lengthMm: number;
  readonly directHeadIds: readonly string[];
  /** Counts through a loop depend on the hydraulic split. No tree estimate is reported there. */
  readonly downstreamHeadCount: number | null;
  readonly scheduleNote: string | null;
  readonly undersizedBranch: boolean;
  readonly pipeScheduleMaxHeads: number | null;
  readonly pipeScheduleClause: string | null;
  readonly pipeScheduleExceeded: boolean;
}

export interface SprinklerSystemNetworkSummary {
  readonly systemId: string;
  readonly systemName: string;
  readonly systemKind: FireSprinklerServiceId;
  readonly entrySegmentId: string | null;
  readonly segmentCount: number;
  readonly fittingCount: number;
  readonly connectedHeadCount: number;
  readonly segments: readonly SprinklerPipeSegmentSummary[];
  readonly connectedHeadIds: readonly string[];
}

export interface FireSprinklerNetworkAnalysis {
  readonly systems: readonly SprinklerSystemNetworkSummary[];
  readonly segmentById: ReadonlyMap<string, SprinklerPipeSegmentSummary>;
  readonly unconnectedHeadIds: readonly string[];
  readonly nonFpConnectedHeadIds: readonly string[];
}

const networkCache = new WeakMap<Readonly<Record<string, BimElement>>, FireSprinklerNetworkAnalysis>();

/**
 * Traverse the shared kernel pipe network (`mep_system`, `run_segment`, `run_fitting`, `part.links.inlet`)
 * for all fire sprinkler systems in O(V + E), counting downstream sprinkler heads per pipe segment.
 */
export function analyzeFireSprinklerNetwork(model: Pick<ModelState, "elements">): FireSprinklerNetworkAnalysis {
  const hit = networkCache.get(model.elements);
  if (hit) return hit;

  const elements = model.elements;
  const { heads, evaluationsBySpaceId } = sprinklerSpatialIndexOf(model);
  // Combine every applicable room and space classification. An engineering
  // space must not lose its higher hazard to the alphabetically first room.
  const LIGHT = 1, ORDINARY = 2, EXTRA = 4, UNKNOWN = 8;
  const headHazards = new Map<string, number>();
  for (const { heads: localHeads, space } of evaluationsBySpaceId.values()) {
    const hazard = space.hazardClass;
    if (!hazard || hazard === "unprotected_exempt") continue;
    const bit = hazard === "light" ? LIGHT : hazard.startsWith("ordinary") ? ORDINARY : EXTRA;
    for (const h of localHeads) headHazards.set(h.id, (headHazards.get(h.id) ?? 0) | bit);
  }

  const fpSystems: MepSystem[] = [];
  const fpSystemById = new Map<string, MepSystem>();
  for (const sys of elementsOfKind(elements, "mep_system")) {
    if (!isLiveElement(sys) || sys.domain !== "pipe") continue;
    if (!isFireSprinklerService(sys.systemKind)) continue;
    fpSystems.push(sys);
    fpSystemById.set(sys.id, sys);
  }
  fpSystems.sort((a, b) => a.id.localeCompare(b.id));

  const segsBySys = new Map<string, RunSegment[]>();
  const fittingsBySys = new Map<string, RunFitting[]>();
  for (const sys of fpSystems) {
    segsBySys.set(sys.id, []);
    fittingsBySys.set(sys.id, []);
  }

  for (const seg of elementsOfKind(elements, "run_segment")) {
    if (!isLiveElement(seg) || seg.domain !== "pipe") continue;
    if (fpSystemById.has(seg.systemId)) {
      segsBySys.get(seg.systemId)?.push(seg);
    }
  }
  for (const fit of elementsOfKind(elements, "run_fitting")) {
    if (!isLiveElement(fit) || fit.domain !== "pipe") continue;
    if (fpSystemById.has(fit.systemId)) {
      fittingsBySys.get(fit.systemId)?.push(fit);
    }
  }

  // Map sprinkler heads to their connected pipe segment or fitting.
  const directHeadsByNode = new Map<string, SprinklerHeadData[]>();
  const unconnectedHeadIds: string[] = [];
  const nonFpConnectedHeadIds: string[] = [];

  for (const head of heads) {
    if (!head.connectedRunId) {
      unconnectedHeadIds.push(head.id);
      continue;
    }
    if (!head.connectedSystemId || !fpSystemById.has(head.connectedSystemId)) {
      nonFpConnectedHeadIds.push(head.id);
      continue;
    }
    let list = directHeadsByNode.get(head.connectedRunId);
    if (!list) {
      list = [];
      directHeadsByNode.set(head.connectedRunId, list);
    }
    list.push(head);
  }

  const systems: SprinklerSystemNetworkSummary[] = [];
  const segmentById = new Map<string, SprinklerPipeSegmentSummary>();

  for (const sys of fpSystems) {
    const sysKind = sys.systemKind as FireSprinklerServiceId;
    const segs = (segsBySys.get(sys.id) ?? []).sort((a, b) => a.id.localeCompare(b.id));
    const fittings = fittingsBySys.get(sys.id) ?? [];

    // Build undirected adjacency graph over segments + fittings of this system.
    const adj = new Map<string, Set<string>>();
    const addEdge = (u: string, v: string): void => {
      if (u === v) return;
      let su = adj.get(u);
      if (!su) {
        su = new Set<string>();
        adj.set(u, su);
      }
      su.add(v);
      let sv = adj.get(v);
      if (!sv) {
        sv = new Set<string>();
        adj.set(v, sv);
      }
      sv.add(u);
    };

    const segMap = new Map<string, RunSegment>(segs.map((seg) => [seg.id, seg]));
    // Keep port identity through inline valves. Parts may have independent
    // circuits; joining all ports of the same part would invent flow paths.
    const nodes: string[] = [...segs, ...fittings].map((n) => n.id);
    const seen = new Set(nodes);
    for (const node of nodes) {
      for (const id of runNeighbours(elements, node)) {
        const peer = elements[runNodeElementId(id)];
        if (!peer || !isLiveElement(peer)) continue;
        if (peer.kind === "part") {
          if (!seen.has(id)) {
            nodes.push(id);
            seen.add(id);
          }
        } else if ((peer.kind !== "run_segment" && peer.kind !== "run_fitting") || peer.systemId !== sys.id) continue;
        addEdge(node, id);
      }
    }

    // Choose root (supply entry): explicit entryId > riser > feed_main > cross_main > largest nominal pipe.
    const rolePriority = (seg: RunSegment): number => {
      const role = pipeRoleOf(seg);
      if (role === "riser") return 4;
      if (role === "feed_main") return 3;
      if (role === "cross_main") return 2;
      if (role === "branch_line") return 1;
      return 0;
    };
    // Traverse from root (and any disconnected components) via BFS tree to accumulate downstream head counts.
    // Order component roots by supply priority (entryId > riser > feed_main > cross_main > larger nominal pipe > more hosted branches > longer run).
    const segLen = (seg: RunSegment): number =>
      Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y, seg.end.z - seg.start.z);
    const sortedSegIds = [...segs]
      .sort((a, b) => {
        const rp = rolePriority(b) - rolePriority(a);
        if (rp !== 0) return rp;
        const np = (pipeNominalMmOf(b) ?? 0) - (pipeNominalMmOf(a) ?? 0);
        if (np !== 0) return np;
        const bp = b.branches.length - a.branches.length;
        if (bp !== 0) return bp;
        const lp = segLen(b) - segLen(a);
        if (Math.abs(lp) > 1) return lp;
        return a.id.localeCompare(b.id);
      })
      .map((s) => s.id);
    const rootId = sys.entryId && segMap.has(sys.entryId) ? sys.entryId : sortedSegIds[0] ?? null;
    const downstreamCount = new Map<string, number>();
    const looped = new Set<string>();
    // Carry a bit per hazard family upstream, alongside the count.
    const hazards = new Map<string, number>();
    const visited = new Set<string>();
    const roots = rootId ? [rootId, ...sortedSegIds] : sortedSegIds;

    for (const startNode of roots) {
      if (visited.has(startNode)) continue;
      const order: string[] = [];
      const parent = new Map<string, string | null>();
      const queue: string[] = [startNode];
      visited.add(startNode);
      parent.set(startNode, null);
      let degreeSum = 0;
      for (let q = 0; q < queue.length; q++) {
        const curr = queue[q];
        if (!curr) break;
        order.push(curr);
        const neighbors = adj.get(curr);
        if (!neighbors) continue;
        degreeSum += neighbors.size;
        for (const nxt of neighbors) {
          if (visited.has(nxt)) continue;
          visited.add(nxt);
          parent.set(nxt, curr);
          queue.push(nxt);
        }
      }
      // An undirected connected tree has exactly n - 1 edges. Never size
      // a loop from whichever path the traversal happened to visit first.
      if (degreeSum >= 2 * order.length) for (const id of order) looped.add(id);
      // Post-order accumulation: leaves up to root.
      for (let i = order.length - 1; i >= 0; i -= 1) {
        const nodeId = order[i];
        if (!nodeId) continue;
        const direct = directHeadsByNode.get(nodeId) ?? [];
        const own = direct.length;
        let mask = hazards.get(nodeId) ?? 0;
        for (const head of direct) mask |= headHazards.get(head.id) ?? UNKNOWN;
        hazards.set(nodeId, mask);
        const currTotal = (downstreamCount.get(nodeId) ?? 0) + own;
        downstreamCount.set(nodeId, currTotal);
        const p = parent.get(nodeId);
        if (p) {
          hazards.set(p, (hazards.get(p) ?? 0) | mask);
          downstreamCount.set(p, (downstreamCount.get(p) ?? 0) + currTotal);
        }
      }
    }

    const connectedHeadIds: string[] = [];
    const segSummaries: SprinklerPipeSegmentSummary[] = [];
    for (const seg of segs) {
      const directHeads = directHeadsByNode.get(seg.id) ?? [];
      for (const h of directHeads) connectedHeadIds.push(h.id);
      const nomMm = pipeNominalMmOf(seg);
      const role = pipeRoleOf(seg);
      const lengthMm = Math.hypot(
        seg.end.x - seg.start.x,
        seg.end.y - seg.start.y,
        seg.end.z - seg.start.z,
      );
      const dsCount = looped.has(seg.id) ? null : downstreamCount.get(seg.id) ?? 0;
      const material = pipeMaterialOf(seg);
      const steel = material === "black_steel" || material === "steel" || material === "galvanized";
      const undersizedBranch = steel && nomMm !== null && nomMm < MIN_BRANCH_PIPE_MM - 0.5;
      const mask = hazards.get(seg.id) ?? 0;
      const light = nomMm === null ? null : pipeScheduleMaxHeads(nomMm, "light");
      const ordinary = nomMm === null ? null : pipeScheduleMaxHeads(nomMm, "ordinary");
      // A common limit can screen an unclassified branch, but never apply a
      // steel table to copper or CPVC, or a light/ordinary table to extra hazard.
      const scheduleNote = dsCount === null ? "Looped network. Check hydraulic distribution."
        : !steel ? "Steel pipe schedules do not apply. Verify material and listing."
        : !light || !ordinary ? "No steel schedule limit for this nominal size."
        : (mask & EXTRA) ? "Extra hazard. Check hydraulic design."
        : mask !== LIGHT && mask !== ORDINARY && light.maxHeads !== ordinary.maxHeads
          ? "Mixed or unknown hazard. Verify the applicable schedule." : null;
      const sched = !scheduleNote && dsCount ? (mask === LIGHT ? light : ordinary) : null;
      const summary: SprinklerPipeSegmentSummary = {
        id: seg.id,
        systemId: sys.id,
        systemKind: sysKind,
        levelId: seg.levelId,
        pipeRole: role,
        nominalMm: nomMm,
        material: material ?? null,
        scheduleNote,
        hazenWilliamsC: pipeHazenWilliamsC(seg, sysKind),
        lengthMm: Number(lengthMm.toFixed(1)),
        directHeadIds: directHeads.map((h) => h.id),
        downstreamHeadCount: dsCount,
        undersizedBranch,
        pipeScheduleMaxHeads: sched ? sched.maxHeads : null,
        pipeScheduleClause: sched ? sched.clause : null,
        pipeScheduleExceeded: sched !== null && dsCount !== null && dsCount > sched.maxHeads,
      };
      segSummaries.push(summary);
      segmentById.set(seg.id, summary);
    }
    // Also collect heads connected directly to fittings on this system.
    for (const fit of fittings) {
      for (const h of directHeadsByNode.get(fit.id) ?? []) {
        connectedHeadIds.push(h.id);
      }
    }
    connectedHeadIds.sort();

    systems.push({
      systemId: sys.id,
      systemName: sys.name,
      systemKind: sysKind,
      entrySegmentId: rootId,
      segmentCount: segs.length,
      fittingCount: fittings.length,
      connectedHeadCount: connectedHeadIds.length,
      segments: segSummaries,
      connectedHeadIds,
    });
  }

  const built: FireSprinklerNetworkAnalysis = {
    systems,
    segmentById,
    unconnectedHeadIds: unconnectedHeadIds.sort(),
    nonFpConnectedHeadIds: nonFpConnectedHeadIds.sort(),
  };
  networkCache.set(elements, built);
  return built;
}
