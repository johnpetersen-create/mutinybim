// SPDX-License-Identifier: Apache-2.0
'use client'

import { useEffect, useState } from 'react'
import { Crosshair, RotateCcw, Save } from 'lucide-react'
import {
  DEFAULT_SITE,
  describePlanOrientation,
  normalizeAngleDeg,
  siteOf,
  type Command,
  type ModelState,
  type SiteFrame,
} from '@permitzip/bim-kernel'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'

const QUICK_ANGLES = [0, 45, 90, 180, -90, -45] as const

function parseAngle(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : null
}

/**
 * Build an undoable `set_true_north` kernel command when either `trueNorthDeg`
 * or `planNorthLabel` differs from `before`, or return `null` if unchanged.
 */
export function buildSiteOrientationCommand(
  before: Pick<SiteFrame, 'trueNorthDeg' | 'planNorthLabel'>,
  nextAngleDeg: number,
  nextPlanNorthLabel: string,
): Command | null {
  if (!Number.isFinite(nextAngleDeg)) return null
  const normalizedAngle = normalizeAngleDeg(nextAngleDeg)
  const trimmedLabel = nextPlanNorthLabel.trim()
  const beforeLabel = before.planNorthLabel?.trim() ?? ''
  const angleChanged = normalizedAngle !== normalizeAngleDeg(before.trueNorthDeg)
  const labelChanged = trimmedLabel !== beforeLabel
  if (!angleChanged && !labelChanged) return null
  return {
    type: 'set_true_north',
    ...(angleChanged ? { angleDeg: normalizedAngle } : {}),
    ...(labelChanged ? { planNorthLabel: trimmedLabel === '' ? null : trimmedLabel } : {}),
  }
}

export interface SiteOrientationControlProps {
  /** Model to read `siteOf(model)` from when `site` is not passed directly. */
  readonly model?: ModelState | null
  /** Explicit site frame (takes precedence over `model` when provided). */
  readonly site?: Pick<SiteFrame, 'trueNorthDeg' | 'planNorthLabel'>
  readonly canEdit?: boolean
  readonly blockedReason?: string | null
  readonly onDispatch?: (command: Command, label: string) => Promise<string | null | void> | string | null | void
  /** Optional interactive two-point picker callback (used in CoordinatesDialog). */
  readonly onPickTrueNorth?: () => void
  /** Controlled true-north degree string (used when embedded inside an outer form). */
  readonly angleValue?: string
  readonly onAngleChange?: (value: string) => void
  /** Controlled plan-north label string (used when embedded inside an outer form). */
  readonly labelValue?: string
  readonly onLabelChange?: (value: string) => void
  /** Hide the standalone Save button when an outer form owns submission. */
  readonly hideSaveButton?: boolean
  /** Compact layout for narrow side rails. */
  readonly compact?: boolean
  /** Optional testid override for the angle input (defaults to `site-true-north-input`). */
  readonly angleTestId?: string
}

/**
 * Human-editable Plan North / True North orientation control with live SVG
 * compass preview. Edits `trueNorthDeg` (degrees clockwise from Plan North to
 * True North) and `planNorthLabel` and dispatches `set_true_north`.
 */
export function SiteOrientationControl({
  model,
  site: siteProp,
  canEdit = true,
  blockedReason = null,
  onDispatch,
  onPickTrueNorth,
  angleValue,
  onAngleChange,
  labelValue,
  onLabelChange,
  hideSaveButton = false,
  compact = false,
  angleTestId = 'site-true-north-input',
}: SiteOrientationControlProps) {
  const site: Pick<SiteFrame, 'trueNorthDeg' | 'planNorthLabel'> =
    siteProp ?? (model ? siteOf(model) : DEFAULT_SITE)

  const [internalAngle, setInternalAngle] = useState<string>(() => String(site.trueNorthDeg))
  const [internalLabel, setInternalLabel] = useState<string>(() => site.planNorthLabel ?? '')
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  useEffect(() => {
    if (angleValue === undefined) setInternalAngle(String(site.trueNorthDeg))
  }, [angleValue, site.trueNorthDeg])

  useEffect(() => {
    if (labelValue === undefined) setInternalLabel(site.planNorthLabel ?? '')
  }, [labelValue, site.planNorthLabel])

  const angleText = angleValue ?? internalAngle
  const labelText = labelValue ?? internalLabel

  const setAngle = (next: string) => {
    setError(null)
    setStatus(null)
    if (onAngleChange) onAngleChange(next)
    else setInternalAngle(next)
  }

  const setLabel = (next: string) => {
    setError(null)
    setStatus(null)
    if (onLabelChange) onLabelChange(next)
    else setInternalLabel(next)
  }

  const parsedAngle = parseAngle(angleText)
  const previewAngle = parsedAngle !== null ? normalizeAngleDeg(parsedAngle) : normalizeAngleDeg(site.trueNorthDeg)
  const trimmedLabel = labelText.trim()
  const bearing = describePlanOrientation(0, {
    trueNorthDeg: previewAngle,
    ...(trimmedLabel ? { planNorthLabel: trimmedLabel } : {}),
  })
  const pendingCommand =
    parsedAngle !== null ? buildSiteOrientationCommand(site, parsedAngle, labelText) : null
  const editable = canEdit && blockedReason === null && (hideSaveButton || Boolean(onDispatch))

  const handleSave = async () => {
    if (!onDispatch || !editable) return
    if (parsedAngle === null) {
      setError('Enter a numeric angle in degrees (clockwise from Plan North to True North).')
      return
    }
    const cmd = buildSiteOrientationCommand(site, parsedAngle, labelText)
    if (!cmd) return
    setError(null)
    setStatus(null)
    try {
      const refusal = await onDispatch(cmd, 'set true north and plan north label')
      if (typeof refusal === 'string' && refusal.length > 0) {
        setError(refusal)
      } else {
        setStatus(`Saved orientation (${previewAngle}° CW).`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save orientation.')
    }
  }

  const compassSize = compact ? 84 : 104
  const rad = (previewAngle * Math.PI) / 180
  const arcR = 20
  const arcEndX = 56 + Math.sin(rad) * arcR
  const arcEndY = 56 - Math.cos(rad) * arcR
  const largeArc = Math.abs(previewAngle) > 180 ? 1 : 0
  const sweepFlag = previewAngle >= 0 ? 1 : 0

  return (
    <div className="flex flex-col gap-2.5" data-testid="site-orientation-control">
      <div className={compact ? 'flex items-center gap-2.5' : 'flex flex-wrap items-center gap-4'}>
        {/* Live SVG Plan North vs True North compass preview */}
        <svg
          width={compassSize}
          height={compassSize}
          viewBox="0 0 112 112"
          role="img"
          aria-label={`Compass preview: True North ${previewAngle} degrees clockwise from ${trimmedLabel || 'Plan North'}`}
          className="shrink-0 rounded-md border border-border bg-muted/40"
          data-testid="site-orientation-compass"
        >
          {/* Outer compass dial & cardinal ticks */}
          <circle cx={56} cy={56} r={44} className="fill-background stroke-border" strokeWidth={1.2} />
          {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => {
            const a = (deg * Math.PI) / 180
            const rIn = deg % 90 === 0 ? 37 : 40
            return (
              <line
                key={deg}
                x1={56 + Math.sin(a) * rIn}
                y1={56 - Math.cos(a) * rIn}
                x2={56 + Math.sin(a) * 44}
                y2={56 - Math.cos(a) * 44}
                className="stroke-border"
                strokeWidth={deg % 90 === 0 ? 1.2 : 0.8}
              />
            )
          })}

          {/* Plan North reference (+Y up, dashed) */}
          <line x1={56} y1={56} x2={56} y2={20} className="stroke-muted-foreground" strokeWidth={1.2} strokeDasharray="3 2" />
          <text x={56} y={14} textAnchor="middle" className="fill-muted-foreground text-[8px] font-medium">
            PN
          </text>

          {/* Rotation sweep arc when rotated */}
          {Math.abs(previewAngle) > 0.05 && Math.abs(previewAngle) < 179.95 ? (
            <path
              d={`M 56 ${56 - arcR} A ${arcR} ${arcR} 0 ${largeArc} ${sweepFlag} ${arcEndX.toFixed(2)} ${arcEndY.toFixed(2)}`}
              className="fill-none stroke-danger-600/70"
              strokeWidth={1.2}
            />
          ) : null}

          {/* True North pointer rotated clockwise by previewAngle */}
          <g transform={`rotate(${previewAngle} 56 56)`} data-testid="site-orientation-needle">
            <line x1={56} y1={72} x2={56} y2={22} className="stroke-danger-600" strokeWidth={1.8} />
            <path d="M 56 15 L 61 27 L 56 24 L 51 27 Z" className="fill-danger-600" />
            <circle cx={56} cy={56} r={3} className="fill-background stroke-danger-600" strokeWidth={1.4} />
          </g>
        </svg>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="text-[11px] tabular-nums" data-testid="site-orientation-bearing">
              {bearing.displayLabel}
            </Badge>
            {bearing.isRotatedFromTrueNorth ? (
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {previewAngle > 0 ? `+${previewAngle}°` : `${previewAngle}°`} CW
              </span>
            ) : (
              <span className="text-[11px] text-muted-foreground">Aligned with True North</span>
            )}
          </div>

          <div className={compact ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-2 gap-2'}>
            <Field>
              <FieldLabel htmlFor="bm-site-true-north" className="text-xs">
                True North (° CW from Plan North)
              </FieldLabel>
              <Input
                id="bm-site-true-north"
                inputMode="decimal"
                value={angleText}
                disabled={!editable}
                onChange={(e) => setAngle(e.target.value)}
                data-testid={angleTestId}
                className="h-8 text-xs tabular-nums"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="bm-site-plan-north-label" className="text-xs">
                Plan North label
              </FieldLabel>
              <Input
                id="bm-site-plan-north-label"
                placeholder="Plan North (e.g. Street North)"
                value={labelText}
                disabled={!editable}
                maxLength={80}
                onChange={(e) => setLabel(e.target.value)}
                data-testid="site-plan-north-label-input"
                className="h-8 text-xs"
              />
            </Field>
          </div>
        </div>
      </div>

      {/* Quick angle presets & optional interactive pick */}
      <div className="flex flex-wrap items-center gap-1">
        {QUICK_ANGLES.map((deg) => (
          <Button
            key={deg}
            type="button"
            size="sm"
            variant={previewAngle === deg ? 'secondary' : 'outline'}
            className="h-6 px-2 text-[11px] tabular-nums"
            disabled={!editable}
            onClick={() => setAngle(String(deg))}
            data-testid={`site-north-preset-${deg}`}
          >
            {deg}°
          </Button>
        ))}
        {onPickTrueNorth ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-auto h-7 text-xs"
            disabled={!editable}
            onClick={onPickTrueNorth}
            data-testid="coord-pick-north"
          >
            <Crosshair data-icon="inline-start" className="h-3.5 w-3.5" />
            Pick two points in the view
          </Button>
        ) : null}
        {!hideSaveButton && onDispatch ? (
          <div className="ml-auto flex items-center gap-1">
            {pendingCommand ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  setAngle(String(site.trueNorthDeg))
                  setLabel(site.planNorthLabel ?? '')
                }}
              >
                <RotateCcw data-icon="inline-start" className="h-3 w-3" />
                Reset
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs"
              disabled={!editable || pendingCommand === null}
              title={blockedReason ?? (pendingCommand === null ? 'No orientation changes to save.' : undefined)}
              onClick={() => void handleSave()}
              data-testid="site-orientation-save"
            >
              <Save data-icon="inline-start" className="h-3.5 w-3.5" />
              Save orientation
            </Button>
          </div>
        ) : null}
      </div>

      {parsedAngle === null && angleText.trim() !== '' ? (
        <FieldDescription className="text-xs text-danger-600" role="alert">
          Enter a finite angle in degrees.
        </FieldDescription>
      ) : null}
      {error ? (
        <FieldDescription className="text-xs text-danger-600" role="alert" data-testid="site-orientation-error">
          {error}
        </FieldDescription>
      ) : null}
      {status ? (
        <FieldDescription className="text-xs text-success-700" role="status" data-testid="site-orientation-status">
          {status}
        </FieldDescription>
      ) : null}
    </div>
  )
}
