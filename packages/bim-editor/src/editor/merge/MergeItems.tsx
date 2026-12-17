import { useState } from 'react'
import { mergeElementName, type ElementId, type ModelState } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'

// Only resolve records in the viewer's branch snapshot. Loading a type or
// sheet through a second request could mix different revisions or access scopes.
function describe(model: ModelState, id: ElementId) {
  const item = model.elements[id]
  if (!item) return { name: 'Unavailable in this view', detail: id }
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
    return { name: [item.mark, family].filter(Boolean).join(' · '), detail: level?.kind === 'level' ? level.name : item.levelId }
  }
  return { name: mergeElementName(item, id), detail: item.kind.replaceAll('_', ' ') }
}

export function MergeItems({ model, ids }: { model: ModelState; ids: readonly ElementId[] }) {
  const [limit, setLimit] = useState(4)
  if (ids.length === 0) return null
  const hidden = ids.length - limit
  return (
    <div className="min-w-0 basis-full rounded-md border bg-muted/30 px-2.5">
      <ul aria-label="Changed items" className="divide-y text-xs">
        {ids.slice(0, limit).map(id => {
          const { name, detail } = describe(model, id)
          return (
            <li key={id} title={id} className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5 [overflow-wrap:anywhere]">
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
