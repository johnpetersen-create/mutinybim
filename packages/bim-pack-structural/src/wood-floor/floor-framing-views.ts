// SPDX-License-Identifier: Apache-2.0
import type { ClassPlanGraphicsRow, ClassSolidPart, ClassSolidsRow, PlanGraphic } from "@permitzip/bim-kernel";
import { STRUCTURAL_MATERIAL } from "../materials";
import { floorFramingOf } from "./floor-framing-from-model";
import { FLOOR_FRAMING_CLASS } from "./floor-framing-settings";

/**
 * What a floor framing set draws: its derived members, worked out from the
 * floor every time the model is read.
 *
 * - 3D and checks: each member is a structural prism under the floor, so
 *   services are checked against the joists like any structural member.
 * - Saved as parts, or a duplicate set: nothing of its own (the parts are the
 *   framing), so nothing is drawn or checked twice.
 * - Plan: each member's outline, thin, at medium and fine detail; nothing at
 *   coarse. Posts are drawn as squares.
 */

export const FLOOR_FRAMING_BODY: ClassSolidsRow = {
  classId: FLOOR_FRAMING_CLASS,
  label: "Wood floor framing",
  solids(el, ctx) {
    const read = floorFramingOf(ctx.elements, el);
    if (!read || read.saved || read.duplicateOf) return [];
    // An I-joist is drawn as the block round it, so its body isn't its section.
    const joist = read.settings.settings.joist, block = joist?.kind === "i_joist" ? joist.label : null;
    return read.members.map((m): ClassSolidPart => ({
      shape: { form: "prism", category: "structure", role: "architecture", outline: m.outline, z0: ctx.floorMm + m.zBottom, z1: ctx.floorMm + m.zTop },
      materialId: STRUCTURAL_MATERIAL.framingLumber,
      ...(m.size === block ? {} : { resolvedSection: true as const }),
    }));
  },
};

export const FLOOR_FRAMING_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: FLOOR_FRAMING_CLASS,
  label: "Wood floor framing",
  planGraphics(el, ctx) {
    if (ctx.detail === "coarse") return [];
    const read = floorFramingOf(ctx.elements, el);
    if (!read || read.saved || read.duplicateOf) return [];
    const out: PlanGraphic[] = [];
    for (const m of read.members) out.push({ form: "polyline", points: m.outline, closed: true, pen: "thin" });
    return out;
  },
};
