'use client'

import { useEffect, useState } from 'react'
import {
  calibrateReferenceRegionAxes,
  isCalibrated,
  parseDrawingScale,
  referenceRegionScaleText,
  solveAnisotropicScale,
  type Command,
  type DrawingUnderlay,
  type ReferenceRegion,
  type UnderlayVectorData,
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
import { newElementId } from '../placement'
import {
  ReferencePageCanvas,
  ReferenceRegionDraftSvgOverlay,
  ReferenceRegionsSvgOverlay,
} from './ReferencePageCanvas'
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
  readonly verifiedPage?: {
    readonly value: UnderlayPageInfo
    readonly digest: string
    readonly vectors?: UnderlayVectorData
  }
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

type CalibrateTab = 'points' | 'stretched' | 'scale' | 'regions'
type AxisPickTarget = 'x' | 'y' | 'diag'
type RegionPickTarget = 'rect' | 'x' | 'y' | 'diag'

function rectFromCorners(corners: readonly Vec2[]): { readonly min: Vec2; readonly max: Vec2 } | null {
  if (corners.length < 2 || !corners[0] || !corners[1]) return null
  return {
    min: { x: Math.min(corners[0].x, corners[1].x), y: Math.min(corners[0].y, corners[1].y) },
    max: { x: Math.max(corners[0].x, corners[1].x), y: Math.max(corners[0].y, corners[1].y) },
  }
}

function formatMmAsMeters(mm: number): string {
  const m = mm / 1000
  return `${Number(m.toFixed(4))} m`
}

/**
 * Set a drawing's scale (F3): pick two points on the page that are a known
 * distance apart (both ends of a dimension string) and type that distance,
 * calibrate independent X and Y axes for a stretched scan (with optional
 * diagonal check), type the printed scale, or define named mixed-scale regions
 * on a calibrated pinned PDF page.
 */
export function CalibrateUnderlayDialog({ open, onOpenChange, projectId, underlay, modelAt, submit, verifiedPage }: Props) {
  const { page: loaded } = useUnderlayPageFrom(useEditorHost().data.underlays, projectId, open && !verifiedPage ? underlay : null)
  const page = verifiedPage ? { state: 'ready' as const, value: verifiedPage.value } : loaded
  const pageVectors = verifiedPage?.vectors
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

  // Named mixed-scale region draft state
  const [editingRegionId, setEditingRegionId] = useState<string | null>(null)
  const [regionName, setRegionName] = useState('')
  const [regionCorners, setRegionCorners] = useState<Vec2[]>([])
  const [regionXPoints, setRegionXPoints] = useState<Vec2[]>([])
  const [regionYPoints, setRegionYPoints] = useState<Vec2[]>([])
  const [regionDiagPoints, setRegionDiagPoints] = useState<Vec2[]>([])
  const [regionDistanceX, setRegionDistanceX] = useState('')
  const [regionStretched, setRegionStretched] = useState(false)
  const [regionDistanceY, setRegionDistanceY] = useState('')
  const [regionUseDiag, setRegionUseDiag] = useState(false)
  const [regionDistanceDiag, setRegionDistanceDiag] = useState('')
  const [regionDiagTol, setRegionDiagTol] = useState('')
  const [regionPickTarget, setRegionPickTarget] = useState<RegionPickTarget>('rect')

  function resetRegionDraft() {
    setEditingRegionId(null)
    setRegionName('')
    setRegionCorners([])
    setRegionXPoints([])
    setRegionYPoints([])
    setRegionDiagPoints([])
    setRegionDistanceX('')
    setRegionStretched(false)
    setRegionDistanceY('')
    setRegionUseDiag(false)
    setRegionDistanceDiag('')
    setRegionDiagTol('')
    setRegionPickTarget('rect')
  }

  function loadRegionForEdit(r: ReferenceRegion) {
    setEditingRegionId(r.id)
    setRegionName(r.name)
    setRegionCorners([r.rect.min, r.rect.max])
    setRegionXPoints([r.a, r.b])
    setRegionDistanceX(formatMmAsMeters(r.distanceMm))
    if (r.calibrationY) {
      setRegionStretched(true)
      setRegionYPoints([r.calibrationY.a, r.calibrationY.b])
      setRegionDistanceY(formatMmAsMeters(r.calibrationY.distanceMm))
    } else {
      setRegionStretched(false)
      setRegionYPoints([])
      setRegionDistanceY('')
    }
    setRegionUseDiag(false)
    setRegionDiagPoints([])
    setRegionDistanceDiag('')
    setRegionDiagTol('')
    setRegionPickTarget('x')
    setRefusal(null)
  }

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
      resetRegionDraft()
    }
  }, [open, underlay?.id])

  if (!underlay || !page) return null
  const regions = underlay.referenceRegions ?? []
  const regionDigest = verifiedPage?.digest ?? underlay.source.sourceDigest
  const canManageRegions = underlay.source.format === 'pdf' && isCalibrated(underlay) && Boolean(regionDigest)
  const pageSize = page.state === 'ready' ? { x: page.value.width, y: page.value.height } : { x: 0, y: 0 }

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

  const pickRegion = (p: Vec2) => {
    if (regionPickTarget === 'rect') {
      const next = regionCorners.length >= 2 ? [p] : [...regionCorners, p]
      setRegionCorners(next)
      if (next.length === 2 && regionXPoints.length < 2) setRegionPickTarget('x')
    } else if (regionPickTarget === 'x') {
      const next = regionXPoints.length >= 2 ? [p] : [...regionXPoints, p]
      setRegionXPoints(next)
      if (next.length === 2 && regionStretched && regionYPoints.length < 2) setRegionPickTarget('y')
      else if (next.length === 2 && regionUseDiag && regionDiagPoints.length < 2) setRegionPickTarget('diag')
    } else if (regionPickTarget === 'y') {
      const next = regionYPoints.length >= 2 ? [p] : [...regionYPoints, p]
      setRegionYPoints(next)
      if (next.length === 2 && regionUseDiag && regionDiagPoints.length < 2) setRegionPickTarget('diag')
    } else {
      setRegionDiagPoints((prev) => (prev.length >= 2 ? [p] : [...prev, p]))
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

  // Named region live validation via kernel calibrateReferenceRegionAxes
  const regionRect = rectFromCorners(regionCorners)
  const parsedRegX = distanceMm(regionDistanceX)
  const parsedRegY = regionStretched ? distanceMm(regionDistanceY) : null
  const parsedRegDiag = regionUseDiag ? distanceMm(regionDistanceDiag) : null
  const parsedRegDiagTol = regionUseDiag && regionDiagTol.trim() !== '' ? Number(regionDiagTol) : undefined
  const [rxA, rxB] = regionXPoints
  const [ryA, ryB] = regionYPoints
  const [rdA, rdB] = regionDiagPoints
  const regionCalY = regionStretched && ryA && ryB && typeof parsedRegY === 'number'
    ? { a: ryA, b: ryB, distanceMm: parsedRegY }
    : undefined
  const regionDiag = regionUseDiag && rdA && rdB && typeof parsedRegDiag === 'number'
    ? { a: rdA, b: rdB, distanceMm: parsedRegDiag, ...(parsedRegDiagTol !== undefined && Number.isFinite(parsedRegDiagTol) ? { toleranceMm: parsedRegDiagTol } : {}) }
    : undefined

  const regionSolved =
    page.state === 'ready' &&
    regionName.trim() !== '' &&
    regionRect !== null &&
    rxA &&
    rxB &&
    typeof parsedRegX === 'number' &&
    (!regionStretched || Boolean(regionCalY)) &&
    (!regionUseDiag || Boolean(regionDiag))
      ? calibrateReferenceRegionAxes(
          {
            id: editingRegionId ?? 'draft-region',
            name: regionName.trim(),
            rect: regionRect,
            a: rxA,
            b: rxB,
            distanceMm: parsedRegX,
            ...(regionCalY ? { calibrationY: regionCalY } : {}),
            ...(regionDiag ? { diagonal: regionDiag } : {}),
          },
          pageSize,
          regions,
        )
      : null

  const regionReason =
    !canManageRegions
      ? 'Pin and calibrate the page scale before defining a named scale region.'
      : regionName.trim() === ''
        ? 'Type a name for this region, such as Detail 3.'
        : !regionRect
          ? `Pick ${2 - regionCorners.length} opposite corner${regionCorners.length === 1 ? '' : 's'} of the region rectangle.`
          : regionXPoints.length < 2
            ? `Pick ${2 - regionXPoints.length} known-distance point${regionXPoints.length === 1 ? '' : 's'} inside the region.`
            : typeof parsedRegX === 'string'
              ? parsedRegX
              : regionStretched && regionYPoints.length < 2
                ? `Pick ${2 - regionYPoints.length} vertical (Y) point${regionYPoints.length === 1 ? '' : 's'} inside the region.`
                : regionStretched && typeof parsedRegY === 'string'
                  ? `Vertical (Y): ${parsedRegY}`
                  : regionUseDiag && regionDiagPoints.length < 2
                    ? `Pick ${2 - regionDiagPoints.length} diagonal check point${regionDiagPoints.length === 1 ? '' : 's'} inside the region.`
                    : regionUseDiag && typeof parsedRegDiag === 'string'
                      ? `Diagonal: ${parsedRegDiag}`
                      : typeof regionSolved === 'string'
                        ? regionSolved
                        : null

  const scaleReason = parseDrawingScale(scale) === null ? 'Write the scale as printed, such as 1/8" = 1\'-0" or 1:100.' : null
  const reason = underlay.locked
    ? `${underlay.source.name} is locked. Unlock it in the Spaces panel to change its scale.`
    : tab === 'points'
      ? pointsReason
      : tab === 'stretched'
        ? stretchedReason
        : tab === 'regions'
          ? regionReason
          : scaleReason

  const save = () => {
    if (reason) return
    if (tab === 'regions') {
      if (!regionDigest || !regionRect || !rxA || !rxB || typeof parsedRegX !== 'number' || typeof regionSolved === 'string' || !regionSolved) return
      const refused = submit(
        {
          type: 'calibrate_reference_region',
          underlayId: underlay.id,
          regionId: editingRegionId ?? newElementId('region'),
          name: regionName.trim(),
          expectedDigest: regionDigest,
          pageSize,
          rect: regionRect,
          a: rxA,
          b: rxB,
          distanceMm: parsedRegX,
          ...(regionCalY ? { calibrationY: regionCalY } : {}),
          ...(regionDiag ? { diagonal: regionDiag } : {}),
        },
        `${editingRegionId ? 'Recalibrate' : 'Calibrate'} scale region ${regionName.trim()}`,
      )
      if (refused) {
        setRefusal(refused)
        return
      }
      resetRegionDraft()
      setRefusal(null)
      return
    }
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
        <Tabs value={tab} onValueChange={(v) => { setRefusal(null); setTab(v === 'scale' ? 'scale' : v === 'stretched' ? 'stretched' : v === 'regions' ? 'regions' : 'points') }}>
          <TabsList className="h-auto flex-wrap">
            <TabsTrigger value="points">Two points and a distance</TabsTrigger>
            <TabsTrigger value="stretched" data-testid="calibrate-tab-stretched">Stretched scan (X &amp; Y)</TabsTrigger>
            <TabsTrigger value="scale" disabled={underlay.source.format !== 'pdf'} title={underlay.source.format !== 'pdf' ? 'A picture has no printed size; use two points.' : undefined}>
              Printed scale
            </TabsTrigger>
            {underlay.source.format === 'pdf' ? (
              <TabsTrigger
                value="regions"
                disabled={!canManageRegions}
                title={!canManageRegions ? 'Pin and calibrate the page scale before naming regions at another scale.' : undefined}
                data-testid="calibrate-tab-regions"
              >
                Scale regions{regions.length > 0 ? ` (${regions.length})` : ''}
              </TabsTrigger>
            ) : null}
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
                  src={pageVectors ? undefined : page.value.imageUrl}
                  vectors={pageVectors}
                  alt={`${underlay.source.name}, page ${underlay.source.page ?? 1}`}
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
                  src={pageVectors ? undefined : page.value.imageUrl}
                  vectors={pageVectors}
                  alt={`${underlay.source.name}, page ${underlay.source.page ?? 1}`}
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
          <TabsContent value="regions" className="flex flex-col gap-3">
            {regions.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5" data-testid="dialog-regions-list">
                <span className="text-xs text-muted-foreground">Saved regions:</span>
                {regions.map((r) => (
                  <Button
                    key={r.id}
                    size="sm"
                    variant={editingRegionId === r.id ? 'default' : 'outline'}
                    onClick={() => loadRegionForEdit(r)}
                    data-testid={`dialog-edit-region-${r.id}`}
                  >
                    {r.name} · {referenceRegionScaleText(r.mmPerUnit, r.mmPerUnitY)}
                  </Button>
                ))}
                {editingRegionId ? (
                  <Button size="sm" variant="ghost" onClick={resetRegionDraft}>+ New region</Button>
                ) : null}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant={regionPickTarget === 'rect' ? 'default' : 'outline'} onClick={() => setRegionPickTarget('rect')} data-testid="dialog-region-pick-rect">
                Rectangle ({regionCorners.length}/2)
              </Button>
              <Button size="sm" variant={regionPickTarget === 'x' ? 'default' : 'outline'} onClick={() => setRegionPickTarget('x')} data-testid="dialog-region-pick-x">
                X ref ({regionXPoints.length}/2)
              </Button>
              <Button
                size="sm"
                variant={regionStretched && regionPickTarget === 'y' ? 'default' : 'outline'}
                onClick={() => {
                  if (!regionStretched) {
                    setRegionStretched(true)
                    setRegionPickTarget('y')
                  } else if (regionPickTarget === 'y') {
                    setRegionStretched(false)
                    setRegionYPoints([])
                    setRegionDistanceY('')
                    setRegionPickTarget('x')
                  } else {
                    setRegionPickTarget('y')
                  }
                }}
                data-testid="dialog-region-pick-y"
              >
                {regionStretched ? `Y ref (${regionYPoints.length}/2)` : '+ Separate Y scale'}
              </Button>
              <Button
                size="sm"
                variant={regionUseDiag && regionPickTarget === 'diag' ? 'default' : 'outline'}
                onClick={() => {
                  if (!regionUseDiag) {
                    setRegionUseDiag(true)
                    setRegionPickTarget('diag')
                  } else if (regionPickTarget === 'diag') {
                    setRegionUseDiag(false)
                    setRegionDiagPoints([])
                    setRegionDistanceDiag('')
                    setRegionPickTarget('x')
                  } else {
                    setRegionPickTarget('diag')
                  }
                }}
                data-testid="dialog-region-pick-diag"
              >
                {regionUseDiag ? `Diagonal (${regionDiagPoints.length}/2)` : '+ Diagonal check'}
              </Button>
              {regionSolved && typeof regionSolved !== 'string' ? (
                <Badge variant="secondary" data-testid="dialog-region-scale-preview">
                  {referenceRegionScaleText(regionSolved.mmPerUnit, regionSolved.mmPerUnitY)}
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
              <div className="max-h-[40vh] overflow-auto rounded border">
                <ReferencePageCanvas
                  src={pageVectors ? undefined : page.value.imageUrl}
                  vectors={pageVectors}
                  alt={`${underlay.source.name}, page ${underlay.source.page ?? 1}`}
                  width={page.value.width}
                  height={page.value.height}
                  onPick={pickRegion}
                  testId="calibrate-regions-page"
                >
                  <ReferenceRegionsSvgOverlay
                    regions={regions}
                    pageWidth={page.value.width}
                    pageHeight={page.value.height}
                    activeRegionId={editingRegionId}
                  />
                  <ReferenceRegionDraftSvgOverlay
                    pageWidth={page.value.width}
                    pageHeight={page.value.height}
                    rectCorners={regionCorners}
                    rect={regionRect}
                    xPoints={regionXPoints}
                    yPoints={regionStretched ? regionYPoints : undefined}
                    diagPoints={regionUseDiag ? regionDiagPoints : undefined}
                  />
                </ReferencePageCanvas>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="dialog-region-name">Region name</FieldLabel>
                <Input id="dialog-region-name" placeholder="Detail 3" maxLength={80} value={regionName} onChange={(e) => setRegionName(e.target.value)} data-testid="dialog-region-name" />
              </Field>
              <Field data-invalid={regionXPoints.length >= 2 && typeof parsedRegX === 'string' && regionDistanceX !== ''}>
                <FieldLabel htmlFor="dialog-region-distance-x">Known distance inside region (X)</FieldLabel>
                <Input id="dialog-region-distance-x" placeholder="1 m or 4'-0&quot;" value={regionDistanceX} onChange={(e) => setRegionDistanceX(e.target.value)} data-testid="dialog-region-distance-x" />
                {regionXPoints.length >= 2 && regionDistanceX !== '' && typeof parsedRegX === 'string' ? <FieldError>{parsedRegX}</FieldError> : null}
              </Field>
            </div>
            {regionStretched ? (
              <Field data-invalid={regionYPoints.length >= 2 && typeof parsedRegY === 'string' && regionDistanceY !== ''}>
                <FieldLabel htmlFor="dialog-region-distance-y">Vertical (Y) distance inside region</FieldLabel>
                <Input id="dialog-region-distance-y" placeholder="1.05 m" value={regionDistanceY} onChange={(e) => setRegionDistanceY(e.target.value)} data-testid="dialog-region-distance-y" />
                {regionYPoints.length >= 2 && regionDistanceY !== '' && typeof parsedRegY === 'string' ? <FieldError>{parsedRegY}</FieldError> : null}
              </Field>
            ) : null}
            {regionUseDiag ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field data-invalid={regionDiagPoints.length >= 2 && typeof parsedRegDiag === 'string' && regionDistanceDiag !== ''}>
                  <FieldLabel htmlFor="dialog-region-distance-diag">Diagonal check distance</FieldLabel>
                  <Input id="dialog-region-distance-diag" placeholder="1.45 m" value={regionDistanceDiag} onChange={(e) => setRegionDistanceDiag(e.target.value)} data-testid="dialog-region-distance-diag" />
                  {regionDiagPoints.length >= 2 && regionDistanceDiag !== '' && typeof parsedRegDiag === 'string' ? <FieldError>{parsedRegDiag}</FieldError> : null}
                </Field>
                <Field>
                  <FieldLabel htmlFor="dialog-region-diag-tol">Diagonal tolerance (mm, optional)</FieldLabel>
                  <Input id="dialog-region-diag-tol" type="number" min={0} step="any" placeholder="Auto (0.5%)" value={regionDiagTol} onChange={(e) => setRegionDiagTol(e.target.value)} data-testid="dialog-region-diag-tol" />
                </Field>
              </div>
            ) : null}
          </TabsContent>
        </Tabs>
        {refusal ? (
          <Alert variant="destructive" data-testid="calibrate-refusal">
            <AlertTitle>{tab === 'regions' ? 'The scale region wasn’t saved' : 'The scale wasn’t set'}</AlertTitle>
            <AlertDescription>{refusal}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter className="items-center">
          {reason ? <span className="mr-auto text-xs text-muted-foreground" data-testid="calibrate-reason">{reason}</span> : null}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tab === 'regions' ? 'Done' : 'Cancel'}
          </Button>
          <Button onClick={save} disabled={reason !== null} title={reason ?? undefined} data-testid="calibrate-save">
            {tab === 'regions' ? (editingRegionId ? 'Update scale region' : 'Save scale region') : 'Set scale'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
