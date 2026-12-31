// SPDX-License-Identifier: Apache-2.0
import { assetSystemsOf } from "../qto/asset-values";
import type { BimElement, PartInstance } from "../types";
import {
  checklistForValidatedOptions,
  commissioningChecklist,
  type CommissioningChecklist,
  type CommissioningChecklistOptions,
  type CommissioningChecklistProblem,
  type CommissioningChecklistRow,
} from "./checklist";

/**
 * Commissioning summary grouped by system (#2287): rolls up equipment and
 * checklist step results by each connected run system (`mep_system`) and
 * served-from supply link (`service_link`), with an explicit `"Unassigned"`
 * bucket for equipment linked to no system so no unit is ever dropped.
 *
 * Pure counts only (`passed`, `failed`, `outOfTolerance`, `notTested`,
 * `completionPercent` = tested / totalSteps): never fabricates a pass grade.
 */

export const COMMISSIONING_UNASSIGNED_SYSTEM = "Unassigned";

export interface CommissioningSystemGroup {
  /** System id (`mep_system` id or `service_link` id), or null for `"Unassigned"`. */
  readonly systemId: string | null;
  /** System name, or `"Unassigned"` when the unit is linked to no system. */
  readonly systemName: string;
  readonly via: "run" | "served_from" | "unassigned";
  /** Placed equipment ids in this system group, in deterministic order. */
  readonly equipmentIds: readonly string[];
  readonly equipmentCount: number;
  readonly totalSteps: number;
  readonly passed: number;
  readonly failed: number;
  readonly outOfTolerance: number;
  readonly passToleranceConflicts: number;
  readonly notTested: number;
  /** Percentage of applicable steps tested (`(passed + failed) / totalSteps * 100`, 1 decimal). Pure progress count, never a pass grade. */
  readonly completionPercent: number;
}

export interface CommissioningSystemSummary {
  /** One group per system (sorted by name, with `"Unassigned"` last when present). */
  readonly systems: readonly CommissioningSystemGroup[];
  /** Unique totals across all covered equipment (multi-system equipment is never double-counted here). */
  readonly totals: {
    readonly systems: number;
    readonly equipmentCount: number;
    readonly unassignedEquipmentCount: number;
    readonly totalSteps: number;
    readonly passed: number;
    readonly failed: number;
    readonly outOfTolerance: number;
    readonly passToleranceConflicts: number;
    readonly notTested: number;
    readonly completionPercent: number;
  };
  /** The underlying checklist read (same rows, skipped steps, problems, notPlaced, unknownElements, notCovered). */
  readonly checklist: CommissioningChecklist;
  /** Any problems resolving system links on covered equipment. */
  readonly systemProblems: readonly CommissioningChecklistProblem[];
}

type Elements = Readonly<Record<string, BimElement>>;

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const pct = (tested: number, total: number) => (total === 0 ? 0 : Math.round((tested / total) * 1000) / 10);

/** Commissioning summary grouped by system. Throws when options are refused. */
export function commissioningSystemSummary(elements: Elements, options: CommissioningChecklistOptions): CommissioningSystemSummary {
  const checklist = commissioningChecklist(elements, options);
  return summaryFromChecklist(elements, checklist);
}

/** @internal Build the summary from an already-validated checklist (shared with live sheet blocks). */
export function summaryForValidatedOptions(elements: Elements, options: CommissioningChecklistOptions, trackRead?: (id: string) => void): CommissioningSystemSummary {
  const checklist = checklistForValidatedOptions(elements, options);
  return summaryFromChecklist(elements, checklist, trackRead);
}

function summaryFromChecklist(elements: Elements, checklist: CommissioningChecklist, trackRead?: (id: string) => void): CommissioningSystemSummary {
  const rowsByPart = new Map<string, CommissioningChecklistRow[]>();
  for (const row of checklist.rows) {
    const list = rowsByPart.get(row.elementId);
    if (list) list.push(row);
    else rowsByPart.set(row.elementId, [row]);
  }

  interface Bucket {
    readonly systemId: string | null;
    readonly systemName: string;
    readonly via: "run" | "served_from" | "unassigned";
    readonly equipmentIds: string[];
    totalSteps: number;
    passed: number;
    failed: number;
    outOfTolerance: number;
    passToleranceConflicts: number;
    notTested: number;
  }

  const buckets = new Map<string, Bucket>();
  const systemProblems: CommissioningChecklistProblem[] = [];
  let unassignedEquipmentCount = 0;

  const ensureBucket = (key: string, systemId: string | null, systemName: string, via: Bucket["via"]): Bucket => {
    let b = buckets.get(key);
    if (!b) {
      b = { systemId, systemName, via, equipmentIds: [], totalSteps: 0, passed: 0, failed: 0, outOfTolerance: 0, passToleranceConflicts: 0, notTested: 0 };
      buckets.set(key, b);
    }
    return b;
  };

  for (const elementId of checklist.equipment) {
    const el = elements[elementId];
    if (el?.kind !== "part") continue;
    const part: PartInstance = el;
    const partProblems: string[] = [];
    const reads = trackRead ? new Set<string>() : undefined;
    const { systems } = assetSystemsOf(elements, part, partProblems, reads);
    reads?.forEach((id) => trackRead?.(id));
    for (const msg of partProblems) {
      systemProblems.push({ elementId: part.id, message: `${part.mark.trim() || part.id}: ${msg}` });
    }
    const partRows = rowsByPart.get(part.id) ?? [];

    const addPartTo = (bucket: Bucket) => {
      bucket.equipmentIds.push(part.id);
      for (const r of partRows) {
        bucket.totalSteps++;
        if (!r.result || r.result.status === "not_tested") bucket.notTested++;
        else if (r.result.status === "pass") bucket.passed++;
        else if (r.result.status === "fail") bucket.failed++;
        if (r.result?.withinTolerance === false) bucket.outOfTolerance++;
        if (r.result?.passConflictsWithTolerance) bucket.passToleranceConflicts++;
      }
    };

    if (systems.length === 0) {
      unassignedEquipmentCount++;
      addPartTo(ensureBucket("__unassigned__", null, COMMISSIONING_UNASSIGNED_SYSTEM, "unassigned"));
    } else {
      for (const sys of systems) {
        const key = `${sys.via}:${sys.id}`;
        addPartTo(ensureBucket(key, sys.id, sys.name, sys.via));
      }
    }
  }

  const groups: CommissioningSystemGroup[] = [...buckets.values()]
    .sort((a, b) => {
      if (a.via === "unassigned" && b.via !== "unassigned") return 1;
      if (b.via === "unassigned" && a.via !== "unassigned") return -1;
      return COLLATOR.compare(a.systemName, b.systemName) || (a.systemId ?? "").localeCompare(b.systemId ?? "");
    })
    .map((b) => ({
      systemId: b.systemId,
      systemName: b.systemName,
      via: b.via,
      equipmentIds: b.equipmentIds,
      equipmentCount: b.equipmentIds.length,
      totalSteps: b.totalSteps,
      passed: b.passed,
      failed: b.failed,
      outOfTolerance: b.outOfTolerance,
      passToleranceConflicts: b.passToleranceConflicts,
      notTested: b.notTested,
      completionPercent: pct(b.passed + b.failed, b.totalSteps),
    }));

  const rc = checklist.resultCounts;
  const totalSteps = checklist.rows.length;
  systemProblems.sort((a, b) => a.elementId.localeCompare(b.elementId) || a.message.localeCompare(b.message));

  return {
    systems: groups,
    totals: {
      systems: groups.filter((g) => g.via !== "unassigned").length,
      equipmentCount: checklist.equipment.length,
      unassignedEquipmentCount,
      totalSteps,
      passed: rc.passed,
      failed: rc.failed,
      outOfTolerance: rc.outOfTolerance,
      passToleranceConflicts: rc.passToleranceConflicts,
      notTested: rc.notTested,
      completionPercent: pct(rc.passed + rc.failed, totalSteps),
    },
    checklist,
    systemProblems,
  };
}
