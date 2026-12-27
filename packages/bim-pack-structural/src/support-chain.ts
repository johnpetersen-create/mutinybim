import { organizationOf, phasesCoexist, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { elementTypeValue } from "@permitzip/bim-pack/runtime";

export const SEPARATION_GROUP_KEY = "struct.separation_group";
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

export interface SupportChain {
  readonly group: string;
  readonly phases: readonly BimElement[];
  readonly key: string;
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
