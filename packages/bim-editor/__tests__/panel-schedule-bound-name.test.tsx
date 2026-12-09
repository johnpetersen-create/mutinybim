import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { builtinFormTemplate } from '@permitzip/bim-kernel'
import { referenceBuilding } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { ViewsSheetsPanel } from '../src/editor/views-sheets/ViewsSheetsPanel'
import { TooltipProvider } from '../src/ui/tooltip'

const id = 'schedule-l1'
const viewName = 'Basement distribution schedule'

function fixture() {
  const b = referenceBuilding()
  b.ok({
    type: 'create_view',
    viewId: id,
    viewType: 'schedule',
    name: viewName,
    props: {
      formSchedule: {
        kind: 'panel',
        elementId: 'l1',
        template: builtinFormTemplate('panel'),
        rules: 'nec-2023',
      },
    },
  })
  const onOpen = jest.fn()
  const panel = () => (
    <TooltipProvider>
      <ViewsSheetsPanel
        model={b.head}
        canEdit
        blockedReason=""
        open={{ kind: 'model', mode: '3d' }}
        onOpen={onOpen}
        onRequest={jest.fn()}
      />
    </TooltipProvider>
  )
  return { b, panel, onOpen }
}

test('the authored schedule name opens the same view', () => {
  const { panel, onOpen } = fixture()
  render(panel())
  const row = screen.getByTestId('view-row-' + id)
  fireEvent.click(within(row).getByText(viewName, { exact: true }))
  expect(onOpen).toHaveBeenCalledWith({ kind: 'view', id })
})

test('a named panel schedule identifies its live panel after rename', () => {
  const { b, panel } = fixture()
  const { rerender } = render(panel())
  b.ok({ type: 'set_parameters', id: 'l1', scope: 'instance', values: { panel_name: 'L1-REPLAY' } })
  rerender(panel())
  const row = screen.getByTestId('view-row-' + id)
  expect(row).toHaveTextContent(viewName)
  expect(row).toHaveTextContent('L1-REPLAY')
  expect(screen.getByTestId('view-bound-element-' + id)).toHaveTextContent('L1-REPLAY')
})

test('non-panel schedules stay unchanged without a bound panel label', () => {
  const { b, panel } = fixture()
  const otherId = 'schedule-feeder'
  b.ok({
    type: 'create_view',
    viewId: otherId,
    viewType: 'schedule',
    name: 'Feeder schedule',
    props: {
      formSchedule: {
        kind: 'feeder',
        template: builtinFormTemplate('feeder'),
        rules: 'nec-2023',
      },
    },
  })
  render(panel())
  const otherRow = screen.getByTestId('view-row-' + otherId)
  expect(otherRow).toHaveTextContent('Feeder schedule')
  expect(screen.queryByTestId('view-bound-element-' + otherId)).not.toBeInTheDocument()
})
