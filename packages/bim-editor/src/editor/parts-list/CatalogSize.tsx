import { localShortcut } from '../escape-step'
import { useState } from 'react'
import { Link2, Minus, Plus, X } from 'lucide-react'
import { parseLengthText, resolveDim, type PartTypeDefinition as Definition } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { paramKey } from '../part-editor/draft'
import { axes, bindDimension, measure, type Axis } from './catalog-dimensions'
import { resizeCatalog } from './catalog-resize'

type Props = { def: Definition; index: number; open: (axis: Axis | null) => void }
const NONE = '__none__'
export function SizeButtons({ def, index, open }: Props) {
  return <div className="flex flex-wrap justify-center gap-1.5">
    {axes.map(axis => {
      const { mm, label, linked, radial, body } = measure(def,index,axis)
      if (radial && axis === (body.kind === 'cylinder' && body.axis !== 'z' ? 2 : 1)) return null
      return <Button type="button" variant="outline" size="sm" aria-label={'Edit '+label} key={axis} onClick={() => open(axis)}
        className="h-auto gap-1.5 px-2.5 py-1.5 text-xs shadow-sm hover:border-info-500 hover:text-info-600">
        {linked && <Link2 className="text-info-500" />}<span className="text-muted-foreground">{label}</span>
        <strong className="tabular-nums">{+mm.toFixed(2)} mm</strong>
      </Button>
    })}
  </div>
}

export function CatalogSize({ def, index, open, axis, step, update }: Props & {
  axis: Axis; step: number; update: (patch: Partial<Definition>) => void
}) {
  const { label, mm, linked } = measure(def,index,axis)
  const [mode,setMode] = useState(linked?.name ?? '')
  const [name,setName] = useState('')
  const [unit,setUnit] = useState<'in'|'mm'>('mm')
  const [value,setValue] = useState(String(mm))
  const [error,setError] = useState('')
  const factor = unit === 'mm' ? 1 : 25.4
  const inputMm = () => {
    const v = value.trim()
    return parseLengthText(unit === 'in' && /^[.\d /]+$/.test(v) ? v+'"' : v, 'metric')
  }
  const lengths = def.typeParams.filter(p => p.kind === 'length' && !p.formula && resolveDim(def,{}, { param: p.name }) > 0)
  const chosen = lengths.find(p => p.name === mode)
  const fixed = chosen && chosen !== linked
  const change = (n: number) => { setValue(String(+(n/factor).toFixed(5))); setError('') }
  const apply = () => {
    const next = +(inputMm() ?? NaN).toFixed(5)
    if (!(next > 0 && Number.isFinite(next))) return setError('Enter a length greater than zero.')
    let patch: Partial<Definition>
    if (mode === '+') {
      const key = paramKey(name)
      if (!key) return setError('Give the parameter a short name starting with a letter.')
      if ([...def.instanceParams,...def.typeParams].some(p => p.name === key)) return setError('That name is in use. Choose the existing parameter or try another name.')
      patch = { ...bindDimension(def,index,axis,key), typeParams: [...def.typeParams, { name:key, label:name.trim(), kind:'length', unit:'mm' }], typeValues:{ ...def.typeValues, [key]:next } }
    } else if (fixed) patch = bindDimension(def,index,axis,mode)
    else if (linked && !chosen) {
      const free = { ...def, ...bindDimension(def,index,axis,null) }
      patch = next === mm ? { geometry: free.geometry } : resizeCatalog(free,index,axis,1,next-mm)
    } else {
      if (next === mm) return open(null)
      patch = resizeCatalog(def,index,axis,1,next-mm)
      const actual = measure({ ...def, ...patch },index,axis).mm
      if (chosen && Math.abs(actual-next) > 0.001) return setError('Choose a supported size in Part, or unlink this dimension first.')
    }
    update(patch)
    open(null)
  }
  return <form aria-label={'Edit '+label+' dimension'} className="absolute top-1 right-1 z-30 grid grid-cols-1 max-h-full w-80 max-w-full gap-3 overflow-auto rounded-xl border bg-background p-4 text-xs shadow-xl"
    onSubmit={e => { e.preventDefault(); apply() }} onKeyDown={e => { if (e.key === 'Escape' && localShortcut(e)) { e.stopPropagation(); open(null) } }}>
    <div className="flex items-center justify-between"><strong className="text-sm">{label}</strong><Button type="button" size="icon-xs" variant="ghost" aria-label="Close dimension" onClick={() => open(null)}><X /></Button></div>
    <div className="flex min-w-0 items-center gap-1">
      <Button type="button" size="icon-sm" variant="outline" disabled={!!fixed} aria-label="Decrease size" onClick={() => change(Math.max(0.1,(inputMm() ?? mm)-step))}><Minus /></Button>
      <Input autoFocus className="h-9 w-0 flex-1 px-2 text-center text-sm tabular-nums" aria-label={label+' value'} inputMode="decimal" value={value} readOnly={!!fixed}
        onFocus={e => e.target.select()} onChange={e => { setValue(e.target.value); setError('') }} />
      <Button type="button" size="icon-sm" variant="outline" disabled={!!fixed} aria-label="Increase size" onClick={() => change((inputMm() ?? mm)+step)}><Plus /></Button>
      <Select value={unit} onValueChange={v => {
        const u = v as 'mm'|'in'
        setUnit(u)
        setValue(String(+((inputMm() ?? mm)/(u === 'mm' ? 1 : 25.4)).toFixed(5)))
      }}>
        <SelectTrigger size="sm" aria-label="Measurement units" className="h-9 w-18 shrink-0 text-sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="mm">mm</SelectItem>
          <SelectItem value="in">in</SelectItem>
        </SelectContent>
      </Select>
    </div>
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="flex items-center gap-1.5 font-medium"><Link2 className="size-4" />Link to parameter</span>
      <Select value={mode || NONE} onValueChange={v => {
        const nextMode = v === NONE ? '' : v
        const p = lengths.find(l => l.name === nextMode)
        setMode(nextMode)
        if (p) change(resolveDim(def,{}, { param:p.name }))
        else if (chosen) change(mm)
        setError('')
      }}>
        <SelectTrigger size="sm" aria-label="Link to parameter" className="h-9 w-full text-sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>Only this dimension</SelectItem>
          {lengths.map(p => <SelectItem value={p.name} key={p.name}>{p.label} · {+resolveDim(def,{}, { param:p.name }).toFixed(2)} mm</SelectItem>)}
          {def.typeParams.length < 80 && <SelectItem value="+">+ New parameter…</SelectItem>}
        </SelectContent>
      </Select>
    </label>
    {mode === '+' && <Input className="h-9 px-2 text-sm" aria-label="Parameter name" maxLength={80} placeholder="e.g. Inlet diameter" value={name} onChange={e => setName(e.target.value)} />}
    <span className="leading-relaxed text-muted-foreground">{fixed ? 'This dimension will follow '+chosen.label+'.' : chosen ? 'Changing '+chosen.label+' resizes every shape linked to it.' : mode === '+' ? 'Use this name on other shapes to resize them together.' : 'Drag a handle for a rough fit or enter an exact size.'}</span>
    {error && <span role="alert" className="text-destructive">{error}</span>}
    <Button type="submit" size="sm">{mode === '+' ? 'Create and link' : fixed ? 'Link dimension' : linked && !chosen ? 'Unlink and apply' : 'Apply'}</Button>
  </form>
}
