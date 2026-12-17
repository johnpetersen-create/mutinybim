import {
  evaluateFormSchedule, fieldProviderRegistry, linkAdapterId, parseFieldTemplate,
  type Command, type FormGrid, type FormScheduleDefinition, type ModelState,
} from '@permitzip/bim-kernel'
import { planFieldEdit } from '@permitzip/bim-kernel/schedules'
import { electricalLinkDesign, panelSchedule, parseLoadClass, type PanelSlot } from '@permitzip/bim-pack-electrical'
import { toSI } from '@permitzip/bim-units'

// A slot grid is immutable for the evaluated body. Share the panel lookup across its cells.
const slotsForGrid = new WeakMap<FormGrid, readonly PanelSlot[]>()

/** Bind a printed cell to the live circuit and its field writer, never to displayed text. */
export function distributionCell(model: ModelState, form: FormScheduleDefinition, row: number, col: number) {
  if ((form.kind !== 'panel' && form.kind !== 'switchboard') || !form.elementId) return null
  const { grid } = evaluateFormSchedule(model, form)
  const ids = grid.rowIds[row]
  if (!ids?.length || grid.rows[row]?.[col] === undefined) return null
  const body = form.template.body
  const right = grid.splitAt !== null && col >= grid.splitAt
  // The second half mirrors both the template and the optional phase columns.
  const column = body.columns[right ? grid.headings.length - 1 - col : col]
  if (!column) return null
  const parsed = parseFieldTemplate(column.value.trim())
  if (!parsed.ok || parsed.parts.length !== 1 || parsed.parts[0]?.kind !== 'field') return null
  const path = parsed.parts[0].path.trim()
  const field = fieldProviderRegistry().field('mep.service_link', path === 'type' ? 'feeder_type' : path)
  const writer = field?.writer
  if (!field || writer?.kind !== 'command' || writer.command !== 'edit_service_link') return null

  let linkId = ids.length === 1 ? ids[0] : undefined
  if (body.layout === 'slots') {
    let slots = slotsForGrid.get(grid)
    if (!slots) {
      slots = panelSchedule(model.elements, form.elementId)?.slots ?? []
      slotsForGrid.set(grid, slots)
    }
    const slot = slots[row * 2 + (right ? 1 : 0)]
    if (!slot?.first) return null
    linkId = slot.circuit?.linkId
  }
  if (!linkId || !ids.includes(linkId)) return null
  const link = model.elements[linkId]
  if (link?.kind !== 'service_link' || link.source.elementId !== form.elementId || linkAdapterId(link) !== 'electrical') return null

  // Empty descriptions, overrides and classes can have computed display defaults.
  // Start edits with only what the engineer actually entered.
  const design = electricalLinkDesign(link)
  const raw: Readonly<Record<string, string | number | undefined>> = {
    description: link.description,
    'electrical.ratingA': design?.ratingA,
    'electrical.lengthFt': design?.lengthFt,
    'electrical.feederType': design?.feederType,
    'electrical.loadClass': design?.loadClass,
  }
  if (!Object.hasOwn(raw, writer.argument)) return null
  const rawValue = String(raw[writer.argument] ?? '')
  const unit = field.unit === 'A' || field.unit === 'ft' ? field.unit : null
  if (field.valueType === 'quantity' && !unit) return null
  return {
    source: JSON.stringify([link.id, writer.argument]),
    rawValue,
    hint: unit ? `${field.label} (${unit})` : field.label,
    command(draft: string): Command | string {
      const text = draft.trim()
      // A description is cleared with an empty string. Electrical overrides use null.
      if (!text && writer.argument === 'description') return { type: 'edit_service_link', linkId: link.id, description: '' }
      if (text && writer.argument === 'electrical.loadClass' && !parseLoadClass(text)) return 'Choose a recognized electrical load class.'
      if (text && unit && (!/^\d*\.?\d+$/.test(text) || !Number.isFinite(Number(text)) || Number(text) <= 0)) {
        return `Enter a positive ${field.label.toLowerCase()} in ${unit}, or clear the cell.`
      }
      const plan = planFieldEdit(model.elements, [link], {
        label: field.label, writer: { scope: 'instance' }, target: writer,
        ...(unit ? { valueType: 'quantity', unit } : { valueType: 'text' }),
      }, text && unit ? toSI(Number(text), unit) : text)
      return plan.ok ? plan.commands[0] ?? 'No change to this circuit.' : plan.reason
    },
  }
}
