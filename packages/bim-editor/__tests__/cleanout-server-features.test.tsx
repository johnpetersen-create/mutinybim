import { fireEvent, render, screen } from '@testing-library/react'
import { ROUTING_DRAG_GRADE_FEATURE, ROUTING_INSERT_PART_FEATURE, isEditBatchCommand, withUpgradePolicy, type Command } from '@permitzip/bim-kernel'
import { serverProtocol } from '@permitzip/bim-sync'
import { DrainageBuilding } from '../../bim-kernel/__tests__/drainage-fixtures'
import { usePlumbingWorkflow } from '../src/editor/plumbing/use-plumbing-workflow'

test.each([false, true])('approve a cleanout on a pitched drain with server drag grade support %s', (grade) => {
  const serverFeatures = serverProtocol().features.filter((key) => grade || key !== ROUTING_DRAG_GRADE_FEATURE)
  expect(serverFeatures).toContain(ROUTING_INSERT_PART_FEATURE)
  const b = new DrainageBuilding()
  withUpgradePolicy(() => true, () => {
    b.ok({ type: 'save_catalog_entry', entry: { type: 'plumbing_settings', name: 'Project', sizingMode: 'check', codeRules: { codeBasis: 'UPC 2021' } } })
    b.ok({
      type: 'route_run', idPrefix: 'drain', levelId: 'lvl-1', domain: 'pipe', elevationMm: 300, slopeInPerFt: 0.25,
      size: { shape: 'pipe', nominalMm: 101.6, material: 'pvc' }, system: { id: 'san', kind: 'sanitary', name: 'Sanitary' },
      points: [{ x: 0, y: 0 }, { x: 600, y: 0 }],
    })
  })
  const sent: Command[] = []
  const noop = () => undefined
  function Workflow() {
    const { ribbon, overlay } = usePlumbingWorkflow({
      model: b.head, editBlocked: null, modelToolsBlocked: null, serverFeatures,
      submit: (command) => { sent.push(command); return null },
      selectedIds: ['drain-s1'], select: noop, previewParts: noop, notify: noop, routePipe: noop, placeFixture: noop,
    })
    const action = ribbon.proposeCleanouts
    return <><button disabled={action?.blocked !== null} onClick={action?.run}>Propose</button>{overlay}</>
  }
  render(<Workflow />)
  fireEvent.click(screen.getByText('Propose'))
  fireEvent.click(screen.getByTestId('propose-cleanouts-approve-all'))
  expect(sent).toHaveLength(1)
  const batch = sent[0]
  if (!batch || !isEditBatchCommand(batch)) throw Error('Expected the cleanout splice')
  const pull = batch.commands.find((step) => step.type === 'drag_run')
  if (pull?.type !== 'drag_run') throw Error('Expected a connector pull')
  expect(pull.grip).toBe('end')
  // A zero connector rise can carry a negative sign before JSON serialization.
  expect(pull.delta.z === 0).toBe(true)
  if (grade) expect(pull).toHaveProperty('exactDelta', true)
  else expect(pull).not.toHaveProperty('exactDelta')
  const applied = withUpgradePolicy((key) => serverFeatures.includes(key), () => b.ok(batch))
  expect(Object.values(applied.elements).filter((e) => e.kind === 'part')).toHaveLength(1)
})
