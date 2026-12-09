'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BimElement, ModelDiffSummary, RebaseConflict } from '@permitzip/bim-kernel'

export interface QueuedAgentProposal {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly agent: string
  readonly modelId: string
  readonly baseRevision: number
  readonly currentRevision: number
  readonly stale: boolean
  readonly rebaseStatus?: 'clean' | 'rebased' | 'conflict'
  readonly diffBasis?: 'head' | 'base'
  readonly conflicts?: readonly RebaseConflict[]
  readonly canAutoRebaseWithOverrides?: boolean
  readonly blockingDeterminationIds?: readonly string[]
  readonly createdAt: string
  readonly status: 'pending' | 'approved' | 'returned' | 'declined'
  readonly landedRevision?: number
  readonly feedback?: { readonly note: string; readonly elementId?: string; readonly at: string }
  readonly stepCount: number
  readonly diff: ModelDiffSummary
  readonly beforeElements: Readonly<Record<string, BimElement | null>>
  readonly afterElements: Readonly<Record<string, BimElement | null>>
}

const POLL_MS = 5000

export interface UseAgentProposalQueueResult {
  readonly available: boolean
  readonly proposals: readonly QueuedAgentProposal[]
  readonly pendingCount: number
  readonly loading: boolean
  readonly error: string | null
  readonly refresh: () => Promise<void>
}

export function useAgentProposalQueue(modelId: string | null, enabled = false): UseAgentProposalQueueResult {
  const [available, setAvailable] = useState(false)
  const [proposals, setProposals] = useState<readonly QueuedAgentProposal[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lastJsonRef = useRef<string>('')
  const missingRef = useRef(false)

  const refresh = useCallback(async () => {
    if (!enabled || !modelId || missingRef.current || typeof fetch !== 'function') return
    try {
      const res = await fetch(`/api/dev/proposals?model=${encodeURIComponent(modelId)}`, { cache: 'no-store' })
      if (res.status === 404) {
        missingRef.current = true
        setAvailable(false)
        if (lastJsonRef.current !== '[]') {
          lastJsonRef.current = '[]'
          setProposals([])
        }
        return
      }
      if (!res.ok) throw new Error(`Proposal queue returned ${res.status}`)
      const raw = await res.text()
      setAvailable(true)
      // Avoid replacing React state on identical 5s polls so sheet diff views keep zoom/pan intact.
      if (raw !== lastJsonRef.current) {
        lastJsonRef.current = raw
        const data = JSON.parse(raw) as { proposals?: QueuedAgentProposal[] }
        setProposals(Array.isArray(data.proposals) ? data.proposals : [])
      }
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reach proposal queue.')
    } finally {
      setLoading(false)
    }
  }, [enabled, modelId])

  useEffect(() => {
    missingRef.current = false
    if (!enabled || !modelId) {
      setAvailable(false)
      setLoading(false)
      return
    }
    setLoading(true)
    void refresh()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !missingRef.current) void refresh()
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [enabled, modelId, refresh])

  const pendingCount = useMemo(() => proposals.filter((p) => p.status === 'pending').length, [proposals])
  return { available, proposals, pendingCount, loading, error, refresh }
}
