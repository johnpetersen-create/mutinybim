/**
 * Generic 1D and 2D piecewise-linear lookup tables (`TableLookup`).
 *
 * Trade-neutral numerical primitive shared across engineering add-ons:
 * demand curves, intensity-duration-frequency (IDF) curves, head-vs-capacity
 * curves, equipment performance maps, and cost escalation tables.
 */

export interface LookupPoint {
  readonly x: number;
  readonly y: number;
}

export type TableOutOfRange = "clamp" | "extrapolate" | "null";

export interface TableLookupOptions {
  /** Behaviour when the query falls outside `[min, max]`. Default: `"clamp"`. */
  readonly outOfRange?: TableOutOfRange;
}

export interface Table1DResult {
  readonly value: number;
  readonly clamped: boolean;
  readonly extrapolated: boolean;
}

export interface Table2DColumn {
  /** Independent key for this curve (for example return period, speed, or ambient temperature). */
  readonly key: number;
  /** Monotonic `(x, y)` pairs sorted by `x` ascending. */
  readonly points: readonly LookupPoint[];
}

/**
 * Evaluates a sorted 1D piecewise-linear table at `x`.
 * Returns `null` when the table is empty, `x` is non-finite, or `outOfRange === "null"` and `x` is out of bounds.
 */
export function lookupTable1D(
  points: readonly LookupPoint[],
  x: number,
  options: TableLookupOptions = {},
): Table1DResult | null {
  if (!Number.isFinite(x) || points.length === 0) return null;
  const sorted = isSortedAsc(points) ? points : [...points].sort((a, b) => a.x - b.x);
  const first = rowAt(sorted, 0);
  const mode = options.outOfRange ?? "clamp";

  if (sorted.length === 1) {
    if (x === first.x) return { value: first.y, clamped: false, extrapolated: false };
    if (mode === "null") return null;
    return { value: first.y, clamped: true, extrapolated: false };
  }

  if (x <= first.x) {
    if (x === first.x) return { value: first.y, clamped: false, extrapolated: false };
    if (mode === "null") return null;
    if (mode === "extrapolate") {
      const next = rowAt(sorted, 1);
      const dx = next.x - first.x;
      const value = dx === 0 ? first.y : first.y + ((x - first.x) / dx) * (next.y - first.y);
      return { value, clamped: false, extrapolated: true };
    }
    return { value: first.y, clamped: true, extrapolated: false };
  }

  const last = rowAt(sorted, sorted.length - 1);
  if (x >= last.x) {
    if (x === last.x) return { value: last.y, clamped: false, extrapolated: false };
    if (mode === "null") return null;
    if (mode === "extrapolate") {
      const prev = rowAt(sorted, sorted.length - 2);
      const dx = last.x - prev.x;
      const value = dx === 0 ? last.y : last.y + ((x - last.x) / dx) * (last.y - prev.y);
      return { value, clamped: false, extrapolated: true };
    }
    return { value: last.y, clamped: true, extrapolated: false };
  }

  // Binary search for the bracketing interval [lo, hi] with sorted[lo].x <= x <= sorted[hi].x.
  let lo = 0;
  let hi = sorted.length - 1;
  let a = first;
  let b = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    const point = rowAt(sorted, mid);
    if (point.x <= x) {
      lo = mid;
      a = point;
    } else {
      hi = mid;
      b = point;
    }
  }
  const dx = b.x - a.x;
  const value = dx === 0 ? a.y : a.y + ((x - a.x) / dx) * (b.y - a.y);
  return { value, clamped: false, extrapolated: false };
}

/**
 * Evaluates a 2D family of 1D curves `(key, x) -> y` via bilinear interpolation:
 * evaluates each bracketing curve at `x`, then linearly interpolates across `key`.
 */
export function lookupTable2D(
  curves: readonly Table2DColumn[],
  key: number,
  x: number,
  options: TableLookupOptions = {},
): Table1DResult | null {
  if (!Number.isFinite(key) || !Number.isFinite(x) || curves.length === 0) return null;
  const sorted = [...curves].sort((a, b) => a.key - b.key);
  const first = rowAt(sorted, 0);
  const mode = options.outOfRange ?? "clamp";

  if (sorted.length === 1) {
    const hit = lookupTable1D(first.points, x, options);
    if (!hit) return null;
    if (key === first.key) return hit;
    if (mode === "null") return null;
    return { value: hit.value, clamped: true, extrapolated: hit.extrapolated };
  }

  let lo = 0;
  let hi = sorted.length - 1;
  let keyClamped = false;
  let keyExtrapolated = false;

  if (key <= first.key) {
    if (key < first.key) {
      if (mode === "null") return null;
      if (mode === "extrapolate") {
        lo = 0;
        hi = 1;
        keyExtrapolated = true;
      } else {
        const hit = lookupTable1D(first.points, x, options);
        return hit ? { value: hit.value, clamped: true, extrapolated: hit.extrapolated } : null;
      }
    } else {
      return lookupTable1D(first.points, x, options);
    }
  } else if (key >= rowAt(sorted, hi).key) {
    const last = rowAt(sorted, hi);
    if (key > last.key) {
      if (mode === "null") return null;
      if (mode === "extrapolate") {
        lo = sorted.length - 2;
        hi = sorted.length - 1;
        keyExtrapolated = true;
      } else {
        const hit = lookupTable1D(last.points, x, options);
        return hit ? { value: hit.value, clamped: true, extrapolated: hit.extrapolated } : null;
      }
    } else {
      return lookupTable1D(last.points, x, options);
    }
  } else {
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (rowAt(sorted, mid).key <= key) lo = mid;
      else hi = mid;
    }
  }

  const cLo = rowAt(sorted, lo);
  const cHi = rowAt(sorted, hi);
  const rLo = lookupTable1D(cLo.points, x, options);
  const rHi = lookupTable1D(cHi.points, x, options);
  if (!rLo || !rHi) return null;
  const dk = cHi.key - cLo.key;
  const t = dk === 0 ? 0 : (key - cLo.key) / dk;
  const value = rLo.value + t * (rHi.value - rLo.value);
  return {
    value,
    clamped: keyClamped || rLo.clamped || rHi.clamped,
    extrapolated: keyExtrapolated || rLo.extrapolated || rHi.extrapolated,
  };
}

function isSortedAsc(points: readonly LookupPoint[]): boolean {
  let previous = -Infinity;
  for (const { x } of points) {
    if (x < previous) return false;
    previous = x;
  }
  return true;
}

/** The point or curve at an index the search has already bounded. */
function rowAt<T>(rows: readonly T[], index: number): T {
  const row = rows[index];
  if (row === undefined) throw new RangeError(`The lookup table has no row ${index}.`);
  return row;
}
