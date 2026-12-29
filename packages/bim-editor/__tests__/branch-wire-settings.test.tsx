import { fireEvent, render, screen, within } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { withUpgradePolicy, type Command } from '@permitzip/bim-kernel'
import { branchWireSettingsCommand, readBranchWireSettings } from '@permitzip/bim-pack-electrical'
import { referenceDistribution } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { BranchWireSettingsDialog } from '../src/editor/electrical/BranchWireSettingsDialog'
import { EditCircuitDialog } from '../src/editor/electrical/EditCircuitDialog'

beforeAll(() => installFirstPartyAddOns())

function fixture() {
  const b = referenceDistribution()
  b.place('outlet', 'receptacle', { voltage: 120, load_va: 1200 })
  b.ok({ type: 'create_service_link', linkId: 'branch', sourceId: 'l1', positions: [1], members: [{ elementId: 'outlet' }],
    electrical: { ratingA: 15, lengthFt: 300, conductors: { sets: 1, phaseSize: '12', groundSize: '12', material: 'cu' } } })
  b.ok({ type: 'create_service_link', linkId: 'spare', sourceId: 'l1', positions: [3], members: [], electrical: { ratingA: 20 } })
  return b
}

const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save and review' }))

test('one project decision updates the review and leaves an explicit wire and an unwired spare intact', () => {
  const b = fixture()
  const open = jest.fn()
  const branch = b.el('branch')
  const spare = b.el('spare')
  const submit = jest.fn((cmd: Command) => { withUpgradePolicy(() => true, () => b.ok(cmd)); return null })
  const dialog = () => <BranchWireSettingsDialog model={b.head} actorName="Sample" submit={submit} editBlocked={null} onClose={jest.fn()} onEditCircuit={open} />
  const { rerender } = render(dialog())
  expect(screen.getByLabelText('15 A copper')).toHaveValue('14')
  expect(screen.getByLabelText('20 A copper')).toHaveValue('12')
  expect(screen.getByLabelText('30 A copper')).toHaveValue('10')
  expect(screen.getByLabelText('Voltage drop target (%)')).toHaveValue(3)
  const review = () => within(screen.getByRole('table', { name: 'Branch wire review' }))
  expect(review().getAllByRole('row')).toHaveLength(2)
  fireEvent.click(review().getByRole('button', { name: /Edit circuit/ }))
  expect(open).toHaveBeenCalledWith('branch')
  expect(review().getByText('#14')).toBeVisible()
  expect(review().getByText('#12')).toBeVisible()
  // 10 A at 120 V, 300 ft one way, #12 copper: 2 × 12.9 × 300 × 10 / 6,530 = 11.85 V.
  expect(review().getByText('9.88%')).toBeVisible()
  expect(review().getByText(/Larger than project default.*voltage drop exceeds/i)).toBeVisible()
  change('15 A copper', '10')
  expect(review().queryByRole('button')).toBeNull()
  change('20 A copper', '10')
  change('Voltage drop target (%)', '2.5')
  expect(review().getByText('#14')).toBeVisible()
  save()
  expect(submit).toHaveBeenCalledTimes(1)
  expect(readBranchWireSettings(b.head.elements)).toEqual({ copper: { 15: '10', 20: '10', 30: '10' }, dropPct: 2.5 })
  expect(b.el('branch')).toEqual(branch)
  expect(b.el('spare')).toEqual(spare)
  rerender(dialog())
  expect(review().getByText('#10')).toBeVisible()
  expect(review().getByText('#12')).toBeVisible()
  expect(review().getByText(/below|under|smaller/i)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Restore defaults' }))
  expect(screen.getByLabelText('15 A copper')).toHaveValue('14')
  expect(screen.getByLabelText('Voltage drop target (%)')).toHaveValue(3)
  expect(submit).toHaveBeenCalledTimes(1)
  withUpgradePolicy(() => true, () => b.ok({ type: 'undo', revision: b.head.revision }))
  expect(readBranchWireSettings(b.head.elements).copper[15]).toBe('14')
})

test('invalid settings, refused edits and loss of edit access leave the saved settings unchanged', () => {
  const b = fixture()
  const submit = jest.fn(() => 'Could not save changes.')
  const dialog = (blocked: string | null) => <BranchWireSettingsDialog model={b.head} actorName="Sample" submit={submit} editBlocked={blocked} onClose={jest.fn()} />
  const { rerender } = render(dialog(null))
  change('Voltage drop target (%)', '-1')
  save()
  expect(screen.getByRole('alert')).toHaveTextContent(/above 0%/)
  change('Voltage drop target (%)', '11')
  save()
  expect(screen.getByRole('alert')).toHaveTextContent(/10%/)
  expect(submit).not.toHaveBeenCalled()
  change('Voltage drop target (%)', '2')
  save()
  expect(screen.getByRole('alert')).toHaveTextContent('Could not save changes.')
  rerender(dialog('Read only'))
  expect(screen.getByRole('alert')).toHaveTextContent('Read only')
  expect(screen.getByLabelText('15 A copper')).toBeDisabled()
  expect(screen.queryByText('Save and review')).toBeNull()
  expect(screen.getByRole('table')).toBeVisible()
  expect(submit).toHaveBeenCalledTimes(1)
})

test('Edit circuit offers project settings without suggesting automatic conductors on a spare', () => {
  const b = fixture()
  const open = jest.fn()
  render(<EditCircuitDialog model={b.head} linkId="spare" submit={jest.fn()} onWireSettings={open} onClose={jest.fn()} />)
  expect(screen.getByLabelText('Wire')).toHaveTextContent('No wire specified')
  expect(screen.queryByText(/project minimum/i)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Branch wire sizes' }))
  expect(open).toHaveBeenCalledTimes(1)
})

test('Edit circuit records a one-way branch length without overwriting the manual conductors', () => {
  const b = fixture()
  const submit = (cmd: Command) => { b.ok(cmd); return null }
  render(<EditCircuitDialog model={b.head} linkId="branch" submit={submit} onClose={jest.fn()} />)
  expect(screen.getByLabelText('One-way length (ft)')).toHaveValue('300')
  change('One-way length (ft)', '-10')
  expect(screen.getByTestId('edit-circuit-save')).toBeDisabled()
  change('One-way length (ft)', '120')
  fireEvent.click(screen.getByTestId('edit-circuit-save'))
  expect(b.el('branch')).toMatchObject({ electrical: { lengthFt: 120, conductors: { phaseSize: '12', groundSize: '12' } } })
})

test('an open draft cannot supersede another edit made since the dialog opened', () => {
  const b = referenceDistribution()
  const submit = jest.fn()
  const dialog = () => <BranchWireSettingsDialog model={b.head} actorName="Sample" submit={submit} editBlocked={null} onClose={jest.fn()} />
  const { rerender } = render(dialog())
  change('15 A copper', '12')
  withUpgradePolicy(() => true, () => b.ok(branchWireSettingsCommand(b.head.elements, { copper: { 15: '14', 20: '10', 30: '10' }, dropPct: 3 }, {
    id: 'wire-change', decidedBy: 'Teammate', decidedAt: '2026-01-01T00:00:00Z', reasoning: 'Use #10 on 20 A branches.',
  })))
  rerender(dialog())
  expect(screen.getByRole('alert')).toHaveTextContent(/changed while you were editing/)
  expect(screen.queryByText('Save and review')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})
