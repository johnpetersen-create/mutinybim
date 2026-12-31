import { organizationOf, phaseCoversOverlap, phasesCoexist, phaseStatusAt, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { elementTypeValue } from "@permitzip/bim-pack/runtime";

export const SEPARATION_GROUP_KEY = "struct.separation_group";
/**
 * A column that stops no further than this below a beam's underside, mm, was meant to carry it, and is named when it
 * doesn't. One further down (the stud of a low wall under a truss brace) says nothing about the beam. No code sets it.
 */
export const NEAR_MISS_MM = 300;
/**
 * Members stacked under a beam end, plate on plate and plate on stud, touch when they are no further apart than this,
 * mm. Stored sizes and heights are rounded (a 1 1/2 in. plate is 38.1 mm or 38), so contact is rarely exact. It is far
 * less than the thinnest plate and measured afresh between each two members, so small gaps can't add up to a missing one.
 */
export const CONTACT_MM = 3;
/** A plate lies flat and is no thicker than this, mm. */
export const PLATE_THICKEST_MM = 4 * 25.4;
/** How far to each side of an end a plate's support is looked for, mm: as far as the bearing rules look again after an edit. */
export const PLATE_REACH_MM = 48 * 25.4;
export type StructureModel = Pick<ModelState, "elements"> & Partial<Pick<ModelState, "connections">>;

function groupOf(model: StructureModel, member: BimElement): string {
  const value = elementTypeValue(model.elements, member, SEPARATION_GROUP_KEY);
  return typeof value === "string" ? value.trim() : "";
}

function overlap(model: StructureModel, a: BimElement, b: BimElement): boolean {
  return (a.phaseDemolished === undefined && b.phaseDemolished === undefined)
    || phasesCoexist(organizationOf({ elements: model.elements, connections: model.connections ?? [] }), a, b);
}

/** Whether two elements' phase lifetimes overlap in time, regardless of `struct.separation_group`. */
export function phasesOverlap(model: StructureModel, a: string, b: string): boolean {
  const first = model.elements[a];
  const second = model.elements[b];
  return !!first && !!second && overlap(model, first, second);
}

/** Phase-only chain (ignoring `struct.separation_group`) for physical presence checks in each phase moment. */
export function extendPhaseOnlyChain(model: StructureModel, id: string, chain?: SupportChain): SupportChain | null {
  const member = model.elements[id];
  if (!member) return null;
  let phases = chain?.phases ?? [];
  const seen = phases.some((p) => p.phaseCreated === member.phaseCreated && p.phaseDemolished === member.phaseDemolished);
  if (seen && chain) return chain;
  if (!seen) {
    if (!phases.every((p) => overlap(model, p, member))) return null;
    phases = [...phases, member];
  }
  return { group: "", phases, key: JSON.stringify(["", ...phases.map((p) => [p.phaseCreated, p.phaseDemolished])]) };
}

/** A member with no group can bear either structure, but cannot bridge two distinct groups. */
export function sameStructureAs(model: StructureModel, a: string, b: string): boolean {
  const first = model.elements[a];
  const second = model.elements[b];
  if (!first || !second || !overlap(model, first, second)) return false;
  const one = groupOf(model, first);
  const two = groupOf(model, second);
  return !one || !two || one === two;
}

/** Whether `support` stands for as long as `member` does. */
export function lastsAsLongAs(model: StructureModel, support: string, member: string): boolean {
  const [a, b] = [model.elements[support], model.elements[member]];
  if (!a || !b) return false;
  return (a.phaseCreated === b.phaseCreated && a.phaseDemolished === b.phaseDemolished)
    || phaseCoversOverlap(organizationOf({ elements: model.elements, connections: model.connections ?? [] }), a, b);
}

export interface SupportChain {
  readonly group: string;
  readonly phases: readonly BimElement[];
  /** Explicit allowed phase names when an intermediate landing is only nearest during a subset of its lifetime. */
  readonly onlyPhases?: readonly string[];
  readonly key: string;
}

function chainKeyOf(group: string, phases: readonly BimElement[], onlyPhases?: readonly string[]): string {
  return onlyPhases
    ? JSON.stringify([group, onlyPhases, ...phases.map((p) => [p.phaseCreated, p.phaseDemolished])])
    : JSON.stringify([group, ...phases.map((p) => [p.phaseCreated, p.phaseDemolished])]);
}

function activePhaseNamesOf(model: StructureModel, phases: readonly BimElement[], within?: readonly string[]): readonly string[] {
  const org = organizationOf({ elements: model.elements, connections: model.connections ?? [] });
  return org.phases
    .filter((phase, i) => (!within || within.includes(phase.entry.name)) && phases.every((el) => ["new", "existing", "temporary"].includes(phaseStatusAt(org, el, i))))
    .map((p) => p.entry.name);
}

/** Narrow `chain` to the phase names in `allowedPhases` (e.g. phases in which an intermediate plate is the nearest landing). */
export function restrictChainToPhases(model: StructureModel, chain: SupportChain, allowedPhases: readonly string[]): SupportChain | null {
  const all = activePhaseNamesOf(model, chain.phases, chain.onlyPhases);
  const kept = all.filter((name) => allowedPhases.includes(name));
  if (kept.length === 0) return null;
  if (kept.length === all.length && !chain.onlyPhases) return chain;
  return { group: chain.group, phases: chain.phases, onlyPhases: kept, key: chainKeyOf(chain.group, chain.phases, kept) };
}

/** Each path already stands together. Their union needs one shared phase
 * and no conflicting separation groups, including on intermediate members. */
export function chainsCoexist(model: StructureModel, a: SupportChain, b: SupportChain): boolean {
  if (a === b) return true;
  if (a.group && b.group && a.group !== b.group) return false;
  if (a.onlyPhases || b.onlyPhases) return mergeChains(model, a, b) !== null;
  return a.phases.every((p) => b.phases.every((q) => overlap(model, p, q)));
}

/** One phase, and which chains stand in it. `phase` is null where one answer holds for all of them. */
export interface Moment {
  readonly phase: string | null;
  readonly stands: (chain: SupportChain) => boolean;
}

/**
 * Each phase `root` stands in, with which other chains stand then. `root` is the supported member's own chain, never one
 * that a plate is already part of: the phases without that plate would be left out. A chain lists each distinct lifetime
 * in it, so where none is longer than the root's nothing is built or taken away meanwhile, and one test answers for all.
 */
export function momentsOf(model: StructureModel, root: SupportChain, chains: readonly SupportChain[]): readonly Moment[] {
  if (!root.onlyPhases && chains.every((c) => !c.onlyPhases && c.phases.length === root.phases.length)) return [{ phase: null, stands: () => true }];
  const org = organizationOf({ elements: model.elements, connections: model.connections ?? [] });
  return org.phases
    .map((phase, i): Moment => ({
      phase: phase.entry.name,
      stands: (chain) =>
        (!chain.onlyPhases || chain.onlyPhases.includes(phase.entry.name))
        && chain.phases.every((el) => ["new", "existing", "temporary"].includes(phaseStatusAt(org, el, i))),
    }))
    .filter(({ stands }) => stands(root));
}

/**
 * The entire chain must stand together. Phase lifetimes are intervals, so checking each distinct
 * lifetime against the new member is sufficient. Ordinary unphased stacks reuse one state.
 */
export function extendChain(model: StructureModel, id: string, chain?: SupportChain): SupportChain | null {
  const member = model.elements[id];
  if (!member) return null;
  const stated = groupOf(model, member);
  if (stated && chain?.group && stated !== chain.group) return null;
  const group = stated || chain?.group || "";
  let phases = chain?.phases ?? [];
  const seen = phases.some((p) => p.phaseCreated === member.phaseCreated && p.phaseDemolished === member.phaseDemolished);
  if (seen && chain?.group === group && !chain?.onlyPhases) return chain;
  if (!seen) {
    if (!phases.every((p) => overlap(model, p, member))) return null;
    phases = [...phases, member];
  }
  if (chain?.onlyPhases) {
    const kept = activePhaseNamesOf(model, phases, chain.onlyPhases);
    if (kept.length === 0) return null;
    if (seen && chain.group === group && kept.length === chain.onlyPhases.length) return chain;
    return { group, phases, onlyPhases: kept, key: chainKeyOf(group, phases, kept) };
  }
  return { group, phases, key: chainKeyOf(group, phases) };
}

/** Combine an incoming load chain with an intermediate bearing path's chain (e.g. through a plate or intermediate beam). */
export function mergeChains(model: StructureModel, a: SupportChain, b: SupportChain): SupportChain | null {
  if (a === b || a.key === b.key) return a;
  if (a.group && b.group && a.group !== b.group) return null;
  let cur: SupportChain | null = a.group || !b.group
    ? a
    : { group: b.group, phases: a.phases, ...(a.onlyPhases ? { onlyPhases: a.onlyPhases } : {}), key: chainKeyOf(b.group, a.phases, a.onlyPhases) };
  for (const el of b.phases) {
    if (!cur) return null;
    cur = extendChain(model, el.id, cur);
  }
  if (cur && b.onlyPhases) {
    cur = restrictChainToPhases(model, cur, b.onlyPhases);
  }
  return cur;
}
