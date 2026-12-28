// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from '@permitzip/bim-kernel'
import { DEFAULT_LINT_CONFIG } from '@permitzip/bim-lint'
import { loadAddOns } from '../src/contracts/building-model/add-ons'
import { CoordinationPane } from '../src/editor/coordination/CoordinationPane'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'

it('counts a continuous wall split as information and selects both walls without accepting it', async () => {
  await loadAddOns()
  const wall = (elementId: string, x: number): Command => ({
    type: 'create_element', kind: 'wall', levelId: 'L1', elementId,
    placement: { kind: 'line', start: { x, y: 0 }, end: { x: x + 3000, y: 0 } },
    size: { thicknessMm: 124, heightMm: 2800 },
    values: { 'material.layer_set': 'architecture.int_partition_gypsum' },
  })
  const commands: Command[] = [
    { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
    wall('wall-b', 3000), wall('wall-a', 0),
  ]
  const initial: ModelState = { modelId: 'split', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const model = withUpgradePolicy(() => true, () => commands.reduce((state, command) => {
    const result = executeCommand(state, command)
    if (!result.ok) throw new Error(result.error.message)
    return result.model
  }, initial))
  const host = createLocalEditorHost({ authorityUrl: 'http://localhost:3100' })
  const settings = { ...DEFAULT_LINT_CONFIG, ruleset: 'coordination' }
  const data = { settings, acceptances: [], linked: [], linkedNote: null, projectName: null }
  const coordination = {
    read: async () => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) }),
    save: jest.fn(),
  }
  const onSelect = jest.fn()
  render(
    <EditorHostProvider host={{ ...host, data: { ...host.data, coordination } }}>
      <CoordinationPane projectId="sample" modelId={model.modelId} model={model} acceptBlocked={null} onSelect={onSelect} onClose={() => {}} />
    </EditorHostProvider>,
  )
  expect(await screen.findByText(/Was the split intentional\?/)).toBeInTheDocument()
  expect(screen.getByTestId('coordination-panel')).toHaveTextContent('0 errors, 0 warnings, 1 info')
  fireEvent.click(screen.getByTestId('coordination-select'))
  expect(onSelect).toHaveBeenCalledWith(['wall-a', 'wall-b'])
  expect(coordination.save).not.toHaveBeenCalled()
})
