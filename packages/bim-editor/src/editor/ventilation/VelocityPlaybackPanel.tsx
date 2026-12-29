'use client'
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useRef, useState } from 'react'
import { elementsOfKind, fineLengthText, isLiveElement, unitSystemOf, type ModelState } from '@permitzip/bim-kernel'
import { readVelocityPlayback, velocityGlyphs, type VelocityPlayback } from '@permitzip/bim-pack-thermal'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'

/** Playback never dispatches model commands. Unmount on close, room change, revision or stale data. */
export function VelocityPlaybackPanel({ model }: { model: ModelState }) {
  const plans = useMemo(() => elementsOfKind(model.elements, 'view')
    .filter(v => isLiveElement(v) && v.props?.velocityPlayback), [model.elements])
  const [choice, setChoice] = useState('')
  const [open, setOpen] = useState(false)
  const view = plans.find(v => v.id === choice) ?? plans[0]
  const series = useMemo(() => view && open ? readVelocityPlayback(model, view) : null, [model, view, open])
  if (!view) return null
  return (
    <section aria-label="Velocity playback" className="grid min-w-0 grid-cols-1 gap-2 text-xs [overflow-wrap:anywhere] [&>*]:min-w-0">
      <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Close airflow playback' : 'Airflow playback'}
      </Button>
      {open && <>
        <Select value={view.id} onValueChange={setChoice}>
          <SelectTrigger size="sm" aria-label="Velocity plan" title={view.name}
            className="h-auto min-h-7 whitespace-normal py-1 text-left [&>span]:line-clamp-3 [&>svg]:shrink-0">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>{plans.map(v => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}</SelectContent>
        </Select>
        {typeof series === 'string' ? <p role="status">{series}</p> : series &&
          <Player key={JSON.stringify([model.modelId, model.revision, view.id, series.runId, series.ranAt])} series={series} model={model} />}
      </>}
    </section>
  )
}

function Player({ series, model }: { series: VelocityPlayback; model: ModelState }) {
  const { frames, grid, solver, runId, ranAt } = series
  const [index, setIndex] = useState(0)
  const [layer, setLayer] = useState(series.printLayer)
  const [playing, setPlaying] = useState(false)
  const [rate, setRate] = useState(1)
  const [probe, setProbe] = useState(0)
  // Keep the elapsed simulation time through pause and speed changes. A seek
  // gets a new clock so the old timer cleanup cannot move the new position.
  const clock = useRef({ elapsedMs: 0 })
  const seek = (position: number) => {
    clock.current = { elapsedMs: 0 }
    setIndex(position)
  }
  const last = frames.length - 1
  const frame = frames[index]
  const symbols = useMemo(() => velocityGlyphs(series, index, layer), [series, index, layer])
  useEffect(() => {
    const next = frames[index + 1]
    if (!playing || !frame || !next) return
    const interval = clock.current
    const start = performance.now()
    const remainingMs = (next.seconds - frame.seconds) * 1000 - interval.elapsedMs
    const timer = window.setTimeout(() => {
      if (clock.current !== interval) return
      seek(index + 1)
      if (index + 1 === last) setPlaying(false)
    }, Math.max(0, Math.ceil(remainingMs / rate)))
    return () => {
      window.clearTimeout(timer)
      interval.elapsedMs += (performance.now() - start) * rate
    }
  }, [playing, index, frame, frames, last, rate])
  if (!frame) return null
  const units = unitSystemOf(model)
  const z = (i: number) => fineLengthText(grid.zMm[i] ?? 0, units)
  const { x0Mm, y0Mm, dxMm, dyMm, nx, ny } = grid
  const width = dxMm * nx, height = dyMm * ny
  const x = x0Mm + (probe % nx) * dxMm, y = y0Mm + Math.floor(probe / nx) * dyMm
  const v = frame.vectors[layer * nx * ny + probe]
  const room = model.elements[series.spaceId]
  return <>
    <p className="break-words">{room?.kind === 'space' ? room.name : series.spaceId} · {solver} · {runId} · {ranAt.slice(0, 10)}</p>
    <Select value={String(layer)} onValueChange={value => setLayer(Number(value))}>
      <SelectTrigger size="sm" aria-label="Absolute elevation"><SelectValue /></SelectTrigger>
      <SelectContent>{grid.zMm.map((level, i) => <SelectItem key={level} value={String(i)}>Z = {z(i)} absolute</SelectItem>)}</SelectContent>
    </Select>
    <svg role="img" aria-label="Sampled horizontal airflow, positive Y up" className="h-48 w-full rounded border bg-background"
      viewBox={`${x0Mm - dxMm / 2} ${-y0Mm - height + dyMm / 2} ${width} ${height}`}>
      {symbols.map(s => <polygon key={`${s.x},${s.y}`} fill={s.color} points={s.points.map(p => `${p.x},${-p.y}`).join(' ')}>
        <title>XYZ {s.v.join(', ')} m/s</title>
      </polygon>)}
      <rect x={x - dxMm / 2} y={-y - dyMm / 2} width={dxMm} height={dyMm} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
    </svg>
    {!symbols.length && <p role="status">All cells masked at this elevation and time.</p>}
    <p>+Y up. Arrows show horizontal direction only. Blue rises, orange falls, grey stays level. A diamond has no horizontal flow. Blank cells are masked.</p>
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" onClick={() => { if (index === last) seek(0); setPlaying(!playing) }}>{playing ? 'Pause' : 'Play'}</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => { setPlaying(false); seek(0) }}>Stop</Button>
      <Select value={String(rate)} onValueChange={value => setRate(Number(value))}>
        <SelectTrigger size="sm" aria-label="Playback speed" className="min-w-16 flex-1"><SelectValue /></SelectTrigger>
        <SelectContent>{[1, 5, 30, 60].map(n => <SelectItem key={n} value={String(n)}>{n}×</SelectItem>)}</SelectContent>
      </Select>
    </div>
    <div className="tabular-nums">
      Time {frame.seconds} s · Frame {index + 1} / {frames.length}
    </div>
    <Input type="range" min={0} max={last} step={1} value={index} aria-label="Velocity frame" aria-valuetext={`${frame.seconds} seconds`}
      onChange={event => { setPlaying(false); seek(Number(event.target.value)) }} />
    <label>Probe · X {fineLengthText(x, units)}, Y {fineLengthText(y, units)}
      <Input type="range" min={0} max={nx * ny - 1} step={1} value={probe} aria-label="Probe cell"
        onChange={event => setProbe(Number(event.target.value))} />
    </label>
    <p className="tabular-nums">{v ? `XYZ (${v.map(c => c.toPrecision(3)).join(', ')}) m/s · Speed ${Math.hypot(...v).toPrecision(3)} m/s` : 'Masked cell'}</p>
    <p className="text-muted-foreground">Printed at {frames[series.printFrame]?.seconds} s, Z = {z(series.printLayer)}. Playback leaves the sheet unchanged.</p>
  </>
}
