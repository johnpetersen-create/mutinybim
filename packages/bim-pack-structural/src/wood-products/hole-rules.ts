// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * A maker's hole table for an I-joist or a composite lumber product, as the
 * engineer enters it: which holes its web or face may have, how far from a
 * support, and how far apart. Every number is the maker's, with its table.
 * This file only keeps and reads the rows; it judges no hole.
 */

const inches = (max: number) => z.number().finite().positive().max(max);
const words = (max: number) => z.string().trim().min(3).max(max);

/** One row: a hole of this shape up to this size may be cut under the row's conditions. */
export const holeRowSchema = z.strictObject({
  shape: z.enum(["round", "square", "rectangular"]),
  /** The member depth the row is for. Needed where the record covers more than one depth. */
  depthIn: inches(60).optional(),
  /** Along the depth: the diameter of a round hole, the side of a square one. */
  maxHeightIn: inches(48),
  /** Along the member. Only for a rectangular hole; the others are as wide as they are high. */
  maxWidthIn: inches(96).optional(),
  /** The least distance from a support to the hole, along the member, as the maker measures it. */
  minFromSupportIn: z.number().finite().min(0).max(1200),
  /** The longest span the row holds for. */
  maxSpanFt: z.number().finite().positive().max(100).optional(),
  /** Where along the member the row holds, in the maker's words: "middle third of the span". */
  zone: words(120).optional(),
});

export const holeTableSchema = z.strictObject({
  /** The table's number, page or section, and what it says it covers. */
  source: words(160),
  /** What minFromSupportIn runs between. Makers differ, and it is not guessed. */
  measuredFrom: z.enum(["support_face", "support_center"]),
  measuredTo: z.enum(["hole_edge", "hole_center"]),
  /** The least clear distance between holes: inches, a number of times the larger hole's size, or the greater of both. */
  minSpacing: z.strictObject({ inches: inches(120).optional(), timesLarger: z.number().finite().positive().max(10).optional() }).refine((s) => s.inches !== undefined || s.timesLarger !== undefined, { message: "states neither inches nor timesLarger" }),
  /** The least depth of web or wood left above and below a hole. */
  minEdgeIn: z.number().finite().min(0).max(24).optional(),
  rows: z.array(holeRowSchema).min(1).max(60),
  /** What else the maker requires: loads, end distances, what is never cut. */
  conditions: z.array(words(200)).max(10).optional(),
});
export type HoleRow = z.infer<typeof holeRowSchema>;
export type HoleTable = z.infer<typeof holeTableSchema>;

/** What is wrong with a table beyond its shape, or null. `depths` are the depths the product is made in. */
export function holeTableProblem(t: HoleTable, depths: readonly number[]): string | null {
  for (const [i, r] of t.rows.entries()) {
    const at = `holes row ${i + 1}`;
    if (r.shape === "rectangular" ? r.maxWidthIn === undefined : r.maxWidthIn !== undefined) return r.shape === "rectangular" ? `${at} states no maxWidthIn for a rectangular hole` : `${at} gives maxWidthIn for a ${r.shape} hole`;
    if (r.depthIn === undefined && depths.length > 1) return `${at} names no depthIn, and the product is made ${depths.join(", ")} in. deep`;
    if (r.depthIn !== undefined && !depths.some((d) => Math.abs(d - (r.depthIn ?? 0)) < 1e-6)) return `${at} is for a depth of ${r.depthIn} in., which the product is not made in`;
    const least = r.depthIn ?? Math.min(...depths);
    if (r.maxHeightIn + 2 * (t.minEdgeIn ?? 0) >= least) return `${at} allows a hole ${r.maxHeightIn} in. high in a ${least} in. deep member`;
  }
  return null;
}
