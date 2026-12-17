import { commandSchema, builtinFormTemplate, evaluateFormSchedule, withUpgradePolicy } from '@permitzip/bim-kernel'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { demandProfileEntryOf } from '@permitzip/bim-pack-electrical'
import { referenceBuilding, referenceDistribution } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { baseChoices, baseLines, draftOf, entryOfDraft, newDraft, rebase } from '../src/editor/electrical/demand-profile-form'
import { panelDemandStatus } from '../src/editor/electrical/PanelDemandForm'

beforeAll(() => installFirstPartyAddOns())

// Every figure here is made up for the test: a firm's own decision, not a code value.
test('the form saves a derived profile a schedule can use, and reads it back', () => {
  const b = referenceBuilding()
  const blank = newDraft(b.head, '2023')
  expect(blank.base).toBe('nec-2023')
  expect(baseChoices(b.head, '2023').map((c) => c.value)).toContain('nec-2023-hospital')
  expect(baseChoices(b.head, '2023').every((c) => c.value.startsWith('nec-2023'))).toBe(true)
  const lighting = blank.lines.find((l) => l.kind === 'class')!
  const adder = blank.lines.find((l) => l.kind === 'adder')!
  expect(blank.lines.some((l) => l.kind === 'fixed')).toBe(true)

  expect(entryOfDraft(b.head, blank, null)).toMatch(/Give the profile a name/)
  expect(entryOfDraft(b.head, { ...blank, id: 'nec-2023', label: 'x' }, null)).toMatch(/name of a code method/)
  expect(entryOfDraft(b.head, { ...blank, id: 'NEC-2023', label: 'x' }, null)).toMatch(/name of a code method/)
  const named = { ...blank, id: 'project.h1', label: 'Project profile for H1', by: 'A. Tester' }
  const noReason = { ...named, lines: named.lines.map((l) => (l.key === lighting.key ? { ...l, change: 'percent' as const, percent: '90' } : l)) }
  expect(entryOfDraft(b.head, noReason, null)).toMatch(/give the reason/)
  const bad = { ...noReason, lines: noReason.lines.map((l) => (l.key === lighting.key ? { ...l, percent: 'ninety', reason: 'test' } : l)) }
  expect(entryOfDraft(b.head, bad, null)).toMatch(/percent from 0 to 1000/)

  const good = {
    ...named,
    lines: named.lines.map((l) => (l.key === lighting.key ? { ...l, change: 'percent' as const, percent: '90', reason: 'Made-up test reason' } : l.key === adder.key ? { ...l, change: 'percent' as const, percent: '30', reason: 'Made-up adder reason' } : l)),
  }
  const entry = entryOfDraft(b.head, good, null)
  if (typeof entry === 'string') throw new Error(entry)
  expect(entry.profile).toMatchObject({ id: 'project.h1', base: 'nec-2023', overrides: [{ line: lighting.key, rule: { kind: 'factor', factor: 0.9 }, reason: 'Made-up test reason', by: 'A. Tester' }, { line: adder.key, factor: 0.3 }] })
  expect(commandSchema.safeParse({ type: 'save_catalog_entry', entry }).success).toBe(true)
  b.ok({ type: 'save_catalog_entry', entry })

  const saved = demandProfileEntryOf(b.head.elements, 'project.h1')!
  const again = draftOf(b.head, saved)!
  expect(again.by).toBe('A. Tester')
  expect(again.lines.find((l) => l.key === lighting.key)).toMatchObject({ change: 'percent', percent: '90', reason: 'Made-up test reason' })
  expect(again.lines.find((l) => l.key === adder.key)).toMatchObject({ change: 'percent', percent: '30' })
  // Saving the same record again under its own name is not a clash with itself.
  expect(typeof entryOfDraft(b.head, again, 'project.h1')).toBe('object')
  expect(evaluateFormSchedule(b.head, { kind: 'panel', elementId: 'h1', template: builtinFormTemplate('panel'), rules: 'project.h1' }).footer).toContain('Project profile for H1')

  // Another profile can start from the saved one; a profile can't start from itself.
  expect(baseChoices(b.head, '2023').map((c) => c.value)).toContain('project.h1')
  expect(baseChoices(b.head, '2023', 'project.h1').map((c) => c.value)).not.toContain('project.h1')
  expect(baseChoices(b.head, '2020').map((c) => c.value)).not.toContain('project.h1')
})

test('changing the base keeps the changes on lines both have, and a rule the form cannot show is kept', () => {
  const b = referenceBuilding()
  const start = newDraft(b.head, '2023')
  const line = start.lines.find((l) => l.kind === 'class')!
  const edited = { ...start, lines: start.lines.map((l) => (l.key === line.key ? { ...l, change: 'full' as const, reason: 'kept' } : l)) }
  const moved = rebase(b.head, edited, { base: 'nec-2023-hospital' })
  expect(moved.base).toBe('nec-2023-hospital')
  expect(moved.lines.find((l) => l.key === line.key)).toMatchObject({ change: 'full', reason: 'kept' })
  expect(rebase(b.head, edited, { edition: '2020' }).base).toBe('nec-2020')
  expect(baseLines(b.head, '2023', 'no.such.profile')).toEqual(expect.any(String))

  const stepped = { kind: 'stepped' as const, steps: [{ upTo: 1000, factor: 1 }, { upTo: null, factor: 0.5 }] }
  b.ok({ type: 'save_catalog_entry', entry: { type: 'demand_profile', name: 'project.script', description: '', edition: '2023', profile: { id: 'project.script', label: 'Script profile', version: '1', base: 'nec-2023', overrides: [{ line: line.key, rule: stepped, reason: 'Made-up' }] } } })
  const draft = draftOf(b.head, demandProfileEntryOf(b.head.elements, 'project.script')!)!
  expect(draft.lines.find((l) => l.key === line.key)?.change).toBe('custom')
  const entry = entryOfDraft(b.head, draft, 'project.script')
  if (typeof entry === 'string') throw new Error(entry)
  expect((entry.profile as { overrides: readonly unknown[] }).overrides[0]).toMatchObject({ rule: stepped })
})

test('editing a label retains the saved dwelling facts, library source and scheduled basis', () => {
  const b = referenceDistribution()
  const name = 'firm.dwelling'
  const library = { id: 'firm:demand:dwelling', revision: 3, contentHash: `sha256:${'a'.repeat(64)}` }
  const facts = { floor_area: 180, small_appliance_circuits: 3 }
  b.ok({ type: 'save_catalog_entry', entry: { type: 'demand_profile', name, description: '', edition: '2023', library, facts, profile: { id: name, label: 'Original', version: '3', base: 'nec-2023-dwelling-optional', overrides: [] } } })
  const schedule = () => evaluateFormSchedule(b.head, { kind: 'panel', elementId: 'h1', template: builtinFormTemplate('panel'), rules: name })
  // The copy retains the library's defaults. The dwelling still needs a panel-specific area.
  expect(schedule().footer).toContain('saved profile default')
  withUpgradePolicy(() => true, () => b.ok({ type: 'set_element_values', elementIds: ['h1'], values: { 'electrical.demand_floor_area_m2': 200 } } as never))
  // A fed panel with no circuits has no load evidence. A spare records its known 0 VA.
  expect(schedule().footer).toContain('INCOMPLETE LOADS')
  expect(schedule().totals.some((row) => row.label === 'PROFILE BASIS')).toBe(false)
  b.ok({ type: 'create_service_link', linkId: 'h1-spare', sourceId: 'h1', positions: [1], members: [], electrical: { ratingA: 20 } })
  const before = schedule()
  // 200 m² at 33 VA/m² plus the three saved small-appliance circuits and one laundry circuit.
  expect(before.totals).toContainEqual({ label: 'PROFILE BASIS', value: '12.60 kVA' })
  const draft = draftOf(b.head, demandProfileEntryOf(b.head.elements, name)!)!
  const entry = entryOfDraft(b.head, { ...draft, label: 'Revised label' }, name)
  if (typeof entry === 'string') throw new Error(entry)
  b.ok({ type: 'save_catalog_entry', entry })
  expect(schedule().footer).toContain('Revised label')
  expect(schedule().totals).toEqual(before.totals)
  expect(demandProfileEntryOf(b.head.elements, name)).toMatchObject({ facts, library })
  expect(entryOfDraft(b.head, rebase(b.head, draft, { base: 'nec-2023' }, name), name)).toMatch(/facts/)
})

test('editing one decision preserves the other authors and exact factors', () => {
  const b = referenceBuilding()
  const name = 'project.decisions'
  const overrides = [
    { line: 'lighting', rule: { kind: 'factor' as const, factor: 0.123456789 }, reason: 'Lighting test', by: 'Tester A' },
    { line: 'largest_motor', factor: 0.234567891, reason: 'Motor test', by: 'Tester B' },
  ]
  b.ok({ type: 'save_catalog_entry', entry: { type: 'demand_profile', name, description: '', edition: '2023', profile: { id: name, label: 'Original', version: '1', base: 'nec-2023', overrides } } })
  const draft = draftOf(b.head, demandProfileEntryOf(b.head.elements, name)!)!
  const relabelled = entryOfDraft(b.head, { ...draft, label: 'Revised label' }, name)
  expect(relabelled).toMatchObject({ profile: { label: 'Revised label', overrides } })
  const lines = draft.lines.map((line) => (line.key === 'lighting' ? { ...line, percent: '75' } : line))
  const adjusted = entryOfDraft(b.head, { ...draft, lines }, name)
  expect(adjusted).toMatchObject({ profile: { overrides: [{ rule: { factor: 0.75 }, by: 'Tester A' }, overrides[1]] } })
  expect(entryOfDraft(b.head, rebase(b.head, draft, { base: 'nec-2023-dwelling-optional' }, name), name)).toMatch(/override/)
})

test('an imported invalid override refuses Edit without changing the saved record', () => {
  const b = referenceBuilding()
  const name = 'project.imported'
  for (const override of [null, { line: 'lighting', reason: 'Test', by: 2, rule: { kind: 'full' } }]) {
    b.ok({ type: 'save_catalog_entry', entry: { type: 'demand_profile', name, description: '', edition: '2023', profile: { id: name, label: 'Imported', version: '1', base: 'nec-2023', overrides: [override] } } } as never)
    const prior = b.head
    const refusal = jest.fn()
    expect(draftOf(b.head, demandProfileEntryOf(b.head.elements, name)!, refusal)).toBeNull()
    expect(refusal).toHaveBeenCalledWith(expect.stringMatching(/override/i))
    expect(b.head).toBe(prior)
  }
})

test('no malformed imported override shape can crash Edit: each is refused in words (#1098 review)', () => {
  const b = referenceBuilding()
  const name = 'project.imported'
  // Records as an imported or older model can hold them, never passed through the save check.
  const shapes: unknown[] = [undefined, 'lighting', {}, [undefined], [7], [{}], [{ line: 3, rule: { kind: 'full' }, reason: 'Test' }], [{ line: 'lighting', rule: { kind: 'full' }, reason: 4 }], [{ line: 'lighting', rule: 'full', reason: 'Test' }], [{ line: 'lighting', factor: 'half', reason: 'Test' }], [{ line: 'no_such_line', rule: { kind: 'full' }, reason: 'Test' }]]
  for (const overrides of shapes) {
    const entry = { type: 'demand_profile', name, description: '', edition: '2023', profile: { id: name, label: 'Imported', version: '1', base: 'nec-2023', overrides } } as never
    const refusal = jest.fn()
    expect(() => draftOf(b.head, entry, refusal)).not.toThrow()
    expect(draftOf(b.head, entry, refusal)).toBeNull()
    expect(refusal).toHaveBeenCalledWith(expect.any(String))
  }
})

test('the panel form shows the calculation refusal for a fractional appliance count, and recovers at a whole count (#1098 review)', () => {
  const b = referenceBuilding()
  expect(panelDemandStatus(b.head, 'h1')).toBeNull()
  const facts = (count: number) => `floor_area=200; small_appliance_circuits=${count}; laundry_circuits=1`
  const set = (values: Record<string, string>) => withUpgradePolicy(() => true, () => b.ok({ type: 'set_element_values', elementIds: ['h1'], values } as never))
  set({ 'electrical.demand_profile': 'nec-2023-dwelling-optional', 'electrical.demand_profile_reason': 'Test', 'electrical.demand_facts': facts(0.5) })
  const refused = panelDemandStatus(b.head, 'h1')!
  expect(refused.refused).toBe(true)
  expect(refused.text).toMatch(/whole count/)
  set({ 'electrical.demand_facts': facts(2) })
  const ok = panelDemandStatus(b.head, 'h1')!
  expect(ok.refused).toBe(false)
  expect(ok.text).toBe('Set on H1: Test')
})

test('inventory-only survives profile edits and derivation (#1330)', () => {
  const b = referenceBuilding()
  const draft = { ...newDraft(b.head, '2023'), id: 'review', label: 'Inventory', inventoryOnly: true }
  const entry = entryOfDraft(b.head, draft, null)
  if (typeof entry === 'string') throw new Error(entry)
  b.ok({ type: 'save_catalog_entry', entry })
  expect(draftOf(b.head, entry)?.inventoryOnly).toBe(true)
  const child = entryOfDraft(b.head, { ...draft, base: 'review', inventoryOnly: false, id: 'derived' }, null)
  if (typeof child === 'string') throw new Error(child)
  b.ok({ type: 'save_catalog_entry', entry: child })
  const form = evaluateFormSchedule(b.head, { kind: 'panel', elementId: 'h1', template: builtinFormTemplate('panel'), rules: 'derived' })
  expect(form.footer).toContain('Inventory only')
})
