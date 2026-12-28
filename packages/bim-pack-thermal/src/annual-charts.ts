// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  TABLE_CHART_SOURCE, analysisInputDigest, analysisResultId, analysisResultOf, analysisResultStatus,
  canonicalJson, chartAxisClipsData, evaluateChart, chartDefinitionSchema, defineChartSource, elementsOfKind, isLiveElement, payloadDigest, utf8Bytes,
  type ChartDefinition, type Command, type ElementId, type ModelState,
} from "@permitzip/bim-kernel";
import { annualSimulation, thermalResultWatch } from "./unit-air-record";

const SOURCE = "thermal.annual_series";
const input = z.tuple([z.string().max(256), z.string().min(1).max(256)]);
const inputs = z.array(input).min(1).max(512).refine(xs => new Set(xs.map(x => canonicalJson(x).toUpperCase())).size === xs.length);
const energy = z.strictObject({ op: z.literal("energy"), inputs });
const profile = z.union([
  energy,
  z.strictObject({ op: z.enum(["duration", "hourlyPeak", "coolingPeak"]), inputs }),
  z.strictObject({ op: z.literal("netDrying"), inputs: inputs.refine(xs => xs.length >= 3 && xs.length % 2 === 1) }),
  z.strictObject({ op: z.literal("hoursAbove"), inputs: inputs.length(1), limit: z.number().min(0).max(100) }),
]);
const bill = z.strictObject({
  op: z.enum(["billEnergy", "billDemand"]), inputs: z.tuple([z.tuple([z.literal(""), z.literal("Electricity:Facility")])]),
  dates: z.array(z.iso.date()).length(13).refine(ds => ds.every((v, i) => !i || v > (ds[i - 1] ?? ""))),
});
const fraction = z.number().min(0).max(1);
const area = z.strictObject({ direct: energy, ideal: energy, share: fraction });
const scope = { version: z.literal(1), zones: z.number().int().positive(), digits: z.number().int().min(0).max(6) };
const study = z.union([
  z.strictObject({ ...scope, profiles: z.tuple([profile, profile]), share: fraction.optional() }),
  z.strictObject({ ...scope, profiles: z.tuple([bill]), observed: z.array(z.number().nonnegative()).length(12),
    zoneNames: z.array(z.string().min(1)).min(1).max(512) }),
  z.strictObject({ ...scope, cost: z.strictObject({
    areas: z.tuple([area, area]), shared: energy, area: z.union([z.literal(0), z.literal(1)]),
    fixed: z.number().nonnegative(), rate: z.number().nonnegative(), cop: z.number().positive(),
  }).refine(c => Math.abs(c.areas[0].share + c.areas[1].share - 1) < 1e-9) }),
]);
const column = z.object({ id: z.string(), label: z.string(), unit: z.string().optional() });
const params = z.object({
  annualStudy: study, columns: z.tuple([column, column, column]),
  rows: z.array(z.tuple([z.union([z.string(), z.number()]), z.number(), z.number()])).max(41),
  viewId: z.string().optional(),
});
type Binding = z.infer<typeof params>;
type Profile = z.infer<typeof profile> | z.infer<typeof bill>;
type Study = Binding["annualStudy"];
const units = { duration: "kW", hourlyPeak: "kW", energy: "kWh", coolingPeak: "MBH", hoursAbove: "h",
  netDrying: "kg", billEnergy: "kWh", billDemand: "kW" };
const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

function queries(s: Study): Profile[] {
  if ("profiles" in s) return s.profiles;
  return [s.cost.shared, ...s.cost.areas.flatMap(a => [a.direct, a.ideal])];
}

function binding(chart: ChartDefinition): Binding | undefined {
  const [source] = chart.sources;
  if (chart.sources.length !== 1 || !source?.params?.annualStudy || !["table", SOURCE].includes(source.source)) return;
  const b = params.safeParse(source.params).data;
  if (!b) return;
  return checked(b);
}

// Apply the same row, period and unit contract while displaying a saved result.
function checked(b: Binding): Binding | undefined {
  const s = b.annualStudy;
  const duration = "profiles" in s && s.profiles[0].op === "duration";
  const unit = "cost" in s ? "USD" : units[s.profiles[0].op];
  if (b.rows.length !== (duration ? 41 : 12) || b.columns.slice(1).some(c => c.unit !== unit) ||
    ("profiles" in s && s.profiles.some(p => units[p.op] !== unit || (p.op === "duration") !== duration))) return;
  if ("observed" in s) {
    if (b.rows.some(([x, v], i) => x !== months[Number(s.profiles[0].dates[i + 1]?.slice(5, 7)) - 1] || v !== s.observed[i])) return;
  } else if (b.rows.some(([x], i) => x !== (duration ? i * 219 : months[i]))) return;
  if ("share" in s && s.share !== undefined && unit !== "kWh") return;
  return b;
}

export interface AnnualChartPlan {
  readonly profiles: Profile[];
  readonly charts: { viewId: ElementId; binding: Binding; indexes: number[] }[];
}

/** The chart opts in explicitly. Never identify an area or a meter by a sheet title. */
export function annualChartPlan(model: ModelState, zones: readonly string[], warnings: string[]): AnnualChartPlan {
  const plan: AnnualChartPlan = { profiles: [], charts: [] };
  const index = new Map<string, number>();
  for (const v of elementsOfKind(model.elements, "view")) {
    if (!isLiveElement(v)) continue;
    const chart = v.props?.chart;
    if (!chart?.sources[0]?.params?.annualStudy) continue;
    const b = binding(chart);
    if (!b || (chart.sources[0].source === SOURCE && b.viewId !== v.id)) { warnings.push("Check annual series, periods and units for " + v.name + "."); continue; }
    const s = b.annualStudy;
    if (s.zones !== zones.length || ("zoneNames" in s &&
      canonicalJson([...s.zoneNames].sort()) !== canonicalJson([...zones].sort()))) {
      warnings.push(v.name + " belongs to a different set of zones. Its previous results are retained.");
      continue;
    }
    const indexes = queries(s).map(q => {
      const key = canonicalJson(q);
      const prior = index.get(key);
      if (prior !== undefined) return prior;
      const i = plan.profiles.push(q) - 1;
      index.set(key, i);
      return i;
    });
    plan.charts.push({ viewId: v.id, binding: b, indexes });
  }
  return plan;
}

/** Request only the variables used by these charts. Preserve all existing output objects. */
export function annualChartOutputs(plan: AnnualChartPlan, doc: Record<string, unknown>) {
  const objects = (key: string) => z.record(z.string(), z.record(z.string(), z.unknown())).safeParse(doc[key]).data ?? {};
  const outputs = { "Output:Meter": { ...objects("Output:Meter") }, "Output:Variable": { ...objects("Output:Variable") } };
  for (const p of plan.profiles) {
    const freq = ["energy","duration","hourlyPeak"].includes(p.op) ? "Hourly" : "Timestep";
    for (const [key, variable] of p.inputs) {
      const group = key ? outputs["Output:Variable"] : outputs["Output:Meter"];
      const same = (x: unknown, y: string) => typeof x === "string" && x.toUpperCase() === y.toUpperCase();
      if (Object.values(group).some(o => same(o.reporting_frequency, freq) && (key
        ? same(o.variable_name, variable) && (same(o.key_value, key) || o.key_value === "*")
        : same(o.key_name, variable)))) continue;
      let n = Object.keys(group).length;
      while (group["Annual chart " + n]) n++;
      group["Annual chart " + n] = { reporting_frequency: freq, ...(key ? { key_value: key, variable_name: variable } : { key_name: variable }) };
    }
  }
  return { ...outputs, ...(!doc["Output:SQLite"] ? { "Output:SQLite": { "Annual charts": { option_type: "Simple" } } } : {}) };
}

type Reading = { viewId: ElementId; rows: Binding["rows"]; study: Study };
function costAt(c: Extract<Study, { cost: unknown }>["cost"], values: number[], allowance: boolean) {
  // Allocate the one fixed charge in proportion to each area's electricity in this scenario.
  const [shared = NaN, first = NaN, idealFirst = NaN, second = NaN, idealSecond = NaN] = values;
  const left = first + shared * c.areas[0].share + (allowance ? idealFirst / c.cop : 0);
  const right = second + shared * c.areas[1].share + (allowance ? idealSecond / c.cop : 0);
  const total = left + right;
  return total > 0 ? (c.area === 0 ? left : right) * (c.rate + c.fixed / total) : NaN;
}

export function readAnnualCharts(plan: AnnualChartPlan, raw: unknown, warnings: string[]): Reading[] {
  const data = z.array(z.array(z.number()).max(41).nullable()).length(plan.profiles.length).safeParse(raw).data;
  const result: Reading[] = [];
  for (const { viewId, binding: b, indexes } of plan.charts) {
    const s = b.annualStudy;
    if (!data || indexes.some(i => data[i]?.length !== b.rows.length)) {
      warnings.push("Kept " + viewId + ". Check the annual worker, reporting keys and dates.");
      continue;
    }
    const rows = b.rows.map(([x], i): Binding["rows"][number] => {
      const v = indexes.map(k => data[k]?.[i] ?? NaN);
      const round = (n: number) => Number(n.toFixed(s.digits));
      if ("cost" in s) return [x, round(costAt(s.cost, v, false)), round(costAt(s.cost, v, true))];
      if ("observed" in s) return [x, s.observed[i] ?? NaN, round((v[0] ?? NaN))];
      return [x, round((v[0] ?? NaN) * (s.share ?? 1)), round((v[1] ?? NaN) * (s.share ?? 1))];
    });
    if (rows.some(r => !Number.isFinite(r[1]) || !Number.isFinite(r[2]))) {
      warnings.push("Check the area totals and fixed charge for " + viewId + ".");
      continue;
    }
    result.push({ viewId, rows, study: s });
  }
  return result;
}

const analysis = (s: Study) => "thermal.chart." + payloadDigest(utf8Bytes(canonicalJson(s))).split(":").pop();

export const ANNUAL_SERIES_SOURCE = defineChartSource({
  id: SOURCE, label: "EnergyPlus annual series", params,
  read(model, b) {
    const id = b.viewId;
    if (!id) return { refused: "Link the chart to a saved run.", reads: {} };
    const tag = analysis(b.annualStudy);
    const record = analysisResultOf(model.elements, id, tag);
    const reads = { ids: [id, analysisResultId(id, tag), ...(record?.watchedIds ?? [])], kinds: record?.watchedKinds ?? [] };
    const unit = b.columns[1].unit;
    if (!checked(b) || !unit) return { refused: "Check the annual series, periods and units.", reads };
    if (!annualSimulation(record, id, tag, b.rows.length * 2)) {
      return { refused: "Save a full annual EnergyPlus run to update this chart.", reads };
    }
    // A record may store values in a different order. Require exactly one
    // matching cell in the study's units for each row and each series.
    const cell = (i: number, j: number) => record.values.find(v =>
      v.key === String(i) && v.quantity === "series" + j && v.unit === unit)?.value;
    const rows = b.rows.map(([x], i) => [x, cell(i, 1), cell(i, 2)]);
    if (rows.some(row => row.some(v => v == null))) return { refused: "Check the saved annual series and units.", reads };
    const study = b.annualStudy;
    if ("observed" in study && rows.some((row, i) => row[1] !== study.observed[i])) {
      return { refused: "The saved billing series differs from the original observations. Check the bills and save a new run.", reads };
    }
    const table = TABLE_CHART_SOURCE.read(model, { columns: b.columns, rows });
    if ("refused" in table) return table;
    const from = "observed" in b.annualStudy ? "Billing records and EnergyPlus" : "EnergyPlus";
    return { ...table, reads, status: { kind: analysisResultStatus(model, record) === "current" ? "saved" : "out_of_date", from } };
  },
});

export function annualChartCommands(model: ModelState, result: {
  status: string; watchedElementIds: readonly ElementId[]; engineVersion: string; annualCharts?: readonly Reading[];
}, run: { ranAt: string }): Command[] {
  if (result.status !== "succeeded" || !result.annualCharts?.length) return [];
  const watch = thermalResultWatch(model, result.watchedElementIds);
  const ranOnInputs = analysisInputDigest(model, watch);
  const records: Command[] = [], links: Command[] = [];
  for (const { viewId, rows, study } of result.annualCharts) {
    const view = model.elements[viewId];
    if (view?.kind !== "view" || !isLiveElement(view) || !view.props?.chart) continue;
    const chart = view.props.chart, b = binding(chart);
    if (!b || canonicalJson(b.annualStudy) !== canonicalJson(study)) continue;
    const unit = b.columns[1].unit;
    if (!unit) continue;
    records.push({
      type: "save_analysis_result", subjectId: viewId, analysis: analysis(study), source: "simulation",
      engine: "EnergyPlus", engineVersion: result.engineVersion, ranAt: run.ranAt,
      watchedIds: [...watch.watchedIds], watchedKinds: [...(watch.watchedKinds ?? [])], ranOnInputs,
      values: rows.flatMap((row, i) => [1, 2].map(j => ({
        key: String(i), mode: "annual", quantity: "series" + j, value: Number(row[j]), unit,
      }))),
    });
    const [s] = chart.sources;
    if (!s) continue;
    const migrate = s.source === "table";
    const source = migrate ? { ...s, source: SOURCE, params: { ...b, viewId, rows } } : s;
    // Release a fixed range only when the refreshed points would be clipped.
    const axes = { ...chart.axes };
    let changed = false;
    // Evaluate the incoming rows before the saved record is replaced. The
    // table has exactly the columns the annual source sends to the plotter.
    const fixed = (["x", "y"] as const).filter(key => axes[key]?.min !== undefined || axes[key]?.max !== undefined);
    // Legacy annual charts stored their numeric limits in the series unit.
    // Give those limits a unit before asking the plotter to evaluate them.
    for (const key of fixed) {
      const axis = axes[key];
      if (axis && !axis.unit && chart.layers.some(l => l.aggregate !== "count" &&
        b.columns.slice(1).some(c => c.id === l.fields[key]))) {
        axes[key] = { ...axis, unit };
        changed = true;
      }
    }
    const plot = fixed.length ? evaluateChart(model, { ...chart, axes,
      sources: [{ ...s, source: "table", params: { columns: b.columns, rows } }],
    }) : undefined;
    for (const key of fixed) {
      const axis = axes[key];
      if (axis && plot && "drawing" in plot && chartAxisClipsData(plot.drawing, key)) {
        axes[key] = { ...axis, min: undefined, max: undefined, step: undefined };
        changed = true;
      }
    }
    if (migrate || changed) {
      links.push({ type: "set_view_properties", viewId, props: {
        chart: chartDefinitionSchema.parse({ ...chart, axes: changed ? axes : chart.axes, sources: [source] }),
      } });
    }
  }
  return [...records, ...links];
}
