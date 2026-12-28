import type { Command, ElementId, OccupantsApprovalStatus, OccupantsBasisSource, SpaceOccupancy } from '@permitzip/bim-kernel'

/** What the People dialog holds while someone types. */
export interface OccupancyDraft {
  readonly people: string
  readonly source: OccupantsBasisSource
  readonly justification: string
  readonly reference: string
  readonly approval: OccupantsApprovalStatus
  readonly by: string
  readonly date: string
}

export function occupancyDraft(o: SpaceOccupancy): OccupancyDraft {
  const { basis } = o
  return {
    people: o.designPeople === null ? '' : String(o.designPeople),
    source: basis?.source ?? 'owner_count',
    justification: basis?.justification ?? '',
    reference: basis?.reference ?? '',
    // What is recorded, so saving another field never rewrites an approval that lapsed.
    approval: basis?.approval?.status === 'approved' ? 'approved' : o.approval,
    by: basis?.approval?.by ?? '',
    date: basis?.approval?.date ?? '',
  }
}

/** Whether the form still holds the approval on record, so saving it records nothing new. */
export function sameApproval(o: SpaceOccupancy, d: OccupancyDraft): boolean {
  const a = o.basis?.approval
  return a?.status === 'approved' && d.approval === 'approved' && (a.by ?? '') === d.by.trim() && (a.date ?? '') === d.date
}

/** The one edit that saves the count with its reason, or what is missing, in words. */
export function occupancyCommand(spaceId: ElementId, d: OccupancyDraft): Command | string {
  const people = d.people.trim()
  const occupants = Number(people)
  if (people === '' || !Number.isInteger(occupants) || occupants < 0) return 'The design count is a whole number of people.'
  const justification = d.justification.trim()
  if (justification === '') return 'Say why this count stands. The justification prints with the ventilation table.'
  const reference = d.reference.trim()
  const by = d.by.trim()
  if (d.approval === 'approved' && by === '') return 'Say who approved it.'
  return {
    type: 'edit_space',
    spaceId,
    occupants,
    occupantsBasis: {
      source: d.source,
      justification,
      ...(reference ? { reference } : {}),
      approval: { status: d.approval, ...(by ? { by } : {}), ...(d.date ? { date: d.date } : {}) },
    },
  }
}
