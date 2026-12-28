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
  readonly key: string;
}

/** Each path already stands together. Their union needs one shared phase
 * and no conflicting separation groups, including on intermediate members. */
export function chainsCoexist(model: StructureModel, a: SupportChain, b: SupportChain): boolean {
  if (a === b) return true;
  if (a.group && b.group && a.group !== b.group) return false;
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
  if (chains.every((c) => c.phases.length === root.phases.length)) return [{ phase: null, stands: () => true }];
  const org = organizationOf({ elements: model.elements, connections: model.connections ?? [] });
  return org.phases
    .map((phase, i): Moment => ({ phase: phase.entry.name, stands: (chain) => chain.phases.every((el) => ["new", "existing", "temporary"].includes(phaseStatusAt(org, el, i))) }))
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
  if (seen && chain?.group === group) return chain;
  if (!seen) {
    if (!phases.every((p) => overlap(model, p, member))) return null;
    phases = [...phases, member];
  }
  return { group, phases, key: JSON.stringify([group, ...phases.map((p) => [p.phaseCreated, p.phaseDemolished])]) };
}
