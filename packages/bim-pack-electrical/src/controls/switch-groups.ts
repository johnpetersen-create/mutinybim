import { paramValue, type BimElement, type PartInstance, type PartTypeElement } from "@permitzip/bim-kernel";
import { CONTROL_ZONE_PROTOCOLS, readControlProtocol, readSwitchLeg } from "./values";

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

export function isLowVoltageControl(elements: Elements, part: PartInstance): boolean {
  const type = elements[part.typeId];
  const proto = readControlProtocol(part, type?.kind === "part_type" ? type : null);
  return proto === "0-10v" || proto === "dali" || proto === "low_voltage";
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
  // A separately powered sensor can signal one lighting branch. Only infer
  // this when there is a controls-only feed and a loads-only feed. Cropping
  // two independent groups must never make them look like this case.
  const separateSignal = groups.size === 2 && controllers.every(part => isLowVoltageControl(elements, part))
    && [...groups.values()].some(g => g.ctrls.length && !g.loads.length)
    && [...groups.values()].some(g => g.loads.length && !g.ctrls.length)
    && ![...groups.keys()].some(hasHiddenPeer);
  if (groups.size <= 1 || separateSignal) return [{ ctrls: controllers, loads, split: false }];
  return [...groups.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([, g]) => ({ ...g, split: true }))
    .concat({ ...unassigned, split: true });
}
