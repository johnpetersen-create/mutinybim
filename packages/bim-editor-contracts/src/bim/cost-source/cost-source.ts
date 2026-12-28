import {
  compareCostSources,
  priceTakeoff,
  type BidLevelingComparison,
  type CostRate,
  type CostRateBreakdown,
  type CostSourceDef,
  type ModelState,
  type PricedTakeoff,
} from "@permitzip/bim-kernel"
import type { PriceBookRateBreakdown, ReadablePriceBook } from "./types"

/**
 * Host price book as a kernel cost source (`kernel.cost_source` v1/v2),
 * contributed to the reader's process only. Nothing is written to the model.
 */

/** Source ids are per book and never reused, so two books never collide. */
export function priceBookSourceId(bookId: string): string {
  // oss-clean: legacy-host-id: source ids already stored on models; a host-supplied prefix replaces this in a later change.
  return `polygnotos.price_book.${bookId}`
}

function toKernelBreakdown(bd: PriceBookRateBreakdown, currency: string): CostRateBreakdown {
  return {
    ...(bd.materialMinor !== undefined ? { material: { minor: bd.materialMinor, currency } } : {}),
    ...(bd.laborHoursPerUnit !== undefined && bd.laborRateMinor !== undefined
      ? {
          labor: {
            hoursPerUnit: bd.laborHoursPerUnit,
            ratePerHour: { minor: bd.laborRateMinor, currency },
            ...(bd.crew ? { crew: bd.crew } : {}),
          },
        }
      : {}),
    ...(bd.equipmentMinor !== undefined ? { equipment: { minor: bd.equipmentMinor, currency } } : {}),
    ...(bd.subcontractMinor !== undefined ? { subcontract: { minor: bd.subcontractMinor, currency } } : {}),
    ...(bd.indirectPct !== undefined ? { indirectPct: bd.indirectPct } : {}),
    ...(bd.markupPct !== undefined ? { markupPct: bd.markupPct } : {}),
  }
}

export function priceBookCostSource(readable: ReadablePriceBook): CostSourceDef {
  const { book, rates, readerCompany } = readable
  const ownerId = book.owner.organizationId
  const ownerLabel = book.owner.name ?? "Another company"
  const snapshot: readonly CostRate[] = Object.freeze(
    rates.map((r) => ({
      classification: { system: r.system, code: r.code },
      ...(r.stageId !== null ? { stageId: r.stageId } : {}),
      ...(r.typeKey !== null ? { typeId: r.typeKey } : {}),
      ...(r.classId ? { classId: r.classId } : {}),
      ...(r.work ? { work: r.work } : {}),
      unitRate: { minor: r.unitRateMinor, currency: book.currency },
      ...(r.breakdown ? { breakdown: toKernelBreakdown(r.breakdown, book.currency) } : {}),
      ...(r.description ? { description: r.description } : {}),
      measure: r.measure,
      per: r.unit,
      provenance: { ownedBy: { party: ownerId }, source: book.name, date: book.effectiveDate },
    })),
  )
  const sharedReader = readerCompany.organizationId !== ownerId
  return {
    id: priceBookSourceId(book.id),
    party: { kind: "company", id: ownerId, label: ownerLabel },
    basis: book.basis,
    ...(book.basisLevel ? { basisLevel: book.basisLevel } : {}),
    currency: book.currency,
    effectiveDate: book.effectiveDate,
    visibility: sharedReader ? { kind: "shared_with", parties: [readerCompany.organizationId] } : { kind: "party_only" },
    rates: () => snapshot,
  }
}

/** Price the model's takeoff with one readable book, as the company the reader reads it as: one phase's work, or every phase after Existing. Nothing is written anywhere. */
export function priceWithBook(model: ModelState, readable: ReadablePriceBook, phaseId?: string): PricedTakeoff {
  const source = priceBookCostSource(readable)
  return priceTakeoff(model, source.id, readable.readerCompany.organizationId, { sources: [source], phaseId })
}

/** Hot-swap and level 2+ readable price books (e.g. Engineer's Estimate vs. GC Bid A vs. GC Bid B) against the live model. */
export function comparePriceBooks(model: ModelState, readables: readonly ReadablePriceBook[], referenceBookId?: string, phaseId?: string): BidLevelingComparison {
  const first = readables[0]
  if (!first) throw new Error("Select at least one price book to compare.")
  const reader = first.readerCompany.organizationId
  const sources = readables.map((r) => {
    const s = priceBookCostSource(r)
    // Allow the browser reader to compare every book they were granted read access to.
    return s.party.id === reader ? s : { ...s, visibility: { kind: "shared_with" as const, parties: [reader] } }
  })
  const sourceIds = sources.map((s) => s.id)
  const referenceSourceId = referenceBookId ? priceBookSourceId(referenceBookId) : sourceIds[0]
  return compareCostSources(model, sourceIds, reader, { sources, referenceSourceId, phaseId })
}
