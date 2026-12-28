import type { BimElement, ElementId, RunSegment } from "../types";
import { isPlumbRiserSegment, linksOf } from "./geometry";
import type { PortRef } from "./types";

/** Whether `verticalRunDirection` can go through this piece on its way up or down from another. */
export function carriesRiser(el: BimElement): boolean {
  if (el.kind === "run_segment") return isVertical(el);
  return el.kind === "run_fitting" && el.ports.some(turnsVertical);
}

const isVertical = (seg: RunSegment): boolean => Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y) < 1;
const turnsVertical = (port: { readonly direction: { readonly z: number } }): boolean => Math.abs(port.direction.z) >= 0.7;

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
      if (!isVertical(cur)) continue;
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
        if (!turnsVertical(pt) || !pt.link || visited.has(pt.link.elementId)) continue;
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

/** The connected plumb pieces and inline fittings, without walking the takeoffs or branches. */
export function collectRiserSpine(elements: Readonly<Record<string, BimElement>>, first: RunSegment) {
  const segments = new Map<ElementId, RunSegment>([[first.id, first]]);
  const inline = new Set<ElementId>();
  const queue: RunSegment[] = [first];
  const joinPlumb = (ref: PortRef | undefined, via?: ElementId): void => {
    const next = ref ? elements[ref.elementId] : undefined;
    if (next?.kind !== "run_segment" || !isPlumbRiserSegment(next)) return;
    if (via) inline.add(via);
    if (segments.has(next.id)) return;
    segments.set(next.id, next);
    queue.push(next);
  };
  while (queue.length > 0) {
    const seg = queue.shift() as RunSegment;
    for (const [, link] of linksOf(seg)) {
      const other = elements[link.elementId];
      if (other?.kind === "run_segment") joinPlumb(link);
      else if (other?.kind === "run_fitting" && !other.host && other.ports.length === 2) {
        // In line only when the piece past it is plumb too (an elbow at the foot is not).
        joinPlumb(other.ports.find((p) => p.id !== link.port)?.link, other.id);
      }
    }
  }
  return { segments, inline };
}
