'use client'
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ModelState } from '@permitzip/bim-kernel'
import { roomFieldBinding } from '@permitzip/bim-pack-mechanical'
import { readAnswer } from '../../contracts/read-answer'
import { ROOM_FIELD_FILE_LIMIT, roomFieldRelease, readRoomField, roomFieldGrid, type RoomField } from '@permitzip/bim-pack-thermal'
import { useSampleClock } from '../use-sample-clock'
import type { RailSectionProps } from '../contributions/types'
import { RoomStudyPanel, type StudyRooms } from './RoomStudyPanel'
import { useRoomStudyIntent } from './room-study-plan'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'

type Props = Pick<RailSectionProps, 'vectorViewer' | 'onOpenModel3d' | 'fieldModelId'> & { model: ModelState; rooms?: StudyRooms }

// Only one owner of the viewer's temporary vector field. A different model or
// revision unmounts both the player and any pending local file read.
export function RoomFieldPanel(props: Props & { children: ReactNode }) {
  const intent = useRoomStudyIntent(props.model)
  return <LocalFile key={JSON.stringify([props.fieldModelId, props.model.modelId, props.model.revision, intent])} intent={intent} {...props} />
}

function LocalFile({ children, intent, rooms, ...props }: Props & { children: ReactNode; intent: ReturnType<typeof useRoomStudyIntent> }) {
  const [open, setOpen] = useState(!!intent)
  const [message, setMessage] = useState('')
  const [field, setField] = useState<RoomField>()
  const [published, setPublished] = useState(false)
  const request = useRef(0)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  async function checkProject() {
    const id = ++request.current
    active.current?.abort()
    const controller = active.current = new AbortController()
    setField(undefined)
    setPublished(false)
    if (!props.fieldModelId) {
      setMessage('Connect to the saved model to load its released study.')
      return
    }
    setMessage('Checking for a released study…')
    try {
      const query = new URLSearchParams({ model: props.fieldModelId })
      const response = await fetch('/api/thermal/room-field?' + query, {
        cache: 'no-store', redirect: 'error', signal: controller.signal,
      })
      if (request.current !== id || controller.signal.aborted) return
      if (response.status === 204) {
        setMessage('No released study for this saved revision.')
        return
      }
      if (!response.ok || Number(response.headers.get('content-length')) > ROOM_FIELD_FILE_LIMIT) throw Error('Unavailable')
      const answer = await readAnswer(response, roomFieldRelease, 'load the released room field')
      if (request.current !== id || controller.signal.aborted) return
      const result = readRoomField(answer, f => roomFieldBinding(props.model, f))
      setPublished(true)
      setField(result)
      setMessage('')
    } catch {
      if (request.current === id && !controller.signal.aborted) setMessage('Could not verify this study. Check the active copy and refresh.')
    }
  }
  async function load(file: File) {
    active.current?.abort()
    setPublished(false)
    const id = ++request.current
    setField(undefined)
    setMessage('Checking the run against this room…')
    try {
      if (file.size > ROOM_FIELD_FILE_LIMIT) throw Error('File too large')
      const text = await file.text()
      if (request.current !== id) return
      const data = readRoomField(JSON.parse(text), f => roomFieldBinding(props.model, f))
      setField(data)
      setMessage('')
    } catch {
      if (request.current === id) setMessage('Choose a valid 3D field file for this model, room and revision, up to 64 MB.')
    }
  }
  return <>
    <Button type="button" size="sm" variant="outline" aria-expanded={open} onClick={() => {
      active.current?.abort()
      request.current++
      setField(undefined)
      setMessage('')
      setOpen(!open)
      if (!open) void checkProject()
    }}>{open ? 'Close room CFD' : 'Room CFD in 3D'}</Button>
    {props.fieldModelId ? <RoomStudyPanel open={open} model={props.model} copyId={props.fieldModelId} rooms={rooms ?? []}
      intent={intent} onPublished={() => { void checkProject() }} /> : open && intent && <p role="status">Connect to the saved model to review this request.</p>}
    {open ? <section aria-label="Room CFD" className="grid min-w-0 grid-cols-1 gap-2 text-xs [overflow-wrap:anywhere] [&>*]:min-w-0">
      {props.fieldModelId && <Button type="button" size="sm" variant="outline" onClick={() => { void checkProject() }}>Refresh study</Button>}
      {message && <p role="status">{message}</p>}
      <details>
      <summary>Open an offline copy</summary>
      <p>Use a trusted operator’s export. A local copy cannot verify its source or later revocation.</p>
      <Input type="file" accept=".json,application/json" aria-label="Room CFD file" onChange={e => {
        const file = e.currentTarget.files?.[0]
        e.currentTarget.value = ''
        if (file) void load(file)
      }} />
      </details>
      {field && <Review published={published} key={request.current} {...props} field={field} />}
    </section> : children}
  </>
}

function Review({ model, field, vectorViewer, onOpenModel3d, published }: Props & { field: RoomField; published: boolean }) {
  const room = model.elements[field.spaceId]
  const [show, setShow] = useState(false)
  const [cloud, setCloud] = useState(true)
  const [strength, setStrength] = useState(1)
  const [temperature, setTemperature] = useState(false)
  const [point, setPoint] = useState(0)
  const grid = useMemo(() => roomFieldGrid(field), [field])
  const times = useMemo(() => field.frames.map(f => ({ seconds: f.endS })), [field])
  const { index, seconds, seek, playing, setPlaying, rate, setRate, last } = useSampleClock(times, 1)
  const frame = field.frames[index]
  const viewer = show ? vectorViewer : undefined
  const volume = cloud && viewer?.setTemperatureCloud ? viewer : undefined
  const arrows = volume ? undefined : viewer
  useLayoutEffect(() => {
    return arrows ? () => arrows.setVectorField(null) : undefined
  }, [arrows])
  useLayoutEffect(() => {
    if (arrows && frame) arrows.setVectorField(grid.arrows(frame, temperature))
  }, [arrows, frame, grid, temperature])
  useLayoutEffect(() => {
    return volume ? () => { volume.setTemperatureCloud?.(null) } : undefined
  }, [volume])
  useLayoutEffect(() => {
    if (!volume) return undefined
    let ticket = 0
    const draw = () => {
      if (!volume.setTemperatureCloud?.(field, seconds(), strength)) {
        setCloud(false)
        return
      }
      if (playing) ticket = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(ticket)
  }, [volume, field, seconds, playing, strength])
  if (!frame) return null
  const probe = grid.probes[point]
  const velocity = probe && frame.velocitiesMps[probe.cell]
  const t = probe && frame.temperaturesK[probe.cell]
  const heat = volume || temperature
  return <>
    <p className="font-medium">{room?.kind === 'space' ? room.name : field.spaceId} · {field.caseId} · Revision {field.revision}</p>
    <p>{published ? 'Released study for this model copy' : 'Check this case and branch with the operator before displaying the results.'}</p>
    <div className="flex flex-wrap gap-1">
      <Button type="button" size="sm" aria-pressed={!!viewer} onClick={() => {
        if (!vectorViewer) onOpenModel3d?.()
        setShow(!viewer)
      }}>{viewer ? 'Hide in 3D' : 'Show in 3D'}</Button>
      {viewer && <Button type="button" variant="outline" size="sm" onClick={() => { void viewer.frameVectorField() }}>Frame room</Button>}
    </div>
    <p className="tabular-nums">Solved · {frame.endS} s · {index+1} of {last+1}</p>
    <input type="range" min={0} max={last} value={index} aria-label="Solved frame" onChange={e => {
      setPlaying(false)
      seek(Number(e.target.value))
    }} />
    <div className="flex flex-wrap gap-1">
      <Button type="button" size="sm" variant="outline" onClick={() => {
        if (index === last) seek(0)
        setPlaying(!playing)
      }}>{playing ? 'Pause' : index === last ? 'Replay' : 'Play'}</Button>
      <Select value={String(rate)} onValueChange={v => setRate(Number(v))}>
        <SelectTrigger aria-label="Playback speed" size="sm"><SelectValue /></SelectTrigger>
        <SelectContent>{[1,4,10,30].map(r => <SelectItem value={String(r)} key={r}>{r}×</SelectItem>)}</SelectContent>
      </Select>
    </div>
    {viewer?.setTemperatureCloud && <Button type="button" size="sm" variant="outline"
      onClick={() => setCloud(!cloud)}>{cloud ? 'Show velocity arrows' : 'Show temperature cloud'}</Button>}
    {!volume && <Button type="button" variant="outline" size="sm" aria-pressed={temperature}
      onClick={() => setTemperature(!temperature)}>{temperature ? 'Color by speed' : 'Color by temperature'}</Button>}
    <p>{volume ? 'Air temperature · 3D cloud' : heat ? 'Air temperature' : 'Air speed'}</p>
    <div className={volume ? 'h-1.5 rounded bg-[linear-gradient(to_right,#1f4ff7,#05c2ff,#1ae8b8,#ffc42b,#fa291a)]'
      : 'h-1.5 rounded bg-[linear-gradient(to_right,#1260df,#12dacf,#2bd91b,#dfdd12,#df2112)]'} />
    <div className="flex justify-between tabular-nums"><span>{heat ? (grid.low-273.15).toFixed(2)+' °C' : '0 m/s'}</span>
      {volume && <span>{((grid.low+grid.high)/2-273.15).toFixed(2)} °C</span>}
      <span>{heat ? (grid.high-273.15).toFixed(2)+' °C' : grid.peak.toFixed(3)+' m/s'}</span></div>
    {volume ? <>
      <label className="grid gap-1">Cloud opacity
        <input type="range" min="0.1" max="4" step="0.1" value={strength} onChange={e => setStrength(Number(e.target.value))} />
      </label>
      <p className="text-muted-foreground">The cloud blends between solved frames. Air near the initial mean is faint. Blue outlines mark terminals and flowing openings. Probes show recorded values.</p>
    </> : <p className="text-muted-foreground">Arrows show direction through walls. Dots show still air.</p>}
    {probe && velocity && t !== undefined && <>
      <Select value={String(point)} onValueChange={v => setPoint(Number(v))}>
        <SelectTrigger aria-label="Occupied probe" size="sm"><SelectValue /></SelectTrigger>
        <SelectContent>{grid.probes.map((p,i) => <SelectItem key={i} value={String(i)}>{p.id}</SelectItem>)}</SelectContent>
      </Select>
      <p className="tabular-nums">{(t-273.15).toFixed(2)} °C · {Math.hypot(...velocity).toFixed(3)} m/s</p>
      <p>XYZ · {probe.positionM.map(n => n.toFixed(3)).join(', ')} m</p>
    </>}
    {frame.outdoorFlowKgS !== undefined && <p>Outdoor air · {frame.outdoorFlowKgS.toPrecision(3)} kg/s in supply</p>}
    {frame.terminals?.filter(p => p.openingId && p.band === 'low' && p.fraction !== undefined).map(p =>
      <p key={p.id}>{p.openingId} · {((p.fraction ?? 0)*100).toFixed(1)}% free area
        {p.travel !== undefined && ' · '+(p.travel*100).toFixed(1)+'% travel'}</p>)}
    {!!frame.terminals?.length && <details>
      <summary>Boundary flows ({frame.terminals.length})</summary>
      {frame.terminals.map(p => <p key={p.id}>{p.openingId ? [p.openingId, p.band].join(' ') : p.id} · {p.flowM3s ? p.kind : 'idle'} · {(p.flowM3s*1000).toFixed(2)} L/s
        {p.fraction !== undefined && ' · '+(p.fraction*100).toFixed(1)+'% open'}</p>)}
    </details>}
  </>
}
