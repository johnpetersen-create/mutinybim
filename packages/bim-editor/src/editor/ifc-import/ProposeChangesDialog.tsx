'use client'

import { useCallback, useEffect, useId, useState } from 'react'
import { useEditorNavigation } from '@permitzip/bim-editor/host'
import { GitBranch, RefreshCw } from 'lucide-react'
import type { PackSet } from '@permitzip/bim-kernel/packs'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Progress } from '../../ui/progress'
import { ScrollArea } from '../../ui/scroll-area'
import { Spinner } from '../../ui/spinner'
import { ImportHandoff } from './ImportHandoff'
import { withBranch } from '../../contracts/building-model/branch-href'
import { linkedDisciplinesLabel } from '../../contracts/building-model/linked-contract'
import { PROPOSE_WORDS, type ImportReportView, type ProposeProgress, type ProposeState } from '../../contracts/building-model/ifc-import/contract'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { fetchProposalProgressFrom, fetchProposeStateFrom, startProposalFrom, stopProposalFrom } from './propose-api'
import { ImportPreview } from './ImportPreview'
import { rememberImportUndo } from '../model-session'
import { ImportObjectEvidence, type ImportPlacementRepairPort } from './ImportObjectEvidence'
import { PipeMaterialChoices } from './PipeMaterialChoices'
import type { ProposalObjectFocus } from './proposal-object-focus'

/**
 * Linked models › a model › Propose changes to this model (round 9 I9): the
 * data-use agreement (once), the branch's name, a preview of what converts
 * where the host can make one, then progress and the report
 * of what converted and what stays as the linked model, and Open the branch.
 * People only. Any discipline, any company: the words name the model and its
 * disciplines, never who sent it.
 */

const POLL_MS = 1500

// A prior receipt is immutable. Keep only the original pipe offers so a person
// can explicitly review all of them again without inheriting earlier picks.
type PipeOffers = Pick<ImportReportView, 'source' | 'pipeSizeReview' | 'pipeMaterialReview'> & { runId: string }

type Phase =
  | { readonly kind: 'loading' }
  | { readonly kind: 'load_failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly state: ProposeState }
  | { readonly kind: 'starting'; readonly state: ProposeState }
  | { readonly kind: 'running'; readonly state: ProposeState; readonly runId: string; readonly jobId: string; readonly progress: ProposeProgress | null; readonly stopping: boolean; readonly retrying?: boolean; readonly offers?: PipeOffers }

export function ProposeChangesDialog({
  projectId,
  reference,
  set,
  onClose,
  onInspectObject,
}: {
  readonly projectId: string
  readonly reference: { readonly id: string; readonly label: string } | null
  readonly set?: PackSet
  readonly onClose: () => void
  readonly onInspectObject?: (target: ProposalObjectFocus) => void
}) {
  return (
    <Dialog open={reference !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="propose-changes-dialog">
        {reference && <ProposeFlow key={JSON.stringify([projectId, reference.id])} projectId={projectId} reference={reference} set={set} onClose={onClose} onInspectObject={onInspectObject} />}
      </DialogContent>
    </Dialog>
  )
}

function ProposeFlow({ projectId, reference, set, onClose, onInspectObject }: { readonly projectId: string; readonly reference: { readonly id: string; readonly label: string }; readonly set?: PackSet; readonly onClose: () => void; readonly onInspectObject?: (target: ProposalObjectFocus) => void }) {
  const { data: { ifcImport }, identity: { userId } } = useEditorHost()
  const { router, pathname, searchParams } = useEditorNavigation()
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [accepted, setAccepted] = useState(false)
  const [name, setName] = useState('')
  const [startError, setStartError] = useState<string | null>(null)
  const [pollError, setPollError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [previewing, setPreviewing] = useState(false)
  const [floorPlans, setFloorPlans] = useState(true)

  const load = useCallback(() => {
    const controller = new AbortController()
    fetchProposeStateFrom(ifcImport, projectId, reference.id, controller.signal)
      .then((state) => {
        setPhase({ kind: 'ready', state })
        setName(state.defaultName)
        setAccepted(state.agreement.acceptedAt !== null)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        console.error('[ProposeChangesDialog] loading failed', err)
        setPhase({ kind: 'load_failed', message: err instanceof Error ? err.message : "Couldn't read the agreement." })
      })
    return controller
  }, [ifcImport, projectId, reference.id])

  useEffect(() => {
    const controller = load()
    return () => controller.abort()
  }, [load])

  const running = phase.kind === 'running' ? phase : null
  const runId = running?.runId ?? null
  const jobId = running?.jobId ?? null
  const live = running !== null && (running.progress === null || running.progress.status === 'converting' || running.progress.status === 'landing')
  useEffect(() => {
    if (!live || !runId || !jobId) return
    let cancelled = false
    const timer = setTimeout(() => {
      fetchProposalProgressFrom(ifcImport, projectId, reference.id, runId, jobId)
        .then((progress) => {
          if (cancelled) return
          setPollError(null)
          if (progress.status === 'done' && progress.report?.firstSave) rememberImportUndo(progress.report.firstSave, userId, progress.report.source.label)
          setPhase((p) => {
            if (p.kind !== 'running' || p.runId !== runId) return p
            if (p.offers && progress.report && p.offers.source.id !== progress.report.source.id) {
              const { offers: _old, ...current } = p
              return { ...current, progress }
            }
            return { ...p, progress }
          })
        })
        .catch((err: unknown) => {
          console.error('[ProposeChangesDialog] checking progress failed', err)
          if (!cancelled) setPollError(err instanceof Error ? err.message : "Couldn't check on the proposal.")
        })
        .finally(() => {
          if (!cancelled) setTick((t) => t + 1)
        })
    }, POLL_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [ifcImport, live, tick, projectId, reference.id, runId, jobId, userId])

  async function start(state: ProposeState, retry?: ReviewSelection) {
    const report = running?.progress?.report
    if (running?.retrying || (retry && !report)) return
    const offers = retry && running && report
      ? running.offers ?? { runId: running.runId, source: report.source, pipeSizeReview: report.pipeSizeReview, pipeMaterialReview: report.pipeMaterialReview }
      : undefined
    setStartError(null)
    // Keep the draft mounted until the server accepts the name and receipt.
    setPhase(retry && running ? { ...running, retrying: true } : { kind: 'starting', state })
    try {
      const started = await startProposalFrom(ifcImport, projectId, reference.id, {
        agreementVersion: state.agreement.version,
        name: retry?.name ?? name.trim(),
        ...(floorPlans ? { floorPlans } : {}),
        ...(retry && offers && retry.groupIds.length ? { reviewPipeSizesFromRun: { runId: offers.runId, groupIds: retry.groupIds } } : {}),
        ...(retry && offers && retry.materialGroupIds.length ? { choosePipeMaterialsFromRun: { runId: offers.runId, groupIds: retry.materialGroupIds } } : {}),
      })
      if (retry) setName(retry.name)
      setPhase({ kind: 'running', state, runId: started.runId, jobId: started.jobId, progress: null, stopping: false, ...(offers ? { offers } : {}) })
    } catch (err) {
      console.error('[ProposeChangesDialog] starting failed', err)
      setStartError(err instanceof Error ? err.message : "The proposal couldn't be started.")
      setPhase(retry && running ? running : { kind: 'ready', state })
    }
  }

  async function stop() {
    const r = running
    if (!r) return
    setPhase({ ...r, stopping: true })
    try {
      await stopProposalFrom(ifcImport, projectId, reference.id, r.runId)
    } catch (err) {
      console.error('[ProposeChangesDialog] stopping failed', err)
      setPollError(err instanceof Error ? err.message : "Couldn't stop it.")
      setPhase((p) => (p.kind === 'running' ? { ...p, stopping: false } : p))
    }
  }

  function openBranch(branchId: string) {
    router.replace(withBranch(`${pathname}?${searchParams.toString()}`, branchId))
    onClose()
  }

  if (phase.kind === 'loading') {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{PROPOSE_WORDS.title(reference.label)}</DialogTitle>
          <DialogDescription>Reading the data-use agreement…</DialogDescription>
        </DialogHeader>
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      </>
    )
  }

  if (phase.kind === 'load_failed') {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{PROPOSE_WORDS.title(reference.label)}</DialogTitle>
        </DialogHeader>
        <Alert variant="destructive">
          <AlertTitle>Couldn&apos;t open this</AlertTitle>
          <AlertDescription>{phase.message}</AlertDescription>
        </Alert>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button
            onClick={() => {
              setPhase({ kind: 'loading' })
              load()
            }}
          >
            <RefreshCw data-icon="inline-start" />
            Try again
          </Button>
        </DialogFooter>
      </>
    )
  }

  const state = phase.state
  const disciplines = linkedDisciplinesLabel(state.reference.disciplines, set)
  const describe = [disciplines, state.reference.contributor].filter(Boolean).join(' · ')

  if (phase.kind === 'running') {
    return <RunningView label={state.reference.label} describe={describe} phase={phase} pollError={pollError} onStop={() => void stop()} onOpen={openBranch} onClose={onClose} onAgain={() => void start(state)}
      onRetrySizes={(retry) => void start(state, retry)} startError={startError} branchName={name.trim()}
      onInspectObject={onInspectObject ? (target) => { onClose(); onInspectObject(target) } : undefined} />
  }

  const alreadyAccepted = state.agreement.acceptedAt !== null
  const nameOk = name.trim().length > 0 && name.trim().length <= 70
  const why = state.blocked ?? (!accepted ? 'Accept the data-use agreement first.' : !nameOk ? 'Name the branch (up to 70 characters).' : previewing ? 'Wait for the preview, or stop it.' : null)
  return (
    <>
      <DialogHeader>
        <DialogTitle>{PROPOSE_WORDS.title(state.reference.label)}</DialogTitle>
        <DialogDescription>{describe ? `${describe}. ` : ''}{PROPOSE_WORDS.intro}</DialogDescription>
      </DialogHeader>
      {state.blocked ? (
        <Alert>
          <AlertTitle>Not available here</AlertTitle>
          <AlertDescription>{state.blocked}</AlertDescription>
        </Alert>
      ) : (
        <FieldGroup>
          <Field>
            <FieldLabel>{state.agreement.title}</FieldLabel>
            <ScrollArea className="h-36 rounded-md border p-3 text-sm whitespace-pre-line" data-testid="propose-agreement">
              {state.agreement.body}
            </ScrollArea>
            {alreadyAccepted ? (
              <FieldDescription>You accepted this version on {new Date(state.agreement.acceptedAt ?? '').toLocaleDateString()}.</FieldDescription>
            ) : (
              <Field orientation="horizontal">
                <Checkbox id="propose-accept" checked={accepted} onCheckedChange={(v) => setAccepted(v === true)} aria-label={PROPOSE_WORDS.agree} />
                <FieldLabel htmlFor="propose-accept">{PROPOSE_WORDS.agree}</FieldLabel>
              </Field>
            )}
          </Field>
          <Field>
            <FieldLabel htmlFor="propose-name">Branch name</FieldLabel>
            <Input id="propose-name" value={name} maxLength={70} onChange={(e) => setName(e.target.value)} />
            <FieldDescription>Only you edit it. Merging any of it into Main needs the approvals the project names for those disciplines.</FieldDescription>
          </Field>
          <Field orientation="horizontal">
            <Checkbox id="propose-floor-plans" checked={floorPlans} onCheckedChange={(v) => setFloorPlans(v === true)} aria-describedby="propose-floor-plans-hint" />
            <FieldContent>
              <FieldLabel htmlFor="propose-floor-plans">{PROPOSE_WORDS.floorPlans}</FieldLabel>
              <FieldDescription id="propose-floor-plans-hint">{PROPOSE_WORDS.floorPlansHint}</FieldDescription>
            </FieldContent>
          </Field>
          {ifcImport?.preview && (
            <ImportPreview port={ifcImport} projectId={projectId} referenceId={reference.id} agreementVersion={state.agreement.version}
              disabled={!accepted || phase.kind === 'starting'} onRunning={setPreviewing} />
          )}
          {startError && (
            <Alert variant="destructive">
              <AlertTitle>It didn&apos;t start</AlertTitle>
              <AlertDescription>{startError}</AlertDescription>
            </Alert>
          )}
        </FieldGroup>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={why !== null || phase.kind === 'starting'} title={why ?? undefined} onClick={() => void start(state)} data-testid="propose-start">
          {phase.kind === 'starting' ? <Spinner data-icon="inline-start" /> : <GitBranch data-icon="inline-start" />}
          {PROPOSE_WORDS.start}
        </Button>
      </DialogFooter>
      {why && !state.blocked && <p className="text-muted-foreground text-right text-xs">{why}</p>}
    </>
  )
}

function RunningView({
  label,
  describe,
  phase,
  pollError,
  onStop,
  onOpen,
  onClose,
  onAgain,
  onRetrySizes,
  startError,
  branchName,
  onInspectObject,
}: {
  readonly label: string
  readonly describe: string
  readonly phase: Extract<Phase, { kind: 'running' }>
  readonly pollError: string | null
  readonly onStop: () => void
  readonly onOpen: (branchId: string) => void
  readonly onClose: () => void
  readonly onAgain: () => void
  readonly onRetrySizes: RetrySizes
  readonly startError: string | null
  readonly branchName: string
  readonly onInspectObject?: (target: ProposalObjectFocus) => void
}) {
  const p = phase.progress
  const status = p?.status ?? 'converting'
  const inFlight = status === 'converting' || status === 'landing'
  return (
    <>
      <DialogHeader>
        <DialogTitle>{PROPOSE_WORDS.title(label)}</DialogTitle>
        <DialogDescription>{describe || 'Linked model'}</DialogDescription>
      </DialogHeader>
      {inFlight && (
        <div className="flex flex-col gap-2" role="status" aria-live="polite">
          <p className="text-sm">{status === 'landing' && p ? PROPOSE_WORDS.landing(p.landed, p.total) : PROPOSE_WORDS.converting}</p>
          {status === 'landing' && p && p.total > 0 ? <Progress value={(p.landed / p.total) * 100} /> : <Spinner />}
          <p className="text-muted-foreground text-xs">You can close this; it keeps going, and the branch shows in the Branch picker when it is ready.</p>
        </div>
      )}
      {pollError && (
        <Alert>
          <AlertTitle>Couldn&apos;t check just now</AlertTitle>
          <AlertDescription>{pollError} It tries again by itself.</AlertDescription>
        </Alert>
      )}
      {status === 'done' && <p className="text-sm font-medium">{PROPOSE_WORDS.done}</p>}
      {status === 'done' && p?.report && p.branchId && <ImportHandoff report={p.report} branchId={p.branchId} />}
      {(status === 'failed' || status === 'cancelled') && (
        <Alert variant={status === 'failed' ? 'destructive' : 'default'}>
          <AlertTitle>{status === 'failed' ? "It didn't finish" : PROPOSE_WORDS.stopped}</AlertTitle>
          <AlertDescription>{p?.error ?? 'Main didn\u2019t change.'}</AlertDescription>
        </Alert>
      )}
      {p?.report && <ImportReport report={p.report}
        retrySizes={status === 'done' || status === 'failed' ? { runId: phase.runId, offers: phase.offers, pending: phase.retrying, branchName, onRetry: onRetrySizes, error: startError } : undefined}
        focus={status === 'done' && p.branchId && onInspectObject ? { branchId: p.branchId, inspect: onInspectObject } : undefined} />}
      <DialogFooter>
        {inFlight ? (
          <>
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
            <Button variant="destructive" disabled={phase.stopping} onClick={onStop} data-testid="propose-stop">
              {phase.stopping && <Spinner data-icon="inline-start" />}
              {PROPOSE_WORDS.stop}
            </Button>
          </>
        ) : status === 'done' && p?.branchId ? (
          <>
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
            <Button onClick={() => p.branchId && onOpen(p.branchId)} data-testid="propose-open-branch">
              <GitBranch data-icon="inline-start" />
              {PROPOSE_WORDS.openBranch}
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
            <Button disabled={phase.retrying} onClick={onAgain}>
              <RefreshCw data-icon="inline-start" />
              {p?.report?.pipeSizeReview?.total || p?.report?.pipeMaterialReview?.materials.length ? 'Retry without size or material changes' : 'Try again'}
            </Button>
          </>
        )}
      </DialogFooter>
    </>
  )
}

// Let the Radix viewport shrink inside the height limit. Otherwise long
// reports can paint over the next section and the proposal actions.
const reportScrollClass = 'flex max-h-40 flex-col rounded-md border p-2'

function noteSentences(notes: readonly string[]) {
  return notes.map((note) => /[.!?]$/.test(note) ? note : `${note}.`).join(' ')
}

/** What converted and what stays as the linked model, by kind, with the reasons. */
export function ImportReport({ report, focus, retrySizes, repair }: { readonly report: ImportReportView; readonly retrySizes?: PipeSizeRetry; readonly focus?: {
  readonly branchId: string; readonly inspect: (target: ProposalObjectFocus) => void
}; readonly repair?: ImportPlacementRepairPort }) {
  const left = report.classes.filter((c) => c.linked.length > 0)
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="propose-report">
      <p>{report.summary}</p>
      {report.levelsAdded.length > 0 && <p className="text-muted-foreground">New levels: {report.levelsAdded.join(', ')}.</p>}
      {!!report.floorPlans?.length && <p className="text-muted-foreground wrap-anywhere">New floor plans: {report.floorPlans.join(', ')}.</p>}
      {left.length > 0 && (
        <ScrollArea className={reportScrollClass}>
          <ul className="flex flex-col gap-1">
            {left.map((c) => (
              <li key={c.classId ?? c.label} className="wrap-anywhere">
                <span className="font-medium">{c.label}</span>
                {c.converted > 0 ? ` (${c.converted} converted)` : ''}: {c.linked.map((r) => `${r.count} ${r.count === 1 ? 'stays' : 'stay'} linked because ${r.reason}`).join('; ')}.
              </li>
            ))}
          </ul>
        </ScrollArea>
      )}
      {report.notes.length > 0 && <p className="text-muted-foreground text-xs wrap-anywhere">{noteSentences(report.notes.slice(0, 5))}</p>}
      {report.notes.length > 5 && (
        <details className="text-xs">
          <summary className="cursor-pointer font-medium">
            {report.notes.length - 5} more import {report.notes.length === 6 ? 'note' : 'notes'}
          </summary>
          <ScrollArea className={reportScrollClass}>
            <p className="text-muted-foreground wrap-anywhere">{noteSentences(report.notes.slice(5))}</p>
          </ScrollArea>
        </details>
      )}
      {((report.pipeSizeReview?.total ?? 0) > 0 || report.pipeMaterialReview || retrySizes?.offers) && (
        <PipeReviews key={retrySizes?.runId} report={report} retry={retrySizes} />
      )}
      {report.pipeSlopeReview && (
        <section aria-label="Source pipe slope criteria" className="flex flex-col gap-1">
          <p className="font-medium">Source pipe slope criteria</p>
          <p className="text-muted-foreground text-xs">Values declared by the linked file. A planned criterion does not confirm that it landed or meets a design requirement.</p>
          <ScrollArea className={reportScrollClass}>
            <ul className="flex flex-col gap-2">
              {report.pipeSlopeReview.groups.map((group) => (
                <li key={group.sourceGroupId}>
                  <p>{group.name} — {group.status === 'planned' ? 'Included in the plan' : group.status === 'not_planned' ? 'Not included in the plan' : 'Not reviewed, destination rules apply'}</p>
                  <p className="text-muted-foreground break-all text-xs">IFC GlobalId {group.sourceGroupId}</p>
                  <ul className="text-muted-foreground text-xs">
                    {group.bands.map((band, index) => <li key={index}>Through {band.maxNominalIn} in nominal size: {band.inPerFt} in/ft</li>)}
                  </ul>
                </li>
              ))}
            </ul>
          </ScrollArea>
          {report.pipeSlopeReview.total > report.pipeSlopeReview.groups.length && (
            <p className="text-muted-foreground text-xs">Showing {report.pipeSlopeReview.groups.length} of {report.pipeSlopeReview.total} file systems.</p>
          )}
        </section>
      )}
      {report.objectEvidence && <ImportObjectEvidence evidence={report.objectEvidence} focus={focus ? { ...focus, sourceVersion: report.source.id } : undefined} repair={repair} />}
    </div>
  )
}

/** Size groups and one material product a word, from the same report, sent together: a retry never carries earlier choices. */
type ReviewSelection = { name: string; groupIds: string[]; materialGroupIds: string[] }
type RetrySizes = (selection: ReviewSelection) => void
type PipeSizeRetry = { runId: string; offers?: PipeOffers | undefined; pending?: boolean | undefined; branchName: string; onRetry: RetrySizes; error: string | null }

function mmRange(min: number, max: number) {
  const mm = (n: number) => Number(n.toPrecision(10))
  return min === max ? `${mm(min)} mm` : `${mm(min)}–${mm(max)} mm`
}

/** The size review and the material choices of one report, and the one retry that sends both. */
function PipeReviews({ report, retry }: { report: ImportReportView; retry?: PipeSizeRetry }) {
  const [reopen, setReopen] = useState(false)
  const original = retry?.offers
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" disabled={retry?.pending} aria-busy={retry?.pending}>
      {original && !reopen ? (
        <>
          <PipeReviewForm report={report} />
          <Button variant="outline" onClick={() => setReopen(true)}>Review pipe choices again</Button>
        </>
      ) : (
        <>
          {original && <p>Review the original file for a new branch. Select every size and material you want to use again. Earlier proposals stay unchanged.</p>}
          <PipeReviewForm report={original ?? report} retry={retry} />
        </>
      )}
    </fieldset>
  )
}

function PipeReviewForm({ report, retry }: { report: Pick<ImportReportView, 'pipeSizeReview' | 'pipeMaterialReview'>; retry?: PipeSizeRetry }) {
  const id = useId()
  const [selected, setSelected] = useState<string[]>([])
  const [materials, setMaterials] = useState<ReadonlyMap<string, string>>(new Map())
  const [name, setName] = useState(() => {
    if (!retry) return ''
    const suffix = ` · Pipe review ${retry.runId.slice(0, 8)}`
    return retry.branchName.slice(0, 70 - suffix.length).trimEnd() + suffix
  })
  const sizes = report.pipeSizeReview
  const choices = report.pipeMaterialReview
  const canRetry = retry && (sizes?.groups.some(g => !g.reviewed) || choices?.materials.some(m => !m.products.some(p => p.chosen)))
  const validName = name.trim().length > 0 && name.trim() !== retry?.branchName
  const materialGroupIds = [...materials.values()]
  return (
    <>
      {sizes && sizes.total > 0 && <PipeSizeReview review={sizes} retry={retry} selected={selected} setSelected={setSelected} />}
      {choices && (
        <PipeMaterialChoices review={choices} canChoose={!!retry} chosen={materials}
          onChoose={(key, groupId) => setMaterials(m => {
            const next = new Map(m)
            if (groupId === null) next.delete(key)
            else next.set(key, groupId)
            return next
          })} />
      )}
      {canRetry && (
        <>
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>New proposal branch name</FieldLabel>
            <Input id={`${id}-name`} maxLength={70} value={name} onChange={e => setName(e.target.value)} />
            <FieldDescription>
              Only checked sizes and chosen materials are used on the new branch. Previous choices do not carry over.
              This is a proposal only. Main stays unchanged.
            </FieldDescription>
          </Field>
          {retry.error && <Alert variant="destructive"><AlertTitle>Couldn&apos;t start the proposal</AlertTitle><AlertDescription>{retry.error}</AlertDescription></Alert>}
          <Button variant="outline" disabled={(!selected.length && !materialGroupIds.length) || !validName}
            onClick={() => retry.onRetry({ name: name.trim(), groupIds: selected, materialGroupIds })}>
            {retry.pending ? 'Starting proposal…' : materialGroupIds.length && !selected.length ? 'Propose chosen materials' : materialGroupIds.length ? 'Propose selected sizes and materials' : 'Propose selected sizes'}
          </Button>
        </>
      )}
    </>
  )
}

function PipeSizeReview({ review, retry, selected, setSelected }: {
  review: NonNullable<ImportReportView['pipeSizeReview']>; retry?: PipeSizeRetry
  selected: string[]; setSelected: (update: (ids: string[]) => string[]) => void
}) {
  const id = useId()

  return (
    <section aria-label="Pipe size review" className="flex flex-col gap-2">
      <p className="font-medium">Pipe size review</p>
      <p className="text-muted-foreground text-xs">
        Unselected pipes stay linked. A larger outside diameter reduces clearance around the centerline.
        Check the fit at supports, openings and nearby services before selecting a group.
      </p>
      <ul className="max-h-64 overflow-y-auto rounded-md border divide-y">
        {review.groups.map((g, index) => {
          const title = `${g.product} · ${g.nominalMm} mm nominal · ${g.count} ${g.count === 1 ? 'pipe' : 'pipes'}`
          const field = `${id}-group-${index}`
          return (
            <li key={g.id} className="flex flex-col gap-1 p-3 text-xs">
              {retry && !g.reviewed ? (
                <Field orientation="horizontal">
                  <Checkbox id={field} checked={selected.includes(g.id)} aria-describedby={`${field}-details`}
                    onCheckedChange={v => setSelected(ids => v === true ? [...ids, g.id] : ids.filter(key => key !== g.id))} />
                  <FieldLabel className="wrap-anywhere" htmlFor={field}>{title}</FieldLabel>
                </Field>
              ) : <p className="font-medium wrap-anywhere">{title}</p>}
              <div id={`${field}-details`}>
                <p>Drawn diameter {mmRange(g.minDrawnMm, g.maxDrawnMm)}. Proposed outside diameter {g.outsideMm} mm.</p>
                <p>Radius increases by {mmRange((g.outsideMm - g.maxDrawnMm) / 2, (g.outsideMm - g.minDrawnMm) / 2)}.</p>
                {g.reviewed && <p>Selected for this proposal. {g.planned} of {g.count} planned.</p>}
                {g.examples.length > 0 && <p className="text-muted-foreground wrap-anywhere">IFC GlobalId examples: {g.examples.join(', ')}</p>}
              </div>
            </li>
          )
        })}
      </ul>
      {review.total > review.groups.length && <p className="text-muted-foreground text-xs">Showing {review.groups.length} of {review.total} groups.</p>}
    </section>
  )
}
