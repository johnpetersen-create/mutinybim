'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Crosshair, Eye, EyeOff, Focus, Zap } from 'lucide-react'
import {
  ceilingPlanPieces,
  lengthText,
  readableSlab,
  unitSystemOf,
  type BimElement,
  type Ceiling,
  type ModelState,
  type Opening,
  type Slab,
  type UnitSystem,
  type Wall,
} from '@permitzip/bim-kernel'
import {
  elementName,
  SERVICES_IN_DEFAULT_MARGIN_MM,
  SERVICES_IN_NOTE,
  ServicesInZoneError,
  servicesInZone,
  type ServiceInZoneItem,
  type ServicesInZoneResult,
  type ServicesInZoneSpec,
} from '@permitzip/bim-lint'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'

const MM_PER_INCH = 25.4
const MM_PER_FOOT = 304.8

export interface HiddenServicesIsolationRequest {
  readonly ownerKey: string
  readonly ids: readonly string[]
  readonly frameIds: readonly string[]
  readonly label: string
}

export interface HiddenServicesCallbacks {
  /** Owner key of the currently active 3D X-Ray focus isolation, if any. */
  readonly isolatedOwnerKey: string | null
  /** Activate or refresh 3D X-Ray isolation while keeping the host element selected. */
  readonly onIsolate: (request: HiddenServicesIsolationRequest) => void
  /** Exit active 3D X-Ray isolation and clear any hover X-ray overlay. */
  readonly onExitIsolation: () => void
  /** Reveal one service through occluders on hover/focus (or null to clear). */
  readonly onXrayService?: (id: string | null) => void
  /** Frame and X-ray a single service in 3D without dropping the host selection. */
  readonly onFocusService?: (id: string) => void
  /** Select a service element directly in the model. */
  readonly onSelectService?: (id: string) => void
}

export interface HiddenServicesCardProps extends HiddenServicesCallbacks {
  readonly model: ModelState
  readonly element: BimElement
}

type SupportedHost = Wall | Slab | Ceiling | Opening

/** True when `element` is a wall, floor slab, ceiling, or wall-hosted opening supported by `servicesInZone`. */
export function isHiddenServicesHost(model: ModelState, element: BimElement): element is SupportedHost {
  if (element.kind === 'wall' || element.kind === 'slab' || element.kind === 'ceiling') return true
  if (element.kind === 'opening') {
    const host = model.elements[element.hostId]
    return host?.kind === 'wall'
  }
  return false
}

function ownerKeyFor(element: BimElement): string {
  return `hidden-services:${element.id}`
}

function headingFor(element: SupportedHost): {
  readonly title: string
  readonly isolateLabel: string
  readonly exitLabel: string
  readonly shortNoun: string
} {
  if (element.kind === 'wall') {
    return { title: 'Behind this wall', isolateLabel: 'Isolate behind wall', exitLabel: 'Exit behind-wall view', shortNoun: 'wall' }
  }
  if (element.kind === 'slab') {
    return { title: 'Inside this floor', isolateLabel: 'Isolate in floor', exitLabel: 'Exit floor X-ray', shortNoun: 'floor' }
  }
  if (element.kind === 'ceiling') {
    return { title: 'Above this ceiling', isolateLabel: 'Isolate above ceiling', exitLabel: 'Exit ceiling X-ray', shortNoun: 'ceiling' }
  }
  return { title: 'Behind this opening', isolateLabel: 'Isolate at opening', exitLabel: 'Exit opening X-ray', shortNoun: 'opening' }
}

function roundDisplay(value: number, decimals: number): string {
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Number.isFinite(rounded) ? String(rounded) : '0'
}

function smallUnitLabel(units: UnitSystem): string {
  return units === 'metric' ? 'mm' : 'in'
}

function regionUnitLabel(units: UnitSystem): string {
  return units === 'metric' ? 'mm' : 'ft'
}

function formatSmallMm(mm: number, units: UnitSystem): string {
  return units === 'metric' ? roundDisplay(mm, 1) : roundDisplay(mm / MM_PER_INCH, 2)
}

function formatRegionMm(mm: number, units: UnitSystem): string {
  return units === 'metric' ? roundDisplay(mm, 0) : roundDisplay(mm / MM_PER_FOOT, 2)
}

function parseSmallToMm(raw: string, units: UnitSystem, allowEmpty: boolean): number | null | 'invalid' {
  const trimmed = raw.trim()
  if (trimmed === '') return allowEmpty ? null : 'invalid'
  const n = Number(trimmed)
  if (!Number.isFinite(n) || n < 0) return 'invalid'
  return units === 'metric' ? n : n * MM_PER_INCH
}

function parseRegionToMm(raw: string, units: UnitSystem): number | 'invalid' {
  const trimmed = raw.trim()
  if (trimmed === '') return 'invalid'
  const n = Number(trimmed)
  if (!Number.isFinite(n)) return 'invalid'
  return units === 'metric' ? n : n * MM_PER_FOOT
}

function defaultWallRegion(wall: Wall, units: UnitSystem) {
  const len = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y)
  return {
    from: formatRegionMm(0, units),
    to: formatRegionMm(Math.max(len, 100), units),
    bottom: formatRegionMm(0, units),
    top: formatRegionMm(Math.max(wall.height, 100), units),
  }
}

function defaultPlanRegion(element: Slab | Ceiling, units: UnitSystem) {
  const pts: { x: number; y: number }[] = []
  if (element.kind === 'slab') {
    const slab = readableSlab(element, 'drawing')
    for (const p of slab?.outline ?? element.outline) pts.push(p)
  } else {
    for (const piece of ceilingPlanPieces(element)) {
      for (const p of piece.ring) pts.push(p)
    }
  }
  if (pts.length === 0) {
    return { x0: '0', x1: formatRegionMm(3048, units), y0: '0', y1: formatRegionMm(3048, units) }
  }
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  return {
    x0: formatRegionMm(Math.min(...xs), units),
    x1: formatRegionMm(Math.max(...xs), units),
    y0: formatRegionMm(Math.min(...ys), units),
    y1: formatRegionMm(Math.max(...ys), units),
  }
}

function kindLabel(kind: string): string {
  return kind.replace(/_/g, ' ')
}

function ServiceRow({
  item,
  units,
  onXray,
  onFocus,
  onSelect,
}: {
  readonly item: ServiceInZoneItem
  readonly units: UnitSystem
  readonly onXray?: (id: string | null) => void
  readonly onFocus?: (id: string) => void
  readonly onSelect?: (id: string) => void
}) {
  const carriesText = item.carries ?? item.system
  const extraSystem = item.system && item.carries && item.system.toLowerCase() !== item.carries.toLowerCase() ? item.system : null

  return (
    <div
      className="space-y-1.5 rounded-md border bg-background p-2 text-xs transition-colors hover:bg-accent/50"
      data-testid="hidden-service-item"
      data-service-id={item.id}
      onMouseEnter={() => onXray?.(item.id)}
      onMouseLeave={() => onXray?.(null)}
      onFocus={() => onXray?.(item.id)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onXray?.(null)
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="font-medium break-words text-foreground">{item.name}</div>
          <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
            <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-normal capitalize">
              {kindLabel(item.kind)}
            </Badge>
            {item.size ? (
              <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal">
                {item.size}
              </Badge>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onFocus ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="size-6"
              aria-label={`Locate ${item.name} in 3D`}
              title="Locate in 3D"
              data-testid="hidden-service-focus"
              onClick={() => onFocus(item.id)}
            >
              <Crosshair className="size-3.5" aria-hidden />
            </Button>
          ) : null}
          {onSelect ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-[11px]"
              aria-label={`Select ${item.name}`}
              data-testid="hidden-service-select"
              onClick={() => onSelect(item.id)}
            >
              Select
            </Button>
          ) : null}
        </div>
      </div>

      {carriesText ? (
        <div className="text-muted-foreground break-words">
          <span className="text-foreground">{carriesText}</span>
          {extraSystem ? <span> · {extraSystem}</span> : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-muted-foreground">
        {item.depthFromFaceMm !== null ? (
          <span>
            Depth: <span className="font-medium text-foreground">{lengthText(item.depthFromFaceMm, units)}</span>
          </span>
        ) : null}
        {item.gapMm > 0 ? (
          <span>
            +{lengthText(item.gapMm, units)} margin
          </span>
        ) : (
          <span>In zone</span>
        )}
      </div>

      {item.circuits.length > 0 ? (
        <div className="flex flex-wrap gap-1 pt-0.5">
          {item.circuits.map((c) => (
            <Badge
              key={c.linkId}
              variant="destructive"
              className="h-5 gap-1 px-1.5 text-[10px] font-medium"
              data-testid="hidden-service-circuit"
            >
              <Zap className="size-2.5" aria-hidden />
              <span>
                {c.panel} · {c.circuit}
              </span>
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * "Behind this wall" (and floor / ceiling / wall opening) hidden-services inspector card.
 * Uses the exact same `@permitzip/bim-lint` `servicesInZone` primitive as `checks.servicesIn`
 * and drives the 3D viewer's X-ray focus isolation using theme tokens (light and dark).
 */
export function HiddenServicesCard({
  model,
  element,
  isolatedOwnerKey,
  onIsolate,
  onExitIsolation,
  onXrayService,
  onFocusService,
  onSelectService,
}: HiddenServicesCardProps) {
  const units = unitSystemOf(model)
  const supported = isHiddenServicesHost(model, element)
  const ownerKey = ownerKeyFor(element)
  const isolated = isolatedOwnerKey === ownerKey

  const [wallFace, setWallFace] = useState<'left' | 'right'>('left')
  const [floorFace, setFloorFace] = useState<'top' | 'bottom'>('top')
  const [marginInput, setMarginInput] = useState(() => formatSmallMm(SERVICES_IN_DEFAULT_MARGIN_MM, units))
  const [behindInput, setBehindInput] = useState('0')
  const [aboveInput, setAboveInput] = useState('')
  const [useRegion, setUseRegion] = useState(false)
  const [wallRegion, setWallRegion] = useState(() =>
    element.kind === 'wall'
      ? defaultWallRegion(element, units)
      : { from: '0', to: '0', bottom: '0', top: '0' },
  )
  const [planRegion, setPlanRegion] = useState(() =>
    element.kind === 'slab' || element.kind === 'ceiling'
      ? defaultPlanRegion(element, units)
      : { x0: '0', x1: '0', y0: '0', y1: '0' },
  )

  // Clear single-item X-ray hover overlay on unmount so it never sticks in the 3D view.
  useEffect(() => () => {
    onXrayService?.(null)
  }, [onXrayService])

  const evaluation = useMemo<{ readonly result: ServicesInZoneResult | null; readonly error: string | null }>(() => {
    if (!supported) return { result: null, error: null }
    const marginMm = parseSmallToMm(marginInput, units, false)
    if (marginMm === 'invalid' || marginMm === null) {
      return { result: null, error: `Enter margin as a non-negative number in ${smallUnitLabel(units)}.` }
    }
    let spec: ServicesInZoneSpec
    if (element.kind === 'wall') {
      const behindMm = parseSmallToMm(behindInput, units, true)
      if (behindMm === 'invalid') {
        return { result: null, error: `Enter look-behind distance as a non-negative number in ${smallUnitLabel(units)}.` }
      }
      let region: { fromMm: number; toMm: number; bottomMm: number; topMm: number } | undefined
      if (useRegion) {
        const fromMm = parseRegionToMm(wallRegion.from, units)
        const toMm = parseRegionToMm(wallRegion.to, units)
        const bottomMm = parseRegionToMm(wallRegion.bottom, units)
        const topMm = parseRegionToMm(wallRegion.top, units)
        if (fromMm === 'invalid' || toMm === 'invalid' || bottomMm === 'invalid' || topMm === 'invalid') {
          return { result: null, error: `Enter wall face region bounds in ${regionUnitLabel(units)}.` }
        }
        region = { fromMm, toMm, bottomMm, topMm }
      }
      spec = {
        wall: element.id,
        face: wallFace,
        ...(region ? { region } : {}),
        ...(behindMm !== null && behindMm > 0 ? { behindMm } : {}),
        marginMm,
      }
    } else if (element.kind === 'slab') {
      const behindMm = parseSmallToMm(behindInput, units, true)
      if (behindMm === 'invalid') {
        return { result: null, error: `Enter look-behind distance as a non-negative number in ${smallUnitLabel(units)}.` }
      }
      let region: { from: { x: number; y: number }; to: { x: number; y: number } } | undefined
      if (useRegion) {
        const x0 = parseRegionToMm(planRegion.x0, units)
        const x1 = parseRegionToMm(planRegion.x1, units)
        const y0 = parseRegionToMm(planRegion.y0, units)
        const y1 = parseRegionToMm(planRegion.y1, units)
        if (x0 === 'invalid' || x1 === 'invalid' || y0 === 'invalid' || y1 === 'invalid') {
          return { result: null, error: `Enter floor region bounds in ${regionUnitLabel(units)}.` }
        }
        region = { from: { x: x0, y: y0 }, to: { x: x1, y: y1 } }
      }
      spec = {
        floor: element.id,
        face: floorFace,
        ...(region ? { region } : {}),
        ...(behindMm !== null && behindMm > 0 ? { behindMm } : {}),
        marginMm,
      }
    } else if (element.kind === 'ceiling') {
      const aboveMm = parseSmallToMm(aboveInput, units, true)
      if (aboveMm === 'invalid') {
        return { result: null, error: `Enter height above ceiling as a non-negative number in ${smallUnitLabel(units)}.` }
      }
      let region: { from: { x: number; y: number }; to: { x: number; y: number } } | undefined
      if (useRegion) {
        const x0 = parseRegionToMm(planRegion.x0, units)
        const x1 = parseRegionToMm(planRegion.x1, units)
        const y0 = parseRegionToMm(planRegion.y0, units)
        const y1 = parseRegionToMm(planRegion.y1, units)
        if (x0 === 'invalid' || x1 === 'invalid' || y0 === 'invalid' || y1 === 'invalid') {
          return { result: null, error: `Enter ceiling region bounds in ${regionUnitLabel(units)}.` }
        }
        region = { from: { x: x0, y: y0 }, to: { x: x1, y: y1 } }
      }
      spec = {
        ceiling: element.id,
        ...(region ? { region } : {}),
        ...(aboveMm !== null ? { aboveMm } : {}),
        marginMm,
      }
    } else {
      spec = {
        opening: element.id,
        face: wallFace,
        marginMm,
      }
    }

    try {
      return { result: servicesInZone(model, spec), error: null }
    } catch (err) {
      if (err instanceof ServicesInZoneError) return { result: null, error: err.message }
      return { result: null, error: err instanceof Error ? err.message : 'Unable to read hidden services in this zone.' }
    }
  }, [supported, model, element, units, wallFace, floorFace, marginInput, behindInput, aboveInput, useRegion, wallRegion, planRegion])

  const hostLabel = useMemo(() => elementName(model.elements, element), [model.elements, element])
  const isolationPayload = useMemo<HiddenServicesIsolationRequest | null>(() => {
    if (!supported || !evaluation.result) return null
    const serviceIds = evaluation.result.items.map((item) => item.id)
    const count = serviceIds.length
    const noun = headingFor(element).shortNoun
    const label =
      count > 0
        ? `Behind ${hostLabel} (${count} service${count === 1 ? '' : 's'})`
        : `Behind ${noun} ${hostLabel} (none found)`
    return {
      ownerKey,
      ids: count > 0 ? serviceIds : [element.id],
      frameIds: count > 0 ? [element.id, ...serviceIds] : [element.id],
      label,
    }
  }, [supported, evaluation.result, element, hostLabel, ownerKey])

  // Keep live 3D isolation synchronized when the user tweaks face, depth, margin, or region while isolated.
  const lastIsolatedSignature = useRef<string | null>(null)
  useEffect(() => {
    if (!isolated) {
      lastIsolatedSignature.current = null
      return
    }
    if (!isolationPayload) return
    const sig = `${isolationPayload.label}|${isolationPayload.ids.join(',')}`
    if (lastIsolatedSignature.current === sig) return
    lastIsolatedSignature.current = sig
    onIsolate(isolationPayload)
  }, [isolated, isolationPayload, onIsolate])

  if (!supported) return null
  const heading = headingFor(element)
  const items = evaluation.result?.items ?? []
  const notChecked = evaluation.result?.notChecked ?? []
  const smallUnit = smallUnitLabel(units)
  const regionUnit = regionUnitLabel(units)

  return (
    <section
      aria-label={heading.title}
      className="space-y-3 rounded-md border bg-card p-3 text-sm text-card-foreground"
      data-testid="hidden-services-card"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Focus className="size-3.5 shrink-0 text-primary" aria-hidden />
          <h3 className="font-semibold text-xs tracking-wide uppercase truncate">{heading.title}</h3>
        </div>
        <Badge
          variant={items.length > 0 ? 'default' : 'secondary'}
          className="h-5 px-1.5 text-[11px]"
          data-testid="hidden-services-count"
        >
          {evaluation.error ? 'Check input' : items.length === 0 ? 'Clear' : `${items.length} found`}
        </Badge>
      </div>

      <Button
        type="button"
        size="sm"
        variant={isolated ? 'secondary' : 'default'}
        className="w-full justify-center gap-1.5 text-xs"
        disabled={!isolated && !isolationPayload}
        data-testid="hidden-services-isolate-btn"
        onClick={() => {
          if (isolated) {
            onExitIsolation()
          } else if (isolationPayload) {
            lastIsolatedSignature.current = `${isolationPayload.label}|${isolationPayload.ids.join(',')}`
            onIsolate(isolationPayload)
          }
        }}
      >
        {isolated ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
        <span>{isolated ? heading.exitLabel : heading.isolateLabel}</span>
      </Button>

      {/* Face selection */}
      {element.kind === 'wall' || element.kind === 'opening' ? (
        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">Measure depth from face</Label>
          <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Wall face">
            <Button
              type="button"
              size="sm"
              variant={wallFace === 'left' ? 'secondary' : 'outline'}
              className="h-7 text-xs"
              aria-pressed={wallFace === 'left'}
              data-testid="hidden-services-face-left"
              onClick={() => setWallFace('left')}
            >
              Left face
            </Button>
            <Button
              type="button"
              size="sm"
              variant={wallFace === 'right' ? 'secondary' : 'outline'}
              className="h-7 text-xs"
              aria-pressed={wallFace === 'right'}
              data-testid="hidden-services-face-right"
              onClick={() => setWallFace('right')}
            >
              Right face
            </Button>
          </div>
        </div>
      ) : element.kind === 'slab' ? (
        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">Measure depth from face</Label>
          <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Floor face">
            <Button
              type="button"
              size="sm"
              variant={floorFace === 'top' ? 'secondary' : 'outline'}
              className="h-7 text-xs"
              aria-pressed={floorFace === 'top'}
              data-testid="hidden-services-face-top"
              onClick={() => setFloorFace('top')}
            >
              Top face
            </Button>
            <Button
              type="button"
              size="sm"
              variant={floorFace === 'bottom' ? 'secondary' : 'outline'}
              className="h-7 text-xs"
              aria-pressed={floorFace === 'bottom'}
              data-testid="hidden-services-face-bottom"
              onClick={() => setFloorFace('bottom')}
            >
              Bottom face
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          Depth is measured upward from the ceiling underside into the plenum above.
        </p>
      )}

      {/* Margin & Depth controls */}
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor="hs-margin" className="text-[11px] text-muted-foreground">
            Margin ({smallUnit})
          </Label>
          <Input
            id="hs-margin"
            inputMode="decimal"
            value={marginInput}
            onChange={(e) => setMarginInput(e.target.value)}
            className="h-7 text-xs"
            data-testid="hidden-services-margin"
          />
        </div>
        {element.kind === 'wall' || element.kind === 'slab' ? (
          <div className="space-y-1">
            <Label htmlFor="hs-behind" className="text-[11px] text-muted-foreground">
              Look behind ({smallUnit})
            </Label>
            <Input
              id="hs-behind"
              inputMode="decimal"
              value={behindInput}
              onChange={(e) => setBehindInput(e.target.value)}
              className="h-7 text-xs"
              data-testid="hidden-services-behind"
            />
          </div>
        ) : element.kind === 'ceiling' ? (
          <div className="space-y-1">
            <Label htmlFor="hs-above" className="text-[11px] text-muted-foreground">
              Plenum height ({smallUnit})
            </Label>
            <Input
              id="hs-above"
              inputMode="decimal"
              placeholder="Auto"
              value={aboveInput}
              onChange={(e) => setAboveInput(e.target.value)}
              className="h-7 text-xs"
              data-testid="hidden-services-above"
            />
          </div>
        ) : null}
      </div>

      {/* Optional region filter (wall face region or floor/ceiling plan region) */}
      {element.kind !== 'opening' ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="hs-region-toggle" className="text-xs font-normal text-muted-foreground">
              {element.kind === 'wall' ? 'Limit to wall face region' : 'Limit to plan region'}
            </Label>
            <Switch
              id="hs-region-toggle"
              checked={useRegion}
              onCheckedChange={setUseRegion}
              data-testid="hidden-services-region-toggle"
            />
          </div>
          {useRegion && element.kind === 'wall' ? (
            <div className="grid grid-cols-2 gap-1.5 rounded-md border bg-muted/40 p-2">
              <div className="space-y-0.5">
                <Label htmlFor="hs-from" className="text-[10px] text-muted-foreground">
                  From ({regionUnit})
                </Label>
                <Input
                  id="hs-from"
                  inputMode="decimal"
                  value={wallRegion.from}
                  onChange={(e) => setWallRegion((r) => ({ ...r, from: e.target.value }))}
                  className="h-6 text-xs"
                  data-testid="hidden-services-region-from"
                />
              </div>
              <div className="space-y-0.5">
                <Label htmlFor="hs-to" className="text-[10px] text-muted-foreground">
                  To ({regionUnit})
                </Label>
                <Input
                  id="hs-to"
                  inputMode="decimal"
                  value={wallRegion.to}
                  onChange={(e) => setWallRegion((r) => ({ ...r, to: e.target.value }))}
                  className="h-6 text-xs"
                  data-testid="hidden-services-region-to"
                />
              </div>
              <div className="space-y-0.5">
                <Label htmlFor="hs-bottom" className="text-[10px] text-muted-foreground">
                  Bottom ({regionUnit})
                </Label>
                <Input
                  id="hs-bottom"
                  inputMode="decimal"
                  value={wallRegion.bottom}
                  onChange={(e) => setWallRegion((r) => ({ ...r, bottom: e.target.value }))}
                  className="h-6 text-xs"
                  data-testid="hidden-services-region-bottom"
                />
              </div>
              <div className="space-y-0.5">
                <Label htmlFor="hs-top" className="text-[10px] text-muted-foreground">
                  Top ({regionUnit})
                </Label>
                <Input
                  id="hs-top"
                  inputMode="decimal"
                  value={wallRegion.top}
                  onChange={(e) => setWallRegion((r) => ({ ...r, top: e.target.value }))}
                  className="h-6 text-xs"
                  data-testid="hidden-services-region-top"
                />
              </div>
            </div>
          ) : null}
          {useRegion && (element.kind === 'slab' || element.kind === 'ceiling') ? (
            <div className="grid grid-cols-2 gap-1.5 rounded-md border bg-muted/40 p-2">
              <div className="space-y-0.5">
                <Label htmlFor="hs-x0" className="text-[10px] text-muted-foreground">
                  X min ({regionUnit})
                </Label>
                <Input
                  id="hs-x0"
                  inputMode="decimal"
                  value={planRegion.x0}
                  onChange={(e) => setPlanRegion((r) => ({ ...r, x0: e.target.value }))}
                  className="h-6 text-xs"
                />
              </div>
              <div className="space-y-0.5">
                <Label htmlFor="hs-x1" className="text-[10px] text-muted-foreground">
                  X max ({regionUnit})
                </Label>
                <Input
                  id="hs-x1"
                  inputMode="decimal"
                  value={planRegion.x1}
                  onChange={(e) => setPlanRegion((r) => ({ ...r, x1: e.target.value }))}
                  className="h-6 text-xs"
                />
              </div>
              <div className="space-y-0.5">
                <Label htmlFor="hs-y0" className="text-[10px] text-muted-foreground">
                  Y min ({regionUnit})
                </Label>
                <Input
                  id="hs-y0"
                  inputMode="decimal"
                  value={planRegion.y0}
                  onChange={(e) => setPlanRegion((r) => ({ ...r, y0: e.target.value }))}
                  className="h-6 text-xs"
                />
              </div>
              <div className="space-y-0.5">
                <Label htmlFor="hs-y1" className="text-[10px] text-muted-foreground">
                  Y max ({regionUnit})
                </Label>
                <Input
                  id="hs-y1"
                  inputMode="decimal"
                  value={planRegion.y1}
                  onChange={(e) => setPlanRegion((r) => ({ ...r, y1: e.target.value }))}
                  className="h-6 text-xs"
                />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Validation / geometry error */}
      {evaluation.error ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive" role="alert" data-testid="hidden-services-error">
          {evaluation.error}
        </p>
      ) : items.length === 0 ? (
        <p className="rounded-md border border-dashed bg-muted/30 p-2 text-xs text-muted-foreground" data-testid="hidden-services-empty">
          No modeled services pass through this zone.
        </p>
      ) : (
        <div className="max-h-72 space-y-1.5 overflow-y-auto pr-0.5" data-testid="hidden-services-list">
          {items.map((item) => (
            <ServiceRow
              key={item.id}
              item={item}
              units={units}
              onXray={onXrayService}
              onFocus={onFocusService}
              onSelect={onSelectService}
            />
          ))}
        </div>
      )}

      {/* Unread nearby services */}
      {notChecked.length > 0 ? (
        <div
          className="space-y-1 rounded-md border border-destructive/30 bg-muted/50 p-2 text-xs"
          data-testid="hidden-services-not-checked"
        >
          <div className="flex items-center gap-1 font-medium text-foreground">
            <AlertTriangle className="size-3.5 shrink-0 text-destructive" aria-hidden />
            <span>{notChecked.length} nearby service{notChecked.length === 1 ? '' : 's'} not checked</span>
          </div>
          <ul className="space-y-0.5 pl-4 list-disc text-muted-foreground">
            {notChecked.map((u) => (
              <li key={u.id} className="break-words">
                <span className="font-mono text-[11px]">{u.id}</span>: {u.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Mandatory site-fact & live-circuit caveat */}
      <p
        className="rounded-md border bg-muted/40 p-2 text-[11px] leading-snug text-muted-foreground"
        data-testid="hidden-services-note"
      >
        {evaluation.result?.note ?? SERVICES_IN_NOTE}
      </p>
    </section>
  )
}
