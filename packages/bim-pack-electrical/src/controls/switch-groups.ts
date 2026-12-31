import { isPlanSwitchLoad } from "./plan-switch-load";
import { elementsOfKind, isLiveElement, linkServing, paramValue, type BimElement, type PartInstance, type PartTypeElement } from "@permitzip/bim-kernel";
import { circuitThroughHost } from "../connections/host-supply";
import { ELECTRICAL_CONTROL_ZONE_PARAM_KEYS, CONTROL_ZONE_PROTOCOLS, readControlEmergencyMode, readControlProtocol, readSwitchLeg, switchedLegOf } from "./values";

type Elements = Readonly<Record<string, BimElement>>;

export interface SwitchGroup {
  readonly ctrls: PartInstance[];
  readonly loads: PartInstance[];
  /** The letter is used on more than one branch, and this is one of them. */
  readonly split: boolean;
}

/** A protocol and leg are shared by controllers and loads. Prefer the same
 * explicit device role as the lighting-control class. Older keypad families
 * without a role need both a zone and a recognized wiring protocol. */
export function isLightingController(part: PartInstance, type: PartTypeElement | null): boolean {
  if (type?.definition.category !== "electrical_device") return false;
  const role = paramValue(type.definition, part.values, "device_role");
  if (typeof role === "string" && role.trim()) return role.trim() === "lighting_control";
  const family = type.definition.familyName;
  if (/(switch|dimmer|sensor|photocell|time clock|relay pack)/i.test(family)) return true;
  if (!/\bkeypad\b/i.test(family) || !readSwitchLeg(part)) return false;
  const protocol = readControlProtocol(part, type);
  return CONTROL_ZONE_PROTOCOLS.some(p => p === protocol);
}

function lowVoltageProtocol(elements: Elements, part: PartInstance) {
  const type = elements[part.typeId];
  const proto = readControlProtocol(part, type?.kind === "part_type" ? type : null);
  return proto === "0-10v" || proto === "dali" || proto === "low_voltage" ? proto : undefined;
}

export function isLowVoltageControl(elements: Elements, part: PartInstance): boolean {
  return lowVoltageProtocol(elements, part) !== undefined;
}

/** The branch that a switch can turn off on a part: never the one that keeps an emergency light on. */
function switchedBranchOf(elements: Elements, part: PartInstance): string | undefined {
  const served = part.served ?? {};
  return served.power ?? Object.entries(served).find(([port, id]) => {
    const link = elements[id];
    return port !== "unswitched" && link?.kind === "service_link" && link.role === "branch";
  })?.[1];
}

/** A switch letter can repeat on another circuit. Devices without a feed
 * (such as a ceiling sensor) can join a unique branch, but cannot bridge two.
 * Read actual membership even when solid lines and home runs are both off.
 * The plans draw their switch legs by this and a walk turns lights off by it, so both say the same. */
export function switchGroups(elements: Elements, controllers: PartInstance[], loads: PartInstance[], hasHiddenPeer: (branch: string) => boolean = () => false): SwitchGroup[] {
  const groups = new Map<string, { ctrls: PartInstance[]; loads: PartInstance[] }>();
  const unassigned = { ctrls: [] as PartInstance[], loads: [] as PartInstance[] };
  function group(part: PartInstance) {
    const branch = switchedBranchOf(elements, part);
    if (!branch) return unassigned;
    let g = groups.get(branch);
    if (!g) {
      g = { ctrls: [], loads: [] };
      groups.set(branch, g);
    }
    return g;
  }
  for (const part of controllers) group(part).ctrls.push(part);
  for (const part of loads) group(part).loads.push(part);
  // A signal may span power circuits when every participating device names
  // the same low-voltage bus. The switch letter alone is never sufficient.
  const signalOf = (part: PartInstance) => {
    const value = part.values[ELECTRICAL_CONTROL_ZONE_PARAM_KEYS.signal];
    return typeof value === "string" ? value.trim() : "";
  };
  if (groups.size > 1) {
    const signal = controllers[0] && signalOf(controllers[0]);
    // A generic sensor can share either bus, but it can't translate between
    // DALI and 0–10 V. Remember the first specific protocol across the group.
    let bus: "dali" | "0-10v" | undefined;
    const sharesSignal = (part: PartInstance) => {
      if (signalOf(part) !== signal) return false;
      const protocol = lowVoltageProtocol(elements, part);
      if (!protocol) return false;
      if (protocol === "low_voltage") return true;
      if (bus && bus !== protocol) return false;
      bus = protocol;
      return true;
    };
    if (signal && controllers.every(sharesSignal) && loads.every(sharesSignal)) {
      return [{ ctrls: controllers, loads, split: false }];
    }
  }
  // Legacy separately powered sensors may signal one lighting branch. Never
  // infer that connection over incomplete or contradictory signal assignments,
  // or when the view has hidden members from two independent groups.
  const separateSignal = groups.size === 2 && controllers.every(part => isLowVoltageControl(elements, part))
    && !controllers.some(signalOf) && !loads.some(signalOf)
    && [...groups.values()].some(g => g.ctrls.length && !g.loads.length)
    && [...groups.values()].some(g => g.loads.length && !g.ctrls.length)
    && ![...groups.keys()].some(hasHiddenPeer);
  if (groups.size <= 1 || separateSignal) return [{ ctrls: controllers, loads, split: false }];
  return [...groups.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([, g]) => ({ ...g, split: true }))
    .concat({ ...unassigned, split: true });
}

/** Choose the modeled connector, rather than whichever service link was
 * encountered last. An emergency fixture can have two distinct feeds. */
export function controlBranch(elements: Elements, part: PartInstance, constantHot: boolean) {
  const branch = switchedBranchOf(elements, part);
  const link = constantHot && part.served?.unswitched
    ? linkServing(elements, part.id, "unswitched")
    : branch ? elements[branch] : circuitThroughHost(elements, part);
  return link?.kind === "service_link" && isLiveElement(link) && link.trade === "electrical" && link.role === "branch" ? link : undefined;
}

/** A control signal can cross circuits. A separate controller supply powers
 * the controller alone, never a connected or still unpowered load. Keep each
 * modeled branch once even when two feeds share a panel or a display name. */
export function lightingZonePower(elements: Elements, controllers: PartInstance[], loads: PartInstance[], constantHot: boolean) {
  const branches = (parts: PartInstance[]) => {
    const links = new Map<string, NonNullable<ReturnType<typeof controlBranch>>>();
    for (const part of parts) {
      const link = controlBranch(elements, part, constantHot);
      if (link) links.set(link.id, link);
    }
    return links;
  };
  const feeds = branches(loads.length ? loads : controllers);
  const controls = loads.length ? [...branches(controllers).values()].filter(link => !feeds.has(link.id)) : [];
  return { feeds: [...feeds.values()], controls };
}

interface LightingZone {
  key: string;
  leg: string;
  controllers: PartInstance[];
  loads: PartInstance[];
  constantHot: boolean;
}

/** Schedules and control diagrams share actual switch groups with the plan.
 * Keep unrelated constant-hot circuits separate even if all are marked EM. */
export function lightingZones(elements: Elements, excluded: ReadonlySet<string> = new Set()): LightingZone[] {
  const legs = new Map<string, { controllers: PartInstance[]; loads: PartInstance[] }>();
  const emergency = new Map<string, PartInstance[]>();
  for (const part of elementsOfKind(elements, "part")) {
    if (!isLiveElement(part) || part.planned !== undefined) continue;
    const type = elements[part.typeId];
    if (type?.kind !== "part_type" || !isLiveElement(type)) continue;
    const category = type.definition.category;
    if (category !== "lighting_fixture" && category !== "electrical_device" && category !== "mechanical_equipment") continue;
    const leg = switchedLegOf(part, type);
    if (category === "mechanical_equipment" && (!leg || !isPlanSwitchLoad(elements, part, type))) continue;
    if (leg) {
      const group = legs.get(leg) ?? { controllers: [], loads: [] };
      if (isLightingController(part, type)) group.controllers.push(part);
      else group.loads.push(part);
      legs.set(leg, group);
    } else if (!excluded.has(part.id) && category === "lighting_fixture" && readControlEmergencyMode(part, type) === "unswitched") {
      const key = controlBranch(elements, part, true)?.id ?? "";
      const loads = emergency.get(key) ?? [];
      loads.push(part);
      emergency.set(key, loads);
    }
  }
  const zones: LightingZone[] = [];
  for (const [leg, bucket] of [...legs].sort(([a], [b]) => a.localeCompare(b))) {
    // Group before filtering. Hiding one lamp and an unrelated switch must
    // never forge a low-voltage signal path between two remaining circuits.
    // Uncontrolled loads with an explicit zone share a schedule card, never a
    // switched path. The diagram retains one independent tap per source.
    const groups = bucket.controllers.length ? switchGroups(elements, bucket.controllers, bucket.loads)
      : [{ ctrls: [], loads: bucket.loads, split: false }];
    for (const group of groups) {
      const ctrls = group.ctrls.filter(p => !excluded.has(p.id));
      const loads = group.loads.filter(p => !excluded.has(p.id));
      const first = ctrls[0] ?? loads[0];
      if (!first) continue;
      const key = group.split ? JSON.stringify([leg, switchedBranchOf(elements, first)]) : leg;
      zones.push({ key, leg, controllers: ctrls, loads, constantHot: false });
    }
  }
  for (const [id, loads] of [...emergency].sort(([a], [b]) => a.localeCompare(b))) {
    const key = emergency.size === 1 && !legs.has("em_unswitched") ? "em_unswitched" : JSON.stringify(["em_unswitched", id]);
    zones.push({ key, leg: "EM", controllers: [], loads, constantHot: true });
  }
  return zones;
}
