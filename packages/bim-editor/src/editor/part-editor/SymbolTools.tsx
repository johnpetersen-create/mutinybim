'use client'

import { useState, type PointerEvent } from 'react'
import { activeSymbolRegistry, allPlanes, canonicalJson, partSymbolLines, partSymbolSchema, resolveSymbol,
  type PartSymbol, type ResolvedSymbol, type Sketch } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { freshId } from './draft'
import type { ToolProps } from './AssetTools'
import { Levels } from './AssetLevels'

type Point = [number, number]
type Shape = { kind: 'Line' | 'Box' | 'Circle'; a: Point; b: Point }
type Source = 'Draw' | 'Sketch' | 'Library'
const NONE = '__none__'
const field = 'h-8 w-full min-w-0 bg-background text-xs'

export function symbolSketch(id: string, shapes: readonly Shape[]): Sketch {
  const sketch: Sketch = { id, name: 'Symbol strokes', plane: 'base', constraints: [], points: [], entities: [] }
  const at = ([u, v]: Point) => {
    const key = 'p' + sketch.points.length
    sketch.points.push({ id: key, u, v })
    sketch.constraints.push({ kind: 'fix', point: key, u, v })
    return key
  }
  for (const { kind, a, b } of shapes) {
    const eid = 's' + sketch.entities.length
    if (kind === 'Circle') sketch.entities.push({ id: eid, kind: 'circle', center: at(a), radius: Math.hypot(a[0] - b[0], a[1] - b[1]) })
    else if (kind === 'Line') sketch.entities.push({ id: eid, kind: 'line', a: at(a), b: at(b) })
    else sketch.entities.push({ id: eid, kind: 'polyline', closed: true, points: [at(a), at([a[0], b[1]]), at(b), at([b[0], a[1]])] })
  }
  return sketch
}

// Only reopen strokes this editor can round-trip exactly. Never overwrite
// an independent profile, a shared symbol sketch or a parameterized drawing.
function editableStrokes(model: ToolProps['model'], symbol?: PartSymbol): Shape[] | null {
  const id = symbol?.sketch
  if (!symbol || !id || symbol.symbolId || !/^symbolSketch[0-9]+$/.test(id) ||
    model.symbols.some(s => s.id !== symbol.id && s.sketch === id) ||
    model.profiles.some(p => p.sketch === id) ||
    model.features.some(f => f.kind === 'sweep' && f.path.sketch === id)) return null
  const sketch = model.sketches.find(s => s.id === id)
  if (!sketch || sketch.entities.length > 100) return null
  const shapes: Shape[] = []
  const point = (key: string): Point => {
    const p = sketch.points.find(v => v.id === key)
    return [p?.u ?? NaN, p?.v ?? NaN]
  }
  for (const e of sketch.entities) {
    if (e.kind === 'line') shapes.push({ kind: 'Line', a: point(e.a), b: point(e.b) })
    else if (e.kind === 'polyline' && e.points.length === 4) {
      const [corner, , opposite] = e.points
      if (corner === undefined || opposite === undefined) return null
      shapes.push({ kind: 'Box', a: point(corner), b: point(opposite) })
    }
    else if (e.kind === 'circle' && typeof e.radius === 'number') {
      const a = point(e.center)
      shapes.push({ kind: 'Circle', a, b: [a[0] + e.radius, a[1]] })
    } else return null
  }
  return canonicalJson(symbolSketch(id, shapes)) === canonicalJson(sketch) ? shapes : null
}

function stroke(shape: ResolvedSymbol, i: number) {
  const fill = 'fill' in shape && shape.fill ? shape.fill === 'solid' ? 'currentColor' : 'white' : 'none'
  const common = { stroke: 'currentColor', fill, strokeWidth: shape.pen === 'heavy' ? 3 : shape.pen === 'wide' ? 2 : shape.pen === 'medium' ? 1.5 : 1,
    vectorEffect: 'non-scaling-stroke' }
  switch (shape.kind) {
    case 'line': return <line key={i} {...common} x1={shape.from.x} y1={-shape.from.y} x2={shape.to.x} y2={-shape.to.y} />
    case 'circle': return <circle key={i} {...common} cx={shape.center.x} cy={-shape.center.y} r={shape.radius} />
    case 'rect': return <rect key={i} {...common} x={shape.center.x - shape.size.x / 2} y={-shape.center.y - shape.size.y / 2} width={shape.size.x} height={shape.size.y} />
    case 'polyline': {
      const points = shape.points.map(p => p.x + ',' + -p.y).join(' ')
      return shape.closed ? <polygon key={i} {...common} points={points} /> : <polyline key={i} {...common} points={points} />
    }
    case 'arc': {
      const steps = Math.max(2, Math.min(80, Math.ceil(Math.abs(shape.sweepDeg) / 10)))
      const points = Array.from({ length: steps + 1 }, (_, n) => {
        const a = (shape.startDeg + n * shape.sweepDeg / steps) * Math.PI / 180
        return [shape.center.x + shape.radius * Math.cos(a), -shape.center.y - shape.radius * Math.sin(a)].join(',')
      })
      return <polyline key={i} {...common} points={points.join(' ')} />
    }
    case 'text': return <text key={i} x={shape.at.x} y={-shape.at.y} textAnchor={shape.anchor ?? 'middle'} fontSize={shape.heightMm}
      fill="currentColor" dominantBaseline="middle">{shape.text}</text>
  }
}

function bounds(items: ResolvedSymbol[]) {
  let size = 0
  const add = ({ x, y }: { x: number; y: number }, w = 0, h = 0) => {
    size = Math.max(size, Math.abs(x) + w, (Math.abs(y) + h) * 1.8)
  }
  for (const item of items) {
    switch (item.kind) {
      case 'rect': add(item.center, item.size.x / 2, item.size.y / 2); break
      case 'polyline': item.points.forEach(p => add(p)); break
      case 'arc': case 'circle': add(item.center, item.radius, item.radius); break
      case 'line': add(item.from); add(item.to); break
      case 'text': add(item.at, item.heightMm * item.text.length / 2, item.heightMm); break
    }
  }
  return size > 0 ? size * 2.2 : 100
}

export function SymbolTools(props: ToolProps) {
  const { model, index, change, def } = props
  const [id, setId] = useState(index === undefined ? null : model.symbols[index]?.id)
  const initial = model.symbols.find(s => s.id === id)
  return <div className="flex min-w-0 flex-col gap-3 text-xs">
    <h3 className="text-sm font-medium">Drawing symbols</h3>
    {!!model.symbols.length && <div className="flex max-h-32 flex-col gap-1 overflow-y-auto">
      {model.symbols.map(s => <Button key={s.id} variant={initial === s ? 'secondary' : 'outline'} type="button" size="sm"
        className="justify-start" onClick={() => setId(s.id)}><span className="truncate">{s.name}</span>
        <span className="ml-auto text-xs text-muted-foreground">{s.view}</span></Button>)}
      <Button type="button" size="sm" variant="ghost" onClick={() => setId(null)}>+ New symbol</Button>
    </div>}
    <SymbolForm key={initial?.id ?? 'new'} {...props} initial={initial} save={next => {
      change(next)
      if (next.model && 'symbols' in next.model && !initial) setId(next.model.symbols.at(-1)?.id)
    }} />
    {initial && <Button type="button" size="sm" variant="outline" onClick={() => {
      const symbols = model.symbols.filter(s => s.id !== initial.id)
      const planDisplay = model.planDisplay === 'symbol' && !symbols.some(s => s.view === 'plan') && !def.symbol.length ? 'model' : model.planDisplay
      const sketches = editableStrokes(model, initial) ? model.sketches.filter(s => s.id !== initial.sketch) : model.sketches
      change({ ...def, model: { ...model, sketches, symbols, planDisplay } })
      setId(null)
    }}>Remove symbol</Button>}
  </div>
}

function SymbolForm({ def, model, initial, save }: ToolProps & { initial?: PartSymbol; save: ToolProps['change'] }) {
  const [original] = useState(() => editableStrokes(model, initial))
  const [source, setSource] = useState<Source>(initial?.symbolId ? 'Library' : initial?.sketch && !original ? 'Sketch' : 'Draw')
  const [name, setName] = useState(initial?.name ?? '')
  const [view, setView] = useState<PartSymbol['view']>(initial?.view ?? 'plan')
  const [levels, setLevels] = useState<PartSymbol['detailLevels']>(initial?.detailLevels ?? ['coarse'])
  const [display, setDisplay] = useState(model.planDisplay === 'model' && !initial ? 'both' : model.planDisplay)
  const [paper, setPaper] = useState(initial?.units === 'paper')
  const [minimum, setMinimum] = useState(initial?.minPaperMm ?? 0)
  const [pen, setPen] = useState(initial?.pen ?? 'medium')
  const [fill, setFill] = useState(initial?.filled ? 'Solid' : initial?.mask ? 'Mask' : 'Outline')
  const [text, setText] = useState(initial?.texts?.[0]?.text ?? '')
  const [height, setHeight] = useState(initial?.texts?.[0]?.heightMm ?? 1.8)
  const [query, setQuery] = useState('')
  const registry = activeSymbolRegistry()
  const matches = registry.rows.filter(row => (row.label + ' ' + row.id).toLowerCase().includes(query.trim().toLowerCase()))
  const [symbolId, setSymbolId] = useState(initial?.symbolId ?? registry.rows[0]?.id ?? '')
  const sketches = model.sketches.filter(sk => allPlanes(model).some(p => p.id === sk.plane && p.axis === 'z'))
  const [sketchId, setSketchId] = useState(initial?.sketch ?? sketches[0]?.id)
  const [kind, setKind] = useState<Shape['kind']>('Line')
  const [extent, setExtent] = useState(600)
  const [shapes, setShapes] = useState<Shape[]>(original ?? [])
  const [drawing, setDrawing] = useState<Shape | null>(null)
  const [error, setError] = useState('')
  const drawable = source === 'Draw'
  const span = (extent || 600) / (paper ? 100 : 1)
  const r = span / 5
  const visible = drawing && valid(drawing) ? [...shapes, drawing] : shapes
  const drawn = drawable && visible.length > 0 ? symbolSketch(original && initial?.sketch ? initial.sketch : freshId('symbolSketch', model.sketches.map(s => s.id)), visible) : null
  const label = text.trim()
  const texts = [...(initial?.texts ?? [])]
  if (label) texts[0] = { at: [0, 0], ...texts[0], text: label, heightMm: height }
  else texts.shift()
  const symbol: PartSymbol = {
    id: initial?.id ?? freshId('symbol', model.symbols.map(s => s.id)),
    name: name.trim() || (source === 'Library' ? registry.byId.get(symbolId)?.label : label) || 'Drawing symbol',
    view, detailLevels: levels, units: paper ? 'paper' : 'model', pen,
    ...(!paper && minimum ? { minPaperMm: minimum } : {}),
    ...(fill === 'Solid' ? { filled: true } : fill === 'Mask' ? { mask: true } : {}),
    ...(texts.length ? { texts } : {}),
    ...(source === 'Library' ? { symbolId, sketch: initial?.symbolId ? initial.sketch : undefined } : {}),
    ...(source === 'Sketch' ? { sketch: sketchId } : {}),
    ...(drawn ? { sketch: drawn.id } : {}),
  }
  const retained = original && (drawn || symbol.sketch !== initial?.sketch) ? model.sketches.filter(s => s.id !== initial?.sketch) : model.sketches
  const withSketch = drawn ? [...retained, drawn] : retained
  const preview = { ...def, model: { ...model, sketches: withSketch, symbols: [symbol] } }
  let items: ResolvedSymbol[] = []
  let problem = ''
  try {
    const [level] = levels
    const lines = (level && partSymbolLines(preview, {}, view, level)) ?? []
    items = resolveSymbol({ ...def, symbol: lines })
  } catch (e) { problem = e instanceof Error ? e.message : 'Unable to resolve symbol dimensions.' }
  const width = drawable ? span : bounds(items)
  function valid(shape: Shape) {
    return shape.kind === 'Box' ? shape.a[0] !== shape.b[0] && shape.a[1] !== shape.b[1]
      : shape.a[0] !== shape.b[0] || shape.a[1] !== shape.b[1]
  }
  function point(e: PointerEvent<SVGSVGElement>): Point {
    const rect = e.currentTarget.getBoundingClientRect()
    const grid = (v: number) => +(Math.round(v * 40) * width / 40).toFixed(4)
    return [grid(Math.max(-0.5, Math.min(0.5, (e.clientX - rect.left) / rect.width - 0.5))),
      grid(Math.max(-0.275, Math.min(0.275, (rect.top + rect.height / 2 - e.clientY) / rect.width)))]
  }
  const apply = () => {
    if (source === 'Library' && !registry.byId.has(symbolId)) return setError('Choose an available library symbol.')
    if (!items.length) return setError('Draw a symbol, choose a sketch or add a label.')
    if (withSketch.length > 200) return setError('This part already has 200 sketches.')
    if (!initial && model.symbols.length >= 100) return setError('This part already has 100 symbols.')
    const checked = partSymbolSchema.safeParse(symbol)
    if (!checked.success) return setError(checked.error.issues[0]?.message ?? 'Check symbol settings.')
    const symbols = initial ? model.symbols.map(s => s.id === initial.id ? checked.data : s) : [...model.symbols, checked.data]
    const planDisplay = display === 'symbol' && !symbols.some(s => s.view === 'plan') && !def.symbol.length ? 'model' : display
    setError('')
    save({ ...def, model: { ...model, sketches: withSketch, symbols, planDisplay } })
  }
  return <div className="flex flex-col gap-2.5" data-testid="pe-symbol-tools">
    <div className="flex gap-1">{(['Draw', 'Sketch', 'Library'] as const).map(v => <Button key={v} type="button" size="sm" className="flex-1"
      variant={source === v ? 'default' : 'outline'} aria-pressed={source === v} onClick={() => { setSource(v); setError('') }}>{v}</Button>)}</div>
    {source === 'Library' && <>
      <Input className="h-8" placeholder="Search symbols…" aria-label="Search symbols" value={query} onChange={e => {
        const term = e.target.value
        setQuery(term)
        setSymbolId(registry.rows.find(row => (row.label + ' ' + row.id).toLowerCase().includes(term.trim().toLowerCase()))?.id ?? '')
      }} />
      <Select value={symbolId || NONE} onValueChange={v => setSymbolId(v === NONE ? '' : v)}>
        <SelectTrigger size="sm" aria-label="Library symbol" className={field}>
          <SelectValue placeholder="Choose symbol" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {!matches.some(r => r.id === symbolId) && <SelectItem value={symbolId || NONE} disabled>{registry.byId.get(symbolId)?.label ?? 'Choose symbol'}</SelectItem>}
            {matches.map(row => <SelectItem key={row.id} value={row.id}>{row.label}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
      {!matches.length && <p className="text-muted-foreground">{registry.rows.length ? 'No matching symbols.' : 'No symbols in the active packs. Draw one or use a sketch.'}</p>}
    </>}
    {source === 'Sketch' && <label className="flex flex-col gap-1">Plan sketch
      <Select value={sketchId || NONE} onValueChange={v => setSketchId(v === NONE ? '' : v)}>
        <SelectTrigger size="sm" aria-label="Plan sketch" className={field}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {!sketches.length && <SelectItem value={NONE}>No horizontal sketches</SelectItem>}
            {sketches.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
    </label>}
    {drawable && <div className="flex gap-1">
      {(['Line', 'Box', 'Circle'] as const).map(k => <Button type="button" size="xs" key={k} aria-pressed={kind === k}
        variant={kind === k ? 'secondary' : 'outline'} onClick={() => setKind(k)}>{k}</Button>)}
      <Button className="ml-auto" variant="ghost" type="button" size="xs" disabled={!shapes.length} onClick={() => setShapes(shapes.slice(0, -1))}>Undo line</Button>
    </div>}
    <svg data-testid="pe-symbol-preview" aria-label="Symbol preview" className={'w-full rounded border bg-white text-black ' + (drawable ? 'cursor-crosshair touch-none' : '')}
      viewBox={[-width / 2, -width * 0.275, width, width * 0.55].join(' ')}
      onPointerDown={e => {
        if (!drawable || e.button || shapes.length >= 100) return
        e.currentTarget.setPointerCapture?.(e.pointerId)
        setDrawing({ a: point(e), b: point(e), kind })
      }}
      onPointerMove={e => { if (drawing) setDrawing({ ...drawing, b: point(e) }) }}
      onPointerUp={e => {
        if (!drawing) return
        const shape = { ...drawing, b: point(e) }
        setDrawing(null)
        if (valid(shape)) setShapes([...shapes, shape])
      }}
      onPointerCancel={() => setDrawing(null)}>
      {drawable && <path d={'M ' + -width / 2 + ' 0 h ' + width + ' M 0 ' + -width / 2 + ' v ' + width} vectorEffect="non-scaling-stroke" stroke="#d1d5db" strokeDasharray="4 3" />}
      {items.map(stroke)}
    </svg>
    {drawable && <>
      <p className="text-muted-foreground">Drag to draw or start from a preset.</p>
      <div className="flex flex-wrap gap-1">
        <Button type="button" size="xs" variant="outline" onClick={() => setShapes([{ kind: 'Box', a: [-r,-r], b: [r,r] },
          { kind: 'Line', a: [-r,-r], b: [r,r] }, { kind: 'Line', a: [-r,r], b: [r,-r] }])}>Box with X</Button>
        <Button type="button" size="xs" variant="outline" onClick={() => setShapes([{ kind: 'Circle', a: [0,0], b: [r,0] },
          { kind: 'Line', a: [-r,0], b: [r,0] }, { kind: 'Line', a: [0,r], b: [0,-r] }])}>Crosshair</Button>
        <Button type="button" size="xs" variant="ghost" disabled={!shapes.length} onClick={() => setShapes([])}>Clear</Button>
      </div>
      <label className="flex items-center justify-between gap-1">Canvas width (mm)<Input className="h-7 w-24" type="number" min={0.01}
        value={extent ? span : ''} onChange={e => setExtent(Math.max(0, Number(e.target.value)) * (paper ? 100 : 1))} /></label>
    </>}
    <label className="block">Symbol name<Input className="h-8" maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
    <div className="grid grid-cols-[1fr_5rem] gap-2">
      <label>Label<Input className="h-8" maxLength={40} value={text} onChange={e => setText(e.target.value)} /></label>
      <label>Height (mm)<Input className="h-8" type="number" disabled={!text.trim()} value={height || ''} step="any" min={0.01} onChange={e => setHeight(Number(e.target.value))} /></label>
    </div>
    <div className="grid grid-cols-2 gap-2">
      <label className="flex flex-col gap-1">View
        <Select value={view} onValueChange={v => setView(v as PartSymbol['view'])}>
          <SelectTrigger size="sm" aria-label="View" className={field}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="plan">Plan</SelectItem>
              <SelectItem value="below">Ceiling</SelectItem>
              {initial && !['plan', 'below'].includes(initial.view) && <SelectItem value={initial.view}>{initial.view}</SelectItem>}
            </SelectGroup>
          </SelectContent>
        </Select>
      </label>
      <label className="flex flex-col gap-1">Plans show
        <Select value={display} onValueChange={v => setDisplay(v as typeof display)}>
          <SelectTrigger size="sm" aria-label="Plans show" className={field}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="both">Both</SelectItem>
              <SelectItem value="model">Model</SelectItem>
              <SelectItem value="symbol">Symbol</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </label>
    </div>
    <Levels value={levels} set={setLevels} />
    <details><summary className="cursor-pointer font-medium">Scale and style</summary>
      <div className="mt-2 flex flex-col gap-2">
        <label className="flex items-center gap-2"><Checkbox checked={paper} onCheckedChange={v => {
          const next = v === true
          const factor = next ? 0.01 : 100
          const scale = (p: Point): Point => [p[0] * factor, p[1] * factor]
          setShapes(shapes.map(s => ({ ...s, a: scale(s.a), b: scale(s.b) })))
          setPaper(next)
        }} />Paper size</label>
        {!paper && <label className="flex flex-col gap-1">Minimum print width (mm)<Input type="number" value={minimum || ''} max={100} min={0} step="any" onChange={e => setMinimum(Number(e.target.value))} /></label>}
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">Pen
            <Select value={pen} onValueChange={v => setPen(v as typeof pen)}>
              <SelectTrigger size="sm" aria-label="Pen" className={field}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {['thin', 'medium', 'wide', 'heavy'].map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                </SelectGroup>
              </SelectContent>
            </Select>
          </label>
          <label className="flex flex-col gap-1">Fill
            <Select value={fill} onValueChange={setFill}>
              <SelectTrigger size="sm" aria-label="Fill" className={field}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {['Outline', 'Mask', 'Solid'].map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                </SelectGroup>
              </SelectContent>
            </Select>
          </label>
        </div>
      </div>
    </details>
    {!!(problem || error) && <p className="text-destructive" role="alert">{problem || error}</p>}
    <Button type="button" size="sm" disabled={!!problem} className="w-full" onClick={apply}>{initial ? 'Update symbol' : 'Add symbol'}</Button>
  </div>
}
