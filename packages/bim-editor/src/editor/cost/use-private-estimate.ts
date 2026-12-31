// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { privateEstimateAnswer, type PrivatePriceBook } from '@permitzip/bim-editor-contracts/bim/cost-source/private-book'

type Port = EditorDataHost['privateEstimate']
interface Snapshot {
  port: Port
  branch: string
  book: PrivatePriceBook | null
  unavailable: boolean
}

/** Only the current host can authorize the read. Never report response bodies or validation errors. */
export function usePrivateEstimate(port: Port, branch: string | null) {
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
      set({ port, branch, book: null, unavailable: true })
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
        set({ port, branch, book: result.data.book, unavailable: false })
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
  }, [port, branch])
  return snapshot && snapshot.port === port && snapshot.branch === branch ? snapshot : null
}
