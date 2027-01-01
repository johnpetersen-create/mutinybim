// SPDX-License-Identifier: Apache-2.0
import { readDurationText } from "@permitzip/bim-units";
import { elementValueSource } from "../elements/types";
import { isLiveElement } from "../store";
import type { BimElement } from "../types";

/** A bare number needs a maximum in the rating system's own scale. */
export function durationRatingHours(text: string, maximumBareHours: number | null): number | null {
  const duration = readDurationText(text);
  if (duration.s === "minutes") return duration.minutes / 60;
  return duration.s === "no_unit" && maximumBareHours !== null && duration.number <= maximumBareHours + 1e-9 ? duration.number : null;
}

const NOT_RATED = /^(?:-|nr|n\/a|na|none|no|(?:un|non[- ]?|not )rated|0+(?:\.0+)?(?:\s*(?:min(?:utes?)?|h(?:rs?|ours?)?))?)$/i;

export interface DurationRating {
  readonly hours: number | null;
  readonly raw: string;
  readonly from: "type" | "instance";
  readonly numeric: boolean;
}

/**
 * Resolve separate numeric hours and written duration parameters on a live element.
 * A valid numeric parameter has priority, including when inherited. Unknown wording
 * stays visible so listings and schedules can distinguish it from an unrated assembly.
 * For exchange preserve even explicit unrated wording ("NR") on the text
 * parameter, but never export a malformed numeric parameter as a rating.
 */
export function durationRatingSource(
  elements: Readonly<Record<string, BimElement>>,
  el: BimElement,
  hoursKey: string,
  textKey: string,
  maximumBareHours: number,
  use: "review" | "exchange" = "review",
): DurationRating | null {
  if (!isLiveElement(el)) return null;
  function live(key: string) {
    const { value, from } = elementValueSource(elements, el, key);
    if (!from || (from === "type" && !("typeId" in el && typeof el.typeId === "string" && isLiveElement(elements[el.typeId])))) return null;
    return { value, from };
  }
  const numeric = live(hoursKey);
  if (numeric && typeof numeric.value === "number" && Number.isFinite(numeric.value) && numeric.value > 0) {
    return { hours: numeric.value, raw: String(numeric.value), from: numeric.from, numeric: true };
  }
  for (const source of [live(textKey), numeric]) {
    if (!source || (typeof source.value !== "string" && typeof source.value !== "number")) continue;
    if (use === "exchange" && (source === numeric || typeof source.value !== "string")) continue;
    const raw = String(source.value).trim();
    if (!raw || (use === "review" && NOT_RATED.test(raw))) continue;
    const hours = source !== numeric && typeof source.value === "string" ? durationRatingHours(raw, maximumBareHours) : null;
    return { hours: hours !== null && hours > 0 ? hours : null, raw, from: source.from, numeric: false };
  }
  return null;
}
