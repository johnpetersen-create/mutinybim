// SPDX-License-Identifier: Apache-2.0
import { linkDesign, orderedPartSections, type BimElement, type ElementId, type PartInstance, type PartSection, type PartTypeDefinition, type ServiceLink } from "@permitzip/bim-kernel";

/**
 * Room sensors and what they run, read one way for every caller: which parts
 * are a room's own sensor, which end of a control link is the controller, and
 * which equipment a sensor's links lead to.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** What a sensor section reads: its `sensor_kind`, or the `zone_…` flag a combined room sensor has for each reading. */
export const sensorReads = (s: PartSection, kind: "temperature" | "co2"): boolean => s.role === "sensor" && (s.params?.sensor_kind === kind || s.params?.[`zone_${kind}`] === true);

const isControlSection = (s: Pick<PartSection, "role">): boolean => s.role === "sensor" || s.role === "controls";

/** It has a duct or pipe connection, so it is in the duct or pipe, not in the room. */
export const carriesAirOrWater = (def: Pick<PartTypeDefinition, "connectors">): boolean => def.connectors.some((c) => c.domain === "duct" || c.domain === "pipe");

/**
 * Whether a part type is a room sensor for this reading. It is all sensor and
 * controls: a unit's own return sensor doesn't read the room the unit stands
 * in. One with a duct or pipe connection reads the duct or pipe.
 */
export function isRoomSensorType(def: Pick<PartTypeDefinition, "sections" | "connectors">, kind: "temperature" | "co2"): boolean {
  const sections = def.sections ?? [];
  return sections.some((s) => sensorReads(s, kind)) && sections.every(isControlSection) && !carriesAirOrWater(def);
}

/**
 * The adapter of a control link fed from an air source (a rooftop unit's own controller to a space sensor or an
 * exhaust fan), and of every `controls.link` in a script. `mechanical` from an air source is an airflow link, whose
 * members need a duct connector; a signal needs none. Its design is stored under `mechanical`, like every other
 * mechanical link's.
 */
export const CONTROLS_LINK_ADAPTER = "controls";

const sectionsAt = (elements: Elements, id: string): readonly PartSection[] => {
  const part = elements[id];
  const type = part?.kind === "part" ? elements[part.typeId] : undefined;
  return type?.kind === "part_type" ? orderedPartSections(type.definition.sections) : [];
};

/**
 * The controller on a control link. A link may run either way: from a
 * controller out to its devices, or from a sensor to the one controller it
 * reports to.
 */
export function linkControllerId(elements: Elements, link: Pick<ServiceLink, "source" | "members">): ElementId {
  const from = sectionsAt(elements, link.source.elementId);
  if (from.length === 0 || !from.every((s) => s.role === "sensor")) return link.source.elementId;
  const controllers = [...new Set(link.members.map((m) => m.elementId))].filter((id) => sectionsAt(elements, id).some((s) => s.role === "controls"));
  return (controllers.length === 1 ? controllers[0] : undefined) ?? link.source.elementId;
}

/**
 * Whether a mechanical or controls link can carry a control signal. One that says it is an airflow or piping link
 * can't. An older link that doesn't say still can.
 */
export function mayCarrySignal(link: ServiceLink): boolean {
  if (link.adapter === CONTROLS_LINK_ADAPTER) return true;
  const design = linkDesign(link, "mechanical");
  const kind = design && typeof design === "object" && "kind" in design ? design.kind : undefined;
  return kind !== "flow" && kind !== "return" && kind !== "bypass";
}

/**
 * Follows control links from a sensor to the equipment it runs: each one's id,
 * with the panels between them.
 *
 * A sensor runs the nearest equipment on its links: the unit whose own
 * controller it is wired to, or everything a shared panel controls when it is
 * wired to the panel. The search stops there, so one piece of equipment never
 * leads on to another. `kindOf` says what a part is when its type has no
 * sections. Pass the unit being asked about: it is equipment whatever its type
 * says.
 */
export function sensorEquipmentReader(elements: Elements, links: readonly ServiceLink[], kindOf: (part: PartInstance) => "equipment" | "sensor" | undefined): (sensorId: ElementId, unitId: ElementId) => ReadonlyMap<ElementId, readonly ElementId[]> {
  interface Wire { readonly ends: readonly ElementId[]; readonly sourceId: ElementId; readonly controllerId: ElementId }
  const wiresAt = new Map<ElementId, Wire[]>();
  for (const link of links) {
    const ends = [...new Set([link.source.elementId, ...link.members.map((m) => m.elementId)])];
    const wire = { ends, sourceId: link.source.elementId, controllerId: linkControllerId(elements, link) };
    for (const id of ends) wiresAt.set(id, [...(wiresAt.get(id) ?? []), wire]);
  }
  /** By its type's sections, else by what the caller knows. Undefined: nothing says. */
  const statedKind = (id: ElementId): "equipment" | "sensor" | "panel" | undefined => {
    const part = elements[id];
    if (part?.kind !== "part") return "panel";
    const type = elements[part.typeId];
    const sections = sectionsAt(elements, id);
    if (sections.length === 0) return kindOf(part);
    if (!sections.every(isControlSection) || (type?.kind === "part_type" && carriesAirOrWater(type.definition))) return "equipment";
    return sections.some((s) => s.role === "sensor") ? "sensor" : "panel";
  };
  // A panel drawn without sections controls something. A heater drawn without them only has its thermostat.
  const nodeKind = (id: ElementId): "equipment" | "sensor" | "panel" =>
    statedKind(id) ?? ((wiresAt.get(id) ?? []).some((w) => w.controllerId === id && w.ends.some((x) => x !== id && statedKind(x) !== "sensor")) ? "panel" : "equipment");
  return (sensorId, unitId) => {
    const seen = new Set<ElementId>([sensorId]);
    let edge: readonly { readonly id: ElementId; readonly via: readonly ElementId[] }[] = [{ id: sensorId, via: [] }];
    while (edge.length > 0) {
      const found = new Map<ElementId, readonly ElementId[]>();
      const on: { id: ElementId; via: readonly ElementId[] }[] = [];
      for (const at of edge) {
        const via = at.id === sensorId ? [] : [...at.via, at.id];
        for (const wire of wiresAt.get(at.id) ?? []) {
          // Devices on one link don't run each other: each reaches the controller, and the controller reaches them all.
          const reaches = wire.sourceId === at.id || wire.controllerId === at.id ? wire.ends : [wire.controllerId];
          for (const id of reaches) {
            if (seen.has(id)) continue;
            const kind = id === unitId ? "equipment" : nodeKind(id);
            // Another sensor on the same panel is not a way on.
            if (kind === "sensor" && id !== wire.controllerId) continue;
            seen.add(id);
            if (kind === "equipment") found.set(id, via);
            else on.push({ id, via });
          }
        }
      }
      if (found.size > 0) return found;
      edge = on;
    }
    return new Map();
  };
}
