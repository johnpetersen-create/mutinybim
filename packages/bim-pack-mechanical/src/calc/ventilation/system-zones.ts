// SPDX-License-Identifier: Apache-2.0
import {
  elementsOfKind,
  isLiveElement,
  leafSpaceIndex,
  livePartType,
  paramValue,
  resolveConnectors,
  spaceOf,
  spacesOfZone,
  zonesOfSpace,
  zonesServedBy,
  type BimElement,
  type ElementId,
  type PartInstance,
  type PartTypeDefinition,
  type Space,
  type Zone,
} from "@permitzip/bim-kernel";
import { convert, to } from "@permitzip/bim-units";
import { supplyOutletsOf } from "../../automation/airflow";
import { airSourceRole } from "../../connections/adapter";
import type { SpaceVentilation, VentilationReader, VentilationStandardId } from "./kernel-seam";

/**
 * Which rooms a unit supplies count as one ventilation zone, and how much of a
 * shared room is the unit's.
 *
 * A model zone is drawn for a thermostat or a unit, and can hold rooms the code
 * never counts together. A ventilation zone is one or more rooms with the same
 * use, occupant density, Ez and primary airflow per floor area (IMC 2021 202
 * "Zone", which says similar; ASHRAE 62.1-2019 3.1 "ventilation zone", which
 * says the same). Rooms that differ are each a zone of their own.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** A person: occupant counts are whole, so densities that differ by less than one are the same. */
const SAME_PEOPLE = 1;
/** Airflows are written in whole cfm. */
const SAME_CFM = 1;

type Mode = "cooling" | "heating";

/** A room's supply air from the unit (null: not known), and the unit's part of its outdoor air in each mode. */
interface RoomShare {
  readonly share: number;
  readonly heatingShare: number;
  readonly cfm: number | null;
  /** Why the unit's supply air there isn't known, in words. */
  readonly why: string | null;
  /** Another unit brings it outdoor air too, in either mode. */
  readonly shared: boolean;
}

export interface SystemRoom {
  readonly space: Space;
  /** The part of the room's outdoor air counted for this unit: 1 unless other units bring it outdoor air too and each one's supply there is known. */
  readonly share: number;
  /** This unit's part of all the supply air units bring the room, outdoor air or not. Null: not known. */
  readonly supplyShare: number | null;
  /** The same while heating. It differs only when a unit there states an outdoor airflow of its own for heating. */
  readonly heatingShare: number;
}

export interface SystemZone {
  readonly id: ElementId;
  readonly name: string;
  /** The model zone the rooms were drawn in. */
  readonly modelZone: Zone;
  readonly rooms: readonly SystemRoom[];
  /** The unit's supply air to these rooms, when it is known apart from what the model zone states. */
  readonly supplyCfm: number | null;
}

export interface SystemZones {
  readonly zones: readonly SystemZone[];
  /** What was split, shared or left whole, in words. */
  readonly notes: readonly string[];
  /** Why rooms that aren't one ventilation zone are still worked out as one. Null: every zone is one the code allows. */
  readonly lumped: string | null;
  /** A shared room's whole need is counted, because the units' shares aren't known. */
  readonly countedWhole: boolean;
  /** Why a shared room's whole need is counted while heating, in words. Null: every share is known. */
  readonly heatingCountedWhole: string | null;
  /** Some rooms differ only in airflow per floor area, so an engineer may still call them one zone (IMC: "similar"). */
  readonly similarApart: boolean;
}

export interface SystemZonesInput {
  readonly elements: Elements;
  readonly reader: VentilationReader;
  readonly standard: VentilationStandardId;
  readonly unitId: ElementId;
  readonly zones: readonly Zone[];
  /** The supply air stated for a model zone or a room by itself, cfm: a run's own figure or the zone's. */
  readonly statedCfm: (id: ElementId) => number | null;
  /** The supply diffusers standing in a room that no other unit's ducts feed. A null airflow: one states none. */
  readonly roomDiffusers: (spaceId: ElementId) => { readonly count: number; readonly cfm: number | null };
  /** The scheduled supply and outdoor airflow of a unit. */
  readonly unitAirflows: (unit: BimElement) => { readonly supplyCfm: number | null; readonly outdoorCfm: number | null; readonly heatingOutdoorCfm: number | null };
  /** A zone's own discharge airflow or recirculation is stated for the whole zone, so it can't be split. */
  readonly statesWholeZone: (zone: Zone) => boolean;
  /** Count rooms that differ only in airflow per floor area as one zone. */
  readonly joinSimilar?: boolean;
}

const list = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const markOf = (el: BimElement): string => ("mark" in el && typeof el.mark === "string" && el.mark.trim() !== "" ? el.mark.trim() : el.id);

function definitionOf(elements: Elements, part: PartInstance): PartTypeDefinition | null {
  return livePartType(elements, part)?.definition ?? null;
}

/** Air handlers and other sources with a supply outlet: the parts a diffuser's air can come from. */
const airSources = new WeakMap<Elements, readonly PartInstance[]>();
function airSourcesOf(elements: Elements): readonly PartInstance[] {
  let found = airSources.get(elements);
  if (!found) {
    found = elementsOfKind(elements, "part").filter((p) => {
      const def = definitionOf(elements, p);
      return def?.category === "mechanical_equipment" && airSourceRole(elements, p) !== null && def.connectors.some((c) => c.domain === "duct" && c.systemKind === "supply_air" && c.flowDirection === "out");
    });
    airSources.set(elements, found);
  }
  return found;
}

/** The air sources on each diffuser's ducts. */
const feeders = new WeakMap<Elements, ReadonlyMap<ElementId, ReadonlySet<ElementId>>>();

/** The air sources whose ducts end in a room, by the room the diffuser stands in. */
const sourcesByRoom = new WeakMap<Elements, ReadonlyMap<ElementId, ReadonlySet<PartInstance>>>();
function sourcesInRoom(elements: Elements, roomId: ElementId): ReadonlySet<PartInstance> | undefined {
  let rooms = sourcesByRoom.get(elements);
  if (!rooms) {
    const found = new Map<ElementId, Set<PartInstance>>();
    for (const source of airSourcesOf(elements)) {
      for (const { spaceId } of supplyOutletsOf(elements, source.id).outlets) if (spaceId !== null) found.set(spaceId, (found.get(spaceId) ?? new Set<PartInstance>()).add(source));
    }
    sourcesByRoom.set(elements, (rooms = found));
  }
  return rooms.get(roomId);
}

function feedersOf(elements: Elements, diffuserId: ElementId): ReadonlySet<ElementId> | undefined {
  let fed = feeders.get(elements);
  if (!fed) {
    const found = new Map<ElementId, Set<ElementId>>();
    for (const source of airSourcesOf(elements)) for (const o of supplyOutletsOf(elements, source.id).outlets) found.set(o.id, (found.get(o.id) ?? new Set<ElementId>()).add(source.id));
    feeders.set(elements, (fed = found));
  }
  return fed.get(diffuserId);
}

/** True when another unit's ducts end in this diffuser and this unit's don't, so its air isn't this system's. */
export function fedByOthers(elements: Elements, diffuserId: ElementId, unitId: ElementId): boolean {
  const by = feedersOf(elements, diffuserId);
  return by !== undefined && !by.has(unitId);
}

export const COUNTED_WHOLE = "A room that another unit supplies too is counted whole, because the units' shares aren't known.";

/** Splits what a unit supplies into the ventilation zones the code counts. */
export function systemZonesOf(input: SystemZonesInput): SystemZones {
  const { elements, reader, standard, unitId } = input;
  const unit = elements[unitId];
  const leaves = leafSpaceIndex(elements);
  const notes: string[] = [];
  const read = new Map<ElementId, SpaceVentilation | null>();
  const readOf = (id: ElementId): SpaceVentilation | null => {
    if (!read.has(id)) read.set(id, reader.space(elements, id));
    return read.get(id) ?? null;
  };
  const labelOf = (s: Space): string => readOf(s.id)?.label ?? s.id;
  const inRoom = (space: Space, at: ElementId | null): boolean => at !== null && (at === space.id || leaves(space.id).includes(at));

  /** The unit's supply air to one room: its own diffusers there, or a zone of its own that holds only that room. Null: not known, and why. */
  const supplyTo = (source: BimElement, space: Space): Pick<RoomShare, "cfm" | "why"> => {
    const traced = source.kind === "part" ? supplyOutletsOf(elements, source.id) : null;
    const mine = traced?.outlets.filter((o) => inRoom(space, o.spaceId)) ?? [];
    if (mine.length > 0) {
      const marks = (found: typeof mine): string => list(found.map((o) => o.mark));
      const silent = mine.filter((o) => o.cfm === null || o.cfm <= 0);
      // A diffuser two units blow through is neither one's alone.
      const joint = mine.filter((o) => (feedersOf(elements, o.id)?.size ?? 1) !== 1);
      const why = [
        ...(silent.length > 0 ? [`${marks(silent)} ${silent.length === 1 ? "has" : "have"} no usable supply airflow`] : []),
        ...(joint.length > 0 ? [`more than one unit supplies ${marks(joint)}`] : []),
      ].join(", and ");
      return why === "" ? { cfm: mine.reduce((a, o) => a + (o.cfm ?? 0), 0), why: null } : { cfm: null, why };
    }
    for (const z of zonesOfSpace(elements, space.id)) {
      if (z.servedBy !== source.id || !servedAirZone(z) || spacesOfZone(elements, z.id).length !== 1) continue;
      const stated = input.statedCfm(z.id);
      if (stated !== null && stated > 0) return { cfm: stated, why: null };
    }
    return { cfm: null, why: `${markOf(source)} has no supply diffuser there` };
  };
  /** A unit that states no airflow of its own for heating brings the same outdoor air in both modes. */
  const outdoorIn = (source: BimElement, mode: Mode): number | null => {
    const { outdoorCfm, heatingOutdoorCfm } = input.unitAirflows(source);
    return mode === "heating" && heatingOutdoorCfm !== null ? heatingOutdoorCfm : outdoorCfm;
  };
  /** True unless the model says the source has no outdoor air. */
  const bringsOutdoorAir = (source: BimElement, mode: Mode): boolean => {
    const outdoorCfm = outdoorIn(source, mode);
    if (outdoorCfm !== null) return outdoorCfm > 0;
    const def = source.kind === "part" ? definitionOf(elements, source) : null;
    return def === null || resolveConnectors(def, source.kind === "part" ? source.values : {}).some((c) => c.domain === "duct" && c.systemKind === "outside_air");
  };
  const allOutdoorAir = (source: BimElement, mode: Mode): boolean => {
    const { supplyCfm } = input.unitAirflows(source);
    const outdoorCfm = outdoorIn(source, mode);
    return supplyCfm !== null && outdoorCfm !== null && supplyCfm > 0 && outdoorCfm >= supplyCfm;
  };
  /** The other units that supply a room. */
  const othersIn = (space: Space): readonly BimElement[] => {
    const others = new Map<ElementId, BimElement>();
    for (const z of zonesOfSpace(elements, space.id)) {
      const other = servedAirZone(z) && z.servedBy !== unitId ? elements[z.servedBy] : undefined;
      if (other) others.set(other.id, other);
    }
    for (const at of new Set([space.id, ...leaves(space.id)])) {
      for (const source of sourcesInRoom(elements, at) ?? []) if (source.id !== unitId) others.set(source.id, source);
    }
    return [...others.values()];
  };
  /** False only for a part whose ducts are all for other air, such as an exhaust fan that a zone names as its unit. */
  const suppliesAir = (source: BimElement): boolean => {
    const ducts = (source.kind === "part" ? definitionOf(elements, source) : null)?.connectors.filter((c) => c.domain === "duct") ?? [];
    return ducts.length === 0 || ducts.some((c) => c.systemKind === "supply_air");
  };
  /** An outdoor air unit takes none of the room's air back, so supply airflow doesn't divide what leaves between it and one that does. */
  const supplyShareOf = (space: Space): number | null => {
    const others = othersIn(space).filter(suppliesAir);
    if (!unit || others.length === 0) return 1;
    const all = [unit, ...others];
    if ((["cooling", "heating"] as const).some((mode) => new Set(all.map((source) => allOutdoorAir(source, mode))).size > 1)) return null;
    const flows = all.map((source) => supplyTo(source, space).cfm);
    const total = flows.reduce<number | null>((a, f) => (a === null || f === null ? null : a + f), 0);
    const mine = flows[0] ?? null;
    return mine === null || total === null ? null : mine / total;
  };
  const own = supplyOutletsOf(elements, unitId);
  let countedWhole = false;
  let heatingCountedWhole: string | null = null;
  const percent = (share: number): string => `${Math.round(share * 1000) / 10}%`;
  /** The unit's part of a room's outdoor air in one mode, by the supply air of the units that bring outdoor air then. A string: why it isn't known. */
  const partOf = (space: Space, from: BimElement, sharing: readonly BimElement[], mode: Mode): number | string => {
    if (sharing.length === 0) return 1;
    // A unit that brings outdoor air only in the other mode has no part in this one. One that never brings any is still compared with its supply air's part.
    if (!bringsOutdoorAir(from, mode) && bringsOutdoorAir(from, mode === "cooling" ? "heating" : "cooling")) return 0;
    const sources = [from, ...sharing];
    if (new Set(sources.map((s) => allOutdoorAir(s, mode))).size > 1) return "one of them is an outdoor air unit, and supply airflow doesn't say how they divide it";
    const flows = sources.map((source) => supplyTo(source, space));
    const total = flows.reduce<number | null>((a, f) => (a === null || f.cfm === null ? null : a + f.cfm), 0);
    const mine = flows[0]?.cfm ?? null;
    return mine === null || total === null ? `the model doesn't say how much of the supply air there each one brings: ${[...new Set(flows.flatMap((f) => f.why ?? []))].join("; ")}` : mine / total;
  };
  /** The part while heating: the cooling part, until a unit there states an outdoor airflow of its own for heating. */
  const heatingPartOf = (space: Space, from: BimElement, others: readonly BimElement[], cooling: number | string): number | string => {
    const states = (source: BimElement): boolean => input.unitAirflows(source).heatingOutdoorCfm !== null;
    if (![from, ...others].some(states)) return cooling;
    const [room, mark] = [labelOf(space), markOf(from)];
    // `outdoor_cfm` alone doesn't say that another unit still brings outdoor air there while heating.
    const silent = others.filter((o) => !states(o) && bringsOutdoorAir(o, "cooling"));
    const sharing = others.filter((o) => bringsOutdoorAir(o, "heating"));
    const part = silent.length > 0
      ? `${list(silent.map(markOf))} ${silent.length === 1 ? "states" : "state"} no outdoor airflow for heating, so the units' shares while heating aren't known`
      : partOf(space, from, sharing, "heating");
    if (part === cooling) return part;
    if (typeof part === "string") notes.push(`While heating, the whole need of ${room} is counted for ${mark}, because ${part}.`);
    else if (part === 0) notes.push(`While heating, ${room} gets outdoor air from ${list(sharing.map(markOf))} and none from ${mark}, so none of the room's outdoor air is counted for ${mark} then.`);
    else if (sharing.length === 0) notes.push(`While heating, only ${mark} brings outdoor air to ${room}, so the room's whole need is counted for it then.`);
    else notes.push(`While heating, ${room} is shared with ${list(sharing.map(markOf))}. Of the supply air there from units that bring outdoor air then, ${mark} brings ${percent(part)}, so that part of the room's outdoor air is counted for it.`);
    return part;
  };
  const shares = new Map<ElementId, RoomShare>();
  const shareOf = (space: Space): RoomShare => {
    const known = shares.get(space.id);
    if (known) return known;
    const sources = othersIn(space);
    let answer: RoomShare = { share: 1, heatingShare: 1, cfm: null, why: null, shared: false };
    if (unit && sources.length > 0) {
      const sharing = sources.filter((o) => bringsOutdoorAir(o, "cooling"));
      const [room, mark, who] = [labelOf(space), markOf(unit), list(sharing.map(markOf))];
      const cooling = partOf(space, unit, sharing, "cooling");
      if (typeof cooling === "string") {
        countedWhole = true;
        notes.push(`${room} gets outdoor air from ${who} too. Its whole need is counted for ${mark}, because ${cooling}.`);
      } else if (cooling === 0) {
        notes.push(`${room} gets outdoor air from ${who}. ${mark} brings it none while cooling, so none of the room's outdoor air is counted for ${mark} then.`);
      } else if (sharing.length > 0) {
        notes.push(`${room} is shared with ${who}. ${mark} brings ${percent(cooling)} of the supply air there, so that part of the room's outdoor air is counted for it.`);
      }
      const heating = heatingPartOf(space, unit, sources, cooling);
      if (typeof heating === "string") heatingCountedWhole = heating === cooling ? COUNTED_WHOLE : `The whole need of ${room} is counted, because ${heating}.`;
      if (sources.some((o) => bringsOutdoorAir(o, "cooling") || bringsOutdoorAir(o, "heating"))) {
        answer = { share: typeof cooling === "string" ? 1 : cooling, heatingShare: typeof heating === "string" ? 1 : heating, ...supplyTo(unit, space), shared: true };
      }
    }
    shares.set(space.id, answer);
    return answer;
  };
  const roomOf = (space: Space): SystemRoom => ({ space, share: shareOf(space).share, heatingShare: shareOf(space).heatingShare, supplyShare: supplyShareOf(space) });

  const out: SystemZone[] = [];
  const lumped: string[] = [];
  let similarApart = false;
  for (const zone of input.zones) {
    const rooms = spacesOfZone(elements, zone.id);
    const whole = (supplyCfm: number | null = null): void => void out.push({ id: zone.id, name: zone.name, modelZone: zone, rooms: rooms.map(roomOf), supplyCfm });
    const needs = rooms.map((space) => ({ space, r: readOf(space.id) }));
    const std = (r: SpaceVentilation | null) => r?.standards[standard];
    // A room that can't be calculated leaves the zone without a total. The caller says which.
    if (needs.some(({ r }) => (std(r)?.voz ?? null) === null)) {
      whole();
      continue;
    }
    const needing = needs.filter(({ r }) => (std(r)?.voz ?? 0) > 0);
    if (needing.length <= 1) {
      whole(rooms.length === 1 && rooms[0] ? shareOf(rooms[0]).cfm : null);
      continue;
    }
    // The unit's supply air to a room. A shared room's comes only from this unit's own figure.
    const supplyOf = (space: Space): number | null => {
      const { cfm, shared } = shareOf(space);
      if (shared) return cfm;
      const diffusers = input.roomDiffusers(space.id);
      return input.statedCfm(space.id) ?? cfm ?? (diffusers.count > 0 ? diffusers.cfm : null);
    };
    const facts = needing.map(({ space, r }) => {
      const s = std(r);
      return {
        space,
        use: `${space.use?.libraryId ?? ""} ${space.use?.useId ?? ""}`,
        useName: r?.useName ?? "no use",
        ez: s?.ezCases ? `${s.ezCases.cooling.ez}/${s.ezCases.heating.ez}` : `${s ? to(s.ez.value, "1") : 1}`,
        people: s?.rp ? (r?.occupants ?? 0) : 0,
        areaFt2: r?.areaM2 == null ? 0 : convert(r.areaM2, "m2", "ft2"),
        supplyCfm: supplyOf(space),
      };
    });
    const area = facts.reduce((a, f) => a + f.areaFt2, 0);
    const even = (of: (f: (typeof facts)[number]) => number, within: number): boolean => {
      const rate = area > 0 ? facts.reduce((a, f) => a + of(f), 0) / area : 0;
      return facts.every((f) => Math.abs(of(f) - rate * f.areaFt2) <= within);
    };
    const uses = [...new Set(facts.map((f) => f.useName))];
    const differ = [
      ...(new Set(facts.map((f) => f.use)).size > 1 ? [`different uses (${list(uses)})`] : []),
      ...(new Set(facts.map((f) => f.ez)).size > 1 ? ["different Ez"] : []),
      ...(even((f) => f.people, SAME_PEOPLE) ? [] : ["different occupant densities"]),
    ];
    // A room that needs no outdoor air still takes primary air, which counts in Vps.
    const others = needs.filter(({ r }) => (std(r)?.voz ?? 0) <= 0).flatMap(({ space }) => {
      const supplyCfm = supplyOf(space);
      return supplyCfm !== null || input.roomDiffusers(space.id).count > 0 ? [{ space, supplyCfm }] : [];
    });
    const unstated = [...facts, ...others].filter((f) => f.supplyCfm === null || f.supplyCfm <= 0);
    if (differ.length === 0) {
      const sameAirflow = facts.some((f) => f.supplyCfm === null) || even((f) => f.supplyCfm ?? 0, SAME_CFM);
      if (sameAirflow || input.joinSimilar) {
        whole();
        continue;
      }
      similarApart = true;
      differ.push("different supply airflow for their floor area");
    }
    const total = [...facts, ...others].reduce((a, f) => a + (f.supplyCfm ?? 0), 0);
    const stated = input.statedCfm(zone.id);
    const reasons = [...new Set(unstated.flatMap((f) => shareOf(f.space).why ?? []))];
    const why = unstated.length > 0
      ? `the supply airflow of ${list(unstated.map((f) => labelOf(f.space)))} isn't stated${reasons.length > 0 ? ` (${reasons.join("; ")})` : ""}. Place supply diffusers with their airflow in each room`
      : stated !== null && Math.abs(stated - total) > SAME_CFM * (facts.length + others.length)
        ? "the zone's own supply airflow and its rooms' diffusers don't add up to the same number. Make them agree"
        : input.statesWholeZone(zone)
          ? "its discharge airflow or recirculation is stated for the whole zone. State it by room"
          : null;
    if (why !== null) {
      lumped.push(`${zone.name} holds rooms with ${list(differ)}, which the code doesn't count as one ventilation zone, and they can't be worked out one by one: ${why}.`);
      whole();
      continue;
    }
    notes.push(`${zone.name} holds rooms with ${list(differ)}, so each room is a ventilation zone of its own.`);
    for (const f of [...facts, ...others]) out.push({ id: f.space.id, name: labelOf(f.space), modelZone: zone, rooms: [roomOf(f.space)], supplyCfm: f.supplyCfm });
  }
  // A room in another unit's zone that this unit's diffusers reach as well.
  const inZones = new Set(input.zones.flatMap((z) => spacesOfZone(elements, z.id).flatMap((s) => [s.id, ...leaves(s.id)])));
  const extra = new Map<ElementId, { readonly space: Space; readonly zone: Zone }>();
  for (const { spaceId } of own.outlets) {
    if (spaceId === null || inZones.has(spaceId)) continue;
    const space = elements[spaceId];
    const zone = zonesOfSpace(elements, spaceId).find(servedAirZone);
    if (space?.kind === "space" && zone) extra.set(spaceId, { space, zone });
  }
  for (const { space, zone } of extra.values()) {
    const { cfm } = shareOf(space);
    out.push({ id: space.id, name: labelOf(space), modelZone: zone, rooms: [roomOf(space)], supplyCfm: cfm });
  }
  return { zones: out, notes: [...new Set(notes)], lumped: lumped.length > 0 ? lumped.join(" ") : null, countedWhole, heatingCountedWhole, similarApart };
}

export function servedAirZone(zone: Zone): zone is Zone & { readonly servedBy: ElementId; readonly purpose: "thermal" | "ventilation" } {
  return !!zone.servedBy && (zone.purpose === "thermal" || zone.purpose === "ventilation");
}

/** Equipment may also serve overlapping zones such as a fire area. Only its air zones contribute to ventilation. */
export function servedAirZonesOf(elements: Elements, unitId: ElementId): Zone[] {
  return zonesServedBy(elements, unitId).filter(servedAirZone);
}

function readPartText(def: PartTypeDefinition | null, part: PartInstance, name: string): string | null {
  if (def) {
    try {
      const v = paramValue(def, part.values, name);
      if (typeof v === "string" && v.trim() !== "") return v.trim();
    } catch {
      // fall through to instance values
    }
  }
  const raw = part.values[name];
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
}

export function isSupplyAirTerminal(def: PartTypeDefinition | null, part: PartInstance): boolean {
  if (def) {
    if (def.category !== "air_terminal") return false;
    try {
      const ducts = resolveConnectors(def, part.values).filter((c) => c.domain === "duct");
      if (ducts.length > 0) return ducts.some((c) => c.systemKind === "supply_air");
    } catch {
      // fall through to connector definitions
    }
    const rawDucts = def.connectors.filter((c) => c.domain === "duct");
    if (rawDucts.length > 0) return rawDucts.some((c) => c.systemKind === "supply_air");
    return true;
  }
  // Minimal model without a PartTypeElement: recognise explicit supply_cfm/airflow when not exhaust/return.
  if (part.values.exhaust_cfm !== undefined || part.values.return_cfm !== undefined) return false;
  return part.values.supply_cfm !== undefined || part.values.airflow !== undefined;
}

/** Fallback zone names or IDs, read the same way for the airflow and the table's dependencies. */
export function terminalZoneNames(def: PartTypeDefinition | null, part: PartInstance): readonly string[] {
  const names: string[] = [];
  for (const key of ["zone", "serves_zone", "serves"]) {
    const named = readPartText(def, part, key);
    if (named) names.push(named.toLowerCase());
  }
  return names;
}

/** Everything a unit's comparison reads in the model: its zones and rooms, the diffusers there, and the ducts and other units that supply them. */
export function systemZoneReads(elements: Elements, unitId: ElementId): readonly ElementId[] {
  const own = supplyOutletsOf(elements, unitId);
  const out = new Set<ElementId>(own.reads);
  const leaves = leafSpaceIndex(elements);
  const rooms = new Set<ElementId>();
  const addRoom = (id: ElementId): void => {
    rooms.add(id);
    const space = elements[id];
    if (space?.kind === "space" && space.bounds.kind === "rooms") for (const r of space.bounds.roomIds) out.add(r);
  };
  const names = new Set<string>();
  for (const zone of zonesServedBy(elements, unitId)) {
    out.add(zone.id); // A change of purpose can bring this zone into the calculation.
    if (!servedAirZone(zone)) continue;
    names.add(zone.name.trim().toLowerCase()).add(zone.id.toLowerCase());
    for (const s of spacesOfZone(elements, zone.id)) for (const id of [s.id, ...leaves(s.id)]) addRoom(id);
  }
  for (const o of own.outlets) if (o.spaceId !== null) addRoom(o.spaceId);
  // The same source can reach multiple rooms and named terminals. Read its path once.
  const watched = new Set<ElementId>([unitId]);
  const watchSource = (id: ElementId): void => {
    if (watched.has(id)) return;
    watched.add(id);
    for (const read of supplyOutletsOf(elements, id).reads) out.add(read);
  };
  for (const id of rooms) {
    out.add(id);
    for (const zone of zonesOfSpace(elements, id)) {
      out.add(zone.id);
      const unit = servedAirZone(zone) ? elements[zone.servedBy] : undefined;
      if (unit) out.add(unit.id);
      if (unit?.kind === "part") out.add(unit.typeId);
    }
    for (const source of sourcesInRoom(elements, id) ?? []) watchSource(source.id);
  }
  for (const part of elementsOfKind(elements, "part")) {
    const type = elements[part.typeId];
    // Track an absent type too. Restoring it alone can add a source or diffuser to the room index.
    const def = type?.kind === "part_type" ? type.definition : null;
    if (!def) {
      out.add(part.id).add(part.typeId);
      // The minimal-model fallback still reads the terminal's label and location.
      if (!isSupplyAirTerminal(null, part)) continue;
    }
    // A duct-only source disappears from the room index until its type is restored.
    // Watch the type once, even when no zone names the unit.
    if (def?.category === "mechanical_equipment" && !isLiveElement(type) && !out.has(part.typeId)
      && def.connectors.some(c => c.domain === "duct" && c.systemKind === "supply_air" && c.flowDirection === "out")) {
      out.add(part.typeId);
    }
    if (def && def.category !== "air_terminal") continue;
    const at = spaceOf(elements, part.id);
    if (at && rooms.has(at.id)) out.add(part.id).add(part.typeId);
    else if (terminalZoneNames(def, part).some(name => names.has(name)) && isSupplyAirTerminal(def, part)) {
      out.add(part.id).add(part.typeId);
      // An existing supply link can exclude the diffuser without a shared room.
      for (const sourceId of feedersOf(elements, part.id) ?? []) watchSource(sourceId);
      // Moving the diffuser into a served room or changing that room's zoning changes the fallback.
      if (at) {
        out.add(at.id);
        if (at.bounds.kind === "rooms") for (const room of at.bounds.roomIds) out.add(room);
        for (const zone of zonesOfSpace(elements, at.id)) out.add(zone.id);
      }
    }
  }
  return [...out];
}
