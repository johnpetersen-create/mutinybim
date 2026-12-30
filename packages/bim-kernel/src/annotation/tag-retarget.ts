import { documentIndex } from "../commands/views";
import { resolveViewElement } from "../documents";
import { elementsDrawnInView } from "../drawing/element-in-crop";
import { view3dShows } from "../drawing/views";
import { isLiveElement } from "../store";
import { asElementId, type BimElement, type ElementId, type ModelState, type ViewElement } from "../types";
import { tagLeaderTarget, tagLines, tagStyleCategoryOf, type TagSpec } from "./annotations";

/** One tag as it would be after the move. Its head, elbow, style and hand-set look are the ones it has. */
export interface RetargetedTag {
  readonly id: ElementId;
  readonly ownerId: ElementId;
  readonly viewName: string;
  readonly fromId: ElementId;
  readonly tag: TagSpec;
  /** The lines it prints on the old element, and on the new one. */
  readonly printed: readonly string[];
  readonly prints: readonly string[];
}

export type TagRetargetPlan = { readonly refusal: string } | { readonly tags: readonly RetargetedTag[] };

const words = (value: string) => value.replaceAll("_", " ");
/** Two elements a tag can stand in for one another on: the same kind, and the same tag category. */
function mismatch(model: ModelState, from: BimElement, to: BimElement): string | null {
  // Different run domains can share a tag style, so compare domains directly.
  const name = (el: BimElement) => el.kind === "run_segment" || el.kind === "run_fitting" ? el.domain : words(tagStyleCategoryOf(model, el) ?? el.kind);
  const what = (el: BimElement) => (name(el) === words(el.kind) ? name(el) : `${name(el)} (${words(el.kind)})`);
  return from.kind === to.kind && name(from) === name(to) ? null : `${from.id} is a ${what(from)} and ${to.id} is a ${what(to)}`;
}

/** Use the replacement's visibility even if the old host has already left the view. */
function showsTarget(model: ModelState, view: ViewElement, to: BimElement): boolean {
  if (view.viewType === "three_d") return view3dShows(model, view)(to);
  // The shared crop query applies discipline exclusions to plans and keeps section context.
  return elementsDrawnInView(model, view, new Set([to.id])).length > 0;
}

/**
 * Point the tags on some elements at the one that replaces them, everything
 * else about each tag kept. The caller names the replacement: nothing here
 * guesses one. A leader dot placed along a run lands at the nearest place on
 * the new run, as the two can be drawn in opposite directions or differ in
 * length. Refuses the whole move, and says why, when a tag would end up on
 * another kind of element or on one its view doesn't show.
 */
export function planTagRetarget(model: ModelState, move: { readonly from: readonly string[]; readonly to: string; readonly tagIds?: readonly string[] }): TagRetargetPlan {
  const to = model.elements[asElementId(move.to)];
  if (!isLiveElement(to)) return { refusal: `There is no element "${move.to}" to move the tags to.` };
  const index = documentIndex(model);
  const only = move.tagIds ? new Set(move.tagIds) : null;
  const found = new Set<string>();
  const checkedViews = new Set<string>();
  const tags: RetargetedTag[] = [];
  for (const id of new Set(move.from)) {
    const from = model.elements[asElementId(id)];
    if (!isLiveElement(from)) return { refusal: `There is no element "${id}" to take tags from. Move its tags before you delete it: they go with it.` };
    if (from.id === to.id) return { refusal: `"${id}" is both the old element and its replacement.` };
    const differs = mismatch(model, from, to);
    if (differs) return { refusal: `These tags can't move: ${differs}. A tag moves only to the same kind of element.` };
    for (const item of index.tagsByElement.get(id) ?? []) {
      if (item.deleted || !item.tag || (only && !only.has(item.id))) continue;
      found.add(item.id);
      const stored = model.elements[item.ownerId];
      const view = stored?.kind === "view" ? resolveViewElement(model.elements, stored) : null;
      const plain: TagSpec = { ...item.tag, elementId: to.id };
      let tag = plain;
      if (view) {
        if (!checkedViews.has(view.id) && !showsTarget(model, view, to)) {
          return { refusal: `"${view.name}" doesn't show ${to.id}, so tag ${item.id} there would point at nothing. Pick a replacement that view shows, or leave that tag out with \`tags\`.` };
        }
        checkedViews.add(view.id);
        if (item.tag.anchorT !== undefined) {
          const dot = tagLeaderTarget(model, view, item.tag, item.points[0]);
          const ends = [0, 1].map((anchorT) => tagLeaderTarget(model, view, { ...plain, anchorT }, item.points[0]));
          const [a, b] = ends;
          const len2 = a && b ? (b.x - a.x) ** 2 + (b.y - a.y) ** 2 : 0;
          if (dot && a && b && len2 > 1) {
            const t = ((dot.x - a.x) * (b.x - a.x) + (dot.y - a.y) * (b.y - a.y)) / len2;
            tag = { ...plain, anchorT: Math.round(Math.max(0, Math.min(1, t)) * 1e4) / 1e4 };
          }
        }
      }
      tags.push({ id: item.id, ownerId: item.ownerId, viewName: view?.name ?? "", fromId: from.id, tag, printed: tagLines(model, item.tag) ?? [], prints: tagLines(model, tag) ?? [] });
    }
  }
  const missing = move.tagIds?.filter((id) => !found.has(id)) ?? [];
  if (missing.length > 0) return { refusal: `${missing.join(", ")} ${missing.length === 1 ? "isn't a tag" : "aren't tags"} on ${move.from.join(", ")}.` };
  return { tags };
}
