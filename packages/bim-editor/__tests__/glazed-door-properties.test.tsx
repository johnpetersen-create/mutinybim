import { fireEvent, render, screen, within } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { ArchitectureProperties } from '../src/editor/architecture/ArchitectureProperties'

it('overrides a glazed door type, restores it and hides the switch for other operations', () => {
  installFirstPartyAddOns()
  const m = twoLevels('glazed-leaf')
  m.ok({ type: 'create_element', kind: 'wall', elementId: 'w', levelId: 'L1', size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } })
  m.ok({ type: 'create_element_type', typeId: 'type', name: 'Balcony', forKinds: ['opening'],
    values: { 'architecture.glazed_leaf': true, 'architecture.door_operation': 'SINGLE_SWING_RIGHT' } })
  m.ok({ type: 'create_hosted', elementId: 'd', kind: 'opening', openingType: 'door', hostId: 'w', typeId: 'type',
    s: 2500, side: 1, size: { widthMm: 1000, heightMm: 2100 } })
  const panel = (blocked: string | null = null) => (
    <ArchitectureProperties model={m.head} selectedIds={['d']} editBlocked={blocked}
      submit={command => { m.ok({ ...command }); return null }} notify={jest.fn()} />
  )
  const ui = render(panel())
  const toggle = () => screen.getByRole('switch', { name: 'Glazed leaf' })
  expect(toggle()).toBeChecked()
  fireEvent.click(toggle())
  ui.rerender(panel())
  expect(toggle()).not.toBeChecked()
  fireEvent.click(within(screen.getByTestId('architecture-door-flips')).getByRole('button', { name: 'Reset' }))
  ui.rerender(panel('Read only'))
  expect(toggle()).toBeChecked()
  expect(toggle()).toBeDisabled()
  m.ok({ type: 'set_element_values', elementIds: ['d'], values: { 'architecture.door_operation': 'SLIDING_TO_LEFT' } })
  ui.rerender(panel())
  expect(screen.queryByRole('switch', { name: 'Glazed leaf' })).toBeNull()
})
