// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { privateEstimateAnswer, type PrivatePriceBook } from '@permitzip/bim-editor-contracts/bim/cost-source/private-book'
import type { ConnectionStatus } from '@permitzip/bim-sync'
import type { ConnectionProblemKind } from '../operator-messages'

/** A large model reports progress through onProblem. Keep the scoped read alive through
 * those messages but never expose a book until the editable copy has connected. */
export function estimateAccess({
  status, problem, canEdit, modelId, authorityModelId, pageBranch, connectedBranch, preparingModel,
}: {
  status: ConnectionStatus | 'read_only'
  problem?: ConnectionProblemKind
  canEdit: boolean
  preparingModel: boolean
  modelId: string | undefined
  authorityModelId: string | null
  pageBranch: string | null
  connectedBranch: string | null
}) {
  if (problem && problem !== 'loading' && problem !== 'waiting') return 'off'
  // Config may still be on the way. The caller defers the read until it has an authority.
  if (status === 'connecting' || status === 'catching_up') return 'opening'
  if (!authorityModelId || (status !== 'live' && status !== 'degraded')) return 'off'
  // The socket can be live while ModelSession prepares shapes for the first onModel callback.
  if (problem || (preparingModel && !modelId && connectedBranch === pageBranch)) return 'opening'
  // A settled socket alone promises no further progress for a viewer or a different copy.
  return canEdit && modelId === authorityModelId && connectedBranch === pageBranch ? 'ready' : 'off'
}

type Port = EditorDataHost['privateEstimate']
interface Snapshot {
  port: Port
  scope: string
  branch: string
  book: PrivatePriceBook | null
  unavailable: boolean
}

/** Only the current host can authorize the read. Never report response bodies or validation errors. */
export function usePrivateEstimate(port: Port, branch: string | null, scope: string) {
  const [snapshot, set] = useState<Snapshot | null>(null)
  useEffect(() => {
    if (!port || !branch) {
      set(null)
      return
    }
    let current: AbortController | null = null
    let revision: string | undefined
    let timer: ReturnType<typeof setTimeout>
    function clear() {
      current?.abort()
      current = null
      clearTimeout(timer)
      revision = undefined
    }
    const failure = () => {
      revision = undefined
      set({ port, scope, branch, book: null, unavailable: true })
    }
    const refresh = async () => {
      if (document.hidden) {
        clear()
        set(null)
        return
      }
      if (current) return
      clearTimeout(timer)
      const request = new AbortController()
      current = request
      timer = setTimeout(() => {
        request.abort()
        failure()
        current = null
        timer = setTimeout(poll, 5000)
      }, 15000)
      try {
        const response = await port.read({ branch, revision, signal: request.signal })
        if (request.signal.aborted || (response.status === 304 && revision !== undefined)) return
        if (response.status !== 200) return failure()
        // The generic readAnswer logs malformed payloads. A private book must never reach the console.
        const raw: unknown = await response.json()
        if (request.signal.aborted) return
        const result = privateEstimateAnswer.safeParse(raw)
        if (!result.success) return failure()
        revision = result.data.revision
        set({ port, scope, branch, book: result.data.book, unavailable: false })
      } catch {
        if (!request.signal.aborted) failure()
      } finally {
        if (current === request) {
          clearTimeout(timer)
          current = null
          timer = setTimeout(poll, 5000)
        }
      }
    }
    function poll() { void refresh() }
    poll()
    window.addEventListener('focus', poll)
    document.addEventListener('visibilitychange', poll)
    return () => {
      clear()
      window.removeEventListener('focus', poll)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [port, branch, scope])
  return snapshot && snapshot.scope === scope && snapshot.port === port && snapshot.branch === branch ? snapshot : null
}
