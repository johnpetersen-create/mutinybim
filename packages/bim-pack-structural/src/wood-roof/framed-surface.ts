// SPDX-License-Identifier: Apache-2.0
import { levelOf, slabIsSloped, slabTopAt, surfaceFaceRow, type BimElement, type Slab, type SurfaceFaceRow } from "@permitzip/bim-kernel";

/**
 * What the rafter framing can frame: a roof, or a floor that slopes. A sloped floor is one plane with its deck on top,
 * so it is framed as a shed roof is, and its rafters are its joists. A level floor has its own framing.
 */

const SLOPED_FLOOR: Pick<SurfaceFaceRow, "footprint" | "planarFacets" | "faceAt"> = {
  footprint: (el) => (el as Slab).outline,
  planarFacets: (el) => [(el as Slab).outline],
  faceAt(el, elements, p) {
    const slab = el as Slab;
    const level = levelOf(elements, slab);
    if (!level) return null;
    const top = level.elevationMm + slabTopAt(slab, p);
    return { underside: top - slab.thickness, top };
  },
};

/** The faces of a roof or a sloped floor, or null for anything else. */
export function framedSurfaceOf(el: BimElement | undefined): Pick<SurfaceFaceRow, "footprint" | "planarFacets" | "faceAt"> | null {
  if (!el) return null;
  if (el.kind === "slab") return slabIsSloped(el) ? SLOPED_FLOOR : null;
  const row = surfaceFaceRow(el.kind);
  return row?.role === "roof" ? row : null;
}
