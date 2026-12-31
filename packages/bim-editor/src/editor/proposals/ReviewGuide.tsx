'use client'

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Check, Focus, Maximize2, Minus, Plus, X, Layers } from 'lucide-react'
import { useDrawingZoom } from '../views-sheets/drawing-zoom'
import { Button, NativeSelect } from '@permitzip/bim-ui'
import { guideStyles } from './review-guide-styles'

type Point = readonly [number, number]
type Trace = { label: string; paths: readonly (readonly Point[])[]; tone: 'blue' | 'amber' | 'green' }
export type GuideDrawing = {
  name: string
  alt: string
  paper: { x: number; y: number }
  /** Host-authorized native renders on the same paper coordinates. */
  image: string
  before?: string
  focus?: readonly [number, number, number, number]
  traces?: readonly Trace[]
  target?: { kind: 'sheet' | 'view'; id: string }
  /** Overrides the shared stop notes. Supply on every drawing in a stop
   * to step through the drawings individually with Next and Previous. */
  scope?: ReactNode
}
type Stop = {
  name: string
  title: string
  description: string
  consequence: string
  question: string
  drawings: readonly GuideDrawing[]
  scope?: ReactNode
  evidence?: ReactNode
}
/** Supplied in memory by the host only while its current grant is valid.
 * Never fetch another branch or accept a review from URL parameters. */
export type ReviewGuide = {
  id: string
  userId: string
  /** Base model ID, as in PublishedModelReview. */
  modelId: string
  branchId: string | null
  revision: number
  name: string
  base: string
  proposed: string
  stops: readonly Stop[]
  badge: string
  summaryLabel: string
  /** Both indices are zero-based. Omitting the drawing opens the first tab. */
  summary: (goTo: (index: number, view?: number) => void, active?: number) => ReactNode
}
const inks = { blue: '#0662cd', amber: '#c44a07', green: '#047962' }
export function ReviewDrawing({ drawing, base, proposed, locate, locateLabel = 'Open in model' }: {
  drawing: GuideDrawing; base: string; proposed: string; locate?: () => void; locateLabel?: string
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const { paper, focus, traces = [] } = drawing
  const camera = useDrawingZoom(viewport, sheet, paper, undefined, 'element')
  const { zoomToPaperBox } = camera
  const [mode, setMode] = useState<'Before' | 'Swipe' | 'After'>('After')
  const [split, setSplit] = useState(50)
  const [hidden, setHidden] = useState<number[]>([])
  const [failed, setFailed] = useState(false)
  function frame() {
    if (!focus) return
    const [x, y, w, h] = focus
    zoomToPaperBox({ min: { x, y }, max: { x: x + w, y: y + h } }, 0)
  }
  useLayoutEffect(() => {
    if (!focus) return
    const [x, y, w, h] = focus
    const locate = () => zoomToPaperBox({ min: { x, y }, max: { x: x + w, y: y + h } }, 0)
    locate()
    // A fitted sheet follows the viewport, but a close-up retains its
    // old pixel offset. Reframe on guide resize, not when Swipe opens.
    const guide = viewport.current?.closest('.rg-root')
    if (!guide || typeof ResizeObserver === 'undefined') return
    let width = guide.clientWidth, height = guide.clientHeight
    const resize = new ResizeObserver(() => {
      if (width === guide.clientWidth && height === guide.clientHeight) return
      width = guide.clientWidth
      height = guide.clientHeight
      locate()
    })
    resize.observe(guide)
    return () => resize.disconnect()
  }, [focus, zoomToPaperBox])
  // A close-up may put the midpoint of the paper entirely outside the viewport.
  // Keep the split on the visible drawing during the navigator's pan/zoom transforms.
  useLayoutEffect(() => {
    const canvas = viewport.current, page = sheet.current
    if (mode !== 'Swipe' || failed || !canvas || !page) return
    const position = () => {
      const frame = canvas.getBoundingClientRect(), drawing = page.getBoundingClientRect()
      if (drawing.width <= 0) return
      const left = Math.max(frame.left, drawing.left), right = Math.min(frame.right, drawing.right)
      const x = left - drawing.left + (right - left) * split / 100
      const value = x / drawing.width * 100 + '%'
      if (canvas.style.getPropertyValue('--rg-split') !== value) canvas.style.setProperty('--rg-split', value)
    }
    position()
    const movement = new MutationObserver(position)
    movement.observe(page, { attributes: true, attributeFilter: ['style'] })
    const size = new ResizeObserver(position)
    size.observe(canvas)
    size.observe(page)
    return () => { movement.disconnect(); size.disconnect() }
  }, [mode, split, failed])
  const label = mode === 'Before' ? base : mode === 'After' ? proposed : base + '  /  ' + proposed
  return <section className="rg-view" aria-label={drawing.name}>
    <div className="rg-tools">
      {drawing.before && <div className="rg-switch">{(['Before', 'Swipe', 'After'] as const).map(m =>
        <button type="button" key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{m}</button>)}</div>}
      <span className="rg-grow" />
      {focus && <button type="button" onClick={frame} aria-label="Focus"><Focus /><span>Focus</span></button>}
      <button type="button" aria-label="Zoom out" onClick={camera.zoomOut}><Minus /></button>
      <button type="button" aria-label="Zoom in" onClick={camera.zoomIn}><Plus /></button>
      <button type="button" onClick={camera.fit} aria-label="Fit"><Maximize2 /><span>Fit</span></button>
      {locate && <button type="button" onClick={locate}>{locateLabel}</button>}
    </div>
    {mode === 'Swipe' && <label className="rg-swipe">Before<input aria-label="Comparison position" type="range" min={0} max={100} value={split} onChange={e => setSplit(Number(e.target.value))}/>After</label>}
    <div className="rg-canvas" ref={viewport} tabIndex={0} aria-label="Drawing. Drag to pan or use the zoom controls.">
      {failed ? <p role="alert">Drawing unavailable. Reopen this review to check the revision.</p> :
        <div ref={sheet} className="rg-sheet" style={camera.paperStyle}>
          <img draggable={false} alt={drawing.alt} src={drawing.image} onError={() => setFailed(true)} hidden={mode === 'Before'} />
          {drawing.before && mode !== 'After' && <img draggable={false} alt={'Before · ' + drawing.name} src={drawing.before}
            style={{ background: 'white', clipPath: mode === 'Swipe' ? 'inset(0 calc(100% - var(--rg-split)) 0 0)' : undefined }} onError={() => setFailed(true)} />}
          {mode !== 'Before' && <svg aria-hidden="true" viewBox={'0 0 ' + paper.x + ' ' + paper.y}
            style={{ clipPath: mode === 'Swipe' ? 'inset(0 0 0 var(--rg-split))' : undefined }}>
            {traces.map((trace, i) => !hidden.includes(i) && trace.paths.map((path, j) =>
              <g key={i + '-' + j} fill="none" strokeLinecap="round" strokeLinejoin="round">
                {['white', inks[trace.tone]].map((stroke, index) => <polyline key={stroke} stroke={stroke} opacity={0.87}
                  strokeWidth={index ? 3 : 6} vectorEffect="non-scaling-stroke" points={path.map(p => p.join(',')).join(' ')} />)}
              </g>))}
          </svg>}
          {mode === 'Swipe' && <div className="rg-line" style={{ left: 'var(--rg-split)' }} />}
        </div>}
    </div>
    <div className="rg-key"><span>{label}</span>
      {mode !== 'Before' && traces.map((trace, i) => <button type="button" key={trace.label} aria-pressed={!hidden.includes(i)}
        onClick={() => setHidden(items => items.includes(i) ? items.filter(x => x !== i) : [...items, i])}>
        <i style={{ background: inks[trace.tone] }} />{trace.label}</button>)}
    </div>
  </section>
}

function stepsByDrawing(stop: Stop) {
  return stop.drawings.length > 0 && stop.drawings.every(drawing => !!drawing.scope)
}

export function ReviewGuideTab({ guide, onLocate, canLocate, initiallyOpen = false, locateLabel }: {
  guide: ReviewGuide; onLocate?: (target: NonNullable<GuideDrawing['target']>) => void
  canLocate?: (target: NonNullable<GuideDrawing['target']>) => boolean
  initiallyOpen?: boolean; locateLabel?: string
}) {
  const [open, setOpen] = useState(initiallyOpen)
  const root = useRef<HTMLElement>(null)
  const entry = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    if (!open && restoreFocus.current) {
      entry.current?.focus()
      restoreFocus.current = false
    }
  }, [open])
  const [index, setIndex] = useState(0)
  const [view, setView] = useState(0)
  const [visited, setVisited] = useState<number[]>([])
  const [summary, setSummary] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const { stops } = guide
  const stop = stops[index]
  const drawing = stop?.drawings[view]
  const drawingKey = drawing && JSON.stringify([guide.revision, index, view, drawing.name, !!drawing.before])
  // Reset disclosures and scroll only when the notes change. Shared notes
  // and the summary keep their place while switching between drawings.
  const scopeKey = summary || drawing?.scope == null ? undefined : drawingKey
  useLayoutEffect(() => { panel.current?.scrollTo(0, 0) }, [summary, index, open, scopeKey])
  // Keep one drawing mounted when the review fills a small screen. A
  // replaced navigation control must not send shortcuts back to the model.
  useLayoutEffect(() => {
    const node = root.current
    if (!open || !node) return
    const focus = () => {
      if (!node.contains(document.activeElement)) node.focus({ preventScroll: true })
    }
    focus()
    const small = window.matchMedia?.('(max-width: 740px), (max-height: 540px)')
    small?.addEventListener('change', focus)
    return () => small?.removeEventListener('change', focus)
  }, [open, index, view, summary, stop?.drawings.length, drawing?.before])
  const navigation = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    navigation.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [index, open, summary])
  useLayoutEffect(() => {
    if (summary) return
    root.current?.querySelector('.rg-tabs [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [index, view, open, summary])
  // Count the visible change even when its next destination is the summary.
  // A host may restore another drawing through the summary before first paint.
  useLayoutEffect(() => {
    if (!open || summary || !drawing) return
    const frame = requestAnimationFrame(() => {
      setVisited(old => old.includes(index) ? old : [...old, index])
    })
    return () => cancelAnimationFrame(frame)
  }, [open, summary, drawing, index])
  function select(i: number, requestedView = 0) {
    const next = stops[i]
    if (!next) return
    setIndex(i)
    setView(Number.isInteger(requestedView) ? Math.max(0, Math.min(requestedView, next.drawings.length - 1)) : 0)
    setSummary(false)
  }
  // The host can withdraw a stop or drawing while keeping the same guide ID.
  // Reset invalid selection before committing so a later refresh cannot restore it.
  if (!stop || !drawing) {
    if (stop?.drawings[0] || stops[0]?.drawings[0]) {
      if (!stop?.drawings[0]) setIndex(0)
      setView(0)
    }
    return null
  }
  // Alternate views of the same change stay together. A stop with distinct
  // notes for every drawing has a separate destination for each one.
  const sequential = stepsByDrawing(stop)
  const destination = (direction: -1 | 1) => {
    const adjacent = sequential && stop.drawings[view + direction]
    if (adjacent) return { name: adjacent.name, individual: true, go: () => setView(view + direction) }
    const neighbor = stops[index + direction]
    if (!neighbor) return
    const individual = stepsByDrawing(neighbor)
    const tab = individual && direction < 0 ? neighbor.drawings.length - 1 : 0
    return {
      name: individual ? neighbor.drawings[tab]?.name ?? neighbor.name : neighbor.name,
      individual,
      go: () => select(index + direction, tab),
    }
  }
  const previous = destination(-1)
  const next = destination(1)
  const stepDrawing = (next: number) => {
    // A newly disabled end button would otherwise move focus out of the review.
    if (next === 0 || next === stop.drawings.length - 1) {
      root.current?.querySelector<HTMLSelectElement>('.rg-picker select')?.focus()
    }
    setView(next)
  }
  function close() { restoreFocus.current = true; setOpen(false) }
  const target = drawing.target && (!canLocate || canLocate(drawing.target)) ? drawing.target : undefined
  const scope = drawing.scope ?? stop.scope
  if (!open) return <div className="rg-entry"><style>{guideStyles}</style>
    <Button ref={entry} size="sm" type="button" onClick={() => setOpen(true)}><Layers />{guide.name} · {guide.badge}</Button></div>
  return <section ref={root} tabIndex={-1} className="rg-root" aria-label={guide.name} onKeyDown={e => {
    e.stopPropagation()
    if (e.key === 'Escape') close()
    if (e.key !== 'Tab' || getComputedStyle(e.currentTarget).position !== 'fixed') return
    const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(
      'button, input, select, a[href], summary, [tabindex="0"]',
    )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length)
    const first = controls[0], last = controls[controls.length - 1]
    if (first && last && (e.shiftKey ? e.target === first || e.target === e.currentTarget : e.target === last)) {
      e.preventDefault()
      const next = e.shiftKey ? last : first
      next.focus()
    }
  }}>
    <style>{guideStyles}</style>
    <div className="rg-header">
      <strong>{guide.name}</strong>
      <span className="rg-grow">{guide.base} → {guide.proposed}</span>
      <button type="button" className="rg-badge" onClick={() => setSummary(!summary)} aria-expanded={summary}>{guide.badge}</button>
      <button type="button" onClick={close} aria-label="Close review"><X /></button>
    </div>
    <div className="rg-body">
      <nav ref={navigation} aria-label="Review stops" className="rg-stops">
        <small>Changes</small>
        {stops.map((s, i) => <button key={s.name} type="button" aria-current={i === index && !summary ? 'step' : undefined} onClick={() => select(i)}>
          <b>{visited.includes(i) && (summary || i !== index) ? <Check aria-label="Visited" /> : i + 1}</b>{s.name}</button>)}
        <button type="button" aria-current={summary ? 'page' : undefined} onClick={() => setSummary(true)}><Layers />{guide.summaryLabel}</button>
      </nav>
      <div className="rg-center">
        {stop.drawings.length > 6 ? (
          <div className="rg-picker">
            <Button variant="outline" size="sm" type="button" aria-label="Previous drawing" disabled={view === 0} onClick={() => stepDrawing(view - 1)}><ArrowLeft /></Button>
            <NativeSelect aria-label="Drawing" value={view} onChange={event => setView(Number(event.target.value))}>
              {stop.drawings.map((item, i) => <option key={i} value={i}>{i + 1} of {stop.drawings.length} · {item.name}</option>)}
            </NativeSelect>
            <Button variant="outline" size="sm" type="button" aria-label="Next drawing" disabled={view === stop.drawings.length - 1} onClick={() => stepDrawing(view + 1)}><ArrowRight /></Button>
          </div>
        ) : (
          <div className="rg-tabs">{stop.drawings.map((item, i) =>
            <Button key={item.name} variant="ghost" type="button" aria-pressed={i === view} onClick={() => setView(i)}>{item.name}</Button>)}</div>
        )}
        <ReviewDrawing key={drawingKey} drawing={drawing} base={guide.base} proposed={guide.proposed}
          locateLabel={locateLabel} locate={target && onLocate ? () => { setOpen(false); onLocate(target) } : undefined} />
      </div>
      <aside className="rg-aside">
        <div className="rg-scroll" ref={panel} aria-live="polite">
          {summary ? guide.summary(select, index) : <>
            <small>Change {index + 1} of {stops.length}</small>
            <h2>{stop.title}</h2>
            {scope && <div key={scopeKey} className="rg-scope">{scope}</div>}
            <p>{stop.description}</p>
            <h3>Why it matters</h3><p>{stop.consequence}</p>
            <div className="rg-question"><h3>Still to verify</h3>{stop.question}</div>
            {stop.evidence}
          </>}
        </div>
        <div className="rg-nav">
          {!summary && previous && <Button variant="outline" type="button" aria-label={previous.individual ? 'Previous · ' + previous.name : 'Previous change'} onClick={previous.go}><ArrowLeft /></Button>}
          <Button type="button" className="rg-next" onClick={summary ? () => setSummary(false) : next ? next.go : () => setSummary(true)}>
            {summary ? 'Back to change ' + (index + 1) : !next ? guide.summaryLabel : next.individual ?
              <span>Next · {next.name}</span> : 'Next · ' + next.name}<ArrowRight />
          </Button>
        </div>
      </aside>
    </div>
  </section>
}
