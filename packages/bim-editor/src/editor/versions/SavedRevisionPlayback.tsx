'use client'

import { useEffect, useId, useState } from 'react'
import { compareStageAt, lengthText, unitSystemOf, wallLength, type ModelState, type StageAtRow, type UnitSystem, type Wall } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle, Badge, Button, Card, Field, Label, NativeSelect, Spinner, Switch } from '@permitzip/bim-ui'
import type { VersionEntry } from '../../contracts/building-model/branch-versions'
import { ask, type BranchChannel } from '../branches/useBranches'
import { savedStageEvidence, STAGE_PLAYBACK_LIMIT, type SavedStagePlayback } from './saved-stage-evidence'

const REWIND_LIMIT = 120
const FRAME_LIMIT = 20
const NO_STAGE_SUPPORT = "This model server doesn't support construction stage records."
type SavedEntry = Extract<VersionEntry, { kind: 'saved' }>
type Head = Pick<ModelState, 'modelId' | 'revision' | 'settings'>

export interface SavedRevisionPlaybackProps {
  readonly modelId: string
  readonly wallId?: string
  /** Native selection from this model, independent of the historical geometry read. */
  readonly selectedIds?: readonly string[]
  readonly entries: readonly VersionEntry[]
  readonly channel: BranchChannel | null
  readonly connected: boolean
  readonly historySupported: boolean
  readonly stagesSupported?: boolean
  readonly confirmedHead: (channel: BranchChannel) => Head | null
}

type FrameValue =
  | { readonly kind: 'read'; readonly wall?: Wall | null; readonly units: UnitSystem; readonly stages?: SavedStagePlayback }
  | { readonly kind: 'unavailable'; readonly reason: string }

type StageFrameValue =
  | { readonly kind: 'read'; readonly stages: SavedStagePlayback }
  | { readonly kind: 'unavailable'; readonly reason: string }

type Answer = {
  readonly channel: NonNullable<SavedRevisionPlaybackProps['channel']>
  readonly modelId: string
  readonly wallId?: string
  readonly selectedIds?: readonly string[]
  readonly frame: SavedEntry
  readonly attempt: number
  readonly value: FrameValue
}

type CompareAnswer = {
  readonly channel: NonNullable<SavedRevisionPlaybackProps['channel']>
  readonly modelId: string
  readonly selectedIds?: readonly string[]
  readonly frame: SavedEntry
  readonly attempt: number
  readonly value: StageFrameValue
}

function availableFrames(entries: readonly VersionEntry[], modelId: string): SavedEntry[] {
  const frames: SavedEntry[] = []
  for (const entry of entries) {
    if (entry.kind !== 'saved' || entry.version.modelId !== modelId || entry.version.revision !== entry.revision ||
        !Number.isSafeInteger(entry.revision) || entry.revision < 0) continue
    // The existing Versions list is newest first. Show one frame per revision.
    if (!frames.some((v) => v.revision === entry.revision)) frames.push(entry)
    if (frames.length === FRAME_LIMIT) break
  }
  return frames
}

async function readFrame(props: Pick<SavedRevisionPlaybackProps, 'modelId' | 'wallId' | 'selectedIds' | 'confirmedHead'>, channel: Answer['channel'], frame: SavedEntry): Promise<FrameValue> {
  const head = props.confirmedHead(channel)
  const wrongModel: FrameValue = { kind: 'unavailable', reason: 'Connect to this exact model before reading its history.' }
  if (!head || head.modelId !== props.modelId) return wrongModel
  if (head.revision - frame.revision > REWIND_LIMIT) {
    return { kind: 'unavailable', reason: REWIND_MESSAGE }
  }
  if (frame.revision > head.revision) return { kind: 'unavailable', reason: 'This saved version is newer than the confirmed model. Wait for the model to catch up.' }
  const picked = props.selectedIds ?? []
  const selected = picked.slice(0, STAGE_PLAYBACK_LIMIT)
  const ids = [...new Set([...(props.wallId ? [props.wallId] : []), ...selected])]
  const got = await ask(channel, { type: 'state_at', revision: frame.revision, ids }, 'state_at_result')
  const stillOnModel = () => props.confirmedHead(channel)?.modelId === props.modelId
  if (!stillOnModel()) return wrongModel
  if (got.revision !== frame.revision) {
    return { kind: 'unavailable', reason: props.wallId ? "The model server didn't return the requested wall and revision." : "The model server didn't return the requested saved revision." }
  }
  let wall: Wall | null | undefined
  if (props.wallId) {
    const row = Object.hasOwn(got.elements, props.wallId) ? got.elements[props.wallId] : undefined
    if (row === undefined) return { kind: 'unavailable', reason: "The model server didn't return the requested wall and revision." }
    if (row !== null && (row.kind !== 'wall' || row.id !== props.wallId ||
        ![row.start?.x, row.start?.y, row.end?.x, row.end?.y, row.thickness].every(Number.isFinite) || !Number.isFinite(wallLength(row)))) {
      return { kind: 'unavailable', reason: "The saved record isn't a readable native wall." }
    }
    wall = row
  }
  const stages = selected.length ? await savedStageEvidence(channel, frame.revision, got.elements, selected, picked.length - selected.length) : undefined
  if (!stillOnModel()) return wrongModel
  return { kind: 'read', wall, units: unitSystemOf(head), stages }
}

async function readStageFrame(props: Pick<SavedRevisionPlaybackProps, 'modelId' | 'selectedIds' | 'confirmedHead'>, channel: Answer['channel'], frame: SavedEntry): Promise<StageFrameValue> {
  const head = props.confirmedHead(channel)
  const wrongModel: StageFrameValue = { kind: 'unavailable', reason: 'Connect to this exact model before reading its history.' }
  if (!head || head.modelId !== props.modelId) return wrongModel
  if (head.revision - frame.revision > REWIND_LIMIT) {
    return { kind: 'unavailable', reason: REWIND_MESSAGE }
  }
  if (frame.revision > head.revision) return { kind: 'unavailable', reason: 'This saved version is newer than the confirmed model. Wait for the model to catch up.' }
  const picked = props.selectedIds ?? []
  const selected = picked.slice(0, STAGE_PLAYBACK_LIMIT)
  const got = await ask(channel, { type: 'state_at', revision: frame.revision, ids: [...selected] }, 'state_at_result')
  const stillOnModel = () => props.confirmedHead(channel)?.modelId === props.modelId
  if (!stillOnModel()) return wrongModel
  if (got.revision !== frame.revision) {
    return { kind: 'unavailable', reason: "The model server didn't return the requested saved revision." }
  }
  const stages = await savedStageEvidence(channel, frame.revision, got.elements, selected, picked.length - selected.length)
  if (!stillOnModel()) return wrongModel
  return { kind: 'read', stages }
}

const REWIND_MESSAGE = 'Playback reads the last ' + REWIND_LIMIT + ' revisions. This saved version is older.'

/** Read historical wall geometry and construction stage assignments without changing the model. */
export function SavedRevisionPlayback({ modelId, wallId, selectedIds, entries, channel, connected, historySupported, stagesSupported = true, confirmedHead }: SavedRevisionPlaybackProps) {
  const stageIds = stagesSupported ? selectedIds : undefined
  const selectId = useId()
  const compareSelectId = useId()
  const changedOnlyId = useId()
  const [picked, setPicked] = useState<string | null>(null)
  const [comparePicked, setComparePicked] = useState<string | null>(null)
  const [stageChangedOnly, setStageChangedOnly] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [compareAttempt, setCompareAttempt] = useState(0)
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [compareAnswer, setCompareAnswer] = useState<CompareAnswer | null>(null)
  const frames = availableFrames(entries, modelId)
  const index = frames.findIndex((entry) => entry.key === picked)
  const frame = frames[index]
  const compareFrame = frames.find((entry) => entry.key === comparePicked)
  const canCompareStages = Boolean(stageIds?.length && frames.length >= 2)
  const needsCompareFetch = Boolean(canCompareStages && frame && compareFrame && compareFrame.revision !== frame.revision)

  useEffect(() => {
    if (!channel || !connected || !historySupported || !frame || (!wallId && !stageIds?.length)) return
    let active = true
    const accept = (value: FrameValue) => {
      if (active) setAnswer({ channel, modelId, wallId, selectedIds: stageIds, frame, attempt, value })
    }
    void readFrame({ modelId, wallId, selectedIds: stageIds, confirmedHead }, channel, frame).then(
      accept,
      (error: unknown) => accept({ kind: 'unavailable', reason: error instanceof Error ? error.message : "Couldn't read this saved revision." }),
    )
    return () => { active = false }
  }, [channel, connected, historySupported, frame, modelId, wallId, stageIds, confirmedHead, attempt])

  useEffect(() => {
    if (!channel || !connected || !historySupported || !needsCompareFetch || !compareFrame || !stageIds?.length) return
    let active = true
    const accept = (value: StageFrameValue) => {
      if (active) setCompareAnswer({ channel, modelId, selectedIds: stageIds, frame: compareFrame, attempt: compareAttempt, value })
    }
    void readStageFrame({ modelId, selectedIds: stageIds, confirmedHead }, channel, compareFrame).then(
      accept,
      (error: unknown) => accept({ kind: 'unavailable', reason: error instanceof Error ? error.message : "Couldn't read this saved revision." }),
    )
    return () => { active = false }
  }, [channel, connected, historySupported, needsCompareFetch, compareFrame, modelId, stageIds, confirmedHead, compareAttempt])

  const shown = answer?.channel === channel && answer.modelId === modelId && answer.wallId === wallId &&
    answer.selectedIds === stageIds && answer.frame === frame && answer.attempt === attempt ? answer.value : null
  const compareShown: StageFrameValue | null = !compareFrame || !frame ? null
    : compareFrame.revision === frame.revision
      ? (shown?.kind === 'read' && shown.stages ? { kind: 'read', stages: shown.stages } : null)
      : compareAnswer?.channel === channel && compareAnswer.modelId === modelId &&
        compareAnswer.selectedIds === stageIds && compareAnswer.frame === compareFrame &&
        compareAnswer.attempt === compareAttempt ? compareAnswer.value : null
  const blocked = !connected || !channel ? 'Connect to the model server to read saved revisions.'
    : !historySupported ? "This model server doesn't support revision history reads."
      : !wallId && !stagesSupported ? NO_STAGE_SUPPORT
        : frames.length === 0 ? 'There are no named saved versions of this model to play back.' : null
  const pending = frame !== undefined && shown === null
  const comparePending = needsCompareFetch && compareShown === null
  const title = wallId ? 'Saved wall playback' : 'Saved construction stage playback'

  const handleCompareChange = (value: string) => {
    setComparePicked(value || null)
    if (!value) setStageChangedOnly(false)
  }

  const handleChangedOnlyToggle = (checked: boolean) => {
    setStageChangedOnly(checked)
    if (checked && !compareFrame && frame && frames.length >= 2) {
      const fallback = frames[index + 1] ?? frames[index - 1] ?? null
      if (fallback) setComparePicked(fallback.key)
    }
  }

  const selectedStageIds = (stageIds ?? []).slice(0, STAGE_PLAYBACK_LIMIT)

  return (
    <Card aria-label={title} className="gap-2 p-3">
      <h3 className="text-sm font-medium">{title}</h3>
      <p className="text-xs text-(--mutiny-muted)">
        {wallId ? <>Read the selected wall&apos;s saved plan centreline. </> : <>Read stage assignments for the selected elements only. </>}Playback doesn&apos;t change the current model or restore a version.
      </p>
      <p className="break-all text-xs text-(--mutiny-muted)">Model {modelId}{wallId ? <> · Wall {wallId}</> : null}</p>
      {wallId && (selectedIds?.length ?? 0) > 0 && !blocked && !stagesSupported ? <p className="text-xs text-(--mutiny-muted)">{NO_STAGE_SUPPORT}</p> : null}
      {blocked ? <p role="status" className="text-sm">{blocked}</p> : (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <Field className="min-w-40 flex-1">
              <Label htmlFor={selectId}>Saved revision</Label>
              <NativeSelect id={selectId} value={frame?.key ?? ''} disabled={pending} onChange={(e) => setPicked(e.target.value || null)}>
                <option value="">Choose a saved version</option>
                {frames.map((entry) => <option key={entry.key} value={entry.key}>Rev {entry.revision} · {entry.label}</option>)}
              </NativeSelect>
            </Field>
            <Button type="button" variant="outline" size="sm" disabled={pending || index < 0 || !frames[index + 1]} onClick={() => setPicked(frames[index + 1]?.key ?? null)}>Older</Button>
            <Button type="button" variant="outline" size="sm" disabled={pending || index <= 0} onClick={() => setPicked(frames[index - 1]?.key ?? null)}>Newer</Button>
          </div>
          {canCompareStages ? (
            <div className="flex flex-wrap items-end justify-between gap-2 rounded-md border border-(--mutiny-border) bg-(--mutiny-subtle) p-2">
              <Field className="min-w-40 flex-1">
                <Label htmlFor={compareSelectId}>Compare from</Label>
                <NativeSelect id={compareSelectId} value={compareFrame?.key ?? ''} disabled={comparePending} onChange={(e) => handleCompareChange(e.target.value)}>
                  <option value="">Single revision (no comparison)</option>
                  {frames.map((entry) => <option key={entry.key} value={entry.key}>Rev {entry.revision} · {entry.label}</option>)}
                </NativeSelect>
              </Field>
              <div className="flex items-center gap-2 pb-1">
                <Switch
                  id={changedOnlyId}
                  checked={stageChangedOnly}
                  disabled={!frame || pending || comparePending}
                  onCheckedChange={handleChangedOnlyToggle}
                />
                <Label htmlFor={changedOnlyId} className="cursor-pointer text-xs">Stage changed only</Label>
              </div>
            </div>
          ) : null}
          {compareFrame && !frame ? (
            <p role="status" className="text-xs text-(--mutiny-muted)">Choose a saved revision above to compare against revision {compareFrame.revision}.</p>
          ) : null}
          {pending ? <p role="status" className="flex items-center gap-2 text-sm"><Spinner aria-hidden /> Reading revision {frame.revision}…</p> : null}
          {comparePending ? <p role="status" className="flex items-center gap-2 text-sm"><Spinner aria-hidden /> Reading comparison revision {compareFrame?.revision}…</p> : null}
          {shown?.kind === 'unavailable' ? (
            <Alert>
              <AlertTitle>Revision {frame?.revision} unavailable</AlertTitle>
              <AlertDescription>
                <p>{shown.reason}</p>
                <Button type="button" variant="outline" size="sm" className="mt-1" onClick={() => setAttempt((n) => n + 1)}>Retry</Button>
              </AlertDescription>
            </Alert>
          ) : null}
          {compareShown?.kind === 'unavailable' ? (
            <Alert>
              <AlertTitle>Comparison revision {compareFrame?.revision} unavailable</AlertTitle>
              <AlertDescription>
                <p>{compareShown.reason}</p>
                <Button type="button" variant="outline" size="sm" className="mt-1" onClick={() => setCompareAttempt((n) => n + 1)}>Retry</Button>
              </AlertDescription>
            </Alert>
          ) : null}
          {shown?.kind === 'read' && shown.wall === null ? <p role="status" className="text-sm">The wall was not present at saved revision {frame?.revision}.</p> : null}
          {shown?.kind === 'read' && shown.wall ? <FrameFacts revision={frame?.revision} wall={shown.wall} units={shown.units} /> : null}
          {shown?.kind === 'read' && shown.stages && compareFrame && compareShown?.kind === 'read' && frame ? (
            <StageComparisonFacts
              fromFrame={compareFrame}
              toFrame={frame}
              fromStages={compareShown.stages}
              toStages={shown.stages}
              selectedIds={selectedStageIds}
              onlyChanged={stageChangedOnly}
            />
          ) : shown?.kind === 'read' && shown.stages && !compareFrame ? (
            <StageFacts stages={shown.stages} revision={frame?.revision} />
          ) : null}
        </>
      )}
    </Card>
  )
}

function FrameFacts({ revision, wall, units }: { readonly revision: number | undefined; readonly wall: Wall; readonly units: UnitSystem }) {
  const displayPoint = (point: Wall['start']) => 'X ' + lengthText(point.x, units) + ', Y ' + lengthText(point.y, units)
  return (
    <div role="status" className="text-sm">
      <p className="font-medium">Saved revision {revision}</p>
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        <div><dt className="text-(--mutiny-muted)">Start in model coordinates</dt><dd>{displayPoint(wall.start)}</dd></div>
        <div><dt className="text-(--mutiny-muted)">End in model coordinates</dt><dd>{displayPoint(wall.end)}</dd></div>
        <div><dt className="text-(--mutiny-muted)">Centreline length</dt><dd>{lengthText(wallLength(wall), units)}</dd></div>
        <div><dt className="text-(--mutiny-muted)">Thickness</dt><dd>{lengthText(wall.thickness, units)}</dd></div>
      </dl>
    </div>
  )
}

function StageFacts({ stages, revision }: { readonly stages: SavedStagePlayback; readonly revision: number | undefined }) {
  return (
    <section aria-label="Saved construction stage assignments" className="space-y-1 text-sm">
      <h4 aria-live="polite" className="font-medium">Construction stage assignments at saved revision {revision}</h4>
      <p className="text-xs text-(--mutiny-muted)">Showing {stages.rows.length} selected {stages.rows.length === 1 ? 'element' : 'elements'}. Other elements were not assessed.{stages.omitted > 0 ? <> {stages.omitted} more selected elements were not read.</> : null}</p>
      {stages.stageProblem ? <Alert><AlertTitle>Some stage details are unavailable</AlertTitle><AlertDescription>{stages.stageProblem}</AlertDescription></Alert> : null}
      <dl className="divide-y divide-(--mutiny-border)">
        {stages.rows.map((row) => (
          <div key={row.id} className="grid gap-1 py-1 sm:grid-cols-2">
            <dt className="break-all text-(--mutiny-muted)">{'kind' in row ? <>{row.kind.replaceAll('_', ' ')} · </> : null}{row.id}</dt>
            <dd className="space-y-1 break-words">
              {row.state === 'absent' ? <Badge variant="outline">Not present at this revision</Badge> : null}
              {row.state === 'unread' ? <Badge variant="outline">Saved element unreadable</Badge> : null}
              {row.state === 'unassigned' ? <Badge variant="secondary">No assignment recorded</Badge> : null}
              {row.state === 'assigned' && row.stage ? (
                <>
                  <p className="font-medium">{row.stage.name}</p>
                  <p className="text-xs text-(--mutiny-muted)">{row.stageId} · Saved order {row.stage.order}</p>
                  {row.stage.start ? <p className="text-xs">Planned start {row.stage.start.slice(0, 10)}</p> : null}
                  {row.stage.finish ? <p className="text-xs">Planned finish {row.stage.finish.slice(0, 10)}</p> : null}
                </>
              ) : null}
              {row.state === 'assigned' && !row.stage ? <p>Assignment to {row.stageId} recorded. Saved stage details unavailable.</p> : null}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function StageCellSummary({ row }: { readonly row: StageAtRow }) {
  if (row.state === 'absent') return <Badge variant="outline">Not in model</Badge>
  if (row.state === 'unread') return <Badge variant="outline">History not readable</Badge>
  if (row.state === 'unassigned') return <Badge variant="secondary">No stage stored</Badge>
  if (row.state !== 'assigned') return null
  if (!row.stage) return <p className="text-xs">{row.stageId} (saved stage details unavailable)</p>
  return (
    <div className="space-y-0.5">
      <p className="font-medium">{row.stage.name}</p>
      <p className="text-xs text-(--mutiny-muted)">{row.stageId} · Saved order {row.stage.order}</p>
      {row.stage.start || row.stage.finish ? (
        <p className="text-xs text-(--mutiny-muted)">
          {row.stage.start ? row.stage.start.slice(0, 10) : '—'} to {row.stage.finish ? row.stage.finish.slice(0, 10) : '—'}
        </p>
      ) : null}
    </div>
  )
}

function StageComparisonFacts({
  fromFrame,
  toFrame,
  fromStages,
  toStages,
  selectedIds,
  onlyChanged,
}: {
  readonly fromFrame: SavedEntry
  readonly toFrame: SavedEntry
  readonly fromStages: SavedStagePlayback
  readonly toStages: SavedStagePlayback
  readonly selectedIds: readonly string[]
  readonly onlyChanged: boolean
}) {
  const comparison = compareStageAt({ rows: fromStages.rows }, { rows: toStages.rows }, { ids: selectedIds, onlyChanged })
  const { counts } = comparison
  const assessedCount = counts.changed + counts.unchanged + counts.unread
  const omitted = Math.max(fromStages.omitted, toStages.omitted)
  const stageProblems = [
    fromStages.stageProblem ? `Rev ${fromFrame.revision}: ${fromStages.stageProblem}` : null,
    toStages.stageProblem ? `Rev ${toFrame.revision}: ${toStages.stageProblem}` : null,
  ].filter((p): p is string => p !== null)

  return (
    <section aria-label="Saved construction stage comparison" className="space-y-2 text-sm">
      <h4 aria-live="polite" className="font-medium">
        Stage comparison · Rev {fromFrame.revision} ({fromFrame.label}) → Rev {toFrame.revision} ({toFrame.label})
      </h4>
      <div role="status" className="space-y-0.5 text-xs text-(--mutiny-muted)">
        <p className="font-medium text-(--mutiny-text)">
          {counts.changed} changed · {counts.unchanged} unchanged{counts.unread > 0 ? <> · {counts.unread} unreadable</> : null}
        </p>
        <p>
          Showing {comparison.rows.length} of {assessedCount} selected {assessedCount === 1 ? 'element' : 'elements'}. Other elements were not assessed.
          {omitted > 0 ? <> {omitted} more selected elements were not read.</> : null}
        </p>
      </div>
      {stageProblems.length > 0 ? (
        <Alert>
          <AlertTitle>Some stage details are unavailable</AlertTitle>
          <AlertDescription>{stageProblems.join(' ')}</AlertDescription>
        </Alert>
      ) : null}
      {counts.unread > 0 ? (
        <Alert>
          <AlertTitle>Some selected elements could not be read</AlertTitle>
          <AlertDescription>
            {counts.unread} selected {counts.unread === 1 ? 'element was' : 'elements were'} unreadable at one or both revisions and {counts.unread === 1 ? 'is' : 'are'} not counted as unchanged.
          </AlertDescription>
        </Alert>
      ) : null}
      {comparison.rows.length === 0 ? (
        <p role="status" className="rounded-md border border-(--mutiny-border) bg-(--mutiny-subtle) p-3 text-xs text-(--mutiny-muted)">
          No selected elements changed stage between revision {fromFrame.revision} and revision {toFrame.revision}.
          {counts.unread > 0 ? <> {counts.unread} unreadable {counts.unread === 1 ? 'element was' : 'elements were'} not counted as unchanged.</> : null}
        </p>
      ) : (
        <dl className="divide-y divide-(--mutiny-border)">
          {comparison.rows.map((row) => {
            const kind = 'kind' in row.to ? row.to.kind : 'kind' in row.from ? row.from.kind : null
            return (
              <div key={row.id} className="space-y-1.5 py-2">
                <dt className="break-all text-(--mutiny-muted)">
                  {kind ? <>{kind.replaceAll('_', ' ')} · </> : null}{row.id}
                </dt>
                <dd className="space-y-1.5">
                  <div>
                    {row.status === 'changed' ? <Badge variant="default">Stage changed</Badge> : null}
                    {row.status === 'unchanged' ? <Badge variant="secondary">Unchanged</Badge> : null}
                    {row.status === 'unread' ? <Badge variant="outline">History not readable</Badge> : null}
                  </div>
                  <div className="grid items-start gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                    <div className="space-y-0.5 break-words">
                      <p className="text-[11px] text-(--mutiny-muted)">From · Rev {fromFrame.revision}</p>
                      <StageCellSummary row={row.from} />
                    </div>
                    <span aria-hidden className="self-center text-(--mutiny-muted)">→</span>
                    <div className="space-y-0.5 break-words">
                      <p className="text-[11px] text-(--mutiny-muted)">To · Rev {toFrame.revision}</p>
                      <StageCellSummary row={row.to} />
                    </div>
                  </div>
                </dd>
              </div>
            )
          })}
        </dl>
      )}
    </section>
  )
}
