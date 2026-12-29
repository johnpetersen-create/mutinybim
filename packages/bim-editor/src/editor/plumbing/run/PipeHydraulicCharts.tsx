'use client'

import { useMemo } from 'react'
import { pipeDims, type ModelState, type PipeMaterial, type RunSegment } from '@permitzip/bim-kernel'
import {
  ASHRAE_CURVES,
  gpmAtVelocity,
  hazenWilliamsPsiPer100Ft,
  type WaterReport,
  type WaterSegmentResult,
} from '@permitzip/bim-pack-plumbing'
import { Badge } from '../../../ui/badge'

const STANDARD_SIZES = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const
const DEFAULT_C: Readonly<Record<string, number>> = {
  copper: 130,
  pex: 150,
  pvc: 150,
  cpvc: 150,
  steel: 100,
  cast_iron: 100,
}

function sizeLabelIn(n: number): string {
  if (n === 0.5) return '½"'
  if (n === 0.75) return '¾"'
  if (n === 1.25) return '1¼"'
  if (n === 1.5) return '1½"'
  if (n === 2.5) return '2½"'
  return `${n}"`
}

function poly(pts: ReadonlyArray<{ readonly x: number; readonly y: number }>): string {
  return pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
}

/**
 * Compact, live per-pipe hydraulic visualizers docked inside `RunHydraulics`
 * for any selected domestic water pipe segment:
 * 1. Modified Hunter's Curve (WSFU -> GPM) showing the active demand curve
 *    and this pipe's exact `(WSFU, GPM)` operating point.
 * 2. Hazen-Williams Pipe Friction Loss (GPM -> psi / 100 ft) showing this
 *    pipe's size + neighboring sizes, the max velocity limit envelope, and
 *    this pipe's operating dot (turning red with warning when over velocity).
 */
export function PipeHydraulicCharts({
  model,
  segmentEl,
  report,
  segment,
}: {
  readonly model: ModelState
  readonly segmentEl: RunSegment
  readonly report: WaterReport
  readonly segment: WaterSegmentResult
}) {
  const sys = model.elements[segmentEl.systemId]
  const maxVel =
    sys?.kind === 'mep_system' && typeof sys.design?.pipe?.maxVelocityFps === 'number' && sys.design.pipe.maxVelocityFps > 0
      ? sys.design.pipe.maxVelocityFps
      : 8

  const material: PipeMaterial = segmentEl.size.shape === 'pipe' && segmentEl.size.material ? segmentEl.size.material : 'copper'
  const cFactor = DEFAULT_C[material] ?? 130
  const nomIn = segmentEl.size.shape === 'pipe' ? Math.round((segmentEl.size.nominalMm / 25.4) * 100) / 100 : 1

  const activeCurveId = report.method.demandCurve ?? 'legacy_fit'
  const activeCurveLabel = report.method.demandCurveLabel ?? 'Hunter-style power fit'

  // 1. Hunter curve SVG coordinates (viewBox 240 x 116)
  const hunterSvg = useMemo(() => {
    const W = 240
    const H = 116
    const padL = 28
    const padR = 10
    const padT = 10
    const padB = 22
    const xMax = Math.max(80, Math.ceil((segment.fixtureUnits * 1.8) / 25) * 25)
    const yMax = Math.max(40, Math.ceil((segment.gpm * 2.0) / 20) * 20)
    const sx = (x: number) => padL + (Math.min(x, xMax) / xMax) * (W - padL - padR)
    const sy = (y: number) => H - padB - (Math.min(y, yMax) / yMax) * (H - padT - padB)
    const curves = Object.values(ASHRAE_CURVES).map((c) => {
      const pts = c.points.filter((p) => p.wsfu <= xMax).map((p) => ({ x: sx(p.wsfu), y: sy(p.gpm) }))
      return { id: c.id, short: c.id.slice(-1).toUpperCase(), active: c.id === activeCurveId, pts }
    })
    const dot = { x: sx(segment.fixtureUnits), y: sy(segment.gpm) }
    return { W, H, padL, padR, padT, padB, xMax, yMax, curves, dot }
  }, [activeCurveId, segment.fixtureUnits, segment.gpm])

  // 2. Friction loss SVG coordinates (viewBox 240 x 116)
  const frictionSvg = useMemo(() => {
    const W = 240
    const H = 116
    const padL = 28
    const padR = 10
    const padT = 10
    const padB = 22
    const xMax = Math.max(25, Math.ceil((segment.gpm * 2.0) / 10) * 10)
    const yMax = Math.max(10, Math.ceil((segment.frictionPsiPer100Ft * 2.2) / 4) * 4)
    const sx = (x: number) => padL + (Math.min(x, xMax) / xMax) * (W - padL - padR)
    const sy = (y: number) => H - padB - (Math.min(y, yMax) / yMax) * (H - padT - padB)

    // Pick current size plus 1 size smaller and 1 size larger for clean comparison
    let closestIdx = 0
    let bestD = Infinity
    STANDARD_SIZES.forEach((sz, idx) => {
      const d = Math.abs(sz - nomIn)
      if (d < bestD) {
        bestD = d
        closestIdx = idx
      }
    })
    const shownSizes = STANDARD_SIZES.filter((_sz, idx) => Math.abs(idx - closestIdx) <= 1)

    const sizeCurves = shownSizes.map((sz) => {
      const dims = pipeDims({ shape: 'pipe', nominalMm: sz * 25.4, material })
      const idIn = dims.idMm / 25.4
      const pts: Array<{ x: number; y: number }> = []
      for (let i = 0; i <= 20; i++) {
        const q = (xMax * i) / 20
        const hf = hazenWilliamsPsiPer100Ft(q, cFactor, idIn)
        if (hf <= yMax) {
          pts.push({ x: sx(q), y: sy(hf) })
        } else if (pts.length > 0) {
          pts.push({ x: sx(q), y: sy(yMax) })
          break
        }
      }
      return { sz, label: sizeLabelIn(sz), current: Math.abs(sz - nomIn) < 0.08, pts }
    })

    // Velocity limit envelope line across standard diameters
    const velPts: Array<{ x: number; y: number }> = []
    for (const sz of STANDARD_SIZES) {
      const idIn = pipeDims({ shape: 'pipe', nominalMm: sz * 25.4, material }).idMm / 25.4
      const q = gpmAtVelocity(maxVel, idIn)
      const hf = hazenWilliamsPsiPer100Ft(q, cFactor, idIn)
      if (q > 0 && q <= xMax && hf <= yMax) velPts.push({ x: sx(q), y: sy(hf) })
    }

    const dot = { x: sx(segment.gpm), y: sy(segment.frictionPsiPer100Ft) }
    return { W, H, padL, padR, padT, padB, xMax, yMax, sizeCurves, velPts, dot }
  }, [cFactor, material, maxVel, nomIn, segment.frictionPsiPer100Ft, segment.gpm])

  if (segment.fixtureUnits <= 0 && segment.gpm <= 0) return null

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border/70 bg-muted/20 p-2" data-testid="pipe-hydraulic-charts">
      <div className="flex items-center justify-between gap-1">
        <span className="text-[11px] font-medium text-foreground">Demand &amp; friction operating point</span>
        {segment.overVelocity ? (
          <Badge variant="destructive" className="h-4 px-1.5 text-[10px]">
            Over {maxVel} ft/s
          </Badge>
        ) : (
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
            {Math.round(segment.velocityFps * 10) / 10} ft/s OK
          </Badge>
        )}
      </div>
      <div className="text-[10px] text-muted-foreground leading-tight">{activeCurveLabel}</div>

      {/* Mini Hunter's Curve */}
      {segment.fixtureUnits > 0 && (
        <div className="flex flex-col gap-0.5">
          <div className="flex justify-between text-[10px] text-muted-foreground">
            <span>Hunter&apos;s curve (WSFU → gpm)</span>
            <span className="font-mono text-foreground">
              {Math.round(segment.fixtureUnits * 10) / 10} WSFU → {Math.round(segment.gpm * 10) / 10} gpm
            </span>
          </div>
          <svg viewBox={`0 0 ${hunterSvg.W} ${hunterSvg.H}`} className="w-full h-auto rounded border border-border/50 bg-background">
            <line x1={hunterSvg.padL} y1={hunterSvg.padT} x2={hunterSvg.padL} y2={hunterSvg.H - hunterSvg.padB} stroke="currentColor" strokeOpacity={0.25} strokeWidth={0.8} />
            <line x1={hunterSvg.padL} y1={hunterSvg.H - hunterSvg.padB} x2={hunterSvg.W - hunterSvg.padR} y2={hunterSvg.H - hunterSvg.padB} stroke="currentColor" strokeOpacity={0.25} strokeWidth={0.8} />
            {hunterSvg.curves.map((c) => {
              const end = c.pts.at(-1)
              return <g key={c.id}>
                <polyline
                  points={poly(c.pts)}
                  fill="none"
                  stroke={c.active ? 'var(--mutiny-selection, #2563eb)' : 'currentColor'}
                  strokeOpacity={c.active ? 0.95 : 0.22}
                  strokeWidth={c.active ? 1.8 : 0.8}
                />
                {end && (
                  <text
                    x={end.x - 2}
                    y={end.y - 2}
                    fontSize={7}
                    textAnchor="end"
                    fill={c.active ? 'var(--mutiny-selection, #2563eb)' : 'currentColor'}
                    fillOpacity={c.active ? 0.95 : 0.45}
                  >
                    {c.short}
                  </text>
                )}
              </g>
            })}
            <line x1={hunterSvg.dot.x} y1={hunterSvg.dot.y} x2={hunterSvg.dot.x} y2={hunterSvg.H - hunterSvg.padB} stroke="var(--mutiny-selection, #2563eb)" strokeDasharray="2 1.5" strokeWidth={0.7} strokeOpacity={0.65} />
            <line x1={hunterSvg.padL} y1={hunterSvg.dot.y} x2={hunterSvg.dot.x} y2={hunterSvg.dot.y} stroke="var(--mutiny-selection, #2563eb)" strokeDasharray="2 1.5" strokeWidth={0.7} strokeOpacity={0.65} />
            <circle cx={hunterSvg.dot.x} cy={hunterSvg.dot.y} r={3.2} fill="var(--mutiny-selection, #2563eb)" stroke="#fff" strokeWidth={1} />
            <text x={hunterSvg.padL - 3} y={hunterSvg.padT + 4} fontSize={7} textAnchor="end" fill="currentColor" fillOpacity={0.55}>{hunterSvg.yMax}</text>
            <text x={hunterSvg.padL - 3} y={hunterSvg.H - hunterSvg.padB} fontSize={7} textAnchor="end" fill="currentColor" fillOpacity={0.55}>0</text>
            <text x={(hunterSvg.padL + hunterSvg.W - hunterSvg.padR) / 2} y={hunterSvg.H - 4} fontSize={7} textAnchor="middle" fill="currentColor" fillOpacity={0.55}>WSFU (0–{hunterSvg.xMax})</text>
          </svg>
        </div>
      )}

      {/* Mini Pipe Friction Loss Chart */}
      {segment.gpm > 0 && (
        <div className="flex flex-col gap-0.5">
          <div className="flex justify-between text-[10px] text-muted-foreground">
            <span>Friction (C={cFactor}, {sizeLabelIn(nomIn)})</span>
            <span className="font-mono text-foreground">
              {Math.round(segment.frictionPsiPer100Ft * 100) / 100} psi/100ft
            </span>
          </div>
          <svg viewBox={`0 0 ${frictionSvg.W} ${frictionSvg.H}`} className="w-full h-auto rounded border border-border/50 bg-background">
            <line x1={frictionSvg.padL} y1={frictionSvg.padT} x2={frictionSvg.padL} y2={frictionSvg.H - frictionSvg.padB} stroke="currentColor" strokeOpacity={0.25} strokeWidth={0.8} />
            <line x1={frictionSvg.padL} y1={frictionSvg.H - frictionSvg.padB} x2={frictionSvg.W - frictionSvg.padR} y2={frictionSvg.H - frictionSvg.padB} stroke="currentColor" strokeOpacity={0.25} strokeWidth={0.8} />
            {frictionSvg.velPts.length >= 2 && (
              <polyline
                points={poly(frictionSvg.velPts)}
                fill="none"
                stroke="#dc2626"
                strokeOpacity={0.6}
                strokeWidth={0.9}
                strokeDasharray="3 2"
              />
            )}
            {frictionSvg.sizeCurves.map((c) => {
              const end = c.pts.at(-1)
              return <g key={c.sz}>
                <polyline
                  points={poly(c.pts)}
                  fill="none"
                  stroke={c.current ? (segment.overVelocity ? '#dc2626' : 'var(--mutiny-selection, #2563eb)') : 'currentColor'}
                  strokeOpacity={c.current ? 0.95 : 0.28}
                  strokeWidth={c.current ? 1.8 : 0.85}
                />
                {end && (
                  <text
                    x={Math.min(frictionSvg.W - frictionSvg.padR - 2, end.x)}
                    y={Math.max(frictionSvg.padT + 7, end.y - 2)}
                    fontSize={7}
                    textAnchor="end"
                    fill={c.current ? (segment.overVelocity ? '#dc2626' : 'var(--mutiny-selection, #2563eb)') : 'currentColor'}
                    fillOpacity={c.current ? 0.95 : 0.5}
                  >
                    {c.label}
                  </text>
                )}
              </g>
            })}
            <circle
              cx={frictionSvg.dot.x}
              cy={frictionSvg.dot.y}
              r={3.5}
              fill={segment.overVelocity ? '#dc2626' : 'var(--mutiny-selection, #2563eb)'}
              stroke="#fff"
              strokeWidth={1}
            />
            <text x={frictionSvg.padL - 3} y={frictionSvg.padT + 4} fontSize={7} textAnchor="end" fill="currentColor" fillOpacity={0.55}>{frictionSvg.yMax}</text>
            <text x={frictionSvg.padL - 3} y={frictionSvg.H - frictionSvg.padB} fontSize={7} textAnchor="end" fill="currentColor" fillOpacity={0.55}>0</text>
            <text x={(frictionSvg.padL + frictionSvg.W - frictionSvg.padR) / 2} y={frictionSvg.H - 4} fontSize={7} textAnchor="middle" fill="currentColor" fillOpacity={0.55}>GPM (0–{frictionSvg.xMax}) · red dashed = {maxVel} ft/s</text>
          </svg>
        </div>
      )}
    </div>
  )
}
