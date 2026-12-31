'use client'

import { useState } from 'react'
import type { quantityHandoff } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Badge, Button, Input } from '@permitzip/bim-ui'
import type { SubmitCommand } from '../views-sheets/types'

type Handoff = ReturnType<typeof quantityHandoff>
type DuplicatePair = Handoff['referenceDuplicates']['pairs'][number]

const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 })

function formatValue(value: number, unit: 'm' | 'm2'): string {
  return `${numberFormat.format(value)} ${unit === 'm2' ? 'm²' : 'm'}`
}

function formatPct(ratio: number): string {
  return `${Math.round(ratio * 100)}%`
}

function reasonLabel(reason: 'uncalibrated' | 'missing_host_plane' | 'unregistered_underlay' | 'inset_region' | 'stale_measurement'): string {
  switch (reason) {
    case 'uncalibrated':
      return 'uncalibrated'
    case 'missing_host_plane':
      return 'missing host plane'
    case 'unregistered_underlay':
      return 'unregistered sheet'
    case 'inset_region':
      return 'inset scale region (not registered to model space)'
    case 'stale_measurement':
      return 'stale measurement'
  }
}

export function ReferenceDuplicatesPanel({
  report,
  submit,
  editBlocked,
  disabled,
}: {
  readonly report: Handoff
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
  readonly disabled: boolean
}) {
  const { referenceDuplicates: dups, referenceSummary: summary } = report
  const [reasons, setReasons] = useState<Readonly<Record<string, string>>>({})
  const [reviewers, setReviewers] = useState<Readonly<Record<string, string>>>({})
  const [error, setError] = useState<string | null>(null)

  const hasContent =
    dups.pairs.length > 0 ||
    dups.unregisteredUnderlays.length > 0 ||
    dups.notComparedMeasurements.length > 0 ||
    report.pdfMeasurements.length > 0

  if (!hasContent) return null

  const readOnly = Boolean(editBlocked) || disabled

  function decide(
    pair: DuplicatePair,
    mode: 'keep_first' | 'keep_second' | 'keep_both' | 'reopen',
  ) {
    setError(null)
    const reason = (reasons[pair.pairId] ?? '').trim()
    if (!reason) {
      setError('Enter a reason before recording a duplicate decision.')
      return
    }
    const decidedBy = (reviewers[pair.pairId] ?? '').trim()
    const first = { underlayId: pair.first.underlayId, measurementId: pair.first.measurementId }
    const second = { underlayId: pair.second.underlayId, measurementId: pair.second.measurementId }

    const command =
      mode === 'reopen'
        ? {
            type: 'decide_reference_duplicate' as const,
            first,
            second,
            decision: 'reopen' as const,
            reason,
          }
        : mode === 'keep_both'
          ? {
              type: 'decide_reference_duplicate' as const,
              first,
              second,
              decision: 'keep_both' as const,
              reason,
              ...(decidedBy ? { decidedBy } : {}),
              expectedBasisDigest: pair.basisDigest,
            }
          : {
              type: 'decide_reference_duplicate' as const,
              first,
              second,
              decision: 'count_primary' as const,
              primary: mode === 'keep_first' ? first : second,
              reason,
              ...(decidedBy ? { decidedBy } : {}),
              expectedBasisDigest: pair.basisDigest,
            }

    const refused = submit(command, 'Decide cross-sheet PDF duplicate')
    if (refused) {
      setError(refused)
    } else {
      setReasons((prev) => ({ ...prev, [pair.pairId]: '' }))
    }
  }

  return (
    <section
      aria-label="Cross-sheet PDF duplicates"
      data-testid="reference-duplicates-panel"
      className="space-y-3 rounded-md border bg-card p-3 text-card-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-foreground">Cross-sheet PDF duplicates</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {dups.unresolvedCount > 0 ? (
            <Badge variant="destructive" data-testid="duplicates-unresolved-badge">
              {dups.unresolvedCount} unresolved duplicate{dups.unresolvedCount === 1 ? '' : 's'}
            </Badge>
          ) : null}
          {dups.staleDecisionCount > 0 ? (
            <Badge variant="destructive" data-testid="duplicates-stale-badge">
              {dups.staleDecisionCount} stale decision{dups.staleDecisionCount === 1 ? '' : 's'}
            </Badge>
          ) : null}
          {dups.resolvedCount > 0 ? (
            <Badge variant="secondary" data-testid="duplicates-resolved-badge">
              {dups.resolvedCount} resolved
            </Badge>
          ) : null}
          {dups.unregisteredUnderlays.length > 0 ? (
            <Badge variant="outline" data-testid="duplicates-unregistered-badge">
              {dups.unregisteredUnderlays.length} unregistered sheet{dups.unregisteredUnderlays.length === 1 ? '' : 's'}
            </Badge>
          ) : null}
          {dups.pairs.length === 0 && dups.complete && dups.comparedUnderlayIds.length > 0 ? (
            <Badge variant="secondary" data-testid="duplicates-clear-badge">
              No cross-sheet overlaps
            </Badge>
          ) : null}
        </div>
      </div>

      <p className="text-xs text-muted-foreground" data-testid="reference-active-totals">
        Active PDF evidence totals (separate from native model quantities):{' '}
        <strong className="font-medium text-foreground">{numberFormat.format(summary.active.areaM2)} m²</strong> area ·{' '}
        <strong className="font-medium text-foreground">{numberFormat.format(summary.active.lengthM)} m</strong> length
        {summary.excludedByDuplicateDecision.count > 0
          ? ` · ${summary.excludedByDuplicateDecision.count} excluded by duplicate decision`
          : ''}
      </p>

      {error ? (
        <Alert variant="destructive" data-testid="duplicates-error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {!dups.complete ? (
        <Alert data-testid="duplicates-incomplete-warning">
          <AlertDescription className="space-y-1 text-xs">
            <p className="font-medium text-foreground">
              Not all PDF measurements could be checked for cross-sheet overlap. Do not assume zero duplicates for the items below:
            </p>
            {dups.unregisteredUnderlays.length > 0 ? (
              <ul className="list-disc pl-4">
                {dups.unregisteredUnderlays.map((u) => (
                  <li key={u.underlayId}>
                    {u.name}
                    {u.page !== undefined ? ` (page ${u.page})` : ''} — {reasonLabel(u.reason)}
                  </li>
                ))}
              </ul>
            ) : null}
            {dups.notComparedMeasurements.length > 0 ? (
              <ul className="list-disc pl-4">
                {dups.notComparedMeasurements.map((m) => (
                  <li key={`${m.underlayId}:${m.measurementId}`}>
                    {m.label} on {m.underlayName} — {reasonLabel(m.reason)}
                  </li>
                ))}
              </ul>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {dups.pairs.length > 0 ? (
        <ul className="space-y-2.5" data-testid="duplicates-pair-list">
          {dups.pairs.map((pair) => {
            const reasonValue = reasons[pair.pairId] ?? ''
            const reviewerValue = reviewers[pair.pairId] ?? ''
            const canDecide = !readOnly && reasonValue.trim().length > 0
            return (
              <li
                key={pair.pairId}
                data-testid={`duplicate-pair-${pair.pairId}`}
                className="space-y-2 rounded-md border bg-muted/30 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    Overlapping {pair.kind}: {formatValue(pair.overlapValue, pair.overlapUnit)} ({formatPct(pair.overlapRatio)} of smaller)
                  </span>
                  <Badge variant={pair.status === 'resolved' ? 'secondary' : 'destructive'} data-testid="duplicate-pair-status">
                    {pair.status}
                  </Badge>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="rounded border bg-background p-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-foreground">{pair.first.label}</span>
                      {pair.first.excluded ? <Badge variant="outline">Excluded</Badge> : null}
                    </div>
                    <p className="text-muted-foreground">
                      {pair.first.underlayName} · p.{pair.first.page} · {formatValue(pair.first.value, pair.first.unit)} · {pair.first.status}
                    </p>
                  </div>
                  <div className="rounded border bg-background p-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-foreground">{pair.second.label}</span>
                      {pair.second.excluded ? <Badge variant="outline">Excluded</Badge> : null}
                    </div>
                    <p className="text-muted-foreground">
                      {pair.second.underlayName} · p.{pair.second.page} · {formatValue(pair.second.value, pair.second.unit)} · {pair.second.status}
                    </p>
                  </div>
                </div>

                {pair.decision ? (
                  <p className="text-muted-foreground" data-testid="duplicate-pair-decision-note">
                    <span className="font-medium text-foreground">
                      {pair.decision.validity === 'stale' ? 'Stale decision (no longer applied): ' : 'Recorded decision: '}
                    </span>
                    {pair.decision.decision === 'keep_both' ? 'Keep both' : 'Keep primary & exclude duplicate'} — {pair.decision.reason}
                    {pair.decision.decidedBy ? ` (${pair.decision.decidedBy})` : ''}
                    {pair.decision.citation ? ` · ${pair.decision.citation}` : ''}
                  </p>
                ) : (
                  <p className="text-muted-foreground">
                    Unresolved overlap: both measurements remain in active PDF totals until a person decides which to count.
                  </p>
                )}

                {!editBlocked ? (
                  <div className="space-y-2 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        aria-label={`Decision reason for ${pair.first.label} vs ${pair.second.label}`}
                        placeholder="Reason for decision (required)"
                        className="min-w-48 flex-1"
                        maxLength={400}
                        disabled={readOnly}
                        value={reasonValue}
                        onChange={(e) => setReasons((prev) => ({ ...prev, [pair.pairId]: e.target.value }))}
                      />
                      <Input
                        aria-label={`Reviewer for ${pair.first.label} vs ${pair.second.label}`}
                        placeholder="Reviewer (optional)"
                        className="w-40"
                        maxLength={120}
                        disabled={readOnly}
                        value={reviewerValue}
                        onChange={(e) => setReviewers((prev) => ({ ...prev, [pair.pairId]: e.target.value }))}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!canDecide}
                        onClick={() => decide(pair, 'keep_first')}
                      >
                        Keep {pair.first.label}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!canDecide}
                        onClick={() => decide(pair, 'keep_second')}
                      >
                        Keep {pair.second.label}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!canDecide}
                        onClick={() => decide(pair, 'keep_both')}
                      >
                        Keep both
                      </Button>
                      {pair.decision ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!canDecide}
                          onClick={() => decide(pair, 'reopen')}
                        >
                          Reopen
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
