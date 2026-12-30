import type { DrawingItem } from "../documents";
import type { NoteLeaderRef } from "./rich-text";

/** The stored point followed by a note or dimension. A midpoint of the whole item has no point index. */
export function drawingItemAnchor(item: DrawingItem, ref: NoteLeaderRef): number | "midpoint" {
  if (ref.anchor === "center" && (item.shape === "arc" || item.shape === "circle")) return 0;
  if (ref.anchor === "mid" || ref.anchor === "center") return "midpoint";
  if (ref.anchor === "end") return item.points.length - 1;
  return ref.index ?? 0;
}
