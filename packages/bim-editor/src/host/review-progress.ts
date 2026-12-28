import { z } from 'zod'

export const ReviewMarker = z.object({ versionId: z.string().min(1).max(160), revision: z.number().int().nonnegative() })

/** Only Main's persistent namespaces are eligible for a browser or account adapter. */
export const REVIEW_PROGRESS_PREFIX = 'building_model.review_progress/v1:'

/** One personal marker for one exact model scope. A tab marker stays in the fallback store. */
export function reviewProgressNamespace(providerId: string, userId: string, projectId: string, modelId: string, tabOnly = false): string {
  return `${tabOnly ? 'tab:' : ''}${REVIEW_PROGRESS_PREFIX}${JSON.stringify([providerId, userId, projectId, modelId])}`
}
