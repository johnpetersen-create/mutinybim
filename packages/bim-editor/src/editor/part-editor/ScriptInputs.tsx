import { z } from 'zod'
import { scriptParameterSchema, scriptPresetSchema, type ScriptParameter, type ScriptPreset, type ScriptValue } from '@permitzip/bim-library'
import { fromSI, toSI } from '@permitzip/bim-units'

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

const field = 'block h-8 w-full min-w-0 rounded-md border bg-background px-2 text-xs'

export function ScriptInputs({ inputs, values, setValues }: { inputs: Inputs; values: Values; setValues: (v: Values) => void }) {
  const entries = Object.entries(inputs.parameters)
  if (!entries.length) return null
  return <fieldset className="min-w-0 space-y-2 rounded-lg border p-2">
    <legend className="px-1 font-semibold">Script inputs</legend>
    {inputs.presets.length > 0 && <select className={field} aria-label="Load preset" value="" onChange={e => {
      const preset = inputs.presets.find(p => p.id === e.target.value)
      if (preset) setValues(preset.values)
    }}>
      <option disabled value="">Load preset…</option>
      {inputs.presets.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
    </select>}
    {entries.map(([key, p]) => {
      const value = values[key] ?? ('default' in p ? p.default : undefined)
      const update = (v: ScriptValue) => setValues({ ...values, [key]: v })
      const numeric = p.type === 'number' || p.type === 'quantity'
      const shown = p.type === 'quantity' && typeof value === 'number' ? Number(fromSI(value, p.unit).toPrecision(12)) : value
      return <label key={key} className="block space-y-1 break-words">
        <span>{p.label}{p.type === 'quantity' && ' (' + p.unit + ')'}</span>
        {p.type === 'boolean' ? <input type="checkbox" className="ml-2" checked={!!value} onChange={e => update(e.target.checked)} />
          : p.type === 'choice' ? <select className={field} value={String(value ?? '')} onChange={e => update(e.target.value)}>
            <option disabled value="">Choose…</option>
            {p.choices.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select> : <input className={field} value={String(shown ?? '')} type={numeric ? 'number' : 'text'}
            step={p.type === 'number' && p.integer ? 1 : 'any'} onChange={e => {
              const n = e.target.valueAsNumber
              update(!numeric || !Number.isFinite(n) ? e.target.value : p.type === 'quantity' ? toSI(n, p.unit) : n)
            }} />}
        {p.description && <span className="block text-muted-foreground">{p.description}</span>}
      </label>
    })}
  </fieldset>
}
