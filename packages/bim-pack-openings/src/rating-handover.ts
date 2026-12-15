/** Read-only door rating handover. Never infers an inspection method or checks a code table. */
import type { ModelState } from "@permitzip/bim-kernel";
import type { PackRefusal } from "@permitzip/bim-pack/runtime";
import { doorOf } from "./door-facts";
import { ratingAnnotationSource, ratingState } from "./ratings";

export type DoorReadingMethod = "geometric" | "visual" | "held";

export interface DoorRatingSelection {
  readonly elementId: string;
  /** A reviewer-supplied method for this report, not a saved model fact. */
  readonly readBy?: DoorReadingMethod;
}

export interface DoorRatingHandoverRow {
  readonly elementId: string;
  readonly mark: string;
  readonly readBy: DoorReadingMethod | "not_recorded";
  readonly status: "rated" | "explicit_not_rated" | "unannotated" | "held";
  readonly annotation: ReturnType<typeof ratingAnnotationSource>;
  /** Only a classified, plausible rating is a duration. Unknown is never 0. */
  readonly rating: { readonly value: number; readonly unit: "h" } | null;
  readonly reason?: string;
}

/** Bounded to selected doors. Does not read walls, calculate a code requirement, or write a model. */
export function doorRatingHandover(model: ModelState, doors: readonly DoorRatingSelection[]): { readonly doors: readonly DoorRatingHandoverRow[] } | PackRefusal {
  if (doors.length < 1 || doors.length > 200) return { refused: "Select 1 to 200 doors for the rating handover." };
  const out: DoorRatingHandoverRow[] = [];
  const selected = new Set<string>();
  for (const { elementId, readBy } of doors) {
    if (selected.has(elementId)) return { refused: `Door ${elementId} was selected more than once. Give it one reading method.` };
    selected.add(elementId);
    const el = model.elements[elementId];
    if (!el || ("deleted" in el && el.deleted)) return { refused: `Door ${elementId} isn't in this script's reads, or isn't in the model. Add "opening" to reads.kinds or the door id to reads.ids.` };
    const door = doorOf(el);
    if (!door) return { refused: `${elementId} isn't a door.` };
    const row = { elementId, mark: door.mark, readBy: readBy ?? "not_recorded" } satisfies Pick<DoorRatingHandoverRow, "elementId" | "mark" | "readBy">;
    const type = door.typeId ? model.elements[door.typeId] : undefined;
    if (door.typeId && (!type || (type.kind !== "element_type" && type.kind !== "part_type") || ("deleted" in type && type.deleted))) {
      out.push({ ...row, status: "held", rating: null, annotation: null, reason: `The door's type ${door.typeId} isn't in the read model. Read the type before handing over a rating.` });
      continue;
    }
    const state = ratingState(model.elements, door);
    const annotation = ratingAnnotationSource(model.elements, door, state);
    if (state.s === "rated") {
      out.push({ ...row, status: "rated", rating: { value: state.hours, unit: "h" }, annotation });
    } else if (state.s === "unrated") {
      out.push({ ...row, status: state.marked ? "explicit_not_rated" : "unannotated", rating: null, annotation });
    } else {
      const reason = state.s === "missing" ? "The model has no fire rating kind loaded."
        : state.s === "implausible" ? "The annotation reads outside the rating kind's expected range."
          : "The saved annotation doesn't read as a fire rating.";
      out.push({ ...row, status: "held", rating: null, annotation, reason });
    }
  }
  return { doors: out };
}
