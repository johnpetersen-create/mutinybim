// SPDX-License-Identifier: Apache-2.0
/** What a list or map has to hold at that place. Missing means the code that filled it is wrong, so it says so there. */
export function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Something this part's shape or movement needs is missing");
  return value;
}
