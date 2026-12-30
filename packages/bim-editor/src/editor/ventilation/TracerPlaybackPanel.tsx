'use client'
// SPDX-License-Identifier: Apache-2.0
import { useMemo, useState } from 'react'
import { useSampleClock } from '../use-sample-clock'
import { elementsOfKind, fineLengthText, isLiveElement, unitSystemOf, type ModelState } from '@permitzip/bim-kernel'
import { readTracerPlayback, TRACER_BANDS } from '@permitzip/bim-pack-thermal'
import { Button } from '../../ui/button'
import type { RailSectionProps } from '../contributions/types'
import { playbackForView } from './thermal-rail'
import { TracerVolume } from './TracerVolume'

import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'

type Props = Pick<RailSectionProps, 'scalarViewer' | 'onOpenModel3d'> & { model: ModelState }

/** The printed grid stays on the plan. Playback is local to this viewer. */
export function TracerPlaybackPanel({ model, ...viewer }: Props) {
  const plans = useMemo(() => elementsOfKind(model.elements, 'view').filter(v => {
    const s = v.props?.velocitySlice
    return isLiveElement(v) && s?.unit === 'C/Cref' && s.playback
  }), [model.elements])
  const [choice, setChoice] = useState('')
  const [open, setOpen] = useState(false)
  const view = choice ? plans.find(v => v.id === choice) : plans[0]
  const series = useMemo(() => open && view ? readTracerPlayback(model, view) : null, [open, view, model])
  if (!open && !plans.length) return null
  return <section aria-label="Tracer playback" className="grid min-w-0 grid-cols-1 gap-2 text-xs [overflow-wrap:anywhere] [&>*]:min-w-0">
    <Button type="button" size="sm" variant="outline" aria-expanded={open} onClick={() => {
      if (!open && view) setChoice(view.id)
      setOpen(!open)
    }}>{open ? 'Close tracer playback' : 'Tracer playback'}</Button>
    {open && <>
      {!view && <p role="status">This tracer plan is no longer available.{plans.length > 0 && ' Choose another plan.'}</p>}
      <Select value={view?.id ?? ''} onValueChange={setChoice} disabled={!plans.length}>
        <SelectTrigger aria-label="Tracer plan" size="sm" className="w-full h-auto min-h-7 whitespace-normal text-left py-1 [&>span]:line-clamp-3" title={view?.name}><SelectValue placeholder="Choose a tracer plan" /></SelectTrigger>
        <SelectContent>{plans.map(v => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}</SelectContent>
      </Select>
      {typeof series === 'string' ? <p role="status">{series}</p> : view && series &&
        <Player key={JSON.stringify([model.modelId, model.revision, view.id, series.runId, series.ranAt])} model={model} series={series} {...viewer} />}
      <p>Relative tracer concentration only. These samples cannot establish safe exposure.</p>
    </>}
  </section>
}

type Series = Exclude<ReturnType<typeof readTracerPlayback>, string>

/** Open only the requested run. Never substitute a different case if it is removed or stale. */
export function TracerPlaybackRail({ model, error, viewRequest, scalarViewer, onOpenModel3d, onClose }: RailSectionProps) {
  const item = viewRequest && model?.elements[viewRequest.viewId]
  const view = item?.kind === 'view' && playbackForView(item) ? item : null
  const series = useMemo(() => model && view ? readTracerPlayback(model, view) : null, [model, view])
  return <section aria-label="3D CFD playback" className="grid max-h-[55vh] min-w-0 grid-cols-1 gap-2 overflow-y-auto overscroll-contain text-xs [overflow-wrap:anywhere] [&>*]:min-w-0">
    <div className="flex items-center justify-between gap-2">
      <strong>3D CFD playback</strong>
      <Button type="button" size="sm" variant="ghost" onClick={onClose}>Close</Button>
    </div>
    {view && <strong>{view.name}</strong>}
    {error || !model || !view || !series || typeof series === 'string'
      ? <p role="status">{error || (!model ? 'Loading model…' : typeof series === 'string' ? series : 'This 3D tracer run is no longer available.')}</p>
      : !scalarViewer
        ? <Button type="button" size="sm" variant="outline" onClick={onOpenModel3d}>Return to 3D model</Button>
        : <>
          <p>{series.passages ? 'Tracer in passages and the surrounding volume' : 'Tracer concentration in the volume'} · {series.playback.frames.at(-1)?.seconds} s recorded</p>
          <Player direct key={JSON.stringify([model.modelId, model.revision, view.id, viewRequest?.nonce, series.runId, series.ranAt])}
            model={model} series={series} scalarViewer={scalarViewer} />
          <p>Relative tracer concentration only. These samples cannot establish safe exposure.</p>
        </>}
  </section>
}

function Player({ model, series, scalarViewer, onOpenModel3d, direct = false }: Props & { series: Series; direct?: boolean }) {
  const { frames, stopSeconds } = series.playback
  // Rapid startup and widely spaced late samples can share one recording.
  // A fixed frame cadence is explicit and leaves the displayed solver time intact.
  const [stepped, setStepped] = useState(!!series.passages)
  const clock = useMemo(() => stepped ? frames.map((_, i) => ({ seconds: i })) : frames, [frames, stepped])
  const { index, last, rate, setRate, playing, setPlaying, seek } = useSampleClock(clock, stepped ? 4 : 120)
  const frame = frames[index]
  const [show, setShow] = useState(false)
  const volume = series.playback.volume
  const visible = (direct || show) && scalarViewer && volume
  if (!frame) return null
  const { dxMm: dx, dyMm: dy, sourceColumn, sourceRow } = series
  const width = dx * (frame.rows[0]?.length ?? 0), height = dy * frame.rows.length
  const elapsed = frame.seconds - stopSeconds
  const room = model.elements[series.spaceId]
  const length = (n: number) => fineLengthText(n, unitSystemOf(model))
  return <>
    <div className="flex flex-wrap justify-between gap-2 text-xs tabular-nums">
      <strong>{frame.seconds} s elapsed</strong>
      <span>{elapsed < 0 ? 'Release active' : elapsed === 0 ? 'Release stopped' : `${elapsed} s since shutoff`}</span>
      {frame.remainingFraction !== undefined &&
        <span><strong>{(frame.remainingFraction * 100).toFixed(2)}%</strong> of full release in room · all heights</span>}
    </div>
    <Input type="range" min={0} max={last} step={1} value={index} aria-label="Tracer frame" aria-valuetext={`${frame.seconds} seconds`}
      onChange={e => { setPlaying(false); seek(Number(e.target.value)) }} />
    <div className="grid grid-cols-[auto_auto_1fr] items-center gap-1">
      <Button type="button" autoFocus={direct} size="sm" onClick={() => { if (index === last) seek(0); setPlaying(!playing) }}>{playing ? 'Pause' : 'Play'}</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => { setPlaying(false); seek(0) }}>Stop</Button>
      <Select value={stepped ? 'step' : String(rate)} onValueChange={v => {
        if (stepped !== (v === 'step')) seek(index)
        setStepped(v === 'step')
        setRate(v === 'step' ? 4 : Number(v))
      }}>
        <SelectTrigger size="sm" aria-label="Tracer speed" className="min-w-0 px-1"><SelectValue /></SelectTrigger>
        <SelectContent>{series.passages && <SelectItem value="step">4 fps</SelectItem>}{[1, 30, 60, 120, 300, 600].map(n => <SelectItem key={n} value={String(n)}>{n}×</SelectItem>)}</SelectContent>
      </Select>
      <span className="col-span-3 text-xs tabular-nums">Frame {index + 1} / {frames.length} · Print at {stopSeconds + 60 * series.minutesAfterStop} s</span>
    </div>
    {!direct && volume && (scalarViewer || onOpenModel3d) &&
      <Button type="button" size="sm" variant="outline" aria-pressed={!!visible} onClick={() => {
        if (!scalarViewer) onOpenModel3d?.()
        setShow(!visible)
      }}>{visible ? 'Show plan slice' : 'Show tracer in 3D'}</Button>}
    {visible && scalarViewer ? <TracerVolume volume={visible} passages={series.passages} index={index} active={elapsed < 0}
      frames={frames} autoFrame={direct} onSeek={i => { setPlaying(false); seek(i) }}
      viewer={scalarViewer} source={series.source} outlets={series.playback.outlets ?? []} /> : <>
      {series.playback.outlets && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
        <span>Out through each outlet · cumulative % of full release</span>
        {series.playback.outlets.map(o => <span key={o.label}>
          {o.label} <strong>{(Number(o.removedFractions[index]) * 100).toFixed(2)}%</strong>
        </span>)}
      </div>}
      <svg role="img" aria-label="Local tracer concentration, positive Y up" className="max-h-64 w-full rounded border bg-muted"
        viewBox={`0 0 ${width} ${height}`} shapeRendering="crispEdges">
        {frame.rows.map((row, j) => row.map((v, i) => v === null ? null :
          <rect key={`${i},${j}`} x={i * dx} y={height - (j + 1) * dy} width={dx} height={dy}
            fill={TRACER_BANDS.findLast(([lower]) => v >= lower)?.[1]}>
            <title>X {length(series.x0Mm + i * dx)} · Y {length(series.y0Mm + j * dy)} · {v} C/Cref</title>
          </rect>))}
        <text x={(sourceColumn + 0.5) * dx} y={height - (sourceRow + 0.5) * dy} textAnchor="middle" dominantBaseline="central"
          fontSize={0.85 * Math.min(dx, dy)} fontWeight="bold" stroke="white" strokeWidth={0.08 * Math.min(dx, dy)}
          paintOrder="stroke" fill="black" pointerEvents="none">S</text>
      </svg>
      <div className="grid grid-cols-3 gap-1 text-center text-xs">
        {TRACER_BANDS.map(([level, color, , label]) =>
          <span key={level}><span className="mb-1 block h-2 rounded" style={{ backgroundColor: color }} />{label}</span>)}
      </div>
    </>}
    <div className="text-xs">
      <p>Reference · {series.reference}{visible ? '' : ' · S = ' + series.source + ' · Blank = masked · +Y up'}</p>
      <p>{room?.kind === 'space' ? room.name : series.spaceId} · Plan Z = {length(series.zMm)} absolute · {series.solver} · {series.runId} · {series.ranAt.slice(0, 10)}</p>
    </div>
  </>
}
