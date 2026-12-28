'use client'

import { useState } from 'react'
import { AlertTriangle, FileWarning, Scale, ShieldAlert } from 'lucide-react'
import { isDeterminationRecord, type Command, type ModelState } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'

/**
 * Governance impact banner for pending agent/script merges across standalone
 * MutinyBIM, BYO-AI (Grok/OpenAI/Anthropic), and the host app.
 *
 * Surfaces three independent governance checks on a pending merge:
 *   1. `self_clashes`     — hard/soft self-clashes introduced by the change
 *   2. `decision_impacts` — active prior determinations affected by the change,
 *                           with a 1-click "Supersede prior decision" action
 *   3. `detail_impacts`   — linked drafting/detail views that may now be stale
 */

export interface GovernanceSelfClashItem {
  readonly id?: string
  readonly rule?: string
  readonly severity?: 'error' | 'warning' | 'info'
  readonly message: string
  readonly elementIds?: readonly string[]
}

export interface GovernanceDecisionImpact {
  readonly id: string
  readonly kind?: 'determination' | 'rule' | 'requirement_state'
  readonly subjectId: string
  readonly key: string
  readonly title: string
  readonly status?: string
  readonly publicNote?: string
  readonly superseded?: boolean
  readonly supersededBy?: string
}

export interface GovernanceDetailImpact {
  readonly viewId: string
  readonly viewName: string
  readonly matchedElementIds?: readonly string[]
  readonly matchedSystemIds?: readonly string[]
  readonly deletedElementIds?: readonly string[]
  readonly notice: string
}

export interface GovernanceImpactData {
  readonly self_clashes?: readonly GovernanceSelfClashItem[]
  readonly decision_impacts?: readonly GovernanceDecisionImpact[]
  readonly detail_impacts?: readonly GovernanceDetailImpact[]
  /** CamelCase aliases matching `@permitzip/bim-script` output shapes directly. */
  readonly selfClashes?: readonly GovernanceSelfClashItem[]
  readonly decisionImpacts?: readonly GovernanceDecisionImpact[]
  readonly detailImpacts?: readonly GovernanceDetailImpact[]
}

export interface GovernanceImpactBannerProps {
  readonly impacts: GovernanceImpactData | null | undefined
  /** Called when the reviewer clicks "Supersede prior decision" on an impacted determination. */
  readonly onSupersedeDecision?: (impact: GovernanceDecisionImpact) => void | Promise<void>
  /** Optional callback to select clashing or impacted model elements. */
  readonly onSelectElements?: (ids: readonly string[]) => void
  /** Optional callback to open a stale linked detail view. */
  readonly onOpenView?: (viewId: string) => void
  /** Optional open model + command submit fallback for standalone 1-click supersede. */
  readonly model?: ModelState | null
  readonly submit?: (command: Command, undoLabel: string) => string | null
  readonly actorName?: string
  readonly busy?: boolean
}

function normalizedImpacts(data: GovernanceImpactData | null | undefined): {
  readonly selfClashes: readonly GovernanceSelfClashItem[]
  readonly decisionImpacts: readonly GovernanceDecisionImpact[]
  readonly detailImpacts: readonly GovernanceDetailImpact[]
} {
  if (!data) return { selfClashes: [], decisionImpacts: [], detailImpacts: [] }
  return {
    selfClashes: data.self_clashes ?? data.selfClashes ?? [],
    decisionImpacts: data.decision_impacts ?? data.decisionImpacts ?? [],
    detailImpacts: data.detail_impacts ?? data.detailImpacts ?? [],
  }
}

export function hasGovernanceImpacts(data: GovernanceImpactData | null | undefined): boolean {
  const { selfClashes, decisionImpacts, detailImpacts } = normalizedImpacts(data)
  return selfClashes.length > 0 || decisionImpacts.length > 0 || detailImpacts.length > 0
}

export function GovernanceImpactBanner({
  impacts,
  onSupersedeDecision,
  onSelectElements,
  onOpenView,
  model = null,
  submit,
  actorName = 'Reviewer',
  busy = false,
}: GovernanceImpactBannerProps) {
  const { selfClashes, decisionImpacts, detailImpacts } = normalizedImpacts(impacts)
  const [supersededIds, setSupersededIds] = useState<ReadonlySet<string>>(() => new Set())
  const [workingId, setWorkingId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  if (selfClashes.length === 0 && decisionImpacts.length === 0 && detailImpacts.length === 0) {
    return null
  }

  const handleSupersede = async (impact: GovernanceDecisionImpact) => {
    setActionError(null)
    setWorkingId(impact.id)
    try {
      if (onSupersedeDecision) {
        await onSupersedeDecision(impact)
        setSupersededIds((prev) => new Set([...prev, impact.id]))
        return
      }
      if (submit && model) {
        const existing = model.elements[impact.id]
        const det = existing && isDeterminationRecord(existing) ? existing.determination : null
        const newDeterminationId = `${impact.id}:superseded:${Date.now()}`
        const confidence: 'high' | 'medium' | 'low' =
          det?.confidence === 'low' ? 'low' : det?.confidence === 'medium' ? 'medium' : 'high'
        const refusal = submit(
          {
            type: 'supersede_determination',
            determinationId: impact.id,
            newDeterminationId,
            value: det?.value ?? impact.title,
            ...(det?.unit ? { unit: det.unit } : {}),
            ...(det?.title ? { title: det.title } : { title: impact.title }),
            reasoning: `Superseded prior decision "${impact.title}" during merge review.`,
            decidedBy: actorName,
            decidedAt: new Date().toISOString(),
            confidence,
          },
          `Supersede decision ${impact.title}`,
        )
        if (refusal) {
          setActionError(refusal)
          return
        }
        setSupersededIds((prev) => new Set([...prev, impact.id]))
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not supersede prior decision.')
    } finally {
      setWorkingId(null)
    }
  }

  const canSupersede = Boolean(onSupersedeDecision || (submit && model))

  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="governance-impact-banner">
      {actionError ? (
        <Alert variant="destructive" data-testid="governance-action-error">
          <AlertDescription className="text-xs">{actionError}</AlertDescription>
        </Alert>
      ) : null}

      {selfClashes.length > 0 ? (
        <Alert variant="destructive" data-testid="governance-self-clashes">
          <ShieldAlert className="size-4" aria-hidden />
          <AlertTitle className="flex flex-wrap items-center gap-2 text-xs font-medium">
            <span>Self-clashes detected</span>
            <Badge variant="destructive" data-testid="governance-self-clashes-count">
              {selfClashes.length} {selfClashes.length === 1 ? 'self-clash' : 'self-clashes'}
            </Badge>
          </AlertTitle>
          <AlertDescription>
            <ul className="mt-1 flex flex-col gap-1 text-xs">
              {selfClashes.slice(0, 6).map(({ id, message, elementIds }, idx) => (
                <li key={id ?? `self-clash-${idx}`} className="flex flex-wrap items-center justify-between gap-2">
                  <span>{message}</span>
                  {onSelectElements && elementIds && elementIds.length > 0 ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onSelectElements(elementIds)}
                      data-testid="governance-self-clash-select"
                    >
                      Select
                    </Button>
                  ) : null}
                </li>
              ))}
              {selfClashes.length > 6 ? (
                <li className="text-muted-foreground">+{selfClashes.length - 6} more self-clashes</li>
              ) : null}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      {decisionImpacts.length > 0 ? (
        <Alert data-testid="governance-decision-impacts">
          <Scale className="size-4" aria-hidden />
          <AlertTitle className="flex flex-wrap items-center gap-2 text-xs font-medium">
            <span>Prior engineering decisions affected</span>
            <Badge variant="secondary" data-testid="governance-decision-impacts-count">
              {decisionImpacts.length}
            </Badge>
          </AlertTitle>
          <AlertDescription>
            <ul className="mt-1 flex flex-col gap-2 text-xs">
              {decisionImpacts.map((impact) => {
                const isSuperseded = Boolean(impact.superseded || supersededIds.has(impact.id))
                const isDetermination = (impact.kind ?? 'determination') === 'determination'
                return (
                  <li
                    key={impact.id}
                    className="flex flex-wrap items-start justify-between gap-2 rounded-md border p-2"
                    data-testid={`governance-decision-item-${impact.id}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{impact.title}</span>
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {impact.id}
                        </Badge>
                        {isSuperseded ? (
                          <Badge variant="secondary" data-testid={`governance-decision-superseded-${impact.id}`}>
                            Superseded
                          </Badge>
                        ) : (
                          <Badge variant="destructive">Active</Badge>
                        )}
                      </div>
                      {impact.publicNote ? (
                        <p className="mt-0.5 text-muted-foreground">{impact.publicNote}</p>
                      ) : null}
                    </div>
                    {isDetermination && !isSuperseded ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || workingId === impact.id || !canSupersede}
                        title={canSupersede ? `Supersede determination ${impact.id}` : 'Provide a supersede handler or open model to supersede this decision'}
                        onClick={() => void handleSupersede(impact)}
                        data-testid="governance-supersede-decision"
                      >
                        <AlertTriangle data-icon="inline-start" className="size-3.5" aria-hidden />
                        Supersede prior decision
                      </Button>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      {detailImpacts.length > 0 ? (
        <Alert data-testid="governance-detail-impacts">
          <FileWarning className="size-4" aria-hidden />
          <AlertTitle className="flex flex-wrap items-center gap-2 text-xs font-medium">
            <span>Linked detail may be stale</span>
            <Badge variant="outline" data-testid="governance-detail-impacts-count">
              {detailImpacts.length}
            </Badge>
          </AlertTitle>
          <AlertDescription>
            <ul className="mt-1 flex flex-col gap-1.5 text-xs">
              {detailImpacts.map((detail) => (
                <li key={detail.viewId} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <span className="font-medium">{detail.viewName}</span>: {detail.notice}
                  </span>
                  {onOpenView ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onOpenView(detail.viewId)}
                      data-testid={`governance-open-detail-${detail.viewId}`}
                    >
                      Open detail
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  )
}
