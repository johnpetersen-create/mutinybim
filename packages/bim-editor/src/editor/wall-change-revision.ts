import type { Command, Revision } from '@permitzip/bim-kernel'
import type { HollowMetalWallChange } from '@permitzip/bim-pack-architecture'
import { PROTOCOL_FEATURES, type SyncClient } from '@permitzip/bim-sync'

type WallPeer = Pick<SyncClient, 'serverProtocolOf' | 'confirmedCopyGeneration'> | null | undefined

const NEEDS_COPY = 'This model server cannot verify the saved copy and revision for this wall edit. Update or reconnect before trying again.'
export const WALL_COPY_CHANGED = 'Not saved. This copy of the model changed. Take hold of the wall again.'

/** A rebase or restart can replace a copy without changing its revision number. */
function wallCopy(peer: WallPeer) {
  const features = peer?.serverProtocolOf()?.features
  if (!features?.includes(PROTOCOL_FEATURES.exactBatchRevision) || !features.includes(PROTOCOL_FEATURES.exactBatchCopyGeneration)) return undefined
  return peer?.confirmedCopyGeneration()
}

export function pinWalkWallPull(change: HollowMetalWallChange, revision: Revision, peer: WallPeer): HollowMetalWallChange {
  const generation = wallCopy(peer)
  if (!generation) return { ok: false, problems: [NEEDS_COPY] }
  return change.ok ? { ...change, command: { ...change.command, expectedRevision: revision, exactCopy: { generation } } } : change
}

/** Check the original intent immediately before submission. Never re-pin it to a later welcome. */
export function wallPullRefusal(command: Command, revision: Revision, peer: WallPeer): string | null {
  const generation = wallCopy(peer)
  if (!generation) return NEEDS_COPY
  if (command.type !== 'batch_edits' || command.exactCopy?.generation !== generation) return WALL_COPY_CHANGED
  return command.expectedRevision === revision ? null : 'The model changed. Try the wall edit again.'
}
