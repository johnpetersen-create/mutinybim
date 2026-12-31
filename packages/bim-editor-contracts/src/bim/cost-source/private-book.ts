// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod'
import { COST_SOURCE_POINT, measureDefs, priceTakeoff, type CostRate, type CostSourceDef, type ModelState } from '@permitzip/bim-kernel'
import { activePackSet, modelPackSet } from '@permitzip/bim-kernel/packs'
import { isCurrencyCode, isKind, unitAllowed } from '@permitzip/bim-units'

const text = z.string().min(1).max(512).regex(/^[^\p{Cc}]+$/u).refine((s) => s.trim() === s)
const currency = z.string().refine(isCurrencyCode)
const money = z.strictObject({ minor: z.int().nonnegative(), currency })
const percent = z.number().min(0).max(100)

// Refuse unknown keys in a book. Ignoring a misspelled filter can widen the priced scope.
const rate: z.ZodType<CostRate> = z.strictObject({
  classification: z.strictObject({ system: text, code: text }).optional(),
  classId: text.optional(),
  groupKey: text.optional(),
  typeId: text.optional(),
  sizeGroup: text.optional(),
  systemId: text.optional(),
  systemKind: text.optional(),
  stageId: text.optional(),
  work: z.literal('demolition').optional(),
  measure: text.refine((key) => key.startsWith('qto.')),
  per: text,
  unitRate: money,
  description: text.optional(),
  provenance: z.strictObject({
    ownedBy: z.strictObject({ party: text, person: text.optional() }),
    source: text,
    date: z.union([z.iso.date(), z.iso.datetime({ offset: true })]),
  }),
  breakdown: z.strictObject({
    material: money.optional(),
    labor: z.strictObject({
      hoursPerUnit: z.number().min(0).max(1_000_000),
      ratePerHour: money,
      crew: text.optional(),
    }).optional(),
    equipment: money.optional(),
    subcontract: money.optional(),
    indirectPct: percent.optional(),
    markupPct: percent.optional(),
  }).optional(),
}).refine((r) => !!(r.classification || r.classId || r.groupKey || r.typeId || r.sizeGroup || r.systemId || r.systemKind))

export const privatePriceBook = z.strictObject({
  name: text,
  currency,
  effectiveDate: z.iso.date(),
  phaseId: text.optional(),
  rates: z.array(rate).min(1).max(5000),
}).superRefine((book, ctx) => {
  const seen = new Set<string>()
  const systems = new Set<string>()
  for (const [i, r] of book.rates.entries()) {
    const b = r.breakdown
    const amounts = [r.unitRate, b?.material, b?.labor?.ratePerHour, b?.equipment, b?.subcontract]
    const fail = (message: string) => ctx.addIssue({ code: 'custom', path: ['rates', i], message })
    if (amounts.some((value) => value && value.currency !== book.currency))
      return fail('Use the book currency for every amount.')
    // Each classification system requires a separate takeoff.
    if (r.classification && systems.add(r.classification.system).size > 8)
      return fail('Use at most eight classification systems per book.')
    const key = JSON.stringify([r.classification, r.classId, r.typeId, r.groupKey, r.stageId, r.sizeGroup,
      r.systemId, r.systemKind, r.work, r.measure])
    if (seen.has(key)) return fail('Keep one price for each selector and measure.')
    seen.add(key)
  }
})

export type PrivatePriceBook = z.infer<typeof privatePriceBook>
export const privateEstimateAnswer = z.looseObject({ revision: text, book: privatePriceBook.nullable() })

/** Check the model's active packs, including any measures contributed by add-ons. */
export function privateBookUnitError(modelId: string, book: PrivatePriceBook): string | undefined {
  const packs = modelPackSet(modelId) ?? activePackSet()
  const measures = measureDefs(packs)
  for (const [i, rate] of book.rates.entries()) {
    const def = measures.get(rate.measure)
    if (!def || !isKind(def.kind) || !unitAllowed(def.kind, rate.per))
      return `Check rate ${i + 1}. Use a model takeoff measure and a compatible unit, such as qto.length and ft.`
  }
  return undefined
}

/** The private book supplies data only. It cannot name a host book, establish access or grant visibility. */
export function pricePrivateBook(model: ModelState, book: PrivatePriceBook) {
  const packs = modelPackSet(model.modelId) ?? activePackSet()
  const issue = privateBookUnitError(model.modelId, book)
  if (issue) return issue
  const source: CostSourceDef = {
    id: 'editor.local_price_book',
    party: { kind: 'estimator', id: 'editor.local_reader', label: book.name },
    basis: 'estimate',
    currency: book.currency,
    effectiveDate: book.effectiveDate,
    visibility: { kind: 'party_only' },
    rates: () => book.rates,
  }
  if (packs.packItems(COST_SOURCE_POINT).some((entry) => entry.id === source.id))
    return 'A model add-on uses the local price book ID. Remove the conflict before pricing.'
  return priceTakeoff(model, source.id, source.party.id, { sources: [source], phaseId: book.phaseId })
}
