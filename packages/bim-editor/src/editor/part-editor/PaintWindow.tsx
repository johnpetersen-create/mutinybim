'use client'

import {
  laidWhole,
  drawingCommand,
  elementsOfKind,
  finishPainting,
  ownTypeName,
  paintingCost,
  paintPictures,
  paintRoom,
  partFinish,
  partFinishes,
  strokeMark,
  type ClearanceFace,
  type Command,
  type ModelState,
  type PaintingCost,
  type PaintMark,
  type Vec2,
} from '@permitzip/bim-kernel'
import { bareLook, drawPainting, drawWithPictures } from '@permitzip/bim-viewer-3d/paint'
import { Brush, Eraser, PaintBucket, Redo2, Trash2, Type, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { initPartGeometry } from '../../contracts/bim/part-geometry'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../ui/alert-dialog'
import { Button } from '../../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Slider } from '../../ui/slider'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'
import type { ModelSession } from '../model-session'
import type { ModelStore } from '../model-store'
import { useInspectorModel } from '../state/use-inspector-model'
import { finishLabel, finishPieces, finishSides, PAINT_SIDES, sheetFor } from './paint-sheet'

const COLORS: ReadonlyArray<{ readonly color: string; readonly label: string }> = [
  { color: '#1b1f24', label: 'Black' },
  { color: '#ffffff', label: 'White' },
  { color: '#8a929b', label: 'Gray' },
  { color: '#d92626', label: 'Red' },
  { color: '#f07f13', label: 'Orange' },
  { color: '#f2c511', label: 'Yellow' },
  { color: '#2f9e44', label: 'Green' },
  { color: '#12a5b8', label: 'Teal' },
  { color: '#1f62d0', label: 'Blue' },
  { color: '#7b3fc4', label: 'Purple' },
  { color: '#e0569b', label: 'Pink' },
  { color: '#7a4a24', label: 'Brown' },
]

const ARROWS: Readonly<Record<string, readonly [number, number] | undefined>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

type Tool = 'brush' | 'eraser' | 'words'
const TOOLS = [
  { tool: 'brush', label: 'Brush', Icon: Brush },
  { tool: 'eraser', label: 'Eraser', Icon: Eraser },
  { tool: 'words', label: 'Words', Icon: Type },
] as const

/** Everything done since the window opened, in order. An undo takes back the last. */
type Step = ({ readonly kind: 'mark'; readonly mark: PaintMark } | { readonly kind: 'clear' }) & {
  /** What everything on the sheet costs once this is done, so the next step need not count it again. */
  readonly spent: PaintingCost
}
const NOTHING: PaintingCost = { marks: 0, coords: 0, drawn: 0, filled: 0, pictures: 0 }
/** A hand that rests beside the pen may land this long after it lifts, ms. */
const PALM_MS = 3000

/** What is on the sheet after these steps: whether it was wiped first, and the marks since. */
function after(steps: readonly Step[]): { readonly fresh: boolean; readonly marks: readonly PaintMark[] } {
  const wiped = steps.map((s) => s.kind).lastIndexOf('clear')
  return { fresh: wiped >= 0, marks: steps.slice(wiped + 1).flatMap((s) => (s.kind === 'mark' ? [s.mark] : [])) }
}

export interface PaintWindowProps {
  /** The part to draw on, and which of its finishes to begin with. */
  readonly partId: string
  readonly finish?: string | null
  readonly model: ModelState
  /** The model as it is when a drawing is saved. */
  readonly now: () => ModelState | null
  /** Sends one edit and answers once the model has it: null, or why it was refused. */
  readonly save: (command: Command, label: string) => Promise<string | null>
  /** Reads a picture file a painting names. */
  readonly readPicture?: ((fileId: string, signal: AbortSignal) => Promise<Uint8Array>) | undefined
  readonly onClose: () => void
}

/** A sheet to draw on, for one finish of one part. It knows nothing of the panel or the walk that opened it. */
export function PaintWindow({ partId, finish: first, model, now, save, readPicture, onClose }: PaintWindowProps): ReactNode {
  const ids = useId()
  // What the window was opened on. A drawing stays with it, whatever others do to the part meanwhile.
  const [{ typeId, mark, values }] = useState(() => {
    const part = model.elements[partId]
    return part?.kind === 'part' ? { typeId: part.typeId as string, mark: part.mark, values: part.values } : { typeId: '', mark: '', values: undefined }
  })
  const type = model.elements[typeId]
  const live = type?.kind === 'part_type' ? type.definition : null
  // The part as it was last seen, so a drawing stays open when someone deletes what it is on.
  const [seen, setSeen] = useState(live)
  if (live && live !== seen) setSeen(live)
  const definition = live ?? seen

  const [ready, setReady] = useState(false)
  useEffect(() => {
    let open = true
    const done = () => { if (open) setReady(true) }
    initPartGeometry().then(done, done)
    return () => { open = false }
  }, [])

  const finishes = useMemo(() => (definition ? partFinishes(definition) : []), [definition])
  const [finish, setFinish] = useState<string | null>(first !== undefined && finishes.includes(first) ? first : (finishes[0] ?? null))
  const sides = useMemo(() => (definition && ready ? finishSides(finishPieces(definition, values ?? {}, finish)) : []), [definition, finish, ready, values])
  const had = definition ? finishPainting(model.elements, definition, finish) : null
  const material = definition ? partFinish(model.elements, definition, finish) : null
  const repeats = had !== null && !laidWhole(material?.textures?.fit)
  const [picked, setPicked] = useState<readonly ClearanceFace[] | null>(null)
  const faces = picked ?? material?.textures?.faces ?? (had ? PAINT_SIDES.map((s) => s.side) : sides[0] ? [sides[0].side] : [])
  const shown = sides.find((s) => faces.includes(s.side))?.shape

  const [steps, setSteps] = useState<readonly Step[]>([])
  const [undone, setUndone] = useState<readonly Step[]>([])
  const { fresh, marks } = useMemo(() => after(steps), [steps])
  const dirty = steps.length > 0
  const bare = definition ? bareLook(definition.category) : undefined
  // The sheet and what was on it stay put once something is drawn.
  const next = { sheet: had ? { width: had.width, height: had.height } : sheetFor(shown), had, ground: material?.color ?? bare?.color }
  const [held, setHeld] = useState<typeof next | null>(null)
  if (dirty && !held) setHeld(next)
  if (!dirty && held) setHeld(null)
  const { sheet, had: under, ground } = held ?? next
  const { width, height } = sheet

  const [tool, setTool] = useState<Tool>('brush')
  const [color, setColor] = useState('#d92626')
  const [size, setSize] = useState(4)
  const [words, setWords] = useState('')
  const [everyone, setEveryone] = useState(true)
  const [typeName, setTypeName] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [slow, setSlow] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [said, setSaid] = useState('')
  const copies = useMemo(() => elementsOfKind(model.elements, 'part').reduce((n, part) => n + (part.typeId === typeId ? 1 : 0), 0), [model.elements, typeId])
  const ownName = useMemo(() => typeName ?? ownTypeName(model.elements, typeId, mark), [mark, model.elements, typeId, typeName])
  /** The brush across, in pixels of the sheet. */
  const across = Math.max(1, Math.round((Math.max(width, height) * size) / 200))

  // ---- the sheet: what was there, then this window's marks over it ----
  const ink = useRef<HTMLCanvasElement | null>(null)
  const base = useRef<HTMLCanvasElement | null>(null)
  const redraw = useCallback(() => {
    const ctx = ink.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, width, height)
    if (!fresh && base.current) ctx.drawImage(base.current, 0, 0)
    drawPainting(ctx, { width, height, marks: [...marks] })
  }, [fresh, height, marks, width])
  const latest = useRef(redraw)
  latest.current = redraw
  /** Steps whose marks are on the sheet already, drawn as the hand moved. */
  const onSheet = useRef<readonly Step[] | null>(null)

  useEffect(() => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    base.current = canvas
    const stop = new AbortController()
    const ctx = canvas.getContext('2d')
    if (ctx && under) {
      drawPainting(ctx, under)
      if (readPicture && paintPictures({ color: under }).length > 0) {
        const whole = document.createElement('canvas')
        whole.width = width
        whole.height = height
        const over = whole.getContext('2d')
        if (over) {
          drawWithPictures(over, under, async ({ picture }) => {
            const bytes = await readPicture(picture.fileId, stop.signal).catch(() => null)
            return bytes && !stop.signal.aborted ? createImageBitmap(new Blob([new Uint8Array(bytes)])).catch(() => null) : null
          }).then(() => {
            if (stop.signal.aborted) return
            base.current = whole
            latest.current()
          }, (err: unknown) => console.error("[paint-window] a painting's pictures couldn't be drawn", err))
        }
      }
    }
    onSheet.current = null
    latest.current()
    return () => stop.abort()
  }, [height, readPicture, under, width])

  useEffect(() => {
    if (onSheet.current === steps) return
    onSheet.current = steps
    redraw()
  }, [redraw, steps])

  /** Shades the part of the sheet that lands on nothing. */
  const shade = useCallback((canvas: HTMLCanvasElement | null) => {
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    ctx.clearRect(0, 0, width, height)
    if (!shown || repeats) return
    ctx.fillStyle = getComputedStyle(canvas).color
    ctx.fillRect(0, 0, width, height)
    ctx.globalCompositeOperation = 'destination-out'
    ctx.beginPath()
    const { outline } = shown
    for (let i = 0; i + 5 < outline.length; i += 6) {
      ctx.moveTo((outline[i] ?? 0) * width, (outline[i + 1] ?? 0) * height)
      ctx.lineTo((outline[i + 2] ?? 0) * width, (outline[i + 3] ?? 0) * height)
      ctx.lineTo((outline[i + 4] ?? 0) * width, (outline[i + 5] ?? 0) * height)
      ctx.closePath()
    }
    ctx.fill()
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.globalCompositeOperation = 'source-over'
  }, [height, repeats, shown, width])

  // ---- steps ----
  const before = useMemo(() => (under ? paintingCost(under) : NOTHING), [under])
  /** `drawn`: the mark is on the sheet already. */
  const add = (made: PaintMark, drawn: boolean) => {
    const { fits, spent } = paintRoom({ width, height }, steps.at(-1)?.spent ?? before, [made])
    if (!fits) {
      setProblem('This drawing is full, so that last mark was left out. Start over to make room.')
      redraw()
      return
    }
    const all: readonly Step[] = [...steps, { kind: 'mark', mark: made, spent }]
    if (drawn) onSheet.current = all
    setProblem(null)
    setSteps(all)
    setUndone([])
  }
  const wipe = () => {
    setProblem(null)
    setSteps([...steps, { kind: 'clear', spent: NOTHING }])
    setUndone([])
  }
  const undo = () => {
    const last = steps.at(-1)
    if (!last) return
    setSteps(steps.slice(0, -1))
    setUndone([...undone, last])
  }
  const redo = () => {
    const last = undone.at(-1)
    if (!last) return
    setSteps([...steps, last])
    setUndone(undone.slice(0, -1))
  }

  // ---- drawing a line: with a pointer, or with the arrow keys and the space bar ----
  const line = useRef<{ readonly by: number | 'keys'; readonly points: Vec2[] } | null>(null)
  const penAt = useRef(-Infinity)
  const [spot, setSpot] = useState<Vec2 | null>(null)
  const erase = tool === 'eraser'
  const extend = (points: readonly Vec2[]) => {
    const on = line.current
    const ctx = ink.current?.getContext('2d')
    if (!on || points.length === 0) return
    const from = on.points.at(-1)
    on.points.push(...points)
    // Only the new piece: a long line costs no more to go on with than a short one.
    if (ctx) drawPainting(ctx, { width, height, marks: [{ kind: 'path', points: (from ? [from, ...points] : points).flatMap(({ x, y }) => [x, y]), stroke: color, strokeWidth: across, ...(erase ? { erase: true as const } : {}) }] })
  }
  const finishLine = () => {
    const on = line.current
    line.current = null
    const made = on && strokeMark(on.points, { color, width: across, erase })
    if (made) add(made, true)
  }
  const at = (e: { readonly clientX: number; readonly clientY: number }, box: DOMRect): Vec2 => ({ x: ((e.clientX - box.left) / box.width) * width, y: ((e.clientY - box.top) / box.height) * height })
  const where = ({ x, y }: Vec2) => `${Math.round((x / width) * 100)}% across, ${Math.round((y / height) * 100)}% down`
  const writeAt = ({ x, y }: Vec2) => {
    const text = words.trim().slice(0, 80)
    if (!text) return setProblem('Type the words first, then choose where they go.')
    setSaid(`Words put ${where({ x, y })}`)
    add({ kind: 'text', text, x: Math.round(x), y: Math.round(y), height: Math.max(8, across * 4), bold: true, fill: color }, false)
  }
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    if (saving || line.current || (e.pointerType === 'mouse' && e.button !== 0)) return
    // A palm rests on the glass while a pen draws.
    if (e.pointerType === 'pen') penAt.current = e.timeStamp
    else if (e.pointerType === 'touch' && e.timeStamp - penAt.current < PALM_MS) return
    e.preventDefault()
    e.currentTarget.focus()
    const p = at(e, e.currentTarget.getBoundingClientRect())
    setSpot(null)
    if (tool === 'words') return writeAt(p)
    e.currentTarget.setPointerCapture?.(e.pointerId)
    line.current = { by: e.pointerId, points: [] }
    extend([p])
  }
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'pen') penAt.current = e.timeStamp
    if (line.current?.by !== e.pointerId) return
    const box = e.currentTarget.getBoundingClientRect()
    const between = e.nativeEvent.getCoalescedEvents?.() ?? []
    extend((between.length > 0 ? between : [e]).map((each) => at(each, box)))
  }
  const up = (e: PointerEvent<HTMLCanvasElement>) => {
    if (line.current?.by === e.pointerId) finishLine()
  }
  const keys = (e: KeyboardEvent<HTMLCanvasElement>) => {
    if (saving || e.ctrlKey || e.metaKey || e.altKey) return
    const step = Math.max(width, height) * (e.shiftKey ? 0.1 : 0.02)
    const by = ARROWS[e.key]
    const from = spot ?? { x: width / 2, y: height / 2 }
    if (by) {
      e.preventDefault()
      const to = { x: Math.min(width, Math.max(0, from.x + by[0] * step)), y: Math.min(height, Math.max(0, from.y + by[1] * step)) }
      setSpot(to)
      setSaid(where(to))
      if (line.current?.by === 'keys') extend([to])
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault()
      if (e.repeat) return
      setSpot(from)
      if (tool === 'words') {
        writeAt(from)
      } else if (line.current?.by === 'keys') {
        finishLine()
        setSaid(`Line ended ${where(from)}`)
      } else if (!line.current) {
        line.current = { by: 'keys', points: [] }
        extend([from])
        setSaid(`Line started ${where(from)}`)
      }
    }
  }

  // ---- saving ----
  // Leaving a slow save closes this window. Its answer must never close a later drawing.
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null)
  useLayoutEffect(() => () => {
    if (pending.current !== null) clearTimeout(pending.current)
    pending.current = null
  }, [])
  const store = async () => {
    const elements = now()?.elements
    if (!elements) return setProblem("The model isn't open any more. Your drawing is still here.")
    const drawing = { finish, sheet, marks, fresh, ...(bare ? { bare } : {}), ...(repeats ? {} : { faces }) }
    // A peer may remove or retype this copy. Keep the chosen scope so the kernel checks the original part.
    const made = drawingCommand(elements, typeId, drawing, everyone ? 'all' : { partId, typeName: ownName })
    if ('problem' in made) return setProblem(`Not saved. ${made.problem}`)
    setProblem(null)
    setSaving(true)
    const late = setTimeout(() => setSlow(true), 8000)
    pending.current = late
    const refused = await save(made.command, `Draw on ${mark || (definition?.typeName ?? 'part')}`).catch((err: unknown) => (err instanceof Error ? err.message : String(err)))
    if (pending.current !== late) return
    clearTimeout(late)
    pending.current = null
    setSlow(false)
    setSaving(false)
    if (refused === null) onClose()
    else setProblem(`Not saved. ${refused} Your drawing is still here.`)
  }
  const leave = () => {
    // Wait to hear how the save went, unless the model is slow to say.
    if (saving && !slow) return
    if (dirty || saving) setLeaving(true)
    else onClose()
  }
  const hotkeys = (e: KeyboardEvent) => {
    // Nothing typed here is for the model behind the window.
    e.stopPropagation()
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || e.target instanceof HTMLInputElement) return
    e.preventDefault()
    if (saving || line.current) return
    if (e.shiftKey) redo()
    else undo()
  }

  if (!definition) return null
  const changed = dirty || (picked !== null && had !== null && !repeats)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) leave() }}>
      <DialogContent className="grid max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-5xl gap-3 overflow-auto sm:max-w-5xl" data-testid="paint-window" onKeyDown={hotkeys}>
        <DialogHeader>
          <DialogTitle>Draw on {mark || definition.typeName}</DialogTitle>
          <DialogDescription>Draw with a mouse, a pen or a finger. On the keyboard, move with the arrow keys and press Space to start and end a line.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
          <div className="flex min-h-48 items-center justify-center rounded-md border border-border bg-muted p-2">
            <div className="relative max-w-full" style={{ aspectRatio: `${width} / ${height}`, width: `min(100%, calc(60dvh * ${width / height}))` }}>
              <div className="absolute inset-0" style={{ backgroundColor: ground }} />
              <canvas
                ref={ink}
                width={width}
                height={height}
                tabIndex={0}
                role="application"
                aria-label={`Sheet to draw on, ${finishLabel(finish, material?.name)}`}
                aria-describedby={`${ids}-said`}
                data-testid="paint-sheet"
                className="absolute inset-0 size-full touch-none cursor-crosshair outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                onKeyDown={keys}
                onBlur={() => { if (line.current?.by === 'keys') finishLine() }}
              />
              <canvas ref={shade} width={width} height={height} aria-hidden="true" className="pointer-events-none absolute inset-0 size-full text-muted opacity-80" />
              {spot ? <span aria-hidden="true" className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-foreground bg-background" style={{ left: `${(spot.x / width) * 100}%`, top: `${(spot.y / height) * 100}%` }} /> : null}
            </div>
            <p id={`${ids}-said`} role="status" className="sr-only">{said}</p>
          </div>
          <div className="flex flex-col gap-3">
            {finishes.length > 1 ? (
              <Field className="gap-1.5">
                <FieldLabel id={`${ids}-finish`}>Draw on</FieldLabel>
                <ToggleGroup type="single" size="sm" variant="outline" className="flex-wrap justify-start" aria-labelledby={`${ids}-finish`} disabled={dirty || saving} value={String(finishes.indexOf(finish))}
                  onValueChange={(v) => {
                    const to = finishes[Number(v)]
                    if (v === '' || to === undefined || to === finish) return
                    setFinish(to)
                    setPicked(null)
                    // A redo can clear the entire painting. It belongs to the previous finish.
                    setUndone([])
                    setSpot(null)
                    setSaid('')
                    setProblem(null)
                  }}>
                  {finishes.map((f, i) => <ToggleGroupItem key={f ?? ''} value={String(i)}>{finishLabel(f, partFinish(model.elements, definition, f)?.name)}</ToggleGroupItem>)}
                </ToggleGroup>
                {dirty ? <FieldDescription>Save or undo this drawing to draw on another.</FieldDescription> : null}
              </Field>
            ) : null}
            {repeats ? <FieldDescription>This painting repeats over the whole surface, and so will what you draw.</FieldDescription> : (
              <Field className="gap-1.5">
                <FieldLabel id={`${ids}-sides`}>Sides that show it</FieldLabel>
                <ToggleGroup type="multiple" size="sm" variant="outline" className="flex-wrap justify-start" aria-labelledby={`${ids}-sides`} disabled={saving} value={[...faces]}
                  onValueChange={(v) => { const to = PAINT_SIDES.flatMap(({ side }) => (v.includes(side) ? [side] : [])); if (to.length > 0) setPicked(to) }}>
                  {PAINT_SIDES.map(({ side, label }) => <ToggleGroupItem key={side} value={side}>{label}</ToggleGroupItem>)}
                </ToggleGroup>
              </Field>
            )}
            {!had && material?.pattern ? <FieldDescription>A drawing takes the place of this finish&rsquo;s {material.pattern.replaceAll('_', ' ')} pattern.</FieldDescription> : null}
            <Field className="gap-1.5">
              <FieldLabel id={`${ids}-tool`}>Tool</FieldLabel>
              <ToggleGroup type="single" size="sm" variant="outline" className="justify-start" aria-labelledby={`${ids}-tool`} value={tool} onValueChange={(v) => { const to = TOOLS.find((t) => t.tool === v); if (to) setTool(to.tool) }}>
                {TOOLS.map(({ tool: each, label, Icon }) => <ToggleGroupItem key={each} value={each} data-testid={`paint-tool-${each}`}><Icon aria-hidden="true" className="size-4" />{label}</ToggleGroupItem>)}
              </ToggleGroup>
            </Field>
            {tool === 'words' ? (
              <Field className="gap-1.5">
                <FieldLabel htmlFor={`${ids}-words`}>Words</FieldLabel>
                <Input id={`${ids}-words`} value={words} maxLength={80} onChange={(e) => setWords(e.target.value)} />
                <FieldDescription>Click the sheet where they go.</FieldDescription>
              </Field>
            ) : null}
            <Field className="gap-1.5">
              <FieldLabel id={`${ids}-color`}>Color</FieldLabel>
              <ToggleGroup type="single" className="grid grid-cols-6 justify-start gap-1" aria-labelledby={`${ids}-color`} value={color} onValueChange={(v) => { if (v) setColor(v) }}>
                {COLORS.map((c) => (
                  <ToggleGroupItem key={c.color} value={c.color} aria-label={c.label} title={c.label} className="size-8 p-1">
                    <span aria-hidden="true" className="size-full rounded-sm border border-border" style={{ backgroundColor: c.color }} />
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <Input type="color" aria-label="Another color" value={color} onChange={(e) => setColor(e.target.value)} className="h-8 p-1" />
            </Field>
            <Field className="gap-1.5">
              <FieldLabel>Size: {size}</FieldLabel>
              <Slider aria-label="Brush and letter size" min={1} max={40} step={1} value={[size]} onValueChange={([v]) => { if (v !== undefined) setSize(v) }} />
            </Field>
            <div className="flex flex-wrap gap-1.5">
              <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => add({ kind: 'rect', x: 0, y: 0, width, height, fill: color }, false)}><PaintBucket aria-hidden="true" />Fill</Button>
              <Button type="button" size="sm" variant="outline" disabled={!dirty || saving} onClick={undo}><Undo2 aria-hidden="true" />Undo</Button>
              <Button type="button" size="sm" variant="outline" disabled={undone.length === 0 || saving} onClick={redo}><Redo2 aria-hidden="true" />Redo</Button>
              <Button type="button" size="sm" variant="outline" disabled={saving || (marks.length === 0 && (fresh || !under))} onClick={wipe}><Trash2 aria-hidden="true" />Start over</Button>
            </div>
          </div>
        </div>
        {copies > 1 || !everyone ? (
          <Field className="gap-1.5">
            <FieldLabel id={`${ids}-for`}>Save to</FieldLabel>
            <ToggleGroup type="single" size="sm" variant="outline" className="justify-start" aria-labelledby={`${ids}-for`} disabled={saving} value={everyone ? 'all' : 'one'} onValueChange={(v) => { if (v) setEveryone(v === 'all') }}>
              {copies > 1 ? <ToggleGroupItem value="all">All {copies} copies</ToggleGroupItem> : null}
              <ToggleGroupItem value="one">Only this one</ToggleGroupItem>
            </ToggleGroup>
            {everyone ? null : (
              <>
                <FieldLabel htmlFor={`${ids}-name`}>Name of its own type</FieldLabel>
                <Input id={`${ids}-name`} value={ownName} maxLength={120} disabled={saving} onChange={(e) => setTypeName(e.target.value)} />
              </>
            )}
          </Field>
        ) : null}
        {problem ? <Alert variant="destructive"><AlertTitle>Take a look</AlertTitle><AlertDescription>{problem}</AlertDescription></Alert> : null}
        {slow ? <Alert><AlertDescription>Still waiting for the model. Your drawing stays here until it is saved.</AlertDescription></Alert> : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving && !slow} onClick={leave}>Cancel</Button>
          <Button type="button" disabled={saving || !changed} data-testid="paint-save" onClick={() => void store()}>{saving ? 'Saving…' : 'Save drawing'}</Button>
        </DialogFooter>
      </DialogContent>
      <AlertDialog open={leaving} onOpenChange={setLeaving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{saving ? 'Close while saving?' : 'Throw this drawing away?'}</AlertDialogTitle>
            <AlertDialogDescription>{saving
              ? 'The model may still save this drawing after you close. If the save fails, you will lose the drawing.'
              : 'It hasn’t been saved, so it can’t be brought back.'}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{saving ? 'Keep waiting' : 'Keep drawing'}</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>{saving ? 'Close anyway' : 'Throw away'}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  )
}

/** The window over an open model: it reads the model as it changes and saves through the session. */
export function PaintOnPart({ partId, viewStore, session, onClose }: { readonly partId: string; readonly viewStore: ModelStore; readonly session: ModelSession; readonly onClose: () => void }): ReactNode {
  const model = useInspectorModel(viewStore)
  const save = useCallback((command: Command, label: string) => session.submitAndHear(command, label), [session])
  return model ? <PaintWindow partId={partId} model={model} now={() => viewStore.getSnapshot().model} save={save} readPicture={session.readPicture} onClose={onClose} /> : null
}
