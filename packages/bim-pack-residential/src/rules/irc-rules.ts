// SPDX-License-Identifier: Apache-2.0
import { lengthText, openingBottomOffsetMm, unitSystemOf, type Opening } from "@permitzip/bim-kernel";
import { qty, to } from "@permitzip/bim-units";
import {
  liveOpeningWorldPoint,
  nearestDoorDistanceMm,
  readStringValue,
  openingsServingRoom,
  readBooleanValue,
  readNumberValue,
  retained,
  ringCenter,
  roomAreaFt2,
  roomsForOpening,
  stands,
  type Elements,
} from "../geometry";
import { ARCH_SHARED_PARAM, RESIDENTIAL_LINT, RESIDENTIAL_PACK_ID, RESIDENTIAL_PARAM } from "../ids";
import { resolveResidentialThresholds } from "../provisions/thresholds";
import { type ScreeningRule, emitFinding, isBathroom, isSleepingRoom, MM2_PER_FT2 } from "../shared";

const inches = (mm: number): number => to(qty("length", mm, "mm"), "in");

function isGlazedOpening(elements: Elements, op: Opening): boolean {
  if (op.openingType === "window") return true;
  if (op.openingType !== "door") return false;
  if (readBooleanValue(elements, op, ARCH_SHARED_PARAM.glazedLeaf) === true) return true;
  const frac = readNumberValue(elements, op, ARCH_SHARED_PARAM.glazingAreaFraction);
  return frac !== undefined && frac > 0;
}

function isSafetyGlazed(elements: Elements, op: Opening): boolean {
  return (
    readBooleanValue(elements, op, ARCH_SHARED_PARAM.glazingTempered) === true ||
    readBooleanValue(elements, op, ARCH_SHARED_PARAM.glazingLaminated) === true ||
    readBooleanValue(elements, op, RESIDENTIAL_PARAM.safetyGlazingLabeled) === true
  );
}

export const EGRESS_WINDOW_RULE: ScreeningRule = {
  id: RESIDENTIAL_LINT.egressWindow,
  version: 3,
  pack: RESIDENTIAL_PACK_ID,
  severity: "error",
  title: "Sleeping room lacks a verified emergency escape and rescue opening (IRC R310.2 screening)",
  scope: "element",
  kinds: ["room"],
  reads: ["wall", "opening", "level", "determination", "element_type"],
  run(ctx, el, screened) {
    if (el.kind !== "room" || !retained(el)) return;
    const elements = ctx.model.elements;
    if (!isSleepingRoom(elements, el)) return;
    screened?.();

    const thresholds = resolveResidentialThresholds(ctx.model);
    const { egress } = thresholds;
    const center = ringCenter(el.outline);
    const associated = openingsServingRoom(elements, el);
    const designated = associated.filter((op) => readBooleanValue(elements, op, RESIDENTIAL_PARAM.isEgressOpening) === true);
    const candidates = designated.length > 0 ? designated : associated.filter((op) => op.openingType === "window");

    if (candidates.length === 0) {
      emitFinding(ctx, el, {
        rule: RESIDENTIAL_LINT.egressWindow,
        severity: "error",
        elementIds: [el.id],
        at: center,
        message: `${el.name || el.id} is a sleeping room with no emergency escape and rescue opening (IRC R310.2, ${thresholds.provisionLabel}). ${thresholds.notice}`,
      });
      return;
    }

    const failures: string[] = [];
    const incomplete: string[] = [];
    for (const op of candidates) {
      const reasons: string[] = [];
      const missing: string[] = [];
      const atGrade = readBooleanValue(elements, op, RESIDENTIAL_PARAM.atGradeFloor) === true;
      const minArea = atGrade ? egress.minAreaGradeFt2 : egress.minAreaFt2;
      const explicitArea = readNumberValue(elements, op, RESIDENTIAL_PARAM.netClearAreaFt2);
      const explicitW = readNumberValue(elements, op, RESIDENTIAL_PARAM.netClearWidthMm);
      const explicitH = readNumberValue(elements, op, RESIDENTIAL_PARAM.netClearHeightMm);
      const sillIn = inches(openingBottomOffsetMm(op, elements));
      const units = unitSystemOf(ctx.model);

      if (explicitArea === undefined) missing.push(RESIDENTIAL_PARAM.netClearAreaFt2);
      else if (explicitArea + 1e-6 < minArea) reasons.push(`clear area ${explicitArea.toFixed(2)} ft² < ${minArea.toFixed(1)} ft²`);

      if (explicitW === undefined) missing.push(RESIDENTIAL_PARAM.netClearWidthMm);
      else if (inches(explicitW) + 1e-6 < egress.minWidthIn) reasons.push(`clear width ${lengthText(explicitW, units)} < ${lengthText(egress.minWidthIn * 25.4, units)}`);

      if (explicitH === undefined) missing.push(RESIDENTIAL_PARAM.netClearHeightMm);
      else if (inches(explicitH) + 1e-6 < egress.minHeightIn) reasons.push(`clear height ${lengthText(explicitH, units)} < ${lengthText(egress.minHeightIn * 25.4, units)}`);

      if (explicitArea !== undefined && explicitW !== undefined && explicitH !== undefined) {
        // The clear dimensions bound the usable area even when the opening is not rectangular.
        const maximumArea = explicitW * explicitH / MM2_PER_FT2;
        if (explicitArea > maximumArea + 1e-6) {
          reasons.push(`clear area ${explicitArea.toFixed(2)} ft² exceeds the ${maximumArea.toFixed(2)} ft² maximum within the clear width and height`);
        }
      }

      if (sillIn - 1e-6 > egress.maxSillIn) reasons.push(`sill height ${sillIn.toFixed(1)} in. > ${egress.maxSillIn} in.`);

      if (reasons.length === 0 && missing.length === 0) return;
      if (reasons.length > 0) failures.push(`${op.mark || op.id}: ${reasons.join(", ")}`);
      if (missing.length > 0) incomplete.push(`${op.mark || op.id}: state ${missing.join(", ")}`);
    }

    if (failures.length > 0 && incomplete.length === 0) {
      emitFinding(ctx, el, {
        rule: RESIDENTIAL_LINT.egressWindow,
        severity: "error",
        elementIds: [el.id, ...candidates.map((c) => c.id)],
        at: center,
        message: `${el.name || el.id} has no passing emergency escape opening under ${thresholds.provisionLabel} (IRC R310.2): ${failures.join("; ")}. ${thresholds.notice}`,
      });
      return;
    }

    const parts = [
      ...(failures.length > 0 ? [`known shortfalls (${failures.join("; ")})`] : []),
      ...(incomplete.length > 0 ? [`net clear opening not stated (${incomplete.join("; ")})`] : []),
    ];
    emitFinding(ctx, el, {
      rule: RESIDENTIAL_LINT.egressWindow,
      severity: failures.length > 0 ? "error" : "warning",
      ...(failures.length ? {} : { subject: "unstated-clear-opening" }),
      elementIds: [el.id, ...candidates.map((c) => c.id)],
      at: center,
      message: `${el.name || el.id} cannot confirm emergency escape compliance under ${thresholds.provisionLabel} (IRC R310.2): ${parts.join("; ")}. ${thresholds.notice}`,
    });
  },
};

export const SAFETY_GLAZING_RULE: ScreeningRule = {
  id: RESIDENTIAL_LINT.safetyGlazing,
  version: 4,
  pack: RESIDENTIAL_PACK_ID,
  severity: "error",
  title: "Glazing in hazardous residential location lacks safety glazing (IRC R308.4 screening)",
  scope: "element",
  kinds: ["opening"],
  reads: ["wall", "room", "opening", "level", "determination", "element_type"],
  run(ctx, el, screened) {
    const elements = ctx.model.elements;
    if (el.kind !== "opening" || !stands(elements, el)) return;
    if (!isGlazedOpening(elements, el)) return;
    screened?.();
    if (isSafetyGlazed(elements, el)) return;

    const thresholds = resolveResidentialThresholds(ctx.model);
    const { safetyGlazing } = thresholds;
    const units = unitSystemOf(ctx.model);
    // Limits are above the floor, and a wall can start above or below it.
    const sillMm = openingBottomOffsetMm(el, elements);
    const sillIn = inches(sillMm);
    const headIn = inches(sillMm + Math.max(0, el.height));
    const frac = readNumberValue(elements, el, ARCH_SHARED_PARAM.glazingAreaFraction) ?? 1;
    const paneAreaFt2 = (Math.max(0, el.width) * Math.max(0, el.height) * Math.max(0, Math.min(1, frac))) / MM2_PER_FT2;

    const triggers: string[] = [];
    if (el.openingType === "door") {
      triggers.push("glazing in a door (R308.4.1)");
    } else {
      const doorDistMm = nearestDoorDistanceMm(elements, el);
      if (doorDistMm !== null && doorDistMm < safetyGlazing.doorArcIn * 25.4 - 1e-6 && sillIn < safetyGlazing.wetHeightIn - 1e-6) {
        triggers.push(`within ${safetyGlazing.doorArcIn} in. of a door (${lengthText(doorDistMm, units)}, R308.4.2)`);
      }
      if (
        paneAreaFt2 > safetyGlazing.largeAreaFt2 + 1e-6 &&
        sillIn < safetyGlazing.lowEdgeIn - 1e-6 &&
        headIn > safetyGlazing.topEdgeIn - 1e-6
      ) {
        triggers.push(`large low pane (${paneAreaFt2.toFixed(1)} ft² > ${safetyGlazing.largeAreaFt2} ft², sill ${sillIn.toFixed(1)} in. < ${safetyGlazing.lowEdgeIn} in., R308.4.3)`);
      }
    }

    const nearWet =
      readBooleanValue(elements, el, RESIDENTIAL_PARAM.nearWetSurface) === true ||
      roomsForOpening(elements, el).some((room) => isBathroom(elements, room));
    const wetBottomMm = readNumberValue(elements, el, RESIDENTIAL_PARAM.wetBottomHeightMm) ?? sillMm;
    if (nearWet && inches(wetBottomMm) < safetyGlazing.wetHeightIn - 1e-6) {
      triggers.push(`wet-zone glazing below ${safetyGlazing.wetHeightIn} in. (${lengthText(wetBottomMm, units)}, R308.4.5)`);
    }

    // A wall sill is measured from its own level, which need not be the
    // walking plane along a stair or ramp. Require the local measurements.
    const approach = readStringValue(elements, el, RESIDENTIAL_PARAM.glazingApproach);
    let review = "";
    if (approach) {
      const height = readNumberValue(elements, el, RESIDENTIAL_PARAM.glazingApproachHeightMm);
      const offset = readNumberValue(elements, el, RESIDENTIAL_PARAM.glazingApproachDistanceMm);
      const { heightIn, offsetIn, arcIn } = thresholds.stairGlass;
      const bottom = approach === "bottom_landing_arc";
      const cite = bottom ? "R308.4.7" : "R308.4.6";
      if (height === undefined || offset === undefined || offset < 0) {
        review = `${cite} not checked. Enter glass height above the walking surface and horizontal distance.`;
      } else if (inches(height) < heightIn - 1e-6 && (bottom ? inches(offset) <= arcIn + 1e-6 : inches(offset) < offsetIn - 1e-6)) {
        review = `Review safety glazing by the ${approach.replaceAll("_", " ")} (${cite}). Verify any protective ${bottom ? "guard and glass clearance" : "rail"} exception.`;
      }
    }
    if (triggers.length === 0 && !review) return;
    const host = elements[el.hostId];
    const pt = host?.kind === "wall" ? liveOpeningWorldPoint(host, el) : el.position;
    const name = el.mark ? `${el.openingType} ${el.mark}` : `${el.openingType} ${el.id}`;
    emitFinding(ctx, el, {
      rule: RESIDENTIAL_LINT.safetyGlazing,
      severity: triggers.length ? "error" : "warning",
      elementIds: [el.id, ...(host ? [host.id] : [])],
      at: pt,
      aboveLevelMm: sillMm,
      message: !triggers.length ? `${name}: ${review}` : `${name} lacks safety glazing (${ARCH_SHARED_PARAM.glazingTempered}, ${ARCH_SHARED_PARAM.glazingLaminated}, or ${RESIDENTIAL_PARAM.safetyGlazingLabeled}) for ${triggers.join("; ")} under ${thresholds.provisionLabel}. ${review} ${thresholds.notice}`,
    });
  },
};

export const HABITABLE_GLAZING_RULE: ScreeningRule = {
  id: RESIDENTIAL_LINT.habitableGlazing,
  version: 3,
  pack: RESIDENTIAL_PACK_ID,
  severity: "warning",
  title: "Habitable room below natural light or ventilation ratio, or missing opening fractions (IRC R303.1 screening)",
  scope: "element",
  kinds: ["room"],
  reads: ["wall", "opening", "level", "determination", "element_type"],
  run(ctx, el, screened) {
    if (el.kind !== "room" || !retained(el)) return;
    const elements = ctx.model.elements;
    const explicitHab = readBooleanValue(elements, el, RESIDENTIAL_PARAM.isHabitable);
    const habitable = explicitHab ?? isSleepingRoom(elements, el);
    if (!habitable) return;

    const floorAreaFt2 = roomAreaFt2(el);
    if (floorAreaFt2 <= 0) return;
    screened?.();

    const thresholds = resolveResidentialThresholds(ctx.model);
    const { habitable: limits } = thresholds;
    const mechVent = readBooleanValue(elements, el, RESIDENTIAL_PARAM.hasMechanicalVentilation) === true;
    const ops = openingsServingRoom(elements, el);

    let lightAreaFt2 = 0;
    let ventAreaFt2 = 0;
    const unstatedLight: string[] = [];
    const unstatedVent: string[] = [];
    for (const op of ops) {
      if (!isGlazedOpening(elements, op)) continue;
      const openingFt2 = (Math.max(0, op.width) * Math.max(0, op.height)) / MM2_PER_FT2;
      const glassFrac = readNumberValue(elements, op, ARCH_SHARED_PARAM.glazingAreaFraction);
      const ventFrac = readNumberValue(elements, op, RESIDENTIAL_PARAM.operableVentFraction);
      if (glassFrac === undefined) {
        unstatedLight.push(op.mark || op.id);
      } else {
        lightAreaFt2 += openingFt2 * Math.max(0, Math.min(1, glassFrac));
      }
      if (!mechVent && op.openingType === "window") {
        if (ventFrac === undefined) {
          unstatedVent.push(op.mark || op.id);
        } else {
          ventAreaFt2 += openingFt2 * Math.max(0, Math.min(1, ventFrac));
        }
      } else if (!mechVent && ventFrac !== undefined) {
        ventAreaFt2 += openingFt2 * Math.max(0, Math.min(1, ventFrac));
      }
    }

    const reqLightFt2 = (floorAreaFt2 * limits.minLightPct) / 100;
    const reqVentFt2 = (floorAreaFt2 * limits.minVentPct) / 100;
    const issues: string[] = [];
    if (unstatedLight.length > 0) {
      issues.push(`state ${ARCH_SHARED_PARAM.glazingAreaFraction} on ${unstatedLight.join(", ")}`);
    }
    if (!mechVent && unstatedVent.length > 0) {
      issues.push(`state ${RESIDENTIAL_PARAM.operableVentFraction} on ${unstatedVent.join(", ")}`);
    }
    if (lightAreaFt2 + 1e-6 < reqLightFt2 && unstatedLight.length === 0) {
      issues.push(`natural light ${((lightAreaFt2 / floorAreaFt2) * 100).toFixed(1)}% (${lightAreaFt2.toFixed(1)} ft² < ${reqLightFt2.toFixed(1)} ft², min ${limits.minLightPct}%)`);
    }
    if (!mechVent && ventAreaFt2 + 1e-6 < reqVentFt2 && unstatedVent.length === 0) {
      issues.push(`natural ventilation ${((ventAreaFt2 / floorAreaFt2) * 100).toFixed(1)}% (${ventAreaFt2.toFixed(1)} ft² < ${reqVentFt2.toFixed(1)} ft², min ${limits.minVentPct}%)`);
    }
    if (issues.length === 0) return;

    const center = ringCenter(el.outline);
    emitFinding(ctx, el, {
      rule: RESIDENTIAL_LINT.habitableGlazing,
      severity: "warning",
      elementIds: [el.id, ...ops.map((o) => o.id)],
      at: center,
      message: `${el.name || el.id} (${floorAreaFt2.toFixed(0)} ft²) cannot confirm IRC R303.1 screening under ${thresholds.provisionLabel}: ${issues.join("; ")}. ${thresholds.notice}`,
    });
  },
};

export const IRC_LINT_RULES: readonly ScreeningRule[] = [
  EGRESS_WINDOW_RULE,
  SAFETY_GLAZING_RULE,
  HABITABLE_GLAZING_RULE,
];
