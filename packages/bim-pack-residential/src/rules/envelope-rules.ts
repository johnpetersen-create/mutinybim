// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, wallBaseAtMm, type BimElement } from "@permitzip/bim-kernel";
import type { RuleContext } from "@permitzip/bim-pack/runtime";
import { isCladdingSystem, isHeadFlashingSpecified } from "../envelope";
import {
  liveOpeningWorldPoint,
  openingExceedsWallBounds,
  openingSpanOf,
  readBooleanValue,
  readNumberValue,
  readStringValue,
  retained,
  stands,
  wallLengthMm,
} from "../geometry";
import { ARCH_SHARED_PARAM, RESIDENTIAL_LINT, RESIDENTIAL_PACK_ID, RESIDENTIAL_PARAM } from "../ids";
import { type ScreeningRule, emitFinding } from "../shared";

function isCladOrExternalWall(ctx: RuleContext, wall: BimElement): boolean {
  const sys = readStringValue(ctx.model.elements, wall, RESIDENTIAL_PARAM.claddingSystem);
  const ext = readBooleanValue(ctx.model.elements, wall, ARCH_SHARED_PARAM.isExternal) === true;
  return isCladdingSystem(sys) || ext;
}

function exteriorOpening(ctx: RuleContext, el: BimElement) {
  if (el.kind !== "opening" || !stands(ctx.model.elements, el)) return;
  if (el.openingType !== "window" && el.openingType !== "door") return;
  const host = ctx.model.elements[el.hostId];
  if (host?.kind !== "wall" || !isCladOrExternalWall(ctx, host)) return;

  const elements = ctx.model.elements;
  const span = openingSpanOf(elements, el);
  const pt = liveOpeningWorldPoint(host, el);
  const name = el.mark ? `${el.openingType} ${el.mark}` : `${el.openingType} ${el.id}`;
  return { host, span, pt, name };
}

export const EXTERIOR_OPENING_BOUNDS_RULE: ScreeningRule = {
  id: RESIDENTIAL_LINT.exteriorOpeningBounds,
  version: 1,
  pack: RESIDENTIAL_PACK_ID,
  severity: "error",
  title: "Exterior opening on clad wall exceeds wall bounds",
  scope: "element",
  kinds: ["opening"],
  reads: ["wall", "level", "element_type"],
  run(ctx, el, screened) {
    const opening = exteriorOpening(ctx, el);
    if (!opening) return;
    screened?.();
    const { host, span, pt, name } = opening;
    const boundIssues = openingExceedsWallBounds(host, span, unitSystemOf(ctx.model));
    if (boundIssues.length > 0) {
      emitFinding(ctx, el, {
        rule: RESIDENTIAL_LINT.exteriorOpeningBounds,
        severity: "error",
        elementIds: [el.id, host.id],
        at: pt,
        aboveLevelMm: span.lo,
        message: `${name} on exterior wall ${host.id} ${boundIssues.join(" and ")}. Adjust the opening size, sill, or position inside the wall.`,
      });
    }
  },
};

export const EXTERIOR_OPENING_FLASHING_RULE: ScreeningRule = {
  id: RESIDENTIAL_LINT.exteriorOpeningFlashing,
  version: 2,
  pack: RESIDENTIAL_PACK_ID,
  severity: "warning",
  title: "Exterior opening on clad wall is missing head flashing",
  scope: "element",
  kinds: ["opening"],
  reads: ["wall", "level", "element_type"],
  run(ctx, el, screened) {
    const opening = exteriorOpening(ctx, el);
    if (!opening) return;
    screened?.();
    const { host, span, pt, name } = opening;
    if (!isHeadFlashingSpecified(ctx.model.elements, span.opening)) {
      emitFinding(ctx, el, {
        rule: RESIDENTIAL_LINT.exteriorOpeningFlashing,
        severity: "warning",
        elementIds: [el.id, host.id],
        at: pt,
        aboveLevelMm: span.hi,
        message: `${name} on clad wall ${host.id} has no head flashing / drip cap specified (${RESIDENTIAL_PARAM.headFlashingSpecified} or ${RESIDENTIAL_PARAM.headFlashingOverhangMm}).`,
      });
    }
  },
};

export const CLADDING_INCOMPLETE_RULE: ScreeningRule = {
  id: RESIDENTIAL_LINT.claddingIncomplete,
  version: 1,
  pack: RESIDENTIAL_PACK_ID,
  severity: "warning",
  title: "Exterior clad wall is missing required cladding layout dimensions",
  scope: "element",
  kinds: ["wall"],
  reads: ["level", "element_type"],
  run(ctx, el, screened) {
    if (el.kind !== "wall" || !retained(el)) return;
    const elements = ctx.model.elements;
    const sys = readStringValue(elements, el, RESIDENTIAL_PARAM.claddingSystem);
    const ext = readBooleanValue(elements, el, ARCH_SHARED_PARAM.isExternal) === true;
    if (!sys && !ext) return;
    screened?.();

    const midX = (el.start.x + el.end.x) / 2;
    const midY = (el.start.y + el.end.y) / 2;
    if (!isCladdingSystem(sys)) {
      emitFinding(ctx, el, {
        rule: RESIDENTIAL_LINT.claddingIncomplete,
        severity: "warning",
        elementIds: [el.id],
        at: { x: midX, y: midY },
        aboveLevelMm: wallBaseAtMm(el, wallLengthMm(el) / 2) + el.height / 2,
        message: `Exterior wall ${el.id} has no residential cladding system set (${RESIDENTIAL_PARAM.claddingSystem}: lap_siding, board_and_batten, or panel_siding).`,
      });
      return;
    }

    const positive = (key: string): boolean => {
      const v = readNumberValue(elements, el, key);
      return v !== undefined && v > 0;
    };
    const missing: string[] = [];
    if (sys === "lap_siding") {
      if (!positive(RESIDENTIAL_PARAM.claddingExposureMm)) missing.push(RESIDENTIAL_PARAM.claddingExposureMm);
      if (!positive(RESIDENTIAL_PARAM.claddingStockLengthMm)) missing.push(RESIDENTIAL_PARAM.claddingStockLengthMm);
    } else if (sys === "board_and_batten") {
      if (!positive(RESIDENTIAL_PARAM.claddingPanelWidthMm)) missing.push(RESIDENTIAL_PARAM.claddingPanelWidthMm);
      if (!positive(RESIDENTIAL_PARAM.claddingBattenSpacingMm)) missing.push(RESIDENTIAL_PARAM.claddingBattenSpacingMm);
      if (!positive(RESIDENTIAL_PARAM.claddingBattenWidthMm)) missing.push(RESIDENTIAL_PARAM.claddingBattenWidthMm);
      if (!positive(RESIDENTIAL_PARAM.claddingStockLengthMm)) missing.push(RESIDENTIAL_PARAM.claddingStockLengthMm);
    } else {
      if (!positive(RESIDENTIAL_PARAM.claddingPanelWidthMm)) missing.push(RESIDENTIAL_PARAM.claddingPanelWidthMm);
      if (!positive(RESIDENTIAL_PARAM.claddingPanelHeightMm)) missing.push(RESIDENTIAL_PARAM.claddingPanelHeightMm);
    }

    if (missing.length > 0) {
      emitFinding(ctx, el, {
        rule: RESIDENTIAL_LINT.claddingIncomplete,
        severity: "warning",
        elementIds: [el.id],
        at: { x: midX, y: midY },
        aboveLevelMm: wallBaseAtMm(el, wallLengthMm(el) / 2) + el.height / 2,
        message: `Exterior wall ${el.id} (${sys}) is missing positive dimensions: ${missing.join(", ")}.`,
      });
    }
  },
};

export const ENVELOPE_LINT_RULES: readonly ScreeningRule[] = [
  EXTERIOR_OPENING_BOUNDS_RULE,
  EXTERIOR_OPENING_FLASHING_RULE,
  CLADDING_INCOMPLETE_RULE,
];
