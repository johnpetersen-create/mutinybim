'use client'

import { useEffect, useState } from 'react'
import {
  calibrateReferenceRegionAxes,
  isCalibrated,
  measureReferenceArea,
  measureReferencePoints,
  referenceMeasurementStatus,
  referenceRegionFor,
  referenceRegionScaleText,
  referenceScaleY,
  resolveUnderlayVectors,
  REFERENCE_AREA_MAX_RINGS,
  REFERENCE_MEASUREMENT_MAX_POINTS,
  type BimElement,
  type DrawingUnderlay,
  type ReferenceMeasurementKind,
  type ReferenceMeasurementReview,
  type ReferenceRegion,
  type UnderlayVectorData,
  type Vec2,
} from '@permitzip/bim-kernel'
import { formatMeasure, PROFILE_METRIC_MM } from '@permitzip/bim-units'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Badge } from '../../ui/badge'
import { NativeSelect } from '@permitzip/bim-ui'
import {
  ReferencePageCanvas,
  ReferenceRegionDraftSvgOverlay,
  ReferenceRegionsSvgOverlay,
} from './ReferencePageCanvas'
import { newElementId } from '../placement'
import type { SubmitCommand } from '../views-sheets/types'
import { CalibrateUnderlayDialog, distanceMm } from './CalibrateUnderlayDialog'
import { readReferencePdf } from './reference-pdf'
import type { UnderlayPageInfo } from '../../contracts/bim/underlays/formats'

interface RegionDraft {
  readonly regionId: string | null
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
  readonly useDiagonal: boolean
  readonly dax: string
  readonly day: string
  readonly dbx: string
  readonly dby: string
  readonly dDistance: string
  readonly dToleranceMm: string
}

const EMPTY_REGION_DRAFT: RegionDraft = {
  regionId: null,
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
  useDiagonal: false,
  dax: '',
  day: '',
  dbx: '',
  dby: '',
  dDistance: '',
  dToleranceMm: '',
}

type RegionPickMode = 'rect' | 'x' | 'y' | 'diag' | null

interface ActiveRing {
  readonly group: 'outline' | 'deduction'
  readonly index: number
}

type LoadedReferencePage =
  | {
      readonly sourceKind: 'host'
      readonly digest: string
      readonly href: string
      readonly info: UnderlayPageInfo
    }
  | {
      readonly sourceKind: 'vectors'
      readonly digest: string
      readonly vectors: UnderlayVectorData
      readonly info: UnderlayPageInfo
    }

function fmtCoord(v: number): string {
  return String(Math.round(v * 100) / 100)
}

function formatMmAsMeters(mm: number): string {
  const m = mm / 1000
  return `${Number(m.toFixed(4))} m`
}

function parsePoint(xs: string, ys: string): Vec2 | null {
  if (xs.trim() === '' || ys.trim() === '') return null
  const x = Number(xs)
  const y = Number(ys)
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

function regionToDraft(r: ReferenceRegion): RegionDraft {
  return {
    regionId: r.id,
    name: r.name,
    minX: fmtCoord(r.rect.min.x),
    minY: fmtCoord(r.rect.min.y),
    maxX: fmtCoord(r.rect.max.x),
    maxY: fmtCoord(r.rect.max.y),
    ax: fmtCoord(r.a.x),
    ay: fmtCoord(r.a.y),
    bx: fmtCoord(r.b.x),
    by: fmtCoord(r.b.y),
    distance: formatMmAsMeters(r.distanceMm),
    stretched: Boolean(r.calibrationY),
    yax: r.calibrationY ? fmtCoord(r.calibrationY.a.x) : '',
    yay: r.calibrationY ? fmtCoord(r.calibrationY.a.y) : '',
    ybx: r.calibrationY ? fmtCoord(r.calibrationY.b.x) : '',
    yby: r.calibrationY ? fmtCoord(r.calibrationY.b.y) : '',
    yDistance: r.calibrationY ? formatMmAsMeters(r.calibrationY.distanceMm) : '',
    useDiagonal: false,
    dax: '',
    day: '',
    dbx: '',
    dby: '',
    dDistance: '',
    dToleranceMm: '',
  }
}

export function ReferenceMeasurements({ projectId, underlay, elements, submit, editBlocked }: {
  readonly projectId: string
  readonly underlay: DrawingUnderlay
  readonly elements?: Readonly<Record<string, BimElement>>
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
}) {
  const port = useEditorHost().data.underlays
  const { provider, ref, page: pageNo, format } = underlay.source
  const [page, setPage] = useState<LoadedReferencePage | null>(null)
  const [failure, setFailure] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [kind, setKind] = useState<ReferenceMeasurementKind>('count')
  const [outlines, setOutlines] = useState<readonly (readonly Vec2[])[]>([[]])
  const [deductions, setDeductions] = useState<readonly (readonly Vec2[])[]>([])
  const [activeRing, setActiveRing] = useState<ActiveRing>({ group: 'outline', index: 0 })
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [calibrating, setCalibrating] = useState(false)
  const [addingRegion, setAddingRegion] = useState(false)
  const [regionDraft, setRegionDraft] = useState<RegionDraft>(EMPTY_REGION_DRAFT)
  const [regionPickMode, setRegionPickMode] = useState<RegionPickMode>(null)
  const [regionRectCorners, setRegionRectCorners] = useState<readonly Vec2[]>([])
  const [highlight, setHighlight] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [coordinates, setCoordinates] = useState({ x: '', y: '' })

  const resolvedVectors = resolveUnderlayVectors(elements, underlay)
  const embeddedVectors = resolvedVectors.status === 'ready' ? resolvedVectors.vectors : null

  useEffect(() => {
    const controller = new AbortController()
    let href: string | undefined
    setPage(null)
    setOutlines([[]])
    setDeductions([])
    setActiveRing({ group: 'outline', index: 0 })
    setFailure('')
    void readReferencePdf(port, projectId, { provider, ref, page: pageNo, format, name: '' }, controller.signal).then((value) => {
      if (controller.signal.aborted) return
      href = URL.createObjectURL(value.blob)
      setPage({ sourceKind: 'host', digest: value.digest, href, info: value.info })
    }, (err: unknown) => {
      if (controller.signal.aborted) return
      // Synthetic / embedded-vector PDF pages can still be inspected and measured as pending evidence
      // when no raster PDF host port is attached; acceptance still requires real host byte verification.
      if (
        embeddedVectors &&
        underlay.source.sourceDigest &&
        Number.isFinite(embeddedVectors.bounds.maxX) &&
        Number.isFinite(embeddedVectors.bounds.maxY) &&
        embeddedVectors.bounds.maxX > 0 &&
        embeddedVectors.bounds.maxY > 0
      ) {
        setPage({
          sourceKind: 'vectors',
          digest: underlay.source.sourceDigest,
          vectors: embeddedVectors,
          info: {
            fileId: ref,
            name: underlay.source.name,
            format: 'pdf',
            page: pageNo ?? 1,
            pageCount: pageNo ?? 1,
            width: embeddedVectors.bounds.maxX,
            height: embeddedVectors.bounds.maxY,
            imageUrl: '',
            sourceDigest: underlay.source.sourceDigest,
            lineworkUrl: null,
          },
        })
        return
      }
      setFailure(err instanceof Error ? err.message : 'The PDF could not be verified.')
    })
    return () => { controller.abort(); if (href) URL.revokeObjectURL(href) }
  }, [port, projectId, provider, ref, pageNo, format, reload, embeddedVectors, underlay.source.name, underlay.source.sourceDigest])

  const verifiedByHost = page?.sourceKind === 'host'
  const calibrated = isCalibrated(underlay) ? underlay.calibration : null
  const regions = underlay.referenceRegions ?? []
  const ready = Boolean(page && calibrated && underlay.source.sourceDigest === page.digest)
  const pageSize = { x: page?.info.width ?? 0, y: page?.info.height ?? 0 }

  const primaryOutline = outlines[0] ?? []
  const extraOutlines = kind === 'area' ? outlines.slice(1) : []
  const activeDeductions = kind === 'area' ? deductions : []
  const totalPoints =
    primaryOutline.length +
    extraOutlines.reduce((n, ring) => n + ring.length, 0) +
    activeDeductions.reduce((n, ring) => n + ring.length, 0)
  const totalRings = outlines.length + deductions.length

  const activeRegion = totalPoints > 0
    ? referenceRegionFor(
        regions,
        primaryOutline,
        kind,
        extraOutlines.filter((r) => r.length > 0),
        activeDeductions.filter((r) => r.length > 0),
      )
    : null
  const scale = typeof activeRegion === 'object' && activeRegion ? activeRegion : calibrated
  const activeScaleX = scale?.mmPerUnit ?? 0
  const activeScaleY = scale ? referenceScaleY(scale) : 0

  const isMultiArea = kind === 'area' && (outlines.length > 1 || deductions.length > 0)
  const areaMeasure = typeof activeRegion === 'string'
    ? activeRegion
    : isMultiArea
      ? measureReferenceArea(outlines, deductions, pageSize, activeScaleX, activeScaleY)
      : null
  const simpleMeasure = typeof activeRegion === 'string'
    ? activeRegion
    : !isMultiArea
      ? measureReferencePoints(kind, primaryOutline, pageSize, activeScaleX, activeScaleY)
      : null
  const measurementProblem =
    typeof activeRegion === 'string'
      ? activeRegion
      : typeof areaMeasure === 'string'
        ? areaMeasure
        : typeof simpleMeasure === 'string'
          ? simpleMeasure
          : null

  const rows = underlay.referenceMeasurements ?? []
  const selected = rows.find((row) => row.id === highlight && row.source.sourceDigest === page?.digest && row.source.ref === ref && row.source.page === pageNo)
  const displayOutlines: readonly (readonly Vec2[])[] = selected
    ? [selected.points, ...(selected.otherOutlines ?? [])]
    : kind === 'area'
      ? outlines
      : [primaryOutline]
  const displayDeductions: readonly (readonly Vec2[])[] = selected
    ? (selected.deductions ?? [])
    : kind === 'area'
      ? deductions
      : []
  const displayKind = selected?.kind ?? kind
  const activeRegionId =
    selected?.region?.id ??
    (typeof activeRegion === 'object' && activeRegion ? activeRegion.id : null)

  const canDrawMeasurement = ready && !editBlocked && totalPoints < REFERENCE_MEASUREMENT_MAX_POINTS
  const canPickRegion = ready && !editBlocked && !underlay.locked && addingRegion && regionPickMode !== null

  const currentRingPoints =
    activeRing.group === 'outline'
      ? (outlines[activeRing.index] ?? [])
      : (deductions[activeRing.index] ?? [])

  function resetMeasurementDraft(nextKind: ReferenceMeasurementKind = kind) {
    setKind(nextKind)
    setOutlines([[]])
    setDeductions([])
    setActiveRing({ group: 'outline', index: 0 })
    setHighlight(null)
  }

  function addMeasurementPoint(point: Vec2) {
    if (!canDrawMeasurement || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0 || point.x > pageSize.x || point.y > pageSize.y) return
    setHighlight(null)
    if (kind !== 'area' || activeRing.group === 'outline') {
      const idx = kind === 'area' ? activeRing.index : 0
      setOutlines((prev) => prev.map((ring, i) => (i === idx ? [...ring, point] : ring)))
    } else {
      const idx = activeRing.index
      setDeductions((prev) => prev.map((ring, i) => (i === idx ? [...ring, point] : ring)))
    }
  }

  function undoActivePoint() {
    setHighlight(null)
    if (kind !== 'area' || activeRing.group === 'outline') {
      const idx = kind === 'area' ? activeRing.index : 0
      setOutlines((prev) => prev.map((ring, i) => (i === idx ? ring.slice(0, -1) : ring)))
    } else {
      const idx = activeRing.index
      setDeductions((prev) => prev.map((ring, i) => (i === idx ? ring.slice(0, -1) : ring)))
    }
  }

  function clearActiveRing() {
    setHighlight(null)
    if (kind !== 'area' || activeRing.group === 'outline') {
      const idx = kind === 'area' ? activeRing.index : 0
      setOutlines((prev) => prev.map((ring, i) => (i === idx ? [] : ring)))
    } else {
      const idx = activeRing.index
      setDeductions((prev) => prev.map((ring, i) => (i === idx ? [] : ring)))
    }
  }

  function addExtraOutline() {
    if (totalRings >= REFERENCE_AREA_MAX_RINGS) return
    setHighlight(null)
    setOutlines((prev) => {
      const next = [...prev, []]
      setActiveRing({ group: 'outline', index: next.length - 1 })
      return next
    })
  }

  function removeOutline(index: number) {
    if (outlines.length <= 1) return
    setHighlight(null)
    setOutlines((prev) => prev.filter((_, i) => i !== index))
    setActiveRing((cur) => {
      if (cur.group !== 'outline') return cur
      if (cur.index === index) return { group: 'outline', index: Math.max(0, index - 1) }
      if (cur.index > index) return { group: 'outline', index: cur.index - 1 }
      return cur
    })
  }

  function addDeductionRing() {
    if (totalRings >= REFERENCE_AREA_MAX_RINGS) return
    setHighlight(null)
    setDeductions((prev) => {
      const next = [...prev, []]
      setActiveRing({ group: 'deduction', index: next.length - 1 })
      return next
    })
  }

  function removeDeduction(index: number) {
    setHighlight(null)
    setDeductions((prev) => prev.filter((_, i) => i !== index))
    setActiveRing((cur) => {
      if (cur.group !== 'deduction') return cur
      if (cur.index === index) {
        return deductions.length > 1
          ? { group: 'deduction', index: Math.max(0, index - 1) }
          : { group: 'outline', index: 0 }
      }
      if (cur.index > index) return { group: 'deduction', index: cur.index - 1 }
      return cur
    })
  }

  function pickRegionPoint(point: Vec2) {
    if (!canPickRegion) return
    if (regionPickMode === 'rect') {
      const next = regionRectCorners.length >= 2 ? [point] : [...regionRectCorners, point]
      setRegionRectCorners(next)
      if (next.length === 2 && next[0] && next[1]) {
        const minX = Math.min(next[0].x, next[1].x)
        const minY = Math.min(next[0].y, next[1].y)
        const maxX = Math.max(next[0].x, next[1].x)
        const maxY = Math.max(next[0].y, next[1].y)
        setRegionDraft((d) => ({
          ...d,
          minX: fmtCoord(minX),
          minY: fmtCoord(minY),
          maxX: fmtCoord(maxX),
          maxY: fmtCoord(maxY),
        }))
        setRegionPickMode('x')
      }
      return
    }
    if (regionPickMode === 'x') {
      setRegionDraft((d) => {
        if (!d.ax || !d.ay || (d.bx && d.by)) {
          return { ...d, ax: fmtCoord(point.x), ay: fmtCoord(point.y), bx: '', by: '' }
        }
        return { ...d, bx: fmtCoord(point.x), by: fmtCoord(point.y) }
      })
      return
    }
    if (regionPickMode === 'y') {
      setRegionDraft((d) => {
        if (!d.yax || !d.yay || (d.ybx && d.yby)) {
          return { ...d, yax: fmtCoord(point.x), yay: fmtCoord(point.y), ybx: '', yby: '' }
        }
        return { ...d, ybx: fmtCoord(point.x), yby: fmtCoord(point.y) }
      })
      return
    }
    if (regionPickMode === 'diag') {
      setRegionDraft((d) => {
        if (!d.dax || !d.day || (d.dbx && d.dby)) {
          return { ...d, dax: fmtCoord(point.x), day: fmtCoord(point.y), dbx: '', dby: '' }
        }
        return { ...d, dbx: fmtCoord(point.x), dby: fmtCoord(point.y) }
      })
    }
  }

  function handleCanvasPick(point: Vec2) {
    if (canPickRegion) {
      pickRegionPoint(point)
      return
    }
    addMeasurementPoint(point)
  }

  async function checkCurrent(): Promise<string | null> {
    setError(null)
    if (!page) return null
    if (page.sourceKind === 'vectors') return page.digest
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

  function toggleLock() {
    if (editBlocked) return
    const nextLocked = !underlay.locked
    setError(submit({ type: 'edit_underlay', underlayId: underlay.id, locked: nextLocked }, nextLocked ? 'Lock underlay' : 'Unlock underlay'))
  }

  async function record() {
    if (!ready || !calibrated || measurementProblem !== null || !label.trim()) return
    const digest = await checkCurrent()
    if (digest === null) return
    const cmd = isMultiArea
      ? {
          type: 'record_reference_measurement' as const,
          underlayId: underlay.id,
          measurementId: newElementId('measurement'),
          label: label.trim(),
          kind: 'area' as const,
          expectedDigest: digest,
          expectedMmPerUnit: activeScaleX,
          ...(activeScaleY !== activeScaleX ? { expectedMmPerUnitY: activeScaleY } : {}),
          pageSize,
          outlines: outlines.map((ring) => [...ring]),
          ...(deductions.length > 0 ? { deductions: deductions.map((ring) => [...ring]) } : {}),
        }
      : {
          type: 'record_reference_measurement' as const,
          underlayId: underlay.id,
          measurementId: newElementId('measurement'),
          label: label.trim(),
          kind,
          expectedDigest: digest,
          expectedMmPerUnit: activeScaleX,
          ...(activeScaleY !== activeScaleX ? { expectedMmPerUnitY: activeScaleY } : {}),
          pageSize,
          points: [...primaryOutline],
        }
    const refused = submit(cmd, 'Record PDF measurement')
    setError(refused)
    if (!refused) {
      resetMeasurementDraft(kind)
      setLabel('')
    }
  }

  async function review(measurementId: string, review: ReferenceMeasurementReview) {
    if (review === 'accepted' && !verifiedByHost) return
    const digest = review === 'accepted' ? await checkCurrent() : null
    if (review === 'accepted' && !digest) return
    const refused = submit({ type: 'review_reference_measurement', underlayId: underlay.id, measurementId, review, ...(digest ? { observedDigest: digest } : {}), note }, 'Review PDF measurement')
    setError(refused)
    if (!refused) setNote('')
  }

  const parsedRegionDistX = distanceMm(regionDraft.distance)
  const parsedRegionDistY = regionDraft.stretched ? distanceMm(regionDraft.yDistance) : null
  const parsedRegionDistDiag = regionDraft.useDiagonal ? distanceMm(regionDraft.dDistance) : null
  const parsedRegionDiagTol = regionDraft.useDiagonal && regionDraft.dToleranceMm.trim() !== '' ? Number(regionDraft.dToleranceMm) : undefined
  const regionRectMin = parsePoint(regionDraft.minX, regionDraft.minY)
  const regionRectMax = parsePoint(regionDraft.maxX, regionDraft.maxY)
  const regionRect = regionRectMin && regionRectMax ? { min: regionRectMin, max: regionRectMax } : null
  const regionA = parsePoint(regionDraft.ax, regionDraft.ay)
  const regionB = parsePoint(regionDraft.bx, regionDraft.by)
  const regionYA = parsePoint(regionDraft.yax, regionDraft.yay)
  const regionYB = parsePoint(regionDraft.ybx, regionDraft.yby)
  const regionDA = parsePoint(regionDraft.dax, regionDraft.day)
  const regionDB = parsePoint(regionDraft.dbx, regionDraft.dby)
  const regionCalY = regionDraft.stretched && regionYA && regionYB && typeof parsedRegionDistY === 'number'
    ? { a: regionYA, b: regionYB, distanceMm: parsedRegionDistY }
    : undefined
  const regionDiag = regionDraft.useDiagonal && regionDA && regionDB && typeof parsedRegionDistDiag === 'number'
    ? { a: regionDA, b: regionDB, distanceMm: parsedRegionDistDiag, ...(parsedRegionDiagTol !== undefined && Number.isFinite(parsedRegionDiagTol) ? { toleranceMm: parsedRegionDiagTol } : {}) }
    : undefined
  const regionFieldsFilled =
    regionDraft.name.trim() !== '' &&
    regionRect !== null &&
    regionA !== null &&
    regionB !== null &&
    typeof parsedRegionDistX === 'number' &&
    (!regionDraft.stretched || Boolean(regionCalY)) &&
    (!regionDraft.useDiagonal || Boolean(regionDiag))

  const regionPreview = regionFieldsFilled && regionRect && regionA && regionB && typeof parsedRegionDistX === 'number'
    ? calibrateReferenceRegionAxes(
        {
          id: regionDraft.regionId ?? 'draft-region',
          name: regionDraft.name.trim(),
          rect: regionRect,
          a: regionA,
          b: regionB,
          distanceMm: parsedRegionDistX,
          ...(regionCalY ? { calibrationY: regionCalY } : {}),
          ...(regionDiag ? { diagonal: regionDiag } : {}),
        },
        pageSize,
        regions,
      )
    : null

  function openNewRegionForm() {
    setRegionDraft(EMPTY_REGION_DRAFT)
    setRegionRectCorners([])
    setRegionPickMode('rect')
    setAddingRegion(true)
  }

  function openEditRegionForm(r: ReferenceRegion) {
    setRegionDraft(regionToDraft(r))
    setRegionRectCorners([r.rect.min, r.rect.max])
    setRegionPickMode('x')
    setAddingRegion(true)
  }

  function closeRegionForm() {
    setAddingRegion(false)
    setRegionDraft(EMPTY_REGION_DRAFT)
    setRegionRectCorners([])
    setRegionPickMode(null)
  }

  async function saveRegion() {
    if (!ready || !regionFieldsFilled || !regionRect || !regionA || !regionB || typeof parsedRegionDistX !== 'number' || typeof regionPreview === 'string' || !regionPreview) return
    const digest = await checkCurrent()
    if (digest === null) return
    const refused = submit({
      type: 'calibrate_reference_region',
      underlayId: underlay.id,
      regionId: regionDraft.regionId ?? newElementId('region'),
      name: regionDraft.name.trim(),
      expectedDigest: digest,
      pageSize,
      rect: regionRect,
      a: regionA,
      b: regionB,
      distanceMm: parsedRegionDistX,
      ...(regionCalY ? { calibrationY: regionCalY } : {}),
      ...(regionDiag ? { diagonal: regionDiag } : {}),
    }, `${regionDraft.regionId ? 'Recalibrate' : 'Calibrate'} scale region ${regionDraft.name.trim()}`)
    setError(refused)
    if (!refused) closeRegionForm()
  }

  const draftXPoints = [regionA, regionB].filter((p): p is Vec2 => p !== null)
  const draftYPoints = [regionYA, regionYB].filter((p): p is Vec2 => p !== null)
  const draftDiagPoints = [regionDA, regionDB].filter((p): p is Vec2 => p !== null)
  const dotRadius = Math.max(pageSize.x, pageSize.y) / 160

  return (
    <section aria-label="PDF reference measurements" className="flex flex-col gap-3">
      {editBlocked && <p className="text-sm text-muted-foreground">{editBlocked}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {failure ? <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-sm">{failure}</p><Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)}>Retry page</Button></div> : null}
      {!page && !failure ? <p role="status" className="text-sm">Verifying the page…</p> : null}
      {page ? <>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-muted-foreground">
            {underlay.source.name} · page {page.info.page} ·{' '}
            {page.sourceKind === 'vectors'
              ? 'Embedded vector preview (verify PDF bytes on a host before accepting)'
              : page.digest.startsWith('preview-')
                ? 'Preview bytes verified'
                : 'PDF bytes identified by the host'}
          </p>
          {calibrated ? (
            <Badge variant="secondary" data-testid="reference-page-scale">
              Page scale {referenceRegionScaleText(calibrated.mmPerUnit, calibrated.mmPerUnitY)}
            </Badge>
          ) : null}
          {ready && !editBlocked ? (
            <>
              {underlay.locked ? (
                <Button size="sm" variant="outline" onClick={toggleLock} data-testid="reference-toggle-lock">
                  Unlock to edit scale
                </Button>
              ) : (
                <>
                  <Button size="sm" variant="outline" onClick={() => setCalibrating(true)} data-testid="reference-change-scale">Change scale</Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => (addingRegion ? closeRegionForm() : openNewRegionForm())}
                    data-testid="reference-toggle-region-form"
                  >
                    {addingRegion ? 'Hide scale region' : 'Add scale region'}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={toggleLock} data-testid="reference-toggle-lock">Lock</Button>
                </>
              )}
            </>
          ) : null}
        </div>
        {regions.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="reference-regions-list">
            <span className="text-xs text-muted-foreground">Named regions:</span>
            {regions.map((r) => (
              <span key={r.id} className="inline-flex items-center gap-1">
                <Badge variant={activeRegionId === r.id ? 'default' : 'outline'}>
                  {r.name} · {referenceRegionScaleText(r.mmPerUnit, r.mmPerUnitY)}
                </Badge>
                {ready && !editBlocked && !underlay.locked ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-1.5 text-xs"
                    onClick={() => openEditRegionForm(r)}
                    data-testid={`edit-region-${r.id}`}
                  >
                    Edit
                  </Button>
                ) : null}
              </span>
            ))}
          </div>
        ) : null}
        {underlay.source.sourceDigest !== page.digest ? <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm">{underlay.source.sourceDigest ? 'This page differs from the saved reference. Old measurements will be stale.' : 'Pin this page before taking measurements.'}</p>
          <Button size="sm" variant="outline" onClick={() => void pinPage()} disabled={Boolean(editBlocked) || verifying || underlay.locked}>Use current page and reset scale</Button>
        </div> : !calibrated ? <Button size="sm" variant="outline" className="self-start" onClick={() => setCalibrating(true)} disabled={Boolean(editBlocked) || underlay.locked}>Set scale</Button> : null}
        {ready && addingRegion && !editBlocked && !underlay.locked ? (
          <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-xs" data-testid="reference-region-form">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium text-foreground">
                {regionDraft.regionId ? `Recalibrate scale region "${regionDraft.name || regionDraft.regionId}"` : 'Calibrate named scale region'} (click canvas or type page points)
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant={regionPickMode === 'rect' ? 'default' : 'outline'}
                  onClick={() => setRegionPickMode(regionPickMode === 'rect' ? null : 'rect')}
                  data-testid="region-pick-rect"
                >
                  Pick rect ({regionRect ? '2/2' : `${regionRectCorners.length}/2`})
                </Button>
                <Button
                  size="sm"
                  variant={regionPickMode === 'x' ? 'default' : 'outline'}
                  onClick={() => setRegionPickMode(regionPickMode === 'x' ? null : 'x')}
                  data-testid="region-pick-x"
                >
                  Pick X ref ({draftXPoints.length}/2)
                </Button>
                {regionDraft.stretched ? (
                  <Button
                    size="sm"
                    variant={regionPickMode === 'y' ? 'default' : 'outline'}
                    onClick={() => setRegionPickMode(regionPickMode === 'y' ? null : 'y')}
                    data-testid="region-pick-y"
                  >
                    Pick Y ref ({draftYPoints.length}/2)
                  </Button>
                ) : null}
                {regionDraft.useDiagonal ? (
                  <Button
                    size="sm"
                    variant={regionPickMode === 'diag' ? 'default' : 'outline'}
                    onClick={() => setRegionPickMode(regionPickMode === 'diag' ? null : 'diag')}
                    data-testid="region-pick-diag"
                  >
                    Pick diag ({draftDiagPoints.length}/2)
                  </Button>
                ) : null}
              </div>
            </div>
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
              <Button size="sm" variant={regionDraft.useDiagonal ? 'default' : 'outline'} onClick={() => setRegionDraft((d) => ({ ...d, useDiagonal: !d.useDiagonal }))} data-testid="region-toggle-diagonal">
                {regionDraft.useDiagonal ? 'Diagonal check on' : '+ Diagonal check'}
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
            {regionDraft.useDiagonal ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">Diag:</span>
                <Input aria-label="Region diagonal point A x" type="number" placeholder="dA.x" className="w-20" value={regionDraft.dax} onChange={(e) => setRegionDraft((d) => ({ ...d, dax: e.target.value }))} />
                <Input aria-label="Region diagonal point A y" type="number" placeholder="dA.y" className="w-20" value={regionDraft.day} onChange={(e) => setRegionDraft((d) => ({ ...d, day: e.target.value }))} />
                <Input aria-label="Region diagonal point B x" type="number" placeholder="dB.x" className="w-20" value={regionDraft.dbx} onChange={(e) => setRegionDraft((d) => ({ ...d, dbx: e.target.value }))} />
                <Input aria-label="Region diagonal point B y" type="number" placeholder="dB.y" className="w-20" value={regionDraft.dby} onChange={(e) => setRegionDraft((d) => ({ ...d, dby: e.target.value }))} />
                <Input aria-label="Region diagonal real distance" placeholder="1.45 m" className="w-24" value={regionDraft.dDistance} onChange={(e) => setRegionDraft((d) => ({ ...d, dDistance: e.target.value }))} />
                <Input aria-label="Region diagonal tolerance mm" type="number" min={0} step="any" placeholder="Tol mm" className="w-20" value={regionDraft.dToleranceMm} onChange={(e) => setRegionDraft((d) => ({ ...d, dToleranceMm: e.target.value }))} />
              </div>
            ) : null}
            {typeof regionPreview === 'string' ? <p role="alert" className="text-destructive" data-testid="region-validation-error">{regionPreview}</p> : null}
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={() => void saveRegion()} disabled={!regionFieldsFilled || typeof regionPreview === 'string' || !regionPreview || verifying} data-testid="save-scale-region">
                {regionDraft.regionId ? 'Update scale region' : 'Save scale region'}
              </Button>
              <Button size="sm" variant="ghost" onClick={closeRegionForm}>Cancel</Button>
            </div>
          </div>
        ) : null}
        <div className="max-h-[45vh] overflow-auto rounded-md border">
          <ReferencePageCanvas
            src={page.sourceKind === 'host' ? page.href : undefined}
            vectors={page.sourceKind === 'vectors' ? page.vectors : undefined}
            alt={`${underlay.source.name} page ${page.info.page}`}
            width={pageSize.x}
            height={pageSize.y}
            testId="reference-measurement-canvas"
            onPick={canPickRegion || canDrawMeasurement ? handleCanvasPick : undefined}
          >
            <ReferenceRegionsSvgOverlay
              regions={regions}
              pageWidth={pageSize.x}
              pageHeight={pageSize.y}
              activeRegionId={activeRegionId}
            />
            {addingRegion ? (
              <ReferenceRegionDraftSvgOverlay
                pageWidth={pageSize.x}
                pageHeight={pageSize.y}
                rectCorners={regionRectCorners}
                rect={regionRect}
                xPoints={draftXPoints}
                yPoints={regionDraft.stretched ? draftYPoints : undefined}
                diagPoints={regionDraft.useDiagonal ? draftDiagPoints : undefined}
              />
            ) : null}
            {displayOutlines.map((ring, idx) => {
              const isActiveOutline = !selected && kind === 'area' && activeRing.group === 'outline' && activeRing.index === idx
              const ptsAttr = ring.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')
              return (
                <g key={`outline-${idx}`} data-ring-kind="outline" data-ring-index={idx}>
                  {displayKind === 'area' && ring.length >= 3 ? (
                    <polygon
                      points={ptsAttr}
                      fill="var(--mutiny-selection)"
                      fillOpacity={isActiveOutline ? 0.18 : 0.12}
                      stroke="var(--mutiny-selection)"
                      strokeWidth={isActiveOutline ? 2.5 : 1.8}
                      vectorEffect="non-scaling-stroke"
                    />
                  ) : displayKind !== 'count' && ring.length >= 2 ? (
                    <polyline
                      points={ptsAttr}
                      fill="none"
                      stroke="var(--mutiny-selection)"
                      strokeWidth={2}
                      vectorEffect="non-scaling-stroke"
                    />
                  ) : null}
                  {ring.map((p, i) => (
                    <circle key={`o-${idx}-${i}`} cx={p.x} cy={pageSize.y - p.y} r={dotRadius} fill="var(--mutiny-selection)" />
                  ))}
                </g>
              )
            })}
            {displayKind === 'area' && displayDeductions.map((ring, idx) => {
              const isActiveHole = !selected && activeRing.group === 'deduction' && activeRing.index === idx
              const ptsAttr = ring.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')
              return (
                <g key={`deduction-${idx}`} data-ring-kind="deduction" data-ring-index={idx}>
                  {ring.length >= 3 ? (
                    <polygon
                      points={ptsAttr}
                      className="fill-rose-500/20 stroke-rose-600 dark:fill-rose-400/25 dark:stroke-rose-400"
                      strokeDasharray="5 3"
                      strokeWidth={isActiveHole ? 2.5 : 1.8}
                      vectorEffect="non-scaling-stroke"
                    />
                  ) : ring.length >= 2 ? (
                    <polyline
                      points={ptsAttr}
                      fill="none"
                      className="stroke-rose-600 dark:stroke-rose-400"
                      strokeDasharray="5 3"
                      strokeWidth={2}
                      vectorEffect="non-scaling-stroke"
                    />
                  ) : null}
                  {ring.map((p, i) => (
                    <circle key={`d-${idx}-${i}`} cx={p.x} cy={pageSize.y - p.y} r={dotRadius} className="fill-rose-600 dark:fill-rose-400" />
                  ))}
                </g>
              )
            })}
          </ReferencePageCanvas>
        </div>
        {ready && !editBlocked ? <>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-label="Measurement type"
              value={kind}
              onChange={(event) => resetMeasurementDraft(event.target.value as ReferenceMeasurementKind)}
              data-testid="measurement-kind-select"
            >
              <option value="count">Count</option><option value="length">Length</option><option value="area">Area</option>
            </NativeSelect>
            <Input aria-label="Measurement name" className="w-44" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Measurement name" />
            <Button size="sm" variant="outline" onClick={undoActivePoint} disabled={currentRingPoints.length === 0 || verifying}>Undo point</Button>
            <Button size="sm" onClick={() => void record()} disabled={!label.trim() || measurementProblem !== null || verifying} data-testid="record-reference-measurement">
              Record for review
            </Button>
            {typeof activeRegion === 'object' && activeRegion ? (
              <Badge variant="outline" data-testid="active-region-badge">
                Using {activeRegion.name} ({referenceRegionScaleText(activeRegion.mmPerUnit, activeRegion.mmPerUnitY)})
              </Badge>
            ) : null}
            <span
              className={`text-xs ${measurementProblem && totalPoints > 0 && !measurementProblem.startsWith('Pick at least') ? 'text-destructive font-medium' : 'text-muted-foreground'}`}
              role="status"
              data-testid="reference-measurement-preview"
            >
              {measurementProblem
                ? measurementProblem
                : areaMeasure && typeof areaMeasure !== 'string'
                  ? `Net ${formatMeasure(areaMeasure.quantity, PROFILE_METRIC_MM)}`
                  : simpleMeasure && typeof simpleMeasure !== 'string'
                    ? formatMeasure(simpleMeasure, PROFILE_METRIC_MM)
                    : ''}
            </span>
            {areaMeasure && typeof areaMeasure !== 'string' ? (
              <Badge variant="secondary" data-testid="reference-area-breakdown">
                Gross {formatMeasure(areaMeasure.gross, PROFILE_METRIC_MM)} − Deducted {formatMeasure(areaMeasure.deducted, PROFILE_METRIC_MM)}
              </Badge>
            ) : null}
          </div>
          {kind === 'area' ? (
            <div className="flex flex-wrap items-center gap-1.5 rounded-md border bg-muted/30 p-2 text-xs" data-testid="area-rings-toolbar">
              <span className="font-medium text-muted-foreground">Area pieces &amp; holes:</span>
              {outlines.map((ring, idx) => {
                const active = activeRing.group === 'outline' && activeRing.index === idx
                return (
                  <span key={`outline-pill-${idx}`} className="inline-flex items-center gap-0.5">
                    <Button
                      size="sm"
                      variant={active ? 'default' : 'outline'}
                      className="h-7 px-2 text-xs"
                      onClick={() => { setHighlight(null); setActiveRing({ group: 'outline', index: idx }) }}
                      data-testid={`select-outline-${idx}`}
                    >
                      Outline {idx + 1} ({ring.length} pts)
                    </Button>
                    {outlines.length > 1 ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-1.5 text-xs text-muted-foreground hover:text-destructive"
                        aria-label={`Remove Outline ${idx + 1}`}
                        onClick={() => removeOutline(idx)}
                        data-testid={`remove-outline-${idx}`}
                      >
                        ×
                      </Button>
                    ) : null}
                  </span>
                )
              })}
              {deductions.map((ring, idx) => {
                const active = activeRing.group === 'deduction' && activeRing.index === idx
                return (
                  <span key={`deduction-pill-${idx}`} className="inline-flex items-center gap-0.5">
                    <Button
                      size="sm"
                      variant={active ? 'destructive' : 'outline'}
                      className={active ? 'h-7 px-2 text-xs' : 'h-7 border-rose-500/50 px-2 text-xs text-rose-700 dark:border-rose-400/50 dark:text-rose-300'}
                      onClick={() => { setHighlight(null); setActiveRing({ group: 'deduction', index: idx }) }}
                      data-testid={`select-deduction-${idx}`}
                    >
                      Hole {idx + 1} ({ring.length} pts)
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-1.5 text-xs text-muted-foreground hover:text-destructive"
                      aria-label={`Remove Hole ${idx + 1}`}
                      onClick={() => removeDeduction(idx)}
                      data-testid={`remove-deduction-${idx}`}
                    >
                      ×
                    </Button>
                  </span>
                )
              })}
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                onClick={addExtraOutline}
                disabled={totalRings >= REFERENCE_AREA_MAX_RINGS || verifying}
                data-testid="add-area-outline"
              >
                + Add outline
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                onClick={addDeductionRing}
                disabled={totalRings >= REFERENCE_AREA_MAX_RINGS || verifying}
                data-testid="add-area-deduction"
              >
                + Add deduction (hole)
              </Button>
              {currentRingPoints.length > 0 ? (
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={clearActiveRing} data-testid="clear-active-ring">
                  Clear ring
                </Button>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="Page x in points" type="number" placeholder="Page x" className="w-24" value={coordinates.x} onChange={(e) => setCoordinates((c) => ({ ...c, x: e.target.value }))} />
            <Input aria-label="Page y in points from bottom" type="number" placeholder="Page y" className="w-24" value={coordinates.y} onChange={(e) => setCoordinates((c) => ({ ...c, y: e.target.value }))} />
            <Button
              size="sm"
              variant="outline"
              disabled={!canDrawMeasurement || !coordinates.x || !coordinates.y}
              onClick={() => addMeasurementPoint({ x: Number(coordinates.x), y: Number(coordinates.y) })}
            >
              Add page point
            </Button>
            <span className="text-xs text-muted-foreground">
              {kind === 'area'
                ? `Adding to ${activeRing.group === 'outline' ? `Outline ${activeRing.index + 1}` : `Hole ${activeRing.index + 1}`} · PDF points from the lower left`
                : 'PDF points from the lower left'}
            </span>
          </div>
        </> : null}
      </> : null}
      {rows.length > 0 && !editBlocked ? <Input aria-label="Review reason" placeholder="Reason for accepting or omitting" value={note} maxLength={400} onChange={(e) => setNote(e.target.value)} /> : null}
      <ul className="space-y-1">
        {rows.map((row) => {
          const status = referenceMeasurementStatus(underlay, row, verifiedByHost ? page?.digest : undefined)
          const outlineCount = row.kind === 'area' ? 1 + (row.otherOutlines?.length ?? 0) : 0
          const holeCount = row.deductions?.length ?? 0
          return <li key={row.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
            <span>{row.label} · {formatMeasure(row.quantity, PROFILE_METRIC_MM)}</span>
            <Badge variant="secondary">{status}</Badge>
            {row.gross && row.deducted ? (
              <Badge variant="outline">
                Gross {formatMeasure(row.gross, PROFILE_METRIC_MM)} − Deducted {formatMeasure(row.deducted, PROFILE_METRIC_MM)}
              </Badge>
            ) : null}
            {outlineCount > 1 || holeCount > 0 ? (
              <Badge variant="outline">
                {outlineCount} {outlineCount === 1 ? 'outline' : 'outlines'}{holeCount > 0 ? ` · ${holeCount} ${holeCount === 1 ? 'hole' : 'holes'}` : ''}
              </Badge>
            ) : null}
            {row.region ? <Badge variant="outline">{row.region.name} · {referenceRegionScaleText(row.region.mmPerUnit, row.region.mmPerUnitY)}</Badge> : null}
            {row.source.sourceDigest === page?.digest && row.source.ref === ref && row.source.page === pageNo ? <Button variant="link" size="sm" onClick={() => setHighlight(row.id)}>Show on page</Button> : null}
            {!editBlocked && status === 'pending' ? <Button variant="outline" size="sm" onClick={() => void review(row.id, 'accepted')} disabled={!ready || !verifiedByHost || !note.trim() || verifying} title={!verifiedByHost ? 'Verify PDF bytes on a host before accepting.' : undefined}>Accept</Button> : null}
            {!editBlocked && status !== 'omitted' ? <Button variant="ghost" size="sm" onClick={() => void review(row.id, 'omitted')} disabled={!note.trim() || verifying}>Omit</Button> : null}
            {!editBlocked && status === 'omitted' ? <Button variant="ghost" size="sm" onClick={() => void review(row.id, 'pending')} disabled={!note.trim() || verifying}>Reopen</Button> : null}
            <span className="basis-full text-xs text-muted-foreground">{row.source.name} · page {row.source.page}{row.reviewNote ? ` · ${row.reviewNote}` : ''}</span>
          </li>
        })}
      </ul>
      {calibrating && page && (
        <CalibrateUnderlayDialog
          open
          onOpenChange={setCalibrating}
          projectId={projectId}
          underlay={underlay}
          modelAt={underlay.calibration?.modelOrigin ?? { x: 0, y: 0 }}
          submit={submit}
          verifiedPage={{
            value: { ...page.info, imageUrl: page.sourceKind === 'host' ? page.href : '' },
            digest: page.digest,
            ...(page.sourceKind === 'vectors' ? { vectors: page.vectors } : {}),
          }}
        />
      )}
    </section>
  )
}
