// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from "node:sqlite";

// EnergyPlus 26.1 SQLite output. Keep timestep data local to the worker.
// Each input is [key, variable] or ["", meter]. No SQL comes from a caller.
interface Profile {
  op: string;
  inputs: [string, string][];
  dates?: string[];
  limit?: number;
}
const methods = new Set(["duration", "energy", "hourlyPeak", "hoursAbove", "coolingPeak", "netDrying", "billEnergy", "billDemand"]);
const hourly = (p: Profile) => ["duration", "energy", "hourlyPeak"].includes(p.op);
const billing = (p: Profile) => p.op === "billEnergy" || p.op === "billDemand";
const dayMs = 86400000;

function valid(p: unknown): p is Profile {
  if (!p || typeof p !== "object" || !("op" in p) || typeof p.op !== "string" || !methods.has(p.op) ||
    !("inputs" in p) || !Array.isArray(p.inputs) || !p.inputs.length || p.inputs.length > 512 ||
    !p.inputs.every((pair: unknown) => Array.isArray(pair) && pair.length === 2 &&
      pair.every(x => typeof x === "string" && x.length <= 256))) return false;
  if ("dates" in p && p.op !== "billEnergy" && p.op !== "billDemand") return false;
  if (p.op === "hoursAbove") return "limit" in p && Number.isFinite(p.limit) && p.inputs.length === 1;
  if (p.op === "netDrying") return p.inputs.length >= 3 && p.inputs.length % 2 === 1;
  if (p.op === "billEnergy" || p.op === "billDemand") {
    if (!("dates" in p) || !Array.isArray(p.dates) || p.dates.length !== 13) return false;
    const dates = p.dates;
    return dates.every((d, i) => typeof d === "string" && /^\d{4}-\d\d-\d\d$/.test(d) &&
      Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d) && (!i || d > dates[i - 1]));
  }
  return true;
}

interface Sample {
  index: number;
  day: number;
  month: number;
  minutes: number;
}

// Check the actual reporting intervals, including the last interval ending
// at midnight. Design days and warmup timesteps must never enter a series.
function timeline(db: DatabaseSync, type: number): Sample[] {
  const rows = db.prepare(`SELECT TimeIndex, Year, Month, Day, Hour, Minute, Interval FROM Time
    JOIN EnvironmentPeriods USING(EnvironmentPeriodIndex) WHERE EnvironmentType=3
    AND WarmupFlag=0 AND IntervalType=? ORDER BY TimeIndex LIMIT 527041`).iterate(type);
  const result: Sample[] = [];
  let end: number | undefined;
  for (const r of rows) {
    const day = Date.UTC(Number(r.Year), Number(r.Month) - 1, Number(r.Day)) / dayMs;
    const minutes = Number(r.Interval);
    const next = day * 1440 + Number(r.Hour) * 60 + Number(r.Minute);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60 || (type === 1 && minutes !== 60) ||
      next - minutes !== (end ?? day * 1440)) return [];
    end = next;
    result.push({ index: Number(r.TimeIndex), day, month: Number(r.Month) - 1, minutes });
  }
  const first = result[0];
  if (!first || !end || (end / 1440 - first.day !== 365 && end / 1440 - first.day !== 366)) return [];
  return result;
}

function reduce(p: Profile, times: Sample[], inputs: Float64Array[]): number[] | null {
  const first = times[0], last = times[times.length - 1];
  if (!first || !last || (p.op === "duration" && times.length !== 8760)) return null;
  const dates = p.dates?.map(d => Date.parse(d) / dayMs);
  if (billing(p)) {
    if (!dates || dates[0] !== first.day || dates[12] !== last.day + 1 || times.some(t => t.minutes !== 15)) return null;
  } else if (first.month !== 0 || last.month !== 11 || new Date(first.day * dayMs).getUTCDate() !== 1 ||
    new Date(last.day * dayMs).getUTCDate() !== 31) return null;
  const months = Array<number>(12).fill(0);
  const ranked: number[] = [];
  let cycle = 0;
  for (const [i, t] of times.entries()) {
    if (dates && t.day >= (dates[cycle + 1] ?? Infinity)) cycle++;
    const m = dates ? cycle : t.month;
    const sum = inputs.reduce((v, a) => v + (a[i] ?? NaN), 0);
    const seconds = t.minutes * 60;
    let value = sum / 3600000; // J to kWh. An hourly total is also the mean kW.
    switch (p.op) {
      case "duration": ranked.push(value); continue;
      case "hoursAbove": value = sum > Number(p.limit) ? seconds / 3600 : 0; break;
      case "coolingPeak": value = sum * 0.003412141633; break; // W to thousand Btu/h
      case "billDemand": value = sum / seconds / 1000; break;
      case "netDrying":
        // Dry air mass flow times the room minus supply humidity ratio.
        // Keep negative intervals (supply adds moisture).
        value = 0;
        for (let j = 1; j < inputs.length; j += 2) {
          value += seconds * Number(inputs[j]?.[i]) * (Number(inputs[0]?.[i]) - Number(inputs[j + 1]?.[i]));
        }
        break;
    }
    months[m] = ["hourlyPeak", "billDemand", "coolingPeak"].includes(p.op)
      ? Math.max((months[m] ?? NaN), value) : (months[m] ?? NaN) + value;
  }
  if (!ranked.length) return months;
  ranked.sort((a, b) => b - a);
  return Array.from({ length: 41 }, (_, i) => ranked[Math.round((ranked.length - 1) * i / 40)] ?? NaN);
}

function collect(db: DatabaseSync, profiles: Profile[]): (number[] | null)[] {
  const hours = timeline(db, 1), steps = timeline(db, -1);
  const dictionary = new Map<string, number>();
  const key = (k: string, v: string, f: string, u: string) => JSON.stringify([k.toUpperCase(), v.toUpperCase(), f, u]);
  for (const row of db.prepare("SELECT * FROM ReportDataDictionary").iterate()) {
    const id = key(String(row.KeyValue ?? ""), String(row.Name), String(row.ReportingFrequency), String(row.Units));
    dictionary.set(id, dictionary.has(id) ? -1 : Number(row.ReportDataDictionaryIndex));
  }
  const series = new Map<number, { t: Sample[]; values: Float64Array; count: number }>();
  let size = 0;
  const groups = profiles.map(p => {
    const t = hourly(p) ? hours : steps;
    const ids = p.inputs.map(([k, v], j) => {
      const unit = p.op === "netDrying" ? (j === 0 ? "" : j % 2 ? "kg/s" : "kgWater/kgDryAir")
        : p.op === "coolingPeak" ? "W" : p.op === "hoursAbove" ? "%" : "J";
      const id = dictionary.get(key(k, v, hourly(p) ? "Hourly" : "Zone Timestep", unit));
      if (!id || id < 0) return -1;
      if (!series.has(id)) {
        size += t.length;
        if (size > 12000000) throw new Error("Too many annual chart samples. Select fewer rooms or charts.");
        series.set(id, { t, values: new Float64Array(t.length), count: 0 });
      }
      return id;
    });
    return { p, t, ids };
  });
  if (series.size) {
    const rows = db.prepare(`SELECT d.TimeIndex, d.ReportDataDictionaryIndex, d.Value FROM ReportData d
      JOIN Time t USING(TimeIndex) JOIN EnvironmentPeriods USING(EnvironmentPeriodIndex)
      WHERE EnvironmentType=3 AND WarmupFlag=0 ORDER BY d.ReportDataIndex`);
    for (const row of rows.iterate()) {
      const s = series.get(Number(row.ReportDataDictionaryIndex));
      if (!s) continue;
      if (s.t[s.count]?.index !== row.TimeIndex || typeof row.Value !== "number" || !Number.isFinite(row.Value)) {
        s.count = -1;
      } else s.values[s.count++] = row.Value;
    }
  }
  return groups.map(({ p, t, ids }) => {
    if (!t.length || ids.some(id => series.get(id)?.count !== t.length)) return null;
    const values = reduce(p, t, ids.map(id => series.get(id)?.values ?? new Float64Array()));
    return values?.every(Number.isFinite) ? values : null;
  });
}

export async function annualProfiles(path: string, requests: unknown): Promise<(number[] | null)[]> {
  if (!Array.isArray(requests) || requests.length > 128 || !requests.every(valid) ||
    requests.reduce((n, p) => n + p.inputs.length, 0) > 4096) throw new Error("Invalid annual chart requests.");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path, { readOnly: true });
  try { return collect(db, requests); } finally { db.close(); }
}
