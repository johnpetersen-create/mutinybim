import { useState } from 'react'
import { compareModelSnapshots, mergeElementName, type ElementId, type ModelState } from '@permitzip/bim-kernel'
import type { ParentItems } from './useProposalComparison'
import { Button } from '../../ui/button'

const elevation = (mm: number) => mm.toLocaleString('en-US', { maximumFractionDigits: 3 }) + ' mm'

// Only resolve records in the viewer's branch snapshot. Loading a type or
// sheet through a second request could mix different revisions or access scopes.
function describe(model: ModelState, id: ElementId) {
  const item = model.elements[id]
  if (!item) return { name: 'Item unavailable', detail: 'No comparison available' }
  if (item.kind === 'level') return { name: item.name, detail: 'Level · ' + elevation(item.elevationMm) }
  if (item.kind === 'sheet') return { name: item.number, detail: item.title }
  if (item.kind === 'drawing_item') {
    const owner = model.elements[item.ownerId]
    const detail = owner?.kind === 'sheet' ? [owner.number, owner.title].filter(Boolean).join(' · ')
      : owner?.kind === 'view' ? owner.name : 'Drawing'
    if (item.shape === 'markup') {
      const tool = item.markup?.tool === 'highlighter' ? 'Highlight' : 'Markup'
      return { name: [tool, item.markup?.status].filter(Boolean).join(' · '), detail }
    }
    return { name: item.text?.trim() || item.shape.replaceAll('_', ' '), detail }
  }
  if (item.kind === 'part_type') return { name: item.definition.familyName, detail: 'Type · ' + item.definition.typeName }
  if (item.kind === 'part') {
    const type = model.elements[item.typeId]
    const level = model.elements[item.levelId]
    const family = type?.kind === 'part_type' ? type.definition.familyName : 'Part'
    return { name: [item.mark, family].filter(Boolean).join(' · '), detail: level?.kind === 'level' ? level.name : 'Part' }
  }
  const detail = item.kind.replaceAll('_', ' ')
  const name = mergeElementName(item, id)
  return { name: name === id || name === detail + ' ' + id ? 'Item' : name, detail }
}

function describeChange(model: ModelState, id: ElementId, parent?: ParentItems) {
  const item = describe(model, id)
  if (!parent || !Object.hasOwn(parent, id)) return item
  const previous = parent[id]
  const current = model.elements[id]
  const diff = compareModelSnapshots(parent, model.elements, [id])
  if (diff.removed.length && previous) {
    const detail = previous.kind === 'level' ? 'Level · ' + elevation(previous.elevationMm) : previous.kind.replaceAll('_', ' ')
    return { name: diff.removed[0]!.label === id ? 'Item' : diff.removed[0]!.label, detail: 'Removed · ' + detail }
  }
  if (diff.added.length) return { ...item, detail: 'Added · ' + item.detail }
  if (diff.modified.length) {
    const detail = previous?.kind === 'level' && current?.kind === 'level' && previous.elevationMm !== current.elevationMm
      ? 'Level · Parent · ' + elevation(previous.elevationMm) + ' / Branch · ' + elevation(current.elevationMm)
      : item.detail
    return { ...item, detail: 'Changed · ' + detail }
  }
  return item
}

export function MergeItems({ model, ids, parent }: { model: ModelState; ids: readonly ElementId[]; parent?: ParentItems }) {
  const [limit, setLimit] = useState(4)
  if (ids.length === 0) return null
  const hidden = ids.length - limit
  return (
    <div className="min-w-0 basis-full rounded-md border bg-muted/30 px-2.5">
      <ul aria-label="Changed items" className="divide-y text-xs">
        {ids.slice(0, limit).map(id => {
          const { name, detail } = describeChange(model, id, parent)
          return (
            <li key={id} className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5 [overflow-wrap:anywhere]">
              <span className="font-medium first-letter:uppercase">{name}</span>
              <span className="text-muted-foreground">{detail}</span>
            </li>
          )
        })}
      </ul>
      {ids.length > 4 && (
        <Button variant="ghost" size="sm" onClick={() => setLimit(hidden > 0 ? limit + 25 : 4)}>
          {hidden > 0 ? `Show ${Math.min(25, hidden)} more (${hidden} remaining)` : 'Show fewer'}
        </Button>
      )}
    </div>
  )
}
