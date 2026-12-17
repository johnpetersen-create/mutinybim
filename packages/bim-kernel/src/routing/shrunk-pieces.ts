// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf } from "../display-units";
import { refuse } from "../command-core";
import type { BimElement, ElementId, ModelState } from "../types";
import { roomForFittings } from "./commands";
import { dot3, len3, segmentAxis, sub3 } from "./geometry";
import { shortestStraightMm } from "./pipe/geometry";
import { runLabel } from "./validate";
import type { RunSegment } from "./types";

/**
 * After a move carried through routed runs (a selection moved up or down, its
 * plumb pieces outside the selection stretching or shrinking), refuse when a
 * straight piece that is not itself being moved got shorter than the shortest
 * straight piece for its size, or than its fittings need, or was pulled back
 * past its far end. The refusal names the piece by its label and id.
 * Pieces the move carries whole (`moving`) keep their length and are skipped.
 */
export function refuseShrunkPieces(model: ModelState, working: Readonly<Record<string, BimElement>>, touched: Iterable<ElementId>, moving: ReadonlySet<string>): void {
  const units = unitSystemOf(model);
  const tol = model.settings.connectorToleranceMm;
  for (const id of touched) {
    if (moving.has(id)) continue;
    const seg = working[id];
    const before = model.elements[id];
    if (seg?.kind !== "run_segment" || before?.kind !== "run_segment") continue;
    const wasLength = len3(sub3(before.end, before.start));
    const span = sub3(seg.end, seg.start);
    const length = len3(span);
    // A move past the fixed end by a full span or more can look unchanged or longer.
    const folded = dot3(span, segmentAxis(before)) <= tol;
    if (!folded && length >= wasLength - 1e-6) continue;
    const name = `${runLabel(working, seg)} (${seg.id})`;
    if (folded) {
      refuse("unsupported_geometry", `That would pull the ${name} back past its other end; move it less`, [seg.id]);
    }
    const minimum = shortestStraightMm(model.settings, seg.size);
    if (length < minimum - (seg.size.shape === "pipe" ? 1e-3 : 0)) {
      refuse("min_straight_length", `That would shrink the ${name} to ${lengthText(length, units)}; the shortest straight piece is ${lengthText(minimum, units, { round: "up" })}. Move it less`, [seg.id]);
    }
    const room = roomForFittings(working, seg as RunSegment, units);
    if (room && !roomForFittings(model.elements, before, units)) refuse("min_straight_length", `That would leave the ${name} too short: it ${room}. Move it less`, [seg.id]);
  }
}
