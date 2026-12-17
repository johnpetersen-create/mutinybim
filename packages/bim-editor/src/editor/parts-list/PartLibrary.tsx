'use client'

import { localShortcut } from '../escape-step'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Box, Boxes, Check, CirclePlus, Layers, Library, Palette, PencilRuler, Search, X } from 'lucide-react'
import { partGroupName, serviceLabel, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { EditCatalogPart } from './EditCatalogPart'
import type { AssetLibraryTab } from '../architecture/AssetLibraryPanel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { cn } from '../../ui/cn'
import type { CatalogEntry } from '../model-session'
import type { FirmLibraryStatus } from '../part-editor/use-firm-part-library'
import { PartPreview } from './PartPreview'
import { ProductInspector } from './ProductInspector'
import { groupParts, preferredEntries, productEntry } from './group-parts'
import { partEditBlockedReason } from './part-edit'
import { canSketchScript, scriptSketchCopy } from '../part-editor/draft'
import { catalogSketchCopy, type CatalogSketchAction } from './catalog-sketch'

const sources = ['All', 'Products', 'Project', 'Starter', 'Firm'] as const
const ALL = '__all__'
const sourceOf = (entry: CatalogEntry) => entry.inModel ? 'Project' : entry.library === 'firm' ? 'Firm' : 'Starter'

type LibrarySection = 'parts' | AssetLibraryTab
const sections = [
  ['parts', 'Parts', Boxes],
  ['materials', 'Materials', Palette],
  ['assemblies', 'Layer assemblies', Layers],
  ['assets', 'Visual assets', Box],
] as const

interface Props {
  section?: LibrarySection
  onSectionChange?: (tab: LibrarySection) => void
  placementLabel?: string
  children?: ReactNode
  onOpenSketch?: (definition: PartTypeDefinition, action?: CatalogSketchAction) => void
  onSaveCopy?: (entry: CatalogEntry) => string | null
  entries: readonly CatalogEntry[]
  selectedId: string | null
  title: string
  canEdit: boolean
  usePlan: boolean
  firm: FirmLibraryStatus
  retry: () => void
  onClose: () => void
  onNew: () => void
  onEdit: (entry: CatalogEntry) => void
  onPlace: (entry: CatalogEntry) => void
}

export default function PartLibrary({ section = 'parts', onSectionChange, placementLabel, children, onOpenSketch, onSaveCopy, entries, selectedId, title, canEdit, usePlan, firm, retry, onClose, onNew, onEdit, onPlace }: Props) {
  const [stage, setStage] = useState<HTMLDivElement | null>(null)
  const [focus, setFocus] = useState<boolean>()
  const [details, setDetails] = useState(false)
  const [source, setSource] = useState<typeof sources[number]>('All')
  const [category, setCategory] = useState('')
  const [search, setSearch] = useState('')
  const [service, setService] = useState('')
  const services = useMemo(() => {
    const ids = new Set(entries.flatMap(e => e.definition.connectors.map(c => c.systemKind)))
    return [...ids].map(id => ({ id, name: serviceLabel(id) })).sort((a, b) => a.name.localeCompare(b.name))
  }, [entries])
  const [picked, setPicked] = useState(selectedId)
  const [limit, setLimit] = useState(60)
  const grid = useRef<HTMLDivElement>(null)
  const [editing, setEditing] = useState<CatalogEntry | null>(null)
  const groups = useMemo(() => {
    const candidates = source === 'All' ? preferredEntries(entries)
      : source === 'Products' ? entries.filter(productEntry)
      : entries.filter(e => sourceOf(e) === source && (source !== 'Starter' || !productEntry(e)))
    const visible = service ? candidates.filter(e => e.definition.connectors.some(c => c.systemKind === service)) : candidates
    // An exact brand query takes priority over terms in a port label
    // (for example, a plumbing carrier on a fixture).
    const term = search.trim().toLowerCase()
    const branded = source === 'Products' && term
      ? visible.filter(e => String(e.definition.typeValues.manufacturer).toLowerCase() === term)
      : []
    return groupParts(branded.length ? branded : visible, search)
  }, [source, entries, search, service])
  const results = groups.filter(g => !category || category === g.category).flatMap(g => g.families.flatMap(f => f.types))
  const selection = results.find(e => e.typeId === picked) ?? results[0]
  // An editable feature copy keeps its product metadata, but must reopen as a
  // model. ProductInspector configures only primitive copies.
  const product = !!selection && !selection.definition.model && productEntry(selection)
  const expanded = product && (focus ?? results.length === 1)
  const canCopy = !!(selection && onSaveCopy && canEdit && !selection.definition.model && selection.definition.geometry.length)
  const canSketch = Boolean(onOpenSketch && canEdit && selection && canSketchScript(selection.definition))
  const blocked = selection && !canCopy && !canSketch ? partEditBlockedReason(selection, canEdit) : null
  function edit(entry: CatalogEntry) {
    if (canSketch && onOpenSketch) onOpenSketch(scriptSketchCopy(entry.definition))
    else if (canCopy) setEditing(entry)
    else onEdit(entry)
  }
  function reset() {
    setFocus(undefined)
    setLimit(60)
    if (grid.current) grid.current.scrollTop = 0
  }
  function clear() {
    setSearch('')
    setSource('All')
    setService('')
    setCategory('')
    reset()
  }
  const chooseCategory = (value: string) => {
    setCategory(value)
    reset()
  }
  const categoryButton = (id: string, label: string, count: number) => (
    <Button type="button" key={id} variant="ghost" size="sm" aria-pressed={id === category} className="w-full justify-start gap-2 px-2 text-xs aria-pressed:bg-(--mutiny-accent-subtle)" onClick={() => chooseCategory(id)}>
      <span className="min-w-0 truncate">{label}</span><span className="ml-auto text-[11px] tabular-nums text-muted-foreground">{count}</span>
    </Button>
  )
  if (editing) {
    return <div className="min-w-0 flex-1" onKeyDown={event => event.stopPropagation()}>
      <EditCatalogPart entry={editing} onOpenSketch={onOpenSketch && canEdit ? (def, action) => {
        const copy = catalogSketchCopy(def)
        if (typeof copy === 'string') return copy
        setEditing(null)
        onOpenSketch(copy, action)
        return null
      } : undefined} placementLabel={placementLabel} onPlace={onPlace} onClose={() => setEditing(null)} onSave={!canEdit || !onSaveCopy ? undefined : copy => {
        const error = onSaveCopy(copy)
        if (!error) {
          clear()
          setDetails(false)
          setPicked(copy.typeId)
          setSource('Project')
          setEditing(null)
        }
        return error
      }} />
    </div>
  }
  return (
    <section aria-label="Library" data-testid="part-library" className="relative flex min-w-0 flex-1 flex-col bg-background" onKeyDown={event => {
      event.stopPropagation()
      if (event.key !== 'Escape' || !localShortcut(event)) return
      if (section !== 'parts') onClose()
      else if (details) setDetails(false)
      else if (focus) setFocus(false)
      else if (search) setSearch('')
      else onClose()
    }}>
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 border-b px-3 max-md:pt-2">
        <div className="flex items-center gap-2 text-sm font-semibold md:border-r md:pr-4">
          <Library className="size-4" />Library
        </div>
        {onSectionChange && <nav aria-label="Library sections" className="flex h-11 gap-3 overflow-x-auto max-md:order-last max-md:w-full md:gap-5">
          {sections.map(([id, name, Icon]) => (
            <Button key={id} type="button" variant="ghost" data-testid={'library-section-' + id} aria-pressed={section === id}
              className="h-full shrink-0 gap-1.5 rounded-none border-b-2 border-transparent px-0.5 text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:border-(--mutiny-selection) aria-pressed:text-foreground md:text-sm"
              onClick={() => onSectionChange(id)}>
              <Icon className="max-lg:hidden" />{name}
            </Button>
          ))}
        </nav>}
        <div className="ml-auto flex h-11 shrink-0 items-center gap-2">
          {section === 'parts' && <Button type="button" size="sm" variant="outline" disabled={!canEdit} onClick={onNew}><CirclePlus />New part</Button>}
          <Button type="button" variant="ghost" size="icon-sm" onClick={onClose} aria-label="Return to project" title={'Return to ' + title}><X /></Button>
        </div>
      </header>
      {section === 'parts' ? <div className="flex min-h-0 flex-1">
        <aside className="hidden w-44 xl:w-56 shrink-0 flex-col gap-1 overflow-y-auto border-r p-3 md:flex">
          <h2 className="px-2 py-2 text-xs font-medium text-muted-foreground">Categories</h2>
          {categoryButton('', 'All categories', groups.reduce((n, g) => n + g.count, 0))}
          {groups.map(g => categoryButton(g.category, g.label, g.count))}
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-3 border-b p-3">
            <div className="relative min-w-44 flex-1">
              <Search className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
              <Input autoFocus aria-label="Search parts" placeholder="Search parts, models or connections" className="h-9 px-9" value={search} onChange={e => { setSearch(e.target.value); reset() }} />
              {search && <Button type="button" className="absolute top-0.5 right-1" variant="ghost" size="icon-sm" aria-label="Clear search" onClick={() => { setSearch(''); reset() }}><X /></Button>}
            </div>
            <div className="flex items-center rounded-lg bg-muted p-0.5">
              {sources.map(s => (s === 'Firm' && firm.state === 'none') || (s === 'Products' && !entries.some(productEntry)) ? null : (
                <Button type="button" key={s} variant="ghost" size="sm" className="px-2 text-xs aria-pressed:bg-background aria-pressed:shadow-sm" aria-pressed={s === source} onClick={() => { setSource(s); chooseCategory('') }}>{s}</Button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
            <strong>{results.length} {results.length === 1 ? 'part' : 'parts'}</strong>
            {category && <Button type="button" variant="outline" size="sm" className="h-6 text-xs" onClick={() => chooseCategory('')}>{entries.find(e => e.definition.category === category)?.categoryLabel}<X /></Button>}
            {firm.state === 'loading' && <span>Loading firm library…</span>}
            {firm.state === 'failed' && <Button type="button" size="sm" variant="ghost" onClick={retry}>Retry firm library</Button>}
            {services.length > 0 && <Select value={service || ALL} onValueChange={v => { setService(v === ALL ? '' : v); reset() }}>
              <SelectTrigger size="sm" aria-label="Filter by connection" className={cn('ml-auto h-7 w-auto max-w-44 text-xs', service && 'border-(--mutiny-selection)')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All connections</SelectItem>
                {services.map(({ id, name }) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
              </SelectContent>
            </Select>}
            <Select value={category || ALL} onValueChange={v => chooseCategory(v === ALL ? '' : v)}>
              <SelectTrigger size="sm" aria-label="Category" className="ml-auto h-7 w-auto max-w-36 text-xs md:hidden">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All categories</SelectItem>
                {groups.map(g => <SelectItem key={g.category} value={g.category}>{g.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {expanded && <div ref={setStage} className="mx-3 mb-3 hidden min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-(--mutiny-panel) lg:flex" />}
          <div ref={grid} className={cn('min-h-0 flex-1 overflow-y-auto px-3 pb-4', expanded && 'lg:hidden')}>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,158px),1fr))] gap-2.5 max-sm:grid-cols-2">
              {results.slice(0, limit).map(entry => (
                <Button key={entry.typeId} type="button" variant="outline" size="sm" aria-pressed={selection === entry} data-testid={'library-part-'+entry.typeId}
                  className={cn('group flex h-auto min-w-0 flex-col items-stretch justify-start gap-1 rounded-xl border bg-background p-2 text-left font-normal whitespace-normal transition-colors hover:border-(--mutiny-muted) hover:bg-background focus-visible:outline-2', selection === entry && 'border-(--mutiny-selection) ring-1 ring-inset ring-(--mutiny-selection)')}
                  onClick={() => setPicked(entry.typeId)}>
                  <PartPreview definition={entry.definition} className="aspect-[1.5] w-full" />
                  <span className="mt-1 flex w-full items-center gap-1 text-[11px] text-muted-foreground">
                    <span className="truncate">{entry.categoryLabel}</span>{entry.inModel && <span className="ml-auto text-[10px] font-semibold">Project</span>}{selection === entry && <Check className="ml-auto shrink-0 text-(--mutiny-selection)" />}
                  </span>
                  <span className="line-clamp-2 text-xs font-semibold break-words">{partGroupName(entry.definition)}</span>
                  <span title={entry.definition.typeName} className="line-clamp-2 w-full text-xs text-muted-foreground">{entry.definition.typeName}</span>
                </Button>
              ))}
            </div>
            {results.length > limit && <Button type="button" className="mt-4 w-full" variant="outline" onClick={() => setLimit(n => n + 60)}>Show more parts ({results.length - limit})</Button>}
            {!selection && <div className="flex h-full flex-col items-center justify-center gap-3 text-sm" role="status"><Search />No parts match these filters<Button type="button" variant="outline" onClick={clear}>Clear filters</Button></div>}
          </div>
          {selection && product && <Button type="button" size="sm" className="m-2 lg:hidden" onClick={() => setDetails(true)}><span className="truncate">Inspect {selection.definition.typeName}</span></Button>}
          {selection && !product && <div className="flex items-center gap-2 border-t p-2 lg:hidden">
            <span className="min-w-0 flex-1 truncate text-xs">{selection.definition.typeName}</span>
            <Button type="button" size="sm" variant="outline" disabled={!!blocked} title={blocked ?? undefined} onClick={() => edit(selection)}>{canSketch ? 'Edit a copy' : 'Edit'}</Button>
            <Button type="button" size="sm" disabled={!canEdit} onClick={() => onPlace(selection)}>{usePlan ? 'Place in plan' : 'Place part'}</Button>
          </div>}
        </div>
        {selection && product && <aside aria-label="Selected product" className={cn('min-h-0 shrink-0 border-l lg:block lg:w-[300px] xl:w-[340px]', details ? 'max-lg:absolute max-lg:inset-0 max-lg:z-10' : 'hidden')}>
          <ProductInspector key={selection.typeId} entry={selection} stage={expanded ? stage : null} onExpand={() => setFocus(!expanded)} placementLabel={placementLabel} onEdit={canCopy ? edit : undefined} usePlan={usePlan} canEdit={canEdit} onPlace={onPlace} onClose={() => setDetails(false)} />
        </aside>}
        {selection && !product && <aside className="hidden w-[300px] shrink-0 flex-col gap-4 overflow-y-auto border-l p-4 lg:flex xl:w-[340px]" aria-label="Selected part">
          <PartPreview definition={selection.definition} className="aspect-[1.4] w-full" />
          <div className="flex flex-col gap-1 break-words">
            <div className="text-xs text-muted-foreground">{selection.categoryLabel}</div>
            <h2 className="text-base leading-tight font-semibold">{partGroupName(selection.definition)}</h2>
            <p className="text-sm">{selection.definition.typeName}</p>
          </div>
          <div className="flex flex-col gap-2">
            {placementLabel && <span className="truncate text-xs text-muted-foreground" title={placementLabel}>Place in <strong>{placementLabel}</strong></span>}
            <Button type="button" disabled={!canEdit} onClick={() => onPlace(selection)}><Box />{usePlan ? 'Place in plan' : 'Place part'}</Button>
            <Button type="button" variant="outline" disabled={!!blocked} onClick={() => edit(selection)}><PencilRuler />{canCopy || canSketch ? 'Edit a copy' : 'Edit part'}</Button>
            {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}
          </div>
          <dl className="grid grid-cols-[1fr_auto] gap-3 border-t pt-4 text-xs">
            <dt>Library</dt><dd>{sourceOf(selection)}</dd>
            <dt>Connectors</dt><dd>{selection.definition.connectors.length}</dd>
            <dt>Parameters</dt><dd>{selection.definition.typeParams.length + selection.definition.instanceParams.length}</dd>
          </dl>
        </aside>}
      </div> : <div className="min-h-0 flex-1">{children}</div>}
    </section>
  )
}
