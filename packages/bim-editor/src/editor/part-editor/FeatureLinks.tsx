'use client'

import { useMemo, useState } from 'react'
import { Link2, Plus } from 'lucide-react'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { MM_PER_IN, sizedDefinition, type Draft } from './draft'
import { createDriver, featureLink, featureRows } from './feature-links'
import type { ResizeHandle } from './resize-handles'

type Props = {
  draft: Draft
  edit: (next: Draft) => void
  unit?: 'in' | 'mm'
  canEdit?: boolean
}
const NONE = '__none__'
const measure = (mm: number, unit: 'in' | 'mm') => +(mm / (unit === 'in' ? MM_PER_IN : 1)).toFixed(3) + ' ' + unit

export function DimensionLink({ draft, edit, handle, unit = 'in', canEdit = true }: Props & { handle: ResizeHandle }) {
  const link = useMemo(() => featureLink(draft, handle), [draft, handle])
  if (!link) return null
  return <div className="flex flex-col gap-1"><p className="text-xs font-medium">Drive with a parameter</p>
    <LinkPicker draft={draft} edit={edit} unit={unit} canEdit={canEdit} handle={handle} link={link} />
  </div>
}

function LinkPicker({ draft, edit, handle, unit = 'in', canEdit = true, link }: Props & {
  handle: Pick<ResizeHandle, 'label' | 'mm' | 'param'>
  link: NonNullable<ReturnType<typeof featureLink>>
}) {
  const [label, setLabel] = useState<string | null>(null)
  const [error, setError] = useState('')
  const def = sizedDefinition(draft)
  const create = () => {
    if (label === null || !canEdit) return
    const next = createDriver(draft, handle, label, link)
    if (typeof next === 'string') return setError(next)
    setLabel(null)
    setError('')
    edit(next)
  }
  return <div className="flex min-w-0 flex-col gap-1.5 text-xs">
    <div className="flex min-w-0 items-center gap-1.5">
      <Link2 className="size-3.5 shrink-0 text-muted-foreground" />
      <Select
        value={label === null ? (handle.param || NONE) : '+'}
        disabled={!canEdit}
        onValueChange={v => {
          const name = v === NONE ? '' : v
          setError('')
          setLabel(name === '+' ? '' : null)
          if (name !== '+' && name !== (handle.param ?? '')) edit(link.apply(draft, name || null))
        }}>
        <SelectTrigger size="sm" className="h-8 min-w-0 flex-1 text-xs" aria-label={'Link ' + handle.label + ' to parameter'}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value={NONE}>{handle.param ? 'Unlink · keep this size' : 'Link to parameter…'}</SelectItem>
            <SelectItem value="+">+ New parameter…</SelectItem>
            {def.typeParams.filter(p => p.kind === 'length' && !p.formula).map(p => {
              const mm = Number(def.typeValues[p.name] ?? p.default)
              return <SelectItem key={p.name} value={p.name} disabled={!(mm > 0)}>{p.label}{mm > 0 ? ' · ' + measure(mm, unit) : ''}</SelectItem>
            })}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
    {label !== null && <div className="flex min-w-0 gap-1">
      <Input aria-label={'New parameter for ' + handle.label} className="h-8 min-w-0 flex-1 text-xs" maxLength={80} disabled={!canEdit}
        placeholder="e.g. Casing depth" value={label} onChange={e => { setLabel(e.target.value); setError('') }}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); create() } }} />
      <Button size="sm" type="button" disabled={!canEdit || !label.trim()} onClick={create}><Plus data-icon="inline-start" />Link</Button>
    </div>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {link.shared && <p className="text-muted-foreground">Other sketches use these planes and will resize too.</p>}
  </div>
}

export function FeatureLinks({ draft, selected, unit = 'in', ...rest }: Props & { selected: string | null }) {
  const rows = useMemo(() => featureRows(draft, selected), [draft, selected])
  if (!rows.length) return null
  return <section className="flex flex-col gap-2.5 border-b pb-3">
    <h3 className="text-sm font-medium">Dimension links</h3>
    {rows.map(h => <div key={selected + h.label} className="flex flex-col gap-1">
      <div className="flex justify-between text-xs"><span>{h.label}</span><span className="tabular-nums">{measure(h.mm, unit)}</span></div>
      <LinkPicker draft={draft} handle={h} link={h} unit={unit} {...rest} />
    </div>)}
  </section>
}
