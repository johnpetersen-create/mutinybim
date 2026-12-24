'use client'

import { asRoof, roofHolesCommand } from '@permitzip/bim-pack-architecture'
import { parseLengthText, unitSystemOf, type BimElement, type Command, type ModelState, type Vec2 } from '@permitzip/bim-kernel'
import { useState, type ReactNode } from 'react'
import { Button } from '../../ui/button'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { feetInches } from '../placement'
import type { SubmitCommand } from '../views-sheets/types'
import { openingSize, resizeOpening } from './tools/roof-opening'

interface Props {
  readonly model: ModelState
  readonly el: BimElement
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
  readonly notify: (message: string, kind?: 'info' | 'error') => void
}

/** One side of an opening, typed in the model's units. */
function SideInput({ label, mm, disabled, units, onSet, onProblem }: { readonly label: string; readonly mm: number; readonly disabled: boolean; readonly units: ReturnType<typeof unitSystemOf>; readonly onSet: (mm: number) => void; readonly onProblem: (why: string) => void }): ReactNode {
  const shown = feetInches(mm, units)
  const [text, setText] = useState(shown)
  const [synced, setSynced] = useState(shown)
  if (synced !== shown) {
    setSynced(shown)
    setText(shown)
  }
  const commit = () => {
    if (text.trim() === shown) return
    const next = parseLengthText(text, units)
    if (next === null || !(next > 0)) {
      setText(shown)
      onProblem(`"${text.trim()}" doesn't read as a length. ${units === 'metric' ? 'Type millimetres or metres: 750, 0.75 m.' : `Type feet and inches: 2'-6", 30", 47 1/4".`}`)
      return
    }
    onSet(next)
  }
  return <Input aria-label={label} className="h-8 w-24" value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => (e.key === 'Enter' ? commit() : e.key === 'Escape' ? setText(shown) : undefined)} />
}

/** A roof's openings in Properties: each one's level size, typed to match its curb, and a button that closes it. */
export function RoofOpeningsField({ model, el, submit, editBlocked, notify }: Props): ReactNode {
  const roof = asRoof(el)
  const [why, setWhy] = useState<string | null>(null)
  if (!roof) return null
  const holes = roof.holes ?? []
  const units = unitSystemOf(model)
  const blocked = editBlocked !== null
  const send = (next: readonly (readonly Vec2[])[], label: string) => {
    const err = submit(roofHolesCommand(roof, next) as Command, label)
    setWhy(err ?? null)
    if (err) notify(err, 'error')
  }
  const resize = (i: number, size: { readonly widthMm: number; readonly depthMm: number }) => {
    const ring = resizeOpening(holes[i] ?? [], size)
    if (ring) send(holes.map((hole, j) => (j === i ? ring : hole)), 'Resize roof opening')
  }
  return (
    <Field data-testid="architecture-roof-openings">
      <FieldLabel>Openings</FieldLabel>
      {holes.map((hole, i) => {
        const size = openingSize(hole)
        return (
          <div key={i} className="flex items-center gap-2" data-testid="architecture-roof-opening">
            {size ? (
              <>
                <SideInput label={`Opening ${i + 1} width`} mm={size.widthMm} disabled={blocked} units={units} onSet={(widthMm) => resize(i, { ...size, widthMm })} onProblem={setWhy} />
                <span aria-hidden>×</span>
                <SideInput label={`Opening ${i + 1} depth`} mm={size.depthMm} disabled={blocked} units={units} onSet={(depthMm) => resize(i, { ...size, depthMm })} onProblem={setWhy} />
              </>
            ) : (
              <span className="text-sm">{`Shape with ${hole.length} corners`}</span>
            )}
            <Button size="sm" variant="ghost" disabled={blocked} aria-label={`Close opening ${i + 1}`} onClick={() => send(holes.filter((_, j) => j !== i), 'Close roof opening')}>
              Close
            </Button>
          </div>
        )
      })}
      <FieldDescription className={why ? 'text-danger-600' : undefined} data-testid="architecture-roof-openings-words">
        {why ?? editBlocked ?? (holes.length ? 'Sizes are level, as a curb is measured, not along the slope.' : 'None. Cut one with Architecture → Roof opening, in the plan of this roof\'s level.')}
      </FieldDescription>
    </Field>
  )
}
