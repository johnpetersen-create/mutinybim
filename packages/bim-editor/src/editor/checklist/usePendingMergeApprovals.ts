'use client'

import { useCallback, useEffect, useState } from 'react'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { fetchMergesFrom, fetchResponsibilitiesFrom } from '../../contracts/bim/responsibilities/client'

export interface PendingMergeApprovalsState {
  /** Merge parts currently waiting on this viewer's approval. */
  readonly mergePartsWaitingForMe: number
  /** Responsibility assignments waiting for this viewer to accept. */
  readonly responsibilitiesToAccept: number
  /** Total actionable approval items waiting for this viewer. */
  readonly count: number
  readonly refresh: () => void
}

const POLL_INTERVAL_MS = 60_000

/**
 * Counts open merge parts and unaccepted responsibilities waiting on the
 * current viewer so the editor chrome can surface a live Approvals badge and
 * notification toast without making reviewers hunt inside Manage → Checklist.
 */
export function usePendingMergeApprovals(projectId: string, enabled: boolean): PendingMergeApprovalsState {
  const port = useEditorHost().data.responsibilities
  const [counts, setCounts] = useState<{ readonly mergePartsWaitingForMe: number; readonly responsibilitiesToAccept: number }>({
    mergePartsWaitingForMe: 0,
    responsibilitiesToAccept: 0,
  })
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => setTick((n) => n + 1), [])

  useEffect(() => {
    if (!enabled || !projectId) {
      setCounts({ mergePartsWaitingForMe: 0, responsibilitiesToAccept: 0 })
      return
    }
    let alive = true
    let loading = false
    const load = (signal: AbortSignal) => {
      loading = true
      Promise.all([fetchMergesFrom(port, projectId, signal), fetchResponsibilitiesFrom(port, projectId, signal)])
        .then(([merges, named]) => {
          if (!alive || signal.aborted) return
          let mergePartsWaitingForMe = 0
          for (const p of merges.proposals) {
            if (p.status !== 'open' && p.status !== 'partly_merged') continue
            for (const part of p.parts) {
              if (part.mine && part.mine.state !== 'approved' && part.waiting !== null) {
                mergePartsWaitingForMe += 1
              }
            }
          }
          const responsibilitiesToAccept = named.responsibilities.filter(
            (r) => r.isMine && r.partyKind === 'person' && r.acceptedAt === null && !r.pendingRequest,
          ).length
          setCounts({ mergePartsWaitingForMe, responsibilitiesToAccept })
        })
        .catch(() => {
          // Non-fatal: standalone/demo hosts without merge approvals simply show no badge.
        })
        .finally(() => { if (!signal.aborted) loading = false })
    }

    let activeController = new AbortController()
    load(activeController.signal)

    const onFocus = () => {
      activeController.abort()
      activeController = new AbortController()
      load(activeController.signal)
    }
    const timer = window.setInterval(() => {
      // A slow request still owns this refresh. Restarting on every tick can
      // prevent the review badge from ever receiving a large queue.
      if (!loading && document.visibilityState === 'visible') onFocus()
    }, POLL_INTERVAL_MS)
    window.addEventListener('focus', onFocus)

    return () => {
      alive = false
      activeController.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [port, projectId, enabled, tick])

  return {
    mergePartsWaitingForMe: counts.mergePartsWaitingForMe,
    responsibilitiesToAccept: counts.responsibilitiesToAccept,
    count: counts.mergePartsWaitingForMe + counts.responsibilitiesToAccept,
    refresh,
  }
}
