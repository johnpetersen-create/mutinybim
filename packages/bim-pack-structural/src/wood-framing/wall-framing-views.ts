// SPDX-License-Identifier: Apache-2.0
import type { ClassPlanGraphicsRow, ClassSolidPart, ClassSolidsRow, PlanGraphic } from "@permitzip/bim-kernel";
import { STRUCTURAL_MATERIAL } from "../materials";
import { wallFramingOf } from "./wall-framing-from-model";
import { WALL_FRAMING_CLASS } from "./wall-framing-settings";

/**
 * What a wall framing set draws: its derived members, worked out from the wall
 * every time the model is read, so a moved wall or opening redraws its
 * framing at once and nothing has to be stored or rebuilt.
 *
 * - 3D and checks: each member is a prism (structure), so services are
 *   checked against the framing like any structural member. The finding
 *   names the framing set.
 * - Once saved as parts, the set draws nothing of its own (an empty body,
 *   which also keeps it out of checks): the parts are the framing, and
 *   nothing is drawn or checked twice. A duplicate set draws nothing either.
 * - Plan: each full-height stud, king, jack and backing as a small square and
 *   the bottom plate as an outline, at medium and fine detail; nothing at coarse.
 */

export const WALL_FRAMING_BODY: ClassSolidsRow = {
  classId: WALL_FRAMING_CLASS,
  label: "Wood wall framing",
  solids(el, ctx) {
    const read = wallFramingOf(ctx.elements, el);
    if (!read || read.saved || read.duplicateOf) return [];
    return read.members.map((m): ClassSolidPart => m.slope ? {
      shape: { form: "prisms", category: "structure", role: "architecture", blocks: [m.dropMm !== undefined
        ? { outline: m.outline, z0: ctx.floorMm + m.slope.z - m.dropMm, z1: ctx.floorMm + m.slope.z, tilt0: { at: m.slope.at, rise: m.slope.rise }, tilt1: { at: m.slope.at, rise: m.slope.rise } }
        : { outline: m.outline, z0: ctx.floorMm + m.zBottom, z1: ctx.floorMm + m.slope.z, tilt1: { at: m.slope.at, rise: m.slope.rise } }] },
      materialId: STRUCTURAL_MATERIAL.framingLumber,
      resolvedSection: true,
    } : ({
      shape: { form: "prism", category: "structure", role: "architecture", outline: m.outline, z0: ctx.floorMm + m.zBottom, z1: ctx.floorMm + m.zTop },
      materialId: STRUCTURAL_MATERIAL.framingLumber,
      resolvedSection: true,
    }));
  },
};

const VERTICAL = new Set(["stud", "end_stud", "corner_stud", "tee_backing", "king_stud", "jack_stud", "pack_stud", "pocket_stud", "cripple"]);

export const WALL_FRAMING_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: WALL_FRAMING_CLASS,
  label: "Wood wall framing",
  planGraphics(el, ctx) {
    if (ctx.detail === "coarse") return [];
    const read = wallFramingOf(ctx.elements, el);
    if (!read || read.saved || read.duplicateOf) return [];
    const out: PlanGraphic[] = [];
    for (const m of read.members) {
      // Cripples below a sill are under the cut; a plan shows what stands through it, so draw the full-height pieces.
      if (VERTICAL.has(m.role) && m.role !== "cripple") out.push({ form: "polyline", points: m.outline, closed: true, pen: "thin" });
      else if (m.role === "bottom_plate") out.push({ form: "polyline", points: m.outline, closed: true, pen: "thin" });
    }
    return out;
  },
};
