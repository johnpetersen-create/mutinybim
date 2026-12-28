// SPDX-License-Identifier: Apache-2.0
import type { ClassPlanGraphicsRow, ClassSolidPart, ClassSolidsRow, PlanGraphic } from "@permitzip/bim-kernel";
import { STRUCTURAL_MATERIAL } from "../materials";
import { roofFramingOf } from "./roof-framing-from-model";
import { ROOF_FRAMING_CLASS } from "./roof-framing-settings";

/**
 * What a roof framing set draws: its derived members, worked out from the
 * roof every time the model is read.
 *
 * - 3D and checks: each sloped member is a prism whose top and bottom follow
 *   its plane, so services and walls are checked against the rafters like any
 *   structural member. Posts are upright prisms.
 * - Saved as parts, a duplicate set, or trusses: nothing of its own (the parts
 *   are the framing), so nothing is drawn or checked twice.
 * - Plan: each member's outline, thin, at medium and fine detail; nothing at
 *   coarse.
 */

export const ROOF_FRAMING_BODY: ClassSolidsRow = {
  classId: ROOF_FRAMING_CLASS,
  label: "Wood roof framing",
  solids(el, ctx) {
    const read = roofFramingOf(ctx.elements, el);
    if (!read || read.saved || read.duplicateOf) return [];
    const materialId = STRUCTURAL_MATERIAL.framingLumber;
    return read.members.map((m): ClassSolidPart => {
      if (m.role === "post") return { shape: { form: "prism", category: "structure", role: "architecture", outline: m.outline, z0: m.zMin, z1: m.zMax }, materialId, resolvedSection: true };
      const tilt = { at: m.top.at, rise: m.top.rise };
      return { shape: { form: "prisms", category: "structure", role: "architecture", blocks: [{ outline: m.outline, z0: m.top.z - m.dropMm, z1: m.top.z, tilt0: tilt, tilt1: tilt }] }, materialId, resolvedSection: true };
    });
  },
};

export const ROOF_FRAMING_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: ROOF_FRAMING_CLASS,
  label: "Wood roof framing",
  planGraphics(el, ctx) {
    if (ctx.detail === "coarse") return [];
    const read = roofFramingOf(ctx.elements, el);
    if (!read || read.saved || read.duplicateOf) return [];
    const out: PlanGraphic[] = [];
    for (const m of read.members) out.push({ form: "polyline", points: m.outline, closed: true, pen: "thin" });
    return out;
  },
};
