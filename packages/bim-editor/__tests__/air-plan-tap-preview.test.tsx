import { fireEvent, render, screen } from '@testing-library/react'
import { ROUTING_CONNECT_INTO_FEATURE, ROUTING_TAP_FACES_FEATURE, type Command } from '@permitzip/bim-kernel'
import { DIFFUSER, FT, IN, K15Model, SA } from '../../bim-kernel/__tests__/k15-fixtures'
import { useAirPlans } from '../src/editor/ventilation/use-air-plans'

it('previews and connects a diffuser directly below its supply duct only when the server supports face taps', () => {
  const model = new K15Model()
  model.ok({
    type: 'route_run', idPrefix: 'supply', levelId: 'lvl-1', domain: 'duct',
    size: { shape: 'rect', width: 14 * IN, height: 10 * IN },
    elevationMm: 12 * FT, system: SA, points: [{ x: 0, y: 0 }, { x: 16 * FT, y: 0 }],
  })
  model.place('sd', DIFFUSER, 8 * FT, 0, 8 * FT, 'SD')
  const before = model.head
  const selectedIds = ['sd']
  const current = [ROUTING_CONNECT_INTO_FEATURE, ROUTING_TAP_FACES_FEATURE]
  const submit = jest.fn((command: Command) => {
    model.ok(command, (feature) => current.includes(feature))
    return null
  })
  function Panel({ features }: { features: string[] }) {
    const { connectToDuct, overlay } = useAirPlans({
      model: before, selectedIds, serverFeatures: features, editBlocked: null,
      submit, select: jest.fn(), notify: jest.fn(),
    })
    return <><button disabled={!!connectToDuct.blocked} onClick={connectToDuct.run}>To duct</button>{overlay}</>
  }

  const { rerender } = render(<Panel features={[ROUTING_CONNECT_INTO_FEATURE]} />)
  fireEvent.click(screen.getByText('To duct'))
  const confirm = () => screen.getByTestId('air-connect-dialog-confirm') as HTMLButtonElement
  expect(confirm().disabled).toBe(true)
  expect(screen.getByTestId('air-connect-dialog-lines').textContent).toMatch(/older version/)
  rerender(<Panel features={current} />)
  expect(confirm().disabled).toBe(false)
  expect(model.head).toBe(before)
  fireEvent.click(confirm())
  expect(submit).toHaveBeenCalledTimes(1)
  expect(model.part('sd').links?.neck).toBeDefined()
})
