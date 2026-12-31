// SPDX-License-Identifier: Apache-2.0
import { elementLevel, fineLengthText, hostedIds, slabCutKinds, unitSystemOf, type BimElement, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import { clip, feet, type RuleDef, type RuleParamDef, type VerificationCoverageItem } from "@permitzip/bim-lint";
import { asStair, stairGeometry, STAIR_KIND, type StairRecord } from "./kinds";
import { checkStairEnd, type StairEnd, type StairEndResult } from "./stair-arrival";

export const STAIR_ARRIVAL_RULE = "architecture.stair_arrival";

const STAIR_ARRIVAL_PARAMS = {
  require_both_ends: {
    type: "boolean",
    default: false,
    description: "Require every native stair to bind both its lower entry and upper exit walking surfaces (unless explicitly exempt).",
  },
  min_usable_width_in: {
    type: "number",
    default: 0,
    unit: "in",
    min: 0,
    max: 240,
    description: "Minimum continuous usable contact width across the stair entry or exit edge (0 requires the full flight width).",
  },
} as const satisfies Readonly<Record<string, RuleParamDef>>;

function formatLength(value: number, units: UnitSystem): string {
  const text = fineLengthText(value, units);
  return value > 0 && text === fineLengthText(0, units) ? (units === "metric" ? "<0.1 mm" : '<0.001"') : text;
}

function endMessage(result: StairEndResult, units: UnitSystem): string {
  const isEntry = result.end === "entry";
  const prefix = isEntry ? "Stair entry" : "Stair arrival";
  if (result.status === "unknown") return `${prefix} not checked. ${result.reason ?? "Missing required inputs."}`;
  if (result.cause === "missing") {
    return isEntry
      ? "This stair's lower entry slab is missing. Choose another slab or clear the entry binding."
      : "This stair's upper slab is missing. Choose another slab or clear the arrival binding.";
  }
  const length = (value: number) => formatLength(value, units);
  const tolerance = `Tolerance ${length(result.toleranceMm)}.`;
  if (result.cause === "gap" || result.cause === "usable_width") {
    const edgeWord = isEntry ? "Stair entry" : "Stair exit";
    const gap = result.gapMm === undefined ? "No slab ahead at the marker" : `${length(result.gapMm)} gap at the marker`;
    if (result.cause === "usable_width" && result.usableWidthMm !== undefined && result.requiredWidthMm !== undefined
        && result.flightWidthMm !== undefined && result.requiredWidthMm < result.flightWidthMm - 1e-6) {
      return `${edgeWord} usable contact width is ${length(result.usableWidthMm)} (min ${length(result.requiredWidthMm)}). ${gap}. ${tolerance}`;
    }
    return `${edgeWord} lacks slab contact across ${length(result.uncoveredWidthMm ?? 0)}. ${gap}. ${tolerance}`;
  }
  const { slabTopMm, expectedElevationMm } = result;
  if (slabTopMm === undefined || expectedElevationMm === undefined) {
    throw new Error("The stair continuity result has no slab top or expected elevation.");
  }
  const difference = slabTopMm - expectedElevationMm;
  const target = isEntry ? "intended stair base" : "intended stair arrival";
  return `Slab top is ${length(Math.abs(difference))} ${difference > 0 ? "above" : "below"} the ${target} at ${length(expectedElevationMm)}. ${tolerance}`;
}

function typeId(el: BimElement | undefined) {
  return el && "typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined;
}

function endInputs({ elements }: ModelState, el: BimElement, stair: StairRecord, end?: StairEnd, includeLevelsWhenUnbound = false): string[] {
  const slabIds = end === "entry"
    ? (stair.entrySlabId ? [stair.entrySlabId] : [])
    : end === "exit"
      ? (stair.arrivalSlabId ? [stair.arrivalSlabId] : [])
      : [stair.entrySlabId, stair.arrivalSlabId].filter((id): id is string => !!id);
  if (!slabIds.length && !includeLevelsWhenUnbound) return [];
  const topId = stair.topLevelId ?? stairGeometry(stair, elements)?.topLevelId;
  const cuts = slabCutKinds();
  const ids: (string | undefined)[] = [stair.levelId, topId, typeId(el)];
  for (const slabId of slabIds) {
    const slab = elements[slabId];
    const slabLevel = slab && elementLevel(elements, slab);
    ids.push(slabId, slabLevel?.id, typeId(slab));
    if (slab && cuts.length) {
      for (const child of hostedIds(elements, slab.id)) {
        if (cuts.includes(elements[child]?.kind ?? "")) ids.push(child);
      }
    }
  }
  return [...new Set(ids.filter((id): id is string => !!id))];
}

function arrivalInputs(model: ModelState, el: BimElement): string[] {
  const stair = asStair(el);
  return stair ? endInputs(model, el, stair) : [];
}

function readParams(params: Readonly<Record<string, unknown>>) {
  const requireBothEnds = params.require_both_ends === true;
  const rawMinIn = typeof params.min_usable_width_in === "number" && Number.isFinite(params.min_usable_width_in) && params.min_usable_width_in > 0
    ? params.min_usable_width_in
    : undefined;
  return { requireBothEnds, minUsableWidthMm: rawMinIn !== undefined ? rawMinIn * 25.4 : undefined };
}

function coverageItemFor(model: ModelState, el: BimElement, stair: StairRecord, result: StairEndResult): VerificationCoverageItem {
  const measured: Record<string, number | string | boolean> = {};
  if (result.gapMm !== undefined) measured.gapMm = result.gapMm;
  if (result.usableWidthMm !== undefined) measured.usableWidthMm = result.usableWidthMm;
  if (result.uncoveredWidthMm !== undefined) measured.uncoveredWidthMm = result.uncoveredWidthMm;
  if (result.slabTopMm !== undefined) measured.slabTopMm = result.slabTopMm;
  if (result.elevationDeltaMm !== undefined) measured.elevationDeltaMm = result.elevationDeltaMm;

  const requirement: Record<string, number | string | boolean> = {};
  if (result.requiredWidthMm !== undefined) requirement.minUsableWidthMm = result.requiredWidthMm;
  if (result.expectedElevationMm !== undefined) requirement.expectedElevationMm = result.expectedElevationMm;

  const dependencyIds = endInputs(model, el, stair, result.end, true);
  return {
    rule: STAIR_ARRIVAL_RULE,
    elementId: stair.id,
    ...(result.slabId ? { targetId: result.slabId } : {}),
    end: result.end,
    status: result.status === "unbound" ? "unknown" : result.status,
    ...(result.reason ? { reason: result.reason } : {}),
    point: {
      x: result.point.x,
      y: result.point.y,
      ...(result.expectedElevationMm !== undefined ? { zMm: result.expectedElevationMm } : {}),
    },
    ...(Object.keys(measured).length > 0 ? { measured } : {}),
    ...(Object.keys(requirement).length > 0 ? { requirement } : {}),
    toleranceMm: result.toleranceMm,
    ...(dependencyIds.length > 0 ? { dependencyIds } : {}),
  };
}

export const stairArrivalRule: RuleDef = {
  id: STAIR_ARRIVAL_RULE,
  title: "Check stair lower entry and upper exit landings against their named slabs",
  version: 1,
  pack: "architecture",
  coordinationGroup: "junctions",
  rank: 1295,
  severity: "warning",
  scope: "element",
  kinds: [STAIR_KIND],
  params: STAIR_ARRIVAL_PARAMS,
  get reads() { return ["level", "slab", "element_type", ...slabCutKinds()] as NonNullable<RuleDef["reads"]>; },
  dependencyIds: arrivalInputs,
  // Partial slices are supported. A missing read produces an unknown finding
  // at the edge instead of aborting the entire report.
  partialReadIssue: () => null,
  coverage(ctx, el) {
    const stair = asStair(el);
    if (!stair) return [];
    const { requireBothEnds, minUsableWidthMm } = readParams(ctx.params);
    const toleranceMm = ctx.config.tolerance_in * 25.4;
    const rows: VerificationCoverageItem[] = [];
    for (const end of ["entry", "exit"] as const) {
      const result = checkStairEnd(ctx.model.elements, stair, end, {
        toleranceMm,
        ...(minUsableWidthMm !== undefined ? { minUsableWidthMm } : {}),
        requireBinding: requireBothEnds,
        readIssue: ctx.readIssue?.(el, end),
      });
      if (result.status === "unbound") continue;
      rows.push(coverageItemFor(ctx.model, el, stair, result));
    }
    return rows;
  },
  run(ctx, el) {
    const stair = asStair(el);
    if (!stair) return;
    const { requireBothEnds, minUsableWidthMm } = readParams(ctx.params);
    const toleranceMm = ctx.config.tolerance_in * 25.4;
    const elements = ctx.model.elements;
    const base = elements[stair.levelId];
    for (const end of ["entry", "exit"] as const) {
      const result = checkStairEnd(elements, stair, end, {
        toleranceMm,
        ...(minUsableWidthMm !== undefined ? { minUsableWidthMm } : {}),
        requireBinding: requireBothEnds,
        readIssue: ctx.readIssue?.(el, end),
      });
      if (result.status === "pass" || result.status === "unbound" || result.status === "not_applicable") continue;
      const slab = result.slabId ? elements[result.slabId] : undefined;
      const slabLevel = slab && elementLevel(elements, slab);
      let level: string;
      if (end === "entry") {
        level = base?.kind === "level" ? base.name : slabLevel?.name ?? ctx.levelNameOf(el);
      } else {
        const topId = stair.topLevelId ?? stairGeometry(stair, elements)?.topLevelId;
        const top = topId && elements[topId];
        level = top && top.kind === "level" ? top.name : slabLevel?.name ?? ctx.levelNameOf(el);
      }
      const z = result.expectedElevationMm ?? (base?.kind === "level" ? base.elevationMm : 0);
      const rawSubject = result.status === "unknown" ? "unknown" : result.cause === "missing" ? "missing" : "invalid";
      const subject = end === "exit" ? rawSubject : `entry:${rawSubject}`;
      const elementIds = result.slabId ? [el.id, result.slabId] : [el.id];
      const dependencyIds = endInputs(ctx.model, el, stair, end).filter(id => id !== result.slabId);
      ctx.emit({
        rule: STAIR_ARRIVAL_RULE,
        severity: "warning",
        elementIds,
        dependencyIds,
        subject,
        message: clip(endMessage(result, unitSystemOf(ctx.model))),
        at: { level, x_ft: feet(result.point.x, 5), y_ft: feet(result.point.y, 5), z_ft: feet(z, 5) },
      });
    }
  },
};
