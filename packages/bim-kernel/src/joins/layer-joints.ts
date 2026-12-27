import { layerJointOffsetsMm } from "../elements/material-layers";
import type { PlanGraphicsContext } from "../registry/kind-row-faces";
import type { BimElement, Vec2 } from "../types";
import { lineJoinsOf, type LineJoins } from "./solve";

/**
 * The lines a cut wall draws between its material layers, trimmed where its ends join. Plans (`joins/plan.ts`) and
 * sections (`drawing/views.ts`) both draw these, so a wall's layers read the same in each.
 */

/** Draw at 1:50 and larger, including 1/4" = 1'-0" (1:48). A plan of a whole floor at 1:100 stays clean. */
export const LAYER_JOINT_MAX_SCALE = 50;
/** Lines closer than this on paper would print as one: a membrane, or a board against the wall's own face line. */
export const LAYER_JOINT_MIN_GAP_PAPER_MM = 0.5;

/** One joint between two layers, along a wall from its start: `from` and `to` are where the joined ends trim it. */
export interface LayerJoint {
  /** From the wall's centre line, positive to its left, mm. */
  readonly offsetMm: number;
  readonly from: number;
  readonly to: number;
}

/** A point `d` along a joined line, `offsetMm` to its left. */
export function layerJointPoint(j: LineJoins, d: number, offsetMm: number): Vec2 {
  return { x: j.start.x + j.u.x * d + j.n.x * offsetMm, y: j.start.y + j.u.y * d + j.n.y * offsetMm };
}

/**
 * The layer joints a view at this detail level and scale draws for one wall, exterior first. Only fine detail at
 * `LAYER_JOINT_MAX_SCALE` or larger draws any. A joint too close on paper to the last line drawn is left out.
 */
export function layerJointsOf(elements: Readonly<Record<string, BimElement>>, el: BimElement, view: Pick<PlanGraphicsContext, "detail" | "scale" | "standing">, joined?: LineJoins): readonly LayerJoint[] {
  if (view.detail !== "fine" || !(view.scale <= LAYER_JOINT_MAX_SCALE)) return [];
  const j = joined ?? lineJoinsOf(elements, el.id, undefined, view.standing);
  if (!j) return [];
  const gap = LAYER_JOINT_MIN_GAP_PAPER_MM * view.scale;
  const half = j.widthMm / 2;
  const out: LayerJoint[] = [];
  let last: number | null = null;
  for (const offsetMm of layerJointOffsetsMm(elements, el, j.widthMm)) {
    if (half - Math.abs(offsetMm) < gap || (last !== null && Math.abs(offsetMm - last) < gap)) continue;
    last = offsetMm;
    // The end of a joined wall runs straight from one face to the other (square, or along a miter): so does the joint's.
    const t = (offsetMm + half) / j.widthMm;
    const from = j.faces.startRight + (j.faces.startLeft - j.faces.startRight) * t;
    const to = j.faces.endRight + (j.faces.endLeft - j.faces.endRight) * t;
    if (to > from) out.push({ offsetMm, from, to });
  }
  return out;
}
