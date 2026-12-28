import { z } from "zod";

/**
 * A chart as a person defines it: where its numbers come from, which fields
 * go on which axis, how each layer is drawn. It holds no points and no lines;
 * those are worked out from the model each time it is drawn (`evaluate.ts`).
 *
 * Sources, spaces and marks are open strings, so a chart made with an add-on
 * keeps its bytes where that add-on is missing and says what it needs.
 * Every number a person sets carries its unit, so nothing is guessed when the
 * model's units change. An axis with no unit reads in the model's own.
 */

/** Peers that store and draw chart views (`viewType: "chart"`, `ViewProps.chart`). */
export const VIEW_CHART_FEATURE = "views:chart";

/** The kernel's own marks. A stored mark it doesn't know is reported, never skipped. */
export const CHART_MARKS = ["line", "step", "bar", "area", "band", "scatter"] as const;
export type ChartMark = (typeof CHART_MARKS)[number];

export const CHART_SCALES = ["linear", "log", "category", "time"] as const;
export type ChartScale = (typeof CHART_SCALES)[number];

/** How rows that share an x (and a series) become one value. Absent on a layer: they may not share one. */
export const CHART_AGGREGATES = ["sum", "mean", "min", "max", "count"] as const;
export type ChartAggregate = (typeof CHART_AGGREGATES)[number];

/** Where a layer's name prints. */
export const CHART_NAMED = ["legend", "end", "none"] as const;
export type ChartNamed = (typeof CHART_NAMED)[number];

export const CHART_DASHES = ["solid", "dashed", "dotted", "dash_dot", "long_dash"] as const;
export type ChartDash = (typeof CHART_DASHES)[number];
export const CHART_SYMBOLS = ["circle", "square", "diamond", "triangle", "cross", "plus"] as const;
export type ChartSymbol = (typeof CHART_SYMBOLS)[number];
export const CHART_PENS = ["thin", "medium", "wide", "heavy"] as const;
export type ChartPen = (typeof CHART_PENS)[number];

/** Largest definition a view stores. Limits what every peer downloads, not what a source may read. */
export const CHART_LIMITS = { sources: 12, layers: 24, references: 24, fields: 12, paramsChars: 60_000 } as const;
/** Paper size of a chart, mm. */
export const CHART_SIZE_MM = { min: 40, max: 1200, default: { x: 200, y: 130 } } as const;

const key = z.string().trim().min(1).max(80);
const localId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/i, "Use letters, numbers, dashes and underscores");
const words = (max: number) => z.string().trim().min(1).max(max);
const num = z.number().finite();

const styleSchema = z
  .object({
    pen: z.enum(CHART_PENS).optional(),
    dash: z.enum(CHART_DASHES).optional(),
    symbol: z.enum(CHART_SYMBOLS).optional(),
    /** Grey of a filled mark, 0 black to 1 white. */
    grey: num.min(0).max(1).optional(),
    /** Optional ink. A black and white print ignores it, so it never tells two series apart by itself. */
    color: z.string().regex(/^#[0-9a-f]{6}$/i, "A color is #rrggbb").optional(),
  })
  .strict();

const axisSchema = z
  .object({
    label: words(120).optional(),
    scale: z.enum(CHART_SCALES).optional(),
    /** Where it starts and ends, in `unit`. Absent: fitted to the data. */
    min: num.optional(),
    max: num.optional(),
    /** Distance between gridlines, in `unit`. */
    step: num.positive().optional(),
    /** Unit it reads in. Absent: the model's own for that quantity; then only a plain number or a count can have set ends. */
    unit: z.string().min(1).max(40).optional(),
  })
  .strict();

const fieldsSchema = z.record(key, key).refine((f) => Object.keys(f).length > 0 && Object.keys(f).length <= CHART_LIMITS.fields, "Pick the fields this layer draws");

const layerSchema = z
  .object({
    id: localId,
    /** Which of the chart's sources it draws. */
    source: localId,
    mark: key,
    /**
     * Channel to column: `x`, `y`, `yTo` (a band's other edge), `series`,
     * `label`, or what the space takes. Bars whose `y` is the category lie down.
     */
    fields: fieldsSchema,
    aggregate: z.enum(CHART_AGGREGATES).optional(),
    /** Bars and areas: pile the series up instead of standing them side by side. */
    stacked: z.boolean().optional(),
    /** Print each bar's number at its end. Absent: when there are few enough bars to read them. */
    values: z.boolean().optional(),
    /** What a line follows: `x` left to right, or `rows` as the source lists them (a process). Absent: the space's own. */
    order: z.enum(["x", "rows"]).optional(),
    label: words(120).optional(),
    /** Where its name prints: in the legend, at its end, or nowhere (an extension that reads with the line it carries on). Absent: the legend. */
    named: z.enum(CHART_NAMED).optional(),
    style: styleSchema.optional(),
  })
  .strict();

const referenceSchema = z
  .object({
    id: localId,
    /** `x`, `y`, or one of the space's own guides (`relative_humidity`). */
    axis: key,
    /** A value, or one read from a source. */
    at: z.union([z.object({ value: num, unit: z.string().min(1).max(40).optional() }).strict(), z.object({ source: localId, field: key, aggregate: z.enum(CHART_AGGREGATES) }).strict()]),
    label: words(120).optional(),
    style: styleSchema.optional(),
  })
  .strict();

const params = z.record(z.string().min(1).max(60), z.json()).refine((p) => JSON.stringify(p).length <= CHART_LIMITS.paramsChars, "That is too much to store in a chart. Put the table in a schedule and chart the schedule.");

const unique = (list: readonly { readonly id: string }[]) => new Set(list.map((e) => e.id)).size === list.length;

export const chartDefinitionSchema = z
  .object({
    v: z.literal(1),
    /** The axis system: `xy`, or an add-on's (`<pack>.<name>`). */
    space: key,
    spaceOptions: params.optional(),
    sources: z.array(z.object({ id: localId, source: key, params: params.optional() }).strict()).min(1).max(CHART_LIMITS.sources).readonly(),
    axes: z.object({ x: axisSchema.optional(), y: axisSchema.optional() }).strict().optional(),
    layers: z.array(layerSchema).min(1).max(CHART_LIMITS.layers).readonly(),
    references: z.array(referenceSchema).max(CHART_LIMITS.references).readonly().optional(),
    title: words(160).optional(),
    note: words(400).optional(),
    legend: z.enum(["auto", "none"]).optional(),
    /** Paper size, mm, before anyone resizes it on a sheet. */
    size: z.object({ x: num.min(CHART_SIZE_MM.min).max(CHART_SIZE_MM.max), y: num.min(CHART_SIZE_MM.min).max(CHART_SIZE_MM.max) }).strict().optional(),
  })
  .strict()
  .superRefine((def, ctx) => {
    for (const list of ["sources", "layers", "references"] as const) if (!unique(def[list] ?? [])) ctx.addIssue({ code: "custom", path: [list], message: `Two ${list} share an id` });
    const sources = new Set(def.sources.map((s) => s.id));
    def.layers.forEach((l, i) => sources.has(l.source) || ctx.addIssue({ code: "custom", path: ["layers", i, "source"], message: `Layer ${l.id} reads "${l.source}", which isn't one of this chart's sources` }));
    (def.references ?? []).forEach((r, i) => "value" in r.at || sources.has(r.at.source) || ctx.addIssue({ code: "custom", path: ["references", i, "at"], message: `Reference ${r.id} reads "${r.at.source}", which isn't one of this chart's sources` }));
  });

type DeepReadonly<T> = T extends (infer U)[] | readonly (infer U)[] ? readonly DeepReadonly<U>[] : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;
export type ChartDefinition = DeepReadonly<z.infer<typeof chartDefinitionSchema>>;
export type ChartLayer = ChartDefinition["layers"][number];
export type ChartReference = NonNullable<ChartDefinition["references"]>[number];
export type ChartAxisDefinition = NonNullable<NonNullable<ChartDefinition["axes"]>["x"]>;
export type ChartStyle = NonNullable<ChartLayer["style"]>;
export type ChartParams = NonNullable<ChartDefinition["sources"][number]["params"]>;
