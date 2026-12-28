// SPDX-License-Identifier: Apache-2.0
/** Runtime array guard for data with a statically declared readonly element type.
 * Array.isArray's mutable any[] predicate would otherwise lose that type. */
export const isSteerArray = (value: unknown): boolean => Array.isArray(value);
