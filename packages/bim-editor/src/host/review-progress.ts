import { z } from 'zod'

export const ReviewMarker = z.object({ versionId: z.string().min(1).max(160), revision: z.number().int().nonnegative() })

/** Persistent review-progress namespaces eligible for a browser or account adapter. */
export const REVIEW_PROGRESS_PREFIX = 'building_model.review_progress/v1:'

const NamespaceParts = z.tuple([z.string(), z.string(), z.string(), z.string()])

export interface ReviewProgressNamespace {
  readonly providerId: string
  readonly userId: string
  readonly projectId: string
  readonly modelId: string
}

/** One personal marker for one exact model, branch, or named copy scope. A tab marker stays in the fallback store. */
export function reviewProgressNamespace(providerId: string, userId: string, projectId: string, modelId: string, tabOnly = false): string {
  return `${tabOnly ? 'tab:' : ''}${REVIEW_PROGRESS_PREFIX}${JSON.stringify([providerId, userId, projectId, modelId])}`
}

/** Parses a persistent review-progress namespace; returns null for tab-only or unrelated keys. */
export function parseReviewProgressNamespace(key: string): ReviewProgressNamespace | null {
  if (!key.startsWith(REVIEW_PROGRESS_PREFIX)) return null
  try {
    const parsed = NamespaceParts.safeParse(JSON.parse(key.slice(REVIEW_PROGRESS_PREFIX.length)))
    if (!parsed.success) return null
    const [providerId, userId, projectId, modelId] = parsed.data
    return { providerId, userId, projectId, modelId }
  } catch {
    return null
  }
}
