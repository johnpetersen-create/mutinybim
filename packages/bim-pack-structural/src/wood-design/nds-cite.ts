// SPDX-License-Identifier: Apache-2.0
import type { CalcOutput } from "@permitzip/bim-pack/runtime";

/**
 * Citations to the NDS by edition.
 *
 * The 2024 NDS renumbered part of what the 2018 edition says. Each clause a
 * calc here cites is in this table with its number in both editions, put in
 * only after the two texts were read against each other (AWC's view-only
 * editions, with the 2024 errata of January 2025 to September 2026). A clause that
 * is not in the table can't be cited to 2024: the calc is refused rather than
 * carry a 2018 number under a 2024 heading.
 */

export const NDS_EDITIONS = ["2018", "2024"] as const;
export type NdsEdition = (typeof NDS_EDITIONS)[number];

type Output = CalcOutput<unknown>;
type Citation = Output["values"][number]["cite"][number];

interface Clause {
  /** The clause's number in the 2024 edition. */
  readonly in2024: string;
  /** What the 2024 edition changed in it that bears on these calcs. Absent: nothing found. */
  readonly changed?: string;
}
const same = (...clauses: string[]): [string, Clause][] => clauses.map((c) => [c, { in2024: c }]);

/** Keyed by the 2018 number. */
export const NDS_CLAUSES: Readonly<Record<string, Clause>> = Object.fromEntries<Clause>([
  ...same(
    "Table 2.3.2", "Table 2.3.3", "2.3.2.2", "3.1.2", "3.1.3", "3.2.1", "3.3", "3.3.1", "3.3.2", "3.3.3", "3.3.3.7", "Table 3.3.3", "3.5", "3.5.1", "3.5.2",
    "3.6.3", "3.7.1", "3.7.1.4", "3.8.1", "3.8.2", "3.9.1", "3.9.2", "3.10.1", "3.10.1.3", "3.10.2", "3.10.3", "3.10.4",
    "Table 4.3.1", "4.3.6", "4.3.7", "Table 4.3.8", "4.3.9", "Table 5.3.1", "5.3.6", "5.3.7", "5.3.10", "7.2", "7.3.1", "7.4", "7.4.1", "7.4.3", "7.4.5",
    "8.1.4", "Table 8.3.1", "8.3.6", "8.3.7", "15.3.1", "15.3.2", "15.3.3", "15.3.4", "15.4.1", "Appendix G", "Appendix N",
    "Table 11.3.1", "11.3.6", "12.1", "12.1.3", "12.1.4.6", "12.1.5.6", "12.1.6.4", "12.2", "12.2.5", "12.3.1", "Table 12.3.1A", "Table 12.3.3", "12.4",
    "12.5.1.3", "Table 12.5.1A", "Table 12.5.1B", "Table 12.5.1C", "Table 12.5.1D",
  ),
  ["3.4.2", { in2024: "3.4.2", changed: "written as an adjusted design shear Vr' in pounds; for a rectangle 2Fv'bd/3, the same strength as 3V/2bd against Fv'" }],
  ["3.4.3.1", { in2024: "3.4.2.2", changed: "renumbered: load near a support that may be left out of the shear" }],
  ["3.4.3.2", { in2024: "3.4.3.1", changed: "renumbered; taper cuts added, and a compression-face notch away from the end" }],
  ["11.1.2", { in2024: "11.1.2", changed: "points to 3.4.4.1, the new number of 3.4.3.3" }],
  ["E.2", { in2024: "E.2" }],
  ["E.3", { in2024: "E.3", changed: "a single fastener gets its own equation, the same as a row of one at its end distance" }],
  ["E.4", { in2024: "E.4" }],
  ["3.4.3.3", { in2024: "3.4.4.1", changed: "renumbered: shear at connections in bending members" }],
  ["4.4.3", { in2024: "4.4.3", changed: "taper cuts added; the depth limits on notches are the same" }],
  ["5.4.5", { in2024: "5.4.5", changed: "taper cuts added; the depth limits on tension-face notches are the same" }],
  ["7.4.7", { in2024: "7.4.7", changed: "points to 3.4.2.2 for the relief an I-joist does not get" }],
  ["12.3.5", { in2024: "12.3.5", changed: "says in 12.3.5.4 that two side members with unequal bearing take the shorter length for both, which is what the calc does" }],
  ["8.4.1", { in2024: "8.4.1", changed: "taper cuts added; the depth limits on tension-face notches are the same" }],
]);

export const isNdsEdition = (v: string): v is NdsEdition => (NDS_EDITIONS as readonly string[]).includes(v);

/** Cites a clause by its 2018 number, under the edition a design runs to. */
export function ndsCiter(edition: NdsEdition): (clause2018: string, detail: string) => Citation {
  return (clause2018, detail) => {
    const row = NDS_CLAUSES[clause2018];
    if (edition === "2024" && !row) throw new Error(`NDS ${clause2018} has not been read against the 2024 edition, so it can't be cited to it`);
    const clause = edition === "2024" && row ? row.in2024 : clause2018;
    return { source: "code", code: "NDS", edition, clause, detail, text: `NDS ${edition} ${clause}, ${detail}` };
  };
}

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && Object.getPrototypeOf(v) === Object.prototype;

/**
 * The same result with its NDS citations given by the edition it ran under.
 * Only this pack's own citations change (source "code", code "NDS"): what an
 * engineer typed as a source is theirs and is never rewritten. A clause that
 * is not in the table throws.
 */
export function citedTo<T>(edition: NdsEdition, value: T): T {
  if (edition === "2018") return value;
  const cite = ndsCiter(edition);
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isRecord(v)) return v;
    if (v.source === "code" && v.code === "NDS" && v.edition === "2018" && typeof v.clause === "string" && typeof v.detail === "string") return cite(v.clause, v.detail);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
  };
  return walk(value) as T;
}
