import { useState } from 'react'
import { Link2, Minus, Plus, X } from 'lucide-react'
import { parseLengthText, resolveDim, type PartTypeDefinition as Definition } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { paramKey } from '../part-editor/draft'
import { axes, bindDimension, measure, type Axis } from './catalog-dimensions'
import { resizeCatalog } from './catalog-resize'

type Props = { def: Definition; index: number; open: (axis: Axis | null) => void }
const field = 'rounded-md border bg-background px-2 h-9 text-sm text-foreground min-w-0'
export function SizeButtons({ def, index, open }: Props) {
  return <div className="flex flex-wrap justify-center gap-1.5">
    {axes.map(axis => {
      const { mm, label, linked, radial, body } = measure(def,index,axis)
      if (radial && axis === (body.kind === 'cylinder' && body.axis !== 'z' ? 2 : 1)) return null
      return <button type="button" aria-label={'Edit '+label} key={axis} onClick={() => open(axis)}
        className="flex cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2.5 py-1.5 text-xs shadow-sm hover:border-blue-500 hover:text-blue-500">
        {linked && <Link2 className="size-3.5 text-blue-500" />}<span className="text-muted-foreground">{label}</span>
        <strong className="tabular-nums">{+mm.toFixed(2)} mm</strong>
      </button>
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
    onSubmit={e => { e.preventDefault(); apply() }} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); open(null) } }}>
    <div className="flex items-center justify-between"><strong className="text-sm">{label}</strong><Button type="button" size="icon-xs" variant="ghost" aria-label="Close dimension" onClick={() => open(null)}><X /></Button></div>
    <div className="flex min-w-0 items-center gap-1">
      <Button type="button" size="icon-sm" variant="outline" disabled={!!fixed} aria-label="Decrease size" onClick={() => change(Math.max(0.1,(inputMm() ?? mm)-step))}><Minus /></Button>
      <input autoFocus className={field+' w-0 flex-1 text-center tabular-nums'} aria-label={label+' value'} inputMode="decimal" value={value} readOnly={!!fixed}
        onFocus={e => e.target.select()} onChange={e => { setValue(e.target.value); setError('') }} />
      <Button type="button" size="icon-sm" variant="outline" disabled={!!fixed} aria-label="Increase size" onClick={() => change((inputMm() ?? mm)+step)}><Plus /></Button>
      <select className={field+' w-18 shrink-0'} aria-label="Measurement units" value={unit} onChange={e => {
        const u = e.target.value as 'mm'|'in'
        setUnit(u)
        setValue(String(+((inputMm() ?? mm)/(u === 'mm' ? 1 : 25.4)).toFixed(5)))
      }}><option>mm</option><option>in</option></select>
    </div>
    <label className="min-w-0 space-y-1.5">
      <span className="flex items-center gap-1.5 font-medium"><Link2 className="size-4" />Link to parameter</span>
      <select className={field+' w-full'} value={mode} onChange={e => {
        const p = lengths.find(l => l.name === e.target.value)
        setMode(e.target.value)
        if (p) change(resolveDim(def,{}, { param:p.name }))
        else if (chosen) change(mm)
        setError('')
      }}>
        <option value="">Only this dimension</option>
        {lengths.map(p => <option value={p.name} key={p.name}>{p.label} · {+resolveDim(def,{}, { param:p.name }).toFixed(2)} mm</option>)}
        {def.typeParams.length < 80 && <option value="+">+ New parameter…</option>}
      </select>
    </label>
    {mode === '+' && <input className={field} aria-label="Parameter name" maxLength={80} placeholder="e.g. Inlet diameter" value={name} onChange={e => setName(e.target.value)} />}
    <span className="leading-relaxed text-muted-foreground">{fixed ? 'This dimension will follow '+chosen.label+'.' : chosen ? 'Changing '+chosen.label+' resizes every shape linked to it.' : mode === '+' ? 'Use this name on other shapes to resize them together.' : 'Drag a handle for a rough fit or enter an exact size.'}</span>
    {error && <span role="alert" className="text-destructive">{error}</span>}
    <Button type="submit" size="sm">{mode === '+' ? 'Create and link' : fixed ? 'Link dimension' : linked && !chosen ? 'Unlink and apply' : 'Apply'}</Button>
  </form>
}
