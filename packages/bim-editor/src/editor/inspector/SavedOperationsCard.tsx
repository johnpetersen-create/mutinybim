'use client'

import { useMemo } from 'react'
import { lengthText, unitSystemOf, type ModelState, type PartInstance } from '@permitzip/bim-kernel'
import { evaluateModelSavedOperations, type SavedOperationEvaluation } from '@permitzip/bim-lint'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'

interface Props {
  readonly model: ModelState | null
  readonly part: PartInstance
  readonly onSelect?: (ids: readonly string[]) => void
}

const STATUS_BADGE = {
  clear: { label: 'Clear', variant: 'secondary' as const },
  blocked: { label: 'Blocked', variant: 'destructive' as const },
  unchecked: { label: 'Unchecked', variant: 'outline' as const },
}

function OperationRow({
  evaluation,
  model,
  onSelect,
}: {
  evaluation: SavedOperationEvaluation
  model: ModelState
  onSelect?: (ids: readonly string[]) => void
}) {
  const units = unitSystemOf(model)
  const badge = STATUS_BADGE[evaluation.status]
  const blockerIds = [
    ...new Set([
      evaluation.partId,
      ...evaluation.blockers.flatMap((b) => (b.elementId ? [b.elementId] : [])),
    ]),
  ]

  return (
    <div
      className="space-y-2 rounded border p-2 text-xs"
      data-testid="saved-operation-item"
      data-operation-id={evaluation.operationId}
      data-operation-status={evaluation.status}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium break-words">{evaluation.operationName}</span>
        <Badge variant={badge.variant} data-testid="saved-operation-status">
          {evaluation.status === 'blocked' && evaluation.blockedStepNumber !== null
            ? `Blocked at step ${evaluation.blockedStepNumber}`
            : badge.label}
        </Badge>
      </div>

      <ol className="space-y-1 pl-4 list-decimal text-muted-foreground">
        {evaluation.steps.map((step) => (
          <li
            key={step.stepIndex}
            className={step.status === 'blocked' ? 'text-destructive font-medium' : undefined}
          >
            <span>
              {step.label} ({lengthText(step.distanceMm, units)})
            </span>
            {step.removedElementIds.length > 0 && (
              <span> · clears {step.removedElementIds.length}</span>
            )}
            {step.blockers.length > 0 && (
              <span> — blocked by {step.blockers.map((b) => b.name).join(', ')}</span>
            )}
          </li>
        ))}
      </ol>

      {evaluation.uncheckedReasons.length > 0 && (
        <ul className="space-y-0.5 text-muted-foreground" data-testid="saved-operation-unchecked">
          {evaluation.uncheckedReasons.map((reason, idx) => (
            <li key={idx}>{reason}</li>
          ))}
        </ul>
      )}

      {evaluation.status === 'blocked' && onSelect && blockerIds.length > 1 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="saved-operation-select-blocker"
          onClick={() => onSelect(blockerIds)}
        >
          Select subject &amp; blocker
        </Button>
      )}
    </div>
  )
}

export function SavedOperationsCard({ model, part, onSelect }: Props) {
  const evaluations = useMemo(
    () => (model && part.savedOperations?.length ? evaluateModelSavedOperations(model, { partId: part.id }) : []),
    [model, part.id, part.savedOperations],
  )

  if (!model || !part.savedOperations?.length) return null

  return (
    <section
      aria-label="Saved operations"
      className="space-y-2 rounded-md border p-3 text-sm"
      data-testid="saved-operations-card"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Saved operations</h3>
        <span className="text-xs text-muted-foreground">{evaluations.length}</span>
      </div>
      <div className="space-y-2">
        {evaluations.map((ev) => (
          <OperationRow key={ev.operationId} evaluation={ev} model={model} onSelect={onSelect} />
        ))}
      </div>
    </section>
  )
}
