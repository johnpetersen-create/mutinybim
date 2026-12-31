import {
  BASIS_NOT_RECORDED,
  BASIS_PLACEHOLDER,
  KNOWN_BASIS_CONFIDENCES,
  KNOWN_BASIS_SOURCE_KINDS,
  VALUES_BASIS_FEATURE,
  basisInputsOf,
  basisTable,
  readBasis,
  readStoredBasis,
  readValueBasis,
  storedValueBasis,
  type BasisInput,
  type BasisReading,
  type BasisRow,
  type ValueBasis,
} from '@permitzip/bim-kernel/basis'
import { isClassifiedElement, isCoreElement, lockedRefusal } from '@permitzip/bim-kernel/elements'
import { withModelStatePacks } from '@permitzip/bim-kernel/packs'
import {
  elementKindTable,
  organizationLockWords,
  organizationLocksForWrite,
  storedField,
  type BimElement,
  type Command,
  type ModelState,
} from '@permitzip/bim-kernel'

/** Matches kernel `set_element_basis` value-key validation (`packages/bim-kernel/src/elements/commands.ts`). */
export const BASIS_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*(?:[.:][a-zA-Z0-9_]+)*$/
export const MAX_BASIS_KEY_LENGTH = 128
export const MAX_BASIS_SOURCE_REF_LENGTH = 500
export const MAX_VALUE_BASIS_ENTRIES = 256

export type BasisTone = 'warning' | 'info' | 'success' | 'neutral'
export type BasisConfidenceChoice = 'high' | 'medium' | 'low'

export interface BasisDraft {
  readonly maturity: string
  readonly sourceKind: string
  readonly sourceRef: string
  readonly confidence: '' | BasisConfidenceChoice
  readonly otherConfidence?: string
  readonly at?: string
}

export interface StoredValueBasisItem {
  readonly key: string
  readonly basis: ValueBasis
  readonly valuePreview: string | null
  /** Present when the whole element carries a weaker or placeholder basis than this value (`basisInputsOf`). */
  readonly weakerRecordBasis: BasisInput | null
}

export interface SuggestedValueKey {
  readonly key: string
  readonly label: string
  readonly valuePreview: string | null
  readonly inheritedReading: BasisReading
}

export interface ElementBasisSnapshot {
  readonly rows: readonly BasisRow[]
  readonly recordReading: BasisReading
  readonly storedRecordBasis: ValueBasis | null
  readonly entries: readonly StoredValueBasisItem[]
  readonly suggestedKeys: readonly SuggestedValueKey[]
}

const SOURCE_KIND_LABELS: Readonly<Record<string, string>> = {
  person: 'Person',
  agent: 'Agent',
  calc: 'Calculation',
  vendor_doc: 'Vendor doc',
  survey: 'Survey',
  lidar: 'LiDAR',
  old_drawings: 'Old drawings',
  import: 'Import',
}

const CONFIDENCE_LABELS: Readonly<Record<string, string>> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
}

const LADDER_LABELS: Readonly<Record<string, string>> = {
  load_stage: 'load stage',
  cost_basis: 'cost basis',
  product_layer: 'product layer',
  determination_confidence: 'determination confidence',
  rule_verification: 'rule verification',
}

const INTERNAL_FIELDS: ReadonlySet<string> = new Set([
  'id',
  'kind',
  'version',
  'authoredRev',
  'schemaVersion',
  'provenance',
  'valueBasis',
  'values',
  'locked',
  'deleted',
  'groupId',
  'phaseCreated',
  'phaseDemolished',
  'classId',
  'classSource',
  'typeId',
  'levelId',
  'topLevelId',
  'hostId',
  'arrivalSlabId',
  'departureSlabId',
  'systemId',
  'placement',
  'cuts',
  'endAttachments',
  'savedOperations',
  'straightSlider',
  'connectorDispositions',
  'intakes',
  'start',
  'end',
  'outline',
  'position',
  'path',
  'holes',
  'points',
  'from',
  'to',
  'positionId',
  'category',
  'discipline',
  'domain',
])

const LENGTH_MM_KEYS: ReadonlySet<string> = new Set([
  'height',
  'thickness',
  'width',
  'widthMm',
  'heightMm',
  'offset',
  'offsetMm',
  'elevationMm',
  'treadMm',
  'riserMm',
  'length',
  'lengthMm',
  'depthMm',
  'sillMm',
  'curbMm',
])

export function isBasisEligible(model: ModelState, el: BimElement | undefined): boolean {
  if (!el || ('deleted' in el && el.deleted)) return false
  return withModelStatePacks(model, () => {
    if (isCoreElement(el) || isClassifiedElement(el)) return true
    return el.kind.includes('.') && elementKindTable().row(el.kind) !== undefined
  })
}

export function basisEditBlockedReason(
  model: ModelState,
  el: BimElement,
  canEdit: boolean,
  blockedReason: string,
  serverFeatures?: readonly string[],
): string | null {
  if (!canEdit) return blockedReason
  if (serverFeatures !== undefined && !serverFeatures.includes(VALUES_BASIS_FEATURE)) {
    return "Value basis can't be saved yet: the model server this model is open on is an older version."
  }
  const elementLock = lockedRefusal(el)
  if (elementLock) return elementLock
  const orgLocks = withModelStatePacks(model, () => organizationLocksForWrite(model.elements, [el.id]))
  if (orgLocks[0]) return organizationLockWords(orgLocks[0])
  return null
}

export function sourceKindLabel(kind: string): string {
  return SOURCE_KIND_LABELS[kind] ?? kind.replace(/_/g, ' ')
}

export function confidenceLabel(confidence: string): string {
  return CONFIDENCE_LABELS[confidence] ?? confidence
}

export function ladderLabel(ladder: string): string {
  return LADDER_LABELS[ladder] ?? ladder.replace(/_/g, ' ')
}

export function rungLabel(rows: readonly BasisRow[], maturity: string): string {
  return rows.find((r) => r.id === maturity)?.label ?? maturity
}

export function rungTone(rows: readonly BasisRow[], maturity: string): BasisTone {
  const row = rows.find((r) => r.id === maturity)
  if (!row) return 'neutral'
  if (maturity === BASIS_PLACEHOLDER || row.order <= 20) return 'warning'
  if (row.order <= 50) return 'info'
  return 'success'
}

export function isPlaceholderMaturity(maturity: string): boolean {
  return maturity === BASIS_PLACEHOLDER
}

export function formatBasisTimestamp(at: string): string {
  const parsed = Date.parse(at)
  if (Number.isNaN(parsed)) return at
  try {
    return new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(parsed))
  } catch {
    return at
  }
}

export function storedRecordBasisOf(el: BimElement): ValueBasis | null {
  const prov = storedField(el, 'provenance')
  if (typeof prov !== 'object' || prov === null) return null
  const raw = storedField(prov, 'basis')
  return raw === undefined ? null : readStoredBasis(raw)
}

export function formatStoredValuePreview(el: BimElement, key: string): string | null {
  let raw: unknown
  if (Object.hasOwn(el, key)) {
    raw = storedField(el, key)
  } else {
    const values = storedField(el, 'values')
    if (typeof values === 'object' && values !== null && Object.hasOwn(values, key)) {
      raw = storedField(values, key)
    }
  }
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null
    const rounded = Number.isInteger(raw) ? String(raw) : String(Math.round(raw * 100) / 100)
    return LENGTH_MM_KEYS.has(key) ? `${rounded} mm` : rounded
  }
  if (typeof raw === 'boolean') return raw ? 'Yes' : 'No'
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    return trimmed.length > 28 ? `${trimmed.slice(0, 27)}…` : trimmed
  }
  return null
}

function suggestKeysForElement(el: BimElement, existing: ReadonlySet<string>, setOptions: { readonly read: (key: string) => BasisReading }): SuggestedValueKey[] {
  const keys: string[] = []
  const seen = new Set<string>(existing)
  const add = (key: string) => {
    if (seen.has(key)) return
    if (key.length > MAX_BASIS_KEY_LENGTH || !BASIS_KEY_PATTERN.test(key)) return
    seen.add(key)
    keys.push(key)
  }

  // Native scalar fields stored directly on the record (e.g. height, thickness, widthMm, risers).
  for (const [key, value] of Object.entries(el)) {
    if (INTERNAL_FIELDS.has(key)) continue
    if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
      add(key)
    }
  }

  // Parameter keys stored in el.values (e.g. architecture.risers, fire_resistance).
  const values = storedField(el, 'values')
  if (typeof values === 'object' && values !== null && !Array.isArray(values)) {
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined && value !== null) add(key)
    }
  }

  keys.sort((a, b) => a.localeCompare(b))
  return keys.map((key) => {
    const valuePreview = formatStoredValuePreview(el, key)
    return {
      key,
      label: valuePreview ? `${key} (${valuePreview})` : key,
      valuePreview,
      inheritedReading: setOptions.read(key),
    }
  })
}

export function readElementBasisSnapshot(model: ModelState, el: BimElement): ElementBasisSnapshot {
  return withModelStatePacks(model, () => {
    const rows = basisTable().rows
    const recordReading = readBasis(el)
    const storedRecordBasis = storedRecordBasisOf(el)
    const rawMap = storedField(el, 'valueBasis')
    const storedPairs: { readonly key: string; readonly basis: ValueBasis }[] = []
    if (typeof rawMap === 'object' && rawMap !== null && !Array.isArray(rawMap)) {
      for (const key of Object.keys(rawMap)) {
        const basis = storedValueBasis(el, key)
        if (basis) storedPairs.push({ key, basis })
      }
    }
    storedPairs.sort((a, b) => a.key.localeCompare(b.key))
    const entries: StoredValueBasisItem[] = storedPairs.map(({ key, basis }) => {
      const inputs = basisInputsOf(el, key)
      const weakerRecordBasis = inputs.find((input) => input.from === 'record') ?? null
      return {
        key,
        basis,
        valuePreview: formatStoredValuePreview(el, key),
        weakerRecordBasis,
      }
    })
    const existingKeys = new Set(storedPairs.map((pair) => pair.key))
    const suggestedKeys = suggestKeysForElement(el, existingKeys, {
      read: (key) => readValueBasis(el, key),
    })
    return {
      rows,
      recordReading,
      storedRecordBasis,
      entries,
      suggestedKeys,
    }
  })
}

export function validateBasisKey(key: string): string | null {
  const trimmed = key.trim()
  if (!trimmed) return 'Enter a value key (for example: height, widthMm, or architecture.risers).'
  if (trimmed.length > MAX_BASIS_KEY_LENGTH) return `Key must be at most ${MAX_BASIS_KEY_LENGTH} characters.`
  if (!BASIS_KEY_PATTERN.test(trimmed)) return 'Use letters, digits, underscores, dots, or colons (starting with a letter).'
  return null
}

export function draftFromBasis(basis: ValueBasis | null, rows: readonly BasisRow[]): BasisDraft {
  const defaultMaturity = rows[0]?.id ?? 'assumed'
  const confidence = basis?.confidence && KNOWN_BASIS_CONFIDENCES.includes(basis.confidence)
    ? (basis.confidence as BasisConfidenceChoice)
    : ''
  return {
    maturity: basis?.maturity ?? defaultMaturity,
    sourceKind: basis?.source?.kind ?? '',
    sourceRef: basis?.source?.ref ?? '',
    confidence,
    ...(basis?.confidence && !confidence ? { otherConfidence: basis.confidence } : {}),
    ...(basis?.at ? { at: basis.at } : {}),
  }
}

export function buildSetBasisCommand(
  elementId: string,
  key: string | undefined,
  draft: BasisDraft,
  rows: readonly BasisRow[],
  nowIso: string = new Date().toISOString(),
): { readonly command: Command; readonly undoLabel: string } {
  const trimmedRef = draft.sourceRef.trim()
  const source = draft.sourceKind
    ? {
        kind: draft.sourceKind,
        ...(trimmedRef ? { ref: trimmedRef.slice(0, MAX_BASIS_SOURCE_REF_LENGTH) } : {}),
      }
    : undefined
  const basis = {
    maturity: draft.maturity,
    ...(source ? { source } : {}),
    ...(draft.confidence ? { confidence: draft.confidence } : {}),
    at: nowIso,
  }
  const command: Command = {
    type: 'set_element_basis',
    elementId,
    ...(key !== undefined ? { key } : {}),
    basis,
  }
  const label = rungLabel(rows, draft.maturity).toLowerCase()
  const undoLabel = key !== undefined
    ? `record ${key} basis as ${label}`
    : `record element basis as ${label}`
  return { command, undoLabel }
}

export function buildClearBasisCommand(
  elementId: string,
  key: string | undefined,
): { readonly command: Command; readonly undoLabel: string } {
  const command: Command = {
    type: 'set_element_basis',
    elementId,
    ...(key !== undefined ? { key } : {}),
    basis: null,
  }
  const undoLabel = key !== undefined ? `clear ${key} basis` : 'clear element basis'
  return { command, undoLabel }
}

export {
  BASIS_NOT_RECORDED,
  BASIS_PLACEHOLDER,
  KNOWN_BASIS_CONFIDENCES,
  KNOWN_BASIS_SOURCE_KINDS,
}
