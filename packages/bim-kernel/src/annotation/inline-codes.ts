import type { ModelState, ViewElement } from "../types";

export const INLINE_CODE_MM = 1.8;

/** Include wide glyphs and leave breathing room at both ends of the lettering. */
export const inlineGapMm = (text: string): number => text.length * INLINE_CODE_MM + 2.8;

export function inlineCount(paperLen: number, gapMm: number): number {
  if (paperLen < gapMm + 12) return 0;
  return Math.max(1, Math.floor((paperLen - 12) / Math.max(55, gapMm + 24)));
}

/** Printed center fractions along the untrimmed run and actual line breaks in paper mm. */
export type InlineCenters = Map<string, { t: number; gapMm: number }[]>;

// The plan renderer imports annotations. Register its layout here, like drawn-target,
// so editor grips can query the same placements even before a sheet is drawn.
type PlanCenters = (model: ModelState, view: ViewElement) => InlineCenters;
let planCenters: PlanCenters | undefined;

export function registerPlanCenters(layout: PlanCenters): void {
  planCenters = layout;
}

export function inlineCenters(model: Pick<ModelState, "elements">, view: ViewElement | null): InlineCenters | undefined {
  if (!view || (view.viewType !== "floor_plan" && view.viewType !== "ceiling_plan") || !("settings" in model)) return undefined;
  return planCenters?.(model as ModelState, view);
}
