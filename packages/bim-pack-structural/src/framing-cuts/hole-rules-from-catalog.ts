// SPDX-License-Identifier: Apache-2.0
import type { HoleRules } from "../wood-products/member-catalog";
import type { HoleRule } from "./hole-rules";

/**
 * A catalog record's hole table (`holeRulesOf`) as the rows the hole check
 * reads. The two say a few things differently, and each difference is taken on
 * the safe side:
 *
 * - A distance from the center of a support, or to the center of a hole, is
 *   kept from the support's face to the hole's edge. Both ends are nearer each
 *   other than the maker's, so nothing passes that the maker's own would not.
 * - "So many times the larger hole" is taken from the largest hole any row
 *   allows, since the other hole may be that one.
 *
 * A row limited to a place in words ("middle third") can't be measured, so it
 * is left out and named. So is a row whose edge distance leaves no room.
 */
const MM = 25.4;
const mm = (inches: number) => Math.round(inches * MM * 100) / 100;

export interface CatalogHoleRows {
  readonly rows: readonly HoleRule[];
  /** Rows left out, distances taken on the safe side, and what else the maker asks. */
  readonly notes: readonly string[];
}

/** `members`: the labels the framing gives the member. `flangeIn`: an I-joist's flange depth, which hole tables rarely state. */
export function holeRowsFromCatalog(r: HoleRules, members: readonly string[], flangeIn?: number): CatalogHoleRows | { readonly refused: string } {
  if (r.family === "i_joist" && flangeIn === undefined) return { refused: `${r.record} is an I-joist: state its flange depth, so a hole in the web can be told from one in a flange` };
  if (r.family !== "i_joist" && flangeIn !== undefined) return { refused: `${r.record} has no flange` };
  const t = r.table;
  const notes: string[] = [...r.notes];
  const largest = Math.max(...r.rows.map((x) => Math.max(x.maxHeightIn, x.maxWidthIn ?? 0)));
  const spacing = Math.max(t.minSpacing.inches ?? 0, (t.minSpacing.timesLarger ?? 0) * largest);
  const clear = (flangeIn ?? 0) + (t.minEdgeIn ?? 0);
  const depthFrom = clear / r.depthIn;
  const rows: HoleRule[] = [];
  for (const x of r.rows) {
    const row = `The row for a ${x.shape} hole up to ${x.maxHeightIn} in.`;
    if (x.zone) { notes.push(`${row} holds only in "${x.zone}", which can't be measured: left out. Check such a hole by hand.`); continue; }
    if (depthFrom >= 0.5) { notes.push(`${row} is left out: the flanges and edges take the whole ${r.depthIn} in.`); continue; }
    rows.push({
      members: [...members], shape: x.shape === "round" ? "round" : "rectangular", max_mm: mm(x.maxHeightIn),
      ...(x.shape === "round" ? {} : { max_length_mm: mm(x.maxWidthIn ?? x.maxHeightIn) }),
      from_support_mm: mm(x.minFromSupportIn), spacing_mm: mm(spacing),
      ...(flangeIn === undefined ? {} : { flange_mm: mm(flangeIn) }),
      ...(clear > 0 ? { zone: { depth_from: depthFrom, depth_to: 1 - depthFrom } } : {}),
      source: `${r.product}: ${r.source.replace(`, ${r.revision}`, "")}`.slice(0, 160), revision: r.revision,
    });
  }
  if (!rows.length) return { refused: `no row of ${r.record}'s hole table can be measured. ${notes.join(" ")}` };
  if (t.measuredFrom === "support_center") notes.push("Distances run from the center of a support in the maker's table. They are kept from its face, on the safe side.");
  if (t.measuredTo === "hole_center") notes.push("Distances run to the center of a hole in the maker's table. They are kept to its edge, on the safe side.");
  if (t.minSpacing.timesLarger !== undefined) notes.push(`The space between holes is taken from the largest hole the table allows: ${Math.round(spacing * 100) / 100} in.`);
  if (t.conditions?.length) notes.push(`The maker also asks, not checked here: ${t.conditions.join("; ")}`);
  return { rows, notes };
}
