'use client'

import { useState } from 'react'
import { coordinationOwnerLabel, coordinationPolicyWords, type CoordinationFieldChange } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Badge, Button, Separator } from '@permitzip/bim-ui'
import Check from 'lucide-react/icons/check'
import RefreshCw from 'lucide-react/icons/refresh-cw'
import X from 'lucide-react/icons/x'
import { toast } from 'sonner'
import type { CoordinationState } from './useCoordination'

export interface CoordinationDrawerProps {
  readonly state: CoordinationState
  readonly canEdit: boolean
  readonly busyId: string | null
  readonly onRefresh: () => void
  readonly onAcknowledge: (upToSeq: number) => Promise<void>
  readonly onDecideProposal: (proposalId: string, decision: 'confirm' | 'reject') => Promise<void>
  readonly onClose: () => void
}

type Section = 'assignments' | 'notices' | 'decisions'

function formatChange(c: CoordinationFieldChange): string {
  const name = c.field.startsWith('values.') ? c.field.slice('values.'.length) : c.field
  const fmt = (v: unknown) => (v === null || v === undefined ? 'unset' : typeof v === 'object' ? JSON.stringify(v) : String(v))
  return `${name}: ${fmt(c.previous)} → ${fmt(c.current)}`
}

function scopeTags(scope: { readonly disciplines?: readonly string[]; readonly levelIds?: readonly string[]; readonly spaceIds?: readonly string[]; readonly elementIds?: readonly string[]; readonly zoneTags?: readonly string[] }): string[] {
  return [
    ...(scope.disciplines ?? []),
    ...(scope.levelIds ?? []).map((l) => `Level: ${l}`),
    ...(scope.spaceIds ?? []).map((s) => `Space: ${s}`),
    ...(scope.zoneTags ?? []).map((z) => `Scope: ${z}`),
    ...(scope.elementIds?.length ? [`${scope.elementIds.length} element${scope.elementIds.length === 1 ? '' : 's'}`] : []),
  ]
}

export function CoordinationDrawer({ state, canEdit, busyId, onRefresh, onAcknowledge, onDecideProposal, onClose }: CoordinationDrawerProps) {
  const [section, setSection] = useState<Section>('assignments')

  if (state.status === 'unavailable') {
    return (
      <div className="flex flex-col gap-3 text-sm text-muted-foreground" data-testid="coordination-drawer">
        <p>Cross-branch coordination isn&apos;t available on this model server yet.</p>
        <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
      </div>
    )
  }

  if (state.status === 'loading') {
    return (
      <div className="flex flex-col gap-2 text-sm text-muted-foreground" data-testid="coordination-drawer">
        <p role="status">Loading cross-branch coordination…</p>
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div className="flex flex-col gap-3" data-testid="coordination-drawer">
        <Alert variant="destructive">
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={onRefresh}>Retry</Button>
          <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
        </div>
      </div>
    )
  }

  const { data } = state
  const unreadNotices = data.notices.filter((n) => n.seq > data.cursorSeq)

  const handleConfirm = async (id: string, decision: 'confirm' | 'reject') => {
    try {
      await onDecideProposal(id, decision)
      toast.success(decision === 'confirm' ? 'Project decision confirmed.' : 'Proposal rejected.')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update question proposal.')
    }
  }

  const handleAck = async () => {
    try {
      await onAcknowledge(data.latestSeq)
      toast.success('Coordination notices acknowledged.')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not acknowledge notices.')
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 text-xs" data-testid="coordination-drawer">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">Shared across readable branches</span>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" className="h-7 px-2" onClick={onRefresh} aria-label="Refresh coordination" data-testid="coordination-refresh">
            <RefreshCw className="size-3.5" aria-hidden />
          </Button>
          <Button size="sm" variant="ghost" className="h-7 px-2" onClick={onClose} aria-label="Close coordination panel" data-testid="coordination-close">
            <X className="size-3.5" aria-hidden />
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1" role="tablist" aria-label="Coordination sections">
        <Button
          size="sm"
          role="tab"
          aria-selected={section === 'assignments'}
          variant={section === 'assignments' ? 'outline' : 'ghost'}
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => setSection('assignments')}
          data-testid="coordination-tab-assignments"
        >
          Assignments
          <Badge variant="secondary" className="px-1 py-0 text-[10px]">{data.assignments.length}</Badge>
        </Button>
        <Button
          size="sm"
          role="tab"
          aria-selected={section === 'notices'}
          variant={section === 'notices' ? 'outline' : 'ghost'}
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => setSection('notices')}
          data-testid="coordination-tab-notices"
        >
          Notices
          <Badge variant={unreadNotices.length > 0 ? 'default' : 'secondary'} className="px-1 py-0 text-[10px]">{data.notices.length}</Badge>
        </Button>
        <Button
          size="sm"
          role="tab"
          aria-selected={section === 'decisions'}
          variant={section === 'decisions' ? 'outline' : 'ghost'}
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => setSection('decisions')}
          data-testid="coordination-tab-decisions"
        >
          Decisions
          <Badge variant={data.proposals.length > 0 ? 'default' : 'secondary'} className="px-1 py-0 text-[10px]">
            {data.proposals.length + data.decisions.length}
          </Badge>
        </Button>
      </div>

      <div className="rounded border border-border bg-(--mutiny-subtle) px-2.5 py-1.5 text-[11px] text-muted-foreground" data-testid="coordination-policy-summary">
        <span className="font-medium text-foreground">Permissions:</span> {coordinationPolicyWords(data.policy)}
      </div>

      <Separator />

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-0.5">
        {section === 'assignments' && (
          <>
            {data.assignments.length === 0 ? (
              <p className="text-muted-foreground">No active work assignments declared across branches.</p>
            ) : (
              data.assignments.map((a) => (
                <div key={a.id} className="flex flex-col gap-1.5 rounded border border-border bg-(--mutiny-panel) p-2.5" data-testid="coordination-assignment-card">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-medium text-foreground">{a.branchName}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Badge variant={a.role === 'lead' ? 'default' : 'secondary'} className="text-[10px]">{a.role}</Badge>
                      {a.status !== 'active' && <Badge variant="outline" className="text-[10px]">{a.status}</Badge>}
                    </div>
                  </div>
                  <p className="text-foreground">{a.summary}</p>
                  <p className="text-[11px] text-muted-foreground">Owner: {coordinationOwnerLabel(a.owner)}</p>
                  <div className="flex flex-wrap gap-1">
                    {scopeTags(a.scope).map((tag) => (
                      <Badge key={tag} variant="outline" className="text-[10px] font-normal">{tag}</Badge>
                    ))}
                  </div>
                </div>
              ))
            )}
          </>
        )}

        {section === 'notices' && (
          <>
            {unreadNotices.length > 0 && (
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">{unreadNotices.length} unread notice{unreadNotices.length === 1 ? '' : 's'}</span>
                <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busyId === 'ack'} onClick={() => void handleAck()} data-testid="coordination-ack-all">
                  Mark read
                </Button>
              </div>
            )}
            {data.notices.length === 0 ? (
              <p className="text-muted-foreground">No cross-branch change notices recorded.</p>
            ) : (
              [...data.notices].reverse().map((n) => (
                <div key={n.id} className="flex flex-col gap-1 rounded border border-border bg-(--mutiny-panel) p-2.5" data-testid="coordination-notice-card">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">{n.sourceBranchName}{n.sourceRevision !== undefined ? ` · Rev ${n.sourceRevision}` : ''}</span>
                    <div className="flex items-center gap-1">
                      {n.seq > data.cursorSeq && <Badge variant="default" className="text-[10px]">unread</Badge>}
                      <Badge variant="secondary" className="text-[10px]">{n.inferred ? 'inferred' : n.kind.replace(/_/g, ' ')}</Badge>
                    </div>
                  </div>
                  <p className="text-foreground">{n.summary}</p>
                  {n.changes && n.changes.length > 0 && (
                    <ul className="list-disc pl-4 text-[11px] text-muted-foreground">
                      {n.changes.map((c, idx) => (
                        <li key={`${n.id}-${idx}`}>{formatChange(c)}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))
            )}
            {data.dependencies.length > 0 && (
              <>
                <Separator />
                <span className="font-medium text-foreground">Recorded dependencies ({data.dependencies.length})</span>
                {data.dependencies.map((d) => (
                  <div key={d.id} className="flex flex-col gap-1 rounded border border-border bg-(--mutiny-panel) p-2" data-testid="coordination-dependency-card">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground">{d.branchName} → {d.target.elementId}</span>
                      <span className="flex gap-1">
                        {(d.status === 'stale' || !d.unchecked) && <Badge variant={d.status === 'stale' ? 'destructive' : 'secondary'} className="text-[10px]">{d.status}</Badge>}
                        {d.unchecked && <Badge variant="outline" className="text-[10px]">unchecked</Badge>}
                      </span>
                    </div>
                    <p className="text-muted-foreground">{d.assumption}</p>
                    {d.differences && (
                      <ul className="list-disc pl-4 text-[11px] text-muted-foreground">
                        {d.differences.flatMap((from) => from.changes.map((c) => (
                          <li key={`${from.sourceBranchId}-${c.field}`}>{`${from.sourceBranchName}: ${formatChange(c)}`}</li>
                        )))}
                      </ul>
                    )}
                  </div>
                ))}
              </>
            )}
          </>
        )}

        {section === 'decisions' && (
          <>
            <span className="font-medium text-foreground">Pending confirmation ({data.proposals.length})</span>
            {data.proposals.length === 0 ? (
              <p className="text-muted-foreground">No proposed question resolutions waiting for confirmation.</p>
            ) : (
              data.proposals.map((p) => (
                <div key={p.id} className="flex flex-col gap-1.5 rounded border border-border bg-(--mutiny-panel) p-2.5" data-testid="coordination-proposal-card">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">{p.questionNumber ?? p.questionId}</span>
                    <Badge variant="default" className="text-[10px]">pending</Badge>
                  </div>
                  <p className="text-foreground">{p.proposedAnswer}</p>
                  <p className="text-[11px] text-muted-foreground">Proposed from {p.sourceBranchName} by {coordinationOwnerLabel(p.proposedBy)}</p>
                  <div className="flex flex-col gap-1 rounded bg-(--mutiny-subtle) p-1.5 text-[11px]">
                    {p.sources.map((s, idx) => (
                      <div key={`${p.id}-src-${idx}`}>
                        <span className="font-medium text-foreground">{s.kind}: {s.title}</span>{' '}
                        <span className="text-muted-foreground">({s.reference})</span>
                        {s.excerpt && <p className="italic text-muted-foreground">&ldquo;{s.excerpt}&rdquo;</p>}
                      </div>
                    ))}
                  </div>
                  {canEdit && (
                    <div className="flex gap-2 pt-1">
                      <Button
                        size="sm"
                        className="h-7 gap-1 px-2 text-xs"
                        disabled={busyId === p.id}
                        onClick={() => void handleConfirm(p.id, 'confirm')}
                        data-testid={`coordination-confirm-${p.id}`}
                      >
                        <Check className="size-3.5" aria-hidden /> Confirm decision
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        disabled={busyId === p.id}
                        onClick={() => void handleConfirm(p.id, 'reject')}
                        data-testid={`coordination-reject-${p.id}`}
                      >
                        Reject
                      </Button>
                    </div>
                  )}
                </div>
              ))
            )}

            <Separator />
            <span className="font-medium text-foreground">Confirmed project decisions ({data.decisions.length})</span>
            {data.decisions.length === 0 ? (
              <p className="text-muted-foreground">No confirmed project decisions yet.</p>
            ) : (
              data.decisions.map((d) => (
                <div key={d.id} className="flex flex-col gap-1 rounded border border-border bg-(--mutiny-panel) p-2.5" data-testid="coordination-decision-card">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">{d.questionNumber ?? d.questionId}</span>
                    <Badge variant="secondary" className="text-[10px]">confirmed</Badge>
                  </div>
                  <p className="text-foreground">{d.proposedAnswer}</p>
                  {d.confirmedBy && (
                    <p className="text-[11px] text-muted-foreground">
                      Confirmed by {d.confirmedBy.displayName ?? d.confirmedBy.accountId}
                    </p>
                  )}
                </div>
              ))
            )}
          </>
        )}
      </div>
    </div>
  )
}
