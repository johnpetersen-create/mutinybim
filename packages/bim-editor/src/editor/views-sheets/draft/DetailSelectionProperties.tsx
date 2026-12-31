'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { DETAIL_LINE_STYLES, HATCH_PATTERNS, REGION_TONES, detailComponent, expandDetailGroups, detailLineStyleOf, documentIndex, graphicsProfileOf, lineStyleFor, organizationOf, sheetsByNumber, undrawnStyleFields, type BatchCommand, type DetailLineStyleId, type DrawingItem, type HatchPattern, type ModelState, type RegionFill, type RegionTone, type ViewCommand } from '@permitzip/bim-kernel'
import { withModelStatePacks } from '@permitzip/bim-kernel/packs'
import { Button } from '../../../ui/button'
import { Field, FieldDescription, FieldLabel } from '../../../ui/field'
import { Input } from '../../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { Switch } from '../../../ui/switch'
import { newId } from '../types'

const REGION_HATCH_LABEL: Record<HatchPattern, string> = {
  solid: 'Solid fill',
  diagonal: 'Diagonal',
  diagonal_reverse: 'Diagonal (reverse)',
  crosshatch: 'Crosshatch',
  horizontal: 'Horizontal',
  vertical: 'Vertical',
  dots: 'Dots',
  concrete: 'Concrete',
  earth: 'Earth',
  insulation_rigid: 'Rigid insulation',
  masonry: 'Masonry / CMU',
  steel_section: 'Steel section',
  gravel: 'Gravel',
  sand: 'Sand / plaster',
  gypsum: 'Gypsum board',
  wood_grain: 'Wood grain',
  metal_deck: 'Metal deck',
  roofing_membrane: 'Roofing membrane',
  acoustic: 'Acoustic liner',
}
const REGION_TONE_LABEL: Record<RegionTone, string> = {
  ink: 'Ink (black)',
  halftone: 'Halftone (50% grey)',
  screened: 'Screened (32% grey)',
}
const DRAFTING_COLOURS = [
  { hex: '#dc2626', label: 'Red' },
  { hex: '#ea580c', label: 'Orange' },
  { hex: '#ca8a04', label: 'Amber' },
  { hex: '#16a34a', label: 'Green' },
  { hex: '#2563eb', label: 'Blue' },
  { hex: '#7c3aed', label: 'Purple' },
] as const

/**
 * Drawn items selected in a drawing (one, or several with Shift+click): line
 * style, a region's Edit Boundary, detail group, copy into another view or
 * sheet, delete. Each is one kernel command (a batch for several), the same
 * agents send.
 */

const SHAPE_WORD: Record<string, string> = { line: 'detail line', rect: 'rectangle', cloud: 'revision cloud', arc: 'arc', circle: 'circle', polyline: 'polyline', spline: 'spline', region: 'region', component: 'component', repeat: 'repeating detail', batt: 'insulation run', dimension: 'dimension', tag: 'tag', text: 'note' }
const STYLED = new Set(['line', 'rect', 'arc', 'circle', 'polyline', 'spline', 'region'])

function batch(commands: ViewCommand[], label: string): ViewCommand | BatchCommand | null {
  if (commands.length === 0) return null
  return commands.length === 1 && commands[0] ? commands[0] : { type: 'batch_documents', label, commands }
}

export function DetailSelectionProperties({
  items,
  model,
  ownerId,
  canEdit,
  blockedReason,
  send,
  onCleared,
  editingBoundary = false,
  onEditBoundary,
}: {
  items: readonly DrawingItem[]
  model: ModelState
  ownerId: string
  canEdit: boolean
  blockedReason: string
  send: (command: ViewCommand | BatchCommand, label: string) => boolean
  onCleared: () => void
  /** A region's boundary is being sketched right now. */
  editingBoundary?: boolean
  /** Start Edit Boundary on this region. */
  onEditBoundary?: (itemId: string) => void
}) {
  const [groupName, setGroupName] = useState('')
  const [alignGroupName, setAlignGroupName] = useState('')
  const n = items.length
  const first = items[0]
  if (!first) return null
  const what = n === 1 ? (first.component ? (detailComponent(first.component.symbolId)?.name ?? 'Component') : (SHAPE_WORD[first.shape] ?? first.shape)) : `${n} drawn items`
  const styled = items.filter((i) => STYLED.has(i.shape) && !i.fill?.masking)
  const styleIds = new Set(styled.map((i) => detailLineStyleOf(i.lineStyle) ?? 'custom'))
  const styleId = styleIds.size === 1 ? [...styleIds][0] : undefined
  const pinned = items.filter((i) => i.pinned).length
  // Styles are drawn on detail views only. Offer those that draw on every selected item, so no choice blocks a print.
  const owner = model.elements[ownerId]
  // A built-in role style only means something under a profile, so a view without one (another trade's detail) lists
  // it only for an item that already names it.
  const graphicStyles = withModelStatePacks(model, () => {
    if (owner?.kind !== 'view' || owner.viewType !== 'detail') return []
    const profile = graphicsProfileOf(model, owner)
    return [...organizationOf(model).graphicStyleById.values()].filter((s) => {
      const role = s.entry.lineRole
      const supported = !s.builtIn || (profile && role && Object.hasOwn(profile.roleMm, role))
      return (supported || styled.some((i) => i.styleRef === s.id)) && styled.every((i) => undrawnStyleFields(s.entry, `item:detail:${i.shape}`).length === 0)
    })
  })
  const styleRefs = new Set(styled.map((i) => i.styleRef ?? null))
  const styleRef = styleRefs.size === 1 ? [...styleRefs][0] : undefined
  const unavailable = styleRef && !graphicStyles.some((s) => s.id === styleRef)
  const groups = [...new Set(items.flatMap((i) => (i.detailGroup ? [i.detailGroup] : [])))]
  const index = documentIndex(model)
  const ownerItems = index.itemsByOwner.get(ownerId) ?? []
  const textNotes = items.filter((i) => i.shape === 'text')
  const allTextNotes = textNotes.length === n && n > 0
  const allSameOwner = items.every((i) => i.ownerId === ownerId)
  const selectedAlignGroups = [...new Set(textNotes.flatMap((i) => (i.alignGroup ? [i.alignGroup] : [])))]
  const existingViewAlignGroups = [...new Set(ownerItems.flatMap((i) => (!i.deleted && i.shape === 'text' && i.alignGroup ? [i.alignGroup] : [])))].sort()
  // Only offer to delete one complete group. Mixed selections may include unrelated items.
  const wholeDetail = groups.length === 1 && items.every((i) => i.detailGroup === groups[0]) ? expandDetailGroups(ownerItems, items.map((i) => i.id)).items : items
  const targets = [
    ...index.views.filter((v) => !v.deleted && v.id !== ownerId && v.viewType !== 'three_d' && v.viewType !== 'schedule').map((v) => ({ id: v.id as string, label: v.name })),
    ...sheetsByNumber(index.sheets).filter((sh) => !sh.deleted && sh.id !== ownerId).map((sh) => ({ id: sh.id as string, label: `Sheet ${sh.number} ${sh.title}` })),
  ]
  const restyle = (id: DetailLineStyleId) => {
    const base = lineStyleFor(id)
    const command = batch(
      styled.map((i) => ({ type: 'update_drawing_item', itemId: i.id, lineStyle: { ...base, ...(i.lineStyle?.colour ? { colour: i.lineStyle.colour } : {}) } })),
      `Restyle ${styled.length} items`,
    )
    if (command) send(command, 'change the line style')
  }
  const setGraphicStyle = (next: string | null) => {
    const command = batch(
      styled.map((i) => ({
        type: 'update_drawing_item',
        itemId: i.id,
        styleRef: next,
        // A region that took its look from a style needs a fill of its own without one, or it draws grey.
        ...(next === null && i.shape === 'region' && i.styleRef && (!i.fill || i.fill.fromStyle) ? { fill: { pattern: 'solid' as const, grey: 1, ...(i.fill?.boundary === false ? { boundary: false } : {}) } } : {}),
      })),
      `Set the graphic style of ${styled.length} items`,
    )
    if (command) send(command, 'change the graphic style')
  }
  const setLineColour = (colour: string | null) => {
    const command = batch(
      styled.map((i) => {
        const { colour: _prev, ...rest } = i.lineStyle ?? {}
        return { type: 'update_drawing_item', itemId: i.id, lineStyle: colour ? { ...rest, colour } : rest }
      }),
      colour ? `Set line colour on ${styled.length} items` : `Clear line colour on ${styled.length} items`,
    )
    if (command) send(command, colour ? 'change the line colour' : 'clear the line colour')
  }
  const lineColours = new Set(styled.map((i) => i.lineStyle?.colour?.toLowerCase() ?? ''))
  const lineColour = lineColours.size === 1 ? ([...lineColours][0] ?? '') : null
  const regroup = (group: string | null) => {
    const command = batch(
      items.map((i) => ({ type: 'update_drawing_item', itemId: i.id, detailGroup: group })),
      group ? `Group ${n} items` : `Ungroup ${n} items`,
    )
    if (command) send(command, group ? `group as ${group}` : 'ungroup')
  }
  const setNotesAlignGroup = (group: string | null) => {
    if (!allTextNotes || !allSameOwner) {
      toast.error('Notes in an alignment group must be text notes in the same view or sheet.')
      return
    }
    const ok = send(
      { type: 'set_note_align_group', itemIds: textNotes.map((i) => i.id), alignGroup: group, ownerId },
      group ? `align ${textNotes.length} notes as ${group}` : `clear alignment group on ${textNotes.length} notes`,
    )
    if (ok && group) setAlignGroupName('')
  }
  return (
    <div className="flex flex-col gap-3" data-testid="detail-selection">
      <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{what}</span>
      {!canEdit && <span className="text-xs text-muted-foreground">{blockedReason}</span>}
      {n > 1 && <span className="text-xs text-muted-foreground">Shift+click adds or removes items. The Modify tools work on all of them.</span>}
      {pinned > 0 && (
        <span className="text-xs text-muted-foreground" data-testid="detail-pinned">
          {pinned === n ? (n === 1 ? 'Pinned' : 'All pinned') : `${pinned} of ${n} pinned`}: Move, trims, splits and Delete refuse {pinned === 1 ? 'it' : 'them'}. Modify › Unpin frees {pinned === 1 ? 'it' : 'them'}.
        </span>
      )}
      {styled.length > 0 && (
        <Field>
          <FieldLabel htmlFor="detail-line-style">Line style</FieldLabel>
          <Select value={styleId === 'custom' || !styleId ? '' : styleId} onValueChange={(v) => { const style = DETAIL_LINE_STYLES.find((x) => x.id === v); if (style) restyle(style.id) }} disabled={!canEdit}>
            <SelectTrigger id="detail-line-style" size="sm" data-testid="detail-line-style">
              <SelectValue placeholder={styleId === 'custom' ? 'Custom' : 'Mixed'} />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {DETAIL_LINE_STYLES.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {x.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      )}
      {styled.length > 0 && owner?.kind === 'view' && owner.viewType === 'detail' && (graphicStyles.length > 0 || styled.some((i) => i.styleRef)) && (
        <Field>
          <FieldLabel htmlFor="detail-graphic-style">Graphic style</FieldLabel>
          <Select
            value={styleRef === undefined ? '' : styleRef === null ? 'none' : `style:${styleRef}`}
            onValueChange={(value) => {
              if (value === 'none') setGraphicStyle(null)
              else {
                const selected = graphicStyles.find((s) => `style:${s.id}` === value)
                if (selected) setGraphicStyle(selected.id)
              }
            }}
            disabled={!canEdit || styled.some((i) => i.pinned)}
          >
            <SelectTrigger id="detail-graphic-style" size="sm" data-testid="detail-graphic-style">
              <SelectValue placeholder="Mixed" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="none">None</SelectItem>
                {unavailable && <SelectItem value={`style:${styleRef}`} disabled>Unavailable ({styleRef})</SelectItem>}
                {graphicStyles.map((s) => (
                  <SelectItem key={s.id} value={`style:${s.id}`}>
                    {s.entry.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <FieldDescription>A line weight set on an item still wins over its style.</FieldDescription>
        </Field>
      )}
      {styled.length > 0 && (
        <Field>
          <FieldLabel>{n === 1 && first.shape === 'region' ? 'Outline colour' : 'Line colour'}</FieldLabel>
          <div className="flex flex-wrap items-center gap-1.5" data-testid="detail-line-colour">
            <Button
              type="button"
              variant={lineColour === '' ? 'secondary' : 'outline'}
              size="sm"
              className="h-6 px-2 text-xs"
              disabled={!canEdit}
              onClick={() => setLineColour(null)}
              data-testid="detail-line-colour-default"
            >
              Default
            </Button>
            {DRAFTING_COLOURS.map((c) => {
              const active = lineColour === c.hex
              return (
                <button
                  key={c.hex}
                  type="button"
                  title={c.label}
                  aria-label={`Line colour ${c.label}`}
                  aria-pressed={active}
                  disabled={!canEdit}
                  onClick={() => setLineColour(c.hex)}
                  data-testid={`detail-line-colour-${c.label.toLowerCase()}`}
                  className={`h-6 w-6 rounded-sm border transition-transform ${active ? 'scale-110 ring-2 ring-foreground ring-offset-1 ring-offset-background' : 'border-border'}`}
                  style={{ backgroundColor: c.hex }}
                />
              )
            })}
          </div>
        </Field>
      )}
      {n === 1 && first.shape === 'region' && (
        <>
          <Field>
            <FieldLabel htmlFor="detail-region-hatch">Fill pattern</FieldLabel>
            <Select
              value={first.fill?.masking ? 'masking' : first.styleRef && (!first.fill || first.fill.fromStyle) ? '' : (first.fill?.pattern ?? 'diagonal')}
              disabled={!canEdit || first.pinned === true}
              onValueChange={(v) => {
                const nextFill: RegionFill =
                  v === 'masking'
                    ? { pattern: 'solid', grey: 1, masking: true, boundary: false }
                    : {
                        pattern: v as HatchPattern,
                        boundary: first.fill?.boundary ?? true,
                        ...(first.fill?.tone ? { tone: first.fill.tone } : {}),
                        ...(first.fill?.colour ? { colour: first.fill.colour } : {}),
                        ...(first.fill?.spacingMm ? { spacingMm: first.fill.spacingMm } : {}),
                      }
                send({ type: 'update_drawing_item', itemId: first.id, fill: nextFill }, 'change the fill pattern')
              }}
            >
              <SelectTrigger id="detail-region-hatch" size="sm" data-testid="detail-region-hatch">
                <SelectValue placeholder="From the graphic style" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="masking">Masking region (opaque white)</SelectItem>
                  {HATCH_PATTERNS.map((p) => (
                    <SelectItem key={p} value={p}>
                      {REGION_HATCH_LABEL[p]}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          {!first.fill?.masking && (
            <Field>
              <FieldLabel htmlFor="detail-region-tone">Fill tone</FieldLabel>
              <Select
                value={first.fill?.tone ?? 'ink'}
                disabled={!canEdit || first.pinned === true}
                onValueChange={(v) => {
                  const tone = REGION_TONES.find((t) => t === v) ?? 'ink'
                  const base: RegionFill = first.fill ?? { pattern: 'diagonal' }
                  const { tone: _prev, ...rest } = base
                  const nextFill: RegionFill = tone === 'ink' ? rest : { ...rest, tone }
                  send({ type: 'update_drawing_item', itemId: first.id, fill: nextFill }, 'change the fill tone')
                }}
              >
                <SelectTrigger id="detail-region-tone" size="sm" data-testid="detail-region-tone">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {REGION_TONES.map((t) => (
                      <SelectItem key={t} value={t}>
                        {REGION_TONE_LABEL[t]}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          )}
          {!first.fill?.masking && (
            <Field>
              <FieldLabel>Fill / hatch colour</FieldLabel>
              <div className="flex flex-wrap items-center gap-1.5" data-testid="detail-region-colour">
                <Button
                  type="button"
                  variant={!first.fill?.colour ? 'secondary' : 'outline'}
                  size="sm"
                  className="h-6 px-2 text-xs"
                  disabled={!canEdit || first.pinned === true}
                  onClick={() => {
                    const base: RegionFill = first.fill ?? { pattern: 'diagonal' }
                    const { colour: _prev, ...rest } = base
                    send({ type: 'update_drawing_item', itemId: first.id, fill: rest }, 'clear the fill colour')
                  }}
                  data-testid="detail-region-colour-default"
                >
                  Default
                </Button>
                {DRAFTING_COLOURS.map((c) => {
                  const active = first.fill?.colour?.toLowerCase() === c.hex
                  return (
                    <button
                      key={c.hex}
                      type="button"
                      title={c.label}
                      aria-label={`Fill colour ${c.label}`}
                      aria-pressed={active}
                      disabled={!canEdit || first.pinned === true}
                      onClick={() => {
                        const base: RegionFill = first.fill ?? { pattern: 'diagonal' }
                        send({ type: 'update_drawing_item', itemId: first.id, fill: { ...base, colour: c.hex } }, 'change the fill colour')
                      }}
                      data-testid={`detail-region-colour-${c.label.toLowerCase()}`}
                      className={`h-6 w-6 rounded-sm border transition-transform ${active ? 'scale-110 ring-2 ring-foreground ring-offset-1 ring-offset-background' : 'border-border'}`}
                      style={{ backgroundColor: c.hex }}
                    />
                  )
                })}
              </div>
            </Field>
          )}
          {!first.fill?.masking && (
            <Field orientation="horizontal">
              <FieldLabel htmlFor="detail-region-boundary">Show boundary lines</FieldLabel>
              <Switch
                id="detail-region-boundary"
                checked={first.fill?.boundary !== false}
                disabled={!canEdit || first.pinned === true}
                onCheckedChange={(checked) => {
                  const base: RegionFill = first.fill ?? { pattern: 'diagonal' }
                  send({ type: 'update_drawing_item', itemId: first.id, fill: { ...base, boundary: checked } }, checked ? 'show region boundary' : 'hide region boundary')
                }}
                data-testid="detail-region-boundary"
              />
            </Field>
          )}
        </>
      )}
      {n === 1 && first.shape === 'region' && onEditBoundary && (
        <Field>
          <Button variant="outline" size="sm" disabled={!canEdit || editingBoundary || first.pinned === true} onClick={() => onEditBoundary(first.id)} data-testid="detail-edit-boundary">
            Edit boundary
          </Button>
          <FieldDescription>{!canEdit ? blockedReason : first.pinned ? 'Unpin it first (Modify › Unpin).' : editingBoundary ? 'Finish or cancel the edit in the bar over the drawing.' : 'Drag its corners, add or remove corners, then Finish (Enter) or Cancel (Esc).'}</FieldDescription>
        </Field>
      )}
      {allTextNotes && (
        <Field data-testid="multi-note-align-group">
          <FieldLabel htmlFor="multi-note-align-group-input">Note alignment group</FieldLabel>
          {!allSameOwner ? (
            <span className="text-xs text-danger-600" data-testid="multi-note-align-cross-view-refusal">
              Selected notes span different views. Select notes from one view at a time to assign an alignment group.
            </span>
          ) : (
            <>
              {selectedAlignGroups.length > 0 && (
                <div className="flex items-center gap-2">
                  <span className="flex-1 text-sm" data-testid="multi-note-align-group-name">
                    {selectedAlignGroups.join(', ')}
                  </span>
                  <Button variant="outline" size="sm" disabled={!canEdit} onClick={() => setNotesAlignGroup(null)} data-testid="multi-note-align-group-clear">
                    Remove
                  </Button>
                </div>
              )}
              <div className="flex items-center gap-2">
                <Input
                  id="multi-note-align-group-input"
                  value={alignGroupName}
                  placeholder="e.g. general-notes"
                  onChange={(e) => setAlignGroupName(e.target.value)}
                  className="h-8"
                  disabled={!canEdit}
                  data-testid="multi-note-align-group-input"
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!canEdit || !alignGroupName.trim()}
                  onClick={() => setNotesAlignGroup(alignGroupName.trim())}
                  data-testid="multi-note-align-group-apply"
                >
                  Align
                </Button>
              </div>
              {existingViewAlignGroups.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {existingViewAlignGroups.map((g) => (
                    <Button
                      key={g}
                      type="button"
                      variant={selectedAlignGroups.length === 1 && selectedAlignGroups[0] === g ? 'secondary' : 'outline'}
                      size="sm"
                      className="h-6 px-2 text-xs"
                      disabled={!canEdit}
                      onClick={() => setNotesAlignGroup(g)}
                      data-testid={`multi-note-align-group-pick-${g}`}
                    >
                      {g}
                    </Button>
                  ))}
                </div>
              )}
              <FieldDescription>Aligns wrapped lines of these notes to their widest marker in this view while keeping each note independently editable.</FieldDescription>
            </>
          )}
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="detail-group">Detail group</FieldLabel>
        {groups.length > 0 ? (
          <div className="flex items-center gap-2">
            <span className="flex-1 text-sm" data-testid="detail-group-name">
              {groups.join(', ')}
            </span>
            <Button variant="outline" size="sm" disabled={!canEdit} onClick={() => regroup(null)} data-testid="detail-ungroup">
              Ungroup
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Input id="detail-group" value={groupName} placeholder="e.g. Hanger" onChange={(e) => setGroupName(e.target.value)} className="h-8" disabled={!canEdit} />
            <Button variant="outline" size="sm" disabled={!canEdit || !groupName.trim()} onClick={() => regroup(groupName.trim())} data-testid="detail-group-apply">
              Group
            </Button>
          </div>
        )}
        <FieldDescription>Grouped items select, move and copy together.</FieldDescription>
      </Field>
      {targets.length > 0 && (
        <Field>
          <FieldLabel htmlFor="detail-copy-to">Copy into</FieldLabel>
          <Select
            value=""
            disabled={!canEdit}
            onValueChange={(to) => {
              const target = targets.find((t) => t.id === to)
              if (target && send({ type: 'copy_drawing_items', itemIds: items.map((i) => i.id), toOwnerId: to, offset: { x: 0, y: 0 }, idPrefix: newId('cp') }, `copy into ${target.label}`)) toastCopied(target.label, n)
            }}
          >
            <SelectTrigger id="detail-copy-to" size="sm" data-testid="detail-copy-to">
              <SelectValue placeholder="Another view or sheet…" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {targets.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <FieldDescription>Copies keep their place; dimensions between copied items follow the copies.</FieldDescription>
        </Field>
      )}
      <Button
        variant="outline"
        size="sm"
        className="text-danger-600"
        disabled={!canEdit}
        onClick={() => {
          const command = batch(items.map((i) => ({ type: 'delete_drawing_item', itemId: i.id })), `Delete ${n} items`)
          if (command && send(command, 'delete')) onCleared()
        }}
        data-testid="detail-delete"
      >
        Delete
      </Button>
      {wholeDetail.length > n && (
        <Button
          variant="outline"
          size="sm"
          className="text-danger-600"
          disabled={!canEdit || wholeDetail.some((i) => i.pinned)}
          onClick={() => {
            const command = batch(wholeDetail.map((i) => ({ type: 'delete_drawing_item', itemId: i.id })), `Delete the whole detail (${wholeDetail.length} items)`)
            if (command && send(command, 'delete the whole detail')) onCleared()
          }}
          data-testid="detail-delete-whole"
        >
          Delete whole detail ({wholeDetail.length} items)
        </Button>
      )}
      <span className="text-xs text-muted-foreground">Delete key also removes them. Ctrl+Z brings them back.</span>
    </div>
  )
}

function toastCopied(label: string, n: number) {
  toast.success(`Copied ${n} item${n === 1 ? '' : 's'} into ${label}. Open it from the Views and sheets panel.`)
}
