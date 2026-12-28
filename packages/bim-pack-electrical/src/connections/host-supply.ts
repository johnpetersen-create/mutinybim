import { partMountState, linkServing, partsHostedOnParts, type ModelState, type PackParameterSet, type PartInstance, type ServiceLink } from "@permitzip/bim-kernel";
import { isDemolished } from "./loads";
import { electricalConnectorIds } from "./systems";

/**
 * A part that takes its supply from the part it hangs on (idea #242, first
 * step): a track head on a powered rail, a fixture on a busway plug, a device
 * on powered furniture. The head is mounted on the rail (`host.kind === "part"`)
 * and says so with `electrical.supply_from_host`; it then has no circuit of
 * its own and is on whatever circuit feeds the rail. One level only, as
 * mounting is: a head's host is never itself mounted on a part.
 */

export const SUPPLY_FROM_HOST_KEY = "electrical.supply_from_host";

const SUPPLY_FROM_HOST_CLASSES = ["mep.lighting_fixture", "mep.electrical_device", "mep.equipment", "gen.generic_model"] as const;

export const ELECTRICAL_SUPPLY_PARAMETER_SET: PackParameterSet = {
  id: "electrical.supply",
  label: "Electrical supply through its host",
  parameters: [
    {
      key: SUPPLY_FROM_HOST_KEY,
      label: "Supplied by the part it hangs on",
      classes: SUPPLY_FROM_HOST_CLASSES,
      valueType: "boolean",
      group: "Electrical",
      description: "On: this part is mounted on another part (a head on a track rail) and takes its power from it, so it is on the host's circuit and has none of its own.",
    },
  ],
};

type Elements = ModelState["elements"];

/** The part `part` takes its supply from, when it is mounted on a placed, non-demolished part and says it takes supply from it; else null. */
export function supplyHostOf(elements: Elements, part: PartInstance): PartInstance | null {
  if (part.values[SUPPLY_FROM_HOST_KEY] !== true || part.planned !== undefined || part.host?.kind !== "part") return null;
  const host = elements[part.host.elementId];
  return host?.kind === "part" && host.planned === undefined && !isDemolished(elements, host) && partMountState({ elements }, part)?.status === "seated" ? host : null;
}

/** Parts mounted on `hostId` that take their supply from it, in id order. */
export function suppliedThrough(elements: Elements, hostId: string): PartInstance[] {
  return partsHostedOnParts(elements, elements, new Set([hostId]))
    .filter((p) => supplyHostOf(elements, p)?.id === hostId)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The circuit feeding the part a part takes its supply from, or null (no supply host, or the host is on no circuit). */
export function circuitThroughHost(elements: Elements, part: PartInstance): ServiceLink | null {
  const host = supplyHostOf(elements, part);
  if (!host) return null;
  // Supply is declared for the whole part. Never guess which of several independent inputs it means.
  const inputs = electricalConnectorIds(elements, part);
  if (inputs.length !== 1 || inputs.some((id) => linkServing(elements, part.id, id))) return null;
  // More than one powered port needs an explicit choice. Never charge every feed.
  let circuit: ServiceLink | null = null;
  for (const c of electricalConnectorIds(elements, host)) {
    const link = linkServing(elements, host.id, c);
    if (!link || link.trade !== "electrical" || link.role === "feeder") continue;
    if (circuit) return null;
    circuit = link;
  }
  return circuit;
}

/** The actual source for display and calculation. Link editing still addresses direct membership only. */
export function deviceSupplyLink(elements: Elements, part: PartInstance, connector: string): ServiceLink | null {
  const direct = linkServing(elements, part.id, connector);
  if (direct || part.values[SUPPLY_FROM_HOST_KEY] !== true) return direct;
  const inherited = circuitThroughHost(elements, part);
  return inherited && electricalConnectorIds(elements, part)[0] === connector ? inherited : null;
}

/** The parts mounted on `part` that take supply from it and have no circuit of their own: their loads count on the host's circuit. */
export function loadsThroughHost(elements: Elements, part: PartInstance): PartInstance[] {
  return suppliedThrough(elements, part.id).filter((head) => circuitThroughHost(elements, head) !== null);
}

/**
 * Every part mounted on a member of a branch circuit `source` feeds, in id
 * order, joined: a cache key for the source's loads, which change when a part
 * is mounted on or taken off a member (the mounted part itself is a dependency
 * once it is there).
 */
export function hostedOnMembersKey(elements: Elements, source: PartInstance): string {
  const members = new Set<string>();
  for (const linkId of source.feeds ?? []) {
    const link = elements[linkId];
    if (link?.kind !== "service_link" || link.trade !== "electrical" || link.role === "feeder") continue;
    for (const m of link.members) members.add(m.elementId);
  }
  if (members.size === 0) return "";
  return partsHostedOnParts(elements, elements, members).map((p) => p.id).sort().join(",");
}
