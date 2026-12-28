// SPDX-License-Identifier: Apache-2.0
import { csvCells } from "../csv-cells";
import { memberCatalogValues, type MemberCatalogSource, type MemberRecord } from "./member-catalog";

/**
 * Wood member records from a table (CSV) the engineer has the right to use,
 * one row for each. As with connector records, a column this doesn't know
 * refuses the whole file, and a row with anything wrong is left out whole with
 * its reason. Nothing is guessed, filled in or converted: psi, inches, pounds
 * and foot-pounds. A hole table is entered in the script, not here.
 */

const TEXTS = ["species", "grade", "grading_rules", "product", "combination", "manufacturer"] as const;
const NUMBERS = [
  "fb_psi", "fv_psi", "fc_psi", "fc_perp_psi", "e_psi", "emin_psi", "fbx_pos_psi", "fbx_neg_psi", "fvx_psi", "fc_perp_x_psi", "ex_psi", "ex_min_psi",
  "depth_in", "flange_width_in", "moment_ftlb", "shear_lb", "ei_lb_in2", "shear_stiffness_lb",
] as const;
const LISTS = ["size_factors", "thicknesses_in", "volume_factors", "end_reactions", "interior_reactions"] as const;
const RECORD = ["record", "family", "table", "compared_on", "limitations", "southern_pine"] as const;
export const MEMBER_CSV_COLUMNS = [...RECORD, ...TEXTS, ...NUMBERS, ...LISTS] as const;

export interface RefusedMemberRecord { readonly record: string; readonly row: number; readonly why: string }
const plain = (t: string | undefined): number | null => (t !== undefined && /^\d+(\.\d+)?$/.test(t.trim()) ? Number(t) : null);
const parts = (t: string) => t.split(";").map((x) => x.trim()).filter(Boolean);
const HOW: Readonly<Record<(typeof LISTS)[number], string>> = {
  size_factors: '"2x10 fb 1.1 fc 1; 2x8 fb 1.2"', thicknesses_in: '"1.75; 3.5"', volume_factors: '"9.5: 1.03; 11.875: 1"',
  end_reactions: '"1.75: 1000; 3.5 with stiffeners: 1400"', interior_reactions: '"3.5: 2000; 5.25 with stiffeners: 2400"',
};

/** One list cell as its value, or null when any part of it isn't in the form HOW shows. */
function listOf(column: (typeof LISTS)[number], cell: string): unknown {
  const items = parts(cell);
  if (column === "thicknesses_in") { const ns = items.map(plain); return ns.includes(null) ? null : ns; }
  if (column === "size_factors") {
    const rows = items.map((t) => /^(\d+x\d+)((?: f[bc] \d+(?:\.\d+)?)+)$/i.exec(t));
    if (rows.includes(null)) return null;
    const pairs = rows.flatMap((m) => (m ? [[(m[1] ?? "").toLowerCase(), [...(m[2] ?? "").matchAll(/ (f[bc]) (\S+)/gi)].map((x) => [(x[1] ?? "").toLowerCase(), Number(x[2])] as const)] as const] : []));
    return unique(pairs.map(([k]) => k)) && pairs.every(([, f]) => unique(f.map(([k]) => k))) ? Object.fromEntries(pairs.map(([k, f]) => [k, Object.fromEntries(f)])) : null;
  }
  if (column === "volume_factors") {
    const pairs = items.map((t) => t.split(":").map(plain));
    return pairs.every((p) => p.length === 2 && !p.includes(null)) && unique(pairs.map((p) => String(p[0]))) ? Object.fromEntries(pairs.map(([d, v]) => [String(d), v])) : null;
  }
  const rows = items.map((t) => { const m = /^(\d+(?:\.\d+)?)( with stiffeners)?: *(\d+(?:\.\d+)?)$/i.exec(t); return m ? { bearing_in: Number(m[1]), web_stiffeners: m[2] !== undefined, lb: Number(m[3]) } : null; });
  return rows.includes(null) ? null : rows;
}
const unique = (keys: readonly string[]) => new Set(keys).size === keys.length;

export function memberRecordsFromCsv(text: string): { readonly records: Readonly<Record<string, MemberRecord>>; readonly refused: readonly RefusedMemberRecord[] } | { readonly refusedFile: string } {
  const table = csvCells(text);
  if (typeof table === "number") return { refusedFile: `row ${table} opens a quote that is never closed.` };
  const head = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const unknown = head.filter((h) => !MEMBER_CSV_COLUMNS.some((c) => c === h));
  if (unknown.length) return { refusedFile: `its header has ${unknown.map((u) => (u ? `"${u}"` : "a blank column")).join(", ")}, which this doesn't read. The columns are ${MEMBER_CSV_COLUMNS.join(", ")}.` };
  if (!unique(head)) return { refusedFile: "its header names a column twice." };
  const missing = ["record", "family", "table"].filter((c) => !head.includes(c));
  if (missing.length) return { refusedFile: `its header has no ${missing.join(", ")} column.` };

  const rows = table.flatMap((r, i) => (i === 0 || r.every((c) => !c.trim()) ? [] : [{ row: i + 1, wide: r.length > head.length, at: Object.fromEntries(head.map((h, k) => [h, (r[k] ?? "").trim()])) }]));
  const records: Record<string, MemberRecord> = {};
  const refused: RefusedMemberRecord[] = [];
  for (const { row, wide, at } of rows) {
    const name = at.record ?? "";
    const no = (why: string) => refused.push({ record: name, row, why });
    if (!name) { no("names no record"); continue; }
    if (rows.filter((x) => x.at.record === name).length > 1) { no("is named by more than one row"); continue; }
    if (wide) { no("has more cells than the header"); continue; }
    const made = recordOf(at);
    if (typeof made === "string") { no(made); continue; }
    // Checked as the catalog will check it, so what is returned can be stored.
    const check = memberCatalogValues({ source: ANY_SOURCE, records: { [name]: made } });
    if ("refused" in check) no(check.refused.replace(`record ${name} `, "").replace(/\.$/, "")); else records[name] = made;
  }
  return { records, refused };
}
/** Stands in for the document the caller states next: a record's own checks don't depend on it. */
const ANY_SOURCE: MemberCatalogSource = { maker: "the maker", document: "the document", revision: "1", obtained: { how: "typed_from_document", statement: "not stored" } };

function recordOf(at: Readonly<Record<string, string>>): MemberRecord | string {
  const values: Record<string, unknown> = { family: (at.family ?? "").toLowerCase() };
  for (const c of TEXTS) if (at[c]) values[c] = at[c];
  for (const c of NUMBERS) {
    if (!at[c]) continue;
    const n = plain(at[c]);
    if (n === null) return `${c} is "${at[c]}", not a plain number`;
    values[c] = n;
  }
  for (const c of LISTS) {
    if (!at[c]) continue;
    const v = listOf(c, at[c] ?? "");
    if (v === null) return `${c} is "${at[c]}": write it as ${HOW[c]}`;
    values[c] = v;
  }
  if (at.southern_pine) {
    if (!/^(yes|no)$/i.test(at.southern_pine)) return `southern_pine is "${at.southern_pine}": write yes or no`;
    values.southern_pine = at.southern_pine.toLowerCase() === "yes";
  }
  const limitations = parts(at.limitations ?? "");
  return {
    values: values as MemberRecord["values"], table: at.table ?? "",
    verification: at.compared_on ? { status: "compared_with_document", on: at.compared_on } : { status: "not_compared" }, ...(limitations.length ? { limitations } : {}),
  };
}
