import { parseBranchModelId } from '@permitzip/bim-kernel'
import type { ReviewGuide } from './ReviewGuide'

export function matchesGuide(guide: ReviewGuide, user: string | undefined, branch: string | null,
  current: { modelId: string; revision: number } | null, live: boolean) {
  if (!live || !current || !user || guide.userId !== user || branch !== guide.branchId || current.revision !== guide.revision) return false
  const copy = parseBranchModelId(current.modelId)
  return (copy?.baseModelId ?? current.modelId) === guide.modelId && (copy?.branchId ?? null) === branch &&
    guide.stops.length > 0 && guide.stops.every(stop => stop.drawings.length > 0)
}
