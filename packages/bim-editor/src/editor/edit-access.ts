import type { ConnectionStatus } from '@permitzip/bim-sync'
import { AWAITING_WRITE_ACCESS, MODEL_VIEW_ONLY, type ConnectionProblem } from './operator-messages'

/**
 * Whether this person can change the open model, and if not, why. Every button, panel and menu of the editor asks this one
 * answer. The model server refuses an edit whatever it says: this only keeps the page from offering one.
 */
export function editAccess({ status, model, problem, live, requireWriteGrant, editPaused }: {
  /** `read_only`: the project has no live model. */
  readonly status: ConnectionStatus | 'read_only'
  /** A model is open. */
  readonly model: boolean
  readonly problem: ConnectionProblem | null
  readonly live: boolean
  /** The host lets nobody edit until the server has said they may. */
  readonly requireWriteGrant: boolean
  /** `ModelSession.editPausedReason()`. While the line is only down, edits are kept, so that alone doesn't end editing here. */
  readonly editPaused: string | null
}): { readonly canEdit: boolean; readonly blockedReason: string } {
  const refused = requireWriteGrant ? (live ? editPaused : AWAITING_WRITE_ACCESS) : editPaused === MODEL_VIEW_ONLY ? editPaused : null
  return {
    canEdit: status !== 'read_only' && model && problem?.kind !== 'no_access' && problem?.kind !== 'missing_addons' && status !== 'denied' && !refused,
    blockedReason: status === 'read_only' || problem?.kind === 'no_model'
      ? "Live editing isn't connected for this project, so views and sheets can't be made here yet."
      : problem?.kind === 'missing_addons'
        ? problem.message
      : problem?.kind === 'no_access' || status === 'denied'
        ? "You can look, but you don't have editing access to this model. Ask a project lead."
        : refused ?? 'Connecting to the model server…',
  }
}
