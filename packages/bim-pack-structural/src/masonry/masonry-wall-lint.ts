// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { framingFindingSubject } from "../wood-framing/wall-framing-checks";
import { lintelMarkFindings, sameMarkSets } from "./masonry-lintels";
import { masonryWallOf } from "./masonry-wall-from-model";
import { isMasonryWall } from "./masonry-wall-settings";

export const MASONRY_WALL_INPUTS_RULE_ID = "struct.masonry_wall_inputs";
export const MASONRY_WALL_REVIEW_RULE_ID = "struct.masonry_wall_review";

const run = (severity: "error" | "warning", rule: string) => (ctx: RuleContext, el: BimElement): void => {
  if (!isMasonryWall(el)) return;
  const elements = ctx.model.elements;
  const read = masonryWallOf(elements, el, unitSystemOf(ctx.model));
  const wall = read?.wallId ? elements[read.wallId] : undefined;
  const mid = wall?.kind === "wall" ? { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 } : { x: 0, y: 0 };
  for (const f of [...(read?.findings ?? []), ...lintelMarkFindings(elements, el.id)]) {
    if (f.severity !== severity) continue;
    ctx.emit({
      rule, severity, subject: framingFindingSubject(f), message: f.message.slice(0, 160),
      elementIds: [el.id, ...(wall ? [wall.id] : []), ...(f.openingId && elements[f.openingId] ? [f.openingId] : [])],
      at: { level: el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "", x_ft: mid.x / 304.8, y_ft: mid.y / 304.8, z_ft: 0 },
      fix: { tool: "bim_run_script", hint: "Read it with structural.masonryWallOf, then change it with structural.masonryWall" },
    });
  }
};
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => [...(masonryWallOf(model.elements, el)?.dependsOn ?? []), ...sameMarkSets(model.elements, el.id)];
const reads = ["wall", "opening", "component", "determination"] as const;

export const masonryWallInputsRule = (pack: string): RuleDef => ({
  id: MASONRY_WALL_INPUTS_RULE_ID, version: 1, pack, severity: "error",
  title: "Masonry that can't be laid, is off its support, or does not meet a check",
  scope: "element", kinds: ["component"], reads, dependencyIds,
  limits: "Only the units, bars and loads an engineer states. Strength covers concrete masonry to the recorded edition of TMS 402, by the method the design states.",
  run: run("error", MASONRY_WALL_INPUTS_RULE_ID),
});
export const masonryWallReviewRule = (pack: string): RuleDef => ({
  id: MASONRY_WALL_REVIEW_RULE_ID, version: 1, pack, severity: "warning",
  title: "Masonry to review: a missing lintel, one mark on two different lintels, a height or head off the coursing, a broken bond beam, bars nobody chose, a junction nobody decided, no declared support, a check not made, or a design accepted with something open or for other loads",
  scope: "element", kinds: ["component"], reads, dependencyIds,
  limits: "Movement joints, veneer ties and the strength of what is underneath are outside it.",
  run: run("warning", MASONRY_WALL_REVIEW_RULE_ID),
});
