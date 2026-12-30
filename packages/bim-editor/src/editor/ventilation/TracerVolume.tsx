'use client'
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { tracerFramePeaks, tracerPassageCells, type TracerPassagesInput, tracerVolumeBands, VOLUME_THRESHOLDS, type TracerVolumeInput } from '@permitzip/bim-pack-thermal'
import { Button } from '../../ui/button'
import type { RailSectionProps } from '../contributions/types'

type Outlet = { label: string; removedFractions: number[] }
type Viewer = NonNullable<RailSectionProps['scalarViewer']>
// Fixed scientific scale across plans, display themes and time.
const colors = ['#4279d8', '#2fc1fa', '#36e8bb', '#bcdc40', '#ffcc39', '#ff7629', '#ff265e']
const pins = ['#00e7ff', '#ffc531', '#f584ff', '#88fa5b', '#ff9066', '#a5a6ff', '#ff3978', '#c7f6ff']
const removed = (o: Outlet, i: number) => i > 0 ? (o.removedFractions[i] ?? 0) - (o.removedFractions[i - 1] ?? 0) : 0

export function TracerVolume({ volume, passages, outlets, index, viewer, active, source, frames, onSeek, autoFrame }: {
  frames: readonly { seconds: number }[]; onSeek: (index: number) => void; autoFrame?: boolean
  volume: TracerVolumeInput; passages?: TracerPassagesInput | undefined; outlets: Outlet[]; index: number; viewer: Viewer; active: boolean; source: string
}) {
  const [minimum, setMinimum] = useState(1)
  const [focus, setFocus] = useState<number | null>(null)
  const [route, setRoute] = useState<string>()
  const [showGrid, setShowGrid] = useState(true)
  const [showCells, setShowCells] = useState(true)
  const peaks = useMemo(() => tracerFramePeaks(volume, passages), [volume, passages])
  const visible = useMemo(() => peaks.map(p => [
    ...(showGrid && p.volume >= minimum ? ['Volume'] : []),
    ...(showCells ? p.routes.filter(r => (!route || route === r.label) && r.band >= minimum).map(r => r.label) : []),
  ]), [peaks, showGrid, showCells, minimum, route])
  const first = visible.findIndex(labels => labels.length > 0)
  const names = visible[index]?.join(', ')
  const roundCells = useMemo(() => passages && showCells
    ? tracerPassageCells(passages, index, minimum, route) : [], [passages, showCells, index, minimum, route])
  const { downstream } = volume
  const readings = useMemo(() => [...outlets, ...(downstream?.stations.map(s =>
    ({ label: s.label, removedFractions: s.passedFractions })) ?? [])], [outlets, downstream])
  const peak = useMemo(() => Math.max(0, ...readings.flatMap(o => o.removedFractions.map((_, i) => removed(o, i)))), [readings])
  const bands = useMemo(() => {
    if (!showGrid) return new Uint8Array(volume.nx * volume.ny * volume.nz)
    const result = tracerVolumeBands(volume, index)
    if (minimum > 1) for (let i = 0; i < result.length; i++) if ((result[i] ?? 0) < minimum) result[i] = 0
    return result
  }, [volume, index, minimum, showGrid])
  const { nx, ny, nz, x0Mm, y0Mm, z0Mm, dxMm, dyMm, dzMm, sourceCell, outletCells } = volume
  useLayoutEffect(() => () => viewer.setScalarField(null), [viewer])
  useLayoutEffect(() => {
    const markers: { cell: number; color: string; strength: number; outer?: boolean }[] = outlets.flatMap((o, i) => {
      const cell = outletCells[i]
      if (cell === undefined || (focus !== null && focus !== i)) return []
      return [{ cell, color: pins[i % pins.length] ?? '#00e7ff', strength: peak ? removed(o, index) / peak : 0 }]
    })
    const stations = downstream?.stations.flatMap((s, j) => {
      const i = j + outlets.length
      const o = readings[i]
      if (!o || (focus !== null && focus !== i)) return []
      return [{ pointMm: s.pointMm, color: pins[i % pins.length] ?? '#fff', strength: peak ? removed(o, index) / peak : 0 }]
    }) ?? []
    if (focus === null) markers.push({ cell: sourceCell, outer: true, color: '#ffffff', strength: active ? 1 : 0 })
    viewer.setScalarField({ nx, ny, nz, x0Mm, y0Mm, z0Mm, dxMm, dyMm, dzMm, bands, colors, roundCells, markers: [...markers, ...stations] })
  }, [viewer, bands, roundCells, index, active, outlets, readings, downstream, peak, focus, nx, ny, nz, x0Mm, y0Mm, z0Mm, dxMm, dyMm, dzMm, sourceCell, outletCells])
  useEffect(() => {
    if (!autoFrame) return
    const request = requestAnimationFrame(() => { void viewer.frameScalarField() })
    return () => cancelAnimationFrame(request)
  }, [autoFrame, viewer])
  return <div className="grid min-w-0 gap-2 tabular-nums">
    <div className="grid min-w-0 gap-1 rounded-md bg-muted p-2">
      <p>{names ? <>Tracer visible in <strong>{names}</strong></> : first < 0
        ? 'No sample reaches this cutoff in the selected layers.'
        : 'Tracer is below the display cutoff in this frame.'}</p>
      {first >= 0 && <Button type="button" size="sm" variant="outline" className="h-auto whitespace-normal py-1"
        disabled={index === first} onClick={() => onSeek(first)}>
        Jump to first visible tracer · {frames[first]?.seconds} s
      </Button>}
      <p>Blue shows the lowest concentration band.{focus === null && <> The white ring marks {source}.</>}</p>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>{nx} × {ny} × {nz} cells</strong>
      <Button type="button" size="sm" variant="outline" onClick={() => { void viewer.frameScalarField() }}>Frame volume</Button>
    </div>
    {passages && <>
      <div className="flex flex-wrap gap-1">
        <Button type="button" size="sm" aria-pressed={showGrid} variant={showGrid ? 'secondary' : 'outline'}
          onClick={() => { setShowGrid(!showGrid); if (showGrid) setShowCells(true) }}>Volume</Button>
        <Button type="button" size="sm" aria-pressed={showCells} variant={showCells ? 'secondary' : 'outline'}
          onClick={() => { setShowCells(!showCells); if (showCells) setShowGrid(true) }}>Passages</Button>
      </div>
      <div className="flex flex-wrap gap-1">
        {passages.routes.map(r => <Button key={r.label} type="button" size="sm" className="h-auto max-w-full px-1 text-xs"
          variant={route === r.label ? 'secondary' : 'outline'} aria-pressed={route === r.label}
          onClick={() => { setShowCells(true); setRoute(route === r.label ? undefined : r.label) }}>
          <span className="truncate">{r.label}</span>
        </Button>)}
      </div>
      <p>Select a passage to isolate it. {passages.method}</p>
    </>}
    <p>Through model · show at or above {Number(((VOLUME_THRESHOLDS[minimum - 1] ?? 0) * 100).toFixed(2))}% of reference</p>
    <div className="grid grid-cols-7 text-center">
      {VOLUME_THRESHOLDS.map((value, i) => {
        const percent = Number((value * 100).toFixed(2))
        return <Button key={value} type="button" size="sm" variant="ghost" aria-pressed={minimum === i + 1}
          aria-label={`Show at or above ${percent}% of reference`} className="h-auto min-w-0 flex-col gap-1 p-0 text-xs"
          onClick={() => setMinimum(i + 1)}>
          <span className="block h-2 w-full" style={{ backgroundColor: colors[i], opacity: i + 1 < minimum ? 0.2 : 1 }} />
          {percent}
        </Button>
      })}
    </div>
    <p>Choose a band to change the display cutoff.</p>
    {outlets.length > 0 && <>
      <div className="grid grid-cols-[1fr_auto_auto] items-center gap-x-2 gap-y-1">
        <strong>Outlet</strong><span>Interval</span><span>Total</span>
        {readings.map((o, i) => <div className="contents" key={o.label}>
          {i === outlets.length && <strong className="col-span-3 mt-1">Downstream · same mass</strong>}
          <Button size="sm" type="button" variant={focus === i ? 'secondary' : 'outline'}
            className="min-w-0 justify-start px-1" aria-pressed={focus === i} title={o.label}
            onClick={() => setFocus(focus === i ? null : i)}>
            <span className="size-3 shrink-0 rounded-full border" style={{ backgroundColor: pins[i % pins.length] }} />
            <span className="truncate">{o.label}</span>
          </Button>
          <span className="text-right">{index ? (100 * removed(o, index)).toFixed(3) + '%' : '—'}</span>
          <strong className="text-right">{(100 * Number(o.removedFractions[index])).toFixed(2)}%</strong>
        </div>)}
      </div>
      {downstream && <p>{downstream.method}. Downstream totals include mass already counted at the outlets.</p>}
      <p>Select a row to isolate its ring. Fill shows mass passed since the prior frame relative to the peak interval ({(100 * peak).toFixed(3)}% of full release). Only sampled locations are shown.</p>
    </>}
  </div>
}
