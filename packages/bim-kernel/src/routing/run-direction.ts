import type { BimElement, RunSegment } from "../types";

/**
 * Classify a vertical run segment's plan direction relative to its floor plane:
 * - `"UP/DN"` when the connected vertical column passes continuously BOTH below and above the level floor
 * - `"DN"` when the run drops downward without continuing through both planes
 * - `"UP"` when the run rises upward without continuing through both planes
 */
export function verticalRunDirection(
  elements: Readonly<Record<string, BimElement>>,
  seg: RunSegment,
  viewFloorMm?: number,
): "UP" | "DN" | "UP/DN" {
  let minZ = Math.min(seg.start.z, seg.end.z);
  let maxZ = Math.max(seg.start.z, seg.end.z);
  const visited = new Set<string>([seg.id]);
  const queue: BimElement[] = [seg];
  let hops = 0;
  for (let cur = queue.shift(); cur && hops < 12; cur = queue.shift()) {
    hops++;
    if (cur.kind === "run_segment") {
      if (Math.hypot(cur.end.x - cur.start.x, cur.end.y - cur.start.y) >= 1) continue;
      minZ = Math.min(minZ, cur.start.z, cur.end.z);
      maxZ = Math.max(maxZ, cur.start.z, cur.end.z);
      for (const link of [cur.links.start, cur.links.end]) {
        if (!link || visited.has(link.elementId)) continue;
        const next = elements[link.elementId];
        if (!next || ("deleted" in next && next.deleted)) continue;
        visited.add(next.id);
        queue.push(next);
      }
    } else if (cur.kind === "run_fitting") {
      for (const pt of cur.ports) {
        if (Math.abs(pt.direction.z) < 0.7 || !pt.link || visited.has(pt.link.elementId)) continue;
        const next = elements[pt.link.elementId];
        if (!next || ("deleted" in next && next.deleted)) continue;
        visited.add(next.id);
        queue.push(next);
      }
    }
  }
  const lvl = elements[seg.levelId];
  const floorMm = viewFloorMm ?? (lvl?.kind === "level" ? lvl.elevationMm : 0);
  if (minZ < floorMm - 150 && maxZ > floorMm + 1500) return "UP/DN";
  return seg.end.z < seg.start.z ? "DN" : "UP";
}
