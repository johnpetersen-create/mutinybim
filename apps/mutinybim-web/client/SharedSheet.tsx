import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { buildSheetSceneFor, sceneToSvg, type ModelState } from '@permitzip/bim-kernel'
import { Button, Textarea } from '@permitzip/bim-ui'
import { parseReviewAlternativeResponse, parseReviewProposal, type ReviewAlternativeRequest, type ReviewDetail, type ReviewProposal } from '../src/model-reviews'

export interface AlternativeAccess {
  readonly url: string
  readonly userId: string
  readonly firm: string
  readonly version: string
  readonly signal: AbortSignal
}

type Backdrop = { label: string; href: string }
type Sheet = { readonly backdrop?: Backdrop; readonly detail: ReviewDetail; readonly title: string }
type Mark = ReviewDetail['markups'][number]
type Point = { x: number; y: number }
type Stage =
  | { mode: 'ordinary' | 'checking' | 'invited' | 'unavailable' }
  | { mode: 'uncertain'; attempted: ReviewProposal }
  | { mode: 'editing'; proposal: ReviewProposal; error?: string }
  | { mode: 'preview'; proposal: ReviewProposal; confirmation: string }
  | { mode: 'submitted'; proposal: ReviewProposal; different?: boolean }

function Marks({ marks }: { marks: readonly Mark[] }) {
  return marks.map(({ shape, x1, y1, x2, y2 }, index) => shape === 'line'
    ? <line key={index} vectorEffect="non-scaling-stroke" x1={x1} y1={y1} x2={x2} y2={y2} />
    : <rect key={index} vectorEffect="non-scaling-stroke" x={Math.min(x1, x2)} y={Math.min(y1, y2)}
        width={Math.abs(x2 - x1)} height={Math.abs(y2 - y1)} />)
}

type Sketch = { shape: Mark['shape']; add: (mark: Mark) => void; start?: Point; setStart: (p?: Point) => void }
function Drawing({ backdrop, detail: { sheet, markups }, title, proposed, sketch }: Sheet & { proposed?: readonly Mark[]; sketch?: Sketch }) {
  // A half-placed point can outlive this drawing, so take up from there.
  const [cursor, setCursor] = useState<Point>(sketch?.start ?? { x: Math.round(sheet.width / 2), y: Math.round(sheet.height / 2) })
  const [hint, setHint] = useState('')
  function point(p: Point) {
    if (!sketch) return
    setHint('')
    setCursor(p)
    if (!sketch.start) return sketch.setStart(p)
    const { x, y } = sketch.start
    if (sketch.shape === 'rect' ? x === p.x || y === p.y : x === p.x && y === p.y) {
      return setHint(sketch.shape === 'rect' ? 'Choose the opposite corner.' : 'Choose a different endpoint.')
    }
    sketch.add({ shape: sketch.shape, x1: x, y1: y, x2: p.x, y2: p.y })
    sketch.setStart()
  }
  function click(e: MouseEvent<SVGSVGElement>) {
    const matrix = e.currentTarget.getScreenCTM()
    if (!matrix) return
    const { x, y } = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse())
    if (x >= 0 && x <= sheet.width && y >= 0 && y <= sheet.height) point({ x: Math.round(x), y: Math.round(y) })
  }
  function keyboard(e: KeyboardEvent<SVGSVGElement>) {
    const step = e.shiftKey ? 10 : 1
    const { x, y } = cursor
    switch (e.key) {
      case 'ArrowLeft': setCursor({ x: Math.max(0, x - step), y }); break
      case 'ArrowRight': setCursor({ x: Math.min(sheet.width, x + step), y }); break
      case 'ArrowUp': setCursor({ x, y: Math.max(0, y - step) }); break
      case 'ArrowDown': setCursor({ x, y: Math.min(sheet.height, y + step) }); break
      case 'Enter': case ' ': if (!e.repeat) point(cursor); break
      default: return
    }
    e.preventDefault()
    e.stopPropagation()
  }
  const radius = Math.max(sheet.width, sheet.height) / 100
  const count = proposed?.length ?? 0
  return (
    <figure className="space-y-2">
      <figcaption>
        {backdrop ? <strong>{backdrop.label}</strong> : <>
          {sheet.name !== title && <strong>{sheet.name}</strong>}
          <p className="text-(--mutiny-muted)">Only selected marks are shown. The drawing is not included.</p>
        </>}
        {proposed && <p>Solid red · Shared marks &nbsp; Dashed blue · Alternative ({count})</p>}
      </figcaption>
      <svg role={sketch ? 'button' : 'img'} tabIndex={sketch ? 0 : undefined}
        aria-label={sketch ? 'Sketch your alternative' : `${sheet.name}, ${markups.length} shared ${markups.length === 1 ? 'mark' : 'marks'}${proposed ? `, ${count} proposed` : ''}`}
        onClick={sketch && click} onKeyDown={sketch && keyboard}
        viewBox={`0 0 ${sheet.width} ${sheet.height}`}
        className="mx-auto max-h-[40vh] w-full border bg-white focus-visible:ring-2 focus-visible:ring-(--mutiny-focus-ring) [&[role=button]]:cursor-crosshair"
        fill="none" stroke="#b91c1c" strokeWidth="2" strokeLinecap="round">
        {backdrop && <image href={backdrop.href} width={sheet.width} height={sheet.height} preserveAspectRatio="none" />}
        <Marks marks={markups} />
        {proposed && <g stroke="#1d4ed8" strokeDasharray="6 4"><Marks marks={proposed} /></g>}
        {sketch && <g stroke="#1d4ed8">
          {sketch.start && <circle cx={sketch.start.x} cy={sketch.start.y} r={radius} fill="#1d4ed8" />}
          <circle cx={cursor.x} cy={cursor.y} r={radius * 1.3} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </g>}
      </svg>
      {sketch && <p role="status">{hint || (sketch.start ? 'Choose the second point.' : 'Choose the first point.')}
        {' '}Cursor {Math.round(100 * cursor.x / sheet.width)}% across, {Math.round(100 * cursor.y / sheet.height)}% down.</p>}
    </figure>
  )
}

interface AlternativeProps {
  readonly detail?: ReviewDetail
  readonly access?: AlternativeAccess
  readonly invalidate: () => void
  readonly onSubmissionPending?: (pending: boolean) => void
}

/** Keep an unfinished response in the owning review panel, in memory only, while
 * the person compares in the model and the sheet itself is off the screen. */
export function useAlternative({ detail, access, invalidate, onSubmissionPending }: AlternativeProps) {
  const [stage, setStage] = useState<Stage>({ mode: 'checking' })
  const [start, setStart] = useState<Point>()
  const [shape, setShape] = useState<Mark['shape']>('line')
  const [busy, setBusy] = useState(false)
  const running = useRef<AlternativeAccess>(undefined)
  // Each authorized read of a sheet gets its own access, and none is left once
  // the review closes. Drop everything kept as soon as it is not the same one.
  const [current, setCurrent] = useState(access)
  if (current !== access) {
    setCurrent(access)
    setStage({ mode: 'checking' })
    setStart(undefined)
    setShape('line')
    setBusy(false)
  }
  const send = useCallback(async (input: ReviewAlternativeRequest, recovery?: ReviewProposal) => {
    if (!detail || !access || access.signal.aborted || running.current === access) return
    const { signal } = access
    running.current = access
    setBusy(true)
    if (input.method === 'read' && !recovery) setStage({ mode: 'checking' })
    if (input.method === 'submit') onSubmissionPending?.(true)
    // A healthy watch says nothing about the separate response POST. Retire
    // only this attempt on timeout so the user can read the durable result.
    const attempt = new AbortController()
    const cancel = () => attempt.abort()
    signal.addEventListener('abort', cancel, { once: true })
    function failed() {
      if (input.method === 'preview') {
        setStage({ mode: 'editing', proposal: input.proposal, error: 'Could not verify the preview. Review your proposal again.' })
      } else {
        const attempted = input.method === 'submit' ? input.proposal : recovery
        setStage(attempted ? { mode: 'uncertain', attempted } : { mode: 'unavailable' })
      }
    }
    const deadline = setTimeout(() => {
      if (attempt.signal.aborted) return
      cancel()
      signal.removeEventListener('abort', cancel)
      running.current = undefined
      setBusy(false)
      failed()
    }, 15_000)
    try {
      const endpoint = new URL(access.url, window.location.origin)
      endpoint.pathname += '/alternative'
      const response = await fetch(endpoint.pathname + endpoint.search, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: attempt.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Review-User': access.userId },
        body: JSON.stringify(input),
      })
      if (attempt.signal.aborted) return
      if ((response.status === 403 || response.status === 404) && input.method === 'read' && !recovery) {
        setStage({ mode: 'ordinary' })
        return
      }
      if ([401, 403, 404, 409].includes(response.status)) return invalidate()
      if (!response.ok) throw new Error('Response unavailable')
      const result = parseReviewAlternativeResponse(await response.json(), input, detail.sheet)
      if (attempt.signal.aborted) return
      if ('confirmation' in result) setStage({ mode: 'preview', ...result })
      else if (result.alternative) {
        const different = !!recovery && JSON.stringify(result.alternative) !== JSON.stringify(recovery)
        onSubmissionPending?.(different)
        setStage({ mode: 'submitted', proposal: result.alternative, different })
      } else if (recovery) {
        onSubmissionPending?.(false)
        setStage({ mode: 'editing', proposal: recovery, error: 'No alternative was found. Review your proposal again before submitting.' })
      } else setStage({ mode: 'invited' })
    } catch {
      if (!attempt.signal.aborted) failed()
    } finally {
      clearTimeout(deadline)
      signal.removeEventListener('abort', cancel)
      if (!attempt.signal.aborted) {
        running.current = undefined
        setBusy(false)
      }
    }
  }, [access, detail, invalidate, onSubmissionPending])

  return access && { access, stage, setStage, start, setStart, shape, setShape, busy, send }
}
type Alternative = NonNullable<ReturnType<typeof useAlternative>>

// Use the reader's connected sheet, never a publisher-supplied image. The
// selected marks are page-local on the normalized 1000-unit paper grid.
function referenceDrawing(model: ModelState | null | undefined, { sheet, revision }: ReviewDetail): Backdrop | undefined {
  const id = sheet.referenceSheetId
  if (!id || !model || model.revision !== revision) return
  const page = model.elements[id]
  if (page?.kind !== 'sheet' || page.deleted || page.id !== id) return
  try {
    const scene = buildSheetSceneFor(model, id, { projectName: '', includeMarkups: false })
    const { x, y } = scene.paper
    const extent = Math.max(x, y)
    const span = (size: number) => Math.round(500 * (1 + size / extent)) - Math.round(500 * (1 - size / extent))
    if (span(x) !== sheet.width || span(y) !== sheet.height || !scene.primitives.length) return
    return { label: `${page.number} · ${page.title} · Reference revision ${revision}`,
      href: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(sceneToSvg(scene)) }
  } catch {
    return
  }
}

export function SharedSheet({ alternative, model, detail, title }: Sheet & { alternative?: Alternative; model?: ModelState | null }) {
  const backdrop = useMemo(() => referenceDrawing(model, detail), [model, detail])
  if (!backdrop && (detail.sheet.referenceSheetId || (detail.comparison && model !== undefined))) {
    return <p role="status">The reference drawing could not be verified. Compare the changes in the model or reopen this review before sketching.</p>
  }
  return alternative ? <AlternativeSheet detail={detail} title={title} backdrop={backdrop} alternative={alternative} />
    : <Drawing detail={detail} title={title} backdrop={backdrop} />
}

function AlternativeSheet({ detail, title, backdrop, alternative }: Sheet & { alternative: Alternative }) {
  const { access, stage, setStage, start, setStart, shape, setShape, busy, send } = alternative
  const { detailKey, revision } = detail
  const { version } = access
  // Coming back from the model picks up where the person left off. With nothing
  // to keep, check again for an alternative saved since.
  const [resuming] = useState(busy || ['editing', 'preview', 'uncertain', 'submitted'].includes(stage.mode))
  useEffect(() => {
    if (!resuming) void send({ detailKey, revision, version, method: 'read' })
  }, [resuming, send, detailKey, revision, version])

  const draft = stage.mode === 'editing' ? stage.proposal : undefined
  function edit(proposal: ReviewProposal) {
    if (busy) return
    setStart(undefined)
    setStage({ mode: 'editing', proposal })
  }
  function preview(proposal: ReviewProposal) {
    try {
      void send({ detailKey, revision, version, method: 'preview', proposal: parseReviewProposal(proposal, detail.sheet) })
    } catch {
      setStage({ mode: 'editing', proposal, error: 'Use a short description on one line without identifiers and draw at least one mark.' })
    }
  }
  const sketch: Sketch | undefined = draft && !busy && draft.markups.length < 32 ? {
    shape, start, setStart, add: mark => edit({ ...draft, markups: [...draft.markups, mark] }),
  } : undefined
  const composing = stage.mode === 'editing' || stage.mode === 'preview' || stage.mode === 'submitted'
  return (
    <section className="space-y-3" aria-label="Shared sheet">
      {composing && <div className="border-t border-(--mutiny-border) pt-3">
        <h4 className="font-semibold">{stage.mode === 'submitted' ? 'Submitted alternative' : stage.mode === 'preview' ? 'Review your alternative' : 'Sketch an alternative'}</h4>
        <p>{stage.mode === 'submitted' ? `Submitted for ${access.firm}` : access.firm} · {detail.sheet.name} · Revision {revision}</p>
      </div>}
      {draft && <div className="space-y-2">
        <label className="block">Alternative summary
          <Textarea value={draft.summary} disabled={busy} maxLength={2000} rows={2}
            placeholder="Describe what you would change" onChange={e => setStage({ mode: 'editing', proposal: { ...draft, summary: e.target.value } })} />
        </label>
        <div className="flex flex-wrap gap-2">
          {(['line', 'rect'] as const).map(kind => (
            <Button key={kind} type="button" size="sm" disabled={busy} variant={shape === kind ? 'default' : 'outline'}
              aria-pressed={shape === kind} onClick={() => { setShape(kind); setStart(undefined) }}>
              {kind === 'line' ? 'Line' : 'Rectangle'}
            </Button>
          ))}
          <Button type="button" size="sm" variant="outline" disabled={busy || (!start && !draft.markups.length)}
            onClick={() => start ? setStart(undefined) : edit({ ...draft, markups: draft.markups.slice(0, -1) })}>
            {start ? 'Cancel point' : 'Undo last mark'}
          </Button>
        </div>
        <p>{draft.markups.length >= 32 ? 'You have reached the limit of 32 marks.' : 'Click two points or move with the arrow keys and press Enter for each point. Hold Shift for larger steps.'}</p>
      </div>}
      {stage.mode === 'submitted' && stage.different && <p role="alert">The saved alternative differs from your proposal. Your submission could not be confirmed.</p>}
      {(stage.mode === 'preview' || stage.mode === 'submitted') && <p>{stage.proposal.summary}</p>}
      <Drawing detail={detail} title={title} backdrop={backdrop} proposed={composing ? stage.proposal.markups : undefined} sketch={sketch} />
      {stage.mode === 'invited' && <Button type="button" onClick={() => edit({ summary: '', markups: [] })}>Propose an alternative</Button>}
      {stage.mode === 'editing' && <>
        {stage.error && <p role="alert">{stage.error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy || !stage.proposal.summary.trim() || !!start || !stage.proposal.markups.length}
            onClick={() => preview(stage.proposal)}>Review alternative</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setStage({ mode: 'invited' })}>Cancel</Button>
        </div>
      </>}
      {stage.mode === 'preview' && <>
        <p>Submit these marks and this summary for review on behalf of {access.firm}. This leaves the model unchanged.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => edit(stage.proposal)}>Edit alternative</Button>
          <Button type="button" disabled={busy} onClick={() => void send({
            detailKey, revision, version, method: 'submit', proposal: stage.proposal, confirmation: stage.confirmation,
          })}>Submit alternative</Button>
        </div>
      </>}
      {stage.mode === 'uncertain' && <>
        <p role="alert">Submission could not be confirmed. Check its status before trying again.</p>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void send({ detailKey, revision, version, method: 'read' }, stage.attempted)}>Check submission</Button>
      </>}
      {stage.mode === 'unavailable' && <p role="alert">Could not check for an alternative. Reopen the sheet to try again.</p>}
      {busy && <p role="status">Checking the response…</p>}
    </section>
  )
}
