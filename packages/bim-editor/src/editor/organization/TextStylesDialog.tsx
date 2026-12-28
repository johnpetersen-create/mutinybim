'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { TEXT_STYLE_BACKGROUNDS, TEXT_STYLE_ROLES, organizationOf, type ModelState, type TextStyleBackground, type TextStyleEntry, type TextStyleRole } from '@permitzip/bim-kernel'
import { Alert, AlertDescription } from '../../ui/alert'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { cn } from '../../ui/cn'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '../../ui/field'
import { Input } from '../../ui/input'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '../../ui/item'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'
import { newId, type SubmitCommand } from '../views-sheets/types'
import { TextStylePreview } from './TextStylePreview'

const ROLE_LABEL: Record<TextStyleRole, string> = {
  part_mark: 'Device and equipment marks',
  link_label: 'Home runs and switch legs',
  tag: 'Tags',
  dimension: 'Dimensions',
  note: 'General notes and callouts',
  space_label: 'Room and space names',
  view_title: 'View titles on sheets',
}

/** The same uses, short enough for the list. */
const ROLE_SHORT: Record<TextStyleRole, string> = {
  part_mark: 'marks',
  link_label: 'home runs',
  tag: 'tags',
  dimension: 'dimensions',
  note: 'notes',
  space_label: 'room names',
  view_title: 'view titles',
}

const STANDARD_FONT = 'standard'
const FONT_CHOICES: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
  { value: STANDARD_FONT, label: 'Helvetica (standard)' },
  { value: 'Arial', label: 'Arial' },
  { value: 'Times New Roman', label: 'Times New Roman' },
  { value: 'Courier New', label: 'Courier New' },
]

const BACKGROUND_LABEL: Record<TextStyleBackground, string> = { transparent: 'Transparent', opaque: 'Opaque' }

const LETTERS = [
  { key: 'bold', label: 'Bold' },
  { key: 'italic', label: 'Italic' },
  { key: 'uppercase', label: 'All caps' },
] as const

const HEIGHT_MM = { min: 1.2, max: 20 }
const BLACK = '#000000'

/** A paper height as the nearest 1/64 inch, how US offices name text sizes. */
export function inchHeight(mm: number): string {
  let top = Math.round((mm / 25.4) * 64)
  let bottom = 64
  while (top % 2 === 0 && bottom > 1) {
    top /= 2
    bottom /= 2
  }
  return bottom === 1 ? `${top}"` : `${top}/${bottom}"`
}

function usesOf(entry: TextStyleEntry, tagStyleCount: number): string {
  const uses = entry.defaultFor.map((role) => ROLE_SHORT[role])
  if (tagStyleCount > 0) uses.push(tagStyleCount === 1 ? '1 tag style' : `${tagStyleCount} tag styles`)
  return uses.length > 0 ? uses.join(', ') : 'not used yet'
}

/** The picked choice stands out in light and dark. */
const CHOICE = 'flex-1 whitespace-nowrap data-[state=on]:border-primary data-[state=on]:bg-primary/15 data-[state=on]:text-foreground'

interface Props {
  readonly model: ModelState
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly submit: SubmitCommand
  readonly onClose: () => void
}

/**
 * Text styles: named lettering for a model's drawings (font, height, colour,
 * background) and what each one is used for. Changing a style changes every
 * label and view title that uses it.
 */
export function TextStylesDialog({ model, canEdit, blockedReason, submit, onClose }: Props) {
  const { textStyles: styles, tagStyles } = organizationOf(model)
  const [selectedId, setSelectedId] = useState<string>(styles[0]?.id ?? '')
  const [error, setError] = useState<string | null>(null)
  const current = styles.find((s) => s.id === selectedId) ?? styles[0]

  const add = () => {
    const names = new Set(styles.map((s) => s.entry.name.toLowerCase()))
    let n = styles.length + 1
    while (names.has(`text style ${n}`)) n += 1
    const styleId = newId('txt')
    const name = `Text style ${n}`
    const refusal = submit({ type: 'create_text_style', styleId, name, textSizeMm: 2.4, background: 'opaque', defaultFor: [] }, `add text style ${name}`)
    setError(refusal)
    if (!refusal) setSelectedId(styleId)
  }

  const remove = () => {
    if (!current) return
    const refusal = submit({ type: 'delete_text_style', styleId: current.id }, `delete text style ${current.entry.name}`)
    setError(refusal)
    if (!refusal) setSelectedId(styles.find((s) => s.id !== current.id)?.id ?? '')
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" data-testid="text-styles-dialog">
        <DialogHeader>
          <DialogTitle>Text styles</DialogTitle>
          <DialogDescription>Lettering for the labels on your drawings and the titles under your views. Everything that uses a style changes when you change it here.</DialogDescription>
        </DialogHeader>
        {!canEdit && (
          <Alert>
            <AlertDescription>{blockedReason}</AlertDescription>
          </Alert>
        )}
        <div className="grid gap-4 sm:grid-cols-[14rem_1fr]">
          <div className="flex flex-col gap-3">
            <ItemGroup className="gap-1" aria-label="Text styles">
              {styles.map((s) => (
                <Item key={s.id} asChild size="sm" variant={s.id === current?.id ? 'muted' : 'outline'}>
                  <Button
                    variant="ghost"
                    className={cn('h-auto justify-start text-left whitespace-normal', s.id === current?.id && 'border-primary bg-primary/10 hover:bg-primary/15')}
                    aria-pressed={s.id === current?.id}
                    data-testid={`text-style-${s.id}`}
                    onClick={() => {
                      setSelectedId(s.id)
                      setError(null)
                    }}
                  >
                    <ItemContent>
                      <ItemTitle>{s.entry.name}</ItemTitle>
                      <ItemDescription>
                        {s.entry.textSizeMm} mm · {usesOf(s.entry, tagStyles.filter((t) => t.entry.textStyleId === s.id).length)}
                      </ItemDescription>
                    </ItemContent>
                  </Button>
                </Item>
              ))}
            </ItemGroup>
            <Button variant="outline" size="sm" onClick={add} disabled={!canEdit} title={canEdit ? undefined : blockedReason} data-testid="text-style-add">
              <Plus data-icon="inline-start" />
              Add style
            </Button>
          </div>
          {current && (
            <StyleEditor
              key={current.id}
              entry={current.entry}
              canEdit={canEdit}
              onlyStyle={styles.length <= 1}
              update={(changes, label) => setError(submit({ type: 'update_text_style', styleId: current.id, ...changes }, label))}
              onDelete={remove}
            />
          )}
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type StyleChanges = Partial<Omit<TextStyleEntry, 'type' | 'order'>>

function StyleEditor({
  entry,
  canEdit,
  onlyStyle,
  update,
  onDelete,
}: {
  readonly entry: TextStyleEntry
  readonly canEdit: boolean
  readonly onlyStyle: boolean
  readonly update: (changes: StyleChanges, label: string) => void
  readonly onDelete: () => void
}) {
  // What is being typed or picked shows in the preview before it is saved.
  const [height, setHeight] = useState<number | null>(null)
  const [heightRefused, setHeightRefused] = useState(false)
  const [colour, setColour] = useState<string | null>(null)
  // A saved value that changes underneath (undo, another person) replaces what was being typed over it.
  const [over, setOver] = useState({ height: entry.textSizeMm, colour: entry.color })
  if (over.height !== entry.textSizeMm || over.colour !== entry.color) {
    setOver({ height: entry.textSizeMm, colour: entry.color })
    if (over.height !== entry.textSizeMm) {
      setHeight(null)
      setHeightRefused(false)
    }
    if (over.colour !== entry.color) setColour(null)
  }
  const heightError = heightRefused ? `Type a height from ${HEIGHT_MM.min} to ${HEIGHT_MM.max} mm.` : null
  const shown = useMemo(() => ({ ...entry, ...(height !== null ? { textSizeMm: height } : {}), ...(colour !== null ? { color: colour } : {}) }), [entry, height, colour])
  const save = (changes: StyleChanges, label: string) => {
    setHeight(null)
    setColour(null)
    update(changes, label)
  }
  const heightOf = (text: string): number | null => {
    const mm = Math.round(Number(text) * 1000) / 1000
    return text.trim() !== '' && mm >= HEIGHT_MM.min && mm <= HEIGHT_MM.max ? mm : null
  }
  const font = entry.fontFamily ?? STANDARD_FONT
  const fonts = FONT_CHOICES.some((f) => f.value === font) ? FONT_CHOICES : [...FONT_CHOICES, { value: font, label: font }]
  const letters = LETTERS.filter((l) => entry[l.key]).map((l) => l.key)

  return (
    <FieldGroup className="gap-4" data-testid="text-style-editor">
      <TextStylePreview entry={shown} />
      <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="text-style-name">Name</FieldLabel>
          <Input
            key={entry.name}
            id="text-style-name"
            defaultValue={entry.name}
            disabled={!canEdit}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onBlur={(e) => {
              const name = e.target.value.trim()
              if (!name) e.target.value = entry.name
              else if (name !== entry.name) save({ name }, `rename text style ${entry.name} to ${name}`)
            }}
          />
        </Field>
        <Field data-invalid={heightError !== null}>
          <FieldLabel htmlFor="text-style-height">Height on paper (mm)</FieldLabel>
          <Input
            key={entry.textSizeMm}
            id="text-style-height"
            type="number"
            min={HEIGHT_MM.min}
            max={HEIGHT_MM.max}
            step={0.1}
            defaultValue={entry.textSizeMm}
            disabled={!canEdit}
            aria-invalid={heightError !== null}
            aria-describedby="text-style-height-hint"
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onChange={(e) => {
              const mm = heightOf(e.target.value)
              setHeightRefused(false)
              setHeight(mm)
            }}
            onBlur={(e) => {
              // Only visited, or typed back as it was: the saved height stays exactly as it is.
              if (e.target.value === e.target.defaultValue) {
                setHeight(null)
                return
              }
              const mm = heightOf(e.target.value)
              if (mm === null) {
                setHeightRefused(true)
                return
              }
              e.target.value = String(mm)
              if (mm === entry.textSizeMm) setHeight(null)
              else save({ textSizeMm: mm }, `set ${entry.name} height to ${mm} mm`)
            }}
          />
          {heightError ? (
            <FieldError id="text-style-height-hint" className="text-xs">
              {heightError}
            </FieldError>
          ) : (
            <FieldDescription id="text-style-height-hint" className="text-xs">
              Capitals about {inchHeight(shown.textSizeMm)} tall
            </FieldDescription>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="text-style-font">Font</FieldLabel>
          <Select value={font} disabled={!canEdit} onValueChange={(v) => save({ fontFamily: v === STANDARD_FONT ? '' : v }, `change ${entry.name} font`)}>
            <SelectTrigger id="text-style-font" className="h-8">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {fonts.map((f) => (
                  <SelectItem key={f.value} value={f.value}>
                    {f.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="text-style-colour">Colour</FieldLabel>
          <div className="flex h-8 items-center gap-2">
            <ColourInput
              id="text-style-colour"
              value={shown.color ?? BLACK}
              disabled={!canEdit}
              onDraft={setColour}
              onPick={(color) => {
                if (color === (entry.color ?? BLACK)) setColour(null)
                else save({ color: color === BLACK ? '' : color }, `change ${entry.name} colour`)
              }}
            />
            <span className="text-sm tabular-nums">{(shown.color ?? BLACK) === BLACK ? 'Black' : shown.color}</span>
            {entry.color && (
              <Button variant="ghost" size="sm" className="ml-auto" disabled={!canEdit} onClick={() => save({ color: '' }, `print ${entry.name} in black`)}>
                Use black
              </Button>
            )}
          </div>
        </Field>
        <Field>
          <FieldLabel>Letters</FieldLabel>
          <ToggleGroup
            type="multiple"
            size="sm"
            variant="outline"
            aria-label="Letters"
            value={letters}
            disabled={!canEdit}
            onValueChange={(on) => {
              for (const { key, label } of LETTERS) {
                const next = on.includes(key)
                if (next !== (entry[key] ?? false)) save({ [key]: next }, `turn ${label.toLowerCase()} ${next ? 'on' : 'off'} for ${entry.name}`)
              }
            }}
          >
            {LETTERS.map(({ key, label }) => (
              <ToggleGroupItem key={key} value={key} className={CHOICE}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Field>
        <Field>
          <FieldLabel>Background</FieldLabel>
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            aria-label="Background"
            value={entry.background}
            disabled={!canEdit}
            onValueChange={(v) => {
              const background = TEXT_STYLE_BACKGROUNDS.find((b) => b === v)
              if (background && background !== entry.background) save({ background }, `make ${entry.name} background ${background}`)
            }}
          >
            {TEXT_STYLE_BACKGROUNDS.map((b) => (
              <ToggleGroupItem key={b} value={b} className={CHOICE}>
                {BACKGROUND_LABEL[b]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <FieldDescription className="text-xs">Opaque hides the lines behind the letters.</FieldDescription>
        </Field>
      </div>
      <FieldSet>
        <FieldLegend variant="label">Use it for</FieldLegend>
        <FieldGroup className="grid gap-x-3 gap-y-1.5 sm:grid-cols-2">
          {TEXT_STYLE_ROLES.map((role) => (
            <Field key={role} orientation="horizontal">
              <Checkbox
                id={`text-style-role-${role}`}
                checked={entry.defaultFor.includes(role)}
                disabled={!canEdit}
                onCheckedChange={(v) =>
                  save(
                    { defaultFor: TEXT_STYLE_ROLES.filter((r) => (r === role ? v === true : entry.defaultFor.includes(r))) },
                    v === true ? `use ${entry.name} for ${ROLE_SHORT[role]}` : `stop using ${entry.name} for ${ROLE_SHORT[role]}`,
                  )
                }
              />
              <FieldLabel htmlFor={`text-style-role-${role}`} className="font-normal">
                {ROLE_LABEL[role]}
              </FieldLabel>
            </Field>
          ))}
        </FieldGroup>
        <FieldDescription className="text-xs">Each of these uses one style. Ticking it here takes it off the style that had it.</FieldDescription>
      </FieldSet>
      <Button variant="outline" size="sm" className="w-fit text-danger-600" disabled={!canEdit || onlyStyle} onClick={onDelete} title={onlyStyle ? 'A model keeps at least one text style' : undefined}>
        <Trash2 data-icon="inline-start" />
        Delete style
      </Button>
    </FieldGroup>
  )
}

/** Shows each colour as it is tried and saves once, when the picker closes. */
function ColourInput({ id, value, disabled, onDraft, onPick }: { readonly id: string; readonly value: string; readonly disabled: boolean; readonly onDraft: (color: string) => void; readonly onPick: (color: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const pick = useRef(onPick)
  useEffect(() => {
    pick.current = onPick
  })
  // React's onChange is the browser's `input` event; the browser's own `change` is the one that means "picked".
  useEffect(() => {
    const el = input.current
    const picked = () => el && pick.current(el.value)
    el?.addEventListener('change', picked)
    return () => el?.removeEventListener('change', picked)
  }, [])
  return <Input ref={input} id={id} type="color" className="h-8 w-10 shrink-0 p-1" value={value} disabled={disabled} onChange={(e) => onDraft(e.target.value)} />
}
