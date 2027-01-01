/** Fewest equal intervals covering a length with no gap above the supplied limit.
 * Both inputs use the same unit. Returns undefined for an invalid dimension or
 * a count too large to represent. No point array is allocated here. */
export function intervalsAtMost(length: number, spacing: number): number | undefined {
  if (!(Number.isFinite(length) && length > 0 && Number.isFinite(spacing) && spacing > 0)) return undefined;
  const count = Math.max(1, Math.ceil(length / spacing));
  if (!Number.isSafeInteger(count)) return undefined;
  // Division can round the ratio to an integer when the last gap is still too large.
  if (length / count > spacing) return count < Number.MAX_SAFE_INTEGER ? count + 1 : undefined;
  return count;
}
