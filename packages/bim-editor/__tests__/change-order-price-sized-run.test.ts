/**
 * @jest-environment node
 *
 * #779 on the Showcase: removing the 4" Sch 40 chilled-water header
 * `show-hall-supply-s1` (CSI 23 64 26) gives a sized row,
 * `code:firm:csi_2018:23 64 26|4" Sch 40 steel`. Priced with the Showcase's
 * engineer's estimate (23 64 26 at $320/ft), the change is -15 ft × $320 =
 * -$4,800.00, the way the change order's "Price with" reads it.
 *
 * Fails on main: the row lands in `noRate` and the change prices at $0.
 */
import { priceQuantityDeltas, quantityDeltasBetween } from '@permitzip/bim-kernel'
import { PackSet } from '@permitzip/bim-kernel/packs'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { priceBooksApiFrom } from '../src/contracts/bim/cost-source/client'
import { priceBookCostSource } from '../src/contracts/bim/cost-source/cost-source'
import { createLocalDataHost } from '../src/host/local-data'

const HEADER = 'show-hall-supply-s1'

it('prices removing the Showcase chilled-water header at the code rate', async () => {
  installFirstPartyAddOns()
  const before = createShowcaseDemoModel('showcase-779')
  const after = Object.fromEntries(Object.entries(before.elements).filter(([id]) => id !== HEADER))
  const deltas = quantityDeltasBetween(before.elements, after, [HEADER], { system: 'firm:csi_2018' })
  expect(deltas.map((d) => d.group)).toEqual(['code:firm:csi_2018:23 64 26|4" Sch 40 steel'])

  const books = priceBooksApiFrom(createLocalDataHost(undefined, undefined, { showcaseSeed: true }).costSource)
  const readable = await books.read('campus-ref-2026', 'showcase-demo')
  const source = priceBookCostSource(readable)
  const priced = priceQuantityDeltas(deltas, PackSet.create([]), source.id, readable.readerCompany.organizationId, [source])

  expect(priced.noRate).toEqual([])
  expect(priced.coverage.status).toBe('complete')
  expect(priced.total).toEqual({ minor: -480_000, currency: 'USD' })
})
