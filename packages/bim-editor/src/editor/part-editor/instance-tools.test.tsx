import '@testing-library/jest-dom'
import { pickOption } from '../../../__tests__/fixtures/pick-option'
import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { exampleRooftopUnit, instanceValueIssues, paramValue, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { InstanceTools } from './InstanceTools'

function setup(definition = exampleRooftopUnit()) {
  let latest = definition
  function Panel() {
    const [def, change] = useState(definition)
    latest = def
    return <InstanceTools definition={def} change={change} />
  }
  render(<Panel />)
  return () => latest
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const set = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
function start(label: string, kind: string) {
  click('Add instance parameter')
  set('Field label', label)
  pickOption('Field type', kind)
}

test('choice defaults stay consistent when editing a label, assigning tags and reordering them', () => {
  const next = setup()
  start('Flow category', 'Choice')
  set('Choices, one per line', 'Low\nHigh')
  pickOption('Default value', 'Low')
  click('Add field')
  pickOption('Add tag field', 'Flow category')
  click('Move Flow category up')
  expect(next().tagFields).toEqual(['mark', 'flow_category', 'cooling'])
  click('Edit Flow category')
  set('Field label', 'Air volume')
  pickOption('Default value', 'High')
  click('Save field')
  expect(next().instanceParams.at(-1)).toEqual({ name: 'flow_category', label: 'Air volume', kind: 'choice', choices: ['Low', 'High'], default: 'High' })
  expect(instanceValueIssues(next(), { flow_category: 'Bad' })).toHaveLength(1)
  click('Edit Air volume')
  click('Delete field')
  click('Remove field')
  expect(screen.getByRole('alert')).toHaveTextContent(/drawing tag/)
  click('Remove Air volume from tag')
  click('Remove field')
  expect(next().instanceParams).toHaveLength(1)
})

test('lengths use the displayed units, reject invalid limits and protect formula dependencies', () => {
  const next = setup()
  start('Gap', 'Length')
  set('Default value (in)', '2')
  set('Minimum (in)', '3')
  click('Add field')
  expect(screen.getByRole('alert')).toBeVisible()
  set('Minimum (in)', '1')
  click('Add field')
  expect(next().instanceParams.at(-1)).toMatchObject({ name: 'gap', unit: 'mm', default: 50.8, min: 25.4 })
  start('Double gap', 'Length')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Calculate with a formula' }))
  set('Formula', 'unknown + 1')
  click('Add field')
  expect(screen.getByRole('alert')).toHaveTextContent(/unknown/)
  set('Formula', '')
  pickOption('Insert parameter', /^Gap/)
  expect(screen.getByLabelText('Formula')).toHaveValue('gap')
  set('Formula', 'gap * 2')
  click('Add field')
  expect(paramValue(next(), {}, 'double_gap')).toEqual(101.6)
  click('Edit Gap')
  click('Delete field')
  click('Remove field')
  expect(screen.getByRole('alert')).toHaveTextContent(/Double gap/)
})

test('units, required text and boolean defaults use the kernel field types', () => {
  const next = setup()
  start('Length', 'Number')
  set('Unit', 'cfm')
  set('Default value', '70')
  click('Add field')
  expect(screen.getByRole('alert')).toHaveTextContent(/already in use/)
  set('Field label', 'Cooling flow')
  click('Add field')
  expect(next().instanceParams.at(-1)).toMatchObject({ default: 70, kind: 'number', unit: 'cfm' })
  start('Backup', 'Yes / no')
  pickOption('Default value', 'No')
  click('Add field')
  expect(next().instanceParams.at(-1)?.default).toBe(false)
  start('Serial', 'Text')
  set('Character limit', '12')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Required' }))
  click('Add field')
  expect(instanceValueIssues(next(), {})).toEqual([expect.objectContaining({ field: 'serial' })])
  expect(instanceValueIssues(next(), { serial: 'B-5' })).toEqual([])
})

test('metadata updates and tag drag reorder never edit the original or allow viewer edits', () => {
  const original = exampleRooftopUnit()
  const next = setup(original)
  pickOption('Mounting', 'Floor')
  set('Type mark', 'RT-1')
  fireEvent.blur(screen.getByLabelText('Type mark'))
  const source = screen.getByRole('button', { name: 'Move Instance mark down' }).parentElement!
  const dest = screen.getByRole('button', { name: 'Move Cooling up' }).parentElement!
  const data = new Map<string, string>()
  const dataTransfer = { setData: data.set.bind(data), getData: data.get.bind(data) }
  fireEvent.dragStart(source, { dataTransfer })
  fireEvent.drop(dest, { dataTransfer })
  expect(next()).toMatchObject({ hosting: 'floor', typeMark: 'RT-1', tagFields: ['cooling', 'mark'] })
  expect(original.tagFields).toEqual(['mark', 'cooling'])
  const viewer = render(<InstanceTools definition={original} canEdit={false} change={jest.fn((_d: PartTypeDefinition) => {})} />)
  expect(viewer.container.querySelector('fieldset')).toBeDisabled()
})

test.each([['Suspended', 'suspended'], ['Above the ceiling', 'ceiling_space']])('picks %s as the mounting', (label, mode) => {
  const next = setup(exampleRooftopUnit())
  pickOption('Mounting', label)
  expect(next().hosting).toBe(mode)
  expect(screen.getByLabelText('Mounting')).toHaveTextContent(label)
})

test('a mounting from a newer version is shown as saved, and stays until someone picks another', () => {
  const next = setup(JSON.parse(JSON.stringify({ ...exampleRooftopUnit(), hosting: 'on_a_track' })))
  expect(screen.getByLabelText('Mounting')).toHaveTextContent('on_a_track (from a newer version)')
  set('Description', 'Hung from the deck')
  fireEvent.blur(screen.getByLabelText('Description'))
  expect(next()).toMatchObject({ hosting: 'on_a_track', description: 'Hung from the deck' })
  pickOption('Mounting', 'Ceiling')
  expect(next().hosting).toBe('ceiling')
})
