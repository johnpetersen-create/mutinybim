// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { foundationDepthOf } from "./foundation-depth-from-model";
import { isFoundationDepth } from "./foundation-depth-settings";

export const FOUNDATION_DEPTH_SHORT_RULE_ID = "struct.foundation_depth_short";
export const FOUNDATION_DEPTH_REVIEW_RULE_ID = "struct.foundation_depth_review";

const run = (severity: "error" | "warning", rule: string) => (ctx: RuleContext, el: BimElement): void => {
  if (!isFoundationDepth(el)) return;
  const elements = ctx.model.elements;
  const home = el.kind === "component" && el.placement?.kind === "point" ? el.placement : null;
  for (const f of foundationDepthOf(elements, el, unitSystemOf(ctx.model))?.findings ?? []) {
    if (f.severity !== severity) continue;
    const at = f.at ?? home?.position ?? { x: 0, y: 0 };
    ctx.emit({
      rule, severity, subject: `${f.code}:${f.ids.join(",")}`, message: f.message.slice(0, 160), elementIds: [...new Set([el.id, ...f.ids])].filter((id) => elements[id]),
      at: { level: home?.levelId ?? "", x_ft: at.x / 304.8, y_ft: at.y / 304.8, z_ft: 0 },
      fix: { tool: "bim_run_script", hint: "Read it with structural.foundationDepthOf, then state what is missing with structural.foundationDepth" },
    });
  }
};
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => foundationDepthOf(model.elements, el, unitSystemOf(model))?.dependsOn ?? [];
const reads = ["component", "wall", "opening", "slab", "level", "element_type", "determination", "civil.grading_surface", "architecture.roof"] as const;
const limits = "Only the footings and walls a review lists, against the depths it states. Slopes are read only as far as the ground surface goes. Bolt and hold-down strength needs stated loads. Soil and slope stability are outside it.";

export const foundationDepthShortRule = (pack: string): RuleDef => ({
  id: FOUNDATION_DEPTH_SHORT_RULE_ID, version: 1, pack, severity: "error",
  title: "A footing shallower than the frost or least depth asked for or too near a slope, a sill bolt or hold-down that doesn't pass, or a depth review that names something it can't measure",
  scope: "element", kinds: ["component"], reads, dependencyIds, limits, run: run("error", FOUNDATION_DEPTH_SHORT_RULE_ID),
});
export const foundationDepthReviewRule = (pack: string): RuleDef => ({
  id: FOUNDATION_DEPTH_REVIEW_RULE_ID, version: 1, pack, severity: "warning",
  title: "Foundation depth not settled: no confirmed frost depth, jurisdiction or ground, a footing nobody reviewed, or sill bolts or a hold-down not laid or not checked",
  scope: "element", kinds: ["component"], reads, dependencyIds, limits, run: run("warning", FOUNDATION_DEPTH_REVIEW_RULE_ID),
});
