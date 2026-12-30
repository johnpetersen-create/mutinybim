'use client'

import { useEffect, useMemo, useReducer, useState, type ReactNode } from 'react'
import {
  SURFACE_COVERAGE_TARGETS_FEATURE,
  organizationOf,
  unitSystemOf,
  type ModelState,
  type SurfaceCoverageConfirmation,
  type Vec2,
} from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Badge, Button, Input, Label, NativeSelect } from '@permitzip/bim-ui'
import { Checkbox } from '../../ui/checkbox'
import { ShieldCheck, ShieldAlert, X } from 'lucide-react'
import type { WorkflowServices } from '../contributions/types'
import {
  buildFinishCoverageApplyCommand,
  finishCoverageFinishesOnLevel,
  finishCoverageRoomsOnLevel,
  formatCoverageArea,
  previewFinishCoverageEdit,
  type CoverageGapHighlight,
} from './finish-coverage-preview'

type ToScreen = (p: Vec2) => { readonly x: number; readonly y: number } | null

interface Props {
  readonly model: ModelState
  readonly levelId: string
  readonly services: Pick<WorkflowServices, 'submit' | 'notify' | 'editBlocked' | 'serverFeatures' | 'view3d' | 'planPointOnScreen'>
  readonly close: () => void
}

function svgPath(points: readonly Vec2[], toScreen: ToScreen): string | null {
  const parts: string[] = []
  for (const p of points) {
    const s = toScreen(p)
    if (!s) return null
    parts.push(`${parts.length === 0 ? 'M' : 'L'}${s.x.toFixed(1)} ${s.y.toFixed(1)}`)
  }
  return parts.length >= 3 ? `${parts.join(' ')} Z` : null
}

function PlanCoverageHighlightSvg({
  targetOutline,
  finishOutlines,
  gaps,
  toScreen,
  viewer,
}: {
  readonly targetOutline: readonly Vec2[] | null
  readonly finishOutlines: readonly { readonly id: string; readonly outline: readonly Vec2[] }[]
  readonly gaps: readonly CoverageGapHighlight[]
  readonly toScreen: ToScreen
  readonly viewer: WorkflowServices['view3d']
}): ReactNode {
  const [, repaint] = useReducer((n: number) => n + 1, 0)
  useEffect(() => viewer?.onProjectionChange(repaint), [viewer])

  const targetPath = targetOutline ? svgPath(targetOutline, toScreen) : null
  if (!targetPath && gaps.length === 0 && finishOutlines.length === 0) return null

  return (
    <svg
      className="pointer-events-none absolute inset-0 size-full overflow-hidden"
      aria-hidden
      data-testid="finish-coverage-plan-overlay"
      data-gap-count={gaps.length}
    >
      {targetPath && (
        <path
          d={targetPath}
          className="fill-primary/5 stroke-primary"
          strokeWidth={2}
          strokeDasharray="6 4"
          data-testid="finish-coverage-target-outline"
        />
      )}
      {finishOutlines.map((piece) => {
        const d = svgPath(piece.outline, toScreen)
        if (!d) return null
        return (
          <path
            key={piece.id}
            d={d}
            className="fill-info-500/10 stroke-info-500"
            strokeWidth={1.5}
            data-testid="finish-coverage-proposed-finish"
            data-finish-id={piece.id}
          />
        )
      })}
      {gaps.map((gap, index) => {
        const d = svgPath(gap.outline, toScreen)
        const labelAt = toScreen(gap.centroid)
        if (!d) return null
        return (
          <g key={index} data-testid="finish-coverage-gap-region">
            <path d={d} className="fill-destructive/35 stroke-destructive" strokeWidth={2.5} />
            {labelAt && (
              <text
                x={labelAt.x}
                y={labelAt.y}
                textAnchor="middle"
                paintOrder="stroke"
                strokeWidth={4}
                className="fill-destructive stroke-background text-xs font-semibold"
                data-testid="finish-coverage-gap-label"
              >
                {gap.areaLabel}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

/**
 * Interactive floor-finish coverage plan preview and server-side guard workflow.
 * Evaluates the proposed final geometry and union of selected finishes in the
 * chosen phase, highlights uncovered areas directly on the plan, asks for an
 * explicit target when none is confirmed, and binds any intentional exclusion
 * confirmation to the preview's digest.
 */
export function FinishCoverageOverlay({ model, levelId, services, close }: Props): ReactNode {
  const org = useMemo(() => organizationOf(model), [model])
  const units = unitSystemOf(model)
  const rooms = useMemo(() => finishCoverageRoomsOnLevel(model, levelId), [model, levelId])
  const finishes = useMemo(() => finishCoverageFinishesOnLevel(model, levelId), [model, levelId])
  const configuredTargets = org.surfaceCoverageTargets
  const guardSupported = !services.serverFeatures || services.serverFeatures.includes(SURFACE_COVERAGE_TARGETS_FEATURE)

  // Start unconfirmed unless a configured target already exists on the model; never guess a room or infer from fixtures.
  const [selection, setSelection] = useState<string>(() => (configuredTargets[0] ? `target:${configuredTargets[0].entry.target.id}` : ''))
  const [phaseId, setPhaseId] = useState<string>(() => configuredTargets[0]?.entry.target.phaseId ?? org.activePhaseId)
  const [selectedFinishes, setSelectedFinishes] = useState<readonly string[]>(() => configuredTargets[0]?.entry.target.finishIds ?? [])
  const [moveFinishId, setMoveFinishId] = useState<string>(() => configuredTargets[0]?.entry.target.finishIds[0] ?? '')
  const [dxText, setDxText] = useState('0')
  const [dyText, setDyText] = useState('0')
  const [exclusionReason, setExclusionReason] = useState('')
  const [persistExclusion, setPersistExclusion] = useState(false)
  const [confirmedDigest, setConfirmedDigest] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<{ readonly tone: 'error' | 'info'; readonly text: string } | null>(null)

  const targetId = selection.startsWith('target:') ? selection.slice('target:'.length) : null
  const roomId = selection.startsWith('room:') ? selection.slice('room:'.length) : null

  const activeTarget = targetId ? (org.surfaceCoverageTargetById.get(targetId)?.entry.target ?? null) : null
  const effectivePhaseId = activeTarget ? activeTarget.phaseId : phaseId
  const effectiveFinishes = activeTarget ? activeTarget.finishIds : selectedFinishes

  const parsedDx = Number(dxText.trim() || '0')
  const parsedDy = Number(dyText.trim() || '0')
  const deltaMm = useMemo(
    () => ({
      x: parsedDx,
      y: parsedDy,
    }),
    [parsedDx, parsedDy],
  )
  const activeMoveId = effectiveFinishes.includes(moveFinishId) ? moveFinishId : (effectiveFinishes[0] ?? '')

  const preview = useMemo(
    () =>
      previewFinishCoverageEdit(
        model,
        {
          targetId,
          roomId,
          phaseId: effectivePhaseId,
          finishIds: effectiveFinishes,
          moveFinishIds: activeMoveId ? [activeMoveId] : [],
          deltaMm,
          ...(services.serverFeatures ? { serverFeatures: services.serverFeatures } : {}),
        },
        units,
      ),
    [model, targetId, roomId, effectivePhaseId, effectiveFinishes, activeMoveId, deltaMm, services.serverFeatures, units],
  )

  const currentDigest = preview.result.status === 'pass' || preview.result.status === 'fail' ? preview.result.confirmationDigest : null
  const isConfirmedForCurrentDigest = currentDigest !== null && confirmedDigest === currentDigest
  const hasDelta = deltaMm.x !== 0 || deltaMm.y !== 0
  const canApplyMove = Boolean(activeMoveId && hasDelta && !services.editBlocked && !preview.moveError && currentDigest)

  const handleSelectionChange = (next: string) => {
    setSelection(next)
    setConfirmedDigest(null)
    setFeedback(null)
    if (next.startsWith('target:')) {
      const t = org.surfaceCoverageTargetById.get(next.slice('target:'.length))?.entry.target
      if (t) {
        setPhaseId(t.phaseId)
        setSelectedFinishes(t.finishIds)
        setMoveFinishId(t.finishIds[0] ?? '')
      }
    }
  }

  const toggleFinish = (id: string) => {
    setConfirmedDigest(null)
    setFeedback(null)
    setSelectedFinishes((prev) => {
      const next = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
      if (!next.includes(moveFinishId)) setMoveFinishId(next[0] ?? '')
      return next
    })
  }

  const saveGuard = () => {
    if (!roomId || effectiveFinishes.length === 0) return
    const room = rooms.find((r) => r.id === roomId)
    const newTargetId = `cov-${roomId}-${effectivePhaseId}`
    const err = services.submit(
      {
        type: 'upsert_surface_coverage_target',
        target: {
          id: newTargetId,
          label: room ? `${room.label} finish coverage` : `${roomId} finish coverage`,
          target: { roomId },
          phaseId: effectivePhaseId,
          finishIds: [...effectiveFinishes],
        },
      },
      'Save floor-finish coverage guard',
    )
    if (err) {
      setFeedback({ tone: 'error', text: err })
      return
    }
    setSelection(`target:${newTargetId}`)
    setFeedback({ tone: 'info', text: 'Coverage guard saved. Server-side validation is now active for this target.' })
  }

  const removeGuard = () => {
    if (!activeTarget) return
    const err = services.submit(
      { type: 'delete_surface_coverage_target', targetId: activeTarget.id },
      'Remove floor-finish coverage guard',
    )
    if (err) {
      setFeedback({ tone: 'error', text: err })
      return
    }
    setSelection('roomId' in activeTarget.target ? `room:${activeTarget.target.roomId}` : '')
    setConfirmedDigest(null)
    setFeedback({ tone: 'info', text: 'Coverage guard removed.' })
  }

  const applyMove = (withConfirmation: boolean) => {
    if (!canApplyMove || (!withConfirmation && activeTarget && preview.result.status !== 'pass')) return
    let confirmation: SurfaceCoverageConfirmation | undefined
    if (withConfirmation) {
      if (!activeTarget || preview.result.status !== 'fail' || !isConfirmedForCurrentDigest || !currentDigest) return
      const trimmedReason = exclusionReason.trim()
      if (!trimmedReason) {
        setFeedback({ tone: 'error', text: 'Enter a reason before confirming an intentional exclusion.' })
        return
      }
      confirmation = {
        targetId: activeTarget.id,
        digest: currentDigest,
        exclusions: preview.gaps.map((g) => g.outline),
        persistExclusions: persistExclusion,
        reason: trimmedReason,
      }
    }
    const cmd = buildFinishCoverageApplyCommand({
      expectedRevision: model.revision,
      moveFinishIds: [activeMoveId],
      deltaMm,
      label: withConfirmation ? 'Move floor finish with confirmed exclusion' : 'Move floor finish',
      ...(confirmation ? { confirmation } : {}),
    })
    const err = services.submit(cmd, withConfirmation ? 'Move floor finish (confirmed exclusion)' : 'Move floor finish')
    if (err) {
      setFeedback({ tone: 'error', text: err })
      return
    }
    setDxText('0')
    setDyText('0')
    setConfirmedDigest(null)
    setExclusionReason('')
    setFeedback({ tone: 'info', text: withConfirmation ? 'Move submitted with the confirmed exclusion.' : 'Floor finish move submitted.' })
  }

  const statusBadge = () => {
    switch (preview.result.status) {
      case 'pass':
        return <Badge variant="secondary" data-testid="finish-coverage-status">Covered</Badge>
      case 'fail':
        return <Badge variant="destructive" data-testid="finish-coverage-status">Uncovered gap</Badge>
      case 'needs_target':
        return <Badge variant="outline" data-testid="finish-coverage-status">Target required</Badge>
      case 'not_verified':
        return <Badge variant="outline" data-testid="finish-coverage-status">Not verified</Badge>
    }
  }

  return (
    <>
      {services.planPointOnScreen && (
        <PlanCoverageHighlightSvg
          targetOutline={preview.targetOutline}
          finishOutlines={preview.finishOutlines}
          gaps={preview.gaps}
          toScreen={services.planPointOnScreen}
          viewer={services.view3d}
        />
      )}
      <aside
        className="absolute top-3 left-3 z-10 flex max-h-[92%] w-80 max-w-[90%] flex-col gap-2.5 overflow-auto rounded-lg border bg-background p-3 text-xs shadow-md"
        data-testid="finish-coverage-panel"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {preview.result.status === 'fail' ? <ShieldAlert className="size-4 text-destructive" /> : <ShieldCheck className="size-4 text-primary" />}
            <strong className="text-sm">Finish coverage</strong>
          </div>
          <div className="flex items-center gap-1.5">
            {statusBadge()}
            <Button size="sm" variant="ghost" aria-label="Close finish coverage" onClick={close}>
              <X className="size-4" />
            </Button>
          </div>
        </div>

        <Label className="flex flex-col items-stretch gap-1 text-xs">
          Confirmed target
          <NativeSelect aria-label="Confirmed target" value={selection} onChange={(e) => handleSelectionChange(e.target.value)}>
            <option value="">Choose a confirmed room or guard target…</option>
            {configuredTargets.length > 0 && (
              <optgroup label="Opted-in coverage guards">
                {configuredTargets.map(({ entry: { target } }) => (
                  <option key={target.id} value={`target:${target.id}`}>
                    {target.label ?? target.id} ({target.phaseId})
                  </option>
                ))}
              </optgroup>
            )}
            {rooms.length > 0 && (
              <optgroup label="Rooms & closed spaces on this level">
                {rooms.map((r) => (
                  <option key={r.id} value={`room:${r.id}`}>
                    {r.label}
                  </option>
                ))}
              </optgroup>
            )}
          </NativeSelect>
        </Label>

        {preview.result.status === 'needs_target' && (
          <Alert data-testid="finish-coverage-needs-target">
            <AlertDescription>{preview.result.reason}</AlertDescription>
          </Alert>
        )}

        {selection !== '' && (
          <>
            <Label className="flex flex-col items-stretch gap-1 text-xs">
              Phase
              <NativeSelect
                aria-label="Coverage phase"
                value={effectivePhaseId}
                disabled={Boolean(activeTarget)}
                onChange={(e) => {
                  setPhaseId(e.target.value)
                  setConfirmedDigest(null)
                }}
              >
                {org.phases.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.entry.name}
                  </option>
                ))}
              </NativeSelect>
            </Label>

            {!activeTarget && (
              <div className="space-y-1" data-testid="finish-coverage-finish-list">
                <div className="font-medium">Selected finish pieces</div>
                {finishes.length === 0 ? (
                  <p className="text-muted-foreground">No flat finish slabs or floor_finish areas found on this level.</p>
                ) : (
                  <div className="max-h-28 space-y-1 overflow-auto rounded border p-1.5">
                    {finishes.map((f) => (
                      <label key={f.id} className="flex cursor-pointer items-center gap-2">
                        <Checkbox checked={selectedFinishes.includes(f.id)} onCheckedChange={() => toggleFinish(f.id)} />
                        <span className="truncate">{f.label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-1.5">
              {!activeTarget && roomId && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={Boolean(services.editBlocked) || !guardSupported || effectiveFinishes.length === 0}
                  onClick={saveGuard}
                  data-testid="finish-coverage-save-guard"
                >
                  Save coverage guard
                </Button>
              )}
              {activeTarget && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={Boolean(services.editBlocked) || !guardSupported}
                  onClick={removeGuard}
                  data-testid="finish-coverage-remove-guard"
                >
                  Remove guard
                </Button>
              )}
            </div>

            {effectiveFinishes.length > 0 && (
              <div className="space-y-2 border-y py-2">
                <div className="font-medium">Plan edit preview</div>
                <Label className="flex flex-col items-stretch gap-1 text-xs">
                  Piece to shift
                  <NativeSelect aria-label="Piece to shift" value={activeMoveId} onChange={(e) => { setMoveFinishId(e.target.value); setConfirmedDigest(null) }}>
                    {effectiveFinishes.map((id) => (
                      <option key={id} value={id}>{id}</option>
                    ))}
                  </NativeSelect>
                </Label>
                <div className="grid grid-cols-2 gap-2">
                  <Label className="flex flex-col items-stretch gap-1 text-xs">
                    Shift X (mm)
                    <Input aria-label="Shift X (mm)" type="number" value={dxText} onChange={(e) => { setDxText(e.target.value); setConfirmedDigest(null) }} />
                  </Label>
                  <Label className="flex flex-col items-stretch gap-1 text-xs">
                    Shift Y (mm)
                    <Input aria-label="Shift Y (mm)" type="number" value={dyText} onChange={(e) => { setDyText(e.target.value); setConfirmedDigest(null) }} />
                  </Label>
                </div>
              </div>
            )}

            {preview.moveError && (
              <Alert variant="destructive">
                <AlertDescription>{preview.moveError}</AlertDescription>
              </Alert>
            )}

            {preview.result.status === 'not_verified' && (
              <Alert data-testid="finish-coverage-not-verified">
                <AlertDescription>{preview.result.reason}</AlertDescription>
              </Alert>
            )}

            {(preview.result.status === 'pass' || preview.result.status === 'fail') && (
              <div className="space-y-1 rounded border p-2" data-testid="finish-coverage-summary" aria-live="polite">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Expected</span>
                  <span className="font-medium">{formatCoverageArea(preview.result.expectedArea, units)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Covered (union)</span>
                  <span className="font-medium">{formatCoverageArea(preview.result.coveredArea, units)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Uncovered</span>
                  <span className={preview.result.status === 'fail' ? 'font-semibold text-destructive' : 'font-medium'}>
                    {formatCoverageArea(preview.result.uncoveredArea, units)}
                  </span>
                </div>
                {preview.gaps.length > 0 && (
                  <p className="text-muted-foreground">
                    {preview.gaps.length} uncovered {preview.gaps.length === 1 ? 'region' : 'regions'} highlighted on the plan.
                  </p>
                )}
              </div>
            )}

            {hasDelta && (
              <div className="flex flex-col gap-2">
                <Button
                  size="sm"
                  disabled={!canApplyMove || Boolean(activeTarget && preview.result.status !== 'pass')}
                  onClick={() => applyMove(false)}
                  data-testid="finish-coverage-apply-move"
                >
                  Apply move
                </Button>

                {activeTarget && preview.result.status === 'fail' && currentDigest && (
                  <div className="space-y-2 rounded border border-destructive/40 p-2" data-testid="finish-coverage-confirm-exclusion">
                    <div className="font-medium text-destructive">Confirm intentional exclusion</div>
                    <Input
                      aria-label="Exclusion reason"
                      placeholder="Reason (e.g. recessed mat well strip)"
                      value={exclusionReason}
                      onChange={(e) => setExclusionReason(e.target.value)}
                    />
                    <label className="flex cursor-pointer items-center gap-2">
                      <Checkbox checked={persistExclusion} onCheckedChange={(v: boolean | 'indeterminate') => setPersistExclusion(v === true)} />
                      <span>Save excluded strip on target</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <Checkbox
                        checked={isConfirmedForCurrentDigest}
                        onCheckedChange={(v: boolean | 'indeterminate') => setConfirmedDigest(v === true ? currentDigest : null)}
                      />
                      <span>Confirm exclusion for this exact preview</span>
                    </label>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={!canApplyMove || !isConfirmedForCurrentDigest || !exclusionReason.trim()}
                      onClick={() => applyMove(true)}
                      data-testid="finish-coverage-confirm-apply"
                    >
                      Confirm exclusion &amp; apply
                    </Button>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {feedback && (
          <Alert variant={feedback.tone === 'error' ? 'destructive' : 'default'} className="min-w-0" data-testid="finish-coverage-feedback">
            <AlertDescription className="min-w-0 break-words [overflow-wrap:anywhere]">{feedback.text}</AlertDescription>
          </Alert>
        )}
      </aside>
    </>
  )
}
