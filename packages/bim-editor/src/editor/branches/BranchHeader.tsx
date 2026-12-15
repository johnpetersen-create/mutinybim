'use client'

import { clientOnly as dynamic } from '@permitzip/bim-editor/client-only'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useEditorNavigation } from '@permitzip/bim-editor/host'
import type { BranchRef } from '@permitzip/bim-kernel'
import { toast } from 'sonner'
import { withBranch } from '../../contracts/building-model/branch-href'
import type { VersionEntry } from '../../contracts/building-model/branch-versions'
import { BranchBanner, type BranchRebaseConflictBanner } from './BranchBanner'
import { BranchPicker } from './BranchPicker'
import { useBranches, type BranchChannel } from './useBranches'

const CloseBranchDialog = dynamic(() => import('./CloseBranchDialog').then((m) => m.CloseBranchDialog), { ssr: false })
const NewBranchDialog = dynamic(() => import('./NewBranchDialog').then((m) => m.NewBranchDialog), { ssr: false })

export const CANT_START_BRANCHES = 'You can view this model but not start branches. Ask a project admin for model editing access.'

export interface BranchHeaderProps {
  /** The model socket (null until the Building Model connects). */
  readonly channel: BranchChannel | null
  readonly connected: boolean
  /** The person may edit the model (starting and closing branches needs it). */
  readonly canEdit: boolean
  /** The open session's revision (unmerged work = a branch past its base). */
  readonly revision: number | null
  /** Versions to start from, for the New branch dialog (null while loading). */
  readonly versions: readonly VersionEntry[] | null
  /** Set by Versions › New branch from this version: opens the dialog at that version. */
  readonly startFrom?: { readonly key: string; readonly nonce: number } | null
  /** The person opened a branch (or Main) here: the page's follow rule hears it (useFollowThreadBranch). */
  readonly onPersonChose?: (branchId: string | null) => void
  /** Notified whenever the open branch list loads, so visual branch compare can target any readable copy. */
  readonly onBranchesLoaded?: (branches: readonly BranchRef[]) => void
  /** Always-visible actions beside the branch picker (on both Main and branches), e.g. Compare and Review Queue. */
  readonly actions?: ReactNode
  /** Primary merge action surfaced side-by-side with Update from Main inside the branch banner. */
  readonly trailing?: ReactNode
  /** Optional direct callback to propose merging the active branch into Main (used when `trailing` is not provided). */
  readonly onProposeMerge?: () => void
  /** Width of the browser under this band, so the picker lines up with it. Omit while that browser is collapsed to a strip. */
  readonly projectName?: string
  readonly railWidth?: number
  /** The open sheets and views, filling the rest of the band above the drawing. */
  readonly children?: ReactNode
}

/**
 * The page's address as it is now. The project page writes ?node= with history.replaceState, which the
 * router's search params don't see, so building from them dropped node=building-model: the page fell back
 * to Overview with the branch half-open (copy-rights, main run 42378325886).
 */
export function addressHere(pathname: string, search: URLSearchParams): string {
  if (typeof window !== 'undefined') return `${window.location.pathname}${window.location.search}`
  return `${pathname}${search.size > 0 ? `?${search.toString()}` : ''}`
}

/**
 * The header's branch controls: Branch: Main ▾, the always-visible banner on a
 * branch with Back to Main, New branch… and Close branch (confirmed). Opening
 * a branch writes `?branch=` into the page address, which the Building Model
 * reads to connect, and which the thread's workspace bookmark keeps for its agent.
 */
export function BranchHeader({ channel, connected, canEdit, revision, versions, startFrom, onPersonChose, onBranchesLoaded, actions, trailing, onProposeMerge, projectName, railWidth, children }: BranchHeaderProps) {
  const { router, pathname, searchParams: search } = useEditorNavigation()
  const { state, reload, create, close, rebaseFromMain } = useBranches(channel, connected)
  useEffect(() => {
    if (state.status === 'ready') onBranchesLoaded?.(state.branches)
  }, [state, onBranchesLoaded])
  const current = channel?.branch() ?? null
  const [newOpen, setNewOpen] = useState(false)
  const [fromKey, setFromKey] = useState<string | undefined>(undefined)
  const [closing, setClosing] = useState<BranchRef | null>(null)
  const [seenStart, setSeenStart] = useState<number | null>(null)
  const [updatingFromMain, setUpdatingFromMain] = useState(false)
  const [rebaseConflict, setRebaseConflict] = useState<BranchRebaseConflictBanner | null>(null)

  useEffect(() => {
    setRebaseConflict(null)
  }, [current?.modelId])

  if (startFrom && startFrom.nonce !== seenStart) {
    setSeenStart(startFrom.nonce)
    setFromKey(startFrom.key)
    setNewOpen(true)
  }

  const open = useCallback(
    (branch: BranchRef | null) => {
      const here = addressHere(pathname, search)
      onPersonChose?.(branch?.branchId ?? null)
      router.replace(withBranch(here, branch?.branchId ?? null))
    },
    [onPersonChose, pathname, router, search],
  )

  const handleUpdateFromMain = useCallback(async () => {
    setRebaseConflict(null)
    setUpdatingFromMain(true)
    try {
      const reply = await rebaseFromMain()
      if (reply.status === 'rebased') {
        toast.success(reply.message)
      } else if (reply.status === 'up_to_date') {
        toast.info(reply.message)
      } else {
        setRebaseConflict({ message: reply.message, conflicts: reply.conflicts })
        toast.error(reply.message)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't update branch from Main.")
    } finally {
      setUpdatingFromMain(false)
    }
  }, [rebaseFromMain])

  return (
    <div className="flex shrink-0 flex-col border-b border-border bg-(--mutiny-panel)" data-testid="building-model-branches">
      <div className="flex h-10 min-w-0 items-center">
        <div className="flex h-full max-w-[30%] shrink-0 items-center justify-between gap-1 border-r border-border px-2" style={railWidth === undefined ? undefined : { width: railWidth }}>
          {railWidth && projectName ? <span className="hidden min-w-0 truncate pl-2 text-[13px] font-semibold sm:block" title={projectName}>{projectName}</span> : null}
          <BranchPicker
            current={current}
            state={state}
            onOpen={open}
            onRetry={reload}
            cantStartReason={canEdit ? null : CANT_START_BRANCHES}
            onNewBranch={() => {
              setFromKey(undefined)
              setNewOpen(true)
            }}
          />
        </div>
        {children}
        {actions ? <div className="ml-auto flex shrink-0 items-center gap-1 px-2">{actions}</div> : null}
      </div>
      {current ? (
        <div className="border-t border-border px-3 py-1.5">
          <BranchBanner
            branch={current}
            onBackToMain={() => open(null)}
            {...(canEdit ? { onClose: () => setClosing(current) } : {})}
            {...(canEdit && connected ? { onUpdateFromMain: handleUpdateFromMain, updatingFromMain } : {})}
            {...(trailing ? { proposeMergeAction: trailing } : {})}
            {...(onProposeMerge ? { onProposeMerge } : {})}
            rebaseConflict={rebaseConflict}
            onDismissConflict={() => setRebaseConflict(null)}
          />
        </div>
      ) : null}
      <NewBranchDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        versions={versions}
        {...(fromKey ? { fromKey } : {})}
        onCreate={async (name, fromRevision) => {
          const branch = await create(name, fromRevision)
          toast.success(`Started branch “${branch.name}”. Main is not changed.`)
          open(branch)
        }}
      />
      <CloseBranchDialog
        branch={closing}
        hasUnmergedWork={closing !== null && revision !== null && revision > closing.baseRevision}
        onOpenChange={(isOpen) => {
          if (!isOpen) setClosing(null)
        }}
        onConfirm={async (branch) => {
          await close(branch.branchId)
          toast.success(`Closed branch “${branch.name}”.`)
          open(null)
        }}
      />
    </div>
  )
}
