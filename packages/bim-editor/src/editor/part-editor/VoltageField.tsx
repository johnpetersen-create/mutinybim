'use client'

import { useCallback, useEffect, useState } from 'react'
import { Link2 } from 'lucide-react'
import { connectorValuesSchema, type Dim, type ParamDef, type PartConnector, type ResolvedConnector } from '@permitzip/bim-kernel'
import { parseRatedVoltages, RATED_VOLTAGES_KEY } from '@permitzip/bim-pack-electrical'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger } from '../../ui/select'
import { parseDim } from './DimField'

const NONE = '__none__'
const label = 'Voltage (V)'
const hint = 'One or more ratings, e.g. 208/230'
const invalid = 'Enter positive voltages separated by / or link a number parameter.'

export function voltageText(c: Pick<ResolvedConnector, 'voltage' | 'values'>) {
  const list = parseRatedVoltages(c.values?.[RATED_VOLTAGES_KEY], 'connector')
  return list.length > 1 ? list.join('/') : String(c.voltage ?? '')
}

function shown(c: PartConnector) {
  const v = c.voltage
  if (v == null || typeof v === 'number') return voltageText({ voltage: v, values: c.values })
  if ('formula' in v) return v.formula
  return v.param + ((v.scale ?? 1) === 1 ? '' : ' * ' + v.scale) + (v.add ? ' + ' + v.add : '')
}

export function clearRatings(c: PartConnector) {
  if (!c.values || !(RATED_VOLTAGES_KEY in c.values)) return {}
  const values = { ...c.values }
  delete values[RATED_VOLTAGES_KEY]
  return { values: Object.keys(values).length ? values : undefined }
}

type Result = { patch: Partial<PartConnector> } | { error: string }

/** A numeric slash list is a nameplate, never a division formula. Existing
 * parameter expressions still use the regular part dimension parser. */
export function voltageEdit(text: string, c: PartConnector, params: readonly ParamDef[]): Result {
  const raw = text.trim()
  const numbers = params.filter(p => p.kind === 'number')
  const single = (voltage: Dim) => ({ patch: { voltage, ...clearRatings(c) } })
  if (numbers.some(p => p.name === raw)) return single({ param: raw })
  if (/[a-z_]/i.test(raw.replace(/v$/i, ''))) {
    const parsed = parseDim(raw, numbers, 'number')
    if ('dim' in parsed && typeof parsed.dim !== 'number') return single(parsed.dim)
    return { error: invalid }
  }
  const parts = raw.replace(/v$/i, '').split(/[/,]/).map(v => v.trim())
  if (parts.some(v => !/^(?:\d+\.?\d*|\.\d+)$/.test(v) || !Number.isFinite(+v) || +v <= 0)) return { error: invalid }
  if (parts.length === 1) return single(Number(parts[0]))
  if (parts.some(v => Number(v) >= 10000)) return { error: 'Each voltage in a list must be below 10,000 V.' }
  const ratings = parseRatedVoltages(parts.map(Number).join('/'), 'voltage-list')
  if (!ratings.length) return { error: 'Enter voltages only, such as 208/230. Set poles separately and omit frequency.' }
  const voltage = ratings[ratings.length - 1]!
  if (ratings.length === 1) return single(voltage)
  const values = { ...c.values, [RATED_VOLTAGES_KEY]: ratings.join('/') }
  const checked = connectorValuesSchema.safeParse(values)
  if (!checked.success) return { error: checked.error.issues[0]?.message ?? invalid }
  return { patch: { voltage, values } }
}

/** Disable saving while any visible voltage input contains a rejected edit. */
export function useVoltageValidity() {
  const [ids, setIds] = useState<string[]>([])
  const report = useCallback((id: string, bad: boolean) =>
    setIds(old => old.includes(id) === bad ? old : bad ? [...old, id] : old.filter(x => x !== id)), [])
  return { report, error: ids.length ? 'Correct the voltage or press Escape to restore it.' : null }
}

export type VoltageValidity = ReturnType<typeof useVoltageValidity>['report']

export function VoltageField({ id, connector, params, disabled, onChange, report }: {
  id: string; connector: PartConnector; params: readonly ParamDef[]; disabled?: boolean
  onChange: (patch: Partial<PartConnector>) => void; report?: VoltageValidity
}) {
  const saved = shown(connector)
  const [draft, setDraft] = useState<{ base: string; text: string } | null>(null)
  const text = draft?.base === saved ? draft.text : saved
  const edit = text === saved ? null : voltageEdit(text, connector, params)
  const error = edit && 'error' in edit ? edit.error : null
  const choices = params.filter(p => p.kind === 'number')
  const v = connector.voltage
  const linked = v && typeof v !== 'number' && 'param' in v && !v.add && (v.scale ?? 1) === 1 ? v.param : ''
  const bad = !!error
  useEffect(() => {
    report?.(id, bad)
    return () => report?.(id, false)
  }, [id, bad, report])
  function commit() {
    if (!edit || disabled || 'error' in edit) return
    onChange(edit.patch)
    setDraft(null)
  }
  return <div className="col-span-2 flex min-w-0 flex-col gap-1">
    <label htmlFor={id} className="block text-xs font-medium">{label}</label>
    <div className="flex gap-1">
      <Input id={id} className="h-8 min-w-0 flex-1 bg-background px-2 text-xs tabular-nums"
        value={text} disabled={disabled} placeholder="208/230" aria-invalid={bad} aria-describedby={id + '-tip'}
        onChange={e => setDraft({ base: saved, text: e.target.value })} onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Escape') { e.stopPropagation(); setDraft(null) }
          if (e.key === 'Enter') { e.preventDefault(); commit() }
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && edit) {
            if (error) e.preventDefault()
            else commit()
          }
        }} />
      {!!choices.length && <Select value={linked || NONE} disabled={disabled} onValueChange={param => {
        if (param !== NONE) { setDraft(null); onChange({ voltage: { param }, ...clearRatings(connector) }) }
      }}>
        <SelectTrigger size="sm" aria-label="Link Voltage (V) to parameter"
          className="h-8 w-auto shrink-0 gap-1 bg-background px-2 text-xs [&>svg:last-child]:hidden">
          <Link2 className="size-3.5" />{linked ? 'Linked' : 'Link'}
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value={NONE} disabled>Use a number parameter</SelectItem>
            {choices.map(p => <SelectItem key={p.name} value={p.name}>{p.label}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>}
    </div>
    <p id={id + '-tip'} role={error ? 'alert' : undefined} className={error ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{error ?? hint}</p>
  </div>
}
