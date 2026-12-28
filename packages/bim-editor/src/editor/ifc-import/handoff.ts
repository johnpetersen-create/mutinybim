import { canonicalJson, IMPORT_OBJECT_EVIDENCE_PER_OUTCOME, isBranchId, sha256HexOf } from '@permitzip/bim-kernel'
import type { ImportReportView } from '../../contracts/building-model/ifc-import/contract'

export const HANDOFF_LABELS = {
  native: 'Editable native',
  native_with_differences: 'Editable with reported differences',
  reference_only: 'Reference only',
  source_unreadable: 'Source unreadable',
} as const

type Outcome = keyof typeof HANDOFF_LABELS
type Counts = Record<Outcome, number>
type Row = NonNullable<ImportReportView['objectEvidence']>['rows'][number]
const blank = (): Counts => ({ native: 0, native_with_differences: 0, reference_only: 0, source_unreadable: 0 })
const difference = (value: string) => value === 'changed' || value === 'not-carried'

function fromExisting(row: Row): Outcome {
  if (row.outcome === 'linked') return 'reference_only'
  if (row.outcome === 'unreadable') return 'source_unreadable'
  return row.fieldChecks?.some((check) => difference(check.outcome)) || row.openingGeometryChecks?.some((check) => difference(check.outcome))
    || row.objectChecks?.some((check) => difference(check.outcome))
    ? 'native_with_differences' : 'native'
}

/** Presentation of the already landed object sample. Never infer a decision, system conversion or geometry fidelity. */
export function ifcHandoffReceipt(report: ImportReportView, branchId: string) {
  const evidence = report.objectEvidence
  const sourceVersionId = report.source.id
  if (!isBranchId(branchId) || !/^[A-Za-z0-9._:-]{1,160}$/.test(sourceVersionId) || !evidence ||
    !Number.isSafeInteger(evidence.total) || evidence.total < evidence.rows.length ||
    evidence.rows.length > 3 * IMPORT_OBJECT_EVIDENCE_PER_OUTCOME) return null

  const counts = blank()
  const classes = new Map<string, Counts>()
  for (const row of evidence.rows) {
    const kind = fromExisting(row)
    const sourceClass = /^Ifc[A-Za-z0-9]{1,100}$/i.test(row.entity) ? row.entity : 'Unlisted source class'
    const record = classes.get(sourceClass) ?? blank()
    record[kind]++
    classes.set(sourceClass, record)
    counts[kind]++
  }
  const contents = {
    format: 'mutiny.ifc-proposal-handoff.v1', coverage: 'bounded_landing_evidence', sourceVersionId, branchId,
    totalSourceObjects: evidence.total, reportedObjects: evidence.rows.length, unlistedObjects: evidence.total - evidence.rows.length,
    counts, classes: [...classes.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([sourceClass, counts]) => ({ sourceClass, ...counts })),
  } as const
  return { ...contents, digest: `sha256:${sha256HexOf(canonicalJson(contents))}` }
}
