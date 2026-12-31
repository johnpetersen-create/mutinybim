'use client'

import { useState } from 'react'
import type { UnitSystem } from '@permitzip/bim-kernel'
import { Field, FieldLabel } from '../ui/field'
import { Input } from '../ui/input'
import { parseLengthMm } from './parse-feet'
import { MM_PER_FT, MM_PER_IN } from './placement'
import { pipeFieldText, readPipeMm, readSizeMm, sizeFieldText } from './run-size-text'

/** What a Route panel length is, so its field knows its unit and how to read it. */
export type RouteLength = 'duct' | 'pipe' | 'height'

const MM_PER: Readonly<Record<RouteLength, number>> = { duct: MM_PER_IN, pipe: MM_PER_IN, height: MM_PER_FT }

/** The unit a Route panel length is typed in. */
export function routeLengthUnit(what: RouteLength, units: UnitSystem): 'mm' | 'DN' | 'in' | 'ft' {
  if (units === 'metric') return what === 'pipe' ? 'DN' : 'mm'
  return what === 'height' ? 'ft' : 'in'
}

/** The Route tool keeps its choices as typed inches and feet; this is one of them as a metric field shows it. */
function shown(stored: string, what: RouteLength): string {
  const n = Number(stored)
  if (stored.trim() === '' || !Number.isFinite(n)) return stored
  const mm = n * MM_PER[what]
  return what === 'pipe' ? pipeFieldText(mm, 'metric') : sizeFieldText(mm, 'metric')
}

/** What a metric field's text is in the inches or feet the choice is kept in, exact to the micron; '' when it reads as no length. */
export function storedRouteLength(typed: string, what: RouteLength): string {
  const mm = what === 'height' ? parseLengthMm(typed, 'metric') : what === 'pipe' ? readPipeMm(typed, 'metric') : readSizeMm(typed, 'metric')
  return mm === null ? '' : String(Math.round((mm / MM_PER[what]) * 1e7) / 1e7)
}

/** One of the Route tool's lengths, typed in the model's units and kept in the inches or feet the tool works in. */
export function RouteLengthField({ id, label, what, units, value, onChange, testId }: { id: string; label: string; what: RouteLength; units: UnitSystem; value: string; onChange: (next: string) => void; testId?: string }) {
  // What is being typed, kept while it still stands for the stored value ("4." or "0.4 m" on the way to a size).
  const [draft, setDraft] = useState<{ readonly text: string; readonly stored: string } | null>(null)
  const metric = units === 'metric'
  const text = !metric ? value : draft?.stored === value ? draft.text : shown(value, what)
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label} ({routeLengthUnit(what, units)})</FieldLabel>
      <Input
        id={id}
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          if (!metric) return onChange(e.target.value)
          const stored = storedRouteLength(e.target.value, what)
          setDraft({ text: e.target.value, stored })
          onChange(stored)
        }}
        data-testid={testId}
      />
    </Field>
  )
}
