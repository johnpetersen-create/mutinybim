'use client'

import { useEffect, useState } from 'react'
import {
  calibrateReferenceRegionAxes,
  isCalibrated,
  measureReferencePoints,
  referenceMeasurementStatus,
  referenceRegionFor,
  referenceRegionScaleText,
  referenceScaleY,
  REFERENCE_MEASUREMENT_MAX_POINTS,
  type DrawingUnderlay,
  type ReferenceMeasurementKind,
  type ReferenceMeasurementReview,
  type Vec2,
} from '@permitzip/bim-kernel'
import { formatMeasure, PROFILE_METRIC_MM } from '@permitzip/bim-units'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Badge } from '../../ui/badge'
import { NativeSelect } from '@permitzip/bim-ui'
import { ReferencePageCanvas } from './ReferencePageCanvas'
import { newElementId } from '../placement'
import type { SubmitCommand } from '../views-sheets/types'
import { CalibrateUnderlayDialog, distanceMm } from './CalibrateUnderlayDialog'
import { readReferencePdf } from './reference-pdf'

interface RegionDraft {
  readonly name: string
  readonly minX: string
  readonly minY: string
  readonly maxX: string
  readonly maxY: string
  readonly ax: string
  readonly ay: string
  readonly bx: string
  readonly by: string
  readonly distance: string
  readonly stretched: boolean
  readonly yax: string
  readonly yay: string
  readonly ybx: string
  readonly yby: string
  readonly yDistance: string
}

const EMPTY_REGION_DRAFT: RegionDraft = {
  name: '',
  minX: '',
  minY: '',
  maxX: '',
  maxY: '',
  ax: '',
  ay: '',
  bx: '',
  by: '',
  distance: '',
  stretched: false,
  yax: '',
  yay: '',
  ybx: '',
  yby: '',
  yDistance: '',
}

export function ReferenceMeasurements({ projectId, underlay, submit, editBlocked }: {
  readonly projectId: string
  readonly underlay: DrawingUnderlay
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
}) {
  const port = useEditorHost().data.underlays
  const { provider, ref, page: pageNo, format } = underlay.source
  const [page, setPage] = useState<(Awaited<ReturnType<typeof readReferencePdf>> & { href: string }) | null>(null)
  const [failure, setFailure] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [kind, setKind] = useState<ReferenceMeasurementKind>('count')
  const [points, setPoints] = useState<readonly Vec2[]>([])
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [calibrating, setCalibrating] = useState(false)
  const [addingRegion, setAddingRegion] = useState(false)
  const [regionDraft, setRegionDraft] = useState<RegionDraft>(EMPTY_REGION_DRAFT)
  const [highlight, setHighlight] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [coordinates, setCoordinates] = useState({ x: '', y: '' })
  useEffect(() => {
    const controller = new AbortController()
    let href: string | undefined
    setPage(null)
    setPoints([])
    setFailure('')
    void readReferencePdf(port, projectId, { provider, ref, page: pageNo, format, name: '' }, controller.signal).then((value) => {
      if (controller.signal.aborted) return
      href = URL.createObjectURL(value.blob)
      setPage({ ...value, href })
    }, (err: unknown) => {
      if (!controller.signal.aborted) setFailure(err instanceof Error ? err.message : 'The PDF could not be verified.')
    })
    return () => { controller.abort(); if (href) URL.revokeObjectURL(href) }
  }, [port, projectId, provider, ref, pageNo, format, reload])

  const calibrated = isCalibrated(underlay) ? underlay.calibration : null
  const regions = underlay.referenceRegions ?? []
  const ready = Boolean(page && calibrated && underlay.source.sourceDigest === page.digest)
  const pageSize = { x: page?.info.width ?? 0, y: page?.info.height ?? 0 }

  const activeRegion = points.length > 0 ? referenceRegionFor(regions, points, kind) : null
  const scale = typeof activeRegion === 'object' && activeRegion ? activeRegion : calibrated
  const activeScaleX = scale?.mmPerUnit ?? 0
  const activeScaleY = scale ? referenceScaleY(scale) : 0
  const value = typeof activeRegion === 'string'
    ? activeRegion
    : measureReferencePoints(kind, points, pageSize, activeScaleX, activeScaleY)

  const rows = underlay.referenceMeasurements ?? []
  const selected = rows.find((row) => row.id === highlight && row.source.sourceDigest === page?.digest && row.source.ref === ref && row.source.page === pageNo)
  const displayPoints = selected?.points ?? points
  const displayKind = selected?.kind ?? kind
  const canDraw = ready && !editBlocked && points.length < REFERENCE_MEASUREMENT_MAX_POINTS

  function addPoint(point: Vec2) {
    if (!canDraw || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0 || point.x > pageSize.x || point.y > pageSize.y) return
    setHighlight(null)
    setPoints((ps) => [...ps, point])
  }
  async function checkCurrent(): Promise<string | null> {
    setError(null)
    if (!page) return null
    setVerifying(true)
    try {
      const current = await readReferencePdf(port, projectId, underlay.source, new AbortController().signal)
      if (current.digest !== page.digest || current.info.width !== pageSize.x || current.info.height !== pageSize.y) {
        setError('The PDF page changed while it was open. Verify the replacement and draw again.')
        setReload((n) => n + 1)
        return null
      }
      return current.digest
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The PDF could not be verified.')
      return null
    } finally { setVerifying(false) }
  }
  async function pinPage() {
    const digest = await checkCurrent()
    if (digest === null || !page) return
    setError(submit({ type: 'replace_reference_pdf', underlayId: underlay.id, source: { format: 'pdf', provider, ref, page: page.info.page, name: underlay.source.name, sourceDigest: digest } }, 'Pin PDF for reference measurement'))
  }
  async function record() {
    if (!ready || !calibrated || typeof value === 'string' || typeof activeRegion === 'string') return
    const digest = await checkCurrent()
    if (digest === null) return
    const refused = submit({
      type: 'record_reference_measurement',
      underlayId: underlay.id,
      measurementId: newElementId('measurement'),
      label,
      kind,
      expectedDigest: digest,
      expectedMmPerUnit: activeScaleX,
      ...(activeScaleY !== activeScaleX ? { expectedMmPerUnitY: activeScaleY } : {}),
      pageSize,
      points: [...points],
    }, 'Record PDF measurement')
    setError(refused)
    if (!refused) { setPoints([]); setLabel('') }
  }
  async function review(measurementId: string, review: ReferenceMeasurementReview) {
    const digest = review === 'accepted' ? await checkCurrent() : null
    if (review === 'accepted' && !digest) return
    const refused = submit({ type: 'review_reference_measurement', underlayId: underlay.id, measurementId, review, ...(digest ? { observedDigest: digest } : {}), note }, 'Review PDF measurement')
    setError(refused)
    if (!refused) setNote('')
  }

  const parsedRegionDistX = distanceMm(regionDraft.distance)
  const parsedRegionDistY = regionDraft.stretched ? distanceMm(regionDraft.yDistance) : null
  const regionRect = {
    min: { x: Number(regionDraft.minX), y: Number(regionDraft.minY) },
    max: { x: Number(regionDraft.maxX), y: Number(regionDraft.maxY) },
  }
  const regionA = { x: Number(regionDraft.ax), y: Number(regionDraft.ay) }
  const regionB = { x: Number(regionDraft.bx), y: Number(regionDraft.by) }
  const regionCalY = regionDraft.stretched && typeof parsedRegionDistY === 'number'
    ? { a: { x: Number(regionDraft.yax), y: Number(regionDraft.yay) }, b: { x: Number(regionDraft.ybx), y: Number(regionDraft.yby) }, distanceMm: parsedRegionDistY }
    : undefined
  const regionFieldsFilled =
    regionDraft.name.trim() !== '' &&
    [regionDraft.minX, regionDraft.minY, regionDraft.maxX, regionDraft.maxY, regionDraft.ax, regionDraft.ay, regionDraft.bx, regionDraft.by].every((s) => s.trim() !== '') &&
    typeof parsedRegionDistX === 'number' &&
    (!regionDraft.stretched || ([regionDraft.yax, regionDraft.yay, regionDraft.ybx, regionDraft.yby].every((s) => s.trim() !== '') && typeof parsedRegionDistY === 'number'))

  const regionPreview = regionFieldsFilled
    ? calibrateReferenceRegionAxes(
        {
          id: 'draft-region',
          name: regionDraft.name.trim(),
          rect: regionRect,
          a: regionA,
          b: regionB,
          distanceMm: parsedRegionDistX,
          ...(regionCalY ? { calibrationY: regionCalY } : {}),
        },
        pageSize,
        regions,
      )
    : null

  async function saveRegion() {
    if (!ready || !regionFieldsFilled || typeof parsedRegionDistX !== 'number' || typeof regionPreview === 'string' || !regionPreview) return
    const digest = await checkCurrent()
    if (digest === null) return
    const refused = submit({
      type: 'calibrate_reference_region',
      underlayId: underlay.id,
      regionId: newElementId('region'),
      name: regionDraft.name.trim(),
      expectedDigest: digest,
      pageSize,
      rect: regionRect,
      a: regionA,
      b: regionB,
      distanceMm: parsedRegionDistX,
      ...(regionCalY ? { calibrationY: regionCalY } : {}),
    }, `Calibrate scale region ${regionDraft.name.trim()}`)
    setError(refused)
    if (!refused) {
      setRegionDraft(EMPTY_REGION_DRAFT)
      setAddingRegion(false)
    }
  }

  return (
    <section aria-label="PDF reference measurements" className="flex flex-col gap-3">
      {editBlocked && <p className="text-sm text-muted-foreground">{editBlocked}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {failure ? <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-sm">{failure}</p><Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)}>Retry page</Button></div> : null}
      {!page && !failure ? <p role="status" className="text-sm">Verifying the page…</p> : null}
      {page ? <>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-muted-foreground">{underlay.source.name} · page {page.info.page} · {page.digest.startsWith('preview-') ? 'Preview bytes verified' : 'PDF bytes identified by the host'}</p>
          {calibrated ? (
            <Badge variant="secondary" data-testid="reference-page-scale">
              Page scale {referenceRegionScaleText(calibrated.mmPerUnit, calibrated.mmPerUnitY)}
            </Badge>
          ) : null}
          {ready && !editBlocked && !underlay.locked ? (
            <>
              <Button size="sm" variant="outline" onClick={() => setCalibrating(true)} data-testid="reference-change-scale">Change scale</Button>
              <Button size="sm" variant="outline" onClick={() => setAddingRegion((v) => !v)} data-testid="reference-toggle-region-form">
                {addingRegion ? 'Hide scale region' : 'Add scale region'}
              </Button>
            </>
          ) : null}
        </div>
        {regions.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="reference-regions-list">
            <span className="text-xs text-muted-foreground">Named regions:</span>
            {regions.map((r) => (
              <Badge key={r.id} variant="outline">{r.name} · {referenceRegionScaleText(r.mmPerUnit, r.mmPerUnitY)}</Badge>
            ))}
          </div>
        ) : null}
        {underlay.source.sourceDigest !== page.digest ? <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm">{underlay.source.sourceDigest ? 'This page differs from the saved reference. Old measurements will be stale.' : 'Pin this page before taking measurements.'}</p>
          <Button size="sm" variant="outline" onClick={() => void pinPage()} disabled={Boolean(editBlocked) || verifying || underlay.locked}>Use current page and reset scale</Button>
        </div> : !calibrated ? <Button size="sm" variant="outline" className="self-start" onClick={() => setCalibrating(true)} disabled={Boolean(editBlocked) || underlay.locked}>Set scale</Button> : null}
        {ready && addingRegion && !editBlocked && !underlay.locked ? (
          <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-xs" data-testid="reference-region-form">
            <p className="font-medium text-foreground">Calibrate named scale region (in page points from lower left)</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input aria-label="Region name" placeholder="Region name (e.g. Detail 3)" className="w-48" maxLength={80} value={regionDraft.name} onChange={(e) => setRegionDraft((d) => ({ ...d, name: e.target.value }))} />
              <Input aria-label="Region min X" type="number" placeholder="min X" className="w-20" value={regionDraft.minX} onChange={(e) => setRegionDraft((d) => ({ ...d, minX: e.target.value }))} />
              <Input aria-label="Region min Y" type="number" placeholder="min Y" className="w-20" value={regionDraft.minY} onChange={(e) => setRegionDraft((d) => ({ ...d, minY: e.target.value }))} />
              <Input aria-label="Region max X" type="number" placeholder="max X" className="w-20" value={regionDraft.maxX} onChange={(e) => setRegionDraft((d) => ({ ...d, maxX: e.target.value }))} />
              <Input aria-label="Region max Y" type="number" placeholder="max Y" className="w-20" value={regionDraft.maxY} onChange={(e) => setRegionDraft((d) => ({ ...d, maxY: e.target.value }))} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">X ref:</span>
              <Input aria-label="Region X point A x" type="number" placeholder="a.x" className="w-20" value={regionDraft.ax} onChange={(e) => setRegionDraft((d) => ({ ...d, ax: e.target.value }))} />
              <Input aria-label="Region X point A y" type="number" placeholder="a.y" className="w-20" value={regionDraft.ay} onChange={(e) => setRegionDraft((d) => ({ ...d, ay: e.target.value }))} />
              <Input aria-label="Region X point B x" type="number" placeholder="b.x" className="w-20" value={regionDraft.bx} onChange={(e) => setRegionDraft((d) => ({ ...d, bx: e.target.value }))} />
              <Input aria-label="Region X point B y" type="number" placeholder="b.y" className="w-20" value={regionDraft.by} onChange={(e) => setRegionDraft((d) => ({ ...d, by: e.target.value }))} />
              <Input aria-label="Region X real distance" placeholder="1 m" className="w-24" value={regionDraft.distance} onChange={(e) => setRegionDraft((d) => ({ ...d, distance: e.target.value }))} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant={regionDraft.stretched ? 'default' : 'outline'} onClick={() => setRegionDraft((d) => ({ ...d, stretched: !d.stretched }))} data-testid="region-toggle-stretched">
                {regionDraft.stretched ? 'Stretched X/Y on' : 'Separate Y scale (stretched)'}
              </Button>
              {regionPreview && typeof regionPreview !== 'string' ? (
                <Badge variant="secondary" data-testid="region-scale-preview">
                  {referenceRegionScaleText(regionPreview.mmPerUnit, regionPreview.mmPerUnitY)}
                </Badge>
              ) : null}
            </div>
            {regionDraft.stretched ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">Y ref:</span>
                <Input aria-label="Region Y point A x" type="number" placeholder="aY.x" className="w-20" value={regionDraft.yax} onChange={(e) => setRegionDraft((d) => ({ ...d, yax: e.target.value }))} />
                <Input aria-label="Region Y point A y" type="number" placeholder="aY.y" className="w-20" value={regionDraft.yay} onChange={(e) => setRegionDraft((d) => ({ ...d, yay: e.target.value }))} />
                <Input aria-label="Region Y point B x" type="number" placeholder="bY.x" className="w-20" value={regionDraft.ybx} onChange={(e) => setRegionDraft((d) => ({ ...d, ybx: e.target.value }))} />
                <Input aria-label="Region Y point B y" type="number" placeholder="bY.y" className="w-20" value={regionDraft.yby} onChange={(e) => setRegionDraft((d) => ({ ...d, yby: e.target.value }))} />
                <Input aria-label="Region Y real distance" placeholder="1.05 m" className="w-24" value={regionDraft.yDistance} onChange={(e) => setRegionDraft((d) => ({ ...d, yDistance: e.target.value }))} />
              </div>
            ) : null}
            {typeof regionPreview === 'string' ? <p role="alert" className="text-destructive">{regionPreview}</p> : null}
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={() => void saveRegion()} disabled={!regionFieldsFilled || typeof regionPreview === 'string' || !regionPreview || verifying} data-testid="save-scale-region">
                Save scale region
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setAddingRegion(false); setRegionDraft(EMPTY_REGION_DRAFT) }}>Cancel</Button>
            </div>
          </div>
        ) : null}
        <div className="max-h-[45vh] overflow-auto rounded-md border">
          <ReferencePageCanvas
            src={page.href} alt={`${underlay.source.name} page ${page.info.page}`}
            width={pageSize.x} height={pageSize.y} onPick={canDraw ? addPoint : undefined}
          >
            {regions.map((r) => (
              <g key={r.id}>
                <rect
                  x={r.rect.min.x}
                  y={pageSize.y - r.rect.max.y}
                  width={r.rect.max.x - r.rect.min.x}
                  height={r.rect.max.y - r.rect.min.y}
                  fill="none"
                  className="stroke-amber-600 dark:stroke-amber-400"
                  strokeDasharray="6 4"
                  strokeWidth={2}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            ))}
            {displayKind === 'area' && displayPoints.length >= 3
              ? <polygon points={displayPoints.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
              : displayKind !== 'count' && <polyline points={displayPoints.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
            {displayPoints.map((p, i) => <circle key={i} cx={p.x} cy={pageSize.y - p.y} r={Math.max(pageSize.x, pageSize.y) / 160} fill="var(--mutiny-selection)" />)}
          </ReferencePageCanvas>
        </div>
        {ready && !editBlocked ? <>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect aria-label="Measurement type" value={kind} onChange={(event) => { setKind(event.target.value as ReferenceMeasurementKind); setPoints([]); setHighlight(null) }}>
              <option value="count">Count</option><option value="length">Length</option><option value="area">Area</option>
            </NativeSelect>
            <Input aria-label="Measurement name" className="w-44" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Measurement name" />
            <Button size="sm" variant="outline" onClick={() => { setPoints((ps) => ps.slice(0, -1)); setHighlight(null) }} disabled={points.length === 0 || verifying}>Undo point</Button>
            <Button size="sm" onClick={() => void record()} disabled={!label.trim() || typeof value === 'string' || verifying}>Record for review</Button>
            {typeof activeRegion === 'object' && activeRegion ? (
              <Badge variant="outline" data-testid="active-region-badge">
                Using {activeRegion.name} ({referenceRegionScaleText(activeRegion.mmPerUnit, activeRegion.mmPerUnitY)})
              </Badge>
            ) : null}
            <span className="text-xs text-muted-foreground" role="status">{typeof value === 'string' ? value : formatMeasure(value, PROFILE_METRIC_MM)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="Page x in points" type="number" placeholder="Page x" className="w-24" value={coordinates.x} onChange={(e) => setCoordinates((c) => ({ ...c, x: e.target.value }))} />
            <Input aria-label="Page y in points from bottom" type="number" placeholder="Page y" className="w-24" value={coordinates.y} onChange={(e) => setCoordinates((c) => ({ ...c, y: e.target.value }))} />
            <Button size="sm" variant="outline" disabled={!canDraw || !coordinates.x || !coordinates.y} onClick={() => addPoint({ x: Number(coordinates.x), y: Number(coordinates.y) })}>Add page point</Button>
            <span className="text-xs text-muted-foreground">PDF points from the lower left</span>
          </div>
        </> : null}
      </> : null}
      {rows.length > 0 && !editBlocked ? <Input aria-label="Review reason" placeholder="Reason for accepting or omitting" value={note} maxLength={400} onChange={(e) => setNote(e.target.value)} /> : null}
      <ul className="space-y-1">
        {rows.map((row) => {
          const status = referenceMeasurementStatus(underlay, row, page?.digest)
          return <li key={row.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
            <span>{row.label} · {formatMeasure(row.quantity, PROFILE_METRIC_MM)}</span>
            <Badge variant="secondary">{status}</Badge>
            {row.region ? <Badge variant="outline">{row.region.name} · {referenceRegionScaleText(row.region.mmPerUnit, row.region.mmPerUnitY)}</Badge> : null}
            {row.source.sourceDigest === page?.digest && row.source.ref === ref && row.source.page === pageNo ? <Button variant="link" size="sm" onClick={() => setHighlight(row.id)}>Show on page</Button> : null}
            {!editBlocked && status === 'pending' ? <Button variant="outline" size="sm" onClick={() => void review(row.id, 'accepted')} disabled={!ready || !note.trim() || verifying}>Accept</Button> : null}
            {!editBlocked && status !== 'omitted' ? <Button variant="ghost" size="sm" onClick={() => void review(row.id, 'omitted')} disabled={!note.trim() || verifying}>Omit</Button> : null}
            {!editBlocked && status === 'omitted' ? <Button variant="ghost" size="sm" onClick={() => void review(row.id, 'pending')} disabled={!note.trim() || verifying}>Reopen</Button> : null}
            <span className="basis-full text-xs text-muted-foreground">{row.source.name} · page {row.source.page}{row.reviewNote ? ` · ${row.reviewNote}` : ''}</span>
          </li>
        })}
      </ul>
      {calibrating && page && <CalibrateUnderlayDialog open onOpenChange={setCalibrating} projectId={projectId} underlay={underlay} modelAt={underlay.calibration?.modelOrigin ?? { x: 0, y: 0 }} submit={submit} verifiedPage={{ value: { ...page.info, imageUrl: page.href }, digest: page.digest }} />}
    </section>
  )
}
