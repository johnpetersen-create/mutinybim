import type { Primitive } from "../drawing/sheet";
import type { ViewProps } from "../documents";
import type { ModelState, Vec2 } from "../types";
import { formTable } from "./forms/layout";
import { drawScheduleV2, scheduleV2Paper, type SchedulePaperOptions, type ScheduleV2Paper } from "./paper";
import { scheduleTable, type ScheduleTable } from "./schedule";
import { scheduleV1ToV2 } from "./engine/v1";

/**
 * A schedule view is a list schedule (`props.schedule`), a form schedule
 * (`props.formSchedule`) or a v2 schedule (`props.scheduleV2`, list or form);
 * all are tables whose paper size is their window at scale 1. The viewport,
 * crop and print paths ask here and never care which.
 */

/** The whole schedule laid out as it prints, or null when the view has no schedule yet. */
export function scheduleViewPaper(model: Pick<ModelState, "elements">, props: ViewProps | undefined, opts?: SchedulePaperOptions): ScheduleV2Paper | null {
  if (props?.formSchedule) return { kind: "form", table: formTable(model, props.formSchedule, opts) };
  if (props?.schedule) return { kind: "list", table: scheduleTable(model, props.schedule, { ...opts, phase: props }) };
  if (props?.scheduleV2) return scheduleV2Paper(model, props.scheduleV2, undefined, { ...opts, phase: props });
  return null;
}

/** The table's paper size, or null when the view has no schedule yet. */
export function scheduleViewSize(model: Pick<ModelState, "elements">, props: ViewProps | undefined, opts?: SchedulePaperOptions): Vec2 | null {
  return scheduleViewPaper(model, props, opts)?.table.size ?? null;
}

/** Draw the schedule with its top-left corner at `topLeft` (paper mm). */
export function drawScheduleView(prims: Primitive[], model: Pick<ModelState, "elements">, props: ViewProps | undefined, topLeft: Vec2, opts?: SchedulePaperOptions): void {
  const paper = scheduleViewPaper(model, props, opts);
  if (paper) drawScheduleV2(prims, paper, topLeft);
}

/** One printed column of a list schedule on paper: the definition column it comes from (null: not sized by hand) and its edges from the table's left, mm. */
export interface ScheduleViewColumn {
  readonly columnId: string | null;
  readonly x0: number;
  readonly x1: number;
}

/** Smallest and largest width a person may drag a schedule column to on a sheet, paper mm. */
export const SCHEDULE_COLUMN_MIN_MM = 6;
export const SCHEDULE_COLUMN_MAX_MM = 400;

/** Where a laid-out table's columns start and end, from its left edge. */
export function scheduleColumnEdges(table: ScheduleTable, ids: readonly (string | null)[]): ScheduleViewColumn[] {
  const out: ScheduleViewColumn[] = [];
  let x = 0;
  table.columnWidths.forEach((w, i) => {
    out.push({ columnId: ids[i] ?? null, x0: x, x1: x + w });
    x += w;
  });
  return out;
}

/**
 * A list schedule's printed columns with their edges, for resizing them where
 * the schedule sits on a sheet. Null for a form schedule (its template lays it
 * out) or a view with no schedule.
 */
export function scheduleViewColumns(model: Pick<ModelState, "elements">, props: ViewProps | undefined): readonly ScheduleViewColumn[] | null {
  if (props?.formSchedule) return null;
  if (props?.scheduleV2) {
    const paper = scheduleV2Paper(model, props.scheduleV2, undefined, { phase: props });
    return paper.kind === "list" ? scheduleColumnEdges(paper.table, paper.columnIds ?? []) : null;
  }
  if (props?.schedule) return scheduleColumnEdges(scheduleTable(model, props.schedule, { phase: props }), scheduleV1ToV2(props.schedule).columns.map((c) => c.id));
  return null;
}

/** A dragged column width, rounded to a tenth of a mm and kept within what prints legibly. */
export function clampScheduleColumnWidth(widthMm: number): number {
  return Math.round(Math.min(SCHEDULE_COLUMN_MAX_MM, Math.max(SCHEDULE_COLUMN_MIN_MM, widthMm)) * 10) / 10;
}
