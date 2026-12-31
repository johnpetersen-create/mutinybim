// SPDX-License-Identifier: Apache-2.0
import {
  connectorRoleOf, elementsOfKind, isLiveElement, leafSpaceIndex, runNodeConnected, orderedPartSections, partNode, runNeighbours,
  spaceAreaM2, spaceAt, zoneSpaceIds, zonesServedBy,
  isPlaced,
  type ElementId, type ModelState, type PartConnector, type PartInstance, type PartTypeDefinition, type ServiceLink,
} from "@permitzip/bim-kernel";
import { readHvacProductData } from "@permitzip/bim-pack-thermal";
import { convert, to } from "@permitzip/bim-units";
import { resolveAirTerminalFlow } from "../air-terminal-flow";
import { partAirStreamsOf } from "../balance/pressurization";
import { returnOpensToPlenum } from "../units/unit-description";

const cfm = (m3s: number | undefined) => m3s === undefined ? null : convert(m3s, "m3/s", "cfm");
type AirStream = "supply_air" | "return_air" | "exhaust_air";

/** Only allocate a known surplus when the whole set of served spaces and connected outlets can be located. */
function assumedFlows(
  elements: ModelState["elements"], unitId: ElementId, residual: number | null,
  outlets: readonly { spaceId: ElementId | null }[],
): Array<{ spaceId: ElementId; cfm: number }> {
  if (residual === null || !Number.isFinite(residual) || residual <= 0) return [];
  const leaves = leafSpaceIndex(elements);
  const served = new Set<ElementId>();
  for (const zone of zonesServedBy(elements, unitId)) {
    if (!isLiveElement(zone)) continue;
    const members = zoneSpaceIds(zone);
    if (!members.length) return [];
    for (const id of members) {
      if (!isLiveElement(elements[id])) return [];
      const rooms = leaves(id);
      if (!rooms.length) return [];
      for (const room of rooms) served.add(room);
    }
  }
  for (const id of new Set(outlets.map(o => o.spaceId))) {
    if (id === null || !served.delete(id)) return [];
  }
  const areas = new Map<ElementId, number>();
  let total = 0;
  for (const id of [...served].sort()) {
    const space = elements[id];
    if (space?.kind !== "space" || !isLiveElement(space)) return [];
    const area = spaceAreaM2(elements, space);
    if (area === null || !Number.isFinite(area) || area <= 0) return [];
    areas.set(id, area);
    total += area;
  }
  if (!Number.isFinite(total) || total <= 0) return [];
  return [...areas].map(([spaceId, area]) => ({ spaceId, cfm: residual * (area / total) }));
}

/** Compare the rating with physical supply outlets. Report floor-area estimates separately. */
export function supplyReview(elements: ModelState["elements"], part: PartInstance, def: PartTypeDefinition, trace: ReturnType<typeof traceAirflow>) {
  const data = readHvacProductData({ def, values: part.values, sections: orderedPartSections(def.sections) });
  const ratedCfm = cfm(data.airflowM3s?.value);
  const outdoorCfm = cfm(data.outdoorAirM3s?.value);
  const { outlets, connectedCfm } = terminalFlows(elements, trace.supply);
  const returns = terminalFlows(elements, trace.returnAir);
  const differenceCfm = ratedCfm !== null && connectedCfm !== null ? ratedCfm - connectedCfm : null;
  const assumed = assumedFlows(elements, part.id, differenceCfm, outlets);
  return { ratedCfm, outdoorCfm, connectedCfm, differenceCfm, outlets, assumed,
    returnCfm: returns.connectedCfm, grilles: returns.outlets };
}

/** Drawings and test records depend on these two networks, including their systems and part types. */
export function traceAirflow(elements: ModelState["elements"], part: PartInstance, def: PartTypeDefinition) {
  const reads = new Set<ElementId>();
  const supply = traceTerminals(elements, part, def, "supply_air", reads);
  const returnAir = returnOpensToPlenum(part, def) ? plenumGrilles(elements, part, reads) : traceTerminals(elements, part, def, "return_air", reads);
  return { reads, supply, returnAir };
}

interface Trace {
  readonly kind: AirStream;
  readonly visited: ReadonlySet<string>;
  readonly terminals: ReadonlyMap<ElementId, PartInstance>;
  /** Watch for placement on drawings only. These aren't part of the commissioned air path. */
  readonly placementReads?: readonly ElementId[];
  /** False: something on the way could not be followed, so a total would be wrong. */
  readonly complete: boolean;
}

/**
 * The grilles whose air reaches a unit through the ceiling plenum: return grilles in the rooms it serves, with
 * nothing on their necks. No duct says which unit they belong to, so a room with a second unit is left unknown.
 */
function plenumGrilles(elements: ModelState["elements"], part: PartInstance, reads: Set<ElementId>): Trace {
  const leaves = leafSpaceIndex(elements);
  const served = new Set<ElementId>();
  for (const zone of zonesServedBy(elements, part.id).filter(isLiveElement)) {
    reads.add(zone.id);
    for (const room of zoneSpaceIds(zone).flatMap(leaves)) served.add(room);
  }
  const visited = new Set<string>();
  const terminals = new Map<ElementId, PartInstance>();
  const placementReads: ElementId[] = [];
  if (!served.size) return { kind: "return_air", visited, terminals, complete: false, placementReads };
  let complete = true;
  for (const zone of elementsOfKind(elements, "zone")) {
    if (!isLiveElement(zone) || !zone.servedBy || zone.servedBy === part.id) continue;
    if (zoneSpaceIds(zone).flatMap(leaves).some(room => served.has(room))) complete = false;
  }
  for (const el of elementsOfKind(elements, "part")) {
    const type = isLiveElement(el) ? elements[el.typeId] : undefined;
    if (type?.kind !== "part_type" || type.definition.category !== "air_terminal") continue;
    const necks = type.definition.connectors.filter(c => c.domain === "duct" && c.systemKind === "return_air" && !c.openAsDesigned && !el.links?.[c.id]);
    if (!necks.length) continue;
    if (!isPlaced(el)) {
      // A planned grille can be placed in any served room. Its placeholder
      // has no location, and placement changes just the grille itself.
      placementReads.push(el.id);
      continue;
    }
    const room = spaceAt(elements, el.levelId, el.position);
    if (!room || !served.has(room.id)) continue;
    // Drawings and commissioning both depend on restoration of a placed grille's type.
    reads.add(el.typeId);
    if (!isLiveElement(type)) continue;
    reads.add(el.id).add(room.id);
    for (const c of necks) visited.add(partNode(el.id, c.id));
    terminals.set(el.id, el);
  }
  return { kind: "return_air", visited, terminals, complete, placementReads };
}

function traceTerminals(elements: ModelState["elements"], part: PartInstance, def: PartTypeDefinition, kind: AirStream, reads: Set<ElementId>, discharge = false): Trace {
  const matches = (c: PartConnector) => c.domain === "duct" && c.systemKind === kind;
  const direction = kind === "supply_air" || discharge ? "out" : "in";
  const visited = new Set<string>();
  const terminals = new Map<ElementId, PartInstance>();
  const pending = def.connectors.filter(c => {
    if (!matches(c) || c.flowDirection !== direction) return false;
    if (!discharge || part.links?.[c.id]) return true;
    // Only a free discharge can vent directly. The fan's own setting takes precedence over its type.
    const placed = part.connectorDispositions?.[c.id];
    return placed ? placed.status !== "open_as_designed" : !c.openAsDesigned;
  }).map(c => partNode(part.id, c.id));
  let complete = pending.length > 0;
  while (pending.length) {
    const node = pending.pop();
    if (node === undefined) break;
    if (visited.has(node)) continue;
    visited.add(node);
    const hash = node.indexOf("#");
    const el = elements[hash < 0 ? node : node.slice(0, hash)];
    if (el) reads.add(el.id);
    if (!el || !isLiveElement(el)) {
      complete = false;
      continue;
    }
    if (!runNodeConnected(elements, node)) complete = false;
    if (el.kind === "run_segment" || el.kind === "run_fitting") {
      reads.add(el.systemId);
      const system = elements[el.systemId];
      if (system?.kind !== "mep_system" || !isLiveElement(system) || system.systemKind !== kind) {
        complete = false;
        continue;
      }
    } else if (el.kind === "part") {
      reads.add(el.typeId);
      const type = elements[el.typeId];
      const port = hash < 0 ? "" : node.slice(hash + 1);
      if (type?.kind !== "part_type" || !isLiveElement(type) || !type.definition.connectors.some(c => c.id === port && matches(c))) {
        complete = false;
        continue;
      }
      if (el.id !== part.id) {
        const role = connectorRoleOf(elements, el, port);
        // A discharge hood terminates the separate outward path. Never add its flow to the room grilles.
        const end = discharge
          ? type.definition.category === "duct_accessory" && type.definition.connectors.some(c => c.id === port && c.flowDirection === "in")
          : type.definition.category === "air_terminal";
        if (role === "load" && end) {
          terminals.set(el.id, el);
          continue;
        }
        // A second source shares the outlets. A non-terminal load cannot be counted as a room outlet.
        if (role !== "passthrough") {
          complete = false;
          continue;
        }
      }
    } else {
      complete = false;
      continue;
    }
    const neighbours = runNeighbours(elements, node);
    if (!neighbours.length) complete = false;
    pending.push(...neighbours);
  }
  return { kind, visited, terminals, complete };
}

function terminalFlows(elements: ModelState["elements"], trace: Trace) {
  const outlets: Array<{ id: ElementId; levelId: ElementId; mark: string; cfm: number | null; spaceId: ElementId | null }> = [];
  let complete = trace.complete;
  let total = 0;
  for (const terminal of trace.terminals.values()) {
    // A service link survives unplacement. Its member has no physical outlet until placed again.
    if (!isPlaced(terminal)) {
      complete = false;
      continue;
    }
    const { id, mark, levelId, position } = terminal;
    const result = resolveAirTerminalFlow(elements, id);
    // A room-facing opening is not another duct collar. Count only complete, connected necks of this service.
    const necks = result.connectors.filter(c => c.role === trace.kind && !c.openAsDesigned);
    let flow: number | null = result.usable && necks.length ? 0 : null;
    for (const neck of necks) {
      if (flow === null || neck.flowM3s === null || !neck.connectorId || !trace.visited.has(partNode(id, neck.connectorId))) {
        flow = null;
        break;
      }
      flow += to(neck.flowM3s, "cfm");
    }
    if (flow === null) complete = false;
    else total += flow;
    const room = spaceAt(elements, levelId, position);
    outlets.push({ id, levelId, mark: mark || id, cfm: flow, spaceId: room && isLiveElement(room) ? room.id : null });
  }
  outlets.sort((a, b) => a.id.localeCompare(b.id));
  const connectedCfm = complete && outlets.length ? total : null;
  return { outlets, connectedCfm };
}

/** The room-side total is distinct from the fan rating used in design cases. The
 * discharge hood is a separate path, never an extra room grille. */
function traceExhaust(elements: ModelState["elements"], fanId: string) {
  const reads = new Set<ElementId>();
  const part = elements[fanId];
  const type = part?.kind === "part" ? elements[part.typeId] : undefined;
  if (part?.kind !== "part" || !isLiveElement(part) || type?.kind !== "part_type" || !isLiveElement(type)) {
    return { reads, connectedCfm: null, outlets: [] };
  }
  reads.add(part.id);
  reads.add(type.id);
  const def = type.definition;
  const inlet = traceTerminals(elements, part, def, "exhaust_air", reads);
  const { outlets, connectedCfm } = terminalFlows(elements, inlet);
  // Integral roof fans may have no discharge duct to trace. Any duct that leaves the fan must reach a hood.
  const discharge = traceTerminals(elements, part, def, "exhaust_air", reads, true);
  const complete = discharge.visited.size === 0 || (discharge.complete && discharge.terminals.size > 0);
  return { reads, outlets, connectedCfm: complete ? connectedCfm : null };
}

export interface SupplyOutlets {
  readonly outlets: ReturnType<typeof terminalFlows>["outlets"];
  readonly reads: ReadonlySet<ElementId>;
}

const supplyOutlets = new WeakMap<ModelState["elements"], Map<string, SupplyOutlets>>();

/** Every link that says a unit supplies something, by the unit. */
const supplyLinks = new WeakMap<ModelState["elements"], ReadonlyMap<string, readonly ServiceLink[]>>();
function supplyLinksOf(elements: ModelState["elements"], sourceId: string): readonly ServiceLink[] {
  let bySource = supplyLinks.get(elements);
  if (!bySource) {
    const found = new Map<string, ServiceLink[]>();
    for (const link of elementsOfKind(elements, "service_link")) {
      const source = elements[link.source.elementId];
      const type = source?.kind === "part" && isLiveElement(source) ? elements[source.typeId] : undefined;
      const port = type?.kind === "part_type" && isLiveElement(type) ? type.definition.connectors.find(c => c.id === link.source.port) : undefined;
      if (!isLiveElement(link) || port?.domain !== "duct" || port.systemKind !== "supply_air") continue;
      found.set(link.source.elementId, [...(found.get(link.source.elementId) ?? []), link]);
    }
    supplyLinks.set(elements, (bySource = found));
  }
  return bySource.get(sourceId) ?? [];
}

/** Diffusers a unit is said to supply without a drawn duct. A return grille on the same link gives air to the ceiling, so it isn't one. */
function linkedOutlets(elements: ModelState["elements"], unitId: string, drawn: ReadonlySet<string>, reads: Set<ElementId>) {
  const terminals = new Map<ElementId, PartInstance>();
  const visited = new Set<string>();
  for (const link of supplyLinksOf(elements, unitId)) {
    reads.add(link.id);
    for (const { elementId, connector } of link.members) {
      const member = elements[elementId];
      const type = member?.kind === "part" ? elements[member.typeId] : undefined;
      if (member?.kind !== "part" || !isLiveElement(member) || type?.kind !== "part_type" || type.definition.category !== "air_terminal") continue;
      if (drawn.has(member.id)) continue;
      reads.add(member.id).add(member.typeId);
      if (!isLiveElement(type)) continue;
      // Only a neck that takes supply air in makes a terminal a supply outlet. Many diffusers' necks state no direction.
      const necks = type.definition.connectors.filter(c => c.domain === "duct" && c.systemKind === "supply_air" && c.flowDirection !== "out" && connectorRoleOf(elements, member, c.id) === "load");
      // One air link can carry supply and return, and each member's connector says which.
      const linkedAt = type.definition.connectors.find(c => c.id === connector);
      if (necks.length === 0 || (linkedAt?.domain === "duct" && linkedAt.systemKind !== "supply_air")) continue;
      terminals.set(member.id, member);
      // Only the neck the link names carries this air. Another neck, or a link to the room side, leaves the airflow unknown.
      if (linkedAt && necks.includes(linkedAt)) visited.add(partNode(member.id, linkedAt.id));
    }
  }
  return terminalFlows(elements, { kind: "supply_air", visited, terminals, complete: true }).outlets;
}

/** The supply diffusers a unit's ducts or links reach, each with its room and airflow. One trace per unit and model state. */
export function supplyOutletsOf(elements: ModelState["elements"], unitId: string): SupplyOutlets {
  let units = supplyOutlets.get(elements);
  if (!units) supplyOutlets.set(elements, (units = new Map<string, SupplyOutlets>()));
  const kept = units.get(unitId);
  if (kept) return kept;
  const source = elements[unitId];
  const part = source?.kind === "part" && isLiveElement(source) ? source : undefined;
  const type = part && elements[part.typeId];
  const reads = new Set<ElementId>();
  if (part) reads.add(part.id).add(part.typeId);
  const trace = part && type?.kind === "part_type" && isLiveElement(type)
    ? traceTerminals(elements, part, type.definition, "supply_air", reads) : null;
  const ducted = trace ? terminalFlows(elements, trace).outlets : [];
  const linked = trace ? linkedOutlets(elements, unitId, new Set(ducted.map(o => o.id)), reads) : [];
  const found: SupplyOutlets = { outlets: [...ducted, ...linked], reads };
  units.set(unitId, found);
  return found;
}

const exhaustPaths = new WeakMap<ModelState["elements"], Map<string, ReturnType<typeof traceExhaust>>>();

/** One trace per fan and model state, including when several units release a shared fan. */
export function exhaustPathOf(elements: ModelState["elements"], fanId: string) {
  let paths = exhaustPaths.get(elements);
  if (!paths) exhaustPaths.set(elements, (paths = new Map<string, ReturnType<typeof traceExhaust>>()));
  let path = paths.get(fanId);
  if (!path) paths.set(fanId, (path = traceExhaust(elements, fanId)));
  return path;
}

export interface RoomExhaust {
  /** What the counted grilles take from the room, cfm. */
  readonly cfm: number;
  /** The fans that take it, each with its grilles in the room. */
  readonly by: readonly { readonly fanId: ElementId; readonly fan: string; readonly cfm: number; readonly grilles: readonly string[] }[];
  /** Exhaust grilles in the room that aren't counted, and why, in words. */
  readonly uncounted: readonly string[];
}

export interface DrawnExhaust {
  readonly rooms: ReadonlyMap<ElementId, RoomExhaust>;
  /** Every fan with a grille on its ducts. Its air goes by `rooms` alone, credited there or not, never by its own airflow too. */
  readonly fans: ReadonlySet<ElementId>;
}

const roomExhausts = new WeakMap<ModelState["elements"], DrawnExhaust>();

/**
 * The exhaust drawn for each room by itself: the grilles standing in it whose ducts reach a fan and the fan's
 * discharge, at their own airflow. A grille with no airflow, no fan or a path with a gap counts for nothing, and so
 * do the grilles of a fan that states less than they add up to.
 */
export function exhaustByRoom(elements: ModelState["elements"]): DrawnExhaust {
  const kept = roomExhausts.get(elements);
  if (kept) return kept;
  const rooms = new Map<ElementId, { cfm: number; by: RoomExhaust["by"][number][]; uncounted: string[] }>();
  const roomOf = (id: ElementId) => {
    let room = rooms.get(id);
    if (!room) rooms.set(id, (room = { cfm: 0, by: [], uncounted: [] }));
    return room;
  };
  const exhausts = (def: PartTypeDefinition, more: (c: PartConnector) => boolean) => def.connectors.some(c => c.domain === "duct" && c.systemKind === "exhaust_air" && more(c));
  const reached = new Set<ElementId>();
  const fans = new Set<ElementId>();
  const parts = elementsOfKind(elements, "part").flatMap(part => {
    const type = isLiveElement(part) ? elements[part.typeId] : undefined;
    return type?.kind === "part_type" && isLiveElement(type) ? [{ part, def: type.definition }] : [];
  });
  for (const { part, def } of parts) {
    if (def.category !== "mechanical_equipment" || !exhausts(def, c => c.flowDirection === "in")) continue;
    const { outlets, connectedCfm } = exhaustPathOf(elements, part.id);
    const fan = part.mark || part.id;
    const rated = partAirStreamsOf(elements, part).find((s) => s.role === "exhaust")?.cfm ?? null;
    const byRoom = new Map<ElementId, typeof outlets>();
    if (outlets.length > 0) fans.add(part.id);
    for (const o of outlets) {
      reached.add(o.id);
      if (o.spaceId !== null) byRoom.set(o.spaceId, [...(byRoom.get(o.spaceId) ?? []), o]);
    }
    for (const [spaceId, found] of byRoom) {
      const room = roomOf(spaceId);
      const silent = found.filter(o => o.cfm === null);
      if (silent.length > 0) room.uncounted.push(`${silent.map(o => o.mark).join(", ")} ${silent.length === 1 ? "has" : "have"} no usable exhaust airflow`);
      else if (connectedCfm === null) room.uncounted.push(`the path from ${found.map(o => o.mark).join(", ")} through ${fan} to its discharge isn't complete`);
      else if (rated !== null && rated + 0.5 < connectedCfm) room.uncounted.push(`${fan} states ${Math.round(rated)} cfm and its grilles add up to ${Math.round(connectedCfm)} cfm`);
      else {
        const taken = found.reduce((a, o) => a + (o.cfm ?? 0), 0);
        room.cfm += taken;
        room.by.push({ fanId: part.id, fan, cfm: taken, grilles: found.map(o => o.mark) });
      }
    }
  }
  for (const { part, def } of parts) {
    if (def.category !== "air_terminal" || !isPlaced(part) || reached.has(part.id) || !exhausts(def, c => connectorRoleOf(elements, part, c.id) === "load")) continue;
    const room = spaceAt(elements, part.levelId, part.position);
    if (room && isLiveElement(room)) roomOf(room.id).uncounted.push(`${part.mark || part.id} isn't connected to an exhaust fan`);
  }
  const drawn: DrawnExhaust = { rooms, fans };
  roomExhausts.set(elements, drawn);
  return drawn;
}

export function exhaustIssue(path: ReturnType<typeof exhaustPathOf>, rated: number | null, spaces: ReadonlySet<string>) {
  if (path.connectedCfm === null || path.outlets.some(o => !o.spaceId || !spaces.has(o.spaceId))) {
    return "Trace the exhaust grilles in served spaces and the fan discharge before verifying air balance.";
  }
  if (rated === null || Math.abs(path.connectedCfm - rated) > 0.01) {
    return "Reconcile connected exhaust with the assigned exhaust fan airflow.";
  }
  return null;
}
