// SPDX-License-Identifier: Apache-2.0
import type { ElementId } from "@permitzip/bim-kernel";
import type { CompiledRoomCapacitance } from "../epjson/room-capacitance";
import { EMS_KEY } from "../epjson/ventilation-export";
import { readStagedState, STAGED_NODE_VARIABLES, STAGED_ROOM_VARIABLES, type CompiledStagedUnit, type CompiledStagedUnits, type StagedControlUsed, type StagedUnitState } from "../epjson/staged-unit-export";
import { runSeries, type EsoSeries, type RunSeries } from "./eso-series";

/**
 * Reads how each unit of a staged run ran, minute by minute, back from
 * EnergyPlus. A unit whose series are missing gives no result, with the reason
 * in `notes`; nothing is filled in.
 */

/** A mode of the operating model ("cooling_stage_1", "hot_gas_reheat_stage_2", "heating", "fan_only"), `free_cooling` with no compressor on, or `off`. */
export type StagedModeId = string;

export interface StagedCompressorResult {
  readonly stage: number;
  readonly hours: number;
  readonly starts: number;
  /** Starts over the whole day, by the hour. */
  readonly startsPerHour: number;
  /** The most starts in any 60 minutes. */
  readonly mostStartsInAnHour: number;
  /** Null: it made no whole run, or was never off between two runs. A run cut by the start or end of the day isn't counted. */
  readonly shortestRunMinutes: number | null;
  readonly shortestOffMinutes: number | null;
}

export interface StagedRange {
  readonly least: number;
  readonly most: number;
}

/** What a room was like over some of a day's hours. */
export interface StagedRoomConditions {
  readonly temperatureC: StagedRange;
  readonly relativeHumidityPct: StagedRange;
  /** Null: the unit doesn't dry the room. */
  readonly hoursAboveHumiditySetpoint: number | null;
}

/** Its own `temperatureC`, `relativeHumidityPct` and `hoursAboveHumiditySetpoint` are over the whole day, with the hours the unit is off. */
export interface StagedRoomResult extends StagedRoomConditions {
  readonly spaceId: ElementId;
  readonly label: string;
  /** The same over the unit's occupied hours alone. Null: its schedule doesn't run it that day. */
  readonly occupied: StagedRoomConditions | null;
  /** EnergyPlus's count: more than 0.2 K past the thermostat's setpoint. A unit that cycles is past it for part of every cycle. */
  readonly coolingUnmetHours: number;
  readonly heatingUnmetHours: number;
}

/** One hour, by its end ("07/21 15:00"). */
export interface StagedUnitHour {
  readonly at: string;
  /** Minutes in each mode, only those it ran in. */
  readonly minutes: Readonly<Record<StagedModeId, number>>;
  /** The control room's averages. */
  readonly temperatureC: number;
  readonly relativeHumidityPct: number;
  readonly outdoorAirM3PerS: number | null;
}

export interface StagedUnitResult {
  readonly equipmentId: ElementId;
  readonly equipmentMark: string;
  readonly designDay: string;
  readonly controlRoom: string;
  /** Hours of the day the unit's own operating schedule runs it: the whole day for a unit with none. */
  readonly occupiedHours: number;
  readonly hoursByMode: Readonly<Record<StagedModeId, number>>;
  /** Hours with the outdoor air damper fully open, with or without a compressor. */
  readonly freeCoolingHours: number;
  readonly compressors: readonly StagedCompressorResult[];
  readonly rooms: readonly StagedRoomResult[];
  /** While the fan runs. */
  readonly supplyAirC: StagedRange | null;
  /** While the fan runs. Null: the unit brings in no outdoor air. */
  readonly outdoorAir: {
    readonly leastM3PerS: number;
    readonly mostM3PerS: number;
    readonly meanM3PerS: number;
    /** The sum of its rooms' design outdoor air. It has no system ventilation efficiency (Ev). Null: a room's isn't known. */
    readonly needM3PerS: number | null;
    readonly hoursShort: number | null;
  } | null;
  /** Hours the coil's table was read past its published range, where it holds its last value, and past which range. */
  readonly heldAtTableEdge: { readonly hours: number; /** The stage's own airflow is outside its table. Left out when no stage's is. */ readonly airflowHours?: number; readonly wetBulbHours: number; readonly dryBulbHours: number; readonly outdoorHours: number };
  /** Hours the table's capacity would have taken the air past saturation. */
  readonly hoursSaturated: number;
  /** The most the coil took out at one step, gross, and the mode it was in. Sensible below zero is heat added. */
  readonly coilPeak: { readonly at: string; readonly mode: StagedModeId; readonly totalW: number; readonly sensibleW: number; readonly latentW: number } | null;
  /** What the coil took out over the day. */
  readonly coilEnergyWh: { readonly total: number; readonly sensible: number; readonly latent: number };
  readonly hours: readonly StagedUnitHour[];
  /** Which call wins when the unit can both economize and subcool. Absent if those calls cannot compete. */
  readonly dehumidificationPriority?: "humidity" | "economizer";
  readonly controls: readonly StagedControlUsed[];
  /** What its rooms held against bare air, and where each number is from. */
  readonly roomCapacitance: CompiledRoomCapacitance;
  readonly gaps: readonly string[];
  readonly limits: readonly string[];
}

export interface StagedUnitsResult {
  readonly timestepsPerHour: number;
  readonly units: readonly StagedUnitResult[];
  /** Why a unit has no result. */
  readonly notes: readonly string[];
}

/** Under the need by more than 1% counts as short. */
const SHORT = 0.99;
const round = (v: number, digits: number): number => Number(v.toFixed(digits));

export function stagedModeId(s: StagedUnitState): StagedModeId {
  if (s.stage > 0) return `${s.mode}_stage_${s.stage}`;
  if (s.heating) return "heating";
  if (s.freeCooling) return "free_cooling";
  return s.fanOff ? "off" : "fan_only";
}

/** A mode in words: "Hot gas reheat, stage 2". */
export function stagedModeLabel(id: StagedModeId): string {
  const [, what = id, stage] = /^(.*?)(?:_stage_(\d+))?$/.exec(id) ?? [];
  const words = what.replaceAll("_", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}${stage ? `, stage ${stage}` : ""}`;
}

export function readStagedUnitsResult(compiled: CompiledStagedUnits | undefined, run: RunSeries): StagedUnitsResult | undefined {
  if (!compiled) return undefined;
  const { timestepsPerHour } = compiled;
  const eso = runSeries(run);
  if ("problem" in eso) return { timestepsPerHour, units: [], notes: [eso.problem] };
  const notes: string[] = [];
  const units = compiled.units.flatMap((unit) => {
    const read = readUnit(unit, eso);
    if (typeof read !== "string") return read;
    notes.push(`${unit.equipmentMark || unit.equipmentId}: ${read}`);
    return [];
  });
  return { timestepsPerHour, units, notes };
}

function readUnit(unit: CompiledStagedUnit, eso: EsoSeries): readonly StagedUnitResult[] | string {
  const problems: string[] = [];
  const read = (key: string, variable: string): Float64Array => {
    const got = eso.get(key, variable);
    if ("values" in got) return got.values;
    problems.push(got.problem);
    return new Float64Array(eso.timesteps.length);
  };
  const { series } = unit;
  const states = Array.from(read(EMS_KEY, series.state), readStagedState);
  const [total, sensible] = [read(EMS_KEY, series.totalW), read(EMS_KEY, series.sensibleW)];
  const supplyT = read(series.supplyNode, STAGED_NODE_VARIABLES.dryBulbC);
  const outdoor = series.outdoorNode === null ? null : read(series.outdoorNode, STAGED_NODE_VARIABLES.airflow);
  const rooms = unit.rooms.map((room) => ({
    room, temperature: read(room.zoneName, STAGED_ROOM_VARIABLES.dryBulbC), humidity: read(room.zoneName, STAGED_ROOM_VARIABLES.relativeHumidityPct),
    coolingUnmet: read(room.zoneName, STAGED_ROOM_VARIABLES.coolingUnmet), heatingUnmet: read(room.zoneName, STAGED_ROOM_VARIABLES.heatingUnmet),
  }));
  if (problems.length > 0) return [...new Set(problems)].join(" ");
  const control = rooms.find((r) => r.room.zoneName === unit.controlZoneName);
  if (!control) return `the run reports nothing for ${unit.controlRoom}, the room it follows.`;

  const days: { readonly name: string; readonly steps: number[] }[] = [];
  eso.timesteps.forEach((t, i) => {
    const last = days.at(-1);
    if (last && last.name === t.environment) last.steps.push(i);
    else days.push({ name: t.environment, steps: [i] });
  });
  const hoursOf = (i: number): number => eso.timesteps[i]?.hours ?? 0;
  const labelOf = (i: number): string => eso.timesteps[i]?.at ?? "";
  const stateOf = (i: number): StagedUnitState => states[i] ?? readStagedState(0);
  const at = (values: Float64Array, i: number): number => values[i] ?? 0;
  const sum = (steps: readonly number[], value: (i: number) => number): number => steps.reduce((a, i) => a + value(i), 0);
  const hoursWhere = (steps: readonly number[], test: (i: number) => boolean): number => round(sum(steps, (i) => (test(i) ? hoursOf(i) : 0)), 3);
  const mean = (steps: readonly number[], values: Float64Array): number => sum(steps, (i) => at(values, i) * hoursOf(i)) / sum(steps, hoursOf);
  const range = (steps: readonly number[], values: Float64Array, digits: number): StagedRange => {
    const of = steps.map((i) => at(values, i));
    return { least: round(Math.min(...of), digits), most: round(Math.max(...of), digits) };
  };

  return days.map(({ name, steps }): StagedUnitResult => {
    const byMode = (some: readonly number[], scale: number): Record<StagedModeId, number> => {
      const out: Record<StagedModeId, number> = {};
      for (const i of some) {
        const id = stagedModeId(stateOf(i));
        out[id] = (out[id] ?? 0) + hoursOf(i) * scale;
      }
      return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, v]) => [id, round(v, 3)]));
    };
    const on = steps.filter((i) => !stateOf(i).fanOff);
    const occupied = steps.filter((i) => stateOf(i).occupied);
    const rhLimit = (i: number): number => !stateOf(i).occupied && unit.unoccupiedHumiditySetpointPct !== undefined
      ? unit.unoccupiedHumiditySetpointPct : unit.humiditySetpointPct ?? 100;
    const conditions = (r: (typeof rooms)[number], some: readonly number[]): StagedRoomConditions => ({
      temperatureC: range(some, r.temperature, 2), relativeHumidityPct: range(some, r.humidity, 1),
      hoursAboveHumiditySetpoint: unit.humiditySetpointPct === null ? null : hoursWhere(some, (i) => at(r.humidity, i) > rhLimit(i)),
    });
    const need = unit.outdoorAirNeedM3PerS;
    const peak = steps.reduce<number | null>((best, i) => (at(total, i) > (best === null ? 0 : at(total, best)) ? i : best), null);
    const [totalWh, sensibleWh] = [total, sensible].map((v) => sum(steps, (i) => at(v, i) * hoursOf(i))) as [number, number];
    const airflowHeld = (i: number): boolean => unit.airflowHeld.some((h) => h.stage === stateOf(i).stage && h.mode === stateOf(i).mode);
    const held = (which: keyof StagedUnitState["heldAt"]): number => hoursWhere(steps, (i) => stateOf(i).heldAt[which]);
    const byHour = new Map<number, number[]>();
    let elapsed = 0;
    for (const i of steps) {
      const hour = Math.floor(elapsed + 1e-6);
      byHour.set(hour, [...(byHour.get(hour) ?? []), i]);
      elapsed += hoursOf(i);
    }
    return {
      equipmentId: unit.equipmentId, equipmentMark: unit.equipmentMark, designDay: name, controlRoom: unit.controlRoom,
      occupiedHours: hoursWhere(occupied, () => true),
      hoursByMode: byMode(steps, 1),
      freeCoolingHours: hoursWhere(steps, (i) => stateOf(i).freeCooling),
      compressors: Array.from({ length: unit.stages }, (_, n) => compressor(n + 1, steps.map((i) => ({ on: stateOf(i).stage > n, hours: hoursOf(i) })))),
      rooms: rooms.map((r) => ({
        spaceId: r.room.spaceId, label: r.room.label, ...conditions(r, steps), occupied: occupied.length > 0 ? conditions(r, occupied) : null,
        coolingUnmetHours: round(sum(steps, (i) => at(r.coolingUnmet, i)), 2), heatingUnmetHours: round(sum(steps, (i) => at(r.heatingUnmet, i)), 2),
      })),
      supplyAirC: on.length > 0 ? range(on, supplyT, 2) : null,
      outdoorAir: outdoor === null || on.length === 0 ? null : (() => {
        const { least, most } = range(on, outdoor, 6);
        return { leastM3PerS: least, mostM3PerS: most, meanM3PerS: round(mean(on, outdoor), 6), needM3PerS: need, hoursShort: need === null ? null : hoursWhere(on, (i) => at(outdoor, i) < need * SHORT) };
      })(),
      heldAtTableEdge: { hours: hoursWhere(steps, (i) => airflowHeld(i) || Object.values(stateOf(i).heldAt).includes(true)), ...(unit.airflowHeld.length > 0 ? { airflowHours: hoursWhere(steps, airflowHeld) } : {}), wetBulbHours: held("wetBulb"), dryBulbHours: held("dryBulb"), outdoorHours: held("outdoor") },
      hoursSaturated: hoursWhere(steps, (i) => stateOf(i).saturated),
      coilPeak: peak === null ? null : { at: labelOf(peak), mode: stagedModeId(stateOf(peak)), totalW: round(at(total, peak), 1), sensibleW: round(at(sensible, peak), 1), latentW: round(at(total, peak) - at(sensible, peak), 1) },
      coilEnergyWh: { total: round(totalWh, 0), sensible: round(sensibleWh, 0), latent: round(totalWh - sensibleWh, 0) },
      hours: [...byHour.values()].map((group) => ({
        at: labelOf(group.at(-1) ?? 0), minutes: byMode(group, 60),
        temperatureC: round(mean(group, control.temperature), 2), relativeHumidityPct: round(mean(group, control.humidity), 1),
        outdoorAirM3PerS: outdoor === null ? null : round(mean(group, outdoor), 6),
      })),
      ...(unit.dehumidificationPriority ? { dehumidificationPriority: unit.dehumidificationPriority } : {}),
      controls: unit.controls, roomCapacitance: unit.roomCapacitance, gaps: unit.gaps, limits: unit.limits,
    };
  });
}

function compressor(stage: number, steps: readonly { readonly on: boolean; readonly hours: number }[]): StagedCompressorResult {
  const spells: { on: boolean; minutes: number; from: number }[] = [];
  let clock = 0;
  for (const s of steps) {
    const last = spells.at(-1);
    if (last && last.on === s.on) last.minutes += s.hours * 60;
    else spells.push({ on: s.on, minutes: s.hours * 60, from: clock });
    clock += s.hours * 60;
  }
  const whole = spells.slice(1, -1);
  const shortest = (on: boolean): number | null => {
    const of = whole.filter((s) => s.on === on).map((s) => s.minutes);
    return of.length > 0 ? round(Math.min(...of), 2) : null;
  };
  // Already running when the day begins is no start.
  const starts = spells.slice(1).filter((s) => s.on).map((s) => s.from);
  return {
    stage, hours: round(steps.reduce((a, s) => a + (s.on ? s.hours : 0), 0), 3), starts: starts.length, startsPerHour: round((starts.length * 60) / clock, 2),
    mostStartsInAnHour: starts.reduce((most, from) => Math.max(most, starts.filter((t) => t >= from && t < from + 60 - 1e-6).length), 0),
    shortestRunMinutes: shortest(true), shortestOffMinutes: shortest(false),
  };
}
