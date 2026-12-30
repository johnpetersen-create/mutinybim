// SPDX-License-Identifier: Apache-2.0
import { isLiveElement, type ModelState } from "@permitzip/bim-kernel";
import { readVelocityPlayback, type VelocityPlayback } from "../velocity-playback";
export interface OccupiedAirSpeedSpec {
  readonly viewId: string;
  readonly runId: string;
  readonly limitMps: number;
  /** Zero-based column, row and height layer in the playback grid. */
  readonly cells: readonly (readonly [number, number, number])[];
}
export interface OccupiedAirSpeedResult {
  readonly runId: string;
  readonly status: "exceeds" | "incomplete" | "within";
  readonly missing: number;
  readonly aboveLimit: number;
  readonly sampled: number;
  readonly peak: { readonly speedMps: number; readonly seconds: number; readonly xMm: number; readonly yMm: number; readonly zMm: number } | null;
}

export function occupiedAirSpeed(model: ModelState, spec: OccupiedAirSpeedSpec): OccupiedAirSpeedResult {
  const view = model.elements[spec.viewId];
  if (!isLiveElement(view) || view.kind !== "view" || view.viewType !== "floor_plan") throw Error("Select a velocity playback view.");
  const data = readVelocityPlayback(model, view);
  if (typeof data === "string") throw Error(data);
  return screenOccupiedCells(data, spec);
}

export function screenOccupiedCells(data: VelocityPlayback, spec: OccupiedAirSpeedSpec): OccupiedAirSpeedResult {
  if (spec.runId !== data.runId) throw Error("The selected run changed. Confirm the new playback first.");
  if (!(Number.isFinite(spec.limitMps) && spec.limitMps > 0) || !spec.cells.length || spec.cells.length > 512) {
    throw Error("Supply a positive limit in m/s and 1 to 512 occupied cells.");
  }
  const g = data.grid;
  const seen = new Set<number>();
  let missing = 0, sampled = 0, aboveLimit = 0;
  let peak: OccupiedAirSpeedResult["peak"] = null;
  for (const cell of spec.cells) {
    if (cell.length !== 3) throw Error("Give each occupied cell a column, row and layer.");
    const [x, y, z] = cell;
    const height = g.zMm[z];
    if (![x,y,z].every(i => Number.isInteger(i) && i >= 0) || x >= g.nx || y >= g.ny || height === undefined) throw Error("Pick cells inside the playback grid.");
    const index = (z * g.ny + y) * g.nx + x;
    if (seen.has(index)) throw Error("Count each occupied cell once.");
    seen.add(index);
    for (const frame of data.frames) {
      const v = frame.vectors[index];
      if (!v) { missing++; continue; }
      const speedMps = Math.hypot(...v);
      sampled++;
      if (speedMps > spec.limitMps) aboveLimit++;
      if (!peak || speedMps > peak.speedMps) peak = {
        speedMps, seconds: frame.seconds, xMm: g.x0Mm + x * g.dxMm, yMm: g.y0Mm + y * g.dyMm, zMm: height,
      };
    }
  }
  return { runId: data.runId, sampled, missing, aboveLimit, peak, status: aboveLimit ? "exceeds" : missing ? "incomplete" : "within" };
}
