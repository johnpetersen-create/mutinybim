import {
  linkAdapterId,
  playInteractions,
  roomOf,
  serviceLinkName,
  type BimElement,
  type EffectHandle,
  type EffectNode,
  type EffectRead,
  type EffectSourceRow,
  type EffectUse,
  type PartInstance,
  type PartTypeElement,
  type ServiceLink,
} from "@permitzip/bim-kernel";
import { switchGroups } from "../controls/switch-groups";
import { readControlEmergencyMode, readSwitchLeg } from "../controls/values";
import { emergencyModeOf } from "./outage";
import { distributionOf, electricalName, hasPositions, isGeneratorAccessory } from "./systems";

/**
 * What the wiring in a model turns on and off: opening a circuit's breaker, a
 * panel's main or a disconnect turns off what it feeds, and a switch works the
 * lights on its switch leg. It reads the service links, their positions and
 * `switch_leg`, the same records the schedules and the wiring graphics print,
 * and leaves out what they don't settle.
 */

type Elements = Readonly<Record<string, BimElement>>;

const isElectrical = (link: ServiceLink) => linkAdapterId(link) === "electrical";
const typeOf = (elements: Elements, part: PartInstance): PartTypeElement | null => {
  const type = elements[part.typeId];
  return type?.kind === "part_type" ? type : null;
};
const inputOf = (partId: string) => `electrical:in:${partId}`;
const outputOf = (partId: string) => `electrical:out:${partId}`;
const wayOf = (linkId: string) => `electrical:way:${linkId}`;
const switchOf = (partId: string) => `electrical:switch:${partId}`;

interface Wiring {
  readonly nodes: EffectNode[];
  readonly uses: EffectUse[];
  readonly handles: EffectHandle[];
  readonly unstated: string[];
}
const nothing = (): Wiring => ({ nodes: [], uses: [], handles: [], unstated: [] });

/** A circuit or feeder: it follows the equipment it leaves, and each part on it follows it. */
function readCircuit(elements: Elements, link: ServiceLink): EffectRead {
  const out = nothing();
  const sourceId = link.source.elementId;
  const source = elements[sourceId];
  const info = source?.kind === "part" ? distributionOf(elements, source) : null;
  // A main breaker, or the switch in a disconnect, stands between what comes in and what goes out.
  const main = info?.kind === "disconnect" ? "Switch" : info && hasPositions(info.kind) && info.mainA !== null ? "Main" : null;
  if (main && source?.kind === "part") {
    out.nodes.push({ id: outputOf(sourceId), name: `${electricalName(elements, source)} ${main.toLowerCase()}`, from: [inputOf(sourceId)] });
    out.handles.push({ elementId: sourceId, node: outputOf(sourceId), name: main });
  }
  const positions = [...link.source.positions].sort((a, b) => a - b);
  out.nodes.push({ id: wayOf(link.id), name: serviceLinkName(elements, link), from: [main ? outputOf(sourceId) : inputOf(sourceId)] });
  if (positions.length > 0) {
    const note = link.description?.trim();
    out.handles.push({
      elementId: sourceId, node: wayOf(link.id), positions,
      name: `${positions.length > 1 ? "Circuits" : "Circuit"} ${positions.join(",")}`,
      ...(note ? { note } : {}),
    });
  }
  for (const { elementId } of link.members) {
    const member = elements[elementId];
    // A circuit to a generator runs its heater and charger. What the generator makes doesn't follow it.
    if (member?.kind !== "part" || (link.role === "branch" && typeOf(elements, member)?.definition.category === "electrical_equipment" && isGeneratorAccessory(link, distributionOf(elements, member)))) continue;
    // A self-powered unit brings its own power and no building breaker controls it.
    if (emergencyModeOf(elements, member) === "self_powered") continue;
    // Each circuit says this of its parts: one served from more than one place stays on while any of them is.
    out.nodes.push({ id: inputOf(elementId), name: elementId, from: [wayOf(link.id)], rule: "any" });
    out.uses.push({ elementId, node: inputOf(elementId), as: "supply", without: "No power" });
  }
  return out;
}

type Throw = "single" | "three_way" | "four_way";

/**
 * The kind of switch a person throws, or null for anything else (a sensor, a clock and a relay pack work by
 * themselves). A type that says one of its interactions turns something is a switch whatever it is called.
 * For any other, its name is all there is to go by, and that is English.
 */
function switchKind(type: PartTypeElement): Throw | null {
  const { category, familyName } = type.definition;
  const says = playInteractions(type.definition).some((i) => i.turns && i.turns.position === undefined);
  if (!says && (category !== "electrical_device" || /sensor|photocell|clock|relay|receptacle/i.test(familyName))) return null;
  if (/four-way/i.test(familyName)) return "four_way";
  if (/three-way/i.test(familyName)) return "three_way";
  return says || /switch|dimmer/i.test(familyName) ? "single" : null;
}

interface Switch {
  readonly part: PartInstance;
  readonly kind: Throw;
}

/** Switches that together work one load: one alone, or a pair of three-ways with any four-ways between them. */
function isOneSet(switches: readonly Switch[]): boolean {
  const count = (kind: Throw) => switches.filter((s) => s.kind === kind).length;
  return switches.length === 1 ? count("single") === 1 : count("single") === 0 && count("three_way") === 2;
}

interface Leg {
  readonly letter: string;
  readonly switches: Map<PartInstance, Throw>;
  /** The switches, and what works by itself. */
  readonly controls: PartInstance[];
  readonly loads: PartInstance[];
}

/** A switch leg: the loads with a letter follow the switches with that letter on their level. */
function legOf(elements: Elements, parts: readonly PartInstance[]): Leg {
  const leg: Leg = { letter: parts[0] ? readSwitchLeg(parts[0]) : "", switches: new Map(), controls: [], loads: [] };
  for (const part of parts) {
    const type = typeOf(elements, part);
    if (!type) continue;
    const kind = switchKind(type);
    if (kind) leg.switches.set(part, kind);
    if (kind || (type.definition.category === "electrical_device" && !/receptacle/i.test(type.definition.familyName))) leg.controls.push(part);
    // An unswitched emergency light stays on whatever the switch says.
    else if (readControlEmergencyMode(part, type) !== "unswitched") leg.loads.push(part);
  }
  return leg;
}

function readLeg(elements: Elements, leg: Leg, out: Wiring): void {
  const thrown = new Set<PartInstance>();
  const follow = (loads: readonly PartInstance[], switches: readonly Switch[]) => {
    const node = `electrical:leg:${switches.map((s) => s.part.id).join("+")}`;
    out.nodes.push({ id: node, name: `Switch leg ${leg.letter}`, from: switches.map((s) => switchOf(s.part.id)), rule: "each" });
    for (const { part } of switches) {
      if (thrown.has(part)) continue;
      thrown.add(part);
      out.nodes.push({ id: switchOf(part.id), name: `Switch ${electricalName(elements, part)}` });
      out.handles.push({ elementId: part.id, node: switchOf(part.id), name: `Switch ${leg.letter}` });
    }
    for (const load of loads) out.uses.push({ elementId: load.id, node, as: "control" });
  };
  let elsewhere = 0;
  let unsettled = 0;
  // As the plans draw it: a letter used again on another branch is another leg.
  for (const { ctrls, loads } of switchGroups(elements, leg.controls, leg.loads)) {
    if (loads.length === 0) continue;
    const switches = ctrls.flatMap((part) => { const kind = leg.switches.get(part); return kind ? [{ part, kind }] : []; });
    if (switches.length === 0) elsewhere += loads.length;
    else if (isOneSet(switches)) follow(loads, switches);
    else {
      // Several on one branch: the room they share says which switch.
      const byRoom = new Map<string, { readonly switches: Switch[]; readonly loads: PartInstance[] }>();
      const inRoom = (part: PartInstance) => {
        const id = roomOf(elements, part)?.id;
        if (id === undefined) return null;
        let room = byRoom.get(id);
        if (!room) byRoom.set(id, (room = { switches: [], loads: [] }));
        return room;
      };
      for (const s of switches) inRoom(s.part)?.switches.push(s);
      for (const load of loads) {
        const room = inRoom(load);
        if (room && isOneSet(room.switches)) room.loads.push(load);
        else unsettled++;
      }
      for (const room of byRoom.values()) if (room.loads.length > 0) follow(room.loads, room.switches);
    }
  }
  if (elsewhere > 0) {
    out.unstated.push(`${elsewhere} of the loads marked "${leg.letter}" ${elsewhere === 1 ? "is" : "are"} on a circuit with no switch marked "${leg.letter}", so no switch works ${elsewhere === 1 ? "it" : "them"}. Put the switch on the circuit of its lights.`);
  }
  if (unsettled > 0) {
    out.unstated.push(`${leg.switches.size} switches on one level are marked "${leg.letter}", and nothing says which of them works ${unsettled} of the loads marked "${leg.letter}". Give each room's leg its own letter, or put each switch on the circuit of its lights.`);
  }
}

export const ELECTRICAL_EFFECTS: EffectSourceRow = {
  id: "electrical.power",
  label: "Circuits and switch legs",
  kinds: ["service_link", "part"],
  along: "links",
  read(record, elements) {
    if (record.kind === "service_link") return isElectrical(record) ? readCircuit(elements, record) : null;
    if (record.kind !== "part") return null;
    if (emergencyModeOf(elements, record) === "self_powered") {
      const ownSwitch = switchOf(record.id);
      return {
        nodes: [{ id: ownSwitch, name: `${electricalName(elements, record)} switch` }],
        handles: [{ elementId: record.id, node: ownSwitch, name: "Switch" }],
        uses: [{ elementId: record.id, node: ownSwitch, as: "control" }],
      };
    }
    const letter = readSwitchLeg(record);
    return letter ? { groups: [`${record.levelId}\n${letter}`] } : null;
  },
  readGroup(_leg, records, elements) {
    const leg = legOf(elements, records.flatMap((r) => (r.kind === "part" ? [r] : [])));
    if (leg.switches.size === 0 || leg.loads.length === 0) return null;
    const out = nothing();
    readLeg(elements, leg, out);
    return out;
  },
};
