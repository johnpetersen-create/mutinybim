import { isUnitCode, kindsOfUnit, toSI, type Kind, type UnitCode } from "@permitzip/bim-units";
import { z } from "zod";
import { activeClassRegistry } from "../registry";
import { elementsOfKind } from "../store";
import type { ModelState, ViewElement } from "../types";
import { scheduleRowsOf } from "../schedules/rows";
import { scheduleV1ToV2 } from "../schedules/engine/v1";
import type { ScheduleDefinitionV2 } from "../schedules/definition";
import { ScheduleDefinitionError } from "../schedules/engine/types";
import { defineChartSource, type ChartColumn, type ChartReads } from "./contract";
import type { ColumnValues } from "../schedules/engine/types";

/** The list a schedule view prints, whichever form it is stored in. Null: a filled-in form, or no schedule. */
function listDefinition(view: ViewElement): ScheduleDefinitionV2 | null {
  const v2 = view.props?.scheduleV2;
  if (v2) return v2.presentation.kind === "form" ? null : v2;
  return view.props?.schedule ? v1List(view.props.schedule) : null;
}

const v1Lists = new WeakMap<object, ScheduleDefinitionV2>();
/** One v2 reading per stored v1 schedule, so its rows are found again. */
function v1List(def: NonNullable<NonNullable<ViewElement["props"]>["schedule"]>): ScheduleDefinitionV2 {
  let v2 = v1Lists.get(def);
  if (!v2) v1Lists.set(def, (v2 = scheduleV1ToV2(def)));
  return v2;
}

/** Level names from the lowest up, for a column that holds nothing else: a building reads bottom to top, not A to Z. */
function levelOrder(values: ColumnValues, levels: () => readonly string[]): readonly string[] | null {
  if (values.type !== "text") return null;
  const named = new Set(values.values.filter((v) => v !== null));
  const order = levels();
  const known = new Set(order);
  return named.size > 0 && [...named].every((n) => known.has(n)) ? order : null;
}

/** What a schedule lists, as its class is called ("doors"). Null: several things, or a table. */
function listed(def: ScheduleDefinitionV2): string | null {
  const [only, ...more] = def.source.kind === "classes" ? def.source.classes : [];
  return only && !more.length ? (activeClassRegistry().getClass(only)?.label.toLowerCase() ?? null) : null;
}

/** The rows of any list schedule in the model, live. */
export const SCHEDULE_CHART_SOURCE = defineChartSource({
  id: "schedule",
  label: "Schedule",
  params: z.object({ viewId: z.string({ error: "Pick a schedule" }).min(1, "Pick a schedule") }),
  choices: (model) => elementsOfKind(model.elements, "view")
    .filter((v) => !v.deleted && v.viewType === "schedule" && listDefinition(v) !== null)
    .map((v) => ({ label: v.name, params: { viewId: v.id } })),
  read: (model, { viewId }) => {
    const reads: ChartReads = { ids: [viewId] };
    const view = model.elements[viewId];
    if (view?.kind !== "view" || view.deleted) return { refused: "The schedule this chart reads was deleted. Pick another schedule.", reads };
    if (view.viewType !== "schedule") return { refused: `${view.name} isn't a schedule. Pick a schedule for this chart to read.`, reads };
    const def = listDefinition(view);
    if (!def) return { refused: `${view.name} is a filled-in form, not a list of rows. Pick a list schedule.`, reads };
    let table;
    try {
      table = scheduleRowsOf(model, def, view.props);
    } catch (error) {
      if (!(error instanceof ScheduleDefinitionError)) throw error;
      return { refused: `${view.name}: ${error.problems[0]?.message ?? error.message}`, reads: { ...reads, whole: true } };
    }
    const { rows, reads: scheduleReads } = table;
    let names: readonly string[] | undefined;
    const levels = () => (names ??= [...elementsOfKind(model.elements, "level")].sort((a, b) => a.elevationMm - b.elevationMm).map((l) => l.name));
    const rowsAre = listed(def);
    return {
      rowCount: rows.rowCount,
      ...(rowsAre ? { rowsAre } : {}),
      elementIds: rows.elementIds.map((id) => (model.elements[id] ? id : null)),
      columns: rows.columns.flatMap((c): ChartColumn[] => {
        const values = rows.values.get(c.id);
        const order = values && levelOrder(values, levels);
        return values ? [{ id: c.id, label: c.heading, values, ...(order ? { order } : {}), ...(c.unit ? { unit: c.unit } : {}), ...(c.precision ? { precision: c.precision } : {}) }] : [];
      }),
      status: def.source.kind === "static" ? { kind: "typed" } : { kind: "live" },
      reads: { ...reads, ...(scheduleReads ? { kinds: [...scheduleReads.kinds, "level"], connections: scheduleReads.connections, whole: scheduleReads.whole } : {}) },
    };
  },
});

const cell = z.union([z.number().finite(), z.string().max(200), z.null()]);
const tableSchema = z
  .object({
    columns: z
      .array(z.object({ id: z.string().trim().min(1).max(80), label: z.string().trim().min(1).max(120), unit: z.string().refine(isUnitCode, "That unit isn't one this app knows").optional() }))
      .min(1, "Give the table at least one column")
      .max(24, "A typed table takes up to 24 columns"),
    /** Each row's cells, in column order. Numbers are in the column's unit. */
    rows: z.array(z.array(cell)).max(2000, "A typed table takes up to 2,000 rows"),
  })
  .superRefine((t, ctx) => {
    if (new Set(t.columns.map((c) => c.id)).size !== t.columns.length) ctx.addIssue({ code: "custom", message: "Two columns of the typed table share an id" });
    const long = t.rows.findIndex((r) => r.length > t.columns.length);
    if (long >= 0) ctx.addIssue({ code: "custom", message: `Row ${long + 1} of the typed table has more cells than there are columns` });
  });

function typedColumn(id: string, label: string, unit: UnitCode | undefined, cells: readonly (string | number | null)[]): ChartColumn {
  const numeric = cells.some((c) => c !== null) && cells.every((c) => c === null || typeof c === "number");
  if (!numeric) return { id, label, values: { type: "text", values: cells.map((c) => (c === null || c === "" ? null : String(c))) } };
  const kind: Kind = unit ? (kindsOfUnit(unit)[0] ?? "dimensionless") : "dimensionless";
  return {
    id,
    label,
    values: { type: "quantity", kind, values: Float64Array.from(cells, (c) => (typeof c === "number" ? (unit ? toSI(c, unit) : c) : Number.NaN)) },
    ...(unit ? { unit, kindFromUnit: true } : {}),
  };
}

/** A small table a person typed or pasted. Always marked as typed on the chart. */
export const TABLE_CHART_SOURCE = defineChartSource({
  id: "table",
  label: "Typed table",
  params: tableSchema,
  read: (_model: ModelState, { columns, rows }) => ({
    rowCount: rows.length,
    columns: columns.map((c, i) => typedColumn(c.id, c.label, c.unit && isUnitCode(c.unit) ? c.unit : undefined, rows.map((r) => r[i] ?? null))),
    status: { kind: "typed" },
    reads: {},
  }),
});
