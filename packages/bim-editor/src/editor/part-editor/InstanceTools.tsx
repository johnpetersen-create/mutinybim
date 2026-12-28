'use client'

import { useId, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, GripVertical, Pencil, Plus, Trash2, X } from 'lucide-react'
import {
  allMaterials, checkParamValue, formatParam, formulaNames, PARAM_UNITS, paramDefSchema, paramValue, parseFormula,
  knownHostingMode, PART_HOSTING_MODES, partTypeIssues, type ParamDef, type PartTypeDefinition, type ParamValue,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Textarea } from '../../ui/textarea'
import { MM_PER_IN, paramKey } from './draft'

interface Props {
  definition: PartTypeDefinition
  change: (next: PartTypeDefinition) => void
  unit?: 'in' | 'mm'
  canEdit?: boolean
}

const NONE = '__none__'
const kinds = { length: 'Length', angle: 'Angle', number: 'Number', text: 'Text', boolean: 'Yes / no', choice: 'Choice', material: 'Material' }
const hosts = { free: 'Free placement', wall_face: 'Wall face', ceiling: 'Ceiling', floor: 'Floor', suspended: 'Suspended', ceiling_space: 'Above the ceiling' }
const numeric = (kind: ParamDef['kind']) => kind === 'number' || kind === 'length' || kind === 'angle'
const rounded = (n: number) => +n.toFixed(6)

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="flex min-w-0 flex-col gap-1"><span className="block font-medium">{label}</span>{children}</label>
}

function summary(p: ParamDef, unit: Props['unit']) {
  if (p.formula) return '= ' + p.formula
  if (p.default === undefined) return p.required ? 'Required' : 'Optional'
  if (p.kind === 'length' && typeof p.default === 'number') return rounded(p.default / (unit === 'in' ? MM_PER_IN : 1)) + ' ' + unit
  return formatParam(p, p.default)
}

export function InstanceTools({ definition, change, canEdit = true, unit = 'in' }: Props) {
  const [editing, setEditing] = useState<string | null>(null)
  const fields = definition.instanceParams
  const selected = fields.find(p => p.name === editing)
  const close = () => setEditing(null)
  return <fieldset disabled={!canEdit} className="min-w-0 text-xs">
    <div className="flex min-w-0 flex-col gap-4">
    <div className="flex flex-col gap-2 border-t pt-3">
      <div className="flex items-center justify-between gap-1">
        <h3 className="text-sm font-semibold">Instance parameters</h3>
        {editing === null && <Button size="xs" variant="outline" type="button" disabled={fields.length >= 80}
          aria-label="Add instance parameter" onClick={() => setEditing('+')}><Plus data-icon="inline-start" />Add</Button>}
      </div>
      <p className="text-muted-foreground">Each placement can have its own values. Set the starting values here.</p>
      {(editing === '+' || selected) && <InstanceField key={JSON.stringify([selected, unit])} definition={definition} unit={unit} canEdit={canEdit}
        change={next => { change(next); close() }} original={selected} close={close} />}
      {editing !== '+' && !selected && fields.map(p => <Button type="button" variant="outline" key={p.name}
        className="h-auto min-h-10 w-full justify-start gap-2 px-2 py-1.5 text-left text-xs"
        aria-label={'Edit ' + p.label} onClick={() => setEditing(p.name)}>
        <span className="min-w-0 flex-1"><span className="block truncate">{p.label}</span>
          <span className="block truncate text-muted-foreground">{kinds[p.kind]} · {summary(p, unit)}</span></span>
        <Pencil data-icon="inline-end" className="text-muted-foreground" />
      </Button>)}
    </div>
    <div className="flex flex-col gap-2 border-t pt-3">
      <h3 className="text-sm font-semibold">Part details</h3>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Type mark"><Input key={definition.typeMark} defaultValue={definition.typeMark} placeholder="e.g. SD-1" maxLength={48}
          onBlur={e => {
            const typeMark = e.target.value.trim() || undefined
            if (typeMark !== definition.typeMark) change({ ...definition, typeMark })
          }} /></Field>
        <Field label="Mounting">
          <Select value={definition.hosting ?? NONE} disabled={!canEdit}
            onValueChange={v => change({ ...definition, hosting: (v === NONE ? undefined : v) as PartTypeDefinition['hosting'] })}>
            <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Mounting">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={NONE}>Default</SelectItem>
                {definition.hosting && !knownHostingMode(definition.hosting) &&
                  <SelectItem value={definition.hosting}>{`${definition.hosting} (from a newer version)`}</SelectItem>}
                {PART_HOSTING_MODES.map(mode => <SelectItem key={mode} value={mode}>{hosts[mode]}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </div>
      <Field label="Description"><Textarea key={definition.description} maxLength={400} defaultValue={definition.description} rows={2}
        onBlur={e => {
          const description = e.target.value.trim() || undefined
          if (definition.description !== description) change({ ...definition, description })
        }} /></Field>
    </div>
    <Tags definition={definition} change={change} canEdit={canEdit} />
    </div>
  </fieldset>
}

const tagDrag = 'application/x-mutiny-tag-index'
function Tags({ definition, change, canEdit }: Props) {
  const { tagFields } = definition
  const options = new Map([['mark', 'Instance mark'], ['type_mark', 'Type mark'], ['type_name', 'Type name']])
  for (const p of [...definition.typeParams, ...definition.instanceParams]) if (!options.has(p.name)) options.set(p.name, p.label)
  const apply = (next: string[]) => { if (canEdit) change({ ...definition, tagFields: next }) }
  const move = (from: number, to: number) => {
    if (!Number.isInteger(from) || from === to || !tagFields[from] || !tagFields[to]) return
    const order = tagFields.slice()
    const [moved] = order.splice(from, 1)
    if (moved === undefined) return
    order.splice(to, 0, moved)
    apply(order)
  }
  return <div className="flex flex-col gap-2 border-t pt-3">
    <div className="flex items-center justify-between">
      <h3 className="text-sm font-semibold">Drawing tag</h3><span className="text-muted-foreground">{tagFields.length} / 8</span>
    </div>
    {tagFields.map((field, i) => {
      const name = options.get(field) ?? field
      return <div key={i} draggable={canEdit} className="flex min-w-0 cursor-grab items-center gap-1 rounded-md border pl-2 hover:bg-muted"
        onDragStart={e => { e.dataTransfer.setData(tagDrag, String(i)); e.dataTransfer.effectAllowed = 'move' }}
        onDragOver={e => { if (canEdit && e.dataTransfer.types.includes(tagDrag)) e.preventDefault() }}
        onDrop={e => {
          const data = e.dataTransfer.getData(tagDrag)
          if (!data) return
          e.preventDefault()
          move(Number(data), i)
        }}>
        <GripVertical className="size-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{name}</span>
        <Button type="button" size="icon-sm" variant="ghost" disabled={!i} onClick={() => move(i, i - 1)} aria-label={'Move ' + name + ' up'}><ArrowUp /></Button>
        <Button type="button" size="icon-sm" variant="ghost" disabled={i === tagFields.length - 1} onClick={() => move(i, i + 1)} aria-label={'Move ' + name + ' down'}><ArrowDown /></Button>
        <Button type="button" size="icon-sm" variant="ghost" onClick={() => apply(tagFields.filter((_, j) => i !== j))}
          aria-label={'Remove ' + name + ' from tag'}><X /></Button>
      </div>
    })}
    <Select value="" disabled={!canEdit || tagFields.length >= 8} onValueChange={v => { if (v) apply([...tagFields, v]) }}>
      <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Add tag field">
        <SelectValue placeholder="+ Add tag field" />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {[...options].filter(([key]) => !tagFields.includes(key)).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
        </SelectGroup>
      </SelectContent>
    </Select>
  </div>
}

// Check only newly introduced issues. An unfinished sketch must not prevent
// defining the parameters needed to complete it.
function validate(next: PartTypeDefinition, before: PartTypeDefinition) {
  const issues = partTypeIssues(next)
  if (!issues.length) return
  const existing = partTypeIssues(before)
  return issues.find(i => !existing.some(j => i.field === j.field && i.message === j.message))?.message
}

/** Type metadata lives on the field. Changing its bounds must not change the
 * values on the individual size rows. Formulas have their own editor, which
 * snapshots row values before unlinking. */
export function TypeSettings({ definition, change, unit = 'mm', canEdit = true }: Props) {
  const [editing, selectField] = useState('')
  const selected = definition.typeParams.find(p => p.name === editing)
  return <details className="rounded-md border p-2 text-xs">
    <summary className="cursor-pointer font-medium">Labels, limits and choices</summary>
    <fieldset className="mt-2 min-w-0" disabled={!canEdit}>
      <div className="flex min-w-0 flex-col gap-2">
        <Select value={selected?.name ?? (editing === '+' ? '+' : NONE)} disabled={!canEdit}
          onValueChange={v => selectField(v === NONE ? '' : v)}>
          <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Type property">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={NONE}>Choose a property</SelectItem>
              {definition.typeParams.map(p => <SelectItem value={p.name} key={p.name}>{p.label}</SelectItem>)}
              {definition.typeParams.length < 80 && <SelectItem value="+">+ Add a property</SelectItem>}
            </SelectGroup>
          </SelectContent>
        </Select>
        {(editing === '+' || selected) && <InstanceField key={JSON.stringify([selected, unit])} definition={definition} typeField canEdit={canEdit}
          unit={unit} change={next => { change(next); selectField('') }} close={() => selectField('')} original={selected}/>}
      </div>
    </fieldset>
  </details>
}

function InstanceField({ definition, change, original, unit, close, typeField, canEdit = true }: Props & { original?: ParamDef; close: () => void; typeField?: boolean }) {
  const id = useId()
  const [label, setLabel] = useState(original?.label ?? '')
  const [kind, setKind] = useState(original?.kind ?? 'text')
  const [required, setRequired] = useState(!!original?.required)
  const [blank, setBlank] = useState(!!original?.showDefaultAsBlank)
  const [computed, setComputed] = useState(!!original?.formula)
  const [formula, setFormula] = useState(original?.formula ?? '')
  const [choices, setChoices] = useState(original?.choices?.join('\n') ?? '')
  const [units, setUnits] = useState(original?.unit ?? '')
  const [maxLength, setMaxLength] = useState(String(original?.maxLength ?? ''))
  const divisor = kind === 'length' && unit === 'in' ? MM_PER_IN : 1
  const display = (value?: ParamValue) => typeof value === 'number' ? String(rounded(value / divisor)) : String(value ?? '')
  const [value, setValue] = useState(display(original?.default))
  const [min, setMin] = useState(display(original?.min))
  const [max, setMax] = useState(display(original?.max))
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(false)
  const key = original?.name ?? paramKey(label)
  const list = choices.split('\n').map(c => c.trim()).filter(Boolean)
  const all = [...definition.typeParams, ...definition.instanceParams]
  const references = all.filter(p => p.name !== key && (numeric(p.kind) || p.kind === 'boolean'))
  const suffix = kind === 'length' ? ' (' + unit + ')' : kind === 'angle' ? ' (°)' : ''
  const commit = (params: ParamDef[]) => {
    const next = { ...definition, instanceParams: params }
    const problem = validate(next, definition)
    if (problem) return setError(problem)
    change(next)
  }
  const remove = () => {
    if (!original) return
    if (definition.tagFields.includes(original.name)) return setError('Remove this field from the drawing tag first.')
    const uses = (formula: string) => {
      try { return formulaNames(parseFormula(formula)).has(original.name) }
      catch { return false } // Unfinished formulas are reported by the editor.
    }
    const dependent = all.find(p => p !== original && p.formula && uses(p.formula))
    if (dependent) return setError('This field drives ' + dependent.label + '. Update its formula first.')
    if (definition.schematic?.primitives?.some(s => s.when?.param === original.name)
      || definition.sections?.some(s => s.schematic?.primitives?.some(p => p.when?.param === original.name))) return setError('This field controls a diagram shape.')
    if (definition.symbol.some(s => s.when?.param === original.name)) return setError('This field controls a drawing symbol.')
    const zones = [...definition.clearances ?? [], ...definition.positions?.flatMap(p => p.envelopes) ?? []]
    if (zones.some(zone => [zone.depth, zone.height, zone.width, zone.offset].some(dim =>
      typeof dim === 'object' && ('param' in dim ? dim.param === original.name : uses(dim.formula))))) {
      return setError('This field sizes a clearance. Change that dimension first.')
    }
    commit(definition.instanceParams.filter(p => p !== original))
  }
  const save = () => {
    if (!key || !label.trim()) return setError('Enter a short label starting with a letter.')
    if (!original && (all.some(p => p.name === key) || ['mark', 'type_name', 'type_mark', 'keynote'].includes(key))) {
      return setError('That name is already in use. Choose a different label.')
    }
    const p: ParamDef = { name: key, label: label.trim(), kind }
    if (required && !computed) p.required = true
    if (kind === 'choice') {
      if (!list.length || list.length > 50 || list.some(item => item.length > 80)) return setError('Enter 1 to 50 choices of at most 80 characters each.')
      if (list.length !== new Set(list).size) return setError('Each choice needs a different name.')
      p.choices = list
    }
    if (kind === 'length') p.unit = 'mm'
    else if (units.trim()) {
      const parsedUnit = paramDefSchema.shape.unit.safeParse(units.trim())
      if (!parsedUnit.success) return setError('Choose a supported unit.')
      p.unit = parsedUnit.data
    }
    if ((kind === 'text' || kind === 'material') && maxLength !== '') p.maxLength = Number(maxLength)
    const amount = (text: string, old?: ParamValue) => typeof old === 'number' && display(old) === text ? old : rounded(Number(text) * divisor)
    if (numeric(kind)) {
      if (min !== '') p.min = amount(min, original?.min)
      if (max !== '') p.max = amount(max, original?.max)
      if (p.min != null && p.max != null && p.min > p.max) return setError('Minimum must be less than or equal to maximum.')
    }
    if (computed) {
      if (!formula.trim()) return setError('Enter a formula or switch back to a default value.')
      p.formula = formula.trim()
    } else if (value !== '' || original?.default === '') {
      p.default = numeric(kind) ? amount(value, original?.default) : kind === 'boolean' ? value === 'true' : value
      const reason = checkParamValue(p, p.default)
      if (reason) return setError(kind === 'length' ? 'Enter a length within the allowed range in ' + unit + '.' : reason)
      if (blank) p.showDefaultAsBlank = true
    }
    const parsed = paramDefSchema.safeParse(p)
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Check the parameter settings.')
    if (typeField) {
      const next = { ...definition, typeParams: original
        ? definition.typeParams.map(item => item === original ? p : item)
        : [...definition.typeParams, p] }
      if (!original) {
        if (p.default === undefined) return setError('Set a starting value for every size.')
        const initial = p.default
        delete p.default
        next.typeValues = { ...definition.typeValues, [key]: initial }
        if (definition.model) next.model = { ...definition.model, types: definition.model.types.map(row => ({
          ...row, values: { ...row.values, [key]: initial },
        })) }
      }
      for (const row of next.model?.types ?? []) {
        const cell = row.values[key] ?? next.typeValues[key]
        const issue = cell === undefined ? undefined : checkParamValue(p, cell)
        if (issue) return setError(row.name + ' · ' + issue)
      }
      const problem = validate(next, definition)
      if (problem) return setError(problem)
      change(next)
      return
    }
    const updated = original ? definition.instanceParams.map(v => v === original ? p : v) : [...definition.instanceParams, p]
    if (computed) {
      try { paramValue({ ...definition, instanceParams: updated }, {}, key) }
      catch (err) { return setError(err instanceof Error ? err.message : 'Check this formula.') }
    }
    commit(updated)
  }
  const clearNotice = () => { setError(''); setRemoving(false) }
  return <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-2.5" onChange={clearNotice}>
    <div className="grid grid-cols-2 gap-2">
      <Field label="Field label"><Input value={label} maxLength={80} autoFocus placeholder="e.g. Zone" onChange={e => setLabel(e.target.value)} /></Field>
      <Field label="Field type">
        <Select value={kind} disabled={!canEdit || !!original}
          onValueChange={v => {
            clearNotice()
            setKind(v as ParamDef['kind'])
            setComputed(false); setUnits(''); setValue(''); setMin(''); setMax('')
          }}>
          <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Field type"
            title={original ? 'The field type stays fixed for placed parts.' : undefined}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {Object.entries(kinds).map(([k, kindLabel]) => <SelectItem key={k} value={k}>{kindLabel}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
    </div>
    {key && <p className="break-all text-muted-foreground">Parameter key · <code>{key}</code></p>}
    {kind === 'number' && <Field label="Unit"><Input list={id} placeholder="Optional" maxLength={24} value={units} onChange={e => setUnits(e.target.value)} />
      <datalist id={id}>{PARAM_UNITS.map(u => <option key={u} value={u} />)}</datalist>
    </Field>}
    {kind === 'choice' && <Field label="Choices, one per line"><Textarea rows={3} value={choices} placeholder={'Low\nMedium\nHigh'} onChange={e => setChoices(e.target.value)} /></Field>}
    {!typeField && numeric(kind) && <label className="flex items-center gap-2">
      <Checkbox disabled={!canEdit} aria-label="Calculate with a formula" checked={computed} onCheckedChange={v => { clearNotice(); setComputed(v === true) }} />Calculate with a formula
    </label>}
    {computed ? typeField ? <p>Formula · {formula}</p> : <div className="flex flex-col gap-1">
      <Field label="Formula"><Input value={formula} maxLength={400} placeholder="e.g. width / 2" onChange={e => setFormula(e.target.value)} /></Field>
      {!!references.length && <Select value="" disabled={!canEdit} onValueChange={v => { if (v) { clearNotice(); setFormula(formula + v) } }}>
        <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Insert parameter">
          <SelectValue placeholder="+ Insert parameter" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {references.map(p => <SelectItem key={p.name} value={p.name}>{p.label} · {p.name}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>}
      <p className="text-muted-foreground">Formulas use millimeters for lengths and degrees for angles.</p>
    </div> :
      <Field label={(typeField ? original ? 'Fallback value' : 'Value for every size' : 'Default value') + suffix}>
        {kind === 'boolean' || kind === 'choice' ? <Select value={value ? 'value:' + value : NONE} disabled={!canEdit} onValueChange={v => {
          if (!canEdit) return
          clearNotice()
          setValue(v === NONE ? '' : v.slice('value:'.length))
        }}>
          <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label={(typeField ? original ? 'Fallback value' : 'Value for every size' : 'Default value') + suffix}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={NONE}>No default</SelectItem>
              {kind === 'boolean' ? <><SelectItem value="value:true">Yes</SelectItem><SelectItem value="value:false">No</SelectItem></> :
                [...new Set(list)].map(c => <SelectItem key={c} value={'value:' + c}>{c}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select> : kind === 'text' ? <Textarea rows={2} placeholder="Optional" value={value} onChange={e => setValue(e.target.value)} /> :
          <Input type={numeric(kind) ? 'number' : 'text'} step="any" list={kind === 'material' ? id : undefined}
            value={value} placeholder="Optional" onChange={e => setValue(e.target.value)} />}
        {kind === 'material' && <datalist id={id}>{allMaterials().map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</datalist>}
      </Field>}
    {numeric(kind) && <div className="grid grid-cols-2 gap-2">
      <Field label={'Minimum' + suffix}><Input type="number" step="any" placeholder="None" value={min} onChange={e => setMin(e.target.value)} /></Field>
      <Field label={'Maximum' + suffix}><Input type="number" step="any" placeholder="None" value={max} onChange={e => setMax(e.target.value)} /></Field>
    </div>}
    {(kind === 'text' || kind === 'material') && <Field label="Character limit">
      <Input type="number" step={1} min={1} max={65536} placeholder="400" value={maxLength} onChange={e => setMaxLength(e.target.value)} />
    </Field>}
    {!computed && <label className="flex items-center gap-2">
      <Checkbox disabled={!canEdit} aria-label="Required" checked={required} onCheckedChange={v => { clearNotice(); setRequired(v === true) }} />Required
    </label>}
    {!typeField && !computed && !!value && <label className="flex items-center gap-2">
      <Checkbox disabled={!canEdit} aria-label="Show blank until overridden" checked={blank} onCheckedChange={v => { clearNotice(); setBlank(v === true) }} />Show blank until overridden
    </label>}
    {error && <p role="alert" className="break-words text-destructive">{error}</p>}
    {removing ? <div className="flex items-center gap-2">
      <Button type="button" variant="destructive" size="sm" onClick={remove}>Remove field</Button>
      <Button type="button" variant="ghost" size="sm" onClick={() => setRemoving(false)}>Keep</Button>
    </div> : <div className="flex items-center gap-2">
      {original && !typeField && <Button type="button" size="icon-sm" variant="ghost" aria-label="Delete field" onClick={() => setRemoving(true)}><Trash2 /></Button>}
      <Button type="button" size="sm" className="ml-auto" variant="ghost" onClick={close}>Cancel</Button>
      <Button type="button" size="sm" onClick={save}>{original ? 'Save field' : 'Add field'}</Button>
    </div>}
  </div>
}
