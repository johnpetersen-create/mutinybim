// SPDX-License-Identifier: Apache-2.0
/** Shared serialization boundary for slew receipts, not geometry or verdicts. */
import { canonicalJson, copyPlainData, sha384Digest } from "@permitzip/bim-kernel";

export function snapshotSlewData<T>(input: T): T {
  const invalid = (): never => { throw new TypeError("Slew requires finite dense JSON data"); };
  // Use the same plain-data boundary as the script kit. A custom prototype
  // could otherwise lose an inherited constraint when the receipt is saved.
  const data = copyPlainData(input, invalid, { depth: 16, entries: 100_000, characters: 65_536 });
  // Retain the per-field limits on the detached data.
  function check(value: unknown): void {
    if (typeof value === "string" && value.length > 4096) invalid();
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      if (value.length > 8192) invalid();
      for (const item of value) check(item);
      return;
    }
    const entries = Object.entries(value);
    if (entries.length > 64) invalid();
    for (const [key, item] of entries) {
      if (key.length > 256) invalid();
      check(item);
    }
  }
  check(data);
  return data;
}
export const serializeSlew = (value: unknown) => canonicalJson(value);
export const sealSlewValue = (value: unknown) => sha384Digest(new TextEncoder().encode(serializeSlew(value)));
export const slewKeys = (v: unknown, names: readonly string[]): boolean =>
  v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === names.length && names.every(k => Object.hasOwn(v, k));
