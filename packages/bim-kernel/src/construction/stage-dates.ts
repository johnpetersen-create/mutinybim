// SPDX-License-Identifier: Apache-2.0
import type { ConstructionStageElement } from "../qto/types";

export type PlannedStageState = "not-started" | "in-progress" | "complete";

/** True for a real calendar day written YYYY-MM-DD. */
export function isPlannedDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function datesOf(stage: ConstructionStageElement): { readonly start: string; readonly finish: string } | null {
  const start = stage.stage.plannedStart?.slice(0, 10);
  // A milestone sits on its start date.
  const finish = stage.stage.kind === "milestone" ? start : stage.stage.plannedFinish?.slice(0, 10);
  if (!start || !finish || !isPlannedDate(start) || !isPlannedDate(finish) || start > finish) return null;
  return { start, finish };
}

export function stateAt(start: string, finish: string, date: string): PlannedStageState {
  if (date < start) return "not-started";
  return date < finish ? "in-progress" : "complete";
}
