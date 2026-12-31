'use client'

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Pencil, PencilRuler, RotateCw, Trash2 } from 'lucide-react'
import { partGroupName, type Command, type FacetRegistry, type ModelState, type ParamDef, type ParamValue, type PartInstance, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { displayUnit, type DisplayProfile } from '@permitzip/bim-units'
import type { UnitSystem } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '../../ui/field'
import { Input } from '../../ui/input'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '../../ui/item'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Separator } from '../../ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { MM_PER_FT } from '../placement'
import { parseLengthMm } from '../parse-feet'
import type { LinkedSupply } from '../electrical/linked-supply'
import { builtinEquipmentParameters, declareOnType, type EquipmentParameter } from '../equipment-list/parameters'
import { displayText, inspectorSections, keysEditedElsewhere, planParameterEdit, storedValue, type InspectorParameter, type InspectorSection } from './parameter-model'
import { partTypeEditBlockedReason } from '../parts-list/part-edit'
import { PartPositionControls, type PartPositionPreview } from './PartPositionControls'

export type SaveLabel = 'saved' | 'saving' | 'not_saved'

export interface PartInspectorProps {
  part: PartInstance
  type: PartTypeDefinition | null
  typeId: string
  levelName: string
  canEdit: boolean
  /** Where this person's edits stand on the server. */
  saving: SaveLabel
  saveMessage: string | null
  formatValue: (def: ParamDef | undefined, value: ParamValue) => string
  /** How many parts share the type (counted when Edit type opens). */
  partsOfType: () => number
  onInstance: (values: Record<string, ParamValue | null>, mark: string | undefined, dzMm: number, packValues?: Record<string, ParamValue | null>) => string | null
  onType: (values: Record<string, ParamValue | null>) => string | null
  onRotate: (deg: number) => string | null
  onDelete: () => void
  /** Types this part can become (the same category). The current type is included. */
  typeChoices?: readonly { readonly typeId: string; readonly label: string }[]
  /** Point this part at another type. Returns a refusal, or null when the change was accepted. */
  onChangeType?: (typeId: string) => string | null
  /** Model elements map so pack parameter sets (`PARAMETER_SET_POINT`) matching this part's class appear in the Inspector. */
  elements?: ModelState['elements']
  /** Bumped by the ribbon's Edit type: opens the type editor as the button here does. */
  editTypeRequest?: number
  /** Open the part editor on this part's definition (modeled parts only). */
  onEditDefinition?: () => void
  /** Where it stands and the space it needs (PartSpaceProperties). */
  spatial?: ReactNode
  /** Mount, hoods and flex for air devices and equipment (PartAirSideFields). */
  airSide?: ReactNode
  /** What serves the part (a panel's feeder, a device's circuit), and the typed text when that names something else. */
  linkedSupply?: LinkedSupply | null
  /** Library fields (baseline, firm, project). Absent: the built-in baseline. */
  library?: readonly EquipmentParameter[]
  /** Any model command: declares a library field on the part's type before its first value. Absent: such fields are read-only, with the reason. */
  onCommand?: (command: Command) => string | null
  onPositionPreview?: (preview: PartPositionPreview | null) => string | null
  onShowTravel?: (enabled: boolean) => string | null
  getTravelModel?: () => ModelState | null
  /** The unit profile values are shown in (`displayProfileOf(model)` in a metric model). Absent: each value in the unit the part stores it (lengths in feet). */
  profile?: DisplayProfile
  /** Facets the sections come from (built-in plus the firm's library rows). Absent: the built-in registry. */
  facets?: FacetRegistry
  /** Extra sections hosted below the parameters (an add-on's). */
  children?: ReactNode
}

const HEIGHT = '__height'
const MARK = '__mark'

/** The unit after a label: the v1 wording for a part's own number ("CFM", "V"), else the display unit. */
function unitLabel(p: InspectorParameter): string | null {
  if (p.def?.kind === 'length') return p.displayUnit ?? 'ft'
  if (p.displayUnit === 'kVA') return p.displayUnit
  if (p.def?.kind === 'number' && p.displayUnit === p.storedUnit) return p.def.unit && p.def.unit !== 'none' ? p.def.unit.toUpperCase() : null
  return p.displayUnit && p.displayUnit !== '1' ? p.displayUnit : null
}

function ParameterInput({ p, id, text, onText, disabled, why }: { p: InspectorParameter; id: string; text: string; onText: (t: string) => void; disabled: boolean; why?: string }) {
  const unit = unitLabel(p)
  if (p.valueType === 'boolean') {
    return (
      <Field orientation="horizontal" data-testid={`inspector-param-${p.name}`}>
        <Checkbox id={id} aria-label={p.label} checked={text === 'true'} onCheckedChange={(v) => onText(v === true ? 'true' : 'false')} disabled={disabled} />
        <FieldLabel htmlFor={id} className="font-normal">
          {p.label}
        </FieldLabel>
        {why && <FieldDescription>{why}</FieldDescription>}
      </Field>
    )
  }
  if (p.valueType === 'choice' && p.choices) {
    return (
      <Field data-testid={`inspector-param-${p.name}`}>
        <FieldLabel htmlFor={id}>{p.label}</FieldLabel>
        <Select value={text || undefined} onValueChange={onText} disabled={disabled}>
          <SelectTrigger id={id} aria-label={p.label} size="sm">
            <SelectValue placeholder="Choose" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {p.choices.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {why && <FieldDescription>{why}</FieldDescription>}
      </Field>
    )
  }
  return (
    <Field data-testid={`inspector-param-${p.name}`}>
      <FieldLabel htmlFor={id}>
        {p.label}
        {unit ? ` (${unit})` : ''}
      </FieldLabel>
      <Input id={id} value={text} onChange={(e) => onText(e.target.value)} disabled={disabled} inputMode={p.valueType === 'quantity' ? 'decimal' : 'text'} />
      {why && <FieldDescription>{why}</FieldDescription>}
    </Field>
  )
}

const LINKED_COPY: Record<LinkedSupply['param'], { readonly testId: string; readonly from: string; readonly prints: string }> = {
  fed_from: { testId: 'part-fed-from', from: 'From its feeder. Change it with Feed panel.', prints: 'Schedules print the feeder.' },
  circuit: { testId: 'part-circuit', from: 'From its circuit. Change it with Add to circuit or the panel schedule.', prints: 'Schedules and tags print the circuit.' },
}

/** Fed from / Circuit, once a link serves the part: the link is the truth, so the typed text is shown only when it disagrees. */
function LinkedSupplyField({ label, supply, canEdit, onClear }: { readonly label: string; readonly supply: LinkedSupply; readonly canEdit: boolean; readonly onClear: () => void }) {
  const copy = LINKED_COPY[supply.param]
  return (
    <Field data-testid={`${copy.testId}-linked`}>
      <FieldLabel>{label}</FieldLabel>
      <p className="text-sm">{supply.text}</p>
      <FieldDescription>{copy.from}</FieldDescription>
      {supply.typedMismatch !== null && (
        <div className="flex flex-wrap items-center gap-2" role="alert" data-testid={`${copy.testId}-mismatch`}>
          <span className="text-xs text-warning-700">
            The typed {label} still says “{supply.typedMismatch}”. {copy.prints}
          </span>
          <Button type="button" size="sm" variant="outline" onClick={onClear} disabled={!canEdit} title={canEdit ? undefined : "Live editing isn't connected, so changes can't be saved"}>
            Clear typed text
          </Button>
        </div>
      )}
    </Field>
  )
}

/** Metric when the profile shows lengths in metric units; feet otherwise (no profile included). */
function unitsOfProfile(profile: DisplayProfile | undefined): UnitSystem {
  return profile && ['mm', 'cm', 'm', 'km'].includes(displayUnit('length', profile)) ? 'metric' : 'imperial'
}

/** The height box's text: feet to 0.001, or millimetres to 0.1 in a metric model. */
function heightText(mm: number, units: UnitSystem): string {
  return units === 'metric' ? String(Math.round(mm * 10) / 10) : String(Math.round((mm / MM_PER_FT) * 1000) / 1000)
}

/** The texts the form starts from: every instance parameter and library field, the mark and the height. */
function initialTexts(part: PartInstance, type: PartTypeDefinition | null, sections: readonly InspectorSection[], units: UnitSystem): Record<string, string> {
  const out: Record<string, string> = { [MARK]: part.mark, [HEIGHT]: heightText(part.offsetMm, units) }
  if (!type) return out
  for (const s of sections) for (const p of s.parameters) if (p.scope === 'instance') out[p.name] = displayText(p, storedValue(type, part, p))
  return out
}

const NOT_ON_TYPE = 'Not on this part’s type yet; it is added the first time you save a value. Live editing must be connected.'

/**
 * The Inspector for a part (NEXT-BATCH 5b-2): one form generated from the
 * part's parameter definitions, in one section per facet (identity,
 * electrical, gas, water, drainage, mechanical, structural, then the firm's
 * and the project's own groups). Firm and project fields appear with no code
 * change; a field the part's type doesn't hold yet is added to the type when
 * its first value is saved. Type values stay read-only behind Edit type.
 */
export function PartInspector(props: PartInspectorProps) {
  // The form (including Edit type) holds bare text in the current display profile.
  // A profile switch discards unsaved drafts instead of reinterpreting them.
  return <PartInspectorFields key={props.profile?.id ?? ''} {...props} />
}

function PartInspectorFields(props: PartInspectorProps) {
  const { part, type, levelName, canEdit, saving, saveMessage, formatValue } = props
  const units = unitsOfProfile(props.profile)
  const library = useMemo(() => props.library ?? builtinEquipmentParameters(), [props.library])
  const linked = props.linkedSupply?.param
  const sections = useMemo(
    () =>
      type
        ? inspectorSections(type, library, {
            ...(props.profile ? { profile: props.profile } : {}),
            ...(props.facets ? { facets: props.facets } : {}),
            ...(props.elements ? { part, elements: props.elements } : {}),
          })
        : [],
    [type, library, props.profile, props.facets, props.elements, part],
  )
  const hasUnifiedDisconnectCard =
    type !== null &&
    (type.category === 'mechanical_equipment' || type.category === 'plumbing_fixture' || type.category === 'electrical_equipment') &&
    type.connectors.some((c) => c.domain === 'electrical')
  const editedElsewhere = keysEditedElsewhere(part, props.elements, { unifiedDisconnectCard: hasUnifiedDisconnectCard })
  const instanceSections = sections
    .map((s) => ({
      ...s,
      parameters: s.parameters.filter((p) => p.scope === 'instance' && !editedElsewhere.has(p.name)),
    }))
    .filter((s) => s.parameters.length > 0)
  const typeSections = sections.map((s) => ({ ...s, parameters: s.parameters.filter((p) => p.scope === 'type') })).filter((s) => s.parameters.length > 0)
  const [texts, setTexts] = useState<Record<string, string>>(() => initialTexts(part, type, sections, units))
  const [error, setError] = useState<string | null>(null)
  const [typeOpen, setTypeOpen] = useState(false)
  const [sharedBy, setSharedBy] = useState(0)
  const handledEditType = useRef(props.editTypeRequest ?? 0)
  const { editTypeRequest, partsOfType } = props
  const canEditType = canEdit && type !== null && type.typeParams.length > 0
  useEffect(() => {
    if (!editTypeRequest || editTypeRequest === handledEditType.current) return
    handledEditType.current = editTypeRequest
    if (!canEditType) return
    setSharedBy(partsOfType())
    setTypeOpen(true)
  }, [editTypeRequest, partsOfType, canEditType])
  const baseline = initialTexts(part, type, sections, units)
  const dirty = Object.keys(texts).some((k) => texts[k] !== (baseline[k] ?? ''))
  const status: SaveLabel = dirty ? 'not_saved' : saving
  const allParams = instanceSections.flatMap((s) => s.parameters)

  const apply = (e: React.FormEvent) => {
    e.preventDefault()
    if (!type) return
    const plan = planParameterEdit(type, part, allParams, texts, 'instance')
    if ('problem' in plan) {
      setError(plan.problem)
      return
    }
    const markText = texts[MARK] ?? ''
    const mark = markText !== part.mark ? markText : undefined
    const height = texts[HEIGHT] ?? ''
    // Number('') is 0, which would drop the part to the level.
    const heightMm = units === 'metric' ? parseLengthMm(height, units) : height.trim() === '' ? null : Number(height) * MM_PER_FT
    if (heightMm === null || !Number.isFinite(heightMm)) {
      setError(units === 'metric' ? 'Height above the level must be a length in millimetres.' : 'Height above the level must be a number of feet.')
      return
    }
    if (plan.declare.length > 0) {
      if (!props.onCommand) {
        setError(`${plan.declare.map((p) => p.label).join(', ')}: ${NOT_ON_TYPE}`)
        return
      }
      const declared = declareOnType(props.typeId, type, plan.declare)
      if ('refused' in declared) {
        setError(declared.refused)
        return
      }
      if (declared.command) {
        const refused = props.onCommand(declared.command)
        if (refused) {
          setError(refused)
          return
        }
      }
    }
    // The field shows the height rounded: untouched, it is no move (a rounding difference would move the part and take the undo).
    const dz = texts[HEIGHT] === baseline[HEIGHT] ? 0 : Math.round((heightMm - part.offsetMm) * 1000) / 1000
    const hasPackValues = Object.keys(plan.packValues).length > 0
    const err = hasPackValues
      ? props.onInstance(plan.values, mark, dz, plan.packValues)
      : props.onInstance(plan.values, mark, dz)
    if (err) {
      setError(err)
      return
    }
    // Fallback for hosts whose `onInstance` callback only handles 3 args: submit pack values directly via `set_element_values`.
    if (props.onInstance.length < 4 && hasPackValues && props.onCommand) {
      setError(props.onCommand({ type: 'set_element_values', elementIds: [part.id], values: plan.packValues }))
      return
    }
    setError(null)
  }

  /** Built-in baseline fields the type doesn't hold yet wait behind "More …"; pack, firm and project fields always show. */
  const isSpare = (p: InspectorParameter): boolean => !p.def && p.source === 'builtin'
  const input = (p: InspectorParameter) => {
    if (linked && p.name === linked && props.linkedSupply) {
      return <LinkedSupplyField key={p.name} label={p.label} supply={props.linkedSupply} canEdit={canEdit} onClear={() => setError(props.onInstance({ [p.name]: null }, undefined, 0))} />
    }
    const offType = !p.def && p.source !== 'pack'
    const why = p.locked ?? (offType ? (props.onCommand ? 'Added to this part’s type when you save a value.' : NOT_ON_TYPE) : undefined)
    return <ParameterInput key={p.name} p={p} id={`bm-part-param-${p.name}`} text={texts[p.name] ?? ''} onText={(t) => setTexts({ ...texts, [p.name]: t })} disabled={!canEdit || p.locked !== undefined || (offType && !props.onCommand)} {...(why ? { why } : {})} />
  }

  const statusText = status === 'not_saved' ? 'Not saved yet: press Save changes.' : status === 'saving' ? 'Saving…' : (saveMessage ?? 'Saved')
  const editWhy = canEdit ? undefined : "Live editing isn't connected, so changes can't be saved"
  return (
    <div className="@container/part flex min-w-0 flex-col gap-3" data-testid="part-properties" data-inspector="parameters">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="min-w-0 break-words whitespace-normal text-[15px] leading-snug font-semibold">{part.mark ? `${part.mark} — ${type?.typeName ?? 'Part'}` : (type?.typeName ?? 'Part')}</h3>
        <span className="min-w-0 break-words whitespace-normal text-xs text-muted-foreground">
          {type ? `${partGroupName(type)} · ` : ''}
          {levelName}
        </span>
        <span className={`min-w-0 break-words whitespace-normal text-xs ${status === 'not_saved' ? 'text-warning-700' : 'text-muted-foreground'}`} role="status" data-testid="part-save-state" data-state={status}>
          {statusText}
        </span>
      </div>
      {type?.positions?.some((position) => position.role !== 'travel' || position.sweep) && props.onPositionPreview && props.onCommand && (
        <PartPositionControls part={part} type={type} canEdit={canEdit} onPreview={props.onPositionPreview} onShowTravel={props.onShowTravel} getTravelModel={props.getTravelModel} onCommand={props.onCommand} />
      )}
      <form onSubmit={apply} className="flex flex-col gap-3">
        <FieldSet data-testid="inspector-section-this-part" className="min-w-0 gap-2">
          <FieldLegend variant="label" className="sr-only">This part</FieldLegend>
          <FieldGroup className="grid grid-cols-1 items-end gap-2 @[248px]/part:grid-cols-[2fr_3fr]">
            <Field>
              <FieldLabel className="text-xs" htmlFor="bm-part-mark">Mark</FieldLabel>
              <Input id="bm-part-mark" value={texts[MARK] ?? ''} onChange={(e) => setTexts({ ...texts, [MARK]: e.target.value })} disabled={!canEdit} />
            </Field>
            <Field>
              <FieldLabel className="text-xs" htmlFor="bm-part-height">Height above level ({units === 'metric' ? 'mm' : 'ft'})</FieldLabel>
              <Input id="bm-part-height" inputMode="decimal" value={texts[HEIGHT] ?? ''} onChange={(e) => { setTexts({ ...texts, [HEIGHT]: e.target.value }); setError(null) }} disabled={!canEdit} />
            </Field>
          </FieldGroup>
          {props.typeChoices && props.typeChoices.length > 0 && props.onChangeType && (
            <Field>
              <FieldLabel className="text-xs" htmlFor="bm-part-type">Type</FieldLabel>
              <Select
                value={props.typeId}
                onValueChange={(id) => {
                  if (id === props.typeId || !props.onChangeType) return
                  setError(props.onChangeType(id))
                }}
                disabled={!canEdit}
              >
                <SelectTrigger id="bm-part-type" aria-label="Type" size="sm" data-testid="part-type-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {props.typeChoices.map((choice) => (
                      <SelectItem key={choice.typeId} value={choice.typeId}>
                        {choice.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription className="text-xs">Changes the symbol and type parameters in place.</FieldDescription>
            </Field>
          )}
        </FieldSet>
        {instanceSections.map((s) => (
          <FieldSet key={s.id} className="min-w-0 gap-2" data-testid={`inspector-section-${s.id}`}>
            <FieldLegend variant="label">{s.label}</FieldLegend>
            <FieldGroup className="gap-2">{s.parameters.filter((p) => !isSpare(p)).map(input)}</FieldGroup>
            {s.parameters.some(isSpare) && (
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="ghost" size="sm" className="self-start" data-testid={`inspector-more-${s.id}`}>
                    <ChevronDown data-icon="inline-start" />
                    More {s.label.toLowerCase()} fields ({s.parameters.filter(isSpare).length})
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <FieldGroup className="gap-2 pt-2">{s.parameters.filter(isSpare).map(input)}</FieldGroup>
                </CollapsibleContent>
              </Collapsible>
            )}
          </FieldSet>
        ))}
        {error && (
          <FieldDescription className="text-danger-600" role="alert">
            {error}
          </FieldDescription>
        )}
        <div className="flex gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="flex-1">
                <Button type="submit" size="sm" className="w-full" disabled={!canEdit || !dirty}>
                  Save changes
                </Button>
              </span>
            </TooltipTrigger>
            {(!canEdit || !dirty) && <TooltipContent>{canEdit ? 'Nothing changed yet' : editWhy}</TooltipContent>}
          </Tooltip>
          <Button type="button" size="sm" variant="outline" onClick={() => setError(props.onRotate(90))} disabled={!canEdit} aria-label="Rotate 90 degrees" title={editWhy}>
            <RotateCw data-icon="inline-start" />
            90°
          </Button>
        </div>
      </form>
      {props.airSide}
      <Separator />
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Type values</span>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setSharedBy(props.partsOfType())
            setTypeOpen(true)
          }}
          disabled={!canEditType}
          title={!canEdit ? editWhy : !type || type.typeParams.length === 0 ? 'This type has no type values to change' : undefined}
        >
          <Pencil data-icon="inline-start" />
          Edit type
        </Button>
      </div>
      {type && (type.model || type.geometry.length > 0) && props.onEditDefinition && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex w-fit">
              <Button
                size="sm"
                variant="outline"
                onClick={props.onEditDefinition}
                disabled={!canEdit || partTypeEditBlockedReason(type) !== null}
                data-testid="edit-part-definition"
              >
                <PencilRuler data-icon="inline-start" />
                {type.model ? 'Edit definition' : 'Edit this part'}
              </Button>
            </span>
          </TooltipTrigger>
          {partTypeEditBlockedReason(type) && <TooltipContent>{partTypeEditBlockedReason(type)}</TooltipContent>}
        </Tooltip>
      )}
      {type && typeSections.length > 0 ? (
        <ItemGroup className="min-w-0 gap-1" aria-label="Type values">
          {typeSections.flatMap((s) =>
            s.parameters.map((p) => {
              const v = storedValue(type, part, p)
              return (
                <Item key={p.name} size="xs" className="min-w-0" data-testid={`inspector-type-${p.name}`} data-section={s.id}>
                  <ItemContent className="min-w-0">
                    <ItemDescription className="line-clamp-none min-w-0 break-words whitespace-normal text-xs">
                      {s.label} · {p.label}
                    </ItemDescription>
                    <ItemTitle className="line-clamp-none block min-w-0 break-words whitespace-normal text-xs font-normal">{v === undefined ? '—' : formatValue(p.def, v)}</ItemTitle>
                  </ItemContent>
                </Item>
              )
            }),
          )}
        </ItemGroup>
      ) : (
        <p className="min-w-0 break-words whitespace-normal text-xs text-muted-foreground">This type has no type values.</p>
      )}
      {props.children}
      {props.spatial && (
        <>
          <Separator />
          {props.spatial}
        </>
      )}
      <Separator />
      <Button variant="outline" size="sm" className="text-danger-600" onClick={props.onDelete} disabled={!canEdit} title={editWhy}>
        <Trash2 data-icon="inline-start" />
        Delete…
      </Button>
      {type && <EditTypeDialog key={props.typeId + JSON.stringify(type.typeValues)} open={typeOpen} onOpenChange={setTypeOpen} type={type} part={part} params={typeSections.flatMap((s) => s.parameters)} partsOfType={sharedBy} onType={props.onType} />}
    </div>
  )
}

function EditTypeDialog({
  open,
  onOpenChange,
  type,
  part,
  params,
  partsOfType,
  onType,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  type: PartTypeDefinition
  part: PartInstance
  params: readonly InspectorParameter[]
  partsOfType: number
  onType: (values: Record<string, ParamValue | null>) => string | null
}) {
  const baseline: Record<string, string> = Object.fromEntries(params.map((p) => [p.name, displayText(p, storedValue(type, part, p))]))
  const [texts, setTexts] = useState(baseline)
  const [error, setError] = useState<string | null>(null)
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const plan = planParameterEdit(type, part, params, texts, 'type')
    if ('problem' in plan) {
      setError(plan.problem)
      return
    }
    if (Object.keys(plan.values).length === 0) {
      onOpenChange(false)
      return
    }
    const refused = onType(plan.values)
    setError(refused)
    if (!refused) onOpenChange(false)
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Edit type: {type.typeName}</DialogTitle>
            <DialogDescription>{partsOfType === 1 ? 'This changes the 1 part of this type.' : `This changes all ${partsOfType} parts of this type.`}</DialogDescription>
          </DialogHeader>
          <FieldGroup className="max-h-[50vh] gap-2 overflow-y-auto">
            {params.map((p) => (
              <ParameterInput key={p.name} p={p} id={`bm-type-${p.name}`} text={texts[p.name] ?? ''} onText={(t) => setTexts({ ...texts, [p.name]: t })} disabled={p.locked !== undefined} {...(p.locked ? { why: p.locked } : {})} />
            ))}
          </FieldGroup>
          {error && (
            <FieldDescription className="text-danger-600" role="alert">
              {error}
            </FieldDescription>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">Save type</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
