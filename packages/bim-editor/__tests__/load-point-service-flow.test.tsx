/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, asRevision, loadPointId, planCommit, withUpgradePolicy, type Changeset, type Command, type ModelState } from '@permitzip/bim-kernel'
import { RunLoadPoints } from '../src/editor/plumbing/RunLoadPoints'

it.each([
  ['process_water', 'pipe', 'gpm_fixed', '20 gpm to Process water'],
  ['mechanical.transfer_air', 'duct', 'cfm', '20 CFM to Transfer air'],
] as const)('places, edits and clears the sizing quantity on %s without requiring a catalog entry', (kind, domain, key, summary) => {
  let model: ModelState = { modelId: 'service-load', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const history: Changeset[] = []
  const send = (command: Command) => {
    const result = withUpgradePolicy(() => true, () => planCommit(model, [], {
      idempotencyKey: 'service-load-' + history.length, baseRevision: model.revision,
      actor: { id: 'a', name: 'Designer', kind: 'human' }, command,
    }, () => '2026-12-26T00:00:00.000Z', history))
    if (!result.ok) throw Error(result.error.message)
    model = result.model
    history.push(result.changeset)
    return null
  }
  send({ type: 'create_level', levelId: 'l', name: 'Level', elevationMm: 0 })
  send({ type: 'route_run', levelId: 'l', idPrefix: 'a', domain, elevationMm: 2500, system: { id: 's', kind },
    size: domain === 'pipe' ? { shape: 'pipe', nominalMm: 50.8, material: 'copper' } : { shape: 'round', diameter: 250 },
    points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }] })
  const panel = (canEdit: boolean) => {
    const element = model.elements['a-s1']
    if (element?.kind !== 'run_segment') throw Error('Run missing')
    return <RunLoadPoints model={model} element={element} canEdit={canEdit} onCommand={send} />
  }
  const { rerender } = render(panel(true))
  const input = screen.getByTestId('place-load-point-quantity')
  const button = screen.getByTestId('place-load-point-button')
  expect(button).toBeDisabled()
  fireEvent.change(input, { target: { value: '-4' } })
  expect(button).toBeDisabled()
  fireEvent.change(input, { target: { value: '0' } })
  expect(button).toBeEnabled()
  fireEvent.change(input, { target: { value: '20' } })
  fireEvent.click(button)
  expect(model.elements['a-s1']).toMatchObject({ flow: 20 })
  rerender(panel(true))
  expect(screen.getByTestId('load-point-adds')).toHaveTextContent(summary)
  const field = () => document.getElementById('lp-' + key + '-' + loadPointId('a-s1', 'end'))
  expect(field()).toHaveValue('20')
  fireEvent.change(field()!, { target: { value: '32' } })
  fireEvent.click(screen.getByTestId('load-point-save'))
  expect(model.elements['a-s1']).toMatchObject({ flow: 32 })
  rerender(panel(true))
  fireEvent.change(field()!, { target: { value: '' } })
  fireEvent.click(screen.getByTestId('load-point-save'))
  expect(model.elements['a-s1']).toMatchObject({ flow: 0 })
  rerender(panel(false))
  expect(field()).toBeDisabled()
  expect(screen.getByTestId('place-load-point-quantity')).toBeDisabled()
})
