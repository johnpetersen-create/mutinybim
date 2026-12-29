'use client'

import {
  isRecess, lengthText, lockedRefusal, organizationLocksForWrite, organizationLockWords, parseLengthText, recessProblems, storedCuts, unitSystemOf, WALL_CUTS_MAX,
  type ModelState, type RecessProblem, type UnitSystem, type Wall, type WallCut, type WallRecess,
} from '@permitzip/bim-kernel'
import { Alert, Button, Field, FieldHint, Input, Label } from '@permitzip/bim-ui'
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { localShortcut } from '../escape-step'
import type { SubmitCommand } from '../views-sheets/types'

/** Problems that belong to no one row, listed at most. */
const LOOSE_MAX = 6
/** The names `set_wall_cut` takes. One stored by another program can hold anything. */
const USABLE_NAME = /^[A-Za-z0-9_.-]{1,40}$/

const LENGTHS = [
  { key: 'fromMm', label: 'Start', open: "Wall's start" },
  { key: 'toMm', label: 'End', open: "Wall's end" },
  { key: 'bottomMm', label: 'Bottom', open: null },
  { key: 'topMm', label: 'Top', open: null },
  { key: 'depthMm', label: 'Depth', open: null },
] as const
type LengthKey = (typeof LENGTHS)[number]['key']
type Texts = Readonly<Record<LengthKey, string>>

/** The form for one recess: what was stored when it opened, and what the person typed since. */
interface Form {
  readonly from: WallRecess
  /** The units its lengths were written in: a bare number keeps its meaning if the model's units change. */
  readonly units: UnitSystem
  readonly face: WallRecess['face']
  readonly texts: Texts
}

/** Why the form can't be sent, and the box to look at when one is wrong. */
interface Refusal {
  readonly words: string
  readonly box?: LengthKey
}

const lengthsOf = (cut: WallRecess, units: UnitSystem): Texts => {
  const text = (mm: number | undefined): string => (mm === undefined ? '' : lengthText(mm, units))
  return { fromMm: text(cut.fromMm), toMm: text(cut.toMm), bottomMm: text(cut.bottomMm), topMm: text(cut.topMm), depthMm: text(cut.depthMm) }
}

const sameRecess = (a: WallRecess, b: WallRecess): boolean => a.face === b.face && LENGTHS.every(({ key }) => a[key] === b[key])

/** The recess as the form has it, or why a box doesn't read. A box left as it was keeps its exact stored length, not the rounded one shown. */
function typedRecess({ from, units, face, texts }: Form): Omit<WallRecess, 'id'> | Refusal {
  const shown = lengthsOf(from, units)
  const read: { -readonly [K in LengthKey]?: number } = {}
  for (const { key, label, open } of LENGTHS) {
    const text = texts[key].trim()
    const stored = from[key]
    if (text === shown[key]) {
      if (stored !== undefined) read[key] = stored
      continue
    }
    if (text === '' && open !== null) continue
    const mm = parseLengthText(text, units)
    if (mm === null || !Number.isFinite(mm)) {
      return { box: key, words: `${label}: ${text ? `"${text}" doesn't read as a length` : 'a length is needed'}. ${units === 'metric' ? 'Type millimetres or metres: 750, 0.75 m.' : `Type feet and inches: 2'-6", 30", 5 1/2".`}` }
    }
    read[key] = mm
  }
  const { fromMm, toMm, bottomMm = from.bottomMm, topMm = from.topMm, depthMm = from.depthMm } = read
  return { kind: 'recess', face, ...(fromMm === undefined ? {} : { fromMm }), ...(toMm === undefined ? {} : { toMm }), bottomMm, topMm, depthMm }
}

/** Where a recess is and how big, in two short lines. */
function recessLines(cut: WallRecess, units: UnitSystem): readonly [string, string] {
  const t = lengthsOf(cut, units)
  return [
    `${cut.face === 'left' ? 'Left' : 'Right'} face, ${t.depthMm} deep`,
    `${t.fromMm || "Wall's start"} to ${t.toMm || "wall's end"} along the wall, ${t.bottomMm} to ${t.topMm} above its foot`,
  ]
}

/** Why the wall itself takes no edit: read only, or locked. */
function wallBlocked(model: ModelState, wall: Wall, editBlocked: string | null): string | null {
  if (editBlocked !== null) return editBlocked
  const own = lockedRefusal(wall)
  if (own !== null) return `${own}.`
  const [lock] = organizationLocksForWrite(model.elements, [wall.id])
  return lock ? organizationLockWords(lock) : null
}

/** What is wrong with the recess `id`, following its name. An overlap of two is told on both. */
const problemsOf = (problems: readonly RecessProblem[], id: string): readonly string[] =>
  problems.flatMap((p) => (p.cutId === id ? [p.words] : p.otherCutId === id && p.cutId !== null ? [`overlaps recess ${p.cutId} on the same face`] : []))

interface Props {
  readonly model: ModelState
  readonly wall: Wall
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
  readonly notify: (message: string, kind?: 'info' | 'error') => void
}

/** A wall's recesses in Properties: where each is, what is wrong with it, a form to change it and a button to remove it. Nothing on a wall without any. */
export function WallRecessField({ model, wall, submit, editBlocked, notify }: Props): ReactNode {
  const [form, setForm] = useState<Form | null>(null)
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  /** Why a form closed by itself, shown under the recess it was for. */
  const [note, setNote] = useState<{ readonly id: string; readonly gone: boolean; readonly words: string } | null>(null)
  /** The recess whose form the person closed last: the keyboard goes back to its Edit button. */
  const [closed, setClosed] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  /** Whether the keyboard is in the form, its open Face list included. */
  const inForm = useRef(false)
  // A form that closed by itself takes the keyboard with it, so that goes to the list, unless the person was elsewhere.
  useLayoutEffect(() => {
    if (note && inForm.current) list.current?.focus()
  }, [note])

  const cuts = storedCuts(wall)
  const count = new Map<string, number>()
  for (const { id } of cuts) count.set(id, (count.get(id) ?? 0) + 1)
  const single = (id: string): boolean => count.get(id) === 1

  const close = () => {
    setClosed(form?.from.id ?? null)
    setForm(null)
    setRefusal(null)
  }
  if (form) {
    // Sending the form would put back what it opened with, so it goes once its own recess is another one. An edit that doesn't move this recess along the wall leaves it.
    const now = cuts.find((c) => c.id === form.from.id)
    if (!now || !isRecess(now) || !single(now.id) || !sameRecess(now, form.from)) {
      setForm(null)
      setRefusal(null)
      setNote({ id: form.from.id, gone: !now, words: `Recess ${form.from.id} was ${now ? 'changed' : 'removed'} while you were editing it, so the form closed. What you typed wasn't saved.` })
    }
  } else if (note?.gone && count.has(note.id)) setNote(null) // It is back, by an undo for example.

  const problems = wall.cuts === undefined ? [] : recessProblems(model.elements, wall)
  if (cuts.length === 0 && problems.length === 0 && note === null) return null
  const units = unitSystemOf(model)
  const blocked = wallBlocked(model, wall, editBlocked)
  // Two by one name, or one with no name: a row can't say which is meant.
  const loose = problems.filter((p) => p.cutId === null || !single(p.cutId))

  const refused = (words: string, what: string): void => {
    console.error(`[WallRecessField] ${what} refused`, { elementId: wall.id, err: words })
    setRefusal({ words })
    notify(words, 'error')
  }
  const edit = (cut: WallRecess) => {
    setForm({ from: cut, units, face: cut.face, texts: lengthsOf(cut, units) })
    setRefusal(null)
    setNote(null)
    setClosed(null)
  }
  const remove = (id: string) => {
    setNote(null)
    setClosed(null)
    const err = submit({ type: 'set_wall_cut', wallId: wall.id, cutId: id, cut: null }, `Remove recess ${id}`)
    if (err) return refused(err, 'removing a recess')
    setRefusal(null)
    list.current?.focus()
  }
  const apply = () => {
    if (!form || blocked !== null) return
    const typed = typedRecess(form)
    if ('words' in typed) return setRefusal(typed)
    if (sameRecess({ ...typed, id: form.from.id }, form.from)) return close()
    const err = submit({ type: 'set_wall_cut', wallId: wall.id, cutId: form.from.id, cut: typed }, `Change recess ${form.from.id}`)
    if (err) return refused(err, 'changing a recess')
    close()
  }

  const row = (cut: WallCut, i: number): ReactNode => {
    const { id } = cut
    const known = isRecess(cut) ? cut : null
    const [size, place] = known ? recessLines(known, units) : ['', '']
    const usable = single(id) && USABLE_NAME.test(id)
    const why = !single(id)
      ? 'Another recess has the same name, so neither can be changed here.'
      : usable ? null : "Its name has characters an edit can't use, so it can't be changed here."
    const wrong = single(id) ? problemsOf(problems, id) : []
    const editing = form?.from.id === id
    return (
      // By name, not place in the list: another recess removed above an open form mustn't rebuild it under the person's hands.
      <div key={single(id) ? id : `${i}:${id}`} role="group" aria-label={`Recess ${id}`} className="flex flex-col gap-1" data-testid="architecture-wall-recess">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 text-sm font-medium break-words">{id}</span>
          {usable && !editing ? (
            <span className="flex gap-1">
              {known ? (
                <Button type="button" size="sm" variant="outline" autoFocus={closed === id} onBlur={() => setClosed(null)} disabled={blocked !== null || form !== null} aria-label={`Edit recess ${id}`} onClick={() => edit(known)}>Edit</Button>
              ) : null}
              {/* A cut of a kind only a newer version knows is left to that version. */}
              {cut.kind === 'recess' ? (
                <Button type="button" size="sm" variant="ghost" disabled={blocked !== null || form !== null} aria-label={`Remove recess ${id}`} onClick={() => remove(id)}>Remove</Button>
              ) : null}
            </span>
          ) : null}
        </div>
        {known ? <FieldHint>{size}<br />{place}</FieldHint> : null}
        {why ? <FieldHint>{why}</FieldHint> : null}
        {wrong.length > 0 ? <Alert variant="destructive">Recess {id} {wrong.join('; it ')}.</Alert> : null}
        {editing && form ? <RecessForm form={form} blocked={blocked !== null} wrongBox={refusal?.box ?? null} onChange={(next) => { setForm(next); setRefusal(null) }} onApply={apply} onCancel={close} onFocusIn={(has) => { inForm.current = has }} /> : null}
        {editing && refusal ? <Alert id="wall-recess-refusal" variant="destructive">{refusal.words}</Alert> : null}
        {note?.id === id && single(id) ? <Alert>{note.words}</Alert> : null}
      </div>
    )
  }

  return (
    <Field ref={list} role="group" tabIndex={-1} aria-label="Recesses" className="outline-none" data-testid="architecture-wall-recesses">
      <span className="text-sm font-medium">Recesses</span>
      {cuts.slice(0, WALL_CUTS_MAX).map(row)}
      {cuts.length > WALL_CUTS_MAX ? <FieldHint>And {cuts.length - WALL_CUTS_MAX} more.</FieldHint> : null}
      {loose.length > 0 ? (
        <Alert variant="destructive">
          {loose.slice(0, LOOSE_MAX).map((p) => `${p.cutId === null ? 'One of them' : `Recess ${p.cutId}`} ${p.words}.`).join(' ')}
          {loose.length > LOOSE_MAX ? ` And ${loose.length - LOOSE_MAX} more problems. Run the model checks to see them all.` : ''}
        </Alert>
      ) : null}
      {refusal && !form ? <Alert variant="destructive">{refusal.words}</Alert> : null}
      {note && !single(note.id) ? <Alert>{note.words}</Alert> : null}
      {blocked !== null && cuts.length > 0 ? <FieldHint>{blocked}</FieldHint> : null}
    </Field>
  )
}

/** The boxes for one recess. Enter applies them all as one edit, and Esc leaves the recess as it was. */
function RecessForm({ form, blocked, wrongBox, onChange, onApply, onCancel, onFocusIn }: {
  readonly form: Form
  readonly blocked: boolean
  readonly wrongBox: LengthKey | null
  readonly onChange: (next: Form) => void
  readonly onApply: () => void
  readonly onCancel: () => void
  readonly onFocusIn: (has: boolean) => void
}): ReactNode {
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && localShortcut(e)) {
      e.stopPropagation()
      onCancel()
    }
  }
  // Going to another window blurs the box too, but it keeps its place there, so the keyboard is still in the form.
  return (
    <div className="flex flex-col gap-2 border-l-2 border-(--mutiny-border) pl-3" onKeyDown={onKey} onFocus={() => onFocusIn(true)} onBlur={(e) => { if (document.activeElement !== e.target) onFocusIn(false) }} data-testid="architecture-wall-recess-form">
      <div className="flex items-center gap-2">
        <Label htmlFor="wall-recess-face" className="w-16 shrink-0">Face</Label>
        <Select value={form.face} disabled={blocked} onValueChange={(face) => { if (face === 'left' || face === 'right') onChange({ ...form, face }) }}>
          <SelectTrigger id="wall-recess-face" autoFocus aria-describedby="wall-recess-help"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="left">Left</SelectItem>
            <SelectItem value="right">Right</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {LENGTHS.map(({ key, label, open }) => (
        <div key={key} className="flex items-center gap-2">
          <Label htmlFor={`wall-recess-${key}`} className="w-16 shrink-0">{label}</Label>
          <Input id={`wall-recess-${key}`} className="h-8 w-32" value={form.texts[key]} disabled={blocked} placeholder={open ?? undefined} aria-invalid={wrongBox === key} aria-describedby={wrongBox === key ? 'wall-recess-refusal wall-recess-help' : 'wall-recess-help'}
            onChange={(e) => onChange({ ...form, texts: { ...form.texts, [key]: e.target.value } })}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              onApply()
            }} />
        </div>
      ))}
      <FieldHint id="wall-recess-help">
        Left and right are as you look from the wall&apos;s start to its end. Start and End are measured from the wall&apos;s start; leave one empty and the recess runs to that end of the wall. Bottom and Top are measured from the wall&apos;s foot.
      </FieldHint>
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={blocked} onClick={onApply}>Apply</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}
