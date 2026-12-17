'use client'

import { componentBaseMm, componentHeightMm, elementPlacementOf, keepsOwnHeight, storedComponentHeightMm, unitSystemOf, type BimElement, type ModelState } from '@permitzip/bim-kernel'
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { parseFeet, parseLengthMm } from '../parse-feet'
import { feetInches } from '../placement'
import type { SubmitCommand } from '../views-sheets/types'

const FT_MM = 304.8

type Props = {
  readonly model: ModelState
  readonly el: BimElement
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
  readonly notify: (message: string, kind?: 'info' | 'error') => void
}

/**
 * A piece of furniture or casework's height in Properties: typed in feet and inches
 * (millimetres in a metric model), stored with `set_element_placement` on its own
 * point placement, so its base stays where it is.
 */
export function ComponentHeightField({ model, el, submit, editBlocked, notify }: Props): ReactNode {
  const units = unitSystemOf(model)
  const height = el.kind === 'component' ? componentHeightMm(el) : null
  const shown = height === null ? '' : feetInches(height, units)
  const [text, setText] = useState(shown)
  const [why, setWhy] = useState<string | null>(null)
  const [synced, setSynced] = useState(shown)
  if (synced !== shown) {
    setSynced(shown)
    setText(shown)
  }
  if (el.kind !== 'component' || !keepsOwnHeight(el.category) || height === null) return null
  const what = el.category
  const own = storedComponentHeightMm(el) !== null
  const commit = () => {
    if (text.trim() === shown) return setWhy(null)
    const typed = units === 'metric' ? parseLengthMm(text, units) : parseFeet(text.replace(/'\s*-\s*/, "' "))
    if (typed === null || !(typed > 0)) return setWhy(`"${text.trim()}" doesn't read as a height. ${units === 'metric' ? 'Type millimetres or metres: 750, 0.75 m.' : `Type feet and inches: 2'-6", 2 ft 6 in, 30".`}`)
    const heightMm = units === 'metric' ? typed : typed * FT_MM
    const view = elementPlacementOf(model.elements, el)
    const point = view?.levelKnown && view.placement.kind === 'point' ? view.placement : null
    if (!point) return setWhy(`This ${what} isn't on a level of this model, so its height can't be set here.`)
    // A piece that keeps no height yet stands on its floor: start it there, as it is drawn now.
    const placement = own ? point : { ...point, offsetMm: componentBaseMm(el) }
    const err = submit({ type: 'set_element_placement', elementId: el.id, placement, heightMm: Math.round(heightMm * 10) / 10 }, `Set the ${what}'s height`)
    if (err) {
      console.error('[ComponentHeightField] height refused', { elementId: el.id, err })
      setWhy(err)
      notify(err, 'error')
      return
    }
    setWhy(null)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      commit()
    } else if (e.key === 'Escape') {
      setText(shown)
      setWhy(null)
    }
  }
  return (
    <Field data-testid="architecture-component-height">
      <FieldLabel htmlFor="architecture-component-height-input">Height</FieldLabel>
      <Input id="architecture-component-height-input" className="h-8 w-28" value={text} disabled={editBlocked !== null} aria-invalid={why !== null} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={onKey} data-testid="architecture-component-height-input" />
      <FieldDescription className={why ? 'text-danger-600' : undefined} data-testid="architecture-component-height-words">
        {why ?? editBlocked ?? (own ? `How tall the ${what} is, from its base.` : `The usual ${what} height. Type its own to change it.`)}
      </FieldDescription>
    </Field>
  )
}
