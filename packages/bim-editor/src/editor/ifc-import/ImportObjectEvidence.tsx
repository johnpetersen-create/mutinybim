'use client'

import { useId, useState } from 'react'
import { Button, Field, Input, Label, NativeSelect } from '@permitzip/bim-ui'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '../../ui/table'
import type { ImportObjectEvidenceView, PlacementRepairField, PlacementRepairPreviewView } from '../../contracts/building-model/ifc-import/contract'
import { proposalObjectFocus, type ProposalObjectFocus } from './proposal-object-focus'

const PAGE_SIZE = 8
const OUTCOME = { converted: 'Converted', linked: 'Still linked', unreadable: 'Unreadable' } as const
type EvidenceRow = ImportObjectEvidenceView['rows'][number]
type ConvertedRow = Extract<EvidenceRow, { outcome: 'converted' }>
type FieldCheck = NonNullable<ConvertedRow['fieldChecks'] | ConvertedRow['openingGeometryChecks'] | ConvertedRow['objectChecks']>[number]
const FIELD_OUTCOME = { preserved: 'Preserved', changed: 'Changed', unread: 'Unread', 'not-carried': 'Not carried' } as const
const OUTCOME_TONE: Readonly<Record<FieldCheck['outcome'], string>> = {
  preserved: 'border-(--mutiny-selection) bg-(--mutiny-accent-subtle) text-(--mutiny-text)',
  changed: 'border-(--mutiny-warning) bg-(--mutiny-subtle) text-(--mutiny-warning)',
  unread: 'border-(--mutiny-border) bg-(--mutiny-subtle) text-(--mutiny-muted)',
  'not-carried': 'border-(--mutiny-border) bg-(--mutiny-subtle) text-(--mutiny-muted)',
}
const formatNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6, useGrouping: false })

function formatMm(value: number): string {
  return `${formatNumber.format(value)} mm`
}

function fieldValue(value: FieldCheck['sourceValue'], whenMissing: string): string {
  if (value === null) return whenMissing
  if (value.kind === 'boolean') return value.value ? 'Yes' : 'No'
  if (value.kind === 'global-id' || value.kind === 'ifc-entity' || value.kind === 'storey-name') return value.value
  if (value.kind === 'angle') return `${formatNumber.format(value.value)}°`
  return `${formatNumber.format(value.value)} ${value.unit}`
}

/** Optional reviewed placement repair handler (wall base or slab top) wired by hosts that support proposal edits. */
export interface ImportPlacementRepairPort {
  readonly preview: (target: {
    readonly branchId: string
    readonly modelId: string
    readonly revision: number
    readonly elementId: string
    readonly field: PlacementRepairField
  }) => Promise<PlacementRepairPreviewView>
  readonly apply: (preview: Extract<PlacementRepairPreviewView, { readonly status: 'proposed' }>) => Promise<
    | { readonly ok: true; readonly revision: number }
    | { readonly ok: false; readonly reason: string }
  >
}

function repairFieldForRow(row: ConvertedRow): PlacementRepairField | null {
  const entity = row.entity.toLowerCase()
  if (entity === 'ifcwall' || entity === 'ifcwallstandardcase' || entity === 'ifcwallelementedcase') return 'wall_base'
  if (entity === 'ifcslab' || entity === 'ifcslabstandardcase' || entity === 'ifcslabelementedcase') return 'slab_top'
  return null
}

function FieldChecks({ fields }: { readonly fields: readonly FieldCheck[] | undefined }) {
  if (!fields?.length) return <p className="text-xs text-(--mutiny-muted)">Field fidelity wasn&apos;t checked for this object.</p>
  return (
    <div className="flex flex-col gap-1">
      <p className="font-medium text-(--mutiny-text)">Fields checked at import</p>
      <p className="text-xs text-(--mutiny-muted)">Only the fields listed here were checked. Conversion alone doesn&apos;t check geometry, relationships or other fields.</p>
      <Table className="w-full table-fixed text-left text-xs" aria-label="Fields checked at import">
        <TableCaption className="sr-only">Fields checked at import</TableCaption>
        <TableHeader>
          <TableRow className="border-(--mutiny-border)">
            <TableHead scope="col" className="h-auto w-2/5 px-1 py-1 text-(--mutiny-muted)">Field</TableHead>
            <TableHead scope="col" className="h-auto px-1 py-1 text-(--mutiny-muted)">IFC</TableHead>
            <TableHead scope="col" className="h-auto px-1 py-1 text-(--mutiny-muted)">Branch</TableHead>
            <TableHead scope="col" className="h-auto px-1 py-1 text-(--mutiny-muted)">Result</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {fields.map((field, i) => (
            <TableRow key={i} className="border-(--mutiny-border) align-top">
              <TableHead scope="row" className="h-auto whitespace-normal py-1.5 pl-0 pr-1 font-medium text-(--mutiny-text)">
                {field.label}
                <span className="block break-words font-normal text-(--mutiny-muted)">{field.sourceField}</span>
              </TableHead>
              <TableCell className="whitespace-normal break-all py-1.5 pl-0 pr-1 text-(--mutiny-text)">{fieldValue(field.sourceValue, 'Not read')}</TableCell>
              <TableCell className="whitespace-normal break-all py-1.5 pl-0 pr-1 text-(--mutiny-text)">{fieldValue(field.branchValue, 'Not stored')}</TableCell>
              <TableCell className="whitespace-normal py-1.5 pl-0">
                <span className={`inline-block rounded-(--mutiny-radius) border px-1.5 py-0.5 text-[11px] font-medium leading-tight ${OUTCOME_TONE[field.outcome]}`}>
                  {FIELD_OUTCOME[field.outcome]}
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

type RepairState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'previewing' }
  | { readonly kind: 'previewed'; readonly preview: PlacementRepairPreviewView }
  | { readonly kind: 'applying'; readonly preview: Extract<PlacementRepairPreviewView, { readonly status: 'proposed' }> }
  | { readonly kind: 'applied'; readonly summary: string; readonly revision: number }
  | { readonly kind: 'error'; readonly message: string }

/** Source ids and outcomes of a finished proposal, distinct from the by-kind report above it. */
export function ImportObjectEvidence({ evidence, focus, repair }: {
  readonly evidence: ImportObjectEvidenceView
  readonly focus?: { readonly branchId: string; readonly sourceVersion: string; readonly inspect: (target: ProposalObjectFocus) => void }
  readonly repair?: ImportPlacementRepairPort
}) {
  const controlId = useId()
  const searchId = useId()
  const outcomeId = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [outcome, setOutcome] = useState('all')
  const [page, setPage] = useState(0)
  const [picked, setSelected] = useState<EvidenceRow | null>(null)
  const [repairFor, setRepairFor] = useState<{ readonly row: EvidenceRow; readonly state: RepairState } | null>(null)
  const selected = picked && evidence.rows.includes(picked) ? picked : null
  const repairState: RepairState = selected && repairFor?.row === selected ? repairFor.state : { kind: 'idle' }
  const search = query.trim()
  const ambiguous = selected?.outcome === 'converted' &&
    (selected.ambiguousSource === true || evidence.rows.filter((row) => row.sourceId === selected.sourceId).length > 1)
  const target = focus && evidence.landing && selected?.outcome === 'converted' && !ambiguous
    ? proposalObjectFocus(evidence.landing, focus.branchId, selected.elementId, selected.sourceId, focus.sourceVersion) : null
  const repairField = repair && target && selected?.outcome === 'converted' ? repairFieldForRow(selected) : null
  const matches = open ? evidence.rows.flatMap((row, index) =>
    (outcome === 'all' || row.outcome === outcome) && row.sourceId.includes(search) ? [{ row, index }] : [],
  ) : []
  const lastPage = Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1)
  const currentPage = Math.min(page, lastPage)

  async function runPreview(row: ConvertedRow, field: PlacementRepairField) {
    if (!repair || !target) return
    setRepairFor({ row, state: { kind: 'previewing' } })
    try {
      const preview = await repair.preview({
        branchId: target.branchId,
        modelId: target.modelId,
        revision: target.revision,
        elementId: row.elementId,
        field,
      })
      setRepairFor({ row, state: { kind: 'previewed', preview } })
    } catch (err: unknown) {
      setRepairFor({ row, state: { kind: 'error', message: err instanceof Error ? err.message : 'Could not preview placement repair.' } })
    }
  }

  async function runApply(row: ConvertedRow, preview: Extract<PlacementRepairPreviewView, { readonly status: 'proposed' }>) {
    if (!repair) return
    setRepairFor({ row, state: { kind: 'applying', preview } })
    try {
      const result = await repair.apply(preview)
      if (result.ok) {
        setRepairFor({ row, state: { kind: 'applied', summary: preview.summary, revision: result.revision } })
      } else {
        setRepairFor({ row, state: { kind: 'error', message: result.reason } })
      }
    } catch (err: unknown) {
      setRepairFor({ row, state: { kind: 'error', message: err instanceof Error ? err.message : 'Could not apply placement repair.' } })
    }
  }

  if (evidence.total === 0) return null
  return (
    <div className="flex flex-col items-start gap-2">
      <Button type="button" variant="outline" aria-expanded={open} aria-controls={controlId} onClick={() => setOpen(!open)}>
        Inspect IFC objects
      </Button>
      {open && (
        <div id={controlId} className="flex w-full min-w-0 flex-col gap-2 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-panel) p-2 text-sm text-(--mutiny-text)">
          <p className="text-xs text-(--mutiny-muted)">
            {evidence.rows.length < evidence.total
              ? `Showing ${evidence.rows.length.toLocaleString()} of ${evidence.total.toLocaleString()} source objects. Search only covers the objects in this report.`
              : `${evidence.total.toLocaleString()} source ${evidence.total === 1 ? 'object' : 'objects'}.`}
          </p>
          <Field>
            <Label htmlFor={searchId}>Search by IFC GlobalId</Label>
            <Input id={searchId} value={query} onChange={(event) => {
              setQuery(event.target.value)
              setPage(0)
              setSelected(null)
            }} />
          </Field>
          <Field>
            <Label htmlFor={outcomeId}>Outcome</Label>
            <NativeSelect id={outcomeId} value={outcome} onChange={(event) => {
              setOutcome(event.target.value)
              setPage(0)
              setSelected(null)
            }}>
              <option value="all">All outcomes</option>
              {Object.entries(OUTCOME).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </NativeSelect>
          </Field>
          {matches.length === 0 && <p role="status">No objects in this report match your filters.</p>}
          {matches.length > 0 && (
            <ul className="flex flex-col gap-1">
              {matches.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(({ row, index }) => (
                <li key={index} className="min-w-0">
                  <Button type="button" variant={selected === row ? 'outline' : 'ghost'} size="sm" className="w-full justify-between" aria-pressed={selected === row} onClick={() => setSelected(row)}>
                    <span className="truncate font-(family-name:--mutiny-font-mono)">{row.sourceId}</span>
                    <span>{OUTCOME[row.outcome]}</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {lastPage > 0 && (
            <div className="flex items-center justify-between gap-2">
              <Button type="button" variant="outline" size="sm" disabled={currentPage === 0} onClick={() => { setPage(currentPage - 1); setSelected(null) }}>Previous</Button>
              <span className="text-xs text-(--mutiny-muted)" role="status">Page {currentPage + 1} of {lastPage + 1}</span>
              <Button type="button" variant="outline" size="sm" disabled={currentPage === lastPage} onClick={() => { setPage(currentPage + 1); setSelected(null) }}>Next</Button>
            </div>
          )}
          {selected && (
            <div className="flex flex-col gap-2 border-t border-(--mutiny-border) pt-2 break-words" aria-live="polite">
              <p className="font-medium text-(--mutiny-text)">{selected.name ?? selected.entity} · {OUTCOME[selected.outcome]}</p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
                <dt className="text-(--mutiny-muted)">IFC GlobalId</dt><dd className="font-(family-name:--mutiny-font-mono) break-all">{selected.sourceId}</dd>
                <dt className="text-(--mutiny-muted)">IFC class read</dt><dd>{selected.entity}</dd>
                {selected.outcome === 'converted' ? (
                  <>
                    <dt className="text-(--mutiny-muted)">MutinyBIM class</dt><dd>{selected.classLabel}</dd>
                    <dt className="text-(--mutiny-muted)">Branch element ID</dt><dd className="font-(family-name:--mutiny-font-mono) break-all">{selected.elementId}</dd>
                  </>
                ) : <><dt className="text-(--mutiny-muted)">Reason</dt><dd>{selected.reason}</dd></>}
              </dl>
              <div className="flex flex-wrap items-center gap-2">
                {target && focus && <Button type="button" size="sm" variant="outline" onClick={() => focus.inspect(target)}>Select in proposal</Button>}
                {repairField && selected.outcome === 'converted' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={repairState.kind === 'previewing' || repairState.kind === 'applying'}
                    onClick={() => void runPreview(selected, repairField)}
                  >
                    {repairState.kind === 'previewing'
                      ? 'Checking placement…'
                      : repairField === 'wall_base'
                        ? 'Preview restoring wall base'
                        : 'Preview restoring slab top'}
                  </Button>
                )}
              </div>
              {repairField && selected.outcome === 'converted' && repairState.kind === 'previewed' && (
                <div className="flex flex-col gap-1.5 rounded-(--mutiny-radius) border border-(--mutiny-control-border) bg-(--mutiny-subtle) p-2 text-xs text-(--mutiny-text)" role="region" aria-label="Reviewed placement repair preview">
                  {repairState.preview.status === 'not_offered' ? (
                    <>
                      <p className="font-medium text-(--mutiny-text)">Repair not offered</p>
                      <p className="text-(--mutiny-muted)">{repairState.preview.reason}</p>
                    </>
                  ) : (() => {
                    const proposed = repairState.preview
                    return (
                    <>
                      <p className="font-medium text-(--mutiny-text)">{proposed.summary}</p>
                      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5">
                        <dt className="text-(--mutiny-muted)">Level</dt><dd>{proposed.levelName}</dd>
                        <dt className="text-(--mutiny-muted)">Current elevation</dt><dd>{formatMm(proposed.currentElevationMm)}</dd>
                        <dt className="text-(--mutiny-muted)">Target elevation</dt><dd>{formatMm(proposed.targetElevationMm)}</dd>
                        <dt className="text-(--mutiny-muted)">Change</dt><dd>{proposed.deltaMm > 0 ? `+${formatMm(proposed.deltaMm)}` : formatMm(proposed.deltaMm)}</dd>
                      </dl>
                      <p className="text-(--mutiny-muted)">Applies one native placement edit on this proposal branch through normal undo. Main and the linked IFC file stay unchanged.</p>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <Button type="button" size="sm" onClick={() => void runApply(selected, proposed)}>
                          Apply repair to proposal
                        </Button>
                        <Button type="button" size="sm" variant="outline" onClick={() => setRepairFor(null)}>
                          Cancel
                        </Button>
                      </div>
                    </>
                    )
                  })()}
                </div>
              )}
              {repairField && selected.outcome === 'converted' && repairState.kind === 'applying' && (
                <p className="text-xs text-(--mutiny-muted)" role="status">Applying placement edit to proposal branch…</p>
              )}
              {repairField && selected.outcome === 'converted' && repairState.kind === 'applied' && (
                <div className="flex flex-col gap-0.5 rounded-(--mutiny-radius) border border-(--mutiny-selection) bg-(--mutiny-accent-subtle) p-2 text-xs text-(--mutiny-text)" role="status">
                  <p className="font-medium text-(--mutiny-text)">Repair applied (revision {repairState.revision})</p>
                  <p className="text-(--mutiny-text)">{repairState.summary}</p>
                </div>
              )}
              {repairField && selected.outcome === 'converted' && repairState.kind === 'error' && (
                <div className="flex flex-col gap-1 rounded-(--mutiny-radius) border border-(--mutiny-warning) bg-(--mutiny-subtle) p-2 text-xs text-(--mutiny-text)" role="alert">
                  <p className="font-medium text-(--mutiny-warning)">Fresh review required</p>
                  <p className="text-(--mutiny-text)">{repairState.message}</p>
                </div>
              )}
              {focus && ambiguous && <p className="text-xs text-(--mutiny-muted)">This GlobalId describes more than one object. No object will be selected.</p>}
              {focus && !ambiguous && selected.outcome === 'converted' && !target &&
                <p className="text-xs text-(--mutiny-muted)">This report doesn&apos;t pin an exact proposal object for selection.</p>}
              {selected.outcome === 'converted' && <FieldChecks fields={[...(selected.objectChecks ?? []), ...(selected.fieldChecks ?? []), ...(selected.openingGeometryChecks ?? [])]} />}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
