'use client'

import { useMemo, useState } from 'react'
import { BookOpen, Globe, History, Lock, Search, ShieldCheck, Sparkles, User } from 'lucide-react'
import {
  documentEvidenceOf,
  documentLocatorWords,
  elementValues,
  privateNotesFor,
  sheetsShowingElements,
  type BimElement,
  type DeterminationElement,
  type DocumentEvidenceAnchor,
  type ModelState,
  type PartyPrivateNote,
  type RequirementStateElement,
} from '@permitzip/bim-kernel'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../../ui/empty'
import { Input } from '../../ui/input'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemHeader, ItemTitle } from '../../ui/item'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'
import { partyLabel } from '../hub/party-label'
import { ExactSourceEvidenceRow } from './ExactSourceEvidenceRow'

/**
 * Provenance Storybook: chronological human-readable feed of model engineering
 * decisions, determinations, requirement overrides, and script provenance.
 *
 * Clearly distinguishes **Public** engineering rationale (safe for permit sets
 * and external stakeholders) from **Private** QA/correspondence notes, each under the party it is for,
 * while surfacing author/agent attribution, timestamps, target element links,
 * and superseded decision history.
 */

export interface ProvenanceStorybookProps {
  readonly privateNotesVisible?: boolean
  readonly model: ModelState | null
  readonly onSelect?: (ids: readonly string[]) => void
  readonly onOpenSheet?: (sheetId: string) => void
  readonly focusRecordId?: string | null
}

type StorybookFilter = 'all' | 'active' | 'superseded' | 'private' | 'pending-evidence'

interface StorybookEntry {
  readonly id: string
  readonly kind: 'determination' | 'requirement_state' | 'script_provenance'
  readonly key: string
  readonly title: string
  readonly valueText: string
  readonly status: 'active' | 'superseded' | 'draft' | 'verified' | 'overridden' | 'withdrawn' | 'script'
  readonly isSuperseded: boolean
  readonly author: string
  readonly timestamp: string | null
  readonly sortTimeMs: number
  readonly targetIds: readonly string[]
  readonly targetLabels: readonly { readonly id: string; readonly label: string }[]
  readonly publicNote: string | null
  readonly privateNotes: readonly PartyPrivateNote[]
  readonly supersedesId: string | null
  readonly supersededByIds: readonly string[]
  readonly edition: string | null
  readonly confidence: string | null
  readonly evidence?: readonly { readonly anchor: DocumentEvidenceAnchor; readonly input: string; readonly observation: string }[]
}

const hasPendingEvidence = (entry: StorybookEntry): boolean => entry.status === 'draft' && Boolean(entry.evidence?.some((item) => item.anchor.reading === 'ocr_pending'))

function elementDisplayLabel(model: ModelState, id: string): string {
  const el = model.elements[id]
  if (!el) return id
  if ('mark' in el && typeof el.mark === 'string' && el.mark.trim()) return el.mark.trim()
  if ('name' in el && typeof el.name === 'string' && el.name.trim()) return el.name.trim()
  if ('label' in el && typeof el.label === 'string' && el.label.trim()) return el.label.trim()
  return id
}

function formatKeyHeading(key: string): string {
  return key
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

function formatTimestamp(iso: string | null): string | null {
  if (!iso) return null
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return iso
  const d = new Date(parsed)
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
}

function buildStorybookEntries(model: ModelState | null, privateNotesVisible: boolean): readonly StorybookEntry[] {
  if (!model) return []
  const all = elementValues(model.elements).filter((el) => !('deleted' in el && el.deleted))

  // Index superseded relationships across determinations so every superseded card links to its replacement.
  const supersededByMap = new Map<string, string[]>()
  for (const el of all) {
    if (el.kind === 'determination' && el.determination.supersedes) {
      const list = supersededByMap.get(el.determination.supersedes) ?? []
      list.push(el.id)
      supersededByMap.set(el.determination.supersedes, list)
    }
  }

  const entries: StorybookEntry[] = []

  for (const el of all) {
    if (el.kind === 'determination') {
      const det = (el as DeterminationElement).determination
      const targetIds = det.subject.id ? [det.subject.id] : []
      const targetLabels = targetIds.map((id) => ({ id, label: elementDisplayLabel(model, id) }))
      const supersededByIds = supersededByMap.get(el.id) ?? []
      const isSuperseded = det.status === 'superseded' || supersededByIds.length > 0
      const publicNote = (det.publicNote ?? det.reasoning ?? '').trim() || null
      const privateNotes = privateNotesFor(det, privateNotesVisible ? '*' : null)
      const valueText = `${String(det.value)}${det.unit ? ` ${det.unit}` : ''}`
      const sortTimeMs = det.decidedAt && Number.isFinite(Date.parse(det.decidedAt)) ? Date.parse(det.decidedAt) : 0
      const inputEvidence = (det.inputs ?? []).flatMap((source) => {
        const anchor = documentEvidenceOf(source.evidence)
        return anchor ? [{ anchor, input: source.key, observation: source.value === undefined ? '' : `${source.value}${source.unit ? ` ${source.unit}` : ''}`.slice(0, 100) }] : []
      })
      const ownEvidence = (det.evidence ?? []).flatMap((raw) => {
        const anchor = documentEvidenceOf(raw)
        return anchor ? [{ anchor, input: det.key, observation: valueText.slice(0, 100) }] : []
      })
      const evidence = [...inputEvidence, ...ownEvidence]

      entries.push({
        id: el.id,
        kind: 'determination',
        key: det.key,
        title: det.title?.trim() || formatKeyHeading(det.key),
        valueText,
        status: isSuperseded ? 'superseded' : det.status === 'draft' ? 'draft' : 'active',
        isSuperseded,
        author: det.decidedBy || 'Unknown author',
        timestamp: det.decidedAt ?? null,
        sortTimeMs,
        targetIds,
        targetLabels,
        publicNote,
        privateNotes,
        supersedesId: det.supersedes ?? null,
        supersededByIds,
        edition: det.edition ?? null,
        confidence: det.confidence ?? null,
        ...(evidence.length ? { evidence } : {}),
      })
    } else if (el.kind === 'requirement_state') {
      const st = (el as RequirementStateElement).state
      const anchorId = st.requirementId.split(':').at(-1)
      const targetIds = anchorId && anchorId !== 'model' && model.elements[anchorId] ? [anchorId] : []
      const targetLabels = targetIds.map((id) => ({ id, label: elementDisplayLabel(model, id) }))
      const publicNote = (st.publicNote ?? st.reason ?? '').trim() || null
      const privateNotes = privateNotesFor(st, privateNotesVisible ? '*' : null)
      const sortTimeMs = st.at && Number.isFinite(Date.parse(st.at)) ? Date.parse(st.at) : 0
      const key = st.requirementId.split(':')[2] ?? st.requirementId

      entries.push({
        id: el.id,
        kind: 'requirement_state',
        key,
        title: `Requirement ${st.status}: ${formatKeyHeading(key)}`,
        valueText: st.value !== undefined ? `${String(st.value)}${st.unit ? ` ${st.unit}` : ''}` : st.status,
        status: st.status === 'withdrawn' ? 'withdrawn' : st.status === 'overridden' ? 'overridden' : 'verified',
        isSuperseded: st.status === 'withdrawn',
        author: st.by || 'Unknown author',
        timestamp: st.at ?? null,
        sortTimeMs,
        targetIds,
        targetLabels,
        publicNote,
        privateNotes,
        supersedesId: null,
        supersededByIds: [],
        edition: null,
        confidence: null,
      })
    }
  }

  // Group any script-authored element provenance metadata (`provenance` / `scriptHash`) into concise script entries.
  const scriptBuckets = new Map<string, { label: string; author: string; at: string | null; ids: string[] }>()
  for (const el of all as readonly (BimElement & { readonly provenance?: { readonly scriptHash?: string; readonly label?: string; readonly by?: string; readonly at?: string } })[]) {
    const prov = el.provenance
    if (!prov?.scriptHash) continue
    const bucket = scriptBuckets.get(prov.scriptHash) ?? {
      label: prov.label || `Script ${prov.scriptHash.slice(0, 8)}`,
      author: prov.by || 'Script Agent',
      at: prov.at ?? null,
      ids: [],
    }
    bucket.ids.push(el.id)
    scriptBuckets.set(prov.scriptHash, bucket)
  }
  for (const [hash, bucket] of scriptBuckets) {
    const sortTimeMs = bucket.at && Number.isFinite(Date.parse(bucket.at)) ? Date.parse(bucket.at) : 0
    entries.push({
      id: `script-${hash}`,
      kind: 'script_provenance',
      key: `script.${hash.slice(0, 8)}`,
      title: bucket.label,
      valueText: `${bucket.ids.length} element${bucket.ids.length === 1 ? '' : 's'} authored`,
      status: 'script',
      isSuperseded: false,
      author: bucket.author,
      timestamp: bucket.at,
      sortTimeMs,
      targetIds: bucket.ids,
      targetLabels: bucket.ids.slice(0, 4).map((id) => ({ id, label: elementDisplayLabel(model, id) })),
      publicNote: `Authored via script hash ${hash.slice(0, 12)} affecting ${bucket.ids.length} model element${bucket.ids.length === 1 ? '' : 's'}.`,
      privateNotes: [],
      supersedesId: null,
      supersededByIds: [],
      edition: null,
      confidence: null,
    })
  }

  // Chronological newest-first; tie-break active before superseded, then id.
  entries.sort((a, b) => {
    if (b.sortTimeMs !== a.sortTimeMs) return b.sortTimeMs - a.sortTimeMs
    if (a.isSuperseded !== b.isSuperseded) return a.isSuperseded ? 1 : -1
    return a.id.localeCompare(b.id)
  })
  return entries
}

export function ProvenanceStorybook({ model, privateNotesVisible = true, onSelect, onOpenSheet, focusRecordId = null }: ProvenanceStorybookProps) {
  const [requested, setFilter] = useState<StorybookFilter>('all')
  const filter = requested === 'private' && !privateNotesVisible ? 'all' : requested
  const [query, setQuery] = useState('')

  const strictActive = model?.settings.strictProvenance === true
  const entries = useMemo(() => buildStorybookEntries(model, privateNotesVisible), [model, privateNotesVisible])

  const activeCount = entries.filter((e) => !e.isSuperseded && e.status !== 'draft').length
  const supersededCount = entries.filter((e) => e.isSuperseded).length
  const privateCount = entries.filter((e) => e.privateNotes.length > 0).length
  const pendingCount = entries.filter(hasPendingEvidence).length

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return entries.filter((e) => {
      if (filter === 'active' && (e.isSuperseded || e.status === 'draft')) return false
      if (filter === 'superseded' && !e.isSuperseded) return false
      if (filter === 'private' && e.privateNotes.length === 0) return false
      if (filter === 'pending-evidence' && !hasPendingEvidence(e)) return false
      if (!q) return true
      return (
        e.title.toLowerCase().includes(q) ||
        e.key.toLowerCase().includes(q) ||
        e.valueText.toLowerCase().includes(q) ||
        e.author.toLowerCase().includes(q) ||
        (e.publicNote?.toLowerCase().includes(q) ?? false) ||
        e.privateNotes.some((n) => n.text.toLowerCase().includes(q)) ||
        e.evidence?.some(({ anchor }) => anchor.assetRef.toLowerCase().includes(q) || documentLocatorWords(anchor).toLowerCase().includes(q)) ||
        e.targetLabels.some((t) => t.label.toLowerCase().includes(q) || t.id.toLowerCase().includes(q))
      )
    })
  }, [entries, filter, query])

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="provenance-storybook">
      <div
        className={`flex items-start justify-between gap-2 rounded-md border p-2.5 ${
          strictActive ? 'border-primary/40 bg-primary/5' : 'bg-muted/30'
        }`}
        data-testid="storybook-header"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <BookOpen className="size-3.5 text-primary" aria-hidden />
            <span className="text-xs font-medium">Provenance Storybook</span>
            <Badge variant={strictActive ? 'default' : 'outline'} className="text-[10px]" data-testid="storybook-strict-badge">
              <ShieldCheck className="mr-1 size-3" aria-hidden />
              {strictActive ? 'Strict provenance active' : 'Strict provenance off'}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Chronological log of engineering decisions, public rationale, private internal QA notes, and superseded history.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="storybook-summary">
        <Badge variant="secondary">{entries.length} recorded</Badge>
        <Badge variant="outline">{activeCount} active</Badge>
        {supersededCount > 0 ? <Badge variant="outline">{supersededCount} superseded</Badge> : null}
        {!privateNotesVisible && <span className="text-muted-foreground">Private notes are hidden for this account.</span>}
        {privateCount > 0 ? (
          <Badge variant="secondary" data-testid="storybook-private-count">
            <Lock className="mr-1 size-3" aria-hidden />
            {privateCount} internal note{privateCount === 1 ? '' : 's'}
          </Badge>
        ) : null}
      </div>

      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        value={filter}
        onValueChange={(v) => v && setFilter(v as StorybookFilter)}
        aria-label="Filter provenance entries"
        className="max-w-full flex-wrap justify-start"
        data-testid="storybook-filters"
      >
        <ToggleGroupItem value="all" data-testid="storybook-filter-all">
          All {entries.length}
        </ToggleGroupItem>
        <ToggleGroupItem value="active" data-testid="storybook-filter-active">
          Active {activeCount}
        </ToggleGroupItem>
        <ToggleGroupItem value="superseded" data-testid="storybook-filter-superseded">
          Superseded {supersededCount}
        </ToggleGroupItem>
        {privateNotesVisible && <ToggleGroupItem value="private" data-testid="storybook-filter-private">
          Private {privateCount}
        </ToggleGroupItem>}
        {pendingCount ? <ToggleGroupItem value="pending-evidence" data-testid="storybook-filter-pending-evidence">OCR to review {pendingCount}</ToggleGroupItem> : null}
      </ToggleGroup>

      <div className="relative">
        <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground" aria-hidden />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search decisions, authors, elements, notes…"
          aria-label="Search provenance storybook"
          className="h-8 pl-8 text-xs"
          data-testid="storybook-search"
        />
      </div>

      {filtered.length === 0 ? (
        <Empty className="border" data-testid="storybook-empty">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BookOpen />
            </EmptyMedia>
            <EmptyTitle>{entries.length === 0 ? 'No provenance entries yet' : 'No matching entries'}</EmptyTitle>
            <EmptyDescription>
              {entries.length === 0
                ? 'Determinations, requirement overrides, and script-authored decisions will appear here in chronological order.'
                : 'Adjust the filter or search query to view other provenance records.'}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup className="max-h-96 gap-2 overflow-y-auto pr-1" data-testid="storybook-list">
          {filtered.map((entry) => {
            const isAgent = /agent|bot|script/i.test(entry.author)
            const formattedTime = formatTimestamp(entry.timestamp)
            return (
              <Item
                key={entry.id}
                variant={entry.isSuperseded ? 'muted' : 'outline'}
                size="sm"
                className={entry.isSuperseded ? 'opacity-80' : undefined}
                data-testid={`storybook-entry-${entry.id}`}
                data-status={entry.status}
              >
                <ItemHeader className="min-w-0 flex-wrap gap-1.5">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <ItemTitle className="text-xs font-semibold">{entry.title}</ItemTitle>
                    <Badge
                      variant={entry.isSuperseded ? 'outline' : entry.kind === 'script_provenance' ? 'secondary' : 'default'}
                      className="text-[10px]"
                      data-testid={`storybook-status-${entry.id}`}
                    >
                      {entry.isSuperseded ? (
                        <>
                          <History className="mr-1 size-2.5" aria-hidden />
                          Superseded
                        </>
                      ) : entry.kind === 'script_provenance' ? (
                        'Script'
                      ) : entry.status === 'draft' ? (
                        'Draft'
                      ) : (
                        'Active'
                      )}
                    </Badge>
                    {entry.edition ? (
                      <Badge variant="outline" className="text-[10px]">
                        {entry.edition}
                      </Badge>
                    ) : null}
                  </span>
                </ItemHeader>

                <ItemContent className="min-w-0 basis-full gap-1.5">
                  <p className="font-mono text-[11px] font-medium text-foreground [overflow-wrap:anywhere]" data-testid={`storybook-value-${entry.id}`}>
                    {entry.valueText}
                  </p>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1" data-testid={`storybook-author-${entry.id}`}>
                      {isAgent ? <Sparkles className="size-3 text-primary" aria-hidden /> : <User className="size-3" aria-hidden />}
                      {entry.author}
                    </span>
                    {formattedTime ? (
                      <span data-testid={`storybook-time-${entry.id}`}>· {formattedTime}</span>
                    ) : null}
                    {entry.targetLabels.length > 0 ? (
                      <span className="inline-flex flex-wrap items-center gap-1">
                        ·
                        {entry.targetLabels.map((t) =>
                          onSelect ? (
                            <Button
                              key={t.id}
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-5 px-1.5 font-mono text-[10px]"
                              onClick={() => onSelect([t.id])}
                              data-testid={`storybook-target-${entry.id}-${t.id}`}
                            >
                              {t.label}
                            </Button>
                          ) : (
                            <Badge key={t.id} variant="outline" className="font-mono text-[10px]" data-testid={`storybook-target-${entry.id}-${t.id}`}>
                              {t.label}
                            </Badge>
                          ),
                        )}
                      </span>
                    ) : null}
                    {model && onOpenSheet && entry.targetIds.length > 0 ? (() => {
                      const sheets = sheetsShowingElements(model, entry.targetIds).slice(0, 4)
                      if (sheets.length === 0) return null
                      return (
                        <span className="inline-flex flex-wrap items-center gap-1">
                          · Sheets:
                          {sheets.map((s) => (
                            <Button
                              key={s.sheetId}
                              type="button"
                              variant="secondary"
                              size="sm"
                              className="h-5 px-1.5 font-mono text-[10px]"
                              title={`Open Sheet ${s.sheetNumber} — ${s.sheetTitle}`}
                              onClick={() => onOpenSheet(s.sheetId)}
                              data-testid={`storybook-sheet-${entry.id}-${s.sheetId}`}
                            >
                              {s.sheetNumber}
                            </Button>
                          ))}
                        </span>
                      )
                    })() : null}
                    {focusRecordId === entry.id ? (
                      <Badge variant="default" className="h-4 px-1.5 text-[10px]">Linked from sheet</Badge>
                    ) : null}
                  </div>

                  {entry.supersedesId ? (
                    <p className="text-[11px] text-muted-foreground" data-testid={`storybook-supersedes-${entry.id}`}>
                      Supersedes <span className="font-mono">{entry.supersedesId}</span>
                    </p>
                  ) : null}
                  {entry.supersededByIds.length > 0 ? (
                    <p className="text-[11px] text-muted-foreground" data-testid={`storybook-superseded-by-${entry.id}`}>
                      Superseded by <span className="font-mono">{entry.supersededByIds.join(', ')}</span>
                    </p>
                  ) : null}

                  {entry.evidence?.length ? <ul className="space-y-1 text-[11px]" aria-label="Source evidence">
                    {entry.evidence.filter(({ anchor }) => filter !== 'pending-evidence' || anchor.reading === 'ocr_pending').slice(0, 8).map(({ anchor, input, observation }, index) => (
                      <ExactSourceEvidenceRow
                        key={`${input}-${index}`}
                        anchor={anchor}
                        heading={`${input}${observation ? ` · ${observation}` : ''}`}
                      />
                    ))}
                  </ul> : null}

                  {entry.publicNote ? (
                    <div
                      className="rounded border border-border/70 bg-background/80 p-2"
                      data-testid={`storybook-public-note-${entry.id}`}
                    >
                      <div className="mb-1 flex items-center gap-1">
                        <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                          <Globe className="mr-1 size-2.5" aria-hidden />
                          Public
                        </Badge>
                      </div>
                      <ItemDescription className="line-clamp-none text-xs text-foreground">
                        {entry.publicNote}
                      </ItemDescription>
                    </div>
                  ) : null}

                  {entry.privateNotes.map((note) => (
                    <div
                      key={`${note.partyId}-${note.text}`}
                      className="rounded border border-warning-300 bg-warning-50 p-2"
                      data-testid={`storybook-private-note-${entry.id}`}
                    >
                      <div className="mb-1 flex items-center gap-1">
                        <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                          <Lock className="mr-1 size-2.5" aria-hidden />
                          Private ({partyLabel(note.partyId)})
                        </Badge>
                      </div>
                      <ItemDescription className="line-clamp-none text-xs text-foreground">
                        {note.text}
                      </ItemDescription>
                    </div>
                  ))}
                </ItemContent>
              </Item>
            )
          })}
        </ItemGroup>
      )}
    </div>
  )
}
