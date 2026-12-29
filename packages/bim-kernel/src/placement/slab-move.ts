// SPDX-License-Identifier: Apache-2.0
/**
 * Moving a slab as a whole (`move_elements`): its outline, its holes and the
 * edges its turned-down concrete follows shift by one plan move, and its top
 * by one rise. It keeps its id, thickness, type and slope, so its area and
 * volume stay as they were.
 *
 * What goes with it, and what stops it:
 * - parts standing on it (`host.kind: "slab"`) follow, with what is mounted
 *   on them and the runs connected to them;
 * - a wall bound to a surface re-derives from where the slab lands
 *   (`surface-follow.ts`); one the move would leave with no surface refuses
 *   the move here, since it would otherwise keep a height that is no longer
 *   anything's.
 */
import { boxOf } from "../spaces/space-geometry";
import { refuse } from "../command-core";
import { elementCoreWritable } from "../elements/feature";
import { elementPlacementOf } from "../elements/read";
import { joinLinesInBox } from "../joins/solve";
import { elementsOfKind } from "../store";
import { bindingFaceRow } from "../surfaces/faces";
import { forgetSurfaceIndexes } from "../surfaces/surfaces-at";
import type { BimElement, ElementId, ModelState, PartInstance, Slab, Vec2 } from "../types";
import { round, roundVec } from "../geometry";
import { partsHostedOnParts } from "../spatial";
import { translatedPlacement } from "./line-face";
import { resolveBoundBody, surfaceBoundPlacement } from "./surface-bind";

type Elements = Readonly<Record<string, BimElement>>;

const nameOf = (slab: Slab): string => (typeof slab.values?.mark === "string" && slab.values.mark ? slab.values.mark : `Slab ${slab.id}`);

/** `slab` moved by `d` in plan and `dzMm` up, every vertex by the same amount. */
export function translatedSlab(elements: Elements, slab: Slab, d: Vec2, dzMm: number): Slab {
  const by = (p: Vec2): Vec2 => roundVec({ x: p.x + d.x, y: p.y + d.y });
  const moved: Slab = {
    ...slab,
    outline: slab.outline.map(by),
    ...(slab.edgeThickenings ? { edgeThickenings: slab.edgeThickenings.map((t) => ({ ...t, run: { ...t.run, from: by(t.run.from), to: by(t.run.to) } })) } : {}),
  };
  if (!slab.placement && dzMm === 0) return moved;
  if (!elementCoreWritable()) refuse("invalid_value", `Moving ${nameOf(slab)} requires a server that supports element placements`, [slab.id]);
  // A slab drawn without a placement lies on its level; a rise needs that said before it can change.
  const view = elementPlacementOf(elements, slab);
  if (view?.placement.kind !== "area") refuse("unsupported_geometry", `${nameOf(slab)}'s shape can't be read here, so it can't be moved`, [slab.id]);
  if (!view.levelKnown) refuse("invalid_value", `${nameOf(slab)} isn't on a level in this model, so it has no height to change. Put it on a level first`, [slab.id]);
  const placement = translatedPlacement(view.placement, d);
  return { ...moved, placement: placement.kind === "area" ? { ...placement, offsetMm: round(placement.offsetMm + dzMm) } : placement };
}

/** The parts standing on these slabs, and the parts mounted on those. */
export function partsStandingOnSlabs(elements: Elements, slabIds: ReadonlySet<string>): PartInstance[] {
  if (slabIds.size === 0) return [];
  const standing = elementsOfKind(elements, "part").filter((part) => part.planned === undefined && part.host?.kind === "slab" && slabIds.has(part.host.elementId));
  return standing.length === 0 ? standing : [...standing, ...partsHostedOnParts(elements, elements, new Set(standing.map((part) => part.id)))];
}

/** Refuse a move that takes the surface away from a wall bound to one, naming the wall. */
export function refuseStrandedBodies(before: ModelState, working: Elements, slabIds: ReadonlySet<string>): void {
  const after: ModelState = { ...before, elements: working };
  const levels = elementsOfKind(before.elements, "level");
  const checked = new Set<string>();
  try {
    for (const id of slabIds) {
      const slab = before.elements[id];
      const ring = slab ? (bindingFaceRow(slab.kind)?.footprint(slab, before.elements) ?? []) : [];
      if (!slab || ring.length === 0) continue;
      const box = boxOf(ring);
      // Every level: a wall below runs up to this slab, one on it stands on it.
      for (const lineId of levels.flatMap((level) => [...joinLinesInBox(before.elements, level.id, box)])) {
        if (checked.has(lineId)) continue;
        checked.add(lineId);
        const was = before.elements[lineId];
        const now = working[lineId];
        if (!was || !now || !surfaceBoundPlacement(was) || resolveBoundBody(before, was)?.ok !== true) continue;
        const body = resolveBoundBody(after, now);
        if (body?.ok === false) refuse("anchored_would_move", `Moving ${nameOf(slab as Slab)} would leave ${was.kind} ${lineId} without the surface it is tied to. ${body.reason}. Move the ${was.kind} too, or give it a height of its own first`, [slab.id, lineId as ElementId]);
      }
    }
  } finally {
    // The indexes above were read off a copy still being written.
    forgetSurfaceIndexes(working as Record<string, BimElement>);
  }
}
