import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'
import { asRevision, commandSchema, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from '@permitzip/bim-kernel'
import { ConstructionStagesDialog } from '../src/editor/construction/ConstructionStagesDialog'

test('the timeline places dated stages and says which have no dates', () => {
  let model: ModelState = { modelId: 'stages', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  for (const [id, name, plannedStart, plannedFinish] of [
    ['a', 'Footings', '2026-03-01', '2026-03-11'], ['b', 'Framing', '2026-03-11', '2026-03-21'], ['c', 'Finishes', '2026-04-01', undefined],
  ] as const) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse({ type: 'add_construction_stage', stageId: id, name, plannedStart, plannedFinish })))
    if (!result.ok) throw new Error(result.error.message)
    model = result.model
  }
  render(<ConstructionStagesDialog model={model} canEdit blockedReason="" submit={() => null} onClose={() => undefined} />)
  const gantt = within(screen.getByTestId('construction-stages-gantt'))
  expect(gantt.getByText('2026-03-01 → 2026-03-21')).toBeInTheDocument()
  expect(gantt.getByTitle(/^Footings: 2026-03-01 to 2026-03-11 \(10d/)).toHaveStyle({ left: '0%', width: '50%' })
  expect(gantt.getByTitle(/^Framing: .* \(10d/)).toHaveStyle({ left: '50%', width: '50%' })
  expect(gantt.getAllByText('No planned dates set')).toHaveLength(1)
})
