'use client'

import { elementValueSource, unitSystemOf, type ModelState, type Opening } from '@permitzip/bim-kernel'
import { doorLeafSizeProblem, doorLeafSizes, LEAF_SIZE_KEYS, type LeafSize } from '@permitzip/bim-pack-architecture'
import { Alert, Button, Field, FieldHint, Input, Label } from '@permitzip/bim-ui'
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { parseLengthMm } from '../parse-feet'
import { feetInches } from '../placement'
import type { SubmitCommand } from '../views-sheets/types'

const WORDS: Readonly<Record<LeafSize, { readonly label: string; readonly id: string; readonly hint: string; readonly size: string; readonly metric: string; readonly imperial: string }>> = {
  bottomRailMm: { label: 'Bottom rail', id: 'door-bottom-rail', hint: 'How high the rail under the glass is.', size: 'height', metric: '255', imperial: '10"' },
  stileMm: { label: 'Stile width', id: 'door-stile', hint: 'How wide the uprights beside the glass are. The rail over it matches.', size: 'width', metric: '90', imperial: '3.5"' },
}

/** One size of the solid parts around a door's glass, shown as drawn. Blank goes back to the door type's. */
export function LeafSizeField({ which, model, el, submit, blocked }: { readonly which: LeafSize; readonly model: ModelState; readonly el: Opening; readonly submit: SubmitCommand; readonly blocked: boolean }): ReactNode {
  const units = unitSystemOf(model)
  const { label, id, hint, size, metric, imperial } = WORDS[which]
  const key = LEAF_SIZE_KEYS[which]
  const source = elementValueSource(model.elements, el, key)
  const drawn = doorLeafSizes(el, model.elements)[which]
  const shown = feetInches(drawn, units, 8)
  const [draft, setDraft] = useState(shown)
  const [error, setError] = useState<string | null>(null)
  const unused = source.value !== undefined && source.value !== drawn
  const save = (value: number | null) => {
    const next = value ?? doorLeafSizes(el, model.elements, { [which]: source.typeValue })[which]
    setError(doorLeafSizeProblem(el, model.elements, which, next, units)
      ?? submit({ type: 'set_element_values', elementIds: [el.id], values: { [key]: value } }, `Change the door's ${label.toLowerCase()}`))
  }
  const commit = () => {
    const text = draft.trim()
    if (text === shown) return setError(null)
    if (text === '') return source.from === 'instance' ? save(null) : setDraft(shown)
    const typed = parseLengthMm(text, units)
    if (typed === null) return setError(units === 'metric' ? `Type the ${size} in millimetres, such as ${metric}.` : `Type the ${size} in feet and inches, such as ${imperial}.`)
    save(Math.round(typed * 10) / 10)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      commit()
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      setDraft(shown)
      setError(null)
    }
  }
  const from = source.from === 'type' ? 'From the door type. ' : ''
  return (
    <Field>
      <div className="flex items-center gap-2">
        <Label htmlFor={id} className="shrink-0">{label}</Label>
        <Input id={id} value={draft} className="h-8 w-28" disabled={blocked} aria-describedby={`${id}-help`} aria-invalid={error !== null}
          onChange={(e) => { setDraft(e.target.value); setError(null) }} onBlur={commit} onKeyDown={onKey} />
        {source.from === 'instance' ? (
          <Button type="button" size="sm" variant="ghost" disabled={blocked} aria-label={`Reset ${label.toLowerCase()}`} onClick={() => save(null)}>Reset</Button>
        ) : null}
      </div>
      <FieldHint id={`${id}-help`}>
        {from}
        {unused ? `The ${size} set doesn't fit this door, so it is drawn at ${shown}.` : hint}
      </FieldHint>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
    </Field>
  )
}
