// SPDX-License-Identifier: Apache-2.0
import { leafSpaceIndex, orderedPartSections, paramValue, spacesOfZone, type BimElement, type ElementId, type Space, type Zone } from "@permitzip/bim-kernel";
import { coolingStageAirflowParam, ENERGY_CODE_PARAMS } from "@permitzip/bim-pack-thermal";
import { to } from "@permitzip/bim-units";
import { exhaustByRoom } from "../../automation/airflow";
import { pressurizationOf, type PressurizationContributor } from "../../balance/pressurization";
import type { VentilationReader, VentilationStandardId } from "./kernel-seam";
import { checkRecirculation, type RecirculationCheck, type RecirculationSpace, type RecirculationZone } from "./recirculation";
import { useRowCite, type VentilationUseRow } from "./space";
import type { SystemZone, SystemZones } from "./system-zones";

type Elements = Readonly<Record<string, BimElement>>;

export interface UnitRecirculationInput {
  readonly elements: Elements;
  readonly reader: VentilationReader & { useRowOf(space: Space): VentilationUseRow | null };
  readonly standard: VentilationStandardId;
  readonly unit: BimElement;
  readonly unitMark: string;
  readonly zones: readonly Zone[];
  /** The zones the outdoor air calculation used, and its supply air for each, by the zone's id. */
  readonly zoned: SystemZones;
  readonly supplyCfm: ReadonlyMap<string, number>;
  /** The zone's supply air was added up from its diffusers, and this room's don't state all of theirs. */
  readonly supplyUnstatedIn: (zone: Zone, space: Space) => boolean;
  readonly systemSupplyCfm: number;
  readonly unitOutdoorAirCfm: number | null;
}

const WHOLE = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const cfm = (v: number): string => `${WHOLE.format(v)} cfm`;
const list = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** Any lower speed a unit or a fan states, in words. Null: it states none. */
function lowerSpeedOf(elements: Elements, el: BimElement | undefined, mark: string): string | null {
  const type = el?.kind === "part" ? elements[el.typeId] : undefined;
  if (el?.kind !== "part" || type?.kind !== "part_type") return null;
  const read = (name: string): unknown => {
    const value = el.values[name];
    if (value !== undefined) return value;
    try {
      return paramValue(type.definition, el.values, name);
    } catch {
      return undefined;
    }
  };
  const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
  const stages: number[] = [];
  for (let n = 1; ; n += 1) {
    const flow = number(read(coolingStageAirflowParam(n)));
    if (flow === null) break;
    stages.push(flow);
  }
  const lowest = Math.min(...stages);
  if (stages.length > 1 && lowest < Math.max(...stages)) return `${mark} states ${cfm(lowest)} at its lowest cooling stage`;
  const low = number(read(ENERGY_CODE_PARAMS.fanLowSpeedPct));
  if (low !== null && low < 100) return `${mark} states a low fan speed of ${low}%`;
  const fans = orderedPartSections(type.definition.sections).filter((s) => s.role === "fan" || s.role === "powered_exhaust");
  const speeds = [read("fan_speeds"), ...fans.flatMap((s) => [s.params?.fan_speeds, s.params?.speeds])].map(number).find((v) => v !== null && v > 1);
  return speeds == null ? null : `${mark} states ${speeds} fan speeds`;
}

/**
 * Whether air from rooms that must be exhausted can come back in a unit's supply beyond their use's limit, by the
 * ventilation zones the outdoor air calculation uses. Null: the unit supplies no such room.
 */
export function unitRecirculation(input: UnitRecirculationInput): RecirculationCheck | null {
  const { elements, reader, standard, zoned } = input;
  const limitOf = (space: Space) => reader.useRowOf(space)?.recirculation;
  if (![...input.zones.flatMap((z) => spacesOfZone(elements, z.id)), ...zoned.zones.flatMap((z) => z.rooms.map((r) => r.space))].some(limitOf)) return null;
  const readSpace = (space: Space): RecirculationSpace => {
    const limit = limitOf(space);
    const read = limit ? reader.space(elements, space.id) : null;
    // The exhaust the governing standard asks for, else the one the library's own citation gives.
    const exhaust = read ? (read.standards[standard].exhaust ?? Object.values(read.standards).find((r) => r.exhaust !== null)?.exhaust ?? null) : null;
    return {
      spaceId: space.id,
      label: read?.label ?? space.id,
      useName: read?.useName ?? null,
      limit: limit ? { maxSupplyFraction: limit.maxSupplyFraction, cite: useRowCite(limit.cite) } : null,
      requiredExhaustCfm: exhaust === null ? null : to(exhaust, "cfm"),
    };
  };
  const supplyOf = (zone: SystemZone): number => input.supplyCfm.get(zone.id) ?? 0;
  const leaves = leafSpaceIndex(elements);
  const { rooms, fans } = exhaustByRoom(elements);
  // Fans drawn for one model zone alone: one shared by several zones isn't split between them, so it counts for none.
  // A fan with grilles goes by the rooms they stand in alone, even when those can't be credited.
  const zoneFans = new Map<string, { readonly fan: PressurizationContributor; readonly cfm: number }[]>();
  for (const c of pressurizationOf(elements).contributors) {
    const zoneId = c.zoneIds.length === 1 ? c.zoneIds[0] : undefined;
    if (c.role !== "exhaust" || c.value === null || zoneId === undefined || fans.has(c.partId)) continue;
    zoneFans.set(zoneId, [...(zoneFans.get(zoneId) ?? []), { fan: c, cfm: to(c.value, "cfm") }]);
  }
  const fansOf = (zoneId: string): number => (zoneFans.get(zoneId) ?? []).reduce((a, f) => a + f.cfm, 0);
  const foundIn = (space: Space) => [...new Set([space.id, ...leaves(space.id)])].flatMap((id) => rooms.get(id) ?? []);
  const tracedIn = (space: Space): number => foundIn(space).reduce((a, r) => a + r.cfm, 0);
  const creditedFans = new Map<ElementId, string>();
  const creditZoneFans = (zoneId: string): void => {
    for (const { fan } of zoneFans.get(zoneId) ?? []) creditedFans.set(fan.partId, fan.label);
  };

  /** One room worked out by itself: its own supply air, and this unit's part of the exhaust drawn for it. */
  const roomZone = (zone: SystemZone, space: Space, supplyShare: number | null): RecirculationZone => {
    const read = readSpace(space);
    const base = { zoneId: zone.id, name: zone.name, supplyCfm: supplyOf(zone), spaces: [read] };
    if (!read.limit) return base;
    const found = foundIn(space);
    const traced = tracedIn(space);
    const alone = spacesOfZone(elements, zone.modelZone.id).length === 1;
    const drawn = traced + (alone ? fansOf(zone.modelZone.id) : 0);
    const notes: string[] = [];
    if (drawn > 0 && supplyShare === null) {
      notes.push(`The ${cfm(drawn)} exhausted from ${read.label} isn't credited, because another unit supplies the room too and the model doesn't say how the air divides between them.`);
    } else {
      const by = found.flatMap((r) => r.by);
      for (const f of by) creditedFans.set(f.fanId, f.fan);
      if (alone) creditZoneFans(zone.modelZone.id);
      const part = supplyShare !== null && supplyShare < 1 ? ` ${input.unitMark} brings ${Math.round(supplyShare * 1000) / 10}% of the room's supply air, so that part is credited to it.` : "";
      if (by.length > 0) notes.push(`${list(by.map((f) => `${f.fan} takes ${cfm(f.cfm)} from ${read.label} through ${list(f.grilles)}`))}.${part}`);
    }
    const uncounted = found.flatMap((r) => r.uncounted);
    if (uncounted.length > 0) notes.push(`Not credited in ${read.label}: ${uncounted.join("; ")}.`);
    return { ...base, drawnExhaustCfm: supplyShare === null ? 0 : drawn * supplyShare, ...(notes.length > 0 ? { notes } : {}) };
  };

  const served = new Set<string>(input.zones.map((z) => z.id));
  const zones: RecirculationZone[] = [];
  for (const modelZone of new Set(zoned.zones.map((z) => z.modelZone))) {
    const own = zoned.zones.filter((z) => z.modelZone === modelZone);
    // A room of another unit's zone that this unit supplies too comes by itself.
    const all = served.has(modelZone.id) ? spacesOfZone(elements, modelZone.id) : own.flatMap((z) => z.rooms.map((r) => r.space));
    const counted = new Set(own.flatMap((z) => z.rooms.map((r) => r.space.id)));
    const left = all.filter((s) => !counted.has(s.id)).map(readSpace);
    // A room worked out by itself has its supply air already.
    const lumped = own.filter((z) => z.id === modelZone.id).flatMap((z) => z.rooms.map((r) => r.space)).filter((s) => input.supplyUnstatedIn(modelZone, s));
    const unknown = [...left, ...lumped.map(readSpace)].filter((s) => s.limit !== null);
    if (unknown.length === 0 && own.every((z) => z.rooms.length === 1)) {
      zones.push(...own.flatMap((z) => z.rooms.map((r) => roomZone(z, r.space, r.supplyShare))));
      // Rooms with no supply air of their own bring nothing, but the unit still serves them.
      if (left.length > 0) zones.push({ zoneId: modelZone.id, name: modelZone.name, supplyCfm: 0, spaces: left });
      continue;
    }
    const spaces = all.map(readSpace);
    const mixed = new Set(spaces.map((s) => s.limit?.maxSupplyFraction)).size > 1;
    const why = unknown.length > 0 ? `the model doesn't state the supply air of ${list(unknown.map((s) => s.label))}` : "its rooms are counted as one ventilation zone";
    // Of a room another unit supplies too, only this unit's part of the exhaust counts, and none when that isn't known.
    const shares = new Map(own.flatMap((z) => z.rooms.map((r) => [r.space.id as string, r.supplyShare ?? 0] as const)));
    const zoneShare = Math.min(1, ...shares.values());
    // Exhaust can't be set against a room whose supply air isn't known, nor against rooms counted with ones free to recirculate.
    const credited = !mixed && unknown.length === 0;
    const traced = credited ? all.reduce((a, s) => a + tracedIn(s) * (shares.get(s.id) ?? 0), 0) : 0;
    if (credited) {
      for (const s of all) if ((shares.get(s.id) ?? 0) > 0) for (const f of foundIn(s).flatMap((r) => r.by)) creditedFans.set(f.fanId, f.fan);
      if (zoneShare > 0) creditZoneFans(modelZone.id);
    }
    zones.push({
      zoneId: modelZone.id,
      name: modelZone.name,
      supplyCfm: own.reduce((a, z) => a + supplyOf(z), 0),
      drawnExhaustCfm: credited ? traced + fansOf(modelZone.id) * zoneShare : 0,
      spaces,
      ...(unknown.length > 0 ? { supplyUnstatedIn: unknown.map((s) => s.label) } : {}),
      ...(credited ? {} : { notes: [`${mixed ? `All the air supplied to ${modelZone.name} is counted and no` : `No`} exhaust is credited${mixed ? "" : ` in ${modelZone.name}`}, because ${why}.`] }),
    });
  }
  const slower = [lowerSpeedOf(elements, input.unit, input.unitMark), ...[...creditedFans].map(([id, mark]) => lowerSpeedOf(elements, elements[id], mark))].flatMap((w) => w ?? []);
  return checkRecirculation({
    systemLabel: input.unitMark,
    systemSupplyCfm: input.systemSupplyCfm,
    unitOutdoorAirCfm: input.unitOutdoorAirCfm,
    zones,
    ...(slower.length > 0 ? { notCovered: [`This is at the design airflows only: ${list(slower)}, and that isn't checked.`] } : {}),
  });
}
