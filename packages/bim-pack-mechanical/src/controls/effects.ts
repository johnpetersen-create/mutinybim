import { playInteractions, roomOf, zonesOfSpace, type BimElement, type EffectSourceRow, type ElementId, type ServiceLink } from "@permitzip/bim-kernel";
import { logicalLinksOf } from "../connections/couplings";
import { controlName } from "./resolve";
import { isNamedThermostat } from "./usables";

/**
 * What a thermostat runs: the equipment on its control link, or the equipment
 * its zone says serves it. A thermostat with neither runs nothing. Anything
 * else whose type says an interaction turns something (a wall timer, a start
 * button) runs what is on its control link.
 */

type Elements = Readonly<Record<string, BimElement>>;

const callOf = (partId: string) => `mechanical:call:${partId}`;
const runOf = (partId: string) => `mechanical:run:${partId}`;

type Caller = "thermostat" | "other";

function callerType(type: BimElement | undefined): Caller | null {
  if (type?.kind !== "part_type") return null;
  if (isNamedThermostat(type.definition)) return "thermostat";
  return playInteractions(type.definition).some((i) => i.turns && i.turns.position === undefined) ? "other" : null;
}

const isEquipment = (elements: Elements, id: string): boolean => {
  const part = elements[id];
  const type = part?.kind === "part" ? elements[part.typeId] : undefined;
  return type?.kind === "part_type" && type.definition.category === "mechanical_equipment";
};

const isControl = (elements: Elements, link: ServiceLink) => logicalLinksOf(elements, link).some(({ kind }) => kind === "control" || kind === "signal");
const partsOf = (link: ServiceLink) => [...new Set([link.source.elementId, ...link.members.map((m) => m.elementId)])];

/** Each caller is a group of its own: the part, and the control links it is on. */
export const MECHANICAL_EFFECTS: EffectSourceRow = {
  id: "mechanical.thermostats",
  label: "Thermostats and the equipment they run",
  kinds: ["service_link", "part"],
  read(record, elements) {
    if (record.kind === "service_link") return isControl(elements, record) ? { groups: partsOf(record) } : null;
    return record.kind === "part" && callerType(elements[record.typeId]) ? { groups: [record.id] } : null;
  },
  readGroup(partId, records, elements) {
    const part = records.find((r) => r.id === partId);
    const is = part?.kind === "part" ? callerType(elements[part.typeId]) : null;
    if (part?.kind !== "part" || !is) return null;
    const name = controlName(elements, partId);
    const equipment = (ids: readonly ElementId[]) => new Set(ids.filter((id) => id !== part.id && isEquipment(elements, id)));
    let runs = equipment(records.flatMap((r) => (r.kind === "service_link" ? partsOf(r) : [])));
    if (runs.size === 0 && is === "other") return null;
    if (runs.size === 0) {
      const room = roomOf(elements, part);
      runs = equipment((room ? zonesOfSpace(elements, room.id) : []).flatMap(({ servedBy }) => servedBy ?? []));
    }
    if (runs.size === 0) return { unstated: [`Nothing says what ${name} runs. Put it on a control link with its equipment, or stand it in a space whose zone names the equipment that serves it.`] };
    const node = callOf(part.id);
    return {
      // Everything that calls for one piece of equipment says so, and it runs while any of them does.
      nodes: [{ id: node, name: `Call from ${name}`, startsOff: true }, ...[...runs].map((id) => ({ id: runOf(id), name: controlName(elements, id), from: [node], rule: "any" as const }))],
      handles: [{ elementId: part.id, node, name: "Call for heating or cooling" }],
      uses: [...runs].map((id) => ({ elementId: id, node: runOf(id), as: "control" })),
    };
  },
};
