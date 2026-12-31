import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { asElementId, type BimElement, type ModelState } from '@permitzip/bim-kernel'
import { levelRecord, modelOf } from '../../bim-kernel/__tests__/q7-fixtures'
import { priceWithBook } from '../src/contracts/bim/cost-source/cost-source'
import type { PriceBookRate, ReadablePriceBook } from '../src/contracts/bim/cost-source/types'
import { PricedTable } from '../src/editor/schedules/PriceWith'

/** Price with on fittings: each size and type is its own row, so each row says which one it is. */

const IN = 25.4
const record = (r: unknown) => r as BimElement
const base = { version: 1, authoredRev: {}, systemId: asElementId('sys'), levelId: asElementId('lvl-1') }
const elbow = (id: string, inches: number, extra: Record<string, unknown> = {}) => {
  const port = (portId: string) => ({ id: portId, position: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 }, size: { shape: 'pipe', nominalMm: inches * IN, material: 'copper' } })
  return record({ ...base, id, kind: 'run_fitting', fittingType: 'elbow', label: 'elbow', domain: 'pipe', family: 'pipe.water.elbow_90', angleDeg: 90, position: { x: 0, y: 0, z: 0 }, ports: [port('a'), port('b')], ...extra })
}
const model: ModelState = modelOf([
  levelRecord(),
  record({ ...base, id: 'sys', kind: 'mep_system', name: 'Cold water', systemKind: 'domestic_cold_water', domain: 'pipe' }),
  elbow('coded', 2, { classification: [{ system: 'firm:codes', code: 'F1' }] }),
  elbow('small', 1),
  elbow('large', 3),
])
const rate: PriceBookRate = { system: 'firm:codes', code: 'F1', stageId: null, typeKey: null, measure: 'qto.count', unit: 'ea', unitRateMinor: 4_500, description: null }
const book: ReadablePriceBook = {
  book: { id: 'b1', name: 'Test book', basis: 'estimate', currency: 'USD', effectiveDate: '2026-12-01', notes: null, owner: { organizationId: 'org', name: 'Test Co' }, mine: true, sharedOnProjects: [], updatedAt: '2026-12-01T00:00:00Z' },
  rates: [rate],
  readerCompany: { organizationId: 'org', name: 'Test Co' },
}

it('names the size and type of priced and unpriced fittings', () => {
  installFirstPartyAddOns()
  render(<PricedTable model={model} readable={book} priced={priceWithBook(model, book)} />)
  expect(screen.getByTestId('price-with-line')).toHaveTextContent(/2" copper.*elbow/)
  expect(screen.getByTestId('price-with-total')).toHaveTextContent('$45.00')
  const missing = screen.getAllByTestId('price-with-no-price').map((row) => row.textContent ?? '')
  expect(missing).toHaveLength(2)
  expect(missing.filter((text) => /1" copper.*elbow/.test(text))).toHaveLength(1)
  expect(missing.filter((text) => /3" copper.*elbow/.test(text))).toHaveLength(1)
})
