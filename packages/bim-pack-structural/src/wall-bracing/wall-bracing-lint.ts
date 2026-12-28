// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { wallBracingOf } from "./wall-bracing-from-model";
import { isWallBracing } from "./wall-bracing-settings";

export const WALL_BRACING_INPUTS_RULE_ID = "struct.wall_bracing_inputs";
export const WALL_BRACING_LENGTH_RULE_ID = "struct.wall_bracing_length";
const FT = 304.8;
/** What isn't met on the walls as drawn; every other error is something to state. */
const ON_THE_WALLS = new Set(["short", "no-panels", "panel-count", "end-distance", "end-panel", "panel-gap", "one-side", "offset", "spacing", "one-line", "panel-opening", "mixed-methods", "mixed-lines", "alternate-limit", "panel-overlap", "panel-details", "posts-drawn", "engineered-too", "method-sdc", "veneer-method", "cripple-foundation", "cripple-low", "cripple-story", "cripple-method", "cripple-length", "cripple-studs", "design-open", "design-walls"]);

const run = (rule: string, onWalls: boolean) => (ctx: RuleContext, el: BimElement): void => {
  if (!isWallBracing(el)) return;
  const { elements } = ctx.model;
  const level = el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "";
  const read = wallBracingOf(elements, el, unitSystemOf(ctx.model));
  for (const f of read?.findings ?? []) {
    if (f.severity === "info" || ON_THE_WALLS.has(f.code) !== onWalls) continue;
    const at = f.at ?? (el.kind === "component" && el.placement?.kind === "point" ? el.placement.position : { x: 0, y: 0 });
    ctx.emit({
      rule, severity: f.severity, elementIds: [...new Set(f.ids.filter((id) => elements[id]))], subject: `${f.line ?? "set"}:${f.code}:${f.severity}:${f.code === "panel-opening" || f.code.startsWith("alternate-") || f.code === "panel-overlap" || f.code === "panel-details" || f.code === "engineered-too" || f.code === "end-distance" || f.code === "end-panel" || f.code === "panel-gap" || f.code === "wall-missing" || f.code === "unreadable" ? f.message : ""}`,
      at: { level: read?.lines.find((l) => l.id === f.line)?.levelId ?? level, x_ft: at.x / FT, y_ft: at.y / FT, z_ft: 0 }, message: f.message.slice(0, 160),
      fix: { tool: "bim_run_script", hint: "Read it with structural.wallBracingOf; change the walls, or restate it with structural.wallBracing" },
    });
  }
};
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => wallBracingOf(model.elements, el)?.dependsOn ?? [];
const READS = ["wall", "opening", "component", "determination", "level"] as const;

export const wallBracingInputsRule = (pack: string): RuleDef => ({
  id: WALL_BRACING_INPUTS_RULE_ID, version: 1, pack, severity: "error", title: "Wall bracing that can't be worked out: no confirmed IRC 2021 Code of Record, a building R602.10 doesn't cover, or something not stated",
  scope: "element", kinds: ["component"], reads: READS, dependencyIds, limits: "IRC 2021 R602.10 only, for the lines a wall bracing set names. Table lengths are the engineer's reading and are not checked against the code.", run: run(WALL_BRACING_INPUTS_RULE_ID, false),
});
export const wallBracingLengthRule = (pack: string): RuleDef => ({
  id: WALL_BRACING_LENGTH_RULE_ID, version: 1, pack, severity: "error", title: "A braced wall line with too little bracing, or panels too far from its ends or from each other (IRC 2021 R602.10)",
  scope: "element", kinds: ["component"], reads: READS, dependencyIds, limits: "Every method of Table R602.10.4. How a panel is built is checked against its figure from the framing and what is stated. What the code's tables give (forces, header spans, stud counts) is as read by the engineer. Panel connections (R602.10.8) and supports (R602.10.9) are checked only where they are stated.", run: run(WALL_BRACING_LENGTH_RULE_ID, true),
});
