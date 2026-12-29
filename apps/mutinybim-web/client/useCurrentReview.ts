import { useEffect, useMemo, useState } from 'react'
import { z } from 'zod'
import { readAnswer } from '@permitzip/bim-editor/contracts/read-answer'

// The editor can switch copies without reloading the original review page.
// Keep view and sheet navigation, but never restore a decision on a plain copy.
export function onReviewRoute(location: { pathname: string; search: string }, modelId: string, branchId: string, approvalId: string) {
  const path = '/m/' + encodeURIComponent(modelId)
  const params = new URLSearchParams(location.search)
  return (location.pathname === path || location.pathname === path + '/') &&
    params.getAll('branch').length === 1 && params.get('branch') === branchId &&
    params.getAll('approval').length === 1 && params.get('approval') === approvalId
}

const reviewAnswer = z.looseObject({ current: z.boolean() })
export function useCurrentReview(reviewUrl: string, version?: string) {
  // A prior answer cannot authorize even the first render of a different copy.
  // Revisiting the old copy after a switch also needs a fresh check.
  const copy = useMemo(() => ({ reviewUrl, version }), [reviewUrl, version])
  type Status = 'pending' | 'current' | 'retrying' | 'lost'
  const [answer, setAnswer] = useState<{ copy: typeof copy, status: Status }>()
  useEffect(() => {
    if (!copy.version) return
    const expected = copy.version
    const setState = (status: Status) => setAnswer({ copy, status })
    let pending: AbortController | undefined
    let timer: number | undefined
    function pause() {
      pending?.abort()
      pending = undefined
      window.clearTimeout(timer)
    }
    function check() {
      void refresh()
    }
    async function refresh(retry = false) {
      pause()
      if (document.hidden || !navigator.onLine) {
        setState('pending')
        return
      }
      const controller = new AbortController()
      pending = controller
      timer = window.setTimeout(() => controller.abort(), 8000)
      let ok = false
      try {
        const response = await fetch(copy.reviewUrl, {
          headers: { 'x-approval-version': expected }, redirect: 'error', credentials: 'same-origin',
          cache: 'no-store', signal: controller.signal,
        })
        ok = response.status === 200 && (await readAnswer(response, reviewAnswer, 'check this review')).current
      } catch { /* No decision controls without a fresh check. */ }
      // A new check, hidden tab or unmount supersedes this request. Only our
      // own deadline may trigger a retry, never a refusal or stale revision.
      if (pending !== controller) return
      window.clearTimeout(timer)
      pending = undefined
      if (controller.signal.aborted) {
        if (!retry) {
          setState('retrying')
          timer = window.setTimeout(() => { void refresh(true) }, 2000)
          return
        }
        ok = false
      }
      setState(ok ? 'current' : 'lost')
      if (ok) timer = window.setTimeout(check, 10000)
    }
    check()
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    window.addEventListener('offline', check)
    return () => {
      pause()
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
      window.removeEventListener('offline', check)
    }
  }, [copy])
  return answer?.copy === copy ? answer.status : 'pending'
}
