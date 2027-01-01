import { type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { durationRatingHours, durationRatingSource, type RatingKindRow } from "@permitzip/bim-kernel/rated-routes";
import { ACOUSTIC_RATING_KEY, SMOKE_BARRIER_KEY } from "./parameters";
import { valueOf } from "./values";

type Elements = Readonly<Record<string, BimElement>>;

/**
 * Assembly ratings walls, floors, ceilings and doors carry, read from the
 * element, then its type. Every trade reads them through `ratingOf`.
 */

/** The AEC library's rating parameters (hours on walls and floors, text on doors). */
export const FIRE_RESISTANCE_KEY = "arch.fire_resistance";
export const DOOR_FIRE_RATING_KEY = "arch.fire_rating";

/**
 * "90 min", "1-hour", "90-minute", "1 1/2 hr", "3/4 hr" as hours; a small bare number ("2") as hours;
 * null when it does not read as a time or needs a unit to disambiguate hours from minutes.
 */
export function ratingHours(text: string): number | null {
  return durationRatingHours(text, FIRE_RESISTANCE_RATING.levels?.at(-1) ?? 4);
}

function ratingSource(elements: Elements, el: BimElement, use: "review" | "exchange" = "review") {
  return durationRatingSource(elements, el, FIRE_RESISTANCE_KEY, DOOR_FIRE_RATING_KEY, FIRE_RESISTANCE_RATING.levels?.at(-1) ?? 4, use);
}

/** Keep provenance tied to the parameter whose value actually supplied the rating.
 * A numeric type rating wins over a different, text-only instance parameter. */
export function fireResistanceOf(el: BimElement, elements: ModelState["elements"]): { hours: number; from: "instance" | "type" } | null {
  const source = ratingSource(elements, el);
  return source && source.hours !== null ? { hours: source.hours, from: source.from } : null;
}

const formatHours = (h: number) => (h < 1 ? `${Number((h * 60).toPrecision(15))}-minute` : `${h}-hour`);

export const FIRE_RESISTANCE_RATING: RatingKindRow = {
  id: "fire_resistance",
  label: "Fire resistance",
  unit: "hour",
  levels: [0.5, 0.75, 1, 1.5, 2, 3, 4],
  parameterKeys: [FIRE_RESISTANCE_KEY, DOOR_FIRE_RATING_KEY],
  read(el, elements) {
    return fireResistanceOf(el, elements)?.hours ?? null;
  },
  format: formatHours,
  sourceLabel(el, elements) {
    const source = ratingSource(elements, el, "exchange");
    if (!source) return null;
    return source.numeric && source.hours !== null ? formatHours(source.hours) : source.raw;
  },
};

/**
 * The fire rating written on an element or its type: hours when it reads as one of the rating levels or less,
 * the text as written (cut to 40 characters) when it doesn't, null when none is written or it says not rated.
 * An ambiguous "90" stays text. A schedule can show an explicit time beyond the review table's
 * range, but an opening check must flag it for review.
 */
export function writtenFireRating(elements: Elements, el: BimElement, use: "schedule" | "review" = "review"): { readonly hours: number } | { readonly raw: string } | null {
  const source = ratingSource(elements, el);
  if (!source) return null;
  const top = FIRE_RESISTANCE_RATING.levels?.at(-1) ?? 4;
  if (source.hours !== null && (use === "schedule" || source.hours <= top + 1e-9)) return { hours: source.hours };
  return { raw: source.raw.slice(0, 40) };
}

/** What a door or wall schedule's RATING column prints: the rating in words, typed text that doesn't read as one marked "(not read)", or null. */
export function scheduleFireRatingText(elements: Elements, el: BimElement): string | null {
  // Typed text that doesn't read as a rating prints as typed, marked, so it can't pass for a door with none.
  const written = writtenFireRating(elements, el, "schedule");
  if (written === null) return null;
  if ("raw" in written) return `${written.raw} (not read)`;
  return FIRE_RESISTANCE_RATING.format?.(written.hours) ?? `${written.hours} h`;
}

export const SMOKE_BARRIER_RATING: RatingKindRow = {
  id: "smoke_barrier",
  label: "Smoke barrier",
  unit: "",
  parameterKeys: [SMOKE_BARRIER_KEY],
  read(el, elements) {
    const v = valueOf(el, elements, SMOKE_BARRIER_KEY);
    return typeof v === "boolean" ? (v ? 1 : 0) : null;
  },
  format: (v) => (v > 0 ? "Smoke barrier" : "Not a smoke barrier"),
};

/** "STC 50", "stc50", "50" or 50 as a sound transmission class; null for "NR", "No STC" and anything else that isn't one number. */
export function stcClass(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
  if (typeof v !== "string") return null;
  const m = /^\s*(?:STC\s*-?\s*)?(\d+(?:\.\d+)?)\s*$/i.exec(v);
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Sound rating, read like fire and smoke (the element, then its type), so one type swap shows what it does to each. */
export const ACOUSTIC_RATING: RatingKindRow = {
  id: "acoustic",
  label: "Sound transmission class",
  unit: "STC",
  parameterKeys: [ACOUSTIC_RATING_KEY],
  read: (el, elements) => stcClass(valueOf(el, elements, ACOUSTIC_RATING_KEY)),
  format: (v) => `STC ${v}`,
};

export const ARCHITECTURE_RATINGS: readonly RatingKindRow[] = [FIRE_RESISTANCE_RATING, SMOKE_BARRIER_RATING, ACOUSTIC_RATING];
