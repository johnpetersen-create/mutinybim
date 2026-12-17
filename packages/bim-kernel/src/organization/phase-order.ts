import type { BimElement, ElementId, ModelState } from "../types";
import { organizationMembersOf } from "./members";
import { isOrganized, organizationOf, phaseCreatedOf, phaseCreatedOfIds, phaseDemolishedOf, type Organization } from "./model";

export function phaseName(org: Organization, phaseId: string): string {
  const i = org.phaseIndex.get(phaseId);
  return (i === undefined ? undefined : org.phases[i]?.entry.name) ?? phaseId;
}

/** A demolition in the same phase is temporary and is allowed. */
export function phaseOrderProblem(org: Organization, created: string, demolished: string | null): string | null {
  if (demolished === null || (org.phaseIndex.get(demolished) ?? 0) >= (org.phaseIndex.get(created) ?? 0)) return null;
  return `It can't be demolished in "${phaseName(org, demolished)}": it is created in "${phaseName(org, created)}", which comes later.`;
}

function isPhase(el: BimElement | undefined): boolean {
  return el?.kind === "organization" && el.entry.type === "phase";
}

/** Check the combined phase sequence the branch's individual commands couldn't see. */
export function mergedPhaseOrderProblem(before: ModelState, after: ModelState, writes: readonly ElementId[]): { id: ElementId; message: string } | null {
  const candidates = new Set<ElementId>();
  let editedPhase = false;
  for (const id of writes) {
    const was = before.elements[id];
    const now = after.elements[id];
    if (was === now) continue;
    editedPhase ||= isPhase(was) || isPhase(now);
    if (now?.phaseDemolished !== undefined && (now.phaseCreated !== was?.phaseCreated || now.phaseDemolished !== was?.phaseDemolished)) candidates.add(id);
  }
  if (!editedPhase && candidates.size === 0) return null;

  const priorOrg = organizationOf(before);
  const org = organizationOf(after);
  const orderChanged = editedPhase && (org.phases.length !== priorOrg.phases.length || org.phases.some((phase, i) => phase.id !== priorOrg.phases[i]?.id));
  // A reordered phase can affect untouched elements. Use the same demolition index as the direct phase reorder.
  if (orderChanged) for (const id of organizationMembersOf(before.elements).demolished) candidates.add(id);

  for (const id of candidates) {
    const el = after.elements[id];
    if (!el || !isOrganized(el) || ("deleted" in el && el.deleted)) continue;
    const created = phaseCreatedOf(org, el);
    const demolished = phaseDemolishedOf(org, el);
    const message = phaseOrderProblem(org, created, demolished);
    if (!message) continue;
    // Do not block unrelated work because a saved model already had the same problem.
    const old = before.elements[id];
    if (old && isOrganized(old) && !("deleted" in old && old.deleted) && phaseCreatedOf(priorOrg, old) === created && phaseDemolishedOf(priorOrg, old) === demolished && phaseOrderProblem(priorOrg, created, demolished)) continue;
    return { id, message };
  }
  return null;
}

/** Elements created in one phase, as `laterPhaseWork` counts them. */
export interface PhaseWork {
  readonly phaseId: string;
  readonly name: string;
  readonly count: number;
}

/**
 * Elements created in phases that come after `phaseId` once it sits at
 * `order`, by phase in phase order: a view of `phaseId` draws none of them,
 * because they don't exist yet there (#5: phases inserted after Existing
 * hid a parcel and existing ground made in New construction). Reads the
 * organization members index, so it costs one pass over the phases, never
 * over the model. `wasLater` leaves out phases that already came after it
 * (a reorder only reports what it newly hides).
 */
export function laterPhaseWork(model: Pick<ModelState, "elements">, org: Organization, phaseId: string, order: number, wasLater?: ReadonlySet<string>): PhaseWork[] {
  const byPhase = new Map<string, number>();
  for (const [stored, count] of organizationMembersOf(model.elements).created) {
    const id = phaseCreatedOfIds(org, stored);
    byPhase.set(id, (byPhase.get(id) ?? 0) + count);
  }
  const out: PhaseWork[] = [];
  for (const p of org.phases) {
    if (p.id === phaseId || p.entry.order <= order || wasLater?.has(p.id)) continue;
    const count = byPhase.get(p.id) ?? 0;
    if (count > 0) out.push({ phaseId: p.id, name: p.entry.name, count });
  }
  return out;
}

/**
 * What a person or agent is told when a phase lands before phases that
 * already hold work: views of it won't draw that work, and how to move
 * anything that already exists (site context, existing walls) earlier.
 * `earlier` is the phase right before it, if any. Null when nothing is hidden.
 */
export function laterPhaseWorkWarning(name: string, later: readonly PhaseWork[], earlier: { readonly id: string; readonly name: string } | undefined): string | null {
  if (later.length === 0) return null;
  const total = later.reduce((n, p) => n + p.count, 0);
  const shown = later.slice(0, 3).map((p) => `"${p.name}": ${p.count}`).join(", ");
  const more = later.length > 3 ? `, and ${later.length - 3} more` : "";
  const fix = earlier
    ? `If any of them already exist (a parcel, existing ground, existing walls), create them in "${earlier.name}" instead: set_element_phases with phaseCreated "${earlier.id}".`
    : "If any of them already exist (a parcel, existing ground, existing walls), put a phase before it for them.";
  return `"${name}" comes before phases that already hold ${total === 1 ? "an element" : `${total} elements`} (${shown}${more}), so a view set to "${name}" won't draw ${total === 1 ? "it" : "them"}: ${total === 1 ? "it doesn't" : "they don't"} exist yet in that phase. ${fix}`;
}
