// SPDX-License-Identifier: Apache-2.0
import { slabCutKinds, lengthText, unitSystemOf, wallBaseAtMm } from "@permitzip/bim-kernel";
import { RESIDENTIAL_PACK_ID } from "../ids";
import { DECK_PARAM } from "../decks/parameters";
import { readBooleanValue, readNumberValue, retained, ringCenter, wallLengthMm } from "../geometry";
import { type ScreeningRule, emitFinding, MM2_PER_FT2 } from "../shared";
import {
  ROOF_FOUNDATION_LINT,
  ROOF_FOUNDATION_PARAM,
  ROOF_FOUNDATION_VERIFY_NOTICE,
} from "./parameters";
import {
  crawlspaceVentilation,
  isFoundationWall,
  IRC_MAX_SILL_ANCHOR_END_OFFSET_MM,
  IRC_MAX_SILL_ANCHOR_SPACING_MM,
  readFoundationSpaceKind,
  slabNetAreaMm2,
} from "./takeoff";

export const CRAWLSPACE_VENTILATION_RULE: ScreeningRule = {
  id: ROOF_FOUNDATION_LINT.crawlspaceVentilation,
  version: 1,
  pack: RESIDENTIAL_PACK_ID,
  severity: "error",
  title: "Crawlspace under-floor ventilation below IRC R408.1 / R408.2 requirement",
  scope: "element",
  kinds: ["slab"],
  get reads() { return ["slab", "element_type", "component", "level", ...slabCutKinds()] as NonNullable<ScreeningRule["reads"]>; },
  run(ctx, el, screened) {
    if (el.kind !== "slab" || !retained(el)) return;
    const elements = ctx.model.elements;
    if (readBooleanValue(elements, el, DECK_PARAM.isWoodDeck) || readFoundationSpaceKind(elements, el) !== "crawlspace") return;

    const areaFt2 = slabNetAreaMm2(elements, el) / MM2_PER_FT2;
    if (areaFt2 <= 0) return;
    screened?.();

    const center = ringCenter(el.outline);
    const result = crawlspaceVentilation(elements, el, areaFt2);
    const { installedVentCount: installedCount, ventNetFreeAreaIn2: ventNfaIn2 } = result;

    if (installedCount === null) {
      emitFinding(ctx, el, {
        rule: ROOF_FOUNDATION_LINT.crawlspaceVentilation,
        subject: "unstated-vent-count",
        severity: "warning",
        elementIds: [el.id],
        at: center,
        message: `Crawlspace ${el.id} (${areaFt2.toFixed(0)} ft²) does not state ${ROOF_FOUNDATION_PARAM.crawlVentCountInstalled}. Under ${result.codeSection} (${result.governingRatio}), ${result.requiredNfaIn2.toFixed(1)} in² (${result.minVentCount} vents at ${ventNfaIn2} in² each) is required. ${ROOF_FOUNDATION_VERIFY_NOTICE}`,
      });
      return;
    }

    if (result.status === "pass") return;

    const reasons: string[] = [];
    if (result.areaMet === false && result.installedNfaIn2 !== null) {
      reasons.push(
        `installed net free area ${result.installedNfaIn2.toFixed(1)} in² < required ${result.requiredNfaIn2.toFixed(1)} in² (${result.governingRatio})`,
      );
    }
    if (result.crossVentilationMet === false) {
      reasons.push(`only ${installedCount} vent installed (minimum 2 vents required for cross-ventilation)`);
    }

    emitFinding(ctx, el, {
      rule: ROOF_FOUNDATION_LINT.crawlspaceVentilation,
      severity: "error",
      elementIds: [el.id],
      at: center,
      message: `Crawlspace ${el.id} (${areaFt2.toFixed(0)} ft²) fails ${result.codeSection} screening: ${reasons.join("; ")}. ${ROOF_FOUNDATION_VERIFY_NOTICE}`,
    });
  },
};

export const SILL_ANCHOR_SPACING_RULE: ScreeningRule = {
  id: ROOF_FOUNDATION_LINT.sillAnchorSpacing,
  version: 2,
  pack: RESIDENTIAL_PACK_ID,
  severity: "error",
  title: "Foundation sill anchor bolt spacing or end offset exceeds IRC R403.1.6 screening limit",
  scope: "element",
  kinds: ["wall"],
  reads: ["element_type", "level"],
  run(ctx, el, screened) {
    if (el.kind !== "wall" || !retained(el)) return;
    const elements = ctx.model.elements;
    const spacingMm = readNumberValue(elements, el, ROOF_FOUNDATION_PARAM.sillAnchorSpacingMm);
    const endOffsetMm = readNumberValue(elements, el, ROOF_FOUNDATION_PARAM.sillAnchorEndOffsetMm);
    if (!isFoundationWall(elements, el)) return;
    screened?.();
    const missing = [];
    if (spacingMm === undefined || spacingMm <= 0) missing.push("anchor spacing");
    if (endOffsetMm === undefined || endOffsetMm <= 0) missing.push("end offset");

    const units = unitSystemOf(ctx.model);
    const issues: string[] = [];
    if (spacingMm !== undefined && spacingMm > IRC_MAX_SILL_ANCHOR_SPACING_MM + 1e-3) {
      issues.push(
        `sill anchor spacing ${lengthText(spacingMm, units)} exceeds maximum ${lengthText(IRC_MAX_SILL_ANCHOR_SPACING_MM, units)} o.c.`,
      );
    }
    if (endOffsetMm !== undefined && endOffsetMm > IRC_MAX_SILL_ANCHOR_END_OFFSET_MM + 1e-3) {
      issues.push(
        `sill anchor end offset ${lengthText(endOffsetMm, units)} exceeds maximum ${lengthText(IRC_MAX_SILL_ANCHOR_END_OFFSET_MM, units)} from ends/corners`,
      );
    }
    const exceeded = issues.length > 0;
    if (missing.length) issues.push(`${missing.join(" and ")} not checked. Enter dimensions or verify an alternative anchorage`);
    if (!issues.length) return;

    emitFinding(ctx, el, {
      rule: ROOF_FOUNDATION_LINT.sillAnchorSpacing,
      severity: exceeded ? "error" : "warning",
      elementIds: [el.id],
      at: { x: (el.start.x + el.end.x) / 2, y: (el.start.y + el.end.y) / 2 },
      aboveLevelMm: wallBaseAtMm(el, wallLengthMm(el) / 2) + el.height,
      message: `Foundation wall ${el.id} IRC R403.1.6 screening: ${issues.join("; ")}. ${ROOF_FOUNDATION_VERIFY_NOTICE}`,
    });
  },
};

export const ROOF_FOUNDATION_RULES: readonly ScreeningRule[] = [
  CRAWLSPACE_VENTILATION_RULE,
  SILL_ANCHOR_SPACING_RULE,
];
