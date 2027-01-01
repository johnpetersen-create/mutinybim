// SPDX-License-Identifier: Apache-2.0
import { organizationMembersOf } from "../organization/members";
import { DEFAULT_PHASE_ID, isOrganized, organizationOf, phaseCreatedOf, phaseCreatedOfIds, phaseDemolishedOf, type Organization } from "../organization/model";
import { elementValues } from "../store";
import type { BimElement, ModelState } from "../types";

/**
 * What a price covers, by phase. Only work is priced: what is built after the
 * Existing phase at normal rates, and what is taken out at demolition rates.
 * What was there before and stays is not work, so it has no price.
 */

/** Which work a rate, a priced line or a gap is about. Absent on them: new work. */
export type CostWork = "new" | "demolition";

/** The built-in phase that holds what was there before the job. A rename keeps its id. */
const EXISTING_PHASE_ID = "phase-existing";

/** Which work a quantity change is about: work, or something already there that stays and so has no price. */
export type ChangeWork = CostWork | "existing";

/** The phases a price can be asked for one at a time, in order: those after Existing. */
export function phasesWithWork(model: Pick<ModelState, "elements">): readonly { readonly id: string; readonly name: string }[] {
  const org = organizationOf({ elements: model.elements, connections: [] });
  const baseline = org.phaseIndex.get(EXISTING_PHASE_ID) ?? -1;
  return org.phases.slice(baseline + 1).map((p) => ({ id: p.id, name: p.entry.name }));
}

/**
 * Whether what was built in a stored `phaseCreated` was there before the job:
 * the Existing phase, or one placed before it. Absent or a removed phase reads
 * as the default phase, as everywhere else.
 *
 * The organization is read only when the answer needs it, so a live read of a
 * large model with no phases doesn't pay for them on each edit: while neither
 * built-in phase has a record of its own, New construction comes after Existing.
 */
export function existingPhaseReader(elements: ModelState["elements"]): (phaseCreated: string | null | undefined) => boolean {
  const builtInOrder = !elements[EXISTING_PHASE_ID] && !elements[DEFAULT_PHASE_ID];
  let org: Organization | null = null;
  return (phaseCreated) => {
    const id = phaseCreated ?? DEFAULT_PHASE_ID;
    if (builtInOrder && (id === DEFAULT_PHASE_ID || id === EXISTING_PHASE_ID)) return id === EXISTING_PHASE_ID;
    org ??= organizationOf({ elements, connections: [] });
    return (org.phaseIndex.get(phaseCreatedOfIds(org, id)) ?? 0) <= (org.phaseIndex.get(EXISTING_PHASE_ID) ?? -1);
  };
}

export interface PhaseWorkScope {
  /** Built by the job, temporary work included. */
  readonly built: ReadonlySet<string>;
  /** Taken out by the job. An element built in one phase and taken out in a later one is in both. */
  readonly demolished: ReadonlySet<string>;
  /** There before the job, and stays. */
  readonly existing: readonly string[];
  /** Built and taken out in the same phase: priced both ways. */
  readonly temporary: readonly string[];
}

type Standing = "built" | "existing" | "demolished" | "temporary" | "built_then_demolished" | "none";

/**
 * How each element counts. Without `phaseId`, for the whole job: every phase
 * after Existing. With it, for that phase alone, where work of earlier phases
 * is already there. Null when everything is new work, the common case.
 */
function standingReader(model: Pick<ModelState, "elements">, phaseId?: string): ((el: BimElement) => Standing) | null {
  const org = organizationOf({ elements: model.elements, connections: [] });
  const baseline = org.phaseIndex.get(EXISTING_PHASE_ID) ?? -1;
  const only = phaseId === undefined ? undefined : org.phaseIndex.get(phaseId);
  if (phaseId !== undefined && only === undefined) {
    throw new Error(`This model has no phase "${phaseId}". Its phases are ${org.phases.map((p) => `"${p.id}" (${p.entry.name})`).join(", ")}.`);
  }
  if (only !== undefined && only <= baseline) {
    throw new Error(`"${org.phases[only]?.entry.name ?? phaseId}" is what was there before the job, so it has no work to price. Name a later phase.`);
  }
  if (only === undefined) {
    const members = organizationMembersOf(model.elements);
    const anyExisting = [...members.created.keys()].some((id) => (org.phaseIndex.get(phaseCreatedOfIds(org, id)) ?? 0) <= baseline);
    if (!anyExisting && members.demolished.size === 0) return null;
  }
  return standingIn(org, baseline, only);
}

function standingIn(org: Organization, baseline: number, only?: number): (el: BimElement) => Standing {
  return (el) => {
    if (!isOrganized(el)) return "built";
    const created = org.phaseIndex.get(phaseCreatedOf(org, el)) ?? 0;
    const demolishedId = phaseDemolishedOf(org, el);
    const demolished = demolishedId === null ? undefined : org.phaseIndex.get(demolishedId);
    // Gone before the work being priced starts, or not there until after it.
    if (demolished !== undefined && demolished <= baseline) return "none";
    if (only !== undefined && (created > only || (demolished !== undefined && demolished < only))) return "none";
    const isBuilt = only === undefined ? created > baseline : created === only;
    const isDemolished = demolished !== undefined && (only === undefined || demolished === only);
    if (isBuilt && isDemolished) return created === demolished ? "temporary" : "built_then_demolished";
    return isBuilt ? "built" : isDemolished ? "demolished" : "existing";
  };
}

/** The elements each kind of work covers, or null when everything in the model is new work. */
export function phaseWorkScope(model: Pick<ModelState, "elements">, phaseId?: string): PhaseWorkScope | null {
  const standing = standingReader(model, phaseId);
  if (!standing) return null;
  const built = new Set<string>();
  const demolished = new Set<string>();
  const existing: string[] = [];
  const temporary: string[] = [];
  for (const el of elementValues(model.elements)) {
    const s = standing(el);
    if (s === "built" || s === "temporary" || s === "built_then_demolished") built.add(el.id);
    if (s === "demolished" || s === "temporary" || s === "built_then_demolished") demolished.add(el.id);
    if (s === "existing") existing.push(el.id);
    if (s === "temporary") temporary.push(el.id);
  }
  return { built, demolished, existing, temporary };
}

const CHANGE_WORK: Readonly<Record<Standing, readonly ChangeWork[]>> = {
  built: ["new"],
  existing: ["existing"],
  demolished: ["demolition"],
  temporary: ["new", "demolition"],
  built_then_demolished: ["new", "demolition"],
  none: [],
};

/** The work each element is part of in this record, over the whole job, as a price counts it. */
export function changeWorkReader(elements: ModelState["elements"]): (el: BimElement) => readonly ChangeWork[] {
  const org = organizationOf({ elements, connections: [] });
  const standing = standingIn(org, org.phaseIndex.get(EXISTING_PHASE_ID) ?? -1);
  return (el) => CHANGE_WORK[standing(el)];
}

/**
 * Whether the job builds an element, as a price counts it: false for what was
 * there before the job, whether it stays or is demolished.
 *
 * The organization is read only when the answer needs it, so a live schedule
 * of a model with no phases of its own doesn't pay for them on each edit.
 */
export function newWorkReader(elements: ModelState["elements"]): (el: BimElement) => boolean {
  const builtInOrder = !elements[EXISTING_PHASE_ID] && !elements[DEFAULT_PHASE_ID];
  let work: ReturnType<typeof changeWorkReader> | null = null;
  return (el) => {
    if (!isOrganized(el)) return true;
    const created = el.phaseCreated ?? DEFAULT_PHASE_ID;
    if (builtInOrder && el.phaseDemolished === undefined && (created === DEFAULT_PHASE_ID || created === EXISTING_PHASE_ID)) return created === DEFAULT_PHASE_ID;
    work ??= changeWorkReader(elements);
    return work(el).includes("new");
  };
}

/**
 * Elements whose work changed when the list of phases did (one moved before
 * Existing), including those whose own records are the same. Usually none: renaming a
 * phase, or adding one nothing was in, moves no element.
 */
export function idsMovedByPhaseList(before: ModelState["elements"], after: ModelState["elements"]): string[] {
  const was = organizationOf({ elements: before, connections: [] });
  const now = organizationOf({ elements: after, connections: [] });
  if (was.phaseIndex === now.phaseIndex) return [];
  const side = (org: Organization, id: string): string => {
    const at = org.phaseIndex.get(id);
    return at === undefined ? "missing" : at <= (org.phaseIndex.get(EXISTING_PHASE_ID) ?? -1) ? "before" : "after";
  };
  const moved = new Set([...was.phaseIndex.keys(), ...now.phaseIndex.keys()].filter((id) => side(was, id) !== side(now, id)));
  const members = organizationMembersOf(before);
  if (![...moved].some((id) => members.created.has(id) || members.demolishedIn.has(id))) return [];
  const workBefore = changeWorkReader(before);
  const workAfter = changeWorkReader(after);
  const out: string[] = [];
  // By id: history reads give each end its own copy of an unchanged element.
  for (const el of elementValues(before)) {
    const next = after[el.id];
    if (next && workBefore(el) !== workAfter(next)) out.push(el.id);
  }
  return out;
}

/** What the selected price makes of one element's phases, in words; undefined for plain new work. */
export function phaseWorkReader(model: Pick<ModelState, "elements">, phaseId?: string): (el: BimElement) => string | undefined {
  const standing = standingReader(model, phaseId);
  const words: Readonly<Record<Standing, string | undefined>> = {
    built: undefined,
    existing: "existing, stays",
    demolished: "demolished",
    temporary: "temporary",
    built_then_demolished: "new, then demolished",
    none: phaseId === undefined ? "gone before the job" : "outside this phase",
  };
  return (el) => (standing ? words[standing(el)] : undefined);
}
