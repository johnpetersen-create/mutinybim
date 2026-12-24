'use client'

import type { ElementValueSource, Opening, UnitSystem } from '@permitzip/bim-kernel'
import { encodeGlazingDividers, GLAZING_DIVIDERS_KEY, readGlazingDividers } from '@permitzip/bim-pack-architecture'
import { Alert, Button, Field, FieldHint, Input, Label } from '@permitzip/bim-ui'
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import type { SubmitCommand } from '../views-sheets/types'

/** Edit both axes together so a rejected layout never changes either one. */
export function GlazingDividerFields({ el, source, bottomRailMm, units, submit, blocked }: { el: Opening; source: ElementValueSource; bottomRailMm: number; units: UnitSystem; submit: SubmitCommand; blocked: boolean }): ReactNode {
  const layout = readGlazingDividers(source.value, el.width, el.height, bottomRailMm)
  const shown = { horizontal: layout?.horizontal?.join(', ') ?? '', vertical: layout?.vertical?.join(', ') ?? '' }
  const [draft, setDraft] = useState(shown)
  const [error, setError] = useState<string | null>(null)
  const changed = draft.horizontal !== shown.horizontal || draft.vertical !== shown.vertical
  const invalidLayout = source.value !== undefined && !layout
  const problem = error ?? (invalidLayout && !changed ? 'The saved dividers do not fit this door. Enter new positions or apply blank fields for one pane.' : null)
  const canApply = !blocked && (changed || invalidLayout)
  const write = (value: string | null) => {
    if (value === null && source.typeValue !== undefined && !readGlazingDividers(source.typeValue, el.width, el.height, bottomRailMm)) {
      setError('The type’s dividers do not fit this door. Enter new positions or apply blank fields for one pane.')
      return
    }
    const err = submit({ type: 'set_element_values', elementIds: [el.id], values: { [GLAZING_DIVIDERS_KEY]: value } }, 'Change door glazing dividers')
    setError(err)
  }
  const apply = () => {
    if (!canApply) return
    const positions = (text: string) => text.trim() ? text.split(',').map(Number) : []
    let value: string
    try {
      value = encodeGlazingDividers({ horizontal: positions(draft.horizontal), vertical: positions(draft.vertical) }, el.width, el.height, units, bottomRailMm)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return
    }
    if (value !== source.value) write(value)
    else setDraft(shown)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      apply()
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      setDraft(shown)
      setError(null)
    }
  }
  return (
    <Field>
      {(['horizontal', 'vertical'] as const).map((axis) => (
        <Field key={axis} className="flex-row items-center gap-2">
          <Label htmlFor={`door-${axis}-dividers`} className="shrink-0">{axis === 'horizontal' ? 'Horizontal' : 'Vertical'} dividers</Label>
          <Input id={`door-${axis}-dividers`} value={draft[axis]} className="h-8" disabled={blocked} placeholder="None" onKeyDown={onKey}
            aria-describedby="door-divider-help" aria-invalid={!!problem}
            onChange={(e) => { setDraft({ ...draft, [axis]: e.target.value }); setError(null) }} />
        </Field>
      ))}
      <FieldHint id="door-divider-help">
        {source.from === 'type' ? 'From the door type. ' : ''}
        Enter fractions of the glass (e.g. 0.25, 0.75). Measure up from the bottom or across from the edge nearest the wall start. Leave blank to clear.
      </FieldHint>
      {problem ? <Alert variant="destructive">{problem}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={!canApply} onClick={apply}>Apply dividers</Button>
        {source.from === 'instance' ? (
          <Button type="button" size="sm" variant="ghost" disabled={blocked} onClick={() => write(null)}>Reset dividers</Button>
        ) : null}
      </div>
    </Field>
  )
}
