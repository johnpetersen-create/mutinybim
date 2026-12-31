'use client'

import { editableLinePlacement, openingSillMm as storedSillMm, openingRunsPastTop, OPENING_SILL_KEY, sillFromLevel, unitSystemOf, wallBaseAtMm, type BimElement, type ModelState } from '@permitzip/bim-kernel'
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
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

/** The opening's sill, not the lower edge of a rough cut that may extend below the frame. */
export function openingSillMm(model: ModelState, el: BimElement): number | null {
  return el.kind === 'opening' ? storedSillMm(el, model.elements) : null
}

/** How far a wall's base stands above its level where an opening is, mm; 0 on most walls, negative for one that starts below. */
function baseAboveLevelMm(model: ModelState, el: BimElement): number {
  const wall = el.kind === 'opening' ? model.elements[el.hostId] : undefined
  return el.kind === 'opening' && wall?.kind === 'wall' ? wallBaseAtMm(wall, el.offset) : 0
}

const height = (mm: number, units: ReturnType<typeof unitSystemOf>) => (mm < 0 ? `-${feetInches(-mm, units)}` : feetInches(mm, units))

/**
 * The height of a door, window or other opening in Properties: typed in feet and inches (millimetres in a metric model), checked by
 * the model (it has to stay inside the wall). The model keeps it from the wall's base. Where the base isn't at the level, it is
 * shown and typed from the level, and a choice beside it reads it from the base instead.
 */
export function OpeningSillField({ model, el, submit, editBlocked, notify }: Props): ReactNode {
  const units = unitSystemOf(model)
  const sill = openingSillMm(model, el)
  const base = baseAboveLevelMm(model, el)
  const offBase = Math.abs(base) >= 0.5
  const [from, setFrom] = useState<'level' | 'wall_base'>('level')
  const fromLevel = offBase && from === 'level'
  const shownMm = sill === null ? null : sill + (fromLevel ? base : 0)
  const shown = shownMm === null ? '' : height(shownMm, units)
  const [text, setText] = useState(shown)
  const [why, setWhy] = useState<string | null>(null)
  const [synced, setSynced] = useState(shown)
  if (synced !== shown) {
    setSynced(shown)
    setText(shown)
  }
  if (el.kind !== 'opening') return null
  const what = el.openingType.replace(/_/g, ' ')
  const wall = model.elements[el.hostId]
  const levelId = wall ? editableLinePlacement(wall, model.elements)?.levelId : undefined
  const level = levelId ? model.elements[levelId] : undefined
  const levelName = level?.kind === 'level' ? level.name : 'its level'
  const commit = () => {
    if (text.trim() === shown) return setWhy(null)
    // Below the level is a real height where the wall starts below it.
    const below = fromLevel && /^\s*[-−]/.test(text)
    const digits = below ? text.replace(/^\s*[-−]\s*/, '') : text
    const size = units === 'metric' ? parseLengthMm(digits, units) : parseFeet(digits.replace(/'\s*-\s*/, "' "))
    const typed = size === null || size < 0 ? null : below ? -size : size
    if (typed === null) return setWhy(`"${text.trim()}" doesn't read as a height. ${units === 'metric' ? 'Type millimetres or metres: 900, 0.9 m.' : `Type feet and inches: 3'-0", 2 ft 6 in, 36".`}`)
    const typedMm = units === 'metric' ? typed : typed * FT_MM
    let sillMm = typedMm
    if (fromLevel && wall?.kind === 'wall') {
      const stored = sillFromLevel(wall, { what, offsetMm: el.offset, widthMm: el.width, heightMm: el.height, pastTop: openingRunsPastTop(el) }, typedMm, units)
      if ('problem' in stored) {
        setWhy(`${stored.problem}.`)
        notify(`${stored.problem}.`, 'error')
        return
      }
      sillMm = stored.sillMm
    }
    const err = submit({ type: 'set_element_values', elementIds: [el.id], values: { [OPENING_SILL_KEY]: Math.round(sillMm * 10) / 10 } }, `Set the ${what}'s sill height`)
    if (err) {
      console.error('[OpeningSillField] sill height refused', { elementId: el.id, err })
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
    <Field data-testid="architecture-opening-sill">
      <FieldLabel htmlFor="architecture-opening-sill-input">Sill height</FieldLabel>
      {offBase ? (
        <Select value={from} onValueChange={(v) => { setFrom(v === 'wall_base' ? 'wall_base' : 'level'); setWhy(null) }}>
          <SelectTrigger id="architecture-opening-sill-from" aria-label="What the sill height is measured from" data-testid="architecture-opening-sill-from">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="level">Above {levelName}</SelectItem>
              <SelectItem value="wall_base">Above the wall's base</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      ) : null}
      <Input id="architecture-opening-sill-input" className="h-8 w-28" value={text} disabled={editBlocked !== null} aria-invalid={why !== null} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={onKey} data-testid="architecture-opening-sill-input" />
      <FieldDescription className={why ? 'text-danger-600' : undefined} data-testid="architecture-opening-sill-words">
        {why ?? editBlocked ?? (offBase
          ? `Measured from ${fromLevel ? levelName : "the wall's base"}. The wall's base is ${feetInches(Math.abs(base), units)} ${base < 0 ? 'below' : 'above'} ${levelName} here, so the bottom of the ${what} is ${height((sill ?? 0) + base, units)} from ${levelName} and ${feetInches(sill ?? 0, units)} from the base. Its head is at ${height((shownMm ?? 0) + el.height, units)}.`
          : `How high the bottom of the ${what} sits above ${levelName}, where its wall starts. Its head is at ${feetInches((sill ?? 0) + el.height, units)}.`)}
      </FieldDescription>
    </Field>
  )
}
