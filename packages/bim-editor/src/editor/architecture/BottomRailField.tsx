'use client'

import { elementValueSource, unitSystemOf, type ModelState, type Opening } from '@permitzip/bim-kernel'
import { BOTTOM_RAIL_KEY, bottomRailMm, doorBottomRailMm, doorBottomRailProblem } from '@permitzip/bim-pack-architecture'
import { Alert, Button, Field, FieldHint, Input, Label } from '@permitzip/bim-ui'
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { parseLengthMm } from '../parse-feet'
import { feetInches } from '../placement'
import type { SubmitCommand } from '../views-sheets/types'

/** The height of the rail under a door's glass, shown as drawn. Blank goes back to the door type's. */
export function BottomRailField({ model, el, submit, blocked }: { readonly model: ModelState; readonly el: Opening; readonly submit: SubmitCommand; readonly blocked: boolean }): ReactNode {
  const units = unitSystemOf(model)
  const source = elementValueSource(model.elements, el, BOTTOM_RAIL_KEY)
  const drawn = doorBottomRailMm(el, model.elements)
  const shown = feetInches(drawn, units)
  const [draft, setDraft] = useState(shown)
  const [error, setError] = useState<string | null>(null)
  const unused = source.value !== undefined && source.value !== drawn
  const save = (value: number | null) => {
    const height = value ?? bottomRailMm(source.typeValue, el.height)
    setError(doorBottomRailProblem(el, model.elements, height, units)
      ?? submit({ type: 'set_element_values', elementIds: [el.id], values: { [BOTTOM_RAIL_KEY]: value } }, "Change the door's bottom rail"))
  }
  const commit = () => {
    const text = draft.trim()
    if (text === shown) return setError(null)
    if (text === '') return source.from === 'instance' ? save(null) : setDraft(shown)
    const typed = parseLengthMm(text, units)
    if (typed === null) return setError(units === 'metric' ? 'Type the height in millimetres, such as 255.' : 'Type the height in feet and inches, such as 10".')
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
        <Label htmlFor="door-bottom-rail" className="shrink-0">Bottom rail</Label>
        <Input id="door-bottom-rail" value={draft} className="h-8 w-28" disabled={blocked} aria-describedby="door-bottom-rail-help" aria-invalid={error !== null}
          onChange={(e) => { setDraft(e.target.value); setError(null) }} onBlur={commit} onKeyDown={onKey} />
        {source.from === 'instance' ? (
          <Button type="button" size="sm" variant="ghost" disabled={blocked} aria-label="Reset bottom rail" onClick={() => save(null)}>Reset</Button>
        ) : null}
      </div>
      <FieldHint id="door-bottom-rail-help">
        {from}
        {unused ? `The height set doesn't fit this door, so it is drawn at ${shown}.` : 'How high the rail under the glass is.'}
      </FieldHint>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
    </Field>
  )
}
