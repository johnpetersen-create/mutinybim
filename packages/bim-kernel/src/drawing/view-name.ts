// SPDX-License-Identifier: Apache-2.0
export const VIEW_NAME_MAX_CHARS = 120;

/** A generated name or the first free suffix from 2 to 99. Pass trimmed, lowercase names of live views. */
export function availableViewName(base: string, taken: ReadonlySet<string>): string | null {
  const fits = (candidate: string): string | null => {
    const trimmed = candidate.trim();
    return trimmed.length > 0 && trimmed.length <= VIEW_NAME_MAX_CHARS ? trimmed : null;
  };
  const first = fits(base);
  if (!first) return null;
  if (!taken.has(first.toLowerCase())) return first;
  for (let n = 2; n < 100; n++) {
    const next = fits(`${base} ${n}`);
    if (next && !taken.has(next.toLowerCase())) return next;
  }
  return null;
}

/** What a new floor plan of a level showing every trade is called: "Level 1 plan". The New floor plan window, an import and a script all ask this. */
export const floorPlanName = (level: string): string => `${level.trim() || "Level"} plan`;
