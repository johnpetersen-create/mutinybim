// SPDX-License-Identifier: Apache-2.0
// A study link selects physical questions and a clock. The trusted worker
// still derives all inputs, numerical settings and permissions independently.
import { z } from 'zod'

const id = z.string().min(1).max(256).refine(value => value === value.trim())
const windowSpec = z.strictObject({
  start: z.int().min(0).max(1439),
  intervals: z.int().min(1).max(48),
  withTurbulence: z.boolean(),
  withHumidity: z.boolean(),
  withSolar: z.boolean(),
}).refine(w => w.start + w.intervals <= 1440)

export const roomStudyIdentity = z.strictObject({
  modelId: id, revision: z.int().nonnegative(), spaceId: id, study: windowSpec.optional(),
})
export type StudyIdentity = z.infer<typeof roomStudyIdentity>

export function matchesStudy(intent: StudyIdentity, spec: Record<string, unknown>) {
  const window = intent.study
  return spec.start === (window?.start ?? 0) && spec.intervals === (window?.intervals ?? 2) &&
    (['withTurbulence', 'withHumidity', 'withSolar'] as const).every(key =>
      (spec[key] ?? false) === (window?.[key] ?? false))
}

// The extended host is explicitly enabled at deployment. An untrusted
// request cannot change limits. Preserve the five-minute exchange ceiling.
export function studyMinutes(intervals: number, extended: boolean) {
  return extended === true && Number.isInteger(intervals) && intervals > 2 && intervals <= 48 ? 5 + 15 * intervals : 30
}
