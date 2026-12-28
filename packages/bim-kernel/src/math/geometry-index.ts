// Resolve the intrinsic once. Repeated global lookups cross a VM boundary in sandboxed hosts.
const hasOwn = Object.hasOwn;

/**
 * Read a station, vertex or index from an already validated geometry buffer.
 * A missing entry here is a broken invariant. Readers must reject incomplete
 * source geometry before calling this, not manufacture an origin or a chord.
 */
export function geometryAt<T>(buffer: ArrayLike<T>, index: number): NonNullable<T> {
  if (!Number.isInteger(index) || index < 0 || index >= buffer.length) {
    throw new RangeError(`Geometry index ${index} is outside a buffer of length ${buffer.length}.`);
  }
  const value = buffer[index];
  if (value == null || !hasOwn(buffer, index)) {
    throw new RangeError(`Missing geometry entry at index ${index}.`);
  }
  return value;
}
