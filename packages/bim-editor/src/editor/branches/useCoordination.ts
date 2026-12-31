'use client'

import { useCallback, useEffect, useState } from 'react'
import type {
  CoordinationAssignment,
  CoordinationDependency,
  CoordinationNotice,
  CoordinationPolicy,
  CoordinationQuestionProposal,
} from '@permitzip/bim-kernel'
import { ask, type BranchChannel } from './useBranches'

export interface CoordinationSnapshot {
  readonly policy: CoordinationPolicy
  readonly cursorSeq: number
  readonly latestSeq: number
  readonly assignments: readonly CoordinationAssignment[]
  readonly dependencies: readonly CoordinationDependency[]
  readonly notices: readonly CoordinationNotice[]
  readonly proposals: readonly CoordinationQuestionProposal[]
  readonly decisions: readonly CoordinationQuestionProposal[]
}

export type CoordinationState =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: CoordinationSnapshot }

/**
 * Live model-level cross-branch coordination state (#2793) for the editor:
 * assignments, dependencies, deterministic change notices, and pending/confirmed
 * source-cited question resolutions.
 */
export function useCoordination(channel: BranchChannel | null, connected: boolean) {
  const [nonce, setNonce] = useState(0)
  const [answer, setAnswer] = useState<{ readonly channel: BranchChannel; readonly nonce: number; readonly state: CoordinationState } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const available = channel !== null && connected && (channel.coordinationAvailable?.() ?? channel.branchesAvailable())

  const reload = useCallback(() => setNonce((n) => n + 1), [])

  useEffect(() => {
    if (!channel || !available) {
      setAnswer(null)
      return
    }
    let live = true
    ask(channel, { type: 'coordination_read' }, 'coordination_state').then(
      (got) => {
        if (!live) return
        setAnswer({
          channel,
          nonce,
          state: {
            status: 'ready',
            data: {
              policy: got.policy,
              cursorSeq: got.cursorSeq,
              latestSeq: got.latestSeq,
              assignments: got.assignments,
              dependencies: got.dependencies,
              notices: got.notices,
              proposals: got.proposals,
              decisions: got.decisions,
            },
          },
        })
      },
      (err: unknown) => {
        if (!live) return
        setAnswer({
          channel,
          nonce,
          state: { status: 'error', message: err instanceof Error ? err.message : "Couldn't load cross-branch coordination." },
        })
      },
    )
    return () => {
      live = false
    }
  }, [channel, available, nonce])

  const state: CoordinationState =
    channel !== null && connected && !available
      ? { status: 'unavailable' }
      : available && answer && answer.channel === channel && answer.nonce === nonce
        ? answer.state
        : { status: 'loading' }

  const acknowledge = useCallback(
    async (upToSeq: number) => {
      if (!channel || !available) return
      setBusyId('ack')
      try {
        await ask(channel, { type: 'coordination_ack_notices', upToSeq }, 'coordination_ok')
        reload()
      } finally {
        setBusyId(null)
      }
    },
    [channel, available, reload],
  )

  const decideProposal = useCallback(
    async (proposalId: string, decision: 'confirm' | 'reject', note?: string) => {
      if (!channel || !available) return
      setBusyId(proposalId)
      try {
        await ask(
          channel,
          { type: 'coordination_confirm_resolution', proposalId, decision, ...(note ? { note } : {}) },
          'coordination_proposal_saved',
        )
        reload()
      } finally {
        setBusyId(null)
      }
    },
    [channel, available, reload],
  )

  const unreadCount =
    state.status === 'ready'
      ? state.data.notices.filter((n) => n.seq > state.data.cursorSeq).length + state.data.proposals.length
      : 0

  return { state, available, busyId, unreadCount, reload, acknowledge, decideProposal }
}
