'use client'

import { elementClass, elementsOfKind, quantityValues, type BimElement, type ModelState, type ParamValue } from '@permitzip/bim-kernel'
import { beamCamberInches, deckOf, deckSpanCommand, deckStatement, enteredText, footingCandidates, footingFor, hasKeySide, isBareDeck, isSlabOnDeck, KEY_SIDE_KEY, N_PER_KIP, SLAB_TYPE_KEYS, slabAnnotationStyle, slabTypeMark, STRUCTURAL_ANNOTATION_HINTS_KEY, structuralAnnotationOf, type DeckStatement, type TosReference } from '@permitzip/bim-pack-structural/annotation'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { NativeSelect } from '@permitzip/bim-ui'
import { Alert, AlertDescription } from '../../ui/alert'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Separator } from '../../ui/separator'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'
import type { SubmitCommand } from '../views-sheets/types'

/**
 * What a structural beam or column prints on a framing plan, set from the Inspector with no scripts: which beam
 * ends are moment connections (a checkbox each), the reaction at each end, the stud count, a grade note you type,
 * which reference TOS the beam is measured from, and, for a column, the footing and base plate its annotation reads.
 * Each control writes the member's own value through `set_element_values`, so undo, redo, save and reload cover it.
 */

const AUTO = '__auto__'
const MIXED = '__mixed__'

const CLEAR_CAMBER: Record<string, null> = Object.fromEntries(Object.keys(quantityValues('struct.camber', 1, 'mm')).map((k) => [k, null]))

/** Inches as typed: 3/4, 1 1/4, 0.75, 3/4". Null when it doesn't read as one. */
export function readInches(typed: string): number | null {
  const m = /^(?:(\d+(?:\.\d+)?)|(?:(\d+)[\s-]+)?(\d+)\/([1-9]\d*))\s*(?:"|in\.?)?$/.exec(typed.trim())
  if (!m) return null
  return m[1] !== undefined ? Number(m[1]) : Number(m[2] ?? 0) + Number(m[3]) / Number(m[4])
}

interface Props {
  readonly model: ModelState
  readonly selectedIds: readonly string[]
  readonly canEdit: boolean
  readonly onSubmit: SubmitCommand
}

const valuesOf = (el: BimElement): Readonly<Record<string, unknown>> => (el as { readonly values?: Readonly<Record<string, unknown>> }).values ?? {}

/** The steel beams and columns in a selection, by the class the Structural add-on gives them. */
export function annotatableMembers(model: ModelState, selectedIds: readonly string[]): { readonly beams: readonly BimElement[]; readonly columns: readonly BimElement[] } {
  const beams: BimElement[] = []
  const columns: BimElement[] = []
  for (const id of new Set(selectedIds)) {
    const el = model.elements[id]
    if (!el || ('deleted' in el && el.deleted)) continue
    const classId = elementClass(model.elements, el)
    if (el.kind === 'beam' && classId === 'struct.beam_steel') beams.push(el)
    else if (el.kind === 'column' && classId?.startsWith('struct.column')) columns.push(el)
  }
  return { beams, columns }
}

/** What one stored value is across a selection: one shared value, mixed, or unset on all. */
export function commonValue(members: readonly BimElement[], key: string): { readonly state: 'common'; readonly value: unknown } | { readonly state: 'mixed' } | { readonly state: 'unset' } {
  const seen = members.map((m) => valuesOf(m)[key])
  if (seen.every((v) => v === undefined)) return { state: 'unset' }
  const first = seen[0]
  return seen.every((v) => v === first) ? { state: 'common', value: first } : { state: 'mixed' }
}

/** Every reference on every view of the model, so a beam can be told which one it is measured from. */
export function tosReferencesOf(model: ModelState): readonly { readonly viewName: string; readonly reference: TosReference }[] {
  const out: { viewName: string; reference: TosReference }[] = []
  for (const el of elementsOfKind(model.elements, 'view')) {
    const record = structuralAnnotationOf((el.props as Record<string, unknown> | undefined)?.[STRUCTURAL_ANNOTATION_HINTS_KEY])
    for (const reference of record?.references ?? []) out.push({ viewName: el.name, reference })
  }
  return out
}

function ValueInput({ id, label, description, placeholder, value, disabled, onApply, onClear, inputMode, clearable = true }: { readonly id: string; readonly label: string; readonly description?: string; readonly placeholder: string; readonly value: string; readonly disabled: boolean; readonly onApply: (text: string) => void; readonly onClear: () => void; readonly inputMode?: 'decimal' | 'numeric' | 'text'; readonly clearable?: boolean }): ReactNode {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex items-center gap-2">
        <Input id={id} value={draft} placeholder={placeholder} inputMode={inputMode ?? 'text'} disabled={disabled} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') onApply(draft) }} onBlur={() => { if (draft !== value) onApply(draft) }} />
        {clearable ? <Button type="button" size="sm" variant="ghost" disabled={disabled || (value === '' && draft === '')} onClick={() => { setDraft(''); onClear() }}>Clear</Button> : null}
      </div>
      {description ? <FieldDescription>{description}</FieldDescription> : null}
    </Field>
  )
}

/** Which way a deck runs: its plan symbol's lines and the way it carries load are one stored direction. */
function DeckDirection({ model, deck, canEdit, onSubmit }: { readonly model: ModelState; readonly deck: NonNullable<ReturnType<typeof deckOf>>; readonly canEdit: boolean; readonly onSubmit: SubmitCommand }): ReactNode {
  const [problem, setProblem] = useState<string | null>(null)
  const span = deck.placement.spanDirectionDeg
  const turned = span === undefined ? null : ((span % 180) + 180) % 180
  const turn = (deg: number, label: string) => {
    const command = deckSpanCommand(deck, deg)
    if (command) setProblem(onSubmit(command, label))
  }
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Deck tag" data-testid="structural-deck-direction">
      <Separator />
      <Field>
        <FieldLabel>Deck direction</FieldLabel>
        <ToggleGroup type="single" variant="outline" size="sm" value={turned === 0 ? 'horizontal' : turned === 90 ? 'vertical' : ''} disabled={!canEdit} onValueChange={(v) => { if (v === 'horizontal') turn(0, 'Run the deck horizontally'); else if (v === 'vertical') turn(90, 'Run the deck vertically') }}>
          <ToggleGroupItem value="horizontal">Horizontal</ToggleGroupItem>
          <ToggleGroupItem value="vertical">Vertical</ToggleGroupItem>
        </ToggleGroup>
      </Field>
      <ValueInput id="struct-deck-angle" label="Angle (degrees)" placeholder="Not set" value={turned === null ? '' : String(Math.round(turned * 100) / 100)} disabled={!canEdit} inputMode="decimal" clearable={false}
        description="0 runs left to right on the plan, 90 runs up it. The deck's supports and loads follow this direction too."
        onApply={(v) => {
          const n = Number(v.trim())
          if (v.trim() === '' || !Number.isFinite(n) || Math.abs(n) > 360) return setProblem('The angle is a number of degrees from -360 to 360.')
          turn(n, 'Turn the deck')
        }}
        onClear={() => undefined} />
      {DECK_FIELDS.map(({ key, label, placeholder }) => (
        <ValueInput key={key} id={`struct-${key}`} label={label} placeholder={placeholder} value={enteredText(model.elements, deck, key)} disabled={!canEdit}
          onApply={(v) => setProblem(onSubmit({ type: 'set_element_values', elementIds: [deck.id], values: { [key]: v.trim() === '' ? null : v.trim() } }, `Set the ${label.toLowerCase()}`))}
          onClear={() => setProblem(onSubmit({ type: 'set_element_values', elementIds: [deck.id], values: { [key]: null } }, `Clear the ${label.toLowerCase()}`))} />
      ))}
      <FieldDescription>
        {isSlabOnDeck(deck)
          ? 'The slab note names this deck. A blank line shows where the profile goes until you enter it.'
          : !isBareDeck(model.elements, deck)
          ? 'These values stay on the deck. Only bare steel decks show the profile and gauge in a plan note.'
          : deck.classId === 'struct.roof_deck'
            ? 'A bare roof deck shows a blank line on the plan until you describe it.'
            : 'Enter a profile, gauge, type or instruction to show the floor deck note on the plan.'}
      </FieldDescription>
      {problem ? <Alert variant="destructive" role="alert"><AlertDescription>{problem}</AlertDescription></Alert> : null}
    </section>
  )
}

/** Which way a column's or a foundation's leader goes. Automatic turns it clear of the keys around it. */
function KeySideField({ model, elements, canEdit, onSubmit }: { readonly model: ModelState; readonly elements: readonly BimElement[]; readonly canEdit: boolean; readonly onSubmit: SubmitCommand }): ReactNode {
  const [problem, setProblem] = useState<string | null>(null)
  const sides = new Set(elements.map((el) => enteredText(model.elements, el, KEY_SIDE_KEY)))
  const [first = ''] = sides
  return (
    <Field data-testid="structural-key-side">
      <FieldLabel htmlFor="struct-key-side">Tag side</FieldLabel>
      <NativeSelect id="struct-key-side" value={sides.size > 1 ? MIXED : first} disabled={!canEdit} onChange={(e) => {
        if (e.target.value === MIXED) return
        setProblem(onSubmit({ type: 'set_element_values', elementIds: elements.map((el) => el.id), values: { [KEY_SIDE_KEY]: e.target.value || null } }, 'Turn the tag'))
      }}>
        {sides.size > 1 ? <option value={MIXED}>Mixed</option> : null}
        <option value="">Automatic, clear of other tags</option>
        <option value="up_left">Up and left</option>
        <option value="up_right">Up and right</option>
        <option value="down_left">Down and left</option>
        <option value="down_right">Down and right</option>
      </NativeSelect>
      {problem ? <Alert variant="destructive" role="alert"><AlertDescription>{problem}</AlertDescription></Alert> : null}
    </Field>
  )
}

const DECK_FIELDS = [
  { key: 'struct.deck_profile', label: 'Deck profile', placeholder: '1.5B' },
  { key: 'struct.deck_gauge', label: 'Deck gauge', placeholder: '22' },
  { key: 'struct.deck_type', label: 'Deck type', placeholder: 'None' },
  { key: 'struct.deck_reference', label: 'General notes sheet', placeholder: 'S0.02' },
  { key: 'struct.deck_instructions', label: 'Added instruction', placeholder: 'None' },
] as const

const SLAB_CHOICES = [
  { key: SLAB_TYPE_KEYS.rebarDirection, label: 'Bar direction', options: [['EW', 'Each way'], ['N-S', 'N-S'], ['E-W', 'E-W']] },
  { key: SLAB_TYPE_KEYS.rebarLayer, label: 'Bar layer', options: [['top', 'Top'], ['bottom', 'Bottom'], ['both', 'Top and bottom']] },
  { key: SLAB_TYPE_KEYS.onGrade, label: 'On grade', options: [['yes', 'Yes'], ['no', 'No']] },
] as const

/** What a slab is, as somebody states it. Only "on metal deck" keeps it a slab; bare deck changes its class. */
const SLAB_IS: readonly (readonly [DeckStatement, string])[] = [['slab_on_deck', 'Concrete slab on metal deck'], ['roof_deck', 'Bare steel roof deck'], ['floor_deck', 'Bare steel floor deck']]

/** What a slab's plan note prints and which of its forms it takes. Each control writes this slab; what it leaves alone comes from its type. */
function SlabNote({ model, slab, canEdit, onSubmit }: { readonly model: ModelState; readonly slab: BimElement; readonly canEdit: boolean; readonly onSubmit: SubmitCommand }): ReactNode {
  const [problem, setProblem] = useState<string | null>(null)
  const set = (key: string, value: ParamValue | null, what: string) => setProblem(onSubmit({ type: 'set_element_values', elementIds: [slab.id], values: { [key]: value } }, `Set the slab's ${what}`))
  const read = (key: string) => enteredText(model.elements, slab, key)
  const spacing = Number(read(SLAB_TYPE_KEYS.rebarSpacingMm))
  const word = (key: string, label: string, placeholder: string, description?: string) => (
    <ValueInput id={key} label={label} placeholder={placeholder} value={read(key)} disabled={!canEdit} {...(description ? { description } : {})}
      onApply={(v) => set(key, v.trim() === '' ? null : v.trim(), label.toLowerCase())} onClear={() => set(key, null, label.toLowerCase())} />
  )
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Slab tag" data-testid="structural-slab-note">
      <Separator />
      <Field>
        <FieldLabel>Slab tag</FieldLabel>
        <ToggleGroup type="single" variant="outline" size="sm" value={slabAnnotationStyle(model.elements, slab)} disabled={!canEdit} onValueChange={(v) => { if (v) set(SLAB_TYPE_KEYS.annotation, v, 'tag') }}>
          <ToggleGroupItem value="note">Full note</ToggleGroupItem>
          <ToggleGroupItem value="short">Short note</ToggleGroupItem>
          {slabTypeMark(model.elements, slab) ? <ToggleGroupItem value="mark">Type mark</ToggleGroupItem> : null}
        </ToggleGroup>
      </Field>
      <Field>
        <FieldLabel htmlFor="struct-slab-is">This slab is</FieldLabel>
        <NativeSelect id="struct-slab-is" value={isSlabOnDeck(slab) ? 'slab_on_deck' : ''} disabled={!canEdit} onChange={(e) => {
          const to = SLAB_IS.find(([as]) => as === e.target.value)
          if (!to) return set(SLAB_TYPE_KEYS.onDeck, null, 'deck')
          const said = deckStatement(model.elements, slab, to[0])
          if ('refused' in said) return setProblem(`This slab ${said.refused}.`)
          if (said.command) setProblem(onSubmit(said.command, `Make it a ${to[1].toLowerCase()}`))
        }}>
          <option value="">A slab</option>
          {SLAB_IS.map(([as, name]) => <option key={as} value={as}>{name}</option>)}
        </NativeSelect>
        <FieldDescription>To note its metal deck, say what it is. It keeps its shape, thickness and values.</FieldDescription>
      </Field>
      {word(SLAB_TYPE_KEYS.rebarSize, 'Bar size', '#5')}
      <ValueInput id={SLAB_TYPE_KEYS.rebarSpacingMm} label="Bar spacing (inches)" placeholder="12" value={spacing > 0 ? String(Math.round((spacing / 25.4) * 1000) / 1000) : ''} disabled={!canEdit} inputMode="decimal"
        description="The note shows a blank line until the bar size and spacing are both entered."
        onApply={(v) => {
          if (v.trim() === '') return set(SLAB_TYPE_KEYS.rebarSpacingMm, null, 'bar spacing')
          const inches = readInches(v)
          if (!inches) return setProblem('The bar spacing is inches, such as 12 or 10 1/2.')
          set(SLAB_TYPE_KEYS.rebarSpacingMm, inches * 25.4, 'bar spacing')
        }}
        onClear={() => set(SLAB_TYPE_KEYS.rebarSpacingMm, null, 'bar spacing')} />
      {SLAB_CHOICES.map(({ key, label, options }) => (
        <Field key={key}>
          <FieldLabel htmlFor={key}>{label}</FieldLabel>
          <NativeSelect id={key} value={read(key)} disabled={!canEdit} onChange={(e) => set(key, e.target.value === '' ? null : e.target.value, label.toLowerCase())}>
            <option value="">{key === SLAB_TYPE_KEYS.onGrade ? 'From the model' : 'Not set'}</option>
            {options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
          </NativeSelect>
        </Field>
      ))}
      {word(SLAB_TYPE_KEYS.reference, 'General notes sheet', 'S0.00')}
      {word(SLAB_TYPE_KEYS.notes, 'Own wording after the reinforcement', 'Standard wording', 'Takes the place of the standard subgrade and vapor retarder wording in the full note.')}
      {word(SLAB_TYPE_KEYS.customNote, 'Added instruction', 'None')}
      {problem ? <Alert variant="destructive" role="alert"><AlertDescription>{problem}</AlertDescription></Alert> : null}
    </section>
  )
}

export function StructuralAnnotationControls({ model, selectedIds, canEdit, onSubmit }: Props): ReactNode {
  const { beams, columns } = useMemo(() => annotatableMembers(model, selectedIds), [model, selectedIds])
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => setProblem(null), [selectedIds])
  const deck = selectedIds.length === 1 && selectedIds[0] !== undefined ? deckOf(model.elements[selectedIds[0]]) : null
  const slab = selectedIds.length === 1 && selectedIds[0] !== undefined ? model.elements[selectedIds[0]] : undefined
  if (slab?.kind === 'slab' && (!deck || isSlabOnDeck(slab))) return (
    <>
      <SlabNote key={slab.id} model={model} slab={slab} canEdit={canEdit} onSubmit={onSubmit} />
      {deck ? <DeckDirection key={`${deck.id}-deck`} model={model} deck={deck} canEdit={canEdit} onSubmit={onSubmit} /> : null}
    </>
  )
  if (deck) return <DeckDirection key={deck.id} model={model} deck={deck} canEdit={canEdit} onSubmit={onSubmit} />
  const turning = selectedIds.flatMap((id) => { const el = model.elements[id]; return el && hasKeySide(el) ? [el] : [] })
  const side = turning.length > 0 ? <KeySideField model={model} elements={turning} canEdit={canEdit} onSubmit={onSubmit} /> : null
  if (beams.length === 0 && columns.length === 0) return side

  const write = (members: readonly BimElement[], values: Record<string, ParamValue | null>, label: string) => {
    const ids = members.map((m) => m.id)
    setProblem(onSubmit({ type: 'set_element_values', elementIds: ids, values }, `${label} for ${ids.length} member${ids.length === 1 ? '' : 's'}`))
  }
  const text = (members: readonly BimElement[], key: string): string => {
    const c = commonValue(members, key)
    return c.state === 'common' && typeof c.value === 'string' ? c.value : ''
  }
  const typed = (members: readonly BimElement[], key: string, label: string) => ({
    onApply: (value: string) => (value.trim() === '' ? write(members, { [key]: null }, `Clear ${label}`) : write(members, { [key]: value.trim() }, `Set ${label}`)),
    onClear: () => write(members, { [key]: null }, `Clear ${label}`),
  })

  const momentBox = (end: 'start' | 'end') => {
    const key = end === 'start' ? 'struct.connection_start' : 'struct.connection_end'
    const c = commonValue(beams, key)
    const checked: boolean | 'indeterminate' = c.state === 'mixed' ? 'indeterminate' : c.state === 'common' && c.value === 'moment'
    const id = `struct-moment-${end}`
    return (
      <div className="flex items-center gap-2">
        <Checkbox id={id} checked={checked} disabled={!canEdit} onCheckedChange={(next) => write(beams, { [key]: next === true ? 'moment' : 'shear' }, `Set the ${end} end ${next === true ? 'to a moment connection' : 'to a shear connection'}`)} />
        <Label htmlFor={id}>Moment connection — {end === 'start' ? 'Start' : 'End'}</Label>
      </div>
    )
  }

  const kips = (members: readonly BimElement[], key: string): string => {
    const c = commonValue(members, key)
    return c.state === 'common' && typeof c.value === 'number' ? String(Math.round((c.value / N_PER_KIP) * 100) / 100) : ''
  }
  const kipsApply = (key: string, label: string) => ({
    onApply: (value: string) => {
      const trimmed = value.trim()
      if (trimmed === '') return write(beams, { [key]: null }, `Clear ${label}`)
      const n = Number(trimmed)
      if (!Number.isFinite(n) || n < 0) return setProblem(`${label} is a number of kips, zero or more. Leave it empty if it isn't known.`)
      write(beams, { [key]: Math.round(n * N_PER_KIP * 1000) / 1000 }, `Set ${label}`)
    },
    onClear: () => write(beams, { [key]: null }, `Clear ${label}`),
  })

  const refs = tosReferencesOf(model)
  const refValue = ((): string => {
    const c = commonValue(beams, 'struct.tos_reference')
    return c.state === 'mixed' ? MIXED : c.state === 'common' && typeof c.value === 'string' ? c.value : AUTO
  })()

  const studsText = ((): string => {
    const c = commonValue(beams, 'struct.stud_count')
    return c.state === 'common' && typeof c.value === 'number' ? String(c.value) : ''
  })()

  const cambers = beams.map((b) => beamCamberInches(model.elements, b))
  const camberText = typeof cambers[0] === 'number' && cambers.every((c) => c === cambers[0]) ? String(Math.round(cambers[0] * 1000) / 1000) : ''

  const single = columns.length === 1 && beams.length === 0 ? columns[0] : undefined
  const choice = single ? footingFor(model, single) : null
  const candidates = single ? footingCandidates(model, single.id) : []
  const footingLabel = (id: string): string => {
    const f = model.elements[id]
    const mark = f ? (typeof valuesOf(f).mark === 'string' ? (valuesOf(f).mark as string) : '') : ''
    return mark ? `${mark} (${id})` : id
  }

  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Structural annotation" data-testid="structural-annotation-controls">
      <Separator />
      {side}
      <h3 className="text-sm font-medium">Structural annotation</h3>
      <p className="text-xs text-muted-foreground">What this member prints on a framing plan. Each value is yours: nothing here is calculated, and an empty box prints nothing.</p>
      <FieldGroup className="gap-3">
        {beams.length > 0 ? (
          <>
            <div className="flex flex-col gap-2" data-testid="structural-moment-connections">
              {momentBox('start')}
              {momentBox('end')}
              <p className="text-xs text-muted-foreground">A checked end draws the moment triangle there. Unchecked ends draw nothing; nothing is guessed from where members meet.</p>
            </div>
            <ValueInput id="struct-reaction-start" label="Reaction at the start end (kips)" placeholder={commonValue(beams, 'struct.reaction_start').state === 'mixed' ? 'Mixed' : 'Unknown'} value={kips(beams, 'struct.reaction_start')} disabled={!canEdit} inputMode="decimal" {...kipsApply('struct.reaction_start', 'the start reaction')} />
            <ValueInput id="struct-reaction-end" label="Reaction at the end end (kips)" placeholder={commonValue(beams, 'struct.reaction_end').state === 'mixed' ? 'Mixed' : 'Unknown'} value={kips(beams, 'struct.reaction_end')} disabled={!canEdit} inputMode="decimal" description="Enter a value you know, from your own check or a verified analysis. Empty is unknown, not zero." {...kipsApply('struct.reaction_end', 'the end reaction')} />
            <ValueInput id="struct-studs" label="Shear studs" placeholder="Unspecified" value={studsText} disabled={!canEdit} inputMode="numeric"
              onApply={(v) => {
                const t = v.trim()
                if (t === '') return write(beams, { 'struct.stud_count': null }, 'Clear the stud count')
                const n = Number(t)
                if (!Number.isInteger(n) || n <= 0) return setProblem('The stud count is a whole number above zero. Leave it empty if unspecified.')
                write(beams, { 'struct.stud_count': n }, 'Set the stud count')
              }}
              onClear={() => write(beams, { 'struct.stud_count': null }, 'Clear the stud count')} />
            <ValueInput id="struct-camber" label="Camber (inches)" placeholder="None" value={camberText} disabled={!canEdit} inputMode="decimal"
              onApply={(v) => {
                const t = v.trim()
                if (t === '') return write(beams, CLEAR_CAMBER, 'Clear the camber')
                const inches = readInches(t)
                if (inches === null) return setProblem('The camber is inches, such as 3/4, 1 1/4 or 0.75. Leave it empty for none.')
                write(beams, quantityValues('struct.camber', inches * 25.4, 'mm'), 'Set the camber')
              }}
              onClear={() => write(beams, CLEAR_CAMBER, 'Clear the camber')} />
            <Field>
              <FieldLabel htmlFor="struct-tos-reference">Top of steel is measured from</FieldLabel>
              <NativeSelect id="struct-tos-reference" value={refValue} disabled={!canEdit} onChange={(e) => write(beams, { 'struct.tos_reference': e.target.value === AUTO ? null : e.target.value }, 'Choose the TOS reference')}>
                {refValue === MIXED ? <option value={MIXED} disabled>Mixed</option> : null}
                <option value={AUTO}>The plan decides</option>
                {refs.map(({ viewName, reference }) => <option key={`${viewName}:${reference.id}`} value={reference.id}>{reference.label ? `${reference.label} (${viewName})` : `${reference.id} (${viewName})`}</option>)}
              </NativeSelect>
              <FieldDescription>Choose one for a beam that crosses regions or sits where two references apply. Otherwise the plan decides, and prints no offset where it can't.</FieldDescription>
            </Field>
          </>
        ) : null}
        <ValueInput id="struct-grade-note" label="Special grade note" placeholder="None" value={text([...beams, ...columns], 'struct.grade_note')} disabled={!canEdit} description="Typed by you, for example 65 KSI. It prints under a beam, or after a column's base plate. Not the engineering grade, and never filled in for you." {...typed([...beams, ...columns], 'struct.grade_note', 'the grade note')} />
        {single ? (
          <>
            <Field>
              <FieldLabel htmlFor="struct-footing">Footing under this column</FieldLabel>
              <NativeSelect id="struct-footing" value={text(columns, 'struct.footing') || AUTO} disabled={!canEdit} onChange={(e) => write(columns, { 'struct.footing': e.target.value === AUTO ? null : e.target.value }, 'Choose the footing')}>
                <option value={AUTO}>{choice?.kind === 'ok' && choice.how === 'geometry' ? `Directly under it: ${footingLabel(choice.footingId)}` : 'Directly under it'}</option>
                {candidates.map((f) => <option key={f.id} value={f.id}>{footingLabel(f.id)}</option>)}
              </NativeSelect>
              {choice?.kind === 'ambiguous' ? <Alert role="status"><AlertDescription>Two or more footings are under this column. Pick the one it stands on.</AlertDescription></Alert> : null}
              {choice?.kind === 'none' ? <FieldDescription>No footing is under this column.</FieldDescription> : null}
              {choice?.kind === 'named_missing' ? <Alert variant="destructive" role="alert"><AlertDescription>The footing named here is no longer in the model. Pick another, or choose Directly under it.</AlertDescription></Alert> : null}
            </Field>
            <ValueInput id="struct-base-plate" label="Base plate mark" placeholder="None" value={text(columns, 'struct.base_plate')} disabled={!canEdit} {...typed(columns, 'struct.base_plate', 'the base plate mark')} />
            <ValueInput id="struct-base-plate-size" label="Base plate size" placeholder="None" value={text(columns, 'struct.base_plate_size')} disabled={!canEdit} {...typed(columns, 'struct.base_plate_size', 'the base plate size')} />
            <ValueInput id="struct-base-note" label="Comment after the base plate" placeholder="None" value={text(columns, 'struct.base_note')} disabled={!canEdit} {...typed(columns, 'struct.base_note', 'the foundation note')} />
          </>
        ) : null}
      </FieldGroup>
      {problem ? <Alert variant="destructive" role="alert"><AlertDescription>{problem}</AlertDescription></Alert> : null}
    </section>
  )
}
