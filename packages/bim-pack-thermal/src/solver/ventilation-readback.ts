// SPDX-License-Identifier: Apache-2.0
import type { ElementId } from "@permitzip/bim-kernel";
import { byMembership } from "../epjson/air-loop-membership";
import { EMS_KEY, VENTILATION_VARIABLES, type CompiledUnitVentilation, type CompiledVentilation } from "../epjson/ventilation-export";
import { roomOutdoorAirNeed, type VentilationControl } from "../ventilation-control";
import { runSeries, type EsoSeries, type RunSeries } from "./eso-series";

/**
 * Reads CO2, the other contaminant and each unit's outdoor airflow back from a
 * design-day run. A value EnergyPlus did not report, or can't have simulated
 * correctly, is null with its reason; it is never filled in.
 */

/** The highest level in a room on one design day. */
export interface ContaminantPeak {
  readonly peakPpm: number;
  readonly at: string;
  /** Null: the run was given no limit. */
  readonly hoursAboveLimit: number | null;
}

/** One hour, by its end ("07/21 15:00"). Values are the hour's averages. */
export interface VentilationRoomHour {
  readonly at: string;
  readonly people: number | null;
  readonly co2Ppm: number | null;
  readonly contaminantPpm?: number;
}

export interface VentilationRoomResult {
  readonly spaceId: ElementId;
  readonly label: string;
  readonly designDay: string;
  readonly mostPeople: number | null;
  readonly co2: ContaminantPeak | null;
  /** Present when the run has another contaminant. */
  readonly contaminant?: ContaminantPeak | null;
  readonly hours: readonly VentilationRoomHour[];
  /** Why a value above is null. */
  readonly reason?: string;
}

export interface VentilationUnitHour {
  readonly at: string;
  readonly outdoorAirM3PerS: number;
  /** What the rooms' rates ask for with the people then in them. */
  readonly requiredM3PerS: number | null;
  /** The minimum the CO2 control asked for. */
  readonly targetM3PerS: number | null;
  /** What the unit's sensor reads: its return air, or the highest of its room sensors. */
  readonly sensorPpm: number | null;
  readonly worstRoomPpm: number | null;
}

export interface VentilationUnitResult {
  readonly equipmentId: ElementId;
  readonly equipmentMark: string;
  readonly control: VentilationControl;
  readonly response: CompiledUnitVentilation["response"];
  readonly from: string;
  readonly designDay: string;
  /** While it brings in any: hours without are in `hoursSetBy.noOutdoorAir`. */
  readonly outdoorAir: { readonly leastM3PerS: number; readonly mostM3PerS: number; readonly meanM3PerS: number };
  /**
   * Against its share of Σ (Rp·people + Ra·area) / Ez of its rooms, while anyone is in them: the people the run has in them then, and the
   * Ez for the air supplied then. Not the code's system calculation, which adds occupant diversity (D) and system ventilation efficiency (Ev).
   * Null when a room has no rates, or its occupant count or thermostat can't be read.
   */
  readonly required: {
    readonly mostM3PerS: number;
    readonly hoursShort: number;
    /** The timestep furthest below the requirement, when there is one. */
    readonly worst: { readonly at: string; readonly deliveredM3PerS: number; readonly requiredM3PerS: number } | null;
  } | null;
  /** The sensor against the most crowded room, at the timestep where they differ most. */
  readonly sensor: {
    readonly place: "return" | "rooms";
    readonly at: string;
    readonly readingPpm: number;
    readonly worstRoomPpm: number;
    readonly worstRoomId: ElementId;
    readonly worstRoom: string;
  } | null;
  /** Hours the outdoor airflow was set by each: the minimum, free cooling, exhaust make-up, or something else. `noOutdoorAir`: hours with none, as with the fan off. */
  readonly hoursSetBy: { readonly minimum: number; readonly freeCooling: number; readonly exhaust: number; readonly other: number; readonly noOutdoorAir: number };
  readonly hours: readonly VentilationUnitHour[];
  readonly reason?: string;
}

export interface VentilationResult {
  readonly outdoorCo2Ppm: number;
  readonly co2LimitPpm: number | null;
  readonly peopleCo2M3PerSPerW: number;
  readonly contaminant: CompiledVentilation["contaminant"];
  readonly timestepsPerHour: number;
  readonly rooms: readonly VentilationRoomResult[];
  readonly units: readonly VentilationUnitResult[];
  /** What was controlled, what the model leaves out, and why a result is missing. */
  readonly notes: readonly string[];
}

/** Values EnergyPlus gives "Air System Outdoor Air Limiting Factor" (Input Output Reference, Controller:OutdoorAir outputs). */
const LIMIT = { none: 0, minimum: 1, economizer: 2, exhaust: 3, demandControl: 6 } as const;
/** Below outdoors by more than this, a room without a sink has lost CO2 to the simulation, not to the air. */
const LOST_CO2_PPM = 10;
/** Under the requirement by more than 1% counts as short. */
const SHORT = 0.99;

/** What the outdoor air a unit's rooms need counts, and that it isn't the code's own system calculation. */
export const VENTILATION_NEED_NOTE =
  "The outdoor air a unit's rooms need is the sum of their own rates for the people the run has in them at each step. It has no occupant diversity (D), which can make it more than the code's system calculation asks for, and no system ventilation efficiency (Ev), which can make it less. Hours short are against this sum and are not a finding under the code. mechanical.ventilationMultiZone works out the code's outdoor air intake.";

const round = (v: number, digits: number): number => Number(v.toFixed(digits));

interface Day {
  readonly name: string;
  readonly from: number;
  readonly to: number;
}

function daysOf(eso: EsoSeries): readonly Day[] {
  const days: { name: string; from: number; to: number }[] = [];
  eso.timesteps.forEach((t, i) => {
    const last = days.at(-1);
    if (last && last.name === t.environment) last.to = i + 1;
    else days.push({ name: t.environment, from: i, to: i + 1 });
  });
  return days;
}

export function readVentilationResult(compiled: CompiledVentilation | undefined, run: RunSeries): VentilationResult | undefined {
  if (!compiled) return undefined;
  const { outdoorCo2Ppm, co2LimitPpm, peopleCo2M3PerSPerW, contaminant, timestepsPerHour } = compiled;
  const head = { outdoorCo2Ppm, co2LimitPpm, peopleCo2M3PerSPerW, contaminant, timestepsPerHour };
  const notes = [...new Set(compiled.units.flatMap((u) => u.notes.map((n) => `${u.equipmentMark || u.equipmentId}: ${n}`)))];
  if (!compiled.reported) return { ...head, rooms: [], units: [], notes: [...notes, "CO2 is not reported for a weather-file run. Use a design-day run to read it."] };
  const eso = runSeries(run);
  if ("problem" in eso) return { ...head, rooms: [], units: [], notes: [...notes, eso.problem] };

  const days = daysOf(eso);
  const hoursAt = (i: number): number => eso.timesteps[i]?.hours ?? 0;
  const labelAt = (i: number): string => eso.timesteps[i]?.at ?? "";
  const read = (key: string, variable: string, problems: string[]): Float64Array | null => {
    const got = eso.get(key, variable);
    if ("values" in got) return got.values;
    problems.push(got.problem);
    return null;
  };
  const range = (d: Day): readonly number[] => Array.from({ length: d.to - d.from }, (_, n) => d.from + n);
  /** Steps grouped by the hour they end in. */
  const hourGroups = (d: Day): readonly (readonly number[])[] => {
    const groups: number[][] = [];
    let elapsed = 0;
    for (const i of range(d)) {
      const hour = Math.floor(elapsed + 1e-6);
      (groups[hour] ??= []).push(i);
      elapsed += hoursAt(i);
    }
    return groups;
  };
  const mean = (at: readonly number[], value: (i: number) => number): number => {
    const total = at.reduce((a, i) => a + hoursAt(i), 0);
    return total > 0 ? at.reduce((a, i) => a + value(i) * hoursAt(i), 0) / total : 0;
  };
  const hoursWhere = (at: readonly number[], test: (i: number) => boolean): number => round(at.reduce((a, i) => a + (test(i) ? hoursAt(i) : 0), 0), 2);
  const most = (at: readonly number[], value: (i: number) => number): number => at.reduce((best, i) => (value(i) > value(best) ? i : best), at[0] ?? 0);

  const lost = new Set<string>();
  const roomSeries = new Map(compiled.rooms.map((r) => {
    const problems: string[] = [];
    let co2 = read(r.zoneName, VENTILATION_VARIABLES.roomCo2, problems);
    if (co2 && co2.some((v) => v < outdoorCo2Ppm - LOST_CO2_PPM)) {
      problems.push(`EnergyPlus reports less CO2 in ${r.label} than outdoors, which can't be: a component of its system doesn't carry CO2.`);
      lost.add(r.zoneName);
      co2 = null;
    }
    // EnergyPlus reports no occupant count for a room without people. A count missing from a room with them is unknown, not zero.
    const counted = r.hasPeople ? read(r.zoneName, VENTILATION_VARIABLES.people, problems) : null;
    const people = counted ? (i: number): number => counted[i] ?? 0 : r.hasPeople ? null : (): number => 0;
    return [r.zoneName, {
      room: r, co2, people, problems,
      other: contaminant && !lost.has(r.zoneName) ? read(r.zoneName, VENTILATION_VARIABLES.roomContaminant, problems) : null,
    }] as const;
  }));

  const rooms = days.flatMap((d) => [...roomSeries.values()].map(({ room, co2, people, other, problems }): VentilationRoomResult => {
    const at = range(d);
    const peak = (series: Float64Array | null, limit: number | null): ContaminantPeak | null => {
      if (!series) return null;
      const top = most(at, (i) => series[i] ?? 0);
      return { peakPpm: round(series[top] ?? 0, 3), at: labelAt(top), hoursAboveLimit: limit === null ? null : hoursWhere(at, (i) => (series[i] ?? 0) > limit) };
    };
    const reason = [...new Set(problems)].join(" ");
    return {
      spaceId: room.spaceId, label: room.label, designDay: d.name,
      mostPeople: people ? round(Math.max(...at.map(people)), 2) : null,
      co2: peak(co2, co2LimitPpm),
      ...(contaminant ? { contaminant: peak(other, contaminant.limitPpm) } : {}),
      hours: hourGroups(d).map((group) => ({
        at: labelAt(group.at(-1) ?? d.from),
        people: people ? round(mean(group, people), 2) : null,
        co2Ppm: co2 ? round(mean(group, (i) => co2[i] ?? 0), 1) : null,
        ...(other ? { contaminantPpm: round(mean(group, (i) => other[i] ?? 0), 4) } : {}),
      })),
      ...(reason ? { reason } : {}),
    };
  }));

  // Include rooms with missing rates. They still have sensors and occupancy.
  const zonesByLoop = byMembership(roomSeries.values(), (s) => s.room.airLoopNames);
  const units = compiled.units.flatMap((u) => {
    const problems: string[] = [];
    const airflow = read(u.outdoorNode, VENTILATION_VARIABLES.nodeAirflow, problems);
    const returned = read(u.returnNode, VENTILATION_VARIABLES.nodeCo2, problems);
    const limitedBy = read(u.airLoopName, VENTILATION_VARIABLES.limitedBy, problems);
    const target = u.ems ? read(EMS_KEY, u.ems.target, problems) : null;
    const served = u.rooms.flatMap((r) => { const s = roomSeries.get(r.zoneName); return s ? [{ ...s, rates: r }] : []; });
    const zones = zonesByLoop.get(u.airLoopName) ?? [];
    const whole = zones.length > 0 && zones.every((z) => z.co2 !== null);
    const uncounted = zones.filter((z) => z.people === null).map((z) => z.room.label);
    if (uncounted.length > 0) problems.push(`The run has no whole occupant count for ${uncounted.join(", ")}, so what the rooms need and the hours short of it aren't known.`);
    else if (u.areaFloorM3PerS === null) problems.push("A room this unit serves has no outdoor air rates.");
    const calls = new Map([...new Set(served.flatMap((s) => (s.rates.warmSupplyFactor === undefined ? [] : [s.rates.thermostatZoneName])))].map((z) => [z, read(z, VENTILATION_VARIABLES.thermostatCall, problems)] as const));
    const required = uncounted.length > 0 || u.areaFloorM3PerS === null || served.length === 0 || [...calls.values()].includes(null)
      ? null
      : (i: number): number => served.reduce((a, s) => a + roomOutdoorAirNeed(s.rates, s.people?.(i) ?? 0, (calls.get(s.rates.thermostatZoneName)?.[i] ?? 0) > 0), 0);
    const occupied = (i: number): boolean => zones.some((s) => (s.people?.(i) ?? 0) > 0);
    const worstRoom = (i: number): (typeof zones)[number] | undefined => zones.reduce<(typeof zones)[number] | undefined>((a, z) => (a && (a.co2?.[i] ?? 0) >= (z.co2?.[i] ?? 0) ? a : z), undefined);
    const roomSensors = u.sensorZoneNames.flatMap((z) => roomSeries.get(z) ?? []);
    const reads = !whole ? null : roomSensors.length > 0 ? (i: number): number => Math.max(...roomSensors.map((s) => s.co2?.[i] ?? 0)) : returned ? (i: number): number => returned[i] ?? 0 : null;
    if (!airflow || !limitedBy) {
      notes.push(`${u.equipmentMark || u.equipmentId}: ${problems.join(" ")}`);
      return [];
    }
    return days.map((d): VentilationUnitResult => {
      const at = range(d);
      const flow = (i: number): number => airflow[i] ?? 0;
      const running = at.filter((i) => flow(i) > 1e-9);
      const setBy = (...codes: readonly number[]): number => hoursWhere(running, (i) => codes.includes(Math.round(limitedBy[i] ?? 0)));
      const [minimum, freeCooling, exhaust] = [setBy(LIMIT.minimum, LIMIT.demandControl), setBy(LIMIT.economizer), setBy(LIMIT.exhaust)];
      const present = at.filter(occupied);
      const short = required ? present.filter((i) => flow(i) < required(i) * SHORT) : [];
      const worst = required && short.length > 0 ? most(short, (i) => required(i) - flow(i)) : null;
      const gap = reads ? most(at, (i) => (worstRoom(i)?.co2?.[i] ?? 0) - reads(i)) : null;
      const worstAtGap = gap === null ? undefined : worstRoom(gap);
      return {
        equipmentId: u.equipmentId, equipmentMark: u.equipmentMark, control: u.control, response: u.response, from: u.from, designDay: d.name,
        outdoorAir: running.length === 0 ? { leastM3PerS: 0, mostM3PerS: 0, meanM3PerS: 0 } : { leastM3PerS: round(Math.min(...running.map(flow)), 6), mostM3PerS: round(Math.max(...running.map(flow)), 6), meanM3PerS: round(mean(running, flow), 6) },
        required: required
          ? {
              mostM3PerS: round(present.length > 0 ? Math.max(...present.map(required)) : 0, 6),
              hoursShort: hoursWhere(short, () => true),
              worst: worst === null ? null : { at: labelAt(worst), deliveredM3PerS: round(flow(worst), 6), requiredM3PerS: round(required(worst), 6) },
            }
          : null,
        sensor: reads && gap !== null && worstAtGap
          ? { place: roomSensors.length > 0 ? "rooms" : "return", at: labelAt(gap), readingPpm: round(reads(gap), 1), worstRoomPpm: round(worstAtGap.co2?.[gap] ?? 0, 1), worstRoomId: worstAtGap.room.spaceId, worstRoom: worstAtGap.room.label }
          : null,
        hoursSetBy: { minimum, freeCooling, exhaust, other: round(Math.max(0, hoursWhere(running, () => true) - minimum - freeCooling - exhaust), 2), noOutdoorAir: round(hoursWhere(at, () => true) - hoursWhere(running, () => true), 2) },
        hours: hourGroups(d).map((group) => ({
          at: labelAt(group.at(-1) ?? d.from),
          outdoorAirM3PerS: round(mean(group, flow), 6),
          requiredM3PerS: required ? round(mean(group, required), 6) : null,
          targetM3PerS: target ? round(mean(group, (i) => target[i] ?? 0), 6) : null,
          sensorPpm: reads ? round(mean(group, reads), 1) : null,
          worstRoomPpm: whole ? round(mean(group, (i) => worstRoom(i)?.co2?.[i] ?? 0), 1) : null,
        })),
        ...(problems.length > 0 ? { reason: [...new Set(problems)].join(" ") } : {}),
      };
    });
  });
  if (compiled.units.some((u) => u.rooms.length > 1)) notes.push(VENTILATION_NEED_NOTE);
  return { ...head, rooms, units, notes };
}
