import { fireEvent, render, screen } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { demandProfileEntryOf, type DemandProfileEntry } from '@permitzip/bim-pack-electrical'
import { contentHashOf, type DemandProfileItem } from '@permitzip/bim-library'
import { referenceBuilding } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { newDraft, entryOfDraft } from '../src/editor/electrical/demand-profile-form'
import { FirmDemandProfiles } from '../src/editor/electrical/FirmDemandProfiles'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'

beforeAll(() => installFirstPartyAddOns())

const override = { line: 'lighting', rule: { kind: 'full' }, reason: 'Synthetic test' }
const item: DemandProfileItem = {
  id: 'firm:demand:lab', key: 'firm.lab', revision: 3, name: 'Firm lighting', trade: 'electrical', edition: '2023',
  profile: { id: 'firm.lab', label: 'Test lighting', version: '1', base: 'nec-2023', overrides: [override] },
  facts: { floor_area: 120 },
}

function browse(items: unknown[]) {
  const b = referenceBuilding()
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost/sync' })
  const listOfType = jest.fn(async () => jsonAnswer({ items }))
  const connected = { ...host, data: { ...host.data, firmLibrary: { ...host.data.firmLibrary!, listOfType } } }
  const copy = jest.fn((entry: DemandProfileEntry) => b.ok({ type: 'save_catalog_entry', entry }))
  const ui = () => <EditorHostProvider host={connected}><FirmDemandProfiles model={b.head} copy={copy} /></EditorHostProvider>
  const view = render(ui())
  expect(listOfType).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Browse firm demand profiles' }))
  expect(listOfType).toHaveBeenCalledWith({ scope: 'firm', type: 'demand_profile' })
  return { b, copy, refresh: () => view.rerender(ui()) }
}

test('copy retains the source revision, hash and facts and cannot replace an existing record', async () => {
  const { b, copy, refresh } = browse([item, { ...item, trade: 'plumbing' }, { ...item, deprecated: true }])
  const button = await screen.findByRole('button', { name: 'Copy firm.lab to project' })
  fireEvent.click(button)
  refresh()
  const library = { id: item.id, revision: item.revision, contentHash: contentHashOf({ type: 'demand_profile', body: item }) }
  expect(demandProfileEntryOf(b.head.elements, item.key)).toMatchObject({ library, facts: item.facts, profile: item.profile })
  expect(button).toBeDisabled()
  const draft = { ...newDraft(b.head, '2023'), id: item.key.toUpperCase(), label: 'Another profile' }
  expect(entryOfDraft(b.head, draft, null)).toMatch(/already in this project/)
  fireEvent.click(button)
  expect(copy).toHaveBeenCalledTimes(1)
  b.valid()
})

test('a duplicate override, bad hash or summary gives a refusal, and a missing base cannot be copied', async () => {
  const { copy } = browse([
    { ...item, profile: { ...item.profile, overrides: [override, override] } },
    { ...item, contentHash: 'sha256:' + '0'.repeat(64) },
    { key: item.key, revision: 3 },
    { ...item, profile: { ...item.profile, base: 'absent' } },
  ])
  const button = await screen.findByRole('button', { name: 'Copy firm.lab to project' })
  expect(button).toBeDisabled()
  expect(screen.getByText(/absent/)).toBeVisible()
  expect(screen.getByText(/content hash/)).toBeVisible()
  expect(screen.getByText(/incomplete/)).toBeVisible()
  expect(screen.getByText(/lighting/i, { selector: '[role="alert"]' })).toBeVisible()
  expect(copy).not.toHaveBeenCalled()
})
