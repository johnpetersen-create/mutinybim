// SPDX-License-Identifier: Apache-2.0
import type { BimElement, ModelState } from "@permitzip/bim-kernel/types";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { unitSystemOf } from "@permitzip/bim-kernel";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { gravityTransferOf } from "../gravity-transfer/transfer-from-model";
import { isGravityTransfer } from "../gravity-transfer/transfer-settings";
import { copiedValuesIn, memberValuesIssue } from "../wood-products/member-catalog";
import { woodDesignDependencies, woodDesignState, woodDesignRecords } from "./design-record";

/**
 * `struct.wood_design_review`: stored wood designs to look at again. A
 * design whose framing changed since it was run (stale), a header design no
 * size passed, a stud design over a limit, and a header design whose
 * selected size the framing does not use. Warnings: the design is the
 * engineer's to accept, and this rule never marks anything as passing.
 */

export const WOOD_DESIGN_REVIEW_RULE_ID = "struct.wood_design_review";
const FT = 304.8;

function run(ctx: RuleContext, el: BimElement): void {
  const floor = isFloorFraming(el) || isRoofFraming(el) || isGravityTransfer(el);
  if (!isWallFraming(el) && !floor) return;
  const records = woodDesignRecords(ctx.model.elements, el.id);
  if (records.length === 0) return;
  const units = unitSystemOf(ctx.model);
  const read = floor ? null : wallFramingOf(ctx.model.elements, el, units);
  const wall = read?.wallId ? ctx.model.elements[read.wallId] : undefined;
  const level = el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "";
  const pos = el.kind === "component" && el.placement?.kind === "point" ? el.placement.position : { x: 0, y: 0 };
  const mid = wall?.kind === "wall" ? { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 } : pos;
  const at = { level, x_ft: mid.x / FT, y_ft: mid.y / FT, z_ft: 0 };
  for (const r of records) {
    const state = woodDesignState(ctx.model.elements, r, units);
    const opening = r.openingId ? ctx.model.elements[r.openingId] : undefined;
    const mark = opening && "mark" in opening && typeof opening.mark === "string" && opening.mark ? opening.mark : r.openingId ?? "";
    const what = r.member === "header" ? `The ${mark} header design` : r.member === "floor_member" || r.member === "roof_member" || r.member === "path_member" || r.member === "sloped_member" ? `The ${r.memberKey ?? "member"} design` : "The stud design";
    const keyed = r.member === "floor_member" || r.member === "roof_member" || r.member === "path_member" || r.member === "sloped_member";
    // A floor or roof set holds many member designs: each finding names its own design record.
    const ids = [el.id, ...(r.openingId && ctx.model.elements[r.openingId] ? [r.openingId] : []), ...(keyed && ctx.model.elements[r.id] ? [r.id] : [])];
    // A design that fails is an error; one that no longer matches the framing, or is not applied, is a warning.
    // One record can be stale and fail at once: the subject names the record and the condition, so each is its own finding.
    const emit = (condition: string, severity: "error" | "warning", message: string, hint: string) => ctx.emit({ rule: WOOD_DESIGN_REVIEW_RULE_ID, severity, elementIds: ids, subject: `${r.id}:${condition}`, at, message: message.slice(0, 160), fix: { tool: "bim_run_script", hint } });
    if (state.stale) emit("stale", "warning", `${what} is stale: ${state.reasons.join(" ")}`, r.member === "path_member" ? "Design again with structural.designPathMember and save it" : r.member === "floor_member" ? "Design again with structural.designFloorMember and save it" : r.member === "roof_member" ? "Design again with structural.designRoofMember and save it" : r.member === "sloped_member" ? "Design again with structural.designSlopedMember and save it" : "Design again with structural.designWallHeader or structural.designWallStud and save it");
    // Its values still are the record's, but the record is open to question. What makes the design stale is said above.
    for (const { set } of copiedValuesIn(r.input)) {
      const issue = memberValuesIssue(ctx.model.elements, set);
      if (issue && !issue.stale) emit(issue.code, "warning", `${what}: ${issue.message}`, "Read the document again, then rewrite the catalog with structural.woodProductCatalog");
    }
    if (r.status === "none_passes") emit("none_passes", "error", `${what}: no candidate size passes. The framing keeps its own header size, which is not designed.`, "Allow deeper or more plies, or other design values, and design again");
    if (r.status === "incomplete") emit("incomplete", "warning", `${what} is not finished: ${r.rows.find((x) => x.outcome === "open")?.reason ?? "something is left open"}`, "State what it asks for and design again");
    if (r.status === "fails") emit("fails", "error", `${what}: ${r.selected ?? "the member"} is over a limit (${r.governing ?? "a check"} ${r.maxUtilisation ?? ""}).`, keyed ? "Change the member size, spacing or loads and design again" : "Change the stud size, spacing or loads and design again");
    if (!state.stale && r.member === "header" && r.status === "selected" && state.applied === false) emit("not_applied", "warning", `${what} selected ${r.framingSize ?? r.selected ?? ""}, but the framing uses ${state.currentSize ?? "no header"}.`, "Apply it with structural.applyHeaderDesign, or design again for the size the framing uses");
  }
}

/** The framing's own inputs, its design records and the NDS Code of Record they ran under: a change to any rechecks it. */
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] =>
  // The rule's kind is "component": most components are not framing sets, and have no designs to look up.
  isGravityTransfer(el) ? (woodDesignRecords(model.elements, el.id).length ? [...(gravityTransferOf(model.elements, el)?.dependsOn ?? []), ...woodDesignDependencies(model, el.id)] : woodDesignDependencies(model, el.id))
  : isWallFraming(el) || isFloorFraming(el) || isRoofFraming(el)
    ? [...(wallFramingOf(model.elements, el)?.dependsOn ?? floorFramingOf(model.elements, el)?.dependsOn ?? roofFramingOf(model.elements, el)?.dependsOn ?? []), ...woodDesignDependencies(model, el.id)]
    : [];

export const woodDesignReviewRule = (pack: string): RuleDef => ({
  id: WOOD_DESIGN_REVIEW_RULE_ID,
  version: 1,
  pack,
  severity: "warning",
  title: "Stored wood header, stud, floor or roof member designs to review: stale since the framing, the NDS Code of Record or the design values' catalog record changed, values never compared with their document or from a superseded one, no header size passing, a stud over a limit, or a selected header size the framing does not use",
  scope: "element",
  kinds: ["component"],
  dependencyIds,
  limits: "Reads the stored designs and the framing only. It runs no check of its own and never marks a design as passing.",
  run,
});
