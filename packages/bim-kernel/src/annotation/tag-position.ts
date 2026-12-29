import { add, roundVec } from "../geometry";
import { anchorOf } from "../model";
import type { BimElement, Tag, Vec2 } from "../types";

/** The standalone tag's new position, or null if it already follows its target or the target has no anchor. */
export function changedTagPosition(target: BimElement | undefined, tag: Tag): Vec2 | null {
  const anchor = target && anchorOf(target);
  if (!anchor) return null;
  const position = roundVec(add(anchor, tag.offset));
  return position.x !== tag.position.x || position.y !== tag.position.y ? position : null;
}
