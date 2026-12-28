// SPDX-License-Identifier: Apache-2.0
import { elementLevel, fineLengthText, hostedIds, slabCutKinds, unitSystemOf, type BimElement, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import { clip, feet, type RuleDef } from "@permitzip/bim-lint";
import { asStair, stairGeometry, STAIR_KIND } from "./kinds";
import { checkStairArrival, type StairArrivalResult } from "./stair-arrival";

export const STAIR_ARRIVAL_RULE = "architecture.stair_arrival";

function message(result: StairArrivalResult, units: UnitSystem): string {
  if (result.status === "unknown") return "Stair arrival not checked. " + result.reason;
  if (result.status === "missing") return "This stair's upper slab is missing. Choose another slab or clear the arrival binding.";
  const length = (value: number) => {
    const text = fineLengthText(value, units);
    return value > 0 && text === fineLengthText(0, units) ? (units === "metric" ? "<0.1 mm" : '<0.001"') : text;
  };
  const tolerance = `Tolerance ${length(result.toleranceMm)}.`;
  if (result.uncoveredWidthMm) {
    const gap = result.gapMm === undefined ? "No slab ahead at the marker" : `${length(result.gapMm)} gap at the marker`;
    return `Stair exit lacks slab contact across ${length(result.uncoveredWidthMm)}. ${gap}. ${tolerance}`;
  }
  const { slabTopMm, arrivalMm } = result;
  if (slabTopMm === undefined || arrivalMm === undefined) throw new Error("The stair arrival result has no slab top or arrival height.");
  const difference = slabTopMm - arrivalMm;
  return `Slab top is ${length(Math.abs(difference))} ${difference > 0 ? "above" : "below"} the intended stair arrival at ${length(arrivalMm)}. ${tolerance}`;
}

function typeId(el: BimElement | undefined) {
  return el && "typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined;
}

function arrivalInputs({ elements }: ModelState, el: BimElement): string[] {
  const stair = asStair(el);
  if (!stair?.arrivalSlabId) return [];
  const slab = elements[stair.arrivalSlabId];
  const slabLevel = slab && elementLevel(elements, slab);
  const topId = stair.topLevelId ?? stairGeometry(stair, elements)?.topLevelId;
  const cuts = slabCutKinds();
  const cutters = slab && cuts.length ? hostedIds(elements, slab.id).filter(id => cuts.includes(elements[id]?.kind ?? "")) : [];
  const ids = [stair.arrivalSlabId, stair.levelId, topId, slabLevel?.id, typeId(el), typeId(slab), ...cutters];
  return [...new Set(ids.filter((id): id is string => !!id))];
}

export const stairArrivalRule: RuleDef = {
  id: STAIR_ARRIVAL_RULE, title: "Check the stair exit against its named upper slab", version: 1,
  pack: "architecture", coordinationGroup: "junctions", rank: 1295, severity: "warning", scope: "element", kinds: [STAIR_KIND],
  get reads() { return ["level", "slab", "element_type", ...slabCutKinds()] as NonNullable<RuleDef["reads"]>; },
  dependencyIds: arrivalInputs,
  // Partial slices are supported. A missing read produces an unknown finding
  // at the exit instead of aborting the entire report.
  partialReadIssue: () => null,
  run(ctx, el) {
    const stair = asStair(el);
    if (!stair?.arrivalSlabId) return;
    const elements = ctx.model.elements;
    const result = checkStairArrival(elements, stair, ctx.config.tolerance_in * 25.4, ctx.readIssue?.(el));
    if (result.status === "valid" || result.status === "unbound") return;
    const slab = elements[stair.arrivalSlabId];
    const slabLevel = slab && elementLevel(elements, slab);
    const topId = stair.topLevelId ?? stairGeometry(stair, elements)?.topLevelId;
    const top = topId && elements[topId];
    const base = elements[stair.levelId];
    const level = top && top.kind === "level" ? top.name : slabLevel?.name ?? ctx.levelNameOf(el);
    const z = result.arrivalMm ?? (base?.kind === "level" ? base.elevationMm : 0);
    ctx.emit({
      rule: STAIR_ARRIVAL_RULE, severity: "warning", elementIds: [el.id, stair.arrivalSlabId],
      dependencyIds: arrivalInputs(ctx.model, el).filter(id => id !== stair.arrivalSlabId),
      subject: result.status, message: clip(message(result, unitSystemOf(ctx.model))),
      at: { level, x_ft: feet(result.point.x, 5), y_ft: feet(result.point.y, 5), z_ft: feet(z, 5) },
    });
  },
};
