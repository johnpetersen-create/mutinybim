// SPDX-License-Identifier: Apache-2.0
import type { ClassPlanGraphicsRow, ClassSolidPart, ClassSolidsRow, PlanGraphic, Vec2 } from "@permitzip/bim-kernel";
import { drawnIJoistOutline } from "../framing-cuts/hole-rules";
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

/** A joist's plan outline drawn in, from both long sides, to its web. */
function webOf(outline: readonly Vec2[], webMm: number): readonly Vec2[] {
  const [a, b, c, d] = outline;
  if (!a || !b || !c || !d) return outline;
  const long = Math.hypot(b.x - a.x, b.y - a.y) >= Math.hypot(d.x - a.x, d.y - a.y);
  const toward = (p: Vec2, q: Vec2): Vec2 => { const w = Math.hypot(q.x - p.x, q.y - p.y), k = Math.max(0, (w - webMm) / 2) / (w || 1); return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k }; };
  return long ? [toward(a, d), toward(b, c), toward(c, b), toward(d, a)] : [toward(a, b), toward(b, a), toward(c, d), toward(d, c)];
}

export const FLOOR_FRAMING_BODY: ClassSolidsRow = {
  classId: FLOOR_FRAMING_CLASS,
  label: "Wood floor framing",
  solids(el, ctx) {
    const read = floorFramingOf(ctx.elements, el);
    if (!read || read.saved || read.duplicateOf) return [];
    // An I-joist is drawn as the block round it, so its body isn't its section.
    const joist = read.settings.settings.joist, block = joist?.kind === "i_joist" ? joist.label : null;
    // Its maker's rows can give the flanges and the web; then it is drawn as those three.
    const cut = block === null ? null : drawnIJoistOutline(block, el);
    const at = (z0: number, z1: number, outline: readonly Vec2[]): ClassSolidPart => ({ shape: { form: "prism", category: "structure", role: "architecture", outline, z0: ctx.floorMm + z0, z1: ctx.floorMm + z1 }, materialId: STRUCTURAL_MATERIAL.framingLumber, resolvedSection: true });
    return read.members.flatMap((m): ClassSolidPart[] => (m.size === block && cut && m.zTop - m.zBottom > 2 * cut.flangeMm && m.outline.length === 4
      ? [at(m.zBottom, m.zBottom + cut.flangeMm, m.outline), at(m.zTop - cut.flangeMm, m.zTop, m.outline), at(m.zBottom + cut.flangeMm, m.zTop - cut.flangeMm, webOf(m.outline, cut.webMm))]
      : [{
      shape: { form: "prism", category: "structure", role: "architecture", outline: m.outline, z0: ctx.floorMm + m.zBottom, z1: ctx.floorMm + m.zTop },
      materialId: STRUCTURAL_MATERIAL.framingLumber,
      ...(m.size === block ? {} : { resolvedSection: true as const }),
    }]));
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
