// SPDX-License-Identifier: Apache-2.0
import type { BimElement, ModelState } from "@permitzip/bim-kernel/types";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { unitSystemOf } from "@permitzip/bim-kernel";
import { wallFramingOf } from "./wall-framing-from-model";
import type { FramingFinding } from "./wall-framing-members";
import { isWallFraming } from "./wall-framing-settings";

/**
 * Wall framing checks: what a framing set could not frame, which inputs the
 * engineer has not stated, and saved framing that no longer matches its
 * wall. Two rules, so an accepted warning (a defaulted sill height) never
 * hides an error (no header size). Both read the framing through the same
 * function the 3D body, the script kit and the cut list use, so they cannot
 * disagree. Neither checks strength: framing is geometry from stated sizes.
 */

export const WALL_FRAMING_ERRORS_RULE_ID = "struct.wall_framing_inputs";
export const WALL_FRAMING_REVIEW_RULE_ID = "struct.wall_framing_review";

const FT = 304.8;

function runFor(severity: "error" | "warning", rule: string) {
  return (ctx: RuleContext, el: BimElement): void => {
    if (!isWallFraming(el)) return;
    const read = wallFramingOf(ctx.model.elements, el, unitSystemOf(ctx.model));
    if (!read) return;
    const wall = read.wallId ? ctx.model.elements[read.wallId] : undefined;
    const level = el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "";
    const mid = wall?.kind === "wall" ? { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 } : { x: 0, y: 0 };
    const at = { level, x_ft: mid.x / FT, y_ft: mid.y / FT, z_ft: 0 };
    for (const f of read.findings) {
      // An incomplete-framing warning is a review item; every error is an input error.
      if (f.severity !== severity) continue;
      ctx.emit({
        rule,
        severity,
        elementIds: [el.id, ...(read.wallId && wall ? [read.wallId] : []), ...(f.openingId && ctx.model.elements[f.openingId] ? [f.openingId] : [])],
        // The finding's code and what it is about (a wall end, a tee, an opening) tell apart findings with the same
        // elements: without it both ends of one wall, or two codes on one opening, share an id and one is lost.
        subject: framingFindingSubject(f),
        at,
        message: f.message.slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Change the framing with structural.frameWall, or fix the wall or opening it names" },
      });
    }
  };
}

/** A framing finding's stable discriminator: its code, then its wall end, tee or opening when it has one. */
export function framingFindingSubject(f: Pick<FramingFinding, "code" | "subject" | "openingId">): string {
  return [f.code, f.subject ?? (f.openingId ? `opening:${f.openingId}` : "")].filter(Boolean).join("/");
}

/** The elements a framing set is worked out from: a change to one rechecks it. */
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => wallFramingOf(model.elements, el)?.dependsOn ?? [];

export const wallFramingInputsRule = (pack: string): RuleDef => ({
  id: WALL_FRAMING_ERRORS_RULE_ID,
  version: 1,
  pack,
  severity: "error",
  title: "Wood wall framing that cannot be framed: a missing stud size, spacing, plate count, jack count, header size or bearing classification, an opening, stud pack, beam pocket, plate splice or backing that does not fit, a splice nearer another than its stated lap, or a wall that is missing or not straight",
  scope: "element",
  kinds: ["component"],
  dependencyIds,
  limits: "Geometry and stated inputs only. It does not size a header or a stud, and it does not check bearing, bracing, uplift or any code requirement.",
  run: runFor("error", WALL_FRAMING_ERRORS_RULE_ID),
});

export const wallFramingReviewRule = (pack: string): RuleDef => ({
  id: WALL_FRAMING_REVIEW_RULE_ID,
  version: 1,
  pack,
  severity: "warning",
  title: "Wood wall framing to review: a skipped opening, a corner or tee not framed, a defaulted sill height, an override for an opening that is gone, a header with no jacks to bear on, a top plate spliced over an opening or cut by a beam, or saved framing that no longer matches its wall",
  scope: "element",
  kinds: ["component"],
  dependencyIds,
  limits: "Geometry and stated inputs only; it states nothing about strength.",
  run: runFor("warning", WALL_FRAMING_REVIEW_RULE_ID),
});
