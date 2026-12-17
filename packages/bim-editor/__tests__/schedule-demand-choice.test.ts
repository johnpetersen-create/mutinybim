import { builtinFormTemplate, evaluateFormSchedule, type FormScheduleDefinition } from '@permitzip/bim-kernel'
import { referenceBuilding } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { ruleChoiceOf, ruleChoices, withRules } from '../src/editor/electrical/schedules/schedule-plan'

test('a project profile named none is selectable independently of connected loads only', () => {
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
