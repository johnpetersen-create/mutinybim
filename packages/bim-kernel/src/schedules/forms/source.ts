import { convert, isUnitCode, type UnitCode } from "@permitzip/bim-units";
import { withDefaultModelStatePacks } from "../../packs/scope";
import type { ModelState } from "../../types";
import { evaluateFormSchedule, formScheduleRow } from "./evaluate";
import { templateColumnKeys } from "./support";
import type { FormScheduleDefinition } from "./types";

/** The way from the supply end to one record, in order. */
export interface FormCellPath {
  readonly to: string;
  readonly steps: readonly { readonly id: string; readonly label: string }[];
}

/** Where one cell of a form schedule comes from, as the pack that evaluates the form says (`FormScheduleDef.sourceOf`). */
export interface FormCellSource {
  /** The cell's text as the form prints it. One that differs from the cell is never shown as its source. */
  readonly printed: string;
  /** How the value is found, in the pack's words. */
  readonly basis: string;
  /** The value before rounding, in the unit it was worked out in. */
  readonly value: number | string;
  /** Null for a word or a name. */
  readonly unit: UnitCode | null;
  /** `value` in the cell's own unit, still not rounded, when the cell prints another unit. */
  readonly shown?: { readonly value: number; readonly unit: UnitCode };
  /** Who or what an entered value is cited to. Only for a cell that prints the entered value or its citation, never for one worked out from it. */
  readonly cite?: string;
  /** The stored records it is read from, and what each one is here. */
  readonly records: readonly { readonly id: string; readonly role: string }[];
  /** The other stored records solved together with these, off the paths: a change to one may move the value too. Absent when there are none. */
  readonly solvedWith?: readonly { readonly id: string; readonly role: string }[];
  /** The ways the value rests on. They need not end at the cell's row: a value for the whole form can be set elsewhere. Empty when it rests on none, or on no one path. */
  readonly paths: readonly FormCellPath[];
  /** Digest of the whole model snapshot it was read from. */
  readonly snapshot: string;
}

/** A row by the records behind it and a column by its stored field, so neither moves when the table does. */
export interface FormCellPick {
  readonly ids: readonly string[];
  /** Null: the column prints no single stored field. */
  readonly field: string | null;
}

export type FormCellTrace = { readonly heading: string; readonly source: FormCellSource } | { readonly refused: string };

const refuse = (refused: string): FormCellTrace => ({ refused });

/** Validate the unrounded numbers before the editor formats a pack's answer.
 * A display conversion must preserve the original physical quantity. */
function coherent({ snapshot, value, unit, shown }: FormCellSource): boolean {
  if (!snapshot.trim() || (unit !== null && !isUnitCode(unit))) return false;
  if (typeof value === "string") return unit === null && !shown;
  if (!Number.isFinite(value)) return false;
  if (!shown) return true;
  if (!unit || !isUnitCode(shown.unit) || !Number.isFinite(shown.value)) return false;
  const expected = convert(value, unit, shown.unit);
  return Number.isFinite(expected) && Math.abs(expected - shown.value) <= 8 * Number.EPSILON * Math.max(Math.abs(expected), Math.abs(shown.value));
}

/** Whether two rows stand for the same records. */
export function sameRow(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * The source of one printed cell at this model state, or why it can't be
 * shown. A cell is matched by its row's records and its column's field, and the
 * pack's answer must print exactly what the cell prints.
 */
export function traceFormCell(model: ModelState, def: FormScheduleDefinition, pick: FormCellPick): FormCellTrace {
  return withDefaultModelStatePacks(model, () => {
    const row = formScheduleRow(def.kind);
    if (!row?.sourceOf) return refuse("This schedule doesn't say where its values come from.");
    const { grid, problem } = evaluateFormSchedule(model, def);
    if (problem) return refuse(problem);
    if (grid.splitAt !== null) return refuse("This list runs in two halves, so a cell can't be tied to one row. Print it in one column to trace it.");
    const { field, ids } = pick;
    const keys = templateColumnKeys(def);
    const col = field === null ? -1 : keys.indexOf(field);
    if (field === null || col < 0 || keys.lastIndexOf(field) !== col || keys.length !== grid.headings.length)
      return refuse("This column doesn't print one stored field, so it can't be traced.");
    const rows = grid.rowIds.flatMap((r, i) => (sameRow(r, ids) ? [i] : []));
    const at = rows[0];
    if (at === undefined || grid.rowIds.length !== grid.rows.length) return refuse("This row is no longer in the schedule.");
    if (rows.length > 1) return refuse("More than one row stands for these records, so this value can't be traced.");
    try {
      const source = row.sourceOf(model, def, ids, field);
      if (!source || source.printed !== grid.rows[at]?.[col]) return refuse("This value can't be matched to its source.");
      if (!coherent(source)) return refuse("The unrounded value or its display unit is inconsistent.");
      return { heading: grid.headings[col] ?? "", source };
    } catch (err) {
      return refuse(err instanceof Error ? err.message : "This value's source can't be read.");
    }
  });
}
