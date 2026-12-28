// SPDX-License-Identifier: Apache-2.0
import {
  analysisInputDigest, analysisResultId, analysisResultOf, analysisResultStatus,
  asElementId, chartDefinitionSchema, defineChartSource, elementsOfKind, isLiveElement,
  type ChartDefinition, type Command, type ElementId, type ModelState,
} from "@permitzip/bim-kernel";
import { z } from "zod";
import { annualSimulation, thermalResultWatch } from "./unit-air-record";
import type { ThermalSolveResult } from "./solver/types";

const SOURCE = "thermal.annual_comfort";
const limit = z.number().int().min(32).max(120);
const rooms = z.array(z.object({ id: z.string().min(1), label: z.string().min(1).max(200), initialPercent: z.number().min(0).max(100).optional() })).min(1).max(100);
const options = z.strictObject({ rooms, limitF: limit });
const requestKey = (spaceId: string, limitF: number) => limitF + "/" + spaceId;
const analysis = (f: number) => "thermal.annual_above_" + f + "F";

// Only a named, explicitly opted-in seed table can become a linked source.
// Keep ordinary typed tables intact even if they happen to have the same headings.
const seed = z.object({
  columns: z.tuple([
    z.object({ id: z.literal("room") }), z.object({ id: z.literal("time"), unit: z.literal("%") }),
    z.object({ id: z.literal("spaceId") }), z.object({ id: z.literal("limitF"), unit: z.literal("degF") }),
  ]),
  rows: z.array(z.tuple([z.string(), z.number().min(0).max(100), z.string(), limit])).min(1).max(100),
});

function seedBinding(chart: ChartDefinition) {
  const [s] = chart.sources;
  if (chart.sources.length !== 1 || !s) return;
  if (s.source !== "table" || s.id !== "annualComfort" || chart.layers.length !== 1 ||
    chart.layers[0]?.fields.x !== "room" || chart.layers[0].fields.y !== "time") return;
  // An upgrade cannot remove a field that still drives a series, a label or a reference line.
  const available = (field: string) => field === "room" || field === "time";
  if (!Object.values(chart.layers[0].fields).every(available) ||
    chart.references?.some(r => "field" in r.at && !available(r.at.field))) return;
  const rows = seed.safeParse(s.params).data?.rows;
  const limitF = rows?.[0]?.[3];
  if (!rows || !rows.every(row => row[3] === limitF)) return;
  return options.safeParse({ limitF, rooms: rows.map(([label, , id]) => ({ id, label })) }).data;
}

/** Iterate each named annual series. A legacy table is eligible only
 * during export, before it has joined the shared room results. */
function* bindings(model: ModelState, includeSeeds: boolean) {
  for (const view of elementsOfKind(model.elements, "view")) {
    if (!isLiveElement(view) || !view.props?.chart) continue;
    const chart = view.props.chart;
    if (includeSeeds) {
      const link = seedBinding(chart);
      if (link) yield { link, view };
    }
    for (const source of chart.sources) {
      if (source.source !== SOURCE) continue;
      const link = options.safeParse(source.params).data;
      if (link) yield { link, view };
    }
  }
}

/**
 * A room has one result per limit. Replacing just part of any linked chart
 * would mix different runs and erase its last complete plot. Follow shared
 * room keys transitively, leaving unrelated charts and limits independent.
 * A typed table reads its own values until its first complete upgrade.
 */
function incompleteChartKeys(model: ModelState, available: ReadonlySet<string>): Set<string> {
  const neighbors = new Map<string, string[]>();
  const blocked = new Set<string>();
  for (const { link } of bindings(model, false)) {
    let last: string | undefined;
    for (const room of link.rooms) {
      const key = requestKey(room.id, link.limitF);
      if (!available.has(key)) blocked.add(key);
      if (!neighbors.has(key)) neighbors.set(key, []);
      if (last !== undefined) {
        neighbors.get(last)?.push(key);
        neighbors.get(key)?.push(last);
      }
      last = key;
    }
  }
  for (const key of blocked) {
    for (const neighbor of neighbors.get(key) ?? []) blocked.add(neighbor);
  }
  return blocked;
}

/** One annual report per distinct zone and threshold, independent of sheet count. */
export interface ComfortRequest {
  readonly spaceId: ElementId;
  readonly zone: string;
  readonly limitF: number;
}
export interface ComfortReading extends ComfortRequest {
  readonly aboveHours: number;
  readonly totalHours: number;
}

export function comfortRequests(model: ModelState, zones: ReadonlyMap<string, ElementId>, warnings: string[]): ComfortRequest[] {
  const bySpace = new Map<string, string>();
  const split = new Set<string>();
  for (const [zone, id] of zones) {
    if (bySpace.has(id)) split.add(id);
    bySpace.set(id, zone);
  }
  const requests = new Map<string, ComfortRequest>();
  for (const { link, view } of bindings(model, true)) {
    if (link.rooms.some(r => !bySpace.has(r.id) || split.has(r.id))) {
      warnings.push("Select rooms with one thermal zone each to refresh " + view.name + ".");
      continue;
    }
    for (const { id } of link.rooms) {
      const zone = bySpace.get(id);
      if (zone) requests.set(requestKey(id, link.limitF), { spaceId: asElementId(id), zone, limitF: link.limitF });
    }
  }
  const before = requests.size;
  for (const key of incompleteChartKeys(model, new Set(requests.keys()))) requests.delete(key);
  if (requests.size < before) warnings.push("Run all rooms on linked annual charts together. Shared rooms keep their previous results.");
  return [...requests.values()].sort((a, b) => a.limitF - b.limitF || (a.zone < b.zone ? -1 : a.zone > b.zone ? 1 : 0));
}

const thresholdC = (f: number) => (f - 32) / 1.8;

/** EnergyPlus 26.1 Output:Table:TimeBins counts zone timestep duration.
 * GatherBinResultsForTimestep rounds to 0.0001°C with a sub-degree bin.
 * The lower edge is inclusive, so move just past the threshold to exclude equality. */
export function comfortTables(requests: readonly ComfortRequest[]) {
  // The engine only registers keys for reported variables. Request a single
  // value per zone and run period even on exports without timestep outputs.
  const variable_name = "Zone Mean Air Temperature";
  const zones = [...new Set(requests.map(r => r.zone))];
  const variables = Object.fromEntries(zones.map((zone, i) => ["Comfort room " + i, {
    variable_name, key_value: zone, reporting_frequency: "RunPeriod",
  }]));
  const bins = Object.fromEntries(requests.map(({ zone, limitF }, i) => ["Comfort " + i, {
    variable_name, key_value: zone, variable_type: "Temperature",
    interval_start: thresholdC(limitF) + 1e-9, interval_size: 0.5, interval_count: 1,
  }]));
  return { "Output:Variable": variables, "Output:Table:TimeBins": bins };
}

/** Read the annual totals, never the sizing days, month or hour subtotals.
 * A report with missing, ambiguous or partial coverage cannot replace an earlier run. */
export function readComfort(requests: readonly ComfortRequest[], csv: string | undefined, warnings: string[]): ComfortReading[] {
  if (!requests.length) return [];
  const missing = () => {
    warnings.push("Annual comfort charts were not refreshed. Check the full-year Time Bin Results in eplustbl.csv for every selected room.");
    return [];
  };
  if (!csv) return missing();
  const key = (zone: string, c: number) => zone.trim().toUpperCase() + "/" + c.toFixed(4);
  const wanted = new Map(requests.map(r => [key(r.zone, thresholdC(r.limitF)), r]));
  const readings = new Map<string, ComfortReading>();
  let zone = "", report = false, match = "";
  for (const raw of csv.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("REPORT:,")) {
      report = line.toUpperCase() === "REPORT:,ZONE MEAN AIR TEMPERATURE [C]";
      zone = match = "";
    } else if (report && line.startsWith("FOR:,")) {
      zone = line.slice(5).replace(/^"|"$/g, "");
      match = "";
    } else if (zone && line.startsWith(",Interval Start,")) {
      const edge = /^,Interval Start,less than,(-?\d+\.\d+)<=,equal to or more than,Row$/i.exec(line);
      match = edge ? key(zone, Number(edge[1])) : "";
    } else if (match && line.startsWith(",Total,")) {
      const request = wanted.get(match);
      if (request) {
        const cells = line.split(",").slice(2);
        if (readings.has(match) || cells.length !== 4 || cells.some(s => !/^\d+(\.\d+)?$/.test(s.trim()))) return missing();
        const [below, middle, high, totalHours] = cells.map(Number) as [number, number, number, number];
        if (below > totalHours || (totalHours !== 8760 && totalHours !== 8784) || Math.abs(below + middle + high - totalHours) > 0.021) return missing();
        readings.set(match, { ...request, aboveHours: totalHours - below, totalHours });
      }
      match = "";
    }
  }
  const rows = [...readings.values()];
  return rows.length === requests.length && rows.every(r => r.totalHours === rows[0]?.totalHours) ? rows : missing();
}

function annualRoom(record: ReturnType<typeof analysisResultOf>, id: string, limitF: number) {
  if (!annualSimulation(record, id, analysis(limitF), 4)) return;
  const value = (quantity: string, unit: string) => record.values.find(v =>
    v.key === "room" && v.quantity === quantity && v.unit === unit)?.value;
  const duration = value("duration", "h"), above = value("above", "h"), share = value("share", "%");
  if (value("threshold", "degF") !== limitF || (duration !== 8760 && duration !== 8784) ||
    above == null || above < 0 || above > duration || share == null || share < 0 || share > 100 ||
    Math.abs(100 * above / duration - share) > 1e-9) return;
  return { duration, share };
}

/** Saved results are shared by charts looking at the same rooms and limit. */
export const ANNUAL_COMFORT_SOURCE = defineChartSource({
  id: SOURCE,
  label: "EnergyPlus annual room temperatures",
  params: options,
  choices: () => [],
  read: (model, { rooms, limitF }) => {
    const ids = rooms.map(r => r.id);
    const from = "EnergyPlus";
    const tag = analysis(limitF);
    const records = ids.map(id => analysisResultOf(model.elements, id, tag));
    const reads = {
      ids: [...new Set([...ids, ...ids.map(id => analysisResultId(id, tag)), ...records.flatMap(r => r?.watchedIds ?? [])])],
      kinds: [...new Set(records.flatMap(r => r?.watchedKinds ?? []))],
    };
    if (ids.some(id => {
      const space = model.elements[id];
      return space?.kind !== "space" || !isLiveElement(space);
    })) return { refused: "A room in this chart is missing. Select the rooms again", reads };
    const samples = rooms.map((room, i) => annualRoom(records[i] ?? null, room.id, limitF));
    if (records.some((r, i) => r && !samples[i])) {
      return { refused: "Save a complete annual EnergyPlus temperature result for these rooms", reads };
    }
    // An expanded chart can subscribe before the new rooms have results.
    // Use the complete set of starting values, never a mix of typed and saved rows.
    const initial = records.some(r => !r) || new Set(records.map(r => r?.ranAt)).size !== 1 ||
      new Set(samples.map(s => s?.duration)).size !== 1;
    const values = initial ? rooms.map(r => r.initialPercent) : samples.map(s => s?.share);
    if (values.some(v => v == null)) {
      return { refused: "Save one full-year EnergyPlus run for all selected rooms or supply each room’s initialPercent when creating the chart", reads };
    }
    const stale = records.some(r => r && analysisResultStatus(model, r) !== "current");
    return {
      rowCount: rooms.length, elementIds: ids, rowsAre: "rooms", reads,
      columns: [
        { id: "room", label: "Room", values: { type: "text", values: rooms.map(r => r.label) } },
        { id: "time", label: "Year above " + limitF + "°F", unit: "%",
          values: { type: "quantity", kind: "ratio", values: Float64Array.from(values, v => v == null ? NaN : v / 100) } },
      ],
      status: initial ? { kind: "typed" } : stale ? { kind: "out_of_date", from } : { kind: "saved", from },
    };
  },
});

export function comfortCommands(model: ModelState, result: Pick<ThermalSolveResult, "status" | "engineVersion" | "watchedElementIds" | "annualComfort">, run: { ranAt: string }): Command[] {
  const rows = result.annualComfort;
  if (result.status !== "succeeded" || !rows?.length) return [];
  const blocked = incompleteChartKeys(model, new Set(rows.map(r => requestKey(r.spaceId, r.limitF))));
  const watch = thermalResultWatch(model, result.watchedElementIds);
  const ranOnInputs = analysisInputDigest(model, watch);
  const commands: Command[] = [];
  const found = new Set<string>();
  for (const { spaceId, limitF, aboveHours, totalHours } of rows) {
    if (!Number.isFinite(aboveHours) || aboveHours < 0 || aboveHours > totalHours ||
        (totalHours !== 8760 && totalHours !== 8784) || !limit.safeParse(limitF).success ||
        totalHours !== rows[0]?.totalHours || !isLiveElement(model.elements[spaceId]) || model.elements[spaceId]?.kind !== "space") return [];
    if (blocked.has(requestKey(spaceId, limitF))) continue;
    const id = analysisResultId(spaceId, analysis(limitF));
    if (found.has(id)) return [];
    found.add(id);
    commands.push({
      type: "save_analysis_result", subjectId: spaceId, analysis: analysis(limitF), source: "simulation",
      engine: "EnergyPlus", engineVersion: result.engineVersion, ranAt: run.ranAt,
      watchedIds: [...watch.watchedIds], watchedKinds: [...(watch.watchedKinds ?? [])], ranOnInputs,
      values: [
        { key: "room", mode: "annual", quantity: "above", value: aboveHours, unit: "h" },
        { key: "room", mode: "annual", quantity: "duration", value: totalHours, unit: "h" },
        { key: "room", mode: "annual", quantity: "threshold", value: limitF, unit: "degF" },
        { key: "room", mode: "annual", quantity: "share", value: 100 * aboveHours / totalHours, unit: "%" },
      ],
    });
  }
  // A chart created on an older host can display the last known values in
  // a named table until the first complete writeback. Preserve its view ID.
  for (const view of elementsOfKind(model.elements, "view")) {
    if (!isLiveElement(view)) continue;
    const chart = view.props?.chart;
    const source = chart?.sources[0];
    if (!chart || source?.source !== "table") continue;
    const link = seedBinding(chart);
    if (!link || !link.rooms.every(r => found.has(analysisResultId(r.id, analysis(link.limitF))))) continue;
    commands.push({ type: "set_view_properties", viewId: view.id, props: { chart: chartDefinitionSchema.parse({
      ...chart, sources: [{ id: source.id, source: SOURCE, params: link }],
    }) } });
  }
  return commands;
}
