'use client'
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, CheckCircle2, CircleAlert, Plus, Save, SlidersHorizontal, Trash2 } from 'lucide-react'
import {
  SCHEDULE_DAY_TYPES,
  SCHEDULE_VALUE_TYPES,
  elementsOfKind,
  evaluatePerformanceCurve1D,
  evaluatePerformanceCurve2D,
  gridToOperatingSchedule,
  gridToPerformanceCurve,
  operatingScheduleToGrid,
  organizationOf,
  performanceCurveToGrid,
  type Command,
  type ModelState,
  type PerformanceCurve,
  type PerformanceCurveGrid,
  type ScheduleDayType,
  type ScheduleGrid,
  type ScheduleValueType,
} from '@permitzip/bim-kernel'
import { verifyEquipmentCutSheet } from '@permitzip/bim-pack-thermal'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/tabs'

const CURVE_KINDS: readonly PerformanceCurve['kind'][] = [
  'table_lookup',
  'quadratic',
  'cubic',
  'biquadratic',
  'table_lookup_nd',
]

const CURVE_KIND_LABELS: Readonly<Record<PerformanceCurve['kind'], string>> = {
  table_lookup: '1D Lookup Table',
  table_lookup_nd: 'N-D Lookup Table',
  quadratic: 'Quadratic (c0 + c1·x + c2·x²)',
  cubic: 'Cubic (c0 + c1·x + c2·x² + c3·x³)',
  biquadratic: 'Biquadratic (2-variable)',
}

const VALUE_TYPE_LABELS: Readonly<Record<ScheduleValueType, string>> = {
  fraction: 'Fraction (0–1)',
  temperature: 'Temperature',
  on_off: 'On / Off (0 or 1)',
  control_type: 'Control Type',
  activity_level: 'Activity Level',
  number: 'Number',
}

const DAY_TYPE_LABELS: Readonly<Record<ScheduleDayType, string>> = {
  weekday: 'Weekday',
  saturday: 'Saturday',
  sunday: 'Sunday',
  holiday: 'Holiday',
  summer_design_day: 'Summer DD',
  winter_design_day: 'Winter DD',
  all_days: 'All days',
  all_other_days: 'All other days',
}

const OFFICE_HOURLY: readonly number[] = [
  0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.1, 0.3, 0.9, 0.95, 0.95, 0.95,
  0.8, 0.95, 0.95, 0.95, 0.9, 0.5, 0.25, 0.15, 0.1, 0.05, 0.05, 0.05,
]

/** Create a starter 24-hour schedule grid for authoring a new operating schedule. */
export function createDefaultScheduleGrid(id = 'office-occupancy', name = 'Office Occupancy'): ScheduleGrid {
  return {
    id,
    name,
    valueType: 'fraction',
    minValue: 0,
    maxValue: 1,
    rows: [
      {
        ruleIndex: 0,
        throughMonth: 12,
        throughDay: 31,
        dayTypes: ['weekday'],
        hourly: [...OFFICE_HOURLY],
      },
      {
        ruleIndex: 1,
        throughMonth: 12,
        throughDay: 31,
        dayTypes: ['all_other_days'],
        hourly: new Array<number>(24).fill(0.05),
      },
    ],
  }
}

/** Create a starter performance curve grid for the selected curve kind. */
export function createDefaultCurveGrid(kind: PerformanceCurve['kind']): PerformanceCurveGrid {
  switch (kind) {
    case 'table_lookup':
      return {
        kind: 'table_lookup',
        independentVar: 'plr',
        dependentVar: 'eir_f_plr',
        interpolation: 'linear',
        extrapolation: 'clamp',
        rows: [
          { x: 0.0, y: 0.2 },
          { x: 0.25, y: 0.35 },
          { x: 0.5, y: 0.55 },
          { x: 0.75, y: 0.78 },
          { x: 1.0, y: 1.0 },
        ],
        minX: 0,
        maxX: 1,
      }
    case 'quadratic':
      return {
        kind: 'quadratic',
        independentVar: 'plr',
        dependentVar: 'eir_f_plr',
        coefficients: [0.15, 0.65, 0.2],
        minX: 0,
        maxX: 1,
      }
    case 'cubic':
      return {
        kind: 'cubic',
        independentVar: 'flow_fraction',
        dependentVar: 'power_fraction',
        coefficients: [0.05, 0.15, 0.3, 0.5],
        minX: 0,
        maxX: 1,
      }
    case 'biquadratic':
      return {
        kind: 'biquadratic',
        independentVars: ['entering_wb_c', 'outdoor_db_c'],
        independentUnits: ['C', 'C'],
        dependentVar: 'cap_f_t',
        coefficients: [0.942587793, 0.009543347, 0.00068377, -0.011042676, 0.000005249, -0.00000972],
        minX: 12.78,
        maxX: 23.89,
        minY: 18.0,
        maxY: 46.11,
      }
    case 'table_lookup_nd':
      return {
        kind: 'table_lookup_nd',
        dependentVar: 'cap_f_t',
        axes: [
          { variable: 'entering_wb_c', unit: 'C', values: [15, 19.4, 24], interpolation: 'linear', extrapolation: 'clamp' },
          { variable: 'outdoor_db_c', unit: 'C', values: [25, 35, 45], interpolation: 'linear', extrapolation: 'clamp' },
        ],
        values: [0.96, 0.89, 0.81, 1.04, 1.0, 0.92, 1.12, 1.08, 1.0],
      }
  }
}

/** Validate a schedule grid and build an `upsert_operating_schedule` command. */
export function buildUpsertScheduleCommand(
  grid: ScheduleGrid,
): { readonly ok: true; readonly command: Command } | { readonly ok: false; readonly issues: readonly string[] } {
  if (!grid.id.trim()) return { ok: false, issues: ['Schedule ID is required.'] }
  if (!grid.name.trim()) return { ok: false, issues: ['Schedule name is required.'] }
  const res = gridToOperatingSchedule(grid)
  if (!res.ok) return { ok: false, issues: res.issues }
  return { ok: true, command: { type: 'upsert_operating_schedule', schedule: res.schedule } }
}

/** Build a `delete_operating_schedule` command. */
export function buildDeleteScheduleCommand(key: string): Command {
  return { type: 'delete_operating_schedule', key: key.trim() }
}

/** Validate a curve grid and build an `upsert_performance_curve` command. */
export function buildUpsertCurveCommand(
  key: string,
  name: string,
  grid: PerformanceCurveGrid,
): { readonly ok: true; readonly command: Command } | { readonly ok: false; readonly issues: readonly string[] } {
  const trimmedKey = key.trim()
  if (!trimmedKey) return { ok: false, issues: ['Curve key is required.'] }
  const res = gridToPerformanceCurve(grid)
  if (!res.ok) return { ok: false, issues: res.issues }
  const trimmedName = name.trim()
  return {
    ok: true,
    command: {
      type: 'upsert_performance_curve',
      key: trimmedKey,
      ...(trimmedName ? { name: trimmedName } : {}),
      curve: res.curve,
    },
  }
}

/** Build a `delete_performance_curve` command. */
export function buildDeleteCurveCommand(key: string): Command {
  return { type: 'delete_performance_curve', key: key.trim() }
}

export interface CurvePreviewSeries {
  readonly series: ReadonlyArray<{
    readonly label: string
    readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>
  }>
  readonly rawPoints: ReadonlyArray<{ readonly x: number; readonly y: number }>
}

/** Sample a validated `PerformanceCurve` into SVG-ready polyline series. */
export function sampleCurvePreviewSeries(curve: PerformanceCurve): CurvePreviewSeries {
  if (curve.kind === 'table_lookup') {
    const sorted = [...curve.points].sort((a, b) => a.x - b.x)
    if (sorted.length === 0) return { series: [], rawPoints: [] }
    const xLo = curve.minX ?? sorted[0]!.x
    const xHi = curve.maxX ?? sorted[sorted.length - 1]!.x
    const span = xHi > xLo ? xHi - xLo : 1
    const pts: Array<{ x: number; y: number }> = []
    for (let i = 0; i <= 28; i += 1) {
      const x = xLo + (span * i) / 28
      const y = evaluatePerformanceCurve1D(curve, x)
      if (y !== null) pts.push({ x, y })
    }
    return { series: [{ label: curve.dependentVar, points: pts }], rawPoints: sorted }
  }

  if (curve.kind === 'quadratic' || curve.kind === 'cubic') {
    const xLo = curve.minX ?? 0
    const xHi = curve.maxX ?? (xLo + 1)
    const span = xHi > xLo ? xHi - xLo : 1
    const pts: Array<{ x: number; y: number }> = []
    for (let i = 0; i <= 28; i += 1) {
      const x = xLo + (span * i) / 28
      const y = evaluatePerformanceCurve1D(curve, x)
      if (y !== null) pts.push({ x, y })
    }
    return { series: [{ label: curve.dependentVar, points: pts }], rawPoints: [] }
  }

  if (curve.kind === 'biquadratic') {
    const xLo = curve.minX ?? 0
    const xHi = curve.maxX ?? 1
    const yLo = curve.minY ?? 0
    const yHi = curve.maxY ?? 1
    const xSpan = xHi > xLo ? xHi - xLo : 1
    const ySlices = yHi > yLo ? [yLo, (yLo + yHi) / 2, yHi] : [yLo]
    const series = ySlices.map((yv) => {
      const pts: Array<{ x: number; y: number }> = []
      for (let i = 0; i <= 20; i += 1) {
        const x = xLo + (xSpan * i) / 20
        const z = evaluatePerformanceCurve2D(curve, x, yv)
        if (z !== null) pts.push({ x, y: z })
      }
      return { label: `${curve.independentVars[1]}=${Math.round(yv * 10) / 10}`, points: pts }
    })
    return { series, rawPoints: [] }
  }

  // table_lookup_nd
  const ax0 = curve.axes[0]
  if (!ax0 || ax0.values.length === 0) return { series: [], rawPoints: [] }
  if (curve.axes.length === 1) {
    const pts = ax0.values.map((x, idx) => ({ x, y: curve.values[idx] ?? 0 }))
    return { series: [{ label: curve.dependentVar, points: pts }], rawPoints: pts }
  }
  const ax1 = curve.axes[1]!
  const xLo = ax0.values[0]!
  const xHi = ax0.values[ax0.values.length - 1]!
  const xSpan = xHi > xLo ? xHi - xLo : 1
  const slices =
    ax1.values.length <= 3
      ? ax1.values
      : [ax1.values[0]!, ax1.values[Math.floor(ax1.values.length / 2)]!, ax1.values[ax1.values.length - 1]!]
  const series = slices.map((yv) => {
    const pts: Array<{ x: number; y: number }> = []
    for (let i = 0; i <= 20; i += 1) {
      const x = xLo + (xSpan * i) / 20
      const z = evaluatePerformanceCurve2D(curve, x, yv)
      if (z !== null) pts.push({ x, y: z })
    }
    return { label: `${ax1.variable}=${yv}`, points: pts }
  })
  return { series, rawPoints: [] }
}

function ScheduleSparkline({ hourly, minVal, maxVal }: { readonly hourly: readonly number[]; readonly minVal?: number; readonly maxVal?: number }) {
  const vals = hourly.slice(0, 24).map((v) => (Number.isFinite(v) ? v : 0))
  const dataMin = Math.min(...vals, minVal ?? 0)
  const dataMax = Math.max(...vals, maxVal ?? 1)
  const span = dataMax > dataMin ? dataMax - dataMin : 1
  const padL = 26
  const padR = 8
  const padT = 8
  const padB = 18
  const w = 260
  const h = 84
  const plotW = w - padL - padR
  const plotH = h - padT - padB
  const yAt = (v: number) => padT + plotH - ((v - dataMin) / span) * plotH
  const xAt = (hr: number) => padL + (hr / 24) * plotW

  const stepParts: string[] = []
  for (let i = 0; i < vals.length; i += 1) {
    const x0 = xAt(i)
    const x1 = xAt(i + 1)
    const y = yAt(vals[i]!)
    if (i === 0) stepParts.push(`M ${x0.toFixed(1)} ${y.toFixed(1)}`)
    else stepParts.push(`L ${x0.toFixed(1)} ${y.toFixed(1)}`)
    stepParts.push(`L ${x1.toFixed(1)} ${y.toFixed(1)}`)
  }
  const linePath = stepParts.join(' ')
  const areaPath = vals.length > 0 ? `${linePath} L ${xAt(24).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${xAt(0).toFixed(1)} ${(padT + plotH).toFixed(1)} Z` : ''

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label="24-hour operating schedule profile"
      className="h-auto w-full rounded-md border border-border bg-muted/30"
      data-testid="schedule-sparkline"
    >
      <line x1={padL} y1={padT} x2={w - padR} y2={padT} className="stroke-border" strokeWidth={0.6} strokeDasharray="2 2" />
      <line x1={padL} y1={padT + plotH} x2={w - padR} y2={padT + plotH} className="stroke-border" strokeWidth={0.8} />
      {areaPath ? <path d={areaPath} className="fill-primary/15" /> : null}
      {linePath ? <path d={linePath} className="fill-none stroke-primary" strokeWidth={1.6} /> : null}
      <text x={padL - 3} y={padT + 4} textAnchor="end" className="fill-muted-foreground text-[7px] tabular-nums">
        {Math.round(dataMax * 100) / 100}
      </text>
      <text x={padL - 3} y={padT + plotH} textAnchor="end" className="fill-muted-foreground text-[7px] tabular-nums">
        {Math.round(dataMin * 100) / 100}
      </text>
      {[0, 6, 12, 18, 24].map((hr) => (
        <text key={hr} x={xAt(hr)} y={h - 4} textAnchor="middle" className="fill-muted-foreground text-[7px] tabular-nums">
          {hr}h
        </text>
      ))}
    </svg>
  )
}

function CurveSparkline({ curve }: { readonly curve: PerformanceCurve | null }) {
  const preview = useMemo(() => (curve ? sampleCurvePreviewSeries(curve) : { series: [], rawPoints: [] }), [curve])
  const allPts = preview.series.flatMap((s) => s.points).concat(preview.rawPoints)
  if (!curve || allPts.length === 0) {
    return (
      <div
        className="flex h-20 items-center justify-center rounded-md border border-border bg-muted/30 text-[11px] text-muted-foreground"
        data-testid="curve-sparkline"
      >
        Enter valid curve points or coefficients to preview.
      </div>
    )
  }
  const minX = Math.min(...allPts.map((p) => p.x))
  const maxX = Math.max(...allPts.map((p) => p.x))
  const minY = Math.min(...allPts.map((p) => p.y))
  const maxY = Math.max(...allPts.map((p) => p.y))
  const spanX = maxX > minX ? maxX - minX : 1
  const spanY = maxY > minY ? maxY - minY : 1
  const padL = 30
  const padR = 10
  const padT = 8
  const padB = 18
  const w = 260
  const h = 92
  const plotW = w - padL - padR
  const plotH = h - padT - padB
  const xAt = (x: number) => padL + ((x - minX) / spanX) * plotW
  const yAt = (y: number) => padT + plotH - ((y - minY) / spanY) * plotH
  const strokeClasses = ['stroke-primary', 'stroke-info-600', 'stroke-warning-600'] as const

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label="Performance curve sparkline preview"
      className="h-auto w-full rounded-md border border-border bg-muted/30"
      data-testid="curve-sparkline"
    >
      <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} className="stroke-border" strokeWidth={0.8} />
      <line x1={padL} y1={padT + plotH} x2={w - padR} y2={padT + plotH} className="stroke-border" strokeWidth={0.8} />
      {preview.series.map((s, idx) => {
        const d = s.points
          .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(p.x).toFixed(1)} ${yAt(p.y).toFixed(1)}`)
          .join(' ')
        return (
          <path
            key={s.label}
            d={d}
            className={`fill-none ${strokeClasses[idx % strokeClasses.length]}`}
            strokeWidth={idx === 0 ? 1.8 : 1.2}
            strokeDasharray={idx === 0 ? undefined : '3 2'}
          />
        )
      })}
      {preview.rawPoints.map((p, i) => (
        <circle key={`${p.x}:${p.y}:${i}`} cx={xAt(p.x)} cy={yAt(p.y)} r={2.3} className="fill-primary" />
      ))}
      <text x={padL - 3} y={padT + 4} textAnchor="end" className="fill-muted-foreground text-[7px] tabular-nums">
        {Math.round(maxY * 100) / 100}
      </text>
      <text x={padL - 3} y={padT + plotH} textAnchor="end" className="fill-muted-foreground text-[7px] tabular-nums">
        {Math.round(minY * 100) / 100}
      </text>
      <text x={padL} y={h - 4} textAnchor="start" className="fill-muted-foreground text-[7px] tabular-nums">
        {Math.round(minX * 100) / 100}
      </text>
      <text x={w - padR} y={h - 4} textAnchor="end" className="fill-muted-foreground text-[7px] tabular-nums">
        {Math.round(maxX * 100) / 100}
      </text>
    </svg>
  )
}

function parseFiniteInput(raw: string): number | null {
  const trimmed = raw.trim()
  if (
    trimmed === '' ||
    trimmed === '-' ||
    trimmed === '+' ||
    trimmed === '.' ||
    trimmed === '-.' ||
    trimmed === '+.'
  ) {
    return null
  }
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : null
}

function parseCsvNumbers(raw: string): number[] | null {
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (parts.length === 0) return null
  const nums: number[] = []
  for (const part of parts) {
    const n = parseFiniteInput(part)
    if (n === null) return null
    nums.push(n)
  }
  return nums
}

export interface PerformanceLibraryPanelProps {
  readonly model: ModelState | null
  readonly canEdit?: boolean
  readonly blockedReason?: string | null
  readonly onDispatch?: (command: Command, label: string) => Promise<string | null | void> | string | null | void
}

/**
 * Human-editable Performance Curves & Operating Schedules inspector/editor
 * panel backed by `organizationOf(model)` and kernel round-trip grid adapters
 * (`operatingScheduleToGrid`/`gridToOperatingSchedule`,
 * `performanceCurveToGrid`/`gridToPerformanceCurve`), plus cut-sheet curve
 * verification (`verifyEquipmentCutSheet`).
 */
export function PerformanceLibraryPanel({
  model,
  canEdit = true,
  blockedReason = null,
  onDispatch,
}: PerformanceLibraryPanelProps) {
  const org = useMemo(() => (model ? organizationOf(model) : null), [model])
  const schedules = useMemo(() => org?.operatingSchedules ?? [], [org])
  const curves = useMemo(() => org?.performanceCurves ?? [], [org])
  const partTypes = useMemo(() => {
    if (!model) return []
    const all = elementsOfKind(model.elements, 'part_type')
    const withCurves = all.filter(
      (pt) =>
        (pt.definition.curves && Object.keys(pt.definition.curves).length > 0) ||
        (pt.definition.sections && pt.definition.sections.some((s) => s.curves && Object.keys(s.curves).length > 0)),
    )
    return withCurves.length > 0 ? withCurves : all
  }, [model])

  // Schedule editor draft state
  const [selectedScheduleKey, setSelectedScheduleKey] = useState<string | null>(
    () => schedules[0]?.entry.schedule.id ?? null,
  )
  const [scheduleGrid, setScheduleGrid] = useState<ScheduleGrid>(() =>
    schedules[0] ? operatingScheduleToGrid(schedules[0].entry.schedule) : createDefaultScheduleGrid(),
  )
  const [activeRuleIdx, setActiveRuleIdx] = useState(0)
  const [hourDrafts, setHourDrafts] = useState<Record<string, string>>({})

  // Curve editor draft state
  const [selectedCurveKey, setSelectedCurveKey] = useState<string | null>(() => curves[0]?.entry.key ?? null)
  const [curveKeyInput, setCurveKeyInput] = useState<string>(() => curves[0]?.entry.key ?? 'dx-eir-f-plr')
  const [curveNameInput, setCurveNameInput] = useState<string>(() => curves[0]?.entry.name ?? 'DX EIR vs PLR')
  const [curveGrid, setCurveGrid] = useState<PerformanceCurveGrid>(() =>
    curves[0] ? performanceCurveToGrid(curves[0].entry.curve) : createDefaultCurveGrid('table_lookup'),
  )
  const [curveDrafts, setCurveDrafts] = useState<Record<string, string>>({})

  // Hydrate initial schedule/curve selection once model library data arrives after mount.
  const scheduleHydratedRef = useRef(schedules.length > 0)
  const curveHydratedRef = useRef(curves.length > 0)

  useEffect(() => {
    if (scheduleHydratedRef.current) return
    const first = schedules[0]
    if (!first) return
    scheduleHydratedRef.current = true
    if (selectedScheduleKey === null) {
      setSelectedScheduleKey(first.entry.schedule.id)
      setScheduleGrid(operatingScheduleToGrid(first.entry.schedule))
      setActiveRuleIdx(0)
      setHourDrafts({})
    }
  }, [schedules, selectedScheduleKey])

  useEffect(() => {
    if (curveHydratedRef.current) return
    const first = curves[0]
    if (!first) return
    curveHydratedRef.current = true
    if (selectedCurveKey === null) {
      setSelectedCurveKey(first.entry.key)
      setCurveKeyInput(first.entry.key)
      setCurveNameInput(first.entry.name ?? '')
      setCurveGrid(performanceCurveToGrid(first.entry.curve))
      setCurveDrafts({})
    }
  }, [curves, selectedCurveKey])

  // Cut-sheet verifier selection
  const [selectedPartTypeId, setSelectedPartTypeId] = useState<string>(() => partTypes[0]?.id ?? '')

  const [actionError, setActionError] = useState<string | null>(null)
  const [actionStatus, setActionStatus] = useState<string | null>(null)

  const editable = canEdit && blockedReason === null && Boolean(onDispatch)

  const scheduleValidation = useMemo(() => buildUpsertScheduleCommand(scheduleGrid), [scheduleGrid])
  const curveValidation = useMemo(
    () => buildUpsertCurveCommand(curveKeyInput, curveNameInput, curveGrid),
    [curveKeyInput, curveNameInput, curveGrid],
  )
  const previewCurve = useMemo(() => {
    const parsed = gridToPerformanceCurve(curveGrid)
    return parsed.ok ? parsed.curve : null
  }, [curveGrid])

  const effectivePartTypeId = selectedPartTypeId || partTypes[0]?.id || ''
  const cutSheetReport = useMemo(() => {
    if (!model || !effectivePartTypeId) return null
    return verifyEquipmentCutSheet(model, effectivePartTypeId)
  }, [model, effectivePartTypeId])

  const dispatchCommand = async (cmd: Command, label: string, successMessage: string) => {
    if (!onDispatch || !editable) return
    setActionError(null)
    setActionStatus(null)
    try {
      const refusal = await onDispatch(cmd, label)
      if (typeof refusal === 'string' && refusal.length > 0) {
        setActionError(refusal)
      } else {
        setActionStatus(successMessage)
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Command failed.')
    }
  }

  const selectSchedule = (key: string) => {
    const found = org?.operatingScheduleByKey.get(key)
    if (!found) return
    scheduleHydratedRef.current = true
    setSelectedScheduleKey(key)
    setScheduleGrid(operatingScheduleToGrid(found.entry.schedule))
    setActiveRuleIdx(0)
    setHourDrafts({})
    setActionError(null)
    setActionStatus(null)
  }

  const startNewSchedule = () => {
    const idx = schedules.length + 1
    scheduleHydratedRef.current = true
    setSelectedScheduleKey(null)
    setScheduleGrid(createDefaultScheduleGrid(`schedule-${idx}`, `Custom Schedule ${idx}`))
    setActiveRuleIdx(0)
    setHourDrafts({})
    setActionError(null)
    setActionStatus(null)
  }

  const selectCurve = (key: string) => {
    const found = org?.performanceCurveByKey.get(key)
    if (!found) return
    curveHydratedRef.current = true
    setSelectedCurveKey(key)
    setCurveKeyInput(found.entry.key)
    setCurveNameInput(found.entry.name ?? '')
    setCurveGrid(performanceCurveToGrid(found.entry.curve))
    setCurveDrafts({})
    setActionError(null)
    setActionStatus(null)
  }

  const startNewCurve = (kind: PerformanceCurve['kind'] = 'table_lookup') => {
    const idx = curves.length + 1
    curveHydratedRef.current = true
    setSelectedCurveKey(null)
    setCurveKeyInput(`curve-${idx}`)
    setCurveNameInput(`Custom Curve ${idx}`)
    setCurveGrid(createDefaultCurveGrid(kind))
    setCurveDrafts({})
    setActionError(null)
    setActionStatus(null)
  }

  const safeRuleIdx = Math.min(activeRuleIdx, Math.max(0, scheduleGrid.rows.length - 1))
  const currentRule = scheduleGrid.rows[safeRuleIdx]

  const updateCurrentRule = (patch: Partial<ScheduleGrid['rows'][number]>) => {
    setScheduleGrid((prev) => ({
      ...prev,
      rows: prev.rows.map((r, i) => (i === safeRuleIdx ? { ...r, ...patch } : r)),
    }))
  }

  const hourDraftKey = (hour: number) => `${safeRuleIdx}:${hour}`

  const changeHourDraft = (hour: number, raw: string) => {
    if (!currentRule) return
    const key = hourDraftKey(hour)
    setHourDrafts((prev) => ({ ...prev, [key]: raw }))
    const parsed = parseFiniteInput(raw)
    if (parsed !== null) {
      const nextHourly = [...currentRule.hourly]
      nextHourly[hour] = parsed
      updateCurrentRule({ hourly: nextHourly })
    }
  }

  const commitHourDraft = (hour: number) => {
    if (!currentRule) return
    const key = hourDraftKey(hour)
    const raw = hourDrafts[key]
    if (raw === undefined) return
    const parsed = parseFiniteInput(raw)
    if (parsed !== null) {
      const nextHourly = [...currentRule.hourly]
      nextHourly[hour] = parsed
      updateCurrentRule({ hourly: nextHourly })
    }
    setHourDrafts((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  const clearCurveDraftKey = (key: string) => {
    setCurveDrafts((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  if (!model) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="performance-library-panel">
        Loading performance library…
      </p>
    )
  }

  return (
    <section className="flex flex-col gap-2.5" aria-label="Curves and Operating Schedules" data-testid="performance-library-panel">
      {actionError ? (
        <Alert variant="destructive" data-testid="performance-action-error">
          <CircleAlert />
          <AlertTitle className="text-xs">Could not save</AlertTitle>
          <AlertDescription className="text-xs">{actionError}</AlertDescription>
        </Alert>
      ) : null}
      {actionStatus ? (
        <p className="text-xs text-success-700" role="status" data-testid="performance-action-status">
          {actionStatus}
        </p>
      ) : null}

      <Tabs defaultValue="schedules" className="flex flex-col gap-2">
        <TabsList className="w-full" aria-label="Performance library tabs">
          <TabsTrigger value="schedules" className="text-xs" data-testid="perf-tab-schedules">
            Schedules ({schedules.length})
          </TabsTrigger>
          <TabsTrigger value="curves" className="text-xs" data-testid="perf-tab-curves">
            Curves ({curves.length})
          </TabsTrigger>
          <TabsTrigger value="cutsheet" className="text-xs" data-testid="perf-tab-cutsheet">
            Cut-Sheet
          </TabsTrigger>
        </TabsList>

        {/* OPERATING SCHEDULES TAB */}
        <TabsContent value="schedules" className="flex flex-col gap-2.5" data-testid="perf-schedules-content">
          <div className="flex flex-wrap items-center gap-1.5">
            {schedules.map((s) => (
              <Button
                key={s.entry.schedule.id}
                type="button"
                size="sm"
                variant={selectedScheduleKey === s.entry.schedule.id ? 'secondary' : 'outline'}
                className="h-7 text-xs"
                onClick={() => selectSchedule(s.entry.schedule.id)}
                data-testid={`perf-schedule-item-${s.entry.schedule.id}`}
              >
                {s.entry.schedule.name}
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto h-7 text-xs"
              onClick={startNewSchedule}
              data-testid="perf-new-schedule-btn"
            >
              <Plus data-icon="inline-start" className="h-3.5 w-3.5" />
              New schedule
            </Button>
          </div>

          <Card size="sm">
            <CardHeader className="pb-1">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  24-Hour Schedule Editor
                </CardTitle>
                <Badge variant="outline" className="text-[10px]">
                  {VALUE_TYPE_LABELS[scheduleGrid.valueType]}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {currentRule ? (
                <ScheduleSparkline
                  hourly={currentRule.hourly}
                  minVal={scheduleGrid.minValue}
                  maxVal={scheduleGrid.maxValue}
                />
              ) : null}

              <div className="grid grid-cols-2 gap-2">
                <Field>
                  <FieldLabel htmlFor="perf-sched-id" className="text-xs">
                    ID
                  </FieldLabel>
                  <Input
                    id="perf-sched-id"
                    value={scheduleGrid.id}
                    disabled={!editable}
                    onChange={(e) => setScheduleGrid((g) => ({ ...g, id: e.target.value }))}
                    className="h-7 text-xs font-mono"
                    data-testid="perf-schedule-id-input"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="perf-sched-name" className="text-xs">
                    Name
                  </FieldLabel>
                  <Input
                    id="perf-sched-name"
                    value={scheduleGrid.name}
                    disabled={!editable}
                    onChange={(e) => setScheduleGrid((g) => ({ ...g, name: e.target.value }))}
                    className="h-7 text-xs"
                    data-testid="perf-schedule-name-input"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="perf-sched-vtype" className="text-xs">
                    Value type
                  </FieldLabel>
                  <Select
                    value={scheduleGrid.valueType}
                    disabled={!editable}
                    onValueChange={(v) => {
                      const vt = SCHEDULE_VALUE_TYPES.find((x) => x === v)
                      if (vt) setScheduleGrid((g) => ({ ...g, valueType: vt }))
                    }}
                  >
                    <SelectTrigger id="perf-sched-vtype" size="sm" className="h-7 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {SCHEDULE_VALUE_TYPES.map((vt) => (
                          <SelectItem key={vt} value={vt}>
                            {VALUE_TYPE_LABELS[vt]}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="perf-sched-unit" className="text-xs">
                    Unit (optional)
                  </FieldLabel>
                  <Input
                    id="perf-sched-unit"
                    placeholder="e.g. C, fraction"
                    value={scheduleGrid.unit ?? ''}
                    disabled={!editable}
                    onChange={(e) => setScheduleGrid((g) => ({ ...g, unit: e.target.value }))}
                    className="h-7 text-xs"
                  />
                </Field>
              </div>

              {/* Rule selector */}
              <div className="flex flex-wrap items-center gap-1 pt-1">
                {scheduleGrid.rows.map((r, idx) => (
                  <Button
                    key={idx}
                    type="button"
                    size="sm"
                    variant={idx === safeRuleIdx ? 'secondary' : 'ghost'}
                    className="h-6 px-2 text-[11px]"
                    onClick={() => {
                      setActiveRuleIdx(idx)
                      setHourDrafts({})
                    }}
                  >
                    Rule {idx + 1} ({r.dayTypes.map((d) => DAY_TYPE_LABELS[d]).join(', ')})
                  </Button>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  disabled={!editable}
                  onClick={() => {
                    const nextIdx = scheduleGrid.rows.length
                    setScheduleGrid((g) => ({
                      ...g,
                      rows: [
                        ...g.rows,
                        {
                          ruleIndex: nextIdx,
                          throughMonth: 12,
                          throughDay: 31,
                          dayTypes: ['all_other_days'],
                          hourly: new Array<number>(24).fill(0),
                        },
                      ],
                    }))
                    setActiveRuleIdx(nextIdx)
                    setHourDrafts({})
                  }}
                >
                  + Rule
                </Button>
              </div>

              {currentRule ? (
                <>
                  <div className="flex flex-wrap gap-1">
                    {SCHEDULE_DAY_TYPES.map((dt) => {
                      const active = currentRule.dayTypes.includes(dt)
                      return (
                        <Button
                          key={dt}
                          type="button"
                          size="sm"
                          variant={active ? 'secondary' : 'outline'}
                          className="h-6 px-1.5 text-[10px]"
                          disabled={!editable}
                          onClick={() => {
                            const next = active
                              ? currentRule.dayTypes.filter((d) => d !== dt)
                              : [...currentRule.dayTypes, dt]
                            if (next.length > 0) updateCurrentRule({ dayTypes: next })
                          }}
                        >
                          {DAY_TYPE_LABELS[dt]}
                        </Button>
                      )
                    })}
                  </div>

                  {/* Quick fill actions */}
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] text-muted-foreground">Quick fill:</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-1.5 text-[10px]"
                      disabled={!editable}
                      onClick={() => {
                        updateCurrentRule({ hourly: [...OFFICE_HOURLY] })
                        setHourDrafts({})
                      }}
                    >
                      Office 8–18
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-1.5 text-[10px]"
                      disabled={!editable}
                      onClick={() => {
                        updateCurrentRule({ hourly: new Array<number>(24).fill(1) })
                        setHourDrafts({})
                      }}
                    >
                      All 1.0
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-1.5 text-[10px]"
                      disabled={!editable}
                      onClick={() => {
                        updateCurrentRule({ hourly: new Array<number>(24).fill(0) })
                        setHourDrafts({})
                      }}
                    >
                      All 0.0
                    </Button>
                  </div>

                  {/* 24-hour editable grid */}
                  <div className="grid grid-cols-6 gap-1">
                    {currentRule.hourly.slice(0, 24).map((val, hr) => {
                      const draftKey = hourDraftKey(hr)
                      const draftVal = hourDrafts[draftKey]
                      return (
                        <label key={hr} className="flex flex-col gap-0.5">
                          <span className="text-[9px] tabular-nums text-muted-foreground">
                            {String(hr).padStart(2, '0')}:00
                          </span>
                          <Input
                            type="text"
                            inputMode="decimal"
                            value={draftVal !== undefined ? draftVal : String(val)}
                            disabled={!editable}
                            onChange={(e) => changeHourDraft(hr, e.target.value)}
                            onBlur={() => commitHourDraft(hr)}
                            className="h-6 px-1 text-[11px] tabular-nums"
                            aria-label={`Hour ${hr} value`}
                            data-testid={`schedule-hour-${hr}`}
                          />
                        </label>
                      )
                    })}
                  </div>
                </>
              ) : null}

              {!scheduleValidation.ok ? (
                <div className="flex flex-col gap-0.5 text-xs text-danger-600" role="alert" data-testid="schedule-validation-issues">
                  {scheduleValidation.issues.map((iss, i) => (
                    <span key={i}>{iss}</span>
                  ))}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <Button
                  type="button"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={!editable || !scheduleValidation.ok}
                  title={blockedReason ?? undefined}
                  onClick={() => {
                    setHourDrafts({})
                    if (scheduleValidation.ok) {
                      void dispatchCommand(
                        scheduleValidation.command,
                        `save operating schedule ${scheduleGrid.name}`,
                        `Saved schedule "${scheduleGrid.name}".`,
                      )
                      setSelectedScheduleKey(scheduleGrid.id.trim())
                    }
                  }}
                  data-testid="perf-save-schedule-btn"
                >
                  <Save data-icon="inline-start" className="h-3.5 w-3.5" />
                  Save schedule
                </Button>
                {selectedScheduleKey && org?.operatingScheduleByKey.has(selectedScheduleKey) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs text-danger-600"
                    disabled={!editable}
                    onClick={() => {
                      const key = selectedScheduleKey
                      void dispatchCommand(
                        buildDeleteScheduleCommand(key),
                        `delete operating schedule ${key}`,
                        `Deleted schedule "${key}".`,
                      )
                      setSelectedScheduleKey(null)
                    }}
                    data-testid="perf-delete-schedule-btn"
                  >
                    <Trash2 data-icon="inline-start" className="h-3.5 w-3.5" />
                    Delete
                  </Button>
                ) : null}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* PERFORMANCE CURVES TAB */}
        <TabsContent value="curves" className="flex flex-col gap-2.5" data-testid="perf-curves-content">
          <div className="flex flex-wrap items-center gap-1.5">
            {curves.map((c) => (
              <Button
                key={c.entry.key}
                type="button"
                size="sm"
                variant={selectedCurveKey === c.entry.key ? 'secondary' : 'outline'}
                className="h-7 text-xs"
                onClick={() => selectCurve(c.entry.key)}
                data-testid={`perf-curve-item-${c.entry.key}`}
              >
                {c.entry.name || c.entry.key}
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto h-7 text-xs"
              onClick={() => startNewCurve('table_lookup')}
              data-testid="perf-new-curve-btn"
            >
              <Plus data-icon="inline-start" className="h-3.5 w-3.5" />
              New curve
            </Button>
          </div>

          <Card size="sm">
            <CardHeader className="pb-1">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  Performance Curve Editor
                </CardTitle>
                <Badge variant="outline" className="text-[10px]">
                  {curveGrid.kind}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <CurveSparkline curve={previewCurve} />

              <div className="grid grid-cols-2 gap-2">
                <Field>
                  <FieldLabel htmlFor="perf-curve-key" className="text-xs">
                    Curve key
                  </FieldLabel>
                  <Input
                    id="perf-curve-key"
                    value={curveKeyInput}
                    disabled={!editable}
                    onChange={(e) => setCurveKeyInput(e.target.value)}
                    className="h-7 text-xs font-mono"
                    data-testid="perf-curve-key-input"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="perf-curve-name" className="text-xs">
                    Display name
                  </FieldLabel>
                  <Input
                    id="perf-curve-name"
                    value={curveNameInput}
                    disabled={!editable}
                    onChange={(e) => setCurveNameInput(e.target.value)}
                    className="h-7 text-xs"
                    data-testid="perf-curve-name-input"
                  />
                </Field>
              </div>

              <Field>
                <FieldLabel htmlFor="perf-curve-kind" className="text-xs">
                  Curve representation
                </FieldLabel>
                <Select
                  value={curveGrid.kind}
                  disabled={!editable}
                  onValueChange={(next) => {
                    const matched = CURVE_KINDS.find((k) => k === next)
                    if (matched && matched !== curveGrid.kind) {
                      setCurveGrid(createDefaultCurveGrid(matched))
                      setCurveDrafts({})
                    }
                  }}
                >
                  <SelectTrigger id="perf-curve-kind" size="sm" className="h-7 text-xs" data-testid="perf-curve-kind-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {CURVE_KINDS.map((k) => (
                        <SelectItem key={k} value={k}>
                          {CURVE_KIND_LABELS[k]}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>

              {/* Kind-specific editors */}
              {curveGrid.kind === 'table_lookup' ? (
                <div className="flex flex-col gap-2">
                  <div className="grid grid-cols-2 gap-2">
                    <Field>
                      <FieldLabel className="text-xs">Independent var (X)</FieldLabel>
                      <Input
                        value={curveGrid.independentVar}
                        disabled={!editable}
                        onChange={(e) => setCurveGrid({ ...curveGrid, independentVar: e.target.value })}
                        className="h-7 text-xs"
                      />
                    </Field>
                    <Field>
                      <FieldLabel className="text-xs">Dependent var (Y)</FieldLabel>
                      <Input
                        value={curveGrid.dependentVar}
                        disabled={!editable}
                        onChange={(e) => setCurveGrid({ ...curveGrid, dependentVar: e.target.value })}
                        className="h-7 text-xs"
                      />
                    </Field>
                  </div>
                  <div className="overflow-x-auto rounded-md border border-border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="h-6 px-2 text-[10px]">X ({curveGrid.independentVar})</TableHead>
                          <TableHead className="h-6 px-2 text-[10px]">Y ({curveGrid.dependentVar})</TableHead>
                          <TableHead className="h-6 w-10 px-1 text-[10px]" />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {curveGrid.rows.map((row, idx) => {
                          const xKey = `row-x-${idx}`
                          const yKey = `row-y-${idx}`
                          return (
                            <TableRow key={idx}>
                              <TableCell className="p-1">
                                <Input
                                  type="text"
                                  inputMode="decimal"
                                  value={curveDrafts[xKey] ?? String(row.x)}
                                  disabled={!editable}
                                  onChange={(e) => {
                                    const raw = e.target.value
                                    setCurveDrafts((prev) => ({ ...prev, [xKey]: raw }))
                                    const x = parseFiniteInput(raw)
                                    if (x !== null) {
                                      setCurveGrid((prev) =>
                                        prev.kind === 'table_lookup'
                                          ? { ...prev, rows: prev.rows.map((r, i) => (i === idx ? { ...r, x } : r)) }
                                          : prev,
                                      )
                                    }
                                  }}
                                  onBlur={() => {
                                    const raw = curveDrafts[xKey]
                                    if (raw !== undefined) {
                                      const x = parseFiniteInput(raw)
                                      if (x !== null) {
                                        setCurveGrid((prev) =>
                                          prev.kind === 'table_lookup'
                                            ? { ...prev, rows: prev.rows.map((r, i) => (i === idx ? { ...r, x } : r)) }
                                            : prev,
                                        )
                                      }
                                      clearCurveDraftKey(xKey)
                                    }
                                  }}
                                  className="h-6 px-1.5 text-xs tabular-nums"
                                  data-testid={`curve-row-x-${idx}`}
                                />
                              </TableCell>
                              <TableCell className="p-1">
                                <Input
                                  type="text"
                                  inputMode="decimal"
                                  value={curveDrafts[yKey] ?? String(row.y)}
                                  disabled={!editable}
                                  onChange={(e) => {
                                    const raw = e.target.value
                                    setCurveDrafts((prev) => ({ ...prev, [yKey]: raw }))
                                    const y = parseFiniteInput(raw)
                                    if (y !== null) {
                                      setCurveGrid((prev) =>
                                        prev.kind === 'table_lookup'
                                          ? { ...prev, rows: prev.rows.map((r, i) => (i === idx ? { ...r, y } : r)) }
                                          : prev,
                                      )
                                    }
                                  }}
                                  onBlur={() => {
                                    const raw = curveDrafts[yKey]
                                    if (raw !== undefined) {
                                      const y = parseFiniteInput(raw)
                                      if (y !== null) {
                                        setCurveGrid((prev) =>
                                          prev.kind === 'table_lookup'
                                            ? { ...prev, rows: prev.rows.map((r, i) => (i === idx ? { ...r, y } : r)) }
                                            : prev,
                                        )
                                      }
                                      clearCurveDraftKey(yKey)
                                    }
                                  }}
                                  className="h-6 px-1.5 text-xs tabular-nums"
                                  data-testid={`curve-row-y-${idx}`}
                                />
                              </TableCell>
                              <TableCell className="p-1">
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  disabled={!editable || curveGrid.rows.length <= 1}
                                  aria-label={`Remove row ${idx + 1}`}
                                  onClick={() => {
                                    setCurveGrid({
                                      ...curveGrid,
                                      rows: curveGrid.rows.filter((_, i) => i !== idx),
                                    })
                                    setCurveDrafts({})
                                  }}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              </TableCell>
                            </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 self-start text-[11px]"
                    disabled={!editable}
                    onClick={() => {
                      const last = curveGrid.rows[curveGrid.rows.length - 1]
                      setCurveGrid({
                        ...curveGrid,
                        rows: [...curveGrid.rows, { x: (last?.x ?? 0) + 0.25, y: last?.y ?? 1 }],
                      })
                    }}
                    data-testid="perf-curve-add-row"
                  >
                    <Plus data-icon="inline-start" className="h-3 w-3" />
                    Add point
                  </Button>
                </div>
              ) : null}

              {curveGrid.kind === 'quadratic' || curveGrid.kind === 'cubic' || curveGrid.kind === 'biquadratic' ? (
                <div className="flex flex-col gap-2">
                  <div className="grid grid-cols-2 gap-1.5">
                    {curveGrid.coefficients.map((coeff, idx) => {
                      const cKey = `coeff-${idx}`
                      return (
                        <Field key={idx}>
                          <FieldLabel className="text-[10px] font-mono">
                            {curveGrid.kind === 'biquadratic' ? `c${idx + 1}` : `c${idx}`}
                          </FieldLabel>
                          <Input
                            type="text"
                            inputMode="decimal"
                            value={curveDrafts[cKey] ?? String(coeff)}
                            disabled={!editable}
                            onChange={(e) => {
                              const raw = e.target.value
                              setCurveDrafts((prev) => ({ ...prev, [cKey]: raw }))
                              const n = parseFiniteInput(raw)
                              if (n !== null) {
                                setCurveGrid((prev) => {
                                  if (prev.kind !== 'quadratic' && prev.kind !== 'cubic' && prev.kind !== 'biquadratic') {
                                    return prev
                                  }
                                  const nextCoeffs = [...prev.coefficients]
                                  nextCoeffs[idx] = n
                                  return { ...prev, coefficients: nextCoeffs }
                                })
                              }
                            }}
                            onBlur={() => {
                              const raw = curveDrafts[cKey]
                              if (raw !== undefined) {
                                const n = parseFiniteInput(raw)
                                if (n !== null) {
                                  setCurveGrid((prev) => {
                                    if (prev.kind !== 'quadratic' && prev.kind !== 'cubic' && prev.kind !== 'biquadratic') {
                                      return prev
                                    }
                                    const nextCoeffs = [...prev.coefficients]
                                    nextCoeffs[idx] = n
                                    return { ...prev, coefficients: nextCoeffs }
                                  })
                                }
                                clearCurveDraftKey(cKey)
                              }
                            }}
                            className="h-7 px-1.5 text-xs tabular-nums"
                            data-testid={`curve-coeff-${idx}`}
                          />
                        </Field>
                      )
                    })}
                  </div>
                  <FieldDescription className="text-[11px]">
                    {curveGrid.kind === 'quadratic'
                      ? 'y = c0 + c1·x + c2·x²'
                      : curveGrid.kind === 'cubic'
                        ? 'y = c0 + c1·x + c2·x² + c3·x³'
                        : 'z = c1 + c2·x + c3·x² + c4·y + c5·y² + c6·x·y'}
                  </FieldDescription>
                </div>
              ) : null}

              {curveGrid.kind === 'table_lookup_nd' ? (
                <div className="flex flex-col gap-2">
                  {curveGrid.axes.map((ax, aIdx) => {
                    const axisKey = `nd-axis-${aIdx}`
                    return (
                      <Field key={aIdx}>
                        <FieldLabel className="text-xs">
                          Axis {aIdx + 1}: {ax.variable} (comma-separated)
                        </FieldLabel>
                        <Input
                          value={curveDrafts[axisKey] ?? ax.values.join(', ')}
                          disabled={!editable}
                          onChange={(e) => {
                            const raw = e.target.value
                            setCurveDrafts((prev) => ({ ...prev, [axisKey]: raw }))
                            const nums = parseCsvNumbers(raw)
                            if (nums !== null) {
                              setCurveGrid((prev) =>
                                prev.kind === 'table_lookup_nd'
                                  ? {
                                      ...prev,
                                      axes: prev.axes.map((item, idx) =>
                                        idx === aIdx ? { ...item, values: nums } : item,
                                      ),
                                    }
                                  : prev,
                              )
                            }
                          }}
                          onBlur={() => {
                            const raw = curveDrafts[axisKey]
                            if (raw !== undefined) {
                              const nums = parseCsvNumbers(raw)
                              if (nums !== null) {
                                setCurveGrid((prev) =>
                                  prev.kind === 'table_lookup_nd'
                                    ? {
                                        ...prev,
                                        axes: prev.axes.map((item, idx) =>
                                          idx === aIdx ? { ...item, values: nums } : item,
                                        ),
                                      }
                                    : prev,
                                )
                              }
                              clearCurveDraftKey(axisKey)
                            }
                          }}
                          className="h-7 text-xs tabular-nums"
                          data-testid={`curve-nd-axis-${aIdx}`}
                        />
                      </Field>
                    )
                  })}
                  <Field>
                    <FieldLabel className="text-xs">Row-major values ({curveGrid.values.length})</FieldLabel>
                    <Input
                      value={curveDrafts['nd-values'] ?? curveGrid.values.join(', ')}
                      disabled={!editable}
                      onChange={(e) => {
                        const raw = e.target.value
                        setCurveDrafts((prev) => ({ ...prev, 'nd-values': raw }))
                        const nums = parseCsvNumbers(raw)
                        if (nums !== null) {
                          setCurveGrid((prev) => (prev.kind === 'table_lookup_nd' ? { ...prev, values: nums } : prev))
                        }
                      }}
                      onBlur={() => {
                        const raw = curveDrafts['nd-values']
                        if (raw !== undefined) {
                          const nums = parseCsvNumbers(raw)
                          if (nums !== null) {
                            setCurveGrid((prev) => (prev.kind === 'table_lookup_nd' ? { ...prev, values: nums } : prev))
                          }
                          clearCurveDraftKey('nd-values')
                        }
                      }}
                      className="h-7 text-xs tabular-nums"
                      data-testid="curve-nd-values"
                    />
                  </Field>
                </div>
              ) : null}

              {!curveValidation.ok ? (
                <div className="flex flex-col gap-0.5 text-xs text-danger-600" role="alert" data-testid="curve-validation-issues">
                  {curveValidation.issues.map((iss, i) => (
                    <span key={i}>{iss}</span>
                  ))}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <Button
                  type="button"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={!editable || !curveValidation.ok}
                  title={blockedReason ?? undefined}
                  onClick={() => {
                    setCurveDrafts({})
                    if (curveValidation.ok) {
                      void dispatchCommand(
                        curveValidation.command,
                        `save performance curve ${curveKeyInput}`,
                        `Saved curve "${curveKeyInput}".`,
                      )
                      setSelectedCurveKey(curveKeyInput.trim())
                    }
                  }}
                  data-testid="perf-save-curve-btn"
                >
                  <Save data-icon="inline-start" className="h-3.5 w-3.5" />
                  Save curve
                </Button>
                {selectedCurveKey && org?.performanceCurveByKey.has(selectedCurveKey) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs text-danger-600"
                    disabled={!editable}
                    onClick={() => {
                      const key = selectedCurveKey
                      void dispatchCommand(
                        buildDeleteCurveCommand(key),
                        `delete performance curve ${key}`,
                        `Deleted curve "${key}".`,
                      )
                      setSelectedCurveKey(null)
                    }}
                    data-testid="perf-delete-curve-btn"
                  >
                    <Trash2 data-icon="inline-start" className="h-3.5 w-3.5" />
                    Delete
                  </Button>
                ) : null}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* CUT-SHEET VERIFICATION TAB */}
        <TabsContent value="cutsheet" className="flex flex-col gap-2" data-testid="perf-cutsheet-content">
          {partTypes.length === 0 ? (
            <p className="text-xs text-muted-foreground">No equipment part types loaded in this model.</p>
          ) : (
            <Card size="sm">
              <CardHeader className="pb-1">
                <CardTitle className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <Activity className="h-3.5 w-3.5" />
                  Equipment Cut-Sheet Verifier
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                <Select value={effectivePartTypeId} onValueChange={setSelectedPartTypeId}>
                  <SelectTrigger size="sm" className="h-7 text-xs" data-testid="perf-cutsheet-select">
                    <SelectValue placeholder="Choose equipment type…" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {partTypes.map((pt) => (
                        <SelectItem key={pt.id} value={pt.id}>
                          {pt.definition.familyName} — {pt.definition.typeName}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {cutSheetReport ? (
                  <div className="flex flex-col gap-1.5 text-xs" data-testid="perf-cutsheet-result">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{cutSheetReport.partTypeName}</span>
                      <Badge
                        variant={cutSheetReport.ok ? 'outline' : 'destructive'}
                        className={cutSheetReport.ok ? 'text-[10px] text-success-700' : 'text-[10px]'}
                      >
                        {cutSheetReport.ok ? (
                          <span className="inline-flex items-center gap-1">
                            <CheckCircle2 className="h-3 w-3" /> Verified ({cutSheetReport.curvesEvaluated})
                          </span>
                        ) : (
                          `Issues (${cutSheetReport.issues.length})`
                        )}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-muted-foreground">{cutSheetReport.summary}</p>
                    {cutSheetReport.issues.length > 0 ? (
                      <ul className="flex flex-col gap-0.5 text-[11px] text-danger-600">
                        {cutSheetReport.issues.map((iss, i) => (
                          <li key={i}>
                            [{iss.scope}] {iss.message}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>
    </section>
  )
}
