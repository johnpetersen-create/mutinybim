'use client'
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { isLiveElement, type ModelState } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import type { StudyIdentity } from '../../contracts/room-study-intent'
import { prepareRoomStudy } from './room-study-plan'
import { roomStudyRequest, type RoomStudyJob, type RoomStudySummary, type StudyAction } from './room-study-client'

export type StudyRooms = readonly { spaceId: string; label: string }[]

type Props = {
  model: ModelState
  copyId: string
  rooms: StudyRooms
  intent: StudyIdentity | null
  onPublished: () => void
  open: boolean
}

function OpeningSchedules({ data }: { data: RoomStudySummary }) {
  if (!data.openings) return null
  return <div className="grid gap-2">
    <p className="font-medium">Door and window schedules</p>
    <p>Check free area separately from leaf travel. The intake and opening flows share the same clock.</p>
    {data.openings.map(o => <details key={o.elementId}>
      <summary>{o.openingType === 'door' ? 'Door' : 'Window'} {o.elementId} · {o.operation ?? 'no motion'}</summary>
      {o.wallM && o.fromM && o.toM && <div className="tabular-nums">
        <p>Jambs in room XY (m) · {o.wallM.map(([x,y]) => '(' + x.toFixed(3) + ', ' + y.toFixed(3) + ')').join(' to ')}</p>
        <p>Width {o.toM[0].toFixed(3)} m · Height above floor {o.fromM[1].toFixed(3)} to {o.toM[1].toFixed(3)} m</p>
      </div>}
      <p>Discharge coefficient {o.dischargeCoefficient}</p>
      {o.schedule.map((step,i) => <div key={i} className="mt-1 tabular-nums">
        <p>Interval {data.spec.start+i} · {Number((100*step.fraction).toFixed(4))}% free area
          {step.travel !== undefined && ' · ' + Number((100*step.travel).toFixed(3)) + '% travel'}</p>
        <p>{step.temperatureK} K · {step.pressurePa} Pa
          {step.wind && ' · Wind ' + step.wind.speedMps + ' m/s · Coefficient ' + step.wind.coefficient}</p>
      </div>)}
    </details>)}
  </div>
}

function clockTime(minute: number) {
  return [Math.floor(minute / 60), minute % 60].map(value => String(value).padStart(2, '0')).join(':')
}

function ReviewInputs({ data }: { data: RoomStudySummary }) {
  const [all, setAll] = useState(false)
  const { spec, hvacReview, protocol } = data
  return <>
    <p className="tabular-nums">{spec.caseId} · Revision {data.revision} · {data.weather}</p>
    <p>{protocol.engines.join(' + ')} · {data.cells.toLocaleString()} cells · {data.playback.frames} frames</p>
    {data.domainReview && <div className="grid gap-1">
      <p className="font-medium">{data.domainReview.airVolumeM3.toFixed(2)} m³ of air · {data.domainReview.fluidCells.toLocaleString()} fluid cells</p>
      <p>Excluded {data.domainReview.omittedGridPoints} grid points outside the air volume.</p>
      {data.domain?.footprintM && <details>
        <summary>Room outline · {data.domain.footprintM.length} corners</summary>
        <p>Local X and Y in metres</p>
        <p>{data.domain.footprintM.map(([x,y]) => '(' + x.toFixed(3) + ', ' + y.toFixed(3) + ')').join(' → ')}</p>
      </details>}
      {!!data.domain?.obstructions.length && <details>
        <summary>Insulated obstructions ({data.domain.obstructions.length})</summary>
        <p>{data.domain.obstructions.map(o => o.elementId).join(', ')}</p>
      </details>}
    </div>}
    <p className="font-medium tabular-nums">{clockTime(spec.start)}–{clockTime(spec.start + spec.intervals)} · {spec.intervals} min</p>
    <p>Starting air steps per minute · {data.timeControl?.initialBaseSteps ?? spec.substeps}</p>
    {data.turbulence && <p>Turbulent airflow · {data.turbulence.assumptions}</p>}
    {data.humidity && <p>Zone humidity · {data.humidity}</p>}
    {data.solar && <p>Solar gains · {data.solar.scope}</p>}
    <p>{hvacReview.scope}</p>
    {protocol.scope !== hvacReview.scope && <p>{protocol.scope}</p>}
    <p>Outdoor air · {hvacReview.outdoorSource}</p>
    {hvacReview.airLoops?.map(loop => <details key={loop.handlerId} open>
      <summary>Air handler {loop.handlerId}{loop.vavId && ' · VAV ' + loop.vavId}</summary>
      <p>{loop.name} · Design flow shares</p>
      {loop.ports.map(p => <p key={p.id}>{p.id} · {p.kind} · {(100*p.share).toFixed(1)}%</p>)}
    </details>)}
    <OpeningSchedules data={data} />
    <details>
      <summary>Terminal inputs ({data.terminals.length})</summary>
      {data.terminals.map(t => {
        const source = hvacReview.sources.find(s => s.id === t.id)
        return <div key={t.id} className="mt-2">
          <p className="font-medium">{t.id} · {t.kind} · {(t.flowM3s * 1000).toFixed(2)} L/s
            {t.temperatureK !== undefined && ' · ' + (t.temperatureK - 273.15).toFixed(2) + ' °C'}</p>
          <p>{[source?.handlerId, source?.vavId, source?.openingSource, source?.temperatureSource].filter(Boolean).join(' · ')}</p>
        </div>
      })}
    </details>
    {hvacReview.warnings.length > 0 && <details open>
      <summary>Check assumptions ({hvacReview.warnings.length})</summary>
      <ul className="mt-1 grid max-h-36 gap-2 overflow-auto text-muted-foreground">
        {hvacReview.warnings.map((warning, i) => <li key={i}>{warning}</li>)}
      </ul>
    </details>}
    <p>{protocol.budget}</p>
    {data.timeControl && <div className="grid gap-1">
      <p>Adaptive steps · {data.timeControl.baseLimit} base · {data.timeControl.refinedLimit} refined</p>
      <p>{data.timeControl.policy}</p>
      {data.timeControl.nominalBoundaryCo !== undefined &&
        <p>Estimated boundary Courant number {data.timeControl.nominalBoundaryCo.toPrecision(3)} · Limit {data.timeControl.maxCo}</p>}
      {data.timeControl.nominalAboveLimit &&
        <p className="font-medium">Design flow exceeds the step budget. Check terminal flows and clear areas before approval. The run will stop if operating flows exceed the limit.</p>}
    </div>}
    <details onToggle={e => setAll(e.currentTarget.open)}>
      <summary>Full case and fingerprint</summary>
      {all && <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(data, null, 2)}</pre>}
    </details>
  </>
}

function PickRoom({ rooms, value, change }: { rooms: StudyRooms; value: string; change: (id: string) => void }) {
  const [filter, setFilter] = useState('')
  const matches = filter ? rooms.filter(r => (r.label + ' ' + r.spaceId).toLowerCase().includes(filter.toLowerCase())) : rooms
  if (!rooms.length) return <p>Select a level with enclosed rooms to prepare a study.</p>
  return <>
    {rooms.length > 100 && <Input aria-label="Filter rooms" placeholder="Find a room by name or ID" value={filter}
      onChange={e => { setFilter(e.currentTarget.value); change('') }} />}
    <Select value={value} onValueChange={change}>
      <SelectTrigger aria-label="Room to study" size="sm" className="w-full"><SelectValue placeholder="Choose a room" /></SelectTrigger>
      <SelectContent>{matches.slice(0, 100).map(r => <SelectItem key={r.spaceId} value={r.spaceId}>{r.label}</SelectItem>)}</SelectContent>
    </Select>
    {matches.length > 100 && <p>Showing the first 100 rooms. Narrow the search to find others.</p>}
  </>
}

// The enclosing panel remounts this state for every model, copy, revision and agent request.
export function RoomStudyPanel({ model, copyId, rooms, intent, onPublished, open }: Props) {
  const [spaceId, setSpaceId] = useState(intent?.spaceId ?? '')
  const [job, setJob] = useState<RoomStudyJob>()
  const [busy, setBusy] = useState<StudyAction>()
  const [error, setError] = useState('')
  const operator = useRef<HTMLInputElement>(null)
  const active = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => active.current?.abort(), [])
  const room = model.elements[spaceId]
  const valid = room?.kind === 'space' && isLiveElement(room) && !room.phaseDemolished
  const stale = intent && (intent.modelId !== model.modelId || intent.revision !== model.revision || !valid)
  const target = { modelId: model.modelId, revision: model.revision, spaceId, ...(intent?.study && { study: intent.study }) }
  async function send(action: StudyAction) {
    if (!valid || stale || (active.current && action !== 'cancel')) return
    active.current?.abort()
    const request = active.current = new AbortController()
    setBusy(action)
    setError('')
    try {
      let answer: RoomStudyJob
      if (action === 'prepare') {
        const proposal = prepareRoomStudy(model, spaceId, intent)
        if (request.signal.aborted) return
        if ('refused' in proposal) throw Error(proposal.refused)
        answer = await roomStudyRequest(copyId, target, { action, plan: proposal.plan }, request.signal)
      } else {
        if (!job) return
        const key = action === 'approve' || action === 'publish' ? operator.current?.value.trim() : undefined
        if (operator.current) operator.current.value = ''
        answer = await roomStudyRequest(copyId, target, { action, job, operator: key }, request.signal)
      }
      if (request.signal.aborted) return
      setJob(answer)
      if (answer.status === 'published') onPublished()
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : 'Check the connection to the room solver.')
    } finally {
      if (!request.signal.aborted) {
        active.current = null
        setBusy(undefined)
      }
    }
  }

  const poll = useEffectEvent(() => { void send('status') })
  useEffect(() => {
    if (!open || job?.status !== 'running' || busy || error) return
    const timer = setTimeout(() => poll(), 4000)
    return () => clearTimeout(timer)
  }, [open, job, busy, error])

  if (!open) return null
  if (stale) return <p role="alert">This request is for a different room or revision. Ask the agent for a new link on this saved copy.</p>
  const decision = job?.status === 'review' || job?.status === 'qualified'
  const publish = job?.status === 'qualified'
  const missingChecks = publish && !job.message?.trim()
  const running = job?.status === 'running'
  const label = valid ? [room.number, room.name, room.id].filter(Boolean).join(' · ') : ''
  return <section className="grid min-w-0 grid-cols-1 gap-2 rounded-lg text-xs [overflow-wrap:anywhere] border p-3 [&>*]:min-w-0" aria-label="Run a room study">
    <p className="font-medium">{intent ? 'Agent request' : 'New study'}{label && ' · ' + label}</p>
    {!job && !busy && !intent && <PickRoom rooms={rooms} value={spaceId} change={id => { setSpaceId(id); setError('') }} />}
    {!job && <>
      {intent?.study && <p>{clockTime(intent.study.start)}–{clockTime(intent.study.start + intent.study.intervals)} · {intent.study.intervals} min
        {intent.study.withTurbulence && ' · Turbulent airflow'}
        {intent.study.withHumidity && ' · Zone humidity'}
        {intent.study.withSolar && ' · Solar gains'}</p>}
      <p className="text-muted-foreground">Check HVAC inputs from the saved model before running either solver.</p>
      <Button type="button" size="sm" disabled={!valid || !!busy} onClick={() => { void send('prepare') }}>
        {busy ? 'Checking model…' : 'Prepare study'}
      </Button>
    </>}
    {missingChecks && <p role="alert">Numerical checks are missing. Discard this result and prepare another study.</p>}
    {job && decision && job.summary && !missingChecks && <>
      <p role="status" className="font-medium">{publish ? 'Passed solver checks · Private' : 'Review before running'}</p>
      {publish && <p>{job.message}</p>}
      <ReviewInputs data={job.summary} />
      {publish && <>
        <p>This will replace the current release for readers of this saved model copy.</p>
        <p>{job.summary.playback.release}</p>
      </>}
      <label className="grid gap-1">Operator key
        <Input ref={operator} type="password" maxLength={256} autoComplete="off" disabled={!!busy} onKeyDown={e => e.stopPropagation()} />
      </label>
      <Button type="button" size="sm" disabled={!!busy} onClick={() => { void send(publish ? 'publish' : 'approve') }}>
        {publish ? 'Publish to this copy' : 'Approve and run'}
      </Button>
    </>}
    {running && <p role="status">Solvers running. Keep this panel available to review the result before publication.</p>}
    {error && <p role="alert">{error}</p>}
    {job && (decision || running) && <div className="flex flex-wrap gap-1">
      <Button type="button" size="sm" variant="outline" disabled={!!busy && busy !== 'status'} onClick={() => { void send('cancel') }}>
        {running ? 'Cancel run' : publish ? 'Discard result' : 'Decline'}
      </Button>
      {(error || running) && <Button type="button" size="sm" variant="outline" disabled={!!busy}
        onClick={() => { void send('status') }}>Check status</Button>}
    </div>}
    {job && !decision && !running && <>
      <p role="status">{job.status === 'published' ? 'Published to this copy.' : job.status === 'cancelled' ? 'Study cancelled.'
        : job.status === 'stale' ? 'The saved model changed. Prepare a fresh study.' : job.message ?? 'The study failed. Check the model and solver limits.'}</p>
      <Button type="button" size="sm" variant="outline" onClick={() => { setJob(undefined); setError('') }}>New study</Button>
    </>}
  </section>
}
