import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { RunHydraulics } from '../src/editor/plumbing/run/RunHydraulics'
import { DrainageBuilding, FT } from '../../bim-kernel/__tests__/drainage-fixtures'
import { catalogElementId, slopeInPerFt, type BimElement } from '@permitzip/bim-kernel'
import '@permitzip/bim-pack-plumbing'
import { DEFAULT_ROUTE, RoutePanel, routeFittings, type RouteChoices } from '../src/editor/RoutePanel'

const water: RouteChoices = { ...DEFAULT_ROUTE, kind: 'pipe', system: 'new:domestic_cold_water', takeoffFamily: 'pipe.water.tee' }
const systems = [{ id: 'drain', kind: 'sanitary', domain: 'pipe', name: 'Waste' }] as const

function panel(choices: RouteChoices) {
  return <RoutePanel choices={choices} onChange={jest.fn()} systems={systems} levels={[]} levelId={null}
    onLevel={jest.fn()} pointCount={0} finishBlocked="Click start" onFinish={jest.fn()} onStop={jest.fn()} />
}

it('uses the system slot list for the branch picker and armed route when switching from water to drains', () => {
  const { rerender } = render(panel(water))
  expect(screen.getByTestId('route-takeoff')).toBeInTheDocument()
  expect(routeFittings(water).pipe_tee).toEqual({ family: 'pipe.water.tee' })
  const drain = { ...water, system: 'drain' }
  rerender(panel(drain))
  expect(screen.queryByTestId('route-takeoff')).toBeNull()
  expect(screen.getByText(/Drain branches use the fitting/)).toBeInTheDocument()
  expect(routeFittings(drain, null, 'sanitary')).not.toHaveProperty('pipe_tee')
  expect(routeFittings({ ...water, system: 'new:storm' })).not.toHaveProperty('pipe_tee')
  expect(screen.getByTestId('route-elbow')).toBeInTheDocument()
})

it('keeps the tee on a vent even with a slope', () => {
  const vent = { ...water, system: 'new:vent', slopeInPerFt: '0.125', takeoffFamily: 'dwv.vent_tee' }
  render(panel(vent))
  expect(screen.getByTestId('route-takeoff')).toBeInTheDocument()
  expect(routeFittings(vent).pipe_tee).toEqual({ family: 'dwv.vent_tee' })
})

it('shows the slope the route will be drawn at, by the project\'s own rule (#279)', () => {
  const id = catalogElementId('plumbing_settings', 'Project')
  const project = { id, kind: 'service_catalog', trade: 'plumbing', entry: { type: 'plumbing_settings', name: 'Project', sizingMode: 'check', codeRules: { drainage: { minSlopes: [{ maxNominalIn: 1000, inPerFt: 0.5 }] } } } }
  const sizes = { ...water, system: 'drain', nominalIn: '3' }
  const { rerender } = render(panel(sizes))
  expect(screen.getByTestId('route-slope')).toHaveTextContent(/System rule \(1\/4" per ft\)/)
  rerender(<RoutePanel {...panel(sizes).props} catalog={{ [id]: project as unknown as BimElement }} />)
  expect(screen.getByTestId('route-slope')).toHaveTextContent(/System rule \(1\/2" per ft\)/)
})

it('shows the default fall restored by clearing the slope on a 3-inch sanitary drain', () => {
  const b = new DrainageBuilding()
  const model = b.ok({
    type: 'route_run', levelId: 'lvl-1', idPrefix: 'drain', domain: 'pipe', elevationMm: -FT,
    system: { id: 'san', kind: 'sanitary', name: 'Sanitary' }, size: { shape: 'pipe', nominalMm: 76.2, material: 'pvc' },
    points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }], slopeInPerFt: 0.125,
  })
  const pipe = model.elements['drain-s1']
  if (pipe?.kind !== 'run_segment') throw new Error('No drain')
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  render(<EditorHostProvider host={host}>
    <RunHydraulics element={pipe} model={model} canEdit onCommand={command => b.try(command)} />
  </EditorHostProvider>)
  const input = screen.getByLabelText('Slope (in per ft)')
  fireEvent.change(input, { target: { value: '' } })
  expect(input).toHaveAttribute('placeholder', '0.25')
  expect(screen.getByTestId('pipe-slope')).toHaveTextContent('at least 1/8" per ft. Leave blank for 1/4" per ft.')
  fireEvent.click(screen.getByRole('button', { name: 'Set slope' }))
  const after = b.head.elements[pipe.id]
  if (after?.kind !== 'run_segment') throw new Error('No drain after edit')
  expect(slopeInPerFt(after)).toBeCloseTo(0.25, 4)
})
