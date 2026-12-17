'use client'

import { useState } from 'react'
import { Link2 } from 'lucide-react'
import { formulaNames, parseLengthText, parseFormula, type Dim, type ParamDef } from '@permitzip/bim-kernel'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { MM_PER_IN, dimText, lengthInputText } from './draft'

/** A bare value uses the field's unit. An explicit length suffix overrides that unit. */
export function parseDim(text: string, params: readonly ParamDef[], unit: 'in' | 'mm' | 'deg' | 'number' = 'in'): { dim: Dim } | { error: string } {
  const t = text.trim()
  if (t === '') return { error: 'Give a number, a parameter name or a formula' }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(t)) return { dim: unit === 'in' ? Math.round(Number(t) * MM_PER_IN * 1000) / 1000 : Number(t) }
  if (unit === 'in' || unit === 'mm') {
    const n = parseLengthText(unit === 'in' && /^[+-]?(?:\d+\s+)?\d+\/\d+$/.test(t) ? t + '"' : t, 'metric')
    if (n !== null && Number.isFinite(n)) return { dim: Math.round(n * 1000) / 1000 }
  }
  const param = params.find((p) => p.name === t)
  if (param) return { dim: { param: param.name } }
  try {
    const known = new Set(params.map(p => p.name))
    for (const name of formulaNames(parseFormula(t))) {
      if (!known.has(name)) return { error: name + ' is not a parameter' }
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Not a formula' }
  }
  return { dim: { formula: t } }
}

interface Props {
  id: string
  label: string
  value: Dim
  params: readonly ParamDef[]
  unit?: 'in' | 'mm' | 'deg' | 'number'
  onChange: (dim: Dim) => void
  disabled?: boolean
  inline?: boolean
  validate?: (dim: Dim) => string | undefined
}

export function DimField({ id, label, value, params, unit = 'in', inline, onChange, disabled, validate }: Props) {
  const shown = unit === 'in' ? dimText(value) : typeof value === 'number' ? (unit === 'mm' ? lengthInputText(value) : String(value)) :
    'formula' in value ? value.formula : [(value.scale ?? 1) === 1 ? '' : value.scale + ' * ', value.param, value.add ? ' + ' + (unit === 'mm' ? lengthInputText(value.add) : value.add) : ''].join('')
  const [text, setText] = useState(shown)
  const [lastShown, setLastShown] = useState(shown)
  const [error, setError] = useState<string | null>(null)
  // The value changed elsewhere (undo, another field): show it.
  if (lastShown !== shown) {
    setLastShown(shown)
    setText(shown)
  }
  const options = params.filter(p => p.kind === (unit === 'in' || unit === 'mm' ? 'length' : unit === 'deg' ? 'angle' : 'number'))
  const linked = typeof value !== 'number' && 'param' in value && !value.add && (value.scale ?? 1) === 1
    ? options.find(p => p.name === value.param) : undefined
  const commit = () => {
    // The readable text of a scaled or offset link isn't its stored formula.
    // Leaving it untouched must preserve the original dimension exactly.
    if (text === shown) { setError(null); return }
    const r = parseDim(text, params, unit)
    if ('error' in r) {
      setError(r.error)
      return
    }
    const problem = validate?.(r.dim)
    if (problem) return setError(problem)
    setError(null)
    // Leaving the field without a change (e.g. clicking Undo) must not add a step to undo.
    if (JSON.stringify(r.dim) !== JSON.stringify(value)) onChange(r.dim)
  }
  return (
    <Field className={inline ? 'grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5' : undefined} data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id} className={inline ? 'text-xs' : undefined}>{label}</FieldLabel>
      <div className="flex min-w-0 items-center gap-1">
        <Input
          className="min-w-0 flex-1"
          id={id}
          value={text}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit()
          }}
        />
        {inline && (unit === 'in' || unit === 'mm') && <span className="text-xs text-muted-foreground">{unit}</span>}
        {!!options.length && (
          <Select
            value={linked?.name ?? ''}
            disabled={disabled}
            onValueChange={(param) => {
              if (!param) return
              const problem = validate?.({ param })
              if (problem) return setError(problem)
              setError(null)
              setText(param)
              onChange({ param })
            }}
          >
            <SelectTrigger
              size="sm"
              className="h-8 w-auto shrink-0 gap-1 px-2 text-xs"
              aria-label={'Link ' + label + ' to parameter'}
              title={linked ? 'Linked to ' + linked.label : 'Use a parameter'}
            >
              <Link2 className="size-3.5 shrink-0" />
              <SelectValue placeholder="Link">{linked ? 'Linked' : 'Link'}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {options.map((p) => (
                  <SelectItem value={p.name} key={p.name}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        )}
      </div>
      {(!inline || error || linked) && <FieldDescription className={error ? 'col-span-full text-danger-600' : 'col-span-full'} role={error ? 'alert' : undefined}>
        {error ?? (linked ? 'Follows ' + linked.label + '. Enter a number to unlink.' : unit === 'in' ? 'Inches or a formula' : unit === 'mm' ? 'Millimetres or a formula' : unit === 'deg' ? 'Degrees or a formula' : 'Number or a formula')}
      </FieldDescription>}
    </Field>
  )
}
