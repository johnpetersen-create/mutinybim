// SPDX-License-Identifier: Apache-2.0
import {
  ANALYSIS_RESULT_LIMITS,
  analysisInputDigest,
  analysisResultOf,
  analysisResultStatus,
  analysisResultWords,
  type AnalysisResultStatus,
  type AnalysisValue,
  type ChartData,
  type ChartKind,
  type ChartSeries,
  type Command,
  type ElementId,
  type ModelState,
} from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { roomCapacitanceNotes, roomCapacitanceOf } from "./epjson/room-capacitance";
import { StagedUnitRefusal } from "./epjson/staged-unit-export";
import { chartAxis, dayNames, hourKey, keyHour, SUMMARY_KEY, unique } from "./saved-days";
import { stagedModeLabel, type StagedUnitResult } from "./solver/staged-unit-readback";
import type { ThermalSolveResult } from "./solver/types";
import { thermalResultWatch } from "./unit-air-record";

/** How a unit ran in whole stages (`analysisResultOf`). */
export const STAGED_UNIT_ANALYSIS = "thermal.staged_unit";

const NO_SPELL = "It made no whole run, or was never off between two runs, that day.";
const NOT_OCCUPIED = "The unit's operating schedule doesn't run it that day.";

function valuesOf(u: StagedUnitResult, mode: string): readonly AnalysisValue[] {
  const v = (key: string, quantity: string, value: number | null, unit: string, reason = "Not reported."): AnalysisValue => ({ key, mode, quantity, value, unit, ...(value === null ? { reason } : {}) });
  const day = (quantity: string, value: number | null, unit: string, reason?: string): AnalysisValue => v(SUMMARY_KEY, quantity, value, unit, reason);
  const oa = u.outdoorAir;
  return [
    ...Object.entries(u.hoursByMode).map(([id, hours]) => day(`hours_${id}`, hours, "h")),
    day("hours_occupied", u.occupiedHours, "h"),
    day("hours_damper_open", u.freeCoolingHours, "h"),
    ...u.compressors.flatMap((c) => [
      day(`stage_${c.stage}_hours`, c.hours, "h"),
      day(`stage_${c.stage}_starts`, c.starts, "starts"),
      day(`stage_${c.stage}_starts_per_hour`, c.startsPerHour, "starts/h"),
      day(`stage_${c.stage}_most_starts_in_an_hour`, c.mostStartsInAnHour, "starts"),
      day(`stage_${c.stage}_shortest_run`, c.shortestRunMinutes, "min", NO_SPELL),
      day(`stage_${c.stage}_shortest_off`, c.shortestOffMinutes, "min", NO_SPELL),
    ]),
    ...(u.supplyAirC ? [day("supply_air_least", u.supplyAirC.least, "degC"), day("supply_air_most", u.supplyAirC.most, "degC")] : []),
    ...(oa
      ? [
          day("outdoor_air_least", oa.leastM3PerS, "m3/s"), day("outdoor_air_most", oa.mostM3PerS, "m3/s"), day("outdoor_air_mean", oa.meanM3PerS, "m3/s"),
          day("outdoor_air_need", oa.needM3PerS, "m3/s", "The design outdoor air of a room it serves isn't known."), day("hours_outdoor_air_short", oa.hoursShort, "h", "The design outdoor air of a room it serves isn't known."),
        ]
      : []),
    day("hours_held_at_table_edge", u.heldAtTableEdge.hours, "h"),
    ...(u.heldAtTableEdge.airflowHours !== undefined ? [day("hours_held_at_table_airflow", u.heldAtTableEdge.airflowHours, "h")] : []),
    day("hours_saturated", u.hoursSaturated, "h"),
    ...(u.coilPeak ? [day("coil_peak_total", u.coilPeak.totalW, "W"), day("coil_peak_sensible", u.coilPeak.sensibleW, "W")] : []),
    day("coil_energy_total", u.coilEnergyWh.total, "Wh"), day("coil_energy_sensible", u.coilEnergyWh.sensible, "Wh"),
    ...u.rooms.flatMap((r) => {
      const key = String(r.spaceId);
      // The result schema trims keys and limits them to 80 characters. Readback reserves day and hour keys.
      if (!key || key.trim() !== key || key.length > 80 || key === SUMMARY_KEY || keyHour(key) !== null) {
        throw new StagedUnitRefusal([`Cannot save staged results for room id "${key}". Use 1 to 80 characters without leading or trailing spaces. The day and hour keys (day, hour_1 and other numbered hours) are reserved.`]);
      }
      const room = (quantity: string, value: number | null, unit: string, reason?: string): AnalysisValue => v(key, quantity, value, unit, reason);
      const occupied = (quantity: string, value: number | null | undefined, unit: string): AnalysisValue => room(`occupied_${quantity}`, value ?? null, unit, NOT_OCCUPIED);
      const holds = roomCapacitanceOf(u.roomCapacitance, r.spaceId);
      return [
        // Multiples of what the room's air alone holds.
        room("heat_capacitance", holds.heat.multiple, "x air"), room("moisture_capacitance", holds.moisture.multiple, "x air"),
        room("temperature_least", r.temperatureC.least, "degC"), room("temperature_most", r.temperatureC.most, "degC"),
        room("relative_humidity_least", r.relativeHumidityPct.least, "%"), room("relative_humidity_most", r.relativeHumidityPct.most, "%"),
        ...(r.hoursAboveHumiditySetpoint === null ? [] : [room("hours_above_humidity_setpoint", r.hoursAboveHumiditySetpoint, "h")]),
        // The same over the hours the unit's own schedule runs it.
        occupied("temperature_least", r.occupied?.temperatureC.least, "degC"), occupied("temperature_most", r.occupied?.temperatureC.most, "degC"),
        occupied("relative_humidity_least", r.occupied?.relativeHumidityPct.least, "%"), occupied("relative_humidity_most", r.occupied?.relativeHumidityPct.most, "%"),
        ...(r.hoursAboveHumiditySetpoint === null ? [] : [occupied("hours_above_humidity_setpoint", r.occupied?.hoursAboveHumiditySetpoint, "h")]),
        room("cooling_unmet", r.coolingUnmetHours, "h"), room("heating_unmet", r.heatingUnmetHours, "h"),
      ];
    }),
    ...u.hours.flatMap((h, i) => {
      const key = hourKey(i + 1);
      return [
        ...Object.entries(h.minutes).map(([id, n]) => v(key, `minutes_${id}`, n, "min")),
        v(key, "temperature", h.temperatureC, "degC"), v(key, "relative_humidity", h.relativeHumidityPct, "%"),
        ...(h.outdoorAirM3PerS === null ? [] : [v(key, "outdoor_air", h.outdoorAirM3PerS, "m3/s")]),
      ];
    }),
  ];
}

/** The commands that save how each unit of a staged run ran, one record for each unit. Put them last in the batch. */
export function stagedUnitCommands(model: ModelState, result: Pick<ThermalSolveResult, "status" | "engineVersion" | "watchedElementIds" | "stagedUnits">, run: { readonly ranAt: string }): readonly Command[] {
  const found = result.status === "succeeded" ? result.stagedUnits : undefined;
  if (!found || found.units.length === 0) return [];
  const modes = dayNames(unique(found.units.map((u) => u.designDay)));
  const watch = thermalResultWatch(model, result.watchedElementIds);
  const ranOnInputs = analysisInputDigest(model, watch);
  return unique(found.units.map((u) => u.equipmentId)).flatMap((id): readonly Command[] => {
    const days = found.units.filter((u) => u.equipmentId === id);
    const [first] = days;
    if (!first) return [];
    const notes = [
      `Whole stages in one-minute steps, from the unit's operating model and published tables. The thermostat and humidity sensor are in ${first.controlRoom}. An hour's value is its average.`,
      `Settings: ${first.controls.map((c) => `${c.label.charAt(0).toLowerCase()}${c.label.slice(1)} ${c.text}`).join(", ")}.`,
      ...roomCapacitanceNotes(first.roomCapacitance), ...first.gaps, ...first.limits,
    ];
    return [{
      type: "save_analysis_result", subjectId: first.equipmentId, analysis: STAGED_UNIT_ANALYSIS, source: "simulation", engine: "EnergyPlus", engineVersion: result.engineVersion, ranAt: run.ranAt,
      watchedIds: [...watch.watchedIds], watchedKinds: [...(watch.watchedKinds ?? [])], ranOnInputs,
      values: days.flatMap((u) => valuesOf(u, modes.get(u.designDay) ?? "day")).slice(0, ANALYSIS_RESULT_LIMITS.values),
      notes: unique(notes).map((n) => n.slice(0, 600)).slice(0, ANALYSIS_RESULT_LIMITS.notes),
    }];
  });
}

type Values = Readonly<Record<string, number | null>>;

export interface SavedStagedDay {
  readonly designDay: string;
  /** By quantity, in the units they are saved in: `hours_<mode>`, `stage_1_starts`, `hours_occupied` (the hours its own operating schedule runs it), `outdoor_air_least` (m³/s), `supply_air_least` (°C) and more. Null: see `reasons`. */
  readonly values: Values;
  /**
   * By room id. Over the whole day, with the hours the unit is off: `temperature_least` and `_most` (°C),
   * `relative_humidity_least` and `_most` (%), and `hours_above_humidity_setpoint`. The same with `occupied_` in front
   * are over the unit's occupied hours alone. A run saved before they were added has none. Also unmet hours, and the
   * heat and moisture it held as multiples of bare air (`heat_capacitance`, `moisture_capacitance`).
   */
  readonly rooms: Readonly<Record<string, Values>>;
  /** One row for each hour, by the hour it ends: `minutes_<mode>`, and the control room's `temperature` and `relative_humidity`. */
  readonly hours: readonly (Readonly<Record<string, number>> & { readonly hour: number })[];
}

export interface SavedStagedRun {
  /** `out_of_date`: an input changed after the run. `not_simulated`: no result is saved. */
  readonly status: AnalysisResultStatus | "not_simulated";
  readonly run: string | null;
  readonly days: readonly SavedStagedDay[];
  /** Why a value is null. */
  readonly reasons: readonly string[];
  readonly notes: readonly string[];
}

/** What a staged run saved about a unit. */
export function savedStagedRun(model: Pick<ModelState, "elements">, unitId: ElementId): SavedStagedRun {
  const saved = analysisResultOf(model.elements, unitId, STAGED_UNIT_ANALYSIS);
  if (!saved) return { status: "not_simulated", run: null, days: [], reasons: [], notes: [] };
  const table = (of: readonly AnalysisValue[]): Values => Object.fromEntries(of.map((v) => [v.quantity, v.value]));
  const days = unique(saved.values.map((v) => v.mode)).map((designDay): SavedStagedDay => {
    const of = saved.values.filter((v) => v.mode === designDay);
    const keyed = (key: string): readonly AnalysisValue[] => of.filter((v) => v.key === key);
    const keys = unique(of.map((v) => v.key)).filter((k) => k !== SUMMARY_KEY);
    return {
      designDay, values: table(keyed(SUMMARY_KEY)),
      rooms: Object.fromEntries(keys.filter((k) => keyHour(k) === null).map((k) => [k, table(keyed(k))])),
      hours: keys.flatMap((k) => {
        const hour = keyHour(k);
        return hour === null ? [] : [{ ...Object.fromEntries(keyed(k).flatMap((v) => (v.value === null ? [] : [[v.quantity, v.value] as const]))), hour }];
      }).sort((a, b) => a.hour - b.hour),
    };
  });
  return { status: analysisResultStatus(model, saved), run: analysisResultWords(saved), days, reasons: unique(saved.values.flatMap((v) => (v.value === null && v.reason ? [v.reason] : []))), notes: saved.notes };
}

export const STAGED_UNIT_CHART_ID = "thermal.staged_unit";
export const STAGED_UNIT_CHART_SHOWS = ["modes", "temperature", "humidity"] as const;
export type StagedUnitChartShows = (typeof STAGED_UNIT_CHART_SHOWS)[number];

const TITLES: Readonly<Record<StagedUnitChartShows, string>> = { modes: "MINUTES IN EACH MODE", temperature: "ROOM TEMPERATURE", humidity: "ROOM HUMIDITY" };

/**
 * A unit's saved staged run over one design day: the minutes of each hour it
 * spent in each mode, or its control room's temperature or humidity. Params:
 * `unit` (element id), `show` (`modes`, `temperature` or `humidity`),
 * `designDay` (absent: the day with the most compressor hours).
 */
export const STAGED_UNIT_CHART: ChartKind = {
  id: STAGED_UNIT_CHART_ID,
  label: "Unit in whole stages (EnergyPlus run)",
  evaluate(model: ModelState, params): ChartData | { readonly reason: string } {
    const part = model.elements[String(params.unit ?? "")];
    if (part?.kind !== "part") return { reason: "Name the unit this chart shows." };
    const mark = part.mark || String(part.id);
    const saved = savedStagedRun(model, part.id);
    if (saved.status === "not_simulated") return { reason: `No staged run is saved for ${mark}. Run EnergyPlus with stagedUnits and its results saved.` };
    const ran = (d: SavedStagedDay): number => d.values.stage_1_hours ?? 0;
    const day = params.designDay ? saved.days.find((d) => d.designDay === params.designDay) : [...saved.days].sort((a, b) => ran(b) - ran(a))[0];
    if (!day) return { reason: `${mark}'s saved run has no design day ${String(params.designDay ?? "")}.` };
    const show = STAGED_UNIT_CHART_SHOWS.find((s) => s === params.show) ?? "modes";
    const metric = "settings" in model && model.settings.unitSystem === "metric";
    const line = (quantity: string, label: string, value: (v: number) => number): ChartSeries => ({
      id: quantity, label, emphasis: true,
      // The hour ending 15:00 is drawn at its middle.
      points: day.hours.flatMap((h) => { const v = h[quantity]; return v === undefined ? [] : [{ x: h.hour - 0.5, y: value(v) }]; }),
    });
    // Stages of a mode are drawn as one line: a sheet prints few line styles, and the hours of each stage are in the result.
    const kinds = unique(day.hours.flatMap((h) => Object.keys(h).filter((k) => k.startsWith("minutes_")).map((k) => k.replace(/_stage_\d+$/, "")))).toSorted();
    const minutes = (kind: string): ChartSeries => ({
      id: kind, label: stagedModeLabel(kind.slice("minutes_".length)),
      points: day.hours.map((h) => ({ x: h.hour - 0.5, y: Object.entries(h).reduce((a, [k, v]) => (k === kind || k.startsWith(`${kind}_stage_`) ? a + v : a), 0) })),
    });
    const series = show === "modes"
      ? kinds.map(minutes)
      : show === "temperature"
        ? [line("temperature", "Control room, hourly average", (v) => (metric ? v : convert(v, "degC", "degF")))]
        : [line("relative_humidity", "Control room, hourly average", (v) => v)];
    const all = series.flatMap((s) => s.points.map((p) => p.y));
    if (all.length === 0) return { reason: `${mark}: ${saved.reasons[0] ?? "the run reported no values"}` };
    // A temperature is read against its own range, not from zero.
    const step = metric ? 1 : 2;
    const [low, high] = [Math.floor(Math.min(...all) / step) * step - step, Math.ceil(Math.max(...all) / step) * step + 2 * step];
    const y = show === "modes" ? { min: 0, max: 80, step: 10 } : show === "temperature" ? { min: low, max: high, step } : { min: 0, ...chartAxis(all, [10, 20]) };
    return {
      title: `${mark}: ${TITLES[show]}, ${day.designDay}${saved.status === "out_of_date" ? " (OUT OF DATE)" : ""}`,
      x: { label: "Hour of the day", min: 0, max: 24, step: 3 },
      y: { label: show === "modes" ? "Minutes of the hour" : show === "temperature" ? `Temperature (${metric ? "°C" : "°F"})` : "Relative humidity (%)", ...y },
      series, markers: [],
      note: `${saved.run ?? ""}. ${saved.notes[0] ?? ""}${saved.status === "out_of_date" ? " The model changed after this run." : ""}`,
    };
  },
};
