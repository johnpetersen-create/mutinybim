import { geometryAt } from "@permitzip/bim-kernel";
import type { StepToken } from "../read";

/** One complete, 1-based segment. Never skip an unreadable index and join its neighbours. */
export function indexedRun(segment: StepToken, count: number): number[] | null {
  if (segment.kind !== "typed" || segment.value.kind !== "list") return null;
  const items = segment.value.items;
  if (segment.type === "IFCLINEINDEX") {
    if (items.length < 2) return null;
  } else if (segment.type !== "IFCARCINDEX" || items.length !== 3) return null;
  const run: number[] = [];
  for (const item of items) {
    if (item.kind !== "number" || !Number.isInteger(item.value) || item.value < 1 || item.value > count) return null;
    run.push(item.value);
  }
  return run;
}

/** Preserve the full chain, including a return to the start when measuring station distances. */
export function indexedLinePath(segments: readonly StepToken[], count: number): number[] | null {
  const path: number[] = [];
  for (const segment of segments) {
    if (segment.kind !== "typed" || segment.type !== "IFCLINEINDEX") return null;
    const run = indexedRun(segment, count);
    if (!run) return null;
    if (path.length && run[0] !== path[path.length - 1]) return null;
    for (let i = path.length ? 1 : 0; i < run.length; i++) path.push(geometryAt(run, i));
  }
  return path.length ? path : null;
}
