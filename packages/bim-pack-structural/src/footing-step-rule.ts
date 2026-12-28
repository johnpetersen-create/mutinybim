// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, unitSystemOf } from "@permitzip/bim-kernel";
import type { RuleDef } from "@permitzip/bim-pack/runtime";
import { FOOTING_STEP_LIMITS, findFootingSteps, footingStepProblems, type FootingStepFound, type FootingStepLimits, type FootingStepProblem } from "./footing-step";
import { isWallFooting } from "./stem-walls";

export const FOOTING_STEP_RULE_ID = "struct.footing_step";

const MM_PER_IN = 25.4;
const MM_PER_FT = 304.8;

const PARAMS = {
  max_drop_in: { type: "number", default: FOOTING_STEP_LIMITS.maxDropMm / MM_PER_IN, unit: "in", min: 1, max: 120, description: "The most one drop in the higher footing's bottom may be where a continuous footing steps. The typical footing step uses 24 in." },
  min_run_factor: { type: "number", default: FOOTING_STEP_LIMITS.minRunFactor, unit: "ratio", min: 1, max: 10, description: "Two drops in a footing step are at least this many times the larger drop apart. The typical footing step uses 2." },
  min_riser_offset_in: { type: "number", default: FOOTING_STEP_LIMITS.minRiserOffsetMm / MM_PER_IN, unit: "in", min: 0, max: 48, description: "The last drop in the higher footing's bottom is at least this far back from the riser. The typical footing step uses 8 in." },
  course_in: { type: "number", default: FOOTING_STEP_LIMITS.courseMm / MM_PER_IN, unit: "in", min: 0, max: 48, description: "The change in top of footing is a whole number of these, so the step can align with masonry courses. 0 turns the check off. The typical footing step uses 8 in." },
} as const satisfies NonNullable<RuleDef["params"]>;

/** Both the planner and the lint rule interpret saved project parameters here. */
export function footingStepLimits(params: Readonly<Record<string, unknown>>): FootingStepLimits {
  const value = (key: keyof typeof PARAMS): number => {
    const v = params[key];
    const { min, max, default: fallback } = PARAMS[key];
    return typeof v === "number" && v >= min && v <= max ? v : fallback;
  };
  return {
    maxDropMm: value("max_drop_in") * MM_PER_IN,
    minRunFactor: value("min_run_factor"),
    minRiserOffsetMm: value("min_riser_offset_in") * MM_PER_IN,
    courseMm: value("course_in") * MM_PER_IN,
  };
}

/** One plain sentence for a shortfall, in the model's units. At most 160 characters with the footing marks. */
function wordsFor(p: FootingStepProblem, len: (mm: number) => string): string {
  switch (p.kind) {
    case "course": return `the step is ${len(p.riseMm)}, not a whole number of ${len(p.courseMm)} courses`;
    case "drop": return `a ${len(p.dropMm)} drop in the bottom is over the ${len(p.maxMm)} maximum`;
    case "run": return `two drops are ${len(p.runMm)} apart, under the ${len(p.minMm)} minimum`;
    case "offset": return p.offsetMm < 1 ? `the bottom drops right at the riser; keep the last drop ${len(p.minMm)} back` : `the last drop is ${len(p.offsetMm)} from the riser, under the ${len(p.minMm)} minimum`;
  }
}

const markOf = (v: unknown, fallback: string): string => {
  const mark = v && typeof v === "object" ? (v as Record<string, unknown>)["mark"] : undefined;
  return typeof mark === "string" && mark ? mark : fallback;
};

/**
 * Where a continuous footing's top of footing changes, the higher footing's bottom steps down in stages and keeps the
 * riser back from the last drop (see `footing-step.ts`). Reported on the higher footing. This reads the geometry the
 * model already holds, whoever drew it: `building.footingStep` makes a step that meets these limits; a step drawn
 * footing by footing is held to the same ones. It is a drafting standard, not a code or bearing check.
 */
export function footingStepRule(pack: string): RuleDef {
  return {
  id: FOOTING_STEP_RULE_ID,
  version: 1,
  pack,
  severity: "warning",
  title: "Footing step that departs from the typical footing step",
  scope: "element",
  kinds: ["component"],
  // A footing moved, raised, deepened or stepped changes the answer for the footing it meets.
  reads: ["component", "level", "element_type"],
  params: PARAMS,
  run(ctx, el) {
    if (!isWallFooting(el)) return;
    const steps = ctx.once("struct.footing_steps_found", () => {
      const byHigh = new Map<string, FootingStepFound[]>();
      for (const step of findFootingSteps(ctx.model.elements)) {
        const group = byHigh.get(step.highId);
        if (group) group.push(step);
        else byHigh.set(step.highId, [step]);
      }
      return byHigh;
    });
    const mine = steps.get(el.id);
    if (!mine) return;
    const limits = footingStepLimits(ctx.params);
    const units = unitSystemOf(ctx.model);
    const len = (mm: number) => fineLengthText(mm, units);
    for (const found of mine) {
      const low = ctx.model.elements[found.lowId];
      const from = markOf("values" in el ? el.values : undefined, el.id);
      const to = markOf(low && "values" in low ? low.values : undefined, found.lowId);
      for (const problem of footingStepProblems(found.profile, limits)) {
        ctx.emit({
          rule: FOOTING_STEP_RULE_ID,
          severity: "warning",
          elementIds: [el.id, found.lowId],
          subject: `${problem.kind}:${Math.round("stationMm" in problem ? problem.stationMm : 0)}`,
          at: { level: ctx.levelNameOf(el), x_ft: found.at.x / MM_PER_FT, y_ft: found.at.y / MM_PER_FT, z_ft: 0 },
          message: `Footing step ${from} to ${to}: ${wordsFor(problem, len)}.`.slice(0, 160),
        });
      }
    }
  },
};
}
