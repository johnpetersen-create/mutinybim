// SPDX-License-Identifier: Apache-2.0

/** A missing word or byte must never be coerced to zero by a bitwise operation. */
export function readUint(values: Uint32Array | Uint8Array, index: number): number {
  const value = values[index];
  if (value === undefined) throw new RangeError("Digest buffer index out of range");
  return value;
}
