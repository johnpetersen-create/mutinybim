// SPDX-License-Identifier: Apache-2.0
'use client'

import { useEffect, useMemo, useState } from 'react'
import { EyeOff } from 'lucide-react'
import { disciplineLabel, hidesUnidentified, isRegisteredDiscipline, showOnlyOf, unidentifiedCount, type ModelState, type ViewElement, type ViewProps } from '@permitzip/bim-kernel'
import { withDefaultModelStatePacks } from '@permitzip/bim-kernel/packs'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Checkbox } from '../../ui/checkbox'
import { Field, FieldContent, FieldDescription, FieldLabel } from '../../ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { TooltipHint } from '../../ui/tooltip'
import { useLinkedUnidentified } from '../linked-display/linked-show-only'
import { viewDisciplineChoices } from './ViewPropertyFields'

const EVERYTHING = 'all'
/** A template that leaves the choice to each view. */
const OWN = 'own'

const inModel = <R,>(model: ModelState | null | undefined, fn: () => R): R => (model ? withDefaultModelStatePacks(model, fn) : fn())

/** What a view shows only, as people say it; null for everything. */
export function showOnlyLabel(model: ModelState | null | undefined, props: ViewProps | undefined): string | null {
  const only = showOnlyOf(props)
  return only && inModel(model, () => only.map((id) => (isRegisteredDiscipline(id) ? disciplineLabel(id) : `${disciplineLabel(id)} (not in this model's add-ons)`)).join(', '))
}

/** Which discipline's objects a view, or a view template, shows. One here; a script can name several. */
export function ShowOnlyField({ id, model, props, disabled, hint, forTemplate = false, className, onChange }: {
  readonly id: string
  readonly model?: ModelState | null
  readonly props: ViewProps
  readonly disabled: boolean
  /** Why it can't be changed here. */
  readonly hint?: string | null
  readonly forTemplate?: boolean
  readonly className?: string
  readonly onChange: (showOnlyDisciplines: string[]) => void
}) {
  const { choices, value } = useMemo(() => inModel(model, () => {
    const only = showOnlyOf(props), label = showOnlyLabel(model, props)
    const value = only ? only.join(' ') : forTemplate && !props.showOnlyDisciplines?.length ? OWN : EVERYTHING
    const rows = [
      ...(forTemplate ? [{ value: OWN, label: 'Each view’s own' }] : []),
      { value: EVERYTHING, label: 'Everything' },
      ...viewDisciplineChoices().filter((row) => row.value !== EVERYTHING),
    ]
    // Several, or one whose add-on is off, so the field never reads blank.
    return { value, choices: label === null || rows.some((row) => row.value === value) ? rows : [...rows, { value, label }] }
  }), [model, props, forTemplate])
  return (
    <Field className={className}>
      <FieldLabel className={forTemplate ? undefined : 'text-xs'} htmlFor={id}>Show only</FieldLabel>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== value) onChange(next === OWN || (next === EVERYTHING && !forTemplate) ? [] : [next])
        }}
      >
        <SelectTrigger id={id} size="sm" data-testid={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {choices.map((row) => (
              <SelectItem key={row.value} value={row.value}>
                {row.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {hint && <FieldDescription className="col-span-full text-xs">{hint}</FieldDescription>}
    </Field>
  )
}

/** An edit within this long of the last one is the same stretch of work. */
const PAUSE_MS = 400
/** How long counting may hold up a click. */
const COUNT_MS = 8
/** With no number by now, as while edits keep coming, the box shows without one: somebody may want to turn it off. */
const WAIT_MS = 2000

/** How many there are; null when that isn't known, as while a linked model isn't loaded or counting takes long. */
type Unidentified = number | null | 'counting'

/**
 * How many objects of the model and of these linked models nothing says whose they are, while a view shows some disciplines
 * only. Counted when editing pauses, a little at a time, so that a click never waits for it; the next edit starts it over.
 * The last number stays until then.
 */
export function useUnidentified(model: ModelState | null | undefined, props: ViewProps, referenceIds: readonly string[]): Unidentified {
  const linked = useLinkedUnidentified(model?.modelId, referenceIds), asked = showOnlyOf(props) !== null
  const [own, setOwn] = useState<{ readonly modelId: string; readonly count: number } | null>(null)
  const [late, setLate] = useState(false), modelId = model?.modelId
  useEffect(() => {
    if (!asked || !modelId) return
    const timer = setTimeout(() => setLate(true), WAIT_MS)
    return () => {
      clearTimeout(timer)
      setLate(false)
    }
  }, [asked, modelId])
  useEffect(() => {
    if (!asked || !model) return
    const counting = unidentifiedCount(model.elements)
    const count = () => {
      const until = performance.now() + COUNT_MS
      const at = inModel(model, () => {
        let step = counting.next()
        while (!step.done && performance.now() < until) step = counting.next()
        return step
      })
      if (at.done) setOwn({ modelId: model.modelId, count: at.value })
      else timer = setTimeout(count)
    }
    let timer = setTimeout(count, PAUSE_MS)
    return () => clearTimeout(timer)
  }, [asked, model])
  if (!asked || !model) return null
  if (own?.modelId !== model.modelId) return late ? null : 'counting'
  return linked === null ? null : own.count + linked
}

/** Beside Show only: whether objects nothing says whose they are show too. Not there when there are none to hide. */
export function UnidentifiedField({ id, props, count = null, disabled, hint, onChange }: {
  readonly id: string
  readonly props: ViewProps
  readonly count?: Unidentified
  readonly disabled: boolean
  /** Why it can't be changed here. */
  readonly hint?: string | null
  readonly onChange: (showOnlyUnidentified: boolean) => void
}) {
  const hides = hidesUnidentified(props)
  if (showOnlyOf(props) === null || (!hides && (count === 0 || count === 'counting'))) return null
  return (
    <Field orientation="horizontal">
      <Checkbox id={id} data-testid={id} checked={!hides} disabled={disabled} onCheckedChange={(v) => onChange(v === true)} />
      <FieldContent>
        <TooltipHint text="Nothing says whose work these are, so they show whichever discipline you pick. The number is for the whole model and the linked files this view shows, not only what is in the view.">
          <FieldLabel htmlFor={id} className="font-normal">
            Objects with no clear discipline{typeof count === 'number' ? ` (${count.toLocaleString('en-US')})` : ''}
          </FieldLabel>
        </TooltipHint>
        {hint && <FieldDescription className="text-xs">{hint}</FieldDescription>}
      </FieldContent>
    </Field>
  )
}

/** Says a view leaves objects out, above the sections a person can fold away, so nobody prints it unaware. */
export function ShowOnlyNotice({ model, view, props, templateName, unidentified = null }: {
  readonly model?: ModelState | null
  readonly view: ViewElement
  readonly props: ViewProps
  /** The view template that holds the setting. */
  readonly templateName: string | null
  /** How many objects have no clear discipline. */
  readonly unidentified?: Unidentified
}) {
  const label = useMemo(() => showOnlyLabel(model, props), [model, props])
  if (label === null || view.viewType === 'schedule' || view.viewType === 'chart' || view.viewType === 'detail' || props.diagram) return null
  return (
    <Alert role="status" data-testid="view-shows-only">
      <EyeOff aria-hidden />
      <AlertTitle>Shows only {label}</AlertTitle>
      <AlertDescription className="text-xs">
        Other disciplines’ objects are left out, on screen and in print.{' '}
        {hidesUnidentified(props) ? `So are objects with no clear discipline${typeof unidentified === 'number' ? ` (${unidentified.toLocaleString('en-US')})` : ''}.` : 'An object with no clear discipline still shows.'}
        {templateName !== null && ` Set by view template “${templateName}”.`}
      </AlertDescription>
    </Alert>
  )
}
