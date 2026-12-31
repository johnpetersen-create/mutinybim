// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { ROOF_UPLIFT_NOT_CHECKED, roofUpliftOf } from "./roof-uplift-from-model";
import { isRoofUplift } from "./roof-uplift-settings";
import { upliftChecksOf } from "./uplift-checks";

export const ROOF_UPLIFT_PATH_RULE_ID = "struct.roof_uplift_path";
export const ROOF_UPLIFT_REVIEW_RULE_ID = "struct.roof_uplift_review";

const run = (severity: "error" | "warning", rule: string) => (ctx: RuleContext, el: BimElement): void => {
  if (!isRoofUplift(el)) return;
  const elements = ctx.model.elements;
  const home = el.kind === "component" && el.placement?.kind === "point" ? el.placement : null;
  const units = unitSystemOf(ctx.model);
  for (const f of [...(roofUpliftOf(elements, el, units)?.findings ?? []), ...(upliftChecksOf(elements, el, units)?.findings ?? [])]) {
    if (f.severity !== severity) continue;
    const at = f.at ?? home?.position ?? { x: 0, y: 0 };
    ctx.emit({
      rule, severity, subject: `${f.code}:${f.message}`, message: f.message.slice(0, 160), elementIds: [...new Set(f.ids)].filter((id) => elements[id]),
      at: { level: home?.levelId ?? "", x_ft: at.x / 304.8, y_ft: at.y / 304.8, z_ft: (f.z ?? 0) / 304.8 },
      fix: { tool: "bim_run_script", hint: "Read it with structural.roofUpliftOf, then state what is missing with structural.roofUplift, or fix the framing it names" },
    });
  }
};
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => upliftChecksOf(model.elements, el, unitSystemOf(model))?.dependsOn ?? [];
const reads = ["wall", "beam", "column", "component", "part", "part_type", "opening", "determination"] as const;
const limits = `Uplift the engineer or the truss supplier states, or works out from a stated site, down the gravity transfer's path, with the overturning, members and footings the set names. Not checked: ${ROOF_UPLIFT_NOT_CHECKED}`;

export const roofUpliftPathRule = (pack: string): RuleDef => ({
  id: ROOF_UPLIFT_PATH_RULE_ID, version: 1, pack, severity: "error",
  title: "Roof uplift that is not carried to a foundation: a roof or truss with none stated, a support with nothing under it, overturning paired with the wrong wind, or no confirmed loading standard",
  scope: "element", kinds: ["component"], reads, dependencyIds, limits, run: run("error", ROOF_UPLIFT_PATH_RULE_ID),
});
export const roofUpliftReviewRule = (pack: string): RuleDef => ({
  id: ROOF_UPLIFT_REVIEW_RULE_ID, version: 1, pack, severity: "warning",
  title: "Roof uplift to look at: more than a hold-down, member or footing can take, transferred to floor framing, a beam or a column, or across a ridge board",
  scope: "element", kinds: ["component"], reads, dependencyIds, limits, run: run("warning", ROOF_UPLIFT_REVIEW_RULE_ID),
});
