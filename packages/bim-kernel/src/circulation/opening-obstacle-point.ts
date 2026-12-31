// SPDX-License-Identifier: Apache-2.0
/**
 * Open-state plan obstacles for hosted openings (`kernel.opening_obstacle` v1).
 *
 * The kernel stays trade-neutral: it knows that a hosted opening cuts a void in
 * its host, while add-ons know how an opening's closure moves when held open
 * (hinge, travel, thickness) and whether its open state is readable.
 *
 * When a circulation read asks for openings in their open state, the kernel
 * asks registered rows for each requested opening:
 *  - `{ kind: "obstacles", pieces }`: exact or conservative plan polygons in
 *    the requested height band (empty when opening does not project into the
 *    band, e.g. sliding or overhead travel);
 *  - `{ kind: "unread" }`: the row recognizes the opening but cannot determine
 *    its open position (never guessed; surfaced in `unread`);
 *  - `null`: the row does not handle this opening; continue to the next row.
 * If no row handles a requested opening, the kernel lists it in `unread`.
 */
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import type { ModelState, Opening, Vec2 } from "../types";

export interface OpeningObstaclePiece {
  /** Convex, counter-clockwise plan outline in world millimetres. */
  readonly outline: readonly Vec2[];
  /** "exact" when the closure's own plan shape is known; "outer" for a conservative hull. */
  readonly grade: "exact" | "outer";
  /** World millimetres the closure reaches from and to. */
  readonly zMm?: { readonly bottom: number; readonly top: number };
  /** Optional human-readable label for reports (e.g. "D203 (open leaf)"). */
  readonly label?: string;
}

export type OpeningObstacleOutcome =
  | { readonly kind: "obstacles"; readonly pieces: readonly OpeningObstaclePiece[] }
  | { readonly kind: "unread" }
  | null;

export interface OpeningObstacleRow {
  readonly id: string;
  readonly label: string;
  readonly openObstacles: (
    model: ModelState,
    el: Opening,
    bandMm: { readonly bottom: number; readonly top: number },
  ) => OpeningObstacleOutcome;
}

export const OPENING_OBSTACLE_POINT = defineExtensionPoint<OpeningObstacleRow>({
  id: "kernel.opening_obstacle",
  version: 1,
  label: "Open-state obstacles for hosted openings",
  idOf: (row) => row.id,
});

/** Problems with opening-obstacle rows (pack conformance), in words. */
export function openingObstacleRowProblems(rows: readonly OpeningObstacleRow[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) out.push(`opening obstacle row ${row.id} is declared twice`);
    seen.add(row.id);
    if (row.label.trim().length === 0) out.push(`opening obstacle row ${row.id} has no label`);
    if (typeof row.openObstacles !== "function") out.push(`opening obstacle row ${row.id}: openObstacles must be a function`);
  }
  return out;
}

/** Query registered add-on rows for `el`'s open-state plan obstacles in `bandMm`. */
export function openingObstaclesOf(
  model: ModelState,
  el: Opening,
  bandMm: { readonly bottom: number; readonly top: number },
): OpeningObstacleOutcome {
  const rows = activePackSet().items(OPENING_OBSTACLE_POINT);
  for (const row of rows) {
    const res = row.openObstacles(model, el, bandMm);
    if (res !== null) return res;
  }
  return null;
}
