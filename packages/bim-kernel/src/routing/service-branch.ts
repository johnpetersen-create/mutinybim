import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import { activeServiceRegistry, type ServiceRegistry } from "../services/registry";
import { len3, sub3 } from "./geometry";
import { isVerticalLeg } from "./pipe/gravity";
import type { BimElement, ElementId } from "../types";
import type { RunFitting, RunSegment } from "./types";

/**
 * A service whose runs may branch off or end on the side of runs of other
 * services, and, unless restricted, continue from their open ends: a
 * relief line leaving the line it relieves. A takeoff is the branching
 * service's fitting, hosted on the other service's run. One way only: the
 * trunk's service need not name the branching one. Add-ons contribute rows to
 * `SERVICE_BRANCH_POINT` without changing a frozen `ServiceRow`. With no row,
 * a branch stays on its trunk's own system.
 */
export interface ServiceBranchDef {
  /** Unique contribution id (e.g. `"pack.service_id"`). */
  readonly id: string;
  /** The service whose runs may take off the others. */
  readonly serviceId: string;
  /** The services whose runs it may branch off or end on the side of. */
  readonly branchesFrom: readonly string[];
  /**
   * Which open ends of those runs it may continue from, end to end:
   * - `"upright_top"`: only the upper end of an upright run (the top of a riser or stack);
   * - `"any_open_end"`: any open end.
   * - `"takeoff_only"`: no end-to-end joints.
   * Version 1 rows without this field retain their original open-end allowance.
   */
  readonly continuesFrom?: "upright_top" | "any_open_end" | "takeoff_only";
}

export const SERVICE_BRANCH_POINT = defineExtensionPoint<ServiceBranchDef>({
  id: "kernel.service_branch",
  version: 1,
  label: "Services that branch off other services",
  idOf: (r) => r.id,
});

/** Whether a run of `branchKind` may branch off (or end on the side of) a run of `trunkKind`: the same kind, or one a `SERVICE_BRANCH_POINT` row allows on the same connector. */
export function serviceBranchesFrom(branchKind: string, trunkKind: string, registry: ServiceRegistry = activeServiceRegistry()): boolean {
  if (branchKind === trunkKind) return true;
  const branch = registry.byId.get(branchKind);
  const trunk = registry.byId.get(trunkKind);
  if (!branch || !trunk || branch.connector !== trunk.connector) return false;
  for (const row of activePackSet().items(SERVICE_BRANCH_POINT)) {
    if (row.serviceId === branchKind && row.branchesFrom.includes(trunkKind)) return true;
  }
  return false;
}

/** How a run of `branchKind` may continue from an open end of a run of `trunkKind` (another kind), or null when it may not. */
export function serviceContinuesFrom(branchKind: string, trunkKind: string, registry: ServiceRegistry = activeServiceRegistry()): "upright_top" | "any_open_end" | null {
  if (branchKind === trunkKind || !serviceBranchesFrom(branchKind, trunkKind, registry)) return null;
  let found: "upright_top" | "any_open_end" | null = null;
  for (const row of activePackSet().items(SERVICE_BRANCH_POINT)) {
    if (row.serviceId !== branchKind || !row.branchesFrom.includes(trunkKind) || row.continuesFrom === "takeoff_only") continue;
    if (row.continuesFrom === undefined || row.continuesFrom === "any_open_end") return "any_open_end";
    found = "upright_top";
  }
  return found;
}

/** Whether `port` ("start" or "end") is the upper end of an upright run (at least 45° from level). */
export function isUprightTop(seg: Pick<RunSegment, "start" | "end">, port: string): boolean {
  const axis = sub3(seg.end, seg.start);
  const length = len3(axis);
  if (!Number.isFinite(length) || length < 1e-6 || !isVerticalLeg(axis)) return false;
  return port === (axis.z > 0 ? "end" : "start");
}

/**
 * Two runs on different systems meeting end to end: one's service continues from the other's
 * (`SERVICE_BRANCH_POINT` `continuesFrom`), and for `"upright_top"` the joint is at the top of the
 * other's upright piece. Checked from whichever side is the continuing one, so a drain continuing
 * from the wrong end fails as `route_run` refuses it.
 */
export function endJoinsAcrossSystems(record: (id: ElementId) => BimElement | undefined, a: RunSegment | RunFitting, aPort: string, b: RunSegment | RunFitting, bPort: string): boolean {
  const sa = record(a.systemId);
  const sb = record(b.systemId);
  if (sa?.kind !== "mep_system" || sb?.kind !== "mep_system" || sa.systemKind === sb.systemKind || a.domain !== b.domain) return false;
  const continues = (branchKind: string, trunk: RunSegment | RunFitting, trunkKind: string, trunkPort: string): boolean => {
    const mode = serviceContinuesFrom(branchKind, trunkKind);
    if (mode === "any_open_end") return true;
    return mode === "upright_top" && trunk.kind === "run_segment" && isUprightTop(trunk, trunkPort);
  };
  return continues(sa.systemKind, b, sb.systemKind, bPort) || continues(sb.systemKind, a, sa.systemKind, aPort);
}
