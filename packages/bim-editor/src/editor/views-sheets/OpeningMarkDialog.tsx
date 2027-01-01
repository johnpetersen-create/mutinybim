'use client'

import { useState, type FormEvent } from 'react'
import type { Command, ModelState, OpeningMarkPlacement, ViewElement } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'

/** Every mark this view moves or hides, with one opening's replaced (null puts it back). Those of deleted openings go. */
export function openingMarksWith(model: ModelState, view: ViewElement, openingId: string, mark: OpeningMarkPlacement | null): Command {
  const { [openingId]: _was, ...others } = view.props?.openingMarks ?? {}
  const kept = Object.fromEntries(Object.entries(others).filter(([id]) => model.elements[id]?.kind === 'opening'))
  return { type: 'set_view_properties', viewId: view.id, props: { openingMarks: mark ? { ...kept, [openingId]: mark } : kept } }
}

/** One door's or window's own mark in one plan: shown or not, and how far it moves on paper. */
export function OpeningMarkDialog({ model, view, openingId, title, onSave, onClose }: {
  readonly model: ModelState
  readonly view: ViewElement
  readonly openingId: string
  readonly title: string
  /** Returns why it couldn't be saved, or null. */
  readonly onSave: (command: Command, label: string) => string | null
  readonly onClose: () => void
}) {
  const now = view.props?.openingMarks?.[openingId]
  const [shown, setShown] = useState(!now?.hidden)
  const [right, setRight] = useState(String(now?.move?.x ?? 0))
  const [up, setUp] = useState(String(now?.move?.y ?? 0))
  const [why, setWhy] = useState<string | null>(null)
  const save = (mark: OpeningMarkPlacement | null, label: string) => {
    const refusal = onSave(openingMarksWith(model, view, openingId, mark), label)
    if (refusal) setWhy(refusal)
    else onClose()
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const entered = { x: Number(right), y: Number(up) }
    const valid = right.trim() !== '' && up.trim() !== '' && Number.isFinite(entered.x) && Number.isFinite(entered.y)
    if (shown && !valid) return setWhy('Type both distances as millimeters on paper, like 4 or -2.5.')
    // A hidden mark disables both fields. An unfinished edit mustn't block
    // hiding it or erase its last saved position.
    const move = valid ? entered : now?.move ?? { x: 0, y: 0 }
    const moved = move.x !== 0 || move.y !== 0
    save(!shown || moved ? { ...(shown ? {} : { hidden: true as const }), ...(moved ? { move } : {}) } : null, `place ${title}'s mark in ${view.name}`)
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm" data-testid="opening-mark-dialog">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{title}&apos;s mark in this view</DialogTitle>
            <DialogDescription>Changes {view.name} and the sheets it is on. Other views, and the mark in schedules, stay as they are.</DialogDescription>
          </DialogHeader>
          <FieldGroup className="gap-3">
            <Field orientation="horizontal">
              <Checkbox id="opening-mark-shown" checked={shown} onCheckedChange={(v) => { setShown(v === true); setWhy(null) }} />
              <FieldLabel htmlFor="opening-mark-shown">Show the mark</FieldLabel>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel htmlFor="opening-mark-right">Right, mm on paper</FieldLabel>
                <Input id="opening-mark-right" inputMode="decimal" value={right} disabled={!shown} onChange={(e) => setRight(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="opening-mark-up">Up, mm on paper</FieldLabel>
                <Input id="opening-mark-up" inputMode="decimal" value={up} disabled={!shown} onChange={(e) => setUp(e.target.value)} />
              </Field>
            </div>
            <FieldDescription className={why ? 'text-danger-600' : undefined} role={why ? 'alert' : undefined}>{why ?? 'From where the plan prints it by itself. Negative numbers go left and down.'}</FieldDescription>
          </FieldGroup>
          <DialogFooter>
            {now && (
              <Button type="button" variant="ghost" onClick={() => save(null, `put ${title}'s mark back in ${view.name}`)}>
                Put back
              </Button>
            )}
            <Button type="submit">Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
