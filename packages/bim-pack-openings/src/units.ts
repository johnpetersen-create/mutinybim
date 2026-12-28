/**
 * Column units the add-on's saved tables accept, and the cell checks they share. A cell is converted to the unit its
 * rule compares in, so a table written in minutes or metres means what it says; any other unit is refused when the
 * table is saved. Batch 16: lengths are read and converted by `@permitzip/bim-units` (its unit registry and
 * `convert`), not by a table of this add-on's own.
 */
import { convert, findUnit, type UnitFor } from "@permitzip/bim-units";

const HOURS: Readonly<Record<string, number>> = { "": 1, h: 1, hr: 1, hrs: 1, hour: 1, hours: 1, min: 1 / 60, mins: 1 / 60, minute: 1 / 60, minutes: 1 / 60 };

/** The table's own factor for `unit`, never an inherited member ("constructor" is not a unit). */
function factor(table: Readonly<Record<string, number>>, unit: string | undefined): number | null {
  const key = (unit ?? "").trim().toLowerCase();
  return Object.hasOwn(table, key) ? (table[key] ?? null) : null;
}

/** Hours per one of `unit` (none means hours), or null when it isn't a time. */
export const hoursPer = (unit: string | undefined): number | null => factor(HOURS, unit);

/** The length unit a column's `unit` names in bim-units' registry (none means millimetres), or null when it isn't a length. */
export function lengthUnitOf(unit: string | undefined): UnitFor<"length"> | null {
  const text = (unit ?? "").trim();
  return text === "" ? "mm" : (findUnit(text, "length") as UnitFor<"length"> | null);
}

/** `value` written in `unit`, in millimetres, converted by bim-units; null when the unit isn't a length. */
export function toMillimetres(value: number, unit: string | undefined): number | null {
  const u = lengthUnitOf(unit);
  return u === null ? null : convert(value, u, "mm");
}

/** Millimetres per one of `unit` (none means millimetres), or null when it isn't a length. */
export const millimetresPer = (unit: string | undefined): number | null => toMillimetres(1, unit);

/** A model length in millimetres, in feet (a finding's `at`), converted by bim-units. */
export const feetOf = (mm: number): number => convert(mm, "mm", "ft");

interface Column {
  readonly key: string;
  readonly unit?: string | undefined;
}

/** A problem for each named column whose unit doesn't convert. */
export function unitProblems(columns: readonly Column[], keys: readonly string[], per: (unit: string | undefined) => number | null, words: string): string[] {
  return columns.filter((c) => keys.includes(c.key) && per(c.unit) === null).map((c) => `column ${c.key} is in "${c.unit ?? ""}", which isn't ${words}`);
}

/**
 * Batch 14 (Dot's batch 13 check, F8): the columns a table can't be used without, as problems ("no `key` column"). It
 * runs in the table's schema, so a table missing one is refused when it is saved, and stops a check when stored by hand.
 */
export function missingColumns(columns: readonly Column[], keys: readonly string[]): string[] {
  return keys.filter((k) => !columns.some((c) => c.key === k)).map((k) => `no ${k} column`);
}

const isMeasure = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * The first row whose `key` cell isn't a number of 0 or more, as a problem ("column k, row n: `rule`"); null when
 * every cell is one, or the table has no such column. It runs in the table's schema, so it refuses the save and, since
 * the table pick re-reads each stored record with that schema, also stops a check on a table written by hand.
 */
export function cellProblem(columns: readonly Column[], rows: readonly (readonly unknown[])[], key: string, rule: string): string | null {
  const ci = columns.findIndex((c) => c.key === key);
  if (ci < 0) return null;
  const ri = rows.findIndex((r) => !isMeasure(r[ci]));
  return ri < 0 ? null : `column ${key}, row ${ri + 1}: ${rule}`;
}

/**
 * Batch 11: the first row whose `key` cell is a number that overflows once converted by its column's unit (1e308 m is
 * a finite number, but no finite length in millimetres), as a problem; null when none does. Cells that aren't numbers,
 * and units that don't convert, are left to the other checks. Like `cellProblem`, it runs in the table's schema.
 */
export function conversionProblem(columns: readonly Column[], rows: readonly (readonly unknown[])[], key: string, convertIn: (value: number, unit: string | undefined) => number | null, words: string): string | null {
  const ci = columns.findIndex((c) => c.key === key);
  const column = columns[ci];
  if (!column) return null;
  const { unit } = column;
  if (convertIn(1, unit) === null) return null;
  const ri = rows.findIndex((r) => {
    const v = r[ci];
    return typeof v === "number" && Number.isFinite(v) && !Number.isFinite(convertIn(v, unit));
  });
  return ri < 0 ? null : `column ${key}, row ${ri + 1}: too large to convert to ${words}`;
}

/**
 * Batch 13 (P5 F8): the first row whose `key` cell isn't one of `allowed` (compared exactly), as a problem; null when
 * every cell is one, or the table has no such column. Like `cellProblem`, it runs in the table's schema.
 */
export function oneOfProblem(columns: readonly Column[], rows: readonly (readonly unknown[])[], key: string, allowed: readonly unknown[], rule: string): string | null {
  const ci = columns.findIndex((c) => c.key === key);
  if (ci < 0) return null;
  const ri = rows.findIndex((r) => !allowed.includes(r[ci]));
  return ri < 0 ? null : `column ${key}, row ${ri + 1}: ${rule}`;
}
