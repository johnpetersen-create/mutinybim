import { useState } from 'react'
import { X } from 'lucide-react'
import { connectorValuesSchema, type ParamValue, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'

const NONE = '__none__'

export function PickField<T extends string>({ label, value, options, change, names }: {
  label: string; value: T; options: readonly T[]; change: (next: T) => void; names?: Partial<Record<T, string>>
}) {
  const encoded = value === '' ? NONE : value
  return <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">{label}
    <Select value={encoded} onValueChange={v => change((v === NONE ? '' : v) as T)}>
      <SelectTrigger size="sm" aria-label={label} className="h-8 w-full min-w-0 bg-background text-foreground">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map(o => <SelectItem key={o || NONE} value={o === '' ? NONE : o}>{names?.[o] ?? (o.replaceAll('_', ' ') || 'Automatic')}</SelectItem>)}
      </SelectContent>
    </Select>
  </label>
}

// Commit once when the user leaves a field, so Undo restores the previous
// measurement or name in one step. Never coerce an empty number to zero.
export function Entry({ label, value, save, max = 120, required, numeric }: {
  label: string; value?: string | number; save: (text: string) => void; max?: number; required?: boolean; numeric?: [number, number, 'integer'?]
}) {
  const [error, setError] = useState('')
  const original = String(value ?? '')
  return <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">{label}
    <Input key={original} className="text-foreground" aria-label={label} defaultValue={original} maxLength={max}
      inputMode={numeric ? 'decimal' : undefined} onKeyDown={e => {
        if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = original; setError('') }
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
      }} onBlur={e => {
        const text = e.target.value.trim()
        const n = Number(text)
        let message = required && !text ? 'Enter a value.' : ''
        if (numeric && text && (!Number.isFinite(n) || n < numeric[0] || n > numeric[1] || (numeric[2] && !Number.isInteger(n)))) {
          message = 'Use ' + (numeric[2] ? 'a whole number ' : 'a number ') + 'from ' + numeric[0] + ' to ' + numeric[1] + '.'
        }
        setError(message)
        if (!message && text !== original) save(text)
        e.target.value = original
      }} />
    {error && <span role="alert" className="text-destructive">{error}</span>}
  </label>
}

export function Point({ label, value, change }: { label: string; value: [number, number]; change: (p: [number, number]) => void }) {
  return <div className="grid grid-cols-2 gap-2">
    <Entry label={label + ' X'} value={value[0]} numeric={[-1000, 1000]} required save={x => change([Number(x), value[1]])}/>
    <Entry label={label + ' Y'} value={value[1]} numeric={[-1000, 1000]} required save={y => change([value[0], Number(y)])}/>
  </div>
}

export function namedId(name: string, items: readonly { id: string }[]) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'item'
  let id = base
  for (let i = 2; items.some(v => v.id === id); ++i) id = base + '_' + i
  return id
}

export function ValueList({ values = {}, change, connector, reserved }: {
  reserved?: string
  values?: Record<string, ParamValue>; change: (next?: Record<string, ParamValue>) => void; connector?: boolean
}) {
  const [key, setKey] = useState('')
  const [kind, setKind] = useState('Number')
  const [error, setError] = useState('')
  function apply(field: string, value?: ParamValue) {
    const next = { ...values }
    if (value === undefined) delete next[field]
    else next[field] = value
    if (connector) {
      const checked = connectorValuesSchema.safeParse(next)
      if (!checked.success) { setError(checked.error.issues[0]?.message ?? 'Check the parameter name.'); return }
    }
    setError('')
    setKey('')
    change(Object.keys(next).length ? next : undefined)
  }
  const name = key.trim()
  const entries = Object.entries(values).filter(([name]) => name !== reserved)
  return <details>
    <summary className="cursor-pointer py-1 font-medium">{connector ? 'Connection inputs' : 'Component properties'} · {entries.length}</summary>
    <div className="mt-2 flex flex-col gap-2">
      {entries.map(([field, val]) => <div key={field} className="flex items-end gap-1">
        <div className="min-w-0 flex-1 break-words">
          {typeof val === 'boolean'
            ? <PickField label={field} value={val ? 'Yes' : 'No'} options={['Yes','No']} change={v => apply(field, v === 'Yes')}/>
            : <Entry label={field} value={val} max={400} required={typeof val === 'number'}
                numeric={typeof val === 'number' ? [-Number.MAX_VALUE, Number.MAX_VALUE] : undefined}
                save={v => apply(field, typeof val === 'number' ? Number(v) : v)} />}
        </div>
        <Button type="button" size="sm" variant="ghost" aria-label={'Remove ' + field} onClick={() => apply(field)}><X /></Button>
      </div>)}
      <div className="grid grid-cols-2 items-end gap-1">
        <label>Property name<Input maxLength={64} value={key} placeholder={connector ? 'plumb.bowl_length' : 'Rated power'} onChange={e => setKey(e.target.value)}/></label>
        <PickField label="Value type" options={['Number', 'Text', 'Yes / No']} value={kind} change={v => setKind(v)} />
      </div>
      <Button type="button" size="sm" variant="outline" disabled={!name || name === reserved || name in values} onClick={() => apply(name, kind === 'Number' ? 0 : kind === 'Text' ? '' : false)}>Add property</Button>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  </details>
}

export function connectorInUse(def: PartTypeDefinition, id: string) {
  return !!(def.sections?.some(s => s.connectorIds?.includes(id))
    || def.schematic?.ports?.some(a => a.connectorId === id)
    || def.sectionLinks?.some(l => [l.from, l.to].some(e => e.kind === 'connector' && e.connectorId === id)))
}
