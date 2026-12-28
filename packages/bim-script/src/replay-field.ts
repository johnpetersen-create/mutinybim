// SPDX-License-Identifier: Apache-2.0
/** Absent means calculate. A supplied replay must have its own data field,
 * even when the value is undefined. Never invoke a getter or fall back to a new proof. */
export function replayField(replay: unknown, key: "witness" | "receipt"): { readonly value: unknown } | null | undefined {
  if (replay === undefined) return undefined;
  if (replay === null || typeof replay !== "object") return null;
  try {
    const field = Object.getOwnPropertyDescriptor(replay, key);
    return field && Object.hasOwn(field, "value") ? { value: field.value as unknown } : null;
  } catch {
    return null;
  }
}
