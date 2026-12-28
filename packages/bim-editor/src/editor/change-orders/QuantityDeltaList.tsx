'use client'

import { RotateCwIcon } from 'lucide-react'
import { useState } from 'react'
import type { QuantityDeltaEvidence } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Button } from '../../ui/button'
import { Spinner } from '../../ui/spinner'
import type { QuantityDeltaState } from './useQuantityDelta'
import type { VersionEntry } from '../../contracts/building-model/branch-versions'
import { useOptionalEditorHost } from '@permitzip/bim-editor/host'

/** "What it does to quantities": loading, error with Retry, "no quantity change", or the rows. Never a price. */
export function QuantityDeltaList({ state, onRetry, onSelect, versions, projectId }: {
  readonly state: QuantityDeltaState
  readonly onRetry: () => void
  readonly onSelect?: (id: string) => boolean
  readonly versions?: readonly VersionEntry[] | null
  readonly projectId?: string
}) {
  const IssuedSheetLinks = useOptionalEditorHost()?.shell.IssuedSheetLinks
  if (state.status === 'off') return null
  if (state.status === 'loading') {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner aria-hidden /> Working out what this changes in quantities…
      </p>
    )
  }
  if (state.status === 'error') {
    return (
      <Alert variant="destructive">
        <AlertTitle>The quantity change didn’t load</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-2">
          {state.message}
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RotateCwIcon aria-hidden /> Retry
          </Button>
        </AlertDescription>
      </Alert>
    )
  }
  const { changedIds, evidence, reviewDeltas: deltas } = state.read
  if (deltas.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {changedIds.length === 0 ? 'Nothing changed in this range.' : `${changedIds.length} element${changedIds.length === 1 ? '' : 's'} changed, with no change in quantities.`}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-muted-foreground">
        What this changes in quantities ({changedIds.length} element{changedIds.length === 1 ? '' : 's'} changed):
      </p>
      <p className="text-xs text-muted-foreground">
        {evidence ? `Model revision ${evidence.from} → ${evidence.to}. Values below are measured at those revisions.` : 'Current Main → current branch. These values can change as either model is edited.'}
      </p>
      {evidence && projectId && IssuedSheetLinks ? versions?.map((entry) => entry.kind === 'issued' && (entry.revision === evidence.from || entry.revision === evidence.to) ? (
        <details key={entry.key} className="text-xs">
          <summary className="cursor-pointer">Issued set at revision {entry.revision} · {entry.label}</summary>
          <p className="text-muted-foreground">These are the issued pages for this revision. An element may not appear in the set.</p>
          <IssuedSheetLinks modelRef={projectId} issueId={entry.set.issueId} />
        </details>
      ) : null) : null}
      <ul aria-label="Quantity change" className="flex flex-col gap-0.5 text-sm">
        {deltas.map((d) => <QuantityReviewRow key={JSON.stringify([d.group, d.measure, d.classId, d.work])} row={d} onSelect={onSelect} />)}
      </ul>
    </div>
  )
}

const CONTRIBUTOR_PAGE = 30

function QuantityReviewRow({ row, onSelect }: { readonly row: QuantityDeltaEvidence; readonly onSelect?: (id: string) => boolean }) {
  const [open, setOpen] = useState(false)
  const [limit, setLimit] = useState(CONTRIBUTOR_PAGE)
  const contributors = row.contributors ?? []
  return <li>
    <details className="rounded-md border px-2 py-1" onToggle={(event) => {
      setOpen(event.currentTarget.open)
      if (!event.currentTarget.open) setLimit(CONTRIBUTOR_PAGE)
    }}>
      <summary className="cursor-pointer">{row.label} <span className="text-xs text-muted-foreground">· {row.measure.replace(/^qto\./, '').replaceAll('_', ' ')}</span></summary>
      {open && <>
        <ul className="space-y-1 py-1">
          {contributors.slice(0, limit).map((c) => (
            <li key={c.elementId} className="flex flex-wrap items-center gap-x-2 text-xs">
              <span className="break-all font-mono">{c.elementId}</span>
              <span>{c.before} → {c.after} {row.unit}</span>
              {!c.existsBefore ? <span>Added</span> : null}
              {!c.existsAfter ? <span>Removed</span> : null}
              {onSelect && c.existsAfter ? <Button size="sm" variant="link" onClick={() => onSelect(c.elementId)}>Select in current model</Button> : null}
              {c.changedHostedIds.length > 0 ? <span className="basis-full break-all text-muted-foreground">Changed hosted elements · {c.changedHostedIds.join(', ')}</span> : null}
            </li>
          ))}
        </ul>
        {limit < contributors.length ? <Button size="sm" variant="ghost" onClick={() => setLimit(limit + CONTRIBUTOR_PAGE)}>Show more ({contributors.length - limit} remaining)</Button> : null}
      </>}
    </details>
  </li>
}
