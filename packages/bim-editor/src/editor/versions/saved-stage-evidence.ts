import { STAGE_AT_LIMIT, stageAtRows, stageAtStageIds, type BimElement, type StageAtRow } from '@permitzip/bim-kernel'
import { stateAtRecords } from '@permitzip/bim-sync'
import { ask, type BranchChannel } from '../branches/useBranches'

/** One screen of evidence, never a count of the whole stage or model (the kernel's stage read limit, as `schedule.stageAt`). */
export const STAGE_PLAYBACK_LIMIT = STAGE_AT_LIMIT

export interface SavedStagePlayback {
  readonly rows: readonly StageAtRow[]
  readonly omitted: number
  readonly stageProblem: string | null
}

type Records = Readonly<Record<string, BimElement | null>>

/**
 * First read the selected historic records. Resolve only their stored stage ids at that same revision.
 * The rows come from the kernel's stage read, the same one `schedule.stageAt` answers a script with.
 */
export async function savedStageEvidence(channel: BranchChannel, revision: number, records: Records, ids: readonly string[], omitted: number): Promise<SavedStagePlayback> {
  const stageIds = stageAtStageIds(records, ids)
  let savedStages: Records = {}
  let stageProblem: string | null = null
  if (stageIds.length > 0) {
    try {
      const got = await ask(channel, { type: 'state_at', revision, ids: [...stageIds] }, 'state_at_result')
      if (got.revision === revision) savedStages = stateAtRecords(got, revision, stageIds)
      else stageProblem = "The model server didn't return the stage definitions at the requested revision."
    } catch (error) {
      stageProblem = error instanceof Error ? error.message : "Couldn't read the saved stage definitions."
    }
  }
  // The caller already capped the selection at STAGE_PLAYBACK_LIMIT and counts the rest in `omitted`.
  return { omitted, stageProblem, rows: stageAtRows(records, savedStages, ids, Math.max(ids.length, 1)).rows }
}
