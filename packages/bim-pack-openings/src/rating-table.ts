/**
 * OP-2: the rating table record. Lint has no firm or project library, so the rule reads only rating tables
 * saved in the model as catalog records; firm vs project comes from each record's `scope`, and which one applies
 * is `pickTable`'s rule. The add-on ships no numbers of its own and never falls back to any.
 */
import type { BimElement, CatalogEntryTypeRow } from "@permitzip/bim-kernel";
import { lookupTableProblems, lookupTableSchema } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { RATING_TABLE_DOOR_COLUMN, RATING_TABLE_PREFIX, RATING_TABLE_SLOT, RATING_TABLE_TYPE, RATING_TABLE_WALL_COLUMN } from "./ids";
import { pickTable, type TablePick } from "./table-pick";
import { cellProblem, hoursPer, missingColumns, unitProblems } from "./units";

export const RATING_TABLE_SCHEMA = lookupTableSchema
  .extend({
    type: z.literal(RATING_TABLE_TYPE),
    id: z.string().trim().min(1).max(80),
    slot: z.literal(RATING_TABLE_SLOT),
    scope: z.enum(["project", "firm"]).default("project"),
  })
  .strict()
  .superRefine((t, ctx) => {
    for (const message of lookupTableProblems(t)) ctx.addIssue({ code: "custom", message });
    for (const message of missingColumns(t.columns, [RATING_TABLE_WALL_COLUMN, RATING_TABLE_DOOR_COLUMN])) ctx.addIssue({ code: "custom", message });
    for (const message of unitProblems(t.columns, [RATING_TABLE_WALL_COLUMN, RATING_TABLE_DOOR_COLUMN], hoursPer, "hours or minutes")) ctx.addIssue({ code: "custom", message });
    // Batch 10: a text wall rating would never match, and the check would say there's no row. Batch 13 (P5 F8): every
    // row's minimum door rating too, not only the rows a wall matches, so a bad cell can't wait for a wall to reach it.
    const cells = [
      cellProblem(t.columns, t.rows, RATING_TABLE_WALL_COLUMN, "the wall rating must be a number of 0 or more"),
      cellProblem(t.columns, t.rows, RATING_TABLE_DOOR_COLUMN, "the minimum door rating must be a number of 0 or more"),
    ];
    for (const message of cells) if (message !== null) ctx.addIssue({ code: "custom", message });
  });

export type RatingTableEntry = z.infer<typeof RATING_TABLE_SCHEMA>;

declare module "@permitzip/bim-kernel" {
  interface CatalogEntryTypes {
    "openings.rating_table": RatingTableEntry;
  }
}

export const RATING_TABLE_ROW: CatalogEntryTypeRow = {
  type: RATING_TABLE_TYPE,
  idPrefix: RATING_TABLE_PREFIX,
  label: "Rating table",
  schema: RATING_TABLE_SCHEMA,
  nameOf: (entry) => {
    const v: unknown = Reflect.get(entry, "id");
    return typeof v === "string" ? v : "";
  },
};

export const RATING_TABLE_ROWS: readonly CatalogEntryTypeRow[] = [RATING_TABLE_ROW];

export type TableLookup =
  | { readonly s: "none" }
  | { readonly s: "off_stage"; readonly stage: string; readonly saved: number }
  | { readonly s: "stage_unreadable" }
  | { readonly s: "duplicates"; readonly scope: "project" | "firm"; readonly ids: readonly string[] }
  | { readonly s: "bad"; readonly name: string; readonly problem: string }
  | { readonly s: "no_row"; readonly name: string }
  | { readonly s: "ok"; readonly name: string; readonly minHours: number; readonly recordId: string };

type Elements = Readonly<Record<string, BimElement>>;

/** The table pick per model state (keyed by the elements record, so severity overrides share it). */
const pickCache = new WeakMap<Elements, TablePick<RatingTableEntry>>();

const SAME = 1e-6;

const conflicts = new WeakMap<RatingTableEntry, number | null>();

/**
 * The smallest wall rating, in hours, at which two rows disagree: their wall ratings within the tolerance and their
 * minimums more than it apart (the same test as a door's own rows, F3). Null when every group agrees. Cells that don't
 * read are the schema's to refuse; they are passed over here. Kept per table, so a lint pass sorts each table once.
 */
function conflictOf(table: RatingTableEntry, wi: number, di: number, wallPer: number, doorPer: number): number | null {
  const known = conflicts.get(table);
  if (known !== undefined) return known;
  const rows: [number, number][] = [];
  for (const row of table.rows) {
    const w = row[wi];
    const d = row[di];
    if (typeof w === "number" && Number.isFinite(w) && typeof d === "number" && Number.isFinite(d)) rows.push([w * wallPer, d * doorPer]);
  }
  rows.sort((a, b) => a[0] - b[0]);
  let at: number | null = null;
  for (const [i, [wall, door]] of rows.entries()) {
    for (let j = i + 1; at === null; j++) {
      const next = rows[j];
      if (!next || !(next[0] - wall <= SAME)) break;
      if (Math.abs(next[1] - door) > SAME) at = wall;
    }
    if (at !== null) break;
  }
  const out = at === null ? null : Number(at.toPrecision(12));
  conflicts.set(table, out);
  return out;
}

/** The minimum door rating, in hours, the one applicable table gives a wall of `wallHours`. */
export function minDoorRating(elements: Elements, wallHours: number): TableLookup {
  const pick = pickTable(elements, RATING_TABLE_TYPE, RATING_TABLE_SCHEMA, pickCache);
  if (pick.s === "none") return { s: "none" };
  if (pick.s === "off_stage" || pick.s === "stage_unreadable") return pick;
  if (pick.s === "duplicates") return { s: "duplicates", scope: pick.scope, ids: pick.ids };
  if (pick.s === "unreadable") return { s: "bad", name: pick.name, problem: pick.problem };
  const table = pick.table;
  const [problem] = lookupTableProblems(table);
  if (problem !== undefined) return { s: "bad", name: table.name, problem };
  const wi = table.columns.findIndex((c) => c.key === RATING_TABLE_WALL_COLUMN);
  const di = table.columns.findIndex((c) => c.key === RATING_TABLE_DOOR_COLUMN);
  const wallColumn = table.columns[wi];
  const doorColumn = table.columns[di];
  if (!wallColumn) return { s: "bad", name: table.name, problem: `no ${RATING_TABLE_WALL_COLUMN} column` };
  if (!doorColumn) return { s: "bad", name: table.name, problem: `no ${RATING_TABLE_DOOR_COLUMN} column` };
  // Cells are in their column's unit (hours unless it says minutes); compare in hours.
  const wallPer = hoursPer(wallColumn.unit);
  const doorPer = hoursPer(doorColumn.unit);
  if (wallPer === null || doorPer === null) {
    const [unitProblem] = unitProblems(table.columns, [RATING_TABLE_WALL_COLUMN, RATING_TABLE_DOOR_COLUMN], hoursPer, "hours or minutes");
    return { s: "bad", name: table.name, problem: unitProblem ?? "a rating column isn't in hours or minutes" };
  }
  // Batch 14 (Dot's batch 13 check, F8): rows for one wall rating must agree anywhere in the table, not only for the wall
  // this door is in, so a table that contradicts itself stops the check for every door; the smallest such wall is named.
  const conflict = conflictOf(table, wi, di, wallPer, doorPer);
  if (conflict !== null) return { s: "bad", name: table.name, problem: `rows for a ${conflict} h wall disagree` };
  const mins: unknown[] = [];
  for (const row of table.rows) {
    const w = row[wi];
    if (typeof w === "number" && Math.abs(w * wallPer - wallHours) <= SAME) mins.push(typeof row[di] === "number" ? (row[di] as number) * doorPer : row[di]);
  }
  if (mins.length === 0) return { s: "no_row", name: table.name };
  // Batch 13 (P5 F3): order doesn't matter. Every matching minimum must read, they agree when the largest is within the
  // tolerance of the smallest, and the requirement is the largest. Comparing each to the first row's let reordering
  // the same rows change "rows disagree", the requirement, or the verdict. The schema refuses a bad cell first; this
  // guard reads a record stored past it.
  if (mins.some((m) => typeof m !== "number" || !Number.isFinite(m) || m < 0)) return { s: "bad", name: table.name, problem: `the minimum door rating for a ${wallHours} h wall isn't a number` };
  const nums = mins as number[];
  const most = Math.max(...nums);
  if (most - Math.min(...nums) > SAME) return { s: "bad", name: table.name, problem: `rows for a ${wallHours} h wall disagree` };
  return { s: "ok", name: table.name, minHours: most, recordId: pick.recordId };
}
