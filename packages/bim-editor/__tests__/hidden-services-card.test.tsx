/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import {
  builtinPartType,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from '@permitzip/bim-kernel'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { SERVICES_IN_NOTE } from '@permitzip/bim-lint'
import {
  HiddenServicesCard,
  isHiddenServicesHost,
  type HiddenServicesIsolationRequest,
} from '../src/editor/inspector/HiddenServicesCard'

installFirstPartyAddOns()

const FT = 304.8
const IN = 25.4
const PANEL = builtinPartType('builtin:panelboard-225@1')!
const DIMMER = builtinPartType('builtin:switch-dimmer@1')!

beforeAll(() => {
  if (typeof globalThis.PointerEvent === 'undefined') (globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = MouseEvent
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.scrollIntoView ??= () => undefined
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

function apply(model: ModelState, ...commands: Command[]): ModelState {
  return withUpgradePolicy(
    () => true,
    () => {
      let current = model
      for (const cmd of commands) {
        const res = executeCommand(current, cmd)
        if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`)
        current = { ...res.model, revision: (current.revision + 1) as Revision }
      }
      return current
    },
  )
}

function sampleModel(): ModelState {
  return apply(
    { modelId: 'hidden-services-ui', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
    { type: 'create_level', levelId: 'L2', name: 'Level 2', elevationMm: 10 * FT },
    {
      type: 'create_element',
      elementId: 'wall-1',
      levelId: 'L1',
      kind: 'wall',
      placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } },
      size: { thicknessMm: 8 * IN, heightMm: 10 * FT },
    },
    {
      type: 'create_element',
      elementId: 'slab-2',
      levelId: 'L2',
      kind: 'slab',
      placement: {
        kind: 'area',
        outline: [
          { x: 0, y: 0 },
          { x: 20 * FT, y: 0 },
          { x: 20 * FT, y: 20 * FT },
          { x: 0, y: 20 * FT },
        ],
      },
      size: { thicknessMm: 6 * IN },
    },
    {
      type: 'create_ceiling',
      ceilings: [
        {
          ceilingId: 'ceil-1',
          levelId: 'L1',
          heightMm: 8 * FT,
          outline: [
            { x: 0, y: 0 },
            { x: 20 * FT, y: 0 },
            { x: 20 * FT, y: 20 * FT },
            { x: 0, y: 20 * FT },
          ],
        },
      ],
    },
    // Cold water pipe through wall at x = 5 ft, z = 4 ft
    {
      type: 'route_run',
      idPrefix: 'pipe',
      levelId: 'L1',
      domain: 'pipe',
      system: { id: 'sys-dcw', kind: 'domestic_cold_water', name: 'Domestic cold water' },
      size: { shape: 'pipe', nominalMm: 25, material: 'copper' },
      elevationMm: 4 * FT,
      points: [
        { x: 5 * FT, y: -3 * FT },
        { x: 5 * FT, y: 3 * FT },
      ],
    },
    // Supply duct 3 in. off the left (+y) face of wall-1
    {
      type: 'route_run',
      idPrefix: 'duct-behind',
      levelId: 'L1',
      domain: 'duct',
      system: { id: 'sys-sa', kind: 'supply_air', name: 'Supply air' },
      size: { shape: 'round', diameter: 6 * IN },
      elevationMm: 4 * FT,
      points: [
        { x: 8 * FT, y: 10 * IN },
        { x: 14 * FT, y: 10 * IN },
      ],
    },
    // Plenum duct running above ceil-1 at z = 9 ft
    {
      type: 'route_run',
      idPrefix: 'plenum',
      levelId: 'L1',
      domain: 'duct',
      system: { id: 'sys-sa', kind: 'supply_air', name: 'Supply air' },
      size: { shape: 'round', diameter: 8 * IN },
      elevationMm: 9 * FT,
      points: [
        { x: 2 * FT, y: 12 * FT },
        { x: 18 * FT, y: 12 * FT },
      ],
    },
    // Electrical panel + switch in wall-1 on circuit LP-1-3
    {
      type: 'place_part',
      partId: 'lp-1',
      typeId: PANEL.id,
      partType: PANEL.definition,
      levelId: 'L1',
      position: { x: 30 * FT, y: 10 * FT },
      mark: 'LP-1',
    },
    {
      type: 'place_part',
      partId: 'sw-1',
      typeId: DIMMER.id,
      partType: DIMMER.definition,
      levelId: 'L1',
      position: { x: 16 * FT, y: 0 },
      offsetMm: 4 * FT,
      mark: 'SD-1',
    },
    {
      type: 'create_service_link',
      linkId: 'ckt-3',
      sourceId: 'lp-1',
      positions: [3],
      electrical: { ratingA: 20 },
      description: 'Lighting',
      members: [{ elementId: 'sw-1' }],
    },
  )
}

describe('HiddenServicesCard ("Behind this wall" editor view)', () => {
  it('recognizes walls, slabs, and ceilings as hosts, and renders nothing for non-host elements', () => {
    const model = sampleModel()
    expect(isHiddenServicesHost(model, model.elements['wall-1']!)).toBe(true)
    expect(isHiddenServicesHost(model, model.elements['slab-2']!)).toBe(true)
    expect(isHiddenServicesHost(model, model.elements['ceil-1']!)).toBe(true)
    expect(isHiddenServicesHost(model, model.elements['pipe-s1']!)).toBe(false)

    const { container } = render(
      <HiddenServicesCard
        model={model}
        element={model.elements['pipe-s1']!}
        isolatedOwnerKey={null}
        onIsolate={jest.fn()}
        onExitIsolation={jest.fn()}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('lists hidden services behind a wall with circuit/panel badge, live-circuit note, and drives X-ray isolation + hover/select', () => {
    const model = sampleModel()
    const onIsolate = jest.fn<void, [HiddenServicesIsolationRequest]>()
    const onExitIsolation = jest.fn()
    const onXrayService = jest.fn()
    const onFocusService = jest.fn()
    const onSelectService = jest.fn()

    const { rerender } = render(
      <HiddenServicesCard
        model={model}
        element={model.elements['wall-1']!}
        isolatedOwnerKey={null}
        onIsolate={onIsolate}
        onExitIsolation={onExitIsolation}
        onXrayService={onXrayService}
        onFocusService={onFocusService}
        onSelectService={onSelectService}
      />,
    )

    expect(screen.getByTestId('hidden-services-card')).toBeTruthy()
    expect(screen.getByTestId('hidden-services-count').textContent).toBe('2 found')
    expect(screen.getByTestId('hidden-services-note').textContent).toBe(SERVICES_IN_NOTE)

    const rows = screen.getAllByTestId('hidden-service-item')
    expect(rows.map((r) => r.getAttribute('data-service-id')).sort()).toEqual(['pipe-s1', 'sw-1'])

    // Electrical circuit badge names panel and circuit without claiming de-energized
    const circuitBadge = screen.getByTestId('hidden-service-circuit')
    expect(circuitBadge.textContent).toContain('LP-1')
    expect(circuitBadge.textContent).toContain('LP-1-3')

    // Clicking "Isolate behind wall" isolates only the service IDs while framing wall + services
    fireEvent.click(screen.getByTestId('hidden-services-isolate-btn'))
    expect(onIsolate).toHaveBeenCalledTimes(1)
    const req = onIsolate.mock.calls[0]![0]
    expect(req.ownerKey).toBe('hidden-services:wall-1')
    expect([...req.ids].sort()).toEqual(['pipe-s1', 'sw-1'])
    expect(req.frameIds).toContain('wall-1')
    expect(req.frameIds).toContain('pipe-s1')
    expect(req.frameIds).toContain('sw-1')

    // Re-render in isolated state and verify Exit button + live isolation updates when Look behind increases
    rerender(
      <HiddenServicesCard
        model={model}
        element={model.elements['wall-1']!}
        isolatedOwnerKey="hidden-services:wall-1"
        onIsolate={onIsolate}
        onExitIsolation={onExitIsolation}
        onXrayService={onXrayService}
        onFocusService={onFocusService}
        onSelectService={onSelectService}
      />,
    )
    expect(screen.getByTestId('hidden-services-isolate-btn').textContent).toContain('Exit behind-wall view')

    // Switch to Right face and set Look behind to 4 in -> picks up duct-behind-s1 (3 in. off the left/far face)!
    fireEvent.click(screen.getByTestId('hidden-services-face-right'))
    fireEvent.change(screen.getByTestId('hidden-services-behind'), { target: { value: '4' } })
    expect(screen.getByTestId('hidden-services-count').textContent).toBe('3 found')
    const updatedRows = screen.getAllByTestId('hidden-service-item')
    expect(updatedRows.map((r) => r.getAttribute('data-service-id')).sort()).toEqual(['duct-behind-s1', 'pipe-s1', 'sw-1'])
    // Live isolation automatically refreshed with duct-behind-s1 included!
    expect(onIsolate.mock.calls.at(-1)![0].ids).toContain('duct-behind-s1')

    // Hovering a row triggers X-ray overlay; clicking Locate / Select fires callbacks
    const pipeRow = updatedRows.find((r) => r.getAttribute('data-service-id') === 'pipe-s1')!
    fireEvent.mouseEnter(pipeRow)
    expect(onXrayService).toHaveBeenCalledWith('pipe-s1')
    fireEvent.mouseLeave(pipeRow)
    expect(onXrayService).toHaveBeenCalledWith(null)

    fireEvent.click(within(pipeRow).getByTestId('hidden-service-focus'))
    expect(onFocusService).toHaveBeenCalledWith('pipe-s1')

    fireEvent.click(within(pipeRow).getByTestId('hidden-service-select'))
    expect(onSelectService).toHaveBeenCalledWith('pipe-s1')

    // Clicking Exit calls onExitIsolation
    fireEvent.click(screen.getByTestId('hidden-services-isolate-btn'))
    expect(onExitIsolation).toHaveBeenCalledTimes(1)
  })

  it('filters by wall face region and refuses invalid region or negative margin cleanly', () => {
    const model = sampleModel()
    render(
      <HiddenServicesCard
        model={model}
        element={model.elements['wall-1']!}
        isolatedOwnerKey={null}
        onIsolate={jest.fn()}
        onExitIsolation={jest.fn()}
      />,
    )

    // Enable wall face region and narrow it to 3..7 ft -> only pipe-1 remains
    fireEvent.click(screen.getByTestId('hidden-services-region-toggle'))
    fireEvent.change(screen.getByTestId('hidden-services-region-from'), { target: { value: '3' } })
    fireEvent.change(screen.getByTestId('hidden-services-region-to'), { target: { value: '7' } })
    expect(screen.getByTestId('hidden-services-count').textContent).toBe('1 found')
    expect(screen.getAllByTestId('hidden-service-item').map((r) => r.getAttribute('data-service-id'))).toEqual(['pipe-s1'])

    // Invalid inverted region shows accessible error
    fireEvent.change(screen.getByTestId('hidden-services-region-from'), { target: { value: '12' } })
    expect(screen.getByTestId('hidden-services-error').textContent).toMatch(/region\.to must be past region\.from/)

    // Restore valid region and enter negative margin -> refused cleanly
    fireEvent.change(screen.getByTestId('hidden-services-region-from'), { target: { value: '3' } })
    fireEvent.change(screen.getByTestId('hidden-services-margin'), { target: { value: '-2' } })
    expect(screen.getByTestId('hidden-services-error').textContent).toMatch(/non-negative/i)
  })

  it('supports floor slabs (top/bottom face toggle) and ceilings (plenum read)', () => {
    const model = sampleModel()
    const { rerender } = render(
      <HiddenServicesCard
        model={model}
        element={model.elements['slab-2']!}
        isolatedOwnerKey={null}
        onIsolate={jest.fn()}
        onExitIsolation={jest.fn()}
      />,
    )

    expect(screen.getByText('Inside this floor')).toBeTruthy()
    expect(screen.getByTestId('hidden-services-face-top').getAttribute('aria-pressed')).toBe('true')
    // Look 12 in. behind (below) slab-2 from top face -> reaches plenum-s1 at z = 9 ft (6 in. below slab bottom)
    fireEvent.change(screen.getByTestId('hidden-services-behind'), { target: { value: '12' } })
    expect(screen.getAllByTestId('hidden-service-item').map((r) => r.getAttribute('data-service-id'))).toContain('plenum-s1')

    // Switch to ceiling host -> finds plenum-s1 automatically up to slab-2 underside
    rerender(
      <HiddenServicesCard
        key="ceil-1"
        model={model}
        element={model.elements['ceil-1']!}
        isolatedOwnerKey={null}
        onIsolate={jest.fn()}
        onExitIsolation={jest.fn()}
      />,
    )
    expect(screen.getByText('Above this ceiling')).toBeTruthy()
    expect(screen.getAllByTestId('hidden-service-item').map((r) => r.getAttribute('data-service-id'))).toContain('plenum-s1')
  })
})
