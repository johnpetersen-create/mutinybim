/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { DEFAULT_SETTINGS, asRevision, commandSchema, executeCommand, withUpgradePolicy, type Command, type DiagramHints, type ModelState, type StoredDiagramKind, type ViewElement } from '@permitzip/bim-kernel'
import { PipingDiagramProperties } from '../src/editor/diagrams/PipingDiagramProperties'

beforeAll(() => {
  installFirstPartyAddOns()
})

const EMPTY: ModelState = { modelId: 'piping', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }

function open(kind: StoredDiagramKind, hints: DiagramHints = {}) {
  const res = withUpgradePolicy(() => true, () => executeCommand(EMPTY, { type: 'create_view', viewId: 'v', name: 'Isometric', viewType: 'detail', props: { diagram: { kind, hints } } }, { actorId: 'test', at: '2026-12-27T00:00:00Z' }))
  if (!res.ok) throw new Error(JSON.stringify(res))
  const model: ModelState = res.model
  const submit = jest.fn<string | null, [Command, string?]>(() => null)
  render(<PipingDiagramProperties model={model} view={model.elements['v'] as ViewElement} selectedIds={[]} canEdit blockedReason="" submit={submit} />)
  const sent = () => {
    const command = submit.mock.calls.at(-1)?.[0]
    expect(() => commandSchema.parse(command)).not.toThrow()
    return command?.type === 'set_view_properties' ? command.props.diagram?.hints : undefined
  }
  return { sent }
}

describe('PipingDiagramProperties: floors and viewing corner', () => {
  it('marks floors on an isometric, and offers ceilings once they are on', () => {
    const { sent } = open('plumbing_isometric')
    expect(screen.getByTestId('diagram-azimuth')).toHaveTextContent('Southwest')
    expect(screen.queryByTestId('diagram-ceiling-levels')).toBeNull()
    fireEvent.click(screen.getByLabelText('Mark floors on standing pipes'))
    expect(sent()).toEqual({ showFloorDatums: true })
  })

  it('shows what the view has, and turning floors off leaves nothing behind', () => {
    const { sent } = open('plumbing_isometric', { azimuth: 'ne', showFloorDatums: true })
    expect(screen.getByTestId('diagram-azimuth')).toHaveTextContent('Northeast')
    fireEvent.click(screen.getByLabelText('Show ceiling levels'))
    expect(sent()).toEqual({ azimuth: 'ne', showFloorDatums: true, showCeilingLevels: true })
    fireEvent.click(screen.getByLabelText('Mark floors on standing pipes'))
    expect(sent()).toEqual({ azimuth: 'ne' })
  })

  it('offers a riser its ceiling levels only', () => {
    const { sent } = open('plumbing_riser')
    expect(screen.queryByTestId('diagram-azimuth')).toBeNull()
    expect(screen.queryByTestId('diagram-floor-datums')).toBeNull()
    fireEvent.click(screen.getByLabelText('Show ceiling levels'))
    expect(sent()).toEqual({ showCeilingLevels: true })
  })
})
