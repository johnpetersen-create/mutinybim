'use client'

import { useId, useState } from 'react'
import { Button, Field, Input, Label, NativeSelect } from '@permitzip/bim-ui'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '../../ui/table'
import type { ImportObjectEvidenceView } from '../../contracts/building-model/ifc-import/contract'
import { proposalObjectFocus, type ProposalObjectFocus } from './proposal-object-focus'

const PAGE_SIZE = 8
const OUTCOME = { converted: 'Converted', linked: 'Still linked', unreadable: 'Unreadable' } as const
type EvidenceRow = ImportObjectEvidenceView['rows'][number]
type ConvertedRow = Extract<EvidenceRow, { outcome: 'converted' }>
type FieldCheck = NonNullable<ConvertedRow['fieldChecks'] | ConvertedRow['openingGeometryChecks'] | ConvertedRow['objectChecks']>[number]
const FIELD_OUTCOME = { preserved: 'Preserved', changed: 'Changed', unread: 'Unread', 'not-carried': 'Not carried' } as const
const formatNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6, useGrouping: false })

function fieldValue(value: FieldCheck['sourceValue'], whenMissing: string): string {
  if (value === null) return whenMissing
  if (value.kind === 'boolean') return value.value ? 'Yes' : 'No'
  if (value.kind === 'global-id' || value.kind === 'ifc-entity') return value.value
  if (value.kind === 'angle') return `${formatNumber.format(value.value)}°`
  return `${formatNumber.format(value.value)} ${value.unit}`
}

function FieldChecks({ fields }: { readonly fields: readonly FieldCheck[] | undefined }) {
  if (!fields?.length) return <p className="text-xs text-(--mutiny-muted)">Field fidelity wasn&apos;t checked for this object.</p>
  return (
    <div className="flex flex-col gap-1">
      <p className="font-medium">Fields checked at import</p>
      <p className="text-xs text-(--mutiny-muted)">Only the fields listed here were checked. Conversion alone doesn&apos;t check geometry, relationships or other fields.</p>
      <Table className="w-full table-fixed text-left text-xs" aria-label="Fields checked at import">
        <TableCaption className="sr-only">Fields checked at import</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="h-auto w-2/5 px-1 py-1">Field</TableHead>
            <TableHead scope="col" className="h-auto px-1 py-1">IFC</TableHead>
            <TableHead scope="col" className="h-auto px-1 py-1">Branch</TableHead>
            <TableHead scope="col" className="h-auto px-1 py-1">Result</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {fields.map((field, i) => (
            <TableRow key={i} className="align-top">
              <TableHead scope="row" className="h-auto whitespace-normal py-1 pl-0 pr-1 font-medium">
                {field.label}
                <span className="block break-words font-normal text-(--mutiny-muted)">{field.sourceField}</span>
              </TableHead>
              <TableCell className="whitespace-normal break-all py-1 pl-0 pr-1">{fieldValue(field.sourceValue, 'Not read')}</TableCell>
              <TableCell className="whitespace-normal break-all py-1 pl-0 pr-1">{fieldValue(field.branchValue, 'Not stored')}</TableCell>
              <TableCell className="whitespace-normal py-1 pl-0">{FIELD_OUTCOME[field.outcome]}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

/** Source ids and outcomes of a finished proposal, distinct from the by-kind report above it. */
export function ImportObjectEvidence({ evidence, focus }: { readonly evidence: ImportObjectEvidenceView; readonly focus?: {
  readonly branchId: string; readonly sourceVersion: string; readonly inspect: (target: ProposalObjectFocus) => void
} }) {
  const controlId = useId()
  const searchId = useId()
  const outcomeId = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [outcome, setOutcome] = useState('all')
  const [page, setPage] = useState(0)
  const [picked, setSelected] = useState<EvidenceRow | null>(null)
  const selected = picked && evidence.rows.includes(picked) ? picked : null
  const search = query.trim()
  const ambiguous = selected?.outcome === 'converted' &&
    (selected.ambiguousSource === true || evidence.rows.filter((row) => row.sourceId === selected.sourceId).length > 1)
  const target = focus && evidence.landing && selected?.outcome === 'converted' && !ambiguous
    ? proposalObjectFocus(evidence.landing, focus.branchId, selected.elementId, selected.sourceId, focus.sourceVersion) : null
  const matches = open ? evidence.rows.flatMap((row, index) =>
    (outcome === 'all' || row.outcome === outcome) && row.sourceId.includes(search) ? [{ row, index }] : [],
  ) : []
  const lastPage = Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1)
  const currentPage = Math.min(page, lastPage)

  if (evidence.total === 0) return null
  return (
    <div className="flex flex-col items-start gap-2">
      <Button type="button" variant="outline" aria-expanded={open} aria-controls={controlId} onClick={() => setOpen(!open)}>
        Inspect IFC objects
      </Button>
      {open && (
        <div id={controlId} className="flex w-full min-w-0 flex-col gap-2 rounded-(--mutiny-radius) border border-(--mutiny-border) p-2 text-sm">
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
            <div className="flex flex-col gap-1 border-t border-(--mutiny-border) pt-2 break-words" aria-live="polite">
              <p className="font-medium">{selected.name ?? selected.entity} · {OUTCOME[selected.outcome]}</p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
                <dt>IFC GlobalId</dt><dd className="font-(family-name:--mutiny-font-mono) break-all">{selected.sourceId}</dd>
                <dt>IFC class read</dt><dd>{selected.entity}</dd>
                {selected.outcome === 'converted' ? (
                  <>
                    <dt>MutinyBIM class</dt><dd>{selected.classLabel}</dd>
                    <dt>Branch element ID</dt><dd className="font-(family-name:--mutiny-font-mono) break-all">{selected.elementId}</dd>
                  </>
                ) : <><dt>Reason</dt><dd>{selected.reason}</dd></>}
              </dl>
              {target && focus && <Button type="button" size="sm" variant="outline" className="self-start" onClick={() => focus.inspect(target)}>Select in proposal</Button>}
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
