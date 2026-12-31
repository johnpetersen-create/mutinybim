'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ElementRecordDiff } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle, Badge, Button, Card, Spinner, Textarea, ToggleGroup, ToggleGroupItem } from '@permitzip/bim-ui'
import { Check, ChevronLeft, ChevronRight, ListChecks } from 'lucide-react'
import { finishShortcut } from '../input/shortcut-chords'
import { resolveProposalReviewShortcut } from './proposal-review-shortcuts'
import type { KeepPlan } from './schemas'
import type { QueuedAgentProposal } from './use-agent-proposal-queue'

/**
 * Step through a pending proposal's changes one at a time and keep or drop
 * each (#2267). Previous / Next frame the change in plan and 3D through the
 * panel's own Frame. "Apply kept changes" asks the server to check the kept
 * set first (the kernel's validation and what each kept change stands on)
 * and shows the answer; only a confirmed, passing check lands anything.
 */

const GROUPS = [
  { status: 'added', title: 'Added' },
  { status: 'modified', title: 'Changed' },
  { status: 'removed', title: 'Removed' },
] as const

const STATUS_WORD: Record<ElementRecordDiff['status'], string> = { added: 'added', modified: 'changed', removed: 'removed' }

export type KeepPlanAnswer = { readonly ok: true; readonly plan: KeepPlan } | { readonly ok: false; readonly message: string }

export interface ProposalChangeReviewProps {
  readonly proposal: QueuedAgentProposal
  /** A decision on this proposal is in flight. */
  readonly busy: boolean
  /** Frame one change in plan and 3D, and pin it for a return note. */
  readonly onFocusChange: (row: ElementRecordDiff) => void
  /** Ask the server what keeping exactly these changes would do. Lands nothing. */
  readonly onCheck: (keep: readonly string[]) => Promise<KeepPlanAnswer>
  /** Land the kept changes; the dropped ones go back to the agent with the note. */
  readonly onApplyKept: (keep: readonly string[], note: string) => void
  /** Enable keyboard review (`J`/`K` step, `Y`/`N` keep/drop). Defaults to true while mounted. */
  readonly shortcutsEnabled?: boolean
}

export function ProposalChangeReview({
  proposal,
  busy,
  onFocusChange,
  onCheck,
  onApplyKept,
  shortcutsEnabled = true,
}: ProposalChangeReviewProps) {
  const rows = useMemo(
    () => [...proposal.diff.added, ...proposal.diff.modified, ...proposal.diff.removed],
    [proposal.diff],
  )
  const rowIds = useMemo(() => rows.map((r) => r.id), [rows])
  const labelOf = useMemo(() => new Map(rows.map((r) => [r.id, r.label || r.id])), [rows])
  const [index, setIndex] = useState(0)
  const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set())
  const [checking, setChecking] = useState(false)
  const [checked, setChecked] = useState<{ key: string; answer: KeepPlanAnswer } | null>(null)
  const [note, setNote] = useState('')
  const onFocusChangeRef = useRef(onFocusChange)
  useEffect(() => {
    onFocusChangeRef.current = onFocusChange
  }, [onFocusChange])

  const clampedIndex = Math.max(0, Math.min(index, rows.length - 1))
  const current = rows[clampedIndex]

  const step = useCallback((next: number) => {
    const at = Math.max(0, Math.min(rows.length - 1, next))
    setIndex(at)
    const row = rows[at]
    if (row) onFocusChangeRef.current(row)
  }, [rows])

  const setKept = useCallback((id: string, kept: boolean) => {
    setChecked(null)
    setDropped((old) => {
      const next = new Set(old)
      if (kept) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  useEffect(() => {
    if (!shortcutsEnabled || rows.length === 0) return
    const onKeyDown = (event: KeyboardEvent) => {
      const intent = resolveProposalReviewShortcut(event, {
        open: shortcutsEnabled,
        busy,
        rowIds,
        currentIndex: clampedIndex,
      })
      if (!intent) return
      finishShortcut(event)
      if (intent.type === 'step') {
        if (intent.changed) step(intent.index)
      } else {
        setKept(intent.id, intent.type === 'keep')
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [shortcutsEnabled, busy, rows.length, rowIds, clampedIndex, step, setKept])

  if (!current) return null
  const keep = rows.filter((r) => !dropped.has(r.id)).map((r) => r.id)
  const keptCount = keep.length
  // A reviewer can change the selection or receive a new head while the check is in flight.
  const checkKey = JSON.stringify([proposal.modelId, proposal.id, proposal.reviewVersion, proposal.currentRevision, keep])
  const answer = checked?.key === checkKey ? checked.answer : null

  const check = async () => {
    setChecking(true)
    try {
      setChecked({ key: checkKey, answer: await onCheck(keep) })
    } finally {
      setChecking(false)
    }
  }

  const plan = answer?.ok ? answer.plan : null
  return (
    <Card className="gap-2 p-2.5 text-xs" data-testid="proposal-change-review" aria-label="Review each change">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 font-medium">
          <ListChecks className="size-3.5 text-(--mutiny-muted)" aria-hidden />
          Review each change
        </span>
        <Badge variant={keptCount === rows.length ? 'secondary' : 'default'} data-testid="proposal-kept-count">
          {keptCount} of {rows.length} kept
        </Badge>
      </div>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-(--mutiny-muted)" data-testid="proposal-review-shortcuts-hint">
        <span className="inline-flex items-center gap-1">
          <kbd className="rounded border border-(--mutiny-border) bg-(--mutiny-field) px-1 font-mono text-[10px] text-(--mutiny-text)">J</kbd>
          <span>/</span>
          <kbd className="rounded border border-(--mutiny-border) bg-(--mutiny-field) px-1 font-mono text-[10px] text-(--mutiny-text)">K</kbd>
          <span>step</span>
        </span>
        <span aria-hidden>·</span>
        <span className="inline-flex items-center gap-1">
          <kbd className="rounded border border-(--mutiny-border) bg-(--mutiny-field) px-1 font-mono text-[10px] text-(--mutiny-text)">Y</kbd>
          <span>keep</span>
        </span>
        <span aria-hidden>·</span>
        <span className="inline-flex items-center gap-1">
          <kbd className="rounded border border-(--mutiny-border) bg-(--mutiny-field) px-1 font-mono text-[10px] text-(--mutiny-text)">N</kbd>
          <span>drop</span>
        </span>
      </p>

      <div className="flex flex-col gap-1.5" data-testid="proposal-change-groups">
        {GROUPS.map(({ status, title }) => {
          const group = rows.filter((r) => r.status === status)
          if (group.length === 0) return null
          return (
            <div key={status} className="flex flex-col gap-0.5">
              <span className="text-[11px] font-medium text-(--mutiny-muted)">{title} ({group.length})</span>
              {group.map((row) => {
                const at = rows.indexOf(row)
                const isCurrent = row.id === current.id
                const isKept = !dropped.has(row.id)
                return (
                  <Button
                    key={row.id}
                    type="button"
                    size="sm"
                    variant={isCurrent ? 'outline' : 'ghost'}
                    aria-current={isCurrent ? 'step' : undefined}
                    className="h-auto justify-between gap-2 px-1.5 py-1 text-left text-xs font-normal"
                    onClick={() => step(at)}
                    data-testid={`proposal-change-${row.id}`}
                  >
                    <span className={isKept ? 'min-w-0 truncate' : 'min-w-0 truncate text-(--mutiny-muted) line-through'}>{row.label || row.id}</span>
                    <Badge variant={isKept ? 'secondary' : 'outline'} className="shrink-0 text-[10px]">{isKept ? 'Keep' : 'Drop'}</Badge>
                  </Button>
                )
              })}
            </div>
          )
        })}
      </div>

      <div className="flex flex-col gap-1.5 border-t border-(--mutiny-border) pt-2" data-testid="proposal-current-change">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-(--mutiny-muted)" data-testid="proposal-change-position">
            Change {rows.indexOf(current) + 1} of {rows.length} · {STATUS_WORD[current.status]} · {current.kind}
          </span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              aria-label="Previous change"
              aria-keyshortcuts="K"
              title="Previous change (K)"
              disabled={clampedIndex <= 0}
              onClick={() => step(clampedIndex - 1)}
              data-testid="proposal-change-prev"
            >
              <ChevronLeft aria-hidden />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              aria-label="Next change"
              aria-keyshortcuts="J"
              title="Next change (J)"
              disabled={clampedIndex >= rows.length - 1}
              onClick={() => step(clampedIndex + 1)}
              data-testid="proposal-change-next"
            >
              <ChevronRight aria-hidden />
            </Button>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <strong className="min-w-0 truncate text-xs font-semibold">{current.label || current.id}</strong>
          <ToggleGroup
            type="single"
            value={dropped.has(current.id) ? 'drop' : 'keep'}
            onValueChange={(value) => { if (value) setKept(current.id, value === 'keep') }}
            aria-label={`Keep or drop ${current.label || current.id}`}
            disabled={busy}
          >
            <ToggleGroupItem value="keep" className="w-auto px-2 text-xs" aria-keyshortcuts="Y" title="Keep change (Y)" data-testid="proposal-change-keep">Keep</ToggleGroupItem>
            <ToggleGroupItem value="drop" className="w-auto px-2 text-xs" aria-keyshortcuts="N" title="Drop change (N)" data-testid="proposal-change-drop">Drop</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <code className="text-[11px] text-(--mutiny-muted)">{current.id}</code>
        {current.fields.length > 0 ? (
          <ul className="space-y-0.5 text-[11px]" data-testid="proposal-change-fields">
            {current.fields.map((f) => (
              <li key={f.path} className="break-words">
                <span className="font-medium">{f.path}</span>:{' '}
                <span className="text-(--mutiny-muted) line-through">{f.before}</span> →{' '}
                <span>{f.after}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[11px] text-(--mutiny-muted)">
            {current.status === 'added' ? 'A new element.' : current.status === 'removed' ? 'Removed from the model.' : 'No field changes to list.'}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5 border-t border-(--mutiny-border) pt-2">
        {answer && !answer.ok ? (
          <Alert variant="destructive" data-testid="proposal-keep-refused">
            <AlertTitle>Can't check the kept changes</AlertTitle>
            <AlertDescription>{answer.message}</AlertDescription>
          </Alert>
        ) : plan && !plan.ok ? (
          <Alert variant="destructive" data-testid="proposal-keep-refused">
            <AlertTitle>Kept changes can't be applied on their own</AlertTitle>
            <AlertDescription>
              {plan.missingDependencies.length > 0 ? (
                <ul className="space-y-0.5">
                  {plan.missingDependencies.map((d) => (
                    <li key={`${d.kept}>${d.needs}`}>
                      {labelOf.get(d.kept) ?? d.kept} needs {labelOf.get(d.needs) ?? d.needs}, which is dropped. Keep both or drop both.
                    </li>
                  ))}
                </ul>
              ) : plan.problem}
            </AlertDescription>
          </Alert>
        ) : plan?.ok ? (
          <Alert data-testid="proposal-keep-ready">
            <AlertTitle>{plan.same ? 'Every change is kept' : `${plan.kept.length} of ${rows.length} changes are ready`}</AlertTitle>
            <AlertDescription>
              {plan.same
                ? 'This is the same as approving the whole proposal.'
                : 'The kept changes passed the model checks and land in one revision. The dropped changes go back to the agent.'}
            </AlertDescription>
          </Alert>
        ) : null}
        {plan?.ok && !plan.same ? (
          <Textarea
            value={note}
            disabled={busy}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional note for the agent about the dropped changes…"
            rows={2}
            className="text-xs"
            data-testid="proposal-keep-note"
          />
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
          {plan?.ok ? (
            <>
              <Button type="button" size="sm" disabled={busy} onClick={() => onApplyKept(plan.kept, note)} data-testid="proposal-keep-confirm">
                {busy ? <Spinner /> : <Check aria-hidden />}
                {plan.same ? 'Approve & apply all' : `Apply ${plan.kept.length} kept`}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setChecked(null)}>Cancel</Button>
            </>
          ) : (
            <Button type="button" size="sm" variant="outline" disabled={busy || checking || keptCount === 0} onClick={() => void check()} data-testid="proposal-keep-apply">
              {checking ? <Spinner /> : <ListChecks aria-hidden />}
              Apply kept changes
            </Button>
          )}
          {keptCount === 0 ? <span className="text-[11px] text-(--mutiny-muted)">Nothing kept. Decline the proposal instead.</span> : null}
        </div>
      </div>
    </Card>
  )
}
