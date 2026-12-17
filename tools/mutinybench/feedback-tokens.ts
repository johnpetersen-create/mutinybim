// SPDX-License-Identifier: Apache-2.0
export const feedbackTokenKeys = ["freshInput", "cacheRead", "cacheWrite", "output"] as const;
export type FeedbackTokenCounts = Readonly<Record<typeof feedbackTokenKeys[number], number>>;

/** Preserve explicit disjoint counts. Never reinterpret legacy aggregate input tokens as fresh input. */
export function readFeedbackTokenCounts(value: unknown): FeedbackTokenCounts | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).length !== feedbackTokenKeys.length) return null;
  const valid = (field: typeof feedbackTokenKeys[number]): number | null => {
    const v = Object.hasOwn(raw, field) ? raw[field] : null;
    return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 100_000_000 ? v : null;
  };
  const freshInput = valid("freshInput"), cacheRead = valid("cacheRead"), cacheWrite = valid("cacheWrite"), output = valid("output");
  return freshInput === null || cacheRead === null || cacheWrite === null || output === null ? null : { freshInput, cacheRead, cacheWrite, output };
}
