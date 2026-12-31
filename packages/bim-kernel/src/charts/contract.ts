import type { Kind, Precision, UnitCode } from "@permitzip/bim-units";
import { z } from "zod";
import type { UnitSystem } from "../display-units";
import type { ColumnValues } from "../schedules/engine/types";
import type { ModelState, Vec2 } from "../types";
import type { ChartDash, ChartPen } from "./definition";

/**
 * What an add-on brings to charts, in two parts that know nothing of each
 * other: a **source** gives rows, a **space** gives axes and their grid.
 * Neither draws. The kernel lays both out on paper, so every chart prints the
 * same way in every host.
 */

// ── Sources ─────────────────────────────────────────────────────────────────

export interface ChartColumn {
  readonly id: string;
  readonly label: string;
  /** Quantities in SI with NaN empty, text with null empty: the schedule engine's own column format. */
  readonly values: ColumnValues;
  /** Unit it reads in when the model's profile has none for its kind. */
  readonly unit?: UnitCode;
  /** The kind was read off `unit`, which other kinds share ("%" is a ratio, a slope or a plain number), so the column may stand for any of them. */
  readonly kindFromUnit?: boolean;
  readonly precision?: Precision;
  /**
   * A text column whose values have an order of their own, low to high (levels
   * by elevation): along x from the left, up y from the bottom. Absent: as the
   * rows first name them.
   */
  readonly order?: readonly string[];
}

export interface ChartRows {
  readonly rowCount: number;
  /** What a row is, in the plural ("doors"), for a note about the ones left off. Absent: "rows". */
  readonly rowsAre?: string;
  readonly columns: readonly ChartColumn[];
  /** The element behind each row, for selecting it from the chart. Absent: none. */
  readonly elementIds?: readonly (string | null)[];
  /** What the numbers rest on, printed under the chart ("Quick estimate, not EnergyPlus"). */
  readonly notes?: readonly string[];
  /**
   * The one thing every row was worked out for, when mixing two would mislead
   * (forces from two load cases). A chart refuses sources that name the same
   * `what` with different ids.
   */
  readonly belongsTo?: {
    /** In the singular, as the refusal prints it ("load case"). */
    readonly what: string;
    readonly id: string;
    /** What a person knows this one by. */
    readonly label: string;
  };
}

/**
 * How far the numbers can be trusted to match the model now. It is about the
 * data only, never about who checked it.
 *
 * - `live`: worked out from the model for this drawing. Prints nothing.
 * - `saved`: a stored result whose listed inputs haven't changed since.
 * - `out_of_date`: a stored result whose listed inputs have changed.
 * - `inputs_not_listed`: a stored result that doesn't say what it read, so
 *   nothing can tell whether it is current. It never reads as `saved`.
 * - `typed`: a person typed or pasted the numbers.
 */
export type ChartStatus =
  | { readonly kind: "live" }
  | { readonly kind: "saved"; readonly from: string }
  | { readonly kind: "out_of_date"; readonly from: string; readonly why?: string }
  | { readonly kind: "inputs_not_listed"; readonly from: string }
  | { readonly kind: "typed" };

/**
 * What a read depends on. A sheet redraws a chart only when one of these
 * changes, so a missing entry prints an old chart: list everything read, and
 * for a stored result also everything the result watched. `whole` is the safe
 * answer when a source can't say.
 */
export interface ChartReads {
  readonly ids?: readonly string[];
  /** Every element of these kinds, present or added later. */
  readonly kinds?: readonly string[];
  /** Follows what is connected to what. */
  readonly connections?: boolean;
  readonly whole?: boolean;
}

export interface ChartRefusal {
  /** Why there is nothing to draw, in words a person can act on. */
  readonly refused: string;
}

export type ChartSourceResult = (ChartRows & { readonly status: ChartStatus; readonly reads: ChartReads }) | (ChartRefusal & { readonly reads: ChartReads });

/** One thing a person can pick from a source: a schedule, a unit, a saved run. */
export interface ChartSourceChoice {
  readonly label: string;
  /** What `read` takes for it, as a chart stores it. */
  readonly params: Readonly<Record<string, unknown>>;
  /** Heading it lists under ("Level 2", "AHU-1"). */
  readonly group?: string;
}

/** A source as the kernel holds it. Write one with `defineChartSource`, which checks `params` first. */
export interface ChartSource {
  readonly id: string;
  /** What a person picks it by ("Schedule"). */
  readonly label: string;
  readonly params: z.ZodType;
  /** What there is to pick in this model. Must not evaluate anything. */
  readonly choices: (model: ModelState) => readonly ChartSourceChoice[];
  /**
   * The rows now. It may read what it needs through the model's indexes, and
   * must not walk every element: a chart is drawn on each print.
   */
  readonly read: (model: ModelState, params: unknown) => ChartSourceResult;
}

const NOTHING_READ: ChartReads = {};

/** A chart source whose parameters are checked against `params` before `read` sees them. */
export function defineChartSource<P extends object>(source: {
  readonly id: string;
  readonly label: string;
  readonly params: z.ZodType<P>;
  readonly choices?: (model: ModelState) => readonly (Omit<ChartSourceChoice, "params"> & { readonly params: P })[];
  readonly read: (model: ModelState, params: P) => ChartSourceResult;
}): ChartSource {
  return {
    id: source.id,
    label: source.label,
    params: source.params,
    choices: (model) => (source.choices?.(model) ?? []).map((c) => ({ ...c, params: Object.fromEntries(Object.entries(c.params)) })),
    read: (model, raw) => {
      const parsed = source.params.safeParse(raw ?? {});
      if (!parsed.success) return { refused: `${source.label}: ${parsed.error.issues[0]?.message ?? "its settings can't be read"}`, reads: NOTHING_READ };
      return source.read(model, parsed.data);
    },
  };
}

// ── Spaces ──────────────────────────────────────────────────────────────────

/** One field a layer gives a space (`x`, or `relative_humidity`). */
export interface ChartChannel {
  readonly id: string;
  readonly label: string;
  /** The quantity it takes. Absent: any. */
  readonly kind?: Kind;
}

export interface ChartSpaceContext {
  readonly model: ModelState;
  readonly units: UnitSystem;
}

/** A fixed axis, in SI. Its unit and precision default to the model's for the kind. */
export interface ChartSpaceAxis {
  readonly label: string;
  readonly kind: Kind;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly unit?: UnitCode;
  /** Print its numbers up the right side instead (humidity ratio). Only for `y`. */
  readonly side?: "left" | "right";
}

/** One curve of a space's own grid, in axis values (SI). */
export interface ChartGridLine {
  readonly points: readonly Vec2[];
  readonly pen?: ChartPen;
  readonly dash?: ChartDash;
  /** Printed at the line's last point that shows ("50%"). */
  readonly label?: string;
}

/** The space for one drawing: its axes, its grid, and where rows land. */
export interface ChartFrame {
  /** Absent: the axes fit the data, as an x–y chart's do. */
  readonly axes?: { readonly x: ChartSpaceAxis; readonly y: ChartSpaceAxis };
  /**
   * Both axes print at one scale, so lengths and angles read true (a plan, an
   * elevation). The plot takes the largest size that fits and leaves the rest
   * of the chart empty. Only with `axes`, both in the same unit.
   */
  readonly equalScale?: true;
  readonly grid?: readonly ChartGridLine[];
  /** The part of the plot that means anything, a closed outline in axis values. Marks outside it are left off and counted. */
  readonly region?: readonly Vec2[];
  /** Conditions the frame rests on, printed under the chart ("Sea level assumed: the site has no elevation"). */
  readonly notes?: readonly string[];
  /** The curve of one of the space's `guides` at a value (SI), in axis values. Null: there is no such curve here. */
  readonly guide?: (id: string, value: number) => readonly Vec2[] | null;
  /** What of the model the frame itself read (the site). */
  readonly reads?: ChartReads;
  /** Axis values (SI) for one row's channels (SI). Null: these values are impossible here. Absent: `x` and `y` as they are. */
  readonly place?: (channels: Readonly<Record<string, number>>) => Vec2 | null;
}

export interface ChartSpace {
  readonly id: string;
  /** "Psychrometric chart". */
  readonly label: string;
  readonly options?: z.ZodType;
  /**
   * Ways to say where a point is, first match wins. An x–y chart has one:
   * `x` with `y`. A psychrometric chart has dry bulb with any of wet bulb,
   * relative humidity, humidity ratio or enthalpy.
   */
  readonly positions: readonly (readonly ChartChannel[])[];
  /**
   * Curves a reference line can follow besides the two axes: relative humidity
   * on a psychrometric chart, efficiency on a pump's. `frame` draws them with
   * `guide`.
   */
  readonly guides?: readonly (ChartChannel & { readonly kind: Kind })[];
  /** What a line follows when its layer doesn't say. Absent: `x`. */
  readonly lineOrder?: "x" | "rows";
  readonly frame: (ctx: ChartSpaceContext, options: unknown) => ChartFrame | ChartRefusal;
}

/** A space whose options are checked against `options` before `frame` sees them. */
export function defineChartSpace<O = undefined>(space: Omit<ChartSpace, "options" | "frame"> & {
  readonly options?: z.ZodType<O>;
  readonly frame: (ctx: ChartSpaceContext, options: O) => ChartFrame | ChartRefusal;
}): ChartSpace {
  const { options, frame, ...rest } = space;
  return {
    ...rest,
    ...(options ? { options } : {}),
    frame: (ctx, raw) => {
      if (!options) return frame(ctx, undefined as O);
      const parsed = options.safeParse(raw ?? {});
      return parsed.success ? frame(ctx, parsed.data) : { refused: `${space.label}: ${parsed.error.issues[0]?.message ?? "its settings can't be read"}` };
    },
  };
}

/**
 * A chart groups by displayed text. Keep unique labels verbatim and give
 * repeated ones stable numbers, reserving authored names before numbering.
 * IDs determine the order within a group but never appear on the drawing.
 */
export function chartSeriesLabels<K extends string>(names: ReadonlyMap<K, string>): ReadonlyMap<K, string> {
  const groups = new Map<string, K[]>();
  for (const [key, label] of names) {
    const group = groups.get(label);
    if (group) group.push(key);
    else groups.set(label, [key]);
  }
  const labels = new Map(names);
  for (const [label, keys] of groups) {
    if (keys.length < 2) continue;
    let number = 1;
    for (const key of keys.sort()) {
      let candidate = `${label} (${number++})`;
      while (groups.has(candidate)) candidate = `${label} (${number++})`;
      labels.set(key, candidate);
    }
  }
  return labels;
}
