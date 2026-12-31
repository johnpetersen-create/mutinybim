'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { CircleAlert, Pencil, Plus, Ruler, Save, SquareStack, Trash2 } from 'lucide-react'
import { NEC_EDITIONS, PERMITZIP_DESIGN_CRITERIA, isDerivedDemandProfile, type NecEdition, type NecEditionYear } from '@permitzip/bim-calc'
import { electricalLinkDesign, electricalNodeSizingReport, proposeFeederType, distributionEquipment, distributionOf, loadClassLabel, loadClasses, vaPerAmp, TEMPLATE_DEVICE_FILTERS, electricalCatalogEntrySchema, circuitTemplates, demandProfileEntries, demandProfileEntryLabel, feederRowPoles, feederTypeByMark, feederTypeOf, feederTypeText, feederTypes, type CircuitTemplateEntry, type ElectricalLoadEngine, type FeederTypeEntry, type TemplateDeviceFilter } from '@permitzip/bim-pack-electrical'
import { connectionTypeSummary, connectionTypes, type Command, type ConnectionTypeEntry, type ModelState } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../ui/alert-dialog'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '../../ui/empty'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '../../ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/tabs'
import type { SubmitCommand } from '../views-sheets/types'
import { FirmDemandProfiles } from './FirmDemandProfiles'
import { DraftingStandardTab } from './DraftingStandardTab'
import { baseChoices, baseLines, draftOf, entryOfDraft, newDraft, rebase, type LineChange, type LineDraft, type ProfileDraft } from './demand-profile-form'

export type ElectricalTypesTab = 'connection' | 'feeder' | 'template' | 'demand' | 'drafting'

const DEVICE_WORDS: Readonly<Record<TemplateDeviceFilter, string>> = { receptacles: 'Receptacles', lighting: 'Lighting', all: 'Everything powered' }

/** Text field state to a number, or null when empty / not a number. */
const numOrNull = (t: string): number | null => (t.trim() === '' || !Number.isFinite(Number(t)) ? null : Number(t))

function TextField({ id, label, value, onChange, placeholder, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; placeholder?: string; hint?: string }) {
  return (
    <Field>
      <FieldLabel htmlFor={id} className="text-xs">
        {label}
      </FieldLabel>
      <Input id={id} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {hint && <FieldDescription className="text-xs">{hint}</FieldDescription>}
    </Field>
  )
}

function Choice<T extends string>({ id, label, value, options, onChange }: { id: string; label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <Field>
      <FieldLabel htmlFor={id} className="text-xs">
        {label}
      </FieldLabel>
      <Select value={value} onValueChange={(v) => onChange(v as T)}>
        <SelectTrigger id={id} size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )
}

/** What saving a form would send, or why it can't: the kernel's own schema says what is wrong. */
function saveCommand(entry: unknown, replaces: string | null): Command | string {
  const parsed = electricalCatalogEntrySchema.safeParse(entry)
  if (!parsed.success) {
    const i = parsed.error.issues[0]
    return i ? `${String(i.path[i.path.length - 1] ?? 'value')}: ${i.message}` : 'Something is missing.'
  }
  const name = parsed.data.type === 'connection_type' ? parsed.data.designator : parsed.data.type === 'feeder_type' ? parsed.data.mark : parsed.data.name
  return { type: 'save_catalog_entry', entry: parsed.data, ...(replaces && replaces.trim().toUpperCase() !== name.trim().toUpperCase() ? { replaces } : {}) }
}

interface CommonProps {
  readonly model: ModelState
  readonly canEdit: boolean
  readonly editBlocked: string | null
  readonly submit: SubmitCommand
}

function useSend(submit: SubmitCommand) {
  const [error, setError] = useState<string | null>(null)
  const send = (command: Command | string, label: string): boolean => {
    if (typeof command === 'string') {
      setError(command)
      return false
    }
    const refusal = submit(command, label)
    setError(refusal)
    return refusal === null
  }
  return { error, setError, send }
}

function DeleteButton({ what, onConfirm, disabled, why }: { what: string; onConfirm: () => void; disabled: boolean; why: string | null }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="ghost" size="icon-sm" aria-label={`Delete ${what}`} title={disabled ? (why ?? undefined) : `Delete ${what}`} disabled={disabled} onClick={() => setOpen(true)}>
        <Trash2 />
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {what}?</AlertDialogTitle>
            <AlertDialogDescription>It is refused while anything still names it. You can undo this.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={onConfirm}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

// ------------------------------------------------------------------ connection types

const EMPTY_CT = { designator: '', description: '', connection: '', loadVa: '', voltage: '120', poles: '1', loadClass: 'other' as string, continuous: false, motorHp: '', comments: '' }

function ConnectionTypesTab({ model, canEdit, editBlocked, submit, selectedDevices }: CommonProps & { readonly selectedDevices: readonly string[] }) {
  const records = useMemo(() => connectionTypes(model), [model])
  const [form, setForm] = useState(EMPTY_CT)
  const [editing, setEditing] = useState<string | null>(null)
  const { error, setError, send } = useSend(submit)
  const set = (patch: Partial<typeof EMPTY_CT>) => setForm({ ...form, ...patch })
  const entry = { type: 'connection_type', designator: form.designator, description: form.description, connection: form.connection, loadVa: numOrNull(form.loadVa) ?? 0, voltage: numOrNull(form.voltage) ?? 0, poles: Number(form.poles), loadClass: form.loadClass, continuous: form.continuous, ...(numOrNull(form.motorHp) ? { motorHp: numOrNull(form.motorHp) } : {}), comments: form.comments }
  const edit = (e: ConnectionTypeEntry) => {
    setEditing(e.designator)
    setError(null)
    setForm({ designator: e.designator, description: e.description, connection: e.connection, loadVa: String(e.loadVa), voltage: String(e.voltage), poles: String(e.poles), loadClass: e.loadClass, continuous: e.continuous, motorHp: e.motorHp ? String(e.motorHp) : '', comments: e.comments })
  }
  const saveBlocked = editBlocked ?? (form.designator.trim() === '' ? 'Give it a designator (E.05).' : null)
  return (
    <div className="flex flex-col gap-3">
      {records.length === 0 ? (
        <Empty className="border py-4">
          <EmptyHeader>
            <EmptyTitle>No connection types yet</EmptyTitle>
            <EmptyDescription>A connection type is a designator drawn beside devices (E.05) with its load, voltage, poles and class. Devices that name it take their load from it.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="max-h-56 overflow-auto rounded-md border">
          <Table data-testid="connection-types-table">
            <TableCaption className="sr-only">Connection types</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Designator</TableHead>
                <TableHead>Serves</TableHead>
                <TableHead>Electrical</TableHead>
                <TableHead>Class</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {records.map(({ entry: e }) => (
                <TableRow key={e.designator}>
                  <TableCell className="text-xs font-medium">{e.designator}</TableCell>
                  <TableCell className="text-xs">{e.description}</TableCell>
                  <TableCell className="text-xs">{connectionTypeSummary(e)}</TableCell>
                  <TableCell className="text-xs">{loadClassLabel(e.loadClass)}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="icon-sm" aria-label={`Edit ${e.designator}`} onClick={() => edit(e)} disabled={!canEdit} title={canEdit ? undefined : (editBlocked ?? undefined)}>
                      <Pencil />
                    </Button>
                    <DeleteButton what={`connection type ${e.designator}`} disabled={!canEdit} why={editBlocked} onConfirm={() => send({ type: 'delete_catalog_entry', entryType: 'connection_type', name: e.designator }, `delete connection type ${e.designator}`)} />
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!canEdit || selectedDevices.length === 0}
                      title={selectedDevices.length === 0 ? 'Select the devices that use it first' : (editBlocked ?? undefined)}
                      onClick={() => {
                        for (const id of selectedDevices) if (!send({ type: 'set_parameters', id, scope: 'instance', values: { connection_type: e.designator } }, `use ${e.designator}`)) return
                      }}
                    >
                      Use for {selectedDevices.length} selected
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <FieldGroup className="grid grid-cols-4 gap-2">
        <TextField id="ct-designator" label="Designator" value={form.designator} placeholder="E.05" onChange={(v) => set({ designator: v })} />
        <TextField id="ct-description" label="Serves" value={form.description} placeholder="Reach-in freezer" onChange={(v) => set({ description: v })} />
        <TextField id="ct-connection" label="Connection" value={form.connection} placeholder="5-20R receptacle" onChange={(v) => set({ connection: v })} />
        <TextField id="ct-load" label="Load (VA)" value={form.loadVa} onChange={(v) => set({ loadVa: v })} />
        <TextField id="ct-voltage" label="Voltage (V)" value={form.voltage} onChange={(v) => set({ voltage: v })} />
        <Choice id="ct-poles" label="Poles" value={form.poles} options={[{ value: '1', label: '1 pole' }, { value: '2', label: '2 poles' }, { value: '3', label: '3-phase' }]} onChange={(v) => set({ poles: v })} />
        <Choice id="ct-class" label="Load class" value={form.loadClass} options={loadClasses().map((c) => ({ value: c.id, label: c.label }))} onChange={(v) => set({ loadClass: v })} />
        <TextField id="ct-hp" label="Motor (hp)" value={form.motorHp} hint="For a motor with no VA: from the code's tables" onChange={(v) => set({ motorHp: v })} />
        <Field orientation="horizontal" className="col-span-2 items-center">
          <Checkbox id="ct-continuous" checked={form.continuous} onCheckedChange={(v) => set({ continuous: v === true })} aria-label="Continuous load" />
          <FieldLabel htmlFor="ct-continuous" className="text-xs font-normal">
            Continuous (3 hours or more)
          </FieldLabel>
        </Field>
        <div className="col-span-2 flex justify-end gap-2 self-end">
          {editing && (
            <Button variant="ghost" size="sm" onClick={() => (setEditing(null), setForm(EMPTY_CT))}>
              New instead
            </Button>
          )}
          <Button size="sm" disabled={saveBlocked !== null} title={saveBlocked ?? undefined} data-testid="ct-save" onClick={() => send(saveCommand(entry, editing), `save connection type ${form.designator}`) && (setEditing(null), setForm(EMPTY_CT))}>
            <Save data-icon="inline-start" />
            {editing ? `Save ${editing}` : 'Add connection type'}
          </Button>
        </div>
      </FieldGroup>
      {error && (
        <FieldDescription className="text-danger-600" role="alert">
          {error}
        </FieldDescription>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ feeder types

const EMPTY_FT = {
  mark: '', ratingA: '', poles: '3', sets: '1', phaseSize: '', neutralSize: '', noNeutral: false, groundSize: '', material: 'cu' as 'cu' | 'al',
  groundRole: undefined as FeederTypeEntry['conductors']['groundRole'],
  insulation: 'THHN', conduitType: 'emt', conduitSize: '', description: '',
  conduitBelowGrade: null as FeederTypeEntry['conduitBelowGrade'], basis: undefined as FeederTypeEntry['basis'],
}

function formFromFeeder(e: FeederTypeEntry): typeof EMPTY_FT {
  return {
    mark: e.mark, ratingA: String(e.ratingA), poles: String(e.poles), ...e.conductors, sets: String(e.conductors.sets),
    neutralSize: e.conductors.neutralSize ?? '', noNeutral: e.conductors.neutralCount === 0, groundSize: e.conductors.groundSize ?? '', groundRole: e.conductors.groundRole, insulation: e.insulation,
    conduitType: e.conduit?.type ?? 'emt', conduitSize: e.conduit?.tradeSize ?? '', description: e.description,
    conduitBelowGrade: e.conduitBelowGrade, basis: e.basis,
  }
}

/** A mark can be used on feeders before a type is saved. Start with the values the schedule reads. */
function formFromLinks(model: ModelState, mark: string): typeof EMPTY_FT {
  const row = feederTypeByMark(model.elements, mark)
  const first = row?.feederIds[0]
  const link = first ? model.elements[first] : null
  if (!row || link?.kind !== 'service_link') return { ...EMPTY_FT, mark }
  const poles = feederRowPoles(model.elements, row)
  const draft = row.conductors ?? row.suggestedConductors
  return {
    ...EMPTY_FT, mark, ...draft, sets: String(draft?.sets ?? 1),
    ratingA: String(electricalLinkDesign(link)?.ratingA ?? ''), poles: String(poles ?? ''),
  }
}

const RACEWAYS = [
  { value: 'emt', label: 'EMT' },
  { value: 'RMC', label: 'RMC' },
  { value: 'pvc40', label: 'PVC Sch 40' },
  { value: 'pvc80', label: 'PVC Sch 80' },
]

/** Match known names without rewriting stored spelling. Keep custom raceways selectable. */
function racewayOptions(current: string) {
  const known = RACEWAYS.find((o) => o.value.toLowerCase() === current.toLowerCase())
  return known ? RACEWAYS.map((o) => o === known ? { ...o, value: current } : o) : [...RACEWAYS, { value: current, label: current }]
}

function FeederTypesTab({ model, canEdit, editBlocked, submit, engine, edition, initialMark, onSaved }: CommonProps & {
  readonly engine: ElectricalLoadEngine
  readonly edition: NecEdition | null
  readonly initialMark?: string | null
  readonly onSaved?: () => void
}) {
  const records = useMemo(() => feederTypes(model), [model])
  const panels = useMemo(() => distributionEquipment(model.elements), [model])
  const initial = initialMark ? feederTypeOf(model.elements, initialMark) : null
  const [form, setForm] = useState(() => initial ? formFromFeeder(initial) : initialMark ? formFromLinks(model, initialMark) : EMPTY_FT)
  const [editing, setEditing] = useState<string | null>(initial?.mark ?? null)
  const sourceMark = editing ?? initialMark
  const sourceRow = sourceMark ? feederTypeByMark(model.elements, sourceMark) : null
  const count = sourceMark ? sourceRow?.feederIds.length ?? 0 : null
  const [sizeFor, setSizeFor] = useState('')
  const [lengthFt, setLengthFt] = useState('')
  const [sizing, setSizing] = useState<string | null>(null)
  const { error, setError, send } = useSend(submit)
  const set = (patch: Partial<typeof EMPTY_FT>) => setForm({ ...form, ...patch })
  // Catalog saves are upserts. Only the mark opened for editing may replace a record.
  const existing = feederTypeOf(model.elements, form.mark)
  const duplicate = existing && existing.mark !== editing ? `Feeder type ${existing.mark} already exists. Choose another mark or edit that type.` : null
  const entry = {
    type: 'feeder_type',
    mark: existing?.mark ?? form.mark,
    ratingA: numOrNull(form.ratingA) ?? 0,
    poles: Number(form.poles),
    conductors: { sets: numOrNull(form.sets) ?? 1, phaseSize: form.phaseSize, ...(form.noNeutral ? { neutralCount: 0 } : form.neutralSize.trim() ? { neutralSize: form.neutralSize } : {}), ...(form.groundSize.trim() ? { groundSize: form.groundSize, ...(form.groundRole && { groundRole: form.groundRole }) } : {}), material: form.material },
    insulation: form.insulation,
    conduit: form.conduitSize.trim() ? { type: form.conduitType, tradeSize: form.conduitSize } : null,
    conduitBelowGrade: form.conduitBelowGrade,
    description: form.description,
    ...(form.basis ? { basis: form.basis } : {}),
  }
  const sizeBlocked = form.groundRole === 'ssbj' ? 'Size the supply-side bonding jumper separately. Automatic feeder sizing chooses an equipment ground.' : !edition ? 'Choose the NEC edition first (in the panel view, or record it in the Code Study).' : sizeFor === '' ? 'Choose the panel the feeder serves.' : null
  const sizeIt = () => {
    const part = model.elements[sizeFor]
    const info = part?.kind === 'part' ? distributionOf(model.elements, part) : null
    const { report, refused } = electricalNodeSizingReport(model, sizeFor, engine)
    if (refused) return setSizing(refused)
    if (!edition || !info || !report) return
    const per = vaPerAmp(info.supply)
    const s = proposeFeederType(edition, PERMITZIP_DESIGN_CRITERIA, { system: info.supply, report, continuousA: report.demand.continuousVa / per, noncontinuousA: Math.max(0, report.demand.demandVa - report.demand.continuousVa) / per, ...(numOrNull(lengthFt) ? { lengthFt: numOrNull(lengthFt) as number } : {}) })
    if (!s.entry) return setSizing(s.refusal)
    setSizing(`For ${info.name}: ${feederTypeText(s.entry)}. ${s.entry.description}.${s.phaseNote ? ` ${s.phaseNote}` : ''}`)
    setForm(formFromFeeder(s.entry))
    setEditing(null)
  }
  const save = () => {
    if (!send(saveCommand(entry, editing), `save feeder type ${form.mark}`)) return
    setEditing(null)
    setForm(EMPTY_FT)
    onSaved?.()
  }
  const poleWarning = form.poles === '' ? 'Check feeder poles. The linked feeders have missing or conflicting pole counts. Choose a pole count before saving.' : null
  const saveBlocked = editBlocked ?? duplicate ?? poleWarning ?? (form.mark.trim() === '' ? 'Give it a mark (F225).' : form.phaseSize.trim() === '' ? 'Give the phase conductor size (4/0), or size it from a panel.' : null)
  return (
    <div className="flex flex-col gap-3">
      {initialMark === undefined && records.length > 0 && (
        <div className="max-h-48 overflow-auto rounded-md border">
          <Table data-testid="feeder-types-table">
            <TableCaption className="sr-only">Feeder types</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Mark</TableHead>
                <TableHead>Breaker, conductors and conduit</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {records.map(({ entry: e }) => (
                <TableRow key={e.mark}>
                  <TableCell className="text-xs font-medium">{e.mark}</TableCell>
                  <TableCell className="text-xs">{feederTypeText(e)}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="icon-sm" aria-label={`Edit ${e.mark}`} disabled={!canEdit} title={canEdit ? undefined : (editBlocked ?? undefined)} onClick={() => (setEditing(e.mark), setForm(formFromFeeder(e)), setError(null))}>
                      <Pencil />
                    </Button>
                    <DeleteButton what={`feeder type ${e.mark}`} disabled={!canEdit} why={editBlocked} onConfirm={() => send({ type: 'delete_catalog_entry', entryType: 'feeder_type', name: e.mark }, `delete feeder type ${e.mark}`)} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <div className="flex items-end gap-2 rounded-md border p-2">
        <Field className="w-48">
          <FieldLabel htmlFor="ft-size-for" className="text-xs">
            Size from a panel&apos;s load
          </FieldLabel>
          <Select value={sizeFor} onValueChange={setSizeFor}>
            <SelectTrigger id="ft-size-for" size="sm" data-testid="ft-size-for">
              <SelectValue placeholder="Panel it feeds" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {panels.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <TextField id="ft-length" label="Length (ft)" value={lengthFt} onChange={setLengthFt} />
        <Button size="sm" variant="outline" disabled={sizeBlocked !== null} title={sizeBlocked ?? undefined} onClick={sizeIt} data-testid="ft-size-it">
          <Ruler data-icon="inline-start" />
          Size it
        </Button>
      </div>
      {count !== null && (
        <FieldDescription>
          {count} {count === 1 ? 'feeder uses' : 'feeders use'} {sourceMark}. Individual conductor overrides are kept.
        </FieldDescription>
      )}
      {sourceRow?.conflictingConductors && (
        <FieldDescription role="alert">
          {sourceRow.suggestedConductors
            ? 'Some feeders have no conductor sizes. Check the suggested set before saving this shared type.'
            : 'Linked feeders have different conductors. Choose a set for this shared type before saving.'}
        </FieldDescription>
      )}
      {poleWarning && <FieldDescription role="alert">{poleWarning}</FieldDescription>}
      {sizing && <FieldDescription data-testid="ft-sizing">{sizing}</FieldDescription>}
      <FieldGroup className="grid grid-cols-4 gap-2">
        <TextField id="ft-mark" label="Mark" value={form.mark} placeholder="F225" onChange={(v) => set({ mark: v })} />
        <TextField id="ft-rating" label="Breaker (A)" value={form.ratingA} onChange={(v) => set({ ratingA: v })} />
        <Choice id="ft-poles" label="Poles" value={form.poles} options={[{ value: '1', label: '1' }, { value: '2', label: '2' }, { value: '3', label: '3' }]} onChange={(v) => set({ poles: v, noNeutral: v !== '1' && form.noNeutral })} />
        <TextField id="ft-sets" label="Parallel sets" value={form.sets} onChange={(v) => set({ sets: v })} />
        <TextField id="ft-phase" label="Phase size" value={form.phaseSize} placeholder="4/0" onChange={(v) => set({ phaseSize: v })} />
        <div className="flex flex-col gap-1">
          <TextField id="ft-neutral" label="Neutral size" value={form.neutralSize} placeholder={form.noNeutral ? 'None' : 'Unknown'} onChange={(v) => set({ neutralSize: v, noNeutral: false })} />
          {(form.poles === '2' || form.poles === '3') && (
            <Field orientation="horizontal">
              <Checkbox id="ft-no-neutral" checked={form.noNeutral} disabled={!!form.neutralSize.trim()} onCheckedChange={(v) => set({ noNeutral: v === true })} />
              <FieldLabel htmlFor="ft-no-neutral" className="text-xs">No neutral</FieldLabel>
            </Field>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <TextField id="ft-ground" label="Ground size" value={form.groundSize} placeholder="4"
            onChange={(v) => set({ groundSize: v })} />
          {form.groundSize.trim() && (
            <Choice id="ft-ground-role" label="Ground role" value={form.groundRole ?? 'legacy'}
              options={[{ value: 'legacy', label: 'G (legacy)' }, { value: 'egc', label: 'EGC – Equipment ground' }, { value: 'ssbj', label: 'SSBJ – Supply-side bonding jumper' }]}
              onChange={(v) => set({ groundRole: v === 'legacy' ? undefined : v })} />
          )}
        </div>
        <Choice id="ft-material" label="Material" value={form.material} options={[{ value: 'cu', label: 'Copper' }, { value: 'al', label: 'Aluminum' }]} onChange={(v) => set({ material: v })} />
        <TextField id="ft-insulation" label="Insulation" value={form.insulation} onChange={(v) => set({ insulation: v })} />
        <Choice id="ft-conduit-type" label="Conduit" value={form.conduitType} options={racewayOptions(form.conduitType)} onChange={(v) => set({ conduitType: v })} />
        <TextField id="ft-conduit-size" label="Trade size (in)" value={form.conduitSize} placeholder="2-1/2" onChange={(v) => set({ conduitSize: v })} />
        <div className="col-span-3">
          <TextField id="ft-description" label="Description / remarks" value={form.description} onChange={(v) => set({ description: v })} />
        </div>
        <div className="flex justify-end gap-2 self-end">
          <Button size="sm" disabled={saveBlocked !== null} title={saveBlocked ?? undefined} data-testid="ft-save" onClick={save}>
            <Save data-icon="inline-start" />
            {editing ? `Save ${editing}` : 'Add feeder type'}
          </Button>
        </div>
      </FieldGroup>
      {(duplicate || error) && (
        <FieldDescription className="text-danger-600" role="alert">
          {duplicate ?? error}
        </FieldDescription>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ room templates

interface RuleRow {
  room: string
  devices: TemplateDeviceFilter
  circuit: string
  description: string
}

const EMPTY_RULE: RuleRow = { room: '', devices: 'receptacles', circuit: '', description: '' }

function TemplatesTab({ model, canEdit, editBlocked, submit, onApply }: CommonProps & { readonly onApply: (name: string) => void }) {
  const records = useMemo(() => circuitTemplates(model), [model])
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [rules, setRules] = useState<RuleRow[]>([{ ...EMPTY_RULE, room: 'Bedroom', circuit: '1' }, { ...EMPTY_RULE, room: 'Living', circuit: '3' }])
  const [editing, setEditing] = useState<string | null>(null)
  const { error, setError, send } = useSend(submit)
  const entry = {
    type: 'circuit_template',
    name,
    description,
    rules: rules.filter((r) => r.room.trim() !== '').map((r) => ({ room: r.room, devices: r.devices, ...(numOrNull(r.circuit) ? { circuit: numOrNull(r.circuit) } : {}), ...(r.description.trim() ? { description: r.description } : {}) })),
  }
  const load = (e: CircuitTemplateEntry) => {
    setEditing(e.name)
    setError(null)
    setName(e.name)
    setDescription(e.description)
    setRules(e.rules.map((r) => ({ room: r.room, devices: r.devices, circuit: r.circuit ? String(r.circuit) : '', description: r.description ?? '' })))
  }
  const setRule = (i: number, patch: Partial<RuleRow>) => setRules(rules.map((r, k) => (k === i ? { ...r, ...patch } : r)))
  const saveBlocked = editBlocked ?? (name.trim() === '' ? 'Give the template a name.' : entry.rules.length === 0 ? 'Add at least one room rule.' : null)
  return (
    <div className="flex flex-col gap-3">
      <FieldDescription>Your firm&apos;s convention: the first rule that matches a room&apos;s name wins, top to bottom. Applying it circuits the devices inside the rooms you choose, on the panel you name for each unit.</FieldDescription>
      {records.length > 0 && (
        <div className="flex flex-wrap gap-2" data-testid="templates-list">
          {records.map(({ entry: e }) => (
            <div key={e.name} className="flex items-center gap-1 rounded-md border px-2 py-1 text-xs">
              <span className="font-medium">{e.name}</span>
              <span className="text-muted-foreground">({e.rules.length} rules)</span>
              <Button variant="ghost" size="icon-sm" aria-label={`Edit ${e.name}`} disabled={!canEdit} title={canEdit ? undefined : (editBlocked ?? undefined)} onClick={() => load(e)}>
                <Pencil />
              </Button>
              <DeleteButton what={`room template ${e.name}`} disabled={!canEdit} why={editBlocked} onConfirm={() => send({ type: 'delete_catalog_entry', entryType: 'circuit_template', name: e.name }, `delete room template ${e.name}`)} />
              <Button variant="outline" size="sm" onClick={() => onApply(e.name)} disabled={!canEdit} title={canEdit ? undefined : (editBlocked ?? undefined)} data-testid="template-apply">
                <SquareStack data-icon="inline-start" />
                Apply to units
              </Button>
            </div>
          ))}
        </div>
      )}
      <FieldGroup className="grid grid-cols-2 gap-2">
        <TextField id="tpl-name" label="Template name" value={name} placeholder="Two-bedroom unit" onChange={setName} />
        <TextField id="tpl-description" label="Description" value={description} onChange={setDescription} />
      </FieldGroup>
      <div className="flex flex-col gap-1" data-testid="template-rules">
        {rules.map((r, i) => (
          <div key={i} className="grid grid-cols-[2fr_1.5fr_1fr_2fr_auto] items-end gap-2">
            <TextField id={`tpl-room-${i}`} label={i === 0 ? 'Room name has' : ''} value={r.room} placeholder="Bedroom" onChange={(v) => setRule(i, { room: v })} />
            <Choice id={`tpl-devices-${i}`} label={i === 0 ? 'Devices' : ''} value={r.devices} options={TEMPLATE_DEVICE_FILTERS.map((d) => ({ value: d, label: DEVICE_WORDS[d] }))} onChange={(v) => setRule(i, { devices: v })} />
            <TextField id={`tpl-circuit-${i}`} label={i === 0 ? 'Circuit' : ''} value={r.circuit} placeholder="next" onChange={(v) => setRule(i, { circuit: v })} />
            <TextField id={`tpl-desc-${i}`} label={i === 0 ? 'Description' : ''} value={r.description} placeholder="Bedroom receptacles" onChange={(v) => setRule(i, { description: v })} />
            <Button variant="ghost" size="icon-sm" aria-label={`Remove rule ${i + 1}`} onClick={() => setRules(rules.filter((_, k) => k !== i))} disabled={rules.length === 1} title={rules.length === 1 ? 'A template needs at least one rule' : undefined}>
              <Trash2 />
            </Button>
          </div>
        ))}
        <div className="flex justify-between">
          <Button variant="ghost" size="sm" onClick={() => setRules([...rules, { ...EMPTY_RULE }])}>
            <Plus data-icon="inline-start" />
            Add a room rule
          </Button>
          <Button size="sm" disabled={saveBlocked !== null} title={saveBlocked ?? undefined} data-testid="tpl-save" onClick={() => send(saveCommand(entry, editing), `save room template ${name}`) && setEditing(null)}>
            <Save data-icon="inline-start" />
            {editing ? `Save ${editing}` : 'Save template'}
          </Button>
        </div>
      </div>
      {error && (
        <FieldDescription className="text-danger-600" role="alert">
          {error}
        </FieldDescription>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ demand profiles

const CLASS_CHANGES: readonly { value: LineChange; label: string }[] = [
  { value: 'keep', label: 'As the base profile' },
  { value: 'full', label: 'At 100%' },
  { value: 'percent', label: 'At a percent' },
]
const ADDER_CHANGES: readonly { value: LineChange; label: string }[] = [
  { value: 'keep', label: 'As the base profile' },
  { value: 'percent', label: 'At a percent of the largest' },
]
const CUSTOM_CHANGE = { value: 'custom' as LineChange, label: 'A rule written by a script (kept)' }

function DemandProfilesTab({ model, canEdit, editBlocked, submit, edition }: CommonProps & { readonly edition: NecEdition | null }) {
  const records = useMemo(() => demandProfileEntries(model), [model])
  const projectEdition: NecEditionYear = edition?.edition ?? '2023'
  const [draft, setDraft] = useState<ProfileDraft>(() => newDraft(model, projectEdition))
  const [editing, setEditing] = useState<string | null>(null)
  const { error, setError, send } = useSend(submit)
  const errorRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [error])
  const set = (patch: Partial<ProfileDraft>) => setDraft({ ...draft, ...patch })
  const setLine = (key: string, patch: Partial<LineDraft>) => set({ lines: draft.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) })
  const bases = baseChoices(model, draft.edition, editing ?? undefined)
  const baseProblem = baseLines(model, draft.edition, draft.base, editing ?? undefined)
  const entry = entryOfDraft(model, draft, editing)
  const saveBlocked = editBlocked ?? (typeof entry === 'string' ? entry : null)
  const startNew = () => {
    setEditing(null)
    setError(null)
    setDraft(newDraft(model, projectEdition))
  }
  return (
    <div className="flex flex-col gap-3">
      <FieldDescription>
        Start from a registered profile, change the lines you need, and give a reason for each change. The calculation cites each reason. Schedules and panels pick a profile by its name.
      </FieldDescription>
      {canEdit && !editBlocked && <FirmDemandProfiles model={model} copy={(profile) => send(saveCommand(profile, null), `copy demand profile ${profile.name}`)} />}
      {records.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No project demand profiles</EmptyTitle>
            <EmptyDescription>Schedules use the code method for the project&apos;s edition until you save one here.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Table data-testid="demand-profiles-table">
          <TableCaption className="sr-only">Project demand profiles</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Label</TableHead>
              <TableHead>Starts from</TableHead>
              <TableHead>Edition</TableHead>
              <TableHead className="w-20" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {records.map(({ entry: e }) => {
              const derived = isDerivedDemandProfile(e.profile)
              const blocked = !canEdit ? editBlocked : derived ? null : 'A script wrote this whole profile. Change it with a script.'
              return (
                <TableRow key={e.name}>
                  <TableCell className="font-medium">{e.name}</TableCell>
                  <TableCell>{demandProfileEntryLabel(e)}</TableCell>
                  <TableCell>{isDerivedDemandProfile(e.profile) ? e.profile.base : 'A whole profile'}</TableCell>
                  <TableCell>NEC {e.edition}</TableCell>
                  <TableCell className="flex gap-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Edit ${e.name}`}
                      disabled={blocked !== null}
                      title={blocked ?? undefined}
                      onClick={() => {
                        const d = draftOf(model, e, setError)
                        if (!d) return
                        setEditing(e.name)
                        setError(null)
                        setDraft(d)
                      }}
                    >
                      <Pencil />
                    </Button>
                    <DeleteButton what={`demand profile ${e.name}`} disabled={!canEdit} why={editBlocked} onConfirm={() => send({ type: 'delete_catalog_entry', entryType: 'demand_profile', name: e.name }, `delete demand profile ${e.name}`)} />
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}
      {error && (
        <FieldDescription ref={errorRef} className="text-danger-600" role="alert">
          {error}
        </FieldDescription>
      )}
      <FieldGroup className="grid grid-cols-3 gap-2">
        <TextField id="dp-name" label="Name" value={draft.id} placeholder="project.lab-benches" onChange={(v) => set({ id: v })} />
        <TextField id="dp-label" label="Label on schedules" value={draft.label} placeholder="Project profile: lab benches at 100%" onChange={(v) => set({ label: v })} />
        <TextField id="dp-by" label="Decided by" value={draft.by} placeholder="J. Rivera, PE" onChange={(v) => set({ by: v })} />
        <Choice id="dp-edition" label="Code edition" value={draft.edition} options={NEC_EDITIONS.map((y) => ({ value: y, label: `NEC ${y}` }))} onChange={(v) => setDraft(rebase(model, draft, { edition: v }, editing ?? undefined))} />
        <Choice id="dp-base" label="Starts from" value={draft.base} options={bases.some((b) => b.value === draft.base) ? bases : [...bases, { value: draft.base, label: draft.base }]} onChange={(v) => setDraft(rebase(model, draft, { base: v }, editing ?? undefined))} />
        <Field orientation="horizontal" className="col-span-2 items-center">
          <Checkbox id="dp-inventory" checked={draft.inventoryOnly ?? false} onCheckedChange={(v) => set({ inventoryOnly: v === true })} />
          <FieldLabel htmlFor="dp-inventory" className="text-xs font-normal">Inventory only (withhold device and feeder sizing)</FieldLabel>
        </Field>
        <TextField id="dp-description" label="Description" value={draft.description} onChange={(v) => set({ description: v })} />
      </FieldGroup>
      {typeof baseProblem === 'string' ? (
        <FieldDescription className="text-danger-600" role="alert">
          {baseProblem}
        </FieldDescription>
      ) : (
        <div className="flex flex-col gap-1" data-testid="demand-profile-lines">
          {draft.lines.map((line, i) => (
            <div key={line.key} className="grid grid-cols-[2fr_2fr_1fr_3fr] items-end gap-2">
              <Field>
                {i === 0 && <FieldLabel className="text-xs">Line</FieldLabel>}
                <span className="text-xs">{line.label}</span>
              </Field>
              {line.kind === 'fixed' ? (
                <span className="text-muted-foreground col-span-3 text-xs">The larger of these counts. It can&apos;t be changed here.</span>
              ) : (
                <>
                  <Choice
                    id={`dp-change-${line.key}`}
                    label={i === 0 ? 'Counted' : ''}
                    value={line.change}
                    options={[...(line.kind === 'adder' ? ADDER_CHANGES : CLASS_CHANGES), ...(line.change === 'custom' ? [CUSTOM_CHANGE] : [])]}
                    onChange={(v) => setLine(line.key, { change: v })}
                  />
                  <TextField id={`dp-percent-${line.key}`} label={i === 0 ? 'Percent' : ''} value={line.change === 'percent' ? line.percent : ''} placeholder={line.change === 'percent' ? '75' : ''} onChange={(v) => setLine(line.key, { percent: v, change: 'percent' })} />
                  <TextField id={`dp-reason-${line.key}`} label={i === 0 ? 'Reason for change' : ''} value={line.reason} placeholder={line.change === 'keep' ? '' : 'Why this project departs here'} onChange={(v) => setLine(line.key, { reason: v })} />
                </>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="flex justify-between">
        <Button variant="ghost" size="sm" onClick={startNew}>
          <Plus data-icon="inline-start" />
          New profile
        </Button>
        <Button
          size="sm"
          disabled={saveBlocked !== null}
          title={saveBlocked ?? undefined}
          data-testid="dp-save"
          onClick={() => {
            if (typeof entry === 'string') return
            if (send(saveCommand(entry, editing), `save demand profile ${entry.name}`)) setEditing(entry.name)
          }}
        >
          <Save data-icon="inline-start" />
          {editing ? `Save ${editing}` : 'Save profile'}
        </Button>
      </div>
      {saveBlocked && canEdit && (draft.id.trim() !== '' || draft.label.trim() !== '') && (
        <FieldDescription className="text-xs" data-testid="dp-blocked">
          {saveBlocked}
        </FieldDescription>
      )}
    </div>
  )
}

/**
 * Electrical › Electrical types: the project's connection types, feeder types
 * and room templates. Everything here is model data (it syncs and undoes
 * like any edit) and is what devices, feeders and the room-template action
 * refer to by name. Esc closes; nothing is saved until a Save button.
 */
export function ElectricalTypesDialog({
  model,
  engine,
  edition,
  canEdit,
  editBlocked,
  submit,
  initialTab,
  initialFeederMark,
  selectedDevices,
  onApplyTemplate,
  onClose,
}: CommonProps & {
  readonly engine: ElectricalLoadEngine
  readonly edition: NecEdition | null
  readonly initialTab: ElectricalTypesTab
  /** From the feeder schedule: a source mark to open, or null for a blank type. */
  readonly initialFeederMark?: string | null
  readonly selectedDevices: readonly string[]
  readonly onApplyTemplate: (name: string) => void
  readonly onClose: () => void
}) {
  const [tab, setTab] = useState<ElectricalTypesTab>(initialTab)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl" data-testid="electrical-types-dialog">
        <DialogHeader>
          <DialogTitle>Electrical types</DialogTitle>
          <DialogDescription>Records the model refers to by name: connection types on devices, feeder types on feeders, room templates for circuiting units, the project's demand profiles, and how plans label repeated typicals.</DialogDescription>
        </DialogHeader>
        {!canEdit && editBlocked && (
          <Alert>
            <CircleAlert />
            <AlertTitle>Read only</AlertTitle>
            <AlertDescription>{editBlocked}</AlertDescription>
          </Alert>
        )}
        <Tabs value={tab} onValueChange={(v) => setTab(v as ElectricalTypesTab)}>
          <TabsList>
            <TabsTrigger value="connection">Connection types</TabsTrigger>
            <TabsTrigger value="feeder">Feeder types</TabsTrigger>
            <TabsTrigger value="template">Room templates</TabsTrigger>
            <TabsTrigger value="demand">Demand profiles</TabsTrigger>
            <TabsTrigger value="drafting">Drafting</TabsTrigger>
          </TabsList>
          <TabsContent value="connection">
            <ConnectionTypesTab model={model} canEdit={canEdit} editBlocked={editBlocked} submit={submit} selectedDevices={selectedDevices} />
          </TabsContent>
          <TabsContent value="feeder">
            <FeederTypesTab model={model} canEdit={canEdit} editBlocked={editBlocked} submit={submit} engine={engine} edition={edition} initialMark={initialFeederMark} onSaved={initialFeederMark !== undefined ? onClose : undefined} />
          </TabsContent>
          <TabsContent value="template">
            <TemplatesTab model={model} canEdit={canEdit} editBlocked={editBlocked} submit={submit} onApply={onApplyTemplate} />
          </TabsContent>
          <TabsContent value="demand">
            <DemandProfilesTab model={model} canEdit={canEdit} editBlocked={editBlocked} submit={submit} edition={edition} />
          </TabsContent>
          <TabsContent value="drafting">
            <DraftingStandardTab model={model} canEdit={canEdit} editBlocked={editBlocked} submit={submit} />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}

