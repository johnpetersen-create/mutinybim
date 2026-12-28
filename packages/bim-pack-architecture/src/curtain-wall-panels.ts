// SPDX-License-Identifier: Apache-2.0
import { framedLayoutOf, glazingMaterialOf, hostedIds, wallBodyProfile, type BimElement, type ElementId, type FramedPiece } from "@permitzip/bim-kernel";
import { isCurtainWall, mullionMaterialOf } from "./curtain-wall";
import { mullionFraming } from "./mullions";

/**
 * The panes and bars of one storefront or curtain wall, from the layout its plan, elevation and 3D views draw. Sizes
 * are what shows between the bars. A pane is ordered larger by the glass the frame holds, which only the frame's maker
 * can say, so it is an input here and never assumed.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface CurtainWallPanel {
  /** The bay from the wall's start, then the pane up from the bottom: "3.1". */
  readonly at: string;
  /** Its size's mark, "G1". Panes of one size share it. */
  readonly mark: string;
  /** From the wall's start, and above its base, to the pane's near bottom corner, mm. */
  readonly alongMm: number;
  readonly bottomMm: number;
  /** Clear between the bars, mm. */
  readonly widthMm: number;
  readonly heightMm: number;
}

export interface CurtainWallPanelSize {
  readonly mark: string;
  readonly count: number;
  readonly widthMm: number;
  readonly heightMm: number;
  /** Each pane's clear area, m². */
  readonly areaM2: number;
  /** The glass to order: the clear size plus the bite on all four edges. Only with a bite given. */
  readonly glassWidthMm?: number;
  readonly glassHeightMm?: number;
}

export interface CurtainWallBars {
  readonly count: number;
  readonly lengthMm: number;
}

export interface CurtainWallPanels {
  readonly wallId: ElementId;
  /** In bay order, then from the bottom up. */
  readonly panels: readonly CurtainWallPanel[];
  readonly sizes: readonly CurtainWallPanelSize[];
  readonly clearAreaM2: number;
  /** Null when neither the wall nor its type names a glass. */
  readonly glazing: { readonly materialId: string; readonly name: string } | null;
  readonly mullionMaterialId: string;
  /** Uprights whole, bottom to top. Rails one per bay, with bars that touch counted as one. */
  readonly uprights: CurtainWallBars;
  readonly rails: CurtainWallBars;
  /** The doors and windows in it. Their own frames and glass are not in this list. */
  readonly openingIds: readonly ElementId[];
}

export type CurtainWallPanelsProblem =
  | "not_a_curtain_wall"
  /** Its base or top slopes or steps, so its end panes are not all rectangles. */
  | "sloped_or_stepped"
  /** Too short to frame, or not drawn along a line. */
  | "no_layout"
  /** An opening whose size or place isn't known. */
  | "opening_not_known"
  /** The given bite would put two panes in the same space. */
  | "overlapping_glass";

/** Clear-only schedules group panes this close in both directions, mm. */
const SAME_SIZE_MM = 1;

/** The clear rectangles are in order along the wall. Edges may touch, but two panes cannot overlap. */
function glassOverlaps(panes: readonly FramedPiece[], bite: number): boolean {
  // Use the same 1e-6 mm tolerance as framedLayoutOf for touching spans.
  const reach = 2 * bite - 1e-6;
  for (const [i, pane] of panes.entries()) {
    for (let j = i + 1; j < panes.length; j++) {
      const next = panes[j];
      if (!next || next.a - pane.b >= reach) break;
      if (next.lo - pane.hi < reach && pane.lo - next.hi < reach) return true;
    }
  }
  return false;
}

/** `glassBiteMm` is how far the glass runs into the frame at each edge. */
export function curtainWallPanels(elements: Elements, wall: BimElement, options: { readonly glassBiteMm?: number } = {}): CurtainWallPanels | { readonly problem: CurtainWallPanelsProblem } {
  const bite = options.glassBiteMm;
  if (bite !== undefined && !(Number.isFinite(bite) && bite >= 0 && bite <= 100)) throw new RangeError("The glass bite must be from 0 to 100 mm at each edge.");
  if (wall.kind !== "wall" || !isCurtainWall(wall, elements)) return { problem: "not_a_curtain_wall" };
  if (wallBodyProfile(wall)) return { problem: "sloped_or_stepped" };
  const openings = hostedIds(elements, wall.id).flatMap((id) => {
    const el = elements[id];
    return el?.kind === "opening" ? [el] : [];
  });
  if (openings.some((o) => ![o.offset, o.width, o.height].every(Number.isFinite))) return { problem: "opening_not_known" };
  const layout = framedLayoutOf(elements, wall, wall.height, null, mullionFraming(wall, elements));
  if (!layout) return { problem: "no_layout" };

  const isUpright = (a: number, b: number): boolean => layout.uprights.some((u) => u.a < (a + b) / 2 && u.b > (a + b) / 2);
  const panes = [...layout.glass].sort((p, q) => p.a - q.a || p.lo - q.lo);
  if (bite !== undefined && bite > 0 && glassOverlaps(panes, bite)) return { problem: "overlapping_glass" };
  // Each mark issues one cut size. With a specified bite, allow only the layout's numerical tolerance.
  const markToleranceMm = bite === undefined ? SAME_SIZE_MM : 1e-6;
  const sizes: {
    widthMm: number; heightMm: number; count: number;
    minWidth: number; maxWidth: number; minHeight: number; maxHeight: number;
  }[] = [];
  const panels: CurtainWallPanel[] = [];
  let row = 0;
  panes.forEach((p, i) => {
    row = i > 0 && Math.abs((panes[i - 1]?.a ?? NaN) - p.a) < SAME_SIZE_MM ? row + 1 : 1;
    // The bay counts whole uprights to its left, so a bay with an opening keeps its number.
    const bay = layout.uprights.filter((u) => u.b <= p.a + 1e-6).length;
    const [widthMm, heightMm] = [p.b - p.a, p.hi - p.lo];
    // Every pair sharing a mark must agree, including panes on opposite sides of the first size.
    let at = sizes.findIndex((s) =>
      Math.max(s.maxWidth, widthMm) - Math.min(s.minWidth, widthMm) < markToleranceMm &&
      Math.max(s.maxHeight, heightMm) - Math.min(s.minHeight, heightMm) < markToleranceMm);
    const size = sizes[at];
    if (size) {
      size.count += 1;
      size.minWidth = Math.min(size.minWidth, widthMm);
      size.maxWidth = Math.max(size.maxWidth, widthMm);
      size.minHeight = Math.min(size.minHeight, heightMm);
      size.maxHeight = Math.max(size.maxHeight, heightMm);
    } else {
      at = sizes.push({ widthMm, heightMm, count: 1, minWidth: widthMm, maxWidth: widthMm, minHeight: heightMm, maxHeight: heightMm }) - 1;
    }
    panels.push({ at: `${bay}.${row}`, mark: `G${at + 1}`, alongMm: p.a, bottomMm: p.lo, widthMm, heightMm });
  });

  const bars = { uprights: { count: layout.uprights.length, lengthMm: 0 }, rails: { count: 0, lengthMm: 0 } };
  for (const f of layout.frame) {
    if (isUpright(f.a, f.b)) bars.uprights.lengthMm += f.hi - f.lo;
    else bars.rails = { count: bars.rails.count + 1, lengthMm: bars.rails.lengthMm + f.b - f.a };
  }
  const glazing = glazingMaterialOf(elements, wall);
  return {
    wallId: wall.id, panels, ...bars,
    sizes: sizes.map((s, i) => ({
      mark: `G${i + 1}`, count: s.count, widthMm: s.widthMm, heightMm: s.heightMm, areaM2: (s.widthMm * s.heightMm) / 1e6,
      ...(bite !== undefined ? { glassWidthMm: s.widthMm + 2 * bite, glassHeightMm: s.heightMm + 2 * bite } : {}),
    })),
    clearAreaM2: panels.reduce((sum, p) => sum + (p.widthMm * p.heightMm) / 1e6, 0),
    glazing: glazing ? { materialId: glazing.id, name: glazing.name } : null,
    mullionMaterialId: mullionMaterialOf(wall, elements),
    openingIds: openings.map((o) => o.id).sort(),
  };
}
