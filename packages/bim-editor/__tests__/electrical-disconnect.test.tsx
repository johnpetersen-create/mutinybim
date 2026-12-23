import { fireEvent, render, screen } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { elementsOfKind, linkDesign, withUpgradePolicy, type Command } from '@permitzip/bim-kernel'
import { referenceDistribution } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { ElectricalProperties } from '../src/editor/electrical/ElectricalProperties'

beforeAll(() => installFirstPartyAddOns())

function poweredMotor(ratingA: number) {
  const b = referenceDistribution()
  b.place('motor', 'mech3', { voltage: 208, load_va: 4500 }, 'M1')
  b.ok({ type: 'create_service_link', linkId: 'feed', sourceId: 'l1', members: [{ elementId: 'motor' }], electrical: { ratingA: 20 } })
  withUpgradePolicy(() => true, () => b.ok({ type: 'edit_service_link', linkId: 'feed', design: { electrical: { ratingA, frameA: 100 } } }))
  const submit = jest.fn((command: Command) => { withUpgradePolicy(() => true, () => b.ok(command)); return null })
  const panel = (editBlocked: string | null = null) => (
    <ElectricalProperties model={b.head} target={{ loads: ['motor'], panels: [], unready: [] }}
      addBlocked={null} editBlocked={editBlocked} submit={submit} onAdd={jest.fn()} onEdit={jest.fn()}
      onPanelView={jest.fn()} onFeed={jest.fn()} onManageTypes={jest.fn()} onManageProfiles={jest.fn()} />
  )
  return { b, submit, panel }
}

test('inserts and removes the 208 V switch with the live breaker, one undoable edit per click', () => {
  const { b, submit, panel } = poweredMotor(40)
  const original = b.el('feed')
  const ui = render(panel('Read only'))
  const add = () => screen.getByTestId('electrical-props-add-disconnect')
  expect(add()).toBeDisabled()
  fireEvent.click(add())
  expect(submit).not.toHaveBeenCalled()
  ui.rerender(panel())
  fireEvent.click(add())
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit.mock.calls[0]?.[0].type).toBe('batch_edits')
  const disc = elementsOfKind(b.head.elements, 'part').find(p => p.mark === 'SD-M1')
  expect(disc?.typeId).toBe('builtin:disconnect-nf-60-208@1')
  expect(b.el('feed')).toMatchObject({ role: 'feeder', members: [{ elementId: disc?.id }] })
  const feeding = b.el('feed')
  expect(feeding.kind === 'service_link' && linkDesign(feeding, 'electrical')).toMatchObject({ ratingA: 40, frameA: 100 })
  b.valid()
  ui.rerender(panel())
  fireEvent.click(screen.getByTestId('electrical-props-remove-disconnect'))
  expect(submit).toHaveBeenCalledTimes(2)
  expect(submit.mock.calls[1]?.[0].type).toBe('batch_edits')
  if (original.kind !== 'service_link' || !disc) throw new Error('Missing test circuit')
  expect(b.el('feed')).toMatchObject({ role: 'branch', source: original.source, members: original.members })
  const restored = b.el('feed')
  expect(restored.kind === 'service_link' && linkDesign(restored, 'electrical')).toEqual(linkDesign(original, 'electrical'))
  expect(b.head.elements[disc.id]).toBeUndefined()
  b.ok({ type: 'undo', revision: b.head.revision })
  expect(b.el(disc.id)).toMatchObject({ kind: 'part', mark: 'SD-M1' })
  expect(b.el('feed')).toMatchObject({ role: 'feeder', members: [{ elementId: disc.id }] })
  b.valid()
})

test('the editor explains a missing starter size without submitting a partial edit', () => {
  const { submit, panel } = poweredMotor(90)
  render(panel())
  expect(screen.getByTestId('electrical-props-add-disconnect')).toBeDisabled()
  fireEvent.click(screen.getByTestId('electrical-props-add-disconnect'))
  expect(screen.getByRole('alert')).toHaveTextContent(/90 A/)
  expect(submit).not.toHaveBeenCalled()
})
