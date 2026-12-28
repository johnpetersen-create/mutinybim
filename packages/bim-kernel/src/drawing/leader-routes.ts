import { leadersOf, resolveReference } from "../annotation/anchor-resolution";
import { collectLeaderRoutes, type LeaderRouteReport } from "../annotation/leader-routing";
import type { ReferenceResolution } from "../annotation/anchor-resolution";
import type { ModelState } from "../types";
import { buildViewScene } from "./views";

/** A routed leader as the view draws it now, with what its target reference (if any) resolves to. */
export interface LeaderRouteInView extends LeaderRouteReport {
  /** `ok` for a leader that follows something it can find, or one with no reference; otherwise the 5B-2 state. The route then runs to the fallback point. */
  readonly target: "none" | ReferenceResolution["state"];
}

/**
 * Every automatically routed leader in a view, in note id then leader order: its path, status and issues, read from the
 * view as it draws now. Read-only. A view with no routed leaders gives an empty list.
 */
export function leaderRoutes(model: ModelState, viewId: string): LeaderRouteInView[] {
  const view = model.elements[viewId];
  if (!view || view.kind !== "view" || view.deleted) throw new Error(`View ${viewId} does not exist`);
  const seen = new Set<string>();
  const out: LeaderRouteInView[] = [];
  for (const r of collectLeaderRoutes(() => buildViewScene(model, viewId)).routes) {
    const key = `${r.itemId}#${r.leader}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const item = model.elements[r.itemId];
    const leader = item?.kind === "drawing_item" ? leadersOf(item.note)[r.leader] : undefined;
    const target = leader?.ref ? resolveReference(model, view, leader.ref).state : "none";
    out.push({ ...r, target });
  }
  return out.sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : a.leader - b.leader));
}
