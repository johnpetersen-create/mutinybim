import type { TrackedReader } from "../model";
import type { BimElement, ElementId } from "../types";
import { dot3, segmentAxis, sub3 } from "./geometry";
import type { RunPoint, RunSegment } from "./types";

/**
 * Moving a straight run's start changes the origin of every hosted station,
 * not the physical takeoff. Always measure from the original run and hosts:
 * trial placements (for example, allowing space for a cap) must not add up.
 */
export function moveTrimEnd(
  reader: TrackedReader,
  working: Record<string, BimElement>,
  touched: Set<ElementId>,
  seg: RunSegment,
  end: "start" | "end",
  at: RunPoint,
): RunSegment {
  if (end === "end") return { ...seg, end: at };
  const along = dot3(sub3(at, seg.start), segmentAxis(seg));
  for (const id of seg.branches) {
    const b = reader.find(id);
    if (b?.kind !== "run_fitting" || !b.host) continue;
    const s = Math.round((b.host.s - along) * 1000) / 1000;
    working[b.id] = { ...b, host: { ...b.host, s } };
    touched.add(b.id);
  }
  return { ...seg, start: at };
}
