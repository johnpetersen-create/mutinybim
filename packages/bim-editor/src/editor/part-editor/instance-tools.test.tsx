import '@testing-library/jest-dom'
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
  set('Field type', kind)
}

test('choice defaults stay consistent when editing a label, assigning tags and reordering them', () => {
  const next = setup()
  start('Flow category', 'choice')
  set('Choices, one per line', 'Low\nHigh')
  set('Default value', 'Low')
  click('Add field')
  set('Add tag field', 'flow_category')
  click('Move Flow category up')
  expect(next().tagFields).toEqual(['mark', 'flow_category', 'cooling'])
  click('Edit Flow category')
  set('Field label', 'Air volume')
  set('Default value', 'High')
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
  start('Gap', 'length')
  set('Default value (in)', '2')
  set('Minimum (in)', '3')
  click('Add field')
  expect(screen.getByRole('alert')).toBeVisible()
  set('Minimum (in)', '1')
  click('Add field')
  expect(next().instanceParams.at(-1)).toMatchObject({ name: 'gap', unit: 'mm', default: 50.8, min: 25.4 })
  start('Double gap', 'length')
  fireEvent.click(screen.getByLabelText('Calculate with a formula'))
  set('Formula', 'unknown + 1')
  click('Add field')
  expect(screen.getByRole('alert')).toHaveTextContent(/unknown/)
  set('Formula', '')
  set('Insert parameter', 'gap')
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
  start('Length', 'number')
  set('Unit', 'cfm')
  set('Default value', '70')
  click('Add field')
  expect(screen.getByRole('alert')).toHaveTextContent(/already in use/)
  set('Field label', 'Cooling flow')
  click('Add field')
  expect(next().instanceParams.at(-1)).toMatchObject({ default: 70, kind: 'number', unit: 'cfm' })
  start('Backup', 'boolean')
  set('Default value', 'false')
  click('Add field')
  expect(next().instanceParams.at(-1)?.default).toBe(false)
  start('Serial', 'text')
  set('Character limit', '12')
  fireEvent.click(screen.getByLabelText('Required'))
  click('Add field')
  expect(instanceValueIssues(next(), {})).toEqual([expect.objectContaining({ field: 'serial' })])
  expect(instanceValueIssues(next(), { serial: 'B-5' })).toEqual([])
})

test('metadata updates and tag drag reorder never edit the original or allow viewer edits', () => {
  const original = exampleRooftopUnit()
  const next = setup(original)
  set('Mounting', 'floor')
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
