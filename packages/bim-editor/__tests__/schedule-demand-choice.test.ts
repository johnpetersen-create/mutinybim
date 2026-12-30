import { asElementId, builtinFormTemplate, codeOfRecordDecision, evaluateFormSchedule, GLOBAL_PARTITION, type FormScheduleDefinition, type ModelState } from '@permitzip/bim-kernel'
import { referenceBuilding } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { ruleChoiceOf, ruleChoices, withRules } from '../src/editor/electrical/schedules/schedule-plan'

test('a project profile named none is selectable independently of follow-project-code', () => {
  const b = referenceBuilding()
  const def: FormScheduleDefinition = { kind: 'panel', elementId: 'h1', template: builtinFormTemplate('panel') }
  const names = ['none', 'rule:none', 'project.h1']
  for (const id of names) {
    b.ok({
      type: 'save_catalog_entry',
      entry: {
        type: 'demand_profile',
        name: id,
        description: '',
        edition: '2023',
        profile: { id, label: 'Profile ' + id, version: '1', base: 'nec-2023', overrides: [] },
      },
    })
  }

  const choices = ruleChoices(b.head)
  expect(choices[0]?.label).toBe('Follow project code (connected loads only)')
  const connected = ruleChoiceOf(undefined, b.head)
  for (const id of names) {
    const selected = choices.find((choice) => choice.label === 'Profile ' + id)!.value
    const saved = withRules(def, selected)
    expect(saved.rules).toBe(id)
    expect(selected).not.toBe(connected)
    expect(ruleChoiceOf(saved.rules, b.head)).toBe(selected)
    expect(evaluateFormSchedule(b.head, saved).footer).toContain('Profile ' + id)
    expect(withRules(saved, connected).rules).toBeUndefined()
  }
  expect(new Set(choices.map((choice) => choice.value)).size).toBe(choices.length)
})

test('follow-project-code choice reflects the model recorded electrical code', () => {
  const base = referenceBuilding().head
  const withCode = (instrument: string, edition: string): ModelState => ({
    ...base,
    elements: {
      ...base.elements,
      [asElementId('code')]: {
        id: asElementId('code'), kind: 'determination', version: 1, authoredRev: {}, partition: GLOBAL_PARTITION,
        determination: { subject: { kind: 'model' }, reasoning: 'Test', decidedBy: 'Test', confidence: 'high', status: 'recorded', ...codeOfRecordDecision({ discipline: 'electrical', instrument, edition }) },
      },
    },
  })
  expect(ruleChoices(withCode('NEC', '2023'))[0]).toEqual({ value: 'none', label: 'Follow project code (NEC 2023)' })
  expect(ruleChoices(withCode('I.S. 10101', '2020'))[0]).toEqual({ value: 'none', label: 'Follow project code (I.S. 10101 2020 — connected loads only)' })
})
