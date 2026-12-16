import { fireEvent, render, screen } from '@testing-library/react'
import { asElementId, resolveGeometry, type PartInstance } from '@permitzip/bim-kernel'
import { acousticPanel } from '@permitzip/bim-pack-architecture'
import { measure, PROFILE_METRIC_MM } from '@permitzip/bim-units'
import { PartInspector } from '../src/editor/inspector/PartInspector'
import { TooltipProvider } from '../src/ui/tooltip'

it('shows missing acoustic gap as blank but allows a user to save and clear explicit zero', () => {
  const type = acousticPanel({
    product: 'Synthetic absorber', role: 'absorber', mount: 'wall',
    width: measure('length', 600, 'mm'), length: measure('length', 1200, 'mm'), thickness: measure('length', 50, 'mm'),
  })
  const part: PartInstance = {
    id: asElementId('panel'), version: 0, authoredRev: {}, kind: 'part', mark: 'W1',
    typeId: asElementId('panel-type'), levelId: asElementId('test-level'),
    position: { x: 0, y: 0 }, offsetMm: 850, rotationDeg: 0, values: { ac_backing: 'Board' },
  }
  expect(resolveGeometry(type)[0]).toMatchObject({ center: [0, 25, 600] })
  const onInstance = jest.fn(() => null)
  const props = {
    type, typeId: part.typeId, levelName: 'Test level', canEdit: true, saving: 'saved' as const,
    saveMessage: null, formatValue: () => '', partsOfType: () => 1, onInstance,
    onType: () => null, onRotate: () => null, onDelete: () => {},
  }
  const editor = (p: PartInstance) => <TooltipProvider><PartInspector {...props} part={p} profile={PROFILE_METRIC_MM} /></TooltipProvider>
  const view = render(editor(part))
  const gap = () => screen.getByLabelText(/air gap/i)
  const save = () => screen.getByRole('button', { name: 'Save changes' })
  expect(gap()).toHaveValue('')
  expect(save()).toBeDisabled()
  fireEvent.change(gap(), { target: { value: '0' } })
  fireEvent.click(save())
  expect(onInstance).toHaveBeenLastCalledWith({ ac_gap: 0 }, undefined, 0)
  view.unmount()
  render(editor({ ...part, values: { ...part.values, ac_gap: 0 } }))
  expect(gap()).toHaveValue('0')
  fireEvent.change(gap(), { target: { value: '' } })
  fireEvent.click(save())
  expect(onInstance).toHaveBeenLastCalledWith({ ac_gap: null }, undefined, 0)
})
