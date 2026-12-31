'use client'

import { useMemo, useState } from 'react'
import Pencil from 'lucide-react/icons/pencil'
import Plus from 'lucide-react/icons/plus'
import Trash2 from 'lucide-react/icons/trash-2'
import type { BasisReading, BasisRow, ValueBasis } from '@permitzip/bim-kernel/basis'
import type { ModelState } from '@permitzip/bim-kernel'
import { Alert, AlertDescription } from '../../ui/alert'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '../../ui/select'
import { Separator } from '../../ui/separator'
import type { SubmitCommand } from '../views-sheets/types'
import {
  BASIS_NOT_RECORDED,
  KNOWN_BASIS_CONFIDENCES,
  KNOWN_BASIS_SOURCE_KINDS,
  MAX_BASIS_KEY_LENGTH,
  MAX_BASIS_SOURCE_REF_LENGTH,
  MAX_VALUE_BASIS_ENTRIES,
  basisEditBlockedReason,
  buildClearBasisCommand,
  buildSetBasisCommand,
  confidenceLabel,
  draftFromBasis,
  formatBasisTimestamp,
  isBasisEligible,
  isPlaceholderMaturity,
  ladderLabel,
  readElementBasisSnapshot,
  rungLabel,
  rungTone,
  sourceKindLabel,
  validateBasisKey,
  type BasisConfidenceChoice,
  type BasisDraft,
  type BasisTone,
  type SuggestedValueKey,
} from './value-basis-model'

const NONE_OPTION = '__none__'
const CUSTOM_KEY_OPTION = '__custom__'

const TONE_CLASSES: Readonly<Record<BasisTone, string>> = {
  warning: 'border-warning-300 bg-warning-50 text-warning-800',
  info: 'border-info-300 bg-info-50 text-info-800',
  success: 'border-success-300 bg-success-50 text-success-800',
  neutral: 'border-border bg-muted text-muted-foreground',
}

type EditTarget =
  | { readonly kind: 'record' }
  | { readonly kind: 'value'; readonly key: string }
  | { readonly kind: 'new-value' }

export interface ValueBasisSectionProps {
  readonly model: ModelState
  readonly elementId: string
  readonly canEdit: boolean
  readonly blockedReason: string
  /** Features advertised by the connected model server; undefined when standalone. */
  readonly serverFeatures?: readonly string[]
  readonly submit: SubmitCommand
}

function BasisBadge({ rows, basis }: { readonly rows: readonly BasisRow[]; readonly basis: ValueBasis }) {
  const registered = rows.some((r) => r.id === basis.maturity)
  const tone = rungTone(rows, basis.maturity)
  const label = rungLabel(rows, basis.maturity)
  const placeholder = isPlaceholderMaturity(basis.maturity)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <Badge variant="outline" className={cn('px-1.5 py-0 text-[11px] font-medium', TONE_CLASSES[tone])} data-testid="value-basis-rung-badge">
        {label}
      </Badge>
      {placeholder && (
        <Badge variant="outline" className="border-warning-300 bg-warning-50 px-1.5 py-0 text-[11px] font-normal text-warning-800" data-testid="value-basis-placeholder-badge">
          Placeholder
        </Badge>
      )}
      {!registered && (
        <Badge variant="outline" className="px-1.5 py-0 text-[11px] font-normal text-muted-foreground">
          Unregistered
        </Badge>
      )}
      {basis.confidence && (
        <Badge variant="secondary" className="px-1.5 py-0 text-[11px] font-normal" data-testid="value-basis-confidence-badge">
          {confidenceLabel(basis.confidence)} confidence
        </Badge>
      )}
    </div>
  )
}

function BasisMetadata({ basis, reading }: { readonly basis: ValueBasis; readonly reading?: BasisReading }) {
  const mappedFrom = reading?.known && reading.from !== 'stored' && reading.from !== 'inferred' ? reading.from : null
  const sourceLine = basis.source
    ? `${sourceKindLabel(basis.source.kind)}${basis.source.ref ? `: ${basis.source.ref}` : ''}`
    : null
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
      {sourceLine && (
        <p className="min-w-0 break-words whitespace-normal" data-testid="value-basis-source">
          {sourceLine}
        </p>
      )}
      {basis.at && (
        <p className="min-w-0 break-words whitespace-normal text-[11px]" title={basis.at} data-testid="value-basis-timestamp">
          Recorded {formatBasisTimestamp(basis.at)}
        </p>
      )}
      {mappedFrom && (
        <p className="min-w-0 break-words whitespace-normal text-[11px] italic" data-testid="value-basis-mapped-from">
          Read from {ladderLabel(mappedFrom)}
        </p>
      )}
    </div>
  )
}

interface BasisEditorFormProps {
  readonly formId: string
  readonly heading: string
  readonly rows: readonly BasisRow[]
  readonly initial: BasisDraft
  readonly askKey: boolean
  readonly suggestedKeys: readonly SuggestedValueKey[]
  readonly existingKeys: ReadonlySet<string>
  readonly disabled: boolean
  readonly onSave: (key: string | undefined, draft: BasisDraft) => void
  readonly onCancel: () => void
}

function BasisEditorForm({
  formId,
  heading,
  rows,
  initial,
  askKey,
  suggestedKeys,
  existingKeys,
  disabled,
  onSave,
  onCancel,
}: BasisEditorFormProps) {
  const [selectedKeyOption, setSelectedKeyOption] = useState<string>(
    suggestedKeys[0]?.key ?? CUSTOM_KEY_OPTION,
  )
  const [customKey, setCustomKey] = useState('')
  const [opened] = useState(initial)
  const [chooseConfidence, setChooseConfidence] = useState(Boolean(initial.otherConfidence))
  const [maturity, setMaturity] = useState(initial.maturity)
  const [sourceKind, setSourceKind] = useState(initial.sourceKind)
  const [sourceRef, setSourceRef] = useState(initial.sourceRef)
  const [confidence, setConfidence] = useState<'' | BasisConfidenceChoice>(initial.confidence)
  const [validationError, setValidationError] = useState<string | null>(null)

  const resolvedKey = askKey
    ? (selectedKeyOption === CUSTOM_KEY_OPTION ? customKey.trim() : selectedKeyOption)
    : undefined

  const selectedSuggestion = askKey && selectedKeyOption !== CUSTOM_KEY_OPTION
    ? suggestedKeys.find((s) => s.key === selectedKeyOption) ?? null
    : null

  const unknownMaturity = rows.every((r) => r.id !== maturity) ? maturity : null
  const unknownSourceKind = sourceKind && !KNOWN_BASIS_SOURCE_KINDS.includes(sourceKind) ? sourceKind : null

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (disabled) return
    if (!askKey && (
      opened.maturity !== initial.maturity || opened.sourceKind !== initial.sourceKind ||
      opened.sourceRef !== initial.sourceRef || opened.confidence !== initial.confidence ||
      opened.otherConfidence !== initial.otherConfidence || opened.at !== initial.at
    )) {
      setValidationError('This basis changed while you were editing. Cancel and reopen it to review the latest source.')
      return
    }
    if (chooseConfidence) {
      setValidationError(`Choose a confidence or Not specified to replace the stored confidence “${opened.otherConfidence}”.`)
      return
    }
    if (sourceKind && sourceRef.trim().length > MAX_BASIS_SOURCE_REF_LENGTH) {
      setValidationError(`Shorten the source reference to ${MAX_BASIS_SOURCE_REF_LENGTH} characters before saving.`)
      return
    }
    if (askKey) {
      const problem = validateBasisKey(resolvedKey ?? '')
      if (problem) {
        setValidationError(problem)
        return
      }
      if (resolvedKey && existingKeys.has(resolvedKey)) {
        setValidationError(`"${resolvedKey}" already has a basis entry. Edit it in the list above.`)
        return
      }
    }
    setValidationError(null)
    onSave(resolvedKey, { maturity, sourceKind, sourceRef, confidence })
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="flex min-w-0 flex-col gap-2.5 rounded-md border border-border bg-muted/40 p-2.5"
      data-testid="value-basis-editor-form"
    >
      <span className="min-w-0 break-words whitespace-normal text-xs font-medium text-foreground">{heading}</span>
      <FieldGroup className="gap-2">
        {askKey && (
          <Field className="gap-1">
            <FieldLabel htmlFor={`${formId}-key`} className="text-xs">Value key</FieldLabel>
            <Select
              value={selectedKeyOption}
              disabled={disabled}
              onValueChange={(value) => {
                setSelectedKeyOption(value)
                setValidationError(null)
              }}
            >
              <SelectTrigger id={`${formId}-key`} size="sm" aria-label="Value key" data-testid="value-basis-key-select">
                <SelectValue placeholder="Choose a value key" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {suggestedKeys.map((item) => (
                    <SelectItem key={item.key} value={item.key}>
                      {item.label}
                    </SelectItem>
                  ))}
                  {suggestedKeys.length > 0 && <SelectSeparator />}
                  <SelectItem value={CUSTOM_KEY_OPTION}>Custom key…</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
            {selectedSuggestion && (
              <FieldDescription className="text-[11px]">
                Currently:{' '}
                {selectedSuggestion.inheritedReading.known
                  ? `${rungLabel(rows, selectedSuggestion.inheritedReading.basis.maturity)} (inherited from whole element)`
                  : BASIS_NOT_RECORDED}
              </FieldDescription>
            )}
            {selectedKeyOption === CUSTOM_KEY_OPTION && (
              <Input
                id={`${formId}-custom-key`}
                value={customKey}
                maxLength={MAX_BASIS_KEY_LENGTH}
                disabled={disabled}
                placeholder="e.g. height, widthMm, architecture.risers"
                aria-label="Custom value key"
                className="h-8 font-mono text-xs"
                data-testid="value-basis-custom-key-input"
                onChange={(e) => {
                  setCustomKey(e.target.value)
                  setValidationError(null)
                }}
              />
            )}
          </Field>
        )}

        <Field className="gap-1">
          <FieldLabel htmlFor={`${formId}-maturity`} className="text-xs">Maturity</FieldLabel>
          <Select value={maturity} disabled={disabled} onValueChange={setMaturity}>
            <SelectTrigger id={`${formId}-maturity`} size="sm" aria-label="Maturity rung" data-testid="value-basis-maturity-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {rows.map((row) => (
                  <SelectItem key={row.id} value={row.id}>
                    {row.label}
                  </SelectItem>
                ))}
                {unknownMaturity && (
                  <SelectItem value={unknownMaturity}>
                    {unknownMaturity} (unregistered)
                  </SelectItem>
                )}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>

        <Field className="gap-1">
          <FieldLabel htmlFor={`${formId}-source-kind`} className="text-xs">Source</FieldLabel>
          <Select
            value={sourceKind || NONE_OPTION}
            disabled={disabled}
            onValueChange={(value) => {
              const next = value === NONE_OPTION ? '' : value
              setSourceKind(next)
              if (!next) setSourceRef('')
            }}
          >
            <SelectTrigger id={`${formId}-source-kind`} size="sm" aria-label="Source kind" data-testid="value-basis-source-kind-select">
              <SelectValue placeholder="Not specified" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={NONE_OPTION}>Not specified</SelectItem>
                <SelectSeparator />
                {KNOWN_BASIS_SOURCE_KINDS.map((kind) => (
                  <SelectItem key={kind} value={kind}>
                    {sourceKindLabel(kind)}
                  </SelectItem>
                ))}
                {unknownSourceKind && (
                  <SelectItem value={unknownSourceKind}>
                    {sourceKindLabel(unknownSourceKind)}
                  </SelectItem>
                )}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>

        {sourceKind && (
          <Field className="gap-1">
            <FieldLabel htmlFor={`${formId}-source-ref`} className="text-xs">Reference</FieldLabel>
            <Input
              id={`${formId}-source-ref`}
              value={sourceRef}
              maxLength={MAX_BASIS_SOURCE_REF_LENGTH}
              disabled={disabled}
              placeholder="e.g. Site visit, 4 Nov 2026"
              aria-label="Source reference"
              className="h-8 text-xs"
              data-testid="value-basis-source-ref-input"
              onChange={(e) => setSourceRef(e.target.value)}
            />
          </Field>
        )}

        <Field className="gap-1">
          <FieldLabel htmlFor={`${formId}-confidence`} className="text-xs">Confidence</FieldLabel>
          <Select
            value={chooseConfidence ? '__stored_confidence__' : confidence || NONE_OPTION}
            disabled={disabled}
            onValueChange={(value) => {
              setChooseConfidence(false)
              setConfidence(value === NONE_OPTION ? '' : (value as BasisConfidenceChoice))
            }}
          >
            <SelectTrigger id={`${formId}-confidence`} size="sm" aria-label="Confidence" data-testid="value-basis-confidence-select">
              <SelectValue placeholder="Not specified" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={NONE_OPTION}>Not specified</SelectItem>
                <SelectSeparator />
                {chooseConfidence && (
                  <SelectItem value="__stored_confidence__" disabled>{opened.otherConfidence}</SelectItem>
                )}
                {KNOWN_BASIS_CONFIDENCES.map((level) => (
                  <SelectItem key={level} value={level}>
                    {confidenceLabel(level)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </FieldGroup>

      {validationError && (
        <p className="min-w-0 break-words whitespace-normal text-xs text-danger-600" role="alert" data-testid="value-basis-validation-error">
          {validationError}
        </p>
      )}

      <div className="flex items-center justify-end gap-1.5 pt-0.5">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} data-testid="value-basis-cancel">
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={disabled} data-testid="value-basis-save">
          Save
        </Button>
      </div>
    </form>
  )
}

/**
 * Inspector › Value basis (#2315): shows and edits where an element's values came from
 * (`provenance.basis` for the whole element and `valueBasis[key]` for individual values).
 * Every write dispatches the kernel's `set_element_basis` command (one atomic undo step)
 * without touching sibling basis entries or element geometry.
 */
export function ValueBasisSection({
  model,
  elementId,
  canEdit,
  blockedReason,
  serverFeatures,
  submit,
}: ValueBasisSectionProps) {
  const [editing, setEditing] = useState<EditTarget | null>(null)
  const [error, setError] = useState<string | null>(null)

  const el = model.elements[elementId]
  const eligible = useMemo(() => isBasisEligible(model, el), [model, el])
  const snapshot = useMemo(() => (el && eligible ? readElementBasisSnapshot(model, el) : null), [model, el, eligible])

  if (!el || !eligible || !snapshot) return null

  const editBlocked = basisEditBlockedReason(model, el, canEdit, blockedReason, serverFeatures)
  const disabled = editBlocked !== null
  const existingKeys = new Set(snapshot.entries.map((entry) => entry.key))
  const atEntryCap = snapshot.entries.length >= MAX_VALUE_BASIS_ENTRIES
  const recordedCount = (snapshot.storedRecordBasis ? 1 : 0) + snapshot.entries.length

  const saveBasis = (key: string | undefined, draft: BasisDraft) => {
    const { command, undoLabel } = buildSetBasisCommand(el.id, key, draft, snapshot.rows)
    const refusal = submit(command, undoLabel)
    if (refusal) {
      setError(refusal)
      return
    }
    setError(null)
    setEditing(null)
  }

  const clearBasis = (key: string | undefined) => {
    const { command, undoLabel } = buildClearBasisCommand(el.id, key)
    const refusal = submit(command, undoLabel)
    if (refusal) {
      setError(refusal)
      return
    }
    setError(null)
    if (
      (key === undefined && editing?.kind === 'record') ||
      (key !== undefined && editing?.kind === 'value' && editing.key === key)
    ) {
      setEditing(null)
    }
  }

  return (
    <section className="flex min-w-0 flex-col gap-2.5" data-testid="inspector-value-basis" aria-label="Value basis">
      <Separator />
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <h4 className="min-w-0 truncate text-xs font-medium text-foreground">Value basis</h4>
          {recordedCount > 0 && (
            <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-medium tabular-nums">
              {recordedCount}
            </Badge>
          )}
        </div>
        {editing?.kind !== 'new-value' && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 shrink-0 gap-1 px-2 text-xs"
            disabled={disabled || atEntryCap}
            title={editBlocked ?? (atEntryCap ? `At most ${MAX_VALUE_BASIS_ENTRIES} value bases per element` : 'Record basis for a value')}
            onClick={() => {
              setError(null)
              setEditing({ kind: 'new-value' })
            }}
            data-testid="value-basis-add-value"
          >
            <Plus className="h-3 w-3" />
            Add value
          </Button>
        )}
      </div>

      {/* Whole-element (record-level) basis */}
      <div className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-card/50 p-2" data-testid="value-basis-record">
        <div className="flex min-w-0 items-center justify-between gap-1.5">
          <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">Whole element</span>
          <div className="flex shrink-0 items-center gap-1">
            {editing?.kind !== 'record' && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-1.5 text-xs"
                disabled={disabled}
                title={editBlocked ?? (snapshot.storedRecordBasis ? 'Edit whole-element basis' : 'Set whole-element basis')}
                aria-label={snapshot.storedRecordBasis ? 'Edit whole-element basis' : 'Set whole-element basis'}
                onClick={() => {
                  setError(null)
                  setEditing({ kind: 'record' })
                }}
                data-testid="value-basis-record-edit"
              >
                <Pencil className="mr-1 h-3 w-3" />
                {snapshot.storedRecordBasis ? 'Edit' : 'Set'}
              </Button>
            )}
            {snapshot.storedRecordBasis && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-1.5 text-xs text-danger-600 hover:text-danger-700"
                disabled={disabled}
                title={editBlocked ?? 'Clear whole-element basis'}
                aria-label="Clear whole-element basis"
                onClick={() => clearBasis(undefined)}
                data-testid="value-basis-record-clear"
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            )}
          </div>
        </div>

        {editing?.kind === 'record' ? (
          <BasisEditorForm
            key={`record:${el.id}`}
            formId={`basis-record-${el.id}`}
            heading="Whole-element basis"
            rows={snapshot.rows}
            initial={draftFromBasis(snapshot.recordReading.known ? snapshot.recordReading.basis : null, snapshot.rows)}
            askKey={false}
            suggestedKeys={[]}
            existingKeys={existingKeys}
            disabled={disabled}
            onSave={(_, draft) => saveBasis(undefined, draft)}
            onCancel={() => {
              setError(null)
              setEditing(null)
            }}
          />
        ) : snapshot.recordReading.known ? (
          <div className="flex min-w-0 flex-col gap-1">
            <BasisBadge rows={snapshot.rows} basis={snapshot.recordReading.basis} />
            <BasisMetadata basis={snapshot.recordReading.basis} reading={snapshot.recordReading} />
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <Badge variant="outline" className="px-1.5 py-0 text-[11px] font-normal text-muted-foreground" data-testid="value-basis-record-empty">
              Not recorded
            </Badge>
          </div>
        )}
      </div>

      {/* Per-value basis entries */}
      <div className="flex min-w-0 flex-col gap-1.5" data-testid="value-basis-list">
        {snapshot.entries.map((entry) => {
          const isEditingThis = editing?.kind === 'value' && editing.key === entry.key
          return (
            <div
              key={entry.key}
              className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-card/50 p-2"
              data-testid={`value-basis-entry-${entry.key}`}
            >
              <div className="flex min-w-0 items-start justify-between gap-1.5">
                <div className="flex min-w-0 flex-col">
                  <span className="min-w-0 break-all font-mono text-xs font-medium text-foreground">{entry.key}</span>
                  {entry.valuePreview && (
                    <span className="min-w-0 break-words text-[11px] text-muted-foreground">{entry.valuePreview}</span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  {!isEditingThis && (
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className="h-6 w-6"
                      disabled={disabled}
                      title={editBlocked ?? `Edit basis for ${entry.key}`}
                      aria-label={`Edit basis for ${entry.key}`}
                      onClick={() => {
                        setError(null)
                        setEditing({ kind: 'value', key: entry.key })
                      }}
                      data-testid={`value-basis-edit-${entry.key}`}
                    >
                      <Pencil className="h-3 w-3" />
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="h-6 w-6 text-danger-600 hover:text-danger-700"
                    disabled={disabled}
                    title={editBlocked ?? `Clear basis for ${entry.key}`}
                    aria-label={`Clear basis for ${entry.key}`}
                    onClick={() => clearBasis(entry.key)}
                    data-testid={`value-basis-clear-${entry.key}`}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              </div>

              {isEditingThis ? (
                <BasisEditorForm
                  key={`value:${el.id}:${entry.key}`}
                  formId={`basis-val-${el.id}-${entry.key}`}
                  heading={`Edit basis for ${entry.key}`}
                  rows={snapshot.rows}
                  initial={draftFromBasis(entry.basis, snapshot.rows)}
                  askKey={false}
                  suggestedKeys={[]}
                  existingKeys={existingKeys}
                  disabled={disabled}
                  onSave={(_, draft) => saveBasis(entry.key, draft)}
                  onCancel={() => {
                    setError(null)
                    setEditing(null)
                  }}
                />
              ) : (
                <div className="flex min-w-0 flex-col gap-1">
                  <BasisBadge rows={snapshot.rows} basis={entry.basis} />
                  <BasisMetadata basis={entry.basis} />
                  {entry.weakerRecordBasis && (
                    <p
                      className="min-w-0 break-words whitespace-normal text-[11px] text-warning-700"
                      data-testid={`value-basis-weaker-record-${entry.key}`}
                    >
                      Whole element is {entry.weakerRecordBasis.words}
                      {entry.weakerRecordBasis.basis && isPlaceholderMaturity(entry.weakerRecordBasis.basis.maturity) ? ' (placeholder)' : ''}
                      {' — results using '}
                      <span className="font-mono">{entry.key}</span>
                      {' inherit that dependency.'}
                    </p>
                  )}
                </div>
              )}
            </div>
          )
        })}

        {snapshot.entries.length === 0 && editing?.kind !== 'new-value' && (
          <p className="min-w-0 break-words whitespace-normal text-xs text-muted-foreground" data-testid="value-basis-empty-values">
            {snapshot.recordReading.known
              ? `All values inherit the whole-element basis (${rungLabel(snapshot.rows, snapshot.recordReading.basis.maturity)}).`
              : 'No per-value bases recorded yet.'}
          </p>
        )}

        {editing?.kind === 'new-value' && (
          <BasisEditorForm
            key={`new:${el.id}:${snapshot.entries.length}`}
            formId={`basis-new-${el.id}`}
            heading="Add per-value basis"
            rows={snapshot.rows}
            initial={draftFromBasis(null, snapshot.rows)}
            askKey
            suggestedKeys={snapshot.suggestedKeys}
            existingKeys={existingKeys}
            disabled={disabled}
            onSave={(key, draft) => saveBasis(key, draft)}
            onCancel={() => {
              setError(null)
              setEditing(null)
            }}
          />
        )}
      </div>

      {editBlocked && (
        <p className="min-w-0 break-words whitespace-normal text-xs text-muted-foreground" data-testid="value-basis-blocked">
          {editBlocked}
        </p>
      )}

      {error && (
        <Alert variant="destructive" data-testid="value-basis-error">
          <AlertDescription className="min-w-0 break-words whitespace-normal text-xs">{error}</AlertDescription>
        </Alert>
      )}
    </section>
  )
}
