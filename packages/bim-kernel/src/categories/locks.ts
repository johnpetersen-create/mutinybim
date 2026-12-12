import { VIEW_CATEGORIES, type ViewCategory } from "../documents";

/**
 * Single source of truth for lockable model categories (`lock_category` command,
 * UI lock toggles, and script helpers). Kept trade-neutral: derives element-backed
 * categories directly from `VIEW_CATEGORIES` rather than spelling trade names.
 */

/** View-marker categories that can be locked on drawings alongside element categories. */
export const VIEW_MARKER_LOCK_CATEGORIES = ["sections", "elevations", "callouts"] as const;
export type ViewMarkerLockCategory = (typeof VIEW_MARKER_LOCK_CATEGORIES)[number];

/** Pure visual overlay categories in `VIEW_CATEGORIES` that are never standalone lock targets. */
const DISPLAY_ONLY_VIEW_CATEGORIES: ReadonlySet<string> = new Set([
  "insulation",
  "opening_tags",
  "run_labels",
  "part_marks",
  "space_labels",
  "explicit_tags",
]);

/** View categories excluded from the quick-lock toolbar menu (managed via dedicated controls). */
const TOOLBAR_EXCLUDED_VIEW_CATEGORIES: ReadonlySet<string> = new Set([
  "tags",
  "dimensions",
  "rooms",
  ...DISPLAY_ONLY_VIEW_CATEGORIES,
]);

const ELEMENT_LOCK_CATEGORIES: readonly ViewCategory[] = VIEW_CATEGORIES.filter(
  (category) => !DISPLAY_ONLY_VIEW_CATEGORIES.has(category),
);

/** All canonical categories accepted by `lock_category`. */
export const LOCKABLE_CATEGORIES: readonly string[] = [
  ...ELEMENT_LOCK_CATEGORIES,
  ...VIEW_MARKER_LOCK_CATEGORIES,
];

/** Canonical lockable category identifier. */
export type LockableCategory = Exclude<
  ViewCategory,
  "insulation" | "opening_tags" | "run_labels" | "part_marks" | "space_labels" | "explicit_tags"
> | ViewMarkerLockCategory;

const LOCKABLE_CATEGORY_SET: ReadonlySet<string> = new Set(LOCKABLE_CATEGORIES);

/** Subset of canonical lockable categories shown in the editor quick-lock toolbar. */
export const TOOLBAR_LOCKABLE_CATEGORIES: readonly LockableCategory[] = [
  ...ELEMENT_LOCK_CATEGORIES.filter((c) => !TOOLBAR_EXCLUDED_VIEW_CATEGORIES.has(c)),
  ...VIEW_MARKER_LOCK_CATEGORIES,
] as readonly LockableCategory[];

/** Labels for view-marker lock categories (element categories use `VIEW_CATEGORY_LABELS`). */
export const VIEW_MARKER_LOCK_LABELS: Readonly<Record<ViewMarkerLockCategory, string>> = {
  sections: "Sections",
  elevations: "Elevations",
  callouts: "Callouts & enlarged plans",
};

/** True when `value` is a canonical lockable category id. */
export function isLockableCategory(value: string): value is LockableCategory {
  return LOCKABLE_CATEGORY_SET.has(value);
}

function normalizeToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
}

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    for (let j = 0; j <= n; j += 1) prev[j] = curr[j]!;
  }
  return prev[n]!;
}

/**
 * Returns the closest canonical lockable category for a misspelled or partial
 * category name (case-insensitive substring, plural/singular, or edit distance).
 */
export function nearestLockableCategory(raw: string): LockableCategory | null {
  const norm = normalizeToken(raw);
  if (!norm) return null;
  if (isLockableCategory(norm)) return norm;

  const singular = norm.endsWith("s") && norm.length > 2 ? norm.slice(0, -1) : norm;
  const plural = norm.endsWith("s") ? norm : `${norm}s`;
  if (isLockableCategory(singular)) return singular;
  if (isLockableCategory(plural)) return plural;

  // Token/prefix match (e.g. "door" -> "doors_windows", "window" -> "doors_windows", "light" -> first *_elements).
  const tokens = norm.split("_").filter((t) => t.length >= 3);
  for (const cat of LOCKABLE_CATEGORIES) {
    const parts = cat.split("_");
    if (parts.some((p) => p === norm || p === singular || p === plural || (norm.length >= 4 && p.startsWith(norm)))) {
      return cat as LockableCategory;
    }
    if (tokens.length > 0 && tokens.every((t) => parts.some((p) => p.includes(t) || t.includes(p)))) {
      return cat as LockableCategory;
    }
  }

  let best: LockableCategory | null = null;
  let bestDist = Infinity;
  for (const cat of LOCKABLE_CATEGORIES) {
    const d = editDistance(norm, cat);
    const threshold = Math.max(2, Math.floor(cat.length * 0.45));
    if (d <= threshold && d < bestDist) {
      bestDist = d;
      best = cat as LockableCategory;
    }
  }
  return best;
}
