/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { DEFAULT_SETTINGS, asRevision, commandSchema, executeCommand, withUpgradePolicy, type Command, type DiagramHints, type ModelState, type StoredDiagramKind, type ViewElement } from '@permitzip/bim-kernel'
import { DiagramProperties } from '../src/editor/diagrams/DiagramProperties'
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

it('the diagram focus takes a space between words, still filters on each letter, and follows undo', () => {
  const apply = (model: ModelState, command: Command): ModelState => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, command, { actorId: 'test', at: '2026-12-27T00:00:00Z' }))
    if (!res.ok) throw new Error(res.error.message)
    return res.model
  }
  let model = apply(EMPTY, { type: 'create_view', viewId: 'v', name: 'Schematic', viewType: 'detail', props: { diagram: { kind: 'hvac_system_schematic', hints: {} } } })
  const saved: string[] = []
  const panel = () => <DiagramProperties model={model} view={model.elements['v'] as ViewElement} selectedIds={[]} canEdit blockedReason="" onSelect={() => {}} submit={submit} />
  const submit = (command: Command) => {
    model = apply(model, command)
    const view = model.elements['v']
    saved.push(view?.kind === 'view' ? (view.props?.diagram?.hints?.systemScope ?? '') : '?')
    return null
  }
  const { rerender } = render(panel())
  const box = () => screen.getByTestId('diagram-system-scope-custom')
  let before = model
  for (const text of ['R', 'RT', 'RTU', 'RTU ', 'RTU 1']) {
    before = model
    fireEvent.change(box(), { target: { value: text } })
    rerender(panel())
    expect(box()).toHaveValue(text)
  }
  expect(saved).toEqual(['R', 'RT', 'RTU', 'RTU 1'])

  model = before
  rerender(panel())
  expect(box()).toHaveValue('RTU')
  fireEvent.change(box(), { target: { value: 'RTU ' } })
  fireEvent.blur(box())
  expect(box()).toHaveValue('RTU')
  expect(saved).toHaveLength(4)

  // Another person's change drops the space for good, even when the focus comes back to the same words.
  fireEvent.change(box(), { target: { value: 'RTU ' } })
  model = apply(model, { type: 'set_view_properties', viewId: 'v', props: { diagram: { kind: 'hvac_system_schematic', hints: { systemScope: 'AHU' } } } })
  rerender(panel())
  expect(box()).toHaveValue('AHU')
  model = before
  rerender(panel())
  expect(box()).toHaveValue('RTU')

  // A space at the start goes at once.
  fireEvent.change(box(), { target: { value: ' RTU' } })
  expect(box()).toHaveValue('RTU')

  // The space goes with the box when the view becomes a diagram without one.
  fireEvent.change(box(), { target: { value: 'RTU ' } })
  const schematic = model
  model = apply(model, { type: 'set_view_properties', viewId: 'v', props: { diagram: { kind: 'plumbing_riser', hints: { systemScope: 'RTU' } } } })
  rerender(panel())
  expect(screen.queryByTestId('diagram-system-scope-custom')).toBeNull()
  model = schematic
  rerender(panel())
  expect(box()).toHaveValue('RTU')
})
