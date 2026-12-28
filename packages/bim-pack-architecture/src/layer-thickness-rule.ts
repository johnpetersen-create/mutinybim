// SPDX-License-Identifier: Apache-2.0
import { elementTypeValue, hasElementTypeFields, layerFitOf, layerSetOf, lengthText, MATERIAL_LAYER_SET_KEY, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { elementTypeReadIssue, feet, type RuleDef } from "@permitzip/bim-lint";
import { ROOF_KIND } from "./kinds";

export const LAYER_THICKNESS_RULE = "architecture.layer_thickness";
const KINDS: NonNullable<RuleDef["kinds"]> = ["wall", "slab", ROOF_KIND];

/** It names a layer set, but the check can't compare it: the model has no such set, or the element states no thickness. */
function unreadable(model: ModelState, el: BimElement): boolean {
  const named = elementTypeValue(model.elements, el, MATERIAL_LAYER_SET_KEY);
  if (typeof named !== "string" || named.trim() === "") return false;
  return !layerSetOf(model.elements, el) || layerFitOf(model.elements, el)?.fits === null;
}

/**
 * A wall, slab or roof whose material layers don't add up to its thickness, by the tolerance IFC import and export
 * and `building.layers` use. Its joints aren't drawn and its layer volumes can't be trusted. Nothing is resized: the
 * thickness may be right and the layer set wrong. It is in no rule set: the script kit runs it when a check names it.
 */
export const layerThicknessRule: RuleDef = {
  id: LAYER_THICKNESS_RULE, version: 1, title: "Material layers that don't add up to the element's thickness",
  severity: "info", pack: "architecture",
  scope: "element", kinds: KINDS, reads: ["element_type", "service_catalog"],
  limits: "10 mm, or 2 % of the element's thickness when that is more. IFC import and export use the same tolerance.",
  partialReadIssue(model, el, scope) {
    if (hasElementTypeFields(el) && el.values?.[MATERIAL_LAYER_SET_KEY] !== undefined) return null;
    return elementTypeReadIssue(LAYER_THICKNESS_RULE, el.kind)(model, el, scope);
  },
  dependencyIds: (_, el) => hasElementTypeFields(el) && el.typeId && el.values?.[MATERIAL_LAYER_SET_KEY] === undefined ? [el.typeId] : [],
  notChecked: {
    skips: unreadable,
    words: (count) => `${count === 1 ? "1 element names" : `${count} elements name`} a material layer set that can't be compared: the model has no such set, or the element has no thickness. Assign a saved set with rendering.setLayerSet.`,
  },
  run(ctx, el) {
    const fit = layerFitOf(ctx.model.elements, el);
    if (!fit || fit.fits !== false || fit.bodyMm === null || fit.differenceMm === null) return;
    const units = unitSystemOf(ctx.model);
    const text = (mm: number): string => lengthText(mm, units);
    const box = ctx.body(el.id)?.box;
    ctx.emit({
      rule: LAYER_THICKNESS_RULE, severity: "info", elementIds: [el.id],
      message: `${ctx.name(el.id)} is ${text(fit.bodyMm)} thick, but its material layers add up to ${text(fit.layersMm)}: ${text(Math.abs(fit.differenceMm))} too ${fit.differenceMm > 0 ? "much" : "little"}. Correct the thickness or the layer set.`,
      at: {
        level: ctx.levelNameOf(el),
        x_ft: feet(box ? (box.min.x + box.max.x) / 2 : 0), y_ft: feet(box ? (box.min.y + box.max.y) / 2 : 0), z_ft: feet(box?.min.z ?? 0),
      },
      fix: { tool: "bim_run_script", hint: "Read the figures with building.layers. Then change the thickness, or assign another set with rendering.setLayerSet." },
    });
  },
};
