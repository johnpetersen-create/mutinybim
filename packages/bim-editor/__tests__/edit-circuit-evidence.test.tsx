import { render, screen } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { CONNECTED_LOAD_ONLY, ElectricalLoadEngine } from '@permitzip/bim-pack-electrical'
import { referenceDistribution } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { EditCircuitDialog } from '../src/editor/electrical/EditCircuitDialog'

beforeAll(() => installFirstPartyAddOns())

test('Edit circuit and the panel findings distinguish a recorded zero from a missing load', () => {
  const b = referenceDistribution()
  b.place('zero', 'receptacle', { voltage: 120, load_va: 0 })
  b.place('unknown', 'receptacle', { voltage: 120 })
  b.ok({ type: 'create_service_link', linkId: 'branch', sourceId: 'l1', members: [{ elementId: 'zero' }, { elementId: 'unknown' }] })
  render(<EditCircuitDialog model={b.head} linkId="branch" submit={() => null} onClose={() => undefined} />)
  expect(screen.getByText(/connected load unknown/)).toBeVisible()
  expect(screen.getByText('0 VA')).toBeVisible()
  expect(screen.getByText('no load set')).toBeVisible()
  const report = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY).report(b.head, 'l1')
  expect(report?.findings.find((f) => f.kind === 'no_load')?.elementIds).toEqual(['unknown'])
})
