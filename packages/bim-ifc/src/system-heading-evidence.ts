// SPDX-License-Identifier: Apache-2.0
/** Native system policy, not an IFC geometric inference or a fitting-angle setting. */
export const SYSTEM_PIPE_PLAN_HEADINGS = "PipePlanHeadings";

/** Only the exact values our exporter writes. Explicit standard is distinct from no evidence. */
export function readSystemPipePlanHeadings(value: unknown): "any" | null | undefined {
  if (value === "any") return "any";
  if (value === "standard") return null;
  return undefined;
}
