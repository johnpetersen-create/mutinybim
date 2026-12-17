import { z } from 'zod'
import { scriptParameterSchema, scriptPresetSchema, type ScriptParameter, type ScriptPreset, type ScriptValue } from '@permitzip/bim-library'
import { fromSI, toSI } from '@permitzip/bim-units'
import { Checkbox } from '../../ui/checkbox'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'

export type Inputs = { parameters: Record<string, ScriptParameter>; presets: ScriptPreset[] }
export type Values = Record<string, ScriptValue>

const reply = z.object({
  parameters: z.record(z.string(), scriptParameterSchema).optional(),
  presets: z.array(scriptPresetSchema).max(200).default([]),
  error: z.string().optional(),
  output: z.unknown().optional(),
})

export function readPreview(data: unknown) {
  const result = reply.safeParse(data)
  if (!result.success || (!result.data.error && !result.data.output)) throw new Error('The runner returned an unreadable preview.')
  return result.data
}

export function ScriptInputs({ inputs, values, setValues }: { inputs: Inputs; values: Values; setValues: (v: Values) => void }) {
  const entries = Object.entries(inputs.parameters)
  if (!entries.length) return null
  return <fieldset className="flex min-w-0 flex-col gap-2 rounded-lg border p-2">
    <legend className="px-1 font-semibold">Script inputs</legend>
    {inputs.presets.length > 0 && <Select value="" onValueChange={v => {
      const preset = inputs.presets.find(p => p.id === v)
      if (preset) setValues(preset.values)
    }}>
      <SelectTrigger size="sm" aria-label="Load preset" className="h-8 w-full text-xs">
        <SelectValue placeholder="Load preset…" />
      </SelectTrigger>
      <SelectContent>
        {inputs.presets.map(p => <SelectItem key={p.id} value={p.id}>{p.title}</SelectItem>)}
      </SelectContent>
    </Select>}
    {entries.map(([key, p]) => {
      const value = values[key] ?? ('default' in p ? p.default : undefined)
      const update = (v: ScriptValue) => setValues({ ...values, [key]: v })
      const numeric = p.type === 'number' || p.type === 'quantity'
      const shown = p.type === 'quantity' && typeof value === 'number' ? Number(fromSI(value, p.unit).toPrecision(12)) : value
      const title = p.label + (p.type === 'quantity' ? ' (' + p.unit + ')' : '')
      return <label key={key} className="flex flex-col gap-1 break-words">
        {p.type === 'boolean' ? (
          <span className="flex items-center gap-2">
            <span>{title}</span>
            <Checkbox checked={!!value} onCheckedChange={v => update(v === true)} />
          </span>
        ) : (
          <>
            <span>{title}</span>
            {p.type === 'choice' ? (
              <Select value={String(value ?? '')} onValueChange={update}>
                <SelectTrigger size="sm" aria-label={p.label} className="h-8 w-full text-xs">
                  <SelectValue placeholder="Choose…" />
                </SelectTrigger>
                <SelectContent>
                  {p.choices.map(c => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : (
              <Input className="h-8 w-full min-w-0 px-2 text-xs" value={String(shown ?? '')} type={numeric ? 'number' : 'text'}
                step={p.type === 'number' && p.integer ? 1 : 'any'} onChange={e => {
                  const n = e.target.valueAsNumber
                  update(!numeric || !Number.isFinite(n) ? e.target.value : p.type === 'quantity' ? toSI(n, p.unit) : n)
                }} />
            )}
          </>
        )}
        {p.description && <span className="block text-muted-foreground">{p.description}</span>}
      </label>
    })}
  </fieldset>
}
