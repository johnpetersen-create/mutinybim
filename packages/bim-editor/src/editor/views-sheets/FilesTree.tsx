// SPDX-License-Identifier: Apache-2.0
'use client'

import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import type { EditorFileCatalog } from '@permitzip/bim-editor-host'
import { ChevronDown, ChevronRight, File, FileText, Folder, FolderInput, FolderOpen, FolderPlus, LockKeyhole, Upload } from 'lucide-react'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { cn } from '../../ui/cn'
import { Input } from '../../ui/input'

/** The tab strip may open a PDF even when the reader cannot organize shared files. */
export const FILE_DRAG_TYPE = 'application/x-mutinybim-file'
const MOVE_TYPE = 'application/x-mutinybim-organize'

type FolderEntry = EditorFileCatalog['folders'][number]
type FileEntry = EditorFileCatalog['files'][number]
type Audience = FolderEntry['audience']
type Parent = FolderEntry['parentId']

export interface FilesTreeProps {
  readonly folders: readonly FolderEntry[]
  readonly files: readonly FileEntry[]
  readonly writable: boolean
  readonly query?: string
  readonly activeId?: string | null
  readonly busy?: boolean
  readonly onExpand?: () => void
  readonly onOpen: (id: string) => void
  readonly onMove?: (id: string, folderId: Parent) => void
  readonly onMoveFolder?: (id: string, parentId: Parent) => void
  readonly onUpload?: (files: File[], folderId: Parent) => void
  readonly onCreateFolder?: (name: string, parentId: Parent, audience: Audience) => void
}

type Entry = (FolderEntry & { kind: 'folder' }) | (FileEntry & { kind: 'file' })

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

// Index once per host result. A search displays matching paths, including closed
// folders, without changing which branches were expanded before the search.
function indexFiles(folders: readonly FolderEntry[], files: readonly FileEntry[]) {
  const children = new Map<Parent, Entry[]>()
  const byId = new Map(folders.map(f => [f.id, f]))
  function add(item: Entry) {
    const rows = children.get(item.parentId)
    if (rows) rows.push(item)
    else children.set(item.parentId, [item])
  }
  for (const folder of folders) add({ ...folder, kind: 'folder' })
  for (const file of files) add({ ...file, kind: 'file' })
  for (const rows of children.values()) rows.sort((a, b) =>
    a.kind === b.kind ? order.compare(a.name, b.name) : a.kind === 'folder' ? -1 : 1)
  return { children, byId }
}

type Row = { item: Entry; depth: number; path: string }
function flatten(children: Map<Parent, Entry[]>, expanded: Set<Parent>, query: string) {
  const result: Row[] = []
  function visit(parent: Parent, depth: number, prefix: string) {
    for (const item of children.get(parent) ?? []) {
      const path = prefix + item.name
      const start = result.length
      result.push({ item, depth, path })
      if (item.kind === 'folder' && (query || expanded.has(item.id))) visit(item.id, depth + 1, path + ' / ')
      if (query && result.length === start + 1 && !path.toLowerCase().includes(query)) result.pop()
    }
  }
  if (query || expanded.has(null)) visit(null, 0, '')
  return result
}

// The host enforces membership, audience and expected parent on every write.
// Give the keyboard picker and drop targets the same valid destinations.
function canMove(source: Entry, target: Parent, folders: Map<string, FolderEntry>) {
  if (target === source.parentId) return false
  if (target === null) return true
  let folder = folders.get(target)
  if (!folder || folder.audience !== source.audience) return false
  const seen = new Set<string>()
  while (folder) {
    if (seen.has(folder.id) || (source.kind === 'folder' && folder.id === source.id)) return false
    seen.add(folder.id)
    if (!folder.parentId) return true
    folder = folders.get(folder.parentId)
  }
  return false
}

function NewFolder({ parent, onCreate, close }: {
  parent?: FolderEntry
  onCreate: NonNullable<FilesTreeProps['onCreateFolder']>
  close: () => void
}) {
  const [name, setName] = useState('')
  const [locked, setLocked] = useState(false)
  const audience = parent?.audience ?? (locked ? 'editors' : 'all')
  const valid = name.trim() && !['.', '..'].includes(name.trim()) && !/[\\/]/.test(name)
  return (
    <form className="grid min-w-0 gap-2 p-2 text-xs" onSubmit={event => {
      event.preventDefault()
      if (valid) {
        onCreate(name.trim(), parent?.id ?? null, audience)
        close()
      }
    }} onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); close() }
    }}>
      <Input autoFocus aria-label="Folder name" placeholder="Folder name" maxLength={100} value={name}
        onChange={event => setName(event.target.value)} />
      {parent ? <span>{audience === 'editors' ? 'Editors only' : 'All model readers'}</span> : (
        <label className="flex items-center gap-2">
          <Checkbox checked={locked} onCheckedChange={checked => setLocked(checked === true)} />
          Editors only
        </label>
      )}
      <div className="flex justify-end gap-1">
        <Button type="button" size="xs" variant="ghost" onClick={close}>Cancel</Button>
        <Button type="submit" size="xs" disabled={!valid}>Create</Button>
      </div>
    </form>
  )
}

/** Shared model files. No branch state or optimistic file copies live here. */
export function FilesTree({ files, folders, writable, busy, query = '', activeId, onExpand, onOpen, onMove, onMoveFolder, onUpload, onCreateFolder }: FilesTreeProps) {
  const { children, byId } = useMemo(() => indexFiles(folders, files), [folders, files])
  const [expanded, setExpanded] = useState(() => new Set<Parent>(onExpand ? [] : [null]))
  const [creating, setCreating] = useState<Parent>()
  const [selected, setMoving] = useState<Entry>()
  const moving = selected && children.get(selected.parentId)?.includes(selected) ? selected : undefined
  const [over, setOver] = useState<Parent>()
  const dragged = useRef<Entry | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const uploadParent = useRef<Parent>(null)
  const search = moving ? '' : query.trim().toLowerCase()
  const visible = Boolean(search) || expanded.has(null)
  const wasVisible = useRef(false)
  useEffect(() => {
    if (visible && !wasVisible.current) onExpand?.()
    wasVisible.current = visible
  }, [onExpand, visible])
  const rows = useMemo(() => flatten(children, expanded, search), [children, expanded, search])
  // Files follows the sheet list. Reveal the first child of an expanded
  // folder even when its header was at the bottom of the rail.
  const tree = useRef<HTMLElement>(null)
  const reveal = useRef<Parent | undefined>(undefined)
  useEffect(() => {
    if (search || reveal.current === undefined) return
    const child = rows.findIndex(row => row.item.parentId === reveal.current)
    if (child === -1) return
    reveal.current = undefined
    tree.current?.querySelectorAll('[data-file-row]')[child + 1]?.scrollIntoView?.({ block: 'nearest' })
  }, [rows, search])
  const editable = writable && !busy
  const canOrganize = (item: Entry) => editable && Boolean(item.kind === 'folder' ? onMoveFolder : onMove)
  const current = (item: Entry) => children.get(item.parentId)?.includes(item)
  const move = (item: Entry, id: Parent) => {
    if (!current(item) || !canOrganize(item) || !canMove(item, id, byId)) return
    if (item.kind === 'folder') onMoveFolder?.(item.id, id)
    else onMove?.(item.id, id)
    setMoving(undefined)
    setExpanded(prev => new Set(prev).add(id))
  }
  const toggle = (id: Parent) => {
    const next = new Set(expanded)
    if (!next.delete(id)) {
      next.add(id)
      reveal.current = id
    } else reveal.current = undefined
    setExpanded(next)
  }

  function drop(event: DragEvent, id: Parent) {
    const transfer = event.dataTransfer
    const external = transfer.types.includes('Files')
    const item = dragged.current
    if (!external && !transfer.types.includes(MOVE_TYPE)) return
    event.preventDefault()
    event.stopPropagation()
    const allowed = editable && (external ? Boolean(onUpload) : item && canOrganize(item) && canMove(item, id, byId))
    if (event.type === 'dragover') {
      transfer.dropEffect = allowed ? external ? 'copy' : 'move' : 'none'
      setOver(allowed ? id : undefined)
      return
    }
    setOver(undefined)
    dragged.current = null
    if (!allowed) return
    if (external && transfer.files.length) onUpload?.(Array.from(transfer.files), id)
    else if (item && transfer.getData(MOVE_TYPE) === item.id) move(item, id)
  }

  function navigate(event: KeyboardEvent) {
    const node = event.target
    if (!(node instanceof HTMLButtonElement) || !node.hasAttribute('data-file-row')) return
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-file-row]'))
    const i = buttons.indexOf(node)
    const row = rows[i - 1]
    let target = i
    switch (event.key) {
      case 'Home': target = 0; break
      case 'End': target = buttons.length - 1; break
      case 'ArrowDown': target++; break
      case 'ArrowUp': target--; break
      case 'ArrowLeft':
        if (node.getAttribute('aria-expanded') === 'true' && !search) node.click()
        else if (row) target = buttons.findIndex(el => el.dataset.fileRow === (row.item.parentId ?? ''))
        break
      case 'ArrowRight':
        if (node.getAttribute('aria-expanded') === 'false') node.click()
        else if (node.getAttribute('aria-expanded') === 'true') target++
        break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    buttons[target]?.focus()
  }

  function renderRow(row?: Row) {
    const item = row?.item
    const id = item?.id ?? null
    const folder = item?.kind !== 'file'
    const open = Boolean(search) || expanded.has(id)
    const pdf = !folder && item.canOpenPdf
    const name = item?.name ?? 'Files'
    const movable = item && canOrganize(item)
    const Icon = folder ? open ? FolderOpen : Folder : pdf ? FileText : File
    const Chevron = open ? ChevronDown : ChevronRight
    const moveHere = folder && editable && moving && canMove(moving, id, byId)
    const target = folder ? id : item.parentId
    const uploadLabel = 'Upload to ' + name + (item?.audience === 'editors' ? ' (editors only)' : ' (shared with all model readers)')
    return (
      <div key={item ? item.kind + item.id : 'root'}>
        <div className={cn('group flex min-w-0 items-center', over === target && folder && 'bg-(--mutiny-subtle) outline-1 outline-(--mutiny-selection)')}
          onDragOver={event => drop(event, target)} onDrop={event => drop(event, target)}
          onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(undefined) }}>
          <Button type="button" size="sm" variant="ghost" title={row?.path ?? 'Shared files across all branches'}
            className={cn('min-w-0 flex-1 shrink justify-start px-1 text-xs', !item && 'font-semibold uppercase',
              !folder && activeId === id && 'bg-(--mutiny-subtle) font-semibold')}
            style={{ paddingInlineStart: 4 + Math.min(row?.depth ?? 0, 7) * 12 }}
            aria-expanded={folder ? open : undefined} aria-current={!folder && activeId === id ? 'page' : undefined}
            data-file-row={id ?? ''} draggable={Boolean(movable || pdf)}
            onDragStart={event => {
              if (!item || !(movable || pdf)) { event.preventDefault(); return }
              event.dataTransfer.effectAllowed = movable ? pdf ? 'copyMove' : 'move' : 'copy'
              if (pdf) event.dataTransfer.setData(FILE_DRAG_TYPE, item.id)
              if (movable) {
                event.dataTransfer.setData(MOVE_TYPE, item.id)
                dragged.current = item
              }
            }}
            onDragEnd={() => { dragged.current = null; setOver(undefined) }}
            onClick={() => { if (!folder) onOpen(item.id); else if (!search) toggle(id) }}>
            {folder && <Chevron aria-hidden />}
            {item && <Icon aria-hidden />}
            <span className="truncate">{name}</span>
            {!item && (!onExpand || visible || files.length > 0) && <span aria-hidden className="ml-1 font-normal text-(--mutiny-muted)">{files.length}</span>}
            {item?.audience === 'editors' && <><LockKeyhole aria-hidden /><span className="sr-only">Editors only</span></>}
          </Button>
          {moveHere && <Button type="button" size="xs" variant="outline" aria-label={'Move to ' + name}
            onClick={() => move(moving, id)}>Move here</Button>}
          {editable && !moving && <div className={cn('flex items-center', item && 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100')}>
            {movable && <Button type="button" variant="ghost" size="icon-xs" aria-label={'Move ' + name}
              onClick={() => { setCreating(undefined); setExpanded(prev => new Set(prev).add(null)); setMoving(item) }}><FolderInput /></Button>}
            {folder && onCreateFolder && <Button type="button" variant="ghost" size="icon-xs" aria-label={item ? 'New folder in ' + name : 'New folder'}
              onClick={() => { setCreating(id); setExpanded(prev => new Set(prev).add(id)) }}><FolderPlus /></Button>}
            {folder && onUpload && <Button type="button" variant="ghost" size="icon-xs" aria-label={uploadLabel} title={uploadLabel}
              onClick={() => { uploadParent.current = id; picker.current?.click() }}><Upload /></Button>}
          </div>}
        </div>
        {editable && creating === id && onCreateFolder && <NewFolder parent={id ? byId.get(id) : undefined}
          onCreate={onCreateFolder} close={() => setCreating(undefined)} />}
      </div>
    )
  }
  return (
    <section ref={tree} aria-label="Shared files" aria-busy={busy} onKeyDown={event => {
      if (event.key === 'Escape' && moving) { setMoving(undefined); event.stopPropagation() }
      else navigate(event)
    }}>
      {editable && onUpload && <Input ref={picker} type="file" className="hidden" multiple aria-label="Choose files" onChange={event => {
        const selected = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (selected.length) onUpload(selected, uploadParent.current)
      }} />}
      {editable && moving && <div className="flex items-center gap-1 p-1 text-xs">
        <span role="status" className="min-w-0 flex-1 truncate">Moving {moving.name}</span>
        <Button type="button" variant="ghost" size="xs" onClick={() => setMoving(undefined)}>Cancel</Button>
      </div>}
      {renderRow()}
      {rows.map(renderRow)}
      {!busy && visible && !rows.length &&
        <p className="p-2 text-xs text-(--mutiny-muted)">{search ? 'No matching files or folders' : 'No shared files yet'}</p>}
    </section>
  )
}
