'use client'

import { useEffect, useMemo, useState } from 'react'
import { NODE_DEMAND_AREA_KEY, NODE_DEMAND_ZONE_KEY, NODE_DEMAND_FACTS_KEY, NODE_DEMAND_PROFILE_KEY, NODE_DEMAND_REASON_KEY, electricalNodeDisplayReport, resolveLinkedArea, parseNodeDemandFacts, registeredElectricalRules } from '@permitzip/bim-pack-electrical'
import { elementsOfKind, isSpacesZone, type ModelState, type PartInstance } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import type { SubmitCommand } from '../views-sheets/types'

const text = (v: unknown) => (typeof v === 'string' ? v : '')
/** The picker's value for "the panel names no profile": no rules id is empty, so this can't collide with one. */
const FOLLOW = ' '

/**
 * What the form says under a saved panel choice: the calculation's refusal in
 * words when the profile could not run (a fractional circuit count, a missing
 * base), else the line the schedule prints. Null when the panel names none.
 */
export function panelDemandStatus(model: ModelState, partId: string): { readonly text: string; readonly refused: boolean; readonly review: string | null } | null {
  const { override, refused, report } = electricalNodeDisplayReport(model, partId)
  if (!override) return null
  return { text: refused ?? override.says, refused: !override.used, review: report?.demand.areaBasis?.review ?? null }
}

/**
 * A panel's own demand profile: the profile it is calculated under whatever a
 * schedule asks for, the reason (required, printed under its schedule), and
 * the facts the profile reads (floor area and the like). Nothing is saved
 * until Save.
 */
export function PanelDemandForm({ model, part, canEdit, editBlocked, submit, onManageProfiles }: { readonly model: ModelState; readonly part: PartInstance; readonly canEdit: boolean; readonly editBlocked: string | null; readonly submit: SubmitCommand; readonly onManageProfiles: () => void }) {
  const saved = { profile: text(part.values[NODE_DEMAND_PROFILE_KEY]).trim(), reason: text(part.values[NODE_DEMAND_REASON_KEY]), facts: text(part.values[NODE_DEMAND_FACTS_KEY]), zone: text(part.values[NODE_DEMAND_ZONE_KEY]), manual: String(part.values[NODE_DEMAND_AREA_KEY] ?? '') }
  const [profile, setProfile] = useState(saved.profile)
  const [reason, setReason] = useState(saved.reason)
  const [facts, setFacts] = useState(saved.facts)
  const [zone, setZone] = useState(saved.zone)
  const [manual, setManual] = useState(saved.manual)
  const [refusal, setRefusal] = useState<string | null>(null)
  useEffect(() => {
    setProfile(saved.profile)
    setReason(saved.reason)
    setFacts(saved.facts)
    setZone(saved.zone)
    setManual(saved.manual)
    setRefusal(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [part.id, saved.profile, saved.reason, saved.facts, saved.zone, saved.manual])

  const choices = useMemo(() => registeredElectricalRules(model), [model])
  const known = profile === '' || choices.some((c) => c.id === profile)
  const zones = useMemo(() => elementsOfKind(model.elements, 'zone').filter(isSpacesZone), [model.elements])
  const linked = useMemo(() => resolveLinkedArea(model.elements, { values: { [NODE_DEMAND_ZONE_KEY]: zone } }, []), [model.elements, zone])
  const status = useMemo(() => panelDemandStatus(model, part.id), [model, part.id])
  const area = manual.trim() ? Number(manual) : null
  const invalidArea = !zone && area !== null && (!Number.isFinite(area) || area <= 0)
  const factProblems = facts.trim() ? parseNodeDemandFacts(facts).problems : []
  const changed = zone !== saved.zone || manual !== saved.manual || profile !== saved.profile || reason.trim() !== saved.reason.trim() || facts.trim() !== saved.facts.trim()
  const blocked = editBlocked ?? (!changed ? 'Nothing to save.' : profile !== '' && reason.trim() === '' ? 'Give the reason. It prints under the panel schedule.' : invalidArea ? 'Enter a positive floor area or clear the manual value.' : linked?.reason ? linked.reason : factProblems.length > 0 ? `Facts: ${factProblems[0]}.` : null)
  const save = () =>
    setRefusal(
      submit(
        { type: 'set_element_values', elementIds: [part.id], values: { [NODE_DEMAND_PROFILE_KEY]: profile || null, [NODE_DEMAND_REASON_KEY]: profile ? reason.trim() : null, [NODE_DEMAND_FACTS_KEY]: facts.trim() || null, [NODE_DEMAND_ZONE_KEY]: zone || null, ...(!zone ? { [NODE_DEMAND_AREA_KEY]: area } : {}) } },
        profile ? `set the demand profile of ${part.mark ?? part.id}` : `clear the demand profile of ${part.mark ?? part.id}`,
      ),
    )
  return (
    <div className="flex flex-col gap-2" data-testid="panel-demand-form">
      <Field>
        <FieldLabel htmlFor="panel-demand-profile" className="text-xs">
          Demand profile
        </FieldLabel>
        <Select value={profile === '' ? FOLLOW : profile} disabled={!canEdit} onValueChange={(v) => setProfile(v === FOLLOW ? '' : v)}>
          <SelectTrigger id="panel-demand-profile" size="sm" data-testid="panel-demand-profile">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={FOLLOW}>As each schedule asks</SelectItem>
              {choices.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.label}
                </SelectItem>
              ))}
              {!known && <SelectItem value={profile}>{profile} (not saved in this model)</SelectItem>}
            </SelectGroup>
          </SelectContent>
        </Select>
        <FieldDescription className="text-xs">This panel&apos;s own load is worked under it. Panels upstream keep their own rules.</FieldDescription>
      </Field>
      {profile !== '' && (
        <Field>
          <FieldLabel htmlFor="panel-demand-reason" className="text-xs">
            Reason
          </FieldLabel>
          <Input id="panel-demand-reason" className="h-8 text-xs" value={reason} disabled={!canEdit} placeholder="Why this panel departs from the schedule's rules" onChange={(e) => setReason(e.target.value)} data-testid="panel-demand-reason" />
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="panel-demand-zone" className="text-xs">Served floor area</FieldLabel>
        <Select value={zone || FOLLOW} disabled={!canEdit} onValueChange={(v) => setZone(v === FOLLOW ? '' : v)}>
          <SelectTrigger id="panel-demand-zone" size="sm" data-testid="panel-demand-zone"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={FOLLOW}>Manual area or panel facts</SelectItem>
              {zones.map((z) => <SelectItem key={z.id} value={z.id}>{z.name} ({z.id})</SelectItem>)}
              {zone && !zones.some((z) => z.id === zone) && <SelectItem value={zone}>{zone} (unavailable)</SelectItem>}
            </SelectGroup>
          </SelectContent>
        </Select>
        <FieldDescription className="text-xs">Select the zone of spaces served by this panel. Verify gross versus net floor area and exclusions before sealing.</FieldDescription>
      </Field>
      {linked ? (
        <FieldDescription className={`text-xs${linked.reason ? ' text-danger-600' : ''}`} data-testid="panel-demand-linked">
          {linked.reason ?? `${linked.areaM2?.toFixed(2)} m² from selected spaces. ${linked.spaces.map((s) => `${s.id} (${s.category || 'check use'}, ${s.areaM2.toFixed(2)} m²)`).join(', ')}`}
        </FieldDescription>
      ) : (
        <Field>
          <FieldLabel htmlFor="panel-demand-area" className="text-xs">Manual floor area (m²)</FieldLabel>
          <Input id="panel-demand-area" type="number" min="0" step="any" className="h-8 text-xs" value={manual} disabled={!canEdit} onChange={(e) => setManual(e.target.value)} data-testid="panel-demand-area" />
          <FieldDescription className="text-xs">{invalidArea ? 'Enter a positive floor area or clear this field.' : 'Overrides floor_area in demand facts. Clear to use those facts.'}</FieldDescription>
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="panel-demand-facts" className="text-xs">
          Demand facts
        </FieldLabel>
        <Input id="panel-demand-facts" className="h-8 text-xs" value={facts} disabled={!canEdit} placeholder="small_appliance_circuits=2; laundry_circuits=1" onChange={(e) => setFacts(e.target.value)} data-testid="panel-demand-facts" />
        <FieldDescription className="text-xs">What a profile reads about this panel, as name=number. A profile uses only the facts it declares.</FieldDescription>
      </Field>
      {status && !changed && (
        <FieldDescription className={`text-xs${status.refused ? ' text-danger-600' : ''}`} data-testid="panel-demand-status">
          {status.text}
          {status.review && ` · ${status.review}`}
        </FieldDescription>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={blocked !== null} title={blocked ?? undefined} onClick={save} data-testid="panel-demand-save">
          Save demand settings
        </Button>
        <Button size="sm" variant="ghost" onClick={onManageProfiles} data-testid="panel-demand-manage">
          Project profiles…
        </Button>
      </div>
      {refusal && (
        <FieldDescription className="text-danger-600 text-xs" role="alert">
          {refusal}
        </FieldDescription>
      )}
    </div>
  )
}
