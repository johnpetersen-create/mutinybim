import { isOrganized, organizationOf, phaseStatusAt, viewPhaseFilterId, viewPhaseId, type DisplayContext } from "../organization/model";
import type { BimElement, ModelState } from "../types";

export type SchedulePhase = Pick<DisplayContext, "phaseId" | "phaseFilterId">;

/** List schedules without phase settings keep their all-phase inventory.
 * An explicit phase or filter uses the same statuses as a drawing. A row
 * still counts if halftone or dashed. Groups stay under schedule filters. */
export function phaseMembership(model: Pick<ModelState, "elements">, phase?: SchedulePhase) {
  if (!phase?.phaseId && !phase?.phaseFilterId) return null;
  const org = organizationOf({ elements: model.elements, connections: [] });
  const at = org.phaseIndex.get(viewPhaseId(org, phase)) ?? org.phases.length - 1;
  const statuses = org.filterById.get(viewPhaseFilterId(org, phase))?.entry.statuses;
  return (el: BimElement): boolean => {
    if (!isOrganized(el)) return true;
    const status = phaseStatusAt(org, el, at);
    return status !== "future" && status !== "gone" && statuses?.[status] !== "hide";
  };
}
