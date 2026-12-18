'use client'

import { useCallback, useEffect, useState } from 'react'
import { useOptionalEditorHost } from '@permitzip/bim-editor/host'
import { EditorServiceUnavailableError } from '@permitzip/bim-editor/host/unavailable'
import { fetchMergesFrom } from '../../contracts/bim/responsibilities/client'

/** What the branch list and banner say of a branch whose merge waits for people. */
export const MERGE_PROPOSED_WORDS = 'Merge proposed, awaiting approval'

/** A branch's merge proposal into its parent that people have not finished deciding. */
export interface BranchProposal {
  readonly id: string
  /** As the proposal store keeps it: `open` (nothing landed yet) or `partly_merged`. */
  readonly status: string
}

/** Proposal states that still wait on people: the branch's work is not (all) on its parent yet. */
export function proposalAwaitsApproval(status: string): boolean {
  return status === 'open' || status === 'partly_merged'
}

/** The newest waiting proposal of each branch, by branch id. */
export function pendingProposalsByBranch(proposals: readonly { readonly id: string; readonly branchId: string; readonly status: string; readonly createdAt?: string }[]): ReadonlyMap<string, BranchProposal> {
  const out = new Map<string, BranchProposal & { readonly createdAt: string }>()
  for (const p of proposals) {
    if (!proposalAwaitsApproval(p.status)) continue
    const createdAt = p.createdAt ?? ''
    const prev = out.get(p.branchId)
    if (!prev || prev.createdAt < createdAt) out.set(p.branchId, { id: p.id, status: p.status, createdAt })
  }
  return new Map([...out].map(([branchId, p]) => [branchId, { id: p.id, status: p.status }]))
}

const NONE: ReadonlyMap<string, BranchProposal> = new Map()

/**
 * Which branches of the project have a merge proposal waiting for approval,
 * from the same store Checklist › Merges reads. A host without merge review
 * (or a failed read) gives no badges; it never hides a branch. A failed
 * refresh clears the badges because access may have changed.
 */
export function useBranchProposals(projectId: string | undefined, enabled: boolean, channel: object | null) {
  const port = useOptionalEditorHost()?.data.responsibilities
  const [nonce, setNonce] = useState(0)
  const [answer, setAnswer] = useState<{ readonly projectId: string; readonly port: typeof port; readonly channel: typeof channel; readonly proposals: ReadonlyMap<string, BranchProposal> } | null>(null)

  useEffect(() => {
    if (!enabled || !projectId || !port) return
    const controller = new AbortController()
    fetchMergesFrom(port, projectId, controller.signal).then(
      (merges) => {
        if (!controller.signal.aborted) setAnswer({ projectId, port, channel, proposals: pendingProposalsByBranch(merges.proposals) })
      },
      (err: unknown) => {
        if (controller.signal.aborted) return
        setAnswer(null)
        if (err instanceof EditorServiceUnavailableError) return
        console.warn('[branches] reading merge proposals failed; the branch list shows no proposal badges', err)
      },
    )
    return () => controller.abort()
  }, [port, projectId, channel, enabled, nonce])

  const reload = useCallback(() => setNonce((n) => n + 1), [])
  return { proposals: enabled && answer && answer.projectId === projectId && answer.port === port && answer.channel === channel ? answer.proposals : NONE, reload }
}
