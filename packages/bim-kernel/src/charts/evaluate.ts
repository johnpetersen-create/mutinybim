import { KINDS, UNITS, displayUnit, formatter, fromSI, isUnitCode, kindsOfUnit, toSI, unitAllowed, type Kind, type UnitCode } from "@permitzip/bim-units";
import { pointInPolygon } from "../drawing/polygon-clip";
import { displayProfileOf, unitSystemOf } from "../display-units";
import { missingAddOnWords } from "../organization/setup";
import { activePackSet, withDefaultModelStatePacks } from "../packs/scope";
import { clipSegment } from "../reference";
import type { ModelState, Vec2 } from "../types";
import { axisPosition, categoryAxis, type ChartAxisScale, isCount, linearAxis, logAxis, timeAxis } from "./axis";
import type { ChartChannel, ChartColumn, ChartFrame, ChartGridLine, ChartReads, ChartRows, ChartSource, ChartSourceResult, ChartSpace, ChartSpaceAxis, ChartStatus } from "./contract";
import { CHART_MARKS, CHART_SIZE_MM, type ChartAggregate, type ChartAxisDefinition, type ChartDefinition, type ChartLayer, type ChartMark, type ChartNamed, type ChartReference, type ChartStyle } from "./definition";
import { chartSource, chartSpace } from "./registry";

/**
 * A chart's definition read against the model: axes with their ticks, and
 * every mark as points on those axes. The drawing, a script's read of the
 * chart and the tests all use this one result, so what a test checks is what
 * prints. Nothing here knows about paper.
 */

export interface ChartPoint extends Vec2 {
  /** A bar's or area's start, or a band's other edge, along the value axis. */
  readonly from?: number;
  readonly label?: string;
  /** A bar's own number, printed at its end. */
  readonly value?: string;
  /** Set when the bar combines rows and some had no value: how many had one, of how many. Its total isn't the whole group's. */
  readonly of?: { readonly have: number; readonly all: number; readonly rowsAre: string };
  readonly elementId?: string;
}

export interface ChartSeriesDrawn {
  readonly layerId: string;
  readonly mark: ChartMark;
  readonly label: string;
  readonly style?: ChartStyle;
  /** Where its name prints. Absent: the legend. */
  readonly named?: ChartNamed;
  /** In drawing order. Null breaks a line where a row has no value. */
  readonly points: readonly (ChartPoint | null)[];
  /** Bars: which of the side-by-side places it takes. */
  readonly slot?: number;
}

export interface ChartReferenceDrawn {
  /** `x`, `y`, or one of the space's guides. */
  readonly axis: string;
  readonly at: number;
  /** A guide's own curve in axis values, and the unit `at` reads in. */
  readonly path?: readonly Vec2[];
  readonly unit?: UnitCode;
  readonly label?: string;
  readonly style?: ChartStyle;
}

export interface ChartDrawing {
  readonly title?: string;
  readonly x: ChartAxisScale;
  readonly y: ChartAxisScale & { readonly side?: "left" | "right" };
  /** One unit is as long up the paper as across it. */
  readonly equalScale?: true;
  readonly grid: readonly ChartGridLine[];
  readonly region?: readonly Vec2[];
  readonly series: readonly ChartSeriesDrawn[];
  readonly references: readonly ChartReferenceDrawn[];
  /** Bars run along x instead of up y. */
  readonly barsLieDown: boolean;
  readonly barSlots: number;
  /** Bars whose rows have no value: printed as such, so an empty place never passes for a zero. */
  readonly noValue: readonly { readonly at: number; readonly slot: number }[];
  readonly legend: boolean;
  /** Each source that isn't live, once. */
  readonly statuses: readonly ChartStatus[];
  /** Printed under the chart: what the person wrote, what the space rests on, and what was left off. */
  readonly notes: readonly string[];
}

const outside = (axis: ChartAxisScale, n: number) => n < axis.min - Math.abs(axis.min) * 1e-9 || n > axis.max + Math.abs(axis.max) * 1e-9;

/** Inspect the plotted coordinates, after grouping, stacking and unit conversion.
 * A refresh can then release just the fixed range that would hide new data. */
export function chartAxisClipsData(drawing: ChartDrawing, key: "x" | "y"): boolean {
  const axis = drawing[key];
  const value = key === (drawing.barsLieDown ? "x" : "y");
  return drawing.series.some(series => series.points.some(p => p !== null &&
    (outside(axis, p[key]) || (value && p.from !== undefined && outside(axis, p.from)))));
}

export type ChartResult = { readonly drawing: ChartDrawing; readonly reads: ChartReads } | { readonly refused: string; readonly reads: ChartReads };

/** Distinct series one chart tells apart in black and white. */
export const CHART_MAX_SERIES = { line: 20, scatter: 12, fill: 8 } as const;
const MAX_CATEGORIES = 200;
/** Bars that still carry a readable number each. */
const VALUED_BARS = 24;

class Refused extends Error {}
function refuse(why: string): never {
  throw new Refused(why);
}

const isMark = (m: string): m is ChartMark => (CHART_MARKS as readonly string[]).includes(m);
const filled = (m: ChartMark) => m === "bar" || m === "area" || m === "band";
const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function mergeReads(list: readonly (ChartReads | undefined)[]): ChartReads {
  const ids = new Set(list.flatMap((r) => r?.ids ?? []));
  const kinds = new Set(list.flatMap((r) => r?.kinds ?? []));
  return {
    ...(ids.size ? { ids: [...ids] } : {}),
    ...(kinds.size ? { kinds: [...kinds] } : {}),
    ...(list.some((r) => r?.connections) ? { connections: true } : {}),
    ...(list.some((r) => r?.whole) ? { whole: true } : {}),
  };
}

function textAt(c: ChartColumn, row: number): string | null {
  const v = c.values;
  if (v.type === "quantity") {
    const n = v.values[row] ?? Number.NaN;
    return Number.isNaN(n) ? null : String(Math.round(n * 1e6) / 1e6);
  }
  if (v.type === "boolean") {
    const b = v.values[row];
    return b === undefined || b < 0 ? null : b ? "Yes" : "No";
  }
  return v.values[row] ?? null;
}

const numberAt = (c: ChartColumn, row: number): number => (c.values.type === "quantity" ? (c.values.values[row] ?? Number.NaN) : Number.NaN);
const kindOf = (c: ChartColumn): Kind | null => (c.values.type === "quantity" ? c.values.kind : null);
/** Whether a column can stand for this kind: its own, or one its unit also measures when the kind was only read off the unit. */
const canBe = (c: ChartColumn, kind: Kind): boolean => kindOf(c) === kind || (c.kindFromUnit === true && c.unit !== undefined && kindOf(c) !== null && kindsOfUnit(c.unit).includes(kind));

function combine(values: readonly number[], how: ChartAggregate): number {
  if (how === "count") return values.length;
  if (how === "min") return values.reduce((a, b) => Math.min(a, b));
  if (how === "max") return values.reduce((a, b) => Math.max(a, b));
  const sum = values.reduce((a, b) => a + b, 0);
  return how === "sum" ? sum : sum / values.length;
}

/** Averages of a temperature are fine, a sum is not: the unit system already says which. */
function checkAggregate(kind: Kind, how: ChartAggregate, column: ChartColumn): void {
  if (how === "sum" && !KINDS[kind].aggregation.allowed.includes("sum")) refuse(`${column.label} can't be added up. Use mean, min or max`);
}

interface LayerRows {
  readonly layer: ChartLayer;
  readonly mark: ChartMark;
  readonly rows: ChartRows;
  readonly columns: Readonly<Record<string, ChartColumn>>;
  readonly position: readonly ChartChannel[];
}

/** Match a layer's fields to one of the space's ways of saying where a point is. */
function readLayer(layer: ChartLayer, space: ChartSpace, rows: ChartRows): LayerRows {
  const name = layerName(layer);
  if (!isMark(layer.mark)) refuse(`${name} is drawn as "${layer.mark}", which this version doesn't know. Update to draw it`);
  const position = space.positions.find((set) => set.every((ch) => layer.fields[ch.id] !== undefined));
  if (!position) refuse(`${name} needs ${space.positions.map((set) => set.map((ch) => ch.label.toLowerCase()).join(" and ")).join(", or ")}`);
  if (layer.named === "end" && layer.mark === "bar") refuse(`${name} can't be named at its end. Leave \`named\` out, and the legend names its bars`);
  const known = new Set([...position.map((ch) => ch.id), "series", "label", ...(layer.mark === "band" ? ["yTo"] : [])]);
  const columns: Record<string, ChartColumn> = {};
  for (const [channel, id] of Object.entries(layer.fields)) {
    if (!known.has(channel)) refuse(`${name} sets "${channel}", which ${space.label.toLowerCase()} ${layer.mark} marks don't take`);
    const column = rows.columns.find((c) => c.id === id);
    if (!column) refuse(`${name} reads the column "${id}", which its source no longer has`);
    columns[channel] = column;
  }
  for (const ch of position) {
    const column = columns[ch.id];
    if (ch.kind && column && !canBe(column, ch.kind)) refuse(`${name}: ${ch.label.toLowerCase()} takes a ${KINDS[ch.kind].label.toLowerCase()}, and ${column.label} isn't one`);
  }
  if (layer.mark === "band" && !columns.yTo) refuse(`${name} is a band, so it needs yTo, its other edge`);
  return { layer, mark: layer.mark, rows, columns, position };
}

/** What the rows with nothing in the series column are called: "No use set". */
const unset = (label: string) => `No ${/^[A-Z][a-z]|^[^a-z]+$/.test(label) ? label.toLowerCase() : label} set`;

/** Rows split by the layer's `series` field, in the order the values first appear, or in the column's own. */
function split(l: LayerRows): readonly (readonly [string | null, readonly number[]])[] {
  const by = new Map<string | null, number[]>();
  const column = l.columns.series;
  for (let row = 0; row < l.rows.rowCount; row++) {
    const key = column ? (textAt(column, row) ?? unset(column.label)) : null;
    const list = by.get(key);
    if (list) list.push(row);
    else by.set(key, [row]);
  }
  const place = (key: string | null) => {
    const at = key === null ? -1 : (column?.order?.indexOf(key) ?? -1);
    return at < 0 ? Infinity : at;
  };
  return column?.order ? [...by].sort(([a], [b]) => (place(a) === place(b) ? 0 : place(a) - place(b))) : [...by];
}

const extra = (l: LayerRows, row: number) => {
  const label = l.columns.label ? textAt(l.columns.label, row) : null;
  const elementId = l.rows.elementIds?.[row] ?? null;
  return { ...(label ? { label } : {}), ...(elementId ? { elementId } : {}) };
};

/** What a message calls a layer or reference line nobody named. */
const layerName = (l: ChartLayer) => l.label ?? `The ${l.mark}`;
const referenceName = (r: { readonly label?: string }) => r.label ?? "A reference line";

/** What a person set about how a layer looks and where its name goes. */
const lookOf = (layer: ChartLayer) => ({ ...(layer.style ? { style: layer.style } : {}), ...(layer.named ? { named: layer.named } : {}) });

const seriesLabel = (l: LayerRows, key: string | null, fallback: string) => (key === null ? (l.layer.label ?? fallback) : l.layer.label ? `${l.layer.label}, ${key}` : key);

interface Extent {
  min: number;
  max: number;
}
const wider = (e: Extent, v: number) => {
  if (v < e.min) e.min = v;
  if (v > e.max) e.max = v;
};

/** What one axis carries: every layer must agree on whether it is a category and, if not, on the quantity. */
function axisSubject(name: string, columns: readonly ChartColumn[], def: ChartAxisDefinition | undefined): { readonly category: boolean; readonly kind: Kind; readonly label: string } {
  const labels = [...new Set(columns.map((c) => c.label))];
  const category = def?.scale === "category" || columns.some((c) => kindOf(c) === null);
  // A column that says its kind decides for the ones that were only given a unit.
  const said = columns.flatMap((c) => (c.kindFromUnit ? [] : (kindOf(c) ?? [])))[0];
  const kinds = [...new Set(columns.flatMap((c) => (said && canBe(c, said) ? said : (kindOf(c) ?? []))))];
  if (category) {
    if (def?.scale && def.scale !== "category") refuse(`The ${name} axis can't be ${def.scale}: ${columns.find((c) => kindOf(c) === null)?.label ?? "it"} is text`);
    return { category, kind: "dimensionless", label: def?.label ?? labels[0] ?? "" };
  }
  const [kind = "dimensionless", other] = kinds;
  if (other) {
    const of = (k: Kind) => columns.find((c) => kindOf(c) === k)?.label ?? "";
    refuse(`The ${name} axis can't carry both ${of(kind)} (${KINDS[kind].label.toLowerCase()}) and ${of(other)} (${KINDS[other].label.toLowerCase()}). Chart one of them, or give typed numbers their unit`);
  }
  if (def?.scale === "time" && kind !== "time") refuse(`The ${name} axis shows time of day, and ${labels[0] ?? "its column"} has no time unit. Give the column a unit such as h`);
  return { category, kind, label: def?.label ?? (labels.length === 1 ? (labels[0] ?? "") : KINDS[kind].label) };
}

function axisUnit(name: string, kind: Kind, unit: string): UnitCode {
  if (!isUnitCode(unit)) refuse(`The ${name} axis is set to "${unit}", which isn't a unit this app knows`);
  if (!unitAllowed(kind, unit)) refuse(`The ${name} axis shows ${KINDS[kind].label.toLowerCase()}, so it can't be shown in ${UNITS[unit].label.toLowerCase()}`);
  return unit;
}

/** A number a person set, in SI. A step is a difference, so an offset unit (°F) leaves its offset out. */
function setValue(name: string, kind: Kind, value: number, unit: string | undefined, difference = false): number {
  if (unit === undefined) {
    if (kind !== "dimensionless" && !isCount(kind)) refuse(`The ${name} axis shows ${KINDS[kind].label.toLowerCase()}, so ${value} needs a unit`);
    return value;
  }
  const code = axisUnit(name, kind, unit);
  return difference ? toSI(value, code) - toSI(0, code) : toSI(value, code);
}

/** Steps an axis this long aims for: one each 14 mm, and at most ten, so the grid isn't what you see. `layout.ts` prints fewer labels where they would touch. */
const target = (mm: number) => Math.min(10, Math.max(2, Math.round(mm / 14)));

function buildAxis(name: string, subject: ReturnType<typeof axisSubject>, def: ChartAxisDefinition | undefined, data: Extent, model: ModelState, mm: number): ChartAxisScale {
  const end = (n: number | undefined, difference = false) => (n === undefined ? undefined : setValue(name, subject.kind, n, def?.unit, difference));
  const [min, max, step] = [end(def?.min), end(def?.max), end(def?.step, true)];
  if (min !== undefined && max !== undefined && !(max > min)) refuse(`The ${name} axis ends at or before where it starts`);
  const ends = { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }), ...(step === undefined ? {} : { step }) };
  const common = { ...ends, label: subject.label, data, target: target(mm) };
  if (def?.scale === "time") return timeAxis({ ...common, twelveHour: unitSystemOf(model) === "imperial" });
  const unit = def?.unit;
  const options = { ...common, kind: subject.kind, profile: displayProfileOf(model), ...(unit === undefined ? {} : { unit: axisUnit(name, subject.kind, unit) }) };
  if (def?.scale !== "log") return linearAxis(options);
  if ((min ?? data.min) <= 0) refuse(`The ${name} axis is logarithmic, so it can't start at zero or below`);
  return logAxis(options);
}

/** The count of a column's filled cells, as a column of ones, so counting needs no path of its own. */
function countColumn(c: ChartColumn, rowCount: number): ChartColumn {
  const values = Float64Array.from({ length: rowCount }, (_, row) => (textAt(c, row) === null ? Number.NaN : 1));
  return { id: c.id, label: `Number of ${c.label}`, values: { type: "quantity", kind: "count", values } };
}

/** Rows left off, by why. Each prints under the chart: a mark that isn't there must be explained. */
class LeftOff {
  private readonly noValue = new Map<string, { readonly what: string; readonly rows: Set<number>; readonly of: ChartRows }>();
  notPositive = 0;
  impossible = 0;
  offChart = 0;
  /** One row without a value for `what`. Two layers that miss the same one count it once. */
  missing(l: LayerRows, what: string, row: number): void {
    const key = `${l.layer.source} ${what}`;
    const entry = this.noValue.get(key);
    if (entry) entry.rows.add(row);
    else this.noValue.set(key, { what, rows: new Set([row]), of: l.rows });
  }
  notes(): string[] {
    return [
      ...[...this.noValue.values()].map(({ what, rows, of }) => `${rows.size} of ${of.rowCount} ${of.rowsAre ?? "rows"} ${rows.size === 1 ? "has" : "have"} no value for ${what}`),
      ...(this.notPositive ? [`${counted(this.notPositive, "value at or below zero isn't", "values at or below zero aren't")} on the logarithmic axis`] : []),
      ...(this.impossible ? [`${counted(this.impossible, "row has values that can't", "rows have values that can't")} occur together`] : []),
      ...(this.offChart ? [`${counted(this.offChart, "point is", "points are")} off the chart`] : []),
    ];
  }
}

interface RawSeries {
  readonly l: LayerRows;
  readonly label: string;
  readonly points: { base: number; value: number; from?: number; label?: string; elementId?: string }[];
  /** Bases whose rows had no value: a line breaks there. */
  readonly gaps: number[];
}

/** One layer's rows as base and value pairs, combined where the layer says how. */
function rawSeries(l: LayerRows, base: string, value: string, names: { readonly base: string; readonly value: string }, categories: ReadonlyMap<string, number> | null, off: LeftOff): RawSeries[] {
  const { layer, mark } = l;
  const baseColumn = l.columns[base];
  const valueColumn = l.columns[value];
  if (!baseColumn || !valueColumn) return [];
  const order = layer.order ?? "x";
  const merges = mark !== "scatter" && order === "x";
  const other = mark === "band" ? l.columns.yTo : undefined;
  return split(l).map(([key, rows]) => {
    const label = seriesLabel(l, key, valueColumn.label);
    const groups = new Map<number, number[]>();
    const points: RawSeries["points"] = [];
    const gaps: number[] = [];
    for (const row of rows) {
      if (layer.aggregate !== "count" && (Number.isNaN(numberAt(valueColumn, row)) || (other && Number.isNaN(numberAt(other, row))))) off.missing(l, names.value, row);
      const at = categories ? (categories.get(textAt(baseColumn, row) ?? "") ?? Number.NaN) : numberAt(baseColumn, row);
      if (Number.isNaN(at)) {
        off.missing(l, names.base, row);
        continue;
      }
      if (merges || layer.aggregate) {
        const group = groups.get(at);
        if (group) group.push(row);
        else groups.set(at, [row]);
        continue;
      }
      const v = numberAt(valueColumn, row);
      if (!Number.isNaN(v)) points.push({ base: at, value: v, ...extra(l, row) });
    }
    for (const [at, group] of groups) {
      if (group.length > 1 && !layer.aggregate) {
        const where = categories ? [...categories.keys()][at] : textAt(baseColumn, group[0] ?? 0);
        refuse(`${layerName(layer)} has ${group.length} rows at ${where}. Say how to combine them (sum, mean, min, max or count), or split them with a series field`);
      }
      const how = layer.aggregate ?? "sum";
      const read = (c: ChartColumn) => {
        const list = group.map((row) => numberAt(c, row)).filter((n) => !Number.isNaN(n));
        return list.length ? combine(list, how) : Number.NaN;
      };
      const v = read(valueColumn);
      const to = other ? read(other) : 0;
      if (Number.isNaN(v) || Number.isNaN(to)) {
        gaps.push(at);
        continue;
      }
      const have = how === "count" ? group.length : group.filter((row) => !Number.isNaN(numberAt(valueColumn, row))).length;
      const partly = have < group.length ? { of: { have, all: group.length, rowsAre: l.rows.rowsAre ?? "rows" } } : {};
      points.push({ base: at, value: v, ...partly, ...(other ? { from: to } : {}), ...(group.length === 1 ? extra(l, group[0] ?? 0) : {}) });
    }
    if (order === "x" && mark !== "scatter") points.sort((a, b) => a.base - b.base);
    return { l, label, points, gaps };
  });
}

/** Pile series up from zero, positives above it and negatives below. An area holds zero where a series has no row, so the ones above it stay whole. */
function stack(list: readonly RawSeries[]): void {
  const area = list.filter((s) => s.l.mark === "area");
  const bases = [...new Set(area.flatMap((s) => s.points.map((p) => p.base)))].sort((a, b) => a - b);
  for (const s of area) {
    const has = new Map(s.points.map((p) => [p.base, p]));
    s.points.splice(0, s.points.length, ...bases.map((base) => has.get(base) ?? { base, value: 0 }));
    s.gaps.length = 0;
  }
  for (const mark of ["bar", "area"] as const) {
    const up = new Map<number, number>();
    const down = new Map<number, number>();
    for (const s of list) {
      if (s.l.mark !== mark) continue;
      for (const p of s.points) {
        const pile = p.value < 0 ? down : up;
        const from = pile.get(p.base) ?? 0;
        p.from = from;
        p.value += from;
        pile.set(p.base, p.value);
      }
    }
  }
}

const XY_GUIDES: NonNullable<ChartSpace["guides"]> = [];

/** What a reference runs along: an axis, or one of the space's guides. */
function axisOf(r: ChartReference, guides: NonNullable<ChartSpace["guides"]>): string {
  if (r.axis === "x" || r.axis === "y" || guides.some((g) => g.id === r.axis)) return r.axis;
  return refuse(`${referenceName(r)} follows "${r.axis}". This chart has ${["x", "y", ...guides.map((g) => g.id)].join(", ")}`);
}

function referenceValue(r: ChartReference, kindOfAxis: Kind, sources: ReadonlyMap<string, ChartRows>): number {
  if ("value" in r.at) return setValue(r.axis, kindOfAxis, r.at.value, r.at.unit);
  const { source, field, aggregate } = r.at;
  const column = sources.get(source)?.columns.find((c) => c.id === field);
  if (!column) refuse(`${referenceName(r)} reads the column "${field}", which its source no longer has`);
  const kind = kindOf(column);
  if (kind === null) refuse(`${referenceName(r)} reads ${column.label}, which is text`);
  checkAggregate(kind, aggregate, column);
  if (aggregate !== "count" && !canBe(column, kindOfAxis)) refuse(`${referenceName(r)} is a ${KINDS[kind].label.toLowerCase()}, and the ${r.axis} axis isn't`);
  const values = column.values.type === "quantity" ? [...column.values.values].filter((n) => !Number.isNaN(n)) : [];
  if (values.length === 0) refuse(`${referenceName(r)} reads ${column.label}, which has no values`);
  return combine(values, aggregate);
}

function fixedAxis(name: string, axis: ChartSpaceAxis, def: ChartAxisDefinition | undefined, model: ModelState, mm: number): ChartAxisScale {
  if (def?.scale && def.scale !== "linear") refuse(`The ${name} axis of this chart is always linear`);
  const unit = def?.unit === undefined ? (axis.unit ?? displayUnit(axis.kind, displayProfileOf(model))) : axisUnit(name, axis.kind, def.unit);
  // The space's own ends are SI; a person's are in the unit they chose.
  const step = def?.step ?? (axis.step === undefined ? undefined : fromSI(axis.step, unit) - fromSI(0, unit));
  if (def?.unit === undefined && (def?.min ?? def?.max ?? def?.step) !== undefined) setValue(name, axis.kind, def?.min ?? def?.max ?? def?.step ?? 0, undefined);
  const ends = { min: def?.min ?? fromSI(axis.min, unit), max: def?.max ?? fromSI(axis.max, unit) };
  return buildAxis(name, { category: false, kind: axis.kind, label: def?.label ?? axis.label }, { ...ends, unit, ...(step === undefined ? {} : { step }) }, { min: axis.min, max: axis.max }, model, mm);
}

function seriesLimit(list: readonly { readonly mark: ChartMark }[]): void {
  const over = (what: string, n: number, most: number) => n > most && refuse(`This chart has ${n} ${what}. Up to ${most} can be told apart in black and white: filter the source, or draw fewer`);
  over("lines", list.filter((s) => s.mark === "line" || s.mark === "step").length, CHART_MAX_SERIES.line);
  over("sets of points", list.filter((s) => s.mark === "scatter").length, CHART_MAX_SERIES.scatter);
  over("filled series", list.filter((s) => filled(s.mark)).length, CHART_MAX_SERIES.fill);
}

type Drawn = Pick<ChartDrawing, "x" | "y" | "equalScale" | "series" | "references" | "barsLieDown" | "barSlots" | "noValue">;

/** An ordinary chart: the axes come from the data. */
function drawFitted(def: ChartDefinition, layers: readonly LayerRows[], sources: ReadonlyMap<string, ChartRows>, model: ModelState, off: LeftOff, notes: string[]): Drawn {
  const size = def.size ?? CHART_SIZE_MM.default;
  const xDef = def.axes?.x;
  const yDef = def.axes?.y;
  const x = axisSubject("x", layers.flatMap((l) => l.columns.x ?? []), xDef);
  const y = axisSubject("y", layers.flatMap((l) => [l.columns.y ?? [], l.columns.yTo ?? []].flat()), yDef);
  if (x.category && y.category) refuse("Both axes are text. One of them must be a number");
  const lying = y.category;
  const [base, value] = lying ? (["y", "x"] as const) : (["x", "y"] as const);
  const [baseDef, valueDef] = lying ? [yDef, xDef] : [xDef, yDef];
  const [baseSubject, valueSubject] = lying ? [y, x] : [x, y];
  if (lying && layers.some((l) => l.mark === "area" || l.mark === "band")) refuse("Areas and bands rise from the x axis, so the y axis must be a number");

  let categories: Map<string, number> | null = null;
  if (baseSubject.category) {
    categories = new Map();
    for (const l of layers) {
      const column = l.columns[base];
      for (let row = 0; column && row < l.rows.rowCount; row++) {
        const text = textAt(column, row);
        if (text !== null && !categories.has(text)) categories.set(text, categories.size);
      }
    }
    const order = [...new Set(layers.flatMap((l) => l.columns[base]?.order ?? []))];
    if (order.length) {
      const names = [...categories.keys()];
      const known = order.filter((n) => names.includes(n));
      const others = names.filter((n) => !order.includes(n));
      // The first category prints at the top of a y axis, and low belongs at the bottom.
      categories = new Map((lying ? [...others, ...known.reverse()] : [...known, ...others]).map((n, i) => [n, i]));
    }
    if (categories.size > MAX_CATEGORIES) refuse(`${baseSubject.label} has ${categories.size} different values, and an axis can list ${MAX_CATEGORIES}. Filter the source, or group it`);
  }

  for (const l of layers) {
    const column = l.columns[value];
    const kind = column && kindOf(column);
    if (l.layer.aggregate && kind && column) checkAggregate(kind, l.layer.aggregate, column);
  }
  const raw = layers.flatMap((l) => rawSeries(l, base, value, { base: baseSubject.label, value: valueSubject.label }, categories, off));
  if (raw.every((s) => s.points.length === 0)) refuse("There is nothing to draw: no row has a value in every column the chart uses");
  seriesLimit(raw.map((s) => ({ mark: s.l.mark })));
  const log = valueDef?.scale === "log";
  const fromZero = raw.some((s) => s.l.mark === "bar" || s.l.mark === "area");
  if (log && fromZero) refuse("Bars and areas start at zero, and a logarithmic axis has no zero. Use line, step or scatter");
  if (fromZero && valueSubject.kind && toSI(0, displayUnit(valueSubject.kind, displayProfileOf(model))) !== 0) refuse(`Bars and areas start at zero, and zero on ${valueSubject.label} doesn't mean none. Use line, step or scatter`);
  if (fromZero && ((valueDef?.min ?? 0) > 0 || (valueDef?.max ?? 0) < 0)) refuse(`Bars and areas start at zero, so ${valueSubject.label} must include it. Take off the ${value} axis's ${(valueDef?.min ?? 0) > 0 ? "lowest" : "highest"} value, or use line, step or scatter`);
  if (raw.some((s) => s.l.layer.stacked && s.l.mark !== "bar" && s.l.mark !== "area")) refuse("Only bars and areas can be stacked");
  const barred = raw.filter((s) => s.l.mark === "bar");
  const drawnAt = new Set(barred.flatMap((s) => s.points.map((p) => p.base)));
  const noValue: { at: number; slot: number }[] = [];
  const few = barred.reduce((n, s) => n + s.points.length, 0) <= VALUED_BARS;
  const valued = (s: RawSeries) => s.l.mark === "bar" && (s.l.layer.values ?? few);
  const own = new Map(barred.flatMap((s) => s.points.map((p) => [p, p.value] as const)));
  stack(raw.filter((s) => s.l.layer.stacked));

  const positive = (def: ChartAxisDefinition | undefined, n: number) => def?.scale !== "log" || n > 0;
  for (const s of raw) {
    const kept = s.points.filter((p) => positive(baseDef, p.base) && positive(valueDef, p.value) && (p.from === undefined || positive(valueDef, p.from)));
    off.notPositive += s.points.length - kept.length;
    s.points.splice(0, s.points.length, ...kept);
  }

  const references = (def.references ?? []).map((r) => ({ axis: axisOf(r, XY_GUIDES), at: referenceValue(r, r.axis === "x" ? x.kind : y.kind, sources), ...(r.label ? { label: r.label } : {}), ...(r.style ? { style: r.style } : {}) }));
  for (const r of references) if (!positive(r.axis === "x" ? xDef : yDef, r.at)) refuse(`${referenceName(r)} is at zero or below, and the ${r.axis} axis is logarithmic, which has no such place. Move the line above zero, or make the axis linear`);
  const baseExtent: Extent = { min: Infinity, max: -Infinity };
  const valueExtent: Extent = fromZero ? { min: 0, max: 0 } : { min: Infinity, max: -Infinity };
  for (const s of raw) {
    for (const p of s.points) {
      wider(baseExtent, p.base);
      wider(valueExtent, p.value);
      if (p.from !== undefined) wider(valueExtent, p.from);
    }
  }
  if (baseExtent.min > baseExtent.max) refuse("There is nothing to draw: every value is at or below zero, and the axis is logarithmic");
  // Room past the longest bar for its number.
  if (raw.some((s) => valued(s) && !s.l.layer.stacked)) {
    const room = (valueExtent.max - valueExtent.min) * 0.06;
    if (valueExtent.max > 0) valueExtent.max += room;
    if (valueExtent.min < 0) valueExtent.min -= room;
  }
  for (const r of references) if (r.axis === value) wider(valueExtent, r.at);
    else if (!categories) wider(baseExtent, r.at);
  if (categories && references.some((r) => r.axis === base)) refuse(`A reference line needs a number, and the ${base} axis is text`);
  if (!categories && raw.some((s) => s.l.mark === "bar")) {
    // Half a bar beyond the first and last, so none is cut by the frame.
    const bases = [...new Set(raw.flatMap((s) => (s.l.mark === "bar" ? s.points.map((p) => p.base) : [])))].sort((a, b) => a - b);
    const pitch = bases.slice(1).reduce((least, b, i) => Math.min(least, b - (bases[i] ?? b)), Infinity);
    const half = Number.isFinite(pitch) ? pitch / 2 : 0;
    baseExtent.min -= half;
    baseExtent.max += half;
  }

  const [baseMm, valueMm] = lying ? [size.y, size.x] : [size.x, size.y];
  const baseAxis = categories ? categoryAxis(baseSubject.label, [...categories.keys()]) : buildAxis(base, baseSubject, baseDef, baseExtent, model, baseMm);
  const valueAxis = buildAxis(value, valueSubject, valueDef, valueExtent, model, valueMm);

  const written = (s: RawSeries) => {
    const column = s.l.columns[value];
    const kind = valueSubject.kind;
    if (!valued(s) || !column || kindOf(column) === null) return null;
    const unit = valueAxis.unit;
    // Feet and inches keep their own form; anything else prints in the axis unit, rounded as its column is.
    if (kind === "length" && valueAxis.label === valueSubject.label) return formatter(kind, displayProfileOf(model));
    return formatter(kind, displayProfileOf(model), { ...(unit ? { unit } : {}), format: "decimal", label: "none", ...(column.precision ? { precision: column.precision } : { trimZeros: true }) });
  };
  let slots = 0;
  let pile: number | null = null;
  const series = raw.map((s): ChartSeriesDrawn => {
    const write = written(s);
    const at = (p: RawSeries["points"][number]): ChartPoint => {
      if (outside(baseAxis, p.base) || outside(valueAxis, p.value)) off.offChart++;
      const { base: b, value: v, ...plain } = p;
      const number = own.get(p);
      const rest = write && number !== undefined ? { ...plain, value: write(number) } : plain;
      return lying ? { x: v, y: b, ...rest } : { x: b, y: v, ...rest };
    };
    const placed: (ChartPoint | null)[] = [];
    let gap = 0;
    const gaps = [...s.gaps].sort((a, b) => a - b);
    for (const p of s.points) {
      while (gap < gaps.length && (gaps[gap] ?? Infinity) < p.base) {
        placed.push(null);
        gap++;
      }
      placed.push(at(p));
    }
    const slot = s.l.mark !== "bar" ? undefined : s.l.layer.stacked ? (pile ??= slots++) : slots++;
    if (slot !== undefined) for (const b of s.gaps) if (!(s.l.layer.stacked && (drawnAt.has(b) || noValue.some((n) => n.at === b && n.slot === slot)))) noValue.push({ at: b, slot });
    return { layerId: s.l.layer.id, mark: s.l.mark, label: s.label, ...lookOf(s.l.layer), points: placed, ...(slot === undefined ? {} : { slot }) };
  });
  for (const r of references) if (outside(r.axis === "x" ? (lying ? valueAxis : baseAxis) : lying ? baseAxis : valueAxis, r.at)) notes.push(`${referenceName(r)} is off the chart`);
  return { x: lying ? valueAxis : baseAxis, y: lying ? baseAxis : valueAxis, series, references, barsLieDown: lying, barSlots: slots, noValue };
}

/** A chart whose space sets the axes: every row is one point, placed by the space. */
function drawPlaced(def: ChartDefinition, space: ChartSpace, frame: ChartFrame & { readonly axes: NonNullable<ChartFrame["axes"]> }, layers: readonly LayerRows[], sources: ReadonlyMap<string, ChartRows>, model: ModelState, off: LeftOff, notes: string[]): Drawn {
  const size = def.size ?? CHART_SIZE_MM.default;
  const x = fixedAxis("x", frame.axes.x, def.axes?.x, model, size.x);
  const y = fixedAxis("y", frame.axes.y, def.axes?.y, model, size.y);
  if (frame.equalScale && x.unit !== y.unit) refuse(`${space.label} prints both axes at one scale, so give them the same unit`);
  // Compared as fractions of the plot, so a point on the edge counts whatever the axes' units.
  const share = (p: Vec2): Vec2 => ({ x: (p.x - x.min) / (x.max - x.min), y: (p.y - y.min) / (y.max - y.min) });
  const region = frame.region?.map(share);
  const inRegion = region && ((p: Vec2) => pointInPolygon(share(p), region, 1e-6));
  const place = frame.place ?? (({ x: px, y: py }: Readonly<Record<string, number>>) => (px === undefined || py === undefined ? null : { x: px, y: py }));
  const series: ChartSeriesDrawn[] = [];
  for (const l of layers) {
    const { mark, layer } = l;
    if (mark !== "line" && mark !== "scatter") refuse(`${space.label} takes line and scatter marks, and ${layerName(layer)} is drawn as ${mark}`);
    if (layer.aggregate || layer.stacked) refuse(`${layerName(layer)}: points on ${space.label.toLowerCase()} can't be combined or stacked`);
    const byX = (layer.order ?? space.lineOrder ?? "x") === "x";
    for (const [key, rows] of split(l)) {
      /** `x`: where it stands along the axis. A row with no place of its own breaks the line right after the row before it. */
      const points: { readonly x: number; readonly point: ChartPoint | null }[] = [];
      let last = -Infinity;
      for (const row of rows) {
        const channels: Record<string, number> = {};
        let whole = true;
        for (const ch of l.position) {
          const column = l.columns[ch.id];
          const n = column ? numberAt(column, row) : Number.NaN;
          if (Number.isNaN(n)) {
            whole = false;
            off.missing(l, column?.label ?? ch.label, row);
          }
          channels[ch.id] = n;
        }
        const p = whole ? place(channels) : null;
        if (p) last = p.x;
        if (whole && !p) off.impossible++;
        if (p && (p.x < x.min || p.x > x.max || p.y < y.min || p.y > y.max || (inRegion && !inRegion(p)))) {
          off.offChart++;
          points.push({ x: last, point: null });
        } else points.push({ x: last, point: p ? { ...p, ...extra(l, row) } : null });
      }
      if (mark === "line" && byX) points.sort((a, b) => (a.x === b.x ? 0 : a.x - b.x));
      series.push({ layerId: layer.id, mark, label: seriesLabel(l, key, layer.id), ...lookOf(layer), points: points.map((p) => p.point) });
    }
  }
  seriesLimit(series);
  const guides = space.guides ?? [];
  // As the drawing clips it: a line can cross the plot with every point of it outside.
  const inUnits = (p: Vec2): Vec2 => ({ x: axisPosition(x, p.x), y: axisPosition(y, p.y) });
  const crossesPlot = (path: readonly Vec2[]) =>
    path.some((b, i) => {
      const a = path[i - 1];
      const seg = a && clipSegment(inUnits(a), inUnits(b), { x: 0, y: 0 }, { x: 1, y: 1 });
      return seg ? Math.hypot(seg[1].x - seg[0].x, seg[1].y - seg[0].y) > 1e-9 : false;
    });
  const references = (def.references ?? []).map((r): ChartReferenceDrawn => {
    const id = axisOf(r, guides);
    const rest = { ...(r.label ? { label: r.label } : {}), ...(r.style ? { style: r.style } : {}) };
    if (id === "x" || id === "y") {
      const at = referenceValue(r, frame.axes[id].kind, sources);
      const axis = id === "x" ? x : y;
      if (at < axis.min || at > axis.max) notes.push(`${referenceName(r)} is off the chart`);
      return { axis: id, at, ...rest };
    }
    const guide = guides.find((g) => g.id === id) ?? refuse(`${referenceName(r)} follows "${id}", which ${space.label.toLowerCase()} doesn't have`);
    const at = referenceValue(r, guide.kind, sources);
    const path = frame.guide?.(id, at) ?? refuse(`${referenceName(r)}: there is no ${guide.label.toLowerCase()} line at that value`);
    if (!crossesPlot(path)) notes.push(`${referenceName(r)} is off the chart`);
    return { axis: id, at, path, unit: ("value" in r.at && r.at.unit !== undefined ? axisUnit(guide.label, guide.kind, r.at.unit) : undefined) ?? displayUnit(guide.kind, displayProfileOf(model)), ...rest };
  });
  return { ...(frame.equalScale ? { equalScale: true } : {}), x, y: { ...y, ...(frame.axes.y.side ? { side: frame.axes.y.side } : {}) }, series, references, barsLieDown: false, barSlots: 0, noValue: [] };
}

/** An id with a prefix comes from an add-on; one without is the kernel's, from a newer version. */
function missing(model: ModelState, what: string, id: string): never {
  return refuse(id.includes(".") ? missingAddOnWords(model, id, what) : `This chart uses the ${what} "${id}", which this version doesn't know. Update to draw it`);
}

function evaluate(model: ModelState, def: ChartDefinition): ChartResult {
  const reads: ChartReads[] = [];
  try {
    const space = chartSpace(def.space) ?? missing(model, "axis system", def.space);
    const frame = space.frame({ model, units: unitSystemOf(model) }, def.spaceOptions);
    if ("refused" in frame) return { refused: frame.refused, reads: { whole: true } };
    reads.push(frame.reads ?? {});
    const sources = new Map<string, Exclude<ChartSourceResult, { refused: string }>>();
    let refused: string | null = null;
    for (const s of def.sources) {
      const source: ChartSource = chartSource(s.source) ?? missing(model, "chart source", s.source);
      const result = source.read(model, s.params);
      reads.push(result.reads);
      if ("refused" in result) refused ??= result.refused;
      else sources.set(s.id, result);
    }
    // Read every source first: the chart must redraw when any of them comes right.
    if (refused !== null) refuse(refused);
    const owners = new Map<string, NonNullable<ChartRows["belongsTo"]>>();
    for (const { belongsTo: mine } of sources.values()) {
      if (!mine) continue;
      const first = owners.get(mine.what);
      if (first && first.id !== mine.id) refuse(`This chart mixes more than one ${mine.what}: ${first.label}, and ${mine.label}. Point all of it at one`);
      owners.set(mine.what, mine);
    }
    const layers = def.layers.map((layer) => {
      const rows = sources.get(layer.source) ?? refuse(`${layerName(layer)} reads "${layer.source}", which isn't one of this chart's sources`);
      const l = readLayer(layer, space, rows);
      if (layer.aggregate !== "count") return l;
      const channel = def.axes?.y?.scale === "category" ? "x" : "y";
      const column = l.columns[channel];
      return column ? { ...l, columns: { ...l.columns, [channel]: countColumn(column, rows.rowCount) } } : l;
    });
    const off = new LeftOff();
    const notes: string[] = [];
    const { axes } = frame;
    const drawn = axes ? drawPlaced(def, space, { ...frame, axes }, layers, sources, model, off, notes) : drawFitted(def, layers, sources, model, off, notes);
    const statuses = [...new Map([...sources.values()].filter((s) => s.status.kind !== "live").map((s) => [JSON.stringify(s.status), s.status])).values()];
    return {
      drawing: {
        ...(def.title ? { title: def.title } : {}),
        ...drawn,
        grid: frame.grid ?? [],
        ...(frame.region ? { region: frame.region } : {}),
        legend: def.legend !== "none" && drawn.series.length > 1 && drawn.series.some((s) => s.named === undefined || s.named === "legend"),
        statuses,
        notes: [...(def.note ? [def.note] : []), ...(frame.notes ?? []), ...new Set([...sources.values()].flatMap((s) => s.notes ?? [])), ...notes, ...off.notes()],
      },
      reads: mergeReads(reads),
    };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { refused: error.message, reads: reads.length ? mergeReads(reads) : { whole: true } };
  }
}

interface Entry {
  readonly on: readonly unknown[];
  readonly result: ChartResult;
}
const kept = new WeakMap<ModelState["elements"], WeakMap<ChartDefinition, Entry>>();

/** What a chart shows on this state of the model. Kept per state, so a sheet, its dependency check and a preview share one reading. */
export function evaluateChart(model: ModelState, def: ChartDefinition): ChartResult {
  return withDefaultModelStatePacks(model, () => {
    // Two models can share elements (a copy, a partial read), so everything else a source can read is part of the key.
    const on: readonly unknown[] = [model.modelId, model.connections, model.settings, model.storedFlows, activePackSet()];
    let table = kept.get(model.elements);
    if (!table) kept.set(model.elements, (table = new WeakMap()));
    const hit = table.get(def);
    if (hit?.on.every((v, i) => v === on[i])) return hit.result;
    const result = evaluate(model, def);
    table.set(def, { on, result });
    return result;
  });
}
