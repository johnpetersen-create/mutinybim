import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { Button, Spinner } from '@permitzip/bim-ui'
import type { ApprovalAnswer, Approvals, WaitingApproval } from './approvals'

const APPROVALS_EVERY_MS = 5000
const APPROVALS_SHOWN = 2

/** Changes an outside assistant is waiting for this person to approve, shown above the model without a reload. */
export function ApprovalNotices({ approvals, modelId, modelName, onSignedOut }: { readonly approvals: Approvals; readonly modelId: string; readonly modelName: string; readonly onSignedOut: () => void }) {
  const { waiting, problem, busy, signedOut } = useSyncExternalStore(approvals.subscribe, approvals.snapshot)
  const [result, setResult] = useState<{ readonly ok: boolean; readonly words: string } | null>(null)

  useEffect(() => {
    if (signedOut) return onSignedOut()
    approvals.refresh()
    const timer = window.setInterval(approvals.refresh, APPROVALS_EVERY_MS)
    document.addEventListener('visibilitychange', approvals.refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', approvals.refresh)
    }
  }, [approvals, signedOut, onSignedOut])

  useEffect(() => {
    document.title = `${waiting.length > 0 ? `(${waiting.length}) ` : ''}${modelName} · MutinyBIM`
  }, [modelName, waiting.length])

  const answer = useCallback(
    async (item: WaitingApproval, decision: ApprovalAnswer) => {
      setResult(null)
      const ended = await approvals.answer(item.id, decision)
      // A dismissed request just leaves: there was nothing left to decide.
      if (!item.outdated || !ended.ok) setResult(ended)
    },
    [approvals],
  )

  if (waiting.length === 0 && !problem && !result) return null
  return (
    <div role="region" aria-label="Waiting for your approval" data-testid="approval-notices" data-mutiny-approval="approval-notices" className="flex flex-none flex-col gap-1.5 border-b border-(--mutiny-border) bg-(--mutiny-accent-subtle) px-3 py-2 text-sm text-(--mutiny-text)">
      {waiting.slice(0, APPROVALS_SHOWN).map((item) => (
        <div key={item.id} role="status" className="flex flex-wrap items-center gap-2" data-testid="approval-notice">
          <span className="min-w-0 flex-1 basis-64 break-words">
            <strong>{item.assistant}</strong> {item.outdated ? 'asked' : 'is waiting'} for your approval{item.modelId === modelId ? ' to change this model' : ''}: {item.title}
            {item.outdated || item.hasPlan || item.hasPicture ? (
              <span className={`block ${item.outdated ? 'text-(--mutiny-danger)' : 'text-(--mutiny-muted)'}`} data-testid="approval-why">
                {item.outdated ?? (item.hasPicture ? 'Review the attached picture before approving.' : 'Approve or decline it on the review page, after you see the before and after.')}
              </span>
            ) : null}
          </span>
          {item.here ? (
            <Button type="button" size="sm" disabled={busy !== null} onClick={() => void answer(item, 'approve')}>
              {busy === item.id ? <Spinner /> : null}
              Approve
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void answer(item, 'decline')}>
            {item.outdated ? 'Dismiss' : 'Decline'}
          </Button>
          <Button asChild variant="ghost" size="sm">
            <a href={item.href} target="_blank" rel="noopener noreferrer">
              {item.outdated ? 'See what changed' : item.hasPicture ? 'Review picture' : item.hasPlan ? 'Review before and after' : 'See exactly what changes'}
            </a>
          </Button>
        </div>
      ))}
      {waiting.length > APPROVALS_SHOWN ? (
        <a className="underline" href="/approvals" target="_blank" rel="noopener noreferrer">
          And {waiting.length - APPROVALS_SHOWN} more waiting on Approvals
        </a>
      ) : null}
      {result ? (
        <p role="status" className={`flex flex-wrap items-center gap-2 ${result.ok ? '' : 'text-(--mutiny-danger)'}`}>
          {result.words}
          <Button type="button" variant="ghost" size="sm" onClick={() => setResult(null)}>
            Dismiss
          </Button>
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-(--mutiny-danger)">
          {problem}{' '}
          <a className="underline" href="/approvals" target="_blank" rel="noopener noreferrer">
            Open Approvals
          </a>
        </p>
      ) : null}
    </div>
  )
}
