'use client'

import { useId } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../ui/dialog'
import type { VersionEntry } from '../../contracts/building-model/branch-versions'
import type { BranchChannel } from '../branches/useBranches'
import type { ModelStore } from '../model-store'
import { useEditorHost } from '../../host'
import { useChangeKindSlot } from './ChangeKind'
import type { VersionsState } from './useVersions'
import { VersionsList } from './VersionsList'
import { SavedRevisionPlayback, type SavedRevisionPlaybackProps } from './SavedRevisionPlayback'
import { ReviewProgressProvider, type ReviewCatchUpProps } from './ReviewCatchUp'

export interface VersionsDialogProps {
  readonly onOpenChange: (open: boolean) => void
  readonly projectId: string
  readonly modelId: string | null
  readonly state: VersionsState
  readonly onRetry: () => void
  readonly onSaveVersion: (name: string) => Promise<void>
  readonly cantEditReason: string | null
  readonly onNewBranchFrom: (entry: VersionEntry) => void
  readonly channel: BranchChannel | null
  readonly store: ModelStore
  readonly reviewChannelIsCurrent?: ReviewCatchUpProps['isCurrent']
  readonly playback?: Omit<SavedRevisionPlaybackProps, 'entries' | 'modelId' | 'channel'>
}

/** Building Model › Manage › Versions, with what kind of change each version was. */
export function VersionsDialog({ onOpenChange, projectId, modelId, state, onRetry, onSaveVersion, cantEditReason, onNewBranchFrom, channel, store, playback, reviewChannelIsCurrent }: VersionsDialogProps) {
  const entries = state.status === 'ready' ? state.entries : null
  const changeKind = useChangeKindSlot({ projectId, modelId, entries, channel, model: null, store })
  const classifies = useEditorHost().data.changeOrders !== undefined
  const id = useId()
  const rowId = (key: string) => `${id}-${key}`
  const jumpTo = (key: string) => {
    const row = document.getElementById(rowId(key))
    row?.focus()
    row?.scrollIntoView?.({ block: 'nearest' })
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] max-w-2xl overflow-y-auto" data-testid="versions-dialog">
        <DialogHeader>
          <DialogTitle>Versions</DialogTitle>
          <DialogDescription>Saved versions and issued sets of this model. Start a branch from one{classifies ? ', or say what kind of change it was' : ''}.</DialogDescription>
        </DialogHeader>
        {playback && modelId && entries ? (
          <SavedRevisionPlayback key={JSON.stringify([modelId, playback.wallId, playback.connected, playback.historySupported])} modelId={modelId} channel={channel} entries={entries} {...playback} />
        ) : null}
        <ReviewProgressProvider
          projectId={projectId}
          modelId={modelId}
          entries={entries}
          channel={channel}
          savedListStale={state.status === 'ready' && state.savedListStale === true}
          isCurrent={reviewChannelIsCurrent}
          refresh={onRetry}
          jumpTo={jumpTo}
        >
          {({ card, rowReview }) => (
            <>
              {card}
              <VersionsList
                state={state}
                onRetry={onRetry}
                cantEditReason={cantEditReason}
                onSaveVersion={onSaveVersion}
                onNewBranchFrom={onNewBranchFrom}
                renderExtra={changeKind}
                {...(rowReview ? { rowReview } : {})}
                {...(reviewChannelIsCurrent ? { rowId } : {})}
              />
            </>
          )}
        </ReviewProgressProvider>
      </DialogContent>
    </Dialog>
  )
}
