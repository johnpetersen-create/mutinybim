'use client'

import { useId, useState } from 'react'
import type { BranchRef } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle, Badge, Button, Field, FieldHint, Label, NativeSelect, Spinner } from '@permitzip/bim-ui'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { NotDeletedRecords } from '../merge/NotDeletedRecords'
import { isOpenBranch, type BranchMergeIntoReply, type MergeIntoExpect } from './useBranches'

export interface MergeIntoBranchDialogProps {
  /** The branch whose work is merged (the open branch); null: the dialog is closed. */
  readonly source: BranchRef | null
  /** Every listed branch; the target is picked from the open ones other than the source. Main is never offered. */
  readonly branches: readonly BranchRef[]
  readonly onOpenChange: (open: boolean) => void
  /** Preview (nothing saved) or apply with the heads and starts the person saw; throws an Error with words to show when refused. */
  readonly onMerge: (input: { readonly source: string; readonly target: string; readonly preview: boolean; readonly expect?: MergeIntoExpect }) => Promise<BranchMergeIntoReply>
  /** Called after a merge lands. */
  readonly onMerged?: (reply: BranchMergeIntoReply) => void
}

/** The target a branch merges into by default: its parent branch, when it has one and it is open. */
export function defaultMergeTarget(source: BranchRef, targets: readonly BranchRef[]): string {
  if (source.parentBranchId && targets.some((b) => b.branchId === source.parentBranchId)) return source.parentBranchId
  return targets[0]?.branchId ?? ''
}

/**
 * Merge into branch… (#1339): pick a target branch, preview what lands and
 * what conflicts, then merge as one revision on that branch. Main is never a
 * target here: work goes to Main only through Propose merge, which the
 * engineer of record reviews.
 */
export function MergeIntoBranchDialog(props: MergeIntoBranchDialogProps) {
  // Reopening or switching the source must not reuse an in-flight preview,
  // even when both branches have the same revision and parent.
  return <MergeSession key={props.source?.modelId} {...props} />
}

function MergeSession({ source, branches, onOpenChange, onMerge, onMerged }: MergeIntoBranchDialogProps) {
  const selectId = useId()
  const targets = source ? branches.filter((b) => isOpenBranch(b) && b.branchId !== source.branchId) : []
  const [picked, setPicked] = useState('')
  // The list can arrive after the dialog opens: until the person picks one that is listed, the default (the parent) stands.
  const target = source && targets.some((b) => b.branchId === picked) ? picked : source ? defaultMergeTarget(source, targets) : ''
  const [reply, setPreview] = useState<BranchMergeIntoReply | null>(null)
  const [busy, setBusy] = useState<'preview' | 'merge' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const destination = targets.find((b) => b.branchId === target)
  const targetName = destination?.name ?? ''
  const preview = reply && reply.source.modelId === source?.modelId && reply.target.modelId === destination?.modelId ? reply : null
  const run = (mode: 'preview' | 'merge') => {
    if (!source || !target) return
    setBusy(mode)
    setError(null)
    onMerge({
      source: source.branchId,
      target,
      preview: mode === 'preview',
      ...(mode === 'merge' && preview ? { expect: { sourceHead: preview.sourceHead, targetHead: preview.targetHead, sourceStart: preview.sourceStart, targetStart: preview.targetStart } } : {}),
    })
      .then((reply) => {
        if (mode === 'merge' && reply.status === 'merged') {
          onMerged?.(reply)
          onOpenChange(false)
          return
        }
        setPreview(reply)
      })
      .catch((err: unknown) => {
        console.error('[MergeIntoBranchDialog] merge failed', err)
        setPreview(null)
        setError(err instanceof Error ? err.message : "Couldn't merge the branch. Try again.")
      })
      .finally(() => setBusy(null))
  }

  const canMerge = preview?.status === 'preview' && preview.target.branchId === target && busy === null
  return (
    <Dialog open={source !== null} onOpenChange={onOpenChange}>
      <DialogContent data-testid="merge-into-branch-dialog"
        className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl grid-cols-1 overflow-y-auto p-4 [overflow-wrap:anywhere] sm:p-6">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle className="leading-snug">Merge into another branch</DialogTitle>
          <DialogDescription>
            Changes from <strong className="text-foreground">{source?.name}</strong> will land as one revision on the branch you choose.
          </DialogDescription>
        </DialogHeader>
        {targets.length === 0 ? (
          <Alert>
            <AlertTitle>No other open branch</AlertTitle>
            <AlertDescription>Create another branch first, or use Propose merge to send changes to Main.</AlertDescription>
          </Alert>
        ) : (
          <Field>
            <Label htmlFor={selectId}>Merge into</Label>
            <NativeSelect
              id={selectId}
              title={targetName}
              className="max-w-full truncate"
              value={target}
              disabled={busy !== null}
              onChange={(e) => {
                setPicked(e.target.value)
                setPreview(null)
                setError(null)
              }}
              data-testid="merge-into-target"
            >
              {targets.map((b) => (
                <option key={b.branchId} value={b.branchId}>
                  {b.name}
                  {b.branchId === source?.parentBranchId ? ' (its parent)' : ''}
                </option>
              ))}
            </NativeSelect>
            <FieldHint>Main isn’t listed. To send work to Main, use Propose merge.</FieldHint>
          </Field>
        )}
        {preview ? (
          <div className="flex flex-col gap-2 text-sm" data-testid="merge-into-preview" role="status">
            <div className="flex flex-wrap gap-1.5">
              <Badge variant="secondary">{preview.creates.length} new</Badge>
              <Badge variant="secondary">{preview.edits.length} changed</Badge>
              <Badge variant="secondary">{preview.deletes.length} removed</Badge>
              {preview.conflicts.length > 0 ? <Badge variant="destructive">{preview.conflicts.length} conflicts</Badge> : null}
              {preview.notDeleted?.length ? <Badge variant="outline">{preview.notDeleted.length} not removed</Badge> : null}
            </div>
            <p className="text-(--mutiny-muted)">{preview.message}</p>
            {preview.conflicts.length > 0 ? (
              <ul className="list-disc pl-4 text-xs" data-testid="merge-into-conflicts">
                {preview.conflicts.slice(0, 5).map((c) => (
                  <li key={c.elementId}>
                    <span className="font-mono">{c.elementId}</span>: {c.words}
                  </li>
                ))}
                {preview.conflicts.length > 5 ? <li>And {preview.conflicts.length - 5} more.</li> : null}
              </ul>
            ) : null}
            {preview.notDeleted?.length ? <NotDeletedRecords records={preview.notDeleted} testId="merge-into-not-deleted" /> : null}
          </div>
        ) : null}
        {error ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy === 'merge'}>
            Cancel
          </Button>
          <Button variant="outline" onClick={() => run('preview')} disabled={!target || busy !== null} data-testid="merge-into-preview-button">
            {busy === 'preview' ? <Spinner aria-hidden /> : null}
            Preview
          </Button>
          <Button onClick={() => run('merge')} disabled={!canMerge} data-testid="merge-into-confirm"
            aria-label={targetName ? `Merge changes into “${targetName}”` : 'Merge changes'}>
            {busy === 'merge' ? <Spinner aria-hidden /> : null}
            Merge changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
