'use client'

import { useMemo, useState } from 'react'
import { Hammer, Undo2 } from 'lucide-react'
import {
  groupIdOf,
  isOrganized,
  narrowOrganizationSelection,
  organizationOf,
  organizationSelectionScopes,
  phaseCreatedOf,
  phaseDemolishedOf,
  previewCreationPhase,
  previewDemolitionPhase,
  previewGroupAssignment,
  type BimElement,
  type GroupAssignmentReview,
  type ModelState,
  type OrganizationScopeOption,
  type PhaseFieldReview,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '../../ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '../../ui/select'
import type { SubmitCommand } from '../views-sheets/types'

const NOT_DEMOLISHED = 'none'
const MIXED = 'mixed'
const ALL_SCOPE = 'all'

interface Props {
  readonly model: ModelState
  /** What is selected: one element, or a run / branch / system / box selection. */
  readonly ids: readonly string[]
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly submit: SubmitCommand
}

type PendingChange =
  | { readonly kind: 'group'; readonly groupId: string; readonly model: ModelState; readonly selection: string }
  | { readonly kind: 'phaseCreated'; readonly phaseId: string; readonly model: ModelState; readonly selection: string }
  | { readonly kind: 'phaseDemolished'; readonly phaseId: string | null; readonly model: ModelState; readonly selection: string }

interface Notice {
  readonly kind: 'group' | 'phaseCreated' | 'phaseDemolished'
  readonly text: string
}

function common(values: readonly string[]): string {
  const first = values[0]
  return first !== undefined && values.every((v) => v === first) ? first : MIXED
}

function duplicateLabels(options: readonly OrganizationScopeOption[]): ReadonlySet<string> {
  const counts = new Map<string, number>()
  for (const option of options) counts.set(option.label, (counts.get(option.label) ?? 0) + 1)
  return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([label]) => label))
}

function optionText(option: OrganizationScopeOption, ambiguous: ReadonlySet<string>): string {
  const name = ambiguous.has(option.label) ? `${option.label} (${option.id})` : option.label
  return `${name} · ${option.count}`
}

function groupScopeWords(review: Extract<GroupAssignmentReview, { ok: true }>, narrowed: boolean): string {
  const applies = review.command?.ids.length ?? 0
  const skipped = review.total - applies
  const reasons = [
    review.locked ? `${review.locked} locked` : null,
    review.unavailable ? `${review.unavailable} unavailable or not assignable` : null,
    review.unchanged ? `${review.unchanged} already in "${review.groupName}"` : null,
  ].filter(Boolean).join(', ')
  return `Applies to ${applies} of ${review.total} ${narrowed ? 'in scope' : 'selected'}. ${skipped} skipped${reasons ? ` (${reasons})` : ''}. Phases stay as they are.`
}

function phaseScopeWords(review: Extract<PhaseFieldReview, { ok: true }>, narrowed: boolean): string {
  const applies = review.command?.ids.length ?? 0
  const skipped = review.total - applies
  const sameReason = review.field === 'phaseCreated'
    ? `already built in "${review.phaseName}"`
    : review.phaseName === 'Not demolished'
      ? 'already not demolished'
      : `already demolished in "${review.phaseName}"`
  const orderReason = review.field === 'phaseCreated'
    ? `demolished before "${review.phaseName}"`
    : `built after "${review.phaseName}"`
  const reasons = [
    review.locked ? `${review.locked} locked` : null,
    review.unavailable ? `${review.unavailable} unavailable or has no phase` : null,
    review.unchanged ? `${review.unchanged} ${sameReason}` : null,
    review.phaseOrder ? `${review.phaseOrder} ${orderReason}` : null,
  ].filter(Boolean).join(', ')
  const other = review.field === 'phaseCreated'
    ? 'Group and Demolished in stay as they are.'
    : 'Group and Built in stay as they are.'
  return `Applies to ${applies} of ${review.total} ${narrowed ? 'in scope' : 'selected'}. ${skipped} skipped${reasons ? ` (${reasons})` : ''}. ${other}`
}

/** Group and phases of the selection, with exact class/type narrowing and per-field bulk reviews. */
export function ElementOrganizationFields({ model, ids, canEdit, blockedReason, submit }: Props) {
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [scopeKey, setScopeKey] = useState<string>(ALL_SCOPE)
  const [pending, setPending] = useState<PendingChange | null>(null)

  const org = organizationOf(model)
  const distinct = useMemo(() => [...new Set(ids)], [ids])
  const bulk = distinct.length > 1
  const allElements = useMemo(
    () => distinct.map((id) => model.elements[id]).filter((el): el is BimElement => el !== undefined && isOrganized(el) && !('deleted' in el && el.deleted)),
    [distinct, model.elements],
  )
  const scopes = useMemo(() => (bulk ? organizationSelectionScopes(model, distinct) : null), [bulk, distinct, model])
  const activeScope = useMemo(
    () => (scopeKey === ALL_SCOPE || !scopes ? null : (scopes.classes.find((c) => c.key === scopeKey) ?? scopes.types.find((t) => t.key === scopeKey) ?? null)),
    [scopeKey, scopes],
  )
  const effectiveScopeKey = activeScope ? activeScope.key : ALL_SCOPE
  const narrowed = activeScope !== null
  const targetIds = useMemo(
    () => (activeScope ? narrowOrganizationSelection(model, distinct, activeScope) : distinct),
    [activeScope, distinct, model],
  )
  const elements = useMemo(
    () => (activeScope
      ? targetIds.map((id) => model.elements[id]).filter((el): el is BimElement => el !== undefined && isOrganized(el) && !('deleted' in el && el.deleted))
      : allElements),
    [activeScope, allElements, model.elements, targetIds],
  )

  const selection = useMemo(() => JSON.stringify(distinct), [distinct])
  const stale = pending !== null && (pending.model.elements !== model.elements || pending.model.revision !== model.revision || pending.selection !== selection)

  const groupReview = useMemo<GroupAssignmentReview | null>(
    () => (pending?.kind === 'group' && !stale ? previewGroupAssignment(model, targetIds, pending.groupId) : null),
    [model, pending, stale, targetIds],
  )
  const creationReview = useMemo<PhaseFieldReview | null>(
    () => (pending?.kind === 'phaseCreated' && !stale ? previewCreationPhase(model, targetIds, pending.phaseId) : null),
    [model, pending, stale, targetIds],
  )
  const demolitionReview = useMemo<PhaseFieldReview | null>(
    () => (pending?.kind === 'phaseDemolished' && !stale ? previewDemolitionPhase(model, targetIds, pending.phaseId) : null),
    [model, pending, stale, targetIds],
  )

  if (allElements.length === 0) return null

  const list = elements.map((el) => el.id)
  const what = elements.length === 1 ? 'it' : `these ${elements.length}`
  const group = common(elements.map((el) => groupIdOf(org, el)))
  const created = common(elements.map((el) => phaseCreatedOf(org, el)))
  const demolished = common(elements.map((el) => phaseDemolishedOf(org, el) ?? NOT_DEMOLISHED))
  const anyDemolished = elements.some((el) => phaseDemolishedOf(org, el) !== null)
  const locked = elements.map((el) => org.groupById.get(groupIdOf(org, el))).find((g) => g?.entry.locked)
  const singleBlocked = !canEdit ? blockedReason : locked ? `"${locked.entry.name}" is locked. Unlock it in Manage › Groups & phases to change ${what}.` : null
  const bulkBlocked = !canEdit ? blockedReason : null
  const blocked = bulk ? bulkBlocked : singleBlocked
  const activePhase = org.phases.find((p) => p.id === org.activePhaseId)
  const run = (refusal: string | null) => setError(refusal)

  const canNarrow = Boolean(
    scopes && (
      scopes.classes.length > 1 ||
      scopes.types.length > 1 ||
      scopes.classes.some((c) => c.count < distinct.length) ||
      scopes.types.some((t) => t.count < distinct.length)
    ),
  )
  const ambiguousClasses = scopes ? duplicateLabels(scopes.classes) : new Set<string>()
  const ambiguousTypes = scopes ? duplicateLabels(scopes.types) : new Set<string>()

  const applyGroup = () => {
    if (!canEdit || stale || !groupReview?.ok || !groupReview.command) return
    const refusal = submit(groupReview.command, `Move ${groupReview.command.ids.length} to ${groupReview.groupName}`)
    setError(refusal)
    if (refusal) return
    setPending(null)
    setNotice({
      kind: 'group',
      text: `Group change submitted for ${groupReview.command.ids.length} of ${groupReview.total}. ${groupReview.total - groupReview.command.ids.length} skipped.`,
    })
  }

  const applyPhase = (review: PhaseFieldReview | null, kind: 'phaseCreated' | 'phaseDemolished') => {
    if (!canEdit || stale || !review?.ok || !review.command) return
    const label = kind === 'phaseCreated'
      ? `Set ${review.command.ids.length} as built in ${review.phaseName}`
      : review.phaseName === 'Not demolished'
        ? `Restore ${review.command.ids.length}`
        : `Demolish ${review.command.ids.length} in ${review.phaseName}`
    const refusal = submit(review.command, label)
    setError(refusal)
    if (refusal) return
    setPending(null)
    setNotice({
      kind,
      text: `${kind === 'phaseCreated' ? 'Built in' : 'Demolished in'} change submitted for ${review.command.ids.length} of ${review.total}. ${review.total - review.command.ids.length} skipped.`,
    })
  }

  const createdValue = pending?.kind === 'phaseCreated' ? pending.phaseId : created
  const demolishedValue = pending?.kind === 'phaseDemolished' ? (pending.phaseId ?? NOT_DEMOLISHED) : demolished

  return (
    <FieldSet data-testid="element-organization">
      <FieldLegend variant="label">Group and phase</FieldLegend>
      <FieldGroup className="gap-3">
        {canNarrow && scopes && (
          <Field>
            <FieldLabel htmlFor="el-organization-scope">Scope</FieldLabel>
            <Select
              value={effectiveScopeKey}
              onValueChange={(value) => {
                setScopeKey(value)
                setError(null)
                setNotice(null)
              }}
            >
              <SelectTrigger id="el-organization-scope" size="sm" data-testid="element-organization-scope">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={ALL_SCOPE} data-scope-key={ALL_SCOPE}>
                    All selected · {distinct.length}
                  </SelectItem>
                </SelectGroup>
                {scopes.classes.length > 0 && (
                  <>
                    <SelectSeparator />
                    <SelectGroup>
                      <SelectLabel>Exact class</SelectLabel>
                      {scopes.classes.map((option) => (
                        <SelectItem key={option.key} value={option.key} data-scope-key={option.key}>
                          {optionText(option, ambiguousClasses)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </>
                )}
                {scopes.types.length > 0 && (
                  <>
                    <SelectSeparator />
                    <SelectGroup>
                      <SelectLabel>Exact type</SelectLabel>
                      {scopes.types.map((option) => (
                        <SelectItem key={option.key} value={option.key} data-scope-key={option.key}>
                          {optionText(option, ambiguousTypes)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </>
                )}
              </SelectContent>
            </Select>
            {activeScope && (
              <FieldDescription data-testid="element-organization-scope-summary">
                Narrowed to {activeScope.kind === 'class' ? 'class' : 'type'} &ldquo;
                {(activeScope.kind === 'class' ? ambiguousClasses : ambiguousTypes).has(activeScope.label)
                  ? `${activeScope.label} (${activeScope.id})`
                  : activeScope.label}
                &rdquo; ({activeScope.count} of {distinct.length} selected).
              </FieldDescription>
            )}
          </Field>
        )}

        <Field>
          <FieldLabel htmlFor="el-group">Group</FieldLabel>
          <Select
            value={pending?.kind === 'group' ? pending.groupId : group}
            disabled={bulk ? !canEdit : singleBlocked !== null}
            onValueChange={(id) => {
              if (id === MIXED || !canEdit) return
              setNotice(null)
              setError(null)
              if (!bulk) {
                run(submit({ type: 'assign_elements_to_group', ids: list, groupId: id }, `move ${what} to ${org.groupById.get(id)?.entry.name ?? 'that group'}`))
                return
              }
              setPending({ kind: 'group', groupId: id, model, selection })
            }}
          >
            <SelectTrigger id="el-group" size="sm" data-testid="element-group">
              <SelectValue placeholder="Mixed groups" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {group === MIXED && (
                  <SelectItem value={MIXED} disabled>
                    Mixed groups
                  </SelectItem>
                )}
                {org.groups.map((g) => (
                  <SelectItem key={g.id} value={g.id} disabled={g.entry.locked}>
                    {g.entry.name}
                    {g.entry.locked ? ' (locked)' : ''}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {bulk && (
            <FieldDescription data-testid="element-group-current">
              {group === MIXED ? 'Mixed groups in scope.' : `Current group: ${org.groupById.get(group)?.entry.name ?? group}.`}
              {pending?.kind !== 'group' ? ' Choose a different group to review the change.' : ''}
            </FieldDescription>
          )}
          {pending?.kind === 'group' && (
            <div className="space-y-2 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-subtle) p-2.5 text-(--mutiny-text)" data-testid="element-group-review">
              <FieldDescription role="status" className="text-(--mutiny-text)">
                {stale ? 'The model or selection changed. Cancel and choose the group again.' : groupReview?.ok ? groupScopeWords(groupReview, narrowed) : groupReview?.message}
              </FieldDescription>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" type="button" disabled={!canEdit || stale || !groupReview?.ok || !groupReview.command} onClick={applyGroup}>Apply group change</Button>
                <Button size="sm" type="button" variant="outline" onClick={() => { setPending(null); setError(null) }}>Cancel</Button>
              </div>
            </div>
          )}
          {notice?.kind === 'group' && <FieldDescription role="status" data-testid="element-group-result">{notice.text}</FieldDescription>}
        </Field>

        <Field>
          <FieldLabel htmlFor="el-phase-created">Built in</FieldLabel>
          <Select
            value={createdValue}
            disabled={bulk ? !canEdit : singleBlocked !== null}
            onValueChange={(id) => {
              if (id === MIXED || !canEdit) return
              setNotice(null)
              setError(null)
              if (!bulk) {
                run(submit({ type: 'set_element_phases', ids: list, phaseCreated: id }, `set ${what} as built in ${org.phases.find((p) => p.id === id)?.entry.name ?? 'that phase'}`))
                return
              }
              setPending({ kind: 'phaseCreated', phaseId: id, model, selection })
            }}
          >
            <SelectTrigger id="el-phase-created" size="sm" data-testid="element-phase-created">
              <SelectValue placeholder="Mixed phases" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {created === MIXED && (
                  <SelectItem value={MIXED} disabled>
                    Mixed phases
                  </SelectItem>
                )}
                {org.phases.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.entry.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {bulk && (
            <FieldDescription data-testid="element-phase-created-current">
              {created === MIXED ? 'Mixed Built in phases in scope.' : `Current Built in: ${org.phases.find((p) => p.id === created)?.entry.name ?? created}.`}
              {pending?.kind !== 'phaseCreated' ? ' Choose a phase to review the change.' : ''}
            </FieldDescription>
          )}
          {pending?.kind === 'phaseCreated' && (
            <div className="space-y-2 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-subtle) p-2.5 text-(--mutiny-text)" data-testid="element-phase-created-review">
              <FieldDescription role="status" className="text-(--mutiny-text)">
                {stale ? 'The model or selection changed. Cancel and choose the phase again.' : creationReview?.ok ? phaseScopeWords(creationReview, narrowed) : creationReview?.message}
              </FieldDescription>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" type="button" disabled={!canEdit || stale || !creationReview?.ok || !creationReview.command} onClick={() => applyPhase(creationReview, 'phaseCreated')}>Apply Built in change</Button>
                <Button size="sm" type="button" variant="outline" onClick={() => { setPending(null); setError(null) }}>Cancel</Button>
              </div>
            </div>
          )}
          {notice?.kind === 'phaseCreated' && <FieldDescription role="status" data-testid="element-phase-created-result">{notice.text}</FieldDescription>}
        </Field>

        <Field>
          <FieldLabel htmlFor="el-phase-demolished">Demolished in</FieldLabel>
          <Select
            value={demolishedValue}
            disabled={bulk ? !canEdit : singleBlocked !== null}
            onValueChange={(id) => {
              if (id === MIXED || !canEdit) return
              const nextPhaseId = id === NOT_DEMOLISHED ? null : id
              setNotice(null)
              setError(null)
              if (!bulk) {
                run(submit({ type: 'set_element_phases', ids: list, phaseDemolished: nextPhaseId }, nextPhaseId === null ? `restore ${what}` : `demolish ${what}`))
                return
              }
              setPending({ kind: 'phaseDemolished', phaseId: nextPhaseId, model, selection })
            }}
          >
            <SelectTrigger id="el-phase-demolished" size="sm" data-testid="element-phase-demolished">
              <SelectValue placeholder="Mixed" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {demolished === MIXED && (
                  <SelectItem value={MIXED} disabled>
                    Mixed
                  </SelectItem>
                )}
                <SelectItem value={NOT_DEMOLISHED}>Not demolished</SelectItem>
                {org.phases.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.entry.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {bulk && (
            <FieldDescription data-testid="element-phase-demolished-current">
              {demolished === MIXED
                ? 'Mixed Demolished in phases in scope.'
                : demolished === NOT_DEMOLISHED
                  ? 'Currently not demolished in scope.'
                  : `Current Demolished in: ${org.phases.find((p) => p.id === demolished)?.entry.name ?? demolished}.`}
              {pending?.kind !== 'phaseDemolished' ? ' Choose a phase to review the change.' : ''}
            </FieldDescription>
          )}
          {pending?.kind === 'phaseDemolished' && (
            <div className="space-y-2 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-subtle) p-2.5 text-(--mutiny-text)" data-testid="element-phase-demolished-review">
              <FieldDescription role="status" className="text-(--mutiny-text)">
                {stale ? 'The model or selection changed. Cancel and choose the phase again.' : demolitionReview?.ok ? phaseScopeWords(demolitionReview, narrowed) : demolitionReview?.message}
              </FieldDescription>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" type="button" disabled={!canEdit || stale || !demolitionReview?.ok || !demolitionReview.command} onClick={() => applyPhase(demolitionReview, 'phaseDemolished')}>Apply Demolished in change</Button>
                <Button size="sm" type="button" variant="outline" onClick={() => { setPending(null); setError(null) }}>Cancel</Button>
              </div>
            </div>
          )}
          {notice?.kind === 'phaseDemolished' && <FieldDescription role="status" data-testid="element-phase-demolished-result">{notice.text}</FieldDescription>}
        </Field>

        {anyDemolished ? (
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={bulk ? !canEdit : singleBlocked !== null}
            onClick={() => {
              if (!canEdit) return
              setNotice(null)
              setError(null)
              if (!bulk) {
                run(submit({ type: 'undemolish_elements', ids: list }, `restore ${what}`))
                return
              }
              setPending({ kind: 'phaseDemolished', phaseId: null, model, selection })
            }}
            data-testid="element-undemolish"
          >
            <Undo2 data-icon="inline-start" />
            Not demolished
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={bulk ? !canEdit || !activePhase : singleBlocked !== null}
            onClick={() => {
              if (!canEdit) return
              setNotice(null)
              setError(null)
              if (!bulk) {
                run(submit({ type: 'demolish_elements', ids: list }, `demolish ${what}`))
                return
              }
              if (!activePhase) return
              setPending({ kind: 'phaseDemolished', phaseId: activePhase.id, model, selection })
            }}
            data-testid="element-demolish"
          >
            <Hammer data-icon="inline-start" />
            Demolish in {activePhase?.entry.name ?? 'the active phase'}
          </Button>
        )}
        {(error ?? blocked) && (
          <FieldDescription className={error ? 'text-(--mutiny-danger)' : undefined} role={error ? 'alert' : undefined}>
            {error ?? blocked}
          </FieldDescription>
        )}
      </FieldGroup>
    </FieldSet>
  )
}
