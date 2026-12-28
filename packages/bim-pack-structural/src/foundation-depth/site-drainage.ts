// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, planOutlineContains, querySurfaceElevation, type BimElement, type Vec2 } from "@permitzip/bim-kernel";
import { footingPlanOutline, footingTopMm } from "../bodies";
import { concreteBodies } from "./concrete-under";
import type { FoundationDepthSettings } from "./foundation-depth-settings";

/**
 * How high the foundation stands over the street gutter or drainage inlet a
 * graded site drains to, against IRC 2021 R403.1.7.3: 12 in and 2 percent more.
 * The section doesn't say 2 percent of what. It is taken here as 2 percent of
 * the plan distance from that point, to the far end of each foundation wall.
 */

type Elements = Readonly<Record<string, BimElement>>;
export const GUTTER_RISE = { leastIn: 12, slope: 0.02 } as const;
export interface FoundationHeight { readonly footingId: string; readonly topMm: number | null; readonly neededMm: number; readonly farthestMm: number }
export interface DrainageRead { readonly status: "met" | "short" | "excepted" | "not_checked"; readonly pointMm: number | null; readonly rows: readonly FoundationHeight[]; readonly why: string }

/** What the top of the foundation has to reach at a distance from the point it drains to, mm. */
export const foundationTopNeededMm = (pointMm: number, distanceMm: number): number => pointMm + GUTTER_RISE.leastIn * 25.4 + GUTTER_RISE.slope * distanceMm;

export function drainageOf(elements: Elements, d: NonNullable<FoundationDepthSettings["drainage"]>, footingIds: readonly string[], deps: Set<string>): DrainageRead {
  const at = { x: d.at.xIn * 25.4, y: d.at.yIn * 25.4 };
  if (d.surface !== undefined) deps.add(d.surface);
  const surface = d.surface === undefined ? undefined : elements[d.surface];
  const read = surface ? querySurfaceElevation(elements, at.x, at.y, { elementId: surface.id }) : null;
  const pointMm = d.elevationIn !== undefined ? d.elevationIn * 25.4 : read?.elevationMm ?? null;
  if (pointMm === null) return { status: "not_checked", pointMm, rows: [], why: `The ground surface ${d.surface ?? ""} doesn't give an elevation at the ${d.to.replace("_", " ")}.` };
  const walls = concreteBodies(elements).filter((b) => b.kind === "wall");
  const rows = footingIds.flatMap((footingId): FoundationHeight[] => {
    const f = elements[footingId], outline = f ? footingPlanOutline(f) : null, top = f ? footingTopMm(elements, f) : null;
    if (!outline || top === null) return [];
    const far = (ps: readonly Vec2[]) => Math.max(...ps.map((p) => Math.hypot(p.x - at.x, p.y - at.y)));
    // The foundation walls that stand on it, by their middles.
    const on = elementsOfKind(elements, "wall").flatMap((w) => {
      const b = walls.find((x) => x.id === w.id), mid = { x: (w.start.x + w.end.x) / 2, y: (w.start.y + w.end.y) / 2 };
      return b && Math.abs(b.topAt(mid) - b.depthAt(mid) - top) < 13 && planOutlineContains(outline, mid, 2) ? [{ w, z: b.topAt(mid) }] : [];
    });
    for (const { w } of on) deps.add(w.id);
    if (!on.length) { const farthestMm = far(outline); return [{ footingId, topMm: d.foundationTopIn === undefined ? null : d.foundationTopIn * 25.4, neededMm: foundationTopNeededMm(pointMm, farthestMm), farthestMm }]; }
    // The one with the least to spare.
    return [on.map(({ w, z }) => { const farthestMm = far([w.start, w.end]); return { footingId, topMm: z, neededMm: foundationTopNeededMm(pointMm, farthestMm), farthestMm }; }).reduce((m, r) => (r.topMm - r.neededMm < m.topMm - m.neededMm ? r : m))];
  });
  const low = rows.some((r) => r.topMm !== null && r.topMm < r.neededMm - 0.5), unknown = !rows.length || rows.some((r) => r.topMm === null);
  if (low) return { status: d.alternate ? "excepted" : "short", pointMm, rows, why: d.alternate ? `Accepted instead: ${d.alternate}` : "A foundation is lower than asked for." };
  return unknown ? { status: "not_checked", pointMm, rows, why: "No foundation wall was found on a footing listed as exterior. State drainage.foundationTopIn." } : { status: "met", pointMm, rows, why: "Each foundation stands high enough." };
}
