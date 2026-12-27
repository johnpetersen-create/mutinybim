/**
 * OP-7: exit doors. A door becomes an exit door for these checks when someone supplies the occupant load it
 * serves. Batch 12: or when it's designated an exit door (Designated exit (Openings): Yes); a door designated No
 * isn't one, whatever its load. Its egress direction is supplied in the Architecture add-on's swing terms (INWARD or OUTWARD). The
 * minimum clear width and whether it must swing with egress come from the one exit table saved in the model;
 * the add-on ships no numbers of its own.
 */
import { fieldProviderRegistry, type BimElement, type CatalogEntryTypeRow } from "@permitzip/bim-kernel";
import { lookupTableProblems, lookupTableSchema, type PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { doorOperation } from "./door-facts";
import {
  EGRESS_DIRECTION_KEY,
  EGRESS_DOOR_KEY,
  EXIT_PARAMETER_SET_ID,
  EXIT_TABLE_DEDUCTION_COLUMN,
  EXIT_TABLE_LOAD_COLUMN,
  EXIT_TABLE_PREFIX,
  EXIT_TABLE_SLOT,
  EXIT_TABLE_SWING_COLUMN,
  EXIT_TABLE_TYPE,
  EXIT_TABLE_WIDTH_COLUMN,
  OCCUPANT_LOAD_KEY,
} from "./ids";
import { pickTable, type TablePick } from "./table-pick";
import { cellProblem, conversionProblem, lengthUnitOf, millimetresPer, missingColumns, oneOfProblem, toMillimetres, unitProblems } from "./units";

export const EGRESS_DIRECTIONS = ["INWARD", "OUTWARD"] as const;
export type EgressDirection = (typeof EGRESS_DIRECTIONS)[number];

export const EXIT_PARAMETER_SET: PackParameterSet = {
  id: EXIT_PARAMETER_SET_ID,
  label: "Exit door (Openings)",
  parameters: [
    {
      key: OCCUPANT_LOAD_KEY,
      label: "Occupant load served (Openings)",
      classes: ["arch.door"],
      valueType: "quantity",
      kind: "occupants",
      unit: "occ",
      group: "Openings",
      description: "The occupant load this door serves, as the designer supplies it. Supplying it makes the door an exit door for the exit checks.",
    },
    {
      key: EGRESS_DIRECTION_KEY,
      label: "Egress direction (Openings)",
      classes: ["arch.door"],
      valueType: "choice",
      choices: [...EGRESS_DIRECTIONS],
      group: "Openings",
      description: "Which way people leave through this door, in the same terms as the door's swing direction (INWARD or OUTWARD).",
    },
    {
      key: EGRESS_DOOR_KEY,
      label: "Designated exit (Openings)",
      classes: ["arch.door"],
      valueType: "boolean",
      group: "Openings",
      description: "Yes makes this door an exit door for the exit and egress checks; No says it isn't one. Left blank, a door with an occupant load counts as an exit door.",
    },
  ],
};

export const EXIT_TABLE_SCHEMA = lookupTableSchema
  .extend({
    type: z.literal(EXIT_TABLE_TYPE),
    id: z.string().trim().min(1).max(80),
    slot: z.literal(EXIT_TABLE_SLOT),
    scope: z.enum(["project", "firm"]).default("project"),
  })
  .strict()
  .superRefine((t, ctx) => {
    for (const message of lookupTableProblems(t)) ctx.addIssue({ code: "custom", message });
    // Batch 14 (Dot's batch 13 check, F8): the required columns at save, not only when a door's lookup reaches them.
    for (const message of missingColumns(t.columns, [EXIT_TABLE_LOAD_COLUMN, EXIT_TABLE_WIDTH_COLUMN, EXIT_TABLE_SWING_COLUMN])) ctx.addIssue({ code: "custom", message });
    for (const message of unitProblems(t.columns, [EXIT_TABLE_WIDTH_COLUMN, EXIT_TABLE_DEDUCTION_COLUMN], millimetresPer, "a length (mm, cm, m, in, ft or another length bim-units knows)")) ctx.addIssue({ code: "custom", message });
    // Batch 10: a text or negative occupant count would be passed over, and a lower row picked without a word.
    const cells = [
      cellProblem(t.columns, t.rows, EXIT_TABLE_LOAD_COLUMN, "the occupant count must be a number of 0 or more"),
      // Batch 8: the optional deduction column.
      cellProblem(t.columns, t.rows, EXIT_TABLE_DEDUCTION_COLUMN, "the deduction must be a length of 0 or more"),
      // Batch 13 (P5 F8): every row's width and swing, not only the row a door's load picks, so a bad cell in a row no
      // door reaches yet can't leave the table read as sound.
      cellProblem(t.columns, t.rows, EXIT_TABLE_WIDTH_COLUMN, "the clear width must be a length of 0 or more"),
      oneOfProblem(t.columns, t.rows, EXIT_TABLE_SWING_COLUMN, [0, 1], "swing_with_egress must be 0 or 1"),
      // Batch 11: a width or deduction that is a finite number can still overflow in millimetres, and print as nonsense.
      conversionProblem(t.columns, t.rows, EXIT_TABLE_WIDTH_COLUMN, toMillimetres, "millimetres"),
      conversionProblem(t.columns, t.rows, EXIT_TABLE_DEDUCTION_COLUMN, toMillimetres, "millimetres"),
    ];
    for (const message of cells) if (message !== null) ctx.addIssue({ code: "custom", message });
  });

export type ExitTableEntry = z.infer<typeof EXIT_TABLE_SCHEMA>;

declare module "@permitzip/bim-kernel" {
  interface CatalogEntryTypes {
    "openings.egress_table": ExitTableEntry;
  }
}

export const EXIT_TABLE_ROW: CatalogEntryTypeRow = {
  type: EXIT_TABLE_TYPE,
  idPrefix: EXIT_TABLE_PREFIX,
  label: "Exit table",
  schema: EXIT_TABLE_SCHEMA,
  nameOf: (entry) => {
    const v: unknown = Reflect.get(entry, "id");
    return typeof v === "string" ? v : "";
  },
};

type Elements = Readonly<Record<string, BimElement>>;

export type ExitLookup =
  | { readonly s: "none" }
  | { readonly s: "off_stage"; readonly stage: string; readonly saved: number }
  | { readonly s: "stage_unreadable" }
  | { readonly s: "duplicates"; readonly scope: "project" | "firm"; readonly ids: readonly string[] }
  | { readonly s: "bad"; readonly name: string; readonly problem: string }
  | { readonly s: "no_row"; readonly name: string }
  | { readonly s: "ok"; readonly name: string; readonly minWidthMm: number; readonly swingWithEgress: boolean; readonly deductionMm: number; readonly recordId: string };

/** The table pick per model state (keyed by the elements record). */
const pickCache = new WeakMap<Elements, TablePick<ExitTableEntry>>();

/**
 * The exit table row for `occupants`: the row with the largest "from occupants" at or below it. Batch 10: compared
 * exactly. Counts are numbers someone typed, not results of arithmetic, and a tolerance applied the next row a hair
 * before its stated count.
 */
export function exitRow(elements: Elements, occupants: number): ExitLookup {
  const pick = pickTable(elements, EXIT_TABLE_TYPE, EXIT_TABLE_SCHEMA, pickCache);
  if (pick.s === "none") return { s: "none" };
  if (pick.s === "off_stage" || pick.s === "stage_unreadable") return pick;
  if (pick.s === "duplicates") return { s: "duplicates", scope: pick.scope, ids: pick.ids };
  if (pick.s === "unreadable") return { s: "bad", name: pick.name, problem: pick.problem };
  const table = pick.table;
  const bad = (problem: string): ExitLookup => ({ s: "bad", name: table.name, problem });
  const [problem] = lookupTableProblems(table);
  if (problem !== undefined) return bad(problem);
  const col = (key: string) => table.columns.findIndex((c) => c.key === key);
  const li = col(EXIT_TABLE_LOAD_COLUMN);
  const wi = col(EXIT_TABLE_WIDTH_COLUMN);
  const si = col(EXIT_TABLE_SWING_COLUMN);
  for (const [i, key] of [[li, EXIT_TABLE_LOAD_COLUMN], [wi, EXIT_TABLE_WIDTH_COLUMN], [si, EXIT_TABLE_SWING_COLUMN]] as const) if (i < 0) return bad(`no ${key} column`);
  // Batch 8: optional; a table without it deducts nothing.
  const di = col(EXIT_TABLE_DEDUCTION_COLUMN);
  const widthColumn = table.columns[wi];
  if (!widthColumn) return bad(`no ${EXIT_TABLE_WIDTH_COLUMN} column`);
  const deductionColumn = table.columns[di];
  const badUnit = (key: string): ExitLookup => {
    const words = "a length (mm, cm, m, in, ft or another length bim-units knows)";
    return bad(unitProblems(table.columns, [key], millimetresPer, words)[0] ?? `column ${key} isn't in ${words}`);
  };
  const deductionOf = (row: readonly unknown[]): unknown => (di < 0 ? 0 : row[di]);
  // Batch 13 (Dot's twin, P5 F8): rows for one count must agree exactly anywhere in the table, not only at the row this
  // door uses. A table that contradicts itself stops the check for every door; the smallest such count is named.
  const seen = new Map<number, readonly unknown[]>();
  let conflictAt: number | null = null;
  for (const row of table.rows) {
    const from = row[li];
    if (typeof from !== "number" || !Number.isFinite(from)) continue;
    const cells = [row[wi], row[si], deductionOf(row)];
    const prior = seen.get(from);
    if (!prior) seen.set(from, cells);
    else if (prior.some((c, i) => c !== cells[i]) && (conflictAt === null || from < conflictAt)) conflictAt = from;
  }
  if (conflictAt !== null) return bad(`rows from ${conflictAt} occupants disagree`);
  let best: { from: number; width: unknown; swing: unknown; deduction: unknown } | null = null;
  for (const row of table.rows) {
    const from = row[li];
    if (typeof from !== "number" || !Number.isFinite(from) || from > occupants) continue;
    if (best === null || from > best.from) best = { from, width: row[wi], swing: row[si], deduction: deductionOf(row) };
  }
  if (best === null) return { s: "no_row", name: table.name };
  if (typeof best.width !== "number" || !Number.isFinite(best.width) || best.width < 0) return bad(`the clear width from ${best.from} occupants isn't a number`);
  if (best.swing !== 0 && best.swing !== 1) return bad(`swing_with_egress from ${best.from} occupants must be 0 or 1`);
  // The width cell is in its column's unit (millimetres unless it says otherwise).
  if (lengthUnitOf(widthColumn.unit) === null) return badUnit(EXIT_TABLE_WIDTH_COLUMN);
  // A stored table can skip the save check; a deduction that isn't a length of 0 or more stops the check.
  const d = best.deduction;
  if (typeof d !== "number" || !Number.isFinite(d) || d < 0) return bad(`the clear width deduction from ${best.from} occupants must be a length of 0 or more`);
  if (deductionColumn && lengthUnitOf(deductionColumn.unit) === null) return badUnit(EXIT_TABLE_DEDUCTION_COLUMN);
  // Batch 11: the converted values are checked again here, on read. The table pick re-parses every stored record with
  // the schema (table-pick.ts), whose conversionProblem refuses these first, so this guard is defence in depth.
  const minWidthMm = toMillimetres(best.width, widthColumn.unit);
  const deductionMm = deductionColumn ? toMillimetres(d, deductionColumn.unit) : d;
  if (minWidthMm === null || deductionMm === null || !Number.isFinite(minWidthMm) || !Number.isFinite(deductionMm)) return bad(`a width or deduction from ${best.from} occupants is too large to convert to millimetres`);
  return { s: "ok", name: table.name, minWidthMm, swingWithEgress: best.swing === 1, deductionMm, recordId: pick.recordId };
}

export type LoadState = { readonly s: "unset" } | { readonly s: "bad"; readonly raw: string } | { readonly s: "ok"; readonly occupants: number };

/** The occupant load supplied on the door (instance value only). */
export function occupantLoad(door: BimElement): LoadState {
  const v = door.kind === "opening" ? door.values?.[OCCUPANT_LOAD_KEY] : undefined;
  if (v === undefined || v === null || v === "") return { s: "unset" };
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? { s: "ok", occupants: v } : { s: "bad", raw: String(v) };
}

export type DesignationState = { readonly s: "unset" } | { readonly s: "bad"; readonly raw: string } | { readonly s: "ok"; readonly exit: boolean };

/** Batch 12: the door's exit designation (instance value only). Anything but Yes or No doesn't read. */
export function exitDesignation(door: BimElement): DesignationState {
  const v = door.kind === "opening" ? door.values?.[EGRESS_DOOR_KEY] : undefined;
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return { s: "unset" };
  return typeof v === "boolean" ? { s: "ok", exit: v } : { s: "bad", raw: String(v) };
}

/**
 * Batch 12: whether the exit and egress checks treat the door as an exit door. Yes or No decides. Left blank, a
 * supplied occupant load does, read or not (OP-7's marker, so existing models are checked as before). A designation
 * that doesn't read keeps the door an exit door for the lock rules, as an unreadable load does: checked, not passed.
 */
export function isExitDoor(door: BimElement): boolean {
  const d = exitDesignation(door);
  if (d.s === "ok") return d.exit;
  return d.s === "bad" || occupantLoad(door).s !== "unset";
}

export type EgressState = { readonly s: "unset" } | { readonly s: "bad"; readonly raw: string } | { readonly s: "ok"; readonly dir: EgressDirection };

/** The egress direction supplied on the door (instance value only). */
export function egressDirection(door: BimElement): EgressState {
  const v = door.kind === "opening" ? door.values?.[EGRESS_DIRECTION_KEY] : undefined;
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return { s: "unset" };
  const t = typeof v === "string" ? v.trim().toUpperCase() : "";
  return t === "INWARD" || t === "OUTWARD" ? { s: "ok", dir: t } : { s: "bad", raw: String(v) };
}

const ONE_WAY = new Set(["SINGLE_SWING_LEFT", "SINGLE_SWING_RIGHT", "DOUBLE_DOOR_SINGLE_SWING", "SWING_FIXED_LEFT", "SWING_FIXED_RIGHT"]);
const BOTH_WAYS = new Set(["DOUBLE_SWING_LEFT", "DOUBLE_SWING_RIGHT", "DOUBLE_DOOR_DOUBLE_SWING"]);
/** Pairs whose two leaves swing opposite ways: one leaf always swings against egress. */
const OPPOSITE = new Set(["DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_LEFT", "DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_RIGHT"]);
/** Batch 10: IFC operations that move a door some other way than swinging (sliding, folding, lifting, revolving, rolling). */
const MOVES_OTHERWISE = /^(?:DOUBLE_DOOR_)?(?:SLIDING|FOLDING|LIFTING)|^REVOLVING|^ROLLINGUP$/;

export type SwingState =
  | { readonly s: "both_ways" }
  | { readonly s: "opposite"; readonly op: string }
  | { readonly s: "not_swinging"; readonly op: string }
  /** Batch 10: an operation that doesn't say how the door moves (USERDEFINED, NOTDEFINED, or one this add-on doesn't know). */
  | { readonly s: "op_unknown"; readonly op: string }
  /** Batch 13 (P5 F4): a stored operation that isn't text; it used to read as no operation, so as a single swing. */
  | { readonly s: "op_unreadable"; readonly raw: string }
  | { readonly s: "unknown" }
  | { readonly s: "one_way"; readonly side: EgressDirection };

/** How the door swings: one way (and which), both ways, or not a swinging door. No operation is a single swing. */
export function doorSwing(elements: Elements, door: BimElement): SwingState {
  const { op, leaves, raw } = doorOperation(elements, door);
  if (leaves === "unreadable") return { s: "op_unreadable", raw: raw ?? "" };
  if (op !== null && BOTH_WAYS.has(op)) return { s: "both_ways" };
  if (op !== null && OPPOSITE.has(op)) return { s: "opposite", op };
  if (op !== null && MOVES_OTHERWISE.test(op)) return { s: "not_swinging", op };
  if (op !== null && !ONE_WAY.has(op)) return { s: "op_unknown", op };
  try {
    const v = fieldProviderRegistry().field("arch.door", "swing_side")?.read?.(door, { elements });
    const t = typeof v === "string" ? v.trim().toLowerCase() : "";
    if (t.startsWith("inward")) return { s: "one_way", side: "INWARD" };
    if (t.startsWith("outward")) return { s: "one_way", side: "OUTWARD" };
  } catch {
    return { s: "unknown" };
  }
  return { s: "unknown" };
}
