/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { buildSheetSceneFor, executeCommand, resolveField, withUpgradePolicy, type Command, type ModelState } from '@permitzip/bim-kernel'
import { withModelStatePacks } from '@permitzip/bim-kernel/packs'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { CONNECTED_LOAD_ONLY, ElectricalLoadEngine } from '@permitzip/bim-pack-electrical'
import { ElectricalProperties } from '../electrical/ElectricalProperties'
import { electricalTarget } from '../electrical/selection'

it('shows the same member VA in Needs, the load field and E-001 as the circuit counts after assignment, revision and clearing', () => {
  let model = createShowcaseDemoModel('device-load-test')
  const id = 'rec-105'
  const edit = (cmd: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, cmd))
    if (!result.ok) throw new Error(result.error.message)
    model = result.model
  }
  const properties = (m: ModelState, selected = id) => (
    <ElectricalProperties model={m} target={electricalTarget(m, [selected])} addBlocked={null} editBlocked={null}
      onAdd={jest.fn()} onEdit={jest.fn()} onPanelView={jest.fn()} onFeed={jest.fn()} onManageTypes={jest.fn()} onManageProfiles={jest.fn()} submit={() => null} />
  )
  const view = render(properties(model, 'gallery-head-1'))
  expect(screen.getByTestId('electrical-props-circuit')).toHaveTextContent(/23.*via TR-1/)
  expect(screen.getByTestId('electrical-props-needs')).toHaveTextContent('50 VA')
  expect(screen.getByTestId('electrical-props-add')).toHaveTextContent('Add to a direct circuit')
  expect(screen.queryByText('Edit circuit')).toBeNull()
  const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY)
  const check = (expected: number) => withModelStatePacks(model, () => {
    const link = engine.report(model, 'lp-1')?.links.find((l) => l.linkId === 'ckt-lp-rec')
    expect(link?.members.find((member) => member.elementId === id)?.va).toBe(expected)
    expect(resolveField(model.elements, id, 'load').value).toBe(expected)
    view.rerender(properties(model))
    expect(screen.getByTestId('electrical-props-needs')).toHaveTextContent(expected + ' VA')
    const scene = buildSheetSceneFor(model, 'sheet-e001', { projectName: 'Load check' })
    expect(scene.primitives.some((p) => p.kind === 'text' && p.text === expected + ' VA')).toBe(true)
  })
  const choose = (value: string) => edit({ type: 'set_parameters', id, scope: 'instance', values: { connection_type: value } })
  check(180)
  choose('E.600')
  check(600)
  choose('E.720')
  check(720)
  // Updating the active catalog record alone must invalidate the member load too.
  edit({ type: 'save_catalog_entry', entry: { type: 'connection_type', designator: 'E.720', description: 'Revised test type',
    connection: 'Receptacle', voltage: 120, poles: 1, loadVa: 750, loadClass: 'receptacle', continuous: false, comments: '' } })
  check(750)
  choose('')
  check(180)
}, 120_000)
