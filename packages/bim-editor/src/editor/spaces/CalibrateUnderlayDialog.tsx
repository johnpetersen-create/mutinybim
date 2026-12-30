'use client'

import { useEffect, useState } from 'react'
import {
  parseDrawingScale,
  referenceRegionScaleText,
  solveAnisotropicScale,
  type Command,
  type DrawingUnderlay,
  type Vec2,
} from '@permitzip/bim-kernel'
import { parseToSI, PROFILE_US_FEET_INCHES } from '@permitzip/bim-units'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Skeleton } from '../../ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/tabs'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { ReferencePageCanvas } from './ReferencePageCanvas'
import { useUnderlayPageFrom } from './use-underlays'
import type { UnderlayPageInfo } from '../../contracts/bim/underlays/formats'

interface Props {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly projectId: string
  readonly underlay: DrawingUnderlay | null
  /** Where the first picked point lands in the model (the plan's centre, or the model origin). */
  readonly modelAt: Vec2
  readonly submit: (command: Command, undoLabel: string) => string | null
  readonly verifiedPage?: { readonly value: UnderlayPageInfo; readonly digest: string }
}

/** A typed distance in feet and inches (24'-0", 24', 288") as millimetres, or why not. */
export function distanceMm(text: string): number | string {
  if (text.trim() === '') return 'Type the real distance between the two points, such as 24\'-0".'
  try {
    const mm = parseToSI(text, 'length', PROFILE_US_FEET_INCHES) * 1000
    return mm > 0 ? mm : 'The distance has to be more than zero.'
  } catch (err) {
    console.error('[CalibrateUnderlayDialog] reading the distance failed', { text, err })
    return `"${text}" isn't a length this can read. Try 24'-0" or 7.3 m.`
  }
}

type CalibrateTab = 'points' | 'stretched' | 'scale'
type AxisPickTarget = 'x' | 'y' | 'diag'

/**
 * Set a drawing's scale (F3): pick two points on the page that are a known
 * distance apart (both ends of a dimension string) and type that distance,
 * calibrate independent X and Y axes for a stretched scan (with optional
 * diagonal check), or type the printed scale. Until then tracing over it is
 * off, and the panel says so.
 */
export function CalibrateUnderlayDialog({ open, onOpenChange, projectId, underlay, modelAt, submit, verifiedPage }: Props) {
  const { page: loaded } = useUnderlayPageFrom(useEditorHost().data.underlays, projectId, open && !verifiedPage ? underlay : null)
  const page = verifiedPage ? { state: 'ready' as const, value: verifiedPage.value } : loaded
  const [points, setPoints] = useState<Vec2[]>([])
  const [distance, setDistance] = useState('')
  const [xPoints, setXPoints] = useState<Vec2[]>([])
  const [yPoints, setYPoints] = useState<Vec2[]>([])
  const [diagPoints, setDiagPoints] = useState<Vec2[]>([])
  const [xDistance, setXDistance] = useState('')
  const [yDistance, setYDistance] = useState('')
  const [useDiagonal, setUseDiagonal] = useState(false)
  const [diagDistance, setDiagDistance] = useState('')
  const [diagToleranceMm, setDiagToleranceMm] = useState('')
  const [pickTarget, setPickTarget] = useState<AxisPickTarget>('x')
  const [scale, setScale] = useState(`1/8" = 1'-0"`)
  const [tab, setTab] = useState<CalibrateTab>('points')
  const [refusal, setRefusal] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setPoints([])
      setDistance('')
      setXPoints([])
      setYPoints([])
      setDiagPoints([])
      setXDistance('')
      setYDistance('')
      setUseDiagonal(false)
      setDiagDistance('')
      setDiagToleranceMm('')
      setPickTarget('x')
      setRefusal(null)
    }
  }, [open, underlay?.id])

  if (!underlay || !page) return null
  const pick = (p: Vec2) => {
    setPoints((prev) => (prev.length >= 2 ? [p] : [...prev, p]))
  }

  const pickStretched = (p: Vec2) => {
    if (pickTarget === 'x') {
      const next = xPoints.length >= 2 ? [p] : [...xPoints, p]
      setXPoints(next)
      if (next.length === 2 && yPoints.length < 2) setPickTarget('y')
    } else if (pickTarget === 'y') {
      const next = yPoints.length >= 2 ? [p] : [...yPoints, p]
      setYPoints(next)
      if (next.length === 2 && useDiagonal && diagPoints.length < 2) setPickTarget('diag')
    } else {
      setDiagPoints((prev) => (prev.length >= 2 ? [p] : [...prev, p]))
    }
  }

  const parsedDistance = distanceMm(distance)
  const pointsReason = points.length < 2 ? `Click ${points.length === 0 ? 'two points' : 'the second point'} on the drawing.` : typeof parsedDistance === 'string' ? parsedDistance : null

  const parsedX = distanceMm(xDistance)
  const parsedY = distanceMm(yDistance)
  const parsedDiag = useDiagonal ? distanceMm(diagDistance) : null
  const parsedDiagTol = useDiagonal && diagToleranceMm.trim() !== '' ? Number(diagToleranceMm) : undefined
  const [xA, xB] = xPoints
  const [yA, yB] = yPoints
  const [dA, dB] = diagPoints
  const stretchedSolved =
    xA &&
    xB &&
    yA &&
    yB &&
    typeof parsedX === 'number' &&
    typeof parsedY === 'number' &&
    (!useDiagonal || (dA && dB && typeof parsedDiag === 'number'))
      ? solveAnisotropicScale(
          { a: xA, b: xB, distanceMm: parsedX },
          { a: yA, b: yB, distanceMm: parsedY },
          useDiagonal && dA && dB && typeof parsedDiag === 'number'
            ? { a: dA, b: dB, distanceMm: parsedDiag, ...(parsedDiagTol !== undefined ? { toleranceMm: parsedDiagTol } : {}) }
            : undefined,
        )
      : null

  const stretchedReason =
    xPoints.length < 2
      ? `Pick ${2 - xPoints.length} horizontal (X) point${xPoints.length === 1 ? '' : 's'} on the drawing.`
      : typeof parsedX === 'string'
        ? `Horizontal (X): ${parsedX}`
        : yPoints.length < 2
          ? `Pick ${2 - yPoints.length} vertical (Y) point${yPoints.length === 1 ? '' : 's'} on the drawing.`
          : typeof parsedY === 'string'
            ? `Vertical (Y): ${parsedY}`
            : useDiagonal && diagPoints.length < 2
              ? `Pick ${2 - diagPoints.length} diagonal check point${diagPoints.length === 1 ? '' : 's'} on the drawing.`
              : useDiagonal && typeof parsedDiag === 'string'
                ? `Diagonal: ${parsedDiag}`
                : typeof stretchedSolved === 'string'
                  ? stretchedSolved
                  : null

  const scaleReason = parseDrawingScale(scale) === null ? 'Write the scale as printed, such as 1/8" = 1\'-0" or 1:100.' : null
  const reason = underlay.locked
    ? `${underlay.source.name} is locked. Unlock it in the Spaces panel to change its scale.`
    : tab === 'points'
      ? pointsReason
      : tab === 'stretched'
        ? stretchedReason
        : scaleReason

  const save = () => {
    if (reason) return
    let calibration: Extract<Command, { type: 'calibrate_underlay' }>['calibration']
    if (tab === 'points' && points[0] && points[1] && typeof parsedDistance === 'number') {
      calibration = { method: 'two_points', a: points[0], b: points[1], distanceMm: parsedDistance }
    } else if (tab === 'stretched' && xPoints[0] && xPoints[1] && yPoints[0] && yPoints[1] && typeof parsedX === 'number' && typeof parsedY === 'number') {
      calibration = {
        method: 'two_points',
        a: xPoints[0],
        b: xPoints[1],
        distanceMm: parsedX,
        calibrationY: { a: yPoints[0], b: yPoints[1], distanceMm: parsedY },
        ...(useDiagonal && diagPoints[0] && diagPoints[1] && typeof parsedDiag === 'number'
          ? { diagonal: { a: diagPoints[0], b: diagPoints[1], distanceMm: parsedDiag, ...(parsedDiagTol !== undefined && Number.isFinite(parsedDiagTol) ? { toleranceMm: parsedDiagTol } : {}) } }
          : {}),
      }
    } else {
      calibration = { method: 'stated_scale', scale }
    }
    const refused = submit(
      {
        type: 'calibrate_underlay',
        underlayId: underlay.id,
        calibration,
        ...(verifiedPage ? { expectedDigest: verifiedPage.digest } : {}),
        ...(underlay.calibration ? {} : { modelAt }),
      },
      tab === 'stretched' ? 'Set stretched drawing scale' : 'Set drawing scale',
    )
    if (refused) {
      setRefusal(refused)
      return
    }
    onOpenChange(false)
  }

  const stretchPct =
    stretchedSolved && typeof stretchedSolved !== 'string'
      ? ((stretchedSolved.mmPerUnitY / stretchedSolved.mmPerUnit - 1) * 100).toFixed(2)
      : null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[95dvh] grid-cols-1 overflow-y-auto sm:max-w-3xl" data-testid="calibrate-underlay-dialog">
        <DialogHeader>
          <DialogTitle>Set the scale of {underlay.source.name}</DialogTitle>
          <DialogDescription>Tracing over it stays off until it has a scale, so spaces come out the right size.</DialogDescription>
        </DialogHeader>
        <Tabs value={tab} onValueChange={(v) => setTab(v === 'scale' ? 'scale' : v === 'stretched' ? 'stretched' : 'points')}>
          <TabsList className="h-auto flex-wrap">
            <TabsTrigger value="points">Two points and a distance</TabsTrigger>
            <TabsTrigger value="stretched" data-testid="calibrate-tab-stretched">Stretched scan (X &amp; Y)</TabsTrigger>
            <TabsTrigger value="scale" disabled={underlay.source.format !== 'pdf'} title={underlay.source.format !== 'pdf' ? 'A picture has no printed size; use two points.' : undefined}>
              Printed scale
            </TabsTrigger>
          </TabsList>
          <TabsContent value="points" className="flex flex-col gap-3">
            {page.state === 'loading' ? (
              <Skeleton className="h-80" aria-busy="true" />
            ) : page.state === 'error' ? (
              <Alert variant="destructive">
                <AlertTitle>The drawing didn’t load</AlertTitle>
                <AlertDescription>{page.message}</AlertDescription>
              </Alert>
            ) : (
              <div className="max-h-[50vh] overflow-auto rounded border">
                <ReferencePageCanvas
                  src={page.value.imageUrl} alt={`${underlay.source.name}, page ${underlay.source.page ?? 1}`}
                  width={page.value.width} height={page.value.height} onPick={pick} testId="calibrate-page"
                >
                  {points.map((p, i) => (
                    <circle key={i} cx={p.x} cy={page.value.height - p.y} r={Math.max(page.value.width, page.value.height) / 250} fill="var(--mutiny-selection)" />
                  ))}
                  {points[0] && points[1] ? <line x1={points[0].x} y1={page.value.height - points[0].y} x2={points[1].x} y2={page.value.height - points[1].y} stroke="var(--mutiny-selection)" strokeWidth={Math.max(page.value.width, page.value.height) / 600} /> : null}
                </ReferencePageCanvas>
              </div>
            )}
            <Field data-invalid={points.length >= 2 && typeof parsedDistance === 'string' && distance !== ''}>
              <FieldLabel htmlFor="calibrate-distance">Real distance between the two points</FieldLabel>
              <Input id="calibrate-distance" placeholder={`24'-0"`} value={distance} onChange={(e) => setDistance(e.target.value)} className="w-40" data-testid="calibrate-distance" />
              <FieldDescription>{points.length < 2 ? `${points.length} of 2 points picked. Both ends of a dimension string work best.` : 'Click again to start over.'}</FieldDescription>
              {points.length >= 2 && distance !== '' && typeof parsedDistance === 'string' ? <FieldError>{parsedDistance}</FieldError> : null}
            </Field>
          </TabsContent>
          <TabsContent value="stretched" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant={pickTarget === 'x' ? 'default' : 'outline'} onClick={() => setPickTarget('x')} data-testid="calibrate-pick-x">
                X axis ({xPoints.length}/2)
              </Button>
              <Button size="sm" variant={pickTarget === 'y' ? 'default' : 'outline'} onClick={() => setPickTarget('y')} data-testid="calibrate-pick-y">
                Y axis ({yPoints.length}/2)
              </Button>
              <Button
                size="sm"
                variant={useDiagonal && pickTarget === 'diag' ? 'default' : 'outline'}
                onClick={() => {
                  if (!useDiagonal) {
                    setUseDiagonal(true)
                    setPickTarget('diag')
                  } else if (pickTarget === 'diag') {
                    setUseDiagonal(false)
                    setDiagPoints([])
                    setDiagDistance('')
                    setPickTarget('x')
                  } else {
                    setPickTarget('diag')
                  }
                }}
                data-testid="calibrate-pick-diag"
              >
                {useDiagonal ? `Diagonal check (${diagPoints.length}/2)` : '+ Add diagonal check'}
              </Button>
              {stretchedSolved && typeof stretchedSolved !== 'string' ? (
                <Badge variant="secondary" data-testid="calibrate-stretched-preview">
                  {referenceRegionScaleText(stretchedSolved.mmPerUnit, stretchedSolved.mmPerUnitY)} ({Number(stretchPct) >= 0 ? `+${stretchPct}%` : `${stretchPct}%`} Y)
                </Badge>
              ) : null}
            </div>
            {page.state === 'loading' ? (
              <Skeleton className="h-72" aria-busy="true" />
            ) : page.state === 'error' ? (
              <Alert variant="destructive">
                <AlertTitle>The drawing didn’t load</AlertTitle>
                <AlertDescription>{page.message}</AlertDescription>
              </Alert>
            ) : (
              <div className="max-h-[42vh] overflow-auto rounded border">
                <ReferencePageCanvas
                  src={page.value.imageUrl} alt={`${underlay.source.name}, page ${underlay.source.page ?? 1}`}
                  width={page.value.width} height={page.value.height} onPick={pickStretched} testId="calibrate-stretched-page"
                >
                  {xPoints.map((p, i) => (
                    <circle key={`x-${i}`} cx={p.x} cy={page.value.height - p.y} r={Math.max(page.value.width, page.value.height) / 220} fill="var(--mutiny-selection)" />
                  ))}
                  {xPoints[0] && xPoints[1] ? <line x1={xPoints[0].x} y1={page.value.height - xPoints[0].y} x2={xPoints[1].x} y2={page.value.height - xPoints[1].y} stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" /> : null}
                  {yPoints.map((p, i) => (
                    <circle key={`y-${i}`} cx={p.x} cy={page.value.height - p.y} r={Math.max(page.value.width, page.value.height) / 220} className="fill-emerald-600 dark:fill-emerald-400" />
                  ))}
                  {yPoints[0] && yPoints[1] ? <line x1={yPoints[0].x} y1={page.value.height - yPoints[0].y} x2={yPoints[1].x} y2={page.value.height - yPoints[1].y} className="stroke-emerald-600 dark:stroke-emerald-400" strokeWidth={2} vectorEffect="non-scaling-stroke" /> : null}
                  {useDiagonal && diagPoints.map((p, i) => (
                    <circle key={`d-${i}`} cx={p.x} cy={page.value.height - p.y} r={Math.max(page.value.width, page.value.height) / 220} className="fill-amber-600 dark:fill-amber-400" />
                  ))}
                  {useDiagonal && diagPoints[0] && diagPoints[1] ? <line x1={diagPoints[0].x} y1={page.value.height - diagPoints[0].y} x2={diagPoints[1].x} y2={page.value.height - diagPoints[1].y} className="stroke-amber-600 dark:stroke-amber-400" strokeDasharray="6 4" strokeWidth={2} vectorEffect="non-scaling-stroke" /> : null}
                </ReferencePageCanvas>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field data-invalid={xPoints.length >= 2 && typeof parsedX === 'string' && xDistance !== ''}>
                <FieldLabel htmlFor="calibrate-distance-x">Horizontal (X) real distance</FieldLabel>
                <Input id="calibrate-distance-x" placeholder="10 m or 24'-0&quot;" value={xDistance} onChange={(e) => setXDistance(e.target.value)} data-testid="calibrate-distance-x" />
                {xPoints.length >= 2 && xDistance !== '' && typeof parsedX === 'string' ? <FieldError>{parsedX}</FieldError> : null}
              </Field>
              <Field data-invalid={yPoints.length >= 2 && typeof parsedY === 'string' && yDistance !== ''}>
                <FieldLabel htmlFor="calibrate-distance-y">Vertical (Y) real distance</FieldLabel>
                <Input id="calibrate-distance-y" placeholder="10.4 m or 24'-0&quot;" value={yDistance} onChange={(e) => setYDistance(e.target.value)} data-testid="calibrate-distance-y" />
                {yPoints.length >= 2 && yDistance !== '' && typeof parsedY === 'string' ? <FieldError>{parsedY}</FieldError> : null}
              </Field>
            </div>
            {useDiagonal ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field data-invalid={diagPoints.length >= 2 && typeof parsedDiag === 'string' && diagDistance !== ''}>
                  <FieldLabel htmlFor="calibrate-distance-diag">Diagonal check distance</FieldLabel>
                  <Input id="calibrate-distance-diag" placeholder="14.43 m" value={diagDistance} onChange={(e) => setDiagDistance(e.target.value)} data-testid="calibrate-distance-diag" />
                  {diagPoints.length >= 2 && diagDistance !== '' && typeof parsedDiag === 'string' ? <FieldError>{parsedDiag}</FieldError> : null}
                </Field>
                <Field>
                  <FieldLabel htmlFor="calibrate-diag-tolerance">Diagonal tolerance (mm, optional)</FieldLabel>
                  <Input id="calibrate-diag-tolerance" type="number" min={0} step="any" placeholder="Auto (0.5%)" value={diagToleranceMm} onChange={(e) => setDiagToleranceMm(e.target.value)} data-testid="calibrate-diag-tolerance" />
                </Field>
              </div>
            ) : null}
          </TabsContent>
          <TabsContent value="scale">
            <Field data-invalid={scaleReason !== null}>
              <FieldLabel htmlFor="calibrate-scale">Scale printed on the sheet</FieldLabel>
              <Input id="calibrate-scale" value={scale} onChange={(e) => setScale(e.target.value)} className="w-48" data-testid="calibrate-scale" />
              <FieldDescription>Only right when the PDF is the original sheet size (not shrunk to fit a page). If unsure, use two points.</FieldDescription>
              {scaleReason ? <FieldError>{scaleReason}</FieldError> : null}
            </Field>
          </TabsContent>
        </Tabs>
        {refusal ? (
          <Alert variant="destructive" data-testid="calibrate-refusal">
            <AlertTitle>The scale wasn’t set</AlertTitle>
            <AlertDescription>{refusal}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter className="items-center">
          {reason ? <span className="mr-auto text-xs text-muted-foreground" data-testid="calibrate-reason">{reason}</span> : null}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={reason !== null} title={reason ?? undefined} data-testid="calibrate-save">
            Set scale
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
