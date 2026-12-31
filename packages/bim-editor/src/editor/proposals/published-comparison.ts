import type { BimElement, PartInstance } from '@permitzip/bim-kernel'

/** Explicitly published fields, not a private element record or branch snapshot.
 * Types, levels, phases, sheets and all surrounding geometry must already be
 * present in the recipient's independently authorized model. */
export interface PublishedPartChange {
  readonly id: string
  readonly label: string
  readonly rationale: string
  readonly after: Pick<PartInstance, 'kind' | 'position' | 'offsetMm' | 'rotationDeg' | 'mark' | 'values' | 'phaseCreated' | 'partition'> & { readonly typeId: string; readonly levelId: string }
}
export interface PublishedComparison {
  readonly title: string
  readonly summary: string
  readonly changes: readonly PublishedPartChange[]
}
export interface PublishedModelReview {
  readonly modelId: string
  readonly branchId: string | null
  readonly revision: number
  readonly comparison: PublishedComparison
  /** Local UI mode for an authorized seller preview, never consent. */
  readonly publicationPreview?: boolean
}

export type ModelComparisonReview = Omit<PublishedModelReview, "comparison"> & {
  readonly comparison: PublishedComparison | {
    /** Only the authenticated native destination preview sets this. The publication parser never emits it. */
    readonly native: true
    readonly title: string
    readonly summary: string
    readonly changes: readonly { id: string; label: string; rationale: string; after: BimElement }[]
  }
}
