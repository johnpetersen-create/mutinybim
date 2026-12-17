import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { performanceCurveIssues, performanceCurveSchema, type PartSectionCurveRef, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Textarea } from '../../ui/textarea'
import { Entry, PickField } from './AssemblyFields'

const NONE = '__none__'
const methods = { table_lookup: 'Measured points', table_lookup_nd: 'Multi-axis table', library: 'Library reference', quadratic: 'Quadratic', cubic: 'Cubic', biquadratic: 'Biquadratic' }
type Method = keyof typeof methods
type Data = Pick<PartTypeDefinition, 'curves' | 'scheduleKey'>

function initialModes(src?: PartSectionCurveRef): Record<string, string> {
  if (!src || typeof src === 'string') return {}
  const out: Record<string, string> = {}
  if (src.kind === 'table_lookup') {
    if (src.interpolation) out.interpolation = src.interpolation
    if (src.extrapolation) out.extrapolation = src.extrapolation
  } else if (src.kind === 'table_lookup_nd') {
    src.axes.forEach((a, i) => {
      if (a.interpolation) out[i + 'interpolation'] = a.interpolation
      if (a.extrapolation) out[i + 'extrapolation'] = a.extrapolation
    })
  }
  return out
}

function readCurve(kind: Method, form: FormData, axes: number, modes: Record<string, string>): PartSectionCurveRef {
  const get = (key: string) => String(form.get(key) ?? '').trim() || undefined
  const numbers = (value?: string) => value ? value.split(/[\s,;]+/).map(Number) : []
  const range = (axis: string) => Object.fromEntries(['min','max'].flatMap(bound => {
    const k = bound + axis
    return get(k) ? [[k, Number(get(k))]] : []
  }))
  const interpolation = (prefix: string) => ({ interpolation: modes[prefix + 'interpolation'] || undefined, extrapolation: modes[prefix + 'extrapolation'] || undefined })
  if (kind === 'library') {
    const id = get('id')
    if (!id) throw new Error('Enter a curve reference.')
    return id
  }
  const base = { kind, dependentVar: get('output'), dependentUnit: get('unit'), ...range('Y') }
  const input = { independentVar: get('x'), independentUnit: get('xu'), ...range('X') }
  const coefficients = numbers(get('coefficients'))
  const units = [get('xu'), get('yu')]
  const curve = kind === 'table_lookup_nd' ? {
    ...base, values: numbers(get('values')), axes: Array.from({length: axes}, (_, i) => ({
      variable: get('axis' + i), unit: get('unit' + i), values: numbers(get('grid' + i)), ...interpolation(String(i)),
    })),
  } : kind === 'biquadratic' ? {
    ...base, coefficients, independentVars: [get('x'),get('y')], independentUnits: units.some(Boolean) ? units : undefined, ...range('X'), ...range('Out'),
  } : kind === 'table_lookup' ? {
    ...base, ...input, ...interpolation(''), points: get('points')?.split(/\n+/).map((row, i) => {
      const pair = numbers(row.trim())
      if (pair.length !== 2 || !pair.every(Number.isFinite)) throw new Error('Row ' + (i + 1) + ' needs one input and one result.')
      return {x: pair[0], y: pair[1]}
    }),
  } : { ...base, ...input, coefficients }
  const result = performanceCurveSchema.safeParse(curve)
  if (!result.success) {
    const problem = result.error.issues[0]
    throw new Error((problem?.path.join(' · ') ?? 'Curve') + ' — ' + problem?.message)
  }
  const issue = performanceCurveIssues(result.data)[0]
  if (issue) throw new Error(issue)
  return result.data
}

export function Performance({owner, change}: {owner: Data; change: (d: Data) => void}) {
  const [metric, setMetric] = useState<string | null>(null)
  const curves = owner.curves ?? {}
  const update = (next: Record<string, PartSectionCurveRef>) => {
    change({ curves: Object.keys(next).length ? next : undefined })
    setMetric(null)
  }
  return <>
    <Entry label="Operating schedule key" value={owner.scheduleKey} save={v => change({scheduleKey: v || undefined})}/>
    <p className="text-muted-foreground">Use measured data, a formula or a library curve to describe how the part performs under different loads.</p>
    {Object.entries(curves).map(([name, curve]) =>
      <div key={name} className="flex items-center rounded-md border p-1">
        <Button type="button" variant="ghost" className="h-auto min-w-0 flex-1 flex-col items-start justify-start whitespace-normal break-words p-1 text-left font-normal hover:underline" onClick={() => setMetric(name)}>
          {name}<span className="block text-muted-foreground">{typeof curve === 'string' ? curve : methods[curve.kind] + ' · ' + curve.dependentVar}</span>
        </Button>
        <Button type="button" variant="ghost" size="sm" aria-label={'Remove curve ' + name} onClick={() => { const next = {...curves}; delete next[name]; update(next) }}><X/></Button>
      </div>)}
    {metric === null ? <Button type="button" size="sm" variant="outline" onClick={() => setMetric('')}><Plus/>Add curve</Button>
      : <CurveForm key={metric} name={metric} existing={curves[metric]} cancel={() => setMetric(null)}
        save={(name, curve) => {
          if (name !== metric && name in curves) throw new Error('That name is already in use.')
          const next = { ...curves }
          if (metric) delete next[metric]
          update({ ...next, [name]: curve })
        }}/>}
  </>
}

function CurveForm({name, existing, cancel, save}: {
  name: string; existing?: PartSectionCurveRef; cancel: () => void; save: (name: string, curve: PartSectionCurveRef) => void
}) {
  const original = typeof existing === 'string' ? undefined : existing
  const [kind, setKind] = useState<Method>(original?.kind ?? (existing ? 'library' : 'table_lookup'))
  const [axes, setAxes] = useState(original?.kind === 'table_lookup_nd' ? original.axes.length : 2)
  const [modes, setModes] = useState<Record<string, string>>(() => initialModes(original))
  const [error, setError] = useState('')
  const c = original?.kind === kind ? original : undefined
  const table = c?.kind === 'table_lookup_nd' ? c : undefined
  const input = (label: string, key: string, val?: string | number, required = false, max = 64) =>
    <label className="block">{label}<Input name={key} required={required} defaultValue={val} maxLength={max}/></label>
  const range = (label: string, axis: string) => {
    const limits = Object.fromEntries(Object.entries(c ?? {}).filter((pair): pair is [string, number] => typeof pair[1] === 'number'))
    return <div className="grid grid-cols-2 gap-1">
      {input(label + ' min', 'min'+axis, limits['min'+axis])}
      {input(label + ' max', 'max'+axis, limits['max'+axis])}
    </div>
  }
  const mode = (prefix: string) => <div className="grid grid-cols-2 gap-1">
    {(['interpolation','extrapolation'] as const).map((key, i) => {
      const label = i ? 'Outside range' : 'Between points'
      const fieldKey = prefix + key
      return <label key={key} className="flex flex-col gap-1">{label}
        <Select name={fieldKey} value={modes[fieldKey] || NONE} onValueChange={v => setModes(prev => ({ ...prev, [fieldKey]: v === NONE ? '' : v }))}>
          <SelectTrigger size="sm" aria-label={label} className="h-8 w-full bg-background">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>Default</SelectItem>
            <SelectItem value="linear">Linear</SelectItem>
            {i ? <SelectItem value="clamp">Clamp</SelectItem> : <SelectItem value="cubic">Cubic</SelectItem>}
          </SelectContent>
        </Select>
      </label>
    })}
  </div>
  const variable = (axis: 'x' | 'y') => {
    const index = axis === 'x' ? 0 : 1
    const v = c?.kind === 'biquadratic' ? c.independentVars[index] : c && 'independentVar' in c ? c.independentVar : undefined
    const u = c?.kind === 'biquadratic' ? c.independentUnits?.[index] : c && 'independentUnit' in c ? c.independentUnit : undefined
    return <div className="grid grid-cols-2 gap-1">{input('Input ' + axis.toUpperCase(), axis, v, true)}{input('Unit',axis+'u',u,false,32)}</div>
  }
  return <form className="flex flex-col gap-2 rounded-md border p-2" onSubmit={e => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    try {
      const key = String(form.get('name') ?? '').trim()
      if (!key) throw new Error('Enter a name for this curve.')
      save(key, readCurve(kind, form, axes, modes))
    } catch (err) { setError(err instanceof Error ? err.message : 'Check your entries.') }
  }}>
    {input('Curve name', 'name', name, true)}
    <PickField label="Data source" options={Object.keys(methods) as Method[]} value={kind} names={methods} change={v => { setKind(v); setModes(initialModes(v === original?.kind ? original : undefined)); setError('') }}/>
    <div key={kind} className="flex flex-col gap-2">
      {kind === 'library' ? input('Library key','id',typeof existing === 'string' ? existing : '',true,120) : <>
        {kind !== 'table_lookup_nd' && variable('x')}
        {kind === 'biquadratic' && variable('y')}
        <div className="grid grid-cols-2 gap-1">{input('Output','output',c?.dependentVar,true)}{input('Unit','unit',c?.dependentUnit,false,32)}</div>
        {kind === 'table_lookup' ? <>
          <label className="block">Data points · input then output
            <Textarea name="points" required rows={4} placeholder={'0    400\n500  100'} defaultValue={c?.kind === 'table_lookup' ? c.points.map(p => p.x+'\t'+p.y).join('\n') : ''}/>
          </label>
          <p className="text-muted-foreground">Paste two columns from a spreadsheet, one pair per row.</p>
          {mode('')}
        </> : kind === 'table_lookup_nd' ? <>
          <PickField label="Number of axes" value={String(axes)} options={['1','2','3','4']} change={v => setAxes(Number(v))}/>
          {Array.from({length: axes}, (_, i) => {
            const a = table?.axes[i]
            return <div key={i} className="flex flex-col gap-1 border-t pt-2">
              <div className="grid grid-cols-2 gap-1">{input('Axis ' + (i+1),'axis'+i,a?.variable,true)}{input('Unit','unit'+i,a?.unit,false,32)}</div>
              {input('Coordinates · low to high', 'grid'+i, a?.values.join(' '), true, 8192)}
              {mode(String(i))}
            </div>
          })}
          <label>Output values · last axis changes fastest<Textarea required name="values" defaultValue={table?.values.join(' ')}/></label>
        </> : <>
          {input('Coefficients · separate with spaces', 'coefficients', c && 'coefficients' in c ? c.coefficients.join(' ') : '', true, 256)}
          <p className="text-muted-foreground">Enter in order of {kind === 'quadratic' ? '1, X, X²' : kind === 'cubic' ? '1, X, X², X³' : '1, X, X², Y, Y², XY'}.</p>
        </>}
        <details><summary className="cursor-pointer">Limits (optional)</summary>
          <div className="mt-1 flex flex-col gap-1">
            {kind !== 'table_lookup_nd' && range('X', 'X')}
            {range(kind === 'biquadratic' ? 'Y' : 'Output', 'Y')}
            {kind === 'biquadratic' && range('Output','Out')}
          </div>
        </details>
      </>}
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex gap-1"><Button type="submit" size="sm">Save curve</Button><Button type="button" variant="ghost" size="sm" onClick={cancel}>Cancel</Button></div>
  </form>
}
