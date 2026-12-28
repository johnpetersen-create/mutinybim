import {
  CHART_SIZE_MM,
  chartDefinitionSchema,
  chartSources,
  chartSpaces,
  chartStatusText,
  evaluateChart,
  type ChartAggregate,
  type ChartAxisDefinition,
  type ChartAxisScale,
  type ChartDefinition,
  type ChartDrawing,
  type ChartMark,
  type ChartNamed,
  type ChartReads,
  type ChartStyle,
  type ModelState,
} from "@permitzip/bim-kernel";
import { fromSI, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { scheduleReadIssue } from "./kit-documents";
import { ScriptReadError } from "./slice";
import { onWorking, sliceOf } from "./working";

export type { ChartAggregate, ChartAxisDefinition, ChartMark, ChartNamed, ChartStyle } from "@permitzip/bim-kernel";

/**
 * `charts`: graphs drawn from the model and kept in step with it. A chart
 * stores where its numbers come from and which columns go where, never lines,
 * so it redraws when they change. Place one with `documents.place`.
 */

/** Where a chart's rows come from: `charts.schedule(...)`, `charts.table(...)`, or an add-on's source by id (`charts.sources` lists them). */
export interface ChartDataSpec {
  readonly source: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface ChartTableSpec {
  /** Numbers under a column with a `unit` are in that unit ("MBH", "degF", "h"). */
  readonly columns: readonly { readonly id: string; readonly label: string; readonly unit?: string }[];
  readonly rows: readonly (readonly (string | number | null)[])[];
}

export interface ChartLayerSpec {
  readonly mark: ChartMark;
  /** Channel to column id: `x`, `y`, `yTo` (a band's other edge), `series` (one line or bar per value), `label`, or what the space takes. */
  readonly fields: Readonly<Record<string, string>>;
  /** Which of `sources` it draws. Leave out with `data`. */
  readonly source?: string;
  /** How rows that share a place become one value. Without it they are refused. */
  readonly aggregate?: ChartAggregate;
  /** Print each bar's number at its end. Default: when there are few enough bars to read them. */
  readonly values?: boolean;
  readonly stacked?: boolean;
  /** `rows` joins points as the source lists them; `x` from left to right. */
  readonly order?: "x" | "rows";
  readonly label?: string;
  /** Where its name prints: in the `legend` (the default), at its `end`, or `none` for a part that reads with another line. */
  readonly named?: ChartNamed;
  readonly style?: ChartStyle;
}

export interface ChartReferenceSpec {
  /** `x`, `y`, or one of the space's guides, such as `relative_humidity` (`charts.spaces` lists them). */
  readonly axis: string;
  /** A number in `unit`, or a value read from a source's column. */
  readonly at: { readonly value: number; readonly unit?: string } | { readonly source?: string; readonly field: string; readonly aggregate: ChartAggregate };
  readonly label?: string;
  readonly style?: ChartStyle;
}

export interface ChartSpec {
  readonly id?: string;
  /** The view's name; it prints as the drawing title under the chart. */
  readonly name: string;
  /** One source for every layer. Give `sources` instead when layers read different ones. */
  readonly data?: ChartDataSpec;
  readonly sources?: Readonly<Record<string, ChartDataSpec>>;
  readonly layers: readonly ChartLayerSpec[];
  /** Ends and step are in the axis's `unit`. */
  readonly x?: ChartAxisDefinition;
  readonly y?: ChartAxisDefinition;
  readonly references?: readonly ChartReferenceSpec[];
  /** The axis system (default `xy`); `charts.spaces` lists the add-ons' own. */
  readonly space?: string;
  readonly spaceOptions?: Readonly<Record<string, unknown>>;
  /** Heading printed inside the chart. */
  readonly title?: string;
  readonly note?: string;
  readonly legend?: "auto" | "none";
  /** Size on paper, default 200 mm by 130 mm. */
  readonly width?: Measure;
  readonly height?: Measure;
}

/** One axis as it prints. */
export interface ChartAxisValues {
  readonly label: string;
  /** Unit code the values below are in; absent for text and plain numbers. */
  readonly unit?: string;
  readonly min: number;
  readonly max: number;
  readonly categories?: readonly string[];
}

export interface ChartValues {
  readonly x: ChartAxisValues;
  readonly y: ChartAxisValues;
  /** Each series' points in the axes' units (a category is its place in `categories`). Null: the line breaks there. */
  readonly series: readonly {
    readonly layer: string;
    readonly label: string;
    readonly mark: ChartMark;
    readonly points: readonly ({ readonly x: number; readonly y: number; readonly from?: number; readonly label?: string; readonly elementId?: string } | null)[];
  }[];
  readonly references: readonly { readonly axis: string; readonly at: number; readonly label?: string }[];
  /** What prints about the data ("TYPED VALUES", "OUT OF DATE: ..."). Empty: live from the model. */
  readonly statuses: readonly string[];
  /** Everything else printed under the chart, what was left off included. */
  readonly notes: readonly string[];
}

const ONLY = "data";
/** Without the fields nobody gave, which the definition's schema refuses. */
const compact = (value: object): unknown => JSON.parse(JSON.stringify(value));

function definitionOf(spec: ChartSpec): ChartDefinition {
  if ((spec.data === undefined) === (spec.sources === undefined)) throw new ScriptRunError("A chart takes `data` (one source) or `sources` (several, by name), not both.");
  const sources = Object.entries(spec.sources ?? { [ONLY]: spec.data }).map(([id, s]) => ({ id, source: s?.source, params: s?.params }));
  const only = sources.length === 1 ? sources[0]?.id : undefined;
  const from = (given: string | undefined, what: string) => {
    const id = given ?? only;
    if (id === undefined) throw new ScriptRunError(`${what} needs \`source\`: this chart has ${sources.map((s) => s.id).join(", ")}.`);
    return id;
  };
  const mm = (m: Measure | undefined, otherwise: number) => (m === undefined ? otherwise : fromSI(m.value, "mm"));
  const parsed = chartDefinitionSchema.safeParse(
    compact({
      v: 1,
      space: spec.space ?? "xy",
      spaceOptions: spec.spaceOptions,
      sources,
      axes: spec.x || spec.y ? { x: spec.x, y: spec.y } : undefined,
      layers: spec.layers.map((l, i) => ({ ...l, id: `layer-${i + 1}`, source: from(l.source, `Layer ${i + 1}`) })),
      references: spec.references?.map((r, i) => ({ ...r, id: `reference-${i + 1}`, at: "field" in r.at ? { ...r.at, source: from(r.at.source, `Reference ${i + 1}`) } : r.at })),
      title: spec.title,
      note: spec.note,
      legend: spec.legend,
      size: spec.width || spec.height ? { x: mm(spec.width, CHART_SIZE_MM.default.x), y: mm(spec.height, CHART_SIZE_MM.default.y) } : undefined,
    }),
  );
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ScriptRunError(`This chart can't be made: ${issue?.path.join(".") ?? ""}: ${issue?.message ?? "its settings can't be read"}`);
  }
  return parsed.data;
}

/** Why this script can't trust the chart it would read, or null. */
function readIssue(ctx: ScriptContext, model: ModelState, name: string, reads: ChartReads): string | null {
  const slice = sliceOf(ctx);
  if (!slice) return null;
  const missing = (reads.ids ?? []).filter((id) => !slice.complete && !slice.reads.all && model.elements[id] === undefined);
  if (missing.length) return `Chart "${name}" reads ${missing.join(", ")}, which this script's reads don't bring. Add its kind to reads.kinds (a schedule is a "view"), or set reads: { all: true }, and run the script again.`;
  return scheduleReadIssue(slice, name, { kinds: reads.kinds ?? [], connections: reads.connections ?? false, whole: reads.whole ?? false }, "Chart");
}

function chartView(model: ModelState, ref: string): { readonly id: string; readonly name: string; readonly chart: ChartDefinition } {
  const direct = model.elements[ref];
  const key = ref.trim().toLowerCase();
  const view = direct?.kind === "view" ? direct : Object.values(model.elements).find((e) => e.kind === "view" && !e.deleted && e.name.trim().toLowerCase() === key);
  if (view?.kind !== "view") throw new ScriptRunError(`No chart "${ref}" in what the script reads (give its id, or add "view" to reads.kinds).`);
  if (!view.props?.chart) throw new ScriptRunError(`${view.name} is a ${view.viewType.replace("_", " ")}, not a chart.`);
  return { id: view.id, name: view.name, chart: view.props.chart };
}

function drawingOf(ctx: ScriptContext, model: ModelState, name: string, chart: ChartDefinition): ChartDrawing {
  const result = evaluateChart(model, chart);
  const issue = readIssue(ctx, model, name, result.reads);
  if (issue) throw new ScriptReadError(issue);
  if ("refused" in result) throw new ScriptRunError(`Chart "${name}": ${result.refused}`);
  return result.drawing;
}

const shown = (axis: ChartAxisScale) => (n: number) => (axis.unit ? fromSI(n, axis.unit) : n);
const axisValues = (axis: ChartAxisScale): ChartAxisValues => ({ label: axis.label, ...(axis.unit ? { unit: axis.unit } : {}), min: shown(axis)(axis.min), max: shown(axis)(axis.max), ...(axis.categories ? { categories: axis.categories } : {}) });

export const charts = {
  /** Rows of a list schedule in the model, live: give the schedule view's id. Fields are its column ids. */
  schedule(viewId: string): ChartDataSpec {
    return { source: "schedule", params: { viewId } };
  },
  /** A small table typed into the chart. It always prints TYPED VALUES: chart a schedule or a calculation when the model has the numbers. */
  table(spec: ChartTableSpec): ChartDataSpec {
    return { source: "table", params: { columns: spec.columns, rows: spec.rows } };
  },
  /** The data sources this model's add-ons offer, with what there is to pick from each. */
  sources(ctx: ScriptContext): readonly { readonly id: string; readonly label: string; readonly choices: readonly { readonly label: string; readonly group?: string; readonly params: Readonly<Record<string, unknown>> }[] }[] {
    return onWorking(ctx, "charts.sources", (model) => chartSources().map((s) => ({ id: s.id, label: s.label, choices: s.choices(model) })));
  },
  /** The axis systems this model's add-ons offer, the fields that place a point on each, and the curves a reference can follow besides x and y. */
  spaces(ctx: ScriptContext): readonly { readonly id: string; readonly label: string; readonly fields: readonly (readonly string[])[]; readonly guides: readonly string[] }[] {
    return onWorking(ctx, "charts.spaces", () => chartSpaces().map((s) => ({ id: s.id, label: s.label, fields: s.positions.map((p) => p.map((c) => c.id)), guides: (s.guides ?? []).map((g) => g.id) })));
  },
  /** A chart view; returns its id. Put it on a sheet with `documents.place`. A chart that can't be drawn is refused here, in words. */
  create(ctx: ScriptContext, spec: ChartSpec): string {
    const chart = definitionOf(spec);
    onWorking(ctx, "charts.create", (model) => {
      const result = evaluateChart(model, chart);
      // On part of the model a chart may look wrong only for what the script didn't read; the sheet reads it all.
      if ("refused" in result && readIssue(ctx, model, spec.name, result.reads) === null) throw new ScriptRunError(`Chart "${spec.name}": ${result.refused}`);
    });
    const viewId = spec.id ?? ctx.id("chart");
    ctx.edit({ type: "create_view", viewId, name: spec.name, viewType: "chart", props: { chart } });
    return viewId;
  },
  /** Replaces what a chart shows, keeping its view, name and place on the sheet. Its size stays unless the spec gives one. */
  update(ctx: ScriptContext, chart: string, spec: Omit<ChartSpec, "id" | "name">): void {
    const { id, props } = onWorking(ctx, "charts.update", (model) => {
      const view = chartView(model, chart);
      const next = definitionOf({ ...spec, name: view.name });
      const kept: ChartDefinition = next.size || !view.chart.size ? next : { ...next, size: view.chart.size };
      const result = evaluateChart(model, kept);
      if ("refused" in result && readIssue(ctx, model, view.name, result.reads) === null) throw new ScriptRunError(`Chart "${view.name}": ${result.refused}`);
      return { id: view.id, props: { chart: kept } };
    });
    ctx.edit({ type: "set_view_properties", viewId: id, props });
  },
  /** What a chart prints, as numbers in its axes' units: the axes, every point, and the notes under it. Read-only. */
  values(ctx: ScriptContext, chart: string): ChartValues {
    return onWorking(ctx, "charts.values", (model) => {
      const view = chartView(model, chart);
      const d = drawingOf(ctx, model, view.name, view.chart);
      const x = shown(d.x);
      const y = shown(d.y);
      const along = d.barsLieDown ? x : y;
      return {
        x: axisValues(d.x),
        y: axisValues(d.y),
        series: d.series.map((s) => ({
          layer: s.layerId,
          label: s.label,
          mark: s.mark,
          points: s.points.map((p) => p && { x: x(p.x), y: y(p.y), ...(p.from === undefined ? {} : { from: along(p.from) }), ...(p.label ? { label: p.label } : {}), ...(p.elementId ? { elementId: p.elementId } : {}) }),
        })),
        references: d.references.map((r) => ({ axis: r.axis, at: r.path ? (r.unit ? fromSI(r.at, r.unit) : r.at) : (r.axis === "x" ? x : y)(r.at), ...(r.label ? { label: r.label } : {}) })),
        statuses: d.statuses.flatMap((s) => chartStatusText(s) ?? []),
        notes: d.notes,
      };
    });
  },
};

